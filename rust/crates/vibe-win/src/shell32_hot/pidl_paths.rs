//! Binary `ITEMIDLIST` / `PIDL` engine (`shell32.dll`) and `shlwapi.dll` path,
//! string, glob, byte-size, and file-association utilities.

use std::cmp::Ordering;
use std::collections::BTreeMap;

/// Shell item type tag for a special folder / CLSID root item.
pub const SHITEM_TYPE_ROOT: u8 = 0x1F;
/// Shell item type tag for a filesystem drive root (for example `C:\`).
pub const SHITEM_TYPE_DRIVE: u8 = 0x2F;
/// Shell item type tag for a filesystem directory.
pub const SHITEM_TYPE_FOLDER: u8 = 0x31;
/// Shell item type tag for a filesystem file.
pub const SHITEM_TYPE_FILE: u8 = 0x32;
/// Shell item type tag for a network / UNC share (`\\server\share`).
pub const SHITEM_TYPE_NETWORK: u8 = 0x42;

/// Owned binary Windows `ITEMIDLIST` (PIDL).
///
/// Layout matches the Win32 `SHITEMID` wire format: a sequence of items where each
/// item begins with a 2-byte little-endian `cb` total byte length (`cb >= 2`),
/// followed by `cb - 2` payload bytes, terminated by a 2-byte zero `cb == 0`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Pidl {
    bytes: Vec<u8>,
}

/// Borrowed view of one `SHITEMID` inside a `Pidl`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShItemIdView<'a> {
    pub cb: u16,
    pub raw: &'a [u8],
}

impl<'a> ShItemIdView<'a> {
    /// Returns the payload bytes (`abID`) after the 2-byte `cb` length prefix.
    pub fn payload(&self) -> &'a [u8] {
        &self.raw[2..]
    }

    /// Returns the first payload byte (Windows shell item type tag), if present.
    pub fn item_type(&self) -> Option<u8> {
        self.payload().first().copied()
    }

    /// Decodes the UTF-16LE name stored in a filesystem or network `SHITEMID`.
    pub fn decode_name(&self) -> Option<String> {
        let payload = self.payload();
        if payload.len() < 4 {
            return None;
        }
        let tag = payload[0];
        if !matches!(
            tag,
            SHITEM_TYPE_DRIVE | SHITEM_TYPE_FOLDER | SHITEM_TYPE_FILE | SHITEM_TYPE_NETWORK
        ) {
            return None;
        }
        // Payload layout: [tag: u8, flags: u8, utf16le_chars..., 0x00, 0x00]
        let name_bytes = &payload[2..];
        if name_bytes.len() < 2 || name_bytes.len() % 2 != 0 {
            return None;
        }
        let mut units = Vec::with_capacity(name_bytes.len() / 2);
        for chunk in name_bytes.chunks_exact(2) {
            let u = u16::from_le_bytes([chunk[0], chunk[1]]);
            if u == 0 {
                break;
            }
            units.push(u);
        }
        String::from_utf16(&units).ok()
    }
}

impl Pidl {
    /// Returns the empty Desktop root PIDL (`[0x00, 0x00]`, size 2 bytes).
    pub fn desktop_root() -> Self {
        Self {
            bytes: vec![0x00, 0x00],
        }
    }

    /// Validates and wraps a raw `ITEMIDLIST` byte buffer.
    pub fn from_bytes(raw: &[u8]) -> Option<Self> {
        let end = validate_pidl_bytes(raw)?;
        Some(Self {
            bytes: raw[..end].to_vec(),
        })
    }

    /// Returns the complete binary `ITEMIDLIST` including the 2-byte zero terminator.
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Returns `true` when this PIDL has zero `SHITEMID` entries (Desktop root).
    pub fn is_empty(&self) -> bool {
        self.bytes.len() <= 2
    }

    /// Returns the number of `SHITEMID` elements before the zero terminator.
    pub fn item_count(&self) -> usize {
        self.iter_items().count()
    }

    /// Iterates over every `SHITEMID` in order.
    pub fn iter_items(&self) -> PidlIter<'_> {
        PidlIter {
            bytes: &self.bytes,
            offset: 0,
        }
    }

    /// Appends one raw `SHITEMID` payload with the given type tag and UTF-16LE name.
    pub fn push_fs_item(&mut self, tag: u8, name: &str) {
        let mut units: Vec<u16> = name.encode_utf16().collect();
        units.push(0);
        let payload_len = 2 + units.len() * 2;
        let cb = (2 + payload_len) as u16;
        // Remove trailing zero terminator, append item, re-terminate.
        if self.bytes.len() >= 2 {
            self.bytes.truncate(self.bytes.len() - 2);
        }
        self.bytes.extend_from_slice(&cb.to_le_bytes());
        self.bytes.push(tag);
        self.bytes.push(0);
        for u in units {
            self.bytes.extend_from_slice(&u.to_le_bytes());
        }
        self.bytes.extend_from_slice(&0u16.to_le_bytes());
    }
}

