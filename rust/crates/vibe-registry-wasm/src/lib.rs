//! Freestanding Rust port of the pure binary/string encoding, decoding,
//! value formatting/parsing, and path normalization subset of `src/nt/registry.ts`.
//!
//! Live registry tree state, lazy hive materialization callbacks (`RegLazySource`),
//! OS version seeding, and async filesystem I/O remain in TypeScript behind this
//! pure bytes-in / bytes-out boundary.
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and zero
//! heap allocations.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const REGISTRY_WASM_VERSION: u32 = 1;

pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_QWORD: u32 = 11;

pub const HIVE_HKLM: u32 = 0;
pub const HIVE_HKCU: u32 = 1;
pub const HIVE_HKCR: u32 = 2;
pub const HIVE_HKU: u32 = 3;

pub const IN_BYTES_CAP: usize = 256 * 1024;
pub const OUT_BYTES_CAP: usize = 256 * 1024;
pub const IN_U16_CAP: usize = 128 * 1024;
pub const OUT_U16_CAP: usize = 256 * 1024;
pub const MAX_SEGMENTS: usize = 128;
pub const MAX_MULTI_ITEMS: usize = 1024;

const HEX_LOWER: &[u8; 16] = b"0123456789abcdef";

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SpanOut {
    pub off: u32,
    pub len: u32,
}

