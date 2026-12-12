//! Windows 95, 98, and ME `CREG` binary registry parser (`SYSTEM.DAT`, `USER.DAT`, `CLASSES.DAT`)
//! and synthetic `CREG` builder for round-trip testing.
//!
//! Layout:
//! - `0x20`-byte `CREG` file header (`0x47455243`)
//! - `RGKN` key-node block (`0x4E4B4752`) with fixed `0x1C`-byte entries linking parent,
//!   first child, next sibling, and `(rgdb_block, record_id)`
//! - One or more `RGDB` data blocks (`0x42444752`) storing key names and typed values

use std::collections::{HashMap, HashSet};

use super::{RegValue, RegValueType, SetupError, SetupResult};

pub const CREG_SIGNATURE: u32 = 0x4745_5243; // 'CREG' little-endian
pub const RGKN_SIGNATURE: u32 = 0x4E4B_4752; // 'RGKN' little-endian
pub const RGDB_SIGNATURE: u32 = 0x4244_4752; // 'RGDB' little-endian
pub const CREG_NONE: u32 = 0xFFFF_FFFF;
pub const RGKN_OFFSET: usize = 0x20;
pub const RGKN_HEADER_SIZE: usize = 0x20;
pub const RGKN_ENTRY_SIZE: usize = 0x1C;
pub const RGDB_HEADER_SIZE: usize = 0x20;
pub const RGDB_RECORD_HEADER_SIZE: usize = 0x14;

/// Check whether a byte slice starts with a valid `CREG` signature and minimum length.
pub fn is_creg_hive(bytes: &[u8]) -> bool {
    bytes.len() >= 0x40 && read_u32_le(bytes, 0) == Some(CREG_SIGNATURE)
}

/// Mount role of a Windows 9x registry file name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CregMountRole {
    /// `SYSTEM.DAT` -> `HKLM` (and `SOFTWARE\Classes` -> `HKCR`).
    SystemDat,
    /// `USER.DAT` -> `HKU` (and `.DEFAULT` or first profile -> `HKCU`).
    UserDat,
    /// `CLASSES.DAT` (WinME) -> `HKLM\SOFTWARE\Classes` and `HKCR`.
    ClassesDat,
}

/// Determine how a Windows 9x CREG file mounts into the registry namespace.
pub fn resolve_creg_mount_role(file_name: &str) -> CregMountRole {
    let base = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file_name)
        .to_ascii_uppercase();
    if base.starts_with("USER") {
        CregMountRole::UserDat
    } else if base.starts_with("CLASSES") {
        CregMountRole::ClassesDat
    } else {
        CregMountRole::SystemDat
    }
}

/// Reference to a child key inside a `CregHive`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CregKeyRef {
    pub name: String,
    pub offset: u32,
}

/// Named registry value read from a `CregHive` key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CregValueEntry {
    pub name: String,
    pub value: RegValue,
}

#[derive(Debug, Clone)]
struct CregRecord {
    name: String,
    values_offset: usize,
    value_count: u16,
    end: usize,
}

/// Parsed Win9x `CREG` binary registry hive.
#[derive(Debug, Clone)]
pub struct CregHive {
    bytes: Vec<u8>,
    rgkn_offset: usize,
    root_offset: u32,
    /// `(block_no << 16) | id` -> indexed RGDB record metadata.
    records: HashMap<u32, CregRecord>,
}

impl CregHive {
    /// Parse a binary `CREG` hive (`SYSTEM.DAT`, `USER.DAT`, or `CLASSES.DAT`).
    pub fn parse(bytes: Vec<u8>) -> SetupResult<Self> {
        if !is_creg_hive(&bytes) {
            return Err(SetupError::InvalidFormat(
                "missing CREG signature or truncated header".to_string(),
            ));
        }
        let rgkn_offset = RGKN_OFFSET;
        if read_u32_le(&bytes, rgkn_offset) != Some(RGKN_SIGNATURE) {
            return Err(SetupError::InvalidFormat(
                "missing RGKN block at offset 0x20".to_string(),
            ));
        }
        let root_offset = read_u32_le(&bytes, rgkn_offset + 8).ok_or_else(|| {
            SetupError::InvalidFormat("truncated RGKN root key offset".to_string())
        })?;
        let records = index_rgdb_records(&bytes, rgkn_offset);
        Ok(Self {
            bytes,
            rgkn_offset,
            root_offset,
            records,
        })
    }

