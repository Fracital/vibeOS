//! Wave 140 Part 1: Bus, Power, KMDF, WMI, PS/2, USB, and HID Input Drivers
//! (`#![no_std]` + `alloc`, zero external dependencies):
//!
//! 1. `AcpiPciBusDrivers`:
//!    - `acpi.sys` (`AcpiDriver`): ACPI namespace tree, `_STA`/`_CRS`, system power states S0..S5.
//!    - `pci.sys` (`PciBusDriver`): PCI config-space enumerator (`VEN_8086`, `VEN_80EE`).
//!    - `wdf01000.sys` (`WdfFrameworkDriver`): KMDF `WdfDriverCreate`/`WdfDeviceCreate`/`WdfIoQueueCreate`.
//!    - `wmilib.sys` (`WmiLibDriver`): `WmiSystemControl` GUID registration, queries, and events.
//! 2. `InputUsbHidStack`:
//!    - `i8042prt.sys` (`I8042PrtDriver`): PS/2 keyboard & mouse controller decoder.
//!    - `kbdclass.sys` (`KbdClassDriver`): `KEYBOARD_INPUT_DATA` ring buffer.
//!    - `mouclass.sys` (`MouClassDriver`): `MOUSE_INPUT_DATA` ring buffer.
//!    - `usbuhci.sys` + `usbport.sys` + `usbhub.sys` (`UsbUhciPortHubStack`): UHCI/URB/Hub stack.
//!    - `hidusb.sys` + `hidclass.sys` + `hidparse.sys` (`HidUsbClassParseStack`): HID descriptor parser & transport.
//!    - `mouhid.sys` (`MouHidDriver`): relative mouse and absolute USB tablet -> `MOUSE_INPUT_DATA`.
//!    - `kbdhid.sys` (`KbdHidDriver`): USB HID keyboard report -> `KEYBOARD_INPUT_DATA`.

extern crate alloc;

use alloc::collections::{BTreeMap, VecDeque};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_BUFFER_TOO_SMALL, STATUS_INSUFFICIENT_RESOURCES, STATUS_INVALID_HANDLE,
	STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND, STATUS_NOT_SUPPORTED, STATUS_NO_SUCH_DEVICE,
	STATUS_SUCCESS,
};

// ============================================================================
// 1. acpi.sys - ACPI Namespace & System Power States (S0..S5)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum AcpiPowerState {
	S0 = 0,
	S1 = 1,
	S2 = 2,
	S3 = 3,
	S4 = 4,
	S5 = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum DevicePowerState {
	D0 = 0,
	D1 = 1,
	D2 = 2,
	D3Hot = 3,
	D3Cold = 4,
}

pub const ACPI_STA_PRESENT: u32 = 0x0001;
pub const ACPI_STA_ENABLED: u32 = 0x0002;
pub const ACPI_STA_SHOW_IN_UI: u32 = 0x0004;
pub const ACPI_STA_FUNCTIONING: u32 = 0x0008;
pub const ACPI_STA_ALL_OK: u32 =
	ACPI_STA_PRESENT | ACPI_STA_ENABLED | ACPI_STA_SHOW_IN_UI | ACPI_STA_FUNCTIONING;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcpiNamespaceNode {
	pub path: String,
	pub hid: Option<String>,
	pub uid: u32,
	pub status_sta: u32,
	pub power_state: DevicePowerState,
	pub integers: BTreeMap<String, u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpiPowerTransition {
	pub from: AcpiPowerState,
	pub to: AcpiPowerState,
	pub wake_reason: u32,
}

#[derive(Debug, Clone)]
pub struct AcpiDriver {
	pub system_state: AcpiPowerState,
	pub supported_states: [bool; 6],
	pub pm1_status: u16,
	pub pm1_enable: u16,
	pub sci_count: u64,
	pub namespace: BTreeMap<String, AcpiNamespaceNode>,
	pub transition_log: Vec<AcpiPowerTransition>,
}

impl Default for AcpiDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl AcpiDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\ACPI";
	pub const DEVICE_PATH: &'static str = r"\Device\00000001";

	pub fn new() -> Self {
		let mut drv = Self {
			system_state: AcpiPowerState::S0,
			supported_states: [true, true, false, true, true, true],
			pm1_status: 0,
			pm1_enable: 0x0100, // Power button enabled
			sci_count: 0,
			namespace: BTreeMap::new(),
			transition_log: Vec::new(),
		};
		drv.add_node(r"\_SB", None, 0, ACPI_STA_ALL_OK);
		drv.add_node(r"\_SB.PCI0", Some("PNP0A03"), 0, ACPI_STA_ALL_OK);
		drv.add_node(r"\_SB.PCI0.ISA", Some("PNP0A00"), 0, ACPI_STA_ALL_OK);
		drv.add_node(r"\_SB.PWRB", Some("PNP0C0C"), 0, ACPI_STA_ALL_OK);
		drv.add_node(r"\_SB.SLPB", Some("PNP0C0E"), 0, ACPI_STA_ALL_OK);
		drv.add_node(r"\_TZ.THRM", None, 0, ACPI_STA_ALL_OK);
		let _ = drv.set_integer(r"\_TZ.THRM", "_TMP", 3002); // 27.0 C in tenths of Kelvin
		drv
	}

	pub fn add_node(&mut self, path: &str, hid: Option<&str>, uid: u32, sta: u32) {
		self.namespace.insert(
			path.to_string(),
			AcpiNamespaceNode {
				path: path.to_string(),
				hid: hid.map(|s| s.to_string()),
				uid,
				status_sta: sta,
				power_state: DevicePowerState::D0,
				integers: BTreeMap::new(),
			},
		);
	}

	pub fn set_integer(&mut self, path: &str, method: &str, val: u64) -> u32 {
		match self.namespace.get_mut(path) {
			Some(node) => {
				node.integers.insert(method.to_string(), val);
				STATUS_SUCCESS
			}
			None => STATUS_NOT_FOUND,
		}
	}

	pub fn evaluate_integer(&self, path: &str, method: &str) -> Result<u64, u32> {
		let node = self.namespace.get(path).ok_or(STATUS_NOT_FOUND)?;
		if method == "_STA" {
			return Ok(node.status_sta as u64);
		}
		if method == "_UID" {
			return Ok(node.uid as u64);
		}
		node.integers.get(method).copied().ok_or(STATUS_NOT_FOUND)
	}

	pub fn transition_system_state(&mut self, target: AcpiPowerState, wake_reason: u32) -> u32 {
		let idx = target as usize;
		if !self.supported_states[idx] {
			return STATUS_NOT_SUPPORTED;
		}
		let from = self.system_state;
		if from == AcpiPowerState::S5 && target != AcpiPowerState::S0 {
			return STATUS_INVALID_PARAMETER;
		}
		let dev_target = match target {
			AcpiPowerState::S0 => DevicePowerState::D0,
			AcpiPowerState::S1 => DevicePowerState::D1,
			AcpiPowerState::S2 => DevicePowerState::D2,
			AcpiPowerState::S3 => DevicePowerState::D3Hot,
			AcpiPowerState::S4 | AcpiPowerState::S5 => DevicePowerState::D3Cold,
		};
		for node in self.namespace.values_mut() {
			node.power_state = dev_target;
		}
		self.system_state = target;
		self.transition_log.push(AcpiPowerTransition {
			from,
			to: target,
			wake_reason,
		});
		STATUS_SUCCESS
	}

	pub fn raise_sci(&mut self, status_bits: u16) -> bool {
		self.pm1_status |= status_bits;
		if (self.pm1_status & self.pm1_enable) != 0 {
			self.sci_count += 1;
			true
		} else {
			false
		}
	}
}

