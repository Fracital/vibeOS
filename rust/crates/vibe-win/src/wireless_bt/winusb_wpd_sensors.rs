//! Zero-dependency Rust `winusb.dll`, `portabledeviceapi.dll` (WPD/MTP), and
//! `sensorsapi.dll` / `locationapi.dll` subsystems for vibeOS.
//!
//! All APIs are deterministic, dependency-free, and compatible with both `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::{BTreeMap, VecDeque};

// ============================================================================
// winusb.dll - Generic User-Mode USB Driver API
// ============================================================================

/// `WinUsb_QueryDeviceInformation` info type: returns 1-byte USB device speed.
pub const WINUSB_DEVICE_SPEED: u32 = 1;

pub const USB_SPEED_LOW: u8 = 1;
pub const USB_SPEED_FULL: u8 = 2;
pub const USB_SPEED_HIGH: u8 = 3;
pub const USB_SPEED_SUPER: u8 = 4;

// Standard USB control requests (bRequest)
pub const USB_REQ_GET_STATUS: u8 = 0x00;
pub const USB_REQ_GET_DESCRIPTOR: u8 = 0x06;
pub const USB_REQ_GET_CONFIGURATION: u8 = 0x08;
pub const USB_REQ_SET_CONFIGURATION: u8 = 0x09;

// Descriptor types (high byte of wValue in GET_DESCRIPTOR)
pub const USB_DESC_TYPE_DEVICE: u8 = 0x01;
pub const USB_DESC_TYPE_CONFIGURATION: u8 = 0x02;
pub const USB_DESC_TYPE_STRING: u8 = 0x03;

/// Default virtual WinUSB device path registered at startup.
pub const DEFAULT_WINUSB_DEVICE_PATH: &str =
    r"\\?\usb#vid_1d6b&pid_0104#vibeos_bulk0#{a5dcbf10-6530-11d2-901f-00c04fb951ed}";

/// Opaque handle returned by `WinUsb_Initialize`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WinUsbHandle(pub u32);

/// `USBD_PIPE_TYPE` enumeration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinUsbPipeType {
    Control = 0,
    Isochronous = 1,
    Bulk = 2,
    Interrupt = 3,
}

/// `WINUSB_PIPE_INFORMATION` describing an endpoint pipe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinUsbPipeInfo {
    pub pipe_type: WinUsbPipeType,
    /// Endpoint address: bit 7 set (0x80) = IN (device to host), clear = OUT (host to device).
    pub pipe_id: u8,
    pub maximum_packet_size: u16,
    pub interval: u8,
}

impl WinUsbPipeInfo {
    pub const fn is_in(&self) -> bool {
        (self.pipe_id & 0x80) != 0
    }
}

/// `USB_INTERFACE_DESCRIPTOR` returned by `WinUsb_QueryInterfaceSettings`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinUsbInterfaceDescriptor {
    pub interface_number: u8,
    pub alternate_setting: u8,
    pub num_endpoints: u8,
    pub interface_class: u8,
    pub interface_subclass: u8,
    pub interface_protocol: u8,
    pub interface_string: String,
}

/// `WINUSB_SETUP_PACKET` for `WinUsb_ControlTransfer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinUsbSetupPacket {
    pub request_type: u8,
    pub request: u8,
    pub value: u16,
    pub index: u16,
    pub length: u16,
}

impl WinUsbSetupPacket {
    /// True when bit 7 of `bmRequestType` is 1 (Device-to-Host IN transfer).
    pub const fn is_device_to_host(&self) -> bool {
        (self.request_type & 0x80) != 0
    }

    /// True when bits 6..5 of `bmRequestType` equal `0b10` (Vendor request).
    pub const fn is_vendor(&self) -> bool {
        ((self.request_type >> 5) & 0x03) == 2
    }
}

/// Pipe policy options for `WinUsb_SetPipePolicy`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinUsbPipePolicy {
    ShortPacketTerminate(bool),
    AutoClearStall(bool),
    PipeTransferTimeoutMs(u32),
    IgnoreShortPackets(bool),
    AllowPartialReads(bool),
    AutoFlush(bool),
    RawIo(bool),
}

/// USB device descriptor fields for a virtual WinUSB device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinUsbDeviceDescriptor {
    pub vendor_id: u16,
    pub product_id: u16,
    pub bcd_usb: u16,
    pub device_class: u8,
    pub manufacturer: String,
    pub product: String,
    pub serial: String,
    pub speed: u8,
}

impl WinUsbDeviceDescriptor {
    /// Serialize to a standard 18-byte USB Device Descriptor.
    pub fn to_usb_bytes(&self) -> [u8; 18] {
        [
            18,
            USB_DESC_TYPE_DEVICE,
            (self.bcd_usb & 0xFF) as u8,
            (self.bcd_usb >> 8) as u8,
            self.device_class,
            0x00,
            0x00,
            64,
            (self.vendor_id & 0xFF) as u8,
            (self.vendor_id >> 8) as u8,
            (self.product_id & 0xFF) as u8,
            (self.product_id >> 8) as u8,
            0x00,
            0x01,
            1,
            2,
            3,
            1,
        ]
    }
}

/// One alternate setting on a WinUSB interface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinUsbAlternateSetting {
    pub descriptor: WinUsbInterfaceDescriptor,
    pub pipes: Vec<WinUsbPipeInfo>,
}

/// Virtual USB device backed by in-memory pipe buffers and control registers.
#[derive(Debug, Clone)]
pub struct WinUsbVirtualDevice {
    pub descriptor: WinUsbDeviceDescriptor,
    pub active_configuration: u8,
    pub current_alternate: u8,
    pub alternates: Vec<WinUsbAlternateSetting>,
    /// Optional loopback pairs: writing to OUT pipe key also enqueues into IN pipe value.
    pub loopback_pairs: BTreeMap<u8, u8>,
    pub in_queues: BTreeMap<u8, VecDeque<u8>>,
    pub out_queues: BTreeMap<u8, VecDeque<u8>>,
    pub pipe_policies: BTreeMap<u8, Vec<WinUsbPipePolicy>>,
    /// Vendor control transfer register file keyed by `(bRequest, wIndex)`.
    pub vendor_registers: BTreeMap<(u8, u16), Vec<u8>>,
}

