//! Virtual Host VFS (`VirtualFs`) with POSIX/Win32 path normalization, mount table,
//! in-memory directory tree, permissions, timestamps, and symlink resolution with loop detection.

use std::collections::BTreeMap;

use crate::fs::{
    DirEntry, FileKind, Filesystem, FsError, FsResult, Metadata, S_IFDIR, S_IFLNK, S_IFMT, S_IFREG,
};

/// Maximum symbolic link hops before returning [`FsError::TooManySymlinks`].
pub const MAX_SYMLINK_HOPS: usize = 40;

/// Normalizes a POSIX or Win32 path into a canonical absolute POSIX path.
///
/// Rules:
/// - Converts `\` to `/`.
/// - Maps Win32 drive prefixes (`C:\foo` or `C:/foo` or `C:`) to `/c/foo` (or `/c`).
/// - Collapses repeated `/` separators and resolves `.` and `..` segments.
/// - Strips trailing `/` except for the root path `"/"`.
pub fn normalize_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "/".to_string();
    }
    let replaced = trimmed.replace('\\', "/");
    let bytes = replaced.as_bytes();
    let work = if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = replaced[2..].trim_start_matches('/');
        if rest.is_empty() {
            format!("/{}", drive)
        } else {
            format!("/{}/{}", drive, rest)
        }
    } else {
        replaced
    };

    let mut stack: Vec<&str> = Vec::new();
    for seg in work.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    if stack.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", stack.join("/"))
    }
}

fn parent_and_name(norm: &str) -> FsResult<(String, String)> {
    if norm == "/" {
        return Err(FsError::InvalidPath("/".to_string()));
    }
    match norm.rsplit_once('/') {
        Some(("", name)) => Ok(("/".to_string(), name.to_string())),
        Some((parent, name)) => Ok((parent.to_string(), name.to_string())),
        None => Err(FsError::InvalidPath(norm.to_string())),
    }
}

fn join_norm(parent: &str, name: &str) -> String {
    if parent == "/" {
        format!("/{}", name)
    } else {
        format!("{}/{}", parent, name)
    }
}

#[derive(Debug, Clone)]
enum NodeData {
    File(Vec<u8>),
    Directory(BTreeMap<String, u64>),
    Symlink(String),
}

#[derive(Debug, Clone)]
struct VfsNode {
    ino: u64,
    mode: u32,
    uid: u32,
    gid: u32,
    atime_ms: u64,
    mtime_ms: u64,
    ctime_ms: u64,
    data: NodeData,
}

impl VfsNode {
    fn kind(&self) -> FileKind {
        match self.data {
            NodeData::File(_) => FileKind::File,
            NodeData::Directory(_) => FileKind::Directory,
            NodeData::Symlink(_) => FileKind::Symlink,
        }
    }

    fn size(&self) -> u64 {
        match &self.data {
            NodeData::File(b) => b.len() as u64,
            NodeData::Directory(_) => 0,
            NodeData::Symlink(t) => t.len() as u64,
        }
    }

    fn metadata(&self) -> Metadata {
        let kind = self.kind();
        Metadata {
            kind,
            size: self.size(),
            mode: self.mode,
            uid: self.uid,
            gid: self.gid,
            nlink: match &self.data {
                NodeData::Directory(children) => 2 + children.len() as u32,
                _ => 1,
            },
            ino: self.ino,
            atime_ms: self.atime_ms,
            mtime_ms: self.mtime_ms,
            ctime_ms: self.ctime_ms,
            readonly: (self.mode & 0o222) == 0,
            hidden: false,
            system: false,
            archive: false,
        }
    }
}

struct MountEntry {
    prefix: String,
    fs: Box<dyn Filesystem>,
}

/// Virtual Host VFS combining an in-memory tree with a longest-prefix mount table.
pub struct VirtualFs {
    nodes: BTreeMap<u64, VfsNode>,
    next_ino: u64,
    clock_ms: u64,
    mounts: Vec<MountEntry>,
}

impl Default for VirtualFs {
    fn default() -> Self {
        Self::new()
    }
}

