//! Zero-dependency 1:1 Rust rewrite of `rpcrt4.dll` (+ `rpcss.exe` endpoint
//! mapper), `userenv.dll`, `wtsapi32.dll`, and `powrprof.dll`.

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::Arc;

// ---------------------------------------------------------------------------
// Shared Win32 / RPC / GUID types and helpers
// ---------------------------------------------------------------------------

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_INVALID_DATA: u32 = 13;
pub const ERROR_NOT_SUPPORTED: u32 = 50;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
pub const ERROR_ALREADY_EXISTS: u32 = 183;
pub const ERROR_NOT_FOUND: u32 = 1168;
pub const ERROR_NO_SUCH_USER: u32 = 1317;

pub const RPC_S_OK: u32 = 0;
pub const RPC_S_INVALID_STRING_BINDING: u32 = 1700;
pub const RPC_S_WRONG_KIND_OF_BINDING: u32 = 1701;
pub const RPC_S_INVALID_BINDING: u32 = 1702;
pub const RPC_S_PROTSEQ_NOT_SUPPORTED: u32 = 1703;
pub const RPC_S_INVALID_RPC_PROTSEQ: u32 = 1704;
pub const RPC_S_INVALID_STRING_UUID: u32 = 1705;
pub const RPC_S_INVALID_ENDPOINT_FORMAT: u32 = 1706;
pub const RPC_S_ALREADY_REGISTERED: u32 = 1711;
pub const RPC_S_UNKNOWN_IF: u32 = 1717;
pub const RPC_S_SERVER_UNAVAILABLE: u32 = 1722;
pub const RPC_S_CALL_FAILED: u32 = 1726;
pub const RPC_S_DUPLICATE_ENDPOINT: u32 = 1740;
pub const RPC_S_PROCNUM_OUT_OF_RANGE: u32 = 1745;
pub const RPC_S_UUID_LOCAL_ONLY: u32 = 1824;

pub const RPC_IF_AUTOLISTEN: u32 = 0x0001;
pub const RPC_IF_OLE: u32 = 0x0002;
pub const RPC_IF_ALLOW_UNKNOWN_AUTHORITY: u32 = 0x0004;
pub const RPC_IF_ALLOW_SECURE_ONLY: u32 = 0x0008;
pub const RPC_IF_ALLOW_CALLBACKS_WITH_NO_AUTH: u32 = 0x0010;
pub const RPC_IF_ALLOW_LOCAL_ONLY: u32 = 0x0020;

/// Windows `GUID` / `UUID` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    pub const ZERO: Self = Self {
        data1: 0,
        data2: 0,
        data3: 0,
        data4: [0; 8],
    };

    pub const fn new(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> Self {
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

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

    pub fn to_string_braced(&self) -> String {
        format!("{{{}}}", self.to_string_lower())
    }

    /// Parses either `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` or `{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}`.
    pub fn parse(input: &str) -> Result<Self, u32> {
        let s = input.trim();
        let inner = if let Some(stripped) = s.strip_prefix('{') {
            stripped
                .strip_suffix('}')
                .ok_or(RPC_S_INVALID_STRING_UUID)?
        } else {
            s
        };
        let parts: Vec<&str> = inner.split('-').collect();
        if parts.len() != 5
            || parts[0].len() != 8
            || parts[1].len() != 4
            || parts[2].len() != 4
            || parts[3].len() != 4
            || parts[4].len() != 12
        {
            return Err(RPC_S_INVALID_STRING_UUID);
        }
        let data1 = u32::from_str_radix(parts[0], 16).map_err(|_| RPC_S_INVALID_STRING_UUID)?;
        let data2 = u16::from_str_radix(parts[1], 16).map_err(|_| RPC_S_INVALID_STRING_UUID)?;
        let data3 = u16::from_str_radix(parts[2], 16).map_err(|_| RPC_S_INVALID_STRING_UUID)?;
        let mut data4 = [0u8; 8];
        for i in 0..2 {
            data4[i] = u8::from_str_radix(&parts[3][i * 2..i * 2 + 2], 16)
                .map_err(|_| RPC_S_INVALID_STRING_UUID)?;
        }
        for i in 0..6 {
            data4[2 + i] = u8::from_str_radix(&parts[4][i * 2..i * 2 + 2], 16)
                .map_err(|_| RPC_S_INVALID_STRING_UUID)?;
        }
        Ok(Self {
            data1,
            data2,
            data3,
            data4,
        })
    }
}

impl fmt::Display for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_string_lower())
    }
}

/// Encodes a Rust `&str` as a NUL-terminated UTF-16 vector.
pub fn to_utf16_nul(s: &str) -> Vec<u16> {
    let mut out: Vec<u16> = s.encode_utf16().collect();
    out.push(0);
    out
}

/// Decodes a NUL-terminated UTF-16 slice into a Rust `String`.
pub fn from_utf16_nul(units: &[u16]) -> String {
    let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
    String::from_utf16_lossy(&units[..end])
}

// ---------------------------------------------------------------------------
// 1. RpcRt4Host (rpcrt4.dll + rpcss.exe)
// ---------------------------------------------------------------------------

/// Supported Windows RPC protocol sequences.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum RpcProtocolSequence {
    /// Local ALPC (`ncalrpc`)
    Ncalrpc,
    /// Named pipes (`ncacn_np`)
    NcacnNp,
    /// TCP/IP (`ncacn_ip_tcp`)
    NcacnIpTcp,
}

impl RpcProtocolSequence {
    pub fn parse(s: &str) -> Result<Self, u32> {
        match s.trim().to_ascii_lowercase().as_str() {
            "ncalrpc" => Ok(Self::Ncalrpc),
            "ncacn_np" => Ok(Self::NcacnNp),
            "ncacn_ip_tcp" => Ok(Self::NcacnIpTcp),
            "" => Err(RPC_S_INVALID_RPC_PROTSEQ),
            _ => Err(RPC_S_PROTSEQ_NOT_SUPPORTED),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ncalrpc => "ncalrpc",
            Self::NcacnNp => "ncacn_np",
            Self::NcacnIpTcp => "ncacn_ip_tcp",
        }
    }
}

/// Registered RPC server endpoint (`RpcServerUseProtseqEpW`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcEndpoint {
    pub protseq: RpcProtocolSequence,
    pub endpoint: String,
    pub max_calls: u32,
    pub security_descriptor: Option<String>,
}

/// RPC interface syntax identifier (`RPC_SYNTAX_IDENTIFIER`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RpcSyntaxId {
    pub uuid: Guid,
    pub major_version: u16,
    pub minor_version: u16,
}

impl RpcSyntaxId {
    pub const fn new(uuid: Guid, major_version: u16, minor_version: u16) -> Self {
        Self {
            uuid,
            major_version,
            minor_version,
        }
    }
}

/// Registered RPC interface (`RpcServerRegisterIfEx`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcInterface {
    pub syntax: RpcSyntaxId,
    pub flags: u32,
    pub max_calls: u32,
    pub max_rpc_size: u32,
}

/// Opaque RPC binding handle (`RPC_BINDING_HANDLE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RpcBindingHandle(pub u64);

/// Parsed RPC string binding (`[ObjUuid@]Protseq:NetworkAddr[Endpoint,Options]`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcStringBinding {
    pub obj_uuid: Option<Guid>,
    pub protseq: RpcProtocolSequence,
    pub network_addr: String,
    pub endpoint: String,
    pub options: String,
}

/// Context passed into local NDR procedure dispatch handlers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcCallContext {
    pub binding: RpcBindingHandle,
    pub interface_uuid: Guid,
    pub proc_num: u32,
    pub protseq: RpcProtocolSequence,
    pub endpoint: String,
    pub is_ndr64: bool,
}

/// Result of `NdrClientCall2` or `NdrClientCall3`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NdrCallResult {
    pub status: u32,
    pub return_value: u64,
    pub output_stub_data: Vec<u8>,
}

/// Local RPC procedure handler callback.
pub type RpcProcHandler = Arc<dyn Fn(&RpcCallContext, &[u8]) -> Result<Vec<u8>, u32> + Send + Sync>;

/// Well-known `rpcss.exe` Endpoint Mapper interface UUID (`e1af8308-5d1f-11c9-91a4-08002b14a0fa`).
pub const IID_RPC_EPMAPPER: Guid = Guid::new(
    0xe1af_8308,
    0x5d1f,
    0x11c9,
    [0x91, 0xa4, 0x08, 0x00, 0x2b, 0x14, 0xa0, 0xfa],
);

/// `rpcss.exe` Endpoint Mapper `ept_lookup` procedure number.
pub const EPT_PROC_LOOKUP: u32 = 2;
/// `rpcss.exe` Endpoint Mapper `ept_map` procedure number.
pub const EPT_PROC_MAP: u32 = 3;

/// `rpcrt4.dll` + `rpcss.exe` endpoint mapper and local NDR dispatch host.
#[derive(Clone)]
pub struct RpcRt4Host {
    endpoints: BTreeMap<(RpcProtocolSequence, String), RpcEndpoint>,
    interfaces: BTreeMap<Guid, RpcInterface>,
    interface_endpoints: BTreeMap<Guid, (RpcProtocolSequence, String)>,
    bindings: BTreeMap<RpcBindingHandle, RpcStringBinding>,
    handlers: BTreeMap<(Guid, u32), RpcProcHandler>,
    next_binding_id: u64,
    prng_state: u64,
    uuid_timestamp: u64,
    uuid_clock_seq: u16,
    uuid_node: [u8; 6],
    total_calls: u64,
}

impl fmt::Debug for RpcRt4Host {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RpcRt4Host")
            .field("endpoints", &self.endpoints.len())
            .field("interfaces", &self.interfaces.len())
            .field("bindings", &self.bindings.len())
            .field("handlers", &self.handlers.len())
            .field("total_calls", &self.total_calls)
            .finish()
    }
}

impl Default for RpcRt4Host {
    fn default() -> Self {
        Self::new()
    }
}

impl RpcRt4Host {
    pub fn new() -> Self {
        let mut host = Self {
            endpoints: BTreeMap::new(),
            interfaces: BTreeMap::new(),
            interface_endpoints: BTreeMap::new(),
            bindings: BTreeMap::new(),
            handlers: BTreeMap::new(),
            next_binding_id: 0x3000_0001,
            prng_state: 0x5EED_CAFE_1234_5678,
            uuid_timestamp: 0x01DB_4F00_0000_0001,
            uuid_clock_seq: 0x1A2B,
            uuid_node: [0x08, 0x00, 0x27, 0x56, 0x49, 0x42],
            total_calls: 0,
        };
        // Seed standard rpcss.exe Endpoint Mapper endpoints and interface.
        let _ = host.rpc_server_use_protseq_ep_w("ncalrpc", 1234, "epmapper", None);
        let _ = host.rpc_server_use_protseq_ep_w("ncacn_np", 1234, r"\pipe\epmapper", None);
        let _ = host.rpc_server_use_protseq_ep_w("ncacn_ip_tcp", 1234, "135", None);
        let _ = host.rpc_server_register_if_ex(
            RpcSyntaxId::new(IID_RPC_EPMAPPER, 3, 0),
            RPC_IF_AUTOLISTEN | RPC_IF_ALLOW_CALLBACKS_WITH_NO_AUTH,
            1234,
            0x10000,
        );
        let _ = host.rpc_ep_register_w(IID_RPC_EPMAPPER, "ncalrpc", "epmapper");
        host
    }

    fn normalize_endpoint(protseq: RpcProtocolSequence, ep: &str) -> Result<String, u32> {
        let trimmed = ep.trim();
        if trimmed.is_empty() {
            return Err(RPC_S_INVALID_ENDPOINT_FORMAT);
        }
        match protseq {
            RpcProtocolSequence::Ncalrpc => Ok(trimmed.to_ascii_lowercase()),
            RpcProtocolSequence::NcacnNp => {
                if !trimmed.starts_with(r"\pipe\") && !trimmed.starts_with(r"\PIPE\") {
                    return Err(RPC_S_INVALID_ENDPOINT_FORMAT);
                }
                Ok(trimmed.to_ascii_lowercase())
            }
            RpcProtocolSequence::NcacnIpTcp => {
                let port: u16 = trimmed.parse().map_err(|_| RPC_S_INVALID_ENDPOINT_FORMAT)?;
                if port == 0 {
                    return Err(RPC_S_INVALID_ENDPOINT_FORMAT);
                }
                Ok(port.to_string())
            }
        }
    }

    /// `RpcServerUseProtseqEpW`: registers a protocol sequence and endpoint.
    pub fn rpc_server_use_protseq_ep_w(
        &mut self,
        protseq: &str,
        max_calls: u32,
        endpoint: &str,
        security_descriptor: Option<&str>,
    ) -> u32 {
        let seq = match RpcProtocolSequence::parse(protseq) {
            Ok(s) => s,
            Err(e) => return e,
        };
        let norm_ep = match Self::normalize_endpoint(seq, endpoint) {
            Ok(ep) => ep,
            Err(e) => return e,
        };
        let key = (seq, norm_ep.clone());
        if self.endpoints.contains_key(&key) {
            return RPC_S_DUPLICATE_ENDPOINT;
        }
        self.endpoints.insert(
            key,
            RpcEndpoint {
                protseq: seq,
                endpoint: norm_ep,
                max_calls: if max_calls == 0 { 1234 } else { max_calls },
                security_descriptor: security_descriptor.map(str::to_string),
            },
        );
        RPC_S_OK
    }

    /// `RpcServerRegisterIfEx`: registers an RPC interface with flags and limits.
    pub fn rpc_server_register_if_ex(
        &mut self,
        syntax: RpcSyntaxId,
        flags: u32,
        max_calls: u32,
        max_rpc_size: u32,
    ) -> u32 {
        if self.interfaces.contains_key(&syntax.uuid) {
            return RPC_S_ALREADY_REGISTERED;
        }
        self.interfaces.insert(
            syntax.uuid,
            RpcInterface {
                syntax,
                flags,
                max_calls,
                max_rpc_size,
            },
        );
        RPC_S_OK
    }