impl WinUsbVirtualDevice {
    /// Build a default high-speed virtual bulk/interrupt USB device with loopback on 0x02 -> 0x81.
    pub fn default_virtual_bulk() -> Self {
        let mut loopback_pairs = BTreeMap::new();
        loopback_pairs.insert(0x02, 0x81);
        Self {
            descriptor: WinUsbDeviceDescriptor {
                vendor_id: 0x1D6B,
                product_id: 0x0104,
                bcd_usb: 0x0200,
                device_class: 0xFF,
                manufacturer: "vibeOS".to_string(),
                product: "vibeOS Virtual WinUSB Bulk Device".to_string(),
                serial: "VIBE-USB-0001".to_string(),
                speed: USB_SPEED_HIGH,
            },
            active_configuration: 1,
            current_alternate: 0,
            alternates: vec![WinUsbAlternateSetting {
                descriptor: WinUsbInterfaceDescriptor {
                    interface_number: 0,
                    alternate_setting: 0,
                    num_endpoints: 3,
                    interface_class: 0xFF,
                    interface_subclass: 0x00,
                    interface_protocol: 0x00,
                    interface_string: "vibeOS Bulk Interface".to_string(),
                },
                pipes: vec![
                    WinUsbPipeInfo {
                        pipe_type: WinUsbPipeType::Bulk,
                        pipe_id: 0x81,
                        maximum_packet_size: 512,
                        interval: 0,
                    },
                    WinUsbPipeInfo {
                        pipe_type: WinUsbPipeType::Bulk,
                        pipe_id: 0x02,
                        maximum_packet_size: 512,
                        interval: 0,
                    },
                    WinUsbPipeInfo {
                        pipe_type: WinUsbPipeType::Interrupt,
                        pipe_id: 0x83,
                        maximum_packet_size: 64,
                        interval: 8,
                    },
                ],
            }],
            loopback_pairs,
            in_queues: BTreeMap::new(),
            out_queues: BTreeMap::new(),
            pipe_policies: BTreeMap::new(),
            vendor_registers: BTreeMap::new(),
        }
    }

    fn find_pipe_in_current_alt(&self, pipe_id: u8) -> Option<&WinUsbPipeInfo> {
        let alt = self.alternates.get(self.current_alternate as usize)?;
        alt.pipes.iter().find(|p| p.pipe_id == pipe_id)
    }
}

/// Error type for `WinUsbDriver` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinUsbError {
    InvalidHandle,
    DeviceNotFound(String),
    InvalidAlternateSetting(u8),
    PipeNotFound(u8),
    WrongPipeDirection(u8),
    UnsupportedInfoType(u32),
    UnsupportedControlRequest(u8),
    InvalidParameter(String),
}

/// Virtual `winusb.dll` driver manager.
#[derive(Debug, Clone)]
pub struct WinUsbDriver {
    next_handle: u32,
    devices: BTreeMap<String, WinUsbVirtualDevice>,
    handles: BTreeMap<WinUsbHandle, String>,
}

impl Default for WinUsbDriver {
    fn default() -> Self {
        Self::new()
    }
}

impl WinUsbDriver {
    /// Create a new `WinUsbDriver` with the default virtual WinUSB bulk device registered.
    pub fn new() -> Self {
        let mut devices = BTreeMap::new();
        devices.insert(
            DEFAULT_WINUSB_DEVICE_PATH.to_string(),
            WinUsbVirtualDevice::default_virtual_bulk(),
        );
        Self {
            next_handle: 1,
            devices,
            handles: BTreeMap::new(),
        }
    }

    /// Register or replace a virtual USB device at `device_path`.
    pub fn register_device(&mut self, device_path: &str, device: WinUsbVirtualDevice) {
        self.devices.insert(device_path.to_string(), device);
    }

    /// Host-side helper to enqueue data into a device's IN pipe for subsequent `winusb_read_pipe`.
    pub fn push_in_pipe_data(
        &mut self,
        device_path: &str,
        pipe_id: u8,
        data: &[u8],
    ) -> Result<(), WinUsbError> {
        let dev = self
            .devices
            .get_mut(device_path)
            .ok_or_else(|| WinUsbError::DeviceNotFound(device_path.to_string()))?;
        let queue = dev.in_queues.entry(pipe_id).or_default();
        queue.extend(data.iter().copied());
        Ok(())
    }

    /// Host-side helper to drain data written to a device's OUT pipe via `winusb_write_pipe`.
    pub fn pop_out_pipe_data(
        &mut self,
        device_path: &str,
        pipe_id: u8,
    ) -> Result<Vec<u8>, WinUsbError> {
        let dev = self
            .devices
            .get_mut(device_path)
            .ok_or_else(|| WinUsbError::DeviceNotFound(device_path.to_string()))?;
        let data = dev
            .out_queues
            .get_mut(&pipe_id)
            .map(|q| q.drain(..).collect())
            .unwrap_or_default();
        Ok(data)
    }

    fn device_for_handle(&self, handle: WinUsbHandle) -> Result<&WinUsbVirtualDevice, WinUsbError> {
        let path = self.handles.get(&handle).ok_or(WinUsbError::InvalidHandle)?;
        self.devices
            .get(path)
            .ok_or_else(|| WinUsbError::DeviceNotFound(path.clone()))
    }

    fn device_for_handle_mut(
        &mut self,
        handle: WinUsbHandle,
    ) -> Result<&mut WinUsbVirtualDevice, WinUsbError> {
        let path = self
            .handles
            .get(&handle)
            .cloned()
            .ok_or(WinUsbError::InvalidHandle)?;
        self.devices
            .get_mut(&path)
            .ok_or(WinUsbError::DeviceNotFound(path))
    }

    /// `WinUsb_Initialize`: opens a WinUSB interface handle for a device path.
    pub fn winusb_initialize(&mut self, device_path: &str) -> Result<WinUsbHandle, WinUsbError> {
        if !self.devices.contains_key(device_path) {
            return Err(WinUsbError::DeviceNotFound(device_path.to_string()));
        }
        let handle = WinUsbHandle(self.next_handle);
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        self.handles.insert(handle, device_path.to_string());
        Ok(handle)
    }

    /// `WinUsb_Free`: closes a WinUSB handle.
    pub fn winusb_free(&mut self, handle: WinUsbHandle) -> Result<(), WinUsbError> {
        self.handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(WinUsbError::InvalidHandle)
    }

    /// `WinUsb_QueryDeviceInformation`: queries device-level attributes (e.g. `WINUSB_DEVICE_SPEED`).
    pub fn winusb_query_device_information(
        &self,
        handle: WinUsbHandle,
        info_type: u32,
    ) -> Result<Vec<u8>, WinUsbError> {
        let dev = self.device_for_handle(handle)?;
        match info_type {
            WINUSB_DEVICE_SPEED => Ok(vec![dev.descriptor.speed]),
            other => Err(WinUsbError::UnsupportedInfoType(other)),
        }
    }

