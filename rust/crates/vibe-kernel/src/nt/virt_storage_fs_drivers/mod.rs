//! Wave 150: 20 Storage, Volume, Filesystem & Hyper-V VMBus `#![no_std]` NT Kernel `.sys` Drivers
//! (`#![no_std]` + `alloc`):
//!
//! 1. `volume_stack` (7 drivers):
//!    - `volmgr.sys`, `volmgrx.sys`, `partmgr.sys`, `volsnap.sys`, `fvevol.sys`,
//!      `rdyboost.sys`, `mountmgr.sys`
//! 2. `storage_miniport` (6 drivers):
//!    - `storport.sys`, `storahci.sys`, `stornvme.sys`, `nvme.sys`, `cdrom.sys`, `classpnp.sys`
//! 3. `filesystems` (4 drivers):
//!    - `exfat.sys`, `refs.sys`, `udfs.sys`, `cdfs.sys`
//! 4. `hyperv_vmbus` (3 drivers):
//!    - `vmbus.sys`, `storvsc.sys`, `netvsc.sys`

extern crate alloc;

pub mod status {
	pub const STATUS_SUCCESS: u32 = 0x0000_0000;
	pub const STATUS_UNSUCCESSFUL: u32 = 0xC000_0001;
	pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
	pub const STATUS_INVALID_DEVICE_REQUEST: u32 = 0xC000_0010;
	pub const STATUS_NO_MEDIA_IN_DEVICE: u32 = 0xC000_0013;
	pub const STATUS_ACCESS_DENIED: u32 = 0xC000_0022;
	pub const STATUS_BUFFER_TOO_SMALL: u32 = 0xC000_0023;
	pub const STATUS_OBJECT_NAME_COLLISION: u32 = 0xC000_0035;
	pub const STATUS_DATA_ERROR: u32 = 0xC000_003E;
	pub const STATUS_DISK_FULL: u32 = 0xC000_007F;
	pub const STATUS_DEVICE_NOT_READY: u32 = 0xC000_00A3;
	pub const STATUS_IO_DEVICE_ERROR: u32 = 0xC000_0185;
	pub const STATUS_NOT_FOUND: u32 = 0xC000_0225;
	pub const STATUS_MEDIA_CHANGED: u32 = 0x8000_001C;
}

pub mod filesystems;
pub mod hyperv_vmbus;
pub mod storage_miniport;
pub mod volume_stack;

use alloc::vec::Vec;