    /// `RpcEpRegisterW`: associates a registered interface UUID with a local endpoint.
    pub fn rpc_ep_register_w(
        &mut self,
        interface_uuid: Guid,
        protseq: &str,
        endpoint: &str,
    ) -> u32 {
        if !self.interfaces.contains_key(&interface_uuid) {
            return RPC_S_UNKNOWN_IF;
        }
        let seq = match RpcProtocolSequence::parse(protseq) {
            Ok(s) => s,
            Err(e) => return e,
        };
        let norm_ep = match Self::normalize_endpoint(seq, endpoint) {
            Ok(ep) => ep,
            Err(e) => return e,
        };
        if !self.endpoints.contains_key(&(seq, norm_ep.clone())) {
            return RPC_S_SERVER_UNAVAILABLE;
        }
        self.interface_endpoints
            .insert(interface_uuid, (seq, norm_ep));
        RPC_S_OK
    }

    /// `RpcEpResolveBinding`: resolves a partial binding handle to the endpoint
    /// registered for `interface_uuid` in the endpoint mapper.
    pub fn rpc_ep_resolve_binding(
        &mut self,
        binding: RpcBindingHandle,
        interface_uuid: Guid,
    ) -> u32 {
        let Some((seq, ep)) = self.interface_endpoints.get(&interface_uuid).cloned() else {
            return RPC_S_UNKNOWN_IF;
        };
        let Some(bind_info) = self.bindings.get_mut(&binding) else {
            return RPC_S_INVALID_BINDING;
        };
        bind_info.protseq = seq;
        bind_info.endpoint = ep;
        RPC_S_OK
    }

    /// `RpcServerUnregisterIf`: removes a registered interface, its endpoint mapping, and handlers.
    pub fn rpc_server_unregister_if(&mut self, interface_uuid: Guid) -> u32 {
        if self.interfaces.remove(&interface_uuid).is_none() {
            return RPC_S_UNKNOWN_IF;
        }
        self.interface_endpoints.remove(&interface_uuid);
        self.handlers.retain(|&(uuid, _), _| uuid != interface_uuid);
        RPC_S_OK
    }

    /// `RpcBindingCopy`: duplicates an existing binding handle.
    pub fn rpc_binding_copy(
        &mut self,
        source: RpcBindingHandle,
    ) -> Result<RpcBindingHandle, u32> {
        let cloned = self
            .bindings
            .get(&source)
            .cloned()
            .ok_or(RPC_S_INVALID_BINDING)?;
        let handle = RpcBindingHandle(self.next_binding_id);
        self.next_binding_id += 1;
        self.bindings.insert(handle, cloned);
        Ok(handle)
    }

    /// Registers a local dispatch callback for `(interface_uuid, proc_num)`.
    pub fn register_proc_handler<F>(&mut self, interface_uuid: Guid, proc_num: u32, handler: F)
    where
        F: Fn(&RpcCallContext, &[u8]) -> Result<Vec<u8>, u32> + Send + Sync + 'static,
    {
        self.handlers
            .insert((interface_uuid, proc_num), Arc::new(handler));
    }

    /// `RpcStringBindingComposeW`: formats a canonical RPC string binding.
    pub fn rpc_string_binding_compose_w(
        obj_uuid: Option<Guid>,
        protseq: &str,
        network_addr: Option<&str>,
        endpoint: Option<&str>,
        options: Option<&str>,
    ) -> Result<String, u32> {
        let seq = RpcProtocolSequence::parse(protseq)?;
        let mut out = String::new();
        if let Some(u) = obj_uuid {
            out.push_str(&u.to_string_lower());
            out.push('@');
        }
        out.push_str(seq.as_str());
        out.push(':');
        if let Some(addr) = network_addr {
            out.push_str(addr);
        }
        let ep = endpoint.unwrap_or("");
        let opt = options.unwrap_or("");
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

    /// `RpcBindingFromStringBindingW`: parses a string binding and allocates a handle.
    pub fn rpc_binding_from_string_binding_w(
        &mut self,
        string_binding: &str,
    ) -> Result<RpcBindingHandle, u32> {
        let raw = string_binding.trim();
        if raw.is_empty() {
            return Err(RPC_S_INVALID_STRING_BINDING);
        }

        // Optional ObjUuid@ prefix.
        let (obj_uuid, rest) = if let Some(at_pos) = raw.find('@') {
            let uuid_str = &raw[..at_pos];
            let uuid = Guid::parse(uuid_str)?;
            (Some(uuid), &raw[at_pos + 1..])
        } else {
            (None, raw)
        };

        let colon_pos = rest.find(':').ok_or(RPC_S_INVALID_STRING_BINDING)?;
        let protseq_str = &rest[..colon_pos];
        let protseq = RpcProtocolSequence::parse(protseq_str)?;
        let after_colon = &rest[colon_pos + 1..];

        let (network_addr, endpoint, options) = if let Some(lbrack) = after_colon.find('[') {
            let rbrack = after_colon
                .rfind(']')
                .ok_or(RPC_S_INVALID_STRING_BINDING)?;
            if rbrack < lbrack {
                return Err(RPC_S_INVALID_STRING_BINDING);
            }
            let addr = after_colon[..lbrack].trim().to_string();
            let inside = &after_colon[lbrack + 1..rbrack];
            let (ep_raw, opt_raw) = if let Some(comma) = inside.find(',') {
                (inside[..comma].trim(), inside[comma + 1..].trim())
            } else {
                (inside.trim(), "")
            };
            let ep = if ep_raw.is_empty() {
                String::new()
            } else {
                Self::normalize_endpoint(protseq, ep_raw)?
            };
            (addr, ep, opt_raw.to_string())
        } else {
            (after_colon.trim().to_string(), String::new(), String::new())
        };

        let handle = RpcBindingHandle(self.next_binding_id);
        self.next_binding_id += 1;
        self.bindings.insert(
            handle,
            RpcStringBinding {
                obj_uuid,
                protseq,
                network_addr,
                endpoint,
                options,
            },
        );
        Ok(handle)
    }

    /// `RpcBindingFree`: releases a binding handle.
    pub fn rpc_binding_free(&mut self, handle: RpcBindingHandle) -> u32 {
        if self.bindings.remove(&handle).is_some() {
            RPC_S_OK
        } else {
            RPC_S_INVALID_BINDING
        }
    }

    pub fn binding_info(&self, handle: RpcBindingHandle) -> Option<&RpcStringBinding> {
        self.bindings.get(&handle)
    }

    fn dispatch_ndr(
        &mut self,
        binding: RpcBindingHandle,
        interface_uuid: Guid,
        proc_num: u32,
        stub_data: &[u8],
        is_ndr64: bool,
    ) -> NdrCallResult {
        let Some(bind_info) = self.bindings.get(&binding).cloned() else {
            return NdrCallResult {
                status: RPC_S_INVALID_BINDING,
                return_value: RPC_S_INVALID_BINDING as u64,
                output_stub_data: Vec::new(),
            };
        };

        // Verify endpoint is registered on the local server.
        let ep_key = (bind_info.protseq, bind_info.endpoint.clone());
        if !bind_info.endpoint.is_empty() && !self.endpoints.contains_key(&ep_key) {
            return NdrCallResult {
                status: RPC_S_SERVER_UNAVAILABLE,
                return_value: RPC_S_SERVER_UNAVAILABLE as u64,
                output_stub_data: Vec::new(),
            };
        }

        // Verify interface is registered.
        let Some(iface) = self.interfaces.get(&interface_uuid) else {
            return NdrCallResult {
                status: RPC_S_UNKNOWN_IF,
                return_value: RPC_S_UNKNOWN_IF as u64,
                output_stub_data: Vec::new(),
            };
        };

        if iface.max_rpc_size > 0 && stub_data.len() > iface.max_rpc_size as usize {
            return NdrCallResult {
                status: RPC_S_CALL_FAILED,
                return_value: RPC_S_CALL_FAILED as u64,
                output_stub_data: Vec::new(),
            };
        }

        // Built-in rpcss.exe Endpoint Mapper dispatch when no custom handler overrides it.
        if interface_uuid == IID_RPC_EPMAPPER && !self.handlers.contains_key(&(interface_uuid, proc_num)) {
            self.total_calls += 1;
            return self.dispatch_epmapper(proc_num, stub_data);
        }

        let Some(handler) = self.handlers.get(&(interface_uuid, proc_num)).cloned() else {
            return NdrCallResult {
                status: RPC_S_PROCNUM_OUT_OF_RANGE,
                return_value: RPC_S_PROCNUM_OUT_OF_RANGE as u64,
                output_stub_data: Vec::new(),
            };
        };

        self.total_calls += 1;
        let ctx = RpcCallContext {
            binding,
            interface_uuid,
            proc_num,
            protseq: bind_info.protseq,
            endpoint: bind_info.endpoint,
            is_ndr64,
        };
        match handler(&ctx, stub_data) {
            Ok(out) => NdrCallResult {
                status: RPC_S_OK,
                return_value: 0,
                output_stub_data: out,
            },
            Err(err_code) => NdrCallResult {
                status: err_code,
                return_value: err_code as u64,
                output_stub_data: Vec::new(),
            },
        }
    }

    fn dispatch_epmapper(&self, proc_num: u32, stub_data: &[u8]) -> NdrCallResult {
        match proc_num {
            EPT_PROC_LOOKUP => {
                let filter = std::str::from_utf8(stub_data).unwrap_or("").trim();
                let mut lines = Vec::new();
                for (seq, ep) in self.endpoints.keys() {
                    let entry = format!("{}:[{}]", seq.as_str(), ep);
                    if filter.is_empty() || entry.starts_with(filter) {
                        lines.push(entry);
                    }
                }
                NdrCallResult {
                    status: RPC_S_OK,
                    return_value: 0,
                    output_stub_data: lines.join("\n").into_bytes(),
                }
            }
            EPT_PROC_MAP => {
                let req = std::str::from_utf8(stub_data).unwrap_or("").trim();
                let Ok(uuid) = Guid::parse(req) else {
                    return NdrCallResult {
                        status: RPC_S_INVALID_STRING_UUID,
                        return_value: RPC_S_INVALID_STRING_UUID as u64,
                        output_stub_data: Vec::new(),
                    };
                };
                match self.interface_endpoints.get(&uuid) {
                    Some((seq, ep)) => NdrCallResult {
                        status: RPC_S_OK,
                        return_value: 0,
                        output_stub_data: format!("{}:[{}]", seq.as_str(), ep).into_bytes(),
                    },
                    None => NdrCallResult {
                        status: RPC_S_UNKNOWN_IF,
                        return_value: RPC_S_UNKNOWN_IF as u64,
                        output_stub_data: Vec::new(),
                    },
                }
            }
            _ => NdrCallResult {
                status: RPC_S_PROCNUM_OUT_OF_RANGE,
                return_value: RPC_S_PROCNUM_OUT_OF_RANGE as u64,
                output_stub_data: Vec::new(),
            },
        }
    }

    /// `NdrClientCall2`: DCE/NDR32 local endpoint procedure dispatch.
    pub fn ndr_client_call2(
        &mut self,
        binding: RpcBindingHandle,
        interface_uuid: Guid,
        proc_num: u32,
        stub_data: &[u8],
    ) -> NdrCallResult {
        self.dispatch_ndr(binding, interface_uuid, proc_num, stub_data, false)
    }

    /// `NdrClientCall3`: NDR64 / Win64 local endpoint procedure dispatch.
    pub fn ndr_client_call3(
        &mut self,
        binding: RpcBindingHandle,
        interface_uuid: Guid,
        proc_num: u32,
        stub_data: &[u8],
    ) -> NdrCallResult {
        self.dispatch_ndr(binding, interface_uuid, proc_num, stub_data, true)
    }

    fn next_rand_u64(&mut self) -> u64 {
        // SplitMix64 deterministic PRNG (zero OS/clock dependencies for wasm32).
        self.prng_state = self.prng_state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.prng_state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// `UuidCreate`: generates a version 4 (random) RFC 4122 UUID.
    pub fn uuid_create(&mut self) -> (u32, Guid) {
        let hi = self.next_rand_u64();
        let lo = self.next_rand_u64();
        let data1 = (hi >> 32) as u32;
        let data2 = ((hi >> 16) & 0xFFFF) as u16;
        let data3 = (((hi & 0xFFFF) as u16) & 0x0FFF) | 0x4000;
        let mut data4 = lo.to_be_bytes();
        data4[0] = (data4[0] & 0x3F) | 0x80;
        (RPC_S_OK, Guid::new(data1, data2, data3, data4))
    }

    /// `UuidCreateSequential`: generates a version 1 sequential UUID.
    pub fn uuid_create_sequential(&mut self) -> (u32, Guid) {
        let ts = self.uuid_timestamp;
        self.uuid_timestamp = self.uuid_timestamp.wrapping_add(1);
        let data1 = (ts & 0xFFFF_FFFF) as u32;
        let data2 = ((ts >> 32) & 0xFFFF) as u16;
        let data3 = (((ts >> 48) & 0x0FFF) as u16) | 0x1000;
        let clk_hi = (((self.uuid_clock_seq >> 8) as u8) & 0x3F) | 0x80;
        let clk_lo = (self.uuid_clock_seq & 0xFF) as u8;
        let data4 = [
            clk_hi,
            clk_lo,
            self.uuid_node[0],
            self.uuid_node[1],
            self.uuid_node[2],
            self.uuid_node[3],
            self.uuid_node[4],
            self.uuid_node[5],
        ];
        (RPC_S_OK, Guid::new(data1, data2, data3, data4))
    }

    /// `UuidToStringW`: formats a UUID as lowercase `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`.
    pub fn uuid_to_string_w(uuid: &Guid) -> String {
        uuid.to_string_lower()
    }

    /// `UuidFromStringW`: parses a UUID string into a `Guid`.
    pub fn uuid_from_string_w(s: &str) -> Result<Guid, u32> {
        Guid::parse(s)
    }

    pub fn endpoints(&self) -> Vec<&RpcEndpoint> {
        self.endpoints.values().collect()
    }

    pub fn interfaces(&self) -> Vec<&RpcInterface> {
        self.interfaces.values().collect()
    }

    pub fn total_calls(&self) -> u64 {
        self.total_calls
    }
}

// ---------------------------------------------------------------------------
// 2. UserEnvHost (userenv.dll)
// ---------------------------------------------------------------------------

pub const PI_NOUI: u32 = 0x0000_0001;
pub const PI_APPLYPOLICY: u32 = 0x0000_0002;

pub const PT_LOCAL: u32 = 0x0000_0000;
pub const PT_TEMPORARY: u32 = 0x0000_0001;
pub const PT_ROAMING: u32 = 0x0000_0002;
pub const PT_MANDATORY: u32 = 0x0000_0004;
pub const PT_ROAMING_PREEXISTING: u32 = 0x0000_0008;

/// Opaque user access token handle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct UserToken(pub u64);

pub const SYSTEM_USER_TOKEN: UserToken = UserToken(0x100);
pub const DEFAULT_USER_TOKEN: UserToken = UserToken(0x101);
pub const DARCY_REED_USER_TOKEN: UserToken = UserToken(0x102);

pub const DARCY_REED_USER_NAME: &str = "Darcy Reed";
pub const DARCY_REED_DOMAIN: &str = "VIBEOS";
pub const DARCY_REED_SID: &str = "S-1-5-21-3623811015-3361044348-30300820-1001";
pub const DARCY_REED_PROFILE_DIR: &str = r"C:\Users\Darcy Reed";
pub const DARCY_REED_XP_PROFILE_DIR: &str = r"C:\Documents and Settings\Darcy Reed";

/// Standard Windows user profile directory layout (e.g. `C:\Users\Darcy Reed\...`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserProfilePaths {
    pub root: String,
    pub desktop: String,
    pub documents: String,
    pub downloads: String,
    pub pictures: String,
    pub music: String,
    pub videos: String,
    pub appdata_roaming: String,
    pub appdata_local: String,
    pub appdata_locallow: String,
    pub temp: String,
    pub start_menu_programs: String,
    pub ntuser_dat: String,
    pub usrclass_dat: String,
}

impl UserProfilePaths {
    pub fn from_root(profile_dir: &str) -> Self {
        let root = profile_dir.trim_end_matches('\\').to_string();
        Self {
            desktop: format!(r"{}\Desktop", root),
            documents: format!(r"{}\Documents", root),
            downloads: format!(r"{}\Downloads", root),
            pictures: format!(r"{}\Pictures", root),
            music: format!(r"{}\Music", root),
            videos: format!(r"{}\Videos", root),
            appdata_roaming: format!(r"{}\AppData\Roaming", root),
            appdata_local: format!(r"{}\AppData\Local", root),
            appdata_locallow: format!(r"{}\AppData\LocalLow", root),
            temp: format!(r"{}\AppData\Local\Temp", root),
            start_menu_programs: format!(
                r"{}\AppData\Roaming\Microsoft\Windows\Start Menu\Programs",
                root
            ),
            ntuser_dat: format!(r"{}\NTUSER.DAT", root),
            usrclass_dat: format!(r"{}\AppData\Local\Microsoft\Windows\UsrClass.dat", root),
            root,
        }
    }
}

/// Opaque loaded user profile registry hive handle (`PROFILEINFOW.hProfile`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ProfileHandle(pub u64);

/// Opaque environment block handle returned by `CreateEnvironmentBlock`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct EnvBlockHandle(pub u64);

/// `PROFILEINFOW` structure for `LoadUserProfileW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProfileInfoW {
    pub flags: u32,
    pub user_name: String,
    pub profile_path: Option<String>,
    pub default_path: Option<String>,
    pub server_name: Option<String>,
    pub policy_path: Option<String>,
    pub h_profile: ProfileHandle,
}

