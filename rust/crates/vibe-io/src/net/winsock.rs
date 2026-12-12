//! Guest Winsock HLE state machine (`src/dos/guestWinsockHle.ts` and `src/nt/x86hle/winNet.ts`
//! parity), wired directly to holyWisp Wisp v1/v2.1 streams and Virtual LAN `LISTEN`/`UNLISTEN`/`ACCEPT`.

use std::collections::{BTreeMap, HashMap, VecDeque};

use super::wisp::{
    CLOSE_BLOCKED, CLOSE_NO_RESPONSE, CLOSE_REFUSED, CLOSE_TRANSFER_TIMEOUT, CLOSE_UNREACHABLE,
    CLOSE_VOLUNTARY, StreamType, VLAN_SERVER_ID, VlanEvent, WispMuxEvent, WispSession,
};
use super::{Ipv4Addr, SocketAddrV4};

// Winsock sentinel values
pub const INVALID_SOCKET: u32 = 0xFFFF_FFFF;
pub const SOCKET_ERROR: i32 = -1;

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
pub const IPPROTO_TCP: i32 = 6;
pub const IPPROTO_UDP: i32 = 17;

// send/recv flags
pub const MSG_OOB: i32 = 0x01;
pub const MSG_PEEK: i32 = 0x02;

// shutdown modes
pub const SD_RECEIVE: i32 = 0;
pub const SD_SEND: i32 = 1;
pub const SD_BOTH: i32 = 2;

// ioctlsocket commands
pub const FIONREAD: u32 = 0x4004_667F;
pub const FIONBIO: u32 = 0x8004_667E;
pub const SIOCATMARK: u32 = 0x4004_7307;

// setsockopt / getsockopt levels and options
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

// WSAAsyncSelect event bits
pub const FD_READ: u16 = 0x0001;
pub const FD_WRITE: u16 = 0x0002;
pub const FD_ACCEPT: u16 = 0x0008;
pub const FD_CONNECT: u16 = 0x0010;
pub const FD_CLOSE: u16 = 0x0020;

// Winsock error codes (exact Win32 values)
pub const WSA_OK: i32 = 0;
pub const WSAEACCES: i32 = 10013;
pub const WSAEFAULT: i32 = 10014;
pub const WSAEINVAL: i32 = 10022;
pub const WSAEWOULDBLOCK: i32 = 10035;
pub const WSAEINPROGRESS: i32 = 10036;
pub const WSAEALREADY: i32 = 10037;
pub const WSAENOTSOCK: i32 = 10038;
pub const WSAEMSGSIZE: i32 = 10040;
pub const WSAEPROTONOSUPPORT: i32 = 10043;
pub const WSAESOCKTNOSUPPORT: i32 = 10044;
pub const WSAEOPNOTSUPP: i32 = 10045;
pub const WSAEAFNOSUPPORT: i32 = 10047;
pub const WSAEADDRINUSE: i32 = 10048;
pub const WSAEADDRNOTAVAIL: i32 = 10049;
pub const WSAENETDOWN: i32 = 10050;
pub const WSAECONNRESET: i32 = 10054;
pub const WSAENOBUFS: i32 = 10055;
pub const WSAEISCONN: i32 = 10056;
pub const WSAENOTCONN: i32 = 10057;
pub const WSAESHUTDOWN: i32 = 10058;
pub const WSAETIMEDOUT: i32 = 10060;
pub const WSAECONNREFUSED: i32 = 10061;
pub const WSAEHOSTUNREACH: i32 = 10065;
pub const WSASYSNOTREADY: i32 = 10091;
pub const WSANOTINITIALISED: i32 = 10093;
pub const WSAHOST_NOT_FOUND: i32 = 11001;
pub const WSANO_DATA: i32 = 11004;

pub const DEFAULT_SOCKET_BUFFER: u32 = 65536;
pub const MAX_UDP_PAYLOAD: usize = 65507;
pub const HTTP_PROXY_PORT: u16 = 8080;

/// Result of `WSAStartup`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsaData {
    pub version: u16,
    pub high_version: u16,
    pub description: &'static str,
    pub system_status: &'static str,
    pub max_sockets: u16,
    pub max_udp_dg: u16,
}

/// Result of `gethostbyname`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostEnt {
    pub name: String,
    pub aliases: Vec<String>,
    pub addr_type: i32,
    pub addrs: Vec<Ipv4Addr>,
}

/// Entry returned by `getaddrinfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddrInfo {
    pub flags: i32,
    pub family: i32,
    pub sock_type: i32,
    pub protocol: i32,
    pub addr: SocketAddrV4,
    pub canon_name: Option<String>,
}

/// Readiness result returned by `select`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SelectResult {
    pub read_ready: Vec<u32>,
    pub write_ready: Vec<u32>,
    pub except_ready: Vec<u32>,
    /// Bitmask of ready indices in the input `read_fds` slice (up to 64 entries).
    pub read_mask: u64,
    /// Bitmask of ready indices in the input `write_fds` slice (up to 64 entries).
    pub write_mask: u64,
    /// Bitmask of ready indices in the input `except_fds` slice (up to 64 entries).
    pub except_mask: u64,
}

impl SelectResult {
    pub fn total_ready(&self) -> usize {
        self.read_ready.len() + self.write_ready.len() + self.except_ready.len()
    }
}

/// Commands emitted by [`WinsockEngine`] so the host runtime or `vibe-dev` can drive Wisp
/// streams and guest window messages with zero JS logic.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutAction {
    OpenStream {
        socket: u32,
        stream_id: u32,
        stream_type: StreamType,
        host: String,
        port: u16,
        use_http_proxy: bool,
    },
    SendData {
        socket: u32,
        stream_id: u32,
        data: Vec<u8>,
    },
    CloseStream {
        socket: u32,
        stream_id: u32,
        reason: u8,
    },
    VlanListen {
        socket: u32,
        proto: StreamType,
        port: u16,
    },
    VlanUnlisten {
        socket: u32,
        proto: StreamType,
        port: u16,
    },
    PostAsyncMessage {
        hwnd: u32,
        msg: u32,
        socket: u32,
        event: u16,
        error: u16,
    },
}

// -------------------------------------------------------------------------------------------------
// Synthetic DNS IPv4 pool (198.18.0.0/15)

/// Bidirectional synthetic DNS pool mapping hostnames to `198.18.0.0/15` IPv4 addresses.
#[derive(Debug, Clone)]
pub struct SyntheticDnsPool {
    next_offset: u32,
    name_to_ip: HashMap<String, Ipv4Addr>,
    ip_to_name: HashMap<Ipv4Addr, String>,
}

impl Default for SyntheticDnsPool {
    fn default() -> Self {
        Self::new()
    }
}

impl SyntheticDnsPool {
    pub fn new() -> Self {
        Self {
            next_offset: 1,
            name_to_ip: HashMap::new(),
            ip_to_name: HashMap::new(),
        }
    }

