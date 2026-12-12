//! `iphlpapi.dll` IP Helper API and `netapi32.dll` NetAPI32 LAN Manager runtime for vibeOS.
//!
//! Pure-Rust, zero-dependency implementation of adapter enumeration, network parameters,
//! IP routing table, TCP/UDP connection tables, best-route selection, ARP resolution,
//! user/local-group/share/workstation/server queries, and `NetApiBufferFree`.

use std::collections::{BTreeMap, BTreeSet};

use super::ws2_32::{AF_INET, AF_INET6, AF_UNSPEC, SocketState, WsaRuntime};

// Common Win32 / NetAPI status codes
pub const NO_ERROR: u32 = 0;
pub const NERR_SUCCESS: u32 = 0;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_GEN_FAILURE: u32 = 31;
pub const ERROR_BAD_NET_NAME: u32 = 67;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_BUFFER_OVERFLOW: u32 = 111;
pub const ERROR_INVALID_LEVEL: u32 = 124;
pub const ERROR_NO_DATA: u32 = 232;
pub const ERROR_MORE_DATA: u32 = 234;
pub const ERROR_NOT_FOUND: u32 = 1168;
pub const NERR_GROUP_NOT_FOUND: u32 = 2220;
pub const NERR_USER_NOT_FOUND: u32 = 2221;
pub const NERR_NET_NAME_NOT_FOUND: u32 = 2310;

// Interface types (MIB_IF_TYPE_*)
pub const IF_TYPE_OTHER: u32 = 1;
pub const IF_TYPE_ETHERNET_CSMACD: u32 = 6;
pub const IF_TYPE_SOFTWARE_LOOPBACK: u32 = 24;
pub const IF_TYPE_IEEE80211: u32 = 71;

// NetBIOS node types for FIXED_INFO
pub const BROADCAST_NODETYPE: u32 = 1;
pub const PEER_TO_PEER_NODETYPE: u32 = 2;
pub const MIXED_NODETYPE: u32 = 4;
pub const HYBRID_NODETYPE: u32 = 8;

// Route types (MIB_IPROUTE_TYPE_*)
pub const MIB_IPROUTE_TYPE_OTHER: u32 = 1;
pub const MIB_IPROUTE_TYPE_INVALID: u32 = 2;
pub const MIB_IPROUTE_TYPE_DIRECT: u32 = 3;
pub const MIB_IPROUTE_TYPE_INDIRECT: u32 = 4;

// NetAPI32 user privilege levels
pub const USER_PRIV_GUEST: u32 = 0;
pub const USER_PRIV_USER: u32 = 1;
pub const USER_PRIV_ADMIN: u32 = 2;

// NetAPI32 user flags
pub const UF_SCRIPT: u32 = 0x0001;
pub const UF_ACCOUNTDISABLE: u32 = 0x0002;
pub const UF_NORMAL_ACCOUNT: u32 = 0x0200;
pub const UF_DONT_EXPIRE_PASSWD: u32 = 0x0001_0000;

// NetAPI32 filter constants for NetUserEnum
pub const FILTER_TEMP_DUPLICATE_ACCOUNT: u32 = 0x0001;
pub const FILTER_NORMAL_ACCOUNT: u32 = 0x0002;
pub const FILTER_INTERDOMAIN_TRUST_ACCOUNT: u32 = 0x0008;
pub const FILTER_WORKSTATION_TRUST_ACCOUNT: u32 = 0x0010;
pub const FILTER_SERVER_TRUST_ACCOUNT: u32 = 0x0020;

// NetAPI32 share types
pub const STYPE_DISKTREE: u32 = 0;
pub const STYPE_PRINTQ: u32 = 1;
pub const STYPE_DEVICE: u32 = 2;
pub const STYPE_IPC: u32 = 3;
pub const STYPE_SPECIAL: u32 = 0x8000_0000;

// NetAPI32 platform ID and server types
pub const PLATFORM_ID_NT: u32 = 500;
pub const SV_TYPE_WORKSTATION: u32 = 0x0000_0001;
pub const SV_TYPE_SERVER: u32 = 0x0000_0002;
pub const SV_TYPE_NT: u32 = 0x0000_1000;

// ============================================================================
// iphlpapi.dll types and implementation
// ============================================================================

/// Operational status of a network interface (`IF_OPER_STATUS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum IfOperStatus {
    Up = 1,
    Down = 2,
    Testing = 3,
    Unknown = 4,
    Dormant = 5,
    NotPresent = 6,
    LowerLayerDown = 7,
}

/// IPv4 or IPv6 address used in adapter metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IpAddrKind {
    V4([u8; 4]),
    V6([u8; 16]),
}