    /// Parse from a borrowed byte slice.
    pub fn from_slice(bytes: &[u8]) -> SetupResult<Self> {
        Self::parse(bytes.to_vec())
    }

    /// Root key entry offset relative to the `RGKN` block start.
    pub const fn root_offset(&self) -> u32 {
        self.root_offset
    }

    /// Number of indexed `RGDB` records in this hive.
    pub fn record_count(&self) -> usize {
        self.records.len()
    }

    fn record_for_entry(&self, entry_offset: u32) -> Option<&CregRecord> {
        let at = self.rgkn_offset.checked_add(entry_offset as usize)?;
        let id = read_u16_le(&self.bytes, at + 0x18)?;
        let block_no = read_u16_le(&self.bytes, at + 0x1A)?;
        if id == 0xFFFF {
            return None;
        }
        let key = ((block_no as u32) << 16) | (id as u32);
        self.records.get(&key)
    }

    /// Name of the key at `entry_offset`.
    pub fn key_name(&self, entry_offset: u32) -> Option<&str> {
        self.record_for_entry(entry_offset)
            .map(|r| r.name.as_str())
    }

    /// Parent entry offset of `entry_offset`, or `None` for the root key.
    pub fn parent_offset(&self, entry_offset: u32) -> Option<u32> {
        let at = self.rgkn_offset.checked_add(entry_offset as usize)?;
        let parent = read_u32_le(&self.bytes, at + 0x0C)?;
        if parent == CREG_NONE {
            None
        } else {
            Some(parent)
        }
    }

    /// Direct child subkeys of `entry_offset` following `RGKN` first-child/next-sibling links.
    pub fn children(&self, entry_offset: u32) -> Vec<CregKeyRef> {
        let mut out = Vec::new();
        let Some(at) = self.rgkn_offset.checked_add(entry_offset as usize) else {
            return out;
        };
        let mut child = read_u32_le(&self.bytes, at + 0x10).unwrap_or(CREG_NONE);
        let mut seen = HashSet::new();
        while child != CREG_NONE && seen.insert(child) {
            let Some(child_at) = self.rgkn_offset.checked_add(child as usize) else {
                break;
            };
            if child_at + RGKN_ENTRY_SIZE > self.bytes.len() {
                break;
            }
            if let Some(rec) = self.record_for_entry(child) {
                if !rec.name.is_empty() {
                    out.push(CregKeyRef {
                        name: rec.name.clone(),
                        offset: child,
                    });
                }
            }
            child = read_u32_le(&self.bytes, child_at + 0x14).unwrap_or(CREG_NONE);
        }
        out
    }

    /// All values stored on the key at `entry_offset`.
    pub fn values(&self, entry_offset: u32) -> Vec<CregValueEntry> {
        let Some(rec) = self.record_for_entry(entry_offset) else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(rec.value_count as usize);
        let mut off = rec.values_offset;
        for _ in 0..rec.value_count {
            if off + 0x0C > rec.end {
                break;
            }
            let Some(raw_type) = read_u32_le(&self.bytes, off) else {
                break;
            };
            let Some(name_len) = read_u16_le(&self.bytes, off + 8) else {
                break;
            };
            let Some(data_len) = read_u16_le(&self.bytes, off + 0x0A) else {
                break;
            };
            let data_at = off + 0x0C + (name_len as usize);
            let next_off = data_at + (data_len as usize);
            if next_off > rec.end {
                break;
            }
            let name = decode_ansi(&self.bytes[off + 0x0C..data_at]);
            let data = &self.bytes[data_at..next_off];
            out.push(CregValueEntry {
                name,
                value: decode_reg_value(raw_type, data),
            });
            off = next_off;
        }
        out
    }

