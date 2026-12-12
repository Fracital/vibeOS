//! Hyper-V VMBus (`vmbus.sys`) and Hypercall Engine (`winhv.sys`).
//!
//! Implements:
//! - `VmBusRingBuffer`: lock-free style producer/consumer ring buffer using atomic
//!   `write_index` and `read_index`, wrap-around framing for `VMPACKET_DATA_INBAND`
//!   and `VMPACKET_COMP`, 8-byte payload alignment, and the 8-byte previous-index
//!   trailer defined by the Hyper-V VMBus wire protocol.
//! - `VmBusManager`: synthetic device channel offers (`NetVsc`, `StorVsc`, `SynthHid`,
//!   `SynthVid`, `Heartbeat`, `TimeSync`, `Shutdown`), channel open/close lifecycle,
//!   GPADL (Guest Physical Address Descriptor List) registration/teardown, and
//!   bidirectional packet send/receive.
//! - `HypercallDispatcher` (`winhv.sys`): Hyper-V Top-Level Functional Specification
//!   (TLFS) hypercall handling for `HvCallPostMessage` (`0x005C`),
//!   `HvCallSignalEvent` (`0x005D`), `HvCallFlushVirtualAddressSpace` (`0x0002`),
//!   `HvCallFlushVirtualAddressList` (`0x0003`), `HvCallNotifyLongSpinWait` (`0x0008`),
//!   and `HvCallSendSyntheticClusterIpi` (`0x000B`).

use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec;
use alloc::vec::Vec;
use core::sync::atomic::{AtomicU32, Ordering};

use super::VirtHypervError;

// ---------------------------------------------------------------------------
// VMBus packet descriptor constants (Hyper-V vmbus.h)
// ---------------------------------------------------------------------------

pub const VMPACKET_INVALID: u16 = 0x0;
pub const VMPACKET_SYNCH: u16 = 0x1;
pub const VMPACKET_ADD_XFER_PAGESET: u16 = 0x2;
pub const VMPACKET_RM_XFER_PAGESET: u16 = 0x3;
pub const VMPACKET_ESTABLISH_GPADL: u16 = 0x4;
pub const VMPACKET_TEARDOWN_GPADL: u16 = 0x5;
pub const VMPACKET_DATA_INBAND: u16 = 0x6;
pub const VMPACKET_DATA_USING_XFER_PAGES: u16 = 0x7;
pub const VMPACKET_DATA_USING_GPADL: u16 = 0x8;
pub const VMPACKET_DATA_USING_GPA_DIRECT: u16 = 0x9;
pub const VMPACKET_CANCEL_REQUEST: u16 = 0xA;
pub const VMPACKET_COMP: u16 = 0xB;
pub const VMPACKET_DATA_USING_ADDITIONAL_PKT: u16 = 0xC;
pub const VMPACKET_ADDITIONAL_DATA: u16 = 0xD;

pub const VMBUS_DATA_PACKET_FLAG_COMPLETION_REQUESTED: u16 = 0x0001;

/// Size of `VmPacketDescriptor` header in bytes.
pub const VMPACKET_HEADER_SIZE: usize = 16;
/// Size of the Hyper-V VMBus previous-index trailer in bytes.
pub const VMPACKET_TRAILER_SIZE: usize = 8;
/// Minimum VMBus ring data area size (one 4 KiB page).
pub const VMBUS_MIN_RING_SIZE: usize = 4096;
/// Required VMBus packet alignment in bytes.
pub const VMBUS_PACKET_ALIGN: usize = 8;

// ---------------------------------------------------------------------------
// Hyper-V TLFS hypercall codes & status codes (winhv.sys)
// ---------------------------------------------------------------------------

pub const HV_CALL_FLUSH_VIRTUAL_ADDRESS_SPACE: u16 = 0x0002;
pub const HV_CALL_FLUSH_VIRTUAL_ADDRESS_LIST: u16 = 0x0003;
pub const HV_CALL_NOTIFY_LONG_SPIN_WAIT: u16 = 0x0008;
pub const HV_CALL_SEND_SYNTHETIC_CLUSTER_IPI: u16 = 0x000B;
pub const HV_CALL_POST_MESSAGE: u16 = 0x005C;
pub const HV_CALL_SIGNAL_EVENT: u16 = 0x005D;

pub const HV_STATUS_SUCCESS: u16 = 0x0000;
pub const HV_STATUS_INVALID_HYPERCALL_CODE: u16 = 0x0002;
pub const HV_STATUS_INVALID_HYPERCALL_INPUT: u16 = 0x0003;
pub const HV_STATUS_INVALID_ALIGNMENT: u16 = 0x0004;
pub const HV_STATUS_INVALID_PARAMETER: u16 = 0x0005;
pub const HV_STATUS_ACCESS_DENIED: u16 = 0x0006;
pub const HV_STATUS_INVALID_VP_INDEX: u16 = 0x000E;
pub const HV_STATUS_INVALID_PORT_ID: u16 = 0x0011;
pub const HV_STATUS_INVALID_CONNECTION_ID: u16 = 0x0012;
pub const HV_STATUS_INSUFFICIENT_BUFFERS: u16 = 0x0013;

/// Maximum Hyper-V SynIC message payload length (240 bytes per TLFS).
pub const HV_MESSAGE_PAYLOAD_BYTE_COUNT: usize = 240;

/// Flush flags for `HvCallFlushVirtualAddressSpace` / `List`.
pub const HV_FLUSH_ALL_PROCESSORS: u64 = 1 << 0;
pub const HV_FLUSH_ALL_VIRTUAL_ADDRESS_SPACES: u64 = 1 << 1;
pub const HV_FLUSH_NON_GLOBAL_MAPPINGS_ONLY: u64 = 1 << 2;

// ---------------------------------------------------------------------------
// VMBus GUIDs & device classes
// ---------------------------------------------------------------------------

/// 16-byte GUID in canonical Microsoft mixed-endian wire layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct VmBusGuid(pub [u8; 16]);

