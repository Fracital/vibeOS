//! Safe Rust wrapper around the native `holyWisp` C library (`libholywisp-client` and `libholywisp`).
//!
//! On native targets where `holyWisp/build/release/libholywisp-client.a` is present, this crate
//! links the static libraries directly and exposes the Wisp v2.1 codec, virtual LAN (`0xE6`)
//! framing, and the blocking WebSocket / WebTransport client. On targets without the C libraries
//! (such as `wasm32-unknown-unknown` or CI environments without `holyWisp`), every entry point
//! compiles cleanly and reports [`is_available`] as `false`.

pub mod sys;

use std::fmt;

#[cfg(has_holywisp)]
use std::ffi::{CStr, CString, c_char, c_int, c_void};
#[cfg(has_holywisp)]
use std::ptr;

/// Returns `true` when this crate was compiled and linked against the native `holyWisp` libraries.
pub const fn is_available() -> bool {
    cfg!(has_holywisp)
}

/// Errors returned by `holyWisp` codec and client operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HolyWispError {
    /// Native `holyWisp` libraries were not linked into this build.
    Unavailable,
    /// Malformed packet, invalid argument, or out-of-range length (`HW_ERR_INVALID`).
    Invalid,
    /// Non-blocking operation would block (`HW_ERR_AGAIN`).
    Again,
    /// Memory allocation failed (`HW_ERR_NOMEM`).
    NoMem,
    /// Input or queue exceeded a configured limit (`HW_ERR_TOOBIG`).
    TooBig,
    /// Stream or client connection is closed (`HW_ERR_CLOSED`).
    Closed,
    /// Operation timed out (`HW_ERR_TIMEOUT`).
    Timeout,
    /// Peer violated the Wisp or framing protocol (`HW_ERR_PROTOCOL`).
    Protocol,
    /// Underlying OS I/O call failed (`HW_ERR_IO`).
    Io,
    /// Handshake or transport connection failure with a printable ASCII diagnostic message.
    Connect(String),
    /// Operation is not supported by the linked C client surface.
    Unsupported(&'static str),
}

impl fmt::Display for HolyWispError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => write!(f, "holyWisp native library is not available on this target"),
            Self::Invalid => write!(f, "invalid input or malformed Wisp packet"),
            Self::Again => write!(f, "operation would block"),
            Self::NoMem => write!(f, "out of memory"),
            Self::TooBig => write!(f, "limit exceeded"),
            Self::Closed => write!(f, "stream or connection closed"),
            Self::Timeout => write!(f, "operation timed out"),
            Self::Protocol => write!(f, "Wisp protocol error"),
            Self::Io => write!(f, "system I/O error"),
            Self::Connect(msg) => write!(f, "connect failed: {msg}"),
            Self::Unsupported(msg) => write!(f, "unsupported operation: {msg}"),
        }
    }
}

impl std::error::Error for HolyWispError {}

#[cfg(has_holywisp)]
fn map_hw_err(code: c_int) -> HolyWispError {
    match code {
        sys::HW_ERR_INVALID => HolyWispError::Invalid,
        sys::HW_ERR_AGAIN => HolyWispError::Again,
        sys::HW_ERR_NOMEM => HolyWispError::NoMem,
        sys::HW_ERR_TOOBIG => HolyWispError::TooBig,
        sys::HW_ERR_CLOSED => HolyWispError::Closed,
        sys::HW_ERR_TIMEOUT => HolyWispError::Timeout,
        sys::HW_ERR_PROTOCOL => HolyWispError::Protocol,
        sys::HW_ERR_IO => HolyWispError::Io,
        _ => HolyWispError::Protocol,
    }
}

/// Wisp stream type (`enum hw_stream_type`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StreamKind {
    Tcp,
    Udp,
    Term,
    Http,
    Unknown(u8),
}

impl StreamKind {
    pub const fn to_raw(self) -> u8 {
        match self {
            Self::Tcp => sys::HW_STREAM_TCP,
            Self::Udp => sys::HW_STREAM_UDP,
            Self::Term => sys::HW_STREAM_TERM,
            Self::Http => sys::HW_STREAM_HTTP,
            Self::Unknown(v) => v,
        }
    }

    pub const fn from_raw(raw: u8) -> Self {
        match raw {
            sys::HW_STREAM_TCP => Self::Tcp,
            sys::HW_STREAM_UDP => Self::Udp,
            sys::HW_STREAM_TERM => Self::Term,
            sys::HW_STREAM_HTTP => Self::Http,
            other => Self::Unknown(other),
        }
    }
}

/// Wisp stream close reason (`enum hw_close_reason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CloseReason {
    Unknown,
    Voluntary,
    NetworkError,
    Incompatible,
    InvalidInfo,
    Unreachable,
    NoResponse,
    Refused,
    TransferTimeout,
    Blocked,
    Throttled,
    ClientError,
    AuthBadPassword,
    AuthBadSignature,
    AuthRequired,
    Other(u8),
}

impl CloseReason {
    pub const fn to_raw(self) -> u8 {
        match self {
            Self::Unknown => sys::HW_CLOSE_UNKNOWN,
            Self::Voluntary => sys::HW_CLOSE_VOLUNTARY,
            Self::NetworkError => sys::HW_CLOSE_NETWORK_ERROR,
            Self::Incompatible => sys::HW_CLOSE_INCOMPATIBLE,
            Self::InvalidInfo => sys::HW_CLOSE_INVALID_INFO,
            Self::Unreachable => sys::HW_CLOSE_UNREACHABLE,
            Self::NoResponse => sys::HW_CLOSE_NO_RESPONSE,
            Self::Refused => sys::HW_CLOSE_REFUSED,
            Self::TransferTimeout => sys::HW_CLOSE_TRANSFER_TIMEOUT,
            Self::Blocked => sys::HW_CLOSE_BLOCKED,
            Self::Throttled => sys::HW_CLOSE_THROTTLED,
            Self::ClientError => sys::HW_CLOSE_CLIENT_ERROR,
            Self::AuthBadPassword => sys::HW_CLOSE_AUTH_BAD_PASSWORD,
            Self::AuthBadSignature => sys::HW_CLOSE_AUTH_BAD_SIGNATURE,
            Self::AuthRequired => sys::HW_CLOSE_AUTH_REQUIRED,
            Self::Other(v) => v,
        }
    }

    pub const fn from_raw(raw: u8) -> Self {
        match raw {
            sys::HW_CLOSE_UNKNOWN => Self::Unknown,
            sys::HW_CLOSE_VOLUNTARY => Self::Voluntary,
            sys::HW_CLOSE_NETWORK_ERROR => Self::NetworkError,
            sys::HW_CLOSE_INCOMPATIBLE => Self::Incompatible,
            sys::HW_CLOSE_INVALID_INFO => Self::InvalidInfo,
            sys::HW_CLOSE_UNREACHABLE => Self::Unreachable,
            sys::HW_CLOSE_NO_RESPONSE => Self::NoResponse,
            sys::HW_CLOSE_REFUSED => Self::Refused,
            sys::HW_CLOSE_TRANSFER_TIMEOUT => Self::TransferTimeout,
            sys::HW_CLOSE_BLOCKED => Self::Blocked,
            sys::HW_CLOSE_THROTTLED => Self::Throttled,
            sys::HW_CLOSE_CLIENT_ERROR => Self::ClientError,
            sys::HW_CLOSE_AUTH_BAD_PASSWORD => Self::AuthBadPassword,
            sys::HW_CLOSE_AUTH_BAD_SIGNATURE => Self::AuthBadSignature,
            sys::HW_CLOSE_AUTH_REQUIRED => Self::AuthRequired,
            other => Self::Other(other),
        }
    }