// ============================================================================
// 2. pci.sys - PCI Config-Space Bus Enumerator (VEN_8086 / VEN_80EE)
// ============================================================================

pub const PCI_VENDOR_INTEL: u16 = 0x8086;
pub const PCI_VENDOR_VBOX: u16 = 0x80EE;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct PciAddress {
	pub bus: u8,
	pub device: u8,
	pub function: u8,
}

#[derive(Debug, Clone)]
pub struct PciDeviceConfig {
	pub addr: PciAddress,
	pub config: [u8; 256],
	pub bar_sizes: [u32; 6],
}

impl PciDeviceConfig {
	pub fn new(
		addr: PciAddress,
		vendor_id: u16,
		device_id: u16,
		class_code: u8,
		subclass: u8,
		prog_if: u8,
		revision: u8,
		irq_line: u8,
	) -> Self {
		let mut config = [0u8; 256];
		config[0..2].copy_from_slice(&vendor_id.to_le_bytes());
		config[2..4].copy_from_slice(&device_id.to_le_bytes());
		config[4..6].copy_from_slice(&0x0007u16.to_le_bytes()); // IO + Mem + BusMaster
		config[8] = revision;
		config[9] = prog_if;
		config[10] = subclass;
		config[11] = class_code;
		config[0x3C] = irq_line;
		config[0x3D] = if irq_line > 0 { 1 } else { 0 };
		Self {
			addr,
			config,
			bar_sizes: [0; 6],
		}
	}

	pub fn set_bar(&mut self, idx: usize, base: u32, size: u32, is_io: bool) {
		if idx >= 6 {
			return;
		}
		let val = if is_io { (base & !0x3) | 1 } else { base & !0xF };
		let off = 0x10 + idx * 4;
		self.config[off..off + 4].copy_from_slice(&val.to_le_bytes());
		self.bar_sizes[idx] = size;
	}

	pub fn vendor_id(&self) -> u16 {
		u16::from_le_bytes([self.config[0], self.config[1]])
	}

	pub fn device_id(&self) -> u16 {
		u16::from_le_bytes([self.config[2], self.config[3]])
	}

	pub fn class_code(&self) -> u8 {
		self.config[11]
	}

	pub fn subclass(&self) -> u8 {
		self.config[10]
	}

	pub fn hardware_id(&self) -> String {
		let subsys_vid = u16::from_le_bytes([self.config[0x2C], self.config[0x2D]]);
		let subsys_id = u16::from_le_bytes([self.config[0x2E], self.config[0x2F]]);
		let rev = self.config[8];
		format!(
			"PCI\\VEN_{:04X}&DEV_{:04X}&SUBSYS_{:04X}{:04X}&REV_{:02X}",
			self.vendor_id(),
			self.device_id(),
			subsys_id,
			subsys_vid,
			rev
		)
	}

	pub fn read_u32(&self, offset: u8) -> u32 {
		let off = (offset & 0xFC) as usize;
		u32::from_le_bytes([
			self.config[off],
			self.config[off + 1],
			self.config[off + 2],
			self.config[off + 3],
		])
	}

	pub fn write_u32(&mut self, offset: u8, value: u32) {
		let off = (offset & 0xFC) as usize;
		if off < 4 {
			return; // Vendor/Device ID are read-only
		}
		if (0x10..0x28).contains(&off) && value == 0xFFFF_FFFF {
			let idx = (off - 0x10) / 4;
			let sz = self.bar_sizes[idx];
			let mask = if sz == 0 {
				0
			} else {
				let is_io = (self.config[off] & 1) != 0;
				let m = !(sz.wrapping_sub(1));
				if is_io { m | 1 } else { m }
			};
			self.config[off..off + 4].copy_from_slice(&mask.to_le_bytes());
			return;
		}
		self.config[off..off + 4].copy_from_slice(&value.to_le_bytes());
	}
}

#[derive(Debug, Clone)]
pub struct PciBusDriver {
	pub devices: BTreeMap<PciAddress, PciDeviceConfig>,
}

impl Default for PciBusDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl PciBusDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\PCI";
	pub const DEVICE_PATH: &'static str = r"\Device\NTPNP_PCI0000";

	pub fn new() -> Self {
		let mut pci = Self {
			devices: BTreeMap::new(),
		};
		// Intel 440FX Host Bridge (VEN_8086&DEV_1237)
		pci.register_device(PciDeviceConfig::new(
			PciAddress { bus: 0, device: 0, function: 0 },
			PCI_VENDOR_INTEL,
			0x1237,
			0x06,
			0x00,
			0x00,
			0x02,
			0,
		));
		// Intel PIIX3 ISA Bridge (VEN_8086&DEV_7000)
		pci.register_device(PciDeviceConfig::new(
			PciAddress { bus: 0, device: 1, function: 0 },
			PCI_VENDOR_INTEL,
			0x7000,
			0x06,
			0x01,
			0x00,
			0x00,
			0,
		));
		// Intel PIIX3 IDE Controller (VEN_8086&DEV_7010)
		let mut ide = PciDeviceConfig::new(
			PciAddress { bus: 0, device: 1, function: 1 },
			PCI_VENDOR_INTEL,
			0x7010,
			0x01,
			0x01,
			0x80,
			0x00,
			14,
		);
		ide.set_bar(4, 0xC000, 16, true);
		pci.register_device(ide);
		// Intel PIIX3 UHCI USB Controller (VEN_8086&DEV_7020)
		let mut uhci = PciDeviceConfig::new(
			PciAddress { bus: 0, device: 1, function: 2 },
			PCI_VENDOR_INTEL,
			0x7020,
			0x0C,
			0x03,
			0x00,
			0x01,
			11,
		);
		uhci.set_bar(4, 0xC020, 32, true);
		pci.register_device(uhci);
		// VirtualBox/VibeBox SVGA Adapter (VEN_80EE&DEV_BEEF)
		let mut vga = PciDeviceConfig::new(
			PciAddress { bus: 0, device: 2, function: 0 },
			PCI_VENDOR_VBOX,
			0xBEEF,
			0x03,
			0x00,
			0x00,
			0x00,
			0,
		);
		vga.set_bar(0, 0xE000_0000, 16 * 1024 * 1024, false);
		pci.register_device(vga);
		// VirtualBox/VibeBox Guest Device (VEN_80EE&DEV_CAFE)
		let mut guest = PciDeviceConfig::new(
			PciAddress { bus: 0, device: 4, function: 0 },
			PCI_VENDOR_VBOX,
			0xCAFE,
			0x08,
			0x80,
			0x00,
			0x00,
			10,
		);
		guest.set_bar(0, 0xD000, 32, true);
		guest.set_bar(1, 0xF040_0000, 4 * 1024 * 1024, false);
		pci.register_device(guest);
		pci
	}

	pub fn register_device(&mut self, dev: PciDeviceConfig) {
		self.devices.insert(dev.addr, dev);
	}

	pub fn read_config_u32(&self, addr: PciAddress, offset: u8) -> u32 {
		match self.devices.get(&addr) {
			Some(dev) => dev.read_u32(offset),
			None => 0xFFFF_FFFF,
		}
	}

	pub fn write_config_u32(&mut self, addr: PciAddress, offset: u8, value: u32) -> u32 {
		match self.devices.get_mut(&addr) {
			Some(dev) => {
				dev.write_u32(offset, value);
				STATUS_SUCCESS
			}
			None => STATUS_NO_SUCH_DEVICE,
		}
	}

	pub fn enumerate_vendor(&self, vendor_id: u16) -> Vec<PciAddress> {
		self.devices
			.values()
			.filter(|d| d.vendor_id() == vendor_id)
			.map(|d| d.addr)
			.collect()
	}

	pub fn enumerate_bus(&self, bus: u8) -> Vec<String> {
		self.devices
			.values()
			.filter(|d| d.addr.bus == bus)
			.map(|d| d.hardware_id())
			.collect()
	}
}

