//! NT Kernel Storage, Volume, USB & Audio Drivers (`#![no_std]` + `alloc`):
//! - `storport_disk`: `storport.sys`, `storahci.sys`, `disk.sys`, `classpnp.sys`
//!   (SCSI SRB/CDB, 32-slot AHCI NCQ command queue, FIS tag tracking, bounce-free
//!   scatter-gather I/O, MBR/GPT partition parser, and disk/storage IOCTLs).
//! - `volsnap_clfs`: `volsnap.sys` (Volume Shadow Copy COW snapshots) and `clfs.sys`
//!   (Common Log File System monotonic `CLFS_LSN`, sector checksums, and crash-recovery
//!   replay).
//! - `usb_hdaudio`: `usbxhci.sys`, `usbhub3.sys` (root hub ports, USB descriptor
//!   enumeration, address assignment, URB submission, hotplug attach/detach), and
//!   `hdaudio.sys` (HDA codec verb dispatcher, widget graph, and DMA PCM ring buffer).

extern crate alloc;

pub mod storport_disk;
pub mod usb_hdaudio;
pub mod volsnap_clfs;

use core::fmt;

pub use storport_disk::{
	build_mbr_sector, crc32_ieee, parse_gpt_entries, parse_gpt_header, parse_mbr,
	write_gpt_layout, AhciCommandSlot, AhciPortRegisters, Cdb, DiskClassDriver, DiskGeometryEx,
	DiskIdentity, DiskIoctlResponse, FisType, GptHeader, GptPartitionEntry, MbrPartitionEntry,
	PartitionInformationEx, PartitionStyle, ScsiStatus, SenseData, SenseKey, Srb, SrbFunction,
	SrbStatus, StorPortMiniport, StorageAdapterDescriptor, StorageDeviceDescriptor,
	StoragePropertyId, AHCI_MAX_NCQ_SLOTS, BUS_TYPE_ATA, BUS_TYPE_NVME, BUS_TYPE_SATA,
	BUS_TYPE_SCSI, BUS_TYPE_UNKNOWN, BUS_TYPE_USB, DEFAULT_SECTOR_SIZE, GPT_HEADER_MIN_SIZE,
	GPT_SIGNATURE, IOCTL_DISK_GET_DRIVE_GEOMETRY_EX, IOCTL_DISK_GET_PARTITION_INFO_EX,
	IOCTL_STORAGE_QUERY_PROPERTY, MBR_PARTITION_TABLE_OFFSET, MBR_SIGNATURE,
	MBR_TYPE_GPT_PROTECTIVE, MEDIA_TYPE_FIXED, SCSI_OP_INQUIRY, SCSI_OP_MODE_SENSE_10,
	SCSI_OP_MODE_SENSE_6, SCSI_OP_READ_10, SCSI_OP_READ_16, SCSI_OP_SERVICE_ACTION_IN_16,
	SCSI_OP_SYNCHRONIZE_CACHE_10, SCSI_OP_TEST_UNIT_READY, SCSI_OP_WRITE_10, SCSI_OP_WRITE_16,
	SCSI_SA_READ_CAPACITY_16, SRB_FLAGS_DATA_IN, SRB_FLAGS_DATA_OUT, SRB_FLAGS_NO_DATA_TRANSFER,
	SRB_FLAGS_QUEUE_ACTION_ENABLE,
};
pub use usb_hdaudio::{
	EnumeratedUsbDevice, HdAudioDriver, HdaAmpState, HdaBdlEntry, HdaCodec, HdaDmaStream,
	HdaStreamFormat, HdaStreamState, HdaVerb, HdaWidget, HdaWidgetType, HotplugEvent, Urb,
	UrbDirection, UrbStatus, UrbTransferType, UsbConfigDescriptor, UsbDeviceDescriptor,
	UsbDeviceModel, UsbEndpointDescriptor, UsbHubDriver, UsbInterfaceDescriptor, UsbSetupPacket,
	UsbSpeed, XhciController, XhciPortState, XhciSlot, XhciSlotState, HDA_PARAM_AMP_OUT_CAPS,
	HDA_PARAM_AUDIO_WIDGET_CAPS, HDA_PARAM_CONN_LIST_LEN, HDA_PARAM_FUNC_GROUP_TYPE,
	HDA_PARAM_PCM_SIZE_RATE, HDA_PARAM_PIN_CAPS, HDA_PARAM_REVISION_ID,
	HDA_PARAM_SUB_NODE_COUNT, HDA_PARAM_VENDOR_ID, HDA_VERB_GET_AMP_GAIN_MUTE,
	HDA_VERB_GET_CHANNEL_STREAM_ID, HDA_VERB_GET_CONN_LIST_ENTRY, HDA_VERB_GET_CONN_SELECT,
	HDA_VERB_GET_PARAMETER, HDA_VERB_GET_PIN_WIDGET_CTRL, HDA_VERB_GET_STREAM_FORMAT,
	HDA_VERB_SET_AMP_GAIN_MUTE, HDA_VERB_SET_CHANNEL_STREAM_ID, HDA_VERB_SET_CONN_SELECT,
	HDA_VERB_SET_PIN_WIDGET_CTRL, HDA_VERB_SET_STREAM_FORMAT, USB_DESC_TYPE_CONFIGURATION,
	USB_DESC_TYPE_DEVICE, USB_DESC_TYPE_ENDPOINT, USB_DESC_TYPE_INTERFACE, USB_DESC_TYPE_STRING,
	USB_EP_TYPE_BULK, USB_EP_TYPE_CONTROL, USB_EP_TYPE_INTERRUPT, USB_EP_TYPE_ISOCHRONOUS,
	USB_REQ_GET_CONFIGURATION, USB_REQ_GET_DESCRIPTOR, USB_REQ_GET_STATUS, USB_REQ_SET_ADDRESS,
	USB_REQ_SET_CONFIGURATION,
};
pub use volsnap_clfs::{
	ClfsLog, ClfsLsn, ClfsRecord, ClfsRecordType, ClfsReplayIter, ShadowCopyId, ShadowCopyInfo,
	VolSnapDriver, CLFS_BLOCK_MAGIC, CLFS_DEFAULT_BLOCK_SIZE, CLFS_SECTOR_SIZE,
};