    /// Returns the human-readable reason string from `libholywisp` when available.
    pub fn as_str(self) -> &'static str {
        close_reason_str(self)
    }
}

/// Virtual LAN (`0xE6`) operation code (`enum hw_vlan_op`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VlanOp {
    Join,
    Leave,
    Listen,
    Unlisten,
    Announce,
    Withdraw,
    Rename,
    RoomSet,
    Allow,
    Disallow,
    Ban,
    Unban,
    Kick,
    CloseRoom,
    Assign,
    Refused,
    Peer,
    Service,
    Accept,
    Synced,
    Room,
    Left,
    Unknown(u8),
}

impl VlanOp {
    pub const fn to_raw(self) -> u8 {
        match self {
            Self::Join => sys::HW_VLAN_JOIN,
            Self::Leave => sys::HW_VLAN_LEAVE,
            Self::Listen => sys::HW_VLAN_LISTEN,
            Self::Unlisten => sys::HW_VLAN_UNLISTEN,
            Self::Announce => sys::HW_VLAN_ANNOUNCE,
            Self::Withdraw => sys::HW_VLAN_WITHDRAW,
            Self::Rename => sys::HW_VLAN_RENAME,
            Self::RoomSet => sys::HW_VLAN_ROOM_SET,
            Self::Allow => sys::HW_VLAN_ALLOW,
            Self::Disallow => sys::HW_VLAN_DISALLOW,
            Self::Ban => sys::HW_VLAN_BAN,
            Self::Unban => sys::HW_VLAN_UNBAN,
            Self::Kick => sys::HW_VLAN_KICK,
            Self::CloseRoom => sys::HW_VLAN_CLOSE_ROOM,
            Self::Assign => sys::HW_VLAN_ASSIGN,
            Self::Refused => sys::HW_VLAN_REFUSED,
            Self::Peer => sys::HW_VLAN_PEER,
            Self::Service => sys::HW_VLAN_SERVICE,
            Self::Accept => sys::HW_VLAN_ACCEPT,
            Self::Synced => sys::HW_VLAN_SYNCED,
            Self::Room => sys::HW_VLAN_ROOM,
            Self::Left => sys::HW_VLAN_LEFT,
            Self::Unknown(v) => v,
        }
    }

    pub const fn from_raw(raw: u8) -> Self {
        match raw {
            sys::HW_VLAN_JOIN => Self::Join,
            sys::HW_VLAN_LEAVE => Self::Leave,
            sys::HW_VLAN_LISTEN => Self::Listen,
            sys::HW_VLAN_UNLISTEN => Self::Unlisten,
            sys::HW_VLAN_ANNOUNCE => Self::Announce,
            sys::HW_VLAN_WITHDRAW => Self::Withdraw,
            sys::HW_VLAN_RENAME => Self::Rename,
            sys::HW_VLAN_ROOM_SET => Self::RoomSet,
            sys::HW_VLAN_ALLOW => Self::Allow,
            sys::HW_VLAN_DISALLOW => Self::Disallow,
            sys::HW_VLAN_BAN => Self::Ban,
            sys::HW_VLAN_UNBAN => Self::Unban,
            sys::HW_VLAN_KICK => Self::Kick,
            sys::HW_VLAN_CLOSE_ROOM => Self::CloseRoom,
            sys::HW_VLAN_ASSIGN => Self::Assign,
            sys::HW_VLAN_REFUSED => Self::Refused,
            sys::HW_VLAN_PEER => Self::Peer,
            sys::HW_VLAN_SERVICE => Self::Service,
            sys::HW_VLAN_ACCEPT => Self::Accept,
            sys::HW_VLAN_SYNCED => Self::Synced,
            sys::HW_VLAN_ROOM => Self::Room,
            sys::HW_VLAN_LEFT => Self::Left,
            other => Self::Unknown(other),
        }
    }
}

/// Decoded Wisp packet header and borrowed payload slice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WispPacket<'a> {
    pub packet_type: u8,
    pub stream_id: u32,
    pub payload: &'a [u8],
}

impl<'a> WispPacket<'a> {
    #[cfg(has_holywisp)]
    fn to_raw(&self) -> sys::hw_wisp_packet {
        sys::hw_wisp_packet {
            type_: self.packet_type,
            stream_id: self.stream_id,
            payload: if self.payload.is_empty() {
                ptr::null()
            } else {
                self.payload.as_ptr()
            },
            payload_len: self.payload.len(),
        }
    }
}

/// Decoded Wisp `CONNECT` payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WispConnect<'a> {
    pub stream_kind: StreamKind,
    pub port: u16,
    pub host: &'a [u8],
}

/// Decoded Wisp v2 `INFO` packet fields.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WispInfo {
    pub major: u8,
    pub minor: u8,
    pub has_udp: bool,
    pub has_stream_confirm: bool,
    pub has_password: bool,
    pub password_required: bool,
    pub user: Option<Vec<u8>>,
    pub pass: Option<Vec<u8>>,
    pub motd: Option<Vec<u8>>,
    pub lanes: i32,
    pub has_credit: bool,
    pub credit_window: Option<u32>,
    pub has_stream_limit: bool,
    pub max_streams: Option<u32>,
    pub has_upload_credit: bool,
    pub upload_window: Option<u32>,
    pub has_transparent_http: bool,
    pub transparent_http_ver: u8,
    pub transparent_http_flags: u8,
    pub has_vlan: bool,
    pub vlan_version: u8,
    pub vlan_flags: u8,
    pub vlan_prefix: Option<(u32, u8)>,
}

/// Decoded `VLAN` (`0xE6`) packet header and op body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VlanPacket<'a> {
    pub stream_id: u32,
    pub op: VlanOp,
    pub body: &'a [u8],
}

/// Decoded `VLAN` `JOIN` (`0x01`) body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VlanJoin {
    pub room: String,
    pub name: String,
    pub client_key: [u8; 16],
}

impl VlanJoin {
    pub fn parse(body: &[u8]) -> Result<Self, HolyWispError> {
        if body.is_empty() {
            return Err(HolyWispError::Invalid);
        }
        let room_len = body[0] as usize;
        let mut off = 1;
        if body.len() < off + room_len + 1 {
            return Err(HolyWispError::Invalid);
        }
        let room = std::str::from_utf8(&body[off..off + room_len])
            .map_err(|_| HolyWispError::Invalid)?
            .to_string();
        off += room_len;

        let name_len = body[off] as usize;
        off += 1;
        if body.len() < off + name_len + 16 {
            return Err(HolyWispError::Invalid);
        }
        let name = std::str::from_utf8(&body[off..off + name_len])
            .map_err(|_| HolyWispError::Invalid)?
            .to_string();
        off += name_len;

        let mut client_key = [0u8; 16];
        client_key.copy_from_slice(&body[off..off + 16]);
        Ok(Self {
            room,
            name,
            client_key,
        })
    }
}

/// Decoded `VLAN` `LISTEN` (`0x03`) or `UNLISTEN` (`0x04`) body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VlanListen {
    pub proto: StreamKind,
    pub port: u16,
}

impl VlanListen {
    pub fn parse(body: &[u8]) -> Result<Self, HolyWispError> {
        if body.len() < 3 {
            return Err(HolyWispError::Invalid);
        }
        let proto = StreamKind::from_raw(body[0]);
        let port = u16::from_le_bytes([body[1], body[2]]);
        Ok(Self { proto, port })
    }
}

/// Decoded `VLAN` `ACCEPT` (`0x85`) notification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VlanAccept {
    pub stream_id: u32,
    pub proto: StreamKind,
    pub src_vip: [u8; 4],
    pub src_port: u16,
    pub dst_vip: [u8; 4],
    pub dst_port: u16,
}

