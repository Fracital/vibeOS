//! Full Rust implementation of `keyboard.dll`, `kbdus.dll`, and `kbdclass.sys`.
//!
//! Covers:
//! - Complete Win32 Virtual Key (`VK_*`) definitions.
//! - PS/2 Set 1 (including `E0`/`E1` extended sequences), PS/2 Set 2 (`F0` break / `E0` extended),
//!   and USB HID Usage Page `0x07` translation tables to and from `VK_*`.
//! - `KeyboardState`: 256-byte sync/async key state, toggle LEDs, dead-key composition,
//!   `map_virtual_key_ex`, `to_unicode_ex`, `get_key_name_text`, `get_async_key_state`,
//!   `get_key_state`, `get_keyboard_state`, `set_keyboard_state`, and `send_input_keyboard`
//!   emitting Win32 messages with exact `lParam` bitfields.

use std::collections::VecDeque;

// ---------------------------------------------------------------------------
// Win32 Virtual Key (VK_*) constants
// ---------------------------------------------------------------------------

pub const VK_LBUTTON: u8 = 0x01;
pub const VK_RBUTTON: u8 = 0x02;
pub const VK_CANCEL: u8 = 0x03;
pub const VK_MBUTTON: u8 = 0x04;
pub const VK_XBUTTON1: u8 = 0x05;
pub const VK_XBUTTON2: u8 = 0x06;
pub const VK_BACK: u8 = 0x08;
pub const VK_TAB: u8 = 0x09;
pub const VK_CLEAR: u8 = 0x0C;
pub const VK_RETURN: u8 = 0x0D;
pub const VK_SHIFT: u8 = 0x10;
pub const VK_CONTROL: u8 = 0x11;
pub const VK_MENU: u8 = 0x12;
pub const VK_PAUSE: u8 = 0x13;
pub const VK_CAPITAL: u8 = 0x14;
pub const VK_ESCAPE: u8 = 0x1B;
pub const VK_SPACE: u8 = 0x20;
pub const VK_PRIOR: u8 = 0x21;
pub const VK_NEXT: u8 = 0x22;
pub const VK_END: u8 = 0x23;
pub const VK_HOME: u8 = 0x24;
pub const VK_LEFT: u8 = 0x25;
pub const VK_UP: u8 = 0x26;
pub const VK_RIGHT: u8 = 0x27;
pub const VK_DOWN: u8 = 0x28;
pub const VK_SELECT: u8 = 0x29;
pub const VK_PRINT: u8 = 0x2A;
pub const VK_EXECUTE: u8 = 0x2B;
pub const VK_SNAPSHOT: u8 = 0x2C;
pub const VK_INSERT: u8 = 0x2D;
pub const VK_DELETE: u8 = 0x2E;
pub const VK_HELP: u8 = 0x2F;

pub const VK_0: u8 = 0x30;
pub const VK_1: u8 = 0x31;
pub const VK_2: u8 = 0x32;
pub const VK_3: u8 = 0x33;
pub const VK_4: u8 = 0x34;
pub const VK_5: u8 = 0x35;
pub const VK_6: u8 = 0x36;
pub const VK_7: u8 = 0x37;
pub const VK_8: u8 = 0x38;
pub const VK_9: u8 = 0x39;

pub const VK_A: u8 = 0x41;
pub const VK_B: u8 = 0x42;
pub const VK_C: u8 = 0x43;
pub const VK_D: u8 = 0x44;
pub const VK_E: u8 = 0x45;
pub const VK_F: u8 = 0x46;
pub const VK_G: u8 = 0x47;
pub const VK_H: u8 = 0x48;
pub const VK_I: u8 = 0x49;
pub const VK_J: u8 = 0x4A;
pub const VK_K: u8 = 0x4B;
pub const VK_L: u8 = 0x4C;
pub const VK_M: u8 = 0x4D;
pub const VK_N: u8 = 0x4E;
pub const VK_O: u8 = 0x4F;
pub const VK_P: u8 = 0x50;
pub const VK_Q: u8 = 0x51;
pub const VK_R: u8 = 0x52;
pub const VK_S: u8 = 0x53;
pub const VK_T: u8 = 0x54;
pub const VK_U: u8 = 0x55;
pub const VK_V: u8 = 0x56;
pub const VK_W: u8 = 0x57;
pub const VK_X: u8 = 0x58;
pub const VK_Y: u8 = 0x59;
pub const VK_Z: u8 = 0x5A;

pub const VK_LWIN: u8 = 0x5B;
pub const VK_RWIN: u8 = 0x5C;
pub const VK_APPS: u8 = 0x5D;
pub const VK_SLEEP: u8 = 0x5F;

pub const VK_NUMPAD0: u8 = 0x60;
pub const VK_NUMPAD1: u8 = 0x61;
pub const VK_NUMPAD2: u8 = 0x62;
pub const VK_NUMPAD3: u8 = 0x63;
pub const VK_NUMPAD4: u8 = 0x64;
pub const VK_NUMPAD5: u8 = 0x65;
pub const VK_NUMPAD6: u8 = 0x66;
pub const VK_NUMPAD7: u8 = 0x67;
pub const VK_NUMPAD8: u8 = 0x68;
pub const VK_NUMPAD9: u8 = 0x69;
pub const VK_MULTIPLY: u8 = 0x6A;
pub const VK_ADD: u8 = 0x6B;
pub const VK_SEPARATOR: u8 = 0x6C;
pub const VK_SUBTRACT: u8 = 0x6D;
pub const VK_DECIMAL: u8 = 0x6E;
pub const VK_DIVIDE: u8 = 0x6F;

pub const VK_F1: u8 = 0x70;
pub const VK_F2: u8 = 0x71;
pub const VK_F3: u8 = 0x72;
pub const VK_F4: u8 = 0x73;
pub const VK_F5: u8 = 0x74;
pub const VK_F6: u8 = 0x75;
pub const VK_F7: u8 = 0x76;
pub const VK_F8: u8 = 0x77;
pub const VK_F9: u8 = 0x78;
pub const VK_F10: u8 = 0x79;
pub const VK_F11: u8 = 0x7A;
pub const VK_F12: u8 = 0x7B;
pub const VK_F13: u8 = 0x7C;
pub const VK_F14: u8 = 0x7D;
pub const VK_F15: u8 = 0x7E;
pub const VK_F16: u8 = 0x7F;
pub const VK_F17: u8 = 0x80;
pub const VK_F18: u8 = 0x81;
pub const VK_F19: u8 = 0x82;
pub const VK_F20: u8 = 0x83;
pub const VK_F21: u8 = 0x84;
pub const VK_F22: u8 = 0x85;
pub const VK_F23: u8 = 0x86;
pub const VK_F24: u8 = 0x87;

pub const VK_NUMLOCK: u8 = 0x90;
pub const VK_SCROLL: u8 = 0x91;

pub const VK_LSHIFT: u8 = 0xA0;
pub const VK_RSHIFT: u8 = 0xA1;
pub const VK_LCONTROL: u8 = 0xA2;
pub const VK_RCONTROL: u8 = 0xA3;
pub const VK_LMENU: u8 = 0xA4;
pub const VK_RMENU: u8 = 0xA5;

pub const VK_BROWSER_BACK: u8 = 0xA6;
pub const VK_BROWSER_FORWARD: u8 = 0xA7;
pub const VK_BROWSER_REFRESH: u8 = 0xA8;
pub const VK_BROWSER_STOP: u8 = 0xA9;
pub const VK_BROWSER_SEARCH: u8 = 0xAA;
pub const VK_BROWSER_FAVORITES: u8 = 0xAB;
pub const VK_BROWSER_HOME: u8 = 0xAC;
pub const VK_VOLUME_MUTE: u8 = 0xAD;
pub const VK_VOLUME_DOWN: u8 = 0xAE;
pub const VK_VOLUME_UP: u8 = 0xAF;
pub const VK_MEDIA_NEXT_TRACK: u8 = 0xB0;
pub const VK_MEDIA_PREV_TRACK: u8 = 0xB1;
pub const VK_MEDIA_STOP: u8 = 0xB2;
pub const VK_MEDIA_PLAY_PAUSE: u8 = 0xB3;
pub const VK_LAUNCH_MAIL: u8 = 0xB4;
pub const VK_LAUNCH_MEDIA_SELECT: u8 = 0xB5;
pub const VK_LAUNCH_APP1: u8 = 0xB6;
pub const VK_LAUNCH_APP2: u8 = 0xB7;

pub const VK_OEM_1: u8 = 0xBA; // ';:' for US
pub const VK_OEM_PLUS: u8 = 0xBB; // '=+'
pub const VK_OEM_COMMA: u8 = 0xBC; // ',<'
pub const VK_OEM_MINUS: u8 = 0xBD; // '-_'
pub const VK_OEM_PERIOD: u8 = 0xBE; // '.>'
pub const VK_OEM_2: u8 = 0xBF; // '/?' for US
pub const VK_OEM_3: u8 = 0xC0; // '`~' for US
pub const VK_OEM_4: u8 = 0xDB; // '[{' for US
pub const VK_OEM_5: u8 = 0xDC; // '\|' for US
pub const VK_OEM_6: u8 = 0xDD; // ']}' for US
pub const VK_OEM_7: u8 = 0xDE; // ''"' for US
pub const VK_OEM_8: u8 = 0xDF;
pub const VK_OEM_102: u8 = 0xE2; // ISO '<>' / '\|'
pub const VK_PACKET: u8 = 0xE7;

// ---------------------------------------------------------------------------
// Win32 keyboard message constants & flags
// ---------------------------------------------------------------------------

pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_DEADCHAR: u32 = 0x0103;
pub const WM_SYSKEYDOWN: u32 = 0x0104;
pub const WM_SYSKEYUP: u32 = 0x0105;
pub const WM_SYSCHAR: u32 = 0x0106;
pub const WM_SYSDEADCHAR: u32 = 0x0107;

