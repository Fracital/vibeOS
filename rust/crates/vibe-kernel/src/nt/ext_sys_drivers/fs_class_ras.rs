//! Wave 140 Part 2: Storage Class, Filter Manager, Filesystem, and RAS Tunnel Drivers
//! (`#![no_std]` + `alloc`, zero external dependencies):
//!
//! 1. `StorageClassFsDrivers`:
//!    - `classpnp.sys` (`ClassPnpDriver`): SCSI/Storage class common SRB & sense-key layer.
//!    - `disk.sys` (`DiskDriver`): hard disk class driver, geometry, sector I/O.
//!    - `cdrom.sys` (`CdromDriver`): optical drive class driver, 2048-byte sectors, TOC.
//!    - `fltmgr.sys` (`FltMgrDriver`): altitude-ordered minifilter pre/post IRP callback chain.
//!    - `ntfs.sys` (`NtfsDriver`): NTFS MFT record and resident/non-resident `$DATA` stream model.
//!    - `fastfat.sys` (`FastFatDriver`): FAT32 cluster chain table and directory/file operations.
//!    - `cdfs.sys` (`CdfsDriver`): ISO-9660 Primary Volume Descriptor and directory lookup.
//! 2. `RasDrivers`:
//!    - `ndproxy.sys` (`NdProxyDriver`): TAPI / CoNDIS WAN call manager proxy.
//!    - `rasl2tp.sys` (`RasL2tpDriver`): L2TPv2 tunnel/session control and PPP framing.
//!    - `rassstp.sys` (`RasSstpDriver`): MS-SSTP HTTPS/TLS tunnel control and PPP framing.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_ACCESS_DENIED, STATUS_BUFFER_TOO_SMALL, STATUS_INSUFFICIENT_RESOURCES,
	STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND, STATUS_NO_SUCH_DEVICE,
	STATUS_NO_SUCH_FILE, STATUS_OBJECT_NAME_COLLISION, STATUS_SUCCESS, STATUS_UNSUCCESSFUL,
};

// ============================================================================
// 1. classpnp.sys - Storage Class PnP Common Layer
// ============================================================================

pub const SENSE_NO_SENSE: u8 = 0x00;
pub const SENSE_NOT_READY: u8 = 0x02;
pub const SENSE_MEDIUM_ERROR: u8 = 0x03;
pub const SENSE_HARDWARE_ERROR: u8 = 0x04;
pub const SENSE_ILLEGAL_REQUEST: u8 = 0x05;
pub const SENSE_UNIT_ATTENTION: u8 = 0x06;

pub const IOCTL_STORAGE_CHECK_VERIFY: u32 = 0x002D_4800;
pub const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScsiRequestBlock {
	pub cdb: [u8; 16],
	pub cdb_length: u8,
	pub srb_status: u8,
	pub scsi_status: u8,
	pub sense_key: u8,
	pub data_transfer_length: usize,
}

#[derive(Debug, Clone)]
pub struct ClassPnpDriver {
	pub media_change_count: u32,
	pub retry_limit: u32,
	pub remove_lock_count: u32,
	pub total_srbs: u64,
}

impl Default for ClassPnpDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl ClassPnpDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\classpnp";
	pub const DEVICE_PATH: &'static str = r"\Device\ClassPnp0";

	pub fn new() -> Self {
		Self {
			media_change_count: 1,
			retry_limit: 4,
			remove_lock_count: 1,
			total_srbs: 0,
		}
	}

	/// Interprets a SCSI sense key into an NTSTATUS and whether `classpnp.sys` should retry.
	pub fn interpret_sense_info(&mut self, srb: &ScsiRequestBlock) -> (u32, bool) {
		self.total_srbs += 1;
		match srb.sense_key & 0x0F {
			SENSE_NO_SENSE => (STATUS_SUCCESS, false),
			SENSE_UNIT_ATTENTION => {
				self.media_change_count = self.media_change_count.wrapping_add(1);
				(STATUS_SUCCESS, true)
			}
			SENSE_NOT_READY => (STATUS_NO_SUCH_DEVICE, true),
			SENSE_ILLEGAL_REQUEST => (STATUS_INVALID_PARAMETER, false),
			SENSE_MEDIUM_ERROR | SENSE_HARDWARE_ERROR => (STATUS_UNSUCCESSFUL, false),
			_ => (STATUS_UNSUCCESSFUL, false),
		}
	}
}

// ============================================================================
// 2. disk.sys - Hard Disk Class Driver
// ============================================================================

pub const IOCTL_DISK_GET_DRIVE_GEOMETRY: u32 = 0x0007_0000;
pub const IOCTL_DISK_GET_LENGTH_INFO: u32 = 0x0007_405C;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiskGeometry {
	pub cylinders: u64,
	pub tracks_per_cylinder: u32,
	pub sectors_per_track: u32,
	pub bytes_per_sector: u32,
}

