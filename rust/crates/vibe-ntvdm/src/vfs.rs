// Virtual and Host filesystem abstraction for MS-DOS path resolution,
// case-insensitive lookup, wildcard matching, 8.3 & LFN support, and virtual root (-r).

use std::collections::BTreeMap;

pub const ATTR_READ_ONLY: u8 = 0x01;
pub const ATTR_HIDDEN: u8 = 0x02;
pub const ATTR_SYSTEM: u8 = 0x04;
pub const ATTR_VOLUME: u8 = 0x08;
pub const ATTR_DIR: u8 = 0x10;
pub const ATTR_ARCHIVE: u8 = 0x20;

#[derive(Debug, Clone)]
pub struct DirEntry {
    pub name: String,
    pub short_name: String,
    pub attr: u8,
    pub size: u32,
    pub dos_time: u16,
    pub dos_date: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenMode {
    ReadOnly,
    WriteOnly,
    ReadWrite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VfsError {
    NotFound,
    PathNotFound,
    AccessDenied,
    AlreadyExists,
    NotEmpty,
    InvalidHandle,
    IoError,
}

impl VfsError {
    pub fn to_dos_error(self) -> u16 {
        match self {
            VfsError::NotFound => 2,
            VfsError::PathNotFound => 3,
            VfsError::AccessDenied => 5,
            VfsError::InvalidHandle => 6,
            VfsError::AlreadyExists => 80,
            VfsError::NotEmpty => 5,
            VfsError::IoError => 5,
        }
    }
}

pub trait Vfs {
    fn open_file(&mut self, dos_path: &str, mode: OpenMode, create: bool, truncate: bool) -> Result<usize, VfsError>;
    fn close_file(&mut self, id: usize);
    fn read_file(&mut self, id: usize, buf: &mut [u8]) -> Result<usize, VfsError>;
    fn write_file(&mut self, id: usize, data: &[u8]) -> Result<usize, VfsError>;
    fn seek_file(&mut self, id: usize, offset: i64, origin: u8) -> Result<u32, VfsError>;
    fn file_datetime(&self, id: usize) -> Result<(u16, u16), VfsError>;
    fn set_file_datetime(&mut self, id: usize, time: u16, date: u16) -> Result<(), VfsError>;
    fn flush_file(&mut self, id: usize) -> Result<(), VfsError>;

    fn stat(&self, dos_path: &str) -> Result<DirEntry, VfsError>;
    fn set_attr(&mut self, dos_path: &str, attr: u8) -> Result<(), VfsError>;
    fn delete_file(&mut self, dos_path: &str) -> Result<(), VfsError>;
    fn rename(&mut self, old_path: &str, new_path: &str) -> Result<(), VfsError>;
    fn mkdir(&mut self, dos_path: &str) -> Result<(), VfsError>;
    fn rmdir(&mut self, dos_path: &str) -> Result<(), VfsError>;
    fn list_dir(&self, dos_dir: &str) -> Result<Vec<DirEntry>, VfsError>;
    fn read_whole_file(&self, dos_path: &str) -> Result<Vec<u8>, VfsError>;
    fn is_dir(&self, dos_path: &str) -> bool {
        self.stat(dos_path).map(|e| (e.attr & ATTR_DIR) != 0).unwrap_or(false)
    }
}

/// Normalize a DOS path relative to current drive and working directory (no drive prefix, forward-slash or backslash).
/// Returns canonical components like `["DIR", "FILE.TXT"]` (preserving case of input).
pub fn normalize_dos_path(current_dir: &str, input: &str) -> Vec<String> {
    let mut s = input.trim();
    // Strip drive prefix like "C:"
    if s.len() >= 2 && s.as_bytes()[1] == b':' {
        s = &s[2..];
    }
    let is_abs = s.starts_with('\\') || s.starts_with('/');
    let mut parts: Vec<String> = Vec::new();
    if !is_abs {
        for p in current_dir.split(['\\', '/']) {
            if !p.is_empty() {
                parts.push(p.to_string());
            }
        }
    }
    for p in s.split(['\\', '/']) {
        match p {
            "" | "." => {}
            ".." => { parts.pop(); }
            other => parts.push(other.to_string()),
        }
    }
    parts
}

/// Split a normalized DOS path into (directory_string, filename_or_pattern).
pub fn split_dir_and_name(current_dir: &str, input: &str) -> (String, String) {
    let mut parts = normalize_dos_path(current_dir, input);
    let name = parts.pop().unwrap_or_default();
    let dir = if parts.is_empty() {
        "\\".to_string()
    } else {
        format!("\\{}", parts.join("\\"))
    };
    (dir, name)
}

/// Format an arbitrary filename into an uppercase 8.3 DOS name.
pub fn to_short_83(name: &str) -> String {
    if name == "." || name == ".." {
        return name.to_string();
    }
    let upper = name.to_ascii_uppercase();
    let (stem, ext) = match upper.rfind('.') {
        Some(pos) if pos > 0 => (&upper[..pos], &upper[pos + 1..]),
        _ => (upper.as_str(), ""),
    };
    let clean_stem: String = stem.chars().filter(|&c| c != '.' && c != ' ').take(8).collect();
    let clean_ext: String = ext.chars().filter(|&c| c != '.' && c != ' ').take(3).collect();
    if clean_ext.is_empty() {
        clean_stem
    } else {
        format!("{clean_stem}.{clean_ext}")
    }
}

/// Case-insensitive DOS wildcard matcher supporting `*` and `?` (including `*.*` matching extensionless files).
pub fn dos_wildcard_match(pattern: &str, name: &str) -> bool {
    let pat = pattern.to_ascii_uppercase();
    let nam = name.to_ascii_uppercase();
    if pat == "*.*" || pat == "*" {
        return true;
    }
    // Split 8.3 style if pattern has a single dot and no wildcards crossing dot
    if let Some(pdot) = pat.rfind('.') {
        let p_stem = &pat[..pdot];
        let p_ext = &pat[pdot + 1..];
        let (n_stem, n_ext) = match nam.rfind('.') {
            Some(ndot) => (&nam[..ndot], &nam[ndot + 1..]),
            None => (nam.as_str(), ""),
        };
        return glob_match(p_stem.as_bytes(), n_stem.as_bytes())
            && glob_match(p_ext.as_bytes(), n_ext.as_bytes());
    }
    glob_match(pat.as_bytes(), nam.as_bytes())
}

fn glob_match(pat: &[u8], text: &[u8]) -> bool {
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_pi, mut star_ti) = (None, 0usize);
    while ti < text.len() {
        if pi < pat.len() && (pat[pi] == b'?' || pat[pi] == text[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < pat.len() && pat[pi] == b'*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < pat.len() && pat[pi] == b'*' {
        pi += 1;
    }
    pi == pat.len()
}

pub fn default_dos_datetime() -> (u16, u16) {
    // 2026-01-01 12:00:00 -> date: ((2026-1980)<<9) | (1<<5) | 1, time: (12<<11)
    let date = ((46u16) << 9) | (1 << 5) | 1;
    let time = 12u16 << 11;
    (time, date)
}

// ============================================================================
// MemoryVfs: In-memory case-insensitive DOS filesystem (works everywhere incl. wasm32)
// ============================================================================

#[derive(Debug, Clone)]
enum MemNode {
    File {
        name: String,
        data: Vec<u8>,
        attr: u8,
        dos_time: u16,
        dos_date: u16,
    },
    Dir {
        name: String,
        attr: u8,
        dos_time: u16,
        dos_date: u16,
        children: BTreeMap<String, MemNode>, // key = uppercase name
    },
}

struct MemOpenFile {
    path_keys: Vec<String>,
    pos: usize,
    mode: OpenMode,
}

pub struct MemoryVfs {
    root: MemNode,
    open_files: BTreeMap<usize, MemOpenFile>,
    next_id: usize,
}

impl Default for MemoryVfs {
    fn default() -> Self {
        Self::new()
    }
}

impl MemoryVfs {
    pub fn new() -> Self {
        let (dos_time, dos_date) = default_dos_datetime();
        Self {
            root: MemNode::Dir {
                name: String::new(),
                attr: ATTR_DIR,
                dos_time,
                dos_date,
                children: BTreeMap::new(),
            },
            open_files: BTreeMap::new(),
            next_id: 1,
        }
    }

    pub fn add_file(&mut self, dos_path: &str, data: Vec<u8>) {
        let parts = normalize_dos_path("\\", dos_path);
        if parts.is_empty() { return; }
        let (dos_time, dos_date) = default_dos_datetime();
        let mut cur = &mut self.root;
        for dir in &parts[..parts.len() - 1] {
            let key = dir.to_ascii_uppercase();
            if let MemNode::Dir { children, .. } = cur {
                cur = children.entry(key).or_insert_with(|| MemNode::Dir {
                    name: dir.clone(),
                    attr: ATTR_DIR,
                    dos_time,
                    dos_date,
                    children: BTreeMap::new(),
                });
            }
        }
        let fname = parts.last().unwrap().clone();
        let key = fname.to_ascii_uppercase();
        if let MemNode::Dir { children, .. } = cur {
            children.insert(key, MemNode::File {
                name: fname,
                data,
                attr: ATTR_ARCHIVE,
                dos_time,
                dos_date,
            });
        }
    }

    fn get_node(&self, keys: &[String]) -> Option<&MemNode> {
        let mut cur = &self.root;
        for k in keys {
            match cur {
                MemNode::Dir { children, .. } => {
                    cur = children.get(&k.to_ascii_uppercase())?;
                }
                MemNode::File { .. } => return None,
            }
        }
        Some(cur)
    }

    fn get_node_mut(&mut self, keys: &[String]) -> Option<&mut MemNode> {
        let mut cur = &mut self.root;
        for k in keys {
            match cur {
                MemNode::Dir { children, .. } => {
                    cur = children.get_mut(&k.to_ascii_uppercase())?;
                }
                MemNode::File { .. } => return None,
            }
        }
        Some(cur)
    }

    fn node_to_entry(node: &MemNode) -> DirEntry {
        match node {
            MemNode::File { name, data, attr, dos_time, dos_date } => DirEntry {
                name: name.clone(),
                short_name: to_short_83(name),
                attr: *attr,
                size: data.len() as u32,
                dos_time: *dos_time,
                dos_date: *dos_date,
            },
            MemNode::Dir { name, attr, dos_time, dos_date, .. } => DirEntry {
                name: name.clone(),
                short_name: to_short_83(name),
                attr: *attr,
                size: 0,
                dos_time: *dos_time,
                dos_date: *dos_date,
            },
        }
    }
}

impl Vfs for MemoryVfs {
    fn open_file(&mut self, dos_path: &str, mode: OpenMode, create: bool, truncate: bool) -> Result<usize, VfsError> {
        let parts = normalize_dos_path("\\", dos_path);
        if parts.is_empty() { return Err(VfsError::AccessDenied); }
        let keys: Vec<String> = parts.iter().map(|s| s.to_ascii_uppercase()).collect();
        let parent_keys = &keys[..keys.len() - 1];
        let fname = parts.last().unwrap().clone();
        let fkey = keys.last().unwrap().clone();

        let parent = self.get_node_mut(parent_keys).ok_or(VfsError::PathNotFound)?;
        let MemNode::Dir { children, .. } = parent else {
            return Err(VfsError::PathNotFound);
        };

        if let Some(node) = children.get_mut(&fkey) {
            match node {
                MemNode::Dir { .. } => return Err(VfsError::AccessDenied),
                MemNode::File { data, .. } => {
                    if truncate {
                        data.clear();
                    }
                }
            }
        } else if create {
            let (dos_time, dos_date) = default_dos_datetime();
            children.insert(fkey, MemNode::File {
                name: fname,
                data: Vec::new(),
                attr: ATTR_ARCHIVE,
                dos_time,
                dos_date,
            });
        } else {
            return Err(VfsError::NotFound);
        }

        let id = self.next_id;
        self.next_id += 1;
        self.open_files.insert(id, MemOpenFile { path_keys: keys, pos: 0, mode });
        Ok(id)
    }

    fn close_file(&mut self, id: usize) {
        self.open_files.remove(&id);
    }

    fn read_file(&mut self, id: usize, buf: &mut [u8]) -> Result<usize, VfsError> {
        let (keys, pos) = {
            let of = self.open_files.get(&id).ok_or(VfsError::InvalidHandle)?;
            if of.mode == OpenMode::WriteOnly {
                return Err(VfsError::AccessDenied);
            }
            (of.path_keys.clone(), of.pos)
        };
        let node = self.get_node(&keys).ok_or(VfsError::NotFound)?;
        let MemNode::File { data, .. } = node else {
            return Err(VfsError::AccessDenied);
        };
        if pos >= data.len() {
            return Ok(0);
        }
        let avail = (data.len() - pos).min(buf.len());
        buf[..avail].copy_from_slice(&data[pos..pos + avail]);
        if let Some(of) = self.open_files.get_mut(&id) {
            of.pos += avail;
        }
        Ok(avail)
    }

    fn write_file(&mut self, id: usize, src: &[u8]) -> Result<usize, VfsError> {
        let (keys, pos) = {
            let of = self.open_files.get(&id).ok_or(VfsError::InvalidHandle)?;
            if of.mode == OpenMode::ReadOnly {
                return Err(VfsError::AccessDenied);
            }
            (of.path_keys.clone(), of.pos)
        };
        let node = self.get_node_mut(&keys).ok_or(VfsError::NotFound)?;
        let MemNode::File { data, .. } = node else {
            return Err(VfsError::AccessDenied);
        };
        if src.is_empty() {
            // DOS INT 21h AH=40h with CX=0 truncates/extends file to current position.
            data.resize(pos, 0);
            return Ok(0);
        }
        let end = pos + src.len();
        if end > data.len() {
            data.resize(end, 0);
        }
        data[pos..end].copy_from_slice(src);
        if let Some(of) = self.open_files.get_mut(&id) {
            of.pos = end;
        }
        Ok(src.len())
    }

    fn seek_file(&mut self, id: usize, offset: i64, origin: u8) -> Result<u32, VfsError> {
        let (keys, cur_pos) = {
            let of = self.open_files.get(&id).ok_or(VfsError::InvalidHandle)?;
            (of.path_keys.clone(), of.pos as i64)
        };
        let node = self.get_node(&keys).ok_or(VfsError::NotFound)?;
        let len = match node {
            MemNode::File { data, .. } => data.len() as i64,
            MemNode::Dir { .. } => return Err(VfsError::AccessDenied),
        };
        let new_pos = match origin {
            0 => offset,
            1 => cur_pos + offset,
            2 => len + offset,
            _ => return Err(VfsError::IoError),
        };
        let clamped = new_pos.max(0) as usize;
        if let Some(of) = self.open_files.get_mut(&id) {
            of.pos = clamped;
        }
        Ok(clamped as u32)
    }

    fn file_datetime(&self, id: usize) -> Result<(u16, u16), VfsError> {
        let of = self.open_files.get(&id).ok_or(VfsError::InvalidHandle)?;
        let node = self.get_node(&of.path_keys).ok_or(VfsError::NotFound)?;
        match node {
            MemNode::File { dos_time, dos_date, .. } => Ok((*dos_time, *dos_date)),
            MemNode::Dir { dos_time, dos_date, .. } => Ok((*dos_time, *dos_date)),
        }
    }

    fn set_file_datetime(&mut self, id: usize, time: u16, date: u16) -> Result<(), VfsError> {
        let keys = self.open_files.get(&id).ok_or(VfsError::InvalidHandle)?.path_keys.clone();
        let node = self.get_node_mut(&keys).ok_or(VfsError::NotFound)?;
        match node {
            MemNode::File { dos_time, dos_date, .. } | MemNode::Dir { dos_time, dos_date, .. } => {
                *dos_time = time;
                *dos_date = date;
                Ok(())
            }
        }
    }

    fn flush_file(&mut self, id: usize) -> Result<(), VfsError> {
        if self.open_files.contains_key(&id) { Ok(()) } else { Err(VfsError::InvalidHandle) }
    }

    fn stat(&self, dos_path: &str) -> Result<DirEntry, VfsError> {
        let parts = normalize_dos_path("\\", dos_path);
        let node = self.get_node(&parts).ok_or(VfsError::NotFound)?;
        Ok(Self::node_to_entry(node))
    }

    fn set_attr(&mut self, dos_path: &str, new_attr: u8) -> Result<(), VfsError> {
        let parts = normalize_dos_path("\\", dos_path);
        let node = self.get_node_mut(&parts).ok_or(VfsError::NotFound)?;
        match node {
            MemNode::File { attr, .. } => *attr = new_attr & !ATTR_DIR,
            MemNode::Dir { attr, .. } => *attr = (new_attr & !ATTR_VOLUME) | ATTR_DIR,
        }
        Ok(())
    }

    fn delete_file(&mut self, dos_path: &str) -> Result<(), VfsError> {
        let parts = normalize_dos_path("\\", dos_path);
        if parts.is_empty() { return Err(VfsError::AccessDenied); }
        let parent = self.get_node_mut(&parts[..parts.len() - 1]).ok_or(VfsError::PathNotFound)?;
        let MemNode::Dir { children, .. } = parent else { return Err(VfsError::PathNotFound); };
        let key = parts.last().unwrap().to_ascii_uppercase();
        match children.get(&key) {
            Some(MemNode::File { .. }) => {
                children.remove(&key);
                Ok(())
            }
            Some(MemNode::Dir { .. }) => Err(VfsError::AccessDenied),
            None => Err(VfsError::NotFound),
        }
    }

    fn rename(&mut self, old_path: &str, new_path: &str) -> Result<(), VfsError> {
        let old_parts = normalize_dos_path("\\", old_path);
        let new_parts = normalize_dos_path("\\", new_path);
        if old_parts.is_empty() || new_parts.is_empty() {
            return Err(VfsError::AccessDenied);
        }
        let old_key = old_parts.last().unwrap().to_ascii_uppercase();
        let new_name = new_parts.last().unwrap().clone();
        let new_key = new_name.to_ascii_uppercase();

        let mut node = {
            let parent = self.get_node_mut(&old_parts[..old_parts.len() - 1]).ok_or(VfsError::PathNotFound)?;
            let MemNode::Dir { children, .. } = parent else { return Err(VfsError::PathNotFound); };
            children.remove(&old_key).ok_or(VfsError::NotFound)?
        };
        match &mut node {
            MemNode::File { name, .. } | MemNode::Dir { name, .. } => *name = new_name,
        }
        let dst_parent = self.get_node_mut(&new_parts[..new_parts.len() - 1]).ok_or(VfsError::PathNotFound)?;
        let MemNode::Dir { children, .. } = dst_parent else { return Err(VfsError::PathNotFound); };
        if children.contains_key(&new_key) {
            return Err(VfsError::AlreadyExists);
        }
        children.insert(new_key, node);
        Ok(())
    }

    fn mkdir(&mut self, dos_path: &str) -> Result<(), VfsError> {
        let parts = normalize_dos_path("\\", dos_path);
        if parts.is_empty() { return Err(VfsError::AlreadyExists); }
        let parent = self.get_node_mut(&parts[..parts.len() - 1]).ok_or(VfsError::PathNotFound)?;
        let MemNode::Dir { children, .. } = parent else { return Err(VfsError::PathNotFound); };
        let name = parts.last().unwrap().clone();
        let key = name.to_ascii_uppercase();
        if children.contains_key(&key) {
            return Err(VfsError::AlreadyExists);
        }
        let (dos_time, dos_date) = default_dos_datetime();
        children.insert(key, MemNode::Dir {
            name,
            attr: ATTR_DIR,
            dos_time,
            dos_date,
            children: BTreeMap::new(),
        });
        Ok(())
    }

    fn rmdir(&mut self, dos_path: &str) -> Result<(), VfsError> {
        let parts = normalize_dos_path("\\", dos_path);
        if parts.is_empty() { return Err(VfsError::AccessDenied); }
        let parent = self.get_node_mut(&parts[..parts.len() - 1]).ok_or(VfsError::PathNotFound)?;
        let MemNode::Dir { children, .. } = parent else { return Err(VfsError::PathNotFound); };
        let key = parts.last().unwrap().to_ascii_uppercase();
        match children.get(&key) {
            Some(MemNode::Dir { children: sub, .. }) => {
                if !sub.is_empty() {
                    return Err(VfsError::NotEmpty);
                }
                children.remove(&key);
                Ok(())
            }
            Some(MemNode::File { .. }) => Err(VfsError::PathNotFound),
            None => Err(VfsError::PathNotFound),
        }
    }

    fn list_dir(&self, dos_dir: &str) -> Result<Vec<DirEntry>, VfsError> {
        let parts = normalize_dos_path("\\", dos_dir);
        let node = self.get_node(&parts).ok_or(VfsError::PathNotFound)?;
        let MemNode::Dir { children, .. } = node else {
            return Err(VfsError::PathNotFound);
        };
        let mut out = Vec::with_capacity(children.len());
        for child in children.values() {
            out.push(Self::node_to_entry(child));
        }
        Ok(out)
    }

    fn read_whole_file(&self, dos_path: &str) -> Result<Vec<u8>, VfsError> {
        let parts = normalize_dos_path("\\", dos_path);
        let node = self.get_node(&parts).ok_or(VfsError::NotFound)?;
        match node {
            MemNode::File { data, .. } => Ok(data.clone()),
            MemNode::Dir { .. } => Err(VfsError::AccessDenied),
        }
    }
}

// ============================================================================
// HostVfs: Real host OS filesystem backend (non-wasm32)
// ============================================================================

#[cfg(not(target_arch = "wasm32"))]
pub struct HostVfs {
    root: std::path::PathBuf,
    force_upper: bool,
    force_lower: bool,
    open_files: BTreeMap<usize, std::fs::File>,
    next_id: usize,
}

#[cfg(not(target_arch = "wasm32"))]
impl HostVfs {
    pub fn new(root: impl Into<std::path::PathBuf>) -> Self {
        Self {
            root: root.into(),
            force_upper: false,
            force_lower: false,
            open_files: BTreeMap::new(),
            next_id: 1,
        }
    }

    pub fn set_case_mode(&mut self, force_upper: bool, force_lower: bool) {
        self.force_upper = force_upper;
        self.force_lower = force_lower;
    }

    pub fn root(&self) -> &std::path::Path {
        &self.root
    }

    /// Resolve a DOS path case-insensitively under `self.root`.
    fn resolve(&self, dos_path: &str, for_create: bool) -> std::path::PathBuf {
        let parts = normalize_dos_path("\\", dos_path);
        let mut cur = self.root.clone();
        let len = parts.len();
        for (i, comp) in parts.iter().enumerate() {
            let exact = cur.join(comp);
            if exact.exists() {
                cur = exact;
                continue;
            }
            // Case-insensitive search in current directory
            let mut found = None;
            if let Ok(rd) = std::fs::read_dir(&cur) {
                for entry in rd.flatten() {
                    if let Some(name) = entry.file_name().to_str() {
                        if name.eq_ignore_ascii_case(comp) {
                            found = Some(entry.path());
                            break;
                        }
                    }
                }
            }
            if let Some(p) = found {
                cur = p;
            } else if for_create && i + 1 == len {
                let c = if self.force_upper {
                    comp.to_ascii_uppercase()
                } else if self.force_lower {
                    comp.to_ascii_lowercase()
                } else {
                    comp.clone()
                };
                cur = cur.join(c);
            } else {
                cur = cur.join(comp);
            }
        }
        cur
    }

    fn meta_to_entry(name: String, meta: &std::fs::Metadata) -> DirEntry {
        let mut attr = if meta.is_dir() { ATTR_DIR } else { ATTR_ARCHIVE };
        if meta.permissions().readonly() {
            attr |= ATTR_READ_ONLY;
        }
        let (dos_time, dos_date) = default_dos_datetime();
        DirEntry {
            short_name: to_short_83(&name),
            name,
            attr,
            size: if meta.is_dir() { 0 } else { meta.len().min(u32::MAX as u64) as u32 },
            dos_time,
            dos_date,
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Vfs for HostVfs {
    fn open_file(&mut self, dos_path: &str, mode: OpenMode, create: bool, truncate: bool) -> Result<usize, VfsError> {
        let path = self.resolve(dos_path, create);
        let mut opts = std::fs::OpenOptions::new();
        match mode {
            OpenMode::ReadOnly => { opts.read(true); }
            OpenMode::WriteOnly => { opts.write(true); }
            OpenMode::ReadWrite => { opts.read(true).write(true); }
        }
        if create { opts.create(true); }
        if truncate { opts.truncate(true); }
        let file = opts.open(&path).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => VfsError::NotFound,
            std::io::ErrorKind::PermissionDenied => VfsError::AccessDenied,
            _ => VfsError::IoError,
        })?;
        let id = self.next_id;
        self.next_id += 1;
        self.open_files.insert(id, file);
        Ok(id)
    }

    fn close_file(&mut self, id: usize) {
        self.open_files.remove(&id);
    }

    fn read_file(&mut self, id: usize, buf: &mut [u8]) -> Result<usize, VfsError> {
        use std::io::Read;
        let f = self.open_files.get_mut(&id).ok_or(VfsError::InvalidHandle)?;
        f.read(buf).map_err(|_| VfsError::IoError)
    }

    fn write_file(&mut self, id: usize, data: &[u8]) -> Result<usize, VfsError> {
        use std::io::{Seek, Write};
        let f = self.open_files.get_mut(&id).ok_or(VfsError::InvalidHandle)?;
        if data.is_empty() {
            let pos = f.stream_position().map_err(|_| VfsError::IoError)?;
            f.set_len(pos).map_err(|_| VfsError::IoError)?;
            return Ok(0);
        }
        f.write(data).map_err(|_| VfsError::IoError)
    }

    fn seek_file(&mut self, id: usize, offset: i64, origin: u8) -> Result<u32, VfsError> {
        use std::io::{Seek, SeekFrom};
        let f = self.open_files.get_mut(&id).ok_or(VfsError::InvalidHandle)?;
        let pos = match origin {
            0 => SeekFrom::Start(offset.max(0) as u64),
            1 => SeekFrom::Current(offset),
            2 => SeekFrom::End(offset),
            _ => return Err(VfsError::IoError),
        };
        let new_pos = f.seek(pos).map_err(|_| VfsError::IoError)?;
        Ok(new_pos.min(u32::MAX as u64) as u32)
    }

    fn file_datetime(&self, id: usize) -> Result<(u16, u16), VfsError> {
        if !self.open_files.contains_key(&id) {
            return Err(VfsError::InvalidHandle);
        }
        Ok(default_dos_datetime())
    }

    fn set_file_datetime(&mut self, id: usize, _time: u16, _date: u16) -> Result<(), VfsError> {
        if !self.open_files.contains_key(&id) {
            return Err(VfsError::InvalidHandle);
        }
        Ok(())
    }

    fn flush_file(&mut self, id: usize) -> Result<(), VfsError> {
        use std::io::Write;
        let f = self.open_files.get_mut(&id).ok_or(VfsError::InvalidHandle)?;
        f.flush().map_err(|_| VfsError::IoError)
    }

    fn stat(&self, dos_path: &str) -> Result<DirEntry, VfsError> {
        let path = self.resolve(dos_path, false);
        let meta = std::fs::metadata(&path).map_err(|_| VfsError::NotFound)?;
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        Ok(Self::meta_to_entry(name, &meta))
    }

    fn set_attr(&mut self, dos_path: &str, _attr: u8) -> Result<(), VfsError> {
        let path = self.resolve(dos_path, false);
        if path.exists() { Ok(()) } else { Err(VfsError::NotFound) }
    }

    fn delete_file(&mut self, dos_path: &str) -> Result<(), VfsError> {
        let path = self.resolve(dos_path, false);
        std::fs::remove_file(&path).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => VfsError::NotFound,
            _ => VfsError::AccessDenied,
        })
    }

    fn rename(&mut self, old_path: &str, new_path: &str) -> Result<(), VfsError> {
        let src = self.resolve(old_path, false);
        let dst = self.resolve(new_path, true);
        std::fs::rename(&src, &dst).map_err(|_| VfsError::NotFound)
    }

    fn mkdir(&mut self, dos_path: &str) -> Result<(), VfsError> {
        let path = self.resolve(dos_path, true);
        std::fs::create_dir(&path).map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => VfsError::AlreadyExists,
            _ => VfsError::PathNotFound,
        })
    }

    fn rmdir(&mut self, dos_path: &str) -> Result<(), VfsError> {
        let path = self.resolve(dos_path, false);
        std::fs::remove_dir(&path).map_err(|_| VfsError::AccessDenied)
    }

    fn list_dir(&self, dos_dir: &str) -> Result<Vec<DirEntry>, VfsError> {
        let path = self.resolve(dos_dir, false);
        let rd = std::fs::read_dir(&path).map_err(|_| VfsError::PathNotFound)?;
        let mut out = Vec::new();
        for entry in rd.flatten() {
            if let Ok(meta) = entry.metadata() {
                if let Some(name) = entry.file_name().to_str() {
                    out.push(Self::meta_to_entry(name.to_string(), &meta));
                }
            }
        }
        out.sort_by(|a, b| a.name.to_ascii_uppercase().cmp(&b.name.to_ascii_uppercase()));
        Ok(out)
    }

    fn read_whole_file(&self, dos_path: &str) -> Result<Vec<u8>, VfsError> {
        let path = self.resolve(dos_path, false);
        std::fs::read(&path).map_err(|_| VfsError::NotFound)
    }
}
