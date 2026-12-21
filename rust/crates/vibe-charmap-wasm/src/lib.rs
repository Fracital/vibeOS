//! Freestanding Rust port of Windows XP `charmap.exe`
//! (`WINDOWS/system32/charmap.exe`, 80,384 bytes, PE32 i386,
//! SHA-256 `113c7c85d7c144dc2967d3652fae81d0bb21ccb784551367f3078a9382edd481`).
//!
//! Derived directly from `charmap.exe` `.text` format strings (`0x1001428..0x1001830`):
//! - 20-column x 10-row character grid mapping (index <-> row/col, pixel hit-test)
//! - Status bar codepoint formatters (`%04X`, `U+%04X: %s`, `U+%04X (0x%2X): %s`, `%s: Alt+0%d`)
//! - RTF clipboard emitter matching exact `.text` templates:
//!   `{\rtf1\ansi\ansicpg%d {\fonttbl{\f0\<family> %s;}}\sectd\pard\plain\f0 ...}`
//!   with font families `froman `, `fswiss `, `fmodern `, `fscript `, `fdecor `, `fnil\fcharset%d `
//!   and Unicode `\u%d` escaping
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CHARMAP_VERSION: u32 = 1;

// Default Windows XP Character Map grid dimensions (20 columns x 10 visible rows).
pub const GRID_COLS: u32 = 20;
pub const GRID_ROWS: u32 = 10;

// RTF font family IDs matching charmap.exe `.text` (`0x100175c..0x10017d8`).
pub const FF_DONTCARE: u32 = 0;
pub const FF_ROMAN: u32 = 1;
pub const FF_SWISS: u32 = 2;
pub const FF_MODERN: u32 = 3;
pub const FF_SCRIPT: u32 = 4;
pub const FF_DECORATIVE: u32 = 5;

const HEX_UPPER: &[u8; 16] = b"0123456789ABCDEF";

/// Maps a visible grid cell `(row, col)` and `scroll_row` to character index.
#[inline]
pub fn grid_cell_to_index(row: u32, col: u32, scroll_row: u32, total_chars: u32) -> i32 {
    if row >= GRID_ROWS || col >= GRID_COLS {
        return -1;
    }
    let idx = (scroll_row.saturating_add(row)).saturating_mul(GRID_COLS).saturating_add(col);
    if idx < total_chars { idx as i32 } else { -1 }
}

/// Maps a pixel coordinate inside the character grid to a character index (or `-1`).
#[inline]
pub fn grid_hit_test(
    x: i32,
    y: i32,
    cell_w: i32,
    cell_h: i32,
    scroll_row: u32,
    total_chars: u32,
) -> i32 {
    if x < 0 || y < 0 || cell_w <= 0 || cell_h <= 0 {
        return -1;
    }
    let col = (x / cell_w) as u32;
    let row = (y / cell_h) as u32;
    grid_cell_to_index(row, col, scroll_row, total_chars)
}

fn push_byte(out: &mut [u8], pos: &mut usize, b: u8) {
    if *pos < out.len() {
        out[*pos] = b;
        *pos += 1;
    }
}

fn push_slice(out: &mut [u8], pos: &mut usize, s: &[u8]) {
    for &b in s {
        push_byte(out, pos, b);
    }
}

fn push_hex4(out: &mut [u8], pos: &mut usize, val: u32) {
    for shift in (0..4).rev() {
        push_byte(out, pos, HEX_UPPER[((val >> (shift * 4)) & 0xF) as usize]);
    }
}

fn push_hex2(out: &mut [u8], pos: &mut usize, val: u32) {
    push_byte(out, pos, HEX_UPPER[((val >> 4) & 0xF) as usize]);
    push_byte(out, pos, HEX_UPPER[(val & 0xF) as usize]);
}

fn push_u32(out: &mut [u8], pos: &mut usize, mut val: u32) {
    let mut tmp = [0u8; 10];
    let mut n = 0usize;
    if val == 0 {
        push_byte(out, pos, b'0');
        return;
    }
    while val > 0 {
        tmp[n] = b'0' + (val % 10) as u8;
        val /= 10;
        n += 1;
    }
    for k in (0..n).rev() {
        push_byte(out, pos, tmp[k]);
    }
}

/// Formats `U+%04X: <name>` (matching `0x1001470`).
pub fn format_unicode_status(codepoint: u32, name: &[u8], out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    push_slice(out, &mut pos, b"U+");
    push_hex4(out, &mut pos, codepoint & 0xFFFF);
    if !name.is_empty() {
        push_slice(out, &mut pos, b": ");
        push_slice(out, &mut pos, name);
    }
    pos
}

/// Formats `U+%04X (0x%02X): <name>` (matching `0x1001488`).
pub fn format_unicode_ansi_status(codepoint: u32, ansi_byte: u32, name: &[u8], out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    push_slice(out, &mut pos, b"U+");
    push_hex4(out, &mut pos, codepoint & 0xFFFF);
    push_slice(out, &mut pos, b" (0x");
    push_hex2(out, &mut pos, ansi_byte & 0xFF);
    push_byte(out, &mut pos, b')');
    if !name.is_empty() {
        push_slice(out, &mut pos, b": ");
        push_slice(out, &mut pos, name);
    }
    pos
}

/// Formats `<label>: Alt+0%d` for Windows-1252 keystroke hint (`0x1001458`).
pub fn format_keystroke_hint(label: &[u8], ansi_code: u32, out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    push_slice(out, &mut pos, label);
    push_slice(out, &mut pos, b": Alt+0");
    push_u32(out, &mut pos, ansi_code & 0xFF);
    pos
}

