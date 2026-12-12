//! Windows Registry Hive (`regf` / `hbin`) binary parser, writer, and in-place/append patcher.
//!
//! Provides parity with `src/dos/hivePatch.ts`, `src/dos/hiveWrite.ts`, and `src/dos/ntBootHive.ts`:
//! - `regf` base block header checksum calculation and verification.
//! - `nk` (key), `vk` (value), `sk` (security), `lf`/`lh`/`li`/`ri` subkey lists, and `db` big-data cells.
//! - Best-fit free-cell allocation with neighbor coalescing and automatic `hbin` extension.
//! - `get_value`, `set_value`, `delete_value`, `create_key`, `list_subkeys`, `list_values`,
//!   and `to_bytes()` producing valid NT registry hives.

use std::cmp::Ordering;
use std::collections::BTreeSet;

use crate::fs::{FsError, FsResult};

const HBIN_START: usize = 0x1000;
const HBIN_UNIT: usize = 0x1000;
const REGF_SIG: u32 = 0x6667_6572; // "regf"
const HBIN_SIG: u32 = 0x6E69_6268; // "hbin"
const MAX_SINGLE_DATA: usize = 16344;
const DB_SEGMENT_MAX: usize = 16344;
const NIL_CELL: u32 = 0xFFFF_FFFF;

pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_DWORD_BIG_ENDIAN: u32 = 5;
pub const REG_LINK: u32 = 6;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_QWORD: u32 = 11;

/// Recorded byte-range edit for overlay patching (parity with `HiveEdit` in `hivePatch.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HiveEdit {
    pub offset: usize,
    pub length: usize,
    pub note: String,
}

/// A registry value read from a hive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegValue {
    pub name: String,
    pub value_type: u32,
    pub data: Vec<u8>,
}

impl RegValue {
    pub fn as_dword(&self) -> Option<u32> {
        if self.data.len() < 4 {
            return None;
        }
        Some(read_u32(&self.data, 0))
    }

    pub fn as_qword(&self) -> Option<u64> {
        if self.data.len() < 8 {
            return None;
        }
        Some(u64::from_le_bytes(self.data[0..8].try_into().ok()?))
    }

    pub fn as_string(&self) -> Option<String> {
        if self.value_type != REG_SZ && self.value_type != REG_EXPAND_SZ && self.value_type != REG_MULTI_SZ {
            return None;
        }
        let mut units = Vec::with_capacity(self.data.len() / 2);
        let mut i = 0;
        while i + 1 < self.data.len() {
            let c = read_u16(&self.data, i);
            if c == 0 {
                break;
            }
            units.push(c);
            i += 2;
        }
        Some(String::from_utf16_lossy(&units))
    }