impl VirtualFs {
    /// Creates a new `VirtualFs` initialized with an empty root directory `"/"`.
    pub fn new() -> Self {
        let mut nodes = BTreeMap::new();
        nodes.insert(
            1,
            VfsNode {
                ino: 1,
                mode: S_IFDIR | 0o755,
                uid: 0,
                gid: 0,
                atime_ms: 0,
                mtime_ms: 0,
                ctime_ms: 0,
                data: NodeData::Directory(BTreeMap::new()),
            },
        );
        Self {
            nodes,
            next_ino: 2,
            clock_ms: 1_700_000_000_000,
            mounts: Vec::new(),
        }
    }

    /// Sets the virtual clock timestamp (milliseconds since UNIX epoch) used for new mutations.
    pub fn set_clock_ms(&mut self, ms: u64) {
        self.clock_ms = ms;
    }

    fn tick_ms(&mut self) -> u64 {
        let t = self.clock_ms;
        self.clock_ms = self.clock_ms.saturating_add(1);
        t
    }

    /// Mounts a [`Filesystem`] backend at `mount_point`.
    pub fn mount(&mut self, mount_point: &str, fs: Box<dyn Filesystem>) -> FsResult<()> {
        let prefix = normalize_path(mount_point);
        if self.mounts.iter().any(|m| m.prefix == prefix) {
            return Err(FsError::AlreadyExists(prefix));
        }
        if prefix != "/" {
            let _ = self.mkdir_all(&prefix);
        }
        self.mounts.push(MountEntry { prefix, fs });
        // Keep sorted by descending prefix length for longest-prefix resolution.
        self.mounts
            .sort_by(|a, b| b.prefix.len().cmp(&a.prefix.len()));
        Ok(())
    }

    /// Unmounts the filesystem at `mount_point`.
    pub fn unmount(&mut self, mount_point: &str) -> FsResult<()> {
        let prefix = normalize_path(mount_point);
        let pos = self
            .mounts
            .iter()
            .position(|m| m.prefix == prefix)
            .ok_or_else(|| FsError::NotFound(prefix))?;
        self.mounts.remove(pos);
        Ok(())
    }

    /// Lists all active mount points.
    pub fn mounts(&self) -> Vec<String> {
        self.mounts.iter().map(|m| m.prefix.clone()).collect()
    }

    fn find_mount(&self, norm: &str) -> Option<(usize, String)> {
        for (idx, m) in self.mounts.iter().enumerate() {
            if m.prefix == "/" {
                return Some((idx, norm.to_string()));
            }
            if norm == m.prefix {
                return Some((idx, "/".to_string()));
            }
            if norm.starts_with(&m.prefix) && norm.as_bytes().get(m.prefix.len()) == Some(&b'/') {
                return Some((idx, norm[m.prefix.len()..].to_string()));
            }
        }
        None
    }

