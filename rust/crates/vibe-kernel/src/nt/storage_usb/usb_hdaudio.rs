//! NT Kernel USB 3.x Host Controller, USB Hub 3, and HD Audio Class Drivers
//! (`usbxhci.sys`, `usbhub3.sys`, `hdaudio.sys`).
//!
//! Implements:
//! - `XhciController` + `UsbHubDriver`: root hub ports, `USB_DEVICE_DESCRIPTOR` and
//!   `USB_CONFIG_DESCRIPTOR` wire encoding/enumeration, xHCI slot and USB address
//!   assignment, URB submission (`Control`, `Bulk`, `Interrupt` transfers), and hotplug
//!   port attach/detach detection.
//! - `HdAudioDriver`: Intel HDA codec verb dispatcher (`GET_PARAMETER`, `SET_STREAM_FORMAT`,
//!   `SET_AMP_GAIN_MUTE`, connection/pin verbs), widget graph (DAC -> Pin Complex), and
//!   DMA PCM ring buffer stream state with BDL / IOC tracking.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec;
use alloc::vec::Vec;

use super::StorageUsbError;

// ============================================================================
// usbxhci.sys + usbhub3.sys: USB 3.x xHCI Host Controller & Root Hub Driver
// ============================================================================

// Standard USB descriptor types.
pub const USB_DESC_TYPE_DEVICE: u8 = 0x01;
pub const USB_DESC_TYPE_CONFIGURATION: u8 = 0x02;
pub const USB_DESC_TYPE_STRING: u8 = 0x03;
pub const USB_DESC_TYPE_INTERFACE: u8 = 0x04;
pub const USB_DESC_TYPE_ENDPOINT: u8 = 0x05;

// Standard USB device requests (`bRequest`).
pub const USB_REQ_GET_STATUS: u8 = 0x00;
pub const USB_REQ_SET_ADDRESS: u8 = 0x05;
pub const USB_REQ_GET_DESCRIPTOR: u8 = 0x06;
pub const USB_REQ_GET_CONFIGURATION: u8 = 0x08;
pub const USB_REQ_SET_CONFIGURATION: u8 = 0x09;

// USB endpoint transfer type mask (`bmAttributes & 0x03`).
pub const USB_EP_TYPE_CONTROL: u8 = 0x00;
pub const USB_EP_TYPE_ISOCHRONOUS: u8 = 0x01;
pub const USB_EP_TYPE_BULK: u8 = 0x02;
pub const USB_EP_TYPE_INTERRUPT: u8 = 0x03;

/// USB link speed reported by an xHCI root hub port (`PORTSC.PortSpeed`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum UsbSpeed {
	FullSpeed = 1,
	LowSpeed = 2,
	HighSpeed = 3,
	SuperSpeed = 4,
	SuperSpeedPlus = 5,
}

/// Standard 18-byte `USB_DEVICE_DESCRIPTOR`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UsbDeviceDescriptor {
	pub bcd_usb: u16,
	pub device_class: u8,
	pub device_subclass: u8,
	pub device_protocol: u8,
	pub max_packet_size0: u8,
	pub id_vendor: u16,
	pub id_product: u16,
	pub bcd_device: u16,
	pub i_manufacturer: u8,
	pub i_product: u8,
	pub i_serial_number: u8,
	pub num_configurations: u8,
}

impl UsbDeviceDescriptor {
	pub const WIRE_LEN: usize = 18;

	pub fn to_bytes(&self) -> [u8; Self::WIRE_LEN] {
		let mut b = [0u8; Self::WIRE_LEN];
		b[0] = Self::WIRE_LEN as u8;
		b[1] = USB_DESC_TYPE_DEVICE;
		b[2..4].copy_from_slice(&self.bcd_usb.to_le_bytes());
		b[4] = self.device_class;
		b[5] = self.device_subclass;
		b[6] = self.device_protocol;
		b[7] = self.max_packet_size0;
		b[8..10].copy_from_slice(&self.id_vendor.to_le_bytes());
		b[10..12].copy_from_slice(&self.id_product.to_le_bytes());
		b[12..14].copy_from_slice(&self.bcd_device.to_le_bytes());
		b[14] = self.i_manufacturer;
		b[15] = self.i_product;
		b[16] = self.i_serial_number;
		b[17] = self.num_configurations;
		b
	}

	pub fn from_bytes(buf: &[u8]) -> Result<Self, StorageUsbError> {
		if buf.len() < Self::WIRE_LEN {
			return Err(StorageUsbError::BufferTooSmall);
		}
		if buf[0] as usize != Self::WIRE_LEN || buf[1] != USB_DESC_TYPE_DEVICE {
			return Err(StorageUsbError::InvalidParameter);
		}
		Ok(Self {
			bcd_usb: u16::from_le_bytes([buf[2], buf[3]]),
			device_class: buf[4],
			device_subclass: buf[5],
			device_protocol: buf[6],
			max_packet_size0: buf[7],
			id_vendor: u16::from_le_bytes([buf[8], buf[9]]),
			id_product: u16::from_le_bytes([buf[10], buf[11]]),
			bcd_device: u16::from_le_bytes([buf[12], buf[13]]),
			i_manufacturer: buf[14],
			i_product: buf[15],
			i_serial_number: buf[16],
			num_configurations: buf[17],
		})
	}
}

/// Standard 7-byte `USB_ENDPOINT_DESCRIPTOR`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UsbEndpointDescriptor {
	pub endpoint_address: u8,
	pub attributes: u8,
	pub max_packet_size: u16,
	pub interval: u8,
}

impl UsbEndpointDescriptor {
	pub const WIRE_LEN: usize = 7;

	pub fn to_bytes(&self) -> [u8; Self::WIRE_LEN] {
		let mut b = [0u8; Self::WIRE_LEN];
		b[0] = Self::WIRE_LEN as u8;
		b[1] = USB_DESC_TYPE_ENDPOINT;
		b[2] = self.endpoint_address;
		b[3] = self.attributes;
		b[4..6].copy_from_slice(&self.max_packet_size.to_le_bytes());
		b[6] = self.interval;
		b
	}
}

/// Standard 9-byte `USB_INTERFACE_DESCRIPTOR` plus its endpoints.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbInterfaceDescriptor {
	pub interface_number: u8,
	pub alternate_setting: u8,
	pub interface_class: u8,
	pub interface_subclass: u8,
	pub interface_protocol: u8,
	pub endpoints: Vec<UsbEndpointDescriptor>,
}

/// Standard `USB_CONFIG_DESCRIPTOR` (9-byte header + interfaces + endpoints).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbConfigDescriptor {
	pub configuration_value: u8,
	pub attributes: u8,
	pub max_power: u8,
	pub interfaces: Vec<UsbInterfaceDescriptor>,
}

impl UsbConfigDescriptor {
	pub const HEADER_LEN: usize = 9;

	/// Serializes the configuration descriptor tree (config + interfaces + endpoints).
	pub fn to_bytes(&self) -> Vec<u8> {
		let mut body = Vec::new();
		for iface in &self.interfaces {
			body.push(9);
			body.push(USB_DESC_TYPE_INTERFACE);
			body.push(iface.interface_number);
			body.push(iface.alternate_setting);
			body.push(iface.endpoints.len() as u8);
			body.push(iface.interface_class);
			body.push(iface.interface_subclass);
			body.push(iface.interface_protocol);
			body.push(0); // iInterface
			for ep in &iface.endpoints {
				body.extend_from_slice(&ep.to_bytes());
			}
		}
		let total_len = (Self::HEADER_LEN + body.len()) as u16;
		let mut out = Vec::with_capacity(total_len as usize);
		out.push(Self::HEADER_LEN as u8);
		out.push(USB_DESC_TYPE_CONFIGURATION);
		out.extend_from_slice(&total_len.to_le_bytes());
		out.push(self.interfaces.len() as u8);
		out.push(self.configuration_value);
		out.push(0); // iConfiguration
		out.push(self.attributes);
		out.push(self.max_power);
		out.extend_from_slice(&body);
		out
	}