impl VmBusGuid {
	/// Constructs a GUID from standard `(d1, d2, d3, d4)` fields.
	pub const fn from_fields(d1: u32, d2: u16, d3: u16, d4: [u8; 8]) -> Self {
		let b1 = d1.to_le_bytes();
		let b2 = d2.to_le_bytes();
		let b3 = d3.to_le_bytes();
		Self([
			b1[0], b1[1], b1[2], b1[3], b2[0], b2[1], b3[0], b3[1], d4[0], d4[1], d4[2], d4[3],
			d4[4], d4[5], d4[6], d4[7],
		])
	}
}

/// Standard Hyper-V synthetic VMBus device class GUIDs.
pub const VMBUS_GUID_NETVSC: VmBusGuid =
	VmBusGuid::from_fields(0xf861_5163, 0xdf3e, 0x46c5, [0x91, 0x3f, 0xf2, 0xd2, 0xf9, 0x65, 0xed, 0x0e]);
pub const VMBUS_GUID_STORVSC: VmBusGuid =
	VmBusGuid::from_fields(0xba61_63d9, 0x04a1, 0x4d29, [0xb6, 0x05, 0x72, 0xe2, 0xff, 0xb1, 0xdc, 0x7f]);
pub const VMBUS_GUID_SYNTHHID: VmBusGuid =
	VmBusGuid::from_fields(0xcfa8_b69e, 0x5b4a, 0x4cc0, [0xb9, 0x8b, 0x8b, 0xa1, 0xa1, 0xf3, 0xf9, 0x5a]);
pub const VMBUS_GUID_SYNTHVID: VmBusGuid =
	VmBusGuid::from_fields(0xda0a_7802, 0xe377, 0x4aac, [0x8e, 0x77, 0x05, 0x58, 0xeb, 0x10, 0x73, 0xf8]);
pub const VMBUS_GUID_HEARTBEAT: VmBusGuid =
	VmBusGuid::from_fields(0x5716_4f39, 0x9115, 0x4e78, [0xab, 0x55, 0x38, 0x2f, 0x3b, 0xd5, 0x42, 0x2d]);
pub const VMBUS_GUID_TIMESYNC: VmBusGuid =
	VmBusGuid::from_fields(0x9527_e630, 0xd0ae, 0x497b, [0xad, 0xce, 0xe8, 0x0a, 0xb0, 0x17, 0x5c, 0xaf]);
pub const VMBUS_GUID_SHUTDOWN: VmBusGuid =
	VmBusGuid::from_fields(0x0e0b_6031, 0x5213, 0x4934, [0x81, 0x8b, 0x38, 0xd9, 0x0c, 0xed, 0x39, 0xdb]);

/// Synthetic VMBus device classes offered by the Hyper-V host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VmBusDeviceType {
	NetVsc,
	StorVsc,
	SynthHid,
	SynthVid,
	Heartbeat,
	TimeSync,
	Shutdown,
	Custom(VmBusGuid),
}

impl VmBusDeviceType {
	/// Returns the canonical Hyper-V interface type GUID for this device class.
	pub const fn interface_guid(self) -> VmBusGuid {
		match self {
			Self::NetVsc => VMBUS_GUID_NETVSC,
			Self::StorVsc => VMBUS_GUID_STORVSC,
			Self::SynthHid => VMBUS_GUID_SYNTHHID,
			Self::SynthVid => VMBUS_GUID_SYNTHVID,
			Self::Heartbeat => VMBUS_GUID_HEARTBEAT,
			Self::TimeSync => VMBUS_GUID_TIMESYNC,
			Self::Shutdown => VMBUS_GUID_SHUTDOWN,
			Self::Custom(guid) => guid,
		}
	}

	/// Maps a Hyper-V interface type GUID back to its device class.
	pub fn from_guid(guid: VmBusGuid) -> Self {
		if guid == VMBUS_GUID_NETVSC {
			Self::NetVsc
		} else if guid == VMBUS_GUID_STORVSC {
			Self::StorVsc
		} else if guid == VMBUS_GUID_SYNTHHID {
			Self::SynthHid
		} else if guid == VMBUS_GUID_SYNTHVID {
			Self::SynthVid
		} else if guid == VMBUS_GUID_HEARTBEAT {
			Self::Heartbeat
		} else if guid == VMBUS_GUID_TIMESYNC {
			Self::TimeSync
		} else if guid == VMBUS_GUID_SHUTDOWN {
			Self::Shutdown
		} else {
			Self::Custom(guid)
		}
	}
}

// ---------------------------------------------------------------------------
// VmPacketDescriptor & VmBusPacket
// ---------------------------------------------------------------------------

/// 16-byte Hyper-V VMBus packet header (`struct vmpacket_descriptor`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VmPacketDescriptor {
	pub packet_type: u16,
	/// Header length in 8-byte units (2 for the standard 16-byte descriptor).
	pub data_offset8: u16,
	/// Total packet length (header + aligned payload) in 8-byte units, excluding trailer.
	pub length8: u16,
	pub flags: u16,
	pub trans_id: u64,
}

impl VmPacketDescriptor {
	/// Encodes this descriptor into 16 little-endian bytes.
	pub fn encode(&self) -> [u8; VMPACKET_HEADER_SIZE] {
		let mut out = [0u8; VMPACKET_HEADER_SIZE];
		out[0..2].copy_from_slice(&self.packet_type.to_le_bytes());
		out[2..4].copy_from_slice(&self.data_offset8.to_le_bytes());
		out[4..6].copy_from_slice(&self.length8.to_le_bytes());
		out[6..8].copy_from_slice(&self.flags.to_le_bytes());
		out[8..16].copy_from_slice(&self.trans_id.to_le_bytes());
		out
	}

