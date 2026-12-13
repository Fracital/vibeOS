//! Storage Miniport & Class Stack Drivers (6 `#![no_std]` NT `.sys` drivers):
//! - `storport.sys` (`StorPortDriver`)
//! - `storahci.sys` (`StorAhciDriver`)
//! - `stornvme.sys` (`StorNvmeDriver`)
//! - `nvme.sys` (`NvmeDriver`)
//! - `cdrom.sys` (`CdRomDriver`)
//! - `classpnp.sys` (`ClassPnpDriver`)

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::status::{
	STATUS_BUFFER_TOO_SMALL, STATUS_DATA_ERROR, STATUS_DEVICE_NOT_READY,
	STATUS_INVALID_DEVICE_REQUEST, STATUS_INVALID_PARAMETER, STATUS_IO_DEVICE_ERROR,
	STATUS_MEDIA_CHANGED, STATUS_NOT_FOUND, STATUS_NO_MEDIA_IN_DEVICE, STATUS_SUCCESS,
};

// ============================================================================
// 8. storport.sys (StorPort Miniport Framework)
// ============================================================================

pub const SRB_STATUS_PENDING: u8 = 0x00;
pub const SRB_STATUS_SUCCESS: u8 = 0x01;
pub const SRB_STATUS_ERROR: u8 = 0x04;
pub const SRB_STATUS_BUSY: u8 = 0x05;
pub const SRB_STATUS_INVALID_REQUEST: u8 = 0x06;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SrbFunction {
	ExecuteScsi,
	ClaimDevice,
	Flush,
	ResetBus,
	Pnp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StorScatterGatherElement {
	pub physical_address: u64,
	pub length: u32,
}

#[derive(Debug, Clone)]
pub struct StorageRequestBlock {
	pub srb_id: u64,
	pub miniport_id: u32,
	pub path_id: u8,
	pub target_id: u8,
	pub lun: u8,
	pub function: SrbFunction,
	pub cdb: Vec<u8>,
	pub sg_list: Vec<StorScatterGatherElement>,
	pub data_buffer: Vec<u8>,
	pub srb_status: u8,
	pub scsi_status: u8,
}

#[derive(Debug, Clone)]
pub struct StorPortMiniport {
	pub miniport_id: u32,
	pub name: String,
	pub max_transfer_length: u32,
	pub max_sg_elements: u32,
	pub queue_depth: u32,
	pub completed_srbs: u64,
}

#[derive(Debug, Clone)]
pub struct StorPortDriver {
	pub miniports: BTreeMap<u32, StorPortMiniport>,
	pub srb_queue: VecDeque<StorageRequestBlock>,
	pub completed: Vec<StorageRequestBlock>,
	next_miniport_id: u32,
	next_srb_id: u64,
}

impl Default for StorPortDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl StorPortDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\storport";
	pub const DEVICE_PATH: &'static str = "\\Device\\StorPort";

	pub fn new() -> Self {
		Self {
			miniports: BTreeMap::new(),
			srb_queue: VecDeque::new(),
			completed: Vec::new(),
			next_miniport_id: 1,
			next_srb_id: 1,
		}
	}

	/// Implements `StorPortInitialize`.
	pub fn stor_port_initialize(
		&mut self,
		miniport_name: &str,
		max_transfer_length: u32,
		max_sg_elements: u32,
		queue_depth: u32,
	) -> Result<u32, u32> {
		if miniport_name.is_empty() || max_sg_elements == 0 || queue_depth == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let id = self.next_miniport_id;
		self.next_miniport_id += 1;
		self.miniports.insert(
			id,
			StorPortMiniport {
				miniport_id: id,
				name: miniport_name.to_string(),
				max_transfer_length,
				max_sg_elements,
				queue_depth,
				completed_srbs: 0,
			},
		);
		Ok(id)
	}

	pub fn submit_srb(
		&mut self,
		miniport_id: u32,
		path_id: u8,
		target_id: u8,
		lun: u8,
		function: SrbFunction,
		cdb: Vec<u8>,
		sg_list: Vec<StorScatterGatherElement>,
		data_buffer: Vec<u8>,
	) -> Result<u64, u32> {
		let mp = self.miniports.get(&miniport_id).ok_or(STATUS_NOT_FOUND)?;
		if sg_list.len() > mp.max_sg_elements as usize {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let total_sg: u64 = sg_list.iter().map(|e| e.length as u64).sum();
		if total_sg > mp.max_transfer_length as u64 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let srb_id = self.next_srb_id;
		self.next_srb_id += 1;
		self.srb_queue.push_back(StorageRequestBlock {
			srb_id,
			miniport_id,
			path_id,
			target_id,
			lun,
			function,
			cdb,
			sg_list,
			data_buffer,
			srb_status: SRB_STATUS_PENDING,
			scsi_status: 0,
		});
		Ok(srb_id)
	}

	pub fn complete_next_srb(&mut self, srb_status: u8, scsi_status: u8) -> Option<StorageRequestBlock> {
		let mut srb = self.srb_queue.pop_front()?;
		srb.srb_status = srb_status;
		srb.scsi_status = scsi_status;
		if let Some(mp) = self.miniports.get_mut(&srb.miniport_id) {
			mp.completed_srbs += 1;
		}
		self.completed.push(srb.clone());
		Some(srb)
	}
}

// ============================================================================
// 9. storahci.sys (SATA AHCI Miniport)
// ============================================================================

pub const FIS_TYPE_REG_H2D: u8 = 0x27;
pub const ATA_CMD_READ_DMA_EXT: u8 = 0x25;
pub const ATA_CMD_WRITE_DMA_EXT: u8 = 0x35;
pub const ATA_CMD_IDENTIFY: u8 = 0xEC;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FisRegH2D {
	pub fis_type: u8,
	pub pmport_c: u8,
	pub command: u8,
	pub feature_low: u8,
	pub lba: u64,
	pub device: u8,
	pub count: u16,
}

impl FisRegH2D {
	pub fn new_command(command: u8, lba: u64, count: u16) -> Self {
		Self {
			fis_type: FIS_TYPE_REG_H2D,
			pmport_c: 0x80,
			command,
			feature_low: 0,
			lba,
			device: 0x40,
			count,
		}
	}

	pub fn to_bytes(&self) -> [u8; 20] {
		let mut b = [0u8; 20];
		b[0] = self.fis_type;
		b[1] = self.pmport_c;
		b[2] = self.command;
		b[3] = self.feature_low;
		b[4] = (self.lba & 0xFF) as u8;
		b[5] = ((self.lba >> 8) & 0xFF) as u8;
		b[6] = ((self.lba >> 16) & 0xFF) as u8;
		b[7] = self.device;
		b[8] = ((self.lba >> 24) & 0xFF) as u8;
		b[9] = ((self.lba >> 32) & 0xFF) as u8;
		b[10] = ((self.lba >> 40) & 0xFF) as u8;
		b[12] = (self.count & 0xFF) as u8;
		b[13] = ((self.count >> 8) & 0xFF) as u8;
		b
	}
}

#[derive(Debug, Clone)]
pub struct AhciPort {
	pub port_index: u8,
	pub present: bool,
	pub model: String,
	pub serial: String,
	pub sector_count: u64,
	pub command_issue_mask: u32,
	pub issued_commands: u64,
	pub sectors: BTreeMap<u64, [u8; 512]>,
}

#[derive(Debug, Clone)]
pub struct StorAhciDriver {
	pub ports: BTreeMap<u8, AhciPort>,
}

impl Default for StorAhciDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl StorAhciDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\storahci";
	pub const DEVICE_PATH: &'static str = "\\Device\\StorAhci";

	pub fn new() -> Self {
		Self {
			ports: BTreeMap::new(),
		}
	}

	pub fn attach_sata_drive(
		&mut self,
		port_index: u8,
		model: &str,
		serial: &str,
		sector_count: u64,
	) -> u32 {
		if port_index >= 32 || sector_count == 0 {
			return STATUS_INVALID_PARAMETER;
		}
		self.ports.insert(
			port_index,
			AhciPort {
				port_index,
				present: true,
				model: model.to_string(),
				serial: serial.to_string(),
				sector_count,
				command_issue_mask: 0,
				issued_commands: 0,
				sectors: BTreeMap::new(),
			},
		);
		STATUS_SUCCESS
	}

	fn write_ata_string(dst: &mut [u8], text: &str) {
		dst.fill(b' ');
		let bytes = text.as_bytes();
		let mut i = 0;
		while i + 1 < dst.len() {
			let c0 = bytes.get(i).copied().unwrap_or(b' ');
			let c1 = bytes.get(i + 1).copied().unwrap_or(b' ');
			// ATA IDENTIFY strings are byte-swapped per 16-bit word
			dst[i] = c1;
			dst[i + 1] = c0;
			i += 2;
		}
	}

	pub fn issue_fis(
		&mut self,
		port_index: u8,
		slot: u8,
		fis: FisRegH2D,
		data: Option<&[u8]>,
	) -> Result<Vec<u8>, u32> {
		if slot >= 32 || fis.fis_type != FIS_TYPE_REG_H2D {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let port = self.ports.get_mut(&port_index).ok_or(STATUS_NOT_FOUND)?;
		if !port.present {
			return Err(STATUS_DEVICE_NOT_READY);
		}
		port.command_issue_mask |= 1u32 << slot;
		port.issued_commands += 1;

		let result = match fis.command {
			ATA_CMD_IDENTIFY => {
				let mut id = vec![0u8; 512];
				// Word 0: non-ATAPI fixed disk
				id[0] = 0x40;
				id[1] = 0x00;
				// Words 10..19: serial number (20 bytes)
				Self::write_ata_string(&mut id[20..40], &port.serial);
				// Words 27..46: model number (40 bytes)
				Self::write_ata_string(&mut id[54..94], &port.model);
				// Words 100..103: LBA48 total sectors
				let lba48 = port.sector_count.to_le_bytes();
				id[200..208].copy_from_slice(&lba48);
				Ok(id)
			}
			ATA_CMD_WRITE_DMA_EXT => {
				let count = fis.count as u64;
				let payload = data.ok_or(STATUS_INVALID_PARAMETER)?;
				if count == 0
					|| fis.lba.saturating_add(count) > port.sector_count
					|| payload.len() < (count as usize) * 512
				{
					Err(STATUS_INVALID_PARAMETER)
				} else {
					for i in 0..count {
						let mut sec = [0u8; 512];
						let off = (i as usize) * 512;
						sec.copy_from_slice(&payload[off..off + 512]);
						port.sectors.insert(fis.lba + i, sec);
					}
					Ok(Vec::new())
				}
			}
			ATA_CMD_READ_DMA_EXT => {
				let count = fis.count as u64;
				if count == 0 || fis.lba.saturating_add(count) > port.sector_count {
					Err(STATUS_INVALID_PARAMETER)
				} else {
					let mut out = Vec::with_capacity((count as usize) * 512);
					for i in 0..count {
						if let Some(sec) = port.sectors.get(&(fis.lba + i)) {
							out.extend_from_slice(sec);
						} else {
							out.extend_from_slice(&[0u8; 512]);
						}
					}
					Ok(out)
				}
			}
			_ => Err(STATUS_INVALID_DEVICE_REQUEST),
		};

		port.command_issue_mask &= !(1u32 << slot);
		result
	}
}

// ============================================================================
// 10. stornvme.sys (Windows NVMe Miniport)
// ============================================================================

pub const NVME_ADMIN_IDENTIFY: u8 = 0x06;
pub const NVME_IO_WRITE: u8 = 0x01;
pub const NVME_IO_READ: u8 = 0x02;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NvmeSqEntry {
	pub opcode: u8,
	pub cid: u16,
	pub nsid: u32,
	pub prp1: u64,
	pub prp2: u64,
	pub cdw10: u32,
	pub cdw11: u32,
	pub cdw12: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NvmeCqEntry {
	pub result: u32,
	pub sq_head: u16,
	pub sq_id: u16,
	pub cid: u16,
	pub status: u16,
	pub phase: bool,
}

#[derive(Debug, Clone)]
pub struct StorNvmeQueuePair {
	pub qid: u16,
	pub sq: VecDeque<NvmeSqEntry>,
	pub cq: VecDeque<NvmeCqEntry>,
	pub sq_head: u16,
	pub phase: bool,
}

#[derive(Debug, Clone)]
pub struct StorNvmeDriver {
	pub controller_model: String,
	pub controller_serial: String,
	pub admin_queue: StorNvmeQueuePair,
	pub io_queues: BTreeMap<u16, StorNvmeQueuePair>,
	pub namespace_sizes: BTreeMap<u32, (u64, usize)>,
	pub lba_store: BTreeMap<(u32, u64), Vec<u8>>,
}

impl Default for StorNvmeDriver {
	fn default() -> Self {
		Self::new("vibeOS NVMe Controller", "VIBE-NVME-0001")
	}
}

impl StorNvmeDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\stornvme";
	pub const DEVICE_PATH: &'static str = "\\Device\\StorNvme";

	pub fn new(model: &str, serial: &str) -> Self {
		let mut io_queues = BTreeMap::new();
		io_queues.insert(
			1,
			StorNvmeQueuePair {
				qid: 1,
				sq: VecDeque::new(),
				cq: VecDeque::new(),
				sq_head: 0,
				phase: true,
			},
		);
		Self {
			controller_model: model.to_string(),
			controller_serial: serial.to_string(),
			admin_queue: StorNvmeQueuePair {
				qid: 0,
				sq: VecDeque::new(),
				cq: VecDeque::new(),
				sq_head: 0,
				phase: true,
			},
			io_queues,
			namespace_sizes: BTreeMap::new(),
			lba_store: BTreeMap::new(),
		}
	}

	pub fn attach_namespace(&mut self, nsid: u32, block_count: u64, block_size: usize) -> u32 {
		if nsid == 0 || block_count == 0 || block_size < 512 {
			return STATUS_INVALID_PARAMETER;
		}
		self.namespace_sizes.insert(nsid, (block_count, block_size));
		STATUS_SUCCESS
	}

	pub fn submit_admin_identify(&mut self, sqe: NvmeSqEntry) -> Result<(Vec<u8>, NvmeCqEntry), u32> {
		if sqe.opcode != NVME_ADMIN_IDENTIFY {
			return Err(STATUS_INVALID_DEVICE_REQUEST);
		}
		self.admin_queue.sq.push_back(sqe);
		let _ = self.admin_queue.sq.pop_front();
		self.admin_queue.sq_head = self.admin_queue.sq_head.wrapping_add(1);

		let cns = sqe.cdw10 & 0xFF;
		let mut data = vec![0u8; 4096];
		match cns {
			// Identify Controller
			0x01 => {
				let ser = self.controller_serial.as_bytes();
				let ser_len = ser.len().min(20);
				data[4..4 + ser_len].copy_from_slice(&ser[..ser_len]);
				let mdl = self.controller_model.as_bytes();
				let mdl_len = mdl.len().min(40);
				data[24..24 + mdl_len].copy_from_slice(&mdl[..mdl_len]);
				let nn = (self.namespace_sizes.len() as u32).to_le_bytes();
				data[516..520].copy_from_slice(&nn);
			}
			// Identify Namespace
			0x00 => {
				let (blocks, block_size) = self
					.namespace_sizes
					.get(&sqe.nsid)
					.copied()
					.ok_or(STATUS_NOT_FOUND)?;
				data[0..8].copy_from_slice(&blocks.to_le_bytes());
				data[8..16].copy_from_slice(&blocks.to_le_bytes());
				let lbads = block_size.trailing_zeros() as u8;
				data[130] = lbads;
			}
			_ => return Err(STATUS_INVALID_PARAMETER),
		}
		let cqe = NvmeCqEntry {
			result: 0,
			sq_head: self.admin_queue.sq_head,
			sq_id: 0,
			cid: sqe.cid,
			status: 0,
			phase: self.admin_queue.phase,
		};
		self.admin_queue.cq.push_back(cqe);
		Ok((data, cqe))
	}

	pub fn submit_io(
		&mut self,
		qid: u16,
		sqe: NvmeSqEntry,
		write_data: Option<&[u8]>,
	) -> Result<(Vec<u8>, NvmeCqEntry), u32> {
		let (block_count, block_size) = self
			.namespace_sizes
			.get(&sqe.nsid)
			.copied()
			.ok_or(STATUS_NOT_FOUND)?;
		let qp = self.io_queues.get_mut(&qid).ok_or(STATUS_NOT_FOUND)?;
		qp.sq.push_back(sqe);
		let _ = qp.sq.pop_front();
		qp.sq_head = qp.sq_head.wrapping_add(1);

		let slba = (sqe.cdw10 as u64) | ((sqe.cdw11 as u64) << 32);
		let nlb = ((sqe.cdw12 & 0xFFFF) as u64) + 1;
		if slba.saturating_add(nlb) > block_count {
			return Err(STATUS_INVALID_PARAMETER);
		}

		let out = match sqe.opcode {
			NVME_IO_WRITE => {
				let src = write_data.ok_or(STATUS_INVALID_PARAMETER)?;
				if src.len() < (nlb as usize) * block_size {
					return Err(STATUS_BUFFER_TOO_SMALL);
				}
				for i in 0..nlb {
					let off = (i as usize) * block_size;
					self.lba_store
						.insert((sqe.nsid, slba + i), src[off..off + block_size].to_vec());
				}
				Vec::new()
			}
			NVME_IO_READ => {
				let mut buf = Vec::with_capacity((nlb as usize) * block_size);
				for i in 0..nlb {
					if let Some(b) = self.lba_store.get(&(sqe.nsid, slba + i)) {
						buf.extend_from_slice(b);
					} else {
						buf.resize(buf.len() + block_size, 0);
					}
				}
				buf
			}
			_ => return Err(STATUS_INVALID_DEVICE_REQUEST),
		};

		let cqe = NvmeCqEntry {
			result: nlb as u32,
			sq_head: qp.sq_head,
			sq_id: qid,
			cid: sqe.cid,
			status: 0,
			phase: qp.phase,
		};
		qp.cq.push_back(cqe);
		Ok((out, cqe))
	}
}

// ============================================================================
// 11. nvme.sys (Generic NVMe Block Driver: Namespace Table, PRP/SGL LBA I/O)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NvmeSglDescriptor {
	pub addr: u64,
	pub length: u32,
	pub descriptor_type: u8,
}

