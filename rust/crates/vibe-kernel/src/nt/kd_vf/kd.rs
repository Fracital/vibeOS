//! Kernel Debugger (`Kd*`) and `DbgPrintEx` subsystem.
//!
//! Provides:
//! - `DbgPrintBuffer`: component-ID + level bitmask filter table and bounded ring buffer
//!   for `DbgPrintEx` / `KdSetComponentFilter`.
//! - `KdStub`: software breakpoint table (`INT 3` / `0xCC` patching metadata) and
//!   Windows KD serial/transport `KD_PACKET` framing with checksum validation.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::{String, ToString};
use alloc::vec::Vec;

// Well-known NT DbgPrintEx component IDs (dpfilter.h).
pub const DPFLTR_SYSTEM_ID: u32 = 0;
pub const DPFLTR_SMSS_ID: u32 = 1;
pub const DPFLTR_SETUP_ID: u32 = 2;
pub const DPFLTR_NTFS_ID: u32 = 3;
pub const DPFLTR_FSTUB_ID: u32 = 4;
pub const DPFLTR_CRASHDUMP_ID: u32 = 5;
pub const DPFLTR_CDAUDIO_ID: u32 = 6;
pub const DPFLTR_CDROM_ID: u32 = 7;
pub const DPFLTR_CLASSPNP_ID: u32 = 8;
pub const DPFLTR_DISK_ID: u32 = 9;
pub const DPFLTR_IHVDRIVER_ID: u32 = 77;
pub const DPFLTR_IHVVIDEO_ID: u32 = 78;
pub const DPFLTR_IHVAUDIO_ID: u32 = 79;
pub const DPFLTR_IHVNETWORK_ID: u32 = 80;
pub const DPFLTR_NTOS_ID: u32 = 100;
pub const DPFLTR_DEFAULT_ID: u32 = 101;

// DbgPrintEx severity levels and bitmask flag.
pub const DPFLTR_ERROR_LEVEL: u32 = 0;
pub const DPFLTR_WARNING_LEVEL: u32 = 1;
pub const DPFLTR_TRACE_LEVEL: u32 = 2;
pub const DPFLTR_INFO_LEVEL: u32 = 3;
/// When set on the `level` argument to `dbg_print_ex`, the lower 31 bits are
/// interpreted directly as a bitmask rather than a shift index.
pub const DPFLTR_MASK: u32 = 0x8000_0000;

// KD_PACKET framing constants (windbgkd.h).
pub const PACKET_LEADER: u32 = 0x3030_3030;
pub const CONTROL_PACKET_LEADER: u32 = 0x6969_6969;
pub const PACKET_TRAILING_BYTE: u8 = 0xAA;
pub const INITIAL_PACKET_ID: u32 = 0x8080_0000;
pub const SYNC_PACKET_ID: u32 = 0x0000_0800;
pub const KD_PACKET_HEADER_SIZE: usize = 16;
pub const KD_MAX_PAYLOAD_SIZE: usize = u16::MAX as usize;

pub const PACKET_TYPE_UNUSED: u16 = 0;
pub const PACKET_TYPE_KD_STATE_CHANGE32: u16 = 1;
pub const PACKET_TYPE_KD_STATE_MANIPULATE: u16 = 2;
pub const PACKET_TYPE_KD_DEBUG_IO: u16 = 3;
pub const PACKET_TYPE_KD_ACKNOWLEDGE: u16 = 4;
pub const PACKET_TYPE_KD_RESEND: u16 = 5;
pub const PACKET_TYPE_KD_RESET: u16 = 6;
pub const PACKET_TYPE_KD_STATE_CHANGE64: u16 = 7;

/// Software breakpoint opcode on x86/x86_64 (`INT 3`).
pub const KD_BREAKPOINT_OPCODE: u8 = 0xCC;

/// A single filtered debug print entry stored in `DbgPrintBuffer`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DbgPrintEntry {
	pub seq: u64,
	pub component_id: u32,
	pub level: u32,
	pub message: String,
}

