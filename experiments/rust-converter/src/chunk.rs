//! Reads chunks from region files, as written by Minecraft 1.13 and later: what BlueMap's MCAWorld and its Chunk classes do
//! (MIT, see assets/LICENSE-bluemap).
use crate::blocks::Types;
use crate::mesher::MARGIN;
use crate::SIZE;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::os::unix::fs::FileExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

type Res<T> = Result<T, String>;

pub struct Section {
    /// One entry if all blocks are the same, otherwise 4096 in the order y, z, x.
    blocks: Vec<u16>,
    /// None, one, 64 or, from Minecraft 26.4 on, 4096.
    biomes: Vec<u16>,
}

#[derive(Default)]
pub struct Chunk {
    pub min_section: i32,
    sections: Vec<Option<Section>>,
    /// Until Minecraft 1.17: for each column, or for 4 x 4 x 4 blocks from the bottom up.
    old_biomes: Vec<u16>,
    flat_biomes: bool,
    /// Pictures of players' heads by place.
    heads: Vec<([i32; 3], String)>,
}

/// Biomes by number, from before Minecraft 1.18.
const OLD_BIOMES: &str = "ocean plains desert mountains forest taiga swamp river nether the_end frozen_ocean frozen_river snowy_tundra \
snowy_mountains mushroom_fields mushroom_field_shore beach desert_hills wooded_hills taiga_hills mountain_edge jungle jungle_hills jungle_edge \
deep_ocean stone_shore snowy_beach birch_forest birch_forest_hills dark_forest snowy_taiga snowy_taiga_hills giant_tree_taiga giant_tree_taiga_hills \
wooded_mountains savanna savanna_plateau badlands wooded_badlands_plateau badlands_plateau small_end_islands end_midlands end_highlands end_barrens \
warm_ocean lukewarm_ocean cold_ocean deep_warm_ocean deep_lukewarm_ocean deep_cold_ocean deep_frozen_ocean";
const LATER_BIOMES: [(i32, &str); 23] = [
    (127, "the_void"), (129, "sunflower_plains"), (130, "desert_lakes"), (131, "gravelly_mountains"), (132, "flower_forest"), (133, "taiga_mountains"),
    (134, "swamp_hills"), (140, "ice_spikes"), (149, "modified_jungle"), (151, "modified_jungle_edge"), (155, "tall_birch_forest"), (156, "tall_birch_hills"),
    (157, "dark_forest_hills"), (158, "snowy_taiga_mountains"), (160, "giant_spruce_taiga"), (161, "giant_spruce_taiga_hills"),
    (162, "modified_gravelly_mountains"), (163, "shattered_savanna"), (164, "shattered_savanna_plateau"), (165, "eroded_badlands"),
    (166, "modified_wooded_badlands_plateau"), (167, "modified_badlands_plateau"), (168, "bamboo_jungle"),
];

fn old_biome(id: i32) -> Option<&'static str> {
    if id == 169 {
        return Some("bamboo_jungle_hills");
    }
    usize::try_from(id).ok().and_then(|i| OLD_BIOMES.split(' ').nth(i)).or_else(|| LATER_BIOMES.iter().find(|b| b.0 == id).map(|b| b.1))
}

impl Chunk {
    #[inline]
    fn section(&self, y: i32) -> Option<&Section> {
        self.sections.get(((y >> 4) - self.min_section) as usize)?.as_ref()
    }

    /// The type of a block, or None for air where nothing is stored.
    #[inline]
    pub fn block(&self, x: usize, y: i32, z: usize) -> Option<u16> {
        let b = &self.section(y)?.blocks;
        Some(if b.len() == 1 { b[0] } else { b[(y as usize & 15) << 8 | z << 4 | x] })
    }

