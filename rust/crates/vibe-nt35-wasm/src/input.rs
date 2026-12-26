//! NT 3.5 build 782 input driver stack grounded in `/home/dev/src/NT-782/`:
//! - `PRIVATE/NTOS/DD/I8042PRT/I8042PRT.H` (status bits, queue size, typematic limits)
//! - `PUBLIC/SDK/INC/NTDDMOU.H` (`MOUSE_INPUT_DATA` button transition flags, move flags)
//! - `PUBLIC/SDK/INC/NTDDKBD.H` (`KEYBOARD_INPUT_DATA` make/break/E0/E1 flags)
//! - `PRIVATE/NTOS/DD/MOUCLASS/` & `KBDCLASS/` class queues + duplicate-cursor suppression

// I8042PRT.H
pub const DATA_QUEUE_SIZE: usize = 100;
pub const KEYBOARD_SCAN_CODE_SET: u8 = 0x01;
pub const KEYBOARD_TYPE_DEFAULT: u8 = 4;
pub const KEYBOARD_TYPEMATIC_RATE_MIN: u16 = 2;
pub const KEYBOARD_TYPEMATIC_RATE_MAX: u16 = 30;
pub const KEYBOARD_TYPEMATIC_RATE_DEFAULT: u16 = 30;
pub const KEYBOARD_TYPEMATIC_DELAY_MIN: u16 = 250;
pub const KEYBOARD_TYPEMATIC_DELAY_MAX: u16 = 1000;
pub const KEYBOARD_TYPEMATIC_DELAY_DEFAULT: u16 = 250;

// 8042 PS/2 mouse byte 0 status bits (I8042PRT.H)
pub const PS2_LEFT_BUTTON: u8 = 0x01;
pub const PS2_RIGHT_BUTTON: u8 = 0x02;
pub const PS2_MIDDLE_BUTTON: u8 = 0x04;
pub const PS2_SYNC_BIT: u8 = 0x08;
pub const PS2_X_SIGN: u8 = 0x10;
pub const PS2_Y_SIGN: u8 = 0x20;
pub const PS2_X_OVERFLOW: u8 = 0x40;
pub const PS2_Y_OVERFLOW: u8 = 0x80;

// NTDDMOU.H button transition flags
pub const MOUSE_LEFT_BUTTON_DOWN: u32 = 0x0001;
pub const MOUSE_LEFT_BUTTON_UP: u32 = 0x0002;
pub const MOUSE_RIGHT_BUTTON_DOWN: u32 = 0x0004;
pub const MOUSE_RIGHT_BUTTON_UP: u32 = 0x0008;
pub const MOUSE_MIDDLE_BUTTON_DOWN: u32 = 0x0010;
pub const MOUSE_MIDDLE_BUTTON_UP: u32 = 0x0020;

pub const MOUSE_MOVE_RELATIVE: u16 = 0;
pub const MOUSE_MOVE_ABSOLUTE: u16 = 1;

// NTDDKBD.H flags
pub const KEY_MAKE: u16 = 0;
pub const KEY_BREAK: u16 = 1;
pub const KEY_E0: u16 = 2;
pub const KEY_E1: u16 = 4;
pub const KEYBOARD_OVERRUN_MAKE_CODE: u16 = 0xFF;

// Modifier flags
pub const KBD_MOD_SHIFT: u32 = 0x01;
pub const KBD_MOD_CONTROL: u32 = 0x02;
pub const KBD_MOD_ALT: u32 = 0x04;
pub const KBD_MOD_CAPS: u32 = 0x08;

#[derive(Clone, Copy)]
pub struct MouseInputData {
    pub unit_id: u16,
    pub flags: u16,
    pub buttons: u32,
    pub raw_buttons: u32,
    pub last_x: i32,
    pub last_y: i32,
}

impl MouseInputData {
    pub const fn empty() -> Self {
        Self {
            unit_id: 0,
            flags: MOUSE_MOVE_RELATIVE,
            buttons: 0,
            raw_buttons: 0,
            last_x: 0,
            last_y: 0,
        }
    }
}