    /// Resolves a hostname to an IPv4 address (dotted-quad, `localhost`, or a synthetic
    /// `198.18.x.x` address). Single-label or `.local` names return `Err(WSAHOST_NOT_FOUND)`.
    pub fn resolve(&mut self, host: &str) -> Result<Ipv4Addr, i32> {
        let trimmed = host.trim().trim_end_matches('.');
        if trimmed.is_empty() {
            return Ok(Ipv4Addr::GUEST_IP);
        }
        if let Some(ip) = Ipv4Addr::parse(trimmed) {
            return Ok(ip);
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower == "localhost" {
            return Ok(Ipv4Addr::LOCALHOST);
        }
        if !lower.contains('.') || lower.ends_with(".local") {
            return Err(WSAHOST_NOT_FOUND);
        }
        if let Some(&existing) = self.name_to_ip.get(&lower) {
            return Ok(existing);
        }
        let offset = self.next_offset;
        self.next_offset = if self.next_offset >= 0x1_FFFE {
            1
        } else {
            self.next_offset + 1
        };
        let ip = Ipv4Addr::from_bits(Ipv4Addr::SYNTHETIC_BASE.to_bits() + offset);
        if let Some(old_name) = self.ip_to_name.insert(ip, lower.clone()) {
            self.name_to_ip.remove(&old_name);
        }
        self.name_to_ip.insert(lower, ip);
        Ok(ip)
    }

    /// Reverse-looks up a synthetic IPv4 address to the original hostname.
    pub fn reverse_lookup(&self, ip: Ipv4Addr) -> Option<&str> {
        self.ip_to_name.get(&ip).map(String::as_str)
    }
}

// -------------------------------------------------------------------------------------------------
// Socket table & state machine

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SocketState {
    Unconnected,
    Bound,
    Listening,
    Connecting,
    Connected,
    Closed,
}

#[derive(Debug, Clone)]
struct PendingIncoming {
    stream_id: u32,
    remote: SocketAddrV4,
    local: SocketAddrV4,
    rx_buf: VecDeque<u8>,
}

#[derive(Debug, Clone)]
struct SocketOptions {
    reuse_addr: bool,
    keep_alive: bool,
    broadcast: bool,
    tcp_nodelay: bool,
    linger_on: u16,
    linger_secs: u16,
    sndbuf: u32,
    rcvbuf: u32,
    sndtimeo: u32,
    rcvtimeo: u32,
    so_error: i32,
}

impl Default for SocketOptions {
    fn default() -> Self {
        Self {
            reuse_addr: false,
            keep_alive: false,
            broadcast: false,
            tcp_nodelay: false,
            linger_on: 0,
            linger_secs: 0,
            sndbuf: DEFAULT_SOCKET_BUFFER,
            rcvbuf: DEFAULT_SOCKET_BUFFER,
            sndtimeo: 0,
            rcvtimeo: 0,
            so_error: 0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct AsyncSelectReg {
    hwnd: u32,
    msg: u32,
    mask: u16,
}

#[derive(Debug, Clone)]
struct SocketEntry {
    handle: u32,
    sock_type: i32,
    #[allow(dead_code)]
    protocol: i32,
    state: SocketState,
    nonblocking: bool,
    local_addr: Option<SocketAddrV4>,
    peer_addr: Option<SocketAddrV4>,
    stream_id: Option<u32>,
    rx_stream: VecDeque<u8>,
    rx_datagrams: VecDeque<(SocketAddrV4, Vec<u8>)>,
    pending_accept: VecDeque<PendingIncoming>,
    backlog: usize,
    shut_rd: bool,
    shut_wr: bool,
    eof: bool,
    reset_error: Option<i32>,
    opts: SocketOptions,
    async_reg: Option<AsyncSelectReg>,
    /// Tracks UDP streams opened per destination for `sendto`.
    udp_streams: HashMap<SocketAddrV4, u32>,
    /// True if this listening socket issued a holyWisp `VLAN_LISTEN`.
    vlan_listening: bool,
}

/// Guest Winsock HLE state machine.
pub struct WinsockEngine {
    init_count: u32,
    last_error: i32,
    next_handle: u32,
    next_stream_id: u32,
    next_ephemeral_port: u16,
    local_ip: Ipv4Addr,
    dns: SyntheticDnsPool,
    sockets: BTreeMap<u32, SocketEntry>,
    stream_to_socket: HashMap<u32, u32>,
    /// Mapping from engine-allocated stream_id to actual `WispSession` stream_id when bridged.
    wisp_stream_map: HashMap<u32, u32>,
    wisp_reverse_map: HashMap<u32, u32>,
    actions: VecDeque<OutAction>,
}

impl Default for WinsockEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl WinsockEngine {
    pub fn new() -> Self {
        Self {
            init_count: 0,
            last_error: 0,
            next_handle: 0x100,
            next_stream_id: 1,
            next_ephemeral_port: 49152,
            local_ip: Ipv4Addr::GUEST_IP,
            dns: SyntheticDnsPool::new(),
            sockets: BTreeMap::new(),
            stream_to_socket: HashMap::new(),
            wisp_stream_map: HashMap::new(),
            wisp_reverse_map: HashMap::new(),
            actions: VecDeque::new(),
        }
    }

    pub fn last_error(&self) -> i32 {
        self.last_error
    }

    pub fn set_last_error(&mut self, err: i32) {
        self.last_error = err;
    }

    pub fn set_local_ip(&mut self, ip: Ipv4Addr) {
        self.local_ip = ip;
    }

    pub fn dns(&self) -> &SyntheticDnsPool {
        &self.dns
    }

    pub fn dns_mut(&mut self) -> &mut SyntheticDnsPool {
        &mut self.dns
    }

    pub fn socket_count(&self) -> usize {
        self.sockets.len()
    }

    /// Drains queued [`OutAction`] commands for the host runtime or `vibe-dev`.
    pub fn drain_actions(&mut self) -> Vec<OutAction> {
        self.actions.drain(..).collect()
    }

    /// Drives all queued [`OutAction`] commands into a [`WispSession`] (including `VLAN_LISTEN`
    /// and `VLAN_UNLISTEN`), returning any non-Wisp actions (such as HTTP proxy opens or
    /// `PostAsyncMessage`) for the host to handle.
    pub fn flush_to_wisp(&mut self, session: &mut WispSession) -> Vec<OutAction> {
        let mut remaining = Vec::new();
        while let Some(action) = self.actions.pop_front() {
            match action {
                OutAction::OpenStream {
                    socket,
                    stream_id,
                    stream_type,
                    host,
                    port,
                    use_http_proxy,
                } => {
                    if use_http_proxy {
                        remaining.push(OutAction::OpenStream {
                            socket,
                            stream_id,
                            stream_type,
                            host,
                            port,
                            use_http_proxy,
                        });
                    } else if let Ok(wisp_id) = session.open_stream(stream_type, host, port) {
                        self.wisp_stream_map.insert(stream_id, wisp_id);
                        self.wisp_reverse_map.insert(wisp_id, stream_id);
                    } else {
                        self.on_stream_closed(stream_id, CLOSE_REFUSED);
                    }
                }
                OutAction::SendData {
                    stream_id, data, ..
                } => {
                    let target_id = self
                        .wisp_stream_map
                        .get(&stream_id)
                        .copied()
                        .unwrap_or(stream_id);
                    let _ = session.send_data(target_id, &data);
                }
                OutAction::CloseStream {
                    stream_id, reason, ..
                } => {
                    let target_id = self
                        .wisp_stream_map
                        .remove(&stream_id)
                        .unwrap_or(stream_id);
                    self.wisp_reverse_map.remove(&target_id);
                    let _ = session.close_stream(target_id, reason);
                }
                OutAction::VlanListen { proto, port, .. } => {
                    session.vlan_listen(proto, port);
                }
                OutAction::VlanUnlisten { proto, port, .. } => {
                    session.vlan_unlisten(proto, port);
                }
                other @ OutAction::PostAsyncMessage { .. } => {
                    remaining.push(other);
                }
            }
        }
        remaining
    }

    /// Feeds a [`WispMuxEvent`] from [`WispSession::on_wire_packet`] directly into the Winsock
    /// socket table, including server-initiated `VlanEvent::Accept` streams (`>= 0x8000_0001`).
    pub fn apply_wisp_event(&mut self, event: &WispMuxEvent) {
        match event {
            WispMuxEvent::StreamConfirmed { stream_id } => {
                let local_id = self
                    .wisp_reverse_map
                    .get(stream_id)
                    .copied()
                    .unwrap_or(*stream_id);
                self.on_stream_connected(local_id);
            }
            WispMuxEvent::StreamData { stream_id, data } => {
                let local_id = self
                    .wisp_reverse_map
                    .get(stream_id)
                    .copied()
                    .unwrap_or(*stream_id);
                self.on_stream_data(local_id, data);
            }
            WispMuxEvent::StreamClosed { stream_id, reason } => {
                let local_id = self
                    .wisp_reverse_map
                    .remove(stream_id)
                    .unwrap_or(*stream_id);
                self.wisp_stream_map.remove(&local_id);
                self.on_stream_closed(local_id, *reason);
            }
            WispMuxEvent::Vlan(VlanEvent::Assign { vip, .. }) => {
                self.local_ip = *vip;
            }
            WispMuxEvent::Vlan(VlanEvent::Accept {
                stream_id,
                proto,
                src_vip,
                src_port,
                dst_vip,
                dst_port,
            }) => {
                self.on_vlan_accept(
                    *stream_id,
                    *proto,
                    SocketAddrV4::new(*src_vip, *src_port),
                    SocketAddrV4::new(*dst_vip, *dst_port),
                );
            }
            WispMuxEvent::HandshakeComplete { .. } | WispMuxEvent::Vlan(_) => {}
        }
    }

    fn require_init(&mut self) -> Result<(), i32> {
        if self.init_count == 0 {
            self.last_error = WSANOTINITIALISED;
            return Err(WSANOTINITIALISED);
        }
        Ok(())
    }

    fn fail(&mut self, err: i32) -> i32 {
        self.last_error = err;
        err
    }

    fn alloc_handle(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        if self.next_handle == 0 || self.next_handle == INVALID_SOCKET {
            self.next_handle = 0x100;
        }
        h
    }

    fn alloc_stream_id(&mut self) -> u32 {
        let id = self.next_stream_id;
        self.next_stream_id = if self.next_stream_id + 1 >= VLAN_SERVER_ID {
            1
        } else {
            self.next_stream_id + 1
        };
        id
    }

    fn alloc_ephemeral_port(&mut self) -> u16 {
        let p = self.next_ephemeral_port;
        self.next_ephemeral_port = if self.next_ephemeral_port == 65535 {
            49152
        } else {
            self.next_ephemeral_port + 1
        };
        p
    }

    pub fn wsa_startup(&mut self, version_requested: u16) -> Result<WsaData, i32> {
        self.init_count = self.init_count.saturating_add(1);
        self.last_error = WSA_OK;
        let version = if (version_requested & 0xFF) >= 2 {
            0x0202
        } else {
            0x0101
        };
        Ok(WsaData {
            version,
            high_version: 0x0202,
            description: "vibeOS Winsock 2.2 HLE",
            system_status: "Running",
            max_sockets: 1024,
            max_udp_dg: MAX_UDP_PAYLOAD as u16,
        })
    }

    pub fn wsa_cleanup(&mut self) -> Result<(), i32> {
        self.require_init()?;
        self.init_count -= 1;
        if self.init_count == 0 {
            let handles: Vec<u32> = self.sockets.keys().copied().collect();
            for h in handles {
                let _ = self.close_socket_inner(h);
            }
        }
        self.last_error = WSA_OK;
        Ok(())
    }

    pub fn socket(&mut self, af: i32, sock_type: i32, protocol: i32) -> Result<u32, i32> {
        self.require_init()?;
        if af != AF_INET {
            return Err(self.fail(WSAEAFNOSUPPORT));
        }
        let resolved_proto = match (sock_type, protocol) {
            (SOCK_STREAM, 0 | IPPROTO_TCP) => IPPROTO_TCP,
            (SOCK_DGRAM, 0 | IPPROTO_UDP) => IPPROTO_UDP,
            (SOCK_STREAM | SOCK_DGRAM, _) => return Err(self.fail(WSAEPROTONOSUPPORT)),
            _ => return Err(self.fail(WSAESOCKTNOSUPPORT)),
        };

        let handle = self.alloc_handle();
        let entry = SocketEntry {
            handle,
            sock_type,
            protocol: resolved_proto,
            state: SocketState::Unconnected,
            nonblocking: false,
            local_addr: None,
            peer_addr: None,
            stream_id: None,
            rx_stream: VecDeque::new(),
            rx_datagrams: VecDeque::new(),
            pending_accept: VecDeque::new(),
            backlog: 0,
            shut_rd: false,
            shut_wr: false,
            eof: false,
            reset_error: None,
            opts: SocketOptions::default(),
            async_reg: None,
            udp_streams: HashMap::new(),
            vlan_listening: false,
        };
        self.sockets.insert(handle, entry);
        self.last_error = WSA_OK;
        Ok(handle)
    }

    pub fn bind(&mut self, sock: u32, addr: SocketAddrV4) -> Result<(), i32> {
        self.require_init()?;
        let Some(existing) = self.sockets.get(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        let reuse = existing.opts.reuse_addr;
        let sock_type = existing.sock_type;

        let port = if addr.port == 0 {
            self.alloc_ephemeral_port()
        } else {
            addr.port
        };
        let ip = if addr.ip.is_unspecified() {
            Ipv4Addr::UNSPECIFIED
        } else {
            addr.ip
        };

        if !reuse {
            let conflict = self.sockets.values().any(|s| {
                s.handle != sock
                    && s.sock_type == sock_type
                    && !s.opts.reuse_addr
                    && s.local_addr.is_some_and(|la| {
                        la.port == port
                            && (la.ip.is_unspecified() || ip.is_unspecified() || la.ip == ip)
                    })
            });
            if conflict {
                return Err(self.fail(WSAEADDRINUSE));
            }
        }

        let entry = self.sockets.get_mut(&sock).unwrap();
        entry.local_addr = Some(SocketAddrV4::new(ip, port));
        if entry.state == SocketState::Unconnected {
            entry.state = SocketState::Bound;
        }
        // UDP sockets bound to an explicit port can receive holyWisp VLAN UDP traffic.
        if entry.sock_type == SOCK_DGRAM && !entry.vlan_listening {
            entry.vlan_listening = true;
            self.actions.push_back(OutAction::VlanListen {
                socket: sock,
                proto: StreamType::Udp,
                port,
            });
        }
        self.last_error = WSA_OK;
        Ok(())
    }

    pub fn listen(&mut self, sock: u32, backlog: i32) -> Result<(), i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if entry.sock_type != SOCK_STREAM {
            return Err(self.fail(WSAEOPNOTSUPP));
        }
        let Some(local) = entry.local_addr else {
            return Err(self.fail(WSAEINVAL));
        };
        entry.state = SocketState::Listening;
        entry.backlog = backlog.clamp(1, 128) as usize;
        if !entry.vlan_listening {
            entry.vlan_listening = true;
            self.actions.push_back(OutAction::VlanListen {
                socket: sock,
                proto: StreamType::Tcp,
                port: local.port,
            });
        }
        self.last_error = WSA_OK;
        Ok(())
    }

    pub fn accept(&mut self, sock: u32) -> Result<(u32, SocketAddrV4), i32> {
        self.require_init()?;
        let Some(listener) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if listener.state != SocketState::Listening {
            return Err(self.fail(WSAEINVAL));
        }
        let Some(pending) = listener.pending_accept.pop_front() else {
            return Err(self.fail(WSAEWOULDBLOCK));
        };

        let client_handle = self.alloc_handle();
        let remote = pending.remote;
        let stream_id = pending.stream_id;
        let client_entry = SocketEntry {
            handle: client_handle,
            sock_type: SOCK_STREAM,
            protocol: IPPROTO_TCP,
            state: SocketState::Connected,
            nonblocking: false,
            local_addr: Some(pending.local),
            peer_addr: Some(remote),
            stream_id: Some(stream_id),
            rx_stream: pending.rx_buf,
            rx_datagrams: VecDeque::new(),
            pending_accept: VecDeque::new(),
            backlog: 0,
            shut_rd: false,
            shut_wr: false,
            eof: false,
            reset_error: None,
            opts: SocketOptions::default(),
            async_reg: None,
            udp_streams: HashMap::new(),
            vlan_listening: false,
        };
        self.sockets.insert(client_handle, client_entry);
        self.stream_to_socket.insert(stream_id, client_handle);
        self.last_error = WSA_OK;
        Ok((client_handle, remote))
    }

    pub fn connect(&mut self, sock: u32, addr: SocketAddrV4) -> Result<(), i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if entry.state == SocketState::Connected && entry.sock_type == SOCK_STREAM {
            return Err(self.fail(WSAEISCONN));
        }
        if entry.state == SocketState::Connecting {
            return Err(self.fail(WSAEALREADY));
        }
        let sock_type = entry.sock_type;
        let nonblocking = entry.nonblocking;
        let local = entry
            .local_addr
            .unwrap_or_else(|| SocketAddrV4::new(self.local_ip, self.alloc_ephemeral_port()));

        if sock_type == SOCK_DGRAM {
            let e = self.sockets.get_mut(&sock).unwrap();
            e.local_addr = Some(local);
            e.peer_addr = Some(addr);
            e.state = SocketState::Connected;
            self.last_error = WSA_OK;
            return Ok(());
        }

        let host = self
            .dns
            .reverse_lookup(addr.ip)
            .map(ToString::to_string)
            .unwrap_or_else(|| addr.ip.to_string());
        let use_http_proxy =
            addr.port == 80 || (addr.ip == Ipv4Addr::GATEWAY_IP && addr.port == HTTP_PROXY_PORT);
        let stream_id = self.alloc_stream_id();

        let e = self.sockets.get_mut(&sock).unwrap();
        e.local_addr = Some(local);
        e.peer_addr = Some(addr);
        e.stream_id = Some(stream_id);
        e.state = if nonblocking {
            SocketState::Connecting
        } else {
            SocketState::Connected
        };
        self.stream_to_socket.insert(stream_id, sock);
        self.actions.push_back(OutAction::OpenStream {
            socket: sock,
            stream_id,
            stream_type: StreamType::Tcp,
            host,
            port: addr.port,
            use_http_proxy,
        });

        if nonblocking {
            return Err(self.fail(WSAEWOULDBLOCK));
        }
        self.last_error = WSA_OK;
        Ok(())
    }

    pub fn send(&mut self, sock: u32, data: &[u8], _flags: i32) -> Result<usize, i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if entry.shut_wr {
            return Err(self.fail(WSAESHUTDOWN));
        }
        if let Some(err) = entry.reset_error {
            return Err(self.fail(err));
        }
        if entry.sock_type == SOCK_DGRAM {
            let Some(peer) = entry.peer_addr else {
                return Err(self.fail(WSAENOTCONN));
            };
            return self.sendto(sock, data, 0, peer);
        }
        if entry.state != SocketState::Connected {
            return Err(self.fail(WSAENOTCONN));
        }
        let Some(stream_id) = entry.stream_id else {
            return Err(self.fail(WSAENOTCONN));
        };
        if !data.is_empty() {
            self.actions.push_back(OutAction::SendData {
                socket: sock,
                stream_id,
                data: data.to_vec(),
            });
        }
        self.last_error = WSA_OK;
        Ok(data.len())
    }

    pub fn recv(&mut self, sock: u32, max_len: usize, flags: i32) -> Result<Vec<u8>, i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if entry.sock_type == SOCK_DGRAM {
            let (dgram, _) = self.recvfrom(sock, max_len, flags)?;
            return Ok(dgram);
        }
        if entry.state != SocketState::Connected {
            return Err(self.fail(WSAENOTCONN));
        }
        if entry.shut_rd {
            return Ok(Vec::new());
        }
        let peek = (flags & MSG_PEEK) != 0;
        if !entry.rx_stream.is_empty() {
            let take = max_len.min(entry.rx_stream.len());
            let out: Vec<u8> = if peek {
                entry.rx_stream.iter().take(take).copied().collect()
            } else {
                entry.rx_stream.drain(..take).collect()
            };
            self.last_error = WSA_OK;
            return Ok(out);
        }
        if let Some(err) = entry.reset_error {
            return Err(self.fail(err));
        }
        if entry.eof {
            self.last_error = WSA_OK;
            return Ok(Vec::new());
        }
        Err(self.fail(WSAEWOULDBLOCK))
    }

