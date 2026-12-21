//! Freestanding Rust port of Windows XP `winver.exe`
//! (`WINDOWS/system32/winver.exe`, 5,632 bytes, PE32 i386,
//! SHA-256 `c36a47b6d032f578d7214f9ea1178e5ba4021585e4ec9b1070dfe4f30e46cba9`).
//!
//! Derived directly from the disassembled `.text` section (`0x1001095..0x10012a5`):
//! - `0x1001095`: `StringCopyWorkerW` (HRESULT `0x80070057` E_INVALIDARG, `0x8007007a` ERROR_INSUFFICIENT_BUFFER)
//! - `0x10010de`: `StringLengthWorkerW` (bounded scan returning `0x80070057` if `cch_max == 0` or unterminated)
//! - `0x100111c`: `FormatSystemExpirationTime` (`FILETIME` -> Gregorian `SYSTEMTIME` date+time formatting)
//! - `0x100119a`: `StringCchCatW` (length check followed by bounded copy)
//! - `0x10011d3`: `wWinMain` (`KUSER_SHARED_DATA.SystemExpirationDate` at `0x7ffe02c8..0x7ffe02cc`,
//!   resource IDs `0x65` (101) app name buffer `0x20` wchars, `0x66` (102) other-stuff buffer `0x80` wchars)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WINVER_VERSION: u32 = 1;

// Exact HRESULT codes from winver.exe `.text` (`0x10010a1`, `0x10010cc`, `0x1001100`).
pub const S_OK: u32 = 0;
pub const E_INVALIDARG: u32 = 0x8007_0057;
pub const STRSAFE_E_INSUFFICIENT_BUFFER: u32 = 0x8007_007a;

// Exact buffer sizes & resource IDs from winver.exe `wWinMain` (`0x10011d3..0x100128b`).
pub const KUSER_EXPIRATION_LO_VA: u32 = 0x7ffe_02c8;
pub const KUSER_EXPIRATION_HI_VA: u32 = 0x7ffe_02cc;
pub const IDS_APPNAME: u32 = 0x65; // 101
pub const IDS_EXPIRE: u32 = 0x66; // 102
pub const APP_BUF_CCH: usize = 0x20; // 32 UTF-16 code units
pub const OTHER_BUF_CCH: usize = 0x80; // 128 UTF-16 code units
pub const EXP_BUF_CCH: usize = 0x80; // 128 UTF-16 code units

// 100-nanosecond ticks per day and epoch offset from 1601-01-01 to 1970-01-01.
const TICKS_PER_SEC: u64 = 10_000_000;
const SECS_PER_DAY: u64 = 86_400;
const DAYS_1601_TO_1970: i64 = 134_774;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SystemTime {
    pub year: u16,
    pub month: u16,
    pub day_of_week: u16,
    pub day: u16,
    pub hour: u16,
    pub minute: u16,
    pub second: u16,
    pub milliseconds: u16,
}

/// Converts a Windows `FILETIME` (100-ns intervals since 1601-01-01 00:00:00 UTC)
/// into Gregorian calendar fields using Howard Hinnant's civil-from-days algorithm.
pub fn filetime_to_systemtime(ft: u64) -> SystemTime {
    let total_secs = ft / TICKS_PER_SEC;
    let rem_ticks = ft % TICKS_PER_SEC;
    let ms = (rem_ticks / 10_000) as u16;
    let days_since_1601 = (total_secs / SECS_PER_DAY) as i64;
    let secs_of_day = total_secs % SECS_PER_DAY;

    let hour = (secs_of_day / 3600) as u16;
    let minute = ((secs_of_day % 3600) / 60) as u16;
    let second = (secs_of_day % 60) as u16;

    // 1601-01-01 was a Monday (1). Win32 SYSTEMTIME.wDayOfWeek: 0=Sun..6=Sat.
    let dow = ((days_since_1601 + 1).rem_euclid(7)) as u16;

    // Convert days since 1970-01-01 to civil (y, m, d).
    let z = (days_since_1601 - DAYS_1601_TO_1970) + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365; // [0, 399]
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = (y + if m <= 2 { 1 } else { 0 }) as u16;

    SystemTime {
        year,
        month: m as u16,
        day_of_week: dow,
        day: d as u16,
        hour,
        minute,
        second,
        milliseconds: ms,
    }
}

/// Exact port of `winver.exe` `StringCopyWorkerW` (`0x1001095`).
pub fn string_copy_worker_w(dst: &mut [u16], src: &[u16]) -> u32 {
    if dst.is_empty() {
        return E_INVALIDARG;
    }
    let mut cch = dst.len();
    let mut i = 0usize;
    let mut hr = S_OK;
    while cch > 0 {
        let ch = if i < src.len() { src[i] } else { 0 };
        if ch == 0 {
            break;
        }
        dst[i] = ch;
        i += 1;
        cch -= 1;
    }
    if cch == 0 {
        // Matches 0x10010ca..0x10010d1: back up one wchar, return 0x8007007a, NUL-terminate.
        i -= 1;
        hr = STRSAFE_E_INSUFFICIENT_BUFFER;
    }
    dst[i] = 0;
    hr
}