	/// Decodes a 16-byte little-endian descriptor.
	pub fn decode(bytes: &[u8; VMPACKET_HEADER_SIZE]) -> Self {
		Self {
			packet_type: u16::from_le_bytes([bytes[0], bytes[1]]),
			data_offset8: u16::from_le_bytes([bytes[2], bytes[3]]),
			length8: u16::from_le_bytes([bytes[4], bytes[5]]),
			flags: u16::from_le_bytes([bytes[6], bytes[7]]),
			trans_id: u64::from_le_bytes([
				bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14],
				bytes[15],
			]),
		}
	}
}

/// Decoded VMBus packet read from a `VmBusRingBuffer`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VmBusPacket {
	pub descriptor: VmPacketDescriptor,
	pub payload: Vec<u8>,
	/// Previous `write_index` recorded in the 8-byte VMBus trailer.
	pub prev_write_index: u64,
}

// ---------------------------------------------------------------------------
// VmBusRingBuffer
// ---------------------------------------------------------------------------

/// Lock-free style VMBus producer/consumer ring buffer.
///
/// Mirrors the Hyper-V `hv_ring_buffer` control header (`write_index`, `read_index`,
/// `interrupt_mask`, `pending_send_sz`) and wrap-around data area. Each framed packet
/// is 8-byte aligned and terminated by an 8-byte trailer storing the prior
/// `write_index`.
#[derive(Debug)]
pub struct VmBusRingBuffer {
	write_index: AtomicU32,
	read_index: AtomicU32,
	interrupt_mask: AtomicU32,
	pending_send_sz: AtomicU32,
	data: Vec<u8>,
}

impl VmBusRingBuffer {
	/// Creates a ring buffer with `size` data bytes. `size` must be at least
	/// `VMBUS_MIN_RING_SIZE` (4096) and a multiple of 8 bytes.
	pub fn new(size: usize) -> Result<Self, VirtHypervError> {
		if size < VMBUS_MIN_RING_SIZE || (size & (VMBUS_PACKET_ALIGN - 1)) != 0 || size > u32::MAX as usize
		{
			return Err(VirtHypervError::InvalidParameter);
		}
		Ok(Self {
			write_index: AtomicU32::new(0),
			read_index: AtomicU32::new(0),
			interrupt_mask: AtomicU32::new(0),
			pending_send_sz: AtomicU32::new(0),
			data: vec![0u8; size],
		})
	}

	/// Total data buffer capacity in bytes.
	pub fn capacity(&self) -> usize {
		self.data.len()
	}

	/// Current producer write offset.
	pub fn write_index(&self) -> u32 {
		self.write_index.load(Ordering::Acquire)
	}

	/// Current consumer read offset.
	pub fn read_index(&self) -> u32 {
		self.read_index.load(Ordering::Acquire)
	}

	/// Current interrupt mask flag (1 = masked, 0 = enabled).
	pub fn interrupt_mask(&self) -> u32 {
		self.interrupt_mask.load(Ordering::Acquire)
	}

	/// Updates the interrupt mask flag.
	pub fn set_interrupt_mask(&self, mask: u32) {
		self.interrupt_mask.store(mask, Ordering::Release);
	}

	/// Current pending send size hint (for host wakeup).
	pub fn pending_send_sz(&self) -> u32 {
		self.pending_send_sz.load(Ordering::Acquire)
	}

	/// Number of bytes currently queued and unread in the ring.
	pub fn available_read(&self) -> usize {
		let w = self.write_index.load(Ordering::Acquire) as usize;
		let r = self.read_index.load(Ordering::Acquire) as usize;
		if w >= r {
			w - r
		} else {
			self.data.len() - r + w
		}
	}

	/// Number of free bytes available for writing.
	///
	/// Reserves `VMBUS_PACKET_ALIGN` (8) bytes so `write_index == read_index`
	/// unambiguously represents an empty ring.
	pub fn available_write(&self) -> usize {
		let used = self.available_read();
		self.data.len().saturating_sub(used + VMBUS_PACKET_ALIGN)
	}

	/// Computes the total on-ring byte size of a packet with `payload_len` bytes,
	/// including the 16-byte header, 8-byte alignment padding, and 8-byte trailer.
	pub const fn framed_size(payload_len: usize) -> usize {
		let aligned_payload = (payload_len + (VMBUS_PACKET_ALIGN - 1)) & !(VMBUS_PACKET_ALIGN - 1);
		VMPACKET_HEADER_SIZE + aligned_payload + VMPACKET_TRAILER_SIZE
	}

	/// Writes a framed VMBus packet into the ring buffer with 8-byte alignment
	/// and the 8-byte previous-index trailer.
	pub fn write_packet(
		&mut self,
		packet_type: u16,
		flags: u16,
		trans_id: u64,
		payload: &[u8],
	) -> Result<(), VirtHypervError> {
		let aligned_payload = (payload.len() + (VMBUS_PACKET_ALIGN - 1)) & !(VMBUS_PACKET_ALIGN - 1);
		let packet_bytes = VMPACKET_HEADER_SIZE + aligned_payload;
		let total_bytes = packet_bytes + VMPACKET_TRAILER_SIZE;

		if (packet_bytes / VMBUS_PACKET_ALIGN) > u16::MAX as usize {
			return Err(VirtHypervError::InvalidParameter);
		}
		if total_bytes > self.available_write() {
			self.pending_send_sz.store(total_bytes as u32, Ordering::Release);
			return Err(VirtHypervError::RingBufferFull);
		}

		let prev_write = self.write_index.load(Ordering::Acquire) as usize;
		let desc = VmPacketDescriptor {
			packet_type,
			data_offset8: (VMPACKET_HEADER_SIZE / VMBUS_PACKET_ALIGN) as u16,
			length8: (packet_bytes / VMBUS_PACKET_ALIGN) as u16,
			flags,
			trans_id,
		};

		let mut cursor = prev_write;
		cursor = self.write_wrapped(cursor, &desc.encode());
		cursor = self.write_wrapped(cursor, payload);

		let pad_len = aligned_payload - payload.len();
		if pad_len > 0 {
			let zeros = [0u8; VMBUS_PACKET_ALIGN];
			cursor = self.write_wrapped(cursor, &zeros[..pad_len]);
		}

		let trailer = (prev_write as u64).to_le_bytes();
		cursor = self.write_wrapped(cursor, &trailer);

		self.pending_send_sz.store(0, Ordering::Release);
		self.write_index.store(cursor as u32, Ordering::Release);
		Ok(())
	}

