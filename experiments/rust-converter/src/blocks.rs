//! What each kind of block looks like: BlockTypes.java, and the renderers for models and liquids of BlueMap (MIT, see assets/LICENSE-bluemap).
use crate::grid::{look, HIDDEN};
use crate::math::*;
use crate::merger::Look;
use crate::resources::*;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

pub const AIR: u8 = 1;
pub const SEE_THROUGH: u8 = 2;
pub const OPAQUE: u8 = 3;

pub struct Face {
    /// 0..5 (axis * 2 + positive) if the face lies on the block's border, otherwise -1.
    pub side: i8,
    pub positive: bool,
    pub axis: u8,
    pub kind: u8,
    /// Number of the look if the face covers the whole block, otherwise -1.
    pub look: i32,
    /// Position along the axis in 1/16 block, for mergeable faces.
    pub offset16: i32,
    pub color: i32,
    pub texture: i32,
    pub corners: [f32; 12],
    pub uv: [f32; 8],
}

#[derive(Default)]
pub struct Template {
    /// Every face of the block, none hidden.
    pub faces: Vec<Face>,
    /// Look from afar, as in a CellGrid.
    pub look: u64,
    /// Whether it counts as solid from afar.
    pub solid: bool,
}

pub struct Type {
    pub id: u16,
    pub kind: u8,
    /// Liquids depend on their neighbours and are drawn block by block.
    pub liquid: bool,
    pub water: bool,
    pub lava: bool,
    pub always_wet: bool,
    pub leaves: bool,
    pub hides_itself: bool,
    pub random_offset: bool,
    /// Heads with their own picture: which kind, and the turn.
    pub head: Option<(&'static str, i32)>,
    culling: bool,
    waterlogged: bool,
    level: i32,
    power: i32,
    name: String,
    tint: Tint,
    /// One of each of these is drawn.
    sets: Vec<Vec<Variant>>,
    /// By biome, or a single one if the biome does not matter.
    templates: Box<[OnceLock<Template>]>,
}

impl Type {
    /// Whether it has the water of the blocks next to it.
    fn wet(&self) -> bool {
        self.water || self.waterlogged || self.always_wet
    }
}

/// A block and what is around it.
pub trait Around {
    fn block(&self, dx: i32, dy: i32, dz: i32) -> &Type;
    fn biome(&self, dx: i32, dy: i32, dz: i32) -> u16;
    fn place(&self) -> [i32; 3];
}

/// A block with nothing around it.
struct Lone<'a> {
    block: &'a Type,
    air: &'a Type,
    biome: u16,
}

impl Around for Lone<'_> {
    fn block(&self, dx: i32, dy: i32, dz: i32) -> &Type {
        if (dx, dy, dz) == (0, 0, 0) { self.block } else { self.air }
    }
    fn biome(&self, _: i32, _: i32, _: i32) -> u16 {
        self.biome
    }
    fn place(&self) -> [i32; 3] {
        [0; 3]
    }
}

struct RawQuad {
    corners: [V3; 4],
    uv: [[f32; 2]; 4],
    texture: i32,
    tint: [f32; 3],
}

#[derive(Default)]
struct Known {
    ids: HashMap<String, u16>,
    list: Vec<Arc<Type>>,
}

/// Every kind of block that was seen so far. Shared by all threads.
pub struct Types {
    pub resources: Resources,
    known: RwLock<Known>,
    looks: RwLock<(HashMap<Look, i32>, Vec<Look>)>,
    pub air: Arc<Type>,
    pub water: Arc<Type>,
    pub missing: u16,
}

fn hash_to_float(hash: i64) -> f32 {
    (hash.wrapping_mul(hash.wrapping_add(456149)) & 0x00ffffff) as f32 / 0x01000000 as f32
}

/// How far BlueMap moves a plant.
pub fn plant_offset(x: i32, z: i32, seed: i64) -> f32 {
    (hash_to_float((x as i64).wrapping_mul(73428767) ^ (z as i64).wrapping_mul(4382893) ^ seed * 457) - 0.5) * 0.75
}

fn choose(set: &[Variant], [x, y, z]: [i32; 3]) -> Option<&Variant> {
    let hash = (x as i64).wrapping_mul(73438747) ^ (y as i64).wrapping_mul(9357269) ^ (z as i64).wrapping_mul(4335792);
    let mut selection = hash_to_float(hash) as f64 * set.iter().map(|v| v.weight).sum::<f64>();
    set.iter().find(|v| {
        selection -= v.weight;
        selection <= 0.0
    })
}