	/// Parses a serialized configuration descriptor tree back into `UsbConfigDescriptor`.
	pub fn from_bytes(buf: &[u8]) -> Result<Self, StorageUsbError> {
		if buf.len() < Self::HEADER_LEN {
			return Err(StorageUsbError::BufferTooSmall);
		}
		if buf[0] as usize != Self::HEADER_LEN || buf[1] != USB_DESC_TYPE_CONFIGURATION {
			return Err(StorageUsbError::InvalidParameter);
		}
		let total_len = u16::from_le_bytes([buf[2], buf[3]]) as usize;
		if buf.len() < total_len || total_len < Self::HEADER_LEN {
			return Err(StorageUsbError::BufferTooSmall);
		}
		let configuration_value = buf[5];
		let attributes = buf[7];
		let max_power = buf[8];

		let mut interfaces: Vec<UsbInterfaceDescriptor> = Vec::new();
		let mut off = Self::HEADER_LEN;
		while off < total_len {
			if off + 2 > total_len {
				return Err(StorageUsbError::InvalidParameter);
			}
			let len = buf[off] as usize;
			let dtype = buf[off + 1];
			if len < 2 || off + len > total_len {
				return Err(StorageUsbError::InvalidParameter);
			}
			match dtype {
				USB_DESC_TYPE_INTERFACE if len >= 9 => {
					interfaces.push(UsbInterfaceDescriptor {
						interface_number: buf[off + 2],
						alternate_setting: buf[off + 3],
						interface_class: buf[off + 5],
						interface_subclass: buf[off + 6],
						interface_protocol: buf[off + 7],
						endpoints: Vec::new(),
					});
				}
				USB_DESC_TYPE_ENDPOINT if len >= 7 => {
					if let Some(cur_if) = interfaces.last_mut() {
						cur_if.endpoints.push(UsbEndpointDescriptor {
							endpoint_address: buf[off + 2],
							attributes: buf[off + 3],
							max_packet_size: u16::from_le_bytes([buf[off + 4], buf[off + 5]]),
							interval: buf[off + 6],
						});
					}
				}
				_ => {}
			}
			off += len;
		}
		Ok(Self { configuration_value, attributes, max_power, interfaces })
	}
}

/// 8-byte USB Control Setup Packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UsbSetupPacket {
	pub bm_request_type: u8,
	pub b_request: u8,
	pub w_value: u16,
	pub w_index: u16,
	pub w_length: u16,
}

/// URB transfer pipe type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrbTransferType {
	Control(UsbSetupPacket),
	Bulk,
	Interrupt,
}

/// URB data direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrbDirection {
	Out,
	In,
}

/// URB completion status (`USBD_STATUS_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrbStatus {
	Pending,
	Success,
	StallPid,
	Babble,
	DeviceNotResponding,
	Cancelled,
}

/// USB Request Block (`URB`) submitted to `usbxhci.sys`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Urb {
	pub slot_id: u8,
	pub device_address: u8,
	pub endpoint: u8,
	pub transfer_type: UrbTransferType,
	pub direction: UrbDirection,
	pub buffer: Vec<u8>,
	pub actual_length: usize,
	pub status: UrbStatus,
}

impl Urb {
	pub fn control_in(slot_id: u8, device_address: u8, setup: UsbSetupPacket) -> Self {
		Self {
			slot_id,
			device_address,
			endpoint: 0,
			transfer_type: UrbTransferType::Control(setup),
			direction: UrbDirection::In,
			buffer: vec![0u8; setup.w_length as usize],
			actual_length: 0,
			status: UrbStatus::Pending,
		}
	}

	pub fn control_out(
		slot_id: u8,
		device_address: u8,
		setup: UsbSetupPacket,
		payload: Vec<u8>,
	) -> Self {
		Self {
			slot_id,
			device_address,
			endpoint: 0,
			transfer_type: UrbTransferType::Control(setup),
			direction: UrbDirection::Out,
			buffer: payload,
			actual_length: 0,
			status: UrbStatus::Pending,
		}
	}

	pub fn bulk(
		slot_id: u8,
		device_address: u8,
		endpoint: u8,
		direction: UrbDirection,
		buffer: Vec<u8>,
	) -> Self {
		Self {
			slot_id,
			device_address,
			endpoint,
			transfer_type: UrbTransferType::Bulk,
			direction,
			buffer,
			actual_length: 0,
			status: UrbStatus::Pending,
		}
	}

	pub fn interrupt_in(slot_id: u8, device_address: u8, endpoint: u8, max_len: usize) -> Self {
		Self {
			slot_id,
			device_address,
			endpoint,
			transfer_type: UrbTransferType::Interrupt,
			direction: UrbDirection::In,
			buffer: vec![0u8; max_len],
			actual_length: 0,
			status: UrbStatus::Pending,
		}
	}
}

/// Emulated USB device model attached to an xHCI root hub port.
#[derive(Debug, Clone)]
pub struct UsbDeviceModel {
	pub speed: UsbSpeed,
	pub device_desc: UsbDeviceDescriptor,
	pub config_descs: Vec<UsbConfigDescriptor>,
	pub active_config: u8,
	pub bulk_in_queues: BTreeMap<u8, VecDeque<Vec<u8>>>,
	pub bulk_out_received: BTreeMap<u8, Vec<Vec<u8>>>,
	pub interrupt_in_queues: BTreeMap<u8, VecDeque<Vec<u8>>>,
}

impl UsbDeviceModel {
	pub fn new(
		speed: UsbSpeed,
		device_desc: UsbDeviceDescriptor,
		config_descs: Vec<UsbConfigDescriptor>,
	) -> Self {
		Self {
			speed,
			device_desc,
			config_descs,
			active_config: 0,
			bulk_in_queues: BTreeMap::new(),
			bulk_out_received: BTreeMap::new(),
			interrupt_in_queues: BTreeMap::new(),
		}
	}

	/// Enqueues an incoming Bulk packet on `endpoint` (e.g. `0x81`).
	pub fn push_bulk_in(&mut self, endpoint: u8, data: Vec<u8>) {
		self.bulk_in_queues.entry(endpoint).or_default().push_back(data);
	}

	/// Enqueues an incoming Interrupt packet on `endpoint` (e.g. `0x82`).
	pub fn push_interrupt_in(&mut self, endpoint: u8, data: Vec<u8>) {
		self.interrupt_in_queues
			.entry(endpoint)
			.or_default()
			.push_back(data);
	}
}

/// State of one xHCI root hub port (`PORTSC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct XhciPortState {
	pub port_id: u8,
	pub connected: bool,
	pub enabled: bool,
	pub connect_status_change: bool,
	pub speed: Option<UsbSpeed>,
	pub slot_id: Option<u8>,
}

/// xHCI Device Slot lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum XhciSlotState {
	Disabled,
	Default,
	Addressed,
	Configured,
}

/// Active xHCI device slot.
pub struct XhciSlot {
	pub slot_id: u8,
	pub port_id: u8,
	pub device_address: u8,
	pub state: XhciSlotState,
	pub device: UsbDeviceModel,
}

/// `usbxhci.sys` xHCI host controller managing root hub ports, slots, addresses, and URBs.
pub struct XhciController {
	ports: Vec<XhciPortState>,
	slots: BTreeMap<u8, XhciSlot>,
	next_slot_id: u8,
	next_address: u8,
	urbs_completed: u64,
}

impl XhciController {
	/// Creates an xHCI controller with `num_ports` (1..=32) root hub ports.
	pub fn new(num_ports: u8) -> Result<Self, StorageUsbError> {
		if num_ports == 0 || num_ports > 32 {
			return Err(StorageUsbError::InvalidParameter);
		}
		let mut ports = Vec::with_capacity(num_ports as usize);
		for idx in 1..=num_ports {
			ports.push(XhciPortState {
				port_id: idx,
				connected: false,
				enabled: false,
				connect_status_change: false,
				speed: None,
				slot_id: None,
			});
		}
		Ok(Self {
			ports,
			slots: BTreeMap::new(),
			next_slot_id: 1,
			next_address: 1,
			urbs_completed: 0,
		})
	}

	pub fn port_state(&self, port_id: u8) -> Result<XhciPortState, StorageUsbError> {
		let idx = port_id
			.checked_sub(1)
			.ok_or(StorageUsbError::InvalidParameter)? as usize;
		self.ports
			.get(idx)
			.copied()
			.ok_or(StorageUsbError::InvalidParameter)
	}

	pub fn port_count(&self) -> u8 {
		self.ports.len() as u8
	}

	pub fn urbs_completed(&self) -> u64 {
		self.urbs_completed
	}

