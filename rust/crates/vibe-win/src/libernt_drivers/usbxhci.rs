//! Clean-room USB 3.0 xHCI Host Controller driver (`usbxhci.sys`), ported from
//! LiberNT's `drivers/usb` architecture.
//!
//! Covers:
//! - Command Ring, Event Ring, and per-endpoint Transfer Rings with TRB
//!   enqueue/dequeue and producer/consumer cycle-bit wraparound.
//! - Device Context Base Address Array (DCBAA).
//! - Slot and Endpoint state machine (`EnableSlot`, `AddressDevice`,
//!   `ConfigureEndpoint`).
//! - USB 3.0 HID and Mass Storage device descriptor enumeration.

use super::alloc::collections::BTreeMap;
use super::alloc::string::{String, ToString};
use super::alloc::vec;
use super::alloc::vec::Vec;

pub const TRB_TYPE_NORMAL: u8 = 1;
pub const TRB_TYPE_SETUP_STAGE: u8 = 2;
pub const TRB_TYPE_DATA_STAGE: u8 = 3;
pub const TRB_TYPE_STATUS_STAGE: u8 = 4;
pub const TRB_TYPE_LINK: u8 = 6;
pub const TRB_TYPE_NOOP: u8 = 8;

pub const TRB_TYPE_ENABLE_SLOT_CMD: u8 = 9;
pub const TRB_TYPE_DISABLE_SLOT_CMD: u8 = 10;
pub const TRB_TYPE_ADDRESS_DEVICE_CMD: u8 = 11;
pub const TRB_TYPE_CONFIGURE_ENDPOINT_CMD: u8 = 12;
pub const TRB_TYPE_RESET_ENDPOINT_CMD: u8 = 14;
pub const TRB_TYPE_NOOP_CMD: u8 = 23;

pub const TRB_TYPE_TRANSFER_EVENT: u8 = 32;
pub const TRB_TYPE_COMMAND_COMPLETION_EVENT: u8 = 33;
pub const TRB_TYPE_PORT_STATUS_CHANGE_EVENT: u8 = 34;

pub const COMP_CODE_SUCCESS: u8 = 1;
pub const COMP_CODE_TRB_ERROR: u8 = 5;
pub const COMP_CODE_NO_SLOTS_AVAILABLE: u8 = 9;
pub const COMP_CODE_SLOT_NOT_ENABLED: u8 = 11;
pub const COMP_CODE_ENDPOINT_NOT_ENABLED: u8 = 12;
pub const COMP_CODE_CONTEXT_STATE_ERROR: u8 = 19;

pub const USB_DESC_TYPE_DEVICE: u8 = 1;
pub const USB_DESC_TYPE_CONFIGURATION: u8 = 2;
pub const USB_DESC_TYPE_INTERFACE: u8 = 4;
pub const USB_DESC_TYPE_ENDPOINT: u8 = 5;

pub const USB_CLASS_HID: u8 = 0x03;
pub const USB_CLASS_MASS_STORAGE: u8 = 0x08;

const DEFAULT_CMD_RING_ADDR: u64 = 0x0010_0000;
const DEFAULT_EVT_RING_ADDR: u64 = 0x0011_0000;
const DEFAULT_DEV_CTX_BASE: u64 = 0x0020_0000;
const DEFAULT_XFER_RING_BASE: u64 = 0x0030_0000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XhciError {
    ControllerHalted,
    RingFull,
    NoSlotsAvailable,
    InvalidSlot(u8),
    InvalidPort(u8),
    NoDeviceOnPort(u8),
    InvalidSlotState {
        slot_id: u8,
        expected: SlotState,
        actual: SlotState,
    },
    EndpointNotFound {
        slot_id: u8,
        ep_id: u8,
    },
    CommandFailed {
        trb_type: u8,
        completion_code: u8,
    },
    UnsupportedDescriptor(u8),
}

/// 16-byte xHCI Transfer Request Block (TRB).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Trb {
    pub parameter: u64,
    pub status: u32,
    pub control: u32,
}

