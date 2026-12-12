//! NT Kernel Storage Port, AHCI Miniport, Disk Class, and ClassPnP Drivers
//! (`storport.sys`, `storahci.sys`, `disk.sys`, `classpnp.sys`).
//!
//! Implements:
//! - SCSI Request Block (`Srb`) and Command Descriptor Block (`Cdb`) encoding/decoding
//!   (`INQUIRY`, `READ_CAPACITY_16`, `READ_10`/`READ_16`, `WRITE_10`/`WRITE_16`,
//!   `SYNCHRONIZE_CACHE`, `TEST_UNIT_READY`, `MODE_SENSE`).
//! - `StorPortMiniport` with a 32-slot AHCI NCQ command queue, FIS tag tracking, and
//!   bounce-free scatter-gather execution directly against a backing block store.
//! - `DiskClassDriver` with MBR and GPT partition table parsing (with CRC32 validation)
//!   and `IOCTL_DISK_GET_DRIVE_GEOMETRY_EX`, `IOCTL_DISK_GET_PARTITION_INFO_EX`, and
//!   `IOCTL_STORAGE_QUERY_PROPERTY`.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use super::StorageUsbError;

/// Default logical sector size in bytes.
pub const DEFAULT_SECTOR_SIZE: u32 = 512;

/// Maximum AHCI Native Command Queueing (NCQ) slots per port.
pub const AHCI_MAX_NCQ_SLOTS: usize = 32;

// SCSI CDB opcodes.
pub const SCSI_OP_TEST_UNIT_READY: u8 = 0x00;
pub const SCSI_OP_INQUIRY: u8 = 0x12;
pub const SCSI_OP_MODE_SENSE_6: u8 = 0x1A;
pub const SCSI_OP_READ_10: u8 = 0x28;
pub const SCSI_OP_WRITE_10: u8 = 0x2A;
pub const SCSI_OP_SYNCHRONIZE_CACHE_10: u8 = 0x35;
pub const SCSI_OP_MODE_SENSE_10: u8 = 0x5A;
pub const SCSI_OP_READ_16: u8 = 0x88;
pub const SCSI_OP_WRITE_16: u8 = 0x8A;
pub const SCSI_OP_SERVICE_ACTION_IN_16: u8 = 0x9E;
pub const SCSI_SA_READ_CAPACITY_16: u8 = 0x10;

// SRB flags matching Windows `srb.h`.
pub const SRB_FLAGS_NO_DATA_TRANSFER: u32 = 0x0000_0000;
pub const SRB_FLAGS_DATA_IN: u32 = 0x0000_0040;
pub const SRB_FLAGS_DATA_OUT: u32 = 0x0000_0080;
pub const SRB_FLAGS_QUEUE_ACTION_ENABLE: u32 = 0x0000_0002;

// Disk & Storage IOCTL codes matching Windows `winioctl.h` / `ntddstor.h`.
pub const IOCTL_DISK_GET_DRIVE_GEOMETRY_EX: u32 = 0x0007_00A0;
pub const IOCTL_DISK_GET_PARTITION_INFO_EX: u32 = 0x0007_0048;
pub const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;

// Storage bus types (`STORAGE_BUS_TYPE`).
pub const BUS_TYPE_UNKNOWN: u8 = 0x00;
pub const BUS_TYPE_SCSI: u8 = 0x01;
pub const BUS_TYPE_ATA: u8 = 0x03;
pub const BUS_TYPE_USB: u8 = 0x07;
pub const BUS_TYPE_SATA: u8 = 0x0B;
pub const BUS_TYPE_NVME: u8 = 0x11;

// Media types (`MEDIA_TYPE`).
pub const MEDIA_TYPE_FIXED: u32 = 12;

// MBR / GPT constants.
pub const MBR_SIGNATURE: [u8; 2] = [0x55, 0xAA];
pub const MBR_PARTITION_TABLE_OFFSET: usize = 446;
pub const MBR_TYPE_GPT_PROTECTIVE: u8 = 0xEE;
pub const GPT_SIGNATURE: [u8; 8] = *b"EFI PART";
pub const GPT_HEADER_MIN_SIZE: usize = 92;

/// SATA Frame Information Structure (FIS) types used by `storahci.sys`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FisType {
	None = 0x00,
	RegH2D = 0x27,
	RegD2H = 0x34,
	DmaActivate = 0x39,
	DmaSetup = 0x41,
	Data = 0x46,
	SetDeviceBits = 0xA1,
}

/// SRB function code (`SRB_FUNCTION_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SrbFunction {
	ExecuteScsi,
	ResetBus,
	ResetDevice,
	Flush,
	Shutdown,
}

/// SRB completion status (`SRB_STATUS_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SrbStatus {
	Pending,
	Success,
	Error,
	Busy,
	InvalidRequest,
	SelectionTimeout,
	DataOverrun,
	Aborted,
}

/// SCSI status byte (`SCSISTAT_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ScsiStatus {
	Good = 0x00,
	CheckCondition = 0x02,
	Busy = 0x08,
	TaskSetFull = 0x28,
}

/// SCSI Sense Key values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum SenseKey {
	NoSense = 0x00,
	NotReady = 0x02,
	MediumError = 0x03,
	HardwareError = 0x04,
	IllegalRequest = 0x05,
	UnitAttention = 0x06,
	DataProtect = 0x07,
}

/// Fixed-format 18-byte SCSI sense data.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SenseData {
	pub sense_key: SenseKey,
	pub asc: u8,
	pub ascq: u8,
}

impl SenseData {
	pub const fn new(sense_key: SenseKey, asc: u8, ascq: u8) -> Self {
		Self { sense_key, asc, ascq }
	}

	pub const fn to_bytes(self) -> [u8; 18] {
		let mut out = [0u8; 18];
		out[0] = 0x70; // Current errors, fixed format.
		out[2] = self.sense_key as u8;
		out[7] = 10; // Additional sense length.
		out[12] = self.asc;
		out[13] = self.ascq;
		out
	}
}

/// SCSI Command Descriptor Block (`Cdb`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cdb {
	TestUnitReady,
	Inquiry {
		evpd: bool,
		page_code: u8,
		alloc_len: u16,
	},
	ReadCapacity16 {
		alloc_len: u32,
	},
	Read10 {
		lba: u32,
		transfer_blocks: u16,
	},
	Read16 {
		lba: u64,
		transfer_blocks: u32,
	},
	Write10 {
		lba: u32,
		transfer_blocks: u16,
	},
	Write16 {
		lba: u64,
		transfer_blocks: u32,
	},
	SynchronizeCache {
		lba: u32,
		block_count: u16,
		immediate: bool,
	},
	ModeSense {
		page_code: u8,
		subpage_code: u8,
		alloc_len: u16,
		ten_byte: bool,
	},
}

