//! DOS INTERLNK / INTERSVR drive redirector: 8.3 host tree filesystem, CLI/redirection table
//! (`src/dos/interlnk.ts` parity), and serial/parallel wire protocol state machine
//! (handshake, drive list, sector read/write, and IOCTL framing).

use std::collections::{BTreeMap, BTreeSet};

use super::SECTOR_SIZE;

pub const DOS_ATTR_READONLY: u8 = 0x01;
pub const DOS_ATTR_DIRECTORY: u8 = 0x10;
pub const DOS_ATTR_ARCHIVE: u8 = 0x20;

pub const INTERLNK_SYNC: [u8; 2] = [0x49, 0x4C]; // "IL"
pub const INTERLNK_PROTO_VERSION: u8 = 1;
pub const INTERLNK_MAX_PAYLOAD: usize = 16 * 1024;

// --- 8.3 Short Name Generation & HostTreeFs (src/dos/interlnk.ts parity) ---

fn is_short_char(b: u8) -> bool {
    matches!(
        b,
        b'A'..=b'Z'
            | b'0'..=b'9'
            | b'!'
            | b'#'
            | b'$'
            | b'%'
            | b'&'
            | b'\''
            | b'('
            | b')'
            | b'-'
            | b'@'
            | b'^'
            | b'_'
            | b'`'
            | b'{'
            | b'}'
            | b'~'
    )
}

fn is_short_name(upper: &str) -> bool {
    if upper == "." || upper == ".." {
        return false;
    }
    let (base, ext) = match upper.find('.') {
        Some(dot) => (&upper[..dot], &upper[dot + 1..]),
        None => (upper, ""),
    };
    if base.is_empty() || base.len() > 8 || ext.len() > 3 || ext.contains('.') {
        return false;
    }
    base.bytes().all(is_short_char) && ext.bytes().all(is_short_char)
}

fn short_part(s: &str, max: usize) -> String {
    s.to_ascii_uppercase()
        .bytes()
        .filter(|&b| is_short_char(b))
        .take(max)
        .map(|b| b as char)
        .collect()
}

