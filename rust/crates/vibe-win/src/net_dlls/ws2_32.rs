//! `ws2_32.dll` Winsock 2.2 runtime for vibeOS.
//!
//! Pure-Rust, zero-dependency implementation of Winsock 2.2 covering startup/cleanup,
//! TCP and UDP sockets, loopback peer delivery, virtual-net queues, `select`, `WSAPoll`,
//! `WSAEventSelect` / `WSAEnumNetworkEvents`, non-blocking I/O, socket options, and
//! `getaddrinfo` / `gethostbyname`.

use std::collections::{BTreeMap, VecDeque};

/// Sentinel value for an invalid socket handle (`INVALID_SOCKET`).
pub const INVALID_SOCKET: SocketHandle = u64::MAX;

/// Socket error return value (`SOCKET_ERROR`).
pub const SOCKET_ERROR: i32 = -1;

// Winsock error codes
pub const WSA_SUCCESS: i32 = 0;
pub const WSAEBADF: i32 = 10009;
pub const WSAEFAULT: i32 = 10014;
pub const WSAEINVAL: i32 = 10022;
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
pub const WSAENETUNREACH: i32 = 10051;
pub const WSAECONNRESET: i32 = 10054;
pub const WSAENOBUFS: i32 = 10055;
pub const WSAEISCONN: i32 = 10056;
pub const WSAENOTCONN: i32 = 10057;
pub const WSAESHUTDOWN: i32 = 10058;
pub const WSAETIMEDOUT: i32 = 10060;
pub const WSAECONNREFUSED: i32 = 10061;
pub const WSAVERNOTSUPPORTED: i32 = 10092;
pub const WSANOTINITIALISED: i32 = 10093;
pub const WSAHOST_NOT_FOUND: i32 = 11001;
pub const WSANO_DATA: i32 = 11004;

// Address families
pub const AF_UNSPEC: u16 = 0;
pub const AF_INET: u16 = 2;
pub const AF_INET6: u16 = 23;

// Socket types
pub const SOCK_STREAM: i32 = 1;
pub const SOCK_DGRAM: i32 = 2;
pub const SOCK_RAW: i32 = 3;

// Protocols
pub const IPPROTO_IP: i32 = 0;
pub const IPPROTO_ICMP: i32 = 1;
pub const IPPROTO_TCP: i32 = 6;
pub const IPPROTO_UDP: i32 = 17;

// Shutdown modes
pub const SD_RECEIVE: i32 = 0;
pub const SD_SEND: i32 = 1;
pub const SD_BOTH: i32 = 2;

// ioctlsocket commands
pub const FIONBIO: u32 = 0x8004_667E;
pub const FIONREAD: u32 = 0x4004_667F;

// Socket option levels and names
pub const SOL_SOCKET: i32 = 0xFFFF;
pub const SO_REUSEADDR: i32 = 0x0004;
pub const SO_KEEPALIVE: i32 = 0x0008;
pub const SO_BROADCAST: i32 = 0x0020;
pub const SO_LINGER: i32 = 0x0080;
pub const SO_SNDBUF: i32 = 0x1001;
pub const SO_RCVBUF: i32 = 0x1002;
pub const SO_ERROR: i32 = 0x1007;
pub const SO_TYPE: i32 = 0x1008;
pub const TCP_NODELAY: i32 = 0x0001;

// Send/recv flags
pub const MSG_OOB: i32 = 0x01;
pub const MSG_PEEK: i32 = 0x02;
pub const MSG_DONTROUTE: i32 = 0x04;
pub const MSG_WAITALL: i32 = 0x08;

// WSAEventSelect network event bitmask
pub const FD_READ: u32 = 0x01;
pub const FD_WRITE: u32 = 0x02;
pub const FD_OOB: u32 = 0x04;
pub const FD_ACCEPT: u32 = 0x08;
pub const FD_CONNECT: u32 = 0x10;
pub const FD_CLOSE: u32 = 0x20;

// WSAPoll event flags
pub const POLLRDNORM: i16 = 0x0100;
pub const POLLRDBAND: i16 = 0x0200;
pub const POLLIN: i16 = POLLRDNORM | POLLRDBAND;
pub const POLLPRI: i16 = 0x0400;
pub const POLLWRNORM: i16 = 0x0010;
pub const POLLOUT: i16 = POLLWRNORM;
pub const POLLERR: i16 = 0x0001;
pub const POLLHUP: i16 = 0x0002;
pub const POLLNVAL: i16 = 0x0004;

// getaddrinfo flags
pub const AI_PASSIVE: i32 = 0x01;
pub const AI_CANONNAME: i32 = 0x02;
pub const AI_NUMERICHOST: i32 = 0x04;

/// Opaque Winsock socket handle.
pub type SocketHandle = u64;

/// Opaque Winsock event handle (`WSAEVENT`).
pub type WsaEventHandle = u64;

/// Winsock initialization metadata (`WSADATA`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsaData {
    pub version: u16,
    pub high_version: u16,
    pub description: String,
    pub system_status: String,
    pub max_sockets: u16,
    pub max_udp_dg: u16,
}

/// Socket address supporting IPv4 (`SOCKADDR_IN`) and IPv6 (`SOCKADDR_IN6`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SockAddr {
    V4 {
        ip: [u8; 4],
        port: u16,
    },
    V6 {
        ip: [u8; 16],
        port: u16,
        flowinfo: u32,
        scope_id: u32,
    },
}

impl SockAddr {
    /// Construct an IPv4 socket address.
    pub const fn v4(ip: [u8; 4], port: u16) -> Self {
        Self::V4 { ip, port }
    }

    /// Construct an IPv6 socket address.
    pub const fn v6(ip: [u8; 16], port: u16) -> Self {
        Self::V6 {
            ip,
            port,
            flowinfo: 0,
            scope_id: 0,
        }
    }

    /// Return the Winsock address family (`AF_INET` or `AF_INET6`).
    pub const fn family(&self) -> u16 {
        match self {
            Self::V4 { .. } => AF_INET,
            Self::V6 { .. } => AF_INET6,
        }
    }

    /// Return the port number in host byte order.
    pub const fn port(&self) -> u16 {
        match self {
            Self::V4 { port, .. } | Self::V6 { port, .. } => *port,
        }
    }

    /// Return a copy of this address with a new port.
    pub const fn with_port(self, new_port: u16) -> Self {
        match self {
            Self::V4 { ip, .. } => Self::V4 { ip, port: new_port },
            Self::V6 {
                ip,
                flowinfo,
                scope_id,
                ..
            } => Self::V6 {
                ip,
                port: new_port,
                flowinfo,
                scope_id,
            },
        }
    }

    /// Return true if this address is the unspecified wildcard (`0.0.0.0` or `::`).
    pub const fn is_unspecified(&self) -> bool {
        match self {
            Self::V4 { ip, .. } => ip[0] == 0 && ip[1] == 0 && ip[2] == 0 && ip[3] == 0,
            Self::V6 { ip, .. } => {
                ip[0] == 0
                    && ip[1] == 0
                    && ip[2] == 0
                    && ip[3] == 0
                    && ip[4] == 0
                    && ip[5] == 0
                    && ip[6] == 0
                    && ip[7] == 0
                    && ip[8] == 0
                    && ip[9] == 0
                    && ip[10] == 0
                    && ip[11] == 0
                    && ip[12] == 0
                    && ip[13] == 0
                    && ip[14] == 0
                    && ip[15] == 0
            }
        }
    }

    /// Return true if this address is loopback (`127.0.0.0/8` or `::1`).
    pub const fn is_loopback(&self) -> bool {
        match self {
            Self::V4 { ip, .. } => ip[0] == 127,
            Self::V6 { ip, .. } => {
                ip[0] == 0
                    && ip[1] == 0
                    && ip[2] == 0
                    && ip[3] == 0
                    && ip[4] == 0
                    && ip[5] == 0
                    && ip[6] == 0
                    && ip[7] == 0
                    && ip[8] == 0
                    && ip[9] == 0
                    && ip[10] == 0
                    && ip[11] == 0
                    && ip[12] == 0
                    && ip[13] == 0
                    && ip[14] == 0
                    && ip[15] == 1
            }
        }
    }

    /// Return true if this is an IPv4 limited broadcast address (`255.255.255.255`).
    pub const fn is_broadcast(&self) -> bool {
        match self {
            Self::V4 { ip, .. } => ip[0] == 255 && ip[1] == 255 && ip[2] == 255 && ip[3] == 255,
            Self::V6 { .. } => false,
        }
    }

