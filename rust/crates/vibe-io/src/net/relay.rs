//! Wisp v1 and holyWisp Wisp v2.1 wire protocol codec and multiplexed stream session.
//!
//! Wire layouts match `holyWisp/include/holywisp/wisp.h`, `holyWisp/docs/extensions.md`,
//! and `src/dos/wispV2.ts`: 1-byte type, 4-byte little-endian stream id, payload.
//! All integers are little-endian except IPv4 virtual LAN addresses, which are 4 bytes
//! in network byte order (big-endian).

use std::collections::{BTreeMap, VecDeque};

use super::{Ipv4Addr, NetError, NetResult};

// Protocol version and subprotocol
pub const WISP_HEADER_LEN: usize = 5;
pub const WISP_V2_MAJOR: u8 = 2;
pub const WISP_V2_MINOR: u8 = 1;
pub const WISP_V2_PROTOCOL: &str = "wisp-v2";

// Core Wisp packet types
pub const WISP_CONNECT: u8 = 0x01;
pub const WISP_DATA: u8 = 0x02;
pub const WISP_CONTINUE: u8 = 0x03;
pub const WISP_CLOSE: u8 = 0x04;
pub const WISP_INFO: u8 = 0x05;

// holyWisp extension packet types
pub const WISP_LANE: u8 = 0xE1;
pub const WISP_CREDIT: u8 = 0xE2;
pub const WISP_UPLOAD_CREDIT: u8 = 0xE4;
pub const WISP_VLAN: u8 = 0xE6;
pub const WISP_TWISP_RESIZE: u8 = 0xF0;

// Stream types
pub const WISP_STREAM_TCP: u8 = 0x01;
pub const WISP_STREAM_UDP: u8 = 0x02;
pub const WISP_STREAM_TERM: u8 = 0x03;
pub const WISP_STREAM_HTTP: u8 = 0x04;

// Limits and defaults
pub const WISP_HOST_MAX: usize = 255;
pub const TWISP_CMD_MAX: usize = 4096;
pub const WISP_CREDIT_MIN: u32 = 16384;
pub const DEFAULT_BUFFER_SIZE: u32 = 127;
pub const DEFAULT_STREAM_CREDIT_WINDOW: u32 = 1024 * 1024;

// Close reasons (holyWisp hw_close_reason)
pub const CLOSE_UNKNOWN: u8 = 0x01;
pub const CLOSE_VOLUNTARY: u8 = 0x02;
pub const CLOSE_NETWORK_ERROR: u8 = 0x03;
pub const CLOSE_INCOMPATIBLE: u8 = 0x04;
pub const CLOSE_INVALID_INFO: u8 = 0x41;
pub const CLOSE_UNREACHABLE: u8 = 0x42;
pub const CLOSE_NO_RESPONSE: u8 = 0x43;
pub const CLOSE_REFUSED: u8 = 0x44;
pub const CLOSE_TRANSFER_TIMEOUT: u8 = 0x47;
pub const CLOSE_BLOCKED: u8 = 0x48;
pub const CLOSE_THROTTLED: u8 = 0x49;
pub const CLOSE_CLIENT_ERROR: u8 = 0x81;
pub const CLOSE_AUTH_BAD_PASSWORD: u8 = 0xC0;
pub const CLOSE_AUTH_BAD_SIGNATURE: u8 = 0xC1;
pub const CLOSE_AUTH_REQUIRED: u8 = 0xC2;

// Wisp v2 INFO extension IDs (holyWisp hw_wisp_extension)
pub const EXT_UDP: u8 = 0x01;
pub const EXT_PASSWORD: u8 = 0x02;
pub const EXT_CERTIFICATE: u8 = 0x03;
pub const EXT_MOTD: u8 = 0x04;
pub const EXT_STREAM_CONFIRM: u8 = 0x05;
pub const EXT_LANES: u8 = 0xE1;
pub const EXT_CREDIT: u8 = 0xE2;
pub const EXT_STREAM_LIMIT: u8 = 0xE3;
pub const EXT_UPLOAD_CREDIT: u8 = 0xE4;
pub const EXT_TRANSPARENT_HTTP: u8 = 0xE5;
pub const EXT_VLAN: u8 = 0xE6;

// Transparent HTTP/S (0xE5) constants
pub const THTTP_EXT_VERSION: u8 = 1;
pub const THTTP_FLAG_H3: u8 = 0x01;
pub const THTTP_FLAG_STREAMING: u8 = 0x02;
pub const THTTP_REQ_HEAD: u8 = 0x01;
pub const THTTP_REQ_BODY: u8 = 0x02;
pub const THTTP_REQ_END: u8 = 0x03;
pub const THTTP_RESP_HEAD: u8 = 0x11;
pub const THTTP_RESP_BODY: u8 = 0x12;
pub const THTTP_RESP_END: u8 = 0x13;
pub const THTTP_ERROR: u8 = 0x14;
pub const THTTP_REQ_HTTPS: u8 = 0x01;
pub const THTTP_REQ_END_STREAM: u8 = 0x02;
pub const THTTP_RESP_END_STREAM: u8 = 0x01;

// Virtual LAN (0xE6) constants
pub const VLAN_VERSION: u8 = 1;
pub const VLAN_FLAG_UDP: u8 = 0x01;
pub const VLAN_SERVER_ID: u32 = 0x8000_0000;
pub const VLAN_SERVER_STREAM_BASE: u32 = 0x8000_0001;
pub const VLAN_ROOM_WHITELIST: u8 = 0x01;

// Virtual LAN client -> server ops
pub const VLAN_JOIN: u8 = 0x01;
pub const VLAN_LEAVE: u8 = 0x02;
pub const VLAN_LISTEN: u8 = 0x03;
pub const VLAN_UNLISTEN: u8 = 0x04;
pub const VLAN_ANNOUNCE: u8 = 0x05;
pub const VLAN_WITHDRAW: u8 = 0x06;
pub const VLAN_RENAME: u8 = 0x07;
pub const VLAN_ROOM_SET: u8 = 0x08;
pub const VLAN_ALLOW: u8 = 0x09;
pub const VLAN_DISALLOW: u8 = 0x0A;
pub const VLAN_BAN: u8 = 0x0B;
pub const VLAN_UNBAN: u8 = 0x0C;
pub const VLAN_KICK: u8 = 0x0D;
pub const VLAN_CLOSE_ROOM: u8 = 0x0E;

// Virtual LAN server -> client ops
pub const VLAN_ASSIGN: u8 = 0x81;
pub const VLAN_REFUSED: u8 = 0x82;
pub const VLAN_PEER: u8 = 0x83;
pub const VLAN_SERVICE: u8 = 0x84;
pub const VLAN_ACCEPT: u8 = 0x85;
pub const VLAN_SYNCED: u8 = 0x86;
pub const VLAN_ROOM: u8 = 0x87;
pub const VLAN_LEFT: u8 = 0x88;

/// Protocol version negotiated on a Wisp session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WispVersion {
    V1,
    V2 { major: u8, minor: u8 },
}

/// Wisp stream transport type carried in `CONNECT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum StreamType {
    Tcp = WISP_STREAM_TCP,
    Udp = WISP_STREAM_UDP,
    Term = WISP_STREAM_TERM,
    Http = WISP_STREAM_HTTP,
}

impl StreamType {
    pub fn from_u8(v: u8) -> NetResult<Self> {
        match v {
            WISP_STREAM_TCP => Ok(Self::Tcp),
            WISP_STREAM_UDP => Ok(Self::Udp),
            WISP_STREAM_TERM => Ok(Self::Term),
            WISP_STREAM_HTTP => Ok(Self::Http),
            _ => Err(NetError::InvalidPacket("unknown relay stream type")),
        }
    }

    /// Returns true if byte-credit flow control (0xE2/0xE4) applies to this stream type.
    #[inline]
    pub const fn uses_byte_credit(self) -> bool {
        matches!(self, Self::Tcp | Self::Term | Self::Http)
    }
}

/// Single TLV extension entry inside a Wisp v2 `INFO` packet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WispExtension {
    pub id: u8,
    pub payload: Vec<u8>,
}

impl WispExtension {
    pub fn new(id: u8, payload: Vec<u8>) -> Self {
        Self { id, payload }
    }

    pub fn empty(id: u8) -> Self {
        Self {
            id,
            payload: Vec::new(),
        }
    }
}

/// Parsed Wisp v2 `INFO` packet (type `0x05`, stream 0).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WispInfo {
    pub major: u8,
    pub minor: u8,
    pub extensions: Vec<WispExtension>,
}

impl WispInfo {
    pub fn new(major: u8, minor: u8, extensions: Vec<WispExtension>) -> Self {
        Self {
            major,
            minor,
            extensions,
        }
    }

    pub fn get_extension(&self, id: u8) -> Option<&[u8]> {
        self.extensions
            .iter()
            .find(|e| e.id == id)
            .map(|e| e.payload.as_slice())
    }

    pub fn has_extension(&self, id: u8) -> bool {
        self.get_extension(id).is_some()
    }

    /// Returns the server's MOTD string (`EXT_MOTD = 0x04`), if present.
    pub fn motd(&self) -> Option<String> {
        self.get_extension(EXT_MOTD)
            .map(|b| String::from_utf8_lossy(b).into_owned())
    }

    /// Returns whether password auth is required by the server (`EXT_PASSWORD = 0x02`).
    pub fn password_required(&self) -> bool {
        self.get_extension(EXT_PASSWORD)
            .and_then(|b| b.first().copied())
            .map(|v| v != 0)
            .unwrap_or(false)
    }

    /// Returns offered WebTransport lanes count (`EXT_LANES = 0xE1`), 0 if absent.
    pub fn lanes(&self) -> u8 {
        self.get_extension(EXT_LANES)
            .and_then(|b| b.first().copied())
            .unwrap_or(0)
    }

