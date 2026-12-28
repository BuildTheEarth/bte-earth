//! CellGrid.java.
use crate::merger::{FaceMerger, Look, MeshBuffer};
use crate::resources::{multiply, scale};
use crate::writer::Packer;
use std::collections::HashMap;
use std::path::Path;

pub const EMPTY: u64 = 0;
pub const HIDDEN: u64 = 1;
const VISIBLE: u64 = 1 << 63;
const WATER: u64 = 1 << 62;
const WET_SHIFT: u32 = 53;
const LOOKS_WET: u64 = 256 / 4;
const ALIKE: i32 = 24;
const ALIKE_SIDE: i32 = 40;
const ROUND: i32 = 32;
const STEPS: usize = 255 / ROUND as usize + 1;

/// How a solid cell looks from afar: colours of the upward face and of the others.
pub fn look(top: i32, side: i32) -> u64 {
    VISIBLE | (top as u64) << 24 | side as u64
}
/// Makes a look count as water, which stays visible from further away than other narrow things.
pub fn water(look: u64) -> u64 {
    look | WATER | 256 << WET_SHIFT
}
fn top(c: u64) -> i32 {
    (c >> 24 & 0xFFFFFF) as i32
}
fn side(c: u64) -> i32 {
    (c & 0xFFFFFF) as i32
}

/// Adds up colours.
#[derive(Default, Clone, Copy)]
struct Mix {
    r: i64,
    g: i64,
    b: i64,
    n: i64,
}

impl Mix {
    fn add(&mut self, rgb: i32) {
        self.r += (rgb >> 16 & 255) as i64;
        self.g += (rgb >> 8 & 255) as i64;
        self.b += (rgb & 255) as i64;
        self.n += 1;
    }
    fn color(&self) -> i32 {
        let n = self.n;
        ((self.r + n / 2) / n << 16 | (self.g + n / 2) / n << 8 | (self.b + n / 2) / n) as i32
    }
}

pub struct CellGrid {
    pub size: usize,
    pub height: usize,
    pub base_y: i32,
    pub cells: Vec<u64>,
}

/// Colours of the faces to one side, so far.
struct Paint {
    colors: Vec<i32>,
    levels: Vec<i32>,
    mixes: Vec<Mix>,
}

fn step(c: i32) -> usize {
    (((c >> 16 & 255) / ROUND) as usize * STEPS + ((c >> 8 & 255) / ROUND) as usize) * STEPS + ((c & 255) / ROUND) as usize
}

impl Paint {
    /// Cells have to come in the order y, z, x.
    fn color(&mut self, face: usize, size: usize, x: usize, y: i32, z: usize, wanted: i32) -> i32 {
        let (axis, i) = (face >> 1, z * size + x);
        let mut best = self.mixes[step(wanted)].color();
        let mut least = if face == 3 { ALIKE } else { ALIKE_SIDE } + 1;
        for k in 0..3 {
            if k == axis || k == 0 && x == 0 || k == 2 && z == 0 {
                continue;
            }
            let j = match k { 0 => i - 1, 1 => i, _ => i - size };
            if self.levels[j] != if k == 1 { y - 1 } else { y } {
                continue;
            }
            let c = self.colors[j];
            let away = |shift: i32| ((c >> shift & 255) - (wanted >> shift & 255)).abs();
            let d = away(16).max(away(8)).max(away(0));
            if d < least {
                (least, best) = (d, c);
            }
        }
        self.colors[i] = best;
        self.levels[i] = y;
        best
    }
}

impl CellGrid {
    pub fn new(size: usize, height: usize, base_y: i32) -> CellGrid {
        CellGrid { size, height, base_y, cells: vec![EMPTY; size * size * height] }
    }

    pub fn copy(&self) -> CellGrid {
        CellGrid { cells: self.cells.clone(), ..*self }
    }

    #[inline]
    pub fn index(&self, x: usize, y: usize, z: usize) -> usize {
        (y * self.size + z) * self.size + x
    }