impl ProfileInfoW {
    pub fn new(user_name: impl Into<String>) -> Self {
        Self {
            flags: PI_NOUI,
            user_name: user_name.into(),
            profile_path: None,
            default_path: None,
            server_name: None,
            policy_path: None,
            h_profile: ProfileHandle(0),
        }
    }
}

#[derive(Debug, Clone)]
struct UserProfileEntry {
    user_name: String,
    domain: String,
    sid: String,
    profile_dir: String,
    profile_type: u32,
    h_profile: ProfileHandle,
    ref_count: u32,
    extra_env: BTreeMap<String, String>,
}

/// `userenv.dll` profile loader and per-user environment block host.
#[derive(Debug, Clone)]
pub struct UserEnvHost {
    profiles_dir: String,
    default_user_profile_dir: String,
    all_users_profile_dir: String,
    system_env: BTreeMap<String, String>,
    users: BTreeMap<UserToken, UserProfileEntry>,
    env_blocks: BTreeMap<EnvBlockHandle, BTreeMap<String, String>>,
    next_user_token: u64,
    next_profile_handle: u64,
    next_env_handle: u64,
    machine_policy_refreshes: u32,
    user_policy_refreshes: u32,
}

impl Default for UserEnvHost {
    fn default() -> Self {
        Self::new()
    }
}

impl UserEnvHost {
    pub fn new() -> Self {
        let mut system_env = BTreeMap::new();
        system_env.insert("ALLUSERSPROFILE".into(), r"C:\ProgramData".into());
        system_env.insert(
            "CommonProgramFiles".into(),
            r"C:\Program Files\Common Files".into(),
        );
        system_env.insert(
            "CommonProgramFiles(x86)".into(),
            r"C:\Program Files (x86)\Common Files".into(),
        );
        system_env.insert("COMPUTERNAME".into(), "VIBEOS".into());
        system_env.insert("ComSpec".into(), r"C:\Windows\system32\cmd.exe".into());
        system_env.insert("NUMBER_OF_PROCESSORS".into(), "4".into());
        system_env.insert("OS".into(), "Windows_NT".into());
        system_env.insert(
            "PATHEXT".into(),
            ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC".into(),
        );
        system_env.insert("PROCESSOR_ARCHITECTURE".into(), "AMD64".into());
        system_env.insert("ProgramData".into(), r"C:\ProgramData".into());
        system_env.insert("ProgramFiles".into(), r"C:\Program Files".into());
        system_env.insert(
            "ProgramFiles(x86)".into(),
            r"C:\Program Files (x86)".into(),
        );
        system_env.insert("ProgramW6432".into(), r"C:\Program Files".into());
        system_env.insert("PUBLIC".into(), r"C:\Users\Public".into());
        system_env.insert("SystemDrive".into(), "C:".into());
        system_env.insert("SystemRoot".into(), r"C:\Windows".into());
        system_env.insert("TEMP".into(), r"C:\Windows\TEMP".into());
        system_env.insert("TMP".into(), r"C:\Windows\TEMP".into());
        system_env.insert("windir".into(), r"C:\Windows".into());
        system_env.insert(
            "Path".into(),
            r"C:\Windows\system32;C:\Windows;C:\Windows\System32\Wbem;C:\Windows\System32\WindowsPowerShell\v1.0\".into(),
        );

        let mut host = Self {
            profiles_dir: r"C:\Users".into(),
            default_user_profile_dir: r"C:\Users\Default".into(),
            all_users_profile_dir: r"C:\ProgramData".into(),
            system_env,
            users: BTreeMap::new(),
            env_blocks: BTreeMap::new(),
            next_user_token: 0x200,
            next_profile_handle: 0x8000_1000,
            next_env_handle: 0x4000_0001,
            machine_policy_refreshes: 0,
            user_policy_refreshes: 0,
        };

        host.register_user_token(
            SYSTEM_USER_TOKEN,
            "SYSTEM",
            "NT AUTHORITY",
            "S-1-5-18",
            Some(r"C:\Windows\system32\config\systemprofile"),
        );
        host.register_user_token(
            DEFAULT_USER_TOKEN,
            "User",
            "VIBEOS",
            "S-1-5-21-1000000000-1000000000-1000000000-1001",
            None,
        );
        host.register_user_token(
            DARCY_REED_USER_TOKEN,
            DARCY_REED_USER_NAME,
            DARCY_REED_DOMAIN,
            DARCY_REED_SID,
            Some(DARCY_REED_PROFILE_DIR),
        );
        host
    }

    fn build_user_profile_env(
        user_name: &str,
        domain: &str,
        profile_dir: &str,
    ) -> BTreeMap<String, String> {
        let paths = UserProfilePaths::from_root(profile_dir);
        let drive = if profile_dir.len() >= 2 && profile_dir.as_bytes()[1] == b':' {
            &profile_dir[..2]
        } else {
            "C:"
        };
        let home_path = profile_dir
            .strip_prefix(drive)
            .unwrap_or(profile_dir)
            .to_string();

        let mut extra_env = BTreeMap::new();
        extra_env.insert("USERNAME".into(), user_name.into());
        extra_env.insert("USERDOMAIN".into(), domain.into());
        extra_env.insert("USERDOMAIN_ROAMINGPROFILE".into(), domain.into());
        extra_env.insert("USERPROFILE".into(), paths.root.clone());
        extra_env.insert("HOMEDRIVE".into(), drive.into());
        extra_env.insert("HOMEPATH".into(), home_path);
        extra_env.insert("APPDATA".into(), paths.appdata_roaming);
        extra_env.insert("LOCALAPPDATA".into(), paths.appdata_local);
        extra_env.insert("TEMP".into(), paths.temp.clone());
        extra_env.insert("TMP".into(), paths.temp);
        extra_env
    }

    pub fn register_user_token(
        &mut self,
        token: UserToken,
        user_name: &str,
        domain: &str,
        sid: &str,
        custom_profile_dir: Option<&str>,
    ) {
        let profile_dir = match custom_profile_dir {
            Some(p) => p.to_string(),
            None => format!(r"{}\{}", self.profiles_dir, user_name),
        };
        let extra_env = Self::build_user_profile_env(user_name, domain, &profile_dir);

        self.users.insert(
            token,
            UserProfileEntry {
                user_name: user_name.into(),
                domain: domain.into(),
                sid: sid.into(),
                profile_dir,
                profile_type: PT_LOCAL,
                h_profile: ProfileHandle(0),
                ref_count: 0,
                extra_env,
            },
        );
    }

    /// `LoadUserProfileW`: loads a user's profile hive and updates `info.h_profile`.
    pub fn load_user_profile_w(
        &mut self,
        token: UserToken,
        info: &mut ProfileInfoW,
    ) -> Result<ProfileHandle, u32> {
        if info.user_name.trim().is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let entry = self.users.get_mut(&token).ok_or(ERROR_NO_SUCH_USER)?;
        if let Some(ref custom_path) = info.profile_path
            && !custom_path.is_empty()
        {
            entry.profile_dir = custom_path.clone();
            entry.extra_env =
                Self::build_user_profile_env(&entry.user_name, &entry.domain, custom_path);
        }
        if info.default_path.is_none() {
            info.default_path = Some(self.default_user_profile_dir.clone());
        }
        if entry.ref_count == 0 {
            let handle = ProfileHandle(self.next_profile_handle);
            self.next_profile_handle += 1;
            entry.h_profile = handle;
        }
        entry.ref_count += 1;
        info.h_profile = entry.h_profile;
        info.profile_path = Some(entry.profile_dir.clone());
        let h_profile = entry.h_profile;
        if (info.flags & PI_APPLYPOLICY) != 0 {
            self.user_policy_refreshes = self.user_policy_refreshes.saturating_add(1);
        }
        Ok(h_profile)
    }

    /// `UnloadUserProfile`: decrements profile refcount and unloads when zero.
    pub fn unload_user_profile(
        &mut self,
        token: UserToken,
        h_profile: ProfileHandle,
    ) -> Result<(), u32> {
        let entry = self.users.get_mut(&token).ok_or(ERROR_INVALID_HANDLE)?;
        if entry.ref_count == 0 || entry.h_profile != h_profile {
            return Err(ERROR_INVALID_HANDLE);
        }
        entry.ref_count -= 1;
        if entry.ref_count == 0 {
            entry.h_profile = ProfileHandle(0);
        }
        Ok(())
    }

    pub fn is_profile_loaded(&self, token: UserToken) -> bool {
        self.users.get(&token).is_some_and(|e| e.ref_count > 0)
    }

    fn build_env_map(
        &self,
        token: Option<UserToken>,
        inherit_env: Option<&BTreeMap<String, String>>,
    ) -> Result<BTreeMap<String, String>, u32> {
        let mut merged = self.system_env.clone();
        if let Some(tok) = token {
            let entry = self.users.get(&tok).ok_or(ERROR_NO_SUCH_USER)?;
            for (k, v) in &entry.extra_env {
                Self::insert_ci(&mut merged, k, v);
            }
        }
        if let Some(inh) = inherit_env {
            for (k, v) in inh {
                Self::insert_ci(&mut merged, k, v);
            }
        }
        Ok(merged)
    }

    fn insert_ci(map: &mut BTreeMap<String, String>, key: &str, val: &str) {
        let existing = map
            .keys()
            .find(|k| k.eq_ignore_ascii_case(key))
            .cloned();
        if let Some(old_key) = existing {
            map.remove(&old_key);
        }
        map.insert(key.to_string(), val.to_string());
    }

