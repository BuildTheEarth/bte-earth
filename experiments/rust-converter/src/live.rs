//! Converts only what changed: LiveConverter.java and the endless loop of Main.java. One step handles some of the changed tiles of one cell and publishes it.
//! Several workers, also Java ones, can share a database, an archive and an output folder; locks keep them on different tiles.
use crate::blocks::Types;
use crate::chunk::Chunks;
use crate::files::*;
use crate::grid::CellGrid;
use crate::mesher::{Hidden, TileMesher};
use crate::metrics::Metrics;
use crate::projection::to_geo;
use crate::resources::Resources;
use crate::store::*;
use crate::{packer, region_folder, run, threads, SIZE};
use postgres::{Client, Statement, Transaction};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const TOP: usize = LEVELS - 1;
/// Top-level tiles per side of a cell.
const PER_CELL: i32 = CELL / ((SIZE as i32) << TOP);
const MAX_ATTEMPTS: i32 = 8;
/// Most full-detail tiles in one step, so that new edits never wait long for a first sync.
const STEP: usize = 64;
/// The same when there are no new edits: a cell is published less often, and its coarse tiles are made less often.
const CATCH_UP_STEP: usize = 256;
/// The same as Java's, because the tiles are the same.
const RENDERER_VERSION: &str = "7";

struct Change {
    key: Key,
    number: i64,
}

/// A tile that cannot be converted must not hold up the others; trouble with the database or the disk is something else.
enum Failure {
    Tile(Error),
    Other(Error),
}

impl<E: Into<Error>> From<E> for Failure {
    fn from(e: E) -> Self {
        Failure::Other(e.into())
    }
}

struct LiveConverter {
    database: Database,
    /// For everything but the files. None while it is in use, and after trouble.
    client: Option<Client>,
    archive: PathBuf,
    tiles: PathBuf,
    work: PathBuf,
    files: TileFiles,
    threads: usize,
    areas: Option<Arc<Areas>>,
    metrics: Metrics,
    next_clean_up: Instant,
}

/// A replaced tile can come back, for example when a change is undone. Runs for every file, so it has a connection of its own.
fn keep_file(database: &Database, keeper: &Mutex<Option<(Client, Statement)>>, uri: &str) -> Res<()> {
    let mut keeper = keeper.lock().unwrap();
    for again in [true, false] {
        if keeper.is_none() {
            let mut c = database.connect()?;
            let s = c.prepare("delete from garbage where uri = $1")?;
            *keeper = Some((c, s));
        }
        let (c, s) = keeper.as_mut().unwrap();
        match c.execute(&*s, &[&uri]) {
            Ok(_) => break,
            // it may have been closed since the last time, for example when the database restarted
            Err(e) => {
                *keeper = None;
                if !again {
                    return Err(e.into());
                }
            }
        }
    }
    Ok(())
}

impl LiveConverter {
    fn new(database: Database, types: Arc<Types>, archive: PathBuf, tiles: PathBuf, work: PathBuf, threads: usize) -> Res<LiveConverter> {
        let (db, keeper) = (database.clone(), Mutex::new(None));
        let files = TileFiles::new(types, &tiles, packer(), Box::new(move |uri| keep_file(&db, &keeper, uri)))?;
        let mut c = LiveConverter { database, client: None, archive, tiles, work, files, threads, areas: None, metrics: Metrics::default(), next_clean_up: Instant::now() };
        c.convert_old_cells()?;
        c.convert_old_meshes()?;
        c.with_client(|c, client| {
            // groups from before there were pictures for the view from far away; their cells stay as they are
            client.execute("update groups set changed = true where pictures is null", &[])?;
            c.publish_manifest(client, true) // in case the last run stopped just before this
        })?;
        Ok(c)
    }

    /// Uses the same connection again as long as nothing goes wrong.
    fn with_client<T>(&mut self, job: impl FnOnce(&mut Self, &mut Client) -> Res<T>) -> Res<T> {
        let mut client = match self.client.take().filter(|c| !c.is_closed()) {
            Some(c) => c,
            None => self.database.connect()?,
        };
        let out = job(self, &mut client)?;
        self.client = Some(client);
        Ok(out)
    }

