//! Standalone Rust/WASM port of CuteMouse 1.9 INT 33h mouse driver logic.
//!
//! Derived from CuteMouse 1.9 `CTMOUSE.ASM` (Nagy Daniel, GPL-2.0):
//! - Reported MS driver version 7.05 (`driverversion equ 705h`)
//! - CuteMouse version 1.9 (`CTMVER equ <"1.9">`)
//! - INT 33h functions 0x0000..=0x0024, 0x0026, 0x0027, 0x002A, 0x0031, 0x0032
//! - WheelAPI extension: AX=0x0011 returns AX=0x574D ('WM') and CX capability bits,
//!   and wheel counter in BH on AX=0x0003/0x0005/0x0006
//! - Mickey-to-pixel ratio (`mickey8`, default 8x16) with rounding remainder (`rounderr`)
//! - Double-speed threshold (default 64 mickeys/sec)
//! - Default 16x16 graphics cursor masks and hotspot from `CTMOUSE.ASM`
//! - Software/hardware text cursor masks and scanlines (`startscan`/`endscan`, default 0x77FF/0x7700)
//! - User event handler callback registration and exchange (AX=0x000C, AX=0x0014)
//! - Driver state save/restore (AX=0x0015, AX=0x0016, AX=0x0017)
//! - Disable/enable (AX=0x001F, AX=0x0020) and software reset (AX=0x0021)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CTM_VERSION_MAJOR: u8 = 1;
pub const CTM_VERSION_MINOR: u8 = 9;
pub const CTM_VERSION_PACKED: u32 = ((CTM_VERSION_MAJOR as u32) << 8) | (CTM_VERSION_MINOR as u32);
pub const MS_DRIVER_VERSION: u16 = 0x0705;

pub const WHEEL_API_MAGIC: u16 = 0x574D; // 'WM'
pub const WHEEL_API_CAP_WHEEL: u16 = 0x0001;

pub const DEFAULT_MICKEY8_X: u16 = 8;
pub const DEFAULT_MICKEY8_Y: u16 = 16;
pub const DEFAULT_DOUBLE_SPEED: u16 = 64;
pub const DEFAULT_TEXT_SCREEN_MASK: u16 = 0x77FF;
pub const DEFAULT_TEXT_CURSOR_MASK: u16 = 0x7700;

/// Active advanced function bitmask reported by INT 33h AX=0x0032
/// matching `CTMOUSE.ASM`: bits for 0x26, 0x27, 0x2A, 0x31, 0x32.
pub const ADVANCED_FUNCS_MASK: u16 = 0b0110_0100_0000_1100;

/// Serialized driver state buffer size returned by AX=0x0015.
pub const SAVE_STATE_SIZE: usize = 160;
const SAVE_STATE_MAGIC: [u8; 4] = *b"CT19";

/// Default 16x16 arrow screen mask (AND mask) from CuteMouse 1.9 `CTMOUSE.ASM`.
pub const DEFAULT_SCREEN_MASK: [u16; 16] = [
    0b0011_1111_1111_1111,
    0b0001_1111_1111_1111,
    0b0000_1111_1111_1111,
    0b0000_0111_1111_1111,
    0b0000_0011_1111_1111,
    0b0000_0001_1111_1111,
    0b0000_0000_1111_1111,
    0b0000_0000_0111_1111,
    0b0000_0000_0011_1111,
    0b0000_0000_0001_1111,
    0b0000_0001_1111_1111,
    0b0000_0000_1111_1111,
    0b0011_0000_1111_1111,
    0b1111_1000_0111_1111,
    0b1111_1000_0111_1111,
    0b1111_1100_1111_1111,
];

/// Default 16x16 arrow cursor mask (XOR mask) from CuteMouse 1.9 `CTMOUSE.ASM`.
pub const DEFAULT_CURSOR_MASK: [u16; 16] = [
    0b0000_0000_0000_0000,
    0b0100_0000_0000_0000,
    0b0110_0000_0000_0000,
    0b0111_0000_0000_0000,
    0b0111_1000_0000_0000,
    0b0111_1100_0000_0000,
    0b0111_1110_0000_0000,
    0b0111_1111_0000_0000,
    0b0111_1111_1000_0000,
    0b0111_1100_0000_0000,
    0b0110_1100_0000_0000,
    0b0100_0110_0000_0000,
    0b0000_0110_0000_0000,
    0b0000_0011_0000_0000,
    0b0000_0011_0000_0000,
    0b0000_0000_0000_0000,
];

#[derive(Clone, Copy, Debug, Default)]
pub struct Int33Regs {
    pub ax: u16,
    pub bx: u16,
    pub cx: u16,
    pub dx: u16,
    pub si: u16,
    pub di: u16,
    pub es: u16,
}