#[derive(Debug, Clone)]
pub struct NvmeNamespace {
	pub nsid: u32,
	pub lba_size: usize,
	pub lba_count: u64,
	pub blocks: BTreeMap<u64, Vec<u8>>,
	pub read_ops: u64,
	pub write_ops: u64,
}

#[derive(Debug, Clone)]
pub struct NvmeDriver {
	pub namespaces: BTreeMap<u32, NvmeNamespace>,
}

impl Default for NvmeDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl NvmeDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\nvme";
	pub const DEVICE_PATH: &'static str = "\\Device\\NvmeDisk0";

	pub fn new() -> Self {
		Self {
			namespaces: BTreeMap::new(),
		}
	}

	pub fn register_namespace(&mut self, nsid: u32, lba_size: usize, lba_count: u64) -> u32 {
		if nsid == 0 || lba_size < 512 || !lba_size.is_power_of_two() || lba_count == 0 {
			return STATUS_INVALID_PARAMETER;
		}
		self.namespaces.insert(
			nsid,
			NvmeNamespace {
				nsid,
				lba_size,
				lba_count,
				blocks: BTreeMap::new(),
				read_ops: 0,
				write_ops: 0,
			},
		);
		STATUS_SUCCESS
	}

	/// Validates SGL total byte length and writes data across LBA range.
	pub fn write_lba_sgl(
		&mut self,
		nsid: u32,
		start_lba: u64,
		sgl: &[NvmeSglDescriptor],
		data: &[u8],
	) -> u32 {
		let Some(ns) = self.namespaces.get_mut(&nsid) else {
			return STATUS_NOT_FOUND;
		};
		let sgl_bytes: usize = sgl.iter().map(|d| d.length as usize).sum();
		if sgl_bytes == 0 || sgl_bytes % ns.lba_size != 0 || data.len() < sgl_bytes {
			return STATUS_INVALID_PARAMETER;
		}
		let blocks = (sgl_bytes / ns.lba_size) as u64;
		if start_lba.saturating_add(blocks) > ns.lba_count {
			return STATUS_INVALID_PARAMETER;
		}
		for i in 0..blocks {
			let off = (i as usize) * ns.lba_size;
			ns.blocks
				.insert(start_lba + i, data[off..off + ns.lba_size].to_vec());
		}
		ns.write_ops += 1;
		STATUS_SUCCESS
	}

	/// Reads LBA range described by an SGL descriptor list.
	pub fn read_lba_sgl(
		&mut self,
		nsid: u32,
		start_lba: u64,
		sgl: &[NvmeSglDescriptor],
	) -> Result<Vec<u8>, u32> {
		let ns = self.namespaces.get_mut(&nsid).ok_or(STATUS_NOT_FOUND)?;
		let sgl_bytes: usize = sgl.iter().map(|d| d.length as usize).sum();
		if sgl_bytes == 0 || sgl_bytes % ns.lba_size != 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let blocks = (sgl_bytes / ns.lba_size) as u64;
		if start_lba.saturating_add(blocks) > ns.lba_count {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let mut out = Vec::with_capacity(sgl_bytes);
		for i in 0..blocks {
			if let Some(b) = ns.blocks.get(&(start_lba + i)) {
				out.extend_from_slice(b);
			} else {
				out.resize(out.len() + ns.lba_size, 0);
			}
		}
		ns.read_ops += 1;
		Ok(out)
	}
}

