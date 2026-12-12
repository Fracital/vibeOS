//! NT Kernel Filesystem Drivers (`#![no_std]` + `alloc`):
//! - `npfs_msfs`: Named Pipe FS (`npfs.sys`, `\Device\NamedPipe`) and Mailslot FS
//!   (`msfs.sys`, `\Device\Mailslot`).
//! - `ntfs_drv`: NTFS (`ntfs.sys`) in-memory and on-disk MFT engine with USA fixup
//!   verification, `$STANDARD_INFORMATION`, `$FILE_NAME`, resident/non-resident `$DATA`
//!   data runs, `$REPARSE_POINT`, and Alternate Data Streams.
//! - `fat_cdfs`: FastFAT (`fastfat.sys`) 8.3/VFAT LFN + FAT12/16/32 cluster chains,
//!   and CDFS (`cdfs.sys`) ISO 9660 PVD + Joliet SVD (UCS-2BE).

extern crate alloc;

pub mod fat_cdfs;
pub mod npfs_msfs;
pub mod ntfs_drv;

use alloc::string::String;
use core::fmt;

pub use fat_cdfs::{
	decode_directory_entries, decode_lfn_sequence, encode_lfn_entries, encode_short_entry,
	format_short_name, generate_short_name, lfn_checksum, parse_iso_directory_records,
	parse_path_table, CdfsDriver, FastFatDriver, FatType, IsoDirRecord, IsoVolumeDescriptor,
	PathTableEntry, FAT_ATTR_ARCHIVE, FAT_ATTR_DIRECTORY, FAT_ATTR_HIDDEN, FAT_ATTR_LONG_NAME,
	FAT_ATTR_LONG_NAME_MASK, FAT_ATTR_READ_ONLY, FAT_ATTR_SYSTEM, FAT_ATTR_VOLUME_ID,
	ISO_FLAG_DIRECTORY, ISO_FLAG_HIDDEN, ISO_SECTOR_SIZE, ISO_STANDARD_ID, ISO_VD_PRIMARY,
	ISO_VD_START_SECTOR, ISO_VD_SUPPLEMENTARY, ISO_VD_TERMINATOR, LFN_CHARS_PER_ENTRY,
	LFN_LAST_LONG_ENTRY,
};
pub use npfs_msfs::{
	MailslotHandle, MailslotInfo, MsfsDriver, NpfsDriver, PeekResult, PipeAccess, PipeConfig,
	PipeEnd, PipeHandle, PipeInfo, PipeInstanceState, PipeReadMode, PipeReadResult, PipeType,
	MSFS_DEVICE_NAME, NPFS_DEVICE_NAME, PIPE_UNLIMITED_INSTANCES,
};
pub use ntfs_drv::{
	apply_usa_fixup, build_mft_record, decode_data_runs, encode_data_runs, encode_usa_fixup,
	parse_mft_record, split_ads_path, DataAttr, DataContent, DataRun, FileNameAttr, MftRecord,
	MftRecordHeader, NtfsVolume, ReparsePointData, StandardInfo, ATTR_DATA, ATTR_END_MARKER,
	ATTR_FILE_NAME, ATTR_REPARSE_POINT, ATTR_STANDARD_INFORMATION, FILE_NAME_NAMESPACE_DOS,
	FILE_NAME_NAMESPACE_POSIX, FILE_NAME_NAMESPACE_WIN32, FILE_NAME_NAMESPACE_WIN32_AND_DOS,
	IO_REPARSE_TAG_MOUNT_POINT, IO_REPARSE_TAG_SYMLINK, MFT_FLAG_DIRECTORY, MFT_FLAG_IN_USE,
	MFT_RECORD_MAGIC, NTFS_FIRST_USER_RECORD, NTFS_ROOT_DIR_RECORD, SYMLINK_FLAG_RELATIVE,
};

/// Common error type shared across all kernel filesystem drivers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FsError {
	NotFound,
	AlreadyExists,
	InvalidParameter,
	InvalidName,
	BufferTooSmall,
	PipeBusy,
	PipeNotConnected,
	PipeDisconnected,
	PipeClosing,
	PipeEmpty,
	MessageTooLarge,
	MoreData,
	NotADirectory,
	IsADirectory,
	CorruptData,
	Unsupported,
	AccessDenied,
	EndOfFile,
	NoMoreInstances,
	ReparsePoint,
}