impl IpAddrKind {
    pub const fn family(&self) -> u16 {
        match self {
            Self::V4(_) => AF_INET,
            Self::V6(_) => AF_INET6,
        }
    }
}

/// Unicast address with prefix length.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IpPrefixAddress {
    pub addr: IpAddrKind,
    pub prefix_len: u8,
}

/// Network adapter descriptor (`IP_ADAPTER_ADDRESSES_LH`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IpAdapterAddresses {
    pub if_index: u32,
    pub adapter_name: String,
    pub friendly_name: String,
    pub description: String,
    pub physical_address: Vec<u8>,
    pub mtu: u32,
    pub if_type: u32,
    pub oper_status: IfOperStatus,
    pub unicast_addresses: Vec<IpPrefixAddress>,
    pub dns_servers: Vec<IpAddrKind>,
    pub gateways: Vec<IpAddrKind>,
    pub dhcp_enabled: bool,
    pub transmit_link_speed: u64,
    pub receive_link_speed: u64,
}

/// Fixed network parameters (`FIXED_INFO` returned by `GetNetworkParams`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FixedInfo {
    pub host_name: String,
    pub domain_name: String,
    pub dns_servers: Vec<[u8; 4]>,
    pub node_type: u32,
    pub scope_id: String,
    pub enable_routing: bool,
    pub enable_proxy: bool,
    pub enable_dns: bool,
}

/// IPv4 forwarding table row (`MIB_IPFORWARDROW`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MibIpForwardRow {
    pub dest: [u8; 4],
    pub mask: [u8; 4],
    pub policy: u32,
    pub next_hop: [u8; 4],
    pub if_index: u32,
    pub route_type: u32,
    pub proto: u32,
    pub age: u32,
    pub metric1: u32,
}

/// TCP connection state (`MIB_TCP_STATE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum MibTcpState {
    Closed = 1,
    Listen = 2,
    SynSent = 3,
    SynRcvd = 4,
    Estab = 5,
    FinWait1 = 6,
    FinWait2 = 7,
    CloseWait = 8,
    Closing = 9,
    LastAck = 10,
    TimeWait = 11,
    DeleteTcb = 12,
}

/// TCP connection table row (`MIB_TCPROW2`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MibTcpRow2 {
    pub state: MibTcpState,
    pub local_addr: [u8; 4],
    pub local_port: u16,
    pub remote_addr: [u8; 4],
    pub remote_port: u16,
    pub owning_pid: u32,
    pub offload_state: u32,
}

/// UDP listener table row (`MIB_UDPROW`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MibUdpRow {
    pub local_addr: [u8; 4],
    pub local_port: u16,
}

/// `iphlpapi.dll` state and query engine.
#[derive(Debug, Clone)]
pub struct IpHlpApi {
    adapters: Vec<IpAdapterAddresses>,
    fixed_info: FixedInfo,
    routes: Vec<MibIpForwardRow>,
    tcp_rows: Vec<MibTcpRow2>,
    udp_rows: Vec<MibUdpRow>,
    arp_table: BTreeMap<[u8; 4], [u8; 6]>,
}

impl Default for IpHlpApi {
    fn default() -> Self {
        Self::new()
    }
}

