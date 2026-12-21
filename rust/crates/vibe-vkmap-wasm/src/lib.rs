//! Freestanding Rust port of the US-QWERTY Win32 keyboard mapping subset
//! from `src/nt/x86hle/win32Hle.ts` (`US_QWERTY_KEYS`, `US_EXTENDED_SCAN_NAMES`,
//! `mapVirtualKeyUs`, `translateVkToUsChar`, and `GetKeyNameText` lookup).
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and
//! zero heap allocations.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const VKMAP_WASM_VERSION: u32 = 1;

#[derive(Copy, Clone)]
struct UsKeyEntry {
    scan: u8,
    vk: u8,
    unshifted: Option<u8>,
    shifted: Option<u8>,
    name: &'static str,
}

const US_QWERTY_KEYS: &[UsKeyEntry] = &[
    UsKeyEntry { scan: 0x01, vk: 0x1b, unshifted: Some(0x1b), shifted: Some(0x1b), name: "Esc" },
    UsKeyEntry { scan: 0x02, vk: 0x31, unshifted: Some(b'1'), shifted: Some(b'!'), name: "1" },
    UsKeyEntry { scan: 0x03, vk: 0x32, unshifted: Some(b'2'), shifted: Some(b'@'), name: "2" },
    UsKeyEntry { scan: 0x04, vk: 0x33, unshifted: Some(b'3'), shifted: Some(b'#'), name: "3" },
    UsKeyEntry { scan: 0x05, vk: 0x34, unshifted: Some(b'4'), shifted: Some(b'$'), name: "4" },
    UsKeyEntry { scan: 0x06, vk: 0x35, unshifted: Some(b'5'), shifted: Some(b'%'), name: "5" },
    UsKeyEntry { scan: 0x07, vk: 0x36, unshifted: Some(b'6'), shifted: Some(b'^'), name: "6" },
    UsKeyEntry { scan: 0x08, vk: 0x37, unshifted: Some(b'7'), shifted: Some(b'&'), name: "7" },
    UsKeyEntry { scan: 0x09, vk: 0x38, unshifted: Some(b'8'), shifted: Some(b'*'), name: "8" },
    UsKeyEntry { scan: 0x0a, vk: 0x39, unshifted: Some(b'9'), shifted: Some(b'('), name: "9" },
    UsKeyEntry { scan: 0x0b, vk: 0x30, unshifted: Some(b'0'), shifted: Some(b')'), name: "0" },
    UsKeyEntry { scan: 0x0c, vk: 0xbd, unshifted: Some(b'-'), shifted: Some(b'_'), name: "-" },
    UsKeyEntry { scan: 0x0d, vk: 0xbb, unshifted: Some(b'='), shifted: Some(b'+'), name: "=" },
    UsKeyEntry { scan: 0x0e, vk: 0x08, unshifted: Some(0x08), shifted: Some(0x08), name: "Backspace" },
    UsKeyEntry { scan: 0x0f, vk: 0x09, unshifted: Some(b'\t'), shifted: Some(b'\t'), name: "Tab" },
    UsKeyEntry { scan: 0x10, vk: 0x51, unshifted: Some(b'q'), shifted: Some(b'Q'), name: "Q" },
    UsKeyEntry { scan: 0x11, vk: 0x57, unshifted: Some(b'w'), shifted: Some(b'W'), name: "W" },
    UsKeyEntry { scan: 0x12, vk: 0x45, unshifted: Some(b'e'), shifted: Some(b'E'), name: "E" },
    UsKeyEntry { scan: 0x13, vk: 0x52, unshifted: Some(b'r'), shifted: Some(b'R'), name: "R" },
    UsKeyEntry { scan: 0x14, vk: 0x54, unshifted: Some(b't'), shifted: Some(b'T'), name: "T" },
    UsKeyEntry { scan: 0x15, vk: 0x59, unshifted: Some(b'y'), shifted: Some(b'Y'), name: "Y" },
    UsKeyEntry { scan: 0x16, vk: 0x55, unshifted: Some(b'u'), shifted: Some(b'U'), name: "U" },
    UsKeyEntry { scan: 0x17, vk: 0x49, unshifted: Some(b'i'), shifted: Some(b'I'), name: "I" },
    UsKeyEntry { scan: 0x18, vk: 0x4f, unshifted: Some(b'o'), shifted: Some(b'O'), name: "O" },
    UsKeyEntry { scan: 0x19, vk: 0x50, unshifted: Some(b'p'), shifted: Some(b'P'), name: "P" },
    UsKeyEntry { scan: 0x1a, vk: 0xdb, unshifted: Some(b'['), shifted: Some(b'{'), name: "[" },
    UsKeyEntry { scan: 0x1b, vk: 0xdd, unshifted: Some(b']'), shifted: Some(b'}'), name: "]" },
    UsKeyEntry { scan: 0x1c, vk: 0x0d, unshifted: Some(b'\r'), shifted: Some(b'\r'), name: "Enter" },
    UsKeyEntry { scan: 0x1d, vk: 0x11, unshifted: None, shifted: None, name: "Ctrl" },
    UsKeyEntry { scan: 0x1e, vk: 0x41, unshifted: Some(b'a'), shifted: Some(b'A'), name: "A" },
    UsKeyEntry { scan: 0x1f, vk: 0x53, unshifted: Some(b's'), shifted: Some(b'S'), name: "S" },
    UsKeyEntry { scan: 0x20, vk: 0x44, unshifted: Some(b'd'), shifted: Some(b'D'), name: "D" },
    UsKeyEntry { scan: 0x21, vk: 0x46, unshifted: Some(b'f'), shifted: Some(b'F'), name: "F" },
    UsKeyEntry { scan: 0x22, vk: 0x47, unshifted: Some(b'g'), shifted: Some(b'G'), name: "G" },
    UsKeyEntry { scan: 0x23, vk: 0x48, unshifted: Some(b'h'), shifted: Some(b'H'), name: "H" },
    UsKeyEntry { scan: 0x24, vk: 0x4a, unshifted: Some(b'j'), shifted: Some(b'J'), name: "J" },
    UsKeyEntry { scan: 0x25, vk: 0x4b, unshifted: Some(b'k'), shifted: Some(b'K'), name: "K" },
    UsKeyEntry { scan: 0x26, vk: 0x4c, unshifted: Some(b'l'), shifted: Some(b'L'), name: "L" },
    UsKeyEntry { scan: 0x27, vk: 0xba, unshifted: Some(b';'), shifted: Some(b':'), name: ";" },
    UsKeyEntry { scan: 0x28, vk: 0xde, unshifted: Some(b'\''), shifted: Some(b'"'), name: "'" },
    UsKeyEntry { scan: 0x29, vk: 0xc0, unshifted: Some(b'`'), shifted: Some(b'~'), name: "`" },
    UsKeyEntry { scan: 0x2a, vk: 0x10, unshifted: None, shifted: None, name: "Shift" },
    UsKeyEntry { scan: 0x2b, vk: 0xdc, unshifted: Some(b'\\'), shifted: Some(b'|'), name: "\\" },
    UsKeyEntry { scan: 0x2c, vk: 0x5a, unshifted: Some(b'z'), shifted: Some(b'Z'), name: "Z" },
    UsKeyEntry { scan: 0x2d, vk: 0x58, unshifted: Some(b'x'), shifted: Some(b'X'), name: "X" },
    UsKeyEntry { scan: 0x2e, vk: 0x43, unshifted: Some(b'c'), shifted: Some(b'C'), name: "C" },
    UsKeyEntry { scan: 0x2f, vk: 0x56, unshifted: Some(b'v'), shifted: Some(b'V'), name: "V" },
    UsKeyEntry { scan: 0x30, vk: 0x42, unshifted: Some(b'b'), shifted: Some(b'B'), name: "B" },
    UsKeyEntry { scan: 0x31, vk: 0x4e, unshifted: Some(b'n'), shifted: Some(b'N'), name: "N" },
    UsKeyEntry { scan: 0x32, vk: 0x4d, unshifted: Some(b'm'), shifted: Some(b'M'), name: "M" },
    UsKeyEntry { scan: 0x33, vk: 0xbc, unshifted: Some(b','), shifted: Some(b'<'), name: "," },
    UsKeyEntry { scan: 0x34, vk: 0xbe, unshifted: Some(b'.'), shifted: Some(b'>'), name: "." },
    UsKeyEntry { scan: 0x35, vk: 0xbf, unshifted: Some(b'/'), shifted: Some(b'?'), name: "/" },
    UsKeyEntry { scan: 0x36, vk: 0xa1, unshifted: None, shifted: None, name: "Right Shift" },
    UsKeyEntry { scan: 0x37, vk: 0x6a, unshifted: Some(b'*'), shifted: Some(b'*'), name: "Num *" },
    UsKeyEntry { scan: 0x38, vk: 0x12, unshifted: None, shifted: None, name: "Alt" },
    UsKeyEntry { scan: 0x39, vk: 0x20, unshifted: Some(b' '), shifted: Some(b' '), name: "Space" },
    UsKeyEntry { scan: 0x3a, vk: 0x14, unshifted: None, shifted: None, name: "Caps Lock" },
    UsKeyEntry { scan: 0x3b, vk: 0x70, unshifted: None, shifted: None, name: "F1" },
    UsKeyEntry { scan: 0x3c, vk: 0x71, unshifted: None, shifted: None, name: "F2" },
    UsKeyEntry { scan: 0x3d, vk: 0x72, unshifted: None, shifted: None, name: "F3" },
    UsKeyEntry { scan: 0x3e, vk: 0x73, unshifted: None, shifted: None, name: "F4" },
    UsKeyEntry { scan: 0x3f, vk: 0x74, unshifted: None, shifted: None, name: "F5" },
    UsKeyEntry { scan: 0x40, vk: 0x75, unshifted: None, shifted: None, name: "F6" },
    UsKeyEntry { scan: 0x41, vk: 0x76, unshifted: None, shifted: None, name: "F7" },
    UsKeyEntry { scan: 0x42, vk: 0x77, unshifted: None, shifted: None, name: "F8" },
    UsKeyEntry { scan: 0x43, vk: 0x78, unshifted: None, shifted: None, name: "F9" },
    UsKeyEntry { scan: 0x44, vk: 0x79, unshifted: None, shifted: None, name: "F10" },
    UsKeyEntry { scan: 0x45, vk: 0x90, unshifted: None, shifted: None, name: "Num Lock" },
    UsKeyEntry { scan: 0x46, vk: 0x91, unshifted: None, shifted: None, name: "Scroll Lock" },
    UsKeyEntry { scan: 0x47, vk: 0x67, unshifted: Some(b'7'), shifted: Some(b'7'), name: "Num 7" },
    UsKeyEntry { scan: 0x48, vk: 0x68, unshifted: Some(b'8'), shifted: Some(b'8'), name: "Num 8" },
    UsKeyEntry { scan: 0x49, vk: 0x69, unshifted: Some(b'9'), shifted: Some(b'9'), name: "Num 9" },
    UsKeyEntry { scan: 0x4a, vk: 0x6d, unshifted: Some(b'-'), shifted: Some(b'-'), name: "Num -" },
    UsKeyEntry { scan: 0x4b, vk: 0x64, unshifted: Some(b'4'), shifted: Some(b'4'), name: "Num 4" },
    UsKeyEntry { scan: 0x4c, vk: 0x65, unshifted: Some(b'5'), shifted: Some(b'5'), name: "Num 5" },
    UsKeyEntry { scan: 0x4d, vk: 0x66, unshifted: Some(b'6'), shifted: Some(b'6'), name: "Num 6" },
    UsKeyEntry { scan: 0x4e, vk: 0x6b, unshifted: Some(b'+'), shifted: Some(b'+'), name: "Num +" },
    UsKeyEntry { scan: 0x4f, vk: 0x61, unshifted: Some(b'1'), shifted: Some(b'1'), name: "Num 1" },
    UsKeyEntry { scan: 0x50, vk: 0x62, unshifted: Some(b'2'), shifted: Some(b'2'), name: "Num 2" },
    UsKeyEntry { scan: 0x51, vk: 0x63, unshifted: Some(b'3'), shifted: Some(b'3'), name: "Num 3" },
    UsKeyEntry { scan: 0x52, vk: 0x60, unshifted: Some(b'0'), shifted: Some(b'0'), name: "Num 0" },
    UsKeyEntry { scan: 0x53, vk: 0x6e, unshifted: Some(b'.'), shifted: Some(b'.'), name: "Num Del" },
    UsKeyEntry { scan: 0x56, vk: 0xe2, unshifted: Some(b'\\'), shifted: Some(b'|'), name: "\\" },
    UsKeyEntry { scan: 0x57, vk: 0x7a, unshifted: None, shifted: None, name: "F11" },
    UsKeyEntry { scan: 0x58, vk: 0x7b, unshifted: None, shifted: None, name: "F12" },
];

