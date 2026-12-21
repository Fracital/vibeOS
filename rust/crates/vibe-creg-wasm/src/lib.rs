//! Freestanding Rust port of the pure binary parsing in `src/nt/cregParser.ts`
//! (Windows 95/98/ME CREG format: signature validation, RGKN header/tree walk,
//! RGDB block/record indexing, and per-key value entry parsing/decoding).
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and zero
//! heap allocations. Every field layout, bound, error case, and truncation rule
//! matches `src/nt/cregParser.ts` byte-for-byte.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CREG_WASM_VERSION: u32 = 1;

const CREG_SIG: u32 = 0x4745_5243; // 'CREG' LE
const RGKN_SIG: u32 = 0x4e4b_4752; // 'RGKN' LE
const RGDB_SIG: u32 = 0x4244_4752; // 'RGDB' LE
const NONE: u32 = 0xffff_ffff;
const RGKN_OFFSET: usize = 0x20;
const RGKN_ENTRY_SIZE: usize = 0x1c;
const RGDB_HEADER_SIZE: usize = 0x20;
const RGDB_REC_HEADER_SIZE: usize = 0x14;
const VAL_HEADER_SIZE: usize = 0x0c;

pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_MULTI_SZ: u32 = 7;

pub const CREG_BUF_CAP: usize = 2 * 1024 * 1024; // 2 MiB
pub const MAX_RECORDS: usize = 8192;
const HASH_CAP: usize = 16384; // power of 2, >= 2 * MAX_RECORDS
const HASH_MASK: usize = HASH_CAP - 1;
const EMPTY_SLOT: u32 = 0xffff_ffff;
pub const MAX_CHILDREN: usize = 512;
pub const MAX_VALUES: usize = 512;
const MAX_SEEN: usize = 512;

// Error codes returned by creg_get_error_code().
pub const ERR_NONE: u32 = 0;
pub const ERR_TOO_SMALL: u32 = 1;
pub const ERR_BAD_CREG_SIG: u32 = 2;
pub const ERR_BAD_RGKN_SIG: u32 = 3;
pub const ERR_TABLE_FULL: u32 = 4;

/// 24 bytes per indexed RGDB record.
#[repr(C)]
#[derive(Copy, Clone)]
pub struct CregRecordOut {
    pub key: u32,
    pub name_off: u32,
    pub name_len: u32,
    pub values_offset: u32,
    pub value_count: u32,
    pub end: u32,
}

impl CregRecordOut {
    pub const fn zeroed() -> Self {
        Self {
            key: 0,
            name_off: 0,
            name_len: 0,
            values_offset: 0,
            value_count: 0,
            end: 0,
        }
    }
}

/// 12 bytes per child entry returned by creg_children().
#[repr(C)]
#[derive(Copy, Clone)]
pub struct CregChildOut {
    pub name_off: u32,
    pub name_len: u32,
    pub offset: u32,
}

impl CregChildOut {
    pub const fn zeroed() -> Self {
        Self {
            name_off: 0,
            name_len: 0,
            offset: 0,
        }
    }
}

/// 28 bytes per value entry returned by creg_values().
#[repr(C)]
#[derive(Copy, Clone)]
pub struct CregValueOut {
    pub raw_type: u32,
    pub decoded_type: u32,
    pub name_off: u32,
    pub name_len: u32,
    pub data_off: u32,
    pub data_len: u32,
    /// For REG_DWORD: decoded u32 LE value.
    /// For REG_MULTI_SZ: 1 if first byte is non-zero (matches TS ansi().length check), else 0.
    /// Otherwise: 0.
    pub extra: u32,
}

impl CregValueOut {
    pub const fn zeroed() -> Self {
        Self {
            raw_type: 0,
            decoded_type: 0,
            name_off: 0,
            name_len: 0,
            data_off: 0,
            data_len: 0,
            extra: 0,
        }
    }
}

pub struct CregParserState {
    pub buf: [u8; CREG_BUF_CAP],
    pub buf_len: usize,
    pub root_offset: u32,
    pub error_code: u32,
    pub indexed: bool,
    pub record_count: usize,
    pub records: [CregRecordOut; MAX_RECORDS],
    hash_slots: [u32; HASH_CAP],
    hash_touched: [u32; MAX_RECORDS],
    hash_touched_len: usize,
    pub children: [CregChildOut; MAX_CHILDREN],
    pub child_count: usize,
    pub values: [CregValueOut; MAX_VALUES],
    pub value_count: usize,
    seen: [u32; MAX_SEEN],
}

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    if off.saturating_add(2) <= bytes.len() {
        u16::from_le_bytes([bytes[off], bytes[off + 1]])
    } else {
        0xffff
    }
}

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    if off.saturating_add(4) <= bytes.len() {
        u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
    } else {
        NONE
    }
}

