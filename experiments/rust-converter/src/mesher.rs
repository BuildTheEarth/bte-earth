//! TileMesher.java.
use crate::blocks::{plant_offset, Around, Template, Type, AIR, OPAQUE};
use crate::chunk::{Chunk, Chunks};
use crate::grid::{water, CellGrid, HIDDEN};
use crate::merger::{FaceMerger, Look, MeshBuffer, Quad};
use crate::SIZE;
use std::sync::Arc;

pub const MARGIN: usize = 16;
const WIDTH: usize = SIZE + 2 * MARGIN;
const UNREAD: u16 = u16::MAX;

/// Tells which chunks to leave out because another world shows that place.
pub type Hidden<'a> = &'a (dyn Fn(i32, i32) -> Result<bool, String> + Sync);

pub struct Mesh {
    pub mesh: MeshBuffer,
    pub base_y: i32,
    pub half: CellGrid,
}

/// Buffers that a thread uses again for its next tile.
#[derive(Default)]
pub struct TileMesher {
    /// This thread's copy of all known kinds of blocks and looks.
    types: Vec<Arc<Type>>,
    kinds: Vec<u8>,
    looks: Vec<Look>,
    min_x: i32,
    min_z: i32,
    base_y: i32,
    height: usize,
    /// What the tile shows.
    chunks: Vec<Option<Arc<Chunk>>>,
    /// The same with those that other worlds show instead, which still decide how the water next to them looks.
    all_chunks: Vec<Option<Arc<Chunk>>>,
    /// Buried blocks are never read.
    blocks: Vec<u16>,
    open: Vec<bool>,
    /// Lowest block of each column that is reachable from the sky.
    lowest: Vec<usize>,
    /// Where the plain air above each column starts.
    sky: Vec<usize>,
    stack: Vec<u32>,
    merger: FaceMerger,
}

/// A block in the world, for those that depend on what is around them.
struct Place<'a> {
    mesher: &'a TileMesher,
    air: &'a Type,
    x: usize,
    y: i32,
    z: usize,
}

impl Place<'_> {
    #[inline]
    fn at(&self, dx: i32, dy: i32, dz: i32) -> (Option<&Arc<Chunk>>, usize, i32, usize) {
        let (x, z) = ((self.x as i32 + dx) as usize, (self.z as i32 + dz) as usize);
        (self.mesher.all_chunks[(z >> 4) * (WIDTH / 16) + (x >> 4)].as_ref(), x & 15, self.y + dy, z & 15)
    }
}

impl Around for Place<'_> {
    fn block(&self, dx: i32, dy: i32, dz: i32) -> &Type {
        let (c, x, y, z) = self.at(dx, dy, dz);
        c.and_then(|c| c.block(x, y, z)).map_or(self.air, |id| &self.mesher.types[id as usize])
    }
    fn biome(&self, dx: i32, dy: i32, dz: i32) -> u16 {
        let (c, x, y, z) = self.at(dx, dy, dz);
        c.map_or(0, |c| c.biome(x, y, z))
    }
    fn place(&self) -> [i32; 3] {
        [self.mesher.min_x + self.x as i32, self.y, self.mesher.min_z + self.z as i32]
    }
}

impl TileMesher {
    /// None if the tile has no chunks to show.
    pub fn mesh(&mut self, world: &Chunks, hidden: Hidden, strict: bool, tile_x: i32, tile_z: i32) -> Result<Option<Mesh>, String> {
        self.min_x = tile_x * SIZE as i32 - MARGIN as i32;
        self.min_z = tile_z * SIZE as i32 - MARGIN as i32;
        if !self.load_chunks(world, hidden, strict)? {
            return Ok(None);
        }
        let types = &*world.types;
        self.find_open_space();
        let mut merger = std::mem::take(&mut self.merger);
        merger.start(SIZE, self.height);
        let mut out = MeshBuffer::default();
        let mut grid = CellGrid::new(SIZE, self.height, self.base_y);
        let chunks = self.chunks.clone();
        for z in 0..SIZE {
            for x in 0..SIZE {
                let chunk = &chunks[(z + MARGIN >> 4) * (WIDTH / 16) + (x + MARGIN >> 4)];
                // everything below the first block that touches open space is buried
                let column = (z + MARGIN) * WIDTH + x + MARGIN;
                let l = &self.lowest;
                let start = l[column].saturating_sub(1).min(l[column - 1]).min(l[column + 1]).min(l[column - WIDTH]).min(l[column + WIDTH]);
                for y in 0..start {
                    let i = grid.index(x, y, z);
                    grid.cells[i] = HIDDEN;
                }
                for y in start..self.sky[column] {
                    let i = column * self.height + y;
                    let cell = grid.index(x, y, z);
                    if !self.touches_open_space(i, y) {
                        grid.cells[cell] = HIDDEN;
                        continue;
                    }
                    let id = self.block(x + MARGIN, y, z + MARGIN);
                    if self.kinds[id as usize] == AIR {
                        continue;
                    }
                    let block = &*self.types[id as usize];
                    let chunk = chunk.as_ref().unwrap();
                    let world_y = self.base_y + y as i32;
                    if let Some((kind, turn)) = block.head {
                        let place = [self.min_x + (MARGIN + x) as i32, world_y, self.min_z + (MARGIN + z) as i32];
                        let own = if kind == "player" { chunk.head(place) } else { None };
                        if let Some(picture) = own.or(types.resources.heads.get(kind).map(String::as_str)) {
                            out.add_head(x, y, z, turn, picture);
                            continue; // never solid, so there is nothing to see from afar
                        }
                    }
                    let biome = chunk.biome(x & 15, world_y, z & 15);
                    let drawn;
                    let template = if block.liquid {
                        drawn = types.draw(&Place { mesher: self, air: &types.air, x: x + MARGIN, y: world_y, z: z + MARGIN });
                        &drawn
                    } else {
                        types.template(block, biome)
                    };
                    self.place(block, id, template, x, y, z, i, &mut merger, &mut out);
                    if let Some(liquid) = self.liquid_from_afar(block, template, i, &types.water) {
                        let look = types.template(liquid, biome).look;
                        grid.cells[cell] = if liquid.lava { look } else { water(look) };
                    } else if template.solid || block.kind == OPAQUE {
                        grid.cells[cell] = template.look;
                    }
                }
            }
        }
        types.update(&mut self.types, &mut self.looks);
        merger.emit(&self.looks, &mut out);
        self.merger = merger;
        self.chunks.clear();
        self.all_chunks.clear();
        Ok(Some(Mesh { mesh: out, base_y: self.base_y, half: grid.half() }))
    }

