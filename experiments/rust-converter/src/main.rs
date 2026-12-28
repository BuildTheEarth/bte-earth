//! The converter in Rust: Main.java and TilesetBuilder.java. See README.md.
//!
//! Usage: converter WORLD_FOLDER OUTPUT_FOLDER RESOURCE_PACK... [--region X,Z]
//!    or: converter serve RESOURCE_PACK..., with settings from DATABASE_URL, ARCHIVE_DIR, TILES_DIR and WORK_DIR
mod blocks;
mod chunk;
mod files;
mod grid;
mod images;
mod live;
mod math;
mod merger;
mod mesher;
mod metrics;
mod packs;
mod projection;
mod resources;
mod store;
mod writer;

use files::{Key, Res, TileFiles, CELL, LEVELS, MAP_LEVEL};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Blocks or cells per side of a tile.
pub const SIZE: usize = 128;

/// Runs a job for every key on some threads, each of which has a state of its own. Finishes all of them even if some fail.
fn run<S: Send>(states: &mut [S], keys: &[Key], job: impl Fn(&mut S, Key) -> Res<()> + Sync) -> Res<()> {
    let (next, failed) = (AtomicUsize::new(0), Mutex::new(None));
    std::thread::scope(|s| {
        for state in &mut states[..] {
            s.spawn(|| {
                while let Some(&k) = keys.get(next.fetch_add(1, Ordering::Relaxed)) {
                    // a mistake in the program must not stop the converter either
                    let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job(state, k))).unwrap_or_else(|_| Err("unexpected error, see above".into()));
                    if let Err(e) = done {
                        *failed.lock().unwrap() = Some(e);
                    }
                }
            });
        }
    });
    failed.into_inner().unwrap().map_or(Ok(()), Err)
}

/// Folder with the region files of the usual dimension.
fn region_folder(world: &Path) -> PathBuf {
    let new = world.join("dimensions/minecraft/overworld");
    if !new.is_dir() && world.join("region").is_dir() { world.join("region") } else { new.join("region") }
}

/// Converts a whole world, or some of its regions, in one go.
fn build(world: &Path, regions: &[(i32, i32)], files: &TileFiles, threads: usize) -> Res<()> {
    const PER_REGION: i32 = 512 / SIZE as i32;
    let mut keys: Vec<Key> = regions.iter().flat_map(|r| (0..PER_REGION * PER_REGION).map(|i| Key { level: 0, x: r.0 * PER_REGION + i % PER_REGION, z: r.1 * PER_REGION + i / PER_REGION })).collect();
    keys.sort_by_key(|k| (k.x >> 3, k.z >> 3, *k));
    let chunks = chunk::Chunks::new(region_folder(world), files.types.clone(), keys.iter().map(|k| (k.x, k.z)));
    let (tiles, grids) = (Mutex::new(HashMap::new()), Mutex::new(HashMap::new()));
    let keep = |k: Key, m: Option<files::Made>| {
        let Some(m) = m else { return };
        if let Some(t) = m.tile {
            tiles.lock().unwrap().insert(k, t);
        }
        grids.lock().unwrap().insert(k, m.half);
    };
    let mut meshers: Vec<_> = (0..threads).map(|_| mesher::TileMesher::default()).collect();
    run(&mut meshers, &keys, |mesher, k| {
        let made = files.detailed(mesher, &chunks, &|_, _| Ok(false), false, k, [0; 3]);
        chunks.done(k.x, k.z);
        keep(k, made?);
        Ok(())
    })?;
    drop(meshers);
    let mut views = HashMap::new();
    for level in 1..LEVELS {
        let parents: BTreeSet<Key> = grids.lock().unwrap().keys().filter(|k| k.level == level - 1).map(|k| k.parent()).collect();
        run(&mut vec![(); threads], &parents.into_iter().collect::<Vec<_>>(), |_, k| {
            let parts = { let mut g = grids.lock().unwrap(); std::array::from_fn(|i| g.remove(&k.child(i as i32))) };
            keep(k, Some(files.coarse(k, &parts, [0; 3])?));
            Ok(())
        })?;
        if level == MAP_LEVEL {
            views = grids.lock().unwrap().iter().map(|(k, g)| (*k, Arc::new(g.copy()))).collect();
        }
    }

    let mut cells: BTreeMap<String, ((i32, i32), HashMap<Key, files::Tile>)> = BTreeMap::new();
    for (k, t) in tiles.into_inner().unwrap() {
        let n = CELL / ((SIZE as i32) << k.level);
        let c = (k.x.div_euclid(n), k.z.div_euclid(n));
        cells.entry(format!("{}_{}", c.0, c.1)).or_insert((c, HashMap::new())).1.insert(k, t);
    }
    let mut index = Vec::new();
    for (id, ((x, z), tiles)) in &cells {
        index.extend(files.write_cell(id, *x, *z, tiles, &|k| Ok(views.get(&k).cloned()), [0; 3])?);
    }
    let overview = files.write_overview(&index)?;
    let mut groups: BTreeMap<String, Vec<files::Cell>> = BTreeMap::new();
    for c in index {
        let g = c.group();
        groups.entry(format!("{}_{}", g.0, g.1)).or_default().push(c);
    }
    let groups: Vec<_> = groups.values().map(|g| files.write_group(g)).collect::<Res<_>>()?;
    files.write_manifest(&groups, &overview)
}