/// Bounded ring buffer and component filter table for `DbgPrintEx`.
#[derive(Debug, Clone)]
pub struct DbgPrintBuffer {
	capacity: usize,
	default_mask: u32,
	filters: BTreeMap<u32, u32>,
	entries: VecDeque<DbgPrintEntry>,
	next_seq: u64,
	dropped_count: u64,
}

impl DbgPrintBuffer {
	/// Creates a new `DbgPrintBuffer` with the given entry capacity.
	/// By default, only `DPFLTR_ERROR_LEVEL` (bit 0) is enabled for components
	/// without an explicit filter override, matching Windows kernel defaults.
	pub fn new(capacity: usize) -> Self {
		let cap = capacity.max(1);
		let mut filters = BTreeMap::new();
		let error_mask = 1u32 << DPFLTR_ERROR_LEVEL;
		filters.insert(DPFLTR_DEFAULT_ID, error_mask);
		filters.insert(DPFLTR_NTOS_ID, error_mask);
		filters.insert(DPFLTR_IHVDRIVER_ID, error_mask);
		Self {
			capacity: cap,
			default_mask: error_mask,
			filters,
			entries: VecDeque::with_capacity(cap),
			next_seq: 1,
			dropped_count: 0,
		}
	}

	/// Sets the bitmask filter for a component ID (`KdSetComponentFilter`).
	pub fn kd_set_component_filter(&mut self, component_id: u32, mask: u32) {
		self.filters.insert(component_id, mask);
	}

	/// Queries the active bitmask filter for a component ID (`KdQueryComponentFilter`).
	pub fn kd_query_component_filter(&self, component_id: u32) -> u32 {
		self.filters
			.get(&component_id)
			.copied()
			.unwrap_or(self.default_mask)
	}

	/// Sets the fallback mask used for components without an explicit entry.
	pub fn set_default_mask(&mut self, mask: u32) {
		self.default_mask = mask;
	}

	/// Evaluates whether a message for `(component_id, level)` passes the filter table.
	pub fn should_emit(&self, component_id: u32, level: u32) -> bool {
		let active_mask = self.kd_query_component_filter(component_id);
		let effective_level_mask = if (level & DPFLTR_MASK) != 0 {
			level & !DPFLTR_MASK
		} else if level < 32 {
			1u32 << level
		} else {
			0
		};
		(active_mask & effective_level_mask) != 0
	}

	/// Emits a debug message if permitted by the component filter table.
	/// Returns `true` if the message was recorded, `false` if suppressed.
	pub fn dbg_print_ex(&mut self, component_id: u32, level: u32, message: &str) -> bool {
		if !self.should_emit(component_id, level) {
			return false;
		}
		if self.entries.len() == self.capacity {
			self.entries.pop_front();
			self.dropped_count += 1;
		}
		let seq = self.next_seq;
		self.next_seq += 1;
		self.entries.push_back(DbgPrintEntry {
			seq,
			component_id,
			level,
			message: message.to_string(),
		});
		true
	}

	pub fn entries(&self) -> &VecDeque<DbgPrintEntry> {
		&self.entries
	}

	pub fn len(&self) -> usize {
		self.entries.len()
	}

	pub fn is_empty(&self) -> bool {
		self.entries.is_empty()
	}

	pub fn capacity(&self) -> usize {
		self.capacity
	}

	pub fn dropped_count(&self) -> u64 {
		self.dropped_count
	}

	pub fn drain(&mut self) -> Vec<DbgPrintEntry> {
		self.entries.drain(..).collect()
	}

	pub fn clear(&mut self) {
		self.entries.clear();
	}
}

/// Errors returned by `KdStub` and `KdPacket` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KdError {
	BreakpointAlreadyExists(u64),
	BreakpointNotFound(u32),
	InvalidPacketLeader(u32),
	TruncatedPacket { expected: usize, actual: usize },
	ChecksumMismatch { expected: u32, actual: u32 },
	InvalidTrailingByte(u8),
	PacketTooLarge(usize),
}

/// Wire representation of a 16-byte `KD_PACKET` header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KdPacketHeader {
	pub packet_leader: u32,
	pub packet_type: u16,
	pub byte_count: u16,
	pub packet_id: u32,
	pub checksum: u32,
}

