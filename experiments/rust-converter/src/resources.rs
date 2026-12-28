//! Block models, textures and biomes, shared by all worlds: Resources.java, TextureAtlas.java and Heads.java, and what they use of BlueMap
//! (MIT, see assets/LICENSE-bluemap).
use crate::images::{png, Image};
use crate::math::{Color, Matrix, SimplexNoise, V3};
use crate::packs::{key, named, Pack};
use crate::writer::hash;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;

type Error = Box<dyn std::error::Error + Send + Sync>;

const MISSING: &str = "bluemap:block/missing";
/// The sides of a block in BlueMap's order: up, down, north, south, west, east.
pub const DIRECTIONS: [V3; 6] = [[0.0, 1.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0], [0.0, 0.0, 1.0], [-1.0, 0.0, 0.0], [1.0, 0.0, 0.0]];

pub struct Biome {
    pub temperature: f32,
    pub downfall: f32,
    pub water: Color,
    pub foliage: Color,
    pub grass: Color,
    pub modifier: Modifier,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Modifier {
    None,
    DarkForest,
    Swamp,
}

pub struct Texture {
    /// Average, not premultiplied.
    pub color: Color,
    pub half_transparent: bool,
    image: Image,
}

pub struct Face {
    pub uv: [f32; 4],
    pub texture: i32,
    pub cull: Option<usize>,
    pub rotation: usize,
    pub tinted: bool,
}

pub struct Element {
    pub from: V3,
    pub to: V3,
    /// From the model's sixteenths to blocks.
    pub matrix: Matrix,
    pub faces: [Option<Face>; 6],
}

#[derive(Default)]
pub struct Model {
    pub elements: Vec<Element>,
    pub culling: bool,
    /// Textures of liquids.
    pub still: i32,
    pub flow: i32,
}

pub enum Condition {
    All,
    Is(String, Vec<String>),
    And(Vec<Condition>),
    Or(Vec<Condition>),
}

impl Condition {
    pub fn matches(&self, get: &dyn Fn(&str) -> Option<String>) -> bool {
        match self {
            Condition::All => true,
            Condition::Is(k, values) => get(k).is_some_and(|v| values.contains(&v)),
            Condition::And(c) => c.iter().all(|c| c.matches(get)),
            Condition::Or(c) => c.iter().any(|c| c.matches(get)),
        }
    }
}

#[derive(Clone)]
pub struct Variant {
    pub model: Option<usize>,
    pub liquid: bool,
    pub matrix: Option<Matrix>,
    pub uvlock: bool,
    pub weight: f64,
}

type VariantSet = (Condition, Vec<Variant>);

/// Which models a block consists of.
#[derive(Default)]
pub struct Definition {
    pub variants: Vec<VariantSet>,
    pub other: Option<Vec<Variant>>,
    pub multipart: Vec<VariantSet>,
}

#[derive(Clone, Copy)]
pub enum Tint {
    Fixed(Color),
    Foliage,
    DryFoliage,
    Grass,
    Water,
    Redstone,
    Map(usize),
}

#[derive(Default, Clone, Copy)]
pub struct Properties {
    pub culling: Option<bool>,
    pub culling_identical: bool,
    pub always_wet: bool,
    pub random_offset: bool,
}

/// Only for blocks with these properties.
type Rule<T> = (Vec<(String, String)>, T);

pub struct Atlas {
    /// For each texture, the index of its version without holes.
    pub solid: Vec<i32>,
    /// Index of the white square.
    pub white: i32,
    pub rows: usize,
    pub png: Vec<u8>,
    /// Average colour by index.
    pub average: Vec<i32>,
}

pub struct Resources {
    pub definitions: HashMap<String, Definition>,
    pub models: Vec<Model>,
    /// By the number that faces have.
    pub textures: Vec<Texture>,
    pub atlas: Atlas,
    /// Atlas index by texture name, plus the biome colour map, for the ground between the builds.
    pub names: Vec<u8>,
    pub tints: HashMap<String, Vec<Rule<Tint>>>,
    pub properties: HashMap<String, Vec<Rule<Properties>>>,
    pub default_states: HashMap<String, String>,
    pub maps: Vec<Vec<u32>>,
    foliage: Option<usize>,
    dry_foliage: Option<usize>,
    grass: Option<usize>,
    /// Number 0 is used for unknown ones.
    pub biomes: Vec<Biome>,
    pub biome_ids: HashMap<String, u16>,
    pub noise: SimplexNoise,
    /// Name of the picture by kind of head, and the pictures themselves.
    pub heads: HashMap<String, String>,
    pub head_pictures: BTreeMap<String, Vec<u8>>,
}

fn number(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.parse().ok())
}
fn numbers<const N: usize>(v: &Value) -> Option<[f32; N]> {
    let a = v.as_array()?;
    let mut out = [0.0; N];
    for (i, o) in out.iter_mut().enumerate() {
        *o = number(a.get(i)?)? as f32;
    }
    Some(out)
}
/// Takes a field that may be left out but not be wrong.
fn field<'a, T>(v: &'a Value, name: &str, other: T, read: impl Fn(&'a Value) -> Option<T>) -> Option<T> {
    match &v[name] {
        Value::Null => Some(other),
        v => read(v),
    }
}
fn small(v: &Value) -> Option<f32> {
    number(v).map(|v| v as f32)
}
fn direction(name: &str) -> Option<usize> {
    Some(match name.to_lowercase().as_str() {
        "up" | "top" => 0,
        "down" | "bottom" => 1,
        "north" => 2,
        "south" => 3,
        "west" => 4,
        "east" => 5,
        _ => return None,
    })
}
fn color(v: &Value) -> Option<Color> {
    match v {
        Value::String(s) => Color::parse(s),
        Value::Number(_) => Color::parse(&v.as_i64()?.to_string()),
        Value::Array(a) => {
            let c: [f32; 3] = numbers(v)?;
            Some(Color { r: c[0], g: c[1], b: c[2], a: a.get(3).map_or(Some(1.0), small)?, premultiplied: false })
        }
        Value::Object(_) => {
            let part = |n: &str, other| field(v, n, other, small);
            Some(Color { r: part("r", 0.0)?, g: part("g", 0.0)?, b: part("b", 0.0)?, a: part("a", 1.0)?, premultiplied: false })
        }
        _ => None,
    }
}