    pub fn sendto(
        &mut self,
        sock: u32,
        data: &[u8],
        _flags: i32,
        dest: SocketAddrV4,
    ) -> Result<usize, i32> {
        self.require_init()?;
        if data.len() > MAX_UDP_PAYLOAD {
            return Err(self.fail(WSAEMSGSIZE));
        }
        let Some(entry) = self.sockets.get(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if entry.shut_wr {
            return Err(self.fail(WSAESHUTDOWN));
        }
        if entry.sock_type == SOCK_STREAM {
            return self.send(sock, data, 0);
        }

        let existing_sid = entry.udp_streams.get(&dest).copied();
        let stream_id = match existing_sid {
            Some(id) => id,
            None => {
                let id = self.alloc_stream_id();
                let host = self
                    .dns
                    .reverse_lookup(dest.ip)
                    .map(ToString::to_string)
                    .unwrap_or_else(|| dest.ip.to_string());
                let e = self.sockets.get_mut(&sock).unwrap();
                if e.local_addr.is_none() {
                    let port = self.next_ephemeral_port;
                    self.next_ephemeral_port = if port == 65535 { 49152 } else { port + 1 };
                    e.local_addr = Some(SocketAddrV4::new(self.local_ip, port));
                }
                e.udp_streams.insert(dest, id);
                self.stream_to_socket.insert(id, sock);
                self.actions.push_back(OutAction::OpenStream {
                    socket: sock,
                    stream_id: id,
                    stream_type: StreamType::Udp,
                    host,
                    port: dest.port,
                    use_http_proxy: false,
                });
                id
            }
        };

        self.actions.push_back(OutAction::SendData {
            socket: sock,
            stream_id,
            data: data.to_vec(),
        });
        self.last_error = WSA_OK;
        Ok(data.len())
    }

    pub fn recvfrom(
        &mut self,
        sock: u32,
        max_len: usize,
        flags: i32,
    ) -> Result<(Vec<u8>, SocketAddrV4), i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if entry.sock_type == SOCK_STREAM {
            let peer = entry.peer_addr.unwrap_or_default();
            let data = self.recv(sock, max_len, flags)?;
            return Ok((data, peer));
        }
        let peek = (flags & MSG_PEEK) != 0;
        let Some((src, dgram)) = (if peek {
            entry.rx_datagrams.front().cloned()
        } else {
            entry.rx_datagrams.pop_front()
        }) else {
            return Err(self.fail(WSAEWOULDBLOCK));
        };
        if dgram.len() > max_len {
            let truncated = dgram[..max_len].to_vec();
            self.last_error = WSAEMSGSIZE;
            return Ok((truncated, src));
        }
        self.last_error = WSA_OK;
        Ok((dgram, src))
    }

