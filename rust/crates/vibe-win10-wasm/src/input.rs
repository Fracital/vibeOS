//! Windows 10 HID-over-I2C (`drivers/spb/miniport/hidi2c/internal.h`),
//! Precision Touchpad contact decoder, HID mouse DPI scaling, and
//! duplicate-cursor suppression state machine.

// Real constants from `10_1_14354_1000/Source/drivers/spb/miniport/hidi2c/internal.h`
pub const HID_DESCRIPTOR_SIZE_V1: u16 = 0x001E;
pub const HID_DESCRIPTOR_BCD_VERSION: u16 = 0x0100;
pub const HID_DESCRIPTOR_LENGTH_FIELD_SIZE: u16 = 2;
pub const HID_REPORT_LENGTH_FIELD_SIZE: u16 = 2;
pub const HID_REPORT_ID_OPTIMAL: u8 = 15;
pub const REG_SIZE: u16 = 2;

// HID_COMMAND enum from hidi2c/internal.h
pub const HID_CMD_RESET: u8 = 1;
pub const HID_CMD_GET_REPORT: u8 = 2;
pub const HID_CMD_SET_REPORT: u8 = 3;
pub const HID_CMD_GET_IDLE: u8 = 4;
pub const HID_CMD_SET_IDLE: u8 = 5;
pub const HID_CMD_GET_PROTOCOL: u8 = 6;
pub const HID_CMD_SET_PROTOCOL: u8 = 7;
pub const HID_CMD_SET_POWER: u8 = 8;

// HID_REPORT_TYPE enum from hidi2c/internal.h
pub const HID_REPORT_TYPE_RESERVED: u8 = 0;
pub const HID_REPORT_TYPE_INPUT: u8 = 1;
pub const HID_REPORT_TYPE_OUTPUT: u8 = 2;
pub const HID_REPORT_TYPE_FEATURE: u8 = 3;

// HID_POWER_STATE enum from hidi2c/internal.h
pub const HID_POWER_STATE_ON: u8 = 0;
pub const HID_POWER_STATE_SLEEP: u8 = 1;

// ACPI DSM constants from hidi2c/internal.h
pub const ACPI_DSM_REVISION: u32 = 1;
pub const ACPI_DSM_QUERY_FUNCTION: u32 = 0;
pub const ACPI_DSM_HIDI2C_FUNCTION: u32 = 1;
pub const ACPI_DSM_INPUT_ARGUMENTS_COUNT: u32 = 4;

/// Packed 30-byte `HID_DEVICE_SETTINGS` descriptor from `hidi2c/internal.h`.
#[derive(Copy, Clone)]
pub struct HidDeviceSettings {
    pub hid_descriptor_length: u16,
    pub bcd_version: u16,
    pub report_descriptor_length: u16,
    pub report_descriptor_address: u16,
    pub input_register_address: u16,
    pub input_report_max_length: u16,
    pub output_register_address: u16,
    pub output_report_max_length: u16,
    pub command_register_address: u16,
    pub data_register_address: u16,
    pub vendor_id: u16,
    pub product_id: u16,
    pub version_id: u16,
    pub reserved: u32,
}

impl HidDeviceSettings {
    pub const fn empty() -> Self {
        Self {
            hid_descriptor_length: 0,
            bcd_version: 0,
            report_descriptor_length: 0,
            report_descriptor_address: 0,
            input_register_address: 0,
            input_report_max_length: 0,
            output_register_address: 0,
            output_report_max_length: 0,
            command_register_address: 0,
            data_register_address: 0,
            vendor_id: 0,
            product_id: 0,
            version_id: 0,
            reserved: 0,
        }
    }
}

#[inline]
fn read_u16_le(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([buf[off], buf[off + 1]])
}