	/// Reads the next framed VMBus packet from the ring buffer, or returns `Ok(None)`
	/// if the ring is empty.
	pub fn read_packet(&self) -> Result<Option<VmBusPacket>, VirtHypervError> {
		let avail = self.available_read();
		if avail == 0 {
			return Ok(None);
		}
		if avail < VMPACKET_HEADER_SIZE + VMPACKET_TRAILER_SIZE {
			return Err(VirtHypervError::CorruptRingBuffer);
		}

		let r = self.read_index.load(Ordering::Acquire) as usize;
		let mut hdr_bytes = [0u8; VMPACKET_HEADER_SIZE];
		let cursor = self.read_wrapped(r, &mut hdr_bytes);
		let desc = VmPacketDescriptor::decode(&hdr_bytes);

		let header_bytes = (desc.data_offset8 as usize) * VMBUS_PACKET_ALIGN;
		let packet_bytes = (desc.length8 as usize) * VMBUS_PACKET_ALIGN;
		if header_bytes < VMPACKET_HEADER_SIZE || packet_bytes < header_bytes {
			return Err(VirtHypervError::CorruptRingBuffer);
		}
		let total_bytes = packet_bytes + VMPACKET_TRAILER_SIZE;
		if total_bytes > avail {
			return Err(VirtHypervError::CorruptRingBuffer);
		}

		let extra_hdr = header_bytes - VMPACKET_HEADER_SIZE;
		let payload_start = (cursor + extra_hdr) % self.data.len();
		let payload_len = packet_bytes - header_bytes;
		let mut payload = vec![0u8; payload_len];
		let after_payload = self.read_wrapped(payload_start, &mut payload);

		let mut trailer_bytes = [0u8; VMPACKET_TRAILER_SIZE];
		let next_read = self.read_wrapped(after_payload, &mut trailer_bytes);
		let prev_write_index = u64::from_le_bytes(trailer_bytes);

		self.read_index.store(next_read as u32, Ordering::Release);
		Ok(Some(VmBusPacket {
			descriptor: desc,
			payload,
			prev_write_index,
		}))
	}

	/// Resets both producer and consumer indices to 0.
	pub fn reset(&mut self) {
		self.write_index.store(0, Ordering::Release);
		self.read_index.store(0, Ordering::Release);
		self.pending_send_sz.store(0, Ordering::Release);
		self.data.fill(0);
	}

	fn write_wrapped(&mut self, offset: usize, src: &[u8]) -> usize {
		let len = self.data.len();
		let first = core::cmp::min(src.len(), len - offset);
		self.data[offset..offset + first].copy_from_slice(&src[..first]);
		if first < src.len() {
			let rem = src.len() - first;
			self.data[..rem].copy_from_slice(&src[first..]);
			rem % len
		} else {
			(offset + first) % len
		}
	}

	fn read_wrapped(&self, offset: usize, dst: &mut [u8]) -> usize {
		let len = self.data.len();
		let first = core::cmp::min(dst.len(), len - offset);
		dst[..first].copy_from_slice(&self.data[offset..offset + first]);
		if first < dst.len() {
			let rem = dst.len() - first;
			dst[first..].copy_from_slice(&self.data[..rem]);
			rem % len
		} else {
			(offset + first) % len
		}
	}
}

// ---------------------------------------------------------------------------
// VmBusManager (vmbus.sys)
// ---------------------------------------------------------------------------

/// Lifecycle state of a VMBus channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VmBusChannelState {
	Offered,
	Open,
	Closed,
}

/// Guest Physical Address Descriptor List (GPADL) registered on a VMBus channel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GpadlDescriptor {
	pub gpadl_handle: u32,
	pub channel_id: u32,
	pub byte_offset: u32,
	pub byte_count: u32,
	pub pfn_array: Vec<u64>,
}

/// Metadata describing an offered VMBus channel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VmBusChannelOffer {
	pub channel_id: u32,
	pub device_type: VmBusDeviceType,
	pub interface_guid: VmBusGuid,
	pub instance_guid: VmBusGuid,
	pub connection_id: u32,
	pub monitor_id: u8,
	pub state: VmBusChannelState,
	pub ring_gpadl_handle: Option<u32>,
}

/// Active VMBus channel with bidirectional ring buffers and GPADL table.
#[derive(Debug)]
pub struct VmBusChannel {
	pub offer: VmBusChannelOffer,
	pub user_data: Vec<u8>,
	pub tx_ring: Option<VmBusRingBuffer>,
	pub rx_ring: Option<VmBusRingBuffer>,
	pub gpadls: BTreeMap<u32, GpadlDescriptor>,
}

/// VMBus bus driver (`vmbus.sys`) managing synthetic channel offers, GPADLs,
/// and per-channel ring buffers.
#[derive(Debug)]
pub struct VmBusManager {
	next_channel_id: u32,
	next_gpadl_handle: u32,
	channels: BTreeMap<u32, VmBusChannel>,
}

impl VmBusManager {
	/// Creates a new VMBus manager with no channels offered.
	pub fn new() -> Self {
		Self {
			next_channel_id: 1,
			next_gpadl_handle: 1,
			channels: BTreeMap::new(),
		}
	}

	/// Offers a new synthetic VMBus device channel and returns its assigned `channel_id` (relid).
	pub fn offer_channel(
		&mut self,
		device_type: VmBusDeviceType,
		instance_guid: VmBusGuid,
		connection_id: u32,
		monitor_id: u8,
	) -> Result<u32, VirtHypervError> {
		let channel_id = self.next_channel_id;
		self.next_channel_id = self
			.next_channel_id
			.checked_add(1)
			.ok_or(VirtHypervError::InsufficientResources)?;

		let offer = VmBusChannelOffer {
			channel_id,
			device_type,
			interface_guid: device_type.interface_guid(),
			instance_guid,
			connection_id,
			monitor_id,
			state: VmBusChannelState::Offered,
			ring_gpadl_handle: None,
		};

		self.channels.insert(
			channel_id,
			VmBusChannel {
				offer,
				user_data: Vec::new(),
				tx_ring: None,
				rx_ring: None,
				gpadls: BTreeMap::new(),
			},
		);
		Ok(channel_id)
	}

