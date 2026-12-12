//! Exact Winsock 2.2 (`ws2_32.dll`) hot networking APIs with a deterministic
//! in-memory loopback TCP/UDP virtual fabric.

use std::collections::{HashMap, VecDeque};

// ---------------------------------------------------------------------------
// Winsock 2.2 constants and error codes
// ---------------------------------------------------------------------------

pub type SocketHandle = u64;

pub const INVALID_SOCKET: SocketHandle = u64::MAX;
pub const SOCKET_ERROR: i32 = -1;

// Error codes (exact WinError / Winsock 2.2 values)
pub const WSA_NO_ERROR: i32 = 0;
pub const WSAEINTR: i32 = 10004;
pub const WSAEACCES: i32 = 10013;
pub const WSAEFAULT: i32 = 10014;
pub const WSAEINVAL: i32 = 10022;
pub const WSAEMFILE: i32 = 10024;
pub const WSAEWOULDBLOCK: i32 = 10035;
pub const WSAEINPROGRESS: i32 = 10036;
pub const WSAEALREADY: i32 = 10037;
pub const WSAENOTSOCK: i32 = 10038;
pub const WSAEDESTADDRREQ: i32 = 10039;
pub const WSAEMSGSIZE: i32 = 10040;
pub const WSAEPROTOTYPE: i32 = 10041;
pub const WSAENOPROTOOPT: i32 = 10042;
pub const WSAEPROTONOSUPPORT: i32 = 10043;
pub const WSAESOCKTNOSUPPORT: i32 = 10044;
pub const WSAEOPNOTSUPP: i32 = 10045;
pub const WSAEAFNOSUPPORT: i32 = 10047;
pub const WSAEADDRINUSE: i32 = 10048;
pub const WSAEADDRNOTAVAIL: i32 = 10049;
pub const WSAENETDOWN: i32 = 10050;
pub const WSAENETUNREACH: i32 = 10051;
pub const WSAECONNABORTED: i32 = 10053;
pub const WSAECONNRESET: i32 = 10054;
pub const WSAENOBUFS: i32 = 10055;
pub const WSAEISCONN: i32 = 10056;
pub const WSAENOTCONN: i32 = 10057;
pub const WSAESHUTDOWN: i32 = 10058;
pub const WSAETIMEDOUT: i32 = 10060;
pub const WSAECONNREFUSED: i32 = 10061;
pub const WSAEHOSTUNREACH: i32 = 10065;
pub const WSASYSNOTREADY: i32 = 10091;
pub const WSAVERNOTSUPPORTED: i32 = 10092;
pub const WSANOTINITIALISED: i32 = 10093;
pub const WSAHOST_NOT_FOUND: i32 = 11001;
pub const WSATRY_AGAIN: i32 = 11002;
pub const WSANO_RECOVERY: i32 = 11003;
pub const WSANO_DATA: i32 = 11004;

// Address families
pub const AF_UNSPEC: i32 = 0;
pub const AF_INET: i32 = 2;
pub const AF_INET6: i32 = 23;

// Socket types
pub const SOCK_STREAM: i32 = 1;
pub const SOCK_DGRAM: i32 = 2;
pub const SOCK_RAW: i32 = 3;

// Protocols
pub const IPPROTO_IP: i32 = 0;
pub const IPPROTO_ICMP: i32 = 1;
pub const IPPROTO_TCP: i32 = 6;
pub const IPPROTO_UDP: i32 = 17;
pub const IPPROTO_IPV6: i32 = 41;

// Shutdown modes
pub const SD_RECEIVE: i32 = 0;
pub const SD_SEND: i32 = 1;
pub const SD_BOTH: i32 = 2;

// Message flags
pub const MSG_OOB: u32 = 0x0001;
pub const MSG_PEEK: u32 = 0x0002;
pub const MSG_DONTROUTE: u32 = 0x0004;
pub const MSG_WAITALL: u32 = 0x0008;

// Socket option levels and option names
pub const SOL_SOCKET: i32 = 0xFFFF;
pub const SO_ACCEPTCONN: i32 = 0x0002;
pub const SO_REUSEADDR: i32 = 0x0004;
pub const SO_KEEPALIVE: i32 = 0x0008;
pub const SO_BROADCAST: i32 = 0x0020;
pub const SO_LINGER: i32 = 0x0080;
pub const SO_SNDBUF: i32 = 0x1001;
pub const SO_RCVBUF: i32 = 0x1002;
pub const SO_SNDTIMEO: i32 = 0x1005;
pub const SO_RCVTIMEO: i32 = 0x1006;
pub const SO_ERROR: i32 = 0x1007;
pub const SO_TYPE: i32 = 0x1008;
pub const TCP_NODELAY: i32 = 0x0001;
pub const IPV6_V6ONLY: i32 = 27;

// ioctlsocket commands
pub const FIONBIO: u32 = 0x8004_667E;
pub const FIONREAD: u32 = 0x4004_667F;
pub const SIOCATMARK: u32 = 0x4004_7307;

// WSAPoll event bitmasks
pub const POLLRDNORM: i16 = 0x0100;
pub const POLLRDBAND: i16 = 0x0200;
pub const POLLIN: i16 = POLLRDNORM | POLLRDBAND;
pub const POLLPRI: i16 = 0x0400;
pub const POLLWRNORM: i16 = 0x0010;
pub const POLLOUT: i16 = POLLWRNORM;
pub const POLLWRBAND: i16 = 0x0020;
pub const POLLERR: i16 = 0x0001;
pub const POLLHUP: i16 = 0x0002;
pub const POLLNVAL: i16 = 0x0004;

// WSAAsyncSelect / WSAEventSelect event masks
pub const FD_READ: u32 = 0x0001;
pub const FD_WRITE: u32 = 0x0002;
pub const FD_OOB: u32 = 0x0004;
pub const FD_ACCEPT: u32 = 0x0008;
pub const FD_CONNECT: u32 = 0x0010;
pub const FD_CLOSE: u32 = 0x0020;

// getaddrinfo / getnameinfo flags
pub const AI_PASSIVE: u32 = 0x0001;
pub const AI_CANONNAME: u32 = 0x0002;
pub const AI_NUMERICHOST: u32 = 0x0004;
pub const AI_NUMERICSERV: u32 = 0x0008;

pub const NI_NOFQDN: u32 = 0x01;
pub const NI_NUMERICHOST: u32 = 0x02;
pub const NI_NAMEREQD: u32 = 0x04;
pub const NI_NUMERICSERV: u32 = 0x08;
pub const NI_DGRAM: u32 = 0x10;

pub const SOMAXCONN: i32 = 0x7FFF_FFFF;

const DEFAULT_BUF_SIZE: u32 = 65536;
const EPHEMERAL_PORT_START: u16 = 49152;
const EPHEMERAL_PORT_END: u16 = 65535;
const MAX_BACKLOG: usize = 128;

// ---------------------------------------------------------------------------
// Byte-order and IP address formatting/parsing helpers
// ---------------------------------------------------------------------------

/// Pack minor (high byte) and major (low byte) Winsock version into a `WORD`.
#[inline]
pub const fn make_word(low: u8, high: u8) -> u16 {
    (low as u16) | ((high as u16) << 8)
}

/// Convert a 16-bit integer from host byte order to network (big-endian) byte order.
#[inline]
pub const fn htons(hostshort: u16) -> u16 {
    hostshort.to_be()
}

/// Convert a 16-bit integer from network (big-endian) byte order to host byte order.
#[inline]
pub const fn ntohs(netshort: u16) -> u16 {
    u16::from_be(netshort)
}

/// Convert a 32-bit integer from host byte order to network (big-endian) byte order.
#[inline]
pub const fn htonl(hostlong: u32) -> u32 {
    hostlong.to_be()
}

/// Convert a 32-bit integer from network (big-endian) byte order to host byte order.
#[inline]
pub const fn ntohl(netlong: u32) -> u32 {
    u32::from_be(netlong)
}

/// Raw IPv4 or IPv6 address bytes in network byte order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IpAddrBytes {
    V4([u8; 4]),
    V6([u8; 16]),
}

