#![forbid(unsafe_code)]

//! VirtualBox-style host system NAT (SLIRP), native Wisp v1 networking,
//! and legacy Internet Explorer HTTP/HTTPS downgrade bridge for vibeOS.
//!
//! This module has zero external crate dependencies (pure `std` only) and
//! operates directly on raw guest Ethernet II frames so it can attach to
//! NE2000, RTL8139, or E1000 NIC models in `vibe-dev`.

use std::collections::{HashMap, VecDeque};
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream, ToSocketAddrs, UdpSocket};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

// ============================================================================
// Network constants (VirtualBox default 10.0.2.0/24 NAT layout)
// ============================================================================

/// Default NAT subnet mask (`255.255.255.0`).
pub const DEFAULT_SUBNET_MASK: [u8; 4] = [255, 255, 255, 0];
/// Default NAT gateway IP (`10.0.2.2`).
pub const DEFAULT_GATEWAY_IP: [u8; 4] = [10, 0, 2, 2];
/// Default NAT DNS server IP (`10.0.2.3`).
pub const DEFAULT_DNS_IP: [u8; 4] = [10, 0, 2, 3];
/// Default guest DHCP IP (`10.0.2.15`).
pub const DEFAULT_GUEST_IP: [u8; 4] = [10, 0, 2, 15];
/// Default guest NIC MAC address (`52:54:00:12:34:56`).
pub const DEFAULT_GUEST_MAC: [u8; 6] = [0x52, 0x54, 0x00, 0x12, 0x34, 0x56];
/// Default NAT gateway/DNS MAC address (`52:55:0A:00:02:02`).
pub const DEFAULT_GATEWAY_MAC: [u8; 6] = [0x52, 0x55, 0x0A, 0x00, 0x02, 0x02];
/// Default DHCP lease duration in seconds (24 hours).
pub const DEFAULT_DHCP_LEASE_SECS: u32 = 86_400;

const ETH_HEADER_LEN: usize = 14;
const ETH_MIN_FRAME_LEN: usize = 60;
const ETH_TYPE_IPV4: u16 = 0x0800;
const ETH_TYPE_ARP: u16 = 0x0806;

const IP_PROTO_ICMP: u8 = 1;
const IP_PROTO_TCP: u8 = 6;
const IP_PROTO_UDP: u8 = 17;

const TCP_FLAG_FIN: u8 = 0x01;
const TCP_FLAG_SYN: u8 = 0x02;
const TCP_FLAG_RST: u8 = 0x04;
const TCP_FLAG_PSH: u8 = 0x08;
const TCP_FLAG_ACK: u8 = 0x10;

const DEFAULT_TCP_MSS: u16 = 1460;
const DEFAULT_TCP_WINDOW: u16 = 65535;
const UDP_FLOW_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const DNS_CACHE_TTL_SECS: u32 = 300;
const MAX_HTTP_REQUEST_BYTES: usize = 2 * 1024 * 1024;
const MAX_HTTP_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const TCP_PENDING_TO_GUEST_LIMIT: usize = 1024 * 1024;

// ============================================================================
// NetBackendMode
// ============================================================================

/// Selects how guest Ethernet traffic reaches the outside network.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NetBackendMode {
    /// Default VirtualBox-style `10.0.2.0/24` userspace NAT backed by host OS sockets.
    HostNat,
    /// Native Wisp v1 binary protocol over a WebSocket/TCP relay URL.
    Wisp { url: String },
    /// Network cable unplugged / disconnected.
    None,
}

impl Default for NetBackendMode {
    fn default() -> Self {
        Self::HostNat
    }
}

impl NetBackendMode {
    /// Parses a CLI or config string into a `NetBackendMode`.
    pub fn from_spec(spec: &str) -> Self {
        let trimmed = spec.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("nat") || trimmed.eq_ignore_ascii_case("host") {
            Self::HostNat
        } else if trimmed.eq_ignore_ascii_case("none") || trimmed.eq_ignore_ascii_case("off") {
            Self::None
        } else if let Some(rest) = trimmed.strip_prefix("wisp:") {
            Self::Wisp {
                url: rest.trim().to_string(),
            }
        } else if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
            Self::Wisp {
                url: trimmed.to_string(),
            }
        } else {
            Self::Wisp {
                url: trimmed.to_string(),
            }
        }
    }
}

// ============================================================================
// Checksum helpers (RFC 1071)
// ============================================================================

fn checksum_sum_bytes(mut sum: u32, data: &[u8]) -> u32 {
    let mut chunks = data.chunks_exact(2);
    for pair in &mut chunks {
        sum = sum.wrapping_add(u16::from_be_bytes([pair[0], pair[1]]) as u32);
    }
    if let Some(&rem) = chunks.remainder().first() {
        sum = sum.wrapping_add((rem as u32) << 8);
    }
    sum
}

fn checksum_finalize(mut sum: u32) -> u16 {
    while (sum >> 16) != 0 {
        sum = (sum & 0xFFFF) + (sum >> 16);
    }
    !(sum as u16)
}

/// Computes the standard RFC 1071 16-bit one's complement checksum.
pub fn internet_checksum(data: &[u8]) -> u16 {
    checksum_finalize(checksum_sum_bytes(0, data))
}

/// Computes an IPv4 header checksum.
pub fn ipv4_checksum(header: &[u8]) -> u16 {
    internet_checksum(header)
}

/// Computes an ICMP checksum over the ICMP header and payload.
pub fn icmp_checksum(icmp_packet: &[u8]) -> u16 {
    internet_checksum(icmp_packet)
}

fn pseudo_header_sum(src_ip: [u8; 4], dst_ip: [u8; 4], proto: u8, payload_len: u16) -> u32 {
    let mut pseudo = [0u8; 12];
    pseudo[0..4].copy_from_slice(&src_ip);
    pseudo[4..8].copy_from_slice(&dst_ip);
    pseudo[8] = 0;
    pseudo[9] = proto;
    pseudo[10..12].copy_from_slice(&payload_len.to_be_bytes());
    checksum_sum_bytes(0, &pseudo)
}

/// Computes a TCP checksum including the IPv4 pseudo-header.
pub fn tcp_checksum(src_ip: [u8; 4], dst_ip: [u8; 4], tcp_segment: &[u8]) -> u16 {
    let len = tcp_segment.len() as u16;
    let sum = pseudo_header_sum(src_ip, dst_ip, IP_PROTO_TCP, len);
    checksum_finalize(checksum_sum_bytes(sum, tcp_segment))
}

/// Computes a UDP checksum including the IPv4 pseudo-header (RFC 768 maps 0 to 0xFFFF).
pub fn udp_checksum(src_ip: [u8; 4], dst_ip: [u8; 4], udp_datagram: &[u8]) -> u16 {
    let len = udp_datagram.len() as u16;
    let sum = pseudo_header_sum(src_ip, dst_ip, IP_PROTO_UDP, len);
    let csum = checksum_finalize(checksum_sum_bytes(sum, udp_datagram));
    if csum == 0 {
        0xFFFF
    } else {
        csum
    }
}

// ============================================================================
// Wisp v1 Protocol Codec and Client State
// ============================================================================

/// Wisp v1 packet type discriminators.
pub mod wisp_packet_type {
    pub const CONNECT: u8 = 0x01;
    pub const DATA: u8 = 0x02;
    pub const CONTINUE: u8 = 0x03;
    pub const CLOSE: u8 = 0x04;
}

/// Wisp v1 stream type for `CONNECT` packets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WispStreamType {
    Tcp = 0x01,
    Udp = 0x02,
}

impl WispStreamType {
    pub fn from_u8(v: u8) -> Result<Self, WispError> {
        match v {
            0x01 => Ok(Self::Tcp),
            0x02 => Ok(Self::Udp),
            other => Err(WispError::InvalidStreamType(other)),
        }
    }
}

/// Wisp v1 close reason codes.
pub mod wisp_close_reason {
    pub const UNKNOWN: u8 = 0x01;
    pub const VOLUNTARY: u8 = 0x02;
    pub const UNEXPECTED: u8 = 0x03;
    pub const SERVER_UNREACHABLE: u8 = 0x41;
    pub const CONNECTION_REFUSED: u8 = 0x42;
    pub const CONNECTION_TIMEOUT: u8 = 0x43;
    pub const BLOCKED_ADDRESS: u8 = 0x44;
    pub const THROTTLED: u8 = 0x47;
    pub const DIRECT_IP_BLOCKED: u8 = 0x48;
    pub const CLIENT_ERROR: u8 = 0x81;
}

/// Errors produced while encoding or decoding Wisp v1 binary frames.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WispError {
    PacketTooShort { expected: usize, actual: usize },
    UnknownPacketType(u8),
    InvalidStreamType(u8),
    InvalidHostnameUtf8,
}

/// A decoded Wisp v1 binary packet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WispPacket {
    Connect {
        stream_id: u32,
        stream_type: WispStreamType,
        dest_port: u16,
        hostname: String,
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
}

impl WispPacket {
    /// Encodes the Wisp v1 packet into its wire binary representation.
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Connect {
                stream_id,
                stream_type,
                dest_port,
                hostname,
            } => {
                let host_bytes = hostname.as_bytes();
                let mut out = Vec::with_capacity(8 + host_bytes.len());
                out.push(wisp_packet_type::CONNECT);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.push(*stream_type as u8);
                out.extend_from_slice(&dest_port.to_le_bytes());
                out.extend_from_slice(host_bytes);
                out
            }
            Self::Data { stream_id, payload } => {
                let mut out = Vec::with_capacity(5 + payload.len());
                out.push(wisp_packet_type::DATA);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.extend_from_slice(payload);
                out
            }
            Self::Continue {
                stream_id,
                buffer_remaining,
            } => {
                let mut out = Vec::with_capacity(9);
                out.push(wisp_packet_type::CONTINUE);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.extend_from_slice(&buffer_remaining.to_le_bytes());
                out
            }
            Self::Close { stream_id, reason } => {
                let mut out = Vec::with_capacity(6);
                out.push(wisp_packet_type::CLOSE);
                out.extend_from_slice(&stream_id.to_le_bytes());
                out.push(*reason);
                out
            }
        }
    }

    /// Decodes a Wisp v1 packet from its wire binary representation.
    pub fn decode(bytes: &[u8]) -> Result<Self, WispError> {
        if bytes.len() < 5 {
            return Err(WispError::PacketTooShort {
                expected: 5,
                actual: bytes.len(),
            });
        }
        let packet_type = bytes[0];
        let stream_id = u32::from_le_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]);
        let body = &bytes[5..];

        match packet_type {
            wisp_packet_type::CONNECT => {
                if body.len() < 3 {
                    return Err(WispError::PacketTooShort {
                        expected: 8,
                        actual: bytes.len(),
                    });
                }
                let stream_type = WispStreamType::from_u8(body[0])?;
                let dest_port = u16::from_le_bytes([body[1], body[2]]);
                let hostname = std::str::from_utf8(&body[3..])
                    .map_err(|_| WispError::InvalidHostnameUtf8)?
                    .to_string();
                Ok(Self::Connect {
                    stream_id,
                    stream_type,
                    dest_port,
                    hostname,
                })
            }
            wisp_packet_type::DATA => Ok(Self::Data {
                stream_id,
                payload: body.to_vec(),
            }),
            wisp_packet_type::CONTINUE => {
                if body.len() < 4 {
                    return Err(WispError::PacketTooShort {
                        expected: 9,
                        actual: bytes.len(),
                    });
                }
                let buffer_remaining = u32::from_le_bytes([body[0], body[1], body[2], body[3]]);
                Ok(Self::Continue {
                    stream_id,
                    buffer_remaining,
                })
            }
            wisp_packet_type::CLOSE => {
                if body.is_empty() {
                    return Err(WispError::PacketTooShort {
                        expected: 6,
                        actual: bytes.len(),
                    });
                }
                Ok(Self::Close {
                    stream_id,
                    reason: body[0],
                })
            }
            other => Err(WispError::UnknownPacketType(other)),
        }
    }
}

/// Per-stream state tracked by `WispClientState`.
#[derive(Debug, Clone)]
pub struct WispStreamState {
    pub stream_id: u32,
    pub stream_type: WispStreamType,
    pub dest_port: u16,
    pub hostname: String,
    pub send_credits: u32,
    pub closed: bool,
    pub close_reason: Option<u8>,
    pending_outbound: VecDeque<Vec<u8>>,
}

/// Events delivered from the Wisp server to the local consumer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WispEvent {
    ServerReady { initial_buffer: u32 },
    Data { stream_id: u32, payload: Vec<u8> },
    Closed { stream_id: u32, reason: u8 },
}

/// Stateful Wisp v1 client multiplexer with per-stream credit accounting
/// and `allow_direct_ip` support.
#[derive(Debug)]
pub struct WispClientState {
    pub url: String,
    pub allow_direct_ip: bool,
    pub initial_buffer_size: u32,
    next_stream_id: u32,
    streams: HashMap<u32, WispStreamState>,
    outbound_packets: VecDeque<Vec<u8>>,
    inbound_events: VecDeque<WispEvent>,
    ws_transport: Option<WsPlainTransport>,
}

impl WispClientState {
    /// Creates a new Wisp v1 client state machine.
    pub fn new(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            allow_direct_ip: true,
            initial_buffer_size: 127,
            next_stream_id: 1,
            streams: HashMap::new(),
            outbound_packets: VecDeque::new(),
            inbound_events: VecDeque::new(),
            ws_transport: None,
        }
    }

    /// Sets whether raw IPv4/IPv6 destinations are permitted in `CONNECT`.
    pub fn set_allow_direct_ip(&mut self, allow: bool) {
        self.allow_direct_ip = allow;
    }

    /// Opens a new Wisp stream and queues the `CONNECT` packet.
    /// Returns `None` if `hostname` is an IP literal and `allow_direct_ip` is false.
    pub fn open_stream(
        &mut self,
        stream_type: WispStreamType,
        hostname: impl Into<String>,
        dest_port: u16,
    ) -> Option<u32> {
        let host = hostname.into();
        if !self.allow_direct_ip && host.parse::<IpAddr>().is_ok() {
            return None;
        }
        let stream_id = self.next_stream_id;
        self.next_stream_id = self.next_stream_id.wrapping_add(1).max(1);

        let pkt = WispPacket::Connect {
            stream_id,
            stream_type,
            dest_port,
            hostname: host.clone(),
        };
        self.outbound_packets.push_back(pkt.encode());

        self.streams.insert(
            stream_id,
            WispStreamState {
                stream_id,
                stream_type,
                dest_port,
                hostname: host,
                send_credits: self.initial_buffer_size,
                closed: false,
                close_reason: None,
                pending_outbound: VecDeque::new(),
            },
        );
        Some(stream_id)
    }

    /// Queues a `DATA` payload on a Wisp stream, respecting flow-control credits
    /// for TCP streams (UDP streams do not consume server `CONTINUE` credits).
    pub fn send_data(&mut self, stream_id: u32, payload: Vec<u8>) -> bool {
        let Some(stream) = self.streams.get_mut(&stream_id) else {
            return false;
        };
        if stream.closed {
            return false;
        }
        if stream.stream_type == WispStreamType::Udp {
            let pkt = WispPacket::Data { stream_id, payload };
            self.outbound_packets.push_back(pkt.encode());
            return true;
        }
        if stream.send_credits > 0 && stream.pending_outbound.is_empty() {
            stream.send_credits -= 1;
            let pkt = WispPacket::Data { stream_id, payload };
            self.outbound_packets.push_back(pkt.encode());
        } else {
            stream.pending_outbound.push_back(payload);
        }
        true
    }

    /// Closes a Wisp stream and emits a `CLOSE` packet.
    pub fn close_stream(&mut self, stream_id: u32, reason: u8) {
        if let Some(stream) = self.streams.get_mut(&stream_id) {
            if !stream.closed {
                stream.closed = true;
                stream.close_reason = Some(reason);
                stream.pending_outbound.clear();
                let pkt = WispPacket::Close { stream_id, reason };
                self.outbound_packets.push_back(pkt.encode());
            }
        }
    }

    /// Processes a raw binary Wisp v1 packet received from the relay server.
    pub fn on_server_packet(&mut self, raw: &[u8]) -> Result<(), WispError> {
        let pkt = WispPacket::decode(raw)?;
        match pkt {
            WispPacket::Continue {
                stream_id: 0,
                buffer_remaining,
            } => {
                self.initial_buffer_size = buffer_remaining;
                self.inbound_events.push_back(WispEvent::ServerReady {
                    initial_buffer: buffer_remaining,
                });
            }
            WispPacket::Continue {
                stream_id,
                buffer_remaining,
            } => {
                if let Some(stream) = self.streams.get_mut(&stream_id) {
                    stream.send_credits = buffer_remaining;
                    while stream.send_credits > 0 {
                        let Some(payload) = stream.pending_outbound.pop_front() else {
                            break;
                        };
                        stream.send_credits -= 1;
                        let out = WispPacket::Data { stream_id, payload };
                        self.outbound_packets.push_back(out.encode());
                    }
                }
            }
            WispPacket::Data { stream_id, payload } => {
                self.inbound_events
                    .push_back(WispEvent::Data { stream_id, payload });
            }
            WispPacket::Close { stream_id, reason } => {
                if let Some(stream) = self.streams.get_mut(&stream_id) {
                    stream.closed = true;
                    stream.close_reason = Some(reason);
                    stream.pending_outbound.clear();
                }
                self.inbound_events
                    .push_back(WispEvent::Closed { stream_id, reason });
            }
            WispPacket::Connect { .. } => {
                // Servers do not initiate CONNECT in Wisp v1; ignore safely.
            }
        }
        Ok(())
    }

    /// Returns stream state for inspection.
    pub fn stream(&self, stream_id: u32) -> Option<&WispStreamState> {
        self.streams.get(&stream_id)
    }

    /// Drains encoded Wisp packets waiting to be sent to the relay.
    pub fn drain_outbound_packets(&mut self) -> Vec<Vec<u8>> {
        self.outbound_packets.drain(..).collect()
    }

    /// Drains inbound events received from the relay.
    pub fn drain_events(&mut self) -> Vec<WispEvent> {
        self.inbound_events.drain(..).collect()
    }

    /// Attempts to connect a plain `ws://` transport if configured and not yet connected.
    pub fn poll_transport(&mut self) {
        if self.ws_transport.is_none() && self.url.starts_with("ws://") {
            if let Ok(tr) = WsPlainTransport::connect(&self.url) {
                self.ws_transport = Some(tr);
            }
        }
        if let Some(tr) = self.ws_transport.as_mut() {
            while let Some(pkt) = self.outbound_packets.pop_front() {
                if tr.send_binary(&pkt).is_err() {
                    self.ws_transport = None;
                    return;
                }
            }
            let frames = tr.poll_binary_frames();
            for frame in frames {
                let _ = self.on_server_packet(&frame);
            }
        }
    }
}