impl Cdb {
	/// Encodes the CDB into a 16-byte wire buffer (unused trailing bytes are zeroed)
	/// and returns `(bytes, cdb_length)`.
	pub fn encode(&self) -> ([u8; 16], u8) {
		let mut buf = [0u8; 16];
		match *self {
			Self::TestUnitReady => {
				buf[0] = SCSI_OP_TEST_UNIT_READY;
				(buf, 6)
			}
			Self::Inquiry { evpd, page_code, alloc_len } => {
				buf[0] = SCSI_OP_INQUIRY;
				buf[1] = if evpd { 0x01 } else { 0x00 };
				buf[2] = page_code;
				let len_be = alloc_len.to_be_bytes();
				buf[3] = len_be[0];
				buf[4] = len_be[1];
				(buf, 6)
			}
			Self::ReadCapacity16 { alloc_len } => {
				buf[0] = SCSI_OP_SERVICE_ACTION_IN_16;
				buf[1] = SCSI_SA_READ_CAPACITY_16;
				buf[10..14].copy_from_slice(&alloc_len.to_be_bytes());
				(buf, 16)
			}
			Self::Read10 { lba, transfer_blocks } => {
				buf[0] = SCSI_OP_READ_10;
				buf[2..6].copy_from_slice(&lba.to_be_bytes());
				buf[7..9].copy_from_slice(&transfer_blocks.to_be_bytes());
				(buf, 10)
			}
			Self::Read16 { lba, transfer_blocks } => {
				buf[0] = SCSI_OP_READ_16;
				buf[2..10].copy_from_slice(&lba.to_be_bytes());
				buf[10..14].copy_from_slice(&transfer_blocks.to_be_bytes());
				(buf, 16)
			}
			Self::Write10 { lba, transfer_blocks } => {
				buf[0] = SCSI_OP_WRITE_10;
				buf[2..6].copy_from_slice(&lba.to_be_bytes());
				buf[7..9].copy_from_slice(&transfer_blocks.to_be_bytes());
				(buf, 10)
			}
			Self::Write16 { lba, transfer_blocks } => {
				buf[0] = SCSI_OP_WRITE_16;
				buf[2..10].copy_from_slice(&lba.to_be_bytes());
				buf[10..14].copy_from_slice(&transfer_blocks.to_be_bytes());
				(buf, 16)
			}
			Self::SynchronizeCache { lba, block_count, immediate } => {
				buf[0] = SCSI_OP_SYNCHRONIZE_CACHE_10;
				buf[1] = if immediate { 0x02 } else { 0x00 };
				buf[2..6].copy_from_slice(&lba.to_be_bytes());
				buf[7..9].copy_from_slice(&block_count.to_be_bytes());
				(buf, 10)
			}
			Self::ModeSense { page_code, subpage_code, alloc_len, ten_byte } => {
				if ten_byte {
					buf[0] = SCSI_OP_MODE_SENSE_10;
					buf[2] = page_code & 0x3F;
					buf[3] = subpage_code;
					buf[7..9].copy_from_slice(&alloc_len.to_be_bytes());
					(buf, 10)
				} else {
					buf[0] = SCSI_OP_MODE_SENSE_6;
					buf[2] = page_code & 0x3F;
					buf[3] = subpage_code;
					buf[4] = (alloc_len.min(0xFF)) as u8;
					(buf, 6)
				}
			}
		}
	}

	/// Decodes a raw CDB byte slice into a structured `Cdb`.
	pub fn decode(bytes: &[u8]) -> Result<Self, StorageUsbError> {
		if bytes.is_empty() {
			return Err(StorageUsbError::InvalidParameter);
		}
		match bytes[0] {
			SCSI_OP_TEST_UNIT_READY => {
				if bytes.len() < 6 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				Ok(Self::TestUnitReady)
			}
			SCSI_OP_INQUIRY => {
				if bytes.len() < 6 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				Ok(Self::Inquiry {
					evpd: (bytes[1] & 0x01) != 0,
					page_code: bytes[2],
					alloc_len: u16::from_be_bytes([bytes[3], bytes[4]]),
				})
			}
			SCSI_OP_SERVICE_ACTION_IN_16 => {
				if bytes.len() < 16 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				let sa = bytes[1] & 0x1F;
				if sa != SCSI_SA_READ_CAPACITY_16 {
					return Err(StorageUsbError::Unsupported);
				}
				let alloc_len = u32::from_be_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]);
				Ok(Self::ReadCapacity16 { alloc_len })
			}
			SCSI_OP_READ_10 => {
				if bytes.len() < 10 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				let lba = u32::from_be_bytes([bytes[2], bytes[3], bytes[4], bytes[5]]);
				let transfer_blocks = u16::from_be_bytes([bytes[7], bytes[8]]);
				Ok(Self::Read10 { lba, transfer_blocks })
			}
			SCSI_OP_READ_16 => {
				if bytes.len() < 16 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				let lba = u64::from_be_bytes([
					bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8], bytes[9],
				]);
				let transfer_blocks =
					u32::from_be_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]);
				Ok(Self::Read16 { lba, transfer_blocks })
			}
			SCSI_OP_WRITE_10 => {
				if bytes.len() < 10 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				let lba = u32::from_be_bytes([bytes[2], bytes[3], bytes[4], bytes[5]]);
				let transfer_blocks = u16::from_be_bytes([bytes[7], bytes[8]]);
				Ok(Self::Write10 { lba, transfer_blocks })
			}
			SCSI_OP_WRITE_16 => {
				if bytes.len() < 16 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				let lba = u64::from_be_bytes([
					bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8], bytes[9],
				]);
				let transfer_blocks =
					u32::from_be_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]);
				Ok(Self::Write16 { lba, transfer_blocks })
			}
			SCSI_OP_SYNCHRONIZE_CACHE_10 => {
				if bytes.len() < 10 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				let lba = u32::from_be_bytes([bytes[2], bytes[3], bytes[4], bytes[5]]);
				let block_count = u16::from_be_bytes([bytes[7], bytes[8]]);
				let immediate = (bytes[1] & 0x02) != 0;
				Ok(Self::SynchronizeCache { lba, block_count, immediate })
			}
			SCSI_OP_MODE_SENSE_6 => {
				if bytes.len() < 6 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				Ok(Self::ModeSense {
					page_code: bytes[2] & 0x3F,
					subpage_code: bytes[3],
					alloc_len: bytes[4] as u16,
					ten_byte: false,
				})
			}
			SCSI_OP_MODE_SENSE_10 => {
				if bytes.len() < 10 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				Ok(Self::ModeSense {
					page_code: bytes[2] & 0x3F,
					subpage_code: bytes[3],
					alloc_len: u16::from_be_bytes([bytes[7], bytes[8]]),
					ten_byte: true,
				})
			}
			_ => Err(StorageUsbError::Unsupported),
		}
	}
}

/// SCSI Request Block (`SCSI_REQUEST_BLOCK`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Srb {
	pub path_id: u8,
	pub target_id: u8,
	pub lun: u8,
	pub function: SrbFunction,
	pub srb_flags: u32,
	pub srb_status: SrbStatus,
	pub scsi_status: ScsiStatus,
	pub queue_tag: Option<u8>,
	pub cdb: Cdb,
	pub data_transfer_length: usize,
	pub sense_data: Option<SenseData>,
}

impl Srb {
	/// Constructs a new `ExecuteScsi` SRB targeting `(path=0, target=0, lun=0)`.
	pub fn new_scsi(cdb: Cdb, srb_flags: u32, data_transfer_length: usize) -> Self {
		Self {
			path_id: 0,
			target_id: 0,
			lun: 0,
			function: SrbFunction::ExecuteScsi,
			srb_flags,
			srb_status: SrbStatus::Pending,
			scsi_status: ScsiStatus::Good,
			queue_tag: None,
			cdb,
			data_transfer_length,
			sense_data: None,
		}
	}
}

/// One AHCI NCQ command slot (32 slots per port).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AhciCommandSlot {
	pub tag: u8,
	pub in_use: bool,
	pub fis_type: FisType,
	pub lba: u64,
	pub sector_count: u32,
	pub is_write: bool,
	pub srb_id: u64,
}

impl AhciCommandSlot {
	const fn empty(tag: u8) -> Self {
		Self {
			tag,
			in_use: false,
			fis_type: FisType::None,
			lba: 0,
			sector_count: 0,
			is_write: false,
			srb_id: 0,
		}
	}
}

/// Subset of AHCI HBA Port Registers tracked by `storahci.sys`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AhciPortRegisters {
	/// PxSACT: Serial ATA Active bitmask (bit N = NCQ tag N active).
	pub sact: u32,
	/// PxCI: Command Issue bitmask (bit N = command slot N issued).
	pub ci: u32,
	/// PxIS: Interrupt Status register.
	pub is: u32,
	/// PxCMD: Command and Status register.
	pub cmd: u32,
}

/// Identifying metadata for an emulated SATA/AHCI disk behind `StorPortMiniport`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiskIdentity {
	pub vendor_id: [u8; 8],
	pub product_id: [u8; 16],
	pub product_rev: [u8; 4],
	pub serial_number: String,
	pub sector_size: u32,
	pub total_sectors: u64,
	pub write_protected: bool,
	pub write_cache_enabled: bool,
}

impl DiskIdentity {
	pub fn new(sector_size: u32, total_sectors: u64) -> Self {
		Self {
			vendor_id: *b"VIBEOS  ",
			product_id: *b"AHCI VIRTUAL DSK",
			product_rev: *b"0001",
			serial_number: String::from("VIBE-AHCI-000001"),
			sector_size,
			total_sectors,
			write_protected: false,
			write_cache_enabled: true,
		}
	}
}

/// `storport.sys` + `storahci.sys` miniport driver with a 32-slot AHCI NCQ queue and
/// bounce-free scatter-gather I/O against a backing block store.
pub struct StorPortMiniport {
	identity: DiskIdentity,
	slots: [AhciCommandSlot; AHCI_MAX_NCQ_SLOTS],
	port_regs: AhciPortRegisters,
	backing: Vec<u8>,
	next_srb_id: u64,
	flushes_completed: u64,
	completed_commands: u64,
	unit_ready: bool,
}