impl Trb {
    pub fn new(trb_type: u8, parameter: u64, status: u32, flags: u32) -> Self {
        let control = ((trb_type as u32 & 0x3F) << 10) | (flags & !0x0000_FC01);
        Self {
            parameter,
            status,
            control,
        }
    }

    pub fn cycle_bit(&self) -> bool {
        (self.control & 1) != 0
    }

    pub fn set_cycle_bit(&mut self, cycle: bool) {
        if cycle {
            self.control |= 1;
        } else {
            self.control &= !1;
        }
    }

    pub fn trb_type(&self) -> u8 {
        ((self.control >> 10) & 0x3F) as u8
    }

    pub fn slot_id(&self) -> u8 {
        ((self.control >> 24) & 0xFF) as u8
    }

    pub fn set_slot_id(&mut self, slot_id: u8) {
        self.control = (self.control & 0x00FF_FFFF) | ((slot_id as u32) << 24);
    }

    pub fn endpoint_id(&self) -> u8 {
        ((self.control >> 16) & 0x1F) as u8
    }

    pub fn set_endpoint_id(&mut self, ep_id: u8) {
        self.control = (self.control & !0x001F_0000) | (((ep_id as u32) & 0x1F) << 16);
    }

    pub fn completion_code(&self) -> u8 {
        ((self.status >> 24) & 0xFF) as u8
    }

    pub fn command_completion_event(cmd_trb_ptr: u64, completion_code: u8, slot_id: u8) -> Self {
        let status = (completion_code as u32) << 24;
        let mut trb = Self::new(TRB_TYPE_COMMAND_COMPLETION_EVENT, cmd_trb_ptr, status, 0);
        trb.set_slot_id(slot_id);
        trb
    }

    pub fn transfer_event(trb_ptr: u64, completion_code: u8, slot_id: u8, ep_id: u8) -> Self {
        let status = (completion_code as u32) << 24;
        let mut trb = Self::new(TRB_TYPE_TRANSFER_EVENT, trb_ptr, status, 0);
        trb.set_slot_id(slot_id);
        trb.set_endpoint_id(ep_id);
        trb
    }

    pub fn port_status_change_event(port_id: u8) -> Self {
        let param = (port_id as u64) << 24;
        let status = (COMP_CODE_SUCCESS as u32) << 24;
        Self::new(TRB_TYPE_PORT_STATUS_CHANGE_EVENT, param, status, 0)
    }
}

/// Circular TRB ring with Link TRB wraparound and Producer/Consumer Cycle State (PCS/CCS).
#[derive(Debug, Clone)]
pub struct TrbRing {
    pub base_addr: u64,
    pub trbs: Vec<Trb>,
    pub enqueue_index: usize,
    pub dequeue_index: usize,
    pub producer_cycle: bool,
    pub consumer_cycle: bool,
    pub wrap_count: u64,
}

impl TrbRing {
    /// Creates a ring with `usable_slots` entries plus 1 trailing Link TRB slot.
    pub fn new(base_addr: u64, usable_slots: usize) -> Self {
        let usable = usable_slots.max(2);
        let mut trbs = vec![Trb::default(); usable + 1];
        // Last slot holds a Link TRB pointing back to `base_addr` with Toggle Cycle (TC=bit 1).
        trbs[usable] = Trb::new(TRB_TYPE_LINK, base_addr, 0, 1 << 1);
        Self {
            base_addr,
            trbs,
            enqueue_index: 0,
            dequeue_index: 0,
            producer_cycle: true,
            consumer_cycle: true,
            wrap_count: 0,
        }
    }

    pub fn usable_capacity(&self) -> usize {
        self.trbs.len().saturating_sub(1)
    }

    pub fn pending_count(&self) -> usize {
        let cap = self.usable_capacity();
        if self.enqueue_index >= self.dequeue_index {
            if self.producer_cycle == self.consumer_cycle {
                self.enqueue_index - self.dequeue_index
            } else {
                cap
            }
        } else {
            cap - self.dequeue_index + self.enqueue_index
        }
    }

