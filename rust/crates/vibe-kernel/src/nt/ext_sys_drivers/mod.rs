//! Wave 140: Next 25 Most-Loaded NT Kernel `.sys` Drivers (`#![no_std]` + `alloc`):
//!
//! 1. `bus_hid_input`:
//!    - `acpi.sys`, `pci.sys`, `wdf01000.sys`, `wmilib.sys` (`AcpiPciBusDrivers`)
//!    - `i8042prt.sys`, `kbdclass.sys`, `mouclass.sys`, `usbuhci.sys`, `usbport.sys`,
//!      `usbhub.sys`, `hidusb.sys`, `hidclass.sys`, `hidparse.sys`, `mouhid.sys`,
//!      `kbdhid.sys` (`InputUsbHidStack`)
//! 2. `fs_class_ras`:
//!    - `classpnp.sys`, `disk.sys`, `cdrom.sys`, `fltmgr.sys`, `ntfs.sys`, `fastfat.sys`,
//!      `cdfs.sys` (`StorageClassFsDrivers`)
//!    - `ndproxy.sys`, `rasl2tp.sys`, `rassstp.sys` (`RasDrivers`)

extern crate alloc;

pub mod bus_hid_input;
pub mod fs_class_ras;

use alloc::vec;
use alloc::vec::Vec;

pub use bus_hid_input::{
	AcpiDriver, AcpiNamespaceNode, AcpiPciBusDrivers, AcpiPowerState, AcpiPowerTransition,
	DevicePowerState, HidCollection, HidInputField, HidPreparsedData, HidUsbClassParseStack,
	I8042PrtDriver, InputUsbHidStack, KbdClassDriver, KbdHidDriver, KeyboardInputData,
	MouClassDriver, MouHidDriver, MouseInputData, PciAddress, PciBusDriver, PciDeviceConfig,
	UrbFunction, UsbDeviceDescriptor, UsbHubPort, UsbSpeed, UsbUhciPortHubStack, WdfDeviceObject,
	WdfDriverObject, WdfFrameworkDriver, WdfIoQueue, WdfIoQueueDispatchType, WdfRequest,
	WdfRequestType, WmiGuidBlock, WmiLibDriver, ACPI_STA_ALL_OK, HID_USAGE_GENERIC_KEYBOARD,
	HID_USAGE_GENERIC_MOUSE, HID_USAGE_GENERIC_POINTER, HID_USAGE_GENERIC_WHEEL,
	HID_USAGE_GENERIC_X, HID_USAGE_GENERIC_Y, HID_USAGE_PAGE_BUTTON,
	HID_USAGE_PAGE_GENERIC_DESKTOP, HID_USAGE_PAGE_KEYBOARD, IRP_MN_CHANGE_SINGLE_INSTANCE,
	IRP_MN_DISABLE_EVENTS, IRP_MN_ENABLE_EVENTS, IRP_MN_QUERY_ALL_DATA,
	IRP_MN_QUERY_SINGLE_INSTANCE, IRP_MN_REGINFO, KEY_BREAK, KEY_E0, KEY_E1, KEY_MAKE,
	MOUSE_LEFT_BUTTON_DOWN, MOUSE_LEFT_BUTTON_UP, MOUSE_MIDDLE_BUTTON_DOWN,
	MOUSE_MIDDLE_BUTTON_UP, MOUSE_MOVE_ABSOLUTE, MOUSE_MOVE_RELATIVE, MOUSE_RIGHT_BUTTON_DOWN,
	MOUSE_RIGHT_BUTTON_UP, MOUSE_VIRTUAL_DESKTOP, MOUSE_WHEEL, PCI_VENDOR_INTEL, PCI_VENDOR_VBOX,
};
pub use fs_class_ras::{
	CdfsDriver, CdromDriver, CdromTocTrack, ClassPnpDriver, DiskDriver, DiskGeometry, FatDirEntry,
	FastFatDriver, FltCallbackData, FltFilterAction, FltMgrDriver, FltPostOpStatus, FltPreOpStatus,
	Iso9660DirRecord, L2tpTunnel, L2tpTunnelState, MftRecord, MinifilterInstance, NdProxyCallState,
	NdProxyDriver, NdProxyVc, NtfsDataStream, NtfsDriver, RasDrivers, RasL2tpDriver, RasSstpDriver,
	ScsiRequestBlock, SstpSession, SstpSessionState, StorageClassFsDrivers, CDROM_SECTOR_SIZE,
	FAT32_BAD, FAT32_EOC, FAT32_FREE, IOCTL_CDROM_GET_DRIVE_GEOMETRY, IOCTL_CDROM_READ_TOC,
	IOCTL_DISK_GET_DRIVE_GEOMETRY, IOCTL_DISK_GET_LENGTH_INFO, IOCTL_STORAGE_CHECK_VERIFY,
	IOCTL_STORAGE_QUERY_PROPERTY, IRP_MJ_CREATE, IRP_MJ_READ, IRP_MJ_SET_INFORMATION, IRP_MJ_WRITE,
	MFT_FLAG_DIRECTORY, MFT_FLAG_IN_USE, SENSE_HARDWARE_ERROR, SENSE_ILLEGAL_REQUEST,
	SENSE_MEDIUM_ERROR, SENSE_NOT_READY, SENSE_NO_SENSE, SENSE_UNIT_ATTENTION,
	SSTP_MSG_CALL_CONNECTED, SSTP_MSG_CALL_CONNECT_ACK, SSTP_MSG_CALL_CONNECT_REQUEST,
	SSTP_MSG_CALL_DISCONNECT, SSTP_VERSION_1_0,
};

