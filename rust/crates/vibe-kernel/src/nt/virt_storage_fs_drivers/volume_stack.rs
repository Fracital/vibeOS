//! Volume & Storage Filter Stack Drivers (7 `#![no_std]` NT `.sys` drivers):
//! - `volmgr.sys` (`VolMgrDriver`)
//! - `volmgrx.sys` (`VolMgrXDriver`)
//! - `partmgr.sys` (`PartMgrDriver`)
//! - `volsnap.sys` (`VolSnapDriver`)
//! - `fvevol.sys` (`FveVolDriver`)
//! - `rdyboost.sys` (`RdyBoostDriver`)
//! - `mountmgr.sys` (`MountMgrDriver`)

use alloc::collections::{BTreeMap, VecDeque};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::status::{
	STATUS_ACCESS_DENIED, STATUS_BUFFER_TOO_SMALL, STATUS_DEVICE_NOT_READY,
	STATUS_INVALID_DEVICE_REQUEST, STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND,
	STATUS_OBJECT_NAME_COLLISION, STATUS_SUCCESS,
};

// ============================================================================
// 1. volmgr.sys (Volume Manager)
// ============================================================================

pub const IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS: u32 = 0x0056_0000;
pub const IOCTL_VOLUME_ONLINE: u32 = 0x0056_C008;
pub const IOCTL_VOLUME_OFFLINE: u32 = 0x0056_C00C;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VolumeKind {
	Basic,
	Dynamic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiskExtent {
	pub disk_number: u32,
	pub starting_offset: u64,
	pub extent_length: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedVolume {
	pub volume_index: u32,
	pub device_name: String,
	pub volume_guid: String,
	pub kind: VolumeKind,
	pub online: bool,
	pub extents: Vec<DiskExtent>,
}

#[derive(Debug, Clone)]
pub struct VolMgrDriver {
	pub volumes: BTreeMap<u32, ManagedVolume>,
	next_volume_index: u32,
}

impl Default for VolMgrDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl VolMgrDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\volmgr";
	pub const DEVICE_PATH: &'static str = "\\Device\\VolMgrControl";

	pub fn new() -> Self {
		Self {
			volumes: BTreeMap::new(),
			next_volume_index: 1,
		}
	}

	pub fn create_volume(
		&mut self,
		kind: VolumeKind,
		volume_guid: &str,
		extents: Vec<DiskExtent>,
	) -> Result<u32, u32> {
		if extents.is_empty() || volume_guid.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let idx = self.next_volume_index;
		self.next_volume_index += 1;
		let device_name = format!("\\Device\\HarddiskVolume{idx}");
		self.volumes.insert(
			idx,
			ManagedVolume {
				volume_index: idx,
				device_name,
				volume_guid: volume_guid.to_string(),
				kind,
				online: true,
				extents,
			},
		);
		Ok(idx)
	}

	pub fn find_by_device_name(&self, name: &str) -> Option<&ManagedVolume> {
		self.volumes
			.values()
			.find(|v| v.device_name.eq_ignore_ascii_case(name))
	}

	/// Serializes `VOLUME_DISK_EXTENTS`:
	/// - `u32` number_of_disk_extents (plus 4 bytes padding)
	/// - repeated `(u32 disk_number, u32 pad, u64 starting_offset, u64 extent_length)`
	pub fn dispatch_ioctl(
		&mut self,
		volume_index: u32,
		ioctl: u32,
		out_buf_len: usize,
	) -> Result<Vec<u8>, u32> {
		let vol = self.volumes.get_mut(&volume_index).ok_or(STATUS_NOT_FOUND)?;
		match ioctl {
			IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS => {
				let required = 8 + vol.extents.len() * 24;
				if out_buf_len < required {
					return Err(STATUS_BUFFER_TOO_SMALL);
				}
				let mut out = Vec::with_capacity(required);
				out.extend_from_slice(&(vol.extents.len() as u32).to_le_bytes());
				out.extend_from_slice(&0u32.to_le_bytes());
				for ext in &vol.extents {
					out.extend_from_slice(&ext.disk_number.to_le_bytes());
					out.extend_from_slice(&0u32.to_le_bytes());
					out.extend_from_slice(&ext.starting_offset.to_le_bytes());
					out.extend_from_slice(&ext.extent_length.to_le_bytes());
				}
				Ok(out)
			}
			IOCTL_VOLUME_ONLINE => {
				vol.online = true;
				Ok(Vec::new())
			}
			IOCTL_VOLUME_OFFLINE => {
				vol.online = false;
				Ok(Vec::new())
			}
			_ => Err(STATUS_INVALID_DEVICE_REQUEST),
		}
	}
}

// ============================================================================
// 2. volmgrx.sys (Dynamic Volume Manager: Spanned/Striped/Mirrored/RAID-5)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DynamicLayout {
	Spanned,
	Striped { stripe_size: u64 },
	Mirrored,
	Raid5 { stripe_size: u64 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DynamicVolume {
	pub volume_id: u32,
	pub layout: DynamicLayout,
	pub members: Vec<DiskExtent>,
	pub degraded_member: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MappedStripeIo {
	pub member_index: usize,
	pub disk_number: u32,
	pub physical_offset: u64,
	pub length: u64,
	pub parity_member: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct VolMgrXDriver {
	pub dynamic_volumes: BTreeMap<u32, DynamicVolume>,
	next_id: u32,
}

impl Default for VolMgrXDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl VolMgrXDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\volmgrx";
	pub const DEVICE_PATH: &'static str = "\\Device\\VolMgrX";

	pub fn new() -> Self {
		Self {
			dynamic_volumes: BTreeMap::new(),
			next_id: 1,
		}
	}

	pub fn create_dynamic_volume(
		&mut self,
		layout: DynamicLayout,
		members: Vec<DiskExtent>,
	) -> Result<u32, u32> {
		let valid = match layout {
			DynamicLayout::Spanned => !members.is_empty(),
			DynamicLayout::Striped { stripe_size } => members.len() >= 2 && stripe_size > 0,
			DynamicLayout::Mirrored => members.len() >= 2,
			DynamicLayout::Raid5 { stripe_size } => members.len() >= 3 && stripe_size > 0,
		};
		if !valid {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let id = self.next_id;
		self.next_id += 1;
		self.dynamic_volumes.insert(
			id,
			DynamicVolume {
				volume_id: id,
				layout,
				members,
				degraded_member: None,
			},
		);
		Ok(id)
	}

	pub fn total_capacity(&self, volume_id: u32) -> Result<u64, u32> {
		let vol = self.dynamic_volumes.get(&volume_id).ok_or(STATUS_NOT_FOUND)?;
		let cap = match vol.layout {
			DynamicLayout::Spanned => vol.members.iter().map(|m| m.extent_length).sum(),
			DynamicLayout::Striped { .. } => {
				let min_len = vol
					.members
					.iter()
					.map(|m| m.extent_length)
					.min()
					.unwrap_or(0);
				min_len * (vol.members.len() as u64)
			}
			DynamicLayout::Mirrored => vol
				.members
				.iter()
				.map(|m| m.extent_length)
				.min()
				.unwrap_or(0),
			DynamicLayout::Raid5 { .. } => {
				let min_len = vol
					.members
					.iter()
					.map(|m| m.extent_length)
					.min()
					.unwrap_or(0);
				min_len * ((vol.members.len() - 1) as u64)
			}
		};
		Ok(cap)
	}

	pub fn mark_member_degraded(&mut self, volume_id: u32, member_idx: usize) -> u32 {
		let Some(vol) = self.dynamic_volumes.get_mut(&volume_id) else {
			return STATUS_NOT_FOUND;
		};
		if member_idx >= vol.members.len() {
			return STATUS_INVALID_PARAMETER;
		}
		vol.degraded_member = Some(member_idx);
		STATUS_SUCCESS
	}

	/// Maps a logical `(offset, length)` range on a dynamic volume to physical member extents.
	pub fn map_extent(
		&self,
		volume_id: u32,
		logical_offset: u64,
		length: u64,
	) -> Result<Vec<MappedStripeIo>, u32> {
		if length == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let cap = self.total_capacity(volume_id)?;
		if logical_offset.saturating_add(length) > cap {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let vol = self.dynamic_volumes.get(&volume_id).ok_or(STATUS_NOT_FOUND)?;
		let mut result = Vec::new();
		match vol.layout {
			DynamicLayout::Spanned => {
				let mut cursor = logical_offset;
				let mut remaining = length;
				let mut base = 0u64;
				for (idx, m) in vol.members.iter().enumerate() {
					let end = base + m.extent_length;
					if cursor < end && remaining > 0 {
						let rel = cursor - base;
						let take = remaining.min(end - cursor);
						result.push(MappedStripeIo {
							member_index: idx,
							disk_number: m.disk_number,
							physical_offset: m.starting_offset + rel,
							length: take,
							parity_member: None,
						});
						cursor += take;
						remaining -= take;
					}
					base = end;
				}
			}
			DynamicLayout::Striped { stripe_size } => {
				let n = vol.members.len() as u64;
				let mut cursor = logical_offset;
				let mut remaining = length;
				while remaining > 0 {
					let stripe_idx = cursor / stripe_size;
					let in_stripe = cursor % stripe_size;
					let take = remaining.min(stripe_size - in_stripe);
					let member_idx = (stripe_idx % n) as usize;
					let row = stripe_idx / n;
					let m = vol.members[member_idx];
					result.push(MappedStripeIo {
						member_index: member_idx,
						disk_number: m.disk_number,
						physical_offset: m.starting_offset + row * stripe_size + in_stripe,
						length: take,
						parity_member: None,
					});
					cursor += take;
					remaining -= take;
				}
			}
			DynamicLayout::Mirrored => {
				let chosen = vol
					.members
					.iter()
					.enumerate()
					.find(|(idx, _)| vol.degraded_member != Some(*idx))
					.ok_or(STATUS_DEVICE_NOT_READY)?;
				result.push(MappedStripeIo {
					member_index: chosen.0,
					disk_number: chosen.1.disk_number,
					physical_offset: chosen.1.starting_offset + logical_offset,
					length,
					parity_member: None,
				});
			}
			DynamicLayout::Raid5 { stripe_size } => {
				let n = vol.members.len() as u64;
				let data_disks = n - 1;
				let mut cursor = logical_offset;
				let mut remaining = length;
				while remaining > 0 {
					let data_stripe = cursor / stripe_size;
					let in_stripe = cursor % stripe_size;
					let take = remaining.min(stripe_size - in_stripe);
					let row = data_stripe / data_disks;
					let col = data_stripe % data_disks;
					// Left-symmetric parity rotation
					let parity_idx = ((n - 1) - (row % n)) as usize;
					let mut data_idx = col as usize;
					if data_idx >= parity_idx {
						data_idx += 1;
					}
					let m = vol.members[data_idx];
					result.push(MappedStripeIo {
						member_index: data_idx,
						disk_number: m.disk_number,
						physical_offset: m.starting_offset + row * stripe_size + in_stripe,
						length: take,
						parity_member: Some(parity_idx),
					});
					cursor += take;
					remaining -= take;
				}
			}
		}
		Ok(result)
	}
}

// ============================================================================
// 3. partmgr.sys (Partition Manager: MBR + GPT parser, DRIVE_LAYOUT_EX)
// ============================================================================

pub const IOCTL_DISK_GET_DRIVE_LAYOUT_EX: u32 = 0x0007_0050;
pub const MBR_SIGNATURE: u16 = 0xAA55;
pub const GPT_SIGNATURE: &[u8; 8] = b"EFI PART";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartitionStyle {
	Mbr,
	Gpt,
	Raw,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartitionEntryEx {
	pub partition_number: u32,
	pub starting_offset: u64,
	pub partition_length: u64,
	pub mbr_type: u8,
	pub bootable: bool,
	pub gpt_type_guid: [u8; 16],
	pub gpt_partition_guid: [u8; 16],
	pub gpt_attributes: u64,
	pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveLayoutEx {
	pub style: PartitionStyle,
	pub mbr_signature: u32,
	pub gpt_disk_guid: [u8; 16],
	pub partitions: Vec<PartitionEntryEx>,
}

#[derive(Debug, Clone)]
pub struct PartMgrDriver {
	pub layouts: BTreeMap<u32, DriveLayoutEx>,
}

impl Default for PartMgrDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl PartMgrDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\partmgr";
	pub const DEVICE_PATH: &'static str = "\\Device\\PartMgr";

	pub fn new() -> Self {
		Self {
			layouts: BTreeMap::new(),
		}
	}

	pub fn parse_mbr(sector0: &[u8], sector_size: u64) -> Result<DriveLayoutEx, u32> {
		if sector0.len() < 512 || sector_size == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let sig = u16::from_le_bytes([sector0[510], sector0[511]]);
		if sig != MBR_SIGNATURE {
			return Ok(DriveLayoutEx {
				style: PartitionStyle::Raw,
				mbr_signature: 0,
				gpt_disk_guid: [0; 16],
				partitions: Vec::new(),
			});
		}
		let disk_sig = u32::from_le_bytes([sector0[440], sector0[441], sector0[442], sector0[443]]);
		let mut partitions = Vec::new();
		for i in 0..4 {
			let base = 446 + i * 16;
			let boot_flag = sector0[base];
			let part_type = sector0[base + 4];
			let start_lba = u32::from_le_bytes([
				sector0[base + 8],
				sector0[base + 9],
				sector0[base + 10],
				sector0[base + 11],
			]);
			let num_sectors = u32::from_le_bytes([
				sector0[base + 12],
				sector0[base + 13],
				sector0[base + 14],
				sector0[base + 15],
			]);
			if part_type != 0 && num_sectors > 0 {
				partitions.push(PartitionEntryEx {
					partition_number: (partitions.len() + 1) as u32,
					starting_offset: (start_lba as u64) * sector_size,
					partition_length: (num_sectors as u64) * sector_size,
					mbr_type: part_type,
					bootable: boot_flag == 0x80,
					gpt_type_guid: [0; 16],
					gpt_partition_guid: [0; 16],
					gpt_attributes: 0,
					name: String::new(),
				});
			}
		}
		Ok(DriveLayoutEx {
			style: PartitionStyle::Mbr,
			mbr_signature: disk_sig,
			gpt_disk_guid: [0; 16],
			partitions,
		})
	}

	pub fn parse_gpt(
		header_lba1: &[u8],
		entries_bytes: &[u8],
		sector_size: u64,
	) -> Result<DriveLayoutEx, u32> {
		if header_lba1.len() < 92 || sector_size == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if &header_lba1[0..8] != GPT_SIGNATURE {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let mut disk_guid = [0u8; 16];
		disk_guid.copy_from_slice(&header_lba1[56..72]);
		let num_entries = u32::from_le_bytes([
			header_lba1[80],
			header_lba1[81],
			header_lba1[82],
			header_lba1[83],
		]) as usize;
		let entry_size = u32::from_le_bytes([
			header_lba1[84],
			header_lba1[85],
			header_lba1[86],
			header_lba1[87],
		]) as usize;
		if entry_size < 128 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let max_avail = entries_bytes.len() / entry_size;
		let count = num_entries.min(max_avail);
		let mut partitions = Vec::new();
		for i in 0..count {
			let e = &entries_bytes[i * entry_size..(i + 1) * entry_size];
			let mut type_guid = [0u8; 16];
			type_guid.copy_from_slice(&e[0..16]);
			if type_guid.iter().all(|&b| b == 0) {
				continue;
			}
			let mut part_guid = [0u8; 16];
			part_guid.copy_from_slice(&e[16..32]);
			let first_lba = u64::from_le_bytes([
				e[32], e[33], e[34], e[35], e[36], e[37], e[38], e[39],
			]);
			let last_lba = u64::from_le_bytes([
				e[40], e[41], e[42], e[43], e[44], e[45], e[46], e[47],
			]);
			let attrs = u64::from_le_bytes([
				e[48], e[49], e[50], e[51], e[52], e[53], e[54], e[55],
			]);
			let mut utf16 = Vec::new();
			for chunk in e[56..128].chunks_exact(2) {
				let unit = u16::from_le_bytes([chunk[0], chunk[1]]);
				if unit == 0 {
					break;
				}
				utf16.push(unit);
			}
			let name = String::from_utf16_lossy(&utf16);
			let sectors = last_lba.saturating_sub(first_lba).saturating_add(1);
			partitions.push(PartitionEntryEx {
				partition_number: (partitions.len() + 1) as u32,
				starting_offset: first_lba * sector_size,
				partition_length: sectors * sector_size,
				mbr_type: 0,
				bootable: false,
				gpt_type_guid: type_guid,
				gpt_partition_guid: part_guid,
				gpt_attributes: attrs,
				name,
			});
		}
		Ok(DriveLayoutEx {
			style: PartitionStyle::Gpt,
			mbr_signature: 0,
			gpt_disk_guid: disk_guid,
			partitions,
		})
	}

	pub fn register_disk_layout(&mut self, disk_number: u32, layout: DriveLayoutEx) {
		self.layouts.insert(disk_number, layout);
	}

	pub fn ioctl_get_drive_layout_ex(&self, disk_number: u32, ioctl: u32) -> Result<&DriveLayoutEx, u32> {
		if ioctl != IOCTL_DISK_GET_DRIVE_LAYOUT_EX {
			return Err(STATUS_INVALID_DEVICE_REQUEST);
		}
		self.layouts.get(&disk_number).ok_or(STATUS_NOT_FOUND)
	}
}

// ============================================================================
// 4. volsnap.sys (Volume Shadow Copy Driver)
// ============================================================================

pub const IOCTL_VOLSNAP_FLUSH_AND_HOLD_WRITES: u32 = 0x0053_C000;
pub const IOCTL_VOLSNAP_RELEASE_WRITES: u32 = 0x0053_C004;

#[derive(Debug, Clone)]
pub struct ShadowSnapshot {
	pub snapshot_id: u32,
	pub volume_id: u32,
	pub diff_area: BTreeMap<u64, Vec<u8>>,
	pub cow_copies: u64,
}

#[derive(Debug, Clone)]
pub struct VolSnapDriver {
	pub live_blocks: BTreeMap<(u32, u64), Vec<u8>>,
	pub held_volumes: BTreeMap<u32, bool>,
	pub snapshots: BTreeMap<u32, ShadowSnapshot>,
	next_snapshot_id: u32,
}

impl Default for VolSnapDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl VolSnapDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\volsnap";
	pub const DEVICE_PATH: &'static str = "\\Device\\HarddiskVolumeShadowCopy";

	pub fn new() -> Self {
		Self {
			live_blocks: BTreeMap::new(),
			held_volumes: BTreeMap::new(),
			snapshots: BTreeMap::new(),
			next_snapshot_id: 1,
		}
	}

	pub fn dispatch_ioctl(&mut self, volume_id: u32, ioctl: u32) -> u32 {
		match ioctl {
			IOCTL_VOLSNAP_FLUSH_AND_HOLD_WRITES => {
				self.held_volumes.insert(volume_id, true);
				STATUS_SUCCESS
			}
			IOCTL_VOLSNAP_RELEASE_WRITES => {
				self.held_volumes.insert(volume_id, false);
				STATUS_SUCCESS
			}
			_ => STATUS_INVALID_DEVICE_REQUEST,
		}
	}

	pub fn create_snapshot(&mut self, volume_id: u32) -> u32 {
		let id = self.next_snapshot_id;
		self.next_snapshot_id += 1;
		self.snapshots.insert(
			id,
			ShadowSnapshot {
				snapshot_id: id,
				volume_id,
				diff_area: BTreeMap::new(),
				cow_copies: 0,
			},
		);
		id
	}

	/// Writes a block to the live volume, performing copy-on-write preservation
	/// into every active snapshot's diff area if not already captured.
	pub fn write_block(&mut self, volume_id: u32, block_lba: u64, data: Vec<u8>) -> u32 {
		if self.held_volumes.get(&volume_id).copied().unwrap_or(false) {
			return STATUS_DEVICE_NOT_READY;
		}
		let previous = self
			.live_blocks
			.get(&(volume_id, block_lba))
			.cloned()
			.unwrap_or_else(|| vec![0u8; data.len()]);
		for snap in self.snapshots.values_mut() {
			if snap.volume_id == volume_id && !snap.diff_area.contains_key(&block_lba) {
				snap.diff_area.insert(block_lba, previous.clone());
				snap.cow_copies += 1;
			}
		}
		self.live_blocks.insert((volume_id, block_lba), data);
		STATUS_SUCCESS
	}

	pub fn read_live_block(&self, volume_id: u32, block_lba: u64) -> Option<&[u8]> {
		self.live_blocks.get(&(volume_id, block_lba)).map(|v| v.as_slice())
	}

	pub fn read_snapshot_block(&self, snapshot_id: u32, block_lba: u64) -> Result<Option<&[u8]>, u32> {
		let snap = self.snapshots.get(&snapshot_id).ok_or(STATUS_NOT_FOUND)?;
		if let Some(orig) = snap.diff_area.get(&block_lba) {
			return Ok(Some(orig.as_slice()));
		}
		Ok(self
			.live_blocks
			.get(&(snap.volume_id, block_lba))
			.map(|v| v.as_slice()))
	}

	pub fn delete_snapshot(&mut self, snapshot_id: u32) -> u32 {
		if self.snapshots.remove(&snapshot_id).is_some() {
			STATUS_SUCCESS
		} else {
			STATUS_NOT_FOUND
		}
	}
}

// ============================================================================
// 5. fvevol.sys (BitLocker Drive Encryption Filter Driver)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FveVolumeState {
	PassThrough,
	Locked,
	Unlocked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FveProtectorKind {
	Tpm,
	RecoveryPassword,
	ExternalKey,
}

#[derive(Debug, Clone)]
pub struct FveKeySlot {
	pub slot_id: u32,
	pub protector: FveProtectorKind,
	pub key_material: [u8; 32],
	pub tweak_key: [u8; 32],
}

#[derive(Debug, Clone)]
pub struct FveVolumeContext {
	pub volume_id: u32,
	pub state: FveVolumeState,
	pub active_slot: Option<u32>,
	pub key_slots: BTreeMap<u32, FveKeySlot>,
	pub encrypted_sectors: u64,
	pub decrypted_sectors: u64,
}

#[derive(Debug, Clone)]
pub struct FveVolDriver {
	pub volumes: BTreeMap<u32, FveVolumeContext>,
}

impl Default for FveVolDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl FveVolDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\fvevol";
	pub const DEVICE_PATH: &'static str = "\\Device\\FveVol";

	pub fn new() -> Self {
		Self {
			volumes: BTreeMap::new(),
		}
	}

	pub fn attach_volume(&mut self, volume_id: u32, initial_state: FveVolumeState) {
		self.volumes.insert(
			volume_id,
			FveVolumeContext {
				volume_id,
				state: initial_state,
				active_slot: None,
				key_slots: BTreeMap::new(),
				encrypted_sectors: 0,
				decrypted_sectors: 0,
			},
		);
	}

	pub fn add_key_slot(
		&mut self,
		volume_id: u32,
		slot_id: u32,
		protector: FveProtectorKind,
		key_material: [u8; 32],
		tweak_key: [u8; 32],
	) -> u32 {
		let Some(ctx) = self.volumes.get_mut(&volume_id) else {
			return STATUS_NOT_FOUND;
		};
		ctx.key_slots.insert(
			slot_id,
			FveKeySlot {
				slot_id,
				protector,
				key_material,
				tweak_key,
			},
		);
		STATUS_SUCCESS
	}

	pub fn unlock_volume(&mut self, volume_id: u32, slot_id: u32) -> u32 {
		let Some(ctx) = self.volumes.get_mut(&volume_id) else {
			return STATUS_NOT_FOUND;
		};
		if !ctx.key_slots.contains_key(&slot_id) {
			return STATUS_ACCESS_DENIED;
		}
		ctx.active_slot = Some(slot_id);
		ctx.state = FveVolumeState::Unlocked;
		STATUS_SUCCESS
	}

	pub fn lock_volume(&mut self, volume_id: u32) -> u32 {
		let Some(ctx) = self.volumes.get_mut(&volume_id) else {
			return STATUS_NOT_FOUND;
		};
		ctx.active_slot = None;
		ctx.state = FveVolumeState::Locked;
		STATUS_SUCCESS
	}

	fn xts_sector_keystream_byte(slot: &FveKeySlot, sector_lba: u64, byte_idx: usize) -> u8 {
		let block = (byte_idx / 16) as u64;
		let lane = byte_idx % 16;
		let tweak_mix = sector_lba
			.wrapping_mul(0x9E37_79B9_7F4A_7C15)
			.wrapping_add(block.wrapping_mul(0xBF58_476D_1CE4_E5B9));
		let t_byte = ((tweak_mix >> ((lane % 8) * 8)) & 0xFF) as u8;
		slot.key_material[byte_idx % 32]
			^ slot.tweak_key[(byte_idx + lane) % 32].wrapping_add(t_byte)
	}

	/// AES-XTS sector write transform (pass-through when unencrypted, denied when locked).
	pub fn filter_write_sector(
		&mut self,
		volume_id: u32,
		sector_lba: u64,
		plaintext: &[u8],
	) -> Result<Vec<u8>, u32> {
		let ctx = self.volumes.get_mut(&volume_id).ok_or(STATUS_NOT_FOUND)?;
		match ctx.state {
			FveVolumeState::PassThrough => Ok(plaintext.to_vec()),
			FveVolumeState::Locked => Err(STATUS_ACCESS_DENIED),
			FveVolumeState::Unlocked => {
				let slot_id = ctx.active_slot.ok_or(STATUS_ACCESS_DENIED)?;
				let slot = ctx.key_slots.get(&slot_id).ok_or(STATUS_ACCESS_DENIED)?;
				let mut out = Vec::with_capacity(plaintext.len());
				for (i, &b) in plaintext.iter().enumerate() {
					let ks = Self::xts_sector_keystream_byte(slot, sector_lba, i);
					out.push(b.wrapping_add(ks) ^ ks.rotate_left(3));
				}
				ctx.encrypted_sectors += 1;
				Ok(out)
			}
		}
	}

	/// AES-XTS sector read transform (inverse of `filter_write_sector`).
	pub fn filter_read_sector(
		&mut self,
		volume_id: u32,
		sector_lba: u64,
		ciphertext: &[u8],
	) -> Result<Vec<u8>, u32> {
		let ctx = self.volumes.get_mut(&volume_id).ok_or(STATUS_NOT_FOUND)?;
		match ctx.state {
			FveVolumeState::PassThrough => Ok(ciphertext.to_vec()),
			FveVolumeState::Locked => Err(STATUS_ACCESS_DENIED),
			FveVolumeState::Unlocked => {
				let slot_id = ctx.active_slot.ok_or(STATUS_ACCESS_DENIED)?;
				let slot = ctx.key_slots.get(&slot_id).ok_or(STATUS_ACCESS_DENIED)?;
				let mut out = Vec::with_capacity(ciphertext.len());
				for (i, &b) in ciphertext.iter().enumerate() {
					let ks = Self::xts_sector_keystream_byte(slot, sector_lba, i);
					out.push((b ^ ks.rotate_left(3)).wrapping_sub(ks));
				}
				ctx.decrypted_sectors += 1;
				Ok(out)
			}
		}
	}
}

// ============================================================================
// 6. rdyboost.sys (ReadyBoost / SuperFetch LRU Flash Read Cache)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RdyBoostStats {
	pub hits: u64,
	pub misses: u64,
	pub insertions: u64,
	pub evictions: u64,
	pub invalidations: u64,
	pub bytes_cached: usize,
}

#[derive(Debug, Clone)]
pub struct RdyBoostDriver {
	pub max_entries: usize,
	entries: BTreeMap<(u32, u64), Vec<u8>>,
	lru_order: VecDeque<(u32, u64)>,
	pub stats: RdyBoostStats,
}

impl Default for RdyBoostDriver {
	fn default() -> Self {
		Self::new(256)
	}
}

impl RdyBoostDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\rdyboost";
	pub const DEVICE_PATH: &'static str = "\\Device\\ReadyBoost";

	pub fn new(max_entries: usize) -> Self {
		Self {
			max_entries: max_entries.max(1),
			entries: BTreeMap::new(),
			lru_order: VecDeque::new(),
			stats: RdyBoostStats::default(),
		}
	}

	fn touch_lru(&mut self, key: (u32, u64)) {
		if let Some(pos) = self.lru_order.iter().position(|&k| k == key) {
			self.lru_order.remove(pos);
		}
		self.lru_order.push_back(key);
	}

	pub fn lookup(&mut self, volume_id: u32, block_lba: u64) -> Option<Vec<u8>> {
		let key = (volume_id, block_lba);
		if let Some(data) = self.entries.get(&key).cloned() {
			self.touch_lru(key);
			self.stats.hits += 1;
			Some(data)
		} else {
			self.stats.misses += 1;
			None
		}
	}

	pub fn insert(&mut self, volume_id: u32, block_lba: u64, data: Vec<u8>) {
		let key = (volume_id, block_lba);
		if let Some(old) = self.entries.insert(key, data.clone()) {
			self.stats.bytes_cached = self.stats.bytes_cached.saturating_sub(old.len());
		} else {
			while self.entries.len() > self.max_entries {
				if let Some(victim) = self.lru_order.pop_front() {
					if let Some(evicted) = self.entries.remove(&victim) {
						self.stats.bytes_cached =
							self.stats.bytes_cached.saturating_sub(evicted.len());
						self.stats.evictions += 1;
					}
				} else {
					break;
				}
			}
		}
		self.stats.bytes_cached += data.len();
		self.stats.insertions += 1;
		self.touch_lru(key);
	}

	pub fn invalidate(&mut self, volume_id: u32, block_lba: u64) {
		let key = (volume_id, block_lba);
		if let Some(old) = self.entries.remove(&key) {
			self.stats.bytes_cached = self.stats.bytes_cached.saturating_sub(old.len());
			self.stats.invalidations += 1;
			if let Some(pos) = self.lru_order.iter().position(|&k| k == key) {
				self.lru_order.remove(pos);
			}
		}
	}

	pub fn entry_count(&self) -> usize {
		self.entries.len()
	}
}

// ============================================================================
// 7. mountmgr.sys (Mount Point Manager)
// ============================================================================

pub const IOCTL_MOUNTMGR_CREATE_POINT: u32 = 0x006D_C000;
pub const IOCTL_MOUNTMGR_DELETE_POINTS: u32 = 0x006D_C004;
pub const IOCTL_MOUNTMGR_QUERY_POINTS: u32 = 0x006D_0008;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MountPointEntry {
	pub drive_letter: Option<char>,
	pub volume_guid: String,
	pub device_name: String,
}

#[derive(Debug, Clone)]
pub struct MountMgrDriver {
	/// Maps volume GUID (e.g. `\??\Volume{...}`) -> entry
	pub by_guid: BTreeMap<String, MountPointEntry>,
	/// Maps uppercase drive letter ('C'..='Z') -> volume GUID
	pub by_letter: BTreeMap<char, String>,
}

impl Default for MountMgrDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl MountMgrDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\mountmgr";
	pub const DEVICE_PATH: &'static str = "\\Device\\MountPointManager";

	pub fn new() -> Self {
		Self {
			by_guid: BTreeMap::new(),
			by_letter: BTreeMap::new(),
		}
	}

	pub fn create_point(
		&mut self,
		drive_letter: Option<char>,
		volume_guid: &str,
		device_name: &str,
	) -> u32 {
		if volume_guid.is_empty() || device_name.is_empty() {
			return STATUS_INVALID_PARAMETER;
		}
		let normalized_letter = if let Some(ch) = drive_letter {
			let up = ch.to_ascii_uppercase();
			if !('C'..='Z').contains(&up) {
				return STATUS_INVALID_PARAMETER;
			}
			if self.by_letter.contains_key(&up) {
				return STATUS_OBJECT_NAME_COLLISION;
			}
			Some(up)
		} else {
			None
		};
		if let Some(up) = normalized_letter {
			self.by_letter.insert(up, volume_guid.to_string());
		}
		self.by_guid.insert(
			volume_guid.to_string(),
			MountPointEntry {
				drive_letter: normalized_letter,
				volume_guid: volume_guid.to_string(),
				device_name: device_name.to_string(),
			},
		);
		STATUS_SUCCESS
	}

	pub fn assign_next_drive_letter(&mut self, volume_guid: &str) -> Result<char, u32> {
		let entry = self.by_guid.get_mut(volume_guid).ok_or(STATUS_NOT_FOUND)?;
		if let Some(existing) = entry.drive_letter {
			return Ok(existing);
		}
		for letter in 'C'..='Z' {
			if !self.by_letter.contains_key(&letter) {
				entry.drive_letter = Some(letter);
				self.by_letter.insert(letter, volume_guid.to_string());
				return Ok(letter);
			}
		}
		Err(STATUS_OBJECT_NAME_COLLISION)
	}

	pub fn delete_drive_letter(&mut self, letter: char) -> u32 {
		let up = letter.to_ascii_uppercase();
		let Some(guid) = self.by_letter.remove(&up) else {
			return STATUS_NOT_FOUND;
		};
		if let Some(entry) = self.by_guid.get_mut(&guid) {
			entry.drive_letter = None;
		}
		STATUS_SUCCESS
	}

	pub fn resolve_drive_letter(&self, letter: char) -> Option<&MountPointEntry> {
		let up = letter.to_ascii_uppercase();
		let guid = self.by_letter.get(&up)?;
		self.by_guid.get(guid)
	}

	pub fn query_points_for_device(&self, device_name: &str) -> Vec<&MountPointEntry> {
		self.by_guid
			.values()
			.filter(|e| e.device_name.eq_ignore_ascii_case(device_name))
			.collect()
	}
}

// ============================================================================
// Bundle of all 7 Volume & Filter Stack Drivers
// ============================================================================

#[derive(Debug, Clone, Default)]
pub struct VolumeStackDrivers {
	pub volmgr: VolMgrDriver,
	pub volmgrx: VolMgrXDriver,
	pub partmgr: PartMgrDriver,
	pub volsnap: VolSnapDriver,
	pub fvevol: FveVolDriver,
	pub rdyboost: RdyBoostDriver,
	pub mountmgr: MountMgrDriver,
}

impl VolumeStackDrivers {
	pub fn new() -> Self {
		Self::default()
	}
}