    /// Resolves symlinks in the in-memory tree. If `follow_last` is false, the final component
    /// is not dereferenced if it is a symlink.
    fn resolve_mem_path(&self, raw: &str, follow_last: bool) -> FsResult<(String, Option<u64>)> {
        let mut current = normalize_path(raw);
        let mut hops = 0usize;

        'restart: loop {
            if current == "/" {
                return Ok(("/".to_string(), Some(1)));
            }
            let segments: Vec<&str> = current.split('/').filter(|s| !s.is_empty()).collect();
            let mut ino = 1u64;
            let mut built = String::new();

            for (idx, &seg) in segments.iter().enumerate() {
                let is_last = idx + 1 == segments.len();
                let node = self
                    .nodes
                    .get(&ino)
                    .ok_or_else(|| FsError::NotFound(current.clone()))?;
                let NodeData::Directory(children) = &node.data else {
                    return Err(FsError::NotDirectory(built));
                };
                let Some(&child_ino) = children.get(seg) else {
                    if is_last {
                        let full = join_norm(if built.is_empty() { "/" } else { &built }, seg);
                        return Ok((full, None));
                    }
                    return Err(FsError::NotFound(current));
                };

                let child = self
                    .nodes
                    .get(&child_ino)
                    .ok_or_else(|| FsError::NotFound(current.clone()))?;

                if let NodeData::Symlink(target) = &child.data {
                    if !is_last || follow_last {
                        hops += 1;
                        if hops > MAX_SYMLINK_HOPS {
                            return Err(FsError::TooManySymlinks(raw.to_string()));
                        }
                        let base_dir = if built.is_empty() { "/" } else { &built };
                        let resolved_target = if target.starts_with('/') || target.starts_with('\\') {
                            target.clone()
                        } else {
                            format!("{}/{}", base_dir, target)
                        };
                        let rest = if is_last {
                            String::new()
                        } else {
                            format!("/{}", segments[idx + 1..].join("/"))
                        };
                        current = normalize_path(&format!("{}{}", resolved_target, rest));
                        continue 'restart;
                    }
                }

                built.push('/');
                built.push_str(seg);
                ino = child_ino;
            }
            return Ok((if built.is_empty() { "/".to_string() } else { built }, Some(ino)));
        }
    }

    /// Creates `path` and any missing parent directories.
    pub fn mkdir_all(&mut self, path: &str) -> FsResult<()> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            if rel == "/" {
                return Ok(());
            }
            let mut cur = String::new();
            for seg in rel.split('/').filter(|s| !s.is_empty()) {
                cur.push('/');
                cur.push_str(seg);
                match self.mounts[idx].fs.stat(&cur) {
                    Ok(m) if m.is_dir() => {}
                    Ok(_) => return Err(FsError::NotDirectory(cur)),
                    Err(FsError::NotFound(_)) => self.mounts[idx].fs.mkdir(&cur)?,
                    Err(e) => return Err(e),
                }
            }
            return Ok(());
        }

        let segments: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
        let mut cur_ino = 1u64;
        for seg in segments {
            let next_ino = match &self.nodes.get(&cur_ino).unwrap().data {
                NodeData::Directory(children) => children.get(seg).copied(),
                _ => return Err(FsError::NotDirectory(norm)),
            };
            if let Some(existing) = next_ino {
                if !matches!(self.nodes.get(&existing).unwrap().data, NodeData::Directory(_)) {
                    return Err(FsError::NotDirectory(norm));
                }
                cur_ino = existing;
            } else {
                let ts = self.tick_ms();
                let new_ino = self.next_ino;
                self.next_ino += 1;
                self.nodes.insert(
                    new_ino,
                    VfsNode {
                        ino: new_ino,
                        mode: S_IFDIR | 0o755,
                        uid: 0,
                        gid: 0,
                        atime_ms: ts,
                        mtime_ms: ts,
                        ctime_ms: ts,
                        data: NodeData::Directory(BTreeMap::new()),
                    },
                );
                if let Some(parent) = self.nodes.get_mut(&cur_ino) {
                    if let NodeData::Directory(children) = &mut parent.data {
                        children.insert(seg.to_string(), new_ino);
                    }
                    parent.mtime_ms = ts;
                    parent.ctime_ms = ts;
                }
                cur_ino = new_ino;
            }
        }
        Ok(())
    }

    /// Creates a symbolic link at `link_path` pointing to `target`.
    pub fn symlink(&mut self, target: &str, link_path: &str) -> FsResult<()> {
        let norm = normalize_path(link_path);
        if self.find_mount(&norm).is_some() {
            return Err(FsError::Unsupported("symlinks inside mounted backends".into()));
        }
        let (parent_path, name) = parent_and_name(&norm)?;
        let (_, parent_ino) = self.resolve_mem_path(&parent_path, true)?;
        let parent_ino = parent_ino.ok_or_else(|| FsError::NotFound(parent_path.clone()))?;
        let exists = match &self.nodes.get(&parent_ino).unwrap().data {
            NodeData::Directory(c) => c.contains_key(&name),
            _ => return Err(FsError::NotDirectory(parent_path)),
        };
        if exists {
            return Err(FsError::AlreadyExists(norm));
        }
        let ts = self.tick_ms();
        let new_ino = self.next_ino;
        self.next_ino += 1;
        self.nodes.insert(
            new_ino,
            VfsNode {
                ino: new_ino,
                mode: S_IFLNK | 0o777,
                uid: 0,
                gid: 0,
                atime_ms: ts,
                mtime_ms: ts,
                ctime_ms: ts,
                data: NodeData::Symlink(target.to_string()),
            },
        );
        if let Some(parent) = self.nodes.get_mut(&parent_ino) {
            if let NodeData::Directory(c) = &mut parent.data {
                c.insert(name, new_ino);
            }
            parent.mtime_ms = ts;
            parent.ctime_ms = ts;
        }
        Ok(())
    }

    /// Returns the canonical path with all symlinks resolved.
    pub fn realpath(&self, path: &str) -> FsResult<String> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            self.mounts[idx].fs.stat(&rel)?;
            return Ok(norm);
        }
        let (resolved, ino) = self.resolve_mem_path(&norm, true)?;
        if ino.is_none() {
            return Err(FsError::NotFound(path.to_string()));
        }
        Ok(resolved)
    }

    /// Changes POSIX permission bits of `path` (preserving file type bits).
    pub fn chmod(&mut self, path: &str, perms: u32) -> FsResult<()> {
        let norm = normalize_path(path);
        if self.find_mount(&norm).is_some() {
            return Err(FsError::Unsupported("chmod on mounted backend".into()));
        }
        let (_, ino) = self.resolve_mem_path(&norm, true)?;
        let ino = ino.ok_or_else(|| FsError::NotFound(path.to_string()))?;
        let ts = self.tick_ms();
        if let Some(node) = self.nodes.get_mut(&ino) {
            node.mode = (node.mode & S_IFMT) | (perms & 0o7777);
            node.ctime_ms = ts;
        }
        Ok(())
    }

    /// Changes owner `uid` and `gid` of `path`.
    pub fn chown(&mut self, path: &str, uid: u32, gid: u32) -> FsResult<()> {
        let norm = normalize_path(path);
        if self.find_mount(&norm).is_some() {
            return Err(FsError::Unsupported("chown on mounted backend".into()));
        }
        let (_, ino) = self.resolve_mem_path(&norm, true)?;
        let ino = ino.ok_or_else(|| FsError::NotFound(path.to_string()))?;
        let ts = self.tick_ms();
        if let Some(node) = self.nodes.get_mut(&ino) {
            node.uid = uid;
            node.gid = gid;
            node.ctime_ms = ts;
        }
        Ok(())
    }

    /// Updates `atime_ms` and `mtime_ms` of `path`.
    pub fn utimes(&mut self, path: &str, atime_ms: u64, mtime_ms: u64) -> FsResult<()> {
        let norm = normalize_path(path);
        if self.find_mount(&norm).is_some() {
            return Err(FsError::Unsupported("utimes on mounted backend".into()));
        }
        let (_, ino) = self.resolve_mem_path(&norm, true)?;
        let ino = ino.ok_or_else(|| FsError::NotFound(path.to_string()))?;
        let ts = self.tick_ms();
        if let Some(node) = self.nodes.get_mut(&ino) {
            node.atime_ms = atime_ms;
            node.mtime_ms = mtime_ms;
            node.ctime_ms = ts;
        }
        Ok(())
    }
}