impl StorPortMiniport {
	/// Creates a zero-initialized AHCI miniport disk of `total_sectors * sector_size` bytes.
	pub fn new(sector_size: u32, total_sectors: u64) -> Result<Self, StorageUsbError> {
		if sector_size < 512 || !sector_size.is_power_of_two() || total_sectors == 0 {
			return Err(StorageUsbError::InvalidParameter);
		}
		let total_bytes = (sector_size as u64)
			.checked_mul(total_sectors)
			.and_then(|v| usize::try_from(v).ok())
			.ok_or(StorageUsbError::InvalidParameter)?;
		Self::from_backing(sector_size, vec![0u8; total_bytes])
	}

	/// Creates an AHCI miniport backed directly by `backing` (length must be a non-zero
	/// multiple of `sector_size`).
	pub fn from_backing(sector_size: u32, backing: Vec<u8>) -> Result<Self, StorageUsbError> {
		if sector_size < 512
			|| !sector_size.is_power_of_two()
			|| backing.is_empty()
			|| (backing.len() % sector_size as usize) != 0
		{
			return Err(StorageUsbError::InvalidParameter);
		}
		let total_sectors = (backing.len() / sector_size as usize) as u64;
		let mut slots = [AhciCommandSlot::empty(0); AHCI_MAX_NCQ_SLOTS];
		let mut i = 0;
		while i < AHCI_MAX_NCQ_SLOTS {
			slots[i].tag = i as u8;
			i += 1;
		}
		Ok(Self {
			identity: DiskIdentity::new(sector_size, total_sectors),
			slots,
			port_regs: AhciPortRegisters { sact: 0, ci: 0, is: 0, cmd: 0x0000_0017 },
			backing,
			next_srb_id: 1,
			flushes_completed: 0,
			completed_commands: 0,
			unit_ready: true,
		})
	}

	pub fn identity(&self) -> &DiskIdentity {
		&self.identity
	}

	pub fn identity_mut(&mut self) -> &mut DiskIdentity {
		&mut self.identity
	}

	pub fn port_registers(&self) -> AhciPortRegisters {
		self.port_regs
	}

	pub fn slot(&self, tag: u8) -> Option<&AhciCommandSlot> {
		self.slots.get(tag as usize)
	}

	pub fn active_ncq_mask(&self) -> u32 {
		self.port_regs.sact
	}

	pub fn active_ncq_count(&self) -> u32 {
		self.port_regs.sact.count_ones()
	}

	pub fn flushes_completed(&self) -> u64 {
		self.flushes_completed
	}

	pub fn completed_commands(&self) -> u64 {
		self.completed_commands
	}

	pub fn set_unit_ready(&mut self, ready: bool) {
		self.unit_ready = ready;
	}

	pub fn backing(&self) -> &[u8] {
		&self.backing
	}

	pub fn backing_mut(&mut self) -> &mut [u8] {
		&mut self.backing
	}

	/// Allocates the lowest available AHCI NCQ slot (0..32), builds a Register H2D FIS
	/// tracking record, and sets the corresponding `PxSACT` and `PxCI` bits.
	pub fn allocate_ncq_slot(
		&mut self,
		lba: u64,
		sector_count: u32,
		is_write: bool,
	) -> Result<u8, StorageUsbError> {
		let free_mask = !self.port_regs.sact;
		if free_mask == 0 {
			return Err(StorageUsbError::QueueFull);
		}
		let tag = free_mask.trailing_zeros() as u8;
		let bit = 1u32 << tag;
		let srb_id = self.next_srb_id;
		self.next_srb_id = self.next_srb_id.wrapping_add(1);

		self.port_regs.sact |= bit;
		self.port_regs.ci |= bit;
		self.slots[tag as usize] = AhciCommandSlot {
			tag,
			in_use: true,
			fis_type: FisType::RegH2D,
			lba,
			sector_count,
			is_write,
			srb_id,
		};
		Ok(tag)
	}

	/// Completes an active AHCI NCQ slot via Set Device Bits (SDB) FIS, clearing `PxSACT`
	/// and `PxCI` for that tag.
	pub fn complete_ncq_slot(&mut self, tag: u8) -> Result<(), StorageUsbError> {
		let idx = tag as usize;
		if idx >= AHCI_MAX_NCQ_SLOTS || !self.slots[idx].in_use {
			return Err(StorageUsbError::InvalidParameter);
		}
		let bit = 1u32 << tag;
		self.port_regs.sact &= !bit;
		self.port_regs.ci &= !bit;
		self.port_regs.is |= 0x0000_0008; // SDBS (Set Device Bits FIS Interrupt).
		self.slots[idx].in_use = false;
		self.slots[idx].fis_type = FisType::SetDeviceBits;
		self.completed_commands += 1;
		Ok(())
	}

	/// Validates `(lba, transfer_blocks)` and returns the byte range in `self.backing`.
	fn byte_range(&self, lba: u64, transfer_blocks: u32) -> Result<(usize, usize), StorageUsbError> {
		let end_lba = lba
			.checked_add(transfer_blocks as u64)
			.ok_or(StorageUsbError::InvalidLba)?;
		if end_lba > self.identity.total_sectors {
			return Err(StorageUsbError::InvalidLba);
		}
		let sector_size = self.identity.sector_size as usize;
		let start = usize::try_from(lba)
			.ok()
			.and_then(|s| s.checked_mul(sector_size))
			.ok_or(StorageUsbError::InvalidLba)?;
		let byte_len = (transfer_blocks as usize)
			.checked_mul(sector_size)
			.ok_or(StorageUsbError::InvalidLba)?;
		let end = start.checked_add(byte_len).ok_or(StorageUsbError::InvalidLba)?;
		if end > self.backing.len() {
			return Err(StorageUsbError::InvalidLba);
		}
		Ok((start, end))
	}

	/// Executes a bounce-free scatter-gather read (`READ_10` or `READ_16`) directly from
	/// the backing store into the caller's scatter-gather destination slices.
	pub fn execute_srb_sg_read(
		&mut self,
		srb: &mut Srb,
		sg_buffers: &mut [&mut [u8]],
	) -> Result<usize, StorageUsbError> {
		if !self.unit_ready {
			self.fail_srb(srb, SenseData::new(SenseKey::NotReady, 0x04, 0x00));
			return Err(StorageUsbError::DeviceNotReady);
		}
		let (lba, blocks) = match srb.cdb {
			Cdb::Read10 { lba, transfer_blocks } => (lba as u64, transfer_blocks as u32),
			Cdb::Read16 { lba, transfer_blocks } => (lba, transfer_blocks),
			_ => {
				srb.srb_status = SrbStatus::InvalidRequest;
				return Err(StorageUsbError::InvalidParameter);
			}
		};
		let (start, end) = match self.byte_range(lba, blocks) {
			Ok(r) => r,
			Err(e) => {
				self.fail_srb(srb, SenseData::new(SenseKey::IllegalRequest, 0x21, 0x00));
				return Err(e);
			}
		};
		let total_bytes = end - start;
		let sg_capacity: usize = sg_buffers.iter().map(|s| s.len()).sum();
		if sg_capacity < total_bytes {
			srb.srb_status = SrbStatus::DataOverrun;
			return Err(StorageUsbError::BufferTooSmall);
		}

		let tag = self.allocate_ncq_slot(lba, blocks, false)?;
		srb.queue_tag = Some(tag);

		let mut copied = 0usize;
		for seg in sg_buffers.iter_mut() {
			if copied >= total_bytes {
				break;
			}
			let take = (total_bytes - copied).min(seg.len());
			seg[..take].copy_from_slice(&self.backing[start + copied..start + copied + take]);
			copied += take;
		}

		self.complete_ncq_slot(tag)?;
		srb.data_transfer_length = copied;
		srb.srb_status = SrbStatus::Success;
		srb.scsi_status = ScsiStatus::Good;
		srb.sense_data = None;
		Ok(copied)
	}