/// Minimal RFC 6455 client-side plain WebSocket (`ws://`) transport using `std::net::TcpStream`.
#[derive(Debug)]
struct WsPlainTransport {
    stream: TcpStream,
    rx_buf: Vec<u8>,
    mask_seed: u32,
}

impl WsPlainTransport {
    fn connect(url: &str) -> std::io::Result<Self> {
        let rest = url
            .strip_prefix("ws://")
            .ok_or_else(|| std::io::Error::new(ErrorKind::InvalidInput, "expected ws:// URL"))?;
        let (host_port, path) = match rest.find('/') {
            Some(idx) => (&rest[..idx], &rest[idx..]),
            None => (rest, "/"),
        };
        let addr = if host_port.contains(':') {
            host_port.to_string()
        } else {
            format!("{host_port}:80")
        };
        let mut stream = TcpStream::connect(&addr)?;
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        stream.set_write_timeout(Some(Duration::from_secs(3)))?;

        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: {host_port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(req.as_bytes())?;

        let mut resp = Vec::new();
        let mut tmp = [0u8; 512];
        loop {
            let n = stream.read(&mut tmp)?;
            if n == 0 {
                return Err(std::io::Error::new(ErrorKind::UnexpectedEof, "WS handshake EOF"));
            }
            resp.extend_from_slice(&tmp[..n]);
            if let Some(pos) = find_subslice(&resp, b"\r\n\r\n") {
                let header = &resp[..pos];
                if !header.starts_with(b"HTTP/1.1 101") {
                    return Err(std::io::Error::new(
                        ErrorKind::ConnectionRefused,
                        "WS upgrade rejected",
                    ));
                }
                let leftover = resp[pos + 4..].to_vec();
                stream.set_nonblocking(true)?;
                return Ok(Self {
                    stream,
                    rx_buf: leftover,
                    mask_seed: 0x5649_4245,
                });
            }
            if resp.len() > 8192 {
                return Err(std::io::Error::new(ErrorKind::InvalidData, "WS header too large"));
            }
        }
    }

    fn send_binary(&mut self, payload: &[u8]) -> std::io::Result<()> {
        self.mask_seed = self.mask_seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let mask = self.mask_seed.to_be_bytes();

        let mut frame = Vec::with_capacity(14 + payload.len());
        frame.push(0x82); // FIN + Binary opcode
        let len = payload.len();
        if len < 126 {
            frame.push(0x80 | (len as u8));
        } else if len <= u16::MAX as usize {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(len as u64).to_be_bytes());
        }
        frame.extend_from_slice(&mask);
        for (i, &b) in payload.iter().enumerate() {
            frame.push(b ^ mask[i & 3]);
        }
        self.stream.write_all(&frame)
    }

    fn poll_binary_frames(&mut self) -> Vec<Vec<u8>> {
        let mut tmp = [0u8; 4096];
        loop {
            match self.stream.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => self.rx_buf.extend_from_slice(&tmp[..n]),
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                Err(_) => break,
            }
        }

        let mut out = Vec::new();
        loop {
            if self.rx_buf.len() < 2 {
                break;
            }
            let opcode = self.rx_buf[0] & 0x0F;
            let masked = (self.rx_buf[1] & 0x80) != 0;
            let mut len = (self.rx_buf[1] & 0x7F) as usize;
            let mut offset = 2usize;

            if len == 126 {
                if self.rx_buf.len() < 4 {
                    break;
                }
                len = u16::from_be_bytes([self.rx_buf[2], self.rx_buf[3]]) as usize;
                offset = 4;
            } else if len == 127 {
                if self.rx_buf.len() < 10 {
                    break;
                }
                len = u64::from_be_bytes([
                    self.rx_buf[2],
                    self.rx_buf[3],
                    self.rx_buf[4],
                    self.rx_buf[5],
                    self.rx_buf[6],
                    self.rx_buf[7],
                    self.rx_buf[8],
                    self.rx_buf[9],
                ]) as usize;
                offset = 10;
            }

            let mask_len = if masked { 4 } else { 0 };
            if self.rx_buf.len() < offset + mask_len + len {
                break;
            }
            let mask = if masked {
                [
                    self.rx_buf[offset],
                    self.rx_buf[offset + 1],
                    self.rx_buf[offset + 2],
                    self.rx_buf[offset + 3],
                ]
            } else {
                [0; 4]
            };
            let payload_start = offset + mask_len;
            let mut payload = self.rx_buf[payload_start..payload_start + len].to_vec();
            if masked {
                for (i, b) in payload.iter_mut().enumerate() {
                    *b ^= mask[i & 3];
                }
            }
            self.rx_buf.drain(..payload_start + len);
            if opcode == 0x02 {
                out.push(payload);
            }
        }
        out
    }
}

// ============================================================================
// Legacy IE HTTP/HTTPS Downgrade and Rewrite Proxy (LegacyIeHttpBridge)
// ============================================================================

/// Parsed HTTP/1.0 or HTTP/1.1 request from a guest browser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHttpRequest {
    pub method: String,
    pub path: String,
    pub version: String,
    pub host: String,
    pub user_agent: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Parsed HTTP response ready for rewriting and delivery to a legacy guest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHttpResponse {
    pub status_code: u16,
    pub reason: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// HTTP/HTTPS downgrade and HTML rewrite bridge for legacy Internet Explorer
/// (Windows NT 4.0 / 95 / 98 / 2000 / XP IE 2.0 through IE 6.0).
#[derive(Debug, Clone)]
pub struct LegacyIeHttpBridge {
    /// Whether the bridge may perform live host HTTP/HTTPS fetches.
    pub allow_host_fetch: bool,
    /// Timeout for upstream fetches.
    pub fetch_timeout_secs: u64,
}

impl Default for LegacyIeHttpBridge {
    fn default() -> Self {
        Self {
            allow_host_fetch: true,
            fetch_timeout_secs: 10,
        }
    }
}

impl LegacyIeHttpBridge {
    /// Creates a new `LegacyIeHttpBridge`.
    pub fn new(allow_host_fetch: bool) -> Self {
        Self {
            allow_host_fetch,
            fetch_timeout_secs: 10,
        }
    }

    /// Returns true if the request buffer begins with a known HTTP/1.x method.
    pub fn looks_like_http_request(buf: &[u8]) -> bool {
        buf.starts_with(b"GET ")
            || buf.starts_with(b"POST ")
            || buf.starts_with(b"HEAD ")
            || buf.starts_with(b"PUT ")
            || buf.starts_with(b"DELETE ")
            || buf.starts_with(b"OPTIONS ")
    }

    /// Parses a complete HTTP/1.x request from `buf`, returning `None` if headers
    /// or `Content-Length` body are still incomplete.
    pub fn parse_request(buf: &[u8]) -> Option<ParsedHttpRequest> {
        let header_end = find_subslice(buf, b"\r\n\r\n")?;
        let header_str = std::str::from_utf8(&buf[..header_end]).ok()?;
        let mut lines = header_str.split("\r\n");
        let req_line = lines.next()?;
        let mut parts = req_line.split_whitespace();
        let method = parts.next()?.to_string();
        let path = parts.next()?.to_string();
        let version = parts.next().unwrap_or("HTTP/1.0").to_string();

        let mut headers = Vec::new();
        let mut host = String::new();
        let mut user_agent = String::new();
        let mut content_length: usize = 0;

        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim().to_string();
                let val = v.trim().to_string();
                if key.eq_ignore_ascii_case("host") {
                    host = val.clone();
                } else if key.eq_ignore_ascii_case("user-agent") {
                    user_agent = val.clone();
                } else if key.eq_ignore_ascii_case("content-length") {
                    content_length = val.parse::<usize>().unwrap_or(0);
                }
                headers.push((key, val));
            }
        }

        let body_start = header_end + 4;
        if buf.len() < body_start + content_length {
            return None;
        }
        let body = buf[body_start..body_start + content_length].to_vec();

        Some(ParsedHttpRequest {
            method,
            path,
            version,
            host,
            user_agent,
            headers,
            body,
        })
    }

    /// Parses a raw HTTP response into status, headers, and de-chunked body.
    pub fn parse_response(raw: &[u8]) -> Option<ParsedHttpResponse> {
        let header_end = find_subslice(raw, b"\r\n\r\n")?;
        let header_str = String::from_utf8_lossy(&raw[..header_end]);
        let mut lines = header_str.split("\r\n");
        let status_line = lines.next()?;
        let mut parts = status_line.splitn(3, ' ');
        let _ver = parts.next()?;
        let status_code = parts.next()?.parse::<u16>().ok()?;
        let reason = parts.next().unwrap_or("OK").to_string();

        let mut headers = Vec::new();
        let mut is_chunked = false;
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim().to_string();
                let val = v.trim().to_string();
                if key.eq_ignore_ascii_case("transfer-encoding")
                    && val.to_ascii_lowercase().contains("chunked")
                {
                    is_chunked = true;
                }
                headers.push((key, val));
            }
        }

        let raw_body = &raw[header_end + 4..];
        let body = if is_chunked {
            decode_chunked_body(raw_body)
        } else {
            raw_body.to_vec()
        };

        Some(ParsedHttpResponse {
            status_code,
            reason,
            headers,
            body,
        })
    }

    /// Detects legacy Internet Explorer user agents (`MSIE 2.0` through `MSIE 6.0`).
    pub fn is_legacy_ie_user_agent(ua: &str) -> bool {
        let lower = ua.to_ascii_lowercase();
        for major in 2..=6 {
            let needle = format!("msie {major}.");
            if lower.contains(&needle) {
                return true;
            }
        }
        lower.contains("msie 2")
            || lower.contains("msie 3")
            || lower.contains("msie 4")
            || lower.contains("msie 5")
            || lower.contains("msie 6")
    }

    /// Detects whether a response is a redirect (`301`/`302`/`303`/`307`/`308`) to `https://`.
    pub fn extract_https_redirect(resp: &ParsedHttpResponse) -> Option<String> {
        if !matches!(resp.status_code, 301 | 302 | 303 | 307 | 308) {
            return None;
        }
        for (k, v) in &resp.headers {
            if k.eq_ignore_ascii_case("location") && v.to_ascii_lowercase().starts_with("https://")
            {
                return Some(v.clone());
            }
        }
        None
    }

    /// Detects whether a host is Google (`google.com` or `*.google.com`).
    pub fn is_google_host(host: &str) -> bool {
        let h = host.split(':').next().unwrap_or(host).to_ascii_lowercase();
        h == "google.com" || h == "www.google.com" || h.ends_with(".google.com")
    }

    /// Rewrites an HTTP response for legacy IE compatibility:
    /// - Strips `Strict-Transport-Security`, `Upgrade-Insecure-Requests`, CSP,
    ///   `Alt-Svc`, `Transfer-Encoding`, and `Content-Encoding` (when rewritten).
    /// - Rewrites `Location: https://...` back to `http://...`.
    /// - Rewrites `https://` URLs in HTML/CSS content back to `http://`.
    /// - Emits clean `HTTP/1.0` with exact `Content-Length` and `Connection: close`.
    pub fn rewrite_response_for_ie(resp: &ParsedHttpResponse) -> Vec<u8> {
        let mut is_html = false;
        let mut filtered_headers: Vec<(String, String)> = Vec::new();

        for (k, v) in &resp.headers {
            if k.eq_ignore_ascii_case("strict-transport-security")
                || k.eq_ignore_ascii_case("upgrade-insecure-requests")
                || k.eq_ignore_ascii_case("content-security-policy")
                || k.eq_ignore_ascii_case("content-security-policy-report-only")
                || k.eq_ignore_ascii_case("x-content-type-options")
                || k.eq_ignore_ascii_case("cross-origin-opener-policy")
                || k.eq_ignore_ascii_case("cross-origin-embedder-policy")
                || k.eq_ignore_ascii_case("alt-svc")
                || k.eq_ignore_ascii_case("transfer-encoding")
                || k.eq_ignore_ascii_case("content-length")
                || k.eq_ignore_ascii_case("connection")
            {
                continue;
            }
            if k.eq_ignore_ascii_case("content-type") {
                let low = v.to_ascii_lowercase();
                if low.contains("text/html") || low.contains("text/css") {
                    is_html = true;
                }
            }
            if k.eq_ignore_ascii_case("location") {
                let rewritten = rewrite_https_urls_to_http(v);
                filtered_headers.push((k.clone(), rewritten));
                continue;
            }
            filtered_headers.push((k.clone(), v.clone()));
        }

        let body = if is_html {
            let text = String::from_utf8_lossy(&resp.body);
            rewrite_html_for_legacy_ie(&text).into_bytes()
        } else {
            resp.body.clone()
        };

        let mut out = Vec::with_capacity(256 + body.len());
        let status_line = format!("HTTP/1.0 {} {}\r\n", resp.status_code, resp.reason);
        out.extend_from_slice(status_line.as_bytes());
        for (k, v) in filtered_headers {
            out.extend_from_slice(k.as_bytes());
            out.extend_from_slice(b": ");
            out.extend_from_slice(v.as_bytes());
            out.extend_from_slice(b"\r\n");
        }
        out.extend_from_slice(format!("Content-Length: {}\r\n", body.len()).as_bytes());
        out.extend_from_slice(b"Connection: close\r\n\r\n");
        out.extend_from_slice(&body);
        out
    }

    /// Generates a clean HTML 4.01 page for `google.com` when a legacy IE browser
    /// receives a JS-only, consent-walled, or unreachable modern Google response.
    pub fn google_legacy_ie_fallback(req: &ParsedHttpRequest) -> ParsedHttpResponse {
        let query = extract_query_param(&req.path, "q").unwrap_or_default();
        let body = if query.is_empty() {
            concat!(
                "<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01 Transitional//EN\">\n",
                "<html><head><title>Google</title></head>\n",
                "<body bgcolor=\"#FFFFFF\" text=\"#000000\" link=\"#0000CC\" vlink=\"#551A8B\">\n",
                "<center><br><br>\n",
                "<font face=\"Times New Roman, serif\" size=\"7\">",
                "<font color=\"#1849C6\">G</font>",
                "<font color=\"#D62408\">o</font>",
                "<font color=\"#E7B400\">o</font>",
                "<font color=\"#1849C6\">g</font>",
                "<font color=\"#009933\">l</font>",
                "<font color=\"#D62408\">e</font>",
                "</font><br><br>\n",
                "<form action=\"http://www.google.com/search\" method=\"GET\">\n",
                "<input type=\"text\" name=\"q\" size=\"55\" value=\"\"><br><br>\n",
                "<input type=\"submit\" value=\"Google Search\">\n",
                "<input type=\"submit\" name=\"btnI\" value=\"I'm Feeling Lucky\">\n",
                "</form>\n",
                "<br><font size=\"-1\" face=\"Arial, sans-serif\">",
                "vibeOS Legacy IE HTTP Bridge</font>\n",
                "</center></body></html>\n"
            )
            .to_string()
        } else {
            let escaped = html_escape(&query);
            format!(
                "<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01 Transitional//EN\">\n\
                 <html><head><title>{escaped} - Google Search</title></head>\n\
                 <body bgcolor=\"#FFFFFF\" text=\"#000000\" link=\"#0000CC\" vlink=\"#551A8B\">\n\
                 <form action=\"http://www.google.com/search\" method=\"GET\">\n\
                 <b>Google</b> <input type=\"text\" name=\"q\" size=\"42\" value=\"{escaped}\">\n\
                 <input type=\"submit\" value=\"Search\">\n\
                 </form><hr noshade size=\"1\">\n\
                 <p><font face=\"Arial, sans-serif\" size=\"-1\">\
                 Legacy IE HTTP bridge search view for <b>{escaped}</b>.</font></p>\n\
                 </body></html>\n"
            )
        };

        ParsedHttpResponse {
            status_code: 200,
            reason: "OK".to_string(),
            headers: vec![("Content-Type".to_string(), "text/html; charset=ISO-8859-1".to_string())],
            body: body.into_bytes(),
        }
    }

    /// Handles a guest HTTP/1.x request end-to-end:
    /// 1. Attempts plain HTTP fetch to `remote_ip:80` (or Host header).
    /// 2. If the server responds with `301`/`302` to `https://...`, follows the
    ///    HTTPS redirect transparently using host TLS (`curl` with strict timeouts).
    /// 3. If the target is `google.com` and the guest is legacy IE receiving a
    ///    JS-only / unreadable page (or fetch failed), returns the clean legacy IE HTML page.
    /// 4. Rewrites headers and HTML `https://` links back to `http://`.
    pub fn handle_request(&self, req: &ParsedHttpRequest, remote_ip: [u8; 4]) -> Vec<u8> {
        let host = if !req.host.is_empty() {
            req.host.clone()
        } else {
            Ipv4Addr::from(remote_ip).to_string()
        };
        let is_legacy_ie = Self::is_legacy_ie_user_agent(&req.user_agent);
        let is_google = Self::is_google_host(&host);

        if !self.allow_host_fetch {
            let fallback = if is_google {
                Self::google_legacy_ie_fallback(req)
            } else {
                ParsedHttpResponse {
                    status_code: 503,
                    reason: "Service Unavailable".to_string(),
                    headers: vec![("Content-Type".to_string(), "text/html".to_string())],
                    body: b"<html><body><h1>503 Host Network Disabled</h1></body></html>".to_vec(),
                }
            };
            return Self::rewrite_response_for_ie(&fallback);
        }

        let initial_url = if req.path.starts_with("http://") || req.path.starts_with("https://") {
            req.path.clone()
        } else {
            format!("http://{host}{}", req.path)
        };

        // First try plain HTTP directly over TCP.
        let mut resp_opt = self.fetch_plain_http(remote_ip, req);

        // If plain HTTP redirected to HTTPS, transparently follow via host TLS.
        if let Some(ref resp) = resp_opt {
            if let Some(https_loc) = Self::extract_https_redirect(resp) {
                if let Some(tls_resp) = self.fetch_via_host_tls(&https_loc, req) {
                    resp_opt = Some(tls_resp);
                }
            }
        } else {
            // Plain HTTP failed; try HTTPS directly via host TLS.
            let https_url = initial_url.replacen("http://", "https://", 1);
            resp_opt = self.fetch_via_host_tls(&https_url, req);
        }

        let final_resp = match resp_opt {
            Some(resp) => {
                if is_google && is_legacy_ie && looks_like_js_only_google_page(&resp.body) {
                    Self::google_legacy_ie_fallback(req)
                } else {
                    resp
                }
            }
            None => {
                if is_google {
                    Self::google_legacy_ie_fallback(req)
                } else {
                    ParsedHttpResponse {
                        status_code: 502,
                        reason: "Bad Gateway".to_string(),
                        headers: vec![("Content-Type".to_string(), "text/html".to_string())],
                        body: format!(
                            "<html><body><h1>502 Bad Gateway</h1><p>Could not reach {}</p></body></html>",
                            html_escape(&host)
                        )
                        .into_bytes(),
                    }
                }
            }
        };

        Self::rewrite_response_for_ie(&final_resp)
    }

    fn fetch_plain_http(
        &self,
        remote_ip: [u8; 4],
        req: &ParsedHttpRequest,
    ) -> Option<ParsedHttpResponse> {
        let addr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::from(remote_ip), 80));
        let mut stream =
            TcpStream::connect_timeout(&addr, Duration::from_secs(self.fetch_timeout_secs)).ok()?;
        let _ = stream.set_read_timeout(Some(Duration::from_secs(self.fetch_timeout_secs)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(self.fetch_timeout_secs)));

        let mut wire = format!("{} {} HTTP/1.1\r\n", req.method, req.path);
        if !req.host.is_empty() {
            wire.push_str(&format!("Host: {}\r\n", req.host));
        }
        wire.push_str("Accept-Encoding: identity\r\n");
        wire.push_str("Connection: close\r\n");
        for (k, v) in &req.headers {
            if k.eq_ignore_ascii_case("host")
                || k.eq_ignore_ascii_case("connection")
                || k.eq_ignore_ascii_case("accept-encoding")
                || k.eq_ignore_ascii_case("proxy-connection")
            {
                continue;
            }
            wire.push_str(&format!("{k}: {v}\r\n"));
        }
        wire.push_str("\r\n");
        stream.write_all(wire.as_bytes()).ok()?;
        if !req.body.is_empty() {
            stream.write_all(&req.body).ok()?;
        }

        let mut raw = Vec::new();
        let mut buf = [0u8; 65536];
        loop {
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    raw.extend_from_slice(&buf[..n]);
                    if raw.len() > MAX_HTTP_RESPONSE_BYTES {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        Self::parse_response(&raw)
    }

    fn fetch_via_host_tls(
        &self,
        url: &str,
        req: &ParsedHttpRequest,
    ) -> Option<ParsedHttpResponse> {
        let mut cmd = Command::new("curl");
        cmd.arg("-sS")
            .arg("-i")
            .arg("-L")
            .arg("--max-redirs")
            .arg("5")
            .arg("--max-time")
            .arg(self.fetch_timeout_secs.to_string())
            .arg("--http1.1")
            .arg("-X")
            .arg(&req.method);

        if !req.user_agent.is_empty() {
            cmd.arg("-A").arg(&req.user_agent);
        }
        if !req.body.is_empty() {
            cmd.arg("--data-binary")
                .arg(String::from_utf8_lossy(&req.body).as_ref());
        }
        cmd.arg(url);

        let output = cmd.output().ok()?;
        if !output.status.success() || output.stdout.is_empty() {
            return None;
        }
        // When curl follows redirects with `-i -L`, multiple HTTP response blocks
        // may be concatenated; parse the final response block.
        parse_last_http_response(&output.stdout)
    }
}

