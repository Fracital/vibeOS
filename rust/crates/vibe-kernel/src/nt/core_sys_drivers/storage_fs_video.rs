//! Core NT storage, file system recognition, video, bootvid, KDCOM, and HAL drivers:
//! - `null.sys` (`NullDriver`, `\Device\Null`)
//! - `beep.sys` (`BeepDriver`, `\Device\Beep`)
//! - `fs_rec.sys` (`FsRecDriver`, boot-sector / volume-descriptor magic recognizer)
//! - `pciidex.sys` + `intelide.sys` + `atapi.sys` (`IdeAtapiStack`)
//! - `mountmgr.sys` + `partmgr.sys` + `volmgr.sys` (`MountPartVolMgr`)
//! - `videoprt.sys` + `bootvid.dll` + `kdcom.dll` + `hal.dll` (`VideoBootVidHal`)

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_BUFFER_TOO_SMALL, STATUS_END_OF_FILE, STATUS_INVALID_PARAMETER, STATUS_NO_SUCH_DEVICE,
	STATUS_OBJECT_NAME_NOT_FOUND, STATUS_SUCCESS,
};

pub const STATUS_INVALID_DEVICE_REQUEST: u32 = 0xC000_0010;

// ============================================================================
// 1. null.sys (`\Device\Null`)
// ============================================================================

/// Zero-cost sink / immediate-EOF NT device driver (`null.sys`).
#[derive(Debug, Clone, Default)]
pub struct NullDriver {
	pub open_handles: u64,
	pub read_calls: u64,
	pub write_calls: u64,
	pub bytes_discarded: u64,
}

impl NullDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Null";
	pub const DEVICE_PATH: &'static str = r"\Device\Null";

	pub fn new() -> Self {
		Self::default()
	}

	pub fn create(&mut self) -> u32 {
		self.open_handles = self.open_handles.saturating_add(1);
		STATUS_SUCCESS
	}

	pub fn close(&mut self) -> u32 {
		self.open_handles = self.open_handles.saturating_sub(1);
		STATUS_SUCCESS
	}

	/// `IRP_MJ_WRITE`: accepts any buffer and discards all bytes at zero cost.
	pub fn write(&mut self, data: &[u8]) -> (u32, usize) {
		self.write_calls = self.write_calls.saturating_add(1);
		self.bytes_discarded = self.bytes_discarded.saturating_add(data.len() as u64);
		(STATUS_SUCCESS, data.len())
	}

	/// `IRP_MJ_READ`: always returns `STATUS_END_OF_FILE` with 0 bytes read.
	pub fn read(&mut self, _out: &mut [u8]) -> (u32, usize) {
		self.read_calls = self.read_calls.saturating_add(1);
		(STATUS_END_OF_FILE, 0)
	}

	/// `IRP_MJ_QUERY_INFORMATION`: standard file length is always 0.
	pub fn query_file_length(&self) -> u64 {
		0
	}
}

// ============================================================================
// 2. beep.sys (`\Device\Beep`)
// ============================================================================

/// `CTL_CODE(FILE_DEVICE_BEEP, 0, METHOD_BUFFERED, FILE_ANY_ACCESS)`
pub const IOCTL_BEEP_SET: u32 = 0x0001_0000;
pub const BEEP_FREQUENCY_MINIMUM: u32 = 0x25; // 37 Hz
pub const BEEP_FREQUENCY_MAXIMUM: u32 = 0x7FFF; // 32767 Hz
pub const BEEP_DURATION_INFINITE: u32 = 0xFFFF_FFFF;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BeepSetParameters {
	pub frequency: u32,
	pub duration: u32,
}

/// Legacy PC speaker driver (`beep.sys`, `\Device\Beep`).
#[derive(Debug, Clone, Default)]
pub struct BeepDriver {
	pub active: bool,
	pub current_frequency: u32,
	pub current_duration_ms: u32,
	pub history: Vec<BeepSetParameters>,
}

impl BeepDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Beep";
	pub const DEVICE_PATH: &'static str = r"\Device\Beep";

	pub fn new() -> Self {
		Self::default()
	}

	/// Dispatches `IOCTL_BEEP_SET` or rejects unknown IOCTLs.
	pub fn device_control(&mut self, ioctl: u32, params: BeepSetParameters) -> u32 {
		if ioctl != IOCTL_BEEP_SET {
			return STATUS_INVALID_DEVICE_REQUEST;
		}
		self.ioctl_beep_set(params)
	}

	pub fn ioctl_beep_set(&mut self, params: BeepSetParameters) -> u32 {
		// Frequency 0 and duration 0 stops an active tone.
		if params.frequency == 0 && params.duration == 0 {
			self.stop();
			self.history.push(params);
			return STATUS_SUCCESS;
		}
		if params.frequency < BEEP_FREQUENCY_MINIMUM || params.frequency > BEEP_FREQUENCY_MAXIMUM {
			return STATUS_INVALID_PARAMETER;
		}
		self.active = params.duration > 0;
		self.current_frequency = params.frequency;
		self.current_duration_ms = params.duration;
		self.history.push(params);
		STATUS_SUCCESS
	}

	pub fn stop(&mut self) {
		self.active = false;
		self.current_frequency = 0;
		self.current_duration_ms = 0;
	}

	pub fn is_beeping(&self) -> bool {
		self.active
	}
}

// ============================================================================
// 3. fs_rec.sys (`\Device\FsRec`)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecognizedFs {
	Ntfs,
	ExFat,
	Fat32,
	Fat16,
	Fat12,
	Cdfs,
	Udfs,
	Unknown,
}

impl RecognizedFs {
	pub fn target_driver_name(self) -> Option<&'static str> {
		match self {
			Self::Ntfs => Some(r"\FileSystem\Ntfs"),
			Self::ExFat => Some(r"\FileSystem\Exfat"),
			Self::Fat32 | Self::Fat16 | Self::Fat12 => Some(r"\FileSystem\Fastfat"),
			Self::Cdfs => Some(r"\FileSystem\Cdfs"),
			Self::Udfs => Some(r"\FileSystem\Udfs"),
			Self::Unknown => None,
		}
	}
}