// --- models ---

#[derive(Clone)]
enum TextureName {
    Reference(String),
    Path(String),
}

impl TextureName {
    fn read(v: &Value) -> Option<TextureName> {
        let s = v.as_str().or_else(|| v["sprite"].as_str())?;
        if s.is_empty() {
            return None;
        }
        Some(match s.strip_prefix('#') {
            Some(r) => TextureName::Reference(r.to_string()),
            // nothing lies directly in the folder of textures, so this has to be a reference
            None if !s.contains([':', '/']) => TextureName::Reference(s.to_string()),
            None => TextureName::Path(key(&s.to_lowercase())),
        })
    }
}

#[derive(Clone)]
struct RawFace {
    uv: [f32; 4],
    texture: TextureName,
    cull: Option<usize>,
    rotation: usize,
    tinted: bool,
}

#[derive(Clone)]
struct RawElement {
    from: V3,
    to: V3,
    matrix: Matrix,
    faces: [Option<RawFace>; 6],
}

#[derive(Clone, Default)]
struct RawModel {
    parent: Option<String>,
    textures: HashMap<String, TextureName>,
    elements: Option<Vec<RawElement>>,
}

fn read_model(v: &Value) -> Option<RawModel> {
    v.as_object()?;
    Some(RawModel {
        parent: field(v, "parent", None, |p| Some(Some(key(&p.as_str()?.to_lowercase()))))?,
        textures: field(v, "textures", HashMap::new(), |t| t.as_object()?.iter().map(|(k, v)| Some((k.clone(), TextureName::read(v)?))).collect())?,
        elements: field(v, "elements", None, |e| e.as_array()?.iter().filter(|e| !e.is_null()).map(read_element).collect::<Option<Vec<_>>>().map(Some))?,
    })
}

fn read_element(v: &Value) -> Option<RawElement> {
    let from = field(v, "from", [0.0; 3], numbers)?;
    let to = field(v, "to", [16.0; 3], numbers)?;
    let mut faces = [const { None }; 6];
    for (side, f) in v["faces"].as_object().into_iter().flatten() {
        let side = direction(side)?;
        let usual = match side {
            0 => [from[0], from[2], to[0], to[2]],
            1 => [from[0], 16.0 - to[2], to[0], 16.0 - from[2]],
            2 => [16.0 - to[0], 16.0 - to[1], 16.0 - from[0], 16.0 - from[1]],
            3 => [from[0], 16.0 - to[1], to[0], 16.0 - from[1]],
            4 => [from[2], 16.0 - to[1], to[2], 16.0 - from[1]],
            _ => [16.0 - to[2], 16.0 - to[1], 16.0 - from[2], 16.0 - from[1]],
        };
        faces[side] = Some(RawFace {
            uv: field(f, "uv", usual, numbers)?,
            texture: field(f, "texture", TextureName::Path(MISSING.into()), TextureName::read)?,
            cull: field(f, "cullface", None, |c| Some(Some(direction(c.as_str()?)?)))?,
            rotation: (field(f, "rotation", 0.0, number)? as i32).div_euclid(90).rem_euclid(4) as usize,
            tinted: field(f, "tintindex", -1.0, number)? >= 0.0,
        });
    }
    let r = &v["rotation"];
    let origin = field(r, "origin", [8.0; 3], numbers)?;
    let part = |n: &str| field(r, n, 0.0, small);
    let mut turn = [part("x")?, part("y")?, part("z")?];
    let angle = part("angle")?;
    if angle != 0.0 {
        turn = [0.0; 3];
        turn[match field(r, "axis", "y".to_string(), |a| Some(a.as_str()?.to_lowercase()))?.as_str() { "x" => 0, "y" => 1, "z" => 2, _ => return None }] = angle;
    }
    let mut matrix = Matrix::NONE;
    if turn != [0.0; 3] {
        let start = matrix.translate(-origin[0], -origin[1], -origin[2]);
        matrix = start.rotate_yxz(turn[0], turn[1], turn[2]);
        if field(r, "rescale", false, Value::as_bool)? {
            let s = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].map(|axis| 1.0 / matrix.direction(axis).iter().fold(0f32, |m, v| m.max(v.abs())));
            matrix = start.scale(s[0], s[1], s[2]).rotate_yxz(turn[0], turn[1], turn[2]);
        }
        matrix = matrix.translate(origin[0], origin[1], origin[2]);
    }
    const SMALL: f32 = 1.0 / 16.0;
    Some(RawElement { from, to, matrix: matrix.scale(SMALL, SMALL, SMALL), faces })
}

