//! Full Rust implementation of `hidparse.sys`, Win32 Raw Input (`WM_INPUT`),
//! `dinput8.dll`, and `xinput1_4.dll`.
//!
//! Covers:
//! - `HidReportDescriptor` binary parser (Main/Global/Local items: Usage Page, Usage,
//!   Usage Min/Max, Logical Min/Max, Report Size/Count, Report ID, Push/Pop, Input/Output/Feature,
//!   Collection/EndCollection), `hidp_get_caps`, and `hidp_parse_input_report`.
//! - `RawInputManager`: `register_raw_input_devices`, `get_raw_input_device_list`,
//!   `get_raw_input_device_info`, and `get_raw_input_data` (`RIM_TYPEMOUSE`, `RIM_TYPEKEYBOARD`,
//!   `RIM_TYPEHID`).
//! - `DirectInput8`: `create_device` (keyboard/mouse/gamepad), `acquire`/`unacquire`,
//!   `get_device_state`, and `get_device_data` buffered events.
//! - `XInput`: `xinput_get_state`, `xinput_set_state` (rumble motors), deadzone normalization,
//!   and 4 controller slots.

use std::collections::{BTreeMap, VecDeque};

// ===========================================================================
// Part 1: hidparse.sys (USB HID 1.11 Report Descriptor Parser)
// ===========================================================================

pub const HID_USAGE_PAGE_GENERIC: u16 = 0x01;
pub const HID_USAGE_PAGE_KEYBOARD: u16 = 0x07;
pub const HID_USAGE_PAGE_LED: u16 = 0x08;
pub const HID_USAGE_PAGE_BUTTON: u16 = 0x09;

pub const HID_USAGE_GENERIC_POINTER: u16 = 0x01;
pub const HID_USAGE_GENERIC_MOUSE: u16 = 0x02;
pub const HID_USAGE_GENERIC_JOYSTICK: u16 = 0x04;
pub const HID_USAGE_GENERIC_GAMEPAD: u16 = 0x05;
pub const HID_USAGE_GENERIC_KEYBOARD: u16 = 0x06;
pub const HID_USAGE_GENERIC_X: u16 = 0x30;
pub const HID_USAGE_GENERIC_Y: u16 = 0x31;
pub const HID_USAGE_GENERIC_Z: u16 = 0x32;
pub const HID_USAGE_GENERIC_WHEEL: u16 = 0x38;

/// Error returned by HID descriptor/report parsing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HidError {
    TruncatedDescriptor,
    StackUnderflow,
    UnmatchedEndCollection,
    ReportTooShort { expected_bytes: usize, actual_bytes: usize },
    InvalidReportId(u8),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HidReportKind {
    Input,
    Output,
    Feature,
}

/// Collection node inside a parsed HID descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HidCollectionNode {
    pub usage_page: u16,
    pub usage: u16,
    pub collection_type: u8,
    pub parent: Option<usize>,
}

/// Button capability range (`HIDP_BUTTON_CAPS`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HidpButtonCaps {
    pub report_id: u8,
    pub usage_page: u16,
    pub usage_min: u16,
    pub usage_max: u16,
    pub bit_offset: usize,
    pub report_count: u32,
    pub link_collection: u16,
    pub is_constant: bool,
}

/// Value capability (`HIDP_VALUE_CAPS`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HidpValueCaps {
    pub report_id: u8,
    pub usage_page: u16,
    pub usage_min: u16,
    pub usage_max: u16,
    pub bit_offset: usize,
    pub bit_size: u32,
    pub report_count: u32,
    pub logical_min: i32,
    pub logical_max: i32,
    pub physical_min: i32,
    pub physical_max: i32,
    pub link_collection: u16,
    pub is_relative: bool,
    pub is_constant: bool,
}

/// Top-level device capabilities (`HIDP_CAPS`) returned by `hidp_get_caps`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct HidpCaps {
    pub usage: u16,
    pub usage_page: u16,
    pub input_report_byte_length: u16,
    pub output_report_byte_length: u16,
    pub feature_report_byte_length: u16,
    pub number_link_collection_nodes: u16,
    pub number_input_button_caps: u16,
    pub number_input_value_caps: u16,
    pub number_output_button_caps: u16,
    pub number_output_value_caps: u16,
    pub number_feature_button_caps: u16,
    pub number_feature_value_caps: u16,
}

/// Preparsed HID descriptor representation (`PHIDP_PREPARSED_DATA`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HidReportDescriptor {
    pub raw_bytes: Vec<u8>,
    pub uses_report_ids: bool,
    pub collections: Vec<HidCollectionNode>,
    pub input_button_caps: Vec<HidpButtonCaps>,
    pub input_value_caps: Vec<HidpValueCaps>,
    pub output_button_caps: Vec<HidpButtonCaps>,
    pub output_value_caps: Vec<HidpValueCaps>,
    pub feature_button_caps: Vec<HidpButtonCaps>,
    pub feature_value_caps: Vec<HidpValueCaps>,
    input_bits_by_id: BTreeMap<u8, usize>,
    output_bits_by_id: BTreeMap<u8, usize>,
    feature_bits_by_id: BTreeMap<u8, usize>,
}

/// Parsed values and pressed buttons from a single HID input report.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ParsedHidReport {
    pub report_id: u8,
    /// `(usage_page, usage)` pairs for every active button bit.
    pub pressed_buttons: Vec<(u16, u16)>,
    /// `(usage_page, usage, signed_value)` tuples for every non-constant value field.
    pub values: Vec<(u16, u16, i32)>,
}

#[derive(Debug, Clone, Copy, Default)]
struct GlobalState {
    usage_page: u16,
    logical_min: i32,
    logical_max: i32,
    physical_min: i32,
    physical_max: i32,
    report_size: u32,
    report_count: u32,
    report_id: u8,
}

#[derive(Debug, Clone, Default)]
struct LocalState {
    usages: Vec<u32>,
    usage_min: Option<u32>,
    usage_max: Option<u32>,
}

impl LocalState {
    fn clear(&mut self) {
        self.usages.clear();
        self.usage_min = None;
        self.usage_max = None;
    }

    fn resolve_range(&self, count: u32) -> (u16, u16) {
        if let (Some(umin), Some(umax)) = (self.usage_min, self.usage_max) {
            return ((umin & 0xFFFF) as u16, (umax & 0xFFFF) as u16);
        }
        if let Some(&first) = self.usages.first() {
            let last = *self.usages.last().unwrap_or(&first);
            return ((first & 0xFFFF) as u16, (last & 0xFFFF) as u16);
        }
        let _ = count;
        (0, 0)
    }
}