    /// `WinUsb_QueryInterfaceSettings`: retrieves the interface descriptor for an alternate setting.
    pub fn winusb_query_interface_settings(
        &self,
        handle: WinUsbHandle,
        alternate_index: u8,
    ) -> Result<WinUsbInterfaceDescriptor, WinUsbError> {
        let dev = self.device_for_handle(handle)?;
        dev.alternates
            .get(alternate_index as usize)
            .map(|a| a.descriptor.clone())
            .ok_or(WinUsbError::InvalidAlternateSetting(alternate_index))
    }

    /// `WinUsb_SetCurrentAlternateSetting`: selects an alternate interface setting.
    pub fn winusb_set_current_alternate_setting(
        &mut self,
        handle: WinUsbHandle,
        alternate_setting: u8,
    ) -> Result<(), WinUsbError> {
        let dev = self.device_for_handle_mut(handle)?;
        if (alternate_setting as usize) >= dev.alternates.len() {
            return Err(WinUsbError::InvalidAlternateSetting(alternate_setting));
        }
        dev.current_alternate = alternate_setting;
        Ok(())
    }

    /// `WinUsb_QueryPipe`: retrieves pipe metadata for an endpoint index in an alternate setting.
    pub fn winusb_query_pipe(
        &self,
        handle: WinUsbHandle,
        alternate_index: u8,
        pipe_index: u8,
    ) -> Result<WinUsbPipeInfo, WinUsbError> {
        let dev = self.device_for_handle(handle)?;
        let alt = dev
            .alternates
            .get(alternate_index as usize)
            .ok_or(WinUsbError::InvalidAlternateSetting(alternate_index))?;
        alt.pipes
            .get(pipe_index as usize)
            .copied()
            .ok_or(WinUsbError::PipeNotFound(pipe_index))
    }

    /// `WinUsb_ControlTransfer`: performs a control transfer on endpoint 0.
    ///
    /// Supports standard requests (`GET_STATUS`, `GET_DESCRIPTOR`, `GET_CONFIGURATION`,
    /// `SET_CONFIGURATION`) and vendor-specific read/write control registers.
    pub fn winusb_control_transfer(
        &mut self,
        handle: WinUsbHandle,
        setup: WinUsbSetupPacket,
        buffer: &mut [u8],
    ) -> Result<usize, WinUsbError> {
        let dev = self.device_for_handle_mut(handle)?;
        let max_len = (setup.length as usize).min(buffer.len());

        if setup.is_vendor() {
            let key = (setup.request, setup.index);
            if setup.is_device_to_host() {
                let stored = dev.vendor_registers.get(&key).cloned().unwrap_or_default();
                let n = stored.len().min(max_len);
                buffer[..n].copy_from_slice(&stored[..n]);
                return Ok(n);
            } else {
                dev.vendor_registers
                    .insert(key, buffer[..max_len].to_vec());
                return Ok(max_len);
            }
        }

        match setup.request {
            USB_REQ_GET_STATUS => {
                let status = [0x01u8, 0x00u8];
                let n = status.len().min(max_len);
                buffer[..n].copy_from_slice(&status[..n]);
                Ok(n)
            }
            USB_REQ_GET_DESCRIPTOR => {
                let desc_type = (setup.value >> 8) as u8;
                let desc_index = (setup.value & 0xFF) as u8;
                let payload = match desc_type {
                    USB_DESC_TYPE_DEVICE => dev.descriptor.to_usb_bytes().to_vec(),
                    USB_DESC_TYPE_CONFIGURATION => {
                        let num_eps = dev
                            .alternates
                            .first()
                            .map(|a| a.pipes.len() as u8)
                            .unwrap_or(0);
                        vec![9, USB_DESC_TYPE_CONFIGURATION, 18, 0, 1, 1, 0, 0x80, 50, 9, 4, 0, 0, num_eps, 0xFF, 0, 0, 0]
                    }
                    USB_DESC_TYPE_STRING => {
                        let text = match desc_index {
                            0 => {
                                // Language ID descriptor (en-US 0x0409)
                                let lang = [4u8, USB_DESC_TYPE_STRING, 0x09, 0x04];
                                let n = lang.len().min(max_len);
                                buffer[..n].copy_from_slice(&lang[..n]);
                                return Ok(n);
                            }
                            1 => dev.descriptor.manufacturer.as_str(),
                            2 => dev.descriptor.product.as_str(),
                            3 => dev.descriptor.serial.as_str(),
                            _ => "",
                        };
                        let utf16: Vec<u16> = text.encode_utf16().collect();
                        let total_len = (2 + utf16.len() * 2).min(254);
                        let mut out = Vec::with_capacity(total_len);
                        out.push(total_len as u8);
                        out.push(USB_DESC_TYPE_STRING);
                        for code_unit in utf16 {
                            if out.len() + 2 > total_len {
                                break;
                            }
                            out.extend_from_slice(&code_unit.to_le_bytes());
                        }
                        out
                    }
                    _ => return Err(WinUsbError::UnsupportedControlRequest(setup.request)),
                };
                let n = payload.len().min(max_len);
                buffer[..n].copy_from_slice(&payload[..n]);
                Ok(n)
            }
            USB_REQ_GET_CONFIGURATION => {
                if max_len > 0 {
                    buffer[0] = dev.active_configuration;
                    Ok(1)
                } else {
                    Ok(0)
                }
            }
            USB_REQ_SET_CONFIGURATION => {
                dev.active_configuration = (setup.value & 0xFF) as u8;
                Ok(0)
            }
            other => Err(WinUsbError::UnsupportedControlRequest(other)),
        }
    }

    /// `WinUsb_ReadPipe`: reads available bytes from an IN pipe into `buffer`.
    pub fn winusb_read_pipe(
        &mut self,
        handle: WinUsbHandle,
        pipe_id: u8,
        buffer: &mut [u8],
    ) -> Result<usize, WinUsbError> {
        let dev = self.device_for_handle_mut(handle)?;
        let pipe = dev
            .find_pipe_in_current_alt(pipe_id)
            .copied()
            .ok_or(WinUsbError::PipeNotFound(pipe_id))?;
        if !pipe.is_in() {
            return Err(WinUsbError::WrongPipeDirection(pipe_id));
        }
        let Some(queue) = dev.in_queues.get_mut(&pipe_id) else {
            return Ok(0);
        };
        let n = queue.len().min(buffer.len());
        for slot in buffer.iter_mut().take(n) {
            *slot = queue.pop_front().unwrap_or(0);
        }
        Ok(n)
    }