    pub fn as_multi_sz(&self) -> Vec<String> {
        if self.value_type != REG_MULTI_SZ {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut cur = Vec::new();
        let mut i = 0;
        while i + 1 < self.data.len() {
            let c = read_u16(&self.data, i);
            if c == 0 {
                if cur.is_empty() {
                    break;
                }
                out.push(String::from_utf16_lossy(&cur));
                cur.clear();
            } else {
                cur.push(c);
            }
            i += 2;
        }
        if !cur.is_empty() {
            out.push(String::from_utf16_lossy(&cur));
        }
        out
    }
}

/// Computes the `regf` base block checksum (XOR of the first 127 dwords, with `0 -> 1` and `0xffffffff -> 0xfffffffe`).
pub fn base_block_checksum(bytes: &[u8]) -> u32 {
    let mut x = 0u32;
    let limit = 0x1FCusize.min(bytes.len() & !3);
    let mut o = 0usize;
    while o < limit {
        x ^= read_u32(bytes, o);
        o += 4;
    }
    match x {
        0xFFFF_FFFF => 0xFFFF_FFFE,
        0 => 1,
        v => v,
    }
}

/// Computes the Windows `lh` leaf hash: `h = h * 37 + upcase(c)` over UTF-16 code units.
pub fn lh_hash(name: &str) -> u32 {
    let mut h = 0u32;
    for ch in name.to_uppercase().encode_utf16() {
        h = h.wrapping_mul(37).wrapping_add(ch as u32);
    }
    h
}

/// Encodes a string as NUL-terminated UTF-16LE bytes.
pub fn encode_utf16z(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity((s.len() + 1) * 2);
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// Encodes a list of strings as a `REG_MULTI_SZ` UTF-16LE buffer (double-NUL terminated).
pub fn encode_multi_sz(items: &[&str]) -> Vec<u8> {
    let mut out = Vec::new();
    for item in items {
        for u in item.encode_utf16() {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out.extend_from_slice(&0u16.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// In-memory Windows Registry Hive (`regf` / `hbin`) supporting read, write, and in-place patching.
pub struct RegistryHive {
    bytes: Vec<u8>,
    edits: Vec<HiveEdit>,
    /// Fixed deterministic FILETIME used when stamping modified keys (avoids wall-clock dependency on wasm32).
    timestamp: u64,
}

#[derive(Debug, Clone)]
struct VkMeta {
    name: String,
    cell: u32,
    value_type: u32,
    size: usize,
    inline: bool,
}

impl RegistryHive {
    /// Parses an existing `regf` hive buffer.
    pub fn from_bytes(bytes: Vec<u8>) -> FsResult<Self> {
        if bytes.len() < HBIN_START + 0x20 || read_u32(&bytes, 0) != REGF_SIG {
            return Err(FsError::InvalidFormat("missing regf hive signature".into()));
        }
        let data_len = read_u32(&bytes, 0x28) as usize;
        if data_len == 0 || data_len % HBIN_UNIT != 0 || HBIN_START + data_len > bytes.len() {
            return Err(FsError::InvalidFormat("invalid regf data length".into()));
        }
        Ok(Self {
            bytes,
            edits: Vec::new(),
            // 2026-01-01T00:00:00Z in Windows FILETIME (100ns intervals since 1601-01-01)
            timestamp: 134_117_088_000_000_000,
        })
    }

    /// Creates a new valid empty NT registry hive (version 1.5) with a root `nk` key.
    pub fn new_empty(root_name: &str) -> Self {
        let mut bytes = vec![0u8; HBIN_START + HBIN_UNIT];
        // regf header
        write_u32(&mut bytes, 0x00, REGF_SIG);
        write_u32(&mut bytes, 0x04, 1); // seq1
        write_u32(&mut bytes, 0x08, 1); // seq2 (clean)
        write_u64(&mut bytes, 0x0C, 134_117_088_000_000_000);
        write_u32(&mut bytes, 0x14, 1); // major version 1
        write_u32(&mut bytes, 0x18, 5); // minor version 5 (lh subkey lists)
        write_u32(&mut bytes, 0x1C, 0); // type = primary
        write_u32(&mut bytes, 0x20, 1); // format = direct memory load
        write_u32(&mut bytes, 0x24, 0x20); // root cell offset inside first hbin
        write_u32(&mut bytes, 0x28, HBIN_UNIT as u32); // data length
        write_u32(&mut bytes, 0x2C, 1); // clustering factor

        // First hbin at 0x1000
        write_u32(&mut bytes, HBIN_START, HBIN_SIG);
        write_u32(&mut bytes, HBIN_START + 4, 0); // relative offset
        write_u32(&mut bytes, HBIN_START + 8, HBIN_UNIT as u32);

        // Root nk cell at cell offset 0x20
        let name_bytes = root_name.as_bytes();
        let nk_payload_len = 0x4C + name_bytes.len();
        let nk_cell_len = (nk_payload_len + 4 + 7) & !7;
        let nk_cell_abs = HBIN_START + 0x20;
        write_i32(&mut bytes, nk_cell_abs, -(nk_cell_len as i32));
        let nk = nk_cell_abs + 4;
        bytes[nk] = b'n';
        bytes[nk + 1] = b'k';
        write_u16(&mut bytes, nk + 2, 0x2C); // KEY_HIVE_ENTRY (0x04) | KEY_NO_DELETE (0x08) | KEY_COMP_NAME (0x20)
        write_u64(&mut bytes, nk + 4, 134_117_088_000_000_000);
        write_u32(&mut bytes, nk + 0x10, NIL_CELL); // parent
        write_u32(&mut bytes, nk + 0x1C, NIL_CELL); // subkey list
        write_u32(&mut bytes, nk + 0x20, NIL_CELL); // volatile subkey list
        write_u32(&mut bytes, nk + 0x28, NIL_CELL); // value list
        write_u32(&mut bytes, nk + 0x2C, NIL_CELL); // security cell
        write_u32(&mut bytes, nk + 0x30, NIL_CELL); // class cell
        write_u16(&mut bytes, nk + 0x48, name_bytes.len() as u16);
        bytes[nk + 0x4C..nk + 0x4C + name_bytes.len()].copy_from_slice(name_bytes);

        // Remainder of hbin is one free cell
        let free_off = nk_cell_abs + nk_cell_len;
        let free_len = (HBIN_START + HBIN_UNIT) - free_off;
        write_i32(&mut bytes, free_off, free_len as i32);

        let csum = base_block_checksum(&bytes);
        write_u32(&mut bytes, 0x1FC, csum);

        Self {
            bytes,
            edits: Vec::new(),
            timestamp: 134_117_088_000_000_000,
        }
    }

    /// Returns true if sequence numbers match (hive is clean).
    pub fn is_clean(&self) -> bool {
        read_u32(&self.bytes, 4) == read_u32(&self.bytes, 8)
    }

    /// Verifies the `regf` base block header checksum.
    pub fn verify_checksum(&self) -> bool {
        read_u32(&self.bytes, 0x1FC) == base_block_checksum(&self.bytes)
    }

    /// Recomputes and writes the `regf` base block checksum.
    pub fn update_checksum(&mut self) {
        let csum = base_block_checksum(&self.bytes);
        write_u32(&mut self.bytes, 0x1FC, csum);
        self.touch(0x1FC, 4, "base block checksum");
    }

    pub fn root_cell(&self) -> u32 {
        read_u32(&self.bytes, 0x24)
    }

    pub fn data_length(&self) -> usize {
        read_u32(&self.bytes, 0x28) as usize
    }

    pub fn minor_version(&self) -> u32 {
        read_u32(&self.bytes, 0x18)
    }

    pub fn edits(&self) -> &[HiveEdit] {
        &self.edits
    }

    /// Returns the serialized NT registry hive bytes with a valid base block checksum.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = self.bytes.clone();
        let csum = base_block_checksum(&out);
        write_u32(&mut out, 0x1FC, csum);
        out
    }

    fn cell_abs(&self, cell: u32) -> FsResult<usize> {
        let abs = HBIN_START
            .checked_add(cell as usize)
            .ok_or_else(|| FsError::InvalidFormat("hive cell offset overflow".into()))?;
        if abs + 8 > self.bytes.len() {
            return Err(FsError::InvalidFormat(format!(
                "hive cell 0x{:x} out of range",
                cell
            )));
        }
        Ok(abs)
    }

    fn payload(&self, cell: u32) -> FsResult<usize> {
        Ok(self.cell_abs(cell)? + 4)
    }

    fn cell_alloc_size(&self, cell: u32) -> FsResult<usize> {
        let abs = self.cell_abs(cell)?;
        let raw = read_i32(&self.bytes, abs);
        if raw >= 0 {
            return Err(FsError::InvalidFormat(format!(
                "cell 0x{:x} is not allocated",
                cell
            )));
        }
        Ok((-raw) as usize)
    }

    fn touch(&mut self, offset: usize, length: usize, note: impl Into<String>) {
        self.edits.push(HiveEdit {
            offset,
            length,
            note: note.into(),
        });
    }

    fn stamp_key(&mut self, key_cell: u32) -> FsResult<()> {
        let nk = self.payload(key_cell)?;
        write_u64(&mut self.bytes, nk + 4, self.timestamp);
        self.touch(nk + 4, 8, "key timestamp");
        Ok(())
    }

    fn all_cells(&self) -> FsResult<Vec<(u32, i32)>> {
        let mut out = Vec::new();
        let end = HBIN_START + self.data_length();
        let mut hb = HBIN_START;
        while hb < end {
            if hb + 0x20 > self.bytes.len() || read_u32(&self.bytes, hb) != HBIN_SIG {
                return Err(FsError::InvalidFormat(format!("missing hbin at 0x{:x}", hb)));
            }
            let size = read_u32(&self.bytes, hb + 8) as usize;
            if size < HBIN_UNIT || size % HBIN_UNIT != 0 || hb + size > end {
                return Err(FsError::InvalidFormat(format!(
                    "bad hbin size at 0x{:x}",
                    hb
                )));
            }
            let mut c = hb + 0x20;
            while c < hb + size {
                let s = read_i32(&self.bytes, c);
                let len = s.unsigned_abs() as usize;
                if len < 8 || len % 8 != 0 || c + len > hb + size {
                    return Err(FsError::InvalidFormat(format!(
                        "bad cell at 0x{:x}",
                        c - HBIN_START
                    )));
                }
                out.push(((c - HBIN_START) as u32, s));
                c += len;
            }
            hb += size;
        }
        Ok(out)
    }

    fn append_hbin(&mut self, need: usize) -> u32 {
        let size = ((need + 0x20 + HBIN_UNIT - 1) / HBIN_UNIT) * HBIN_UNIT;
        let rel = self.data_length();
        let hb = HBIN_START + rel;
        if hb + size > self.bytes.len() {
            self.bytes.resize(hb + size, 0);
        } else {
            self.bytes[hb..hb + size].fill(0);
        }
        write_u32(&mut self.bytes, hb, HBIN_SIG);
        write_u32(&mut self.bytes, hb + 4, rel as u32);
        write_u32(&mut self.bytes, hb + 8, size as u32);
        write_i32(&mut self.bytes, hb + 0x20, (size - 0x20) as i32);
        self.touch(hb, size, format!("new hbin at 0x{:x}", rel));
        write_u32(&mut self.bytes, 0x28, (rel + size) as u32);
        let csum = base_block_checksum(&self.bytes);
        write_u32(&mut self.bytes, 0x1FC, csum);
        self.touch(0, 0x200, "base block data length and checksum");
        (rel + 0x20) as u32
    }

    fn alloc_cell(&mut self, payload_bytes: usize) -> FsResult<u32> {
        let need = (payload_bytes + 4 + 7) & !7;
        let cells = self.all_cells()?;
        let mut found: Option<(u32, usize)> = None;
        for (cell, s) in cells {
            if s > 0 && (s as usize) >= need {
                let su = s as usize;
                if found.map(|(_, fs)| su < fs).unwrap_or(true) {
                    found = Some((cell, su));
                    if su == need {
                        break;
                    }
                }
            }
        }
        let (cell, found_size) = match found {
            Some(pair) => pair,
            None => {
                let c = self.append_hbin(need);
                let sz = read_i32(&self.bytes, HBIN_START + c as usize) as usize;
                (c, sz)
            }
        };
        let o = HBIN_START + cell as usize;
        let take = if found_size - need >= 16 {
            need
        } else {
            found_size
        };
        if take < found_size {
            write_i32(&mut self.bytes, o + take, (found_size - take) as i32);
            self.touch(o + take, 4, "free cell split");
        }
        self.bytes[o + 4..o + take].fill(0);
        write_i32(&mut self.bytes, o, -(take as i32));
        self.touch(o, take, format!("alloc {} bytes", take));
        Ok(cell)
    }

    fn free_cell(&mut self, cell: u32) -> FsResult<()> {
        let target = self.cell_abs(cell)?;
        let end = HBIN_START + self.data_length();
        let mut prev: Option<(usize, i32)> = None;
        let mut hb_end = 0usize;
        let mut hb = HBIN_START;
        while hb < end {
            let hb_size = read_u32(&self.bytes, hb + 8) as usize;
            if target >= hb && target < hb + hb_size {
                hb_end = hb + hb_size;
                let mut c = hb + 0x20;
                while c < target {
                    let s = read_i32(&self.bytes, c);
                    prev = Some((c, s));
                    c += s.unsigned_abs() as usize;
                }
                break;
            }
            hb += hb_size;
        }
        let raw = read_i32(&self.bytes, target);
        if raw >= 0 {
            return Err(FsError::InvalidFormat(format!(
                "cell 0x{:x} is not allocated",
                cell
            )));
        }
        let mut start = target;
        let mut size = (-raw) as usize;
        let next = start + size;
        if next < hb_end {
            let ns = read_i32(&self.bytes, next);
            if ns > 0 {
                size += ns as usize;
            }
        }
        if let Some((pc, ps)) = prev {
            if ps > 0 && pc + (ps as usize) == start {
                start = pc;
                size += ps as usize;
            }
        }
        write_i32(&mut self.bytes, start, size as i32);
        self.touch(start, 4, "free cell");
        Ok(())
    }

    fn grow_cell(&mut self, cell: u32, payload_bytes: usize, old_bytes: usize) -> FsResult<u32> {
        if cell != NIL_CELL && self.cell_alloc_size(cell)? - 4 >= payload_bytes {
            return Ok(cell);
        }
        let fresh = self.alloc_cell(payload_bytes)?;
        if cell != NIL_CELL {
            let src = self.payload(cell)?;
            let dst = self.payload(fresh)?;
            let copy_len = old_bytes.min(payload_bytes);
            self.bytes.copy_within(src..src + copy_len, dst);
            self.free_cell(cell)?;
        }
        Ok(fresh)
    }

    fn key_name(&self, key_cell: u32) -> FsResult<String> {
        let nk = self.payload(key_cell)?;
        let flags = read_u16(&self.bytes, nk + 2);
        let len = read_u16(&self.bytes, nk + 0x48) as usize;
        if (flags & 0x20) != 0 {
            Ok(self.bytes[nk + 0x4C..nk + 0x4C + len]
                .iter()
                .map(|&b| b as char)
                .collect())
        } else {
            let mut u16s = Vec::with_capacity(len / 2);
            let mut i = 0;
            while i + 1 < len {
                u16s.push(read_u16(&self.bytes, nk + 0x4C + i));
                i += 2;
            }
            Ok(String::from_utf16_lossy(&u16s))
        }
    }

    fn collect_subkey_cells(&self, list_cell: u32, out: &mut Vec<u32>, depth: usize) -> FsResult<()> {
        if list_cell == NIL_CELL || depth > 4 {
            return Ok(());
        }
        let p = self.payload(list_cell)?;
        let sig = [self.bytes[p], self.bytes[p + 1]];
        let n = read_u16(&self.bytes, p + 2) as usize;
        match &sig {
            b"lf" | b"lh" => {
                for i in 0..n {
                    out.push(read_u32(&self.bytes, p + 4 + i * 8));
                }
            }
            b"li" => {
                for i in 0..n {
                    out.push(read_u32(&self.bytes, p + 4 + i * 4));
                }
            }
            b"ri" => {
                for i in 0..n {
                    let child = read_u32(&self.bytes, p + 4 + i * 4);
                    self.collect_subkey_cells(child, out, depth + 1)?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn subkey_entries(&self, key_cell: u32) -> FsResult<Vec<(String, u32)>> {
        let nk = self.payload(key_cell)?;
        let count = read_u32(&self.bytes, nk + 0x14);
        let list = read_u32(&self.bytes, nk + 0x1C);
        if count == 0 || list == NIL_CELL {
            return Ok(Vec::new());
        }
        let mut cells = Vec::with_capacity(count as usize);
        self.collect_subkey_cells(list, &mut cells, 0)?;
        let mut out = Vec::with_capacity(cells.len());
        for c in cells {
            out.push((self.key_name(c)?, c));
        }
        Ok(out)
    }

    /// Finds a key cell by path relative to the hive root (e.g. `"ControlSet001\\Services\\Disk"`).
    pub fn find_key(&self, path: &str) -> FsResult<Option<u32>> {
        let mut cell = self.root_cell();
        for part in split_key_path(path) {
            let want = part.to_lowercase();
            let subs = self.subkey_entries(cell)?;
            match subs.into_iter().find(|(n, _)| n.to_lowercase() == want) {
                Some((_, next)) => cell = next,
                None => return Ok(None),
            }
        }
        Ok(Some(cell))
    }

    /// Lists the names of all direct subkeys under `key_path`.
    pub fn list_subkeys(&self, key_path: &str) -> FsResult<Vec<String>> {
        let cell = self
            .find_key(key_path)?
            .ok_or_else(|| FsError::NotFound(key_path.to_string()))?;
        Ok(self
            .subkey_entries(cell)?
            .into_iter()
            .map(|(n, _)| n)
            .collect())
    }

    fn value_metas(&self, key_cell: u32) -> FsResult<Vec<VkMeta>> {
        let nk = self.payload(key_cell)?;
        let count = read_u32(&self.bytes, nk + 0x24) as usize;
        let list = read_u32(&self.bytes, nk + 0x28);
        if count == 0 || list == NIL_CELL {
            return Ok(Vec::new());
        }
        let lp = self.payload(list)?;
        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            let cell = read_u32(&self.bytes, lp + i * 4);
            let vk = self.payload(cell)?;
            if self.bytes[vk] != b'v' || self.bytes[vk + 1] != b'k' {
                continue;
            }
            let name_len = read_u16(&self.bytes, vk + 2) as usize;
            let raw_size = read_u32(&self.bytes, vk + 4);
            let value_type = read_u32(&self.bytes, vk + 0x0C);
            let flags = read_u16(&self.bytes, vk + 0x10);
            let name = if (flags & 1) != 0 {
                self.bytes[vk + 0x14..vk + 0x14 + name_len]
                    .iter()
                    .map(|&b| b as char)
                    .collect()
            } else {
                let mut u16s = Vec::with_capacity(name_len / 2);
                let mut j = 0;
                while j + 1 < name_len {
                    u16s.push(read_u16(&self.bytes, vk + 0x14 + j));
                    j += 2;
                }
                String::from_utf16_lossy(&u16s)
            };
            out.push(VkMeta {
                name,
                cell,
                value_type,
                size: (raw_size & 0x7FFF_FFFF) as usize,
                inline: (raw_size & 0x8000_0000) != 0,
            });
        }
        Ok(out)
    }

    /// Lists the names of all values stored directly under `key_path`.
    pub fn list_values(&self, key_path: &str) -> FsResult<Vec<String>> {
        let cell = self
            .find_key(key_path)?
            .ok_or_else(|| FsError::NotFound(key_path.to_string()))?;
        Ok(self.value_metas(cell)?.into_iter().map(|v| v.name).collect())
    }

    fn read_value_bytes(&self, meta: &VkMeta) -> FsResult<Vec<u8>> {
        let vk = self.payload(meta.cell)?;
        if meta.inline {
            let n = meta.size.min(4);
            return Ok(self.bytes[vk + 8..vk + 8 + n].to_vec());
        }
        if meta.size == 0 {
            return Ok(Vec::new());
        }
        let data_cell = read_u32(&self.bytes, vk + 8);
        let dp = self.payload(data_cell)?;
        // Handle big-data (`db`) cell for values > 16344 bytes
        if meta.size > MAX_SINGLE_DATA && self.bytes[dp] == b'd' && self.bytes[dp + 1] == b'b' {
            let count = read_u16(&self.bytes, dp + 2) as usize;
            let list_cell = read_u32(&self.bytes, dp + 4);
            let lp = self.payload(list_cell)?;
            let mut out = Vec::with_capacity(meta.size);
            let mut remaining = meta.size;
            for i in 0..count {
                if remaining == 0 {
                    break;
                }
                let seg_cell = read_u32(&self.bytes, lp + i * 4);
                let sp = self.payload(seg_cell)?;
                let seg_cap = self.cell_alloc_size(seg_cell)? - 4;
                let take = remaining.min(DB_SEGMENT_MAX).min(seg_cap);
                out.extend_from_slice(&self.bytes[sp..sp + take]);
                remaining -= take;
            }
            return Ok(out);
        }
        Ok(self.bytes[dp..dp + meta.size].to_vec())
    }

    /// Reads a registry value (including `db` big-data cells) under `key_path`.
    pub fn get_value(&self, key_path: &str, value_name: &str) -> FsResult<Option<RegValue>> {
        let Some(key_cell) = self.find_key(key_path)? else {
            return Ok(None);
        };
        let want = value_name.to_lowercase();
        let Some(meta) = self
            .value_metas(key_cell)?
            .into_iter()
            .find(|v| v.name.to_lowercase() == want)
        else {
            return Ok(None);
        };
        let data = self.read_value_bytes(&meta)?;
        Ok(Some(RegValue {
            name: meta.name,
            value_type: meta.value_type,
            data,
        }))
    }

    pub fn get_dword(&self, key_path: &str, value_name: &str) -> FsResult<Option<u32>> {
        Ok(self
            .get_value(key_path, value_name)?
            .filter(|v| v.value_type == REG_DWORD)
            .and_then(|v| v.as_dword()))
    }

    pub fn get_string(&self, key_path: &str, value_name: &str) -> FsResult<Option<String>> {
        Ok(self
            .get_value(key_path, value_name)?
            .and_then(|v| v.as_string()))
    }

    /// Returns the active control set name (`Select\Current`, e.g. `"ControlSet001"`).
    pub fn current_control_set(&self) -> FsResult<String> {
        let cur = self.get_dword("Select", "Current")?.unwrap_or(1);
        Ok(format!("ControlSet{:03}", cur))
    }

    /// Creates `path` (and any missing parent keys), returning the key cell offset.
    pub fn create_key(&mut self, path: &str) -> FsResult<u32> {
        let mut cell = self.root_cell();
        for part in split_key_path(path) {
            let want = part.to_lowercase();
            let existing = self
                .subkey_entries(cell)?
                .into_iter()
                .find(|(n, _)| n.to_lowercase() == want)
                .map(|(_, c)| c);
            cell = match existing {
                Some(c) => c,
                None => self.create_child_key(cell, part)?,
            };
        }
        Ok(cell)
    }

    fn create_child_key(&mut self, parent: u32, name: &str) -> FsResult<u32> {
        if name.is_empty() || name.len() > 255 {
            return Err(FsError::InvalidPath(name.to_string()));
        }
        let latin = name.chars().all(|c| (c as u32) <= 0xFF);
        let name_bytes = if latin { name.len() } else { name.len() * 2 };
        let cell = self.alloc_cell(0x4C + name_bytes)?;
        let nk = self.payload(cell)?;
        let pk = self.payload(parent)?;
        let sk = read_u32(&self.bytes, pk + 0x2C);

        self.bytes[nk] = b'n';
        self.bytes[nk + 1] = b'k';
        write_u16(&mut self.bytes, nk + 2, if latin { 0x20 } else { 0x00 });
        write_u64(&mut self.bytes, nk + 4, self.timestamp);
        write_u32(&mut self.bytes, nk + 0x10, parent);
        write_u32(&mut self.bytes, nk + 0x1C, NIL_CELL);
        write_u32(&mut self.bytes, nk + 0x20, NIL_CELL);
        write_u32(&mut self.bytes, nk + 0x28, NIL_CELL);
        write_u32(&mut self.bytes, nk + 0x2C, sk);
        write_u32(&mut self.bytes, nk + 0x30, NIL_CELL);
        write_u16(&mut self.bytes, nk + 0x48, name_bytes as u16);
        if latin {
            for (i, ch) in name.chars().enumerate() {
                self.bytes[nk + 0x4C + i] = ch as u8;
            }
        } else {
            for (i, u) in name.encode_utf16().enumerate() {
                write_u16(&mut self.bytes, nk + 0x4C + i * 2, u);
            }
        }
        self.touch(nk, 0x4C + name_bytes, format!("key {}", name));

        if sk != NIL_CELL {
            let sp = self.payload(sk)?;
            if self.bytes[sp] == b's' && self.bytes[sp + 1] == b'k' {
                let rc = read_u32(&self.bytes, sp + 0x0C);
                write_u32(&mut self.bytes, sp + 0x0C, rc + 1);
                self.touch(sp + 0x0C, 4, "sk reference count");
            }
        }

        self.insert_subkey(parent, cell, name)?;
        Ok(cell)
    }

    fn list_sig(&self, cell: u32) -> FsResult<[u8; 2]> {
        let p = self.payload(cell)?;
        Ok([self.bytes[p], self.bytes[p + 1]])
    }

    fn leaf_names(&self, leaf: u32) -> FsResult<Vec<String>> {
        let p = self.payload(leaf)?;
        let sig = [self.bytes[p], self.bytes[p + 1]];
        let n = read_u16(&self.bytes, p + 2) as usize;
        let stride = if &sig == b"li" { 4 } else { 8 };
        let mut out = Vec::with_capacity(n);
        for i in 0..n {
            let sub = read_u32(&self.bytes, p + 4 + i * stride);
            out.push(self.key_name(sub)?);
        }
        Ok(out)
    }

    fn encode_leaf_entry(sig: &[u8; 2], cell: u32, name: &str) -> Vec<u8> {
        if sig == b"li" {
            cell.to_le_bytes().to_vec()
        } else {
            let mut e = vec![0u8; 8];
            write_u32(&mut e, 0, cell);
            if sig == b"lh" {
                write_u32(&mut e, 4, lh_hash(name));
            } else if sig == b"lf" {
                for (i, b) in name.bytes().take(4).enumerate() {
                    e[4 + i] = b;
                }
            }
            e
        }
    }

    fn leaf_insert(&mut self, leaf: u32, sub: u32, name: &str) -> FsResult<u32> {
        let sig = self.list_sig(leaf)?;
        let stride = if &sig == b"li" { 4 } else { 8 };
        let p = self.payload(leaf)?;
        let n = read_u16(&self.bytes, p + 2) as usize;
        let names = self.leaf_names(leaf)?;
        let at = names
            .iter()
            .position(|x| compare_reg_names(name, x) == Ordering::Less)
            .unwrap_or(n);
        let grown = self.grow_cell(leaf, 4 + (n + 1) * stride, 4 + n * stride)?;
        let g = self.payload(grown)?;
        if at < n {
            self.bytes
                .copy_within(g + 4 + at * stride..g + 4 + n * stride, g + 4 + (at + 1) * stride);
        }
        let entry = Self::encode_leaf_entry(&sig, sub, name);
        self.bytes[g + 4 + at * stride..g + 4 + at * stride + stride].copy_from_slice(&entry);
        write_u16(&mut self.bytes, g + 2, (n + 1) as u16);
        self.touch(g, 4 + (n + 1) * stride, format!("subkey list +{}", name));
        Ok(grown)
    }

    fn insert_subkey(&mut self, parent: u32, sub: u32, name: &str) -> FsResult<()> {
        let pk = self.payload(parent)?;
        let count = read_u32(&self.bytes, pk + 0x14);
        let list = read_u32(&self.bytes, pk + 0x1C);
        let new_list = if count == 0 || list == NIL_CELL {
            let sig: [u8; 2] = if self.minor_version() >= 5 {
                *b"lh"
            } else if self.minor_version() >= 3 {
                *b"lf"
            } else {
                *b"li"
            };
            let stride = if &sig == b"li" { 4 } else { 8 };
            let nl = self.alloc_cell(4 + stride)?;
            let p = self.payload(nl)?;
            self.bytes[p] = sig[0];
            self.bytes[p + 1] = sig[1];
            write_u16(&mut self.bytes, p + 2, 1);
            let entry = Self::encode_leaf_entry(&sig, sub, name);
            self.bytes[p + 4..p + 4 + stride].copy_from_slice(&entry);
            self.touch(p, 4 + stride, format!("subkey list {}", name));
            nl
        } else if &self.list_sig(list)? == b"ri" {
            let p = self.payload(list)?;
            let n = read_u16(&self.bytes, p + 2) as usize;
            let mut pick = n.saturating_sub(1);
            for i in 0..n {
                let leaf_cell = read_u32(&self.bytes, p + 4 + i * 4);
                let names = self.leaf_names(leaf_cell)?;
                if let Some(last) = names.last() {
                    if compare_reg_names(name, last) != Ordering::Greater {
                        pick = i;
                        break;
                    }
                }
            }
            let leaf = read_u32(&self.bytes, p + 4 + pick * 4);
            let moved = self.leaf_insert(leaf, sub, name)?;
            if moved != leaf {
                let p2 = self.payload(list)?;
                write_u32(&mut self.bytes, p2 + 4 + pick * 4, moved);
                self.touch(p2 + 4 + pick * 4, 4, "ri leaf pointer");
            }
            list
        } else {
            self.leaf_insert(list, sub, name)?
        };

        let pk2 = self.payload(parent)?;
        write_u32(&mut self.bytes, pk2 + 0x14, count + 1);
        write_u32(&mut self.bytes, pk2 + 0x1C, new_list);
        self.touch(pk2 + 0x14, 12, "subkey count and list");
        let name_utf16_bytes = (name.encode_utf16().count() * 2) as u16;
        if name_utf16_bytes > read_u16(&self.bytes, pk2 + 0x34) {
            write_u16(&mut self.bytes, pk2 + 0x34, name_utf16_bytes);
        }
        self.stamp_key(parent)?;
        Ok(())
    }

    fn free_value_data(&mut self, meta: &VkMeta) -> FsResult<()> {
        if meta.inline || meta.size == 0 {
            return Ok(());
        }
        let vk = self.payload(meta.cell)?;
        let data_cell = read_u32(&self.bytes, vk + 8);
        if data_cell == NIL_CELL {
            return Ok(());
        }
        let dp = self.payload(data_cell)?;
        if meta.size > MAX_SINGLE_DATA && self.bytes[dp] == b'd' && self.bytes[dp + 1] == b'b' {
            let count = read_u16(&self.bytes, dp + 2) as usize;
            let list_cell = read_u32(&self.bytes, dp + 4);
            let lp = self.payload(list_cell)?;
            let mut segs = Vec::with_capacity(count);
            for i in 0..count {
                segs.push(read_u32(&self.bytes, lp + i * 4));
            }
            for seg in segs {
                self.free_cell(seg)?;
            }
            self.free_cell(list_cell)?;
            self.free_cell(data_cell)?;
        } else {
            self.free_cell(data_cell)?;
        }
        Ok(())
    }

    fn write_value_data(&mut self, vk_cell: u32, data: &[u8]) -> FsResult<()> {
        if data.len() <= 4 {
            let vk = self.payload(vk_cell)?;
            write_u32(&mut self.bytes, vk + 8, 0);
            self.bytes[vk + 8..vk + 8 + data.len()].copy_from_slice(data);
            write_u32(&mut self.bytes, vk + 4, (data.len() as u32) | 0x8000_0000);
            self.touch(vk + 4, 8, "inline value data");
            return Ok(());
        }
        if data.len() <= MAX_SINGLE_DATA {
            let cell = self.alloc_cell(data.len())?;
            let dp = self.payload(cell)?;
            self.bytes[dp..dp + data.len()].copy_from_slice(data);
            self.touch(dp, data.len(), "value data");
            let vk = self.payload(vk_cell)?;
            write_u32(&mut self.bytes, vk + 4, data.len() as u32);
            write_u32(&mut self.bytes, vk + 8, cell);
            self.touch(vk + 4, 8, "vk data pointer");
            return Ok(());
        }
        // Big-data (`db`) cell for payloads > 16344 bytes
        let chunks: Vec<&[u8]> = data.chunks(DB_SEGMENT_MAX).collect();
        let mut seg_cells = Vec::with_capacity(chunks.len());
        for chunk in chunks {
            let sc = self.alloc_cell(chunk.len())?;
            let sp = self.payload(sc)?;
            self.bytes[sp..sp + chunk.len()].copy_from_slice(chunk);
            self.touch(sp, chunk.len(), "db segment");
            seg_cells.push(sc);
        }
        let list_cell = self.alloc_cell(seg_cells.len() * 4)?;
        let lp = self.payload(list_cell)?;
        for (i, &sc) in seg_cells.iter().enumerate() {
            write_u32(&mut self.bytes, lp + i * 4, sc);
        }
        self.touch(lp, seg_cells.len() * 4, "db segment list");

        let db_cell = self.alloc_cell(8)?;
        let dp = self.payload(db_cell)?;
        self.bytes[dp] = b'd';
        self.bytes[dp + 1] = b'b';
        write_u16(&mut self.bytes, dp + 2, seg_cells.len() as u16);
        write_u32(&mut self.bytes, dp + 4, list_cell);
        self.touch(dp, 8, "db header");

        let vk = self.payload(vk_cell)?;
        write_u32(&mut self.bytes, vk + 4, data.len() as u32);
        write_u32(&mut self.bytes, vk + 8, db_cell);
        self.touch(vk + 4, 8, "vk db pointer");
        Ok(())
    }

    /// Creates or replaces a value under `key_path` (creating missing keys if needed).
    pub fn set_value(
        &mut self,
        key_path: &str,
        value_name: &str,
        value_type: u32,
        data: &[u8],
    ) -> FsResult<()> {
        let key_cell = self.create_key(key_path)?;
        let want = value_name.to_lowercase();
        let existing = self
            .value_metas(key_cell)?
            .into_iter()
            .find(|v| v.name.to_lowercase() == want);

        if let Some(ex) = existing {
            self.free_value_data(&ex)?;
            self.write_value_data(ex.cell, data)?;
            let vk = self.payload(ex.cell)?;
            write_u32(&mut self.bytes, vk + 0x0C, value_type);
            self.touch(vk, 0x14, format!("{} vk", value_name));
        } else {
            let latin = value_name.chars().all(|c| (c as u32) <= 0xFF);
            let name_bytes = if latin {
                value_name.len()
            } else {
                value_name.encode_utf16().count() * 2
            };
            let vk_cell = self.alloc_cell(0x14 + name_bytes)?;
            let vk = self.payload(vk_cell)?;
            self.bytes[vk] = b'v';
            self.bytes[vk + 1] = b'k';
            write_u16(&mut self.bytes, vk + 2, name_bytes as u16);
            write_u32(&mut self.bytes, vk + 0x0C, value_type);
            write_u16(&mut self.bytes, vk + 0x10, if latin { 1 } else { 0 });
            if latin {
                for (i, ch) in value_name.chars().enumerate() {
                    self.bytes[vk + 0x14 + i] = ch as u8;
                }
            } else {
                for (i, u) in value_name.encode_utf16().enumerate() {
                    write_u16(&mut self.bytes, vk + 0x14 + i * 2, u);
                }
            }
            self.write_value_data(vk_cell, data)?;

            let nk = self.payload(key_cell)?;
            let count = read_u32(&self.bytes, nk + 0x24) as usize;
            let list = if count == 0 {
                NIL_CELL
            } else {
                read_u32(&self.bytes, nk + 0x28)
            };
            let grown = self.grow_cell(list, (count + 1) * 4, count * 4)?;
            let gp = self.payload(grown)?;
            write_u32(&mut self.bytes, gp + count * 4, vk_cell);
            self.touch(gp, (count + 1) * 4, format!("{} in value list", value_name));

            let nk2 = self.payload(key_cell)?;
            write_u32(&mut self.bytes, nk2 + 0x24, (count + 1) as u32);
            write_u32(&mut self.bytes, nk2 + 0x28, grown);
            self.touch(nk2 + 0x24, 8, "value count and list");
            let name_u16_bytes = (value_name.encode_utf16().count() * 2) as u32;
            if name_u16_bytes > read_u32(&self.bytes, nk2 + 0x3C) {
                write_u32(&mut self.bytes, nk2 + 0x3C, name_u16_bytes);
            }
        }

        let nk = self.payload(key_cell)?;
        if (data.len() as u32) > read_u32(&self.bytes, nk + 0x40) {
            write_u32(&mut self.bytes, nk + 0x40, data.len() as u32);
        }
        self.stamp_key(key_cell)?;
        Ok(())
    }

    pub fn set_dword(&mut self, key_path: &str, value_name: &str, v: u32) -> FsResult<()> {
        self.set_value(key_path, value_name, REG_DWORD, &v.to_le_bytes())
    }

    pub fn set_string(&mut self, key_path: &str, value_name: &str, s: &str) -> FsResult<()> {
        self.set_value(key_path, value_name, REG_SZ, &encode_utf16z(s))
    }

    pub fn set_expand_sz(&mut self, key_path: &str, value_name: &str, s: &str) -> FsResult<()> {
        self.set_value(key_path, value_name, REG_EXPAND_SZ, &encode_utf16z(s))
    }

    pub fn set_multi_sz(&mut self, key_path: &str, value_name: &str, items: &[&str]) -> FsResult<()> {
        self.set_value(key_path, value_name, REG_MULTI_SZ, &encode_multi_sz(items))
    }

    /// Rewrites an existing `REG_DWORD` in-place without allocating any cells (parity with `hivePatch.ts`).
    pub fn set_dword_in_place(
        &mut self,
        key_path: &str,
        value_name: &str,
        value: u32,
    ) -> FsResult<Option<u32>> {
        let Some(key_cell) = self.find_key(key_path)? else {
            return Ok(None);
        };
        let want = value_name.to_lowercase();
        let Some(meta) = self
            .value_metas(key_cell)?
            .into_iter()
            .find(|v| v.name.to_lowercase() == want)
        else {
            return Ok(None);
        };
        if meta.value_type != REG_DWORD || meta.size != 4 {
            return Ok(None);
        }
        let vk = self.payload(meta.cell)?;
        let at = if meta.inline {
            vk + 8
        } else {
            self.payload(read_u32(&self.bytes, vk + 8))?
        };
        let prev = read_u32(&self.bytes, at);
        if prev != value {
            write_u32(&mut self.bytes, at, value);
            self.touch(at, 4, format!("{}\\{}: {} -> {}", key_path, value_name, prev, value));
        }
        Ok(Some(prev))
    }

    /// Deletes a value from `key_path`, freeing its `vk` and data cells.
    pub fn delete_value(&mut self, key_path: &str, value_name: &str) -> FsResult<bool> {
        let Some(key_cell) = self.find_key(key_path)? else {
            return Ok(false);
        };
        let want = value_name.to_lowercase();
        let metas = self.value_metas(key_cell)?;
        let Some(victim) = metas.into_iter().find(|v| v.name.to_lowercase() == want) else {
            return Ok(false);
        };

        let nk = self.payload(key_cell)?;
        let count = read_u32(&self.bytes, nk + 0x24) as usize;
        let list = read_u32(&self.bytes, nk + 0x28);
        let lp = self.payload(list)?;
        let mut kept = Vec::with_capacity(count.saturating_sub(1));
        for i in 0..count {
            let c = read_u32(&self.bytes, lp + i * 4);
            if c != victim.cell {
                kept.push(c);
            }
        }
        for (i, &c) in kept.iter().enumerate() {
            write_u32(&mut self.bytes, lp + i * 4, c);
        }
        if kept.len() < count {
            write_u32(&mut self.bytes, lp + kept.len() * 4, 0);
        }
        write_u32(&mut self.bytes, nk + 0x24, kept.len() as u32);
        if kept.is_empty() {
            write_u32(&mut self.bytes, nk + 0x28, NIL_CELL);
            self.free_cell(list)?;
        }
        self.free_value_data(&victim)?;
        self.free_cell(victim.cell)?;
        self.stamp_key(key_cell)?;
        Ok(true)
    }

    /// Validates structural integrity of the hive (parity with `checkHive` in `hiveWrite.ts`).
    /// Returns an empty vector when the hive is completely consistent.
    pub fn check_integrity(&self) -> Vec<String> {
        let mut problems = Vec::new();
        let cells = match self.all_cells() {
            Ok(c) => c,
            Err(e) => return vec![e.to_string()],
        };
        let allocated: BTreeSet<u32> = cells
            .into_iter()
            .filter(|(_, s)| *s < 0)
            .map(|(c, _)| c)
            .collect();
        if !self.verify_checksum() {
            problems.push("base block checksum mismatch".into());
        }
        self.walk_check(self.root_cell(), "", 0, &allocated, &mut problems);
        problems
    }

    fn walk_check(
        &self,
        key: u32,
        path: &str,
        depth: usize,
        allocated: &BTreeSet<u32>,
        problems: &mut Vec<String>,
    ) {
        if depth > 64 {
            return;
        }
        if !allocated.contains(&key) {
            problems.push(format!("{}: key cell 0x{:x} not allocated", path, key));
            return;
        }
        let Ok(nk) = self.payload(key) else {
            problems.push(format!("{}: key cell 0x{:x} out of bounds", path, key));
            return;
        };
        if &self.bytes[nk..nk + 2] != b"nk" {
            problems.push(format!("{}: cell 0x{:x} is not nk", path, key));
            return;
        }
        let vcount = read_u32(&self.bytes, nk + 0x24) as usize;
        let vlist = read_u32(&self.bytes, nk + 0x28);
        if vcount > 0 {
            if !allocated.contains(&vlist) {
                problems.push(format!("{}: value list 0x{:x} not allocated", path, vlist));
            } else if let Ok(vals) = self.value_metas(key) {
                if vals.len() != vcount {
                    problems.push(format!(
                        "{}: expected {} values, found {}",
                        path,
                        vcount,
                        vals.len()
                    ));
                }
                for v in vals {
                    if !allocated.contains(&v.cell) {
                        problems.push(format!("{}\\{}: vk cell not allocated", path, v.name));
                    } else if !v.inline && v.size > 0 {
                        if let Ok(vk) = self.payload(v.cell) {
                            let dc = read_u32(&self.bytes, vk + 8);
                            if !allocated.contains(&dc) {
                                problems.push(format!(
                                    "{}\\{}: data cell 0x{:x} not allocated",
                                    path, v.name, dc
                                ));
                            }
                        }
                    }
                }
            }
        }
        if let Ok(subs) = self.subkey_entries(key) {
            let scount = read_u32(&self.bytes, nk + 0x14) as usize;
            if subs.len() != scount {
                problems.push(format!(
                    "{}: expected {} subkeys, found {}",
                    path,
                    scount,
                    subs.len()
                ));
            }
            for i in 1..subs.len() {
                if compare_reg_names(&subs[i - 1].0, &subs[i].0) != Ordering::Less {
                    problems.push(format!("{}: subkeys out of order at {}", path, subs[i].0));
                }
            }
            for (name, sub_cell) in subs {
                if let Ok(snk) = self.payload(sub_cell) {
                    if read_u32(&self.bytes, snk + 0x10) != key {
                        problems.push(format!("{}\\{}: bad parent link", path, name));
                    }
                }
                let child_path = format!("{}\\{}", path, name);
                self.walk_check(sub_cell, &child_path, depth + 1, allocated, problems);
            }
        }
    }
}

fn split_key_path(path: &str) -> Vec<&str> {
    path.split(|c| c == '\\' || c == '/')
        .filter(|s| !s.is_empty())
        .collect()
}

fn compare_reg_names(a: &str, b: &str) -> Ordering {
    let au: Vec<u16> = a.to_uppercase().encode_utf16().collect();
    let bu: Vec<u16> = b.to_uppercase().encode_utf16().collect();
    au.cmp(&bu)
}

fn read_u16(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}

fn read_u32(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn read_i32(b: &[u8], o: usize) -> i32 {
    i32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn write_u16(b: &mut [u8], o: usize, v: u16) {
    b[o..o + 2].copy_from_slice(&v.to_le_bytes());
}

fn write_u32(b: &mut [u8], o: usize, v: u32) {
    b[o..o + 4].copy_from_slice(&v.to_le_bytes());
}

fn write_i32(b: &mut [u8], o: usize, v: i32) {
    b[o..o + 4].copy_from_slice(&v.to_le_bytes());
}

fn write_u64(b: &mut [u8], o: usize, v: u64) {
    b[o..o + 8].copy_from_slice(&v.to_le_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hive_create_keys_values_delete_and_roundtrip() {
        let mut hive = RegistryHive::new_empty("SYSTEM");
        assert!(hive.is_clean());
        assert!(hive.verify_checksum());
        assert!(hive.check_integrity().is_empty());

        hive.set_dword("Select", "Current", 1).unwrap();
        hive.set_dword("Select", "Default", 1).unwrap();
        assert_eq!(hive.current_control_set().unwrap(), "ControlSet001");

        hive.create_key("ControlSet001\\Services\\VibeDisk").unwrap();
        hive.create_key("ControlSet001\\Services\\Audio").unwrap();
        hive.create_key("ControlSet001\\Services\\Net").unwrap();

        hive.set_dword("ControlSet001\\Services\\VibeDisk", "Start", 0)
            .unwrap();
        hive.set_expand_sz(
            "ControlSet001\\Services\\VibeDisk",
            "ImagePath",
            "System32\\Drivers\\vibedisk.sys",
        )
        .unwrap();
        hive.set_multi_sz(
            "ControlSet001\\Control\\ServiceGroupOrder",
            "List",
            &["System Bus Extender", "SCSI miniport", "Boot File System"],
        )
        .unwrap();

        // Subkeys must be sorted case-insensitively
        assert_eq!(
            hive.list_subkeys("ControlSet001\\Services").unwrap(),
            vec!["Audio", "Net", "VibeDisk"]
        );

        // In-place DWORD patch
        let prev = hive
            .set_dword_in_place("ControlSet001\\Services\\VibeDisk", "Start", 4)
            .unwrap();
        assert_eq!(prev, Some(0));
        assert_eq!(
            hive.get_dword("ControlSet001\\Services\\VibeDisk", "Start")
                .unwrap(),
            Some(4)
        );

        // Delete value
        assert!(hive
            .delete_value("ControlSet001\\Services\\VibeDisk", "Start")
            .unwrap());
        assert_eq!(
            hive.get_value("ControlSet001\\Services\\VibeDisk", "Start")
                .unwrap(),
            None
        );

        // Roundtrip via to_bytes / from_bytes
        let bytes = hive.to_bytes();
        let reloaded = RegistryHive::from_bytes(bytes).unwrap();
        assert!(reloaded.verify_checksum());
        assert!(reloaded.check_integrity().is_empty());
        assert_eq!(
            reloaded
                .get_string("ControlSet001\\Services\\VibeDisk", "ImagePath")
                .unwrap()
                .as_deref(),
            Some("System32\\Drivers\\vibedisk.sys")
        );
        let list = reloaded
            .get_value("ControlSet001\\Control\\ServiceGroupOrder", "List")
            .unwrap()
            .unwrap()
            .as_multi_sz();
        assert_eq!(
            list,
            vec!["System Bus Extender", "SCSI miniport", "Boot File System"]
        );
    }

    #[test]
    fn hive_big_data_db_cell_and_hbin_extension() {
        let mut hive = RegistryHive::new_empty("SOFTWARE");
        // 40 KiB payload forces a `db` big-data cell + multiple new hbins
        let big_payload: Vec<u8> = (0..40_000).map(|i| ((i * 31) & 0xFF) as u8).collect();
        hive.set_value("Vendor\\App", "BigBlob", REG_BINARY, &big_payload)
            .unwrap();

        assert!(hive.data_length() > HBIN_UNIT);
        assert!(hive.verify_checksum());
        assert!(hive.check_integrity().is_empty());

        let reloaded = RegistryHive::from_bytes(hive.to_bytes()).unwrap();
        let val = reloaded
            .get_value("Vendor\\App", "BigBlob")
            .unwrap()
            .unwrap();
        assert_eq!(val.value_type, REG_BINARY);
        assert_eq!(val.data, big_payload);

        // Deleting big-data value frees all segments cleanly
        let mut hive2 = reloaded;
        assert!(hive2.delete_value("Vendor\\App", "BigBlob").unwrap());
        assert!(hive2.check_integrity().is_empty());
    }
}
