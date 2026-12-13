//! Hyper-V Synthetic VMBus Drivers (3 `#![no_std]` NT `.sys` drivers):
//! - `vmbus.sys` (`VmBusDriver`)
//! - `storvsc.sys` (`StorVscDriver`)
//! - `netvsc.sys` (`NetVscDriver`)

use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec;
use alloc::vec::Vec;

use super::status::{
	STATUS_BUFFER_TOO_SMALL, STATUS_DEVICE_NOT_READY, STATUS_INVALID_DEVICE_REQUEST,
	STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND, STATUS_SUCCESS,
};

// ============================================================================
// 18. vmbus.sys (Hyper-V VMBus Root Driver: GPADL, Ring Buffers, SynIC)
// ============================================================================

pub const VMBUS_SINT_COUNT: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VmBusChannelState {
	Offered,
	Open,
	Closed,
}

#[derive(Debug, Clone)]
pub struct VmBusGpadl {
	pub gpadl_handle: u32,
	pub rel_id: u32,
	pub page_pfns: Vec<u64>,
	pub total_bytes: usize,
}

#[derive(Debug, Clone)]
pub struct VmBusRingBuffer {
	pub capacity: usize,
	pub write_index: usize,
	pub read_index: usize,
	pub packets: VecDeque<Vec<u8>>,
	pub bytes_used: usize,
}

impl VmBusRingBuffer {
	pub fn new(capacity: usize) -> Self {
		Self {
			capacity: capacity.max(64),
			write_index: 0,
			read_index: 0,
			packets: VecDeque::new(),
			bytes_used: 0,
		}
	}

	pub fn write_packet(&mut self, payload: Vec<u8>) -> u32 {
		let framed_len = payload.len() + 8;
		if self.bytes_used + framed_len > self.capacity {
			return STATUS_BUFFER_TOO_SMALL;
		}
		self.write_index = (self.write_index + framed_len) % self.capacity;
		self.bytes_used += framed_len;
		self.packets.push_back(payload);
		STATUS_SUCCESS
	}

	pub fn read_packet(&mut self) -> Option<Vec<u8>> {
		let pkt = self.packets.pop_front()?;
		let framed_len = pkt.len() + 8;
		self.read_index = (self.read_index + framed_len) % self.capacity;
		self.bytes_used = self.bytes_used.saturating_sub(framed_len);
		Some(pkt)
	}
}

#[derive(Debug, Clone)]
pub struct VmBusChannel {
	pub rel_id: u32,
	pub interface_guid: [u8; 16],
	pub instance_guid: [u8; 16],
	pub state: VmBusChannelState,
	pub gpadl_handle: Option<u32>,
	pub outbound_ring: VmBusRingBuffer,
	pub inbound_ring: VmBusRingBuffer,
	pub sint_vector: u8,
}

#[derive(Debug, Clone)]
pub struct SynIcState {
	pub enabled: bool,
	/// Per-SINT vector configuration (vector number, masked)
	pub sint_vectors: [(u8, bool); VMBUS_SINT_COUNT],
	/// Pending event flags keyed by channel rel_id
	pub event_flags: BTreeMap<u32, bool>,
	pub interrupts_signaled: u64,
}

impl Default for SynIcState {
	fn default() -> Self {
		let mut sint_vectors = [(0u8, true); VMBUS_SINT_COUNT];
		// SINT 2 is the standard Hyper-V VMBus message/event vector
		sint_vectors[2] = (0x32, false);
		Self {
			enabled: true,
			sint_vectors,
			event_flags: BTreeMap::new(),
			interrupts_signaled: 0,
		}
	}
}

#[derive(Debug, Clone)]
pub struct VmBusDriver {
	pub channels: BTreeMap<u32, VmBusChannel>,
	pub gpadls: BTreeMap<u32, VmBusGpadl>,
	pub synic: SynIcState,
	next_rel_id: u32,
	next_gpadl: u32,
}