/// Mirrors `ansi()` in `src/nt/cregParser.ts`: stops at the first NUL byte.
#[inline]
fn ansi_len(bytes: &[u8], start: usize, max_len: usize) -> usize {
    if start >= bytes.len() {
        return 0;
    }
    let limit = core::cmp::min(bytes.len(), start.saturating_add(max_len));
    let mut i = start;
    while i < limit && bytes[i] != 0 {
        i += 1;
    }
    i - start
}

#[inline]
fn hash_key(key: u32) -> usize {
    (key.wrapping_mul(0x9e37_79b1) >> 18) as usize & HASH_MASK
}

impl CregParserState {
    pub const fn new() -> Self {
        Self {
            buf: [0; CREG_BUF_CAP],
            buf_len: 0,
            root_offset: NONE,
            error_code: ERR_NONE,
            indexed: false,
            record_count: 0,
            records: [CregRecordOut::zeroed(); MAX_RECORDS],
            hash_slots: [EMPTY_SLOT; HASH_CAP],
            hash_touched: [0; MAX_RECORDS],
            hash_touched_len: 0,
            children: [CregChildOut::zeroed(); MAX_CHILDREN],
            child_count: 0,
            values: [CregValueOut::zeroed(); MAX_VALUES],
            value_count: 0,
            seen: [0; MAX_SEEN],
        }
    }

    #[inline]
    pub fn is_creg_hive(&self) -> bool {
        let len = self.buf_len;
        if len < 0x40 {
            return false;
        }
        read_u32_le(&self.buf[..len], 0) == CREG_SIG
    }

    pub fn parse_header(&mut self) -> bool {
        self.error_code = ERR_NONE;
        self.indexed = false;
        self.root_offset = NONE;
        let len = self.buf_len;
        if len < 0x40 {
            self.error_code = ERR_TOO_SMALL;
            return false;
        }
        let bytes = &self.buf[..len];
        if read_u32_le(bytes, 0) != CREG_SIG {
            self.error_code = ERR_BAD_CREG_SIG;
            return false;
        }
        if read_u32_le(bytes, RGKN_OFFSET) != RGKN_SIG {
            self.error_code = ERR_BAD_RGKN_SIG;
            return false;
        }
        self.root_offset = read_u32_le(bytes, RGKN_OFFSET + 8);
        true
    }

    fn clear_hash(&mut self) {
        for i in 0..self.hash_touched_len {
            let slot = self.hash_touched[i] as usize;
            self.hash_slots[slot] = EMPTY_SLOT;
        }
        self.hash_touched_len = 0;
        self.record_count = 0;
    }

    fn map_set(&mut self, key: u32, rec: CregRecordOut) -> bool {
        let mut slot = hash_key(key);
        for _ in 0..HASH_CAP {
            let cur = self.hash_slots[slot];
            if cur == EMPTY_SLOT {
                if self.record_count >= MAX_RECORDS {
                    self.error_code = ERR_TABLE_FULL;
                    return false;
                }
                let idx = self.record_count;
                self.records[idx] = rec;
                self.hash_slots[slot] = idx as u32;
                self.hash_touched[self.hash_touched_len] = slot as u32;
                self.hash_touched_len += 1;
                self.record_count += 1;
                return true;
            }
            let idx = cur as usize;
            if self.records[idx].key == key {
                // Overwrite existing record, matching JS Map.set semantics.
                self.records[idx] = rec;
                return true;
            }
            slot = (slot + 1) & HASH_MASK;
        }
        self.error_code = ERR_TABLE_FULL;
        false
    }

    fn map_get(&self, key: u32) -> Option<usize> {
        let mut slot = hash_key(key);
        for _ in 0..HASH_CAP {
            let cur = self.hash_slots[slot];
            if cur == EMPTY_SLOT {
                return None;
            }
            let idx = cur as usize;
            if self.records[idx].key == key {
                return Some(idx);
            }
            slot = (slot + 1) & HASH_MASK;
        }
        None
    }