fn parse_last_http_response(raw: &[u8]) -> Option<ParsedHttpResponse> {
    let mut offset = 0usize;
    let mut last_start = 0usize;
    while offset < raw.len() {
        if raw[offset..].starts_with(b"HTTP/") {
            last_start = offset;
            if let Some(end) = find_subslice(&raw[offset..], b"\r\n\r\n") {
                let next = offset + end + 4;
                if next < raw.len() && raw[next..].starts_with(b"HTTP/") {
                    offset = next;
                    continue;
                }
            }
            break;
        }
        offset += 1;
    }
    LegacyIeHttpBridge::parse_response(&raw[last_start..])
}

fn looks_like_js_only_google_page(body: &[u8]) -> bool {
    let text = String::from_utf8_lossy(body);
    let lower = text.to_ascii_lowercase();
    if lower.contains("enablejs")
        || lower.contains("consent.google.com")
        || lower.contains("please click here if you are not redirected")
        || lower.contains("javascript is required")
    {
        return true;
    }
    // Modern Google homepages without a classic form input are unusable in IE 2-6.
    !lower.contains("<input") && lower.contains("<script")
}

/// Rewrites `https://` URLs to `http://` (case-insensitive scheme match).
pub fn rewrite_https_urls_to_http(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if i + 8 <= bytes.len() && bytes[i..i + 8].eq_ignore_ascii_case(b"https://") {
            out.push_str("http://");
            i += 8;
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// Rewrites HTML content so legacy IE can render pages and submit forms over HTTP.
pub fn rewrite_html_for_legacy_ie(html: &str) -> String {
    let downgraded = rewrite_https_urls_to_http(html);
    // Strip meta CSP tags that break inline scripts/styles or form actions in old IE.
    let mut result = String::with_capacity(downgraded.len());
    let mut rest = downgraded.as_str();
    while let Some(meta_idx) = find_ascii_case_insensitive(rest, "<meta") {
        result.push_str(&rest[..meta_idx]);
        let after = &rest[meta_idx..];
        if let Some(end_idx) = after.find('>') {
            let tag = &after[..=end_idx];
            let tag_lower = tag.to_ascii_lowercase();
            if tag_lower.contains("content-security-policy")
                || tag_lower.contains("upgrade-insecure-requests")
            {
                // Drop this meta tag.
            } else {
                result.push_str(tag);
            }
            rest = &after[end_idx + 1..];
        } else {
            result.push_str(after);
            rest = "";
        }
    }
    result.push_str(rest);
    result
}

fn decode_chunked_body(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let Some(crlf) = find_subslice(&raw[pos..], b"\r\n") else {
            break;
        };
        let size_line = std::str::from_utf8(&raw[pos..pos + crlf]).unwrap_or("");
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let Ok(chunk_len) = usize::from_str_radix(size_hex, 16) else {
            break;
        };
        pos += crlf + 2;
        if chunk_len == 0 {
            break;
        }
        let end = (pos + chunk_len).min(raw.len());
        out.extend_from_slice(&raw[pos..end]);
        pos = end;
        if pos + 2 <= raw.len() && &raw[pos..pos + 2] == b"\r\n" {
            pos += 2;
        }
    }
    out
}

fn extract_query_param(path: &str, key: &str) -> Option<String> {
    let query = path.split_once('?')?.1;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k == key {
            return Some(url_decode(v));
        }
    }
    None
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                    out.push((h << 4) | l);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn find_ascii_case_insensitive(haystack: &str, needle: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || n.len() > h.len() {
        return None;
    }
    h.windows(n.len()).position(|w| w.eq_ignore_ascii_case(n))
}

// ============================================================================
// VirtualBox-Style Userspace NAT Stack (SlirpNatStack)
// ============================================================================

/// Configuration for the VirtualBox-style `10.0.2.0/24` NAT network.
#[derive(Debug, Clone)]
pub struct SlirpConfig {
    pub gateway_ip: [u8; 4],
    pub dns_ip: [u8; 4],
    pub guest_ip: [u8; 4],
    pub subnet_mask: [u8; 4],
    pub gateway_mac: [u8; 6],
    pub guest_mac: [u8; 6],
    pub dhcp_lease_secs: u32,
    pub legacy_ie_bridge_enabled: bool,
    pub allow_host_io: bool,
}

impl Default for SlirpConfig {
    fn default() -> Self {
        Self {
            gateway_ip: DEFAULT_GATEWAY_IP,
            dns_ip: DEFAULT_DNS_IP,
            guest_ip: DEFAULT_GUEST_IP,
            subnet_mask: DEFAULT_SUBNET_MASK,
            gateway_mac: DEFAULT_GATEWAY_MAC,
            guest_mac: DEFAULT_GUEST_MAC,
            dhcp_lease_secs: DEFAULT_DHCP_LEASE_SECS,
            legacy_ie_bridge_enabled: true,
            allow_host_io: true,
        }
    }
}

/// Diagnostic counters for `SlirpNatStack`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct NatStats {
    pub rx_frames: u64,
    pub tx_frames: u64,
    pub arp_replies: u64,
    pub dhcp_offers: u64,
    pub dhcp_acks: u64,
    pub dns_queries: u64,
    pub icmp_replies: u64,
    pub tcp_connections: u64,
    pub udp_flows: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct FlowKey {
    guest_ip: [u8; 4],
    guest_port: u16,
    remote_ip: [u8; 4],
    remote_port: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TcpConnState {
    SynReceived,
    Established,
    FinWait,
    Closed,
}

#[derive(Debug)]
enum TcpBackend {
    HostStream(TcpStream),
    HttpBridge {
        req_buf: Vec<u8>,
        responded: bool,
    },
    WispStream {
        stream_id: u32,
    },
    OfflineLoopback,
}

#[derive(Debug)]
struct TcpFlow {
    state: TcpConnState,
    guest_next_seq: u32,
    host_seq: u32,
    guest_window: u32,
    guest_wscale: u8,
    mss: u16,
    backend: TcpBackend,
    pending_to_guest: VecDeque<u8>,
    close_after_drain: bool,
}

#[derive(Debug)]
enum UdpBackend {
    HostSocket(UdpSocket),
    WispStream { stream_id: u32 },
    Offline,
}

#[derive(Debug)]
struct UdpFlow {
    backend: UdpBackend,
    last_active: Instant,
}

#[derive(Debug, Clone)]
struct DnsCacheEntry {
    ip: [u8; 4],
    expires_at: Instant,
}

// ============================================================================
// Shared Wisp VLAN Hub (10.0.2.15..=10.0.2.254 peer switching & host routing)
// ============================================================================

/// A registered guest entry on the local Wisp VLAN (`10.0.2.0/24`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VlanPeerInfo {
    pub id: u32,
    pub name: String,
    pub ip: [u8; 4],
    pub mac: [u8; 6],
}

#[derive(Debug)]
struct VlanPeer {
    id: u32,
    name: String,
    ip: [u8; 4],
    mac: [u8; 6],
    rx: VecDeque<Vec<u8>>,
}

#[derive(Debug, Default)]
struct WispVlanHub {
    next_id: u32,
    peers: Vec<VlanPeer>,
}

const VLAN_MAX_PEER_RX: usize = 256;

fn mac_for_vlan_octet(octet: u8) -> [u8; 6] {
    // Preserve the historic 52:54:00:12:34:56 MAC for the primary 10.0.2.15 lease so
    // existing guest snapshots keep working without re-learning their MAC.
    if octet == DEFAULT_GUEST_IP[3] {
        DEFAULT_GUEST_MAC
    } else {
        [0x52, 0x54, 0x00, 0x12, 0x34, octet]
    }
}

impl WispVlanHub {
    fn register(&mut self, preferred_name: Option<&str>, preferred_ip: Option<[u8; 4]>) -> VlanPeerInfo {
        self.next_id = self.next_id.wrapping_add(1).max(1);
        let id = self.next_id;

        let chosen_ip = preferred_ip
            .filter(|ip| ip[0] == 10 && ip[1] == 0 && ip[2] == 2 && ip[3] >= 15 && ip[3] <= 254)
            .filter(|ip| !self.peers.iter().any(|p| p.ip == *ip))
            .unwrap_or_else(|| {
                for octet in 15u8..=254u8 {
                    let cand = [10, 0, 2, octet];
                    if !self.peers.iter().any(|p| p.ip == cand) {
                        return cand;
                    }
                }
                DEFAULT_GUEST_IP
            });

        let mac = mac_for_vlan_octet(chosen_ip[3]);
        let name = preferred_name
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("guest-{}", chosen_ip[3]));

        let info = VlanPeerInfo {
            id,
            name: name.clone(),
            ip: chosen_ip,
            mac,
        };
        self.peers.push(VlanPeer {
            id,
            name,
            ip: chosen_ip,
            mac,
            rx: VecDeque::new(),
        });
        info
    }

    fn unregister(&mut self, id: u32) {
        self.peers.retain(|p| p.id != id);
    }

    fn lookup_by_ip(&self, ip: [u8; 4]) -> Option<VlanPeerInfo> {
        self.peers
            .iter()
            .find(|p| p.ip == ip)
            .map(|p| VlanPeerInfo {
                id: p.id,
                name: p.name.clone(),
                ip: p.ip,
                mac: p.mac,
            })
    }

    fn lookup_by_name(&self, name: &str) -> Option<VlanPeerInfo> {
        let key = name.trim_end_matches('.').to_ascii_lowercase();
        let short = key.strip_suffix(".wisp").unwrap_or(&key);
        self.peers
            .iter()
            .find(|p| p.name == short || format!("{}.wisp", p.name) == key)
            .map(|p| VlanPeerInfo {
                id: p.id,
                name: p.name.clone(),
                ip: p.ip,
                mac: p.mac,
            })
    }

    fn deliver_unicast(&mut self, sender_id: u32, dst_ip: Option<[u8; 4]>, dst_mac: [u8; 6], frame: &[u8]) -> bool {
        let Some(peer) = self.peers.iter_mut().find(|p| {
            p.id != sender_id && (dst_ip == Some(p.ip) || p.mac == dst_mac)
        }) else {
            return false;
        };
        if peer.rx.len() >= VLAN_MAX_PEER_RX {
            peer.rx.pop_front();
        }
        peer.rx.push_back(frame.to_vec());
        true
    }

    fn deliver_broadcast(&mut self, sender_id: u32, frame: &[u8]) {
        for peer in self.peers.iter_mut() {
            if peer.id == sender_id {
                continue;
            }
            if peer.rx.len() >= VLAN_MAX_PEER_RX {
                peer.rx.pop_front();
            }
            peer.rx.push_back(frame.to_vec());
        }
    }

    fn drain_rx(&mut self, id: u32) -> Vec<Vec<u8>> {
        let Some(peer) = self.peers.iter_mut().find(|p| p.id == id) else {
            return Vec::new();
        };
        peer.rx.drain(..).collect()
    }
}

