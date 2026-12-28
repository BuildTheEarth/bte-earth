//! Tiles and their index: TileFiles.java and FarPictures.java, which also explain the files.
use crate::blocks::Types;
use crate::chunk::Chunks;
use crate::grid::CellGrid;
use crate::images::{png, Image};
use crate::merger::MeshBuffer;
use crate::mesher::{Hidden, TileMesher};
use crate::projection::{frame, to_geo};
use crate::resources::COLUMNS;
use crate::writer::{hash, write, Packer};
use crate::SIZE;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

pub type Error = Box<dyn std::error::Error + Send + Sync>;
pub type Res<T> = Result<T, Error>;

pub const LEVELS: usize = 6;
/// Blocks per side of an independently loaded cell.
pub const CELL: i32 = 4096;
/// The picture from above has one pixel for this many blocks. It is drawn from the half-size grids of one level.
const MAP_BLOCKS: i32 = 8;
pub const MAP_LEVEL: usize = 2;
/// Blocks per side of a group of cells.
const GROUP: i32 = CELL * 32;
/// Pixels per side of a cell's small picture.
const VIEW: usize = 16;

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug)]
pub struct Key {
    pub level: usize,
    pub x: i32,
    pub z: i32,
}

impl Key {
    pub fn parent(self) -> Key {
        Key { level: self.level + 1, x: self.x >> 1, z: self.z >> 1 }
    }
    /// In the order x + 2 * z.
    pub fn child(self, i: i32) -> Key {
        Key { level: self.level - 1, x: self.x * 2 + (i & 1), z: self.z * 2 + (i >> 1) }
    }
}

/// Lowest and highest point are in blocks.
#[derive(Clone)]
pub struct Tile {
    pub uri: String,
    pub lo: f64,
    pub hi: f64,
}

pub struct Made {
    /// None when there is nothing to see or no place for it on Earth.
    pub tile: Option<Tile>,
    /// Half-size grid for the next level; the grid itself for the last level.
    pub half: CellGrid,
}

/// What the groups say about a cell.
pub struct Cell {
    pub id: String,
    pub uri: String,
    pub map: String,
    pub lon: f64,
    pub lat: f64,
    pub x: i32,
    pub z: i32,
    pub view: Vec<u8>,
    pub footprint: Vec<u8>,
    pub top: String,
    pub lo: i32,
    pub hi: i32,
    pub frame: Vec<f64>,
}

impl Cell {
    pub fn group(&self) -> (i32, i32) {
        (self.x.div_euclid(GROUP), self.z.div_euclid(GROUP))
    }
}

pub struct Group {
    pub uri: String,
    pub lon: f64,
    pub lat: f64,
    pub radius: f64,
    /// Files it uses besides its own: the picture of the whole group from above, then those of its parts.
    pub pictures: Vec<String>,
}

#[derive(Default)]
pub struct Stats {
    pub tiles: AtomicU64,
    pub quads: AtomicU64,
    pub bytes: AtomicU64,
    pub nanos: AtomicU64,
}