fn read_unsigned(data: &[u8]) -> u32 {
    match data.len() {
        0 => 0,
        1 => data[0] as u32,
        2 => u16::from_le_bytes([data[0], data[1]]) as u32,
        4 => u32::from_le_bytes([data[0], data[1], data[2], data[3]]),
        _ => 0,
    }
}

fn read_signed(data: &[u8]) -> i32 {
    match data.len() {
        0 => 0,
        1 => (data[0] as i8) as i32,
        2 => i16::from_le_bytes([data[0], data[1]]) as i32,
        4 => i32::from_le_bytes([data[0], data[1], data[2], data[3]]),
        _ => 0,
    }
}

impl HidReportDescriptor {
    /// Parses a binary USB HID 1.11 Report Descriptor into preparsed capabilities.
    pub fn parse(bytes: &[u8]) -> Result<Self, HidError> {
        let mut global = GlobalState::default();
        let mut global_stack: Vec<GlobalState> = Vec::new();
        let mut local = LocalState::default();
        let mut collections: Vec<HidCollectionNode> = Vec::new();
        let mut collection_stack: Vec<usize> = Vec::new();

        let mut input_button_caps = Vec::new();
        let mut input_value_caps = Vec::new();
        let mut output_button_caps = Vec::new();
        let mut output_value_caps = Vec::new();
        let mut feature_button_caps = Vec::new();
        let mut feature_value_caps = Vec::new();

        let mut input_bits_by_id: BTreeMap<u8, usize> = BTreeMap::new();
        let mut output_bits_by_id: BTreeMap<u8, usize> = BTreeMap::new();
        let mut feature_bits_by_id: BTreeMap<u8, usize> = BTreeMap::new();
        let mut uses_report_ids = false;

        let mut i = 0usize;
        while i < bytes.len() {
            let prefix = bytes[i];
            i += 1;

            // Long item (0xFE)
            if prefix == 0xFE {
                if i + 2 > bytes.len() {
                    return Err(HidError::TruncatedDescriptor);
                }
                let data_len = bytes[i] as usize;
                i += 2;
                if i + data_len > bytes.len() {
                    return Err(HidError::TruncatedDescriptor);
                }
                i += data_len;
                continue;
            }

            let size_code = prefix & 0x03;
            let data_len = if size_code == 3 { 4 } else { size_code as usize };
            let item_type = (prefix >> 2) & 0x03;
            let tag = (prefix >> 4) & 0x0F;

            if i + data_len > bytes.len() {
                return Err(HidError::TruncatedDescriptor);
            }
            let payload = &bytes[i..i + data_len];
            i += data_len;

            match item_type {
                // Main item
                0 => {
                    match tag {
                        // Input (0x8), Output (0x9), Feature (0xB)
                        0x8 | 0x9 | 0xB => {
                            let flags = read_unsigned(payload);
                            let is_constant = (flags & 0x01) != 0;
                            let is_variable = (flags & 0x02) != 0;
                            let is_relative = (flags & 0x04) != 0;
                            let report_id = global.report_id;
                            let bits_map = match tag {
                                0x8 => &mut input_bits_by_id,
                                0x9 => &mut output_bits_by_id,
                                _ => &mut feature_bits_by_id,
                            };
                            let bit_offset = *bits_map.entry(report_id).or_insert(0);
                            let total_bits = (global.report_size as usize)
                                .saturating_mul(global.report_count as usize);
                            *bits_map.get_mut(&report_id).unwrap() = bit_offset + total_bits;

                            let link_collection =
                                collection_stack.last().copied().unwrap_or(0) as u16;
                            let (umin, umax) = local.resolve_range(global.report_count);

                            let is_button = !is_constant
                                && global.report_size == 1
                                && is_variable
                                && (global.usage_page == HID_USAGE_PAGE_BUTTON
                                    || (global.logical_min == 0 && global.logical_max == 1));

                            if is_button {
                                let cap = HidpButtonCaps {
                                    report_id,
                                    usage_page: global.usage_page,
                                    usage_min: umin,
                                    usage_max: umax,
                                    bit_offset,
                                    report_count: global.report_count,
                                    link_collection,
                                    is_constant,
                                };
                                match tag {
                                    0x8 => input_button_caps.push(cap),
                                    0x9 => output_button_caps.push(cap),
                                    _ => feature_button_caps.push(cap),
                                }
                            } else if !is_constant {
                                // If multiple explicit usages were listed for a variable item
                                // (e.g. Usage X, Usage Y, Report Count 2), emit one value cap per usage.
                                if is_variable
                                    && local.usages.len() > 1
                                    && local.usages.len() == global.report_count as usize
                                {
                                    for (idx, &u) in local.usages.iter().enumerate() {
                                        let u16_val = (u & 0xFFFF) as u16;
                                        let cap = HidpValueCaps {
                                            report_id,
                                            usage_page: global.usage_page,
                                            usage_min: u16_val,
                                            usage_max: u16_val,
                                            bit_offset: bit_offset
                                                + idx * (global.report_size as usize),
                                            bit_size: global.report_size,
                                            report_count: 1,
                                            logical_min: global.logical_min,
                                            logical_max: global.logical_max,
                                            physical_min: global.physical_min,
                                            physical_max: global.physical_max,
                                            link_collection,
                                            is_relative,
                                            is_constant,
                                        };
                                        match tag {
                                            0x8 => input_value_caps.push(cap),
                                            0x9 => output_value_caps.push(cap),
                                            _ => feature_value_caps.push(cap),
                                        }
                                    }
                                } else {
                                    let cap = HidpValueCaps {
                                        report_id,
                                        usage_page: global.usage_page,
                                        usage_min: umin,
                                        usage_max: umax,
                                        bit_offset,
                                        bit_size: global.report_size,
                                        report_count: global.report_count,
                                        logical_min: global.logical_min,
                                        logical_max: global.logical_max,
                                        physical_min: global.physical_min,
                                        physical_max: global.physical_max,
                                        link_collection,
                                        is_relative,
                                        is_constant,
                                    };
                                    match tag {
                                        0x8 => input_value_caps.push(cap),
                                        0x9 => output_value_caps.push(cap),
                                        _ => feature_value_caps.push(cap),
                                    }
                                }
                            }
                            local.clear();
                        }
                        // Collection (0xA)
                        0xA => {
                            let ctype = read_unsigned(payload) as u8;
                            let usage = local
                                .usages
                                .first()
                                .copied()
                                .map(|u| (u & 0xFFFF) as u16)
                                .unwrap_or(0);
                            let idx = collections.len();
                            collections.push(HidCollectionNode {
                                usage_page: global.usage_page,
                                usage,
                                collection_type: ctype,
                                parent: collection_stack.last().copied(),
                            });
                            collection_stack.push(idx);
                            local.clear();
                        }
                        // End Collection (0xC)
                        0xC => {
                            if collection_stack.pop().is_none() {
                                return Err(HidError::UnmatchedEndCollection);
                            }
                            local.clear();
                        }
                        _ => local.clear(),
                    }
                }
                // Global item
                1 => match tag {
                    0x0 => global.usage_page = read_unsigned(payload) as u16,
                    0x1 => global.logical_min = read_signed(payload),
                    0x2 => global.logical_max = read_signed(payload),
                    0x3 => global.physical_min = read_signed(payload),
                    0x4 => global.physical_max = read_signed(payload),
                    0x7 => global.report_size = read_unsigned(payload),
                    0x8 => {
                        global.report_id = read_unsigned(payload) as u8;
                        uses_report_ids = true;
                    }
                    0x9 => global.report_count = read_unsigned(payload),
                    0xA => global_stack.push(global),
                    0xB => {
                        global = global_stack.pop().ok_or(HidError::StackUnderflow)?;
                    }
                    _ => {}
                },
                // Local item
                2 => match tag {
                    0x0 => local.usages.push(read_unsigned(payload)),
                    0x1 => local.usage_min = Some(read_unsigned(payload)),
                    0x2 => local.usage_max = Some(read_unsigned(payload)),
                    _ => {}
                },
                _ => {}
            }
        }

        Ok(Self {
            raw_bytes: bytes.to_vec(),
            uses_report_ids,
            collections,
            input_button_caps,
            input_value_caps,
            output_button_caps,
            output_value_caps,
            feature_button_caps,
            feature_value_caps,
            input_bits_by_id,
            output_bits_by_id,
            feature_bits_by_id,
        })
    }