impl DiskGeometry {
	pub fn total_sectors(&self) -> u64 {
		self.cylinders * (self.tracks_per_cylinder as u64) * (self.sectors_per_track as u64)
	}

	pub fn total_bytes(&self) -> u64 {
		self.total_sectors() * (self.bytes_per_sector as u64)
	}
}

#[derive(Debug, Clone)]
pub struct DiskDriver {
	pub geometry: DiskGeometry,
	pub read_only: bool,
	pub sectors: BTreeMap<u64, Vec<u8>>,
}

impl Default for DiskDriver {
	fn default() -> Self {
		Self::new(64, 16, 63, 512)
	}
}

impl DiskDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Disk";
	pub const DEVICE_PATH: &'static str = r"\Device\Harddisk0\DR0";

	pub fn new(cylinders: u64, tracks_per_cylinder: u32, sectors_per_track: u32, bytes_per_sector: u32) -> Self {
		Self {
			geometry: DiskGeometry {
				cylinders,
				tracks_per_cylinder,
				sectors_per_track,
				bytes_per_sector,
			},
			read_only: false,
			sectors: BTreeMap::new(),
		}
	}

	pub fn write_sector(&mut self, lba: u64, data: &[u8]) -> u32 {
		if self.read_only {
			return STATUS_ACCESS_DENIED;
		}
		if lba >= self.geometry.total_sectors() {
			return STATUS_INVALID_PARAMETER;
		}
		let bps = self.geometry.bytes_per_sector as usize;
		if data.len() != bps {
			return STATUS_INVALID_PARAMETER;
		}
		self.sectors.insert(lba, data.to_vec());
		STATUS_SUCCESS
	}

	pub fn read_sector(&self, lba: u64) -> Result<Vec<u8>, u32> {
		if lba >= self.geometry.total_sectors() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let bps = self.geometry.bytes_per_sector as usize;
		Ok(self
			.sectors
			.get(&lba)
			.cloned()
			.unwrap_or_else(|| vec![0u8; bps]))
	}
}

// ============================================================================
// 3. cdrom.sys - Optical Drive Class Driver
// ============================================================================

pub const IOCTL_CDROM_READ_TOC: u32 = 0x0002_4000;
pub const IOCTL_CDROM_GET_DRIVE_GEOMETRY: u32 = 0x0002_404C;
pub const CDROM_SECTOR_SIZE: usize = 2048;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CdromTocTrack {
	pub track_number: u8,
	pub control: u8,
	pub start_lba: u32,
}

#[derive(Debug, Clone)]
pub struct CdromDriver {
	pub media_present: bool,
	pub total_sectors: u32,
	pub toc: Vec<CdromTocTrack>,
	pub sectors: BTreeMap<u32, Vec<u8>>,
}

impl Default for CdromDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl CdromDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\cdrom";
	pub const DEVICE_PATH: &'static str = r"\Device\CdRom0";

	pub fn new() -> Self {
		Self {
			media_present: true,
			total_sectors: 256,
			toc: vec![
				CdromTocTrack {
					track_number: 1,
					control: 0x04, // Data track
					start_lba: 0,
				},
				CdromTocTrack {
					track_number: 0xAA, // Lead-out
					control: 0x04,
					start_lba: 256,
				},
			],
			sectors: BTreeMap::new(),
		}
	}

	pub fn load_sector(&mut self, lba: u32, data: Vec<u8>) -> u32 {
		if data.len() != CDROM_SECTOR_SIZE {
			return STATUS_INVALID_PARAMETER;
		}
		if lba >= self.total_sectors {
			self.total_sectors = lba + 1;
		}
		self.sectors.insert(lba, data);
		STATUS_SUCCESS
	}

	pub fn read_sector(&self, lba: u32) -> Result<Vec<u8>, u32> {
		if !self.media_present {
			return Err(STATUS_NO_SUCH_DEVICE);
		}
		if lba >= self.total_sectors {
			return Err(STATUS_INVALID_PARAMETER);
		}
		Ok(self
			.sectors
			.get(&lba)
			.cloned()
			.unwrap_or_else(|| vec![0u8; CDROM_SECTOR_SIZE]))
	}
}

// ============================================================================
// 4. fltmgr.sys - Altitude-Ordered Minifilter Pre/Post IRP Callback Chain
// ============================================================================

