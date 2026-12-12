//! Top 25 Most-Loaded NT Kernel `.sys` / `.dll` Drivers (`#![no_std]` + `alloc`):
//!
//! 1. `storage_fs_video`:
//!    - `null.sys` (`NullDriver`), `beep.sys` (`BeepDriver`), `fs_rec.sys` (`FsRecDriver`)
//!    - `pciidex.sys` + `intelide.sys` + `atapi.sys` (`IdeAtapiStack`)
//!    - `mountmgr.sys` + `partmgr.sys` + `volmgr.sys` (`MountPartVolMgr`)
//!    - `videoprt.sys` + `bootvid.dll` + `kdcom.dll` + `hal.dll` (`VideoBootVidHal`)
//! 2. `net_sec_ks`:
//!    - `tdi.sys` + `ndis.sys` + `tcpip.sys` + `afd.sys` + `netbt.sys` + `mup.sys` +
//!      `rdbss.sys` + `mrxsmb.sys` (`TdiMupNetStack`)
//!    - `ksecdd.sys` + `cng.sys` (`KsecCngDrivers`)
//!    - `ks.sys` + `swenum.sys` (`KsSwenumDrivers`)

extern crate alloc;

pub mod net_sec_ks;
pub mod storage_fs_video;

use alloc::vec;
use alloc::vec::Vec;

pub use net_sec_ks::{
	cng_hmac_sha256, cng_sha256, AfdDriver, AfdSocket, AfdSocketState, CngDriver, KsDataFlow,
	KsDriver, KsFilter, KsPin, KsState, KsSwenumDrivers, KsecCngDrivers, KsecDdDriver, MupDriver,
	MupPrefixEntry, NdisAdapter, NdisMiniportLayer, NetbtDriver, RdbssMrxSmbClient, SwEnumDevice,
	SwEnumDriver, TcpipDriver, TcpipInterface, TdiEndpoint, TdiMupNetStack, TdiProtocol,
	TdiTransportLayer, IOCTL_KSEC_CONNECT_LSA, IOCTL_KSEC_DECRYPT_MEMORY,
	IOCTL_KSEC_ENCRYPT_MEMORY, IOCTL_KSEC_RANDOM_FILL_BUFFER, IOCTL_SWENUM_GET_BUS_ID,
	IOCTL_SWENUM_INSTALL_INTERFACE, IOCTL_SWENUM_REMOVE_INTERFACE, OID_802_3_CURRENT_ADDRESS,
	OID_GEN_LINK_SPEED, OID_GEN_MEDIA_CONNECT_STATUS,
};
pub use storage_fs_video::{
	BeepDriver, BeepSetParameters, BootVidDriver, FsRecDriver, HalDriver, IdeAtapiStack,
	IdeDevice, IdeDeviceKind, KdComDriver, KdPacket, MountPartVolMgr, MountPointEntry, NullDriver,
	PartitionRecord, PartitionTableKind, PciIdeChannel, RecognizedFs, VideoBootVidHal,
	VideoModeInfo, VideoPortDriver, VolumeObject, APC_LEVEL, ATAPI_CDB_INQUIRY,
	ATAPI_CDB_READ_10, ATAPI_CDB_READ_CAPACITY_10, ATAPI_CDB_TEST_UNIT_READY,
	ATA_CMD_IDENTIFY_DEVICE, ATA_CMD_IDENTIFY_PACKET_DEVICE, ATA_CMD_PACKET,
	ATA_CMD_READ_SECTORS, ATA_CMD_READ_SECTORS_EXT, ATA_CMD_WRITE_SECTORS,
	ATA_CMD_WRITE_SECTORS_EXT, BEEP_DURATION_INFINITE, BEEP_FREQUENCY_MAXIMUM,
	BEEP_FREQUENCY_MINIMUM, DISPATCH_LEVEL, HIGH_LEVEL, IOCTL_BEEP_SET,
	IOCTL_MOUNTMGR_CREATE_POINT, IOCTL_MOUNTMGR_DELETE_POINTS, IOCTL_MOUNTMGR_QUERY_POINTS,
	IOCTL_VIDEO_MAP_VIDEO_MEMORY, IOCTL_VIDEO_QUERY_AVAIL_MODES, IOCTL_VIDEO_QUERY_CURRENT_MODE,
	IOCTL_VIDEO_SET_CURRENT_MODE, KD_CONTROL_PACKET_LEADER, KD_PACKET_LEADER,
	KD_PACKET_TRAILING_BYTE, PACKET_TYPE_KD_ACKNOWLEDGE, PACKET_TYPE_KD_DEBUG_IO,
	PACKET_TYPE_KD_RESEND, PACKET_TYPE_KD_RESET, PACKET_TYPE_KD_STATE_MANIPULATE, PASSIVE_LEVEL,
	STATUS_INVALID_DEVICE_REQUEST,
};

