//! Freestanding Rust port of Windows XP `regedit.exe`
//! (`WINDOWS/regedit.exe`, 146,432 bytes, PE32 i386,
//! SHA-256 `97535e75ca6a77e6bcb81216b0fb383024709539727fd656df6afd33a50cad04`).
//!
//! Derived directly from `regedit.exe` `.text` strings (`0x1001a18..0x1001ff8`):
//! - `.reg` header detection (`REGEDIT4`, `Windows Registry Editor Version 5.00`)
//! - Hive root canonicalization & short aliases (`HKEY_CLASSES_ROOT`/`HKCR`,
//!   `HKEY_CURRENT_USER`/`HKCU`, `HKEY_LOCAL_MACHINE`/`HKLM`, `HKEY_USERS`/`HKU`,
//!   `HKEY_CURRENT_CONFIG`/`HKCC`, `HKEY_DYN_DATA`/`HKDD`)
//! - Exact `REG_*` value type names (`REG_NONE` .. `REG_QWORD`)
//! - Exact hex dump line formatter matching `0x1001c98`:
//!   `%08x   %02x %02x %02x %02x %02x %02x %02x %02x - %02x %02x %02x %02x %02x %02x %02x %02x  %c...%c`
//! - `dword:XXXXXXXX` hex parser matching `0x1001aac` / `0x1001abc`
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const REGEDIT_VERSION: u32 = 1;

// .reg file format versions.
pub const REG_FMT_UNKNOWN: u32 = 0;
pub const REG_FMT_REGEDIT4: u32 = 4;
pub const REG_FMT_VERSION5: u32 = 5;

// Registry root hive IDs.
pub const HIVE_UNKNOWN: u32 = 0;
pub const HIVE_HKCR: u32 = 1;
pub const HIVE_HKCU: u32 = 2;
pub const HIVE_HKLM: u32 = 3;
pub const HIVE_HKU: u32 = 4;
pub const HIVE_HKCC: u32 = 5;
pub const HIVE_HKDD: u32 = 6;

// Win32 REG_* value types (from regedit.exe `.text` 0x1001e54..0x1001fbc).
pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_DWORD_BIG_ENDIAN: u32 = 5;
pub const REG_LINK: u32 = 6;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_RESOURCE_LIST: u32 = 8;
pub const REG_FULL_RESOURCE_DESCRIPTOR: u32 = 9;
pub const REG_RESOURCE_REQUIREMENTS_LIST: u32 = 10;
pub const REG_QWORD: u32 = 11;

const HEX_LOWER: &[u8; 16] = b"0123456789abcdef";

#[inline]
fn ascii_upper(b: u8) -> u8 {
    if b >= b'a' && b <= b'z' { b - 32 } else { b }
}

fn eq_ascii_icase(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        if ascii_upper(a[i]) != ascii_upper(b[i]) {
            return false;
        }
    }
    true
}

fn starts_with_ascii_icase(hay: &[u8], prefix: &[u8]) -> bool {
    if hay.len() < prefix.len() {
        return false;
    }
    eq_ascii_icase(&hay[..prefix.len()], prefix)
}

/// Detects `.reg` header format (`REG_FMT_REGEDIT4`, `REG_FMT_VERSION5`, or `REG_FMT_UNKNOWN`).
pub fn detect_reg_format(header: &[u8]) -> u32 {
    let mut s = header;
    while !s.is_empty() && (s[0] == b' ' || s[0] == b'\t' || s[0] == b'\r' || s[0] == b'\n') {
        s = &s[1..];
    }
    if starts_with_ascii_icase(s, b"Windows Registry Editor Version 5.00") {
        return REG_FMT_VERSION5;
    }
    if starts_with_ascii_icase(s, b"REGEDIT4") {
        return REG_FMT_REGEDIT4;
    }
    REG_FMT_UNKNOWN
}