	/// Executes a bounce-free scatter-gather write (`WRITE_10` or `WRITE_16`) directly from
	/// the caller's scatter-gather source slices into the backing store.
	pub fn execute_srb_sg_write(
		&mut self,
		srb: &mut Srb,
		sg_buffers: &[&[u8]],
	) -> Result<usize, StorageUsbError> {
		if !self.unit_ready {
			self.fail_srb(srb, SenseData::new(SenseKey::NotReady, 0x04, 0x00));
			return Err(StorageUsbError::DeviceNotReady);
		}
		if self.identity.write_protected {
			self.fail_srb(srb, SenseData::new(SenseKey::DataProtect, 0x27, 0x00));
			return Err(StorageUsbError::ReadOnly);
		}
		let (lba, blocks) = match srb.cdb {
			Cdb::Write10 { lba, transfer_blocks } => (lba as u64, transfer_blocks as u32),
			Cdb::Write16 { lba, transfer_blocks } => (lba, transfer_blocks),
			_ => {
				srb.srb_status = SrbStatus::InvalidRequest;
				return Err(StorageUsbError::InvalidParameter);
			}
		};
		let (start, end) = match self.byte_range(lba, blocks) {
			Ok(r) => r,
			Err(e) => {
				self.fail_srb(srb, SenseData::new(SenseKey::IllegalRequest, 0x21, 0x00));
				return Err(e);
			}
		};
		let total_bytes = end - start;
		let sg_available: usize = sg_buffers.iter().map(|s| s.len()).sum();
		if sg_available < total_bytes {
			srb.srb_status = SrbStatus::DataOverrun;
			return Err(StorageUsbError::BufferTooSmall);
		}

		let tag = self.allocate_ncq_slot(lba, blocks, true)?;
		srb.queue_tag = Some(tag);

		let mut copied = 0usize;
		for seg in sg_buffers.iter() {
			if copied >= total_bytes {
				break;
			}
			let take = (total_bytes - copied).min(seg.len());
			self.backing[start + copied..start + copied + take].copy_from_slice(&seg[..take]);
			copied += take;
		}

		self.complete_ncq_slot(tag)?;
		srb.data_transfer_length = copied;
		srb.srb_status = SrbStatus::Success;
		srb.scsi_status = ScsiStatus::Good;
		srb.sense_data = None;
		Ok(copied)
	}

	/// Executes any supported SCSI SRB against a single contiguous buffer.
	pub fn execute_srb(
		&mut self,
		srb: &mut Srb,
		data_buf: &mut [u8],
	) -> Result<usize, StorageUsbError> {
		if srb.function != SrbFunction::ExecuteScsi {
			match srb.function {
				SrbFunction::Flush | SrbFunction::Shutdown => {
					self.flushes_completed += 1;
					srb.srb_status = SrbStatus::Success;
					srb.scsi_status = ScsiStatus::Good;
					return Ok(0);
				}
				SrbFunction::ResetBus | SrbFunction::ResetDevice => {
					self.port_regs.sact = 0;
					self.port_regs.ci = 0;
					for slot in &mut self.slots {
						slot.in_use = false;
						slot.fis_type = FisType::None;
					}
					srb.srb_status = SrbStatus::Success;
					srb.scsi_status = ScsiStatus::Good;
					return Ok(0);
				}
				SrbFunction::ExecuteScsi => {}
			}
		}

		match srb.cdb {
			Cdb::TestUnitReady => {
				if !self.unit_ready {
					self.fail_srb(srb, SenseData::new(SenseKey::NotReady, 0x04, 0x00));
					return Err(StorageUsbError::DeviceNotReady);
				}
				srb.srb_status = SrbStatus::Success;
				srb.scsi_status = ScsiStatus::Good;
				srb.data_transfer_length = 0;
				self.completed_commands += 1;
				Ok(0)
			}
			Cdb::Inquiry { evpd, page_code, alloc_len } => {
				let response = self.build_inquiry(evpd, page_code)?;
				let copy_len = response.len().min(alloc_len as usize).min(data_buf.len());
				data_buf[..copy_len].copy_from_slice(&response[..copy_len]);
				srb.data_transfer_length = copy_len;
				srb.srb_status = SrbStatus::Success;
				srb.scsi_status = ScsiStatus::Good;
				self.completed_commands += 1;
				Ok(copy_len)
			}
			Cdb::ReadCapacity16 { alloc_len } => {
				if !self.unit_ready {
					self.fail_srb(srb, SenseData::new(SenseKey::NotReady, 0x04, 0x00));
					return Err(StorageUsbError::DeviceNotReady);
				}
				let mut resp = [0u8; 32];
				let last_lba = self.identity.total_sectors.saturating_sub(1);
				resp[0..8].copy_from_slice(&last_lba.to_be_bytes());
				resp[8..12].copy_from_slice(&self.identity.sector_size.to_be_bytes());
				let copy_len = resp.len().min(alloc_len as usize).min(data_buf.len());
				data_buf[..copy_len].copy_from_slice(&resp[..copy_len]);
				srb.data_transfer_length = copy_len;
				srb.srb_status = SrbStatus::Success;
				srb.scsi_status = ScsiStatus::Good;
				self.completed_commands += 1;
				Ok(copy_len)
			}
			Cdb::Read10 { .. } | Cdb::Read16 { .. } => {
				let mut sg = [data_buf];
				self.execute_srb_sg_read(srb, &mut sg)
			}
			Cdb::Write10 { .. } | Cdb::Write16 { .. } => {
				let sg: [&[u8]; 1] = [&*data_buf];
				self.execute_srb_sg_write(srb, &sg)
			}
			Cdb::SynchronizeCache { .. } => {
				if !self.unit_ready {
					self.fail_srb(srb, SenseData::new(SenseKey::NotReady, 0x04, 0x00));
					return Err(StorageUsbError::DeviceNotReady);
				}
				self.flushes_completed += 1;
				self.completed_commands += 1;
				srb.srb_status = SrbStatus::Success;
				srb.scsi_status = ScsiStatus::Good;
				srb.data_transfer_length = 0;
				Ok(0)
			}
			Cdb::ModeSense { page_code, alloc_len, ten_byte, .. } => {
				let resp = self.build_mode_sense(page_code, ten_byte);
				let copy_len = resp.len().min(alloc_len as usize).min(data_buf.len());
				data_buf[..copy_len].copy_from_slice(&resp[..copy_len]);
				srb.data_transfer_length = copy_len;
				srb.srb_status = SrbStatus::Success;
				srb.scsi_status = ScsiStatus::Good;
				self.completed_commands += 1;
				Ok(copy_len)
			}
		}
	}

	fn fail_srb(&self, srb: &mut Srb, sense: SenseData) {
		srb.srb_status = SrbStatus::Error;
		srb.scsi_status = ScsiStatus::CheckCondition;
		srb.sense_data = Some(sense);
		srb.data_transfer_length = 0;
	}

	fn build_inquiry(&self, evpd: bool, page_code: u8) -> Result<Vec<u8>, StorageUsbError> {
		if !evpd {
			if page_code != 0 {
				return Err(StorageUsbError::InvalidParameter);
			}
			let mut out = vec![0u8; 36];
			out[0] = 0x00; // Direct-access block device (SBC).
			out[1] = 0x00; // Non-removable.
			out[2] = 0x05; // SPC-3.
			out[3] = 0x02; // Response data format 2.
			out[4] = 31; // Additional length.
			out[7] = 0x02; // CmdQue supported (NCQ).
			out[8..16].copy_from_slice(&self.identity.vendor_id);
			out[16..32].copy_from_slice(&self.identity.product_id);
			out[32..36].copy_from_slice(&self.identity.product_rev);
			return Ok(out);
		}
		match page_code {
			0x00 => {
				// Supported VPD pages: 0x00, 0x80.
				Ok(vec![0x00, 0x00, 0x00, 0x02, 0x00, 0x80])
			}
			0x80 => {
				// Unit Serial Number VPD page.
				let serial = self.identity.serial_number.as_bytes();
				let mut out = Vec::with_capacity(4 + serial.len());
				out.push(0x00);
				out.push(0x80);
				out.push(0x00);
				out.push(serial.len().min(255) as u8);
				out.extend_from_slice(&serial[..serial.len().min(255)]);
				Ok(out)
			}
			_ => Err(StorageUsbError::Unsupported),
		}
	}