/// Which head it is, if it has the shape of a player's head, and its turn. What hangs on a wall has a turn of 16 or more.
fn head(name: &str, properties: &[(String, String)]) -> Option<(&'static str, i32)> {
    let id = name.split_once(':')?.1;
    let wall = id.contains("_wall_");
    let short = id.replace("_wall_", "_");
    let (kind, _) = HEADS.iter().find(|(k, _)| short == format!("{k}{}", if k.contains("skeleton") { "_skull" } else { "_head" }))?;
    let get = |n: &str, other: &'static str| properties.iter().find(|p| p.0 == n).map_or(other, |p| &p.1).to_string();
    let turn = if wall { 16 + ["north", "east", "south", "west"].iter().position(|f| *f == get("facing", "north"))? as i32 } else { get("rotation", "0").parse::<i32>().ok()? & 15 };
    Some((kind, turn))
}

impl Types {
    pub fn new(resources: Resources) -> Types {
        let make = |id, name: &str| Arc::new(make(&resources, id, name.to_string(), vec![]));
        let first = [make(0, "minecraft:air"), make(1, "minecraft:water"), make(2, "bluemap:missing")];
        let known = Known { ids: first.iter().map(|t| (t.name.clone(), t.id)).collect(), list: first.to_vec() };
        Types { known: RwLock::new(known), looks: RwLock::new((HashMap::new(), vec![Look::default()])), air: first[0].clone(), water: first[1].clone(), missing: 2, resources }
    }

