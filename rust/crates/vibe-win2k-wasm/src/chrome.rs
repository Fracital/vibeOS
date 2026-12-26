//! Classic Windows 2000 3D-bevel gradient titlebar chrome renderer and `WM_NCHITTEST` hit-tester.
//! Grounded in:
//! - `/home/dev/src/win2k/private/ntos/w32/ntuser/kernel/caption.c` (`FillCaptionGradient`)
//! - `/home/dev/src/win2k/public/sdk/inc/winuser.h` (`HT*` constants, `COLOR_*` indices)

// Exact `HT*` return codes from `public/sdk/inc/winuser.h:2004-2033`.
pub const HTNOWHERE: i32 = 0;
pub const HTCLIENT: i32 = 1;
pub const HTCAPTION: i32 = 2;
pub const HTSYSMENU: i32 = 3;
pub const HTMINBUTTON: i32 = 8;
pub const HTMAXBUTTON: i32 = 9;
pub const HTLEFT: i32 = 10;
pub const HTRIGHT: i32 = 11;
pub const HTTOP: i32 = 12;
pub const HTTOPLEFT: i32 = 13;
pub const HTTOPRIGHT: i32 = 14;
pub const HTBOTTOM: i32 = 15;
pub const HTBOTTOMLEFT: i32 = 16;
pub const HTBOTTOMRIGHT: i32 = 17;
pub const HTBORDER: i32 = 18;
pub const HTCLOSE: i32 = 20;

// Classic Windows 2000 default system colors (RGBA bytes).
pub const COLOR_ACTIVECAPTION: [u8; 4] = [0x0A, 0x24, 0x6A, 0xFF];
pub const COLOR_GRADIENTACTIVECAPTION: [u8; 4] = [0xA6, 0xCA, 0xF0, 0xFF];
pub const COLOR_INACTIVECAPTION: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
pub const COLOR_GRADIENTINACTIVECAPTION: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
pub const COLOR_3DFACE: [u8; 4] = [0xD4, 0xD0, 0xC8, 0xFF];
pub const COLOR_3DHILIGHT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const COLOR_3DSHADOW: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
pub const COLOR_3DDKSHADOW: [u8; 4] = [0x40, 0x40, 0x40, 0xFF];

// Classic Windows 2000 non-client metrics.
pub const FRAME_BORDER: i32 = 4;
pub const CAPTION_HEIGHT: i32 = 18;
pub const BUTTON_W: i32 = 16;
pub const BUTTON_H: i32 = 14;
pub const SYSMENU_W: i32 = 16;

/// Performs Windows 2000 non-client hit testing for window dimensions `win_w x win_h`
/// at window-relative point `(px, py)`.
pub fn nc_hittest(px: i32, py: i32, win_w: i32, win_h: i32, resizable: bool) -> i32 {
    if px < 0 || py < 0 || px >= win_w || py >= win_h {
        return HTNOWHERE;
    }

    let b = FRAME_BORDER;
    let on_left = px < b;
    let on_right = px >= win_w - b;
    let on_top = py < b;
    let on_bottom = py >= win_h - b;

    if on_left || on_right || on_top || on_bottom {
        if !resizable {
            return HTBORDER;
        }
        return match (on_left, on_right, on_top, on_bottom) {
            (true, false, true, false) => HTTOPLEFT,
            (false, true, true, false) => HTTOPRIGHT,
            (true, false, false, true) => HTBOTTOMLEFT,
            (false, true, false, true) => HTBOTTOMRIGHT,
            (true, false, false, false) => HTLEFT,
            (false, true, false, false) => HTRIGHT,
            (false, false, true, false) => HTTOP,
            _ => HTBOTTOM,
        };
    }

    let cap_top = b;
    let cap_bottom = b + CAPTION_HEIGHT;
    if py >= cap_top && py < cap_bottom {
        let btn_top = cap_top + 2;
        let btn_bottom = btn_top + BUTTON_H;
        let right_edge = win_w - b - 2;
        let close_left = right_edge - BUTTON_W;
        let max_left = close_left - 2 - BUTTON_W;
        let min_left = max_left - BUTTON_W;

        if py >= btn_top && py < btn_bottom {
            if px >= close_left && px < right_edge {
                return HTCLOSE;
            }
            if px >= max_left && px < max_left + BUTTON_W {
                return HTMAXBUTTON;
            }
            if px >= min_left && px < min_left + BUTTON_W {
                return HTMINBUTTON;
            }
        }
        if px < b + SYSMENU_W {
            return HTSYSMENU;
        }
        return HTCAPTION;
    }

    HTCLIENT
}