/// The library that packs the files. The one from zlib-rs makes the same sizes as Java's and is slower.
fn packer() -> writer::Packer {
    if std::env::var("PACKER").is_ok_and(|p| p == "zlib") { writer::Packer::Zlib } else { writer::Packer::Libdeflate }
}

fn threads() -> usize {
    std::env::var("THREADS").ok().and_then(|t| t.parse().ok()).filter(|&t| t > 0).unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get()))
}

fn convert(args: &[String]) -> Res<()> {
    let mut paths: Vec<PathBuf> = Vec::new();
    let mut only = None;
    let mut args = args.iter();
    while let Some(a) = args.next() {
        if a == "--region" { only = args.next() } else { paths.push(a.into()) }
    }
    if paths.len() < 3 {
        return Err("Usage: converter WORLD_FOLDER OUTPUT_FOLDER RESOURCE_PACK... [--region X,Z]".into());
    }
    let types = Arc::new(blocks::Types::new(resources::Resources::load(&paths[2..])?));
    let mut regions = Vec::new();
    for f in std::fs::read_dir(region_folder(&paths[0]))? {
        let name = f?.file_name().to_string_lossy().into_owned();
        let Some((x, z)) = name.strip_prefix("r.").and_then(|n| n.strip_suffix(".mca")).and_then(|n| n.split_once('.')) else { continue };
        if let (Ok(x), Ok(z)) = (x.parse::<i32>(), z.parse::<i32>()) {
            if only.is_none_or(|o| *o == format!("{x},{z}")) {
                regions.push((x, z));
            }
        }
    }
    let (threads, start) = (threads(), Instant::now());
    let files = TileFiles::new(types, &paths[1], packer(), Box::new(|_| Ok(())))?;
    build(&paths[0], &regions, &files, threads)?;
    let (seconds, km2) = (start.elapsed().as_secs_f64(), regions.len() as f64 * 0.512 * 0.512);
    println!("{} regions ({km2:.2} million blocks of ground) in {seconds:.1} s on {threads} threads", regions.len());
    println!("level  tiles      quads      MB  MB/km2  ms/tile");
    let mut all = 0.0;
    for (i, s) in files.stats.iter().enumerate() {
        let [tiles, quads, bytes, nanos] = [&s.tiles, &s.quads, &s.bytes, &s.nanos].map(|n| n.load(Ordering::Relaxed));
        let mb = bytes as f64 / 1e6;
        all += mb;
        println!("{i:5} {tiles:6} {quads:10} {mb:7.2} {:7.2} {:8.0}", mb / km2, nanos as f64 / 1e6 / tiles.max(1) as f64);
    }
    println!("total {all:.2} MB, {:.2} MB/km2, {:.1} core-seconds/km2", all / km2, seconds * threads as f64 / km2);
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let done = match args.first().map(String::as_str) {
        Some("serve") if args.len() > 1 => live::serve(&args[1..]),
        _ => convert(&args),
    };
    if let Err(e) = done {
        eprintln!("{e}");
        std::process::exit(1);
    }
}