    pub fn shutdown(&mut self, sock: u32, how: i32) -> Result<(), i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        match how {
            SD_RECEIVE => entry.shut_rd = true,
            SD_SEND => entry.shut_wr = true,
            SD_BOTH => {
                entry.shut_rd = true;
                entry.shut_wr = true;
            }
            _ => return Err(self.fail(WSAEINVAL)),
        }
        self.last_error = WSA_OK;
        Ok(())
    }

    pub fn closesocket(&mut self, sock: u32) -> Result<(), i32> {
        self.require_init()?;
        self.close_socket_inner(sock)
    }

    fn close_socket_inner(&mut self, sock: u32) -> Result<(), i32> {
        let Some(entry) = self.sockets.remove(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if entry.vlan_listening
            && let Some(local) = entry.local_addr
        {
            let proto = if entry.sock_type == SOCK_DGRAM {
                StreamType::Udp
            } else {
                StreamType::Tcp
            };
            self.actions.push_back(OutAction::VlanUnlisten {
                socket: sock,
                proto,
                port: local.port,
            });
        }
        if let Some(sid) = entry.stream_id {
            self.stream_to_socket.remove(&sid);
            self.actions.push_back(OutAction::CloseStream {
                socket: sock,
                stream_id: sid,
                reason: CLOSE_VOLUNTARY,
            });
        }
        for (_, sid) in entry.udp_streams {
            self.stream_to_socket.remove(&sid);
            self.actions.push_back(OutAction::CloseStream {
                socket: sock,
                stream_id: sid,
                reason: CLOSE_VOLUNTARY,
            });
        }
        for pending in entry.pending_accept {
            self.actions.push_back(OutAction::CloseStream {
                socket: sock,
                stream_id: pending.stream_id,
                reason: CLOSE_REFUSED,
            });
        }
        self.last_error = WSA_OK;
        Ok(())
    }

    pub fn ioctlsocket(&mut self, sock: u32, cmd: u32, arg: u32) -> Result<u32, i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        let out = match cmd {
            FIONBIO => {
                entry.nonblocking = arg != 0;
                arg
            }
            FIONREAD => {
                if entry.sock_type == SOCK_DGRAM {
                    entry
                        .rx_datagrams
                        .front()
                        .map(|(_, d)| d.len() as u32)
                        .unwrap_or(0)
                } else {
                    entry.rx_stream.len() as u32
                }
            }
            SIOCATMARK => 1,
            _ => return Err(self.fail(WSAEINVAL)),
        };
        self.last_error = WSA_OK;
        Ok(out)
    }

