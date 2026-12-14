//! `rpcrt4.dll` DCE/RPC runtime: UUID generation/parsing, RPC string bindings,
//! binding handle management, NDR (Network Data Representation) little-endian
//! marshaling (`NdrBuffer`), connection-oriented DCE/RPC PDU framing,
//! WinINet/WinHTTP RPC (`ncacn_http` / MS-RPCH) HTTP/1.1 request/response
//! header parsing and cache state, and a local `RpcEndpointMapper`.

use std::collections::BTreeMap;
use std::fmt;

use super::cookie::{CacheControl, CacheLookup, HttpCache, UrlCacheEntry};
use super::{WinInetError, WinInetResult};

// ---------------------------------------------------------------------------
// UUID (`UuidCreate`, `UuidToString`, `UuidFromString`)
// ---------------------------------------------------------------------------

/// Microsoft / DCE-RPC UUID (GUID) in standard field layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Uuid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Uuid {
    pub const NIL: Self = Self {
        data1: 0,
        data2: 0,
        data3: 0,
        data4: [0; 8],
    };

    pub const fn is_nil(&self) -> bool {
        self.data1 == 0
            && self.data2 == 0
            && self.data3 == 0
            && matches!(self.data4, [0, 0, 0, 0, 0, 0, 0, 0])
    }

    /// Construct a version 4 RFC 4122 UUID from 16 raw bytes.
    pub const fn from_random_bytes(bytes: [u8; 16]) -> Self {
        let data1 = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let data2 = u16::from_be_bytes([bytes[4], bytes[5]]);
        let data3 = (u16::from_be_bytes([bytes[6], bytes[7]]) & 0x0fff) | 0x4000;
        let mut data4 = [
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
        ];
        data4[0] = (data4[0] & 0x3f) | 0x80;
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

    /// Deterministic v4 UUID derived from a 64-bit seed using SplitMix64.
    pub fn from_seed(seed: u64) -> Self {
        let a = splitmix64(seed);
        let b = splitmix64(a);
        let mut bytes = [0u8; 16];
        bytes[..8].copy_from_slice(&a.to_le_bytes());
        bytes[8..].copy_from_slice(&b.to_le_bytes());
        Self::from_random_bytes(bytes)
    }

    /// Encode in Microsoft mixed-endian wire format (data1/data2/data3 LE, data4 BE).
    pub fn to_le_bytes(&self) -> [u8; 16] {
        let mut out = [0u8; 16];
        out[0..4].copy_from_slice(&self.data1.to_le_bytes());
        out[4..6].copy_from_slice(&self.data2.to_le_bytes());
        out[6..8].copy_from_slice(&self.data3.to_le_bytes());
        out[8..16].copy_from_slice(&self.data4);
        out
    }

    /// Decode from Microsoft mixed-endian wire format.
    pub fn from_le_bytes(b: [u8; 16]) -> Self {
        let data1 = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
        let data2 = u16::from_le_bytes([b[4], b[5]]);
        let data3 = u16::from_le_bytes([b[6], b[7]]);
        let mut data4 = [0u8; 8];
        data4.copy_from_slice(&b[8..16]);
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

    /// Return the RFC 4122 version nibble (1..=5, or 0 for nil).
    pub const fn version(&self) -> u8 {
        ((self.data3 >> 12) & 0x0f) as u8
    }

    /// Return the RFC 4122 variant field (2 for standard DCE/RFC 4122).
    pub const fn variant(&self) -> u8 {
        if (self.data4[0] & 0x80) == 0 {
            0
        } else if (self.data4[0] & 0xc0) == 0x80 {
            2
        } else if (self.data4[0] & 0xe0) == 0xc0 {
            6
        } else {
            7
        }
    }

    /// Format as lowercase hyphenated string (`UuidToString`).
    pub fn to_string_lower(&self) -> String {
        format!(
            "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            self.data1,
            self.data2,
            self.data3,
            self.data4[0],
            self.data4[1],
            self.data4[2],
            self.data4[3],
            self.data4[4],
            self.data4[5],
            self.data4[6],
            self.data4[7],
        )
    }

    /// Format as uppercase hyphenated string.
    pub fn to_string_upper(&self) -> String {
        self.to_string_lower().to_ascii_uppercase()
    }

    /// Format as braced uppercase registry/COM GUID string `{XXXXXXXX-...}`.
    pub fn to_braced_string(&self) -> String {
        format!("{{{}}}", self.to_string_upper())
    }

    /// Compare two UUIDs per `UuidCompare` (-1, 0, or 1).
    pub fn compare(&self, other: &Self) -> i32 {
        match self.cmp(other) {
            std::cmp::Ordering::Less => -1,
            std::cmp::Ordering::Equal => 0,
            std::cmp::Ordering::Greater => 1,
        }
    }

    /// Compute the 16-bit `UuidHash` value used by Windows `rpcrt4.dll`.
    pub fn hash(&self) -> u16 {
        let d1_lo = (self.data1 & 0xffff) as u16;
        let d1_hi = (self.data1 >> 16) as u16;
        let d4_0 = u16::from_le_bytes([self.data4[0], self.data4[1]]);
        let d4_1 = u16::from_le_bytes([self.data4[2], self.data4[3]]);
        let d4_2 = u16::from_le_bytes([self.data4[4], self.data4[5]]);
        let d4_3 = u16::from_le_bytes([self.data4[6], self.data4[7]]);
        d1_lo
            .wrapping_add(d1_hi)
            .wrapping_add(self.data2)
            .wrapping_add(self.data3)
            .wrapping_add(d4_0)
            .wrapping_add(d4_1)
            .wrapping_add(d4_2)
            .wrapping_add(d4_3)
    }

    /// Parse a UUID string (`UuidFromString`), accepting optional `{...}` braces.
    pub fn from_str_uuid(input: &str) -> WinInetResult<Self> {
        let trimmed = input.trim();
        let inner = trimmed
            .strip_prefix('{')
            .and_then(|s| s.strip_suffix('}'))
            .unwrap_or(trimmed);

        let parts: Vec<&str> = inner.split('-').collect();
        if parts.len() != 5
            || parts[0].len() != 8
            || parts[1].len() != 4
            || parts[2].len() != 4
            || parts[3].len() != 4
            || parts[4].len() != 12
        {
            return Err(WinInetError::InvalidUuid(input.to_string()));
        }

        let data1 = u32::from_str_radix(parts[0], 16)
            .map_err(|_| WinInetError::InvalidUuid(input.to_string()))?;
        let data2 = u16::from_str_radix(parts[1], 16)
            .map_err(|_| WinInetError::InvalidUuid(input.to_string()))?;
        let data3 = u16::from_str_radix(parts[2], 16)
            .map_err(|_| WinInetError::InvalidUuid(input.to_string()))?;

        let d4_hi = u16::from_str_radix(parts[3], 16)
            .map_err(|_| WinInetError::InvalidUuid(input.to_string()))?;
        let d4_lo = u64::from_str_radix(parts[4], 16)
            .map_err(|_| WinInetError::InvalidUuid(input.to_string()))?;

        let mut data4 = [0u8; 8];
        data4[0..2].copy_from_slice(&d4_hi.to_be_bytes());
        let lo_bytes = d4_lo.to_be_bytes();
        data4[2..8].copy_from_slice(&lo_bytes[2..8]);

        Ok(Self {
            data1,
            data2,
            data3,
            data4,
        })
    }
}

impl fmt::Display for Uuid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_string_lower())
    }
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let mut z = x;
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

// ---------------------------------------------------------------------------
// RPC String Bindings (`RpcStringBindingCompose` / `RpcStringBindingParse`)
// ---------------------------------------------------------------------------

/// Parsed DCE/RPC string binding (`[uuid@]protseq:network_addr[endpoint,options]`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RpcStringBinding {
    pub object_uuid: Option<Uuid>,
    pub protseq: String,
    pub network_addr: String,
    pub endpoint: String,
    pub options: String,
}

impl RpcStringBinding {
    /// Parse comma-separated `Key=Value` binding options (such as
    /// `RpcProxy=host:443,HttpProxy=corp:8080,Security=Impersonation`).
    pub fn parse_options(&self) -> BTreeMap<String, String> {
        let mut map = BTreeMap::new();
        for part in split_unescaped(&self.options, ',') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(eq) = trimmed.find('=') {
                let key = trimmed[..eq].trim();
                let val = trimmed[eq + 1..].trim();
                if !key.is_empty() {
                    map.insert(key.to_string(), val.to_string());
                }
            } else {
                map.insert(trimmed.to_string(), String::new());
            }
        }
        map
    }
}

fn split_unescaped(s: &str, delim: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(&next) = chars.peek() {
                if next == delim || next == ']' {
                    cur.push(next);
                    chars.next();
                    continue;
                }
            }
            cur.push(c);
        } else if c == delim {
            out.push(cur);
            cur = String::new();
        } else {
            cur.push(c);
        }
    }
    out.push(cur);
    out
}