/// Adds what a model takes over from its parents.
fn with_parents(name: &str, models: &HashMap<String, RawModel>) -> RawModel {
    let mut out = models[name].clone();
    let mut seen = HashSet::from([name.to_string()]);
    let mut next = out.parent.take();
    while let Some(p) = next.filter(|p| seen.insert(p.clone())) {
        let Some(parent) = models.get(&p) else { break };
        for (k, v) in &parent.textures {
            out.textures.entry(k.clone()).or_insert_with(|| v.clone());
        }
        if out.elements.is_none() {
            out.elements = parent.elements.clone();
        }
        next = parent.parent.clone();
    }
    out
}

impl RawModel {
    fn texture<'a>(&'a self, mut name: &'a TextureName) -> Option<&'a str> {
        for _ in 0..100 {
            match name {
                TextureName::Path(p) => return Some(p),
                TextureName::Reference(r) => name = self.textures.get(r)?,
            }
        }
        None
    }

    fn finish(&self, ids: &HashMap<String, i32>, textures: &[Texture]) -> Model {
        let id = |t: &TextureName| self.texture(t).and_then(|t| ids.get(t)).copied();
        let mut culling = false;
        let whole = self.elements.iter().flatten().find(|e| e.from == [0.0; 3] && e.to == [16.0; 3] && e.faces.iter().all(Option::is_some));
        if let Some(e) = whole {
            culling = e.faces.iter().flatten().all(|f| id(&f.texture).is_some_and(|t| textures[t as usize].color.a >= 1.0));
        }
        let elements = self.elements.iter().flatten().map(|e| Element {
            from: e.from,
            to: e.to,
            matrix: e.matrix,
            faces: e.faces.clone().map(|f| f.map(|f| Face { uv: f.uv, texture: id(&f.texture).unwrap_or(0), cull: f.cull, rotation: f.rotation, tinted: f.tinted })),
        });
        let named = |n: &str| self.textures.get(n).and_then(id).unwrap_or(0);
        Model { elements: elements.collect(), culling, still: named("still"), flow: named("flow") }
    }
}

// --- which models a block has ---

fn read_condition(v: &Value) -> Option<Condition> {
    let mut all = Vec::new();
    for (name, v) in v.as_object()? {
        let several = |v: &Value| v.as_array().filter(|a| !a.is_empty())?.iter().map(read_condition).collect::<Option<Vec<_>>>();
        all.push(match name.as_str() {
            "__comment" => continue,
            "OR" => Condition::Or(several(v)?),
            "AND" => Condition::And(several(v)?),
            _ => {
                let values = v.as_str().map_or_else(|| v.to_string(), String::from);
                Condition::Is(name.to_lowercase(), values.split('|').map(str::to_lowercase).collect())
            }
        });
    }
    if all.is_empty() { None } else { Some(Condition::And(all)) }
}