impl SpanOut {
    pub const fn zeroed() -> Self {
        Self { off: 0, len: 0 }
    }
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct PathOut {
    pub valid: u32,
    pub hive_id: u32,
    pub seg_count: u32,
}

impl PathOut {
    pub const fn zeroed() -> Self {
        Self {
            valid: 0,
            hive_id: 0,
            seg_count: 0,
        }
    }
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct ParsedValueOut {
    pub valid: u32,
    pub val_type: u32,
    pub dword_val: u32,
    pub qword_lo: u32,
    pub qword_hi: u32,
    pub out_len: u32,
}

impl ParsedValueOut {
    pub const fn zeroed() -> Self {
        Self {
            valid: 0,
            val_type: 0,
            dword_val: 0,
            qword_lo: 0,
            qword_hi: 0,
            out_len: 0,
        }
    }
}

pub struct RegistryCodecState {
    pub in_bytes: [u8; IN_BYTES_CAP],
    pub out_bytes: [u8; OUT_BYTES_CAP],
    pub in_u16: [u16; IN_U16_CAP],
    pub out_u16: [u16; OUT_U16_CAP],
    pub segments: [SpanOut; MAX_SEGMENTS],
    pub multi_items: [SpanOut; MAX_MULTI_ITEMS],
    pub path_out: PathOut,
    pub parsed_out: ParsedValueOut,
}

#[inline]
fn is_js_whitespace(cu: u16) -> bool {
    matches!(
        cu,
        0x0009 | 0x000a | 0x000b | 0x000c | 0x000d | 0x0020 | 0x00a0 | 0xfeff
    )
}

#[inline]
fn ascii_upper(cu: u16) -> u16 {
    if cu >= b'a' as u16 && cu <= b'z' as u16 {
        cu - 32
    } else {
        cu
    }
}

#[inline]
fn hex_digit(cu: u16) -> Option<u8> {
    if cu >= b'0' as u16 && cu <= b'9' as u16 {
        Some((cu - b'0' as u16) as u8)
    } else if cu >= b'a' as u16 && cu <= b'f' as u16 {
        Some((cu - b'a' as u16 + 10) as u8)
    } else if cu >= b'A' as u16 && cu <= b'F' as u16 {
        Some((cu - b'A' as u16 + 10) as u8)
    } else {
        None
    }
}

#[inline]
fn starts_with_ascii(slice: &[u16], prefix: &[u8]) -> bool {
    if slice.len() < prefix.len() {
        return false;
    }
    for i in 0..prefix.len() {
        if slice[i] != prefix[i] as u16 {
            return false;
        }
    }
    true
}

#[inline]
fn starts_with_ascii_ci(slice: &[u16], prefix: &[u8]) -> bool {
    if slice.len() < prefix.len() {
        return false;
    }
    for i in 0..prefix.len() {
        if ascii_upper(slice[i]) != ascii_upper(prefix[i] as u16) {
            return false;
        }
    }
    true
}

#[inline]
fn eq_ascii_ci(slice: &[u16], target: &[u8]) -> bool {
    slice.len() == target.len() && starts_with_ascii_ci(slice, target)
}

#[inline]
fn trim_u16(slice: &[u16]) -> &[u16] {
    let mut start = 0usize;
    let mut end = slice.len();
    while start < end && is_js_whitespace(slice[start]) {
        start += 1;
    }
    while end > start && is_js_whitespace(slice[end - 1]) {
        end -= 1;
    }
    &slice[start..end]
}

/// Mirrors JS `parseInt(part, 16)` semantics (returns None for NaN).
fn parse_hex_int_u32(raw: &[u16]) -> Option<u32> {
    let s = trim_u16(raw);
    if s.is_empty() {
        return None;
    }
    let mut i = 0usize;
    let mut neg = false;
    if s[i] == b'-' as u16 {
        neg = true;
        i += 1;
    } else if s[i] == b'+' as u16 {
        i += 1;
    }
    if i + 2 <= s.len() && s[i] == b'0' as u16 && (s[i + 1] == b'x' as u16 || s[i + 1] == b'X' as u16)
    {
        i += 2;
    }
    let mut acc: u64 = 0;
    let mut any = false;
    while i < s.len() {
        if let Some(d) = hex_digit(s[i]) {
            acc = (acc << 4).wrapping_add(d as u64);
            any = true;
            i += 1;
        } else {
            break;
        }
    }
    if !any {
        return None;
    }
    let v = acc as u32;
    Some(if neg { v.wrapping_neg() } else { v })
}

#[inline]
fn parse_hive_alias(seg: &[u16]) -> Option<u32> {
    if eq_ascii_ci(seg, b"HKLM") || eq_ascii_ci(seg, b"HKEY_LOCAL_MACHINE") {
        Some(HIVE_HKLM)
    } else if eq_ascii_ci(seg, b"HKCU") || eq_ascii_ci(seg, b"HKEY_CURRENT_USER") {
        Some(HIVE_HKCU)
    } else if eq_ascii_ci(seg, b"HKCR") || eq_ascii_ci(seg, b"HKEY_CLASSES_ROOT") {
        Some(HIVE_HKCR)
    } else if eq_ascii_ci(seg, b"HKU") || eq_ascii_ci(seg, b"HKEY_USERS") {
        Some(HIVE_HKU)
    } else {
        None
    }
}

#[inline]
fn push_u16(out: &mut [u16], pos: &mut usize, cu: u16) {
    if *pos < out.len() {
        out[*pos] = cu;
        *pos += 1;
    }
}

#[inline]
fn push_ascii(out: &mut [u16], pos: &mut usize, s: &[u8]) {
    for &b in s {
        push_u16(out, pos, b as u16);
    }
}

fn push_hex_csv_u16(out: &mut [u16], pos: &mut usize, bytes: &[u8]) {
    for (idx, &b) in bytes.iter().enumerate() {
        if idx > 0 {
            push_u16(out, pos, b',' as u16);
        }
        push_u16(out, pos, HEX_LOWER[(b >> 4) as usize] as u16);
        push_u16(out, pos, HEX_LOWER[(b & 0x0f) as usize] as u16);
    }
}

fn push_escaped_u16(out: &mut [u16], pos: &mut usize, input: &[u16]) {
    for &cu in input {
        match cu {
            0x5c => {
                // '\\'
                push_u16(out, pos, b'\\' as u16);
                push_u16(out, pos, b'\\' as u16);
            }
            0x22 => {
                // '"'
                push_u16(out, pos, b'\\' as u16);
                push_u16(out, pos, b'"' as u16);
            }
            0x0d => {
                // '\r'
                push_u16(out, pos, b'\\' as u16);
                push_u16(out, pos, b'r' as u16);
            }
            0x0a => {
                // '\n'
                push_u16(out, pos, b'\\' as u16);
                push_u16(out, pos, b'n' as u16);
            }
            _ => push_u16(out, pos, cu),
        }
    }
}

fn unescape_u16(input: &[u16], out: &mut [u16]) -> usize {
    let mut i = 0usize;
    let mut pos = 0usize;
    while i < input.len() {
        if input[i] == b'\\' as u16 && i + 1 < input.len() {
            i += 1;
            let next = input[i];
            let mapped = match next {
                0x6e => b'\n' as u16, // 'n'
                0x72 => b'\r' as u16, // 'r'
                0x74 => b'\t' as u16, // 't'
                _ => next,
            };
            push_u16(out, &mut pos, mapped);
        } else {
            push_u16(out, &mut pos, input[i]);
        }
        i += 1;
    }
    pos
}

fn utf16le_encode(input: &[u16], out: &mut [u8]) -> usize {
    let needed = (input.len() + 1) * 2;
    let limit = core::cmp::min(needed, out.len());
    let pairs = limit / 2;
    let copy_pairs = core::cmp::min(input.len(), pairs.saturating_sub(1));
    for i in 0..copy_pairs {
        let code = input[i];
        out[i * 2] = (code & 0xff) as u8;
        out[i * 2 + 1] = ((code >> 8) & 0xff) as u8;
    }
    if copy_pairs * 2 + 1 < out.len() {
        out[copy_pairs * 2] = 0;
        out[copy_pairs * 2 + 1] = 0;
        (copy_pairs + 1) * 2
    } else {
        copy_pairs * 2
    }
}

fn utf16le_decode(input: &[u8], out: &mut [u16]) -> usize {
    let mut pos = 0usize;
    let mut i = 0usize;
    while i + 1 < input.len() {
        let code = (input[i] as u16) | ((input[i + 1] as u16) << 8);
        if code == 0 {
            break;
        }
        push_u16(out, &mut pos, code);
        i += 2;
    }
    pos
}

fn hex_csv_to_bytes_u16(csv: &[u16], out: &mut [u8]) -> usize {
    let mut out_len = 0usize;
    let mut start = 0usize;
    let mut i = 0usize;
    while i <= csv.len() {
        if i == csv.len() || csv[i] == b',' as u16 {
            let part = trim_u16(&csv[start..i]);
            if !part.is_empty() && out_len < out.len() {
                let val = parse_hex_int_u32(part).unwrap_or(0);
                out[out_len] = (val & 0xff) as u8;
                out_len += 1;
            }
            start = i + 1;
        }
        i += 1;
    }
    out_len
}

impl RegistryCodecState {
    pub const fn new() -> Self {
        Self {
            in_bytes: [0; IN_BYTES_CAP],
            out_bytes: [0; OUT_BYTES_CAP],
            in_u16: [0; IN_U16_CAP],
            out_u16: [0; OUT_U16_CAP],
            segments: [SpanOut::zeroed(); MAX_SEGMENTS],
            multi_items: [SpanOut::zeroed(); MAX_MULTI_ITEMS],
            path_out: PathOut::zeroed(),
            parsed_out: ParsedValueOut::zeroed(),
        }
    }