impl IpHlpApi {
    /// Create a new `IpHlpApi` populated with standard vibeOS loopback and Ethernet0 interfaces.
    pub fn new() -> Self {
        let adapters = vec![
            IpAdapterAddresses {
                if_index: 1,
                adapter_name: "{00000000-0000-0000-0000-000000000001}".to_string(),
                friendly_name: "Loopback Pseudo-Interface 1".to_string(),
                description: "Software Loopback Interface 1".to_string(),
                physical_address: Vec::new(),
                mtu: 65_536,
                if_type: IF_TYPE_SOFTWARE_LOOPBACK,
                oper_status: IfOperStatus::Up,
                unicast_addresses: vec![
                    IpPrefixAddress {
                        addr: IpAddrKind::V4([127, 0, 0, 1]),
                        prefix_len: 8,
                    },
                    IpPrefixAddress {
                        addr: IpAddrKind::V6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]),
                        prefix_len: 128,
                    },
                ],
                dns_servers: Vec::new(),
                gateways: Vec::new(),
                dhcp_enabled: false,
                transmit_link_speed: 1_073_741_824,
                receive_link_speed: 1_073_741_824,
            },
            IpAdapterAddresses {
                if_index: 2,
                adapter_name: "{4D36E972-E325-11CE-BFC1-08002BE10318}".to_string(),
                friendly_name: "Ethernet0".to_string(),
                description: "vibeOS Virtual VirtIO/NE2000 Network Adapter".to_string(),
                physical_address: vec![0x52, 0x54, 0x00, 0x12, 0x34, 0x56],
                mtu: 1500,
                if_type: IF_TYPE_ETHERNET_CSMACD,
                oper_status: IfOperStatus::Up,
                unicast_addresses: vec![
                    IpPrefixAddress {
                        addr: IpAddrKind::V4([10, 0, 2, 15]),
                        prefix_len: 24,
                    },
                    IpPrefixAddress {
                        addr: IpAddrKind::V6([
                            0xFE, 0x80, 0, 0, 0, 0, 0, 0, 0x50, 0x54, 0x00, 0xFF, 0xFE, 0x12,
                            0x34, 0x56,
                        ]),
                        prefix_len: 64,
                    },
                ],
                dns_servers: vec![
                    IpAddrKind::V4([10, 0, 2, 3]),
                    IpAddrKind::V4([1, 1, 1, 1]),
                ],
                gateways: vec![IpAddrKind::V4([10, 0, 2, 2])],
                dhcp_enabled: true,
                transmit_link_speed: 1_000_000_000,
                receive_link_speed: 1_000_000_000,
            },
        ];

        let fixed_info = FixedInfo {
            host_name: "VIBEOS-PC".to_string(),
            domain_name: "vibeos.local".to_string(),
            dns_servers: vec![[10, 0, 2, 3], [1, 1, 1, 1]],
            node_type: HYBRID_NODETYPE,
            scope_id: String::new(),
            enable_routing: false,
            enable_proxy: false,
            enable_dns: true,
        };

        let routes = vec![
            MibIpForwardRow {
                dest: [0, 0, 0, 0],
                mask: [0, 0, 0, 0],
                policy: 0,
                next_hop: [10, 0, 2, 2],
                if_index: 2,
                route_type: MIB_IPROUTE_TYPE_INDIRECT,
                proto: 3,
                age: 0,
                metric1: 25,
            },
            MibIpForwardRow {
                dest: [10, 0, 2, 0],
                mask: [255, 255, 255, 0],
                policy: 0,
                next_hop: [10, 0, 2, 15],
                if_index: 2,
                route_type: MIB_IPROUTE_TYPE_DIRECT,
                proto: 2,
                age: 0,
                metric1: 10,
            },
            MibIpForwardRow {
                dest: [127, 0, 0, 0],
                mask: [255, 0, 0, 0],
                policy: 0,
                next_hop: [127, 0, 0, 1],
                if_index: 1,
                route_type: MIB_IPROUTE_TYPE_DIRECT,
                proto: 2,
                age: 0,
                metric1: 1,
            },
        ];

        let mut arp_table = BTreeMap::new();
        arp_table.insert([10, 0, 2, 2], [0x52, 0x55, 0x0A, 0x00, 0x02, 0x02]);
        arp_table.insert([10, 0, 2, 3], [0x52, 0x55, 0x0A, 0x00, 0x02, 0x03]);
        arp_table.insert([10, 0, 2, 15], [0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);

        Self {
            adapters,
            fixed_info,
            routes,
            tcp_rows: Vec::new(),
            udp_rows: Vec::new(),
            arp_table,
        }
    }

    /// Add or replace an ARP cache entry.
    pub fn insert_arp_entry(&mut self, ip: [u8; 4], mac: [u8; 6]) {
        self.arp_table.insert(ip, mac);
    }

    /// Add an IPv4 route to the forwarding table.
    pub fn add_route(&mut self, row: MibIpForwardRow) {
        self.routes.push(row);
    }

    /// Add a TCP row directly to the table.
    pub fn add_tcp_row(&mut self, row: MibTcpRow2) {
        self.tcp_rows.push(row);
    }

    /// Add a UDP row directly to the table.
    pub fn add_udp_row(&mut self, row: MibUdpRow) {
        self.udp_rows.push(row);
    }

    /// Populate TCP and UDP tables from an active [`WsaRuntime`].
    pub fn sync_from_wsa(&mut self, wsa: &WsaRuntime) {
        self.tcp_rows.clear();
        for snap in wsa.tcp_snapshots() {
            let Some(local_addr) = snap.local.as_v4_ip() else {
                continue;
            };
            let (remote_addr, remote_port) = match snap.remote.and_then(|r| {
                r.as_v4_ip().map(|ip| (ip, r.port()))
            }) {
                Some(pair) => pair,
                None => ([0, 0, 0, 0], 0),
            };
            let state = match snap.state {
                SocketState::Listening => MibTcpState::Listen,
                SocketState::Connected => MibTcpState::Estab,
                SocketState::Bound => MibTcpState::Closed,
                SocketState::Closed | SocketState::Unbound => MibTcpState::Closed,
            };
            self.tcp_rows.push(MibTcpRow2 {
                state,
                local_addr,
                local_port: snap.local.port(),
                remote_addr,
                remote_port,
                owning_pid: snap.owning_pid,
                offload_state: 0,
            });
        }

        self.udp_rows.clear();
        for snap in wsa.udp_snapshots() {
            let Some(local_addr) = snap.local.as_v4_ip() else {
                continue;
            };
            self.udp_rows.push(MibUdpRow {
                local_addr,
                local_port: snap.local.port(),
            });
        }
    }

    /// `GetAdaptersAddresses(family, flags)`.
    pub fn get_adapters_addresses(
        &self,
        family: u16,
        _flags: u32,
    ) -> Result<Vec<IpAdapterAddresses>, u32> {
        if family != AF_UNSPEC && family != AF_INET && family != AF_INET6 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let mut out = Vec::new();
        for adapter in &self.adapters {
            let mut cloned = adapter.clone();
            if family != AF_UNSPEC {
                cloned.unicast_addresses.retain(|u| u.addr.family() == family);
                cloned.dns_servers.retain(|d| d.family() == family);
                cloned.gateways.retain(|g| g.family() == family);
            }
            if !cloned.unicast_addresses.is_empty() || family == AF_UNSPEC {
                out.push(cloned);
            }
        }
        if out.is_empty() {
            return Err(ERROR_NO_DATA);
        }
        Ok(out)
    }

    /// `GetNetworkParams`.
    pub fn get_network_params(&self) -> FixedInfo {
        self.fixed_info.clone()
    }

    /// `GetIpForwardTable(order)`.
    pub fn get_ip_forward_table(&self, order: bool) -> Vec<MibIpForwardRow> {
        let mut out = self.routes.clone();
        if order {
            out.sort_by_key(|r| (r.dest, r.proto, r.policy, r.next_hop));
        }
        out
    }

    /// `GetTcpTable2(order)`.
    pub fn get_tcp_table2(&self, order: bool) -> Vec<MibTcpRow2> {
        let mut out = self.tcp_rows.clone();
        if order {
            out.sort_by_key(|r| (r.local_addr, r.local_port, r.remote_addr, r.remote_port));
        }
        out
    }

    /// `GetUdpTable(order)`.
    pub fn get_udp_table(&self, order: bool) -> Vec<MibUdpRow> {
        let mut out = self.udp_rows.clone();
        if order {
            out.sort_by_key(|r| (r.local_addr, r.local_port));
        }
        out
    }

    /// `GetBestRoute(dest_ip, src_ip)`. Performs longest-prefix match with lowest metric tie-breaker.
    pub fn get_best_route(
        &self,
        dest_ip: [u8; 4],
        src_ip: Option<[u8; 4]>,
    ) -> Result<MibIpForwardRow, u32> {
        let dest_u32 = u32::from_be_bytes(dest_ip);
        let src_if = src_ip.and_then(|sip| {
            self.adapters.iter().find_map(|a| {
                a.unicast_addresses
                    .iter()
                    .any(|u| u.addr == IpAddrKind::V4(sip))
                    .then_some(a.if_index)
            })
        });

        let mut best: Option<(u32, u32, MibIpForwardRow)> = None;
        for &route in &self.routes {
            if let Some(req_if) = src_if
                && route.if_index != req_if
            {
                continue;
            }
            let r_dest = u32::from_be_bytes(route.dest);
            let r_mask = u32::from_be_bytes(route.mask);
            if (dest_u32 & r_mask) == (r_dest & r_mask) {
                let prefix_len = r_mask.count_ones();
                let better = match best {
                    None => true,
                    Some((best_prefix, best_metric, _)) => {
                        prefix_len > best_prefix
                            || (prefix_len == best_prefix && route.metric1 < best_metric)
                    }
                };
                if better {
                    best = Some((prefix_len, route.metric1, route));
                }
            }
        }
        best.map(|(_, _, r)| r).ok_or(ERROR_NOT_FOUND)
    }

    /// `SendARP(dest_ip, src_ip)`. Resolves an IPv4 address to its 6-byte Ethernet MAC address.
    pub fn send_arp(&self, dest_ip: [u8; 4], _src_ip: Option<[u8; 4]>) -> Result<[u8; 6], u32> {
        if let Some(&mac) = self.arp_table.get(&dest_ip) {
            return Ok(mac);
        }
        // Check local adapter addresses directly.
        for adapter in &self.adapters {
            if adapter.physical_address.len() == 6
                && adapter
                    .unicast_addresses
                    .iter()
                    .any(|u| u.addr == IpAddrKind::V4(dest_ip))
            {
                let mut mac = [0u8; 6];
                mac.copy_from_slice(&adapter.physical_address);
                return Ok(mac);
            }
        }
        Err(ERROR_BAD_NET_NAME)
    }
}