    pub fn half(&self) -> CellGrid {
        let mut out = CellGrid::new(self.size / 2, self.height.div_ceil(2), self.base_y);
        let (size, layer) = (self.size, self.size * self.size);
        let mut at = 0;
        for y in 0..out.height {
            for z in 0..out.size {
                for x in 0..out.size {
                    let i = self.index(x * 2, y * 2, z * 2);
                    let row = |i: usize| -> [u64; 2] { self.cells.get(i..i + 2).map_or([EMPTY; 2], |c| [c[0], c[1]]) };
                    let (a, b, c, d) = (row(i), row(i + size), row(i + layer), row(i + layer + size));
                    // in the order x, z, y
                    let children = [a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]];
                    out.cells[at] = if children[0] <= HIDDEN && children.iter().all(|&c| c == children[0]) { children[0] } else { blend(&children) };
                    at += 1;
                }
            }
        }
        out
    }

    pub fn join(parts: &[Option<CellGrid>; 4], part_size: usize, cell_blocks: i32) -> CellGrid {
        let there = || parts.iter().flatten();
        let min = there().map(|p| p.base_y).min().unwrap();
        let max = there().map(|p| p.base_y + p.height as i32 * cell_blocks).max().unwrap();
        let mut out = CellGrid::new(part_size * 2, ((max - min) / cell_blocks) as usize, min);
        for (i, p) in parts.iter().enumerate() {
            let Some(p) = p else { continue };
            let dy = ((p.base_y - min) / cell_blocks) as usize;
            for y in 0..p.height {
                for z in 0..part_size {
                    let (from, to) = (p.index(0, y, z), out.index((i & 1) * part_size, y + dy, z + (i >> 1) * part_size));
                    out.cells[to..to + part_size].copy_from_slice(&p.cells[from..from + part_size]);
                }
            }
        }
        out
    }

    /// Draws the visible cells as cubes, in units of one cell.
    pub fn mesh(&self, white: i32) -> MeshBuffer {
        let size = self.size;
        let mut ids: HashMap<(usize, i32), i32> = HashMap::new();
        let mut looks = vec![Look::default()];
        let mut merger = FaceMerger::default();
        merger.start(size, self.height);
        let mut paints: Vec<Paint> =
            (0..6).map(|_| Paint { colors: vec![0; size * size], levels: vec![-2; size * size], mixes: vec![Mix::default(); STEPS * STEPS * STEPS] }).collect();
        for &c in self.cells.iter().filter(|&&c| c > HIDDEN) {
            for (face, p) in paints.iter_mut().enumerate() {
                let c = if face == 3 { top(c) } else { side(c) };
                p.mixes[step(c)].add(c);
            }
        }
        let layer = size * size;
        for y in 0..self.height {
            for z in 0..size {
                for x in 0..size {
                    let i = self.index(x, y, z);
                    let c = self.cells[i];
                    if c <= HIDDEN {
                        continue;
                    }
                    for face in 0..6 {
                        let covered = match face {
                            0 => x > 0 && self.cells[i - 1] != EMPTY,
                            1 => x < size - 1 && self.cells[i + 1] != EMPTY,
                            2 => y == 0 || self.cells[i - layer] != EMPTY,
                            3 => y < self.height - 1 && self.cells[i + layer] != EMPTY,
                            4 => z > 0 && self.cells[i - size] != EMPTY,
                            _ => z < size - 1 && self.cells[i + size] != EMPTY,
                        };
                        if covered {
                            continue;
                        }
                        let color = scale(paints[face].color(face, size, x, y as i32, z, if face == 3 { top(c) } else { side(c) }), crate::resources::shade(face as i32 >> 1, face & 1 == 1));
                        let (along, a, b) = match face >> 1 { 0 => (x, z, y), 1 => (y, x, z), _ => (z, x, y) };
                        let id = *ids.entry((face, color)).or_insert_with(|| {
                            let axis = face as i32 >> 1;
                            looks.push(Look { axis, positive: face & 1 == 1, texture: white, color, kind: 0, ua: 1, ub: 0, va: 0, vb: if axis == 1 { 1 } else { -1 } });
                            looks.len() as i32 - 1
                        });
                        merger.add(face, (along + (face & 1)) as i32 * 16, a, b, id);
                    }
                }
            }
        }
        let mut out = MeshBuffer::default();
        merger.emit(&looks, &mut out);
        out
    }

    /// The same file as Java's, so either could go on with the other's work.
    pub fn save(&self, file: &Path, packer: Packer) -> std::io::Result<()> {
        let mut data = Vec::with_capacity(16 + self.cells.len() * 8);
        for n in [-1, self.size as i32, self.height as i32, self.base_y] {
            data.extend(n.to_be_bytes());
        }
        data.extend(self.cells.iter().flat_map(|c| c.to_be_bytes()));
        crate::files::write_file(file, &packer.gzip(&data))
    }

    /// None if the file does not exist. Older files name textures, so the average colours of those are needed.
    pub fn load(file: &Path, average: &[i32]) -> Result<Option<CellGrid>, String> {
        let packed = match std::fs::read(file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            p => p.map_err(|e| e.to_string())?,
        };
        let damaged = || format!("{} is damaged", file.display());
        // gzip ends with the length of the data
        let length = packed.last_chunk::<4>().map(|l| u32::from_le_bytes(*l) as usize).filter(|&l| l >= 16).ok_or_else(damaged)?;
        let mut data = vec![0; length];
        libdeflater::Decompressor::new().gzip_decompress(&packed, &mut data).map_err(|_| damaged())?;
        let int = |i: usize| i32::from_be_bytes(data[i * 4..][..4].try_into().unwrap());
        let old = int(0) != -1;
        let first = !old as usize;
        let mut cells: Vec<u64> = data[(first + 3) * 4..].chunks_exact(8).map(|c| u64::from_be_bytes(c.try_into().unwrap())).collect();
        if old {
            cells.iter_mut().for_each(|c| *c = from_textures(*c, average));
        }
        let grid = CellGrid { size: int(first) as usize, height: int(first + 1) as usize, base_y: int(first + 2), cells };
        if grid.cells.len() == grid.size * grid.size * grid.height { Ok(Some(grid)) } else { Err(damaged()) }
    }

    /// Colours seen from straight above, 0 where there is nothing.
    pub fn top_view(&self) -> Vec<u32> {
        let layer = self.size * self.size;
        (0..layer).map(|i| {
            let seen = (0..self.height).rev().map(|y| self.cells[y * layer + i]).find(|&c| c > HIDDEN);
            seen.map_or(0, |c| 0xFF000000 | top(c) as u32)
        }).collect()
    }
}