impl VlanAccept {
    pub fn parse(stream_id: u32, body: &[u8]) -> Result<Self, HolyWispError> {
        if body.len() < 13 {
            return Err(HolyWispError::Invalid);
        }
        let proto = StreamKind::from_raw(body[0]);
        let src_vip = [body[1], body[2], body[3], body[4]];
        let src_port = u16::from_le_bytes([body[5], body[6]]);
        let dst_vip = [body[7], body[8], body[9], body[10]];
        let dst_port = u16::from_le_bytes([body[11], body[12]]);
        Ok(Self {
            stream_id,
            proto,
            src_vip,
            src_port,
            dst_vip,
            dst_port,
        })
    }
}

/// Parse a raw Wisp packet via `hw_wisp_parse`.
pub fn parse_packet(data: &[u8]) -> Result<WispPacket<'_>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let mut raw = sys::hw_wisp_packet {
            type_: 0,
            stream_id: 0,
            payload: ptr::null(),
            payload_len: 0,
        };
        let rc = unsafe { sys::hw_wisp_parse(data.as_ptr(), data.len(), &mut raw) };
        if rc != sys::HW_OK {
            return Err(map_hw_err(rc));
        }
        let payload = if raw.payload_len == 0 || raw.payload.is_null() {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(raw.payload, raw.payload_len) }
        };
        Ok(WispPacket {
            packet_type: raw.type_,
            stream_id: raw.stream_id,
            payload,
        })
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = data;
        Err(HolyWispError::Unavailable)
    }
}

/// Parse a `CONNECT` packet payload via `hw_wisp_parse_connect`.
pub fn parse_connect<'a>(pkt: &WispPacket<'a>) -> Result<WispConnect<'a>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let raw_pkt = pkt.to_raw();
        let mut out = sys::hw_wisp_connect {
            stream_type: 0,
            port: 0,
            host: ptr::null(),
            host_len: 0,
        };
        let rc = unsafe { sys::hw_wisp_parse_connect(&raw_pkt, &mut out) };
        if rc != sys::HW_OK {
            return Err(map_hw_err(rc));
        }
        let host = if out.host_len == 0 || out.host.is_null() {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(out.host as *const u8, out.host_len) }
        };
        Ok(WispConnect {
            stream_kind: StreamKind::from_raw(out.stream_type),
            port: out.port,
            host,
        })
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = pkt;
        Err(HolyWispError::Unavailable)
    }
}

/// Parse a Wisp v2 `INFO` packet via `hw_wisp_parse_info`.
pub fn parse_info(pkt: &WispPacket<'_>) -> Result<WispInfo, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let raw_pkt = pkt.to_raw();
        let mut out = unsafe { std::mem::zeroed::<sys::hw_wisp_info>() };
        let rc = unsafe { sys::hw_wisp_parse_info(&raw_pkt, &mut out) };
        if rc != sys::HW_OK {
            return Err(map_hw_err(rc));
        }

        let copy_opt = |p: *const c_char, len: usize| -> Option<Vec<u8>> {
            if p.is_null() {
                None
            } else {
                Some(unsafe { std::slice::from_raw_parts(p as *const u8, len) }.to_vec())
            }
        };

        Ok(WispInfo {
            major: out.major,
            minor: out.minor,
            has_udp: out.has_udp != 0,
            has_stream_confirm: out.has_stream_confirm != 0,
            has_password: out.has_password != 0,
            password_required: out.password_required != 0,
            user: copy_opt(out.user, out.user_len),
            pass: copy_opt(out.pass, out.pass_len),
            motd: copy_opt(out.motd, out.motd_len),
            lanes: out.lanes,
            has_credit: out.has_credit != 0,
            credit_window: if out.has_credit_window != 0 {
                Some(out.credit_window)
            } else {
                None
            },
            has_stream_limit: out.has_stream_limit != 0,
            max_streams: if out.has_max_streams != 0 {
                Some(out.max_streams)
            } else {
                None
            },
            has_upload_credit: out.has_upload_credit != 0,
            upload_window: if out.has_upload_window != 0 {
                Some(out.upload_window)
            } else {
                None
            },
            has_transparent_http: out.has_transparent_http != 0,
            transparent_http_ver: out.transparent_http_ver,
            transparent_http_flags: out.transparent_http_flags,
            has_vlan: out.has_vlan != 0,
            vlan_version: out.vlan_version,
            vlan_flags: out.vlan_flags,
            vlan_prefix: if out.has_vlan_prefix != 0 {
                Some((out.vlan_prefix, out.vlan_prefix_len))
            } else {
                None
            },
        })
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = pkt;
        Err(HolyWispError::Unavailable)
    }
}

/// Parse a `LANE` (`0xE1`) packet via `hw_wisp_parse_lane`.
pub fn parse_lane(pkt: &WispPacket<'_>) -> Result<u8, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let raw_pkt = pkt.to_raw();
        let mut index = 0u8;
        let rc = unsafe { sys::hw_wisp_parse_lane(&raw_pkt, &mut index) };
        if rc != sys::HW_OK {
            return Err(map_hw_err(rc));
        }
        Ok(index)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = pkt;
        Err(HolyWispError::Unavailable)
    }
}

/// Parse a `CREDIT` (`0xE2`) packet via `hw_wisp_parse_credit`.
pub fn parse_credit(pkt: &WispPacket<'_>) -> Result<u64, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let raw_pkt = pkt.to_raw();
        let mut limit = 0u64;
        let rc = unsafe { sys::hw_wisp_parse_credit(&raw_pkt, &mut limit) };
        if rc != sys::HW_OK {
            return Err(map_hw_err(rc));
        }
        Ok(limit)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = pkt;
        Err(HolyWispError::Unavailable)
    }
}

/// Parse an `UPLOAD_CREDIT` (`0xE4`) packet via `hw_wisp_parse_upload_credit`.
pub fn parse_upload_credit(pkt: &WispPacket<'_>) -> Result<u64, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let raw_pkt = pkt.to_raw();
        let mut limit = 0u64;
        let rc = unsafe { sys::hw_wisp_parse_upload_credit(&raw_pkt, &mut limit) };
        if rc != sys::HW_OK {
            return Err(map_hw_err(rc));
        }
        Ok(limit)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = pkt;
        Err(HolyWispError::Unavailable)
    }
}

/// Parse a `VLAN` (`0xE6`) packet into its operation code and body slice.
pub fn parse_vlan<'a>(pkt: &WispPacket<'a>) -> Result<VlanPacket<'a>, HolyWispError> {
    if pkt.packet_type != sys::HW_WISP_VLAN || pkt.payload.is_empty() {
        return Err(HolyWispError::Invalid);
    }
    Ok(VlanPacket {
        stream_id: pkt.stream_id,
        op: VlanOp::from_raw(pkt.payload[0]),
        body: &pkt.payload[1..],
    })
}

/// Build a `CONNECT` packet via `hw_wisp_build_connect`.
pub fn build_connect(
    stream_id: u32,
    kind: StreamKind,
    port: u16,
    host: &str,
) -> Result<Vec<u8>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let cap = sys::HW_WISP_HEADER_LEN + 3 + host.len();
        let mut buf = vec![0u8; cap];
        let written = unsafe {
            sys::hw_wisp_build_connect(
                buf.as_mut_ptr(),
                buf.len(),
                stream_id,
                kind.to_raw(),
                port,
                host.as_ptr() as *const c_char,
                host.len(),
            )
        };
        if written == 0 {
            return Err(HolyWispError::Invalid);
        }
        buf.truncate(written);
        Ok(buf)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = (stream_id, kind, port, host);
        Err(HolyWispError::Unavailable)
    }
}