    /// Extract IPv4 octets if this is a V4 address.
    pub const fn as_v4_ip(&self) -> Option<[u8; 4]> {
        match self {
            Self::V4 { ip, .. } => Some(*ip),
            Self::V6 { .. } => None,
        }
    }

    /// Serialize to Winsock `SOCKADDR_IN` (16 bytes) or `SOCKADDR_IN6` (28 bytes).
    pub fn to_wire_bytes(&self) -> Vec<u8> {
        match self {
            Self::V4 { ip, port } => {
                let mut buf = vec![0u8; 16];
                buf[0..2].copy_from_slice(&AF_INET.to_le_bytes());
                buf[2..4].copy_from_slice(&port.to_be_bytes());
                buf[4..8].copy_from_slice(ip);
                buf
            }
            Self::V6 {
                ip,
                port,
                flowinfo,
                scope_id,
            } => {
                let mut buf = vec![0u8; 28];
                buf[0..2].copy_from_slice(&AF_INET6.to_le_bytes());
                buf[2..4].copy_from_slice(&port.to_be_bytes());
                buf[4..8].copy_from_slice(&flowinfo.to_be_bytes());
                buf[8..24].copy_from_slice(ip);
                buf[24..28].copy_from_slice(&scope_id.to_le_bytes());
                buf
            }
        }
    }

    /// Deserialize from Winsock `SOCKADDR_IN` or `SOCKADDR_IN6` bytes.
    pub fn from_wire_bytes(bytes: &[u8]) -> Result<Self, i32> {
        if bytes.len() < 2 {
            return Err(WSAEINVAL);
        }
        let family = u16::from_le_bytes([bytes[0], bytes[1]]);
        match family {
            AF_INET => {
                if bytes.len() < 16 {
                    return Err(WSAEINVAL);
                }
                let port = u16::from_be_bytes([bytes[2], bytes[3]]);
                let ip = [bytes[4], bytes[5], bytes[6], bytes[7]];
                Ok(Self::V4 { ip, port })
            }
            AF_INET6 => {
                if bytes.len() < 28 {
                    return Err(WSAEINVAL);
                }
                let port = u16::from_be_bytes([bytes[2], bytes[3]]);
                let flowinfo = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
                let mut ip = [0u8; 16];
                ip.copy_from_slice(&bytes[8..24]);
                let scope_id = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
                Ok(Self::V6 {
                    ip,
                    port,
                    flowinfo,
                    scope_id,
                })
            }
            _ => Err(WSAEAFNOSUPPORT),
        }
    }
}

/// Hints passed to `getaddrinfo`.
#[derive(Debug, Clone, Default)]
pub struct AddrInfoHints {
    pub flags: i32,
    pub family: u16,
    pub sock_type: i32,
    pub protocol: i32,
}

/// Result entry from `getaddrinfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddrInfo {
    pub flags: i32,
    pub family: u16,
    pub sock_type: i32,
    pub protocol: i32,
    pub canon_name: Option<String>,
    pub addr: SockAddr,
}

/// Result entry from `gethostbyname`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostEnt {
    pub name: String,
    pub aliases: Vec<String>,
    pub addr_type: u16,
    pub addr_list: Vec<[u8; 4]>,
}

/// Descriptor entry for `WSAPoll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WsaPollFd {
    pub fd: SocketHandle,
    pub events: i16,
    pub revents: i16,
}

/// Ready socket lists returned by `select`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SelectResult {
    pub read: Vec<SocketHandle>,
    pub write: Vec<SocketHandle>,
    pub except: Vec<SocketHandle>,
}

/// Network events returned by `WSAEnumNetworkEvents`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WsaNetworkEvents {
    pub network_events: u32,
    pub error_codes: BTreeMap<u32, i32>,
}

/// Outbound packet queued for the external virtual network (e.g., wisp relay or netstack).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualNetPacket {
    pub socket: SocketHandle,
    pub protocol: i32,
    pub src: SockAddr,
    pub dst: SockAddr,
    pub payload: Vec<u8>,
}

/// Lifecycle state of a Winsock socket.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SocketState {
    Unbound,
    Bound,
    Listening,
    Connected,
    Closed,
}

/// Snapshot of an active TCP socket for `iphlpapi` table queries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TcpSocketSnapshot {
    pub handle: SocketHandle,
    pub state: SocketState,
    pub local: SockAddr,
    pub remote: Option<SockAddr>,
    pub owning_pid: u32,
}

/// Snapshot of an active UDP socket for `iphlpapi` table queries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UdpSocketSnapshot {
    pub handle: SocketHandle,
    pub local: SockAddr,
    pub owning_pid: u32,
}

#[derive(Debug, Clone)]
struct SocketOptions {
    reuse_addr: bool,
    keep_alive: bool,
    broadcast: bool,
    tcp_nodelay: bool,
    rcv_buf: usize,
    snd_buf: usize,
    linger_on: bool,
    linger_secs: u16,
}

impl Default for SocketOptions {
    fn default() -> Self {
        Self {
            reuse_addr: false,
            keep_alive: false,
            broadcast: false,
            tcp_nodelay: false,
            rcv_buf: 65_536,
            snd_buf: 65_536,
            linger_on: false,
            linger_secs: 0,
        }
    }
}

#[derive(Debug, Clone)]
struct SocketEntry {
    family: u16,
    sock_type: i32,
    protocol: i32,
    state: SocketState,
    local_addr: Option<SockAddr>,
    peer_addr: Option<SockAddr>,
    peer_socket: Option<SocketHandle>,
    virtual_remote: bool,
    non_blocking: bool,
    shut_rd: bool,
    shut_wr: bool,
    peer_eof: bool,
    last_error: i32,
    backlog: usize,
    accept_queue: VecDeque<SocketHandle>,
    recv_stream: VecDeque<u8>,
    dgram_queue: VecDeque<(SockAddr, Vec<u8>)>,
    options: SocketOptions,
    event_handle: Option<WsaEventHandle>,
    event_mask: u32,
    pending_events: u32,
    event_errors: BTreeMap<u32, i32>,
    owning_pid: u32,
}

#[derive(Debug, Clone)]
struct WsaEvent {
    signaled: bool,
}

/// Winsock 2.2 runtime (`ws2_32.dll`).
#[derive(Debug, Clone)]
pub struct WsaRuntime {
    init_count: u32,
    last_error: i32,
    next_socket: SocketHandle,
    next_event: WsaEventHandle,
    next_ephemeral_port: u16,
    current_pid: u32,
    hostname: String,
    local_ipv4: [u8; 4],
    sockets: BTreeMap<SocketHandle, SocketEntry>,
    events: BTreeMap<WsaEventHandle, WsaEvent>,
    hosts_v4: BTreeMap<String, Vec<[u8; 4]>>,
    hosts_v6: BTreeMap<String, Vec<[u8; 16]>>,
    virtual_tx_queue: VecDeque<VirtualNetPacket>,
}

impl Default for WsaRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl WsaRuntime {
    /// Create a new uninitialized Winsock 2.2 runtime with default localhost and vibeOS host entries.
    pub fn new() -> Self {
        let mut hosts_v4 = BTreeMap::new();
        hosts_v4.insert("localhost".to_string(), vec![[127, 0, 0, 1]]);
        hosts_v4.insert("vibeos-pc".to_string(), vec![[10, 0, 2, 15]]);
        hosts_v4.insert("vibeos.local".to_string(), vec![[10, 0, 2, 15]]);

        let mut hosts_v6 = BTreeMap::new();
        hosts_v6.insert(
            "localhost".to_string(),
            vec![[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]],
        );

        Self {
            init_count: 0,
            last_error: WSA_SUCCESS,
            next_socket: 100,
            next_event: 1,
            next_ephemeral_port: 49_152,
            current_pid: 1000,
            hostname: "VIBEOS-PC".to_string(),
            local_ipv4: [10, 0, 2, 15],
            sockets: BTreeMap::new(),
            events: BTreeMap::new(),
            hosts_v4,
            hosts_v6,
            virtual_tx_queue: VecDeque::new(),
        }
    }

    /// Set the PID recorded for newly created sockets.
    pub fn set_current_pid(&mut self, pid: u32) {
        self.current_pid = pid;
    }

    /// Set the local machine hostname returned by `gethostname`.
    pub fn set_hostname(&mut self, name: impl Into<String>) {
        let name = name.into();
        self.hosts_v4
            .insert(name.to_ascii_lowercase(), vec![self.local_ipv4]);
        self.hostname = name;
    }

    /// Register a static IPv4 host entry for `getaddrinfo` and `gethostbyname`.
    pub fn add_host_v4(&mut self, name: &str, addrs: Vec<[u8; 4]>) {
        self.hosts_v4.insert(name.to_ascii_lowercase(), addrs);
    }