/// Iterator over `SHITEMID` entries in a `Pidl`.
pub struct PidlIter<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> Iterator for PidlIter<'a> {
    type Item = ShItemIdView<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.offset + 2 > self.bytes.len() {
            return None;
        }
        let cb = u16::from_le_bytes([self.bytes[self.offset], self.bytes[self.offset + 1]]);
        if cb == 0 {
            return None;
        }
        let len = cb as usize;
        if len < 2 || self.offset + len > self.bytes.len() {
            return None;
        }
        let raw = &self.bytes[self.offset..self.offset + len];
        self.offset += len;
        Some(ShItemIdView { cb, raw })
    }
}

fn validate_pidl_bytes(raw: &[u8]) -> Option<usize> {
    let mut offset = 0usize;
    loop {
        if offset + 2 > raw.len() {
            return None;
        }
        let cb = u16::from_le_bytes([raw[offset], raw[offset + 1]]) as usize;
        if cb == 0 {
            return Some(offset + 2);
        }
        if cb < 2 || offset + cb > raw.len() {
            return None;
        }
        offset += cb;
    }
}

fn shitem_equal(a: ShItemIdView<'_>, b: ShItemIdView<'_>) -> bool {
    if a.raw == b.raw {
        return true;
    }
    if a.item_type() != b.item_type() {
        return false;
    }
    match (a.decode_name(), b.decode_name()) {
        (Some(na), Some(nb)) => na.eq_ignore_ascii_case(&nb),
        _ => false,
    }
}

/// Creates a binary `ITEMIDLIST` (`Pidl`) from a Windows filesystem or UNC path.
#[allow(non_snake_case)]
pub fn ILCreateFromPathW(path: &str) -> Option<Pidl> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Some(Pidl::desktop_root());
    }
    let canon = PathCanonicalizeW(trimmed);
    let mut pidl = Pidl::desktop_root();

    if let Some(rest) = canon.strip_prefix("\\\\") {
        let mut parts = rest.split('\\').filter(|s| !s.is_empty());
        let server = parts.next()?;
        let share = parts.next()?;
        let net_root = format!("\\\\{}\\{}", server, share);
        pidl.push_fs_item(SHITEM_TYPE_NETWORK, &net_root);
        let remaining: Vec<&str> = parts.collect();
        let last_idx = remaining.len().saturating_sub(1);
        for (idx, seg) in remaining.iter().enumerate() {
            let tag = if idx == last_idx && seg.contains('.') && !canon.ends_with('\\') {
                SHITEM_TYPE_FILE
            } else {
                SHITEM_TYPE_FOLDER
            };
            pidl.push_fs_item(tag, seg);
        }
        return Some(pidl);
    }

    let bytes = canon.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let drive = format!("{}:\\", (bytes[0] as char).to_ascii_uppercase());
        pidl.push_fs_item(SHITEM_TYPE_DRIVE, &drive);
        let tail = canon[2..].trim_start_matches('\\');
        if !tail.is_empty() {
            let segs: Vec<&str> = tail.split('\\').filter(|s| !s.is_empty()).collect();
            let last_idx = segs.len().saturating_sub(1);
            for (idx, seg) in segs.iter().enumerate() {
                let tag = if idx == last_idx && seg.contains('.') && !canon.ends_with('\\') {
                    SHITEM_TYPE_FILE
                } else {
                    SHITEM_TYPE_FOLDER
                };
                pidl.push_fs_item(tag, seg);
            }
        }
        return Some(pidl);
    }

    // Relative or single-segment path.
    let segs: Vec<&str> = canon.split('\\').filter(|s| !s.is_empty()).collect();
    if segs.is_empty() {
        return Some(pidl);
    }
    let last_idx = segs.len().saturating_sub(1);
    for (idx, seg) in segs.iter().enumerate() {
        let tag = if idx == last_idx && seg.contains('.') && !canon.ends_with('\\') {
            SHITEM_TYPE_FILE
        } else {
            SHITEM_TYPE_FOLDER
        };
        pidl.push_fs_item(tag, seg);
    }
    Some(pidl)
}