fn vlan_hub() -> &'static Mutex<WispVlanHub> {
    static HUB: OnceLock<Mutex<WispVlanHub>> = OnceLock::new();
    HUB.get_or_init(|| Mutex::new(WispVlanHub::default()))
}

#[derive(Debug)]
struct VlanLease {
    info: VlanPeerInfo,
}

impl Drop for VlanLease {
    fn drop(&mut self) {
        if let Ok(mut hub) = vlan_hub().lock() {
            hub.unregister(self.info.id);
        }
    }
}

/// Complete VirtualBox-style userspace Ethernet/IPv4/ARP/DHCP/DNS/ICMP/TCP/UDP NAT stack.
#[derive(Debug)]
pub struct SlirpNatStack {
    mode: NetBackendMode,
    config: SlirpConfig,
    stats: NatStats,
    tx_queue: VecDeque<Vec<u8>>,
    ip_ident: u16,
    isn_counter: u32,
    dns_cache: HashMap<String, DnsCacheEntry>,
    reverse_dns: HashMap<[u8; 4], String>,
    tcp_flows: HashMap<FlowKey, TcpFlow>,
    udp_flows: HashMap<FlowKey, UdpFlow>,
    ie_bridge: LegacyIeHttpBridge,
    wisp_client: Option<WispClientState>,
    wisp_tcp_streams: HashMap<u32, FlowKey>,
    wisp_udp_streams: HashMap<u32, FlowKey>,
    vlan_lease: Option<VlanLease>,
    guest_name: Option<String>,
}

impl Default for SlirpNatStack {
    fn default() -> Self {
        Self::new(NetBackendMode::default())
    }
}

impl SlirpNatStack {
    /// Creates a new NAT stack with the given backend mode and default VirtualBox `10.0.2.0/24` layout.
    pub fn new(mode: NetBackendMode) -> Self {
        Self::with_config(mode, SlirpConfig::default())
    }

    /// Creates a new NAT stack with explicit configuration and automatically registers
    /// on the shared Wisp VLAN (`10.0.2.15..=254`) unless `mode` is `NetBackendMode::None`.
    pub fn with_config(mode: NetBackendMode, mut config: SlirpConfig) -> Self {
        let wisp_client = match &mode {
            NetBackendMode::Wisp { url } => Some(WispClientState::new(url.clone())),
            _ => None,
        };
        let vlan_lease = if !matches!(mode, NetBackendMode::None) {
            let info = vlan_hub()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .register(None, Some(config.guest_ip));
            config.guest_ip = info.ip;
            config.guest_mac = info.mac;
            Some(VlanLease { info })
        } else {
            None
        };
        let ie_bridge = LegacyIeHttpBridge::new(config.allow_host_io);
        Self {
            mode,
            config,
            stats: NatStats::default(),
            tx_queue: VecDeque::new(),
            ip_ident: 1,
            isn_counter: 0x1020_3040,
            dns_cache: HashMap::new(),
            reverse_dns: HashMap::new(),
            tcp_flows: HashMap::new(),
            udp_flows: HashMap::new(),
            ie_bridge,
            wisp_client,
            wisp_tcp_streams: HashMap::new(),
            wisp_udp_streams: HashMap::new(),
            vlan_lease,
            guest_name: None,
        }
    }

    /// Creates a new NAT stack with a human-readable VLAN guest hostname (e.g. `"winxp"`).
    pub fn with_guest_name(mode: NetBackendMode, name: impl Into<String>) -> Self {
        let name = name.into();
        let mut stack = Self::new(mode);
        stack.set_guest_name(name);
        stack
    }

    /// Sets the guest's Wisp VLAN hostname (`<name>.wisp`).
    pub fn set_guest_name(&mut self, name: impl Into<String>) {
        let norm = name.into().trim().to_ascii_lowercase();
        self.guest_name = if norm.is_empty() { None } else { Some(norm.clone()) };
        if let Some(lease) = &mut self.vlan_lease {
            if !norm.is_empty() {
                lease.info.name = norm.clone();
                if let Ok(mut hub) = vlan_hub().lock() {
                    if let Some(peer) = hub.peers.iter_mut().find(|p| p.id == lease.info.id) {
                        peer.name = norm;
                    }
                }
            }
        }
    }

    /// Returns the guest's registered Wisp VLAN info, or `None` if dismantled.
    pub fn vlan_peer(&self) -> Option<&VlanPeerInfo> {
        self.vlan_lease.as_ref().map(|l| &l.info)
    }

    /// Returns all currently registered peers on the shared Wisp VLAN.
    pub fn list_vlan_peers() -> Vec<VlanPeerInfo> {
        vlan_hub()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .peers
            .iter()
            .map(|p| VlanPeerInfo {
                id: p.id,
                name: p.name.clone(),
                ip: p.ip,
                mac: p.mac,
            })
            .collect()
    }

    /// Dismantles the guest's network connection, unregistering its Wisp VLAN IP/MAC
    /// and dropping all queued flows and frames until re-attached via `set_mode`.
    pub fn dismantle(&mut self) {
        self.set_mode(NetBackendMode::None);
    }

    /// Returns the active backend mode.
    pub fn mode(&self) -> &NetBackendMode {
        &self.mode
    }

    /// Switches the backend mode, resetting active external flows and updating VLAN registration.
    pub fn set_mode(&mut self, mode: NetBackendMode) {
        self.tcp_flows.clear();
        self.udp_flows.clear();
        self.wisp_tcp_streams.clear();
        self.wisp_udp_streams.clear();
        self.tx_queue.clear();
        self.wisp_client = match &mode {
            NetBackendMode::Wisp { url } => Some(WispClientState::new(url.clone())),
            _ => None,
        };
        if matches!(mode, NetBackendMode::None) {
            self.vlan_lease = None;
        } else if self.vlan_lease.is_none() {
            let info = vlan_hub()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .register(self.guest_name.as_deref(), Some(self.config.guest_ip));
            self.config.guest_ip = info.ip;
            self.config.guest_mac = info.mac;
            self.vlan_lease = Some(VlanLease { info });
        }
        self.mode = mode;
    }

    /// Returns current stack statistics.
    pub fn stats(&self) -> &NatStats {
        &self.stats
    }

    /// Returns the active configuration.
    pub fn config(&self) -> &SlirpConfig {
        &self.config
    }

    /// Enables or disables the legacy IE HTTP/HTTPS downgrade bridge.
    pub fn set_legacy_ie_bridge_enabled(&mut self, enabled: bool) {
        self.config.legacy_ie_bridge_enabled = enabled;
    }

    /// Inserts a static or cached DNS A-record entry (useful for offline tests and custom hosts).
    pub fn dns_cache_insert(&mut self, hostname: &str, ip: [u8; 4], ttl_secs: u32) {
        let key = hostname.trim_end_matches('.').to_ascii_lowercase();
        self.dns_cache.insert(
            key.clone(),
            DnsCacheEntry {
                ip,
                expires_at: Instant::now() + Duration::from_secs(ttl_secs as u64),
            },
        );
        self.reverse_dns.insert(ip, key);
    }

    /// Grants mutable access to the Wisp v1 client state when in `NetBackendMode::Wisp`.
    pub fn wisp_client_mut(&mut self) -> Option<&mut WispClientState> {
        self.wisp_client.as_mut()
    }

    /// Processes a raw Ethernet II frame transmitted by the guest NIC.
    pub fn rx_guest_frame(&mut self, frame: &[u8]) {
        if matches!(self.mode, NetBackendMode::None) {
            return;
        }
        if frame.len() < ETH_HEADER_LEN {
            return;
        }
        self.stats.rx_frames += 1;

        let mut dst_mac = [0u8; 6];
        dst_mac.copy_from_slice(&frame[0..6]);
        let mut src_mac = [0u8; 6];
        src_mac.copy_from_slice(&frame[6..12]);
        if src_mac != [0; 6] && src_mac != [0xFF; 6] {
            self.config.guest_mac = src_mac;
            if let Some(lease) = &mut self.vlan_lease {
                if lease.info.mac != src_mac {
                    lease.info.mac = src_mac;
                    if let Ok(mut hub) = vlan_hub().lock() {
                        if let Some(peer) = hub.peers.iter_mut().find(|p| p.id == lease.info.id) {
                            peer.mac = src_mac;
                        }
                    }
                }
            }
        }

        let ethertype = u16::from_be_bytes([frame[12], frame[13]]);
        let payload = &frame[ETH_HEADER_LEN..];

        // Switch unicast L2/IPv4 frames directly to other registered peers on the Wisp VLAN.
        if let Some(lease) = &self.vlan_lease {
            let sender_id = lease.info.id;
            let dst_ip = if ethertype == ETH_TYPE_IPV4 && payload.len() >= 20 {
                let mut ip = [0u8; 4];
                ip.copy_from_slice(&payload[16..20]);
                Some(ip)
            } else {
                None
            };
            let is_gateway_ip = dst_ip == Some(self.config.gateway_ip) || dst_ip == Some(self.config.dns_ip);
            let is_broadcast = dst_mac == [0xFF; 6];
            if !is_broadcast && !is_gateway_ip && dst_mac != self.config.gateway_mac {
                let delivered = vlan_hub()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .deliver_unicast(sender_id, dst_ip, dst_mac, frame);
                if delivered {
                    return;
                }
            }
            // Fan out non-DHCP broadcast Ethernet frames (e.g. peer ARP, LAN discovery) across the VLAN.
            if is_broadcast {
                let is_dhcp = ethertype == ETH_TYPE_IPV4
                    && payload.len() >= 28
                    && payload[9] == IP_PROTO_UDP
                    && u16::from_be_bytes([payload[20], payload[21]]) == 68
                    && u16::from_be_bytes([payload[22], payload[23]]) == 67;
                if !is_dhcp {
                    vlan_hub()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .deliver_broadcast(sender_id, frame);
                }
            }
        }

        match ethertype {
            ETH_TYPE_ARP => self.handle_arp(src_mac, payload),
            ETH_TYPE_IPV4 => self.handle_ipv4(src_mac, payload),
            _ => {}
        }
    }

    /// Polls non-blocking host sockets and Wisp streams, then drains all
    /// host-to-guest and peer-to-guest Ethernet frames ready for the guest NIC.
    pub fn poll_tx_frames(&mut self) -> Vec<Vec<u8>> {
        // Drain synchronous control replies (ARP, ICMP echo, DHCP, DNS cache hits)
        // ahead of bulk TCP/UDP polling so gateway reachability is never delayed behind
        // large inbound TCP streams.
        let mut out: Vec<Vec<u8>> = self.tx_queue.drain(..).collect();
        if !matches!(self.mode, NetBackendMode::None) {
            if let Some(lease) = &self.vlan_lease {
                let peer_frames = vlan_hub()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .drain_rx(lease.info.id);
                for f in peer_frames {
                    self.stats.tx_frames += 1;
                    out.push(f);
                }
            }
            self.poll_wisp();
            self.poll_tcp_flows();
            self.poll_udp_flows();
        }
        out.extend(self.tx_queue.drain(..));
        out
    }

    fn enqueue_eth_frame(&mut self, dst_mac: [u8; 6], ethertype: u16, payload: &[u8]) {
        let total = (ETH_HEADER_LEN + payload.len()).max(ETH_MIN_FRAME_LEN);
        let mut frame = vec![0u8; total];
        frame[0..6].copy_from_slice(&dst_mac);
        frame[6..12].copy_from_slice(&self.config.gateway_mac);
        frame[12..14].copy_from_slice(&ethertype.to_be_bytes());
        frame[ETH_HEADER_LEN..ETH_HEADER_LEN + payload.len()].copy_from_slice(payload);
        self.stats.tx_frames += 1;
        self.tx_queue.push_back(frame);
    }

    fn next_ip_id(&mut self) -> u16 {
        let id = self.ip_ident;
        self.ip_ident = self.ip_ident.wrapping_add(1);
        id
    }

    fn next_isn(&mut self) -> u32 {
        self.isn_counter = self.isn_counter.wrapping_add(0x0001_0003);
        self.isn_counter
    }

    fn enqueue_ipv4_packet(
        &mut self,
        dst_mac: [u8; 6],
        src_ip: [u8; 4],
        dst_ip: [u8; 4],
        proto: u8,
        payload: &[u8],
    ) {
        let total_len = (20 + payload.len()) as u16;
        let id = self.next_ip_id();
        let mut pkt = vec![0u8; 20 + payload.len()];
        pkt[0] = 0x45; // IPv4, IHL=5 (20 bytes)
        pkt[1] = 0x00;
        pkt[2..4].copy_from_slice(&total_len.to_be_bytes());
        pkt[4..6].copy_from_slice(&id.to_be_bytes());
        pkt[6..8].copy_from_slice(&0x4000u16.to_be_bytes()); // Don't Fragment
        pkt[8] = 64; // TTL
        pkt[9] = proto;
        pkt[10..12].copy_from_slice(&[0, 0]);
        pkt[12..16].copy_from_slice(&src_ip);
        pkt[16..20].copy_from_slice(&dst_ip);
        let csum = ipv4_checksum(&pkt[..20]);
        pkt[10..12].copy_from_slice(&csum.to_be_bytes());
        pkt[20..].copy_from_slice(payload);
        self.enqueue_eth_frame(dst_mac, ETH_TYPE_IPV4, &pkt);
    }

    // ------------------------------------------------------------------------
    // ARP
    // ------------------------------------------------------------------------