pub struct MouClassState {
    pub prev_buttons: u8,
    pub x: i32,
    pub y: i32,
    pub screen_w: i32,
    pub screen_h: i32,
    /// When true, the host browser/window cursor is visible so the guest cursor sprite is suppressed.
    pub suppress_guest_cursor: bool,
    pub host_cursor_active: bool,
    pub last_packet: MouseInputData,
    queue: [MouseInputData; DATA_QUEUE_SIZE],
    q_head: usize,
    q_tail: usize,
    q_count: usize,
}

impl MouClassState {
    pub const fn new() -> Self {
        Self {
            prev_buttons: 0,
            x: 320,
            y: 240,
            screen_w: 640,
            screen_h: 480,
            suppress_guest_cursor: true,
            host_cursor_active: true,
            last_packet: MouseInputData::empty(),
            queue: [MouseInputData::empty(); DATA_QUEUE_SIZE],
            q_head: 0,
            q_tail: 0,
            q_count: 0,
        }
    }

    pub fn reset(&mut self, screen_w: i32, screen_h: i32) {
        self.prev_buttons = 0;
        self.screen_w = screen_w.max(1);
        self.screen_h = screen_h.max(1);
        self.x = self.screen_w / 2;
        self.y = self.screen_h / 2;
        self.last_packet = MouseInputData::empty();
        self.q_head = 0;
        self.q_tail = 0;
        self.q_count = 0;
    }

    /// Decode a 3-byte PS/2 i8042 mouse packet into NT `MOUSE_INPUT_DATA`.
    /// Returns 1 if valid and queued, 0 if sync bit missing or overflowed.
    pub fn decode_ps2_packet(&mut self, b0: u8, b1: u8, b2: u8) -> u32 {
        if (b0 & PS2_SYNC_BIT) == 0 {
            return 0;
        }
        if (b0 & (PS2_X_OVERFLOW | PS2_Y_OVERFLOW)) != 0 {
            return 0;
        }
        let dx: i32 = if (b0 & PS2_X_SIGN) != 0 {
            (b1 as i32) - 256
        } else {
            b1 as i32
        };
        let raw_dy: i32 = if (b0 & PS2_Y_SIGN) != 0 {
            (b2 as i32) - 256
        } else {
            b2 as i32
        };
        // PS/2 Y axis increases upward; NT screen Y increases downward.
        let dy: i32 = -raw_dy;

        let cur_buttons = b0 & (PS2_LEFT_BUTTON | PS2_RIGHT_BUTTON | PS2_MIDDLE_BUTTON);
        let diff = cur_buttons ^ self.prev_buttons;
        let mut trans: u32 = 0;
        if (diff & PS2_LEFT_BUTTON) != 0 {
            trans |= if (cur_buttons & PS2_LEFT_BUTTON) != 0 {
                MOUSE_LEFT_BUTTON_DOWN
            } else {
                MOUSE_LEFT_BUTTON_UP
            };
        }
        if (diff & PS2_RIGHT_BUTTON) != 0 {
            trans |= if (cur_buttons & PS2_RIGHT_BUTTON) != 0 {
                MOUSE_RIGHT_BUTTON_DOWN
            } else {
                MOUSE_RIGHT_BUTTON_UP
            };
        }
        if (diff & PS2_MIDDLE_BUTTON) != 0 {
            trans |= if (cur_buttons & PS2_MIDDLE_BUTTON) != 0 {
                MOUSE_MIDDLE_BUTTON_DOWN
            } else {
                MOUSE_MIDDLE_BUTTON_UP
            };
        }
        self.prev_buttons = cur_buttons;

        self.x = (self.x + dx).clamp(0, self.screen_w - 1);
        self.y = (self.y + dy).clamp(0, self.screen_h - 1);

        let pkt = MouseInputData {
            unit_id: 0,
            flags: MOUSE_MOVE_RELATIVE,
            buttons: trans,
            raw_buttons: cur_buttons as u32,
            last_x: dx,
            last_y: dy,
        };
        self.last_packet = pkt;
        self.enqueue(pkt);
        1
    }

    pub fn should_draw_guest_cursor(&self) -> bool {
        !self.suppress_guest_cursor && !self.host_cursor_active
    }