impl KdPacketHeader {
	pub fn encode(&self) -> [u8; KD_PACKET_HEADER_SIZE] {
		let mut out = [0u8; KD_PACKET_HEADER_SIZE];
		out[0..4].copy_from_slice(&self.packet_leader.to_le_bytes());
		out[4..6].copy_from_slice(&self.packet_type.to_le_bytes());
		out[6..8].copy_from_slice(&self.byte_count.to_le_bytes());
		out[8..12].copy_from_slice(&self.packet_id.to_le_bytes());
		out[12..16].copy_from_slice(&self.checksum.to_le_bytes());
		out
	}

	pub fn decode(bytes: &[u8]) -> Result<Self, KdError> {
		if bytes.len() < KD_PACKET_HEADER_SIZE {
			return Err(KdError::TruncatedPacket {
				expected: KD_PACKET_HEADER_SIZE,
				actual: bytes.len(),
			});
		}
		let packet_leader = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
		if packet_leader != PACKET_LEADER && packet_leader != CONTROL_PACKET_LEADER {
			return Err(KdError::InvalidPacketLeader(packet_leader));
		}
		let packet_type = u16::from_le_bytes([bytes[4], bytes[5]]);
		let byte_count = u16::from_le_bytes([bytes[6], bytes[7]]);
		let packet_id = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
		let checksum = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
		Ok(Self {
			packet_leader,
			packet_type,
			byte_count,
			packet_id,
			checksum,
		})
	}
}

/// Computes the standard Windows KD byte-sum checksum.
pub fn kd_compute_checksum(data: &[u8]) -> u32 {
	let mut sum: u32 = 0;
	for &b in data {
		sum = sum.wrapping_add(b as u32);
	}
	sum
}

/// A framed KD protocol packet (`KD_PACKET` header + payload).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KdPacket {
	pub header: KdPacketHeader,
	pub payload: Vec<u8>,
}

impl KdPacket {
	/// Constructs a data packet (`PACKET_LEADER`) with computed checksum.
	pub fn data(packet_type: u16, packet_id: u32, payload: Vec<u8>) -> Result<Self, KdError> {
		if payload.len() > KD_MAX_PAYLOAD_SIZE {
			return Err(KdError::PacketTooLarge(payload.len()));
		}
		let checksum = kd_compute_checksum(&payload);
		Ok(Self {
			header: KdPacketHeader {
				packet_leader: PACKET_LEADER,
				packet_type,
				byte_count: payload.len() as u16,
				packet_id,
				checksum,
			},
			payload,
		})
	}

	/// Constructs a control packet (`CONTROL_PACKET_LEADER`, no payload or trailing byte).
	pub fn control(packet_type: u16, packet_id: u32) -> Self {
		Self {
			header: KdPacketHeader {
				packet_leader: CONTROL_PACKET_LEADER,
				packet_type,
				byte_count: 0,
				packet_id,
				checksum: 0,
			},
			payload: Vec::new(),
		}
	}

	/// Encodes the packet into its wire byte sequence.
	pub fn encode(&self) -> Vec<u8> {
		let has_trailer = self.header.packet_leader == PACKET_LEADER;
		let total = KD_PACKET_HEADER_SIZE + self.payload.len() + usize::from(has_trailer);
		let mut buf = Vec::with_capacity(total);
		buf.extend_from_slice(&self.header.encode());
		buf.extend_from_slice(&self.payload);
		if has_trailer {
			buf.push(PACKET_TRAILING_BYTE);
		}
		buf
	}