    fn max_report_bytes(bits_map: &BTreeMap<u8, usize>, uses_report_ids: bool) -> u16 {
        let max_bits = bits_map.values().copied().max().unwrap_or(0);
        if max_bits == 0 {
            return 0;
        }
        let payload_bytes = max_bits.div_ceil(8);
        let id_bytes = usize::from(uses_report_ids);
        (payload_bytes + id_bytes) as u16
    }

    /// Standard USB HID Boot Mouse report descriptor (3 buttons + X, Y, Wheel).
    pub fn standard_mouse_descriptor() -> Vec<u8> {
        vec![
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
            0x81, 0x03, //     Input (Const, Var, Abs) - padding
            0x05, 0x01, //     Usage Page (Generic Desktop)
            0x09, 0x30, //     Usage (X)
            0x09, 0x31, //     Usage (Y)
            0x09, 0x38, //     Usage (Wheel)
            0x15, 0x81, //     Logical Minimum (-127)
            0x25, 0x7F, //     Logical Maximum (127)
            0x75, 0x08, //     Report Size (8)
            0x95, 0x03, //     Report Count (3)
            0x81, 0x06, //     Input (Data, Var, Rel)
            0xC0, //   End Collection
            0xC0, // End Collection
        ]
    }
}

/// `HidP_GetCaps` equivalent.
pub fn hidp_get_caps(desc: &HidReportDescriptor) -> HidpCaps {
    let top = desc.collections.first();
    HidpCaps {
        usage: top.map(|c| c.usage).unwrap_or(0),
        usage_page: top.map(|c| c.usage_page).unwrap_or(0),
        input_report_byte_length: HidReportDescriptor::max_report_bytes(
            &desc.input_bits_by_id,
            desc.uses_report_ids,
        ),
        output_report_byte_length: HidReportDescriptor::max_report_bytes(
            &desc.output_bits_by_id,
            desc.uses_report_ids,
        ),
        feature_report_byte_length: HidReportDescriptor::max_report_bytes(
            &desc.feature_bits_by_id,
            desc.uses_report_ids,
        ),
        number_link_collection_nodes: desc.collections.len() as u16,
        number_input_button_caps: desc.input_button_caps.len() as u16,
        number_input_value_caps: desc.input_value_caps.len() as u16,
        number_output_button_caps: desc.output_button_caps.len() as u16,
        number_output_value_caps: desc.output_value_caps.len() as u16,
        number_feature_button_caps: desc.feature_button_caps.len() as u16,
        number_feature_value_caps: desc.feature_value_caps.len() as u16,
    }
}

/// Extracts `bit_size` bits starting at `bit_offset` (LSB-first, USB HID bit order).
fn extract_bits(data: &[u8], bit_offset: usize, bit_size: u32, signed: bool) -> i32 {
    if bit_size == 0 || bit_size > 32 {
        return 0;
    }
    let mut raw: u32 = 0;
    for b in 0..bit_size as usize {
        let abs_bit = bit_offset + b;
        let byte_idx = abs_bit / 8;
        let bit_in_byte = abs_bit % 8;
        if byte_idx < data.len() && ((data[byte_idx] >> bit_in_byte) & 1) != 0 {
            raw |= 1u32 << b;
        }
    }
    if signed && bit_size < 32 {
        let sign_bit = 1u32 << (bit_size - 1);
        if (raw & sign_bit) != 0 {
            let mask = !((1u32 << bit_size) - 1);
            return (raw | mask) as i32;
        }
    }
    raw as i32
}