#[inline]
fn put_px(fb: &mut [u8], stride: usize, x: i32, y: i32, color: [u8; 4]) {
    if x < 0 || y < 0 {
        return;
    }
    let off = (y as usize) * stride + (x as usize) * 4;
    if off + 4 <= fb.len() {
        fb[off..off + 4].copy_from_slice(&color);
    }
}

fn fill_rect(fb: &mut [u8], stride: usize, x0: i32, y0: i32, w: i32, h: i32, color: [u8; 4]) {
    for y in y0..(y0 + h) {
        for x in x0..(x0 + w) {
            put_px(fb, stride, x, y, color);
        }
    }
}

fn draw_bevel_box(fb: &mut [u8], stride: usize, x: i32, y: i32, w: i32, h: i32) {
    if w < 4 || h < 4 {
        return;
    }
    fill_rect(fb, stride, x, y, w, h, COLOR_3DFACE);
    // Outer highlight (top, left)
    fill_rect(fb, stride, x, y, w - 1, 1, COLOR_3DHILIGHT);
    fill_rect(fb, stride, x, y, 1, h - 1, COLOR_3DHILIGHT);
    // Outer dark shadow (bottom, right)
    fill_rect(fb, stride, x, y + h - 1, w, 1, COLOR_3DDKSHADOW);
    fill_rect(fb, stride, x + w - 1, y, 1, h, COLOR_3DDKSHADOW);
    // Inner shadow (bottom-1, right-1)
    fill_rect(fb, stride, x + 1, y + h - 2, w - 2, 1, COLOR_3DSHADOW);
    fill_rect(fb, stride, x + w - 2, y + 1, 1, h - 2, COLOR_3DSHADOW);
}

/// Renders a Windows 2000 3D-bevel horizontal gradient caption bar strip into an RGBA framebuffer.
/// Follows `FillCaptionGradient` in `private/ntos/w32/ntuser/kernel/caption.c`.
/// Returns total bytes written, or 0 if dimensions exceed buffer.
pub fn render_caption_chrome(fb: &mut [u8], win_w: i32, win_h: i32, active: bool) -> usize {
    if win_w < 64 || win_h < FRAME_BORDER * 2 + CAPTION_HEIGHT {
        return 0;
    }
    let stride = (win_w as usize) * 4;
    let total = stride * (win_h as usize);
    if total > fb.len() {
        return 0;
    }

    // Outer 3D window bevel frame
    draw_bevel_box(fb, stride, 0, 0, win_w, win_h);

    let left = if active {
        COLOR_ACTIVECAPTION
    } else {
        COLOR_INACTIVECAPTION
    };
    let right = if active {
        COLOR_GRADIENTACTIVECAPTION
    } else {
        COLOR_GRADIENTINACTIVECAPTION
    };

    let cap_x0 = FRAME_BORDER;
    let cap_w = win_w - FRAME_BORDER * 2;
    let cap_y0 = FRAME_BORDER;
    let denom = (cap_w - 1).max(1) as i32;

    for dx in 0..cap_w {
        let r = left[0] as i32 + ((right[0] as i32 - left[0] as i32) * dx) / denom;
        let g = left[1] as i32 + ((right[1] as i32 - left[1] as i32) * dx) / denom;
        let b = left[2] as i32 + ((right[2] as i32 - left[2] as i32) * dx) / denom;
        let c = [r.clamp(0, 255) as u8, g.clamp(0, 255) as u8, b.clamp(0, 255) as u8, 0xFF];
        for dy in 0..CAPTION_HEIGHT {
            put_px(fb, stride, cap_x0 + dx, cap_y0 + dy, c);
        }
    }

    // Min, Max, Close 3D bevel buttons on the right side of the caption
    let btn_top = cap_y0 + 2;
    let right_edge = win_w - FRAME_BORDER - 2;
    let close_left = right_edge - BUTTON_W;
    let max_left = close_left - 2 - BUTTON_W;
    let min_left = max_left - BUTTON_W;
    draw_bevel_box(fb, stride, min_left, btn_top, BUTTON_W, BUTTON_H);
    draw_bevel_box(fb, stride, max_left, btn_top, BUTTON_W, BUTTON_H);
    draw_bevel_box(fb, stride, close_left, btn_top, BUTTON_W, BUTTON_H);

    total
}