// ============================================================================
// 3. wdf01000.sys - KMDF (WdfDriverCreate / WdfDeviceCreate / WdfIoQueueCreate)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WdfIoQueueDispatchType {
	Sequential,
	Parallel,
	Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WdfRequestType {
	Read,
	Write,
	DeviceControl,
	InternalDeviceControl,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WdfRequest {
	pub handle: u64,
	pub req_type: WdfRequestType,
	pub ioctl_code: u32,
	pub payload: Vec<u8>,
	pub completed: bool,
	pub status: u32,
	pub information: usize,
}

#[derive(Debug, Clone)]
pub struct WdfIoQueue {
	pub handle: u64,
	pub device_handle: u64,
	pub dispatch_type: WdfIoQueueDispatchType,
	pub power_managed: bool,
	pub default_queue: bool,
	pub pending: VecDeque<WdfRequest>,
	pub completed_count: u64,
}

#[derive(Debug, Clone)]
pub struct WdfDeviceObject {
	pub handle: u64,
	pub driver_handle: u64,
	pub device_name: String,
	pub symbolic_link: Option<String>,
	pub queues: Vec<u64>,
}

#[derive(Debug, Clone)]
pub struct WdfDriverObject {
	pub handle: u64,
	pub name: String,
	pub registry_path: String,
	pub devices: Vec<u64>,
}

#[derive(Debug, Clone)]
pub struct WdfFrameworkDriver {
	pub major_version: u32,
	pub minor_version: u32,
	next_handle: u64,
	pub drivers: BTreeMap<u64, WdfDriverObject>,
	pub devices: BTreeMap<u64, WdfDeviceObject>,
	pub queues: BTreeMap<u64, WdfIoQueue>,
}

impl Default for WdfFrameworkDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl WdfFrameworkDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Wdf01000";
	pub const DEVICE_PATH: &'static str = r"\Device\Wdf01000";

	pub fn new() -> Self {
		Self {
			major_version: 1,
			minor_version: 15,
			next_handle: 0x0000_0057_4446_0001,
			drivers: BTreeMap::new(),
			devices: BTreeMap::new(),
			queues: BTreeMap::new(),
		}
	}

	fn alloc_handle(&mut self) -> u64 {
		let h = self.next_handle;
		self.next_handle += 1;
		h
	}

	pub fn wdf_driver_create(&mut self, name: &str, registry_path: &str) -> Result<u64, u32> {
		if name.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let handle = self.alloc_handle();
		self.drivers.insert(
			handle,
			WdfDriverObject {
				handle,
				name: name.to_string(),
				registry_path: registry_path.to_string(),
				devices: Vec::new(),
			},
		);
		Ok(handle)
	}

	pub fn wdf_device_create(
		&mut self,
		driver_handle: u64,
		device_name: &str,
		symbolic_link: Option<&str>,
	) -> Result<u64, u32> {
		if !self.drivers.contains_key(&driver_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let handle = self.alloc_handle();
		self.devices.insert(
			handle,
			WdfDeviceObject {
				handle,
				driver_handle,
				device_name: device_name.to_string(),
				symbolic_link: symbolic_link.map(|s| s.to_string()),
				queues: Vec::new(),
			},
		);
		if let Some(drv) = self.drivers.get_mut(&driver_handle) {
			drv.devices.push(handle);
		}
		Ok(handle)
	}

	pub fn wdf_io_queue_create(
		&mut self,
		device_handle: u64,
		dispatch_type: WdfIoQueueDispatchType,
		power_managed: bool,
		default_queue: bool,
	) -> Result<u64, u32> {
		if !self.devices.contains_key(&device_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let handle = self.alloc_handle();
		self.queues.insert(
			handle,
			WdfIoQueue {
				handle,
				device_handle,
				dispatch_type,
				power_managed,
				default_queue,
				pending: VecDeque::new(),
				completed_count: 0,
			},
		);
		if let Some(dev) = self.devices.get_mut(&device_handle) {
			dev.queues.push(handle);
		}
		Ok(handle)
	}

	pub fn enqueue_request(
		&mut self,
		queue_handle: u64,
		req_type: WdfRequestType,
		ioctl_code: u32,
		payload: Vec<u8>,
	) -> Result<u64, u32> {
		let req_handle = self.alloc_handle();
		let queue = self.queues.get_mut(&queue_handle).ok_or(STATUS_INVALID_HANDLE)?;
		queue.pending.push_back(WdfRequest {
			handle: req_handle,
			req_type,
			ioctl_code,
			payload,
			completed: false,
			status: STATUS_SUCCESS,
			information: 0,
		});
		Ok(req_handle)
	}

	pub fn dispatch_next_request<F>(&mut self, queue_handle: u64, mut handler: F) -> Result<WdfRequest, u32>
	where
		F: FnMut(&mut WdfRequest) -> (u32, usize),
	{
		let queue = self.queues.get_mut(&queue_handle).ok_or(STATUS_INVALID_HANDLE)?;
		let mut req = queue.pending.pop_front().ok_or(STATUS_NOT_FOUND)?;
		let (status, info) = handler(&mut req);
		req.completed = true;
		req.status = status;
		req.information = info;
		queue.completed_count += 1;
		Ok(req)
	}
}

// ============================================================================
// 4. wmilib.sys - WMI System Control Helper Library
// ============================================================================

pub const IRP_MN_QUERY_ALL_DATA: u8 = 0x00;
pub const IRP_MN_QUERY_SINGLE_INSTANCE: u8 = 0x01;
pub const IRP_MN_CHANGE_SINGLE_INSTANCE: u8 = 0x02;
pub const IRP_MN_ENABLE_EVENTS: u8 = 0x04;
pub const IRP_MN_DISABLE_EVENTS: u8 = 0x05;
pub const IRP_MN_REGINFO: u8 = 0x08;

#[derive(Debug, Clone)]
pub struct WmiGuidBlock {
	pub guid: [u8; 16],
	pub instance_count: u32,
	pub events_enabled: bool,
	pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct WmiLibDriver {
	pub guids: BTreeMap<[u8; 16], WmiGuidBlock>,
	pub fired_events: Vec<([u8; 16], Vec<u8>)>,
}

impl Default for WmiLibDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl WmiLibDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\WmiLib";
	pub const DEVICE_PATH: &'static str = r"\Device\WMIDataDevice";

	pub fn new() -> Self {
		Self {
			guids: BTreeMap::new(),
			fired_events: Vec::new(),
		}
	}

	pub fn register_guid(&mut self, guid: [u8; 16], instance_count: u32, initial_data: Vec<u8>) {
		self.guids.insert(
			guid,
			WmiGuidBlock {
				guid,
				instance_count,
				events_enabled: false,
				data: initial_data,
			},
		);
	}

	pub fn wmi_system_control(
		&mut self,
		minor_function: u8,
		guid: &[u8; 16],
		in_out_buf: &mut Vec<u8>,
	) -> u32 {
		let block = match self.guids.get_mut(guid) {
			Some(b) => b,
			None => return STATUS_NOT_FOUND,
		};
		match minor_function {
			IRP_MN_QUERY_ALL_DATA | IRP_MN_QUERY_SINGLE_INSTANCE => {
				in_out_buf.clear();
				in_out_buf.extend_from_slice(&block.data);
				STATUS_SUCCESS
			}
			IRP_MN_CHANGE_SINGLE_INSTANCE => {
				block.data = in_out_buf.clone();
				STATUS_SUCCESS
			}
			IRP_MN_ENABLE_EVENTS => {
				block.events_enabled = true;
				STATUS_SUCCESS
			}
			IRP_MN_DISABLE_EVENTS => {
				block.events_enabled = false;
				STATUS_SUCCESS
			}
			IRP_MN_REGINFO => STATUS_SUCCESS,
			_ => STATUS_NOT_SUPPORTED,
		}
	}

	pub fn fire_event(&mut self, guid: &[u8; 16], payload: Vec<u8>) -> u32 {
		match self.guids.get(guid) {
			Some(b) if b.events_enabled => {
				self.fired_events.push((*guid, payload));
				STATUS_SUCCESS
			}
			Some(_) => STATUS_NOT_SUPPORTED,
			None => STATUS_NOT_FOUND,
		}
	}
}

/// Composite container for `acpi.sys`, `pci.sys`, `wdf01000.sys`, and `wmilib.sys`.
#[derive(Debug, Clone, Default)]
pub struct AcpiPciBusDrivers {
	pub acpi: AcpiDriver,
	pub pci: PciBusDriver,
	pub wdf: WdfFrameworkDriver,
	pub wmilib: WmiLibDriver,
}

impl AcpiPciBusDrivers {
	pub fn new() -> Self {
		Self {
			acpi: AcpiDriver::new(),
			pci: PciBusDriver::new(),
			wdf: WdfFrameworkDriver::new(),
			wmilib: WmiLibDriver::new(),
		}
	}
}

// ============================================================================
// 5. kbdclass.sys & mouclass.sys - NT Input Class Driver Rings
// ============================================================================

pub const KEY_MAKE: u16 = 0x0000;
pub const KEY_BREAK: u16 = 0x0001;
pub const KEY_E0: u16 = 0x0002;
pub const KEY_E1: u16 = 0x0004;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(C)]
pub struct KeyboardInputData {
	pub unit_id: u16,
	pub make_code: u16,
	pub flags: u16,
	pub reserved: u16,
	pub extra_information: u32,
}

#[derive(Debug, Clone)]
pub struct KbdClassDriver {
	pub capacity: usize,
	pub ring: VecDeque<KeyboardInputData>,
	pub overflow_count: u64,
}

impl Default for KbdClassDriver {
	fn default() -> Self {
		Self::new(100)
	}
}

impl KbdClassDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Kbdclass";
	pub const DEVICE_PATH: &'static str = r"\Device\KeyboardClass0";

	pub fn new(capacity: usize) -> Self {
		Self {
			capacity: capacity.max(1),
			ring: VecDeque::new(),
			overflow_count: 0,
		}
	}

	pub fn service_callback(&mut self, packets: &[KeyboardInputData]) {
		for &pkt in packets {
			if self.ring.len() >= self.capacity {
				self.overflow_count += 1;
				self.ring.pop_front();
			}
			self.ring.push_back(pkt);
		}
	}

	pub fn read_packets(&mut self, max_count: usize) -> Vec<KeyboardInputData> {
		let n = max_count.min(self.ring.len());
		let mut out = Vec::with_capacity(n);
		for _ in 0..n {
			if let Some(p) = self.ring.pop_front() {
				out.push(p);
			}
		}
		out
	}
}

