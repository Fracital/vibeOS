//! Networking Stack Kernel Drivers (11 `#![no_std]` NT `.sys` drivers):
//! - `ndis.sys` (`NdisDriver`)
//! - `tcpip.sys` (`TcpipDriver`)
//! - `afd.sys` (`AfdDriver`)
//! - `netbt.sys` (`NetbtDriver`)
//! - `netio.sys` (`NetioDriver`)
//! - `fwpkclnt.sys` (`FwpkClntDriver`)
//! - `wfplwfs.sys` (`WfpLwfsDriver`)
//! - `http.sys` (`HttpSysDriver`)
//! - `srv2.sys` (`Srv2Driver`)
//! - `mrxsmb.sys` (`MrxSmbDriver`)
//! - `rdbss.sys` (`RdbssDriver`)

use alloc::collections::{BTreeMap, VecDeque};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_ACCESS_DENIED, STATUS_BUFFER_TOO_SMALL, STATUS_INSUFFICIENT_RESOURCES,
	STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND, STATUS_NOT_SUPPORTED,
	STATUS_OBJECT_NAME_COLLISION, STATUS_OBJECT_NAME_NOT_FOUND, STATUS_PENDING, STATUS_SUCCESS,
};

// ============================================================================
// 1. ndis.sys (NDIS 5/6 Miniport & Protocol Driver, OID, NET_BUFFER_LIST)
// ============================================================================

pub const OID_GEN_MEDIA_SUPPORTED: u32 = 0x0001_0103;
pub const OID_GEN_MAXIMUM_FRAME_SIZE: u32 = 0x0001_0106;
pub const OID_GEN_LINK_SPEED: u32 = 0x0001_0107;
pub const OID_GEN_CURRENT_PACKET_FILTER: u32 = 0x0001_010E;
pub const OID_GEN_MEDIA_CONNECT_STATUS: u32 = 0x0001_0114;
pub const OID_GEN_XMIT_OK: u32 = 0x0002_0101;
pub const OID_GEN_RCV_OK: u32 = 0x0002_0102;
pub const OID_802_3_PERMANENT_ADDRESS: u32 = 0x0101_0101;
pub const OID_802_3_CURRENT_ADDRESS: u32 = 0x0101_0102;