fn read_variants(v: &Value, models: &HashMap<String, usize>) -> Option<Vec<Variant>> {
    let one = |v: &Value| {
        let part = |n: &str| field(v, n, 0.0, small);
        let (x, y, z) = (part("x")?, part("y")?, part("z")?);
        Some(Variant {
            model: models.get(&field(v, "model", MISSING.to_string(), |m| Some(key(&m.as_str()?.to_lowercase())))?).copied(),
            // the renderer for missing ones is the usual one
            liquid: v["renderer"].as_str().is_some_and(|r| r == "bluemap:liquid" || r == "liquid"),
            matrix: ([x, y, z] != [0.0; 3]).then(|| Matrix::NONE.translate(-0.5, -0.5, -0.5).rotate_yxz(-x, -y, -z).translate(0.5, 0.5, 0.5)),
            uvlock: field(v, "uvlock", false, Value::as_bool)?,
            weight: field(v, "weight", 1.0, number)?,
        })
    };
    match v {
        Value::Array(a) => a.iter().map(one).collect(),
        Value::Object(_) => Some(vec![one(v)?]),
        _ => None,
    }
}

fn read_definition(v: &Value, models: &HashMap<String, usize>) -> Option<Definition> {
    let mut out = Definition::default();
    for (name, v) in field(v, "variants", None, |v| Some(Some(v.as_object()?)))?.into_iter().flatten() {
        if name == "__comment" {
            continue;
        }
        let set = read_variants(v, models)?;
        let (mut all, mut invalid) = (Vec::new(), false);
        if !matches!(name.as_str(), "" | "default" | "normal") {
            for part in name.split(',').filter(|p| !p.is_empty()) {
                match part.split_once('=') {
                    Some((k, v)) => all.push(Condition::Is(k.to_lowercase(), vec![v.to_lowercase()])),
                    None => invalid = true,
                }
            }
        }
        if !all.is_empty() {
            out.variants.push((Condition::And(all), set));
        } else if !invalid {
            out.other = Some(set);
        }
    }
    for part in field(v, "multipart", None, |v| Some(Some(v.as_array()?)))?.into_iter().flatten() {
        if part["apply"].is_null() {
            continue;
        }
        let when = field(part, "when", Condition::All, read_condition)?;
        out.multipart.push((when, read_variants(&part["apply"], models)?));
    }
    Some(out)
}

/// "minecraft:stem[age=1]" becomes its name and properties.
pub fn read_state(text: &str) -> (String, Vec<(String, String)>) {
    let (name, rest) = text.split_once('[').unwrap_or((text, ""));
    let mut properties: Vec<_> = rest.trim_end_matches(']').split(',').filter_map(|p| p.split_once('=')).map(|(k, v)| (k.to_string(), v.to_string())).collect();
    properties.sort();
    (key(name.trim()), properties)
}

// --- textures ---

fn read_texture(image: Image) -> Texture {
    let (mut sum, mut half_transparent) = (Color { premultiplied: true, ..Default::default() }, false);
    for x in 0..image.width {
        for y in 0..image.height {
            let c = Color::new(image.pixels[y * image.width + x], false);
            half_transparent |= c.a > 0.0 && c.a < 1.0;
            sum.add(&c.premultiplied());
        }
    }
    let p = 1.0 / (image.width * image.height) as f32;
    let color = Color { r: sum.r * p, g: sum.g * p, b: sum.b * p, a: sum.a * p, premultiplied: true };
    Texture { color: color.straight(), half_transparent, image }
}

