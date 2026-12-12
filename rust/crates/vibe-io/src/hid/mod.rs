//! USB, HID, VMMouse, INTERLNK, and guest input/cursor I/O subsystem.
//!
//! Zero external crate dependencies; compiles cleanly for both `x86_64` and `wasm32-unknown-unknown`.

pub mod interlnk;
pub mod mouse_sync;
pub mod usb_hid;
pub mod usb_msc;
pub mod vmmouse;

pub use interlnk::{
    build_short_names, HostDirEntry, HostFsBackend, HostTreeFs, InterlnkClient, InterlnkFrame,
    InterlnkOpcode, InterlnkOptions, InterlnkTransportState, InterlnkWireClient,
    InterlnkWireServer, MemoryHostFs,
};
pub use mouse_sync::{
    apply_pointer_acceleration, build_corner_homing_steps, compute_painted_video_rect,
    detect_guest_kernel_mouse, find_session_page_root, find_xp_ballistics_blocks,
    get_pointer_speed_multiplier, has_sandboxp_mouse_buffer, is_xp_ballistics_block,
    linearize_xp_ballistics, map_client_to_guest_coords, modern_cursor_set_from_disk_url,
    modern_ocr_name, read_sandboxp_mouse_coords, split_mouse_delta, translate_session_va,
    write_sandboxp_mouse_coords, xp_mouse_sensitivity_factor, CanvasObjectFit, DisplayRect,
    GuestKernelMouseKind, GuestKernelMouseSync, GuestKernelMouseTarget, GuestMouseMachine,
    HostVirtualCursor, MappedGuestCoords, ModernCursorEra, ModernCursorShape,
    ModernGuestCursorState, MouseDeltaStep, PageRoot, PagingMode, PaintedVideoRect,
    PointerAccelerationSettings, SubpixelDeltaAccumulator,
};
pub use usb_hid::{
    ps2_set1_to_usb_hid_usage, scale_to_usb_tablet_coord, UsbHidKeyboard, UsbHidTablet,
};
pub use usb_msc::{
    MemoryBlockBackend, UsbMassStorageDevice, UsbMassStorageOptions, UsbStorageBackend,
};
pub use vmmouse::{encode_vmmouse_buttons, scale_to_vmmouse_coord, VmMouse, VmportRegs};

/// Standard 512-byte sector size shared by USB Mass Storage and INTERLNK block framing.
pub const SECTOR_SIZE: usize = 512;

/// Result of a USB IN transfer on a bulk or interrupt endpoint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsbInResult {
    Data(Vec<u8>),
    Nak,
    Stall,
}

/// Result of a USB OUT transfer on a bulk or interrupt endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsbOutResult {
    Ack,
    Stall,
}

/// Decoded 8-byte USB control SETUP packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UsbSetupPacket {
    pub bm_request_type: u8,
    pub b_request: u8,
    pub w_value: u16,
    pub w_index: u16,
    pub w_length: u16,
}

impl UsbSetupPacket {
    /// Parse an 8-byte little-endian USB SETUP packet.
    pub fn parse(pkt: &[u8]) -> Option<Self> {
        if pkt.len() < 8 {
            return None;
        }
        Some(Self {
            bm_request_type: pkt[0],
            b_request: pkt[1],
            w_value: u16::from_le_bytes([pkt[2], pkt[3]]),
            w_index: u16::from_le_bytes([pkt[4], pkt[5]]),
            w_length: u16::from_le_bytes([pkt[6], pkt[7]]),
        })
    }

    /// Request type field: 0 = Standard, 1 = Class, 2 = Vendor.
    pub fn request_type(&self) -> u8 {
        (self.bm_request_type >> 5) & 0x03
    }

    /// Recipient field: 0 = Device, 1 = Interface, 2 = Endpoint, 3 = Other.
    pub fn recipient(&self) -> u8 {
        self.bm_request_type & 0x1F
    }
}

/// Error returned when deserializing a binary device snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SnapshotError {
    InvalidMagic,
    UnsupportedVersion(u32),
    Truncated,
    InvalidData(&'static str),
}