    /// False when nothing is waiting.
    fn convert_next(&mut self) -> Res<bool> {
        self.with_client(|c, client| {
            let done = c.convert_step(client)?;
            if done == Some(true) {
                c.publish_manifest(client, false)?;
            }
            Ok(done.is_some())
        })
    }

    /// None when nothing is waiting, false if there is nothing new to show.
    fn convert_step(&mut self, client: &mut Client) -> Res<Option<bool>> {
        let mut t = client.transaction()?;
        let mut found = None;
        let mut tried = HashSet::new();
        for r in t.query("select world_id, x, z from dirty_tiles where ready_at <= now() and attempts < $1 order by live desc, ready_at limit 2000", &[&MAX_ATTEMPTS])? {
            let (world, x, z): (i32, i32, i32) = (r.get(0), r.get::<_, i32>(1) >> TOP, r.get::<_, i32>(2) >> TOP);
            if tried.insert((world, x, z)) && try_lock(&mut t, &format!("tile:{world}:{x}:{z}"))? {
                found = Some((world, Key { level: TOP, x, z }));
                break;
            }
        }
        let Some((world, top)) = found else { return Ok(None) };

        // Read again now that the tile is ours: another worker may have just finished it.
        let first = |v: i32| v << TOP;
        let rows = t.query("select x, z, change, live, attempts from dirty_tiles where world_id = $1 and x between $2 and $3 and z between $4 and $5 and ready_at <= now() and attempts < $6 \
            order by live desc, attempts > 0, x >> 3, z >> 3 limit 256", &[&world, &first(top.x), &(first(top.x + 1) - 1), &first(top.z), &(first(top.z + 1) - 1), &MAX_ATTEMPTS])?;
        let (mut changes, mut most) = (Vec::new(), CATCH_UP_STEP);
        for r in rows {
            let (live, failed) = (r.get::<_, bool>(3), r.get::<_, i32>(4) > 0);
            if changes.len() == most || failed && !changes.is_empty() {
                break;
            }
            if failed {
                most = 1; // on its own, so that one bad tile does not hold back the ones around it
            } else if live && changes.is_empty() {
                most = STEP;
            }
            changes.push(Change { key: Key { level: 0, x: r.get(0), z: r.get(1) }, number: r.get(2) });
        }
        if changes.is_empty() {
            return Ok(Some(false));
        }

        let start = Instant::now();
        let mut inner = t.transaction()?;
        let near = changes[0].key;
        match self.convert(&mut inner, world, top, &changes) {
            Ok(()) => inner.commit()?,
            Err(Failure::Other(e)) => return Err(e),
            Err(Failure::Tile(e)) => {
                inner.rollback()?;
                eprintln!("World {world}: cannot convert tiles near {near:?}: {e}");
                let s = t.prepare("update dirty_tiles set attempts = attempts + 1, error = $1, ready_at = now() + power(2, attempts) * interval '1 minute' where world_id = $2 and x = $3 and z = $4 and change = $5")?;
                for c in &changes {
                    t.execute(&s, &[&e.to_string(), &world, &c.key.x, &c.key.z, &c.number])?;
                }
                t.commit()?;
                self.metrics.failed();
                return Ok(Some(false));
            }
        }
        t.commit()?;
        let seconds = start.elapsed().as_secs_f64();
        self.metrics.converted(changes.len(), seconds);
        println!("World {world}: {} changed tiles near block {}, {} in {seconds:.1} s", changes.len(), near.x * SIZE as i32, near.z * SIZE as i32);
        Ok(Some(true))
    }