/// Common error type shared across storage, volume, USB, and HD Audio kernel drivers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorageUsbError {
	InvalidParameter,
	BufferTooSmall,
	NotFound,
	AlreadyExists,
	DeviceNotReady,
	IoDeviceError,
	NoMedia,
	QueueFull,
	InvalidLba,
	InvalidPartitionTable,
	CorruptLog,
	LogFull,
	InvalidLsn,
	NoSuchDevice,
	Stalled,
	PortNotConnected,
	Unsupported,
	ReadOnly,
}

impl StorageUsbError {
	/// Maps this driver error to its canonical Windows NTSTATUS code.
	pub const fn to_ntstatus(self) -> u32 {
		match self {
			Self::InvalidParameter => 0xC000_000D,      // STATUS_INVALID_PARAMETER
			Self::BufferTooSmall => 0xC000_0023,        // STATUS_BUFFER_TOO_SMALL
			Self::NotFound => 0xC000_0034,              // STATUS_OBJECT_NAME_NOT_FOUND
			Self::AlreadyExists => 0xC000_0035,         // STATUS_OBJECT_NAME_COLLISION
			Self::DeviceNotReady => 0xC000_00A3,        // STATUS_DEVICE_NOT_READY
			Self::IoDeviceError => 0xC000_0185,         // STATUS_IO_DEVICE_ERROR
			Self::NoMedia => 0xC000_0013,               // STATUS_NO_MEDIA_IN_DEVICE
			Self::QueueFull => 0xC000_009A,             // STATUS_INSUFFICIENT_RESOURCES
			Self::InvalidLba => 0xC000_000D,            // STATUS_INVALID_PARAMETER
			Self::InvalidPartitionTable => 0xC000_0102, // STATUS_FILE_CORRUPT_ERROR
			Self::CorruptLog => 0xC01A_0005,            // STATUS_LOG_CORRUPTION_DETECTED
			Self::LogFull => 0xC01A_001D,               // STATUS_LOG_FULL
			Self::InvalidLsn => 0xC01A_0003,            // STATUS_LOG_INVALID_RANGE
			Self::NoSuchDevice => 0xC000_000E,          // STATUS_NO_SUCH_DEVICE
			Self::Stalled => 0xC000_0001,               // STATUS_UNSUCCESSFUL
			Self::PortNotConnected => 0xC000_000E,      // STATUS_NO_SUCH_DEVICE
			Self::Unsupported => 0xC000_00BB,           // STATUS_NOT_SUPPORTED
			Self::ReadOnly => 0xC000_00A2,              // STATUS_MEDIA_WRITE_PROTECTED
		}
	}
}

impl fmt::Display for StorageUsbError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		write!(f, "{:?} (NTSTATUS 0x{:08X})", self, self.to_ntstatus())
	}
}

#[cfg(test)]
mod tests {
	use alloc::string::String;
	use alloc::vec;
	use alloc::vec::Vec;

	use super::*;