    fn enqueue(&mut self, pkt: MouseInputData) {
        if self.q_count >= DATA_QUEUE_SIZE {
            // Drop oldest to stay bounded like MOUCLASS ring buffer.
            self.q_tail = (self.q_tail + 1) % DATA_QUEUE_SIZE;
            self.q_count -= 1;
        }
        self.queue[self.q_head] = pkt;
        self.q_head = (self.q_head + 1) % DATA_QUEUE_SIZE;
        self.q_count += 1;
    }

    pub fn queue_len(&self) -> usize {
        self.q_count
    }

    pub fn dequeue(&mut self) -> Option<MouseInputData> {
        if self.q_count == 0 {
            return None;
        }
        let pkt = self.queue[self.q_tail];
        self.q_tail = (self.q_tail + 1) % DATA_QUEUE_SIZE;
        self.q_count -= 1;
        Some(pkt)
    }
}

pub struct KbdClassState {
    e0_pending: bool,
    e1_pending: u8,
    pub modifiers: u32,
    pub typematic_rate: u16,
    pub typematic_delay: u16,
    pub last_make_code: u16,
    pub last_flags: u16,
}

impl KbdClassState {
    pub const fn new() -> Self {
        Self {
            e0_pending: false,
            e1_pending: 0,
            modifiers: 0,
            typematic_rate: KEYBOARD_TYPEMATIC_RATE_DEFAULT,
            typematic_delay: KEYBOARD_TYPEMATIC_DELAY_DEFAULT,
            last_make_code: 0,
            last_flags: 0,
        }
    }

    pub fn reset(&mut self) {
        self.e0_pending = false;
        self.e1_pending = 0;
        self.modifiers = 0;
        self.typematic_rate = KEYBOARD_TYPEMATIC_RATE_DEFAULT;
        self.typematic_delay = KEYBOARD_TYPEMATIC_DELAY_DEFAULT;
        self.last_make_code = 0;
        self.last_flags = 0;
    }

    pub fn set_typematic(&mut self, rate: u16, delay: u16) {
        self.typematic_rate = rate.clamp(KEYBOARD_TYPEMATIC_RATE_MIN, KEYBOARD_TYPEMATIC_RATE_MAX);
        self.typematic_delay = delay.clamp(KEYBOARD_TYPEMATIC_DELAY_MIN, KEYBOARD_TYPEMATIC_DELAY_MAX);
    }

    /// Feed one XT Set 1 scancode byte. Returns packed `(flags << 16) | make_code`,
    /// or `0xFFFF_FFFF` when more prefix bytes are needed (E0 / E1).
    pub fn process_scancode(&mut self, raw: u8) -> u32 {
        if raw == 0xE0 {
            self.e0_pending = true;
            return 0xFFFF_FFFF;
        }
        if raw == 0xE1 {
            self.e1_pending = 2;
            return 0xFFFF_FFFF;
        }
        if raw == 0xFF {
            self.last_make_code = KEYBOARD_OVERRUN_MAKE_CODE;
            self.last_flags = KEY_MAKE;
            return KEYBOARD_OVERRUN_MAKE_CODE as u32;
        }
        let is_break = (raw & 0x80) != 0;
        let code = (raw & 0x7F) as u16;
        let mut flags = if is_break { KEY_BREAK } else { KEY_MAKE };
        if self.e0_pending {
            flags |= KEY_E0;
            self.e0_pending = false;
        } else if self.e1_pending > 0 {
            flags |= KEY_E1;
            self.e1_pending -= 1;
        }

        // Update modifier flags matching standard XT Set 1 scancodes.
        match code {
            0x2A | 0x36 => {
                if is_break {
                    self.modifiers &= !KBD_MOD_SHIFT;
                } else {
                    self.modifiers |= KBD_MOD_SHIFT;
                }
            }
            0x1D => {
                if is_break {
                    self.modifiers &= !KBD_MOD_CONTROL;
                } else {
                    self.modifiers |= KBD_MOD_CONTROL;
                }
            }
            0x38 => {
                if is_break {
                    self.modifiers &= !KBD_MOD_ALT;
                } else {
                    self.modifiers |= KBD_MOD_ALT;
                }
            }
            0x3A if !is_break => {
                self.modifiers ^= KBD_MOD_CAPS;
            }
            _ => {}
        }

        self.last_make_code = code;
        self.last_flags = flags;
        ((flags as u32) << 16) | (code as u32)
    }
}