/// Build a `CONTINUE` packet via `hw_wisp_build_continue`.
pub fn build_continue(stream_id: u32, buffer_remaining: u32) -> Result<Vec<u8>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let mut buf = vec![0u8; sys::HW_WISP_HEADER_LEN + 4];
        let written =
            unsafe { sys::hw_wisp_build_continue(buf.as_mut_ptr(), stream_id, buffer_remaining) };
        buf.truncate(written);
        Ok(buf)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = (stream_id, buffer_remaining);
        Err(HolyWispError::Unavailable)
    }
}

/// Build a `CLOSE` packet via `hw_wisp_build_close`.
pub fn build_close(stream_id: u32, reason: CloseReason) -> Result<Vec<u8>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let mut buf = vec![0u8; sys::HW_WISP_HEADER_LEN + 1];
        let written =
            unsafe { sys::hw_wisp_build_close(buf.as_mut_ptr(), stream_id, reason.to_raw()) };
        buf.truncate(written);
        Ok(buf)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = (stream_id, reason);
        Err(HolyWispError::Unavailable)
    }
}

/// Build a Wisp v2 `INFO` packet with zero or more `(extension_id, meta)` entries via
/// `hw_wisp_build_info` and `hw_wisp_build_extension`.
pub fn build_info(
    major: u8,
    minor: u8,
    extensions: &[(u8, &[u8])],
) -> Result<Vec<u8>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let mut total = sys::HW_WISP_HEADER_LEN + 2;
        for (_, meta) in extensions {
            if meta.len() > u32::MAX as usize {
                return Err(HolyWispError::TooBig);
            }
            total = total
                .checked_add(5 + meta.len())
                .ok_or(HolyWispError::TooBig)?;
        }
        let mut buf = vec![0u8; total];
        let mut off = unsafe { sys::hw_wisp_build_info(buf.as_mut_ptr(), major, minor) };
        for &(id, meta) in extensions {
            let meta_ptr = if meta.is_empty() {
                ptr::null()
            } else {
                meta.as_ptr() as *const c_void
            };
            let n = unsafe {
                sys::hw_wisp_build_extension(
                    buf.as_mut_ptr().add(off),
                    buf.len() - off,
                    id,
                    meta_ptr,
                    meta.len() as u32,
                )
            };
            if n == 0 {
                return Err(HolyWispError::Invalid);
            }
            off += n;
        }
        buf.truncate(off);
        Ok(buf)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = (major, minor, extensions);
        Err(HolyWispError::Unavailable)
    }
}

/// Build a `LANE` (`0xE1`) packet via `hw_wisp_build_lane`.
pub fn build_lane(index: u8) -> Result<Vec<u8>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let mut buf = vec![0u8; sys::HW_WISP_HEADER_LEN + 1];
        let written = unsafe { sys::hw_wisp_build_lane(buf.as_mut_ptr(), index) };
        buf.truncate(written);
        Ok(buf)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = index;
        Err(HolyWispError::Unavailable)
    }
}

/// Build a `CREDIT` (`0xE2`) packet via `hw_wisp_build_credit`.
pub fn build_credit(stream_id: u32, limit: u64) -> Result<Vec<u8>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let mut buf = vec![0u8; sys::HW_WISP_HEADER_LEN + 8];
        let written = unsafe { sys::hw_wisp_build_credit(buf.as_mut_ptr(), stream_id, limit) };
        buf.truncate(written);
        Ok(buf)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = (stream_id, limit);
        Err(HolyWispError::Unavailable)
    }
}

/// Build an `UPLOAD_CREDIT` (`0xE4`) packet via `hw_wisp_build_upload_credit`.
pub fn build_upload_credit(stream_id: u32, limit: u64) -> Result<Vec<u8>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let mut buf = vec![0u8; sys::HW_WISP_HEADER_LEN + 8];
        let written =
            unsafe { sys::hw_wisp_build_upload_credit(buf.as_mut_ptr(), stream_id, limit) };
        buf.truncate(written);
        Ok(buf)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = (stream_id, limit);
        Err(HolyWispError::Unavailable)
    }
}

/// Build a `VLAN` (`0xE6`) packet via `hw_wisp_build_vlan`.
pub fn build_vlan(stream_id: u32, op: VlanOp, body: &[u8]) -> Result<Vec<u8>, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let cap = sys::HW_WISP_HEADER_LEN
            .checked_add(1)
            .and_then(|n| n.checked_add(body.len()))
            .ok_or(HolyWispError::TooBig)?;
        let mut buf = vec![0u8; cap];
        let body_ptr = if body.is_empty() {
            ptr::null()
        } else {
            body.as_ptr() as *const c_void
        };
        let written = unsafe {
            sys::hw_wisp_build_vlan(
                buf.as_mut_ptr(),
                buf.len(),
                stream_id,
                op.to_raw(),
                body_ptr,
                body.len(),
            )
        };
        if written == 0 {
            return Err(HolyWispError::Invalid);
        }
        buf.truncate(written);
        Ok(buf)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = (stream_id, op, body);
        Err(HolyWispError::Unavailable)
    }
}

/// Build a `VLAN` `JOIN` (`0x01`) packet on stream 0.
pub fn build_vlan_join(
    room: &str,
    name: &str,
    client_key: [u8; 16],
) -> Result<Vec<u8>, HolyWispError> {
    if room.len() > 64 || name.is_empty() || name.len() > 32 {
        return Err(HolyWispError::Invalid);
    }
    let mut body = Vec::with_capacity(1 + room.len() + 1 + name.len() + 16);
    body.push(room.len() as u8);
    body.extend_from_slice(room.as_bytes());
    body.push(name.len() as u8);
    body.extend_from_slice(name.as_bytes());
    body.extend_from_slice(&client_key);
    build_vlan(0, VlanOp::Join, &body)
}

/// Build a `VLAN` `LEAVE` (`0x02`) packet on stream 0.
pub fn build_vlan_leave() -> Result<Vec<u8>, HolyWispError> {
    build_vlan(0, VlanOp::Leave, &[])
}

/// Build a `VLAN` `LISTEN` (`0x03`) packet on stream 0.
pub fn build_vlan_listen(proto: StreamKind, port: u16) -> Result<Vec<u8>, HolyWispError> {
    let mut body = [0u8; 3];
    body[0] = proto.to_raw();
    body[1..3].copy_from_slice(&port.to_le_bytes());
    build_vlan(0, VlanOp::Listen, &body)
}

/// Build a `VLAN` `UNLISTEN` (`0x04`) packet on stream 0.
pub fn build_vlan_unlisten(proto: StreamKind, port: u16) -> Result<Vec<u8>, HolyWispError> {
    let mut body = [0u8; 3];
    body[0] = proto.to_raw();
    body[1..3].copy_from_slice(&port.to_le_bytes());
    build_vlan(0, VlanOp::Unlisten, &body)
}

/// Build a `VLAN` `ACCEPT` (`0x85`) packet on `stream_id`.
pub fn build_vlan_accept(
    stream_id: u32,
    proto: StreamKind,
    src_vip: [u8; 4],
    src_port: u16,
    dst_vip: [u8; 4],
    dst_port: u16,
) -> Result<Vec<u8>, HolyWispError> {
    let mut body = [0u8; 13];
    body[0] = proto.to_raw();
    body[1..5].copy_from_slice(&src_vip);
    body[5..7].copy_from_slice(&src_port.to_le_bytes());
    body[7..11].copy_from_slice(&dst_vip);
    body[11..13].copy_from_slice(&dst_port.to_le_bytes());
    build_vlan(stream_id, VlanOp::Accept, &body)
}

/// Returns the static type name string from `hw_wisp_type_str`.
pub fn wisp_type_str(packet_type: u8) -> &'static str {
    #[cfg(has_holywisp)]
    {
        let ptr = unsafe { sys::hw_wisp_type_str(packet_type) };
        if ptr.is_null() {
            "UNKNOWN"
        } else {
            unsafe { CStr::from_ptr(ptr) }.to_str().unwrap_or("UNKNOWN")
        }
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = packet_type;
        "UNAVAILABLE"
    }
}

