//! Windows 10 (build 14354) DWM flat / 1px-border / Fluent chrome renderer
//! and non-client hit-tester.

pub const CHROME_MAX_W: usize = 1024;
pub const CHROME_MAX_H: usize = 64;
pub const CHROME_BUF_BYTES: usize = CHROME_MAX_W * CHROME_MAX_H * 4;

// DWM render flags
pub const DWM_FLAG_ACTIVE: u32 = 0x01;
pub const DWM_FLAG_DARK_MODE: u32 = 0x02;
pub const DWM_FLAG_MAXIMIZED: u32 = 0x04;
pub const DWM_FLAG_CLOSE_HOVER: u32 = 0x08;
pub const DWM_FLAG_MAX_HOVER: u32 = 0x10;
pub const DWM_FLAG_MIN_HOVER: u32 = 0x20;
pub const DWM_FLAG_FLUENT_ACRYLIC: u32 = 0x40;

// Standard Win32 WM_NCHITTEST return codes
pub const HTNOWHERE: i32 = 0;
pub const HTCLIENT: i32 = 1;
pub const HTCAPTION: i32 = 2;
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
pub const HTCLOSE: i32 = 20;

#[inline]
pub const fn scale_px(base: i32, dpi: u32) -> i32 {
    let d = if dpi < 48 { 96 } else { dpi };
    ((base * d as i32) + 48) / 96
}

#[inline]
pub const fn caption_height(dpi: u32) -> i32 {
    scale_px(31, dpi)
}

#[inline]
pub const fn caption_button_width(dpi: u32) -> i32 {
    scale_px(46, dpi)
}

#[inline]
pub const fn resize_border(dpi: u32) -> i32 {
    scale_px(6, dpi)
}

#[inline]
fn pack_rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
    u32::from_le_bytes([r, g, b, a])
}

#[inline]
fn fill_rect_u32(buf: &mut [u32], stride: usize, x0: usize, y0: usize, x1: usize, y1: usize, color: u32) {
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let start = y * stride + x0;
        let end = y * stride + x1;
        buf[start..end].fill(color);
    }
}