    /// Number of a block, from its full name and its sorted properties.
    pub fn id(&self, name: &str, properties: &[(&str, &str)]) -> u16 {
        let mut key = crate::packs::key(name);
        let length = key.len();
        for (k, v) in properties {
            key.extend([",", k, "=", v]);
        }
        if let Some(&id) = self.known.read().unwrap().ids.get(&key) {
            return id;
        }
        let mut known = self.known.write().unwrap();
        if let Some(&id) = known.ids.get(&key) {
            return id;
        }
        let id = known.list.len() as u16;
        if id == u16::MAX {
            return self.missing; // far more than Minecraft has
        }
        let t = make(&self.resources, id, key[..length].to_string(), properties.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
        known.list.push(Arc::new(t));
        known.ids.insert(key, id);
        id
    }

    /// Number of a block of which only the name was saved.
    pub fn usual(&self, name: &str) -> u16 {
        let name = crate::packs::key(name);
        let state = self.resources.default_states.get(&name).unwrap_or(&name);
        let (name, properties) = read_state(state);
        self.id(&name, &properties.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect::<Vec<_>>())
    }

    /// Adds what is new to a thread's own list.
    pub fn update(&self, list: &mut Vec<Arc<Type>>, looks: &mut Vec<Look>) {
        list.extend_from_slice(&self.known.read().unwrap().list[list.len()..]);
        looks.extend_from_slice(&self.looks.read().unwrap().1[looks.len()..]);
    }

    fn look_id(&self, look: Look) -> i32 {
        if let Some(&i) = self.looks.read().unwrap().0.get(&look) {
            return i;
        }
        let (ids, list) = &mut *self.looks.write().unwrap();
        *ids.entry(look).or_insert_with(|| {
            list.push(look);
            list.len() as i32 - 1
        })
    }

    /// The block with nothing around it. Randomly turned ones always look the same, which also lets their faces merge.
    pub fn template<'a>(&self, block: &'a Type, biome: u16) -> &'a Template {
        let i = if block.templates.len() == 1 { 0 } else { biome as usize };
        block.templates[i].get_or_init(|| {
            let mut t = self.draw(&Lone { block, air: &self.air, biome });
            // BlueMap moves plants depending on their position; undo that for the lone block at 0, 0
            if block.random_offset {
                for c in t.faces.iter_mut().flat_map(|f| f.corners.chunks_exact_mut(3)) {
                    c[0] -= plant_offset(0, 0, 123984);
                    c[2] -= plant_offset(0, 0, 345542);
                }
            }
            t
        })
    }

    /// Draws one block, leaving out faces that BlueMap finds hidden by what is around.
    pub fn draw(&self, around: &impl Around) -> Template {
        let (r, block) = (&self.resources, around.block(0, 0, 0));
        let mut quads = Vec::new();
        if block.kind != AIR {
            self.render(block, around, &mut quads);
            if block.waterlogged || block.always_wet {
                self.render(&self.water, around, &mut quads);
            }
        }
        // texture and tint of the first top and side face, preferring faces without holes, such as dirt behind a grass overlay
        let (mut top, mut side) = ((-1, 0, 9), (-1, 0, 9));
        let mut out = Template::default();
        for q in quads {
            let p = &q.corners;
            let texture = &r.textures[q.texture as usize];
            let kind = if texture.half_transparent { 2 } else if texture.color.a < 0.999 { 1 } else { 0 };
            let part = |v: f32| ((v * 255.0) as i32).clamp(0, 255);
            let mut rgb = part(q.tint[0]) << 16 | part(q.tint[1]) << 8 | part(q.tint[2]);
            let normal = |a: usize, b: usize| (p[1][a] - p[0][a]) * (p[2][b] - p[0][b]) - (p[1][b] - p[0][b]) * (p[2][a] - p[0][a]);
            let n = [normal(1, 2), normal(2, 0), normal(0, 1)];
            let size = n.map(f32::abs);
            let length = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            if length < 1e-6 {
                continue;
            }
            let axis = if size[0] >= size[1] && size[0] >= size[2] { 0 } else if size[1] >= size[2] { 1 } else { 2 };
            let positive = n[axis] > 0.0;
            let aligned = size[0].max(size[1].max(size[2])) / length > 0.999;
            let is_top = aligned && axis == 1 && positive;
            let seen = if is_top { &mut top } else { &mut side };
            if kind < seen.2 && (is_top || axis != 1 || seen.0 < 0) {
                *seen = (r.atlas.solid[q.texture as usize], rgb, if axis == 1 && !is_top { 8 } else { kind });
            }
            let mut face = Face {
                side: -1, positive, axis: axis as u8, kind: kind as u8, look: -1, offset16: 0, color: 0, texture: q.texture,
                corners: std::array::from_fn(|i| p[i / 3][i % 3]), uv: std::array::from_fn(|i| q.uv[i / 2][i % 2]),
            };
            if !aligned {
                let light = (size[0] * shade(0, true) + size[1] * shade(1, n[1] > 0.0) + size[2] * shade(2, true)) / (size[0] + size[1] + size[2]);
                face.color = scale(rgb, light);
                out.faces.push(face);
                continue;
            }
            rgb = scale(rgb, shade(axis as i32, positive));
            let plane = p[0][axis];
            face.color = rgb;
            face.offset16 = round(plane * 16.0);
            if if positive { plane > 0.999 } else { plane < 0.001 } {
                face.side = (axis * 2) as i8 + positive as i8;
            }
            if let Some(look) = whole_face(&q, axis, positive, plane, rgb, kind) {
                face.look = self.look_id(look);
                out.solid = true;
            }
            out.faces.push(face);
        }
        if top.0 < 0 {
            top = side;
        }
        if side.0 < 0 {
            side = top;
        }
        let average = |s: (i32, i32, i32)| multiply(r.atlas.average[s.0 as usize], s.1);
        out.look = if top.0 < 0 { HIDDEN } else { look(average(top), average(side)) };
        out
    }

    /// Draws the models of one block in the place of another, which is the same but for the water in it.
    fn render(&self, state: &Type, around: &impl Around, out: &mut Vec<RawQuad>) {
        for v in state.sets.iter().filter_map(|s| choose(s, around.place())) {
            let Some(model) = v.model.map(|m| &self.resources.models[m]) else { continue };
            if v.liquid { self.liquid(model, around, out) } else { self.model(model, v, around, out) }
        }
    }

    fn color(&self, tint: Tint, own: &Type, around: &impl Around) -> [f32; 3] {
        let r = &self.resources;
        let place = around.place();
        let one = |tint: Tint, dx: i32, dy: i32, dz: i32| {
            let biome = &r.biomes[around.biome(dx, dy, dz) as usize];
            if let Tint::Water = tint {
                return biome.water;
            }
            let mut c = r.climate(tint, biome);
            match tint {
                Tint::Foliage | Tint::DryFoliage => c.overlay(&biome.foliage),
                Tint::Grass => {
                    c.overlay(&biome.grass);
                    match biome.modifier {
                        Modifier::None => {}
                        Modifier::DarkForest => c = Color::new((c.argb() & 0xfefefe) + 0x28340a >> 1 | 0xff000000, true),
                        Modifier::Swamp => {
                            let noise = r.noise.value((place[0] + dx) as f64 * 0.0225, (place[2] + dz) as f64 * 0.0225);
                            c = Color::new(if noise < -0.1 { 0xff4c763c } else { 0xff6a7039 }, true);
                        }
                    }
                }
                _ => {}
            }
            c
        };
        let c = match tint {
            Tint::Fixed(c) => c,
            Tint::Redstone => Color { r: (own.power as f32 + 5.0) / 20.0, g: 0.0, b: 0.0, a: 1.0, premultiplied: true },
            Tint::Map(_) => one(tint, 0, 0, 0),
            _ => {
                let mut sum = Color { premultiplied: true, ..Default::default() };
                // nearly always, all of them are the same
                let mut last: Option<(u16, Color)> = None;
                for dy in -1..=1 {
                    for dx in -2..=2 {
                        for dz in -2..=2 {
                            let biome = around.biome(dx, dy, dz);
                            let c = match last {
                                Some((b, c)) if b == biome => c,
                                _ => {
                                    let c = one(tint, dx, dy, dz);
                                    let varies = matches!(tint, Tint::Grass) && r.biomes[biome as usize].modifier == Modifier::Swamp;
                                    last = (!varies).then_some((biome, c));
                                    c
                                }
                            };
                            sum.add(&c);
                        }
                    }
                }
                sum.flatten();
                sum
            }
        };
        [c.r, c.g, c.b]
    }

    fn model(&self, model: &Model, variant: &Variant, around: &impl Around, out: &mut Vec<RawQuad>) {
        let own = around.block(0, 0, 0);
        let turned = |v: V3| variant.matrix.as_ref().map_or(v, |m| m.direction(v));
        let mut tint = None;
        let start = out.len();
        for e in &model.elements {
            let first = out.len();
            let c = |i: usize| [if i & 2 == 0 { e.from[0] } else { e.to[0] }, if i & 4 == 0 { e.from[1] } else { e.to[1] }, if i & 1 == 0 { e.from[2] } else { e.to[2] }];
            for (side, corners) in CORNERS {
                let Some(f) = &e.faces[side] else { continue };
                if let Some(cull) = f.cull {
                    let d = turned(DIRECTIONS[cull]).map(round);
                    let next = around.block(d[0], d[1], d[2]);
                    if next.culling || next.hides_itself && next.id == own.id {
                        continue;
                    }
                }
                let u = f.uv.map(|v| v / 16.0);
                let raw = [[u[0], u[3]], [u[2], u[3]], [u[2], u[1]], [u[0], u[1]]];
                let mut uv: [[f32; 2]; 4] = std::array::from_fn(|i| raw[(f.rotation + i) % 4]);
                if variant.uvlock && variant.matrix.is_some() {
                    let angle = uv_turn(side, &turned) as f64;
                    let (cx, cy) = (cos(angle), sin(angle));
                    for uv in &mut uv {
                        let (x, y) = (uv[0] - 0.5, uv[1] - 0.5);
                        *uv = [x * cx - y * cy + 0.5, y * cx + x * cy + 0.5];
                    }
                }
                let tint = if f.tinted { *tint.get_or_insert_with(|| self.color(own.tint, own, around)) } else { [1.0; 3] };
                out.push(RawQuad { corners: corners.map(c), uv, texture: f.texture, tint });
            }
            for p in out[first..].iter_mut().flat_map(|q| &mut q.corners) {
                *p = e.matrix.apply(*p);
            }
        }
        let [x, _, z] = around.place();
        let offset = own.random_offset.then(|| (plant_offset(x, z, 123984), plant_offset(x, z, 345542)));
        for p in out[start..].iter_mut().flat_map(|q| &mut q.corners) {
            if let Some(m) = &variant.matrix {
                *p = m.apply(*p);
            }
            if let Some((dx, dz)) = offset {
                p[0] += dx;
                p[2] += dz;
            }
        }
    }

    fn liquid(&self, model: &Model, around: &impl Around, out: &mut Vec<RawQuad>) {
        let block = around.block(0, 0, 0);
        let own = if block.waterlogged || block.always_wet { &*self.water } else { block };
        let same = |b: &Type| if own.water { b.wet() } else { b.name == own.name };
        let base = |level: i32| if level >= 8 { 16.0 } else { 14.0 - level as f32 * 1.9 };
        let corner = |x: i32, z: i32| {
            let four = [(x, z), (x, z + 1), (x + 1, z), (x + 1, z + 1)];
            if four.iter().any(|&(x, z)| same(around.block(x, 1, z))) {
                return 16.0;
            }
            let (mut sum, mut count) = (0f32, 0);
            for (x, z) in four {
                let b = around.block(x, 0, z);
                if same(b) {
                    if b.level == 0 {
                        return 14.0;
                    }
                    sum += base(b.level);
                    count += 1;
                } else if b.kind == AIR {
                    count += 1;
                }
            }
            if sum == 0.0 || count == 0 { 3.0 } else { sum / count as f32 }
        };
        let mut up = [16.0; 4];
        if own.level < 8 && !(own.level == 0 && same(around.block(0, 1, 0))) {
            up = [corner(-1, -1), corner(-1, 0), corner(0, -1), corner(0, 0)];
        }
        let c = |i: usize| [if i & 2 == 0 { 0.0 } else { 16.0 }, if i & 4 == 0 { 0.0 } else { up[i & 3] }, if i & 1 == 0 { 0.0 } else { 16.0 }];
        let mut tint = None;
        for (side, corners) in CORNERS {
            let d = DIRECTIONS[side];
            let next = around.block(d[0] as i32, d[1] as i32, d[2] as i32);
            if same(next) || side != 0 && next.culling {
                continue;
            }
            let mut uv = [[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]];
            let mut texture = model.still;
            let mut transform = None;
            if side >= 2 {
                transform = Some(Matrix2::NONE.translate(-0.5).half().translate(0.5));
            } else if side == 0 {
                let height = base(own.level) * (1.0 / 16.0);
                let compare = |x: i32, z: i32| {
                    let b = around.block(x, 0, z);
                    if b.kind == AIR || !same(b) { 0.0 } else { base(b.level) * (1.0 / 16.0) - height }
                };
                if height as f64 <= 0.8 {
                    let x = compare(-1, 0) - compare(1, 0);
                    let y = -compare(0, -1) + compare(0, 1);
                    if x != 0.0 || y != 0.0 {
                        // the angle to north
                        let length = (x * x + y * y).sqrt();
                        let angle = acos((x * 0.0 + y * -1.0) as f64 / length as f64) as f32;
                        let angle = (angle as f64 * 57.29577951308232) as i32;
                        let angle = if x < 0.0 { angle } else { -angle };
                        // -1 stands for still water
                        if angle != -1 {
                            transform = Some(Matrix2::NONE.translate(-0.5).half().turn(-angle).translate(0.5));
                        }
                    }
                }
            }
            if let Some(m) = transform {
                texture = model.flow;
                uv = uv.map(|p| m.apply(p));
            }
            // a little inside of the block
            let corners = corners.map(c).map(|p| std::array::from_fn(|i| (p[i] + d[i] * -0.016) * (1.0 / 16.0)));
            let tint = *tint.get_or_insert_with(|| self.color(own.tint, own, around));
            out.push(RawQuad { corners, uv, texture, tint });
        }
    }
}

