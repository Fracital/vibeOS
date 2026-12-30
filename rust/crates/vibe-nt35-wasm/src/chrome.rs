//! Classic Windows NT 3.5 build 782 non-client metrics, chrome renderer, and hit-tester
//! grounded in `/home/dev/src/NT-782/PRIVATE/WINDOWS/USER/SERVER/INIT.C`.

// NT 3.5 default non-client metrics (derived from LW_InitSysMetrics / InitBorderSysMetrics)
pub const SM_CXBORDER: u32 = 1;
pub const SM_CYBORDER: u32 = 1;
pub const SM_CXFRAME: u32 = 4; // cxSzBorderPlus1 (3 + 1)
pub const SM_CYFRAME: u32 = 4; // cySzBorderPlus1 (3 + 1)
pub const SM_CYCAPTION: u32 = 19; // cyCaption (18) + cyBorder (1)
pub const SM_CYMENU: u32 = 18;
pub const SM_CXSIZE: u32 = 18; // system/min/max button bitmap width
pub const SM_CYSIZE: u32 = 18;
pub const SM_CXVSCROLL: u32 = 16;
pub const SM_CYHSCROLL: u32 = 16;

// Win32 WM_NCHITTEST return codes
pub const HTNOWHERE: u32 = 0;
pub const HTCLIENT: u32 = 1;
pub const HTCAPTION: u32 = 2;
pub const HTSYSMENU: u32 = 3;
pub const HTMENU: u32 = 5;
pub const HTMINBUTTON: u32 = 8;
pub const HTMAXBUTTON: u32 = 9;
pub const HTLEFT: u32 = 10;
pub const HTRIGHT: u32 = 11;
pub const HTTOP: u32 = 12;
pub const HTTOPLEFT: u32 = 13;
pub const HTTOPRIGHT: u32 = 14;
pub const HTBOTTOM: u32 = 15;
pub const HTBOTTOMLEFT: u32 = 16;
pub const HTBOTTOMRIGHT: u32 = 17;

// Classic NT 3.5 RGBA palette (packed 0xAARRGGBB little-endian bytes R,G,B,A)
pub const COL_ACTIVE_CAPTION: [u8; 4] = [0x00, 0x00, 0x80, 0xFF]; // navy
pub const COL_INACTIVE_CAPTION: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF]; // white
pub const COL_WINDOW_FRAME: [u8; 4] = [0x00, 0x00, 0x00, 0xFF]; // black
pub const COL_BTN_FACE: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF]; // classic silver
pub const COL_BTN_HIGHLIGHT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const COL_BTN_SHADOW: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
pub const COL_WINDOW_BG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const COL_ACTIVE_BORDER: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
pub const COL_INACTIVE_BORDER: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];

/// Compute NT 3.5 `WM_NCHITTEST` code for `(px, py)` inside a window of `(width, height)`.
pub fn hit_test_window(px: i32, py: i32, width: i32, height: i32, has_menu: bool) -> u32 {
    if px < 0 || py < 0 || px >= width || py >= height {
        return HTNOWHERE;
    }
    let f = SM_CXFRAME as i32;
    let on_left = px < f;
    let on_right = px >= width - f;
    let on_top = py < f;
    let on_bottom = py >= height - f;

    if on_top && on_left {
        return HTTOPLEFT;
    }
    if on_top && on_right {
        return HTTOPRIGHT;
    }
    if on_bottom && on_left {
        return HTBOTTOMLEFT;
    }
    if on_bottom && on_right {
        return HTBOTTOMRIGHT;
    }
    if on_left {
        return HTLEFT;
    }
    if on_right {
        return HTRIGHT;
    }
    if on_top {
        return HTTOP;
    }
    if on_bottom {
        return HTBOTTOM;
    }

    let cap_bottom = f + SM_CYCAPTION as i32;
    if py < cap_bottom {
        let btn_w = SM_CXSIZE as i32;
        if px < f + btn_w {
            return HTSYSMENU;
        }
        if px >= width - f - btn_w {
            return HTMAXBUTTON;
        }
        if px >= width - f - btn_w * 2 {
            return HTMINBUTTON;
        }
        return HTCAPTION;
    }

    if has_menu && py < cap_bottom + SM_CYMENU as i32 {
        return HTMENU;
    }

    HTCLIENT
}