    /// Register a static IPv6 host entry for `getaddrinfo`.
    pub fn add_host_v6(&mut self, name: &str, addrs: Vec<[u8; 16]>) {
        self.hosts_v6.insert(name.to_ascii_lowercase(), addrs);
    }

    /// `WSAGetLastError`.
    pub fn wsa_get_last_error(&self) -> i32 {
        self.last_error
    }

    /// `WSASetLastError`.
    pub fn wsa_set_last_error(&mut self, err: i32) {
        self.last_error = err;
    }

    fn fail<T>(&mut self, err: i32) -> Result<T, i32> {
        self.last_error = err;
        Err(err)
    }

    fn ensure_init(&mut self) -> Result<(), i32> {
        if self.init_count == 0 {
            return self.fail(WSANOTINITIALISED);
        }
        Ok(())
    }

    /// `WSAStartup(version_requested)`. Supports Winsock 1.0 through 2.2.
    pub fn wsa_startup(&mut self, version_requested: u16) -> Result<WsaData, i32> {
        let major = version_requested & 0xFF;
        let minor = (version_requested >> 8) & 0xFF;
        if major == 0 || major > 2 {
            return self.fail(WSAVERNOTSUPPORTED);
        }
        let negotiated = if major == 1 {
            let eff_minor = minor.min(1);
            (eff_minor << 8) | 1
        } else {
            let eff_minor = minor.min(2);
            (eff_minor << 8) | 2
        };
        self.init_count = self.init_count.saturating_add(1);
        self.last_error = WSA_SUCCESS;
        Ok(WsaData {
            version: negotiated,
            high_version: 0x0202,
            description: "WinSock 2.0 (vibeOS)".to_string(),
            system_status: "Running".to_string(),
            max_sockets: 32_767,
            max_udp_dg: 65_507,
        })
    }