    pub fn escape_reg_string(&mut self, in_len: usize) -> usize {
        let n = core::cmp::min(in_len, IN_U16_CAP);
        let mut pos = 0usize;
        push_escaped_u16(&mut self.out_u16, &mut pos, &self.in_u16[..n]);
        pos
    }

    pub fn unescape_reg_string(&mut self, in_len: usize) -> usize {
        let n = core::cmp::min(in_len, IN_U16_CAP);
        unescape_u16(&self.in_u16[..n], &mut self.out_u16)
    }

    pub fn utf16le_encode_buf(&mut self, in_len: usize) -> usize {
        let n = core::cmp::min(in_len, IN_U16_CAP);
        utf16le_encode(&self.in_u16[..n], &mut self.out_bytes)
    }

    pub fn utf16le_decode_buf(&mut self, in_len: usize) -> usize {
        let n = core::cmp::min(in_len, IN_BYTES_CAP);
        utf16le_decode(&self.in_bytes[..n], &mut self.out_u16)
    }

    /// Encodes `items` joined by `\0` (passed in `in_u16[..in_len]`) with trailing `\0\0` in UTF-16LE.
    pub fn encode_multi_sz_buf(&mut self, in_len: usize) -> usize {
        let n = core::cmp::min(in_len, IN_U16_CAP);
        let pairs = core::cmp::min(n + 1, OUT_BYTES_CAP / 2);
        let copy = core::cmp::min(n, pairs.saturating_sub(1));
        // Notice: TS does `items.join('\0') + '\0'` then `utf16LeEncode` (which appends another '\0').
        // When `items` is empty, caller passes `in_len = 1` with `in_u16[0] = 0`, producing 4 zero bytes.
        for i in 0..copy {
            let code = self.in_u16[i];
            self.out_bytes[i * 2] = (code & 0xff) as u8;
            self.out_bytes[i * 2 + 1] = ((code >> 8) & 0xff) as u8;
        }
        if copy * 2 + 1 < OUT_BYTES_CAP {
            self.out_bytes[copy * 2] = 0;
            self.out_bytes[copy * 2 + 1] = 0;
            (copy + 1) * 2
        } else {
            copy * 2
        }
    }

