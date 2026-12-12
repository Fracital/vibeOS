//! USB HID Boot Keyboard and USB HID Absolute Tablet devices and descriptors.
//!
//! Matches `src/dos/usbTablet.ts` (QEMU-compatible USB HID Absolute Tablet 0627:0001 and
//! USB HID Boot Keyboard 0627:0002) with ring-buffered interrupt IN reports and snapshots.

use std::collections::VecDeque;

use super::{
    encode_usb_string_descriptor, BinReader, SnapshotError, UsbInResult, UsbSetupPacket,
};

pub const USB_TABLET_VENDOR_ID: u16 = 0x0627;
pub const USB_TABLET_PRODUCT_ID: u16 = 0x0001;
pub const USB_TABLET_MAX_COORD: u16 = 32767;
pub const USB_TABLET_MAX_QUEUE: usize = 64;

pub const USB_KEYBOARD_VENDOR_ID: u16 = 0x0627;
pub const USB_KEYBOARD_PRODUCT_ID: u16 = 0x0002;
pub const USB_KEYBOARD_MAX_QUEUE: usize = 64;

const KBD_SNAPSHOT_MAGIC: [u8; 4] = *b"UHKB";
const TAB_SNAPSHOT_MAGIC: [u8; 4] = *b"UHTB";
const SNAPSHOT_VERSION: u32 = 1;

/// Standard QEMU USB HID Absolute Tablet Report Descriptor (74 bytes).
/// 6-byte report: `[buttons(3 bits) + pad(5 bits), xLo, xHi (0..32767), yLo, yHi (0..32767), wheel(-127..127)]`.
pub const USB_TABLET_HID_REPORT_DESC: [u8; 74] = [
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
    0x35, 0x00, //     Physical Minimum (0)
    0x46, 0xFF, 0x7F, // Physical Maximum (32767)
    0x75, 0x10, //     Report Size (16)
    0x95, 0x02, //     Report Count (2)
    0x81, 0x02, //     Input (Data, Var, Abs)
    0x05, 0x01, //     Usage Page (Generic Desktop)
    0x09, 0x38, //     Usage (Wheel)
    0x15, 0x81, //     Logical Minimum (-127)
    0x25, 0x7F, //     Logical Maximum (127)
    0x35, 0x00, //     Physical Minimum (0)
    0x45, 0x00, //     Physical Maximum (0)
    0x75, 0x08, //     Report Size (8)
    0x95, 0x01, //     Report Count (1)
    0x81, 0x06, //     Input (Data, Var, Rel)
    0xC0, //   End Collection
    0xC0, // End Collection
];

pub const USB_TABLET_DEVICE_DESC: [u8; 18] = [
    18,
    0x01,
    0x00,
    0x01, // bcdUSB 1.00
    0x00,
    0x00,
    0x00,
    0x08, // bMaxPacketSize0
    (USB_TABLET_VENDOR_ID & 0xFF) as u8,
    (USB_TABLET_VENDOR_ID >> 8) as u8,
    (USB_TABLET_PRODUCT_ID & 0xFF) as u8,
    (USB_TABLET_PRODUCT_ID >> 8) as u8,
    0x00,
    0x00,
    0x01,
    0x02,
    0x03,
    0x01,
];

pub const USB_TABLET_HID_DESC: [u8; 9] = [
    9,
    0x21,
    0x00,
    0x01, // bcdHID 1.00
    0x00,
    0x01,
    0x22,
    (USB_TABLET_HID_REPORT_DESC.len() & 0xFF) as u8,
    (USB_TABLET_HID_REPORT_DESC.len() >> 8) as u8,
];

pub const USB_TABLET_CONFIG_DESC: [u8; 34] = [
    // Configuration Descriptor (9 bytes)
    9, 0x02, 34, 0, 1, 1, 0, 0xA0, 50,
    // Interface Descriptor (9 bytes)
    9, 0x04, 0, 0, 1, 0x03, 0x00, 0x00, 0,
    // HID Descriptor (9 bytes)
    9, 0x21, 0x00, 0x01, 0x00, 0x01, 0x22, 74, 0,
    // Endpoint Descriptor (7 bytes)
    7, 0x05, 0x81, 0x03, 8, 0, 10,
];