	pub fn slot(&self, slot_id: u8) -> Option<&XhciSlot> {
		self.slots.get(&slot_id)
	}

	pub fn slot_mut(&mut self, slot_id: u8) -> Option<&mut XhciSlot> {
		self.slots.get_mut(&slot_id)
	}

	/// Hotplug-attaches a USB device to root hub port `port_id` (1-based) and enables a slot.
	pub fn attach_device(
		&mut self,
		port_id: u8,
		device: UsbDeviceModel,
	) -> Result<u8, StorageUsbError> {
		let idx = port_id
			.checked_sub(1)
			.ok_or(StorageUsbError::InvalidParameter)? as usize;
		if self
			.ports
			.get(idx)
			.ok_or(StorageUsbError::InvalidParameter)?
			.connected
		{
			return Err(StorageUsbError::AlreadyExists);
		}

		let slot_id = self.allocate_slot_id()?;
		let speed = device.speed;
		let port = &mut self.ports[idx];
		port.connected = true;
		port.enabled = false;
		port.connect_status_change = true;
		port.speed = Some(speed);
		port.slot_id = Some(slot_id);

		self.slots.insert(
			slot_id,
			XhciSlot {
				slot_id,
				port_id,
				device_address: 0,
				state: XhciSlotState::Default,
				device,
			},
		);
		Ok(slot_id)
	}

	/// Hotplug-detaches the device on `port_id`, freeing its xHCI slot and raising CSC.
	pub fn detach_device(&mut self, port_id: u8) -> Result<(), StorageUsbError> {
		let idx = port_id
			.checked_sub(1)
			.ok_or(StorageUsbError::InvalidParameter)? as usize;
		let port = self
			.ports
			.get_mut(idx)
			.ok_or(StorageUsbError::InvalidParameter)?;
		if !port.connected {
			return Err(StorageUsbError::PortNotConnected);
		}
		if let Some(slot_id) = port.slot_id.take() {
			self.slots.remove(&slot_id);
		}
		port.connected = false;
		port.enabled = false;
		port.connect_status_change = true;
		port.speed = None;
		Ok(())
	}

	/// Resets a connected root hub port, enabling the link and returning its negotiated speed.
	pub fn reset_port(&mut self, port_id: u8) -> Result<UsbSpeed, StorageUsbError> {
		let idx = port_id
			.checked_sub(1)
			.ok_or(StorageUsbError::InvalidParameter)? as usize;
		let port = self
			.ports
			.get_mut(idx)
			.ok_or(StorageUsbError::InvalidParameter)?;
		if !port.connected {
			return Err(StorageUsbError::PortNotConnected);
		}
		port.enabled = true;
		port.speed.ok_or(StorageUsbError::PortNotConnected)
	}

	/// Clears the Port Connect Status Change (`CSC`) bit after hub processing.
	pub fn clear_port_csc(&mut self, port_id: u8) -> Result<(), StorageUsbError> {
		let idx = port_id
			.checked_sub(1)
			.ok_or(StorageUsbError::InvalidParameter)? as usize;
		let port = self
			.ports
			.get_mut(idx)
			.ok_or(StorageUsbError::InvalidParameter)?;
		port.connect_status_change = false;
		Ok(())
	}

	/// Executes the xHCI `Address Device` command, assigning a unique USB address (1..=127).
	pub fn assign_address(&mut self, slot_id: u8) -> Result<u8, StorageUsbError> {
		let addr = self.allocate_usb_address()?;
		let slot = self
			.slots
			.get_mut(&slot_id)
			.ok_or(StorageUsbError::NoSuchDevice)?;
		slot.device_address = addr;
		slot.state = XhciSlotState::Addressed;
		Ok(addr)
	}

	/// Submits a `Control`, `Bulk`, or `Interrupt` URB to the xHCI controller.
	pub fn submit_urb(&mut self, urb: &mut Urb) -> Result<usize, StorageUsbError> {
		let slot = match self.slots.get_mut(&urb.slot_id) {
			Some(s) => s,
			None => {
				urb.status = UrbStatus::DeviceNotResponding;
				return Err(StorageUsbError::NoSuchDevice);
			}
		};
		if urb.device_address != 0 && slot.device_address != urb.device_address {
			urb.status = UrbStatus::DeviceNotResponding;
			return Err(StorageUsbError::NoSuchDevice);
		}

		let transferred = match urb.transfer_type {
			UrbTransferType::Control(setup) => Self::handle_control_urb(slot, urb, setup)?,
			UrbTransferType::Bulk => Self::handle_bulk_urb(slot, urb)?,
			UrbTransferType::Interrupt => Self::handle_interrupt_urb(slot, urb)?,
		};

		urb.actual_length = transferred;
		urb.status = UrbStatus::Success;
		self.urbs_completed += 1;
		Ok(transferred)
	}

	fn handle_control_urb(
		slot: &mut XhciSlot,
		urb: &mut Urb,
		setup: UsbSetupPacket,
	) -> Result<usize, StorageUsbError> {
		match setup.b_request {
			USB_REQ_GET_DESCRIPTOR => {
				let desc_type = (setup.w_value >> 8) as u8;
				let desc_idx = (setup.w_value & 0xFF) as usize;
				let wire = match desc_type {
					USB_DESC_TYPE_DEVICE => slot.device.device_desc.to_bytes().to_vec(),
					USB_DESC_TYPE_CONFIGURATION => {
						let cfg = slot
							.device
							.config_descs
							.get(desc_idx)
							.ok_or(StorageUsbError::Stalled)?;
						cfg.to_bytes()
					}
					_ => {
						urb.status = UrbStatus::StallPid;
						return Err(StorageUsbError::Stalled);
					}
				};
				let copy_len = wire
					.len()
					.min(setup.w_length as usize)
					.min(urb.buffer.len());
				urb.buffer[..copy_len].copy_from_slice(&wire[..copy_len]);
				Ok(copy_len)
			}
			USB_REQ_SET_ADDRESS => {
				let addr = (setup.w_value & 0x7F) as u8;
				if addr == 0 {
					urb.status = UrbStatus::StallPid;
					return Err(StorageUsbError::InvalidParameter);
				}
				slot.device_address = addr;
				slot.state = XhciSlotState::Addressed;
				Ok(0)
			}
			USB_REQ_SET_CONFIGURATION => {
				let cfg_val = (setup.w_value & 0xFF) as u8;
				if cfg_val != 0
					&& !slot
						.device
						.config_descs
						.iter()
						.any(|c| c.configuration_value == cfg_val)
				{
					urb.status = UrbStatus::StallPid;
					return Err(StorageUsbError::Stalled);
				}
				slot.device.active_config = cfg_val;
				slot.state = if cfg_val == 0 {
					XhciSlotState::Addressed
				} else {
					XhciSlotState::Configured
				};
				Ok(0)
			}
			USB_REQ_GET_CONFIGURATION => {
				if urb.buffer.is_empty() {
					return Err(StorageUsbError::BufferTooSmall);
				}
				urb.buffer[0] = slot.device.active_config;
				Ok(1)
			}
			USB_REQ_GET_STATUS => {
				if urb.buffer.len() < 2 {
					return Err(StorageUsbError::BufferTooSmall);
				}
				urb.buffer[0] = 0x01; // Self-powered.
				urb.buffer[1] = 0x00;
				Ok(2)
			}
			_ => {
				urb.status = UrbStatus::StallPid;
				Err(StorageUsbError::Stalled)
			}
		}
	}

	fn handle_bulk_urb(slot: &mut XhciSlot, urb: &mut Urb) -> Result<usize, StorageUsbError> {
		if slot.state != XhciSlotState::Configured {
			urb.status = UrbStatus::StallPid;
			return Err(StorageUsbError::Stalled);
		}
		match urb.direction {
			UrbDirection::Out => {
				let data = urb.buffer.clone();
				let len = data.len();
				slot.device
					.bulk_out_received
					.entry(urb.endpoint)
					.or_default()
					.push(data);
				Ok(len)
			}
			UrbDirection::In => {
				let pkt = slot
					.device
					.bulk_in_queues
					.get_mut(&urb.endpoint)
					.and_then(|q| q.pop_front())
					.ok_or_else(|| {
						urb.status = UrbStatus::DeviceNotResponding;
						StorageUsbError::DeviceNotReady
					})?;
				let copy_len = pkt.len().min(urb.buffer.len());
				urb.buffer[..copy_len].copy_from_slice(&pkt[..copy_len]);
				Ok(copy_len)
			}
		}
	}