fn find_unescaped_char(s: &str, target: char) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && i + 1 < bytes.len() {
            let next = bytes[i + 1];
            if next == target as u8 || next == b']' {
                i += 2;
                continue;
            }
        }
        if b == target as u8 {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// Compose a DCE/RPC string binding (`RpcStringBindingCompose`).
pub fn rpc_string_binding_compose(
    object_uuid: Option<Uuid>,
    protseq: Option<&str>,
    network_addr: Option<&str>,
    endpoint: Option<&str>,
    options: Option<&str>,
) -> WinInetResult<String> {
    let ps = protseq.unwrap_or("").trim();
    if ps.is_empty() {
        return Err(WinInetError::InvalidStringBinding(
            "protocol sequence cannot be empty".to_string(),
        ));
    }
    let mut out = String::new();
    if let Some(uuid) = object_uuid {
        if !uuid.is_nil() {
            out.push_str(&uuid.to_string_lower());
            out.push('@');
        }
    }
    out.push_str(ps);
    out.push(':');
    if let Some(addr) = network_addr {
        out.push_str(addr.trim());
    }
    let ep = endpoint.unwrap_or("").trim();
    let opt = options.unwrap_or("").trim();
    if !ep.is_empty() || !opt.is_empty() {
        out.push('[');
        out.push_str(ep);
        if !opt.is_empty() {
            out.push(',');
            out.push_str(opt);
        }
        out.push(']');
    }
    Ok(out)
}

/// Parse a DCE/RPC string binding (`RpcStringBindingParse`).
pub fn rpc_string_binding_parse(string_binding: &str) -> WinInetResult<RpcStringBinding> {
    let trimmed = string_binding.trim();
    if trimmed.is_empty() {
        return Err(WinInetError::InvalidStringBinding("empty string binding".to_string()));
    }

    let (object_uuid, rest) = match trimmed.find('@') {
        Some(idx) => {
            let uuid = Uuid::from_str_uuid(&trimmed[..idx])?;
            (Some(uuid), &trimmed[idx + 1..])
        }
        None => (None, trimmed),
    };

    let Some(colon) = rest.find(':') else {
        return Err(WinInetError::InvalidStringBinding(format!(
            "missing ':' after protocol sequence in '{string_binding}'"
        )));
    };

    let protseq = rest[..colon].trim().to_string();
    if protseq.is_empty() {
        return Err(WinInetError::InvalidStringBinding(
            "empty protocol sequence".to_string(),
        ));
    }

    let after_colon = &rest[colon + 1..];
    let (network_addr, endpoint, options) = match after_colon.find('[') {
        Some(open_idx) => {
            if !after_colon.ends_with(']') {
                return Err(WinInetError::InvalidStringBinding(format!(
                    "unclosed '[' in '{string_binding}'"
                )));
            }
            let addr = after_colon[..open_idx].trim().to_string();
            let bracket_inner = &after_colon[open_idx + 1..after_colon.len() - 1];
            match find_unescaped_char(bracket_inner, ',') {
                Some(comma) => (
                    addr,
                    bracket_inner[..comma].trim().to_string(),
                    bracket_inner[comma + 1..].trim().to_string(),
                ),
                None => (addr, bracket_inner.trim().to_string(), String::new()),
            }
        }
        None => (after_colon.trim().to_string(), String::new(), String::new()),
    };

    Ok(RpcStringBinding {
        object_uuid,
        protseq,
        network_addr,
        endpoint,
        options,
    })
}

// ---------------------------------------------------------------------------
// NDR (Network Data Representation) Little-Endian Encoder / Decoder
// ---------------------------------------------------------------------------

/// Little-endian DCE/RPC NDR marshaling buffer supporting primitive alignment,
/// conformant UTF-16LE and ASCII strings, conformant arrays, structs, and unique pointers.
#[derive(Debug, Clone, Default)]
pub struct NdrBuffer {
    data: Vec<u8>,
    cursor: usize,
    next_referent_id: u32,
}

impl NdrBuffer {
    pub fn new() -> Self {
        Self {
            data: Vec::new(),
            cursor: 0,
            next_referent_id: 0x0002_0000,
        }
    }

    pub fn from_bytes(bytes: Vec<u8>) -> Self {
        Self {
            data: bytes,
            cursor: 0,
            next_referent_id: 0x0002_0000,
        }
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.data
    }

    pub fn into_bytes(self) -> Vec<u8> {
        self.data
    }

    pub fn position(&self) -> usize {
        self.cursor
    }

    pub fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.cursor)
    }

    pub fn reset_cursor(&mut self) {
        self.cursor = 0;
    }

    /// Pad write buffer to an `align`-byte boundary (1, 2, 4, or 8).
    pub fn align_write(&mut self, align: usize) {
        if align <= 1 {
            return;
        }
        let rem = self.data.len() % align;
        if rem != 0 {
            self.data.resize(self.data.len() + (align - rem), 0);
        }
    }

    /// Advance read cursor to an `align`-byte boundary.
    pub fn align_read(&mut self, align: usize) -> WinInetResult<()> {
        if align <= 1 {
            return Ok(());
        }
        let rem = self.cursor % align;
        if rem != 0 {
            let next = self.cursor + (align - rem);
            if next > self.data.len() {
                return Err(WinInetError::NdrError(
                    "unexpected end of buffer during alignment".to_string(),
                ));
            }
            self.cursor = next;
        }
        Ok(())
    }

    fn read_exact(&mut self, n: usize) -> WinInetResult<&[u8]> {
        if self.cursor.saturating_add(n) > self.data.len() {
            return Err(WinInetError::NdrError(format!(
                "buffer underrun: needed {n} bytes at offset {}, len {}",
                self.cursor,
                self.data.len()
            )));
        }
        let slice = &self.data[self.cursor..self.cursor + n];
        self.cursor += n;
        Ok(slice)
    }

    pub fn write_u8(&mut self, v: u8) {
        self.data.push(v);
    }

    pub fn read_u8(&mut self) -> WinInetResult<u8> {
        Ok(self.read_exact(1)?[0])
    }

    pub fn write_u16(&mut self, v: u16) {
        self.align_write(2);
        self.data.extend_from_slice(&v.to_le_bytes());
    }

    pub fn read_u16(&mut self) -> WinInetResult<u16> {
        self.align_read(2)?;
        let b = self.read_exact(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    pub fn write_i16(&mut self, v: i16) {
        self.write_u16(v as u16);
    }

    pub fn read_i16(&mut self) -> WinInetResult<i16> {
        Ok(self.read_u16()? as i16)
    }

    pub fn write_u32(&mut self, v: u32) {
        self.align_write(4);
        self.data.extend_from_slice(&v.to_le_bytes());
    }

    pub fn read_u32(&mut self) -> WinInetResult<u32> {
        self.align_read(4)?;
        let b = self.read_exact(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    pub fn write_i32(&mut self, v: i32) {
        self.write_u32(v as u32);
    }

    pub fn read_i32(&mut self) -> WinInetResult<i32> {
        Ok(self.read_u32()? as i32)
    }

    pub fn write_u64(&mut self, v: u64) {
        self.align_write(8);
        self.data.extend_from_slice(&v.to_le_bytes());
    }

    pub fn read_u64(&mut self) -> WinInetResult<u64> {
        self.align_read(8)?;
        let b = self.read_exact(8)?;
        Ok(u64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    pub fn write_i64(&mut self, v: i64) {
        self.write_u64(v as u64);
    }

    pub fn read_i64(&mut self) -> WinInetResult<i64> {
        Ok(self.read_u64()? as i64)
    }

    pub fn write_f32(&mut self, v: f32) {
        self.write_u32(v.to_bits());
    }

    pub fn read_f32(&mut self) -> WinInetResult<f32> {
        Ok(f32::from_bits(self.read_u32()?))
    }

    pub fn write_f64(&mut self, v: f64) {
        self.write_u64(v.to_bits());
    }

    pub fn read_f64(&mut self) -> WinInetResult<f64> {
        Ok(f64::from_bits(self.read_u64()?))
    }

    pub fn write_bool(&mut self, v: bool) {
        self.write_u8(u8::from(v));
    }

    pub fn read_bool(&mut self) -> WinInetResult<bool> {
        Ok(self.read_u8()? != 0)
    }

    /// Write a 20-byte NDR context handle (`attributes: u32`, `uuid: Uuid`).
    pub fn write_context_handle(&mut self, attributes: u32, uuid: &Uuid) {
        self.write_u32(attributes);
        self.write_uuid(uuid);
    }

    /// Read a 20-byte NDR context handle (`attributes: u32`, `uuid: Uuid`).
    pub fn read_context_handle(&mut self) -> WinInetResult<(u32, Uuid)> {
        let attributes = self.read_u32()?;
        let uuid = self.read_uuid()?;
        Ok((attributes, uuid))
    }

    pub fn write_uuid(&mut self, uuid: &Uuid) {
        self.align_write(4);
        self.data.extend_from_slice(&uuid.to_le_bytes());
    }

    pub fn read_uuid(&mut self) -> WinInetResult<Uuid> {
        self.align_read(4)?;
        let b = self.read_exact(16)?;
        let mut arr = [0u8; 16];
        arr.copy_from_slice(b);
        Ok(Uuid::from_le_bytes(arr))
    }

    /// Write an NDR unique pointer referent ID (`0` for `None`, non-zero referent ID for `Some`).
    pub fn write_unique_ptr_ref(&mut self, is_present: bool) -> u32 {
        if is_present {
            let id = self.next_referent_id;
            self.next_referent_id = self.next_referent_id.wrapping_add(4);
            self.write_u32(id);
            id
        } else {
            self.write_u32(0);
            0
        }
    }

    /// Read an NDR unique pointer referent ID; returns `true` if non-null.
    pub fn read_unique_ptr_ref(&mut self) -> WinInetResult<bool> {
        Ok(self.read_u32()? != 0)
    }

    /// Write a conformant-varying UTF-16LE string (`[max_count][offset=0][actual_count][utf16..., 0]`).
    pub fn write_conformant_wstring(&mut self, s: &str) {
        let mut units: Vec<u16> = s.encode_utf16().collect();
        units.push(0);
        let count = units.len() as u32;
        self.write_u32(count); // max_count
        self.write_u32(0); // offset
        self.write_u32(count); // actual_count
        for u in units {
            self.write_u16(u);
        }
    }

    /// Read a conformant-varying UTF-16LE string.
    pub fn read_conformant_wstring(&mut self) -> WinInetResult<String> {
        let max_count = self.read_u32()?;
        let offset = self.read_u32()?;
        let actual_count = self.read_u32()?;
        if offset > max_count || actual_count > max_count.saturating_sub(offset) {
            return Err(WinInetError::NdrError(
                "invalid conformant string bounds".to_string(),
            ));
        }
        let needed_bytes = (actual_count as usize)
            .checked_mul(2)
            .ok_or_else(|| WinInetError::NdrError("conformant wstring size overflow".to_string()))?;
        if needed_bytes > self.remaining() {
            return Err(WinInetError::NdrError(format!(
                "conformant wstring underrun: needed {needed_bytes} bytes, remaining {}",
                self.remaining()
            )));
        }
        let mut units = Vec::with_capacity(actual_count as usize);
        for _ in 0..actual_count {
            units.push(self.read_u16()?);
        }
        if units.last() == Some(&0) {
            units.pop();
        }
        String::from_utf16(&units)
            .map_err(|_| WinInetError::NdrError("invalid UTF-16 sequence in NDR string".to_string()))
    }

    /// Write a conformant-varying ASCII/UTF-8 string (`[max_count][offset=0][actual_count][bytes..., 0]`).
    pub fn write_conformant_astring(&mut self, s: &str) {
        let mut bytes = s.as_bytes().to_vec();
        bytes.push(0);
        let count = bytes.len() as u32;
        self.write_u32(count);
        self.write_u32(0);
        self.write_u32(count);
        self.data.extend_from_slice(&bytes);
    }

    /// Read a conformant-varying ASCII/UTF-8 string.
    pub fn read_conformant_astring(&mut self) -> WinInetResult<String> {
        let max_count = self.read_u32()?;
        let offset = self.read_u32()?;
        let actual_count = self.read_u32()?;
        if offset > max_count || actual_count > max_count.saturating_sub(offset) {
            return Err(WinInetError::NdrError(
                "invalid conformant string bounds".to_string(),
            ));
        }
        let count = actual_count as usize;
        if count > self.remaining() {
            return Err(WinInetError::NdrError(format!(
                "conformant astring underrun: needed {count} bytes, remaining {}",
                self.remaining()
            )));
        }
        let raw = self.read_exact(count)?.to_vec();
        let trimmed = match raw.last() {
            Some(&0) => &raw[..raw.len() - 1],
            _ => &raw[..],
        };
        String::from_utf8(trimmed.to_vec())
            .map_err(|_| WinInetError::NdrError("invalid UTF-8 in NDR string".to_string()))
    }

    /// Write a conformant byte array (`[max_count: u32][bytes...]`).
    pub fn write_conformant_bytes(&mut self, bytes: &[u8]) {
        self.write_u32(bytes.len() as u32);
        self.data.extend_from_slice(bytes);
    }

    /// Read a conformant byte array.
    pub fn read_conformant_bytes(&mut self) -> WinInetResult<Vec<u8>> {
        let count = self.read_u32()? as usize;
        if count > self.remaining() {
            return Err(WinInetError::NdrError(format!(
                "conformant bytes underrun: needed {count} bytes, remaining {}",
                self.remaining()
            )));
        }
        Ok(self.read_exact(count)?.to_vec())
    }

    /// Write a conformant `u32` array (`[max_count: u32][u32...]`).
    pub fn write_conformant_u32_array(&mut self, items: &[u32]) {
        self.write_u32(items.len() as u32);
        for &item in items {
            self.write_u32(item);
        }
    }

    /// Read a conformant `u32` array.
    pub fn read_conformant_u32_array(&mut self) -> WinInetResult<Vec<u32>> {
        let count = self.read_u32()? as usize;
        let needed_bytes = count
            .checked_mul(4)
            .ok_or_else(|| WinInetError::NdrError("conformant u32 array size overflow".to_string()))?;
        if needed_bytes > self.remaining() {
            return Err(WinInetError::NdrError(format!(
                "conformant u32 array underrun: needed {needed_bytes} bytes, remaining {}",
                self.remaining()
            )));
        }
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            out.push(self.read_u32()?);
        }
        Ok(out)
    }

    /// Write a struct by aligning to its natural alignment before executing `f`.
    pub fn write_struct<F: FnOnce(&mut Self)>(&mut self, struct_align: usize, f: F) {
        self.align_write(struct_align);
        f(self);
    }

    /// Read a struct by aligning to its natural alignment before executing `f`.
    pub fn read_struct<T, F: FnOnce(&mut Self) -> WinInetResult<T>>(
        &mut self,
        struct_align: usize,
        f: F,
    ) -> WinInetResult<T> {
        self.align_read(struct_align)?;
        f(self)
    }
}

// ---------------------------------------------------------------------------
// DCE/RPC Connection-Oriented PDU Framing & Constants (`MS-RPCE` / DCE 1.1)
// ---------------------------------------------------------------------------

/// Standard NDR 32-bit transfer syntax UUID (`8a885d04-1ceb-11c9-9fe8-08002b104860`, v2.0).
pub const NDR_TRANSFER_SYNTAX_UUID: Uuid = Uuid {
    data1: 0x8a88_5d04,
    data2: 0x1ceb,
    data3: 0x11c9,
    data4: [0x9f, 0xe8, 0x08, 0x00, 0x2b, 0x10, 0x48, 0x60],
};

/// Little-endian ASCII / IEEE 754 NDR data representation label.
pub const NDR_PACKED_DREP_LE: [u8; 4] = [0x10, 0x00, 0x00, 0x00];

pub const PFC_FIRST_FRAG: u8 = 0x01;
pub const PFC_LAST_FRAG: u8 = 0x02;
pub const PFC_PENDING_CANCEL: u8 = 0x04;
pub const PFC_CONC_MPX: u8 = 0x10;
pub const PFC_DID_NOT_EXECUTE: u8 = 0x20;
pub const PFC_OBJECT_UUID: u8 = 0x80;

pub const NCA_S_OP_RNG_ERROR: u32 = 0x1c01_0002;
pub const NCA_S_FAULT_NDR: u32 = 0x1c00_001c;
pub const NCA_S_UNSUPPORTED_TYPE: u32 = 0x1c01_0017;

pub const RPC_C_AUTHN_NONE: u32 = 0;
pub const RPC_C_AUTHN_GSS_NEGOTIATE: u32 = 9;
pub const RPC_C_AUTHN_WINNT: u32 = 10;
pub const RPC_C_AUTHN_GSS_SCHANNEL: u32 = 14;
pub const RPC_C_AUTHN_GSS_KERBEROS: u32 = 16;
pub const RPC_C_AUTHN_DEFAULT: u32 = 0xffff_ffff;

pub const RPC_C_AUTHN_LEVEL_DEFAULT: u32 = 0;
pub const RPC_C_AUTHN_LEVEL_NONE: u32 = 1;
pub const RPC_C_AUTHN_LEVEL_CONNECT: u32 = 2;
pub const RPC_C_AUTHN_LEVEL_CALL: u32 = 3;
pub const RPC_C_AUTHN_LEVEL_PKT: u32 = 4;
pub const RPC_C_AUTHN_LEVEL_PKT_INTEGRITY: u32 = 5;
pub const RPC_C_AUTHN_LEVEL_PKT_PRIVACY: u32 = 6;

/// DCE/RPC connection-oriented PDU type (`MS-RPCE` section 2.2.1.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum RpcPduType {
    Request = 0,
    Response = 2,
    Fault = 3,
    Bind = 11,
    BindAck = 12,
    BindNak = 13,
    AlterContext = 14,
    AlterContextResp = 15,
    Shutdown = 17,
    CoCancel = 18,
    Orphaned = 19,
}

impl RpcPduType {
    pub fn from_u8(v: u8) -> WinInetResult<Self> {
        match v {
            0 => Ok(Self::Request),
            2 => Ok(Self::Response),
            3 => Ok(Self::Fault),
            11 => Ok(Self::Bind),
            12 => Ok(Self::BindAck),
            13 => Ok(Self::BindNak),
            14 => Ok(Self::AlterContext),
            15 => Ok(Self::AlterContextResp),
            17 => Ok(Self::Shutdown),
            18 => Ok(Self::CoCancel),
            19 => Ok(Self::Orphaned),
            other => Err(WinInetError::NdrError(format!(
                "unsupported DCE/RPC PDU type: {other}"
            ))),
        }
    }
}

/// 16-byte DCE/RPC 5.0 connection-oriented common PDU header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RpcPduHeader {
    pub rpc_vers: u8,
    pub rpc_vers_minor: u8,
    pub ptype: RpcPduType,
    pub pfc_flags: u8,
    pub packed_drep: [u8; 4],
    pub frag_length: u16,
    pub auth_length: u16,
    pub call_id: u32,
}

impl RpcPduHeader {
    pub const SIZE: usize = 16;

    pub fn new(ptype: RpcPduType, pfc_flags: u8, frag_length: u16, call_id: u32) -> Self {
        Self {
            rpc_vers: 5,
            rpc_vers_minor: 0,
            ptype,
            pfc_flags,
            packed_drep: NDR_PACKED_DREP_LE,
            frag_length,
            auth_length: 0,
            call_id,
        }
    }

    pub fn encode(&self) -> [u8; Self::SIZE] {
        let mut out = [0u8; Self::SIZE];
        out[0] = self.rpc_vers;
        out[1] = self.rpc_vers_minor;
        out[2] = self.ptype as u8;
        out[3] = self.pfc_flags;
        out[4..8].copy_from_slice(&self.packed_drep);
        out[8..10].copy_from_slice(&self.frag_length.to_le_bytes());
        out[10..12].copy_from_slice(&self.auth_length.to_le_bytes());
        out[12..16].copy_from_slice(&self.call_id.to_le_bytes());
        out
    }

    pub fn decode(bytes: &[u8]) -> WinInetResult<Self> {
        if bytes.len() < Self::SIZE {
            return Err(WinInetError::NdrError(format!(
                "truncated DCE/RPC PDU header: {} bytes",
                bytes.len()
            )));
        }
        let rpc_vers = bytes[0];
        let rpc_vers_minor = bytes[1];
        if rpc_vers != 5 || rpc_vers_minor != 0 {
            return Err(WinInetError::NdrError(format!(
                "unsupported DCE/RPC version {rpc_vers}.{rpc_vers_minor}"
            )));
        }
        let ptype = RpcPduType::from_u8(bytes[2])?;
        let pfc_flags = bytes[3];
        let mut packed_drep = [0u8; 4];
        packed_drep.copy_from_slice(&bytes[4..8]);
        let frag_length = u16::from_le_bytes([bytes[8], bytes[9]]);
        let auth_length = u16::from_le_bytes([bytes[10], bytes[11]]);
        let call_id = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        if (frag_length as usize) < Self::SIZE || (frag_length as usize) > bytes.len() {
            return Err(WinInetError::NdrError(format!(
                "invalid DCE/RPC frag_length {frag_length} for buffer len {}",
                bytes.len()
            )));
        }
        Ok(Self {
            rpc_vers,
            rpc_vers_minor,
            ptype,
            pfc_flags,
            packed_drep,
            frag_length,
            auth_length,
            call_id,
        })
    }
}

/// Connection-oriented DCE/RPC Request PDU (`ptype = 0`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcRequestPdu {
    pub call_id: u32,
    pub context_id: u16,
    pub opnum: u16,
    pub object_uuid: Option<Uuid>,
    pub stub_data: Vec<u8>,
}

impl RpcRequestPdu {
    pub fn encode(&self) -> WinInetResult<Vec<u8>> {
        let mut flags = PFC_FIRST_FRAG | PFC_LAST_FRAG;
        let obj_len = if self.object_uuid.is_some() {
            flags |= PFC_OBJECT_UUID;
            16
        } else {
            0
        };
        let total = RpcPduHeader::SIZE + 8 + obj_len + self.stub_data.len();
        let frag_length = u16::try_from(total)
            .map_err(|_| WinInetError::NdrError("request PDU exceeds 65535 bytes".to_string()))?;
        let header = RpcPduHeader::new(RpcPduType::Request, flags, frag_length, self.call_id);
        let mut out = Vec::with_capacity(total);
        out.extend_from_slice(&header.encode());
        out.extend_from_slice(&(self.stub_data.len() as u32).to_le_bytes()); // alloc_hint
        out.extend_from_slice(&self.context_id.to_le_bytes());
        out.extend_from_slice(&self.opnum.to_le_bytes());
        if let Some(uuid) = &self.object_uuid {
            out.extend_from_slice(&uuid.to_le_bytes());
        }
        out.extend_from_slice(&self.stub_data);
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> WinInetResult<Self> {
        let header = RpcPduHeader::decode(bytes)?;
        if header.ptype != RpcPduType::Request {
            return Err(WinInetError::NdrError(format!(
                "expected Request PDU, got {:?}",
                header.ptype
            )));
        }
        let frag = &bytes[..header.frag_length as usize];
        let mut off = RpcPduHeader::SIZE;
        if off + 8 > frag.len() {
            return Err(WinInetError::NdrError("truncated Request PDU body".to_string()));
        }
        let _alloc_hint = u32::from_le_bytes([frag[off], frag[off + 1], frag[off + 2], frag[off + 3]]);
        let context_id = u16::from_le_bytes([frag[off + 4], frag[off + 5]]);
        let opnum = u16::from_le_bytes([frag[off + 6], frag[off + 7]]);
        off += 8;
        let object_uuid = if (header.pfc_flags & PFC_OBJECT_UUID) != 0 {
            if off + 16 > frag.len() {
                return Err(WinInetError::NdrError(
                    "truncated Request PDU object UUID".to_string(),
                ));
            }
            let mut raw = [0u8; 16];
            raw.copy_from_slice(&frag[off..off + 16]);
            off += 16;
            Some(Uuid::from_le_bytes(raw))
        } else {
            None
        };
        let auth_tail = if header.auth_length > 0 {
            (header.auth_length as usize).saturating_add(8)
        } else {
            0
        };
        if off + auth_tail > frag.len() {
            return Err(WinInetError::NdrError(
                "invalid Request PDU auth_length".to_string(),
            ));
        }
        let stub_data = frag[off..frag.len() - auth_tail].to_vec();
        Ok(Self {
            call_id: header.call_id,
            context_id,
            opnum,
            object_uuid,
            stub_data,
        })
    }
}

/// Connection-oriented DCE/RPC Response PDU (`ptype = 2`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcResponsePdu {
    pub call_id: u32,
    pub context_id: u16,
    pub cancel_count: u8,
    pub stub_data: Vec<u8>,
}

impl RpcResponsePdu {
    pub fn encode(&self) -> WinInetResult<Vec<u8>> {
        let total = RpcPduHeader::SIZE + 8 + self.stub_data.len();
        let frag_length = u16::try_from(total)
            .map_err(|_| WinInetError::NdrError("response PDU exceeds 65535 bytes".to_string()))?;
        let header = RpcPduHeader::new(
            RpcPduType::Response,
            PFC_FIRST_FRAG | PFC_LAST_FRAG,
            frag_length,
            self.call_id,
        );
        let mut out = Vec::with_capacity(total);
        out.extend_from_slice(&header.encode());
        out.extend_from_slice(&(self.stub_data.len() as u32).to_le_bytes()); // alloc_hint
        out.extend_from_slice(&self.context_id.to_le_bytes());
        out.push(self.cancel_count);
        out.push(0); // reserved
        out.extend_from_slice(&self.stub_data);
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> WinInetResult<Self> {
        let header = RpcPduHeader::decode(bytes)?;
        if header.ptype != RpcPduType::Response {
            return Err(WinInetError::NdrError(format!(
                "expected Response PDU, got {:?}",
                header.ptype
            )));
        }
        let frag = &bytes[..header.frag_length as usize];
        let off = RpcPduHeader::SIZE;
        if off + 8 > frag.len() {
            return Err(WinInetError::NdrError("truncated Response PDU body".to_string()));
        }
        let context_id = u16::from_le_bytes([frag[off + 4], frag[off + 5]]);
        let cancel_count = frag[off + 6];
        let stub_data = frag[off + 8..].to_vec();
        Ok(Self {
            call_id: header.call_id,
            context_id,
            cancel_count,
            stub_data,
        })
    }
}

/// Connection-oriented DCE/RPC Fault PDU (`ptype = 3`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcFaultPdu {
    pub call_id: u32,
    pub context_id: u16,
    pub status: u32,
}

impl RpcFaultPdu {
    pub fn encode(&self) -> Vec<u8> {
        let total = RpcPduHeader::SIZE + 16;
        let header = RpcPduHeader::new(
            RpcPduType::Fault,
            PFC_FIRST_FRAG | PFC_LAST_FRAG | PFC_DID_NOT_EXECUTE,
            total as u16,
            self.call_id,
        );
        let mut out = Vec::with_capacity(total);
        out.extend_from_slice(&header.encode());
        out.extend_from_slice(&0u32.to_le_bytes()); // alloc_hint
        out.extend_from_slice(&self.context_id.to_le_bytes());
        out.push(0); // cancel_count
        out.push(0); // reserved
        out.extend_from_slice(&self.status.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // reserved2
        out
    }

    pub fn decode(bytes: &[u8]) -> WinInetResult<Self> {
        let header = RpcPduHeader::decode(bytes)?;
        if header.ptype != RpcPduType::Fault {
            return Err(WinInetError::NdrError(format!(
                "expected Fault PDU, got {:?}",
                header.ptype
            )));
        }
        let frag = &bytes[..header.frag_length as usize];
        let off = RpcPduHeader::SIZE;
        if off + 12 > frag.len() {
            return Err(WinInetError::NdrError("truncated Fault PDU body".to_string()));
        }
        let context_id = u16::from_le_bytes([frag[off + 4], frag[off + 5]]);
        let status = u32::from_le_bytes([frag[off + 8], frag[off + 9], frag[off + 10], frag[off + 11]]);
        Ok(Self {
            call_id: header.call_id,
            context_id,
            status,
        })
    }
}

// ---------------------------------------------------------------------------
// WinINet / WinHTTP RPC (`ncacn_http` / MS-RPCH) HTTP/1.1 Parser & Cache State
// ---------------------------------------------------------------------------

/// Validate an RFC 7230 HTTP header field name (`tchar` token).
fn is_valid_http_token(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'!' | b'#'
                        | b'$'
                        | b'%'
                        | b'&'
                        | b'\''
                        | b'*'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
        })
}