    /// `WinUsb_WritePipe`: writes bytes to an OUT pipe (and mirrors to any configured loopback IN pipe).
    pub fn winusb_write_pipe(
        &mut self,
        handle: WinUsbHandle,
        pipe_id: u8,
        data: &[u8],
    ) -> Result<usize, WinUsbError> {
        let dev = self.device_for_handle_mut(handle)?;
        let pipe = dev
            .find_pipe_in_current_alt(pipe_id)
            .copied()
            .ok_or(WinUsbError::PipeNotFound(pipe_id))?;
        if pipe.is_in() {
            return Err(WinUsbError::WrongPipeDirection(pipe_id));
        }
        dev.out_queues
            .entry(pipe_id)
            .or_default()
            .extend(data.iter().copied());
        if let Some(&in_pipe) = dev.loopback_pairs.get(&pipe_id) {
            dev.in_queues
                .entry(in_pipe)
                .or_default()
                .extend(data.iter().copied());
        }
        Ok(data.len())
    }

    /// `WinUsb_SetPipePolicy`: records a policy setting on a pipe.
    pub fn winusb_set_pipe_policy(
        &mut self,
        handle: WinUsbHandle,
        pipe_id: u8,
        policy: WinUsbPipePolicy,
    ) -> Result<(), WinUsbError> {
        let dev = self.device_for_handle_mut(handle)?;
        if dev.find_pipe_in_current_alt(pipe_id).is_none() {
            return Err(WinUsbError::PipeNotFound(pipe_id));
        }
        dev.pipe_policies.entry(pipe_id).or_default().push(policy);
        Ok(())
    }

    /// `WinUsb_FlushPipe`: discards any buffered data in a pipe.
    pub fn winusb_flush_pipe(
        &mut self,
        handle: WinUsbHandle,
        pipe_id: u8,
    ) -> Result<(), WinUsbError> {
        let dev = self.device_for_handle_mut(handle)?;
        if dev.find_pipe_in_current_alt(pipe_id).is_none() {
            return Err(WinUsbError::PipeNotFound(pipe_id));
        }
        if let Some(q) = dev.in_queues.get_mut(&pipe_id) {
            q.clear();
        }
        if let Some(q) = dev.out_queues.get_mut(&pipe_id) {
            q.clear();
        }
        Ok(())
    }

    /// `WinUsb_ResetPipe`: resets pipe stall state and clears pending buffers.
    pub fn winusb_reset_pipe(
        &mut self,
        handle: WinUsbHandle,
        pipe_id: u8,
    ) -> Result<(), WinUsbError> {
        self.winusb_flush_pipe(handle, pipe_id)
    }
}

// ============================================================================
// portabledeviceapi.dll - Windows Portable Devices (WPD / MTP)
// ============================================================================

/// Root object ID for every WPD device (`WPD_DEVICE_OBJECT_ID`).
pub const WPD_DEVICE_OBJECT_ID: &str = "DEVICE";
pub const WPD_OBJECT_ID: &str = "WPD_OBJECT_ID";
pub const WPD_OBJECT_PARENT_ID: &str = "WPD_OBJECT_PARENT_ID";
pub const WPD_OBJECT_NAME: &str = "WPD_OBJECT_NAME";
pub const WPD_OBJECT_ORIGINAL_FILE_NAME: &str = "WPD_OBJECT_ORIGINAL_FILE_NAME";
pub const WPD_OBJECT_SIZE: &str = "WPD_OBJECT_SIZE";
pub const WPD_OBJECT_CONTENT_TYPE: &str = "WPD_OBJECT_CONTENT_TYPE";
pub const WPD_OBJECT_CAN_DELETE: &str = "WPD_OBJECT_CAN_DELETE";
pub const WPD_STORAGE_CAPACITY: &str = "WPD_STORAGE_CAPACITY";
pub const WPD_STORAGE_FREE_SPACE_IN_BYTES: &str = "WPD_STORAGE_FREE_SPACE_IN_BYTES";

/// Default WPD device ID for the mounted vibeBox VM disk.
pub const WPD_VIBEBOX_DISK0_ID: &str = "vibebox://disk0";
/// Default WPD device ID for the mounted Thunar shared folder.
pub const WPD_THUNAR_SHARE_ID: &str = "thunar://shared";

/// Content type of a WPD object (`WPD_CONTENT_TYPE_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WpdContentType {
    FunctionalObject,
    Folder,
    GenericFile,
    Image,
    Audio,
    Video,
    Document,
}

/// Backing source for a virtual WPD `IPortableDevice`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WpdDeviceSource {
    VibeBoxDisk,
    ThunarShare,
    MtpDevice,
}

/// Typed property value returned by `IPortableDeviceProperties::GetValues`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WpdPropertyValue {
    String(String),
    Uint64(u64),
    Bool(bool),
    ContentType(WpdContentType),
}

/// Single object node inside a WPD/MTP virtual device tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WpdObject {
    pub object_id: String,
    pub parent_id: String,
    pub name: String,
    pub content_type: WpdContentType,
    pub size: u64,
    pub can_delete: bool,
    pub data: Vec<u8>,
}

/// Virtual `IPortableDevice` representing a mounted vibeBox disk, Thunar share, or MTP device.
#[derive(Debug, Clone)]
pub struct PortableDevice {
    pub device_id: String,
    pub friendly_name: String,
    pub manufacturer: String,
    pub description: String,
    pub source: WpdDeviceSource,
    pub mount_path: String,
    pub capacity_bytes: u64,
    pub opened: bool,
    pub objects: BTreeMap<String, WpdObject>,
    next_object_seq: u64,
}

