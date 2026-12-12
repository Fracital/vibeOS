//! `ndis.sys` + `tcpip.sys` + `afd.sys` (`\Device\Afd`) + `dnscache` (`dnsapi.dll`).
//!
//! Brings up an instant NDIS miniport (`vibeOS Virtual Ethernet Adapter`, link up
//! 1 Gbps, MAC `52:54:00:12:34:56`, `10.0.2.15/24`, gateway `10.0.2.2`, DNS `10.0.2.3`)
//! with zero DHCP wait so `NlaSvc`, `Dhcp`, and `NetworkList` never stall Windows boot.
//! Includes an IPv4 routing table, ARP cache, `\Device\Afd` TCP/UDP socket state machine,
//! and TTL-aware positive/negative DNS resolver cache with `hosts` file parsing.

use std::collections::{BTreeMap, VecDeque};
use std::fmt;

// ---------------------------------------------------------------------------
// Core IPv4, MAC, and socket address types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Ipv4Addr(pub [u8; 4]);

impl Ipv4Addr {
    pub const UNSPECIFIED: Self = Self([0, 0, 0, 0]);
    pub const LOCALHOST: Self = Self([127, 0, 0, 1]);
    pub const BROADCAST: Self = Self([255, 255, 255, 255]);
    pub const DEFAULT_CLIENT: Self = Self([10, 0, 2, 15]);
    pub const DEFAULT_NETMASK: Self = Self([255, 255, 255, 0]);
    pub const DEFAULT_GATEWAY: Self = Self([10, 0, 2, 2]);
    pub const DEFAULT_DNS: Self = Self([10, 0, 2, 3]);

    pub const fn new(a: u8, b: u8, c: u8, d: u8) -> Self {
        Self([a, b, c, d])
    }

    pub const fn to_u32(self) -> u32 {
        u32::from_be_bytes(self.0)
    }

    pub const fn from_u32(v: u32) -> Self {
        Self(v.to_be_bytes())
    }

    pub const fn from_prefix_len(prefix_len: u8) -> Self {
        if prefix_len == 0 {
            Self::UNSPECIFIED
        } else if prefix_len >= 32 {
            Self::BROADCAST
        } else {
            Self::from_u32(!0u32 << (32 - prefix_len))
        }
    }

    pub const fn prefix_len(self) -> u32 {
        self.to_u32().count_ones()
    }

    pub const fn is_unspecified(self) -> bool {
        self.to_u32() == 0
    }

    pub const fn is_loopback(self) -> bool {
        self.0[0] == 127
    }

    pub const fn matches_network(self, network: Self, netmask: Self) -> bool {
        (self.to_u32() & netmask.to_u32()) == (network.to_u32() & netmask.to_u32())
    }

    pub fn parse(s: &str) -> Option<Self> {
        let mut parts = s.trim().split('.');
        let a: u8 = parts.next()?.parse().ok()?;
        let b: u8 = parts.next()?.parse().ok()?;
        let c: u8 = parts.next()?.parse().ok()?;
        let d: u8 = parts.next()?.parse().ok()?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self([a, b, c, d]))
    }
}

impl fmt::Display for Ipv4Addr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}.{}", self.0[0], self.0[1], self.0[2], self.0[3])
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct MacAddr(pub [u8; 6]);