/// Validate an HTTP header value (reject embedded CR/LF/NUL header injection).
fn is_valid_http_header_value(val: &str) -> bool {
    val.bytes()
        .all(|b| b == b'\t' || (0x20..=0x7e).contains(&b) || b >= 0x80)
}

fn find_header_end(raw: &[u8]) -> Option<(usize, usize)> {
    for i in 0..raw.len() {
        if i + 4 <= raw.len() && &raw[i..i + 4] == b"\r\n\r\n" {
            return Some((i, i + 4));
        }
        if i + 2 <= raw.len() && &raw[i..i + 2] == b"\n\n" {
            return Some((i, i + 2));
        }
    }
    None
}

fn decode_chunked_body(raw: &[u8]) -> WinInetResult<Vec<u8>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    loop {
        let line_end = raw[pos..]
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or_else(|| WinInetError::InvalidHeader("unterminated chunk size line".to_string()))?;
        let line = std::str::from_utf8(&raw[pos..pos + line_end])
            .map_err(|_| WinInetError::InvalidHeader("non-UTF8 chunk size line".to_string()))?;
        let size_hex = line.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(size_hex, 16)
            .map_err(|_| WinInetError::InvalidHeader(format!("invalid chunk size '{size_hex}'")))?;
        pos += line_end + 2;

        if chunk_size == 0 {
            // Optional trailer headers terminated by CRLF
            if pos + 2 <= raw.len() && &raw[pos..pos + 2] == b"\r\n" {
                return Ok(out);
            }
            if pos == raw.len() {
                return Ok(out);
            }
            if let Some(end) = raw[pos..].windows(4).position(|w| w == b"\r\n\r\n") {
                let _ = end;
                return Ok(out);
            }
            return Ok(out);
        }

        if pos.saturating_add(chunk_size).saturating_add(2) > raw.len() {
            return Err(WinInetError::InvalidHeader(
                "truncated chunked HTTP body".to_string(),
            ));
        }
        out.extend_from_slice(&raw[pos..pos + chunk_size]);
        pos += chunk_size;
        if &raw[pos..pos + 2] != b"\r\n" {
            return Err(WinInetError::InvalidHeader(
                "missing CRLF after chunk payload".to_string(),
            ));
        }
        pos += 2;
    }
}