	#[test]
	fn end_to_end_storage_vss_clfs_usb_hdaudio_stack() {
		// 1. Provision an AHCI disk, write a GPT partition table, and query via DiskClassDriver.
		let mut mp = StorPortMiniport::new(512, 256).unwrap();
		let part_guid = [0x10u8; 16];
		let type_guid = [0x20u8; 16];
		write_gpt_layout(
			&mut mp,
			[0x99u8; 16],
			&[GptPartitionEntry {
				partition_number: 1,
				type_guid,
				unique_guid: part_guid,
				starting_lba: 64,
				ending_lba: 191,
				attributes: 0,
				name: String::from("SystemVolume"),
			}],
		)
		.unwrap();

		// Write payload into partition 1 via READ/WRITE/SYNCHRONIZE_CACHE.
		let mut sector_payload = vec![0x5Au8; 512];
		let mut w_srb = Srb::new_scsi(
			Cdb::Write10 { lba: 64, transfer_blocks: 1 },
			SRB_FLAGS_DATA_OUT,
			512,
		);
		mp.execute_srb(&mut w_srb, &mut sector_payload).unwrap();
		let mut sync_srb = Srb::new_scsi(
			Cdb::SynchronizeCache { lba: 64, block_count: 1, immediate: false },
			SRB_FLAGS_NO_DATA_TRANSFER,
			0,
		);
		mp.execute_srb(&mut sync_srb, &mut []).unwrap();
		assert_eq!(mp.flushes_completed(), 1);

		let mut disk = DiskClassDriver::new(mp).unwrap();
		assert_eq!(disk.partition_style(), PartitionStyle::Gpt);
		let pinfo = disk
			.device_io_control(IOCTL_DISK_GET_PARTITION_INFO_EX, Some(1), None)
			.unwrap();
		let (part_start_off, part_len) = match pinfo {
			DiskIoctlResponse::PartitionInfoEx(p) => (p.starting_offset as usize, p.partition_length as usize),
			_ => panic!("expected PartitionInfoEx"),
		};

		// 2. Mount partition bytes under volsnap.sys and log mutations in clfs.sys.
		let part_slice = disk.miniport().backing()[part_start_off..part_start_off + part_len].to_vec();
		let mut volsnap = VolSnapDriver::from_live_data(512, part_slice).unwrap();
		let mut clfs = ClfsLog::new(CLFS_DEFAULT_BLOCK_SIZE, 2, 4).unwrap();

		let snap_id = volsnap.create_shadow_copy([0xABu8; 16], 1);
		let lsn1 = clfs
			.append_record(ClfsRecordType::Restart, ClfsLsn::NULL, ClfsLsn::NULL, b"VSS-SNAP-1")
			.unwrap();

		let new_sector = [0xA5u8; 512];
		volsnap.write_live_sector(0, &new_sector).unwrap();
		let lsn2 = clfs
			.append_record(ClfsRecordType::Data, lsn1, lsn1, b"LBA0-OVERWRITE")
			.unwrap();

		// Shadow copy still sees original 0x5A while live sees 0xA5.
		let mut check = [0u8; 512];
		volsnap.read_snapshot_sector(snap_id, 0, &mut check).unwrap();
		assert!(check.iter().all(|&b| b == 0x5A));
		volsnap.read_live_sector(0, &mut check).unwrap();
		assert!(check.iter().all(|&b| b == 0xA5));

		let replayed: Vec<ClfsRecord> = clfs
			.replay_from(lsn1)
			.collect::<Result<Vec<_>, _>>()
			.unwrap();
		assert_eq!(replayed.len(), 2);
		assert_eq!(replayed[1].lsn, lsn2);

		// 3. Hotplug a USB audio/HID peripheral on xHCI root hub and enumerate via usbhub3.
		let mut xhci = XhciController::new(2).unwrap();
		let mut hub = UsbHubDriver::new();
		let dev = UsbDeviceModel::new(
			UsbSpeed::HighSpeed,
			UsbDeviceDescriptor {
				bcd_usb: 0x0200,
				device_class: 0x00,
				device_subclass: 0x00,
				device_protocol: 0x00,
				max_packet_size0: 64,
				id_vendor: 0x045E,
				id_product: 0x0040,
				bcd_device: 0x0100,
				i_manufacturer: 0,
				i_product: 0,
				i_serial_number: 0,
				num_configurations: 1,
			},
			vec![UsbConfigDescriptor {
				configuration_value: 1,
				attributes: 0x80,
				max_power: 50,
				interfaces: vec![UsbInterfaceDescriptor {
					interface_number: 0,
					alternate_setting: 0,
					interface_class: 0x03,
					interface_subclass: 0x01,
					interface_protocol: 0x02,
					endpoints: vec![UsbEndpointDescriptor {
						endpoint_address: 0x81,
						attributes: USB_EP_TYPE_INTERRUPT,
						max_packet_size: 8,
						interval: 10,
					}],
				}],
			}],
		);
		xhci.attach_device(1, dev).unwrap();
		let ev = hub.poll_hotplug_events(&mut xhci);
		assert_eq!(ev.len(), 1);
		assert!(hub.device_on_port(1).is_some());

		// 4. Configure HDA codec DAC -> Pin Complex and stream PCM audio.
		let mut hda = HdAudioDriver::new();
		hda.attach_codec(HdaCodec::default_stereo(0));
		let fmt = HdaStreamFormat::pcm_48khz_16bit_stereo();
		let route = hda.configure_playback_route(0, 0x02, 0x14, 2, fmt).unwrap();
		assert_eq!(route, vec![0x02, 0x14]);
		hda.create_stream(2, fmt, 2048, 2).unwrap();
		let st = hda.stream_mut(2).unwrap();
		assert_eq!(st.write_pcm(&[0x12u8; 1024]), 1024);
		st.start();
		assert_eq!(st.advance_dma(1024, None).unwrap(), 1024);
		assert_eq!(st.ioc_interrupts(), 1);
	}
}