	/// Establishes a Guest Physical Address Descriptor List (GPADL) on an existing channel.
	pub fn establish_gpadl(
		&mut self,
		channel_id: u32,
		byte_offset: u32,
		byte_count: u32,
		pfn_array: Vec<u64>,
	) -> Result<u32, VirtHypervError> {
		if byte_count == 0 || pfn_array.is_empty() {
			return Err(VirtHypervError::InvalidParameter);
		}
		let ch = self
			.channels
			.get_mut(&channel_id)
			.ok_or(VirtHypervError::ChannelNotFound)?;
		if ch.offer.state == VmBusChannelState::Closed {
			return Err(VirtHypervError::ChannelClosed);
		}

		let gpadl_handle = self.next_gpadl_handle;
		self.next_gpadl_handle = self
			.next_gpadl_handle
			.checked_add(1)
			.ok_or(VirtHypervError::InsufficientResources)?;

		ch.gpadls.insert(
			gpadl_handle,
			GpadlDescriptor {
				gpadl_handle,
				channel_id,
				byte_offset,
				byte_count,
				pfn_array,
			},
		);
		Ok(gpadl_handle)
	}

	/// Tears down a previously established GPADL on a channel.
	pub fn teardown_gpadl(
		&mut self,
		channel_id: u32,
		gpadl_handle: u32,
	) -> Result<(), VirtHypervError> {
		let ch = self
			.channels
			.get_mut(&channel_id)
			.ok_or(VirtHypervError::ChannelNotFound)?;
		if ch.gpadls.remove(&gpadl_handle).is_none() {
			return Err(VirtHypervError::GpadlNotFound);
		}
		if ch.offer.ring_gpadl_handle == Some(gpadl_handle) {
			ch.offer.ring_gpadl_handle = None;
		}
		Ok(())
	}

	/// Opens an offered VMBus channel, allocating its outbound (`tx_ring`) and
	/// inbound (`rx_ring`) ring buffers and registering a backing ring GPADL.
	/// Returns the newly assigned ring GPADL handle.
	pub fn open_channel(
		&mut self,
		channel_id: u32,
		tx_ring_size: usize,
		rx_ring_size: usize,
		user_data: &[u8],
	) -> Result<u32, VirtHypervError> {
		let tx_ring = VmBusRingBuffer::new(tx_ring_size)?;
		let rx_ring = VmBusRingBuffer::new(rx_ring_size)?;

		{
			let ch = self
				.channels
				.get(&channel_id)
				.ok_or(VirtHypervError::ChannelNotFound)?;
			if ch.offer.state == VmBusChannelState::Open {
				return Err(VirtHypervError::ChannelAlreadyOpen);
			}
			if ch.offer.state == VmBusChannelState::Closed {
				return Err(VirtHypervError::ChannelClosed);
			}
		}

		// Synthesize page frame numbers for the ring buffer GPADL (control + data pages).
		let total_bytes = (tx_ring_size + rx_ring_size + 2 * VMBUS_MIN_RING_SIZE) as u32;
		let page_count = (total_bytes as usize).div_ceil(VMBUS_MIN_RING_SIZE);
		let base_pfn = 0x1000u64 + (channel_id as u64) * 0x100;
		let pfns: Vec<u64> = (0..page_count as u64).map(|i| base_pfn + i).collect();
		let ring_gpadl = self.establish_gpadl(channel_id, 0, total_bytes, pfns)?;

		let ch = self
			.channels
			.get_mut(&channel_id)
			.ok_or(VirtHypervError::ChannelNotFound)?;
		ch.tx_ring = Some(tx_ring);
		ch.rx_ring = Some(rx_ring);
		ch.user_data = user_data.to_vec();
		ch.offer.ring_gpadl_handle = Some(ring_gpadl);
		ch.offer.state = VmBusChannelState::Open;
		Ok(ring_gpadl)
	}

	/// Guest-side send: writes a framed VMBus packet into the channel's outbound `tx_ring`.
	pub fn send_packet(
		&mut self,
		channel_id: u32,
		packet_type: u16,
		flags: u16,
		trans_id: u64,
		payload: &[u8],
	) -> Result<(), VirtHypervError> {
		let ch = self
			.channels
			.get_mut(&channel_id)
			.ok_or(VirtHypervError::ChannelNotFound)?;
		if ch.offer.state != VmBusChannelState::Open {
			return Err(VirtHypervError::ChannelNotOpen);
		}
		let ring = ch.tx_ring.as_mut().ok_or(VirtHypervError::ChannelNotOpen)?;
		ring.write_packet(packet_type, flags, trans_id, payload)
	}

	/// Guest-side receive: reads the next framed VMBus packet from the channel's inbound `rx_ring`.
	pub fn recv_packet(&self, channel_id: u32) -> Result<Option<VmBusPacket>, VirtHypervError> {
		let ch = self
			.channels
			.get(&channel_id)
			.ok_or(VirtHypervError::ChannelNotFound)?;
		if ch.offer.state != VmBusChannelState::Open {
			return Err(VirtHypervError::ChannelNotOpen);
		}
		let ring = ch.rx_ring.as_ref().ok_or(VirtHypervError::ChannelNotOpen)?;
		ring.read_packet()
	}