    fn convert(&mut self, t: &mut Transaction, world: i32, top: Key, changes: &[Change]) -> Result<(), Failure> {
        let worlds = worlds(t)?;
        let info = worlds.iter().find(|w| w.id == world).ok_or("unknown world")?;
        let offset = info.offset;
        let others: Vec<&World> = worlds.iter().filter(|w| w.id != world).collect();
        if !others.is_empty() && self.areas.as_ref().map(|a| a.version) != Some(Areas::current_version(t)?) {
            self.areas = Some(Arc::new(Areas::load(t)?));
        }
        let areas = self.areas.clone();
        let presence = Presence::new(self.archive.clone());
        // Decides chunk by chunk which of several worlds is shown: the one of the team that owns the land,
        // or the next in line if that team has nothing there.
        let hidden = |chunk_x: i32, chunk_z: i32| {
            let (x, z) = (chunk_x * 16 + 8 + offset[0], chunk_z * 16 + 8 + offset[2]);
            let mut own = None;
            for other in &others {
                if !presence.has(other.id, (x - other.offset[0]).div_euclid(16), (z - other.offset[2]).div_euclid(16))? {
                    continue;
                }
                let areas = areas.as_ref().unwrap();
                let (place, own) = match own {
                    Some(o) => o,
                    None => {
                        let Some(place) = to_geo(x as f64, z as f64) else { return Ok(false) }; // not on Earth, so it is not drawn anyway
                        *own.insert((place, areas.rank(info.team.as_deref(), place)))
                    }
                };
                let rank = areas.rank(other.team.as_deref(), place);
                if rank < own || rank == own && other.id < world {
                    return Ok(true);
                }
            }
            Ok(false)
        };
        let hidden: Hidden = &hidden;

        let mut keys: Vec<Key> = changes.iter().map(|c| c.key).collect();
        keys.sort_by_key(|k| (k.x >> 3, k.z >> 3, *k));
        let chunks = Chunks::new(region_folder(&self.archive.join(world.to_string())), self.files.types.clone(), keys.iter().map(|k| (k.x, k.z)));
        let made: Mutex<HashMap<Key, Tile>> = Default::default();
        let mut touched = BTreeSet::new();
        // the large buffers of finished steps are not kept
        let mut meshers: Vec<Option<TileMesher>> = (0..self.threads).map(|_| Some(TileMesher::default())).collect();
        let (files, work) = (&self.files, &self.work);
        for level in 0..=TOP {
            touched.extend(keys.iter().copied());
            run(&mut meshers, &keys, |mesher, k| {
                let m = if level == 0 {
                    let m = files.detailed(mesher.as_mut().unwrap(), &chunks, hidden, true, k, offset);
                    chunks.done(k.x, k.z);
                    m?
                } else {
                    *mesher = None;
                    let mut parts = [const { None }; 4];
                    for (i, p) in parts.iter_mut().enumerate() {
                        *p = CellGrid::load(&grid_file(work, world, k.child(i as i32)), &files.types.resources.atlas.average)?;
                    }
                    if parts.iter().any(Option::is_some) { Some(files.coarse(k, &parts, offset)?) } else { None }
                };
                let file = grid_file(work, world, k);
                match m {
                    Some(m) => {
                        m.half.save(&file, packer())?;
                        if let Some(t) = m.tile {
                            made.lock().unwrap().insert(k, t);
                        }
                    }
                    None => remove(&file)?,
                }
                Ok(())
            }).map_err(Failure::Tile)?;
            keys = keys.iter().map(|k| k.parent()).collect::<BTreeSet<_>>().into_iter().collect();
        }

        let made = made.into_inner().unwrap();
        let old = t.prepare("select uri from tiles where world_id = $1 and level = $2::int4 and x = $3 and z = $4")?;
        let delete = t.prepare("delete from tiles where world_id = $1 and level = $2::int4 and x = $3 and z = $4")?;
        let insert = t.prepare("insert into tiles (world_id, level, x, z, uri, lo, hi) values ($1, $2::int4, $3, $4, $5, $6, $7) \
            on conflict (world_id, level, x, z) do update set uri = excluded.uri, lo = excluded.lo, hi = excluded.hi")?;
        for k in touched {
            let level = k.level as i32;
            let uri: Option<String> = t.query_opt(&old, &[&world, &level, &k.x, &k.z])?.map(|r| r.get(0));
            let new = made.get(&k);
            if let Some(uri) = uri.filter(|u| new.is_none_or(|t| t.uri != *u)) {
                discard(t, &uri)?;
            }
            match new {
                None => t.execute(&delete, &[&world, &level, &k.x, &k.z])?,
                Some(n) => t.execute(&insert, &[&world, &level, &k.x, &k.z, &n.uri, &n.lo, &n.hi])?,
            };
        }
        // Chunks that arrived meanwhile got a new change number and stay queued.
        let done = t.prepare("delete from dirty_tiles where world_id = $1 and x = $2 and z = $3 and change = $4")?;
        for c in changes {
            t.execute(&done, &[&world, &c.key.x, &c.key.z, &c.number])?;
        }
        Ok(self.publish_cell(t, world, top.x.div_euclid(PER_CELL), top.z.div_euclid(PER_CELL), offset)?)
    }