pub const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
pub const KEYEVENTF_KEYUP: u32 = 0x0002;
pub const KEYEVENTF_UNICODE: u32 = 0x0004;
pub const KEYEVENTF_SCANCODE: u32 = 0x0008;

/// Standard US English HKL (`0x04090409`).
pub const HKL_US_ENGLISH: u32 = 0x0409_0409;
/// US International HKL (`0x00020409`), enables dead keys for `'`, `` ` ``, `^`, `~`, `"`.
pub const HKL_US_INTERNATIONAL: u32 = 0x0002_0409;

// `kbdclass.sys` KEYBOARD_INPUT_DATA flags
pub const KEY_MAKE: u16 = 0x0000;
pub const KEY_BREAK: u16 = 0x0001;
pub const KEY_E0: u16 = 0x0002;
pub const KEY_E1: u16 = 0x0004;

/// `kbdclass.sys` `KEYBOARD_INPUT_DATA` packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeyboardInputData {
    pub unit_id: u16,
    pub make_code: u16,
    pub flags: u16,
    pub reserved: u16,
    pub extra_information: u32,
}

/// PS/2 keyboard toggle LED state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeyboardLeds {
    pub scroll_lock: bool,
    pub num_lock: bool,
    pub caps_lock: bool,
}

impl KeyboardLeds {
    /// Encodes LEDs into the PS/2 `0xED` command payload byte (bit 0 = Scroll, bit 1 = Num, bit 2 = Caps).
    pub const fn to_ps2_byte(self) -> u8 {
        (self.scroll_lock as u8) | ((self.num_lock as u8) << 1) | ((self.caps_lock as u8) << 2)
    }

    /// Decodes a PS/2 `0xED` LED payload byte.
    pub const fn from_ps2_byte(b: u8) -> Self {
        Self {
            scroll_lock: (b & 0x01) != 0,
            num_lock: (b & 0x02) != 0,
            caps_lock: (b & 0x04) != 0,
        }
    }
}

/// `MapVirtualKeyEx` mapping modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum MapVkType {
    VkToVsc = 0,
    VscToVk = 1,
    VkToChar = 2,
    VscToVkEx = 3,
    VkToVscEx = 4,
}

/// Input entry for `send_input_keyboard` (mirrors Win32 `KEYBDINPUT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeyboardInput {
    pub vk: u16,
    pub scan: u16,
    pub flags: u32,
    pub time: u32,
    pub extra_info: u64,
}

/// Win32 keyboard message produced by `send_input_keyboard` or scancode injection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyboardMessage {
    pub msg: u32,
    pub wparam: u32,
    pub lparam: u32,
}

impl KeyboardMessage {
    /// Builds the exact Win32 `lParam` bitfield for `WM_KEYDOWN`/`WM_KEYUP`/`WM_CHAR`/`WM_SYS*`:
    /// - bits 0..=15: repeat count
    /// - bits 16..=23: scan code
    /// - bit 24: extended key flag
    /// - bit 29: context code (Alt down)
    /// - bit 30: previous key state
    /// - bit 31: transition state (0 = pressed, 1 = released)
    pub const fn build_lparam(
        repeat_count: u16,
        scan_code: u8,
        extended: bool,
        context_alt: bool,
        prev_down: bool,
        transition_up: bool,
    ) -> u32 {
        (repeat_count as u32)
            | ((scan_code as u32) << 16)
            | ((extended as u32) << 24)
            | ((context_alt as u32) << 29)
            | ((prev_down as u32) << 30)
            | ((transition_up as u32) << 31)
    }

    pub const fn repeat_count(self) -> u16 {
        (self.lparam & 0xFFFF) as u16
    }

    pub const fn scan_code(self) -> u8 {
        ((self.lparam >> 16) & 0xFF) as u8
    }

    pub const fn is_extended(self) -> bool {
        ((self.lparam >> 24) & 1) != 0
    }

    pub const fn context_alt(self) -> bool {
        ((self.lparam >> 29) & 1) != 0
    }

    pub const fn prev_down(self) -> bool {
        ((self.lparam >> 30) & 1) != 0
    }

    pub const fn transition_up(self) -> bool {
        ((self.lparam >> 31) & 1) != 0
    }
}

/// Result of `to_unicode_ex`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToUnicodeResult {
    /// No character produced.
    None,
    /// Dead key entered; stores the dead accent character (Win32 returns `-1`).
    DeadKey(char),
    /// One or more Unicode characters produced (Win32 returns `chars.len() as i32`).
    Chars(String),
}

// ---------------------------------------------------------------------------
// PS/2 Set 1 -> Win32 VK tables (base and E0-extended)
// ---------------------------------------------------------------------------

/// Decoded scancode event from a PS/2 Set 1 or Set 2 byte stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DecodedKeyEvent {
    pub vk: u8,
    pub scan_set1: u8,
    pub extended: bool,
    pub is_break: bool,
}

/// Maps a PS/2 Set 1 make code (0x00..=0x7F) to a Win32 Virtual Key.
/// When `distinguish_lr` is true, returns `VK_LSHIFT`/`VK_RSHIFT`/`VK_LCONTROL`/`VK_LMENU`;
/// when false, collapses left/right to `VK_SHIFT`/`VK_CONTROL`/`VK_MENU`.
pub const fn ps2_set1_to_vk(make_code: u8, extended: bool, distinguish_lr: bool) -> u8 {
    let code = make_code & 0x7F;
    if extended {
        match code {
            0x10 => VK_MEDIA_PREV_TRACK,
            0x19 => VK_MEDIA_NEXT_TRACK,
            0x1C => VK_RETURN, // Numpad Enter
            0x1D => {
                if distinguish_lr {
                    VK_RCONTROL
                } else {
                    VK_CONTROL
                }
            }
            0x20 => VK_VOLUME_MUTE,
            0x21 => VK_LAUNCH_APP2,
            0x22 => VK_MEDIA_PLAY_PAUSE,
            0x24 => VK_MEDIA_STOP,
            0x2E => VK_VOLUME_DOWN,
            0x30 => VK_VOLUME_UP,
            0x32 => VK_BROWSER_HOME,
            0x35 => VK_DIVIDE,
            0x37 => VK_SNAPSHOT,
            0x38 => {
                if distinguish_lr {
                    VK_RMENU
                } else {
                    VK_MENU
                }
            }
            0x46 => VK_CANCEL, // Ctrl+Break
            0x47 => VK_HOME,
            0x48 => VK_UP,
            0x49 => VK_PRIOR,
            0x4B => VK_LEFT,
            0x4D => VK_RIGHT,
            0x4F => VK_END,
            0x50 => VK_DOWN,
            0x51 => VK_NEXT,
            0x52 => VK_INSERT,
            0x53 => VK_DELETE,
            0x5B => VK_LWIN,
            0x5C => VK_RWIN,
            0x5D => VK_APPS,
            0x5F => VK_SLEEP,
            0x65 => VK_BROWSER_SEARCH,
            0x66 => VK_BROWSER_FAVORITES,
            0x67 => VK_BROWSER_REFRESH,
            0x68 => VK_BROWSER_STOP,
            0x69 => VK_BROWSER_FORWARD,
            0x6A => VK_BROWSER_BACK,
            0x6B => VK_LAUNCH_APP1,
            0x6C => VK_LAUNCH_MAIL,
            0x6D => VK_LAUNCH_MEDIA_SELECT,
            _ => 0,
        }
    } else {
        match code {
            0x01 => VK_ESCAPE,
            0x02 => VK_1,
            0x03 => VK_2,
            0x04 => VK_3,
            0x05 => VK_4,
            0x06 => VK_5,
            0x07 => VK_6,
            0x08 => VK_7,
            0x09 => VK_8,
            0x0A => VK_9,
            0x0B => VK_0,
            0x0C => VK_OEM_MINUS,
            0x0D => VK_OEM_PLUS,
            0x0E => VK_BACK,
            0x0F => VK_TAB,
            0x10 => VK_Q,
            0x11 => VK_W,
            0x12 => VK_E,
            0x13 => VK_R,
            0x14 => VK_T,
            0x15 => VK_Y,
            0x16 => VK_U,
            0x17 => VK_I,
            0x18 => VK_O,
            0x19 => VK_P,
            0x1A => VK_OEM_4,
            0x1B => VK_OEM_6,
            0x1C => VK_RETURN,
            0x1D => {
                if distinguish_lr {
                    VK_LCONTROL
                } else {
                    VK_CONTROL
                }
            }
            0x1E => VK_A,
            0x1F => VK_S,
            0x20 => VK_D,
            0x21 => VK_F,
            0x22 => VK_G,
            0x23 => VK_H,
            0x24 => VK_J,
            0x25 => VK_K,
            0x26 => VK_L,
            0x27 => VK_OEM_1,
            0x28 => VK_OEM_7,
            0x29 => VK_OEM_3,
            0x2A => {
                if distinguish_lr {
                    VK_LSHIFT
                } else {
                    VK_SHIFT
                }
            }
            0x2B => VK_OEM_5,
            0x2C => VK_Z,
            0x2D => VK_X,
            0x2E => VK_C,
            0x2F => VK_V,
            0x30 => VK_B,
            0x31 => VK_N,
            0x32 => VK_M,
            0x33 => VK_OEM_COMMA,
            0x34 => VK_OEM_PERIOD,
            0x35 => VK_OEM_2,
            0x36 => {
                if distinguish_lr {
                    VK_RSHIFT
                } else {
                    VK_SHIFT
                }
            }
            0x37 => VK_MULTIPLY,
            0x38 => {
                if distinguish_lr {
                    VK_LMENU
                } else {
                    VK_MENU
                }
            }
            0x39 => VK_SPACE,
            0x3A => VK_CAPITAL,
            0x3B => VK_F1,
            0x3C => VK_F2,
            0x3D => VK_F3,
            0x3E => VK_F4,
            0x3F => VK_F5,
            0x40 => VK_F6,
            0x41 => VK_F7,
            0x42 => VK_F8,
            0x43 => VK_F9,
            0x44 => VK_F10,
            0x45 => VK_NUMLOCK,
            0x46 => VK_SCROLL,
            0x47 => VK_NUMPAD7,
            0x48 => VK_NUMPAD8,
            0x49 => VK_NUMPAD9,
            0x4A => VK_SUBTRACT,
            0x4B => VK_NUMPAD4,
            0x4C => VK_NUMPAD5,
            0x4D => VK_NUMPAD6,
            0x4E => VK_ADD,
            0x4F => VK_NUMPAD1,
            0x50 => VK_NUMPAD2,
            0x51 => VK_NUMPAD3,
            0x52 => VK_NUMPAD0,
            0x53 => VK_DECIMAL,
            0x56 => VK_OEM_102,
            0x57 => VK_F11,
            0x58 => VK_F12,
            0x64 => VK_F13,
            0x65 => VK_F14,
            0x66 => VK_F15,
            0x67 => VK_F16,
            0x68 => VK_F17,
            0x69 => VK_F18,
            0x6A => VK_F19,
            0x6B => VK_F20,
            0x6C => VK_F21,
            0x6D => VK_F22,
            0x6E => VK_F23,
            0x76 => VK_F24,
            _ => 0,
        }
    }
}

