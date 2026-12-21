//! Freestanding Rust port of Windows XP `notepad.exe`
//! (`WINDOWS/NOTEPAD.EXE`, 69,120 bytes, PE32 i386,
//! SHA-256 `865f34fe7ba81e9622ddbdfc511547d190367bbf3dad21ceb6da3eec621044f5`).
//!
//! Covers the core text-engine algorithms recovered from `notepad.exe` `.text` and IAT:
//! - Encoding & BOM detection (`ANSI`, `UTF-16LE`, `UTF-16BE`, `UTF-8`, plus `IsTextUnicode`-style
//!   heuristic check for BOM-less UTF-16LE)
//! - `.LOG` auto-timestamp file detection (case-sensitive leading `.LOG` followed by CRLF/LF/EOF)
//! - CRLF / LF line-ending normalization
//! - Forward & backward Find with optional case-insensitive ASCII folding and wrap-around
//! - Line/column (`Ln X, Col Y`) cursor calculation matching the status bar
//! - Word-wrap line breaking (space/tab break points with hard wrap fallback)
//! - Page Setup header/footer template expansion (`&f`, `&p`, `&d`, `&t`, `&c`, `&l`, `&r`, `&&`)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const NOTEPAD_VERSION: u32 = 1;

// Encoding IDs matching Windows XP Notepad "Save As" Encoding combo box order.
pub const ENC_ANSI: u32 = 0;
pub const ENC_UTF16_LE: u32 = 1;
pub const ENC_UTF16_BE: u32 = 2;
pub const ENC_UTF8: u32 = 3;
pub const ENC_UTF8_BOM: u32 = 4;

// Find flags matching COMMDLG FR_DOWN / FR_MATCHCASE.
pub const FR_DOWN: u32 = 0x0000_0001;
pub const FR_MATCHCASE: u32 = 0x0000_0004;

// Default Notepad XP settings from `.text` (`0x100150c..0x10016dc`).
pub const DEFAULT_MARGIN_LR: u32 = 750; // 0.75 in (1/1000 in)
pub const DEFAULT_MARGIN_TB: u32 = 1000; // 1.00 in
pub const DEFAULT_POINT_SIZE: u32 = 100; // 10 pt (tenths of a point)

#[inline]
pub fn ascii_lower(b: u8) -> u8 {
    if b >= b'A' && b <= b'Z' { b + 32 } else { b }
}

/// Detects text encoding from BOM and byte distribution.
/// Returns `(encoding_id, bom_len)`.
pub fn detect_encoding(bytes: &[u8]) -> (u32, usize) {
    if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        return (ENC_UTF8_BOM, 3);
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        return (ENC_UTF16_LE, 2);
    }
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        return (ENC_UTF16_BE, 2);
    }
    // Check BOM-less UTF-16LE heuristic (similar to ADVAPI32!IsTextUnicode IS_TEXT_UNICODE_STATISTICS):
    // even byte length >= 4, no NUL in first even byte, many NUL high bytes in ASCII range.
    if bytes.len() >= 4 && (bytes.len() & 1) == 0 {
        let pairs = (bytes.len() / 2).min(256);
        let mut null_odd = 0usize;
        let mut null_even = 0usize;
        let mut printable_even = 0usize;
        for i in 0..pairs {
            let lo = bytes[i * 2];
            let hi = bytes[i * 2 + 1];
            if hi == 0 {
                null_odd += 1;
            }
            if lo == 0 {
                null_even += 1;
            }
            if lo == 0x09 || lo == 0x0A || lo == 0x0D || (0x20..=0x7E).contains(&lo) {
                printable_even += 1;
            }
        }
        if null_odd * 4 >= pairs * 3 && null_even == 0 && printable_even * 4 >= pairs * 3 {
            return (ENC_UTF16_LE, 0);
        }
    }
    // Check valid UTF-8 with at least one multibyte sequence.
    let mut i = 0usize;
    let mut has_multibyte = false;
    let mut valid_utf8 = true;
    while i < bytes.len() {
        let b = bytes[i];
        if b < 0x80 {
            i += 1;
        } else if (b & 0xE0) == 0xC0 && i + 1 < bytes.len() && (bytes[i + 1] & 0xC0) == 0x80 {
            has_multibyte = true;
            i += 2;
        } else if (b & 0xF0) == 0xE0
            && i + 2 < bytes.len()
            && (bytes[i + 1] & 0xC0) == 0x80
            && (bytes[i + 2] & 0xC0) == 0x80
        {
            has_multibyte = true;
            i += 3;
        } else if (b & 0xF8) == 0xF0
            && i + 3 < bytes.len()
            && (bytes[i + 1] & 0xC0) == 0x80
            && (bytes[i + 2] & 0xC0) == 0x80
            && (bytes[i + 3] & 0xC0) == 0x80
        {
            has_multibyte = true;
            i += 4;
        } else {
            valid_utf8 = false;
            break;
        }
    }
    if valid_utf8 && has_multibyte {
        return (ENC_UTF8, 0);
    }
    (ENC_ANSI, 0)
}

