use std::collections::{BTreeMap, VecDeque};

// Standard Win32 and NetAPI status codes
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_NOT_SUPPORTED: u32 = 50;
pub const ERROR_ALREADY_ASSIGNED: u32 = 85;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_MORE_DATA: u32 = 234;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;
pub const ERROR_NO_NETWORK: u32 = 1222;
pub const ERROR_NOT_CONNECTED: u32 = 2250;
pub const ERROR_BAD_NET_NAME: u32 = 67;
pub const ERROR_BAD_DEVICE: u32 = 1200;

pub const NERR_SUCCESS: u32 = 0;
pub const NERR_GROUP_NOT_FOUND: u32 = 2220;
pub const NERR_USER_NOT_FOUND: u32 = 2221;
pub const NERR_NET_NAME_NOT_FOUND: u32 = 2310;

// DHCPv4 option IDs (dhcpcsvc.dll)
pub const OPTION_SUBNET_MASK: u32 = 1;
pub const OPTION_ROUTER_ADDRESS: u32 = 3;
pub const OPTION_DOMAIN_NAME_SERVERS: u32 = 6;
pub const OPTION_HOST_NAME: u32 = 12;
pub const OPTION_DOMAIN_NAME: u32 = 15;
pub const OPTION_REQUESTED_ADDRESS: u32 = 50;
pub const OPTION_LEASE_TIME: u32 = 51;
pub const OPTION_SERVER_IDENTIFIER: u32 = 54;
pub const OPTION_RENEWAL_TIME: u32 = 58;
pub const OPTION_REBIND_TIME: u32 = 59;

// DHCPv6 option IDs (dhcpcsvc6.dll)
pub const DHCPV6_OPTION_IA_NA: u32 = 3;
pub const DHCPV6_OPTION_DNS_SERVERS: u32 = 23;
pub const DHCPV6_OPTION_DOMAIN_LIST: u32 = 24;

// MSWSOCK flags (mswsock.dll)
pub const TF_DISCONNECT: u32 = 0x0000_0001;
pub const TF_REUSE_SOCKET: u32 = 0x0000_0002;
pub const TF_WRITE_BEHIND: u32 = 0x0000_0004;
pub const MSG_PARTIAL: u32 = 0x0000_8000;
pub const AF_INET: u16 = 2;
pub const AF_INET6: u16 = 23;

// MPR / WNet constants (mpr.dll)
pub const RESOURCE_CONNECTED: u32 = 0x0000_0001;
pub const RESOURCE_GLOBALNET: u32 = 0x0000_0002;
pub const RESOURCE_REMEMBERED: u32 = 0x0000_0003;
pub const RESOURCETYPE_ANY: u32 = 0x0000_0000;
pub const RESOURCETYPE_DISK: u32 = 0x0000_0001;
pub const RESOURCETYPE_PRINT: u32 = 0x0000_0002;
pub const RESOURCEDISPLAYTYPE_SHARE: u32 = 0x0000_0003;
pub const RESOURCEUSAGE_CONNECTABLE: u32 = 0x0000_0001;
pub const CONNECT_UPDATE_PROFILE: u32 = 0x0000_0001;

// NetAPI32 constants (netapi32.dll)
pub const USER_PRIV_GUEST: u32 = 0;
pub const USER_PRIV_USER: u32 = 1;
pub const USER_PRIV_ADMIN: u32 = 2;
pub const UF_NORMAL_ACCOUNT: u32 = 0x0200;
pub const UF_DONT_EXPIRE_PASSWD: u32 = 0x10000;
pub const FILTER_NORMAL_ACCOUNT: u32 = 0x0002;
pub const STYPE_DISKTREE: u32 = 0;
pub const STYPE_IPC: u32 = 3;
pub const STYPE_SPECIAL: u32 = 0x8000_0000;
pub const PLATFORM_ID_NT: u32 = 500;
pub const SV_TYPE_WORKSTATION: u32 = 0x0000_0001;
pub const SV_TYPE_SERVER: u32 = 0x0000_0002;
pub const SV_TYPE_NT: u32 = 0x0000_1000;