impl MacAddr {
    pub const DEFAULT_ADAPTER: Self = Self([0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);
    pub const DEFAULT_GATEWAY: Self = Self([0x52, 0x55, 0x0A, 0x00, 0x02, 0x02]);
    pub const DEFAULT_DNS: Self = Self([0x52, 0x55, 0x0A, 0x00, 0x02, 0x03]);
}

impl fmt::Display for MacAddr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
            self.0[0], self.0[1], self.0[2], self.0[3], self.0[4], self.0[5]
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SocketAddrV4 {
    pub ip: Ipv4Addr,
    pub port: u16,
}

impl SocketAddrV4 {
    pub const fn new(ip: Ipv4Addr, port: u16) -> Self {
        Self { ip, port }
    }
}

// ---------------------------------------------------------------------------
// ndis.sys: Instant NDIS Miniport Binding
// ---------------------------------------------------------------------------

pub const OID_GEN_MEDIA_CONNECT_STATUS: u32 = 0x0001_0114;
pub const OID_GEN_LINK_SPEED: u32 = 0x0001_0107;
pub const OID_GEN_MAXIMUM_FRAME_SIZE: u32 = 0x0001_0106;
pub const OID_802_3_CURRENT_ADDRESS: u32 = 0x0101_0102;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NdisMediaState {
    Connected,
    Disconnected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NdisOperStatus {
    Up,
    Down,
}

/// NDIS miniport adapter pre-bound with instant IPv4 configuration (zero DHCP delay).
#[derive(Debug, Clone)]
pub struct NdisMiniportAdapter {
    pub if_index: u32,
    pub name: String,
    pub device_name: String,
    pub mac: MacAddr,
    pub link_speed_bps: u64,
    pub mtu: u32,
    pub media_state: NdisMediaState,
    pub oper_status: NdisOperStatus,
    pub ipv4_addr: Ipv4Addr,
    pub prefix_len: u8,
    pub gateway: Ipv4Addr,
    pub dns_servers: Vec<Ipv4Addr>,
    pub dhcp_ready: bool,
    pub tx_packets: u64,
    pub rx_packets: u64,
    pub tx_bytes: u64,
    pub rx_bytes: u64,
}

impl NdisMiniportAdapter {
    /// Instant-ready `vibeOS Virtual Ethernet Adapter` (1 Gbps, MAC `52:54:00:12:34:56`,
    /// `10.0.2.15/24`, gateway `10.0.2.2`, DNS `10.0.2.3`).
    pub fn default_virtual_ethernet() -> Self {
        Self {
            if_index: 2,
            name: String::from("vibeOS Virtual Ethernet Adapter"),
            device_name: String::from(r"\Device\{VIBEOS-ETH0-0000-0000-000000000001}"),
            mac: MacAddr::DEFAULT_ADAPTER,
            link_speed_bps: 1_000_000_000,
            mtu: 1500,
            media_state: NdisMediaState::Connected,
            oper_status: NdisOperStatus::Up,
            ipv4_addr: Ipv4Addr::DEFAULT_CLIENT,
            prefix_len: 24,
            gateway: Ipv4Addr::DEFAULT_GATEWAY,
            dns_servers: vec![Ipv4Addr::DEFAULT_DNS],
            dhcp_ready: true,
            tx_packets: 0,
            rx_packets: 0,
            tx_bytes: 0,
            rx_bytes: 0,
        }
    }

    pub const fn netmask(&self) -> Ipv4Addr {
        Ipv4Addr::from_prefix_len(self.prefix_len)
    }

    pub const fn is_online(&self) -> bool {
        matches!(self.media_state, NdisMediaState::Connected)
            && matches!(self.oper_status, NdisOperStatus::Up)
            && self.dhcp_ready
    }

    /// Answer standard NDIS OID queries (`NdisOidRequest`).
    pub fn query_oid(&self, oid: u32) -> Option<Vec<u8>> {
        match oid {
            OID_GEN_MEDIA_CONNECT_STATUS => {
                // NdisMediaStateConnected = 0, NdisMediaStateDisconnected = 1.
                let val: u32 = match self.media_state {
                    NdisMediaState::Connected => 0,
                    NdisMediaState::Disconnected => 1,
                };
                Some(val.to_le_bytes().to_vec())
            }
            OID_GEN_LINK_SPEED => {
                // Reported in units of 100 bps.
                let units = (self.link_speed_bps / 100).min(u32::MAX as u64) as u32;
                Some(units.to_le_bytes().to_vec())
            }
            OID_GEN_MAXIMUM_FRAME_SIZE => Some(self.mtu.to_le_bytes().to_vec()),
            OID_802_3_CURRENT_ADDRESS => Some(self.mac.0.to_vec()),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// tcpip.sys: IPv4 Routing Table & ARP Cache
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteEntry {
    pub destination: Ipv4Addr,
    pub netmask: Ipv4Addr,
    pub gateway: Ipv4Addr,
    pub if_index: u32,
    pub metric: u32,
}

#[derive(Debug, Clone)]
pub struct RoutingTable {
    routes: Vec<RouteEntry>,
}

impl RoutingTable {
    /// Create the default boot routing table (loopback + `10.0.2.0/24` on-link + default `10.0.2.2`).
    pub fn new_default() -> Self {
        Self {
            routes: vec![
                RouteEntry {
                    destination: Ipv4Addr::new(127, 0, 0, 0),
                    netmask: Ipv4Addr::new(255, 0, 0, 0),
                    gateway: Ipv4Addr::UNSPECIFIED,
                    if_index: 1,
                    metric: 1,
                },
                RouteEntry {
                    destination: Ipv4Addr::new(10, 0, 2, 0),
                    netmask: Ipv4Addr::DEFAULT_NETMASK,
                    gateway: Ipv4Addr::UNSPECIFIED,
                    if_index: 2,
                    metric: 10,
                },
                RouteEntry {
                    destination: Ipv4Addr::UNSPECIFIED,
                    netmask: Ipv4Addr::UNSPECIFIED,
                    gateway: Ipv4Addr::DEFAULT_GATEWAY,
                    if_index: 2,
                    metric: 25,
                },
            ],
        }
    }

    pub fn add_route(&mut self, entry: RouteEntry) {
        self.routes.push(entry);
    }

    pub fn remove_route(&mut self, destination: Ipv4Addr, netmask: Ipv4Addr) -> bool {
        let before = self.routes.len();
        self.routes
            .retain(|r| !(r.destination == destination && r.netmask == netmask));
        self.routes.len() < before
    }

    pub fn routes(&self) -> &[RouteEntry] {
        &self.routes
    }

    /// Longest-prefix-match lookup (tie-broken by lowest metric).
    pub fn lookup(&self, dest: Ipv4Addr) -> Option<&RouteEntry> {
        self.routes
            .iter()
            .filter(|r| dest.matches_network(r.destination, r.netmask))
            .max_by(|a, b| {
                a.netmask
                    .prefix_len()
                    .cmp(&b.netmask.prefix_len())
                    .then_with(|| b.metric.cmp(&a.metric))
            })
    }

    /// Resolve the next-hop IPv4 address for a destination (returns `dest` if on-link).
    pub fn next_hop(&self, dest: Ipv4Addr) -> Option<(Ipv4Addr, u32)> {
        let route = self.lookup(dest)?;
        let hop = if route.gateway.is_unspecified() {
            dest
        } else {
            route.gateway
        };
        Some((hop, route.if_index))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArpEntry {
    pub ip: Ipv4Addr,
    pub mac: MacAddr,
    pub is_static: bool,
    pub expires_at_secs: u64,
}

#[derive(Debug, Clone)]
pub struct ArpCache {
    entries: BTreeMap<Ipv4Addr, ArpEntry>,
}

impl ArpCache {
    /// Pre-populated ARP cache for gateway (`10.0.2.2`), DNS (`10.0.2.3`), and self (`10.0.2.15`).
    pub fn new_default() -> Self {
        let mut cache = Self {
            entries: BTreeMap::new(),
        };
        cache.insert_static(Ipv4Addr::DEFAULT_CLIENT, MacAddr::DEFAULT_ADAPTER);
        cache.insert_static(Ipv4Addr::DEFAULT_GATEWAY, MacAddr::DEFAULT_GATEWAY);
        cache.insert_static(Ipv4Addr::DEFAULT_DNS, MacAddr::DEFAULT_DNS);
        cache
    }

    pub fn insert_static(&mut self, ip: Ipv4Addr, mac: MacAddr) {
        self.entries.insert(
            ip,
            ArpEntry {
                ip,
                mac,
                is_static: true,
                expires_at_secs: u64::MAX,
            },
        );
    }

    pub fn insert_dynamic(&mut self, ip: Ipv4Addr, mac: MacAddr, ttl_secs: u64, now_secs: u64) {
        self.entries.insert(
            ip,
            ArpEntry {
                ip,
                mac,
                is_static: false,
                expires_at_secs: now_secs.saturating_add(ttl_secs),
            },
        );
    }

    pub fn lookup(&self, ip: Ipv4Addr, now_secs: u64) -> Option<MacAddr> {
        let entry = self.entries.get(&ip)?;
        if entry.is_static || now_secs < entry.expires_at_secs {
            Some(entry.mac)
        } else {
            None
        }
    }

    pub fn purge_expired(&mut self, now_secs: u64) -> usize {
        let before = self.entries.len();
        self.entries
            .retain(|_, e| e.is_static || now_secs < e.expires_at_secs);
        before - self.entries.len()
    }
}

// ---------------------------------------------------------------------------
// afd.sys (\Device\Afd): Socket State Table
// ---------------------------------------------------------------------------

pub const WSAEBADF: u32 = 10009;
pub const WSAEINVAL: u32 = 10022;
pub const WSAEWOULDBLOCK: u32 = 10035;
pub const WSAEOPNOTSUPP: u32 = 10045;
pub const WSAEADDRINUSE: u32 = 10048;
pub const WSAEISCONN: u32 = 10056;
pub const WSAENOTCONN: u32 = 10057;
pub const WSAESHUTDOWN: u32 = 10058;
pub const WSAECONNREFUSED: u32 = 10061;

pub const SD_RECEIVE: u32 = 0;
pub const SD_SEND: u32 = 1;
pub const SD_BOTH: u32 = 2;

pub type SocketHandle = u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SocketProtocol {
    Tcp,
    Udp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SocketState {
    Closed,
    Bound,
    Listen,
    SynSent,
    Established,
    FinWait1,
    CloseWait,
    TimeWait,
}

#[derive(Debug, Clone)]
pub struct AfdSocket {
    pub handle: SocketHandle,
    pub protocol: SocketProtocol,
    pub state: SocketState,
    pub local_addr: Option<SocketAddrV4>,
    pub remote_addr: Option<SocketAddrV4>,
    pub backlog: usize,
    pub peer_handle: Option<SocketHandle>,
    pub pending_accepts: VecDeque<SocketHandle>,
    pub recv_buf: VecDeque<u8>,
    pub send_buf: VecDeque<u8>,
    pub udp_recv_queue: VecDeque<(SocketAddrV4, Vec<u8>)>,
    pub reuse_addr: bool,
    pub non_blocking: bool,
    pub shutdown_rd: bool,
    pub shutdown_wr: bool,
}

/// `\Device\Afd` kernel socket manager supporting TCP and UDP state machines
/// plus instant in-memory loopback delivery.
#[derive(Debug)]
pub struct AfdDevice {
    pub device_path: &'static str,
    next_handle: SocketHandle,
    next_ephemeral_port: u16,
    local_ip: Ipv4Addr,
    sockets: BTreeMap<SocketHandle, AfdSocket>,
}

impl AfdDevice {
    pub fn new(local_ip: Ipv4Addr) -> Self {
        Self {
            device_path: r"\Device\Afd",
            next_handle: 0x100,
            next_ephemeral_port: 49152,
            local_ip,
            sockets: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> SocketHandle {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        h
    }

    fn alloc_ephemeral_port(&mut self, proto: SocketProtocol) -> u16 {
        for _ in 0..16384 {
            let port = self.next_ephemeral_port;
            self.next_ephemeral_port = if self.next_ephemeral_port >= 65534 {
                49152
            } else {
                self.next_ephemeral_port + 1
            };
            let in_use = self.sockets.values().any(|s| {
                s.protocol == proto && s.local_addr.map(|a| a.port) == Some(port)
            });
            if !in_use {
                return port;
            }
        }
        49152
    }

    /// Create a new TCP or UDP socket handle on `\Device\Afd`.
    pub fn socket(&mut self, protocol: SocketProtocol) -> SocketHandle {
        let handle = self.alloc_handle();
        self.sockets.insert(
            handle,
            AfdSocket {
                handle,
                protocol,
                state: SocketState::Closed,
                local_addr: None,
                remote_addr: None,
                backlog: 0,
                peer_handle: None,
                pending_accepts: VecDeque::new(),
                recv_buf: VecDeque::new(),
                send_buf: VecDeque::new(),
                udp_recv_queue: VecDeque::new(),
                reuse_addr: false,
                non_blocking: false,
                shutdown_rd: false,
                shutdown_wr: false,
            },
        );
        handle
    }

    pub fn get(&self, handle: SocketHandle) -> Option<&AfdSocket> {
        self.sockets.get(&handle)
    }

    pub fn set_reuse_addr(&mut self, handle: SocketHandle, enable: bool) -> Result<(), u32> {
        let sock = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
        sock.reuse_addr = enable;
        Ok(())
    }

    /// Bind a socket to `addr` (port 0 allocates an ephemeral port `49152..=65534`).
    pub fn bind(&mut self, handle: SocketHandle, mut addr: SocketAddrV4) -> Result<SocketAddrV4, u32> {
        let (proto, reuse) = {
            let s = self.sockets.get(&handle).ok_or(WSAEBADF)?;
            if s.local_addr.is_some() {
                return Err(WSAEINVAL);
            }
            (s.protocol, s.reuse_addr)
        };

        if addr.port == 0 {
            addr.port = self.alloc_ephemeral_port(proto);
        }

        if !reuse {
            let conflict = self.sockets.values().any(|other| {
                other.handle != handle
                    && other.protocol == proto
                    && other.local_addr.map_or(false, |la| {
                        la.port == addr.port
                            && (la.ip == addr.ip
                                || la.ip.is_unspecified()
                                || addr.ip.is_unspecified())
                    })
            });
            if conflict {
                return Err(WSAEADDRINUSE);
            }
        }

        let sock = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
        sock.local_addr = Some(addr);
        sock.state = SocketState::Bound;
        Ok(addr)
    }

    /// Transition a bound TCP socket into the `Listen` state.
    pub fn listen(&mut self, handle: SocketHandle, backlog: usize) -> Result<(), u32> {
        let sock = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
        if sock.protocol != SocketProtocol::Tcp {
            return Err(WSAEOPNOTSUPP);
        }
        if sock.local_addr.is_none() {
            return Err(WSAEINVAL);
        }
        sock.backlog = backlog.clamp(1, 128);
        sock.state = SocketState::Listen;
        Ok(())
    }

    /// Connect a TCP or UDP socket to `remote`.
    /// For TCP connections targeting a local listening socket, completes an instant
    /// loopback handshake and enqueues the server peer onto the listener's accept queue.
    pub fn connect(&mut self, handle: SocketHandle, remote: SocketAddrV4) -> Result<(), u32> {
        let (proto, cur_state, cur_local) = {
            let s = self.sockets.get(&handle).ok_or(WSAEBADF)?;
            (s.protocol, s.state, s.local_addr)
        };

        if proto == SocketProtocol::Udp {
            let local = match cur_local {
                Some(a) => a,
                None => {
                    let port = self.alloc_ephemeral_port(SocketProtocol::Udp);
                    let ip = if remote.ip.is_loopback() {
                        Ipv4Addr::LOCALHOST
                    } else {
                        self.local_ip
                    };
                    SocketAddrV4::new(ip, port)
                }
            };
            let s = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
            s.local_addr = Some(local);
            s.remote_addr = Some(remote);
            s.state = SocketState::Established;
            return Ok(());
        }

        if cur_state == SocketState::Established {
            return Err(WSAEISCONN);
        }
        if cur_state == SocketState::Listen {
            return Err(WSAEINVAL);
        }

        let local = match cur_local {
            Some(a) => a,
            None => {
                let port = self.alloc_ephemeral_port(SocketProtocol::Tcp);
                let ip = if remote.ip.is_loopback() {
                    Ipv4Addr::LOCALHOST
                } else {
                    self.local_ip
                };
                SocketAddrV4::new(ip, port)
            }
        };

        let is_local_target = remote.ip.is_loopback() || remote.ip == self.local_ip;
        if is_local_target {
            // Find matching local TCP listener.
            let listener_handle = self
                .sockets
                .values()
                .find(|s| {
                    s.protocol == SocketProtocol::Tcp
                        && s.state == SocketState::Listen
                        && s.local_addr.map_or(false, |la| {
                            la.port == remote.port
                                && (la.ip.is_unspecified() || la.ip == remote.ip)
                        })
                })
                .map(|s| s.handle);

            let Some(lh) = listener_handle else {
                return Err(WSAECONNREFUSED);
            };

            let can_accept = self
                .sockets
                .get(&lh)
                .map_or(false, |l| l.pending_accepts.len() < l.backlog);
            if !can_accept {
                return Err(WSAECONNREFUSED);
            }

            let server_peer = self.alloc_handle();
            self.sockets.insert(
                server_peer,
                AfdSocket {
                    handle: server_peer,
                    protocol: SocketProtocol::Tcp,
                    state: SocketState::Established,
                    local_addr: Some(remote),
                    remote_addr: Some(local),
                    backlog: 0,
                    peer_handle: Some(handle),
                    pending_accepts: VecDeque::new(),
                    recv_buf: VecDeque::new(),
                    send_buf: VecDeque::new(),
                    udp_recv_queue: VecDeque::new(),
                    reuse_addr: false,
                    non_blocking: false,
                    shutdown_rd: false,
                    shutdown_wr: false,
                },
            );

            if let Some(listener) = self.sockets.get_mut(&lh) {
                listener.pending_accepts.push_back(server_peer);
            }
            let client = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
            client.local_addr = Some(local);
            client.remote_addr = Some(remote);
            client.peer_handle = Some(server_peer);
            client.state = SocketState::Established;
            Ok(())
        } else {
            // Remote host connection: transition through SynSent -> Established for virtual stack.
            let client = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
            client.local_addr = Some(local);
            client.remote_addr = Some(remote);
            client.state = SocketState::Established;
            Ok(())
        }
    }

    /// Pop the next established peer connection from a listening TCP socket.
    pub fn accept(&mut self, listen_handle: SocketHandle) -> Result<(SocketHandle, SocketAddrV4), u32> {
        let peer_h = {
            let listener = self.sockets.get_mut(&listen_handle).ok_or(WSAEBADF)?;
            if listener.protocol != SocketProtocol::Tcp || listener.state != SocketState::Listen {
                return Err(WSAEINVAL);
            }
            listener.pending_accepts.pop_front().ok_or(WSAEWOULDBLOCK)?
        };
        let remote = self
            .sockets
            .get(&peer_h)
            .and_then(|s| s.remote_addr)
            .unwrap_or(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0));
        Ok((peer_h, remote))
    }

    /// Send stream bytes on an established TCP socket (or connected UDP socket).
    pub fn send(&mut self, handle: SocketHandle, data: &[u8]) -> Result<usize, u32> {
        let (proto, state, peer, remote, shut_wr) = {
            let s = self.sockets.get(&handle).ok_or(WSAEBADF)?;
            (s.protocol, s.state, s.peer_handle, s.remote_addr, s.shutdown_wr)
        };
        if shut_wr {
            return Err(WSAESHUTDOWN);
        }
        if proto == SocketProtocol::Udp {
            let dest = remote.ok_or(WSAENOTCONN)?;
            return self.send_to(handle, data, dest);
        }
        if state != SocketState::Established {
            return Err(WSAENOTCONN);
        }

        if let Some(peer_h) = peer {
            if let Some(peer_sock) = self.sockets.get_mut(&peer_h) {
                if !peer_sock.shutdown_rd {
                    peer_sock.recv_buf.extend(data);
                }
            }
        } else if let Some(s) = self.sockets.get_mut(&handle) {
            // Queue outbound bytes for remote host transport.
            s.send_buf.extend(data);
        }
        Ok(data.len())
    }

    /// Receive up to `max_len` bytes from a TCP socket's receive buffer.
    pub fn recv(&mut self, handle: SocketHandle, max_len: usize) -> Result<Vec<u8>, u32> {
        let sock = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
        if sock.protocol != SocketProtocol::Tcp {
            return Err(WSAEOPNOTSUPP);
        }
        if sock.state != SocketState::Established && sock.state != SocketState::CloseWait {
            return Err(WSAENOTCONN);
        }
        if sock.recv_buf.is_empty() {
            if sock.state == SocketState::CloseWait || sock.shutdown_rd {
                return Ok(Vec::new());
            }
            return Err(WSAEWOULDBLOCK);
        }
        let n = max_len.min(sock.recv_buf.len());
        let out: Vec<u8> = sock.recv_buf.drain(..n).collect();
        Ok(out)
    }

    /// Send a UDP datagram to `dest` (delivers directly if a local UDP socket is bound there).
    pub fn send_to(
        &mut self,
        handle: SocketHandle,
        data: &[u8],
        dest: SocketAddrV4,
    ) -> Result<usize, u32> {
        let (proto, local) = {
            let s = self.sockets.get(&handle).ok_or(WSAEBADF)?;
            if s.shutdown_wr {
                return Err(WSAESHUTDOWN);
            }
            (s.protocol, s.local_addr)
        };
        if proto != SocketProtocol::Udp {
            return Err(WSAEOPNOTSUPP);
        }

        let src = match local {
            Some(a) => a,
            None => {
                let port = self.alloc_ephemeral_port(SocketProtocol::Udp);
                let ip = if dest.ip.is_loopback() {
                    Ipv4Addr::LOCALHOST
                } else {
                    self.local_ip
                };
                let addr = SocketAddrV4::new(ip, port);
                if let Some(s) = self.sockets.get_mut(&handle) {
                    s.local_addr = Some(addr);
                    if s.state == SocketState::Closed {
                        s.state = SocketState::Bound;
                    }
                }
                addr
            }
        };

        // Deliver locally if a bound UDP socket matches `dest`.
        let target_handle = self
            .sockets
            .values()
            .find(|s| {
                s.protocol == SocketProtocol::Udp
                    && s.local_addr.map_or(false, |la| {
                        la.port == dest.port
                            && (la.ip.is_unspecified()
                                || la.ip == dest.ip
                                || (dest.ip.is_loopback() && la.ip.is_loopback()))
                    })
            })
            .map(|s| s.handle);

        if let Some(th) = target_handle {
            if let Some(target) = self.sockets.get_mut(&th) {
                if !target.shutdown_rd {
                    target.udp_recv_queue.push_back((src, data.to_vec()));
                }
            }
        } else if let Some(s) = self.sockets.get_mut(&handle) {
            s.send_buf.extend(data);
        }
        Ok(data.len())
    }

    /// Receive the next UDP datagram and its sender address.
    pub fn recv_from(&mut self, handle: SocketHandle) -> Result<(SocketAddrV4, Vec<u8>), u32> {
        let sock = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
        if sock.protocol != SocketProtocol::Udp {
            return Err(WSAEOPNOTSUPP);
        }
        sock.udp_recv_queue.pop_front().ok_or(WSAEWOULDBLOCK)
    }

    /// Half-close or full-close a socket (`SD_RECEIVE`, `SD_SEND`, `SD_BOTH`).
    pub fn shutdown(&mut self, handle: SocketHandle, how: u32) -> Result<(), u32> {
        let peer = {
            let sock = self.sockets.get_mut(&handle).ok_or(WSAEBADF)?;
            match how {
                SD_RECEIVE => sock.shutdown_rd = true,
                SD_SEND => {
                    sock.shutdown_wr = true;
                    if sock.state == SocketState::Established {
                        sock.state = SocketState::FinWait1;
                    }
                }
                SD_BOTH => {
                    sock.shutdown_rd = true;
                    sock.shutdown_wr = true;
                    if sock.state == SocketState::Established {
                        sock.state = SocketState::FinWait1;
                    }
                }
                _ => return Err(WSAEINVAL),
            }
            sock.peer_handle
        };
        if how == SD_SEND || how == SD_BOTH {
            if let Some(ph) = peer {
                if let Some(ps) = self.sockets.get_mut(&ph) {
                    if ps.state == SocketState::Established {
                        ps.state = SocketState::CloseWait;
                    }
                }
            }
        }
        Ok(())
    }

    /// Close and remove a socket handle from `\Device\Afd`.
    pub fn close(&mut self, handle: SocketHandle) -> Result<(), u32> {
        let removed = self.sockets.remove(&handle).ok_or(WSAEBADF)?;
        if let Some(ph) = removed.peer_handle {
            if let Some(ps) = self.sockets.get_mut(&ph) {
                ps.peer_handle = None;
                if ps.state == SocketState::Established {
                    ps.state = SocketState::CloseWait;
                }
            }
        }
        Ok(())
    }

    pub fn active_socket_count(&self) -> usize {
        self.sockets.len()
    }
}

// ---------------------------------------------------------------------------
// dnscache (dnsapi.dll): TTL-aware Positive/Negative DNS Cache + hosts parser
// ---------------------------------------------------------------------------

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const DNS_ERROR_RCODE_NAME_ERROR: u32 = 9003;
pub const DNS_INFO_NO_RECORDS: u32 = 9501;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum DnsRecordType {
    A = 1,
    Cname = 5,
    Ptr = 12,
    Txt = 16,
    Aaaa = 28,
    Srv = 33,
}

#[derive(Debug, Clone)]
pub struct DnsCacheEntry {
    pub name: String,
    pub record_type: DnsRecordType,
    pub addresses: Vec<Ipv4Addr>,
    pub is_negative: bool,
    pub inserted_at_secs: u64,
    pub ttl_secs: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DnsQueryResult {
    /// Positive resolution (`ERROR_SUCCESS`).
    Hit(Vec<Ipv4Addr>),
    /// Cached negative entry (`DNS_ERROR_RCODE_NAME_ERROR`).
    NegativeHit,
    /// Not in `hosts` or cache (or expired); forward to upstream DNS (`10.0.2.3`).
    Miss,
    /// Invalid hostname.
    InvalidName,
}

/// `dnscache` (`dnsapi.dll`) resolver cache with `hosts` file support and TTL expiry.
#[derive(Debug, Clone)]
pub struct DnsCache {
    hosts_entries: BTreeMap<String, Vec<Ipv4Addr>>,
    dynamic_cache: BTreeMap<(String, DnsRecordType), DnsCacheEntry>,
    pub flush_count: u64,
}

impl Default for DnsCache {
    fn default() -> Self {
        Self::new()
    }
}

impl DnsCache {
    pub fn new() -> Self {
        let mut cache = Self {
            hosts_entries: BTreeMap::new(),
            dynamic_cache: BTreeMap::new(),
            flush_count: 0,
        };
        cache.load_hosts_file("127.0.0.1 localhost\n");
        cache
    }

    fn normalize_name(name: &str) -> String {
        name.trim().trim_end_matches('.').to_ascii_lowercase()
    }

    /// Parse a Windows `C:\Windows\System32\drivers\etc\hosts` file into the static table.
    pub fn load_hosts_file(&mut self, content: &str) -> usize {
        let mut added = 0;
        for raw_line in content.lines() {
            let line = match raw_line.split_once('#') {
                Some((before, _)) => before.trim(),
                None => raw_line.trim(),
            };
            if line.is_empty() {
                continue;
            }
            let mut tokens = line.split_whitespace();
            let Some(ip_str) = tokens.next() else {
                continue;
            };
            let Some(ip) = Ipv4Addr::parse(ip_str) else {
                continue;
            };
            for host in tokens {
                let norm = Self::normalize_name(host);
                if norm.is_empty() {
                    continue;
                }
                let list = self.hosts_entries.entry(norm).or_default();
                if !list.contains(&ip) {
                    list.push(ip);
                    added += 1;
                }
            }
        }
        added
    }

    /// Insert a positive DNS answer with TTL in seconds.
    pub fn insert_positive(
        &mut self,
        name: &str,
        record_type: DnsRecordType,
        addresses: Vec<Ipv4Addr>,
        ttl_secs: u64,
        now_secs: u64,
    ) {
        let norm = Self::normalize_name(name);
        if norm.is_empty() || ttl_secs == 0 {
            return;
        }
        self.dynamic_cache.insert(
            (norm.clone(), record_type),
            DnsCacheEntry {
                name: norm,
                record_type,
                addresses,
                is_negative: false,
                inserted_at_secs: now_secs,
                ttl_secs,
            },
        );
    }

    /// Insert a negative DNS answer (NXDOMAIN) with negative TTL in seconds.
    pub fn insert_negative(
        &mut self,
        name: &str,
        record_type: DnsRecordType,
        ttl_secs: u64,
        now_secs: u64,
    ) {
        let norm = Self::normalize_name(name);
        if norm.is_empty() || ttl_secs == 0 {
            return;
        }
        self.dynamic_cache.insert(
            (norm.clone(), record_type),
            DnsCacheEntry {
                name: norm,
                record_type,
                addresses: Vec::new(),
                is_negative: true,
                inserted_at_secs: now_secs,
                ttl_secs,
            },
        );
    }

    /// `DnsQuery_W`: resolves IPv4 literals, `hosts` file entries, and TTL-checked cache entries.
    pub fn dns_query_w(
        &mut self,
        name: &str,
        record_type: DnsRecordType,
        now_secs: u64,
    ) -> DnsQueryResult {
        let norm = Self::normalize_name(name);
        if norm.is_empty() {
            return DnsQueryResult::InvalidName;
        }

        // Direct IPv4 literal resolves immediately without a cache lookup.
        if record_type == DnsRecordType::A {
            if let Some(ip) = Ipv4Addr::parse(&norm) {
                return DnsQueryResult::Hit(vec![ip]);
            }
            if let Some(ips) = self.hosts_entries.get(&norm) {
                return DnsQueryResult::Hit(ips.clone());
            }
        }

        let key = (norm, record_type);
        if let Some(entry) = self.dynamic_cache.get(&key) {
            let expires_at = entry.inserted_at_secs.saturating_add(entry.ttl_secs);
            if now_secs < expires_at {
                return if entry.is_negative {
                    DnsQueryResult::NegativeHit
                } else {
                    DnsQueryResult::Hit(entry.addresses.clone())
                };
            }
            // Expired: evict and report miss.
            self.dynamic_cache.remove(&key);
        }

        DnsQueryResult::Miss
    }

    /// `DnsFlushResolverCache`: clears all dynamic positive and negative entries
    /// while preserving static `hosts` file entries.
    pub fn dns_flush_resolver_cache(&mut self) -> usize {
        let cleared = self.dynamic_cache.len();
        self.dynamic_cache.clear();
        self.flush_count += 1;
        cleared
    }

    pub fn cached_entry_count(&self) -> usize {
        self.dynamic_cache.len()
    }
}

// ---------------------------------------------------------------------------
// Unified NetStack (ndis.sys + tcpip.sys + afd.sys + dnscache)
// ---------------------------------------------------------------------------

/// Complete instant-ready Windows kernel networking stack.
#[derive(Debug)]
pub struct NetStack {
    pub adapter: NdisMiniportAdapter,
    pub routes: RoutingTable,
    pub arp: ArpCache,
    pub afd: AfdDevice,
    pub dnscache: DnsCache,
}

impl Default for NetStack {
    fn default() -> Self {
        Self::new()
    }
}

impl NetStack {
    /// Construct an immediately online network stack with zero DHCP delay.
    pub fn new() -> Self {
        let adapter = NdisMiniportAdapter::default_virtual_ethernet();
        let afd = AfdDevice::new(adapter.ipv4_addr);
        Self {
            adapter,
            routes: RoutingTable::new_default(),
            arp: ArpCache::new_default(),
            afd,
            dnscache: DnsCache::new(),
        }
    }

    /// Returns true immediately at boot so `NlaSvc`/`Dhcp`/`NetworkList` never block.
    pub fn is_network_ready(&self) -> bool {
        self.adapter.is_online()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ndis_miniport_is_instantly_online_with_zero_dhcp_wait() {
        let stack = NetStack::new();
        assert!(stack.is_network_ready());
        assert_eq!(stack.adapter.name, "vibeOS Virtual Ethernet Adapter");
        assert_eq!(stack.adapter.link_speed_bps, 1_000_000_000);
        assert_eq!(stack.adapter.mac.to_string(), "52:54:00:12:34:56");
        assert_eq!(stack.adapter.ipv4_addr, Ipv4Addr::new(10, 0, 2, 15));
        assert_eq!(stack.adapter.prefix_len, 24);
        assert_eq!(stack.adapter.gateway, Ipv4Addr::new(10, 0, 2, 2));
        assert_eq!(stack.adapter.dns_servers, vec![Ipv4Addr::new(10, 0, 2, 3)]);

        assert_eq!(
            stack.adapter.query_oid(OID_GEN_MEDIA_CONNECT_STATUS),
            Some(0u32.to_le_bytes().to_vec())
        );
        assert_eq!(
            stack.adapter.query_oid(OID_802_3_CURRENT_ADDRESS),
            Some(vec![0x52, 0x54, 0x00, 0x12, 0x34, 0x56])
        );
    }

    #[test]
    fn routing_table_longest_prefix_match_and_arp_cache() {
        let stack = NetStack::new();
        // Loopback -> if_index 1, on-link.
        assert_eq!(
            stack.routes.next_hop(Ipv4Addr::LOCALHOST),
            Some((Ipv4Addr::LOCALHOST, 1))
        );
        // Local subnet -> if_index 2, on-link.
        assert_eq!(
            stack.routes.next_hop(Ipv4Addr::new(10, 0, 2, 3)),
            Some((Ipv4Addr::new(10, 0, 2, 3), 2))
        );
        // External internet -> default gateway 10.0.2.2.
        assert_eq!(
            stack.routes.next_hop(Ipv4Addr::new(1, 1, 1, 1)),
            Some((Ipv4Addr::new(10, 0, 2, 2), 2))
        );

        // ARP pre-populated for gateway and DNS.
        assert_eq!(
            stack.arp.lookup(Ipv4Addr::DEFAULT_GATEWAY, 0),
            Some(MacAddr::DEFAULT_GATEWAY)
        );
        let mut arp = stack.arp.clone();
        let dyn_ip = Ipv4Addr::new(10, 0, 2, 99);
        let dyn_mac = MacAddr([0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF]);
        arp.insert_dynamic(dyn_ip, dyn_mac, 60, 100);
        assert_eq!(arp.lookup(dyn_ip, 159), Some(dyn_mac));
        assert_eq!(arp.lookup(dyn_ip, 160), None);
        assert_eq!(arp.purge_expired(160), 1);
    }

    #[test]
    fn afd_tcp_and_udp_loopback_state_machine() {
        let mut afd = AfdDevice::new(Ipv4Addr::DEFAULT_CLIENT);

        // TCP bind -> listen -> connect -> accept -> send/recv -> shutdown -> close.
        let srv = afd.socket(SocketProtocol::Tcp);
        afd.bind(srv, SocketAddrV4::new(Ipv4Addr::LOCALHOST, 8080))
            .unwrap();
        afd.listen(srv, 16).unwrap();

        let cli = afd.socket(SocketProtocol::Tcp);
        afd.connect(cli, SocketAddrV4::new(Ipv4Addr::LOCALHOST, 8080))
            .unwrap();
        assert_eq!(afd.get(cli).unwrap().state, SocketState::Established);

        let (peer, peer_addr) = afd.accept(srv).unwrap();
        assert_eq!(peer_addr.ip, Ipv4Addr::LOCALHOST);

        assert_eq!(afd.send(cli, b"GET / HTTP/1.0\r\n\r\n").unwrap(), 18);
        assert_eq!(afd.recv(peer, 64).unwrap(), b"GET / HTTP/1.0\r\n\r\n");

        afd.shutdown(cli, SD_SEND).unwrap();
        assert_eq!(afd.get(peer).unwrap().state, SocketState::CloseWait);
        assert_eq!(afd.recv(peer, 64).unwrap(), Vec::<u8>::new());

        afd.close(cli).unwrap();
        afd.close(peer).unwrap();
        afd.close(srv).unwrap();

        // UDP bind -> send_to -> recv_from.
        let u1 = afd.socket(SocketProtocol::Udp);
        afd.bind(u1, SocketAddrV4::new(Ipv4Addr::LOCALHOST, 5353))
            .unwrap();
        let u2 = afd.socket(SocketProtocol::Udp);
        afd.send_to(u2, b"ping", SocketAddrV4::new(Ipv4Addr::LOCALHOST, 5353))
            .unwrap();
        let (from, payload) = afd.recv_from(u1).unwrap();
        assert_eq!(from.ip, Ipv4Addr::LOCALHOST);
        assert_eq!(payload, b"ping");
    }

    #[test]
    fn dnscache_hosts_positive_negative_ttl_and_flush() {
        let mut dns = DnsCache::new();
        dns.load_hosts_file(
            "# comment\n\
             10.0.2.50 intranet.local app.local # trailing comment\n",
        );

        // Built-in localhost + custom hosts entries.
        assert_eq!(
            dns.dns_query_w("localhost", DnsRecordType::A, 1000),
            DnsQueryResult::Hit(vec![Ipv4Addr::LOCALHOST])
        );
        assert_eq!(
            dns.dns_query_w("INTRANET.LOCAL.", DnsRecordType::A, 1000),
            DnsQueryResult::Hit(vec![Ipv4Addr::new(10, 0, 2, 50)])
        );

        // Positive cache with TTL.
        dns.insert_positive(
            "example.com",
            DnsRecordType::A,
            vec![Ipv4Addr::new(93, 184, 216, 34)],
            300,
            1000,
        );
        assert_eq!(
            dns.dns_query_w("example.com", DnsRecordType::A, 1299),
            DnsQueryResult::Hit(vec![Ipv4Addr::new(93, 184, 216, 34)])
        );
        assert_eq!(
            dns.dns_query_w("example.com", DnsRecordType::A, 1300),
            DnsQueryResult::Miss
        );

        // Negative cache with TTL + DnsFlushResolverCache preserves hosts.
        dns.insert_negative("nx.invalid", DnsRecordType::A, 60, 2000);
        assert_eq!(
            dns.dns_query_w("nx.invalid", DnsRecordType::A, 2030),
            DnsQueryResult::NegativeHit
        );
        assert_eq!(dns.dns_flush_resolver_cache(), 1);
        assert_eq!(
            dns.dns_query_w("nx.invalid", DnsRecordType::A, 2031),
            DnsQueryResult::Miss
        );
        assert_eq!(
            dns.dns_query_w("app.local", DnsRecordType::A, 2031),
            DnsQueryResult::Hit(vec![Ipv4Addr::new(10, 0, 2, 50)])
        );
    }
}