// ============================================================================
// 12. cdrom.sys (CD/DVD/BD-ROM Class Driver)
// ============================================================================

pub const IOCTL_CDROM_READ_TOC: u32 = 0x0002_4000;
pub const IOCTL_STORAGE_EJECT_MEDIA: u32 = 0x002D_4808;
pub const IOCTL_STORAGE_LOAD_MEDIA: u32 = 0x002D_480C;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpticalMediaFormat {
	None,
	Iso9660,
	Udf,
	AudioCd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CdRomTrack {
	pub track_number: u8,
	pub control: u8,
	pub start_lba: u32,
}

#[derive(Debug, Clone)]
pub struct CdRomDriver {
	pub media_present: bool,
	pub tray_open: bool,
	pub media_format: OpticalMediaFormat,
	pub media_change_count: u32,
	pub tracks: Vec<CdRomTrack>,
	pub leadout_lba: u32,
}

impl Default for CdRomDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl CdRomDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\cdrom";
	pub const DEVICE_PATH: &'static str = "\\Device\\CdRom0";

	pub fn new() -> Self {
		Self {
			media_present: false,
			tray_open: false,
			media_format: OpticalMediaFormat::None,
			media_change_count: 0,
			tracks: Vec::new(),
			leadout_lba: 0,
		}
	}

	pub fn insert_disc(&mut self, format: OpticalMediaFormat, tracks: Vec<CdRomTrack>, leadout_lba: u32) {
		self.media_present = format != OpticalMediaFormat::None;
		self.tray_open = false;
		self.media_format = format;
		self.tracks = tracks;
		self.leadout_lba = leadout_lba;
		self.media_change_count += 1;
	}

	pub fn dispatch_ioctl(&mut self, ioctl: u32) -> Result<Vec<u8>, u32> {
		match ioctl {
			IOCTL_CDROM_READ_TOC => {
				if !self.media_present {
					return Err(STATUS_NO_MEDIA_IN_DEVICE);
				}
				let first_track = self.tracks.first().map(|t| t.track_number).unwrap_or(1);
				let last_track = self.tracks.last().map(|t| t.track_number).unwrap_or(1);
				let entry_count = self.tracks.len() + 1;
				let data_len = (2 + entry_count * 8) as u16;
				let mut out = Vec::with_capacity(2 + data_len as usize);
				out.extend_from_slice(&data_len.to_be_bytes());
				out.push(first_track);
				out.push(last_track);
				for t in &self.tracks {
					out.push(0);
					out.push(t.control);
					out.push(t.track_number);
					out.push(0);
					out.extend_from_slice(&t.start_lba.to_be_bytes());
				}
				// Lead-out track 0xAA
				out.push(0);
				out.push(0x14);
				out.push(0xAA);
				out.push(0);
				out.extend_from_slice(&self.leadout_lba.to_be_bytes());
				Ok(out)
			}
			IOCTL_STORAGE_EJECT_MEDIA => {
				self.media_present = false;
				self.tray_open = true;
				self.media_format = OpticalMediaFormat::None;
				self.tracks.clear();
				self.media_change_count += 1;
				Ok(Vec::new())
			}
			IOCTL_STORAGE_LOAD_MEDIA => {
				self.tray_open = false;
				Ok(Vec::new())
			}
			_ => Err(STATUS_INVALID_DEVICE_REQUEST),
		}
	}
}