    /// Case-insensitive path lookup from the hive root (supports `\` or `/` separators).
    /// An empty path returns `Some(self.root_offset())`.
    pub fn find_key(&self, path: &str) -> Option<u32> {
        let mut cur = self.root_offset;
        for part in path.split(['\\', '/']).filter(|s| !s.is_empty()) {
            let next = self
                .children(cur)
                .into_iter()
                .find(|c| c.name.eq_ignore_ascii_case(part))?;
            cur = next.offset;
        }
        Some(cur)
    }

    /// Case-insensitive value lookup by key path and value name (`""` for default value).
    pub fn read_value(&self, key_path: &str, value_name: &str) -> Option<RegValue> {
        let entry = self.find_key(key_path)?;
        self.values(entry)
            .into_iter()
            .find(|v| v.name.eq_ignore_ascii_case(value_name))
            .map(|v| v.value)
    }

    /// List direct subkey names under `key_path`.
    pub fn list_subkeys(&self, key_path: &str) -> Option<Vec<String>> {
        let entry = self.find_key(key_path)?;
        Some(self.children(entry).into_iter().map(|c| c.name).collect())
    }

    /// List all values under `key_path`.
    pub fn list_values(&self, key_path: &str) -> Option<Vec<CregValueEntry>> {
        let entry = self.find_key(key_path)?;
        Some(self.values(entry))
    }

    /// Depth-first traversal returning all key paths in the hive (excluding the anonymous root).
    pub fn walk_keys(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut stack: Vec<(u32, String)> = Vec::new();
        for child in self.children(self.root_offset).into_iter().rev() {
            stack.push((child.offset, child.name));
        }
        let mut visited = HashSet::new();
        while let Some((off, path)) = stack.pop() {
            if !visited.insert(off) {
                continue;
            }
            out.push(path.clone());
            for child in self.children(off).into_iter().rev() {
                stack.push((child.offset, format!("{path}\\{}", child.name)));
            }
        }
        out
    }
}

fn index_rgdb_records(bytes: &[u8], rgkn_offset: usize) -> HashMap<u32, CregRecord> {
    let mut map = HashMap::new();
    let rgkn_size = read_u32_le(bytes, rgkn_offset + 4).unwrap_or(0) as usize;
    let header_rgdb = read_u32_le(bytes, 0x08).unwrap_or(CREG_NONE);
    let min_rgdb = rgkn_offset.saturating_add(rgkn_size);
    let mut block = if header_rgdb == CREG_NONE || (header_rgdb as usize) < min_rgdb {
        min_rgdb
    } else {
        header_rgdb as usize
    };
    let block_count = read_u16_le(bytes, 0x10).unwrap_or(0) as usize;

    for _ in 0..block_count {
        if block + RGDB_HEADER_SIZE > bytes.len() {
            break;
        }
        if read_u32_le(bytes, block) != Some(RGDB_SIGNATURE) {
            break;
        }
        let Some(size_u32) = read_u32_le(bytes, block + 4) else {
            break;
        };
        if size_u32 == CREG_NONE || (size_u32 as usize) < RGDB_HEADER_SIZE {
            break;
        }
        let size = size_u32 as usize;
        let end = bytes.len().min(block.saturating_add(size));
        let mut off = block + RGDB_HEADER_SIZE;
        while off + RGDB_RECORD_HEADER_SIZE <= end {
            let Some(rec_size_u32) = read_u32_le(bytes, off) else {
                break;
            };
            let rec_size = rec_size_u32 as usize;
            if rec_size_u32 == CREG_NONE
                || rec_size < RGDB_RECORD_HEADER_SIZE
                || off + rec_size > end
            {
                break;
            }
            let id = read_u16_le(bytes, off + 4).unwrap_or(0xFFFF);
            let block_no = read_u16_le(bytes, off + 6).unwrap_or(0);
            if id != 0xFFFF {
                let name_len = read_u16_le(bytes, off + 0x0C).unwrap_or(0) as usize;
                let value_count = read_u16_le(bytes, off + 0x0E).unwrap_or(0);
                let name_start = off + RGDB_RECORD_HEADER_SIZE;
                let name_end = (name_start + name_len).min(off + rec_size);
                let name = decode_ansi(&bytes[name_start..name_end]);
                let key = ((block_no as u32) << 16) | (id as u32);
                map.insert(
                    key,
                    CregRecord {
                        name,
                        values_offset: name_end,
                        value_count,
                        end: off + rec_size,
                    },
                );
            }
            off += rec_size;
        }
        block = block.saturating_add(size);
    }
    map
}