/// Standard USB HID 1.11 Appendix B.1 Boot Keyboard Report Descriptor (63 bytes).
pub const USB_KEYBOARD_HID_REPORT_DESC: [u8; 63] = [
    0x05, 0x01, // Usage Page (Generic Desktop)
    0x09, 0x06, // Usage (Keyboard)
    0xA1, 0x01, // Collection (Application)
    0x05, 0x07, //   Usage Page (Keyboard/Keypad)
    0x19, 0xE0, //   Usage Minimum (224, Left Control)
    0x29, 0xE7, //   Usage Maximum (231, Right GUI)
    0x15, 0x00, //   Logical Minimum (0)
    0x25, 0x01, //   Logical Maximum (1)
    0x75, 0x01, //   Report Size (1)
    0x95, 0x08, //   Report Count (8)
    0x81, 0x02, //   Input (Data, Var, Abs)
    0x95, 0x01, //   Report Count (1)
    0x75, 0x08, //   Report Size (8)
    0x81, 0x01, //   Input (Const)
    0x95, 0x05, //   Report Count (5)
    0x75, 0x01, //   Report Size (1)
    0x05, 0x08, //   Usage Page (LEDs)
    0x19, 0x01, //   Usage Minimum (1, Num Lock)
    0x29, 0x05, //   Usage Maximum (5, Kana)
    0x91, 0x02, //   Output (Data, Var, Abs)
    0x95, 0x01, //   Report Count (1)
    0x75, 0x03, //   Report Size (3)
    0x91, 0x01, //   Output (Const)
    0x95, 0x06, //   Report Count (6)
    0x75, 0x08, //   Report Size (8)
    0x15, 0x00, //   Logical Minimum (0)
    0x25, 0x65, //   Logical Maximum (101)
    0x05, 0x07, //   Usage Page (Keyboard/Keypad)
    0x19, 0x00, //   Usage Minimum (0)
    0x29, 0x65, //   Usage Maximum (101)
    0x81, 0x00, //   Input (Data, Array)
    0xC0, // End Collection
];

pub const USB_KEYBOARD_DEVICE_DESC: [u8; 18] = [
    18,
    0x01,
    0x10,
    0x01, // bcdUSB 1.10
    0x00,
    0x00,
    0x00,
    0x08, // bMaxPacketSize0
    (USB_KEYBOARD_VENDOR_ID & 0xFF) as u8,
    (USB_KEYBOARD_VENDOR_ID >> 8) as u8,
    (USB_KEYBOARD_PRODUCT_ID & 0xFF) as u8,
    (USB_KEYBOARD_PRODUCT_ID >> 8) as u8,
    0x00,
    0x00,
    0x01,
    0x02,
    0x03,
    0x01,
];

pub const USB_KEYBOARD_HID_DESC: [u8; 9] = [
    9,
    0x21,
    0x11,
    0x01, // bcdHID 1.11
    0x00,
    0x01,
    0x22,
    (USB_KEYBOARD_HID_REPORT_DESC.len() & 0xFF) as u8,
    (USB_KEYBOARD_HID_REPORT_DESC.len() >> 8) as u8,
];

pub const USB_KEYBOARD_CONFIG_DESC: [u8; 34] = [
    // Configuration Descriptor (9 bytes)
    9, 0x02, 34, 0, 1, 1, 0, 0xA0, 50,
    // Interface Descriptor (9 bytes)
    9, 0x04, 0, 0, 1, 0x03, 0x01, 0x01, 0,
    // HID Descriptor (9 bytes)
    9, 0x21, 0x11, 0x01, 0x00, 0x01, 0x22, 63, 0,
    // Endpoint Descriptor (7 bytes)
    7, 0x05, 0x81, 0x03, 8, 0, 10,
];

