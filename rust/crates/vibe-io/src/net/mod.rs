//! Network, Wisp v1/v2, RetroProxy, and Guest Winsock HLE I/O subsystem.
//!
//! Zero external crate dependencies; compiles for both `x86_64` and `wasm32-unknown-unknown`.

pub mod relay;
pub mod retro_proxy;
pub mod winsock;
pub use relay as wisp;

use std::fmt;

pub use retro_proxy::{
    HttpRequest, HttpResponse, HttpVersion, MODERN_USER_AGENT, ParseStatus, SearchResult,
    TransformOptions, build_guest_http_response, decode_chunked, downgrade_css, downgrade_html,
    encode_windows1252, parse_http_request, parse_http_response, transform_response,
};
pub use winsock::{
    AddrInfo, HostEnt, OutAction, SelectResult, SyntheticDnsPool, WinsockEngine, WsaData,
};
pub use wisp::{
    StreamType, VlanEvent, WispExtension, WispInfo, WispMux, WispMuxEvent, WispPacket, WispVersion,
};

/// IPv4 address stored in network byte order (big-endian octets).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct Ipv4Addr(pub [u8; 4]);

impl Ipv4Addr {
    pub const UNSPECIFIED: Self = Self([0, 0, 0, 0]);
    pub const LOCALHOST: Self = Self([127, 0, 0, 1]);
    pub const BROADCAST: Self = Self([255, 255, 255, 255]);
    pub const GUEST_IP: Self = Self([10, 0, 2, 15]);
    pub const GATEWAY_IP: Self = Self([10, 0, 2, 2]);
    pub const DNS_IP: Self = Self([10, 0, 2, 3]);
    pub const SUBNET_MASK: Self = Self([255, 255, 255, 0]);
    /// Base of the 198.18.0.0/15 benchmarking range used for synthetic DNS answers.
    pub const SYNTHETIC_BASE: Self = Self([198, 18, 0, 0]);

    #[inline]
    pub const fn new(a: u8, b: u8, c: u8, d: u8) -> Self {
        Self([a, b, c, d])
    }

    #[inline]
    pub const fn octets(self) -> [u8; 4] {
        self.0
    }

    /// Creates an IPv4 address from a host-order `u32` (e.g. `0x0A00_020F` -> `10.0.2.15`).
    #[inline]
    pub const fn from_bits(bits: u32) -> Self {
        Self(bits.to_be_bytes())
    }

    /// Returns the host-order `u32` representation (e.g. `10.0.2.15` -> `0x0A00_020F`).
    #[inline]
    pub const fn to_bits(self) -> u32 {
        u32::from_be_bytes(self.0)
    }

    #[inline]
    pub const fn from_be_bytes(bytes: [u8; 4]) -> Self {
        Self(bytes)
    }

    #[inline]
    pub const fn to_be_bytes(self) -> [u8; 4] {
        self.0
    }

    #[inline]
    pub const fn is_unspecified(self) -> bool {
        self.to_bits() == 0
    }

    #[inline]
    pub const fn is_loopback(self) -> bool {
        self.0[0] == 127
    }

    #[inline]
    pub const fn is_broadcast(self) -> bool {
        self.to_bits() == 0xFFFF_FFFF
    }

    #[inline]
    pub const fn is_multicast(self) -> bool {
        (self.0[0] & 0xF0) == 0xE0
    }

    /// Returns true if the address falls in `198.18.0.0/15` (synthetic DNS pool).
    #[inline]
    pub const fn is_synthetic(self) -> bool {
        (self.to_bits() & 0xFFFE_0000) == 0xC612_0000
    }

    /// Parses a dotted-quad IPv4 string such as `"10.0.2.15"`.
    pub fn parse(s: &str) -> Option<Self> {
        let mut parts = s.split('.');
        let a = parse_octet(parts.next()?)?;
        let b = parse_octet(parts.next()?)?;
        let c = parse_octet(parts.next()?)?;
        let d = parse_octet(parts.next()?)?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self([a, b, c, d]))
    }
}

fn parse_octet(s: &str) -> Option<u8> {
    if s.is_empty() || s.len() > 3 {
        return None;
    }
    if s.len() > 1 && s.starts_with('0') {
        return None;
    }
    let mut val: u16 = 0;
    for b in s.bytes() {
        if !b.is_ascii_digit() {
            return None;
        }
        val = val * 10 + u16::from(b - b'0');
    }
    if val <= 255 { Some(val as u8) } else { None }
}

