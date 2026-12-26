//! Windows 3.1 Recorder core grounded in `WIN31/WIN31/APPS/RECORDER/RECORDLL.H`.

pub const REC_FILE_VERSION: u16 = 0x0006;
pub const REC_TDYN_VERSION: u16 = 0x0008;
pub const CCH_COMMENT: usize = 40;

pub const RM_DRAGS: u16 = 0;
pub const RM_EVERYTHING: u16 = 1;
pub const RM_NOTHING: u16 = 2;

pub const B_SHIFT: u16 = 0x0001;
pub const B_CONTROL: u16 = 0x0002;
pub const B_ALT: u16 = 0x0004;
pub const B_WINRELATIVE: u16 = 0x0008;
pub const B_PLAYTOWINDOW: u16 = 0x0010;
pub const B_RECSPEED: u16 = 0x0020;
pub const B_NESTS: u16 = 0x0040;
pub const B_LOOP: u16 = 0x0080;
pub const B_CAPSLOCK: u16 = 0x0100;
pub const B_NUMLOCK: u16 = 0x0200;
pub const B_SCRLOCK: u16 = 0x0400;

/// Checks if a `.REC` file begins with the exact `VERSION` (`0x0006`) little-endian header.
#[inline]
pub fn validate_rec_header(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    let ver = u16::from_le_bytes([bytes[0], bytes[1]]);
    let c_macros = u16::from_le_bytes([bytes[2], bytes[3]]);
    ver == REC_FILE_VERSION && c_macros > 0
}

#[inline]
pub fn rec_macro_count(bytes: &[u8]) -> u16 {
    if bytes.len() < 4 {
        return 0;
    }
    u16::from_le_bytes([bytes[2], bytes[3]])
}