/// Build deterministic DOS 8.3 short-name aliases (`alias -> original_name`).
/// Non-8.3 host names receive `BASE~N.EXT` aliases numbered in sorted order.
pub fn build_short_names(names: &[String]) -> BTreeMap<String, String> {
    let mut out: BTreeMap<String, String> = BTreeMap::new();
    let mut taken: BTreeSet<String> = BTreeSet::new();
    let mut sorted = names.to_vec();
    sorted.sort();

    for n in &sorted {
        let up = n.to_ascii_uppercase();
        if is_short_name(&up) && !taken.contains(&up) {
            out.insert(up.clone(), n.clone());
            taken.insert(up);
        }
    }
    for n in &sorted {
        let up = n.to_ascii_uppercase();
        if out.get(&up).map(|s| s == n).unwrap_or(false) {
            continue;
        }
        let dot = n.rfind('.');
        let (raw_base, raw_ext) = match dot {
            Some(pos) if pos > 0 => (&n[..pos], &n[pos + 1..]),
            _ => (n.as_str(), ""),
        };
        let base_s = short_part(raw_base, 8);
        let base = if base_s.is_empty() {
            "FILE".to_string()
        } else {
            base_s
        };
        let ext = short_part(raw_ext, 3);
        for i in 1..1_000_000u32 {
            let tail = format!("~{i}");
            let prefix_len = 8usize.saturating_sub(tail.len()).min(base.len());
            let alias = if ext.is_empty() {
                format!("{}{}", &base[..prefix_len], tail)
            } else {
                format!("{}{}.{}", &base[..prefix_len], tail, ext)
            };
            if !taken.contains(&alias) {
                out.insert(alias.clone(), n.clone());
                taken.insert(alias);
                break;
            }
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostDirEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: u64,
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DosFileStat {
    pub name: String,
    pub size: u64,
    pub attributes: u8,
    pub mtime_ms: u64,
}

/// Host filesystem backend trait (`/`-separated paths relative to root; `""` is root).
pub trait HostFsBackend {
    fn list(&self, path: &str) -> Option<Vec<HostDirEntry>>;
    fn read(&self, path: &str) -> Option<Vec<u8>>;
    fn write(&mut self, _path: &str, _data: &[u8]) -> bool {
        false
    }
    fn remove(&mut self, _path: &str) -> bool {
        false
    }
    fn mkdir(&mut self, _path: &str) -> bool {
        false
    }
    fn rmdir(&mut self, _path: &str) -> bool {
        false
    }
    fn rename(&mut self, _from: &str, _to: &str) -> bool {
        false
    }
}

/// In-memory host filesystem backend for tests and WASM environments.
#[derive(Debug, Clone)]
pub struct MemoryHostFs {
    dirs: BTreeSet<String>,
    files: BTreeMap<String, (Vec<u8>, u64, bool)>,
    read_only: bool,
}

impl MemoryHostFs {
    pub fn new(read_only: bool) -> Self {
        let mut dirs = BTreeSet::new();
        dirs.insert(String::new());
        Self {
            dirs,
            files: BTreeMap::new(),
            read_only,
        }
    }

    pub fn insert_file(&mut self, path: &str, data: Vec<u8>, mtime_ms: u64, read_only: bool) {
        let norm = path.trim_matches('/').to_string();
        if let Some(pos) = norm.rfind('/') {
            let mut cur = String::new();
            for part in norm[..pos].split('/') {
                if !cur.is_empty() {
                    cur.push('/');
                }
                cur.push_str(part);
                self.dirs.insert(cur.clone());
            }
        }
        self.files.insert(norm, (data, mtime_ms, read_only));
    }

    fn split_parent(p: &str) -> (&str, &str) {
        match p.rfind('/') {
            Some(i) => (&p[..i], &p[i + 1..]),
            None => ("", p),
        }
    }
}

impl HostFsBackend for MemoryHostFs {
    fn list(&self, path: &str) -> Option<Vec<HostDirEntry>> {
        if !self.dirs.contains(path) {
            return None;
        }
        let mut out = Vec::new();
        let prefix = if path.is_empty() {
            String::new()
        } else {
            format!("{path}/")
        };
        for d in &self.dirs {
            if !d.is_empty() && d.starts_with(&prefix) {
                let rest = &d[prefix.len()..];
                if !rest.contains('/') {
                    out.push(HostDirEntry {
                        name: rest.to_string(),
                        is_dir: true,
                        size: 0,
                        mtime_ms: 0,
                        read_only: false,
                    });
                }
            }
        }
        for (f, (data, mtime_ms, ro)) in &self.files {
            if f.starts_with(&prefix) {
                let rest = &f[prefix.len()..];
                if !rest.contains('/') {
                    out.push(HostDirEntry {
                        name: rest.to_string(),
                        is_dir: false,
                        size: data.len() as u64,
                        mtime_ms: *mtime_ms,
                        read_only: *ro,
                    });
                }
            }
        }
        Some(out)
    }

    fn read(&self, path: &str) -> Option<Vec<u8>> {
        self.files.get(path).map(|(d, _, _)| d.clone())
    }

    fn write(&mut self, path: &str, data: &[u8]) -> bool {
        if self.read_only {
            return false;
        }
        let (parent, _) = Self::split_parent(path);
        if !self.dirs.contains(parent) {
            return false;
        }
        self.files
            .insert(path.to_string(), (data.to_vec(), 0, false));
        true
    }

    fn remove(&mut self, path: &str) -> bool {
        if self.read_only {
            return false;
        }
        self.files.remove(path).is_some()
    }

    fn mkdir(&mut self, path: &str) -> bool {
        if self.read_only || path.is_empty() || self.dirs.contains(path) {
            return false;
        }
        let (parent, _) = Self::split_parent(path);
        if !self.dirs.contains(parent) {
            return false;
        }
        self.dirs.insert(path.to_string());
        true
    }

    fn rmdir(&mut self, path: &str) -> bool {
        if self.read_only || path.is_empty() || !self.dirs.contains(path) {
            return false;
        }
        let prefix = format!("{path}/");
        if self.files.keys().any(|k| k.starts_with(&prefix))
            || self.dirs.iter().any(|d| d.starts_with(&prefix))
        {
            return false;
        }
        self.dirs.remove(path)
    }

    fn rename(&mut self, from: &str, to: &str) -> bool {
        if self.read_only || self.files.contains_key(to) {
            return false;
        }
        let (parent, _) = Self::split_parent(to);
        if !self.dirs.contains(parent) {
            return false;
        }
        let Some(entry) = self.files.remove(from) else {
            return false;
        };
        self.files.insert(to.to_string(), entry);
        true
    }
}

fn split_dos_path(rel_path: &str) -> Vec<String> {
    rel_path
        .replace('\\', "/")
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .map(|s| s.to_ascii_uppercase())
        .collect()
}

#[derive(Debug, Clone)]
struct ResolvedPath {
    host_path: String,
    parent: String,
    entry: Option<HostDirEntry>,
    leaf: String,
}

/// DOS-compatible 8.3 view over a [`HostFsBackend`].
pub struct HostTreeFs<B: HostFsBackend> {
    backend: B,
    read_only: bool,
    dir_cache: BTreeMap<String, BTreeMap<String, HostDirEntry>>,
}

impl<B: HostFsBackend> HostTreeFs<B> {
    pub fn new(backend: B, read_only: bool) -> Self {
        Self {
            backend,
            read_only,
            dir_cache: BTreeMap::new(),
        }
    }

    pub fn backend(&self) -> &B {
        &self.backend
    }

    fn dir(&mut self, host_path: &str) -> Option<BTreeMap<String, HostDirEntry>> {
        if let Some(hit) = self.dir_cache.get(host_path) {
            return Some(hit.clone());
        }
        let list = self.backend.list(host_path)?;
        let by_name: BTreeMap<String, HostDirEntry> =
            list.iter().map(|e| (e.name.clone(), e.clone())).collect();
        let names: Vec<String> = list.iter().map(|e| e.name.clone()).collect();
        let aliases = build_short_names(&names);
        let mut by_short = BTreeMap::new();
        for (alias, name) in aliases {
            if let Some(e) = by_name.get(&name) {
                by_short.insert(alias, e.clone());
            }
        }
        self.dir_cache
            .insert(host_path.to_string(), by_short.clone());
        Some(by_short)
    }

    fn invalidate(&mut self, host_dir: &str) {
        self.dir_cache.remove(host_dir);
    }

    fn resolve(&mut self, rel_path: &str) -> Option<ResolvedPath> {
        let parts = split_dos_path(rel_path);
        let mut host = String::new();
        for (i, part) in parts.iter().enumerate() {
            let d = self.dir(&host)?;
            let last = i + 1 == parts.len();
            match d.get(part) {
                None => {
                    if !last {
                        return None;
                    }
                    let host_path = if host.is_empty() {
                        part.clone()
                    } else {
                        format!("{host}/{part}")
                    };
                    return Some(ResolvedPath {
                        host_path,
                        parent: host,
                        entry: None,
                        leaf: part.clone(),
                    });
                }
                Some(e) => {
                    if !last && !e.is_dir {
                        return None;
                    }
                    let next = if host.is_empty() {
                        e.name.clone()
                    } else {
                        format!("{host}/{}", e.name)
                    };
                    if last {
                        return Some(ResolvedPath {
                            host_path: next,
                            parent: host,
                            entry: Some(e.clone()),
                            leaf: part.clone(),
                        });
                    }
                    host = next;
                }
            }
        }
        Some(ResolvedPath {
            host_path: String::new(),
            parent: String::new(),
            entry: Some(HostDirEntry {
                name: String::new(),
                is_dir: true,
                size: 0,
                mtime_ms: 0,
                read_only: false,
            }),
            leaf: String::new(),
        })
    }

    fn to_stat(&self, alias: &str, e: &HostDirEntry) -> DosFileStat {
        let mut attributes = if e.is_dir {
            DOS_ATTR_DIRECTORY
        } else {
            DOS_ATTR_ARCHIVE
        };
        if e.read_only || self.read_only {
            attributes |= DOS_ATTR_READONLY;
        }
        DosFileStat {
            name: alias.to_string(),
            size: if e.is_dir { 0 } else { e.size },
            attributes,
            mtime_ms: e.mtime_ms,
        }
    }

    pub fn stat(&mut self, rel_path: &str) -> Option<DosFileStat> {
        let r = self.resolve(rel_path)?;
        let e = r.entry?;
        Some(self.to_stat(&r.leaf, &e))
    }

    pub fn read_file(&mut self, rel_path: &str) -> Option<Vec<u8>> {
        let r = self.resolve(rel_path)?;
        let e = r.entry?;
        if e.is_dir {
            return None;
        }
        self.backend.read(&r.host_path)
    }

    pub fn write_file(&mut self, rel_path: &str, data: &[u8]) -> bool {
        if self.read_only {
            return false;
        }
        let Some(r) = self.resolve(rel_path) else {
            return false;
        };
        if r.leaf.is_empty() || r.entry.as_ref().map(|e| e.is_dir).unwrap_or(false) {
            return false;
        }
        let ok = self.backend.write(&r.host_path, data);
        self.invalidate(&r.parent);
        ok
    }

    pub fn delete_file(&mut self, rel_path: &str) -> bool {
        if self.read_only {
            return false;
        }
        let Some(r) = self.resolve(rel_path) else {
            return false;
        };
        let Some(e) = r.entry else {
            return false;
        };
        if e.is_dir {
            return false;
        }
        let ok = self.backend.remove(&r.host_path);
        self.invalidate(&r.parent);
        ok
    }

    pub fn mkdir(&mut self, rel_path: &str) -> bool {
        if self.read_only {
            return false;
        }
        let Some(r) = self.resolve(rel_path) else {
            return false;
        };
        if r.leaf.is_empty() || r.entry.is_some() {
            return false;
        }
        let ok = self.backend.mkdir(&r.host_path);
        self.invalidate(&r.parent);
        ok
    }

    pub fn rmdir(&mut self, rel_path: &str) -> bool {
        if self.read_only {
            return false;
        }
        let Some(r) = self.resolve(rel_path) else {
            return false;
        };
        if r.leaf.is_empty() || !r.entry.as_ref().map(|e| e.is_dir).unwrap_or(false) {
            return false;
        }
        let ok = self.backend.rmdir(&r.host_path);
        self.invalidate(&r.parent);
        self.invalidate(&r.host_path);
        ok
    }

    pub fn rename(&mut self, old_rel: &str, new_rel: &str) -> bool {
        if self.read_only {
            return false;
        }
        let (Some(a), Some(b)) = (self.resolve(old_rel), self.resolve(new_rel)) else {
            return false;
        };
        let Some(a_entry) = a.entry else {
            return false;
        };
        if a.leaf.is_empty() || b.entry.is_some() || b.leaf.is_empty() {
            return false;
        }
        let ok = self.backend.rename(&a.host_path, &b.host_path);
        self.invalidate(&a.parent);
        self.invalidate(&b.parent);
        if a_entry.is_dir {
            self.dir_cache.clear();
        }
        ok
    }

    pub fn list_dir(&mut self, rel_path: &str) -> Option<Vec<DosFileStat>> {
        let r = self.resolve(rel_path)?;
        if !r.entry.as_ref().map(|e| e.is_dir).unwrap_or(false) {
            return None;
        }
        let d = self.dir(&r.host_path)?;
        Some(
            d.iter()
                .map(|(alias, e)| self.to_stat(alias, e))
                .collect(),
        )
    }

    pub fn size_bytes(&self) -> u64 {
        fn walk<B: HostFsBackend>(backend: &B, host: &str, depth: usize) -> u64 {
            if depth > 32 {
                return 0;
            }
            let mut total = 0u64;
            if let Some(entries) = backend.list(host) {
                for e in entries {
                    let p = if host.is_empty() {
                        e.name.clone()
                    } else {
                        format!("{host}/{}", e.name)
                    };
                    if e.is_dir {
                        total = total.saturating_add(walk(backend, &p, depth + 1));
                    } else {
                        total = total.saturating_add(e.size);
                    }
                }
            }
            total
        }
        walk(&self.backend, "", 0)
    }
}

// --- INTERLNK Client Redirection Table & CLI ---

#[derive(Debug, Clone)]
pub struct InterlnkOptions {
    pub drive_count: usize,
    pub first_letter: Option<char>,
    pub port: String,
}

impl Default for InterlnkOptions {
    fn default() -> Self {
        Self {
            drive_count: 3,
            first_letter: None,
            port: "LPT1".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InterlnkDriveInfo {
    pub letter: char,
    pub size_bytes: Option<u64>,
    pub label: String,
    pub read_only: bool,
}

fn parse_drive_letter(arg: &str) -> Option<char> {
    let trimmed = arg.trim();
    let bytes = trimmed.as_bytes();
    if bytes.is_empty() || bytes.len() > 2 {
        return None;
    }
    if bytes.len() == 2 && bytes[1] != b':' {
        return None;
    }
    let ch = (bytes[0] as char).to_ascii_uppercase();
    if ch.is_ascii_uppercase() {
        Some(ch)
    } else {
        None
    }
}

fn format_size_mb(bytes: Option<u64>) -> String {
    match bytes {
        Some(b) => {
            let mb = ((b as f64) / (1024.0 * 1024.0)).round().max(1.0) as u64;
            format!("({mb}Mb)")
        }
        None => String::new(),
    }
}

/// Manages reserved client drive letters and INTERLNK drive redirections.
#[derive(Debug, Clone)]
pub struct InterlnkClient {
    pub letters: Vec<char>,
    pub port: String,
    connected: bool,
    server_drives: Vec<InterlnkDriveInfo>,
    links: BTreeMap<char, char>,
}

impl InterlnkClient {
    pub fn new(existing_drives: &[char], options: InterlnkOptions) -> Self {
        let count = options.drive_count.min(26);
        let occupied: BTreeSet<u8> = existing_drives
            .iter()
            .filter_map(|c| {
                let u = c.to_ascii_uppercase();
                if u.is_ascii_uppercase() {
                    Some(u as u8 - b'A')
                } else {
                    None
                }
            })
            .collect();

        let first = match options.first_letter.map(|c| c.to_ascii_uppercase()) {
            Some(c) if c.is_ascii_uppercase() => (c as u8 - b'A') as usize,
            _ => {
                let mut idx = 2usize; // start at C:
                while idx < 26 && occupied.contains(&(idx as u8)) {
                    idx += 1;
                }
                idx
            }
        };

        let mut letters = Vec::new();
        for i in first..26 {
            if letters.len() >= count {
                break;
            }
            letters.push((b'A' + i as u8) as char);
        }

        Self {
            letters,
            port: options.port,
            connected: false,
            server_drives: Vec::new(),
            links: BTreeMap::new(),
        }
    }

    pub fn connect(&mut self, server_drives: Vec<InterlnkDriveInfo>) {
        self.disconnect();
        self.connected = true;
        self.server_drives = server_drives;
        let n = self.letters.len().min(self.server_drives.len());
        for i in 0..n {
            let c = self.letters[i];
            let s = self.server_drives[i].letter.to_ascii_uppercase();
            self.links.insert(c, s);
        }
    }

    pub fn disconnect(&mut self) {
        self.links.clear();
        self.server_drives.clear();
        self.connected = false;
    }

    pub fn is_connected(&self) -> bool {
        self.connected
    }

    pub fn map(&mut self, client_letter: char, server_letter: char) -> bool {
        let c = client_letter.to_ascii_uppercase();
        let s = server_letter.to_ascii_uppercase();
        if !self.connected || !self.letters.contains(&c) {
            return false;
        }
        if !self
            .server_drives
            .iter()
            .any(|d| d.letter.to_ascii_uppercase() == s)
        {
            return false;
        }
        self.links.insert(c, s);
        true
    }

    pub fn unmap(&mut self, client_letter: char) -> bool {
        let c = client_letter.to_ascii_uppercase();
        self.links.remove(&c).is_some()
    }

    pub fn redirections(&self) -> Vec<(char, char)> {
        self.links.iter().map(|(&c, &s)| (c, s)).collect()
    }

    pub fn status_text(&self) -> String {
        let mut rows = vec![
            format!("Port={}", self.port),
            String::new(),
            "     This Computer            Other Computer".to_string(),
            "        (Client)                 (Server)".to_string(),
            "     -----------------        -----------------".to_string(),
        ];
        for &l in &self.letters {
            let Some(&server_letter) = self.links.get(&l) else {
                rows.push(format!("          {l}:"));
                continue;
            };
            let info = self
                .server_drives
                .iter()
                .find(|d| d.letter.to_ascii_uppercase() == server_letter);
            let size = format_size_mb(info.and_then(|d| d.size_bytes));
            let label = match info {
                Some(d) if !d.label.is_empty() => format!(" {}", d.label),
                _ => String::new(),
            };
            let line = format!("          {l}:          equals      {server_letter}: {size}{label}");
            rows.push(line.trim_end().to_string());
        }
        format!("{}\n", rows.join("\n"))
    }

    /// Execute `INTERLNK [client[:]=[server][:]]` and return `(exit_code, output)`.
    pub fn command(&mut self, args: &str) -> (i32, String) {
        let a = args.trim();
        if a.is_empty() {
            return (0, self.status_text());
        }
        if a == "/?" {
            return (
                0,
                concat!(
                    "Redirects drives on an Interlnk client to drives on an Interlnk server.\n\n",
                    "INTERLNK [client[:]=[server][:]]\n\n",
                    "  client  Specifies the letter of a client drive that is redirected to a drive\n",
                    "          on the Interlnk server.\n",
                    "  server  Specifies the letter of a drive on the Interlnk server that will be\n",
                    "          redirected. If no letter is specified, the client drive is no longer\n",
                    "          redirected.\n\n",
                    "Type INTERLNK with no parameters to display the status of Interlnk.\n"
                )
                .to_string(),
            );
        }
        if !self.connected {
            return (
                1,
                "Connection NOT established. Make sure INTERSVR is running on the server.\n"
                    .to_string(),
            );
        }
        let (client_part, server_part) = match a.find('=') {
            Some(eq) => (&a[..eq], a[eq + 1..].trim()),
            None => (a, ""),
        };
        let Some(client) = parse_drive_letter(client_part) else {
            return (1, "Invalid drive letter.\n".to_string());
        };
        if !self.letters.contains(&client) {
            return (1, "Invalid drive letter.\n".to_string());
        }
        if server_part.is_empty() {
            self.unmap(client);
        } else {
            let Some(server) = parse_drive_letter(server_part) else {
                return (1, "Invalid drive letter.\n".to_string());
            };
            if !self.map(client, server) {
                return (1, "Invalid drive letter.\n".to_string());
            }
        }
        (0, self.status_text())
    }
}

// --- Serial / Parallel Wire Protocol Framing & State Machine ---

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum InterlnkOpcode {
    Handshake = 0x01,
    DriveList = 0x02,
    SectorRead = 0x03,
    SectorWrite = 0x04,
    Ioctl = 0x05,
    Status = 0x06,
    Disconnect = 0x07,
    Ack = 0x80,
    Nak = 0x81,
}

impl InterlnkOpcode {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0x01 => Some(Self::Handshake),
            0x02 => Some(Self::DriveList),
            0x03 => Some(Self::SectorRead),
            0x04 => Some(Self::SectorWrite),
            0x05 => Some(Self::Ioctl),
            0x06 => Some(Self::Status),
            0x07 => Some(Self::Disconnect),
            0x80 => Some(Self::Ack),
            0x81 => Some(Self::Nak),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InterlnkTransportState {
    Disconnected,
    HandshakeSent,
    Connected,
    Error,
}

/// CRC-16/CCITT-FALSE over header bytes `[opcode, seq, len_lo, len_hi]` and payload.
pub fn crc16_ccitt(data: &[u8]) -> u16 {
    let mut crc: u16 = 0xFFFF;
    for &b in data {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InterlnkFrame {
    pub opcode: InterlnkOpcode,
    pub seq: u8,
    pub payload: Vec<u8>,
}

impl InterlnkFrame {
    pub fn new(opcode: InterlnkOpcode, seq: u8, payload: Vec<u8>) -> Self {
        Self {
            opcode,
            seq,
            payload,
        }
    }

    /// Encode frame as `[0x49, 0x4C, opcode, seq, len_lo, len_hi, payload..., crc_lo, crc_hi]`.
    pub fn encode(&self) -> Vec<u8> {
        let len = self.payload.len().min(u16::MAX as usize) as u16;
        let mut out = Vec::with_capacity(8 + len as usize);
        out.extend_from_slice(&INTERLNK_SYNC);
        out.push(self.opcode as u8);
        out.push(self.seq);
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&self.payload[..len as usize]);
        let crc = crc16_ccitt(&out[2..]);
        out.extend_from_slice(&crc.to_le_bytes());
        out
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < 8 || bytes[0..2] != INTERLNK_SYNC {
            return None;
        }
        let opcode = InterlnkOpcode::from_u8(bytes[2])?;
        let seq = bytes[3];
        let len = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
        if len > INTERLNK_MAX_PAYLOAD || bytes.len() != 8 + len {
            return None;
        }
        let expected_crc = u16::from_le_bytes([bytes[6 + len], bytes[7 + len]]);
        let actual_crc = crc16_ccitt(&bytes[2..6 + len]);
        if expected_crc != actual_crc {
            return None;
        }
        Some(Self {
            opcode,
            seq,
            payload: bytes[6..6 + len].to_vec(),
        })
    }
}

/// Incremental byte-stream frame decoder for serial/parallel links.
#[derive(Debug, Default)]
pub struct InterlnkFrameDecoder {
    buf: Vec<u8>,
}

impl InterlnkFrameDecoder {
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    pub fn clear(&mut self) {
        self.buf.clear();
    }

    pub fn feed(&mut self, bytes: &[u8]) -> Vec<InterlnkFrame> {
        self.buf.extend_from_slice(bytes);
        let mut frames = Vec::new();
        loop {
            let Some(sync_pos) = self.buf.windows(2).position(|w| w == INTERLNK_SYNC) else {
                if self.buf.len() > 1 {
                    let last = *self.buf.last().unwrap();
                    self.buf.clear();
                    if last == INTERLNK_SYNC[0] {
                        self.buf.push(last);
                    }
                }
                break;
            };
            if sync_pos > 0 {
                self.buf.drain(..sync_pos);
            }
            if self.buf.len() < 6 {
                break;
            }
            let len = u16::from_le_bytes([self.buf[4], self.buf[5]]) as usize;
            if len > INTERLNK_MAX_PAYLOAD {
                self.buf.drain(..2);
                continue;
            }
            let total = 8 + len;
            if self.buf.len() < total {
                break;
            }
            if let Some(frame) = InterlnkFrame::decode(&self.buf[..total]) {
                frames.push(frame);
                self.buf.drain(..total);
            } else {
                self.buf.drain(..2);
            }
        }
        frames
    }
}

/// A block-addressed drive exposed by [`InterlnkWireServer`].
#[derive(Debug, Clone)]
pub struct InterlnkWireDrive {
    pub letter: char,
    pub label: String,
    pub read_only: bool,
    pub sectors: Vec<u8>,
}

impl InterlnkWireDrive {
    pub fn new(letter: char, label: &str, sector_count: usize, read_only: bool) -> Self {
        Self {
            letter: letter.to_ascii_uppercase(),
            label: label.to_string(),
            read_only,
            sectors: vec![0u8; sector_count * SECTOR_SIZE],
        }
    }

    pub fn total_sectors(&self) -> u32 {
        (self.sectors.len() / SECTOR_SIZE) as u32
    }
}

/// IOCTL subfunctions supported by the wire protocol.
pub const INTERLNK_IOCTL_MEDIA_CHECK: u8 = 0x01;
pub const INTERLNK_IOCTL_GET_BPB: u8 = 0x02;
pub const INTERLNK_IOCTL_IS_REMOVABLE: u8 = 0x08;

/// Server-side serial/parallel INTERLNK protocol state machine (INTERSVR).
#[derive(Debug)]
pub struct InterlnkWireServer {
    state: InterlnkTransportState,
    drives: Vec<InterlnkWireDrive>,
    decoder: InterlnkFrameDecoder,
}

impl InterlnkWireServer {
    pub fn new(drives: Vec<InterlnkWireDrive>) -> Self {
        Self {
            state: InterlnkTransportState::Disconnected,
            drives,
            decoder: InterlnkFrameDecoder::new(),
        }
    }

    pub fn state(&self) -> InterlnkTransportState {
        self.state
    }

    pub fn drives(&self) -> &[InterlnkWireDrive] {
        &self.drives
    }

    /// Feed incoming serial/parallel bytes and return encoded response bytes.
    pub fn receive_bytes(&mut self, bytes: &[u8]) -> Vec<u8> {
        let frames = self.decoder.feed(bytes);
        let mut out = Vec::new();
        for frame in frames {
            let reply = self.handle_frame(frame);
            out.extend_from_slice(&reply.encode());
        }
        out
    }

    pub fn handle_frame(&mut self, frame: InterlnkFrame) -> InterlnkFrame {
        let seq = frame.seq;
        match frame.opcode {
            InterlnkOpcode::Handshake => {
                if frame.payload.first().copied() != Some(INTERLNK_PROTO_VERSION) {
                    self.state = InterlnkTransportState::Error;
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x01]);
                }
                self.state = InterlnkTransportState::Connected;
                InterlnkFrame::new(
                    InterlnkOpcode::Ack,
                    seq,
                    vec![INTERLNK_PROTO_VERSION, self.drives.len() as u8],
                )
            }
            InterlnkOpcode::Disconnect => {
                self.state = InterlnkTransportState::Disconnected;
                InterlnkFrame::new(InterlnkOpcode::Ack, seq, Vec::new())
            }
            InterlnkOpcode::Status => {
                let connected = u8::from(self.state == InterlnkTransportState::Connected);
                InterlnkFrame::new(
                    InterlnkOpcode::Ack,
                    seq,
                    vec![connected, self.drives.len() as u8],
                )
            }
            InterlnkOpcode::DriveList => {
                if self.state != InterlnkTransportState::Connected {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x02]);
                }
                let mut payload = vec![self.drives.len() as u8];
                for d in &self.drives {
                    payload.push(d.letter as u8);
                    payload.push(u8::from(d.read_only));
                    payload.extend_from_slice(&d.total_sectors().to_le_bytes());
                    let label_bytes = d.label.as_bytes();
                    let label_len = label_bytes.len().min(11) as u8;
                    payload.push(label_len);
                    payload.extend_from_slice(&label_bytes[..label_len as usize]);
                }
                InterlnkFrame::new(InterlnkOpcode::Ack, seq, payload)
            }
            InterlnkOpcode::SectorRead => {
                if self.state != InterlnkTransportState::Connected || frame.payload.len() < 7 {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x03]);
                }
                let unit = frame.payload[0] as usize;
                let lba = u32::from_le_bytes([
                    frame.payload[1],
                    frame.payload[2],
                    frame.payload[3],
                    frame.payload[4],
                ]) as usize;
                let count = u16::from_le_bytes([frame.payload[5], frame.payload[6]]) as usize;
                let Some(drive) = self.drives.get(unit) else {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x04]);
                };
                let byte_off = lba.saturating_mul(SECTOR_SIZE);
                let byte_len = count.saturating_mul(SECTOR_SIZE);
                if byte_len > INTERLNK_MAX_PAYLOAD
                    || byte_off.saturating_add(byte_len) > drive.sectors.len()
                {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x05]);
                }
                InterlnkFrame::new(
                    InterlnkOpcode::Ack,
                    seq,
                    drive.sectors[byte_off..byte_off + byte_len].to_vec(),
                )
            }
            InterlnkOpcode::SectorWrite => {
                if self.state != InterlnkTransportState::Connected || frame.payload.len() < 7 {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x03]);
                }
                let unit = frame.payload[0] as usize;
                let lba = u32::from_le_bytes([
                    frame.payload[1],
                    frame.payload[2],
                    frame.payload[3],
                    frame.payload[4],
                ]) as usize;
                let count = u16::from_le_bytes([frame.payload[5], frame.payload[6]]) as usize;
                let data = &frame.payload[7..];
                let byte_len = count.saturating_mul(SECTOR_SIZE);
                if data.len() != byte_len {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x06]);
                }
                let Some(drive) = self.drives.get_mut(unit) else {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x04]);
                };
                if drive.read_only {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x07]);
                }
                let byte_off = lba.saturating_mul(SECTOR_SIZE);
                if byte_off.saturating_add(byte_len) > drive.sectors.len() {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x05]);
                }
                drive.sectors[byte_off..byte_off + byte_len].copy_from_slice(data);
                InterlnkFrame::new(InterlnkOpcode::Ack, seq, vec![0x00])
            }
            InterlnkOpcode::Ioctl => {
                if self.state != InterlnkTransportState::Connected || frame.payload.len() < 2 {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x03]);
                }
                let unit = frame.payload[0] as usize;
                let func = frame.payload[1];
                let Some(drive) = self.drives.get(unit) else {
                    return InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x04]);
                };
                match func {
                    INTERLNK_IOCTL_MEDIA_CHECK => {
                        // 1 = media not changed
                        InterlnkFrame::new(InterlnkOpcode::Ack, seq, vec![0x01])
                    }
                    INTERLNK_IOCTL_GET_BPB => {
                        // Minimal BPB info: bytes/sector (u16), total_sectors (u32), media_desc (u8)
                        let mut p = Vec::with_capacity(7);
                        p.extend_from_slice(&(SECTOR_SIZE as u16).to_le_bytes());
                        p.extend_from_slice(&drive.total_sectors().to_le_bytes());
                        p.push(0xF8);
                        InterlnkFrame::new(InterlnkOpcode::Ack, seq, p)
                    }
                    INTERLNK_IOCTL_IS_REMOVABLE => {
                        // 1 = non-removable fixed drive
                        InterlnkFrame::new(InterlnkOpcode::Ack, seq, vec![0x01])
                    }
                    _ => InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0x08]),
                }
            }
            InterlnkOpcode::Ack | InterlnkOpcode::Nak => {
                InterlnkFrame::new(InterlnkOpcode::Nak, seq, vec![0xFF])
            }
        }
    }
}