#[derive(Clone, Debug)]
pub struct CuteMouseState {
    pub x: i32,
    pub y: i32,
    pub gran_x: i32,
    pub gran_y: i32,
    pub min_x: i32,
    pub max_x: i32,
    pub min_y: i32,
    pub max_y: i32,
    pub granu_x: i32,
    pub granu_y: i32,
    pub buttons: u8,
    pub wheel_delta: i8,
    pub wheel_caps: u16,
    pub cursor_visible: i32,
    pub cursor_type: u8,
    pub start_scan: u16,
    pub end_scan: u16,
    pub hotspot_x: i16,
    pub hotspot_y: i16,
    pub screen_mask: [u16; 16],
    pub cursor_mask: [u16; 16],
    pub mickey8_x: u16,
    pub mickey8_y: u16,
    pub double_speed: u16,
    pub mickey_x: i32,
    pub mickey_y: i32,
    pub rounderr_x: i32,
    pub rounderr_y: i32,
    pub user_mask: u16,
    pub user_seg: u16,
    pub user_off: u16,
    pub pending_event_mask: u16,
    pub press_count: [u16; 3],
    pub release_count: [u16; 3],
    pub last_press_x: [i32; 3],
    pub last_press_y: [i32; 3],
    pub last_release_x: [i32; 3],
    pub last_release_y: [i32; 3],
    pub update_left: i32,
    pub update_top: i32,
    pub update_right: i32,
    pub update_bottom: i32,
    pub disabled: bool,
    pub display_page: u8,
    pub language: u8,
    pub mouse_type: u8,
    pub irq: u8,
    pub button_count: u16,
}

impl CuteMouseState {
    pub const fn new() -> Self {
        Self {
            x: 320,
            y: 100,
            gran_x: 320,
            gran_y: 100,
            min_x: 0,
            max_x: 639,
            min_y: 0,
            max_y: 199,
            granu_x: -1,
            granu_y: -1,
            buttons: 0,
            wheel_delta: 0,
            wheel_caps: WHEEL_API_CAP_WHEEL,
            cursor_visible: -1,
            cursor_type: 0,
            start_scan: DEFAULT_TEXT_SCREEN_MASK,
            end_scan: DEFAULT_TEXT_CURSOR_MASK,
            hotspot_x: 0,
            hotspot_y: 0,
            screen_mask: DEFAULT_SCREEN_MASK,
            cursor_mask: DEFAULT_CURSOR_MASK,
            mickey8_x: DEFAULT_MICKEY8_X,
            mickey8_y: DEFAULT_MICKEY8_Y,
            double_speed: DEFAULT_DOUBLE_SPEED,
            mickey_x: 0,
            mickey_y: 0,
            rounderr_x: 0,
            rounderr_y: 0,
            user_mask: 0,
            user_seg: 0,
            user_off: 0,
            pending_event_mask: 0,
            press_count: [0; 3],
            release_count: [0; 3],
            last_press_x: [0; 3],
            last_press_y: [0; 3],
            last_release_x: [0; 3],
            last_release_y: [0; 3],
            update_left: 0,
            update_top: 0,
            update_right: -1,
            update_bottom: -1,
            disabled: false,
            display_page: 0,
            language: 0,
            mouse_type: 4, // PS/2
            irq: 0,        // PS/2
            button_count: 3,
        }
    }

    /// CuteMouse 1.9 `softreset_21`: restores defaults without changing `disabled`.
    pub fn soft_reset(&mut self) {
        self.mickey8_x = DEFAULT_MICKEY8_X;
        self.mickey8_y = DEFAULT_MICKEY8_Y;
        self.double_speed = DEFAULT_DOUBLE_SPEED;
        self.cursor_type = 0;
        self.start_scan = DEFAULT_TEXT_SCREEN_MASK;
        self.end_scan = DEFAULT_TEXT_CURSOR_MASK;
        self.hotspot_x = 0;
        self.hotspot_y = 0;
        self.screen_mask = DEFAULT_SCREEN_MASK;
        self.cursor_mask = DEFAULT_CURSOR_MASK;
        self.cursor_visible = -1;
        self.min_x = 0;
        self.min_y = 0;
        self.x = (self.max_x + 1) / 2;
        self.y = (self.max_y + 1) / 2;
        self.gran_x = self.x & self.granu_x;
        self.gran_y = self.y & self.granu_y;
        self.rounderr_x = 0;
        self.rounderr_y = 0;
        self.mickey_x = 0;
        self.mickey_y = 0;
        self.wheel_delta = 0;
        self.buttons = 0;
        self.user_mask = 0;
        self.user_seg = 0;
        self.user_off = 0;
        self.pending_event_mask = 0;
        self.press_count = [0; 3];
        self.release_count = [0; 3];
        self.last_press_x = [0; 3];
        self.last_press_y = [0; 3];
        self.last_release_x = [0; 3];
        self.last_release_y = [0; 3];
        self.update_left = 0;
        self.update_top = 0;
        self.update_right = -1;
        self.update_bottom = -1;
    }

