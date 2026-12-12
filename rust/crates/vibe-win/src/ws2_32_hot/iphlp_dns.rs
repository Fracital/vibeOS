//! Zero-dependency 1:1 Rust rewrite of hot `iphlpapi.dll` and `dnsapi.dll` APIs.

use std::collections::HashMap;

use super::winsock::{
    format_ipv4, parse_ipv4, parse_ipv6, IpAddrBytes, SockAddr, WinsockHost, AF_INET, AF_INET6,
    AF_UNSPEC,
};

// ---------------------------------------------------------------------------
// iphlpapi.dll constants and structures
// ---------------------------------------------------------------------------

pub const NO_ERROR: u32 = 0;
pub const ERROR_NOT_SUPPORTED: u32 = 50;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_BUFFER_OVERFLOW: u32 = 111;
pub const ERROR_NO_DATA: u32 = 232;
pub const ERROR_NOT_FOUND: u32 = 1168;

// Interface types (MIB_IF_TYPE / IF_TYPE)
pub const IF_TYPE_OTHER: u32 = 1;
pub const IF_TYPE_ETHERNET_CSMACD: u32 = 6;
pub const IF_TYPE_SOFTWARE_LOOPBACK: u32 = 24;
pub const IF_TYPE_IEEE80211: u32 = 71;

// Interface operational status (IF_OPER_STATUS)
pub const IF_OPER_STATUS_UP: u32 = 1;
pub const IF_OPER_STATUS_DOWN: u32 = 2;

// GetAdaptersAddresses flags
pub const GAA_FLAG_SKIP_UNICAST: u32 = 0x0001;
pub const GAA_FLAG_SKIP_ANYCAST: u32 = 0x0002;
pub const GAA_FLAG_SKIP_MULTICAST: u32 = 0x0004;
pub const GAA_FLAG_SKIP_DNS_SERVER: u32 = 0x0008;
pub const GAA_FLAG_INCLUDE_PREFIX: u32 = 0x0010;
pub const GAA_FLAG_SKIP_FRIENDLY_NAME: u32 = 0x0020;
pub const GAA_FLAG_INCLUDE_GATEWAYS: u32 = 0x0080;

// MIB_TCP_STATE values
pub const MIB_TCP_STATE_CLOSED: u32 = 1;
pub const MIB_TCP_STATE_LISTEN: u32 = 2;
pub const MIB_TCP_STATE_SYN_SENT: u32 = 3;
pub const MIB_TCP_STATE_SYN_RCVD: u32 = 4;
pub const MIB_TCP_STATE_ESTAB: u32 = 5;
pub const MIB_TCP_STATE_FIN_WAIT1: u32 = 6;
pub const MIB_TCP_STATE_FIN_WAIT2: u32 = 7;
pub const MIB_TCP_STATE_CLOSE_WAIT: u32 = 8;
pub const MIB_TCP_STATE_CLOSING: u32 = 9;
pub const MIB_TCP_STATE_LAST_ACK: u32 = 10;
pub const MIB_TCP_STATE_TIME_WAIT: u32 = 11;
pub const MIB_TCP_STATE_DELETE_TCB: u32 = 12;

// MIB_IPFORWARDROW route types and protocols
pub const MIB_IPROUTE_TYPE_DIRECT: u32 = 3;
pub const MIB_IPROUTE_TYPE_INDIRECT: u32 = 4;
pub const MIB_IPPROTO_LOCAL: u32 = 2;
pub const MIB_IPPROTO_NETMGMT: u32 = 3;

/// Unicast IP address with prefix length attached to an adapter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdapterUnicastAddress {
    pub addr: IpAddrBytes,
    pub on_link_prefix_length: u8,
}