#[inline]
fn put_px(buf: &mut [u8], stride: usize, x: i32, y: i32, col: [u8; 4]) {
    if x < 0 || y < 0 {
        return;
    }
    let off = (y as usize) * stride + (x as usize) * 4;
    if off + 4 <= buf.len() {
        buf[off] = col[0];
        buf[off + 1] = col[1];
        buf[off + 2] = col[2];
        buf[off + 3] = col[3];
    }
}

fn fill_rect(buf: &mut [u8], stride: usize, x: i32, y: i32, w: i32, h: i32, col: [u8; 4]) {
    let mut yy = y;
    while yy < y + h {
        let mut xx = x;
        while xx < x + w {
            put_px(buf, stride, xx, yy, col);
            xx += 1;
        }
        yy += 1;
    }
}

fn stroke_rect(buf: &mut [u8], stride: usize, x: i32, y: i32, w: i32, h: i32, col: [u8; 4]) {
    if w <= 0 || h <= 0 {
        return;
    }
    let mut xx = x;
    while xx < x + w {
        put_px(buf, stride, xx, y, col);
        put_px(buf, stride, xx, y + h - 1, col);
        xx += 1;
    }
    let mut yy = y;
    while yy < y + h {
        put_px(buf, stride, x, yy, col);
        put_px(buf, stride, x + w - 1, yy, col);
        yy += 1;
    }
}

/// Draw a classic NT 3.5 raised 3D bevel inside a button rectangle bordered by a 1px frame.
fn draw_raised_bevel(buf: &mut [u8], stride: usize, x: i32, y: i32, w: i32, h: i32) {
    if w < 6 || h < 6 {
        return;
    }
    let ix = x + 1;
    let iy = y + 1;
    let iw = w - 2;
    let ih = h - 2;
    // Top and left highlight edges (1px white).
    fill_rect(buf, stride, ix, iy, iw, 1, COL_BTN_HIGHLIGHT);
    fill_rect(buf, stride, ix, iy, 1, ih, COL_BTN_HIGHLIGHT);
    // Bottom and right shadow edges (2px dark gray, matching NT 3.5 buttons).
    fill_rect(buf, stride, ix + 1, iy + ih - 1, iw - 1, 1, COL_BTN_SHADOW);
    fill_rect(buf, stride, ix + 2, iy + ih - 2, iw - 2, 1, COL_BTN_SHADOW);
    fill_rect(buf, stride, ix + iw - 1, iy + 1, 1, ih - 1, COL_BTN_SHADOW);
    fill_rect(buf, stride, ix + iw - 2, iy + 2, 1, ih - 2, COL_BTN_SHADOW);
}

/// Draw a solid downward-pointing triangle glyph (NT 3.5 minimize button).
fn draw_triangle_down(buf: &mut [u8], stride: usize, cx: i32, top_y: i32, rows: i32, col: [u8; 4]) {
    let mut r = 0;
    while r < rows {
        let half = rows - 1 - r;
        fill_rect(buf, stride, cx - half, top_y + r, half * 2 + 1, 1, col);
        r += 1;
    }
}

/// Draw a solid upward-pointing triangle glyph (NT 3.5 maximize button).
fn draw_triangle_up(buf: &mut [u8], stride: usize, cx: i32, top_y: i32, rows: i32, col: [u8; 4]) {
    let mut r = 0;
    while r < rows {
        let half = r;
        fill_rect(buf, stride, cx - half, top_y + r, half * 2 + 1, 1, col);
        r += 1;
    }
}