fn parse_header_lines(lines: &[&str]) -> WinInetResult<Vec<(String, String)>> {
    let mut headers = Vec::with_capacity(lines.len());
    for &line in lines {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.is_empty() {
            continue;
        }
        let Some(colon) = line.find(':') else {
            return Err(WinInetError::InvalidHeader(format!(
                "missing ':' in header line '{line}'"
            )));
        };
        let name = line[..colon].trim();
        let value = line[colon + 1..].trim();
        if !is_valid_http_token(name) {
            return Err(WinInetError::InvalidHeader(format!(
                "invalid HTTP header name '{name}'"
            )));
        }
        if !is_valid_http_header_value(value) {
            return Err(WinInetError::InvalidHeader(format!(
                "invalid HTTP header value for '{name}'"
            )));
        }
        headers.push((name.to_string(), value.to_string()));
    }
    Ok(headers)
}

fn has_chunked_encoding(headers: &[(String, String)]) -> bool {
    headers.iter().any(|(k, v)| {
        k.eq_ignore_ascii_case("transfer-encoding")
            && v.split(',')
                .any(|tok| tok.trim().eq_ignore_ascii_case("chunked"))
    })
}

fn parse_content_length(headers: &[(String, String)]) -> WinInetResult<Option<usize>> {
    let mut parsed: Option<usize> = None;
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("content-length") {
            let len = v.trim().parse::<usize>().map_err(|_| {
                WinInetError::InvalidHeader(format!("invalid Content-Length '{v}'"))
            })?;
            if let Some(prev) = parsed {
                if prev != len {
                    return Err(WinInetError::InvalidHeader(
                        "conflicting Content-Length headers".to_string(),
                    ));
                }
            }
            parsed = Some(len);
        }
    }
    Ok(parsed)
}