/// `IP_ADAPTER_ADDRESSES` returned by `GetAdaptersAddresses`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IpAdapterAddresses {
    pub if_index: u32,
    pub adapter_name: String,
    pub friendly_name: String,
    pub description: String,
    pub mac_address: Vec<u8>,
    pub mtu: u32,
    pub if_type: u32,
    pub oper_status: u32,
    pub unicast_addrs: Vec<AdapterUnicastAddress>,
    pub dns_servers: Vec<IpAddrBytes>,
    pub gateways: Vec<IpAddrBytes>,
    pub dhcp_enabled: bool,
    pub ipv4_enabled: bool,
    pub ipv6_enabled: bool,
    pub transmit_link_speed: u64,
    pub receive_link_speed: u64,
}

/// Legacy `IP_ADAPTER_INFO` returned by `GetAdaptersInfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IpAdapterInfo {
    pub index: u32,
    pub adapter_name: String,
    pub description: String,
    pub address: Vec<u8>,
    pub adapter_type: u32,
    pub dhcp_enabled: bool,
    pub ip_address: String,
    pub ip_mask: String,
    pub gateway: String,
    pub dhcp_server: String,
}

/// `MIB_IPFORWARDROW` returned by `GetIpForwardTable` and `GetBestRoute`.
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

/// `MIB_TCPROW2` returned by `GetTcpTable2`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MibTcpRow2 {
    pub state: u32,
    pub local_addr: [u8; 4],
    pub local_port: u16,
    pub remote_addr: [u8; 4],
    pub remote_port: u16,
    pub owning_pid: u32,
    pub offload_state: u32,
}

/// `MIB_UDPROW` returned by `GetUdpTable`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MibUdpRow {
    pub local_addr: [u8; 4],
    pub local_port: u16,
}

/// `FIXED_INFO` returned by `GetNetworkParams`.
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

#[derive(Debug, Clone, Copy)]
struct AddrChangeWatcher {
    event_handle: Option<u64>,
    last_seen_seq: u64,
}

/// Stateful `iphlpapi.dll` host managing virtual adapters, IPv4 routing table,
/// `GetNetworkParams`, `NotifyAddrChange`, and live TCP/UDP MIB table projection.
#[derive(Debug, Clone)]
pub struct IpHlpHost {
    adapters: Vec<IpAdapterAddresses>,
    routes: Vec<MibIpForwardRow>,
    fixed_info: FixedInfo,
    addr_change_seq: u64,
    next_watcher_handle: u64,
    watchers: HashMap<u64, AddrChangeWatcher>,
}

impl Default for IpHlpHost {
    fn default() -> Self {
        Self::new()
    }
}

