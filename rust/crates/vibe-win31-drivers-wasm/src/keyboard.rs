//! Windows 3.1 `DRIVERS/KEYBOARD/VKWIN.INC` XT Set 1 scancode to `VK_*`
//! translation and modifier state tracking.

pub const MOD_SHIFT: u8 = 0x01;
pub const MOD_CONTROL: u8 = 0x02;
pub const MOD_MENU: u8 = 0x04;
pub const MOD_CAPITAL: u8 = 0x08;
pub const MOD_NUMLOCK: u8 = 0x10;

pub const VK_BACK: u8 = 0x08;
pub const VK_TAB: u8 = 0x09;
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
pub const VK_SNAPSHOT: u8 = 0x2C;
pub const VK_INSERT: u8 = 0x2D;
pub const VK_DELETE: u8 = 0x2E;
pub const VK_NUMLOCK: u8 = 0x90;
pub const VK_SCROLL: u8 = 0x91;

/// Map XT Set 1 make code (0x00..=0x7F) to Win3.1 `VK_*`.
pub fn scancode_to_vk(scancode: u8, extended: bool) -> u8 {
    let code = scancode & 0x7F;
    if extended {
        return match code {
            0x1C => VK_RETURN,
            0x1D => VK_CONTROL,
            0x35 => 0x6F, // VK_DIVIDE
            0x37 => VK_SNAPSHOT,
            0x38 => VK_MENU,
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
            _ => 0,
        };
    }

    match code {
        0x01 => VK_ESCAPE,
        0x02 => b'1',
        0x03 => b'2',
        0x04 => b'3',
        0x05 => b'4',
        0x06 => b'5',
        0x07 => b'6',
        0x08 => b'7',
        0x09 => b'8',
        0x0A => b'9',
        0x0B => b'0',
        0x0C => 0xBD, // OEM minus
        0x0D => 0xBB, // OEM plus
        0x0E => VK_BACK,
        0x0F => VK_TAB,
        0x10 => b'Q',
        0x11 => b'W',
        0x12 => b'E',
        0x13 => b'R',
        0x14 => b'T',
        0x15 => b'Y',
        0x16 => b'U',
        0x17 => b'I',
        0x18 => b'O',
        0x19 => b'P',
        0x1A => 0xDB,
        0x1B => 0xDD,
        0x1C => VK_RETURN,
        0x1D => VK_CONTROL,
        0x1E => b'A',
        0x1F => b'S',
        0x20 => b'D',
        0x21 => b'F',
        0x22 => b'G',
        0x23 => b'H',
        0x24 => b'J',
        0x25 => b'K',
        0x26 => b'L',
        0x27 => 0xBA,
        0x28 => 0xDE,
        0x29 => 0xC0,
        0x2A => VK_SHIFT,
        0x2B => 0xDC,
        0x2C => b'Z',
        0x2D => b'X',
        0x2E => b'C',
        0x2F => b'V',
        0x30 => b'B',
        0x31 => b'N',
        0x32 => b'M',
        0x33 => 0xBC,
        0x34 => 0xBE,
        0x35 => 0xBF,
        0x36 => VK_SHIFT,
        0x37 => 0x6A, // VK_MULTIPLY
        0x38 => VK_MENU,
        0x39 => VK_SPACE,
        0x3A => VK_CAPITAL,
        0x3B..=0x44 => 0x70 + (code - 0x3B), // VK_F1..=VK_F10
        0x45 => VK_NUMLOCK,
        0x46 => VK_SCROLL,
        0x47 => VK_HOME,
        0x48 => VK_UP,
        0x49 => VK_PRIOR,
        0x4A => 0x6D, // VK_SUBTRACT
        0x4B => VK_LEFT,
        0x4C => 0x65, // VK_NUMPAD5
        0x4D => VK_RIGHT,
        0x4E => 0x6B, // VK_ADD
        0x4F => VK_END,
        0x50 => VK_DOWN,
        0x51 => VK_NEXT,
        0x52 => VK_INSERT,
        0x53 => VK_DELETE,
        0x57 => 0x7A, // VK_F11
        0x58 => 0x7B, // VK_F12
        _ => 0,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct KeyboardState {
    pub modifiers: u8,
    e0_prefix: bool,
}

impl KeyboardState {
    pub const fn new() -> Self {
        Self {
            modifiers: 0,
            e0_prefix: false,
        }
    }

    pub fn reset(&mut self) {
        self.modifiers = 0;
        self.e0_prefix = false;
    }

    /// Process a raw XT Set 1 scancode byte.
    /// Returns `(vk, is_break, modifiers)` packed as `vk | (is_break << 8) | (modifiers << 16)`.
    /// Returns 0 for prefix byte `0xE0`.
    pub fn process_scancode(&mut self, raw: u8) -> u32 {
        if raw == 0xE0 {
            self.e0_prefix = true;
            return 0;
        }
        let extended = self.e0_prefix;
        self.e0_prefix = false;
        let is_break = (raw & 0x80) != 0;
        let vk = scancode_to_vk(raw & 0x7F, extended);

        match vk {
            VK_SHIFT => {
                if is_break {
                    self.modifiers &= !MOD_SHIFT;
                } else {
                    self.modifiers |= MOD_SHIFT;
                }
            }
            VK_CONTROL => {
                if is_break {
                    self.modifiers &= !MOD_CONTROL;
                } else {
                    self.modifiers |= MOD_CONTROL;
                }
            }
            VK_MENU => {
                if is_break {
                    self.modifiers &= !MOD_MENU;
                } else {
                    self.modifiers |= MOD_MENU;
                }
            }
            VK_CAPITAL if !is_break => {
                self.modifiers ^= MOD_CAPITAL;
            }
            VK_NUMLOCK if !is_break => {
                self.modifiers ^= MOD_NUMLOCK;
            }
            _ => {}
        }

        (vk as u32) | ((is_break as u32) << 8) | ((self.modifiers as u32) << 16)
    }
}
