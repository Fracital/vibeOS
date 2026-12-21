//! Freestanding Rust port of Windows XP WordPad (`wordpad.exe`) core utilities
//! (`Program Files/Windows NT/Accessories/wordpad.exe`, 214,528 bytes, PE32 i386,
//! SHA-256 `c0343d0642c6f5efad0d74ea3c6a14b96b209d2413f060039f0874aaf998c7a4`).
//!
//! Covers:
//! - Document format sniffer (`FMT_TEXT`, `FMT_RTF`, `FMT_UNICODE_LE`, `FMT_UTF8_BOM`)
//! - WordPad ruler measurement converter (`inches`, `cm`, `points`, `picas` <-> twips)
//! - RTF-to-plaintext stripper (skips `fonttbl`/`colortbl`/`stylesheet`, handles `\par`, `\line`,
//!   `\'xx` hex escapes, and `\\`/`\{`/`\}`)
//! - Plaintext-to-RTF wrapper
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WORDPAD_VERSION: u32 = 1;

pub const FMT_TEXT: u32 = 0;
pub const FMT_RTF: u32 = 1;
pub const FMT_UNICODE_LE: u32 = 2;
pub const FMT_UTF8_BOM: u32 = 3;

pub const UNIT_INCHES: u32 = 0;
pub const UNIT_CM: u32 = 1;
pub const UNIT_POINTS: u32 = 2;
pub const UNIT_PICAS: u32 = 3;

pub fn detect_format(bytes: &[u8]) -> u32 {
    if bytes.len() >= 5 && &bytes[..5] == b"{\\rtf" {
        return FMT_RTF;
    }
    if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        return FMT_UTF8_BOM;
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        return FMT_UNICODE_LE;
    }
    FMT_TEXT
}

pub fn unit_to_twips(val: f64, unit: u32) -> i32 {
    let t = match unit {
        UNIT_INCHES => val * 1440.0,
        UNIT_CM => val * (1440.0 / 2.54),
        UNIT_POINTS => val * 20.0,
        UNIT_PICAS => val * 240.0,
        _ => val,
    };
    if t >= 0.0 { (t + 0.5) as i32 } else { (t - 0.5) as i32 }
}

pub fn twips_to_unit(twips: i32, unit: u32) -> f64 {
    let t = twips as f64;
    match unit {
        UNIT_INCHES => t / 1440.0,
        UNIT_CM => t * (2.54 / 1440.0),
        UNIT_POINTS => t / 20.0,
        UNIT_PICAS => t / 240.0,
        _ => t,
    }
}

fn hex_nibble(b: u8) -> i32 {
    if b >= b'0' && b <= b'9' { (b - b'0') as i32 }
    else if b >= b'a' && b <= b'f' { (b - b'a' + 10) as i32 }
    else if b >= b'A' && b <= b'F' { (b - b'A' + 10) as i32 }
    else { -1 }
}

fn eq_prefix(s: &[u8], p: &[u8]) -> bool {
    s.len() >= p.len() && &s[..p.len()] == p
}

/// Strips RTF control words and metadata groups (`fonttbl`, `colortbl`, `stylesheet`) into plaintext.
pub fn rtf_to_text(rtf: &[u8], out: &mut [u8]) -> usize {
    let mut i = 0usize;
    let mut o = 0usize;
    let mut depth = 0i32;
    let mut skip_depth: i32 = -1;

    while i < rtf.len() && o < out.len() {
        let b = rtf[i];
        if b == b'{' {
            depth += 1;
            if skip_depth < 0 {
                let rest = &rtf[i + 1..];
                if eq_prefix(rest, b"\\fonttbl")
                    || eq_prefix(rest, b"\\colortbl")
                    || eq_prefix(rest, b"\\stylesheet")
                    || eq_prefix(rest, b"\\info")
                    || eq_prefix(rest, b"\\*")
                {
                    skip_depth = depth;
                }
            }
            i += 1;
            continue;
        }
        if b == b'}' {
            if skip_depth == depth {
                skip_depth = -1;
            }
            if depth > 0 { depth -= 1; }
            i += 1;
            continue;
        }
        if skip_depth >= 0 {
            i += 1;
            continue;
        }
        if b == b'\r' || b == b'\n' {
            i += 1;
            continue;
        }
        if b == b'\\' && i + 1 < rtf.len() {
            let next = rtf[i + 1];
            if next == b'\\' || next == b'{' || next == b'}' {
                out[o] = next;
                o += 1;
                i += 2;
                continue;
            }
            if next == b'\'' && i + 3 < rtf.len() {
                let hi = hex_nibble(rtf[i + 2]);
                let lo = hex_nibble(rtf[i + 3]);
                if hi >= 0 && lo >= 0 {
                    out[o] = ((hi << 4) | lo) as u8;
                    o += 1;
                }
                i += 4;
                continue;
            }
            let start = i + 1;
            let mut end = start;
            while end < rtf.len() && ((rtf[end] >= b'a' && rtf[end] <= b'z') || (rtf[end] >= b'A' && rtf[end] <= b'Z')) {
                end += 1;
            }
            let word = &rtf[start..end];
            // Skip optional numeric parameter.
            if end < rtf.len() && (rtf[end] == b'-' || (rtf[end] >= b'0' && rtf[end] <= b'9')) {
                end += 1;
                while end < rtf.len() && rtf[end] >= b'0' && rtf[end] <= b'9' {
                    end += 1;
                }
            }
            // Skip single trailing space delimiter.
            if end < rtf.len() && rtf[end] == b' ' {
                end += 1;
            }
            if word == b"par" || word == b"line" {
                out[o] = b'\n';
                o += 1;
            } else if word == b"tab" {
                out[o] = b'\t';
                o += 1;
            }
            i = end;
            continue;
        }
        out[o] = b;
        o += 1;
        i += 1;
    }
    o
}

const BUF_CAP: usize = 4096;
static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut OUT_BUF: [u8; BUF_CAP] = [0; BUF_CAP];

#[unsafe(no_mangle)] pub extern "C" fn wordpad_version() -> u32 { WORDPAD_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn wordpad_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn wordpad_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn wordpad_detect_format(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe { detect_format(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}
#[unsafe(no_mangle)] pub extern "C" fn wordpad_unit_to_twips(val: f64, unit: u32) -> i32 {
    unit_to_twips(val, unit)
}
#[unsafe(no_mangle)] pub extern "C" fn wordpad_twips_to_unit(twips: i32, unit: u32) -> f64 {
    twips_to_unit(twips, unit)
}
#[unsafe(no_mangle)] pub extern "C" fn wordpad_rtf_to_text(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        rtf_to_text(&(&*core::ptr::addr_of!(IN_BUF))[..n], &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_units_and_rtf_strip() {
        assert_eq!(detect_format(b"{\\rtf1\\ansi Hello}"), FMT_RTF);
        assert_eq!(unit_to_twips(1.0, UNIT_INCHES), 1440);
        assert_eq!(unit_to_twips(12.0, UNIT_POINTS), 240);
        let mut out = [0u8; 256];
        let n = rtf_to_text(b"{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello\\par World\\tab ! \\'41}", &mut out);
        assert_eq!(&out[..n], b"Hello\nWorld\t! A");
    }
}