/// Exact port of `winver.exe` `StringLengthWorkerW` (`0x10010de`).
pub fn string_length_worker_w(src: &[u16], cch_max: usize) -> Result<usize, u32> {
    if cch_max == 0 {
        return Err(E_INVALIDARG);
    }
    let limit = cch_max.min(src.len());
    let mut rem = cch_max;
    for i in 0..limit {
        if src[i] == 0 {
            return Ok(cch_max - rem);
        }
        rem -= 1;
    }
    if rem == 0 {
        Err(E_INVALIDARG)
    } else {
        // If caller passed a slice shorter than cch_max without NUL, treat as unterminated.
        Err(E_INVALIDARG)
    }
}

/// Exact port of `winver.exe` `StringCchCatW` (`0x100119a`).
pub fn string_cch_cat_w(dst: &mut [u16], src: &[u16]) -> u32 {
    let cch_dest = dst.len();
    match string_length_worker_w(dst, cch_dest) {
        Ok(len) => string_copy_worker_w(&mut dst[len..], src),
        Err(hr) => hr,
    }
}

fn push_u8(out: &mut [u8], pos: &mut usize, b: u8) {
    if *pos < out.len() {
        out[*pos] = b;
        *pos += 1;
    }
}

fn push_bytes(out: &mut [u8], pos: &mut usize, s: &[u8]) {
    for &b in s {
        push_u8(out, pos, b);
    }
}

fn push_dec_padded(out: &mut [u8], pos: &mut usize, val: u32, width: usize) {
    let mut buf = [b'0'; 10];
    let mut v = val;
    let mut i = 10usize;
    if v == 0 {
        i = 9;
    } else {
        while v > 0 && i > 0 {
            i -= 1;
            buf[i] = b'0' + (v % 10) as u8;
            v /= 10;
        }
    }
    let digits = 10 - i;
    if digits < width {
        for _ in 0..(width - digits) {
            push_u8(out, pos, b'0');
        }
    }
    push_bytes(out, pos, &buf[i..10]);
}

/// Formats a `FILETIME` (with optional signed UTC offset in minutes) as
/// `"YYYY-MM-DD HH:MM:SS"` into `out` and returns bytes written.
pub fn format_expiration_ascii(ft: u64, tz_offset_min: i32, out: &mut [u8]) -> usize {
    let adj = if tz_offset_min >= 0 {
        ft.saturating_add((tz_offset_min as u64) * 60 * TICKS_PER_SEC)
    } else {
        ft.saturating_sub((tz_offset_min.unsigned_abs() as u64) * 60 * TICKS_PER_SEC)
    };
    let st = filetime_to_systemtime(adj);
    let mut pos = 0usize;
    push_dec_padded(out, &mut pos, st.year as u32, 4);
    push_u8(out, &mut pos, b'-');
    push_dec_padded(out, &mut pos, st.month as u32, 2);
    push_u8(out, &mut pos, b'-');
    push_dec_padded(out, &mut pos, st.day as u32, 2);
    push_u8(out, &mut pos, b' ');
    push_dec_padded(out, &mut pos, st.hour as u32, 2);
    push_u8(out, &mut pos, b':');
    push_dec_padded(out, &mut pos, st.minute as u32, 2);
    push_u8(out, &mut pos, b':');
    push_dec_padded(out, &mut pos, st.second as u32, 2);
    pos
}

/// Formats a complete `winver` `ShellAboutW` secondary text line:
/// if `ft == 0` writes nothing (returns 0, matching `0x100122b..0x100128a`);
/// otherwise copies `prefix` and appends the formatted expiration timestamp.
pub fn format_about_banner(
    ft: u64,
    tz_offset_min: i32,
    prefix: &[u8],
    out: &mut [u8],
) -> usize {
    if ft == 0 || out.is_empty() {
        return 0;
    }
    let mut pos = 0usize;
    push_bytes(out, &mut pos, prefix);
    let mut date_buf = [0u8; 32];
    let n = format_expiration_ascii(ft, tz_offset_min, &mut date_buf);
    push_bytes(out, &mut pos, &date_buf[..n]);
    pos
}

// ============================================================================
// Linear-memory C ABI exports for standalone wasm32
// ============================================================================

const SCRATCH_U16_CAP: usize = 256;
const SCRATCH_U8_CAP: usize = 256;

static mut DST_U16: [u16; SCRATCH_U16_CAP] = [0; SCRATCH_U16_CAP];
static mut SRC_U16: [u16; SCRATCH_U16_CAP] = [0; SCRATCH_U16_CAP];
static mut OUT_U8: [u8; SCRATCH_U8_CAP] = [0; SCRATCH_U8_CAP];
static mut PREFIX_U8: [u8; SCRATCH_U8_CAP] = [0; SCRATCH_U8_CAP];
static mut LAST_ST: SystemTime = SystemTime {
    year: 0,
    month: 0,
    day_of_week: 0,
    day: 0,
    hour: 0,
    minute: 0,
    second: 0,
    milliseconds: 0,
};