pub use filesystems::{
	refs_crc32c, CdfsDriver, ExFatDirEntry, ExFatDriver, ExFatVbr, FilesystemDrivers,
	IsoPathTableEntry, IsoVolumeDescriptor, ReFsDriver, ReFsFileRecord, ReFsPhysicalCluster,
	UdfAnchorVolumeDescriptor, UdfExtentAd, UdfFileEntry, UdfsDriver, EXFAT_ENTRY_ALLOC_BITMAP,
	EXFAT_ENTRY_FILE, EXFAT_ENTRY_FILE_NAME, EXFAT_ENTRY_STREAM_EXT, EXFAT_ENTRY_UPCASE_TABLE,
	EXFAT_OEM_NAME, ISO9660_IDENT, ISO_VD_PRIMARY, ISO_VD_SUPPLEMENTARY, ISO_VD_TERMINATOR,
	UDF_TAG_AVDP, UDF_TAG_FE, UDF_TAG_FID, UDF_TAG_FSD, UDF_TAG_PARTITION, UDF_TAG_PVD,
};
pub use hyperv_vmbus::{
	HyperVVmBusDrivers, NetVscDriver, RndisPacket, StorVscDriver, StorVscLun, StorVscSrbPacket,
	SynIcState, VmBusChannel, VmBusChannelState, VmBusDriver, VmBusGpadl, VmBusRingBuffer,
	NVSP_PROTOCOL_VERSION_5, RNDIS_MSG_INITIALIZE, RNDIS_MSG_INITIALIZE_CMPLT, RNDIS_MSG_PACKET,
	RNDIS_MSG_QUERY, RNDIS_MSG_QUERY_CMPLT, SCSI_OP_INQUIRY, SCSI_OP_READ_10,
	SCSI_OP_READ_CAPACITY_10, SCSI_OP_WRITE_10, VMBUS_SINT_COUNT, VSTOR_PROTO_WIN10,
};
pub use storage_miniport::{
	AhciPort, CdRomDriver, CdRomTrack, ClassPnpDevice, ClassPnpDriver, FisRegH2D, MediaChangeState,
	NvmeCqEntry, NvmeDriver, NvmeNamespace, NvmeSglDescriptor, NvmeSqEntry, OpticalMediaFormat,
	ScsiSenseData, SenseInterpretation, SrbFunction, StorAhciDriver, StorNvmeDriver,
	StorNvmeQueuePair, StorPortDriver, StorPortMiniport, StorScatterGatherElement,
	StorageMiniportDrivers, StorageRequestBlock, ATA_CMD_IDENTIFY, ATA_CMD_READ_DMA_EXT,
	ATA_CMD_WRITE_DMA_EXT, FIS_TYPE_REG_H2D, IOCTL_CDROM_READ_TOC, IOCTL_STORAGE_EJECT_MEDIA,
	IOCTL_STORAGE_LOAD_MEDIA, NVME_ADMIN_IDENTIFY, NVME_IO_READ, NVME_IO_WRITE, SRB_STATUS_BUSY,
	SRB_STATUS_ERROR, SRB_STATUS_INVALID_REQUEST, SRB_STATUS_PENDING, SRB_STATUS_SUCCESS,
};
pub use volume_stack::{
	DiskExtent, DriveLayoutEx, DynamicLayout, DynamicVolume, FveKeySlot, FveProtectorKind,
	FveVolDriver, FveVolumeContext, FveVolumeState, ManagedVolume, MappedStripeIo, MountMgrDriver,
	MountPointEntry, PartMgrDriver, PartitionEntryEx, PartitionStyle, RdyBoostDriver,
	RdyBoostStats, ShadowSnapshot, VolMgrDriver, VolMgrXDriver, VolSnapDriver, VolumeKind,
	VolumeStackDrivers, GPT_SIGNATURE, IOCTL_DISK_GET_DRIVE_LAYOUT_EX,
	IOCTL_MOUNTMGR_CREATE_POINT, IOCTL_MOUNTMGR_DELETE_POINTS, IOCTL_MOUNTMGR_QUERY_POINTS,
	IOCTL_VOLSNAP_FLUSH_AND_HOLD_WRITES, IOCTL_VOLSNAP_RELEASE_WRITES,
	IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS, IOCTL_VOLUME_OFFLINE, IOCTL_VOLUME_ONLINE, MBR_SIGNATURE,
};