	fn build_mode_sense(&self, page_code: u8, ten_byte: bool) -> Vec<u8> {
		let wp_flag = if self.identity.write_protected { 0x80 } else { 0x00 };
		let mut page_data = Vec::new();
		// Caching Mode Page (0x08) or All Pages (0x3F).
		if page_code == 0x08 || page_code == 0x3F {
			let wce_flag = if self.identity.write_cache_enabled { 0x04 } else { 0x00 };
			let mut caching = [0u8; 20];
			caching[0] = 0x08;
			caching[1] = 18;
			caching[2] = wce_flag;
			page_data.extend_from_slice(&caching);
		}
		if ten_byte {
			let mode_data_len = (6 + page_data.len()) as u16;
			let mut out = Vec::with_capacity(8 + page_data.len());
			out.extend_from_slice(&mode_data_len.to_be_bytes());
			out.push(0x00); // Medium type.
			out.push(wp_flag); // Device-specific parameter.
			out.extend_from_slice(&[0u8; 4]);
			out.extend_from_slice(&page_data);
			out
		} else {
			let mode_data_len = (3 + page_data.len()).min(255) as u8;
			let mut out = Vec::with_capacity(4 + page_data.len());
			out.push(mode_data_len);
			out.push(0x00);
			out.push(wp_flag);
			out.push(0x00);
			out.extend_from_slice(&page_data);
			out
		}
	}
}

/// Partition table style (`PARTITION_STYLE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartitionStyle {
	Mbr,
	Gpt,
	Raw,
}

/// Parsed Master Boot Record (MBR) partition entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MbrPartitionEntry {
	pub partition_number: u32,
	pub boot_indicator: u8,
	pub partition_type: u8,
	pub starting_lba: u32,
	pub sector_count: u32,
}

/// Parsed GUID Partition Table (GPT) header (LBA 1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GptHeader {
	pub signature: [u8; 8],
	pub revision: u32,
	pub header_size: u32,
	pub header_crc32: u32,
	pub my_lba: u64,
	pub alternate_lba: u64,
	pub first_usable_lba: u64,
	pub last_usable_lba: u64,
	pub disk_guid: [u8; 16],
	pub partition_entry_lba: u64,
	pub num_partition_entries: u32,
	pub size_of_partition_entry: u32,
	pub partition_entry_array_crc32: u32,
}

/// Parsed GPT partition entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GptPartitionEntry {
	pub partition_number: u32,
	pub type_guid: [u8; 16],
	pub unique_guid: [u8; 16],
	pub starting_lba: u64,
	pub ending_lba: u64,
	pub attributes: u64,
	pub name: String,
}

/// IEEE 802.3 CRC32 used by GPT headers, GPT partition arrays, and CLFS sectors.
pub fn crc32_ieee(data: &[u8]) -> u32 {
	let mut crc = 0xFFFF_FFFFu32;
	for &byte in data {
		crc ^= byte as u32;
		for _ in 0..8 {
			if (crc & 1) != 0 {
				crc = (crc >> 1) ^ 0xEDB8_8320;
			} else {
				crc >>= 1;
			}
		}
	}
	!crc
}

/// Parses the 4 primary partition entries from an MBR sector (LBA 0).
pub fn parse_mbr(sector0: &[u8]) -> Result<Vec<MbrPartitionEntry>, StorageUsbError> {
	if sector0.len() < 512 {
		return Err(StorageUsbError::BufferTooSmall);
	}
	if sector0[510..512] != MBR_SIGNATURE {
		return Err(StorageUsbError::InvalidPartitionTable);
	}
	let mut entries = Vec::new();
	let mut part_num = 1u32;
	for slot in 0..4 {
		let off = MBR_PARTITION_TABLE_OFFSET + slot * 16;
		let boot_indicator = sector0[off];
		let partition_type = sector0[off + 4];
		let starting_lba = u32::from_le_bytes([
			sector0[off + 8],
			sector0[off + 9],
			sector0[off + 10],
			sector0[off + 11],
		]);
		let sector_count = u32::from_le_bytes([
			sector0[off + 12],
			sector0[off + 13],
			sector0[off + 14],
			sector0[off + 15],
		]);
		if partition_type != 0 && sector_count > 0 {
			entries.push(MbrPartitionEntry {
				partition_number: part_num,
				boot_indicator,
				partition_type,
				starting_lba,
				sector_count,
			});
			part_num += 1;
		}
	}
	Ok(entries)
}

/// Builds a 512-byte MBR sector containing up to 4 primary partition entries.
pub fn build_mbr_sector(entries: &[MbrPartitionEntry]) -> [u8; 512] {
	let mut sector = [0u8; 512];
	for (idx, entry) in entries.iter().take(4).enumerate() {
		let off = MBR_PARTITION_TABLE_OFFSET + idx * 16;
		sector[off] = entry.boot_indicator;
		sector[off + 4] = entry.partition_type;
		sector[off + 8..off + 12].copy_from_slice(&entry.starting_lba.to_le_bytes());
		sector[off + 12..off + 16].copy_from_slice(&entry.sector_count.to_le_bytes());
	}
	sector[510] = MBR_SIGNATURE[0];
	sector[511] = MBR_SIGNATURE[1];
	sector
}

/// Parses and CRC32-validates a GPT header from LBA 1 bytes.
pub fn parse_gpt_header(sector1: &[u8]) -> Result<GptHeader, StorageUsbError> {
	if sector1.len() < GPT_HEADER_MIN_SIZE {
		return Err(StorageUsbError::BufferTooSmall);
	}
	if sector1[0..8] != GPT_SIGNATURE {
		return Err(StorageUsbError::InvalidPartitionTable);
	}
	let revision = u32::from_le_bytes([sector1[8], sector1[9], sector1[10], sector1[11]]);
	let header_size = u32::from_le_bytes([sector1[12], sector1[13], sector1[14], sector1[15]]);
	let header_crc32 = u32::from_le_bytes([sector1[16], sector1[17], sector1[18], sector1[19]]);
	if (header_size as usize) < GPT_HEADER_MIN_SIZE || (header_size as usize) > sector1.len() {
		return Err(StorageUsbError::InvalidPartitionTable);
	}

	let mut crc_buf = sector1[..header_size as usize].to_vec();
	crc_buf[16..20].fill(0);
	if crc32_ieee(&crc_buf) != header_crc32 {
		return Err(StorageUsbError::InvalidPartitionTable);
	}

	let my_lba = u64::from_le_bytes(sector1[24..32].try_into().unwrap());
	let alternate_lba = u64::from_le_bytes(sector1[32..40].try_into().unwrap());
	let first_usable_lba = u64::from_le_bytes(sector1[40..48].try_into().unwrap());
	let last_usable_lba = u64::from_le_bytes(sector1[48..56].try_into().unwrap());
	let mut disk_guid = [0u8; 16];
	disk_guid.copy_from_slice(&sector1[56..72]);
	let partition_entry_lba = u64::from_le_bytes(sector1[72..80].try_into().unwrap());
	let num_partition_entries = u32::from_le_bytes(sector1[80..84].try_into().unwrap());
	let size_of_partition_entry = u32::from_le_bytes(sector1[84..88].try_into().unwrap());
	let partition_entry_array_crc32 = u32::from_le_bytes(sector1[88..92].try_into().unwrap());

	if size_of_partition_entry < 128 {
		return Err(StorageUsbError::InvalidPartitionTable);
	}

	Ok(GptHeader {
		signature: GPT_SIGNATURE,
		revision,
		header_size,
		header_crc32,
		my_lba,
		alternate_lba,
		first_usable_lba,
		last_usable_lba,
		disk_guid,
		partition_entry_lba,
		num_partition_entries,
		size_of_partition_entry,
		partition_entry_array_crc32,
	})
}