/// Returns the static close reason string from `hw_close_reason_str`.
pub fn close_reason_str(reason: CloseReason) -> &'static str {
    #[cfg(has_holywisp)]
    {
        let ptr = unsafe { sys::hw_close_reason_str(reason.to_raw()) };
        if ptr.is_null() {
            "unknown"
        } else {
            unsafe { CStr::from_ptr(ptr) }.to_str().unwrap_or("unknown")
        }
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = reason;
        "unavailable"
    }
}

/// Escape untrusted server bytes to printable ASCII via `hw_client_printable`.
pub fn client_printable(data: &[u8]) -> Result<String, HolyWispError> {
    #[cfg(has_holywisp)]
    {
        let cap = data
            .len()
            .checked_mul(4)
            .and_then(|n| n.checked_add(1))
            .ok_or(HolyWispError::TooBig)?;
        let mut out = vec![0u8; cap];
        let data_ptr = if data.is_empty() {
            ptr::null()
        } else {
            data.as_ptr() as *const c_void
        };
        let written = unsafe {
            sys::hw_client_printable(
                out.as_mut_ptr() as *mut c_char,
                out.len(),
                data_ptr,
                data.len(),
            )
        };
        out.truncate(written);
        String::from_utf8(out).map_err(|_| HolyWispError::Invalid)
    }
    #[cfg(not(has_holywisp))]
    {
        let _ = data;
        Err(HolyWispError::Unavailable)
    }
}

/// Configuration for [`HolyWispClient`], mirroring `hw_client_opts`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HolyWispClientConfig {
    pub host: String,
    pub port: u16,
    pub path: String,
    pub v2: bool,
    pub user: Option<String>,
    pub pass: Option<String>,
    pub stream_confirm: bool,
    pub timeout_ms: i32,
    pub max_message: usize,
    pub max_queue_bytes: usize,
    pub max_queue_events: usize,
    pub webtransport: bool,
    pub pin_sha256: Option<[u8; 32]>,
    pub key_pins_sha256: Vec<[u8; 32]>,
    pub origin: Option<String>,
    pub server_name: Option<String>,
    pub wt_server_stream: bool,
    pub wt_lanes: i32,
    pub credit_window: u32,
    pub credit_manual: bool,
    pub upload_credit: bool,
    pub wt_udp_buffer: usize,
}

impl Default for HolyWispClientConfig {
    fn default() -> Self {
        Self::from_library_defaults()
    }
}

impl HolyWispClientConfig {
    /// Initialize configuration using `hw_client_opts_defaults` when `holyWisp` is linked,
    /// or matching default values on targets without `holyWisp`.
    pub fn from_library_defaults() -> Self {
        #[cfg(has_holywisp)]
        {
            let mut raw = unsafe { std::mem::zeroed::<sys::hw_client_opts>() };
            unsafe { sys::hw_client_opts_defaults(&mut raw) };
            let path = if raw.path.is_null() {
                "/".to_string()
            } else {
                unsafe { CStr::from_ptr(raw.path) }
                    .to_string_lossy()
                    .into_owned()
            };
            Self {
                host: String::new(),
                port: raw.port,
                path,
                v2: raw.v2 != 0,
                user: None,
                pass: None,
                stream_confirm: raw.stream_confirm != 0,
                timeout_ms: raw.timeout_ms,
                max_message: raw.max_message,
                max_queue_bytes: raw.max_queue_bytes,
                max_queue_events: raw.max_queue_events,
                webtransport: raw.webtransport != 0,
                pin_sha256: None,
                key_pins_sha256: Vec::new(),
                origin: None,
                server_name: None,
                wt_server_stream: raw.wt_server_stream != 0,
                wt_lanes: raw.wt_lanes,
                credit_window: raw.credit_window,
                credit_manual: raw.credit_manual != 0,
                upload_credit: raw.upload_credit != 0,
                wt_udp_buffer: raw.wt_udp_buffer,
            }
        }
        #[cfg(not(has_holywisp))]
        {
            Self {
                host: String::new(),
                port: 0,
                path: "/".to_string(),
                v2: false,
                user: None,
                pass: None,
                stream_confirm: false,
                timeout_ms: 10_000,
                max_message: 0,
                max_queue_bytes: 0,
                max_queue_events: 0,
                webtransport: false,
                pin_sha256: None,
                key_pins_sha256: Vec::new(),
                origin: None,
                server_name: None,
                wt_server_stream: false,
                wt_lanes: 0,
                credit_window: 0,
                credit_manual: false,
                upload_credit: false,
                wt_udp_buffer: 0,
            }
        }
    }

    pub fn new(host: impl Into<String>, port: u16) -> Self {
        let mut cfg = Self::from_library_defaults();
        cfg.host = host.into();
        cfg.port = port;
        cfg
    }

    pub fn with_path(mut self, path: impl Into<String>) -> Self {
        self.path = path.into();
        self
    }

    pub fn with_v2(mut self, enabled: bool) -> Self {
        self.v2 = enabled;
        self
    }

    pub fn with_auth(mut self, user: impl Into<String>, pass: impl Into<String>) -> Self {
        self.user = Some(user.into());
        self.pass = Some(pass.into());
        self
    }

    pub fn with_timeout_ms(mut self, timeout_ms: i32) -> Self {
        self.timeout_ms = timeout_ms;
        self
    }

    pub fn with_webtransport(mut self, enabled: bool) -> Self {
        self.webtransport = enabled;
        self
    }

    pub fn with_credit_window(mut self, window: u32) -> Self {
        self.credit_window = window;
        self
    }

    pub fn with_upload_credit(mut self, enabled: bool) -> Self {
        self.upload_credit = enabled;
        self
    }
}

/// Event yielded by [`HolyWispClient::poll`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientEvent {
    Data {
        stream_id: u32,
        data: Vec<u8>,
    },
    Close {
        stream_id: u32,
        reason: CloseReason,
    },
    Continue {
        stream_id: u32,
        buffer_remaining: u32,
    },
    Accept(VlanAccept),
}

/// Blocking Wisp v1/v2.1 client backed by `libholywisp-client`.
pub struct HolyWispClient {
    #[cfg(has_holywisp)]
    raw: *mut sys::hw_client,
    #[cfg(not(has_holywisp))]
    _marker: std::marker::PhantomData<()>,
}

// `hw_client` is single-threaded (not Sync), but owns all of its state and can move across threads.
unsafe impl Send for HolyWispClient {}

#[cfg(has_holywisp)]
impl Drop for HolyWispClient {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { sys::hw_client_free(self.raw) };
            self.raw = ptr::null_mut();
        }
    }
}