pub const CORE_SYS_DRIVER_COUNT: usize = 25;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriverCategory {
	CoreIo,
	FileSystem,
	Storage,
	VideoHalKd,
	Network,
	Security,
	StreamingPnp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SysDriverDescriptor {
	pub image_name: &'static str,
	pub driver_path: &'static str,
	pub device_path: &'static str,
	pub category: DriverCategory,
	pub loaded: bool,
	pub load_order: u32,
}

/// Central registry holding all 25 core NT kernel drivers and their live state.
#[derive(Debug, Clone)]
pub struct CoreSysDriversRegistry {
	pub drivers: Vec<SysDriverDescriptor>,
	pub null_drv: NullDriver,
	pub beep_drv: BeepDriver,
	pub fs_rec: FsRecDriver,
	pub ide_atapi: IdeAtapiStack,
	pub mount_part_vol: MountPartVolMgr,
	pub video_bootvid_hal: VideoBootVidHal,
	pub net_stack: TdiMupNetStack,
	pub ksec_cng: KsecCngDrivers,
	pub ks_swenum: KsSwenumDrivers,
}

impl Default for CoreSysDriversRegistry {
	fn default() -> Self {
		Self::new()
	}
}

impl CoreSysDriversRegistry {
	pub fn new() -> Self {
		let specs: [(&'static str, &'static str, &'static str, DriverCategory);
			CORE_SYS_DRIVER_COUNT] = [
			("null.sys", NullDriver::DRIVER_PATH, NullDriver::DEVICE_PATH, DriverCategory::CoreIo),
			("beep.sys", BeepDriver::DRIVER_PATH, BeepDriver::DEVICE_PATH, DriverCategory::CoreIo),
			(
				"fs_rec.sys",
				FsRecDriver::DRIVER_PATH,
				FsRecDriver::DEVICE_PATH,
				DriverCategory::FileSystem,
			),
			(
				"atapi.sys",
				IdeAtapiStack::ATAPI_DRIVER,
				r"\Device\Ide\IdeDeviceP0T0L0-0",
				DriverCategory::Storage,
			),
			(
				"pciidex.sys",
				IdeAtapiStack::PCIIDEX_DRIVER,
				r"\Device\Ide\PciIde0",
				DriverCategory::Storage,
			),
			(
				"intelide.sys",
				IdeAtapiStack::INTELIDE_DRIVER,
				r"\Device\Ide\IntelIde0",
				DriverCategory::Storage,
			),
			(
				"tdi.sys",
				TdiTransportLayer::DRIVER_PATH,
				TdiTransportLayer::DEVICE_PATH,
				DriverCategory::Network,
			),
			(
				"mup.sys",
				MupDriver::DRIVER_PATH,
				MupDriver::DEVICE_PATH,
				DriverCategory::Network,
			),
			(
				"ks.sys",
				KsDriver::DRIVER_PATH,
				KsDriver::DEVICE_PATH,
				DriverCategory::StreamingPnp,
			),
			(
				"swenum.sys",
				SwEnumDriver::DRIVER_PATH,
				SwEnumDriver::DEVICE_PATH,
				DriverCategory::StreamingPnp,
			),
			(
				"videoprt.sys",
				VideoPortDriver::DRIVER_PATH,
				VideoPortDriver::DEVICE_PATH,
				DriverCategory::VideoHalKd,
			),
			(
				"bootvid.dll",
				BootVidDriver::DRIVER_PATH,
				BootVidDriver::DEVICE_PATH,
				DriverCategory::VideoHalKd,
			),
			(
				"kdcom.dll",
				KdComDriver::DRIVER_PATH,
				KdComDriver::DEVICE_PATH,
				DriverCategory::VideoHalKd,
			),
			(
				"hal.dll",
				HalDriver::DRIVER_PATH,
				HalDriver::DEVICE_PATH,
				DriverCategory::VideoHalKd,
			),
			(
				"mountmgr.sys",
				MountPartVolMgr::MOUNTMGR_DRIVER,
				MountPartVolMgr::MOUNTMGR_DEVICE,
				DriverCategory::Storage,
			),
			(
				"partmgr.sys",
				MountPartVolMgr::PARTMGR_DRIVER,
				r"\Device\PartMgr",
				DriverCategory::Storage,
			),
			(
				"volmgr.sys",
				MountPartVolMgr::VOLMGR_DRIVER,
				r"\Device\VolMgrControl",
				DriverCategory::Storage,
			),
			(
				"ksecdd.sys",
				KsecDdDriver::DRIVER_PATH,
				KsecDdDriver::DEVICE_PATH,
				DriverCategory::Security,
			),
			(
				"cng.sys",
				CngDriver::DRIVER_PATH,
				CngDriver::DEVICE_PATH,
				DriverCategory::Security,
			),
			(
				"ndis.sys",
				NdisMiniportLayer::DRIVER_PATH,
				NdisMiniportLayer::DEVICE_PATH,
				DriverCategory::Network,
			),
			(
				"tcpip.sys",
				TcpipDriver::DRIVER_PATH,
				TcpipDriver::DEVICE_PATH,
				DriverCategory::Network,
			),
			(
				"afd.sys",
				AfdDriver::DRIVER_PATH,
				AfdDriver::DEVICE_PATH,
				DriverCategory::Network,
			),
			(
				"netbt.sys",
				NetbtDriver::DRIVER_PATH,
				NetbtDriver::DEVICE_PATH,
				DriverCategory::Network,
			),
			(
				"rdbss.sys",
				RdbssMrxSmbClient::RDBSS_DRIVER,
				r"\Device\Rdbss",
				DriverCategory::Network,
			),
			(
				"mrxsmb.sys",
				RdbssMrxSmbClient::MRXSMB_DRIVER,
				RdbssMrxSmbClient::DEVICE_PATH,
				DriverCategory::Network,
			),
		];

		let mut drivers = vec![];
		for (idx, (image_name, driver_path, device_path, category)) in specs.into_iter().enumerate() {
			drivers.push(SysDriverDescriptor {
				image_name,
				driver_path,
				device_path,
				category,
				loaded: true,
				load_order: (idx as u32) + 1,
			});
		}

		Self {
			drivers,
			null_drv: NullDriver::new(),
			beep_drv: BeepDriver::new(),
			fs_rec: FsRecDriver::new(),
			ide_atapi: IdeAtapiStack::new(),
			mount_part_vol: MountPartVolMgr::new(),
			video_bootvid_hal: VideoBootVidHal::new(),
			net_stack: TdiMupNetStack::new(),
			ksec_cng: KsecCngDrivers::new(),
			ks_swenum: KsSwenumDrivers::new(),
		}
	}

	pub fn loaded_count(&self) -> usize {
		self.drivers.iter().filter(|d| d.loaded).count()
	}

	pub fn find_by_image(&self, image_name: &str) -> Option<&SysDriverDescriptor> {
		self.drivers
			.iter()
			.find(|d| d.image_name.eq_ignore_ascii_case(image_name))
	}

	pub fn find_by_driver_path(&self, driver_path: &str) -> Option<&SysDriverDescriptor> {
		self.drivers
			.iter()
			.find(|d| d.driver_path.eq_ignore_ascii_case(driver_path))
	}

	pub fn find_by_device_path(&self, device_path: &str) -> Option<&SysDriverDescriptor> {
		self.drivers
			.iter()
			.find(|d| d.device_path.eq_ignore_ascii_case(device_path))
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::status::{STATUS_END_OF_FILE, STATUS_INVALID_PARAMETER, STATUS_SUCCESS};
	use alloc::vec;

	#[test]
	fn registry_loads_all_25_core_sys_drivers() {
		let reg = CoreSysDriversRegistry::new();
		assert_eq!(reg.drivers.len(), 25);
		assert_eq!(reg.loaded_count(), 25);

		let expected = [
			"null.sys",
			"beep.sys",
			"fs_rec.sys",
			"atapi.sys",
			"pciidex.sys",
			"intelide.sys",
			"tdi.sys",
			"mup.sys",
			"ks.sys",
			"swenum.sys",
			"videoprt.sys",
			"bootvid.dll",
			"kdcom.dll",
			"hal.dll",
			"mountmgr.sys",
			"partmgr.sys",
			"volmgr.sys",
			"ksecdd.sys",
			"cng.sys",
			"ndis.sys",
			"tcpip.sys",
			"afd.sys",
			"netbt.sys",
			"rdbss.sys",
			"mrxsmb.sys",
		];
		for name in expected {
			let desc = reg.find_by_image(name).expect("missing core sys driver");
			assert!(desc.loaded);
			assert!(desc.driver_path.starts_with(r"\Driver\"));
			assert!(desc.device_path.starts_with(r"\Device\"));
			assert!(reg.find_by_driver_path(desc.driver_path).is_some());
			assert!(reg.find_by_device_path(desc.device_path).is_some());
		}
	}

	#[test]
	fn null_and_beep_drivers_handle_io_and_ioctls() {
		let mut reg = CoreSysDriversRegistry::new();
		assert_eq!(reg.null_drv.create(), STATUS_SUCCESS);
		assert_eq!(reg.null_drv.write(b"discard me"), (STATUS_SUCCESS, 10));
		let mut buf = [0xAAu8; 8];
		assert_eq!(reg.null_drv.read(&mut buf), (STATUS_END_OF_FILE, 0));
		assert_eq!(reg.null_drv.bytes_discarded, 10);
		assert_eq!(reg.null_drv.query_file_length(), 0);
		assert_eq!(reg.null_drv.close(), STATUS_SUCCESS);

		// BeepDriver IOCTL_BEEP_SET
		assert_eq!(
			reg.beep_drv.device_control(
				IOCTL_BEEP_SET,
				BeepSetParameters {
					frequency: 880,
					duration: 250
				}
			),
			STATUS_SUCCESS
		);
		assert!(reg.beep_drv.is_beeping());
		assert_eq!(reg.beep_drv.current_frequency, 880);

		// Out of range frequency rejected
		assert_eq!(
			reg.beep_drv.device_control(
				IOCTL_BEEP_SET,
				BeepSetParameters {
					frequency: 10,
					duration: 100
				}
			),
			STATUS_INVALID_PARAMETER
		);

		// Stop tone with (0, 0)
		assert_eq!(
			reg.beep_drv.device_control(
				IOCTL_BEEP_SET,
				BeepSetParameters {
					frequency: 0,
					duration: 0
				}
			),
			STATUS_SUCCESS
		);
		assert!(!reg.beep_drv.is_beeping());

		// Unknown IOCTL rejected
		assert_eq!(
			reg.beep_drv.device_control(
				0xDEAD_BEEF,
				BeepSetParameters {
					frequency: 440,
					duration: 50
				}
			),
			STATUS_INVALID_DEVICE_REQUEST
		);
	}

	#[test]
	fn fs_rec_recognizes_ntfs_exfat_fat_cdfs_and_udfs() {
		let mut rec = FsRecDriver::new();

		// NTFS
		let mut ntfs = [0u8; 512];
		ntfs[3..11].copy_from_slice(b"NTFS    ");
		assert_eq!(rec.recognize_boot_sector(&ntfs), RecognizedFs::Ntfs);
		assert_eq!(RecognizedFs::Ntfs.target_driver_name(), Some(r"\FileSystem\Ntfs"));

		// exFAT
		let mut exfat = [0u8; 512];
		exfat[3..11].copy_from_slice(b"EXFAT   ");
		assert_eq!(rec.recognize_boot_sector(&exfat), RecognizedFs::ExFat);

		// FAT32
		let mut fat32 = [0u8; 512];
		fat32[82..90].copy_from_slice(b"FAT32   ");
		assert_eq!(rec.recognize_boot_sector(&fat32), RecognizedFs::Fat32);

		// FAT16
		let mut fat16 = [0u8; 512];
		fat16[54..62].copy_from_slice(b"FAT16   ");
		assert_eq!(rec.recognize_boot_sector(&fat16), RecognizedFs::Fat16);

		// FAT12
		let mut fat12 = [0u8; 512];
		fat12[54..62].copy_from_slice(b"FAT12   ");
		assert_eq!(rec.recognize_boot_sector(&fat12), RecognizedFs::Fat12);

		// CDFS at offset 0x8000 ("CD001")
		let mut iso = vec![0u8; 0x8800];
		iso[0x8000] = 0x01;
		iso[0x8001..0x8006].copy_from_slice(b"CD001");
		assert_eq!(rec.recognize_volume(&iso), RecognizedFs::Cdfs);

		// UDFS at offset 0x8000 ("BEA01")
		let mut udf = vec![0u8; 0x8800];
		udf[0x8001..0x8006].copy_from_slice(b"BEA01");
		assert_eq!(rec.recognize_volume(&udf), RecognizedFs::Udfs);
		assert_eq!(rec.mount_probes, 7);
	}

	#[test]
	fn ide_atapi_stack_identify_lba28_lba48_and_packet_cdbs() {
		let mut ide = IdeAtapiStack::new();
		let disk = IdeDevice::new_ata_disk(0, 0, "VIBEOS ATA DISK", "SN123456", 0x2000_0000);
		let cdrom = IdeDevice::new_atapi_cdrom(1, 0, "VIBEOS CD-ROM", 256);
		assert_eq!(ide.attach_device(0, 0, disk), STATUS_SUCCESS);
		assert_eq!(ide.attach_device(1, 0, cdrom), STATUS_SUCCESS);
		assert_eq!(ide.enumerate_pdos().len(), 2);

		// IDENTIFY_DEVICE check
		let hdd = ide.device_mut(0, 0).unwrap();
		let id = hdd.identify_device();
		// LBA48 sector count at words 100..103
		let lba48_sectors = u64::from_le_bytes(id[200..208].try_into().unwrap());
		assert_eq!(lba48_sectors, 0x2000_0000);

		// LBA28 write/read
		let payload = vec![0x5Au8; 512];
		assert_eq!(hdd.ata_write(42, &payload, false), Ok(512));
		assert_eq!(hdd.ata_read(42, 1, false), Ok(payload.clone()));

		// LBA48 write/read above 28-bit boundary
		let high_lba = (1u64 << 28) + 7;
		assert!(hdd.ata_write(high_lba, &payload, false).is_err());
		assert_eq!(hdd.ata_write(high_lba, &payload, true), Ok(512));
		assert_eq!(hdd.ata_read(high_lba, 1, true), Ok(payload));

		// ATAPI PACKET CDBs
		let cd = ide.device_mut(1, 0).unwrap();
		let mut pvd = vec![0u8; 2048];
		pvd[0] = 0x01;
		pvd[1..6].copy_from_slice(b"CD001");
		assert_eq!(cd.write_cdrom_block(16, &pvd), STATUS_SUCCESS);

		let inq = cd
			.atapi_packet(&[ATAPI_CDB_INQUIRY, 0, 0, 0, 36, 0, 0, 0, 0, 0, 0, 0])
			.unwrap();
		assert_eq!(inq[0], 0x05);
		assert_eq!(&inq[8..16], b"VIBEOS  ");

		let cap = cd
			.atapi_packet(&[ATAPI_CDB_READ_CAPACITY_10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
			.unwrap();
		assert_eq!(u32::from_be_bytes(cap[0..4].try_into().unwrap()), 255);
		assert_eq!(u32::from_be_bytes(cap[4..8].try_into().unwrap()), 2048);

		let mut read10 = [0u8; 12];
		read10[0] = ATAPI_CDB_READ_10;
		read10[2..6].copy_from_slice(&16u32.to_be_bytes());
		read10[7..9].copy_from_slice(&1u16.to_be_bytes());
		let blk = cd.atapi_packet(&read10).unwrap();
		assert_eq!(&blk[1..6], b"CD001");
	}

	#[test]
	fn mountmgr_partmgr_volmgr_mbr_and_gpt_mount_database() {
		let mut mgr = MountPartVolMgr::new();

		// Build a 1-partition MBR
		let mut mbr = [0u8; 512];
		mbr[446] = 0x80; // bootable
		mbr[446 + 4] = 0x07; // NTFS
		mbr[446 + 8..446 + 12].copy_from_slice(&2048u32.to_le_bytes());
		mbr[446 + 12..446 + 16].copy_from_slice(&1_000_000u32.to_le_bytes());
		mbr[510] = 0x55;
		mbr[511] = 0xAA;

		let mbr_parts = mgr.parse_mbr_disk(0, &mbr).unwrap();
		assert_eq!(mbr_parts.len(), 1);
		assert!(mbr_parts[0].bootable);
		assert_eq!(mbr_parts[0].start_lba, 2048);

		let vol1 = mgr.create_volume_for_partition(&mbr_parts[0]);
		assert_eq!(vol1.device_name, r"\Device\HarddiskVolume1");
		assert_eq!(mgr.assign_drive_letter('c', &vol1.device_name), STATUS_SUCCESS);
		assert_eq!(mgr.resolve_drive_letter("C:"), Some(r"\Device\HarddiskVolume1"));
		assert_eq!(mgr.query_mount_points(&vol1.device_name).len(), 2);

		// Build a 1-partition GPT header + entry
		let mut gpt_hdr = [0u8; 512];
		gpt_hdr[0..8].copy_from_slice(b"EFI PART");
		gpt_hdr[80..84].copy_from_slice(&4u32.to_le_bytes());
		gpt_hdr[84..88].copy_from_slice(&128u32.to_le_bytes());

		let mut entries = vec![0u8; 512];
		entries[0..16].copy_from_slice(&[0xA2; 16]); // non-zero type GUID
		entries[16..32].copy_from_slice(&[0x11; 16]);
		entries[32..40].copy_from_slice(&4096u64.to_le_bytes());
		entries[40..48].copy_from_slice(&8191u64.to_le_bytes());

		let gpt_parts = mgr.parse_gpt_disk(1, &gpt_hdr, &entries).unwrap();
		assert_eq!(gpt_parts.len(), 1);
		assert_eq!(gpt_parts[0].sector_count, 4096);

		let vol2 = mgr.create_volume_for_partition(&gpt_parts[0]);
		assert_eq!(vol2.device_name, r"\Device\HarddiskVolume2");
		assert_eq!(mgr.assign_drive_letter('D', &vol2.device_name), STATUS_SUCCESS);
		assert_eq!(mgr.resolve_drive_letter("D:"), Some(r"\Device\HarddiskVolume2"));
		assert_eq!(mgr.delete_mount_point(r"\DosDevices\D:"), STATUS_SUCCESS);
		assert_eq!(mgr.resolve_drive_letter("D:"), None);
	}

	#[test]
	fn videoprt_bootvid_kdcom_and_hal_operations() {
		let mut vbh = VideoBootVidHal::new();

		// videoprt.sys
		assert_eq!(vbh.videoprt.set_current_mode(2), STATUS_SUCCESS);
		let mode = vbh.videoprt.query_current_mode().unwrap();
		assert_eq!((mode.width, mode.height, mode.bits_per_pixel), (1024, 768, 32));
		let (st, vbase, vsize) = vbh.videoprt.map_video_memory(0xFFFF_F800_1000_0000);
		assert_eq!(st, STATUS_SUCCESS);
		assert_eq!(vbase, 0xFFFF_F800_1000_0000);
		assert!(vsize > 0);

		// bootvid.dll
		assert!(vbh.bootvid.vid_initialize(true));
		vbh.bootvid.vid_solid_color_fill(10, 10, 20, 20, 4);
		assert_eq!(vbh.bootvid.get_pixel(15, 15), 4);
		vbh.bootvid.vid_display_string("vibeOS");
		assert_eq!(vbh.bootvid.displayed_strings, vec!["vibeOS"]);
		assert_eq!(vbh.bootvid.get_pixel(0, 0), 15);
		vbh.bootvid.vid_bit_blt(30, 30, 2, 2, &[1, 2, 3, 4]);
		assert_eq!(vbh.bootvid.get_pixel(31, 31), 4);

		// kdcom.dll
		assert_eq!(vbh.kdcom.kd_debugger_initialize(0x3F8, 115_200), STATUS_SUCCESS);
		assert_eq!(
			vbh.kdcom
				.kd_send_packet(PACKET_TYPE_KD_DEBUG_IO, b"KD ready"),
			STATUS_SUCCESS
		);
		let pkt = vbh.kdcom.kd_receive_packet().unwrap();
		assert_eq!(pkt.leader, KD_PACKET_LEADER);
		assert_eq!(pkt.packet_type, PACKET_TYPE_KD_DEBUG_IO);
		assert_eq!(pkt.payload, b"KD ready");

		// hal.dll
		assert_eq!(vbh.hal.hal_request_software_interrupt(DISPATCH_LEVEL), STATUS_SUCCESS);
		assert!(vbh.hal.is_software_interrupt_pending(DISPATCH_LEVEL));
		vbh.hal.hal_clear_software_interrupt(DISPATCH_LEVEL);
		assert!(!vbh.hal.is_software_interrupt_pending(DISPATCH_LEVEL));
		vbh.hal.ke_stall_execution_processor(50);
		assert_eq!(vbh.hal.total_stalled_us, 50);

		vbh.hal.register_pci_device(0, 1, 1, 0x8086, 0x7111, 0x0101_8000);
		let mut ids = [0u8; 4];
		assert_eq!(vbh.hal.hal_get_bus_data(0, 1, 1, 0, &mut ids), 4);
		assert_eq!(u16::from_le_bytes([ids[0], ids[1]]), 0x8086);
		assert_eq!(u16::from_le_bytes([ids[2], ids[3]]), 0x7111);
	}

	#[test]
	fn net_stack_ndis_tcpip_tdi_afd_netbt_mup_rdbss_mrxsmb() {
		let mut net = TdiMupNetStack::new();

		// NDIS OID query
		let mac = net.ndis.query_oid(0, OID_802_3_CURRENT_ADDRESS).unwrap();
		assert_eq!(mac, vec![0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);

		// TCPIP + TDI + AFD
		assert_eq!(net.tcpip.bind_tcp_port(445, 1), STATUS_SUCCESS);
		let ep = net.tdi.create_endpoint(TdiProtocol::Tcp, [10, 0, 2, 15], 445);
		assert_eq!(net.tdi.connect(ep, [10, 0, 2, 20], 445), STATUS_SUCCESS);
		let sock = net.afd.create_socket(TdiProtocol::Tcp);
		assert_eq!(net.afd.bind(sock, [10, 0, 2, 15], 445, ep), STATUS_SUCCESS);
		assert_eq!(net.afd.connect(sock, [10, 0, 2, 20], 445), STATUS_SUCCESS);
		assert_eq!(net.afd.send(sock, b"SMB2"), Ok(4));
		assert_eq!(net.afd.enqueue_recv(sock, b"OK"), STATUS_SUCCESS);
		assert_eq!(net.afd.recv(sock, 8), Ok(b"OK".to_vec()));

		// NetBT name resolution & RFC 1001 encoding
		net.netbt.register_name("FILESRV", 0x20, [10, 0, 2, 20]);
		assert_eq!(net.netbt.resolve_name("filesrv", 0x20), Some([10, 0, 2, 20]));
		let encoded = NetbtDriver::rfc1001_encode("A", 0x00);
		assert_eq!(&encoded[0..2], b"EB"); // 'A' = 0x41 -> 'A'+4='E', 'A'+1='B'

		// MUP + RDBSS + MRxSMB UNC open/read/write
		net.rdbss_mrxsmb
			.seed_remote_file(r"\filesrv\public\hello.txt", b"hello smb");
		let (redir, fid) = net
			.open_unc_file(r"\Device\Mup\filesrv\public\hello.txt", false)
			.unwrap();
		assert_eq!(redir, r"\Device\LanmanRedirector");
		assert_eq!(net.rdbss_mrxsmb.smb_read(fid, 0, 32), Ok(b"hello smb".to_vec()));
		assert_eq!(net.rdbss_mrxsmb.smb_write(fid, 6, b"vibe"), Ok(4));
		assert_eq!(net.rdbss_mrxsmb.smb_read(fid, 0, 32), Ok(b"hello vibe".to_vec()));
		assert_eq!(net.rdbss_mrxsmb.smb_close(fid), STATUS_SUCCESS);
	}

	#[test]
	fn ksecdd_and_cng_random_encrypt_sha256_and_hmac() {
		let mut sec = KsecCngDrivers::new();

		// IOCTL_KSEC_RANDOM_FILL_BUFFER produces distinct non-zero random blocks
		let mut r1 = [0u8; 32];
		let mut r2 = [0u8; 32];
		assert_eq!(sec.ksec_ioctl(IOCTL_KSEC_RANDOM_FILL_BUFFER, &mut r1), STATUS_SUCCESS);
		assert_eq!(sec.ksec_ioctl(IOCTL_KSEC_RANDOM_FILL_BUFFER, &mut r2), STATUS_SUCCESS);
		assert_ne!(r1, [0u8; 32]);
		assert_ne!(r1, r2);

		// IOCTL_KSEC_ENCRYPT_MEMORY / DECRYPT_MEMORY roundtrip
		let mut secret = *b"0123456789ABCDEF";
		let original = secret;
		assert_eq!(sec.ksec_ioctl(IOCTL_KSEC_ENCRYPT_MEMORY, &mut secret), STATUS_SUCCESS);
		assert_ne!(secret, original);
		assert_eq!(sec.ksec_ioctl(IOCTL_KSEC_DECRYPT_MEMORY, &mut secret), STATUS_SUCCESS);
		assert_eq!(secret, original);

		// FIPS 180-4 SHA-256("abc")
		let digest = sec.cng.hash_sha256(b"abc");
		let expected_abc: [u8; 32] = [
			0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d, 0xae,
			0x22, 0x23, 0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10, 0xff, 0x61,
			0xf2, 0x00, 0x15, 0xad,
		];
		assert_eq!(digest, expected_abc);

		// RFC 4231 Test Case 2 HMAC-SHA256("Jefe", "what do ya want for nothing?")
		let mac = sec.cng.hmac_sha256(b"Jefe", b"what do ya want for nothing?");
		let expected_mac: [u8; 32] = [
			0x5b, 0xdc, 0xc1, 0x46, 0xbf, 0x60, 0x75, 0x4e, 0x6a, 0x04, 0x24, 0x26, 0x08, 0x95,
			0x75, 0xc7, 0x5a, 0x00, 0x3f, 0x08, 0x9d, 0x27, 0x39, 0x83, 0x9d, 0xec, 0x58, 0xb9,
			0x64, 0xec, 0x38, 0x43,
		];
		assert_eq!(mac, expected_mac);
	}

	#[test]
	fn ks_filter_graph_and_swenum_demand_load_lifecycle() {
		let mut kss = KsSwenumDrivers::new();

		// ks.sys audio render filter graph
		let src_f = kss.ks.create_filter("SysAudioMixer");
		let dst_f = kss.ks.create_filter("HdaRender");
		assert_eq!(kss.ks.add_pin(src_f, 0, KsDataFlow::Output, "AUDIO"), STATUS_SUCCESS);
		assert_eq!(kss.ks.add_pin(dst_f, 0, KsDataFlow::Input, "AUDIO"), STATUS_SUCCESS);
		assert_eq!(kss.ks.connect_pins(src_f, 0, dst_f, 0), STATUS_SUCCESS);
		assert_eq!(kss.ks.set_pin_state(src_f, 0, KsState::Run), STATUS_SUCCESS);
		assert_eq!(kss.ks.set_pin_state(dst_f, 0, KsState::Run), STATUS_SUCCESS);
		assert_eq!(kss.ks.push_frame(src_f, 0, vec![1, 2, 3, 4]), STATUS_SUCCESS);
		assert_eq!(kss.ks.pull_frame(dst_f, 0), Some(vec![1, 2, 3, 4]));

		// swenum.sys demand-load PnP software device enumerator
		let guid = "{A7C7A5B0-5AF3-11D1-9CED-00A024BF0407}";
		assert_eq!(kss.swenum.install_interface(guid, "SysAudio"), STATUS_SUCCESS);
		assert!(!kss.swenum.devices[0].loaded);
		let pdo = kss.swenum.reference_device(guid, "SysAudio").unwrap();
		assert!(pdo.contains("SysAudio"));
		assert!(kss.swenum.devices[0].loaded);
		assert_eq!(kss.swenum.devices[0].ref_count, 1);
		assert_eq!(kss.swenum.dereference_device(guid, "SysAudio"), STATUS_SUCCESS);
		assert!(!kss.swenum.devices[0].loaded);
	}
}