    pub fn biome(&self, x: usize, y: i32, z: usize) -> u16 {
        let old = &self.old_biomes;
        if self.flat_biomes {
            return if old.len() < 256 { 0 } else { old[z << 4 | x] };
        }
        if old.len() >= 16 {
            let (mut i, n) = ((y & !3) << 2 | (z as i32 & 12) | x as i32 >> 2, old.len() as i32);
            if i >= n {
                i -= (((i - n) >> 4) + 1) * 16;
            }
            if i < 0 {
                i -= (i >> 4) * 16;
            }
            return old[i as usize];
        }
        match self.section(y).map(|s| &s.biomes) {
            Some(b) if b.len() == 1 => b[0],
            Some(b) if b.len() == 64 => b[(y as usize & 15) >> 2 << 4 | z >> 2 << 2 | x >> 2],
            Some(b) if b.len() == 4096 => b[(y as usize & 15) << 8 | z << 4 | x],
            _ => 0,
        }
    }

    /// The highest section that has something in it, or else the lowest.
    pub fn top_section(&self, is_air: impl Fn(u16) -> bool) -> i32 {
        let there = self.sections.iter().rposition(|s| s.as_ref().is_some_and(|s| s.blocks.iter().any(|&b| !is_air(b))));
        self.min_section + there.unwrap_or(0) as i32
    }

    /// Name of the picture on a player's head.
    pub fn head(&self, place: [i32; 3]) -> Option<&str> {
        self.heads.iter().rfind(|h| h.0 == place).map(|h| h.1.as_str())
    }
}

type Slot = Arc<OnceLock<Res<Option<Arc<Chunk>>>>>;
type Region = Arc<(File, Vec<u8>)>;

/// Chunks of one step. Each is read once, and forgotten after the last tile that needs it.
pub struct Chunks {
    folder: PathBuf,
    pub types: Arc<Types>,
    regions: Mutex<HashMap<(i32, i32), Res<Option<Region>>>>,
    chunks: Mutex<HashMap<(i32, i32), (u32, Slot)>>,
}

/// All chunks around a tile.
fn around(x: i32, z: i32) -> impl Iterator<Item = (i32, i32)> {
    let n = (SIZE + 2 * MARGIN) as i32 / 16;
    let corner = |t: i32| (t * SIZE as i32 - MARGIN as i32) >> 4;
    (0..n * n).map(move |i| (corner(x) + i % n, corner(z) + i / n))
}

impl Chunks {
    /// Takes the tiles that will be made.
    pub fn new(folder: PathBuf, types: Arc<Types>, tiles: impl Iterator<Item = (i32, i32)>) -> Self {
        let mut chunks: HashMap<(i32, i32), (u32, Slot)> = HashMap::new();
        for c in tiles.flat_map(|(x, z)| around(x, z)) {
            chunks.entry(c).or_default().0 += 1;
        }
        Chunks { folder, types, regions: Default::default(), chunks: Mutex::new(chunks) }
    }

    /// Has to be called when a tile is finished.
    pub fn done(&self, x: i32, z: i32) {
        let mut chunks = self.chunks.lock().unwrap();
        let mut old = Vec::new();
        for c in around(x, z) {
            if let Some(v) = chunks.get_mut(&c) {
                v.0 = v.0.saturating_sub(1);
                if v.0 == 0 {
                    old.push(chunks.remove(&c));
                }
            }
        }
        drop(chunks); // before the chunks themselves, which takes longer
    }

    /// None if the chunk was never generated.
    pub fn get(&self, x: i32, z: i32) -> Res<Option<Arc<Chunk>>> {
        let slot = self.chunks.lock().unwrap().entry((x, z)).or_default().1.clone();
        slot.get_or_init(|| self.read(x, z).map(|c| c.map(Arc::new)).map_err(|e| format!("Cannot read chunk {x}, {z}: {e}"))).clone()
    }