    /// CuteMouse 1.9 `resetdriver_00`: software reset + enable driver.
    pub fn reset(&mut self) {
        self.disabled = false;
        self.soft_reset();
    }

    /// Applies relative mickey delta along one axis using CuteMouse `mickey8` ratio,
    /// rounding remainder (`rounderr`), and double-speed threshold doubling.
    fn apply_axis_mickey(
        raw_delta: i32,
        mickey8: u16,
        double_speed: u16,
        granu_mask: i32,
        min_v: i32,
        max_v: i32,
        pos: &mut i32,
        gran_pos: &mut i32,
        mickey_acc: &mut i32,
        round_err: &mut i32,
    ) -> bool {
        if raw_delta == 0 {
            return false;
        }
        let abs_d = raw_delta.abs();
        let scaled = if double_speed > 0 && abs_d > double_speed as i32 {
            raw_delta.saturating_mul(2)
        } else {
            raw_delta
        };
        *mickey_acc = mickey_acc.saturating_add(scaled);
        let ratio = (mickey8.max(1)) as i32;
        let num = scaled.saturating_mul(8).saturating_add(*round_err);
        let delta_px = num / ratio;
        *round_err = num % ratio;
        let next = pos.saturating_add(delta_px).clamp(min_v, max_v.max(min_v));
        *pos = next;
        *gran_pos = next & granu_mask;
        true
    }

    /// Processes a relative mickey packet with button state and wheel delta.
    /// Returns the INT 33h event mask for any registered user interrupt handler.
    pub fn motion(&mut self, dx: i32, dy: i32, buttons: u8, wheel: i8) -> u16 {
        if self.disabled {
            return 0;
        }
        let moved_x = Self::apply_axis_mickey(
            dx,
            self.mickey8_x,
            self.double_speed,
            self.granu_x,
            self.min_x,
            self.max_x,
            &mut self.x,
            &mut self.gran_x,
            &mut self.mickey_x,
            &mut self.rounderr_x,
        );
        let moved_y = Self::apply_axis_mickey(
            dy,
            self.mickey8_y,
            self.double_speed,
            self.granu_y,
            self.min_y,
            self.max_y,
            &mut self.y,
            &mut self.gran_y,
            &mut self.mickey_y,
            &mut self.rounderr_y,
        );

        let mut event_mask: u16 = 0;
        if moved_x || moved_y {
            event_mask |= 0x0001;
        }

        let new_buttons = buttons & 0x07;
        for b in 0..3 {
            let bit = 1u8 << b;
            let was_down = (self.buttons & bit) != 0;
            let is_down = (new_buttons & bit) != 0;
            if !was_down && is_down {
                self.press_count[b] = self.press_count[b].wrapping_add(1);
                self.last_press_x[b] = self.gran_x;
                self.last_press_y[b] = self.gran_y;
                event_mask |= match b {
                    0 => 0x0002,
                    1 => 0x0008,
                    _ => 0x0020,
                };
            } else if was_down && !is_down {
                self.release_count[b] = self.release_count[b].wrapping_add(1);
                self.last_release_x[b] = self.gran_x;
                self.last_release_y[b] = self.gran_y;
                event_mask |= match b {
                    0 => 0x0004,
                    1 => 0x0010,
                    _ => 0x0040,
                };
            }
        }
        self.buttons = new_buttons;

        if wheel != 0 {
            self.wheel_delta = self.wheel_delta.saturating_add(wheel);
            event_mask |= 0x0080;
        }

        if (event_mask & self.user_mask) != 0 && (self.user_seg != 0 || self.user_off != 0) {
            self.pending_event_mask |= event_mask & self.user_mask;
        }
        event_mask
    }

    pub fn set_position(&mut self, x: i32, y: i32) {
        self.rounderr_x = 0;
        self.rounderr_y = 0;
        self.x = x.clamp(self.min_x, self.max_x.max(self.min_x));
        self.y = y.clamp(self.min_y, self.max_y.max(self.min_y));
        self.gran_x = self.x & self.granu_x;
        self.gran_y = self.y & self.granu_y;
    }

    pub fn set_graphics_cursor(&mut self, hx: i16, hy: i16, screen: [u16; 16], cursor: [u16; 16]) {
        self.hotspot_x = hx;
        self.hotspot_y = hy;
        self.screen_mask = screen;
        self.cursor_mask = cursor;
    }

    pub fn set_text_cursor(&mut self, is_hw: bool, start_scan: u16, end_scan: u16) {
        self.cursor_type = if is_hw { 1 } else { 0 };
        self.start_scan = start_scan;
        self.end_scan = end_scan;
    }