pub const MOUSE_MOVE_RELATIVE: u16 = 0x0000;
pub const MOUSE_MOVE_ABSOLUTE: u16 = 0x0001;
pub const MOUSE_VIRTUAL_DESKTOP: u16 = 0x0002;

pub const MOUSE_LEFT_BUTTON_DOWN: u16 = 0x0001;
pub const MOUSE_LEFT_BUTTON_UP: u16 = 0x0002;
pub const MOUSE_RIGHT_BUTTON_DOWN: u16 = 0x0004;
pub const MOUSE_RIGHT_BUTTON_UP: u16 = 0x0008;
pub const MOUSE_MIDDLE_BUTTON_DOWN: u16 = 0x0010;
pub const MOUSE_MIDDLE_BUTTON_UP: u16 = 0x0020;
pub const MOUSE_WHEEL: u16 = 0x0400;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(C)]
pub struct MouseInputData {
	pub unit_id: u16,
	pub flags: u16,
	pub button_flags: u16,
	pub button_data: u16,
	pub raw_buttons: u32,
	pub last_x: i32,
	pub last_y: i32,
	pub extra_information: u32,
}

#[derive(Debug, Clone)]
pub struct MouClassDriver {
	pub capacity: usize,
	pub ring: VecDeque<MouseInputData>,
	pub overflow_count: u64,
}

impl Default for MouClassDriver {
	fn default() -> Self {
		Self::new(100)
	}
}

impl MouClassDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Mouclass";
	pub const DEVICE_PATH: &'static str = r"\Device\PointerClass0";

	pub fn new(capacity: usize) -> Self {
		Self {
			capacity: capacity.max(1),
			ring: VecDeque::new(),
			overflow_count: 0,
		}
	}

	pub fn service_callback(&mut self, packets: &[MouseInputData]) {
		for &pkt in packets {
			if self.ring.len() >= self.capacity {
				self.overflow_count += 1;
				self.ring.pop_front();
			}
			self.ring.push_back(pkt);
		}
	}

	pub fn read_packets(&mut self, max_count: usize) -> Vec<MouseInputData> {
		let n = max_count.min(self.ring.len());
		let mut out = Vec::with_capacity(n);
		for _ in 0..n {
			if let Some(p) = self.ring.pop_front() {
				out.push(p);
			}
		}
		out
	}
}

// ============================================================================
// 6. i8042prt.sys - PS/2 Keyboard & Mouse Port Driver
// ============================================================================