    pub fn decode_multi_sz_buf(&mut self, in_len: usize) -> usize {
        let n = core::cmp::min(in_len, IN_BYTES_CAP);
        let mut i = 0usize;
        let mut out_pos = 0usize;
        let mut item_start = 0usize;
        let mut item_count = 0usize;

        while i + 1 < n {
            let code = (self.in_bytes[i] as u16) | ((self.in_bytes[i + 1] as u16) << 8);
            if code == 0 {
                if out_pos == item_start {
                    break;
                }
                if item_count < MAX_MULTI_ITEMS {
                    self.multi_items[item_count] = SpanOut {
                        off: item_start as u32,
                        len: (out_pos - item_start) as u32,
                    };
                    item_count += 1;
                }
                item_start = out_pos;
            } else {
                push_u16(&mut self.out_u16, &mut out_pos, code);
            }
            i += 2;
        }
        item_count
    }

    pub fn bytes_to_hex_csv_buf(&mut self, in_len: usize) -> usize {
        let n = core::cmp::min(in_len, IN_BYTES_CAP);
        let mut pos = 0usize;
        push_hex_csv_u16(&mut self.out_u16, &mut pos, &self.in_bytes[..n]);
        pos
    }

    pub fn hex_csv_to_bytes_buf(&mut self, in_len: usize) -> usize {
        let n = core::cmp::min(in_len, IN_U16_CAP);
        hex_csv_to_bytes_u16(&self.in_u16[..n], &mut self.out_bytes)
    }