    fn region(&self, x: i32, z: i32) -> Res<Option<Region>> {
        let open = || {
            let file = match File::open(self.folder.join(format!("r.{x}.{z}.mca"))) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                f => f.map_err(|e| e.to_string())?,
            };
            if file.metadata().is_ok_and(|m| m.len() == 0) {
                return Ok(None);
            }
            let mut header = vec![0; 4096];
            file.read_exact_at(&mut header, 0).map_err(|e| e.to_string())?;
            Ok(Some(Arc::new((file, header))))
        };
        self.regions.lock().unwrap().entry((x, z)).or_insert_with(open).clone()
    }

    fn read(&self, x: i32, z: i32) -> Res<Option<Chunk>> {
        let Some(region) = self.region(x >> 5, z >> 5)? else { return Ok(None) };
        let at = ((z & 31) * 32 + (x & 31)) as usize * 4;
        let location = u32::from_be_bytes(region.1[at..at + 4].try_into().unwrap());
        if location & 255 == 0 {
            return Ok(None);
        }
        let mut packed = vec![0; (location & 255) as usize * 4096];
        region.0.read_exact_at(&mut packed, (location >> 8) as u64 * 4096).map_err(|e| e.to_string())?;
        let mut compression = packed[4];
        let mut packed = &packed[5..];
        let outside;
        if compression > 127 {
            compression -= 128;
            outside = std::fs::read(self.folder.join(format!("c.{x}.{z}.mcc"))).map_err(|e| e.to_string())?;
            packed = &outside;
        }
        let parse = |nbt: &[u8]| parse(nbt, &self.types);
        match compression {
            2 => {
                thread_local!(static UNPACKER: std::cell::RefCell<(libdeflater::Decompressor, Vec<u8>)> = std::cell::RefCell::new((libdeflater::Decompressor::new(), vec![0; 1 << 18])));
                UNPACKER.with_borrow_mut(|(unpacker, nbt)| loop {
                    match unpacker.zlib_decompress(packed, nbt) {
                        Ok(n) => return parse(&nbt[..n]),
                        Err(libdeflater::DecompressionError::InsufficientSpace) if nbt.len() < 1 << 28 => nbt.resize(nbt.len() * 2, 0),
                        Err(e) => return Err(e.to_string()),
                    }
                })
            }
            1 => {
                let mut nbt = Vec::new();
                flate2::read::GzDecoder::new(packed).read_to_end(&mut nbt).map_err(|e| e.to_string())?;
                parse(&nbt)
            }
            0 | 3 => parse(packed),
            4 => parse(&unpack_lz4(packed).ok_or("damaged LZ4 data")?),
            c => Err(format!("unknown compression {c}")),
        }
    }
}

/// Blocks as lz4-java writes them.
fn unpack_lz4(mut data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    while data.get(..8)? == b"LZ4Block" {
        let int = |i: usize| Some(u32::from_le_bytes(data.get(i..i + 4)?.try_into().ok()?) as usize);
        let (method, packed, full) = (data[8] & 0xF0, int(9)?, int(13)?);
        if full == 0 {
            return Some(out);
        }
        let block = data.get(21..21 + packed)?;
        if method == 0x10 { out.extend(block) } else { out.write_all(&lz4_flex::block::decompress(block, full).ok()?).ok()? }
        data = &data[21 + packed..];
        if data.len() < 21 {
            return Some(out);
        }
    }
    None
}

/// Walks through NBT without building it up in memory.
struct Nbt<'a> {
    data: &'a [u8],
    at: usize,
}

const DAMAGED: &str = "damaged NBT";