    // --- publishing ---

    fn publish_cell(&self, t: &mut Transaction, world: i32, cx: i32, cz: i32, offset: [i32; 3]) -> Res<()> {
        let id = format!("{world}_{cx}_{cz}");
        lock(t, &format!("cell:{id}"))?;
        let mut tiles = HashMap::new();
        for level in 0..=TOP {
            let n = CELL / ((SIZE as i32) << level);
            for r in t.query("select x, z, uri, lo, hi from tiles where world_id = $1 and level = $2::int4 and x between $3 and $4 and z between $5 and $6",
                &[&world, &(level as i32), &(cx * n), &(cx * n + n - 1), &(cz * n), &(cz * n + n - 1)])? {
                tiles.insert(Key { level, x: r.get(0), z: r.get(1) }, Tile { uri: r.get(2), lo: r.get(3), hi: r.get(4) });
            }
        }
        let grids = |k: Key| Ok(CellGrid::load(&grid_file(&self.work, world, k), &self.files.types.resources.atlas.average)?.map(Arc::new));
        let cell = self.files.write_cell(&id, cx, cz, &tiles, &grids, offset)?;
        let mut groups = BTreeSet::new(); // a fixed order avoids deadlocks
        if let Some(r) = t.query_opt("select uri, map, group_x, group_z from cells where id = $1", &[&id])? {
            let (uri, map): (String, String) = (r.get(0), r.get(1));
            if cell.as_ref().is_none_or(|c| c.uri != uri) {
                discard(t, &uri)?;
            }
            if cell.as_ref().is_none_or(|c| c.map != map) {
                discard(t, &map)?;
            }
            groups.insert((r.get::<_, i32>(2), r.get::<_, i32>(3)));
        }
        match cell {
            None => drop(t.execute("delete from cells where id = $1", &[&id])?),
            Some(c) => {
                let g = c.group();
                t.execute("insert into cells (id, uri, map, lon, lat, origin_x, origin_z, group_x, group_z, view, footprint, top, lo, hi, frame) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) on conflict (id) do update set \
                    uri = excluded.uri, map = excluded.map, lon = excluded.lon, lat = excluded.lat, origin_x = excluded.origin_x, origin_z = excluded.origin_z, group_x = excluded.group_x, group_z = excluded.group_z, view = excluded.view, footprint = excluded.footprint, \
                    top = excluded.top, lo = excluded.lo, hi = excluded.hi, frame = excluded.frame",
                    &[&id, &c.uri, &c.map, &c.lon, &c.lat, &c.x, &c.z, &g.0, &g.1, &c.view, &c.footprint, &c.top, &c.lo, &c.hi, &c.frame])?;
                groups.insert(g);
            }
        }
        for (x, z) in groups {
            t.execute("insert into groups (x, z, changed) values ($1, $2, true) on conflict (x, z) do update set changed = true", &[&x, &z])?;
        }
        Ok(())
    }