impl FsError {
	/// Maps this filesystem error to its canonical NTSTATUS code.
	pub const fn to_ntstatus(self) -> u32 {
		match self {
			Self::NotFound => 0xC000_0034,          // STATUS_OBJECT_NAME_NOT_FOUND
			Self::AlreadyExists => 0xC000_0035,     // STATUS_OBJECT_NAME_COLLISION
			Self::InvalidParameter => 0xC000_000D,  // STATUS_INVALID_PARAMETER
			Self::InvalidName => 0xC000_0033,       // STATUS_OBJECT_NAME_INVALID
			Self::BufferTooSmall => 0xC000_0023,    // STATUS_BUFFER_TOO_SMALL
			Self::PipeBusy => 0xC000_00AE,          // STATUS_PIPE_BUSY
			Self::PipeNotConnected => 0xC000_00B3,  // STATUS_PIPE_NOT_CONNECTED
			Self::PipeDisconnected => 0xC000_00B0,  // STATUS_PIPE_DISCONNECTED
			Self::PipeClosing => 0xC000_00B1,       // STATUS_PIPE_CLOSING
			Self::PipeEmpty => 0xC000_00D9,         // STATUS_PIPE_EMPTY
			Self::MessageTooLarge => 0xC000_0023,   // STATUS_BUFFER_TOO_SMALL
			Self::MoreData => 0x8000_0005,          // STATUS_BUFFER_OVERFLOW
			Self::NotADirectory => 0xC000_0103,     // STATUS_NOT_A_DIRECTORY
			Self::IsADirectory => 0xC000_00BA,      // STATUS_FILE_IS_A_DIRECTORY
			Self::CorruptData => 0xC000_0102,       // STATUS_FILE_CORRUPT_ERROR
			Self::Unsupported => 0xC000_00BB,       // STATUS_NOT_SUPPORTED
			Self::AccessDenied => 0xC000_0022,      // STATUS_ACCESS_DENIED
			Self::EndOfFile => 0xC000_0011,         // STATUS_END_OF_FILE
			Self::NoMoreInstances => 0xC000_00AC,   // STATUS_INSTANCE_NOT_AVAILABLE
			Self::ReparsePoint => 0x0000_0104,      // STATUS_REPARSE
		}
	}
}

impl fmt::Display for FsError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		write!(f, "{:?} (NTSTATUS 0x{:08X})", self, self.to_ntstatus())
	}
}

/// Win32 / NT `FILE_ATTRIBUTE_*` bitmask.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FileAttributes(pub u32);

impl FileAttributes {
	pub const READONLY: Self = Self(0x0000_0001);
	pub const HIDDEN: Self = Self(0x0000_0002);
	pub const SYSTEM: Self = Self(0x0000_0004);
	pub const DIRECTORY: Self = Self(0x0000_0010);
	pub const ARCHIVE: Self = Self(0x0000_0020);
	pub const NORMAL: Self = Self(0x0000_0080);
	pub const TEMPORARY: Self = Self(0x0000_0100);
	pub const SPARSE_FILE: Self = Self(0x0000_0200);
	pub const REPARSE_POINT: Self = Self(0x0000_0400);
	pub const COMPRESSED: Self = Self(0x0000_0800);

	pub const fn new(bits: u32) -> Self {
		Self(bits)
	}

	pub const fn bits(self) -> u32 {
		self.0
	}

	pub const fn contains(self, other: Self) -> bool {
		(self.0 & other.0) == other.0
	}

	pub fn insert(&mut self, other: Self) {
		self.0 |= other.0;
	}

	pub fn remove(&mut self, other: Self) {
		self.0 &= !other.0;
	}

	pub const fn is_directory(self) -> bool {
		self.contains(Self::DIRECTORY)
	}

	pub const fn is_readonly(self) -> bool {
		self.contains(Self::READONLY)
	}

	pub const fn is_reparse_point(self) -> bool {
		self.contains(Self::REPARSE_POINT)
	}
}