    fn handle_arp(&mut self, src_mac: [u8; 6], payload: &[u8]) {
        if payload.len() < 28 {
            return;
        }
        let htype = u16::from_be_bytes([payload[0], payload[1]]);
        let ptype = u16::from_be_bytes([payload[2], payload[3]]);
        let hlen = payload[4];
        let plen = payload[5];
        let oper = u16::from_be_bytes([payload[6], payload[7]]);

        if htype != 1 || ptype != ETH_TYPE_IPV4 || hlen != 6 || plen != 4 || oper != 1 {
            return;
        }

        let mut sha = [0u8; 6];
        sha.copy_from_slice(&payload[8..14]);
        let mut spa = [0u8; 4];
        spa.copy_from_slice(&payload[14..18]);
        let mut tpa = [0u8; 4];
        tpa.copy_from_slice(&payload[24..28]);

        // Answer WHO-HAS for gateway (10.0.2.2), DNS (10.0.2.3), or any other peer on the Wisp VLAN.
        let reply_mac = if tpa == self.config.gateway_ip || tpa == self.config.dns_ip {
            self.config.gateway_mac
        } else if let Some(lease) = &self.vlan_lease {
            let my_id = lease.info.id;
            let peer = vlan_hub()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .lookup_by_ip(tpa);
            match peer {
                Some(p) if p.id != my_id => p.mac,
                _ => return,
            }
        } else {
            return;
        };

        let mut reply = [0u8; 28];
        reply[0..2].copy_from_slice(&1u16.to_be_bytes());
        reply[2..4].copy_from_slice(&ETH_TYPE_IPV4.to_be_bytes());
        reply[4] = 6;
        reply[5] = 4;
        reply[6..8].copy_from_slice(&2u16.to_be_bytes()); // ARP Reply
        reply[8..14].copy_from_slice(&reply_mac);
        reply[14..18].copy_from_slice(&tpa);
        reply[18..24].copy_from_slice(&sha);
        reply[24..28].copy_from_slice(&spa);

        self.stats.arp_replies += 1;
        self.enqueue_eth_frame(src_mac, ETH_TYPE_ARP, &reply);
    }

    // ------------------------------------------------------------------------
    // IPv4 dispatch
    // ------------------------------------------------------------------------

    fn handle_ipv4(&mut self, src_mac: [u8; 6], pkt: &[u8]) {
        if pkt.len() < 20 {
            return;
        }
        let version = pkt[0] >> 4;
        let ihl = ((pkt[0] & 0x0F) as usize) * 4;
        if version != 4 || ihl < 20 || pkt.len() < ihl {
            return;
        }
        let total_len = u16::from_be_bytes([pkt[2], pkt[3]]) as usize;
        if total_len < ihl || total_len > pkt.len() {
            return;
        }
        let proto = pkt[9];
        let mut src_ip = [0u8; 4];
        src_ip.copy_from_slice(&pkt[12..16]);
        let mut dst_ip = [0u8; 4];
        dst_ip.copy_from_slice(&pkt[16..20]);
        let l4 = &pkt[ihl..total_len];

        match proto {
            IP_PROTO_ICMP => self.handle_icmp(src_mac, src_ip, dst_ip, l4),
            IP_PROTO_UDP => self.handle_udp(src_mac, src_ip, dst_ip, l4),
            IP_PROTO_TCP => self.handle_tcp(src_mac, src_ip, dst_ip, l4),
            _ => {}
        }
    }

    // ------------------------------------------------------------------------
    // ICMP Echo
    // ------------------------------------------------------------------------

    fn handle_icmp(&mut self, src_mac: [u8; 6], src_ip: [u8; 4], dst_ip: [u8; 4], l4: &[u8]) {
        if l4.len() < 8 {
            return;
        }
        let icmp_type = l4[0];
        let icmp_code = l4[1];
        if icmp_type != 8 || icmp_code != 0 {
            return;
        }
        // Respond immediately to pings targeting gateway (10.0.2.2) or DNS (10.0.2.3).
        if dst_ip != self.config.gateway_ip && dst_ip != self.config.dns_ip {
            return;
        }

        let mut reply = l4.to_vec();
        reply[0] = 0; // Echo Reply
        reply[1] = 0;
        reply[2] = 0;
        reply[3] = 0;
        let csum = icmp_checksum(&reply);
        reply[2..4].copy_from_slice(&csum.to_be_bytes());

        self.stats.icmp_replies += 1;
        self.enqueue_ipv4_packet(src_mac, dst_ip, src_ip, IP_PROTO_ICMP, &reply);
    }

    // ------------------------------------------------------------------------
    // UDP (DHCP, DNS, and NAT forwarding)
    // ------------------------------------------------------------------------

    fn handle_udp(&mut self, src_mac: [u8; 6], src_ip: [u8; 4], dst_ip: [u8; 4], l4: &[u8]) {
        if l4.len() < 8 {
            return;
        }
        let src_port = u16::from_be_bytes([l4[0], l4[1]]);
        let dst_port = u16::from_be_bytes([l4[2], l4[3]]);
        let udp_len = u16::from_be_bytes([l4[4], l4[5]]) as usize;
        if udp_len < 8 || udp_len > l4.len() {
            return;
        }
        let payload = &l4[8..udp_len];

        // DHCP server (guest port 68 -> server port 67).
        if src_port == 68 && dst_port == 67 {
            self.handle_dhcp(src_mac, payload);
            return;
        }

        // Built-in DNS resolver on 10.0.2.3:53 (or gateway:53).
        if dst_port == 53 && (dst_ip == self.config.dns_ip || dst_ip == self.config.gateway_ip) {
            self.handle_dns(src_mac, src_ip, src_port, dst_ip, payload);
            return;
        }

        // General UDP NAT forwarding.
        let key = FlowKey {
            guest_ip: src_ip,
            guest_port: src_port,
            remote_ip: dst_ip,
            remote_port: dst_port,
        };
        let now = Instant::now();

        if !self.udp_flows.contains_key(&key) {
            let backend = match &self.mode {
                NetBackendMode::HostNat if self.config.allow_host_io => {
                    match UdpSocket::bind("0.0.0.0:0") {
                        Ok(sock) => {
                            let _ = sock.set_nonblocking(true);
                            UdpBackend::HostSocket(sock)
                        }
                        Err(_) => UdpBackend::Offline,
                    }
                }
                NetBackendMode::Wisp { .. } => {
                    let host = self
                        .reverse_dns
                        .get(&dst_ip)
                        .cloned()
                        .unwrap_or_else(|| Ipv4Addr::from(dst_ip).to_string());
                    if let Some(client) = self.wisp_client.as_mut() {
                        if let Some(stream_id) =
                            client.open_stream(WispStreamType::Udp, host, dst_port)
                        {
                            self.wisp_udp_streams.insert(stream_id, key);
                            UdpBackend::WispStream { stream_id }
                        } else {
                            UdpBackend::Offline
                        }
                    } else {
                        UdpBackend::Offline
                    }
                }
                _ => UdpBackend::Offline,
            };
            self.stats.udp_flows += 1;
            self.udp_flows.insert(
                key,
                UdpFlow {
                    backend,
                    last_active: now,
                },
            );
        }

        if let Some(flow) = self.udp_flows.get_mut(&key) {
            flow.last_active = now;
            match &flow.backend {
                UdpBackend::HostSocket(sock) => {
                    let target_ip = if dst_ip == self.config.gateway_ip {
                        Ipv4Addr::LOCALHOST
                    } else {
                        Ipv4Addr::from(dst_ip)
                    };
                    let target = SocketAddr::V4(SocketAddrV4::new(target_ip, dst_port));
                    let _ = sock.send_to(payload, target);
                }
                UdpBackend::WispStream { stream_id } => {
                    let sid = *stream_id;
                    if let Some(client) = self.wisp_client.as_mut() {
                        client.send_data(sid, payload.to_vec());
                    }
                }
                UdpBackend::Offline => {}
            }
        }
    }

    fn enqueue_udp_packet(
        &mut self,
        dst_mac: [u8; 6],
        src_ip: [u8; 4],
        src_port: u16,
        dst_ip: [u8; 4],
        dst_port: u16,
        payload: &[u8],
    ) {
        let udp_len = (8 + payload.len()) as u16;
        let mut udp = vec![0u8; 8 + payload.len()];
        udp[0..2].copy_from_slice(&src_port.to_be_bytes());
        udp[2..4].copy_from_slice(&dst_port.to_be_bytes());
        udp[4..6].copy_from_slice(&udp_len.to_be_bytes());
        udp[6..8].copy_from_slice(&[0, 0]);
        udp[8..].copy_from_slice(payload);
        let csum = udp_checksum(src_ip, dst_ip, &udp);
        udp[6..8].copy_from_slice(&csum.to_be_bytes());
        self.enqueue_ipv4_packet(dst_mac, src_ip, dst_ip, IP_PROTO_UDP, &udp);
    }

    fn poll_udp_flows(&mut self) {
        let now = Instant::now();
        let mut deliveries: Vec<(FlowKey, Vec<u8>)> = Vec::new();
        let mut expired = Vec::new();

        for (key, flow) in &mut self.udp_flows {
            if now.duration_since(flow.last_active) > UDP_FLOW_IDLE_TIMEOUT {
                expired.push(*key);
                continue;
            }
            if let UdpBackend::HostSocket(sock) = &flow.backend {
                let mut buf = [0u8; 16384];
                loop {
                    match sock.recv_from(&mut buf) {
                        Ok((n, _)) => {
                            flow.last_active = now;
                            deliveries.push((*key, buf[..n].to_vec()));
                        }
                        Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                        Err(_) => break,
                    }
                }
            }
        }

        for key in expired {
            if let Some(flow) = self.udp_flows.remove(&key) {
                if let UdpBackend::WispStream { stream_id } = flow.backend {
                    self.wisp_udp_streams.remove(&stream_id);
                    if let Some(client) = self.wisp_client.as_mut() {
                        client.close_stream(stream_id, wisp_close_reason::VOLUNTARY);
                    }
                }
            }
        }

        let guest_mac = self.config.guest_mac;
        for (key, data) in deliveries {
            self.enqueue_udp_packet(
                guest_mac,
                key.remote_ip,
                key.remote_port,
                key.guest_ip,
                key.guest_port,
                &data,
            );
        }
    }

    // ------------------------------------------------------------------------
    // DHCP (DISCOVER -> OFFER, REQUEST -> ACK)
    // ------------------------------------------------------------------------

    fn handle_dhcp(&mut self, src_mac: [u8; 6], payload: &[u8]) {
        // Minimum BOOTP header (236 bytes) + 4-byte magic cookie.
        if payload.len() < 240 {
            return;
        }
        if payload[0] != 1 {
            return; // Not BOOTREQUEST
        }
        if payload[236..240] != [99, 130, 83, 99] {
            return; // Invalid DHCP magic cookie
        }

        let xid = &payload[4..8];
        let flags = &payload[10..12];
        let chaddr = &payload[28..44];

        // Parse DHCP options to find option 53 (DHCP Message Type).
        let mut msg_type: Option<u8> = None;
        let mut i = 240usize;
        while i < payload.len() {
            let opt = payload[i];
            if opt == 255 {
                break;
            }
            if opt == 0 {
                i += 1;
                continue;
            }
            if i + 1 >= payload.len() {
                break;
            }
            let len = payload[i + 1] as usize;
            if i + 2 + len > payload.len() {
                break;
            }
            if opt == 53 && len == 1 {
                msg_type = Some(payload[i + 2]);
            }
            i += 2 + len;
        }

        let reply_type = match msg_type {
            Some(1) => {
                // DHCPDISCOVER -> DHCPOFFER
                self.stats.dhcp_offers += 1;
                2u8
            }
            Some(3) => {
                // DHCPREQUEST -> DHCPACK
                self.stats.dhcp_acks += 1;
                5u8
            }
            _ => return,
        };

        let mut resp = vec![0u8; 300];
        resp[0] = 2; // BOOTREPLY
        resp[1] = 1; // Ethernet
        resp[2] = 6; // MAC length
        resp[3] = 0; // Hops
        resp[4..8].copy_from_slice(xid);
        resp[10..12].copy_from_slice(flags);
        resp[16..20].copy_from_slice(&self.config.guest_ip); // yiaddr
        resp[20..24].copy_from_slice(&self.config.gateway_ip); // siaddr
        resp[28..44].copy_from_slice(chaddr);
        resp[236..240].copy_from_slice(&[99, 130, 83, 99]); // Magic cookie

        let mut pos = 240usize;
        // Option 53: DHCP Message Type
        resp[pos..pos + 3].copy_from_slice(&[53, 1, reply_type]);
        pos += 3;
        // Option 54: Server Identifier
        resp[pos] = 54;
        resp[pos + 1] = 4;
        resp[pos + 2..pos + 6].copy_from_slice(&self.config.gateway_ip);
        pos += 6;
        // Option 51: Lease Time
        resp[pos] = 51;
        resp[pos + 1] = 4;
        resp[pos + 2..pos + 6].copy_from_slice(&self.config.dhcp_lease_secs.to_be_bytes());
        pos += 6;
        // Option 1: Subnet Mask
        resp[pos] = 1;
        resp[pos + 1] = 4;
        resp[pos + 2..pos + 6].copy_from_slice(&self.config.subnet_mask);
        pos += 6;
        // Option 3: Router
        resp[pos] = 3;
        resp[pos + 1] = 4;
        resp[pos + 2..pos + 6].copy_from_slice(&self.config.gateway_ip);
        pos += 6;
        // Option 6: DNS Server
        resp[pos] = 6;
        resp[pos + 1] = 4;
        resp[pos + 2..pos + 6].copy_from_slice(&self.config.dns_ip);
        pos += 6;
        // End option
        resp[pos] = 255;

        let broadcast = (u16::from_be_bytes([flags[0], flags[1]]) & 0x8000) != 0;
        let dst_mac = if broadcast { [0xFF; 6] } else { src_mac };
        let dst_ip = if broadcast {
            [255, 255, 255, 255]
        } else {
            self.config.guest_ip
        };
        let gateway_ip = self.config.gateway_ip;
        self.enqueue_udp_packet(dst_mac, gateway_ip, 67, dst_ip, 68, &resp);
    }

    // ------------------------------------------------------------------------
    // DNS (`10.0.2.3:53` UDP)
    // ------------------------------------------------------------------------

    fn handle_dns(
        &mut self,
        src_mac: [u8; 6],
        src_ip: [u8; 4],
        src_port: u16,
        dst_ip: [u8; 4],
        query: &[u8],
    ) {
        if query.len() < 12 {
            return;
        }
        let qdcount = u16::from_be_bytes([query[4], query[5]]);
        if qdcount == 0 {
            return;
        }
        let Some((qname, after_name)) = parse_dns_name(query, 12) else {
            return;
        };
        if after_name + 4 > query.len() {
            return;
        }
        let qtype = u16::from_be_bytes([query[after_name], query[after_name + 1]]);
        let qclass = u16::from_be_bytes([query[after_name + 2], query[after_name + 3]]);
        let question_end = after_name + 4;

        self.stats.dns_queries += 1;

        let resolved_ip = if qtype == 1 && qclass == 1 {
            self.resolve_a_record(&qname)
        } else {
            None
        };

        let mut resp = Vec::with_capacity(question_end + 16);
        // Header
        resp.extend_from_slice(&query[0..2]); // Transaction ID
        let rd = query[2] & 0x01;
        resp.push(0x81 | rd); // QR=1, Opcode=0, AA=0, TC=0, RD copied
        let rcode = if qtype == 1 && resolved_ip.is_none() {
            3u8 // NXDOMAIN
        } else {
            0u8 // NOERROR
        };
        resp.push(0x80 | rcode); // RA=1, Z=0, RCODE
        resp.extend_from_slice(&1u16.to_be_bytes()); // QDCOUNT=1
        let ancount = if resolved_ip.is_some() { 1u16 } else { 0u16 };
        resp.extend_from_slice(&ancount.to_be_bytes()); // ANCOUNT
        resp.extend_from_slice(&0u16.to_be_bytes()); // NSCOUNT
        resp.extend_from_slice(&0u16.to_be_bytes()); // ARCOUNT

        // Echo question verbatim
        resp.extend_from_slice(&query[12..question_end]);

        if let Some(ip) = resolved_ip {
            // Answer RR: name pointer 0xC00C -> offset 12
            resp.extend_from_slice(&[0xC0, 0x0C]);
            resp.extend_from_slice(&1u16.to_be_bytes()); // TYPE A
            resp.extend_from_slice(&1u16.to_be_bytes()); // CLASS IN
            resp.extend_from_slice(&DNS_CACHE_TTL_SECS.to_be_bytes()); // TTL
            resp.extend_from_slice(&4u16.to_be_bytes()); // RDLENGTH
            resp.extend_from_slice(&ip);
        }

        self.enqueue_udp_packet(src_mac, dst_ip, 53, src_ip, src_port, &resp);
    }