/// Duplicates an entire `Pidl`.
#[allow(non_snake_case)]
pub fn ILClone(pidl: &Pidl) -> Pidl {
    pidl.clone()
}

/// Clones only the first `SHITEMID` of `pidl` plus its zero terminator.
#[allow(non_snake_case)]
pub fn ILCloneFirst(pidl: &Pidl) -> Pidl {
    match pidl.iter_items().next() {
        Some(first) => {
            let mut bytes = Vec::with_capacity(first.raw.len() + 2);
            bytes.extend_from_slice(first.raw);
            bytes.extend_from_slice(&0u16.to_le_bytes());
            Pidl { bytes }
        }
        None => Pidl::desktop_root(),
    }
}

/// Concatenates two `Pidl` values into a single combined `Pidl`.
#[allow(non_snake_case)]
pub fn ILCombine(parent: Option<&Pidl>, child: Option<&Pidl>) -> Option<Pidl> {
    match (parent, child) {
        (None, None) => None,
        (Some(p), None) => Some(ILClone(p)),
        (None, Some(c)) => Some(ILClone(c)),
        (Some(p), Some(c)) => {
            let p_body = &p.bytes[..p.bytes.len().saturating_sub(2)];
            let mut bytes = Vec::with_capacity(p_body.len() + c.bytes.len());
            bytes.extend_from_slice(p_body);
            bytes.extend_from_slice(&c.bytes);
            Some(Pidl { bytes })
        }
    }
}

/// Returns a `Pidl` containing only the final `SHITEMID` of `pidl` (or empty if `pidl` is empty).
#[allow(non_snake_case)]
pub fn ILFindLastID(pidl: &Pidl) -> Pidl {
    match pidl.iter_items().last() {
        Some(last) => {
            let mut bytes = Vec::with_capacity(last.raw.len() + 2);
            bytes.extend_from_slice(last.raw);
            bytes.extend_from_slice(&0u16.to_le_bytes());
            Pidl { bytes }
        }
        None => Pidl::desktop_root(),
    }
}

/// If `parent` is a prefix of `child`, returns the relative child `Pidl`; otherwise `None`.
#[allow(non_snake_case)]
pub fn ILFindChild(parent: &Pidl, child: &Pidl) -> Option<Pidl> {
    let p_items: Vec<_> = parent.iter_items().collect();
    let c_items: Vec<_> = child.iter_items().collect();
    if p_items.len() > c_items.len() {
        return None;
    }
    for (pi, ci) in p_items.iter().zip(c_items.iter()) {
        if !shitem_equal(*pi, *ci) {
            return None;
        }
    }
    let mut bytes = Vec::new();
    for item in &c_items[p_items.len()..] {
        bytes.extend_from_slice(item.raw);
    }
    bytes.extend_from_slice(&0u16.to_le_bytes());
    Some(Pidl { bytes })
}

/// Removes the last `SHITEMID` from `pidl` in place. Returns `false` if already empty.
#[allow(non_snake_case)]
pub fn ILRemoveLastID(pidl: &mut Pidl) -> bool {
    let mut last_start: Option<usize> = None;
    let mut offset = 0usize;
    while offset + 2 <= pidl.bytes.len() {
        let cb = u16::from_le_bytes([pidl.bytes[offset], pidl.bytes[offset + 1]]) as usize;
        if cb == 0 {
            break;
        }
        if cb < 2 || offset + cb > pidl.bytes.len() {
            break;
        }
        last_start = Some(offset);
        offset += cb;
    }
    match last_start {
        Some(start) => {
            pidl.bytes.truncate(start);
            pidl.bytes.extend_from_slice(&0u16.to_le_bytes());
            true
        }
        None => false,
    }
}

/// Returns `true` if two `Pidl` structures identify the same shell item.
#[allow(non_snake_case)]
pub fn ILIsEqual(a: &Pidl, b: &Pidl) -> bool {
    let ai: Vec<_> = a.iter_items().collect();
    let bi: Vec<_> = b.iter_items().collect();
    if ai.len() != bi.len() {
        return false;
    }
    ai.iter().zip(bi.iter()).all(|(x, y)| shitem_equal(*x, *y))
}

/// Returns `true` if `parent` is a parent of `child` (immediate only when `immediate == true`).
#[allow(non_snake_case)]
pub fn ILIsParent(parent: &Pidl, child: &Pidl, immediate: bool) -> bool {
    let Some(rel) = ILFindChild(parent, child) else {
        return false;
    };
    let depth = rel.item_count();
    if immediate {
        depth == 1
    } else {
        depth >= 1
    }
}