/// Maps a Win32 Virtual Key to `(ps2_set1_make_code, is_extended)`.
pub const fn vk_to_ps2_set1(vk: u8) -> (u8, bool) {
    match vk {
        VK_ESCAPE => (0x01, false),
        VK_1 => (0x02, false),
        VK_2 => (0x03, false),
        VK_3 => (0x04, false),
        VK_4 => (0x05, false),
        VK_5 => (0x06, false),
        VK_6 => (0x07, false),
        VK_7 => (0x08, false),
        VK_8 => (0x09, false),
        VK_9 => (0x0A, false),
        VK_0 => (0x0B, false),
        VK_OEM_MINUS => (0x0C, false),
        VK_OEM_PLUS => (0x0D, false),
        VK_BACK => (0x0E, false),
        VK_TAB => (0x0F, false),
        VK_Q => (0x10, false),
        VK_W => (0x11, false),
        VK_E => (0x12, false),
        VK_R => (0x13, false),
        VK_T => (0x14, false),
        VK_Y => (0x15, false),
        VK_U => (0x16, false),
        VK_I => (0x17, false),
        VK_O => (0x18, false),
        VK_P => (0x19, false),
        VK_OEM_4 => (0x1A, false),
        VK_OEM_6 => (0x1B, false),
        VK_RETURN => (0x1C, false),
        VK_CONTROL | VK_LCONTROL => (0x1D, false),
        VK_RCONTROL => (0x1D, true),
        VK_A => (0x1E, false),
        VK_S => (0x1F, false),
        VK_D => (0x20, false),
        VK_F => (0x21, false),
        VK_G => (0x22, false),
        VK_H => (0x23, false),
        VK_J => (0x24, false),
        VK_K => (0x25, false),
        VK_L => (0x26, false),
        VK_OEM_1 => (0x27, false),
        VK_OEM_7 => (0x28, false),
        VK_OEM_3 => (0x29, false),
        VK_SHIFT | VK_LSHIFT => (0x2A, false),
        VK_OEM_5 => (0x2B, false),
        VK_Z => (0x2C, false),
        VK_X => (0x2D, false),
        VK_C => (0x2E, false),
        VK_V => (0x2F, false),
        VK_B => (0x30, false),
        VK_N => (0x31, false),
        VK_M => (0x32, false),
        VK_OEM_COMMA => (0x33, false),
        VK_OEM_PERIOD => (0x34, false),
        VK_OEM_2 => (0x35, false),
        VK_RSHIFT => (0x36, false),
        VK_MULTIPLY => (0x37, false),
        VK_MENU | VK_LMENU => (0x38, false),
        VK_RMENU => (0x38, true),
        VK_SPACE => (0x39, false),
        VK_CAPITAL => (0x3A, false),
        VK_F1 => (0x3B, false),
        VK_F2 => (0x3C, false),
        VK_F3 => (0x3D, false),
        VK_F4 => (0x3E, false),
        VK_F5 => (0x3F, false),
        VK_F6 => (0x40, false),
        VK_F7 => (0x41, false),
        VK_F8 => (0x42, false),
        VK_F9 => (0x43, false),
        VK_F10 => (0x44, false),
        VK_NUMLOCK => (0x45, false),
        VK_SCROLL => (0x46, false),
        VK_NUMPAD7 => (0x47, false),
        VK_NUMPAD8 => (0x48, false),
        VK_NUMPAD9 => (0x49, false),
        VK_SUBTRACT => (0x4A, false),
        VK_NUMPAD4 => (0x4B, false),
        VK_NUMPAD5 => (0x4C, false),
        VK_NUMPAD6 => (0x4D, false),
        VK_ADD => (0x4E, false),
        VK_NUMPAD1 => (0x4F, false),
        VK_NUMPAD2 => (0x50, false),
        VK_NUMPAD3 => (0x51, false),
        VK_NUMPAD0 => (0x52, false),
        VK_DECIMAL => (0x53, false),
        VK_OEM_102 => (0x56, false),
        VK_F11 => (0x57, false),
        VK_F12 => (0x58, false),
        VK_F13 => (0x64, false),
        VK_F14 => (0x65, false),
        VK_F15 => (0x66, false),
        VK_F16 => (0x67, false),
        VK_F17 => (0x68, false),
        VK_F18 => (0x69, false),
        VK_F19 => (0x6A, false),
        VK_F20 => (0x6B, false),
        VK_F21 => (0x6C, false),
        VK_F22 => (0x6D, false),
        VK_F23 => (0x6E, false),
        VK_F24 => (0x76, false),
        VK_DIVIDE => (0x35, true),
        VK_SNAPSHOT => (0x37, true),
        VK_HOME => (0x47, true),
        VK_UP => (0x48, true),
        VK_PRIOR => (0x49, true),
        VK_LEFT => (0x4B, true),
        VK_RIGHT => (0x4D, true),
        VK_END => (0x4F, true),
        VK_DOWN => (0x50, true),
        VK_NEXT => (0x51, true),
        VK_INSERT => (0x52, true),
        VK_DELETE => (0x53, true),
        VK_LWIN => (0x5B, true),
        VK_RWIN => (0x5C, true),
        VK_APPS => (0x5D, true),
        VK_SLEEP => (0x5F, true),
        VK_VOLUME_MUTE => (0x20, true),
        VK_VOLUME_DOWN => (0x2E, true),
        VK_VOLUME_UP => (0x30, true),
        VK_MEDIA_NEXT_TRACK => (0x19, true),
        VK_MEDIA_PREV_TRACK => (0x10, true),
        VK_MEDIA_STOP => (0x24, true),
        VK_MEDIA_PLAY_PAUSE => (0x22, true),
        VK_BROWSER_BACK => (0x6A, true),
        VK_BROWSER_FORWARD => (0x69, true),
        VK_BROWSER_REFRESH => (0x67, true),
        VK_BROWSER_STOP => (0x68, true),
        VK_BROWSER_SEARCH => (0x65, true),
        VK_BROWSER_FAVORITES => (0x66, true),
        VK_BROWSER_HOME => (0x32, true),
        VK_LAUNCH_MAIL => (0x6C, true),
        VK_LAUNCH_MEDIA_SELECT => (0x6D, true),
        VK_LAUNCH_APP1 => (0x6B, true),
        VK_LAUNCH_APP2 => (0x21, true),
        _ => (0, false),
    }
}

/// Stateful PS/2 Set 1 byte stream decoder handling `0xE0` and `0xE1` (Pause) sequences.
#[derive(Debug, Default, Clone)]
pub struct Ps2Set1Decoder {
    e0: bool,
    e1_remaining: u8,
}

impl Ps2Set1Decoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn feed(&mut self, byte: u8) -> Option<DecodedKeyEvent> {
        if self.e1_remaining > 0 {
            self.e1_remaining -= 1;
            if self.e1_remaining == 0 {
                return Some(DecodedKeyEvent {
                    vk: VK_PAUSE,
                    scan_set1: 0x45,
                    extended: false,
                    is_break: (byte & 0x80) != 0,
                });
            }
            return None;
        }
        if byte == 0xE0 {
            self.e0 = true;
            return None;
        }
        if byte == 0xE1 {
            // Pause make: E1 1D 45; Pause break: E1 9D C5 (2 bytes follow E1).
            self.e1_remaining = 2;
            return None;
        }
        let extended = self.e0;
        self.e0 = false;
        let is_break = (byte & 0x80) != 0;
        let make = byte & 0x7F;
        let vk = ps2_set1_to_vk(make, extended, true);
        if vk == 0 {
            return None;
        }
        Some(DecodedKeyEvent {
            vk,
            scan_set1: make,
            extended,
            is_break,
        })
    }
}

// ---------------------------------------------------------------------------
// PS/2 Set 2 -> Set 1 & Win32 VK tables
// ---------------------------------------------------------------------------