	fn handle_interrupt_urb(slot: &mut XhciSlot, urb: &mut Urb) -> Result<usize, StorageUsbError> {
		if slot.state != XhciSlotState::Configured {
			urb.status = UrbStatus::StallPid;
			return Err(StorageUsbError::Stalled);
		}
		match urb.direction {
			UrbDirection::In => {
				let pkt = slot
					.device
					.interrupt_in_queues
					.get_mut(&urb.endpoint)
					.and_then(|q| q.pop_front())
					.ok_or_else(|| {
						urb.status = UrbStatus::DeviceNotResponding;
						StorageUsbError::DeviceNotReady
					})?;
				let copy_len = pkt.len().min(urb.buffer.len());
				urb.buffer[..copy_len].copy_from_slice(&pkt[..copy_len]);
				Ok(copy_len)
			}
			UrbDirection::Out => {
				let len = urb.buffer.len();
				slot.device
					.bulk_out_received
					.entry(urb.endpoint)
					.or_default()
					.push(urb.buffer.clone());
				Ok(len)
			}
		}
	}

	fn allocate_slot_id(&mut self) -> Result<u8, StorageUsbError> {
		for _ in 0..64 {
			let cand = self.next_slot_id;
			self.next_slot_id = if self.next_slot_id >= 64 { 1 } else { self.next_slot_id + 1 };
			if !self.slots.contains_key(&cand) {
				return Ok(cand);
			}
		}
		Err(StorageUsbError::QueueFull)
	}

	fn allocate_usb_address(&mut self) -> Result<u8, StorageUsbError> {
		for _ in 0..127 {
			let cand = self.next_address;
			self.next_address = if self.next_address >= 127 { 1 } else { self.next_address + 1 };
			if !self.slots.values().any(|s| s.device_address == cand) {
				return Ok(cand);
			}
		}
		Err(StorageUsbError::QueueFull)
	}
}

/// Enumerated USB device record maintained by `usbhub3.sys`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnumeratedUsbDevice {
	pub port_id: u8,
	pub slot_id: u8,
	pub address: u8,
	pub speed: UsbSpeed,
	pub device_desc: UsbDeviceDescriptor,
	pub config_desc: UsbConfigDescriptor,
}

/// Hotplug event produced by `UsbHubDriver::poll_hotplug_events`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HotplugEvent {
	Attached {
		port_id: u8,
		slot_id: u8,
		address: u8,
		vendor_id: u16,
		product_id: u16,
	},
	Detached {
		port_id: u8,
		address: u8,
	},
}

/// `usbhub3.sys` root hub driver performing port reset, address assignment, descriptor
/// enumeration, configuration selection, and hotplug attach/detach tracking.
#[derive(Default)]
pub struct UsbHubDriver {
	devices: BTreeMap<u8, EnumeratedUsbDevice>,
}

impl UsbHubDriver {
	pub const fn new() -> Self {
		Self { devices: BTreeMap::new() }
	}

	pub fn device_on_port(&self, port_id: u8) -> Option<&EnumeratedUsbDevice> {
		self.devices.get(&port_id)
	}

	pub fn enumerated_count(&self) -> usize {
		self.devices.len()
	}

	/// Runs the full USB 3.x enumeration sequence on `port_id`:
	/// 1. Reset port
	/// 2. Assign xHCI USB device address
	/// 3. `GET_DESCRIPTOR(DEVICE)`
	/// 4. `GET_DESCRIPTOR(CONFIGURATION)`
	/// 5. `SET_CONFIGURATION`
	pub fn enumerate_port(
		&mut self,
		xhci: &mut XhciController,
		port_id: u8,
	) -> Result<EnumeratedUsbDevice, StorageUsbError> {
		let speed = xhci.reset_port(port_id)?;
		let port = xhci.port_state(port_id)?;
		let slot_id = port.slot_id.ok_or(StorageUsbError::PortNotConnected)?;
		let address = xhci.assign_address(slot_id)?;

		// Step 1: GET_DESCRIPTOR (Device).
		let mut dev_urb = Urb::control_in(
			slot_id,
			address,
			UsbSetupPacket {
				bm_request_type: 0x80,
				b_request: USB_REQ_GET_DESCRIPTOR,
				w_value: (USB_DESC_TYPE_DEVICE as u16) << 8,
				w_index: 0,
				w_length: UsbDeviceDescriptor::WIRE_LEN as u16,
			},
		);
		xhci.submit_urb(&mut dev_urb)?;
		let device_desc = UsbDeviceDescriptor::from_bytes(&dev_urb.buffer[..dev_urb.actual_length])?;

		// Step 2: GET_DESCRIPTOR (Configuration header to learn wTotalLength, then full config).
		let mut cfg_hdr_urb = Urb::control_in(
			slot_id,
			address,
			UsbSetupPacket {
				bm_request_type: 0x80,
				b_request: USB_REQ_GET_DESCRIPTOR,
				w_value: (USB_DESC_TYPE_CONFIGURATION as u16) << 8,
				w_index: 0,
				w_length: UsbConfigDescriptor::HEADER_LEN as u16,
			},
		);
		xhci.submit_urb(&mut cfg_hdr_urb)?;
		let total_len = u16::from_le_bytes([cfg_hdr_urb.buffer[2], cfg_hdr_urb.buffer[3]]);

		let mut cfg_full_urb = Urb::control_in(
			slot_id,
			address,
			UsbSetupPacket {
				bm_request_type: 0x80,
				b_request: USB_REQ_GET_DESCRIPTOR,
				w_value: (USB_DESC_TYPE_CONFIGURATION as u16) << 8,
				w_index: 0,
				w_length: total_len,
			},
		);
		xhci.submit_urb(&mut cfg_full_urb)?;
		let config_desc =
			UsbConfigDescriptor::from_bytes(&cfg_full_urb.buffer[..cfg_full_urb.actual_length])?;

		// Step 3: SET_CONFIGURATION.
		let mut set_cfg_urb = Urb::control_out(
			slot_id,
			address,
			UsbSetupPacket {
				bm_request_type: 0x00,
				b_request: USB_REQ_SET_CONFIGURATION,
				w_value: config_desc.configuration_value as u16,
				w_index: 0,
				w_length: 0,
			},
			Vec::new(),
		);
		xhci.submit_urb(&mut set_cfg_urb)?;
		xhci.clear_port_csc(port_id)?;

		let enumerated = EnumeratedUsbDevice {
			port_id,
			slot_id,
			address,
			speed,
			device_desc,
			config_desc,
		};
		self.devices.insert(port_id, enumerated.clone());
		Ok(enumerated)
	}

	/// Polls all root hub ports for Connect Status Change (CSC) events, enumerating newly
	/// attached devices and retiring detached ones.
	pub fn poll_hotplug_events(&mut self, xhci: &mut XhciController) -> Vec<HotplugEvent> {
		let mut events = Vec::new();
		for port_id in 1..=xhci.port_count() {
			let Ok(ps) = xhci.port_state(port_id) else {
				continue;
			};
			if !ps.connect_status_change {
				continue;
			}
			if ps.connected {
				if let Ok(dev) = self.enumerate_port(xhci, port_id) {
					events.push(HotplugEvent::Attached {
						port_id,
						slot_id: dev.slot_id,
						address: dev.address,
						vendor_id: dev.device_desc.id_vendor,
						product_id: dev.device_desc.id_product,
					});
				}
			} else {
				let _ = xhci.clear_port_csc(port_id);
				if let Some(old) = self.devices.remove(&port_id) {
					events.push(HotplugEvent::Detached {
						port_id,
						address: old.address,
					});
				}
			}
		}
		events
	}
}

// ============================================================================
// hdaudio.sys: Intel High Definition Audio Codec & DMA Stream Driver
// ============================================================================