/// File System Recognizer (`fs_rec.sys`).
/// Inspects boot sectors (sector 0) and optical volume descriptors (offset 0x8000)
/// to identify NTFS, exFAT, FAT12/16/32, CDFS (`CD001`), and UDFS (`BEA01`).
#[derive(Debug, Clone, Default)]
pub struct FsRecDriver {
	pub mount_probes: u64,
	pub last_recognized: Option<RecognizedFs>,
}

impl FsRecDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Fs_Rec";
	pub const DEVICE_PATH: &'static str = r"\Device\FsRec";

	pub fn new() -> Self {
		Self::default()
	}

	/// Recognize a disk file system from its 512-byte boot sector (LBA 0),
	/// or an optical volume descriptor if a 2048-byte descriptor is passed directly.
	pub fn recognize_boot_sector(&mut self, buf: &[u8]) -> RecognizedFs {
		self.mount_probes = self.mount_probes.saturating_add(1);
		let fs = Self::probe_sector0(buf).unwrap_or_else(|| {
			Self::probe_optical_descriptor(buf).unwrap_or(RecognizedFs::Unknown)
		});
		self.last_recognized = Some(fs);
		fs
	}

	/// Recognize from a larger volume prefix buffer (checks offset 0x8000 for optical
	/// descriptors first when present, then sector 0 for disk file systems).
	pub fn recognize_volume(&mut self, volume_head: &[u8]) -> RecognizedFs {
		self.mount_probes = self.mount_probes.saturating_add(1);
		let mut detected = Self::probe_sector0(volume_head);
		if detected.is_none() && volume_head.len() >= 0x8006 {
			detected = Self::probe_optical_descriptor(&volume_head[0x8000..]);
		}
		if detected.is_none() {
			detected = Self::probe_optical_descriptor(volume_head);
		}
		let fs = detected.unwrap_or(RecognizedFs::Unknown);
		self.last_recognized = Some(fs);
		fs
	}

	fn probe_sector0(sector: &[u8]) -> Option<RecognizedFs> {
		if sector.len() < 512 {
			return None;
		}
		// NTFS: OEM ID at [3..11] == "NTFS    "
		if &sector[3..11] == b"NTFS    " {
			return Some(RecognizedFs::Ntfs);
		}
		// exFAT: OEM ID at [3..11] == "EXFAT   "
		if &sector[3..11] == b"EXFAT   " {
			return Some(RecognizedFs::ExFat);
		}
		// Explicit FAT32 label at [82..90]
		if &sector[82..90] == b"FAT32   " {
			return Some(RecognizedFs::Fat32);
		}
		// Explicit FAT16 / FAT12 label at [54..62]
		if &sector[54..62] == b"FAT16   " {
			return Some(RecognizedFs::Fat16);
		}
		if &sector[54..62] == b"FAT12   " {
			return Some(RecognizedFs::Fat12);
		}
		// Fallback BPB cluster-count classification for FAT volumes without ASCII labels
		let has_jump = sector[0] == 0xEB || sector[0] == 0xE9;
		let has_sig = sector[510] == 0x55 && sector[511] == 0xAA;
		if has_jump && has_sig {
			let bytes_per_sec = u16::from_le_bytes([sector[11], sector[12]]) as u32;
			let sec_per_clus = sector[13] as u32;
			let reserved_sec = u16::from_le_bytes([sector[14], sector[15]]) as u32;
			let num_fats = sector[16] as u32;
			let root_entries = u16::from_le_bytes([sector[17], sector[18]]) as u32;
			let total_sec_16 = u16::from_le_bytes([sector[19], sector[20]]) as u32;
			let fat_sz_16 = u16::from_le_bytes([sector[22], sector[23]]) as u32;
			let total_sec_32 = u32::from_le_bytes([sector[32], sector[33], sector[34], sector[35]]);
			let fat_sz_32 = u32::from_le_bytes([sector[36], sector[37], sector[38], sector[39]]);

			let valid_bps = matches!(bytes_per_sec, 512 | 1024 | 2048 | 4096);
			if valid_bps && sec_per_clus > 0 && sec_per_clus.is_power_of_two() && num_fats > 0 {
				let root_dir_sectors = (root_entries * 32).div_ceil(bytes_per_sec);
				let fat_sz = if fat_sz_16 != 0 { fat_sz_16 } else { fat_sz_32 };
				let total_sec = if total_sec_16 != 0 {
					total_sec_16
				} else {
					total_sec_32
				};
				let overhead = reserved_sec
					.saturating_add(num_fats.saturating_mul(fat_sz))
					.saturating_add(root_dir_sectors);
				if total_sec > overhead && fat_sz > 0 {
					let data_sectors = total_sec - overhead;
					let clusters = data_sectors / sec_per_clus;
					if clusters < 4085 {
						return Some(RecognizedFs::Fat12);
					} else if clusters < 65525 {
						return Some(RecognizedFs::Fat16);
					} else {
						return Some(RecognizedFs::Fat32);
					}
				}
			}
		}
		None
	}

	fn probe_optical_descriptor(desc: &[u8]) -> Option<RecognizedFs> {
		if desc.len() < 6 {
			return None;
		}
		// UDFS (ECMA-167): Beginning Extended Area Descriptor "BEA01"
		if &desc[1..6] == b"BEA01" {
			return Some(RecognizedFs::Udfs);
		}
		// CDFS (ISO-9660): Primary Volume Descriptor (type 0x01) + "CD001"
		if desc[0] == 0x01 && &desc[1..6] == b"CD001" {
			return Some(RecognizedFs::Cdfs);
		}
		// Scan subsequent 2048-byte descriptors in the VRS for BEA01 / CD001
		let mut offset = 2048usize;
		while offset + 6 <= desc.len() && offset <= 2048 * 8 {
			if &desc[offset + 1..offset + 6] == b"BEA01" {
				return Some(RecognizedFs::Udfs);
			}
			if desc[offset] == 0x01 && &desc[offset + 1..offset + 6] == b"CD001" {
				return Some(RecognizedFs::Cdfs);
			}
			offset += 2048;
		}
		None
	}
}

// ============================================================================
// 4. pciidex.sys + intelide.sys + atapi.sys (IDE / ATAPI storage stack)
// ============================================================================