	/// Decodes and validates a wire byte sequence into a `KdPacket`.
	pub fn decode(bytes: &[u8]) -> Result<Self, KdError> {
		let header = KdPacketHeader::decode(bytes)?;
		let payload_len = header.byte_count as usize;
		let is_data = header.packet_leader == PACKET_LEADER;
		let expected_len = KD_PACKET_HEADER_SIZE + payload_len + usize::from(is_data);
		if bytes.len() < expected_len {
			return Err(KdError::TruncatedPacket {
				expected: expected_len,
				actual: bytes.len(),
			});
		}
		let payload = bytes[KD_PACKET_HEADER_SIZE..KD_PACKET_HEADER_SIZE + payload_len].to_vec();
		if is_data {
			let trailer = bytes[KD_PACKET_HEADER_SIZE + payload_len];
			if trailer != PACKET_TRAILING_BYTE {
				return Err(KdError::InvalidTrailingByte(trailer));
			}
			let computed = kd_compute_checksum(&payload);
			if computed != header.checksum {
				return Err(KdError::ChecksumMismatch {
					expected: header.checksum,
					actual: computed,
				});
			}
		}
		Ok(Self { header, payload })
	}
}

/// Software breakpoint table entry managed by `KdStub`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KdBreakpoint {
	pub handle: u32,
	pub address: u64,
	pub saved_byte: u8,
	pub enabled: bool,
	pub hit_count: u64,
}

/// Kernel Debugger stub managing software breakpoints and KD packet framing.
#[derive(Debug, Clone)]
pub struct KdStub {
	enabled: bool,
	next_bp_handle: u32,
	next_packet_id: u32,
	breakpoints: BTreeMap<u32, KdBreakpoint>,
	address_to_handle: BTreeMap<u64, u32>,
	tx_queue: VecDeque<KdPacket>,
}

impl KdStub {
	pub fn new() -> Self {
		Self {
			enabled: true,
			next_bp_handle: 1,
			next_packet_id: INITIAL_PACKET_ID,
			breakpoints: BTreeMap::new(),
			address_to_handle: BTreeMap::new(),
			tx_queue: VecDeque::new(),
		}
	}

	pub fn is_enabled(&self) -> bool {
		self.enabled
	}

	pub fn set_enabled(&mut self, enabled: bool) {
		self.enabled = enabled;
	}

	fn alloc_packet_id(&mut self) -> u32 {
		let id = self.next_packet_id;
		// Toggle the low sequence bit while keeping INITIAL_PACKET_ID set,
		// matching Windows KD alternating packet IDs.
		self.next_packet_id = (id ^ 1) | INITIAL_PACKET_ID;
		id
	}

	/// Registers a software breakpoint at `address`, storing `original_byte`
	/// that was replaced by `KD_BREAKPOINT_OPCODE` (`0xCC`).
	pub fn kd_add_breakpoint(
		&mut self,
		address: u64,
		original_byte: u8,
	) -> Result<u32, KdError> {
		if self.address_to_handle.contains_key(&address) {
			return Err(KdError::BreakpointAlreadyExists(address));
		}
		let handle = self.next_bp_handle;
		self.next_bp_handle += 1;
		self.breakpoints.insert(
			handle,
			KdBreakpoint {
				handle,
				address,
				saved_byte: original_byte,
				enabled: true,
				hit_count: 0,
			},
		);
		self.address_to_handle.insert(address, handle);
		Ok(handle)
	}

	/// Removes a breakpoint by handle and returns its record (including `saved_byte`
	/// so the caller can restore the original instruction byte).
	pub fn kd_remove_breakpoint(&mut self, handle: u32) -> Result<KdBreakpoint, KdError> {
		let bp = self
			.breakpoints
			.remove(&handle)
			.ok_or(KdError::BreakpointNotFound(handle))?;
		self.address_to_handle.remove(&bp.address);
		Ok(bp)
	}

	/// Enables or disables an existing breakpoint without removing it.
	pub fn kd_set_breakpoint_enabled(
		&mut self,
		handle: u32,
		enabled: bool,
	) -> Result<(), KdError> {
		let bp = self
			.breakpoints
			.get_mut(&handle)
			.ok_or(KdError::BreakpointNotFound(handle))?;
		bp.enabled = enabled;
		Ok(())
	}

	/// Looks up a breakpoint by handle.
	pub fn get_breakpoint(&self, handle: u32) -> Option<&KdBreakpoint> {
		self.breakpoints.get(&handle)
	}

	/// Looks up a breakpoint by virtual address.
	pub fn find_breakpoint_by_address(&self, address: u64) -> Option<&KdBreakpoint> {
		let handle = *self.address_to_handle.get(&address)?;
		self.breakpoints.get(&handle)
	}