/// Returns the total size in bytes of `pidl`, including the 2-byte zero terminator.
#[allow(non_snake_case)]
pub fn ILGetSize(pidl: Option<&Pidl>) -> u32 {
    match pidl {
        Some(p) => p.bytes.len() as u32,
        None => 0,
    }
}

/// Advances past the first `SHITEMID` and returns the remaining `Pidl`, or `None` if empty.
#[allow(non_snake_case)]
pub fn ILGetNext(pidl: &Pidl) -> Option<Pidl> {
    let first = pidl.iter_items().next()?;
    let rest = &pidl.bytes[first.raw.len()..];
    Pidl::from_bytes(rest)
}

/// Releases a `Pidl` handle (`shell32!ILFree`).
#[allow(non_snake_case)]
pub fn ILFree(pidl: &mut Option<Pidl>) {
    *pidl = None;
}

/// Converts a filesystem `Pidl` back into a Windows path string.
#[allow(non_snake_case)]
pub fn SHGetPathFromIDListW(pidl: &Pidl) -> Option<String> {
    if pidl.is_empty() {
        return None;
    }
    let mut out = String::new();
    for (idx, item) in pidl.iter_items().enumerate() {
        let name = item.decode_name()?;
        if idx == 0 {
            out.push_str(&name);
        } else {
            if !out.ends_with('\\') {
                out.push('\\');
            }
            out.push_str(&name);
        }
    }
    Some(out)
}

// ---------------------------------------------------------------------------
// shlwapi.dll path utilities
// ---------------------------------------------------------------------------

fn is_drive_prefix(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

fn is_sep(c: char) -> bool {
    c == '\\' || c == '/'
}

/// Canonicalizes a Windows path, resolving `.` and `..` components (`shlwapi!PathCanonicalizeW`).
#[allow(non_snake_case)]
pub fn PathCanonicalizeW(path: &str) -> String {
    let normalized = path.replace('/', "\\");
    if normalized.is_empty() {
        return String::new();
    }

    let (prefix, rest, is_rooted) = if let Some(unc_tail) = normalized.strip_prefix("\\\\") {
        let mut split = unc_tail.split('\\').filter(|s| !s.is_empty());
        match (split.next(), split.next()) {
            (Some(server), Some(share)) => {
                let pfx = format!("\\\\{}\\{}", server, share);
                let consumed = format!("\\\\{}\\{}", server, share);
                let remainder = normalized
                    .get(consumed.len()..)
                    .unwrap_or("")
                    .trim_start_matches('\\');
                (pfx, remainder.to_string(), true)
            }
            _ => ("\\\\".to_string(), unc_tail.to_string(), true),
        }
    } else if is_drive_prefix(&normalized) {
        let drive_letter = (normalized.as_bytes()[0] as char).to_ascii_uppercase();
        let after = &normalized[2..];
        let rooted = after.starts_with('\\');
        let pfx = if rooted {
            format!("{}:\\", drive_letter)
        } else {
            format!("{}:", drive_letter)
        };
        (pfx, after.trim_start_matches('\\').to_string(), rooted)
    } else if let Some(after) = normalized.strip_prefix('\\') {
        ("\\".to_string(), after.trim_start_matches('\\').to_string(), true)
    } else {
        (String::new(), normalized, false)
    };

    let mut stack: Vec<&str> = Vec::new();
    for seg in rest.split('\\') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if let Some(&top) = stack.last() {
                if top != ".." {
                    stack.pop();
                    continue;
                }
            }
            if !is_rooted {
                stack.push("..");
            }
        } else {
            stack.push(seg);
        }
    }

    if prefix.is_empty() {
        if stack.is_empty() {
            ".".to_string()
        } else {
            stack.join("\\")
        }
    } else if stack.is_empty() {
        prefix
    } else if prefix.ends_with('\\') || prefix.ends_with(':') {
        format!("{}{}", prefix, stack.join("\\"))
    } else {
        format!("{}\\{}", prefix, stack.join("\\"))
    }
}