    /// Returns client-advertised initial stream credit window (`EXT_CREDIT = 0xE2`).
    pub fn credit_window(&self) -> Option<u32> {
        let b = self.get_extension(EXT_CREDIT)?;
        if b.len() < 4 {
            return None;
        }
        Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    /// Returns server-advertised max concurrent streams (`EXT_STREAM_LIMIT = 0xE3`).
    pub fn max_streams(&self) -> Option<u32> {
        let b = self.get_extension(EXT_STREAM_LIMIT)?;
        if b.len() < 4 {
            return None;
        }
        Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    /// Returns server-advertised initial upload credit window (`EXT_UPLOAD_CREDIT = 0xE4`).
    pub fn upload_window(&self) -> Option<u32> {
        let b = self.get_extension(EXT_UPLOAD_CREDIT)?;
        if b.len() < 4 {
            return None;
        }
        Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    /// Returns `(version, flags)` for Transparent HTTP/S (`EXT_TRANSPARENT_HTTP = 0xE5`).
    pub fn transparent_http(&self) -> Option<(u8, u8)> {
        let b = self.get_extension(EXT_TRANSPARENT_HTTP)?;
        if b.len() < 2 {
            return None;
        }
        Some((b[0], b[1]))
    }

    /// Returns `(version, flags, prefix, prefix_len)` from server `EXT_VLAN = 0xE6`.
    pub fn vlan_server_meta(&self) -> Option<(u8, u8, Ipv4Addr, u8)> {
        let b = self.get_extension(EXT_VLAN)?;
        if b.len() < 7 {
            return None;
        }
        let prefix = Ipv4Addr::new(b[2], b[3], b[4], b[5]);
        Some((b[0], b[1], prefix, b[6]))
    }

    /// Returns `(version, flags)` from client `EXT_VLAN = 0xE6`.
    pub fn vlan_client_meta(&self) -> Option<(u8, u8)> {
        let b = self.get_extension(EXT_VLAN)?;
        if b.len() < 2 {
            return None;
        }
        Some((b[0], b[1]))
    }
}

/// Complete Wisp v1 / holyWisp v2.1 wire packet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WispPacket {
    Connect {
        stream_id: u32,
        stream_type: StreamType,
        port: u16,
        host: String,
    },
    Data {
        stream_id: u32,
        payload: Vec<u8>,
    },
    Continue {
        stream_id: u32,
        buffer_remaining: u32,
    },
    Close {
        stream_id: u32,
        reason: u8,
    },
    Info(WispInfo),
    Lane {
        index: u8,
    },
    Credit {
        stream_id: u32,
        limit: u64,
    },
    UploadCredit {
        stream_id: u32,
        limit: u64,
    },
    Vlan {
        stream_id: u32,
        op: u8,
        body: Vec<u8>,
    },
    TwispResize {
        stream_id: u32,
        rows: u16,
        cols: u16,
    },
}

impl WispPacket {
    /// Encodes the packet into its wire representation.
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Connect {
                stream_id,
                stream_type,
                port,
                host,
            } => {
                let host_bytes = host.as_bytes();
                let mut out = Vec::with_capacity(8 + host_bytes.len());
                out.push(WISP_CONNECT);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.push(*stream_type as u8);
                out.extend_from_slice(&port.to_le_bytes());
                out.extend_from_slice(host_bytes);
                out
            }
            Self::Data { stream_id, payload } => {
                let mut out = Vec::with_capacity(WISP_HEADER_LEN + payload.len());
                out.push(WISP_DATA);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.extend_from_slice(payload);
                out
            }
            Self::Continue {
                stream_id,
                buffer_remaining,
            } => {
                let mut out = Vec::with_capacity(WISP_HEADER_LEN + 4);
                out.push(WISP_CONTINUE);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.extend_from_slice(&buffer_remaining.to_le_bytes());
                out
            }
            Self::Close { stream_id, reason } => {
                let mut out = Vec::with_capacity(WISP_HEADER_LEN + 1);
                out.push(WISP_CLOSE);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.push(*reason);
                out
            }
            Self::Info(info) => {
                let ext_bytes: usize = info.extensions.iter().map(|e| 5 + e.payload.len()).sum();
                let mut out = Vec::with_capacity(7 + ext_bytes);
                out.push(WISP_INFO);
                out.extend_from_slice(&0u32.to_le_bytes());
                out.push(info.major);
                out.push(info.minor);
                for ext in &info.extensions {
                    out.push(ext.id);
                    out.extend_from_slice(&(ext.payload.len() as u32).to_le_bytes());
                    out.extend_from_slice(&ext.payload);
                }
                out
            }
            Self::Lane { index } => {
                let mut out = Vec::with_capacity(WISP_HEADER_LEN + 1);
                out.push(WISP_LANE);
                out.extend_from_slice(&0u32.to_le_bytes());
                out.push(*index);
                out
            }
            Self::Credit { stream_id, limit } => {
                let mut out = Vec::with_capacity(WISP_HEADER_LEN + 8);
                out.push(WISP_CREDIT);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.extend_from_slice(&limit.to_le_bytes());
                out
            }
            Self::UploadCredit { stream_id, limit } => {
                let mut out = Vec::with_capacity(WISP_HEADER_LEN + 8);
                out.push(WISP_UPLOAD_CREDIT);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.extend_from_slice(&limit.to_le_bytes());
                out
            }
            Self::Vlan {
                stream_id,
                op,
                body,
            } => {
                let mut out = Vec::with_capacity(6 + body.len());
                out.push(WISP_VLAN);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.push(*op);
                out.extend_from_slice(body);
                out
            }
            Self::TwispResize {
                stream_id,
                rows,
                cols,
            } => {
                let mut out = Vec::with_capacity(WISP_HEADER_LEN + 4);
                out.push(WISP_TWISP_RESIZE);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.extend_from_slice(&rows.to_le_bytes());
                out.extend_from_slice(&cols.to_le_bytes());
                out
            }
        }
    }

    /// Decodes a Wisp wire packet.
    pub fn decode(data: &[u8]) -> NetResult<Self> {
        if data.len() < WISP_HEADER_LEN {
            return Err(NetError::Truncated);
        }
        let pkt_type = data[0];
        let stream_id = u32::from_le_bytes([data[1], data[2], data[3], data[4]]);
        let payload = &data[WISP_HEADER_LEN..];

        match pkt_type {
            WISP_CONNECT => {
                if payload.len() < 3 {
                    return Err(NetError::Truncated);
                }
                let stream_type = StreamType::from_u8(payload[0])?;
                let port = u16::from_le_bytes([payload[1], payload[2]]);
                let host_bytes = &payload[3..];
                let max_len = if stream_type == StreamType::Term {
                    TWISP_CMD_MAX
                } else {
                    WISP_HOST_MAX
                };
                if host_bytes.len() > max_len {
                    return Err(NetError::InvalidPacket("CONNECT host exceeds limit"));
                }
                let host = String::from_utf8(host_bytes.to_vec())
                    .map_err(|_| NetError::InvalidPacket("CONNECT host is not valid UTF-8"))?;
                Ok(Self::Connect {
                    stream_id,
                    stream_type,
                    port,
                    host,
                })
            }
            WISP_DATA => Ok(Self::Data {
                stream_id,
                payload: payload.to_vec(),
            }),
            WISP_CONTINUE => {
                if payload.len() < 4 {
                    return Err(NetError::Truncated);
                }
                let buffer_remaining =
                    u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
                Ok(Self::Continue {
                    stream_id,
                    buffer_remaining,
                })
            }
            WISP_CLOSE => {
                if payload.is_empty() {
                    return Err(NetError::Truncated);
                }
                Ok(Self::Close {
                    stream_id,
                    reason: payload[0],
                })
            }
            WISP_INFO => {
                if stream_id != 0 {
                    return Err(NetError::InvalidPacket("INFO must use stream_id 0"));
                }
                if payload.len() < 2 {
                    return Err(NetError::Truncated);
                }
                let major = payload[0];
                let minor = payload[1];
                let mut extensions = Vec::new();
                let mut p = 2;
                while p + 5 <= payload.len() {
                    let id = payload[p];
                    let len = u32::from_le_bytes([
                        payload[p + 1],
                        payload[p + 2],
                        payload[p + 3],
                        payload[p + 4],
                    ]) as usize;
                    p += 5;
                    if p + len > payload.len() {
                        return Err(NetError::Truncated);
                    }
                    extensions.push(WispExtension {
                        id,
                        payload: payload[p..p + len].to_vec(),
                    });
                    p += len;
                }
                Ok(Self::Info(WispInfo {
                    major,
                    minor,
                    extensions,
                }))
            }
            WISP_LANE => {
                if stream_id != 0 || payload.is_empty() {
                    return Err(NetError::InvalidPacket("invalid LANE packet"));
                }
                Ok(Self::Lane { index: payload[0] })
            }
            WISP_CREDIT => {
                if payload.len() < 8 {
                    return Err(NetError::Truncated);
                }
                let limit = u64::from_le_bytes([
                    payload[0], payload[1], payload[2], payload[3], payload[4], payload[5],
                    payload[6], payload[7],
                ]);
                Ok(Self::Credit { stream_id, limit })
            }
            WISP_UPLOAD_CREDIT => {
                if payload.len() < 8 {
                    return Err(NetError::Truncated);
                }
                let limit = u64::from_le_bytes([
                    payload[0], payload[1], payload[2], payload[3], payload[4], payload[5],
                    payload[6], payload[7],
                ]);
                Ok(Self::UploadCredit { stream_id, limit })
            }
            WISP_VLAN => {
                if payload.is_empty() {
                    return Err(NetError::Truncated);
                }
                Ok(Self::Vlan {
                    stream_id,
                    op: payload[0],
                    body: payload[1..].to_vec(),
                })
            }
            WISP_TWISP_RESIZE => {
                if payload.len() < 4 {
                    return Err(NetError::Truncated);
                }
                let rows = u16::from_le_bytes([payload[0], payload[1]]);
                let cols = u16::from_le_bytes([payload[2], payload[3]]);
                Ok(Self::TwispResize {
                    stream_id,
                    rows,
                    cols,
                })
            }
            _ => Err(NetError::InvalidPacket("unknown relay packet type")),
        }
    }
}