impl IpHlpHost {
    pub fn new() -> Self {
        let loopback = IpAdapterAddresses {
            if_index: 1,
            adapter_name: "{00000000-0000-0000-0000-000000000001}".to_string(),
            friendly_name: "Loopback Pseudo-Interface 1".to_string(),
            description: "Software Loopback Interface 1".to_string(),
            mac_address: Vec::new(),
            mtu: 65535,
            if_type: IF_TYPE_SOFTWARE_LOOPBACK,
            oper_status: IF_OPER_STATUS_UP,
            unicast_addrs: vec![
                AdapterUnicastAddress {
                    addr: IpAddrBytes::V4([127, 0, 0, 1]),
                    on_link_prefix_length: 8,
                },
                AdapterUnicastAddress {
                    addr: IpAddrBytes::V6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]),
                    on_link_prefix_length: 128,
                },
            ],
            dns_servers: Vec::new(),
            gateways: Vec::new(),
            dhcp_enabled: false,
            ipv4_enabled: true,
            ipv6_enabled: true,
            transmit_link_speed: 1_073_741_824,
            receive_link_speed: 1_073_741_824,
        };

        let eth0 = IpAdapterAddresses {
            if_index: 2,
            adapter_name: "{E9A5C001-5649-4245-4F53-000000000002}".to_string(),
            friendly_name: "Ethernet".to_string(),
            description: "vibeOS Virtual Ethernet Adapter".to_string(),
            mac_address: vec![0x52, 0x54, 0x00, 0x12, 0x34, 0x56],
            mtu: 1500,
            if_type: IF_TYPE_ETHERNET_CSMACD,
            oper_status: IF_OPER_STATUS_UP,
            unicast_addrs: vec![
                AdapterUnicastAddress {
                    addr: IpAddrBytes::V4([10, 0, 2, 15]),
                    on_link_prefix_length: 24,
                },
                AdapterUnicastAddress {
                    addr: IpAddrBytes::V6([
                        0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
                    ]),
                    on_link_prefix_length: 64,
                },
            ],
            dns_servers: vec![
                IpAddrBytes::V4([10, 0, 2, 3]),
                IpAddrBytes::V4([8, 8, 8, 8]),
            ],
            gateways: vec![IpAddrBytes::V4([10, 0, 2, 2])],
            dhcp_enabled: true,
            ipv4_enabled: true,
            ipv6_enabled: true,
            transmit_link_speed: 1_000_000_000,
            receive_link_speed: 1_000_000_000,
        };

        let routes = vec![
            // Default route via gateway 10.0.2.2
            MibIpForwardRow {
                dest: [0, 0, 0, 0],
                mask: [0, 0, 0, 0],
                policy: 0,
                next_hop: [10, 0, 2, 2],
                if_index: 2,
                route_type: MIB_IPROUTE_TYPE_INDIRECT,
                proto: MIB_IPPROTO_NETMGMT,
                age: 0,
                metric1: 25,
            },
            // Local subnet 10.0.2.0/24 on Ethernet
            MibIpForwardRow {
                dest: [10, 0, 2, 0],
                mask: [255, 255, 255, 0],
                policy: 0,
                next_hop: [10, 0, 2, 15],
                if_index: 2,
                route_type: MIB_IPROUTE_TYPE_DIRECT,
                proto: MIB_IPPROTO_LOCAL,
                age: 0,
                metric1: 281,
            },
            // Loopback 127.0.0.0/8
            MibIpForwardRow {
                dest: [127, 0, 0, 0],
                mask: [255, 0, 0, 0],
                policy: 0,
                next_hop: [127, 0, 0, 1],
                if_index: 1,
                route_type: MIB_IPROUTE_TYPE_DIRECT,
                proto: MIB_IPPROTO_LOCAL,
                age: 0,
                metric1: 331,
            },
        ];

        let fixed_info = FixedInfo {
            host_name: "vibeos".to_string(),
            domain_name: "local".to_string(),
            dns_servers: vec![[10, 0, 2, 3], [8, 8, 8, 8]],
            node_type: 8, // HYBRID_NODETYPE
            scope_id: String::new(),
            enable_routing: false,
            enable_proxy: false,
            enable_dns: true,
        };

        Self {
            adapters: vec![loopback, eth0],
            routes,
            fixed_info,
            addr_change_seq: 0,
            next_watcher_handle: 1,
            watchers: HashMap::new(),
        }
    }

    /// Add a virtual adapter and signal `NotifyAddrChange` listeners.
    pub fn add_adapter(&mut self, adapter: IpAdapterAddresses) {
        self.adapters.push(adapter);
        self.trigger_addr_change();
    }

    /// Add a route to the IPv4 forwarding table.
    pub fn add_route(&mut self, route: MibIpForwardRow) {
        self.routes.push(route);
    }

    /// `GetAdaptersAddresses(family, flags)`
    pub fn get_adapters_addresses(
        &self,
        family: i32,
        flags: u32,
    ) -> Result<Vec<IpAdapterAddresses>, u32> {
        if family != AF_UNSPEC && family != AF_INET && family != AF_INET6 {
            return Err(ERROR_INVALID_PARAMETER);
        }

        let mut out = Vec::with_capacity(self.adapters.len());
        for adapter in &self.adapters {
            let mut copy = adapter.clone();

            if (flags & GAA_FLAG_SKIP_UNICAST) != 0 {
                copy.unicast_addrs.clear();
            } else if family != AF_UNSPEC {
                copy.unicast_addrs.retain(|u| match (family, u.addr) {
                    (AF_INET, IpAddrBytes::V4(_)) => true,
                    (AF_INET6, IpAddrBytes::V6(_)) => true,
                    _ => false,
                });
            }

            if (flags & GAA_FLAG_SKIP_DNS_SERVER) != 0 {
                copy.dns_servers.clear();
            } else if family != AF_UNSPEC {
                copy.dns_servers.retain(|ip| match (family, ip) {
                    (AF_INET, IpAddrBytes::V4(_)) => true,
                    (AF_INET6, IpAddrBytes::V6(_)) => true,
                    _ => false,
                });
            }

            if (flags & GAA_FLAG_INCLUDE_GATEWAYS) == 0 {
                copy.gateways.clear();
            } else if family != AF_UNSPEC {
                copy.gateways.retain(|ip| match (family, ip) {
                    (AF_INET, IpAddrBytes::V4(_)) => true,
                    (AF_INET6, IpAddrBytes::V6(_)) => true,
                    _ => false,
                });
            }

            if (flags & GAA_FLAG_SKIP_FRIENDLY_NAME) != 0 {
                copy.friendly_name.clear();
            }

            out.push(copy);
        }
        Ok(out)
    }

    /// `GetAdaptersInfo`: returns legacy IPv4-only adapter entries (excluding loopback,
    /// matching Windows `iphlpapi.dll` behavior).
    pub fn get_adapters_info(&self) -> Result<Vec<IpAdapterInfo>, u32> {
        let mut out = Vec::new();
        for adapter in &self.adapters {
            if adapter.if_type == IF_TYPE_SOFTWARE_LOOPBACK {
                continue;
            }
            let Some(v4) = adapter.unicast_addrs.iter().find_map(|u| match u.addr {
                IpAddrBytes::V4(ip) => Some((ip, u.on_link_prefix_length)),
                IpAddrBytes::V6(_) => None,
            }) else {
                continue;
            };
            let mask = prefix_len_to_ipv4_mask(v4.1);
            let gw = adapter
                .gateways
                .iter()
                .find_map(|g| match g {
                    IpAddrBytes::V4(ip) => Some(format_ipv4(*ip)),
                    IpAddrBytes::V6(_) => None,
                })
                .unwrap_or_else(|| "0.0.0.0".to_string());
            let dhcp_srv = if adapter.dhcp_enabled {
                gw.clone()
            } else {
                "0.0.0.0".to_string()
            };
            out.push(IpAdapterInfo {
                index: adapter.if_index,
                adapter_name: adapter.adapter_name.clone(),
                description: adapter.description.clone(),
                address: adapter.mac_address.clone(),
                adapter_type: adapter.if_type,
                dhcp_enabled: adapter.dhcp_enabled,
                ip_address: format_ipv4(v4.0),
                ip_mask: format_ipv4(mask),
                gateway: gw,
                dhcp_server: dhcp_srv,
            });
        }
        if out.is_empty() {
            Err(ERROR_NO_DATA)
        } else {
            Ok(out)
        }
    }

    /// `GetIpForwardTable`
    pub fn get_ip_forward_table(&self) -> Result<Vec<MibIpForwardRow>, u32> {
        let mut rows = self.routes.clone();
        rows.sort_by_key(|r| (u32::from_be_bytes(r.dest), u32::from_be_bytes(r.mask), r.metric1));
        Ok(rows)
    }

    /// `GetTcpTable2`: projects live IPv4 TCP sockets from `WinsockHost`.
    pub fn get_tcp_table2(&self, winsock: &WinsockHost) -> Result<Vec<MibTcpRow2>, u32> {
        let mut rows = Vec::new();
        for snap in winsock.tcp_table_snapshot() {
            let SockAddr::V4 {
                addr: local_addr,
                port: local_port,
            } = snap.local_addr
            else {
                continue;
            };
            let (remote_addr, remote_port) = match snap.remote_addr {
                Some(SockAddr::V4 { addr, port }) => (addr, port),
                _ => ([0, 0, 0, 0], 0),
            };
            rows.push(MibTcpRow2 {
                state: snap.state,
                local_addr,
                local_port,
                remote_addr,
                remote_port,
                owning_pid: snap.owning_pid,
                offload_state: 0,
            });
        }
        Ok(rows)
    }

    /// `GetUdpTable`: projects live IPv4 UDP sockets from `WinsockHost`.
    pub fn get_udp_table(&self, winsock: &WinsockHost) -> Result<Vec<MibUdpRow>, u32> {
        let mut rows = Vec::new();
        for snap in winsock.udp_table_snapshot() {
            if let SockAddr::V4 { addr, port } = snap.local_addr {
                rows.push(MibUdpRow {
                    local_addr: addr,
                    local_port: port,
                });
            }
        }
        Ok(rows)
    }

    /// `GetNetworkParams`
    pub fn get_network_params(&self) -> Result<FixedInfo, u32> {
        Ok(self.fixed_info.clone())
    }

    /// `GetBestRoute(dwDestAddr, dwSourceAddr)`: longest-prefix match with lowest metric tie-break.
    pub fn get_best_route(
        &self,
        dest_ip: [u8; 4],
        _src_ip: [u8; 4],
    ) -> Result<MibIpForwardRow, u32> {
        let dest_u32 = u32::from_be_bytes(dest_ip);
        let mut best: Option<(u32, u32, MibIpForwardRow)> = None;

        for &row in &self.routes {
            let mask_u32 = u32::from_be_bytes(row.mask);
            let net_u32 = u32::from_be_bytes(row.dest);
            if (dest_u32 & mask_u32) == (net_u32 & mask_u32) {
                let prefix_bits = mask_u32.count_ones();
                let better = match best {
                    None => true,
                    Some((best_bits, best_metric, _)) => {
                        prefix_bits > best_bits
                            || (prefix_bits == best_bits && row.metric1 < best_metric)
                    }
                };
                if better {
                    best = Some((prefix_bits, row.metric1, row));
                }
            }
        }

        best.map(|(_, _, r)| r).ok_or(ERROR_NOT_FOUND)
    }

    /// `NotifyAddrChange`: register an async address-change watcher handle.
    pub fn notify_addr_change(&mut self, event_handle: Option<u64>) -> Result<u64, u32> {
        let handle = self.next_watcher_handle;
        self.next_watcher_handle = self.next_watcher_handle.wrapping_add(1);
        self.watchers.insert(
            handle,
            AddrChangeWatcher {
                event_handle,
                last_seen_seq: self.addr_change_seq,
            },
        );
        Ok(handle)
    }

    /// Advance the address-change generation counter (triggers all `NotifyAddrChange` watchers).
    pub fn trigger_addr_change(&mut self) {
        self.addr_change_seq = self.addr_change_seq.wrapping_add(1);
    }

    /// Check if an address change occurred since `notify_addr_change` (or the previous poll)
    /// and acknowledge it.
    pub fn poll_addr_change(&mut self, handle: u64) -> Result<bool, u32> {
        let Some(watcher) = self.watchers.get_mut(&handle) else {
            return Err(ERROR_INVALID_PARAMETER);
        };
        let _ = watcher.event_handle;
        if watcher.last_seen_seq != self.addr_change_seq {
            watcher.last_seen_seq = self.addr_change_seq;
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

fn prefix_len_to_ipv4_mask(prefix_len: u8) -> [u8; 4] {
    if prefix_len == 0 {
        [0, 0, 0, 0]
    } else if prefix_len >= 32 {
        [255, 255, 255, 255]
    } else {
        (!0u32 << (32 - prefix_len)).to_be_bytes()
    }
}

// ---------------------------------------------------------------------------
// dnsapi.dll constants and structures
// ---------------------------------------------------------------------------

pub const DNS_TYPE_A: u16 = 0x0001;
pub const DNS_TYPE_CNAME: u16 = 0x0005;
pub const DNS_TYPE_PTR: u16 = 0x000C;
pub const DNS_TYPE_MX: u16 = 0x000F;
pub const DNS_TYPE_TXT: u16 = 0x0010;
pub const DNS_TYPE_AAAA: u16 = 0x001C;
pub const DNS_TYPE_SRV: u16 = 0x0021;
pub const DNS_TYPE_ANY: u16 = 0x00FF;

pub const DNS_QUERY_STANDARD: u32 = 0x0000_0000;
pub const DNS_QUERY_BYPASS_CACHE: u32 = 0x0000_0008;
pub const DNS_QUERY_NO_WIRE_QUERY: u32 = 0x0000_0010;
pub const DNS_QUERY_NO_HOSTS_FILE: u32 = 0x0000_0040;
pub const DNS_QUERY_WIRE_ONLY: u32 = 0x0000_0080;

pub const DNS_ERROR_RCODE_NAME_ERROR: u32 = 9003;
pub const DNS_INFO_NO_RECORDS: u32 = 9501;
pub const DNS_ERROR_RECORD_DOES_NOT_EXIST: u32 = 9701;

pub const DNS_FREE_FLAT: u32 = 0;
pub const DNS_FREE_RECORD_LIST: u32 = 1;
pub const DNS_FREE_PARSED_MESSAGE_FIELDS: u32 = 2;

pub type DnsRecordListHandle = u64;

/// Typed payload of a `DNS_RECORDW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DnsRecordData {
    A([u8; 4]),
    Aaaa([u8; 16]),
    Cname(String),
    Txt(Vec<String>),
    Srv {
        target: String,
        priority: u16,
        weight: u16,
        port: u16,
    },
}

/// `DNS_RECORDW` returned by `DnsQuery_W`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DnsRecordW {
    pub name: String,
    pub rtype: u16,
    pub ttl: u32,
    pub data: DnsRecordData,
}