/// Finds the textures that the models use, as the packs' lists for the atlas of blocks say.
fn load_textures(packs: &[Pack], version: (i64, i64), used: &HashSet<String>) -> HashMap<String, Texture> {
    let mut sources: Vec<Value> = Vec::new();
    for p in packs {
        p.visit(version, &mut |p| {
            for s in p.json("assets/minecraft/atlases/blocks.json").unwrap_or_default()["sources"].as_array().into_iter().flatten() {
                if !sources.contains(s) {
                    sources.push(s.clone());
                }
            }
        });
    }
    let mut out: HashMap<String, Texture> = HashMap::new();
    let load = |p: &Pack, out: &mut HashMap<String, Texture>, name: String, file: &str| {
        if !out.contains_key(&name) {
            if let Some(image) = p.read(file).and_then(|d| Image::read(&d)) {
                out.insert(name, read_texture(image));
            }
        }
    };
    let file = |name: &str| {
        let (namespace, name) = name.split_once(':').unwrap();
        format!("assets/{namespace}/textures/{name}.png")
    };
    let text = |v: &Value, n: &str| v[n].as_str().map(key);
    let kind = |v: &Value| text(v, "type").unwrap_or_default();
    for p in packs {
        p.visit(version, &mut |p| {
            let pictures: Vec<String> = p.list("assets/").into_iter().filter(|f| f.ends_with(".png")).collect();
            for s in &sources {
                match kind(s).as_str() {
                    "minecraft:directory" => {
                        let Some(folder) = s["source"].as_str() else { continue };
                        for f in &pictures {
                            let mut parts = f.splitn(4, '/');
                            let (_, Some(namespace), Some("textures"), Some(rest)) = (parts.next(), parts.next(), parts.next(), parts.next()) else { continue };
                            let Some(rest) = (if folder.is_empty() { Some(rest) } else { rest.strip_prefix(folder).and_then(|r| r.strip_prefix('/')) }) else { continue };
                            let name = format!("{namespace}:{}{}", s["prefix"].as_str().unwrap_or(""), &rest[..rest.len() - 4]);
                            if used.contains(&name) {
                                load(p, &mut out, name, f);
                            }
                        }
                    }
                    "minecraft:single" => {
                        let Some(resource) = text(s, "resource") else { continue };
                        let name = text(s, "sprite").unwrap_or(resource.clone());
                        if used.contains(&name) {
                            load(p, &mut out, name, &file(&resource));
                        }
                    }
                    "minecraft:unstitch" => {
                        let Some(resource) = text(s, "resource") else { continue };
                        load(p, &mut out, resource.clone(), &file(&resource));
                    }
                    "minecraft:paletted_permutations" => {
                        let more = s["permutations"].as_object().into_iter().flatten().map(|(_, v)| v);
                        for name in s["textures"].as_array().into_iter().flatten().chain([&s["palette_key"]]).chain(more).filter_map(Value::as_str).map(key) {
                            load(p, &mut out, name.clone(), &file(&name));
                        }
                    }
                    _ => {}
                }
            }
        });
    }
    // textures that are made from others
    for s in &sources {
        match kind(s).as_str() {
            "minecraft:unstitch" => {
                let Some(whole) = text(s, "resource").and_then(|r| out.get(&r)) else { continue };
                let part = |v: &Value, n: &str| number(&v[n]).unwrap_or(0.0);
                let scale = |size: usize, n: &str| size as f64 / Some(part(s, n)).filter(|&d| d > 0.0).unwrap_or(size as f64);
                let (fx, fy) = (scale(whole.image.width, "divisor_x"), scale(whole.image.height, "divisor_y"));
                let mut made = Vec::new();
                for r in s["regions"].as_array().into_iter().flatten() {
                    let Some(name) = text(r, "sprite").filter(|n| used.contains(n) && !out.contains_key(n)) else { continue };
                    let at = |n: &str, f: f64| (part(r, n) * f) as usize;
                    if let Some(i) = whole.image.part(at("x", fx), at("y", fy), at("width", fx), at("height", fy)) {
                        made.push((name, read_texture(i)));
                    }
                }
                out.extend(made);
            }
            "minecraft:paletted_permutations" => {
                let Some(keys) = text(s, "palette_key").and_then(|k| out.get(&k)) else { continue };
                let mut made = Vec::new();
                for (suffix, palette) in s["permutations"].as_object().into_iter().flatten() {
                    let Some(palette) = palette.as_str().and_then(|p| out.get(&key(p))) else { continue };
                    if palette.image.pixels.len() < keys.image.pixels.len() {
                        continue;
                    }
                    let map: HashMap<u32, u32> = keys.image.pixels.iter().map(|c| c | 0xFF000000).zip(palette.image.pixels.iter().copied()).collect();
                    for base in s["textures"].as_array().into_iter().flatten().filter_map(Value::as_str).map(key) {
                        let name = format!("{base}{}{suffix}", s["separator"].as_str().unwrap_or("_"));
                        let Some(from) = out.get(&base).filter(|_| used.contains(&name) && !out.contains_key(&name)) else { continue };
                        let pixels = from.image.pixels.iter().map(|&c| {
                            let to = map.get(&(c | 0xFF000000)).copied().unwrap_or(c | 0xFF000000);
                            let alpha = (c >> 24) as f32 / 255.0 * ((to >> 24) as f32 / 255.0);
                            ((alpha * 255.0) as u32) << 24 | to & 0xFFFFFF
                        });
                        made.push((name, read_texture(Image::from_pixels(from.image.width, from.image.height, pixels.collect()))));
                    }
                }
                out.extend(made);
            }
            _ => {}
        }
    }
    out
}

// --- the atlas ---

const TILE: usize = 16;
pub const COLUMNS: usize = 32;