impl HolyWispClient {
    /// Connect to a Wisp server over WebSocket or WebTransport and complete the handshake.
    pub fn connect(config: &HolyWispClientConfig) -> Result<Self, HolyWispError> {
        #[cfg(has_holywisp)]
        {
            if config.host.is_empty() {
                return Err(HolyWispError::Invalid);
            }
            let c_host = CString::new(config.host.as_str()).map_err(|_| HolyWispError::Invalid)?;
            let c_path = CString::new(config.path.as_str()).map_err(|_| HolyWispError::Invalid)?;
            let c_user = match &config.user {
                Some(u) => Some(CString::new(u.as_str()).map_err(|_| HolyWispError::Invalid)?),
                None => None,
            };
            let c_pass = match &config.pass {
                Some(p) => Some(CString::new(p.as_str()).map_err(|_| HolyWispError::Invalid)?),
                None => None,
            };
            let c_origin = match &config.origin {
                Some(o) => Some(CString::new(o.as_str()).map_err(|_| HolyWispError::Invalid)?),
                None => None,
            };
            let c_server_name = match &config.server_name {
                Some(s) => Some(CString::new(s.as_str()).map_err(|_| HolyWispError::Invalid)?),
                None => None,
            };

            let key_pins_flat: Vec<u8> = config
                .key_pins_sha256
                .iter()
                .flat_map(|pin| pin.iter().copied())
                .collect();

            let mut opts = unsafe { std::mem::zeroed::<sys::hw_client_opts>() };
            unsafe { sys::hw_client_opts_defaults(&mut opts) };

            opts.host = c_host.as_ptr();
            opts.port = config.port;
            opts.path = c_path.as_ptr();
            opts.v2 = i32::from(config.v2);
            opts.user = c_user.as_ref().map_or(ptr::null(), |s| s.as_ptr());
            opts.pass = c_pass.as_ref().map_or(ptr::null(), |s| s.as_ptr());
            opts.stream_confirm = i32::from(config.stream_confirm);
            opts.timeout_ms = config.timeout_ms;
            opts.max_message = config.max_message;
            opts.max_queue_bytes = config.max_queue_bytes;
            opts.max_queue_events = config.max_queue_events;
            opts.webtransport = i32::from(config.webtransport);
            opts.pin_sha256 = config
                .pin_sha256
                .as_ref()
                .map_or(ptr::null(), |p| p.as_ptr());
            opts.key_pins_sha256 = if key_pins_flat.is_empty() {
                ptr::null()
            } else {
                key_pins_flat.as_ptr()
            };
            opts.key_pin_count = config.key_pins_sha256.len();
            opts.origin = c_origin.as_ref().map_or(ptr::null(), |s| s.as_ptr());
            opts.server_name = c_server_name.as_ref().map_or(ptr::null(), |s| s.as_ptr());
            opts.wt_server_stream = i32::from(config.wt_server_stream);
            opts.wt_lanes = config.wt_lanes;
            opts.credit_window = config.credit_window;
            opts.credit_manual = i32::from(config.credit_manual);
            opts.upload_credit = i32::from(config.upload_credit);
            opts.wt_udp_buffer = config.wt_udp_buffer;

            let mut err_buf = [0u8; 512];
            let raw = unsafe {
                sys::hw_client_connect(&opts, err_buf.as_mut_ptr() as *mut c_char, err_buf.len())
            };
            if raw.is_null() {
                let msg = unsafe { CStr::from_ptr(err_buf.as_ptr() as *const c_char) }
                    .to_string_lossy()
                    .into_owned();
                return Err(HolyWispError::Connect(msg));
            }
            Ok(Self { raw })
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = config;
            Err(HolyWispError::Unavailable)
        }
    }