    #[inline]
    pub fn take_wheel_delta(&mut self) -> i8 {
        let d = self.wheel_delta;
        self.wheel_delta = 0;
        d
    }

    pub fn save_state(&self, out: &mut [u8]) -> usize {
        if out.len() < SAVE_STATE_SIZE {
            return 0;
        }
        let mut cur = 0usize;
        let put = |buf: &mut [u8], pos: &mut usize, bytes: &[u8]| {
            buf[*pos..*pos + bytes.len()].copy_from_slice(bytes);
            *pos += bytes.len();
        };
        put(out, &mut cur, &SAVE_STATE_MAGIC);
        put(out, &mut cur, &self.x.to_le_bytes());
        put(out, &mut cur, &self.y.to_le_bytes());
        put(out, &mut cur, &self.min_x.to_le_bytes());
        put(out, &mut cur, &self.max_x.to_le_bytes());
        put(out, &mut cur, &self.min_y.to_le_bytes());
        put(out, &mut cur, &self.max_y.to_le_bytes());
        put(out, &mut cur, &self.cursor_visible.to_le_bytes());
        put(out, &mut cur, &self.mickey8_x.to_le_bytes());
        put(out, &mut cur, &self.mickey8_y.to_le_bytes());
        put(out, &mut cur, &self.double_speed.to_le_bytes());
        put(out, &mut cur, &self.start_scan.to_le_bytes());
        put(out, &mut cur, &self.end_scan.to_le_bytes());
        put(out, &mut cur, &self.hotspot_x.to_le_bytes());
        put(out, &mut cur, &self.hotspot_y.to_le_bytes());
        put(out, &mut cur, &[self.cursor_type, self.buttons, self.wheel_delta as u8, self.disabled as u8]);
        put(out, &mut cur, &self.user_mask.to_le_bytes());
        put(out, &mut cur, &self.user_seg.to_le_bytes());
        put(out, &mut cur, &self.user_off.to_le_bytes());
        put(out, &mut cur, &[self.display_page, self.language]);
        for i in 0..16 {
            put(out, &mut cur, &self.screen_mask[i].to_le_bytes());
        }
        for i in 0..16 {
            put(out, &mut cur, &self.cursor_mask[i].to_le_bytes());
        }
        put(out, &mut cur, &self.mickey_x.to_le_bytes());
        put(out, &mut cur, &self.mickey_y.to_le_bytes());
        put(out, &mut cur, &self.rounderr_x.to_le_bytes());
        put(out, &mut cur, &self.rounderr_y.to_le_bytes());
        for i in 0..3 {
            put(out, &mut cur, &self.press_count[i].to_le_bytes());
            put(out, &mut cur, &self.release_count[i].to_le_bytes());
        }
        while cur < SAVE_STATE_SIZE {
            out[cur] = 0;
            cur += 1;
        }
        SAVE_STATE_SIZE
    }

    pub fn restore_state(&mut self, buf: &[u8]) -> bool {
        if buf.len() < SAVE_STATE_SIZE || buf[0..4] != SAVE_STATE_MAGIC {
            return false;
        }
        let mut cur = 4usize;
        let get_u16 = |b: &[u8], p: &mut usize| -> u16 {
            let v = u16::from_le_bytes([b[*p], b[*p + 1]]);
            *p += 2;
            v
        };
        let get_i32 = |b: &[u8], p: &mut usize| -> i32 {
            let v = i32::from_le_bytes([b[*p], b[*p + 1], b[*p + 2], b[*p + 3]]);
            *p += 4;
            v
        };
        self.x = get_i32(buf, &mut cur);
        self.y = get_i32(buf, &mut cur);
        self.min_x = get_i32(buf, &mut cur);
        self.max_x = get_i32(buf, &mut cur);
        self.min_y = get_i32(buf, &mut cur);
        self.max_y = get_i32(buf, &mut cur);
        self.cursor_visible = get_i32(buf, &mut cur);
        self.mickey8_x = get_u16(buf, &mut cur).max(1);
        self.mickey8_y = get_u16(buf, &mut cur).max(1);
        self.double_speed = get_u16(buf, &mut cur);
        self.start_scan = get_u16(buf, &mut cur);
        self.end_scan = get_u16(buf, &mut cur);
        self.hotspot_x = get_u16(buf, &mut cur) as i16;
        self.hotspot_y = get_u16(buf, &mut cur) as i16;
        self.cursor_type = buf[cur];
        self.buttons = buf[cur + 1] & 0x07;
        self.wheel_delta = buf[cur + 2] as i8;
        self.disabled = buf[cur + 3] != 0;
        cur += 4;
        self.user_mask = get_u16(buf, &mut cur);
        self.user_seg = get_u16(buf, &mut cur);
        self.user_off = get_u16(buf, &mut cur);
        self.display_page = buf[cur];
        self.language = buf[cur + 1];
        cur += 2;
        for i in 0..16 {
            self.screen_mask[i] = get_u16(buf, &mut cur);
        }
        for i in 0..16 {
            self.cursor_mask[i] = get_u16(buf, &mut cur);
        }
        self.mickey_x = get_i32(buf, &mut cur);
        self.mickey_y = get_i32(buf, &mut cur);
        self.rounderr_x = get_i32(buf, &mut cur);
        self.rounderr_y = get_i32(buf, &mut cur);
        for i in 0..3 {
            self.press_count[i] = get_u16(buf, &mut cur);
            self.release_count[i] = get_u16(buf, &mut cur);
        }
        self.gran_x = self.x & self.granu_x;
        self.gran_y = self.y & self.granu_y;
        true
    }