    pub fn normalize_path(&mut self, in_len: usize) -> bool {
        self.path_out = PathOut::zeroed();
        let n = core::cmp::min(in_len, IN_U16_CAP);
        let trimmed = trim_u16(&self.in_u16[..n]);
        if trimmed.is_empty() {
            return false;
        }

        // Copy into out_u16 replacing '/' with '\\' and stripping leading/trailing '\\'.
        let mut start = 0usize;
        let mut end = trimmed.len();
        while start < end && (trimmed[start] == b'\\' as u16 || trimmed[start] == b'/' as u16) {
            start += 1;
        }
        while end > start
            && (trimmed[end - 1] == b'\\' as u16 || trimmed[end - 1] == b'/' as u16)
        {
            end -= 1;
        }
        if start >= end {
            return false;
        }

        let mut len = 0usize;
        for &cu in &trimmed[start..end] {
            let mapped = if cu == b'/' as u16 { b'\\' as u16 } else { cu };
            push_u16(&mut self.out_u16, &mut len, mapped);
        }

        // Rewrite \Registry\Machine -> HKLM and \Registry\User -> HKCU (case-insensitive).
        let mut slice_start = 0usize;
        let mut hive_override: Option<u32> = None;
        let reg_mach = b"Registry\\Machine";
        let reg_user = b"Registry\\User";
        if starts_with_ascii_ci(&self.out_u16[..len], reg_mach)
            && (len == reg_mach.len() || self.out_u16[reg_mach.len()] == b'\\' as u16)
        {
            hive_override = Some(HIVE_HKLM);
            slice_start = reg_mach.len();
        } else if starts_with_ascii_ci(&self.out_u16[..len], reg_user)
            && (len == reg_user.len() || self.out_u16[reg_user.len()] == b'\\' as u16)
        {
            hive_override = Some(HIVE_HKCU);
            slice_start = reg_user.len();
        }

        // Parse segments from out_u16[slice_start..len].
        let mut seg_count = 0usize;
        let mut first_seen = hive_override.is_some();
        let mut hive_id = hive_override.unwrap_or(0);
        let mut cur = slice_start;
        while cur < len {
            while cur < len && self.out_u16[cur] == b'\\' as u16 {
                cur += 1;
            }
            if cur >= len {
                break;
            }
            let s_start = cur;
            while cur < len && self.out_u16[cur] != b'\\' as u16 {
                cur += 1;
            }
            let s_end = cur;
            if !first_seen {
                match parse_hive_alias(&self.out_u16[s_start..s_end]) {
                    Some(h) => {
                        hive_id = h;
                        first_seen = true;
                    }
                    None => return false,
                }
            } else if seg_count < MAX_SEGMENTS {
                self.segments[seg_count] = SpanOut {
                    off: s_start as u32,
                    len: (s_end - s_start) as u32,
                };
                seg_count += 1;
            }
        }

        if !first_seen {
            return false;
        }
        self.path_out = PathOut {
            valid: 1,
            hive_id,
            seg_count: seg_count as u32,
        };
        true
    }

    pub fn format_value(
        &mut self,
        val_type: u32,
        in_len: usize,
        dword_val: u32,
        qword_lo: u32,
        qword_hi: u32,
    ) -> usize {
        let mut pos = 0usize;
        match val_type {
            REG_SZ => {
                let n = core::cmp::min(in_len, IN_U16_CAP);
                push_u16(&mut self.out_u16, &mut pos, b'"' as u16);
                push_escaped_u16(&mut self.out_u16, &mut pos, &self.in_u16[..n]);
                push_u16(&mut self.out_u16, &mut pos, b'"' as u16);
            }
            REG_EXPAND_SZ => {
                let blen = self.utf16le_encode_buf(in_len);
                push_ascii(&mut self.out_u16, &mut pos, b"hex(2):");
                push_hex_csv_u16(&mut self.out_u16, &mut pos, &self.out_bytes[..blen]);
            }
            REG_DWORD => {
                push_ascii(&mut self.out_u16, &mut pos, b"dword:");
                for shift in (0..8).rev() {
                    let nib = ((dword_val >> (shift * 4)) & 0x0f) as usize;
                    push_u16(&mut self.out_u16, &mut pos, HEX_LOWER[nib] as u16);
                }
            }
            REG_BINARY => {
                let n = core::cmp::min(in_len, IN_BYTES_CAP);
                push_ascii(&mut self.out_u16, &mut pos, b"hex:");
                push_hex_csv_u16(&mut self.out_u16, &mut pos, &self.in_bytes[..n]);
            }
            REG_MULTI_SZ => {
                let blen = self.encode_multi_sz_buf(in_len);
                push_ascii(&mut self.out_u16, &mut pos, b"hex(7):");
                push_hex_csv_u16(&mut self.out_u16, &mut pos, &self.out_bytes[..blen]);
            }
            REG_QWORD => {
                let mut buf = [0u8; 8];
                buf[0..4].copy_from_slice(&qword_lo.to_le_bytes());
                buf[4..8].copy_from_slice(&qword_hi.to_le_bytes());
                push_ascii(&mut self.out_u16, &mut pos, b"hex(b):");
                push_hex_csv_u16(&mut self.out_u16, &mut pos, &buf);
            }
            REG_NONE => {
                let n = core::cmp::min(in_len, IN_BYTES_CAP);
                push_ascii(&mut self.out_u16, &mut pos, b"hex(0):");
                push_hex_csv_u16(&mut self.out_u16, &mut pos, &self.in_bytes[..n]);
            }
            _ => {}
        }
        pos
    }