/// Translates a PS/2 Set 2 make byte to its equivalent PS/2 Set 1 make code.
pub const fn ps2_set2_to_set1(code: u8, extended: bool) -> u8 {
    if extended {
        match code {
            0x11 => 0x38, // Right Alt
            0x14 => 0x1D, // Right Ctrl
            0x15 => 0x10, // Prev Track
            0x1F => 0x5B, // LWin
            0x23 => 0x20, // Volume Mute
            0x27 => 0x5C, // RWin
            0x2B => 0x21, // Launch App2
            0x2F => 0x5D, // Apps
            0x32 => 0x30, // Volume Up
            0x34 => 0x22, // Play/Pause
            0x3A => 0x32, // Browser Home
            0x3B => 0x24, // Media Stop
            0x3F => 0x5F, // Sleep
            0x4A => 0x35, // Numpad /
            0x4D => 0x19, // Next Track
            0x5A => 0x1C, // Numpad Enter
            0x69 => 0x4F, // End
            0x6B => 0x4B, // Left
            0x6C => 0x47, // Home
            0x70 => 0x52, // Insert
            0x71 => 0x53, // Delete
            0x72 => 0x50, // Down
            0x74 => 0x4D, // Right
            0x75 => 0x48, // Up
            0x7A => 0x51, // PageDown
            0x7C => 0x37, // PrintScreen
            0x7D => 0x49, // PageUp
            0x7E => 0x46, // Ctrl+Break
            0x21 => 0x2E, // Volume Down
            0x10 => 0x65, // Browser Search
            0x18 => 0x66, // Browser Favorites
            0x20 => 0x67, // Browser Refresh
            0x28 => 0x68, // Browser Stop
            0x30 => 0x69, // Browser Forward
            0x38 => 0x6A, // Browser Back
            0x40 => 0x6B, // Launch App1
            0x48 => 0x6C, // Launch Mail
            0x50 => 0x6D, // Media Select
            _ => 0,
        }
    } else {
        match code {
            0x76 => 0x01, // Esc
            0x16 => 0x02, // 1
            0x1E => 0x03, // 2
            0x26 => 0x04, // 3
            0x25 => 0x05, // 4
            0x2E => 0x06, // 5
            0x36 => 0x07, // 6
            0x3D => 0x08, // 7
            0x3E => 0x09, // 8
            0x46 => 0x0A, // 9
            0x45 => 0x0B, // 0
            0x4E => 0x0C, // -
            0x55 => 0x0D, // =
            0x66 => 0x0E, // Backspace
            0x0D => 0x0F, // Tab
            0x15 => 0x10, // Q
            0x1D => 0x11, // W
            0x24 => 0x12, // E
            0x2D => 0x13, // R
            0x2C => 0x14, // T
            0x35 => 0x15, // Y
            0x3C => 0x16, // U
            0x43 => 0x17, // I
            0x44 => 0x18, // O
            0x4D => 0x19, // P
            0x54 => 0x1A, // [
            0x5B => 0x1B, // ]
            0x5A => 0x1C, // Enter
            0x14 => 0x1D, // Left Ctrl
            0x1C => 0x1E, // A
            0x1B => 0x1F, // S
            0x23 => 0x20, // D
            0x2B => 0x21, // F
            0x34 => 0x22, // G
            0x33 => 0x23, // H
            0x3B => 0x24, // J
            0x42 => 0x25, // K
            0x4B => 0x26, // L
            0x4C => 0x27, // ;
            0x52 => 0x28, // '
            0x0E => 0x29, // `
            0x12 => 0x2A, // Left Shift
            0x5D => 0x2B, // \
            0x1A => 0x2C, // Z
            0x22 => 0x2D, // X
            0x21 => 0x2E, // C
            0x2A => 0x2F, // V
            0x32 => 0x30, // B
            0x31 => 0x31, // N
            0x3A => 0x32, // M
            0x41 => 0x33, // ,
            0x49 => 0x34, // .
            0x4A => 0x35, // /
            0x59 => 0x36, // Right Shift
            0x7C => 0x37, // Numpad *
            0x11 => 0x38, // Left Alt
            0x29 => 0x39, // Space
            0x58 => 0x3A, // Caps Lock
            0x05 => 0x3B, // F1
            0x06 => 0x3C, // F2
            0x04 => 0x3D, // F3
            0x0C => 0x3E, // F4
            0x03 => 0x3F, // F5
            0x0B => 0x40, // F6
            0x83 => 0x41, // F7
            0x0A => 0x42, // F8
            0x01 => 0x43, // F9
            0x09 => 0x44, // F10
            0x77 => 0x45, // Num Lock
            0x7E => 0x46, // Scroll Lock
            0x6C => 0x47, // Numpad 7
            0x75 => 0x48, // Numpad 8
            0x7D => 0x49, // Numpad 9
            0x7B => 0x4A, // Numpad -
            0x6B => 0x4B, // Numpad 4
            0x73 => 0x4C, // Numpad 5
            0x74 => 0x4D, // Numpad 6
            0x79 => 0x4E, // Numpad +
            0x69 => 0x4F, // Numpad 1
            0x72 => 0x50, // Numpad 2
            0x7A => 0x51, // Numpad 3
            0x70 => 0x52, // Numpad 0
            0x71 => 0x53, // Numpad .
            0x61 => 0x56, // OEM 102
            0x78 => 0x57, // F11
            0x07 => 0x58, // F12
            _ => 0,
        }
    }
}

/// Maps a PS/2 Set 2 make code directly to a Win32 Virtual Key.
pub const fn ps2_set2_to_vk(code: u8, extended: bool, distinguish_lr: bool) -> u8 {
    let set1 = ps2_set2_to_set1(code, extended);
    if set1 == 0 {
        return 0;
    }
    ps2_set1_to_vk(set1, extended, distinguish_lr)
}

/// Stateful PS/2 Set 2 byte stream decoder (`0xF0` break, `0xE0` extended, `0xE1` Pause).
#[derive(Debug, Default, Clone)]
pub struct Ps2Set2Decoder {
    e0: bool,
    f0: bool,
    e1_remaining: u8,
}

impl Ps2Set2Decoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn feed(&mut self, byte: u8) -> Option<DecodedKeyEvent> {
        if self.e1_remaining > 0 {
            self.e1_remaining -= 1;
            if self.e1_remaining == 0 {
                return Some(DecodedKeyEvent {
                    vk: VK_PAUSE,
                    scan_set1: 0x45,
                    extended: false,
                    is_break: false,
                });
            }
            return None;
        }
        if byte == 0xE0 {
            self.e0 = true;
            return None;
        }
        if byte == 0xF0 {
            self.f0 = true;
            return None;
        }
        if byte == 0xE1 {
            // Pause in Set 2 is 8 bytes: E1 14 77 E1 F0 14 F0 77 (7 bytes follow first E1).
            self.e1_remaining = 7;
            return None;
        }
        let extended = self.e0;
        let is_break = self.f0;
        self.e0 = false;
        self.f0 = false;
        let set1 = ps2_set2_to_set1(byte, extended);
        if set1 == 0 {
            return None;
        }
        let vk = ps2_set1_to_vk(set1, extended, true);
        if vk == 0 {
            return None;
        }
        Some(DecodedKeyEvent {
            vk,
            scan_set1: set1,
            extended,
            is_break,
        })
    }
}

// ---------------------------------------------------------------------------
// USB HID Usage Page 0x07 (Keyboard/Keypad) -> Win32 VK
// ---------------------------------------------------------------------------

/// Maps a USB HID Usage Page `0x07` usage ID to a Win32 Virtual Key.
pub const fn hid_usage_to_vk(usage: u8) -> u8 {
    match usage {
        0x04..=0x1D => VK_A + (usage - 0x04),
        0x1E..=0x26 => VK_1 + (usage - 0x1E),
        0x27 => VK_0,
        0x28 => VK_RETURN,
        0x29 => VK_ESCAPE,
        0x2A => VK_BACK,
        0x2B => VK_TAB,
        0x2C => VK_SPACE,
        0x2D => VK_OEM_MINUS,
        0x2E => VK_OEM_PLUS,
        0x2F => VK_OEM_4,
        0x30 => VK_OEM_6,
        0x31 => VK_OEM_5,
        0x33 => VK_OEM_1,
        0x34 => VK_OEM_7,
        0x35 => VK_OEM_3,
        0x36 => VK_OEM_COMMA,
        0x37 => VK_OEM_PERIOD,
        0x38 => VK_OEM_2,
        0x39 => VK_CAPITAL,
        0x3A..=0x45 => VK_F1 + (usage - 0x3A),
        0x46 => VK_SNAPSHOT,
        0x47 => VK_SCROLL,
        0x48 => VK_PAUSE,
        0x49 => VK_INSERT,
        0x4A => VK_HOME,
        0x4B => VK_PRIOR,
        0x4C => VK_DELETE,
        0x4D => VK_END,
        0x4E => VK_NEXT,
        0x4F => VK_RIGHT,
        0x50 => VK_LEFT,
        0x51 => VK_DOWN,
        0x52 => VK_UP,
        0x53 => VK_NUMLOCK,
        0x54 => VK_DIVIDE,
        0x55 => VK_MULTIPLY,
        0x56 => VK_SUBTRACT,
        0x57 => VK_ADD,
        0x58 => VK_RETURN,
        0x59..=0x61 => VK_NUMPAD1 + (usage - 0x59),
        0x62 => VK_NUMPAD0,
        0x63 => VK_DECIMAL,
        0x64 => VK_OEM_102,
        0x65 => VK_APPS,
        0x68..=0x73 => VK_F13 + (usage - 0x68),
        0x7F => VK_VOLUME_MUTE,
        0x80 => VK_VOLUME_UP,
        0x81 => VK_VOLUME_DOWN,
        0xE0 => VK_LCONTROL,
        0xE1 => VK_LSHIFT,
        0xE2 => VK_LMENU,
        0xE3 => VK_LWIN,
        0xE4 => VK_RCONTROL,
        0xE5 => VK_RSHIFT,
        0xE6 => VK_RMENU,
        0xE7 => VK_RWIN,
        _ => 0,
    }
}