/// Client-side serial/parallel INTERLNK protocol state machine.
#[derive(Debug)]
pub struct InterlnkWireClient {
    state: InterlnkTransportState,
    next_seq: u8,
    decoder: InterlnkFrameDecoder,
    remote_drives: Vec<InterlnkDriveInfo>,
}

impl Default for InterlnkWireClient {
    fn default() -> Self {
        Self::new()
    }
}

impl InterlnkWireClient {
    pub fn new() -> Self {
        Self {
            state: InterlnkTransportState::Disconnected,
            next_seq: 1,
            decoder: InterlnkFrameDecoder::new(),
            remote_drives: Vec::new(),
        }
    }

    pub fn state(&self) -> InterlnkTransportState {
        self.state
    }

    pub fn remote_drives(&self) -> &[InterlnkDriveInfo] {
        &self.remote_drives
    }

    fn alloc_seq(&mut self) -> u8 {
        let s = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1);
        s
    }

    pub fn build_handshake(&mut self) -> Vec<u8> {
        let seq = self.alloc_seq();
        self.state = InterlnkTransportState::HandshakeSent;
        InterlnkFrame::new(InterlnkOpcode::Handshake, seq, vec![INTERLNK_PROTO_VERSION]).encode()
    }

    pub fn build_drive_list(&mut self) -> Vec<u8> {
        let seq = self.alloc_seq();
        InterlnkFrame::new(InterlnkOpcode::DriveList, seq, Vec::new()).encode()
    }

    pub fn build_sector_read(&mut self, unit: u8, lba: u32, count: u16) -> Vec<u8> {
        let seq = self.alloc_seq();
        let mut p = Vec::with_capacity(7);
        p.push(unit);
        p.extend_from_slice(&lba.to_le_bytes());
        p.extend_from_slice(&count.to_le_bytes());
        InterlnkFrame::new(InterlnkOpcode::SectorRead, seq, p).encode()
    }

    pub fn build_sector_write(&mut self, unit: u8, lba: u32, count: u16, data: &[u8]) -> Vec<u8> {
        let seq = self.alloc_seq();
        let mut p = Vec::with_capacity(7 + data.len());
        p.push(unit);
        p.extend_from_slice(&lba.to_le_bytes());
        p.extend_from_slice(&count.to_le_bytes());
        p.extend_from_slice(data);
        InterlnkFrame::new(InterlnkOpcode::SectorWrite, seq, p).encode()
    }

    pub fn build_ioctl(&mut self, unit: u8, func: u8) -> Vec<u8> {
        let seq = self.alloc_seq();
        InterlnkFrame::new(InterlnkOpcode::Ioctl, seq, vec![unit, func]).encode()
    }

    pub fn build_disconnect(&mut self) -> Vec<u8> {
        let seq = self.alloc_seq();
        self.state = InterlnkTransportState::Disconnected;
        InterlnkFrame::new(InterlnkOpcode::Disconnect, seq, Vec::new()).encode()
    }

    /// Decode response bytes from the server and update handshake state.
    pub fn receive_bytes(&mut self, bytes: &[u8]) -> Vec<InterlnkFrame> {
        let frames = self.decoder.feed(bytes);
        for frame in &frames {
            if self.state == InterlnkTransportState::HandshakeSent {
                if frame.opcode == InterlnkOpcode::Ack
                    && frame.payload.first().copied() == Some(INTERLNK_PROTO_VERSION)
                {
                    self.state = InterlnkTransportState::Connected;
                } else {
                    self.state = InterlnkTransportState::Error;
                }
            }
        }
        frames
    }

    /// Parse a `DriveList` ACK payload into [`InterlnkDriveInfo`] entries.
    pub fn parse_drive_list(&mut self, payload: &[u8]) -> Option<Vec<InterlnkDriveInfo>> {
        if payload.is_empty() {
            return None;
        }
        let count = payload[0] as usize;
        let mut pos = 1usize;
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            if pos + 7 > payload.len() {
                return None;
            }
            let letter = payload[pos] as char;
            let read_only = payload[pos + 1] != 0;
            let sectors = u32::from_le_bytes([
                payload[pos + 2],
                payload[pos + 3],
                payload[pos + 4],
                payload[pos + 5],
            ]);
            let label_len = payload[pos + 6] as usize;
            pos += 7;
            if pos + label_len > payload.len() {
                return None;
            }
            let label = String::from_utf8_lossy(&payload[pos..pos + label_len]).to_string();
            pos += label_len;
            out.push(InterlnkDriveInfo {
                letter,
                size_bytes: Some(sectors as u64 * SECTOR_SIZE as u64),
                label,
                read_only,
            });
        }
        self.remote_drives = out.clone();
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_names_and_host_tree_fs() {
        let names = vec![
            "README.TXT".to_string(),
            "long filename one.txt".to_string(),
            "long filename two.txt".to_string(),
        ];
        let map = build_short_names(&names);
        assert_eq!(map.get("README.TXT").map(String::as_str), Some("README.TXT"));
        assert_eq!(
            map.get("LONGFI~1.TXT").map(String::as_str),
            Some("long filename one.txt")
        );
        assert_eq!(
            map.get("LONGFI~2.TXT").map(String::as_str),
            Some("long filename two.txt")
        );

        let mut mem = MemoryHostFs::new(false);
        mem.insert_file("docs/long filename one.txt", b"hello dos".to_vec(), 1000, false);
        let mut fs = HostTreeFs::new(mem, false);
        assert_eq!(
            fs.read_file("DOCS\\LONGFI~1.TXT"),
            Some(b"hello dos".to_vec())
        );
        assert!(fs.write_file("DOCS\\NEW.TXT", b"1234"));
        assert_eq!(fs.read_file("DOCS\\NEW.TXT"), Some(b"1234".to_vec()));
        assert!(fs.rename("DOCS\\NEW.TXT", "DOCS\\RENAMED.TXT"));
        assert!(fs.delete_file("DOCS\\RENAMED.TXT"));
        assert_eq!(fs.size_bytes(), 9);
    }

    #[test]
    fn interlnk_client_redirections_and_cli() {
        let mut cli = InterlnkClient::new(&['A', 'B', 'C'], InterlnkOptions::default());
        assert_eq!(cli.letters, vec!['D', 'E', 'F']);

        let (code, msg) = cli.command("D=C");
        assert_eq!(code, 1);
        assert!(msg.contains("NOT established"));

        cli.connect(vec![
            InterlnkDriveInfo {
                letter: 'C',
                size_bytes: Some(2 * 1024 * 1024),
                label: "HOST".to_string(),
                read_only: false,
            },
            InterlnkDriveInfo {
                letter: 'D',
                size_bytes: Some(4 * 1024 * 1024),
                label: "DATA".to_string(),
                read_only: true,
            },
        ]);
        assert_eq!(cli.redirections(), vec![('D', 'C'), ('E', 'D')]);

        let (code, out) = cli.command("F=C");
        assert_eq!(code, 0);
        assert!(out.contains("F:"));
        assert_eq!(cli.redirections(), vec![('D', 'C'), ('E', 'D'), ('F', 'C')]);

        let (code, _) = cli.command("F=");
        assert_eq!(code, 0);
        assert_eq!(cli.redirections(), vec![('D', 'C'), ('E', 'D')]);
    }

    #[test]
    fn wire_protocol_handshake_drive_list_sector_rw_and_ioctl() {
        let drive = InterlnkWireDrive::new('C', "VIBE", 8, false);
        let mut server = InterlnkWireServer::new(vec![drive]);
        let mut client = InterlnkWireClient::new();

        // Handshake
        let hs = client.build_handshake();
        let reply = server.receive_bytes(&hs);
        let frames = client.receive_bytes(&reply);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].opcode, InterlnkOpcode::Ack);
        assert_eq!(client.state(), InterlnkTransportState::Connected);
        assert_eq!(server.state(), InterlnkTransportState::Connected);

        // Drive list
        let dl_req = client.build_drive_list();
        let dl_rep = server.receive_bytes(&dl_req);
        let dl_frames = client.receive_bytes(&dl_rep);
        let drives = client.parse_drive_list(&dl_frames[0].payload).unwrap();
        assert_eq!(drives.len(), 1);
        assert_eq!(drives[0].letter, 'C');
        assert_eq!(drives[0].label, "VIBE");
        assert_eq!(drives[0].size_bytes, Some(8 * 512));

        // Sector write + read
        let mut sec = vec![0x5Au8; SECTOR_SIZE];
        sec[0] = 0x12;
        sec[511] = 0x34;
        let wr_req = client.build_sector_write(0, 3, 1, &sec);
        let wr_rep = server.receive_bytes(&wr_req);
        let wr_frames = client.receive_bytes(&wr_rep);
        assert_eq!(wr_frames[0].opcode, InterlnkOpcode::Ack);

        let rd_req = client.build_sector_read(0, 3, 1);
        let rd_rep = server.receive_bytes(&rd_req);
        let rd_frames = client.receive_bytes(&rd_rep);
        assert_eq!(rd_frames[0].opcode, InterlnkOpcode::Ack);
        assert_eq!(rd_frames[0].payload, sec);

        // IOCTL BPB
        let ioctl_req = client.build_ioctl(0, INTERLNK_IOCTL_GET_BPB);
        let ioctl_rep = server.receive_bytes(&ioctl_req);
        let ioctl_frames = client.receive_bytes(&ioctl_rep);
        assert_eq!(ioctl_frames[0].opcode, InterlnkOpcode::Ack);
        assert_eq!(
            u16::from_le_bytes([ioctl_frames[0].payload[0], ioctl_frames[0].payload[1]]),
            512
        );
        assert_eq!(
            u32::from_le_bytes([
                ioctl_frames[0].payload[2],
                ioctl_frames[0].payload[3],
                ioctl_frames[0].payload[4],
                ioctl_frames[0].payload[5],
            ]),
            8
        );
    }
}