/// Parses non-empty GPT partition entries from the raw partition entry array after
/// verifying the array CRC32 against `header.partition_entry_array_crc32`.
pub fn parse_gpt_entries(
	header: &GptHeader,
	entry_bytes: &[u8],
) -> Result<Vec<GptPartitionEntry>, StorageUsbError> {
	let entry_size = header.size_of_partition_entry as usize;
	let total_array_bytes = (header.num_partition_entries as usize)
		.checked_mul(entry_size)
		.ok_or(StorageUsbError::InvalidPartitionTable)?;
	if entry_bytes.len() < total_array_bytes {
		return Err(StorageUsbError::BufferTooSmall);
	}
	if crc32_ieee(&entry_bytes[..total_array_bytes]) != header.partition_entry_array_crc32 {
		return Err(StorageUsbError::InvalidPartitionTable);
	}

	let mut out = Vec::new();
	let mut part_num = 1u32;
	for idx in 0..header.num_partition_entries as usize {
		let off = idx * entry_size;
		let slice = &entry_bytes[off..off + entry_size];
		if slice[0..16].iter().all(|&b| b == 0) {
			continue;
		}
		let mut type_guid = [0u8; 16];
		type_guid.copy_from_slice(&slice[0..16]);
		let mut unique_guid = [0u8; 16];
		unique_guid.copy_from_slice(&slice[16..32]);
		let starting_lba = u64::from_le_bytes(slice[32..40].try_into().unwrap());
		let ending_lba = u64::from_le_bytes(slice[40..48].try_into().unwrap());
		let attributes = u64::from_le_bytes(slice[48..56].try_into().unwrap());

		let mut name = String::new();
		for chunk in slice[56..128].chunks_exact(2) {
			let code = u16::from_le_bytes([chunk[0], chunk[1]]);
			if code == 0 {
				break;
			}
			if let Some(ch) = char::from_u32(code as u32) {
				name.push(ch);
			}
		}

		out.push(GptPartitionEntry {
			partition_number: part_num,
			type_guid,
			unique_guid,
			starting_lba,
			ending_lba,
			attributes,
			name,
		});
		part_num += 1;
	}
	Ok(out)
}

/// Formats a protective MBR (LBA 0), GPT header (LBA 1), and GPT entry array (LBA 2+)
/// onto `miniport` via SCSI `WRITE_10`.
pub fn write_gpt_layout(
	miniport: &mut StorPortMiniport,
	disk_guid: [u8; 16],
	partitions: &[GptPartitionEntry],
) -> Result<(), StorageUsbError> {
	let sector_size = miniport.identity().sector_size as usize;
	let total_sectors = miniport.identity().total_sectors;
	if total_sectors < 64 {
		return Err(StorageUsbError::InvalidParameter);
	}

	// Protective MBR at LBA 0.
	let protective_sectors = total_sectors.saturating_sub(1).min(u32::MAX as u64) as u32;
	let mbr = build_mbr_sector(&[MbrPartitionEntry {
		partition_number: 1,
		boot_indicator: 0x00,
		partition_type: MBR_TYPE_GPT_PROTECTIVE,
		starting_lba: 1,
		sector_count: protective_sectors,
	}]);
	let mut s0 = vec![0u8; sector_size];
	s0[..512].copy_from_slice(&mbr);
	let mut srb = Srb::new_scsi(Cdb::Write10 { lba: 0, transfer_blocks: 1 }, SRB_FLAGS_DATA_OUT, sector_size);
	miniport.execute_srb(&mut srb, &mut s0)?;

	// Partition entry array (128 entries * 128 bytes = 16384 bytes = 32 sectors at 512B).
	let num_entries: u32 = 128;
	let entry_size: u32 = 128;
	let array_bytes_len = (num_entries as usize) * (entry_size as usize);
	let array_sectors = array_bytes_len.div_ceil(sector_size);
	let mut array_buf = vec![0u8; array_sectors * sector_size];
	for (i, part) in partitions.iter().take(num_entries as usize).enumerate() {
		let off = i * (entry_size as usize);
		array_buf[off..off + 16].copy_from_slice(&part.type_guid);
		array_buf[off + 16..off + 32].copy_from_slice(&part.unique_guid);
		array_buf[off + 32..off + 40].copy_from_slice(&part.starting_lba.to_le_bytes());
		array_buf[off + 40..off + 48].copy_from_slice(&part.ending_lba.to_le_bytes());
		array_buf[off + 48..off + 56].copy_from_slice(&part.attributes.to_le_bytes());
		for (ci, ch) in part.name.chars().take(36).enumerate() {
			let u = ch as u16;
			array_buf[off + 56 + ci * 2..off + 58 + ci * 2].copy_from_slice(&u.to_le_bytes());
		}
	}
	let array_crc = crc32_ieee(&array_buf[..array_bytes_len]);

	// GPT header at LBA 1.
	let first_usable = 2 + array_sectors as u64;
	let last_usable = total_sectors.saturating_sub(2);
	let mut hdr = vec![0u8; sector_size];
	hdr[0..8].copy_from_slice(&GPT_SIGNATURE);
	hdr[8..12].copy_from_slice(&0x0001_0000u32.to_le_bytes());
	hdr[12..16].copy_from_slice(&(GPT_HEADER_MIN_SIZE as u32).to_le_bytes());
	hdr[24..32].copy_from_slice(&1u64.to_le_bytes());
	hdr[32..40].copy_from_slice(&(total_sectors - 1).to_le_bytes());
	hdr[40..48].copy_from_slice(&first_usable.to_le_bytes());
	hdr[48..56].copy_from_slice(&last_usable.to_le_bytes());
	hdr[56..72].copy_from_slice(&disk_guid);
	hdr[72..80].copy_from_slice(&2u64.to_le_bytes());
	hdr[80..84].copy_from_slice(&num_entries.to_le_bytes());
	hdr[84..88].copy_from_slice(&entry_size.to_le_bytes());
	hdr[88..92].copy_from_slice(&array_crc.to_le_bytes());
	let hdr_crc = crc32_ieee(&hdr[..GPT_HEADER_MIN_SIZE]);
	hdr[16..20].copy_from_slice(&hdr_crc.to_le_bytes());

	let mut srb_hdr = Srb::new_scsi(
		Cdb::Write10 { lba: 1, transfer_blocks: 1 },
		SRB_FLAGS_DATA_OUT,
		sector_size,
	);
	miniport.execute_srb(&mut srb_hdr, &mut hdr)?;

	let mut srb_arr = Srb::new_scsi(
		Cdb::Write10 { lba: 2, transfer_blocks: array_sectors as u16 },
		SRB_FLAGS_DATA_OUT,
		array_buf.len(),
	);
	miniport.execute_srb(&mut srb_arr, &mut array_buf)?;
	Ok(())
}

/// `DISK_GEOMETRY_EX` response for `IOCTL_DISK_GET_DRIVE_GEOMETRY_EX`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiskGeometryEx {
	pub cylinders: u64,
	pub media_type: u32,
	pub tracks_per_cylinder: u32,
	pub sectors_per_track: u32,
	pub bytes_per_sector: u32,
	pub disk_size: u64,
}

/// `PARTITION_INFORMATION_EX` response for `IOCTL_DISK_GET_PARTITION_INFO_EX`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartitionInformationEx {
	pub partition_style: PartitionStyle,
	pub starting_offset: u64,
	pub partition_length: u64,
	pub partition_number: u32,
	pub mbr_type: Option<u8>,
	pub mbr_bootable: bool,
	pub gpt_type_guid: Option<[u8; 16]>,
	pub gpt_id_guid: Option<[u8; 16]>,
	pub gpt_attributes: u64,
	pub gpt_name: String,
}

/// `STORAGE_PROPERTY_ID` selector for `IOCTL_STORAGE_QUERY_PROPERTY`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoragePropertyId {
	StorageDeviceProperty,
	StorageAdapterProperty,
}

/// `STORAGE_DEVICE_DESCRIPTOR` response for `IOCTL_STORAGE_QUERY_PROPERTY`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageDeviceDescriptor {
	pub bus_type: u8,
	pub vendor_id: String,
	pub product_id: String,
	pub product_revision: String,
	pub serial_number: String,
	pub removable_media: bool,
	pub command_queueing: bool,
}

/// `STORAGE_ADAPTER_DESCRIPTOR` response for `IOCTL_STORAGE_QUERY_PROPERTY`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StorageAdapterDescriptor {
	pub maximum_transfer_length: u32,
	pub maximum_physical_pages: u32,
	pub alignment_mask: u32,
	pub command_queueing: bool,
	pub bus_type: u8,
}

/// Unified response returned by `DiskClassDriver::device_io_control`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiskIoctlResponse {
	DriveGeometryEx(DiskGeometryEx),
	PartitionInfoEx(PartitionInformationEx),
	DeviceDescriptor(StorageDeviceDescriptor),
	AdapterDescriptor(StorageAdapterDescriptor),
}

/// `disk.sys` + `classpnp.sys` disk class driver sitting above `StorPortMiniport`.
pub struct DiskClassDriver {
	miniport: StorPortMiniport,
	partition_style: PartitionStyle,
	mbr_partitions: Vec<MbrPartitionEntry>,
	gpt_header: Option<GptHeader>,
	gpt_partitions: Vec<GptPartitionEntry>,
}