	/// Number of installed breakpoints.
	pub fn breakpoint_count(&self) -> usize {
		self.breakpoints.len()
	}

	/// Handles a breakpoint trap at `address`. If an enabled breakpoint exists there,
	/// increments its hit counter, queues a `PACKET_TYPE_KD_STATE_CHANGE64` notification
	/// packet, and returns the updated breakpoint record.
	pub fn kd_hit_breakpoint(&mut self, address: u64) -> Option<KdBreakpoint> {
		let handle = *self.address_to_handle.get(&address)?;
		let bp = self.breakpoints.get_mut(&handle)?;
		if !bp.enabled {
			return None;
		}
		bp.hit_count += 1;
		let snapshot = bp.clone();

		// Queue a STATE_CHANGE64 notification carrying handle + address + hit_count.
		let mut payload = Vec::with_capacity(20);
		payload.extend_from_slice(&snapshot.handle.to_le_bytes());
		payload.extend_from_slice(&snapshot.address.to_le_bytes());
		payload.extend_from_slice(&snapshot.hit_count.to_le_bytes());
		if let Ok(pkt) = self.kd_send_packet(PACKET_TYPE_KD_STATE_CHANGE64, payload) {
			let _ = pkt;
		}
		Some(snapshot)
	}

	/// Frames and queues an outbound data packet of `packet_type`.
	pub fn kd_send_packet(
		&mut self,
		packet_type: u16,
		payload: Vec<u8>,
	) -> Result<KdPacket, KdError> {
		let id = self.alloc_packet_id();
		let pkt = KdPacket::data(packet_type, id, payload)?;
		self.tx_queue.push_back(pkt.clone());
		Ok(pkt)
	}

	/// Frames and queues a `PACKET_TYPE_KD_DEBUG_IO` packet (e.g. `DbgPrint` output).
	pub fn kd_send_debug_io(
		&mut self,
		api_number: u32,
		message: &[u8],
	) -> Result<KdPacket, KdError> {
		let mut payload = Vec::with_capacity(4 + message.len());
		payload.extend_from_slice(&api_number.to_le_bytes());
		payload.extend_from_slice(message);
		self.kd_send_packet(PACKET_TYPE_KD_DEBUG_IO, payload)
	}

	/// Frames and queues a `PACKET_TYPE_KD_STATE_MANIPULATE` packet.
	pub fn kd_send_state_manipulate(
		&mut self,
		api_number: u32,
		body: &[u8],
	) -> Result<KdPacket, KdError> {
		let mut payload = Vec::with_capacity(4 + body.len());
		payload.extend_from_slice(&api_number.to_le_bytes());
		payload.extend_from_slice(body);
		self.kd_send_packet(PACKET_TYPE_KD_STATE_MANIPULATE, payload)
	}

	/// Decodes an inbound KD packet. On valid data packets, queues a
	/// `PACKET_TYPE_KD_ACKNOWLEDGE` control packet. On checksum or framing failure,
	/// queues a `PACKET_TYPE_KD_RESEND` control packet and returns the error.
	pub fn kd_receive_packet(&mut self, raw: &[u8]) -> Result<KdPacket, KdError> {
		match KdPacket::decode(raw) {
			Ok(pkt) => {
				if pkt.header.packet_leader == PACKET_LEADER {
					self.tx_queue.push_back(KdPacket::control(
						PACKET_TYPE_KD_ACKNOWLEDGE,
						pkt.header.packet_id,
					));
				}
				Ok(pkt)
			}
			Err(err) => {
				self.tx_queue
					.push_back(KdPacket::control(PACKET_TYPE_KD_RESEND, 0));
				Err(err)
			}
		}
	}

	/// Drains all queued outbound packets.
	pub fn take_tx_queue(&mut self) -> Vec<KdPacket> {
		self.tx_queue.drain(..).collect()
	}
}