// ============================================================================
// netapi32.dll types and implementation
// ============================================================================

/// Opaque buffer ID returned by `Net*` APIs and released via `NetApiBufferFree`.
pub type NetApiBufferId = u64;

/// Internal user account record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserRecord {
    pub name: String,
    pub full_name: String,
    pub comment: String,
    pub priv_level: u32,
    pub home_dir: String,
    pub flags: u32,
    pub script_path: String,
    pub user_id: u32,
    pub primary_group_id: u32,
}

/// Level-specific `USER_INFO_*` view returned by `NetUserEnum` / `NetUserGetInfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UserInfoLevel {
    Level0 {
        name: String,
    },
    Level1 {
        name: String,
        priv_level: u32,
        home_dir: String,
        comment: String,
        flags: u32,
        script_path: String,
    },
    Level10 {
        name: String,
        comment: String,
        usr_comment: String,
        full_name: String,
    },
    Level20 {
        name: String,
        full_name: String,
        comment: String,
        flags: u32,
        user_id: u32,
    },
}

/// Internal local group record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalGroupRecord {
    pub name: String,
    pub comment: String,
    pub members: Vec<String>,
}

/// Level-specific `LOCALGROUP_INFO_*` view returned by `NetLocalGroupEnum`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalGroupInfoLevel {
    Level0 { name: String },
    Level1 { name: String, comment: String },
}