#[inline]
fn extended_scan_name(scan: u32) -> Option<&'static str> {
    match scan {
        0x1c => Some("Num Enter"),
        0x1d => Some("Right Ctrl"),
        0x35 => Some("Num /"),
        0x37 => Some("Prnt Scrn"),
        0x38 => Some("Right Alt"),
        0x47 => Some("Home"),
        0x48 => Some("Up"),
        0x49 => Some("Page Up"),
        0x4b => Some("Left"),
        0x4d => Some("Right"),
        0x4f => Some("End"),
        0x50 => Some("Down"),
        0x51 => Some("Page Down"),
        0x52 => Some("Insert"),
        0x53 => Some("Delete"),
        0x5b => Some("Left Windows"),
        0x5c => Some("Right Windows"),
        0x5d => Some("Application"),
        _ => None,
    }
}

#[inline]
fn entry_by_scan(scan: u32) -> Option<&'static UsKeyEntry> {
    if scan > 0xff {
        return None;
    }
    let s = scan as u8;
    let mut i = 0;
    while i < US_QWERTY_KEYS.len() {
        if US_QWERTY_KEYS[i].scan == s {
            return Some(&US_QWERTY_KEYS[i]);
        }
        i += 1;
    }
    None
}

#[inline]
fn entry_by_vk(vk: u32) -> Option<&'static UsKeyEntry> {
    if vk > 0xff {
        return None;
    }
    let v = vk as u8;
    let mut i = 0;
    while i < US_QWERTY_KEYS.len() {
        if US_QWERTY_KEYS[i].vk == v {
            return Some(&US_QWERTY_KEYS[i]);
        }
        i += 1;
    }
    None
}