pub const VIRT_STORAGE_FS_DRIVER_COUNT: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtStorageFsCategory {
	VolumeStorage,
	Filesystem,
	HyperVVmBus,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtStorageFsDriverDescriptor {
	pub image_name: &'static str,
	pub driver_path: &'static str,
	pub device_path: &'static str,
	pub category: VirtStorageFsCategory,
	pub loaded: bool,
	pub load_order: u32,
}

/// Central registry holding all 20 Storage, Volume, Filesystem, and Hyper-V VMBus
/// NT kernel `.sys` drivers and their live state.
#[derive(Debug, Clone)]
pub struct VirtStorageFsDriversRegistry {
	pub drivers: Vec<VirtStorageFsDriverDescriptor>,
	pub volume_stack: VolumeStackDrivers,
	pub storage_miniport: StorageMiniportDrivers,
	pub filesystems: FilesystemDrivers,
	pub hyperv_vmbus: HyperVVmBusDrivers,
}

impl Default for VirtStorageFsDriversRegistry {
	fn default() -> Self {
		Self::new()
	}
}

impl VirtStorageFsDriversRegistry {
	pub fn new() -> Self {
		let specs: [(&'static str, &'static str, &'static str, VirtStorageFsCategory);
			VIRT_STORAGE_FS_DRIVER_COUNT] = [
			// Volume & Storage Stack (13)
			("volmgr.sys", VolMgrDriver::DRIVER_PATH, VolMgrDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("volmgrx.sys", VolMgrXDriver::DRIVER_PATH, VolMgrXDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("partmgr.sys", PartMgrDriver::DRIVER_PATH, PartMgrDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("volsnap.sys", VolSnapDriver::DRIVER_PATH, VolSnapDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("fvevol.sys", FveVolDriver::DRIVER_PATH, FveVolDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("rdyboost.sys", RdyBoostDriver::DRIVER_PATH, RdyBoostDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("mountmgr.sys", MountMgrDriver::DRIVER_PATH, MountMgrDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("storport.sys", StorPortDriver::DRIVER_PATH, StorPortDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("storahci.sys", StorAhciDriver::DRIVER_PATH, StorAhciDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("stornvme.sys", StorNvmeDriver::DRIVER_PATH, StorNvmeDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("nvme.sys", NvmeDriver::DRIVER_PATH, NvmeDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("cdrom.sys", CdRomDriver::DRIVER_PATH, CdRomDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			("classpnp.sys", ClassPnpDriver::DRIVER_PATH, ClassPnpDriver::DEVICE_PATH, VirtStorageFsCategory::VolumeStorage),
			// Filesystems (4)
			("exfat.sys", ExFatDriver::DRIVER_PATH, ExFatDriver::DEVICE_PATH, VirtStorageFsCategory::Filesystem),
			("refs.sys", ReFsDriver::DRIVER_PATH, ReFsDriver::DEVICE_PATH, VirtStorageFsCategory::Filesystem),
			("udfs.sys", UdfsDriver::DRIVER_PATH, UdfsDriver::DEVICE_PATH, VirtStorageFsCategory::Filesystem),
			("cdfs.sys", CdfsDriver::DRIVER_PATH, CdfsDriver::DEVICE_PATH, VirtStorageFsCategory::Filesystem),
			// Hyper-V Synthetic VMBus Drivers (3)
			("vmbus.sys", VmBusDriver::DRIVER_PATH, VmBusDriver::DEVICE_PATH, VirtStorageFsCategory::HyperVVmBus),
			("storvsc.sys", StorVscDriver::DRIVER_PATH, StorVscDriver::DEVICE_PATH, VirtStorageFsCategory::HyperVVmBus),
			("netvsc.sys", NetVscDriver::DRIVER_PATH, NetVscDriver::DEVICE_PATH, VirtStorageFsCategory::HyperVVmBus),
		];

		let mut drivers = Vec::with_capacity(VIRT_STORAGE_FS_DRIVER_COUNT);
		for (idx, (image_name, driver_path, device_path, category)) in specs.into_iter().enumerate()
		{
			drivers.push(VirtStorageFsDriverDescriptor {
				image_name,
				driver_path,
				device_path,
				category,
				loaded: true,
				load_order: (idx + 1) as u32,
			});
		}

		Self {
			drivers,
			volume_stack: VolumeStackDrivers::new(),
			storage_miniport: StorageMiniportDrivers::new(),
			filesystems: FilesystemDrivers::new(),
			hyperv_vmbus: HyperVVmBusDrivers::new(),
		}
	}

	pub fn find_driver(&self, image_name: &str) -> Option<&VirtStorageFsDriverDescriptor> {
		self.drivers
			.iter()
			.find(|d| d.image_name.eq_ignore_ascii_case(image_name))
	}

	pub fn loaded_count(&self) -> usize {
		self.drivers.iter().filter(|d| d.loaded).count()
	}

	pub fn drivers_in_category(
		&self,
		category: VirtStorageFsCategory,
	) -> Vec<&VirtStorageFsDriverDescriptor> {
		self.drivers
			.iter()
			.filter(|d| d.category == category)
			.collect()
	}
}

#[cfg(test)]
mod tests {
	use super::status::*;
	use super::*;
	use alloc::vec;

	#[test]
	fn registry_registers_all_20_drivers() {
		let reg = VirtStorageFsDriversRegistry::new();
		assert_eq!(reg.drivers.len(), VIRT_STORAGE_FS_DRIVER_COUNT);
		assert_eq!(reg.loaded_count(), 20);
		assert_eq!(
			reg.drivers_in_category(VirtStorageFsCategory::VolumeStorage)
				.len(),
			13
		);
		assert_eq!(
			reg.drivers_in_category(VirtStorageFsCategory::Filesystem)
				.len(),
			4
		);
		assert_eq!(
			reg.drivers_in_category(VirtStorageFsCategory::HyperVVmBus)
				.len(),
			3
		);
		let expected = [
			"volmgr.sys",
			"volmgrx.sys",
			"partmgr.sys",
			"volsnap.sys",
			"fvevol.sys",
			"rdyboost.sys",
			"mountmgr.sys",
			"storport.sys",
			"storahci.sys",
			"stornvme.sys",
			"nvme.sys",
			"cdrom.sys",
			"classpnp.sys",
			"exfat.sys",
			"refs.sys",
			"udfs.sys",
			"cdfs.sys",
			"vmbus.sys",
			"storvsc.sys",
			"netvsc.sys",
		];
		for name in expected {
			assert!(reg.find_driver(name).is_some(), "missing {name}");
		}
	}

	#[test]
	fn volmgr_and_mountmgr_volume_extents_and_symlinks() {
		let mut volmgr = VolMgrDriver::new();
		let vol_id = volmgr
			.create_volume(
				VolumeKind::Basic,
				"\\??\\Volume{11111111-2222-3333-4444-555555555555}",
				vec![DiskExtent {
					disk_number: 0,
					starting_offset: 1_048_576,
					extent_length: 100 * 1_048_576,
				}],
			)
			.unwrap();
		assert_eq!(vol_id, 1);
		assert!(volmgr
			.find_by_device_name("\\Device\\HarddiskVolume1")
			.is_some());

		let ext_bytes = volmgr
			.dispatch_ioctl(vol_id, IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS, 64)
			.unwrap();
		assert_eq!(u32::from_le_bytes(ext_bytes[0..4].try_into().unwrap()), 1);
		assert_eq!(
			u64::from_le_bytes(ext_bytes[16..24].try_into().unwrap()),
			1_048_576
		);

		let mut mm = MountMgrDriver::new();
		assert_eq!(
			mm.create_point(
				Some('c'),
				"\\??\\Volume{11111111-2222-3333-4444-555555555555}",
				"\\Device\\HarddiskVolume1",
			),
			STATUS_SUCCESS
		);
		let resolved = mm.resolve_drive_letter('C').unwrap();
		assert_eq!(resolved.device_name, "\\Device\\HarddiskVolume1");
		assert_eq!(
			mm.create_point(None, "\\??\\Volume{AAAA}", "\\Device\\HarddiskVolume2"),
			STATUS_SUCCESS
		);
		assert_eq!(mm.assign_next_drive_letter("\\??\\Volume{AAAA}"), Ok('D'));
	}

	#[test]
	fn volmgrx_spanned_striped_mirrored_and_raid5() {
		let mut vmx = VolMgrXDriver::new();
		let mk = |d| DiskExtent {
			disk_number: d,
			starting_offset: 0,
			extent_length: 4096 * 4,
		};
		let sp = vmx
			.create_dynamic_volume(DynamicLayout::Spanned, vec![mk(0), mk(1)])
			.unwrap();
		let map_sp = vmx.map_extent(sp, 4096 * 3, 4096 * 2).unwrap();
		assert_eq!(map_sp.len(), 2);
		assert_eq!(map_sp[0].disk_number, 0);
		assert_eq!(map_sp[1].disk_number, 1);

		let st = vmx
			.create_dynamic_volume(DynamicLayout::Striped { stripe_size: 4096 }, vec![mk(0), mk(1)])
			.unwrap();
		let map_st = vmx.map_extent(st, 0, 8192).unwrap();
		assert_eq!(map_st.len(), 2);
		assert_eq!(map_st[0].disk_number, 0);
		assert_eq!(map_st[1].disk_number, 1);

		let mr = vmx
			.create_dynamic_volume(DynamicLayout::Mirrored, vec![mk(0), mk(1)])
			.unwrap();
		assert_eq!(vmx.mark_member_degraded(mr, 0), STATUS_SUCCESS);
		let map_mr = vmx.map_extent(mr, 512, 512).unwrap();
		assert_eq!(map_mr[0].disk_number, 1);

		let r5 = vmx
			.create_dynamic_volume(
				DynamicLayout::Raid5 { stripe_size: 4096 },
				vec![mk(0), mk(1), mk(2)],
			)
			.unwrap();
		assert_eq!(vmx.total_capacity(r5), Ok(4096 * 8));
		let map_r5 = vmx.map_extent(r5, 0, 4096).unwrap();
		assert_eq!(map_r5[0].parity_member, Some(2));
		assert_ne!(map_r5[0].member_index, 2);
	}

	#[test]
	fn partmgr_mbr_and_gpt_parsing() {
		let mut mbr = vec![0u8; 512];
		mbr[440..444].copy_from_slice(&0x1234_5678u32.to_le_bytes());
		mbr[446] = 0x80;
		mbr[446 + 4] = 0x07; // NTFS
		mbr[446 + 8..446 + 12].copy_from_slice(&2048u32.to_le_bytes());
		mbr[446 + 12..446 + 16].copy_from_slice(&1000u32.to_le_bytes());
		mbr[510] = 0x55;
		mbr[511] = 0xAA;

		let layout = PartMgrDriver::parse_mbr(&mbr, 512).unwrap();
		assert_eq!(layout.style, PartitionStyle::Mbr);
		assert_eq!(layout.partitions.len(), 1);
		assert!(layout.partitions[0].bootable);
		assert_eq!(layout.partitions[0].starting_offset, 2048 * 512);

		let mut hdr = vec![0u8; 512];
		hdr[0..8].copy_from_slice(GPT_SIGNATURE);
		hdr[80..84].copy_from_slice(&1u32.to_le_bytes());
		hdr[84..88].copy_from_slice(&128u32.to_le_bytes());
		let mut entries = vec![0u8; 128];
		entries[0] = 0x28; // non-zero type GUID
		entries[32..40].copy_from_slice(&2048u64.to_le_bytes());
		entries[40..48].copy_from_slice(&4095u64.to_le_bytes());
		for (idx, ch) in "EFI".encode_utf16().enumerate() {
			entries[56 + idx * 2..58 + idx * 2].copy_from_slice(&ch.to_le_bytes());
		}
		let gpt = PartMgrDriver::parse_gpt(&hdr, &entries, 512).unwrap();
		assert_eq!(gpt.style, PartitionStyle::Gpt);
		assert_eq!(gpt.partitions[0].name, "EFI");
		assert_eq!(gpt.partitions[0].partition_length, 2048 * 512);

		let mut pm = PartMgrDriver::new();
		pm.register_disk_layout(0, gpt);
		assert_eq!(
			pm.ioctl_get_drive_layout_ex(0, IOCTL_DISK_GET_DRIVE_LAYOUT_EX)
				.unwrap()
				.style,
			PartitionStyle::Gpt
		);
	}

	#[test]
	fn volsnap_fvevol_and_rdyboost() {
		let mut vs = VolSnapDriver::new();
		assert_eq!(vs.write_block(1, 10, vec![0xAA; 512]), STATUS_SUCCESS);
		assert_eq!(
			vs.dispatch_ioctl(1, IOCTL_VOLSNAP_FLUSH_AND_HOLD_WRITES),
			STATUS_SUCCESS
		);
		assert_eq!(vs.write_block(1, 10, vec![0xBB; 512]), STATUS_DEVICE_NOT_READY);
		let snap = vs.create_snapshot(1);
		assert_eq!(
			vs.dispatch_ioctl(1, IOCTL_VOLSNAP_RELEASE_WRITES),
			STATUS_SUCCESS
		);
		assert_eq!(vs.write_block(1, 10, vec![0xBB; 512]), STATUS_SUCCESS);
		assert_eq!(vs.read_live_block(1, 10).unwrap()[0], 0xBB);
		assert_eq!(vs.read_snapshot_block(snap, 10).unwrap().unwrap()[0], 0xAA);

		let mut fve = FveVolDriver::new();
		fve.attach_volume(1, FveVolumeState::Locked);
		assert_eq!(
			fve.filter_write_sector(1, 0, &[1, 2, 3, 4]),
			Err(STATUS_ACCESS_DENIED)
		);
		assert_eq!(
			fve.add_key_slot(1, 0, FveProtectorKind::Tpm, [0x42; 32], [0x99; 32]),
			STATUS_SUCCESS
		);
		assert_eq!(fve.unlock_volume(1, 0), STATUS_SUCCESS);
		let plain = b"BitLocker sector payload 12345678";
		let ct = fve.filter_write_sector(1, 7, plain).unwrap();
		assert_ne!(ct.as_slice(), plain);
		let pt = fve.filter_read_sector(1, 7, &ct).unwrap();
		assert_eq!(pt.as_slice(), plain);

		let mut rb = RdyBoostDriver::new(2);
		rb.insert(1, 0, vec![1; 4096]);
		rb.insert(1, 1, vec![2; 4096]);
		assert!(rb.lookup(1, 0).is_some());
		rb.insert(1, 2, vec![3; 4096]); // evicts (1, 1)
		assert!(rb.lookup(1, 1).is_none());
		assert_eq!(rb.stats.evictions, 1);
		assert_eq!(rb.stats.hits, 1);
	}

	#[test]
	fn storport_storahci_stornvme_nvme_cdrom_and_classpnp() {
		let mut sp = StorPortDriver::new();
		let mp = sp.stor_port_initialize("stornvme", 65536, 16, 64).unwrap();
		let srb_id = sp
			.submit_srb(
				mp,
				0,
				0,
				0,
				SrbFunction::ExecuteScsi,
				vec![0x28, 0, 0, 0, 0, 1, 0, 0, 1, 0],
				vec![StorScatterGatherElement {
					physical_address: 0x1000_0000,
					length: 512,
				}],
				vec![0; 512],
			)
			.unwrap();
		let done = sp.complete_next_srb(SRB_STATUS_SUCCESS, 0).unwrap();
		assert_eq!(done.srb_id, srb_id);
		assert_eq!(sp.miniports[&mp].completed_srbs, 1);

		let mut ahci = StorAhciDriver::new();
		assert_eq!(ahci.attach_sata_drive(0, "VIBE-SATA", "SN0001", 1024), STATUS_SUCCESS);
		let id_buf = ahci
			.issue_fis(0, 0, FisRegH2D::new_command(ATA_CMD_IDENTIFY, 0, 1), None)
			.unwrap();
		assert_eq!(u64::from_le_bytes(id_buf[200..208].try_into().unwrap()), 1024);
		let sec = vec![0x5Au8; 512];
		ahci.issue_fis(
			0,
			1,
			FisRegH2D::new_command(ATA_CMD_WRITE_DMA_EXT, 5, 1),
			Some(&sec),
		)
		.unwrap();
		let rd = ahci
			.issue_fis(0, 2, FisRegH2D::new_command(ATA_CMD_READ_DMA_EXT, 5, 1), None)
			.unwrap();
		assert_eq!(rd, sec);

		let mut snvme = StorNvmeDriver::default();
		assert_eq!(snvme.attach_namespace(1, 256, 512), STATUS_SUCCESS);
		let (ctrl, cqe) = snvme
			.submit_admin_identify(NvmeSqEntry {
				opcode: NVME_ADMIN_IDENTIFY,
				cid: 7,
				nsid: 0,
				prp1: 0,
				prp2: 0,
				cdw10: 1,
				cdw11: 0,
				cdw12: 0,
			})
			.unwrap();
		assert_eq!(cqe.cid, 7);
		assert_eq!(u32::from_le_bytes(ctrl[516..520].try_into().unwrap()), 1);
		let payload = vec![0xCDu8; 512];
		snvme
			.submit_io(
				1,
				NvmeSqEntry {
					opcode: NVME_IO_WRITE,
					cid: 8,
					nsid: 1,
					prp1: 0,
					prp2: 0,
					cdw10: 2,
					cdw11: 0,
					cdw12: 0,
				},
				Some(&payload),
			)
			.unwrap();
		let (got, _) = snvme
			.submit_io(
				1,
				NvmeSqEntry {
					opcode: NVME_IO_READ,
					cid: 9,
					nsid: 1,
					prp1: 0,
					prp2: 0,
					cdw10: 2,
					cdw11: 0,
					cdw12: 0,
				},
				None,
			)
			.unwrap();
		assert_eq!(got, payload);

		let mut nvme = NvmeDriver::new();
		assert_eq!(nvme.register_namespace(1, 512, 128), STATUS_SUCCESS);
		let sgl = [
			NvmeSglDescriptor {
				addr: 0x2000,
				length: 512,
				descriptor_type: 0,
			},
			NvmeSglDescriptor {
				addr: 0x3000,
				length: 512,
				descriptor_type: 0,
			},
		];
		let two_blocks = vec![0x77u8; 1024];
		assert_eq!(nvme.write_lba_sgl(1, 4, &sgl, &two_blocks), STATUS_SUCCESS);
		assert_eq!(nvme.read_lba_sgl(1, 4, &sgl).unwrap(), two_blocks);

		let mut cd = CdRomDriver::new();
		assert_eq!(cd.dispatch_ioctl(IOCTL_CDROM_READ_TOC), Err(STATUS_NO_MEDIA_IN_DEVICE));
		cd.insert_disc(
			OpticalMediaFormat::Iso9660,
			vec![CdRomTrack {
				track_number: 1,
				control: 0x14,
				start_lba: 0,
			}],
			1200,
		);
		let toc = cd.dispatch_ioctl(IOCTL_CDROM_READ_TOC).unwrap();
		assert_eq!(toc[2], 1);
		assert_eq!(toc[3], 1);
		assert!(cd.dispatch_ioctl(IOCTL_STORAGE_EJECT_MEDIA).is_ok());
		assert!(cd.tray_open);

		let mut cp = ClassPnpDriver::new();
		let dev = cp.class_initialize("disk", 3).unwrap();
		let interp = cp
			.interpret_sense_info(
				dev,
				ScsiSenseData {
					sense_key: 0x06,
					asc: 0x28,
					ascq: 0x00,
				},
				0,
			)
			.unwrap();
		assert_eq!(interp.nt_status, STATUS_MEDIA_CHANGED);
		assert!(interp.should_retry);
		assert_eq!(cp.poll_media_change(dev, false), Ok(true));
	}

	#[test]
	fn filesystems_exfat_refs_udfs_and_cdfs() {
		// exFAT
		let mut vbr = vec![0u8; 512];
		vbr[3..11].copy_from_slice(EXFAT_OEM_NAME);
		vbr[80..84].copy_from_slice(&24u32.to_le_bytes());
		vbr[84..88].copy_from_slice(&16u32.to_le_bytes());
		vbr[88..92].copy_from_slice(&40u32.to_le_bytes());
		vbr[92..96].copy_from_slice(&64u32.to_le_bytes());
		vbr[96..100].copy_from_slice(&2u32.to_le_bytes());
		vbr[108] = 9; // 512B sector
		vbr[109] = 3; // 8 sectors/cluster = 4096B
		vbr[510] = 0x55;
		vbr[511] = 0xAA;
		let mut exfat = ExFatDriver::new();
		let parsed_vbr = exfat.mount_vbr(&vbr).unwrap();
		assert_eq!(parsed_vbr.cluster_size(), 4096);
		let c3 = exfat.allocate_cluster().unwrap();
		assert_eq!(c3, 3);

		let mut stream = vec![0u8; 96];
		stream[0] = EXFAT_ENTRY_FILE;
		stream[1] = 2; // 1 stream ext + 1 file name
		stream[32] = EXFAT_ENTRY_STREAM_EXT;
		stream[35] = 8; // "Read.txt"
		stream[52..56].copy_from_slice(&c3.to_le_bytes());
		stream[56..64].copy_from_slice(&123u64.to_le_bytes());
		stream[64] = EXFAT_ENTRY_FILE_NAME;
		for (i, u) in "Read.txt".encode_utf16().enumerate() {
			stream[66 + i * 2..68 + i * 2].copy_from_slice(&u.to_le_bytes());
		}
		assert_eq!(exfat.parse_directory_stream(&stream), Ok(1));
		let fe = exfat.lookup_file("READ.TXT").unwrap();
		assert_eq!(fe.first_cluster, c3);
		assert_eq!(fe.data_length, 123);

		// ReFS
		let mut refs = ReFsDriver::new();
		let f1 = refs.create_file("\\data.bin", true).unwrap();
		let f2 = refs.create_file("\\clone.bin", true).unwrap();
		let lcn = refs.write_cluster(f1, 0, b"resilient block".to_vec()).unwrap();
		assert_eq!(refs.clone_cluster(f1, 0, f2, 0), STATUS_SUCCESS);
		assert_eq!(refs.clusters[&lcn].refcount, 2);
		assert_eq!(refs.read_cluster(f2, 0).unwrap(), b"resilient block");
		// Simulate bit rot and verify CRC32C detects corruption
		refs.clusters.get_mut(&lcn).unwrap().data[0] ^= 0xFF;
		assert_eq!(refs.read_cluster(f2, 0), Err(STATUS_DATA_ERROR));

		// UDFS
		let mut udfs = UdfsDriver::new();
		let mut avdp_sec = vec![0u8; 512];
		avdp_sec[0..2].copy_from_slice(&UDF_TAG_AVDP.to_le_bytes());
		avdp_sec[16..20].copy_from_slice(&32768u32.to_le_bytes());
		avdp_sec[20..24].copy_from_slice(&32u32.to_le_bytes());
		let avdp = udfs.parse_avdp(&avdp_sec).unwrap();
		assert_eq!(avdp.main_vds.location, 32);
		udfs.partition_start_lba = 260;
		udfs.register_file_entry(
			UdfFileEntry {
				icb_lba: 10,
				name: "BOOT.BIN".into(),
				is_directory: false,
				info_length: 4,
				data_extent: UdfExtentAd {
					length: 2048,
					location: 20,
				},
			},
			b"UDF!".to_vec(),
		);
		assert_eq!(udfs.read_file("boot.bin").unwrap(), b"UDF!");

		// CDFS (ISO-9660 + Joliet)
		let mut cdfs = CdfsDriver::new();
		let mut pvd = vec![0u8; 2048];
		pvd[0] = ISO_VD_PRIMARY;
		pvd[1..6].copy_from_slice(ISO9660_IDENT);
		pvd[40..46].copy_from_slice(b"VIBEOS");
		pvd[128..130].copy_from_slice(&2048u16.to_le_bytes());
		let vd = cdfs.mount_volume_descriptor(&pvd).unwrap();
		assert_eq!(vd.volume_id, "VIBEOS");
		cdfs.store_block(50, b"ISO-EXTENT-DATA".to_vec());
		assert_eq!(cdfs.read_extent(50, 15).unwrap(), b"ISO-EXTENT-DATA");
	}

	#[test]
	fn hyperv_vmbus_storvsc_and_netvsc() {
		let mut vmbus = VmBusDriver::new();
		let rel = vmbus.offer_channel([0x11; 16], [0x22; 16], 4096);
		let gpadl = vmbus.establish_gpadl(rel, vec![0x100, 0x101]).unwrap();
		assert_eq!(vmbus.gpadls[&gpadl].total_bytes, 8192);
		assert_eq!(vmbus.open_channel(rel), STATUS_SUCCESS);
		assert_eq!(vmbus.send_packet(rel, b"hello-host".to_vec()), STATUS_SUCCESS);
		assert_eq!(
			vmbus.deliver_inbound_packet(rel, b"hello-guest".to_vec()),
			STATUS_SUCCESS
		);
		assert_eq!(
			vmbus.recv_inbound_packet(rel).unwrap().unwrap(),
			b"hello-guest"
		);
		assert!(vmbus.synic.interrupts_signaled >= 3);

		let mut storvsc = StorVscDriver::new();
		assert_eq!(storvsc.negotiate_channel(rel, VSTOR_PROTO_WIN10), STATUS_SUCCESS);
		assert_eq!(storvsc.attach_lun(0, 0, 512, 64), STATUS_SUCCESS);
		let w_cdb = vec![SCSI_OP_WRITE_10, 0, 0, 0, 0, 3, 0, 0, 1, 0];
		storvsc.submit_srb(0, 0, w_cdb, vec![0xE1; 512]).unwrap();
		let r_cdb = vec![SCSI_OP_READ_10, 0, 0, 0, 0, 3, 0, 0, 1, 0];
		storvsc.submit_srb(0, 0, r_cdb, Vec::new()).unwrap();
		assert_eq!(storvsc.process_ring(), 2);
		let _w_done = storvsc.completion_ring.pop_front().unwrap();
		let r_done = storvsc.completion_ring.pop_front().unwrap();
		assert_eq!(r_done.status, STATUS_SUCCESS);
		assert_eq!(r_done.data, vec![0xE1; 512]);

		let mut netvsc = NetVscDriver::default();
		let init = netvsc
			.init_nvsp_and_rndis(rel, NVSP_PROTOCOL_VERSION_5)
			.unwrap();
		assert_eq!(init.msg_type, RNDIS_MSG_INITIALIZE_CMPLT);
		let mac_q = netvsc.query_rndis_mac().unwrap();
		assert_eq!(mac_q.payload, vec![0x00, 0x15, 0x5D, 0x01, 0x02, 0x03]);
		let tx_id = netvsc.send_ethernet_frame(vec![0xFF; 64]).unwrap();
		assert!(tx_id > 0);
		assert_eq!(netvsc.indicate_receive_frame(vec![0xAA; 60]), STATUS_SUCCESS);
		let rx = netvsc.pop_rx_frame().unwrap();
		assert_eq!(rx.payload.len(), 60);
		assert_eq!(netvsc.tx_packets, 1);
		assert_eq!(netvsc.rx_packets, 1);
	}
}