/// All block textures in one image: 16-pixel squares, 32 per row, in material order.
/// After them come versions without holes of the see-through ones, whose colours distant solid cells have, and a white square for those cells.
fn atlas(textures: &[Texture]) -> Atlas {
    let mut squares: Vec<Vec<u32>> = textures.iter().map(|t| {
        let c = &t.color;
        let fill = 1 << 24 | ((c.r * 255.0) as u32) << 16 | ((c.g * 255.0) as u32) << 8 | (c.b * 255.0) as u32;
        // give invisible pixels the average colour so they do not darken distant textures
        t.image.square(TILE).into_iter().map(|p| if p >> 24 == 0 { fill } else { p }).collect()
    }).collect();
    let mut solid = Vec::new();
    for (i, t) in textures.iter().enumerate() {
        if t.color.a > 0.999 && !t.half_transparent {
            solid.push(i as i32);
            continue;
        }
        solid.push(squares.len() as i32);
        // holes get a darker shade, as if looking into the leaves behind them
        let from = &squares[i];
        let weight = from.iter().map(|c| (c >> 24) as u64).sum::<u64>().max(1);
        let part = |shift: u32| (from.iter().map(|c| (c >> 24) as u64 * (c >> shift & 255) as u64).sum::<u64>() / weight) as i32;
        let back = scale(part(16) << 16 | part(8) << 8 | part(0), 0.55) as u32;
        // translucent blocks such as water show their own colour, only real holes show the back
        squares.push(from.iter().map(|c| 0xFF000000 | if c >> 24 > 8 { c & 0xFFFFFF } else { back }).collect());
    }
    let white = squares.len() as i32;
    squares.push(vec![0xFFFFFFFF; TILE * TILE]);
    let average = squares.iter().map(|s| {
        let part = |shift: u32| (s.iter().map(|c| c >> shift & 255).sum::<u32>() / 256) as i32;
        part(16) << 16 | part(8) << 8 | part(0)
    }).collect();
    // power-of-two height, so the browser can build clean smaller versions of every square
    let full = (squares.len() - 1) / COLUMNS;
    let rows = if full == 0 { 1 } else { 2 << full.ilog2() };
    let mut pixels = vec![0; COLUMNS * TILE * rows * TILE];
    for (i, s) in squares.iter().enumerate() {
        for (k, c) in s.iter().enumerate() {
            pixels[(i / COLUMNS * TILE + k / TILE) * COLUMNS * TILE + i % COLUMNS * TILE + k % TILE] = *c;
        }
    }
    Atlas { solid, white, rows, png: png(COLUMNS * TILE, rows * TILE, &pixels), average }
}

/// Minecraft's fixed brightness per face direction.
pub fn shade(axis: i32, positive: bool) -> f32 {
    match axis { 0 => 0.6, 1 => if positive { 1.0 } else { 0.5 }, _ => 0.8 }
}
pub fn scale(rgb: i32, f: f32) -> i32 {
    let part = |shift: i32| ((rgb >> shift & 255) as f32 * f) as i32;
    part(16) << 16 | part(8) << 8 | part(0)
}
pub fn multiply(a: i32, b: i32) -> i32 {
    let part = |shift: i32| (a >> shift & 255) * (b >> shift & 255) / 255;
    part(16) << 16 | part(8) << 8 | part(0)
}

// --- everything together ---

/// Size of the part of a skin that has the head.
const HEAD: (usize, usize) = (64, 16);
pub const HEADS: [(&str, &str); 5] =
    [("player", "player/wide/steve"), ("zombie", "zombie/zombie"), ("skeleton", "skeleton/skeleton"), ("wither_skeleton", "skeleton/wither_skeleton"), ("creeper", "creeper/creeper")];