#[derive(Debug, Clone)]
pub struct I8042PrtDriver {
	pub kbd_e0_pending: bool,
	pub kbd_e1_pending: bool,
	pub kbd_leds: u8,
	pub mouse_has_wheel: bool,
	mouse_packet_buf: [u8; 4],
	mouse_packet_idx: usize,
	prev_mouse_buttons: u8,
}

impl Default for I8042PrtDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl I8042PrtDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\i8042prt";
	pub const DEVICE_PATH: &'static str = r"\Device\KeyboardPort0";

	pub fn new() -> Self {
		Self {
			kbd_e0_pending: false,
			kbd_e1_pending: false,
			kbd_leds: 0,
			mouse_has_wheel: true,
			mouse_packet_buf: [0; 4],
			mouse_packet_idx: 0,
			prev_mouse_buttons: 0,
		}
	}

	/// Decodes a Set 1 PS/2 keyboard byte and emits a `KeyboardInputData` packet.
	pub fn handle_kbd_byte(&mut self, byte: u8) -> Option<KeyboardInputData> {
		if byte == 0xE0 {
			self.kbd_e0_pending = true;
			return None;
		}
		if byte == 0xE1 {
			self.kbd_e1_pending = true;
			return None;
		}
		let is_break = (byte & 0x80) != 0;
		let make_code = (byte & 0x7F) as u16;
		let mut flags = if is_break { KEY_BREAK } else { KEY_MAKE };
		if self.kbd_e0_pending {
			flags |= KEY_E0;
			self.kbd_e0_pending = false;
		}
		if self.kbd_e1_pending {
			flags |= KEY_E1;
			self.kbd_e1_pending = false;
		}
		Some(KeyboardInputData {
			unit_id: 0,
			make_code,
			flags,
			reserved: 0,
			extra_information: 0,
		})
	}

	/// Decodes a 3-byte or 4-byte PS/2 mouse stream into `MouseInputData`.
	pub fn handle_mouse_byte(&mut self, byte: u8) -> Option<MouseInputData> {
		if self.mouse_packet_idx == 0 && (byte & 0x08) == 0 {
			return None; // Sync bit must be 1 in first byte
		}
		self.mouse_packet_buf[self.mouse_packet_idx] = byte;
		self.mouse_packet_idx += 1;
		let expected = if self.mouse_has_wheel { 4 } else { 3 };
		if self.mouse_packet_idx < expected {
			return None;
		}
		self.mouse_packet_idx = 0;
		let b0 = self.mouse_packet_buf[0];
		let dx = (self.mouse_packet_buf[1] as i32) - if (b0 & 0x10) != 0 { 256 } else { 0 };
		let dy_raw = (self.mouse_packet_buf[2] as i32) - if (b0 & 0x20) != 0 { 256 } else { 0 };
		let dy = -dy_raw; // PS/2 Y is inverted relative to NT screen coordinates
		let cur_buttons = b0 & 0x07;
		let mut button_flags = diff_mouse_buttons(self.prev_mouse_buttons, cur_buttons);
		let mut button_data = 0u16;
		if self.mouse_has_wheel {
			let z = (self.mouse_packet_buf[3] as i8) as i16;
			if z != 0 {
				button_flags |= MOUSE_WHEEL;
				button_data = (-z * 120) as u16;
			}
		}
		self.prev_mouse_buttons = cur_buttons;
		Some(MouseInputData {
			unit_id: 0,
			flags: MOUSE_MOVE_RELATIVE,
			button_flags,
			button_data,
			raw_buttons: cur_buttons as u32,
			last_x: dx,
			last_y: dy,
			extra_information: 0,
		})
	}
}

fn diff_mouse_buttons(prev: u8, cur: u8) -> u16 {
	let mut flags = 0u16;
	if (cur & 0x01) != 0 && (prev & 0x01) == 0 {
		flags |= MOUSE_LEFT_BUTTON_DOWN;
	} else if (cur & 0x01) == 0 && (prev & 0x01) != 0 {
		flags |= MOUSE_LEFT_BUTTON_UP;
	}
	if (cur & 0x02) != 0 && (prev & 0x02) == 0 {
		flags |= MOUSE_RIGHT_BUTTON_DOWN;
	} else if (cur & 0x02) == 0 && (prev & 0x02) != 0 {
		flags |= MOUSE_RIGHT_BUTTON_UP;
	}
	if (cur & 0x04) != 0 && (prev & 0x04) == 0 {
		flags |= MOUSE_MIDDLE_BUTTON_DOWN;
	} else if (cur & 0x04) == 0 && (prev & 0x04) != 0 {
		flags |= MOUSE_MIDDLE_BUTTON_UP;
	}
	flags
}