impl Default for VmBusDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl VmBusDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\vmbus";
	pub const DEVICE_PATH: &'static str = "\\Device\\VmBus";

	pub fn new() -> Self {
		Self {
			channels: BTreeMap::new(),
			gpadls: BTreeMap::new(),
			synic: SynIcState::default(),
			next_rel_id: 1,
			next_gpadl: 0x1000,
		}
	}

	pub fn offer_channel(
		&mut self,
		interface_guid: [u8; 16],
		instance_guid: [u8; 16],
		ring_capacity: usize,
	) -> u32 {
		let rel_id = self.next_rel_id;
		self.next_rel_id += 1;
		self.channels.insert(
			rel_id,
			VmBusChannel {
				rel_id,
				interface_guid,
				instance_guid,
				state: VmBusChannelState::Offered,
				gpadl_handle: None,
				outbound_ring: VmBusRingBuffer::new(ring_capacity),
				inbound_ring: VmBusRingBuffer::new(ring_capacity),
				sint_vector: 2,
			},
		);
		rel_id
	}

	pub fn establish_gpadl(&mut self, rel_id: u32, page_pfns: Vec<u64>) -> Result<u32, u32> {
		if page_pfns.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let ch = self.channels.get_mut(&rel_id).ok_or(STATUS_NOT_FOUND)?;
		let handle = self.next_gpadl;
		self.next_gpadl += 1;
		let total_bytes = page_pfns.len() * 4096;
		self.gpadls.insert(
			handle,
			VmBusGpadl {
				gpadl_handle: handle,
				rel_id,
				page_pfns,
				total_bytes,
			},
		);
		ch.gpadl_handle = Some(handle);
		Ok(handle)
	}

	pub fn open_channel(&mut self, rel_id: u32) -> u32 {
		let Some(ch) = self.channels.get_mut(&rel_id) else {
			return STATUS_NOT_FOUND;
		};
		if ch.gpadl_handle.is_none() {
			return STATUS_DEVICE_NOT_READY;
		}
		ch.state = VmBusChannelState::Open;
		self.signal_synic(rel_id);
		STATUS_SUCCESS
	}

	pub fn close_channel(&mut self, rel_id: u32) -> u32 {
		let Some(ch) = self.channels.get_mut(&rel_id) else {
			return STATUS_NOT_FOUND;
		};
		ch.state = VmBusChannelState::Closed;
		if let Some(handle) = ch.gpadl_handle.take() {
			self.gpadls.remove(&handle);
		}
		STATUS_SUCCESS
	}

	pub fn signal_synic(&mut self, rel_id: u32) {
		if self.synic.enabled {
			self.synic.event_flags.insert(rel_id, true);
			self.synic.interrupts_signaled += 1;
		}
	}

	pub fn send_packet(&mut self, rel_id: u32, payload: Vec<u8>) -> u32 {
		let Some(ch) = self.channels.get_mut(&rel_id) else {
			return STATUS_NOT_FOUND;
		};
		if ch.state != VmBusChannelState::Open {
			return STATUS_DEVICE_NOT_READY;
		}
		let st = ch.outbound_ring.write_packet(payload);
		if st == STATUS_SUCCESS {
			self.signal_synic(rel_id);
		}
		st
	}

	pub fn deliver_inbound_packet(&mut self, rel_id: u32, payload: Vec<u8>) -> u32 {
		let Some(ch) = self.channels.get_mut(&rel_id) else {
			return STATUS_NOT_FOUND;
		};
		if ch.state != VmBusChannelState::Open {
			return STATUS_DEVICE_NOT_READY;
		}
		let st = ch.inbound_ring.write_packet(payload);
		if st == STATUS_SUCCESS {
			self.signal_synic(rel_id);
		}
		st
	}

	pub fn recv_inbound_packet(&mut self, rel_id: u32) -> Result<Option<Vec<u8>>, u32> {
		let ch = self.channels.get_mut(&rel_id).ok_or(STATUS_NOT_FOUND)?;
		let pkt = ch.inbound_ring.read_packet();
		if ch.inbound_ring.packets.is_empty() {
			self.synic.event_flags.insert(rel_id, false);
		}
		Ok(pkt)
	}
}