/// Internal SMB share record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareRecord {
    pub netname: String,
    pub share_type: u32,
    pub remark: String,
    pub permissions: u32,
    pub max_uses: u32,
    pub current_uses: u32,
    pub path: String,
}

/// Level-specific `SHARE_INFO_*` view returned by `NetShareEnum`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShareInfoLevel {
    Level0 {
        netname: String,
    },
    Level1 {
        netname: String,
        share_type: u32,
        remark: String,
    },
    Level2 {
        netname: String,
        share_type: u32,
        remark: String,
        permissions: u32,
        max_uses: u32,
        current_uses: u32,
        path: String,
    },
}

/// Level-specific `WKSTA_INFO_*` view returned by `NetWkstaGetInfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WkstaInfoLevel {
    Level100 {
        platform_id: u32,
        computername: String,
        langroup: String,
        ver_major: u32,
        ver_minor: u32,
    },
    Level101 {
        platform_id: u32,
        computername: String,
        langroup: String,
        ver_major: u32,
        ver_minor: u32,
        lanroot: String,
    },
    Level102 {
        platform_id: u32,
        computername: String,
        langroup: String,
        ver_major: u32,
        ver_minor: u32,
        lanroot: String,
        logged_on_users: u32,
    },
}

/// Level-specific `SERVER_INFO_*` view returned by `NetServerGetInfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerInfoLevel {
    Level100 {
        platform_id: u32,
        name: String,
    },
    Level101 {
        platform_id: u32,
        name: String,
        ver_major: u32,
        ver_minor: u32,
        server_type: u32,
        comment: String,
    },
    Level102 {
        platform_id: u32,
        name: String,
        ver_major: u32,
        ver_minor: u32,
        server_type: u32,
        comment: String,
        users: u32,
        disc: i32,
        hidden: bool,
        announce: u32,
        anndelta: u32,
        licenses: u32,
        userpath: String,
    },
}

/// `netapi32.dll` LAN Manager database and buffer tracker.
#[derive(Debug, Clone)]
pub struct NetApi32 {
    computername: String,
    langroup: String,
    comment: String,
    ver_major: u32,
    ver_minor: u32,
    users: Vec<UserRecord>,
    local_groups: Vec<LocalGroupRecord>,
    shares: Vec<ShareRecord>,
    next_buf_id: NetApiBufferId,
    live_buffers: BTreeSet<NetApiBufferId>,
}

impl Default for NetApi32 {
    fn default() -> Self {
        Self::new()
    }
}

