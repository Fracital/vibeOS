//! Windows CE 3.0..8.0 GWES windowing/chrome renderer, touch calibration,
//! `GWETOUCHINPUT` contact tracker, and HID mouse pointer dispatch with
//! duplicate-cursor suppression.

use crate::nk::{profile_for_version, CeVersionProfile};

pub const GWETOUCHINPUT_MAX_SIMULTANEOUS: usize = 16;
pub const CHROME_MAX_W: usize = 640;
pub const CHROME_MAX_H: usize = 480;

/// Hit-test return codes matching standard CE non-client areas.
pub const HT_NOWHERE: u32 = 0;
pub const HT_CLIENT: u32 = 1;
pub const HT_CAPTION: u32 = 2;
pub const HT_CLOSE: u32 = 20;
pub const HT_TASKBAR: u32 = 100;
pub const HT_START_BUTTON: u32 = 101;

/// Resistive 5-point touch calibration coefficients:
/// `sx = (a * rx + b * ry + c) / d`, `sy = (e * rx + f * ry + g) / d`.
#[derive(Clone, Copy, Debug)]
pub struct TouchCalib {
    pub a: i64,
    pub b: i64,
    pub c: i64,
    pub e: i64,
    pub f: i64,
    pub g: i64,
    pub d: i64,
}

impl TouchCalib {
    pub const fn identity() -> Self {
        Self {
            a: 1,
            b: 0,
            c: 0,
            e: 0,
            f: 1,
            g: 0,
            d: 1,
        }
    }

    pub fn set_linear(&mut self, a: i32, b: i32, c: i32, e: i32, f: i32, g: i32, d: i32) -> bool {
        if d == 0 {
            return false;
        }
        self.a = a as i64;
        self.b = b as i64;
        self.c = c as i64;
        self.e = e as i64;
        self.f = f as i64;
        self.g = g as i64;
        self.d = d as i64;
        true
    }

