//! What the services share: the parts of Database.java, Areas.java and Archive.java that the converter needs.
use crate::files::{Error, Res};
use crate::math::round64;
use postgres::{Client, GenericClient, NoTls, Transaction};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const SCHEMA: &str = include_str!("../../../store/src/main/resources/net/bteearth/store/schema.sql");

#[derive(Clone)]
pub struct Database {
    config: postgres::Config,
}

pub struct World {
    pub id: i32,
    pub offset: [i32; 3],
    pub team: Option<String>,
}

impl Database {
    /// Takes the same address as Java: jdbc:postgresql://host:port/name?user=...&password=...
    pub fn new(url: &str) -> Res<Database> {
        let config = url.strip_prefix("jdbc:").unwrap_or(url).parse()?;
        let db = Database { config };
        let mut c = db.connect()?;
        let mut t = c.transaction()?;
        lock(&mut t, "schema")?;
        t.batch_execute(SCHEMA)?;
        t.commit()?;
        Ok(db)
    }

    pub fn connect(&self) -> Res<Client> {
        Ok(self.config.connect(NoTls)?)
    }

    /// Queues every tile of every world and retries the ones that failed.
    pub fn convert_again(&self) -> Res<u64> {
        let mut c = self.connect()?;
        let mut t = c.transaction()?;
        t.execute("update dirty_tiles set attempts = 0, ready_at = now()", &[])?;
        let tiles = t.execute("insert into dirty_tiles (world_id, x, z, change, live, ready_at) select world_id, x, z, nextval('change_number'), false, now() from source_tiles order by world_id \
            on conflict (world_id, x, z) do update set change = excluded.change, ready_at = excluded.ready_at, attempts = 0", &[])?;
        t.commit()?;
        Ok(tiles)
    }

    /// Shows that a service is running, and what keeps it from working.
    pub fn beat(&self, service: &str, problem: &str) -> Res<()> {
        self.connect()?.execute("insert into services values ($1, now(), $2) on conflict (name) do update set seen = now(), problem = excluded.problem", &[&service, &problem])?;
        Ok(())
    }
}

/// Waits for a named lock that is held until the transaction ends.
pub fn lock(t: &mut Transaction, name: &str) -> Res<()> {
    t.execute("select pg_advisory_xact_lock(hashtextextended($1, 0))", &[&name])?;
    Ok(())
}

pub fn try_lock(t: &mut Transaction, name: &str) -> Res<bool> {
    Ok(t.query_one("select pg_try_advisory_xact_lock(hashtextextended($1, 0))", &[&name])?.get(0))
}

pub fn worlds(t: &mut Transaction) -> Res<Vec<World>> {
    let rows = t.query("select w.id, w.offset_x, w.offset_y, w.offset_z, s.team from worlds w join servers s on s.id = w.server_id order by w.id", &[])?;
    Ok(rows.iter().map(|r| World { id: r.get(0), offset: [r.get(1), r.get(2), r.get(3)], team: r.get(4) }).collect())
}

/// Which land belongs to which team. Where areas overlap, areas drawn by staff come first and then the smallest one.
pub struct Areas {
    pub version: i64,
    areas: Vec<Area>,
}

/// Team rank of land that is not the team's own.
pub const NOT_OWNED: i32 = i32::MAX;
const BANDS: i64 = 1024;

/// The edges of a shape, sorted into bands of latitude, so that a lookup only sees the few edges beside it.
struct Area {
    team: String,
    west: i32,
    south: i32,
    east: i32,
    north: i32,
    bands: Vec<Vec<[i32; 4]>>,
}

impl Area {
    fn new(team: String, shape: &[u8]) -> Res<Area> {
        let mut numbers = shape.chunks_exact(4).map(|b| i32::from_be_bytes(b.try_into().unwrap()));
        let mut rings = Vec::new();
        while let Some(n) = numbers.next() {
            let ring: Vec<[i32; 2]> = (0..n).map_while(|_| Some([numbers.next()?, numbers.next()?])).collect();
            if ring.len() != n as usize {
                return Err("damaged area".into());
            }
            rings.push(ring);
        }
        let all = || rings.iter().flatten();
        let mut a = Area {
            team, west: all().map(|p| p[0]).min().unwrap_or(0), south: all().map(|p| p[1]).min().unwrap_or(0), east: all().map(|p| p[0]).max().unwrap_or(-1), north: all().map(|p| p[1]).max().unwrap_or(-1),
            bands: vec![vec![]; BANDS as usize],
        };
        for r in &rings {
            for (i, p) in r.iter().enumerate() {
                let q = r[(i + 1) % r.len()];
                if p[1] != q[1] {
                    for k in a.band(p[1].min(q[1]))..=a.band(p[1].max(q[1])) {
                        a.bands[k].push([p[0], p[1], q[0], q[1]]);
                    }
                }
            }
        }
        Ok(a)
    }