/// Map a PS/2 Set-1 make scancode (0x00..0x7F) to USB HID Usage Page 0x07 (Keyboard/Keypad).
pub fn ps2_set1_to_usb_hid_usage(scancode: u8, extended: bool) -> u8 {
    let make = scancode & 0x7F;
    if extended {
        match make {
            0x1C => 0x58, // Keypad Enter
            0x1D => 0xE4, // Right Ctrl
            0x35 => 0x54, // Keypad /
            0x37 => 0x46, // Print Screen
            0x38 => 0xE6, // Right Alt
            0x46 => 0x48, // Pause / Break
            0x47 => 0x4A, // Home
            0x48 => 0x52, // Up Arrow
            0x49 => 0x4B, // Page Up
            0x4B => 0x50, // Left Arrow
            0x4D => 0x4F, // Right Arrow
            0x4F => 0x4D, // End
            0x50 => 0x51, // Down Arrow
            0x51 => 0x4E, // Page Down
            0x52 => 0x49, // Insert
            0x53 => 0x4C, // Delete
            0x5B => 0xE3, // Left GUI
            0x5C => 0xE7, // Right GUI
            0x5D => 0x65, // Application (Menu)
            _ => 0,
        }
    } else {
        match make {
            0x01 => 0x29, // Escape
            0x02 => 0x1E, // 1
            0x03 => 0x1F, // 2
            0x04 => 0x20, // 3
            0x05 => 0x21, // 4
            0x06 => 0x22, // 5
            0x07 => 0x23, // 6
            0x08 => 0x24, // 7
            0x09 => 0x25, // 8
            0x0A => 0x26, // 9
            0x0B => 0x27, // 0
            0x0C => 0x2D, // -
            0x0D => 0x2E, // =
            0x0E => 0x2A, // Backspace
            0x0F => 0x2B, // Tab
            0x10 => 0x14, // Q
            0x11 => 0x1A, // W
            0x12 => 0x08, // E
            0x13 => 0x15, // R
            0x14 => 0x17, // T
            0x15 => 0x1C, // Y
            0x16 => 0x18, // U
            0x17 => 0x0C, // I
            0x18 => 0x12, // O
            0x19 => 0x13, // P
            0x1A => 0x2F, // [
            0x1B => 0x30, // ]
            0x1C => 0x28, // Enter
            0x1D => 0xE0, // Left Ctrl
            0x1E => 0x04, // A
            0x1F => 0x16, // S
            0x20 => 0x07, // D
            0x21 => 0x09, // F
            0x22 => 0x0A, // G
            0x23 => 0x0B, // H
            0x24 => 0x0D, // J
            0x25 => 0x0E, // K
            0x26 => 0x0F, // L
            0x27 => 0x33, // ;
            0x28 => 0x34, // '
            0x29 => 0x35, // `
            0x2A => 0xE1, // Left Shift
            0x2B => 0x31, // \
            0x2C => 0x1D, // Z
            0x2D => 0x1B, // X
            0x2E => 0x06, // C
            0x2F => 0x19, // V
            0x30 => 0x05, // B
            0x31 => 0x11, // N
            0x32 => 0x10, // M
            0x33 => 0x36, // ,
            0x34 => 0x37, // .
            0x35 => 0x38, // /
            0x36 => 0xE5, // Right Shift
            0x37 => 0x55, // Keypad *
            0x38 => 0xE2, // Left Alt
            0x39 => 0x2C, // Space
            0x3A => 0x39, // Caps Lock
            0x3B => 0x3A, // F1
            0x3C => 0x3B, // F2
            0x3D => 0x3C, // F3
            0x3E => 0x3D, // F4
            0x3F => 0x3E, // F5
            0x40 => 0x3F, // F6
            0x41 => 0x40, // F7
            0x42 => 0x41, // F8
            0x43 => 0x42, // F9
            0x44 => 0x43, // F10
            0x45 => 0x53, // Num Lock
            0x46 => 0x47, // Scroll Lock
            0x47 => 0x5F, // Keypad 7
            0x48 => 0x60, // Keypad 8
            0x49 => 0x61, // Keypad 9
            0x4A => 0x56, // Keypad -
            0x4B => 0x5C, // Keypad 4
            0x4C => 0x5D, // Keypad 5
            0x4D => 0x5E, // Keypad 6
            0x4E => 0x57, // Keypad +
            0x4F => 0x59, // Keypad 1
            0x50 => 0x5A, // Keypad 2
            0x51 => 0x5B, // Keypad 3
            0x52 => 0x62, // Keypad 0
            0x53 => 0x63, // Keypad .
            0x54 => 0x46, // SysRq
            0x56 => 0x64, // Non-US \ and |
            0x57 => 0x44, // F11
            0x58 => 0x45, // F12
            _ => 0,
        }
    }
}

/// Scale a guest pixel coordinate into the 0..32767 USB HID tablet range using pixel-center rounding
/// so Windows' `floor(n * size / 65536)` lands on the exact pixel.
pub fn scale_to_usb_tablet_coord(coord: f64, screen_size: u32) -> u16 {
    if screen_size <= 1 {
        return 0;
    }
    let clamped = coord.round().clamp(0.0, (screen_size - 1) as f64);
    let scaled = ((clamped + 0.5) * (USB_TABLET_MAX_COORD as f64)) / (screen_size as f64);
    scaled.round().clamp(0.0, USB_TABLET_MAX_COORD as f64) as u16
}

/// USB HID Boot Keyboard (8-byte IN report, 1-byte LED OUT report, 6-key rollover).
#[derive(Debug, Clone)]
pub struct UsbHidKeyboard {
    pub address: u8,
    pending_address: i16,
    pub configuration: u8,
    pub idle_rate: u8,
    pub protocol: u8, // 0 = Boot Protocol, 1 = Report Protocol
    leds: u8,
    modifiers: u8,
    pressed_keys: Vec<u8>,
    report_queue: VecDeque<[u8; 8]>,
    pending_e0: bool,
    pending_set_report: bool,
    ctrl_data: Vec<u8>,
    ctrl_offset: usize,
}

impl Default for UsbHidKeyboard {
    fn default() -> Self {
        Self::new()
    }
}