/// Order of the sides, and the corners of each: 1 = south, 2 = east, 4 = up.
const CORNERS: [(usize, [usize; 4]); 6] = [(1, [0, 2, 3, 1]), (0, [5, 7, 6, 4]), (2, [2, 0, 4, 6]), (3, [1, 3, 7, 5]), (4, [0, 1, 5, 4]), (5, [3, 2, 6, 7])];

/// For moving pictures on faces.
struct Matrix2([[f32; 3]; 3]);

impl Matrix2 {
    const NONE: Matrix2 = Matrix2([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]);
    fn then(&self, m: [[f32; 3]; 3]) -> Matrix2 {
        let t = &self.0;
        Matrix2(std::array::from_fn(|r| std::array::from_fn(|c| m[r][0] * t[0][c] + m[r][1] * t[1][c] + m[r][2] * t[2][c])))
    }
    fn translate(&self, d: f32) -> Matrix2 {
        self.then([[1.0, 0.0, d], [0.0, 1.0, d], [0.0, 0.0, 1.0]])
    }
    fn half(&self) -> Matrix2 {
        self.then([[0.5, 0.0, 0.0], [0.0, 0.5, 0.0], [0.0, 0.0, 1.0]])
    }
    fn turn(&self, angle: i32) -> Matrix2 {
        let m = Matrix::NONE.rotate_z(angle as f32).0;
        self.then(std::array::from_fn(|r| std::array::from_fn(|c| m[r][c])))
    }
    fn apply(&self, [x, y]: [f32; 2]) -> [f32; 2] {
        std::array::from_fn(|r| self.0[r][0] * x + self.0[r][1] * y + self.0[r][2])
    }
}