impl NetApi32 {
    /// Create a new `NetApi32` instance seeded with default vibeOS accounts, groups, and shares.
    pub fn new() -> Self {
        let users = vec![
            UserRecord {
                name: "Administrator".to_string(),
                full_name: "Built-in Administrator".to_string(),
                comment: "Built-in account for administering the computer".to_string(),
                priv_level: USER_PRIV_ADMIN,
                home_dir: "C:\\Users\\Administrator".to_string(),
                flags: UF_SCRIPT | UF_NORMAL_ACCOUNT | UF_DONT_EXPIRE_PASSWD,
                script_path: String::new(),
                user_id: 500,
                primary_group_id: 513,
            },
            UserRecord {
                name: "Guest".to_string(),
                full_name: "Guest".to_string(),
                comment: "Built-in account for guest access".to_string(),
                priv_level: USER_PRIV_GUEST,
                home_dir: String::new(),
                flags: UF_SCRIPT | UF_NORMAL_ACCOUNT | UF_ACCOUNTDISABLE,
                script_path: String::new(),
                user_id: 501,
                primary_group_id: 514,
            },
            UserRecord {
                name: "vida".to_string(),
                full_name: "vida".to_string(),
                comment: "Local administrator".to_string(),
                priv_level: USER_PRIV_ADMIN,
                home_dir: "C:\\Users\\vida".to_string(),
                flags: UF_SCRIPT | UF_NORMAL_ACCOUNT | UF_DONT_EXPIRE_PASSWD,
                script_path: String::new(),
                user_id: 1001,
                primary_group_id: 513,
            },
        ];

        let local_groups = vec![
            LocalGroupRecord {
                name: "Administrators".to_string(),
                comment: "Administrators have complete access to the computer".to_string(),
                members: vec!["Administrator".to_string(), "vida".to_string()],
            },
            LocalGroupRecord {
                name: "Users".to_string(),
                comment: "Users are prevented from making accidental system-wide changes".to_string(),
                members: vec!["vida".to_string()],
            },
            LocalGroupRecord {
                name: "Guests".to_string(),
                comment: "Guests have the same access as members of the Users group by default"
                    .to_string(),
                members: vec!["Guest".to_string()],
            },
        ];

        let shares = vec![
            ShareRecord {
                netname: "IPC$".to_string(),
                share_type: STYPE_IPC | STYPE_SPECIAL,
                remark: "Remote IPC".to_string(),
                permissions: 0,
                max_uses: u32::MAX,
                current_uses: 0,
                path: String::new(),
            },
            ShareRecord {
                netname: "ADMIN$".to_string(),
                share_type: STYPE_DISKTREE | STYPE_SPECIAL,
                remark: "Remote Admin".to_string(),
                permissions: 0,
                max_uses: u32::MAX,
                current_uses: 0,
                path: "C:\\Windows".to_string(),
            },
            ShareRecord {
                netname: "C$".to_string(),
                share_type: STYPE_DISKTREE | STYPE_SPECIAL,
                remark: "Default share".to_string(),
                permissions: 0,
                max_uses: u32::MAX,
                current_uses: 0,
                path: "C:\\".to_string(),
            },
            ShareRecord {
                netname: "Users".to_string(),
                share_type: STYPE_DISKTREE,
                remark: "Shared user profiles".to_string(),
                permissions: 0,
                max_uses: 20,
                current_uses: 1,
                path: "C:\\Users".to_string(),
            },
        ];

        Self {
            computername: "VIBEOS-PC".to_string(),
            langroup: "WORKGROUP".to_string(),
            comment: "vibeOS Workstation".to_string(),
            ver_major: 10,
            ver_minor: 0,
            users,
            local_groups,
            shares,
            next_buf_id: 1,
            live_buffers: BTreeSet::new(),
        }
    }

    fn alloc_buf(&mut self) -> NetApiBufferId {
        let id = self.next_buf_id;
        self.next_buf_id += 1;
        self.live_buffers.insert(id);
        id
    }

    /// Number of unfreed NetAPI buffers currently tracked.
    pub fn active_buffer_count(&self) -> usize {
        self.live_buffers.len()
    }

    /// Register an additional local user account.
    pub fn add_user(&mut self, user: UserRecord) {
        self.users.push(user);
    }

    /// Register an additional local group.
    pub fn add_local_group(&mut self, group: LocalGroupRecord) {
        self.local_groups.push(group);
    }

    /// Register an additional SMB share.
    pub fn add_share(&mut self, share: ShareRecord) {
        self.shares.push(share);
    }

    fn project_user(u: &UserRecord, level: u32) -> Result<UserInfoLevel, u32> {
        match level {
            0 => Ok(UserInfoLevel::Level0 {
                name: u.name.clone(),
            }),
            1 => Ok(UserInfoLevel::Level1 {
                name: u.name.clone(),
                priv_level: u.priv_level,
                home_dir: u.home_dir.clone(),
                comment: u.comment.clone(),
                flags: u.flags,
                script_path: u.script_path.clone(),
            }),
            10 => Ok(UserInfoLevel::Level10 {
                name: u.name.clone(),
                comment: u.comment.clone(),
                usr_comment: u.comment.clone(),
                full_name: u.full_name.clone(),
            }),
            20 => Ok(UserInfoLevel::Level20 {
                name: u.name.clone(),
                full_name: u.full_name.clone(),
                comment: u.comment.clone(),
                flags: u.flags,
                user_id: u.user_id,
            }),
            _ => Err(ERROR_INVALID_LEVEL),
        }
    }