/// Parsed HTTP/1.x request used by WinINet / WinHTTP RPC (`ncacn_http` / MS-RPCH).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcHttpRequest {
    pub method: String,
    pub target: String,
    pub http_version: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl RpcHttpRequest {
    /// Build an authentic MS-RPCH `RPC_IN_DATA` virtual channel request.
    pub fn rpc_in_data(
        proxy_host: &str,
        target_server: &str,
        target_port: u16,
        body: Vec<u8>,
    ) -> Self {
        let target = format!("/rpc/rpcproxy.dll?{target_server}:{target_port}");
        let headers = vec![
            ("Accept".to_string(), "application/rpc".to_string()),
            ("User-Agent".to_string(), "MSRPC".to_string()),
            ("Host".to_string(), proxy_host.to_string()),
            ("Connection".to_string(), "Keep-Alive".to_string()),
            ("Cache-Control".to_string(), "no-cache".to_string()),
            ("Pragma".to_string(), "no-cache".to_string()),
            ("Content-Length".to_string(), body.len().to_string()),
        ];
        Self {
            method: "RPC_IN_DATA".to_string(),
            target,
            http_version: "HTTP/1.1".to_string(),
            headers,
            body,
        }
    }

    /// Build an authentic MS-RPCH `RPC_OUT_DATA` virtual channel request.
    pub fn rpc_out_data(proxy_host: &str, target_server: &str, target_port: u16) -> Self {
        let target = format!("/rpc/rpcproxy.dll?{target_server}:{target_port}");
        let headers = vec![
            ("Accept".to_string(), "application/rpc".to_string()),
            ("User-Agent".to_string(), "MSRPC".to_string()),
            ("Host".to_string(), proxy_host.to_string()),
            ("Connection".to_string(), "Keep-Alive".to_string()),
            ("Cache-Control".to_string(), "no-cache".to_string()),
            ("Pragma".to_string(), "no-cache".to_string()),
            ("Content-Length".to_string(), "76".to_string()),
        ];
        Self {
            method: "RPC_OUT_DATA".to_string(),
            target,
            http_version: "HTTP/1.1".to_string(),
            headers,
            body: Vec::new(),
        }
    }

    /// Parse a wire-format HTTP/1.x request including request line, headers, and body.
    pub fn parse(raw: &[u8]) -> WinInetResult<Self> {
        let (head_end, body_start) = find_header_end(raw).ok_or_else(|| {
            WinInetError::InvalidHeader("incomplete HTTP request headers".to_string())
        })?;
        let head_str = std::str::from_utf8(&raw[..head_end]).map_err(|_| {
            WinInetError::InvalidHeader("non-UTF8 HTTP request header block".to_string())
        })?;
        let mut lines = head_str.split('\n');
        let req_line = lines
            .next()
            .unwrap_or("")
            .strip_suffix('\r')
            .unwrap_or("");
        let mut parts = req_line.split_whitespace();
        let method = parts
            .next()
            .ok_or_else(|| WinInetError::InvalidHeader("missing HTTP request method".to_string()))?;
        let target = parts
            .next()
            .ok_or_else(|| WinInetError::InvalidHeader("missing HTTP request target".to_string()))?;
        let http_version = parts
            .next()
            .ok_or_else(|| WinInetError::InvalidHeader("missing HTTP version".to_string()))?;
        if parts.next().is_some()
            || !is_valid_http_token(method)
            || !http_version.starts_with("HTTP/1.")
        {
            return Err(WinInetError::InvalidHeader(format!(
                "malformed HTTP request line '{req_line}'"
            )));
        }

        let header_lines: Vec<&str> = lines.collect();
        let headers = parse_header_lines(&header_lines)?;
        let raw_body = &raw[body_start..];
        let body = if has_chunked_encoding(&headers) {
            decode_chunked_body(raw_body)?
        } else if let Some(cl) = parse_content_length(&headers)? {
            if raw_body.len() < cl {
                return Err(WinInetError::InvalidHeader(format!(
                    "truncated HTTP request body: expected {cl} bytes, got {}",
                    raw_body.len()
                )));
            }
            raw_body[..cl].to_vec()
        } else {
            raw_body.to_vec()
        };

        Ok(Self {
            method: method.to_string(),
            target: target.to_string(),
            http_version: http_version.to_string(),
            headers,
            body,
        })
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn headers_all(&self, name: &str) -> Vec<&str> {
        self.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
            .collect()
    }

    pub fn set_header(&mut self, name: &str, value: &str) -> WinInetResult<()> {
        if !is_valid_http_token(name) || !is_valid_http_header_value(value) {
            return Err(WinInetError::InvalidHeader(format!("{name}: {value}")));
        }
        if let Some(existing) = self
            .headers
            .iter_mut()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
        {
            existing.1 = value.to_string();
        } else {
            self.headers.push((name.to_string(), value.to_string()));
        }
        Ok(())
    }

    pub fn add_header(&mut self, name: &str, value: &str) -> WinInetResult<()> {
        if !is_valid_http_token(name) || !is_valid_http_header_value(value) {
            return Err(WinInetError::InvalidHeader(format!("{name}: {value}")));
        }
        self.headers.push((name.to_string(), value.to_string()));
        Ok(())
    }

    /// Serialize this HTTP/1.x request to wire bytes.
    pub fn serialize(&self) -> Vec<u8> {
        let mut out = format!("{} {} {}\r\n", self.method, self.target, self.http_version);
        for (k, v) in &self.headers {
            out.push_str(k);
            out.push_str(": ");
            out.push_str(v);
            out.push_str("\r\n");
        }
        out.push_str("\r\n");
        let mut bytes = out.into_bytes();
        bytes.extend_from_slice(&self.body);
        bytes
    }
}

/// Parsed HTTP/1.x response used by WinINet / WinHTTP RPC (`ncacn_http` / MS-RPCH).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcHttpResponse {
    pub http_version: String,
    pub status_code: u16,
    pub reason_phrase: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl RpcHttpResponse {
    /// Parse a wire-format HTTP/1.x response including status line, headers,
    /// `Content-Length` framing, and `Transfer-Encoding: chunked` decoding.
    pub fn parse(raw: &[u8]) -> WinInetResult<Self> {
        let (head_end, body_start) = find_header_end(raw).ok_or_else(|| {
            WinInetError::InvalidHeader("incomplete HTTP response headers".to_string())
        })?;
        let head_str = std::str::from_utf8(&raw[..head_end]).map_err(|_| {
            WinInetError::InvalidHeader("non-UTF8 HTTP response header block".to_string())
        })?;
        let mut lines = head_str.split('\n');
        let status_line = lines
            .next()
            .unwrap_or("")
            .strip_suffix('\r')
            .unwrap_or("");
        let first_sp = status_line.find(' ').ok_or_else(|| {
            WinInetError::InvalidHeader(format!("malformed HTTP status line '{status_line}'"))
        })?;
        let http_version = &status_line[..first_sp];
        if !http_version.starts_with("HTTP/1.") {
            return Err(WinInetError::InvalidHeader(format!(
                "unsupported HTTP version '{http_version}'"
            )));
        }
        let rest = status_line[first_sp + 1..].trim_start();
        let (code_str, reason_phrase) = match rest.find(' ') {
            Some(sp) => (&rest[..sp], rest[sp + 1..].trim()),
            None => (rest, ""),
        };
        if code_str.len() != 3 || !code_str.bytes().all(|b| b.is_ascii_digit()) {
            return Err(WinInetError::InvalidHeader(format!(
                "invalid HTTP status code '{code_str}'"
            )));
        }
        let status_code = code_str.parse::<u16>().map_err(|_| {
            WinInetError::InvalidHeader(format!("invalid HTTP status code '{code_str}'"))
        })?;
        if !(100..=599).contains(&status_code) {
            return Err(WinInetError::InvalidHeader(format!(
                "HTTP status code out of range: {status_code}"
            )));
        }

        let header_lines: Vec<&str> = lines.collect();
        let headers = parse_header_lines(&header_lines)?;
        let raw_body = &raw[body_start..];
        let body = if matches!(status_code, 100..=199 | 204 | 304) {
            Vec::new()
        } else if has_chunked_encoding(&headers) {
            decode_chunked_body(raw_body)?
        } else if let Some(cl) = parse_content_length(&headers)? {
            if raw_body.len() < cl {
                return Err(WinInetError::InvalidHeader(format!(
                    "truncated HTTP response body: expected {cl} bytes, got {}",
                    raw_body.len()
                )));
            }
            raw_body[..cl].to_vec()
        } else {
            raw_body.to_vec()
        };

        Ok(Self {
            http_version: http_version.to_string(),
            status_code,
            reason_phrase: reason_phrase.to_string(),
            headers,
            body,
        })
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn headers_all(&self, name: &str) -> Vec<&str> {
        self.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
            .collect()
    }

    pub fn content_length(&self) -> Option<usize> {
        parse_content_length(&self.headers).ok().flatten()
    }

    pub fn etag(&self) -> Option<&str> {
        self.header("etag")
    }

    pub fn last_modified(&self) -> Option<&str> {
        self.header("last-modified")
    }

    pub fn cache_control(&self) -> CacheControl {
        let combined = self.headers_all("cache-control").join(", ");
        if combined.is_empty() {
            CacheControl::default()
        } else {
            CacheControl::parse(&combined)
        }
    }

    /// Serialize this HTTP/1.x response to wire bytes.
    pub fn serialize(&self) -> Vec<u8> {
        let mut out = format!(
            "{} {} {}\r\n",
            self.http_version, self.status_code, self.reason_phrase
        );
        for (k, v) in &self.headers {
            out.push_str(k);
            out.push_str(": ");
            out.push_str(v);
            out.push_str("\r\n");
        }
        out.push_str("\r\n");
        let mut bytes = out.into_bytes();
        bytes.extend_from_slice(&self.body);
        bytes
    }
}

/// Real HTTP cache state for WinINet / WinHTTP RPC responses, enforcing RFC 7234
/// `Cache-Control`, `Pragma: no-cache`, `ETag`, `Last-Modified`, and `304 Not Modified`
/// revalidation while keeping `RPC_IN_DATA` / `RPC_OUT_DATA` channels uncached.
#[derive(Debug, Clone)]
pub struct RpcHttpCache {
    inner: HttpCache,
    hits: u64,
    misses: u64,
    revalidations: u64,
}

impl Default for RpcHttpCache {
    fn default() -> Self {
        Self::new(128, 8 * 1024 * 1024)
    }
}

impl RpcHttpCache {
    pub fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            inner: HttpCache::new(max_entries, max_bytes),
            hits: 0,
            misses: 0,
            revalidations: 0,
        }
    }

    pub fn len(&self) -> usize {
        self.inner.len()
    }

    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    pub fn total_bytes(&self) -> usize {
        self.inner.total_bytes()
    }

    pub fn hit_count(&self) -> u64 {
        self.hits
    }

    pub fn miss_count(&self) -> u64 {
        self.misses
    }

    pub fn revalidation_count(&self) -> u64 {
        self.revalidations
    }

    /// Store a parsed `RpcHttpResponse` for a request method and URL.
    /// Returns `false` for non-cacheable methods (`RPC_IN_DATA`, `RPC_OUT_DATA`, `POST`, etc.)
    /// or responses with `Cache-Control: no-store` / `Pragma: no-cache` without validators.
    pub fn store_response(
        &mut self,
        method: &str,
        url: &str,
        response: &RpcHttpResponse,
        now_secs: u64,
    ) -> bool {
        if !method.eq_ignore_ascii_case("GET") && !method.eq_ignore_ascii_case("HEAD") {
            return false;
        }
        let cc = response.cache_control();
        if cc.no_store {
            return false;
        }
        let pragma_no_cache = response
            .header("pragma")
            .map(|p| p.to_ascii_lowercase().contains("no-cache"))
            .unwrap_or(false);
        let mut headers = response.headers.clone();
        if pragma_no_cache && response.header("cache-control").is_none() {
            headers.push(("Cache-Control".to_string(), "no-cache".to_string()));
        }
        self.inner.store(
            url,
            response.status_code,
            &response.reason_phrase,
            &headers,
            response.body.clone(),
            now_secs,
        )
    }

    /// Look up `url` at `now_secs`, updating hit/miss counters.
    pub fn lookup(&mut self, url: &str, now_secs: u64) -> CacheLookup<'_> {
        let lookup = self.inner.lookup(url, now_secs);
        match &lookup {
            CacheLookup::Fresh(_) => self.hits += 1,
            CacheLookup::StaleNeedsRevalidation { .. } | CacheLookup::Miss => self.misses += 1,
        }
        lookup
    }

    /// Build conditional revalidation headers (`If-None-Match` / `If-Modified-Since`)
    /// for a stale cached entry, if present.
    pub fn conditional_headers(&mut self, url: &str, now_secs: u64) -> Vec<(String, String)> {
        match self.inner.lookup(url, now_secs) {
            CacheLookup::StaleNeedsRevalidation {
                etag,
                last_modified,
                ..
            } => {
                let mut hdrs = Vec::new();
                if let Some(tag) = etag {
                    hdrs.push(("If-None-Match".to_string(), tag));
                }
                if let Some(lm) = last_modified {
                    hdrs.push(("If-Modified-Since".to_string(), lm));
                }
                hdrs
            }
            _ => Vec::new(),
        }
    }

    /// Apply a `304 Not Modified` `RpcHttpResponse` to refresh an existing cache entry.
    pub fn apply_304(
        &mut self,
        url: &str,
        response: &RpcHttpResponse,
        now_secs: u64,
    ) -> bool {
        if response.status_code != 304 {
            return false;
        }
        let ok = self.inner.revalidate_304(url, &response.headers, now_secs);
        if ok {
            self.revalidations += 1;
        }
        ok
    }

    /// Look up a fresh entry and return it directly, or `None` if miss/stale.
    pub fn get_fresh(&mut self, url: &str, now_secs: u64) -> Option<&UrlCacheEntry> {
        match self.lookup(url, now_secs) {
            CacheLookup::Fresh(entry) => Some(entry),
            _ => None,
        }
    }

    pub fn invalidate(&mut self, url: &str) -> bool {
        self.inner.delete(url)
    }

    pub fn clear(&mut self) {
        self.inner.clear();
        self.hits = 0;
        self.misses = 0;
        self.revalidations = 0;
    }
}

// ---------------------------------------------------------------------------
// Local RPC Endpoint Mapper (`ncalrpc` / `ncacn_np` / `ncacn_ip_tcp` / `ncacn_http`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcEndpointEntry {
    pub interface_uuid: Uuid,
    pub version_major: u16,
    pub version_minor: u16,
    pub protseq: String,
    pub endpoint: String,
    pub annotation: String,
}

type LocalRpcHandler = fn(opnum: u16, stub_in: &mut NdrBuffer, stub_out: &mut NdrBuffer) -> WinInetResult<()>;

/// Local DCE/RPC Endpoint Mapper supporting `ncalrpc`, `ncacn_np`, `ncacn_ip_tcp`, and `ncacn_http`.
#[derive(Default)]
pub struct RpcEndpointMapper {
    entries: Vec<RpcEndpointEntry>,
    handlers: BTreeMap<(String, String), LocalRpcHandler>,
}

impl fmt::Debug for RpcEndpointMapper {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RpcEndpointMapper")
            .field("entries", &self.entries)
            .field("handler_count", &self.handlers.len())
            .finish()
    }
}

impl RpcEndpointMapper {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_supported_protseq(protseq: &str) -> bool {
        matches!(
            protseq.to_ascii_lowercase().as_str(),
            "ncalrpc" | "ncacn_np" | "ncacn_ip_tcp" | "ncacn_http"
        )
    }

    pub fn register_endpoint(
        &mut self,
        interface_uuid: Uuid,
        version_major: u16,
        version_minor: u16,
        protseq: &str,
        endpoint: &str,
        annotation: &str,
    ) -> WinInetResult<()> {
        let ps = protseq.to_ascii_lowercase();
        if !Self::is_supported_protseq(&ps) {
            return Err(WinInetError::ProtseqNotSupported(protseq.to_string()));
        }
        if endpoint.trim().is_empty() {
            return Err(WinInetError::InvalidParameter("empty endpoint".to_string()));
        }
        let ep = endpoint.trim().to_string();
        if let Some(existing) = self.entries.iter_mut().find(|e| {
            e.interface_uuid == interface_uuid
                && e.version_major == version_major
                && e.protseq == ps
        }) {
            existing.version_minor = version_minor;
            existing.endpoint = ep;
            existing.annotation = annotation.to_string();
        } else {
            self.entries.push(RpcEndpointEntry {
                interface_uuid,
                version_major,
                version_minor,
                protseq: ps,
                endpoint: ep,
                annotation: annotation.to_string(),
            });
        }
        Ok(())
    }

    pub fn unregister_endpoint(
        &mut self,
        interface_uuid: Uuid,
        protseq: &str,
        endpoint: &str,
    ) -> bool {
        let ps = protseq.to_ascii_lowercase();
        let before = self.entries.len();
        self.entries.retain(|e| {
            !(e.interface_uuid == interface_uuid && e.protseq == ps && e.endpoint == endpoint)
        });
        self.entries.len() != before
    }

    pub fn resolve_endpoint(
        &self,
        interface_uuid: Uuid,
        version_major: u16,
        protseq: &str,
    ) -> WinInetResult<String> {
        let ps = protseq.to_ascii_lowercase();
        if !Self::is_supported_protseq(&ps) {
            return Err(WinInetError::ProtseqNotSupported(protseq.to_string()));
        }
        self.entries
            .iter()
            .find(|e| {
                e.interface_uuid == interface_uuid
                    && e.version_major == version_major
                    && e.protseq == ps
            })
            .map(|e| e.endpoint.clone())
            .ok_or_else(|| {
                WinInetError::EndpointNotFound(format!("{interface_uuid} v{version_major} ({ps})"))
            })
    }