    pub fn int33_dispatch(&mut self, r: &mut Int33Regs) {
        match r.ax {
            0x0000 => {
                // Reset driver and read status
                self.reset();
                r.ax = 0xFFFF;
                r.bx = self.button_count;
            }
            0x0001 => {
                // Show mouse cursor
                self.update_left = 0;
                self.update_top = 0;
                self.update_right = -1;
                self.update_bottom = -1;
                self.cursor_visible = (self.cursor_visible + 1).min(0);
            }
            0x0002 => {
                // Hide mouse cursor
                self.cursor_visible = self.cursor_visible.saturating_sub(1);
            }
            0x0003 => {
                // Get position, button status (BL), and wheel counter (BH)
                let wheel = self.take_wheel_delta() as u8;
                r.bx = ((wheel as u16) << 8) | (self.buttons as u16);
                r.cx = self.gran_x as u16;
                r.dx = self.gran_y as u16;
            }
            0x0004 => {
                // Set mouse cursor position
                let cx = r.cx as i16 as i32;
                let dx = r.dx as i16 as i32;
                self.set_position(cx, dx);
            }
            0x0005 => {
                // Get button press data; BH carries signed wheel delta
                let b = (r.bx as usize).min(2);
                let wheel = self.take_wheel_delta() as u8;
                let count = self.press_count[b];
                r.ax = self.buttons as u16;
                r.bx = ((wheel as u16) << 8) | (count & 0x00FF);
                r.cx = self.last_press_x[b] as u16;
                r.dx = self.last_press_y[b] as u16;
                self.press_count[b] = 0;
            }
            0x0006 => {
                // Get button release data; BH carries signed wheel delta
                let b = (r.bx as usize).min(2);
                let wheel = self.take_wheel_delta() as u8;
                let count = self.release_count[b];
                r.ax = self.buttons as u16;
                r.bx = ((wheel as u16) << 8) | (count & 0x00FF);
                r.cx = self.last_release_x[b] as u16;
                r.dx = self.last_release_y[b] as u16;
                self.release_count[b] = 0;
            }
            0x0007 => {
                // Define horizontal cursor range
                let a = r.cx as i16 as i32;
                let b = r.dx as i16 as i32;
                self.min_x = a.min(b);
                self.max_x = a.max(b);
                self.set_position(self.x, self.y);
            }
            0x0008 => {
                // Define vertical cursor range
                let a = r.cx as i16 as i32;
                let b = r.dx as i16 as i32;
                self.min_y = a.min(b);
                self.max_y = a.max(b);
                self.set_position(self.x, self.y);
            }
            0x0009 => {
                // Define graphics cursor hotspot (mask bitmap copied via ctm_set_cursor_masks)
                self.hotspot_x = r.bx as i16;
                self.hotspot_y = r.cx as i16;
            }
            0x000A => {
                // Define text cursor (BX=0 software, nonzero hardware)
                self.set_text_cursor(r.bx != 0, r.cx, r.dx);
            }
            0x000B => {
                // Read motion counters (signed 16-bit mickeys since last call)
                let mx = self.mickey_x.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16;
                let my = self.mickey_y.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16;
                r.cx = mx;
                r.dx = my;
                self.mickey_x = 0;
                self.mickey_y = 0;
            }
            0x000C => {
                // Define user interrupt routine
                self.user_mask = r.cx;
                self.user_seg = r.es;
                self.user_off = r.dx;
            }
            0x000F => {
                // Set mickeys per 8 pixels ratio (ignore zero, per FOOLPROOF in CTMOUSE.ASM)
                if r.cx != 0 && r.dx != 0 {
                    self.mickey8_x = r.cx;
                    self.mickey8_y = r.dx;
                }
            }
            0x0010 => {
                // Define screen region for updating
                let x1 = r.cx as i16 as i32;
                let y1 = r.dx as i16 as i32;
                let x2 = r.si as i16 as i32;
                let y2 = r.di as i16 as i32;
                self.update_left = x1.min(x2);
                self.update_right = x1.max(x2);
                self.update_top = y1.min(y2);
                self.update_bottom = y1.max(y2);
            }
            0x0011 => {
                // CuteMouse WheelAPI check
                r.ax = WHEEL_API_MAGIC;
                r.bx = 0x0000;
                r.cx = self.wheel_caps;
            }
            0x0013 => {
                // Define double-speed threshold (0 resets to default 64)
                self.double_speed = if r.dx == 0 {
                    DEFAULT_DOUBLE_SPEED
                } else {
                    r.dx
                };
            }
            0x0014 => {
                // Exchange user interrupt routines
                let old_mask = self.user_mask;
                let old_seg = self.user_seg;
                let old_off = self.user_off;
                self.user_mask = r.cx;
                self.user_seg = r.es;
                self.user_off = r.dx;
                r.cx = old_mask;
                r.es = old_seg;
                r.dx = old_off;
            }
            0x0015 => {
                // Return driver state storage requirement
                r.bx = SAVE_STATE_SIZE as u16;
            }
            0x001A => {
                // Set mouse sensitivity (mickey ratios + double-speed threshold)
                if r.bx != 0 {
                    self.mickey8_x = r.bx;
                }
                if r.cx != 0 {
                    self.mickey8_y = r.cx;
                }
                self.double_speed = if r.dx == 0 {
                    DEFAULT_DOUBLE_SPEED
                } else {
                    r.dx
                };
            }
            0x001B => {
                // Get mouse sensitivity
                r.bx = self.mickey8_x;
                r.cx = self.mickey8_y;
                r.dx = self.double_speed;
            }
            0x001D => {
                // Define display page number
                self.display_page = r.bx as u8;
            }
            0x001E => {
                // Get display page number
                r.bx = self.display_page as u16;
            }
            0x001F => {
                // Disable mouse driver
                self.disabled = true;
                self.buttons = 0;
                self.cursor_visible = -1;
                r.ax = 0x001F;
            }
            0x0020 => {
                // Enable mouse driver
                self.disabled = false;
                r.ax = 0x0020;
            }
            0x0021 => {
                // Software reset
                self.soft_reset();
                r.ax = 0xFFFF;
                r.bx = self.button_count;
            }
            0x0023 => {
                // Get language for messages
                r.bx = self.language as u16;
            }
            0x0024 => {
                // Get software version, mouse type, IRQ (CuteMouse 1.9 reports MS 7.05)
                r.bx = MS_DRIVER_VERSION;
                r.cx = ((self.mouse_type as u16) << 8) | (self.irq as u16);
            }
            0x0026 => {
                // Get maximum virtual coordinates
                r.bx = if self.disabled { 1 } else { 0 };
                r.cx = self.max_x as u16;
                r.dx = self.max_y as u16;
            }
            0x0027 => {
                // Get screen/cursor masks and mickey counters
                r.ax = self.start_scan;
                r.bx = self.end_scan;
                r.cx = self.mickey_x.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16;
                r.dx = self.mickey_y.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16;
                self.mickey_x = 0;
                self.mickey_y = 0;
            }
            0x002A => {
                // Get cursor hot spot
                let hide_cnt = if self.cursor_visible >= 0 {
                    0u16
                } else {
                    (-self.cursor_visible) as u16
                };
                r.ax = hide_cnt;
                r.bx = self.hotspot_x as u16;
                r.cx = self.hotspot_y as u16;
                r.dx = self.mouse_type as u16;
            }
            0x0031 => {
                // Get current minimum/maximum virtual coordinates
                r.ax = self.min_x as u16;
                r.bx = self.min_y as u16;
                r.cx = self.max_x as u16;
                r.dx = self.max_y as u16;
            }
            0x0032 => {
                // Get supported advanced functions flag
                r.ax = ADVANCED_FUNCS_MASK;
                r.bx = 0;
                r.cx = 0;
                r.dx = 0;
            }
            _ => {}
        }
    }
}