/// Maps a Win32 Virtual Key to a USB HID Usage Page `0x07` usage ID.
pub const fn vk_to_hid_usage(vk: u8) -> u8 {
    match vk {
        VK_A..=VK_Z => 0x04 + (vk - VK_A),
        VK_1..=VK_9 => 0x1E + (vk - VK_1),
        VK_0 => 0x27,
        VK_RETURN => 0x28,
        VK_ESCAPE => 0x29,
        VK_BACK => 0x2A,
        VK_TAB => 0x2B,
        VK_SPACE => 0x2C,
        VK_OEM_MINUS => 0x2D,
        VK_OEM_PLUS => 0x2E,
        VK_OEM_4 => 0x2F,
        VK_OEM_6 => 0x30,
        VK_OEM_5 => 0x31,
        VK_OEM_1 => 0x33,
        VK_OEM_7 => 0x34,
        VK_OEM_3 => 0x35,
        VK_OEM_COMMA => 0x36,
        VK_OEM_PERIOD => 0x37,
        VK_OEM_2 => 0x38,
        VK_CAPITAL => 0x39,
        VK_F1..=VK_F12 => 0x3A + (vk - VK_F1),
        VK_SNAPSHOT => 0x46,
        VK_SCROLL => 0x47,
        VK_PAUSE => 0x48,
        VK_INSERT => 0x49,
        VK_HOME => 0x4A,
        VK_PRIOR => 0x4B,
        VK_DELETE => 0x4C,
        VK_END => 0x4D,
        VK_NEXT => 0x4E,
        VK_RIGHT => 0x4F,
        VK_LEFT => 0x50,
        VK_DOWN => 0x51,
        VK_UP => 0x52,
        VK_NUMLOCK => 0x53,
        VK_DIVIDE => 0x54,
        VK_MULTIPLY => 0x55,
        VK_SUBTRACT => 0x56,
        VK_ADD => 0x57,
        VK_NUMPAD1..=VK_NUMPAD9 => 0x59 + (vk - VK_NUMPAD1),
        VK_NUMPAD0 => 0x62,
        VK_DECIMAL => 0x63,
        VK_OEM_102 => 0x64,
        VK_APPS => 0x65,
        VK_F13..=VK_F24 => 0x68 + (vk - VK_F13),
        VK_VOLUME_MUTE => 0x7F,
        VK_VOLUME_UP => 0x80,
        VK_VOLUME_DOWN => 0x81,
        VK_CONTROL | VK_LCONTROL => 0xE0,
        VK_SHIFT | VK_LSHIFT => 0xE1,
        VK_MENU | VK_LMENU => 0xE2,
        VK_LWIN => 0xE3,
        VK_RCONTROL => 0xE4,
        VK_RSHIFT => 0xE5,
        VK_RMENU => 0xE6,
        VK_RWIN => 0xE7,
        _ => 0,
    }
}

// ---------------------------------------------------------------------------
// Dead-key composition table (acute, grave, circumflex, tilde, umlaut)
// ---------------------------------------------------------------------------

/// Supported dead-key diacritics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeadAccent {
    Acute,      // '
    Grave,      // `
    Circumflex, // ^
    Tilde,      // ~
    Umlaut,     // "
}

impl DeadAccent {
    pub const fn from_char(c: char) -> Option<Self> {
        match c {
            '\'' | '\u{00B4}' => Some(Self::Acute),
            '`' => Some(Self::Grave),
            '^' => Some(Self::Circumflex),
            '~' => Some(Self::Tilde),
            '"' | '\u{00A8}' => Some(Self::Umlaut),
            _ => None,
        }
    }

    pub const fn spacing_char(self) -> char {
        match self {
            Self::Acute => '\'',
            Self::Grave => '`',
            Self::Circumflex => '^',
            Self::Tilde => '~',
            Self::Umlaut => '"',
        }
    }

