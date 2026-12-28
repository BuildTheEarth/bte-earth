//! Finds files in resource packs and data packs, which are folders or zip files, in the order in which BlueMap looks.
use serde_json::Value;
use std::collections::BTreeSet;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::rc::Rc;

type Zip = zip::ZipArchive<Cursor<Vec<u8>>>;

enum Files {
    Folder(PathBuf),
    Zip(std::cell::RefCell<Zip>),
}

/// A pack, or a folder in it that works like one.
#[derive(Clone)]
pub struct Pack {
    files: Rc<Files>,
    prefix: String,
}

impl Pack {
    pub fn open(path: &Path) -> std::io::Result<Pack> {
        if path.is_dir() {
            return Ok(Pack { files: Rc::new(Files::Folder(path.to_path_buf())), prefix: String::new() });
        }
        Pack::zip(std::fs::read(path)?)
    }

    pub fn zip(data: Vec<u8>) -> std::io::Result<Pack> {
        Ok(Pack { files: Rc::new(Files::Zip(Zip::new(Cursor::new(data))?.into())), prefix: String::new() })
    }

    pub fn read(&self, name: &str) -> Option<Vec<u8>> {
        let name = format!("{}{name}", self.prefix);
        match &*self.files {
            Files::Folder(f) => std::fs::read(f.join(name)).ok(),
            Files::Zip(z) => {
                let mut z = z.borrow_mut();
                let mut file = z.by_name(&name).ok()?;
                let mut out = Vec::with_capacity(file.size() as usize);
                file.read_to_end(&mut out).ok()?;
                Some(out)
            }
        }
    }

    pub fn json(&self, name: &str) -> Option<Value> {
        serde_json::from_slice(&self.read(name)?).ok()
    }

    /// All files in a folder and in the folders in it.
    pub fn list(&self, folder: &str) -> Vec<String> {
        let start = format!("{}{folder}", self.prefix);
        match &*self.files {
            Files::Folder(root) => {
                let (mut out, mut waiting) = (Vec::new(), vec![root.join(&start)]);
                while let Some(d) = waiting.pop() {
                    for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
                        let p = e.path();
                        if p.is_dir() {
                            waiting.push(p);
                        } else if let Some(name) = p.strip_prefix(root).ok().and_then(|p| p.to_str()) {
                            out.push(name[self.prefix.len()..].to_string());
                        }
                    }
                }
                out
            }
            Files::Zip(z) => z.borrow().file_names().filter(|n| n.starts_with(&start) && !n.ends_with('/')).map(|n| n[self.prefix.len()..].to_string()).collect(),
        }
    }

    fn inside(&self, folder: &str) -> Pack {
        Pack { files: self.files.clone(), prefix: format!("{}{folder}/", self.prefix) }
    }

    /// Calls something for each part of a pack that is meant for this version, most important first.
    pub fn visit(&self, version: (i64, i64), each: &mut dyn FnMut(&Pack)) {
        // data packs in data packs
        let mut nested = BTreeSet::new();
        for file in self.list("data/") {
            let parts: Vec<&str> = file.splitn(5, '/').collect();
            if parts.len() > 4 && parts[2] == "datapacks" {
                nested.insert(parts[..4].join("/"));
            } else if parts.len() == 4 && parts[2] == "datapacks" && parts[3].ends_with(".zip") {
                if let Some(Ok(p)) = self.read(&file).map(Pack::zip) {
                    p.visit(version, each);
                }
            }
        }
        for folder in nested {
            self.inside(&folder).visit(version, each);
        }
        let meta = self.json("pack.mcmeta").unwrap_or_default();
        for overlay in meta["overlays"]["entries"].as_array().into_iter().flatten().rev() {
            if let (Some(folder), true) = (overlay["directory"].as_str(), includes(overlay, version)) {
                self.inside(folder).visit(version, each);
            }
        }
        each(self);
    }
}

fn includes(overlay: &Value, version: (i64, i64)) -> bool {
    let read = |v: &Value, minor: i64| match v {
        Value::Number(_) => Some((v.as_f64()? as i64, minor)),
        Value::Array(a) => Some((a.first()?.as_i64()?, a.get(1).and_then(Value::as_i64).unwrap_or(minor))),
        _ => None,
    };
    if let (Some(min), Some(max)) = (read(&overlay["min_format"], 0), read(&overlay["max_format"], i32::MAX as i64)) {
        // BlueMap 5.31 has these the wrong way round; the same mistake gives the same picture
        return min >= version && max <= version;
    }
    let f = &overlay["formats"];
    let (min, max) = match f {
        Value::Number(_) => (f.as_i64(), f.as_i64()),
        Value::Array(a) => (a.first().and_then(Value::as_i64), a.get(1).and_then(Value::as_i64)),
        _ => (f["min_inclusive"].as_i64(), f["max_inclusive"].as_i64()),
    };
    version.0 >= min.unwrap_or(i64::MIN) && version.0 <= max.unwrap_or(i64::MAX)
}

/// "stone" and "minecraft:stone" are the same.
pub fn key(name: &str) -> String {
    if name.find(':').is_some_and(|i| i > 0) { name.to_string() } else { format!("minecraft:{name}") }
}

/// The name of something from its file, such as assets/minecraft/models/block/stone.json.
pub fn named(file: &str, folder: &str) -> Option<String> {
    let mut parts = file.splitn(3, '/');
    let (_, namespace, rest) = (parts.next()?, parts.next()?, parts.next()?);
    let name = rest.strip_prefix(folder)?.strip_prefix('/')?;
    Some(format!("{namespace}:{}", &name[..name.rfind('.')?]))
}