static mut STATE: CuteMouseState = CuteMouseState::new();
static mut LAST_REGS: Int33Regs = Int33Regs {
    ax: 0,
    bx: 0,
    cx: 0,
    dx: 0,
    si: 0,
    di: 0,
    es: 0,
};
static mut SCRATCH: [u8; SAVE_STATE_SIZE] = [0; SAVE_STATE_SIZE];

#[unsafe(no_mangle)]
pub extern "C" fn ctm_version() -> u32 {
    CTM_VERSION_PACKED
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_driver_version() -> u32 {
    MS_DRIVER_VERSION as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_state_size() -> u32 {
    SAVE_STATE_SIZE as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_state_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(SCRATCH) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_reset() {
    unsafe { (*core::ptr::addr_of_mut!(STATE)).reset(); }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_soft_reset() {
    unsafe { (*core::ptr::addr_of_mut!(STATE)).soft_reset(); }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_motion(dx: i32, dy: i32, buttons: u32, wheel: i32) -> u32 {
    unsafe {
        (*core::ptr::addr_of_mut!(STATE)).motion(dx, dy, buttons as u8, wheel.clamp(-128, 127) as i8) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_set_pos(x: i32, y: i32) {
    unsafe { (*core::ptr::addr_of_mut!(STATE)).set_position(x, y); }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_set_range(axis: u32, min_v: i32, max_v: i32) {
    unsafe {
        let s = &mut *core::ptr::addr_of_mut!(STATE);
        if axis == 0 {
            s.min_x = min_v.min(max_v);
            s.max_x = min_v.max(max_v);
        } else {
            s.min_y = min_v.min(max_v);
            s.max_y = min_v.max(max_v);
        }
        s.set_position(s.x, s.y);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_set_mickey_ratio(mx: u32, my: u32) {
    unsafe {
        let s = &mut *core::ptr::addr_of_mut!(STATE);
        if mx != 0 && my != 0 {
            s.mickey8_x = mx as u16;
            s.mickey8_y = my as u16;
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_set_double_speed(threshold: u32) {
    unsafe {
        let s = &mut *core::ptr::addr_of_mut!(STATE);
        s.double_speed = if threshold == 0 {
            DEFAULT_DOUBLE_SPEED
        } else {
            threshold as u16
        };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_set_wheel(delta: i32) {
    unsafe {
        let s = &mut *core::ptr::addr_of_mut!(STATE);
        s.wheel_delta = s.wheel_delta.saturating_add(delta.clamp(-128, 127) as i8);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_save_state() -> u32 {
    unsafe {
        let s = &*core::ptr::addr_of!(STATE);
        let buf = &mut *core::ptr::addr_of_mut!(SCRATCH);
        s.save_state(buf) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_restore_state() -> u32 {
    unsafe {
        let s = &mut *core::ptr::addr_of_mut!(STATE);
        let buf = &*core::ptr::addr_of!(SCRATCH);
        if s.restore_state(buf) { 1 } else { 0 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_get_screen_mask(idx: u32) -> u32 {
    if idx >= 16 {
        return 0;
    }
    unsafe { (*core::ptr::addr_of!(STATE)).screen_mask[idx as usize] as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_get_cursor_mask(idx: u32) -> u32 {
    if idx >= 16 {
        return 0;
    }
    unsafe { (*core::ptr::addr_of!(STATE)).cursor_mask[idx as usize] as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_set_cursor_masks(hx: i32, hy: i32) {
    unsafe {
        let buf = &*core::ptr::addr_of!(SCRATCH);
        let mut screen = [0u16; 16];
        let mut cursor = [0u16; 16];
        for i in 0..16 {
            screen[i] = u16::from_le_bytes([buf[i * 2], buf[i * 2 + 1]]);
            cursor[i] = u16::from_le_bytes([buf[32 + i * 2], buf[32 + i * 2 + 1]]);
        }
        (*core::ptr::addr_of_mut!(STATE)).set_graphics_cursor(hx as i16, hy as i16, screen, cursor);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ctm_call(
    ax: u32,
    bx: u32,
    cx: u32,
    dx: u32,
    si: u32,
    di: u32,
    es: u32,
) -> u32 {
    unsafe {
        let r = &mut *core::ptr::addr_of_mut!(LAST_REGS);
        r.ax = ax as u16;
        r.bx = bx as u16;
        r.cx = cx as u16;
        r.dx = dx as u16;
        r.si = si as u16;
        r.di = di as u16;
        r.es = es as u16;
        (*core::ptr::addr_of_mut!(STATE)).int33_dispatch(r);
        r.ax as u32
    }
}

#[unsafe(no_mangle)] pub extern "C" fn ctm_reg_ax() -> u32 { unsafe { (*core::ptr::addr_of!(LAST_REGS)).ax as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn ctm_reg_bx() -> u32 { unsafe { (*core::ptr::addr_of!(LAST_REGS)).bx as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn ctm_reg_cx() -> u32 { unsafe { (*core::ptr::addr_of!(LAST_REGS)).cx as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn ctm_reg_dx() -> u32 { unsafe { (*core::ptr::addr_of!(LAST_REGS)).dx as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn ctm_reg_si() -> u32 { unsafe { (*core::ptr::addr_of!(LAST_REGS)).si as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn ctm_reg_di() -> u32 { unsafe { (*core::ptr::addr_of!(LAST_REGS)).di as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn ctm_reg_es() -> u32 { unsafe { (*core::ptr::addr_of!(LAST_REGS)).es as u32 } }

#[cfg(test)]
mod tests {
    use super::*;

    fn call(s: &mut CuteMouseState, ax: u16, bx: u16, cx: u16, dx: u16) -> Int33Regs {
        let mut r = Int33Regs { ax, bx, cx, dx, ..Default::default() };
        s.int33_dispatch(&mut r);
        r
    }

    #[test]
    fn wheel_api_and_bh_counter() {
        let mut s = CuteMouseState::new();
        let w = call(&mut s, 0x0011, 0, 0, 0);
        assert_eq!(w.ax, 0x574D);
        assert_eq!(w.cx, WHEEL_API_CAP_WHEEL);

        s.motion(0, 0, 0x01, 3);
        let st = call(&mut s, 0x0003, 0, 0, 0);
        assert_eq!(st.bx & 0x00FF, 0x01);
        assert_eq!((st.bx >> 8) as i8, 3);

        // Cleared after read
        let st2 = call(&mut s, 0x0003, 0, 0, 0);
        assert_eq!((st2.bx >> 8) as i8, 0);

        // Wheel counter also returned in BH on AX=0x0005 and AX=0x0006
        s.motion(0, 0, 0x00, -2);
        let rel = call(&mut s, 0x0006, 0, 0, 0);
        assert_eq!(rel.bx & 0x00FF, 1);
        assert_eq!((rel.bx >> 8) as i8, -2);

        s.motion(0, 0, 0x01, 4);
        let prs = call(&mut s, 0x0005, 0, 0, 0);
        assert_eq!(prs.bx & 0x00FF, 2);
        assert_eq!((prs.bx >> 8) as i8, 4);
    }

    #[test]
    fn mickey_ratio_double_speed_and_rounding() {
        let mut s = CuteMouseState::new();
        s.set_position(100, 100);
        // Default mickey8 = (8, 16)
        s.motion(10, 8, 0, 0);
        assert_eq!(s.x, 110);
        assert_eq!(s.y, 104);

        // Set ratio 16 mickeys / 8 px (0.5 px per mickey)
        call(&mut s, 0x000F, 0, 16, 16);
        s.set_position(100, 100);
        s.motion(1, 0, 0, 0);
        assert_eq!(s.x, 100); // remainder 8
        s.motion(1, 0, 0, 0);
        assert_eq!(s.x, 101); // 8 + 8 = 16 -> 1 pixel

        // Double-speed threshold
        call(&mut s, 0x0013, 0, 0, 10);
        s.set_position(100, 100);
        s.motion(20, 0, 0, 0); // > 10 -> doubled to 40 -> 20 px at 16/8
        assert_eq!(s.x, 120);
    }

    #[test]
    fn state_save_restore_disable_enable_and_info() {
        let mut s = CuteMouseState::new();
        s.set_position(222, 111);
        call(&mut s, 0x000F, 0, 12, 24);
        call(&mut s, 0x0013, 0, 0, 48);
        call(&mut s, 0x000A, 1, 0x0607, 0x0809);
        call(&mut s, 0x000C, 0, 0x007F, 0x1234);

        let sz = call(&mut s, 0x0015, 0, 0, 0).bx as usize;
        assert_eq!(sz, SAVE_STATE_SIZE);
        let mut buf = [0u8; SAVE_STATE_SIZE];
        assert_eq!(s.save_state(&mut buf), SAVE_STATE_SIZE);

        let d = call(&mut s, 0x001F, 0, 0, 0);
        assert_eq!(d.ax, 0x001F);
        assert!(s.disabled);
        assert_eq!(s.motion(10, 10, 1, 1), 0);

        let sr = call(&mut s, 0x0021, 0, 0, 0);
        assert_eq!(sr.ax, 0xFFFF);
        assert!(s.disabled); // soft reset preserves disabled flag

        let e = call(&mut s, 0x0020, 0, 0, 0);
        assert_eq!(e.ax, 0x0020);
        assert!(!s.disabled);

        assert!(s.restore_state(&buf));
        assert_eq!((s.x, s.y), (222, 111));
        assert_eq!((s.mickey8_x, s.mickey8_y), (12, 24));
        assert_eq!(s.double_speed, 48);
        assert_eq!((s.cursor_type, s.start_scan, s.end_scan), (1, 0x0607, 0x0809));
        assert_eq!((s.user_mask, s.user_off), (0x007F, 0x1234));

        let info = call(&mut s, 0x0024, 0, 0, 0);
        assert_eq!(info.bx, 0x0705);
        assert_eq!(info.cx, 0x0400);
        assert_eq!(call(&mut s, 0x0032, 0, 0, 0).ax, ADVANCED_FUNCS_MASK);
    }
}