    fn band(&self, lat: i32) -> usize {
        ((lat as i64 - self.south as i64) * BANDS / (self.north as i64 - self.south as i64 + 1)) as usize
    }

    fn contains(&self, lon: i32, lat: i32) -> bool {
        if lon < self.west || lon > self.east || lat < self.south || lat > self.north {
            return false;
        }
        let crosses = |e: &&[i32; 4]| {
            let [x0, y0, x1, y1] = e.map(|v| v as f64);
            (e[1] > lat) != (e[3] > lat) && (lon as f64) < x0 + (x1 - x0) * (lat as f64 - y0) / (y1 - y0)
        };
        self.bands[self.band(lat)].iter().filter(crosses).count() % 2 == 1
    }
}

impl Areas {
    pub fn current_version(t: &mut Transaction) -> Res<i64> {
        Ok(t.query_one("select coalesce(max(version), 0) from areas", &[])?.get(0))
    }

    pub fn load(t: &mut Transaction) -> Res<Areas> {
        let version = Areas::current_version(t)?;
        let rows = t.query("select team, shape from areas order by manual desc, km2, id", &[])?;
        Ok(Areas { version, areas: rows.iter().map(|r| Area::new(r.get(0), r.get(1))).collect::<Res<_>>()? })
    }

    /// 0 for the owner of this place, higher for teams that come after it, NOT_OWNED for all others.
    pub fn rank(&self, team: Option<&str>, [lon, lat]: [f64; 2]) -> i32 {
        let (x, y) = (round64(lon * 1e7) as i32, round64(lat * 1e7) as i32);
        let Some(team) = team else { return NOT_OWNED };
        self.areas.iter().filter(|a| a.contains(x, y)).position(|a| a.team == team).map_or(NOT_OWNED, |r| r as i32)
    }
}

type Header = Option<Arc<Vec<u8>>>;

/// Answers whether chunks exist, reading each region file once. For one step only, because it remembers.
pub struct Presence {
    archive: PathBuf,
    known: Mutex<HashMap<(i32, i32, i32), Header>>,
}

impl Presence {
    pub fn new(archive: PathBuf) -> Presence {
        Presence { archive, known: Default::default() }
    }

    pub fn has(&self, world: i32, x: i32, z: i32) -> Result<bool, String> {
        let key = (world, x >> 5, z >> 5);
        let found = self.known.lock().unwrap().get(&key).cloned();
        let header = match found {
            Some(h) => h,
            None => {
                let file = self.archive.join(format!("{world}/region/r.{}.{}.mca", key.1, key.2));
                let read = || {
                    let mut header = vec![0; 4096];
                    std::io::Read::read_exact(&mut std::fs::File::open(&file)?, &mut header).map(|()| header)
                };
                let header = match read() {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                    h => Some(Arc::new(h.map_err(|e| format!("{}: {e}", file.display()))?)),
                };
                self.known.lock().unwrap().insert(key, header.clone());
                header
            }
        };
        let at = ((z & 31) * 32 + (x & 31)) as usize * 4;
        Ok(header.is_some_and(|h| h[at..at + 4] != [0; 4]))
    }
}

pub fn discard(t: &mut impl GenericClient, uri: &str) -> Res<()> {
    t.execute("insert into garbage (uri) values ($1) on conflict (uri) do update set since = now()", &[&uri]).map(drop).map_err(Error::from)
}

#[test]
fn areas() {
    // a square with a hole
    let ring = |points: &[[i32; 2]]| [points.len() as i32].into_iter().chain(points.iter().flatten().copied()).flat_map(i32::to_be_bytes).collect::<Vec<_>>();
    let shape = [ring(&[[0, 0], [100, 0], [100, 100], [0, 100]]), ring(&[[40, 40], [60, 40], [60, 60], [40, 60]])].concat();
    let a = Areas { version: 1, areas: vec![Area::new("a".into(), &ring(&[[0, 0], [10, 0], [10, 10], [0, 10]])).unwrap(), Area::new("b".into(), &shape).unwrap()] };
    let rank = |t: &str, x: i32, y: i32| a.rank(Some(t), [x as f64 / 1e7, y as f64 / 1e7]);
    assert_eq!([rank("a", 5, 5), rank("b", 5, 5), rank("b", 20, 20), rank("b", 50, 50), rank("a", 20, 20), a.rank(None, [0.0, 0.0])], [0, 1, 0, NOT_OWNED, NOT_OWNED, NOT_OWNED]);
}