	/// Host-side receive: reads the next guest-sent packet from the channel's `tx_ring`.
	pub fn host_recv_packet(&self, channel_id: u32) -> Result<Option<VmBusPacket>, VirtHypervError> {
		let ch = self
			.channels
			.get(&channel_id)
			.ok_or(VirtHypervError::ChannelNotFound)?;
		if ch.offer.state != VmBusChannelState::Open {
			return Err(VirtHypervError::ChannelNotOpen);
		}
		let ring = ch.tx_ring.as_ref().ok_or(VirtHypervError::ChannelNotOpen)?;
		ring.read_packet()
	}

	/// Host-side send: delivers a packet (such as `VMPACKET_COMP` or `VMPACKET_DATA_INBAND`)
	/// into the channel's inbound `rx_ring` for the guest to consume.
	pub fn host_send_packet(
		&mut self,
		channel_id: u32,
		packet_type: u16,
		flags: u16,
		trans_id: u64,
		payload: &[u8],
	) -> Result<(), VirtHypervError> {
		let ch = self
			.channels
			.get_mut(&channel_id)
			.ok_or(VirtHypervError::ChannelNotFound)?;
		if ch.offer.state != VmBusChannelState::Open {
			return Err(VirtHypervError::ChannelNotOpen);
		}
		let ring = ch.rx_ring.as_mut().ok_or(VirtHypervError::ChannelNotOpen)?;
		ring.write_packet(packet_type, flags, trans_id, payload)
	}

	/// Closes a VMBus channel, releasing its ring buffers and GPADLs.
	pub fn close_channel(&mut self, channel_id: u32) -> Result<(), VirtHypervError> {
		let ch = self
			.channels
			.get_mut(&channel_id)
			.ok_or(VirtHypervError::ChannelNotFound)?;
		ch.tx_ring = None;
		ch.rx_ring = None;
		ch.gpadls.clear();
		ch.offer.ring_gpadl_handle = None;
		ch.offer.state = VmBusChannelState::Closed;
		Ok(())
	}

	/// Looks up a channel by `channel_id`.
	pub fn get_channel(&self, channel_id: u32) -> Option<&VmBusChannel> {
		self.channels.get(&channel_id)
	}

	/// Returns offers for all channels registered with the manager.
	pub fn list_offers(&self) -> Vec<VmBusChannelOffer> {
		self.channels.values().map(|c| c.offer.clone()).collect()
	}

	/// Returns all channel IDs matching the requested synthetic device class.
	pub fn channels_by_type(&self, device_type: VmBusDeviceType) -> Vec<u32> {
		self.channels
			.values()
			.filter(|c| c.offer.device_type == device_type)
			.map(|c| c.offer.channel_id)
			.collect()
	}
}

impl Default for VmBusManager {
	fn default() -> Self {
		Self::new()
	}
}

// ---------------------------------------------------------------------------
// HypercallDispatcher (winhv.sys)
// ---------------------------------------------------------------------------

/// Decoded Hyper-V hypercall input control word (`HvCallInput`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HvHypercallInput {
	pub call_code: u16,
	pub fast: bool,
	pub rep_count: u16,
	pub rep_start_index: u16,
}

impl HvHypercallInput {
	/// Packs this control word into the 64-bit Hyper-V RCX input register format.
	pub const fn encode(self) -> u64 {
		(self.call_code as u64)
			| ((self.fast as u64) << 16)
			| (((self.rep_count as u64) & 0x0FFF) << 32)
			| (((self.rep_start_index as u64) & 0x0FFF) << 48)
	}

	/// Unpacks a 64-bit Hyper-V RCX hypercall input register value.
	pub const fn decode(raw: u64) -> Self {
		Self {
			call_code: (raw & 0xFFFF) as u16,
			fast: ((raw >> 16) & 1) != 0,
			rep_count: ((raw >> 32) & 0x0FFF) as u16,
			rep_start_index: ((raw >> 48) & 0x0FFF) as u16,
		}
	}
}

/// Hyper-V hypercall output result word (`HvCallOutput`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HvHypercallResult {
	pub status: u16,
	pub reps_completed: u16,
}

impl HvHypercallResult {
	pub const fn ok(reps_completed: u16) -> Self {
		Self {
			status: HV_STATUS_SUCCESS,
			reps_completed,
		}
	}

	pub const fn err(status: u16) -> Self {
		Self {
			status,
			reps_completed: 0,
		}
	}

	/// Packs this result into the 64-bit Hyper-V RAX output register format.
	pub const fn encode(self) -> u64 {
		(self.status as u64) | (((self.reps_completed as u64) & 0x0FFF) << 32)
	}
}

/// Message delivered via `HvCallPostMessage` (`0x005C`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HvPostedMessage {
	pub connection_id: u32,
	pub message_type: u32,
	pub payload: Vec<u8>,
}

/// Recorded virtual TLB flush operation (`0x0002` / `0x0003`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HvTlbFlushRecord {
	pub address_space: u64,
	pub flags: u64,
	pub processor_mask: u64,
	pub gva_ranges: Vec<u64>,
}

/// Hyper-V hypercall dispatcher (`winhv.sys`).
#[derive(Debug)]
pub struct HypercallDispatcher {
	/// Registered SynIC message connection IDs and their queued messages.
	message_ports: BTreeMap<u32, VecDeque<HvPostedMessage>>,
	/// Registered SynIC event connection IDs and their signaled flag numbers.
	event_ports: BTreeMap<u32, VecDeque<u16>>,
	/// Pending synthetic cluster IPIs per virtual processor index.
	pending_ipis: BTreeMap<u32, VecDeque<u32>>,
	/// Recorded TLB flush operations.
	tlb_flushes: Vec<HvTlbFlushRecord>,
	/// Per-VP count of `HvCallNotifyLongSpinWait` calls and last spin count.
	spin_wait_counts: BTreeMap<u32, (u64, u32)>,
	/// Maximum number of virtual processors in the partition (1..=64).
	vp_count: u32,
	/// Total hypercalls dispatched.
	total_calls: u64,
}