#[derive(Debug, Clone)]
struct DnsCacheEntry {
    expires_at: u64,
    records: Vec<DnsRecordW>,
}

/// Stateful `dnsapi.dll` resolver with `/etc/hosts` + `localhost` lookup,
/// O(1) TTL-aware cache, `DnsFlushResolverCache`, and `DnsRecordListFree`.
#[derive(Debug, Clone)]
pub struct DnsHost {
    now_secs: u64,
    hosts_v4: HashMap<String, Vec<[u8; 4]>>,
    hosts_v6: HashMap<String, Vec<[u8; 16]>>,
    upstream: HashMap<(String, u16), Vec<DnsRecordW>>,
    cache: HashMap<(String, u16), DnsCacheEntry>,
    allocated_lists: HashMap<DnsRecordListHandle, Vec<DnsRecordW>>,
    next_list_handle: DnsRecordListHandle,
    upstream_query_count: u64,
    cache_hit_count: u64,
}

impl Default for DnsHost {
    fn default() -> Self {
        Self::new()
    }
}

impl DnsHost {
    pub fn new() -> Self {
        let mut host = Self {
            now_secs: 0,
            hosts_v4: HashMap::new(),
            hosts_v6: HashMap::new(),
            upstream: HashMap::new(),
            cache: HashMap::new(),
            allocated_lists: HashMap::new(),
            next_list_handle: 1,
            upstream_query_count: 0,
            cache_hit_count: 0,
        };
        host.load_hosts_text("127.0.0.1 localhost\n::1 localhost\n");
        host
    }