/// Combines a directory and relative or absolute file path (`shlwapi!PathCombineW`).
#[allow(non_snake_case)]
pub fn PathCombineW(dir: Option<&str>, file: Option<&str>) -> Option<String> {
    match (dir, file) {
        (None, None) => None,
        (Some(d), None) | (Some(d), Some("")) => Some(PathCanonicalizeW(d)),
        (None, Some(f)) | (Some(""), Some(f)) => Some(PathCanonicalizeW(f)),
        (Some(d), Some(f)) => {
            let f_norm = f.replace('/', "\\");
            let d_norm = d.replace('/', "\\");
            if f_norm.starts_with("\\\\") || is_drive_prefix(&f_norm) {
                return Some(PathCanonicalizeW(&f_norm));
            }
            if f_norm.starts_with('\\') {
                if is_drive_prefix(&d_norm) {
                    let drive = &d_norm[..2];
                    return Some(PathCanonicalizeW(&format!("{}{}", drive, f_norm)));
                }
                return Some(PathCanonicalizeW(&f_norm));
            }
            let joined = if d_norm.ends_with('\\') {
                format!("{}{}", d_norm, f_norm)
            } else {
                format!("{}\\{}", d_norm, f_norm)
            };
            Some(PathCanonicalizeW(&joined))
        }
    }
}

/// Appends one path segment onto an existing mutable path (`shlwapi!PathAppendW`).
#[allow(non_snake_case)]
pub fn PathAppendW(path: &mut String, more: &str) -> bool {
    let trimmed = if more.starts_with("\\\\") {
        more
    } else {
        more.trim_start_matches(['\\', '/'])
    };
    match PathCombineW(Some(path.as_str()), Some(trimmed)) {
        Some(combined) => {
            *path = combined;
            true
        }
        None => false,
    }
}

/// Returns the filename portion of `path` (`shlwapi!PathFindFileNameW`).
#[allow(non_snake_case)]
pub fn PathFindFileNameW(path: &str) -> &str {
    let bytes = path.as_bytes();
    let mut last_start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if (bytes[i] == b'\\' || bytes[i] == b'/') && i + 1 < bytes.len() {
            let next = bytes[i + 1];
            if next != b'\\' && next != b'/' {
                last_start = i + 1;
            }
        }
        i += 1;
    }
    &path[last_start..]
}

/// Returns the extension (including the leading `.`) of `path`, or `""` (`shlwapi!PathFindExtensionW`).
#[allow(non_snake_case)]
pub fn PathFindExtensionW(path: &str) -> &str {
    let file = PathFindFileNameW(path);
    match file.rfind('.') {
        Some(dot) => &file[dot..],
        None => "",
    }
}

/// Removes the trailing file name and backslash from `path` (`shlwapi!PathRemoveFileSpecW`).
#[allow(non_snake_case)]
pub fn PathRemoveFileSpecW(path: &mut String) -> bool {
    let orig_len = path.len();
    if path.is_empty() || PathIsRootW(path) {
        return false;
    }
    while path.len() > 1 && path.ends_with(['\\', '/']) && !PathIsRootW(path) {
        path.pop();
    }
    if let Some(pos) = path.rfind(['\\', '/']) {
        if pos == 0 {
            path.truncate(1);
        } else if pos == 2 && is_drive_prefix(path) {
            path.truncate(3);
        } else {
            path.truncate(pos);
        }
    } else {
        path.clear();
    }
    path.len() != orig_len
}

/// Strips the directory portion of `path`, leaving only the filename (`shlwapi!PathStripPathW`).
#[allow(non_snake_case)]
pub fn PathStripPathW(path: &mut String) {
    let name = PathFindFileNameW(path).to_string();
    *path = name;
}

/// Returns `true` if `path` is relative (`shlwapi!PathIsRelativeW`).
#[allow(non_snake_case)]
pub fn PathIsRelativeW(path: &str) -> bool {
    if path.is_empty() {
        return true;
    }
    if path.starts_with(is_sep) {
        return false;
    }
    !is_drive_prefix(path)
}

/// Returns `true` if `path` is a filesystem root (`\`, `C:\`, or `\\server\share`) (`shlwapi!PathIsRootW`).
#[allow(non_snake_case)]
pub fn PathIsRootW(path: &str) -> bool {
    if path == "\\" || path == "/" {
        return true;
    }
    let b = path.as_bytes();
    if b.len() == 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
    {
        return true;
    }
    let norm = path.replace('/', "\\");
    if let Some(rest) = norm.strip_prefix("\\\\") {
        let trimmed = rest.trim_end_matches('\\');
        let parts: Vec<&str> = trimmed.split('\\').filter(|s| !s.is_empty()).collect();
        return parts.len() == 2;
    }
    false
}

/// Matches a filename against one or more `;`-delimited wildcard specs (`*` and `?`)
/// (`shlwapi!PathMatchSpecW`).
#[allow(non_snake_case)]
pub fn PathMatchSpecW(file: &str, spec: &str) -> bool {
    if spec.is_empty() {
        return false;
    }
    for raw_pat in spec.split(';') {
        let pat = raw_pat.trim_start();
        if pat.is_empty() {
            continue;
        }
        if pat == "*" || pat == "*.*" {
            return true;
        }
        if glob_match_ci(file, pat) {
            return true;
        }
    }
    false
}