pub fn map_virtual_key_us(u_code: u32, u_map_type: u32) -> u32 {
    let code = u_code & 0xffff;
    match u_map_type {
        0 | 4 => {
            // MAPVK_VK_TO_VSC / MAPVK_VK_TO_VSC_EX
            if code == 0xa0 {
                return 0x2a; // VK_LSHIFT
            }
            if code == 0xa1 {
                return 0x36; // VK_RSHIFT
            }
            if code == 0xa2 {
                return 0x1d; // VK_LCONTROL
            }
            if code == 0xa3 {
                return if u_map_type == 4 { 0xe01d } else { 0x1d }; // VK_RCONTROL
            }
            if code == 0xa4 {
                return 0x38; // VK_LMENU
            }
            if code == 0xa5 {
                return if u_map_type == 4 { 0xe038 } else { 0x38 }; // VK_RMENU
            }
            if code == 0x6f {
                return if u_map_type == 4 { 0xe035 } else { 0x35 }; // VK_DIVIDE
            }
            entry_by_vk(code).map_or(0, |e| e.scan as u32)
        }
        1 | 3 => {
            // MAPVK_VSC_TO_VK / MAPVK_VSC_TO_VK_EX
            let scan = code & 0xff;
            let is_ext = (code & 0xff00) == 0xe000;
            if is_ext {
                return match scan {
                    0x1d => if u_map_type == 3 { 0xa3 } else { 0x11 },
                    0x38 => if u_map_type == 3 { 0xa5 } else { 0x12 },
                    0x35 => 0x6f, // VK_DIVIDE
                    0x1c => 0x0d, // VK_RETURN
                    0x47 => 0x24, // VK_HOME
                    0x48 => 0x26, // VK_UP
                    0x49 => 0x21, // VK_PRIOR
                    0x4b => 0x25, // VK_LEFT
                    0x4d => 0x27, // VK_RIGHT
                    0x4f => 0x23, // VK_END
                    0x50 => 0x28, // VK_DOWN
                    0x51 => 0x22, // VK_NEXT
                    0x52 => 0x2d, // VK_INSERT
                    0x53 => 0x2e, // VK_DELETE
                    0x5b => 0x5b, // VK_LWIN
                    0x5c => 0x5c, // VK_RWIN
                    0x5d => 0x5d, // VK_APPS
                    _ => 0,
                };
            }
            if u_map_type == 3 {
                if scan == 0x2a {
                    return 0xa0; // VK_LSHIFT
                }
                if scan == 0x36 {
                    return 0xa1; // VK_RSHIFT
                }
                if scan == 0x1d {
                    return 0xa2; // VK_LCONTROL
                }
                if scan == 0x38 {
                    return 0xa4; // VK_LMENU
                }
            } else if scan == 0x36 {
                return 0x10; // VK_SHIFT
            }
            entry_by_scan(scan).map_or(0, |e| e.vk as u32)
        }
        2 => {
            // MAPVK_VK_TO_CHAR
            if let Some(entry) = entry_by_vk(code) {
                if let Some(ch) = entry.unshifted {
                    // Match JS truthy check: every unshifted byte in the table is non-zero.
                    if ch >= b'a' && ch <= b'z' {
                        return (ch - 32) as u32;
                    }
                    return ch as u32;
                }
            }
            if code == 0x6f {
                return b'/' as u32; // VK_DIVIDE
            }
            0
        }
        _ => 0,
    }
}