    /// Resolve an endpoint matching major version and requiring `entry.version_minor >= version_minor`.
    pub fn resolve_endpoint_versioned(
        &self,
        interface_uuid: Uuid,
        version_major: u16,
        version_minor: u16,
        protseq: &str,
    ) -> WinInetResult<String> {
        let ps = protseq.to_ascii_lowercase();
        if !Self::is_supported_protseq(&ps) {
            return Err(WinInetError::ProtseqNotSupported(protseq.to_string()));
        }
        self.entries
            .iter()
            .find(|e| {
                e.interface_uuid == interface_uuid
                    && e.version_major == version_major
                    && e.version_minor >= version_minor
                    && e.protseq == ps
            })
            .map(|e| e.endpoint.clone())
            .ok_or_else(|| {
                WinInetError::EndpointNotFound(format!(
                    "{interface_uuid} v{version_major}.{version_minor} ({ps})"
                ))
            })
    }

    pub fn list_endpoints(&self) -> &[RpcEndpointEntry] {
        &self.entries
    }

    /// Register an in-process handler for a `(protseq, endpoint)` pair.
    pub fn register_local_handler(
        &mut self,
        protseq: &str,
        endpoint: &str,
        handler: LocalRpcHandler,
    ) -> WinInetResult<()> {
        let ps = protseq.to_ascii_lowercase();
        if !Self::is_supported_protseq(&ps) {
            return Err(WinInetError::ProtseqNotSupported(protseq.to_string()));
        }
        self.handlers
            .insert((ps, endpoint.to_ascii_lowercase()), handler);
        Ok(())
    }

    /// Invoke a registered local RPC handler on `(protseq, endpoint)` with NDR stub data.
    pub fn call_local(
        &self,
        protseq: &str,
        endpoint: &str,
        opnum: u16,
        stub_in: &[u8],
    ) -> WinInetResult<Vec<u8>> {
        let key = (protseq.to_ascii_lowercase(), endpoint.to_ascii_lowercase());
        let handler = self
            .handlers
            .get(&key)
            .ok_or_else(|| WinInetError::EndpointNotFound(format!("{protseq}:{endpoint}")))?;
        let mut reader = NdrBuffer::from_bytes(stub_in.to_vec());
        let mut writer = NdrBuffer::new();
        handler(opnum, &mut reader, &mut writer)?;
        Ok(writer.into_bytes())
    }

    /// Dispatch a framed DCE/RPC Request PDU to a registered local handler,
    /// returning a framed Response PDU or a Fault PDU on RPC procedure/NDR error.
    pub fn dispatch_pdu(
        &self,
        protseq: &str,
        endpoint: &str,
        request_pdu_bytes: &[u8],
    ) -> WinInetResult<Vec<u8>> {
        let req = RpcRequestPdu::decode(request_pdu_bytes)?;
        match self.call_local(protseq, endpoint, req.opnum, &req.stub_data) {
            Ok(stub_out) => RpcResponsePdu {
                call_id: req.call_id,
                context_id: req.context_id,
                cancel_count: 0,
                stub_data: stub_out,
            }
            .encode(),
            Err(WinInetError::ProcNumOutOfRange(_)) => Ok(RpcFaultPdu {
                call_id: req.call_id,
                context_id: req.context_id,
                status: NCA_S_OP_RNG_ERROR,
            }
            .encode()),
            Err(WinInetError::NdrError(_)) => Ok(RpcFaultPdu {
                call_id: req.call_id,
                context_id: req.context_id,
                status: NCA_S_FAULT_NDR,
            }
            .encode()),
            Err(other) => Err(other),
        }
    }
}

// ---------------------------------------------------------------------------
// RpcRuntime (`rpcrt4.dll`)
// ---------------------------------------------------------------------------

/// Authentication settings attached to an RPC binding (`RpcBindingSetAuthInfo`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RpcBindingAuthInfo {
    pub server_principal_name: String,
    pub authn_level: u32,
    pub authn_svc: u32,
    pub authz_svc: u32,
}

/// Opaque RPC binding handle (`RPC_BINDING_HANDLE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct RpcBindingHandle(pub u32);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcBinding {
    pub handle: RpcBindingHandle,
    pub string_binding: RpcStringBinding,
    pub options: BTreeMap<u32, u64>,
}

/// `rpcrt4.dll` runtime state: UUID generator, binding handle table, local endpoint mapper,
/// and WinINet/WinHTTP RPC HTTP cache state.
#[derive(Debug)]
pub struct RpcRuntime {
    prng_state: u64,
    seq_timestamp: u64,
    seq_clock_seq: u16,
    seq_node: [u8; 6],
    next_binding_id: u32,
    bindings: BTreeMap<RpcBindingHandle, RpcBinding>,
    binding_auth: BTreeMap<RpcBindingHandle, RpcBindingAuthInfo>,
    endpoint_mapper: RpcEndpointMapper,
    http_cache: RpcHttpCache,
}

impl Default for RpcRuntime {
    fn default() -> Self {
        Self::new(0x5649_4245_5250_4334)
    }
}

impl RpcRuntime {
    pub fn new(initial_seed: u64) -> Self {
        // Derive deterministic RFC 4122 v1 clock sequence and locally-administered
        // multicast IEEE 802 node ID from the initial seed.
        let mixed = splitmix64(initial_seed ^ 0xa5a5_5a5a_f0f0_0f0f);
        let node_raw = mixed.to_le_bytes();
        let mut seq_node = [
            node_raw[0],
            node_raw[1],
            node_raw[2],
            node_raw[3],
            node_raw[4],
            node_raw[5],
        ];
        // Set IEEE 802 multicast (bit 0) and locally administered (bit 1) bits.
        seq_node[0] |= 0x03;
        let seq_clock_seq = (u16::from_le_bytes([node_raw[6], node_raw[7]])) & 0x3fff;
        // Start at a realistic 100ns Gregorian timestamp (2026 epoch offset)
        // masked to 60 bits for RFC 4122 version 1.
        let seq_timestamp = (0x01dc_0000_0000_0000u64.wrapping_add(initial_seed & 0x0000_ffff_ffff_ffff))
            & 0x0fff_ffff_ffff_ffff;

        Self {
            prng_state: initial_seed,
            seq_timestamp,
            seq_clock_seq,
            seq_node,
            next_binding_id: 0x0002_0001,
            bindings: BTreeMap::new(),
            binding_auth: BTreeMap::new(),
            endpoint_mapper: RpcEndpointMapper::new(),
            http_cache: RpcHttpCache::default(),
        }
    }

    /// Generate a version 4 UUID (`UuidCreate`).
    pub fn uuid_create(&mut self) -> Uuid {
        self.prng_state = splitmix64(self.prng_state);
        let hi = self.prng_state;
        self.prng_state = splitmix64(self.prng_state);
        let lo = self.prng_state;
        let mut bytes = [0u8; 16];
        bytes[..8].copy_from_slice(&hi.to_le_bytes());
        bytes[8..].copy_from_slice(&lo.to_le_bytes());
        Uuid::from_random_bytes(bytes)
    }

    /// Generate a deterministic version 4 UUID from a caller-supplied seed.
    pub fn uuid_create_deterministic(seed: u64) -> Uuid {
        Uuid::from_seed(seed)
    }

    /// Return the nil UUID (`UuidCreateNil`).
    pub const fn uuid_create_nil() -> Uuid {
        Uuid::NIL
    }

    /// Generate a monotonically ordered RFC 4122 version 1 sequential UUID (`UuidCreateSequential`).
    pub fn uuid_create_sequential(&mut self) -> Uuid {
        let ts = self.seq_timestamp;
        self.seq_timestamp = self.seq_timestamp.wrapping_add(1) & 0x0fff_ffff_ffff_ffff;
        let time_low = (ts & 0xffff_ffff) as u32;
        let time_mid = ((ts >> 32) & 0xffff) as u16;
        let time_hi_and_version = 0x1000 | (((ts >> 48) & 0x0fff) as u16);
        let clk_hi = 0x80 | (((self.seq_clock_seq >> 8) & 0x3f) as u8);
        let clk_lo = (self.seq_clock_seq & 0xff) as u8;
        Uuid {
            data1: time_low,
            data2: time_mid,
            data3: time_hi_and_version,
            data4: [
                clk_hi,
                clk_lo,
                self.seq_node[0],
                self.seq_node[1],
                self.seq_node[2],
                self.seq_node[3],
                self.seq_node[4],
                self.seq_node[5],
            ],
        }
    }

    pub fn uuid_compare(a: &Uuid, b: &Uuid) -> i32 {
        a.compare(b)
    }

    pub fn uuid_equal(a: &Uuid, b: &Uuid) -> bool {
        a == b
    }

    pub fn uuid_hash(uuid: &Uuid) -> u16 {
        uuid.hash()
    }

    pub fn uuid_to_string(uuid: &Uuid) -> String {
        uuid.to_string_lower()
    }

    pub fn uuid_from_string(s: &str) -> WinInetResult<Uuid> {
        Uuid::from_str_uuid(s)
    }

    /// `RpcBindingFromStringBinding`.
    pub fn rpc_binding_from_string_binding(
        &mut self,
        string_binding: &str,
    ) -> WinInetResult<RpcBindingHandle> {
        let parsed = rpc_string_binding_parse(string_binding)?;
        if !RpcEndpointMapper::is_supported_protseq(&parsed.protseq) {
            return Err(WinInetError::ProtseqNotSupported(parsed.protseq));
        }
        let handle = RpcBindingHandle(self.next_binding_id);
        self.next_binding_id = self.next_binding_id.wrapping_add(1).max(1);
        self.bindings.insert(
            handle,
            RpcBinding {
                handle,
                string_binding: parsed,
                options: BTreeMap::new(),
            },
        );
        Ok(handle)
    }

    /// `RpcBindingCopy`: duplicate a binding handle, its options, and auth settings.
    pub fn rpc_binding_copy(
        &mut self,
        source: RpcBindingHandle,
    ) -> WinInetResult<RpcBindingHandle> {
        let cloned = self
            .bindings
            .get(&source)
            .cloned()
            .ok_or(WinInetError::InvalidBinding)?;
        let auth = self.binding_auth.get(&source).cloned();
        let handle = RpcBindingHandle(self.next_binding_id);
        self.next_binding_id = self.next_binding_id.wrapping_add(1).max(1);
        self.bindings.insert(
            handle,
            RpcBinding {
                handle,
                string_binding: cloned.string_binding,
                options: cloned.options,
            },
        );
        if let Some(a) = auth {
            self.binding_auth.insert(handle, a);
        }
        Ok(handle)
    }

    /// `RpcBindingReset`: clear the endpoint from a binding handle so it becomes partially bound.
    pub fn rpc_binding_reset(&mut self, handle: RpcBindingHandle) -> WinInetResult<()> {
        let binding = self
            .bindings
            .get_mut(&handle)
            .ok_or(WinInetError::InvalidBinding)?;
        binding.string_binding.endpoint.clear();
        Ok(())
    }

    /// `RpcBindingSetObject`: set or clear the object UUID on a binding handle.
    pub fn rpc_binding_set_object(
        &mut self,
        handle: RpcBindingHandle,
        object_uuid: Option<Uuid>,
    ) -> WinInetResult<()> {
        let binding = self
            .bindings
            .get_mut(&handle)
            .ok_or(WinInetError::InvalidBinding)?;
        binding.string_binding.object_uuid = object_uuid.filter(|u| !u.is_nil());
        Ok(())
    }

    /// `RpcBindingInqObject`: retrieve the object UUID on a binding handle (`Uuid::NIL` if unset).
    pub fn rpc_binding_inq_object(&self, handle: RpcBindingHandle) -> WinInetResult<Uuid> {
        let binding = self
            .bindings
            .get(&handle)
            .ok_or(WinInetError::InvalidBinding)?;
        Ok(binding.string_binding.object_uuid.unwrap_or(Uuid::NIL))
    }

    /// `RpcBindingSetAuthInfo`: attach authentication level/service/principal to a binding.
    pub fn rpc_binding_set_auth_info(
        &mut self,
        handle: RpcBindingHandle,
        server_principal_name: &str,
        authn_level: u32,
        authn_svc: u32,
        authz_svc: u32,
    ) -> WinInetResult<()> {
        if !self.bindings.contains_key(&handle) {
            return Err(WinInetError::InvalidBinding);
        }
        self.binding_auth.insert(
            handle,
            RpcBindingAuthInfo {
                server_principal_name: server_principal_name.to_string(),
                authn_level,
                authn_svc,
                authz_svc,
            },
        );
        Ok(())
    }