pub const NDIS_PACKET_TYPE_DIRECTED: u32 = 0x0000_0001;
pub const NDIS_PACKET_TYPE_MULTICAST: u32 = 0x0000_0002;
pub const NDIS_PACKET_TYPE_BROADCAST: u32 = 0x0000_0008;
pub const NDIS_PACKET_TYPE_PROMISCUOUS: u32 = 0x0000_0020;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NdisVersion {
	Ndis51,
	Ndis60,
	Ndis630,
	Ndis685,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NdisMediaState {
	Connected,
	Disconnected,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetBufferList {
	pub nbl_id: u64,
	pub adapter_handle: u32,
	pub flags: u32,
	pub ether_type: u16,
	pub payload: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct NdisMiniportAdapter {
	pub handle: u32,
	pub name: String,
	pub version: NdisVersion,
	pub mac: [u8; 6],
	pub mtu: u32,
	pub link_speed_100bps: u32,
	pub media_state: NdisMediaState,
	pub packet_filter: u32,
	pub tx_ok: u64,
	pub rx_ok: u64,
	pub custom_oids: BTreeMap<u32, Vec<u8>>,
	pub tx_ring: VecDeque<NetBufferList>,
	pub rx_ring: VecDeque<NetBufferList>,
}

#[derive(Debug, Clone)]
pub struct NdisProtocolBinding {
	pub handle: u32,
	pub name: String,
	pub version: NdisVersion,
	pub bound_adapters: Vec<u32>,
}

#[derive(Debug, Clone)]
pub struct NdisDriver {
	pub miniports: BTreeMap<u32, NdisMiniportAdapter>,
	pub protocols: BTreeMap<u32, NdisProtocolBinding>,
	next_handle: u32,
	next_nbl_id: u64,
}

impl Default for NdisDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl NdisDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\NDIS";
	pub const DEVICE_PATH: &'static str = r"\Device\NDIS";

	pub fn new() -> Self {
		let mut drv = Self {
			miniports: BTreeMap::new(),
			protocols: BTreeMap::new(),
			next_handle: 1,
			next_nbl_id: 1,
		};
		let _ = drv.ndis_m_register_miniport_driver(
			"vibeNet0",
			NdisVersion::Ndis630,
			[0x52, 0x54, 0x00, 0x12, 0x34, 0x56],
			1500,
			10_000_000, // 1 Gbps in 100 bps units
		);
		drv
	}

	/// Implements `NdisMRegisterMiniportDriver`.
	pub fn ndis_m_register_miniport_driver(
		&mut self,
		name: &str,
		version: NdisVersion,
		mac: [u8; 6],
		mtu: u32,
		link_speed_100bps: u32,
	) -> u32 {
		let handle = self.next_handle;
		self.next_handle += 1;
		self.miniports.insert(
			handle,
			NdisMiniportAdapter {
				handle,
				name: name.to_string(),
				version,
				mac,
				mtu,
				link_speed_100bps,
				media_state: NdisMediaState::Connected,
				packet_filter: NDIS_PACKET_TYPE_DIRECTED | NDIS_PACKET_TYPE_BROADCAST,
				tx_ok: 0,
				rx_ok: 0,
				custom_oids: BTreeMap::new(),
				tx_ring: VecDeque::new(),
				rx_ring: VecDeque::new(),
			},
		);
		handle
	}

	/// Implements `NdisRegisterProtocolDriver`.
	pub fn ndis_register_protocol_driver(&mut self, name: &str, version: NdisVersion) -> u32 {
		let handle = self.next_handle;
		self.next_handle += 1;
		let bound_adapters: Vec<u32> = self.miniports.keys().copied().collect();
		self.protocols.insert(
			handle,
			NdisProtocolBinding {
				handle,
				name: name.to_string(),
				version,
				bound_adapters,
			},
		);
		handle
	}

	pub fn query_oid(&self, adapter_handle: u32, oid: u32) -> Result<Vec<u8>, u32> {
		let adapter = self
			.miniports
			.get(&adapter_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		match oid {
			OID_GEN_MEDIA_SUPPORTED => Ok(0u32.to_le_bytes().to_vec()),
			OID_GEN_MAXIMUM_FRAME_SIZE => Ok(adapter.mtu.to_le_bytes().to_vec()),
			OID_GEN_LINK_SPEED => Ok(adapter.link_speed_100bps.to_le_bytes().to_vec()),
			OID_GEN_CURRENT_PACKET_FILTER => Ok(adapter.packet_filter.to_le_bytes().to_vec()),
			OID_GEN_MEDIA_CONNECT_STATUS => {
				let v: u32 = match adapter.media_state {
					NdisMediaState::Connected => 0,
					NdisMediaState::Disconnected => 1,
				};
				Ok(v.to_le_bytes().to_vec())
			}
			OID_GEN_XMIT_OK => Ok(adapter.tx_ok.to_le_bytes().to_vec()),
			OID_GEN_RCV_OK => Ok(adapter.rx_ok.to_le_bytes().to_vec()),
			OID_802_3_PERMANENT_ADDRESS | OID_802_3_CURRENT_ADDRESS => Ok(adapter.mac.to_vec()),
			_ => adapter
				.custom_oids
				.get(&oid)
				.cloned()
				.ok_or(STATUS_NOT_SUPPORTED),
		}
	}

	pub fn set_oid(&mut self, adapter_handle: u32, oid: u32, data: &[u8]) -> u32 {
		let Some(adapter) = self.miniports.get_mut(&adapter_handle) else {
			return STATUS_INVALID_HANDLE;
		};
		match oid {
			OID_GEN_CURRENT_PACKET_FILTER => {
				if data.len() < 4 {
					return STATUS_BUFFER_TOO_SMALL;
				}
				adapter.packet_filter = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
				STATUS_SUCCESS
			}
			OID_802_3_CURRENT_ADDRESS => {
				if data.len() < 6 {
					return STATUS_BUFFER_TOO_SMALL;
				}
				adapter.mac.copy_from_slice(&data[..6]);
				STATUS_SUCCESS
			}
			_ => {
				adapter.custom_oids.insert(oid, data.to_vec());
				STATUS_SUCCESS
			}
		}
	}

	/// Queues a `NET_BUFFER_LIST` on the adapter transmit ring (`NdisSendNetBufferLists`).
	pub fn send_net_buffer_list(
		&mut self,
		adapter_handle: u32,
		ether_type: u16,
		payload: Vec<u8>,
	) -> Result<u64, u32> {
		let adapter = self
			.miniports
			.get_mut(&adapter_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		let nbl_id = self.next_nbl_id;
		self.next_nbl_id += 1;
		adapter.tx_ok += 1;
		adapter.tx_ring.push_back(NetBufferList {
			nbl_id,
			adapter_handle,
			flags: 0,
			ether_type,
			payload,
		});
		Ok(nbl_id)
	}

	/// Indicates a received `NET_BUFFER_LIST` into the receive ring (`NdisMIndicateReceiveNetBufferLists`).
	pub fn indicate_receive_net_buffer_list(
		&mut self,
		adapter_handle: u32,
		ether_type: u16,
		payload: Vec<u8>,
	) -> Result<u64, u32> {
		let adapter = self
			.miniports
			.get_mut(&adapter_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		let nbl_id = self.next_nbl_id;
		self.next_nbl_id += 1;
		adapter.rx_ok += 1;
		adapter.rx_ring.push_back(NetBufferList {
			nbl_id,
			adapter_handle,
			flags: 1,
			ether_type,
			payload,
		});
		Ok(nbl_id)
	}

	pub fn pop_rx_nbl(&mut self, adapter_handle: u32) -> Option<NetBufferList> {
		self.miniports.get_mut(&adapter_handle)?.rx_ring.pop_front()
	}
}

// ============================================================================
// 2. tcpip.sys (IPv4/IPv6/TCP/UDP/ICMP, Routing, ARP, TCP State Machine)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum IpAddr {
	V4([u8; 4]),
	V6([u8; 16]),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum TransportProto {
	Icmp,
	Tcp,
	Udp,
	IcmpV6,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouteEntry {
	pub dest: [u8; 4],
	pub prefix_len: u8,
	pub gateway: [u8; 4],
	pub interface_index: u32,
	pub metric: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArpState {
	Incomplete,
	Reachable,
	Stale,
	Permanent,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArpEntry {
	pub ip: [u8; 4],
	pub mac: [u8; 6],
	pub state: ArpState,
	pub ttl_secs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TcpState {
	Closed,
	Listen,
	SynSent,
	SynReceived,
	Established,
	FinWait1,
	FinWait2,
	CloseWait,
	Closing,
	LastAck,
	TimeWait,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TcpEvent {
	PassiveOpen,
	ActiveOpen,
	RecvSyn,
	RecvSynAck,
	RecvAck,
	AppClose,
	RecvFin,
	Timeout2Msl,
	Reset,
}

#[derive(Debug, Clone)]
pub struct TcpControlBlock {
	pub tcb_id: u32,
	pub local_ip: IpAddr,
	pub local_port: u16,
	pub remote_ip: IpAddr,
	pub remote_port: u16,
	pub state: TcpState,
	pub snd_nxt: u32,
	pub rcv_nxt: u32,
	pub window_size: u16,
}

impl TcpControlBlock {
	pub fn transition(&mut self, event: TcpEvent) -> TcpState {
		self.state = match (self.state, event) {
			(_, TcpEvent::Reset) => TcpState::Closed,
			(TcpState::Closed, TcpEvent::PassiveOpen) => TcpState::Listen,
			(TcpState::Closed, TcpEvent::ActiveOpen) => {
				self.snd_nxt = self.snd_nxt.wrapping_add(1);
				TcpState::SynSent
			}
			(TcpState::Listen, TcpEvent::RecvSyn) => {
				self.rcv_nxt = self.rcv_nxt.wrapping_add(1);
				self.snd_nxt = self.snd_nxt.wrapping_add(1);
				TcpState::SynReceived
			}
			(TcpState::SynSent, TcpEvent::RecvSynAck) => {
				self.rcv_nxt = self.rcv_nxt.wrapping_add(1);
				TcpState::Established
			}
			(TcpState::SynReceived, TcpEvent::RecvAck) => TcpState::Established,
			(TcpState::Established, TcpEvent::AppClose) => {
				self.snd_nxt = self.snd_nxt.wrapping_add(1);
				TcpState::FinWait1
			}
			(TcpState::Established, TcpEvent::RecvFin) => {
				self.rcv_nxt = self.rcv_nxt.wrapping_add(1);
				TcpState::CloseWait
			}
			(TcpState::FinWait1, TcpEvent::RecvAck) => TcpState::FinWait2,
			(TcpState::FinWait1, TcpEvent::RecvFin) => TcpState::Closing,
			(TcpState::FinWait2, TcpEvent::RecvFin) => TcpState::TimeWait,
			(TcpState::Closing, TcpEvent::RecvAck) => TcpState::TimeWait,
			(TcpState::CloseWait, TcpEvent::AppClose) => TcpState::LastAck,
			(TcpState::LastAck, TcpEvent::RecvAck) => TcpState::Closed,
			(TcpState::TimeWait, TcpEvent::Timeout2Msl) => TcpState::Closed,
			(other, _) => other,
		};
		self.state
	}
}

#[derive(Debug, Clone)]
pub struct TcpipDriver {
	pub routes: Vec<RouteEntry>,
	pub arp_cache: BTreeMap<[u8; 4], ArpEntry>,
	pub tcp_bindings: BTreeMap<u16, u32>,
	pub udp_bindings: BTreeMap<u16, u32>,
	pub tcbs: BTreeMap<u32, TcpControlBlock>,
	pub icmp_echo_replies: u64,
	next_tcb_id: u32,
	next_ephemeral_port: u16,
}

impl Default for TcpipDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl TcpipDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Tcpip";
	pub const DEVICE_PATH: &'static str = r"\Device\Tcp";

	pub fn new() -> Self {
		let mut drv = Self {
			routes: Vec::new(),
			arp_cache: BTreeMap::new(),
			tcp_bindings: BTreeMap::new(),
			udp_bindings: BTreeMap::new(),
			tcbs: BTreeMap::new(),
			icmp_echo_replies: 0,
			next_tcb_id: 1,
			next_ephemeral_port: 49152,
		};
		drv.add_route([127, 0, 0, 0], 8, [0, 0, 0, 0], 1, 1);
		drv.add_route([10, 0, 2, 0], 24, [0, 0, 0, 0], 2, 10);
		drv.add_route([0, 0, 0, 0], 0, [10, 0, 2, 2], 2, 25);
		drv.arp_update([10, 0, 2, 2], [0x52, 0x55, 0x0A, 0x00, 0x02, 0x02], ArpState::Reachable, 300);
		drv
	}

	pub fn add_route(
		&mut self,
		dest: [u8; 4],
		prefix_len: u8,
		gateway: [u8; 4],
		interface_index: u32,
		metric: u32,
	) {
		self.routes.push(RouteEntry {
			dest,
			prefix_len: prefix_len.min(32),
			gateway,
			interface_index,
			metric,
		});
	}

	/// Longest-prefix match with lowest metric tiebreaker.
	pub fn lookup_route(&self, dst: [u8; 4]) -> Option<&RouteEntry> {
		let dst_u32 = u32::from_be_bytes(dst);
		self.routes
			.iter()
			.filter(|r| {
				if r.prefix_len == 0 {
					return true;
				}
				let mask = !0u32 << (32 - r.prefix_len);
				(dst_u32 & mask) == (u32::from_be_bytes(r.dest) & mask)
			})
			.max_by(|a, b| {
				a.prefix_len
					.cmp(&b.prefix_len)
					.then_with(|| b.metric.cmp(&a.metric))
			})
	}

	pub fn arp_update(&mut self, ip: [u8; 4], mac: [u8; 6], state: ArpState, ttl_secs: u32) {
		self.arp_cache.insert(
			ip,
			ArpEntry {
				ip,
				mac,
				state,
				ttl_secs,
			},
		);
	}

	pub fn arp_resolve(&self, ip: [u8; 4]) -> Option<[u8; 6]> {
		self.arp_cache.get(&ip).map(|e| e.mac)
	}

	pub fn bind_port(&mut self, proto: TransportProto, requested_port: u16, owner_id: u32) -> Result<u16, u32> {
		let table = match proto {
			TransportProto::Tcp => &mut self.tcp_bindings,
			TransportProto::Udp => &mut self.udp_bindings,
			_ => return Err(STATUS_NOT_SUPPORTED),
		};
		let port = if requested_port == 0 {
			let mut candidate = self.next_ephemeral_port;
			for _ in 0..16384 {
				if !table.contains_key(&candidate) {
					break;
				}
				candidate = if candidate == 65535 { 49152 } else { candidate + 1 };
			}
			self.next_ephemeral_port = if candidate == 65535 { 49152 } else { candidate + 1 };
			candidate
		} else {
			if table.contains_key(&requested_port) {
				return Err(STATUS_OBJECT_NAME_COLLISION);
			}
			requested_port
		};
		table.insert(port, owner_id);
		Ok(port)
	}

	pub fn create_tcb(&mut self, local_ip: IpAddr, local_port: u16, remote_ip: IpAddr, remote_port: u16) -> u32 {
		let id = self.next_tcb_id;
		self.next_tcb_id += 1;
		self.tcbs.insert(
			id,
			TcpControlBlock {
				tcb_id: id,
				local_ip,
				local_port,
				remote_ip,
				remote_port,
				state: TcpState::Closed,
				snd_nxt: 0x1000_0000u32.wrapping_add(id * 65536),
				rcv_nxt: 0,
				window_size: 65535,
			},
		);
		id
	}

	pub fn handle_icmp_echo(&mut self, identifier: u16, sequence: u16, payload: &[u8]) -> Vec<u8> {
		self.icmp_echo_replies += 1;
		let mut reply = Vec::with_capacity(8 + payload.len());
		reply.push(0); // Type 0: Echo Reply
		reply.push(0); // Code 0
		reply.extend_from_slice(&[0, 0]); // Checksum placeholder
		reply.extend_from_slice(&identifier.to_be_bytes());
		reply.extend_from_slice(&sequence.to_be_bytes());
		reply.extend_from_slice(payload);
		let csum = internet_checksum(&reply);
		reply[2] = (csum >> 8) as u8;
		reply[3] = (csum & 0xFF) as u8;
		reply
	}
}

// ============================================================================
// 3. afd.sys (Ancillary Function Driver for WinSock: \Device\Afd)
// ============================================================================

pub const IOCTL_AFD_BIND: u32 = 0x0001_2003;
pub const IOCTL_AFD_CONNECT: u32 = 0x0001_2007;
pub const IOCTL_AFD_START_LISTEN: u32 = 0x0001_200B;
pub const IOCTL_AFD_RECV: u32 = 0x0001_2017;
pub const IOCTL_AFD_SEND: u32 = 0x0001_201F;
pub const IOCTL_AFD_POLL: u32 = 0x0001_2024;

pub const AFD_POLL_RECEIVE: u32 = 0x0001;
pub const AFD_POLL_SEND: u32 = 0x0004;
pub const AFD_POLL_ACCEPT: u32 = 0x0008;
pub const AFD_POLL_CONNECT: u32 = 0x0010;
pub const AFD_POLL_DISCONNECT: u32 = 0x0020;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfdEndpointState {
	Open,
	Bound,
	Listening,
	Connected,
	Closed,
}

#[derive(Debug, Clone)]
pub struct AfdEndpoint {
	pub handle: u32,
	pub proto: TransportProto,
	pub state: AfdEndpointState,
	pub local_addr: Option<(IpAddr, u16)>,
	pub remote_addr: Option<(IpAddr, u16)>,
	pub send_buf: VecDeque<u8>,
	pub recv_buf: VecDeque<u8>,
}

#[derive(Debug, Clone)]
pub struct AfdDriver {
	pub endpoints: BTreeMap<u32, AfdEndpoint>,
	next_handle: u32,
}

impl Default for AfdDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl AfdDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\AFD";
	pub const DEVICE_PATH: &'static str = r"\Device\Afd";

	pub fn new() -> Self {
		Self {
			endpoints: BTreeMap::new(),
			next_handle: 1,
		}
	}

	pub fn open_endpoint(&mut self, proto: TransportProto) -> u32 {
		let handle = self.next_handle;
		self.next_handle += 1;
		self.endpoints.insert(
			handle,
			AfdEndpoint {
				handle,
				proto,
				state: AfdEndpointState::Open,
				local_addr: None,
				remote_addr: None,
				send_buf: VecDeque::new(),
				recv_buf: VecDeque::new(),
			},
		);
		handle
	}

	pub fn afd_bind(&mut self, handle: u32, addr: IpAddr, port: u16) -> u32 {
		let Some(ep) = self.endpoints.get_mut(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		ep.local_addr = Some((addr, port));
		ep.state = AfdEndpointState::Bound;
		STATUS_SUCCESS
	}

	pub fn afd_connect(&mut self, handle: u32, addr: IpAddr, port: u16) -> u32 {
		let Some(ep) = self.endpoints.get_mut(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		ep.remote_addr = Some((addr, port));
		ep.state = AfdEndpointState::Connected;
		STATUS_SUCCESS
	}

	pub fn afd_send(&mut self, handle: u32, data: &[u8]) -> Result<usize, u32> {
		let ep = self.endpoints.get_mut(&handle).ok_or(STATUS_INVALID_HANDLE)?;
		if ep.state != AfdEndpointState::Connected && ep.proto == TransportProto::Tcp {
			return Err(STATUS_INVALID_PARAMETER);
		}
		ep.send_buf.extend(data.iter().copied());
		Ok(data.len())
	}

	pub fn inject_recv_data(&mut self, handle: u32, data: &[u8]) -> u32 {
		let Some(ep) = self.endpoints.get_mut(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		ep.recv_buf.extend(data.iter().copied());
		STATUS_SUCCESS
	}

	pub fn afd_recv(&mut self, handle: u32, max_len: usize) -> Result<Vec<u8>, u32> {
		let ep = self.endpoints.get_mut(&handle).ok_or(STATUS_INVALID_HANDLE)?;
		let count = max_len.min(ep.recv_buf.len());
		let mut out = Vec::with_capacity(count);
		for _ in 0..count {
			if let Some(b) = ep.recv_buf.pop_front() {
				out.push(b);
			}
		}
		Ok(out)
	}

	pub fn afd_poll(&self, handle: u32, requested_events: u32) -> Result<u32, u32> {
		let ep = self.endpoints.get(&handle).ok_or(STATUS_INVALID_HANDLE)?;
		let mut ready = 0u32;
		if (requested_events & AFD_POLL_RECEIVE) != 0 && !ep.recv_buf.is_empty() {
			ready |= AFD_POLL_RECEIVE;
		}
		if (requested_events & AFD_POLL_SEND) != 0 && ep.state == AfdEndpointState::Connected {
			ready |= AFD_POLL_SEND;
		}
		if (requested_events & AFD_POLL_CONNECT) != 0 && ep.state == AfdEndpointState::Connected {
			ready |= AFD_POLL_CONNECT;
		}
		if (requested_events & AFD_POLL_DISCONNECT) != 0 && ep.state == AfdEndpointState::Closed {
			ready |= AFD_POLL_DISCONNECT;
		}
		Ok(ready)
	}

	pub fn dispatch_ioctl(&mut self, ioctl: u32, handle: u32, payload: &[u8]) -> Result<Vec<u8>, u32> {
		match ioctl {
			IOCTL_AFD_BIND => {
				if payload.len() < 6 {
					return Err(STATUS_BUFFER_TOO_SMALL);
				}
				let ip = IpAddr::V4([payload[0], payload[1], payload[2], payload[3]]);
				let port = u16::from_le_bytes([payload[4], payload[5]]);
				let st = self.afd_bind(handle, ip, port);
				if st == STATUS_SUCCESS { Ok(Vec::new()) } else { Err(st) }
			}
			IOCTL_AFD_CONNECT => {
				if payload.len() < 6 {
					return Err(STATUS_BUFFER_TOO_SMALL);
				}
				let ip = IpAddr::V4([payload[0], payload[1], payload[2], payload[3]]);
				let port = u16::from_le_bytes([payload[4], payload[5]]);
				let st = self.afd_connect(handle, ip, port);
				if st == STATUS_SUCCESS { Ok(Vec::new()) } else { Err(st) }
			}
			IOCTL_AFD_SEND => {
				let n = self.afd_send(handle, payload)?;
				Ok((n as u32).to_le_bytes().to_vec())
			}
			IOCTL_AFD_RECV => {
				let max_len = if payload.len() >= 4 {
					u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]) as usize
				} else {
					4096
				};
				self.afd_recv(handle, max_len)
			}
			IOCTL_AFD_POLL => {
				let mask = if payload.len() >= 4 {
					u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]])
				} else {
					AFD_POLL_RECEIVE | AFD_POLL_SEND
				};
				let ready = self.afd_poll(handle, mask)?;
				Ok(ready.to_le_bytes().to_vec())
			}
			_ => Err(STATUS_NOT_SUPPORTED),
		}
	}
}

// ============================================================================
// 4. netbt.sys (NetBIOS over TCP/IP: Name Table, Sessions, Datagrams)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetBiosNameEntry {
	pub name: [u8; 16],
	pub ip: [u8; 4],
	pub is_group: bool,
}

#[derive(Debug, Clone)]
pub struct NetbtSession {
	pub session_id: u32,
	pub local_name: [u8; 16],
	pub remote_name: [u8; 16],
	pub remote_ip: [u8; 4],
	pub established: bool,
	pub rx_queue: VecDeque<Vec<u8>>,
}

#[derive(Debug, Clone)]
pub struct NetbtDatagram {
	pub src_name: [u8; 16],
	pub dst_name: [u8; 16],
	pub payload: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct NetbtDriver {
	pub device_name: String,
	pub name_table: Vec<NetBiosNameEntry>,
	pub sessions: BTreeMap<u32, NetbtSession>,
	pub datagrams: VecDeque<NetbtDatagram>,
	next_session_id: u32,
}

impl Default for NetbtDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl NetbtDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\NetBT";
	pub const DEVICE_PATH: &'static str = r"\Device\NetBT_Tcpip_{00000001}";

	pub fn new() -> Self {
		let mut drv = Self {
			device_name: Self::DEVICE_PATH.to_string(),
			name_table: Vec::new(),
			sessions: BTreeMap::new(),
			datagrams: VecDeque::new(),
			next_session_id: 1,
		};
		let _ = drv.register_name("VIBEOS", 0x00, [10, 0, 2, 15], false);
		let _ = drv.register_name("VIBEOS", 0x20, [10, 0, 2, 15], false);
		let _ = drv.register_name("WORKGROUP", 0x00, [10, 0, 2, 15], true);
		drv
	}

	pub fn encode_netbios_name(label: &str, suffix: u8) -> [u8; 16] {
		let mut out = [b' '; 16];
		for (i, b) in label.bytes().take(15).enumerate() {
			out[i] = b.to_ascii_uppercase();
		}
		out[15] = suffix;
		out
	}

	pub fn register_name(&mut self, label: &str, suffix: u8, ip: [u8; 4], is_group: bool) -> u32 {
		let encoded = Self::encode_netbios_name(label, suffix);
		if !is_group && self.name_table.iter().any(|n| n.name == encoded && !n.is_group) {
			return STATUS_OBJECT_NAME_COLLISION;
		}
		self.name_table.push(NetBiosNameEntry {
			name: encoded,
			ip,
			is_group,
		});
		STATUS_SUCCESS
	}

	pub fn resolve_name(&self, label: &str, suffix: u8) -> Option<[u8; 4]> {
		let encoded = Self::encode_netbios_name(label, suffix);
		self.name_table.iter().find(|n| n.name == encoded).map(|n| n.ip)
	}

	pub fn open_session(&mut self, local_label: &str, remote_label: &str, remote_ip: [u8; 4]) -> u32 {
		let id = self.next_session_id;
		self.next_session_id += 1;
		self.sessions.insert(
			id,
			NetbtSession {
				session_id: id,
				local_name: Self::encode_netbios_name(local_label, 0x00),
				remote_name: Self::encode_netbios_name(remote_label, 0x20),
				remote_ip,
				established: true,
				rx_queue: VecDeque::new(),
			},
		);
		id
	}

	pub fn send_datagram(&mut self, src_label: &str, dst_label: &str, payload: Vec<u8>) {
		self.datagrams.push_back(NetbtDatagram {
			src_name: Self::encode_netbios_name(src_label, 0x00),
			dst_name: Self::encode_netbios_name(dst_label, 0x00),
			payload,
		});
	}
}

// ============================================================================
// 5. netio.sys (NSI Module Provider, WSK Registration, Framing Helpers)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NsiModuleProvider {
	pub module_id: u32,
	pub name: String,
	pub parameters: BTreeMap<u32, Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WskClientRegistration {
	pub registration_id: u32,
	pub client_name: String,
	pub version_major: u16,
	pub version_minor: u16,
	pub provider_captured: bool,
}

#[derive(Debug, Clone)]
pub struct NetioDriver {
	pub nsi_providers: BTreeMap<u32, NsiModuleProvider>,
	pub wsk_clients: BTreeMap<u32, WskClientRegistration>,
	next_wsk_id: u32,
}

impl Default for NetioDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl NetioDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\NetIO";
	pub const DEVICE_PATH: &'static str = r"\Device\Nsi";

	pub fn new() -> Self {
		let mut drv = Self {
			nsi_providers: BTreeMap::new(),
			wsk_clients: BTreeMap::new(),
			next_wsk_id: 1,
		};
		drv.register_nsi_provider(1, "NPI_MS_IPV4_MODULEID");
		drv.register_nsi_provider(2, "NPI_MS_TCP_MODULEID");
		drv.register_nsi_provider(3, "NPI_MS_UDP_MODULEID");
		drv
	}

	pub fn register_nsi_provider(&mut self, module_id: u32, name: &str) {
		self.nsi_providers.insert(
			module_id,
			NsiModuleProvider {
				module_id,
				name: name.to_string(),
				parameters: BTreeMap::new(),
			},
		);
	}

	pub fn nsi_set_parameter(&mut self, module_id: u32, key: u32, val: Vec<u8>) -> u32 {
		let Some(prov) = self.nsi_providers.get_mut(&module_id) else {
			return STATUS_NOT_FOUND;
		};
		prov.parameters.insert(key, val);
		STATUS_SUCCESS
	}

	pub fn nsi_get_parameter(&self, module_id: u32, key: u32) -> Option<&[u8]> {
		self.nsi_providers.get(&module_id)?.parameters.get(&key).map(|v| v.as_slice())
	}

	/// Implements `WskRegister`.
	pub fn wsk_register(&mut self, client_name: &str, version_major: u16, version_minor: u16) -> u32 {
		let id = self.next_wsk_id;
		self.next_wsk_id += 1;
		self.wsk_clients.insert(
			id,
			WskClientRegistration {
				registration_id: id,
				client_name: client_name.to_string(),
				version_major,
				version_minor,
				provider_captured: false,
			},
		);
		id
	}

	/// Implements `WskCaptureProviderNPI`.
	pub fn wsk_capture_provider_npi(&mut self, registration_id: u32) -> u32 {
		let Some(reg) = self.wsk_clients.get_mut(&registration_id) else {
			return STATUS_INVALID_HANDLE;
		};
		reg.provider_captured = true;
		STATUS_SUCCESS
	}

	/// Implements `WskDeregister`.
	pub fn wsk_deregister(&mut self, registration_id: u32) -> u32 {
		if self.wsk_clients.remove(&registration_id).is_some() {
			STATUS_SUCCESS
		} else {
			STATUS_INVALID_HANDLE
		}
	}

	/// Builds a minimal IPv4 + UDP frame with valid IPv4 header checksum.
	pub fn build_ipv4_udp_frame(
		src_ip: [u8; 4],
		dst_ip: [u8; 4],
		src_port: u16,
		dst_port: u16,
		payload: &[u8],
	) -> Vec<u8> {
		let udp_len = (8 + payload.len()) as u16;
		let total_len = 20u16 + udp_len;
		let mut frame = Vec::with_capacity(total_len as usize);
		frame.push(0x45); // Version 4, IHL 5
		frame.push(0x00); // DSCP/ECN
		frame.extend_from_slice(&total_len.to_be_bytes());
		frame.extend_from_slice(&[0x00, 0x01, 0x40, 0x00]); // ID=1, DF
		frame.push(64); // TTL
		frame.push(17); // UDP
		frame.extend_from_slice(&[0x00, 0x00]); // Checksum placeholder
		frame.extend_from_slice(&src_ip);
		frame.extend_from_slice(&dst_ip);
		let csum = internet_checksum(&frame[..20]);
		frame[10] = (csum >> 8) as u8;
		frame[11] = (csum & 0xFF) as u8;
		frame.extend_from_slice(&src_port.to_be_bytes());
		frame.extend_from_slice(&dst_port.to_be_bytes());
		frame.extend_from_slice(&udp_len.to_be_bytes());
		frame.extend_from_slice(&[0x00, 0x00]); // Optional UDP checksum
		frame.extend_from_slice(payload);
		frame
	}
}

pub fn internet_checksum(data: &[u8]) -> u16 {
	let mut sum: u32 = 0;
	let mut i = 0;
	while i + 1 < data.len() {
		sum += u16::from_be_bytes([data[i], data[i + 1]]) as u32;
		i += 2;
	}
	if i < data.len() {
		sum += (data[i] as u32) << 8;
	}
	while (sum >> 16) != 0 {
		sum = (sum & 0xFFFF) + (sum >> 16);
	}
	!(sum as u16)
}

// ============================================================================
// 6. fwpkclnt.sys (Windows Filtering Platform Kernel Callout API)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum FwpLayer {
	InboundIpPacketV4,
	OutboundIpPacketV4,
	AleAuthConnectV4,
	AleAuthRecvAcceptV4,
	StreamV4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FwpAction {
	Permit,
	Block,
	CalloutInspect,
	CalloutTerminating,
}

#[derive(Debug, Clone)]
pub struct FwpCallout {
	pub callout_id: u32,
	pub callout_key: u128,
	pub layer: FwpLayer,
	pub default_action: FwpAction,
	pub invocations: u64,
}

#[derive(Debug, Clone)]
pub struct FwpFilter {
	pub filter_id: u64,
	pub layer: FwpLayer,
	pub weight: u64,
	pub match_remote_port: Option<u16>,
	pub action: FwpAction,
	pub callout_id: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct FwpInjectionHandle {
	pub handle: u32,
	pub address_family: u16,
	pub injected_packets: u64,
}

#[derive(Debug, Clone)]
pub struct FwpkClntDriver {
	pub callouts: BTreeMap<u32, FwpCallout>,
	pub filters: Vec<FwpFilter>,
	pub injection_handles: BTreeMap<u32, FwpInjectionHandle>,
	next_callout_id: u32,
	next_filter_id: u64,
	next_inj_handle: u32,
}

impl Default for FwpkClntDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl FwpkClntDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\fwpkclnt";
	pub const DEVICE_PATH: &'static str = r"\Device\WFP";

	pub fn new() -> Self {
		Self {
			callouts: BTreeMap::new(),
			filters: Vec::new(),
			injection_handles: BTreeMap::new(),
			next_callout_id: 1,
			next_filter_id: 1,
			next_inj_handle: 1,
		}
	}

	/// Implements `FwpsCalloutRegister`.
	pub fn fwps_callout_register(
		&mut self,
		callout_key: u128,
		layer: FwpLayer,
		default_action: FwpAction,
	) -> u32 {
		let id = self.next_callout_id;
		self.next_callout_id += 1;
		self.callouts.insert(
			id,
			FwpCallout {
				callout_id: id,
				callout_key,
				layer,
				default_action,
				invocations: 0,
			},
		);
		id
	}

	/// Implements `FwpsInjectionHandleCreate`.
	pub fn fwps_injection_handle_create(&mut self, address_family: u16) -> u32 {
		let handle = self.next_inj_handle;
		self.next_inj_handle += 1;
		self.injection_handles.insert(
			handle,
			FwpInjectionHandle {
				handle,
				address_family,
				injected_packets: 0,
			},
		);
		handle
	}

	pub fn add_filter(
		&mut self,
		layer: FwpLayer,
		weight: u64,
		match_remote_port: Option<u16>,
		action: FwpAction,
		callout_id: Option<u32>,
	) -> u64 {
		let id = self.next_filter_id;
		self.next_filter_id += 1;
		self.filters.push(FwpFilter {
			filter_id: id,
			layer,
			weight,
			match_remote_port,
			action,
			callout_id,
		});
		// Sort highest weight first for deterministic WFP evaluation.
		self.filters.sort_by(|a, b| b.weight.cmp(&a.weight));
		id
	}

	pub fn evaluate_layer(&mut self, layer: FwpLayer, remote_port: u16) -> FwpAction {
		for f in &self.filters {
			if f.layer != layer {
				continue;
			}
			if let Some(p) = f.match_remote_port {
				if p != remote_port {
					continue;
				}
			}
			if let Some(cid) = f.callout_id {
				if let Some(c) = self.callouts.get_mut(&cid) {
					c.invocations += 1;
					if f.action == FwpAction::CalloutTerminating {
						return c.default_action;
					}
				}
			}
			if f.action != FwpAction::CalloutInspect {
				return f.action;
			}
		}
		FwpAction::Permit
	}
}

// ============================================================================
// 7. wfplwfs.sys (WFP Lightweight Filter Driver: NDIS LWF Hook)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LwfPacketVerdict {
	Permit,
	Block,
	DropMalformed,
}

#[derive(Debug, Clone)]
pub struct WfpLwfsDriver {
	pub attached_adapters: Vec<u32>,
	pub blocked_ports: Vec<u16>,
	pub inspected_packets: u64,
	pub permitted_packets: u64,
	pub blocked_packets: u64,
}

impl Default for WfpLwfsDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl WfpLwfsDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\WFPLWFS";
	pub const DEVICE_PATH: &'static str = r"\Device\WfpLwfs";

	pub fn new() -> Self {
		Self {
			attached_adapters: vec![1],
			blocked_ports: Vec::new(),
			inspected_packets: 0,
			permitted_packets: 0,
			blocked_packets: 0,
		}
	}

	pub fn attach_adapter(&mut self, adapter_handle: u32) {
		if !self.attached_adapters.contains(&adapter_handle) {
			self.attached_adapters.push(adapter_handle);
		}
	}

	pub fn block_port(&mut self, port: u16) {
		if !self.blocked_ports.contains(&port) {
			self.blocked_ports.push(port);
		}
	}

	pub fn inspect_packet(
		&mut self,
		fwp: &mut FwpkClntDriver,
		layer: FwpLayer,
		remote_port: u16,
		packet_len: usize,
	) -> LwfPacketVerdict {
		self.inspected_packets += 1;
		if packet_len == 0 {
			self.blocked_packets += 1;
			return LwfPacketVerdict::DropMalformed;
		}
		if self.blocked_ports.contains(&remote_port) {
			self.blocked_packets += 1;
			return LwfPacketVerdict::Block;
		}
		match fwp.evaluate_layer(layer, remote_port) {
			FwpAction::Block => {
				self.blocked_packets += 1;
				LwfPacketVerdict::Block
			}
			_ => {
				self.permitted_packets += 1;
				LwfPacketVerdict::Permit
			}
		}
	}
}

// ============================================================================
// 8. http.sys (Kernel HTTP/1.1 & HTTP/2 Listener, URL Group, Response Cache)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HttpVersion {
	Http11,
	Http2,
}

#[derive(Debug, Clone)]
pub struct HttpUrlGroup {
	pub group_id: u64,
	pub queue_id: u64,
	pub prefixes: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct HttpRequest {
	pub request_id: u64,
	pub version: HttpVersion,
	pub method: String,
	pub url: String,
	pub body: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct HttpCacheEntry {
	pub url: String,
	pub status_code: u16,
	pub content_type: String,
	pub body: Vec<u8>,
	pub hits: u64,
}

#[derive(Debug, Clone)]
pub struct HttpSysDriver {
	pub url_groups: BTreeMap<u64, HttpUrlGroup>,
	pub request_queues: BTreeMap<u64, VecDeque<HttpRequest>>,
	pub response_cache: BTreeMap<String, HttpCacheEntry>,
	next_id: u64,
}

impl Default for HttpSysDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl HttpSysDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\HTTP";
	pub const DEVICE_PATH: &'static str = r"\Device\Http\ReqQueue";

	pub fn new() -> Self {
		Self {
			url_groups: BTreeMap::new(),
			request_queues: BTreeMap::new(),
			response_cache: BTreeMap::new(),
			next_id: 1,
		}
	}

	pub fn create_request_queue(&mut self) -> u64 {
		let id = self.next_id;
		self.next_id += 1;
		self.request_queues.insert(id, VecDeque::new());
		id
	}

	pub fn create_url_group(&mut self, queue_id: u64) -> Result<u64, u32> {
		if !self.request_queues.contains_key(&queue_id) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let id = self.next_id;
		self.next_id += 1;
		self.url_groups.insert(
			id,
			HttpUrlGroup {
				group_id: id,
				queue_id,
				prefixes: Vec::new(),
			},
		);
		Ok(id)
	}

	pub fn add_url_to_group(&mut self, group_id: u64, prefix: &str) -> u32 {
		let Some(grp) = self.url_groups.get_mut(&group_id) else {
			return STATUS_INVALID_HANDLE;
		};
		grp.prefixes.push(prefix.to_string());
		STATUS_SUCCESS
	}

	pub fn cache_response(&mut self, url: &str, status_code: u16, content_type: &str, body: Vec<u8>) {
		self.response_cache.insert(
			url.to_string(),
			HttpCacheEntry {
				url: url.to_string(),
				status_code,
				content_type: content_type.to_string(),
				body,
				hits: 0,
			},
		);
	}

	/// Routes an incoming HTTP/1.1 or HTTP/2 request. Returns cached response if present,
	/// otherwise enqueues onto the matching URL group's request queue.
	pub fn handle_incoming_request(
		&mut self,
		version: HttpVersion,
		method: &str,
		url: &str,
		body: Vec<u8>,
	) -> Result<Option<HttpCacheEntry>, u32> {
		if method.eq_ignore_ascii_case("GET") {
			if let Some(entry) = self.response_cache.get_mut(url) {
				entry.hits += 1;
				return Ok(Some(entry.clone()));
			}
		}
		let matched_queue = self
			.url_groups
			.values()
			.find(|g| g.prefixes.iter().any(|p| url.starts_with(p.as_str())))
			.map(|g| g.queue_id)
			.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		let req_id = self.next_id;
		self.next_id += 1;
		let queue = self
			.request_queues
			.get_mut(&matched_queue)
			.ok_or(STATUS_INVALID_HANDLE)?;
		queue.push_back(HttpRequest {
			request_id: req_id,
			version,
			method: method.to_string(),
			url: url.to_string(),
			body,
		});
		Ok(None)
	}

	pub fn pop_request(&mut self, queue_id: u64) -> Option<HttpRequest> {
		self.request_queues.get_mut(&queue_id)?.pop_front()
	}
}

// ============================================================================
// 9. srv2.sys (SMB 2/3 Kernel File Server)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Smb2Dialect {
	Smb202 = 0x0202,
	Smb210 = 0x0210,
	Smb300 = 0x0300,
	Smb302 = 0x0302,
	Smb311 = 0x0311,
}

#[derive(Debug, Clone)]
pub struct Smb2Session {
	pub session_id: u64,
	pub username: String,
	pub dialect: Smb2Dialect,
	pub signing_required: bool,
}

#[derive(Debug, Clone)]
pub struct Smb2TreeConnect {
	pub tree_id: u32,
	pub session_id: u64,
	pub share_name: String,
}

#[derive(Debug, Clone)]
pub struct Srv2Driver {
	pub supported_dialects: Vec<Smb2Dialect>,
	pub shares: BTreeMap<String, String>,
	pub sessions: BTreeMap<u64, Smb2Session>,
	pub trees: BTreeMap<u32, Smb2TreeConnect>,
	next_session_id: u64,
	next_tree_id: u32,
}

impl Default for Srv2Driver {
	fn default() -> Self {
		Self::new()
	}
}

impl Srv2Driver {
	pub const DRIVER_PATH: &'static str = r"\Driver\srv2";
	pub const DEVICE_PATH: &'static str = r"\Device\Srv2";

	pub fn new() -> Self {
		let mut shares = BTreeMap::new();
		shares.insert("IPC$".to_string(), r"\Device\NamedPipe".to_string());
		shares.insert("C$".to_string(), r"\??\C:\".to_string());
		Self {
			supported_dialects: vec![
				Smb2Dialect::Smb202,
				Smb2Dialect::Smb210,
				Smb2Dialect::Smb300,
				Smb2Dialect::Smb302,
				Smb2Dialect::Smb311,
			],
			shares,
			sessions: BTreeMap::new(),
			trees: BTreeMap::new(),
			next_session_id: 0x0001_0000_0001,
			next_tree_id: 1,
		}
	}

	pub fn negotiate(&self, client_dialects: &[Smb2Dialect]) -> Result<Smb2Dialect, u32> {
		client_dialects
			.iter()
			.copied()
			.filter(|d| self.supported_dialects.contains(d))
			.max()
			.ok_or(STATUS_NOT_SUPPORTED)
	}

	pub fn session_setup(&mut self, username: &str, dialect: Smb2Dialect) -> u64 {
		let id = self.next_session_id;
		self.next_session_id += 1;
		self.sessions.insert(
			id,
			Smb2Session {
				session_id: id,
				username: username.to_string(),
				dialect,
				signing_required: dialect >= Smb2Dialect::Smb300,
			},
		);
		id
	}

	pub fn tree_connect(&mut self, session_id: u64, share_name: &str) -> Result<u32, u32> {
		if !self.sessions.contains_key(&session_id) {
			return Err(STATUS_ACCESS_DENIED);
		}
		if !self.shares.contains_key(share_name) {
			return Err(STATUS_OBJECT_NAME_NOT_FOUND);
		}
		let tree_id = self.next_tree_id;
		self.next_tree_id += 1;
		self.trees.insert(
			tree_id,
			Smb2TreeConnect {
				tree_id,
				session_id,
				share_name: share_name.to_string(),
			},
		);
		Ok(tree_id)
	}
}

// ============================================================================
// 10. mrxsmb.sys (SMB Mini-Redirector Client: UNC Mount, Oplock/Lease)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmbOplockLevel {
	None,
	Level2,
	Exclusive,
	Batch,
	Lease,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SmbLeaseState {
	pub read_caching: bool,
	pub handle_caching: bool,
	pub write_caching: bool,
}

#[derive(Debug, Clone)]
pub struct SmbMount {
	pub mount_id: u32,
	pub unc_path: String,
	pub dialect: Smb2Dialect,
	pub connected: bool,
}

#[derive(Debug, Clone)]
pub struct SmbOpenLease {
	pub file_id: u64,
	pub mount_id: u32,
	pub relative_path: String,
	pub oplock: SmbOplockLevel,
	pub lease: SmbLeaseState,
	pub break_pending: bool,
}

#[derive(Debug, Clone)]
pub struct MrxSmbDriver {
	pub mounts: BTreeMap<u32, SmbMount>,
	pub leases: BTreeMap<u64, SmbOpenLease>,
	next_mount_id: u32,
	next_file_id: u64,
}

impl Default for MrxSmbDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl MrxSmbDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\mrxsmb";
	pub const DEVICE_PATH: &'static str = r"\Device\LanmanRedirector";

	pub fn new() -> Self {
		Self {
			mounts: BTreeMap::new(),
			leases: BTreeMap::new(),
			next_mount_id: 1,
			next_file_id: 1,
		}
	}

	pub fn mount_unc(&mut self, unc_path: &str, dialect: Smb2Dialect) -> Result<u32, u32> {
		if !unc_path.starts_with(r"\\") {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let id = self.next_mount_id;
		self.next_mount_id += 1;
		self.mounts.insert(
			id,
			SmbMount {
				mount_id: id,
				unc_path: unc_path.to_string(),
				dialect,
				connected: true,
			},
		);
		Ok(id)
	}

	pub fn acquire_lease(
		&mut self,
		mount_id: u32,
		relative_path: &str,
		lease: SmbLeaseState,
	) -> Result<u64, u32> {
		if !self.mounts.contains_key(&mount_id) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let file_id = self.next_file_id;
		self.next_file_id += 1;
		self.leases.insert(
			file_id,
			SmbOpenLease {
				file_id,
				mount_id,
				relative_path: relative_path.to_string(),
				oplock: SmbOplockLevel::Lease,
				lease,
				break_pending: false,
			},
		);
		Ok(file_id)
	}

	pub fn break_lease(&mut self, file_id: u64, new_lease: SmbLeaseState) -> u32 {
		let Some(entry) = self.leases.get_mut(&file_id) else {
			return STATUS_INVALID_HANDLE;
		};
		entry.lease = new_lease;
		entry.break_pending = true;
		STATUS_SUCCESS
	}
}

// ============================================================================
// 11. rdbss.sys (Redirected Drive Buffering Subsystem: RxRegisterMinirdr, FCB/SRV_OPEN)
// ============================================================================

#[derive(Debug, Clone)]
pub struct MinirdrRegistration {
	pub minirdr_id: u32,
	pub device_name: String,
	pub controls: u32,
}

#[derive(Debug, Clone)]
pub struct FcbEntry {
	pub fcb_id: u64,
	pub path: String,
	pub ref_count: u32,
	pub file_size: u64,
	pub buffering_state: u32,
}

#[derive(Debug, Clone)]
pub struct SrvOpenEntry {
	pub srv_open_id: u64,
	pub fcb_id: u64,
	pub desired_access: u32,
	pub open_count: u32,
}

#[derive(Debug, Clone)]
pub struct RdbssDriver {
	pub minirdrs: BTreeMap<u32, MinirdrRegistration>,
	pub fcb_cache: BTreeMap<String, FcbEntry>,
	pub srv_opens: BTreeMap<u64, SrvOpenEntry>,
	next_minirdr_id: u32,
	next_fcb_id: u64,
	next_srv_open_id: u64,
}

impl Default for RdbssDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl RdbssDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\rdbss";
	pub const DEVICE_PATH: &'static str = r"\Device\Rdbss";

	pub fn new() -> Self {
		let mut drv = Self {
			minirdrs: BTreeMap::new(),
			fcb_cache: BTreeMap::new(),
			srv_opens: BTreeMap::new(),
			next_minirdr_id: 1,
			next_fcb_id: 1,
			next_srv_open_id: 1,
		};
		let _ = drv.rx_register_minirdr(r"\Device\LanmanRedirector", 0x0001);
		drv
	}

	/// Implements `RxRegisterMinirdr`.
	pub fn rx_register_minirdr(&mut self, device_name: &str, controls: u32) -> u32 {
		let id = self.next_minirdr_id;
		self.next_minirdr_id += 1;
		self.minirdrs.insert(
			id,
			MinirdrRegistration {
				minirdr_id: id,
				device_name: device_name.to_string(),
				controls,
			},
		);
		id
	}

	pub fn open_or_create_fcb_srv_open(
		&mut self,
		path: &str,
		desired_access: u32,
		file_size: u64,
	) -> (u64, u64) {
		let fcb_id = if let Some(existing) = self.fcb_cache.get_mut(path) {
			existing.ref_count += 1;
			existing.fcb_id
		} else {
			let id = self.next_fcb_id;
			self.next_fcb_id += 1;
			self.fcb_cache.insert(
				path.to_string(),
				FcbEntry {
					fcb_id: id,
					path: path.to_string(),
					ref_count: 1,
					file_size,
					buffering_state: 0x07, // R/W/H buffering enabled
				},
			);
			id
		};
		let srv_open_id = self.next_srv_open_id;
		self.next_srv_open_id += 1;
		self.srv_opens.insert(
			srv_open_id,
			SrvOpenEntry {
				srv_open_id,
				fcb_id,
				desired_access,
				open_count: 1,
			},
		);
		(fcb_id, srv_open_id)
	}

	pub fn close_srv_open(&mut self, srv_open_id: u64) -> u32 {
		let Some(so) = self.srv_opens.remove(&srv_open_id) else {
			return STATUS_INVALID_HANDLE;
		};
		if let Some(fcb) = self.fcb_cache.values_mut().find(|f| f.fcb_id == so.fcb_id) {
			fcb.ref_count = fcb.ref_count.saturating_sub(1);
		}
		STATUS_SUCCESS
	}

	pub fn summary_line(&self) -> String {
		format!(
			"rdbss: minirdrs={} fcbs={} srv_opens={}",
			self.minirdrs.len(),
			self.fcb_cache.len(),
			self.srv_opens.len()
		)
	}
}

/// Combined state for the 11 networking kernel drivers.
#[derive(Debug, Clone)]
pub struct NetStackDrivers {
	pub ndis: NdisDriver,
	pub tcpip: TcpipDriver,
	pub afd: AfdDriver,
	pub netbt: NetbtDriver,
	pub netio: NetioDriver,
	pub fwpkclnt: FwpkClntDriver,
	pub wfplwfs: WfpLwfsDriver,
	pub http: HttpSysDriver,
	pub srv2: Srv2Driver,
	pub mrxsmb: MrxSmbDriver,
	pub rdbss: RdbssDriver,
}

impl Default for NetStackDrivers {
	fn default() -> Self {
		Self::new()
	}
}

impl NetStackDrivers {
	pub fn new() -> Self {
		let _ = (STATUS_PENDING, STATUS_INSUFFICIENT_RESOURCES);
		Self {
			ndis: NdisDriver::new(),
			tcpip: TcpipDriver::new(),
			afd: AfdDriver::new(),
			netbt: NetbtDriver::new(),
			netio: NetioDriver::new(),
			fwpkclnt: FwpkClntDriver::new(),
			wfplwfs: WfpLwfsDriver::new(),
			http: HttpSysDriver::new(),
			srv2: Srv2Driver::new(),
			mrxsmb: MrxSmbDriver::new(),
			rdbss: RdbssDriver::new(),
		}
	}
}
