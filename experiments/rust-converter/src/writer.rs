//! TileWriter.java, which also explains the format.
use crate::math::round;
use crate::merger::{Look, MeshBuffer};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;

#[derive(Clone, Copy)]
pub enum Packer {
    Zlib,
    Libdeflate,
}

impl Packer {
    pub fn gzip(self, data: &[u8]) -> Vec<u8> {
        match self {
            Packer::Zlib => {
                let mut z = flate2::write::GzEncoder::new(Vec::with_capacity(data.len() / 4), flate2::Compression::new(6));
                z.write_all(data).unwrap();
                z.finish().unwrap()
            }
            Packer::Libdeflate => {
                thread_local!(static PACKER: std::cell::RefCell<libdeflater::Compressor> = std::cell::RefCell::new(libdeflater::Compressor::new(libdeflater::CompressionLvl::new(6).unwrap())));
                PACKER.with_borrow_mut(|p| {
                    let mut out = vec![0; p.gzip_compress_bound(data.len())];
                    let n = p.gzip_compress(data, &mut out).unwrap();
                    out.truncate(n);
                    out
                })
            }
        }
    }
}

/// A table that is filled row by row and stored column by column.
struct Columns {
    data: Vec<u8>,
    rows: usize,
    width: usize,
    row: usize,
    column: usize,
}

impl Columns {
    fn new(rows: usize, width: usize) -> Self {
        Columns { data: vec![0; rows * width], rows, width, row: 0, column: 0 }
    }
    #[inline]
    fn narrow(&mut self, v: i32) {
        self.data[self.column * self.rows + self.row] = v as u8;
        self.column += 1;
        if self.column == self.width {
            self.column = 0;
            self.row += 1;
        }
    }
    #[inline]
    fn wide(&mut self, v: i32) {
        self.narrow(v);
        self.narrow(v >> 8);
    }
}

fn side(k: &Look) -> usize {
    (k.kind * 6 + k.axis * 2 + k.positive as i32) as usize
}

/// Takes where the tile lies on Earth as 15 numbers, as projection.rs makes them.
pub fn write(mesh: &MeshBuffer, frame: &[f64; 15], cell_blocks: i32) -> Result<Vec<u8>, String> {
    let (mut rect_counts, mut quad_counts) = ([0u32; 18], [0u32; 3]);
    let mut order: Vec<Vec<u32>> = vec![vec![]; 18];
    for (i, (_, look)) in mesh.rects.iter().enumerate() {
        rect_counts[side(look)] += 1;
        order[side(look)].push(i as u32);
    }
    for q in &mesh.quads {
        quad_counts[q.kind as usize] += 1;
    }

    let mut looks: HashMap<u64, i32> = HashMap::new();
    let mut listed = Vec::new();
    let mut r = Columns::new(mesh.rects.len(), 9);
    let (mut plane, mut b) = (0, 0);
    for &i in order.iter().flatten() {
        let (at, k) = &mesh.rects[i as usize];
        let sideways = k.ua == 0;
        let turn = sideways as u64 | ((if sideways { k.ub } else { k.ua } < 0) as u64) << 1 | ((if sideways { k.va } else { k.vb } < 0) as u64) << 2;
        let key = turn << 48 | (k.texture as u64) << 24 | k.color as u64;
        let look = *looks.entry(key).or_insert_with(|| {
            listed.push(key);
            listed.len() as i32 - 1
        });
        if look > 65535 {
            return Err("Too many different faces in one tile".into());
        }
        r.wide(at[0] - plane);
        r.wide(at[2] - b);
        r.narrow(at[1]);
        r.narrow(at[3] - 1);
        r.narrow(at[4] - 1);
        r.wide(look);
        (plane, b) = (at[0], at[2]);
    }

    let mut q = Columns::new(mesh.quads.len(), 24 + 8 + 2 + 3);
    let mut last = [0; 3];
    for kind in 0..3 {
        for quad in mesh.quads.iter().filter(|q| q.kind == kind) {
            for c in 0..12 {
                let v = quad.position[c];
                let step = if c % 3 == 1 { round(v * 32.0) } else { round((v + 1.0) * 256.0) }.clamp(0, 65535);
                q.wide(step - last[c % 3]);
                last[c % 3] = step;
            }
            for v in quad.uv {
                q.narrow(round(v * 128.0).clamp(0, 255));
            }
            q.wide(quad.texture);
            q.narrow(quad.color >> 16);
            q.narrow(quad.color >> 8);
            q.narrow(quad.color);
        }
    }

    let mut h = Columns::new(mesh.heads.len(), 7);
    for head in &mesh.heads {
        h.narrow(head[0]);
        h.wide(head[1]);
        h.narrow(head[2]);
        h.narrow(head[3]);
        h.wide(head[4]);
    }
    let heads = !mesh.heads.is_empty();

    let heights = mesh.heights();
    let mut out = Vec::with_capacity(200 + listed.len() * 6 + r.data.len() + q.data.len());
    out.extend(if heads { 0x35455442u32 } else { 0x34455442 }.to_le_bytes());
    quad_counts.iter().chain(&rect_counts).for_each(|n| out.extend(n.to_le_bytes()));
    frame[..3].iter().for_each(|v| out.extend(v.to_le_bytes()));
    frame[3..].iter().for_each(|&v| out.extend((v as f32).to_le_bytes()));
    for v in [cell_blocks as f32, heights.0 as f32, heights.1 as f32] {
        out.extend(v.to_le_bytes());
    }
    out.extend((listed.len() as u32).to_le_bytes());
    for k in listed {
        out.extend([(k >> 16) as u8, (k >> 8) as u8, k as u8, (k >> 48) as u8]);
        out.extend(((k >> 24) as u16).to_le_bytes());
    }
    out.extend(r.data);
    out.extend(q.data);
    if heads {
        out.extend((mesh.heads.len() as u32).to_le_bytes());
        out.extend(h.data);
        for name in &mesh.pictures {
            out.extend(format!("{name:<64}").bytes());
        }
        out.extend((mesh.pictures.len() as u32).to_le_bytes());
    }
    Ok(out)
}

/// Files are called after what is in them.
pub fn hash(data: &[u8]) -> String {
    Sha256::digest(data)[..10].iter().map(|b| format!("{b:02x}")).collect()
}