/// Common directory entry returned by NTFS, FastFAT, and CDFS directory listings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
	pub name: String,
	pub short_name: Option<String>,
	pub attributes: FileAttributes,
	pub size: u64,
	pub file_id: u64,
	pub creation_time: u64,
	pub modified_time: u64,
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;
	use alloc::vec::Vec;

	#[test]
	fn integration_ntfs_ads_streamed_over_npfs_and_notified_via_msfs() {
		// 1. Create a file with an Alternate Data Stream and a junction on NTFS.
		let mut ntfs = NtfsVolume::new(512, 4);
		ntfs.create_directory("\\Drop").unwrap();
		ntfs.create_file("\\Drop\\installer.exe", b"MZ-KERNEL-PAYLOAD")
			.unwrap();
		ntfs.write_stream(
			"\\drop\\installer.exe:Zone.Identifier",
			b"[ZoneTransfer]\r\nZoneId=3\r\n",
		)
		.unwrap();
		ntfs.create_directory("\\Drop\\Current").unwrap();
		ntfs.set_reparse_point(
			"\\Drop\\Current",
			ReparsePointData::MountPoint {
				substitute_name: String::from("\\??\\C:\\Drop"),
				print_name: String::from("C:\\Drop"),
			},
		)
		.unwrap();

		let ads = ntfs
			.read_stream("\\Drop\\Installer.exe:zone.identifier")
			.unwrap();

		// 2. Stream the ADS payload across an NPFS message-mode pipe.
		let mut npfs = NpfsDriver::new();
		let pipe_cfg = PipeConfig {
			pipe_type: PipeType::Message,
			read_mode: PipeReadMode::Message,
			access: PipeAccess::Duplex,
			max_instances: 4,
			in_buffer_size: 4096,
			out_buffer_size: 4096,
		};
		let srv = npfs
			.create_named_pipe(r"\\.\pipe\AvScanner", pipe_cfg)
			.unwrap();
		let cli = npfs.open_pipe("avscanner").unwrap();
		npfs.set_read_mode(cli, PipeReadMode::Message).unwrap();

		npfs.write(cli, &ads).unwrap();
		let received = npfs.read(srv, 128).unwrap();
		assert_eq!(received.data, ads);
		assert!(!received.more_data);

		// 3. Broadcast scan completion over an MSFS mailslot.
		let mut msfs = MsfsDriver::new();
		let slot = msfs
			.create_mailslot(r"\\.\mailslot\security\events", 256, 1000)
			.unwrap();
		msfs.write_mailslot(r"\\*\mailslot\events", b"SCAN_OK:ZoneId=3")
			.unwrap();
		let info = msfs.get_mailslot_info(slot).unwrap();
		assert_eq!(info.message_count, 1);
		assert_eq!(msfs.read_mailslot(slot, 64).unwrap(), b"SCAN_OK:ZoneId=3");
	}

	#[test]
	fn integration_fastfat_lfn_and_ntfs_common_dir_entry_parity() {
		// Build a FAT directory entry with VFAT LFN and verify FileAttributes + DirEntry parity.
		let long_name = "System Configuration.ini";
		let short = generate_short_name(long_name, &[]).unwrap();
		let lfn = encode_lfn_entries(long_name, &short).unwrap();
		let mut raw_dir = Vec::new();
		for entry in &lfn {
			raw_dir.extend_from_slice(entry);
		}
		raw_dir.extend_from_slice(&encode_short_entry(
			&short,
			FAT_ATTR_ARCHIVE | FAT_ATTR_READ_ONLY,
			3,
			512,
		));

		let mut fat = FastFatDriver::new(FatType::Fat32, 512, 1, vec![0u8; 64]);
		fat.write_fat_entry(3, FatType::Fat32.eoc_marker()).unwrap();

		let fat_entries = fat.decode_directory(&raw_dir).unwrap();
		assert_eq!(fat_entries.len(), 1);
		assert_eq!(fat_entries[0].name, long_name);
		assert!(fat_entries[0].attributes.is_readonly());
		assert_eq!(
			fat.follow_cluster_chain(fat_entries[0].file_id as u32, 8)
				.unwrap(),
			vec![3]
		);

		// Verify FsError NTSTATUS mappings are non-zero and distinct for key cases.
		assert_eq!(FsError::NotFound.to_ntstatus(), 0xC000_0034);
		assert_eq!(FsError::PipeBusy.to_ntstatus(), 0xC000_00AE);
		assert_eq!(FsError::CorruptData.to_ntstatus(), 0xC000_0102);
	}
}