/// How far the picture on a side has to turn back, so that it stays upright.
fn uv_turn(side: usize, turned: &dyn Fn(V3) -> V3) -> f32 {
    const UP: [usize; 6] = [2, 3, 0, 0, 0, 0];
    let normal = turned(DIRECTIONS[side]);
    let up = turned(DIRECTIONS[UP[side]]);
    let d = dot([0.0, 1.0, 0.0], normal);
    let mut world = [0.0 - normal[0] * d, 1.0 - normal[1] * d, 0.0 - normal[2] * d];
    let length = dot(world, world);
    if (length as f64) < 0.01 {
        world = DIRECTIONS[UP[if normal[1] > 0.0 { 0 } else { 1 }]];
    } else {
        world = world.map(|v| v / length.sqrt());
    }
    let cosine = dot(up, world);
    atan2(dot(cross(up, world), normal) as f64, cosine as f64) as f32
}

/// The look of a face that spans the whole block and shows the whole texture.
fn whole_face(q: &RawQuad, axis: usize, positive: bool, plane: f32, color: i32, kind: i32) -> Option<Look> {
    let (ia, ib) = (if axis == 0 { 2 } else { 0 }, if axis == 1 { 2 } else { 1 });
    let whole = |v: f32| (v - round(v) as f32).abs() < 0.001;
    let (mut seen, mut uv) = (0, [[0.0; 2]; 4]);
    for (p, t) in q.corners.iter().zip(&q.uv) {
        if (p[axis] - plane).abs() > 0.001 || !whole(p[ia]) || !whole(p[ib]) || !whole(t[0]) || !whole(t[1]) {
            return None;
        }
        let c = round(p[ia]) + 2 * round(p[ib]);
        if !(0..=3).contains(&c) {
            return None;
        }
        seen |= 1 << c;
        uv[c as usize] = *t;
    }
    if seen != 15 || (plane * 16.0 - round(plane * 16.0) as f32).abs() > 0.01 {
        return None;
    }
    let step = |to: usize, i: usize| round(uv[to][i] - uv[0][i]);
    Some(Look { axis: axis as i32, positive, texture: q.texture, color, kind, ua: step(1, 0), ub: step(2, 0), va: step(1, 1), vb: step(2, 1) })
}