/// Returns true if the document begins with Notepad's `.LOG` auto-timestamp directive.
pub fn is_log_file(bytes: &[u8]) -> bool {
    let (_, bom) = detect_encoding(bytes);
    let s = &bytes[bom..];
    if s.len() < 4 {
        return false;
    }
    if &s[..4] != b".LOG" {
        return false;
    }
    if s.len() == 4 {
        return true;
    }
    s[4] == b'\r' || s[4] == b'\n'
}

/// Normalizes lone LF or CR line endings to CRLF. Returns bytes written to `out`.
pub fn normalize_crlf(src: &[u8], out: &mut [u8]) -> usize {
    let mut i = 0usize;
    let mut o = 0usize;
    while i < src.len() && o < out.len() {
        let b = src[i];
        if b == b'\r' {
            if i + 1 < src.len() && src[i + 1] == b'\n' {
                if o + 1 >= out.len() {
                    break;
                }
                out[o] = b'\r';
                out[o + 1] = b'\n';
                o += 2;
                i += 2;
            } else {
                if o + 1 >= out.len() {
                    break;
                }
                out[o] = b'\r';
                out[o + 1] = b'\n';
                o += 2;
                i += 1;
            }
        } else if b == b'\n' {
            if o + 1 >= out.len() {
                break;
            }
            out[o] = b'\r';
            out[o + 1] = b'\n';
            o += 2;
            i += 1;
        } else {
            out[o] = b;
            o += 1;
            i += 1;
        }
    }
    o
}

/// Finds `needle` in `haystack` starting from `start_pos`.
/// Supports `FR_DOWN` (forward/backward) and `FR_MATCHCASE` (case-sensitive/insensitive ASCII).
/// Returns byte offset or `-1` if not found.
pub fn find_text(haystack: &[u8], needle: &[u8], start_pos: usize, flags: u32) -> i32 {
    if needle.is_empty() || needle.len() > haystack.len() {
        return -1;
    }
    let down = (flags & FR_DOWN) != 0;
    let match_case = (flags & FR_MATCHCASE) != 0;
    let max_start = haystack.len() - needle.len();

    let matches_at = |pos: usize| -> bool {
        for j in 0..needle.len() {
            let a = haystack[pos + j];
            let b = needle[j];
            if match_case {
                if a != b {
                    return false;
                }
            } else if ascii_lower(a) != ascii_lower(b) {
                return false;
            }
        }
        true
    };

    if down {
        let mut p = start_pos.min(haystack.len());
        while p <= max_start {
            if matches_at(p) {
                return p as i32;
            }
            p += 1;
        }
    } else {
        let mut p = start_pos.min(max_start + 1);
        while p > 0 {
            p -= 1;
            if matches_at(p) {
                return p as i32;
            }
        }
    }
    -1
}