    fn lookup_ci<'a>(map: &'a BTreeMap<String, String>, key: &str) -> Option<&'a str> {
        map.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }

    /// `CreateEnvironmentBlock`: creates a double-NUL-terminated UTF-16 environment block.
    pub fn create_environment_block(
        &mut self,
        token: Option<UserToken>,
        inherit_env: Option<&BTreeMap<String, String>>,
    ) -> Result<(EnvBlockHandle, Vec<u16>), u32> {
        let merged = self.build_env_map(token, inherit_env)?;
        let mut utf16 = Vec::new();
        for (k, v) in &merged {
            utf16.extend(k.encode_utf16());
            utf16.push(b'=' as u16);
            utf16.extend(v.encode_utf16());
            utf16.push(0);
        }
        utf16.push(0);

        let handle = EnvBlockHandle(self.next_env_handle);
        self.next_env_handle += 1;
        self.env_blocks.insert(handle, merged);
        Ok((handle, utf16))
    }

    /// `DestroyEnvironmentBlock`: frees an allocated environment block.
    pub fn destroy_environment_block(&mut self, handle: EnvBlockHandle) -> Result<(), u32> {
        if self.env_blocks.remove(&handle).is_some() {
            Ok(())
        } else {
            Err(ERROR_INVALID_HANDLE)
        }
    }

    pub fn env_block_map(&self, handle: EnvBlockHandle) -> Option<&BTreeMap<String, String>> {
        self.env_blocks.get(&handle)
    }

    /// `GetUserProfileDirectoryW`: returns the user's profile directory path.
    pub fn get_user_profile_directory_w(&self, token: UserToken) -> Result<String, u32> {
        self.users
            .get(&token)
            .map(|e| e.profile_dir.clone())
            .ok_or(ERROR_NO_SUCH_USER)
    }

    /// `GetProfilesDirectoryW`: returns the root profiles directory (default `C:\Users`).
    pub fn get_profiles_directory_w(&self) -> String {
        self.profiles_dir.clone()
    }

    /// `GetDefaultUserProfileDirectoryW`: returns the default user profile directory (`C:\Users\Default`).
    pub fn get_default_user_profile_directory_w(&self) -> String {
        self.default_user_profile_dir.clone()
    }

    /// `GetAllUsersProfileDirectoryW`: returns the shared all-users profile directory (`C:\ProgramData`).
    pub fn get_all_users_profile_directory_w(&self) -> String {
        self.all_users_profile_dir.clone()
    }

    /// `GetProfileType`: returns the profile type flags (`PT_LOCAL`, `PT_ROAMING`, etc.) for `token`.
    pub fn get_profile_type(&self, token: UserToken) -> Result<u32, u32> {
        self.users
            .get(&token)
            .map(|e| e.profile_type)
            .ok_or(ERROR_NO_SUCH_USER)
    }

    /// Updates the profile type flags for a registered user token.
    pub fn set_profile_type(&mut self, token: UserToken, profile_type: u32) -> Result<(), u32> {
        let entry = self.users.get_mut(&token).ok_or(ERROR_NO_SUCH_USER)?;
        entry.profile_type = profile_type;
        Ok(())
    }

    /// Returns the full Windows profile subdirectory layout for `token`.
    pub fn get_user_profile_paths(&self, token: UserToken) -> Result<UserProfilePaths, u32> {
        let dir = self.get_user_profile_directory_w(token)?;
        Ok(UserProfilePaths::from_root(&dir))
    }

    /// Returns Darcy Reed's canonical Windows profile directory layout (`C:\Users\Darcy Reed\...`).
    pub fn darcy_reed_profile_paths(&self) -> UserProfilePaths {
        self.get_user_profile_paths(DARCY_REED_USER_TOKEN)
            .unwrap_or_else(|_| UserProfilePaths::from_root(DARCY_REED_PROFILE_DIR))
    }

    /// `CreateProfile`: creates a new local user profile under `profiles_dir` for `(sid, user_name)`.
    pub fn create_profile(
        &mut self,
        sid: &str,
        user_name: &str,
        domain: &str,
    ) -> Result<(UserToken, String), u32> {
        if sid.trim().is_empty() || user_name.trim().is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        if self
            .users
            .values()
            .any(|u| u.sid.eq_ignore_ascii_case(sid) || u.user_name.eq_ignore_ascii_case(user_name))
        {
            return Err(ERROR_ALREADY_EXISTS);
        }
        let token = UserToken(self.next_user_token);
        self.next_user_token += 1;
        let profile_dir = format!(r"{}\{}", self.profiles_dir, user_name);
        self.register_user_token(token, user_name, domain, sid, Some(&profile_dir));
        Ok((token, profile_dir))
    }

    /// `DeleteProfileW`: removes an unloaded user profile by SID.
    pub fn delete_profile_w(&mut self, sid: &str) -> Result<(), u32> {
        let target_token = self
            .users
            .iter()
            .find(|(_, u)| u.sid.eq_ignore_ascii_case(sid))
            .map(|(&tok, _)| tok)
            .ok_or(ERROR_NO_SUCH_USER)?;
        if self.users[&target_token].ref_count > 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.users.remove(&target_token);
        Ok(())
    }

    /// `RefreshPolicyEx`: triggers a machine or user Group Policy refresh.
    pub fn refresh_policy_ex(&mut self, is_machine: bool) -> u32 {
        if is_machine {
            self.machine_policy_refreshes = self.machine_policy_refreshes.saturating_add(1);
        } else {
            self.user_policy_refreshes = self.user_policy_refreshes.saturating_add(1);
        }
        ERROR_SUCCESS
    }

    /// Returns `(machine_refreshes, user_refreshes)` recorded by `RefreshPolicyEx` / `LoadUserProfileW`.
    pub fn policy_refresh_counts(&self) -> (u32, u32) {
        (self.machine_policy_refreshes, self.user_policy_refreshes)
    }

    /// `ExpandEnvironmentStringsForUserW`: expands `%VAR%` references using the user's environment.
    pub fn expand_environment_strings_for_user_w(
        &self,
        token: Option<UserToken>,
        src: &str,
    ) -> Result<String, u32> {
        let env = self.build_env_map(token, None)?;
        let bytes = src.as_bytes();
        let mut out = String::with_capacity(src.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if let Some(rel_end) = src[i + 1..].find('%') {
                    let var_name = &src[i + 1..i + 1 + rel_end];
                    if !var_name.is_empty()
                        && let Some(val) = Self::lookup_ci(&env, var_name)
                    {
                        out.push_str(val);
                        i = i + 1 + rel_end + 1;
                        continue;
                    }
                    // Unmatched variable stays literal (including both '%' delimiters).
                    out.push_str(&src[i..=i + 1 + rel_end]);
                    i = i + 1 + rel_end + 1;
                    continue;
                }
            }
            let ch = src[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        Ok(out)
    }

    pub fn user_sid(&self, token: UserToken) -> Option<&str> {
        self.users.get(&token).map(|u| u.sid.as_str())
    }

    pub fn user_name_and_domain(&self, token: UserToken) -> Option<(&str, &str)> {
        self.users
            .get(&token)
            .map(|u| (u.user_name.as_str(), u.domain.as_str()))
    }
}

// ---------------------------------------------------------------------------
// 3. WtsApiHost (wtsapi32.dll)
// ---------------------------------------------------------------------------

pub const WTS_CURRENT_SERVER_HANDLE: u64 = 0;
pub const WTS_CURRENT_SESSION: u32 = u32::MAX;

pub const NOTIFY_FOR_THIS_SESSION: u32 = 0;
pub const NOTIFY_FOR_ALL_SESSIONS: u32 = 1;

pub const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
pub const WTS_CONSOLE_CONNECT: u32 = 0x1;
pub const WTS_CONSOLE_DISCONNECT: u32 = 0x2;
pub const WTS_REMOTE_CONNECT: u32 = 0x3;
pub const WTS_REMOTE_DISCONNECT: u32 = 0x4;
pub const WTS_SESSION_LOGON: u32 = 0x5;
pub const WTS_SESSION_LOGOFF: u32 = 0x6;
pub const WTS_SESSION_LOCK: u32 = 0x7;
pub const WTS_SESSION_UNLOCK: u32 = 0x8;

/// `WTS_CONNECTSTATE_CLASS`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WtsConnectStateClass {
    Active = 0,
    Connected = 1,
    ConnectQuery = 2,
    Shadow = 3,
    Disconnected = 4,
    Idle = 5,
    Listen = 6,
    Reset = 7,
    Down = 8,
    Init = 9,
}

/// `WTS_INFO_CLASS` subset queried by Explorer, Winlogon, and services.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WtsInfoClass {
    InitialProgram = 0,
    ApplicationName = 1,
    WorkingDirectory = 2,
    SessionId = 4,
    UserName = 5,
    WinStationName = 6,
    DomainName = 7,
    ConnectState = 8,
    ClientBuildNumber = 9,
    ClientName = 10,
    ClientDirectory = 11,
    ClientDisplay = 15,
    ClientProtocolType = 16,
}

/// `WTS_SESSION_INFOW` + extended session metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WtsSessionInfoW {
    pub session_id: u32,
    pub win_station_name: String,
    pub state: WtsConnectStateClass,
    pub user_name: String,
    pub domain_name: String,
    pub client_name: String,
    pub client_protocol_type: u16,
    pub client_build_number: u32,
    pub display_width: u32,
    pub display_height: u32,
    pub color_depth: u32,
}

/// `WTS_PROCESS_INFOW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WtsProcessInfoW {
    pub session_id: u32,
    pub process_id: u32,
    pub process_name: String,
    pub user_sid: String,
}

/// Typed value returned by `WTSQuerySessionInformationW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WtsSessionInfoValue {
    Str(String),
    U32(u32),
    U16(u16),
    ConnectState(WtsConnectStateClass),
    Display {
        width: u32,
        height: u32,
        color_depth: u32,
    },
}

/// Queued `WM_WTSSESSION_CHANGE` notification delivered to registered windows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WtsNotification {
    pub hwnd: u64,
    pub event_code: u32,
    pub session_id: u32,
}

/// Extended per-session launch, lock, and token metadata (`WTSINFOEXW` backing state).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WtsSessionInfoEx {
    pub session_id: u32,
    pub state: WtsConnectStateClass,
    pub win_station_name: String,
    pub user_name: String,
    pub domain_name: String,
    pub initial_program: String,
    pub application_name: String,
    pub working_directory: String,
    pub client_directory: String,
    pub session_locked: bool,
    pub logon_time: u64,
    pub connect_time: u64,
    pub last_input_time: u64,
}

#[derive(Debug, Clone)]
struct WtsSessionExtended {
    initial_program: String,
    application_name: String,
    working_directory: String,
    client_directory: String,
    user_token: Option<UserToken>,
    session_locked: bool,
    logon_time: u64,
    connect_time: u64,
    last_input_time: u64,
}

impl WtsSessionExtended {
    fn default_for_session(session: &WtsSessionInfoW) -> Self {
        if session.session_id == 0 {
            Self {
                initial_program: String::new(),
                application_name: "services.exe".into(),
                working_directory: r"C:\Windows\system32".into(),
                client_directory: String::new(),
                user_token: Some(SYSTEM_USER_TOKEN),
                session_locked: false,
                logon_time: 133_500_000_000_000_000,
                connect_time: 133_500_000_000_000_000,
                last_input_time: 133_500_000_000_000_000,
            }
        } else {
            let working_directory = if session.user_name.is_empty() {
                r"C:\Windows\system32".into()
            } else {
                format!(r"C:\Users\{}", session.user_name)
            };
            let user_token = if session.user_name.eq_ignore_ascii_case(DARCY_REED_USER_NAME) {
                Some(DARCY_REED_USER_TOKEN)
            } else if session.user_name.eq_ignore_ascii_case("User") {
                Some(DEFAULT_USER_TOKEN)
            } else {
                None
            };
            let client_directory = if session.client_protocol_type == 0 {
                r"C:\Windows\system32".into()
            } else {
                r"C:\Windows\system32\mstscax.dll".into()
            };
            Self {
                initial_program: r"C:\Windows\explorer.exe".into(),
                application_name: "explorer.exe".into(),
                working_directory,
                client_directory,
                user_token,
                session_locked: false,
                logon_time: 133_500_000_010_000_000,
                connect_time: 133_500_000_010_000_000,
                last_input_time: 133_500_000_015_000_000,
            }
        }
    }
}

/// `wtsapi32.dll` Remote Desktop / Terminal Services session manager host.
#[derive(Debug, Clone)]
pub struct WtsApiHost {
    sessions: BTreeMap<u32, WtsSessionInfoW>,
    session_ext: BTreeMap<u32, WtsSessionExtended>,
    processes: Vec<WtsProcessInfoW>,
    active_console_session: u32,
    /// Map of `hwnd -> (notify_flags, registered_session_id)`.
    notification_registrations: BTreeMap<u64, (u32, u32)>,
    pending_notifications: Vec<WtsNotification>,
    timestamp_tick: u64,
}

impl Default for WtsApiHost {
    fn default() -> Self {
        Self::new()
    }
}

impl WtsApiHost {
    pub fn new() -> Self {
        let mut sessions = BTreeMap::new();
        sessions.insert(
            0,
            WtsSessionInfoW {
                session_id: 0,
                win_station_name: "Services".into(),
                state: WtsConnectStateClass::Disconnected,
                user_name: "SYSTEM".into(),
                domain_name: "NT AUTHORITY".into(),
                client_name: String::new(),
                client_protocol_type: 0,
                client_build_number: 19045,
                display_width: 0,
                display_height: 0,
                color_depth: 0,
            },
        );
        sessions.insert(
            1,
            WtsSessionInfoW {
                session_id: 1,
                win_station_name: "Console".into(),
                state: WtsConnectStateClass::Active,
                user_name: "User".into(),
                domain_name: "VIBEOS".into(),
                client_name: "VIBEOS".into(),
                client_protocol_type: 0,
                client_build_number: 19045,
                display_width: 1280,
                display_height: 720,
                color_depth: 32,
            },
        );

        let processes = vec![
            WtsProcessInfoW {
                session_id: 0,
                process_id: 4,
                process_name: "System".into(),
                user_sid: "S-1-5-18".into(),
            },
            WtsProcessInfoW {
                session_id: 0,
                process_id: 312,
                process_name: "smss.exe".into(),
                user_sid: "S-1-5-18".into(),
            },
            WtsProcessInfoW {
                session_id: 0,
                process_id: 448,
                process_name: "wininit.exe".into(),
                user_sid: "S-1-5-18".into(),
            },
            WtsProcessInfoW {
                session_id: 0,
                process_id: 520,
                process_name: "services.exe".into(),
                user_sid: "S-1-5-18".into(),
            },
            WtsProcessInfoW {
                session_id: 0,
                process_id: 540,
                process_name: "lsass.exe".into(),
                user_sid: "S-1-5-18".into(),
            },
            WtsProcessInfoW {
                session_id: 1,
                process_id: 612,
                process_name: "winlogon.exe".into(),
                user_sid: "S-1-5-18".into(),
            },
            WtsProcessInfoW {
                session_id: 1,
                process_id: 880,
                process_name: "dwm.exe".into(),
                user_sid: "S-1-5-90-0-1".into(),
            },
            WtsProcessInfoW {
                session_id: 1,
                process_id: 1420,
                process_name: "explorer.exe".into(),
                user_sid: "S-1-5-21-1000000000-1000000000-1000000000-1001".into(),
            },
        ];

        let mut session_ext = BTreeMap::new();
        for (&sid, s) in &sessions {
            session_ext.insert(sid, WtsSessionExtended::default_for_session(s));
        }

        Self {
            sessions,
            session_ext,
            processes,
            active_console_session: 1,
            notification_registrations: BTreeMap::new(),
            pending_notifications: Vec::new(),
            timestamp_tick: 133_500_000_020_000_000,
        }
    }

    /// Creates a `WtsApiHost` initialized with Darcy Reed as the active console user in Session 1.
    pub fn for_darcy_reed() -> Self {
        let mut host = Self::new();
        if let Some(s1) = host.sessions.get_mut(&1) {
            s1.user_name = DARCY_REED_USER_NAME.into();
            s1.domain_name = DARCY_REED_DOMAIN.into();
        }
        if let Some(ext) = host.session_ext.get_mut(&1) {
            ext.working_directory = DARCY_REED_PROFILE_DIR.into();
            ext.user_token = Some(DARCY_REED_USER_TOKEN);
        }
        for proc in &mut host.processes {
            if proc.session_id == 1 && proc.process_name.eq_ignore_ascii_case("explorer.exe") {
                proc.user_sid = DARCY_REED_SID.into();
            }
        }
        host
    }