    /// `NetUserEnum(server_name, level, filter)`.
    pub fn net_user_enum(
        &mut self,
        _server_name: Option<&str>,
        level: u32,
        filter: u32,
    ) -> Result<(NetApiBufferId, Vec<UserInfoLevel>), u32> {
        let mut out = Vec::new();
        for u in &self.users {
            if filter != 0 && (filter & FILTER_NORMAL_ACCOUNT) != 0 && (u.flags & UF_NORMAL_ACCOUNT) == 0
            {
                continue;
            }
            out.push(Self::project_user(u, level)?);
        }
        let buf_id = self.alloc_buf();
        Ok((buf_id, out))
    }

    /// `NetUserGetInfo(server_name, username, level)`. Performs case-insensitive username lookup.
    pub fn net_user_get_info(
        &mut self,
        _server_name: Option<&str>,
        username: &str,
        level: u32,
    ) -> Result<(NetApiBufferId, UserInfoLevel), u32> {
        let Some(u) = self
            .users
            .iter()
            .find(|u| u.name.eq_ignore_ascii_case(username))
        else {
            return Err(NERR_USER_NOT_FOUND);
        };
        let view = Self::project_user(u, level)?;
        let buf_id = self.alloc_buf();
        Ok((buf_id, view))
    }

    /// `NetLocalGroupEnum(server_name, level)`.
    pub fn net_local_group_enum(
        &mut self,
        _server_name: Option<&str>,
        level: u32,
    ) -> Result<(NetApiBufferId, Vec<LocalGroupInfoLevel>), u32> {
        let mut out = Vec::new();
        for g in &self.local_groups {
            let item = match level {
                0 => LocalGroupInfoLevel::Level0 {
                    name: g.name.clone(),
                },
                1 => LocalGroupInfoLevel::Level1 {
                    name: g.name.clone(),
                    comment: g.comment.clone(),
                },
                _ => return Err(ERROR_INVALID_LEVEL),
            };
            out.push(item);
        }
        let buf_id = self.alloc_buf();
        Ok((buf_id, out))
    }

    /// `NetShareEnum(server_name, level)`.
    pub fn net_share_enum(
        &mut self,
        _server_name: Option<&str>,
        level: u32,
    ) -> Result<(NetApiBufferId, Vec<ShareInfoLevel>), u32> {
        let mut out = Vec::new();
        for s in &self.shares {
            let item = match level {
                0 => ShareInfoLevel::Level0 {
                    netname: s.netname.clone(),
                },
                1 => ShareInfoLevel::Level1 {
                    netname: s.netname.clone(),
                    share_type: s.share_type,
                    remark: s.remark.clone(),
                },
                2 => ShareInfoLevel::Level2 {
                    netname: s.netname.clone(),
                    share_type: s.share_type,
                    remark: s.remark.clone(),
                    permissions: s.permissions,
                    max_uses: s.max_uses,
                    current_uses: s.current_uses,
                    path: s.path.clone(),
                },
                _ => return Err(ERROR_INVALID_LEVEL),
            };
            out.push(item);
        }
        let buf_id = self.alloc_buf();
        Ok((buf_id, out))
    }

    /// `NetWkstaGetInfo(server_name, level)`.
    pub fn net_wksta_get_info(
        &mut self,
        _server_name: Option<&str>,
        level: u32,
    ) -> Result<(NetApiBufferId, WkstaInfoLevel), u32> {
        let info = match level {
            100 => WkstaInfoLevel::Level100 {
                platform_id: PLATFORM_ID_NT,
                computername: self.computername.clone(),
                langroup: self.langroup.clone(),
                ver_major: self.ver_major,
                ver_minor: self.ver_minor,
            },
            101 => WkstaInfoLevel::Level101 {
                platform_id: PLATFORM_ID_NT,
                computername: self.computername.clone(),
                langroup: self.langroup.clone(),
                ver_major: self.ver_major,
                ver_minor: self.ver_minor,
                lanroot: "C:\\Windows".to_string(),
            },
            102 => WkstaInfoLevel::Level102 {
                platform_id: PLATFORM_ID_NT,
                computername: self.computername.clone(),
                langroup: self.langroup.clone(),
                ver_major: self.ver_major,
                ver_minor: self.ver_minor,
                lanroot: "C:\\Windows".to_string(),
                logged_on_users: 1,
            },
            _ => return Err(ERROR_INVALID_LEVEL),
        };
        let buf_id = self.alloc_buf();
        Ok((buf_id, info))
    }