    pub fn is_v2(&self) -> bool {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_is_v2(self.raw) != 0 }
        }
        #[cfg(not(has_holywisp))]
        {
            false
        }
    }

    pub fn authenticated(&self) -> bool {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_authenticated(self.raw) != 0 }
        }
        #[cfg(not(has_holywisp))]
        {
            false
        }
    }

    pub fn motd(&self) -> String {
        #[cfg(has_holywisp)]
        {
            let ptr = unsafe { sys::hw_client_motd(self.raw) };
            if ptr.is_null() {
                String::new()
            } else {
                unsafe { CStr::from_ptr(ptr) }
                    .to_string_lossy()
                    .into_owned()
            }
        }
        #[cfg(not(has_holywisp))]
        {
            String::new()
        }
    }

    pub fn server_has_udp(&self) -> bool {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_server_has_udp(self.raw) != 0 }
        }
        #[cfg(not(has_holywisp))]
        {
            false
        }
    }

    pub fn server_has_stream_confirm(&self) -> bool {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_server_has_stream_confirm(self.raw) != 0 }
        }
        #[cfg(not(has_holywisp))]
        {
            false
        }
    }

    pub fn max_streams(&self) -> u32 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_max_streams(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            0
        }
    }

    pub fn upload_window(&self) -> u32 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_upload_window(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            0
        }
    }

    pub fn lanes(&self) -> i32 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_lanes(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            0
        }
    }

    pub fn stream_lane(&self, stream_id: u32) -> i32 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_stream_lane(self.raw, stream_id) }
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = stream_id;
            -1
        }
    }

    pub fn server_stream(&self) -> bool {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_server_stream(self.raw) != 0 }
        }
        #[cfg(not(has_holywisp))]
        {
            false
        }
    }

    pub fn buffer_size(&self) -> u32 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_buffer_size(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            0
        }
    }

    pub fn credit_window(&self) -> u32 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_credit_window(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            0
        }
    }

    pub fn fd(&self) -> i32 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_fd(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            -1
        }
    }

    pub fn wait_ms(&self) -> i32 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_wait_ms(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            -1
        }
    }

    pub fn wait_us(&self) -> i64 {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_wait_us(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            -1
        }
    }

    /// Open a stream of the given [`StreamKind`] and return its assigned stream id.
    pub fn open_stream(
        &mut self,
        kind: StreamKind,
        host: &str,
        port: u16,
    ) -> Result<u32, HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let c_host = CString::new(host).map_err(|_| HolyWispError::Invalid)?;
            let mut stream_id = 0u32;
            let rc = unsafe {
                sys::hw_client_open(
                    self.raw,
                    kind.to_raw(),
                    c_host.as_ptr(),
                    port,
                    &mut stream_id,
                )
            };
            if rc != sys::HW_OK {
                return Err(map_hw_err(rc));
            }
            Ok(stream_id)
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = (kind, host, port);
            Err(HolyWispError::Unavailable)
        }
    }

    /// Open a TCP stream to `host:port`.
    pub fn connect_tcp(&mut self, host: &str, port: u16) -> Result<u32, HolyWispError> {
        self.open_stream(StreamKind::Tcp, host, port)
    }

    /// Open a UDP stream to `host:port`.
    pub fn connect_udp(&mut self, host: &str, port: u16) -> Result<u32, HolyWispError> {
        self.open_stream(StreamKind::Udp, host, port)
    }

    /// Send a `DATA` packet on `stream_id` (blocking for flow-control credit if needed).
    pub fn send(&mut self, stream_id: u32, data: &[u8]) -> Result<(), HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let ptr = if data.is_empty() {
                ptr::null()
            } else {
                data.as_ptr() as *const c_void
            };
            let rc = unsafe { sys::hw_client_send(self.raw, stream_id, ptr, data.len()) };
            if rc != sys::HW_OK {
                return Err(map_hw_err(rc));
            }
            Ok(())
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = (stream_id, data);
            Err(HolyWispError::Unavailable)
        }
    }

    /// Non-blocking variant of [`Self::send`]; returns [`HolyWispError::Again`] when the window
    /// or transport send queue is full.
    pub fn try_send(&mut self, stream_id: u32, data: &[u8]) -> Result<(), HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let ptr = if data.is_empty() {
                ptr::null()
            } else {
                data.as_ptr() as *const c_void
            };
            let rc = unsafe { sys::hw_client_try_send(self.raw, stream_id, ptr, data.len()) };
            if rc != sys::HW_OK {
                return Err(map_hw_err(rc));
            }
            Ok(())
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = (stream_id, data);
            Err(HolyWispError::Unavailable)
        }
    }

    /// Query the remaining send packet window for `stream_id`.
    pub fn window(&self, stream_id: u32) -> Result<u32, HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let mut packets = 0u32;
            let rc = unsafe { sys::hw_client_window(self.raw, stream_id, &mut packets) };
            if rc != sys::HW_OK {
                return Err(map_hw_err(rc));
            }
            Ok(packets)
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = stream_id;
            Err(HolyWispError::Unavailable)
        }
    }

    /// Return the number of unsent bytes buffered from an earlier [`Self::try_send`].
    pub fn unsent(&self) -> usize {
        #[cfg(has_holywisp)]
        {
            unsafe { sys::hw_client_unsent(self.raw) }
        }
        #[cfg(not(has_holywisp))]
        {
            0
        }
    }

    /// Flush unsent WebSocket frame bytes started by [`Self::try_send`].
    pub fn flush(&mut self) -> Result<(), HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let rc = unsafe { sys::hw_client_flush(self.raw) };
            if rc != sys::HW_OK {
                return Err(map_hw_err(rc));
            }
            Ok(())
        }
        #[cfg(not(has_holywisp))]
        {
            Err(HolyWispError::Unavailable)
        }
    }

    /// Close `stream_id` with `reason`.
    pub fn close(&mut self, stream_id: u32, reason: CloseReason) -> Result<(), HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let rc = unsafe { sys::hw_client_close_stream(self.raw, stream_id, reason.to_raw()) };
            if rc != sys::HW_OK {
                return Err(map_hw_err(rc));
            }
            Ok(())
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = (stream_id, reason);
            Err(HolyWispError::Unavailable)
        }
    }

    /// Grant stream download credit (`0xE2`) for `stream_id`.
    pub fn credit(&mut self, stream_id: u32, limit: u64) -> Result<(), HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let rc = unsafe { sys::hw_client_credit(self.raw, stream_id, limit) };
            if rc != sys::HW_OK {
                return Err(map_hw_err(rc));
            }
            Ok(())
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = (stream_id, limit);
            Err(HolyWispError::Unavailable)
        }
    }

    /// Poll for the next client event, waiting up to `timeout_ms` (`-1` waits indefinitely).
    pub fn poll(&mut self, timeout_ms: i32) -> Result<Option<ClientEvent>, HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let mut ev = unsafe { std::mem::zeroed::<sys::hw_client_event>() };
            let rc = unsafe { sys::hw_client_poll(self.raw, timeout_ms, &mut ev) };
            if rc == 0 {
                return Ok(None);
            }
            if rc < 0 {
                return Err(map_hw_err(rc));
            }
            let event = match ev.type_ {
                sys::HW_CEV_DATA => {
                    let bytes = if ev.len == 0 || ev.data.is_null() {
                        Vec::new()
                    } else {
                        unsafe { std::slice::from_raw_parts(ev.data, ev.len) }.to_vec()
                    };
                    ClientEvent::Data {
                        stream_id: ev.stream_id,
                        data: bytes,
                    }
                }
                sys::HW_CEV_CLOSE => ClientEvent::Close {
                    stream_id: ev.stream_id,
                    reason: CloseReason::from_raw(ev.reason),
                },
                sys::HW_CEV_CONTINUE => ClientEvent::Continue {
                    stream_id: ev.stream_id,
                    buffer_remaining: ev.buffer_remaining,
                },
                _ => return Err(HolyWispError::Protocol),
            };
            Ok(Some(event))
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = timeout_ms;
            Err(HolyWispError::Unavailable)
        }
    }

    /// Poll once and invoke `callback` when an event arrives. Returns `true` if an event was
    /// dispatched, or `false` on timeout.
    pub fn poll_with_callback<F>(
        &mut self,
        timeout_ms: i32,
        mut callback: F,
    ) -> Result<bool, HolyWispError>
    where
        F: FnMut(ClientEvent),
    {
        match self.poll(timeout_ms)? {
            Some(ev) => {
                callback(ev);
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// Read up to `out.len()` bytes of `DATA` for `stream_id` within `timeout_ms`.
    pub fn read_exact(
        &mut self,
        stream_id: u32,
        out: &mut [u8],
        timeout_ms: i32,
    ) -> Result<usize, HolyWispError> {
        #[cfg(has_holywisp)]
        {
            let rc = unsafe {
                sys::hw_client_read_exact(
                    self.raw,
                    stream_id,
                    out.as_mut_ptr(),
                    out.len(),
                    timeout_ms,
                )
            };
            if rc < 0 {
                return Err(map_hw_err(rc as c_int));
            }
            Ok(rc as usize)
        }
        #[cfg(not(has_holywisp))]
        {
            let _ = (stream_id, out, timeout_ms);
            Err(HolyWispError::Unavailable)
        }
    }

    /// Validate and encode a `VLAN` `JOIN` request.
    ///
    /// Note: `libholywisp-client` (`client.h`) does not yet expose a raw `VLAN` (`0xE6`) frame
    /// transmit API on `hw_client`, so this validates the arguments via [`build_vlan_join`] and
    /// returns [`HolyWispError::Unsupported`] until upstream `hw_client` adds VLAN send support.
    pub fn vlan_join(
        &mut self,
        room: &str,
        name: &str,
        client_key: [u8; 16],
    ) -> Result<(), HolyWispError> {
        let _frame = build_vlan_join(room, name, client_key)?;
        Err(HolyWispError::Unsupported(
            "hw_client does not yet expose raw VLAN frame send; use build_vlan_join",
        ))
    }

    /// Validate and encode a `VLAN` `LISTEN` request.
    pub fn vlan_listen(&mut self, proto: StreamKind, port: u16) -> Result<(), HolyWispError> {
        let _frame = build_vlan_listen(proto, port)?;
        Err(HolyWispError::Unsupported(
            "hw_client does not yet expose raw VLAN frame send; use build_vlan_listen",
        ))
    }

    /// Validate and encode a `VLAN` `UNLISTEN` request.
    pub fn vlan_unlisten(&mut self, proto: StreamKind, port: u16) -> Result<(), HolyWispError> {
        let _frame = build_vlan_unlisten(proto, port)?;
        Err(HolyWispError::Unsupported(
            "hw_client does not yet expose raw VLAN frame send; use build_vlan_unlisten",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn availability_matches_cfg() {
        #[cfg(has_holywisp)]
        assert!(is_available(), "expected native holyWisp libs to be linked");
        #[cfg(not(has_holywisp))]
        assert!(!is_available());
    }

    #[cfg(has_holywisp)]
    #[test]
    fn connect_packet_round_trip_tcp_and_udp() {
        let tcp_bytes = build_connect(42, StreamKind::Tcp, 443, "example.com").unwrap();
        let pkt = parse_packet(&tcp_bytes).unwrap();
        assert_eq!(pkt.packet_type, sys::HW_WISP_CONNECT);
        assert_eq!(pkt.stream_id, 42);
        assert_eq!(wisp_type_str(pkt.packet_type), "CONNECT");

        let conn = parse_connect(&pkt).unwrap();
        assert_eq!(conn.stream_kind, StreamKind::Tcp);
        assert_eq!(conn.port, 443);
        assert_eq!(conn.host, b"example.com");

        let udp_bytes = build_connect(7, StreamKind::Udp, 19132, "10.66.0.5").unwrap();
        let pkt = parse_packet(&udp_bytes).unwrap();
        let conn = parse_connect(&pkt).unwrap();
        assert_eq!(pkt.stream_id, 7);
        assert_eq!(conn.stream_kind, StreamKind::Udp);
        assert_eq!(conn.port, 19132);
        assert_eq!(conn.host, b"10.66.0.5");
    }

    #[cfg(has_holywisp)]
    #[test]
    fn continue_and_close_packet_round_trip() {
        let cont = build_continue(11, 256).unwrap();
        let pkt = parse_packet(&cont).unwrap();
        assert_eq!(pkt.packet_type, sys::HW_WISP_CONTINUE);
        assert_eq!(pkt.stream_id, 11);
        assert_eq!(pkt.payload.len(), 4);
        assert_eq!(u32::from_le_bytes(pkt.payload.try_into().unwrap()), 256);

        let close = build_close(11, CloseReason::Refused).unwrap();
        let pkt = parse_packet(&close).unwrap();
        assert_eq!(pkt.packet_type, sys::HW_WISP_CLOSE);
        assert_eq!(pkt.stream_id, 11);
        assert_eq!(pkt.payload, &[sys::HW_CLOSE_REFUSED]);
        assert!(!CloseReason::Refused.as_str().is_empty());
    }

    #[cfg(has_holywisp)]
    #[test]
    fn info_v2_1_with_credit_upload_and_vlan_extensions_round_trip() {
        let credit_meta = 65_536u32.to_le_bytes();
        let max_streams_meta = 128u32.to_le_bytes();
        let upload_meta = 131_072u32.to_le_bytes();
        // Server VLAN meta: version(1), flags(UDP), prefix(10.66.0.0 network order), prefix_len(16)
        let vlan_meta = [sys::HW_VLAN_VERSION, sys::HW_VLAN_FLAG_UDP, 10, 66, 0, 0, 16];

        let raw = build_info(
            sys::HW_WISP_MAJOR,
            sys::HW_WISP_MINOR,
            &[
                (sys::HW_EXT_UDP, &[]),
                (sys::HW_EXT_MOTD, b"vibeOS relay"),
                (sys::HW_EXT_STREAM_CONFIRM, &[]),
                (sys::HW_EXT_CREDIT, &credit_meta),
                (sys::HW_EXT_STREAM_LIMIT, &max_streams_meta),
                (sys::HW_EXT_UPLOAD_CREDIT, &upload_meta),
                (sys::HW_EXT_VLAN, &vlan_meta),
            ],
        )
        .unwrap();

        let pkt = parse_packet(&raw).unwrap();
        assert_eq!(pkt.packet_type, sys::HW_WISP_INFO);
        assert_eq!(pkt.stream_id, 0);

        let info = parse_info(&pkt).unwrap();
        assert_eq!(info.major, 2);
        assert_eq!(info.minor, 1);
        assert!(info.has_udp);
        assert!(info.has_stream_confirm);
        assert_eq!(info.motd.as_deref(), Some(b"vibeOS relay".as_slice()));
        assert!(info.has_credit);
        assert_eq!(info.credit_window, Some(65_536));
        assert!(info.has_stream_limit);
        assert_eq!(info.max_streams, Some(128));
        assert!(info.has_upload_credit);
        assert_eq!(info.upload_window, Some(131_072));
        assert!(info.has_vlan);
        assert_eq!(info.vlan_version, sys::HW_VLAN_VERSION);
        assert_eq!(info.vlan_flags, sys::HW_VLAN_FLAG_UDP);
        assert_eq!(
            info.vlan_prefix,
            Some((u32::from_be_bytes([10, 66, 0, 0]), 16))
        );
    }

    #[cfg(has_holywisp)]
    #[test]
    fn credit_upload_credit_and_lane_round_trip() {
        let credit_bytes = build_credit(9, 1_048_576).unwrap();
        let pkt = parse_packet(&credit_bytes).unwrap();
        assert_eq!(pkt.packet_type, sys::HW_WISP_CREDIT);
        assert_eq!(pkt.stream_id, 9);
        assert_eq!(parse_credit(&pkt).unwrap(), 1_048_576);

        let upload_bytes = build_upload_credit(9, 2_097_152).unwrap();
        let pkt = parse_packet(&upload_bytes).unwrap();
        assert_eq!(pkt.packet_type, sys::HW_WISP_UPLOAD_CREDIT);
        assert_eq!(pkt.stream_id, 9);
        assert_eq!(parse_upload_credit(&pkt).unwrap(), 2_097_152);

        let lane_bytes = build_lane(3).unwrap();
        let pkt = parse_packet(&lane_bytes).unwrap();
        assert_eq!(pkt.packet_type, sys::HW_WISP_LANE);
        assert_eq!(pkt.stream_id, 0);
        assert_eq!(parse_lane(&pkt).unwrap(), 3);
    }

    #[cfg(has_holywisp)]
    #[test]
    fn vlan_join_listen_unlisten_and_accept_round_trip() {
        let key = [0xAB; 16];
        let join_raw = build_vlan_join("lan-room", "vida", key).unwrap();
        let pkt = parse_packet(&join_raw).unwrap();
        let vlan = parse_vlan(&pkt).unwrap();
        assert_eq!(vlan.stream_id, 0);
        assert_eq!(vlan.op, VlanOp::Join);
        let decoded_join = VlanJoin::parse(vlan.body).unwrap();
        assert_eq!(decoded_join.room, "lan-room");
        assert_eq!(decoded_join.name, "vida");
        assert_eq!(decoded_join.client_key, key);

        let listen_raw = build_vlan_listen(StreamKind::Tcp, 25565).unwrap();
        let pkt = parse_packet(&listen_raw).unwrap();
        let vlan = parse_vlan(&pkt).unwrap();
        assert_eq!(vlan.stream_id, 0);
        assert_eq!(vlan.op, VlanOp::Listen);
        let decoded_listen = VlanListen::parse(vlan.body).unwrap();
        assert_eq!(decoded_listen.proto, StreamKind::Tcp);
        assert_eq!(decoded_listen.port, 25565);

        let unlisten_raw = build_vlan_unlisten(StreamKind::Udp, 19132).unwrap();
        let pkt = parse_packet(&unlisten_raw).unwrap();
        let vlan = parse_vlan(&pkt).unwrap();
        assert_eq!(vlan.op, VlanOp::Unlisten);
        let decoded_unlisten = VlanListen::parse(vlan.body).unwrap();
        assert_eq!(decoded_unlisten.proto, StreamKind::Udp);
        assert_eq!(decoded_unlisten.port, 19132);

        let server_stream_id = sys::HW_VLAN_SERVER_ID | 7;
        let accept_raw = build_vlan_accept(
            server_stream_id,
            StreamKind::Tcp,
            [10, 66, 0, 2],
            54321,
            [10, 66, 0, 3],
            25565,
        )
        .unwrap();
        let pkt = parse_packet(&accept_raw).unwrap();
        let vlan = parse_vlan(&pkt).unwrap();
        assert_eq!(vlan.stream_id, server_stream_id);
        assert_eq!(vlan.op, VlanOp::Accept);
        let decoded_accept = VlanAccept::parse(vlan.stream_id, vlan.body).unwrap();
        assert_eq!(decoded_accept.stream_id, server_stream_id);
        assert_eq!(decoded_accept.proto, StreamKind::Tcp);
        assert_eq!(decoded_accept.src_vip, [10, 66, 0, 2]);
        assert_eq!(decoded_accept.src_port, 54321);
        assert_eq!(decoded_accept.dst_vip, [10, 66, 0, 3]);
        assert_eq!(decoded_accept.dst_port, 25565);
    }

    #[cfg(has_holywisp)]
    #[test]
    fn client_config_printable_and_clean_connect_failure_teardown() {
        let cfg = HolyWispClientConfig::from_library_defaults();
        assert_eq!(cfg.path, "/");
        assert!(cfg.timeout_ms > 0);

        let escaped = client_printable(b"hello\x1b[31m\n").unwrap();
        assert_eq!(escaped, "hello\\x1b[31m\\x0a");

        // Bind and immediately drop a loopback listener to obtain a closed port.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_port = listener.local_addr().unwrap().port();
        drop(listener);

        let connect_cfg = HolyWispClientConfig::new("127.0.0.1", closed_port)
            .with_v2(true)
            .with_credit_window(65_536)
            .with_upload_credit(true)
            .with_timeout_ms(500);

        let err = match HolyWispClient::connect(&connect_cfg) {
            Ok(_) => panic!("connect to closed loopback port should fail"),
            Err(e) => e,
        };
        match err {
            HolyWispError::Connect(msg) => assert!(!msg.is_empty()),
            other => panic!("expected HolyWispError::Connect, got {other:?}"),
        }
    }
}