/// Parse an IPv4 dotted-quad string into 4 bytes.
pub fn parse_ipv4(src: &str) -> Option<[u8; 4]> {
    let mut parts = src.split('.');
    let mut out = [0u8; 4];
    for slot in &mut out {
        let part = parts.next()?;
        if part.is_empty() || (part.len() > 1 && part.starts_with('0')) {
            return None;
        }
        if !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *slot = part.parse::<u8>().ok()?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some(out)
}

/// Parse an IPv6 text address (including `::` compression and IPv4-mapped tails) into 16 bytes.
pub fn parse_ipv6(src: &str) -> Option<[u8; 16]> {
    if src.is_empty() {
        return None;
    }
    // Split on "::" at most once.
    let (head_str, tail_str, has_compress) = if let Some(idx) = src.find("::") {
        let head = &src[..idx];
        let tail = &src[idx + 2..];
        if tail.contains("::") {
            return None;
        }
        (head, tail, true)
    } else {
        (src, "", false)
    };

    let parse_groups = |s: &str, allow_ipv4_tail: bool| -> Option<Vec<u16>> {
        if s.is_empty() {
            return Some(Vec::new());
        }
        let tokens: Vec<&str> = s.split(':').collect();
        let mut groups = Vec::with_capacity(tokens.len() + 1);
        for (i, tok) in tokens.iter().enumerate() {
            if tok.is_empty() {
                return None;
            }
            if allow_ipv4_tail && i + 1 == tokens.len() && tok.contains('.') {
                let v4 = parse_ipv4(tok)?;
                groups.push(u16::from_be_bytes([v4[0], v4[1]]));
                groups.push(u16::from_be_bytes([v4[2], v4[3]]));
            } else {
                if tok.len() > 4 || !tok.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                groups.push(u16::from_str_radix(tok, 16).ok()?);
            }
        }
        Some(groups)
    };

    let head = parse_groups(head_str, !has_compress)?;
    let tail = if has_compress {
        parse_groups(tail_str, true)?
    } else {
        Vec::new()
    };

    let total = head.len() + tail.len();
    let words: [u16; 8] = if has_compress {
        if total >= 8 {
            return None;
        }
        let mut w = [0u16; 8];
        for (i, &val) in head.iter().enumerate() {
            w[i] = val;
        }
        let tail_start = 8 - tail.len();
        for (i, &val) in tail.iter().enumerate() {
            w[tail_start + i] = val;
        }
        w
    } else {
        if total != 8 {
            return None;
        }
        let mut w = [0u16; 8];
        w.copy_from_slice(&head);
        w
    };

    let mut out = [0u8; 16];
    for (i, word) in words.iter().enumerate() {
        let b = word.to_be_bytes();
        out[i * 2] = b[0];
        out[i * 2 + 1] = b[1];
    }
    Some(out)
}

/// Format 4 IPv4 bytes as dotted-quad decimal.
pub fn format_ipv4(addr: [u8; 4]) -> String {
    format!("{}.{}.{}.{}", addr[0], addr[1], addr[2], addr[3])
}

/// Format 16 IPv6 bytes in RFC 5952 canonical compressed form.
pub fn format_ipv6(addr: [u8; 16]) -> String {
    let mut words = [0u16; 8];
    for i in 0..8 {
        words[i] = u16::from_be_bytes([addr[i * 2], addr[i * 2 + 1]]);
    }

    // IPv4-mapped IPv6 (::ffff:a.b.c.d)
    if words[0..5] == [0, 0, 0, 0, 0] && words[5] == 0xFFFF {
        return format!(
            "::ffff:{}.{}.{}.{}",
            addr[12], addr[13], addr[14], addr[15]
        );
    }

    // Find longest run of >= 2 consecutive zero words.
    let mut best_start = 0usize;
    let mut best_len = 0usize;
    let mut i = 0usize;
    while i < 8 {
        if words[i] == 0 {
            let start = i;
            while i < 8 && words[i] == 0 {
                i += 1;
            }
            let len = i - start;
            if len >= 2 && len > best_len {
                best_start = start;
                best_len = len;
            }
        } else {
            i += 1;
        }
    }

    let mut out = String::new();
    let mut idx = 0usize;
    while idx < 8 {
        if best_len > 0 && idx == best_start {
            out.push_str("::");
            idx += best_len;
        } else {
            if !out.is_empty() && !out.ends_with("::") {
                out.push(':');
            }
            out.push_str(&format!("{:x}", words[idx]));
            idx += 1;
        }
    }
    out
}

/// Winsock `inet_pton`: convert text IPv4 or IPv6 address to binary form.
pub fn inet_pton(af: i32, src: &str) -> Result<IpAddrBytes, i32> {
    match af {
        AF_INET => parse_ipv4(src).map(IpAddrBytes::V4).ok_or(WSAEINVAL),
        AF_INET6 => parse_ipv6(src).map(IpAddrBytes::V6).ok_or(WSAEINVAL),
        _ => Err(WSAEAFNOSUPPORT),
    }
}

/// Winsock `inet_ntop`: convert binary IPv4 or IPv6 address to text form.
pub fn inet_ntop(af: i32, addr: &IpAddrBytes) -> Result<String, i32> {
    match (af, addr) {
        (AF_INET, IpAddrBytes::V4(v4)) => Ok(format_ipv4(*v4)),
        (AF_INET6, IpAddrBytes::V6(v6)) => Ok(format_ipv6(*v6)),
        (AF_INET, _) | (AF_INET6, _) => Err(WSAEINVAL),
        _ => Err(WSAEAFNOSUPPORT),
    }
}

// ---------------------------------------------------------------------------
// Public Winsock data structures
// ---------------------------------------------------------------------------

/// Result of `WSAStartup`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsaData {
    pub w_version: u16,
    pub w_high_version: u16,
    pub description: String,
    pub system_status: String,
    pub max_sockets: u16,
    pub max_udp_dg: u16,
}

/// Socket endpoint address (`SOCKADDR_IN` or `SOCKADDR_IN6`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SockAddr {
    V4 {
        addr: [u8; 4],
        port: u16,
    },
    V6 {
        addr: [u8; 16],
        port: u16,
        flowinfo: u32,
        scope_id: u32,
    },
}

impl SockAddr {
    pub const fn v4(addr: [u8; 4], port: u16) -> Self {
        Self::V4 { addr, port }
    }

    pub const fn v6(addr: [u8; 16], port: u16) -> Self {
        Self::V6 {
            addr,
            port,
            flowinfo: 0,
            scope_id: 0,
        }
    }

    pub const fn family(&self) -> i32 {
        match self {
            Self::V4 { .. } => AF_INET,
            Self::V6 { .. } => AF_INET6,
        }
    }

    pub const fn port(&self) -> u16 {
        match self {
            Self::V4 { port, .. } | Self::V6 { port, .. } => *port,
        }
    }

    pub fn with_port(self, new_port: u16) -> Self {
        match self {
            Self::V4 { addr, .. } => Self::V4 {
                addr,
                port: new_port,
            },
            Self::V6 {
                addr,
                flowinfo,
                scope_id,
                ..
            } => Self::V6 {
                addr,
                port: new_port,
                flowinfo,
                scope_id,
            },
        }
    }

    pub fn is_unspecified(&self) -> bool {
        match self {
            Self::V4 { addr, .. } => *addr == [0, 0, 0, 0],
            Self::V6 { addr, .. } => *addr == [0; 16],
        }
    }

    pub fn is_loopback(&self) -> bool {
        match self {
            Self::V4 { addr, .. } => addr[0] == 127,
            Self::V6 { addr, .. } => {
                *addr == [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]
            }
        }
    }

    pub fn ip_string(&self) -> String {
        match self {
            Self::V4 { addr, .. } => format_ipv4(*addr),
            Self::V6 { addr, .. } => format_ipv6(*addr),
        }
    }

    pub fn ip_bytes(&self) -> IpAddrBytes {
        match self {
            Self::V4 { addr, .. } => IpAddrBytes::V4(*addr),
            Self::V6 { addr, .. } => IpAddrBytes::V6(*addr),
        }
    }
}

/// Typed socket option value for `setsockopt` / `getsockopt`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SockOptVal {
    Bool(bool),
    Int(i32),
    U32(u32),
    Linger { onoff: bool, linger_secs: u16 },
}