    /// `WSACleanup`. Decrements reference count; when it reaches zero, closes remaining sockets.
    pub fn wsa_cleanup(&mut self) -> Result<(), i32> {
        self.ensure_init()?;
        self.init_count -= 1;
        if self.init_count == 0 {
            self.sockets.clear();
            self.events.clear();
            self.virtual_tx_queue.clear();
        }
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `socket(af, sock_type, protocol)`.
    pub fn socket(&mut self, af: u16, sock_type: i32, protocol: i32) -> Result<SocketHandle, i32> {
        self.ensure_init()?;
        if af != AF_INET && af != AF_INET6 {
            return self.fail(WSAEAFNOSUPPORT);
        }
        let resolved_proto = match (sock_type, protocol) {
            (SOCK_STREAM, IPPROTO_IP | IPPROTO_TCP) => IPPROTO_TCP,
            (SOCK_DGRAM, IPPROTO_IP | IPPROTO_UDP) => IPPROTO_UDP,
            (SOCK_RAW, p) => p,
            (SOCK_STREAM | SOCK_DGRAM, _) => return self.fail(WSAEPROTONOSUPPORT),
            _ => return self.fail(WSAESOCKTNOSUPPORT),
        };

        let handle = self.next_socket;
        self.next_socket += 1;
        self.sockets.insert(
            handle,
            SocketEntry {
                family: af,
                sock_type,
                protocol: resolved_proto,
                state: SocketState::Unbound,
                local_addr: None,
                peer_addr: None,
                peer_socket: None,
                virtual_remote: false,
                non_blocking: false,
                shut_rd: false,
                shut_wr: false,
                peer_eof: false,
                last_error: WSA_SUCCESS,
                backlog: 0,
                accept_queue: VecDeque::new(),
                recv_stream: VecDeque::new(),
                dgram_queue: VecDeque::new(),
                options: SocketOptions::default(),
                event_handle: None,
                event_mask: 0,
                pending_events: 0,
                event_errors: BTreeMap::new(),
                owning_pid: self.current_pid,
            },
        );
        self.last_error = WSA_SUCCESS;
        Ok(handle)
    }

    fn alloc_ephemeral_port(&mut self, proto: i32, family: u16) -> u16 {
        for _ in 0..16_384 {
            let port = self.next_ephemeral_port;
            self.next_ephemeral_port = if self.next_ephemeral_port == 65_535 {
                49_152
            } else {
                self.next_ephemeral_port + 1
            };
            let in_use = self.sockets.values().any(|s| {
                s.state != SocketState::Closed
                    && s.protocol == proto
                    && s.family == family
                    && s.local_addr.map(|a| a.port()) == Some(port)
            });
            if !in_use {
                return port;
            }
        }
        self.next_ephemeral_port
    }

    fn record_event(&mut self, handle: SocketHandle, flag: u32, error: i32) {
        let maybe_ev = if let Some(sock) = self.sockets.get_mut(&handle) {
            if (sock.event_mask & flag) != 0 {
                sock.pending_events |= flag;
                if error != WSA_SUCCESS {
                    sock.event_errors.insert(flag, error);
                }
                sock.event_handle
            } else {
                None
            }
        } else {
            None
        };
        if let Some(ev_h) = maybe_ev
            && let Some(ev) = self.events.get_mut(&ev_h)
        {
            ev.signaled = true;
        }
    }

    /// `bind(sock, addr)`.
    pub fn bind(&mut self, sock: SocketHandle, addr: SockAddr) -> Result<(), i32> {
        self.ensure_init()?;
        let (family, protocol, reuse_addr) = match self.sockets.get(&sock) {
            Some(s) => {
                if s.state != SocketState::Unbound {
                    return self.fail(WSAEINVAL);
                }
                if s.family != addr.family() {
                    return self.fail(WSAEAFNOSUPPORT);
                }
                (s.family, s.protocol, s.options.reuse_addr)
            }
            None => return self.fail(WSAENOTSOCK),
        };

        let resolved_addr = if addr.port() == 0 {
            let p = self.alloc_ephemeral_port(protocol, family);
            addr.with_port(p)
        } else {
            addr
        };

        if !reuse_addr {
            let conflict = self.sockets.iter().any(|(&h, s)| {
                if h == sock || s.state == SocketState::Closed || s.protocol != protocol {
                    return false;
                }
                match s.local_addr {
                    Some(existing) if existing.port() == resolved_addr.port() => {
                        existing == resolved_addr
                            || existing.is_unspecified()
                            || resolved_addr.is_unspecified()
                    }
                    _ => false,
                }
            });
            if conflict {
                return self.fail(WSAEADDRINUSE);
            }
        }

        if let Some(s) = self.sockets.get_mut(&sock) {
            s.local_addr = Some(resolved_addr);
            s.state = SocketState::Bound;
        }
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `listen(sock, backlog)`.
    pub fn listen(&mut self, sock: SocketHandle, backlog: i32) -> Result<(), i32> {
        self.ensure_init()?;
        let entry = match self.sockets.get_mut(&sock) {
            Some(s) => s,
            None => return self.fail(WSAENOTSOCK),
        };
        if entry.sock_type != SOCK_STREAM {
            return self.fail(WSAEOPNOTSUPP);
        }
        if entry.state != SocketState::Bound && entry.state != SocketState::Listening {
            return self.fail(WSAEINVAL);
        }
        entry.backlog = backlog.clamp(1, 1024) as usize;
        entry.state = SocketState::Listening;
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    fn find_listener(&self, target: SockAddr) -> Option<SocketHandle> {
        let mut wildcard_match = None;
        for (&h, s) in &self.sockets {
            if s.state != SocketState::Listening || s.sock_type != SOCK_STREAM {
                continue;
            }
            if let Some(local) = s.local_addr
                && local.family() == target.family()
                && local.port() == target.port()
            {
                if local == target {
                    return Some(h);
                }
                if local.is_unspecified() {
                    wildcard_match = Some(h);
                }
            }
        }
        wildcard_match
    }

    /// `connect(sock, addr)`.
    pub fn connect(&mut self, sock: SocketHandle, addr: SockAddr) -> Result<(), i32> {
        self.ensure_init()?;
        let (family, sock_type, protocol, state, local_addr) = match self.sockets.get(&sock) {
            Some(s) => (s.family, s.sock_type, s.protocol, s.state, s.local_addr),
            None => return self.fail(WSAENOTSOCK),
        };
        if family != addr.family() {
            return self.fail(WSAEAFNOSUPPORT);
        }
        if sock_type == SOCK_DGRAM {
            let local = match local_addr {
                Some(a) => a,
                None => {
                    let port = self.alloc_ephemeral_port(protocol, family);
                    match family {
                        AF_INET => SockAddr::v4([0, 0, 0, 0], port),
                        _ => SockAddr::v6([0; 16], port),
                    }
                }
            };
            if let Some(s) = self.sockets.get_mut(&sock) {
                s.local_addr = Some(local);
                s.peer_addr = Some(addr);
                s.state = SocketState::Connected;
            }
            self.last_error = WSA_SUCCESS;
            return Ok(());
        }

        if state == SocketState::Connected {
            return self.fail(WSAEISCONN);
        }
        if state == SocketState::Listening {
            return self.fail(WSAEINVAL);
        }

        // Auto-bind ephemeral local address if unbound.
        let client_local = match local_addr {
            Some(a) => a,
            None => {
                let port = self.alloc_ephemeral_port(protocol, family);
                match addr {
                    SockAddr::V4 { .. } => {
                        let ip = if addr.is_loopback() {
                            [127, 0, 0, 1]
                        } else {
                            self.local_ipv4
                        };
                        SockAddr::v4(ip, port)
                    }
                    SockAddr::V6 { .. } => SockAddr::v6(
                        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
                        port,
                    ),
                }
            }
        };

        if let Some(listener_h) = self.find_listener(addr) {
            let (listener_backlog, queue_len, listener_pid) = match self.sockets.get(&listener_h) {
                Some(l) => (l.backlog, l.accept_queue.len(), l.owning_pid),
                None => return self.fail(WSAECONNREFUSED),
            };
            if queue_len >= listener_backlog {
                return self.fail(WSAECONNREFUSED);
            }

            let server_sock = self.next_socket;
            self.next_socket += 1;
            self.sockets.insert(
                server_sock,
                SocketEntry {
                    family,
                    sock_type: SOCK_STREAM,
                    protocol: IPPROTO_TCP,
                    state: SocketState::Connected,
                    local_addr: Some(addr),
                    peer_addr: Some(client_local),
                    peer_socket: Some(sock),
                    virtual_remote: false,
                    non_blocking: false,
                    shut_rd: false,
                    shut_wr: false,
                    peer_eof: false,
                    last_error: WSA_SUCCESS,
                    backlog: 0,
                    accept_queue: VecDeque::new(),
                    recv_stream: VecDeque::new(),
                    dgram_queue: VecDeque::new(),
                    options: SocketOptions::default(),
                    event_handle: None,
                    event_mask: 0,
                    pending_events: 0,
                    event_errors: BTreeMap::new(),
                    owning_pid: listener_pid,
                },
            );

            if let Some(l) = self.sockets.get_mut(&listener_h) {
                l.accept_queue.push_back(server_sock);
            }
            if let Some(c) = self.sockets.get_mut(&sock) {
                c.local_addr = Some(client_local);
                c.peer_addr = Some(addr);
                c.peer_socket = Some(server_sock);
                c.virtual_remote = false;
                c.state = SocketState::Connected;
            }
            self.record_event(listener_h, FD_ACCEPT, WSA_SUCCESS);
            self.record_event(sock, FD_CONNECT, WSA_SUCCESS);
            self.record_event(sock, FD_WRITE, WSA_SUCCESS);
            self.last_error = WSA_SUCCESS;
            Ok(())
        } else if addr.is_loopback() || addr.is_unspecified() {
            self.fail(WSAECONNREFUSED)
        } else {
            // Remote address routed through virtual-net outbound queue.
            if let Some(c) = self.sockets.get_mut(&sock) {
                c.local_addr = Some(client_local);
                c.peer_addr = Some(addr);
                c.peer_socket = None;
                c.virtual_remote = true;
                c.state = SocketState::Connected;
            }
            self.record_event(sock, FD_CONNECT, WSA_SUCCESS);
            self.record_event(sock, FD_WRITE, WSA_SUCCESS);
            self.last_error = WSA_SUCCESS;
            Ok(())
        }
    }

    /// `accept(listen_sock)`. Returns `(accepted_socket, peer_addr)`.
    pub fn accept(&mut self, listen_sock: SocketHandle) -> Result<(SocketHandle, SockAddr), i32> {
        self.ensure_init()?;
        let (is_listening, non_blocking) = match self.sockets.get(&listen_sock) {
            Some(s) => (s.state == SocketState::Listening, s.non_blocking),
            None => return self.fail(WSAENOTSOCK),
        };
        if !is_listening {
            return self.fail(WSAEINVAL);
        }
        let accepted = self
            .sockets
            .get_mut(&listen_sock)
            .and_then(|s| s.accept_queue.pop_front());
        match accepted {
            Some(h) => {
                let peer = self
                    .sockets
                    .get(&h)
                    .and_then(|s| s.peer_addr)
                    .unwrap_or(SockAddr::v4([127, 0, 0, 1], 0));
                self.last_error = WSA_SUCCESS;
                Ok((h, peer))
            }
            None => {
                if non_blocking {
                    self.fail(WSAEWOULDBLOCK)
                } else {
                    self.fail(WSAEWOULDBLOCK)
                }
            }
        }
    }

    /// `send(sock, data, flags)`.
    pub fn send(&mut self, sock: SocketHandle, data: &[u8], flags: i32) -> Result<usize, i32> {
        self.ensure_init()?;
        let (sock_type, state, shut_wr, peer_sock, virtual_remote, local, peer) =
            match self.sockets.get(&sock) {
                Some(s) => (
                    s.sock_type,
                    s.state,
                    s.shut_wr,
                    s.peer_socket,
                    s.virtual_remote,
                    s.local_addr,
                    s.peer_addr,
                ),
                None => return self.fail(WSAENOTSOCK),
            };
        if state != SocketState::Connected {
            return self.fail(WSAENOTCONN);
        }
        if shut_wr {
            return self.fail(WSAESHUTDOWN);
        }
        if sock_type == SOCK_DGRAM {
            let dst = match peer {
                Some(p) => p,
                None => return self.fail(WSAEDESTADDRREQ),
            };
            return self.sendto(sock, data, flags, dst);
        }
        if virtual_remote {
            let src = local.unwrap_or(SockAddr::v4(self.local_ipv4, 0));
            let dst = peer.unwrap_or(SockAddr::v4([0, 0, 0, 0], 0));
            self.virtual_tx_queue.push_back(VirtualNetPacket {
                socket: sock,
                protocol: IPPROTO_TCP,
                src,
                dst,
                payload: data.to_vec(),
            });
            self.last_error = WSA_SUCCESS;
            return Ok(data.len());
        }
        let peer_h = match peer_sock {
            Some(h) => h,
            None => return self.fail(WSAECONNRESET),
        };
        let deliver_ok = match self.sockets.get_mut(&peer_h) {
            Some(p) if p.state == SocketState::Connected && !p.shut_rd => {
                p.recv_stream.extend(data);
                true
            }
            _ => false,
        };
        if !deliver_ok {
            return self.fail(WSAECONNRESET);
        }
        self.record_event(peer_h, FD_READ, WSA_SUCCESS);
        self.last_error = WSA_SUCCESS;
        Ok(data.len())
    }

    /// `recv(sock, max_len, flags)`.
    pub fn recv(&mut self, sock: SocketHandle, max_len: usize, flags: i32) -> Result<Vec<u8>, i32> {
        self.ensure_init()?;
        let sock_type = match self.sockets.get(&sock) {
            Some(s) => s.sock_type,
            None => return self.fail(WSAENOTSOCK),
        };
        if sock_type == SOCK_DGRAM {
            let (bytes, _) = self.recvfrom(sock, max_len, flags)?;
            return Ok(bytes);
        }

        let entry = match self.sockets.get_mut(&sock) {
            Some(s) => s,
            None => return self.fail(WSAENOTSOCK),
        };
        if entry.state != SocketState::Connected {
            return self.fail(WSAENOTCONN);
        }
        if entry.shut_rd {
            self.last_error = WSA_SUCCESS;
            return Ok(Vec::new());
        }
        if entry.recv_stream.is_empty() {
            if entry.peer_eof {
                self.last_error = WSA_SUCCESS;
                return Ok(Vec::new());
            }
            return self.fail(WSAEWOULDBLOCK);
        }

        let count = max_len.min(entry.recv_stream.len());
        let peek = (flags & MSG_PEEK) != 0;
        let mut out = Vec::with_capacity(count);
        if peek {
            for b in entry.recv_stream.iter().take(count) {
                out.push(*b);
            }
        } else {
            for _ in 0..count {
                if let Some(b) = entry.recv_stream.pop_front() {
                    out.push(b);
                }
            }
        }
        self.last_error = WSA_SUCCESS;
        Ok(out)
    }

    /// `sendto(sock, data, flags, dest)`.
    pub fn sendto(
        &mut self,
        sock: SocketHandle,
        data: &[u8],
        _flags: i32,
        dest: SockAddr,
    ) -> Result<usize, i32> {
        self.ensure_init()?;
        let (family, sock_type, protocol, shut_wr, broadcast_ok, local_addr) =
            match self.sockets.get(&sock) {
                Some(s) => (
                    s.family,
                    s.sock_type,
                    s.protocol,
                    s.shut_wr,
                    s.options.broadcast,
                    s.local_addr,
                ),
                None => return self.fail(WSAENOTSOCK),
            };
        if sock_type != SOCK_DGRAM {
            return self.send(sock, data, _flags);
        }
        if family != dest.family() {
            return self.fail(WSAEAFNOSUPPORT);
        }
        if shut_wr {
            return self.fail(WSAESHUTDOWN);
        }
        if dest.is_broadcast() && !broadcast_ok {
            return self.fail(WSAEOPNOTSUPP);
        }

        let src = match local_addr {
            Some(a) => a,
            None => {
                let port = self.alloc_ephemeral_port(protocol, family);
                let bound = match family {
                    AF_INET => SockAddr::v4(
                        if dest.is_loopback() {
                            [127, 0, 0, 1]
                        } else {
                            self.local_ipv4
                        },
                        port,
                    ),
                    _ => SockAddr::v6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], port),
                };
                if let Some(s) = self.sockets.get_mut(&sock) {
                    s.local_addr = Some(bound);
                    if s.state == SocketState::Unbound {
                        s.state = SocketState::Bound;
                    }
                }
                bound
            }
        };

        // Find matching local UDP recipients.
        let targets: Vec<SocketHandle> = self
            .sockets
            .iter()
            .filter_map(|(&h, s)| {
                if s.sock_type != SOCK_DGRAM || s.state == SocketState::Closed || s.shut_rd {
                    return None;
                }
                let l = s.local_addr?;
                if l.family() != dest.family() || l.port() != dest.port() {
                    return None;
                }
                if dest.is_broadcast() || l == dest || l.is_unspecified() {
                    Some(h)
                } else {
                    None
                }
            })
            .collect();

        if targets.is_empty() {
            self.virtual_tx_queue.push_back(VirtualNetPacket {
                socket: sock,
                protocol: IPPROTO_UDP,
                src,
                dst: dest,
                payload: data.to_vec(),
            });
        } else {
            for target_h in targets {
                if let Some(t) = self.sockets.get_mut(&target_h) {
                    t.dgram_queue.push_back((src, data.to_vec()));
                }
                self.record_event(target_h, FD_READ, WSA_SUCCESS);
            }
        }
        self.last_error = WSA_SUCCESS;
        Ok(data.len())
    }

    /// `recvfrom(sock, max_len, flags)`.
    pub fn recvfrom(
        &mut self,
        sock: SocketHandle,
        max_len: usize,
        flags: i32,
    ) -> Result<(Vec<u8>, SockAddr), i32> {
        self.ensure_init()?;
        let entry = match self.sockets.get_mut(&sock) {
            Some(s) => s,
            None => return self.fail(WSAENOTSOCK),
        };
        if entry.sock_type != SOCK_DGRAM {
            let peer = entry.peer_addr.unwrap_or(SockAddr::v4([0, 0, 0, 0], 0));
            let data = self.recv(sock, max_len, flags)?;
            return Ok((data, peer));
        }
        if entry.shut_rd {
            return self.fail(WSAESHUTDOWN);
        }
        let peek = (flags & MSG_PEEK) != 0;
        let item = if peek {
            entry.dgram_queue.front().cloned()
        } else {
            entry.dgram_queue.pop_front()
        };
        match item {
            Some((src, payload)) => {
                if payload.len() > max_len {
                    return self.fail(WSAEMSGSIZE);
                }
                self.last_error = WSA_SUCCESS;
                Ok((payload, src))
            }
            None => self.fail(WSAEWOULDBLOCK),
        }
    }

    /// `shutdown(sock, how)`.
    pub fn shutdown(&mut self, sock: SocketHandle, how: i32) -> Result<(), i32> {
        self.ensure_init()?;
        if how != SD_RECEIVE && how != SD_SEND && how != SD_BOTH {
            return self.fail(WSAEINVAL);
        }
        let peer_h = match self.sockets.get_mut(&sock) {
            Some(s) => {
                if how == SD_RECEIVE || how == SD_BOTH {
                    s.shut_rd = true;
                }
                if how == SD_SEND || how == SD_BOTH {
                    s.shut_wr = true;
                }
                s.peer_socket
            }
            None => return self.fail(WSAENOTSOCK),
        };
        if (how == SD_SEND || how == SD_BOTH)
            && let Some(ph) = peer_h
        {
            if let Some(p) = self.sockets.get_mut(&ph) {
                p.peer_eof = true;
            }
            self.record_event(ph, FD_CLOSE, WSA_SUCCESS);
        }
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `closesocket(sock)`.
    pub fn closesocket(&mut self, sock: SocketHandle) -> Result<(), i32> {
        self.ensure_init()?;
        let removed = match self.sockets.remove(&sock) {
            Some(s) => s,
            None => return self.fail(WSAENOTSOCK),
        };
        if let Some(peer_h) = removed.peer_socket {
            if let Some(p) = self.sockets.get_mut(&peer_h) {
                p.peer_eof = true;
                p.peer_socket = None;
            }
            self.record_event(peer_h, FD_CLOSE, WSA_SUCCESS);
        }
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `getsockname(sock)`.
    pub fn getsockname(&mut self, sock: SocketHandle) -> Result<SockAddr, i32> {
        self.ensure_init()?;
        match self.sockets.get(&sock) {
            Some(s) => match s.local_addr {
                Some(addr) => {
                    self.last_error = WSA_SUCCESS;
                    Ok(addr)
                }
                None => self.fail(WSAEINVAL),
            },
            None => self.fail(WSAENOTSOCK),
        }
    }

    /// `getpeername(sock)`.
    pub fn getpeername(&mut self, sock: SocketHandle) -> Result<SockAddr, i32> {
        self.ensure_init()?;
        match self.sockets.get(&sock) {
            Some(s) => match s.peer_addr {
                Some(addr) => {
                    self.last_error = WSA_SUCCESS;
                    Ok(addr)
                }
                None => self.fail(WSAENOTCONN),
            },
            None => self.fail(WSAENOTSOCK),
        }
    }

    /// `ioctlsocket(sock, cmd, arg)`. Supports `FIONBIO` and `FIONREAD`.
    pub fn ioctlsocket(&mut self, sock: SocketHandle, cmd: u32, arg: u32) -> Result<u32, i32> {
        self.ensure_init()?;
        let entry = match self.sockets.get_mut(&sock) {
            Some(s) => s,
            None => return self.fail(WSAENOTSOCK),
        };
        match cmd {
            FIONBIO => {
                entry.non_blocking = arg != 0;
                self.last_error = WSA_SUCCESS;
                Ok(if entry.non_blocking { 1 } else { 0 })
            }
            FIONREAD => {
                let avail = if entry.sock_type == SOCK_DGRAM {
                    entry.dgram_queue.front().map_or(0, |(_, d)| d.len()) as u32
                } else {
                    entry.recv_stream.len() as u32
                };
                self.last_error = WSA_SUCCESS;
                Ok(avail)
            }
            _ => self.fail(WSAEINVAL),
        }
    }

    /// `setsockopt(sock, level, optname, value)`.
    pub fn setsockopt(
        &mut self,
        sock: SocketHandle,
        level: i32,
        optname: i32,
        value: i32,
    ) -> Result<(), i32> {
        self.ensure_init()?;
        let entry = match self.sockets.get_mut(&sock) {
            Some(s) => s,
            None => return self.fail(WSAENOTSOCK),
        };
        match (level, optname) {
            (SOL_SOCKET, SO_REUSEADDR) => entry.options.reuse_addr = value != 0,
            (SOL_SOCKET, SO_KEEPALIVE) => entry.options.keep_alive = value != 0,
            (SOL_SOCKET, SO_BROADCAST) => entry.options.broadcast = value != 0,
            (SOL_SOCKET, SO_RCVBUF) => entry.options.rcv_buf = value.max(1024) as usize,
            (SOL_SOCKET, SO_SNDBUF) => entry.options.snd_buf = value.max(1024) as usize,
            (SOL_SOCKET, SO_LINGER) => {
                entry.options.linger_on = value != 0;
                entry.options.linger_secs = value.max(0) as u16;
            }
            (IPPROTO_TCP, TCP_NODELAY) => entry.options.tcp_nodelay = value != 0,
            _ => return self.fail(WSAENOPROTOOPT),
        }
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `getsockopt(sock, level, optname)`.
    pub fn getsockopt(
        &mut self,
        sock: SocketHandle,
        level: i32,
        optname: i32,
    ) -> Result<i32, i32> {
        self.ensure_init()?;
        let entry = match self.sockets.get_mut(&sock) {
            Some(s) => s,
            None => return self.fail(WSAENOTSOCK),
        };
        let val = match (level, optname) {
            (SOL_SOCKET, SO_REUSEADDR) => i32::from(entry.options.reuse_addr),
            (SOL_SOCKET, SO_KEEPALIVE) => i32::from(entry.options.keep_alive),
            (SOL_SOCKET, SO_BROADCAST) => i32::from(entry.options.broadcast),
            (SOL_SOCKET, SO_RCVBUF) => entry.options.rcv_buf as i32,
            (SOL_SOCKET, SO_SNDBUF) => entry.options.snd_buf as i32,
            (SOL_SOCKET, SO_TYPE) => entry.sock_type,
            (SOL_SOCKET, SO_ERROR) => {
                let err = entry.last_error;
                entry.last_error = WSA_SUCCESS;
                err
            }
            (SOL_SOCKET, SO_LINGER) => i32::from(entry.options.linger_on),
            (IPPROTO_TCP, TCP_NODELAY) => i32::from(entry.options.tcp_nodelay),
            _ => return self.fail(WSAENOPROTOOPT),
        };
        self.last_error = WSA_SUCCESS;
        Ok(val)
    }

    fn is_readable(&self, entry: &SocketEntry) -> bool {
        match entry.state {
            SocketState::Listening => !entry.accept_queue.is_empty(),
            SocketState::Connected => {
                if entry.sock_type == SOCK_DGRAM {
                    !entry.dgram_queue.is_empty()
                } else {
                    !entry.recv_stream.is_empty() || entry.peer_eof || entry.shut_rd
                }
            }
            SocketState::Bound if entry.sock_type == SOCK_DGRAM => !entry.dgram_queue.is_empty(),
            _ => false,
        }
    }

    fn is_writable(&self, entry: &SocketEntry) -> bool {
        if entry.shut_wr {
            return false;
        }
        match entry.state {
            SocketState::Connected => true,
            SocketState::Bound | SocketState::Unbound if entry.sock_type == SOCK_DGRAM => true,
            _ => false,
        }
    }

    /// `select(read_fds, write_fds, except_fds, timeout_ms)`.
    pub fn select(
        &mut self,
        read_fds: &[SocketHandle],
        write_fds: &[SocketHandle],
        except_fds: &[SocketHandle],
        _timeout_ms: Option<u32>,
    ) -> Result<SelectResult, i32> {
        self.ensure_init()?;
        let mut res = SelectResult::default();
        for &h in read_fds {
            let entry = match self.sockets.get(&h) {
                Some(s) => s,
                None => return self.fail(WSAENOTSOCK),
            };
            if self.is_readable(entry) {
                res.read.push(h);
            }
        }
        for &h in write_fds {
            let entry = match self.sockets.get(&h) {
                Some(s) => s,
                None => return self.fail(WSAENOTSOCK),
            };
            if self.is_writable(entry) {
                res.write.push(h);
            }
        }
        for &h in except_fds {
            let entry = match self.sockets.get(&h) {
                Some(s) => s,
                None => return self.fail(WSAENOTSOCK),
            };
            if entry.last_error != WSA_SUCCESS {
                res.except.push(h);
            }
        }
        self.last_error = WSA_SUCCESS;
        Ok(res)
    }

    /// `WSAPoll(fds, timeout_ms)`. Updates `revents` in place and returns count of ready descriptors.
    pub fn wsa_poll(&mut self, fds: &mut [WsaPollFd], _timeout_ms: i32) -> Result<usize, i32> {
        self.ensure_init()?;
        let mut ready = 0usize;
        for pfd in fds.iter_mut() {
            pfd.revents = 0;
            if pfd.fd == INVALID_SOCKET {
                continue;
            }
            let Some(entry) = self.sockets.get(&pfd.fd) else {
                pfd.revents = POLLNVAL;
                ready += 1;
                continue;
            };
            if (pfd.events & POLLRDNORM) != 0 && self.is_readable(entry) {
                pfd.revents |= POLLRDNORM;
            }
            if (pfd.events & POLLWRNORM) != 0 && self.is_writable(entry) {
                pfd.revents |= POLLWRNORM;
            }
            if entry.peer_eof {
                pfd.revents |= POLLHUP;
            }
            if entry.last_error != WSA_SUCCESS {
                pfd.revents |= POLLERR;
            }
            if pfd.revents != 0 {
                ready += 1;
            }
        }
        self.last_error = WSA_SUCCESS;
        Ok(ready)
    }

    /// `WSACreateEvent`.
    pub fn wsa_create_event(&mut self) -> Result<WsaEventHandle, i32> {
        self.ensure_init()?;
        let h = self.next_event;
        self.next_event += 1;
        self.events.insert(h, WsaEvent { signaled: false });
        self.last_error = WSA_SUCCESS;
        Ok(h)
    }

    /// `WSACloseEvent`.
    pub fn wsa_close_event(&mut self, event: WsaEventHandle) -> Result<(), i32> {
        self.ensure_init()?;
        if self.events.remove(&event).is_none() {
            return self.fail(WSAEINVAL);
        }
        for sock in self.sockets.values_mut() {
            if sock.event_handle == Some(event) {
                sock.event_handle = None;
                sock.event_mask = 0;
            }
        }
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `WSASetEvent`.
    pub fn wsa_set_event(&mut self, event: WsaEventHandle) -> Result<(), i32> {
        self.ensure_init()?;
        let Some(ev) = self.events.get_mut(&event) else {
            return self.fail(WSAEINVAL);
        };
        ev.signaled = true;
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `WSAResetEvent`.
    pub fn wsa_reset_event(&mut self, event: WsaEventHandle) -> Result<(), i32> {
        self.ensure_init()?;
        let Some(ev) = self.events.get_mut(&event) else {
            return self.fail(WSAEINVAL);
        };
        ev.signaled = false;
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `WSAEventSelect(sock, event, network_events)`. Automatically puts `sock` into non-blocking mode.
    pub fn wsa_event_select(
        &mut self,
        sock: SocketHandle,
        event: WsaEventHandle,
        network_events: u32,
    ) -> Result<(), i32> {
        self.ensure_init()?;
        if network_events != 0 && !self.events.contains_key(&event) {
            return self.fail(WSAEINVAL);
        }
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return self.fail(WSAENOTSOCK);
        };
        if network_events == 0 {
            entry.event_handle = None;
            entry.event_mask = 0;
        } else {
            entry.event_handle = Some(event);
            entry.event_mask = network_events;
            entry.non_blocking = true;
        }

        // Immediately surface any already-satisfied conditions.
        let mut ready = 0u32;
        if (network_events & FD_ACCEPT) != 0 && !entry.accept_queue.is_empty() {
            ready |= FD_ACCEPT;
        }
        if (network_events & FD_READ) != 0
            && (!entry.recv_stream.is_empty() || !entry.dgram_queue.is_empty())
        {
            ready |= FD_READ;
        }
        if (network_events & FD_WRITE) != 0 && entry.state == SocketState::Connected && !entry.shut_wr
        {
            ready |= FD_WRITE;
        }
        if (network_events & FD_CLOSE) != 0 && entry.peer_eof {
            ready |= FD_CLOSE;
        }
        if ready != 0 {
            entry.pending_events |= ready;
            if let Some(ev) = self.events.get_mut(&event) {
                ev.signaled = true;
            }
        }
        self.last_error = WSA_SUCCESS;
        Ok(())
    }

    /// `WSAEnumNetworkEvents(sock, event_to_reset)`.
    pub fn wsa_enum_network_events(
        &mut self,
        sock: SocketHandle,
        event_to_reset: Option<WsaEventHandle>,
    ) -> Result<WsaNetworkEvents, i32> {
        self.ensure_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return self.fail(WSAENOTSOCK);
        };
        let events = WsaNetworkEvents {
            network_events: entry.pending_events,
            error_codes: std::mem::take(&mut entry.event_errors),
        };
        entry.pending_events = 0;
        if let Some(ev_h) = event_to_reset
            && let Some(ev) = self.events.get_mut(&ev_h)
        {
            ev.signaled = false;
        }
        self.last_error = WSA_SUCCESS;
        Ok(events)
    }

    /// `WSAWaitForMultipleEvents`. Returns the index of the first signaled event (or `None` on timeout).
    pub fn wsa_wait_for_multiple_events(
        &mut self,
        events: &[WsaEventHandle],
        wait_all: bool,
    ) -> Result<Option<usize>, i32> {
        self.ensure_init()?;
        if events.is_empty() {
            return self.fail(WSAEINVAL);
        }
        let mut all_signaled = true;
        let mut first_signaled = None;
        for (idx, &ev_h) in events.iter().enumerate() {
            let Some(ev) = self.events.get(&ev_h) else {
                return self.fail(WSAEINVAL);
            };
            if ev.signaled {
                if first_signaled.is_none() {
                    first_signaled = Some(idx);
                }
            } else {
                all_signaled = false;
            }
        }
        self.last_error = WSA_SUCCESS;
        if wait_all {
            Ok(if all_signaled { Some(0) } else { None })
        } else {
            Ok(first_signaled)
        }
    }

    /// `gethostname`.
    pub fn gethostname(&mut self) -> Result<String, i32> {
        self.ensure_init()?;
        self.last_error = WSA_SUCCESS;
        Ok(self.hostname.clone())
    }

    /// `gethostbyname(name)`.
    pub fn gethostbyname(&mut self, name: &str) -> Result<HostEnt, i32> {
        self.ensure_init()?;
        if let Some(ip) = parse_ipv4(name) {
            self.last_error = WSA_SUCCESS;
            return Ok(HostEnt {
                name: name.to_string(),
                aliases: Vec::new(),
                addr_type: AF_INET,
                addr_list: vec![ip],
            });
        }
        let key = if name.is_empty() {
            self.hostname.to_ascii_lowercase()
        } else {
            name.to_ascii_lowercase()
        };
        if let Some(addrs) = self.hosts_v4.get(&key) {
            self.last_error = WSA_SUCCESS;
            return Ok(HostEnt {
                name: key,
                aliases: Vec::new(),
                addr_type: AF_INET,
                addr_list: addrs.clone(),
            });
        }
        self.fail(WSAHOST_NOT_FOUND)
    }

    /// `getaddrinfo(node, service, hints)`.
    pub fn getaddrinfo(
        &mut self,
        node: Option<&str>,
        service: Option<&str>,
        hints: Option<&AddrInfoHints>,
    ) -> Result<Vec<AddrInfo>, i32> {
        self.ensure_init()?;
        let hints = hints.cloned().unwrap_or_default();
        if node.is_none() && service.is_none() {
            return self.fail(WSAHOST_NOT_FOUND);
        }

        let port = match service {
            Some(s) if !s.is_empty() => resolve_service_port(s).ok_or(WSANO_DATA)?,
            _ => 0,
        };

        let sock_types: Vec<(i32, i32)> = match (hints.sock_type, hints.protocol) {
            (0, 0) => vec![(SOCK_STREAM, IPPROTO_TCP), (SOCK_DGRAM, IPPROTO_UDP)],
            (SOCK_STREAM, 0 | IPPROTO_TCP) => vec![(SOCK_STREAM, IPPROTO_TCP)],
            (SOCK_DGRAM, 0 | IPPROTO_UDP) => vec![(SOCK_DGRAM, IPPROTO_UDP)],
            (st, pr) => vec![(st, pr)],
        };

        let mut addrs: Vec<(SockAddr, Option<String>)> = Vec::new();
        let want_v4 = hints.family == AF_UNSPEC || hints.family == AF_INET;
        let want_v6 = hints.family == AF_UNSPEC || hints.family == AF_INET6;

        match node {
            None | Some("") => {
                if (hints.flags & AI_PASSIVE) != 0 {
                    if want_v4 {
                        addrs.push((SockAddr::v4([0, 0, 0, 0], port), None));
                    }
                    if want_v6 {
                        addrs.push((SockAddr::v6([0; 16], port), None));
                    }
                } else {
                    if want_v4 {
                        addrs.push((SockAddr::v4([127, 0, 0, 1], port), None));
                    }
                    if want_v6 {
                        addrs.push((
                            SockAddr::v6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], port),
                            None,
                        ));
                    }
                }
            }
            Some(host) => {
                if let Some(ip4) = parse_ipv4(host) {
                    if want_v4 {
                        addrs.push((SockAddr::v4(ip4, port), Some(host.to_string())));
                    }
                } else if let Some(ip6) = parse_ipv6(host) {
                    if want_v6 {
                        addrs.push((SockAddr::v6(ip6, port), Some(host.to_string())));
                    }
                } else if (hints.flags & AI_NUMERICHOST) != 0 {
                    return self.fail(WSAHOST_NOT_FOUND);
                } else {
                    let key = host.to_ascii_lowercase();
                    if want_v4
                        && let Some(list) = self.hosts_v4.get(&key)
                    {
                        for &ip in list {
                            addrs.push((SockAddr::v4(ip, port), Some(key.clone())));
                        }
                    }
                    if want_v6
                        && let Some(list) = self.hosts_v6.get(&key)
                    {
                        for &ip in list {
                            addrs.push((SockAddr::v6(ip, port), Some(key.clone())));
                        }
                    }
                }
            }
        }

        if addrs.is_empty() {
            return self.fail(WSAHOST_NOT_FOUND);
        }

        let mut results = Vec::new();
        for (addr, canon) in addrs {
            for &(st, pr) in &sock_types {
                results.push(AddrInfo {
                    flags: hints.flags,
                    family: addr.family(),
                    sock_type: st,
                    protocol: pr,
                    canon_name: if (hints.flags & AI_CANONNAME) != 0 {
                        canon.clone()
                    } else {
                        None
                    },
                    addr,
                });
            }
        }
        self.last_error = WSA_SUCCESS;
        Ok(results)
    }

    /// Inject inbound TCP data from the virtual network into a connected virtual-remote socket.
    pub fn inject_virtual_rx_tcp(
        &mut self,
        sock: SocketHandle,
        data: &[u8],
    ) -> Result<(), i32> {
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(WSAENOTSOCK);
        };
        if entry.sock_type != SOCK_STREAM || entry.state != SocketState::Connected {
            return Err(WSAENOTCONN);
        }
        entry.recv_stream.extend(data);
        self.record_event(sock, FD_READ, WSA_SUCCESS);
        Ok(())
    }

    /// Inject an inbound UDP datagram from the virtual network to matching bound sockets.
    pub fn inject_virtual_rx_udp(&mut self, src: SockAddr, dst: SockAddr, payload: Vec<u8>) -> usize {
        let targets: Vec<SocketHandle> = self
            .sockets
            .iter()
            .filter_map(|(&h, s)| {
                if s.sock_type != SOCK_DGRAM || s.state == SocketState::Closed || s.shut_rd {
                    return None;
                }
                let l = s.local_addr?;
                if l.family() == dst.family()
                    && l.port() == dst.port()
                    && (l == dst || l.is_unspecified())
                {
                    Some(h)
                } else {
                    None
                }
            })
            .collect();
        let count = targets.len();
        for h in targets {
            if let Some(s) = self.sockets.get_mut(&h) {
                s.dgram_queue.push_back((src, payload.clone()));
            }
            self.record_event(h, FD_READ, WSA_SUCCESS);
        }
        count
    }

    /// Drain all queued outbound virtual-network packets.
    pub fn drain_virtual_tx(&mut self) -> Vec<VirtualNetPacket> {
        self.virtual_tx_queue.drain(..).collect()
    }

    /// Export active TCP sockets for `iphlpapi.dll` `GetTcpTable2`.
    pub fn tcp_snapshots(&self) -> Vec<TcpSocketSnapshot> {
        self.sockets
            .iter()
            .filter_map(|(&h, s)| {
                if s.sock_type != SOCK_STREAM || s.state == SocketState::Unbound {
                    return None;
                }
                let local = s.local_addr?;
                Some(TcpSocketSnapshot {
                    handle: h,
                    state: s.state,
                    local,
                    remote: s.peer_addr,
                    owning_pid: s.owning_pid,
                })
            })
            .collect()
    }

    /// Export active UDP sockets for `iphlpapi.dll` `GetUdpTable`.
    pub fn udp_snapshots(&self) -> Vec<UdpSocketSnapshot> {
        self.sockets
            .iter()
            .filter_map(|(&h, s)| {
                if s.sock_type != SOCK_DGRAM {
                    return None;
                }
                let local = s.local_addr?;
                Some(UdpSocketSnapshot {
                    handle: h,
                    local,
                    owning_pid: s.owning_pid,
                })
            })
            .collect()
    }
}

/// Parse a dotted-decimal IPv4 string (e.g. `"127.0.0.1"`).
pub fn parse_ipv4(s: &str) -> Option<[u8; 4]> {
    let mut parts = s.split('.');
    let a = parts.next()?.parse::<u8>().ok()?;
    let b = parts.next()?.parse::<u8>().ok()?;
    let c = parts.next()?.parse::<u8>().ok()?;
    let d = parts.next()?.parse::<u8>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some([a, b, c, d])
}

/// Parse an IPv6 string (supports `::` compression and full 8-group notation).
pub fn parse_ipv6(s: &str) -> Option<[u8; 16]> {
    if !s.contains(':') {
        return None;
    }
    let (left_str, right_str) = match s.split_once("::") {
        Some((l, r)) => {
            if r.contains("::") {
                return None;
            }
            (l, Some(r))
        }
        None => (s, None),
    };

    let parse_groups = |part: &str| -> Option<Vec<u16>> {
        if part.is_empty() {
            return Some(Vec::new());
        }
        let mut out = Vec::new();
        for tok in part.split(':') {
            if tok.is_empty() || tok.len() > 4 {
                return None;
            }
            out.push(u16::from_str_radix(tok, 16).ok()?);
        }
        Some(out)
    };

    let left = parse_groups(left_str)?;
    let mut groups = [0u16; 8];
    if let Some(r_str) = right_str {
        let right = parse_groups(r_str)?;
        if left.len() + right.len() > 8 {
            return None;
        }
        for (i, &g) in left.iter().enumerate() {
            groups[i] = g;
        }
        let start = 8 - right.len();
        for (i, &g) in right.iter().enumerate() {
            groups[start + i] = g;
        }
    } else {
        if left.len() != 8 {
            return None;
        }
        groups.copy_from_slice(&left);
    }

    let mut out = [0u8; 16];
    for (i, g) in groups.iter().enumerate() {
        let b = g.to_be_bytes();
        out[i * 2] = b[0];
        out[i * 2 + 1] = b[1];
    }
    Some(out)
}

fn resolve_service_port(service: &str) -> Option<u16> {
    if let Ok(p) = service.parse::<u16>() {
        return Some(p);
    }
    match service.to_ascii_lowercase().as_str() {
        "ftp" => Some(21),
        "ssh" => Some(22),
        "telnet" => Some(23),
        "smtp" => Some(25),
        "dns" | "domain" => Some(53),
        "http" => Some(80),
        "pop3" => Some(110),
        "ntp" => Some(123),
        "imap" => Some(143),
        "ldap" => Some(389),
        "https" => Some(443),
        "smb" | "microsoft-ds" => Some(445),
        "rdp" | "ms-wbt-server" => Some(3389),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_cleanup_and_uninitialized_error() {
        let mut wsa = WsaRuntime::new();
        assert_eq!(wsa.socket(AF_INET, SOCK_STREAM, 0), Err(WSANOTINITIALISED));
        let data = wsa.wsa_startup(0x0202).unwrap();
        assert_eq!(data.version, 0x0202);
        assert_eq!(data.high_version, 0x0202);
        let s = wsa.socket(AF_INET, SOCK_STREAM, 0).unwrap();
        assert!(wsa.closesocket(s).is_ok());
        assert!(wsa.wsa_cleanup().is_ok());
        assert_eq!(wsa.socket(AF_INET, SOCK_STREAM, 0), Err(WSANOTINITIALISED));
    }

    #[test]
    fn tcp_loopback_lifecycle_and_peek() {
        let mut wsa = WsaRuntime::new();
        wsa.wsa_startup(0x0202).unwrap();

        let srv = wsa.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        wsa.bind(srv, SockAddr::v4([127, 0, 0, 1], 8080)).unwrap();
        wsa.listen(srv, 16).unwrap();

        let cli = wsa.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        wsa.connect(cli, SockAddr::v4([127, 0, 0, 1], 8080)).unwrap();

        let (acc, peer) = wsa.accept(srv).unwrap();
        assert_eq!(peer.as_v4_ip(), Some([127, 0, 0, 1]));

        wsa.send(cli, b"hello vibeos", 0).unwrap();
        let peeked = wsa.recv(acc, 5, MSG_PEEK).unwrap();
        assert_eq!(peeked, b"hello");
        let full = wsa.recv(acc, 64, 0).unwrap();
        assert_eq!(full, b"hello vibeos");

        wsa.send(acc, b"pong", 0).unwrap();
        assert_eq!(wsa.recv(cli, 16, 0).unwrap(), b"pong");

        wsa.shutdown(cli, SD_SEND).unwrap();
        assert_eq!(wsa.recv(acc, 16, 0).unwrap(), b"");

        wsa.closesocket(acc).unwrap();
        wsa.closesocket(cli).unwrap();
        wsa.closesocket(srv).unwrap();
    }

    #[test]
    fn udp_loopback_and_virtual_tx() {
        let mut wsa = WsaRuntime::new();
        wsa.wsa_startup(0x0202).unwrap();

        let rx = wsa.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        wsa.bind(rx, SockAddr::v4([0, 0, 0, 0], 5353)).unwrap();

        let tx = wsa.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        wsa.sendto(tx, b"mdns-query", 0, SockAddr::v4([127, 0, 0, 1], 5353))
            .unwrap();
        let (msg, from) = wsa.recvfrom(rx, 64, 0).unwrap();
        assert_eq!(msg, b"mdns-query");
        assert_ne!(from.port(), 0);

        // Remote packet goes to virtual_tx_queue.
        wsa.sendto(tx, b"dns-req", 0, SockAddr::v4([1, 1, 1, 1], 53))
            .unwrap();
        let queued = wsa.drain_virtual_tx();
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].dst, SockAddr::v4([1, 1, 1, 1], 53));
        assert_eq!(queued[0].payload, b"dns-req");
    }

    #[test]
    fn select_poll_and_event_select() {
        let mut wsa = WsaRuntime::new();
        wsa.wsa_startup(0x0202).unwrap();

        let srv = wsa.socket(AF_INET, SOCK_STREAM, 0).unwrap();
        wsa.bind(srv, SockAddr::v4([127, 0, 0, 1], 9001)).unwrap();
        wsa.listen(srv, 8).unwrap();

        let ev = wsa.wsa_create_event().unwrap();
        wsa.wsa_event_select(srv, ev, FD_ACCEPT).unwrap();
        assert_eq!(wsa.wsa_wait_for_multiple_events(&[ev], false).unwrap(), None);

        let cli = wsa.socket(AF_INET, SOCK_STREAM, 0).unwrap();
        wsa.connect(cli, SockAddr::v4([127, 0, 0, 1], 9001)).unwrap();

        assert_eq!(
            wsa.wsa_wait_for_multiple_events(&[ev], false).unwrap(),
            Some(0)
        );
        let net_ev = wsa.wsa_enum_network_events(srv, Some(ev)).unwrap();
        assert_ne!(net_ev.network_events & FD_ACCEPT, 0);

        let sel = wsa.select(&[srv, cli], &[cli], &[], Some(0)).unwrap();
        assert_eq!(sel.read, vec![srv]);
        assert_eq!(sel.write, vec![cli]);

        let mut pfds = [
            WsaPollFd {
                fd: srv,
                events: POLLIN,
                revents: 0,
            },
            WsaPollFd {
                fd: cli,
                events: POLLOUT,
                revents: 0,
            },
        ];
        assert_eq!(wsa.wsa_poll(&mut pfds, 0).unwrap(), 2);
        assert_ne!(pfds[0].revents & POLLRDNORM, 0);
        assert_ne!(pfds[1].revents & POLLWRNORM, 0);
    }

    #[test]
    fn dns_and_sockaddr_wire_roundtrip() {
        let mut wsa = WsaRuntime::new();
        wsa.wsa_startup(0x0202).unwrap();
        wsa.add_host_v4("api.vibeos.test", vec![[192, 168, 10, 42]]);

        let he = wsa.gethostbyname("api.vibeos.test").unwrap();
        assert_eq!(he.addr_list, vec![[192, 168, 10, 42]]);

        let hints = AddrInfoHints {
            flags: AI_CANONNAME,
            family: AF_INET,
            sock_type: SOCK_STREAM,
            protocol: IPPROTO_TCP,
        };
        let ai = wsa
            .getaddrinfo(Some("localhost"), Some("https"), Some(&hints))
            .unwrap();
        assert_eq!(ai.len(), 1);
        assert_eq!(ai[0].addr, SockAddr::v4([127, 0, 0, 1], 443));

        let v6 = SockAddr::v6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], 8443);
        let wire = v6.to_wire_bytes();
        assert_eq!(SockAddr::from_wire_bytes(&wire).unwrap(), v6);
    }
}