fn decode_reg_value(raw_type: u32, data: &[u8]) -> RegValue {
    match RegValueType::from_u32(raw_type) {
        RegValueType::Sz => RegValue::Sz(decode_ansi(data)),
        RegValueType::ExpandSz => RegValue::ExpandSz(decode_ansi(data)),
        RegValueType::Dword if data.len() >= 4 => {
            RegValue::Dword(u32::from_le_bytes([data[0], data[1], data[2], data[3]]))
        }
        RegValueType::Qword if data.len() >= 8 => RegValue::Qword(u64::from_le_bytes([
            data[0], data[1], data[2], data[3], data[4], data[5], data[6], data[7],
        ])),
        RegValueType::MultiSz => {
            let items: Vec<String> = data
                .split(|&b| b == 0)
                .filter(|s| !s.is_empty())
                .map(decode_ansi)
                .collect();
            RegValue::MultiSz(items)
        }
        RegValueType::None => RegValue::None(data.to_vec()),
        _ => RegValue::Binary(data.to_vec()),
    }
}

fn decode_ansi(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len());
    for &b in bytes {
        if b == 0 {
            break;
        }
        s.push(b as char);
    }
    s
}

fn encode_ansi(s: &str) -> Vec<u8> {
    s.chars()
        .map(|c| {
            let code = c as u32;
            if code <= 0xFF { code as u8 } else { b'?' }
        })
        .collect()
}