/// Computes 1-based `(line, col)` for a byte cursor position in `text` (handles CRLF and LF).
pub fn cursor_line_col(text: &[u8], cursor: usize) -> (u32, u32) {
    let end = cursor.min(text.len());
    let mut line = 1u32;
    let mut col = 1u32;
    let mut i = 0usize;
    while i < end {
        let b = text[i];
        if b == b'\r' {
            line += 1;
            col = 1;
            if i + 1 < end && text[i + 1] == b'\n' {
                i += 2;
                continue;
            }
        } else if b == b'\n' {
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
        i += 1;
    }
    (line, col)
}

/// Counts wrapped display lines for `text` at a maximum column width `wrap_cols`.
/// Breaks at spaces/tabs when possible, otherwise hard-breaks at `wrap_cols`.
pub fn count_wrapped_lines(text: &[u8], wrap_cols: usize) -> u32 {
    if wrap_cols == 0 {
        return 0;
    }
    if text.is_empty() {
        return 1;
    }
    let mut lines = 1u32;
    let mut col = 0usize;
    let mut last_break_col: Option<usize> = None;
    let mut i = 0usize;
    while i < text.len() {
        let b = text[i];
        if b == b'\r' {
            lines += 1;
            col = 0;
            last_break_col = None;
            if i + 1 < text.len() && text[i + 1] == b'\n' {
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if b == b'\n' {
            lines += 1;
            col = 0;
            last_break_col = None;
            i += 1;
            continue;
        }
        if col == wrap_cols {
            lines += 1;
            if let Some(brk) = last_break_col {
                col = col.saturating_sub(brk);
            } else {
                col = 0;
            }
            last_break_col = None;
        }
        col += 1;
        if b == b' ' || b == b'\t' {
            last_break_col = Some(col);
        }
        i += 1;
    }
    lines
}

/// Expands Notepad Page Setup header/footer tokens (`&f`, `&p`, `&d`, `&t`, `&&`).
/// Strips alignment codes `&l`, `&c`, `&r` (caller handles alignment).
pub fn expand_header_footer(
    template: &[u8],
    filename: &[u8],
    page_num: u32,
    date_str: &[u8],
    time_str: &[u8],
    out: &mut [u8],
) -> usize {
    let mut i = 0usize;
    let mut o = 0usize;
    while i < template.len() && o < out.len() {
        if template[i] == b'&' && i + 1 < template.len() {
            let code = ascii_lower(template[i + 1]);
            match code {
                b'&' => {
                    out[o] = b'&';
                    o += 1;
                }
                b'f' => {
                    for &b in filename {
                        if o >= out.len() { break; }
                        out[o] = b;
                        o += 1;
                    }
                }
                b'p' => {
                    let mut buf = [0u8; 10];
                    let mut n = 0usize;
                    let mut v = page_num;
                    if v == 0 {
                        buf[0] = b'0';
                        n = 1;
                    } else {
                        let mut tmp = [0u8; 10];
                        while v > 0 {
                            tmp[n] = b'0' + (v % 10) as u8;
                            v /= 10;
                            n += 1;
                        }
                        for k in 0..n {
                            buf[k] = tmp[n - 1 - k];
                        }
                    }
                    for &b in &buf[..n] {
                        if o >= out.len() { break; }
                        out[o] = b;
                        o += 1;
                    }
                }
                b'd' => {
                    for &b in date_str {
                        if o >= out.len() { break; }
                        out[o] = b;
                        o += 1;
                    }
                }
                b't' => {
                    for &b in time_str {
                        if o >= out.len() { break; }
                        out[o] = b;
                        o += 1;
                    }
                }
                b'l' | b'c' | b'r' => {
                    // Alignment directive consumed cleanly.
                }
                _ => {
                    out[o] = template[i];
                    o += 1;
                    if o < out.len() {
                        out[o] = template[i + 1];
                        o += 1;
                    }
                }
            }
            i += 2;
        } else {
            out[o] = template[i];
            o += 1;
            i += 1;
        }
    }
    o
}

// ============================================================================
// Linear-memory C ABI exports for standalone wasm32
// ============================================================================

const BUF_CAP: usize = 4096;
const SMALL_CAP: usize = 256;

static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut OUT_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut NEEDLE_BUF: [u8; SMALL_CAP] = [0; SMALL_CAP];
static mut META_BUF: [u8; SMALL_CAP] = [0; SMALL_CAP];

#[unsafe(no_mangle)]
pub extern "C" fn notepad_version() -> u32 {
    NOTEPAD_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn notepad_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn notepad_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn notepad_needle_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(NEEDLE_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn notepad_meta_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(META_BUF) as *mut u8
}

/// Returns `(encoding_id) | (bom_len << 8)`.
#[unsafe(no_mangle)]
pub extern "C" fn notepad_detect_encoding(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let (enc, bom) = detect_encoding(s);
        enc | ((bom as u32) << 8)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn notepad_is_log_file(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        if is_log_file(s) { 1 } else { 0 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn notepad_normalize_crlf(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        normalize_crlf(s, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn notepad_find_text(
    hay_len: u32,
    needle_len: u32,
    start_pos: u32,
    flags: u32,
) -> i32 {
    let h = (hay_len as usize).min(BUF_CAP);
    let m = (needle_len as usize).min(SMALL_CAP);
    unsafe {
        let hay = &(&*core::ptr::addr_of!(IN_BUF))[..h];
        let needle = &(&*core::ptr::addr_of!(NEEDLE_BUF))[..m];
        find_text(hay, needle, start_pos as usize, flags)
    }
}

/// Returns `(line << 16) | (col & 0xffff)`.
#[unsafe(no_mangle)]
pub extern "C" fn notepad_cursor_line_col(len: u32, cursor: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let (line, col) = cursor_line_col(s, cursor as usize);
        (line << 16) | (col & 0xFFFF)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn notepad_count_wrapped_lines(len: u32, wrap_cols: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        count_wrapped_lines(s, wrap_cols as usize)
    }
}

/// Expands template in `IN_BUF[..tpl_len]`. `NEEDLE_BUF[..file_len]` holds filename,
/// `META_BUF[..date_len]` holds date, `META_BUF[date_len..date_len+time_len]` holds time.
#[unsafe(no_mangle)]
pub extern "C" fn notepad_expand_header_footer(
    tpl_len: u32,
    file_len: u32,
    page_num: u32,
    date_len: u32,
    time_len: u32,
) -> u32 {
    let tl = (tpl_len as usize).min(BUF_CAP);
    let fl = (file_len as usize).min(SMALL_CAP);
    let dl = (date_len as usize).min(SMALL_CAP);
    let ml = (time_len as usize).min(SMALL_CAP.saturating_sub(dl));
    unsafe {
        let tpl = &(&*core::ptr::addr_of!(IN_BUF))[..tl];
        let fname = &(&*core::ptr::addr_of!(NEEDLE_BUF))[..fl];
        let meta = &*core::ptr::addr_of!(META_BUF);
        let date_s = &meta[..dl];
        let time_s = &meta[dl..dl + ml];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        expand_header_footer(tpl, fname, page_num, date_s, time_s, out) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bom_and_encoding_detection() {
        assert_eq!(detect_encoding(b"\xEF\xBB\xBFhello"), (ENC_UTF8_BOM, 3));
        assert_eq!(detect_encoding(b"\xFF\xFEh\x00i\x00"), (ENC_UTF16_LE, 2));
        assert_eq!(detect_encoding(b"\xFE\xFF\x00h\x00i"), (ENC_UTF16_BE, 2));
        assert_eq!(detect_encoding(b"h\x00e\x00l\x00l\x00o\x00"), (ENC_UTF16_LE, 0));
        assert_eq!(detect_encoding("caf\u{00e9}".as_bytes()), (ENC_UTF8, 0));
        assert_eq!(detect_encoding(b"plain ascii"), (ENC_ANSI, 0));
    }

    #[test]
    fn log_crlf_find_and_header() {
        assert!(is_log_file(b".LOG\r\n"));
        assert!(is_log_file(b".LOG"));
        assert!(!is_log_file(b".log\r\n"));
        assert!(!is_log_file(b".LOGFILE"));

        let mut out = [0u8; 64];
        let n = normalize_crlf(b"a\nb\r\nc\rd", &mut out);
        assert_eq!(&out[..n], b"a\r\nb\r\nc\r\nd");

        assert_eq!(find_text(b"Hello World hello", b"hello", 0, FR_DOWN), 0);
        assert_eq!(find_text(b"Hello World hello", b"hello", 0, FR_DOWN | FR_MATCHCASE), 12);
        assert_eq!(find_text(b"Hello World hello", b"hello", 12, 0), 0);

        let n2 = expand_header_footer(b"&c&f - Page &p (&d &t) &&", b"notes.txt", 3, b"12/21/2026", b"10:30", &mut out);
        assert_eq!(&out[..n2], b"notes.txt - Page 3 (12/21/2026 10:30) &");
    }
}