    /// `RpcBindingInqAuthInfo`: query authentication settings attached to a binding.
    pub fn rpc_binding_inq_auth_info(
        &self,
        handle: RpcBindingHandle,
    ) -> WinInetResult<Option<&RpcBindingAuthInfo>> {
        if !self.bindings.contains_key(&handle) {
            return Err(WinInetError::InvalidBinding);
        }
        Ok(self.binding_auth.get(&handle))
    }

    /// `RpcEpResolveBinding`: resolve a partially bound handle's endpoint via the local endpoint mapper.
    pub fn rpc_ep_resolve_binding(
        &mut self,
        handle: RpcBindingHandle,
        interface_uuid: Uuid,
        version_major: u16,
        version_minor: u16,
    ) -> WinInetResult<()> {
        let (protseq, already_bound) = {
            let b = self
                .bindings
                .get(&handle)
                .ok_or(WinInetError::InvalidBinding)?;
            (
                b.string_binding.protseq.clone(),
                !b.string_binding.endpoint.is_empty(),
            )
        };
        if already_bound {
            return Ok(());
        }
        let endpoint = self.endpoint_mapper.resolve_endpoint_versioned(
            interface_uuid,
            version_major,
            version_minor,
            &protseq,
        )?;
        if let Some(b) = self.bindings.get_mut(&handle) {
            b.string_binding.endpoint = endpoint;
        }
        Ok(())
    }

    /// `RpcBindingSetOption`.
    pub fn rpc_binding_set_option(
        &mut self,
        handle: RpcBindingHandle,
        option: u32,
        value: u64,
    ) -> WinInetResult<()> {
        let binding = self
            .bindings
            .get_mut(&handle)
            .ok_or(WinInetError::InvalidBinding)?;
        binding.options.insert(option, value);
        Ok(())
    }

    /// `RpcBindingInqOption`.
    pub fn rpc_binding_inq_option(
        &self,
        handle: RpcBindingHandle,
        option: u32,
    ) -> WinInetResult<u64> {
        let binding = self
            .bindings
            .get(&handle)
            .ok_or(WinInetError::InvalidBinding)?;
        Ok(binding.options.get(&option).copied().unwrap_or(0))
    }

    /// `RpcBindingToStringBinding`.
    pub fn rpc_binding_to_string_binding(&self, handle: RpcBindingHandle) -> WinInetResult<String> {
        let b = self
            .bindings
            .get(&handle)
            .ok_or(WinInetError::InvalidBinding)?;
        rpc_string_binding_compose(
            b.string_binding.object_uuid,
            Some(&b.string_binding.protseq),
            Some(&b.string_binding.network_addr),
            Some(&b.string_binding.endpoint),
            Some(&b.string_binding.options),
        )
    }

    /// `RpcBindingFree`.
    pub fn rpc_binding_free(&mut self, handle: RpcBindingHandle) -> WinInetResult<()> {
        self.binding_auth.remove(&handle);
        self.bindings
            .remove(&handle)
            .map(|_| ())
            .ok_or(WinInetError::InvalidBinding)
    }

    pub fn get_binding(&self, handle: RpcBindingHandle) -> Option<&RpcBinding> {
        self.bindings.get(&handle)
    }

    pub fn endpoint_mapper(&self) -> &RpcEndpointMapper {
        &self.endpoint_mapper
    }

    pub fn endpoint_mapper_mut(&mut self) -> &mut RpcEndpointMapper {
        &mut self.endpoint_mapper
    }

    pub fn http_cache(&self) -> &RpcHttpCache {
        &self.http_cache
    }

    pub fn http_cache_mut(&mut self) -> &mut RpcHttpCache {
        &mut self.http_cache
    }

    /// Dispatch a local RPC call using a bound `RpcBindingHandle`.
    pub fn call_binding(
        &self,
        handle: RpcBindingHandle,
        opnum: u16,
        stub_in: &[u8],
    ) -> WinInetResult<Vec<u8>> {
        let b = self
            .bindings
            .get(&handle)
            .ok_or(WinInetError::InvalidBinding)?;
        self.endpoint_mapper.call_local(
            &b.string_binding.protseq,
            &b.string_binding.endpoint,
            opnum,
            stub_in,
        )
    }