impl Default for KdStub {
	fn default() -> Self {
		Self::new()
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn dbg_print_filter_and_ring_eviction() {
		let mut buf = DbgPrintBuffer::new(3);
		// Default mask only allows ERROR_LEVEL.
		assert!(buf.dbg_print_ex(DPFLTR_DEFAULT_ID, DPFLTR_ERROR_LEVEL, "err0"));
		assert!(!buf.dbg_print_ex(DPFLTR_DEFAULT_ID, DPFLTR_INFO_LEVEL, "suppressed"));

		// Enable INFO and WARNING for IHVDRIVER.
		buf.kd_set_component_filter(
			DPFLTR_IHVDRIVER_ID,
			(1 << DPFLTR_WARNING_LEVEL) | (1 << DPFLTR_INFO_LEVEL),
		);
		assert!(buf.dbg_print_ex(DPFLTR_IHVDRIVER_ID, DPFLTR_WARNING_LEVEL, "warn1"));
		assert!(buf.dbg_print_ex(DPFLTR_IHVDRIVER_ID, DPFLTR_INFO_LEVEL, "info2"));
		// Explicit DPFLTR_MASK bitmask mode.
		assert!(buf.dbg_print_ex(
			DPFLTR_IHVDRIVER_ID,
			DPFLTR_MASK | (1 << DPFLTR_INFO_LEVEL),
			"mask3"
		));

		assert_eq!(buf.len(), 3);
		assert_eq!(buf.dropped_count(), 1);
		let drained = buf.drain();
		assert_eq!(drained[0].message, "warn1");
		assert_eq!(drained[1].message, "info2");
		assert_eq!(drained[2].message, "mask3");
	}

	#[test]
	fn kd_breakpoints_and_state_change64() {
		let mut kd = KdStub::new();
		let h1 = kd.kd_add_breakpoint(0xFFFF_F800_0010_1000, 0x55).unwrap();
		assert_eq!(
			kd.kd_add_breakpoint(0xFFFF_F800_0010_1000, 0x55),
			Err(KdError::BreakpointAlreadyExists(0xFFFF_F800_0010_1000))
		);

		let hit = kd.kd_hit_breakpoint(0xFFFF_F800_0010_1000).unwrap();
		assert_eq!(hit.handle, h1);
		assert_eq!(hit.saved_byte, 0x55);
		assert_eq!(hit.hit_count, 1);

		let pkts = kd.take_tx_queue();
		assert_eq!(pkts.len(), 1);
		assert_eq!(pkts[0].header.packet_type, PACKET_TYPE_KD_STATE_CHANGE64);

		// Disable and verify hit is ignored.
		kd.kd_set_breakpoint_enabled(h1, false).unwrap();
		assert!(kd.kd_hit_breakpoint(0xFFFF_F800_0010_1000).is_none());

		let removed = kd.kd_remove_breakpoint(h1).unwrap();
		assert_eq!(removed.saved_byte, 0x55);
		assert_eq!(kd.breakpoint_count(), 0);
	}

	#[test]
	fn kd_packet_roundtrip_and_corruption() {
		let mut kd = KdStub::new();
		let pkt = kd
			.kd_send_state_manipulate(0x0000_3130, b"readmem")
			.unwrap();
		let wire = pkt.encode();
		let decoded = kd.kd_receive_packet(&wire).unwrap();
		assert_eq!(decoded, pkt);

		// Corrupt a payload byte and verify ChecksumMismatch + RESEND queued.
		let mut bad = wire.clone();
		bad[KD_PACKET_HEADER_SIZE] ^= 0xFF;
		assert!(matches!(
			kd.kd_receive_packet(&bad),
			Err(KdError::ChecksumMismatch { .. })
		));
		let tx = kd.take_tx_queue();
		assert_eq!(tx.last().unwrap().header.packet_type, PACKET_TYPE_KD_RESEND);

		// DEBUG_IO framing check.
		let dbg_pkt = kd.kd_send_debug_io(0x0000_3230, b"hello kd").unwrap();
		let wire_dbg = dbg_pkt.encode();
		assert_eq!(KdPacket::decode(&wire_dbg).unwrap().payload, dbg_pkt.payload);
		assert_eq!(kd_compute_checksum(&vec![1, 2, 3, 4]), 10);
	}
}