/// Human-readable label for a Wisp close reason.
pub fn close_reason_str(reason: u8) -> &'static str {
    match reason {
        CLOSE_UNKNOWN => "unknown",
        CLOSE_VOLUNTARY => "voluntary",
        CLOSE_NETWORK_ERROR => "network_error",
        CLOSE_INCOMPATIBLE => "incompatible",
        CLOSE_INVALID_INFO => "invalid_info",
        CLOSE_UNREACHABLE => "unreachable",
        CLOSE_NO_RESPONSE => "no_response",
        CLOSE_REFUSED => "refused",
        CLOSE_TRANSFER_TIMEOUT => "transfer_timeout",
        CLOSE_BLOCKED => "blocked",
        CLOSE_THROTTLED => "throttled",
        CLOSE_CLIENT_ERROR => "client_error",
        CLOSE_AUTH_BAD_PASSWORD => "auth_bad_password",
        CLOSE_AUTH_BAD_SIGNATURE => "auth_bad_signature",
        CLOSE_AUTH_REQUIRED => "auth_required",
        _ => "other",
    }
}

// -------------------------------------------------------------------------------------------------
// Transparent HTTP/S (0xE5) TLV frames carried inside DATA packets on HW_STREAM_HTTP streams

/// Structured HTTP/S TLV frame (`0xE5` extension).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ThttpFrame {
    ReqHead {
        https: bool,
        end_stream: bool,
        method: String,
        path: String,
        headers: Vec<(String, String)>,
    },
    ReqBody(Vec<u8>),
    ReqEnd,
    RespHead {
        end_stream: bool,
        status: u16,
        proto: String,
        headers: Vec<(String, String)>,
    },
    RespBody(Vec<u8>),
    RespEnd,
    Error {
        code: u16,
        message: String,
    },
}

impl ThttpFrame {
    pub fn encode(&self) -> Vec<u8> {
        let mut payload = Vec::new();
        let frame_type = match self {
            Self::ReqHead {
                https,
                end_stream,
                method,
                path,
                headers,
            } => {
                let mut flags = 0u8;
                if *https {
                    flags |= THTTP_REQ_HTTPS;
                }
                if *end_stream {
                    flags |= THTTP_REQ_END_STREAM;
                }
                payload.push(flags);
                let mb = method.as_bytes();
                payload.push(mb.len().min(32) as u8);
                payload.extend_from_slice(&mb[..mb.len().min(32)]);
                let pb = path.as_bytes();
                let plen = pb.len().min(16384);
                payload.extend_from_slice(&(plen as u16).to_le_bytes());
                payload.extend_from_slice(&pb[..plen]);
                let count = headers.len().min(128);
                payload.extend_from_slice(&(count as u16).to_le_bytes());
                for (k, v) in headers.iter().take(count) {
                    let kb = k.as_bytes();
                    let vb = v.as_bytes();
                    payload.extend_from_slice(&(kb.len() as u16).to_le_bytes());
                    payload.extend_from_slice(kb);
                    payload.extend_from_slice(&(vb.len() as u16).to_le_bytes());
                    payload.extend_from_slice(vb);
                }
                THTTP_REQ_HEAD
            }
            Self::ReqBody(data) => {
                payload.extend_from_slice(data);
                THTTP_REQ_BODY
            }
            Self::ReqEnd => THTTP_REQ_END,
            Self::RespHead {
                end_stream,
                status,
                proto,
                headers,
            } => {
                payload.push(if *end_stream {
                    THTTP_RESP_END_STREAM
                } else {
                    0
                });
                payload.extend_from_slice(&status.to_le_bytes());
                let pb = proto.as_bytes();
                payload.push(pb.len().min(255) as u8);
                payload.extend_from_slice(&pb[..pb.len().min(255)]);
                payload.extend_from_slice(&(headers.len() as u16).to_le_bytes());
                for (k, v) in headers {
                    let kb = k.as_bytes();
                    let vb = v.as_bytes();
                    payload.extend_from_slice(&(kb.len() as u16).to_le_bytes());
                    payload.extend_from_slice(kb);
                    payload.extend_from_slice(&(vb.len() as u16).to_le_bytes());
                    payload.extend_from_slice(vb);
                }
                THTTP_RESP_HEAD
            }
            Self::RespBody(data) => {
                payload.extend_from_slice(data);
                THTTP_RESP_BODY
            }
            Self::RespEnd => THTTP_RESP_END,
            Self::Error { code, message } => {
                payload.extend_from_slice(&code.to_le_bytes());
                payload.extend_from_slice(message.as_bytes());
                THTTP_ERROR
            }
        };

        let mut out = Vec::with_capacity(5 + payload.len());
        out.push(frame_type);
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&payload);
        out
    }

    /// Decodes one TLV frame from the front of `buf`, returning `Ok(Some((frame, consumed)))`
    /// or `Ok(None)` if more bytes are needed.
    pub fn decode_one(buf: &[u8]) -> NetResult<Option<(Self, usize)>> {
        if buf.len() < 5 {
            return Ok(None);
        }
        let ftype = buf[0];
        let plen = u32::from_le_bytes([buf[1], buf[2], buf[3], buf[4]]) as usize;
        if buf.len() < 5 + plen {
            return Ok(None);
        }
        let p = &buf[5..5 + plen];
        let frame = match ftype {
            THTTP_REQ_HEAD => {
                if p.len() < 6 {
                    return Err(NetError::Truncated);
                }
                let flags = p[0];
                let mlen = p[1] as usize;
                let mut off = 2;
                if off + mlen + 2 > p.len() {
                    return Err(NetError::Truncated);
                }
                let method = String::from_utf8_lossy(&p[off..off + mlen]).into_owned();
                off += mlen;
                let path_len = u16::from_le_bytes([p[off], p[off + 1]]) as usize;
                off += 2;
                if off + path_len + 2 > p.len() {
                    return Err(NetError::Truncated);
                }
                let path = String::from_utf8_lossy(&p[off..off + path_len]).into_owned();
                off += path_len;
                let hcount = u16::from_le_bytes([p[off], p[off + 1]]) as usize;
                off += 2;
                let mut headers = Vec::with_capacity(hcount);
                for _ in 0..hcount {
                    if off + 2 > p.len() {
                        return Err(NetError::Truncated);
                    }
                    let klen = u16::from_le_bytes([p[off], p[off + 1]]) as usize;
                    off += 2;
                    if off + klen + 2 > p.len() {
                        return Err(NetError::Truncated);
                    }
                    let k = String::from_utf8_lossy(&p[off..off + klen]).into_owned();
                    off += klen;
                    let vlen = u16::from_le_bytes([p[off], p[off + 1]]) as usize;
                    off += 2;
                    if off + vlen > p.len() {
                        return Err(NetError::Truncated);
                    }
                    let v = String::from_utf8_lossy(&p[off..off + vlen]).into_owned();
                    off += vlen;
                    headers.push((k, v));
                }
                Self::ReqHead {
                    https: (flags & THTTP_REQ_HTTPS) != 0,
                    end_stream: (flags & THTTP_REQ_END_STREAM) != 0,
                    method,
                    path,
                    headers,
                }
            }
            THTTP_REQ_BODY => Self::ReqBody(p.to_vec()),
            THTTP_REQ_END => Self::ReqEnd,
            THTTP_RESP_HEAD => {
                if p.len() < 6 {
                    return Err(NetError::Truncated);
                }
                let flags = p[0];
                let status = u16::from_le_bytes([p[1], p[2]]);
                let proto_len = p[3] as usize;
                let mut off = 4;
                if off + proto_len + 2 > p.len() {
                    return Err(NetError::Truncated);
                }
                let proto = String::from_utf8_lossy(&p[off..off + proto_len]).into_owned();
                off += proto_len;
                let hcount = u16::from_le_bytes([p[off], p[off + 1]]) as usize;
                off += 2;
                let mut headers = Vec::with_capacity(hcount);
                for _ in 0..hcount {
                    if off + 2 > p.len() {
                        return Err(NetError::Truncated);
                    }
                    let klen = u16::from_le_bytes([p[off], p[off + 1]]) as usize;
                    off += 2;
                    if off + klen + 2 > p.len() {
                        return Err(NetError::Truncated);
                    }
                    let k = String::from_utf8_lossy(&p[off..off + klen]).into_owned();
                    off += klen;
                    let vlen = u16::from_le_bytes([p[off], p[off + 1]]) as usize;
                    off += 2;
                    if off + vlen > p.len() {
                        return Err(NetError::Truncated);
                    }
                    let v = String::from_utf8_lossy(&p[off..off + vlen]).into_owned();
                    off += vlen;
                    headers.push((k, v));
                }
                Self::RespHead {
                    end_stream: (flags & THTTP_RESP_END_STREAM) != 0,
                    status,
                    proto,
                    headers,
                }
            }
            THTTP_RESP_BODY => Self::RespBody(p.to_vec()),
            THTTP_RESP_END => Self::RespEnd,
            THTTP_ERROR => {
                if p.len() < 2 {
                    return Err(NetError::Truncated);
                }
                let code = u16::from_le_bytes([p[0], p[1]]);
                let message = String::from_utf8_lossy(&p[2..]).into_owned();
                Self::Error { code, message }
            }
            _ => return Err(NetError::InvalidPacket("unknown transparent HTTP frame")),
        };
        Ok(Some((frame, 5 + plen)))
    }
}

// -------------------------------------------------------------------------------------------------
// Virtual LAN (0xE6) codec and state