    fn resolve_session_id(&self, session_id: u32) -> u32 {
        if session_id == WTS_CURRENT_SESSION {
            self.active_console_session
        } else {
            session_id
        }
    }

    /// `WTSEnumerateSessionsW`: returns all active and disconnected sessions.
    pub fn wts_enumerate_sessions_w(&self) -> Vec<WtsSessionInfoW> {
        self.sessions.values().cloned().collect()
    }

    /// `WTSEnumerateProcessesW`: returns all tracked processes across sessions.
    pub fn wts_enumerate_processes_w(&self) -> Vec<WtsProcessInfoW> {
        self.processes.clone()
    }

    /// `WTSQuerySessionInformationW`: queries a specific property of a session.
    pub fn wts_query_session_information_w(
        &self,
        session_id: u32,
        info_class: WtsInfoClass,
    ) -> Result<WtsSessionInfoValue, u32> {
        let sid = self.resolve_session_id(session_id);
        let session = self.sessions.get(&sid).ok_or(ERROR_NOT_FOUND)?;
        let ext = self.session_ext.get(&sid);
        Ok(match info_class {
            WtsInfoClass::InitialProgram => {
                WtsSessionInfoValue::Str(ext.map(|e| e.initial_program.clone()).unwrap_or_default())
            }
            WtsInfoClass::ApplicationName => {
                WtsSessionInfoValue::Str(ext.map(|e| e.application_name.clone()).unwrap_or_default())
            }
            WtsInfoClass::WorkingDirectory => {
                WtsSessionInfoValue::Str(ext.map(|e| e.working_directory.clone()).unwrap_or_default())
            }
            WtsInfoClass::ClientDirectory => {
                WtsSessionInfoValue::Str(ext.map(|e| e.client_directory.clone()).unwrap_or_default())
            }
            WtsInfoClass::SessionId => WtsSessionInfoValue::U32(session.session_id),
            WtsInfoClass::UserName => WtsSessionInfoValue::Str(session.user_name.clone()),
            WtsInfoClass::WinStationName => {
                WtsSessionInfoValue::Str(session.win_station_name.clone())
            }
            WtsInfoClass::DomainName => WtsSessionInfoValue::Str(session.domain_name.clone()),
            WtsInfoClass::ConnectState => WtsSessionInfoValue::ConnectState(session.state),
            WtsInfoClass::ClientBuildNumber => {
                WtsSessionInfoValue::U32(session.client_build_number)
            }
            WtsInfoClass::ClientName => WtsSessionInfoValue::Str(session.client_name.clone()),
            WtsInfoClass::ClientProtocolType => {
                WtsSessionInfoValue::U16(session.client_protocol_type)
            }
            WtsInfoClass::ClientDisplay => WtsSessionInfoValue::Display {
                width: session.display_width,
                height: session.display_height,
                color_depth: session.color_depth,
            },
        })
    }

    /// Queries full extended session metadata (`WTSINFOEXW`).
    pub fn wts_query_session_info_ex(&self, session_id: u32) -> Result<WtsSessionInfoEx, u32> {
        let sid = self.resolve_session_id(session_id);
        let session = self.sessions.get(&sid).ok_or(ERROR_NOT_FOUND)?;
        let ext = self.session_ext.get(&sid);
        Ok(WtsSessionInfoEx {
            session_id: session.session_id,
            state: session.state,
            win_station_name: session.win_station_name.clone(),
            user_name: session.user_name.clone(),
            domain_name: session.domain_name.clone(),
            initial_program: ext.map(|e| e.initial_program.clone()).unwrap_or_default(),
            application_name: ext.map(|e| e.application_name.clone()).unwrap_or_default(),
            working_directory: ext.map(|e| e.working_directory.clone()).unwrap_or_default(),
            client_directory: ext.map(|e| e.client_directory.clone()).unwrap_or_default(),
            session_locked: ext.is_some_and(|e| e.session_locked),
            logon_time: ext.map_or(0, |e| e.logon_time),
            connect_time: ext.map_or(0, |e| e.connect_time),
            last_input_time: ext.map_or(0, |e| e.last_input_time),
        })
    }

    /// `WTSQueryUserToken`: retrieves the primary user access token for `session_id`.
    pub fn wts_query_user_token(&self, session_id: u32) -> Result<UserToken, u32> {
        let sid = self.resolve_session_id(session_id);
        if !self.sessions.contains_key(&sid) {
            return Err(ERROR_NOT_FOUND);
        }
        self.session_ext
            .get(&sid)
            .and_then(|e| e.user_token)
            .ok_or(ERROR_NO_SUCH_USER)
    }

    /// `WTSGetActiveConsoleSessionId`: returns the currently attached console session id.
    pub fn wts_get_active_console_session_id(&self) -> u32 {
        self.active_console_session
    }

    /// Updates launch metadata returned by `WTSQuerySessionInformationW` for a session.
    pub fn set_session_launch_info(
        &mut self,
        session_id: u32,
        initial_program: &str,
        application_name: &str,
        working_directory: &str,
        client_directory: &str,
    ) -> Result<(), u32> {
        let sid = self.resolve_session_id(session_id);
        let session = self.sessions.get(&sid).ok_or(ERROR_NOT_FOUND)?.clone();
        let ext = self
            .session_ext
            .entry(sid)
            .or_insert_with(|| WtsSessionExtended::default_for_session(&session));
        ext.initial_program = initial_program.to_string();
        ext.application_name = application_name.to_string();
        ext.working_directory = working_directory.to_string();
        ext.client_directory = client_directory.to_string();
        Ok(())
    }

    /// `WTSRegisterSessionNotification`: subscribes `hwnd` to session change notifications.
    pub fn wts_register_session_notification(&mut self, hwnd: u64, flags: u32) -> Result<(), u32> {
        if hwnd == 0 || (flags != NOTIFY_FOR_THIS_SESSION && flags != NOTIFY_FOR_ALL_SESSIONS) {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.notification_registrations
            .insert(hwnd, (flags, self.active_console_session));
        Ok(())
    }

    /// `WTSUnRegisterSessionNotification`: unsubscribes `hwnd`.
    pub fn wts_unregister_session_notification(&mut self, hwnd: u64) -> Result<(), u32> {
        if self.notification_registrations.remove(&hwnd).is_some() {
            Ok(())
        } else {
            Err(ERROR_INVALID_HANDLE)
        }
    }

    fn broadcast_session_event(&mut self, session_id: u32, event_code: u32) {
        let targets: Vec<u64> = self
            .notification_registrations
            .iter()
            .filter_map(|(&hwnd, &(flags, reg_sid))| {
                if flags == NOTIFY_FOR_ALL_SESSIONS || reg_sid == session_id {
                    Some(hwnd)
                } else {
                    None
                }
            })
            .collect();
        for hwnd in targets {
            self.pending_notifications.push(WtsNotification {
                hwnd,
                event_code,
                session_id,
            });
        }
    }

    /// `WTSDisconnectSession`: transitions the session to `Disconnected`.
    pub fn wts_disconnect_session(&mut self, session_id: u32, _wait: bool) -> Result<(), u32> {
        let sid = self.resolve_session_id(session_id);
        let session = self.sessions.get_mut(&sid).ok_or(ERROR_NOT_FOUND)?;
        let event = if session.client_protocol_type == 0 {
            WTS_CONSOLE_DISCONNECT
        } else {
            WTS_REMOTE_DISCONNECT
        };
        session.state = WtsConnectStateClass::Disconnected;
        self.broadcast_session_event(sid, event);
        Ok(())
    }

    /// `WTSLogoffSession`: terminates processes in the session and removes it (except Session 0).
    pub fn wts_logoff_session(&mut self, session_id: u32, _wait: bool) -> Result<(), u32> {
        let sid = self.resolve_session_id(session_id);
        if sid == 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        if !self.sessions.contains_key(&sid) {
            return Err(ERROR_NOT_FOUND);
        }
        self.broadcast_session_event(sid, WTS_SESSION_LOGOFF);
        self.processes.retain(|p| p.session_id != sid);
        self.sessions.remove(&sid);
        self.session_ext.remove(&sid);
        Ok(())
    }

    /// Transitions a session to `Active`, updating connect timestamps and broadcasting connect events.
    pub fn wts_connect_session(&mut self, session_id: u32, is_remote: bool) -> Result<(), u32> {
        let sid = self.resolve_session_id(session_id);
        let session = self.sessions.get_mut(&sid).ok_or(ERROR_NOT_FOUND)?;
        session.state = WtsConnectStateClass::Active;
        session.client_protocol_type = if is_remote { 2 } else { 0 };
        if !is_remote {
            session.win_station_name = "Console".into();
            self.active_console_session = sid;
        }
        self.timestamp_tick = self.timestamp_tick.saturating_add(1_000_000);
        if let Some(ext) = self.session_ext.get_mut(&sid) {
            ext.connect_time = self.timestamp_tick;
            ext.last_input_time = self.timestamp_tick;
            ext.client_directory = if is_remote {
                r"C:\Windows\system32\mstscax.dll".into()
            } else {
                r"C:\Windows\system32".into()
            };
        }
        let event = if is_remote {
            WTS_REMOTE_CONNECT
        } else {
            WTS_CONSOLE_CONNECT
        };
        self.broadcast_session_event(sid, event);
        Ok(())
    }

    /// Locks a user session and broadcasts `WTS_SESSION_LOCK`.
    pub fn wts_lock_session(&mut self, session_id: u32) -> Result<(), u32> {
        let sid = self.resolve_session_id(session_id);
        if !self.sessions.contains_key(&sid) {
            return Err(ERROR_NOT_FOUND);
        }
        if let Some(ext) = self.session_ext.get_mut(&sid) {
            ext.session_locked = true;
        }
        self.broadcast_session_event(sid, WTS_SESSION_LOCK);
        Ok(())
    }

    /// Unlocks a user session and broadcasts `WTS_SESSION_UNLOCK`.
    pub fn wts_unlock_session(&mut self, session_id: u32) -> Result<(), u32> {
        let sid = self.resolve_session_id(session_id);
        if !self.sessions.contains_key(&sid) {
            return Err(ERROR_NOT_FOUND);
        }
        self.timestamp_tick = self.timestamp_tick.saturating_add(1_000_000);
        if let Some(ext) = self.session_ext.get_mut(&sid) {
            ext.session_locked = false;
            ext.last_input_time = self.timestamp_tick;
        }
        self.broadcast_session_event(sid, WTS_SESSION_UNLOCK);
        Ok(())
    }

    /// Logs a user onto `session_id` (creating or updating the session) and broadcasts `WTS_SESSION_LOGON`.
    pub fn wts_logon_session(
        &mut self,
        session_id: u32,
        user_name: &str,
        domain_name: &str,
        user_token: Option<UserToken>,
        profile_dir: &str,
    ) -> Result<(), u32> {
        if session_id == 0 || user_name.trim().is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.timestamp_tick = self.timestamp_tick.saturating_add(1_000_000);
        let now = self.timestamp_tick;
        self.sessions
            .entry(session_id)
            .and_modify(|s| {
                s.state = WtsConnectStateClass::Active;
                s.user_name = user_name.to_string();
                s.domain_name = domain_name.to_string();
            })
            .or_insert_with(|| WtsSessionInfoW {
                session_id,
                win_station_name: "Console".into(),
                state: WtsConnectStateClass::Active,
                user_name: user_name.to_string(),
                domain_name: domain_name.to_string(),
                client_name: "VIBEOS".into(),
                client_protocol_type: 0,
                client_build_number: 19045,
                display_width: 1280,
                display_height: 720,
                color_depth: 32,
            });
        self.session_ext.insert(
            session_id,
            WtsSessionExtended {
                initial_program: r"C:\Windows\explorer.exe".into(),
                application_name: "explorer.exe".into(),
                working_directory: profile_dir.to_string(),
                client_directory: r"C:\Windows\system32".into(),
                user_token,
                session_locked: false,
                logon_time: now,
                connect_time: now,
                last_input_time: now,
            },
        );
        self.active_console_session = session_id;
        self.broadcast_session_event(session_id, WTS_SESSION_LOGON);
        Ok(())
    }

    /// `WTSTerminateProcess`: terminates a tracked process by PID (excluding PID 4 System).
    pub fn wts_terminate_process(&mut self, process_id: u32) -> Result<(), u32> {
        if process_id == 0 || process_id == 4 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let before = self.processes.len();
        self.processes.retain(|p| p.process_id != process_id);
        if self.processes.len() < before {
            Ok(())
        } else {
            Err(ERROR_NOT_FOUND)
        }
    }

    pub fn drain_notifications(&mut self) -> Vec<WtsNotification> {
        std::mem::take(&mut self.pending_notifications)
    }

    pub fn add_process(&mut self, process: WtsProcessInfoW) {
        self.processes.push(process);
    }

    pub fn add_session(&mut self, session: WtsSessionInfoW) {
        let sid = session.session_id;
        let ext = WtsSessionExtended::default_for_session(&session);
        self.sessions.insert(sid, session);
        self.session_ext.entry(sid).or_insert(ext);
    }
}

// ---------------------------------------------------------------------------
// 4. PowrProfHost (powrprof.dll)
// ---------------------------------------------------------------------------

/// Balanced (`381b4222-f694-41f0-9685-ff5bb260df2e`).
pub const GUID_TYPICAL_POWER_SAVINGS: Guid = Guid::new(
    0x381b_4222,
    0xf694,
    0x41f0,
    [0x96, 0x85, 0xff, 0x5b, 0xb2, 0x60, 0xdf, 0x2e],
);

/// High Performance (`8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c`).
pub const GUID_MIN_POWER_SAVINGS: Guid = Guid::new(
    0x8c5e_7fda,
    0xe8bf,
    0x4a96,
    [0x9a, 0x85, 0xa6, 0xe2, 0x3a, 0x8c, 0x63, 0x5c],
);

/// Power Saver (`a1841308-3541-4fab-bc81-f71556f20b4a`).
pub const GUID_MAX_POWER_SAVINGS: Guid = Guid::new(
    0xa184_1308,
    0x3541,
    0x4fab,
    [0xbc, 0x81, 0xf7, 0x15, 0x56, 0xf2, 0x0b, 0x4a],
);

pub const GUID_VIDEO_SUBGROUP: Guid = Guid::new(
    0x7516_b95f,
    0xf776,
    0x4464,
    [0x8c, 0x53, 0x06, 0x16, 0x7f, 0x40, 0xcc, 0x99],
);
pub const GUID_VIDEO_POWERDOWN_TIMEOUT: Guid = Guid::new(
    0x3c0b_c021,
    0xc8a8,
    0x4e07,
    [0xa9, 0x73, 0x6b, 0x14, 0xcb, 0xcb, 0x2b, 0x7e],
);

pub const GUID_SLEEP_SUBGROUP: Guid = Guid::new(
    0x238c_9fa8,
    0x0aad,
    0x41ed,
    [0x83, 0xf4, 0x97, 0xbe, 0x24, 0x2c, 0x8f, 0x20],
);
pub const GUID_STANDBY_TIMEOUT: Guid = Guid::new(
    0x29f6_c1db,
    0x86da,
    0x48c5,
    [0x9f, 0xdb, 0xf2, 0xb6, 0x7b, 0x1f, 0x44, 0xda],
);
pub const GUID_HIBERNATE_TIMEOUT: Guid = Guid::new(
    0x9d78_15a6,
    0x7ee4,
    0x497e,
    [0x88, 0x88, 0x51, 0x5a, 0x05, 0xf0, 0x23, 0x64],
);

pub const GUID_DISK_SUBGROUP: Guid = Guid::new(
    0x0012_ee47,
    0x9041,
    0x4b5d,
    [0x9b, 0x77, 0x53, 0x5f, 0xba, 0x8b, 0x14, 0x42],
);
pub const GUID_DISK_POWERDOWN_TIMEOUT: Guid = Guid::new(
    0x6738_e2c4,
    0xe8a5,
    0x4a42,
    [0xb1, 0x6a, 0xe0, 0x40, 0xe7, 0x69, 0x75, 0x6e],
);

pub const GUID_PROCESSOR_SETTINGS_SUBGROUP: Guid = Guid::new(
    0x5453_3251,
    0x82be,
    0x4824,
    [0x96, 0xc1, 0x47, 0xb6, 0x0b, 0x74, 0x0d, 0x00],
);
pub const GUID_PROCTHROTTLEMIN: Guid = Guid::new(
    0x893d_ee8e,
    0x2bef,
    0x41e0,
    [0x89, 0xc6, 0xb5, 0x5d, 0x09, 0x29, 0x96, 0x4c],
);
pub const GUID_PROCTHROTTLEMAX: Guid = Guid::new(
    0xbc50_38f7,
    0x23e0,
    0x4960,
    [0x96, 0xda, 0x33, 0xab, 0xaf, 0x59, 0x35, 0xec],
);
pub const GUID_SYSTEM_COOLING_POLICY: Guid = Guid::new(
    0x94d3_a615,
    0xa899,
    0x4ac5,
    [0xae, 0x2b, 0xe4, 0xd8, 0xf6, 0x34, 0x36, 0x7f],
);

pub const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
pub const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;
pub const ES_USER_PRESENT: u32 = 0x0000_0004;
pub const ES_AWAYMODE_REQUIRED: u32 = 0x0000_0040;
pub const ES_CONTINUOUS: u32 = 0x8000_0000;

pub const PO_TZ_ACTIVE: u8 = 0;
pub const PO_TZ_PASSIVE: u8 = 1;
pub const PO_TZ_INVALID_MODE: u8 = 2;

pub const PBT_APMSUSPEND: u32 = 0x0004;
pub const PBT_APMRESUMESUSPEND: u32 = 0x0007;
pub const PBT_APMPOWERSTATUSCHANGE: u32 = 0x000A;
pub const PBT_POWERSETTINGCHANGE: u32 = 0x8013;

/// Queued `WM_POWERBROADCAST` notification delivered to registered listeners.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PowerNotification {
    pub hwnd: u64,
    pub event_code: u32,
}