// ============================================================================
// 1. DhcpClientSvc (dhcpcsvc.dll / dhcpcsvc6.dll)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DhcpVersion {
    V4,
    V6,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DhcpLeaseState {
    Bound,
    Renewing,
    Rebinding,
    Released,
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DhcpLease {
    pub adapter_name: String,
    pub version: DhcpVersion,
    pub ip_address: String,
    pub subnet_mask_or_prefix: String,
    pub gateway: String,
    pub dhcp_server: String,
    pub dns_servers: Vec<String>,
    pub domain_name: String,
    pub lease_obtained_secs: u64,
    pub lease_duration_secs: u64,
    pub t1_renewal_secs: u64,
    pub t2_rebind_secs: u64,
    pub state: DhcpLeaseState,
    pub options: BTreeMap<u32, Vec<u8>>,
    pub renewal_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DhcpParamRequest {
    pub option_id: u32,
    pub is_vendor: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DhcpParamValue {
    pub option_id: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct DhcpClientSvc {
    leases: BTreeMap<(String, DhcpVersion), DhcpLease>,
    now_secs: u64,
}

impl Default for DhcpClientSvc {
    fn default() -> Self {
        Self::new()
    }
}

impl DhcpClientSvc {
    pub fn new() -> Self {
        let mut svc = Self {
            leases: BTreeMap::new(),
            now_secs: 1_700_000_000,
        };

        let mut v4_opts = BTreeMap::new();
        v4_opts.insert(OPTION_SUBNET_MASK, vec![255, 255, 255, 0]);
        v4_opts.insert(OPTION_ROUTER_ADDRESS, vec![10, 0, 2, 2]);
        v4_opts.insert(OPTION_DOMAIN_NAME_SERVERS, vec![10, 0, 2, 3]);
        v4_opts.insert(OPTION_HOST_NAME, b"VIBEOS-PC".to_vec());
        v4_opts.insert(OPTION_DOMAIN_NAME, b"vibeos.local".to_vec());
        v4_opts.insert(OPTION_LEASE_TIME, 86_400u32.to_be_bytes().to_vec());
        v4_opts.insert(OPTION_SERVER_IDENTIFIER, vec![10, 0, 2, 2]);
        v4_opts.insert(OPTION_RENEWAL_TIME, 43_200u32.to_be_bytes().to_vec());
        v4_opts.insert(OPTION_REBIND_TIME, 75_600u32.to_be_bytes().to_vec());

        svc.register_lease(DhcpLease {
            adapter_name: "Ethernet0".to_string(),
            version: DhcpVersion::V4,
            ip_address: "10.0.2.15".to_string(),
            subnet_mask_or_prefix: "255.255.255.0".to_string(),
            gateway: "10.0.2.2".to_string(),
            dhcp_server: "10.0.2.2".to_string(),
            dns_servers: vec!["10.0.2.3".to_string()],
            domain_name: "vibeos.local".to_string(),
            lease_obtained_secs: svc.now_secs,
            lease_duration_secs: 86_400,
            t1_renewal_secs: 43_200,
            t2_rebind_secs: 75_600,
            state: DhcpLeaseState::Bound,
            options: v4_opts,
            renewal_count: 0,
        });

        let mut v6_opts = BTreeMap::new();
        v6_opts.insert(
            DHCPV6_OPTION_DNS_SERVERS,
            vec![0xfd, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3],
        );
        v6_opts.insert(DHCPV6_OPTION_DOMAIN_LIST, b"vibeos.local".to_vec());

        svc.register_lease(DhcpLease {
            adapter_name: "Ethernet0".to_string(),
            version: DhcpVersion::V6,
            ip_address: "fd00::15".to_string(),
            subnet_mask_or_prefix: "64".to_string(),
            gateway: "fd00::1".to_string(),
            dhcp_server: "fd00::2".to_string(),
            dns_servers: vec!["fd00::3".to_string()],
            domain_name: "vibeos.local".to_string(),
            lease_obtained_secs: svc.now_secs,
            lease_duration_secs: 86_400,
            t1_renewal_secs: 43_200,
            t2_rebind_secs: 75_600,
            state: DhcpLeaseState::Bound,
            options: v6_opts,
            renewal_count: 0,
        });

        svc
    }

    pub fn now_secs(&self) -> u64 {
        self.now_secs
    }

    pub fn advance_clock(&mut self, delta_secs: u64) {
        self.now_secs = self.now_secs.saturating_add(delta_secs);
        for lease in self.leases.values_mut() {
            if lease.state == DhcpLeaseState::Released {
                continue;
            }
            let elapsed = self.now_secs.saturating_sub(lease.lease_obtained_secs);
            if elapsed >= lease.lease_duration_secs {
                lease.state = DhcpLeaseState::Expired;
            } else if elapsed >= lease.t2_rebind_secs {
                lease.state = DhcpLeaseState::Rebinding;
            } else if elapsed >= lease.t1_renewal_secs {
                lease.state = DhcpLeaseState::Renewing;
            }
        }
    }

    pub fn register_lease(&mut self, lease: DhcpLease) {
        self.leases
            .insert((lease.adapter_name.clone(), lease.version), lease);
    }

    pub fn get_lease(&self, adapter: &str, version: DhcpVersion) -> Option<&DhcpLease> {
        self.leases.get(&(adapter.to_string(), version))
    }

    pub fn list_leases(&self) -> Vec<&DhcpLease> {
        self.leases.values().collect()
    }

    /// Implements `DhcpRequestParams` (dhcpcsvc.dll) and `Dhcpv6RequestParams` (dhcpcsvc6.dll).
    pub fn dhcp_request_params(
        &self,
        adapter: &str,
        version: DhcpVersion,
        requests: &[DhcpParamRequest],
    ) -> Result<Vec<DhcpParamValue>, u32> {
        if adapter.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let lease = self
            .leases
            .get(&(adapter.to_string(), version))
            .ok_or(ERROR_FILE_NOT_FOUND)?;
        if lease.state == DhcpLeaseState::Released {
            return Err(ERROR_NO_NETWORK);
        }
        let mut results = Vec::new();
        for req in requests {
            if let Some(data) = lease.options.get(&req.option_id) {
                results.push(DhcpParamValue {
                    option_id: req.option_id,
                    data: data.clone(),
                });
            }
        }
        Ok(results)
    }

    /// Implements `DhcpRenewIpAddressLease` / `Dhcpv6RenewPrefix`.
    pub fn dhcp_renew_ip_address_lease(
        &mut self,
        adapter: &str,
        version: DhcpVersion,
    ) -> Result<DhcpLease, u32> {
        if adapter.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let now = self.now_secs;
        let lease = self
            .leases
            .get_mut(&(adapter.to_string(), version))
            .ok_or(ERROR_FILE_NOT_FOUND)?;
        if lease.ip_address.is_empty() {
            lease.ip_address = match version {
                DhcpVersion::V4 => "10.0.2.15".to_string(),
                DhcpVersion::V6 => "fd00::15".to_string(),
            };
        }
        lease.lease_obtained_secs = now;
        lease.state = DhcpLeaseState::Bound;
        lease.renewal_count = lease.renewal_count.saturating_add(1);
        Ok(lease.clone())
    }

    /// Implements `DhcpReleaseIpAddressLease` / `Dhcpv6ReleasePrefix`.
    pub fn dhcp_release_ip_address_lease(
        &mut self,
        adapter: &str,
        version: DhcpVersion,
    ) -> Result<(), u32> {
        if adapter.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let lease = self
            .leases
            .get_mut(&(adapter.to_string(), version))
            .ok_or(ERROR_FILE_NOT_FOUND)?;
        lease.ip_address.clear();
        lease.state = DhcpLeaseState::Released;
        Ok(())
    }
}

// ============================================================================
// 2. MsWsockExt (mswsock.dll)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SockAddr {
    V4 { ip: [u8; 4], port: u16 },
    V6 { ip: [u8; 16], port: u16 },
}

impl SockAddr {
    pub fn to_bytes(&self) -> Vec<u8> {
        match self {
            SockAddr::V4 { ip, port } => {
                // WinSock SOCKADDR_IN: 2-byte family, 2-byte big-endian port, 4-byte IP, 8-byte zero pad
                let mut out = Vec::with_capacity(16);
                out.extend_from_slice(&AF_INET.to_le_bytes());
                out.extend_from_slice(&port.to_be_bytes());
                out.extend_from_slice(ip);
                out.extend_from_slice(&[0u8; 8]);
                out
            }
            SockAddr::V6 { ip, port } => {
                // WinSock SOCKADDR_IN6: 2-byte family, 2-byte port, 4-byte flowinfo, 16-byte IP, 4-byte scope
                let mut out = Vec::with_capacity(28);
                out.extend_from_slice(&AF_INET6.to_le_bytes());
                out.extend_from_slice(&port.to_be_bytes());
                out.extend_from_slice(&0u32.to_le_bytes());
                out.extend_from_slice(ip);
                out.extend_from_slice(&0u32.to_le_bytes());
                out
            }
        }
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, u32> {
        if bytes.len() < 2 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let family = u16::from_le_bytes([bytes[0], bytes[1]]);
        match family {
            AF_INET => {
                if bytes.len() < 8 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let port = u16::from_be_bytes([bytes[2], bytes[3]]);
                let ip = [bytes[4], bytes[5], bytes[6], bytes[7]];
                Ok(SockAddr::V4 { ip, port })
            }
            AF_INET6 => {
                if bytes.len() < 24 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let port = u16::from_be_bytes([bytes[2], bytes[3]]);
                let mut ip = [0u8; 16];
                ip.copy_from_slice(&bytes[8..24]);
                Ok(SockAddr::V6 { ip, port })
            }
            _ => Err(ERROR_NOT_SUPPORTED),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TransmitFileBuffers {
    pub head: Vec<u8>,
    pub tail: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcceptExResult {
    pub bytes_received: usize,
    pub output_buffer: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcceptExSockaddrs {
    pub local: SockAddr,
    pub remote: SockAddr,
    pub initial_data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsaRecvExResult {
    pub data: Vec<u8>,
    pub flags: u32,
}

#[derive(Debug, Clone)]
pub struct WsockHandleState {
    pub handle: u64,
    pub local: SockAddr,
    pub remote: Option<SockAddr>,
    pub listening: bool,
    pub connected: bool,
    pub reusable: bool,
    pub sent_bytes: Vec<u8>,
    pub recv_queue: VecDeque<u8>,
    pub pending_accepts: VecDeque<(SockAddr, Vec<u8>)>,
}

#[derive(Debug, Clone)]
pub struct MsWsockExt {
    next_handle: u64,
    sockets: BTreeMap<u64, WsockHandleState>,
}

impl Default for MsWsockExt {
    fn default() -> Self {
        Self::new()
    }
}

impl MsWsockExt {
    pub fn new() -> Self {
        Self {
            next_handle: 100,
            sockets: BTreeMap::new(),
        }
    }

    pub fn create_socket(&mut self, local: SockAddr) -> u64 {
        let h = self.next_handle;
        self.next_handle += 1;
        self.sockets.insert(
            h,
            WsockHandleState {
                handle: h,
                local,
                remote: None,
                listening: false,
                connected: false,
                reusable: false,
                sent_bytes: Vec::new(),
                recv_queue: VecDeque::new(),
                pending_accepts: VecDeque::new(),
            },
        );
        h
    }

    pub fn bind_listen(&mut self, sock: u64, local: SockAddr) -> Result<(), u32> {
        let s = self.sockets.get_mut(&sock).ok_or(ERROR_INVALID_HANDLE)?;
        s.local = local;
        s.listening = true;
        Ok(())
    }

    pub fn enqueue_incoming(
        &mut self,
        listen_sock: u64,
        remote: SockAddr,
        initial_data: Vec<u8>,
    ) -> Result<(), u32> {
        let s = self
            .sockets
            .get_mut(&listen_sock)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if !s.listening {
            return Err(ERROR_INVALID_PARAMETER);
        }
        s.pending_accepts.push_back((remote, initial_data));
        Ok(())
    }

    pub fn enqueue_recv_data(&mut self, sock: u64, data: &[u8]) -> Result<(), u32> {
        let s = self.sockets.get_mut(&sock).ok_or(ERROR_INVALID_HANDLE)?;
        s.recv_queue.extend(data.iter().copied());
        Ok(())
    }

    pub fn socket_state(&self, sock: u64) -> Option<&WsockHandleState> {
        self.sockets.get(&sock)
    }

    pub fn take_sent_data(&mut self, sock: u64) -> Option<Vec<u8>> {
        self.sockets
            .get_mut(&sock)
            .map(|s| std::mem::take(&mut s.sent_bytes))
    }

    /// Implements `TransmitFile` (mswsock.dll).
    pub fn transmit_file(
        &mut self,
        sock: u64,
        file_data: &[u8],
        bytes_to_write: Option<usize>,
        buffers: Option<&TransmitFileBuffers>,
        flags: u32,
    ) -> Result<usize, u32> {
        let s = self.sockets.get_mut(&sock).ok_or(ERROR_INVALID_HANDLE)?;
        if !s.connected {
            return Err(ERROR_NOT_CONNECTED);
        }
        let mut total = 0usize;
        if let Some(bufs) = buffers {
            s.sent_bytes.extend_from_slice(&bufs.head);
            total += bufs.head.len();
        }
        let file_slice = match bytes_to_write {
            Some(n) if n > 0 && n < file_data.len() => &file_data[..n],
            _ => file_data,
        };
        s.sent_bytes.extend_from_slice(file_slice);
        total += file_slice.len();
        if let Some(bufs) = buffers {
            s.sent_bytes.extend_from_slice(&bufs.tail);
            total += bufs.tail.len();
        }
        if (flags & TF_DISCONNECT) != 0 {
            s.connected = false;
            s.remote = None;
            if (flags & TF_REUSE_SOCKET) != 0 {
                s.reusable = true;
            }
        }
        Ok(total)
    }

    /// Implements `AcceptEx` (mswsock.dll).
    pub fn accept_ex(
        &mut self,
        listen_sock: u64,
        accept_sock: u64,
        receive_data_len: usize,
        local_addr_len: usize,
        remote_addr_len: usize,
    ) -> Result<AcceptExResult, u32> {
        if listen_sock == accept_sock || local_addr_len < 16 || remote_addr_len < 16 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let (local_addr, remote_addr, initial_data) = {
            let ls = self
                .sockets
                .get_mut(&listen_sock)
                .ok_or(ERROR_INVALID_HANDLE)?;
            if !ls.listening {
                return Err(ERROR_INVALID_PARAMETER);
            }
            let (remote, data) = ls.pending_accepts.pop_front().ok_or(ERROR_NO_MORE_ITEMS)?;
            (ls.local, remote, data)
        };

        let acc = self
            .sockets
            .get_mut(&accept_sock)
            .ok_or(ERROR_INVALID_HANDLE)?;
        acc.local = local_addr;
        acc.remote = Some(remote_addr);
        acc.connected = true;
        acc.reusable = false;

        let copy_len = receive_data_len.min(initial_data.len());
        if initial_data.len() > copy_len {
            acc.recv_queue
                .extend(initial_data[copy_len..].iter().copied());
        }

        let mut output_buffer = vec![0u8; receive_data_len + local_addr_len + remote_addr_len];
        output_buffer[..copy_len].copy_from_slice(&initial_data[..copy_len]);

        let local_bytes = local_addr.to_bytes();
        let remote_bytes = remote_addr.to_bytes();
        if local_bytes.len() > local_addr_len || remote_bytes.len() > remote_addr_len {
            return Err(ERROR_MORE_DATA);
        }
        output_buffer[receive_data_len..receive_data_len + local_bytes.len()]
            .copy_from_slice(&local_bytes);
        let remote_off = receive_data_len + local_addr_len;
        output_buffer[remote_off..remote_off + remote_bytes.len()].copy_from_slice(&remote_bytes);

        Ok(AcceptExResult {
            bytes_received: copy_len,
            output_buffer,
        })
    }

    /// Implements `GetAcceptExSockaddrs` (mswsock.dll).
    pub fn get_accept_ex_sockaddrs(
        &self,
        output_buffer: &[u8],
        receive_data_len: usize,
        local_addr_len: usize,
        remote_addr_len: usize,
    ) -> Result<AcceptExSockaddrs, u32> {
        let total = receive_data_len
            .checked_add(local_addr_len)
            .and_then(|v| v.checked_add(remote_addr_len))
            .ok_or(ERROR_INVALID_PARAMETER)?;
        if output_buffer.len() < total {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let initial_data = output_buffer[..receive_data_len].to_vec();
        let local_slice = &output_buffer[receive_data_len..receive_data_len + local_addr_len];
        let remote_off = receive_data_len + local_addr_len;
        let remote_slice = &output_buffer[remote_off..remote_off + remote_addr_len];
        let local = SockAddr::from_bytes(local_slice)?;
        let remote = SockAddr::from_bytes(remote_slice)?;
        Ok(AcceptExSockaddrs {
            local,
            remote,
            initial_data,
        })
    }

    /// Implements `ConnectEx` (mswsock.dll).
    pub fn connect_ex(
        &mut self,
        sock: u64,
        remote: SockAddr,
        send_buf: &[u8],
    ) -> Result<usize, u32> {
        let s = self.sockets.get_mut(&sock).ok_or(ERROR_INVALID_HANDLE)?;
        s.remote = Some(remote);
        s.connected = true;
        s.reusable = false;
        s.sent_bytes.extend_from_slice(send_buf);
        Ok(send_buf.len())
    }

    /// Implements `WSARecvEx` (mswsock.dll).
    pub fn wsa_recv_ex(
        &mut self,
        sock: u64,
        max_len: usize,
        flags: u32,
    ) -> Result<WsaRecvExResult, u32> {
        let s = self.sockets.get_mut(&sock).ok_or(ERROR_INVALID_HANDLE)?;
        if !s.connected {
            return Err(ERROR_NOT_CONNECTED);
        }
        let avail = s.recv_queue.len();
        let to_read = max_len.min(avail);
        let mut data = Vec::with_capacity(to_read);
        for _ in 0..to_read {
            if let Some(b) = s.recv_queue.pop_front() {
                data.push(b);
            }
        }
        let mut out_flags = flags & !MSG_PARTIAL;
        if !s.recv_queue.is_empty() {
            out_flags |= MSG_PARTIAL;
        }
        Ok(WsaRecvExResult {
            data,
            flags: out_flags,
        })
    }

    /// Implements `DisconnectEx` (mswsock.dll).
    pub fn disconnect_ex(&mut self, sock: u64, flags: u32) -> Result<(), u32> {
        let s = self.sockets.get_mut(&sock).ok_or(ERROR_INVALID_HANDLE)?;
        if !s.connected {
            return Err(ERROR_NOT_CONNECTED);
        }
        s.connected = false;
        s.remote = None;
        if (flags & TF_REUSE_SOCKET) != 0 {
            s.reusable = true;
        }
        Ok(())
    }
}

// ============================================================================
// 3. MprWNet (mpr.dll)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetResourceW {
    pub scope: u32,
    pub resource_type: u32,
    pub display_type: u32,
    pub usage: u32,
    pub local_name: Option<String>,
    pub remote_name: String,
    pub comment: Option<String>,
    pub provider: Option<String>,
}

#[derive(Debug, Clone)]
struct WNetEnumState {
    items: Vec<NetResourceW>,
    cursor: usize,
}

#[derive(Debug, Clone)]
pub struct MprWNet {
    current_user: String,
    connected: BTreeMap<String, NetResourceW>,
    connected_users: BTreeMap<String, String>,
    remembered: BTreeMap<String, NetResourceW>,
    next_enum_handle: u64,
    enums: BTreeMap<u64, WNetEnumState>,
}

impl Default for MprWNet {
    fn default() -> Self {
        Self::new()
    }
}

impl MprWNet {
    pub fn new() -> Self {
        Self {
            current_user: "VIBEOS-PC\\vibeUser".to_string(),
            connected: BTreeMap::new(),
            connected_users: BTreeMap::new(),
            remembered: BTreeMap::new(),
            next_enum_handle: 1,
            enums: BTreeMap::new(),
        }
    }

    fn normalize_key(name: &str) -> String {
        name.trim().to_ascii_uppercase()
    }

    /// Implements `WNetAddConnection2W` (mpr.dll).
    pub fn wnet_add_connection2_w(
        &mut self,
        mut resource: NetResourceW,
        _password: Option<&str>,
        username: Option<&str>,
        flags: u32,
    ) -> Result<(), u32> {
        if resource.remote_name.is_empty() || !resource.remote_name.starts_with("\\\\") {
            return Err(ERROR_BAD_NET_NAME);
        }
        let key = match &resource.local_name {
            Some(local) if !local.trim().is_empty() => Self::normalize_key(local),
            _ => Self::normalize_key(&resource.remote_name),
        };
        if self.connected.contains_key(&key) {
            return Err(ERROR_ALREADY_ASSIGNED);
        }
        resource.scope = RESOURCE_CONNECTED;
        if resource.provider.is_none() {
            resource.provider = Some("Microsoft Windows Network".to_string());
        }
        self.connected.insert(key.clone(), resource.clone());
        if let Some(user) = username {
            self.connected_users.insert(key.clone(), user.to_string());
        }
        if (flags & CONNECT_UPDATE_PROFILE) != 0 {
            let mut rem = resource;
            rem.scope = RESOURCE_REMEMBERED;
            self.remembered.insert(key, rem);
        }
        Ok(())
    }

    /// Implements `WNetCancelConnection2W` (mpr.dll).
    pub fn wnet_cancel_connection2_w(
        &mut self,
        name: &str,
        flags: u32,
        _force: bool,
    ) -> Result<(), u32> {
        let key = Self::normalize_key(name);
        let removed_connected = self.connected.remove(&key).is_some();
        self.connected_users.remove(&key);
        let removed_remembered = if (flags & CONNECT_UPDATE_PROFILE) != 0 {
            self.remembered.remove(&key).is_some()
        } else {
            false
        };
        if !removed_connected && !removed_remembered {
            return Err(ERROR_NOT_CONNECTED);
        }
        Ok(())
    }

    /// Implements `WNetGetConnectionW` (mpr.dll).
    pub fn wnet_get_connection_w(&self, local_name: &str) -> Result<String, u32> {
        if local_name.trim().is_empty() {
            return Err(ERROR_BAD_DEVICE);
        }
        let key = Self::normalize_key(local_name);
        self.connected
            .get(&key)
            .map(|r| r.remote_name.clone())
            .ok_or(ERROR_NOT_CONNECTED)
    }

    /// Implements `WNetOpenEnumW` (mpr.dll).
    pub fn wnet_open_enum_w(
        &mut self,
        scope: u32,
        resource_type: u32,
        _usage: u32,
    ) -> Result<u64, u32> {
        let source: Vec<NetResourceW> = match scope {
            RESOURCE_CONNECTED => self.connected.values().cloned().collect(),
            RESOURCE_REMEMBERED => self.remembered.values().cloned().collect(),
            RESOURCE_GLOBALNET => {
                let mut all: Vec<NetResourceW> = self.connected.values().cloned().collect();
                for (k, v) in &self.remembered {
                    if !self.connected.contains_key(k) {
                        all.push(v.clone());
                    }
                }
                all
            }
            _ => return Err(ERROR_INVALID_PARAMETER),
        };
        let items: Vec<NetResourceW> = source
            .into_iter()
            .filter(|r| resource_type == RESOURCETYPE_ANY || r.resource_type == resource_type)
            .collect();
        let handle = self.next_enum_handle;
        self.next_enum_handle += 1;
        self.enums.insert(handle, WNetEnumState { items, cursor: 0 });
        Ok(handle)
    }

    /// Implements `WNetEnumResourceW` (mpr.dll).
    pub fn wnet_enum_resource_w(
        &mut self,
        handle: u64,
        max_count: usize,
    ) -> Result<Vec<NetResourceW>, u32> {
        let state = self.enums.get_mut(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        if state.cursor >= state.items.len() {
            return Err(ERROR_NO_MORE_ITEMS);
        }
        let count = if max_count == 0 {
            state.items.len() - state.cursor
        } else {
            max_count.min(state.items.len() - state.cursor)
        };
        let end = state.cursor + count;
        let out = state.items[state.cursor..end].to_vec();
        state.cursor = end;
        Ok(out)
    }

    /// Implements `WNetCloseEnum` (mpr.dll).
    pub fn wnet_close_enum(&mut self, handle: u64) -> Result<(), u32> {
        self.enums
            .remove(&handle)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    /// Implements `WNetGetUserW` (mpr.dll).
    pub fn wnet_get_user_w(&self, local_name: Option<&str>) -> Result<String, u32> {
        match local_name {
            Some(name) if !name.trim().is_empty() => {
                let key = Self::normalize_key(name);
                if !self.connected.contains_key(&key) {
                    return Err(ERROR_NOT_CONNECTED);
                }
                Ok(self
                    .connected_users
                    .get(&key)
                    .cloned()
                    .unwrap_or_else(|| self.current_user.clone()))
            }
            _ => Ok(self.current_user.clone()),
        }
    }
}

// ============================================================================
// 4. NetApi32Host (netapi32.dll + rasapi32.dll + fwpuclnt.dll)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserInfo {
    pub name: String,
    pub full_name: String,
    pub comment: String,
    pub priv_level: u32,
    pub flags: u32,
    pub home_dir: String,
    pub script_path: String,
    pub user_id: u32,
    pub primary_group_id: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalGroupInfo {
    pub name: String,
    pub comment: String,
    pub members: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareInfo {
    pub netname: String,
    pub share_type: u32,
    pub remark: String,
    pub path: String,
    pub max_uses: u32,
    pub current_uses: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WkstaInfo100 {
    pub platform_id: u32,
    pub computer_name: String,
    pub lan_group: String,
    pub ver_major: u32,
    pub ver_minor: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerInfo101 {
    pub platform_id: u32,
    pub name: String,
    pub ver_major: u32,
    pub ver_minor: u32,
    pub server_type: u32,
    pub comment: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RasConnW {
    pub handle: u64,
    pub entry_name: String,
    pub device_type: String,
    pub device_name: String,
    pub connected: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FwpmFilterSummary {
    pub filter_id: u64,
    pub name: String,
    pub layer_key: String,
    pub allow: bool,
}

#[derive(Debug, Clone)]
struct FwpmSession {
    _server_name: Option<String>,
    _authn_service: u32,
    _dynamic: bool,
    filters: Vec<FwpmFilterSummary>,
}

#[derive(Debug, Clone)]
pub struct NetApi32Host {
    computer_name: String,
    lan_group: String,
    users: BTreeMap<String, UserInfo>,
    local_groups: BTreeMap<String, LocalGroupInfo>,
    shares: BTreeMap<String, ShareInfo>,
    next_buf_handle: u64,
    allocated_buffers: BTreeMap<u64, Vec<u8>>,
    next_ras_handle: u64,
    ras_connections: Vec<RasConnW>,
    next_fwpm_handle: u64,
    next_filter_id: u64,
    fwpm_sessions: BTreeMap<u64, FwpmSession>,
}

impl Default for NetApi32Host {
    fn default() -> Self {
        Self::new()
    }
}

impl NetApi32Host {
    pub fn new() -> Self {
        let mut users = BTreeMap::new();
        users.insert(
            "ADMINISTRATOR".to_string(),
            UserInfo {
                name: "Administrator".to_string(),
                full_name: "Built-in Administrator".to_string(),
                comment: "Built-in account for administering the computer/domain".to_string(),
                priv_level: USER_PRIV_ADMIN,
                flags: UF_NORMAL_ACCOUNT | UF_DONT_EXPIRE_PASSWD,
                home_dir: "C:\\Users\\Administrator".to_string(),
                script_path: String::new(),
                user_id: 500,
                primary_group_id: 513,
            },
        );
        users.insert(
            "GUEST".to_string(),
            UserInfo {
                name: "Guest".to_string(),
                full_name: "Guest Account".to_string(),
                comment: "Built-in account for guest access".to_string(),
                priv_level: USER_PRIV_GUEST,
                flags: UF_NORMAL_ACCOUNT,
                home_dir: String::new(),
                script_path: String::new(),
                user_id: 501,
                primary_group_id: 514,
            },
        );
        users.insert(
            "VIBEUSER".to_string(),
            UserInfo {
                name: "vibeUser".to_string(),
                full_name: "vibeOS Primary User".to_string(),
                comment: "Interactive local user".to_string(),
                priv_level: USER_PRIV_ADMIN,
                flags: UF_NORMAL_ACCOUNT | UF_DONT_EXPIRE_PASSWD,
                home_dir: "C:\\Users\\vibeUser".to_string(),
                script_path: String::new(),
                user_id: 1001,
                primary_group_id: 513,
            },
        );

        let mut local_groups = BTreeMap::new();
        local_groups.insert(
            "ADMINISTRATORS".to_string(),
            LocalGroupInfo {
                name: "Administrators".to_string(),
                comment: "Administrators have complete and unrestricted access".to_string(),
                members: vec!["Administrator".to_string(), "vibeUser".to_string()],
            },
        );
        local_groups.insert(
            "USERS".to_string(),
            LocalGroupInfo {
                name: "Users".to_string(),
                comment: "Standard local users".to_string(),
                members: vec!["vibeUser".to_string()],
            },
        );
        local_groups.insert(
            "GUESTS".to_string(),
            LocalGroupInfo {
                name: "Guests".to_string(),
                comment: "Guests have limited access".to_string(),
                members: vec!["Guest".to_string()],
            },
        );

        let mut shares = BTreeMap::new();
        shares.insert(
            "IPC$".to_string(),
            ShareInfo {
                netname: "IPC$".to_string(),
                share_type: STYPE_IPC | STYPE_SPECIAL,
                remark: "Remote IPC".to_string(),
                path: String::new(),
                max_uses: u32::MAX,
                current_uses: 0,
            },
        );
        shares.insert(
            "ADMIN$".to_string(),
            ShareInfo {
                netname: "ADMIN$".to_string(),
                share_type: STYPE_DISKTREE | STYPE_SPECIAL,
                remark: "Remote Admin".to_string(),
                path: "C:\\Windows".to_string(),
                max_uses: u32::MAX,
                current_uses: 0,
            },
        );
        shares.insert(
            "C$".to_string(),
            ShareInfo {
                netname: "C$".to_string(),
                share_type: STYPE_DISKTREE | STYPE_SPECIAL,
                remark: "Default share".to_string(),
                path: "C:\\".to_string(),
                max_uses: u32::MAX,
                current_uses: 0,
            },
        );

        Self {
            computer_name: "VIBEOS-PC".to_string(),
            lan_group: "WORKGROUP".to_string(),
            users,
            local_groups,
            shares,
            next_buf_handle: 0x1000,
            allocated_buffers: BTreeMap::new(),
            next_ras_handle: 0x2000,
            ras_connections: Vec::new(),
            next_fwpm_handle: 0x3000,
            next_filter_id: 1,
            fwpm_sessions: BTreeMap::new(),
        }
    }

    /// Implements `NetUserEnum` (netapi32.dll).
    pub fn net_user_enum(&self, filter: u32) -> Result<Vec<UserInfo>, u32> {
        let mut out: Vec<UserInfo> = self
            .users
            .values()
            .filter(|u| filter == 0 || (filter & FILTER_NORMAL_ACCOUNT) != 0 && (u.flags & UF_NORMAL_ACCOUNT) != 0)
            .cloned()
            .collect();
        out.sort_by_key(|u| u.user_id);
        Ok(out)
    }

    /// Implements `NetUserGetInfo` (netapi32.dll).
    pub fn net_user_get_info(&self, username: &str, level: u32) -> Result<UserInfo, u32> {
        if !matches!(level, 0..=4 | 10 | 11 | 20) {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.users
            .get(&username.to_ascii_uppercase())
            .cloned()
            .ok_or(NERR_USER_NOT_FOUND)
    }

    /// Implements `NetLocalGroupEnum` (netapi32.dll).
    pub fn net_local_group_enum(&self) -> Result<Vec<LocalGroupInfo>, u32> {
        Ok(self.local_groups.values().cloned().collect())
    }

    /// Implements `NetShareEnum` (netapi32.dll).
    pub fn net_share_enum(&self) -> Result<Vec<ShareInfo>, u32> {
        Ok(self.shares.values().cloned().collect())
    }

    /// Implements `NetWkstaGetInfo` (netapi32.dll).
    pub fn net_wksta_get_info(&self, level: u32) -> Result<WkstaInfo100, u32> {
        if !matches!(level, 100 | 101 | 102) {
            return Err(ERROR_INVALID_PARAMETER);
        }
        Ok(WkstaInfo100 {
            platform_id: PLATFORM_ID_NT,
            computer_name: self.computer_name.clone(),
            lan_group: self.lan_group.clone(),
            ver_major: 10,
            ver_minor: 0,
        })
    }

    /// Implements `NetServerGetInfo` (netapi32.dll).
    pub fn net_server_get_info(&self, level: u32) -> Result<ServerInfo101, u32> {
        if !matches!(level, 100 | 101 | 102) {
            return Err(ERROR_INVALID_PARAMETER);
        }
        Ok(ServerInfo101 {
            platform_id: PLATFORM_ID_NT,
            name: self.computer_name.clone(),
            ver_major: 10,
            ver_minor: 0,
            server_type: SV_TYPE_WORKSTATION | SV_TYPE_SERVER | SV_TYPE_NT,
            comment: "vibeOS Native Workstation".to_string(),
        })
    }

    /// Allocates a managed NetAPI buffer handle for `NetApiBufferFree`.
    pub fn net_api_buffer_allocate(&mut self, size: usize) -> u64 {
        let handle = self.next_buf_handle;
        self.next_buf_handle += 1;
        self.allocated_buffers.insert(handle, vec![0u8; size]);
        handle
    }

    /// Implements `NetApiBufferFree` (netapi32.dll).
    pub fn net_api_buffer_free(&mut self, buf_handle: u64) -> u32 {
        if buf_handle == 0 {
            return NERR_SUCCESS;
        }
        if self.allocated_buffers.remove(&buf_handle).is_some() {
            NERR_SUCCESS
        } else {
            ERROR_INVALID_PARAMETER
        }
    }

    /// Adds a dial-up/VPN RAS connection entry for testing or guest setup.
    pub fn ras_add_connection(
        &mut self,
        entry_name: &str,
        device_type: &str,
        device_name: &str,
    ) -> u64 {
        let handle = self.next_ras_handle;
        self.next_ras_handle += 1;
        self.ras_connections.push(RasConnW {
            handle,
            entry_name: entry_name.to_string(),
            device_type: device_type.to_string(),
            device_name: device_name.to_string(),
            connected: true,
        });
        handle
    }

    /// Implements `RasEnumConnectionsW` (rasapi32.dll).
    pub fn ras_enum_connections_w(&self) -> Result<Vec<RasConnW>, u32> {
        Ok(self
            .ras_connections
            .iter()
            .filter(|c| c.connected)
            .cloned()
            .collect())
    }

    /// Implements `FwpmEngineOpen0` (fwpuclnt.dll).
    pub fn fwpm_engine_open0(
        &mut self,
        server_name: Option<&str>,
        authn_service: u32,
        dynamic: bool,
    ) -> Result<u64, u32> {
        let handle = self.next_fwpm_handle;
        self.next_fwpm_handle += 1;
        self.fwpm_sessions.insert(
            handle,
            FwpmSession {
                _server_name: server_name.map(|s| s.to_string()),
                _authn_service: authn_service,
                _dynamic: dynamic,
                filters: Vec::new(),
            },
        );
        Ok(handle)
    }

    /// Implements `FwpmEngineClose0` (fwpuclnt.dll).
    pub fn fwpm_engine_close0(&mut self, engine_handle: u64) -> Result<(), u32> {
        self.fwpm_sessions
            .remove(&engine_handle)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    pub fn fwpm_filter_add0(
        &mut self,
        engine_handle: u64,
        name: &str,
        layer_key: &str,
        allow: bool,
    ) -> Result<u64, u32> {
        let session = self
            .fwpm_sessions
            .get_mut(&engine_handle)
            .ok_or(ERROR_INVALID_HANDLE)?;
        let filter_id = self.next_filter_id;
        self.next_filter_id += 1;
        session.filters.push(FwpmFilterSummary {
            filter_id,
            name: name.to_string(),
            layer_key: layer_key.to_string(),
            allow,
        });
        Ok(filter_id)
    }

    pub fn fwpm_list_filters(&self, engine_handle: u64) -> Result<&[FwpmFilterSummary], u32> {
        self.fwpm_sessions
            .get(&engine_handle)
            .map(|s| s.filters.as_slice())
            .ok_or(ERROR_INVALID_HANDLE)
    }
}
