//! `rpcrt4.dll` DCE/RPC runtime: UUID generation/parsing, RPC string bindings,
//! binding handle management, NDR (Network Data Representation) little-endian
//! marshaling (`NdrBuffer`), and a local `RpcEndpointMapper` (`ncalrpc` / `ncacn_np`).

use std::collections::BTreeMap;
use std::fmt;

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
            match bracket_inner.find(',') {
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
        let raw = self.read_exact(actual_count as usize)?.to_vec();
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
// Local RPC Endpoint Mapper (`ncalrpc` / `ncacn_np`)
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

/// Local DCE/RPC Endpoint Mapper supporting `ncalrpc`, `ncacn_np`, and `ncacn_ip_tcp`.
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
            "ncalrpc" | "ncacn_np" | "ncacn_ip_tcp"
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

    pub fn list_endpoints(&self) -> &[RpcEndpointEntry] {
        &self.entries
    }

    /// Register an in-process handler for a `(protseq, endpoint)` pair (`ncalrpc` or `ncacn_np`).
    pub fn register_local_handler(
        &mut self,
        protseq: &str,
        endpoint: &str,
        handler: LocalRpcHandler,
    ) -> WinInetResult<()> {
        let ps = protseq.to_ascii_lowercase();
        if !matches!(ps.as_str(), "ncalrpc" | "ncacn_np") {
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
}

// ---------------------------------------------------------------------------
// RpcRuntime (`rpcrt4.dll`)
// ---------------------------------------------------------------------------

/// Opaque RPC binding handle (`RPC_BINDING_HANDLE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct RpcBindingHandle(pub u32);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcBinding {
    pub handle: RpcBindingHandle,
    pub string_binding: RpcStringBinding,
    pub options: BTreeMap<u32, u64>,
}

/// `rpcrt4.dll` runtime state: UUID generator, binding handle table, and local endpoint mapper.
#[derive(Debug)]
pub struct RpcRuntime {
    prng_state: u64,
    seq_counter: u64,
    next_binding_id: u32,
    bindings: BTreeMap<RpcBindingHandle, RpcBinding>,
    endpoint_mapper: RpcEndpointMapper,
}

impl Default for RpcRuntime {
    fn default() -> Self {
        Self::new(0x5649_4245_5250_4334)
    }
}

impl RpcRuntime {
    pub fn new(initial_seed: u64) -> Self {
        Self {
            prng_state: initial_seed,
            seq_counter: 1,
            next_binding_id: 0x0002_0001,
            bindings: BTreeMap::new(),
            endpoint_mapper: RpcEndpointMapper::new(),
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

    /// Generate a monotonically ordered sequential UUID (`UuidCreateSequential`).
    pub fn uuid_create_sequential(&mut self) -> Uuid {
        let seq = self.seq_counter;
        self.seq_counter = self.seq_counter.wrapping_add(1);
        Uuid {
            data1: (seq & 0xffff_ffff) as u32,
            data2: ((seq >> 32) & 0xffff) as u16,
            data3: 0x1000 | (((seq >> 48) & 0x0fff) as u16),
            data4: [0x80, 0x00, 0x02, 0x56, 0x49, 0x42, 0x45, 0x01],
        }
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
}
