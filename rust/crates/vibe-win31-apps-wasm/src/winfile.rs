//! Windows 3.1 File Manager core grounded in `WIN31/WIN31/CORE/SHELL/WINFILE/WFDIR.C`.

pub const DATE_MASK: u16 = 0x001F;
pub const MONTH_MASK: u16 = 0x01E0;
pub const MINUTE_MASK: u16 = 0x07E0;
pub const SECONDS_MASK: u16 = 0x001F;

// DOS file attribute bits matching `szAttr = "RHSA"` in WFDIR.C.
pub const ATTR_READONLY: u8 = 0x01;
pub const ATTR_HIDDEN: u8 = 0x02;
pub const ATTR_SYSTEM: u8 = 0x04;
pub const ATTR_DIR: u8 = 0x10;
pub const ATTR_ARCHIVE: u8 = 0x20;

/// Unpacks DOS FAT date word to `(year << 16) | (month << 8) | day`.
#[inline]
pub fn unpack_dos_date(dos_date: u16) -> u32 {
    let day = (dos_date & DATE_MASK) as u32;
    let month = ((dos_date & MONTH_MASK) >> 5) as u32;
    let year = 1980u32 + ((dos_date >> 9) as u32);
    (year << 16) | (month << 8) | day
}

/// Unpacks DOS FAT time word to `(hour << 16) | (minute << 8) | second`.
#[inline]
pub fn unpack_dos_time(dos_time: u16) -> u32 {
    let second = ((dos_time & SECONDS_MASK) * 2) as u32;
    let minute = ((dos_time & MINUTE_MASK) >> 5) as u32;
    let hour = (dos_time >> 11) as u32;
    (hour << 16) | (minute << 8) | second
}

/// Formats DOS attributes as `"RHSA"` (or `'-'` for unset bits), matching `WFDIR.C`.
pub fn format_attrs(attr: u8, out: &mut [u8; 4]) {
    out[0] = if (attr & ATTR_READONLY) != 0 { b'R' } else { b'-' };
    out[1] = if (attr & ATTR_HIDDEN) != 0 { b'H' } else { b'-' };
    out[2] = if (attr & ATTR_SYSTEM) != 0 { b'S' } else { b'-' };
    out[3] = if (attr & ATTR_ARCHIVE) != 0 { b'A' } else { b'-' };
}

#[inline]
fn ascii_upper(b: u8) -> u8 {
    if b >= b'a' && b <= b'z' { b - 32 } else { b }
}

/// Case-insensitive wildcard match supporting `*` and `?` (Win3.1 File Manager pattern filter).
pub fn wildcard_match(pattern: &[u8], text: &[u8]) -> bool {
    let mut pi = 0usize;
    let mut ti = 0usize;
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

    while ti < text.len() {
        if pi < pattern.len() && (pattern[pi] == b'?' || ascii_upper(pattern[pi]) == ascii_upper(text[ti])) {
            pi += 1;
            ti += 1;
        } else if pi < pattern.len() && pattern[pi] == b'*' {
            star_pi = Some(pi);
            pi += 1;
            star_ti = ti;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < pattern.len() && pattern[pi] == b'*' {
        pi += 1;
    }
    pi == pattern.len()
}