    pub fn transform(&self, raw_x: i32, raw_y: i32) -> (i32, i32) {
        let rx = raw_x as i64;
        let ry = raw_y as i64;
        let sx = (self.a * rx + self.b * ry + self.c) / self.d;
        let sy = (self.e * rx + self.f * ry + self.g) / self.d;
        (sx as i32, sy as i32)
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct TouchContact {
    pub active: bool,
    pub id: u32,
    /// Coordinates in 1/4-pixel units (CE 7.0/8.0 `GWETOUCHINPUT`).
    pub x_quarter: i32,
    pub y_quarter: i32,
    pub flags: u32,
}

/// Cursor / pointer state with duplicate-cursor suppression.
/// When `host_cursor_active` is true (or `touch_suppresses_cursor` is true),
/// `should_draw_software_cursor()` returns false so the desktop never renders
/// a second overlapping cursor.
pub struct GwesInputState {
    pub calib: TouchCalib,
    pub mouse_x: i32,
    pub mouse_y: i32,
    pub mouse_buttons: u32,
    pub host_cursor_active: bool,
    pub touch_suppresses_cursor: bool,
    pub cursor_visible: bool,
    pub last_event_is_touch: bool,
    pub contacts: [TouchContact; GWETOUCHINPUT_MAX_SIMULTANEOUS],
}

impl GwesInputState {
    pub const fn new() -> Self {
        Self {
            calib: TouchCalib::identity(),
            mouse_x: 160,
            mouse_y: 120,
            mouse_buttons: 0,
            host_cursor_active: true,
            touch_suppresses_cursor: false,
            cursor_visible: true,
            last_event_is_touch: false,
            contacts: [TouchContact {
                active: false,
                id: 0,
                x_quarter: 0,
                y_quarter: 0,
                flags: 0,
            }; GWETOUCHINPUT_MAX_SIMULTANEOUS],
        }
    }

    pub fn dispatch_mouse(&mut self, x: i32, y: i32, buttons: u32, max_w: i32, max_h: i32) {
        self.mouse_x = x.clamp(0, max_w.max(1) - 1);
        self.mouse_y = y.clamp(0, max_h.max(1) - 1);
        self.mouse_buttons = buttons;
        self.last_event_is_touch = false;
        self.touch_suppresses_cursor = false;
    }

    pub fn dispatch_touch(
        &mut self,
        id: u32,
        raw_x: i32,
        raw_y: i32,
        flags: u32,
        down: bool,
        max_w: i32,
        max_h: i32,
        max_contacts: usize,
    ) -> (i32, i32) {
        let (tx, ty) = self.calib.transform(raw_x, raw_y);
        let cx = tx.clamp(0, max_w.max(1) - 1);
        let cy = ty.clamp(0, max_h.max(1) - 1);
        self.last_event_is_touch = true;
        self.touch_suppresses_cursor = true;
        self.mouse_x = cx;
        self.mouse_y = cy;

        let limit = max_contacts.min(GWETOUCHINPUT_MAX_SIMULTANEOUS).max(1);
        let slot = (id as usize) % limit;
        self.contacts[slot] = TouchContact {
            active: down,
            id,
            x_quarter: cx.saturating_mul(4),
            y_quarter: cy.saturating_mul(4),
            flags,
        };
        (cx, cy)
    }

    pub fn active_touch_count(&self) -> u32 {
        let mut n = 0u32;
        for c in &self.contacts {
            if c.active {
                n += 1;
            }
        }
        n
    }

    /// True ONLY when software cursor overlay should be drawn.
    /// Suppresses duplicate cursor whenever host OS cursor is active or touch input took over.
    pub fn should_draw_software_cursor(&self) -> bool {
        self.cursor_visible && !self.host_cursor_active && !self.touch_suppresses_cursor
    }
}

#[inline]
fn fill_rect(buf: &mut [u32], stride: usize, x0: usize, y0: usize, w: usize, h: usize, color: u32) {
    let max_h = buf.len() / stride.max(1);
    let y1 = y0.saturating_add(h).min(max_h);
    let x1 = x0.saturating_add(w).min(stride);
    for y in y0..y1 {
        let row = y * stride;
        for x in x0..x1 {
            buf[row + x] = color;
        }
    }
}

/// Renders a Windows CE desktop + taskbar + Start button + single window chrome frame
/// styled strictly by `CeVersionProfile` for CE 3.0..8.0.
/// Returns the number of pixels written (`w * h`).
pub fn render_ce_frame(
    buf: &mut [u32],
    version_id: u32,
    w: usize,
    h: usize,
    win_x: usize,
    win_y: usize,
    win_w: usize,
    win_h: usize,
    input: &GwesInputState,
) -> usize {
    let cw = w.min(CHROME_MAX_W);
    let ch = h.min(CHROME_MAX_H);
    if cw == 0 || ch == 0 || buf.len() < cw * ch {
        return 0;
    }
    let prof: CeVersionProfile = profile_for_version(version_id);

    // 1. Desktop background
    fill_rect(buf, cw, 0, 0, cw, ch, prof.desktop_color);

    // 2. Window frame + border + titlebar + close button
    if win_w >= 24 && win_h >= (prof.titlebar_height as usize + 8) && win_x < cw && win_y < ch {
        let rw = win_w.min(cw - win_x);
        let rh = win_h.min(ch - win_y);
        let border_hi = if prof.has_compositor != 0 { 0xFF60_A5FA } else { 0xFFFF_FFFF };
        let border_lo = if prof.has_compositor != 0 { 0xFF1E_293B } else { 0xFF40_4040 };
        let client_bg = 0xFFFF_FFFFu32;

        // Outer border
        fill_rect(buf, cw, win_x, win_y, rw, rh, border_lo);
        if rw > 2 && rh > 2 {
            fill_rect(buf, cw, win_x, win_y, rw - 1, 1, border_hi);
            fill_rect(buf, cw, win_x, win_y, 1, rh - 1, border_hi);
            // Client area
            fill_rect(buf, cw, win_x + 1, win_y + 1, rw - 2, rh - 2, client_bg);
        }
        // Titlebar
        let tb_h = (prof.titlebar_height as usize).min(rh.saturating_sub(2));
        if rw > 2 && tb_h > 0 {
            fill_rect(buf, cw, win_x + 1, win_y + 1, rw - 2, tb_h, prof.titlebar_color);
            // Close button [X]
            let btn = tb_h.saturating_sub(4).max(10);
            if rw > btn + 6 {
                let bx = win_x + rw - btn - 3;
                let by = win_y + 3;
                let close_bg = if prof.has_compositor != 0 { 0xFFDC_2626 } else { 0xFFC0_C0C0 };
                fill_rect(buf, cw, bx, by, btn, btn, close_bg);
                // Crisp X cross
                let pad = 3usize;
                for i in pad..btn.saturating_sub(pad) {
                    let y1 = by + i;
                    let x1 = bx + i;
                    let x2 = bx + btn - 1 - i;
                    if y1 < ch && x1 < cw {
                        buf[y1 * cw + x1] = prof.titlebar_text_color;
                    }
                    if y1 < ch && x2 < cw {
                        buf[y1 * cw + x2] = prof.titlebar_text_color;
                    }
                }
            }
        }
    }

    // 3. Taskbar & Start button
    let bar_h = (prof.taskbar_height as usize).min(ch);
    let bar_y = ch - bar_h;
    fill_rect(buf, cw, 0, bar_y, cw, bar_h, prof.taskbar_color);
    // Top divider highlight
    fill_rect(buf, cw, 0, bar_y, cw, 1, 0xFFFF_FFFF);
    // Start button
    let start_w = 54usize.min(cw);
    if bar_h > 4 {
        let start_color = if prof.version_id >= 700 { 0xFF00_78D7 } else { 0xFFC0_C0C0 };
        fill_rect(buf, cw, 2, bar_y + 2, start_w, bar_h - 4, start_color);
    }

    // 4. Optional software cursor (suppressed when host cursor active or touch took over)
    if input.should_draw_software_cursor() {
        let mx = (input.mouse_x.max(0) as usize).min(cw - 1);
        let my = (input.mouse_y.max(0) as usize).min(ch - 1);
        for d in 0..8usize {
            if mx + d < cw && my + d < ch {
                buf[(my + d) * cw + (mx + d)] = 0xFF00_0000;
            }
            if d < 5 && mx + d < cw && my < ch {
                buf[my * cw + (mx + d)] = 0xFFFF_FFFF;
            }
            if d < 5 && mx < cw && my + d < ch {
                buf[(my + d) * cw + mx] = 0xFFFF_FFFF;
            }
        }
    }

    cw * ch
}

pub fn hit_test_ce(
    version_id: u32,
    w: u32,
    h: u32,
    win_x: u32,
    win_y: u32,
    win_w: u32,
    win_h: u32,
    px: u32,
    py: u32,
) -> u32 {
    let prof = profile_for_version(version_id);
    if px >= w || py >= h {
        return HT_NOWHERE;
    }
    let bar_y = h.saturating_sub(prof.taskbar_height);
    if py >= bar_y {
        if px >= 2 && px < 56 {
            return HT_START_BUTTON;
        }
        return HT_TASKBAR;
    }
    if px >= win_x && px < win_x + win_w && py >= win_y && py < win_y + win_h {
        if py < win_y + prof.titlebar_height + 1 {
            let btn = prof.titlebar_height.saturating_sub(4).max(10);
            let bx = win_x + win_w.saturating_sub(btn + 3);
            if px >= bx && px < bx + btn && py >= win_y + 3 && py < win_y + 3 + btn {
                return HT_CLOSE;
            }
            return HT_CAPTION;
        }
        return HT_CLIENT;
    }
    HT_NOWHERE
}