impl UsbHidKeyboard {
    pub fn new() -> Self {
        Self {
            address: 0,
            pending_address: -1,
            configuration: 0,
            idle_rate: 0,
            protocol: 1,
            leds: 0,
            modifiers: 0,
            pressed_keys: Vec::new(),
            report_queue: VecDeque::new(),
            pending_e0: false,
            pending_set_report: false,
            ctrl_data: Vec::new(),
            ctrl_offset: 0,
        }
    }

    pub fn reset(&mut self) {
        self.address = 0;
        self.pending_address = -1;
        self.configuration = 0;
        self.idle_rate = 0;
        self.protocol = 1;
        self.leds = 0;
        self.modifiers = 0;
        self.pressed_keys.clear();
        self.report_queue.clear();
        self.pending_e0 = false;
        self.pending_set_report = false;
        self.ctrl_data.clear();
        self.ctrl_offset = 0;
    }

    pub fn leds(&self) -> u8 {
        self.leds & 0x1F
    }

    pub fn modifiers(&self) -> u8 {
        self.modifiers
    }

    pub fn pressed_keys(&self) -> &[u8] {
        &self.pressed_keys
    }

    pub fn queued_reports(&self) -> usize {
        self.report_queue.len()
    }

    /// Build the current 8-byte USB HID Boot Keyboard report.
    pub fn current_report(&self) -> [u8; 8] {
        let mut out = [0u8; 8];
        out[0] = self.modifiers;
        out[1] = 0x00;
        if self.pressed_keys.len() > 6 {
            // USB HID Boot Keyboard spec: ErrorRollOver (0x01) in all 6 slots.
            out[2..8].fill(0x01);
        } else {
            for (i, &k) in self.pressed_keys.iter().enumerate() {
                out[2 + i] = k;
            }
        }
        out
    }

    /// Update state for a USB HID Usage Page 0x07 key and enqueue a report if state changed.
    pub fn set_hid_key(&mut self, usage: u8, pressed: bool) -> bool {
        if usage == 0 {
            return false;
        }
        let mut changed = false;
        if (0xE0..=0xE7).contains(&usage) {
            let bit = 1u8 << (usage - 0xE0);
            let next = if pressed {
                self.modifiers | bit
            } else {
                self.modifiers & !bit
            };
            if next != self.modifiers {
                self.modifiers = next;
                changed = true;
            }
        } else if !pressed {
            if let Some(pos) = self.pressed_keys.iter().position(|&k| k == usage) {
                self.pressed_keys.remove(pos);
                changed = true;
            }
        } else if !self.pressed_keys.contains(&usage) {
            self.pressed_keys.push(usage);
            changed = true;
        }

        if changed {
            if self.report_queue.len() >= USB_KEYBOARD_MAX_QUEUE {
                self.report_queue.pop_front();
            }
            self.report_queue.push_back(self.current_report());
        }
        changed
    }

    /// Inject a PS/2 Set-1 scancode byte (handling 0xE0 prefix automatically).
    pub fn inject_scancode(&mut self, scancode: u8, extended: bool) -> bool {
        if !extended && scancode == 0xE0 {
            self.pending_e0 = true;
            return false;
        }
        let is_ext = extended || self.pending_e0;
        self.pending_e0 = false;
        if scancode == 0xE1 {
            return false;
        }
        let is_break = (scancode & 0x80) != 0;
        let usage = ps2_set1_to_usb_hid_usage(scancode, is_ext);
        self.set_hid_key(usage, !is_break)
    }

    fn string_descriptor(index: u8) -> Option<Vec<u8>> {
        match index {
            0 => Some(vec![4, 0x03, 0x09, 0x04]),
            1 => Some(encode_usb_string_descriptor("vibeDOS")),
            2 => Some(encode_usb_string_descriptor("vibeDOS USB Keyboard")),
            3 => Some(encode_usb_string_descriptor("43")),
            _ => None,
        }
    }

    fn set_ctrl_reply(&mut self, bytes: &[u8], w_len: usize) -> bool {
        let take = bytes.len().min(w_len);
        self.ctrl_data.clear();
        self.ctrl_data.extend_from_slice(&bytes[..take]);
        true
    }