pub const ATA_CMD_READ_SECTORS: u8 = 0x20;
pub const ATA_CMD_READ_SECTORS_EXT: u8 = 0x24;
pub const ATA_CMD_WRITE_SECTORS: u8 = 0x30;
pub const ATA_CMD_WRITE_SECTORS_EXT: u8 = 0x34;
pub const ATA_CMD_PACKET: u8 = 0xA0;
pub const ATA_CMD_IDENTIFY_PACKET_DEVICE: u8 = 0xA1;
pub const ATA_CMD_IDENTIFY_DEVICE: u8 = 0xEC;

pub const ATAPI_CDB_TEST_UNIT_READY: u8 = 0x00;
pub const ATAPI_CDB_INQUIRY: u8 = 0x12;
pub const ATAPI_CDB_READ_CAPACITY_10: u8 = 0x25;
pub const ATAPI_CDB_READ_10: u8 = 0x28;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdeDeviceKind {
	AtaDisk,
	AtapiCdRom,
}

/// IDE device PDO managed by `atapi.sys`.
#[derive(Debug, Clone)]
pub struct IdeDevice {
	pub pdo_name: String,
	pub channel: u8,
	pub target: u8,
	pub kind: IdeDeviceKind,
	pub model: String,
	pub serial: String,
	pub firmware: String,
	pub total_sectors: u64,
	pub sector_size: usize,
	pub sectors: BTreeMap<u64, Vec<u8>>,
}

impl IdeDevice {
	pub fn new_ata_disk(
		channel: u8,
		target: u8,
		model: &str,
		serial: &str,
		total_sectors: u64,
	) -> Self {
		Self {
			pdo_name: format!(r"\Device\Ide\IdeDeviceP{}T{}L0-0", channel, target),
			channel,
			target,
			kind: IdeDeviceKind::AtaDisk,
			model: model.to_string(),
			serial: serial.to_string(),
			firmware: "1.00".to_string(),
			total_sectors,
			sector_size: 512,
			sectors: BTreeMap::new(),
		}
	}

	pub fn new_atapi_cdrom(channel: u8, target: u8, model: &str, total_blocks: u64) -> Self {
		Self {
			pdo_name: format!(r"\Device\Ide\IdeDeviceP{}T{}L0-0", channel, target),
			channel,
			target,
			kind: IdeDeviceKind::AtapiCdRom,
			model: model.to_string(),
			serial: "VIBE-CDROM".to_string(),
			firmware: "1.00".to_string(),
			total_sectors: total_blocks,
			sector_size: 2048,
			sectors: BTreeMap::new(),
		}
	}

	/// Build a 512-byte ATA `IDENTIFY_DEVICE` (0xEC) or `IDENTIFY_PACKET_DEVICE` (0xA1) payload.
	pub fn identify_device(&self) -> [u8; 512] {
		let mut words = [0u16; 256];
		// Word 0: general configuration (0x0040 fixed disk, 0x85C0 ATAPI CD-ROM)
		words[0] = match self.kind {
			IdeDeviceKind::AtaDisk => 0x0040,
			IdeDeviceKind::AtapiCdRom => 0x85C0,
		};
		// Serial (words 10..20), Firmware (words 23..27), Model (words 27..47)
		write_ata_ascii(&mut words[10..20], &self.serial);
		write_ata_ascii(&mut words[23..27], &self.firmware);
		write_ata_ascii(&mut words[27..47], &self.model);
		// Word 49: capabilities (LBA supported bit 9, DMA supported bit 8)
		words[49] = (1 << 9) | (1 << 8);
		// Words 60..61: total LBA28 addressable sectors (clamped to 0x0FFF_FFFF)
		let lba28 = self.total_sectors.min(0x0FFF_FFFF) as u32;
		words[60] = (lba28 & 0xFFFF) as u16;
		words[61] = ((lba28 >> 16) & 0xFFFF) as u16;
		// Word 83: command set supported (bit 10 = LBA48)
		words[83] = (1 << 14) | (1 << 10);
		// Words 100..103: total LBA48 sectors
		words[100] = (self.total_sectors & 0xFFFF) as u16;
		words[101] = ((self.total_sectors >> 16) & 0xFFFF) as u16;
		words[102] = ((self.total_sectors >> 32) & 0xFFFF) as u16;
		words[103] = ((self.total_sectors >> 48) & 0xFFFF) as u16;

		let mut out = [0u8; 512];
		for (i, w) in words.iter().enumerate() {
			let b = w.to_le_bytes();
			out[i * 2] = b[0];
			out[i * 2 + 1] = b[1];
		}
		out
	}