#[inline]
fn read_u32_le(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

pub fn parse_hid_descriptor(buf: &[u8]) -> Option<HidDeviceSettings> {
    if buf.len() < HID_DESCRIPTOR_SIZE_V1 as usize {
        return None;
    }
    let len = read_u16_le(buf, 0);
    let bcd = read_u16_le(buf, 2);
    if len != HID_DESCRIPTOR_SIZE_V1 || bcd != HID_DESCRIPTOR_BCD_VERSION {
        return None;
    }
    let s = HidDeviceSettings {
        hid_descriptor_length: len,
        bcd_version: bcd,
        report_descriptor_length: read_u16_le(buf, 4),
        report_descriptor_address: read_u16_le(buf, 6),
        input_register_address: read_u16_le(buf, 8),
        input_report_max_length: read_u16_le(buf, 10),
        output_register_address: read_u16_le(buf, 12),
        output_report_max_length: read_u16_le(buf, 14),
        command_register_address: read_u16_le(buf, 16),
        data_register_address: read_u16_le(buf, 18),
        vendor_id: read_u16_le(buf, 20),
        product_id: read_u16_le(buf, 22),
        version_id: read_u16_le(buf, 24),
        reserved: read_u32_le(buf, 26),
    };
    if s.command_register_address == 0 || s.data_register_address == 0 {
        return None;
    }
    Some(s)
}

/// Encode a 16-bit HIDI2C command register value:
/// - Bits 11..8: op-code (`HID_CMD_*`)
/// - Bits 5..4: report type (`HID_REPORT_TYPE_*`) for Get/SetReport
/// - Bits 3..0: report id (`0..14`, or `15` for extended report id) or power state (`HID_POWER_STATE_*`)
pub const fn encode_hidi2c_command(cmd: u8, report_type: u8, report_id: u8, power_state: u8) -> u16 {
    let op = (cmd as u16 & 0x0F) << 8;
    match cmd {
        HID_CMD_GET_REPORT | HID_CMD_SET_REPORT => {
            let rt = (report_type as u16 & 0x03) << 4;
            let rid = if report_id >= HID_REPORT_ID_OPTIMAL {
                HID_REPORT_ID_OPTIMAL as u16
            } else {
                report_id as u16
            };
            op | rt | rid
        }
        HID_CMD_SET_POWER => op | (power_state as u16 & 0x01),
        _ => op,
    }
}

/// Decoded Precision Touchpad HID contact report.
/// Minimal report layout:
/// `[0]`: report_id
/// `[1]`: contact_flags (bit 0 = tip switch, bit 1 = confidence, bit 2 = button, bits 7..4 = contact count)
/// `[2..4]`: x (u16 LE)
/// `[4..6]`: y (u16 LE)
/// `[6]`: scroll_v (i8)
/// `[7]`: scroll_h (i8)
#[derive(Copy, Clone)]
pub struct PtpReport {
    pub valid: bool,
    pub report_id: u8,
    pub tip_switch: bool,
    pub confidence: bool,
    pub button_down: bool,
    pub contact_count: u8,
    pub x: u16,
    pub y: u16,
    pub scroll_v: i8,
    pub scroll_h: i8,
}

impl PtpReport {
    pub const fn empty() -> Self {
        Self {
            valid: false,
            report_id: 0,
            tip_switch: false,
            confidence: false,
            button_down: false,
            contact_count: 0,
            x: 0,
            y: 0,
            scroll_v: 0,
            scroll_h: 0,
        }
    }
}

pub fn decode_ptp_report(buf: &[u8]) -> PtpReport {
    if buf.len() < 6 {
        return PtpReport::empty();
    }
    let flags = buf[1];
    let scroll_v = if buf.len() >= 7 { buf[6] as i8 } else { 0 };
    let scroll_h = if buf.len() >= 8 { buf[7] as i8 } else { 0 };
    PtpReport {
        valid: true,
        report_id: buf[0],
        tip_switch: (flags & 0x01) != 0,
        confidence: (flags & 0x02) != 0,
        button_down: (flags & 0x04) != 0,
        contact_count: (flags >> 4) & 0x0F,
        x: read_u16_le(buf, 2),
        y: read_u16_le(buf, 4),
        scroll_v,
        scroll_h,
    }
}

/// Scale a coordinate or metric between DPI values with round-to-nearest.
pub const fn scale_dpi(val: i32, from_dpi: u32, to_dpi: u32) -> i32 {
    if from_dpi == 0 || to_dpi == 0 {
        return val;
    }
    let num = val as i64 * to_dpi as i64;
    let den = from_dpi as i64;
    let half = if num >= 0 { den / 2 } else { -(den / 2) };
    ((num + half) / den) as i32
}

/// Map raw absolute HID pointer coordinates into logical screen pixels at `dpi`.
/// Returns packed `(x as u16) | ((y as u16) << 16)`.
pub const fn map_abs_pointer(
    raw_x: u32,
    raw_y: u32,
    max_x: u32,
    max_y: u32,
    screen_w: u32,
    screen_h: u32,
    dpi: u32,
) -> u32 {
    if max_x == 0 || max_y == 0 || screen_w == 0 || screen_h == 0 {
        return 0;
    }
    let cx = if raw_x > max_x { max_x } else { raw_x };
    let cy = if raw_y > max_y { max_y } else { raw_y };
    let px = ((cx as u64 * (screen_w - 1) as u64 + (max_x as u64 / 2)) / max_x as u64) as i32;
    let py = ((cy as u64 * (screen_h - 1) as u64 + (max_y as u64 / 2)) / max_y as u64) as i32;
    let d = if dpi < 48 { 96 } else { dpi };
    let lx = scale_dpi(px, d, 96);
    let ly = scale_dpi(py, d, 96);
    let ux = if lx < 0 { 0 } else if lx > 0xFFFF { 0xFFFF } else { lx as u32 };
    let uy = if ly < 0 { 0 } else if ly > 0xFFFF { 0xFFFF } else { ly as u32 };
    ux | (uy << 16)
}

/// Duplicate-cursor suppression state machine.
/// When `suppressed` is set OR `host_pointer_active` is set while suppression is enabled,
/// the guest cursor must not be drawn so the user never sees two stacked cursors.
pub struct CursorSuppressionState {
    pub suppressed: bool,
    pub guest_visible: bool,
    pub host_pointer_active: bool,
}

impl CursorSuppressionState {
    pub const fn new() -> Self {
        Self {
            suppressed: false,
            guest_visible: true,
            host_pointer_active: false,
        }
    }

    pub const fn should_draw_guest(&self) -> bool {
        self.guest_visible && !self.suppressed && !self.host_pointer_active
    }
}