    /// Advance the deterministic monotonic clock (in seconds) for TTL expiry tests.
    pub fn advance_time(&mut self, secs: u64) {
        self.now_secs = self.now_secs.saturating_add(secs);
    }

    /// Current deterministic clock value in seconds.
    pub fn now_secs(&self) -> u64 {
        self.now_secs
    }

    /// Total number of upstream (non-cached, non-hosts) DNS lookups performed.
    pub fn upstream_query_count(&self) -> u64 {
        self.upstream_query_count
    }

    /// Total number of O(1) TTL cache hits.
    pub fn cache_hit_count(&self) -> u64 {
        self.cache_hit_count
    }

    /// Number of currently live `DnsRecordListHandle` allocations not yet freed.
    pub fn live_record_lists(&self) -> usize {
        self.allocated_lists.len()
    }

    /// Parse `/etc/hosts` or `C:\Windows\System32\drivers\etc\hosts` text content.
    pub fn load_hosts_text(&mut self, content: &str) {
        for raw_line in content.lines() {
            let line = raw_line.split('#').next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let mut tokens = line.split_whitespace();
            let Some(ip_tok) = tokens.next() else {
                continue;
            };
            if let Some(v4) = parse_ipv4(ip_tok) {
                for name in tokens {
                    let key = normalize_dns_name(name);
                    let list = self.hosts_v4.entry(key).or_default();
                    if !list.contains(&v4) {
                        list.push(v4);
                    }
                }
            } else if let Some(v6) = parse_ipv6(ip_tok) {
                for name in tokens {
                    let key = normalize_dns_name(name);
                    let list = self.hosts_v6.entry(key).or_default();
                    if !list.contains(&v6) {
                        list.push(v6);
                    }
                }
            }
        }
    }