impl SockOptVal {
    fn as_bool(self) -> Option<bool> {
        match self {
            Self::Bool(b) => Some(b),
            Self::Int(v) => Some(v != 0),
            Self::U32(v) => Some(v != 0),
            Self::Linger { .. } => None,
        }
    }

    fn as_u32(self) -> Option<u32> {
        match self {
            Self::U32(v) => Some(v),
            Self::Int(v) if v >= 0 => Some(v as u32),
            Self::Bool(b) => Some(if b { 1 } else { 0 }),
            _ => None,
        }
    }
}

/// `WSAPOLLFD` descriptor for `WSAPoll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WsaPollFd {
    pub fd: SocketHandle,
    pub events: i16,
    pub revents: i16,
}

/// `FD_SET` descriptor for `select`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FdSet {
    pub fds: Vec<SocketHandle>,
}

impl FdSet {
    pub fn new() -> Self {
        Self { fds: Vec::new() }
    }

    pub fn set(&mut self, fd: SocketHandle) {
        if !self.fds.contains(&fd) {
            self.fds.push(fd);
        }
    }

    pub fn is_set(&self, fd: SocketHandle) -> bool {
        self.fds.contains(&fd)
    }

    pub fn clear(&mut self, fd: SocketHandle) {
        self.fds.retain(|&x| x != fd);
    }
}

/// `TIMEVAL` for `select`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TimeVal {
    pub tv_sec: i64,
    pub tv_usec: i64,
}

/// Registered `WSAAsyncSelect` notification binding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AsyncSelectReg {
    pub hwnd: u64,
    pub wmsg: u32,
    pub events: u32,
}

/// Registered `WSAEventSelect` notification binding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EventSelectReg {
    pub event_handle: u64,
    pub events: u32,
}

/// Pending window message posted by `WSAAsyncSelect`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AsyncSelectMessage {
    pub hwnd: u64,
    pub wmsg: u32,
    pub socket: SocketHandle,
    pub event: u32,
    pub error: u16,
}

/// `ADDRINFO` hints for `getaddrinfo`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AddrInfoHints {
    pub flags: u32,
    pub family: i32,
    pub socktype: i32,
    pub protocol: i32,
}

/// `ADDRINFO` result entry returned by `getaddrinfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddrInfo {
    pub flags: u32,
    pub family: i32,
    pub socktype: i32,
    pub protocol: i32,
    pub canonname: Option<String>,
    pub addr: SockAddr,
}

/// Snapshot of a TCP socket for `iphlpapi::GetTcpTable2`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TcpSocketSnapshot {
    pub handle: SocketHandle,
    pub state: u32,
    pub local_addr: SockAddr,
    pub remote_addr: Option<SockAddr>,
    pub owning_pid: u32,
}

/// Snapshot of a UDP socket for `iphlpapi::GetUdpTable`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UdpSocketSnapshot {
    pub handle: SocketHandle,
    pub local_addr: SockAddr,
}

// ---------------------------------------------------------------------------
// Internal socket state machine
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SocketState {
    Created,
    Bound,
    Listening,
    Connected,
    Closed,
}

#[derive(Debug, Clone)]
struct SocketOptions {
    reuse_addr: bool,
    tcp_nodelay: bool,
    keep_alive: bool,
    broadcast: bool,
    ipv6_v6only: bool,
    rcvbuf: u32,
    sndbuf: u32,
    rcvtimeo_ms: u32,
    sndtimeo_ms: u32,
    linger: (bool, u16),
    last_so_error: i32,
}

impl Default for SocketOptions {
    fn default() -> Self {
        Self {
            reuse_addr: false,
            tcp_nodelay: false,
            keep_alive: false,
            broadcast: false,
            ipv6_v6only: true,
            rcvbuf: DEFAULT_BUF_SIZE,
            sndbuf: DEFAULT_BUF_SIZE,
            rcvtimeo_ms: 0,
            sndtimeo_ms: 0,
            linger: (false, 0),
            last_so_error: 0,
        }
    }
}

#[derive(Debug, Clone)]
struct SocketEntry {
    family: i32,
    socktype: i32,
    protocol: i32,
    state: SocketState,
    non_blocking: bool,
    local_addr: Option<SockAddr>,
    peer_addr: Option<SockAddr>,
    peer_handle: Option<SocketHandle>,
    peer_closed: bool,
    shutdown_recv: bool,
    shutdown_send: bool,
    backlog: usize,
    accept_queue: VecDeque<SocketHandle>,
    recv_buf: VecDeque<u8>,
    dgram_queue: VecDeque<(SockAddr, Vec<u8>)>,
    opts: SocketOptions,
    async_select: Option<AsyncSelectReg>,
    event_select: Option<EventSelectReg>,
    pending_events: u32,
    owning_pid: u32,
}

impl SocketEntry {
    fn new(family: i32, socktype: i32, protocol: i32, owning_pid: u32) -> Self {
        Self {
            family,
            socktype,
            protocol,
            state: SocketState::Created,
            non_blocking: false,
            local_addr: None,
            peer_addr: None,
            peer_handle: None,
            peer_closed: false,
            shutdown_recv: false,
            shutdown_send: false,
            backlog: 0,
            accept_queue: VecDeque::new(),
            recv_buf: VecDeque::new(),
            dgram_queue: VecDeque::new(),
            opts: SocketOptions::default(),
            async_select: None,
            event_select: None,
            pending_events: 0,
            owning_pid,
        }
    }

    fn is_readable(&self) -> bool {
        match self.socktype {
            SOCK_STREAM => match self.state {
                SocketState::Listening => !self.accept_queue.is_empty(),
                SocketState::Connected => {
                    !self.recv_buf.is_empty() || self.peer_closed || self.shutdown_recv
                }
                _ => false,
            },
            SOCK_DGRAM => !self.dgram_queue.is_empty(),
            _ => false,
        }
    }

    fn is_writable(&self) -> bool {
        match self.socktype {
            SOCK_STREAM => {
                self.state == SocketState::Connected && !self.shutdown_send && !self.peer_closed
            }
            SOCK_DGRAM => self.state != SocketState::Closed,
            _ => false,
        }
    }
}

// ---------------------------------------------------------------------------
// WinsockHost
// ---------------------------------------------------------------------------

/// Stateful Winsock 2.2 host implementing socket lifecycle, in-memory loopback
/// TCP/UDP fabric, `select`/`WSAPoll`, `WSAAsyncSelect`/`WSAEventSelect`,
/// and `getaddrinfo`/`getnameinfo`.
#[derive(Debug, Clone)]
pub struct WinsockHost {
    startup_count: u32,
    last_error: i32,
    next_handle: SocketHandle,
    next_ephemeral_port: u16,
    current_pid: u32,
    sockets: HashMap<SocketHandle, SocketEntry>,
    async_messages: VecDeque<AsyncSelectMessage>,
    hosts_override: HashMap<String, Vec<IpAddrBytes>>,
}

impl Default for WinsockHost {
    fn default() -> Self {
        Self::new()
    }
}