    /// Writes the groups that changed and the list of groups. The colours for the whole planet follow every ten minutes.
    fn publish_manifest(&mut self, client: &mut Client, overview_too: bool) -> Res<()> {
        let mut t = client.transaction()?;
        lock(&mut t, "manifest")?;
        for old in t.query("update groups set changed = false where changed returning x, z, uri, pictures", &[])? {
            let (x, z, uri, pictures): (i32, i32, Option<String>, Option<Vec<String>>) = (old.get(0), old.get(1), old.get(2), old.get(3));
            let cells = cells(&mut t, "where group_x = $1 and group_z = $2", &[&x, &z])?;
            let group = if cells.is_empty() { None } else { Some(self.files.write_group(&cells)?) };
            if let Some(u) = uri.filter(|u| group.as_ref().is_none_or(|g| g.uri != *u)) {
                discard(&mut t, &u)?;
            }
            for p in pictures.unwrap_or_default() {
                if group.as_ref().is_none_or(|g| !g.pictures.contains(&p)) {
                    discard(&mut t, &p)?;
                }
            }
            match group {
                None => t.execute("delete from groups where x = $1 and z = $2", &[&x, &z])?,
                Some(g) => t.execute("update groups set uri = $1, lon = $2, lat = $3, radius = $4, pictures = $5 where x = $6 and z = $7", &[&g.uri, &g.lon, &g.lat, &g.radius, &g.pictures, &x, &z])?,
            };
        }
        let known = t.query_opt("select uri, made > now() - interval '10 minutes' from overview limit 1", &[])?.map(|r| (r.get::<_, String>(0), r.get::<_, bool>(1)));
        let overview = match known {
            Some((uri, true)) if !overview_too => uri,
            old => {
                let made = self.files.write_overview(&cells(&mut t, "", &[])?)?;
                if let Some((old, _)) = old.filter(|o| o.0 != made) {
                    discard(&mut t, &old)?;
                }
                t.execute("delete from overview", &[])?;
                t.execute("insert into overview values ($1, now())", &[&made])?;
                made
            }
        };
        let groups: Vec<Group> = t.query("select uri, lon, lat, radius, pictures from groups where uri is not null order by x, z", &[])?.iter()
            .map(|r| Group { uri: r.get(0), lon: r.get(1), lat: r.get(2), radius: r.get(3), pictures: r.get::<_, Option<_>>(4).unwrap_or_default() }).collect();
        self.files.write_manifest(&groups, &overview)?;
        Ok(t.commit()?)
    }

    // --- after an update ---

    /// Everything is made again if the files are from before the format with version 4.
    fn convert_old_cells(&mut self) -> Res<()> {
        let work = self.work.clone();
        let old = self.with_client(|_, client| {
            let mut t = client.transaction()?;
            if !t.query_one("select exists (select 1 from cells where frame is null)", &[])?.get::<_, bool>(0) {
                return Ok(false);
            }
            // the coarser grids had another size
            for world in std::fs::read_dir(work).into_iter().flatten().flatten() {
                for level in MAP_LEVEL + 1..LEVELS {
                    let folder = world.path().join(level.to_string());
                    if folder.is_dir() {
                        std::fs::remove_dir_all(folder)?;
                    }
                }
            }
            t.execute("insert into garbage (uri) select uri from cells where frame is null union select map from cells where frame is null on conflict do nothing", &[])?;
            t.execute("delete from cells where frame is null", &[])?;
            t.execute("update groups set changed = true", &[])?;
            t.commit()?;
            Ok(true)
        })?;
        if old {
            println!("The map was made by an older version: converting {} tiles again", self.database.convert_again()?);
        }
        Ok(())
    }

    /// Everything is made again after a change to how blocks are drawn.
    fn convert_old_meshes(&mut self) -> Res<()> {
        let file = self.work.join("renderer-version");
        if std::fs::read_to_string(&file).is_ok_and(|v| v.trim() == RENDERER_VERSION) {
            return Ok(());
        }
        let tiles = self.database.convert_again()?;
        std::fs::create_dir_all(&self.work)?;
        std::fs::write(file, RENDERER_VERSION)?;
        if tiles > 0 {
            println!("Blocks are drawn better now: converting {tiles} tiles again");
        }
        Ok(())
    }

