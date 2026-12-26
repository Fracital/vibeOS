//! Windows 3.1 Calendar core grounded in `WIN31/WIN31/APPS/CALENDAR/{CAL.H, CALDATA2.C, CALFILE.C}`.

/// Exact 8-byte `.CAL` file header magic (`vrgbMagic` in `CALDATA2.C`).
pub const CAL_MAGIC: [u8; 8] = [
    b'C'.wrapping_add(b'r'),
    b'A'.wrapping_add(b'a'),
    b'L'.wrapping_add(b'd'),
    b'E'.wrapping_add(b'n'),
    b'N'.wrapping_add(b'e'),
    b'D'.wrapping_add(b'l'),
    b'A'.wrapping_add(b'a'),
    b'R'.wrapping_add(b'c'),
];

pub const DT_FIRST: u16 = 0; // Jan 1, 1980
pub const DT_LAST: u16 = 0xAB35; // Dec 31, 2099
pub const DT_NIL: u16 = 0xFFFF;

pub const DL_NIL: u16 = 0xFFFF;
pub const DL_NO_CHANGE: u16 = 0xFFFE;
pub const DL_CHANGE_FILE_MASK: u16 = 0x8000;
pub const DL_OBK_MASK: u16 = 0x7FFF;

pub const TM_LAST: i32 = 24 * 60 - 1;
pub const TM_NOON: i32 = 12 * 60;
pub const CBBK: usize = 64;
pub const CBDR_MAX: usize = 32 * CBBK; // 2048 bytes
pub const CCHQD_MAX: usize = 80;

const DAYS_IN_MONTH: [u16; 12] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

#[inline]
pub fn is_leap_year(year: u16) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

#[inline]
pub fn days_in_month(year: u16, month_0: u16) -> u16 {
    if month_0 == 1 && is_leap_year(year) {
        29
    } else if (month_0 as usize) < 12 {
        DAYS_IN_MONTH[month_0 as usize]
    } else {
        0
    }
}

/// Converts `D3` (month `0..11`, day `0..30`, year_offset `0..119` for 1980..2099) to packed `DT`.
/// Returns `DT_NIL` on invalid input.
pub fn d3_to_dt(year_off: u16, month_0: u16, day_0: u16) -> u16 {
    if year_off > 119 || month_0 > 11 {
        return DT_NIL;
    }
    let year = 1980 + year_off;
    if day_0 >= days_in_month(year, month_0) {
        return DT_NIL;
    }
    let mut days: u32 = 0;
    let mut y = 1980u16;
    while y < year {
        days += if is_leap_year(y) { 366 } else { 365 };
        y += 1;
    }
    let mut m = 0u16;
    while m < month_0 {
        days += days_in_month(year, m) as u32;
        m += 1;
    }
    days += day_0 as u32;
    if days > DT_LAST as u32 {
        DT_NIL
    } else {
        days as u16
    }
}

/// Converts packed `DT` (`0..=0xAB35`) to packed `(year_off << 16) | (month_0 << 8) | day_0`.
/// Returns `0xFFFF_FFFF` if `dt > DT_LAST`.
pub fn dt_to_d3(mut dt: u16) -> u32 {
    if dt > DT_LAST {
        return 0xFFFF_FFFF;
    }
    let mut year = 1980u16;
    loop {
        let yd = if is_leap_year(year) { 366 } else { 365 };
        if dt < yd {
            break;
        }
        dt -= yd;
        year += 1;
    }
    let mut month = 0u16;
    loop {
        let md = days_in_month(year, month);
        if dt < md {
            break;
        }
        dt -= md;
        month += 1;
    }
    (((year - 1980) as u32) << 16) | ((month as u32) << 8) | (dt as u32)
}

#[inline]
pub fn validate_cal_magic(bytes: &[u8]) -> bool {
    if bytes.len() < CAL_MAGIC.len() {
        return false;
    }
    let mut i = 0;
    while i < CAL_MAGIC.len() {
        if bytes[i] != CAL_MAGIC[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// Packs a `QR` appointment record header (`CAL.H`: 1 byte cb, 1 byte flags, 2 bytes tm).
/// Returns `(in_change_file, obk)` helpers and block count needed.
#[inline]
pub fn blocks_for_bytes(cb: usize) -> usize {
    (cb + CBBK - 1) / CBBK
}

#[inline]
pub fn dl_is_change_file(dl: u16) -> bool {
    dl != DL_NIL && dl != DL_NO_CHANGE && (dl & DL_CHANGE_FILE_MASK) != 0
}

#[inline]
pub fn dl_obk(dl: u16) -> u16 {
    dl & DL_OBK_MASK
}