impl DiskClassDriver {
	/// Attaches `disk.sys` to a `StorPortMiniport` and scans the partition table.
	pub fn new(miniport: StorPortMiniport) -> Result<Self, StorageUsbError> {
		let mut drv = Self {
			miniport,
			partition_style: PartitionStyle::Raw,
			mbr_partitions: Vec::new(),
			gpt_header: None,
			gpt_partitions: Vec::new(),
		};
		drv.refresh_partitions()?;
		Ok(drv)
	}

	pub fn miniport(&self) -> &StorPortMiniport {
		&self.miniport
	}

	pub fn miniport_mut(&mut self) -> &mut StorPortMiniport {
		&mut self.miniport
	}

	pub fn partition_style(&self) -> PartitionStyle {
		self.partition_style
	}

	pub fn mbr_partitions(&self) -> &[MbrPartitionEntry] {
		&self.mbr_partitions
	}

	pub fn gpt_header(&self) -> Option<&GptHeader> {
		self.gpt_header.as_ref()
	}

	pub fn gpt_partitions(&self) -> &[GptPartitionEntry] {
		&self.gpt_partitions
	}

	/// Reads LBA 0 (and LBA 1 + entry array if protective MBR is present) through the
	/// underlying `StorPortMiniport` using SCSI CDBs to populate partition metadata.
	pub fn refresh_partitions(&mut self) -> Result<(), StorageUsbError> {
		self.partition_style = PartitionStyle::Raw;
		self.mbr_partitions.clear();
		self.gpt_header = None;
		self.gpt_partitions.clear();

		let sector_size = self.miniport.identity().sector_size as usize;
		let mut sector0 = vec![0u8; sector_size];
		let mut srb0 = Srb::new_scsi(
			Cdb::Read10 { lba: 0, transfer_blocks: 1 },
			SRB_FLAGS_DATA_IN,
			sector_size,
		);
		self.miniport.execute_srb(&mut srb0, &mut sector0)?;

		let mbr = match parse_mbr(&sector0) {
			Ok(list) => list,
			Err(StorageUsbError::InvalidPartitionTable) => return Ok(()),
			Err(e) => return Err(e),
		};

		let is_protective_gpt = mbr.iter().any(|p| p.partition_type == MBR_TYPE_GPT_PROTECTIVE);
		if is_protective_gpt && self.miniport.identity().total_sectors >= 4 {
			let mut sector1 = vec![0u8; sector_size];
			let mut srb1 = Srb::new_scsi(
				Cdb::Read10 { lba: 1, transfer_blocks: 1 },
				SRB_FLAGS_DATA_IN,
				sector_size,
			);
			self.miniport.execute_srb(&mut srb1, &mut sector1)?;
			if let Ok(hdr) = parse_gpt_header(&sector1) {
				let entry_bytes_len = (hdr.num_partition_entries as usize)
					.checked_mul(hdr.size_of_partition_entry as usize)
					.ok_or(StorageUsbError::InvalidPartitionTable)?;
				let entry_sectors = entry_bytes_len.div_ceil(sector_size) as u32;
				let mut entry_buf = vec![0u8; (entry_sectors as usize) * sector_size];
				let mut srb_ent = Srb::new_scsi(
					Cdb::Read16 {
						lba: hdr.partition_entry_lba,
						transfer_blocks: entry_sectors,
					},
					SRB_FLAGS_DATA_IN,
					entry_buf.len(),
				);
				self.miniport.execute_srb(&mut srb_ent, &mut entry_buf)?;
				let gpt_entries = parse_gpt_entries(&hdr, &entry_buf)?;
				self.partition_style = PartitionStyle::Gpt;
				self.gpt_header = Some(hdr);
				self.gpt_partitions = gpt_entries;
				return Ok(());
			}
		}

		self.partition_style = PartitionStyle::Mbr;
		self.mbr_partitions = mbr;
		Ok(())
	}

	/// Dispatches standard NT disk/storage IOCTLs:
	/// - `IOCTL_DISK_GET_DRIVE_GEOMETRY_EX`
	/// - `IOCTL_DISK_GET_PARTITION_INFO_EX`
	/// - `IOCTL_STORAGE_QUERY_PROPERTY`
	pub fn device_io_control(
		&mut self,
		ioctl_code: u32,
		partition_number: Option<u32>,
		property_id: Option<StoragePropertyId>,
	) -> Result<DiskIoctlResponse, StorageUsbError> {
		match ioctl_code {
			IOCTL_DISK_GET_DRIVE_GEOMETRY_EX => {
				let mut cap = [0u8; 32];
				let mut srb = Srb::new_scsi(
					Cdb::ReadCapacity16 { alloc_len: 32 },
					SRB_FLAGS_DATA_IN,
					32,
				);
				self.miniport.execute_srb(&mut srb, &mut cap)?;
				let last_lba = u64::from_be_bytes(cap[0..8].try_into().unwrap());
				let bytes_per_sector = u32::from_be_bytes(cap[8..12].try_into().unwrap());
				let total_sectors = last_lba.saturating_add(1);
				let tracks_per_cylinder = 255u32;
				let sectors_per_track = 63u32;
				let sectors_per_cyl = (tracks_per_cylinder as u64) * (sectors_per_track as u64);
				let cylinders = total_sectors.div_ceil(sectors_per_cyl).max(1);
				let disk_size = total_sectors.saturating_mul(bytes_per_sector as u64);
				Ok(DiskIoctlResponse::DriveGeometryEx(DiskGeometryEx {
					cylinders,
					media_type: MEDIA_TYPE_FIXED,
					tracks_per_cylinder,
					sectors_per_track,
					bytes_per_sector,
					disk_size,
				}))
			}
			IOCTL_DISK_GET_PARTITION_INFO_EX => {
				let part_num = partition_number.unwrap_or(1);
				let sector_size = self.miniport.identity().sector_size as u64;
				match self.partition_style {
					PartitionStyle::Mbr => {
						let entry = self
							.mbr_partitions
							.iter()
							.find(|p| p.partition_number == part_num)
							.ok_or(StorageUsbError::NotFound)?;
						Ok(DiskIoctlResponse::PartitionInfoEx(PartitionInformationEx {
							partition_style: PartitionStyle::Mbr,
							starting_offset: (entry.starting_lba as u64) * sector_size,
							partition_length: (entry.sector_count as u64) * sector_size,
							partition_number: entry.partition_number,
							mbr_type: Some(entry.partition_type),
							mbr_bootable: entry.boot_indicator == 0x80,
							gpt_type_guid: None,
							gpt_id_guid: None,
							gpt_attributes: 0,
							gpt_name: String::new(),
						}))
					}
					PartitionStyle::Gpt => {
						let entry = self
							.gpt_partitions
							.iter()
							.find(|p| p.partition_number == part_num)
							.ok_or(StorageUsbError::NotFound)?;
						let len_sectors = entry
							.ending_lba
							.saturating_sub(entry.starting_lba)
							.saturating_add(1);
						Ok(DiskIoctlResponse::PartitionInfoEx(PartitionInformationEx {
							partition_style: PartitionStyle::Gpt,
							starting_offset: entry.starting_lba * sector_size,
							partition_length: len_sectors * sector_size,
							partition_number: entry.partition_number,
							mbr_type: None,
							mbr_bootable: false,
							gpt_type_guid: Some(entry.type_guid),
							gpt_id_guid: Some(entry.unique_guid),
							gpt_attributes: entry.attributes,
							gpt_name: entry.name.clone(),
						}))
					}
					PartitionStyle::Raw => Err(StorageUsbError::NotFound),
				}
			}
			IOCTL_STORAGE_QUERY_PROPERTY => {
				let prop = property_id.unwrap_or(StoragePropertyId::StorageDeviceProperty);
				match prop {
					StoragePropertyId::StorageDeviceProperty => {
						let mut inq = [0u8; 36];
						let mut srb = Srb::new_scsi(
							Cdb::Inquiry { evpd: false, page_code: 0, alloc_len: 36 },
							SRB_FLAGS_DATA_IN,
							36,
						);
						self.miniport.execute_srb(&mut srb, &mut inq)?;
						let vendor_id = trim_ascii(&inq[8..16]);
						let product_id = trim_ascii(&inq[16..32]);
						let product_revision = trim_ascii(&inq[32..36]);
						let removable_media = (inq[1] & 0x80) != 0;
						let command_queueing = (inq[7] & 0x02) != 0;
						Ok(DiskIoctlResponse::DeviceDescriptor(StorageDeviceDescriptor {
							bus_type: BUS_TYPE_SATA,
							vendor_id,
							product_id,
							product_revision,
							serial_number: self.miniport.identity().serial_number.clone(),
							removable_media,
							command_queueing,
						}))
					}
					StoragePropertyId::StorageAdapterProperty => {
						Ok(DiskIoctlResponse::AdapterDescriptor(StorageAdapterDescriptor {
							maximum_transfer_length: 128 * 1024,
							maximum_physical_pages: 33,
							alignment_mask: 0x0000_0003,
							command_queueing: true,
							bus_type: BUS_TYPE_SATA,
						}))
					}
				}
			}
			_ => Err(StorageUsbError::Unsupported),
		}
	}
}