// HDA 12-bit verbs.
pub const HDA_VERB_GET_PARAMETER: u16 = 0xF00;
pub const HDA_VERB_GET_CONN_SELECT: u16 = 0xF01;
pub const HDA_VERB_SET_CONN_SELECT: u16 = 0x701;
pub const HDA_VERB_GET_CONN_LIST_ENTRY: u16 = 0xF02;
pub const HDA_VERB_GET_CHANNEL_STREAM_ID: u16 = 0xF06;
pub const HDA_VERB_SET_CHANNEL_STREAM_ID: u16 = 0x706;
pub const HDA_VERB_GET_PIN_WIDGET_CTRL: u16 = 0xF07;
pub const HDA_VERB_SET_PIN_WIDGET_CTRL: u16 = 0x707;
pub const HDA_VERB_GET_STREAM_FORMAT: u16 = 0xA00;

// HDA 4-bit verbs (carry a 16-bit payload in bits 15:0).
pub const HDA_VERB_SET_STREAM_FORMAT: u16 = 0x2;
pub const HDA_VERB_SET_AMP_GAIN_MUTE: u16 = 0x3;
pub const HDA_VERB_GET_AMP_GAIN_MUTE: u16 = 0xB;

// HDA GET_PARAMETER parameter IDs.
pub const HDA_PARAM_VENDOR_ID: u8 = 0x00;
pub const HDA_PARAM_REVISION_ID: u8 = 0x02;
pub const HDA_PARAM_SUB_NODE_COUNT: u8 = 0x04;
pub const HDA_PARAM_FUNC_GROUP_TYPE: u8 = 0x05;
pub const HDA_PARAM_AUDIO_WIDGET_CAPS: u8 = 0x09;
pub const HDA_PARAM_PCM_SIZE_RATE: u8 = 0x0A;
pub const HDA_PARAM_PIN_CAPS: u8 = 0x0C;
pub const HDA_PARAM_CONN_LIST_LEN: u8 = 0x0E;
pub const HDA_PARAM_AMP_OUT_CAPS: u8 = 0x12;

/// Intel HDA 32-bit CORB command verb.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HdaVerb {
	pub codec_addr: u8,
	pub node_id: u8,
	/// Either a 4-bit verb (`0x2`, `0x3`, `0xB`) with a 16-bit payload, or a 12-bit verb
	/// (e.g. `0xF00`) with an 8-bit payload.
	pub verb: u16,
	pub payload: u16,
}

impl HdaVerb {
	pub const fn new_12bit(codec_addr: u8, node_id: u8, verb: u16, payload: u8) -> Self {
		Self {
			codec_addr: codec_addr & 0x0F,
			node_id,
			verb: verb & 0x0FFF,
			payload: payload as u16,
		}
	}

	pub const fn new_4bit(codec_addr: u8, node_id: u8, verb: u16, payload: u16) -> Self {
		Self {
			codec_addr: codec_addr & 0x0F,
			node_id,
			verb: verb & 0x000F,
			payload,
		}
	}

	pub const fn is_4bit(&self) -> bool {
		self.verb <= 0x0F
	}

	/// Encodes into the 32-bit HDA CORB command word.
	pub const fn encode(self) -> u32 {
		let cad = ((self.codec_addr as u32) & 0x0F) << 28;
		let nid = (self.node_id as u32) << 20;
		let body = if self.is_4bit() {
			(((self.verb as u32) & 0x0F) << 16) | (self.payload as u32)
		} else {
			(((self.verb as u32) & 0x0FFF) << 8) | ((self.payload as u32) & 0xFF)
		};
		cad | nid | body
	}

	/// Decodes a 32-bit HDA CORB command word.
	pub const fn decode(raw: u32) -> Self {
		let codec_addr = ((raw >> 28) & 0x0F) as u8;
		let node_id = ((raw >> 20) & 0xFF) as u8;
		let top4 = ((raw >> 16) & 0x0F) as u16;
		if top4 == HDA_VERB_SET_STREAM_FORMAT
			|| top4 == HDA_VERB_SET_AMP_GAIN_MUTE
			|| top4 == HDA_VERB_GET_AMP_GAIN_MUTE
		{
			Self {
				codec_addr,
				node_id,
				verb: top4,
				payload: (raw & 0xFFFF) as u16,
			}
		} else {
			Self {
				codec_addr,
				node_id,
				verb: ((raw >> 8) & 0x0FFF) as u16,
				payload: (raw & 0xFF) as u16,
			}
		}
	}
}

/// Decoded 16-bit HDA PCM stream format descriptor (`SDnFMT` / `SET_STREAM_FORMAT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HdaStreamFormat {
	/// `false` = 48 kHz base, `true` = 44.1 kHz base.
	pub base_44_1khz: bool,
	/// Sample rate multiplier (1..=4).
	pub mult: u8,
	/// Sample rate divisor (1..=8).
	pub div: u8,
	/// Bits per sample (8, 16, 20, 24, or 32).
	pub bits_per_sample: u8,
	/// Channel count (1..=16).
	pub channels: u8,
}

impl HdaStreamFormat {
	pub const fn pcm_48khz_16bit_stereo() -> Self {
		Self {
			base_44_1khz: false,
			mult: 1,
			div: 1,
			bits_per_sample: 16,
			channels: 2,
		}
	}

	pub const fn to_u16(self) -> u16 {
		let base = if self.base_44_1khz { 1u16 << 14 } else { 0 };
		let mult_bits = ((self.mult.saturating_sub(1) & 0x07) as u16) << 11;
		let div_bits = ((self.div.saturating_sub(1) & 0x07) as u16) << 8;
		let bits_code: u16 = match self.bits_per_sample {
			8 => 0,
			16 => 1,
			20 => 2,
			24 => 3,
			32 => 4,
			_ => 1,
		};
		let chan_bits = (self.channels.saturating_sub(1) & 0x0F) as u16;
		base | mult_bits | div_bits | (bits_code << 4) | chan_bits
	}

	pub const fn from_u16(raw: u16) -> Self {
		let base_44_1khz = (raw & (1 << 14)) != 0;
		let mult = (((raw >> 11) & 0x07) as u8) + 1;
		let div = (((raw >> 8) & 0x07) as u8) + 1;
		let bits_per_sample = match (raw >> 4) & 0x07 {
			0 => 8,
			1 => 16,
			2 => 20,
			3 => 24,
			4 => 32,
			_ => 16,
		};
		let channels = ((raw & 0x0F) as u8) + 1;
		Self { base_44_1khz, mult, div, bits_per_sample, channels }
	}

	pub const fn sample_rate_hz(self) -> u32 {
		let base = if self.base_44_1khz { 44_100u32 } else { 48_000u32 };
		let d = if self.div == 0 { 1 } else { self.div as u32 };
		(base * (self.mult as u32)) / d
	}

	pub const fn frame_bytes(self) -> usize {
		let container_bytes = if self.bits_per_sample <= 8 {
			1
		} else if self.bits_per_sample <= 16 {
			2
		} else {
			4
		};
		container_bytes * (self.channels as usize)
	}
}

/// HDA Audio Function Group widget classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum HdaWidgetType {
	AudioOutputDac = 0x0,
	AudioInputAdc = 0x1,
	AudioMixer = 0x2,
	AudioSelector = 0x3,
	PinComplex = 0x4,
	PowerWidget = 0x5,
}

/// Per-widget amplifier gain and mute state (left & right channels).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HdaAmpState {
	pub left_gain: u8,
	pub right_gain: u8,
	pub left_muted: bool,
	pub right_muted: bool,
}

impl Default for HdaAmpState {
	fn default() -> Self {
		Self {
			left_gain: 0x3F,
			right_gain: 0x3F,
			left_muted: false,
			right_muted: false,
		}
	}
}

/// One node in an HDA codec's widget graph.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HdaWidget {
	pub nid: u8,
	pub widget_type: HdaWidgetType,
	pub stream_format: u16,
	pub stream_tag: u8,
	pub channel: u8,
	pub amp_out: HdaAmpState,
	pub amp_in: HdaAmpState,
	pub pin_ctrl: u8,
	/// Upstream node IDs connected to this widget's input(s).
	pub connections: Vec<u8>,
	pub selected_connection: usize,
}

/// Emulated Intel HDA codec with widget graph (e.g. DAC -> Pin Complex).
#[derive(Debug, Clone)]
pub struct HdaCodec {
	pub codec_addr: u8,
	pub vendor_id: u32,
	pub revision_id: u32,
	pub widgets: BTreeMap<u8, HdaWidget>,
}