/// Parses an input report byte slice according to `desc`, returning active button usages
/// and decoded signed/unsigned field values.
pub fn hidp_parse_input_report(
    desc: &HidReportDescriptor,
    report: &[u8],
) -> Result<ParsedHidReport, HidError> {
    let (report_id, payload) = if desc.uses_report_ids {
        if report.is_empty() {
            return Err(HidError::ReportTooShort {
                expected_bytes: 1,
                actual_bytes: 0,
            });
        }
        (report[0], &report[1..])
    } else {
        (0u8, report)
    };

    let expected_bits = desc
        .input_bits_by_id
        .get(&report_id)
        .copied()
        .ok_or(HidError::InvalidReportId(report_id))?;
    let expected_bytes = expected_bits.div_ceil(8);
    if payload.len() < expected_bytes {
        return Err(HidError::ReportTooShort {
            expected_bytes: expected_bytes + usize::from(desc.uses_report_ids),
            actual_bytes: report.len(),
        });
    }

    let mut out = ParsedHidReport {
        report_id,
        pressed_buttons: Vec::new(),
        values: Vec::new(),
    };

    for cap in &desc.input_button_caps {
        if cap.report_id != report_id || cap.is_constant {
            continue;
        }
        for idx in 0..cap.report_count as usize {
            let bit = extract_bits(payload, cap.bit_offset + idx, 1, false);
            if bit != 0 {
                let usage = cap.usage_min.saturating_add(idx as u16).min(cap.usage_max);
                out.pressed_buttons.push((cap.usage_page, usage));
            }
        }
    }

    for cap in &desc.input_value_caps {
        if cap.report_id != report_id || cap.is_constant {
            continue;
        }
        let signed = cap.logical_min < 0;
        for idx in 0..cap.report_count as usize {
            let bit_off = cap.bit_offset + idx * (cap.bit_size as usize);
            let val = extract_bits(payload, bit_off, cap.bit_size, signed);
            let usage = if cap.usage_min == cap.usage_max {
                cap.usage_min
            } else {
                cap.usage_min.saturating_add(idx as u16).min(cap.usage_max)
            };
            out.values.push((cap.usage_page, usage, val));
        }
    }

    Ok(out)
}

// ===========================================================================
// Part 2: Win32 Raw Input (WM_INPUT)
// ===========================================================================

pub const WM_INPUT: u32 = 0x00FF;

pub const RIM_TYPEMOUSE: u32 = 0;
pub const RIM_TYPEKEYBOARD: u32 = 1;
pub const RIM_TYPEHID: u32 = 2;

pub const RIDEV_REMOVE: u32 = 0x0000_0001;
pub const RIDEV_NOLEGACY: u32 = 0x0000_0030;
pub const RIDEV_INPUTSINK: u32 = 0x0000_0100;
pub const RIDEV_CAPTUREMOUSE: u32 = 0x0000_0200;
pub const RIDEV_NOHOTKEYS: u32 = 0x0000_0200;
pub const RIDEV_PAGEONLY: u32 = 0x0000_0020;

pub const RI_MOUSE_LEFT_BUTTON_DOWN: u16 = 0x0001;
pub const RI_MOUSE_LEFT_BUTTON_UP: u16 = 0x0002;
pub const RI_MOUSE_RIGHT_BUTTON_DOWN: u16 = 0x0004;
pub const RI_MOUSE_RIGHT_BUTTON_UP: u16 = 0x0008;
pub const RI_MOUSE_MIDDLE_BUTTON_DOWN: u16 = 0x0010;
pub const RI_MOUSE_MIDDLE_BUTTON_UP: u16 = 0x0020;
pub const RI_MOUSE_WHEEL: u16 = 0x0400;