    pub fn index_records(&mut self) -> bool {
        if !self.parse_header() {
            return false;
        }
        self.clear_hash();
        let len = self.buf_len;
        let rgkn_size = read_u32_le(&self.buf[..len], RGKN_OFFSET + 4);
        let mut block_u32 = read_u32_le(&self.buf[..len], 0x08);
        let min_block = (RGKN_OFFSET as u32).saturating_add(rgkn_size);
        if block_u32 == NONE || block_u32 < min_block {
            block_u32 = min_block;
        }
        let mut block = block_u32 as usize;
        let blocks = read_u16_le(&self.buf[..len], 0x10) as usize;

        for _b in 0..blocks {
            if block.saturating_add(RGDB_HEADER_SIZE) > len {
                break;
            }
            if read_u32_le(&self.buf[..len], block) != RGDB_SIG {
                break;
            }
            let size = read_u32_le(&self.buf[..len], block + 4);
            if (size as usize) < RGDB_HEADER_SIZE || size == NONE {
                break;
            }
            let end = core::cmp::min(len, block.saturating_add(size as usize));
            let mut off = block + RGDB_HEADER_SIZE;
            while off.saturating_add(RGDB_REC_HEADER_SIZE) <= end {
                let rec_size = read_u32_le(&self.buf[..len], off);
                if (rec_size as usize) < RGDB_REC_HEADER_SIZE
                    || rec_size == NONE
                    || off.saturating_add(rec_size as usize) > end
                {
                    break;
                }
                let id = read_u16_le(&self.buf[..len], off + 4);
                let block_no = read_u16_le(&self.buf[..len], off + 6);
                if id != 0xffff {
                    let raw_name_len = read_u16_le(&self.buf[..len], off + 0x0c) as usize;
                    let name_off = off + RGDB_REC_HEADER_SIZE;
                    let trimmed_name_len = ansi_len(&self.buf[..len], name_off, raw_name_len);
                    let value_count = read_u16_le(&self.buf[..len], off + 0x0e) as u32;
                    let key = ((block_no as u32) << 16) | (id as u32);
                    let rec = CregRecordOut {
                        key,
                        name_off: name_off as u32,
                        name_len: trimmed_name_len as u32,
                        values_offset: name_off.saturating_add(raw_name_len) as u32,
                        value_count,
                        end: off.saturating_add(rec_size as usize) as u32,
                    };
                    if !self.map_set(key, rec) {
                        return false;
                    }
                }
                off = off.saturating_add(rec_size as usize);
            }
            block = block.saturating_add(size as usize);
        }
        self.indexed = true;
        true
    }

    fn record_for_entry(&self, entry: u32) -> Option<CregRecordOut> {
        let len = self.buf_len;
        let bytes = &self.buf[..len];
        let at = RGKN_OFFSET.saturating_add(entry as usize);
        let id = read_u16_le(bytes, at + 0x18);
        let block_no = read_u16_le(bytes, at + 0x1a);
        if id == 0xffff {
            return None;
        }
        let key = ((block_no as u32) << 16) | (id as u32);
        let idx = self.map_get(key)?;
        Some(self.records[idx])
    }

    pub fn read_children(&mut self, entry: u32) -> usize {
        if !self.indexed && !self.index_records() {
            self.child_count = 0;
            return 0;
        }
        let len = self.buf_len;
        let mut child = read_u32_le(
            &self.buf[..len],
            RGKN_OFFSET.saturating_add(entry as usize).saturating_add(0x10),
        );
        let mut seen_len = 0usize;
        let mut out_len = 0usize;

        while child != NONE
            && RGKN_OFFSET
                .saturating_add(child as usize)
                .saturating_add(RGKN_ENTRY_SIZE)
                <= len
        {
            let mut dup = false;
            for i in 0..seen_len {
                if self.seen[i] == child {
                    dup = true;
                    break;
                }
            }
            if dup {
                break;
            }
            if seen_len < MAX_SEEN {
                self.seen[seen_len] = child;
                seen_len += 1;
            }
            if let Some(rec) = self.record_for_entry(child) {
                if rec.name_len > 0 && out_len < MAX_CHILDREN {
                    self.children[out_len] = CregChildOut {
                        name_off: rec.name_off,
                        name_len: rec.name_len,
                        offset: child,
                    };
                    out_len += 1;
                }
            }
            child = read_u32_le(
                &self.buf[..len],
                RGKN_OFFSET.saturating_add(child as usize).saturating_add(0x14),
            );
        }
        self.child_count = out_len;
        out_len
    }

