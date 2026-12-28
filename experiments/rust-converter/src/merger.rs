//! FaceMerger.java and MeshBuffer.java.
use std::collections::HashMap;

/// Everything two faces must share to be merged.
#[derive(Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct Look {
    pub axis: i32,
    pub positive: bool,
    pub texture: i32,
    pub color: i32,
    pub kind: i32,
    pub ua: i32,
    pub ub: i32,
    pub va: i32,
    pub vb: i32,
}

pub struct Quad {
    pub position: [f32; 12],
    pub uv: [f32; 8],
    pub color: i32,
    pub texture: i32,
    pub kind: i32,
}

#[derive(Default)]
pub struct MeshBuffer {
    /// Plane in 1/16 cell, a, b, width, height.
    pub rects: Vec<([i32; 5], Look)>,
    pub quads: Vec<Quad>,
    /// Heads with their own picture: x, y, z, turn, index of the picture.
    pub heads: Vec<[i32; 5]>,
    pub pictures: Vec<String>,
}

impl MeshBuffer {
    pub fn add_head(&mut self, x: usize, y: usize, z: usize, turn: i32, picture: &str) {
        let i = self.pictures.iter().position(|p| p == picture).unwrap_or_else(|| {
            self.pictures.push(picture.to_string());
            self.pictures.len() - 1
        });
        self.heads.push([x as i32, y as i32, z as i32, turn, i as i32]);
    }

    pub fn is_empty(&self) -> bool {
        self.rects.is_empty() && self.quads.is_empty() && self.heads.is_empty()
    }

    /// Lowest and highest point, in cells.
    pub fn heights(&self) -> (f64, f64) {
        let (mut lo, mut hi) = (f64::MAX, -f64::MAX);
        for q in &self.quads {
            for c in 0..4 {
                let y = q.position[c * 3 + 1] as f64;
                lo = lo.min(y);
                hi = hi.max(y);
            }
        }
        for h in &self.heads {
            lo = lo.min(h[1] as f64);
            hi = hi.max((h[1] + 1) as f64);
        }
        for (r, look) in &self.rects {
            let flat = look.axis == 1;
            lo = lo.min(if flat { r[0] as f64 / 16.0 } else { r[2] as f64 });
            hi = hi.max(if flat { r[0] as f64 / 16.0 } else { (r[2] + r[4]) as f64 });
        }
        (lo, hi)
    }
}

/// Only the rows from first to last have any faces.
struct Grid {
    side: usize,
    offset16: i32,
    layer: i32,
    faces: Vec<i32>,
    first: usize,
    last: usize,
}

/// Most numbers in all spare grids together.
const MOST_SPARE: usize = 8 << 20;

#[derive(Default)]
pub struct FaceMerger {
    size: usize,
    height: usize,
    grids: Vec<Grid>,
    /// Number of the grid + 1 for the first layer of each plane, by side and offset.
    first: [Vec<u32>; 6],
    others: HashMap<(usize, i32, i32), usize>,
    spare: Vec<Vec<i32>>,
    spare_size: usize,
}

impl FaceMerger {
    pub fn start(&mut self, size: usize, height: usize) {
        (self.size, self.height) = (size, height);
        for side in 0..6 {
            self.first[side].clear();
            self.first[side].resize(if side >> 1 == 1 { height } else { size } * 16 + 1, 0);
        }
    }

    fn grid(&mut self, side: usize, offset16: i32, layer: i32) -> usize {
        let direct = layer == 0 && offset16 >= 0 && (offset16 as usize) < self.first[side].len();
        if direct {
            let g = self.first[side][offset16 as usize];
            if g > 0 {
                return g as usize - 1;
            }
        } else if let Some(&g) = self.others.get(&(side, offset16, layer)) {
            return g;
        }
        let length = self.size * if side >> 1 == 1 { self.size } else { self.height };
        let mut faces = self.spare.pop().unwrap_or_default(); // all zero
        self.spare_size -= faces.len();
        if faces.len() < length {
            faces = vec![0; length];
        }
        self.grids.push(Grid { side, offset16, layer, faces, first: usize::MAX, last: 0 });
        if direct {
            self.first[side][offset16 as usize] = self.grids.len() as u32;
        } else {
            self.others.insert((side, offset16, layer), self.grids.len() - 1);
        }
        self.grids.len() - 1
    }

    #[inline]
    pub fn add(&mut self, side: usize, offset16: i32, a: usize, b: usize, look: i32) {
        let at = b * self.size + a;
        for layer in 0.. {
            let i = self.grid(side, offset16, layer);
            let g = &mut self.grids[i];
            let there = g.faces[at];
            if there != 0 && there != look {
                continue;
            }
            g.faces[at] = look;
            g.first = g.first.min(b);
            g.last = g.last.max(b);
            return;
        }
    }

    pub fn emit(&mut self, looks: &[Look], out: &mut MeshBuffer) {
        let size = self.size;
        // neighbouring planes in order: similar vertices next to each other compress far better
        self.grids.sort_unstable_by_key(|g| (g.side, g.offset16, g.layer));
        for g in self.grids.drain(..) {
            let mut grid = g.faces;
            for b in g.first..g.last + 1 {
                let mut a = 0;
                while a < size {
                    let id = grid[b * size + a];
                    if id == 0 {
                        a += 1;
                        continue;
                    }
                    let (mut w, mut h) = (1, 1);
                    while a + w < size && grid[b * size + a + w] == id {
                        w += 1;
                    }
                    // the file has one byte for each side
                    while b + h <= g.last && h < 256 && grid[(b + h) * size + a..][..w].iter().all(|&i| i == id) {
                        h += 1;
                    }
                    for j in 0..h {
                        grid[(b + j) * size + a..][..w].fill(0);
                    }
                    out.rects.push(([g.offset16, a as i32, b as i32, w as i32, h as i32], looks[id as usize]));
                    a += w;
                }
            }
            if self.spare_size + grid.len() <= MOST_SPARE {
                self.spare_size += grid.len();
                self.spare.push(grid);
            }
        }
        self.others.clear();
    }
}