    pub fn parse_value_literal(&mut self, in_len: usize) -> bool {
        self.parsed_out = ParsedValueOut::zeroed();
        let n = core::cmp::min(in_len, IN_U16_CAP);
        if n >= 2 && self.in_u16[0] == b'"' as u16 && self.in_u16[n - 1] == b'"' as u16 {
            let out_len = unescape_u16(&self.in_u16[1..n - 1], &mut self.out_u16);
            self.parsed_out = ParsedValueOut {
                valid: 1,
                val_type: REG_SZ,
                dword_val: 0,
                qword_lo: 0,
                qword_hi: 0,
                out_len: out_len as u32,
            };
            return true;
        }
        if starts_with_ascii(&self.in_u16[..n], b"dword:") {
            let val = parse_hex_int_u32(&self.in_u16[6..n]).unwrap_or(0);
            self.parsed_out = ParsedValueOut {
                valid: 1,
                val_type: REG_DWORD,
                dword_val: val,
                qword_lo: 0,
                qword_hi: 0,
                out_len: 0,
            };
            return true;
        }
        if starts_with_ascii(&self.in_u16[..n], b"hex(2):") {
            let blen = hex_csv_to_bytes_u16(&self.in_u16[7..n], &mut self.out_bytes);
            let ulen = utf16le_decode(&self.out_bytes[..blen], &mut self.out_u16);
            self.parsed_out = ParsedValueOut {
                valid: 1,
                val_type: REG_EXPAND_SZ,
                dword_val: 0,
                qword_lo: 0,
                qword_hi: 0,
                out_len: ulen as u32,
            };
            return true;
        }
        if starts_with_ascii(&self.in_u16[..n], b"hex(7):") {
            let blen = hex_csv_to_bytes_u16(&self.in_u16[7..n], &mut self.out_bytes);
            let copy = core::cmp::min(blen, IN_BYTES_CAP);
            self.in_bytes[..copy].copy_from_slice(&self.out_bytes[..copy]);
            let count = self.decode_multi_sz_buf(copy);
            self.parsed_out = ParsedValueOut {
                valid: 1,
                val_type: REG_MULTI_SZ,
                dword_val: 0,
                qword_lo: 0,
                qword_hi: 0,
                out_len: count as u32,
            };
            return true;
        }
        if starts_with_ascii(&self.in_u16[..n], b"hex(b):") {
            let blen = hex_csv_to_bytes_u16(&self.in_u16[7..n], &mut self.out_bytes);
            let mut buf = [0u8; 8];
            let copy = core::cmp::min(blen, 8);
            buf[..copy].copy_from_slice(&self.out_bytes[..copy]);
            let lo = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
            let hi = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]);
            self.parsed_out = ParsedValueOut {
                valid: 1,
                val_type: REG_QWORD,
                dword_val: 0,
                qword_lo: lo,
                qword_hi: hi,
                out_len: 8,
            };
            return true;
        }
        if starts_with_ascii(&self.in_u16[..n], b"hex:") {
            let blen = hex_csv_to_bytes_u16(&self.in_u16[4..n], &mut self.out_bytes);
            self.parsed_out = ParsedValueOut {
                valid: 1,
                val_type: REG_BINARY,
                dword_val: 0,
                qword_lo: 0,
                qword_hi: 0,
                out_len: blen as u32,
            };
            return true;
        }
        if starts_with_ascii(&self.in_u16[..n], b"hex(0):") {
            let blen = hex_csv_to_bytes_u16(&self.in_u16[7..n], &mut self.out_bytes);
            self.parsed_out = ParsedValueOut {
                valid: 1,
                val_type: REG_NONE,
                dword_val: 0,
                qword_lo: 0,
                qword_hi: 0,
                out_len: blen as u32,
            };
            return true;
        }
        false
    }
}