impl<'a> Nbt<'a> {
    fn bytes(&mut self, n: usize) -> Res<&'a [u8]> {
        let out = self.data.get(self.at..self.at.saturating_add(n)).ok_or(DAMAGED)?;
        self.at += n;
        Ok(out)
    }
    fn byte(&mut self) -> Res<u8> {
        Ok(self.bytes(1)?[0])
    }
    fn int(&mut self) -> Res<i32> {
        Ok(i32::from_be_bytes(self.bytes(4)?.try_into().unwrap()))
    }
    fn length(&mut self) -> Res<usize> {
        usize::try_from(self.int()?).map_err(|_| DAMAGED.to_string())
    }
    /// A whole number of any size.
    fn number(&mut self, tag: u8) -> Res<i32> {
        Ok(match tag {
            1 => self.byte()? as i8 as i32,
            2 => i16::from_be_bytes(self.bytes(2)?.try_into().unwrap()) as i32,
            3 => self.int()?,
            4 => i64::from_be_bytes(self.bytes(8)?.try_into().unwrap()) as i32,
            _ => return Err(DAMAGED.into()),
        })
    }
    fn text(&mut self) -> Res<&'a str> {
        let n = u16::from_be_bytes(self.bytes(2)?.try_into().unwrap()) as usize;
        // names never have the few characters that Java writes in its own way
        Ok(std::str::from_utf8(self.bytes(n)?).unwrap_or("?"))
    }
    fn skip(&mut self, tag: u8) -> Res<()> {
        let size = match tag {
            1 => 1,
            2 => 2,
            3 | 5 => 4,
            4 | 6 => 8,
            7 => self.length()?,
            8 => return self.text().map(drop),
            9 => return self.list(|n, tag| n.skip(tag)),
            10 => return self.compound(|n, tag, _| n.skip(tag)),
            11 => self.length()? * 4,
            12 => self.length()? * 8,
            _ => return Err(DAMAGED.into()),
        };
        self.bytes(size).map(drop)
    }
    fn list(&mut self, mut each: impl FnMut(&mut Self, u8) -> Res<()>) -> Res<()> {
        let tag = self.byte()?;
        for _ in 0..self.int()? {
            if tag == 0 {
                break;
            }
            each(self, tag)?;
        }
        Ok(())
    }
    fn compound(&mut self, mut each: impl FnMut(&mut Self, u8, &'a str) -> Res<()>) -> Res<()> {
        loop {
            let tag = self.byte()?;
            if tag == 0 {
                return Ok(());
            }
            let name = self.text()?;
            each(self, tag, name)?;
        }
    }
    fn longs(&mut self) -> Res<&'a [u8]> {
        let n = self.length()? * 8;
        self.bytes(n)
    }
    /// Finds a field on the outermost level.
    fn find<T>(data: &'a [u8], wanted: &[&str], mut read: impl FnMut(&mut Self, u8, &'a str) -> Res<T>) -> Res<Vec<T>> {
        let mut n = Nbt { data, at: 1 };
        let mut out = Vec::new();
        n.text()?;
        n.compound(|n, tag, name| if wanted.contains(&name) { out.push(read(n, tag, name)?); Ok(()) } else { n.skip(tag) })?;
        Ok(out)
    }

    fn state(&mut self, tag: u8, types: &Types) -> Res<u16> {
        if tag == 8 {
            return Ok(types.usual(self.text()?));
        }
        let (mut block, mut usual, mut properties) = (None, false, None);
        self.compound(|n, tag, name| {
            match name {
                "Name" | "id" => block = Some(n.text()?),
                "Properties" | "properties" => {
                    let mut p = Vec::new();
                    n.compound(|n, _, name| { p.push((name, n.text()?)); Ok(()) })?;
                    properties = Some(p);
                }
                "" => {
                    block = Some(n.text()?);
                    usual = true;
                }
                _ => n.skip(tag)?,
            }
            Ok(())
        })?;
        let block = block.ok_or("a block without a name")?;
        if usual && properties.is_none() {
            return Ok(types.usual(block));
        }
        let mut properties = properties.unwrap_or_default();
        properties.sort();
        Ok(types.id(block, &properties))
    }

    /// Place and picture of a player's head.
    fn head(&mut self) -> Res<Option<([i32; 3], String)>> {
        let (mut place, mut skin, mut skull) = ([0; 3], None, false);
        self.compound(|n, tag, name| {
            match (name, tag) {
                ("x", _) => place[0] = n.number(tag)?,
                ("y", _) => place[1] = n.number(tag)?,
                ("z", _) => place[2] = n.number(tag)?,
                ("id", 8) => skull = matches!(n.text()?, "minecraft:skull" | "skull"),
                ("profile", 10) => n.compound(|n, tag, name| {
                    if (name, tag) != ("properties", 9) {
                        return n.skip(tag);
                    }
                    n.list(|n, tag| {
                        if tag != 10 {
                            return n.skip(tag);
                        }
                        let (mut textures, mut value) = (false, None);
                        n.compound(|n, tag, name| {
                            match (name, tag) {
                                ("name", 8) => textures = n.text()? == "textures",
                                ("value", 8) => value = Some(n.text()?),
                                _ => n.skip(tag)?,
                            }
                            Ok(())
                        })?;
                        if textures && skin.is_none() {
                            skin = value.and_then(head_skin);
                        }
                        Ok(())
                    })
                })?,
                _ => n.skip(tag)?,
            }
            Ok(())
        })?;
        Ok(skin.filter(|_| skull).map(|s| (place, s)))
    }
}