    /// The liquid that a block looks like from afar, if any. Neither its surface, which is a little lower than the block,
    /// nor what is below that has whole faces, so without this rivers would be empty.
    fn liquid_from_afar<'a>(&self, block: &'a Type, template: &Template, i: usize, water: &'a Type) -> Option<&'a Type> {
        if !block.liquid {
            return None;
        }
        if block.water || block.lava {
            return Some(block);
        }
        if template.solid {
            return None;
        }
        // plants and fences in a river, but not the wet slab on a roof
        let row = WIDTH * self.height;
        let next = [i - self.height, i + self.height, i - row, i + row];
        (block.always_wet || next.iter().any(|&n| self.blocks[n] != UNREAD && self.types[self.blocks[n] as usize].water)).then_some(water)
    }

    #[allow(clippy::too_many_arguments)]
    #[inline]
    fn place(&self, block: &Type, id: u16, template: &Template, x: usize, y: usize, z: usize, i: usize, merger: &mut FaceMerger, out: &mut MeshBuffer) {
        for f in &template.faces {
            if f.side >= 0 && self.is_hidden(block, id, x, y, z, i, f.side as i32) {
                continue;
            }
            if f.look >= 0 {
                let (along, a, b) = match f.axis { 0 => (x, z, y), 1 => (y, x, z), _ => (z, x, y) };
                merger.add(f.axis as usize * 2 + f.positive as usize, f.offset16 + 16 * along as i32, a, b, f.look);
                continue;
            }
            let (mut dx, mut dz) = (x as f32, z as f32);
            if block.random_offset {
                let (wx, wz) = (self.min_x + (MARGIN + x) as i32, self.min_z + (MARGIN + z) as i32);
                dx += plant_offset(wx, wz, 123984);
                dz += plant_offset(wx, wz, 345542);
            }
            let mut position = f.corners;
            for c in position.chunks_exact_mut(3) {
                c[0] += dx;
                c[1] += y as f32;
                c[2] += dz;
            }
            out.quads.push(Quad { position, uv: f.uv, color: f.color, texture: f.texture, kind: f.kind as i32 });
        }
    }

    /// Whether the block next to the given side covers it, or the space there cannot be seen from outside.
    #[inline]
    fn is_hidden(&self, kind: &Type, id: u16, x: usize, y: usize, z: usize, i: usize, side: i32) -> bool {
        let (axis, positive) = (side >> 1, side & 1 == 1);
        if axis == 1 {
            if !positive && y == 0 {
                return true;
            }
            if positive && y + 1 >= self.height {
                return false;
            }
        }
        let step = match axis { 0 => self.height, 1 => 1, _ => WIDTH * self.height };
        let n = if positive { i + step } else { i - step };
        if !self.open[n] {
            // where two tiles meet, one of them may be shown in less detail: the edge must not have a gap below its top block
            let end = if positive { SIZE - 1 } else { 0 };
            let edge = axis == 0 && x == end || axis == 2 && z == end;
            return !edge || kind.kind != OPAQUE;
        }
        let next = self.blocks[n];
        next == id && kind.hides_itself || kind.leaves && self.types[next as usize].leaves
    }