/// Parses the root hive prefix of a registry path (e.g. `"HKLM\\Software"` -> `HIVE_HKLM`).
pub fn parse_hive_root(path: &[u8]) -> u32 {
    let mut end = path.len();
    for i in 0..path.len() {
        if path[i] == b'\\' {
            end = i;
            break;
        }
    }
    let root = &path[..end];
    if eq_ascii_icase(root, b"HKEY_CLASSES_ROOT") || eq_ascii_icase(root, b"HKCR") {
        HIVE_HKCR
    } else if eq_ascii_icase(root, b"HKEY_CURRENT_USER") || eq_ascii_icase(root, b"HKCU") {
        HIVE_HKCU
    } else if eq_ascii_icase(root, b"HKEY_LOCAL_MACHINE") || eq_ascii_icase(root, b"HKLM") {
        HIVE_HKLM
    } else if eq_ascii_icase(root, b"HKEY_USERS") || eq_ascii_icase(root, b"HKU") {
        HIVE_HKU
    } else if eq_ascii_icase(root, b"HKEY_CURRENT_CONFIG") || eq_ascii_icase(root, b"HKCC") {
        HIVE_HKCC
    } else if eq_ascii_icase(root, b"HKEY_DYN_DATA") || eq_ascii_icase(root, b"HKDD") {
        HIVE_HKDD
    } else {
        HIVE_UNKNOWN
    }
}

/// Returns the exact Win32 `REG_*` type name from `regedit.exe` `.text`.
pub fn reg_type_name(reg_type: u32) -> &'static [u8] {
    match reg_type {
        REG_NONE => b"REG_NONE",
        REG_SZ => b"REG_SZ",
        REG_EXPAND_SZ => b"REG_EXPAND_SZ",
        REG_BINARY => b"REG_BINARY",
        REG_DWORD => b"REG_DWORD",
        REG_DWORD_BIG_ENDIAN => b"REG_DWORD_BIG_ENDIAN",
        REG_LINK => b"REG_LINK",
        REG_MULTI_SZ => b"REG_MULTI_SZ",
        REG_RESOURCE_LIST => b"REG_RESOURCE_LIST",
        REG_FULL_RESOURCE_DESCRIPTOR => b"REG_FULL_RESOURCE_DESCRIPTOR",
        REG_RESOURCE_REQUIREMENTS_LIST => b"REG_RESOURCE_REQUIREMENTS_LIST",
        REG_QWORD => b"REG_QWORD",
        _ => b"REG_UNKNOWN",
    }
}

/// Parses a `dword:XXXXXXXX` value (up to 8 hex digits). Returns `(ok, value)`.
pub fn parse_dword_value(s: &[u8]) -> (bool, u32) {
    if !starts_with_ascii_icase(s, b"dword:") {
        return (false, 0);
    }
    let hex = &s[6..];
    if hex.is_empty() || hex.len() > 8 {
        return (false, 0);
    }
    let mut val = 0u32;
    for &b in hex {
        let d = if b >= b'0' && b <= b'9' {
            (b - b'0') as u32
        } else if b >= b'a' && b <= b'f' {
            (b - b'a' + 10) as u32
        } else if b >= b'A' && b <= b'F' {
            (b - b'A' + 10) as u32
        } else {
            return (false, 0);
        };
        val = (val << 4) | d;
    }
    (true, val)
}

/// Formats up to 16 bytes using `regedit.exe`'s exact hex dump line format (`0x1001c98`):
/// `%08x   %02x %02x %02x %02x %02x %02x %02x %02x - %02x %02x %02x %02x %02x %02x %02x %02x  <ascii>`
pub fn format_hex_dump_line(offset: u32, data: &[u8], out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    let push = |out: &mut [u8], pos: &mut usize, b: u8| {
        if *pos < out.len() {
            out[*pos] = b;
            *pos += 1;
        }
    };

    // %08x
    for shift in (0..8).rev() {
        let nib = ((offset >> (shift * 4)) & 0xF) as usize;
        push(out, &mut pos, HEX_LOWER[nib]);
    }
    push(out, &mut pos, b' ');
    push(out, &mut pos, b' ');
    push(out, &mut pos, b' ');

    let n = data.len().min(16);
    for i in 0..16 {
        if i == 8 {
            push(out, &mut pos, b'-');
            push(out, &mut pos, b' ');
        }
        if i < n {
            let b = data[i];
            push(out, &mut pos, HEX_LOWER[(b >> 4) as usize]);
            push(out, &mut pos, HEX_LOWER[(b & 0xF) as usize]);
            push(out, &mut pos, b' ');
        } else {
            push(out, &mut pos, b' ');
            push(out, &mut pos, b' ');
            push(out, &mut pos, b' ');
        }
    }
    push(out, &mut pos, b' ');

    for i in 0..n {
        let b = data[i];
        let ch = if (0x20..=0x7E).contains(&b) { b } else { b'.' };
        push(out, &mut pos, ch);
    }
    pos
}