    /// Dispatch a framed DCE/RPC Request PDU using a bound `RpcBindingHandle`.
    pub fn call_binding_pdu(
        &self,
        handle: RpcBindingHandle,
        request_pdu_bytes: &[u8],
    ) -> WinInetResult<Vec<u8>> {
        let b = self
            .bindings
            .get(&handle)
            .ok_or(WinInetError::InvalidBinding)?;
        self.endpoint_mapper.dispatch_pdu(
            &b.string_binding.protseq,
            &b.string_binding.endpoint,
            request_pdu_bytes,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uuid_v4_deterministic_and_roundtrip() {
        let mut rt = RpcRuntime::new(12345);
        let u1 = rt.uuid_create();
        let u2 = rt.uuid_create();
        assert_ne!(u1, u2);
        // Version 4 nibble and RFC 4122 variant bits
        assert_eq!(u1.data3 >> 12, 4);
        assert_eq!(u1.data4[0] >> 6, 0b10);

        let det_a = RpcRuntime::uuid_create_deterministic(999);
        let det_b = RpcRuntime::uuid_create_deterministic(999);
        assert_eq!(det_a, det_b);

        let s = RpcRuntime::uuid_to_string(&u1);
        assert_eq!(RpcRuntime::uuid_from_string(&s).unwrap(), u1);
        assert_eq!(
            RpcRuntime::uuid_from_string(&format!("{{{}}}", s.to_ascii_uppercase())).unwrap(),
            u1
        );
        assert_eq!(Uuid::from_le_bytes(u1.to_le_bytes()), u1);
        assert!(RpcRuntime::uuid_from_string("not-a-uuid").is_err());
    }

    #[test]
    fn string_binding_compose_parse_and_binding_lifecycle() {
        let mut rt = RpcRuntime::default();
        let obj = RpcRuntime::uuid_create_deterministic(42);
        let composed = rpc_string_binding_compose(
            Some(obj),
            Some("ncacn_np"),
            Some("\\\\SERVER"),
            Some("\\pipe\\epmapper"),
            Some("Security=Impersonation"),
        )
        .unwrap();
        assert_eq!(
            composed,
            format!("{obj}@ncacn_np:\\\\SERVER[\\pipe\\epmapper,Security=Impersonation]")
        );

        let parsed = rpc_string_binding_parse(&composed).unwrap();
        assert_eq!(parsed.object_uuid, Some(obj));
        assert_eq!(parsed.protseq, "ncacn_np");
        assert_eq!(parsed.network_addr, "\\\\SERVER");
        assert_eq!(parsed.endpoint, "\\pipe\\epmapper");
        assert_eq!(parsed.options, "Security=Impersonation");

        let h = rt.rpc_binding_from_string_binding(&composed).unwrap();
        rt.rpc_binding_set_option(h, 12, 5000).unwrap();
        assert_eq!(rt.rpc_binding_inq_option(h, 12).unwrap(), 5000);
        assert_eq!(rt.rpc_binding_to_string_binding(h).unwrap(), composed);
        rt.rpc_binding_free(h).unwrap();
        assert!(rt.rpc_binding_free(h).is_err());
    }

    #[test]
    fn ndr_buffer_primitives_strings_arrays_pointers_and_structs() {
        let mut buf = NdrBuffer::new();
        let id = RpcRuntime::uuid_create_deterministic(7);

        buf.write_u8(0x7f);
        buf.write_u16(0x1234);
        buf.write_u32(0xdead_beef);
        buf.write_u64(0x0123_4567_89ab_cdef);
        buf.write_uuid(&id);
        buf.write_unique_ptr_ref(true);
        buf.write_conformant_wstring("vibeOS RPC");
        buf.write_unique_ptr_ref(false);
        buf.write_conformant_astring("ncalrpc");
        buf.write_conformant_u32_array(&[10, 20, 30]);
        buf.write_struct(8, |b| {
            b.write_u8(1);
            b.write_u64(42);
        });

        let mut reader = NdrBuffer::from_bytes(buf.into_bytes());
        assert_eq!(reader.read_u8().unwrap(), 0x7f);
        assert_eq!(reader.read_u16().unwrap(), 0x1234);
        assert_eq!(reader.read_u32().unwrap(), 0xdead_beef);
        assert_eq!(reader.read_u64().unwrap(), 0x0123_4567_89ab_cdef);
        assert_eq!(reader.read_uuid().unwrap(), id);
        assert!(reader.read_unique_ptr_ref().unwrap());
        assert_eq!(reader.read_conformant_wstring().unwrap(), "vibeOS RPC");
        assert!(!reader.read_unique_ptr_ref().unwrap());
        assert_eq!(reader.read_conformant_astring().unwrap(), "ncalrpc");
        assert_eq!(reader.read_conformant_u32_array().unwrap(), vec![10, 20, 30]);
        let (tag, val) = reader
            .read_struct(8, |b| Ok((b.read_u8()?, b.read_u64()?)))
            .unwrap();
        assert_eq!((tag, val), (1, 42));
    }

    #[test]
    fn endpoint_mapper_and_local_ncalrpc_dispatch() {
        fn echo_service(
            opnum: u16,
            stub_in: &mut NdrBuffer,
            stub_out: &mut NdrBuffer,
        ) -> WinInetResult<()> {
            if opnum != 0 {
                return Err(WinInetError::ProcNumOutOfRange(opnum));
            }
            let msg = stub_in.read_conformant_wstring()?;
            stub_out.write_conformant_wstring(&format!("echo:{msg}"));
            stub_out.write_u32(0); // HRESULT/status
            Ok(())
        }

        let mut rt = RpcRuntime::default();
        let iface = Uuid::from_str_uuid("12345678-1234-abcd-ef00-0123456789ab").unwrap();

        rt.endpoint_mapper_mut()
            .register_endpoint(iface, 1, 0, "ncalrpc", "vibe_echo_ep", "Echo Service")
            .unwrap();
        rt.endpoint_mapper_mut()
            .register_local_handler("ncalrpc", "vibe_echo_ep", echo_service)
            .unwrap();

        let ep = rt
            .endpoint_mapper()
            .resolve_endpoint(iface, 1, "ncalrpc")
            .unwrap();
        assert_eq!(ep, "vibe_echo_ep");

        let sb = rpc_string_binding_compose(None, Some("ncalrpc"), None, Some(&ep), None).unwrap();
        let h = rt.rpc_binding_from_string_binding(&sb).unwrap();

        let mut req = NdrBuffer::new();
        req.write_conformant_wstring("hello");
        let resp_bytes = rt.call_binding(h, 0, req.as_bytes()).unwrap();

        let mut resp = NdrBuffer::from_bytes(resp_bytes);
        assert_eq!(resp.read_conformant_wstring().unwrap(), "echo:hello");
        assert_eq!(resp.read_u32().unwrap(), 0);
        assert!(rt.call_binding(h, 9, req.as_bytes()).is_err());

        assert!(rt
            .endpoint_mapper_mut()
            .unregister_endpoint(iface, "ncalrpc", "vibe_echo_ep"));
        assert!(rt.endpoint_mapper().resolve_endpoint(iface, 1, "ncalrpc").is_err());
    }

    #[test]
    fn uuid_v1_sequential_compare_hash_and_formatting() {
        let mut rt = RpcRuntime::new(42);
        let s1 = rt.uuid_create_sequential();
        let s2 = rt.uuid_create_sequential();
        assert_ne!(s1, s2);
        assert_eq!(s1.version(), 1);
        assert_eq!(s1.variant(), 2);
        assert_eq!(s2.version(), 1);
        assert_eq!(s2.variant(), 2);
        // Locally administered + multicast bits set on IEEE 802 node byte
        assert_eq!(s1.data4[2] & 0x03, 0x03);
        assert_eq!(s1.data4[2..8], s2.data4[2..8]);
        assert_eq!(s2.data1, s1.data1.wrapping_add(1));

        assert_eq!(RpcRuntime::uuid_compare(&s1, &s1), 0);
        assert!(RpcRuntime::uuid_equal(&s1, &s1));
        assert_ne!(RpcRuntime::uuid_compare(&s1, &s2), 0);
        assert_eq!(RpcRuntime::uuid_hash(&s1), s1.hash());
        assert!(RpcRuntime::uuid_create_nil().is_nil());
        assert_eq!(s1.to_braced_string(), format!("{{{}}}", s1.to_string_upper()));
    }

    #[test]
    fn rpc_http_request_parse_serialize_and_chunked() {
        let req = RpcHttpRequest::rpc_in_data("proxy.corp.local", "dc01.corp.local", 593, b"rpc-pdu".to_vec());
        let wire = req.serialize();
        let parsed = RpcHttpRequest::parse(&wire).unwrap();
        assert_eq!(parsed.method, "RPC_IN_DATA");
        assert_eq!(parsed.target, "/rpc/rpcproxy.dll?dc01.corp.local:593");
        assert_eq!(parsed.http_version, "HTTP/1.1");
        assert_eq!(parsed.header("user-agent"), Some("MSRPC"));
        assert_eq!(parsed.header("cache-control"), Some("no-cache"));
        assert_eq!(parsed.body, b"rpc-pdu");

        let out_req = RpcHttpRequest::rpc_out_data("proxy.corp.local", "dc01.corp.local", 593);
        assert_eq!(out_req.method, "RPC_OUT_DATA");
        assert_eq!(out_req.header("accept"), Some("application/rpc"));

        let chunked_raw = b"POST /rpc/endpoint HTTP/1.1\r\nHost: example.test\r\nTransfer-Encoding: chunked\r\nX-Custom: a\r\nX-Custom: b\r\n\r\n5\r\nhello\r\n6;ext=1\r\n world\r\n0\r\n\r\n";
        let chunked = RpcHttpRequest::parse(chunked_raw).unwrap();
        assert_eq!(chunked.body, b"hello world");
        assert_eq!(chunked.headers_all("x-custom"), vec!["a", "b"]);

        // Reject header injection and malformed request line
        let mut bad = parsed;
        assert!(bad.set_header("Bad Header", "val").is_err());
        assert!(bad.set_header("X-Test", "line1\r\nInjected: 1").is_err());
        assert!(RpcHttpRequest::parse(b"INVALID\r\n\r\n").is_err());
    }

    #[test]
    fn rpc_http_response_parse_chunked_and_status_validation() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Type: application/rpc\r\nCache-Control: public, max-age=120\r\nETag: \"v1\"\r\nContent-Length: 4\r\n\r\nDATA";
        let resp = RpcHttpResponse::parse(raw).unwrap();
        assert_eq!(resp.status_code, 200);
        assert_eq!(resp.reason_phrase, "OK");
        assert_eq!(resp.content_length(), Some(4));
        assert_eq!(resp.etag(), Some("\"v1\""));
        assert_eq!(resp.cache_control().max_age, Some(120));
        assert_eq!(resp.body, b"DATA");

        let roundtrip = RpcHttpResponse::parse(&resp.serialize()).unwrap();
        assert_eq!(roundtrip, resp);

        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n";
        let resp_c = RpcHttpResponse::parse(chunked).unwrap();
        assert_eq!(resp_c.body, b"Wikipedia");

        let no_body_304 = b"HTTP/1.1 304 Not Modified\r\nETag: \"v2\"\r\nCache-Control: max-age=60\r\n\r\n";
        let resp_304 = RpcHttpResponse::parse(no_body_304).unwrap();
        assert_eq!(resp_304.status_code, 304);
        assert!(resp_304.body.is_empty());

        // Reject truncated body and conflicting Content-Length
        assert!(RpcHttpResponse::parse(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort").is_err());
        assert!(RpcHttpResponse::parse(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nContent-Length: 5\r\n\r\n12345").is_err());
    }

    #[test]
    fn rpc_http_cache_fresh_stale_revalidation_and_rpc_channel_bypass() {
        let mut rt = RpcRuntime::default();
        let url = "https://rpc.example.test/metadata/epmap";

        let raw_200 = b"HTTP/1.1 200 OK\r\nCache-Control: max-age=60\r\nETag: \"etag-1\"\r\nLast-Modified: Wed, 21 Oct 2015 07:28:00 GMT\r\nContent-Length: 7\r\n\r\npayload";
        let resp_200 = RpcHttpResponse::parse(raw_200).unwrap();

        // RPC_IN_DATA and RPC_OUT_DATA must never be cached
        assert!(!rt.http_cache_mut().store_response("RPC_IN_DATA", url, &resp_200, 1000));
        assert!(!rt.http_cache_mut().store_response("RPC_OUT_DATA", url, &resp_200, 1000));
        assert!(rt.http_cache().is_empty());

        // GET response is cached and fresh within max-age
        assert!(rt.http_cache_mut().store_response("GET", url, &resp_200, 1000));
        assert_eq!(rt.http_cache().len(), 1);
        {
            let entry = rt.http_cache_mut().get_fresh(url, 1030).unwrap();
            assert_eq!(entry.body, b"payload");
        }
        assert_eq!(rt.http_cache().hit_count(), 1);

        // After expiry, conditional headers are built for revalidation
        assert!(rt.http_cache_mut().get_fresh(url, 1100).is_none());
        let cond = rt.http_cache_mut().conditional_headers(url, 1100);
        assert!(cond.contains(&("If-None-Match".to_string(), "\"etag-1\"".to_string())));
        assert!(cond.contains(&(
            "If-Modified-Since".to_string(),
            "Wed, 21 Oct 2015 07:28:00 GMT".to_string()
        )));

        // 304 Not Modified refreshes freshness while keeping cached body
        let raw_304 = b"HTTP/1.1 304 Not Modified\r\nCache-Control: max-age=300\r\nETag: \"etag-2\"\r\n\r\n";
        let resp_304 = RpcHttpResponse::parse(raw_304).unwrap();
        assert!(rt.http_cache_mut().apply_304(url, &resp_304, 1100));
        assert_eq!(rt.http_cache().revalidation_count(), 1);
        {
            let entry = rt.http_cache_mut().get_fresh(url, 1250).unwrap();
            assert_eq!(entry.body, b"payload");
            assert_eq!(entry.etag.as_deref(), Some("\"etag-2\""));
        }

        // no-store responses are never stored
        let raw_ns = b"HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nContent-Length: 2\r\n\r\nok";
        let resp_ns = RpcHttpResponse::parse(raw_ns).unwrap();
        assert!(!rt.http_cache_mut().store_response("GET", "https://rpc.example.test/secret", &resp_ns, 1250));
    }

    #[test]
    fn dce_rpc_pdu_framing_fault_and_ncacn_http_binding_resolution() {
        fn add_service(
            opnum: u16,
            stub_in: &mut NdrBuffer,
            stub_out: &mut NdrBuffer,
        ) -> WinInetResult<()> {
            if opnum != 2 {
                return Err(WinInetError::ProcNumOutOfRange(opnum));
            }
            let a = stub_in.read_i32()?;
            let b = stub_in.read_i32()?;
            stub_out.write_i32(a + b);
            Ok(())
        }

        let mut rt = RpcRuntime::default();
        let iface = Uuid::from_str_uuid("8a885d04-1ceb-11c9-9fe8-08002b104860").unwrap();
        assert_eq!(iface, NDR_TRANSFER_SYNTAX_UUID);

        rt.endpoint_mapper_mut()
            .register_endpoint(iface, 2, 1, "ncacn_http", "593", "HTTP RPC")
            .unwrap();
        rt.endpoint_mapper_mut()
            .register_local_handler("ncacn_http", "593", add_service)
            .unwrap();

        // Parse ncacn_http binding with multiple options and resolve partial binding via EPM
        let sb = "ncacn_http:dc01.corp.local[,RpcProxy=proxy.corp.local:443,HttpProxy=gw:8080]";
        let parsed = rpc_string_binding_parse(sb).unwrap();
        let opts = parsed.parse_options();
        assert_eq!(opts.get("RpcProxy").map(String::as_str), Some("proxy.corp.local:443"));
        assert_eq!(opts.get("HttpProxy").map(String::as_str), Some("gw:8080"));

        let h = rt.rpc_binding_from_string_binding(sb).unwrap();
        rt.rpc_binding_set_auth_info(
            h,
            "HOST/dc01.corp.local",
            RPC_C_AUTHN_LEVEL_PKT_PRIVACY,
            RPC_C_AUTHN_GSS_NEGOTIATE,
            0,
        )
        .unwrap();
        let copy = rt.rpc_binding_copy(h).unwrap();
        assert_eq!(
            rt.rpc_binding_inq_auth_info(copy).unwrap().unwrap().server_principal_name,
            "HOST/dc01.corp.local"
        );

        rt.rpc_ep_resolve_binding(h, iface, 2, 0).unwrap();
        assert_eq!(rt.get_binding(h).unwrap().string_binding.endpoint, "593");

        let mut stub_in = NdrBuffer::new();
        stub_in.write_i32(19);
        stub_in.write_i32(23);
        let req_pdu = RpcRequestPdu {
            call_id: 7,
            context_id: 0,
            opnum: 2,
            object_uuid: None,
            stub_data: stub_in.into_bytes(),
        }
        .encode()
        .unwrap();

        let resp_pdu_bytes = rt.call_binding_pdu(h, &req_pdu).unwrap();
        let resp_pdu = RpcResponsePdu::decode(&resp_pdu_bytes).unwrap();
        assert_eq!(resp_pdu.call_id, 7);
        let mut resp_ndr = NdrBuffer::from_bytes(resp_pdu.stub_data);
        assert_eq!(resp_ndr.read_i32().unwrap(), 42);

        // Out-of-range opnum produces a Fault PDU with NCA_S_OP_RNG_ERROR
        let bad_op = RpcRequestPdu {
            call_id: 8,
            context_id: 0,
            opnum: 99,
            object_uuid: None,
            stub_data: Vec::new(),
        }
        .encode()
        .unwrap();
        let fault_bytes = rt.call_binding_pdu(h, &bad_op).unwrap();
        let fault = RpcFaultPdu::decode(&fault_bytes).unwrap();
        assert_eq!(fault.call_id, 8);
        assert_eq!(fault.status, NCA_S_OP_RNG_ERROR);

        // RpcBindingReset clears endpoint, RpcBindingSetObject/InqObject roundtrips
        let obj = rt.uuid_create();
        rt.rpc_binding_set_object(h, Some(obj)).unwrap();
        assert_eq!(rt.rpc_binding_inq_object(h).unwrap(), obj);
        rt.rpc_binding_reset(h).unwrap();
        assert!(rt.get_binding(h).unwrap().string_binding.endpoint.is_empty());
    }

    #[test]
    fn ndr_extended_types_and_bounds_safety() {
        let mut buf = NdrBuffer::new();
        let ctx_uuid = RpcRuntime::uuid_create_deterministic(123);
        buf.write_bool(true);
        buf.write_i16(-321);
        buf.write_i64(-9_876_543_210);
        buf.write_f32(3.5);
        buf.write_f64(-123.25);
        buf.write_context_handle(1, &ctx_uuid);

        let mut r = NdrBuffer::from_bytes(buf.into_bytes());
        assert!(r.read_bool().unwrap());
        assert_eq!(r.read_i16().unwrap(), -321);
        assert_eq!(r.read_i64().unwrap(), -9_876_543_210);
        assert_eq!(r.read_f32().unwrap(), 3.5);
        assert_eq!(r.read_f64().unwrap(), -123.25);
        assert_eq!(r.read_context_handle().unwrap(), (1, ctx_uuid));

        // Maliciously huge conformant array count must return Err without OOM
        let mut bad = NdrBuffer::new();
        bad.write_u32(0x7fff_ffff);
        let mut bad_r = NdrBuffer::from_bytes(bad.into_bytes());
        assert!(bad_r.read_conformant_u32_array().is_err());
    }
}