fn read_u32_le(bytes: &[u8], off: usize) -> Option<u32> {
    let slice = bytes.get(off..off + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u16_le(bytes: &[u8], off: usize) -> Option<u16> {
    let slice = bytes.get(off..off + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

// ---------------------------------------------------------------------------
// Synthetic CREG builder

#[derive(Debug, Clone)]
struct BuilderKey {
    name: String,
    parent: Option<usize>,
    values: Vec<(String, RegValue)>,
}

/// Synthetic Win9x `CREG` binary hive builder for tests and fixture generation.
#[derive(Debug, Clone)]
pub struct CregBuilder {
    keys: Vec<BuilderKey>,
}

impl Default for CregBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl CregBuilder {
    /// Create a new builder initialized with the anonymous root key (index `0`).
    pub fn new() -> Self {
        Self {
            keys: vec![BuilderKey {
                name: String::new(),
                parent: None,
                values: Vec::new(),
            }],
        }
    }

    /// Add a child key under `parent` and return its key index.
    pub fn add_key(&mut self, parent: usize, name: impl Into<String>) -> usize {
        let idx = self.keys.len();
        self.keys.push(BuilderKey {
            name: name.into(),
            parent: Some(parent),
            values: Vec::new(),
        });
        idx
    }

    /// Create or reuse a nested key path (e.g. `"SOFTWARE\\Classes\\.avi"`), returning the leaf index.
    pub fn add_key_path(&mut self, path: &str) -> usize {
        let mut cur = 0usize;
        for part in path.split(['\\', '/']).filter(|s| !s.is_empty()) {
            if let Some(existing) = self
                .keys
                .iter()
                .enumerate()
                .find(|(_, k)| k.parent == Some(cur) && k.name.eq_ignore_ascii_case(part))
                .map(|(i, _)| i)
            {
                cur = existing;
            } else {
                cur = self.add_key(cur, part);
            }
        }
        cur
    }

    /// Attach a typed value to `key_idx`.
    pub fn set_value(&mut self, key_idx: usize, name: impl Into<String>, value: RegValue) -> &mut Self {
        if let Some(key) = self.keys.get_mut(key_idx) {
            key.values.push((name.into(), value));
        }
        self
    }

    pub fn set_sz(&mut self, key_idx: usize, name: impl Into<String>, value: impl Into<String>) -> &mut Self {
        self.set_value(key_idx, name, RegValue::Sz(value.into()))
    }

    pub fn set_expand_sz(
        &mut self,
        key_idx: usize,
        name: impl Into<String>,
        value: impl Into<String>,
    ) -> &mut Self {
        self.set_value(key_idx, name, RegValue::ExpandSz(value.into()))
    }

    pub fn set_dword(&mut self, key_idx: usize, name: impl Into<String>, value: u32) -> &mut Self {
        self.set_value(key_idx, name, RegValue::Dword(value))
    }

    pub fn set_binary(&mut self, key_idx: usize, name: impl Into<String>, value: Vec<u8>) -> &mut Self {
        self.set_value(key_idx, name, RegValue::Binary(value))
    }

    pub fn set_multi_sz(
        &mut self,
        key_idx: usize,
        name: impl Into<String>,
        values: Vec<String>,
    ) -> &mut Self {
        self.set_value(key_idx, name, RegValue::MultiSz(values))
    }

    /// Serialize the hive into a single-RGDB-block `CREG` binary buffer.
    pub fn build(&self) -> Vec<u8> {
        self.build_multi_block(self.keys.len().max(1))
    }

    /// Serialize the hive, splitting records across `RGDB` blocks of at most `max_records_per_block`.
    pub fn build_multi_block(&self, max_records_per_block: usize) -> Vec<u8> {
        let per_block = max_records_per_block.max(1);
        let rgkn_size = RGKN_HEADER_SIZE + self.keys.len() * RGKN_ENTRY_SIZE;
        let entry_off = |i: usize| -> u32 { (RGKN_HEADER_SIZE + i * RGKN_ENTRY_SIZE) as u32 };

        // Assign each key to (block_no, record_id) and serialize RGDB blocks.
        let mut assignments: Vec<(u16, u16)> = Vec::with_capacity(self.keys.len());
        let mut rgdb_blocks: Vec<Vec<u8>> = Vec::new();
        for (block_idx, chunk) in self.keys.chunks(per_block).enumerate() {
            let block_no = block_idx as u16;
            let mut body = Vec::new();
            for (local_idx, key) in chunk.iter().enumerate() {
                let rec_id = local_idx as u16;
                assignments.push((block_no, rec_id));

                let name_bytes = encode_ansi(&key.name);
                let mut val_bytes = Vec::new();
                for (vname, val) in &key.values {
                    let vn = encode_ansi(vname);
                    let (vtype, vdata) = encode_reg_value(val);
                    let mut entry = Vec::with_capacity(0x0C + vn.len() + vdata.len());
                    entry.extend_from_slice(&(vtype as u32).to_le_bytes());
                    entry.extend_from_slice(&0u32.to_le_bytes());
                    entry.extend_from_slice(&(vn.len() as u16).to_le_bytes());
                    entry.extend_from_slice(&(vdata.len() as u16).to_le_bytes());
                    entry.extend_from_slice(&vn);
                    entry.extend_from_slice(&vdata);
                    val_bytes.extend_from_slice(&entry);
                }

                let rec_size = (RGDB_RECORD_HEADER_SIZE + name_bytes.len() + val_bytes.len()) as u32;
                let mut rec = Vec::with_capacity(rec_size as usize);
                rec.extend_from_slice(&rec_size.to_le_bytes());
                rec.extend_from_slice(&rec_id.to_le_bytes());
                rec.extend_from_slice(&block_no.to_le_bytes());
                rec.extend_from_slice(&rec_size.to_le_bytes());
                rec.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
                rec.extend_from_slice(&(key.values.len() as u16).to_le_bytes());
                rec.extend_from_slice(&0u32.to_le_bytes());
                rec.extend_from_slice(&name_bytes);
                rec.extend_from_slice(&val_bytes);
                body.extend_from_slice(&rec);
            }

            let block_size = (RGDB_HEADER_SIZE + body.len()) as u32;
            let mut block = vec![0u8; RGDB_HEADER_SIZE];
            block[0..4].copy_from_slice(&RGDB_SIGNATURE.to_le_bytes());
            block[4..8].copy_from_slice(&block_size.to_le_bytes());
            block.extend_from_slice(&body);
            rgdb_blocks.push(block);
        }

        // Build RGKN block.
        let mut rgkn = vec![0u8; rgkn_size];
        rgkn[0..4].copy_from_slice(&RGKN_SIGNATURE.to_le_bytes());
        rgkn[4..8].copy_from_slice(&(rgkn_size as u32).to_le_bytes());
        rgkn[8..12].copy_from_slice(&entry_off(0).to_le_bytes());

        for (i, key) in self.keys.iter().enumerate() {
            let at = entry_off(i) as usize;
            let first_child = self
                .keys
                .iter()
                .enumerate()
                .find(|(_, k)| k.parent == Some(i))
                .map(|(j, _)| entry_off(j))
                .unwrap_or(CREG_NONE);

            let next_sibling = match key.parent {
                Some(p) => self
                    .keys
                    .iter()
                    .enumerate()
                    .skip(i + 1)
                    .find(|(_, k)| k.parent == Some(p))
                    .map(|(j, _)| entry_off(j))
                    .unwrap_or(CREG_NONE),
                None => CREG_NONE,
            };

            let parent_off = key.parent.map(entry_off).unwrap_or(CREG_NONE);
            let (block_no, rec_id) = assignments[i];

            rgkn[at + 0x0C..at + 0x10].copy_from_slice(&parent_off.to_le_bytes());
            rgkn[at + 0x10..at + 0x14].copy_from_slice(&first_child.to_le_bytes());
            rgkn[at + 0x14..at + 0x18].copy_from_slice(&next_sibling.to_le_bytes());
            rgkn[at + 0x18..at + 0x1A].copy_from_slice(&rec_id.to_le_bytes());
            rgkn[at + 0x1A..at + 0x1C].copy_from_slice(&block_no.to_le_bytes());
        }

        // Build CREG header.
        let mut header = vec![0u8; 0x20];
        header[0..4].copy_from_slice(&CREG_SIGNATURE.to_le_bytes());
        header[4..8].copy_from_slice(&0x0001_0000u32.to_le_bytes());
        header[8..12].copy_from_slice(&((0x20 + rgkn_size) as u32).to_le_bytes());
        header[0x10..0x12].copy_from_slice(&(rgdb_blocks.len() as u16).to_le_bytes());

        let mut out = Vec::with_capacity(
            header.len() + rgkn.len() + rgdb_blocks.iter().map(Vec::len).sum::<usize>(),
        );
        out.extend_from_slice(&header);
        out.extend_from_slice(&rgkn);
        for block in rgdb_blocks {
            out.extend_from_slice(&block);
        }
        out
    }
}

fn encode_reg_value(val: &RegValue) -> (RegValueType, Vec<u8>) {
    match val {
        RegValue::Sz(s) => {
            let mut b = encode_ansi(s);
            b.push(0);
            (RegValueType::Sz, b)
        }
        RegValue::ExpandSz(s) => {
            let mut b = encode_ansi(s);
            b.push(0);
            (RegValueType::ExpandSz, b)
        }
        RegValue::Dword(n) => (RegValueType::Dword, n.to_le_bytes().to_vec()),
        RegValue::Qword(n) => (RegValueType::Qword, n.to_le_bytes().to_vec()),
        RegValue::Binary(b) => (RegValueType::Binary, b.clone()),
        RegValue::None(b) => (RegValueType::None, b.clone()),
        RegValue::MultiSz(items) => {
            let mut b = Vec::new();
            for item in items {
                b.extend_from_slice(&encode_ansi(item));
                b.push(0);
            }
            b.push(0);
            (RegValueType::MultiSz, b)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creg_builder_and_parser_roundtrip_all_value_types() {
        let mut b = CregBuilder::new();
        let avi = b.add_key_path("SOFTWARE\\Classes\\.avi");
        b.set_sz(avi, "", "AVIFile")
            .set_sz(avi, "Content Type", "video/avi");

        let ccs = b.add_key_path("System\\CurrentControlSet\\Control");
        b.set_dword(ccs, "Flags", 0x0000_0007)
            .set_binary(ccs, "RawBlob", vec![0xDE, 0xAD, 0xBE, 0xEF])
            .set_expand_sz(ccs, "SysPath", "%SystemRoot%\\System")
            .set_multi_sz(
                ccs,
                "BootOrder",
                vec!["vmm32".to_string(), "ios".to_string()],
            );

        let bytes = b.build();
        assert!(is_creg_hive(&bytes));

        let hive = CregHive::parse(bytes).unwrap();
        assert_eq!(
            hive.list_subkeys("").unwrap(),
            vec!["SOFTWARE".to_string(), "System".to_string()]
        );

        // Case-insensitive path and value lookup.
        assert_eq!(
            hive.read_value("software\\classes\\.avi", ""),
            Some(RegValue::Sz("AVIFile".to_string()))
        );
        assert_eq!(
            hive.read_value("SOFTWARE/Classes/.AVI", "content type"),
            Some(RegValue::Sz("video/avi".to_string()))
        );
        assert_eq!(
            hive.read_value("system\\currentcontrolset\\control", "FLAGS"),
            Some(RegValue::Dword(7))
        );
        assert_eq!(
            hive.read_value("System\\CurrentControlSet\\Control", "RawBlob"),
            Some(RegValue::Binary(vec![0xDE, 0xAD, 0xBE, 0xEF]))
        );
        assert_eq!(
            hive.read_value("System\\CurrentControlSet\\Control", "SysPath"),
            Some(RegValue::ExpandSz("%SystemRoot%\\System".to_string()))
        );
        assert_eq!(
            hive.read_value("System\\CurrentControlSet\\Control", "BootOrder"),
            Some(RegValue::MultiSz(vec![
                "vmm32".to_string(),
                "ios".to_string()
            ]))
        );

        let walked = hive.walk_keys();
        assert!(walked.contains(&"SOFTWARE\\Classes\\.avi".to_string()));
        assert!(walked.contains(&"System\\CurrentControlSet\\Control".to_string()));
    }

    #[test]
    fn creg_multi_block_rgdb_parsing() {
        let mut b = CregBuilder::new();
        for i in 0..8 {
            let k = b.add_key_path(&format!("SOFTWARE\\App{i}"));
            b.set_dword(k, "Version", i as u32);
        }
        // Force 2 records per RGDB block to exercise multi-block indexing.
        let bytes = b.build_multi_block(2);
        let hive = CregHive::parse(bytes).unwrap();
        for i in 0..8 {
            assert_eq!(
                hive.read_value(&format!("software\\app{i}"), "version"),
                Some(RegValue::Dword(i as u32))
            );
        }
    }

    #[test]
    fn creg_invalid_signature_and_mount_roles() {
        assert!(!is_creg_hive(b"regf\0\0\0\0"));
        assert!(CregHive::from_slice(b"not a creg hive").is_err());

        assert_eq!(
            resolve_creg_mount_role("C:\\WINDOWS\\SYSTEM.DAT"),
            CregMountRole::SystemDat
        );
        assert_eq!(
            resolve_creg_mount_role("/prefix/USER.DAT"),
            CregMountRole::UserDat
        );
        assert_eq!(
            resolve_creg_mount_role("CLASSES.DAT"),
            CregMountRole::ClassesDat
        );
    }
}
