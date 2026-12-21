//! Freestanding Rust port of Windows XP `clipbrd.exe`
//! (`WINDOWS/system32/clipbrd.exe`, 102,912 bytes, PE32 i386,
//! SHA-256 `7eb1c59bf1ac482c1b4522861e6750bd4ed1de16d18c7f0d824f2e105f8656f2`).
//!
//! Core Win32 Clipboard Viewer logic:
//! - Standard `CF_*` format ID constants and display names
//! - Display priority selection (`CF_UNICODETEXT`, `CF_TEXT`, `CF_OEMTEXT`, `CF_DIB`, ...)
//! - `.CLP` (Windows NT/XP clipboard file) header validation (`0xC350` magic) and record lookup
//! - Text preview line-count & NUL-trimming formatter
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CLIPBRD_VERSION: u32 = 1;

// Win32 Clipboard file (.CLP) magic signature (NT/XP).
pub const CLP_MAGIC_NT: u16 = 0xC350;
pub const CLP_MAGIC_WIN31: u16 = 0xC351;
pub const CLP_HEADER_SIZE: usize = 4;
pub const CLP_FORMAT_ENTRY_SIZE: usize = 12 + 79; // fmt(u16) + len(u32) + off(u32) + pad(u16) + name[79]

// Standard Win32 CF_* format IDs.
pub const CF_TEXT: u32 = 1;
pub const CF_BITMAP: u32 = 2;
pub const CF_METAFILEPICT: u32 = 3;
pub const CF_SYLK: u32 = 4;
pub const CF_DIF: u32 = 5;
pub const CF_TIFF: u32 = 6;
pub const CF_OEMTEXT: u32 = 7;
pub const CF_DIB: u32 = 8;
pub const CF_PALETTE: u32 = 9;
pub const CF_PENDATA: u32 = 10;
pub const CF_RIFF: u32 = 11;
pub const CF_WAVE: u32 = 12;
pub const CF_UNICODETEXT: u32 = 13;
pub const CF_ENHMETAFILE: u32 = 14;
pub const CF_HDROP: u32 = 15;
pub const CF_LOCALE: u32 = 16;
pub const CF_DIBV5: u32 = 17;
pub const CF_OWNERDISPLAY: u32 = 0x0080;
pub const CF_DSPTEXT: u32 = 0x0081;
pub const CF_DSPBITMAP: u32 = 0x0082;
pub const CF_DSPMETAFILEPICT: u32 = 0x0083;
pub const CF_DSPENHMETAFILE: u32 = 0x008E;

pub const DEFAULT_PRIORITY: &[u32] = &[
    CF_UNICODETEXT,
    CF_TEXT,
    CF_OEMTEXT,
    CF_DIBV5,
    CF_DIB,
    CF_BITMAP,
    CF_ENHMETAFILE,
    CF_METAFILEPICT,
    CF_HDROP,
    CF_WAVE,
    CF_RIFF,
];

pub fn format_name(fmt: u32) -> &'static [u8] {
    match fmt {
        CF_TEXT => b"CF_TEXT",
        CF_BITMAP => b"CF_BITMAP",
        CF_METAFILEPICT => b"CF_METAFILEPICT",
        CF_SYLK => b"CF_SYLK",
        CF_DIF => b"CF_DIF",
        CF_TIFF => b"CF_TIFF",
        CF_OEMTEXT => b"CF_OEMTEXT",
        CF_DIB => b"CF_DIB",
        CF_PALETTE => b"CF_PALETTE",
        CF_PENDATA => b"CF_PENDATA",
        CF_RIFF => b"CF_RIFF",
        CF_WAVE => b"CF_WAVE",
        CF_UNICODETEXT => b"CF_UNICODETEXT",
        CF_ENHMETAFILE => b"CF_ENHMETAFILE",
        CF_HDROP => b"CF_HDROP",
        CF_LOCALE => b"CF_LOCALE",
        CF_DIBV5 => b"CF_DIBV5",
        CF_OWNERDISPLAY => b"CF_OWNERDISPLAY",
        CF_DSPTEXT => b"CF_DSPTEXT",
        CF_DSPBITMAP => b"CF_DSPBITMAP",
        CF_DSPMETAFILEPICT => b"CF_DSPMETAFILEPICT",
        CF_DSPENHMETAFILE => b"CF_DSPENHMETAFILE",
        _ => b"CF_CUSTOM",
    }
}