impl HypercallDispatcher {
	/// Creates a hypercall dispatcher for a partition with `vp_count` virtual processors.
	pub fn new(vp_count: u32) -> Self {
		let clamped = vp_count.clamp(1, 64);
		Self {
			message_ports: BTreeMap::new(),
			event_ports: BTreeMap::new(),
			pending_ipis: BTreeMap::new(),
			tlb_flushes: Vec::new(),
			spin_wait_counts: BTreeMap::new(),
			vp_count: clamped,
			total_calls: 0,
		}
	}

	/// Registers a valid SynIC message connection ID for `HvCallPostMessage`.
	pub fn register_message_connection(&mut self, connection_id: u32) {
		self.message_ports.entry(connection_id).or_default();
	}

	/// Registers a valid SynIC event connection ID for `HvCallSignalEvent`.
	pub fn register_event_connection(&mut self, connection_id: u32) {
		self.event_ports.entry(connection_id).or_default();
	}

	/// `HvCallPostMessage` (`0x005C`): posts up to 240 bytes to a SynIC message connection.
	pub fn post_message(
		&mut self,
		connection_id: u32,
		message_type: u32,
		payload: &[u8],
	) -> HvHypercallResult {
		self.total_calls += 1;
		if payload.len() > HV_MESSAGE_PAYLOAD_BYTE_COUNT {
			return HvHypercallResult::err(HV_STATUS_INVALID_PARAMETER);
		}
		let Some(queue) = self.message_ports.get_mut(&connection_id) else {
			return HvHypercallResult::err(HV_STATUS_INVALID_CONNECTION_ID);
		};
		queue.push_back(HvPostedMessage {
			connection_id,
			message_type,
			payload: payload.to_vec(),
		});
		HvHypercallResult::ok(0)
	}

	/// `HvCallSignalEvent` (`0x005D`): signals an event flag on a SynIC event connection.
	pub fn signal_event(&mut self, connection_id: u32, flag_number: u16) -> HvHypercallResult {
		self.total_calls += 1;
		let Some(queue) = self.event_ports.get_mut(&connection_id) else {
			return HvHypercallResult::err(HV_STATUS_INVALID_CONNECTION_ID);
		};
		queue.push_back(flag_number);
		HvHypercallResult::ok(0)
	}

	/// `HvCallFlushVirtualAddressSpace` (`0x0002`): flushes TLB entries for an address space.
	pub fn flush_virtual_address_space(
		&mut self,
		address_space: u64,
		flags: u64,
		processor_mask: u64,
	) -> HvHypercallResult {
		self.total_calls += 1;
		if (flags & HV_FLUSH_ALL_PROCESSORS) == 0 && processor_mask == 0 {
			return HvHypercallResult::err(HV_STATUS_INVALID_PARAMETER);
		}
		self.tlb_flushes.push(HvTlbFlushRecord {
			address_space,
			flags,
			processor_mask,
			gva_ranges: Vec::new(),
		});
		HvHypercallResult::ok(0)
	}

	/// `HvCallFlushVirtualAddressList` (`0x0003`): flushes specific GVA ranges from the TLB.
	pub fn flush_virtual_address_list(
		&mut self,
		address_space: u64,
		flags: u64,
		processor_mask: u64,
		gva_ranges: &[u64],
	) -> HvHypercallResult {
		self.total_calls += 1;
		if gva_ranges.is_empty()
			|| ((flags & HV_FLUSH_ALL_PROCESSORS) == 0 && processor_mask == 0)
		{
			return HvHypercallResult::err(HV_STATUS_INVALID_PARAMETER);
		}
		self.tlb_flushes.push(HvTlbFlushRecord {
			address_space,
			flags,
			processor_mask,
			gva_ranges: gva_ranges.to_vec(),
		});
		HvHypercallResult::ok(gva_ranges.len().min(u16::MAX as usize) as u16)
	}

	/// `HvCallNotifyLongSpinWait` (`0x0008`): notifies the hypervisor of spinlock contention.
	pub fn notify_long_spin_wait(&mut self, vp_index: u32, spin_count: u32) -> HvHypercallResult {
		self.total_calls += 1;
		if vp_index >= self.vp_count {
			return HvHypercallResult::err(HV_STATUS_INVALID_VP_INDEX);
		}
		let entry = self.spin_wait_counts.entry(vp_index).or_insert((0, 0));
		entry.0 += 1;
		entry.1 = spin_count;
		HvHypercallResult::ok(0)
	}

	/// `HvCallSendSyntheticClusterIpi` (`0x000B`): injects an interrupt `vector` to all
	/// virtual processors set in `processor_mask`.
	pub fn send_synthetic_cluster_ipi(
		&mut self,
		vector: u32,
		processor_mask: u64,
	) -> HvHypercallResult {
		self.total_calls += 1;
		if vector < 16 || vector > 255 || processor_mask == 0 {
			return HvHypercallResult::err(HV_STATUS_INVALID_PARAMETER);
		}
		let valid_mask = if self.vp_count >= 64 {
			u64::MAX
		} else {
			(1u64 << self.vp_count) - 1
		};
		if (processor_mask & !valid_mask) != 0 {
			return HvHypercallResult::err(HV_STATUS_INVALID_VP_INDEX);
		}

		for vp in 0..self.vp_count {
			if (processor_mask & (1u64 << vp)) != 0 {
				self.pending_ipis.entry(vp).or_default().push_back(vector);
			}
		}
		HvHypercallResult::ok(0)
	}