/// Emits an RTF clipboard snippet matching `charmap.exe`'s `.text` template (`0x1001744..0x1001830`).
pub fn emit_rtf_header_and_char(
    ansicpg: u32,
    family_id: u32,
    charset: u32,
    font_name: &[u8],
    codepoint: u32,
    out: &mut [u8],
) -> usize {
    let mut pos = 0usize;
    push_slice(out, &mut pos, b"{\\rtf1\\ansi\\ansicpg");
    push_u32(out, &mut pos, ansicpg);
    push_slice(out, &mut pos, b" {\\fonttbl{\\f0\\");
    match family_id {
        FF_ROMAN => push_slice(out, &mut pos, b"froman "),
        FF_SWISS => push_slice(out, &mut pos, b"fswiss "),
        FF_MODERN => push_slice(out, &mut pos, b"fmodern "),
        FF_SCRIPT => push_slice(out, &mut pos, b"fscript "),
        FF_DECORATIVE => push_slice(out, &mut pos, b"fdecor "),
        _ => {
            push_slice(out, &mut pos, b"fnil\\fcharset");
            push_u32(out, &mut pos, charset);
            push_byte(out, &mut pos, b' ');
        }
    }
    push_slice(out, &mut pos, font_name);
    push_slice(out, &mut pos, b";}}\\sectd\\pard\\plain\\f0 ");
    if codepoint >= 0x20 && codepoint <= 0x7E && codepoint != b'\\' as u32 && codepoint != b'{' as u32 && codepoint != b'}' as u32 {
        push_byte(out, &mut pos, codepoint as u8);
    } else if codepoint == b'\\' as u32 || codepoint == b'{' as u32 || codepoint == b'}' as u32 {
        push_byte(out, &mut pos, b'\\');
        push_byte(out, &mut pos, codepoint as u8);
    } else {
        // Signed 16-bit \uN notation per RTF spec (charmap.exe 0x1001744).
        let signed = (codepoint as u16) as i16 as i32;
        push_slice(out, &mut pos, b"\\uc0\\u");
        if signed < 0 {
            push_byte(out, &mut pos, b'-');
            push_u32(out, &mut pos, (-signed) as u32);
        } else {
            push_u32(out, &mut pos, signed as u32);
        }
    }
    push_byte(out, &mut pos, b'}');
    pos
}

// ============================================================================
// Linear-memory C ABI exports for standalone wasm32
// ============================================================================

const BUF_CAP: usize = 512;
static mut NAME_BUF: [u8; 256] = [0; 256];
static mut OUT_BUF: [u8; BUF_CAP] = [0; BUF_CAP];

#[unsafe(no_mangle)]
pub extern "C" fn charmap_version() -> u32 {
    CHARMAP_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn charmap_name_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(NAME_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn charmap_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn charmap_grid_cell_to_index(
    row: u32,
    col: u32,
    scroll_row: u32,
    total_chars: u32,
) -> i32 {
    grid_cell_to_index(row, col, scroll_row, total_chars)
}

#[unsafe(no_mangle)]
pub extern "C" fn charmap_grid_hit_test(
    x: i32,
    y: i32,
    cell_w: i32,
    cell_h: i32,
    scroll_row: u32,
    total_chars: u32,
) -> i32 {
    grid_hit_test(x, y, cell_w, cell_h, scroll_row, total_chars)
}

#[unsafe(no_mangle)]
pub extern "C" fn charmap_format_unicode_status(codepoint: u32, name_len: u32) -> u32 {
    let n = (name_len as usize).min(256);
    unsafe {
        let name = &(&*core::ptr::addr_of!(NAME_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_unicode_status(codepoint, name, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn charmap_format_unicode_ansi_status(
    codepoint: u32,
    ansi_byte: u32,
    name_len: u32,
) -> u32 {
    let n = (name_len as usize).min(256);
    unsafe {
        let name = &(&*core::ptr::addr_of!(NAME_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_unicode_ansi_status(codepoint, ansi_byte, name, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn charmap_format_keystroke_hint(label_len: u32, ansi_code: u32) -> u32 {
    let n = (label_len as usize).min(256);
    unsafe {
        let label = &(&*core::ptr::addr_of!(NAME_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_keystroke_hint(label, ansi_code, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn charmap_emit_rtf(
    ansicpg: u32,
    family_id: u32,
    charset: u32,
    font_name_len: u32,
    codepoint: u32,
) -> u32 {
    let n = (font_name_len as usize).min(256);
    unsafe {
        let font = &(&*core::ptr::addr_of!(NAME_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        emit_rtf_header_and_char(ansicpg, family_id, charset, font, codepoint, out) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_and_formatters() {
        assert_eq!(grid_cell_to_index(1, 5, 2, 1000), 65);
        assert_eq!(grid_hit_test(45, 25, 20, 20, 0, 1000), 22);
        let mut out = [0u8; 256];
        let n = format_unicode_status(0x00A9, b"Copyright Sign", &mut out);
        assert_eq!(&out[..n], b"U+00A9: Copyright Sign");
        let n2 = format_keystroke_hint(b"Keystroke", 169, &mut out);
        assert_eq!(&out[..n2], b"Keystroke: Alt+0169");
        let n3 = emit_rtf_header_and_char(1252, FF_SWISS, 0, b"Arial", 0x00A9, &mut out);
        assert_eq!(
            &out[..n3],
            br"{\rtf1\ansi\ansicpg1252 {\fonttbl{\f0\fswiss Arial;}}\sectd\pard\plain\f0 \uc0\u169}"
        );
    }
}