impl WinsockHost {
    pub fn new() -> Self {
        let mut hosts_override = HashMap::new();
        hosts_override.insert(
            "localhost".to_string(),
            vec![
                IpAddrBytes::V4([127, 0, 0, 1]),
                IpAddrBytes::V6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]),
            ],
        );
        Self {
            startup_count: 0,
            last_error: WSA_NO_ERROR,
            next_handle: 0x100,
            next_ephemeral_port: EPHEMERAL_PORT_START,
            current_pid: 1000,
            sockets: HashMap::new(),
            async_messages: VecDeque::new(),
            hosts_override,
        }
    }

    /// Set the PID stamped onto newly created sockets (visible in `GetTcpTable2`).
    pub fn set_current_pid(&mut self, pid: u32) {
        self.current_pid = pid;
    }

    /// Add or replace static host entries used by `getaddrinfo`.
    pub fn register_host(&mut self, name: &str, addrs: Vec<IpAddrBytes>) {
        self.hosts_override.insert(name.to_ascii_lowercase(), addrs);
    }

    /// `WSAGetLastError`
    pub fn wsa_get_last_error(&self) -> i32 {
        self.last_error
    }

    /// `WSASetLastError`
    pub fn wsa_set_last_error(&mut self, err: i32) {
        self.last_error = err;
    }

    fn fail<T>(&mut self, err: i32) -> Result<T, i32> {
        self.last_error = err;
        Err(err)
    }

    fn require_initialized(&mut self) -> Result<(), i32> {
        if self.startup_count == 0 {
            self.fail(WSANOTINITIALISED)
        } else {
            Ok(())
        }
    }

    /// `WSAStartup` (supports Winsock v1.1 and v2.2 negotiation).
    pub fn wsa_startup(&mut self, version_requested: u16) -> Result<WsaData, i32> {
        let req_major = (version_requested & 0xFF) as u8;
        let req_minor = (version_requested >> 8) as u8;

        let negotiated = if req_major == 0 {
            return self.fail(WSAVERNOTSUPPORTED);
        } else if req_major == 1 {
            if req_minor == 0 {
                make_word(1, 0)
            } else {
                make_word(1, 1)
            }
        } else if req_major == 2 {
            let minor = req_minor.min(2);
            make_word(2, minor)
        } else {
            // Higher major requested: negotiate down to highest supported (2.2).
            make_word(2, 2)
        };

        self.startup_count = self.startup_count.saturating_add(1);
        self.last_error = WSA_NO_ERROR;
        Ok(WsaData {
            w_version: negotiated,
            w_high_version: make_word(2, 2),
            description: "WinSock 2.0 (vibeOS ws2_32_hot)".to_string(),
            system_status: "Running".to_string(),
            max_sockets: 32767,
            max_udp_dg: 65467,
        })
    }

    /// `WSACleanup`
    pub fn wsa_cleanup(&mut self) -> Result<(), i32> {
        self.require_initialized()?;
        self.startup_count -= 1;
        if self.startup_count == 0 {
            self.sockets.clear();
            self.async_messages.clear();
        }
        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    /// `socket(af, type, protocol)`
    pub fn socket(&mut self, af: i32, socktype: i32, protocol: i32) -> Result<SocketHandle, i32> {
        self.require_initialized()?;

        if af != AF_INET && af != AF_INET6 {
            return self.fail(WSAEAFNOSUPPORT);
        }

        let resolved_proto = match (socktype, protocol) {
            (SOCK_STREAM, 0) | (SOCK_STREAM, IPPROTO_TCP) => IPPROTO_TCP,
            (SOCK_DGRAM, 0) | (SOCK_DGRAM, IPPROTO_UDP) => IPPROTO_UDP,
            (SOCK_STREAM, _) | (SOCK_DGRAM, _) => return self.fail(WSAEPROTONOSUPPORT),
            _ => return self.fail(WSAESOCKTNOSUPPORT),
        };

        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        self.sockets.insert(
            handle,
            SocketEntry::new(af, socktype, resolved_proto, self.current_pid),
        );
        self.last_error = WSA_NO_ERROR;
        Ok(handle)
    }

    fn alloc_ephemeral_port(&mut self, family: i32, socktype: i32) -> Result<u16, i32> {
        let range = (EPHEMERAL_PORT_END - EPHEMERAL_PORT_START) as usize + 1;
        for _ in 0..range {
            let candidate = self.next_ephemeral_port;
            self.next_ephemeral_port = if candidate >= EPHEMERAL_PORT_END {
                EPHEMERAL_PORT_START
            } else {
                candidate + 1
            };
            let in_use = self.sockets.values().any(|s| {
                s.state != SocketState::Closed
                    && s.family == family
                    && s.socktype == socktype
                    && s.local_addr.is_some_and(|a| a.port() == candidate)
            });
            if !in_use {
                return Ok(candidate);
            }
        }
        Err(WSAENOBUFS)
    }

    fn check_bind_conflict(
        &self,
        self_handle: SocketHandle,
        family: i32,
        socktype: i32,
        addr: SockAddr,
        reuse_addr: bool,
    ) -> bool {
        for (&h, other) in &self.sockets {
            if h == self_handle || other.state == SocketState::Closed {
                continue;
            }
            if other.family != family || other.socktype != socktype {
                continue;
            }
            let Some(other_addr) = other.local_addr else {
                continue;
            };
            if other_addr.port() != addr.port() {
                continue;
            }
            let ip_overlap = other_addr.is_unspecified()
                || addr.is_unspecified()
                || other_addr.ip_bytes() == addr.ip_bytes();
            if ip_overlap && !(reuse_addr && other.opts.reuse_addr) {
                return true;
            }
        }
        false
    }

    /// `bind(s, addr)`
    pub fn bind(&mut self, s: SocketHandle, addr: SockAddr) -> Result<(), i32> {
        self.require_initialized()?;
        let (family, socktype, reuse_addr, already_bound) = match self.sockets.get(&s) {
            Some(entry) => (
                entry.family,
                entry.socktype,
                entry.opts.reuse_addr,
                entry.local_addr.is_some(),
            ),
            None => return self.fail(WSAENOTSOCK),
        };

        if addr.family() != family {
            return self.fail(WSAEAFNOSUPPORT);
        }
        if already_bound {
            return self.fail(WSAEINVAL);
        }

        let bound_addr = if addr.port() == 0 {
            let port = match self.alloc_ephemeral_port(family, socktype) {
                Ok(p) => p,
                Err(e) => return self.fail(e),
            };
            addr.with_port(port)
        } else {
            if self.check_bind_conflict(s, family, socktype, addr, reuse_addr) {
                return self.fail(WSAEADDRINUSE);
            }
            addr
        };

        if let Some(entry) = self.sockets.get_mut(&s) {
            entry.local_addr = Some(bound_addr);
            entry.state = SocketState::Bound;
        }
        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    /// `listen(s, backlog)`
    pub fn listen(&mut self, s: SocketHandle, backlog: i32) -> Result<(), i32> {
        self.require_initialized()?;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };
        if entry.socktype != SOCK_STREAM {
            return self.fail(WSAEOPNOTSUPP);
        }
        if entry.local_addr.is_none() {
            return self.fail(WSAEINVAL);
        }
        if entry.state == SocketState::Connected {
            return self.fail(WSAEISCONN);
        }
        let clamped = if backlog <= 0 {
            1
        } else {
            (backlog as usize).min(MAX_BACKLOG)
        };
        entry.backlog = clamped;
        entry.state = SocketState::Listening;
        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    fn emit_event(&mut self, s: SocketHandle, event: u32, error: u16) {
        let async_reg = if let Some(entry) = self.sockets.get_mut(&s) {
            entry.pending_events |= event;
            entry.async_select
        } else {
            None
        };
        if let Some(reg) = async_reg
            && (reg.events & event) != 0
        {
            self.async_messages.push_back(AsyncSelectMessage {
                hwnd: reg.hwnd,
                wmsg: reg.wmsg,
                socket: s,
                event,
                error,
            });
        }
    }

    /// `accept(s)` -> `(accepted_socket, peer_addr)`
    pub fn accept(&mut self, s: SocketHandle) -> Result<(SocketHandle, SockAddr), i32> {
        self.require_initialized()?;
        let (socktype, state, non_blocking, next_conn) = match self.sockets.get_mut(&s) {
            Some(entry) => (
                entry.socktype,
                entry.state,
                entry.non_blocking,
                entry.accept_queue.pop_front(),
            ),
            None => return self.fail(WSAENOTSOCK),
        };
        if socktype != SOCK_STREAM {
            return self.fail(WSAEOPNOTSUPP);
        }
        if state != SocketState::Listening {
            return self.fail(WSAEINVAL);
        }

        let Some(accepted) = next_conn else {
            let err = if non_blocking {
                WSAEWOULDBLOCK
            } else {
                WSAEWOULDBLOCK
            };
            return self.fail(err);
        };

        let peer_addr = self
            .sockets
            .get(&accepted)
            .and_then(|e| e.peer_addr)
            .ok_or(WSAENOTCONN)?;
        self.last_error = WSA_NO_ERROR;
        Ok((accepted, peer_addr))
    }

    fn find_listener(&self, dest: SockAddr) -> Option<SocketHandle> {
        // Prefer exact IP match over unspecified (0.0.0.0 / ::) listener.
        let mut wildcard_match: Option<SocketHandle> = None;
        for (&h, entry) in &self.sockets {
            if entry.state != SocketState::Listening || entry.socktype != SOCK_STREAM {
                continue;
            }
            let Some(local) = entry.local_addr else {
                continue;
            };
            if local.family() != dest.family() || local.port() != dest.port() {
                continue;
            }
            if local.ip_bytes() == dest.ip_bytes() {
                return Some(h);
            }
            if local.is_unspecified() && wildcard_match.is_none() {
                wildcard_match = Some(h);
            }
        }
        wildcard_match
    }

    fn auto_bind_for_dest(&mut self, s: SocketHandle, dest: SockAddr) -> Result<SockAddr, i32> {
        let (family, socktype, existing) = match self.sockets.get(&s) {
            Some(e) => (e.family, e.socktype, e.local_addr),
            None => return Err(WSAENOTSOCK),
        };
        if let Some(addr) = existing {
            return Ok(addr);
        }
        let port = self.alloc_ephemeral_port(family, socktype)?;
        let local = match dest {
            SockAddr::V4 { .. } => SockAddr::v4([127, 0, 0, 1], port),
            SockAddr::V6 { .. } => {
                SockAddr::v6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], port)
            }
        };
        if let Some(entry) = self.sockets.get_mut(&s) {
            entry.local_addr = Some(local);
            if entry.state == SocketState::Created {
                entry.state = SocketState::Bound;
            }
        }
        Ok(local)
    }

    /// `connect(s, addr)` using the in-memory loopback TCP/UDP fabric.
    pub fn connect(&mut self, s: SocketHandle, addr: SockAddr) -> Result<(), i32> {
        self.require_initialized()?;
        let (family, socktype, protocol, state, owning_pid) = match self.sockets.get(&s) {
            Some(e) => (e.family, e.socktype, e.protocol, e.state, e.owning_pid),
            None => return self.fail(WSAENOTSOCK),
        };

        if addr.family() != family {
            return self.fail(WSAEAFNOSUPPORT);
        }

        if socktype == SOCK_DGRAM {
            if let Err(e) = self.auto_bind_for_dest(s, addr) {
                return self.fail(e);
            }
            if let Some(entry) = self.sockets.get_mut(&s) {
                entry.peer_addr = Some(addr);
                entry.state = SocketState::Connected;
            }
            self.last_error = WSA_NO_ERROR;
            return Ok(());
        }

        // TCP (SOCK_STREAM)
        if state == SocketState::Connected {
            return self.fail(WSAEISCONN);
        }
        if state == SocketState::Listening {
            return self.fail(WSAEINVAL);
        }
        if addr.port() == 0 {
            return self.fail(WSAEADDRNOTAVAIL);
        }

        let Some(listener_handle) = self.find_listener(addr) else {
            return self.fail(WSAECONNREFUSED);
        };

        let (backlog_full, listener_local, listener_opts, listener_pid) = {
            let listener = &self.sockets[&listener_handle];
            (
                listener.accept_queue.len() >= listener.backlog,
                listener.local_addr.unwrap_or(addr),
                listener.opts.clone(),
                listener.owning_pid,
            )
        };
        if backlog_full {
            return self.fail(WSAECONNREFUSED);
        }

        let client_local = match self.auto_bind_for_dest(s, addr) {
            Ok(a) => a,
            Err(e) => return self.fail(e),
        };

        // Concrete server-side local address: if listener bound to unspecified,
        // use the destination address the client dialed.
        let server_local = if listener_local.is_unspecified() {
            addr
        } else {
            listener_local
        };

        let server_handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);

        let mut server_entry = SocketEntry::new(family, socktype, protocol, listener_pid);
        server_entry.state = SocketState::Connected;
        server_entry.local_addr = Some(server_local);
        server_entry.peer_addr = Some(client_local);
        server_entry.peer_handle = Some(s);
        server_entry.opts = listener_opts;
        self.sockets.insert(server_handle, server_entry);

        if let Some(listener) = self.sockets.get_mut(&listener_handle) {
            listener.accept_queue.push_back(server_handle);
        }

        if let Some(client) = self.sockets.get_mut(&s) {
            client.state = SocketState::Connected;
            client.peer_addr = Some(server_local);
            client.peer_handle = Some(server_handle);
            client.owning_pid = owning_pid;
        }

        self.emit_event(listener_handle, FD_ACCEPT, 0);
        self.emit_event(s, FD_CONNECT | FD_WRITE, 0);
        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    /// `send(s, buf, flags)`
    pub fn send(&mut self, s: SocketHandle, buf: &[u8], flags: u32) -> Result<usize, i32> {
        self.require_initialized()?;
        let (socktype, state, shutdown_send, peer_handle, peer_addr, non_blocking) =
            match self.sockets.get(&s) {
                Some(e) => (
                    e.socktype,
                    e.state,
                    e.shutdown_send,
                    e.peer_handle,
                    e.peer_addr,
                    e.non_blocking,
                ),
                None => return self.fail(WSAENOTSOCK),
            };

        if socktype == SOCK_DGRAM {
            let Some(dest) = peer_addr else {
                return self.fail(WSAENOTCONN);
            };
            return self.sendto(s, buf, flags, dest);
        }

        if state != SocketState::Connected {
            return self.fail(WSAENOTCONN);
        }
        if shutdown_send {
            return self.fail(WSAESHUTDOWN);
        }

        let Some(peer_h) = peer_handle else {
            return self.fail(WSAECONNRESET);
        };

        let Some(peer) = self.sockets.get_mut(&peer_h) else {
            return self.fail(WSAECONNRESET);
        };
        if peer.state == SocketState::Closed || peer.shutdown_recv {
            return self.fail(WSAECONNRESET);
        }

        let cap = peer.opts.rcvbuf.max(1) as usize;
        let avail = cap.saturating_sub(peer.recv_buf.len());
        if avail == 0 {
            let err = if non_blocking {
                WSAEWOULDBLOCK
            } else {
                WSAENOBUFS
            };
            return self.fail(err);
        }

        let to_write = buf.len().min(avail);
        peer.recv_buf.extend(&buf[..to_write]);
        if to_write > 0 {
            self.emit_event(peer_h, FD_READ, 0);
        }
        self.last_error = WSA_NO_ERROR;
        Ok(to_write)
    }

    /// `recv(s, max_len, flags)`
    pub fn recv(&mut self, s: SocketHandle, max_len: usize, flags: u32) -> Result<Vec<u8>, i32> {
        self.require_initialized()?;
        let socktype = match self.sockets.get(&s) {
            Some(e) => e.socktype,
            None => return self.fail(WSAENOTSOCK),
        };

        if socktype == SOCK_DGRAM {
            let (data, _) = self.recvfrom(s, max_len, flags)?;
            return Ok(data);
        }

        let peek = (flags & MSG_PEEK) != 0;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };

        if entry.state != SocketState::Connected {
            return self.fail(WSAENOTCONN);
        }
        if entry.shutdown_recv {
            self.last_error = WSA_NO_ERROR;
            return Ok(Vec::new());
        }

        if entry.recv_buf.is_empty() {
            if entry.peer_closed {
                self.last_error = WSA_NO_ERROR;
                return Ok(Vec::new());
            }
            return self.fail(WSAEWOULDBLOCK);
        }

        let count = max_len.min(entry.recv_buf.len());
        let mut out = Vec::with_capacity(count);
        if peek {
            for i in 0..count {
                out.push(entry.recv_buf[i]);
            }
        } else {
            for _ in 0..count {
                if let Some(b) = entry.recv_buf.pop_front() {
                    out.push(b);
                }
            }
        }
        self.last_error = WSA_NO_ERROR;
        Ok(out)
    }

    /// `sendto(s, buf, flags, dest)`
    pub fn sendto(
        &mut self,
        s: SocketHandle,
        buf: &[u8],
        _flags: u32,
        dest: SockAddr,
    ) -> Result<usize, i32> {
        self.require_initialized()?;
        let (family, socktype, shutdown_send) = match self.sockets.get(&s) {
            Some(e) => (e.family, e.socktype, e.shutdown_send),
            None => return self.fail(WSAENOTSOCK),
        };

        if socktype == SOCK_STREAM {
            return self.send(s, buf, _flags);
        }
        if dest.family() != family {
            return self.fail(WSAEAFNOSUPPORT);
        }
        if shutdown_send {
            return self.fail(WSAESHUTDOWN);
        }
        if buf.len() > 65507 {
            return self.fail(WSAEMSGSIZE);
        }

        let src_addr = match self.auto_bind_for_dest(s, dest) {
            Ok(a) => a,
            Err(e) => return self.fail(e),
        };

        // Deliver datagram to all matching bound UDP sockets on the loopback fabric.
        let targets: Vec<SocketHandle> = self
            .sockets
            .iter()
            .filter_map(|(&h, entry)| {
                if entry.socktype != SOCK_DGRAM
                    || entry.state == SocketState::Closed
                    || entry.shutdown_recv
                {
                    return None;
                }
                let local = entry.local_addr?;
                if local.family() != dest.family() || local.port() != dest.port() {
                    return None;
                }
                if local.is_unspecified() || local.ip_bytes() == dest.ip_bytes() {
                    // If receiver is connected to a specific peer, only accept from that peer.
                    if let Some(connected_peer) = entry.peer_addr
                        && connected_peer != src_addr
                    {
                        return None;
                    }
                    Some(h)
                } else {
                    None
                }
            })
            .collect();

        for target in targets {
            if let Some(entry) = self.sockets.get_mut(&target) {
                entry.dgram_queue.push_back((src_addr, buf.to_vec()));
            }
            self.emit_event(target, FD_READ, 0);
        }

        self.last_error = WSA_NO_ERROR;
        Ok(buf.len())
    }

    /// `recvfrom(s, max_len, flags)` -> `(payload, sender_addr)`
    pub fn recvfrom(
        &mut self,
        s: SocketHandle,
        max_len: usize,
        flags: u32,
    ) -> Result<(Vec<u8>, SockAddr), i32> {
        self.require_initialized()?;
        let peek = (flags & MSG_PEEK) != 0;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };

        if entry.socktype == SOCK_STREAM {
            let peer = entry.peer_addr.ok_or(WSAENOTCONN)?;
            let data = self.recv(s, max_len, flags)?;
            return Ok((data, peer));
        }

        if entry.local_addr.is_none() {
            return self.fail(WSAEINVAL);
        }

        let Some((src, payload)) = (if peek {
            entry.dgram_queue.front().cloned()
        } else {
            entry.dgram_queue.pop_front()
        }) else {
            return self.fail(WSAEWOULDBLOCK);
        };

        if payload.len() > max_len {
            return self.fail(WSAEMSGSIZE);
        }

        self.last_error = WSA_NO_ERROR;
        Ok((payload, src))
    }

    /// `shutdown(s, how)` (`SD_RECEIVE`, `SD_SEND`, `SD_BOTH`).
    pub fn shutdown(&mut self, s: SocketHandle, how: i32) -> Result<(), i32> {
        self.require_initialized()?;
        if how != SD_RECEIVE && how != SD_SEND && how != SD_BOTH {
            return self.fail(WSAEINVAL);
        }
        let peer_handle = {
            let entry = match self.sockets.get_mut(&s) {
                Some(e) => e,
                None => return self.fail(WSAENOTSOCK),
            };
            if entry.socktype == SOCK_STREAM && entry.state != SocketState::Connected {
                return self.fail(WSAENOTCONN);
            }
            if how == SD_RECEIVE || how == SD_BOTH {
                entry.shutdown_recv = true;
            }
            if how == SD_SEND || how == SD_BOTH {
                entry.shutdown_send = true;
            }
            entry.peer_handle
        };

        if (how == SD_SEND || how == SD_BOTH)
            && let Some(peer_h) = peer_handle
        {
            if let Some(peer) = self.sockets.get_mut(&peer_h) {
                peer.peer_closed = true;
            }
            self.emit_event(peer_h, FD_CLOSE | FD_READ, 0);
        }

        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    /// `closesocket(s)`
    pub fn closesocket(&mut self, s: SocketHandle) -> Result<(), i32> {
        self.require_initialized()?;
        let Some(removed) = self.sockets.remove(&s) else {
            return self.fail(WSAENOTSOCK);
        };

        if let Some(peer_h) = removed.peer_handle {
            if let Some(peer) = self.sockets.get_mut(&peer_h) {
                peer.peer_closed = true;
                peer.peer_handle = None;
            }
            self.emit_event(peer_h, FD_CLOSE | FD_READ, 0);
        }

        // Close any queued unaccepted connections on a listening socket.
        for queued in removed.accept_queue {
            if let Some(q) = self.sockets.remove(&queued)
                && let Some(client_h) = q.peer_handle
            {
                if let Some(client) = self.sockets.get_mut(&client_h) {
                    client.peer_closed = true;
                    client.peer_handle = None;
                }
                self.emit_event(client_h, FD_CLOSE, 0);
            }
        }

        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    /// `getsockname(s)`
    pub fn getsockname(&mut self, s: SocketHandle) -> Result<SockAddr, i32> {
        self.require_initialized()?;
        let addr = match self.sockets.get(&s) {
            Some(e) => e.local_addr,
            None => return self.fail(WSAENOTSOCK),
        };
        match addr {
            Some(a) => {
                self.last_error = WSA_NO_ERROR;
                Ok(a)
            }
            None => self.fail(WSAEINVAL),
        }
    }

    /// `getpeername(s)`
    pub fn getpeername(&mut self, s: SocketHandle) -> Result<SockAddr, i32> {
        self.require_initialized()?;
        let addr = match self.sockets.get(&s) {
            Some(e) => e.peer_addr,
            None => return self.fail(WSAENOTSOCK),
        };
        match addr {
            Some(a) => {
                self.last_error = WSA_NO_ERROR;
                Ok(a)
            }
            None => self.fail(WSAENOTCONN),
        }
    }

    /// `setsockopt(s, level, optname, val)`
    pub fn setsockopt(
        &mut self,
        s: SocketHandle,
        level: i32,
        optname: i32,
        val: SockOptVal,
    ) -> Result<(), i32> {
        self.require_initialized()?;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };

        match (level, optname) {
            (SOL_SOCKET, SO_REUSEADDR) => {
                entry.opts.reuse_addr = val.as_bool().ok_or(WSAEINVAL)?;
            }
            (SOL_SOCKET, SO_KEEPALIVE) => {
                entry.opts.keep_alive = val.as_bool().ok_or(WSAEINVAL)?;
            }
            (SOL_SOCKET, SO_BROADCAST) => {
                entry.opts.broadcast = val.as_bool().ok_or(WSAEINVAL)?;
            }
            (SOL_SOCKET, SO_RCVBUF) => {
                entry.opts.rcvbuf = val.as_u32().ok_or(WSAEINVAL)?.max(1024);
            }
            (SOL_SOCKET, SO_SNDBUF) => {
                entry.opts.sndbuf = val.as_u32().ok_or(WSAEINVAL)?.max(1024);
            }
            (SOL_SOCKET, SO_RCVTIMEO) => {
                entry.opts.rcvtimeo_ms = val.as_u32().ok_or(WSAEINVAL)?;
            }
            (SOL_SOCKET, SO_SNDTIMEO) => {
                entry.opts.sndtimeo_ms = val.as_u32().ok_or(WSAEINVAL)?;
            }
            (SOL_SOCKET, SO_LINGER) => match val {
                SockOptVal::Linger { onoff, linger_secs } => {
                    entry.opts.linger = (onoff, linger_secs);
                }
                _ => return self.fail(WSAEINVAL),
            },
            (IPPROTO_TCP, TCP_NODELAY) => {
                if entry.socktype != SOCK_STREAM {
                    return self.fail(WSAENOPROTOOPT);
                }
                entry.opts.tcp_nodelay = val.as_bool().ok_or(WSAEINVAL)?;
            }
            (IPPROTO_IPV6, IPV6_V6ONLY) => {
                if entry.family != AF_INET6 {
                    return self.fail(WSAENOPROTOOPT);
                }
                entry.opts.ipv6_v6only = val.as_bool().ok_or(WSAEINVAL)?;
            }
            _ => return self.fail(WSAENOPROTOOPT),
        }

        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    /// `getsockopt(s, level, optname)`
    pub fn getsockopt(
        &mut self,
        s: SocketHandle,
        level: i32,
        optname: i32,
    ) -> Result<SockOptVal, i32> {
        self.require_initialized()?;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };

        let val = match (level, optname) {
            (SOL_SOCKET, SO_REUSEADDR) => SockOptVal::Bool(entry.opts.reuse_addr),
            (SOL_SOCKET, SO_KEEPALIVE) => SockOptVal::Bool(entry.opts.keep_alive),
            (SOL_SOCKET, SO_BROADCAST) => SockOptVal::Bool(entry.opts.broadcast),
            (SOL_SOCKET, SO_RCVBUF) => SockOptVal::U32(entry.opts.rcvbuf),
            (SOL_SOCKET, SO_SNDBUF) => SockOptVal::U32(entry.opts.sndbuf),
            (SOL_SOCKET, SO_RCVTIMEO) => SockOptVal::U32(entry.opts.rcvtimeo_ms),
            (SOL_SOCKET, SO_SNDTIMEO) => SockOptVal::U32(entry.opts.sndtimeo_ms),
            (SOL_SOCKET, SO_LINGER) => SockOptVal::Linger {
                onoff: entry.opts.linger.0,
                linger_secs: entry.opts.linger.1,
            },
            (SOL_SOCKET, SO_TYPE) => SockOptVal::Int(entry.socktype),
            (SOL_SOCKET, SO_ACCEPTCONN) => SockOptVal::Bool(entry.state == SocketState::Listening),
            (SOL_SOCKET, SO_ERROR) => {
                let err = entry.opts.last_so_error;
                entry.opts.last_so_error = 0;
                SockOptVal::Int(err)
            }
            (IPPROTO_TCP, TCP_NODELAY) => {
                if entry.socktype != SOCK_STREAM {
                    return self.fail(WSAENOPROTOOPT);
                }
                SockOptVal::Bool(entry.opts.tcp_nodelay)
            }
            (IPPROTO_IPV6, IPV6_V6ONLY) => {
                if entry.family != AF_INET6 {
                    return self.fail(WSAENOPROTOOPT);
                }
                SockOptVal::Bool(entry.opts.ipv6_v6only)
            }
            _ => return self.fail(WSAENOPROTOOPT),
        };

        self.last_error = WSA_NO_ERROR;
        Ok(val)
    }

    /// `ioctlsocket(s, cmd, arg)` (`FIONBIO`, `FIONREAD`, `SIOCATMARK`).
    pub fn ioctlsocket(&mut self, s: SocketHandle, cmd: u32, arg: u32) -> Result<u32, i32> {
        self.require_initialized()?;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };

        let out = match cmd {
            FIONBIO => {
                entry.non_blocking = arg != 0;
                arg
            }
            FIONREAD => {
                if entry.socktype == SOCK_DGRAM {
                    entry
                        .dgram_queue
                        .front()
                        .map(|(_, data)| data.len() as u32)
                        .unwrap_or(0)
                } else {
                    entry.recv_buf.len() as u32
                }
            }
            SIOCATMARK => 1,
            _ => return self.fail(WSAEINVAL),
        };

        self.last_error = WSA_NO_ERROR;
        Ok(out)
    }

    /// `select(readfds, writefds, exceptfds, timeout)`
    pub fn select(
        &mut self,
        readfds: Option<&mut FdSet>,
        writefds: Option<&mut FdSet>,
        exceptfds: Option<&mut FdSet>,
        _timeout: Option<TimeVal>,
    ) -> Result<usize, i32> {
        self.require_initialized()?;
        let mut total = 0usize;

        if let Some(rfds) = readfds {
            let mut ready = Vec::new();
            for &fd in &rfds.fds {
                let Some(entry) = self.sockets.get(&fd) else {
                    return self.fail(WSAENOTSOCK);
                };
                if entry.is_readable() {
                    ready.push(fd);
                }
            }
            total += ready.len();
            rfds.fds = ready;
        }

        if let Some(wfds) = writefds {
            let mut ready = Vec::new();
            for &fd in &wfds.fds {
                let Some(entry) = self.sockets.get(&fd) else {
                    return self.fail(WSAENOTSOCK);
                };
                if entry.is_writable() {
                    ready.push(fd);
                }
            }
            total += ready.len();
            wfds.fds = ready;
        }

        if let Some(efds) = exceptfds {
            let mut ready = Vec::new();
            for &fd in &efds.fds {
                let Some(entry) = self.sockets.get(&fd) else {
                    return self.fail(WSAENOTSOCK);
                };
                if entry.opts.last_so_error != 0 {
                    ready.push(fd);
                }
            }
            total += ready.len();
            efds.fds = ready;
        }

        self.last_error = WSA_NO_ERROR;
        Ok(total)
    }

    /// `WSAPoll(fds, timeout_ms)`
    pub fn wsa_poll(&mut self, fds: &mut [WsaPollFd], _timeout_ms: i32) -> Result<usize, i32> {
        self.require_initialized()?;
        let mut ready_count = 0usize;

        for pfd in fds.iter_mut() {
            pfd.revents = 0;
            if pfd.fd == INVALID_SOCKET {
                continue;
            }
            let Some(entry) = self.sockets.get(&pfd.fd) else {
                pfd.revents = POLLNVAL;
                ready_count += 1;
                continue;
            };

            let mut revents: i16 = 0;
            if (pfd.events & POLLRDNORM) != 0 && entry.is_readable() {
                revents |= POLLRDNORM;
            }
            if (pfd.events & POLLWRNORM) != 0 && entry.is_writable() {
                revents |= POLLWRNORM;
            }
            if entry.socktype == SOCK_STREAM && entry.peer_closed {
                revents |= POLLHUP;
            }
            if entry.opts.last_so_error != 0 {
                revents |= POLLERR;
            }

            pfd.revents = revents;
            if revents != 0 {
                ready_count += 1;
            }
        }

        self.last_error = WSA_NO_ERROR;
        Ok(ready_count)
    }

    /// `WSAAsyncSelect(s, hwnd, wmsg, events)`
    pub fn wsa_async_select(
        &mut self,
        s: SocketHandle,
        hwnd: u64,
        wmsg: u32,
        events: u32,
    ) -> Result<(), i32> {
        self.require_initialized()?;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };
        if events == 0 {
            entry.async_select = None;
        } else {
            entry.non_blocking = true;
            entry.async_select = Some(AsyncSelectReg { hwnd, wmsg, events });
        }
        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    /// `WSAEventSelect(s, event_handle, events)`
    pub fn wsa_event_select(
        &mut self,
        s: SocketHandle,
        event_handle: u64,
        events: u32,
    ) -> Result<(), i32> {
        self.require_initialized()?;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };
        if events == 0 {
            entry.event_select = None;
        } else {
            entry.non_blocking = true;
            entry.event_select = Some(EventSelectReg {
                event_handle,
                events,
            });
        }
        self.last_error = WSA_NO_ERROR;
        Ok(())
    }

    /// Drain queued window messages generated by `WSAAsyncSelect`.
    pub fn drain_async_messages(&mut self) -> Vec<AsyncSelectMessage> {
        self.async_messages.drain(..).collect()
    }

    /// `WSAEnumNetworkEvents`: return and clear pending `FD_*` flags for a socket.
    pub fn wsa_enum_network_events(&mut self, s: SocketHandle) -> Result<u32, i32> {
        self.require_initialized()?;
        let entry = match self.sockets.get_mut(&s) {
            Some(e) => e,
            None => return self.fail(WSAENOTSOCK),
        };
        let mask = entry
            .event_select
            .map(|r| r.events)
            .unwrap_or(u32::MAX);
        let events = entry.pending_events & mask;
        entry.pending_events &= !events;
        self.last_error = WSA_NO_ERROR;
        Ok(events)
    }

    /// `getaddrinfo(node, service, hints)`
    pub fn getaddrinfo(
        &mut self,
        node: Option<&str>,
        service: Option<&str>,
        hints: Option<&AddrInfoHints>,
    ) -> Result<Vec<AddrInfo>, i32> {
        let hints = hints.copied().unwrap_or_default();
        if node.is_none() && service.is_none() {
            return self.fail(WSAHOST_NOT_FOUND);
        }

        if hints.family != AF_UNSPEC && hints.family != AF_INET && hints.family != AF_INET6 {
            return self.fail(WSAEAFNOSUPPORT);
        }
        if hints.socktype != 0 && hints.socktype != SOCK_STREAM && hints.socktype != SOCK_DGRAM {
            return self.fail(WSAESOCKTNOSUPPORT);
        }

        let port: u16 = match service {
            None | Some("") => 0,
            Some(svc) => {
                if let Ok(p) = svc.parse::<u16>() {
                    p
                } else if (hints.flags & AI_NUMERICSERV) != 0 {
                    return self.fail(WSAEINVAL);
                } else {
                    match lookup_service_port(svc) {
                        Some(p) => p,
                        None => return self.fail(WSANO_DATA),
                    }
                }
            }
        };

        let mut addrs: Vec<IpAddrBytes> = Vec::new();
        let mut canon: Option<String> = None;

        match node {
            None | Some("") => {
                let passive = (hints.flags & AI_PASSIVE) != 0;
                if hints.family == AF_UNSPEC || hints.family == AF_INET {
                    addrs.push(IpAddrBytes::V4(if passive {
                        [0, 0, 0, 0]
                    } else {
                        [127, 0, 0, 1]
                    }));
                }
                if hints.family == AF_UNSPEC || hints.family == AF_INET6 {
                    addrs.push(IpAddrBytes::V6(if passive {
                        [0; 16]
                    } else {
                        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]
                    }));
                }
            }
            Some(host) => {
                if let Some(v4) = parse_ipv4(host) {
                    if hints.family == AF_UNSPEC || hints.family == AF_INET {
                        addrs.push(IpAddrBytes::V4(v4));
                    }
                } else if let Some(v6) = parse_ipv6(host) {
                    if hints.family == AF_UNSPEC || hints.family == AF_INET6 {
                        addrs.push(IpAddrBytes::V6(v6));
                    }
                } else if (hints.flags & AI_NUMERICHOST) != 0 {
                    return self.fail(WSAHOST_NOT_FOUND);
                } else {
                    let key = host.to_ascii_lowercase();
                    if let Some(found) = self.hosts_override.get(&key) {
                        for &ip in found {
                            let fam = match ip {
                                IpAddrBytes::V4(_) => AF_INET,
                                IpAddrBytes::V6(_) => AF_INET6,
                            };
                            if hints.family == AF_UNSPEC || hints.family == fam {
                                addrs.push(ip);
                            }
                        }
                        if (hints.flags & AI_CANONNAME) != 0 {
                            canon = Some(key);
                        }
                    } else {
                        return self.fail(WSAHOST_NOT_FOUND);
                    }
                }
            }
        }

        if addrs.is_empty() {
            return self.fail(WSAHOST_NOT_FOUND);
        }

        let socktypes: Vec<(i32, i32)> = match (hints.socktype, hints.protocol) {
            (0, 0) => vec![(SOCK_STREAM, IPPROTO_TCP), (SOCK_DGRAM, IPPROTO_UDP)],
            (SOCK_STREAM, 0) | (SOCK_STREAM, IPPROTO_TCP) | (0, IPPROTO_TCP) => {
                vec![(SOCK_STREAM, IPPROTO_TCP)]
            }
            (SOCK_DGRAM, 0) | (SOCK_DGRAM, IPPROTO_UDP) | (0, IPPROTO_UDP) => {
                vec![(SOCK_DGRAM, IPPROTO_UDP)]
            }
            _ => return self.fail(WSAEPROTONOSUPPORT),
        };

        let mut results = Vec::new();
        for ip in addrs {
            let (family, sockaddr) = match ip {
                IpAddrBytes::V4(v4) => (AF_INET, SockAddr::v4(v4, port)),
                IpAddrBytes::V6(v6) => (AF_INET6, SockAddr::v6(v6, port)),
            };
            for &(st, proto) in &socktypes {
                results.push(AddrInfo {
                    flags: hints.flags,
                    family,
                    socktype: st,
                    protocol: proto,
                    canonname: canon.clone(),
                    addr: sockaddr,
                });
            }
        }

        self.last_error = WSA_NO_ERROR;
        Ok(results)
    }

    /// `freeaddrinfo`: drops a previously allocated `AddrInfo` list.
    pub fn freeaddrinfo(&self, list: Vec<AddrInfo>) {
        drop(list);
    }

    /// `getnameinfo(addr, flags)` -> `(host, service)`
    pub fn getnameinfo(&mut self, addr: &SockAddr, flags: u32) -> Result<(String, String), i32> {
        let host = if (flags & NI_NUMERICHOST) != 0 {
            addr.ip_string()
        } else if addr.is_loopback() {
            "localhost".to_string()
        } else if let Some(name) = self.reverse_lookup_host(addr.ip_bytes()) {
            name
        } else if (flags & NI_NAMEREQD) != 0 {
            return self.fail(WSAHOST_NOT_FOUND);
        } else {
            addr.ip_string()
        };

        let service = if (flags & NI_NUMERICSERV) != 0 {
            addr.port().to_string()
        } else {
            lookup_port_service(addr.port(), (flags & NI_DGRAM) != 0)
                .map(str::to_string)
                .unwrap_or_else(|| addr.port().to_string())
        };

        self.last_error = WSA_NO_ERROR;
        Ok((host, service))
    }

    fn reverse_lookup_host(&self, ip: IpAddrBytes) -> Option<String> {
        for (name, addrs) in &self.hosts_override {
            if addrs.contains(&ip) {
                return Some(name.clone());
            }
        }
        None
    }

    /// Export active TCP sockets for `iphlpapi::GetTcpTable2`.
    pub fn tcp_table_snapshot(&self) -> Vec<TcpSocketSnapshot> {
        let mut out = Vec::new();
        for (&handle, entry) in &self.sockets {
            if entry.socktype != SOCK_STREAM {
                continue;
            }
            let Some(local_addr) = entry.local_addr else {
                continue;
            };
            let state = match entry.state {
                SocketState::Listening => 2, // MIB_TCP_STATE_LISTEN
                SocketState::Connected => {
                    if entry.peer_closed {
                        8 // MIB_TCP_STATE_CLOSE_WAIT
                    } else if entry.shutdown_send {
                        6 // MIB_TCP_STATE_FIN_WAIT1
                    } else {
                        5 // MIB_TCP_STATE_ESTAB
                    }
                }
                SocketState::Closed => 1, // MIB_TCP_STATE_CLOSED
                SocketState::Created | SocketState::Bound => 1,
            };
            out.push(TcpSocketSnapshot {
                handle,
                state,
                local_addr,
                remote_addr: entry.peer_addr,
                owning_pid: entry.owning_pid,
            });
        }
        out.sort_by_key(|r| r.handle);
        out
    }

    /// Export active UDP sockets for `iphlpapi::GetUdpTable`.
    pub fn udp_table_snapshot(&self) -> Vec<UdpSocketSnapshot> {
        let mut out = Vec::new();
        for (&handle, entry) in &self.sockets {
            if entry.socktype != SOCK_DGRAM || entry.state == SocketState::Closed {
                continue;
            }
            let Some(local_addr) = entry.local_addr else {
                continue;
            };
            out.push(UdpSocketSnapshot { handle, local_addr });
        }
        out.sort_by_key(|r| r.handle);
        out
    }
}

fn lookup_service_port(svc: &str) -> Option<u16> {
    match svc.to_ascii_lowercase().as_str() {
        "ftp" => Some(21),
        "ssh" => Some(22),
        "telnet" => Some(23),
        "smtp" => Some(25),
        "dns" | "domain" => Some(53),
        "http" | "www" => Some(80),
        "pop3" => Some(110),
        "ntp" => Some(123),
        "imap" => Some(143),
        "https" => Some(443),
        "smb" | "microsoft-ds" => Some(445),
        "rdp" | "ms-wbt-server" => Some(3389),
        _ => None,
    }
}

fn lookup_port_service(port: u16, is_udp: bool) -> Option<&'static str> {
    match (port, is_udp) {
        (21, false) => Some("ftp"),
        (22, false) => Some("ssh"),
        (23, false) => Some("telnet"),
        (25, false) => Some("smtp"),
        (53, _) => Some("domain"),
        (80, false) => Some("http"),
        (110, false) => Some("pop3"),
        (123, true) => Some("ntp"),
        (143, false) => Some("imap"),
        (443, false) => Some("https"),
        (445, false) => Some("microsoft-ds"),
        (3389, false) => Some("ms-wbt-server"),
        _ => None,
    }
}