    fn resolve_a_record(&mut self, hostname: &str) -> Option<[u8; 4]> {
        let key = hostname.trim_end_matches('.').to_ascii_lowercase();
        let now = Instant::now();

        if let Some(entry) = self.dns_cache.get(&key) {
            if entry.expires_at > now {
                return Some(entry.ip);
            }
        }

        if key == "localhost" {
            return Some([127, 0, 0, 1]);
        }
        if matches!(key.as_str(), "gateway" | "vibeos.gateway" | "gateway.wisp" | "host" | "host.wisp" | "host.local") {
            return Some(self.config.gateway_ip);
        }
        if let Some(peer) = vlan_hub()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .lookup_by_name(&key)
        {
            return Some(peer.ip);
        }
        if let Ok(ipv4) = key.parse::<Ipv4Addr>() {
            return Some(ipv4.octets());
        }

        if self.config.allow_host_io {
            if let Ok(addrs) = (key.as_str(), 80).to_socket_addrs() {
                for addr in addrs {
                    if let SocketAddr::V4(v4) = addr {
                        let octets = v4.ip().octets();
                        self.dns_cache_insert(&key, octets, DNS_CACHE_TTL_SECS);
                        return Some(octets);
                    }
                }
            }
        }

        // Offline fallback for unreachable environments so legacy IE tests can still
        // reach google.com through the local HTTP bridge when offline.
        if LegacyIeHttpBridge::is_google_host(&key) {
            let fallback_ip = [142, 250, 190, 46];
            self.dns_cache_insert(&key, fallback_ip, 60);
            return Some(fallback_ip);
        }

        None
    }

    // ------------------------------------------------------------------------
    // TCP NAT State Machine
    // ------------------------------------------------------------------------

    fn handle_tcp(&mut self, _src_mac: [u8; 6], src_ip: [u8; 4], dst_ip: [u8; 4], l4: &[u8]) {
        if l4.len() < 20 {
            return;
        }
        let src_port = u16::from_be_bytes([l4[0], l4[1]]);
        let dst_port = u16::from_be_bytes([l4[2], l4[3]]);
        let seq = u32::from_be_bytes([l4[4], l4[5], l4[6], l4[7]]);
        let _ack = u32::from_be_bytes([l4[8], l4[9], l4[10], l4[11]]);
        let data_offset = ((l4[12] >> 4) as usize) * 4;
        if data_offset < 20 || data_offset > l4.len() {
            return;
        }
        let flags = l4[13];
        let window = u16::from_be_bytes([l4[14], l4[15]]);
        let options = &l4[20..data_offset];
        let payload = &l4[data_offset..];

        let key = FlowKey {
            guest_ip: src_ip,
            guest_port: src_port,
            remote_ip: dst_ip,
            remote_port: dst_port,
        };

        // Handle RST immediately.
        if (flags & TCP_FLAG_RST) != 0 {
            self.close_tcp_flow(key, false);
            return;
        }

        // Handle SYN (new connection).
        if (flags & TCP_FLAG_SYN) != 0 && (flags & TCP_FLAG_ACK) == 0 {
            let (guest_mss, guest_wscale) = parse_tcp_options(options);
            let mss = guest_mss.clamp(536, DEFAULT_TCP_MSS);
            let isn = self.next_isn();
            let guest_next_seq = seq.wrapping_add(1);

            let backend = self.open_tcp_backend(key);
            let Some(backend) = backend else {
                // Connection refused: send RST+ACK.
                self.enqueue_tcp_segment(
                    key,
                    0,
                    guest_next_seq,
                    TCP_FLAG_RST | TCP_FLAG_ACK,
                    0,
                    &[],
                    &[],
                );
                return;
            };

            self.stats.tcp_connections += 1;
            let flow = TcpFlow {
                state: TcpConnState::SynReceived,
                guest_next_seq,
                host_seq: isn.wrapping_add(1),
                guest_window: (window as u32) << guest_wscale.unwrap_or(0),
                guest_wscale: guest_wscale.unwrap_or(0),
                mss,
                backend,
                pending_to_guest: VecDeque::new(),
                close_after_drain: false,
            };
            self.tcp_flows.insert(key, flow);

            // Build SYN-ACK options: MSS (4 bytes) + optional NOP + WScale (4 bytes).
            let mut syn_opts = Vec::with_capacity(8);
            syn_opts.extend_from_slice(&[2, 4, (mss >> 8) as u8, (mss & 0xFF) as u8]);
            if guest_wscale.is_some() {
                syn_opts.extend_from_slice(&[1, 3, 3, 0]);
            }

            self.enqueue_tcp_segment(
                key,
                isn,
                guest_next_seq,
                TCP_FLAG_SYN | TCP_FLAG_ACK,
                DEFAULT_TCP_WINDOW,
                &syn_opts,
                &[],
            );
            return;
        }

        let Some(flow) = self.tcp_flows.get_mut(&key) else {
            // Unknown flow: reply with RST if not already RST.
            self.enqueue_tcp_segment(key, _ack, seq.wrapping_add(1), TCP_FLAG_RST, 0, &[], &[]);
            return;
        };

        flow.guest_window = (window as u32) << flow.guest_wscale;

        if flow.state == TcpConnState::SynReceived && (flags & TCP_FLAG_ACK) != 0 {
            flow.state = TcpConnState::Established;
        }

        // Handle incoming payload bytes in order.
        let mut need_ack = false;
        let mut http_bridge_req: Option<ParsedHttpRequest> = None;

        if !payload.is_empty() && seq == flow.guest_next_seq {
            flow.guest_next_seq = flow.guest_next_seq.wrapping_add(payload.len() as u32);
            need_ack = true;

            match &mut flow.backend {
                TcpBackend::HostStream(stream) => {
                    let _ = stream.write_all(payload);
                }
                TcpBackend::HttpBridge { req_buf, responded } => {
                    if !*responded && req_buf.len() + payload.len() <= MAX_HTTP_REQUEST_BYTES {
                        req_buf.extend_from_slice(payload);
                        if LegacyIeHttpBridge::looks_like_http_request(req_buf) {
                            if let Some(parsed) = LegacyIeHttpBridge::parse_request(req_buf) {
                                *responded = true;
                                http_bridge_req = Some(parsed);
                            }
                        }
                    }
                }
                TcpBackend::WispStream { stream_id } => {
                    let sid = *stream_id;
                    if let Some(client) = self.wisp_client.as_mut() {
                        client.send_data(sid, payload.to_vec());
                    }
                }
                TcpBackend::OfflineLoopback => {}
            }
        }

        // Handle FIN from guest.
        let guest_fin = (flags & TCP_FLAG_FIN) != 0;
        if guest_fin {
            flow.guest_next_seq = flow.guest_next_seq.wrapping_add(1);
            flow.state = TcpConnState::FinWait;
            need_ack = true;
        }

        let host_seq = flow.host_seq;
        let guest_next_seq = flow.guest_next_seq;

        if need_ack {
            let reply_flags = if guest_fin {
                TCP_FLAG_FIN | TCP_FLAG_ACK
            } else {
                TCP_FLAG_ACK
            };
            self.enqueue_tcp_segment(
                key,
                host_seq,
                guest_next_seq,
                reply_flags,
                DEFAULT_TCP_WINDOW,
                &[],
                &[],
            );
            if guest_fin {
                if let Some(f) = self.tcp_flows.get_mut(&key) {
                    f.host_seq = f.host_seq.wrapping_add(1);
                    f.state = TcpConnState::Closed;
                }
                self.close_tcp_flow(key, false);
            }
        }

        if let Some(parsed_req) = http_bridge_req {
            let response_bytes = self.ie_bridge.handle_request(&parsed_req, key.remote_ip);
            if let Some(f) = self.tcp_flows.get_mut(&key) {
                f.pending_to_guest.extend(response_bytes);
                f.close_after_drain = true;
            }
            self.flush_tcp_to_guest(key);
        }
    }