/// `POWER_INFORMATION_LEVEL` for `CallNtPowerInformation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum PowerInformationLevel {
    SystemPowerCapabilities = 4,
    SystemBatteryState = 5,
    ProcessorInformation = 11,
    SystemPowerInformation = 12,
    LastWakeTime = 14,
    LastSleepTime = 15,
    SystemExecutionState = 16,
}

/// `SYSTEM_POWER_CAPABILITIES`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemPowerCapabilities {
    pub power_button_present: bool,
    pub sleep_button_present: bool,
    pub lid_present: bool,
    pub system_s1: bool,
    pub system_s2: bool,
    pub system_s3: bool,
    pub system_s4: bool,
    pub system_s5: bool,
    pub hiber_file_present: bool,
    pub full_wake: bool,
    pub rtc_wake: u32,
    pub processor_throttle: bool,
    pub processor_min_throttle: u8,
    pub processor_max_throttle: u8,
    pub ac_on_line: bool,
}

/// `SYSTEM_BATTERY_STATE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemBatteryState {
    pub ac_on_line: bool,
    pub battery_present: bool,
    pub charging: bool,
    pub discharging: bool,
    pub max_capacity: u32,
    pub remaining_capacity: u32,
    pub rate: i32,
    pub estimated_time: u32,
}

/// `PROCESSOR_POWER_INFORMATION`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessorPowerInformation {
    pub number: u32,
    pub max_mhz: u32,
    pub current_mhz: u32,
    pub mhz_limit: u32,
    pub max_idle_state: u32,
    pub current_idle_state: u32,
}

/// `SYSTEM_POWER_INFORMATION`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemPowerInformation {
    pub max_idleness_allowed: u32,
    pub idleness: u32,
    pub time_remaining: u32,
    pub cooling_mode: u8,
}

/// Output payload of `CallNtPowerInformation`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NtPowerInfoOutput {
    Capabilities(SystemPowerCapabilities),
    BatteryState(SystemBatteryState),
    ProcessorInfo(Vec<ProcessorPowerInformation>),
    SystemPowerInfo(SystemPowerInformation),
    Timestamp(u64),
    ExecutionState(u32),
}

/// Recorded suspend/hibernate transition from `SetSuspendState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SuspendRecord {
    pub hibernate: bool,
    pub force_critical: bool,
    pub disable_wake_event: bool,
    /// Target ACPI sleep state (`3` for S3 Sleep, `4` for S4 Hibernate).
    pub acpi_state: u32,
}

#[derive(Debug, Clone)]
struct PowerScheme {
    name: String,
    description: String,
    ac_values: BTreeMap<(Guid, Guid), u32>,
    dc_values: BTreeMap<(Guid, Guid), u32>,
}

/// `powrprof.dll` power scheme, NT power info, and suspend state host.
#[derive(Debug, Clone)]
pub struct PowrProfHost {
    active_scheme: Guid,
    schemes: BTreeMap<Guid, PowerScheme>,
    capabilities: SystemPowerCapabilities,
    battery_state: SystemBatteryState,
    processors: Vec<ProcessorPowerInformation>,
    max_idleness_allowed: u32,
    idleness: u32,
    last_sleep_time: u64,
    last_wake_time: u64,
    execution_state: u32,
    suspend_history: Vec<SuspendRecord>,
    known_schemes: BTreeSet<Guid>,
    power_notifications: BTreeMap<u64, u64>,
    next_notify_handle: u64,
    pending_power_notifications: Vec<PowerNotification>,
}

impl Default for PowrProfHost {
    fn default() -> Self {
        Self::new()
    }
}