    /// Enqueues a TRB with the current producer cycle bit and returns its ring physical address.
    pub fn enqueue(&mut self, mut trb: Trb) -> Result<u64, XhciError> {
        let cap = self.usable_capacity();
        if self.pending_count() >= cap {
            return Err(XhciError::RingFull);
        }

        let idx = self.enqueue_index;
        let trb_addr = self.base_addr + (idx as u64) * 16;
        trb.set_cycle_bit(self.producer_cycle);
        self.trbs[idx] = trb;

        self.enqueue_index += 1;
        if self.enqueue_index == cap {
            // Stamp the Link TRB with the outgoing cycle bit, toggle PCS, and wrap to 0.
            let mut link = Trb::new(TRB_TYPE_LINK, self.base_addr, 0, 1 << 1);
            link.set_cycle_bit(self.producer_cycle);
            self.trbs[cap] = link;
            self.enqueue_index = 0;
            self.producer_cycle = !self.producer_cycle;
            self.wrap_count += 1;
        }
        Ok(trb_addr)
    }

    /// Dequeues the next TRB whose cycle bit matches the consumer cycle state.
    pub fn dequeue(&mut self) -> Option<(u64, Trb)> {
        let cap = self.usable_capacity();
        let idx = self.dequeue_index;
        let trb = self.trbs[idx];
        if trb.cycle_bit() != self.consumer_cycle || trb.trb_type() == 0 {
            return None;
        }
        let trb_addr = self.base_addr + (idx as u64) * 16;
        self.dequeue_index += 1;
        if self.dequeue_index == cap {
            self.dequeue_index = 0;
            self.consumer_cycle = !self.consumer_cycle;
        }
        Some((trb_addr, trb))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsbSpeed {
    Full = 1,
    Low = 2,
    High = 3,
    Super = 4,
    SuperPlus = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlotState {
    Disabled,
    Enabled,
    Addressed,
    Configured,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndpointState {
    Disabled,
    Running,
    Halted,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndpointType {
    IsochOut = 1,
    BulkOut = 2,
    InterruptOut = 3,
    ControlBiDir = 4,
    IsochIn = 5,
    BulkIn = 6,
    InterruptIn = 7,
}

#[derive(Debug, Clone)]
pub struct EndpointContext {
    pub ep_id: u8,
    pub state: EndpointState,
    pub ep_type: EndpointType,
    pub max_packet_size: u16,
    pub interval: u8,
    pub transfer_ring: TrbRing,
}

#[derive(Debug, Clone)]
pub struct DeviceContext {
    pub slot_id: u8,
    pub state: SlotState,
    pub root_hub_port: u8,
    pub usb_address: u8,
    pub speed: UsbSpeed,
    pub device_context_addr: u64,
    pub endpoints: BTreeMap<u8, EndpointContext>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbDeviceDescriptor {
    pub bcd_usb: u16,
    pub device_class: u8,
    pub device_subclass: u8,
    pub device_protocol: u8,
    pub max_packet_size0: u8,
    pub vendor_id: u16,
    pub product_id: u16,
    pub bcd_device: u16,
    pub manufacturer: String,
    pub product: String,
    pub serial: String,
    pub num_configurations: u8,
}

impl UsbDeviceDescriptor {
    /// Serializes the standard 18-byte USB Device Descriptor.
    pub fn to_bytes(&self) -> [u8; 18] {
        let mut out = [0u8; 18];
        out[0] = 18;
        out[1] = USB_DESC_TYPE_DEVICE;
        out[2..4].copy_from_slice(&self.bcd_usb.to_le_bytes());
        out[4] = self.device_class;
        out[5] = self.device_subclass;
        out[6] = self.device_protocol;
        out[7] = self.max_packet_size0;
        out[8..10].copy_from_slice(&self.vendor_id.to_le_bytes());
        out[10..12].copy_from_slice(&self.product_id.to_le_bytes());
        out[12..14].copy_from_slice(&self.bcd_device.to_le_bytes());
        out[14] = 1; // iManufacturer
        out[15] = 2; // iProduct
        out[16] = 3; // iSerialNumber
        out[17] = self.num_configurations;
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbInterfaceDescriptor {
    pub interface_number: u8,
    pub interface_class: u8,
    pub interface_subclass: u8,
    pub interface_protocol: u8,
    pub num_endpoints: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbEndpointDescriptor {
    pub endpoint_address: u8,
    pub attributes: u8,
    pub max_packet_size: u16,
    pub interval: u8,
}

impl UsbEndpointDescriptor {
    /// Computes the xHCI Device Context Index (DCI: 1..=31) for this endpoint.
    pub fn xhci_dci(&self) -> u8 {
        let ep_num = self.endpoint_address & 0x0F;
        let is_in = (self.endpoint_address & 0x80) != 0;
        if ep_num == 0 {
            1
        } else {
            (ep_num * 2) + if is_in { 1 } else { 0 }
        }
    }

    pub fn xhci_endpoint_type(&self) -> EndpointType {
        let is_in = (self.endpoint_address & 0x80) != 0;
        match (self.attributes & 0x03, is_in) {
            (0, _) => EndpointType::ControlBiDir,
            (1, false) => EndpointType::IsochOut,
            (1, true) => EndpointType::IsochIn,
            (2, false) => EndpointType::BulkOut,
            (2, true) => EndpointType::BulkIn,
            (3, false) => EndpointType::InterruptOut,
            _ => EndpointType::InterruptIn,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachedUsbDevice {
    pub speed: UsbSpeed,
    pub device_descriptor: UsbDeviceDescriptor,
    pub interfaces: Vec<UsbInterfaceDescriptor>,
    pub endpoints: Vec<UsbEndpointDescriptor>,
}

impl AttachedUsbDevice {
    pub fn usb3_hid_keyboard(vendor_id: u16, product_id: u16) -> Self {
        Self {
            speed: UsbSpeed::Super,
            device_descriptor: UsbDeviceDescriptor {
                bcd_usb: 0x0300,
                device_class: 0x00,
                device_subclass: 0x00,
                device_protocol: 0x00,
                max_packet_size0: 9, // 2^9 = 512 bytes for SuperSpeed
                vendor_id,
                product_id,
                bcd_device: 0x0100,
                manufacturer: "LiberNT".to_string(),
                product: "USB 3.0 HID Keyboard".to_string(),
                serial: "HID-KB-0001".to_string(),
                num_configurations: 1,
            },
            interfaces: vec![UsbInterfaceDescriptor {
                interface_number: 0,
                interface_class: USB_CLASS_HID,
                interface_subclass: 1, // Boot Interface Subclass
                interface_protocol: 1, // Keyboard
                num_endpoints: 1,
            }],
            endpoints: vec![UsbEndpointDescriptor {
                endpoint_address: 0x81, // EP1 IN
                attributes: 0x03,       // Interrupt
                max_packet_size: 64,
                interval: 4,
            }],
        }
    }

    pub fn usb3_mass_storage(vendor_id: u16, product_id: u16) -> Self {
        Self {
            speed: UsbSpeed::Super,
            device_descriptor: UsbDeviceDescriptor {
                bcd_usb: 0x0300,
                device_class: 0x00,
                device_subclass: 0x00,
                device_protocol: 0x00,
                max_packet_size0: 9,
                vendor_id,
                product_id,
                bcd_device: 0x0100,
                manufacturer: "LiberNT".to_string(),
                product: "USB 3.0 Mass Storage".to_string(),
                serial: "MSC-0001".to_string(),
                num_configurations: 1,
            },
            interfaces: vec![UsbInterfaceDescriptor {
                interface_number: 0,
                interface_class: USB_CLASS_MASS_STORAGE,
                interface_subclass: 0x06, // SCSI transparent command set
                interface_protocol: 0x50, // Bulk-Only Transport (BOT)
                num_endpoints: 2,
            }],
            endpoints: vec![
                UsbEndpointDescriptor {
                    endpoint_address: 0x81, // EP1 IN
                    attributes: 0x02,       // Bulk
                    max_packet_size: 1024,
                    interval: 0,
                },
                UsbEndpointDescriptor {
                    endpoint_address: 0x02, // EP2 OUT
                    attributes: 0x02,       // Bulk
                    max_packet_size: 1024,
                    interval: 0,
                },
            ],
        }
    }

    /// Serializes a compact Configuration + Interface + Endpoint descriptor bundle.
    pub fn configuration_descriptor_bytes(&self) -> Vec<u8> {
        let total_len = 9 + self.interfaces.len() * 9 + self.endpoints.len() * 7;
        let mut out = Vec::with_capacity(total_len);
        // Configuration descriptor (9 bytes)
        out.push(9);
        out.push(USB_DESC_TYPE_CONFIGURATION);
        out.extend_from_slice(&(total_len as u16).to_le_bytes());
        out.push(self.interfaces.len() as u8);
        out.push(1); // bConfigurationValue
        out.push(0); // iConfiguration
        out.push(0x80); // Bus powered
        out.push(50); // 100 mA

        for iface in &self.interfaces {
            out.push(9);
            out.push(USB_DESC_TYPE_INTERFACE);
            out.push(iface.interface_number);
            out.push(0); // bAlternateSetting
            out.push(iface.num_endpoints);
            out.push(iface.interface_class);
            out.push(iface.interface_subclass);
            out.push(iface.interface_protocol);
            out.push(0);
        }

        for ep in &self.endpoints {
            out.push(7);
            out.push(USB_DESC_TYPE_ENDPOINT);
            out.push(ep.endpoint_address);
            out.push(ep.attributes);
            out.extend_from_slice(&ep.max_packet_size.to_le_bytes());
            out.push(ep.interval);
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnumeratedUsbDevice {
    pub port_id: u8,
    pub slot_id: u8,
    pub usb_address: u8,
    pub speed: UsbSpeed,
    pub device_descriptor: UsbDeviceDescriptor,
    pub configured_endpoints: Vec<u8>,
    pub primary_interface_class: u8,
}

/// xHCI Host Controller (`usbxhci.sys`).
#[derive(Debug, Clone)]
pub struct XhciController {
    pub max_slots: u8,
    pub max_ports: u8,
    pub running: bool,
    pub command_ring: TrbRing,
    pub event_ring: TrbRing,
    /// Device Context Base Address Array: index 0 is scratchpad, 1..=max_slots are Device Contexts.
    pub dcbaa: Vec<u64>,
    pub slots: BTreeMap<u8, DeviceContext>,
    pub ports: BTreeMap<u8, AttachedUsbDevice>,
    next_usb_address: u8,
    next_xfer_ring_addr: u64,
}

impl XhciController {
    pub fn new(max_slots: u8, max_ports: u8) -> Self {
        let slots_cap = max_slots.max(1);
        let mut dcbaa = vec![0u64; (slots_cap as usize) + 1];
        dcbaa[0] = 0x0018_0000; // Scratchpad Buffer Array pointer
        Self {
            max_slots: slots_cap,
            max_ports: max_ports.max(1),
            running: false,
            command_ring: TrbRing::new(DEFAULT_CMD_RING_ADDR, 16),
            event_ring: TrbRing::new(DEFAULT_EVT_RING_ADDR, 32),
            dcbaa,
            slots: BTreeMap::new(),
            ports: BTreeMap::new(),
            next_usb_address: 1,
            next_xfer_ring_addr: DEFAULT_XFER_RING_BASE,
        }
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn attach_device(
        &mut self,
        port_id: u8,
        device: AttachedUsbDevice,
    ) -> Result<(), XhciError> {
        if port_id == 0 || port_id > self.max_ports {
            return Err(XhciError::InvalidPort(port_id));
        }
        self.ports.insert(port_id, device);
        let _ = self
            .event_ring
            .enqueue(Trb::port_status_change_event(port_id));
        Ok(())
    }

    /// Processes all pending TRBs in the Command Ring and emits Command Completion Events.
    pub fn ring_command_doorbell(&mut self) -> Result<usize, XhciError> {
        if !self.running {
            return Err(XhciError::ControllerHalted);
        }
        let mut processed = 0usize;
        while let Some((cmd_addr, trb)) = self.command_ring.dequeue() {
            let (code, slot_id) = match trb.trb_type() {
                TRB_TYPE_NOOP_CMD => (COMP_CODE_SUCCESS, 0),
                TRB_TYPE_ENABLE_SLOT_CMD => self.exec_enable_slot(),
                TRB_TYPE_DISABLE_SLOT_CMD => self.exec_disable_slot(trb.slot_id()),
                TRB_TYPE_ADDRESS_DEVICE_CMD => {
                    let port_id = (trb.parameter & 0xFF) as u8;
                    self.exec_address_device(trb.slot_id(), port_id)
                }
                TRB_TYPE_CONFIGURE_ENDPOINT_CMD => {
                    let ep_id = (trb.parameter & 0x1F) as u8;
                    let ep_type_raw = ((trb.parameter >> 8) & 0x07) as u8;
                    let max_pkt = ((trb.parameter >> 16) & 0xFFFF) as u16;
                    let interval = ((trb.parameter >> 32) & 0xFF) as u8;
                    self.exec_configure_endpoint(
                        trb.slot_id(),
                        ep_id,
                        ep_type_raw,
                        max_pkt,
                        interval,
                    )
                }
                _ => (COMP_CODE_TRB_ERROR, trb.slot_id()),
            };
            let _ = self
                .event_ring
                .enqueue(Trb::command_completion_event(cmd_addr, code, slot_id));
            processed += 1;
        }
        Ok(processed)
    }

    pub fn enable_slot(&mut self) -> Result<u8, XhciError> {
        let cmd = Trb::new(TRB_TYPE_ENABLE_SLOT_CMD, 0, 0, 0);
        let cmd_addr = self.command_ring.enqueue(cmd)?;
        self.ring_command_doorbell()?;
        let evt = self.pop_completion_for(cmd_addr, TRB_TYPE_ENABLE_SLOT_CMD)?;
        Ok(evt.slot_id())
    }

    pub fn address_device(&mut self, slot_id: u8, root_hub_port: u8) -> Result<u8, XhciError> {
        let mut cmd = Trb::new(TRB_TYPE_ADDRESS_DEVICE_CMD, root_hub_port as u64, 0, 0);
        cmd.set_slot_id(slot_id);
        let cmd_addr = self.command_ring.enqueue(cmd)?;
        self.ring_command_doorbell()?;
        let _ = self.pop_completion_for(cmd_addr, TRB_TYPE_ADDRESS_DEVICE_CMD)?;
        Ok(self.slots[&slot_id].usb_address)
    }

    pub fn configure_endpoint(
        &mut self,
        slot_id: u8,
        ep_id: u8,
        ep_type: EndpointType,
        max_packet_size: u16,
        interval: u8,
    ) -> Result<(), XhciError> {
        let param = (ep_id as u64)
            | ((ep_type as u64) << 8)
            | ((max_packet_size as u64) << 16)
            | ((interval as u64) << 32);
        let mut cmd = Trb::new(TRB_TYPE_CONFIGURE_ENDPOINT_CMD, param, 0, 0);
        cmd.set_slot_id(slot_id);
        let cmd_addr = self.command_ring.enqueue(cmd)?;
        self.ring_command_doorbell()?;
        let _ = self.pop_completion_for(cmd_addr, TRB_TYPE_CONFIGURE_ENDPOINT_CMD)?;
        Ok(())
    }

    /// Executes a USB control transfer (Setup -> Data -> Status TRBs on EP0) to fetch a descriptor.
    pub fn get_descriptor(
        &mut self,
        slot_id: u8,
        desc_type: u8,
        desc_index: u8,
    ) -> Result<Vec<u8>, XhciError> {
        if !self.running {
            return Err(XhciError::ControllerHalted);
        }
        let port_id = {
            let slot = self
                .slots
                .get(&slot_id)
                .ok_or(XhciError::InvalidSlot(slot_id))?;
            if slot.state != SlotState::Addressed && slot.state != SlotState::Configured {
                return Err(XhciError::InvalidSlotState {
                    slot_id,
                    expected: SlotState::Addressed,
                    actual: slot.state,
                });
            }
            slot.root_hub_port
        };

        let bytes = {
            let dev = self
                .ports
                .get(&port_id)
                .ok_or(XhciError::NoDeviceOnPort(port_id))?;
            match desc_type {
                USB_DESC_TYPE_DEVICE => dev.device_descriptor.to_bytes().to_vec(),
                USB_DESC_TYPE_CONFIGURATION => dev.configuration_descriptor_bytes(),
                other => return Err(XhciError::UnsupportedDescriptor(other)),
            }
        };

        // Enqueue Setup, Data, and Status Stage TRBs on EP0 (DCI 1) and drain them.
        let setup_packet: u64 = 0x80u64
            | (0x06u64 << 8) // GET_DESCRIPTOR
            | ((desc_index as u64) << 16)
            | ((desc_type as u64) << 24)
            | ((bytes.len() as u64) << 48);

        let ep0 = self
            .slots
            .get_mut(&slot_id)
            .and_then(|s| s.endpoints.get_mut(&1))
            .ok_or(XhciError::EndpointNotFound { slot_id, ep_id: 1 })?;

        let _ = ep0
            .transfer_ring
            .enqueue(Trb::new(TRB_TYPE_SETUP_STAGE, setup_packet, 8, 0))?;
        let _ = ep0.transfer_ring.enqueue(Trb::new(
            TRB_TYPE_DATA_STAGE,
            0x0040_0000,
            bytes.len() as u32,
            0,
        ))?;
        let status_addr = ep0
            .transfer_ring
            .enqueue(Trb::new(TRB_TYPE_STATUS_STAGE, 0, 0, 0))?;

        while ep0.transfer_ring.dequeue().is_some() {}

        let _ = self.event_ring.enqueue(Trb::transfer_event(
            status_addr,
            COMP_CODE_SUCCESS,
            slot_id,
            1,
        ));
        Ok(bytes)
    }

    /// Runs the full USB 3.0 enumeration sequence on `port_id`:
    /// EnableSlot -> AddressDevice -> GET_DESCRIPTOR(Device & Config) -> ConfigureEndpoint.
    pub fn enumerate_device(&mut self, port_id: u8) -> Result<EnumeratedUsbDevice, XhciError> {
        let dev_clone = self
            .ports
            .get(&port_id)
            .cloned()
            .ok_or(XhciError::NoDeviceOnPort(port_id))?;

        let slot_id = self.enable_slot()?;
        let usb_address = self.address_device(slot_id, port_id)?;
        let _dev_desc_bytes = self.get_descriptor(slot_id, USB_DESC_TYPE_DEVICE, 0)?;
        let _cfg_desc_bytes = self.get_descriptor(slot_id, USB_DESC_TYPE_CONFIGURATION, 0)?;

        let mut configured_endpoints = Vec::new();
        for ep in &dev_clone.endpoints {
            let dci = ep.xhci_dci();
            self.configure_endpoint(
                slot_id,
                dci,
                ep.xhci_endpoint_type(),
                ep.max_packet_size,
                ep.interval,
            )?;
            configured_endpoints.push(dci);
        }

        let primary_interface_class = dev_clone
            .interfaces
            .first()
            .map(|i| i.interface_class)
            .unwrap_or(0);

        Ok(EnumeratedUsbDevice {
            port_id,
            slot_id,
            usb_address,
            speed: dev_clone.speed,
            device_descriptor: dev_clone.device_descriptor,
            configured_endpoints,
            primary_interface_class,
        })
    }

    fn exec_enable_slot(&mut self) -> (u8, u8) {
        for slot_id in 1..=self.max_slots {
            if !self.slots.contains_key(&slot_id) {
                let ctx_addr = DEFAULT_DEV_CTX_BASE + (slot_id as u64) * 0x1000;
                self.slots.insert(
                    slot_id,
                    DeviceContext {
                        slot_id,
                        state: SlotState::Enabled,
                        root_hub_port: 0,
                        usb_address: 0,
                        speed: UsbSpeed::Super,
                        device_context_addr: ctx_addr,
                        endpoints: BTreeMap::new(),
                    },
                );
                return (COMP_CODE_SUCCESS, slot_id);
            }
        }
        (COMP_CODE_NO_SLOTS_AVAILABLE, 0)
    }

    fn exec_disable_slot(&mut self, slot_id: u8) -> (u8, u8) {
        if self.slots.remove(&slot_id).is_some() {
            if (slot_id as usize) < self.dcbaa.len() {
                self.dcbaa[slot_id as usize] = 0;
            }
            (COMP_CODE_SUCCESS, slot_id)
        } else {
            (COMP_CODE_SLOT_NOT_ENABLED, slot_id)
        }
    }

    fn exec_address_device(&mut self, slot_id: u8, port_id: u8) -> (u8, u8) {
        let Some(dev_speed) = self.ports.get(&port_id).map(|d| d.speed) else {
            return (COMP_CODE_TRB_ERROR, slot_id);
        };
        let Some(slot) = self.slots.get_mut(&slot_id) else {
            return (COMP_CODE_SLOT_NOT_ENABLED, slot_id);
        };
        if slot.state != SlotState::Enabled {
            return (COMP_CODE_CONTEXT_STATE_ERROR, slot_id);
        }

        let addr = self.next_usb_address;
        self.next_usb_address = self.next_usb_address.wrapping_add(1).max(1);
        let ep0_ring_addr = self.next_xfer_ring_addr;
        self.next_xfer_ring_addr += 0x1000;

        slot.root_hub_port = port_id;
        slot.usb_address = addr;
        slot.speed = dev_speed;
        slot.state = SlotState::Addressed;
        slot.endpoints.insert(
            1,
            EndpointContext {
                ep_id: 1,
                state: EndpointState::Running,
                ep_type: EndpointType::ControlBiDir,
                max_packet_size: 512,
                interval: 0,
                transfer_ring: TrbRing::new(ep0_ring_addr, 16),
            },
        );
        self.dcbaa[slot_id as usize] = slot.device_context_addr;
        (COMP_CODE_SUCCESS, slot_id)
    }

    fn exec_configure_endpoint(
        &mut self,
        slot_id: u8,
        ep_id: u8,
        ep_type_raw: u8,
        max_packet_size: u16,
        interval: u8,
    ) -> (u8, u8) {
        let Some(slot) = self.slots.get_mut(&slot_id) else {
            return (COMP_CODE_SLOT_NOT_ENABLED, slot_id);
        };
        if slot.state != SlotState::Addressed && slot.state != SlotState::Configured {
            return (COMP_CODE_CONTEXT_STATE_ERROR, slot_id);
        }
        let ep_type = match ep_type_raw {
            1 => EndpointType::IsochOut,
            2 => EndpointType::BulkOut,
            3 => EndpointType::InterruptOut,
            4 => EndpointType::ControlBiDir,
            5 => EndpointType::IsochIn,
            6 => EndpointType::BulkIn,
            7 => EndpointType::InterruptIn,
            _ => return (COMP_CODE_TRB_ERROR, slot_id),
        };
        let ring_addr = self.next_xfer_ring_addr;
        self.next_xfer_ring_addr += 0x1000;
        slot.endpoints.insert(
            ep_id,
            EndpointContext {
                ep_id,
                state: EndpointState::Running,
                ep_type,
                max_packet_size,
                interval,
                transfer_ring: TrbRing::new(ring_addr, 16),
            },
        );
        slot.state = SlotState::Configured;
        (COMP_CODE_SUCCESS, slot_id)
    }

    fn pop_completion_for(&mut self, cmd_addr: u64, trb_type: u8) -> Result<Trb, XhciError> {
        while let Some((_, evt)) = self.event_ring.dequeue() {
            if evt.trb_type() == TRB_TYPE_COMMAND_COMPLETION_EVENT && evt.parameter == cmd_addr {
                let code = evt.completion_code();
                if code == COMP_CODE_SUCCESS {
                    return Ok(evt);
                } else {
                    return Err(XhciError::CommandFailed {
                        trb_type,
                        completion_code: code,
                    });
                }
            }
        }
        Err(XhciError::CommandFailed {
            trb_type,
            completion_code: COMP_CODE_TRB_ERROR,
        })
    }
}