// ============================================================================
// 19. storvsc.sys (Hyper-V Synthetic Storage Client: VMBus SCSI SRB Ring)
// ============================================================================

pub const VSTOR_PROTO_WIN10: u16 = 0x0602;
pub const SCSI_OP_INQUIRY: u8 = 0x12;
pub const SCSI_OP_READ_CAPACITY_10: u8 = 0x25;
pub const SCSI_OP_READ_10: u8 = 0x28;
pub const SCSI_OP_WRITE_10: u8 = 0x2A;

#[derive(Debug, Clone)]
pub struct StorVscSrbPacket {
	pub request_id: u64,
	pub target_id: u8,
	pub lun: u8,
	pub cdb: Vec<u8>,
	pub data: Vec<u8>,
	pub status: u32,
	pub scsi_status: u8,
}

#[derive(Debug, Clone)]
pub struct StorVscLun {
	pub target_id: u8,
	pub lun: u8,
	pub block_size: u32,
	pub block_count: u64,
	pub blocks: BTreeMap<u64, Vec<u8>>,
}

#[derive(Debug, Clone)]
pub struct StorVscDriver {
	pub channel_rel_id: Option<u32>,
	pub protocol_version: u16,
	pub initialized: bool,
	pub luns: BTreeMap<(u8, u8), StorVscLun>,
	pub request_ring: VecDeque<StorVscSrbPacket>,
	pub completion_ring: VecDeque<StorVscSrbPacket>,
	next_request_id: u64,
}