pub const IRP_MJ_CREATE: u8 = 0x00;
pub const IRP_MJ_READ: u8 = 0x03;
pub const IRP_MJ_WRITE: u8 = 0x04;
pub const IRP_MJ_SET_INFORMATION: u8 = 0x06;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FltPreOpStatus {
	SuccessWithCallback,
	SuccessNoCallback,
	Complete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FltPostOpStatus {
	FinishedProcessing,
	MoreProcessingRequired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FltFilterAction {
	PassThroughWithPost,
	PassThroughNoPost,
	BlockWithStatus(u32),
	TagAndContinue,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FltCallbackData {
	pub major_function: u8,
	pub path: String,
	pub io_status: u32,
	pub trace: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct MinifilterInstance {
	pub name: String,
	/// Numeric altitude scaled by 1000 so fractional altitudes like `"320000.5"` sort cleanly.
	pub altitude_millis: u64,
	pub altitude_str: String,
	pub pre_action: FltFilterAction,
	pub attached_volumes: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct FltMgrDriver {
	pub filters: Vec<MinifilterInstance>,
}

impl FltMgrDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\FltMgr";
	pub const DEVICE_PATH: &'static str = r"\FileSystem\Filters\FltMgr";

	pub fn new() -> Self {
		Self {
			filters: Vec::new(),
		}
	}

	pub fn parse_altitude_millis(altitude: &str) -> Result<u64, u32> {
		let mut parts = altitude.split('.');
		let whole_str = parts.next().ok_or(STATUS_INVALID_PARAMETER)?;
		let whole: u64 = whole_str.parse().map_err(|_| STATUS_INVALID_PARAMETER)?;
		let frac: u64 = match parts.next() {
			None => 0,
			Some(f) => {
				if parts.next().is_some() || f.is_empty() || f.len() > 3 {
					return Err(STATUS_INVALID_PARAMETER);
				}
				let mut v: u64 = f.parse().map_err(|_| STATUS_INVALID_PARAMETER)?;
				for _ in f.len()..3 {
					v *= 10;
				}
				v
			}
		};
		Ok(whole.saturating_mul(1000).saturating_add(frac))
	}

	pub fn register_minifilter(
		&mut self,
		name: &str,
		altitude: &str,
		pre_action: FltFilterAction,
		volumes: &[&str],
	) -> u32 {
		let altitude_millis = match Self::parse_altitude_millis(altitude) {
			Ok(v) => v,
			Err(st) => return st,
		};
		self.filters.push(MinifilterInstance {
			name: name.to_string(),
			altitude_millis,
			altitude_str: altitude.to_string(),
			pre_action,
			attached_volumes: volumes.iter().map(|v| v.to_string()).collect(),
		});
		// Maintain descending altitude order (highest altitude sees PreOp first)
		self.filters
			.sort_by(|a, b| b.altitude_millis.cmp(&a.altitude_millis));
		STATUS_SUCCESS
	}

	/// Runs the altitude-ordered PreOp -> underlying FS -> PostOp IRP chain.
	///
	/// PreOp runs from highest altitude to lowest. If a filter returns `Complete`,
	/// lower filters and the underlying FS are skipped, and PostOp unwinds only for
	/// filters that returned `SuccessWithCallback` in reverse (ascending altitude) order.
	pub fn dispatch_irp<F>(
		&self,
		volume: &str,
		data: &mut FltCallbackData,
		mut underlying_fs: F,
	) -> u32
	where
		F: FnMut(&mut FltCallbackData) -> u32,
	{
		let mut post_stack: Vec<&MinifilterInstance> = Vec::new();
		let mut completed_early = false;

		for flt in &self.filters {
			if !flt.attached_volumes.iter().any(|v| v == volume) {
				continue;
			}
			let mut pre_entry = String::from("PRE:");
			pre_entry.push_str(&flt.name);
			data.trace.push(pre_entry);

			let pre_status = match flt.pre_action {
				FltFilterAction::PassThroughWithPost | FltFilterAction::TagAndContinue => {
					FltPreOpStatus::SuccessWithCallback
				}
				FltFilterAction::PassThroughNoPost => FltPreOpStatus::SuccessNoCallback,
				FltFilterAction::BlockWithStatus(st) => {
					data.io_status = st;
					FltPreOpStatus::Complete
				}
			};

			match pre_status {
				FltPreOpStatus::SuccessWithCallback => post_stack.push(flt),
				FltPreOpStatus::SuccessNoCallback => {}
				FltPreOpStatus::Complete => {
					completed_early = true;
					break;
				}
			}
		}

		if !completed_early {
			data.trace.push(String::from("FS:DISPATCH"));
			data.io_status = underlying_fs(data);
		}

		// PostOp unwinds from lowest altitude back up to highest
		while let Some(flt) = post_stack.pop() {
			let mut post_entry = String::from("POST:");
			post_entry.push_str(&flt.name);
			data.trace.push(post_entry);
		}

		data.io_status
	}
}

// ============================================================================
// 5. ntfs.sys - NTFS MFT Record & $DATA Stream Model
// ============================================================================

pub const MFT_FLAG_IN_USE: u16 = 0x0001;
pub const MFT_FLAG_DIRECTORY: u16 = 0x0002;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtfsDataStream {
	pub name: String, // "" for default unnamed $DATA stream, or ADS name
	pub resident: bool,
	pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct MftRecord {
	pub record_number: u64,
	pub sequence_number: u16,
	pub flags: u16,
	pub parent_record: u64,
	pub file_name: String,
	pub streams: BTreeMap<String, NtfsDataStream>,
}

#[derive(Debug, Clone)]
pub struct NtfsDriver {
	pub volume_label: String,
	pub bytes_per_sector: u32,
	pub sectors_per_cluster: u32,
	pub resident_threshold: usize,
	next_mft_record: u64,
	pub mft: BTreeMap<u64, MftRecord>,
}

impl Default for NtfsDriver {
	fn default() -> Self {
		Self::new("VIBEOS_NTFS")
	}
}

impl NtfsDriver {
	pub const DRIVER_PATH: &'static str = r"\FileSystem\NTFS";
	pub const DEVICE_PATH: &'static str = r"\Ntfs";

	pub fn new(label: &str) -> Self {
		let mut fs = Self {
			volume_label: label.to_string(),
			bytes_per_sector: 512,
			sectors_per_cluster: 8,
			resident_threshold: 700,
			next_mft_record: 16, // 0..15 reserved for NTFS metadata ($MFT, $Root=5, etc.)
			mft: BTreeMap::new(),
		};
		// Record 0: $MFT
		fs.mft.insert(
			0,
			MftRecord {
				record_number: 0,
				sequence_number: 1,
				flags: MFT_FLAG_IN_USE,
				parent_record: 5,
				file_name: "$MFT".to_string(),
				streams: BTreeMap::new(),
			},
		);
		// Record 5: Root directory "."
		fs.mft.insert(
			5,
			MftRecord {
				record_number: 5,
				sequence_number: 5,
				flags: MFT_FLAG_IN_USE | MFT_FLAG_DIRECTORY,
				parent_record: 5,
				file_name: ".".to_string(),
				streams: BTreeMap::new(),
			},
		);
		fs
	}

	pub fn create_file(&mut self, parent_record: u64, name: &str, is_dir: bool) -> Result<u64, u32> {
		let parent = self.mft.get(&parent_record).ok_or(STATUS_NOT_FOUND)?;
		if (parent.flags & MFT_FLAG_DIRECTORY) == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if self.find_in_dir(parent_record, name).is_some() {
			return Err(STATUS_OBJECT_NAME_COLLISION);
		}
		let rec_no = self.next_mft_record;
		self.next_mft_record += 1;
		let mut streams = BTreeMap::new();
		if !is_dir {
			streams.insert(
				String::new(),
				NtfsDataStream {
					name: String::new(),
					resident: true,
					data: Vec::new(),
				},
			);
		}
		self.mft.insert(
			rec_no,
			MftRecord {
				record_number: rec_no,
				sequence_number: 1,
				flags: MFT_FLAG_IN_USE | if is_dir { MFT_FLAG_DIRECTORY } else { 0 },
				parent_record,
				file_name: name.to_string(),
				streams,
			},
		);
		Ok(rec_no)
	}

	pub fn find_in_dir(&self, parent_record: u64, name: &str) -> Option<u64> {
		self.mft.values().find_map(|r| {
			if (r.flags & MFT_FLAG_IN_USE) != 0
				&& r.parent_record == parent_record
				&& r.file_name.eq_ignore_ascii_case(name)
			{
				Some(r.record_number)
			} else {
				None
			}
		})
	}

	pub fn write_stream(&mut self, record_number: u64, stream_name: &str, data: &[u8]) -> u32 {
		let rec = match self.mft.get_mut(&record_number) {
			Some(r) if (r.flags & MFT_FLAG_IN_USE) != 0 => r,
			_ => return STATUS_NO_SUCH_FILE,
		};
		let resident = data.len() <= self.resident_threshold;
		rec.streams.insert(
			stream_name.to_string(),
			NtfsDataStream {
				name: stream_name.to_string(),
				resident,
				data: data.to_vec(),
			},
		);
		STATUS_SUCCESS
	}

	pub fn read_stream(&self, record_number: u64, stream_name: &str) -> Result<&NtfsDataStream, u32> {
		let rec = self
			.mft
			.get(&record_number)
			.filter(|r| (r.flags & MFT_FLAG_IN_USE) != 0)
			.ok_or(STATUS_NO_SUCH_FILE)?;
		rec.streams.get(stream_name).ok_or(STATUS_NOT_FOUND)
	}
}

// ============================================================================
// 6. fastfat.sys - FAT32 Cluster Chain Model
// ============================================================================

pub const FAT32_FREE: u32 = 0x0000_0000;
pub const FAT32_EOC: u32 = 0x0FFF_FFFF;
pub const FAT32_BAD: u32 = 0x0FFF_FFF7;

#[derive(Debug, Clone)]
pub struct FatDirEntry {
	pub name: String,
	pub first_cluster: u32,
	pub file_size: u32,
	pub is_dir: bool,
}

#[derive(Debug, Clone)]
pub struct FastFatDriver {
	pub cluster_size: usize,
	pub fat: Vec<u32>,
	pub clusters: BTreeMap<u32, Vec<u8>>,
	pub root_entries: BTreeMap<String, FatDirEntry>,
}

impl Default for FastFatDriver {
	fn default() -> Self {
		Self::new(4096, 128)
	}
}

impl FastFatDriver {
	pub const DRIVER_PATH: &'static str = r"\FileSystem\Fastfat";
	pub const DEVICE_PATH: &'static str = r"\Fat";

	pub fn new(cluster_size: usize, total_clusters: usize) -> Self {
		let count = total_clusters.max(8);
		let mut fat = vec![FAT32_FREE; count];
		fat[0] = 0x0FFF_FFF8; // Media descriptor
		fat[1] = FAT32_EOC;
		fat[2] = FAT32_EOC; // Root directory cluster
		Self {
			cluster_size: cluster_size.max(512),
			fat,
			clusters: BTreeMap::new(),
			root_entries: BTreeMap::new(),
		}
	}

	fn alloc_free_cluster(&mut self) -> Result<u32, u32> {
		for idx in 3..self.fat.len() {
			if self.fat[idx] == FAT32_FREE {
				self.fat[idx] = FAT32_EOC;
				return Ok(idx as u32);
			}
		}
		Err(STATUS_INSUFFICIENT_RESOURCES)
	}

	pub fn follow_cluster_chain(&self, start_cluster: u32) -> Vec<u32> {
		let mut chain = Vec::new();
		let mut cur = start_cluster;
		while cur >= 2 && (cur as usize) < self.fat.len() && chain.len() < self.fat.len() {
			chain.push(cur);
			let next = self.fat[cur as usize] & 0x0FFF_FFFF;
			if next >= 0x0FFF_FFF8 || next == FAT32_FREE || next == FAT32_BAD {
				break;
			}
			cur = next;
		}
		chain
	}

	pub fn write_file(&mut self, name: &str, data: &[u8]) -> Result<Vec<u32>, u32> {
		let key = name.to_ascii_uppercase();
		if let Some(old) = self.root_entries.remove(&key) {
			self.free_chain(old.first_cluster);
		}
		if data.is_empty() {
			self.root_entries.insert(
				key,
				FatDirEntry {
					name: name.to_string(),
					first_cluster: 0,
					file_size: 0,
					is_dir: false,
				},
			);
			return Ok(Vec::new());
		}

		let needed = (data.len() + self.cluster_size - 1) / self.cluster_size;
		let mut chain = Vec::with_capacity(needed);
		for _ in 0..needed {
			let c = self.alloc_free_cluster()?;
			if let Some(&prev) = chain.last() {
				self.fat[prev as usize] = c;
			}
			chain.push(c);
		}
		for (i, &cluster) in chain.iter().enumerate() {
			let start = i * self.cluster_size;
			let end = (start + self.cluster_size).min(data.len());
			let mut buf = vec![0u8; self.cluster_size];
			buf[..end - start].copy_from_slice(&data[start..end]);
			self.clusters.insert(cluster, buf);
		}
		self.root_entries.insert(
			key,
			FatDirEntry {
				name: name.to_string(),
				first_cluster: chain[0],
				file_size: data.len() as u32,
				is_dir: false,
			},
		);
		Ok(chain)
	}

	pub fn read_file(&self, name: &str) -> Result<Vec<u8>, u32> {
		let key = name.to_ascii_uppercase();
		let entry = self.root_entries.get(&key).ok_or(STATUS_NO_SUCH_FILE)?;
		if entry.file_size == 0 {
			return Ok(Vec::new());
		}
		let chain = self.follow_cluster_chain(entry.first_cluster);
		let mut out = Vec::with_capacity(entry.file_size as usize);
		for c in chain {
			if let Some(buf) = self.clusters.get(&c) {
				out.extend_from_slice(buf);
			}
		}
		out.truncate(entry.file_size as usize);
		Ok(out)
	}

	pub fn free_chain(&mut self, start_cluster: u32) {
		let chain = self.follow_cluster_chain(start_cluster);
		for c in chain {
			self.fat[c as usize] = FAT32_FREE;
			self.clusters.remove(&c);
		}
	}
}

// ============================================================================
// 7. cdfs.sys - ISO-9660 Read-Only Optical Filesystem
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Iso9660DirRecord {
	pub name: String,
	pub extent_lba: u32,
	pub data_length: u32,
	pub is_directory: bool,
}

#[derive(Debug, Clone, Default)]
pub struct CdfsDriver {
	pub volume_id: String,
	pub root_extent_lba: u32,
	pub root_data_length: u32,
	pub mounted: bool,
}

impl CdfsDriver {
	pub const DRIVER_PATH: &'static str = r"\FileSystem\Cdfs";
	pub const DEVICE_PATH: &'static str = r"\Cdfs";

	pub fn new() -> Self {
		Self::default()
	}

	/// Mounts an ISO-9660 volume by validating the Primary Volume Descriptor at LBA 16.
	pub fn mount(&mut self, cdrom: &CdromDriver) -> u32 {
		let pvd = match cdrom.read_sector(16) {
			Ok(s) => s,
			Err(st) => return st,
		};
		if pvd.len() < 190 || pvd[0] != 0x01 || &pvd[1..6] != b"CD001" || pvd[6] != 0x01 {
			return STATUS_UNSUCCESSFUL;
		}
		let vol = core::str::from_utf8(&pvd[40..72])
			.unwrap_or("")
			.trim()
			.to_string();
		// Root Directory Record starts at byte 156 of PVD
		let root_lba = u32::from_le_bytes([pvd[158], pvd[159], pvd[160], pvd[161]]);
		let root_len = u32::from_le_bytes([pvd[166], pvd[167], pvd[168], pvd[169]]);
		self.volume_id = vol;
		self.root_extent_lba = root_lba;
		self.root_data_length = root_len;
		self.mounted = true;
		STATUS_SUCCESS
	}

	pub fn list_directory(&self, cdrom: &CdromDriver, dir_lba: u32, dir_len: u32) -> Result<Vec<Iso9660DirRecord>, u32> {
		if !self.mounted {
			return Err(STATUS_NO_SUCH_DEVICE);
		}
		let mut records = Vec::new();
		let sector = cdrom.read_sector(dir_lba)?;
		let limit = (dir_len as usize).min(sector.len());
		let mut off = 0usize;
		while off < limit {
			let rec_len = sector[off] as usize;
			if rec_len == 0 {
				break;
			}
			if off + rec_len > limit || rec_len < 34 {
				break;
			}
			let extent_lba = u32::from_le_bytes([
				sector[off + 2],
				sector[off + 3],
				sector[off + 4],
				sector[off + 5],
			]);
			let data_length = u32::from_le_bytes([
				sector[off + 10],
				sector[off + 11],
				sector[off + 12],
				sector[off + 13],
			]);
			let flags = sector[off + 25];
			let name_len = sector[off + 32] as usize;
			if off + 33 + name_len <= off + rec_len {
				let raw_name = &sector[off + 33..off + 33 + name_len];
				if raw_name != [0x00] && raw_name != [0x01] {
					let s = core::str::from_utf8(raw_name).unwrap_or("");
					let clean = s.split(';').next().unwrap_or(s).to_string();
					records.push(Iso9660DirRecord {
						name: clean,
						extent_lba,
						data_length,
						is_directory: (flags & 0x02) != 0,
					});
				}
			}
			off += rec_len;
		}
		Ok(records)
	}

	pub fn read_file_in_root(&self, cdrom: &CdromDriver, filename: &str) -> Result<Vec<u8>, u32> {
		let entries = self.list_directory(cdrom, self.root_extent_lba, self.root_data_length)?;
		let rec = entries
			.into_iter()
			.find(|e| !e.is_directory && e.name.eq_ignore_ascii_case(filename))
			.ok_or(STATUS_NO_SUCH_FILE)?;
		let mut out = Vec::with_capacity(rec.data_length as usize);
		let sectors_needed = ((rec.data_length as usize) + CDROM_SECTOR_SIZE - 1) / CDROM_SECTOR_SIZE;
		for i in 0..sectors_needed {
			let sec = cdrom.read_sector(rec.extent_lba + i as u32)?;
			out.extend_from_slice(&sec);
		}
		out.truncate(rec.data_length as usize);
		Ok(out)
	}

	/// Helper to build a valid ISO-9660 PVD sector for tests and image synthesis.
	pub fn build_pvd_sector(volume_id: &str, root_lba: u32, root_len: u32) -> Vec<u8> {
		let mut sec = vec![0u8; CDROM_SECTOR_SIZE];
		sec[0] = 0x01;
		sec[1..6].copy_from_slice(b"CD001");
		sec[6] = 0x01;
		let vid = volume_id.as_bytes();
		let copy_len = vid.len().min(32);
		sec[40..40 + copy_len].copy_from_slice(&vid[..copy_len]);
		for b in &mut sec[40 + copy_len..72] {
			*b = b' ';
		}
		sec[156] = 34;
		sec[158..162].copy_from_slice(&root_lba.to_le_bytes());
		sec[166..170].copy_from_slice(&root_len.to_le_bytes());
		sec[156 + 25] = 0x02;
		sec[156 + 32] = 1;
		sec[156 + 33] = 0x00;
		sec
	}

	/// Helper to encode a single ISO-9660 directory record.
	pub fn encode_dir_record(name: &str, extent_lba: u32, data_length: u32, is_dir: bool) -> Vec<u8> {
		let name_bytes = name.as_bytes();
		let mut rec_len = 33 + name_bytes.len();
		if rec_len % 2 != 0 {
			rec_len += 1;
		}
		let mut rec = vec![0u8; rec_len];
		rec[0] = rec_len as u8;
		rec[2..6].copy_from_slice(&extent_lba.to_le_bytes());
		rec[10..14].copy_from_slice(&data_length.to_le_bytes());
		rec[25] = if is_dir { 0x02 } else { 0x00 };
		rec[32] = name_bytes.len() as u8;
		rec[33..33 + name_bytes.len()].copy_from_slice(name_bytes);
		rec
	}
}

/// Composite container for storage class, filter manager, and filesystem drivers.
#[derive(Debug, Clone, Default)]
pub struct StorageClassFsDrivers {
	pub classpnp: ClassPnpDriver,
	pub disk: DiskDriver,
	pub cdrom: CdromDriver,
	pub fltmgr: FltMgrDriver,
	pub ntfs: NtfsDriver,
	pub fastfat: FastFatDriver,
	pub cdfs: CdfsDriver,
}

impl StorageClassFsDrivers {
	pub fn new() -> Self {
		Self {
			classpnp: ClassPnpDriver::new(),
			disk: DiskDriver::default(),
			cdrom: CdromDriver::new(),
			fltmgr: FltMgrDriver::new(),
			ntfs: NtfsDriver::default(),
			fastfat: FastFatDriver::default(),
			cdfs: CdfsDriver::new(),
		}
	}
}

// ============================================================================
// 8. ndproxy.sys - TAPI / CoNDIS WAN Call Manager Proxy
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NdProxyCallState {
	Idle,
	Offering,
	Connected,
	Disconnected,
}

#[derive(Debug, Clone)]
pub struct NdProxyVc {
	pub vc_handle: u32,
	pub address_family: u32,
	pub remote_address: String,
	pub state: NdProxyCallState,
}

#[derive(Debug, Clone)]
pub struct NdProxyDriver {
	next_vc: u32,
	pub vcs: BTreeMap<u32, NdProxyVc>,
}

impl Default for NdProxyDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl NdProxyDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\NDProxy";
	pub const DEVICE_PATH: &'static str = r"\Device\NDProxy";

	pub fn new() -> Self {
		Self {
			next_vc: 1,
			vcs: BTreeMap::new(),
		}
	}

	pub fn make_call(&mut self, address_family: u32, remote_address: &str) -> Result<u32, u32> {
		if remote_address.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let vc_handle = self.next_vc;
		self.next_vc += 1;
		self.vcs.insert(
			vc_handle,
			NdProxyVc {
				vc_handle,
				address_family,
				remote_address: remote_address.to_string(),
				state: NdProxyCallState::Connected,
			},
		);
		Ok(vc_handle)
	}

	pub fn close_call(&mut self, vc_handle: u32) -> u32 {
		match self.vcs.get_mut(&vc_handle) {
			Some(vc) => {
				vc.state = NdProxyCallState::Disconnected;
				STATUS_SUCCESS
			}
			None => STATUS_INVALID_HANDLE,
		}
	}
}

// ============================================================================
// 9. rasl2tp.sys - L2TPv2 Tunnel & Session Miniport Driver (RFC 2661)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum L2tpTunnelState {
	Idle,
	WaitCtlReply,
	Established,
	Closed,
}

#[derive(Debug, Clone)]
pub struct L2tpTunnel {
	pub local_tunnel_id: u16,
	pub remote_tunnel_id: u16,
	pub local_session_id: u16,
	pub remote_session_id: u16,
	pub state: L2tpTunnelState,
	pub tx_packets: u64,
	pub rx_packets: u64,
}

#[derive(Debug, Clone)]
pub struct RasL2tpDriver {
	next_id: u16,
	pub tunnels: BTreeMap<u16, L2tpTunnel>,
}

impl Default for RasL2tpDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl RasL2tpDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Rasl2tp";
	pub const DEVICE_PATH: &'static str = r"\Device\RasL2tp0";

	pub fn new() -> Self {
		Self {
			next_id: 1,
			tunnels: BTreeMap::new(),
		}
	}

	pub fn open_tunnel(&mut self, remote_tunnel_id: u16, remote_session_id: u16) -> u16 {
		let local_id = self.next_id;
		self.next_id = self.next_id.wrapping_add(1).max(1);
		self.tunnels.insert(
			local_id,
			L2tpTunnel {
				local_tunnel_id: local_id,
				remote_tunnel_id,
				local_session_id: local_id,
				remote_session_id,
				state: L2tpTunnelState::Established,
				tx_packets: 0,
				rx_packets: 0,
			},
		);
		local_id
	}

	/// Encapsulates a PPP payload in an L2TPv2 data header (version 2, length bit set).
	pub fn encapsulate_ppp(&mut self, local_tunnel_id: u16, ppp_payload: &[u8]) -> Result<Vec<u8>, u32> {
		let tun = self
			.tunnels
			.get_mut(&local_tunnel_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		if tun.state != L2tpTunnelState::Established {
			return Err(STATUS_UNSUCCESSFUL);
		}
		let total_len = (8 + ppp_payload.len()) as u16;
		let mut frame = Vec::with_capacity(total_len as usize);
		// Flags: T=0 (data), L=1 (length present), Ver=2 -> 0x4002
		frame.extend_from_slice(&0x4002u16.to_be_bytes());
		frame.extend_from_slice(&total_len.to_be_bytes());
		frame.extend_from_slice(&tun.remote_tunnel_id.to_be_bytes());
		frame.extend_from_slice(&tun.remote_session_id.to_be_bytes());
		frame.extend_from_slice(ppp_payload);
		tun.tx_packets += 1;
		Ok(frame)
	}

	pub fn decapsulate_ppp(&mut self, frame: &[u8]) -> Result<(u16, Vec<u8>), u32> {
		if frame.len() < 8 {
			return Err(STATUS_BUFFER_TOO_SMALL);
		}
		let flags = u16::from_be_bytes([frame[0], frame[1]]);
		if (flags & 0x000F) != 2 || (flags & 0x8000) != 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let tunnel_id = u16::from_be_bytes([frame[4], frame[5]]);
		if let Some(tun) = self.tunnels.get_mut(&tunnel_id) {
			tun.rx_packets += 1;
		}
		Ok((tunnel_id, frame[8..].to_vec()))
	}
}

// ============================================================================
// 10. rassstp.sys - MS-SSTP (Secure Socket Tunneling Protocol) Miniport
// ============================================================================

pub const SSTP_VERSION_1_0: u8 = 0x10;
pub const SSTP_MSG_CALL_CONNECT_REQUEST: u16 = 0x0001;
pub const SSTP_MSG_CALL_CONNECT_ACK: u16 = 0x0002;
pub const SSTP_MSG_CALL_CONNECTED: u16 = 0x0004;
pub const SSTP_MSG_CALL_DISCONNECT: u16 = 0x0006;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SstpSessionState {
	Disconnected,
	ConnectRequestSent,
	ConnectAckReceived,
	CallConnected,
}

#[derive(Debug, Clone)]
pub struct SstpSession {
	pub session_id: u32,
	pub host: String,
	pub port: u16,
	pub state: SstpSessionState,
	pub crypto_nonce: [u8; 32],
	pub tx_frames: u64,
}

#[derive(Debug, Clone)]
pub struct RasSstpDriver {
	next_session: u32,
	pub sessions: BTreeMap<u32, SstpSession>,
}

impl Default for RasSstpDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl RasSstpDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\RasSstp";
	pub const DEVICE_PATH: &'static str = r"\Device\RasSstp0";

	pub fn new() -> Self {
		Self {
			next_session: 1,
			sessions: BTreeMap::new(),
		}
	}

	pub fn start_session(&mut self, host: &str, port: u16) -> u32 {
		let id = self.next_session;
		self.next_session += 1;
		self.sessions.insert(
			id,
			SstpSession {
				session_id: id,
				host: host.to_string(),
				port,
				state: SstpSessionState::ConnectRequestSent,
				crypto_nonce: [0x5Au8; 32],
				tx_frames: 0,
			},
		);
		id
	}

	pub fn handle_control_msg(&mut self, session_id: u32, msg_type: u16) -> u32 {
		let sess = match self.sessions.get_mut(&session_id) {
			Some(s) => s,
			None => return STATUS_INVALID_HANDLE,
		};
		match msg_type {
			SSTP_MSG_CALL_CONNECT_ACK if sess.state == SstpSessionState::ConnectRequestSent => {
				sess.state = SstpSessionState::ConnectAckReceived;
				STATUS_SUCCESS
			}
			SSTP_MSG_CALL_CONNECTED if sess.state == SstpSessionState::ConnectAckReceived => {
				sess.state = SstpSessionState::CallConnected;
				STATUS_SUCCESS
			}
			SSTP_MSG_CALL_DISCONNECT => {
				sess.state = SstpSessionState::Disconnected;
				STATUS_SUCCESS
			}
			_ => STATUS_INVALID_PARAMETER,
		}
	}

	/// Frames a PPP packet as an SSTP data packet (`version = 0x10`, `flags = 0x00`).
	pub fn frame_data_packet(&mut self, session_id: u32, ppp_payload: &[u8]) -> Result<Vec<u8>, u32> {
		let sess = self
			.sessions
			.get_mut(&session_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		if sess.state != SstpSessionState::CallConnected {
			return Err(STATUS_UNSUCCESSFUL);
		}
		let total_len = (4 + ppp_payload.len()) as u16;
		let mut pkt = Vec::with_capacity(total_len as usize);
		pkt.push(SSTP_VERSION_1_0);
		pkt.push(0x00); // C=0 (Data packet)
		pkt.extend_from_slice(&(total_len & 0x0FFF).to_be_bytes());
		pkt.extend_from_slice(ppp_payload);
		sess.tx_frames += 1;
		Ok(pkt)
	}
}

/// Composite container for `ndproxy.sys`, `rasl2tp.sys`, and `rassstp.sys`.
#[derive(Debug, Clone, Default)]
pub struct RasDrivers {
	pub ndproxy: NdProxyDriver,
	pub rasl2tp: RasL2tpDriver,
	pub rassstp: RasSstpDriver,
}

impl RasDrivers {
	pub fn new() -> Self {
		Self {
			ndproxy: NdProxyDriver::new(),
			rasl2tp: RasL2tpDriver::new(),
			rassstp: RasSstpDriver::new(),
		}
	}
}