    fn load_chunks(&mut self, world: &Chunks, hidden: Hidden, strict: bool) -> Result<bool, String> {
        let n = WIDTH / 16;
        self.chunks.clear();
        self.all_chunks.clear();
        for cz in 0..n as i32 {
            for cx in 0..n as i32 {
                let (cx, cz) = ((self.min_x >> 4) + cx, (self.min_z >> 4) + cz);
                let c = match world.get(cx, cz) {
                    Err(e) if strict => return Err(e),
                    c => c.unwrap_or(None),
                };
                let shown = c.is_some() && !hidden(cx, cz)?;
                self.chunks.push(c.clone().filter(|_| shown));
                self.all_chunks.push(c);
            }
        }
        world.types.update(&mut self.types, &mut self.looks);
        self.kinds.extend(self.types[self.kinds.len()..].iter().map(|t| t.kind));
        let (mut any, mut min, mut max) = (false, i32::MAX, i32::MIN);
        for (i, c) in self.chunks.iter().enumerate() {
            let Some(c) = c else { continue };
            any |= (1..n - 1).contains(&(i % n)) && (1..n - 1).contains(&(i / n));
            min = min.min(c.min_section);
            max = max.max(c.top_section(|b| self.kinds[b as usize] == AIR));
        }
        if !any {
            return Ok(false);
        }
        self.base_y = min * 16;
        self.height = ((max - min) * 16 + 32) as usize; // always leaves open air on top
        let volume = WIDTH * WIDTH * self.height;
        self.blocks.clear();
        self.blocks.resize(volume, UNREAD);
        self.open.clear();
        self.open.resize(volume, false);
        self.sky.resize(WIDTH * WIDTH, 0);
        self.lowest.resize(WIDTH * WIDTH, 0);
        Ok(true)
    }

    fn chunk_at(&self, x: usize, z: usize) -> &Option<Arc<Chunk>> {
        &self.chunks[(z >> 4) * (WIDTH / 16) + (x >> 4)]
    }

    #[inline]
    fn block(&mut self, x: usize, y: usize, z: usize) -> u16 {
        let i = (z * WIDTH + x) * self.height + y;
        if self.blocks[i] == UNREAD {
            let y = self.base_y + y as i32;
            self.blocks[i] = self.chunk_at(x, z).as_ref().and_then(|c| c.block(x & 15, y, z & 15)).unwrap_or(0);
        }
        self.blocks[i]
    }

    #[inline]
    fn kind(&mut self, x: usize, y: usize, z: usize) -> u8 {
        let id = self.block(x, y, z);
        self.kinds[id as usize]
    }

    /// Marks every see-through block reachable from the sky.
    fn find_open_space(&mut self) {
        // straight down from the sky, which is nearly all of it
        for z in 0..WIDTH {
            for x in 0..WIDTH {
                let column = z * WIDTH + x;
                let mut y = self.height;
                while y > 0 && self.kind(x, y - 1, z) == AIR {
                    y -= 1;
                }
                self.sky[column] = y;
                while y > 0 && self.kind(x, y - 1, z) != OPAQUE {
                    y -= 1;
                }
                self.lowest[column] = y;
                self.open[column * self.height + y..][..self.height - y].fill(true);
            }
        }
        // then sideways, below the edges of roofs
        let edge = self.lowest.clone();
        for z in 0..WIDTH {
            for x in 0..WIDTH {
                let column = z * WIDTH + x;
                let low = edge[column];
                if x > 0 {
                    for y in low..edge[column - 1] { self.visit(x - 1, y, z) }
                }
                if x < WIDTH - 1 {
                    for y in low..edge[column + 1] { self.visit(x + 1, y, z) }
                }
                if z > 0 {
                    for y in low..edge[column - WIDTH] { self.visit(x, y, z - 1) }
                }
                if z < WIDTH - 1 {
                    for y in low..edge[column + WIDTH] { self.visit(x, y, z + 1) }
                }
            }
        }
        while let Some(i) = self.stack.pop() {
            let i = i as usize;
            let (y, column) = (i % self.height, i / self.height);
            let (x, z) = (column % WIDTH, column / WIDTH);
            if y > 0 { self.visit(x, y - 1, z) }
            if y < self.height - 1 { self.visit(x, y + 1, z) }
            if x > 0 { self.visit(x - 1, y, z) }
            if x < WIDTH - 1 { self.visit(x + 1, y, z) }
            if z > 0 { self.visit(x, y, z - 1) }
            if z < WIDTH - 1 { self.visit(x, y, z + 1) }
        }
    }

    fn visit(&mut self, x: usize, y: usize, z: usize) {
        let column = z * WIDTH + x;
        let i = column * self.height + y;
        if self.open[i] || self.kind(x, y, z) == OPAQUE {
            return;
        }
        self.open[i] = true;
        self.lowest[column] = self.lowest[column].min(y);
        self.stack.push(i as u32);
    }

    #[inline]
    fn touches_open_space(&self, i: usize, y: usize) -> bool {
        let (o, h, row) = (&self.open, self.height, WIDTH * self.height);
        o[i] || y > 0 && o[i - 1] || y < h - 1 && o[i + 1] || o[i - h] || o[i + h] || o[i - row] || o[i + row]
    }
}