fn glob_match_ci(text: &str, pattern: &str) -> bool {
    let t: Vec<char> = text.chars().map(|c| c.to_ascii_lowercase()).collect();
    let p: Vec<char> = pattern.chars().map(|c| c.to_ascii_lowercase()).collect();
    let (mut ti, mut pi) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            ti += 1;
            pi += 1;
        } else if pi < p.len() && p[pi] == '*' {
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
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

// ---------------------------------------------------------------------------
// shlwapi.dll string & formatting utilities
// ---------------------------------------------------------------------------

/// Natural numeric string comparison used by Windows Explorer (`shlwapi!StrCmpLogicalW`).
///
/// Embedded ASCII digit runs compare numerically (`file2.txt < file10.txt`), and
/// non-digit characters compare case-insensitively.
#[allow(non_snake_case)]
pub fn StrCmpLogicalW(a: &str, b: &str) -> Ordering {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let (mut i, mut j) = (0usize, 0usize);

    while i < ac.len() && j < bc.len() {
        if ac[i].is_ascii_digit() && bc[j].is_ascii_digit() {
            let start_i = i;
            while i < ac.len() && ac[i].is_ascii_digit() {
                i += 1;
            }
            let start_j = j;
            while j < bc.len() && bc[j].is_ascii_digit() {
                j += 1;
            }
            let num_a = &ac[start_i..i];
            let num_b = &bc[start_j..j];

            let trim_a = strip_leading_zeros(num_a);
            let trim_b = strip_leading_zeros(num_b);

            let ord = trim_a
                .len()
                .cmp(&trim_b.len())
                .then_with(|| trim_a.cmp(trim_b))
                // Windows StrCmpLogicalW sorts more leading zeros first when values tie ("01" < "1").
                .then_with(|| num_b.len().cmp(&num_a.len()));
            if ord != Ordering::Equal {
                return ord;
            }
        } else {
            let ca = ac[i].to_ascii_lowercase();
            let cb = bc[j].to_ascii_lowercase();
            let ord = ca.cmp(&cb);
            if ord != Ordering::Equal {
                return ord;
            }
            i += 1;
            j += 1;
        }
    }
    ac.len().saturating_sub(i).cmp(&bc.len().saturating_sub(j))
}

fn strip_leading_zeros(digits: &[char]) -> &[char] {
    let first_non_zero = digits.iter().position(|&c| c != '0');
    match first_non_zero {
        Some(idx) => &digits[idx..],
        None => &digits[digits.len()..],
    }
}

/// Formats a byte count into a human-readable string matching `shlwapi!StrFormatByteSizeW`
/// (3 significant digits: `1.50 MB`, `42.0 KB`, `512 bytes`).
#[allow(non_snake_case)]
pub fn StrFormatByteSizeW(bytes: u64) -> String {
    if bytes < 1024 {
        return format!("{} bytes", bytes);
    }
    const UNITS: [&str; 6] = ["KB", "MB", "GB", "TB", "PB", "EB"];
    let mut val = bytes as f64 / 1024.0;
    let mut unit_idx = 0usize;
    while val >= 1024.0 && unit_idx + 1 < UNITS.len() {
        val /= 1024.0;
        unit_idx += 1;
    }
    if val < 10.0 {
        format!("{:.2} {}", val, UNITS[unit_idx])
    } else if val < 100.0 {
        format!("{:.1} {}", val, UNITS[unit_idx])
    } else {
        format!("{:.0} {}", val, UNITS[unit_idx])
    }
}

// ---------------------------------------------------------------------------
// shlwapi.dll file association queries (AssocQueryStringW)
// ---------------------------------------------------------------------------

pub const ASSOCF_NONE: u32 = 0x0000_0000;
pub const ASSOCF_INIT_NOREMAPCLSID: u32 = 0x0000_0001;
pub const ASSOCF_NOTRUNCATE: u32 = 0x0000_0020;
pub const ASSOCF_VERIFY: u32 = 0x0000_0040;

/// String kind requested from `AssocQueryStringW` (`ASSOCSTR`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AssocStr {
    Command = 1,
    Executable = 2,
    FriendlyDocName = 3,
    FriendlyAppName = 4,
    DefaultIcon = 15,
    ContentType = 16,
    ProgId = 20,
}