impl Default for StorVscDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl StorVscDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\storvsc";
	pub const DEVICE_PATH: &'static str = "\\Device\\StorVsc";

	pub fn new() -> Self {
		Self {
			channel_rel_id: None,
			protocol_version: 0,
			initialized: false,
			luns: BTreeMap::new(),
			request_ring: VecDeque::new(),
			completion_ring: VecDeque::new(),
			next_request_id: 1,
		}
	}

	pub fn negotiate_channel(&mut self, rel_id: u32, version: u16) -> u32 {
		if version == 0 {
			return STATUS_INVALID_PARAMETER;
		}
		self.channel_rel_id = Some(rel_id);
		self.protocol_version = version;
		self.initialized = true;
		STATUS_SUCCESS
	}

	pub fn attach_lun(&mut self, target_id: u8, lun: u8, block_size: u32, block_count: u64) -> u32 {
		if block_size < 512 || block_count == 0 {
			return STATUS_INVALID_PARAMETER;
		}
		self.luns.insert(
			(target_id, lun),
			StorVscLun {
				target_id,
				lun,
				block_size,
				block_count,
				blocks: BTreeMap::new(),
			},
		);
		STATUS_SUCCESS
	}

	pub fn submit_srb(
		&mut self,
		target_id: u8,
		lun: u8,
		cdb: Vec<u8>,
		data: Vec<u8>,
	) -> Result<u64, u32> {
		if !self.initialized {
			return Err(STATUS_DEVICE_NOT_READY);
		}
		if cdb.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let req_id = self.next_request_id;
		self.next_request_id += 1;
		self.request_ring.push_back(StorVscSrbPacket {
			request_id: req_id,
			target_id,
			lun,
			cdb,
			data,
			status: STATUS_SUCCESS,
			scsi_status: 0,
		});
		Ok(req_id)
	}

	/// Processes all queued VMBus SCSI SRB packets and posts completions to `completion_ring`.
	pub fn process_ring(&mut self) -> usize {
		let mut count = 0usize;
		while let Some(mut pkt) = self.request_ring.pop_front() {
			let key = (pkt.target_id, pkt.lun);
			if let Some(dev) = self.luns.get_mut(&key) {
				let op = pkt.cdb[0];
				match op {
					SCSI_OP_INQUIRY => {
						let mut inq = vec![0u8; 36];
						inq[0] = 0x00; // Direct-access block device
						inq[2] = 0x05; // SPC-3
						inq[8..16].copy_from_slice(b"Msft    ");
						inq[16..32].copy_from_slice(b"Virtual Disk    ");
						pkt.data = inq;
						pkt.status = STATUS_SUCCESS;
					}
					SCSI_OP_READ_CAPACITY_10 => {
						let last_lba = dev.block_count.saturating_sub(1) as u32;
						let mut cap = Vec::with_capacity(8);
						cap.extend_from_slice(&last_lba.to_be_bytes());
						cap.extend_from_slice(&dev.block_size.to_be_bytes());
						pkt.data = cap;
						pkt.status = STATUS_SUCCESS;
					}
					SCSI_OP_WRITE_10 if pkt.cdb.len() >= 10 => {
						let lba = u32::from_be_bytes([
							pkt.cdb[2], pkt.cdb[3], pkt.cdb[4], pkt.cdb[5],
						]) as u64;
						let blocks = u16::from_be_bytes([pkt.cdb[7], pkt.cdb[8]]) as u64;
						let bs = dev.block_size as usize;
						if lba.saturating_add(blocks) <= dev.block_count
							&& pkt.data.len() >= (blocks as usize) * bs
						{
							for i in 0..blocks {
								let off = (i as usize) * bs;
								dev.blocks
									.insert(lba + i, pkt.data[off..off + bs].to_vec());
							}
							pkt.status = STATUS_SUCCESS;
						} else {
							pkt.status = STATUS_INVALID_PARAMETER;
							pkt.scsi_status = 0x02;
						}
					}
					SCSI_OP_READ_10 if pkt.cdb.len() >= 10 => {
						let lba = u32::from_be_bytes([
							pkt.cdb[2], pkt.cdb[3], pkt.cdb[4], pkt.cdb[5],
						]) as u64;
						let blocks = u16::from_be_bytes([pkt.cdb[7], pkt.cdb[8]]) as u64;
						let bs = dev.block_size as usize;
						if lba.saturating_add(blocks) <= dev.block_count {
							let mut out = Vec::with_capacity((blocks as usize) * bs);
							for i in 0..blocks {
								if let Some(b) = dev.blocks.get(&(lba + i)) {
									out.extend_from_slice(b);
								} else {
									out.resize(out.len() + bs, 0);
								}
							}
							pkt.data = out;
							pkt.status = STATUS_SUCCESS;
						} else {
							pkt.status = STATUS_INVALID_PARAMETER;
							pkt.scsi_status = 0x02;
						}
					}
					_ => {
						pkt.status = STATUS_INVALID_DEVICE_REQUEST;
						pkt.scsi_status = 0x02;
					}
				}
			} else {
				pkt.status = STATUS_NOT_FOUND;
				pkt.scsi_status = 0x02;
			}
			self.completion_ring.push_back(pkt);
			count += 1;
		}
		count
	}
}

// ============================================================================
// 20. netvsc.sys (Hyper-V Synthetic Network Client: RNDIS/NVSP Send/Recv Ring)
// ============================================================================