// ============================================================================
// 7. usbuhci.sys + usbport.sys + usbhub.sys - USB Host/Port/Hub Stack
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsbSpeed {
	LowSpeed,
	FullSpeed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrbFunction {
	GetDeviceDescriptor,
	SelectConfiguration,
	BulkOrInterruptTransfer,
	ClassInterface,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbDeviceDescriptor {
	pub vendor_id: u16,
	pub product_id: u16,
	pub device_class: u8,
	pub device_subclass: u8,
	pub device_protocol: u8,
	pub max_packet_size0: u8,
	pub num_configurations: u8,
}

#[derive(Debug, Clone)]
pub struct UsbHubPort {
	pub port_number: u8,
	pub connected: bool,
	pub enabled: bool,
	pub speed: UsbSpeed,
	pub assigned_address: Option<u8>,
	pub descriptor: Option<UsbDeviceDescriptor>,
}

#[derive(Debug, Clone)]
pub struct UsbUhciPortHubStack {
	pub usbcmd: u16,
	pub usbsts: u16,
	pub usbintr: u16,
	pub frnum: u16,
	pub flbaseadd: u32,
	pub next_address: u8,
	pub ports: Vec<UsbHubPort>,
	pub completed_urbs: u64,
}

impl Default for UsbUhciPortHubStack {
	fn default() -> Self {
		Self::new(2)
	}
}

impl UsbUhciPortHubStack {
	pub const UHCI_DRIVER: &'static str = r"\Driver\usbuhci";
	pub const PORT_DRIVER: &'static str = r"\Driver\USBPORT";
	pub const HUB_DRIVER: &'static str = r"\Driver\usbhub";
	pub const ROOT_HUB_DEVICE: &'static str = r"\Device\USBPDO-0";

	pub fn new(port_count: u8) -> Self {
		let mut ports = Vec::with_capacity(port_count as usize);
		for i in 1..=port_count {
			ports.push(UsbHubPort {
				port_number: i,
				connected: false,
				enabled: false,
				speed: UsbSpeed::FullSpeed,
				assigned_address: None,
				descriptor: None,
			});
		}
		Self {
			usbcmd: 0x0001, // Run/Stop = 1
			usbsts: 0,
			usbintr: 0x000F,
			frnum: 0,
			flbaseadd: 0,
			next_address: 1,
			ports,
			completed_urbs: 0,
		}
	}

	pub fn attach_device(
		&mut self,
		port_number: u8,
		speed: UsbSpeed,
		descriptor: UsbDeviceDescriptor,
	) -> Result<(u8, String), u32> {
		let port = self
			.ports
			.iter_mut()
			.find(|p| p.port_number == port_number)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		if self.next_address > 127 {
			return Err(STATUS_INSUFFICIENT_RESOURCES);
		}
		let addr = self.next_address;
		self.next_address += 1;
		port.connected = true;
		port.enabled = true;
		port.speed = speed;
		port.assigned_address = Some(addr);
		let pnp_id = format!(
			"USB\\VID_{:04X}&PID_{:04X}",
			descriptor.vendor_id, descriptor.product_id
		);
		port.descriptor = Some(descriptor);
		Ok((addr, pnp_id))
	}

	pub fn detach_device(&mut self, port_number: u8) -> u32 {
		match self.ports.iter_mut().find(|p| p.port_number == port_number) {
			Some(p) => {
				p.connected = false;
				p.enabled = false;
				p.assigned_address = None;
				p.descriptor = None;
				STATUS_SUCCESS
			}
			None => STATUS_INVALID_PARAMETER,
		}
	}

	pub fn submit_urb(&mut self, device_address: u8, func: UrbFunction) -> Result<Vec<u8>, u32> {
		let port = self
			.ports
			.iter()
			.find(|p| p.assigned_address == Some(device_address) && p.enabled)
			.ok_or(STATUS_NO_SUCH_DEVICE)?;
		self.completed_urbs += 1;
		self.frnum = (self.frnum + 1) & 0x03FF;
		match func {
			UrbFunction::GetDeviceDescriptor => {
				let d = port.descriptor.as_ref().ok_or(STATUS_NO_SUCH_DEVICE)?;
				let mut raw = vec![0u8; 18];
				raw[0] = 18;
				raw[1] = 0x01; // DEVICE descriptor
				raw[2] = 0x10;
				raw[3] = 0x01; // USB 1.10
				raw[4] = d.device_class;
				raw[5] = d.device_subclass;
				raw[6] = d.device_protocol;
				raw[7] = d.max_packet_size0;
				raw[8..10].copy_from_slice(&d.vendor_id.to_le_bytes());
				raw[10..12].copy_from_slice(&d.product_id.to_le_bytes());
				raw[17] = d.num_configurations;
				Ok(raw)
			}
			UrbFunction::SelectConfiguration | UrbFunction::ClassInterface => Ok(Vec::new()),
			UrbFunction::BulkOrInterruptTransfer => Ok(Vec::new()),
		}
	}
}

// ============================================================================
// 8. hidparse.sys + hidclass.sys + hidusb.sys - HID Descriptor Parser & Stack
// ============================================================================

pub const HID_USAGE_PAGE_GENERIC_DESKTOP: u16 = 0x01;
pub const HID_USAGE_PAGE_KEYBOARD: u16 = 0x07;
pub const HID_USAGE_PAGE_BUTTON: u16 = 0x09;

pub const HID_USAGE_GENERIC_POINTER: u16 = 0x01;
pub const HID_USAGE_GENERIC_MOUSE: u16 = 0x02;
pub const HID_USAGE_GENERIC_KEYBOARD: u16 = 0x06;
pub const HID_USAGE_GENERIC_X: u16 = 0x30;
pub const HID_USAGE_GENERIC_Y: u16 = 0x31;
pub const HID_USAGE_GENERIC_WHEEL: u16 = 0x38;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HidInputField {
	pub report_id: u8,
	pub usage_page: u16,
	pub usage_min: u16,
	pub usage_max: u16,
	pub logical_min: i32,
	pub logical_max: i32,
	pub bit_offset: usize,
	pub bit_size: usize,
	pub report_count: usize,
	pub is_relative: bool,
	pub is_constant: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HidPreparsedData {
	pub top_usage_page: u16,
	pub top_usage: u16,
	pub input_report_bit_len: usize,
	pub input_fields: Vec<HidInputField>,
}

impl HidPreparsedData {
	/// Parses a raw USB HID report descriptor (`hidparse.sys` `HidP_GetCaps` model).
	pub fn parse(descriptor: &[u8]) -> Result<Self, u32> {
		let mut out = Self::default();
		let mut i = 0usize;
		let mut usage_page: u16 = 0;
		let mut logical_min: i32 = 0;
		let mut logical_max: i32 = 0;
		let mut report_size: usize = 0;
		let mut report_count: usize = 0;
		let mut report_id: u8 = 0;
		let mut local_usages: Vec<u16> = Vec::new();
		let mut usage_min: Option<u16> = None;
		let mut usage_max: Option<u16> = None;
		let mut bit_offset: usize = 0;

		while i < descriptor.len() {
			let prefix = descriptor[i];
			i += 1;
			if prefix == 0xFE {
				// Long item
				if i + 2 > descriptor.len() {
					return Err(STATUS_INVALID_PARAMETER);
				}
				let data_len = descriptor[i] as usize;
				i += 2 + data_len;
				continue;
			}
			let size_code = prefix & 0x03;
			let data_len = if size_code == 3 { 4 } else { size_code as usize };
			if i + data_len > descriptor.len() {
				return Err(STATUS_INVALID_PARAMETER);
			}
			let item_type = (prefix >> 2) & 0x03;
			let item_tag = (prefix >> 4) & 0x0F;

			let mut uval: u32 = 0;
			for b in 0..data_len {
				uval |= (descriptor[i + b] as u32) << (b * 8);
			}
			let sval: i32 = match data_len {
				1 => (uval as u8 as i8) as i32,
				2 => (uval as u16 as i16) as i32,
				4 => uval as i32,
				_ => 0,
			};
			i += data_len;

			match (item_type, item_tag) {
				// Global items
				(1, 0x0) => usage_page = uval as u16,
				(1, 0x1) => logical_min = sval,
				(1, 0x2) => logical_max = if logical_min < 0 { sval } else { uval as i32 },
				(1, 0x7) => report_size = uval as usize,
				(1, 0x8) => report_id = uval as u8,
				(1, 0x9) => report_count = uval as usize,
				// Local items
				(2, 0x0) => local_usages.push(uval as u16),
				(2, 0x1) => usage_min = Some(uval as u16),
				(2, 0x2) => usage_max = Some(uval as u16),
				// Main items
				(0, 0xA) => {
					// Collection
					if out.top_usage_page == 0 {
						out.top_usage_page = usage_page;
						out.top_usage = local_usages.first().copied().unwrap_or(0);
					}
					local_usages.clear();
					usage_min = None;
					usage_max = None;
				}
				(0, 0xC) => {
					// End Collection
					local_usages.clear();
					usage_min = None;
					usage_max = None;
				}
				(0, 0x8) => {
					// Input
					let is_constant = (uval & 0x01) != 0;
					let is_relative = (uval & 0x04) != 0;
					if !local_usages.is_empty() && local_usages.len() == report_count {
						for &u in &local_usages {
							out.input_fields.push(HidInputField {
								report_id,
								usage_page,
								usage_min: u,
								usage_max: u,
								logical_min,
								logical_max,
								bit_offset,
								bit_size: report_size,
								report_count: 1,
								is_relative,
								is_constant,
							});
							bit_offset += report_size;
						}
					} else {
						let umin = usage_min
							.or_else(|| local_usages.first().copied())
							.unwrap_or(0);
						let umax = usage_max.unwrap_or(umin);
						out.input_fields.push(HidInputField {
							report_id,
							usage_page,
							usage_min: umin,
							usage_max: umax,
							logical_min,
							logical_max,
							bit_offset,
							bit_size: report_size,
							report_count,
							is_relative,
							is_constant,
						});
						bit_offset += report_size * report_count;
					}
					local_usages.clear();
					usage_min = None;
					usage_max = None;
				}
				(0, 0x9) | (0, 0xB) => {
					// Output / Feature
					local_usages.clear();
					usage_min = None;
					usage_max = None;
				}
				_ => {}
			}
		}
		out.input_report_bit_len = bit_offset;
		Ok(out)
	}

	/// Extracts an unsigned or signed bitfield value from a raw HID report.
	pub fn extract_value(report: &[u8], bit_offset: usize, bit_size: usize, signed: bool) -> i32 {
		if bit_size == 0 || bit_size > 32 {
			return 0;
		}
		let mut raw: u32 = 0;
		for b in 0..bit_size {
			let pos = bit_offset + b;
			let byte_idx = pos / 8;
			let bit_idx = pos % 8;
			if byte_idx < report.len() && ((report[byte_idx] >> bit_idx) & 1) != 0 {
				raw |= 1u32 << b;
			}
		}
		if signed && bit_size < 32 && (raw & (1u32 << (bit_size - 1))) != 0 {
			let sign_mask = !((1u32 << bit_size) - 1);
			(raw | sign_mask) as i32
		} else {
			raw as i32
		}
	}
}

#[derive(Debug, Clone)]
pub struct HidCollection {
	pub collection_id: u32,
	pub vendor_id: u16,
	pub product_id: u16,
	pub preparsed: HidPreparsedData,
	pub raw_reports: VecDeque<Vec<u8>>,
}

#[derive(Debug, Clone, Default)]
pub struct HidUsbClassParseStack {
	next_id: u32,
	pub collections: BTreeMap<u32, HidCollection>,
}

impl HidUsbClassParseStack {
	pub const HIDUSB_DRIVER: &'static str = r"\Driver\hidusb";
	pub const HIDCLASS_DRIVER: &'static str = r"\Driver\HidClass";
	pub const HIDPARSE_DRIVER: &'static str = r"\Driver\HidParse";

	pub fn new() -> Self {
		Self {
			next_id: 1,
			collections: BTreeMap::new(),
		}
	}

	pub fn register_hid_device(
		&mut self,
		vendor_id: u16,
		product_id: u16,
		report_descriptor: &[u8],
	) -> Result<u32, u32> {
		let preparsed = HidPreparsedData::parse(report_descriptor)?;
		let id = self.next_id;
		self.next_id += 1;
		self.collections.insert(
			id,
			HidCollection {
				collection_id: id,
				vendor_id,
				product_id,
				preparsed,
				raw_reports: VecDeque::new(),
			},
		);
		Ok(id)
	}

	pub fn submit_usb_hid_report(&mut self, collection_id: u32, report: Vec<u8>) -> u32 {
		match self.collections.get_mut(&collection_id) {
			Some(col) => {
				col.raw_reports.push_back(report);
				STATUS_SUCCESS
			}
			None => STATUS_NO_SUCH_DEVICE,
		}
	}
}

// ============================================================================
// 9. mouhid.sys - HID Mouse & Absolute Tablet -> MOUSE_INPUT_DATA Converter
// ============================================================================

#[derive(Debug, Clone, Default)]
pub struct MouHidDriver {
	pub prev_buttons: u8,
	pub converted_packets: u64,
}

impl MouHidDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\mouhid";
	pub const DEVICE_PATH: &'static str = r"\Device\PointerClass1";

	pub fn new() -> Self {
		Self {
			prev_buttons: 0,
			converted_packets: 0,
		}
	}

	/// Converts a parsed HID mouse or absolute USB tablet report into `MouseInputData`.
	///
	/// For absolute X/Y axes (such as QEMU/VibeBox USB tablet `0..32767`), coordinates are
	/// scaled into Win32 normalized `0..=65535` space with `MOUSE_MOVE_ABSOLUTE`.
	pub fn convert_report(
		&mut self,
		preparsed: &HidPreparsedData,
		report: &[u8],
		unit_id: u16,
	) -> Result<MouseInputData, u32> {
		if report.is_empty() {
			return Err(STATUS_BUFFER_TOO_SMALL);
		}
		let mut buttons: u8 = 0;
		let mut x: i32 = 0;
		let mut y: i32 = 0;
		let mut wheel: i32 = 0;
		let mut is_absolute = false;

		for field in &preparsed.input_fields {
			if field.is_constant {
				continue;
			}
			let signed = field.logical_min < 0;
			if field.usage_page == HID_USAGE_PAGE_BUTTON {
				for idx in 0..field.report_count.min(8) {
					let val = HidPreparsedData::extract_value(
						report,
						field.bit_offset + idx * field.bit_size,
						field.bit_size,
						false,
					);
					if val != 0 {
						buttons |= 1u8 << idx;
					}
				}
			} else if field.usage_page == HID_USAGE_PAGE_GENERIC_DESKTOP {
				let raw = HidPreparsedData::extract_value(
					report,
					field.bit_offset,
					field.bit_size,
					signed,
				);
				match field.usage_min {
					HID_USAGE_GENERIC_X => {
						if !field.is_relative {
							is_absolute = true;
							x = scale_hid_absolute(raw, field.logical_min, field.logical_max);
						} else {
							x = raw;
						}
					}
					HID_USAGE_GENERIC_Y => {
						if !field.is_relative {
							is_absolute = true;
							y = scale_hid_absolute(raw, field.logical_min, field.logical_max);
						} else {
							y = raw;
						}
					}
					HID_USAGE_GENERIC_WHEEL => {
						wheel = raw;
					}
					_ => {}
				}
			}
		}

		let mut button_flags = diff_mouse_buttons(self.prev_buttons, buttons);
		let mut button_data = 0u16;
		if wheel != 0 {
			button_flags |= MOUSE_WHEEL;
			button_data = (wheel.clamp(-127, 127) * 120) as i16 as u16;
		}
		self.prev_buttons = buttons;
		self.converted_packets += 1;

		Ok(MouseInputData {
			unit_id,
			flags: if is_absolute {
				MOUSE_MOVE_ABSOLUTE
			} else {
				MOUSE_MOVE_RELATIVE
			},
			button_flags,
			button_data,
			raw_buttons: buttons as u32,
			last_x: x,
			last_y: y,
			extra_information: 0,
		})
	}
}

fn scale_hid_absolute(raw: i32, logical_min: i32, logical_max: i32) -> i32 {
	if logical_max <= logical_min {
		return 0;
	}
	let clamped = raw.clamp(logical_min, logical_max) as i64;
	let span = (logical_max as i64) - (logical_min as i64);
	(((clamped - (logical_min as i64)) * 65535) / span) as i32
}

// ============================================================================
// 10. kbdhid.sys - USB HID Boot Keyboard -> KEYBOARD_INPUT_DATA Converter
// ============================================================================

#[derive(Debug, Clone, Default)]
pub struct KbdHidDriver {
	pub prev_modifiers: u8,
	pub prev_keys: [u8; 6],
	pub converted_packets: u64,
}

impl KbdHidDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\kbdhid";
	pub const DEVICE_PATH: &'static str = r"\Device\KeyboardClass1";

	pub fn new() -> Self {
		Self {
			prev_modifiers: 0,
			prev_keys: [0; 6],
			converted_packets: 0,
		}
	}

	/// Translates an 8-byte USB HID Boot Protocol keyboard report into Set 1 `KeyboardInputData`.
	pub fn convert_boot_report(&mut self, report: &[u8], unit_id: u16) -> Result<Vec<KeyboardInputData>, u32> {
		if report.len() < 8 {
			return Err(STATUS_BUFFER_TOO_SMALL);
		}
		let modifiers = report[0];
		let keys = &report[2..8];
		// Rollover error (0x01) ignores the report
		if keys.iter().all(|&k| k == 0x01) {
			return Ok(Vec::new());
		}

		let mut out = Vec::new();
		// Modifier bit -> (Set 1 make_code, is_e0)
		const MOD_MAP: [(u16, bool); 8] = [
			(0x1D, false), // Left Ctrl
			(0x2A, false), // Left Shift
			(0x38, false), // Left Alt
			(0x5B, true),  // Left GUI
			(0x1D, true),  // Right Ctrl
			(0x36, false), // Right Shift
			(0x38, true),  // Right Alt
			(0x5C, true),  // Right GUI
		];
		for (bit, &(make, is_e0)) in MOD_MAP.iter().enumerate() {
			let mask = 1u8 << bit;
			let was = (self.prev_modifiers & mask) != 0;
			let now = (modifiers & mask) != 0;
			if now != was {
				let mut flags = if now { KEY_MAKE } else { KEY_BREAK };
				if is_e0 {
					flags |= KEY_E0;
				}
				out.push(KeyboardInputData {
					unit_id,
					make_code: make,
					flags,
					reserved: 0,
					extra_information: 0,
				});
			}
		}

		// Released keys
		for &old_k in &self.prev_keys {
			if old_k >= 0x04 && !keys.contains(&old_k) {
				if let Some((make, is_e0)) = hid_usage_to_set1(old_k) {
					out.push(KeyboardInputData {
						unit_id,
						make_code: make,
						flags: KEY_BREAK | if is_e0 { KEY_E0 } else { 0 },
						reserved: 0,
						extra_information: 0,
					});
				}
			}
		}
		// Newly pressed keys
		for &new_k in keys {
			if new_k >= 0x04 && !self.prev_keys.contains(&new_k) {
				if let Some((make, is_e0)) = hid_usage_to_set1(new_k) {
					out.push(KeyboardInputData {
						unit_id,
						make_code: make,
						flags: KEY_MAKE | if is_e0 { KEY_E0 } else { 0 },
						reserved: 0,
						extra_information: 0,
					});
				}
			}
		}

		self.prev_modifiers = modifiers;
		self.prev_keys.copy_from_slice(keys);
		self.converted_packets += out.len() as u64;
		Ok(out)
	}
}

fn hid_usage_to_set1(usage: u8) -> Option<(u16, bool)> {
	match usage {
		0x04 => Some((0x1E, false)), // A
		0x05 => Some((0x30, false)), // B
		0x06 => Some((0x2E, false)), // C
		0x07 => Some((0x20, false)), // D
		0x08 => Some((0x12, false)), // E
		0x09 => Some((0x21, false)), // F
		0x0A => Some((0x22, false)), // G
		0x0B => Some((0x23, false)), // H
		0x0C => Some((0x17, false)), // I
		0x0D => Some((0x24, false)), // J
		0x0E => Some((0x25, false)), // K
		0x0F => Some((0x26, false)), // L
		0x10 => Some((0x32, false)), // M
		0x11 => Some((0x31, false)), // N
		0x12 => Some((0x18, false)), // O
		0x13 => Some((0x19, false)), // P
		0x14 => Some((0x10, false)), // Q
		0x15 => Some((0x13, false)), // R
		0x16 => Some((0x1F, false)), // S
		0x17 => Some((0x14, false)), // T
		0x18 => Some((0x16, false)), // U
		0x19 => Some((0x2F, false)), // V
		0x1A => Some((0x11, false)), // W
		0x1B => Some((0x2D, false)), // X
		0x1C => Some((0x15, false)), // Y
		0x1D => Some((0x2C, false)), // Z
		0x1E..=0x26 => Some(((usage - 0x1E + 0x02) as u16, false)), // 1..9
		0x27 => Some((0x0B, false)), // 0
		0x28 => Some((0x1C, false)), // Enter
		0x29 => Some((0x01, false)), // Escape
		0x2A => Some((0x0E, false)), // Backspace
		0x2B => Some((0x0F, false)), // Tab
		0x2C => Some((0x39, false)), // Space
		0x4F => Some((0x4D, true)),  // Right Arrow
		0x50 => Some((0x4B, true)),  // Left Arrow
		0x51 => Some((0x50, true)),  // Down Arrow
		0x52 => Some((0x48, true)),  // Up Arrow
		_ => None,
	}
}

/// Composite container for the PS/2, USB, HID, and Input Class driver stack.
#[derive(Debug, Clone, Default)]
pub struct InputUsbHidStack {
	pub i8042prt: I8042PrtDriver,
	pub kbdclass: KbdClassDriver,
	pub mouclass: MouClassDriver,
	pub usb: UsbUhciPortHubStack,
	pub hid: HidUsbClassParseStack,
	pub mouhid: MouHidDriver,
	pub kbdhid: KbdHidDriver,
}

impl InputUsbHidStack {
	pub fn new() -> Self {
		Self {
			i8042prt: I8042PrtDriver::new(),
			kbdclass: KbdClassDriver::default(),
			mouclass: MouClassDriver::default(),
			usb: UsbUhciPortHubStack::default(),
			hid: HidUsbClassParseStack::new(),
			mouhid: MouHidDriver::new(),
			kbdhid: KbdHidDriver::new(),
		}
	}

	pub fn inject_ps2_kbd_byte(&mut self, byte: u8) {
		if let Some(pkt) = self.i8042prt.handle_kbd_byte(byte) {
			self.kbdclass.service_callback(&[pkt]);
		}
	}

	pub fn inject_ps2_mouse_byte(&mut self, byte: u8) {
		if let Some(pkt) = self.i8042prt.handle_mouse_byte(byte) {
			self.mouclass.service_callback(&[pkt]);
		}
	}

	pub fn process_hid_mouse_report(&mut self, collection_id: u32, report: &[u8]) -> u32 {
		let col = match self.hid.collections.get(&collection_id) {
			Some(c) => c.preparsed.clone(),
			None => return STATUS_NO_SUCH_DEVICE,
		};
		match self.mouhid.convert_report(&col, report, 1) {
			Ok(pkt) => {
				self.mouclass.service_callback(&[pkt]);
				STATUS_SUCCESS
			}
			Err(st) => st,
		}
	}

	pub fn process_hid_kbd_report(&mut self, report: &[u8]) -> u32 {
		match self.kbdhid.convert_boot_report(report, 1) {
			Ok(pkts) => {
				if !pkts.is_empty() {
					self.kbdclass.service_callback(&pkts);
				}
				STATUS_SUCCESS
			}
			Err(st) => st,
		}
	}
}
