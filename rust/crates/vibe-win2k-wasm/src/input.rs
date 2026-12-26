//! Windows 2000 `win32k` cursor + `mouclass`/HID pointer dispatch with duplicate-cursor suppression.
//! Grounded in `/home/dev/src/win2k/private/ntos/w32/ntuser/kernel/cursor.c`.

pub const MOUSE_MOVE_RELATIVE: u32 = 0;
pub const MOUSE_MOVE_ABSOLUTE: u32 = 1;

pub const BTN_LEFT: u32 = 0x01;
pub const BTN_RIGHT: u32 = 0x02;
pub const BTN_MIDDLE: u32 = 0x04;
pub const BTN_X1: u32 = 0x08;
pub const BTN_X2: u32 = 0x10;

pub const CURSOR_SIZE: i32 = 32;

pub struct PointerState {
    pub x: i32,
    pub y: i32,
    pub screen_w: i32,
    pub screen_h: i32,
    pub buttons: u32,
    pub wheel_accum: i32,
    pub host_suppressed: bool,
    pub guest_visible: bool,
    pub last_click_x: i32,
    pub last_click_y: i32,
    pub last_click_ms: u32,
    pub dbl_click_ms: u32,
    pub dbl_click_cx: i32,
    pub dbl_click_cy: i32,
}

impl PointerState {
    pub const fn new() -> Self {
        Self {
            x: 0,
            y: 0,
            screen_w: 800,
            screen_h: 600,
            buttons: 0,
            wheel_accum: 0,
            host_suppressed: false,
            guest_visible: true,
            last_click_x: -100,
            last_click_y: -100,
            last_click_ms: 0,
            dbl_click_ms: 500,
            dbl_click_cx: 4,
            dbl_click_cy: 4,
        }
    }

    pub fn reset(&mut self, screen_w: i32, screen_h: i32) {
        self.screen_w = if screen_w > 0 { screen_w } else { 800 };
        self.screen_h = if screen_h > 0 { screen_h } else { 600 };
        self.x = self.screen_w / 2;
        self.y = self.screen_h / 2;
        self.buttons = 0;
        self.wheel_accum = 0;
        self.host_suppressed = false;
        self.guest_visible = true;
        self.last_click_x = -100;
        self.last_click_y = -100;
        self.last_click_ms = 0;
    }

    /// Processes a `mouclass` / HID pointer report.
    /// When `mode == MOUSE_MOVE_ABSOLUTE`, `dx` and `dy` are normalized in `0..=65535`.
    /// Returns packed `(x << 16) | (y & 0xffff)`.
    pub fn process_report(&mut self, mode: u32, dx: i32, dy: i32, buttons: u32, wheel: i32) -> u32 {
        if mode == MOUSE_MOVE_ABSOLUTE {
            let nx = dx.clamp(0, 65535);
            let ny = dy.clamp(0, 65535);
            self.x = (nx as i64 * (self.screen_w.max(1) - 1) as i64 / 65535) as i32;
            self.y = (ny as i64 * (self.screen_h.max(1) - 1) as i64 / 65535) as i32;
        } else {
            self.x = (self.x + dx).clamp(0, (self.screen_w - 1).max(0));
            self.y = (self.y + dy).clamp(0, (self.screen_h - 1).max(0));
        }
        self.buttons = buttons & 0x1f;
        self.wheel_accum = self.wheel_accum.wrapping_add(wheel);
        ((self.x as u32) << 16) | ((self.y as u32) & 0xffff)
    }

    /// Checks whether a left-button press at `timestamp_ms` counts as a Win2k double click.
    pub fn check_double_click(&mut self, timestamp_ms: u32) -> bool {
        let dt = timestamp_ms.wrapping_sub(self.last_click_ms);
        let dx = (self.x - self.last_click_x).abs();
        let dy = (self.y - self.last_click_y).abs();
        let is_dbl = self.last_click_ms != 0
            && dt <= self.dbl_click_ms
            && dx <= self.dbl_click_cx
            && dy <= self.dbl_click_cy;
        self.last_click_x = self.x;
        self.last_click_y = self.y;
        self.last_click_ms = timestamp_ms;
        is_dbl
    }

    #[inline]
    pub fn should_draw_guest_cursor(&self) -> bool {
        self.guest_visible && !self.host_suppressed
    }

    /// Computes clipped destination rectangle for a 32x32 cursor anchored at `(hot_x, hot_y)`.
    /// Writes `[left, top, right, bottom]` into `out`. Returns 1 if visible, 0 if fully clipped.
    pub fn clip_cursor_rect(&self, hot_x: i32, hot_y: i32, out: &mut [i32; 4]) -> bool {
        if !self.should_draw_guest_cursor() {
            *out = [0, 0, 0, 0];
            return false;
        }
        let left = (self.x - hot_x).max(0);
        let top = (self.y - hot_y).max(0);
        let right = (self.x - hot_x + CURSOR_SIZE).min(self.screen_w);
        let bottom = (self.y - hot_y + CURSOR_SIZE).min(self.screen_h);
        if right <= left || bottom <= top {
            *out = [0, 0, 0, 0];
            return false;
        }
        *out = [left, top, right, bottom];
        true
    }
}