impl Resources {
    /// Takes the packs with the highest priority first; a Minecraft client .jar counts as one.
    pub fn load(paths: &[PathBuf]) -> Result<Resources, Error> {
        let mut packs = Vec::new();
        for p in paths {
            packs.push(Pack::open(p).map_err(|e| format!("{}: {e}", p.display()))?);
        }
        let (mut resource_version, mut data_version) = ((69, 0), (88, 0));
        // fixes for the original files, so they go between those and any custom packs
        let fixes = Pack::zip(include_bytes!("../assets/resourceExtensions.zip").to_vec())?;
        let client = packs.iter().enumerate().find_map(|(i, p)| Some((i, p.json("version.json")?["pack_version"].clone())).filter(|(_, v)| !v["resource_major"].is_null()));
        if let Some((i, v)) = client {
            let n = |name: &str| v[name].as_i64().unwrap_or(0);
            resource_version = (n("resource_major"), n("resource_minor"));
            data_version = (n("data_major"), n("data_minor"));
            let p = packs.remove(i);
            packs.extend([fixes, p]);
        } else {
            packs.push(fixes);
        }

        // the first file with a name counts
        let mut raw_models: HashMap<String, RawModel> = HashMap::new();
        let mut raw_definitions: HashMap<String, Value> = HashMap::new();
        let mut maps: Vec<Vec<u32>> = Vec::new();
        let mut map_ids: HashMap<String, usize> = HashMap::new();
        let mut colors: Vec<(String, String)> = Vec::new();
        let mut properties: HashMap<String, Vec<Rule<Properties>>> = HashMap::new();
        for p in &packs {
            p.visit(resource_version, &mut |p| {
                for file in p.list("assets/") {
                    if file.ends_with("/blockColors.json") {
                        for (k, v) in p.json(&file).unwrap_or_default().as_object().into_iter().flatten() {
                            if !colors.iter().any(|c| c.0 == *k) {
                                colors.push((k.clone(), v.as_str().map_or_else(|| v.to_string(), String::from)));
                            }
                        }
                    } else if file.ends_with("/blockProperties.json") {
                        for (k, v) in p.json(&file).unwrap_or_default().as_object().into_iter().flatten() {
                            let (name, state) = read_state(k);
                            let on = |n: &str| v[n].as_bool().unwrap_or(false);
                            let value = Properties { culling: v["culling"].as_bool(), culling_identical: on("cullingIdentical"), always_wet: on("alwaysWaterlogged"), random_offset: on("randomOffset") };
                            properties.entry(name).or_default().push((state, value));
                        }
                    } else if let (true, Some(name)) = (file.ends_with(".json"), named(&file, "models")) {
                        if !raw_models.contains_key(&name) {
                            if let Some(m) = p.json(&file).as_ref().and_then(read_model) {
                                raw_models.insert(name, m);
                            }
                        }
                    } else if let (true, Some(name)) = (file.ends_with(".json"), named(&file, "blockstates")) {
                        if !raw_definitions.contains_key(&name) {
                            if let Some(d) = p.json(&file).filter(|d| read_definition(d, &HashMap::new()).is_some()) {
                                raw_definitions.insert(name, d);
                            }
                        }
                    } else if let (true, Some(name)) = (file.ends_with(".png"), named(&file, "textures/colormap")) {
                        if let (false, Some(i)) = (map_ids.contains_key(&name), p.read(&file).and_then(|d| Image::read(&d)).filter(|i| i.width >= 256 && i.height >= 256)) {
                            map_ids.insert(name, maps.len());
                            maps.push((0..65536).map(|k| i.rgb(k % 256, k / 256)).collect());
                        }
                    }
                }
            });
        }

        let mut used: HashSet<String> = raw_models.values().flat_map(|m| m.textures.values()).filter_map(|t| match t { TextureName::Path(p) => Some(p.clone()), _ => None }).collect();
        used.insert(MISSING.into());
        let mut found: Vec<(String, Texture)> = load_textures(&packs, resource_version, &used).into_iter().filter(|t| used.contains(&t.0)).collect();
        found.sort_by(|a, b| (a.0 != MISSING, a.1.color.a < 1.0, &a.0).cmp(&(b.0 != MISSING, b.1.color.a < 1.0, &b.0)));
        let ids: HashMap<String, i32> = found.iter().enumerate().map(|(i, t)| (t.0.clone(), i as i32)).collect();
        let textures: Vec<Texture> = found.into_iter().map(|t| t.1).collect();
        let atlas = atlas(&textures);

        let mut model_ids = HashMap::new();
        let mut models = Vec::new();
        for name in raw_models.keys() {
            model_ids.insert(name.clone(), models.len());
            models.push(with_parents(name, &raw_models).finish(&ids, &textures));
        }
        let definitions = raw_definitions.iter().filter_map(|(n, d)| Some((n.clone(), read_definition(d, &model_ids)?))).collect();

        let mut tints: HashMap<String, Vec<Rule<Tint>>> = HashMap::new();
        let plain = Tint::Fixed(Color::new(0xFFFFFFFF, true));
        for (state, value) in colors {
            let (name, state) = read_state(&state);
            let tint = match value.strip_prefix('@') {
                Some("water" | "minecraft:water") => Tint::Water,
                Some("foliage" | "minecraft:foliage") => Tint::Foliage,
                Some("dry_foliage" | "minecraft:dry_foliage") => Tint::DryFoliage,
                Some("grass" | "minecraft:grass") => Tint::Grass,
                Some("redstone" | "minecraft:redstone") => Tint::Redstone,
                Some(_) => plain,
                None => match Color::parse(&value) {
                    Some(c) => Tint::Fixed(c.premultiplied()),
                    None => map_ids.get(&key(&value).replace(":colormap/", ":")).map_or(plain, |&m| Tint::Map(m)),
                },
            };
            tints.entry(name).or_default().push((state, tint));
        }

        let usual = || Biome { temperature: 0.5, downfall: 0.5, water: Color::new(4159204 | 0xFF000000, false).premultiplied(), foliage: none(), grass: none(), modifier: Modifier::None };
        fn none() -> Color {
            Color::default().premultiplied()
        }
        let mut biomes = vec![usual()];
        let mut biome_ids = HashMap::new();
        let mut default_states = HashMap::new();
        for p in &packs {
            p.visit(data_version, &mut |p| {
                for file in p.list("data/") {
                    if file.ends_with("/defaultBlockstates.json") {
                        for (_, v) in p.json(&file).unwrap_or_default().as_object().into_iter().flatten() {
                            let Some(state) = v.as_str() else { continue };
                            default_states.entry(read_state(state).0).or_insert(state.to_string());
                        }
                    }
                    let Some(name) = named(&file, "worldgen/biome").filter(|n| file.ends_with(".json") && !biome_ids.contains_key(n)) else { continue };
                    let Some(v) = p.json(&file) else { continue };
                    let (e, u) = (&v["effects"], usual());
                    let read = || {
                        Some(Biome {
                            temperature: field(&v, "temperature", u.temperature, small)?,
                            downfall: field(&v, "downfall", u.downfall, small)?,
                            water: Color { a: 1.0, ..field(e, "water_color", u.water, color)? },
                            foliage: field(e, "foliage_color", u.foliage, color)?,
                            grass: field(e, "grass_color", u.grass, color)?,
                            modifier: match e["grass_color_modifier"].as_str() {
                                Some("swamp" | "minecraft:swamp") => Modifier::Swamp,
                                Some("dark_forest" | "minecraft:dark_forest") => Modifier::DarkForest,
                                _ => Modifier::None,
                            },
                        })
                    };
                    if let Some(b) = read() {
                        biome_ids.insert(name, biomes.len() as u16);
                        biomes.push(b);
                    }
                }
            });
        }

        let read = |name: &str| packs.iter().find_map(|p| p.read(&format!("assets/minecraft/textures/{name}.png"))).and_then(|d| Image::read(&d));
        let (mut heads, mut head_pictures) = (HashMap::new(), BTreeMap::new());
        for (kind, file) in HEADS {
            let Some(image) = read(&format!("entity/{file}")) else { continue };
            let hat = kind == "player" || kind == "zombie";
            let mut out = Vec::new();
            for i in 0..HEAD.0 * HEAD.1 {
                let x = i % HEAD.0;
                let c = image.rgb(x * image.width / HEAD.0, i / HEAD.0 * image.width / HEAD.0);
                out.extend([(c >> 16) as u8, (c >> 8) as u8, c as u8, if x < HEAD.0 / 2 { 255 } else if hat { (c >> 24) as u8 } else { 0 }]);
            }
            let name = hash(&out);
            heads.insert(kind.to_string(), name.clone());
            if kind == "player" {
                // the name that the page and the web server know as well
                head_pictures.insert("player".to_string(), out.clone());
            }
            head_pictures.insert(name, out);
        }

        // the same order as Java, so that both write the same file
        let mut index: Vec<(&String, &i32)> = ids.iter().collect();
        index.sort();
        let index: serde_json::Map<String, Value> = index.into_iter().map(|(n, i)| (n.replace("minecraft:block/", ""), json!(i))).collect();
        // Minecraft's biome colours as 32 rows of 32: column = heat, hot first; row = 1 - rain * heat
        let small_map = |name: &str| read(&format!("colormap/{name}")).map_or(vec![], |m| (0..1024).map(|i| m.rgb((i % 32) * (m.width - 1) / 31, (i / 32) * (m.height - 1) / 31) & 0xFFFFFF).collect());
        let names = json!({"index": index, "solid": atlas.solid, "grass": small_map("grass"), "foliage": small_map("foliage")}).to_string().into_bytes();
        let map = |n: &str| map_ids.get(&format!("minecraft:{n}")).copied();
        Ok(Resources {
            definitions, models, textures, atlas, names, tints, properties, default_states, foliage: map("foliage"), dry_foliage: map("dry_foliage"), grass: map("grass"), maps, biomes, biome_ids,
            noise: SimplexNoise::new(2345), heads, head_pictures,
        })
    }

    /// Colour from a map by the weather, or a fixed one if the packs have no such map.
    pub fn climate(&self, tint: Tint, biome: &Biome) -> Color {
        let (map, usual) = match tint {
            Tint::Foliage => (self.foliage, 0xff48B518),
            Tint::DryFoliage => (self.dry_foliage, 0xff8f5f33),
            Tint::Grass => (self.grass, 0xff52952f),
            Tint::Map(m) => (Some(m), 0),
            _ => unreachable!(),
        };
        let Some(map) = map else { return Color::new(usual, true) };
        let heat = (biome.temperature as f64).clamp(0.0, 1.0);
        let rain = (biome.downfall as f64).clamp(0.0, 1.0) * heat;
        let (x, y) = (((1.0 - heat) * 255.0) as usize, ((1.0 - rain) * 255.0) as usize);
        Color::new(self.maps[map][y << 8 | x] | 0xFF000000, true)
    }
}

/// The value of the first rule that fits a block.
pub fn rule<T: Copy>(rules: &HashMap<String, Vec<Rule<T>>>, name: &str, properties: &[(String, String)]) -> Option<T> {
    rules.get(name)?.iter().find(|(wanted, _)| wanted.iter().all(|w| properties.contains(w))).map(|r| r.1)
}