pub const EXT_SYS_DRIVER_COUNT: usize = 25;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtDriverCategory {
	BusPowerWdfWmi,
	InputUsbHid,
	StorageClass,
	FileSystemFilter,
	RasTunnel,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtSysDriverDescriptor {
	pub image_name: &'static str,
	pub driver_path: &'static str,
	pub device_path: &'static str,
	pub category: ExtDriverCategory,
	pub loaded: bool,
	pub load_order: u32,
}

/// Central registry holding all 25 extended NT kernel `.sys` drivers and their live state.
#[derive(Debug, Clone)]
pub struct ExtSysDriversRegistry {
	pub drivers: Vec<ExtSysDriverDescriptor>,
	pub bus_power_wdf_wmi: AcpiPciBusDrivers,
	pub input_usb_hid: InputUsbHidStack,
	pub storage_fs: StorageClassFsDrivers,
	pub ras: RasDrivers,
}

impl Default for ExtSysDriversRegistry {
	fn default() -> Self {
		Self::new()
	}
}

impl ExtSysDriversRegistry {
	pub fn new() -> Self {
		let specs: [(&'static str, &'static str, &'static str, ExtDriverCategory);
			EXT_SYS_DRIVER_COUNT] = [
			// Bus, Power, KMDF, WMI (4)
			("acpi.sys", AcpiDriver::DRIVER_PATH, AcpiDriver::DEVICE_PATH, ExtDriverCategory::BusPowerWdfWmi),
			("pci.sys", PciBusDriver::DRIVER_PATH, PciBusDriver::DEVICE_PATH, ExtDriverCategory::BusPowerWdfWmi),
			("wdf01000.sys", WdfFrameworkDriver::DRIVER_PATH, WdfFrameworkDriver::DEVICE_PATH, ExtDriverCategory::BusPowerWdfWmi),
			("wmilib.sys", WmiLibDriver::DRIVER_PATH, WmiLibDriver::DEVICE_PATH, ExtDriverCategory::BusPowerWdfWmi),
			// Input, PS/2, USB, HID (11)
			("i8042prt.sys", I8042PrtDriver::DRIVER_PATH, I8042PrtDriver::DEVICE_PATH, ExtDriverCategory::InputUsbHid),
			("kbdclass.sys", KbdClassDriver::DRIVER_PATH, KbdClassDriver::DEVICE_PATH, ExtDriverCategory::InputUsbHid),
			("mouclass.sys", MouClassDriver::DRIVER_PATH, MouClassDriver::DEVICE_PATH, ExtDriverCategory::InputUsbHid),
			("usbuhci.sys", UsbUhciPortHubStack::UHCI_DRIVER, r"\Device\USBFDO-0", ExtDriverCategory::InputUsbHid),
			("usbport.sys", UsbUhciPortHubStack::PORT_DRIVER, r"\Device\USBFDO-0", ExtDriverCategory::InputUsbHid),
			("usbhub.sys", UsbUhciPortHubStack::HUB_DRIVER, UsbUhciPortHubStack::ROOT_HUB_DEVICE, ExtDriverCategory::InputUsbHid),
			("hidusb.sys", HidUsbClassParseStack::HIDUSB_DRIVER, r"\Device\00000030", ExtDriverCategory::InputUsbHid),
			("hidclass.sys", HidUsbClassParseStack::HIDCLASS_DRIVER, r"\Device\HIDClass0", ExtDriverCategory::InputUsbHid),
			("hidparse.sys", HidUsbClassParseStack::HIDPARSE_DRIVER, r"\Device\HidParse", ExtDriverCategory::InputUsbHid),
			("mouhid.sys", MouHidDriver::DRIVER_PATH, MouHidDriver::DEVICE_PATH, ExtDriverCategory::InputUsbHid),
			("kbdhid.sys", KbdHidDriver::DRIVER_PATH, KbdHidDriver::DEVICE_PATH, ExtDriverCategory::InputUsbHid),
			// Storage Class (3)
			("classpnp.sys", ClassPnpDriver::DRIVER_PATH, ClassPnpDriver::DEVICE_PATH, ExtDriverCategory::StorageClass),
			("disk.sys", DiskDriver::DRIVER_PATH, DiskDriver::DEVICE_PATH, ExtDriverCategory::StorageClass),
			("cdrom.sys", CdromDriver::DRIVER_PATH, CdromDriver::DEVICE_PATH, ExtDriverCategory::StorageClass),
			// Filter Manager & Filesystems (4)
			("fltmgr.sys", FltMgrDriver::DRIVER_PATH, FltMgrDriver::DEVICE_PATH, ExtDriverCategory::FileSystemFilter),
			("ntfs.sys", NtfsDriver::DRIVER_PATH, NtfsDriver::DEVICE_PATH, ExtDriverCategory::FileSystemFilter),
			("fastfat.sys", FastFatDriver::DRIVER_PATH, FastFatDriver::DEVICE_PATH, ExtDriverCategory::FileSystemFilter),
			("cdfs.sys", CdfsDriver::DRIVER_PATH, CdfsDriver::DEVICE_PATH, ExtDriverCategory::FileSystemFilter),
			// RAS & WAN Tunneling (3)
			("ndproxy.sys", NdProxyDriver::DRIVER_PATH, NdProxyDriver::DEVICE_PATH, ExtDriverCategory::RasTunnel),
			("rasl2tp.sys", RasL2tpDriver::DRIVER_PATH, RasL2tpDriver::DEVICE_PATH, ExtDriverCategory::RasTunnel),
			("rassstp.sys", RasSstpDriver::DRIVER_PATH, RasSstpDriver::DEVICE_PATH, ExtDriverCategory::RasTunnel),
		];

		let mut drivers = Vec::with_capacity(EXT_SYS_DRIVER_COUNT);
		for (idx, (image_name, driver_path, device_path, category)) in specs.into_iter().enumerate() {
			drivers.push(ExtSysDriverDescriptor {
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
			bus_power_wdf_wmi: AcpiPciBusDrivers::new(),
			input_usb_hid: InputUsbHidStack::new(),
			storage_fs: StorageClassFsDrivers::new(),
			ras: RasDrivers::new(),
		}
	}

	pub fn find_driver(&self, image_name: &str) -> Option<&ExtSysDriverDescriptor> {
		self.drivers
			.iter()
			.find(|d| d.image_name.eq_ignore_ascii_case(image_name))
	}

	pub fn loaded_count(&self) -> usize {
		self.drivers.iter().filter(|d| d.loaded).count()
	}

	pub fn drivers_in_category(&self, cat: ExtDriverCategory) -> Vec<&'static str> {
		let mut out = vec![];
		for d in &self.drivers {
			if d.category == cat {
				out.push(d.image_name);
			}
		}
		out
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::collections::BTreeSet;
	use alloc::string::String;
	use alloc::vec;
	use crate::nt::status::{STATUS_ACCESS_DENIED, STATUS_NOT_SUPPORTED, STATUS_SUCCESS};

	#[test]
	fn registry_registers_all_25_unique_drivers() {
		let reg = ExtSysDriversRegistry::new();
		assert_eq!(reg.drivers.len(), EXT_SYS_DRIVER_COUNT);
		assert_eq!(reg.loaded_count(), 25);

		let expected = [
			"acpi.sys", "pci.sys", "i8042prt.sys", "kbdclass.sys", "mouclass.sys",
			"usbhub.sys", "usbuhci.sys", "usbport.sys", "hidusb.sys", "hidclass.sys",
			"hidparse.sys", "mouhid.sys", "kbdhid.sys", "cdrom.sys", "disk.sys",
			"classpnp.sys", "fltmgr.sys", "ntfs.sys", "fastfat.sys", "cdfs.sys",
			"ndproxy.sys", "rasl2tp.sys", "rassstp.sys", "wdf01000.sys", "wmilib.sys",
		];
		let mut seen = BTreeSet::new();
		for name in expected {
			let d = reg.find_driver(name).expect("driver must be registered");
			assert!(d.loaded);
			assert!(seen.insert(d.image_name));
		}
		assert_eq!(seen.len(), 25);
	}

	#[test]
	fn acpi_power_states_and_pci_ven_8086_80ee_enumeration() {
		let mut bus = AcpiPciBusDrivers::new();
		assert_eq!(bus.acpi.system_state, AcpiPowerState::S0);
		assert_eq!(bus.acpi.evaluate_integer(r"\_SB.PCI0", "_STA"), Ok(ACPI_STA_ALL_OK as u64));
		assert_eq!(bus.acpi.transition_system_state(AcpiPowerState::S2, 0), STATUS_NOT_SUPPORTED);
		assert_eq!(bus.acpi.transition_system_state(AcpiPowerState::S3, 0), STATUS_SUCCESS);
		assert_eq!(bus.acpi.system_state, AcpiPowerState::S3);
		assert_eq!(
			bus.acpi.namespace.get(r"\_SB.PCI0").unwrap().power_state,
			DevicePowerState::D3Hot
		);
		assert_eq!(bus.acpi.transition_system_state(AcpiPowerState::S0, 0x100), STATUS_SUCCESS);
		assert!(bus.acpi.raise_sci(0x0100));
		assert_eq!(bus.acpi.sci_count, 1);

		let intel = bus.pci.enumerate_vendor(PCI_VENDOR_INTEL);
		let vbox = bus.pci.enumerate_vendor(PCI_VENDOR_VBOX);
		assert!(intel.len() >= 4);
		assert_eq!(vbox.len(), 2);

		let vga_addr = PciAddress { bus: 0, device: 2, function: 0 };
		let id_reg = bus.pci.read_config_u32(vga_addr, 0x00);
		assert_eq!(id_reg & 0xFFFF, PCI_VENDOR_VBOX as u32);
		assert_eq!(id_reg >> 16, 0xBEEF);

		// BAR sizing probe (write 0xFFFF_FFFF to BAR0 -> returns size mask)
		assert_eq!(bus.pci.write_config_u32(vga_addr, 0x10, 0xFFFF_FFFF), STATUS_SUCCESS);
		let bar0_mask = bus.pci.read_config_u32(vga_addr, 0x10);
		assert_eq!(bar0_mask, !(16 * 1024 * 1024 - 1));
	}

	#[test]
	fn wdf01000_kmdf_and_wmilib_system_control() {
		let mut bus = AcpiPciBusDrivers::new();
		let drv_h = bus
			.wdf
			.wdf_driver_create("VibeSampleKmdf", r"\Registry\Machine\System\CurrentControlSet\Services\VibeSample")
			.unwrap();
		let dev_h = bus
			.wdf
			.wdf_device_create(drv_h, r"\Device\VibeKmdf0", Some(r"\DosDevices\VibeKmdf0"))
			.unwrap();
		let q_h = bus
			.wdf
			.wdf_io_queue_create(dev_h, WdfIoQueueDispatchType::Sequential, true, true)
			.unwrap();
		let _req_h = bus
			.wdf
			.enqueue_request(q_h, WdfRequestType::DeviceControl, 0x0022_2004, vec![1, 2, 3, 4])
			.unwrap();
		let done = bus
			.wdf
			.dispatch_next_request(q_h, |req| (STATUS_SUCCESS, req.payload.len()))
			.unwrap();
		assert!(done.completed);
		assert_eq!(done.status, STATUS_SUCCESS);
		assert_eq!(done.information, 4);

		let guid = [0x11u8; 16];
		bus.wmilib.register_guid(guid, 1, vec![0xDE, 0xAD, 0xBE, 0xEF]);
		let mut buf = Vec::new();
		assert_eq!(bus.wmilib.wmi_system_control(IRP_MN_QUERY_ALL_DATA, &guid, &mut buf), STATUS_SUCCESS);
		assert_eq!(buf, vec![0xDE, 0xAD, 0xBE, 0xEF]);
		assert_eq!(bus.wmilib.wmi_system_control(IRP_MN_ENABLE_EVENTS, &guid, &mut buf), STATUS_SUCCESS);
		assert_eq!(bus.wmilib.fire_event(&guid, vec![0x42]), STATUS_SUCCESS);
		assert_eq!(bus.wmilib.fired_events.len(), 1);
	}

	#[test]
	fn i8042prt_decodes_ps2_keyboard_and_mouse_into_class_rings() {
		let mut stack = InputUsbHidStack::new();
		// Extended Right Arrow make (0xE0, 0x4D) and break (0xE0, 0xCD)
		stack.inject_ps2_kbd_byte(0xE0);
		stack.inject_ps2_kbd_byte(0x4D);
		stack.inject_ps2_kbd_byte(0xE0);
		stack.inject_ps2_kbd_byte(0xCD);
		let kbd = stack.kbdclass.read_packets(8);
		assert_eq!(kbd.len(), 2);
		assert_eq!(kbd[0].make_code, 0x4D);
		assert_eq!(kbd[0].flags, KEY_MAKE | KEY_E0);
		assert_eq!(kbd[1].make_code, 0x4D);
		assert_eq!(kbd[1].flags, KEY_BREAK | KEY_E0);

		// 4-byte IntelliMouse packet: left button pressed, dx=+10, dy=+5 (PS/2 up -> NT -5), wheel=+1
		stack.inject_ps2_mouse_byte(0x09); // sync(0x08) | left(0x01)
		stack.inject_ps2_mouse_byte(10);
		stack.inject_ps2_mouse_byte(5);
		stack.inject_ps2_mouse_byte(1);
		let mou = stack.mouclass.read_packets(4);
		assert_eq!(mou.len(), 1);
		assert_eq!(mou[0].flags, MOUSE_MOVE_RELATIVE);
		assert_eq!(mou[0].last_x, 10);
		assert_eq!(mou[0].last_y, -5);
		assert_ne!(mou[0].button_flags & MOUSE_LEFT_BUTTON_DOWN, 0);
		assert_ne!(mou[0].button_flags & MOUSE_WHEEL, 0);
	}

	#[test]
	fn usbuhci_usbport_usbhub_attach_and_descriptor_urb() {
		let mut stack = InputUsbHidStack::new();
		let desc = UsbDeviceDescriptor {
			vendor_id: 0x0627,
			product_id: 0x0001,
			device_class: 0x00,
			device_subclass: 0x00,
			device_protocol: 0x00,
			max_packet_size0: 8,
			num_configurations: 1,
		};
		let (addr, pnp_id) = stack.usb.attach_device(1, UsbSpeed::FullSpeed, desc).unwrap();
		assert_eq!(addr, 1);
		assert_eq!(pnp_id, "USB\\VID_0627&PID_0001");

		let raw = stack.usb.submit_urb(addr, UrbFunction::GetDeviceDescriptor).unwrap();
		assert_eq!(raw.len(), 18);
		assert_eq!(u16::from_le_bytes([raw[8], raw[9]]), 0x0627);
		assert_eq!(u16::from_le_bytes([raw[10], raw[11]]), 0x0001);
		assert_eq!(stack.usb.completed_urbs, 1);
	}

	#[test]
	fn hidparse_and_mouhid_absolute_tablet_to_mouse_input_data() {
		// Standard QEMU/VibeBox USB Absolute Tablet HID Report Descriptor:
		// 3 buttons (3 bits) + 5 bits padding, X (16-bit absolute 0..32767), Y (16-bit absolute 0..32767), Wheel (8-bit relative -127..127)
		let tablet_desc: &[u8] = &[
			0x05, 0x01, // Usage Page (Generic Desktop)
			0x09, 0x02, // Usage (Mouse)
			0xA1, 0x01, // Collection (Application)
			0x09, 0x01, //   Usage (Pointer)
			0xA1, 0x00, //   Collection (Physical)
			0x05, 0x09, //     Usage Page (Button)
			0x19, 0x01, //     Usage Minimum (1)
			0x29, 0x03, //     Usage Maximum (3)
			0x15, 0x00, //     Logical Minimum (0)
			0x25, 0x01, //     Logical Maximum (1)
			0x95, 0x03, //     Report Count (3)
			0x75, 0x01, //     Report Size (1)
			0x81, 0x02, //     Input (Data, Var, Abs)
			0x95, 0x01, //     Report Count (1)
			0x75, 0x05, //     Report Size (5)
			0x81, 0x01, //     Input (Const)
			0x05, 0x01, //     Usage Page (Generic Desktop)
			0x09, 0x30, //     Usage (X)
			0x09, 0x31, //     Usage (Y)
			0x15, 0x00, //     Logical Minimum (0)
			0x26, 0xFF, 0x7F, // Logical Maximum (32767)
			0x75, 0x10, //     Report Size (16)
			0x95, 0x02, //     Report Count (2)
			0x81, 0x02, //     Input (Data, Var, Abs)
			0x09, 0x38, //     Usage (Wheel)
			0x15, 0x81, //     Logical Minimum (-127)
			0x25, 0x7F, //     Logical Maximum (127)
			0x75, 0x08, //     Report Size (8)
			0x95, 0x01, //     Report Count (1)
			0x81, 0x06, //     Input (Data, Var, Rel)
			0xC0,       //   End Collection
			0xC0,       // End Collection
		];

		let mut stack = InputUsbHidStack::new();
		let col_id = stack.hid.register_hid_device(0x0627, 0x0001, tablet_desc).unwrap();
		// Report: left button down (0x01), X = 16384 (~half), Y = 32767 (max), wheel = 0
		let mut report = [0u8; 6];
		report[0] = 0x01;
		report[1..3].copy_from_slice(&16384u16.to_le_bytes());
		report[3..5].copy_from_slice(&32767u16.to_le_bytes());
		report[5] = 0;

		assert_eq!(stack.process_hid_mouse_report(col_id, &report), STATUS_SUCCESS);
		let packets = stack.mouclass.read_packets(4);
		assert_eq!(packets.len(), 1);
		assert_eq!(packets[0].flags, MOUSE_MOVE_ABSOLUTE);
		assert_eq!(packets[0].button_flags, MOUSE_LEFT_BUTTON_DOWN);
		assert!((packets[0].last_x - 32768).abs() <= 2);
		assert_eq!(packets[0].last_y, 65535);

		// Also verify kbdhid.sys boot report (Left Shift + 'A' = HID 0x04 -> Set1 0x1E)
		let kbd_report = [0x02u8, 0x00, 0x04, 0, 0, 0, 0, 0];
		assert_eq!(stack.process_hid_kbd_report(&kbd_report), STATUS_SUCCESS);
		let kbd_pkts = stack.kbdclass.read_packets(4);
		assert_eq!(kbd_pkts.len(), 2);
		assert_eq!(kbd_pkts[0].make_code, 0x2A); // Left Shift
		assert_eq!(kbd_pkts[1].make_code, 0x1E); // 'A'
	}

	#[test]
	fn classpnp_disk_and_cdrom_storage_stack() {
		let mut storage = StorageClassFsDrivers::new();
		let srb = ScsiRequestBlock {
			cdb: [0; 16],
			cdb_length: 6,
			srb_status: 0x04,
			scsi_status: 0x02,
			sense_key: SENSE_UNIT_ATTENTION,
			data_transfer_length: 0,
		};
		let (st, should_retry) = storage.classpnp.interpret_sense_info(&srb);
		assert_eq!(st, STATUS_SUCCESS);
		assert!(should_retry);
		assert_eq!(storage.classpnp.media_change_count, 2);

		let sector_data = vec![0xABu8; 512];
		assert_eq!(storage.disk.write_sector(10, &sector_data), STATUS_SUCCESS);
		assert_eq!(storage.disk.read_sector(10).unwrap(), sector_data);
		assert!(storage.disk.geometry.total_bytes() > 0);
		assert_eq!(storage.cdrom.toc.len(), 2);
	}

	#[test]
	fn fltmgr_altitude_ordered_pre_post_irp_callback_chain() {
		let mut flt = FltMgrDriver::new();
		assert_eq!(
			flt.register_minifilter("AntiVirus", "328000", FltFilterAction::PassThroughWithPost, &[r"\Device\HarddiskVolume1"]),
			STATUS_SUCCESS
		);
		assert_eq!(
			flt.register_minifilter("ActivityMonitor", "385000.5", FltFilterAction::PassThroughWithPost, &[r"\Device\HarddiskVolume1"]),
			STATUS_SUCCESS
		);
		assert_eq!(
			flt.register_minifilter("Encryption", "141000", FltFilterAction::PassThroughNoPost, &[r"\Device\HarddiskVolume1"]),
			STATUS_SUCCESS
		);

		let mut cb = FltCallbackData {
			major_function: IRP_MJ_CREATE,
			path: String::from(r"\Windows\System32\ntoskrnl.exe"),
			io_status: STATUS_SUCCESS,
			trace: Vec::new(),
		};
		let st = flt.dispatch_irp(r"\Device\HarddiskVolume1", &mut cb, |_| STATUS_SUCCESS);
		assert_eq!(st, STATUS_SUCCESS);
		assert_eq!(
			cb.trace,
			vec![
				"PRE:ActivityMonitor",
				"PRE:AntiVirus",
				"PRE:Encryption",
				"FS:DISPATCH",
				"POST:AntiVirus",
				"POST:ActivityMonitor",
			]
		);

		// Now add a blocker at altitude 260000 and verify short-circuit skips Encryption and FS
		assert_eq!(
			flt.register_minifilter(
				"Blocker",
				"260000",
				FltFilterAction::BlockWithStatus(STATUS_ACCESS_DENIED),
				&[r"\Device\HarddiskVolume1"]
			),
			STATUS_SUCCESS
		);
		let mut cb2 = FltCallbackData {
			major_function: IRP_MJ_WRITE,
			path: String::from(r"\secret.bin"),
			io_status: STATUS_SUCCESS,
			trace: Vec::new(),
		};
		let st2 = flt.dispatch_irp(r"\Device\HarddiskVolume1", &mut cb2, |_| STATUS_SUCCESS);
		assert_eq!(st2, STATUS_ACCESS_DENIED);
		assert_eq!(
			cb2.trace,
			vec![
				"PRE:ActivityMonitor",
				"PRE:AntiVirus",
				"PRE:Blocker",
				"POST:AntiVirus",
				"POST:ActivityMonitor",
			]
		);
	}

	#[test]
	fn ntfs_mft_streams_fastfat_clusters_and_cdfs_iso9660() {
		let mut st = StorageClassFsDrivers::new();

		// 1. ntfs.sys MFT + default $DATA + Alternate Data Stream
		let rec = st.ntfs.create_file(5, "boot.ini", false).unwrap();
		assert_eq!(st.ntfs.write_stream(rec, "", b"[boot loader]\r\n"), STATUS_SUCCESS);
		assert_eq!(
			st.ntfs.write_stream(rec, "Zone.Identifier", b"[ZoneTransfer]\r\nZoneId=3"),
			STATUS_SUCCESS
		);
		let main_stream = st.ntfs.read_stream(rec, "").unwrap();
		assert!(main_stream.resident);
		assert_eq!(main_stream.data, b"[boot loader]\r\n");
		let ads = st.ntfs.read_stream(rec, "Zone.Identifier").unwrap();
		assert_eq!(ads.data, b"[ZoneTransfer]\r\nZoneId=3");

		// 2. fastfat.sys multi-cluster chain
		let payload = vec![0x55u8; 9000]; // spans 3 x 4096-byte clusters
		let chain = st.fastfat.write_file("KERNEL.BIN", &payload).unwrap();
		assert_eq!(chain.len(), 3);
		assert_eq!(st.fastfat.follow_cluster_chain(chain[0]), chain);
		assert_eq!(st.fastfat.read_file("kernel.bin").unwrap(), payload);

		// 3. cdfs.sys ISO-9660 PVD + root directory + file read
		let pvd = CdfsDriver::build_pvd_sector("VIBEOS_CD", 18, CDROM_SECTOR_SIZE as u32);
		assert_eq!(st.cdrom.load_sector(16, pvd), STATUS_SUCCESS);

		let mut root_dir = vec![0u8; CDROM_SECTOR_SIZE];
		let entry = CdfsDriver::encode_dir_record("README.TXT;1", 20, 11, false);
		root_dir[..entry.len()].copy_from_slice(&entry);
		assert_eq!(st.cdrom.load_sector(18, root_dir), STATUS_SUCCESS);

		let mut file_sec = vec![0u8; CDROM_SECTOR_SIZE];
		file_sec[..11].copy_from_slice(b"HELLO ISO96");
		assert_eq!(st.cdrom.load_sector(20, file_sec), STATUS_SUCCESS);

		assert_eq!(st.cdfs.mount(&st.cdrom), STATUS_SUCCESS);
		assert_eq!(st.cdfs.volume_id, "VIBEOS_CD");
		assert_eq!(st.cdfs.read_file_in_root(&st.cdrom, "readme.txt").unwrap(), b"HELLO ISO96");
	}

	#[test]
	fn ras_ndproxy_l2tp_and_sstp_tunnel_stack() {
		let mut ras = RasDrivers::new();
		let vc = ras.ndproxy.make_call(1, "vpn.vibeos.local").unwrap();
		assert_eq!(ras.ndproxy.vcs[&vc].state, NdProxyCallState::Connected);
		assert_eq!(ras.ndproxy.close_call(vc), STATUS_SUCCESS);

		let tun_id = ras.rasl2tp.open_tunnel(42, 7);
		let framed = ras.rasl2tp.encapsulate_ppp(tun_id, &[0xFF, 0x03, 0x00, 0x21]).unwrap();
		let (rx_tun, ppp) = ras.rasl2tp.decapsulate_ppp(&framed).unwrap();
		assert_eq!(rx_tun, 42);
		assert_eq!(ppp, vec![0xFF, 0x03, 0x00, 0x21]);

		let sess_id = ras.rassstp.start_session("vpn.vibeos.local", 443);
		assert_eq!(ras.rassstp.handle_control_msg(sess_id, SSTP_MSG_CALL_CONNECT_ACK), STATUS_SUCCESS);
		assert_eq!(ras.rassstp.handle_control_msg(sess_id, SSTP_MSG_CALL_CONNECTED), STATUS_SUCCESS);
		let sstp_pkt = ras.rassstp.frame_data_packet(sess_id, &[0x21, 0x45, 0x00]).unwrap();
		assert_eq!(sstp_pkt[0], SSTP_VERSION_1_0);
		assert_eq!(sstp_pkt[1], 0x00);
		assert_eq!(&sstp_pkt[4..], &[0x21, 0x45, 0x00]);
	}
}