#[unsafe(no_mangle)]
pub extern "C" fn winver_version() -> u32 {
    WINVER_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_dst_u16_ptr() -> *mut u16 {
    core::ptr::addr_of_mut!(DST_U16) as *mut u16
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_src_u16_ptr() -> *mut u16 {
    core::ptr::addr_of_mut!(SRC_U16) as *mut u16
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_out_u8_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_U8) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_prefix_u8_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(PREFIX_U8) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_st_ptr() -> *const SystemTime {
    core::ptr::addr_of!(LAST_ST)
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_filetime_to_systemtime(ft_lo: u32, ft_hi: u32) -> u32 {
    let ft = (ft_lo as u64) | ((ft_hi as u64) << 32);
    let st = filetime_to_systemtime(ft);
    unsafe {
        LAST_ST = st;
    }
    ((st.year as u32) << 16) | ((st.month as u32) << 8) | (st.day as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_format_expiration(ft_lo: u32, ft_hi: u32, tz_offset_min: i32) -> u32 {
    let ft = (ft_lo as u64) | ((ft_hi as u64) << 32);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_U8);
        format_expiration_ascii(ft, tz_offset_min, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_format_about_banner(
    ft_lo: u32,
    ft_hi: u32,
    tz_offset_min: i32,
    prefix_len: u32,
) -> u32 {
    let ft = (ft_lo as u64) | ((ft_hi as u64) << 32);
    let plen = (prefix_len as usize).min(SCRATCH_U8_CAP);
    unsafe {
        let prefix = &(&*core::ptr::addr_of!(PREFIX_U8))[..plen];
        let out = &mut *core::ptr::addr_of_mut!(OUT_U8);
        format_about_banner(ft, tz_offset_min, prefix, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_strsafe_copy_w(dst_cch: u32, src_cch: u32) -> u32 {
    let dlen = (dst_cch as usize).min(SCRATCH_U16_CAP);
    let slen = (src_cch as usize).min(SCRATCH_U16_CAP);
    unsafe {
        let dst = &mut (&mut *core::ptr::addr_of_mut!(DST_U16))[..dlen];
        let src = &(&*core::ptr::addr_of!(SRC_U16))[..slen];
        string_copy_worker_w(dst, src)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_strsafe_len_w(cch_max: u32) -> i32 {
    let lim = (cch_max as usize).min(SCRATCH_U16_CAP);
    unsafe {
        let src = &(&*core::ptr::addr_of!(SRC_U16))[..lim];
        match string_length_worker_w(src, lim) {
            Ok(n) => n as i32,
            Err(_) => -1,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn winver_strsafe_cat_w(dst_cch: u32, src_cch: u32) -> u32 {
    let dlen = (dst_cch as usize).min(SCRATCH_U16_CAP);
    let slen = (src_cch as usize).min(SCRATCH_U16_CAP);
    unsafe {
        let dst = &mut (&mut *core::ptr::addr_of_mut!(DST_U16))[..dlen];
        let src = &(&*core::ptr::addr_of!(SRC_U16))[..slen];
        string_cch_cat_w(dst, src)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn epoch_conversion() {
        let st = filetime_to_systemtime(0);
        assert_eq!((st.year, st.month, st.day, st.day_of_week), (1601, 1, 1, 1));
        let unix_epoch_ft = (DAYS_1601_TO_1970 as u64) * SECS_PER_DAY * TICKS_PER_SEC;
        let st2 = filetime_to_systemtime(unix_epoch_ft);
        assert_eq!((st2.year, st2.month, st2.day, st2.day_of_week), (1970, 1, 1, 4));
    }

    #[test]
    fn strsafe_workers_match_winver_hresults() {
        let mut dst = [0u16; 0];
        assert_eq!(string_copy_worker_w(&mut dst, &[b'A' as u16, 0]), E_INVALIDARG);

        let mut dst4 = [0u16; 4];
        let src = [b'X' as u16, b'P' as u16, b'3' as u16, b'2' as u16, 0];
        assert_eq!(string_copy_worker_w(&mut dst4, &src), STRSAFE_E_INSUFFICIENT_BUFFER);
        assert_eq!(dst4, [b'X' as u16, b'P' as u16, b'3' as u16, 0]);
        assert_eq!(string_length_worker_w(&dst4, 4), Ok(3));
        assert_eq!(string_length_worker_w(&[b'A' as u16; 4], 4), Err(E_INVALIDARG));
    }

    #[test]
    fn banner_skips_when_filetime_zero() {
        let mut out = [0u8; 64];
        assert_eq!(format_about_banner(0, 0, b"Expires: ", &mut out), 0);
        let ft = (DAYS_1601_TO_1970 as u64) * SECS_PER_DAY * TICKS_PER_SEC;
        let n = format_about_banner(ft, 0, b"Expires: ", &mut out);
        assert_eq!(&out[..n], b"Expires: 1970-01-01 00:00:00");
    }
}