pub const NVSP_PROTOCOL_VERSION_5: u32 = 0x0005_0000;
pub const RNDIS_MSG_PACKET: u32 = 0x0000_0001;
pub const RNDIS_MSG_INITIALIZE: u32 = 0x0000_0002;
pub const RNDIS_MSG_INITIALIZE_CMPLT: u32 = 0x8000_0002;
pub const RNDIS_MSG_QUERY: u32 = 0x0000_0004;
pub const RNDIS_MSG_QUERY_CMPLT: u32 = 0x8000_0004;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RndisPacket {
	pub msg_type: u32,
	pub request_id: u32,
	pub payload: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct NetVscDriver {
	pub channel_rel_id: Option<u32>,
	pub nvsp_version: u32,
	pub rndis_initialized: bool,
	pub mac_address: [u8; 6],
	pub mtu: u32,
	pub link_up: bool,
	pub tx_ring: VecDeque<RndisPacket>,
	pub rx_ring: VecDeque<RndisPacket>,
	pub tx_packets: u64,
	pub rx_packets: u64,
	pub tx_bytes: u64,
	pub rx_bytes: u64,
	next_req_id: u32,
}

impl Default for NetVscDriver {
	fn default() -> Self {
		Self::new([0x00, 0x15, 0x5D, 0x01, 0x02, 0x03], 1500)
	}
}

impl NetVscDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\netvsc";
	pub const DEVICE_PATH: &'static str = "\\Device\\NetVsc0";

	pub fn new(mac_address: [u8; 6], mtu: u32) -> Self {
		Self {
			channel_rel_id: None,
			nvsp_version: 0,
			rndis_initialized: false,
			mac_address,
			mtu,
			link_up: false,
			tx_ring: VecDeque::new(),
			rx_ring: VecDeque::new(),
			tx_packets: 0,
			rx_packets: 0,
			tx_bytes: 0,
			rx_bytes: 0,
			next_req_id: 1,
		}
	}

	pub fn init_nvsp_and_rndis(&mut self, rel_id: u32, nvsp_version: u32) -> Result<RndisPacket, u32> {
		if nvsp_version == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		self.channel_rel_id = Some(rel_id);
		self.nvsp_version = nvsp_version;
		self.rndis_initialized = true;
		self.link_up = true;
		let req_id = self.next_req_id;
		self.next_req_id += 1;
		// Return synthetic RNDIS_MSG_INITIALIZE_CMPLT payload containing max transfer size
		let mut cmplt = Vec::with_capacity(8);
		cmplt.extend_from_slice(&STATUS_SUCCESS.to_le_bytes());
		cmplt.extend_from_slice(&self.mtu.to_le_bytes());
		Ok(RndisPacket {
			msg_type: RNDIS_MSG_INITIALIZE_CMPLT,
			request_id: req_id,
			payload: cmplt,
		})
	}

	pub fn query_rndis_mac(&mut self) -> Result<RndisPacket, u32> {
		if !self.rndis_initialized {
			return Err(STATUS_DEVICE_NOT_READY);
		}
		let req_id = self.next_req_id;
		self.next_req_id += 1;
		Ok(RndisPacket {
			msg_type: RNDIS_MSG_QUERY_CMPLT,
			request_id: req_id,
			payload: self.mac_address.to_vec(),
		})
	}

	pub fn send_ethernet_frame(&mut self, frame: Vec<u8>) -> Result<u32, u32> {
		if !self.rndis_initialized || !self.link_up {
			return Err(STATUS_DEVICE_NOT_READY);
		}
		if frame.is_empty() || frame.len() > (self.mtu as usize + 18) {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let req_id = self.next_req_id;
		self.next_req_id += 1;
		self.tx_packets += 1;
		self.tx_bytes += frame.len() as u64;
		self.tx_ring.push_back(RndisPacket {
			msg_type: RNDIS_MSG_PACKET,
			request_id: req_id,
			payload: frame,
		});
		Ok(req_id)
	}

	pub fn indicate_receive_frame(&mut self, frame: Vec<u8>) -> u32 {
		if !self.rndis_initialized {
			return STATUS_DEVICE_NOT_READY;
		}
		let req_id = self.next_req_id;
		self.next_req_id += 1;
		self.rx_packets += 1;
		self.rx_bytes += frame.len() as u64;
		self.rx_ring.push_back(RndisPacket {
			msg_type: RNDIS_MSG_PACKET,
			request_id: req_id,
			payload: frame,
		});
		STATUS_SUCCESS
	}

	pub fn pop_rx_frame(&mut self) -> Option<RndisPacket> {
		self.rx_ring.pop_front()
	}
}

// ============================================================================
// Bundle of all 3 Hyper-V Synthetic VMBus Drivers
// ============================================================================

#[derive(Debug, Clone, Default)]
pub struct HyperVVmBusDrivers {
	pub vmbus: VmBusDriver,
	pub storvsc: StorVscDriver,
	pub netvsc: NetVscDriver,
}

impl HyperVVmBusDrivers {
	pub fn new() -> Self {
		Self::default()
	}
}