    pub fn setsockopt(
        &mut self,
        sock: u32,
        level: i32,
        optname: i32,
        val: &[u8],
    ) -> Result<(), i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        let read_u32 = || -> Result<u32, i32> {
            if val.len() < 4 {
                return Err(WSAEFAULT);
            }
            Ok(u32::from_le_bytes([val[0], val[1], val[2], val[3]]))
        };
        match (level, optname) {
            (SOL_SOCKET, SO_REUSEADDR) => entry.opts.reuse_addr = read_u32()? != 0,
            (SOL_SOCKET, SO_KEEPALIVE) => entry.opts.keep_alive = read_u32()? != 0,
            (SOL_SOCKET, SO_BROADCAST) => entry.opts.broadcast = read_u32()? != 0,
            (SOL_SOCKET, SO_SNDBUF) => entry.opts.sndbuf = read_u32()?,
            (SOL_SOCKET, SO_RCVBUF) => entry.opts.rcvbuf = read_u32()?,
            (SOL_SOCKET, SO_SNDTIMEO) => entry.opts.sndtimeo = read_u32()?,
            (SOL_SOCKET, SO_RCVTIMEO) => entry.opts.rcvtimeo = read_u32()?,
            (SOL_SOCKET, SO_LINGER) => {
                if val.len() < 4 {
                    return Err(self.fail(WSAEFAULT));
                }
                entry.opts.linger_on = u16::from_le_bytes([val[0], val[1]]);
                entry.opts.linger_secs = u16::from_le_bytes([val[2], val[3]]);
            }
            (IPPROTO_TCP, TCP_NODELAY) => entry.opts.tcp_nodelay = read_u32()? != 0,
            _ => {}
        }
        self.last_error = WSA_OK;
        Ok(())
    }

    pub fn getsockopt(&mut self, sock: u32, level: i32, optname: i32) -> Result<Vec<u8>, i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        let out = match (level, optname) {
            (SOL_SOCKET, SO_REUSEADDR) => u32::from(entry.opts.reuse_addr).to_le_bytes().to_vec(),
            (SOL_SOCKET, SO_KEEPALIVE) => u32::from(entry.opts.keep_alive).to_le_bytes().to_vec(),
            (SOL_SOCKET, SO_BROADCAST) => u32::from(entry.opts.broadcast).to_le_bytes().to_vec(),
            (SOL_SOCKET, SO_SNDBUF) => entry.opts.sndbuf.to_le_bytes().to_vec(),
            (SOL_SOCKET, SO_RCVBUF) => entry.opts.rcvbuf.to_le_bytes().to_vec(),
            (SOL_SOCKET, SO_SNDTIMEO) => entry.opts.sndtimeo.to_le_bytes().to_vec(),
            (SOL_SOCKET, SO_RCVTIMEO) => entry.opts.rcvtimeo.to_le_bytes().to_vec(),
            (SOL_SOCKET, SO_TYPE) => (entry.sock_type as u32).to_le_bytes().to_vec(),
            (SOL_SOCKET, SO_ACCEPTCONN) => u32::from(entry.state == SocketState::Listening)
                .to_le_bytes()
                .to_vec(),
            (SOL_SOCKET, SO_ERROR) => {
                let err = entry.opts.so_error;
                entry.opts.so_error = 0;
                (err as u32).to_le_bytes().to_vec()
            }
            (SOL_SOCKET, SO_LINGER) => {
                let mut b = Vec::with_capacity(4);
                b.extend_from_slice(&entry.opts.linger_on.to_le_bytes());
                b.extend_from_slice(&entry.opts.linger_secs.to_le_bytes());
                b
            }
            (IPPROTO_TCP, TCP_NODELAY) => u32::from(entry.opts.tcp_nodelay).to_le_bytes().to_vec(),
            _ => return Err(self.fail(WSAEINVAL)),
        };
        self.last_error = WSA_OK;
        Ok(out)
    }

    pub fn getsockname(&mut self, sock: u32) -> Result<SocketAddrV4, i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        let Some(addr) = entry.local_addr else {
            return Err(self.fail(WSAEINVAL));
        };
        self.last_error = WSA_OK;
        Ok(addr)
    }

    pub fn getpeername(&mut self, sock: u32) -> Result<SocketAddrV4, i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        let Some(addr) = entry.peer_addr else {
            return Err(self.fail(WSAENOTCONN));
        };
        self.last_error = WSA_OK;
        Ok(addr)
    }

    pub fn select(
        &mut self,
        read_fds: &[u32],
        write_fds: &[u32],
        except_fds: &[u32],
    ) -> Result<SelectResult, i32> {
        self.require_init()?;
        let mut res = SelectResult::default();

        for (idx, &fd) in read_fds.iter().enumerate() {
            let Some(s) = self.sockets.get(&fd) else {
                return Err(self.fail(WSAENOTSOCK));
            };
            let readable = match s.state {
                SocketState::Listening => !s.pending_accept.is_empty(),
                SocketState::Connected => {
                    !s.rx_stream.is_empty()
                        || !s.rx_datagrams.is_empty()
                        || s.eof
                        || s.reset_error.is_some()
                }
                SocketState::Bound if s.sock_type == SOCK_DGRAM => !s.rx_datagrams.is_empty(),
                _ => false,
            };
            if readable {
                res.read_ready.push(fd);
                if idx < 64 {
                    res.read_mask |= 1u64 << idx;
                }
            }
        }

        for (idx, &fd) in write_fds.iter().enumerate() {
            let Some(s) = self.sockets.get(&fd) else {
                return Err(self.fail(WSAENOTSOCK));
            };
            let writable = match s.state {
                SocketState::Connected => !s.shut_wr && s.reset_error.is_none(),
                SocketState::Bound | SocketState::Unconnected if s.sock_type == SOCK_DGRAM => {
                    !s.shut_wr
                }
                _ => false,
            };
            if writable {
                res.write_ready.push(fd);
                if idx < 64 {
                    res.write_mask |= 1u64 << idx;
                }
            }
        }

        for (idx, &fd) in except_fds.iter().enumerate() {
            let Some(s) = self.sockets.get(&fd) else {
                return Err(self.fail(WSAENOTSOCK));
            };
            if s.reset_error.is_some() || s.opts.so_error != 0 {
                res.except_ready.push(fd);
                if idx < 64 {
                    res.except_mask |= 1u64 << idx;
                }
            }
        }

        self.last_error = WSA_OK;
        Ok(res)
    }

    pub fn wsa_async_select(
        &mut self,
        sock: u32,
        hwnd: u32,
        msg: u32,
        event_mask: u16,
    ) -> Result<(), i32> {
        self.require_init()?;
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return Err(self.fail(WSAENOTSOCK));
        };
        if event_mask == 0 {
            entry.async_reg = None;
        } else {
            entry.nonblocking = true;
            entry.async_reg = Some(AsyncSelectReg {
                hwnd,
                msg,
                mask: event_mask,
            });
            // Immediately notify already-satisfied conditions.
            if (event_mask & FD_ACCEPT) != 0 && !entry.pending_accept.is_empty() {
                self.actions.push_back(OutAction::PostAsyncMessage {
                    hwnd,
                    msg,
                    socket: sock,
                    event: FD_ACCEPT,
                    error: 0,
                });
            }
            if (event_mask & FD_READ) != 0
                && (!entry.rx_stream.is_empty() || !entry.rx_datagrams.is_empty())
            {
                self.actions.push_back(OutAction::PostAsyncMessage {
                    hwnd,
                    msg,
                    socket: sock,
                    event: FD_READ,
                    error: 0,
                });
            }
            if (event_mask & FD_WRITE) != 0 && entry.state == SocketState::Connected {
                self.actions.push_back(OutAction::PostAsyncMessage {
                    hwnd,
                    msg,
                    socket: sock,
                    event: FD_WRITE,
                    error: 0,
                });
            }
        }
        self.last_error = WSA_OK;
        Ok(())
    }

    pub fn gethostbyname(&mut self, name: &str) -> Result<HostEnt, i32> {
        self.require_init()?;
        let ip = match self.dns.resolve(name) {
            Ok(ip) => ip,
            Err(err) => return Err(self.fail(err)),
        };
        self.last_error = WSA_OK;
        Ok(HostEnt {
            name: if name.trim().is_empty() {
                "vibeos".to_string()
            } else {
                name.trim().to_string()
            },
            aliases: Vec::new(),
            addr_type: AF_INET,
            addrs: vec![ip],
        })
    }

    pub fn getaddrinfo(
        &mut self,
        node: Option<&str>,
        service: Option<&str>,
        sock_type_hint: i32,
        protocol_hint: i32,
    ) -> Result<Vec<AddrInfo>, i32> {
        self.require_init()?;
        let ip = match node {
            Some(n) if !n.is_empty() => match self.dns.resolve(n) {
                Ok(ip) => ip,
                Err(err) => return Err(self.fail(err)),
            },
            _ => Ipv4Addr::LOCALHOST,
        };
        let port = match service {
            Some(s) if !s.is_empty() => parse_service_port(s).ok_or_else(|| self.fail(WSANO_DATA))?,
            _ => 0,
        };
        let sock_type = if sock_type_hint == 0 {
            SOCK_STREAM
        } else {
            sock_type_hint
        };
        let protocol = if protocol_hint != 0 {
            protocol_hint
        } else if sock_type == SOCK_DGRAM {
            IPPROTO_UDP
        } else {
            IPPROTO_TCP
        };
        self.last_error = WSA_OK;
        Ok(vec![AddrInfo {
            flags: 0,
            family: AF_INET,
            sock_type,
            protocol,
            addr: SocketAddrV4::new(ip, port),
            canon_name: node.map(ToString::to_string),
        }])
    }

    // ---------------------------------------------------------------------------------------------
    // Host-side callbacks feeding Wisp events into the socket table

    pub fn on_stream_connected(&mut self, stream_id: u32) {
        let Some(&sock) = self.stream_to_socket.get(&stream_id) else {
            return;
        };
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return;
        };
        if entry.state == SocketState::Connecting {
            entry.state = SocketState::Connected;
            if let Some(reg) = entry.async_reg {
                if (reg.mask & FD_CONNECT) != 0 {
                    self.actions.push_back(OutAction::PostAsyncMessage {
                        hwnd: reg.hwnd,
                        msg: reg.msg,
                        socket: sock,
                        event: FD_CONNECT,
                        error: 0,
                    });
                }
                if (reg.mask & FD_WRITE) != 0 {
                    self.actions.push_back(OutAction::PostAsyncMessage {
                        hwnd: reg.hwnd,
                        msg: reg.msg,
                        socket: sock,
                        event: FD_WRITE,
                        error: 0,
                    });
                }
            }
        }
    }

    pub fn on_stream_data(&mut self, stream_id: u32, data: &[u8]) {
        if let Some(&sock) = self.stream_to_socket.get(&stream_id)
            && let Some(entry) = self.sockets.get_mut(&sock)
        {
            if entry.sock_type == SOCK_DGRAM {
                let src = entry
                    .udp_streams
                    .iter()
                    .find(|(_, id)| **id == stream_id)
                    .map(|(addr, _)| *addr)
                    .or(entry.peer_addr)
                    .unwrap_or_default();
                entry.rx_datagrams.push_back((src, data.to_vec()));
            } else {
                entry.rx_stream.extend(data);
            }
            if let Some(reg) = entry.async_reg
                && (reg.mask & FD_READ) != 0
            {
                self.actions.push_back(OutAction::PostAsyncMessage {
                    hwnd: reg.hwnd,
                    msg: reg.msg,
                    socket: sock,
                    event: FD_READ,
                    error: 0,
                });
            }
            return;
        }

        // Data arriving on a server-opened VLAN stream still waiting in a listener's accept queue.
        for listener in self.sockets.values_mut() {
            if let Some(pending) = listener
                .pending_accept
                .iter_mut()
                .find(|p| p.stream_id == stream_id)
            {
                pending.rx_buf.extend(data);
                return;
            }
        }
    }

    pub fn on_stream_datagram(&mut self, stream_id: u32, src: SocketAddrV4, data: &[u8]) {
        let Some(&sock) = self.stream_to_socket.get(&stream_id) else {
            return;
        };
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return;
        };
        entry.rx_datagrams.push_back((src, data.to_vec()));
        if let Some(reg) = entry.async_reg
            && (reg.mask & FD_READ) != 0
        {
            self.actions.push_back(OutAction::PostAsyncMessage {
                hwnd: reg.hwnd,
                msg: reg.msg,
                socket: sock,
                event: FD_READ,
                error: 0,
            });
        }
    }

    pub fn on_stream_closed(&mut self, stream_id: u32, reason: u8) {
        let Some(sock) = self.stream_to_socket.remove(&stream_id) else {
            return;
        };
        let Some(entry) = self.sockets.get_mut(&sock) else {
            return;
        };
        let wsa_err = wisp_close_to_wsa(reason);
        let was_connecting = entry.state == SocketState::Connecting;
        if wsa_err == 0 {
            entry.eof = true;
        } else {
            entry.reset_error = Some(wsa_err);
            entry.opts.so_error = wsa_err;
            if was_connecting {
                entry.state = SocketState::Closed;
            }
        }
        if let Some(reg) = entry.async_reg {
            if was_connecting && (reg.mask & FD_CONNECT) != 0 {
                self.actions.push_back(OutAction::PostAsyncMessage {
                    hwnd: reg.hwnd,
                    msg: reg.msg,
                    socket: sock,
                    event: FD_CONNECT,
                    error: wsa_err as u16,
                });
            } else if (reg.mask & FD_CLOSE) != 0 {
                self.actions.push_back(OutAction::PostAsyncMessage {
                    hwnd: reg.hwnd,
                    msg: reg.msg,
                    socket: sock,
                    event: FD_CLOSE,
                    error: wsa_err as u16,
                });
            }
        }
    }

    /// Delivers an inbound holyWisp `VLAN_ACCEPT` (`0x85`) connection (with server stream ID
    /// `>= 0x8000_0001`) to the matching listening TCP socket or bound UDP socket.
    pub fn on_vlan_accept(
        &mut self,
        stream_id: u32,
        proto: StreamType,
        src: SocketAddrV4,
        dst: SocketAddrV4,
    ) {
        if proto == StreamType::Udp {
            let udp_sock = self
                .sockets
                .values()
                .find(|s| {
                    s.sock_type == SOCK_DGRAM
                        && s.local_addr.is_some_and(|la| la.port == dst.port)
                })
                .map(|s| s.handle);
            if let Some(h) = udp_sock {
                self.stream_to_socket.insert(stream_id, h);
                if let Some(e) = self.sockets.get_mut(&h) {
                    e.udp_streams.insert(src, stream_id);
                }
            }
            return;
        }

        let listener_handle = self
            .sockets
            .values()
            .find(|s| {
                s.state == SocketState::Listening
                    && s.local_addr.is_some_and(|la| la.port == dst.port)
            })
            .map(|s| s.handle);

        let Some(h) = listener_handle else {
            self.actions.push_back(OutAction::CloseStream {
                socket: INVALID_SOCKET,
                stream_id,
                reason: CLOSE_REFUSED,
            });
            return;
        };

        let listener = self.sockets.get_mut(&h).unwrap();
        if listener.pending_accept.len() >= listener.backlog {
            self.actions.push_back(OutAction::CloseStream {
                socket: h,
                stream_id,
                reason: CLOSE_REFUSED,
            });
            return;
        }

        listener.pending_accept.push_back(PendingIncoming {
            stream_id,
            remote: src,
            local: dst,
            rx_buf: VecDeque::new(),
        });
        if let Some(reg) = listener.async_reg
            && (reg.mask & FD_ACCEPT) != 0
        {
            self.actions.push_back(OutAction::PostAsyncMessage {
                hwnd: reg.hwnd,
                msg: reg.msg,
                socket: h,
                event: FD_ACCEPT,
                error: 0,
            });
        }
    }
}