    fn open_tcp_backend(&mut self, key: FlowKey) -> Option<TcpBackend> {
        // Intercept plain HTTP port 80 through LegacyIeHttpBridge when enabled in HostNat mode.
        if matches!(self.mode, NetBackendMode::HostNat)
            && key.remote_port == 80
            && self.config.legacy_ie_bridge_enabled
        {
            return Some(TcpBackend::HttpBridge {
                req_buf: Vec::new(),
                responded: false,
            });
        }

        match &self.mode {
            NetBackendMode::HostNat => {
                if !self.config.allow_host_io {
                    return Some(TcpBackend::OfflineLoopback);
                }
                let target_ip = if key.remote_ip == self.config.gateway_ip {
                    Ipv4Addr::LOCALHOST
                } else {
                    Ipv4Addr::from(key.remote_ip)
                };
                let addr = SocketAddr::V4(SocketAddrV4::new(
                    target_ip,
                    key.remote_port,
                ));
                let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(3)).ok()?;
                let _ = stream.set_nonblocking(true);
                let _ = stream.set_nodelay(true);
                Some(TcpBackend::HostStream(stream))
            }
            NetBackendMode::Wisp { .. } => {
                let host = self
                    .reverse_dns
                    .get(&key.remote_ip)
                    .cloned()
                    .unwrap_or_else(|| Ipv4Addr::from(key.remote_ip).to_string());
                let client = self.wisp_client.as_mut()?;
                let stream_id = client.open_stream(WispStreamType::Tcp, host, key.remote_port)?;
                self.wisp_tcp_streams.insert(stream_id, key);
                Some(TcpBackend::WispStream { stream_id })
            }
            NetBackendMode::None => None,
        }
    }

    fn poll_tcp_flows(&mut self) {
        let keys: Vec<FlowKey> = self.tcp_flows.keys().copied().collect();
        for key in keys {
            let mut eof = false;
            if let Some(flow) = self.tcp_flows.get_mut(&key) {
                if flow.state == TcpConnState::Established {
                    if let TcpBackend::HostStream(stream) = &mut flow.backend {
                        let mut buf = [0u8; 65536];
                        loop {
                            match stream.read(&mut buf) {
                                Ok(0) => {
                                    eof = true;
                                    break;
                                }
                                Ok(n) => {
                                    flow.pending_to_guest.extend(&buf[..n]);
                                    if flow.pending_to_guest.len() >= TCP_PENDING_TO_GUEST_LIMIT {
                                        break;
                                    }
                                }
                                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                                Err(_) => {
                                    eof = true;
                                    break;
                                }
                            }
                        }
                    }
                }
                if eof {
                    flow.close_after_drain = true;
                }
            }
            self.flush_tcp_to_guest(key);
        }
    }

    fn flush_tcp_to_guest(&mut self, key: FlowKey) {
        loop {
            let chunk = {
                let Some(flow) = self.tcp_flows.get_mut(&key) else {
                    return;
                };
                if flow.state != TcpConnState::Established {
                    return;
                }
                if flow.pending_to_guest.is_empty() {
                    break;
                }
                let max_seg = (flow.mss as usize).max(536);
                let take = flow.pending_to_guest.len().min(max_seg);
                let data: Vec<u8> = flow.pending_to_guest.drain(..take).collect();
                let seq = flow.host_seq;
                let ack = flow.guest_next_seq;
                flow.host_seq = flow.host_seq.wrapping_add(data.len() as u32);
                (seq, ack, data)
            };

            self.enqueue_tcp_segment(
                key,
                chunk.0,
                chunk.1,
                TCP_FLAG_PSH | TCP_FLAG_ACK,
                DEFAULT_TCP_WINDOW,
                &[],
                &chunk.2,
            );
        }

        let should_fin = self
            .tcp_flows
            .get(&key)
            .map(|f| f.close_after_drain && f.pending_to_guest.is_empty())
            .unwrap_or(false);
        if should_fin {
            self.close_tcp_flow(key, true);
        }
    }

    fn close_tcp_flow(&mut self, key: FlowKey, send_fin: bool) {
        if let Some(mut flow) = self.tcp_flows.remove(&key) {
            if let TcpBackend::WispStream { stream_id } = flow.backend {
                self.wisp_tcp_streams.remove(&stream_id);
                if let Some(client) = self.wisp_client.as_mut() {
                    client.close_stream(stream_id, wisp_close_reason::VOLUNTARY);
                }
            }
            if send_fin && flow.state != TcpConnState::Closed {
                let seq = flow.host_seq;
                let ack = flow.guest_next_seq;
                flow.host_seq = flow.host_seq.wrapping_add(1);
                self.enqueue_tcp_segment(
                    key,
                    seq,
                    ack,
                    TCP_FLAG_FIN | TCP_FLAG_ACK,
                    DEFAULT_TCP_WINDOW,
                    &[],
                    &[],
                );
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn enqueue_tcp_segment(
        &mut self,
        key: FlowKey,
        seq: u32,
        ack: u32,
        flags: u8,
        window: u16,
        options: &[u8],
        payload: &[u8],
    ) {
        let opt_padded_len = (options.len() + 3) & !3;
        let hdr_len = 20 + opt_padded_len;
        let mut seg = vec![0u8; hdr_len + payload.len()];
        seg[0..2].copy_from_slice(&key.remote_port.to_be_bytes());
        seg[2..4].copy_from_slice(&key.guest_port.to_be_bytes());
        seg[4..8].copy_from_slice(&seq.to_be_bytes());
        seg[8..12].copy_from_slice(&ack.to_be_bytes());
        seg[12] = ((hdr_len / 4) as u8) << 4;
        seg[13] = flags;
        seg[14..16].copy_from_slice(&window.to_be_bytes());
        seg[16..18].copy_from_slice(&[0, 0]); // Checksum placeholder
        seg[18..20].copy_from_slice(&[0, 0]); // Urgent pointer
        seg[20..20 + options.len()].copy_from_slice(options);
        seg[hdr_len..].copy_from_slice(payload);

        let csum = tcp_checksum(key.remote_ip, key.guest_ip, &seg);
        seg[16..18].copy_from_slice(&csum.to_be_bytes());

        let guest_mac = self.config.guest_mac;
        self.enqueue_ipv4_packet(guest_mac, key.remote_ip, key.guest_ip, IP_PROTO_TCP, &seg);
    }

    // ------------------------------------------------------------------------
    // Wisp event integration
    // ------------------------------------------------------------------------

    fn poll_wisp(&mut self) {
        let events = if let Some(client) = self.wisp_client.as_mut() {
            client.poll_transport();
            client.drain_events()
        } else {
            return;
        };

        let guest_mac = self.config.guest_mac;
        for ev in events {
            match ev {
                WispEvent::ServerReady { .. } => {}
                WispEvent::Data { stream_id, payload } => {
                    if let Some(&key) = self.wisp_tcp_streams.get(&stream_id) {
                        if let Some(flow) = self.tcp_flows.get_mut(&key) {
                            flow.pending_to_guest.extend(payload);
                        }
                        self.flush_tcp_to_guest(key);
                    } else if let Some(&key) = self.wisp_udp_streams.get(&stream_id) {
                        self.enqueue_udp_packet(
                            guest_mac,
                            key.remote_ip,
                            key.remote_port,
                            key.guest_ip,
                            key.guest_port,
                            &payload,
                        );
                    }
                }
                WispEvent::Closed { stream_id, .. } => {
                    if let Some(key) = self.wisp_tcp_streams.remove(&stream_id) {
                        self.close_tcp_flow(key, true);
                    }
                    if let Some(key) = self.wisp_udp_streams.remove(&stream_id) {
                        self.udp_flows.remove(&key);
                    }
                }
            }
        }
    }
}

fn parse_tcp_options(options: &[u8]) -> (u16, Option<u8>) {
    let mut mss = DEFAULT_TCP_MSS;
    let mut wscale = None;
    let mut i = 0usize;
    while i < options.len() {
        match options[i] {
            0 => break, // End of options
            1 => {
                i += 1; // NOP
            }
            kind => {
                if i + 1 >= options.len() {
                    break;
                }
                let len = options[i + 1] as usize;
                if len < 2 || i + len > options.len() {
                    break;
                }
                if kind == 2 && len == 4 {
                    mss = u16::from_be_bytes([options[i + 2], options[i + 3]]);
                } else if kind == 3 && len == 3 {
                    wscale = Some(options[i + 2].min(14));
                }
                i += len;
            }
        }
    }
    (mss, wscale)
}

fn parse_dns_name(packet: &[u8], start: usize) -> Option<(String, usize)> {
    let mut labels = Vec::new();
    let mut pos = start;
    let mut jumped = false;
    let mut end_pos = start;
    let mut steps = 0usize;

    while pos < packet.len() {
        steps += 1;
        if steps > 128 {
            return None;
        }
        let len = packet[pos];
        if len == 0 {
            if !jumped {
                end_pos = pos + 1;
            }
            break;
        }
        if (len & 0xC0) == 0xC0 {
            if pos + 1 >= packet.len() {
                return None;
            }
            let ptr = (((len & 0x3F) as usize) << 8) | (packet[pos + 1] as usize);
            if !jumped {
                end_pos = pos + 2;
                jumped = true;
            }
            pos = ptr;
            continue;
        }
        let label_len = len as usize;
        pos += 1;
        if pos + label_len > packet.len() {
            return None;
        }
        let label = std::str::from_utf8(&packet[pos..pos + label_len]).ok()?;
        labels.push(label.to_string());
        pos += label_len;
    }

    if labels.is_empty() {
        return None;
    }
    Some((labels.join("."), end_pos))
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn build_eth_frame(dst: [u8; 6], src: [u8; 6], ethertype: u16, payload: &[u8]) -> Vec<u8> {
        let mut frame = Vec::with_capacity(ETH_HEADER_LEN + payload.len());
        frame.extend_from_slice(&dst);
        frame.extend_from_slice(&src);
        frame.extend_from_slice(&ethertype.to_be_bytes());
        frame.extend_from_slice(payload);
        frame
    }

    fn build_ipv4_frame(
        dst_mac: [u8; 6],
        src_mac: [u8; 6],
        src_ip: [u8; 4],
        dst_ip: [u8; 4],
        proto: u8,
        payload: &[u8],
    ) -> Vec<u8> {
        let total_len = (20 + payload.len()) as u16;
        let mut ip = vec![0u8; 20 + payload.len()];
        ip[0] = 0x45;
        ip[2..4].copy_from_slice(&total_len.to_be_bytes());
        ip[8] = 64;
        ip[9] = proto;
        ip[12..16].copy_from_slice(&src_ip);
        ip[16..20].copy_from_slice(&dst_ip);
        let csum = ipv4_checksum(&ip[..20]);
        ip[10..12].copy_from_slice(&csum.to_be_bytes());
        ip[20..].copy_from_slice(payload);
        build_eth_frame(dst_mac, src_mac, ETH_TYPE_IPV4, &ip)
    }

    fn build_udp_segment(
        src_ip: [u8; 4],
        src_port: u16,
        dst_ip: [u8; 4],
        dst_port: u16,
        payload: &[u8],
    ) -> Vec<u8> {
        let len = (8 + payload.len()) as u16;
        let mut udp = vec![0u8; 8 + payload.len()];
        udp[0..2].copy_from_slice(&src_port.to_be_bytes());
        udp[2..4].copy_from_slice(&dst_port.to_be_bytes());
        udp[4..6].copy_from_slice(&len.to_be_bytes());
        udp[8..].copy_from_slice(payload);
        let csum = udp_checksum(src_ip, dst_ip, &udp);
        udp[6..8].copy_from_slice(&csum.to_be_bytes());
        udp
    }

    fn offline_nat_stack() -> SlirpNatStack {
        let cfg = SlirpConfig {
            allow_host_io: false,
            ..SlirpConfig::default()
        };
        SlirpNatStack::with_config(NetBackendMode::HostNat, cfg)
    }

    #[test]
    fn default_mode_is_host_nat() {
        assert_eq!(NetBackendMode::default(), NetBackendMode::HostNat);
        assert_eq!(NetBackendMode::from_spec("nat"), NetBackendMode::HostNat);
        assert_eq!(
            NetBackendMode::from_spec("wss://wisp.example/"),
            NetBackendMode::Wisp {
                url: "wss://wisp.example/".to_string()
            }
        );
        assert_eq!(NetBackendMode::from_spec("none"), NetBackendMode::None);
    }

    #[test]
    fn arp_answers_gateway_and_dns() {
        let mut stack = offline_nat_stack();
        for target_ip in [DEFAULT_GATEWAY_IP, DEFAULT_DNS_IP] {
            let mut arp = [0u8; 28];
            arp[0..2].copy_from_slice(&1u16.to_be_bytes());
            arp[2..4].copy_from_slice(&ETH_TYPE_IPV4.to_be_bytes());
            arp[4] = 6;
            arp[5] = 4;
            arp[6..8].copy_from_slice(&1u16.to_be_bytes()); // REQUEST
            arp[8..14].copy_from_slice(&DEFAULT_GUEST_MAC);
            arp[14..18].copy_from_slice(&DEFAULT_GUEST_IP);
            arp[24..28].copy_from_slice(&target_ip);

            let frame = build_eth_frame([0xFF; 6], DEFAULT_GUEST_MAC, ETH_TYPE_ARP, &arp);
            stack.rx_guest_frame(&frame);
            let replies = stack.poll_tx_frames();
            assert_eq!(replies.len(), 1);
            let r = &replies[0];
            assert_eq!(&r[0..6], &DEFAULT_GUEST_MAC);
            assert_eq!(&r[6..12], &DEFAULT_GATEWAY_MAC);
            assert_eq!(u16::from_be_bytes([r[12], r[13]]), ETH_TYPE_ARP);
            let r_arp = &r[ETH_HEADER_LEN..];
            assert_eq!(u16::from_be_bytes([r_arp[6], r_arp[7]]), 2); // REPLY
            assert_eq!(&r_arp[8..14], &DEFAULT_GATEWAY_MAC);
            assert_eq!(&r_arp[14..18], &target_ip);
            assert_eq!(&r_arp[18..24], &DEFAULT_GUEST_MAC);
            assert_eq!(&r_arp[24..28], &DEFAULT_GUEST_IP);
        }
        assert_eq!(stack.stats().arp_replies, 2);
    }

    #[test]
    fn dhcp_discover_offer_request_ack() {
        let mut stack = offline_nat_stack();
        let xid = [0x12, 0x34, 0x56, 0x78];

        for (req_type, expected_reply_type) in [(1u8, 2u8), (3u8, 5u8)] {
            let mut bootp = vec![0u8; 260];
            bootp[0] = 1; // BOOTREQUEST
            bootp[1] = 1;
            bootp[2] = 6;
            bootp[4..8].copy_from_slice(&xid);
            bootp[10..12].copy_from_slice(&0x8000u16.to_be_bytes()); // Broadcast flag
            bootp[28..34].copy_from_slice(&DEFAULT_GUEST_MAC);
            bootp[236..240].copy_from_slice(&[99, 130, 83, 99]);
            bootp[240..244].copy_from_slice(&[53, 1, req_type, 255]);

            let udp = build_udp_segment([0, 0, 0, 0], 68, [255, 255, 255, 255], 67, &bootp);
            let frame = build_ipv4_frame(
                [0xFF; 6],
                DEFAULT_GUEST_MAC,
                [0, 0, 0, 0],
                [255, 255, 255, 255],
                IP_PROTO_UDP,
                &udp,
            );
            stack.rx_guest_frame(&frame);

            let replies = stack.poll_tx_frames();
            let dhcp_frame = replies
                .iter()
                .find(|f| {
                    f.len() >= ETH_HEADER_LEN + 20 + 8 + 243
                        && u16::from_be_bytes([f[12], f[13]]) == ETH_TYPE_IPV4
                        && f[ETH_HEADER_LEN + 9] == IP_PROTO_UDP
                        && u16::from_be_bytes([f[ETH_HEADER_LEN + 20], f[ETH_HEADER_LEN + 21]]) == 67
                        && u16::from_be_bytes([f[ETH_HEADER_LEN + 22], f[ETH_HEADER_LEN + 23]]) == 68
                })
                .expect("expected DHCP reply frame");
            let ip = &dhcp_frame[ETH_HEADER_LEN..];
            assert_eq!(ipv4_checksum(&ip[..20]), 0);
            let udp_reply = &ip[20..];
            assert_eq!(u16::from_be_bytes([udp_reply[0], udp_reply[1]]), 67);
            assert_eq!(u16::from_be_bytes([udp_reply[2], udp_reply[3]]), 68);

            let dhcp = &udp_reply[8..];
            assert_eq!(dhcp[0], 2); // BOOTREPLY
            assert_eq!(&dhcp[4..8], &xid);
            assert_eq!(&dhcp[16..20], &stack.config().guest_ip);
            assert_eq!(&dhcp[20..24], &DEFAULT_GATEWAY_IP);
            assert_eq!(dhcp[240..243], [53, 1, expected_reply_type]);
        }

        assert_eq!(stack.stats().dhcp_offers, 1);
        assert_eq!(stack.stats().dhcp_acks, 1);
    }

    #[test]
    fn icmp_ping_gateway_and_dns() {
        let mut stack = offline_nat_stack();
        for target_ip in [DEFAULT_GATEWAY_IP, DEFAULT_DNS_IP] {
            let mut icmp = vec![8, 0, 0, 0, 0xAB, 0xCD, 0x00, 0x01, b'h', b'i', b'!'];
            let csum = icmp_checksum(&icmp);
            icmp[2..4].copy_from_slice(&csum.to_be_bytes());

            let frame = build_ipv4_frame(
                DEFAULT_GATEWAY_MAC,
                DEFAULT_GUEST_MAC,
                DEFAULT_GUEST_IP,
                target_ip,
                IP_PROTO_ICMP,
                &icmp,
            );
            stack.rx_guest_frame(&frame);
            let replies = stack.poll_tx_frames();
            assert_eq!(replies.len(), 1);
            let ip = &replies[0][ETH_HEADER_LEN..];
            let total_len = u16::from_be_bytes([ip[2], ip[3]]) as usize;
            assert_eq!(ipv4_checksum(&ip[..20]), 0);
            assert_eq!(&ip[12..16], &target_ip);
            assert_eq!(&ip[16..20], &DEFAULT_GUEST_IP);
            let r_icmp = &ip[20..total_len];
            assert_eq!(r_icmp[0], 0); // Echo Reply
            assert_eq!(icmp_checksum(r_icmp), 0);
            assert_eq!(&r_icmp[4..], &[0xAB, 0xCD, 0x00, 0x01, b'h', b'i', b'!']);
        }
        assert_eq!(stack.stats().icmp_replies, 2);
    }

    #[test]
    fn dns_a_record_query_and_reply() {
        let mut stack = offline_nat_stack();
        stack.dns_cache_insert("example.com", [93, 184, 216, 34], 300);

        let mut query = Vec::new();
        query.extend_from_slice(&[0x42, 0x24]); // TXID
        query.extend_from_slice(&[0x01, 0x00]); // Standard query, RD=1
        query.extend_from_slice(&[0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
        // QNAME: example.com
        query.push(7);
        query.extend_from_slice(b"example");
        query.push(3);
        query.extend_from_slice(b"com");
        query.push(0);
        query.extend_from_slice(&[0x00, 0x01, 0x00, 0x01]); // TYPE A, CLASS IN

        let udp = build_udp_segment(DEFAULT_GUEST_IP, 54321, DEFAULT_DNS_IP, 53, &query);
        let frame = build_ipv4_frame(
            DEFAULT_GATEWAY_MAC,
            DEFAULT_GUEST_MAC,
            DEFAULT_GUEST_IP,
            DEFAULT_DNS_IP,
            IP_PROTO_UDP,
            &udp,
        );
        stack.rx_guest_frame(&frame);
        let replies = stack.poll_tx_frames();
        assert_eq!(replies.len(), 1);
        let ip = &replies[0][ETH_HEADER_LEN..];
        let total_len = u16::from_be_bytes([ip[2], ip[3]]) as usize;
        let udp_r = &ip[20..total_len];
        let dns = &udp_r[8..];
        assert_eq!(&dns[0..2], &[0x42, 0x24]);
        assert_eq!(dns[2] & 0x80, 0x80); // QR=1
        assert_eq!(u16::from_be_bytes([dns[6], dns[7]]), 1); // ANCOUNT=1
        assert_eq!(&dns[dns.len() - 4..], &[93, 184, 216, 34]);
    }

    #[test]
    fn tcp_syn_to_syn_ack_and_checksums() {
        let mut stack = offline_nat_stack();
        let remote_ip = [142, 250, 190, 46];
        let guest_port = 49152u16;
        let remote_port = 80u16;
        let guest_isn = 0x0102_0304u32;

        // Build SYN with MSS=1460 and WScale=2 options.
        let mut syn = vec![0u8; 28];
        syn[0..2].copy_from_slice(&guest_port.to_be_bytes());
        syn[2..4].copy_from_slice(&remote_port.to_be_bytes());
        syn[4..8].copy_from_slice(&guest_isn.to_be_bytes());
        syn[12] = (7u8) << 4; // 28-byte header
        syn[13] = TCP_FLAG_SYN;
        syn[14..16].copy_from_slice(&8192u16.to_be_bytes());
        syn[20..24].copy_from_slice(&[2, 4, 0x05, 0xB4]); // MSS=1460
        syn[24..28].copy_from_slice(&[1, 3, 3, 2]); // NOP + WScale=2
        let syn_csum = tcp_checksum(DEFAULT_GUEST_IP, remote_ip, &syn);
        syn[16..18].copy_from_slice(&syn_csum.to_be_bytes());

        let frame = build_ipv4_frame(
            DEFAULT_GATEWAY_MAC,
            DEFAULT_GUEST_MAC,
            DEFAULT_GUEST_IP,
            remote_ip,
            IP_PROTO_TCP,
            &syn,
        );
        stack.rx_guest_frame(&frame);
        let replies = stack.poll_tx_frames();
        assert_eq!(replies.len(), 1);

        let ip = &replies[0][ETH_HEADER_LEN..];
        let total_len = u16::from_be_bytes([ip[2], ip[3]]) as usize;
        assert_eq!(ipv4_checksum(&ip[..20]), 0);
        let seg = &ip[20..total_len];
        assert_eq!(u16::from_be_bytes([seg[0], seg[1]]), remote_port);
        assert_eq!(u16::from_be_bytes([seg[2], seg[3]]), guest_port);
        assert_eq!(seg[13], TCP_FLAG_SYN | TCP_FLAG_ACK);
        let ack_num = u32::from_be_bytes([seg[8], seg[9], seg[10], seg[11]]);
        assert_eq!(ack_num, guest_isn.wrapping_add(1));
        // Recomputing TCP checksum over a valid segment including its checksum field yields 0.
        assert_eq!(tcp_checksum(remote_ip, DEFAULT_GUEST_IP, seg), 0);
    }

    #[test]
    fn wisp_v1_packet_roundtrip_and_credits() {
        let packets = vec![
            WispPacket::Connect {
                stream_id: 7,
                stream_type: WispStreamType::Tcp,
                dest_port: 443,
                hostname: "142.250.190.46".to_string(),
            },
            WispPacket::Connect {
                stream_id: 8,
                stream_type: WispStreamType::Udp,
                dest_port: 53,
                hostname: "dns.google".to_string(),
            },
            WispPacket::Data {
                stream_id: 7,
                payload: b"GET / HTTP/1.0\r\n\r\n".to_vec(),
            },
            WispPacket::Continue {
                stream_id: 7,
                buffer_remaining: 127,
            },
            WispPacket::Close {
                stream_id: 7,
                reason: wisp_close_reason::VOLUNTARY,
            },
        ];

        for pkt in packets {
            let wire = pkt.encode();
            let decoded = WispPacket::decode(&wire).expect("valid Wisp v1 packet");
            assert_eq!(decoded, pkt);
        }

        // Verify credit accounting and allow_direct_ip gate.
        let mut client = WispClientState::new("wss://wisp.baby/");
        client.set_allow_direct_ip(false);
        assert!(client.open_stream(WispStreamType::Tcp, "1.1.1.1", 80).is_none());
        client.set_allow_direct_ip(true);
        let sid = client
            .open_stream(WispStreamType::Tcp, "1.1.1.1", 80)
            .expect("direct IP allowed");
        assert_eq!(client.drain_outbound_packets().len(), 1); // CONNECT

        // Set credit to 1 via server CONTINUE, send 2 payloads, verify 2nd is queued until next CONTINUE.
        client
            .on_server_packet(
                &WispPacket::Continue {
                    stream_id: sid,
                    buffer_remaining: 1,
                }
                .encode(),
            )
            .unwrap();
        assert!(client.send_data(sid, b"first".to_vec()));
        assert!(client.send_data(sid, b"second".to_vec()));
        let sent_now = client.drain_outbound_packets();
        assert_eq!(sent_now.len(), 1);
        assert_eq!(
            WispPacket::decode(&sent_now[0]).unwrap(),
            WispPacket::Data {
                stream_id: sid,
                payload: b"first".to_vec()
            }
        );

        client
            .on_server_packet(
                &WispPacket::Continue {
                    stream_id: sid,
                    buffer_remaining: 4,
                }
                .encode(),
            )
            .unwrap();
        let sent_next = client.drain_outbound_packets();
        assert_eq!(sent_next.len(), 1);
        assert_eq!(
            WispPacket::decode(&sent_next[0]).unwrap(),
            WispPacket::Data {
                stream_id: sid,
                payload: b"second".to_vec()
            }
        );
    }

    #[test]
    fn legacy_ie_http_redirect_and_rewrite() {
        let raw_redirect = b"HTTP/1.1 301 Moved Permanently\r\n\
            Location: https://www.google.com/\r\n\
            Strict-Transport-Security: max-age=31536000\r\n\
            Content-Length: 0\r\n\r\n";
        let parsed = LegacyIeHttpBridge::parse_response(raw_redirect).unwrap();
        assert_eq!(
            LegacyIeHttpBridge::extract_https_redirect(&parsed).as_deref(),
            Some("https://www.google.com/")
        );

        let html_resp = ParsedHttpResponse {
            status_code: 200,
            reason: "OK".to_string(),
            headers: vec![
                ("Content-Type".to_string(), "text/html".to_string()),
                (
                    "Strict-Transport-Security".to_string(),
                    "max-age=31536000".to_string(),
                ),
                ("Upgrade-Insecure-Requests".to_string(), "1".to_string()),
            ],
            body: b"<html><head><meta http-equiv=\"Content-Security-Policy\" content=\"upgrade-insecure-requests\"></head>\
                    <body><form action=\"https://www.google.com/search\"><img src=\"HTTPS://www.google.com/logo.gif\"></form></body></html>"
                .to_vec(),
        };
        let rewritten = LegacyIeHttpBridge::rewrite_response_for_ie(&html_resp);
        let text = String::from_utf8(rewritten).unwrap();
        assert!(text.starts_with("HTTP/1.0 200 OK\r\n"));
        assert!(!text.contains("Strict-Transport-Security"));
        assert!(!text.contains("Upgrade-Insecure-Requests"));
        assert!(!text.contains("Content-Security-Policy"));
        assert!(text.contains("action=\"http://www.google.com/search\""));
        assert!(text.contains("src=\"http://www.google.com/logo.gif\""));

        // Verify legacy IE Google fallback page via offline bridge.
        let bridge = LegacyIeHttpBridge::new(false);
        let raw_req = b"GET / HTTP/1.0\r\nHost: www.google.com\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 4.01; Windows NT)\r\n\r\n";
        let req = LegacyIeHttpBridge::parse_request(raw_req).unwrap();
        assert!(LegacyIeHttpBridge::is_legacy_ie_user_agent(&req.user_agent));
        let out = String::from_utf8(bridge.handle_request(&req, [142, 250, 190, 46])).unwrap();
        assert!(out.starts_with("HTTP/1.0 200 OK\r\n"));
        assert!(out.contains("http://www.google.com/search"));
    }

    fn build_tcp_frame(
        src_ip: [u8; 4],
        src_port: u16,
        dst_ip: [u8; 4],
        dst_port: u16,
        seq: u32,
        ack: u32,
        flags: u8,
        payload: &[u8],
    ) -> Vec<u8> {
        let mut seg = vec![0u8; 20 + payload.len()];
        seg[0..2].copy_from_slice(&src_port.to_be_bytes());
        seg[2..4].copy_from_slice(&dst_port.to_be_bytes());
        seg[4..8].copy_from_slice(&seq.to_be_bytes());
        seg[8..12].copy_from_slice(&ack.to_be_bytes());
        seg[12] = 5 << 4;
        seg[13] = flags;
        seg[14..16].copy_from_slice(&65535u16.to_be_bytes());
        seg[20..].copy_from_slice(payload);
        let csum = tcp_checksum(src_ip, dst_ip, &seg);
        seg[16..18].copy_from_slice(&csum.to_be_bytes());
        build_ipv4_frame(
            DEFAULT_GATEWAY_MAC,
            DEFAULT_GUEST_MAC,
            src_ip,
            dst_ip,
            IP_PROTO_TCP,
            &seg,
        )
    }

    #[test]
    fn tcp_port_80_routes_through_legacy_ie_bridge() {
        let mut stack = offline_nat_stack();
        let remote_ip = [142, 250, 190, 46];
        let guest_port = 50001u16;
        let guest_isn = 1000u32;

        // 1. SYN
        stack.rx_guest_frame(&build_tcp_frame(
            DEFAULT_GUEST_IP,
            guest_port,
            remote_ip,
            80,
            guest_isn,
            0,
            TCP_FLAG_SYN,
            &[],
        ));
        let syn_ack_frames = stack.poll_tx_frames();
        assert_eq!(syn_ack_frames.len(), 1);
        let syn_ack_seg = &syn_ack_frames[0][ETH_HEADER_LEN + 20..];
        let host_isn = u32::from_be_bytes([
            syn_ack_seg[4],
            syn_ack_seg[5],
            syn_ack_seg[6],
            syn_ack_seg[7],
        ]);

        // 2. ACK
        stack.rx_guest_frame(&build_tcp_frame(
            DEFAULT_GUEST_IP,
            guest_port,
            remote_ip,
            80,
            guest_isn + 1,
            host_isn + 1,
            TCP_FLAG_ACK,
            &[],
        ));
        let _ = stack.poll_tx_frames();

        // 3. PSH+ACK with legacy IE HTTP/1.0 GET to www.google.com
        let req = b"GET / HTTP/1.0\r\nHost: www.google.com\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 4.01; Windows NT)\r\n\r\n";
        stack.rx_guest_frame(&build_tcp_frame(
            DEFAULT_GUEST_IP,
            guest_port,
            remote_ip,
            80,
            guest_isn + 1,
            host_isn + 1,
            TCP_FLAG_PSH | TCP_FLAG_ACK,
            req,
        ));
        let resp_frames = stack.poll_tx_frames();
        let mut http_payload = Vec::new();
        let mut saw_fin = false;
        for f in &resp_frames {
            let ip = &f[ETH_HEADER_LEN..];
            let total_len = u16::from_be_bytes([ip[2], ip[3]]) as usize;
            let seg = &ip[20..total_len];
            assert_eq!(tcp_checksum(remote_ip, DEFAULT_GUEST_IP, seg), 0);
            let hdr_len = ((seg[12] >> 4) as usize) * 4;
            if (seg[13] & TCP_FLAG_FIN) != 0 {
                saw_fin = true;
            }
            http_payload.extend_from_slice(&seg[hdr_len..]);
        }
        let body = String::from_utf8_lossy(&http_payload);
        assert!(body.starts_with("HTTP/1.0 200 OK\r\n"));
        assert!(body.contains("http://www.google.com/search"));
        assert!(saw_fin);
    }

    #[test]
    fn wisp_mode_relays_tcp_through_slirp_stack() {
        let mut stack = SlirpNatStack::new(NetBackendMode::Wisp {
            url: "wss://wisp.example/".to_string(),
        });
        let remote_ip = [93, 184, 216, 34];
        stack.dns_cache_insert("example.com", remote_ip, 300);

        let guest_port = 51000u16;
        let guest_isn = 5000u32;

        // SYN -> opens Wisp TCP stream for example.com:80
        stack.rx_guest_frame(&build_tcp_frame(
            DEFAULT_GUEST_IP,
            guest_port,
            remote_ip,
            80,
            guest_isn,
            0,
            TCP_FLAG_SYN,
            &[],
        ));
        let syn_ack = stack.poll_tx_frames();
        assert_eq!(syn_ack.len(), 1);
        let seg = &syn_ack[0][ETH_HEADER_LEN + 20..];
        let host_isn = u32::from_be_bytes([seg[4], seg[5], seg[6], seg[7]]);

        let outbound = stack.wisp_client_mut().unwrap().drain_outbound_packets();
        assert_eq!(outbound.len(), 1);
        assert_eq!(
            WispPacket::decode(&outbound[0]).unwrap(),
            WispPacket::Connect {
                stream_id: 1,
                stream_type: WispStreamType::Tcp,
                dest_port: 80,
                hostname: "example.com".to_string(),
            }
        );

        // Complete handshake + send data
        stack.rx_guest_frame(&build_tcp_frame(
            DEFAULT_GUEST_IP,
            guest_port,
            remote_ip,
            80,
            guest_isn + 1,
            host_isn + 1,
            TCP_FLAG_PSH | TCP_FLAG_ACK,
            b"PING",
        ));
        let _ = stack.poll_tx_frames();
        let data_out = stack.wisp_client_mut().unwrap().drain_outbound_packets();
        assert_eq!(
            WispPacket::decode(&data_out[0]).unwrap(),
            WispPacket::Data {
                stream_id: 1,
                payload: b"PING".to_vec(),
            }
        );

        // Inject server DATA and verify guest receives valid TCP frame with payload "PONG"
        stack
            .wisp_client_mut()
            .unwrap()
            .on_server_packet(
                &WispPacket::Data {
                    stream_id: 1,
                    payload: b"PONG".to_vec(),
                }
                .encode(),
            )
            .unwrap();
        let guest_frames = stack.poll_tx_frames();
        assert_eq!(guest_frames.len(), 1);
        let ip = &guest_frames[0][ETH_HEADER_LEN..];
        let total_len = u16::from_be_bytes([ip[2], ip[3]]) as usize;
        let tcp = &ip[20..total_len];
        assert_eq!(tcp_checksum(remote_ip, DEFAULT_GUEST_IP, tcp), 0);
        let hdr_len = ((tcp[12] >> 4) as usize) * 4;
        assert_eq!(&tcp[hdr_len..], b"PONG");
    }

    #[test]
    fn wisp_vlan_registers_unique_ips_switches_peer_frames_and_dismantles() {
        let mut a = SlirpNatStack::with_guest_name(NetBackendMode::HostNat, "winxp-vlan-a");
        let mut b = SlirpNatStack::with_guest_name(NetBackendMode::HostNat, "win98-vlan-b");
        let pa = a.vlan_peer().cloned().expect("guest A must register");
        let pb = b.vlan_peer().cloned().expect("guest B must register");
        assert_ne!(pa.ip, pb.ip);
        assert_ne!(pa.mac, pb.mac);
        assert_eq!(&pa.ip[0..3], &[10, 0, 2]);
        assert_eq!(&pb.ip[0..3], &[10, 0, 2]);

        // DNS resolves host.wisp -> 10.0.2.2 and peer name -> peer's VLAN IP.
        assert_eq!(a.resolve_a_record("host.wisp"), Some(DEFAULT_GATEWAY_IP));
        assert_eq!(a.resolve_a_record("win98-vlan-b.wisp"), Some(pb.ip));
        assert_eq!(b.resolve_a_record("winxp-vlan-a.wisp"), Some(pa.ip));

        // ARP from A for B's IP returns B's registered MAC.
        let mut arp = vec![0u8; ETH_HEADER_LEN + 28];
        arp[0..6].copy_from_slice(&[0xFF; 6]);
        arp[6..12].copy_from_slice(&pa.mac);
        arp[12..14].copy_from_slice(&ETH_TYPE_ARP.to_be_bytes());
        let p = &mut arp[ETH_HEADER_LEN..];
        p[0..2].copy_from_slice(&1u16.to_be_bytes());
        p[2..4].copy_from_slice(&ETH_TYPE_IPV4.to_be_bytes());
        p[4] = 6;
        p[5] = 4;
        p[6..8].copy_from_slice(&1u16.to_be_bytes());
        p[8..14].copy_from_slice(&pa.mac);
        p[14..18].copy_from_slice(&pa.ip);
        p[24..28].copy_from_slice(&pb.ip);
        a.rx_guest_frame(&arp);
        let arp_replies = a.poll_tx_frames();
        assert!(
            arp_replies.iter().any(|f| {
                f.len() >= ETH_HEADER_LEN + 28
                    && u16::from_be_bytes([f[12], f[13]]) == ETH_TYPE_ARP
                    && &f[ETH_HEADER_LEN + 8..ETH_HEADER_LEN + 14] == &pb.mac
                    && &f[ETH_HEADER_LEN + 14..ETH_HEADER_LEN + 18] == &pb.ip
            }),
            "expected ARP reply from peer B with B's MAC"
        );

        // Unicast IPv4 frame from A destined to B is switched into B's RX queue.
        let mut frame = vec![0u8; ETH_HEADER_LEN + 28];
        frame[0..6].copy_from_slice(&pb.mac);
        frame[6..12].copy_from_slice(&pa.mac);
        frame[12..14].copy_from_slice(&ETH_TYPE_IPV4.to_be_bytes());
        frame[ETH_HEADER_LEN] = 0x45;
        frame[ETH_HEADER_LEN + 2..ETH_HEADER_LEN + 4].copy_from_slice(&28u16.to_be_bytes());
        frame[ETH_HEADER_LEN + 9] = IP_PROTO_UDP;
        frame[ETH_HEADER_LEN + 12..ETH_HEADER_LEN + 16].copy_from_slice(&pa.ip);
        frame[ETH_HEADER_LEN + 16..ETH_HEADER_LEN + 20].copy_from_slice(&pb.ip);
        a.rx_guest_frame(&frame);
        let rx_b = b.poll_tx_frames();
        assert!(rx_b.iter().any(|f| f == &frame), "expected peer B to receive switched frame");

        // Dismantling B unregisters it and blocks DNS/routing.
        b.dismantle();
        assert!(b.vlan_peer().is_none());
        assert_eq!(a.resolve_a_record("win98-vlan-b.wisp"), None);
        b.rx_guest_frame(&arp);
        assert!(b.poll_tx_frames().is_empty());
    }

    #[test]
    fn wisp_vlan_host_route_forwards_gateway_tcp_to_loopback() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback listener");
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();

        let mut cfg = SlirpConfig::default();
        cfg.legacy_ie_bridge_enabled = false;
        cfg.allow_host_io = true;
        let mut stack = SlirpNatStack::with_config(NetBackendMode::HostNat, cfg);
        let peer_ip = stack.vlan_peer().unwrap().ip;

        let syn = build_tcp_frame(peer_ip, 50123, DEFAULT_GATEWAY_IP, port, 1000, 0, TCP_FLAG_SYN, &[]);
        stack.rx_guest_frame(&syn);
        let replies = stack.poll_tx_frames();
        assert!(
            replies.iter().any(|f| {
                f.len() >= ETH_HEADER_LEN + 40
                    && f[ETH_HEADER_LEN + 9] == IP_PROTO_TCP
                    && (f[ETH_HEADER_LEN + 33] & (TCP_FLAG_SYN | TCP_FLAG_ACK)) == (TCP_FLAG_SYN | TCP_FLAG_ACK)
            }),
            "expected SYN-ACK from host loopback route via 10.0.2.2:{port}"
        );
    }
}