    /// Register authoritative/upstream DNS records for `(name, rtype)`.
    pub fn register_upstream_records(&mut self, name: &str, rtype: u16, records: Vec<DnsRecordW>) {
        let key = (normalize_dns_name(name), rtype);
        self.upstream.insert(key, records);
    }

    fn alloc_list(&mut self, records: Vec<DnsRecordW>) -> (DnsRecordListHandle, Vec<DnsRecordW>) {
        let handle = self.next_list_handle;
        self.next_list_handle = self.next_list_handle.wrapping_add(1);
        self.allocated_lists.insert(handle, records.clone());
        (handle, records)
    }

    fn query_hosts(&self, norm_name: &str, rtype: u16) -> Option<Vec<DnsRecordW>> {
        match rtype {
            DNS_TYPE_A => self.hosts_v4.get(norm_name).map(|ips| {
                ips.iter()
                    .map(|&ip| DnsRecordW {
                        name: norm_name.to_string(),
                        rtype: DNS_TYPE_A,
                        ttl: 86400,
                        data: DnsRecordData::A(ip),
                    })
                    .collect()
            }),
            DNS_TYPE_AAAA => self.hosts_v6.get(norm_name).map(|ips| {
                ips.iter()
                    .map(|&ip| DnsRecordW {
                        name: norm_name.to_string(),
                        rtype: DNS_TYPE_AAAA,
                        ttl: 86400,
                        data: DnsRecordData::Aaaa(ip),
                    })
                    .collect()
            }),
            _ => None,
        }
    }