    /// Handle EP0 SETUP packet.
    pub fn setup(&mut self, pkt: &[u8]) -> bool {
        let Some(req) = UsbSetupPacket::parse(pkt) else {
            return false;
        };
        self.ctrl_data.clear();
        self.ctrl_offset = 0;
        self.pending_set_report = false;
        let w_len = req.w_length as usize;

        match req.request_type() {
            0 => match req.b_request {
                0x00 => self.set_ctrl_reply(&[0x00, 0x00], w_len),
                0x01 | 0x03 | 0x0B => true,
                0x05 => {
                    self.pending_address = (req.w_value & 0x7F) as i16;
                    true
                }
                0x06 => {
                    let desc_type = (req.w_value >> 8) as u8;
                    let desc_index = (req.w_value & 0xFF) as u8;
                    match desc_type {
                        0x01 => self.set_ctrl_reply(&USB_KEYBOARD_DEVICE_DESC, w_len),
                        0x02 => self.set_ctrl_reply(&USB_KEYBOARD_CONFIG_DESC, w_len),
                        0x03 => match Self::string_descriptor(desc_index) {
                            Some(s) => self.set_ctrl_reply(&s, w_len),
                            None => false,
                        },
                        0x21 => self.set_ctrl_reply(&USB_KEYBOARD_HID_DESC, w_len),
                        0x22 => self.set_ctrl_reply(&USB_KEYBOARD_HID_REPORT_DESC, w_len),
                        _ => false,
                    }
                }
                0x08 => self.set_ctrl_reply(&[self.configuration], w_len),
                0x09 => {
                    self.configuration = (req.w_value & 0xFF) as u8;
                    true
                }
                0x0A => self.set_ctrl_reply(&[0x00], w_len),
                _ => false,
            },
            1 => match req.b_request {
                0x01 => {
                    let rep = self.current_report();
                    self.set_ctrl_reply(&rep, w_len)
                }
                0x02 => self.set_ctrl_reply(&[self.idle_rate], w_len),
                0x03 => self.set_ctrl_reply(&[self.protocol], w_len),
                0x09 => {
                    self.pending_set_report = true;
                    true
                }
                0x0A => {
                    self.idle_rate = (req.w_value >> 8) as u8;
                    true
                }
                0x0B => {
                    self.protocol = (req.w_value & 0xFF) as u8;
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    pub fn control_in(&mut self, max_len: usize) -> Vec<u8> {
        if self.pending_address >= 0 && max_len == 0 {
            self.address = (self.pending_address & 0x7F) as u8;
            self.pending_address = -1;
            return Vec::new();
        }
        let avail = self.ctrl_data.len().saturating_sub(self.ctrl_offset);
        let n = max_len.min(avail);
        let out = self.ctrl_data[self.ctrl_offset..self.ctrl_offset + n].to_vec();
        self.ctrl_offset += n;
        out
    }

    pub fn control_out(&mut self, data: &[u8]) {
        if self.pending_set_report && !data.is_empty() {
            self.leds = data[0] & 0x1F;
            self.pending_set_report = false;
        }
    }

    /// Poll interrupt IN endpoint 1 for the next queued 8-byte keyboard report.
    pub fn poll_interrupt_in(&mut self, max_len: usize) -> UsbInResult {
        if self.configuration == 0 {
            return UsbInResult::Nak;
        }
        let Some(report) = self.report_queue.pop_front() else {
            return UsbInResult::Nak;
        };
        let n = report.len().min(max_len);
        UsbInResult::Data(report[..n].to_vec())
    }

    pub fn to_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(64 + self.report_queue.len() * 8);
        out.extend_from_slice(&KBD_SNAPSHOT_MAGIC);
        out.extend_from_slice(&SNAPSHOT_VERSION.to_le_bytes());
        out.push(self.address);
        out.extend_from_slice(&self.pending_address.to_le_bytes());
        out.push(self.configuration);
        out.push(self.idle_rate);
        out.push(self.protocol);
        out.push(self.leds & 0x1F);
        out.push(self.modifiers);
        out.push(u8::from(self.pending_e0));
        out.push(u8::from(self.pending_set_report));
        out.extend_from_slice(&(self.pressed_keys.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.pressed_keys);
        out.extend_from_slice(&(self.report_queue.len() as u32).to_le_bytes());
        for rep in &self.report_queue {
            out.extend_from_slice(rep);
        }
        out
    }

    pub fn from_snapshot(&mut self, data: &[u8]) -> Result<(), SnapshotError> {
        let mut r = BinReader::new(data);
        if r.read_bytes(4)? != KBD_SNAPSHOT_MAGIC {
            return Err(SnapshotError::InvalidMagic);
        }
        let ver = r.read_u32()?;
        if ver != SNAPSHOT_VERSION {
            return Err(SnapshotError::UnsupportedVersion(ver));
        }
        let address = r.read_u8()? & 0x7F;
        let pending_address = r.read_i16()?;
        let configuration = r.read_u8()?;
        let idle_rate = r.read_u8()?;
        let protocol = r.read_u8()?;
        let leds = r.read_u8()? & 0x1F;
        let modifiers = r.read_u8()?;
        let pending_e0 = r.read_bool()?;
        let pending_set_report = r.read_bool()?;
        let pressed_keys = r.read_vec(256)?;
        let qlen = r.read_u32()? as usize;
        if qlen > USB_KEYBOARD_MAX_QUEUE {
            return Err(SnapshotError::InvalidData("keyboard report queue too large"));
        }
        let mut report_queue = VecDeque::with_capacity(qlen);
        for _ in 0..qlen {
            let slice = r.read_bytes(8)?;
            let mut rep = [0u8; 8];
            rep.copy_from_slice(slice);
            report_queue.push_back(rep);
        }

        self.address = address;
        self.pending_address = pending_address;
        self.configuration = configuration;
        self.idle_rate = idle_rate;
        self.protocol = protocol;
        self.leds = leds;
        self.modifiers = modifiers;
        self.pending_e0 = pending_e0;
        self.pending_set_report = pending_set_report;
        self.pressed_keys = pressed_keys;
        self.report_queue = report_queue;
        self.ctrl_data.clear();
        self.ctrl_offset = 0;
        Ok(())
    }
}

/// USB HID Absolute Tablet (6-byte report: buttons, 16-bit X/Y 0..32767, wheel, ring buffer).
#[derive(Debug, Clone)]
pub struct UsbHidTablet {
    pub address: u8,
    pending_address: i16,
    pub configuration: u8,
    pub idle_rate: u8,
    pub protocol: u8,
    abs_x: u16,
    abs_y: u16,
    buttons: u8,
    wheel: i8,
    resync_pending: bool,
    report_queue: VecDeque<[u8; 6]>,
    ctrl_data: Vec<u8>,
    ctrl_offset: usize,
}

impl Default for UsbHidTablet {
    fn default() -> Self {
        Self::new()
    }
}

impl UsbHidTablet {
    pub fn new() -> Self {
        Self {
            address: 0,
            pending_address: -1,
            configuration: 0,
            idle_rate: 0,
            protocol: 1,
            abs_x: 0,
            abs_y: 0,
            buttons: 0,
            wheel: 0,
            resync_pending: true,
            report_queue: VecDeque::new(),
            ctrl_data: Vec::new(),
            ctrl_offset: 0,
        }
    }

    pub fn reset(&mut self) {
        self.address = 0;
        self.pending_address = -1;
        self.configuration = 0;
        self.idle_rate = 0;
        self.protocol = 1;
        self.ctrl_data.clear();
        self.ctrl_offset = 0;
        self.report_queue.clear();
        self.resync_pending = true;
    }

    pub fn abs_x(&self) -> u16 {
        self.abs_x
    }

    pub fn abs_y(&self) -> u16 {
        self.abs_y
    }

    pub fn buttons(&self) -> u8 {
        self.buttons
    }

    pub fn wheel(&self) -> i8 {
        self.wheel
    }

    pub fn queued_reports(&self) -> usize {
        self.report_queue.len()
    }

    /// Encode the current 6-byte absolute tablet report.
    pub fn current_report(&self) -> [u8; 6] {
        let x = self.abs_x.to_le_bytes();
        let y = self.abs_y.to_le_bytes();
        [
            self.buttons & 0x07,
            x[0],
            x[1],
            y[0],
            y[1],
            self.wheel as u8,
        ]
    }

    /// Update absolute pointer position and enqueue a report if changed or resync is pending.
    pub fn set_absolute_position(
        &mut self,
        x: f64,
        y: f64,
        screen_width: u32,
        screen_height: u32,
        buttons: u8,
        wheel: i32,
    ) -> bool {
        let nx = scale_to_usb_tablet_coord(x, screen_width);
        let ny = scale_to_usb_tablet_coord(y, screen_height);
        let btn = buttons & 0x07;
        let wh = wheel.clamp(-127, 127) as i8;
        let changed = self.resync_pending
            || nx != self.abs_x
            || ny != self.abs_y
            || btn != self.buttons
            || wh != 0;
        self.resync_pending = false;
        self.abs_x = nx;
        self.abs_y = ny;
        self.buttons = btn;
        self.wheel = wh;
        if changed {
            if self.report_queue.len() >= USB_TABLET_MAX_QUEUE {
                self.report_queue.pop_front();
            }
            self.report_queue.push_back(self.current_report());
            self.wheel = 0;
        }
        changed
    }

    fn string_descriptor(index: u8) -> Option<Vec<u8>> {
        match index {
            0 => Some(vec![4, 0x03, 0x09, 0x04]),
            1 => Some(encode_usb_string_descriptor("vibeDOS")),
            2 => Some(encode_usb_string_descriptor("QEMU USB Tablet")),
            3 => Some(encode_usb_string_descriptor("42")),
            _ => None,
        }
    }

    fn set_ctrl_reply(&mut self, bytes: &[u8], w_len: usize) -> bool {
        let take = bytes.len().min(w_len);
        self.ctrl_data.clear();
        self.ctrl_data.extend_from_slice(&bytes[..take]);
        true
    }

    /// Handle EP0 SETUP packet.
    pub fn setup(&mut self, pkt: &[u8]) -> bool {
        let Some(req) = UsbSetupPacket::parse(pkt) else {
            return false;
        };
        self.ctrl_data.clear();
        self.ctrl_offset = 0;
        let w_len = req.w_length as usize;

        match req.request_type() {
            0 => match req.b_request {
                0x00 => self.set_ctrl_reply(&[0x00, 0x00], w_len),
                0x01 | 0x03 | 0x0B => true,
                0x05 => {
                    self.pending_address = (req.w_value & 0x7F) as i16;
                    true
                }
                0x06 => {
                    let desc_type = (req.w_value >> 8) as u8;
                    let desc_index = (req.w_value & 0xFF) as u8;
                    match desc_type {
                        0x01 => self.set_ctrl_reply(&USB_TABLET_DEVICE_DESC, w_len),
                        0x02 => self.set_ctrl_reply(&USB_TABLET_CONFIG_DESC, w_len),
                        0x03 => match Self::string_descriptor(desc_index) {
                            Some(s) => self.set_ctrl_reply(&s, w_len),
                            None => false,
                        },
                        0x21 => self.set_ctrl_reply(&USB_TABLET_HID_DESC, w_len),
                        0x22 => self.set_ctrl_reply(&USB_TABLET_HID_REPORT_DESC, w_len),
                        _ => false,
                    }
                }
                0x08 => self.set_ctrl_reply(&[self.configuration], w_len),
                0x09 => {
                    self.configuration = (req.w_value & 0xFF) as u8;
                    if self.configuration != 0 && self.report_queue.is_empty() {
                        let rep = self.current_report();
                        self.report_queue.push_back(rep);
                    }
                    true
                }
                0x0A => self.set_ctrl_reply(&[0x00], w_len),
                _ => false,
            },
            1 => match req.b_request {
                0x01 => {
                    let rep = self.current_report();
                    self.set_ctrl_reply(&rep, w_len)
                }
                0x02 => self.set_ctrl_reply(&[self.idle_rate], w_len),
                0x03 => self.set_ctrl_reply(&[self.protocol], w_len),
                0x09 => true,
                0x0A => {
                    self.idle_rate = (req.w_value >> 8) as u8;
                    true
                }
                0x0B => {
                    self.protocol = (req.w_value & 0xFF) as u8;
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    pub fn control_in(&mut self, max_len: usize) -> Vec<u8> {
        if self.pending_address >= 0 && max_len == 0 {
            self.address = (self.pending_address & 0x7F) as u8;
            self.pending_address = -1;
            return Vec::new();
        }
        let avail = self.ctrl_data.len().saturating_sub(self.ctrl_offset);
        let n = max_len.min(avail);
        let out = self.ctrl_data[self.ctrl_offset..self.ctrl_offset + n].to_vec();
        self.ctrl_offset += n;
        out
    }

    /// Poll interrupt IN endpoint 1 for the next queued 6-byte tablet report.
    pub fn poll_interrupt_in(&mut self, max_len: usize) -> UsbInResult {
        if self.configuration == 0 {
            return UsbInResult::Nak;
        }
        let Some(report) = self.report_queue.pop_front() else {
            return UsbInResult::Nak;
        };
        let n = report.len().min(max_len);
        UsbInResult::Data(report[..n].to_vec())
    }

    pub fn to_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(64 + self.report_queue.len() * 6);
        out.extend_from_slice(&TAB_SNAPSHOT_MAGIC);
        out.extend_from_slice(&SNAPSHOT_VERSION.to_le_bytes());
        out.push(self.address);
        out.extend_from_slice(&self.pending_address.to_le_bytes());
        out.push(self.configuration);
        out.push(self.idle_rate);
        out.push(self.protocol);
        out.extend_from_slice(&self.abs_x.to_le_bytes());
        out.extend_from_slice(&self.abs_y.to_le_bytes());
        out.push(self.buttons & 0x07);
        out.push(self.wheel as u8);
        out.extend_from_slice(&(self.report_queue.len() as u32).to_le_bytes());
        for rep in &self.report_queue {
            out.extend_from_slice(rep);
        }
        out
    }

    pub fn from_snapshot(&mut self, data: &[u8]) -> Result<(), SnapshotError> {
        let mut r = BinReader::new(data);
        if r.read_bytes(4)? != TAB_SNAPSHOT_MAGIC {
            return Err(SnapshotError::InvalidMagic);
        }
        let ver = r.read_u32()?;
        if ver != SNAPSHOT_VERSION {
            return Err(SnapshotError::UnsupportedVersion(ver));
        }
        let address = r.read_u8()? & 0x7F;
        let pending_address = r.read_i16()?;
        let configuration = r.read_u8()?;
        let idle_rate = r.read_u8()?;
        let protocol = r.read_u8()?;
        let abs_x = r.read_u16()? & 0x7FFF;
        let abs_y = r.read_u16()? & 0x7FFF;
        let buttons = r.read_u8()? & 0x07;
        let wheel = r.read_i8()?;
        let qlen = r.read_u32()? as usize;
        if qlen > USB_TABLET_MAX_QUEUE {
            return Err(SnapshotError::InvalidData("tablet report queue too large"));
        }
        let mut report_queue = VecDeque::with_capacity(qlen);
        for _ in 0..qlen {
            let slice = r.read_bytes(6)?;
            let mut rep = [0u8; 6];
            rep.copy_from_slice(slice);
            report_queue.push_back(rep);
        }

        self.address = address;
        self.pending_address = pending_address;
        self.configuration = configuration;
        self.idle_rate = idle_rate;
        self.protocol = protocol;
        self.abs_x = abs_x;
        self.abs_y = abs_y;
        self.buttons = buttons;
        self.wheel = wheel;
        self.resync_pending = true;
        self.report_queue = report_queue;
        self.ctrl_data.clear();
        self.ctrl_offset = 0;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyboard_descriptors_rollover_leds_and_snapshot() {
        let mut kb = UsbHidKeyboard::new();
        assert!(kb.setup(&[0x80, 0x06, 0x00, 0x22, 0, 0, 63, 0]));
        assert_eq!(kb.control_in(64), USB_KEYBOARD_HID_REPORT_DESC);

        // SET_CONFIGURATION 1
        assert!(kb.setup(&[0x00, 0x09, 1, 0, 0, 0, 0, 0]));

        // SET_REPORT for LEDs (NumLock + CapsLock = 0x03)
        assert!(kb.setup(&[0x21, 0x09, 0x00, 0x02, 0, 0, 1, 0]));
        kb.control_out(&[0x03]);
        assert_eq!(kb.leds(), 0x03);

        // SET_IDLE and SET_PROTOCOL
        assert!(kb.setup(&[0x21, 0x0A, 0x00, 0x10, 0, 0, 0, 0]));
        assert_eq!(kb.idle_rate, 0x10);
        assert!(kb.setup(&[0x21, 0x0B, 0x00, 0x00, 0, 0, 0, 0]));
        assert_eq!(kb.protocol, 0);

        // Inject Left Shift + 'A' via PS/2 Set-1 scancodes
        assert!(kb.inject_scancode(0x2A, false)); // LShift
        assert!(kb.inject_scancode(0x1E, false)); // A
        assert_eq!(kb.current_report(), [0x02, 0x00, 0x04, 0, 0, 0, 0, 0]);

        // Press 6 more keys -> 7 total -> ErrorRollOver (0x01 x 6)
        for sc in [0x30u8, 0x2E, 0x20, 0x12, 0x21, 0x22] {
            kb.inject_scancode(sc, false);
        }
        assert_eq!(kb.current_report(), [0x02, 0x00, 1, 1, 1, 1, 1, 1]);

        // Snapshot roundtrip
        let snap = kb.to_snapshot();
        let mut kb2 = UsbHidKeyboard::new();
        kb2.from_snapshot(&snap).unwrap();
        assert_eq!(kb2.leds(), 0x03);
        assert_eq!(kb2.protocol, 0);
        assert_eq!(kb2.current_report(), [0x02, 0x00, 1, 1, 1, 1, 1, 1]);
        assert!(matches!(kb2.poll_interrupt_in(8), UsbInResult::Data(d) if d.len() == 8));
    }

    #[test]
    fn tablet_scaling_reports_and_snapshot() {
        // Pixel-center scaling check on 1024x768
        let y2 = scale_to_usb_tablet_coord(2.0, 768);
        assert_eq!(((y2 as u32 * 2) * 768) / 65536, 2);

        let mut tab = UsbHidTablet::new();
        assert!(tab.setup(&[0x80, 0x06, 0x00, 0x22, 0, 0, 74, 0]));
        assert_eq!(tab.control_in(80), USB_TABLET_HID_REPORT_DESC);

        // Configure
        assert!(tab.setup(&[0x00, 0x09, 1, 0, 0, 0, 0, 0]));
        let _ = tab.poll_interrupt_in(6); // drain initial report

        assert!(tab.set_absolute_position(512.0, 384.0, 1024, 768, 0x01, -3));
        let snap = tab.to_snapshot();
        let mut tab2 = UsbHidTablet::new();
        tab2.from_snapshot(&snap).unwrap();

        match tab2.poll_interrupt_in(6) {
            UsbInResult::Data(rep) => {
                assert_eq!(rep.len(), 6);
                assert_eq!(rep[0], 0x01);
                assert_eq!(rep[5] as i8, -3);
            }
            other => panic!("expected Data report, got {:?}", other),
        }
        assert_eq!(tab2.poll_interrupt_in(6), UsbInResult::Nak);
    }
}