pub const RI_KEY_MAKE: u16 = 0x0000;
pub const RI_KEY_BREAK: u16 = 0x0001;
pub const RI_KEY_E0: u16 = 0x0002;
pub const RI_KEY_E1: u16 = 0x0004;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawInputError {
    InvalidParameter,
    TargetWindowRequired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawInputDevice {
    pub usage_page: u16,
    pub usage: u16,
    pub flags: u32,
    pub hwnd_target: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawInputDeviceListEntry {
    pub device_handle: u64,
    pub device_type: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawInputHeader {
    pub device_type: u32,
    pub size: u32,
    pub device_handle: u64,
    pub wparam: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RawMouse {
    pub flags: u16,
    pub button_flags: u16,
    pub button_data: i16,
    pub raw_buttons: u32,
    pub last_x: i32,
    pub last_y: i32,
    pub extra_information: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RawKeyboard {
    pub make_code: u16,
    pub flags: u16,
    pub reserved: u16,
    pub vkey: u16,
    pub message: u32,
    pub extra_information: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RawHid {
    pub size_hid: u32,
    pub count: u32,
    pub raw_data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawInputPayload {
    Mouse(RawMouse),
    Keyboard(RawKeyboard),
    Hid(RawHid),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawInputPacket {
    pub header: RawInputHeader,
    pub payload: RawInputPayload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawInputDataCmd {
    Header,
    Input,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawInputData {
    Header(RawInputHeader),
    Input(RawInputPacket),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawInputDeviceInfoCmd {
    DeviceName,
    DeviceInfo,
    PreparsedData,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegisteredPhysicalDevice {
    pub handle: u64,
    pub device_type: u32,
    pub name: String,
    pub usage_page: u16,
    pub usage: u16,
    pub vendor_id: u16,
    pub product_id: u16,
    pub preparsed: Option<HidReportDescriptor>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawInputDeviceInfo {
    DeviceName(String),
    DeviceInfo {
        device_type: u32,
        usage_page: u16,
        usage: u16,
        vendor_id: u16,
        product_id: u16,
    },
    PreparsedData(Vec<u8>),
}

/// Win32 Raw Input manager (`user32.dll` + `win32k.sys`).
#[derive(Debug, Clone, Default)]
pub struct RawInputManager {
    devices: Vec<RegisteredPhysicalDevice>,
    registrations: Vec<RawInputDevice>,
    next_device_handle: u64,
    next_packet_handle: u64,
    packets: BTreeMap<u64, RawInputPacket>,
    packet_order: VecDeque<u64>,
}

impl RawInputManager {
    pub fn new() -> Self {
        let mut mgr = Self {
            devices: Vec::new(),
            registrations: Vec::new(),
            next_device_handle: 0x1000,
            next_packet_handle: 1,
            packets: BTreeMap::new(),
            packet_order: VecDeque::new(),
        };
        // Pre-populate default virtual mouse and keyboard devices.
        let mouse_desc = HidReportDescriptor::parse(&HidReportDescriptor::standard_mouse_descriptor()).ok();
        mgr.add_device(
            RIM_TYPEMOUSE,
            "\\\\?\\HID#VID_045E&PID_0040#vibeos_mouse",
            HID_USAGE_PAGE_GENERIC,
            HID_USAGE_GENERIC_MOUSE,
            0x045E,
            0x0040,
            mouse_desc,
        );
        mgr.add_device(
            RIM_TYPEKEYBOARD,
            "\\\\?\\HID#VID_045E&PID_000B#vibeos_kbd",
            HID_USAGE_PAGE_GENERIC,
            HID_USAGE_GENERIC_KEYBOARD,
            0x045E,
            0x000B,
            None,
        );
        mgr
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_device(
        &mut self,
        device_type: u32,
        name: &str,
        usage_page: u16,
        usage: u16,
        vendor_id: u16,
        product_id: u16,
        preparsed: Option<HidReportDescriptor>,
    ) -> u64 {
        let handle = self.next_device_handle;
        self.next_device_handle += 1;
        self.devices.push(RegisteredPhysicalDevice {
            handle,
            device_type,
            name: name.to_string(),
            usage_page,
            usage,
            vendor_id,
            product_id,
            preparsed,
        });
        handle
    }

    /// `RegisterRawInputDevices`.
    pub fn register_raw_input_devices(
        &mut self,
        devices: &[RawInputDevice],
    ) -> Result<(), RawInputError> {
        for dev in devices {
            if dev.usage_page == 0 {
                return Err(RawInputError::InvalidParameter);
            }
            if (dev.flags & RIDEV_INPUTSINK) != 0 && dev.hwnd_target == 0 {
                return Err(RawInputError::TargetWindowRequired);
            }
            if (dev.flags & RIDEV_REMOVE) != 0 {
                self.registrations.retain(|r| {
                    !(r.usage_page == dev.usage_page
                        && (r.usage == dev.usage || (dev.flags & RIDEV_PAGEONLY) != 0))
                });
            } else {
                self.registrations
                    .retain(|r| !(r.usage_page == dev.usage_page && r.usage == dev.usage));
                self.registrations.push(*dev);
            }
        }
        Ok(())
    }

    /// `GetRawInputDeviceList`.
    pub fn get_raw_input_device_list(&self) -> Vec<RawInputDeviceListEntry> {
        self.devices
            .iter()
            .map(|d| RawInputDeviceListEntry {
                device_handle: d.handle,
                device_type: d.device_type,
            })
            .collect()
    }

    /// `GetRawInputDeviceInfo`.
    pub fn get_raw_input_device_info(
        &self,
        handle: u64,
        cmd: RawInputDeviceInfoCmd,
    ) -> Option<RawInputDeviceInfo> {
        let dev = self.devices.iter().find(|d| d.handle == handle)?;
        match cmd {
            RawInputDeviceInfoCmd::DeviceName => {
                Some(RawInputDeviceInfo::DeviceName(dev.name.clone()))
            }
            RawInputDeviceInfoCmd::DeviceInfo => Some(RawInputDeviceInfo::DeviceInfo {
                device_type: dev.device_type,
                usage_page: dev.usage_page,
                usage: dev.usage,
                vendor_id: dev.vendor_id,
                product_id: dev.product_id,
            }),
            RawInputDeviceInfoCmd::PreparsedData => dev
                .preparsed
                .as_ref()
                .map(|p| RawInputDeviceInfo::PreparsedData(p.raw_bytes.clone())),
        }
    }

    /// Checks whether a registration matches `(usage_page, usage)`.
    pub fn is_registered(&self, usage_page: u16, usage: u16) -> Option<&RawInputDevice> {
        self.registrations.iter().find(|r| {
            r.usage_page == usage_page && (r.usage == usage || (r.flags & RIDEV_PAGEONLY) != 0)
        })
    }

    /// Posts a raw input event and returns its `HRAWINPUT` handle (passed as `lParam` of `WM_INPUT`).
    pub fn post_raw_input(&mut self, device_handle: u64, payload: RawInputPayload) -> u64 {
        let (device_type, size) = match &payload {
            RawInputPayload::Mouse(_) => (RIM_TYPEMOUSE, 40u32),
            RawInputPayload::Keyboard(_) => (RIM_TYPEKEYBOARD, 32u32),
            RawInputPayload::Hid(h) => (RIM_TYPEHID, 24u32 + h.raw_data.len() as u32),
        };
        let handle = self.next_packet_handle;
        self.next_packet_handle += 1;
        let pkt = RawInputPacket {
            header: RawInputHeader {
                device_type,
                size,
                device_handle,
                wparam: 0, // RIM_INPUT (foreground)
            },
            payload,
        };
        self.packets.insert(handle, pkt);
        self.packet_order.push_back(handle);
        while self.packet_order.len() > 256 {
            if let Some(old) = self.packet_order.pop_front() {
                self.packets.remove(&old);
            }
        }
        handle
    }

    /// `GetRawInputData`.
    pub fn get_raw_input_data(
        &self,
        hrawinput: u64,
        cmd: RawInputDataCmd,
    ) -> Option<RawInputData> {
        let pkt = self.packets.get(&hrawinput)?;
        match cmd {
            RawInputDataCmd::Header => Some(RawInputData::Header(pkt.header)),
            RawInputDataCmd::Input => Some(RawInputData::Input(pkt.clone())),
        }
    }
}

// ===========================================================================
// Part 3: dinput8.dll (DirectInput 8)
// ===========================================================================

pub const DI_OK: u32 = 0x0000_0000;
pub const DIERR_NOTACQUIRED: u32 = 0x8007_001E;
pub const DIERR_INVALIDPARAM: u32 = 0x8007_0057;
pub const DIERR_OBJECTNOTFOUND: u32 = 0x8007_0002;

pub const DISCL_EXCLUSIVE: u32 = 0x0000_0001;
pub const DISCL_NONEXCLUSIVE: u32 = 0x0000_0002;
pub const DISCL_FOREGROUND: u32 = 0x0000_0004;
pub const DISCL_BACKGROUND: u32 = 0x0000_0008;

pub const DIGDD_PEEK: u32 = 0x0000_0001;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DiDeviceGuid {
    SysMouse,
    SysKeyboard,
    SysGamepad(u8),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DiMouseState2 {
    pub lx: i32,
    pub ly: i32,
    pub lz: i32,
    pub rgb_buttons: [u8; 8],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiJoyState2 {
    pub lx: i32,
    pub ly: i32,
    pub lz: i32,
    pub lrx: i32,
    pub lry: i32,
    pub lrz: i32,
    pub rgl_slider: [i32; 2],
    pub rgdw_pov: [u32; 4],
    pub rgb_buttons: [u8; 32],
}

impl Default for DiJoyState2 {
    fn default() -> Self {
        Self {
            lx: 0,
            ly: 0,
            lz: 0,
            lrx: 0,
            lry: 0,
            lrz: 0,
            rgl_slider: [0; 2],
            rgdw_pov: [0xFFFF_FFFF; 4],
            rgb_buttons: [0; 32],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiDeviceState {
    Keyboard([u8; 256]),
    Mouse(DiMouseState2),
    Gamepad(DiJoyState2),
}

/// Buffered DirectInput event (`DIDEVICEOBJECTDATA`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiDeviceObjectData {
    pub dw_ofs: u32,
    pub dw_data: u32,
    pub dw_time_stamp: u32,
    pub dw_sequence: u32,
}

#[derive(Debug, Clone)]
struct DiDeviceInstance {
    guid: DiDeviceGuid,
    acquired: bool,
    cooperative_level: u32,
    buffer_capacity: usize,
    state: DiDeviceState,
    buffer: VecDeque<DiDeviceObjectData>,
}

/// DirectInput 8 (`dinput8.dll`) device manager.
#[derive(Debug, Clone, Default)]
pub struct DirectInput8 {
    next_handle: u32,
    next_seq: u32,
    devices: BTreeMap<u32, DiDeviceInstance>,
}

impl DirectInput8 {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            next_seq: 1,
            devices: BTreeMap::new(),
        }
    }

    pub fn create_device(&mut self, guid: DiDeviceGuid) -> u32 {
        let handle = self.next_handle;
        self.next_handle += 1;
        let state = match guid {
            DiDeviceGuid::SysKeyboard => DiDeviceState::Keyboard([0u8; 256]),
            DiDeviceGuid::SysMouse => DiDeviceState::Mouse(DiMouseState2::default()),
            DiDeviceGuid::SysGamepad(_) => DiDeviceState::Gamepad(DiJoyState2::default()),
        };
        self.devices.insert(
            handle,
            DiDeviceInstance {
                guid,
                acquired: false,
                cooperative_level: DISCL_NONEXCLUSIVE | DISCL_BACKGROUND,
                buffer_capacity: 64,
                state,
                buffer: VecDeque::new(),
            },
        );
        handle
    }

    pub fn set_cooperative_level(&mut self, handle: u32, flags: u32) -> u32 {
        let Some(dev) = self.devices.get_mut(&handle) else {
            return DIERR_OBJECTNOTFOUND;
        };
        dev.cooperative_level = flags;
        DI_OK
    }

    pub fn set_buffer_size(&mut self, handle: u32, capacity: usize) -> u32 {
        let Some(dev) = self.devices.get_mut(&handle) else {
            return DIERR_OBJECTNOTFOUND;
        };
        dev.buffer_capacity = capacity;
        DI_OK
    }

    pub fn acquire(&mut self, handle: u32) -> u32 {
        let Some(dev) = self.devices.get_mut(&handle) else {
            return DIERR_OBJECTNOTFOUND;
        };
        dev.acquired = true;
        DI_OK
    }

    pub fn unacquire(&mut self, handle: u32) -> u32 {
        let Some(dev) = self.devices.get_mut(&handle) else {
            return DIERR_OBJECTNOTFOUND;
        };
        dev.acquired = false;
        DI_OK
    }

    pub fn push_keyboard_event(&mut self, dik_code: u8, down: bool, timestamp_ms: u32) {
        let val = if down { 0x80u8 } else { 0x00u8 };
        for dev in self.devices.values_mut() {
            if dev.guid != DiDeviceGuid::SysKeyboard {
                continue;
            }
            if let DiDeviceState::Keyboard(ref mut keys) = dev.state {
                keys[dik_code as usize] = val;
            }
            if dev.acquired && dev.buffer_capacity > 0 {
                let seq = self.next_seq;
                self.next_seq += 1;
                if dev.buffer.len() >= dev.buffer_capacity {
                    dev.buffer.pop_front();
                }
                dev.buffer.push_back(DiDeviceObjectData {
                    dw_ofs: dik_code as u32,
                    dw_data: val as u32,
                    dw_time_stamp: timestamp_ms,
                    dw_sequence: seq,
                });
            }
        }
    }

    pub fn push_mouse_event(
        &mut self,
        dx: i32,
        dy: i32,
        dz: i32,
        buttons: [u8; 8],
        timestamp_ms: u32,
    ) {
        for dev in self.devices.values_mut() {
            if dev.guid != DiDeviceGuid::SysMouse {
                continue;
            }
            if let DiDeviceState::Mouse(ref mut ms) = dev.state {
                ms.lx += dx;
                ms.ly += dy;
                ms.lz += dz;
                ms.rgb_buttons = buttons;
            }
            if dev.acquired && dev.buffer_capacity > 0 {
                if dx != 0 {
                    let seq = self.next_seq;
                    self.next_seq += 1;
                    if dev.buffer.len() >= dev.buffer_capacity {
                        dev.buffer.pop_front();
                    }
                    dev.buffer.push_back(DiDeviceObjectData {
                        dw_ofs: 0, // DIMOFS_X
                        dw_data: dx as u32,
                        dw_time_stamp: timestamp_ms,
                        dw_sequence: seq,
                    });
                }
                if dy != 0 {
                    let seq = self.next_seq;
                    self.next_seq += 1;
                    if dev.buffer.len() >= dev.buffer_capacity {
                        dev.buffer.pop_front();
                    }
                    dev.buffer.push_back(DiDeviceObjectData {
                        dw_ofs: 4, // DIMOFS_Y
                        dw_data: dy as u32,
                        dw_time_stamp: timestamp_ms,
                        dw_sequence: seq,
                    });
                }
            }
        }
    }

    pub fn set_gamepad_state(&mut self, index: u8, state: DiJoyState2) {
        for dev in self.devices.values_mut() {
            if dev.guid == DiDeviceGuid::SysGamepad(index) {
                dev.state = DiDeviceState::Gamepad(state);
            }
        }
    }

    /// `IDirectInputDevice8::GetDeviceState`.
    pub fn get_device_state(&self, handle: u32) -> Result<DiDeviceState, u32> {
        let dev = self.devices.get(&handle).ok_or(DIERR_OBJECTNOTFOUND)?;
        if !dev.acquired {
            return Err(DIERR_NOTACQUIRED);
        }
        Ok(dev.state.clone())
    }

    /// `IDirectInputDevice8::GetDeviceData`.
    pub fn get_device_data(
        &mut self,
        handle: u32,
        max_items: usize,
        flags: u32,
    ) -> Result<Vec<DiDeviceObjectData>, u32> {
        let dev = self.devices.get_mut(&handle).ok_or(DIERR_OBJECTNOTFOUND)?;
        if !dev.acquired {
            return Err(DIERR_NOTACQUIRED);
        }
        let peek = (flags & DIGDD_PEEK) != 0;
        let count = max_items.min(dev.buffer.len());
        let mut out = Vec::with_capacity(count);
        if peek {
            for item in dev.buffer.iter().take(count) {
                out.push(*item);
            }
        } else {
            for _ in 0..count {
                if let Some(item) = dev.buffer.pop_front() {
                    out.push(item);
                }
            }
        }
        Ok(out)
    }
}

// ===========================================================================
// Part 4: xinput1_4.dll (XInput 1.4, 4 controllers + rumble + deadzones)
// ===========================================================================

pub const XUSER_MAX_COUNT: usize = 4;
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_DEVICE_NOT_CONNECTED: u32 = 1167;

pub const XINPUT_GAMEPAD_DPAD_UP: u16 = 0x0001;
pub const XINPUT_GAMEPAD_DPAD_DOWN: u16 = 0x0002;
pub const XINPUT_GAMEPAD_DPAD_LEFT: u16 = 0x0004;
pub const XINPUT_GAMEPAD_DPAD_RIGHT: u16 = 0x0008;
pub const XINPUT_GAMEPAD_START: u16 = 0x0010;
pub const XINPUT_GAMEPAD_BACK: u16 = 0x0020;
pub const XINPUT_GAMEPAD_LEFT_THUMB: u16 = 0x0040;
pub const XINPUT_GAMEPAD_RIGHT_THUMB: u16 = 0x0080;
pub const XINPUT_GAMEPAD_LEFT_SHOULDER: u16 = 0x0100;
pub const XINPUT_GAMEPAD_RIGHT_SHOULDER: u16 = 0x0200;
pub const XINPUT_GAMEPAD_A: u16 = 0x1000;
pub const XINPUT_GAMEPAD_B: u16 = 0x2000;
pub const XINPUT_GAMEPAD_X: u16 = 0x4000;
pub const XINPUT_GAMEPAD_Y: u16 = 0x8000;

pub const XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE: i16 = 7849;
pub const XINPUT_GAMEPAD_RIGHT_THUMB_DEADZONE: i16 = 8689;
pub const XINPUT_GAMEPAD_TRIGGER_THRESHOLD: u8 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct XInputGamepad {
    pub buttons: u16,
    pub left_trigger: u8,
    pub right_trigger: u8,
    pub thumb_lx: i16,
    pub thumb_ly: i16,
    pub thumb_rx: i16,
    pub thumb_ry: i16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct XInputState {
    pub packet_number: u32,
    pub gamepad: XInputGamepad,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct XInputVibration {
    pub left_motor_speed: u16,
    pub right_motor_speed: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct XInputCapabilities {
    pub dev_type: u8,
    pub sub_type: u8,
    pub flags: u16,
    pub gamepad: XInputGamepad,
    pub vibration: XInputVibration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct XInputBatteryInfo {
    pub battery_type: u8,
    pub battery_level: u8,
}

#[derive(Debug, Clone, Copy, Default)]
struct XInputSlot {
    connected: bool,
    state: XInputState,
    vibration: XInputVibration,
}

/// XInput 1.4 (`xinput1_4.dll`) 4-slot controller manager.
#[derive(Debug, Clone, Default)]
pub struct XInputManager {
    slots: [XInputSlot; XUSER_MAX_COUNT],
}

impl XInputManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_connected(&mut self, user_index: u32, connected: bool) {
        if let Some(slot) = self.slots.get_mut(user_index as usize) {
            slot.connected = connected;
            if !connected {
                slot.vibration = XInputVibration::default();
            }
        }
    }

    pub fn update_gamepad(&mut self, user_index: u32, gamepad: XInputGamepad) {
        if let Some(slot) = self.slots.get_mut(user_index as usize) {
            slot.connected = true;
            if slot.state.gamepad != gamepad {
                slot.state.packet_number = slot.state.packet_number.wrapping_add(1);
                slot.state.gamepad = gamepad;
            }
        }
    }

    /// `XInputGetState`.
    pub fn xinput_get_state(&self, user_index: u32) -> Result<XInputState, u32> {
        let Some(slot) = self.slots.get(user_index as usize) else {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        };
        if !slot.connected {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        }
        Ok(slot.state)
    }

    /// `XInputSetState` (rumble motor speeds `0..=65535`).
    pub fn xinput_set_state(
        &mut self,
        user_index: u32,
        vibration: XInputVibration,
    ) -> Result<(), u32> {
        let Some(slot) = self.slots.get_mut(user_index as usize) else {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        };
        if !slot.connected {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        }
        slot.vibration = vibration;
        Ok(())
    }

    /// Returns the last rumble motor command sent to `user_index`.
    pub fn get_vibration(&self, user_index: u32) -> Option<XInputVibration> {
        self.slots
            .get(user_index as usize)
            .filter(|s| s.connected)
            .map(|s| s.vibration)
    }

    /// `XInputGetCapabilities`.
    pub fn xinput_get_capabilities(&self, user_index: u32) -> Result<XInputCapabilities, u32> {
        let Some(slot) = self.slots.get(user_index as usize) else {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        };
        if !slot.connected {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        }
        Ok(XInputCapabilities {
            dev_type: 0x01, // XINPUT_DEVTYPE_GAMEPAD
            sub_type: 0x01, // XINPUT_DEVSUBTYPE_GAMEPAD
            flags: 0,
            gamepad: XInputGamepad {
                buttons: 0xF3FF,
                left_trigger: 255,
                right_trigger: 255,
                thumb_lx: i16::MAX,
                thumb_ly: i16::MAX,
                thumb_rx: i16::MAX,
                thumb_ry: i16::MAX,
            },
            vibration: XInputVibration {
                left_motor_speed: u16::MAX,
                right_motor_speed: u16::MAX,
            },
        })
    }

    /// `XInputGetBatteryInformation`.
    pub fn xinput_get_battery_information(&self, user_index: u32) -> Result<XInputBatteryInfo, u32> {
        let Some(slot) = self.slots.get(user_index as usize) else {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        };
        if !slot.connected {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        }
        Ok(XInputBatteryInfo {
            battery_type: 0x01,  // BATTERY_TYPE_WIRED
            battery_level: 0x03, // BATTERY_LEVEL_FULL
        })
    }
}

/// Circular thumbstick deadzone normalization mapping `[-32768..32767]` to `[-1.0..1.0]`.
pub fn normalize_thumbstick(x: i16, y: i16, deadzone: i16) -> (f32, f32) {
    let fx = x as f32;
    let fy = y as f32;
    let dz = deadzone.max(0) as f32;
    let mag = (fx * fx + fy * fy).sqrt();
    if mag <= dz || mag == 0.0 {
        return (0.0, 0.0);
    }
    let clamped_mag = mag.min(32767.0);
    let norm_mag = (clamped_mag - dz) / (32767.0 - dz);
    ((fx / mag) * norm_mag, (fy / mag) * norm_mag)
}

/// Trigger threshold normalization mapping `[0..255]` to `[0.0..1.0]`.
pub fn normalize_trigger(value: u8, threshold: u8) -> f32 {
    if value <= threshold {
        0.0
    } else {
        (value - threshold) as f32 / (255 - threshold) as f32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hid_descriptor_parse_and_input_report() {
        let raw = HidReportDescriptor::standard_mouse_descriptor();
        let desc = HidReportDescriptor::parse(&raw).unwrap();
        let caps = hidp_get_caps(&desc);
        assert_eq!(caps.usage_page, HID_USAGE_PAGE_GENERIC);
        assert_eq!(caps.usage, HID_USAGE_GENERIC_MOUSE);
        assert_eq!(caps.input_report_byte_length, 4);
        assert_eq!(caps.number_input_button_caps, 1);
        assert_eq!(caps.number_input_value_caps, 3);

        // Buttons: bit0 (Left) + bit2 (Middle) = 0x05, X = -10 (0xF6), Y = 15, Wheel = -1 (0xFF)
        let report = [0x05u8, 0xF6, 15, 0xFF];
        let parsed = hidp_parse_input_report(&desc, &report).unwrap();
        assert_eq!(
            parsed.pressed_buttons,
            vec![(HID_USAGE_PAGE_BUTTON, 1), (HID_USAGE_PAGE_BUTTON, 3)]
        );
        assert_eq!(
            parsed.values,
            vec![
                (HID_USAGE_PAGE_GENERIC, HID_USAGE_GENERIC_X, -10),
                (HID_USAGE_PAGE_GENERIC, HID_USAGE_GENERIC_Y, 15),
                (HID_USAGE_PAGE_GENERIC, HID_USAGE_GENERIC_WHEEL, -1),
            ]
        );
    }

    #[test]
    fn raw_input_registration_and_data_retrieval() {
        let mut mgr = RawInputManager::new();
        let list = mgr.get_raw_input_device_list();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].device_type, RIM_TYPEMOUSE);
        assert_eq!(list[1].device_type, RIM_TYPEKEYBOARD);

        mgr.register_raw_input_devices(&[RawInputDevice {
            usage_page: HID_USAGE_PAGE_GENERIC,
            usage: HID_USAGE_GENERIC_MOUSE,
            flags: RIDEV_INPUTSINK,
            hwnd_target: 0xDEAD,
        }])
        .unwrap();
        assert!(
            mgr.is_registered(HID_USAGE_PAGE_GENERIC, HID_USAGE_GENERIC_MOUSE)
                .is_some()
        );

        let h = mgr.post_raw_input(
            list[0].device_handle,
            RawInputPayload::Mouse(RawMouse {
                last_x: 12,
                last_y: -7,
                button_flags: RI_MOUSE_LEFT_BUTTON_DOWN,
                ..Default::default()
            }),
        );
        let data = mgr.get_raw_input_data(h, RawInputDataCmd::Input).unwrap();
        match data {
            RawInputData::Input(pkt) => {
                assert_eq!(pkt.header.device_type, RIM_TYPEMOUSE);
                assert_eq!(
                    pkt.payload,
                    RawInputPayload::Mouse(RawMouse {
                        last_x: 12,
                        last_y: -7,
                        button_flags: RI_MOUSE_LEFT_BUTTON_DOWN,
                        ..Default::default()
                    })
                );
            }
            _ => panic!("expected full input packet"),
        }
    }

    #[test]
    fn directinput8_and_xinput_work() {
        let mut di = DirectInput8::new();
        let kbd = di.create_device(DiDeviceGuid::SysKeyboard);
        assert_eq!(di.get_device_state(kbd), Err(DIERR_NOTACQUIRED));
        assert_eq!(di.acquire(kbd), DI_OK);
        di.push_keyboard_event(0x1E, true, 100); // DIK_A
        if let Ok(DiDeviceState::Keyboard(keys)) = di.get_device_state(kbd) {
            assert_eq!(keys[0x1E], 0x80);
        } else {
            panic!("expected keyboard state");
        }
        let peeked = di.get_device_data(kbd, 10, DIGDD_PEEK).unwrap();
        assert_eq!(peeked.len(), 1);
        let drained = di.get_device_data(kbd, 10, 0).unwrap();
        assert_eq!(drained.len(), 1);
        assert_eq!(di.get_device_data(kbd, 10, 0).unwrap().len(), 0);

        let mut xi = XInputManager::new();
        assert_eq!(xi.xinput_get_state(0), Err(ERROR_DEVICE_NOT_CONNECTED));
        xi.update_gamepad(
            0,
            XInputGamepad {
                buttons: XINPUT_GAMEPAD_A,
                left_trigger: 128,
                thumb_lx: 20000,
                ..Default::default()
            },
        );
        let st = xi.xinput_get_state(0).unwrap();
        assert_eq!(st.packet_number, 1);
        assert_eq!(st.gamepad.buttons, XINPUT_GAMEPAD_A);
        xi.xinput_set_state(
            0,
            XInputVibration {
                left_motor_speed: 40000,
                right_motor_speed: 20000,
            },
        )
        .unwrap();
        assert_eq!(
            xi.get_vibration(0),
            Some(XInputVibration {
                left_motor_speed: 40000,
                right_motor_speed: 20000,
            })
        );

        // Deadzone normalization
        assert_eq!(
            normalize_thumbstick(1000, 1000, XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE),
            (0.0, 0.0)
        );
        let (nx, ny) = normalize_thumbstick(32767, 0, XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE);
        assert!((nx - 1.0).abs() < 1e-4 && ny.abs() < 1e-4);
        assert_eq!(normalize_trigger(20, XINPUT_GAMEPAD_TRIGGER_THRESHOLD), 0.0);
        assert!((normalize_trigger(255, XINPUT_GAMEPAD_TRIGGER_THRESHOLD) - 1.0).abs() < 1e-4);
    }
}