impl Filesystem for VirtualFs {
    fn stat(&self, path: &str) -> FsResult<Metadata> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.stat(&rel);
        }
        let (resolved, ino) = self.resolve_mem_path(&norm, true)?;
        if let Some((idx, rel)) = self.find_mount(&resolved) {
            return self.mounts[idx].fs.stat(&rel);
        }
        let ino = ino.ok_or_else(|| FsError::NotFound(path.to_string()))?;
        Ok(self.nodes.get(&ino).unwrap().metadata())
    }

    fn lstat(&self, path: &str) -> FsResult<Metadata> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.lstat(&rel);
        }
        let (_, ino) = self.resolve_mem_path(&norm, false)?;
        let ino = ino.ok_or_else(|| FsError::NotFound(path.to_string()))?;
        Ok(self.nodes.get(&ino).unwrap().metadata())
    }

    fn readlink(&self, path: &str) -> FsResult<String> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.readlink(&rel);
        }
        let (_, ino) = self.resolve_mem_path(&norm, false)?;
        let ino = ino.ok_or_else(|| FsError::NotFound(path.to_string()))?;
        match &self.nodes.get(&ino).unwrap().data {
            NodeData::Symlink(target) => Ok(target.clone()),
            _ => Err(FsError::InvalidPath(format!("not a symlink: {}", path))),
        }
    }

    fn readdir(&self, path: &str) -> FsResult<Vec<DirEntry>> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.readdir(&rel);
        }
        let (resolved, ino) = self.resolve_mem_path(&norm, true)?;
        if let Some((idx, rel)) = self.find_mount(&resolved) {
            return self.mounts[idx].fs.readdir(&rel);
        }
        let ino = ino.ok_or_else(|| FsError::NotFound(path.to_string()))?;
        let NodeData::Directory(children) = &self.nodes.get(&ino).unwrap().data else {
            return Err(FsError::NotDirectory(path.to_string()));
        };
        let mut out = Vec::with_capacity(children.len());
        for (name, &child_ino) in children {
            let child = self.nodes.get(&child_ino).unwrap();
            out.push(DirEntry {
                name: name.clone(),
                kind: child.kind(),
                size: child.size(),
                ino: child.ino,
            });
        }
        Ok(out)
    }

    fn read_file(&self, path: &str) -> FsResult<Vec<u8>> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.read_file(&rel);
        }
        let (resolved, ino) = self.resolve_mem_path(&norm, true)?;
        if let Some((idx, rel)) = self.find_mount(&resolved) {
            return self.mounts[idx].fs.read_file(&rel);
        }
        let ino = ino.ok_or_else(|| FsError::NotFound(path.to_string()))?;
        match &self.nodes.get(&ino).unwrap().data {
            NodeData::File(bytes) => Ok(bytes.clone()),
            NodeData::Directory(_) => Err(FsError::IsDirectory(path.to_string())),
            NodeData::Symlink(_) => Err(FsError::NotFound(path.to_string())),
        }
    }

    fn write_file(&mut self, path: &str, data: &[u8]) -> FsResult<()> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.write_file(&rel, data);
        }
        let (resolved, existing_ino) = self.resolve_mem_path(&norm, true)?;
        if let Some((idx, rel)) = self.find_mount(&resolved) {
            return self.mounts[idx].fs.write_file(&rel, data);
        }
        let ts = self.tick_ms();
        if let Some(ino) = existing_ino {
            let node = self.nodes.get_mut(&ino).unwrap();
            match &mut node.data {
                NodeData::File(buf) => {
                    buf.clear();
                    buf.extend_from_slice(data);
                    node.mtime_ms = ts;
                    node.ctime_ms = ts;
                    return Ok(());
                }
                NodeData::Directory(_) => return Err(FsError::IsDirectory(path.to_string())),
                NodeData::Symlink(_) => {}
            }
        }
        let (parent_path, name) = parent_and_name(&resolved)?;
        let (_, parent_ino) = self.resolve_mem_path(&parent_path, true)?;
        let parent_ino = parent_ino.ok_or_else(|| FsError::NotFound(parent_path.clone()))?;
        if !matches!(self.nodes.get(&parent_ino).unwrap().data, NodeData::Directory(_)) {
            return Err(FsError::NotDirectory(parent_path));
        }
        let new_ino = self.next_ino;
        self.next_ino += 1;
        self.nodes.insert(
            new_ino,
            VfsNode {
                ino: new_ino,
                mode: S_IFREG | 0o644,
                uid: 0,
                gid: 0,
                atime_ms: ts,
                mtime_ms: ts,
                ctime_ms: ts,
                data: NodeData::File(data.to_vec()),
            },
        );
        if let Some(parent) = self.nodes.get_mut(&parent_ino) {
            if let NodeData::Directory(children) = &mut parent.data {
                children.insert(name, new_ino);
            }
            parent.mtime_ms = ts;
            parent.ctime_ms = ts;
        }
        Ok(())
    }

    fn mkdir(&mut self, path: &str) -> FsResult<()> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.mkdir(&rel);
        }
        let (parent_path, name) = parent_and_name(&norm)?;
        let (_, parent_ino) = self.resolve_mem_path(&parent_path, true)?;
        let parent_ino = parent_ino.ok_or_else(|| FsError::NotFound(parent_path.clone()))?;
        let exists = match &self.nodes.get(&parent_ino).unwrap().data {
            NodeData::Directory(children) => children.contains_key(&name),
            _ => return Err(FsError::NotDirectory(parent_path)),
        };
        if exists {
            return Err(FsError::AlreadyExists(norm));
        }
        let ts = self.tick_ms();
        let new_ino = self.next_ino;
        self.next_ino += 1;
        self.nodes.insert(
            new_ino,
            VfsNode {
                ino: new_ino,
                mode: S_IFDIR | 0o755,
                uid: 0,
                gid: 0,
                atime_ms: ts,
                mtime_ms: ts,
                ctime_ms: ts,
                data: NodeData::Directory(BTreeMap::new()),
            },
        );
        if let Some(parent) = self.nodes.get_mut(&parent_ino) {
            if let NodeData::Directory(children) = &mut parent.data {
                children.insert(name, new_ino);
            }
            parent.mtime_ms = ts;
            parent.ctime_ms = ts;
        }
        Ok(())
    }

    fn unlink(&mut self, path: &str) -> FsResult<()> {
        let norm = normalize_path(path);
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.unlink(&rel);
        }
        let (parent_path, name) = parent_and_name(&norm)?;
        let (_, parent_ino) = self.resolve_mem_path(&parent_path, true)?;
        let parent_ino = parent_ino.ok_or_else(|| FsError::NotFound(parent_path.clone()))?;
        let target_ino = match &self.nodes.get(&parent_ino).unwrap().data {
            NodeData::Directory(children) => children
                .get(&name)
                .copied()
                .ok_or_else(|| FsError::NotFound(path.to_string()))?,
            _ => return Err(FsError::NotDirectory(parent_path)),
        };
        if matches!(self.nodes.get(&target_ino).unwrap().data, NodeData::Directory(_)) {
            return Err(FsError::IsDirectory(path.to_string()));
        }
        let ts = self.tick_ms();
        if let Some(parent) = self.nodes.get_mut(&parent_ino) {
            if let NodeData::Directory(children) = &mut parent.data {
                children.remove(&name);
            }
            parent.mtime_ms = ts;
            parent.ctime_ms = ts;
        }
        self.nodes.remove(&target_ino);
        Ok(())
    }

    fn rmdir(&mut self, path: &str) -> FsResult<()> {
        let norm = normalize_path(path);
        if norm == "/" {
            return Err(FsError::PermissionDenied("/".into()));
        }
        if let Some((idx, rel)) = self.find_mount(&norm) {
            return self.mounts[idx].fs.rmdir(&rel);
        }
        let (parent_path, name) = parent_and_name(&norm)?;
        let (_, parent_ino) = self.resolve_mem_path(&parent_path, true)?;
        let parent_ino = parent_ino.ok_or_else(|| FsError::NotFound(parent_path.clone()))?;
        let target_ino = match &self.nodes.get(&parent_ino).unwrap().data {
            NodeData::Directory(children) => children
                .get(&name)
                .copied()
                .ok_or_else(|| FsError::NotFound(path.to_string()))?,
            _ => return Err(FsError::NotDirectory(parent_path)),
        };
        match &self.nodes.get(&target_ino).unwrap().data {
            NodeData::Directory(children) if !children.is_empty() => {
                return Err(FsError::DirectoryNotEmpty(path.to_string()));
            }
            NodeData::Directory(_) => {}
            _ => return Err(FsError::NotDirectory(path.to_string())),
        }
        let ts = self.tick_ms();
        if let Some(parent) = self.nodes.get_mut(&parent_ino) {
            if let NodeData::Directory(children) = &mut parent.data {
                children.remove(&name);
            }
            parent.mtime_ms = ts;
            parent.ctime_ms = ts;
        }
        self.nodes.remove(&target_ino);
        Ok(())
    }

    fn rename(&mut self, from: &str, to: &str) -> FsResult<()> {
        let from_norm = normalize_path(from);
        let to_norm = normalize_path(to);
        if from_norm == to_norm {
            return Ok(());
        }
        let src_mount = self.find_mount(&from_norm);
        let dst_mount = self.find_mount(&to_norm);
        match (src_mount, dst_mount) {
            (Some((si, srel)), Some((di, drel))) if si == di => {
                return self.mounts[si].fs.rename(&srel, &drel);
            }
            (Some(_), _) | (_, Some(_)) => return Err(FsError::CrossDevice),
            (None, None) => {}
        }

        let (src_parent_path, src_name) = parent_and_name(&from_norm)?;
        let (dst_parent_path, dst_name) = parent_and_name(&to_norm)?;
        let (_, src_parent_ino) = self.resolve_mem_path(&src_parent_path, true)?;
        let src_parent_ino =
            src_parent_ino.ok_or_else(|| FsError::NotFound(src_parent_path.clone()))?;
        let (_, dst_parent_ino) = self.resolve_mem_path(&dst_parent_path, true)?;
        let dst_parent_ino =
            dst_parent_ino.ok_or_else(|| FsError::NotFound(dst_parent_path.clone()))?;

        let moved_ino = match &self.nodes.get(&src_parent_ino).unwrap().data {
            NodeData::Directory(c) => c
                .get(&src_name)
                .copied()
                .ok_or_else(|| FsError::NotFound(from.to_string()))?,
            _ => return Err(FsError::NotDirectory(src_parent_path)),
        };

        let existing_dst = match &self.nodes.get(&dst_parent_ino).unwrap().data {
            NodeData::Directory(c) => c.get(&dst_name).copied(),
            _ => return Err(FsError::NotDirectory(dst_parent_path)),
        };

        if let Some(old_ino) = existing_dst {
            if let NodeData::Directory(c) = &self.nodes.get(&old_ino).unwrap().data {
                if !c.is_empty() {
                    return Err(FsError::DirectoryNotEmpty(to.to_string()));
                }
            }
            self.nodes.remove(&old_ino);
        }

        let ts = self.tick_ms();
        if let Some(sp) = self.nodes.get_mut(&src_parent_ino) {
            if let NodeData::Directory(c) = &mut sp.data {
                c.remove(&src_name);
            }
            sp.mtime_ms = ts;
            sp.ctime_ms = ts;
        }
        if let Some(dp) = self.nodes.get_mut(&dst_parent_ino) {
            if let NodeData::Directory(c) = &mut dp.data {
                c.insert(dst_name, moved_ino);
            }
            dp.mtime_ms = ts;
            dp.ctime_ms = ts;
        }
        if let Some(node) = self.nodes.get_mut(&moved_ino) {
            node.ctime_ms = ts;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs::fat::format_fat12;

    #[test]
    fn vfs_path_normalization_posix_and_win32() {
        assert_eq!(normalize_path("/"), "/");
        assert_eq!(normalize_path("///a/./b/../c/"), "/a/c");
        assert_eq!(normalize_path("C:\\Windows\\System32\\..\\SysWOW64"), "/c/Windows/SysWOW64");
        assert_eq!(normalize_path("D:"), "/d");
        assert_eq!(normalize_path("\\\\server\\share\\file.txt"), "/server/share/file.txt");
    }

    #[test]
    fn vfs_in_memory_tree_permissions_timestamps_and_rename() {
        let mut vfs = VirtualFs::new();
        vfs.set_clock_ms(1_700_000_000_000);
        vfs.mkdir_all("/home/vida/notes").unwrap();
        vfs.write_file("/home/vida/notes/todo.txt", b"ship rust fs")
            .unwrap();
        assert_eq!(
            vfs.read_file("/home/vida/notes/todo.txt").unwrap(),
            b"ship rust fs"
        );

        vfs.chmod("/home/vida/notes/todo.txt", 0o600).unwrap();
        vfs.chown("/home/vida/notes/todo.txt", 1000, 1000).unwrap();
        vfs.utimes("/home/vida/notes/todo.txt", 1234, 5678).unwrap();

        let st = vfs.stat("/home/vida/notes/todo.txt").unwrap();
        assert_eq!(st.mode & 0o777, 0o600);
        assert_eq!(st.uid, 1000);
        assert_eq!(st.gid, 1000);
        assert_eq!(st.atime_ms, 1234);
        assert_eq!(st.mtime_ms, 5678);

        vfs.rename("/home/vida/notes/todo.txt", "/home/vida/done.txt")
            .unwrap();
        assert!(vfs.stat("/home/vida/notes/todo.txt").is_err());
        assert_eq!(vfs.read_file("/home/vida/done.txt").unwrap(), b"ship rust fs");

        vfs.rmdir("/home/vida/notes").unwrap();
        vfs.unlink("/home/vida/done.txt").unwrap();
        assert!(vfs.readdir("/home/vida").unwrap().is_empty());
    }

    #[test]
    fn vfs_symlinks_and_loop_detection() {
        let mut vfs = VirtualFs::new();
        vfs.mkdir_all("/etc").unwrap();
        vfs.write_file("/etc/hosts", b"127.0.0.1 localhost\n")
            .unwrap();
        vfs.symlink("hosts", "/etc/hosts.link").unwrap();

        assert_eq!(vfs.readlink("/etc/hosts.link").unwrap(), "hosts");
        assert!(vfs.lstat("/etc/hosts.link").unwrap().is_symlink());
        assert!(vfs.stat("/etc/hosts.link").unwrap().is_file());
        assert_eq!(vfs.realpath("/etc/hosts.link").unwrap(), "/etc/hosts");
        assert_eq!(
            vfs.read_file("/etc/hosts.link").unwrap(),
            b"127.0.0.1 localhost\n"
        );

        // Symlink loop detection
        vfs.symlink("/etc/loop_b", "/etc/loop_a").unwrap();
        vfs.symlink("/etc/loop_a", "/etc/loop_b").unwrap();
        let err = vfs.stat("/etc/loop_a").unwrap_err();
        assert!(matches!(err, FsError::TooManySymlinks(_)));
    }

    #[test]
    fn vfs_longest_prefix_mount_table_with_fat_and_win32_paths() {
        let mut vfs = VirtualFs::new();
        let mut fat_c = format_fat12(2880, "DRIVE_C");
        fat_c.write_file("/CONFIG.SYS", b"FILES=40\r\n").unwrap();

        let mut fat_sub = format_fat12(2880, "SUBVOL");
        fat_sub.write_file("/sub.txt", b"nested mount").unwrap();

        vfs.mount("/c", Box::new(fat_c)).unwrap();
        vfs.mount("/c/sub", Box::new(fat_sub)).unwrap();

        // Access via Win32 path and POSIX path
        assert_eq!(vfs.read_file("C:\\CONFIG.SYS").unwrap(), b"FILES=40\r\n");
        assert_eq!(vfs.read_file("/c/sub/sub.txt").unwrap(), b"nested mount");

        // Write through VFS into mounted FAT
        vfs.write_file("C:\\autoexec.bat", b"echo hi").unwrap();
        assert_eq!(vfs.read_file("/c/AUTOEXEC.BAT").unwrap(), b"echo hi");

        // Cross-device rename rejected
        assert_eq!(
            vfs.rename("/c/CONFIG.SYS", "/c/sub/CONFIG.SYS").unwrap_err(),
            FsError::CrossDevice
        );

        vfs.unmount("/c/sub").unwrap();
        assert!(vfs.read_file("/c/sub/sub.txt").is_err());
    }
}