/// Older cells have the numbers of two textures, a tint, and which of them have that tint. They are used until everything around them is converted again.
fn from_textures(c: u64, average: &[i32]) -> u64 {
    if c <= HIDDEN {
        return c;
    }
    let color = |shift: u32, tinted: u32| {
        let color = average[(c >> shift & 8191) as usize];
        if c >> tinted & 1 == 1 { multiply(color, side(c)) } else { color }
    };
    look(color(38, 51), color(25, 52)) | c & (WATER | 511 << WET_SHIFT)
}

/// How eight cells look as one.
fn blend(children: &[u64; 8]) -> u64 {
    let (mut solid, mut wet, mut columns, mut seen) = (0, 0, 0, 0);
    let (mut tops, mut sides, mut waters) = (Mix::default(), Mix::default(), Mix::default());
    for i in (0..8).rev() {
        let c = children[i];
        if c == EMPTY {
            continue;
        }
        solid += 1;
        let column = 1 << (i & 3);
        // the upper one of each column is what one sees
        if columns & column == 0 {
            columns |= column;
            wet += c >> WET_SHIFT & 511;
        }
        if c == HIDDEN {
            continue;
        }
        if c & WATER != 0 {
            waters.add(top(c));
            continue;
        }
        sides.add(side(c));
        // not what lies below another one
        if seen & column == 0 {
            seen |= column;
            tops.add(top(c));
        }
    }
    if solid < 4 {
        return EMPTY;
    }
    wet /= 4;
    let look = if waters.n > 0 && (wet >= LOOKS_WET || sides.n == 0) {
        look(waters.color(), waters.color()) | WATER
    } else if sides.n > 0 {
        look(tops.color(), sides.color())
    } else {
        return HIDDEN;
    };
    look | wet << WET_SHIFT
}