    pub fn read_values(&mut self, entry: u32) -> usize {
        if !self.indexed && !self.index_records() {
            self.value_count = 0;
            return 0;
        }
        let rec = match self.record_for_entry(entry) {
            Some(r) => r,
            None => {
                self.value_count = 0;
                return 0;
            }
        };
        let len = self.buf_len;
        let bytes = &self.buf[..len];
        let rec_end = core::cmp::min(rec.end as usize, len);
        let mut off = rec.values_offset as usize;
        let mut out_len = 0usize;

        for _i in 0..(rec.value_count as usize) {
            if off.saturating_add(VAL_HEADER_SIZE) > rec_end {
                break;
            }
            let raw_type = read_u32_le(bytes, off);
            let raw_name_len = read_u16_le(bytes, off + 8) as usize;
            let raw_data_len = read_u16_le(bytes, off + 0x0a) as usize;
            let data_at = off.saturating_add(VAL_HEADER_SIZE).saturating_add(raw_name_len);
            if data_at.saturating_add(raw_data_len) > rec_end {
                break;
            }
            if out_len >= MAX_VALUES {
                break;
            }
            let name_off = off + VAL_HEADER_SIZE;
            let name_len = ansi_len(bytes, name_off, raw_name_len);

            let (decoded_type, data_len, extra) = match raw_type {
                REG_SZ | REG_EXPAND_SZ => (raw_type, ansi_len(bytes, data_at, raw_data_len), 0),
                REG_DWORD if raw_data_len >= 4 => {
                    (REG_DWORD, 4, read_u32_le(bytes, data_at))
                }
                REG_MULTI_SZ => {
                    let non_empty = if ansi_len(bytes, data_at, raw_data_len) > 0 {
                        1
                    } else {
                        0
                    };
                    (REG_MULTI_SZ, raw_data_len, non_empty)
                }
                _ => (REG_BINARY, raw_data_len, 0),
            };

            self.values[out_len] = CregValueOut {
                raw_type,
                decoded_type,
                name_off: name_off as u32,
                name_len: name_len as u32,
                data_off: data_at as u32,
                data_len: data_len as u32,
                extra,
            };
            out_len += 1;
            off = data_at.saturating_add(raw_data_len);
        }
        self.value_count = out_len;
        out_len
    }
}

impl Default for CregParserState {
    fn default() -> Self {
        Self::new()
    }
}

static mut STATE: CregParserState = CregParserState::new();

#[inline]
#[allow(static_mut_refs)]
fn state_mut() -> &'static mut CregParserState {
    unsafe { &mut STATE }
}