impl fmt::Display for Ipv4Addr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}.{}", self.0[0], self.0[1], self.0[2], self.0[3])
    }
}

impl From<[u8; 4]> for Ipv4Addr {
    fn from(bytes: [u8; 4]) -> Self {
        Self(bytes)
    }
}

impl From<u32> for Ipv4Addr {
    fn from(bits: u32) -> Self {
        Self::from_bits(bits)
    }
}

/// IPv4 socket address (address + TCP/UDP port).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct SocketAddrV4 {
    pub ip: Ipv4Addr,
    pub port: u16,
}

impl SocketAddrV4 {
    #[inline]
    pub const fn new(ip: Ipv4Addr, port: u16) -> Self {
        Self { ip, port }
    }

    #[inline]
    pub const fn ip(self) -> Ipv4Addr {
        self.ip
    }

    #[inline]
    pub const fn port(self) -> u16 {
        self.port
    }

    /// Parses `"a.b.c.d:port"`.
    pub fn parse(s: &str) -> Option<Self> {
        let (ip_str, port_str) = s.rsplit_once(':')?;
        let ip = Ipv4Addr::parse(ip_str)?;
        let port = port_str.parse::<u16>().ok()?;
        Some(Self { ip, port })
    }
}

impl fmt::Display for SocketAddrV4 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}", self.ip, self.port)
    }
}

/// Errors produced by the network subsystem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NetError {
    InvalidPacket(&'static str),
    Truncated,
    UnsupportedVersion(u8),
    UnknownStream(u32),
    StreamClosed,
    BufferFull,
    InvalidAddress(String),
    MalformedHttp(&'static str),
    Winsock(i32),
    Protocol(String),
}

impl fmt::Display for NetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidPacket(msg) => write!(f, "invalid packet: {msg}"),
            Self::Truncated => write!(f, "truncated packet"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported protocol version: {v}"),
            Self::UnknownStream(id) => write!(f, "unknown stream id: {id}"),
            Self::StreamClosed => write!(f, "stream closed"),
            Self::BufferFull => write!(f, "buffer full"),
            Self::InvalidAddress(addr) => write!(f, "invalid address: {addr}"),
            Self::MalformedHttp(msg) => write!(f, "malformed HTTP: {msg}"),
            Self::Winsock(code) => write!(f, "winsock error: {code}"),
            Self::Protocol(msg) => write!(f, "protocol error: {msg}"),
        }
    }
}

impl std::error::Error for NetError {}

/// Convenience result alias for the network subsystem.
pub type NetResult<T> = Result<T, NetError>;

/// Accumulates big-endian 16-bit one's complement words into `initial`.
pub fn checksum_accum(data: &[u8], initial: u32) -> u32 {
    let mut sum = initial;
    let mut chunks = data.chunks_exact(2);
    for pair in &mut chunks {
        sum += u32::from(u16::from_be_bytes([pair[0], pair[1]]));
    }
    if let Some(&last) = chunks.remainder().first() {
        sum += u32::from(last) << 8;
    }
    sum
}

/// Folds carries and returns the one's complement 16-bit checksum.
#[inline]
pub fn checksum_finish(mut sum: u32) -> u16 {
    while (sum >> 16) != 0 {
        sum = (sum & 0xFFFF) + (sum >> 16);
    }
    !(sum as u16)
}

/// Computes an RFC 1071 Internet checksum over `data`.
#[inline]
pub fn internet_checksum(data: &[u8]) -> u16 {
    checksum_finish(checksum_accum(data, 0))
}

/// Computes an IPv4 header checksum. Callers should zero bytes 10..12 before computing.
#[inline]
pub fn ipv4_checksum(header: &[u8]) -> u16 {
    internet_checksum(header)
}