impl HdaCodec {
	/// Builds a standard stereo playback + capture HDA codec topology:
	/// - NID `0x02`: Audio Output DAC
	/// - NID `0x0C`: Audio Mixer (connected to `0x02`)
	/// - NID `0x14`: Line-Out Pin Complex (connected to `0x02`, `0x0C`)
	/// - NID `0x18`: Microphone Pin Complex
	/// - NID `0x08`: Audio Input ADC (connected to `0x18`)
	pub fn default_stereo(codec_addr: u8) -> Self {
		let mut widgets = BTreeMap::new();
		widgets.insert(
			0x02,
			HdaWidget {
				nid: 0x02,
				widget_type: HdaWidgetType::AudioOutputDac,
				stream_format: HdaStreamFormat::pcm_48khz_16bit_stereo().to_u16(),
				stream_tag: 0,
				channel: 0,
				amp_out: HdaAmpState::default(),
				amp_in: HdaAmpState::default(),
				pin_ctrl: 0,
				connections: Vec::new(),
				selected_connection: 0,
			},
		);
		widgets.insert(
			0x0C,
			HdaWidget {
				nid: 0x0C,
				widget_type: HdaWidgetType::AudioMixer,
				stream_format: 0,
				stream_tag: 0,
				channel: 0,
				amp_out: HdaAmpState::default(),
				amp_in: HdaAmpState::default(),
				pin_ctrl: 0,
				connections: vec![0x02],
				selected_connection: 0,
			},
		);
		widgets.insert(
			0x14,
			HdaWidget {
				nid: 0x14,
				widget_type: HdaWidgetType::PinComplex,
				stream_format: 0,
				stream_tag: 0,
				channel: 0,
				amp_out: HdaAmpState::default(),
				amp_in: HdaAmpState::default(),
				pin_ctrl: 0x40, // Out Enable.
				connections: vec![0x02, 0x0C],
				selected_connection: 0,
			},
		);
		widgets.insert(
			0x18,
			HdaWidget {
				nid: 0x18,
				widget_type: HdaWidgetType::PinComplex,
				stream_format: 0,
				stream_tag: 0,
				channel: 0,
				amp_out: HdaAmpState::default(),
				amp_in: HdaAmpState::default(),
				pin_ctrl: 0x20, // In Enable.
				connections: Vec::new(),
				selected_connection: 0,
			},
		);
		widgets.insert(
			0x08,
			HdaWidget {
				nid: 0x08,
				widget_type: HdaWidgetType::AudioInputAdc,
				stream_format: HdaStreamFormat::pcm_48khz_16bit_stereo().to_u16(),
				stream_tag: 0,
				channel: 0,
				amp_out: HdaAmpState::default(),
				amp_in: HdaAmpState::default(),
				pin_ctrl: 0,
				connections: vec![0x18],
				selected_connection: 0,
			},
		);
		Self {
			codec_addr,
			vendor_id: 0x10EC_0887, // Realtek ALC887-compatible ID.
			revision_id: 0x0010_0302,
			widgets,
		}
	}

	/// Traces the active playback path from `pin_nid` upstream to its source DAC, returning
	/// the ordered node list `[dac_nid, ..., pin_nid]`.
	pub fn resolve_output_path(&self, pin_nid: u8) -> Result<Vec<u8>, StorageUsbError> {
		let mut rev_path = Vec::new();
		let mut cur = pin_nid;
		for _ in 0..16 {
			let widget = self.widgets.get(&cur).ok_or(StorageUsbError::NotFound)?;
			rev_path.push(cur);
			if widget.widget_type == HdaWidgetType::AudioOutputDac {
				rev_path.reverse();
				return Ok(rev_path);
			}
			let next = *widget
				.connections
				.get(widget.selected_connection)
				.ok_or(StorageUsbError::NotFound)?;
			cur = next;
		}
		Err(StorageUsbError::NotFound)
	}
}

/// DMA PCM ring buffer playback state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HdaStreamState {
	Stopped,
	Running,
	Paused,
}

/// One Buffer Descriptor List (`BDL`) entry in an HDA DMA stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HdaBdlEntry {
	pub address: u64,
	pub length: u32,
	pub ioc: bool,
}

/// HDA DMA PCM ring buffer stream (`SDn` engine).
#[derive(Debug, Clone)]
pub struct HdaDmaStream {
	pub stream_tag: u8,
	pub format: HdaStreamFormat,
	pub state: HdaStreamState,
	ring_buffer: Vec<u8>,
	bdl: Vec<HdaBdlEntry>,
	write_pos: usize,
	read_pos: usize,
	buffered_bytes: usize,
	link_position: u64,
	frames_consumed: u64,
	underruns: u64,
	ioc_interrupts: u64,
}

impl HdaDmaStream {
	/// Creates a new DMA PCM ring buffer of `buffer_bytes` split across `bdl_entries`
	/// evenly sized BDL entries (each with IOC enabled).
	pub fn new(
		stream_tag: u8,
		format: HdaStreamFormat,
		buffer_bytes: usize,
		bdl_entries: usize,
	) -> Result<Self, StorageUsbError> {
		if stream_tag == 0 || stream_tag > 15 || buffer_bytes == 0 || bdl_entries == 0 {
			return Err(StorageUsbError::InvalidParameter);
		}
		if (buffer_bytes % bdl_entries) != 0 {
			return Err(StorageUsbError::InvalidParameter);
		}
		let seg_len = (buffer_bytes / bdl_entries) as u32;
		let mut bdl = Vec::with_capacity(bdl_entries);
		for i in 0..bdl_entries {
			bdl.push(HdaBdlEntry {
				address: 0x0010_0000 + (i as u64) * (seg_len as u64),
				length: seg_len,
				ioc: true,
			});
		}
		Ok(Self {
			stream_tag,
			format,
			state: HdaStreamState::Stopped,
			ring_buffer: vec![0u8; buffer_bytes],
			bdl,
			write_pos: 0,
			read_pos: 0,
			buffered_bytes: 0,
			link_position: 0,
			frames_consumed: 0,
			underruns: 0,
			ioc_interrupts: 0,
		})
	}

	pub fn capacity(&self) -> usize {
		self.ring_buffer.len()
	}

	pub fn buffered_bytes(&self) -> usize {
		self.buffered_bytes
	}

	pub fn free_bytes(&self) -> usize {
		self.ring_buffer.len() - self.buffered_bytes
	}

	pub fn link_position(&self) -> u64 {
		self.link_position
	}

	pub fn frames_consumed(&self) -> u64 {
		self.frames_consumed
	}

	pub fn underruns(&self) -> u64 {
		self.underruns
	}

	pub fn ioc_interrupts(&self) -> u64 {
		self.ioc_interrupts
	}

	pub fn bdl(&self) -> &[HdaBdlEntry] {
		&self.bdl
	}

	pub fn start(&mut self) {
		self.state = HdaStreamState::Running;
	}

	pub fn pause(&mut self) {
		if self.state == HdaStreamState::Running {
			self.state = HdaStreamState::Paused;
		}
	}

	pub fn stop(&mut self) {
		self.state = HdaStreamState::Stopped;
	}

	pub fn reset(&mut self) {
		self.state = HdaStreamState::Stopped;
		self.write_pos = 0;
		self.read_pos = 0;
		self.buffered_bytes = 0;
		self.link_position = 0;
		self.ring_buffer.fill(0);
	}

	/// Writes PCM sample bytes into the circular DMA ring buffer. Returns bytes written.
	pub fn write_pcm(&mut self, samples: &[u8]) -> usize {
		let to_write = samples.len().min(self.free_bytes());
		let cap = self.ring_buffer.len();
		for &b in &samples[..to_write] {
			self.ring_buffer[self.write_pos] = b;
			self.write_pos = (self.write_pos + 1) % cap;
		}
		self.buffered_bytes += to_write;
		to_write
	}