/// Name of the picture in the "textures" property of a player's profile: HeadSkin.java.
pub fn head_skin(value: &str) -> Option<String> {
    use base64::engine::{general_purpose::GeneralPurpose, DecodePaddingMode, Engine, GeneralPurposeConfig};
    const DECODER: GeneralPurpose = GeneralPurpose::new(&base64::alphabet::STANDARD, GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent));
    let value: String = value.chars().filter(|c| c.is_ascii_alphanumeric() || "+/=".contains(*c)).collect();
    let text = String::from_utf8_lossy(&DECODER.decode(value).ok()?).into_owned();
    // a name in quotes and a colon
    let after = |text: &str, name: &str| {
        text.match_indices(name).find_map(|(i, _)| {
            let rest = &text[i + name.len()..];
            rest.trim_start().starts_with(':').then_some((i, text.len() - rest.trim_start().len() + 1))
        })
    };
    let text = &text[after(&text, "\"SKIN\"")?.1..];
    let end = ["\"CAPE\"", "\"ELYTRA\""].iter().filter_map(|n| after(text, n)).map(|p| p.0).min().unwrap_or(text.len());
    const ADDRESS: &str = "textures.minecraft.net/texture/";
    text[..end].match_indices(ADDRESS).find_map(|(i, _)| {
        let rest = &text[i + ADDRESS.len()..end];
        let n = rest.bytes().take_while(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b)).count();
        ((1..=64).contains(&n) && !rest[n..].starts_with(|c: char| c.is_ascii_alphanumeric())).then(|| rest[..n].to_string())
    })
}