pub fn translate_vk_to_us_char(vk: u32, shift_down: bool, caps_on: bool) -> Option<u8> {
    if vk == 0x6f {
        return Some(b'/'); // VK_DIVIDE
    }
    let entry = entry_by_vk(vk)?;
    let unshifted = entry.unshifted?;
    let is_alpha = (0x41..=0x5a).contains(&vk);
    let use_shift = if is_alpha {
        shift_down != caps_on
    } else {
        shift_down
    };
    if use_shift {
        Some(entry.shifted.unwrap_or(unshifted))
    } else {
        Some(unshifted)
    }
}

pub fn key_name_for_scan(scan: u32, is_ext: bool) -> &'static str {
    if is_ext {
        if let Some(name) = extended_scan_name(scan) {
            return name;
        }
    }
    entry_by_scan(scan).map_or("", |e| e.name)
}

const KEY_NAME_BUF_CAP: usize = 32;
static mut KEY_NAME_BUF: [u8; KEY_NAME_BUF_CAP] = [0; KEY_NAME_BUF_CAP];

#[unsafe(no_mangle)]
pub extern "C" fn vkmap_get_version() -> u32 {
    VKMAP_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn vkmap_map_virtual_key_us(u_code: u32, u_map_type: u32) -> u32 {
    map_virtual_key_us(u_code, u_map_type)
}

#[unsafe(no_mangle)]
pub extern "C" fn vkmap_translate_vk_to_us_char(vk: u32, shift_down: u32, caps_on: u32) -> i32 {
    match translate_vk_to_us_char(vk, shift_down != 0, caps_on != 0) {
        Some(ch) => ch as i32,
        None => -1,
    }
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn vkmap_get_key_name(scan: u32, is_ext: u32) -> u32 {
    let bytes = key_name_for_scan(scan, is_ext != 0).as_bytes();
    let len = core::cmp::min(bytes.len(), KEY_NAME_BUF_CAP);
    unsafe {
        KEY_NAME_BUF[..len].copy_from_slice(&bytes[..len]);
    }
    len as u32
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn vkmap_key_name_ptr() -> *const u8 {
    unsafe { KEY_NAME_BUF.as_ptr() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn map_vk_to_vsc_and_ex() {
        assert_eq!(map_virtual_key_us(0xa0, 0), 0x2a);
        assert_eq!(map_virtual_key_us(0xa1, 0), 0x36);
        assert_eq!(map_virtual_key_us(0xa2, 0), 0x1d);
        assert_eq!(map_virtual_key_us(0xa3, 0), 0x1d);
        assert_eq!(map_virtual_key_us(0xa3, 4), 0xe01d);
        assert_eq!(map_virtual_key_us(0xa4, 0), 0x38);
        assert_eq!(map_virtual_key_us(0xa5, 0), 0x38);
        assert_eq!(map_virtual_key_us(0xa5, 4), 0xe038);
        assert_eq!(map_virtual_key_us(0x6f, 0), 0x35);
        assert_eq!(map_virtual_key_us(0x6f, 4), 0xe035);
        assert_eq!(map_virtual_key_us(0x41, 0), 0x1e);
        assert_eq!(map_virtual_key_us(0x0001_0041, 0), 0x1e);
        assert_eq!(map_virtual_key_us(0xff, 0), 0);
    }

    #[test]
    fn map_vsc_to_vk_and_ex() {
        assert_eq!(map_virtual_key_us(0xe01d, 1), 0x11);
        assert_eq!(map_virtual_key_us(0xe01d, 3), 0xa3);
        assert_eq!(map_virtual_key_us(0xe038, 1), 0x12);
        assert_eq!(map_virtual_key_us(0xe038, 3), 0xa5);
        assert_eq!(map_virtual_key_us(0xe035, 1), 0x6f);
        assert_eq!(map_virtual_key_us(0xe048, 1), 0x26);
        assert_eq!(map_virtual_key_us(0xe0ff, 1), 0);
        assert_eq!(map_virtual_key_us(0x2a, 3), 0xa0);
        assert_eq!(map_virtual_key_us(0x36, 3), 0xa1);
        assert_eq!(map_virtual_key_us(0x36, 1), 0x10);
        assert_eq!(map_virtual_key_us(0x1d, 3), 0xa2);
        assert_eq!(map_virtual_key_us(0x38, 3), 0xa4);
        assert_eq!(map_virtual_key_us(0x1e, 1), 0x41);
    }

    #[test]
    fn map_vk_to_char_and_unknown_type() {
        assert_eq!(map_virtual_key_us(0x41, 2), b'A' as u32);
        assert_eq!(map_virtual_key_us(0x5a, 2), b'Z' as u32);
        assert_eq!(map_virtual_key_us(0x31, 2), b'1' as u32);
        assert_eq!(map_virtual_key_us(0x6f, 2), b'/' as u32);
        assert_eq!(map_virtual_key_us(0x11, 2), 0);
        assert_eq!(map_virtual_key_us(0x41, 99), 0);
    }

    #[test]
    fn translate_vk_shift_and_caps() {
        assert_eq!(translate_vk_to_us_char(0x6f, false, false), Some(b'/'));
        assert_eq!(translate_vk_to_us_char(0x6f, true, true), Some(b'/'));
        assert_eq!(translate_vk_to_us_char(0x41, false, false), Some(b'a'));
        assert_eq!(translate_vk_to_us_char(0x41, true, false), Some(b'A'));
        assert_eq!(translate_vk_to_us_char(0x41, false, true), Some(b'A'));
        assert_eq!(translate_vk_to_us_char(0x41, true, true), Some(b'a'));
        assert_eq!(translate_vk_to_us_char(0x31, false, true), Some(b'1'));
        assert_eq!(translate_vk_to_us_char(0x31, true, true), Some(b'!'));
        assert_eq!(translate_vk_to_us_char(0x10, false, false), None);
        assert_eq!(translate_vk_to_us_char(0x100, false, false), None);
    }

    #[test]
    fn key_names_extended_and_fallback() {
        assert_eq!(key_name_for_scan(0x1c, true), "Num Enter");
        assert_eq!(key_name_for_scan(0x1c, false), "Enter");
        assert_eq!(key_name_for_scan(0x5b, true), "Left Windows");
        assert_eq!(key_name_for_scan(0x5b, false), "");
        assert_eq!(key_name_for_scan(0x1e, true), "A");
        assert_eq!(key_name_for_scan(0x58, false), "F12");
        assert_eq!(key_name_for_scan(0xff, false), "");
    }
}