/// Render classic NT 3.5 window chrome (outer black frame, silver sizing border,
/// caption bar, system menu `[ - ]`, min/max buttons, and client background) into an RGBA buffer.
/// Returns number of bytes written (`width * height * 4`), or 0 if buffer is too small.
pub fn render_window_chrome(buf: &mut [u8], width: u32, height: u32, active: bool) -> u32 {
    let w = width as i32;
    let h = height as i32;
    if w < 64 || h < 32 {
        return 0;
    }
    let needed = (width as usize).saturating_mul(height as usize).saturating_mul(4);
    if needed > buf.len() {
        return 0;
    }
    let stride = (width as usize) * 4;
    let f = SM_CXFRAME as i32;
    let cap_h = SM_CYCAPTION as i32;
    let btn_w = SM_CXSIZE as i32;

    // Fill entire frame with sizing border color.
    let border_col = if active { COL_ACTIVE_BORDER } else { COL_INACTIVE_BORDER };
    fill_rect(buf, stride, 0, 0, w, h, border_col);

    // Outer and inner 1px black window frames.
    stroke_rect(buf, stride, 0, 0, w, h, COL_WINDOW_FRAME);
    stroke_rect(buf, stride, f - 1, f - 1, w - (f - 1) * 2, h - (f - 1) * 2, COL_WINDOW_FRAME);

    // Caption bar background.
    let cap_col = if active { COL_ACTIVE_CAPTION } else { COL_INACTIVE_CAPTION };
    fill_rect(buf, stride, f, f, w - f * 2, cap_h, cap_col);
    // Separator line below caption.
    fill_rect(buf, stride, f, f + cap_h - 1, w - f * 2, 1, COL_WINDOW_FRAME);

    // System menu box (left) with classic NT 3.5 horizontal bar glyph.
    let sys_x = f;
    fill_rect(buf, stride, sys_x, f, btn_w, cap_h - 1, COL_BTN_FACE);
    fill_rect(buf, stride, sys_x + btn_w - 1, f, 1, cap_h - 1, COL_WINDOW_FRAME);
    fill_rect(buf, stride, sys_x + 3, f + cap_h / 2 - 1, btn_w - 7, 3, COL_WINDOW_FRAME);
    fill_rect(buf, stride, sys_x + 4, f + cap_h / 2, btn_w - 9, 1, COL_BTN_HIGHLIGHT);

    // Minimize button (second from right) with 3D raised bevel and down triangle glyph.
    let btn_h = cap_h - 1;
    let min_x = w - f - btn_w * 2;
    fill_rect(buf, stride, min_x, f, btn_w, btn_h, COL_BTN_FACE);
    stroke_rect(buf, stride, min_x, f, btn_w, btn_h, COL_WINDOW_FRAME);
    draw_raised_bevel(buf, stride, min_x, f, btn_w, btn_h);
    draw_triangle_down(buf, stride, min_x + btn_w / 2, f + btn_h / 2 - 2, 4, COL_WINDOW_FRAME);

    // Maximize button (rightmost) with 3D raised bevel and up triangle glyph.
    let max_x = w - f - btn_w;
    fill_rect(buf, stride, max_x, f, btn_w, btn_h, COL_BTN_FACE);
    stroke_rect(buf, stride, max_x, f, btn_w, btn_h, COL_WINDOW_FRAME);
    draw_raised_bevel(buf, stride, max_x, f, btn_w, btn_h);
    draw_triangle_up(buf, stride, max_x + btn_w / 2, f + btn_h / 2 - 2, 4, COL_WINDOW_FRAME);

    // Client area white fill.
    let client_y = f + cap_h;
    if h > client_y + f {
        fill_rect(buf, stride, f, client_y, w - f * 2, h - client_y - f, COL_WINDOW_BG);
    }

    needed as u32
}