    /// Deletes files that were replaced more than a day ago. Does something at most every ten minutes.
    fn clean_up(&mut self) -> Res<()> {
        if Instant::now() < self.next_clean_up {
            return Ok(());
        }
        self.next_clean_up = Instant::now() + Duration::from_secs(600);
        self.with_client(|c, client| {
            c.publish_manifest(client, false)?;
            let mut t = client.transaction()?;
            // Identical tiles share a file, so it goes only when nothing uses it any more.
            let old = t.query("delete from garbage where since <= now() - interval '1 day' returning uri, \
                exists (select 1 from tiles t where t.uri = garbage.uri) or exists (select 1 from cells x where garbage.uri in (x.uri, x.map)) or exists (select 1 from groups g where g.uri = garbage.uri or garbage.uri = any(g.pictures)) or exists (select 1 from overview o where o.uri = garbage.uri)", &[])?;
            for r in old.iter().filter(|r| !r.get::<_, bool>(1)) {
                remove(&c.tiles.join(r.get::<_, String>(0)))?;
            }
            Ok(t.commit()?)
        })
    }
}

fn cells(t: &mut Transaction, filter: &str, values: &[&(dyn postgres::types::ToSql + Sync)]) -> Res<Vec<Cell>> {
    let rows = t.query(&format!("select id, uri, map, lon, lat, origin_x, origin_z, view, footprint, top, lo, hi, frame from cells {filter} order by id"), values)?;
    Ok(rows.iter().map(|r| Cell {
        id: r.get(0), uri: r.get(1), map: r.get(2), lon: r.get(3), lat: r.get(4), x: r.get(5), z: r.get(6), view: r.get(7), footprint: r.get(8), top: r.get(9), lo: r.get(10), hi: r.get(11), frame: r.get(12),
    }).collect())
}

fn grid_file(work: &Path, world: i32, k: Key) -> PathBuf {
    work.join(format!("{world}/{}/{}_{}/{}_{}.grid", k.level, k.x >> 6, k.z >> 6, k.x, k.z))
}

fn remove(file: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        r => r,
    }
}

fn setting(name: &str) -> Res<PathBuf> {
    std::env::var_os(name).map(PathBuf::from).ok_or_else(|| format!("{name} is not set").into())
}

pub fn serve(packs: &[String]) -> Res<()> {
    let database = Database::new(&setting("DATABASE_URL")?.to_string_lossy())?;
    let packs: Vec<PathBuf> = packs.iter().map(PathBuf::from).collect();
    let types = Arc::new(Types::new(Resources::load(&packs)?));
    let mut converter = LiveConverter::new(database.clone(), types, setting("ARCHIVE_DIR")?, setting("TILES_DIR")?, setting("WORK_DIR")?, threads())?;
    converter.metrics.serve()?;
    println!("Waiting for changed chunks");
    let problem = Arc::new(Mutex::new(String::new()));
    let said = problem.clone();
    std::thread::spawn(move || loop {
        let text = said.lock().unwrap().clone();
        let _ = database.beat("worker", &text); // the monitor notices a database that is down by itself
        std::thread::sleep(Duration::from_secs(30));
    });
    // for measuring: stop when nothing is waiting, and say how long it took
    let once = std::env::var_os("ONCE").is_some();
    let start = Instant::now();
    loop {
        let busy = converter.convert_next().and_then(|busy| if busy { Ok(true) } else { converter.clean_up().map(|()| false) });
        *problem.lock().unwrap() = match &busy {
            Ok(_) => String::new(),
            Err(e) => {
                eprintln!("Paused, retrying: {e}"); // database or disk trouble, not a bad tile
                e.to_string()
            }
        };
        if busy.is_err() {
            std::thread::sleep(Duration::from_secs(10));
        }
        if !busy.unwrap_or(false) {
            if once {
                println!("Done in {:.3} s", start.elapsed().as_secs_f64());
                return Ok(());
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    }
}