/// File association entry backing `AssocQueryStringW` and `ShellExecuteExW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileAssociation {
    pub prog_id: String,
    pub friendly_doc_name: String,
    pub friendly_app_name: String,
    pub default_icon: String,
    pub content_type: String,
    pub commands: BTreeMap<String, String>,
}

/// Registry of file extensions and ProgIDs for `AssocQueryStringW`.
#[derive(Debug, Clone)]
pub struct AssocRegistry {
    ext_to_progid: BTreeMap<String, String>,
    progids: BTreeMap<String, FileAssociation>,
}

impl Default for AssocRegistry {
    fn default() -> Self {
        Self::with_windows_defaults()
    }
}

impl AssocRegistry {
    /// Creates an association registry populated with standard Windows defaults.
    pub fn with_windows_defaults() -> Self {
        let mut reg = Self {
            ext_to_progid: BTreeMap::new(),
            progids: BTreeMap::new(),
        };

        reg.register(
            &[".txt", ".log", ".ini", ".cfg"],
            FileAssociation {
                prog_id: "txtfile".to_string(),
                friendly_doc_name: "Text Document".to_string(),
                friendly_app_name: "Notepad".to_string(),
                default_icon: "C:\\Windows\\System32\\imageres.dll,-102".to_string(),
                content_type: "text/plain".to_string(),
                commands: BTreeMap::from([
                    (
                        "open".to_string(),
                        "C:\\Windows\\System32\\notepad.exe \"%1\"".to_string(),
                    ),
                    (
                        "edit".to_string(),
                        "C:\\Windows\\System32\\notepad.exe \"%1\"".to_string(),
                    ),
                    (
                        "print".to_string(),
                        "C:\\Windows\\System32\\notepad.exe /p \"%1\"".to_string(),
                    ),
                ]),
            },
        );

        reg.register(
            &[".exe"],
            FileAssociation {
                prog_id: "exefile".to_string(),
                friendly_doc_name: "Application".to_string(),
                friendly_app_name: "Application".to_string(),
                default_icon: "%1".to_string(),
                content_type: "application/x-msdownload".to_string(),
                commands: BTreeMap::from([
                    ("open".to_string(), "\"%1\" %*".to_string()),
                    ("runas".to_string(), "\"%1\" %*".to_string()),
                ]),
            },
        );

        reg.register(
            &[".bat", ".cmd"],
            FileAssociation {
                prog_id: "batfile".to_string(),
                friendly_doc_name: "Windows Batch File".to_string(),
                friendly_app_name: "Command Prompt".to_string(),
                default_icon: "C:\\Windows\\System32\\imageres.dll,-68".to_string(),
                content_type: "text/plain".to_string(),
                commands: BTreeMap::from([
                    (
                        "open".to_string(),
                        "C:\\Windows\\System32\\cmd.exe /c \"%1\" %*".to_string(),
                    ),
                    (
                        "edit".to_string(),
                        "C:\\Windows\\System32\\notepad.exe \"%1\"".to_string(),
                    ),
                ]),
            },
        );

        reg.register(
            &[".png", ".jpg", ".jpeg", ".bmp", ".gif"],
            FileAssociation {
                prog_id: "pngfile".to_string(),
                friendly_doc_name: "Image File".to_string(),
                friendly_app_name: "Photos".to_string(),
                default_icon: "C:\\Windows\\System32\\imageres.dll,-72".to_string(),
                content_type: "image/png".to_string(),
                commands: BTreeMap::from([
                    (
                        "open".to_string(),
                        "C:\\Windows\\System32\\rundll32.exe shimgvw.dll,ImageView_Fullscreen %1"
                            .to_string(),
                    ),
                    (
                        "edit".to_string(),
                        "C:\\Windows\\System32\\mspaint.exe \"%1\"".to_string(),
                    ),
                ]),
            },
        );

        reg.register(
            &[".html", ".htm"],
            FileAssociation {
                prog_id: "htmlfile".to_string(),
                friendly_doc_name: "HTML Document".to_string(),
                friendly_app_name: "Web Browser".to_string(),
                default_icon: "C:\\Windows\\System32\\shell32.dll,-220".to_string(),
                content_type: "text/html".to_string(),
                commands: BTreeMap::from([
                    (
                        "open".to_string(),
                        "C:\\Program Files\\Internet Explorer\\iexplore.exe \"%1\"".to_string(),
                    ),
                    (
                        "edit".to_string(),
                        "C:\\Windows\\System32\\notepad.exe \"%1\"".to_string(),
                    ),
                ]),
            },
        );

        reg.register(
            &[".zip"],
            FileAssociation {
                prog_id: "CompressedFolder".to_string(),
                friendly_doc_name: "Compressed (zipped) Folder".to_string(),
                friendly_app_name: "Windows Explorer".to_string(),
                default_icon: "C:\\Windows\\System32\\zipfldr.dll,-101".to_string(),
                content_type: "application/x-zip-compressed".to_string(),
                commands: BTreeMap::from([(
                    "open".to_string(),
                    "C:\\Windows\\explorer.exe /idlist,%I,%L".to_string(),
                )]),
            },
        );

        reg.register(
            &[".lnk"],
            FileAssociation {
                prog_id: "lnkfile".to_string(),
                friendly_doc_name: "Shortcut".to_string(),
                friendly_app_name: "Windows Shell".to_string(),
                default_icon: "C:\\Windows\\System32\\imageres.dll,-163".to_string(),
                content_type: "application/x-ms-shortcut".to_string(),
                commands: BTreeMap::from([("open".to_string(), "\"%1\"".to_string())]),
            },
        );

        reg.register(
            &[".dll"],
            FileAssociation {
                prog_id: "dllfile".to_string(),
                friendly_doc_name: "Application extension".to_string(),
                friendly_app_name: "Windows System".to_string(),
                default_icon: "C:\\Windows\\System32\\imageres.dll,-67".to_string(),
                content_type: "application/x-msdownload".to_string(),
                commands: BTreeMap::new(),
            },
        );

        reg.progids.insert(
            "folder".to_string(),
            FileAssociation {
                prog_id: "Folder".to_string(),
                friendly_doc_name: "File folder".to_string(),
                friendly_app_name: "Windows Explorer".to_string(),
                default_icon: "C:\\Windows\\System32\\imageres.dll,-3".to_string(),
                content_type: "inode/directory".to_string(),
                commands: BTreeMap::from([
                    (
                        "open".to_string(),
                        "C:\\Windows\\explorer.exe \"%1\"".to_string(),
                    ),
                    (
                        "explore".to_string(),
                        "C:\\Windows\\explorer.exe /e,\"%1\"".to_string(),
                    ),
                ]),
            },
        );

        reg
    }