/// Render a Windows 10 flat / 1px-border / Fluent titlebar strip into `out` (RGBA bytes).
/// Returns total bytes written (`w * h * 4`), or 0 if dimensions are invalid.
pub fn render_chrome(out: &mut [u8], width: u32, height: u32, dpi: u32, flags: u32) -> usize {
    let w = (width as usize).min(CHROME_MAX_W);
    let h = (height as usize).min(CHROME_MAX_H);
    if w == 0 || h == 0 || w * h * 4 > out.len() {
        return 0;
    }

    let active = (flags & DWM_FLAG_ACTIVE) != 0;
    let dark = (flags & DWM_FLAG_DARK_MODE) != 0;
    let maximized = (flags & DWM_FLAG_MAXIMIZED) != 0;
    let fluent = (flags & DWM_FLAG_FLUENT_ACRYLIC) != 0;

    let bg_alpha: u8 = if fluent { 0xD8 } else { 0xFF };
    let bg = match (active, dark) {
        (true, false) => pack_rgba(0xFF, 0xFF, 0xFF, bg_alpha),
        (true, true) => pack_rgba(0x1F, 0x1F, 0x1F, bg_alpha),
        (false, false) => pack_rgba(0xF0, 0xF0, 0xF0, bg_alpha),
        (false, true) => pack_rgba(0x2B, 0x2B, 0x2B, bg_alpha),
    };
    let border = if active {
        pack_rgba(0x00, 0x78, 0xD7, 0xFF) // Win10 default accent blue
    } else if dark {
        pack_rgba(0x3F, 0x3F, 0x3F, 0xFF)
    } else {
        pack_rgba(0xAA, 0xAA, 0xAA, 0xFF)
    };
    let glyph = match (active, dark) {
        (true, false) => pack_rgba(0x00, 0x00, 0x00, 0xFF),
        (true, true) => pack_rgba(0xFF, 0xFF, 0xFF, 0xFF),
        (false, false) => pack_rgba(0x76, 0x76, 0x76, 0xFF),
        (false, true) => pack_rgba(0x88, 0x88, 0x88, 0xFF),
    };
    let hover_bg = if dark {
        pack_rgba(0x33, 0x33, 0x33, 0xFF)
    } else {
        pack_rgba(0xE5, 0xE5, 0xE5, 0xFF)
    };
    let close_hover_bg = pack_rgba(0xE8, 0x11, 0x23, 0xFF);

    let pixels = unsafe {
        core::slice::from_raw_parts_mut(out.as_mut_ptr() as *mut u32, w * h)
    };
    pixels.fill(bg);

    // 1px outer frame border (omitted when maximized).
    if !maximized {
        fill_rect_u32(pixels, w, 0, 0, w, 1, border);
        fill_rect_u32(pixels, w, 0, 0, 1, h, border);
        fill_rect_u32(pixels, w, w - 1, 0, w, h, border);
    }

    // Bottom subtle separator line under caption bar.
    if h >= 2 {
        let sep = if dark {
            pack_rgba(0x33, 0x33, 0x33, 0xFF)
        } else {
            pack_rgba(0xE5, 0xE5, 0xE5, 0xFF)
        };
        fill_rect_u32(pixels, w, 0, h - 1, w, h, sep);
    }

    // Caption buttons on the right: [Min][Max][Close].
    let btn_w = (caption_button_width(dpi) as usize).max(16);
    let top = if maximized { 0 } else { 1.min(h) };
    let bot = if h > 1 { h - 1 } else { h };
    let cy = (top + bot) / 2;

    if w >= btn_w * 3 {
        let close_x0 = w - btn_w;
        let max_x0 = close_x0 - btn_w;
        let min_x0 = max_x0 - btn_w;

        // Hover fills
        if (flags & DWM_FLAG_MIN_HOVER) != 0 {
            fill_rect_u32(pixels, w, min_x0, top, max_x0, bot, hover_bg);
        }
        if (flags & DWM_FLAG_MAX_HOVER) != 0 {
            fill_rect_u32(pixels, w, max_x0, top, close_x0, bot, hover_bg);
        }
        let close_hover = (flags & DWM_FLAG_CLOSE_HOVER) != 0;
        let close_glyph = if close_hover {
            fill_rect_u32(pixels, w, close_x0, top, w - usize::from(!maximized), bot, close_hover_bg);
            pack_rgba(0xFF, 0xFF, 0xFF, 0xFF)
        } else {
            glyph
        };

        // Minimize glyph (10px horizontal bar)
        let min_cx = min_x0 + btn_w / 2;
        if min_cx >= 5 && cy < h {
            fill_rect_u32(pixels, w, min_cx - 5, cy, min_cx + 5, (cy + 1).min(h), glyph);
        }

        // Maximize glyph (10x10 outline square)
        let max_cx = max_x0 + btn_w / 2;
        if max_cx >= 5 && cy >= 5 && cy + 5 < h {
            fill_rect_u32(pixels, w, max_cx - 5, cy - 5, max_cx + 5, cy - 4, glyph);
            fill_rect_u32(pixels, w, max_cx - 5, cy + 4, max_cx + 5, cy + 5, glyph);
            fill_rect_u32(pixels, w, max_cx - 5, cy - 5, max_cx - 4, cy + 5, glyph);
            fill_rect_u32(pixels, w, max_cx + 4, cy - 5, max_cx + 5, cy + 5, glyph);
        }

        // Close glyph (10x10 X)
        let close_cx = close_x0 + btn_w / 2;
        if close_cx >= 5 && cy >= 5 && cy + 5 < h {
            for d in -4i32..=4i32 {
                let px1 = (close_cx as i32 + d) as usize;
                let px2 = (close_cx as i32 - d) as usize;
                let py = (cy as i32 + d) as usize;
                if px1 < w && py < h {
                    pixels[py * w + px1] = close_glyph;
                }
                if px2 < w && py < h {
                    pixels[py * w + px2] = close_glyph;
                }
            }
        }
    }

    w * h * 4
}

/// Non-client hit test for a Windows 10 flat-chrome window.
pub fn hit_test(x: i32, y: i32, width: i32, height: i32, dpi: u32, flags: u32) -> i32 {
    if x < 0 || y < 0 || x >= width || y >= height || width <= 0 || height <= 0 {
        return HTNOWHERE;
    }
    let maximized = (flags & DWM_FLAG_MAXIMIZED) != 0;
    if !maximized {
        let b = resize_border(dpi);
        let on_left = x < b;
        let on_right = x >= width - b;
        let on_top = y < b;
        let on_bottom = y >= height - b;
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
    }

    let cap_h = caption_height(dpi);
    if y < cap_h {
        let btn_w = caption_button_width(dpi);
        if width >= btn_w * 3 {
            if x >= width - btn_w {
                return HTCLOSE;
            }
            if x >= width - btn_w * 2 {
                return HTMAXBUTTON;
            }
            if x >= width - btn_w * 3 {
                return HTMINBUTTON;
            }
        }
        return HTCAPTION;
    }

    HTCLIENT
}