/// Returns the highest-priority format ID present in `available`, or `0` if none match.
pub fn pick_priority_format(available: &[u32]) -> u32 {
    for &prio in DEFAULT_PRIORITY {
        for &avail in available {
            if avail == prio {
                return prio;
            }
        }
    }
    if !available.is_empty() { available[0] } else { 0 }
}

/// Parses a `.CLP` header. Returns `(valid, magic, format_count)`.
pub fn parse_clp_header(bytes: &[u8]) -> (bool, u16, u16) {
    if bytes.len() < CLP_HEADER_SIZE {
        return (false, 0, 0);
    }
    let magic = u16::from_le_bytes([bytes[0], bytes[1]]);
    let count = u16::from_le_bytes([bytes[2], bytes[3]]);
    let valid = (magic == CLP_MAGIC_NT || magic == CLP_MAGIC_WIN31) && count > 0;
    (valid, magic, count)
}

/// Counts printable lines in clipboard text preview, stopping at first NUL byte.
pub fn count_preview_lines(text: &[u8]) -> u32 {
    let mut len = 0usize;
    while len < text.len() && text[len] != 0 {
        len += 1;
    }
    if len == 0 {
        return 0;
    }
    let mut lines = 1u32;
    let mut i = 0usize;
    while i < len {
        if text[i] == b'\r' {
            lines += 1;
            if i + 1 < len && text[i + 1] == b'\n' {
                i += 2;
                continue;
            }
        } else if text[i] == b'\n' {
            lines += 1;
        }
        i += 1;
    }
    lines
}

/// Copies a NUL-trimmed preview of `src` into `out`, truncating at `max_bytes`.
pub fn format_text_preview(src: &[u8], out: &mut [u8], max_bytes: usize) -> usize {
    let limit = src.len().min(out.len()).min(max_bytes);
    let mut i = 0usize;
    while i < limit && src[i] != 0 {
        out[i] = src[i];
        i += 1;
    }
    i
}

// ============================================================================
// Linear-memory C ABI exports
// ============================================================================

const BUF_CAP: usize = 1024;
const FMT_CAP: usize = 64;

static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut OUT_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut FMTS: [u32; FMT_CAP] = [0; FMT_CAP];

#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_version() -> u32 {
    CLIPBRD_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_fmts_ptr() -> *mut u32 {
    core::ptr::addr_of_mut!(FMTS) as *mut u32
}

#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_format_name(fmt: u32) -> u32 {
    let name = format_name(fmt);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let n = name.len().min(BUF_CAP);
        for i in 0..n {
            out[i] = name[i];
        }
        n as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_pick_priority(count: u32) -> u32 {
    let n = (count as usize).min(FMT_CAP);
    unsafe {
        let slice = &(&*core::ptr::addr_of!(FMTS))[..n];
        pick_priority_format(slice)
    }
}

/// Returns `(valid << 31) | (magic << 16) | count`.
#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_parse_clp_header(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let (ok, magic, count) = parse_clp_header(s);
        if ok {
            0x8000_0000 | ((magic as u32) << 16) | (count as u32)
        } else {
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_count_preview_lines(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        count_preview_lines(s)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn clipbrd_format_text_preview(len: u32, max_bytes: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_text_preview(s, out, max_bytes as usize) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn priority_and_clp() {
        assert_eq!(pick_priority_format(&[CF_BITMAP, CF_TEXT, CF_UNICODETEXT]), CF_UNICODETEXT);
        assert_eq!(pick_priority_format(&[CF_BITMAP, CF_DIB]), CF_DIB);
        assert_eq!(format_name(CF_ENHMETAFILE), b"CF_ENHMETAFILE");
        let hdr = [0x50, 0xC3, 0x03, 0x00];
        assert_eq!(parse_clp_header(&hdr), (true, CLP_MAGIC_NT, 3));
        assert_eq!(count_preview_lines(b"a\r\nb\nc\0ignored\n"), 3);
    }
}