// ============================================================================
// 13. classpnp.sys (SCSI Class PnP Library)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScsiSenseData {
	pub sense_key: u8,
	pub asc: u8,
	pub ascq: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SenseInterpretation {
	pub nt_status: u32,
	pub should_retry: bool,
	pub retry_delay_ms: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaChangeState {
	Unknown,
	Present,
	NotPresent,
}

#[derive(Debug, Clone)]
pub struct ClassPnpDevice {
	pub device_id: u32,
	pub class_name: String,
	pub max_retries: u32,
	pub retries_performed: u64,
	pub media_state: MediaChangeState,
	pub media_change_count: u32,
}

#[derive(Debug, Clone)]
pub struct ClassPnpDriver {
	pub devices: BTreeMap<u32, ClassPnpDevice>,
	next_device_id: u32,
}

impl Default for ClassPnpDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl ClassPnpDriver {
	pub const DRIVER_PATH: &'static str = "\\Driver\\classpnp";
	pub const DEVICE_PATH: &'static str = "\\Device\\ClassPnp";

	pub fn new() -> Self {
		Self {
			devices: BTreeMap::new(),
			next_device_id: 1,
		}
	}

	/// Implements `ClassInitialize`.
	pub fn class_initialize(&mut self, class_name: &str, max_retries: u32) -> Result<u32, u32> {
		if class_name.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let id = self.next_device_id;
		self.next_device_id += 1;
		self.devices.insert(
			id,
			ClassPnpDevice {
				device_id: id,
				class_name: class_name.to_string(),
				max_retries,
				retries_performed: 0,
				media_state: MediaChangeState::Unknown,
				media_change_count: 0,
			},
		);
		Ok(id)
	}

	/// Translates SCSI sense key / ASC / ASCQ to NTSTATUS and retry policy.
	pub fn interpret_sense_info(
		&mut self,
		device_id: u32,
		sense: ScsiSenseData,
		attempt: u32,
	) -> Result<SenseInterpretation, u32> {
		let dev = self.devices.get_mut(&device_id).ok_or(STATUS_NOT_FOUND)?;
		let can_retry = attempt < dev.max_retries;
		let interp = match (sense.sense_key & 0x0F, sense.asc, sense.ascq) {
			// NO SENSE or RECOVERED ERROR
			(0x00, _, _) | (0x01, _, _) => SenseInterpretation {
				nt_status: STATUS_SUCCESS,
				should_retry: false,
				retry_delay_ms: 0,
			},
			// NOT READY: medium not present (ASC 0x3A)
			(0x02, 0x3A, _) => {
				dev.media_state = MediaChangeState::NotPresent;
				SenseInterpretation {
					nt_status: STATUS_NO_MEDIA_IN_DEVICE,
					should_retry: false,
					retry_delay_ms: 0,
				}
			}
			// NOT READY: becoming ready (ASC 0x04, ASCQ 0x01)
			(0x02, 0x04, 0x01) => SenseInterpretation {
				nt_status: STATUS_DEVICE_NOT_READY,
				should_retry: can_retry,
				retry_delay_ms: 1000,
			},
			// MEDIUM ERROR
			(0x03, _, _) => SenseInterpretation {
				nt_status: STATUS_DATA_ERROR,
				should_retry: can_retry,
				retry_delay_ms: 50,
			},
			// UNIT ATTENTION: media changed (ASC 0x28)
			(0x06, 0x28, _) => {
				dev.media_change_count += 1;
				dev.media_state = MediaChangeState::Present;
				SenseInterpretation {
					nt_status: STATUS_MEDIA_CHANGED,
					should_retry: can_retry,
					retry_delay_ms: 0,
				}
			}
			// ILLEGAL REQUEST
			(0x05, _, _) => SenseInterpretation {
				nt_status: STATUS_INVALID_DEVICE_REQUEST,
				should_retry: false,
				retry_delay_ms: 0,
			},
			// HARDWARE ERROR / ABORTED COMMAND
			_ => SenseInterpretation {
				nt_status: STATUS_IO_DEVICE_ERROR,
				should_retry: can_retry,
				retry_delay_ms: 200,
			},
		};
		if interp.should_retry {
			dev.retries_performed += 1;
		}
		Ok(interp)
	}

	pub fn poll_media_change(&mut self, device_id: u32, media_present: bool) -> Result<bool, u32> {
		let dev = self.devices.get_mut(&device_id).ok_or(STATUS_NOT_FOUND)?;
		let next = if media_present {
			MediaChangeState::Present
		} else {
			MediaChangeState::NotPresent
		};
		let changed = dev.media_state != MediaChangeState::Unknown && dev.media_state != next;
		if changed {
			dev.media_change_count += 1;
		}
		dev.media_state = next;
		Ok(changed)
	}
}

// ============================================================================
// Bundle of all 6 Storage Miniport & Class Stack Drivers
// ============================================================================

#[derive(Debug, Clone, Default)]
pub struct StorageMiniportDrivers {
	pub storport: StorPortDriver,
	pub storahci: StorAhciDriver,
	pub stornvme: StorNvmeDriver,
	pub nvme: NvmeDriver,
	pub cdrom: CdRomDriver,
	pub classpnp: ClassPnpDriver,
}

impl StorageMiniportDrivers {
	pub fn new() -> Self {
		Self::default()
	}
}