impl PortableDevice {
    fn new(
        device_id: &str,
        friendly_name: &str,
        manufacturer: &str,
        description: &str,
        source: WpdDeviceSource,
        mount_path: &str,
        capacity_bytes: u64,
    ) -> Self {
        let mut objects = BTreeMap::new();
        objects.insert(
            WPD_DEVICE_OBJECT_ID.to_string(),
            WpdObject {
                object_id: WPD_DEVICE_OBJECT_ID.to_string(),
                parent_id: String::new(),
                name: friendly_name.to_string(),
                content_type: WpdContentType::FunctionalObject,
                size: 0,
                can_delete: false,
                data: Vec::new(),
            },
        );
        objects.insert(
            "s10001".to_string(),
            WpdObject {
                object_id: "s10001".to_string(),
                parent_id: WPD_DEVICE_OBJECT_ID.to_string(),
                name: "Internal Storage".to_string(),
                content_type: WpdContentType::FunctionalObject,
                size: capacity_bytes,
                can_delete: false,
                data: Vec::new(),
            },
        );

        Self {
            device_id: device_id.to_string(),
            friendly_name: friendly_name.to_string(),
            manufacturer: manufacturer.to_string(),
            description: description.to_string(),
            source,
            mount_path: mount_path.to_string(),
            capacity_bytes,
            opened: false,
            objects,
            next_object_seq: 1,
        }
    }

    fn alloc_object_id(&mut self) -> String {
        let id = format!("o{:06x}", self.next_object_seq);
        self.next_object_seq += 1;
        id
    }

    /// Total bytes used by file payloads on this WPD device.
    pub fn used_bytes(&self) -> u64 {
        self.objects
            .values()
            .filter(|o| {
                !matches!(
                    o.content_type,
                    WpdContentType::FunctionalObject | WpdContentType::Folder
                )
            })
            .map(|o| o.size)
            .sum()
    }
}

/// Error type for `WpdMtpManager` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WpdError {
    DeviceNotFound(String),
    DeviceNotOpen(String),
    ObjectNotFound(String),
    ParentNotContainer(String),
    ObjectNotFile(String),
    CannotDelete(String),
    DirectoryNotEmpty(String),
    OutOfSpace,
    InvalidParameter(String),
}

/// Virtual `portabledeviceapi.dll` manager mapping vibeBox VM disks and Thunar shares
/// into the Windows Portable Devices (WPD/MTP) object hierarchy.
#[derive(Debug, Clone)]
pub struct WpdMtpManager {
    devices: BTreeMap<String, PortableDevice>,
}

impl Default for WpdMtpManager {
    fn default() -> Self {
        Self::new()
    }
}

impl WpdMtpManager {
    /// Create a `WpdMtpManager` pre-mounted with a vibeBox VM disk and a Thunar shared folder.
    pub fn new() -> Self {
        let mut mgr = Self {
            devices: BTreeMap::new(),
        };
        mgr.mount_vibebox_disk(
            WPD_VIBEBOX_DISK0_ID,
            "vibeBox System Disk",
            "/mnt/vibebox/disk0",
            64 * 1024 * 1024 * 1024,
        );
        mgr.mount_thunar_share(
            WPD_THUNAR_SHARE_ID,
            "Thunar Shared Folder",
            "/home/dev/Shared",
            16 * 1024 * 1024 * 1024,
        );
        mgr
    }

    /// Mount a vibeBox VM disk as a WPD `IPortableDevice`.
    pub fn mount_vibebox_disk(
        &mut self,
        device_id: &str,
        friendly_name: &str,
        mount_path: &str,
        capacity_bytes: u64,
    ) {
        let dev = PortableDevice::new(
            device_id,
            friendly_name,
            "vibeBox",
            "Mounted vibeBox VM Virtual Disk",
            WpdDeviceSource::VibeBoxDisk,
            mount_path,
            capacity_bytes,
        );
        self.devices.insert(device_id.to_string(), dev);
    }

    /// Mount a Thunar host share as a WPD `IPortableDevice`.
    pub fn mount_thunar_share(
        &mut self,
        device_id: &str,
        friendly_name: &str,
        share_path: &str,
        capacity_bytes: u64,
    ) {
        let dev = PortableDevice::new(
            device_id,
            friendly_name,
            "vibeOS Thunar",
            "Mounted Thunar Host Share",
            WpdDeviceSource::ThunarShare,
            share_path,
            capacity_bytes,
        );
        self.devices.insert(device_id.to_string(), dev);
    }