    /// `NetServerGetInfo(server_name, level)`.
    pub fn net_server_get_info(
        &mut self,
        _server_name: Option<&str>,
        level: u32,
    ) -> Result<(NetApiBufferId, ServerInfoLevel), u32> {
        let sv_type = SV_TYPE_WORKSTATION | SV_TYPE_SERVER | SV_TYPE_NT;
        let info = match level {
            100 => ServerInfoLevel::Level100 {
                platform_id: PLATFORM_ID_NT,
                name: self.computername.clone(),
            },
            101 => ServerInfoLevel::Level101 {
                platform_id: PLATFORM_ID_NT,
                name: self.computername.clone(),
                ver_major: self.ver_major,
                ver_minor: self.ver_minor,
                server_type: sv_type,
                comment: self.comment.clone(),
            },
            102 => ServerInfoLevel::Level102 {
                platform_id: PLATFORM_ID_NT,
                name: self.computername.clone(),
                ver_major: self.ver_major,
                ver_minor: self.ver_minor,
                server_type: sv_type,
                comment: self.comment.clone(),
                users: 20,
                disc: 15,
                hidden: false,
                announce: 240,
                anndelta: 3000,
                licenses: 0,
                userpath: "C:\\Users".to_string(),
            },
            _ => return Err(ERROR_INVALID_LEVEL),
        };
        let buf_id = self.alloc_buf();
        Ok((buf_id, info))
    }

    /// `NetApiBufferFree(buf_id)`.
    pub fn net_api_buffer_free(&mut self, buf_id: NetApiBufferId) -> u32 {
        if self.live_buffers.remove(&buf_id) {
            NERR_SUCCESS
        } else {
            ERROR_INVALID_PARAMETER
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iphlpapi_adapters_routes_and_arp() {
        let iph = IpHlpApi::new();
        let adapters = iph.get_adapters_addresses(AF_INET, 0).unwrap();
        assert_eq!(adapters.len(), 2);
        assert_eq!(adapters[1].friendly_name, "Ethernet0");

        let fixed = iph.get_network_params();
        assert_eq!(fixed.host_name, "VIBEOS-PC");
        assert_eq!(fixed.dns_servers[0], [10, 0, 2, 3]);

        // Longest prefix match: 10.0.2.55 hits the /24 direct route instead of /0 default.
        let lan_route = iph.get_best_route([10, 0, 2, 55], None).unwrap();
        assert_eq!(lan_route.dest, [10, 0, 2, 0]);
        assert_eq!(lan_route.route_type, MIB_IPROUTE_TYPE_DIRECT);

        // External IP hits the default gateway route.
        let ext_route = iph.get_best_route([8, 8, 8, 8], None).unwrap();
        assert_eq!(ext_route.dest, [0, 0, 0, 0]);
        assert_eq!(ext_route.next_hop, [10, 0, 2, 2]);

        let gw_mac = iph.send_arp([10, 0, 2, 2], None).unwrap();
        assert_eq!(gw_mac, [0x52, 0x55, 0x0A, 0x00, 0x02, 0x02]);
        assert_eq!(iph.send_arp([192, 0, 2, 99], None), Err(ERROR_BAD_NET_NAME));
    }

    #[test]
    fn netapi32_queries_and_buffer_lifecycle() {
        let mut net = NetApi32::new();

        let (b1, users) = net.net_user_enum(None, 0, FILTER_NORMAL_ACCOUNT).unwrap();
        assert!(users.len() >= 3);

        let (b2, vida) = net.net_user_get_info(None, "VIDA", 20).unwrap();
        match vida {
            UserInfoLevel::Level20 { name, user_id, .. } => {
                assert_eq!(name, "vida");
                assert_eq!(user_id, 1001);
            }
            _ => panic!("expected Level20"),
        }
        assert_eq!(
            net.net_user_get_info(None, "no_such_user", 0),
            Err(NERR_USER_NOT_FOUND)
        );

        let (b3, groups) = net.net_local_group_enum(None, 1).unwrap();
        assert!(groups.len() >= 3);

        let (b4, shares) = net.net_share_enum(None, 1).unwrap();
        assert!(shares.len() >= 4);

        let (b5, wksta) = net.net_wksta_get_info(None, 102).unwrap();
        assert!(matches!(wksta, WkstaInfoLevel::Level102 { .. }));

        let (b6, srv) = net.net_server_get_info(None, 101).unwrap();
        assert!(matches!(srv, ServerInfoLevel::Level101 { .. }));

        assert_eq!(net.active_buffer_count(), 6);
        for b in [b1, b2, b3, b4, b5, b6] {
            assert_eq!(net.net_api_buffer_free(b), NERR_SUCCESS);
        }
        assert_eq!(net.active_buffer_count(), 0);
        // Double free returns ERROR_INVALID_PARAMETER.
        assert_eq!(net.net_api_buffer_free(b1), ERROR_INVALID_PARAMETER);
    }
}