#[inline]
#[allow(static_mut_refs)]
fn state_ref() -> &'static CregParserState {
    unsafe { &STATE }
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_get_version() -> u32 {
    CREG_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_buf_ptr() -> *mut u8 {
    state_mut().buf.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_buf_cap() -> u32 {
    CREG_BUF_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_set_buf_len(len: u32) -> u32 {
    let clamped = core::cmp::min(len as usize, CREG_BUF_CAP);
    let s = state_mut();
    s.buf_len = clamped;
    s.indexed = false;
    clamped as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_is_hive() -> u32 {
    if state_ref().is_creg_hive() { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_parse_header() -> u32 {
    if state_mut().parse_header() { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_get_error_code() -> u32 {
    state_ref().error_code
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_root_offset() -> u32 {
    state_ref().root_offset
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_index_records() -> u32 {
    if state_mut().index_records() { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_get_record_count() -> u32 {
    state_ref().record_count as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_records_out_ptr() -> *const CregRecordOut {
    state_ref().records.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_children(entry: u32) -> u32 {
    state_mut().read_children(entry) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_children_out_ptr() -> *const CregChildOut {
    state_ref().children.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_values(entry: u32) -> u32 {
    state_mut().read_values(entry) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn creg_values_out_ptr() -> *const CregValueOut {
    state_ref().values.as_ptr()
}

/// Benchmarks indexing + reading root children + reading root values in a tight loop.
#[unsafe(no_mangle)]
pub extern "C" fn creg_parse_batch(count: u32) -> u32 {
    let s = state_mut();
    let mut ok = 0u32;
    for _ in 0..count {
        if s.index_records() {
            let root = s.root_offset;
            let _ = s.read_children(root);
            let _ = s.read_values(root);
            ok = ok.wrapping_add(1);
        }
    }
    ok
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put_u16(buf: &mut [u8], off: usize, v: u16) {
        buf[off..off + 2].copy_from_slice(&v.to_le_bytes());
    }

    fn put_u32(buf: &mut [u8], off: usize, v: u32) {
        buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
    }

    fn build_rgdb_record(id: u16, block_no: u16, name: &[u8], values: &[(u32, &[u8], &[u8])]) -> Vec<u8> {
        let mut vals_bytes = Vec::new();
        for (ty, vname, vdata) in values {
            let mut hdr = [0u8; 0x0c];
            put_u32(&mut hdr, 0, *ty);
            put_u16(&mut hdr, 8, vname.len() as u16);
            put_u16(&mut hdr, 0x0a, vdata.len() as u16);
            vals_bytes.extend_from_slice(&hdr);
            vals_bytes.extend_from_slice(vname);
            vals_bytes.extend_from_slice(vdata);
        }
        let total = RGDB_REC_HEADER_SIZE + name.len() + vals_bytes.len();
        let mut rec = vec![0u8; total];
        put_u32(&mut rec, 0, total as u32);
        put_u16(&mut rec, 4, id);
        put_u16(&mut rec, 6, block_no);
        put_u16(&mut rec, 0x0c, name.len() as u16);
        put_u16(&mut rec, 0x0e, values.len() as u16);
        rec[RGDB_REC_HEADER_SIZE..RGDB_REC_HEADER_SIZE + name.len()].copy_from_slice(name);
        rec[RGDB_REC_HEADER_SIZE + name.len()..].copy_from_slice(&vals_bytes);
        rec
    }

    fn build_synthetic_creg() -> Vec<u8> {
        // Header (0x20) + RGKN header (0x20) + 3 entries (3 * 0x1c = 0x54)
        let rgkn_header_size = 0x20;
        let entries_size = 3 * RGKN_ENTRY_SIZE;
        let rgkn_size = rgkn_header_size + entries_size;
        let rgdb_off = RGKN_OFFSET + rgkn_size;

        let rec_root = build_rgdb_record(
            1,
            0,
            b"ROOT",
            &[
                (REG_SZ, b"ProductName", b"Windows 98\0extra"),
                (REG_DWORD, b"Build", &0x0000_07ce_u32.to_le_bytes()),
                (REG_BINARY, b"ShortDword", &[1, 2]), // fallback
                (REG_MULTI_SZ, b"Multi", b"alpha\0beta\0\0"),
                (REG_MULTI_SZ, b"EmptyMulti", b"\0beta\0\0"),
            ],
        );
        let rec_sw = build_rgdb_record(2, 0, b"Software", &[(REG_EXPAND_SZ, b"Path", b"%WINDIR%\0")]);
        let rec_sys = build_rgdb_record(3, 0, b"System", &[]);

        let rgdb_size = RGDB_HEADER_SIZE + rec_root.len() + rec_sw.len() + rec_sys.len();
        let mut buf = vec![0u8; rgdb_off + rgdb_size];

        // CREG header
        put_u32(&mut buf, 0x00, CREG_SIG);
        put_u32(&mut buf, 0x08, rgdb_off as u32);
        put_u16(&mut buf, 0x10, 1); // 1 RGDB block

        // RGKN header
        put_u32(&mut buf, RGKN_OFFSET, RGKN_SIG);
        put_u32(&mut buf, RGKN_OFFSET + 4, rgkn_size as u32);
        put_u32(&mut buf, RGKN_OFFSET + 8, 0x20); // rootOffset

        // Entry 0 (0x20): ROOT -> first child 0x3c (Software)
        let e0 = RGKN_OFFSET + 0x20;
        put_u32(&mut buf, e0 + 0x10, 0x3c);
        put_u32(&mut buf, e0 + 0x14, NONE);
        put_u16(&mut buf, e0 + 0x18, 1);
        put_u16(&mut buf, e0 + 0x1a, 0);

        // Entry 1 (0x3c): Software -> next sibling 0x58 (System)
        let e1 = RGKN_OFFSET + 0x3c;
        put_u32(&mut buf, e1 + 0x10, NONE);
        put_u32(&mut buf, e1 + 0x14, 0x58);
        put_u16(&mut buf, e1 + 0x18, 2);
        put_u16(&mut buf, e1 + 0x1a, 0);

        // Entry 2 (0x58): System -> no child, no sibling
        let e2 = RGKN_OFFSET + 0x58;
        put_u32(&mut buf, e2 + 0x10, NONE);
        put_u32(&mut buf, e2 + 0x14, NONE);
        put_u16(&mut buf, e2 + 0x18, 3);
        put_u16(&mut buf, e2 + 0x1a, 0);

        // RGDB block
        put_u32(&mut buf, rgdb_off, RGDB_SIG);
        put_u32(&mut buf, rgdb_off + 4, rgdb_size as u32);
        let mut cur = rgdb_off + RGDB_HEADER_SIZE;
        buf[cur..cur + rec_root.len()].copy_from_slice(&rec_root);
        cur += rec_root.len();
        buf[cur..cur + rec_sw.len()].copy_from_slice(&rec_sw);
        cur += rec_sw.len();
        buf[cur..cur + rec_sys.len()].copy_from_slice(&rec_sys);

        buf
    }

    #[test]
    fn parses_synthetic_creg() {
        let data = build_synthetic_creg();
        let state = unsafe {
            let layout = std::alloc::Layout::new::<CregParserState>();
            let ptr = std::alloc::alloc_zeroed(layout) as *mut CregParserState;
            let mut b = Box::from_raw(ptr);
            b.hash_slots.fill(EMPTY_SLOT);
            b.root_offset = NONE;
            b
        };
        let mut state = state;
        state.buf[..data.len()].copy_from_slice(&data);
        state.buf_len = data.len();

        assert!(state.is_creg_hive());
        assert!(state.index_records());
        assert_eq!(state.root_offset, 0x20);
        assert_eq!(state.record_count, 3);

        let n_children = state.read_children(state.root_offset);
        assert_eq!(n_children, 2);
        let c0 = state.children[0];
        let c1 = state.children[1];
        assert_eq!(&state.buf[c0.name_off as usize..(c0.name_off + c0.name_len) as usize], b"Software");
        assert_eq!(&state.buf[c1.name_off as usize..(c1.name_off + c1.name_len) as usize], b"System");

        let n_vals = state.read_values(state.root_offset);
        assert_eq!(n_vals, 5);
        assert_eq!(state.values[0].decoded_type, REG_SZ);
        assert_eq!(
            &state.buf[state.values[0].data_off as usize..(state.values[0].data_off + state.values[0].data_len) as usize],
            b"Windows 98"
        );
        assert_eq!(state.values[1].decoded_type, REG_DWORD);
        assert_eq!(state.values[1].extra, 0x7ce);
        assert_eq!(state.values[2].decoded_type, REG_BINARY);
        assert_eq!(state.values[2].data_len, 2);
        assert_eq!(state.values[3].decoded_type, REG_MULTI_SZ);
        assert_eq!(state.values[3].extra, 1);
        assert_eq!(state.values[4].decoded_type, REG_MULTI_SZ);
        assert_eq!(state.values[4].extra, 0);
    }

    #[test]
    fn rejects_invalid_and_truncated_buffers() {
        let mut state = unsafe {
            let layout = std::alloc::Layout::new::<CregParserState>();
            let ptr = std::alloc::alloc_zeroed(layout) as *mut CregParserState;
            let mut b = Box::from_raw(ptr);
            b.hash_slots.fill(EMPTY_SLOT);
            b.root_offset = NONE;
            b
        };
        state.buf_len = 16;
        assert!(!state.is_creg_hive());
        assert!(!state.parse_header());
        assert_eq!(state.error_code, ERR_TOO_SMALL);

        state.buf_len = 0x40;
        put_u32(&mut state.buf, 0, 0x1234_5678);
        assert!(!state.is_creg_hive());
        assert!(!state.parse_header());
        assert_eq!(state.error_code, ERR_BAD_CREG_SIG);

        put_u32(&mut state.buf, 0, CREG_SIG);
        put_u32(&mut state.buf, RGKN_OFFSET, 0);
        assert!(state.is_creg_hive());
        assert!(!state.parse_header());
        assert_eq!(state.error_code, ERR_BAD_RGKN_SIG);
    }

    #[test]
    fn detects_sibling_cycles_in_rgkn() {
        let mut data = build_synthetic_creg();
        // Point System.nextSibling back to Software (0x3c)
        let e2 = RGKN_OFFSET + 0x58;
        put_u32(&mut data, e2 + 0x14, 0x3c);

        let mut state = unsafe {
            let layout = std::alloc::Layout::new::<CregParserState>();
            let ptr = std::alloc::alloc_zeroed(layout) as *mut CregParserState;
            let mut b = Box::from_raw(ptr);
            b.hash_slots.fill(EMPTY_SLOT);
            b.root_offset = NONE;
            b
        };
        state.buf[..data.len()].copy_from_slice(&data);
        state.buf_len = data.len();
        assert!(state.index_records());
        assert_eq!(state.read_children(state.root_offset), 2);
    }
}