	/// Advances the HDA DMA engine by `bytes`, draining PCM samples from the ring buffer,
	/// updating `link_position`, firing IOC interrupts on BDL boundary crossings, and
	/// counting underruns if the stream is starved.
	pub fn advance_dma(
		&mut self,
		bytes: usize,
		mut out_rendered: Option<&mut Vec<u8>>,
	) -> Result<usize, StorageUsbError> {
		if self.state != HdaStreamState::Running {
			return Err(StorageUsbError::DeviceNotReady);
		}
		let cap = self.ring_buffer.len();
		let seg_len = self.bdl[0].length as usize;
		let to_drain = bytes.min(self.buffered_bytes);
		if to_drain < bytes {
			self.underruns += 1;
		}

		let prev_seg = self.link_position / (seg_len as u64);
		for _ in 0..to_drain {
			let b = self.ring_buffer[self.read_pos];
			self.read_pos = (self.read_pos + 1) % cap;
			if let Some(ref mut out) = out_rendered {
				out.push(b);
			}
		}
		self.buffered_bytes -= to_drain;
		self.link_position += to_drain as u64;

		let frame_bytes = self.format.frame_bytes().max(1) as u64;
		self.frames_consumed += (to_drain as u64) / frame_bytes;

		let new_seg = self.link_position / (seg_len as u64);
		if new_seg > prev_seg {
			self.ioc_interrupts += new_seg - prev_seg;
		}
		Ok(to_drain)
	}
}

/// `hdaudio.sys` Intel HD Audio controller and codec driver.
#[derive(Default)]
pub struct HdAudioDriver {
	codecs: BTreeMap<u8, HdaCodec>,
	streams: BTreeMap<u8, HdaDmaStream>,
	corb_commands: u64,
	rirb_responses: u64,
}

impl HdAudioDriver {
	pub const fn new() -> Self {
		Self {
			codecs: BTreeMap::new(),
			streams: BTreeMap::new(),
			corb_commands: 0,
			rirb_responses: 0,
		}
	}

	pub fn attach_codec(&mut self, codec: HdaCodec) {
		self.codecs.insert(codec.codec_addr, codec);
	}

	pub fn codec(&self, codec_addr: u8) -> Option<&HdaCodec> {
		self.codecs.get(&codec_addr)
	}

	pub fn create_stream(
		&mut self,
		stream_tag: u8,
		format: HdaStreamFormat,
		buffer_bytes: usize,
		bdl_entries: usize,
	) -> Result<(), StorageUsbError> {
		if self.streams.contains_key(&stream_tag) {
			return Err(StorageUsbError::AlreadyExists);
		}
		let stream = HdaDmaStream::new(stream_tag, format, buffer_bytes, bdl_entries)?;
		self.streams.insert(stream_tag, stream);
		Ok(())
	}

	pub fn stream(&self, stream_tag: u8) -> Option<&HdaDmaStream> {
		self.streams.get(&stream_tag)
	}

	pub fn stream_mut(&mut self, stream_tag: u8) -> Option<&mut HdaDmaStream> {
		self.streams.get_mut(&stream_tag)
	}

	pub fn corb_commands(&self) -> u64 {
		self.corb_commands
	}

	pub fn rirb_responses(&self) -> u64 {
		self.rirb_responses
	}

	/// Dispatches a raw 32-bit CORB command word and returns the 32-bit RIRB response.
	pub fn dispatch_raw_verb(&mut self, raw: u32) -> Result<u32, StorageUsbError> {
		self.dispatch_verb(HdaVerb::decode(raw))
	}