fn make(r: &Resources, id: u16, name: String, properties: Vec<(String, String)>) -> Type {
    let get = |n: &str| properties.iter().find(|p| p.0 == n).map(|p| p.1.clone());
    let lower = |n: &str| properties.iter().find(|p| p.0.to_lowercase() == n).map(|p| p.1.to_lowercase());
    let mut sets = Vec::new();
    if let Some(d) = r.definitions.get(&name) {
        let fits = d.variants.iter().find(|v| v.0.matches(&lower)).map(|v| &v.1);
        sets.extend(fits.or(d.other.as_ref()).or(d.variants.first().map(|v| &v.1)).cloned());
        sets.extend(d.multipart.iter().filter(|p| p.0.matches(&lower)).map(|p| p.1.clone()));
    }
    let p = rule(&r.properties, &name, &properties).unwrap_or_default();
    let culling = p.culling.or_else(|| sets.iter().filter_map(|s| choose(s, [0; 3])?.model).next().map(|m| r.models[m].culling)).unwrap_or(false);
    let value = name.split_once(':').map_or("", |n| n.1);
    let air = matches!(name.as_str(), "minecraft:air" | "minecraft:cave_air" | "minecraft:void_air");
    let (water, lava) = (name == "minecraft:water", value == "lava");
    let waterlogged = get("waterlogged").is_some_and(|w| w == "true");
    let number = |n: &str, wrong: i32| get(n).map_or(0, |v| v.parse::<i32>().map_or(wrong, |v| v.clamp(0, 15)));
    let tint = rule(&r.tints, &name, &properties).unwrap_or(Tint::Fixed(Color::new(0xFFFFFFFF, true)));
    let liquid = water || waterlogged || p.always_wet || lava;
    let one = !liquid && matches!(tint, Tint::Fixed(_) | Tint::Redstone);
    Type {
        id,
        kind: if air { AIR } else if culling { OPAQUE } else { SEE_THROUGH },
        liquid,
        water,
        lava,
        always_wet: p.always_wet,
        leaves: value.ends_with("_leaves"),
        hides_itself: p.culling_identical,
        random_offset: p.random_offset,
        head: head(&name, &properties),
        culling,
        waterlogged,
        level: number("level", 0),
        power: number("power", 15),
        templates: (0..if one { 1 } else { r.biomes.len() }).map(|_| OnceLock::new()).collect(),
        name,
        tint,
        sets,
    }
}