    /// Unmount a WPD device by ID.
    pub fn unmount_device(&mut self, device_id: &str) -> Result<(), WpdError> {
        self.devices
            .remove(device_id)
            .map(|_| ())
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))
    }

    /// `IPortableDeviceManager::GetDevices`: lists all mounted WPD device IDs.
    pub fn get_devices(&self) -> Vec<String> {
        self.devices.keys().cloned().collect()
    }

    /// `IPortableDeviceManager::GetDeviceFriendlyName`.
    pub fn get_device_friendly_name(&self, device_id: &str) -> Result<String, WpdError> {
        self.devices
            .get(device_id)
            .map(|d| d.friendly_name.clone())
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))
    }

    /// `IPortableDeviceManager::GetDeviceDescription`.
    pub fn get_device_description(&self, device_id: &str) -> Result<String, WpdError> {
        self.devices
            .get(device_id)
            .map(|d| d.description.clone())
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))
    }

    /// `IPortableDeviceManager::GetDeviceManufacturer`.
    pub fn get_device_manufacturer(&self, device_id: &str) -> Result<String, WpdError> {
        self.devices
            .get(device_id)
            .map(|d| d.manufacturer.clone())
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))
    }

    /// Fetch device metadata (source, mount path, capacity, open state).
    pub fn get_device_info(&self, device_id: &str) -> Result<&PortableDevice, WpdError> {
        self.devices
            .get(device_id)
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))
    }

    /// `IPortableDevice::Open`: opens a WPD device session.
    pub fn open_device(&mut self, device_id: &str) -> Result<(), WpdError> {
        let dev = self
            .devices
            .get_mut(device_id)
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))?;
        dev.opened = true;
        Ok(())
    }

    /// `IPortableDevice::Close`: closes a WPD device session.
    pub fn close_device(&mut self, device_id: &str) -> Result<(), WpdError> {
        let dev = self
            .devices
            .get_mut(device_id)
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))?;
        dev.opened = false;
        Ok(())
    }

    fn require_open(&self, device_id: &str) -> Result<&PortableDevice, WpdError> {
        let dev = self
            .devices
            .get(device_id)
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))?;
        if !dev.opened {
            return Err(WpdError::DeviceNotOpen(device_id.to_string()));
        }
        Ok(dev)
    }

    fn require_open_mut(&mut self, device_id: &str) -> Result<&mut PortableDevice, WpdError> {
        let dev = self
            .devices
            .get_mut(device_id)
            .ok_or_else(|| WpdError::DeviceNotFound(device_id.to_string()))?;
        if !dev.opened {
            return Err(WpdError::DeviceNotOpen(device_id.to_string()));
        }
        Ok(dev)
    }

    /// `IPortableDeviceContent::EnumObjects`: returns child object IDs under `parent_id`.
    pub fn enum_object_ids(
        &self,
        device_id: &str,
        parent_id: &str,
    ) -> Result<Vec<String>, WpdError> {
        let dev = self.require_open(device_id)?;
        if !dev.objects.contains_key(parent_id) {
            return Err(WpdError::ObjectNotFound(parent_id.to_string()));
        }
        Ok(dev
            .objects
            .values()
            .filter(|o| o.parent_id == parent_id)
            .map(|o| o.object_id.clone())
            .collect())
    }

    /// `IPortableDeviceProperties::GetValues`: returns WPD property map for `object_id`.
    pub fn get_object_properties(
        &self,
        device_id: &str,
        object_id: &str,
    ) -> Result<BTreeMap<String, WpdPropertyValue>, WpdError> {
        let dev = self.require_open(device_id)?;
        let obj = dev
            .objects
            .get(object_id)
            .ok_or_else(|| WpdError::ObjectNotFound(object_id.to_string()))?;

        let mut props = BTreeMap::new();
        props.insert(
            WPD_OBJECT_ID.to_string(),
            WpdPropertyValue::String(obj.object_id.clone()),
        );
        props.insert(
            WPD_OBJECT_PARENT_ID.to_string(),
            WpdPropertyValue::String(obj.parent_id.clone()),
        );
        props.insert(
            WPD_OBJECT_NAME.to_string(),
            WpdPropertyValue::String(obj.name.clone()),
        );
        props.insert(
            WPD_OBJECT_ORIGINAL_FILE_NAME.to_string(),
            WpdPropertyValue::String(obj.name.clone()),
        );
        props.insert(
            WPD_OBJECT_SIZE.to_string(),
            WpdPropertyValue::Uint64(obj.size),
        );
        props.insert(
            WPD_OBJECT_CONTENT_TYPE.to_string(),
            WpdPropertyValue::ContentType(obj.content_type),
        );
        props.insert(
            WPD_OBJECT_CAN_DELETE.to_string(),
            WpdPropertyValue::Bool(obj.can_delete),
        );

        if obj.object_id == "s10001" {
            let free = dev.capacity_bytes.saturating_sub(dev.used_bytes());
            props.insert(
                WPD_STORAGE_CAPACITY.to_string(),
                WpdPropertyValue::Uint64(dev.capacity_bytes),
            );
            props.insert(
                WPD_STORAGE_FREE_SPACE_IN_BYTES.to_string(),
                WpdPropertyValue::Uint64(free),
            );
        }

        Ok(props)
    }

    /// `IPortableDeviceContent::CreateObjectWithPropertiesOnly`: creates a folder under `parent_id`.
    pub fn create_folder(
        &mut self,
        device_id: &str,
        parent_id: &str,
        name: &str,
    ) -> Result<String, WpdError> {
        if name.is_empty() {
            return Err(WpdError::InvalidParameter(
                "folder name cannot be empty".to_string(),
            ));
        }
        let dev = self.require_open_mut(device_id)?;
        let parent = dev
            .objects
            .get(parent_id)
            .ok_or_else(|| WpdError::ObjectNotFound(parent_id.to_string()))?;
        if !matches!(
            parent.content_type,
            WpdContentType::FunctionalObject | WpdContentType::Folder
        ) {
            return Err(WpdError::ParentNotContainer(parent_id.to_string()));
        }
        let id = dev.alloc_object_id();
        dev.objects.insert(
            id.clone(),
            WpdObject {
                object_id: id.clone(),
                parent_id: parent_id.to_string(),
                name: name.to_string(),
                content_type: WpdContentType::Folder,
                size: 0,
                can_delete: true,
                data: Vec::new(),
            },
        );
        Ok(id)
    }

    /// `IPortableDeviceContent::CreateObjectWithPropertiesAndData`: creates a file object and
    /// writes its initial data stream.
    pub fn write_object_stream(
        &mut self,
        device_id: &str,
        parent_id: &str,
        name: &str,
        content_type: WpdContentType,
        data: &[u8],
    ) -> Result<String, WpdError> {
        if name.is_empty() {
            return Err(WpdError::InvalidParameter(
                "file name cannot be empty".to_string(),
            ));
        }
        if matches!(
            content_type,
            WpdContentType::FunctionalObject | WpdContentType::Folder
        ) {
            return Err(WpdError::InvalidParameter(
                "use create_folder for container objects".to_string(),
            ));
        }
        let dev = self.require_open_mut(device_id)?;
        let parent = dev
            .objects
            .get(parent_id)
            .ok_or_else(|| WpdError::ObjectNotFound(parent_id.to_string()))?;
        if !matches!(
            parent.content_type,
            WpdContentType::FunctionalObject | WpdContentType::Folder
        ) {
            return Err(WpdError::ParentNotContainer(parent_id.to_string()));
        }
        let new_size = data.len() as u64;
        if dev.used_bytes().saturating_add(new_size) > dev.capacity_bytes {
            return Err(WpdError::OutOfSpace);
        }
        let id = dev.alloc_object_id();
        dev.objects.insert(
            id.clone(),
            WpdObject {
                object_id: id.clone(),
                parent_id: parent_id.to_string(),
                name: name.to_string(),
                content_type,
                size: new_size,
                can_delete: true,
                data: data.to_vec(),
            },
        );
        Ok(id)
    }

    /// Stream write into an existing WPD file object starting at `offset`.
    pub fn update_object_stream(
        &mut self,
        device_id: &str,
        object_id: &str,
        offset: usize,
        data: &[u8],
    ) -> Result<usize, WpdError> {
        let dev = self.require_open_mut(device_id)?;
        let current_used = dev.used_bytes();
        let capacity = dev.capacity_bytes;
        let obj = dev
            .objects
            .get_mut(object_id)
            .ok_or_else(|| WpdError::ObjectNotFound(object_id.to_string()))?;
        if matches!(
            obj.content_type,
            WpdContentType::FunctionalObject | WpdContentType::Folder
        ) {
            return Err(WpdError::ObjectNotFile(object_id.to_string()));
        }
        let end = offset.saturating_add(data.len());
        let new_len = obj.data.len().max(end);
        let growth = (new_len as u64).saturating_sub(obj.size);
        if current_used.saturating_add(growth) > capacity {
            return Err(WpdError::OutOfSpace);
        }
        if obj.data.len() < end {
            obj.data.resize(end, 0);
        }
        obj.data[offset..end].copy_from_slice(data);
        obj.size = obj.data.len() as u64;
        Ok(data.len())
    }

    /// `IPortableDeviceResources::GetStream`: reads up to `max_len` bytes from `object_id` at `offset`.
    pub fn read_object_stream(
        &self,
        device_id: &str,
        object_id: &str,
        offset: usize,
        max_len: usize,
    ) -> Result<Vec<u8>, WpdError> {
        let dev = self.require_open(device_id)?;
        let obj = dev
            .objects
            .get(object_id)
            .ok_or_else(|| WpdError::ObjectNotFound(object_id.to_string()))?;
        if matches!(
            obj.content_type,
            WpdContentType::FunctionalObject | WpdContentType::Folder
        ) {
            return Err(WpdError::ObjectNotFile(object_id.to_string()));
        }
        if offset >= obj.data.len() {
            return Ok(Vec::new());
        }
        let end = offset.saturating_add(max_len).min(obj.data.len());
        Ok(obj.data[offset..end].to_vec())
    }

    /// `IPortableDeviceContent::Delete`: removes a WPD object (optionally recursively for folders).
    pub fn delete_object(
        &mut self,
        device_id: &str,
        object_id: &str,
        recursive: bool,
    ) -> Result<(), WpdError> {
        let dev = self.require_open_mut(device_id)?;
        let obj = dev
            .objects
            .get(object_id)
            .ok_or_else(|| WpdError::ObjectNotFound(object_id.to_string()))?;
        if !obj.can_delete {
            return Err(WpdError::CannotDelete(object_id.to_string()));
        }

        let mut to_remove = vec![object_id.to_string()];
        let mut cursor = 0;
        while cursor < to_remove.len() {
            let parent = to_remove[cursor].clone();
            cursor += 1;
            let children: Vec<String> = dev
                .objects
                .values()
                .filter(|o| o.parent_id == parent)
                .map(|o| o.object_id.clone())
                .collect();
            if !children.is_empty() && !recursive {
                return Err(WpdError::DirectoryNotEmpty(object_id.to_string()));
            }
            to_remove.extend(children);
        }

        for id in to_remove {
            dev.objects.remove(&id);
        }
        Ok(())
    }
}