impl std::fmt::Display for SnapshotError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SnapshotError::InvalidMagic => write!(f, "invalid snapshot magic"),
            SnapshotError::UnsupportedVersion(v) => write!(f, "unsupported snapshot version: {v}"),
            SnapshotError::Truncated => write!(f, "truncated snapshot buffer"),
            SnapshotError::InvalidData(msg) => write!(f, "invalid snapshot data: {msg}"),
        }
    }
}

impl std::error::Error for SnapshotError {}

/// Encode an ASCII/UTF-16 string into a standard USB string descriptor (type 0x03).
pub fn encode_usb_string_descriptor(text: &str) -> Vec<u8> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let total_len = (2 + units.len() * 2).min(255);
    let max_units = (total_len - 2) / 2;
    let mut out = Vec::with_capacity(2 + max_units * 2);
    out.push((2 + max_units * 2) as u8);
    out.push(0x03);
    for unit in units.into_iter().take(max_units) {
        let bytes = unit.to_le_bytes();
        out.push(bytes[0]);
        out.push(bytes[1]);
    }
    out
}

/// Small binary reader helper for deterministic little-endian snapshot decoding.
pub(crate) struct BinReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> BinReader<'a> {
    pub(crate) fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    pub(crate) fn read_u8(&mut self) -> Result<u8, SnapshotError> {
        if self.pos + 1 > self.buf.len() {
            return Err(SnapshotError::Truncated);
        }
        let v = self.buf[self.pos];
        self.pos += 1;
        Ok(v)
    }

    pub(crate) fn read_i8(&mut self) -> Result<i8, SnapshotError> {
        Ok(self.read_u8()? as i8)
    }

    pub(crate) fn read_bool(&mut self) -> Result<bool, SnapshotError> {
        match self.read_u8()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(SnapshotError::InvalidData("expected boolean 0 or 1")),
        }
    }

    pub(crate) fn read_u16(&mut self) -> Result<u16, SnapshotError> {
        if self.pos + 2 > self.buf.len() {
            return Err(SnapshotError::Truncated);
        }
        let v = u16::from_le_bytes([self.buf[self.pos], self.buf[self.pos + 1]]);
        self.pos += 2;
        Ok(v)
    }

    pub(crate) fn read_i16(&mut self) -> Result<i16, SnapshotError> {
        Ok(self.read_u16()? as i16)
    }

    pub(crate) fn read_u32(&mut self) -> Result<u32, SnapshotError> {
        if self.pos + 4 > self.buf.len() {
            return Err(SnapshotError::Truncated);
        }
        let v = u32::from_le_bytes([
            self.buf[self.pos],
            self.buf[self.pos + 1],
            self.buf[self.pos + 2],
            self.buf[self.pos + 3],
        ]);
        self.pos += 4;
        Ok(v)
    }

    pub(crate) fn read_u64(&mut self) -> Result<u64, SnapshotError> {
        if self.pos + 8 > self.buf.len() {
            return Err(SnapshotError::Truncated);
        }
        let v = u64::from_le_bytes([
            self.buf[self.pos],
            self.buf[self.pos + 1],
            self.buf[self.pos + 2],
            self.buf[self.pos + 3],
            self.buf[self.pos + 4],
            self.buf[self.pos + 5],
            self.buf[self.pos + 6],
            self.buf[self.pos + 7],
        ]);
        self.pos += 8;
        Ok(v)
    }

    pub(crate) fn read_bytes(&mut self, len: usize) -> Result<&'a [u8], SnapshotError> {
        if self.pos.saturating_add(len) > self.buf.len() {
            return Err(SnapshotError::Truncated);
        }
        let slice = &self.buf[self.pos..self.pos + len];
        self.pos += len;
        Ok(slice)
    }

    pub(crate) fn read_vec(&mut self, max_len: usize) -> Result<Vec<u8>, SnapshotError> {
        let len = self.read_u32()? as usize;
        if len > max_len {
            return Err(SnapshotError::InvalidData("vector exceeds maximum length"));
        }
        Ok(self.read_bytes(len)?.to_vec())
    }
}