/// Strips control bytes (< 0x20) and truncates on a UTF-8 char boundary to `max_bytes`.
fn encode_vlan_str(out: &mut Vec<u8>, s: &str, max_bytes: usize) {
    let cleaned: String = s.chars().filter(|&c| (c as u32) >= 0x20).collect();
    let mut end = cleaned.len().min(max_bytes);
    while end > 0 && !cleaned.is_char_boundary(end) {
        end -= 1;
    }
    let slice = &cleaned.as_bytes()[..end];
    out.push(slice.len() as u8);
    out.extend_from_slice(slice);
}

/// Client-to-server Virtual LAN command (`0xE6` on stream 0).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VlanCommand {
    Join {
        room: String,
        name: String,
        client_key: [u8; 16],
    },
    Leave,
    Listen {
        proto: StreamType,
        port: u16,
    },
    Unlisten {
        proto: StreamType,
        port: u16,
    },
    Announce {
        service_id: u16,
        proto: StreamType,
        port: u16,
        name: String,
        txt: Vec<u8>,
    },
    Withdraw {
        service_id: u16,
    },
    Rename {
        name: String,
    },
    RoomSet {
        flags: u8,
    },
    Allow {
        player_id: [u8; 8],
    },
    Disallow {
        player_id: [u8; 8],
    },
    Ban {
        player_id: [u8; 8],
    },
    Unban {
        player_id: [u8; 8],
    },
    Kick {
        member_id: u32,
    },
    CloseRoom,
}

impl VlanCommand {
    pub fn to_packet(&self) -> WispPacket {
        let mut body = Vec::new();
        let op = match self {
            Self::Join {
                room,
                name,
                client_key,
            } => {
                encode_vlan_str(&mut body, room, 64);
                let display = if name.is_empty() { "vibeOS" } else { name };
                encode_vlan_str(&mut body, display, 32);
                body.extend_from_slice(client_key);
                VLAN_JOIN
            }
            Self::Leave => VLAN_LEAVE,
            Self::Listen { proto, port } => {
                body.push(*proto as u8);
                body.extend_from_slice(&port.to_le_bytes());
                VLAN_LISTEN
            }
            Self::Unlisten { proto, port } => {
                body.push(*proto as u8);
                body.extend_from_slice(&port.to_le_bytes());
                VLAN_UNLISTEN
            }
            Self::Announce {
                service_id,
                proto,
                port,
                name,
                txt,
            } => {
                body.extend_from_slice(&service_id.to_le_bytes());
                body.push(*proto as u8);
                body.extend_from_slice(&port.to_le_bytes());
                encode_vlan_str(&mut body, name, 64);
                let tlen = txt.len().min(1024);
                body.extend_from_slice(&(tlen as u16).to_le_bytes());
                body.extend_from_slice(&txt[..tlen]);
                VLAN_ANNOUNCE
            }
            Self::Withdraw { service_id } => {
                body.extend_from_slice(&service_id.to_le_bytes());
                VLAN_WITHDRAW
            }
            Self::Rename { name } => {
                encode_vlan_str(&mut body, name, 32);
                VLAN_RENAME
            }
            Self::RoomSet { flags } => {
                body.push(*flags);
                VLAN_ROOM_SET
            }
            Self::Allow { player_id } => {
                body.extend_from_slice(player_id);
                VLAN_ALLOW
            }
            Self::Disallow { player_id } => {
                body.extend_from_slice(player_id);
                VLAN_DISALLOW
            }
            Self::Ban { player_id } => {
                body.extend_from_slice(player_id);
                VLAN_BAN
            }
            Self::Unban { player_id } => {
                body.extend_from_slice(player_id);
                VLAN_UNBAN
            }
            Self::Kick { member_id } => {
                body.extend_from_slice(&member_id.to_le_bytes());
                VLAN_KICK
            }
            Self::CloseRoom => VLAN_CLOSE_ROOM,
        };
        WispPacket::Vlan {
            stream_id: 0,
            op,
            body,
        }
    }
}

/// Server-to-client Virtual LAN event (`0xE6`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VlanEvent {
    Assign {
        vip: Ipv4Addr,
        member_id: u32,
        player_id: [u8; 8],
        members_max: u16,
    },
    Refused {
        refused_op: u8,
        reason: u8,
    },
    Peer {
        joined: bool,
        member_id: u32,
        vip: Ipv4Addr,
        player_id: [u8; 8],
        name: String,
    },
    Service {
        added: bool,
        member_id: u32,
        service_id: u16,
        proto: StreamType,
        port: u16,
        name: String,
        txt: Vec<u8>,
    },
    Accept {
        stream_id: u32,
        proto: StreamType,
        src_vip: Ipv4Addr,
        src_port: u16,
        dst_vip: Ipv4Addr,
        dst_port: u16,
    },
    Synced,
    Room {
        flags: u8,
        owner_member_id: u32,
    },
    Left {
        reason: u8,
    },
}

impl VlanEvent {
    /// Decodes a server-to-client `WispPacket::Vlan`.
    pub fn decode(stream_id: u32, op: u8, b: &[u8]) -> NetResult<Self> {
        match op {
            VLAN_ASSIGN => {
                if b.len() < 18 {
                    return Err(NetError::Truncated);
                }
                let vip = Ipv4Addr::new(b[0], b[1], b[2], b[3]);
                let member_id = u32::from_le_bytes([b[4], b[5], b[6], b[7]]);
                let mut player_id = [0u8; 8];
                player_id.copy_from_slice(&b[8..16]);
                let members_max = u16::from_le_bytes([b[16], b[17]]);
                Ok(Self::Assign {
                    vip,
                    member_id,
                    player_id,
                    members_max,
                })
            }
            VLAN_REFUSED => {
                if b.len() < 2 {
                    return Err(NetError::Truncated);
                }
                Ok(Self::Refused {
                    refused_op: b[0],
                    reason: b[1],
                })
            }
            VLAN_PEER => {
                if b.len() < 18 {
                    return Err(NetError::Truncated);
                }
                let joined = b[0] == 1;
                let member_id = u32::from_le_bytes([b[1], b[2], b[3], b[4]]);
                let vip = Ipv4Addr::new(b[5], b[6], b[7], b[8]);
                let mut player_id = [0u8; 8];
                player_id.copy_from_slice(&b[9..17]);
                let name_len = b[17] as usize;
                if b.len() < 18 + name_len {
                    return Err(NetError::Truncated);
                }
                let name = String::from_utf8_lossy(&b[18..18 + name_len]).into_owned();
                Ok(Self::Peer {
                    joined,
                    member_id,
                    vip,
                    player_id,
                    name,
                })
            }
            VLAN_SERVICE => {
                if b.len() < 11 {
                    return Err(NetError::Truncated);
                }
                let added = b[0] == 1;
                let member_id = u32::from_le_bytes([b[1], b[2], b[3], b[4]]);
                let service_id = u16::from_le_bytes([b[5], b[6]]);
                let proto = StreamType::from_u8(b[7])?;
                let port = u16::from_le_bytes([b[8], b[9]]);
                let name_len = b[10] as usize;
                let name_end = 11 + name_len;
                if b.len() < name_end + 2 {
                    return Err(NetError::Truncated);
                }
                let name = String::from_utf8_lossy(&b[11..name_end]).into_owned();
                let txt_len = u16::from_le_bytes([b[name_end], b[name_end + 1]]) as usize;
                if b.len() < name_end + 2 + txt_len {
                    return Err(NetError::Truncated);
                }
                let txt = b[name_end + 2..name_end + 2 + txt_len].to_vec();
                Ok(Self::Service {
                    added,
                    member_id,
                    service_id,
                    proto,
                    port,
                    name,
                    txt,
                })
            }
            VLAN_ACCEPT => {
                if b.len() < 13 {
                    return Err(NetError::Truncated);
                }
                let proto = StreamType::from_u8(b[0])?;
                let src_vip = Ipv4Addr::new(b[1], b[2], b[3], b[4]);
                let src_port = u16::from_le_bytes([b[5], b[6]]);
                let dst_vip = Ipv4Addr::new(b[7], b[8], b[9], b[10]);
                let dst_port = u16::from_le_bytes([b[11], b[12]]);
                Ok(Self::Accept {
                    stream_id,
                    proto,
                    src_vip,
                    src_port,
                    dst_vip,
                    dst_port,
                })
            }
            VLAN_SYNCED => Ok(Self::Synced),
            VLAN_ROOM => {
                if b.len() < 5 {
                    return Err(NetError::Truncated);
                }
                let flags = b[0];
                let owner_member_id = u32::from_le_bytes([b[1], b[2], b[3], b[4]]);
                Ok(Self::Room {
                    flags,
                    owner_member_id,
                })
            }
            VLAN_LEFT => {
                if b.is_empty() {
                    return Err(NetError::Truncated);
                }
                Ok(Self::Left { reason: b[0] })
            }
            _ => Err(NetError::InvalidPacket("unknown VLAN server op")),
        }
    }