fn parse(data: &[u8], types: &Types) -> Res<Option<Chunk>> {
    let version = Nbt::find(data, &["DataVersion"], |n, tag, _| n.number(tag))?.pop().unwrap_or(0);
    if version < 0 {
        return Ok(None);
    }
    let old = version < 2844;
    let mut chunk = Chunk { flat_biomes: version < 2200, ..Default::default() };
    let mut status = "minecraft:empty";
    let mut found: Vec<(i32, Section)> = Vec::new();
    let mut field = |n: &mut Nbt<'_>, tag: u8, name: &str| -> Res<()> {
        match (name, tag, old) {
            ("sections", 9, false) | ("Sections", 9, true) => n.list(|n, _| {
                let mut y = 0;
                let (mut palette, mut longs, mut biomes, mut biome_longs) = (Vec::new(), &[][..], Vec::new(), &[][..]);
                n.compound(|n, tag, name| {
                    match (name, old) {
                        ("Y", _) => y = n.number(tag)?,
                        ("Palette", true) => n.list(|n, tag| { palette.push(n.state(tag, types)?); Ok(()) })?,
                        ("BlockStates", true) => longs = n.longs()?,
                        ("block_states", false) => n.compound(|n, tag, name| {
                            match name {
                                "palette" => n.list(|n, tag| { palette.push(n.state(tag, types)?); Ok(()) })?,
                                "data" => longs = n.longs()?,
                                _ => n.skip(tag)?,
                            }
                            Ok(())
                        })?,
                        ("biomes", false) => n.compound(|n, tag, name| {
                            match name {
                                "palette" => n.list(|n, _| {
                                    let name = n.text()?;
                                    let ids = &types.resources.biome_ids;
                                    biomes.push(ids.get(name).or_else(|| ids.get(&crate::packs::key(name))).copied().unwrap_or(0));
                                    Ok(())
                                })?,
                                "data" => biome_longs = n.longs()?,
                                _ => n.skip(tag)?,
                            }
                            Ok(())
                        })?,
                        _ => n.skip(tag)?,
                    }
                    Ok(())
                })?;
                if palette.is_empty() {
                    palette.push(types.air.id);
                }
                let bits = longs.len() / 8 * 64 / 4096;
                let blocks = if version < 2500 { unpack_stream(&palette, longs, types.missing) } else { unpack(&palette, longs, bits.max(1), 4096, types.missing) };
                let bits = (usize::BITS - biomes.len().saturating_sub(1).leading_zeros()).max(1) as usize;
                let biomes = unpack(&biomes, biome_longs, bits, if version >= 5116 { 4096 } else { 64 }, 0);
                found.push((y, Section { blocks, biomes }));
                Ok(())
            }),
            ("Biomes", 11, true) => {
                let count = n.length()?;
                let ids = &types.resources.biome_ids;
                chunk.old_biomes = n.bytes(count * 4)?.chunks_exact(4).map(|b| {
                    let name = old_biome(i32::from_be_bytes(b.try_into().unwrap()));
                    name.and_then(|n| ids.get(&format!("minecraft:{n}"))).copied().unwrap_or(0)
                }).collect();
                Ok(())
            }
            ("block_entities", 9, false) | ("TileEntities", 9, true) => n.list(|n, tag| {
                if tag == 10 { chunk.heads.extend(n.head()?) } else { n.skip(tag)? }
                Ok(())
            }),
            _ => n.skip(tag),
        }
    };
    if old {
        Nbt::find(data, &["Level"], |n, tag, _| if tag != 10 { n.skip(tag) } else {
            n.compound(|n, tag, name| if name == "Status" && tag == 8 { status = n.text()?; Ok(()) } else { field(n, tag, name) })
        })?;
    } else {
        Nbt::find(data, &["sections", "block_entities", "Status", "status"], |n, tag, name| {
            if name == if version >= 5116 { "status" } else { "Status" } && tag == 8 { status = n.text()?; Ok(()) } else { field(n, tag, name) }
        })?;
    }
    if matches!(status, "minecraft:empty" | "empty") {
        return Ok(None);
    }
    let min = found.iter().map(|f| f.0).min().unwrap_or(0);
    let max = found.iter().map(|f| f.0).max().unwrap_or(min - 1);
    if max - min > 1024 {
        return Err("sections too far apart".into());
    }
    chunk.min_section = min;
    chunk.sections = (min..=max).map(|_| None).collect();
    for (y, s) in found {
        chunk.sections[(y - min) as usize] = Some(s);
    }
    Ok(Some(chunk))
}

fn unpack(palette: &[u16], data: &[u8], bits: usize, count: usize, unknown: u16) -> Vec<u16> {
    if palette.len() <= 1 {
        return palette.to_vec();
    }
    let mut out = Vec::with_capacity(count);
    for long in data.chunks_exact(8) {
        let mut long = u64::from_be_bytes(long.try_into().unwrap());
        for _ in 0..(64 / bits).min(count - out.len()) {
            out.push(*palette.get((long & ((1 << bits) - 1)) as usize).unwrap_or(&unknown));
            long >>= bits;
        }
    }
    out.resize(count, palette[0]);
    out
}

/// Until Minecraft 1.15, numbers could start in one long and end in the next.
fn unpack_stream(palette: &[u16], data: &[u8], unknown: u16) -> Vec<u16> {
    if palette.len() <= 1 {
        return palette.to_vec();
    }
    let longs: Vec<u64> = data.chunks_exact(8).map(|l| u64::from_be_bytes(l.try_into().unwrap())).collect();
    let bits = longs.len() >> 6;
    (0..4096).map(|i| {
        let (at, shift) = (i * bits >> 6, i * bits & 63);
        let mut v = longs.get(at).map_or(0, |l| l >> shift);
        if shift + bits > 64 {
            v |= longs.get(at + 1).map_or(0, |l| l << (64 - shift));
        }
        *palette.get((v & ((1 << bits.min(63)) - 1)) as usize).unwrap_or(&unknown)
    }).collect()
}