/// Never leaves a half-written file under its final name.
pub fn write_file(file: &Path, data: &[u8]) -> std::io::Result<()> {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let folder = file.parent().unwrap();
    let temporary = folder.join(format!("new{}-{}.tmp", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
    let done = std::fs::write(&temporary, data).or_else(|e| {
        if e.kind() != std::io::ErrorKind::NotFound {
            return Err(e);
        }
        std::fs::create_dir_all(folder)?;
        std::fs::write(&temporary, data)
    });
    done.and_then(|()| std::fs::rename(&temporary, file)).inspect_err(|_| drop(std::fs::remove_file(&temporary)))
}

/// Called before a file is written, so that a cleanup in progress cannot delete it afterwards.
type Guard = Box<dyn Fn(&str) -> Res<()> + Send + Sync>;

pub struct TileFiles {
    pub stats: [Stats; LEVELS],
    pub types: Arc<Types>,
    out: PathBuf,
    packer: Packer,
    guard: Guard,
    /// The manifest's part about textures, once their files are written.
    textures: OnceLock<String>,
    /// Small versions of cells, and names of parts by what is in them.
    small: Mutex<Recent<Arc<Vec<u32>>>>,
    parts: Mutex<Recent<String>>,
}

impl TileFiles {
    pub fn new(types: Arc<Types>, out: &Path, packer: Packer, guard: Guard) -> Res<TileFiles> {
        for folder in ["tiles", "cells", "maps", "groups", "heads"] {
            std::fs::create_dir_all(out.join(folder))?;
        }
        let files = TileFiles { stats: Default::default(), types, out: out.to_path_buf(), packer, guard, textures: OnceLock::new(), small: Default::default(), parts: Default::default() };
        for (name, data) in &files.types.resources.head_pictures {
            files.write(&format!("heads/{name}.bin"), data)?;
        }
        Ok(files)
    }

    fn write(&self, uri: &str, data: &[u8]) -> Res<()> {
        (self.guard)(uri)?;
        Ok(write_file(&self.out.join(uri), data)?)
    }

    /// None when no chunk in the tile is generated. The offset is where the world's block 0, 0, 0 lies on the BTE grid.
    pub fn detailed(&self, mesher: &mut TileMesher, world: &Chunks, hidden: Hidden, strict: bool, k: Key, offset: [i32; 3]) -> Res<Option<Made>> {
        let start = Instant::now();
        let Some(m) = mesher.mesh(world, hidden, strict, k.x, k.z)? else { return Ok(None) };
        Ok(Some(Made { tile: self.save(k, &m.mesh, m.base_y, offset, start)?, half: m.half }))
    }

    /// Takes the half grids of the four tiles one level below.
    pub fn coarse(&self, k: Key, parts: &[Option<CellGrid>; 4], offset: [i32; 3]) -> Res<Made> {
        let start = Instant::now();
        let grid = CellGrid::join(parts, SIZE / 2, 1 << k.level);
        let tile = self.save(k, &grid.mesh(self.types.resources.atlas.white), grid.base_y, offset, start)?;
        Ok(Made { tile, half: if k.level < LEVELS - 1 { grid.half() } else { grid } })
    }

    fn save(&self, k: Key, mesh: &MeshBuffer, base_y: i32, o: [i32; 3], start: Instant) -> Res<Option<Tile>> {
        if mesh.is_empty() {
            return Ok(None);
        }
        let blocks = (SIZE as i32) << k.level;
        // such as a lobby at block 0, 0, which has no place on Earth
        let Some(place) = frame([k.x * blocks + o[0], base_y + o[1], k.z * blocks + o[2]], SIZE as i32, 1 << k.level) else { return Ok(None) };
        let data = write(mesh, &place, 1 << k.level)?;
        let name = hash(&data);
        let packed = self.packer.gzip(&data);
        // a file system cannot hold them all in one folder
        let uri = format!("tiles/{}/{name}.tile", &name[..3]);
        self.write(&uri, &packed)?;
        let s = &self.stats[k.level];
        s.tiles.fetch_add(1, Ordering::Relaxed);
        s.quads.fetch_add((mesh.rects.len() + mesh.quads.len()) as u64, Ordering::Relaxed);
        s.bytes.fetch_add(packed.len() as u64, Ordering::Relaxed);
        s.nanos.fetch_add(start.elapsed().as_nanos() as u64, Ordering::Relaxed);
        let (lo, hi) = mesh.heights();
        let up = (base_y + o[1]) as f64;
        let cell = (1 << k.level) as f64;
        Ok(Some(Tile { uri, lo: up + lo * cell, hi: up + hi * cell }))
    }

    /// Writes the index of one cell from all its tiles. None when the cell is empty.
    pub fn write_cell(&self, id: &str, cx: i32, cz: i32, tiles: &HashMap<Key, Tile>, grids: &dyn Fn(Key) -> Res<Option<Arc<CellGrid>>>, o: [i32; 3]) -> Res<Option<Cell>> {
        if tiles.is_empty() {
            return Ok(None);
        }
        let width = (CELL / MAP_BLOCKS) as usize;
        let mut view = vec![0u32; width * width];
        let mut footprint = vec![0u8; (CELL as usize / SIZE).pow(2) / 8];
        // for each level, coarsest first: x, z, name, lowest and highest point of every tile, in a fixed order
        let mut levels = vec![String::new(); LEVELS];
        let (mut lo, mut hi, mut top) = (f64::MAX, -f64::MAX, "");
        let mut keys: Vec<Key> = tiles.keys().copied().collect();
        keys.sort_by_key(|k| (k.level, k.z, k.x));
        for k in keys {
            let n = CELL / ((SIZE as i32) << k.level);
            let (x, z) = (k.x - cx * n, k.z - cz * n);
            let t = &tiles[&k];
            let name = t.uri.rsplit('/').next().and_then(|n| n.split('.').next()).unwrap_or("");
            let list = &mut levels[LEVELS - 1 - k.level];
            if !list.is_empty() {
                list.push(',');
            }
            *list += &format!("{x},{z},\"{name}\",{},{}", t.lo.floor() as i32, t.hi.ceil() as i32);
            lo = lo.min(t.lo);
            hi = hi.max(t.hi);
            if k.level == LEVELS - 1 {
                top = name;
            }
            if k.level == 0 {
                let i = (z * n + x) as usize;
                footprint[i / 8] |= 1 << (i % 8);
            }
            if k.level == MAP_LEVEL {
                if let Some(grid) = grids(k)? {
                    for (row, line) in grid.top_view().chunks_exact(grid.size).enumerate() {
                        view[(z as usize * grid.size + row) * width + x as usize * grid.size..][..grid.size].copy_from_slice(line);
                    }
                }
            }
        }
        let corner = [cx * CELL + o[0], 0, cz * CELL + o[2]];
        let middle = to_geo((cx as f64 + 0.5) * CELL as f64 + o[0] as f64, (cz as f64 + 0.5) * CELL as f64 + o[2] as f64);
        let (Some([lon, lat]), Some(frame)) = (middle, frame(corner, CELL, 1)) else { return Ok(None) };
        let map = self.picture(&png(width, width, &view))?;
        let json = format!("[{}]", levels.iter().map(|l| format!("[{l}]")).collect::<Vec<_>>().join(","));
        let uri = format!("cells/{id}.{}.json", hash(json.as_bytes()));
        self.write(&uri, json.as_bytes())?;
        Ok(Some(Cell {
            id: id.to_string(), uri, map, lon, lat, x: corner[0], z: corner[2], view: shrink(&view, width), footprint, top: top.to_string(), lo: lo.floor() as i32, hi: hi.ceil() as i32, frame: frame.to_vec(),
        }))
    }

    fn picture(&self, png: &[u8]) -> Res<String> {
        let uri = format!("maps/{}.png", hash(png));
        self.write(&uri, png)?;
        Ok(uri)
    }

    /// Takes all cells of one group, at least one, in a fixed order.
    pub fn write_group(&self, cells: &[Cell]) -> Res<Group> {
        let middle = &cells[cells.len() / 2];
        let parts = self.part_pictures(cells)?;
        let radius = cells.iter().map(|c| kilometres(middle.lon, middle.lat, c.lon, c.lat)).fold(0f64, f64::max);
        let list: Vec<String> = cells.iter().map(|c| {
            format!("{{\"id\":\"{}\",\"uri\":\"{}\",\"map\":\"{}\",\"center\":[{},{}],\"origin\":[{},{}],\"top\":\"{}\",\"heights\":[{},{}],\"frame\":[{}],\"footprint\":\"{}\",\"view\":\"{}\"}}",
                c.id, c.uri, c.map, fixed(c.lon, 5), fixed(c.lat, 5), c.x, c.z, c.top, c.lo, c.hi, c.frame.iter().map(|&v| nine_digits(v)).collect::<Vec<_>>().join(","), STANDARD.encode(&c.footprint), STANDARD.encode(&c.view))
        }).collect();
        let part_list: Vec<String> = parts.iter().map(|(k, v)| format!("[{k},\"{v}\"]")).collect();
        let json = format!("{{\"cells\":[\n{}\n],\n\"parts\":[{}]}}\n", list.join(",\n"), part_list.join(","));
        let (x, z) = middle.group();
        let uri = format!("groups/{x}_{z}.{}.json", hash(json.as_bytes()));
        self.write(&uri, json.as_bytes())?;
        let mut pictures = vec![self.group_picture(cells)?];
        pictures.extend(parts.into_values());
        Ok(Group { uri, lon: middle.lon, lat: middle.lat, radius, pictures })
    }

    /// One colour per cell for the view of the whole planet.
    pub fn write_overview(&self, cells: &[Cell]) -> Res<String> {
        let mut data = Vec::with_capacity(cells.len() * 12);
        for c in cells {
            let (mut sum, mut count) = ([0u32; 3], 0);
            for p in c.view.chunks_exact(3).filter(|p| p[0] != 0) {
                count += 1;
                (0..3).for_each(|k| sum[k] += p[k] as u32);
            }
            data.extend(c.x.to_le_bytes());
            data.extend(c.z.to_le_bytes());
            data.extend(sum.map(|s| s.checked_div(count).unwrap_or(0) as u8));
            data.push(count.min(255) as u8);
        }
        let uri = format!("overview.{}.bin", hash(&data));
        self.write(&uri, &data)?;
        Ok(uri)
    }

    pub fn write_manifest(&self, groups: &[Group], overview: &str) -> Res<()> {
        let r = &self.types.resources;
        if self.textures.get().is_none() {
            let (picture, index) = (format!("textures.{}.png", hash(&r.atlas.png)), format!("textures.{}.json", hash(&r.names)));
            self.write(&picture, &r.atlas.png)?;
            self.write(&index, &r.names)?;
            let _ = self.textures.set(format!("{{\"uri\": \"{picture}\", \"columns\": {COLUMNS}, \"rows\": {}, \"names\": \"{index}\"}}", r.atlas.rows));
        }
        let list: Vec<String> = groups.iter().map(|g| {
            format!("    {{\"uri\": \"{}\", \"center\": [{}, {}], \"radius\": {}, \"far\": \"{}\"}}", g.uri, fixed(g.lon, 3), fixed(g.lat, 3), fixed(g.radius + 0.1, 1), g.pictures[0])
        }).collect();
        let list = if list.is_empty() { "[]".to_string() } else { format!("[\n{}\n  ]", list.join(",\n")) };
        let json = format!("{{\n  \"version\": 4,\n  \"textures\": {},\n  \"overview\": \"{overview}\",\n  \"groups\": {list}\n}}\n", self.textures.get().unwrap());
        self.write("manifest.json", json.as_bytes())
    }

    // --- pictures from above of many cells at once: FarPictures.java ---

    /// The pictures of the parts of a group that have something, by the block position of their corner.
    fn part_pictures(&self, cells: &[Cell]) -> Res<BTreeMap<String, String>> {
        let mut by_part: BTreeMap<String, ((i32, i32), Vec<&Cell>)> = BTreeMap::new();
        for c in cells {
            let corner = (c.x.div_euclid(PART) * PART, c.z.div_euclid(PART) * PART);
            by_part.entry(format!("{},{}", corner.0, corner.1)).or_insert((corner, vec![])).1.push(c);
        }
        let mut out = BTreeMap::new();
        for (name, (corner, cells)) in by_part {
            let content = format!("{name}:{}", cells.iter().map(|c| format!("{},{},{}", c.x, c.z, c.map)).collect::<Vec<_>>().join(" "));
            let known = self.parts.lock().unwrap().get(&content);
            if let Some(k) = &known {
                (self.guard)(k)?;
            }
            let uri = match known.filter(|k| self.out.join(k).exists()) {
                Some(k) => k,
                None => {
                    let uri = self.picture(&self.part(corner, &cells)?)?;
                    self.parts.lock().unwrap().put(content, uri.clone());
                    uri
                }
            };
            out.insert(name, uri);
        }
        Ok(out)
    }

    fn part(&self, (left, top): (i32, i32), cells: &[&Cell]) -> Res<Vec<u8>> {
        let n = (CELL / PART_BLOCKS) as usize;
        let mut canvas = Canvas::new(PART, PART_BLOCKS);
        for c in cells {
            let (dx, dz) = (((c.x - left) / PART_BLOCKS) as usize, ((c.z - top) / PART_BLOCKS) as usize);
            for (i, &p) in self.small_map(&c.map, n)?.iter().enumerate().filter(|p| *p.1 != 0) {
                canvas.add(dx + i % n, dz + i / n, p, (p >> 24) as f32 / 255.0);
            }
        }
        Ok(canvas.png())
    }

    /// A cell's picture with n x n pixels.
    fn small_map(&self, map: &str, n: usize) -> Res<Arc<Vec<u32>>> {
        if let Some(s) = self.small.lock().unwrap().get(map) {
            return Ok(s);
        }
        let image = match std::fs::read(self.out.join(map)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Arc::new(vec![0; n * n])), // the cell is made again soon
            data => Image::read(&data?).ok_or_else(|| format!("{map} is damaged"))?,
        };
        let (size, each) = (image.width, image.width / n);
        let out: Vec<u32> = (0..n * n).map(|i| {
            let (mut sum, mut count) = ([0u32; 3], 0);
            for k in 0..each * each {
                let c = image.pixels[(i / n * each + k / each) * size + i % n * each + k % each];
                if c >> 24 != 0 {
                    count += 1;
                    (0..3).for_each(|p| sum[p] += c >> (16 - 8 * p) & 255);
                }
            }
            if count == 0 { 0 } else { (255 * count / (each * each) as u32).max(1) << 24 | sum[0] / count << 16 | sum[1] / count << 8 | sum[2] / count }
        }).collect();
        let out = Arc::new(out);
        self.small.lock().unwrap().put(map.to_string(), out.clone());
        Ok(out)
    }

    /// The picture of a whole group, from the small pictures in its list of cells.
    fn group_picture(&self, cells: &[Cell]) -> Res<String> {
        let (x, z) = cells[0].group();
        let mut canvas = Canvas::new(GROUP, GROUP_BLOCKS);
        let blocks = CELL / VIEW as i32;
        let each = GROUP_BLOCKS / blocks;
        for c in cells {
            for (i, v) in c.view.chunks_exact(3).enumerate().filter(|v| v.1[0] != 0) {
                let i = i as i32;
                let at = |from: i32, step: i32| ((from + step * blocks) / GROUP_BLOCKS) as usize;
                canvas.add(at(c.x - x * GROUP, i % VIEW as i32), at(c.z - z * GROUP, i / VIEW as i32), (v[0] as u32) << 16 | (v[1] as u32) << 8 | v[2] as u32, 1.0 / (each * each) as f32);
            }
        }
        self.picture(&canvas.png())
    }
}

/// Blocks per side of a part of a group, and per pixel of its picture.
const PART: i32 = CELL * 8;
const PART_BLOCKS: i32 = 64;
/// Blocks per pixel of the picture of a whole group.
const GROUP_BLOCKS: i32 = 1024;

/// Colours that add up in the pixels they touch.
struct Canvas {
    size: usize,
    /// Red, green, blue and how many were added.
    sums: Vec<[f32; 4]>,
}

impl Canvas {
    /// Cells may be shifted by any distance, so some reach over the far edges.
    fn new(blocks: i32, per_pixel: i32) -> Canvas {
        let size = ((blocks + CELL) / per_pixel) as usize;
        Canvas { size, sums: vec![[0.0; 4]; size * size] }
    }
    fn add(&mut self, x: usize, z: usize, rgb: u32, share: f32) {
        let s = &mut self.sums[z * self.size + x];
        for (c, sum) in s[..3].iter_mut().enumerate() {
            *sum += (rgb >> (16 - 8 * c) & 255) as f32 * share;
        }
        s[3] += share;
    }
    fn png(&self) -> Vec<u8> {
        use crate::math::round;
        let pixels: Vec<u32> = self.sums.iter().map(|s| {
            if s[3] <= 0.0 {
                return 0;
            }
            s[..3].iter().fold(round(s[3] * 255.0).clamp(1, 255) as u32, |color, v| color << 8 | round(v / s[3]).min(255) as u32)
        }).collect();
        png(self.size, self.size, &pixels)
    }
}

/// Remembers what was used last: about 50 MB of small pictures.
struct Recent<V> {
    count: u64,
    known: HashMap<String, (u64, V)>,
}

impl<V> Default for Recent<V> {
    fn default() -> Self {
        Recent { count: 0, known: HashMap::new() }
    }
}

impl<V: Clone> Recent<V> {
    fn get(&mut self, key: &str) -> Option<V> {
        self.count += 1;
        let v = self.known.get_mut(key)?;
        v.0 = self.count;
        Some(v.1.clone())
    }
    fn put(&mut self, key: String, value: V) {
        self.count += 1;
        self.known.insert(key, (self.count, value));
        if self.known.len() > 3000 {
            let mut used: Vec<u64> = self.known.values().map(|v| v.0).collect();
            used.sort_unstable();
            let half = used[used.len() / 2];
            self.known.retain(|_, v| v.0 > half);
        }
    }
}

/// Averages what there is. A pixel stays black unless at least a quarter of it is covered.
fn shrink(image: &[u32], width: usize) -> Vec<u8> {
    let n = width / VIEW;
    let mut out = vec![0; VIEW * VIEW * 3];
    for i in 0..VIEW * VIEW {
        let (mut sum, mut count) = ([0u32; 3], 0);
        for k in 0..n * n {
            let c = image[(i / VIEW * n + k / n) * width + i % VIEW * n + k % n];
            if c >> 24 != 0 {
                count += 1;
                (0..3).for_each(|p| sum[p] += c >> (16 - 8 * p) & 255);
            }
        }
        if count as usize * 4 >= n * n {
            (0..3).for_each(|p| out[i * 3 + p] = (sum[p] / count).max(1) as u8);
        }
    }
    out
}

fn kilometres(lon1: f64, lat1: f64, lon2: f64, lat2: f64) -> f64 {
    use crate::math::Degrees;
    let (a, b) = (lat1.to_radians_java(), lat2.to_radians_java());
    let (u, v) = (((b - a) / 2.0).sin(), ((lon2 - lon1).to_radians_java() / 2.0).sin());
    2.0 * 6371.0 * (u * u + a.cos() * b.cos() * v * v).sqrt().min(1.0).asin()
}

/// The shortest digits that stand for a number, rounded half up as Java does, and the power of ten of the first one.
fn digits(v: f64, count: impl Fn(i32) -> i32) -> (Vec<u8>, i32) {
    let text = format!("{:e}", v.abs());
    let (mantissa, power) = text.split_once('e').unwrap();
    let mut power: i32 = power.parse().unwrap();
    let mut d: Vec<u8> = mantissa.bytes().filter(|b| *b != b'.').map(|b| b - b'0').collect();
    let keep = count(power);
    if keep < 0 {
        return (vec![], power);
    }
    let up = d.get(keep as usize).is_some_and(|&d| d >= 5);
    d.resize(keep as usize, 0);
    if up {
        match d.iter().rposition(|&d| d < 9) {
            Some(i) => {
                d[i] += 1;
                d[i + 1..].fill(0);
            }
            None => {
                d.fill(0);
                d.insert(0, 1);
                power += 1;
            }
        }
    }
    (d, power)
}

/// Like "%.5f" in Java.
fn fixed(v: f64, places: i32) -> String {
    let (d, power) = digits(v, |p| p + 1 + places);
    let at = |p: i32| if d.is_empty() || p > power { '0' } else { d.get((power - p) as usize).map_or('0', |d| (d + b'0') as char) };
    let mut out: String = if v.is_sign_negative() { "-".into() } else { String::new() };
    out.extend((0..=power.max(0)).rev().map(at));
    if places > 0 {
        out.push('.');
        out.extend((1..=places).map(|p| at(-p)));
    }
    out
}

/// Like "%.9g" in Java.
fn nine_digits(v: f64) -> String {
    if v == 0.0 {
        return fixed(v, 8);
    }
    let (d, power) = digits(v, |_| 9);
    if (-4..9).contains(&power) {
        return fixed(v, 8 - power);
    }
    let d: String = d[..9].iter().map(|d| (d + b'0') as char).collect();
    format!("{}{}.{}e{}{:02}", if v < 0.0 { "-" } else { "" }, &d[..1], &d[1..], if power < 0 { '-' } else { '+' }, power.abs())
}

#[test]
fn numbers_like_java() {
    for (v, want) in [(0.00001234567895, "1.23456790e-05"), (4012345.678912, "4012345.68"), (-0.5, "-0.500000000"), (0.0, "0.00000000"), (9.9999999996, "10.0000000"), (0.000123, "0.000123000000"), (0.00009999999999, "0.000100000000")] {
        assert_eq!(nine_digits(v), want);
    }
    for (v, places, want) in [(4.355555, 5, "4.35556"), (0.05, 1, "0.1"), (-0.000001, 5, "-0.00000"), (99.96, 1, "100.0"), (0.00004, 3, "0.000"), (50.8503, 5, "50.85030"), (0.6, 0, "1")] {
        assert_eq!(fixed(v, places), want);
    }
}