    /// `DnsQuery_W(pszName, wType, Options)`
    pub fn dns_query_w(
        &mut self,
        name: &str,
        rtype: u16,
        options: u32,
    ) -> Result<(DnsRecordListHandle, Vec<DnsRecordW>), u32> {
        let norm = normalize_dns_name(name);
        if norm.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }

        // Direct IP literal shortcut for A / AAAA queries (matches Windows DnsQuery_W).
        if rtype == DNS_TYPE_A
            && let Some(v4) = parse_ipv4(&norm)
        {
            return Ok(self.alloc_list(vec![DnsRecordW {
                name: norm,
                rtype: DNS_TYPE_A,
                ttl: 604800,
                data: DnsRecordData::A(v4),
            }]));
        }
        if rtype == DNS_TYPE_AAAA
            && let Some(v6) = parse_ipv6(&norm)
        {
            return Ok(self.alloc_list(vec![DnsRecordW {
                name: norm,
                rtype: DNS_TYPE_AAAA,
                ttl: 604800,
                data: DnsRecordData::Aaaa(v6),
            }]));
        }

        let bypass_cache = (options & (DNS_QUERY_BYPASS_CACHE | DNS_QUERY_WIRE_ONLY)) != 0;
        let no_hosts = (options & (DNS_QUERY_NO_HOSTS_FILE | DNS_QUERY_WIRE_ONLY)) != 0;
        let no_wire = (options & DNS_QUERY_NO_WIRE_QUERY) != 0;