// ============================================================================
// sensorsapi.dll & locationapi.dll - Virtual Sensors & Privacy-Respecting Location
// ============================================================================

/// Sensor category (`SENSOR_CATEGORY_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SensorCategory {
    Motion,
    Light,
    Electrical,
    Location,
}

/// Sensor operational state (`SensorState`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SensorState {
    Ready = 0,
    NotAvailable = 1,
    NoData = 2,
    Initializing = 3,
    AccessDenied = 4,
    Error = 5,
}

/// User privacy consent level for `locationapi.dll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocationPermission {
    /// Default: location access is blocked and returns `AccessDenied`.
    Denied,
    /// Coarse city-level location (~0.1 degree grid, no altitude, >= 5000 m error radius).
    Coarse,
    /// Full precision coordinates and altitude.
    Precise,
}

/// Virtual 3-axis accelerometer reading in standard gravities (`g`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AccelerometerReading {
    pub x_g: f64,
    pub y_g: f64,
    pub z_g: f64,
    pub timestamp_ms: u64,
}

/// Virtual ambient light sensor reading in lux.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AmbientLightReading {
    pub lux: f32,
    pub timestamp_ms: u64,
}

/// Virtual battery / power sensor reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BatteryReading {
    pub charge_percent: u8,
    pub ac_online: bool,
    pub charging: bool,
    pub remaining_seconds: Option<u32>,
    pub voltage_mv: u32,
    pub timestamp_ms: u64,
}

/// `ILatLongReport` location report returned by `locationapi.dll`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LatLongReport {
    pub latitude: f64,
    pub longitude: f64,
    pub error_radius_meters: f64,
    pub altitude_meters: Option<f64>,
    pub altitude_error_meters: Option<f64>,
    pub timestamp_ms: u64,
}

/// Descriptor for a registered virtual sensor (`ISensor`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SensorInfo {
    pub sensor_id: String,
    pub friendly_name: String,
    pub category: SensorCategory,
    pub state: SensorState,
    pub report_interval_ms: u32,
}

/// Error type for `SensorsLocationApi`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SensorError {
    AccessDenied,
    NotFound(String),
    NotAvailable,
    InvalidParameter(String),
}

pub const SENSOR_ID_ACCELEROMETER: &str = "{C2FB0F5F-E2D2-4C78-BCD0-352A9582819D}";
pub const SENSOR_ID_AMBIENT_LIGHT: &str = "{97F115C8-599A-4153-8894-D2D12899918A}";
pub const SENSOR_ID_BATTERY: &str = "{E4C77CE2-DCB7-46E9-8439-4FEC548833A6}";
pub const SENSOR_ID_LOCATION: &str = "{ED4CA589-327A-4FF9-A560-91DA4B48275E}";

/// Complete virtual `sensorsapi.dll` and `locationapi.dll` manager.
///
/// Location access defaults to [`LocationPermission::Denied`] so guest apps cannot read
/// coordinates without explicit user consent.
#[derive(Debug, Clone)]
pub struct SensorsLocationApi {
    sensors: BTreeMap<String, SensorInfo>,
    accelerometer: AccelerometerReading,
    ambient_light: AmbientLightReading,
    battery: BatteryReading,
    location_permission: LocationPermission,
    raw_location: Option<LatLongReport>,
}

impl Default for SensorsLocationApi {
    fn default() -> Self {
        Self::new()
    }
}