    /// Composes a dead accent with a base character. Returns `Some(composed)` if a valid
    /// precomposed Unicode character exists (or the spacing accent when `base == ' '`).
    pub const fn compose(self, base: char) -> Option<char> {
        if base == ' ' {
            return Some(self.spacing_char());
        }
        match (self, base) {
            // Acute
            (Self::Acute, 'a') => Some('\u{00E1}'),
            (Self::Acute, 'e') => Some('\u{00E9}'),
            (Self::Acute, 'i') => Some('\u{00ED}'),
            (Self::Acute, 'o') => Some('\u{00F3}'),
            (Self::Acute, 'u') => Some('\u{00FA}'),
            (Self::Acute, 'y') => Some('\u{00FD}'),
            (Self::Acute, 'c') => Some('\u{00E7}'),
            (Self::Acute, 'A') => Some('\u{00C1}'),
            (Self::Acute, 'E') => Some('\u{00C9}'),
            (Self::Acute, 'I') => Some('\u{00CD}'),
            (Self::Acute, 'O') => Some('\u{00D3}'),
            (Self::Acute, 'U') => Some('\u{00DA}'),
            (Self::Acute, 'Y') => Some('\u{00DD}'),
            (Self::Acute, 'C') => Some('\u{00C7}'),
            // Grave
            (Self::Grave, 'a') => Some('\u{00E0}'),
            (Self::Grave, 'e') => Some('\u{00E8}'),
            (Self::Grave, 'i') => Some('\u{00EC}'),
            (Self::Grave, 'o') => Some('\u{00F2}'),
            (Self::Grave, 'u') => Some('\u{00F9}'),
            (Self::Grave, 'A') => Some('\u{00C0}'),
            (Self::Grave, 'E') => Some('\u{00C8}'),
            (Self::Grave, 'I') => Some('\u{00CC}'),
            (Self::Grave, 'O') => Some('\u{00D2}'),
            (Self::Grave, 'U') => Some('\u{00D9}'),
            // Circumflex
            (Self::Circumflex, 'a') => Some('\u{00E2}'),
            (Self::Circumflex, 'e') => Some('\u{00EA}'),
            (Self::Circumflex, 'i') => Some('\u{00EE}'),
            (Self::Circumflex, 'o') => Some('\u{00F4}'),
            (Self::Circumflex, 'u') => Some('\u{00FB}'),
            (Self::Circumflex, 'A') => Some('\u{00C2}'),
            (Self::Circumflex, 'E') => Some('\u{00CA}'),
            (Self::Circumflex, 'I') => Some('\u{00CE}'),
            (Self::Circumflex, 'O') => Some('\u{00D4}'),
            (Self::Circumflex, 'U') => Some('\u{00DB}'),
            // Tilde
            (Self::Tilde, 'a') => Some('\u{00E3}'),
            (Self::Tilde, 'n') => Some('\u{00F1}'),
            (Self::Tilde, 'o') => Some('\u{00F5}'),
            (Self::Tilde, 'A') => Some('\u{00C3}'),
            (Self::Tilde, 'N') => Some('\u{00D1}'),
            (Self::Tilde, 'O') => Some('\u{00D5}'),
            // Umlaut / Diaeresis
            (Self::Umlaut, 'a') => Some('\u{00E4}'),
            (Self::Umlaut, 'e') => Some('\u{00EB}'),
            (Self::Umlaut, 'i') => Some('\u{00EF}'),
            (Self::Umlaut, 'o') => Some('\u{00F6}'),
            (Self::Umlaut, 'u') => Some('\u{00FC}'),
            (Self::Umlaut, 'y') => Some('\u{00FF}'),
            (Self::Umlaut, 'A') => Some('\u{00C4}'),
            (Self::Umlaut, 'E') => Some('\u{00CB}'),
            (Self::Umlaut, 'I') => Some('\u{00CF}'),
            (Self::Umlaut, 'O') => Some('\u{00D6}'),
            (Self::Umlaut, 'U') => Some('\u{00DC}'),
            (Self::Umlaut, 'Y') => Some('\u{0178}'),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// US Layout character lookup (kbdus.dll)
// ---------------------------------------------------------------------------

const fn us_unshifted_char(vk: u8) -> Option<char> {
    match vk {
        VK_0..=VK_9 => Some((b'0' + (vk - VK_0)) as char),
        VK_A..=VK_Z => Some((b'a' + (vk - VK_A)) as char),
        VK_SPACE => Some(' '),
        VK_TAB => Some('\t'),
        VK_RETURN => Some('\r'),
        VK_BACK => Some('\x08'),
        VK_ESCAPE => Some('\x1B'),
        VK_OEM_1 => Some(';'),
        VK_OEM_PLUS => Some('='),
        VK_OEM_COMMA => Some(','),
        VK_OEM_MINUS => Some('-'),
        VK_OEM_PERIOD => Some('.'),
        VK_OEM_2 => Some('/'),
        VK_OEM_3 => Some('`'),
        VK_OEM_4 => Some('['),
        VK_OEM_5 => Some('\\'),
        VK_OEM_6 => Some(']'),
        VK_OEM_7 => Some('\''),
        VK_OEM_102 => Some('\\'),
        VK_MULTIPLY => Some('*'),
        VK_ADD => Some('+'),
        VK_SUBTRACT => Some('-'),
        VK_DECIMAL => Some('.'),
        VK_DIVIDE => Some('/'),
        _ => None,
    }
}

const fn us_shifted_char(vk: u8) -> Option<char> {
    match vk {
        VK_0 => Some(')'),
        VK_1 => Some('!'),
        VK_2 => Some('@'),
        VK_3 => Some('#'),
        VK_4 => Some('$'),
        VK_5 => Some('%'),
        VK_6 => Some('^'),
        VK_7 => Some('&'),
        VK_8 => Some('*'),
        VK_9 => Some('('),
        VK_A..=VK_Z => Some((b'A' + (vk - VK_A)) as char),
        VK_SPACE => Some(' '),
        VK_TAB => Some('\t'),
        VK_RETURN => Some('\r'),
        VK_BACK => Some('\x08'),
        VK_ESCAPE => Some('\x1B'),
        VK_OEM_1 => Some(':'),
        VK_OEM_PLUS => Some('+'),
        VK_OEM_COMMA => Some('<'),
        VK_OEM_MINUS => Some('_'),
        VK_OEM_PERIOD => Some('>'),
        VK_OEM_2 => Some('?'),
        VK_OEM_3 => Some('~'),
        VK_OEM_4 => Some('{'),
        VK_OEM_5 => Some('|'),
        VK_OEM_6 => Some('}'),
        VK_OEM_7 => Some('"'),
        VK_OEM_102 => Some('|'),
        VK_MULTIPLY => Some('*'),
        VK_ADD => Some('+'),
        VK_SUBTRACT => Some('-'),
        VK_DECIMAL => Some('.'),
        VK_DIVIDE => Some('/'),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// KeyboardState (keyboard.dll + kbdus.dll + kbdclass.sys)
// ---------------------------------------------------------------------------

/// Complete Win32 keyboard state manager.
#[derive(Debug, Clone)]
pub struct KeyboardState {
    /// Synchronous 256-byte key state (`0x80` = down, `0x01` = toggled).
    key_state: [u8; 256],
    /// Asynchronous 256-byte key state (`0x80` = currently down, `0x01` = pressed since last query).
    async_state: [u8; 256],
    /// Repeat count for currently held keys (for `lParam` bits 0..15).
    repeat_counts: [u16; 256],
    /// Active keyboard layout handle (`HKL_US_ENGLISH` or `HKL_US_INTERNATIONAL`).
    pub active_hkl: u32,
    /// Pending dead-key accent waiting for next base character.
    pending_dead_key: Option<DeadAccent>,
    /// `kbdclass.sys` packet ring buffer.
    kbdclass_queue: VecDeque<KeyboardInputData>,
}

impl Default for KeyboardState {
    fn default() -> Self {
        Self::new()
    }
}

impl KeyboardState {
    pub fn new() -> Self {
        Self {
            key_state: [0u8; 256],
            async_state: [0u8; 256],
            repeat_counts: [0u16; 256],
            active_hkl: HKL_US_ENGLISH,
            pending_dead_key: None,
            kbdclass_queue: VecDeque::new(),
        }
    }

    /// Returns the current toggle LED state derived from `VK_CAPITAL`, `VK_NUMLOCK`, `VK_SCROLL`.
    pub fn leds(&self) -> KeyboardLeds {
        KeyboardLeds {
            scroll_lock: (self.key_state[VK_SCROLL as usize] & 0x01) != 0,
            num_lock: (self.key_state[VK_NUMLOCK as usize] & 0x01) != 0,
            caps_lock: (self.key_state[VK_CAPITAL as usize] & 0x01) != 0,
        }
    }

    /// Updates toggle LEDs directly (e.g. from host sync or PS/2 `0xED`).
    pub fn set_leds(&mut self, leds: KeyboardLeds) {
        self.set_toggle_bit(VK_CAPITAL, leds.caps_lock);
        self.set_toggle_bit(VK_NUMLOCK, leds.num_lock);
        self.set_toggle_bit(VK_SCROLL, leds.scroll_lock);
    }

    fn set_toggle_bit(&mut self, vk: u8, on: bool) {
        if on {
            self.key_state[vk as usize] |= 0x01;
        } else {
            self.key_state[vk as usize] &= !0x01;
        }
    }

    /// Win32 `GetKeyState`: high bit (`0x8000`) = key down, low bit (`0x0001`) = toggled.
    pub fn get_key_state(&self, vk: u8) -> i16 {
        let s = self.key_state[vk as usize];
        let mut res: u16 = 0;
        if (s & 0x80) != 0 {
            res |= 0x8000;
        }
        if (s & 0x01) != 0 {
            res |= 0x0001;
        }
        res as i16
    }

    /// Win32 `GetAsyncKeyState`: high bit (`0x8000`) = currently down,
    /// low bit (`0x0001`) = pressed since the previous `get_async_key_state` call (clears low bit).
    pub fn get_async_key_state(&mut self, vk: u8) -> i16 {
        let s = self.async_state[vk as usize];
        self.async_state[vk as usize] &= !0x01;
        let mut res: u16 = 0;
        if (s & 0x80) != 0 {
            res |= 0x8000;
        }
        if (s & 0x01) != 0 {
            res |= 0x0001;
        }
        res as i16
    }

    /// Win32 `GetKeyboardState`: copies the 256-byte synchronous key state array.
    pub fn get_keyboard_state(&self) -> [u8; 256] {
        self.key_state
    }

    /// Win32 `SetKeyboardState`: replaces the 256-byte synchronous key state array.
    pub fn set_keyboard_state(&mut self, state: &[u8; 256]) {
        self.key_state = *state;
    }

    /// Pops the next `kbdclass.sys` `KEYBOARD_INPUT_DATA` packet, if any.
    pub fn pop_kbdclass_packet(&mut self) -> Option<KeyboardInputData> {
        self.kbdclass_queue.pop_front()
    }

    /// Returns the number of queued `kbdclass.sys` packets.
    pub fn kbdclass_pending(&self) -> usize {
        self.kbdclass_queue.len()
    }

    /// Win32 `MapVirtualKeyEx`.
    pub fn map_virtual_key_ex(&self, code: u32, map_type: MapVkType, hkl: u32) -> u32 {
        let _ = hkl;
        match map_type {
            MapVkType::VkToVsc => {
                if code > 0xFF {
                    return 0;
                }
                let (scan, _ext) = vk_to_ps2_set1(code as u8);
                scan as u32
            }
            MapVkType::VkToVscEx => {
                if code > 0xFF {
                    return 0;
                }
                let (scan, ext) = vk_to_ps2_set1(code as u8);
                if scan == 0 {
                    0
                } else if ext {
                    0xE000 | (scan as u32)
                } else {
                    scan as u32
                }
            }
            MapVkType::VscToVk => {
                let ext = (code & 0xFF00) == 0xE000;
                ps2_set1_to_vk((code & 0x7F) as u8, ext, false) as u32
            }
            MapVkType::VscToVkEx => {
                let ext = (code & 0xFF00) == 0xE000;
                ps2_set1_to_vk((code & 0x7F) as u8, ext, true) as u32
            }
            MapVkType::VkToChar => {
                if code > 0xFF {
                    return 0;
                }
                let vk = code as u8;
                // Win32 MapVirtualKey(MAPVK_VK_TO_CHAR) returns uppercase for letters.
                if (VK_A..=VK_Z).contains(&vk) {
                    return vk as u32;
                }
                if let Some(ch) = us_unshifted_char(vk) {
                    let is_dead = hkl == HKL_US_INTERNATIONAL && DeadAccent::from_char(ch).is_some();
                    if is_dead {
                        0x8000_0000 | (ch as u32)
                    } else {
                        ch as u32
                    }
                } else {
                    0
                }
            }
        }
    }

    /// Win32 `ToUnicodeEx`.
    /// `flags` bit 2 (`0x0004`): do not change dead-key state (Windows 10 1607+).
    pub fn to_unicode_ex(
        &mut self,
        vk: u32,
        _scan_code: u32,
        key_state: &[u8; 256],
        flags: u32,
        hkl: u32,
    ) -> ToUnicodeResult {
        if vk > 0xFF {
            return ToUnicodeResult::None;
        }
        let vk = vk as u8;
        let preserve_state = (flags & 0x0004) != 0;

        let shift_down = (key_state[VK_SHIFT as usize] & 0x80) != 0
            || (key_state[VK_LSHIFT as usize] & 0x80) != 0
            || (key_state[VK_RSHIFT as usize] & 0x80) != 0;
        let ctrl_down = (key_state[VK_CONTROL as usize] & 0x80) != 0
            || (key_state[VK_LCONTROL as usize] & 0x80) != 0
            || (key_state[VK_RCONTROL as usize] & 0x80) != 0;
        let alt_down = (key_state[VK_MENU as usize] & 0x80) != 0
            || (key_state[VK_LMENU as usize] & 0x80) != 0
            || (key_state[VK_RMENU as usize] & 0x80) != 0;
        let caps_on = (key_state[VK_CAPITAL as usize] & 0x01) != 0;
        let numlock_on = (key_state[VK_NUMLOCK as usize] & 0x01) != 0;

        // Numpad digits when NumLock is active (and Shift not cancelling).
        if (VK_NUMPAD0..=VK_NUMPAD9).contains(&vk) {
            if numlock_on && !shift_down && !ctrl_down && !alt_down {
                let digit = (b'0' + (vk - VK_NUMPAD0)) as char;
                return self.apply_dead_key(digit, preserve_state);
            }
            return ToUnicodeResult::None;
        }

        // Ctrl+A..Z control characters (0x01..0x1A), Ctrl+[ (0x1B), Ctrl+\ (0x1C), Ctrl+] (0x1D).
        if ctrl_down && !alt_down {
            let ctrl_ch = match vk {
                VK_A..=VK_Z => Some((vk - VK_A + 1) as char),
                VK_OEM_4 => Some('\x1B'),
                VK_OEM_5 => Some('\x1C'),
                VK_OEM_6 => Some('\x1D'),
                VK_BACK => Some('\x7F'),
                VK_RETURN => Some('\n'),
                _ => None,
            };
            if let Some(c) = ctrl_ch {
                if !preserve_state {
                    self.pending_dead_key = None;
                }
                return ToUnicodeResult::Chars(c.to_string());
            }
            return ToUnicodeResult::None;
        }

        if alt_down && !ctrl_down {
            return ToUnicodeResult::None;
        }

        let base_char = if (VK_A..=VK_Z).contains(&vk) {
            if shift_down ^ caps_on {
                us_shifted_char(vk)
            } else {
                us_unshifted_char(vk)
            }
        } else if shift_down {
            us_shifted_char(vk)
        } else {
            us_unshifted_char(vk)
        };

        let Some(ch) = base_char else {
            return ToUnicodeResult::None;
        };

        // Check dead-key trigger in US-International layout.
        if hkl == HKL_US_INTERNATIONAL && self.pending_dead_key.is_none() {
            if let Some(accent) = DeadAccent::from_char(ch) {
                if !preserve_state {
                    self.pending_dead_key = Some(accent);
                }
                return ToUnicodeResult::DeadKey(accent.spacing_char());
            }
        }

        self.apply_dead_key(ch, preserve_state)
    }

    fn apply_dead_key(&mut self, ch: char, preserve_state: bool) -> ToUnicodeResult {
        if let Some(accent) = self.pending_dead_key {
            if !preserve_state {
                self.pending_dead_key = None;
            }
            if let Some(composed) = accent.compose(ch) {
                ToUnicodeResult::Chars(composed.to_string())
            } else {
                let mut s = String::with_capacity(2);
                s.push(accent.spacing_char());
                s.push(ch);
                ToUnicodeResult::Chars(s)
            }
        } else {
            ToUnicodeResult::Chars(ch.to_string())
        }
    }

    /// Win32 `GetKeyNameTextW` equivalent.
    /// `lparam` bits 16..23 = scan code, bit 24 = extended flag, bit 25 = do-not-care left/right.
    pub fn get_key_name_text(&self, lparam: u32) -> String {
        let scan = ((lparam >> 16) & 0x7F) as u8;
        let extended = ((lparam >> 24) & 1) != 0;
        let dont_care = ((lparam >> 25) & 1) != 0;

        if extended {
            let name = match scan {
                0x1C => "Num Enter",
                0x1D => {
                    if dont_care {
                        "Ctrl"
                    } else {
                        "Right Ctrl"
                    }
                }
                0x35 => "Num /",
                0x37 => "Prnt Scrn",
                0x38 => {
                    if dont_care {
                        "Alt"
                    } else {
                        "Right Alt"
                    }
                }
                0x47 => "Home",
                0x48 => "Up",
                0x49 => "Page Up",
                0x4B => "Left",
                0x4D => "Right",
                0x4F => "End",
                0x50 => "Down",
                0x51 => "Page Down",
                0x52 => "Insert",
                0x53 => "Delete",
                0x5B => "Left Windows",
                0x5C => "Right Windows",
                0x5D => "Application",
                _ => "",
            };
            return name.to_string();
        }

        let name = match scan {
            0x01 => "Esc",
            0x02 => "1",
            0x03 => "2",
            0x04 => "3",
            0x05 => "4",
            0x06 => "5",
            0x07 => "6",
            0x08 => "7",
            0x09 => "8",
            0x0A => "9",
            0x0B => "0",
            0x0C => "-",
            0x0D => "=",
            0x0E => "Backspace",
            0x0F => "Tab",
            0x10 => "Q",
            0x11 => "W",
            0x12 => "E",
            0x13 => "R",
            0x14 => "T",
            0x15 => "Y",
            0x16 => "U",
            0x17 => "I",
            0x18 => "O",
            0x19 => "P",
            0x1A => "[",
            0x1B => "]",
            0x1C => "Enter",
            0x1D => "Ctrl",
            0x1E => "A",
            0x1F => "S",
            0x20 => "D",
            0x21 => "F",
            0x22 => "G",
            0x23 => "H",
            0x24 => "J",
            0x25 => "K",
            0x26 => "L",
            0x27 => ";",
            0x28 => "'",
            0x29 => "`",
            0x2A => "Shift",
            0x2B => "\\",
            0x2C => "Z",
            0x2D => "X",
            0x2E => "C",
            0x2F => "V",
            0x30 => "B",
            0x31 => "N",
            0x32 => "M",
            0x33 => ",",
            0x34 => ".",
            0x35 => "/",
            0x36 => {
                if dont_care {
                    "Shift"
                } else {
                    "Right Shift"
                }
            }
            0x37 => "Num *",
            0x38 => "Alt",
            0x39 => "Space",
            0x3A => "Caps Lock",
            0x3B => "F1",
            0x3C => "F2",
            0x3D => "F3",
            0x3E => "F4",
            0x3F => "F5",
            0x40 => "F6",
            0x41 => "F7",
            0x42 => "F8",
            0x43 => "F9",
            0x44 => "F10",
            0x45 => "Num Lock",
            0x46 => "Scroll Lock",
            0x47 => "Num 7",
            0x48 => "Num 8",
            0x49 => "Num 9",
            0x4A => "Num -",
            0x4B => "Num 4",
            0x4C => "Num 5",
            0x4D => "Num 6",
            0x4E => "Num +",
            0x4F => "Num 1",
            0x50 => "Num 2",
            0x51 => "Num 3",
            0x52 => "Num 0",
            0x53 => "Num Del",
            0x57 => "F11",
            0x58 => "F12",
            _ => "",
        };
        name.to_string()
    }

    /// Win32 `SendInput` (keyboard path): updates sync/async key states, toggle LEDs,
    /// `kbdclass.sys` packet queue, and returns the exact sequence of Win32 keyboard messages
    /// (`WM_KEYDOWN`, `WM_KEYUP`, `WM_SYSKEYDOWN`, `WM_SYSKEYUP`, `WM_CHAR`, `WM_DEADCHAR`).
    pub fn send_input_keyboard(&mut self, inputs: &[KeyboardInput]) -> Vec<KeyboardMessage> {
        let mut out = Vec::new();
        for inp in inputs {
            let is_up = (inp.flags & KEYEVENTF_KEYUP) != 0;

            // KEYEVENTF_UNICODE injects a UTF-16 code unit directly as VK_PACKET + WM_CHAR.
            if (inp.flags & KEYEVENTF_UNICODE) != 0 {
                let lparam = KeyboardMessage::build_lparam(1, 0, false, false, is_up, is_up);
                if is_up {
                    out.push(KeyboardMessage {
                        msg: WM_KEYUP,
                        wparam: VK_PACKET as u32,
                        lparam,
                    });
                } else {
                    out.push(KeyboardMessage {
                        msg: WM_KEYDOWN,
                        wparam: VK_PACKET as u32,
                        lparam,
                    });
                    out.push(KeyboardMessage {
                        msg: WM_CHAR,
                        wparam: inp.scan as u32,
                        lparam,
                    });
                }
                continue;
            }

            let extended_flag = (inp.flags & KEYEVENTF_EXTENDEDKEY) != 0;
            let (vk, scan, extended) = if (inp.flags & KEYEVENTF_SCANCODE) != 0 {
                let sc = (inp.scan & 0x7F) as u8;
                let vk = ps2_set1_to_vk(sc, extended_flag, true);
                (vk, sc, extended_flag)
            } else {
                let vk = (inp.vk & 0xFF) as u8;
                let (mapped_scan, mapped_ext) = vk_to_ps2_set1(vk);
                let sc = if inp.scan != 0 {
                    (inp.scan & 0x7F) as u8
                } else {
                    mapped_scan
                };
                (vk, sc, extended_flag || mapped_ext)
            };

            if vk == 0 {
                continue;
            }

            // Record kbdclass.sys packet.
            let mut kbd_flags = if is_up { KEY_BREAK } else { KEY_MAKE };
            if extended {
                kbd_flags |= KEY_E0;
            }
            self.kbdclass_queue.push_back(KeyboardInputData {
                unit_id: 0,
                make_code: scan as u16,
                flags: kbd_flags,
                reserved: 0,
                extra_information: inp.extra_info as u32,
            });

            let prev_down = (self.key_state[vk as usize] & 0x80) != 0;

            if is_up {
                self.set_key_up(vk);
                self.repeat_counts[vk as usize] = 0;
            } else {
                self.set_key_down(vk, !prev_down);
                let rep = self.repeat_counts[vk as usize].saturating_add(1);
                self.repeat_counts[vk as usize] = rep;
            }

            let alt_down = (self.key_state[VK_MENU as usize] & 0x80) != 0
                || (self.key_state[VK_LMENU as usize] & 0x80) != 0
                || (self.key_state[VK_RMENU as usize] & 0x80) != 0;
            let is_sys = alt_down || vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU || vk == VK_F10;
            let context_alt = alt_down && vk != VK_F10;

            let msg_vk = collapse_lr_vk(vk);
            let repeat = if is_up {
                1
            } else {
                self.repeat_counts[vk as usize].max(1)
            };
            let lparam = KeyboardMessage::build_lparam(
                repeat,
                scan,
                extended,
                context_alt,
                if is_up { true } else { prev_down },
                is_up,
            );

            let msg_id = match (is_sys, is_up) {
                (false, false) => WM_KEYDOWN,
                (false, true) => WM_KEYUP,
                (true, false) => WM_SYSKEYDOWN,
                (true, true) => WM_SYSKEYUP,
            };
            out.push(KeyboardMessage {
                msg: msg_id,
                wparam: msg_vk as u32,
                lparam,
            });

            // TranslateMessage behavior on key down: emit WM_CHAR / WM_DEADCHAR.
            if !is_up {
                let snapshot = self.key_state;
                let hkl = self.active_hkl;
                match self.to_unicode_ex(msg_vk as u32, scan as u32, &snapshot, 0, hkl) {
                    ToUnicodeResult::None => {}
                    ToUnicodeResult::DeadKey(dc) => {
                        out.push(KeyboardMessage {
                            msg: if is_sys { WM_SYSDEADCHAR } else { WM_DEADCHAR },
                            wparam: dc as u32,
                            lparam,
                        });
                    }
                    ToUnicodeResult::Chars(s) => {
                        for ch in s.chars() {
                            out.push(KeyboardMessage {
                                msg: if is_sys { WM_SYSCHAR } else { WM_CHAR },
                                wparam: ch as u32,
                                lparam,
                            });
                        }
                    }
                }
            }
        }
        out
    }

    fn set_key_down(&mut self, vk: u8, fresh_press: bool) {
        self.key_state[vk as usize] |= 0x80;
        self.async_state[vk as usize] |= 0x81;
        if fresh_press {
            self.key_state[vk as usize] ^= 0x01;
        }
        self.sync_generic_modifier(vk);
    }

    fn set_key_up(&mut self, vk: u8) {
        self.key_state[vk as usize] &= !0x80;
        self.async_state[vk as usize] &= !0x80;
        self.sync_generic_modifier(vk);
    }

    fn sync_generic_modifier(&mut self, vk: u8) {
        match vk {
            VK_LSHIFT | VK_RSHIFT => {
                let down = (self.key_state[VK_LSHIFT as usize] & 0x80) != 0
                    || (self.key_state[VK_RSHIFT as usize] & 0x80) != 0;
                self.set_generic_state(VK_SHIFT, down);
            }
            VK_LCONTROL | VK_RCONTROL => {
                let down = (self.key_state[VK_LCONTROL as usize] & 0x80) != 0
                    || (self.key_state[VK_RCONTROL as usize] & 0x80) != 0;
                self.set_generic_state(VK_CONTROL, down);
            }
            VK_LMENU | VK_RMENU => {
                let down = (self.key_state[VK_LMENU as usize] & 0x80) != 0
                    || (self.key_state[VK_RMENU as usize] & 0x80) != 0;
                self.set_generic_state(VK_MENU, down);
            }
            _ => {}
        }
    }

    fn set_generic_state(&mut self, generic_vk: u8, down: bool) {
        if down {
            self.key_state[generic_vk as usize] |= 0x80;
            self.async_state[generic_vk as usize] |= 0x81;
        } else {
            self.key_state[generic_vk as usize] &= !0x80;
            self.async_state[generic_vk as usize] &= !0x80;
        }
    }
}

const fn collapse_lr_vk(vk: u8) -> u8 {
    match vk {
        VK_LSHIFT | VK_RSHIFT => VK_SHIFT,
        VK_LCONTROL | VK_RCONTROL => VK_CONTROL,
        VK_LMENU | VK_RMENU => VK_MENU,
        _ => vk,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ps2_set1_set2_hid_tables_agree() {
        // Check A, Enter, Right Ctrl, Up Arrow, F12.
        assert_eq!(ps2_set1_to_vk(0x1E, false, true), VK_A);
        assert_eq!(ps2_set2_to_vk(0x1C, false, true), VK_A);
        assert_eq!(hid_usage_to_vk(0x04), VK_A);
        assert_eq!(vk_to_hid_usage(VK_A), 0x04);

        assert_eq!(ps2_set1_to_vk(0x1D, true, true), VK_RCONTROL);
        assert_eq!(ps2_set2_to_vk(0x14, true, true), VK_RCONTROL);
        assert_eq!(hid_usage_to_vk(0xE4), VK_RCONTROL);

        assert_eq!(ps2_set1_to_vk(0x48, true, true), VK_UP);
        assert_eq!(ps2_set2_to_vk(0x75, true, true), VK_UP);
        assert_eq!(hid_usage_to_vk(0x52), VK_UP);

        assert_eq!(ps2_set1_to_vk(0x58, false, true), VK_F12);
        assert_eq!(ps2_set2_to_vk(0x07, false, true), VK_F12);
        assert_eq!(hid_usage_to_vk(0x45), VK_F12);
    }

    #[test]
    fn ps2_decoders_handle_extended_and_pause() {
        let mut d1 = Ps2Set1Decoder::new();
        assert_eq!(d1.feed(0xE0), None);
        let ev = d1.feed(0x48).unwrap();
        assert_eq!(ev.vk, VK_UP);
        assert!(ev.extended);
        assert!(!ev.is_break);

        // Pause in Set 1: E1 1D 45
        assert_eq!(d1.feed(0xE1), None);
        assert_eq!(d1.feed(0x1D), None);
        let pause = d1.feed(0x45).unwrap();
        assert_eq!(pause.vk, VK_PAUSE);
        assert!(!pause.is_break);

        let mut d2 = Ps2Set2Decoder::new();
        assert_eq!(d2.feed(0xE0), None);
        assert_eq!(d2.feed(0xF0), None);
        let up_break = d2.feed(0x75).unwrap();
        assert_eq!(up_break.vk, VK_UP);
        assert!(up_break.extended);
        assert!(up_break.is_break);
    }

    #[test]
    fn dead_key_composition_works() {
        let mut kb = KeyboardState::new();
        kb.active_hkl = HKL_US_INTERNATIONAL;
        let state = [0u8; 256];
        // Press ' (VK_OEM_7) -> dead key
        assert_eq!(
            kb.to_unicode_ex(VK_OEM_7 as u32, 0x28, &state, 0, HKL_US_INTERNATIONAL),
            ToUnicodeResult::DeadKey('\'')
        );
        // Press e -> e-acute
        assert_eq!(
            kb.to_unicode_ex(VK_E as u32, 0x12, &state, 0, HKL_US_INTERNATIONAL),
            ToUnicodeResult::Chars("\u{00E9}".to_string())
        );

        // Tilde + n -> n-tilde
        let mut shift_state = [0u8; 256];
        shift_state[VK_SHIFT as usize] = 0x80;
        assert_eq!(
            kb.to_unicode_ex(VK_OEM_3 as u32, 0x29, &shift_state, 0, HKL_US_INTERNATIONAL),
            ToUnicodeResult::DeadKey('~')
        );
        assert_eq!(
            kb.to_unicode_ex(VK_N as u32, 0x31, &state, 0, HKL_US_INTERNATIONAL),
            ToUnicodeResult::Chars("\u{00F1}".to_string())
        );

        // Non-combinable: acute + z -> "'z"
        assert_eq!(
            kb.to_unicode_ex(VK_OEM_7 as u32, 0x28, &state, 0, HKL_US_INTERNATIONAL),
            ToUnicodeResult::DeadKey('\'')
        );
        assert_eq!(
            kb.to_unicode_ex(VK_Z as u32, 0x2C, &state, 0, HKL_US_INTERNATIONAL),
            ToUnicodeResult::Chars("'z".to_string())
        );
    }

    #[test]
    fn send_input_keyboard_lparam_and_leds() {
        let mut kb = KeyboardState::new();
        // Press CapsLock -> toggles LED
        let msgs = kb.send_input_keyboard(&[
            KeyboardInput {
                vk: VK_CAPITAL as u16,
                ..Default::default()
            },
            KeyboardInput {
                vk: VK_CAPITAL as u16,
                flags: KEYEVENTF_KEYUP,
                ..Default::default()
            },
        ]);
        assert_eq!(msgs.len(), 2);
        assert!(kb.leds().caps_lock);
        assert_eq!(kb.leds().to_ps2_byte(), 0x04);

        // Press 'a' twice (repeat) then release -> produces 'A' due to CapsLock
        let msgs = kb.send_input_keyboard(&[
            KeyboardInput {
                vk: VK_A as u16,
                ..Default::default()
            },
            KeyboardInput {
                vk: VK_A as u16,
                ..Default::default()
            },
            KeyboardInput {
                vk: VK_A as u16,
                flags: KEYEVENTF_KEYUP,
                ..Default::default()
            },
        ]);
        // First down: WM_KEYDOWN (repeat 1, prev_down false) + WM_CHAR 'A'
        assert_eq!(msgs[0].msg, WM_KEYDOWN);
        assert_eq!(msgs[0].repeat_count(), 1);
        assert_eq!(msgs[0].scan_code(), 0x1E);
        assert!(!msgs[0].prev_down());
        assert!(!msgs[0].transition_up());
        assert_eq!(msgs[1].msg, WM_CHAR);
        assert_eq!(msgs[1].wparam, 'A' as u32);
        // Second down: WM_KEYDOWN (repeat 2, prev_down true)
        assert_eq!(msgs[2].msg, WM_KEYDOWN);
        assert_eq!(msgs[2].repeat_count(), 2);
        assert!(msgs[2].prev_down());
        // Up: WM_KEYUP (prev_down true, transition_up true)
        assert_eq!(msgs[4].msg, WM_KEYUP);
        assert!(msgs[4].prev_down());
        assert!(msgs[4].transition_up());

        // Async key state saw VK_A pressed
        let async_a = kb.get_async_key_state(VK_A);
        assert_eq!(async_a & 0x0001, 1);
        assert_eq!(kb.get_async_key_state(VK_A) & 0x0001, 0);
    }

    #[test]
    fn map_vk_and_key_name_text() {
        let kb = KeyboardState::new();
        assert_eq!(
            kb.map_virtual_key_ex(VK_A as u32, MapVkType::VkToVsc, HKL_US_ENGLISH),
            0x1E
        );
        assert_eq!(
            kb.map_virtual_key_ex(0x1E, MapVkType::VscToVk, HKL_US_ENGLISH),
            VK_A as u32
        );
        assert_eq!(
            kb.map_virtual_key_ex(VK_A as u32, MapVkType::VkToChar, HKL_US_ENGLISH),
            'A' as u32
        );
        assert_eq!(
            kb.map_virtual_key_ex(0xE01D, MapVkType::VscToVkEx, HKL_US_ENGLISH),
            VK_RCONTROL as u32
        );
        let lparam_rctrl = KeyboardMessage::build_lparam(1, 0x1D, true, false, false, false);
        assert_eq!(kb.get_key_name_text(lparam_rctrl), "Right Ctrl");
    }
}