/// Computes a transport-layer checksum with an IPv4 pseudo-header (TCP proto 6, UDP proto 17).
pub fn transport_checksum(src: Ipv4Addr, dst: Ipv4Addr, proto: u8, segment: &[u8]) -> u16 {
    let src_bits = src.to_bits();
    let dst_bits = dst.to_bits();
    let mut sum: u32 = 0;
    sum += (src_bits >> 16) & 0xFFFF;
    sum += src_bits & 0xFFFF;
    sum += (dst_bits >> 16) & 0xFFFF;
    sum += dst_bits & 0xFFFF;
    sum += u32::from(proto);
    sum += segment.len() as u32;
    checksum_finish(checksum_accum(segment, sum))
}

/// Computes a TCP segment checksum over IPv4. Callers should zero bytes 16..18 before computing.
#[inline]
pub fn tcp_checksum(src: Ipv4Addr, dst: Ipv4Addr, tcp_segment: &[u8]) -> u16 {
    transport_checksum(src, dst, 6, tcp_segment)
}

/// Computes a UDP datagram checksum over IPv4. Returns `0xFFFF` when the raw sum is `0` per RFC 768.
#[inline]
pub fn udp_checksum(src: Ipv4Addr, dst: Ipv4Addr, udp_segment: &[u8]) -> u16 {
    let sum = transport_checksum(src, dst, 17, udp_segment);
    if sum == 0 { 0xFFFF } else { sum }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipv4_parse_and_format() {
        let ip = Ipv4Addr::parse("10.0.2.15").unwrap();
        assert_eq!(ip, Ipv4Addr::GUEST_IP);
        assert_eq!(ip.to_bits(), 0x0A00_020F);
        assert_eq!(ip.to_string(), "10.0.2.15");
        assert!(Ipv4Addr::new(198, 18, 0, 1).is_synthetic());
        assert!(Ipv4Addr::new(198, 19, 255, 254).is_synthetic());
        assert!(!Ipv4Addr::new(198, 20, 0, 1).is_synthetic());
        assert!(Ipv4Addr::parse("256.0.0.1").is_none());
        assert!(Ipv4Addr::parse("01.2.3.4").is_none());
        assert!(Ipv4Addr::parse("1.2.3").is_none());
    }

    #[test]
    fn socket_addr_parse_and_format() {
        let addr = SocketAddrV4::parse("10.0.2.2:8080").unwrap();
        assert_eq!(addr.ip(), Ipv4Addr::GATEWAY_IP);
        assert_eq!(addr.port(), 8080);
        assert_eq!(addr.to_string(), "10.0.2.2:8080");
        assert!(SocketAddrV4::parse("10.0.2.2").is_none());
    }

    #[test]
    fn rfc1071_ipv4_header_checksum() {
        // Standard RFC 1071 / Wikipedia IPv4 header example: expected checksum 0xB861
        let mut hdr: [u8; 20] = [
            0x45, 0x00, 0x00, 0x73, 0x00, 0x00, 0x40, 0x00, 0x40, 0x11, 0x00, 0x00, 0xC0, 0xA8,
            0x00, 0x01, 0xC0, 0xA8, 0x00, 0xC7,
        ];
        let sum = ipv4_checksum(&hdr);
        assert_eq!(sum, 0xB861);
        hdr[10..12].copy_from_slice(&sum.to_be_bytes());
        assert_eq!(ipv4_checksum(&hdr), 0);
    }

    #[test]
    fn tcp_and_udp_checksums_roundtrip() {
        let src = Ipv4Addr::GUEST_IP;
        let dst = Ipv4Addr::GATEWAY_IP;

        // Minimal 20-byte TCP SYN + 3-byte odd payload
        let mut tcp = vec![
            0x30, 0x39, 0x00, 0x50, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x50, 0x02,
            0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00, b'a', b'b', b'c',
        ];
        let csum = tcp_checksum(src, dst, &tcp);
        tcp[16..18].copy_from_slice(&csum.to_be_bytes());
        assert_eq!(tcp_checksum(src, dst, &tcp), 0);

        // Minimal 8-byte UDP header + 5-byte payload
        let mut udp = vec![
            0x13, 0x88, 0x00, 0x35, 0x00, 0x0D, 0x00, 0x00, b'h', b'e', b'l', b'l', b'o',
        ];
        let ucsum = udp_checksum(src, dst, &udp);
        assert_ne!(ucsum, 0);
        udp[6..8].copy_from_slice(&ucsum.to_be_bytes());
        assert_eq!(transport_checksum(src, dst, 17, &udp), 0);
    }
}