impl SensorsLocationApi {
    /// Create a new `SensorsLocationApi` with default virtual accelerometer, ambient light,
    /// battery, and privacy-locked location sensors.
    pub fn new() -> Self {
        let mut sensors = BTreeMap::new();
        sensors.insert(
            SENSOR_ID_ACCELEROMETER.to_string(),
            SensorInfo {
                sensor_id: SENSOR_ID_ACCELEROMETER.to_string(),
                friendly_name: "vibeOS Virtual 3-Axis Accelerometer".to_string(),
                category: SensorCategory::Motion,
                state: SensorState::Ready,
                report_interval_ms: 100,
            },
        );
        sensors.insert(
            SENSOR_ID_AMBIENT_LIGHT.to_string(),
            SensorInfo {
                sensor_id: SENSOR_ID_AMBIENT_LIGHT.to_string(),
                friendly_name: "vibeOS Virtual Ambient Light Sensor".to_string(),
                category: SensorCategory::Light,
                state: SensorState::Ready,
                report_interval_ms: 500,
            },
        );
        sensors.insert(
            SENSOR_ID_BATTERY.to_string(),
            SensorInfo {
                sensor_id: SENSOR_ID_BATTERY.to_string(),
                friendly_name: "vibeOS Virtual ACPI Battery Sensor".to_string(),
                category: SensorCategory::Electrical,
                state: SensorState::Ready,
                report_interval_ms: 1000,
            },
        );
        sensors.insert(
            SENSOR_ID_LOCATION.to_string(),
            SensorInfo {
                sensor_id: SENSOR_ID_LOCATION.to_string(),
                friendly_name: "vibeOS Privacy Location Provider".to_string(),
                category: SensorCategory::Location,
                state: SensorState::AccessDenied,
                report_interval_ms: 1000,
            },
        );

        Self {
            sensors,
            accelerometer: AccelerometerReading {
                x_g: 0.0,
                y_g: 0.0,
                z_g: -1.0,
                timestamp_ms: 0,
            },
            ambient_light: AmbientLightReading {
                lux: 300.0,
                timestamp_ms: 0,
            },
            battery: BatteryReading {
                charge_percent: 100,
                ac_online: true,
                charging: false,
                remaining_seconds: None,
                voltage_mv: 12_400,
                timestamp_ms: 0,
            },
            location_permission: LocationPermission::Denied,
            raw_location: Some(LatLongReport {
                latitude: 37.7749,
                longitude: -122.4194,
                error_radius_meters: 15.0,
                altitude_meters: Some(16.0),
                altitude_error_meters: Some(5.0),
                timestamp_ms: 0,
            }),
        }
    }

    /// `ISensorManager::GetSensorsByCategory`: returns all virtual sensors in a category.
    pub fn get_sensors_by_category(&self, category: SensorCategory) -> Vec<SensorInfo> {
        self.sensors
            .values()
            .filter(|s| s.category == category)
            .cloned()
            .collect()
    }

    /// `ISensor::GetState`: returns the current operational state of a sensor.
    pub fn get_sensor_state(&self, sensor_id: &str) -> Result<SensorState, SensorError> {
        self.sensors
            .get(sensor_id)
            .map(|s| s.state)
            .ok_or_else(|| SensorError::NotFound(sensor_id.to_string()))
    }

    /// Configure the reporting interval in milliseconds for a sensor.
    pub fn set_report_interval(
        &mut self,
        sensor_id: &str,
        interval_ms: u32,
    ) -> Result<(), SensorError> {
        if interval_ms == 0 {
            return Err(SensorError::InvalidParameter(
                "report interval must be > 0 ms".to_string(),
            ));
        }
        let sensor = self
            .sensors
            .get_mut(sensor_id)
            .ok_or_else(|| SensorError::NotFound(sensor_id.to_string()))?;
        sensor.report_interval_ms = interval_ms;
        Ok(())
    }

    /// Read the current virtual accelerometer sample.
    pub fn get_accelerometer_reading(&self) -> AccelerometerReading {
        self.accelerometer
    }

    /// Update the virtual accelerometer sample.
    pub fn set_accelerometer_reading(&mut self, reading: AccelerometerReading) {
        self.accelerometer = reading;
    }

    /// Read the current virtual ambient light sample in lux.
    pub fn get_ambient_light_reading(&self) -> AmbientLightReading {
        self.ambient_light
    }

    /// Update the virtual ambient light sample (clamped to >= 0.0 lux).
    pub fn set_ambient_light_reading(&mut self, mut reading: AmbientLightReading) {
        if reading.lux < 0.0 {
            reading.lux = 0.0;
        }
        self.ambient_light = reading;
    }

    /// Read the current virtual battery status.
    pub fn get_battery_reading(&self) -> BatteryReading {
        self.battery
    }

    /// Update the virtual battery status (charge clamped to 0..=100).
    pub fn set_battery_reading(&mut self, mut reading: BatteryReading) {
        reading.charge_percent = reading.charge_percent.min(100);
        self.battery = reading;
    }

    /// Query the current user location privacy consent level.
    pub fn get_location_permission(&self) -> LocationPermission {
        self.location_permission
    }

    /// Update user location privacy consent (`Denied`, `Coarse`, or `Precise`).
    pub fn set_location_permission(&mut self, permission: LocationPermission) {
        self.location_permission = permission;
        if let Some(loc_sensor) = self.sensors.get_mut(SENSOR_ID_LOCATION) {
            loc_sensor.state = match permission {
                LocationPermission::Denied => SensorState::AccessDenied,
                LocationPermission::Coarse | LocationPermission::Precise => {
                    if self.raw_location.is_some() {
                        SensorState::Ready
                    } else {
                        SensorState::NoData
                    }
                }
            };
        }
    }

    /// Supply or clear the underlying raw location fix.
    pub fn set_raw_location(&mut self, report: Option<LatLongReport>) {
        self.raw_location = report;
        self.set_location_permission(self.location_permission);
    }

    /// `ILocation::GetReportStatus` for `IID_ILatLongReport`.
    pub fn get_location_report_status(&self) -> SensorState {
        self.sensors
            .get(SENSOR_ID_LOCATION)
            .map(|s| s.state)
            .unwrap_or(SensorState::NotAvailable)
    }

    /// `ILocation::GetReport` for `IID_ILatLongReport`.
    ///
    /// Enforces privacy policy:
    /// - `Denied`: returns `Err(SensorError::AccessDenied)`.
    /// - `Coarse`: quantizes coordinates to 0.1 degree (~11 km), strips altitude, and enforces
    ///   at least 5000 meters error radius.
    /// - `Precise`: returns the exact configured `LatLongReport`.
    pub fn get_lat_long_report(&self) -> Result<LatLongReport, SensorError> {
        match self.location_permission {
            LocationPermission::Denied => Err(SensorError::AccessDenied),
            LocationPermission::Coarse => {
                let raw = self.raw_location.ok_or(SensorError::NotAvailable)?;
                let coarse_lat = (raw.latitude * 10.0).round() / 10.0;
                let coarse_lon = (raw.longitude * 10.0).round() / 10.0;
                Ok(LatLongReport {
                    latitude: coarse_lat,
                    longitude: coarse_lon,
                    error_radius_meters: raw.error_radius_meters.max(5000.0),
                    altitude_meters: None,
                    altitude_error_meters: None,
                    timestamp_ms: raw.timestamp_ms,
                })
            }
            LocationPermission::Precise => self.raw_location.ok_or(SensorError::NotAvailable),
        }
    }
}