impl PowrProfHost {
    fn default_schemes() -> BTreeMap<Guid, PowerScheme> {
        let mut schemes = BTreeMap::new();

        // Balanced
        let mut balanced_ac = BTreeMap::new();
        balanced_ac.insert((GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT), 600);
        balanced_ac.insert((GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT), 1800);
        balanced_ac.insert((GUID_SLEEP_SUBGROUP, GUID_HIBERNATE_TIMEOUT), 0);
        balanced_ac.insert((GUID_DISK_SUBGROUP, GUID_DISK_POWERDOWN_TIMEOUT), 1200);
        balanced_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMIN), 5);
        balanced_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX), 100);
        balanced_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_SYSTEM_COOLING_POLICY), 1);

        let mut balanced_dc = BTreeMap::new();
        balanced_dc.insert((GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT), 300);
        balanced_dc.insert((GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT), 900);
        balanced_dc.insert((GUID_SLEEP_SUBGROUP, GUID_HIBERNATE_TIMEOUT), 1800);
        balanced_dc.insert((GUID_DISK_SUBGROUP, GUID_DISK_POWERDOWN_TIMEOUT), 600);
        balanced_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMIN), 5);
        balanced_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX), 100);
        balanced_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_SYSTEM_COOLING_POLICY), 0);

        schemes.insert(
            GUID_TYPICAL_POWER_SAVINGS,
            PowerScheme {
                name: "Balanced".into(),
                description: "Automatically balances performance with energy consumption on capable hardware.".into(),
                ac_values: balanced_ac,
                dc_values: balanced_dc,
            },
        );

        // High Performance
        let mut high_perf_ac = BTreeMap::new();
        high_perf_ac.insert((GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT), 900);
        high_perf_ac.insert((GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT), 0);
        high_perf_ac.insert((GUID_SLEEP_SUBGROUP, GUID_HIBERNATE_TIMEOUT), 0);
        high_perf_ac.insert((GUID_DISK_SUBGROUP, GUID_DISK_POWERDOWN_TIMEOUT), 1200);
        high_perf_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMIN), 100);
        high_perf_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX), 100);
        high_perf_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_SYSTEM_COOLING_POLICY), 1);

        let mut high_perf_dc = BTreeMap::new();
        high_perf_dc.insert((GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT), 600);
        high_perf_dc.insert((GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT), 900);
        high_perf_dc.insert((GUID_SLEEP_SUBGROUP, GUID_HIBERNATE_TIMEOUT), 0);
        high_perf_dc.insert((GUID_DISK_SUBGROUP, GUID_DISK_POWERDOWN_TIMEOUT), 600);
        high_perf_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMIN), 100);
        high_perf_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX), 100);
        high_perf_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_SYSTEM_COOLING_POLICY), 1);

        schemes.insert(
            GUID_MIN_POWER_SAVINGS,
            PowerScheme {
                name: "High performance".into(),
                description: "Favors performance, but may use more energy.".into(),
                ac_values: high_perf_ac,
                dc_values: high_perf_dc,
            },
        );

        // Power Saver
        let mut power_saver_ac = BTreeMap::new();
        power_saver_ac.insert((GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT), 300);
        power_saver_ac.insert((GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT), 900);
        power_saver_ac.insert((GUID_SLEEP_SUBGROUP, GUID_HIBERNATE_TIMEOUT), 1800);
        power_saver_ac.insert((GUID_DISK_SUBGROUP, GUID_DISK_POWERDOWN_TIMEOUT), 600);
        power_saver_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMIN), 5);
        power_saver_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX), 70);
        power_saver_ac.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_SYSTEM_COOLING_POLICY), 0);

        let mut power_saver_dc = BTreeMap::new();
        power_saver_dc.insert((GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT), 120);
        power_saver_dc.insert((GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT), 300);
        power_saver_dc.insert((GUID_SLEEP_SUBGROUP, GUID_HIBERNATE_TIMEOUT), 900);
        power_saver_dc.insert((GUID_DISK_SUBGROUP, GUID_DISK_POWERDOWN_TIMEOUT), 300);
        power_saver_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMIN), 5);
        power_saver_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX), 50);
        power_saver_dc.insert((GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_SYSTEM_COOLING_POLICY), 0);

        schemes.insert(
            GUID_MAX_POWER_SAVINGS,
            PowerScheme {
                name: "Power saver".into(),
                description: "Saves energy by reducing your computer's performance where possible.".into(),
                ac_values: power_saver_ac,
                dc_values: power_saver_dc,
            },
        );

        schemes
    }

    pub fn new() -> Self {
        let schemes = Self::default_schemes();
        let known_schemes = schemes.keys().copied().collect();
        let processors = (0..4)
            .map(|i| ProcessorPowerInformation {
                number: i,
                max_mhz: 3600,
                current_mhz: 3600,
                mhz_limit: 3600,
                max_idle_state: 2,
                current_idle_state: 0,
            })
            .collect();

        let mut host = Self {
            active_scheme: GUID_TYPICAL_POWER_SAVINGS,
            schemes,
            capabilities: SystemPowerCapabilities {
                power_button_present: true,
                sleep_button_present: true,
                lid_present: false,
                system_s1: false,
                system_s2: false,
                system_s3: true,
                system_s4: true,
                system_s5: true,
                hiber_file_present: true,
                full_wake: true,
                rtc_wake: 4,
                processor_throttle: true,
                processor_min_throttle: 5,
                processor_max_throttle: 100,
                ac_on_line: true,
            },
            battery_state: SystemBatteryState {
                ac_on_line: true,
                battery_present: false,
                charging: false,
                discharging: false,
                max_capacity: 0,
                remaining_capacity: 0,
                rate: 0,
                estimated_time: 0,
            },
            processors,
            max_idleness_allowed: 50,
            idleness: 10,
            last_sleep_time: 0,
            last_wake_time: 0,
            execution_state: 0,
            suspend_history: Vec::new(),
            known_schemes,
            power_notifications: BTreeMap::new(),
            next_notify_handle: 0x7000_0001,
            pending_power_notifications: Vec::new(),
        };
        host.apply_active_scheme_to_hardware();
        host
    }

    fn apply_active_scheme_to_hardware(&mut self) {
        let Some(scheme) = self.schemes.get(&self.active_scheme) else {
            return;
        };
        let values = if self.battery_state.ac_on_line {
            &scheme.ac_values
        } else {
            &scheme.dc_values
        };
        let min_pct = values
            .get(&(GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMIN))
            .copied()
            .unwrap_or(5)
            .min(100);
        let max_pct = values
            .get(&(GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX))
            .copied()
            .unwrap_or(100)
            .clamp(min_pct, 100);

        self.capabilities.processor_min_throttle = min_pct as u8;
        self.capabilities.processor_max_throttle = max_pct as u8;
        self.capabilities.ac_on_line = self.battery_state.ac_on_line;

        for cpu in &mut self.processors {
            cpu.mhz_limit = (cpu.max_mhz * max_pct) / 100;
            let min_mhz = (cpu.max_mhz * min_pct) / 100;
            cpu.current_mhz = cpu.mhz_limit.max(min_mhz);
        }
    }

    fn broadcast_power_event(&mut self, event_code: u32) {
        let targets: Vec<u64> = self.power_notifications.values().copied().collect();
        for hwnd in targets {
            self.pending_power_notifications
                .push(PowerNotification { hwnd, event_code });
        }
    }

    /// `PowerGetActiveScheme`: returns the GUID of the active power scheme.
    pub fn power_get_active_scheme(&self) -> Guid {
        self.active_scheme
    }

    /// `PowerSetActiveScheme`: switches the active power scheme (Balanced / High Performance / Power Saver / custom).
    pub fn power_set_active_scheme(&mut self, scheme_guid: Guid) -> Result<(), u32> {
        if !self.schemes.contains_key(&scheme_guid) {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        self.active_scheme = scheme_guid;
        self.apply_active_scheme_to_hardware();
        self.broadcast_power_event(PBT_POWERSETTINGCHANGE);
        Ok(())
    }

    pub fn active_scheme_name(&self) -> &str {
        self.schemes
            .get(&self.active_scheme)
            .map(|s| s.name.as_str())
            .unwrap_or("Unknown")
    }

    /// `PowerEnumerate`: returns all registered power scheme GUIDs.
    pub fn power_enumerate_schemes(&self) -> Vec<Guid> {
        self.schemes.keys().copied().collect()
    }

    /// `PowerReadFriendlyName`: reads the display name of a power scheme.
    pub fn power_read_friendly_name(&self, scheme_guid: Guid) -> Result<String, u32> {
        self.schemes
            .get(&scheme_guid)
            .map(|s| s.name.clone())
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// `PowerWriteFriendlyName`: renames an existing power scheme.
    pub fn power_write_friendly_name(
        &mut self,
        scheme_guid: Guid,
        name: &str,
    ) -> Result<(), u32> {
        if name.trim().is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let scheme = self
            .schemes
            .get_mut(&scheme_guid)
            .ok_or(ERROR_FILE_NOT_FOUND)?;
        scheme.name = name.to_string();
        Ok(())
    }

    /// `PowerReadDescription`: reads the description string of a power scheme.
    pub fn power_read_description(&self, scheme_guid: Guid) -> Result<String, u32> {
        self.schemes
            .get(&scheme_guid)
            .map(|s| s.description.clone())
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// `PowerDuplicateScheme`: clones an existing power scheme under `destination_guid`.
    pub fn power_duplicate_scheme(
        &mut self,
        source_guid: Guid,
        destination_guid: Guid,
        friendly_name: Option<&str>,
    ) -> Result<Guid, u32> {
        if self.schemes.contains_key(&destination_guid) {
            return Err(ERROR_ALREADY_EXISTS);
        }
        let mut cloned = self
            .schemes
            .get(&source_guid)
            .cloned()
            .ok_or(ERROR_FILE_NOT_FOUND)?;
        if let Some(name) = friendly_name
            && !name.trim().is_empty()
        {
            cloned.name = name.to_string();
        }
        self.schemes.insert(destination_guid, cloned);
        self.known_schemes.insert(destination_guid);
        Ok(destination_guid)
    }

    /// `PowerDeleteScheme`: deletes a non-active power scheme.
    pub fn power_delete_scheme(&mut self, scheme_guid: Guid) -> Result<(), u32> {
        if scheme_guid == self.active_scheme {
            return Err(ERROR_INVALID_PARAMETER);
        }
        if self.schemes.remove(&scheme_guid).is_none() {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        self.known_schemes.remove(&scheme_guid);
        Ok(())
    }

    /// `PowerRestoreDefaultSchemes`: resets built-in schemes to Windows defaults and selects Balanced.
    pub fn power_restore_default_schemes(&mut self) {
        self.schemes = Self::default_schemes();
        self.known_schemes = self.schemes.keys().copied().collect();
        self.active_scheme = GUID_TYPICAL_POWER_SAVINGS;
        self.apply_active_scheme_to_hardware();
        self.broadcast_power_event(PBT_POWERSETTINGCHANGE);
    }

    /// `PowerReadACValueIndex`: reads an AC power setting value index for a scheme (or the active scheme if `None`).
    pub fn power_read_ac_value_index(
        &self,
        scheme_guid: Option<Guid>,
        subgroup_guid: Guid,
        setting_guid: Guid,
    ) -> Result<u32, u32> {
        let target = scheme_guid.unwrap_or(self.active_scheme);
        let scheme = self.schemes.get(&target).ok_or(ERROR_FILE_NOT_FOUND)?;
        scheme
            .ac_values
            .get(&(subgroup_guid, setting_guid))
            .copied()
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// `PowerWriteACValueIndex`: updates an AC power setting value index.
    pub fn power_write_ac_value_index(
        &mut self,
        scheme_guid: Option<Guid>,
        subgroup_guid: Guid,
        setting_guid: Guid,
        value: u32,
    ) -> Result<(), u32> {
        let target = scheme_guid.unwrap_or(self.active_scheme);
        let scheme = self.schemes.get_mut(&target).ok_or(ERROR_FILE_NOT_FOUND)?;
        scheme
            .ac_values
            .insert((subgroup_guid, setting_guid), value);
        if target == self.active_scheme && self.battery_state.ac_on_line {
            self.apply_active_scheme_to_hardware();
            self.broadcast_power_event(PBT_POWERSETTINGCHANGE);
        }
        Ok(())
    }

    /// `PowerReadDCValueIndex`: reads a DC (battery) power setting value index for a scheme (or the active scheme if `None`).
    pub fn power_read_dc_value_index(
        &self,
        scheme_guid: Option<Guid>,
        subgroup_guid: Guid,
        setting_guid: Guid,
    ) -> Result<u32, u32> {
        let target = scheme_guid.unwrap_or(self.active_scheme);
        let scheme = self.schemes.get(&target).ok_or(ERROR_FILE_NOT_FOUND)?;
        scheme
            .dc_values
            .get(&(subgroup_guid, setting_guid))
            .copied()
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// `PowerWriteDCValueIndex`: updates a DC (battery) power setting value index.
    pub fn power_write_dc_value_index(
        &mut self,
        scheme_guid: Option<Guid>,
        subgroup_guid: Guid,
        setting_guid: Guid,
        value: u32,
    ) -> Result<(), u32> {
        let target = scheme_guid.unwrap_or(self.active_scheme);
        let scheme = self.schemes.get_mut(&target).ok_or(ERROR_FILE_NOT_FOUND)?;
        scheme
            .dc_values
            .insert((subgroup_guid, setting_guid), value);
        if target == self.active_scheme && !self.battery_state.ac_on_line {
            self.apply_active_scheme_to_hardware();
            self.broadcast_power_event(PBT_POWERSETTINGCHANGE);
        }
        Ok(())
    }

    /// `SetThreadExecutionState`: updates system/display idle prevention flags and returns the previous state.
    pub fn set_thread_execution_state(&mut self, flags: u32) -> u32 {
        let prev = self.execution_state;
        if (flags & ES_CONTINUOUS) != 0 {
            self.execution_state = flags;
        }
        if (flags & (ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED | ES_USER_PRESENT)) != 0 {
            self.idleness = 0;
        }
        prev
    }

    /// Switches AC vs DC power source, synchronizes capabilities and processor limits, and emits `PBT_APMPOWERSTATUSCHANGE`.
    pub fn set_ac_power_source(&mut self, ac_on_line: bool) {
        self.battery_state.ac_on_line = ac_on_line;
        if self.battery_state.battery_present {
            self.battery_state.charging =
                ac_on_line && self.battery_state.remaining_capacity < self.battery_state.max_capacity;
            self.battery_state.discharging = !ac_on_line;
        } else {
            self.battery_state.charging = false;
            self.battery_state.discharging = false;
        }
        self.apply_active_scheme_to_hardware();
        self.broadcast_power_event(PBT_APMPOWERSTATUSCHANGE);
    }

    /// Sets full battery state and re-applies active scheme AC/DC hardware limits.
    pub fn set_battery_state(&mut self, state: SystemBatteryState) {
        self.battery_state = state;
        self.apply_active_scheme_to_hardware();
        self.broadcast_power_event(PBT_APMPOWERSTATUSCHANGE);
    }

    /// Updates tracked system idleness metrics returned by `SystemPowerInformation`.
    pub fn set_system_idleness(&mut self, idleness: u32, max_idleness_allowed: u32) {
        self.idleness = idleness.min(100);
        self.max_idleness_allowed = max_idleness_allowed.min(100);
    }

    /// Registers a window handle for `WM_POWERBROADCAST` notifications.
    pub fn power_register_suspend_resume_notification(&mut self, hwnd: u64) -> Result<u64, u32> {
        if hwnd == 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let handle = self.next_notify_handle;
        self.next_notify_handle += 1;
        self.power_notifications.insert(handle, hwnd);
        Ok(handle)
    }

    /// Unregisters a previously registered power notification handle.
    pub fn power_unregister_suspend_resume_notification(
        &mut self,
        handle: u64,
    ) -> Result<(), u32> {
        if self.power_notifications.remove(&handle).is_some() {
            Ok(())
        } else {
            Err(ERROR_INVALID_HANDLE)
        }
    }

    pub fn drain_power_notifications(&mut self) -> Vec<PowerNotification> {
        std::mem::take(&mut self.pending_power_notifications)
    }

    /// `CallNtPowerInformation`: queries NT kernel power information levels.
    pub fn call_nt_power_information(
        &self,
        level: PowerInformationLevel,
    ) -> Result<NtPowerInfoOutput, u32> {
        Ok(match level {
            PowerInformationLevel::SystemPowerCapabilities => {
                NtPowerInfoOutput::Capabilities(self.capabilities)
            }
            PowerInformationLevel::SystemBatteryState => {
                NtPowerInfoOutput::BatteryState(self.battery_state)
            }
            PowerInformationLevel::ProcessorInformation => {
                NtPowerInfoOutput::ProcessorInfo(self.processors.clone())
            }
            PowerInformationLevel::SystemPowerInformation => {
                let standby = if self.battery_state.ac_on_line {
                    self.power_read_ac_value_index(None, GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT)
                } else {
                    self.power_read_dc_value_index(None, GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT)
                }
                .unwrap_or(0);
                let cooling_policy = if self.battery_state.ac_on_line {
                    self.power_read_ac_value_index(
                        None,
                        GUID_PROCESSOR_SETTINGS_SUBGROUP,
                        GUID_SYSTEM_COOLING_POLICY,
                    )
                } else {
                    self.power_read_dc_value_index(
                        None,
                        GUID_PROCESSOR_SETTINGS_SUBGROUP,
                        GUID_SYSTEM_COOLING_POLICY,
                    )
                }
                .unwrap_or(1);
                let cooling_mode = if cooling_policy == 0 {
                    PO_TZ_PASSIVE
                } else {
                    PO_TZ_ACTIVE
                };
                let time_remaining = if (self.execution_state & ES_SYSTEM_REQUIRED) != 0 {
                    u32::MAX
                } else {
                    standby
                };
                NtPowerInfoOutput::SystemPowerInfo(SystemPowerInformation {
                    max_idleness_allowed: self.max_idleness_allowed,
                    idleness: self.idleness,
                    time_remaining,
                    cooling_mode,
                })
            }
            PowerInformationLevel::LastSleepTime => {
                NtPowerInfoOutput::Timestamp(self.last_sleep_time)
            }
            PowerInformationLevel::LastWakeTime => {
                NtPowerInfoOutput::Timestamp(self.last_wake_time)
            }
            PowerInformationLevel::SystemExecutionState => {
                NtPowerInfoOutput::ExecutionState(self.execution_state)
            }
        })
    }

    /// `GetPwrCapabilities`: retrieves `SYSTEM_POWER_CAPABILITIES`.
    pub fn get_pwr_capabilities(&self) -> SystemPowerCapabilities {
        self.capabilities
    }

    /// `SetSuspendState`: requests S3 sleep or S4 hibernate transition.
    pub fn set_suspend_state(
        &mut self,
        hibernate: bool,
        force_critical: bool,
        disable_wake_event: bool,
    ) -> Result<SuspendRecord, u32> {
        if hibernate && (!self.capabilities.system_s4 || !self.capabilities.hiber_file_present) {
            return Err(ERROR_NOT_SUPPORTED);
        }
        if !hibernate && !self.capabilities.system_s3 {
            return Err(ERROR_NOT_SUPPORTED);
        }
        let acpi_state = if hibernate { 4 } else { 3 };
        let rec = SuspendRecord {
            hibernate,
            force_critical,
            disable_wake_event,
            acpi_state,
        };
        self.broadcast_power_event(PBT_APMSUSPEND);
        self.last_sleep_time = self.last_sleep_time.wrapping_add(1_000_000);
        self.last_wake_time = self.last_sleep_time.wrapping_add(500_000);
        self.suspend_history.push(rec);
        self.broadcast_power_event(PBT_APMRESUMESUSPEND);
        Ok(rec)
    }

    pub fn suspend_history(&self) -> &[SuspendRecord] {
        &self.suspend_history
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rpc_epmapper_lookup_map_and_resolve_binding() {
        let mut rpc = RpcRt4Host::new();
        let svc_uuid = Guid::parse("367abb81-9844-35f1-ad32-98f038001003").unwrap();
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncalrpc", 64, "svcctl", None),
            RPC_S_OK
        );
        assert_eq!(
            rpc.rpc_server_register_if_ex(
                RpcSyntaxId::new(svc_uuid, 2, 0),
                RPC_IF_AUTOLISTEN,
                64,
                0x4000,
            ),
            RPC_S_OK
        );
        assert_eq!(
            rpc.rpc_ep_register_w(svc_uuid, "ncalrpc", "svcctl"),
            RPC_S_OK
        );

        let ep_bind = rpc
            .rpc_binding_from_string_binding_w("ncalrpc:[epmapper]")
            .unwrap();
        let lookup = rpc.ndr_client_call2(ep_bind, IID_RPC_EPMAPPER, EPT_PROC_LOOKUP, b"ncalrpc");
        assert_eq!(lookup.status, RPC_S_OK);
        let lookup_text = String::from_utf8(lookup.output_stub_data).unwrap();
        assert!(lookup_text.contains("ncalrpc:[epmapper]"));
        assert!(lookup_text.contains("ncalrpc:[svcctl]"));

        let mapped = rpc.ndr_client_call2(
            ep_bind,
            IID_RPC_EPMAPPER,
            EPT_PROC_MAP,
            svc_uuid.to_string_lower().as_bytes(),
        );
        assert_eq!(mapped.status, RPC_S_OK);
        assert_eq!(
            String::from_utf8(mapped.output_stub_data).unwrap(),
            "ncalrpc:[svcctl]"
        );

        // Partial binding resolves via RpcEpResolveBinding and copies cleanly.
        let partial = rpc.rpc_binding_from_string_binding_w("ncalrpc:").unwrap();
        assert_eq!(rpc.rpc_ep_resolve_binding(partial, svc_uuid), RPC_S_OK);
        assert_eq!(rpc.binding_info(partial).unwrap().endpoint, "svcctl");
        let copy = rpc.rpc_binding_copy(partial).unwrap();
        assert_eq!(rpc.binding_info(copy).unwrap().endpoint, "svcctl");

        assert_eq!(rpc.rpc_server_unregister_if(svc_uuid), RPC_S_OK);
        let mapped_after = rpc.ndr_client_call2(
            ep_bind,
            IID_RPC_EPMAPPER,
            EPT_PROC_MAP,
            svc_uuid.to_string_lower().as_bytes(),
        );
        assert_eq!(mapped_after.status, RPC_S_UNKNOWN_IF);
    }

    #[test]
    fn userenv_darcy_reed_profile_paths_and_env_sync() {
        let mut userenv = UserEnvHost::new();

        assert_eq!(
            userenv.get_default_user_profile_directory_w(),
            r"C:\Users\Default"
        );
        assert_eq!(
            userenv.get_all_users_profile_directory_w(),
            r"C:\ProgramData"
        );
        assert_eq!(
            userenv
                .get_user_profile_directory_w(DARCY_REED_USER_TOKEN)
                .unwrap(),
            r"C:\Users\Darcy Reed"
        );
        assert_eq!(
            userenv.user_sid(DARCY_REED_USER_TOKEN),
            Some(DARCY_REED_SID)
        );

        let paths = userenv.darcy_reed_profile_paths();
        assert_eq!(paths.root, r"C:\Users\Darcy Reed");
        assert_eq!(paths.desktop, r"C:\Users\Darcy Reed\Desktop");
        assert_eq!(paths.documents, r"C:\Users\Darcy Reed\Documents");
        assert_eq!(paths.downloads, r"C:\Users\Darcy Reed\Downloads");
        assert_eq!(paths.appdata_roaming, r"C:\Users\Darcy Reed\AppData\Roaming");
        assert_eq!(paths.appdata_local, r"C:\Users\Darcy Reed\AppData\Local");
        assert_eq!(paths.temp, r"C:\Users\Darcy Reed\AppData\Local\Temp");
        assert_eq!(paths.ntuser_dat, r"C:\Users\Darcy Reed\NTUSER.DAT");

        let expanded = userenv
            .expand_environment_strings_for_user_w(
                Some(DARCY_REED_USER_TOKEN),
                r"%USERPROFILE%\Documents;%APPDATA%\vibeOS;%COMPUTERNAME%",
            )
            .unwrap();
        assert_eq!(
            expanded,
            r"C:\Users\Darcy Reed\Documents;C:\Users\Darcy Reed\AppData\Roaming\vibeOS;VIBEOS"
        );

        // Overriding profile_path in LoadUserProfileW synchronizes derived APPDATA/TEMP/HOMEPATH.
        let mut info = ProfileInfoW::new(DARCY_REED_USER_NAME);
        info.flags = PI_NOUI | PI_APPLYPOLICY;
        info.profile_path = Some(r"D:\Profiles\Darcy Reed".into());
        let h_prof = userenv
            .load_user_profile_w(DARCY_REED_USER_TOKEN, &mut info)
            .unwrap();
        assert_eq!(info.default_path.as_deref(), Some(r"C:\Users\Default"));
        assert_eq!(userenv.policy_refresh_counts(), (0, 1));

        let (env_h, _) = userenv
            .create_environment_block(Some(DARCY_REED_USER_TOKEN), None)
            .unwrap();
        let env = userenv.env_block_map(env_h).unwrap();
        assert_eq!(env.get("HOMEDRIVE").unwrap(), "D:");
        assert_eq!(env.get("HOMEPATH").unwrap(), r"\Profiles\Darcy Reed");
        assert_eq!(
            env.get("APPDATA").unwrap(),
            r"D:\Profiles\Darcy Reed\AppData\Roaming"
        );
        assert_eq!(
            env.get("TEMP").unwrap(),
            r"D:\Profiles\Darcy Reed\AppData\Local\Temp"
        );
        userenv.destroy_environment_block(env_h).unwrap();
        userenv
            .unload_user_profile(DARCY_REED_USER_TOKEN, h_prof)
            .unwrap();
    }

    #[test]
    fn userenv_create_delete_profile_and_policy_refresh() {
        let mut userenv = UserEnvHost::new();
        let sid = "S-1-5-21-3623811015-3361044348-30300820-1005";
        let (tok, dir) = userenv.create_profile(sid, "GuestUser", "VIBEOS").unwrap();
        assert_eq!(dir, r"C:\Users\GuestUser");
        assert_eq!(userenv.get_profile_type(tok).unwrap(), PT_LOCAL);
        userenv.set_profile_type(tok, PT_ROAMING).unwrap();
        assert_eq!(userenv.get_profile_type(tok).unwrap(), PT_ROAMING);

        // Duplicate SID or username is rejected.
        assert_eq!(
            userenv.create_profile(sid, "Other", "VIBEOS"),
            Err(ERROR_ALREADY_EXISTS)
        );

        // Loaded profile cannot be deleted until unloaded.
        let mut info = ProfileInfoW::new("GuestUser");
        let h_prof = userenv.load_user_profile_w(tok, &mut info).unwrap();
        assert_eq!(userenv.delete_profile_w(sid), Err(ERROR_INVALID_PARAMETER));
        userenv.unload_user_profile(tok, h_prof).unwrap();
        userenv.delete_profile_w(sid).unwrap();
        assert_eq!(
            userenv.get_user_profile_directory_w(tok),
            Err(ERROR_NO_SUCH_USER)
        );

        assert_eq!(userenv.refresh_policy_ex(true), ERROR_SUCCESS);
        assert_eq!(userenv.refresh_policy_ex(false), ERROR_SUCCESS);
        assert_eq!(userenv.policy_refresh_counts(), (1, 1));
    }

    #[test]
    fn wts_query_session_information_darcy_reed_and_lifecycle() {
        let mut wts = WtsApiHost::for_darcy_reed();

        assert_eq!(wts.wts_get_active_console_session_id(), 1);
        assert_eq!(
            wts.wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::UserName)
                .unwrap(),
            WtsSessionInfoValue::Str("Darcy Reed".into())
        );
        assert_eq!(
            wts.wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::WorkingDirectory)
                .unwrap(),
            WtsSessionInfoValue::Str(r"C:\Users\Darcy Reed".into())
        );
        assert_eq!(
            wts.wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::InitialProgram)
                .unwrap(),
            WtsSessionInfoValue::Str(r"C:\Windows\explorer.exe".into())
        );
        assert_eq!(
            wts.wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::ApplicationName)
                .unwrap(),
            WtsSessionInfoValue::Str("explorer.exe".into())
        );
        assert_eq!(
            wts.wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::ClientDirectory)
                .unwrap(),
            WtsSessionInfoValue::Str(r"C:\Windows\system32".into())
        );
        assert_eq!(
            wts.wts_query_user_token(WTS_CURRENT_SESSION).unwrap(),
            DARCY_REED_USER_TOKEN
        );

        // Lock, unlock, disconnect, reconnect, and extended query verification.
        wts.wts_register_session_notification(0xBEEF, NOTIFY_FOR_ALL_SESSIONS)
            .unwrap();
        wts.wts_lock_session(1).unwrap();
        assert!(wts.wts_query_session_info_ex(1).unwrap().session_locked);
        wts.wts_unlock_session(1).unwrap();
        assert!(!wts.wts_query_session_info_ex(1).unwrap().session_locked);

        wts.wts_disconnect_session(1, true).unwrap();
        wts.wts_connect_session(1, true).unwrap();
        assert_eq!(
            wts.wts_query_session_information_w(1, WtsInfoClass::ClientProtocolType)
                .unwrap(),
            WtsSessionInfoValue::U16(2)
        );
        assert_eq!(
            wts.wts_query_session_information_w(1, WtsInfoClass::ClientDirectory)
                .unwrap(),
            WtsSessionInfoValue::Str(r"C:\Windows\system32\mstscax.dll".into())
        );

        let notes = wts.drain_notifications();
        assert_eq!(
            notes.iter().map(|n| n.event_code).collect::<Vec<_>>(),
            vec![
                WTS_SESSION_LOCK,
                WTS_SESSION_UNLOCK,
                WTS_CONSOLE_DISCONNECT,
                WTS_REMOTE_CONNECT,
            ]
        );

        // WTSTerminateProcess protects PID 4 and terminates user processes.
        assert_eq!(wts.wts_terminate_process(4), Err(ERROR_INVALID_PARAMETER));
        wts.wts_terminate_process(1420).unwrap();
        assert!(wts.wts_enumerate_processes_w().iter().all(|p| p.process_id != 1420));

        // Logon a new session 2 for a second user.
        wts.wts_logon_session(
            2,
            "Darcy Reed",
            "VIBEOS",
            Some(DARCY_REED_USER_TOKEN),
            r"C:\Users\Darcy Reed",
        )
        .unwrap();
        assert_eq!(wts.wts_get_active_console_session_id(), 2);
        let logon_notes = wts.drain_notifications();
        assert_eq!(logon_notes.len(), 1);
        assert_eq!(logon_notes[0].event_code, WTS_SESSION_LOGON);
    }

    #[test]
    fn powrprof_ac_dc_schemes_throttle_cooling_execution_state_and_notifications() {
        let mut power = PowrProfHost::new();

        // Check Balanced AC vs DC defaults and cooling mode.
        assert_eq!(
            power
                .power_read_dc_value_index(None, GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT)
                .unwrap(),
            300
        );
        let NtPowerInfoOutput::SystemPowerInfo(ac_info) = power
            .call_nt_power_information(PowerInformationLevel::SystemPowerInformation)
            .unwrap()
        else {
            panic!("expected SystemPowerInfo");
        };
        assert_eq!(ac_info.cooling_mode, PO_TZ_ACTIVE);
        assert_eq!(ac_info.time_remaining, 1800);

        // Switching to Power Saver throttles CPUs to 70% on AC and 50% on DC.
        let notify_h = power
            .power_register_suspend_resume_notification(0x4321)
            .unwrap();
        power.power_set_active_scheme(GUID_MAX_POWER_SAVINGS).unwrap();
        let NtPowerInfoOutput::SystemPowerInfo(saver_ac) = power
            .call_nt_power_information(PowerInformationLevel::SystemPowerInformation)
            .unwrap()
        else {
            panic!("expected SystemPowerInfo");
        };
        assert_eq!(saver_ac.cooling_mode, PO_TZ_PASSIVE);

        power.set_ac_power_source(false);
        let NtPowerInfoOutput::ProcessorInfo(dc_cpus) = power
            .call_nt_power_information(PowerInformationLevel::ProcessorInformation)
            .unwrap()
        else {
            panic!("expected ProcessorInfo");
        };
        assert_eq!(dc_cpus[0].mhz_limit, 1800);
        assert_eq!(dc_cpus[0].current_mhz, 1800);

        // Switching back to AC + High Performance restores full 3600 MHz.
        power.set_ac_power_source(true);
        power.power_set_active_scheme(GUID_MIN_POWER_SAVINGS).unwrap();
        let NtPowerInfoOutput::ProcessorInfo(hp_cpus) = power
            .call_nt_power_information(PowerInformationLevel::ProcessorInformation)
            .unwrap()
        else {
            panic!("expected ProcessorInfo");
        };
        assert_eq!(hp_cpus[0].mhz_limit, 3600);
        assert_eq!(hp_cpus[0].current_mhz, 3600);

        // SetThreadExecutionState blocks standby timeout reporting.
        let prev = power.set_thread_execution_state(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
        assert_eq!(prev, 0);
        let NtPowerInfoOutput::SystemPowerInfo(held) = power
            .call_nt_power_information(PowerInformationLevel::SystemPowerInformation)
            .unwrap()
        else {
            panic!("expected SystemPowerInfo");
        };
        assert_eq!(held.time_remaining, u32::MAX);
        assert_eq!(held.idleness, 0);

        // Duplicate, rename, write DC setting, activate, and delete custom scheme.
        let custom_guid = Guid::parse("11223344-5566-7788-99aa-bbccddeeff00").unwrap();
        power
            .power_duplicate_scheme(
                GUID_TYPICAL_POWER_SAVINGS,
                custom_guid,
                Some("Darcy Custom"),
            )
            .unwrap();
        assert_eq!(
            power.power_read_friendly_name(custom_guid).unwrap(),
            "Darcy Custom"
        );
        power
            .power_write_friendly_name(custom_guid, "Darcy Workstation")
            .unwrap();
        power
            .power_write_dc_value_index(
                Some(custom_guid),
                GUID_SLEEP_SUBGROUP,
                GUID_STANDBY_TIMEOUT,
                450,
            )
            .unwrap();
        assert_eq!(
            power
                .power_read_dc_value_index(
                    Some(custom_guid),
                    GUID_SLEEP_SUBGROUP,
                    GUID_STANDBY_TIMEOUT,
                )
                .unwrap(),
            450
        );
        assert_eq!(power.power_enumerate_schemes().len(), 4);
        power.power_set_active_scheme(custom_guid).unwrap();
        assert_eq!(
            power.power_delete_scheme(custom_guid),
            Err(ERROR_INVALID_PARAMETER)
        );
        power
            .power_set_active_scheme(GUID_TYPICAL_POWER_SAVINGS)
            .unwrap();
        power.power_delete_scheme(custom_guid).unwrap();
        assert_eq!(power.power_enumerate_schemes().len(), 3);

        // Suspend/resume delivers PBT_APMSUSPEND and PBT_APMRESUMESUSPEND.
        let _ = power.drain_power_notifications();
        power.set_suspend_state(false, false, false).unwrap();
        let events: Vec<u32> = power
            .drain_power_notifications()
            .into_iter()
            .map(|n| n.event_code)
            .collect();
        assert_eq!(events, vec![PBT_APMSUSPEND, PBT_APMRESUMESUSPEND]);
        power
            .power_unregister_suspend_resume_notification(notify_h)
            .unwrap();
    }
}