fn wisp_close_to_wsa(reason: u8) -> i32 {
    match reason {
        CLOSE_VOLUNTARY => 0,
        CLOSE_REFUSED => WSAECONNREFUSED,
        CLOSE_UNREACHABLE | CLOSE_BLOCKED => WSAEHOSTUNREACH,
        CLOSE_NO_RESPONSE | CLOSE_TRANSFER_TIMEOUT => WSAETIMEDOUT,
        _ => WSAECONNRESET,
    }
}

fn parse_service_port(service: &str) -> Option<u16> {
    if let Ok(p) = service.parse::<u16>() {
        return Some(p);
    }
    match service.to_ascii_lowercase().as_str() {
        "http" => Some(80),
        "https" => Some(443),
        "ftp" => Some(21),
        "ssh" => Some(22),
        "telnet" => Some(23),
        "smtp" => Some(25),
        "domain" | "dns" => Some(53),
        "pop3" => Some(110),
        "imap" => Some(143),
        "irc" => Some(6667),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::wisp::{
        EXT_CREDIT, EXT_UPLOAD_CREDIT, EXT_VLAN, VLAN_FLAG_UDP, VLAN_LISTEN, VLAN_SERVER_STREAM_BASE,
        VLAN_UNLISTEN, VLAN_VERSION, WISP_V2_MAJOR, WISP_V2_MINOR, WispExtension, WispInfo,
        WispPacket, WispV2Config,
    };

    #[test]
    fn winsock_lifecycle_dns_connect_send_recv_select() {
        let mut ws = WinsockEngine::new();
        assert_eq!(ws.socket(AF_INET, SOCK_STREAM, 0), Err(WSANOTINITIALISED));

        let data = ws.wsa_startup(0x0202).unwrap();
        assert_eq!(data.version, 0x0202);

        // Synthetic DNS resolution + reverse lookup
        let host = ws.gethostbyname("example.com").unwrap();
        let ip = host.addrs[0];
        assert!(ip.is_synthetic());
        assert_eq!(ws.dns().reverse_lookup(ip), Some("example.com"));
        assert_eq!(ws.gethostbyname("singlelabel"), Err(WSAHOST_NOT_FOUND));

        // Connect to port 80 -> routed via HTTP proxy flag with resolved hostname
        let s = ws.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        ws.connect(s, SocketAddrV4::new(ip, 80)).unwrap();
        let actions = ws.drain_actions();
        assert_eq!(actions.len(), 1);
        let OutAction::OpenStream {
            stream_id,
            host: target_host,
            port: 80,
            use_http_proxy: true,
            ..
        } = &actions[0]
        else {
            panic!("expected OpenStream");
        };
        assert_eq!(target_host, "example.com");
        let sid = *stream_id;

        // Send + receive + MSG_PEEK + FIONREAD + select
        assert_eq!(ws.send(s, b"GET / HTTP/1.0\r\n\r\n", 0).unwrap(), 18);
        assert_eq!(ws.drain_actions().len(), 1);

        ws.on_stream_data(sid, b"HTTP/1.0 200 OK\r\n\r\nhi");
        assert_eq!(ws.ioctlsocket(s, FIONREAD, 0).unwrap(), 21);

        let sel = ws.select(&[s], &[s], &[s]).unwrap();
        assert_eq!(sel.read_ready, vec![s]);
        assert_eq!(sel.write_ready, vec![s]);
        assert!(sel.except_ready.is_empty());
        assert_eq!(sel.read_mask, 1);
        assert_eq!(sel.write_mask, 1);

        let peeked = ws.recv(s, 4, MSG_PEEK).unwrap();
        assert_eq!(peeked, b"HTTP");
        assert_eq!(ws.ioctlsocket(s, FIONREAD, 0).unwrap(), 21);

        let full = ws.recv(s, 64, 0).unwrap();
        assert_eq!(full, b"HTTP/1.0 200 OK\r\n\r\nhi");

        // Clean EOF on voluntary Wisp close
        ws.on_stream_closed(sid, CLOSE_VOLUNTARY);
        assert_eq!(ws.recv(s, 64, 0).unwrap(), Vec::<u8>::new());

        ws.closesocket(s).unwrap();
        ws.wsa_cleanup().unwrap();
    }

    #[test]
    fn winsock_bind_listen_accept_over_holywisp_vlan() {
        // Bring up a holyWisp v2.1 session with VLAN negotiated
        let mut session = WispSession::new_v2(WispV2Config::default());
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
        session.on_wire_packet(&server_info).unwrap();
        session
            .on_wire_packet(
                &WispPacket::Continue {
                    stream_id: 0,
                    buffer_remaining: 127,
                }
                .encode(),
            )
            .unwrap();
        let _ = session.drain_outbound();

        // Start Winsock, bind + listen on port 25565, flush directly into WispSession
        let mut ws = WinsockEngine::new();
        ws.wsa_startup(0x0202).unwrap();
        let srv = ws.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        ws.bind(srv, SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 25565))
            .unwrap();
        ws.listen(srv, 8).unwrap();
        ws.wsa_async_select(srv, 0x1234, 0x0401, FD_ACCEPT).unwrap();
        ws.flush_to_wisp(&mut session);

        // Verify WispSession emitted HW_VLAN_LISTEN for TCP port 25565
        let out = session.drain_outbound();
        assert_eq!(out.len(), 1);
        let WispPacket::Vlan {
            stream_id: 0,
            op: VLAN_LISTEN,
            body,
        } = WispPacket::decode(&out[0]).unwrap()
        else {
            panic!("expected VLAN_LISTEN");
        };
        assert_eq!(body, vec![StreamType::Tcp as u8, 0xDD, 0x63]);

        // Server delivers inbound HW_VLAN_ACCEPT with server stream ID 0x8000_0001
        let accept_pkt = VlanEvent::Accept {
            stream_id: VLAN_SERVER_STREAM_BASE,
            proto: StreamType::Tcp,
            src_vip: Ipv4Addr::new(10, 66, 0, 42),
            src_port: 51234,
            dst_vip: Ipv4Addr::new(10, 66, 0, 5),
            dst_port: 25565,
        }
        .to_packet()
        .encode();
        for ev in session.on_wire_packet(&accept_pkt).unwrap() {
            ws.apply_wisp_event(&ev);
        }

        // Listener is now readable in select and queued an FD_ACCEPT message
        let sel = ws.select(&[srv], &[], &[]).unwrap();
        assert_eq!(sel.read_ready, vec![srv]);
        let post_actions = ws.drain_actions();
        assert!(matches!(
            post_actions.as_slice(),
            [OutAction::PostAsyncMessage {
                hwnd: 0x1234,
                msg: 0x0401,
                event: FD_ACCEPT,
                error: 0,
                ..
            }]
        ));

        // Guest calls accept() and receives a connected socket backed by stream 0x8000_0001
        let (client, remote) = ws.accept(srv).unwrap();
        assert_eq!(remote, SocketAddrV4::new(Ipv4Addr::new(10, 66, 0, 42), 51234));

        // Inbound DATA on server stream 0x8000_0001 arrives in guest recv()
        let data_pkt = WispPacket::Data {
            stream_id: VLAN_SERVER_STREAM_BASE,
            payload: b"hello from peer".to_vec(),
        }
        .encode();
        for ev in session.on_wire_packet(&data_pkt).unwrap() {
            ws.apply_wisp_event(&ev);
        }
        assert_eq!(ws.recv(client, 64, 0).unwrap(), b"hello from peer");

        // Guest send() transmits DATA back on server stream 0x8000_0001
        ws.send(client, b"welcome", 0).unwrap();
        ws.flush_to_wisp(&mut session);
        let reply_frames = session.drain_outbound();
        assert_eq!(reply_frames.len(), 1);
        assert_eq!(
            WispPacket::decode(&reply_frames[0]).unwrap(),
            WispPacket::Data {
                stream_id: VLAN_SERVER_STREAM_BASE,
                payload: b"welcome".to_vec(),
            }
        );

        // Closing the listener emits HW_VLAN_UNLISTEN
        ws.closesocket(srv).unwrap();
        ws.flush_to_wisp(&mut session);
        let unlisten_frames = session.drain_outbound();
        assert_eq!(unlisten_frames.len(), 1);
        assert!(matches!(
            WispPacket::decode(&unlisten_frames[0]).unwrap(),
            WispPacket::Vlan {
                stream_id: 0,
                op: VLAN_UNLISTEN,
                ..
            }
        ));
    }

    #[test]
    fn winsock_options_and_udp_sendto_recvfrom() {
        let mut ws = WinsockEngine::new();
        ws.wsa_startup(0x0202).unwrap();

        let u = ws.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        ws.setsockopt(u, SOL_SOCKET, SO_BROADCAST, &1u32.to_le_bytes())
            .unwrap();
        assert_eq!(
            ws.getsockopt(u, SOL_SOCKET, SO_BROADCAST).unwrap(),
            1u32.to_le_bytes()
        );
        assert_eq!(
            ws.getsockopt(u, SOL_SOCKET, SO_TYPE).unwrap(),
            (SOCK_DGRAM as u32).to_le_bytes()
        );

        let dst = SocketAddrV4::new(Ipv4Addr::new(1, 1, 1, 1), 53);
        ws.sendto(u, b"\x12\x34dns", 0, dst).unwrap();
        let actions = ws.drain_actions();
        assert_eq!(actions.len(), 2); // OpenStream(UDP) + SendData
        let OutAction::OpenStream {
            stream_id,
            stream_type: StreamType::Udp,
            ..
        } = actions[0]
        else {
            panic!("expected UDP OpenStream");
        };

        ws.on_stream_datagram(stream_id, dst, b"\x12\x34resp");
        let (pkt, from) = ws.recvfrom(u, 512, 0).unwrap();
        assert_eq!(pkt, b"\x12\x34resp");
        assert_eq!(from, dst);
    }
}