        // 1. /etc/hosts and localhost lookup
        if !no_hosts
            && let Some(records) = self.query_hosts(&norm, rtype)
        {
            return Ok(self.alloc_list(records));
        }

        // 2. O(1) TTL-aware DNS cache lookup
        let key = (norm.clone(), rtype);
        if !bypass_cache
            && let Some(entry) = self.cache.get(&key)
        {
            if self.now_secs < entry.expires_at {
                let remaining = (entry.expires_at - self.now_secs).min(u32::MAX as u64) as u32;
                let records: Vec<DnsRecordW> = entry
                    .records
                    .iter()
                    .map(|r| {
                        let mut c = r.clone();
                        c.ttl = remaining;
                        c
                    })
                    .collect();
                self.cache_hit_count += 1;
                return Ok(self.alloc_list(records));
            } else {
                // Lazy expiry eviction
                self.cache.remove(&key);
            }
        }

        if no_wire {
            return Err(DNS_ERROR_RECORD_DOES_NOT_EXIST);
        }

        // 3. Upstream wire query
        self.upstream_query_count += 1;
        let Some(records) = self.upstream.get(&key).cloned() else {
            // If name exists for another type, return DNS_INFO_NO_RECORDS; otherwise NXDOMAIN.
            let name_exists = self.upstream.keys().any(|(n, _)| n == &norm);
            return Err(if name_exists {
                DNS_INFO_NO_RECORDS
            } else {
                DNS_ERROR_RCODE_NAME_ERROR
            });
        };

        if records.is_empty() {
            return Err(DNS_INFO_NO_RECORDS);
        }

        // Cache using the minimum non-zero TTL across the returned RRset.
        let min_ttl = records.iter().map(|r| r.ttl).min().unwrap_or(0);
        if min_ttl > 0 {
            self.cache.insert(
                key,
                DnsCacheEntry {
                    expires_at: self.now_secs.saturating_add(min_ttl as u64),
                    records: records.clone(),
                },
            );
        }

        Ok(self.alloc_list(records))
    }

    /// UTF-16 `DnsQuery_W` convenience wrapper for direct guest wide-string callers.
    pub fn dns_query_w_utf16(
        &mut self,
        name_utf16: &[u16],
        rtype: u16,
        options: u32,
    ) -> Result<(DnsRecordListHandle, Vec<DnsRecordW>), u32> {
        let trimmed = match name_utf16.iter().position(|&c| c == 0) {
            Some(pos) => &name_utf16[..pos],
            None => name_utf16,
        };
        let decoded = String::from_utf16(trimmed).map_err(|_| ERROR_INVALID_PARAMETER)?;
        self.dns_query_w(&decoded, rtype, options)
    }

    /// `DnsFlushResolverCache`
    pub fn dns_flush_resolver_cache(&mut self) -> bool {
        self.cache.clear();
        true
    }

    /// `DnsRecordListFree(pRecordList, FreeType)`
    pub fn dns_record_list_free(&mut self, handle: DnsRecordListHandle, _free_type: u32) -> bool {
        self.allocated_lists.remove(&handle).is_some()
    }
}

fn normalize_dns_name(name: &str) -> String {
    name.trim().trim_end_matches('.').to_ascii_lowercase()
}