impl Default for RegistryCodecState {
    fn default() -> Self {
        Self::new()
    }
}

static mut STATE: RegistryCodecState = RegistryCodecState::new();

#[inline]
#[allow(static_mut_refs)]
fn state_mut() -> &'static mut RegistryCodecState {
    unsafe { &mut STATE }
}

#[inline]
#[allow(static_mut_refs)]
fn state_ref() -> &'static RegistryCodecState {
    unsafe { &STATE }
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_get_version() -> u32 {
    REGISTRY_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_in_bytes_ptr() -> *mut u8 {
    state_mut().in_bytes.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_out_bytes_ptr() -> *const u8 {
    state_ref().out_bytes.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_in_u16_ptr() -> *mut u16 {
    state_mut().in_u16.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_out_u16_ptr() -> *const u16 {
    state_ref().out_u16.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_segments_ptr() -> *const SpanOut {
    state_ref().segments.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_multi_items_ptr() -> *const SpanOut {
    state_ref().multi_items.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_path_out_ptr() -> *const PathOut {
    &state_ref().path_out
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_parsed_out_ptr() -> *const ParsedValueOut {
    &state_ref().parsed_out
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_escape_string(in_len: u32) -> u32 {
    state_mut().escape_reg_string(in_len as usize) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_unescape_string(in_len: u32) -> u32 {
    state_mut().unescape_reg_string(in_len as usize) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_utf16le_encode(in_len: u32) -> u32 {
    state_mut().utf16le_encode_buf(in_len as usize) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_utf16le_decode(in_len: u32) -> u32 {
    state_mut().utf16le_decode_buf(in_len as usize) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_encode_multi_sz(in_len: u32) -> u32 {
    state_mut().encode_multi_sz_buf(in_len as usize) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_decode_multi_sz(in_len: u32) -> u32 {
    state_mut().decode_multi_sz_buf(in_len as usize) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_bytes_to_hex_csv(in_len: u32) -> u32 {
    state_mut().bytes_to_hex_csv_buf(in_len as usize) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_hex_csv_to_bytes(in_len: u32) -> u32 {
    state_mut().hex_csv_to_bytes_buf(in_len as usize) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_normalize_path(in_len: u32) -> u32 {
    if state_mut().normalize_path(in_len as usize) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_format_value(
    val_type: u32,
    in_len: u32,
    dword_val: u32,
    qword_lo: u32,
    qword_hi: u32,
) -> u32 {
    state_mut().format_value(val_type, in_len as usize, dword_val, qword_lo, qword_hi) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_parse_value_literal(in_len: u32) -> u32 {
    if state_mut().parse_value_literal(in_len as usize) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_type_name_id(val_type: u32) -> u32 {
    match val_type {
        REG_SZ | REG_EXPAND_SZ | REG_BINARY | REG_DWORD | REG_MULTI_SZ | REG_QWORD => val_type,
        _ => REG_NONE,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_bench_normalize_batch(in_len: u32, count: u32) -> u32 {
    let s = state_mut();
    let mut ok = 0u32;
    for _ in 0..count {
        if s.normalize_path(in_len as usize) {
            ok = ok.wrapping_add(1);
        }
    }
    ok
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_bench_format_batch(
    val_type: u32,
    in_len: u32,
    dword_val: u32,
    count: u32,
) -> u32 {
    let s = state_mut();
    let mut total = 0u32;
    for _ in 0..count {
        total = total.wrapping_add(s.format_value(val_type, in_len as usize, dword_val, 0, 0) as u32);
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_u16(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    fn from_u16(u: &[u16]) -> String {
        String::from_utf16_lossy(u)
    }

    fn alloc_state() -> Box<RegistryCodecState> {
        unsafe {
            let layout = std::alloc::Layout::new::<RegistryCodecState>();
            let ptr = std::alloc::alloc_zeroed(layout) as *mut RegistryCodecState;
            Box::from_raw(ptr)
        }
    }

    #[test]
    fn normalizes_paths_and_aliases() {
        let mut s = alloc_state();
        let p = to_u16("  \\Registry\\Machine/Software\\Microsoft/Windows NT\\  ");
        s.in_u16[..p.len()].copy_from_slice(&p);
        assert!(s.normalize_path(p.len()));
        assert_eq!(s.path_out.hive_id, HIVE_HKLM);
        assert_eq!(s.path_out.seg_count, 3);
        let segs: Vec<String> = (0..3)
            .map(|i| {
                let sp = s.segments[i];
                from_u16(&s.out_u16[sp.off as usize..(sp.off + sp.len) as usize])
            })
            .collect();
        assert_eq!(segs, vec!["Software", "Microsoft", "Windows NT"]);
    }

    #[test]
    fn roundtrips_escape_and_unescape() {
        let mut s = alloc_state();
        let raw = to_u16("C:\\Win\\\"test\"\r\nline");
        s.in_u16[..raw.len()].copy_from_slice(&raw);
        let elen = s.escape_reg_string(raw.len());
        assert_eq!(from_u16(&s.out_u16[..elen]), "C:\\\\Win\\\\\\\"test\\\"\\r\\nline");

        s.in_u16[..elen].copy_from_slice(&s.out_u16[..elen]);
        let ulen = s.unescape_reg_string(elen);
        assert_eq!(from_u16(&s.out_u16[..ulen]), "C:\\Win\\\"test\"\r\nline");
    }

    #[test]
    fn formats_and_parses_all_value_types() {
        let mut s = alloc_state();

        // REG_DWORD
        let n = s.format_value(REG_DWORD, 0, 0x0000_07ce, 0, 0);
        assert_eq!(from_u16(&s.out_u16[..n]), "dword:000007ce");
        s.in_u16[..n].copy_from_slice(&s.out_u16[..n]);
        assert!(s.parse_value_literal(n));
        assert_eq!(s.parsed_out.val_type, REG_DWORD);
        assert_eq!(s.parsed_out.dword_val, 0x7ce);

        // REG_QWORD
        let n = s.format_value(REG_QWORD, 0, 0, 0x89ab_cdef, 0x0123_4567);
        assert_eq!(from_u16(&s.out_u16[..n]), "hex(b):ef,cd,ab,89,67,45,23,01");
        s.in_u16[..n].copy_from_slice(&s.out_u16[..n]);
        assert!(s.parse_value_literal(n));
        assert_eq!(s.parsed_out.val_type, REG_QWORD);
        assert_eq!(s.parsed_out.qword_lo, 0x89ab_cdef);
        assert_eq!(s.parsed_out.qword_hi, 0x0123_4567);

        // REG_BINARY
        let bin = [0xdeu8, 0xad, 0xbe, 0xef];
        s.in_bytes[..bin.len()].copy_from_slice(&bin);
        let n = s.format_value(REG_BINARY, bin.len(), 0, 0, 0);
        assert_eq!(from_u16(&s.out_u16[..n]), "hex:de,ad,be,ef");
        s.in_u16[..n].copy_from_slice(&s.out_u16[..n]);
        assert!(s.parse_value_literal(n));
        assert_eq!(s.parsed_out.val_type, REG_BINARY);
        assert_eq!(&s.out_bytes[..s.parsed_out.out_len as usize], &bin);
    }
}