    /// Registers a `FileAssociation` for one or more extensions (case-insensitive).
    pub fn register(&mut self, extensions: &[&str], assoc: FileAssociation) {
        let key = assoc.prog_id.to_ascii_lowercase();
        for ext in extensions {
            let norm = if ext.starts_with('.') {
                ext.to_ascii_lowercase()
            } else {
                format!(".{}", ext.to_ascii_lowercase())
            };
            self.ext_to_progid.insert(norm, key.clone());
        }
        self.progids.insert(key, assoc);
    }

    /// Looks up a `FileAssociation` by extension (`.txt`) or ProgID (`txtfile`).
    pub fn lookup(&self, assoc: &str) -> Option<&FileAssociation> {
        let key = assoc.trim().to_ascii_lowercase();
        if let Some(prog_key) = self.ext_to_progid.get(&key) {
            return self.progids.get(prog_key);
        }
        self.progids.get(&key)
    }
}

fn extract_executable_from_command(cmd: &str) -> String {
    let trimmed = cmd.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return rest[..end].to_string();
        }
    }
    trimmed
        .split_whitespace()
        .next()
        .unwrap_or(trimmed)
        .to_string()
}

/// Queries file association strings (`shlwapi!AssocQueryStringW`).
#[allow(non_snake_case)]
pub fn AssocQueryStringW(
    registry: &AssocRegistry,
    _flags: u32,
    str_kind: AssocStr,
    assoc: &str,
    extra: Option<&str>,
) -> Option<String> {
    let entry = registry.lookup(assoc)?;
    let verb = extra.unwrap_or("open").to_ascii_lowercase();
    match str_kind {
        AssocStr::ProgId => Some(entry.prog_id.clone()),
        AssocStr::FriendlyDocName => Some(entry.friendly_doc_name.clone()),
        AssocStr::FriendlyAppName => Some(entry.friendly_app_name.clone()),
        AssocStr::DefaultIcon => Some(entry.default_icon.clone()),
        AssocStr::ContentType => Some(entry.content_type.clone()),
        AssocStr::Command => entry
            .commands
            .get(&verb)
            .or_else(|| entry.commands.get("open"))
            .cloned(),
        AssocStr::Executable => {
            let cmd = entry
                .commands
                .get(&verb)
                .or_else(|| entry.commands.get("open"))?;
            Some(extract_executable_from_command(cmd))
        }
    }
}