fn trim_ascii(bytes: &[u8]) -> String {
	let s = core::str::from_utf8(bytes).unwrap_or("");
	String::from(s.trim())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn cdb_encode_decode_roundtrip() {
		let cases = [
			Cdb::TestUnitReady,
			Cdb::Inquiry { evpd: true, page_code: 0x80, alloc_len: 64 },
			Cdb::ReadCapacity16 { alloc_len: 32 },
			Cdb::Read10 { lba: 1234, transfer_blocks: 8 },
			Cdb::Read16 { lba: 0x0000_0001_0000_0042, transfer_blocks: 16 },
			Cdb::Write10 { lba: 5678, transfer_blocks: 4 },
			Cdb::Write16 { lba: 0x0000_0002_0000_0099, transfer_blocks: 32 },
			Cdb::SynchronizeCache { lba: 10, block_count: 20, immediate: true },
			Cdb::ModeSense { page_code: 0x08, subpage_code: 0, alloc_len: 64, ten_byte: false },
			Cdb::ModeSense { page_code: 0x3F, subpage_code: 1, alloc_len: 128, ten_byte: true },
		];
		for cdb in cases {
			let (raw, len) = cdb.encode();
			let decoded = Cdb::decode(&raw[..len as usize]).unwrap();
			assert_eq!(decoded, cdb);
		}
	}

	#[test]
	fn ncq_32_slot_queue_and_scatter_gather_io() {
		let mut mp = StorPortMiniport::new(512, 128).unwrap();

		// Fill all 32 AHCI NCQ slots.
		for expected_tag in 0..32u8 {
			let tag = mp.allocate_ncq_slot(expected_tag as u64, 1, false).unwrap();
			assert_eq!(tag, expected_tag);
		}
		assert_eq!(mp.active_ncq_count(), 32);
		assert_eq!(mp.allocate_ncq_slot(100, 1, false), Err(StorageUsbError::QueueFull));

		// Release slot 7 and reallocate.
		mp.complete_ncq_slot(7).unwrap();
		assert_eq!(mp.active_ncq_count(), 31);
		assert_eq!(mp.allocate_ncq_slot(50, 2, true).unwrap(), 7);

		// Drain all slots.
		for tag in 0..32u8 {
			mp.complete_ncq_slot(tag).unwrap();
		}
		assert_eq!(mp.active_ncq_count(), 0);

		// Bounce-free scatter-gather write across 2 sectors (1024 bytes) split into 3 segments.
		let seg_a = [0xAAu8; 256];
		let seg_b = [0xBBu8; 512];
		let seg_c = [0xCCu8; 256];
		let mut w_srb = Srb::new_scsi(
			Cdb::Write16 { lba: 10, transfer_blocks: 2 },
			SRB_FLAGS_DATA_OUT | SRB_FLAGS_QUEUE_ACTION_ENABLE,
			1024,
		);
		let written = mp.execute_srb_sg_write(&mut w_srb, &[&seg_a, &seg_b, &seg_c]).unwrap();
		assert_eq!(written, 1024);
		assert_eq!(w_srb.srb_status, SrbStatus::Success);
		assert_eq!(w_srb.queue_tag, Some(0));

		// Bounce-free scatter-gather read split into 2 uneven segments.
		let mut r1 = [0u8; 300];
		let mut r2 = [0u8; 724];
		let mut r_srb = Srb::new_scsi(
			Cdb::Read10 { lba: 10, transfer_blocks: 2 },
			SRB_FLAGS_DATA_IN,
			1024,
		);
		let read = mp.execute_srb_sg_read(&mut r_srb, &mut [&mut r1, &mut r2]).unwrap();
		assert_eq!(read, 1024);
		assert!(r1[..256].iter().all(|&b| b == 0xAA));
		assert!(r1[256..300].iter().all(|&b| b == 0xBB));
		assert!(r2[..468].iter().all(|&b| b == 0xBB));
		assert!(r2[468..724].iter().all(|&b| b == 0xCC));
	}

	#[test]
	fn disk_class_mbr_gpt_and_ioctls() {
		// Test MBR parsing and IOCTLs.
		let mut mp = StorPortMiniport::new(512, 2048).unwrap();
		let mbr = build_mbr_sector(&[
			MbrPartitionEntry {
				partition_number: 1,
				boot_indicator: 0x80,
				partition_type: 0x07, // NTFS
				starting_lba: 2048 - 1024,
				sector_count: 1024,
			},
		]);
		mp.backing_mut()[..512].copy_from_slice(&mbr);

		let mut disk = DiskClassDriver::new(mp).unwrap();
		assert_eq!(disk.partition_style(), PartitionStyle::Mbr);
		assert_eq!(disk.mbr_partitions().len(), 1);

		let geom = disk
			.device_io_control(IOCTL_DISK_GET_DRIVE_GEOMETRY_EX, None, None)
			.unwrap();
		match geom {
			DiskIoctlResponse::DriveGeometryEx(g) => {
				assert_eq!(g.bytes_per_sector, 512);
				assert_eq!(g.disk_size, 2048 * 512);
			}
			_ => panic!("unexpected ioctl response"),
		}

		let pinfo = disk
			.device_io_control(IOCTL_DISK_GET_PARTITION_INFO_EX, Some(1), None)
			.unwrap();
		match pinfo {
			DiskIoctlResponse::PartitionInfoEx(p) => {
				assert_eq!(p.partition_style, PartitionStyle::Mbr);
				assert_eq!(p.mbr_type, Some(0x07));
				assert!(p.mbr_bootable);
				assert_eq!(p.starting_offset, 1024 * 512);
				assert_eq!(p.partition_length, 1024 * 512);
			}
			_ => panic!("unexpected ioctl response"),
		}

		let prop = disk
			.device_io_control(
				IOCTL_STORAGE_QUERY_PROPERTY,
				None,
				Some(StoragePropertyId::StorageDeviceProperty),
			)
			.unwrap();
		match prop {
			DiskIoctlResponse::DeviceDescriptor(d) => {
				assert_eq!(d.bus_type, BUS_TYPE_SATA);
				assert_eq!(d.vendor_id, "VIBEOS");
				assert!(d.command_queueing);
			}
			_ => panic!("unexpected ioctl response"),
		}

		// Now write a GPT layout onto the same disk and refresh.
		let ntfs_guid = [0xA2, 0xA0, 0xD0, 0xEB, 0xE5, 0xB9, 0x33, 0x44, 0x87, 0xC0, 0x68, 0xB6, 0xB7, 0x26, 0x99, 0xC7];
		let part_guid = [1u8; 16];
		write_gpt_layout(
			disk.miniport_mut(),
			[0x42u8; 16],
			&[GptPartitionEntry {
				partition_number: 1,
				type_guid: ntfs_guid,
				unique_guid: part_guid,
				starting_lba: 64,
				ending_lba: 1999,
				attributes: 0,
				name: String::from("WindowsNTFS"),
			}],
		)
		.unwrap();
		disk.refresh_partitions().unwrap();
		assert_eq!(disk.partition_style(), PartitionStyle::Gpt);
		assert_eq!(disk.gpt_partitions().len(), 1);

		let gpinfo = disk
			.device_io_control(IOCTL_DISK_GET_PARTITION_INFO_EX, Some(1), None)
			.unwrap();
		match gpinfo {
			DiskIoctlResponse::PartitionInfoEx(p) => {
				assert_eq!(p.partition_style, PartitionStyle::Gpt);
				assert_eq!(p.gpt_name, "WindowsNTFS");
				assert_eq!(p.starting_offset, 64 * 512);
				assert_eq!(p.partition_length, (1999 - 64 + 1) * 512);
			}
			_ => panic!("unexpected ioctl response"),
		}
	}
}