/// Parses a comma-separated hex byte list (`hex:` payload) into `out`.
/// Returns number of decoded bytes written.
pub fn parse_hex_bytes(src: &[u8], out: &mut [u8]) -> usize {
    let mut i = 0usize;
    let mut o = 0usize;
    let hex_val = |b: u8| -> i32 {
        if b >= b'0' && b <= b'9' { (b - b'0') as i32 }
        else if b >= b'a' && b <= b'f' { (b - b'a' + 10) as i32 }
        else if b >= b'A' && b <= b'F' { (b - b'A' + 10) as i32 }
        else { -1 }
    };
    while i < src.len() && o < out.len() {
        let b = src[i];
        if b == b',' || b == b' ' || b == b'\t' || b == b'\r' || b == b'\n' || b == b'\\' {
            i += 1;
            continue;
        }
        let hi = hex_val(b);
        if hi < 0 || i + 1 >= src.len() {
            break;
        }
        let lo = hex_val(src[i + 1]);
        if lo < 0 {
            break;
        }
        out[o] = ((hi << 4) | lo) as u8;
        o += 1;
        i += 2;
    }
    o
}

// ============================================================================
// Linear-memory C ABI exports for standalone wasm32
// ============================================================================

const BUF_CAP: usize = 1024;
static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut OUT_BUF: [u8; BUF_CAP] = [0; BUF_CAP];

#[unsafe(no_mangle)]
pub extern "C" fn regedit_version() -> u32 {
    REGEDIT_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn regedit_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn regedit_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn regedit_detect_format(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        detect_reg_format(s)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn regedit_parse_hive_root(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        parse_hive_root(s)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn regedit_type_name(reg_type: u32) -> u32 {
    let name = reg_type_name(reg_type);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let n = name.len().min(BUF_CAP);
        for i in 0..n {
            out[i] = name[i];
        }
        n as u32
    }
}

/// Returns value in `out_ptr` (4 bytes LE) or returns `1` on success / `0` on error.
/// Direct helper returns `u64`: `(ok << 32) | value`.
#[unsafe(no_mangle)]
pub extern "C" fn regedit_parse_dword(len: u32) -> u64 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let (ok, val) = parse_dword_value(s);
        if ok { (1u64 << 32) | (val as u64) } else { 0 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn regedit_format_hex_dump_line(offset: u32, len: u32) -> u32 {
    let n = (len as usize).min(16);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_hex_dump_line(offset, s, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn regedit_parse_hex_bytes(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        parse_hex_bytes(s, out) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_hives_and_hex() {
        assert_eq!(detect_reg_format(b"REGEDIT4\r\n"), REG_FMT_REGEDIT4);
        assert_eq!(detect_reg_format(b"Windows Registry Editor Version 5.00\r\n"), REG_FMT_VERSION5);
        assert_eq!(parse_hive_root(b"HKEY_LOCAL_MACHINE\\SOFTWARE"), HIVE_HKLM);
        assert_eq!(parse_hive_root(b"HKCU\\Control Panel"), HIVE_HKCU);
        assert_eq!(parse_dword_value(b"dword:000000ff"), (true, 255));
        assert_eq!(reg_type_name(REG_MULTI_SZ), b"REG_MULTI_SZ");

        let mut out = [0u8; 128];
        let data: [u8; 16] = [
            0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x20, 0x58, 0x50,
            0x00, 0x01, 0x02, 0x7f, 0x41, 0x42, 0x43, 0x44,
        ];
        let n = format_hex_dump_line(0x10, &data, &mut out);
        assert_eq!(
            &out[..n],
            b"00000010   48 65 6c 6c 6f 20 58 50 - 00 01 02 7f 41 42 43 44  Hello XP....ABCD"
        );
    }
}