	/// ATA LBA28 or LBA48 sector read.
	pub fn ata_read(&self, lba: u64, sector_count: u16, lba48: bool) -> Result<Vec<u8>, u32> {
		if self.kind != IdeDeviceKind::AtaDisk {
			return Err(STATUS_INVALID_DEVICE_REQUEST);
		}
		if !lba48 && (lba >= (1 << 28) || sector_count > 256) {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let count = sector_count as u64;
		if count == 0 || lba.saturating_add(count) > self.total_sectors {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let mut buf = Vec::with_capacity((count as usize) * self.sector_size);
		for s in 0..count {
			if let Some(sec) = self.sectors.get(&(lba + s)) {
				buf.extend_from_slice(sec);
			} else {
				buf.resize(buf.len() + self.sector_size, 0);
			}
		}
		Ok(buf)
	}

	/// ATA LBA28 or LBA48 sector write.
	pub fn ata_write(&mut self, lba: u64, data: &[u8], lba48: bool) -> Result<usize, u32> {
		if self.kind != IdeDeviceKind::AtaDisk {
			return Err(STATUS_INVALID_DEVICE_REQUEST);
		}
		if data.is_empty() || !data.len().is_multiple_of(self.sector_size) {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let count = (data.len() / self.sector_size) as u64;
		if !lba48 && (lba >= (1 << 28) || count > 256) {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if lba.saturating_add(count) > self.total_sectors {
			return Err(STATUS_INVALID_PARAMETER);
		}
		for s in 0..count {
			let start = (s as usize) * self.sector_size;
			let end = start + self.sector_size;
			self.sectors.insert(lba + s, data[start..end].to_vec());
		}
		Ok(data.len())
	}

	/// Preload a 2048-byte optical block on an ATAPI CD-ROM device.
	pub fn write_cdrom_block(&mut self, lba: u64, block: &[u8]) -> u32 {
		if self.kind != IdeDeviceKind::AtapiCdRom || block.len() != self.sector_size {
			return STATUS_INVALID_PARAMETER;
		}
		if lba >= self.total_sectors {
			return STATUS_INVALID_PARAMETER;
		}
		self.sectors.insert(lba, block.to_vec());
		STATUS_SUCCESS
	}

	/// Execute an ATAPI `PACKET` (0xA0) 12-byte SCSI CDB.
	pub fn atapi_packet(&self, cdb: &[u8; 12]) -> Result<Vec<u8>, u32> {
		if self.kind != IdeDeviceKind::AtapiCdRom {
			return Err(STATUS_INVALID_DEVICE_REQUEST);
		}
		match cdb[0] {
			ATAPI_CDB_TEST_UNIT_READY => Ok(Vec::new()),
			ATAPI_CDB_INQUIRY => {
				let mut resp = vec![0u8; 36];
				resp[0] = 0x05; // Peripheral Device Type: CD/DVD
				resp[1] = 0x80; // Removable media
				resp[2] = 0x00;
				resp[3] = 0x21; // ATAPI response format
				resp[4] = 31;
				let vendor = b"VIBEOS  ";
				resp[8..16].copy_from_slice(vendor);
				let mut prod = [b' '; 16];
				let mbytes = self.model.as_bytes();
				let copy_len = mbytes.len().min(16);
				prod[..copy_len].copy_from_slice(&mbytes[..copy_len]);
				resp[16..32].copy_from_slice(&prod);
				resp[32..36].copy_from_slice(b"1.00");
				Ok(resp)
			}
			ATAPI_CDB_READ_CAPACITY_10 => {
				let last_lba = self.total_sectors.saturating_sub(1).min(u32::MAX as u64) as u32;
				let blk_len = self.sector_size as u32;
				let mut resp = Vec::with_capacity(8);
				resp.extend_from_slice(&last_lba.to_be_bytes());
				resp.extend_from_slice(&blk_len.to_be_bytes());
				Ok(resp)
			}
			ATAPI_CDB_READ_10 => {
				let lba = u32::from_be_bytes([cdb[2], cdb[3], cdb[4], cdb[5]]) as u64;
				let count = u16::from_be_bytes([cdb[7], cdb[8]]) as u64;
				if lba.saturating_add(count) > self.total_sectors {
					return Err(STATUS_INVALID_PARAMETER);
				}
				let mut out = Vec::with_capacity((count as usize) * self.sector_size);
				for s in 0..count {
					if let Some(blk) = self.sectors.get(&(lba + s)) {
						out.extend_from_slice(blk);
					} else {
						out.resize(out.len() + self.sector_size, 0);
					}
				}
				Ok(out)
			}
			_ => Err(STATUS_INVALID_DEVICE_REQUEST),
		}
	}
}

fn write_ata_ascii(words: &mut [u16], text: &str) {
	let bytes = text.as_bytes();
	for (i, slot) in words.iter_mut().enumerate() {
		let hi = bytes.get(i * 2).copied().unwrap_or(b' ');
		let lo = bytes.get(i * 2 + 1).copied().unwrap_or(b' ');
		*slot = u16::from_be_bytes([hi, lo]);
	}
}

/// IDE channel PDO managed by `pciidex.sys`.
#[derive(Debug, Clone)]
pub struct PciIdeChannel {
	pub channel_index: u8,
	pub io_base: u16,
	pub ctrl_base: u16,
	pub irq: u8,
	pub dma_enabled: bool,
	pub master: Option<IdeDevice>,
	pub slave: Option<IdeDevice>,
}

/// Combined `pciidex.sys` + `intelide.sys` + `atapi.sys` stack.
#[derive(Debug, Clone)]
pub struct IdeAtapiStack {
	pub vendor_id: u16,
	pub device_id: u16,
	pub bm_ide_base: u16,
	pub channels: [PciIdeChannel; 2],
}

impl Default for IdeAtapiStack {
	fn default() -> Self {
		Self::new()
	}
}

impl IdeAtapiStack {
	pub const PCIIDEX_DRIVER: &'static str = r"\Driver\PCIIDEX";
	pub const INTELIDE_DRIVER: &'static str = r"\Driver\intelide";
	pub const ATAPI_DRIVER: &'static str = r"\Driver\atapi";

	pub fn new() -> Self {
		Self {
			vendor_id: 0x8086, // Intel PIIX4 IDE
			device_id: 0x7111,
			bm_ide_base: 0xC000,
			channels: [
				PciIdeChannel {
					channel_index: 0,
					io_base: 0x1F0,
					ctrl_base: 0x3F6,
					irq: 14,
					dma_enabled: true,
					master: None,
					slave: None,
				},
				PciIdeChannel {
					channel_index: 1,
					io_base: 0x170,
					ctrl_base: 0x376,
					irq: 15,
					dma_enabled: true,
					master: None,
					slave: None,
				},
			],
		}
	}

	pub fn attach_device(&mut self, channel: u8, target: u8, dev: IdeDevice) -> u32 {
		let Some(ch) = self.channels.get_mut(channel as usize) else {
			return STATUS_NO_SUCH_DEVICE;
		};
		match target {
			0 => ch.master = Some(dev),
			1 => ch.slave = Some(dev),
			_ => return STATUS_INVALID_PARAMETER,
		}
		STATUS_SUCCESS
	}

	pub fn device(&self, channel: u8, target: u8) -> Option<&IdeDevice> {
		let ch = self.channels.get(channel as usize)?;
		match target {
			0 => ch.master.as_ref(),
			1 => ch.slave.as_ref(),
			_ => None,
		}
	}

	pub fn device_mut(&mut self, channel: u8, target: u8) -> Option<&mut IdeDevice> {
		let ch = self.channels.get_mut(channel as usize)?;
		match target {
			0 => ch.master.as_mut(),
			1 => ch.slave.as_mut(),
			_ => None,
		}
	}

	/// Enumerate all attached IDE PDO names.
	pub fn enumerate_pdos(&self) -> Vec<String> {
		let mut out = Vec::new();
		for ch in &self.channels {
			if let Some(m) = &ch.master {
				out.push(m.pdo_name.clone());
			}
			if let Some(s) = &ch.slave {
				out.push(s.pdo_name.clone());
			}
		}
		out
	}
}

// ============================================================================
// 5. mountmgr.sys + partmgr.sys + volmgr.sys
// ============================================================================

pub const IOCTL_MOUNTMGR_CREATE_POINT: u32 = 0x006D_C000;
pub const IOCTL_MOUNTMGR_DELETE_POINTS: u32 = 0x006D_C004;
pub const IOCTL_MOUNTMGR_QUERY_POINTS: u32 = 0x006D_0008;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartitionTableKind {
	Mbr,
	Gpt,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartitionRecord {
	pub disk_number: u32,
	pub partition_number: u32,
	pub table_kind: PartitionTableKind,
	pub start_lba: u64,
	pub sector_count: u64,
	pub mbr_type: u8,
	pub bootable: bool,
	pub gpt_type_guid: [u8; 16],
	pub gpt_unique_guid: [u8; 16],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeObject {
	pub device_name: String,
	pub volume_guid: String,
	pub disk_number: u32,
	pub partition_number: u32,
	pub start_lba: u64,
	pub sector_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MountPointEntry {
	pub symbolic_link: String,
	pub device_name: String,
	pub unique_id: Vec<u8>,
}

/// Combined `partmgr.sys`, `volmgr.sys`, and `mountmgr.sys` volume/mount database.
#[derive(Debug, Clone, Default)]
pub struct MountPartVolMgr {
	pub partitions: Vec<PartitionRecord>,
	pub volumes: Vec<VolumeObject>,
	pub mount_points: Vec<MountPointEntry>,
	next_volume_index: u32,
}

impl MountPartVolMgr {
	pub const MOUNTMGR_DRIVER: &'static str = r"\Driver\MountMgr";
	pub const MOUNTMGR_DEVICE: &'static str = r"\Device\MountPointManager";
	pub const PARTMGR_DRIVER: &'static str = r"\Driver\PartMgr";
	pub const VOLMGR_DRIVER: &'static str = r"\Driver\VolMgr";

	pub fn new() -> Self {
		Self {
			partitions: Vec::new(),
			volumes: Vec::new(),
			mount_points: Vec::new(),
			next_volume_index: 1,
		}
	}

	/// `partmgr.sys`: parse an MBR sector (512 bytes) and register its non-empty partitions.
	pub fn parse_mbr_disk(&mut self, disk_number: u32, sector0: &[u8]) -> Result<Vec<PartitionRecord>, u32> {
		if sector0.len() < 512 || sector0[510] != 0x55 || sector0[511] != 0xAA {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let mut found = Vec::new();
		let mut part_num = 1u32;
		for slot in 0..4usize {
			let off = 446 + slot * 16;
			let bootable = sector0[off] == 0x80;
			let mbr_type = sector0[off + 4];
			let start_lba = u32::from_le_bytes([
				sector0[off + 8],
				sector0[off + 9],
				sector0[off + 10],
				sector0[off + 11],
			]) as u64;
			let sector_count = u32::from_le_bytes([
				sector0[off + 12],
				sector0[off + 13],
				sector0[off + 14],
				sector0[off + 15],
			]) as u64;
			if mbr_type == 0 || sector_count == 0 {
				continue;
			}
			let rec = PartitionRecord {
				disk_number,
				partition_number: part_num,
				table_kind: PartitionTableKind::Mbr,
				start_lba,
				sector_count,
				mbr_type,
				bootable,
				gpt_type_guid: [0u8; 16],
				gpt_unique_guid: [0u8; 16],
			};
			part_num += 1;
			self.partitions.push(rec.clone());
			found.push(rec);
		}
		Ok(found)
	}

	/// `partmgr.sys`: parse a GPT header (LBA 1) and its 128-byte partition entry array.
	pub fn parse_gpt_disk(
		&mut self,
		disk_number: u32,
		gpt_header: &[u8],
		entry_array: &[u8],
	) -> Result<Vec<PartitionRecord>, u32> {
		if gpt_header.len() < 92 || &gpt_header[0..8] != b"EFI PART" {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let num_entries = u32::from_le_bytes([
			gpt_header[80],
			gpt_header[81],
			gpt_header[82],
			gpt_header[83],
		]) as usize;
		let entry_size = u32::from_le_bytes([
			gpt_header[84],
			gpt_header[85],
			gpt_header[86],
			gpt_header[87],
		]) as usize;
		if entry_size < 128 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let mut found = Vec::new();
		let mut part_num = 1u32;
		for i in 0..num_entries {
			let off = i * entry_size;
			if off + 128 > entry_array.len() {
				break;
			}
			let entry = &entry_array[off..off + 128];
			let mut type_guid = [0u8; 16];
			type_guid.copy_from_slice(&entry[0..16]);
			if type_guid.iter().all(|&b| b == 0) {
				continue;
			}
			let mut unique_guid = [0u8; 16];
			unique_guid.copy_from_slice(&entry[16..32]);
			let first_lba = u64::from_le_bytes(entry[32..40].try_into().unwrap());
			let last_lba = u64::from_le_bytes(entry[40..48].try_into().unwrap());
			if last_lba < first_lba {
				continue;
			}
			let rec = PartitionRecord {
				disk_number,
				partition_number: part_num,
				table_kind: PartitionTableKind::Gpt,
				start_lba: first_lba,
				sector_count: last_lba - first_lba + 1,
				mbr_type: 0xEE,
				bootable: false,
				gpt_type_guid: type_guid,
				gpt_unique_guid: unique_guid,
			};
			part_num += 1;
			self.partitions.push(rec.clone());
			found.push(rec);
		}
		Ok(found)
	}

	/// `volmgr.sys`: materialize a `\Device\HarddiskVolumeN` for a partition.
	pub fn create_volume_for_partition(&mut self, part: &PartitionRecord) -> VolumeObject {
		let idx = self.next_volume_index;
		self.next_volume_index += 1;
		let device_name = format!(r"\Device\HarddiskVolume{}", idx);
		let volume_guid = format!(
			r"\??\Volume{{00000000-0000-0000-0000-{:012x}}}",
			(part.disk_number as u64) * 1000 + idx as u64
		);
		let vol = VolumeObject {
			device_name: device_name.clone(),
			volume_guid: volume_guid.clone(),
			disk_number: part.disk_number,
			partition_number: part.partition_number,
			start_lba: part.start_lba,
			sector_count: part.sector_count,
		};
		self.volumes.push(vol.clone());
		// Register GUID mount point automatically
		let _ = self.create_mount_point(&volume_guid, &device_name);
		vol
	}

	/// `mountmgr.sys`: `IOCTL_MOUNTMGR_CREATE_POINT` (e.g. `\DosDevices\C:` -> `\Device\HarddiskVolume1`).
	pub fn create_mount_point(&mut self, symbolic_link: &str, device_name: &str) -> u32 {
		if symbolic_link.is_empty() || device_name.is_empty() {
			return STATUS_INVALID_PARAMETER;
		}
		self.mount_points
			.retain(|m| !m.symbolic_link.eq_ignore_ascii_case(symbolic_link));
		self.mount_points.push(MountPointEntry {
			symbolic_link: symbolic_link.to_string(),
			device_name: device_name.to_string(),
			unique_id: device_name.as_bytes().to_vec(),
		});
		STATUS_SUCCESS
	}

	/// `mountmgr.sys`: assign a drive letter (`'C'`) to a volume device (`\Device\HarddiskVolume1`).
	pub fn assign_drive_letter(&mut self, letter: char, device_name: &str) -> u32 {
		let upper = letter.to_ascii_uppercase();
		if !upper.is_ascii_uppercase() {
			return STATUS_INVALID_PARAMETER;
		}
		let link = format!(r"\DosDevices\{}:", upper);
		self.create_mount_point(&link, device_name)
	}

	/// `mountmgr.sys`: resolve `"C:"` or `\DosDevices\C:` to `\Device\HarddiskVolumeN`.
	pub fn resolve_drive_letter(&self, letter_or_link: &str) -> Option<&str> {
		let normalized = if letter_or_link.len() == 2 && letter_or_link.ends_with(':') {
			format!(
				r"\DosDevices\{}:",
				letter_or_link.chars().next().unwrap().to_ascii_uppercase()
			)
		} else {
			letter_or_link.to_string()
		};
		self.mount_points
			.iter()
			.find(|m| m.symbolic_link.eq_ignore_ascii_case(&normalized))
			.map(|m| m.device_name.as_str())
	}

	/// `mountmgr.sys`: `IOCTL_MOUNTMGR_QUERY_POINTS` for a device name.
	pub fn query_mount_points(&self, device_name: &str) -> Vec<&MountPointEntry> {
		self.mount_points
			.iter()
			.filter(|m| m.device_name.eq_ignore_ascii_case(device_name))
			.collect()
	}

	/// `mountmgr.sys`: `IOCTL_MOUNTMGR_DELETE_POINTS`.
	pub fn delete_mount_point(&mut self, symbolic_link: &str) -> u32 {
		let before = self.mount_points.len();
		self.mount_points
			.retain(|m| !m.symbolic_link.eq_ignore_ascii_case(symbolic_link));
		if self.mount_points.len() == before {
			STATUS_OBJECT_NAME_NOT_FOUND
		} else {
			STATUS_SUCCESS
		}
	}
}

// ============================================================================
// 6. videoprt.sys + bootvid.dll + kdcom.dll + hal.dll
// ============================================================================

pub const IOCTL_VIDEO_QUERY_AVAIL_MODES: u32 = 0x0023_0400;
pub const IOCTL_VIDEO_QUERY_CURRENT_MODE: u32 = 0x0023_0404;
pub const IOCTL_VIDEO_SET_CURRENT_MODE: u32 = 0x0023_0408;
pub const IOCTL_VIDEO_MAP_VIDEO_MEMORY: u32 = 0x0023_0410;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoModeInfo {
	pub mode_index: u32,
	pub width: u32,
	pub height: u32,
	pub bits_per_pixel: u32,
	pub stride: u32,
	pub refresh_hz: u32,
}

/// `videoprt.sys` miniport registry, mode list, and IOCTL bridge.
#[derive(Debug, Clone)]
pub struct VideoPortDriver {
	pub miniport_name: String,
	pub modes: Vec<VideoModeInfo>,
	pub current_mode_index: u32,
	pub vram_physical_base: u64,
	pub vram_size: u64,
	pub mapped_virtual_base: Option<u64>,
}

impl Default for VideoPortDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl VideoPortDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\VideoPort";
	pub const DEVICE_PATH: &'static str = r"\Device\Video0";

	pub fn new() -> Self {
		Self {
			miniport_name: "vga.sys".to_string(),
			modes: vec![
				VideoModeInfo {
					mode_index: 0,
					width: 640,
					height: 480,
					bits_per_pixel: 4,
					stride: 320,
					refresh_hz: 60,
				},
				VideoModeInfo {
					mode_index: 1,
					width: 800,
					height: 600,
					bits_per_pixel: 32,
					stride: 800 * 4,
					refresh_hz: 60,
				},
				VideoModeInfo {
					mode_index: 2,
					width: 1024,
					height: 768,
					bits_per_pixel: 32,
					stride: 1024 * 4,
					refresh_hz: 60,
				},
			],
			current_mode_index: 0,
			vram_physical_base: 0xE000_0000,
			vram_size: 16 * 1024 * 1024,
			mapped_virtual_base: None,
		}
	}

	pub fn register_miniport(&mut self, name: &str, modes: Vec<VideoModeInfo>) {
		self.miniport_name = name.to_string();
		if !modes.is_empty() {
			self.modes = modes;
			self.current_mode_index = self.modes[0].mode_index;
		}
	}

	pub fn set_current_mode(&mut self, mode_index: u32) -> u32 {
		if self.modes.iter().any(|m| m.mode_index == mode_index) {
			self.current_mode_index = mode_index;
			STATUS_SUCCESS
		} else {
			STATUS_INVALID_PARAMETER
		}
	}

	pub fn query_current_mode(&self) -> Option<VideoModeInfo> {
		self.modes
			.iter()
			.copied()
			.find(|m| m.mode_index == self.current_mode_index)
	}

	pub fn map_video_memory(&mut self, virtual_base: u64) -> (u32, u64, u64) {
		self.mapped_virtual_base = Some(virtual_base);
		(STATUS_SUCCESS, virtual_base, self.vram_size)
	}
}

/// `bootvid.dll` VGA boot display driver (640x480 4-bit color index surface).
#[derive(Debug, Clone)]
pub struct BootVidDriver {
	pub initialized: bool,
	pub width: u32,
	pub height: u32,
	pub framebuffer: Vec<u8>,
	pub cursor_x: u32,
	pub cursor_y: u32,
	pub text_color: u8,
	pub displayed_strings: Vec<String>,
}

impl Default for BootVidDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl BootVidDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\BootVid";
	pub const DEVICE_PATH: &'static str = r"\Device\BootVid";

	pub fn new() -> Self {
		Self::with_dimensions(640, 480)
	}

	pub fn with_dimensions(width: u32, height: u32) -> Self {
		Self {
			initialized: false,
			width,
			height,
			framebuffer: vec![0u8; (width * height) as usize],
			cursor_x: 0,
			cursor_y: 0,
			text_color: 15, // White
			displayed_strings: Vec::new(),
		}
	}

	pub fn vid_initialize(&mut self, set_mode: bool) -> bool {
		self.initialized = true;
		if set_mode {
			self.framebuffer.fill(0);
			self.cursor_x = 0;
			self.cursor_y = 0;
		}
		true
	}

	pub fn vid_solid_color_fill(&mut self, x1: u32, y1: u32, x2: u32, y2: u32, color: u8) {
		if !self.initialized || self.width == 0 || self.height == 0 {
			return;
		}
		let max_x = x2.min(self.width - 1);
		let max_y = y2.min(self.height - 1);
		let c = color & 0x0F;
		for y in y1..=max_y {
			let row = (y * self.width) as usize;
			for x in x1..=max_x {
				self.framebuffer[row + x as usize] = c;
			}
		}
	}

	pub fn vid_display_string(&mut self, text: &str) {
		if !self.initialized {
			return;
		}
		self.displayed_strings.push(text.to_string());
		for ch in text.chars() {
			if ch == '\n' {
				self.cursor_x = 0;
				self.cursor_y = self.cursor_y.saturating_add(16);
				continue;
			}
			// Stamp a minimal 8x8 indicator block for visible characters
			if ch != ' ' && self.cursor_x + 8 <= self.width && self.cursor_y + 8 <= self.height {
				self.vid_solid_color_fill(
					self.cursor_x,
					self.cursor_y,
					self.cursor_x + 7,
					self.cursor_y + 7,
					self.text_color,
				);
			}
			self.cursor_x = self.cursor_x.saturating_add(8);
			if self.cursor_x + 8 > self.width {
				self.cursor_x = 0;
				self.cursor_y = self.cursor_y.saturating_add(16);
			}
		}
	}

	pub fn vid_bit_blt(&mut self, x: u32, y: u32, w: u32, h: u32, pixels: &[u8]) {
		if !self.initialized {
			return;
		}
		for dy in 0..h {
			let py = y.saturating_add(dy);
			if py >= self.height {
				break;
			}
			for dx in 0..w {
				let px = x.saturating_add(dx);
				if px >= self.width {
					break;
				}
				let src_idx = (dy * w + dx) as usize;
				if let Some(&color) = pixels.get(src_idx) {
					self.framebuffer[(py * self.width + px) as usize] = color & 0x0F;
				}
			}
		}
	}

	pub fn get_pixel(&self, x: u32, y: u32) -> u8 {
		if x >= self.width || y >= self.height {
			return 0;
		}
		self.framebuffer[(y * self.width + x) as usize]
	}
}

/// `kdcom.dll` COM1 kernel debugger packet transport.
pub const KD_PACKET_LEADER: u32 = 0x3030_3030;
pub const KD_CONTROL_PACKET_LEADER: u32 = 0x6969_6969;
pub const KD_PACKET_TRAILING_BYTE: u8 = 0xAA;

pub const PACKET_TYPE_KD_STATE_MANIPULATE: u16 = 2;
pub const PACKET_TYPE_KD_DEBUG_IO: u16 = 3;
pub const PACKET_TYPE_KD_ACKNOWLEDGE: u16 = 4;
pub const PACKET_TYPE_KD_RESEND: u16 = 5;
pub const PACKET_TYPE_KD_RESET: u16 = 6;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KdPacket {
	pub leader: u32,
	pub packet_type: u16,
	pub packet_id: u32,
	pub payload: Vec<u8>,
}

impl KdPacket {
	pub fn checksum(payload: &[u8]) -> u32 {
		payload.iter().fold(0u32, |acc, &b| acc.wrapping_add(b as u32))
	}

	pub fn serialize(&self) -> Vec<u8> {
		let mut out = Vec::with_capacity(16 + self.payload.len() + 1);
		out.extend_from_slice(&self.leader.to_le_bytes());
		out.extend_from_slice(&self.packet_type.to_le_bytes());
		out.extend_from_slice(&(self.payload.len() as u16).to_le_bytes());
		out.extend_from_slice(&self.packet_id.to_le_bytes());
		out.extend_from_slice(&Self::checksum(&self.payload).to_le_bytes());
		out.extend_from_slice(&self.payload);
		if !self.payload.is_empty() {
			out.push(KD_PACKET_TRAILING_BYTE);
		}
		out
	}

	pub fn deserialize(bytes: &[u8]) -> Result<(Self, usize), u32> {
		if bytes.len() < 16 {
			return Err(STATUS_BUFFER_TOO_SMALL);
		}
		let leader = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
		if leader != KD_PACKET_LEADER && leader != KD_CONTROL_PACKET_LEADER {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let packet_type = u16::from_le_bytes([bytes[4], bytes[5]]);
		let byte_count = u16::from_le_bytes([bytes[6], bytes[7]]) as usize;
		let packet_id = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
		let expected_sum = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
		let total_len = 16 + byte_count + usize::from(byte_count > 0);
		if bytes.len() < total_len {
			return Err(STATUS_BUFFER_TOO_SMALL);
		}
		let payload = bytes[16..16 + byte_count].to_vec();
		if byte_count > 0 && bytes[16 + byte_count] != KD_PACKET_TRAILING_BYTE {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if Self::checksum(&payload) != expected_sum {
			return Err(STATUS_INVALID_PARAMETER);
		}
		Ok((
			Self {
				leader,
				packet_type,
				packet_id,
				payload,
			},
			total_len,
		))
	}
}

#[derive(Debug, Clone)]
pub struct KdComDriver {
	pub com_port: u16,
	pub baud_rate: u32,
	pub initialized: bool,
	pub next_packet_id: u32,
	pub wire_buffer: Vec<u8>,
}

impl Default for KdComDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl KdComDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\KdCom";
	pub const DEVICE_PATH: &'static str = r"\Device\KdCom";

	pub fn new() -> Self {
		Self {
			com_port: 0x3F8,
			baud_rate: 115_200,
			initialized: false,
			next_packet_id: 0x8080_0000,
			wire_buffer: Vec::new(),
		}
	}

	pub fn kd_debugger_initialize(&mut self, com_port: u16, baud_rate: u32) -> u32 {
		self.com_port = com_port;
		self.baud_rate = baud_rate;
		self.initialized = true;
		STATUS_SUCCESS
	}

	pub fn kd_send_packet(&mut self, packet_type: u16, payload: &[u8]) -> u32 {
		if !self.initialized {
			return STATUS_NO_SUCH_DEVICE;
		}
		let leader = if matches!(
			packet_type,
			PACKET_TYPE_KD_ACKNOWLEDGE | PACKET_TYPE_KD_RESEND | PACKET_TYPE_KD_RESET
		) {
			KD_CONTROL_PACKET_LEADER
		} else {
			KD_PACKET_LEADER
		};
		let pkt = KdPacket {
			leader,
			packet_type,
			packet_id: self.next_packet_id,
			payload: payload.to_vec(),
		};
		self.next_packet_id = self.next_packet_id.wrapping_add(1);
		self.wire_buffer.extend_from_slice(&pkt.serialize());
		STATUS_SUCCESS
	}

	pub fn kd_receive_packet(&mut self) -> Result<KdPacket, u32> {
		let (pkt, consumed) = KdPacket::deserialize(&self.wire_buffer)?;
		self.wire_buffer.drain(..consumed);
		Ok(pkt)
	}
}

/// `hal.dll` Hardware Abstraction Layer (software interrupts, stall timer, PCI bus config).
pub const PASSIVE_LEVEL: u8 = 0;
pub const APC_LEVEL: u8 = 1;
pub const DISPATCH_LEVEL: u8 = 2;
pub const HIGH_LEVEL: u8 = 31;

#[derive(Debug, Clone, Default)]
pub struct HalDriver {
	pub current_irql: u8,
	pub pending_sw_interrupts: u32,
	pub total_stalled_us: u64,
	pub stall_calls: u64,
	/// Key: `(bus, slot_func)` -> 256-byte PCI config space.
	pub pci_config_space: BTreeMap<(u8, u8), [u8; 256]>,
}

impl HalDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Hal";
	pub const DEVICE_PATH: &'static str = r"\Device\Hal";

	pub fn new() -> Self {
		Self::default()
	}

	pub fn hal_request_software_interrupt(&mut self, irql: u8) -> u32 {
		if irql != APC_LEVEL && irql != DISPATCH_LEVEL {
			return STATUS_INVALID_PARAMETER;
		}
		self.pending_sw_interrupts |= 1u32 << irql;
		STATUS_SUCCESS
	}

	pub fn hal_clear_software_interrupt(&mut self, irql: u8) {
		if irql < 32 {
			self.pending_sw_interrupts &= !(1u32 << irql);
		}
	}

	pub fn is_software_interrupt_pending(&self, irql: u8) -> bool {
		irql < 32 && (self.pending_sw_interrupts & (1u32 << irql)) != 0
	}

	pub fn ke_stall_execution_processor(&mut self, microseconds: u32) {
		self.stall_calls = self.stall_calls.saturating_add(1);
		self.total_stalled_us = self.total_stalled_us.saturating_add(microseconds as u64);
	}

	pub fn register_pci_device(
		&mut self,
		bus: u8,
		slot: u8,
		func: u8,
		vendor_id: u16,
		device_id: u16,
		class_code: u32,
	) {
		let key = (bus, (slot << 3) | (func & 0x07));
		let mut cfg = [0u8; 256];
		cfg[0..2].copy_from_slice(&vendor_id.to_le_bytes());
		cfg[2..4].copy_from_slice(&device_id.to_le_bytes());
		cfg[8..12].copy_from_slice(&class_code.to_le_bytes());
		self.pci_config_space.insert(key, cfg);
	}

	/// `HalGetBusData` / `HalGetBusDataByOffset` for PCI Configuration Space.
	pub fn hal_get_bus_data(
		&self,
		bus: u8,
		slot: u8,
		func: u8,
		offset: usize,
		out: &mut [u8],
	) -> usize {
		let key = (bus, (slot << 3) | (func & 0x07));
		if offset >= 256 {
			return 0;
		}
		let copy_len = out.len().min(256 - offset);
		if let Some(cfg) = self.pci_config_space.get(&key) {
			out[..copy_len].copy_from_slice(&cfg[offset..offset + copy_len]);
		} else {
			// Unpopulated PCI slot reads all 0xFF
			out[..copy_len].fill(0xFF);
		}
		copy_len
	}
}

/// Unified container for `videoprt.sys`, `bootvid.dll`, `kdcom.dll`, and `hal.dll`.
#[derive(Debug, Clone, Default)]
pub struct VideoBootVidHal {
	pub videoprt: VideoPortDriver,
	pub bootvid: BootVidDriver,
	pub kdcom: KdComDriver,
	pub hal: HalDriver,
}

impl VideoBootVidHal {
	pub fn new() -> Self {
		Self {
			videoprt: VideoPortDriver::new(),
			bootvid: BootVidDriver::new(),
			kdcom: KdComDriver::new(),
			hal: HalDriver::new(),
		}
	}
}