	/// Raw TLFS hypercall entry point decoding the 64-bit `input_control` word and
	/// binary input buffer for all supported `winhv.sys` hypercalls.
	pub fn dispatch_raw(
		&mut self,
		caller_vp: u32,
		input_control: u64,
		input_buf: &[u8],
	) -> HvHypercallResult {
		let ctl = HvHypercallInput::decode(input_control);
		match ctl.call_code {
			HV_CALL_POST_MESSAGE => {
				// Layout: connection_id (u32), reserved (u32), message_type (u32),
				// payload_size (u32), payload ([u8; payload_size]).
				if input_buf.len() < 16 {
					self.total_calls += 1;
					return HvHypercallResult::err(HV_STATUS_INVALID_HYPERCALL_INPUT);
				}
				let conn_id = u32::from_le_bytes([
					input_buf[0],
					input_buf[1],
					input_buf[2],
					input_buf[3],
				]);
				let msg_type = u32::from_le_bytes([
					input_buf[8],
					input_buf[9],
					input_buf[10],
					input_buf[11],
				]);
				let payload_size = u32::from_le_bytes([
					input_buf[12],
					input_buf[13],
					input_buf[14],
					input_buf[15],
				]) as usize;
				if payload_size > HV_MESSAGE_PAYLOAD_BYTE_COUNT || 16 + payload_size > input_buf.len()
				{
					self.total_calls += 1;
					return HvHypercallResult::err(HV_STATUS_INVALID_PARAMETER);
				}
				self.post_message(conn_id, msg_type, &input_buf[16..16 + payload_size])
			}
			HV_CALL_SIGNAL_EVENT => {
				// Layout: connection_id (u32), flag_number (u16), rsvd (u16).
				if input_buf.len() < 8 {
					self.total_calls += 1;
					return HvHypercallResult::err(HV_STATUS_INVALID_HYPERCALL_INPUT);
				}
				let conn_id = u32::from_le_bytes([
					input_buf[0],
					input_buf[1],
					input_buf[2],
					input_buf[3],
				]);
				let flag_number = u16::from_le_bytes([input_buf[4], input_buf[5]]);
				self.signal_event(conn_id, flag_number)
			}
			HV_CALL_FLUSH_VIRTUAL_ADDRESS_SPACE => {
				// Layout: address_space (u64), flags (u64), processor_mask (u64).
				if input_buf.len() < 24 {
					self.total_calls += 1;
					return HvHypercallResult::err(HV_STATUS_INVALID_HYPERCALL_INPUT);
				}
				let addr_space = u64::from_le_bytes(input_buf[0..8].try_into().unwrap());
				let flags = u64::from_le_bytes(input_buf[8..16].try_into().unwrap());
				let mask = u64::from_le_bytes(input_buf[16..24].try_into().unwrap());
				self.flush_virtual_address_space(addr_space, flags, mask)
			}
			HV_CALL_FLUSH_VIRTUAL_ADDRESS_LIST => {
				// Layout: address_space (u64), flags (u64), processor_mask (u64), gva_list ([u64]).
				if input_buf.len() < 24 {
					self.total_calls += 1;
					return HvHypercallResult::err(HV_STATUS_INVALID_HYPERCALL_INPUT);
				}
				let addr_space = u64::from_le_bytes(input_buf[0..8].try_into().unwrap());
				let flags = u64::from_le_bytes(input_buf[8..16].try_into().unwrap());
				let mask = u64::from_le_bytes(input_buf[16..24].try_into().unwrap());
				let gva_bytes = &input_buf[24..];
				if (gva_bytes.len() & 7) != 0 {
					self.total_calls += 1;
					return HvHypercallResult::err(HV_STATUS_INVALID_ALIGNMENT);
				}
				let count = if ctl.rep_count > 0 {
					(ctl.rep_count as usize).min(gva_bytes.len() / 8)
				} else {
					gva_bytes.len() / 8
				};
				let mut gvas = Vec::with_capacity(count);
				for i in 0..count {
					let off = i * 8;
					gvas.push(u64::from_le_bytes(gva_bytes[off..off + 8].try_into().unwrap()));
				}
				self.flush_virtual_address_list(addr_space, flags, mask, &gvas)
			}
			HV_CALL_NOTIFY_LONG_SPIN_WAIT => {
				// Layout: spin_count (u32).
				if input_buf.len() < 4 {
					self.total_calls += 1;
					return HvHypercallResult::err(HV_STATUS_INVALID_HYPERCALL_INPUT);
				}
				let spin_count = u32::from_le_bytes([
					input_buf[0],
					input_buf[1],
					input_buf[2],
					input_buf[3],
				]);
				self.notify_long_spin_wait(caller_vp, spin_count)
			}
			HV_CALL_SEND_SYNTHETIC_CLUSTER_IPI => {
				// Layout: vector (u32), reserved (u32), processor_mask (u64).
				if input_buf.len() < 16 {
					self.total_calls += 1;
					return HvHypercallResult::err(HV_STATUS_INVALID_HYPERCALL_INPUT);
				}
				let vector = u32::from_le_bytes([
					input_buf[0],
					input_buf[1],
					input_buf[2],
					input_buf[3],
				]);
				let mask = u64::from_le_bytes(input_buf[8..16].try_into().unwrap());
				self.send_synthetic_cluster_ipi(vector, mask)
			}
			_ => {
				self.total_calls += 1;
				HvHypercallResult::err(HV_STATUS_INVALID_HYPERCALL_CODE)
			}
		}
	}

	/// Pops the next posted message from a SynIC connection queue.
	pub fn pop_message(&mut self, connection_id: u32) -> Option<HvPostedMessage> {
		self.message_ports.get_mut(&connection_id)?.pop_front()
	}

	/// Pops the next signaled event flag from a SynIC event connection queue.
	pub fn pop_event(&mut self, connection_id: u32) -> Option<u16> {
		self.event_ports.get_mut(&connection_id)?.pop_front()
	}

	/// Pops the next pending synthetic IPI vector for `vp_index`.
	pub fn pop_ipi(&mut self, vp_index: u32) -> Option<u32> {
		self.pending_ipis.get_mut(&vp_index)?.pop_front()
	}

	/// Returns recorded TLB flush operations.
	pub fn tlb_flushes(&self) -> &[HvTlbFlushRecord] {
		&self.tlb_flushes
	}

	/// Returns `(notifications, last_spin_count)` for `vp_index`.
	pub fn spin_wait_stats(&self, vp_index: u32) -> (u64, u32) {
		self.spin_wait_counts.get(&vp_index).copied().unwrap_or((0, 0))
	}

	/// Total hypercalls dispatched so far.
	pub fn total_calls(&self) -> u64 {
		self.total_calls
	}
}