    /// Encodes a server-to-client `VlanEvent` into a `WispPacket::Vlan` (useful for tests/servers).
    pub fn to_packet(&self) -> WispPacket {
        let mut body = Vec::new();
        let (stream_id, op) = match self {
            Self::Assign {
                vip,
                member_id,
                player_id,
                members_max,
            } => {
                body.extend_from_slice(&vip.octets());
                body.extend_from_slice(&member_id.to_le_bytes());
                body.extend_from_slice(player_id);
                body.extend_from_slice(&members_max.to_le_bytes());
                (0, VLAN_ASSIGN)
            }
            Self::Refused { refused_op, reason } => {
                body.push(*refused_op);
                body.push(*reason);
                (0, VLAN_REFUSED)
            }
            Self::Peer {
                joined,
                member_id,
                vip,
                player_id,
                name,
            } => {
                body.push(if *joined { 1 } else { 0 });
                body.extend_from_slice(&member_id.to_le_bytes());
                body.extend_from_slice(&vip.octets());
                body.extend_from_slice(player_id);
                encode_vlan_str(&mut body, name, 32);
                (0, VLAN_PEER)
            }
            Self::Service {
                added,
                member_id,
                service_id,
                proto,
                port,
                name,
                txt,
            } => {
                body.push(if *added { 1 } else { 0 });
                body.extend_from_slice(&member_id.to_le_bytes());
                body.extend_from_slice(&service_id.to_le_bytes());
                body.push(*proto as u8);
                body.extend_from_slice(&port.to_le_bytes());
                encode_vlan_str(&mut body, name, 64);
                let tlen = txt.len().min(1024);
                body.extend_from_slice(&(tlen as u16).to_le_bytes());
                body.extend_from_slice(&txt[..tlen]);
                (0, VLAN_SERVICE)
            }
            Self::Accept {
                stream_id,
                proto,
                src_vip,
                src_port,
                dst_vip,
                dst_port,
            } => {
                body.push(*proto as u8);
                body.extend_from_slice(&src_vip.octets());
                body.extend_from_slice(&src_port.to_le_bytes());
                body.extend_from_slice(&dst_vip.octets());
                body.extend_from_slice(&dst_port.to_le_bytes());
                (*stream_id, VLAN_ACCEPT)
            }
            Self::Synced => (0, VLAN_SYNCED),
            Self::Room {
                flags,
                owner_member_id,
            } => {
                body.push(*flags);
                body.extend_from_slice(&owner_member_id.to_le_bytes());
                (0, VLAN_ROOM)
            }
            Self::Left { reason } => {
                body.push(*reason);
                (0, VLAN_LEFT)
            }
        };
        WispPacket::Vlan {
            stream_id,
            op,
            body,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VlanMember {
    pub member_id: u32,
    pub vip: Ipv4Addr,
    pub player_id: [u8; 8],
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VlanService {
    pub member_id: u32,
    pub service_id: u16,
    pub proto: StreamType,
    pub port: u16,
    pub name: String,
    pub txt: Vec<u8>,
}

/// Live Virtual LAN room state maintained by `WispMux`.
#[derive(Debug, Clone, Default)]
pub struct VlanState {
    pub active: bool,
    pub udp: bool,
    pub prefix: Ipv4Addr,
    pub prefix_len: u8,
    pub joined: bool,
    pub synced: bool,
    pub vip: Ipv4Addr,
    pub member_id: u32,
    pub player_id: Option<[u8; 8]>,
    pub members_max: u16,
    pub room_flags: u8,
    pub owner_member_id: u32,
    pub members: BTreeMap<u32, VlanMember>,
    pub services: BTreeMap<(u32, u16), VlanService>,
    pub last_refused: Option<(u8, u8)>,
}

impl VlanState {
    pub fn is_vlan_ip(&self, ip: Ipv4Addr) -> bool {
        if !self.active || self.prefix_len == 0 {
            return false;
        }
        let mask = if self.prefix_len >= 32 {
            0xFFFF_FFFFu32
        } else {
            !((1u32 << (32 - self.prefix_len)) - 1)
        };
        (ip.to_bits() & mask) == (self.prefix.to_bits() & mask)
    }
}

// -------------------------------------------------------------------------------------------------
// Multiplexed Wisp v1 / v2.1 Session Manager

/// Configuration for a Wisp v2.1 client session.
#[derive(Debug, Clone)]
pub struct WispV2Config {
    pub credit_window: u32,
    pub enable_udp: bool,
    pub enable_stream_confirm: bool,
    pub enable_transparent_http: bool,
    pub enable_vlan: bool,
    pub password: Option<(String, String)>,
}

impl Default for WispV2Config {
    fn default() -> Self {
        Self {
            credit_window: DEFAULT_STREAM_CREDIT_WINDOW,
            enable_udp: true,
            enable_stream_confirm: true,
            enable_transparent_http: true,
            enable_vlan: true,
            password: None,
        }
    }
}

/// Events emitted by `WispMux::on_wire_packet`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WispMuxEvent {
    HandshakeComplete {
        version: WispVersion,
        initial_buffer_size: u32,
        motd: Option<String>,
    },
    StreamConfirmed {
        stream_id: u32,
    },
    StreamData {
        stream_id: u32,
        data: Vec<u8>,
    },
    StreamClosed {
        stream_id: u32,
        reason: u8,
    },
    Vlan(VlanEvent),
}

#[derive(Debug, Clone)]
struct MuxStream {
    #[allow(dead_code)]
    stream_id: u32,
    stream_type: StreamType,
    #[allow(dead_code)]
    host: String,
    #[allow(dead_code)]
    port: u16,
    confirmed: bool,
    // v1 packet-based credit
    send_credit: u32,
    recv_window: u32,
    recv_consumed_packets: u32,
    // v2 byte-based credit (0xE2 rx, 0xE4 tx)
    upload_sent: u64,
    upload_limit: u64,
    rx_delivered: u64,
    rx_granted: u64,
    pending_tx: VecDeque<Vec<u8>>,
}

/// Pure-Rust Wisp v1 and holyWisp v2.1 multiplexed stream session.
///
/// Callers feed incoming wire packets with [`Self::on_wire_packet`] and pull outbound wire
/// packets with [`Self::drain_outbound`].
pub struct WispMux {
    version: WispVersion,
    v2_config: WispV2Config,
    ready: bool,
    initial_buffer_size: u32,
    next_stream_id: u32,
    motd: Option<String>,
    negotiated_exts: Vec<u8>,
    credit_window: u32,
    upload_window: u32,
    max_streams: Option<u32>,
    stream_confirm: bool,
    transparent_http: Option<(u8, u8)>,
    lanes: u8,
    vlan: VlanState,
    streams: BTreeMap<u32, MuxStream>,
    outbound: VecDeque<Vec<u8>>,
    pending_control: VecDeque<Vec<u8>>,
}

/// Alias matching holyWisp terminology.
pub type WispSession = WispMux;

impl WispMux {
    /// Creates a Wisp v1 session (ready immediately once stream-0 CONTINUE arrives, or ready at once).
    pub fn new_v1() -> Self {
        Self {
            version: WispVersion::V1,
            v2_config: WispV2Config::default(),
            ready: true,
            initial_buffer_size: DEFAULT_BUFFER_SIZE,
            next_stream_id: 1,
            motd: None,
            negotiated_exts: Vec::new(),
            credit_window: 0,
            upload_window: 0,
            max_streams: None,
            stream_confirm: false,
            transparent_http: None,
            lanes: 0,
            vlan: VlanState::default(),
            streams: BTreeMap::new(),
            outbound: VecDeque::new(),
            pending_control: VecDeque::new(),
        }
    }

    /// Creates a Wisp v2.1 session. Waits for server `INFO`, sends client `INFO`, and
    /// becomes ready upon receiving stream-0 `CONTINUE`.
    pub fn new_v2(config: WispV2Config) -> Self {
        Self {
            version: WispVersion::V2 {
                major: WISP_V2_MAJOR,
                minor: WISP_V2_MINOR,
            },
            v2_config: config,
            ready: false,
            initial_buffer_size: DEFAULT_BUFFER_SIZE,
            next_stream_id: 1,
            motd: None,
            negotiated_exts: Vec::new(),
            credit_window: 0,
            upload_window: 0,
            max_streams: None,
            stream_confirm: false,
            transparent_http: None,
            lanes: 0,
            vlan: VlanState::default(),
            streams: BTreeMap::new(),
            outbound: VecDeque::new(),
            pending_control: VecDeque::new(),
        }
    }

    pub fn version(&self) -> WispVersion {
        self.version
    }

    pub fn is_ready(&self) -> bool {
        self.ready
    }

    pub fn motd(&self) -> Option<&str> {
        self.motd.as_deref()
    }

    pub fn negotiated_extensions(&self) -> &[u8] {
        &self.negotiated_exts
    }

    pub fn max_streams(&self) -> Option<u32> {
        self.max_streams
    }

    pub fn credit_window(&self) -> u32 {
        self.credit_window
    }

    pub fn upload_window(&self) -> u32 {
        self.upload_window
    }

    pub fn transparent_http(&self) -> Option<(u8, u8)> {
        self.transparent_http
    }

    pub fn lanes(&self) -> u8 {
        self.lanes
    }

    pub fn vlan(&self) -> &VlanState {
        &self.vlan
    }

    pub fn stream_count(&self) -> usize {
        self.streams.len()
    }

    pub fn has_stream(&self, stream_id: u32) -> bool {
        self.streams.contains_key(&stream_id)
    }

    /// Returns the remaining v1 packet credit for a stream, if open.
    pub fn stream_credit(&self, stream_id: u32) -> Option<u32> {
        self.streams.get(&stream_id).map(|s| s.send_credit)
    }

    /// Returns `(upload_sent, upload_limit)` for a stream using `0xE4` byte upload credit.
    pub fn stream_upload_credit(&self, stream_id: u32) -> Option<(u64, u64)> {
        self.streams
            .get(&stream_id)
            .map(|s| (s.upload_sent, s.upload_limit))
    }

    /// Drains all queued outbound wire frames ready to transmit on the transport.
    pub fn drain_outbound(&mut self) -> Vec<Vec<u8>> {
        self.outbound.drain(..).collect()
    }

    /// Opens a new client-initiated stream (`stream_id` in `1..0x8000_0000`).
    pub fn open_stream(
        &mut self,
        stream_type: StreamType,
        host: impl Into<String>,
        port: u16,
    ) -> NetResult<u32> {
        if let Some(limit) = self.max_streams
            && limit > 0
            && self.streams.len() >= limit as usize
        {
            return Err(NetError::BufferFull);
        }
        let host = host.into();
        let max_host = if stream_type == StreamType::Term {
            TWISP_CMD_MAX
        } else {
            WISP_HOST_MAX
        };
        if host.len() > max_host {
            return Err(NetError::InvalidPacket("CONNECT host exceeds limit"));
        }

        // Client stream IDs never set the top bit (reserved for VLAN_SERVER_ID).
        let stream_id = self.next_stream_id;
        self.next_stream_id = if self.next_stream_id + 1 >= VLAN_SERVER_ID {
            1
        } else {
            self.next_stream_id + 1
        };

        let stream = MuxStream {
            stream_id,
            stream_type,
            host: host.clone(),
            port,
            confirmed: !self.stream_confirm || stream_type == StreamType::Udp,
            send_credit: self.initial_buffer_size,
            recv_window: self.initial_buffer_size,
            recv_consumed_packets: 0,
            upload_sent: 0,
            upload_limit: u64::from(self.upload_window),
            rx_delivered: 0,
            rx_granted: u64::from(self.credit_window),
            pending_tx: VecDeque::new(),
        };
        self.streams.insert(stream_id, stream);

        let pkt = WispPacket::Connect {
            stream_id,
            stream_type,
            port,
            host,
        }
        .encode();
        self.enqueue_control(pkt);
        Ok(stream_id)
    }

    /// Queues or immediately transmits `DATA` on an open stream, respecting v1/v2 credit limits.
    pub fn send_data(&mut self, stream_id: u32, data: &[u8]) -> NetResult<()> {
        if data.is_empty() {
            return Ok(());
        }
        let is_v2 = matches!(self.version, WispVersion::V2 { .. });
        let upload_window = self.upload_window;
        let ready = self.ready;

        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(NetError::UnknownStream(stream_id))?;

        let can_send = ready
            && stream.pending_tx.is_empty()
            && Self::can_send_on_stream(stream, is_v2, upload_window);

        if can_send {
            Self::charge_stream(stream, is_v2, upload_window, data.len());
            let pkt = WispPacket::Data {
                stream_id,
                payload: data.to_vec(),
            }
            .encode();
            self.outbound.push_back(pkt);
        } else {
            stream.pending_tx.push_back(data.to_vec());
        }
        Ok(())
    }

    /// Acknowledges that the application consumed `bytes` (and `packets`) of received data,
    /// automatically replenishing `CREDIT` (0xE2) in v2 or `CONTINUE` (0x03) in v1 when
    /// half the receive window has been consumed.
    pub fn acknowledge_rx(&mut self, stream_id: u32, bytes: usize, packets: u32) -> NetResult<()> {
        let credit_window = self.credit_window;
        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(NetError::UnknownStream(stream_id))?;

        if credit_window > 0 && stream.stream_type.uses_byte_credit() {
            stream.rx_delivered = stream.rx_delivered.saturating_add(bytes as u64);
            let target = stream.rx_delivered.saturating_add(u64::from(credit_window));
            if target.saturating_sub(stream.rx_granted) >= u64::from(credit_window / 2) {
                stream.rx_granted = target;
                let pkt = WispPacket::Credit {
                    stream_id,
                    limit: target,
                }
                .encode();
                self.outbound.push_back(pkt);
            }
        } else if packets > 0 {
            stream.recv_consumed_packets = stream.recv_consumed_packets.saturating_add(packets);
            let threshold = (stream.recv_window / 2).max(1);
            if stream.recv_consumed_packets >= threshold {
                stream.recv_consumed_packets = 0;
                let pkt = WispPacket::Continue {
                    stream_id,
                    buffer_remaining: stream.recv_window,
                }
                .encode();
                self.outbound.push_back(pkt);
            }
        }
        Ok(())
    }

    /// Closes an open stream and emits `CLOSE`.
    pub fn close_stream(&mut self, stream_id: u32, reason: u8) -> NetResult<()> {
        if self.streams.remove(&stream_id).is_none() {
            return Err(NetError::UnknownStream(stream_id));
        }
        let pkt = WispPacket::Close { stream_id, reason }.encode();
        self.enqueue_control(pkt);
        Ok(())
    }

    /// Emits a `TWISP_RESIZE` (`0xF0`) packet for a terminal stream.
    pub fn send_twisp_resize(&mut self, stream_id: u32, rows: u16, cols: u16) -> NetResult<()> {
        if !self.streams.contains_key(&stream_id) {
            return Err(NetError::UnknownStream(stream_id));
        }
        let pkt = WispPacket::TwispResize {
            stream_id,
            rows,
            cols,
        }
        .encode();
        self.enqueue_control(pkt);
        Ok(())
    }

    /// Emits a `LANE` (`0xE1`) packet for an auxiliary WebTransport stream.
    pub fn send_lane(&mut self, index: u8) {
        let pkt = WispPacket::Lane { index }.encode();
        self.outbound.push_back(pkt);
    }

    /// Sends any Virtual LAN command (`0xE6` on stream 0).
    pub fn send_vlan(&mut self, cmd: VlanCommand) {
        self.enqueue_control(cmd.to_packet().encode());
    }

    pub fn vlan_join(&mut self, room: impl Into<String>, name: impl Into<String>, key: [u8; 16]) {
        self.send_vlan(VlanCommand::Join {
            room: room.into(),
            name: name.into(),
            client_key: key,
        });
    }

    pub fn vlan_leave(&mut self) {
        self.send_vlan(VlanCommand::Leave);
    }

    pub fn vlan_listen(&mut self, proto: StreamType, port: u16) {
        self.send_vlan(VlanCommand::Listen { proto, port });
    }

    pub fn vlan_unlisten(&mut self, proto: StreamType, port: u16) {
        self.send_vlan(VlanCommand::Unlisten { proto, port });
    }

    pub fn vlan_announce(
        &mut self,
        service_id: u16,
        proto: StreamType,
        port: u16,
        name: impl Into<String>,
        txt: Vec<u8>,
    ) {
        self.send_vlan(VlanCommand::Announce {
            service_id,
            proto,
            port,
            name: name.into(),
            txt,
        });
    }

    pub fn vlan_withdraw(&mut self, service_id: u16) {
        self.send_vlan(VlanCommand::Withdraw { service_id });
    }

    pub fn vlan_rename(&mut self, name: impl Into<String>) {
        self.send_vlan(VlanCommand::Rename { name: name.into() });
    }

    /// Processes an incoming Wisp wire packet from the relay.
    pub fn on_wire_packet(&mut self, bytes: &[u8]) -> NetResult<Vec<WispMuxEvent>> {
        let pkt = WispPacket::decode(bytes)?;
        let mut events = Vec::new();

        match pkt {
            WispPacket::Info(server_info) => {
                if server_info.major != WISP_V2_MAJOR {
                    return Err(NetError::UnsupportedVersion(server_info.major));
                }
                self.version = WispVersion::V2 {
                    major: server_info.major,
                    minor: server_info.minor,
                };
                self.motd = server_info.motd();
                self.lanes = server_info.lanes();
                self.max_streams = server_info.max_streams();

                let mut client_exts = Vec::new();
                self.negotiated_exts.clear();

                if self.v2_config.enable_udp && server_info.has_extension(EXT_UDP) {
                    client_exts.push(WispExtension::empty(EXT_UDP));
                    self.negotiated_exts.push(EXT_UDP);
                }
                if let Some((ref user, ref pass)) = self.v2_config.password
                    && server_info.has_extension(EXT_PASSWORD)
                {
                    let ub = user.as_bytes();
                    let pb = pass.as_bytes();
                    let mut meta = Vec::with_capacity(1 + ub.len() + pb.len());
                    meta.push(ub.len().min(255) as u8);
                    meta.extend_from_slice(&ub[..ub.len().min(255)]);
                    meta.extend_from_slice(pb);
                    client_exts.push(WispExtension::new(EXT_PASSWORD, meta));
                    self.negotiated_exts.push(EXT_PASSWORD);
                }
                if self.v2_config.enable_stream_confirm
                    && server_info.has_extension(EXT_STREAM_CONFIRM)
                {
                    self.stream_confirm = true;
                    client_exts.push(WispExtension::empty(EXT_STREAM_CONFIRM));
                    self.negotiated_exts.push(EXT_STREAM_CONFIRM);
                }
                if server_info.has_extension(EXT_STREAM_LIMIT) {
                    client_exts.push(WispExtension::empty(EXT_STREAM_LIMIT));
                    self.negotiated_exts.push(EXT_STREAM_LIMIT);
                }
                if server_info.has_extension(EXT_CREDIT) {
                    let win = self.v2_config.credit_window.max(WISP_CREDIT_MIN);
                    self.credit_window = win;
                    client_exts.push(WispExtension::new(EXT_CREDIT, win.to_le_bytes().to_vec()));
                    self.negotiated_exts.push(EXT_CREDIT);
                }
                if let Some(up_win) = server_info.upload_window()
                    && up_win > 0
                {
                    self.upload_window = up_win;
                    client_exts.push(WispExtension::empty(EXT_UPLOAD_CREDIT));
                    self.negotiated_exts.push(EXT_UPLOAD_CREDIT);
                }
                if self.v2_config.enable_transparent_http
                    && let Some((ver, flags)) = server_info.transparent_http()
                    && ver >= THTTP_EXT_VERSION
                {
                    let chosen_flags = flags & (THTTP_FLAG_H3 | THTTP_FLAG_STREAMING);
                    self.transparent_http = Some((THTTP_EXT_VERSION, chosen_flags));
                    client_exts.push(WispExtension::new(
                        EXT_TRANSPARENT_HTTP,
                        vec![THTTP_EXT_VERSION, chosen_flags],
                    ));
                    self.negotiated_exts.push(EXT_TRANSPARENT_HTTP);
                }
                if self.v2_config.enable_vlan
                    && self.credit_window > 0
                    && self.upload_window > 0
                    && let Some((ver, flags, prefix, prefix_len)) = server_info.vlan_server_meta()
                    && ver >= VLAN_VERSION
                {
                    let chosen_flags = flags & VLAN_FLAG_UDP;
                    self.vlan.active = true;
                    self.vlan.udp = chosen_flags != 0;
                    self.vlan.prefix = prefix;
                    self.vlan.prefix_len = prefix_len;
                    client_exts.push(WispExtension::new(
                        EXT_VLAN,
                        vec![VLAN_VERSION, chosen_flags],
                    ));
                    self.negotiated_exts.push(EXT_VLAN);
                }

                let reply = WispPacket::Info(WispInfo::new(
                    WISP_V2_MAJOR,
                    WISP_V2_MINOR,
                    client_exts,
                ))
                .encode();
                self.outbound.push_back(reply);
            }
            WispPacket::Continue {
                stream_id,
                buffer_remaining,
            } => {
                if stream_id == 0 {
                    self.initial_buffer_size = buffer_remaining.max(1);
                    let was_ready = self.ready;
                    self.ready = true;
                    if !was_ready {
                        self.flush_pending_control();
                        self.flush_all_streams();
                    }
                    events.push(WispMuxEvent::HandshakeComplete {
                        version: self.version,
                        initial_buffer_size: self.initial_buffer_size,
                        motd: self.motd.clone(),
                    });
                } else if let Some(stream) = self.streams.get_mut(&stream_id) {
                    let newly_confirmed = !stream.confirmed;
                    stream.confirmed = true;
                    if newly_confirmed {
                        events.push(WispMuxEvent::StreamConfirmed { stream_id });
                    }
                    if !(stream.stream_type.uses_byte_credit() && self.upload_window > 0) {
                        stream.send_credit = buffer_remaining;
                        self.flush_stream(stream_id);
                    }
                }
            }
            WispPacket::UploadCredit { stream_id, limit } => {
                if self.upload_window > 0
                    && let Some(stream) = self.streams.get_mut(&stream_id)
                    && stream.stream_type.uses_byte_credit()
                    && limit > stream.upload_limit
                {
                    stream.upload_limit = limit;
                    self.flush_stream(stream_id);
                }
            }
            WispPacket::Data { stream_id, payload } => {
                if self.streams.contains_key(&stream_id) {
                    events.push(WispMuxEvent::StreamData {
                        stream_id,
                        data: payload,
                    });
                }
            }
            WispPacket::Close { stream_id, reason } => {
                if self.streams.remove(&stream_id).is_some() {
                    events.push(WispMuxEvent::StreamClosed { stream_id, reason });
                }
            }
            WispPacket::Vlan {
                stream_id,
                op,
                body,
            } => {
                let ev = VlanEvent::decode(stream_id, op, &body)?;
                self.apply_vlan_event(&ev);
                events.push(WispMuxEvent::Vlan(ev));
            }
            // Server-to-client doesn't normally send Connect/Credit/Lane/TwispResize; ignore safely.
            WispPacket::Connect { .. }
            | WispPacket::Credit { .. }
            | WispPacket::Lane { .. }
            | WispPacket::TwispResize { .. } => {}
        }

        Ok(events)
    }

    fn apply_vlan_event(&mut self, ev: &VlanEvent) {
        match ev {
            VlanEvent::Assign {
                vip,
                member_id,
                player_id,
                members_max,
            } => {
                self.vlan.joined = true;
                self.vlan.synced = false;
                self.vlan.vip = *vip;
                self.vlan.member_id = *member_id;
                self.vlan.player_id = Some(*player_id);
                self.vlan.members_max = *members_max;
                self.vlan.members.clear();
                self.vlan.services.clear();
            }
            VlanEvent::Refused { refused_op, reason } => {
                self.vlan.last_refused = Some((*refused_op, *reason));
            }
            VlanEvent::Peer {
                joined,
                member_id,
                vip,
                player_id,
                name,
            } => {
                if *member_id != self.vlan.member_id {
                    if *joined {
                        self.vlan.members.insert(
                            *member_id,
                            VlanMember {
                                member_id: *member_id,
                                vip: *vip,
                                player_id: *player_id,
                                name: name.clone(),
                            },
                        );
                    } else {
                        self.vlan.members.remove(member_id);
                    }
                }
            }
            VlanEvent::Service {
                added,
                member_id,
                service_id,
                proto,
                port,
                name,
                txt,
            } => {
                let key = (*member_id, *service_id);
                if *added {
                    self.vlan.services.insert(
                        key,
                        VlanService {
                            member_id: *member_id,
                            service_id: *service_id,
                            proto: *proto,
                            port: *port,
                            name: name.clone(),
                            txt: txt.clone(),
                        },
                    );
                } else {
                    self.vlan.services.remove(&key);
                }
            }
            VlanEvent::Accept {
                stream_id,
                proto,
                src_vip,
                src_port,
                ..
            } => {
                // Server-initiated stream (stream_id >= 0x8000_0001): register in stream table
                // with session credit windows so DATA, CREDIT, UPLOAD_CREDIT, and CLOSE work.
                let stream = MuxStream {
                    stream_id: *stream_id,
                    stream_type: *proto,
                    host: src_vip.to_string(),
                    port: *src_port,
                    confirmed: true,
                    send_credit: self.initial_buffer_size,
                    recv_window: self.initial_buffer_size,
                    recv_consumed_packets: 0,
                    upload_sent: 0,
                    upload_limit: u64::from(self.upload_window),
                    rx_delivered: 0,
                    rx_granted: u64::from(self.credit_window),
                    pending_tx: VecDeque::new(),
                };
                self.streams.insert(*stream_id, stream);
            }
            VlanEvent::Synced => {
                self.vlan.synced = true;
            }
            VlanEvent::Room {
                flags,
                owner_member_id,
            } => {
                self.vlan.room_flags = *flags;
                self.vlan.owner_member_id = *owner_member_id;
            }
            VlanEvent::Left { .. } => {
                self.vlan.joined = false;
                self.vlan.synced = false;
                self.vlan.members.clear();
                self.vlan.services.clear();
            }
        }
    }

    fn enqueue_control(&mut self, pkt: Vec<u8>) {
        if self.ready {
            self.outbound.push_back(pkt);
        } else {
            self.pending_control.push_back(pkt);
        }
    }

    fn flush_pending_control(&mut self) {
        while let Some(pkt) = self.pending_control.pop_front() {
            self.outbound.push_back(pkt);
        }
    }

    fn can_send_on_stream(stream: &MuxStream, is_v2: bool, upload_window: u32) -> bool {
        if stream.stream_type == StreamType::Udp {
            return is_v2 || stream.send_credit > 0;
        }
        if upload_window > 0 && stream.stream_type.uses_byte_credit() {
            return stream.upload_sent < stream.upload_limit;
        }
        stream.send_credit > 0
    }

    fn charge_stream(stream: &mut MuxStream, is_v2: bool, upload_window: u32, len: usize) {
        if stream.stream_type.uses_byte_credit() && upload_window > 0 {
            stream.upload_sent = stream.upload_sent.saturating_add(len as u64);
        } else if !(stream.stream_type == StreamType::Udp && is_v2) {
            stream.send_credit = stream.send_credit.saturating_sub(1);
        }
    }

    fn flush_stream(&mut self, stream_id: u32) {
        if !self.ready {
            return;
        }
        let is_v2 = matches!(self.version, WispVersion::V2 { .. });
        let upload_window = self.upload_window;
        let mut to_send = Vec::new();
        if let Some(stream) = self.streams.get_mut(&stream_id) {
            while Self::can_send_on_stream(stream, is_v2, upload_window) {
                let Some(chunk) = stream.pending_tx.pop_front() else {
                    break;
                };
                Self::charge_stream(stream, is_v2, upload_window, chunk.len());
                to_send.push(
                    WispPacket::Data {
                        stream_id,
                        payload: chunk,
                    }
                    .encode(),
                );
            }
        }
        for pkt in to_send {
            self.outbound.push_back(pkt);
        }
    }

    fn flush_all_streams(&mut self) {
        let ids: Vec<u32> = self.streams.keys().copied().collect();
        for id in ids {
            self.flush_stream(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wisp_packet_roundtrip_all_types() {
        let packets = vec![
            WispPacket::Connect {
                stream_id: 1,
                stream_type: StreamType::Tcp,
                port: 443,
                host: "example.com".to_string(),
            },
            WispPacket::Connect {
                stream_id: 2,
                stream_type: StreamType::Http,
                port: 443,
                host: "httpbin.org".to_string(),
            },
            WispPacket::Connect {
                stream_id: 3,
                stream_type: StreamType::Term,
                port: 0,
                host: "/bin/sh -l".to_string(),
            },
            WispPacket::Data {
                stream_id: 1,
                payload: b"hello wisp".to_vec(),
            },
            WispPacket::Continue {
                stream_id: 0,
                buffer_remaining: 127,
            },
            WispPacket::Close {
                stream_id: 1,
                reason: CLOSE_REFUSED,
            },
            WispPacket::Info(WispInfo::new(
                WISP_V2_MAJOR,
                WISP_V2_MINOR,
                vec![
                    WispExtension::empty(EXT_UDP),
                    WispExtension::new(EXT_MOTD, b"holyWisp v2.1".to_vec()),
                    WispExtension::new(EXT_UPLOAD_CREDIT, 262144u32.to_le_bytes().to_vec()),
                ],
            )),
            WispPacket::Lane { index: 2 },
            WispPacket::Credit {
                stream_id: 1,
                limit: 1_048_576,
            },
            WispPacket::UploadCredit {
                stream_id: 1,
                limit: 524_288,
            },
            WispPacket::TwispResize {
                stream_id: 3,
                rows: 25,
                cols: 80,
            },
        ];

        for pkt in packets {
            let encoded = pkt.encode();
            let decoded = WispPacket::decode(&encoded).unwrap();
            assert_eq!(decoded, pkt);
        }
    }

    #[test]
    fn v2_handshake_negotiation_and_credit_flow_control() {
        let mut mux = WispMux::new_v2(WispV2Config::default());
        assert!(!mux.is_ready());

        // Server INFO offering UDP, MOTD, STREAM_CONFIRM, CREDIT, STREAM_LIMIT, UPLOAD_CREDIT, THTTP, VLAN
        let mut vlan_meta = vec![VLAN_VERSION, VLAN_FLAG_UDP];
        vlan_meta.extend_from_slice(&[10, 66, 0, 0]);
        vlan_meta.push(16);

        let server_info = WispPacket::Info(WispInfo::new(
            WISP_V2_MAJOR,
            WISP_V2_MINOR,
            vec![
                WispExtension::empty(EXT_UDP),
                WispExtension::new(EXT_MOTD, b"welcome to holyWisp".to_vec()),
                WispExtension::empty(EXT_STREAM_CONFIRM),
                WispExtension::empty(EXT_CREDIT),
                WispExtension::new(EXT_STREAM_LIMIT, 64u32.to_le_bytes().to_vec()),
                WispExtension::new(EXT_UPLOAD_CREDIT, 65536u32.to_le_bytes().to_vec()),
                WispExtension::new(
                    EXT_TRANSPARENT_HTTP,
                    vec![THTTP_EXT_VERSION, THTTP_FLAG_H3 | THTTP_FLAG_STREAMING],
                ),
                WispExtension::new(EXT_VLAN, vlan_meta),
            ],
        ))
        .encode();

        let events = mux.on_wire_packet(&server_info).unwrap();
        assert!(events.is_empty());
        assert_eq!(mux.motd(), Some("welcome to holyWisp"));
        assert_eq!(mux.max_streams(), Some(64));
        assert_eq!(mux.upload_window(), 65536);
        assert_eq!(mux.credit_window(), DEFAULT_STREAM_CREDIT_WINDOW);
        assert!(mux.vlan().active);
        assert!(mux.vlan().udp);
        assert_eq!(mux.vlan().prefix, Ipv4Addr::new(10, 66, 0, 0));
        assert_eq!(mux.vlan().prefix_len, 16);

        // Client INFO reply should have been queued
        let out = mux.drain_outbound();
        assert_eq!(out.len(), 1);
        let WispPacket::Info(client_info) = WispPacket::decode(&out[0]).unwrap() else {
            panic!("expected INFO");
        };
        assert_eq!(client_info.major, WISP_V2_MAJOR);
        assert_eq!(client_info.minor, WISP_V2_MINOR);
        assert!(client_info.has_extension(EXT_CREDIT));
        assert!(client_info.has_extension(EXT_UPLOAD_CREDIT));
        assert!(client_info.has_extension(EXT_VLAN));
        assert!(client_info.has_extension(EXT_TRANSPARENT_HTTP));

        // Stream-0 CONTINUE completes the v2 handshake
        let cont0 = WispPacket::Continue {
            stream_id: 0,
            buffer_remaining: 127,
        }
        .encode();
        let events = mux.on_wire_packet(&cont0).unwrap();
        assert!(mux.is_ready());
        assert_eq!(
            events,
            vec![WispMuxEvent::HandshakeComplete {
                version: WispVersion::V2 { major: 2, minor: 1 },
                initial_buffer_size: 127,
                motd: Some("welcome to holyWisp".to_string()),
            }]
        );

        // Open TCP stream and exhaust 65536-byte upload credit
        let sid = mux.open_stream(StreamType::Tcp, "example.com", 80).unwrap();
        let _ = mux.drain_outbound();

        mux.send_data(sid, &vec![0xAA; 65536]).unwrap();
        assert_eq!(mux.drain_outbound().len(), 1);

        // Next write exceeds 65536 upload_limit -> queued until UPLOAD_CREDIT arrives
        mux.send_data(sid, b"after-credit").unwrap();
        assert!(mux.drain_outbound().is_empty());

        // Server grants 0xE4 UPLOAD_CREDIT up to 131072
        let grant = WispPacket::UploadCredit {
            stream_id: sid,
            limit: 131072,
        }
        .encode();
        mux.on_wire_packet(&grant).unwrap();
        let flushed = mux.drain_outbound();
        assert_eq!(flushed.len(), 1);
        assert_eq!(
            WispPacket::decode(&flushed[0]).unwrap(),
            WispPacket::Data {
                stream_id: sid,
                payload: b"after-credit".to_vec(),
            }
        );

        // Receive 512 KiB and acknowledge -> automatic 0xE2 CREDIT replenishment
        mux.acknowledge_rx(sid, 512 * 1024, 1).unwrap();
        let credit_out = mux.drain_outbound();
        assert_eq!(credit_out.len(), 1);
        assert_eq!(
            WispPacket::decode(&credit_out[0]).unwrap(),
            WispPacket::Credit {
                stream_id: sid,
                limit: (512 * 1024 + DEFAULT_STREAM_CREDIT_WINDOW) as u64,
            }
        );
    }

    #[test]
    fn vlan_join_listen_unlisten_accept_roundtrip() {
        let mut mux = WispMux::new_v2(WispV2Config::default());
        let mut vlan_meta = vec![VLAN_VERSION, VLAN_FLAG_UDP];
        vlan_meta.extend_from_slice(&[10, 66, 0, 0]);
        vlan_meta.push(16);
        let server_info = WispPacket::Info(WispInfo::new(
            WISP_V2_MAJOR,
            WISP_V2_MINOR,
            vec![
                WispExtension::empty(EXT_CREDIT),
                WispExtension::new(EXT_UPLOAD_CREDIT, 65536u32.to_le_bytes().to_vec()),
                WispExtension::new(EXT_VLAN, vlan_meta),
            ],
        ))
        .encode();
        mux.on_wire_packet(&server_info).unwrap();
        mux.on_wire_packet(
            &WispPacket::Continue {
                stream_id: 0,
                buffer_remaining: 127,
            }
            .encode(),
        )
        .unwrap();
        let _ = mux.drain_outbound();

        // JOIN + LISTEN + UNLISTEN
        let key = [0x42u8; 16];
        mux.vlan_join("lan-party", "win98", key);
        mux.vlan_listen(StreamType::Tcp, 8080);
        mux.vlan_unlisten(StreamType::Tcp, 8080);

        let frames = mux.drain_outbound();
        assert_eq!(frames.len(), 3);
        let WispPacket::Vlan {
            stream_id: 0,
            op: VLAN_JOIN,
            ..
        } = WispPacket::decode(&frames[0]).unwrap()
        else {
            panic!("expected VLAN_JOIN");
        };
        let WispPacket::Vlan {
            stream_id: 0,
            op: VLAN_LISTEN,
            body: listen_body,
        } = WispPacket::decode(&frames[1]).unwrap()
        else {
            panic!("expected VLAN_LISTEN");
        };
        assert_eq!(listen_body, vec![WISP_STREAM_TCP, 0x90, 0x1F]);
        let WispPacket::Vlan {
            stream_id: 0,
            op: VLAN_UNLISTEN,
            body: unlisten_body,
        } = WispPacket::decode(&frames[2]).unwrap()
        else {
            panic!("expected VLAN_UNLISTEN");
        };
        assert_eq!(unlisten_body, vec![WISP_STREAM_TCP, 0x90, 0x1F]);

        // Server sends ASSIGN, PEER, SYNCED, and inbound ACCEPT on server stream 0x8000_0001
        let assign_pkt = VlanEvent::Assign {
            vip: Ipv4Addr::new(10, 66, 0, 5),
            member_id: 7,
            player_id: [1, 2, 3, 4, 5, 6, 7, 8],
            members_max: 64,
        }
        .to_packet()
        .encode();
        mux.on_wire_packet(&assign_pkt).unwrap();
        assert!(mux.vlan().joined);
        assert_eq!(mux.vlan().vip, Ipv4Addr::new(10, 66, 0, 5));

        let accept_pkt = VlanEvent::Accept {
            stream_id: VLAN_SERVER_STREAM_BASE,
            proto: StreamType::Tcp,
            src_vip: Ipv4Addr::new(10, 66, 0, 9),
            src_port: 50001,
            dst_vip: Ipv4Addr::new(10, 66, 0, 5),
            dst_port: 8080,
        }
        .to_packet()
        .encode();
        let evs = mux.on_wire_packet(&accept_pkt).unwrap();
        assert_eq!(evs.len(), 1);
        assert!(mux.has_stream(VLAN_SERVER_STREAM_BASE));

        // Inbound DATA on the server-opened stream works identically to client streams
        let data_pkt = WispPacket::Data {
            stream_id: VLAN_SERVER_STREAM_BASE,
            payload: b"ping".to_vec(),
        }
        .encode();
        let data_evs = mux.on_wire_packet(&data_pkt).unwrap();
        assert_eq!(
            data_evs,
            vec![WispMuxEvent::StreamData {
                stream_id: VLAN_SERVER_STREAM_BASE,
                data: b"ping".to_vec(),
            }]
        );
    }

    #[test]
    fn transparent_http_tlv_roundtrip() {
        let req = ThttpFrame::ReqHead {
            https: true,
            end_stream: true,
            method: "GET".to_string(),
            path: "/get".to_string(),
            headers: vec![("accept".to_string(), "application/json".to_string())],
        };
        let resp = ThttpFrame::RespHead {
            end_stream: false,
            status: 200,
            proto: "h3".to_string(),
            headers: vec![("content-type".to_string(), "text/plain".to_string())],
        };
        let mut wire = req.encode();
        wire.extend_from_slice(&resp.encode());
        wire.extend_from_slice(&ThttpFrame::RespBody(b"ok".to_vec()).encode());
        wire.extend_from_slice(&ThttpFrame::RespEnd.encode());

        let mut off = 0;
        let (f1, n1) = ThttpFrame::decode_one(&wire[off..]).unwrap().unwrap();
        off += n1;
        let (f2, n2) = ThttpFrame::decode_one(&wire[off..]).unwrap().unwrap();
        off += n2;
        let (f3, n3) = ThttpFrame::decode_one(&wire[off..]).unwrap().unwrap();
        off += n3;
        let (f4, n4) = ThttpFrame::decode_one(&wire[off..]).unwrap().unwrap();
        off += n4;
        assert_eq!(off, wire.len());
        assert_eq!(f1, req);
        assert_eq!(f2, resp);
        assert_eq!(f3, ThttpFrame::RespBody(b"ok".to_vec()));
        assert_eq!(f4, ThttpFrame::RespEnd);
    }
}