	/// Dispatches a structured `HdaVerb` to the addressed codec and node.
	pub fn dispatch_verb(&mut self, verb: HdaVerb) -> Result<u32, StorageUsbError> {
		let codec = self
			.codecs
			.get_mut(&verb.codec_addr)
			.ok_or(StorageUsbError::NoSuchDevice)?;
		self.corb_commands += 1;

		let resp = match verb.verb {
			HDA_VERB_GET_PARAMETER => {
				let param = (verb.payload & 0xFF) as u8;
				match param {
					HDA_PARAM_VENDOR_ID => codec.vendor_id,
					HDA_PARAM_REVISION_ID => codec.revision_id,
					HDA_PARAM_SUB_NODE_COUNT => {
						let start = codec.widgets.keys().next().copied().unwrap_or(0) as u32;
						let count = codec.widgets.len() as u32;
						(start << 16) | count
					}
					HDA_PARAM_FUNC_GROUP_TYPE => 0x0000_0001, // Audio Function Group.
					HDA_PARAM_AUDIO_WIDGET_CAPS => {
						let w = codec
							.widgets
							.get(&verb.node_id)
							.ok_or(StorageUsbError::NotFound)?;
						((w.widget_type as u32) << 20) | 0x0000_040D // Stereo + OutAmp + FormatOverride.
					}
					HDA_PARAM_PCM_SIZE_RATE => 0x000E_0560, // 16/20/24-bit, 44.1/48/96/192 kHz.
					HDA_PARAM_PIN_CAPS => 0x0000_0037, // Output + Input + Presence Detect.
					HDA_PARAM_CONN_LIST_LEN => {
						let w = codec
							.widgets
							.get(&verb.node_id)
							.ok_or(StorageUsbError::NotFound)?;
						w.connections.len() as u32
					}
					HDA_PARAM_AMP_OUT_CAPS => 0x8003_7F7F, // Mute-capable, 0..127 steps.
					_ => return Err(StorageUsbError::Unsupported),
				}
			}
			HDA_VERB_SET_STREAM_FORMAT => {
				let w = codec
					.widgets
					.get_mut(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				w.stream_format = verb.payload;
				0
			}
			HDA_VERB_GET_STREAM_FORMAT => {
				let w = codec
					.widgets
					.get(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				w.stream_format as u32
			}
			HDA_VERB_SET_AMP_GAIN_MUTE => {
				let w = codec
					.widgets
					.get_mut(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				let p = verb.payload;
				let set_output = (p & (1 << 15)) != 0;
				let set_input = (p & (1 << 14)) != 0;
				let set_left = (p & (1 << 13)) != 0;
				let set_right = (p & (1 << 12)) != 0;
				let mute = (p & (1 << 7)) != 0;
				let gain = (p & 0x7F) as u8;
				if set_output {
					if set_left {
						w.amp_out.left_gain = gain;
						w.amp_out.left_muted = mute;
					}
					if set_right {
						w.amp_out.right_gain = gain;
						w.amp_out.right_muted = mute;
					}
				}
				if set_input {
					if set_left {
						w.amp_in.left_gain = gain;
						w.amp_in.left_muted = mute;
					}
					if set_right {
						w.amp_in.right_gain = gain;
						w.amp_in.right_muted = mute;
					}
				}
				0
			}
			HDA_VERB_GET_AMP_GAIN_MUTE => {
				let w = codec
					.widgets
					.get(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				let p = verb.payload;
				let is_output = (p & (1 << 15)) != 0;
				let is_left = (p & (1 << 13)) != 0;
				let amp = if is_output { w.amp_out } else { w.amp_in };
				let (gain, muted) = if is_left {
					(amp.left_gain, amp.left_muted)
				} else {
					(amp.right_gain, amp.right_muted)
				};
				((muted as u32) << 7) | (gain as u32)
			}
			HDA_VERB_SET_CHANNEL_STREAM_ID => {
				let w = codec
					.widgets
					.get_mut(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				w.stream_tag = ((verb.payload >> 4) & 0x0F) as u8;
				w.channel = (verb.payload & 0x0F) as u8;
				0
			}
			HDA_VERB_GET_CHANNEL_STREAM_ID => {
				let w = codec
					.widgets
					.get(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				(((w.stream_tag as u32) & 0x0F) << 4) | ((w.channel as u32) & 0x0F)
			}
			HDA_VERB_SET_PIN_WIDGET_CTRL => {
				let w = codec
					.widgets
					.get_mut(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				w.pin_ctrl = (verb.payload & 0xFF) as u8;
				0
			}
			HDA_VERB_GET_PIN_WIDGET_CTRL => {
				let w = codec
					.widgets
					.get(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				w.pin_ctrl as u32
			}
			HDA_VERB_SET_CONN_SELECT => {
				let w = codec
					.widgets
					.get_mut(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				let idx = (verb.payload & 0xFF) as usize;
				if idx >= w.connections.len() {
					return Err(StorageUsbError::InvalidParameter);
				}
				w.selected_connection = idx;
				0
			}
			HDA_VERB_GET_CONN_SELECT => {
				let w = codec
					.widgets
					.get(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				w.selected_connection as u32
			}
			HDA_VERB_GET_CONN_LIST_ENTRY => {
				let w = codec
					.widgets
					.get(&verb.node_id)
					.ok_or(StorageUsbError::NotFound)?;
				let start = (verb.payload & 0xFF) as usize;
				let mut packed = 0u32;
				for i in 0..4 {
					if let Some(&nid) = w.connections.get(start + i) {
						packed |= (nid as u32) << (i * 8);
					}
				}
				packed
			}
			_ => return Err(StorageUsbError::Unsupported),
		};

		self.rirb_responses += 1;
		Ok(resp)
	}

	/// Configures a DAC -> Pin Complex playback route via standard HDA verbs and binds
	/// the DAC to `stream_tag` and `format`.
	pub fn configure_playback_route(
		&mut self,
		codec_addr: u8,
		dac_nid: u8,
		pin_nid: u8,
		stream_tag: u8,
		format: HdaStreamFormat,
	) -> Result<Vec<u8>, StorageUsbError> {
		self.dispatch_verb(HdaVerb::new_4bit(
			codec_addr,
			dac_nid,
			HDA_VERB_SET_STREAM_FORMAT,
			format.to_u16(),
		))?;
		self.dispatch_verb(HdaVerb::new_12bit(
			codec_addr,
			dac_nid,
			HDA_VERB_SET_CHANNEL_STREAM_ID,
			(stream_tag << 4) & 0xF0,
		))?;
		self.dispatch_verb(HdaVerb::new_12bit(
			codec_addr,
			pin_nid,
			HDA_VERB_SET_PIN_WIDGET_CTRL,
			0x40, // Output Enable.
		))?;
		let codec = self
			.codecs
			.get(&codec_addr)
			.ok_or(StorageUsbError::NoSuchDevice)?;
		codec.resolve_output_path(pin_nid)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn sample_usb_mass_storage_device() -> UsbDeviceModel {
		let dev_desc = UsbDeviceDescriptor {
			bcd_usb: 0x0300,
			device_class: 0x00,
			device_subclass: 0x00,
			device_protocol: 0x00,
			max_packet_size0: 9,
			id_vendor: 0x1234,
			id_product: 0x5678,
			bcd_device: 0x0100,
			i_manufacturer: 1,
			i_product: 2,
			i_serial_number: 3,
			num_configurations: 1,
		};
		let cfg_desc = UsbConfigDescriptor {
			configuration_value: 1,
			attributes: 0x80,
			max_power: 50,
			interfaces: vec![UsbInterfaceDescriptor {
				interface_number: 0,
				alternate_setting: 0,
				interface_class: 0x08, // Mass Storage.
				interface_subclass: 0x06,
				interface_protocol: 0x50,
				endpoints: vec![
					UsbEndpointDescriptor {
						endpoint_address: 0x81,
						attributes: USB_EP_TYPE_BULK,
						max_packet_size: 1024,
						interval: 0,
					},
					UsbEndpointDescriptor {
						endpoint_address: 0x02,
						attributes: USB_EP_TYPE_BULK,
						max_packet_size: 1024,
						interval: 0,
					},
					UsbEndpointDescriptor {
						endpoint_address: 0x83,
						attributes: USB_EP_TYPE_INTERRUPT,
						max_packet_size: 64,
						interval: 4,
					},
				],
			}],
		};
		UsbDeviceModel::new(UsbSpeed::SuperSpeed, dev_desc, vec![cfg_desc])
	}

	#[test]
	fn xhci_hub_hotplug_enumeration_and_urb_transfers() {
		let mut xhci = XhciController::new(4).unwrap();
		let mut hub = UsbHubDriver::new();

		// Hotplug attach on port 2.
		let slot_id = xhci.attach_device(2, sample_usb_mass_storage_device()).unwrap();
		let events = hub.poll_hotplug_events(&mut xhci);
		assert_eq!(events.len(), 1);
		let addr = match events[0] {
			HotplugEvent::Attached { port_id, slot_id: s, address, vendor_id, product_id } => {
				assert_eq!(port_id, 2);
				assert_eq!(s, slot_id);
				assert_eq!(vendor_id, 0x1234);
				assert_eq!(product_id, 0x5678);
				assert!(address >= 1);
				address
			}
			_ => panic!("expected Attached event"),
		};
		assert_eq!(hub.enumerated_count(), 1);

		// Bulk OUT + Bulk IN + Interrupt IN URBs.
		let mut bulk_out = Urb::bulk(slot_id, addr, 0x02, UrbDirection::Out, b"CBW-CMD".to_vec());
		assert_eq!(xhci.submit_urb(&mut bulk_out).unwrap(), 7);
		assert_eq!(bulk_out.status, UrbStatus::Success);

		xhci.slot_mut(slot_id)
			.unwrap()
			.device
			.push_bulk_in(0x81, b"CSW-OK".to_vec());
		let mut bulk_in = Urb::bulk(slot_id, addr, 0x81, UrbDirection::In, vec![0u8; 16]);
		let n = xhci.submit_urb(&mut bulk_in).unwrap();
		assert_eq!(&bulk_in.buffer[..n], b"CSW-OK");

		xhci.slot_mut(slot_id)
			.unwrap()
			.device
			.push_interrupt_in(0x83, vec![0xDE, 0xAD]);
		let mut irq_in = Urb::interrupt_in(slot_id, addr, 0x83, 8);
		let m = xhci.submit_urb(&mut irq_in).unwrap();
		assert_eq!(&irq_in.buffer[..m], &[0xDE, 0xAD]);

		// Hotplug detach on port 2.
		xhci.detach_device(2).unwrap();
		let detach_events = hub.poll_hotplug_events(&mut xhci);
		assert_eq!(
			detach_events,
			vec![HotplugEvent::Detached { port_id: 2, address: addr }]
		);
		assert_eq!(hub.enumerated_count(), 0);
	}

	#[test]
	fn hdaudio_verbs_widget_graph_and_dma_pcm_ring() {
		let mut hda = HdAudioDriver::new();
		hda.attach_codec(HdaCodec::default_stereo(0));

		// Query vendor ID via raw encoded GET_PARAMETER verb.
		let v_vendor = HdaVerb::new_12bit(0, 0x00, HDA_VERB_GET_PARAMETER, HDA_PARAM_VENDOR_ID);
		assert_eq!(hda.dispatch_raw_verb(v_vendor.encode()).unwrap(), 0x10EC_0887);

		// Set output amp gain = 0x55 (unmuted) on both left & right of DAC 0x02.
		let amp_payload: u16 = (1 << 15) | (1 << 13) | (1 << 12) | 0x55;
		hda.dispatch_verb(HdaVerb::new_4bit(0, 0x02, HDA_VERB_SET_AMP_GAIN_MUTE, amp_payload))
			.unwrap();
		let read_left = hda
			.dispatch_verb(HdaVerb::new_4bit(
				0,
				0x02,
				HDA_VERB_GET_AMP_GAIN_MUTE,
				(1 << 15) | (1 << 13),
			))
			.unwrap();
		assert_eq!(read_left, 0x55);

		// Configure DAC 0x02 -> Pin Complex 0x14 playback route.
		let fmt = HdaStreamFormat::pcm_48khz_16bit_stereo();
		let path = hda.configure_playback_route(0, 0x02, 0x14, 1, fmt).unwrap();
		assert_eq!(path, vec![0x02, 0x14]);

		// Switch Pin 0x14 to route through Mixer 0x0C (connection index 1) -> DAC 0x02.
		hda.dispatch_verb(HdaVerb::new_12bit(0, 0x14, HDA_VERB_SET_CONN_SELECT, 1))
			.unwrap();
		assert_eq!(hda.codec(0).unwrap().resolve_output_path(0x14).unwrap(), vec![0x02, 0x0C, 0x14]);

		// Create DMA PCM stream (4096-byte ring, 4 x 1024-byte BDL entries) and stream audio.
		hda.create_stream(1, fmt, 4096, 4).unwrap();
		let stream = hda.stream_mut(1).unwrap();
		let pcm_in = vec![0x7Fu8; 2048];
		assert_eq!(stream.write_pcm(&pcm_in), 2048);
		stream.start();

		let mut rendered = Vec::new();
		assert_eq!(stream.advance_dma(1536, Some(&mut rendered)).unwrap(), 1536);
		assert_eq!(rendered.len(), 1536);
		assert_eq!(stream.link_position(), 1536);
		assert_eq!(stream.frames_consumed(), 1536 / 4); // 16-bit stereo = 4 bytes/frame.
		assert_eq!(stream.ioc_interrupts(), 1); // Crossed first 1024-byte BDL boundary.
		assert_eq!(stream.buffered_bytes(), 512);
	}
}
