//! Authentic Windows 3.1 32bpp ABGR (`0xAABBGGRR`) chrome renderer.
//! Colors: `#000000` border, `#C0C0C0` face, `#808080` shadow, `#FFFFFF` highlight/client,
//! `#000080` (`0xFF80_0000` ABGR) active caption.

use crate::mdi::{
    SM_CXSIZE, SM_CXVSCROLL, SM_CYCAPTION, SM_CYHSCROLL, SM_CYMENU, WF_CAPTION, WF_DLGFRAME,
    WF_HSCROLL, WF_MAXBOX, WF_MENU, WF_MINBOX, WF_SIZEBOX, WF_SYSMENU, WF_VSCROLL,
};

pub const CHROME_MAX_W: usize = 640;
pub const CHROME_MAX_H: usize = 480;

pub const C_BLACK: u32 = 0xFF00_0000;
pub const C_WHITE: u32 = 0xFFFF_FFFF;
pub const C_FACE: u32 = 0xFFC0_C0C0;
pub const C_SHADOW: u32 = 0xFF80_8080;
pub const C_NAVY: u32 = 0xFF80_0000; // #000080 in ABGR
pub const C_SCROLL: u32 = 0xFFE0_E0E0;

#[inline]
fn put_px(buf: &mut [u32], stride: usize, h: usize, x: usize, y: usize, color: u32) {
    if x < stride && y < h {
        let idx = y * stride + x;
        if idx < buf.len() {
            buf[idx] = color;
        }
    }
}

#[inline]
fn fill_rect(buf: &mut [u32], stride: usize, h: usize, x0: usize, y0: usize, rw: usize, rh: usize, color: u32) {
    let x1 = (x0 + rw).min(stride);
    let y1 = (y0 + rh).min(h);
    for y in y0..y1 {
        let row = y * stride;
        if row >= buf.len() {
            break;
        }
        let end = (row + x1).min(buf.len());
        let start = (row + x0).min(end);
        for px in &mut buf[start..end] {
            *px = color;
        }
    }
}

/// Renders the classic Windows 3.1 window frame (fast baseline used by existing parity & bench).
pub fn render_win31_window_rgba(buf: &mut [u32], w: usize, h: usize, active: bool) {
    let cw = w.min(CHROME_MAX_W);
    let ch = h.min(CHROME_MAX_H);
    let title_bg = if active { C_NAVY } else { C_WHITE };
    let bw = 3usize;
    let tb_h = 18usize;
    for y in 0..ch {
        let row = y * cw;
        if row >= buf.len() {
            break;
        }
        for x in 0..cw {
            let mut px = C_WHITE;
            if x == 0 || y == 0 || x + 1 == cw || y + 1 == ch {
                px = C_BLACK;
            } else if x < bw || y < bw || x + bw >= cw || y + bw >= ch {
                px = C_FACE;
            } else if y < bw + tb_h {
                px = if y + 1 == bw + tb_h { C_BLACK } else { title_bg };
            }
            if row + x < buf.len() {
                buf[row + x] = px;
            }
        }
    }
}

/// Draws a classic Windows 3.1 3D beveled push button at `(x0, y0, rw, rh)`.
pub fn draw_button_at(
    buf: &mut [u32],
    stride: usize,
    max_h: usize,
    x0: usize,
    y0: usize,
    rw: usize,
    rh: usize,
    pressed: bool,
    default_btn: bool,
) {
    if rw < 4 || rh < 4 {
        return;
    }
    fill_rect(buf, stride, max_h, x0, y0, rw, rh, C_FACE);
    let border = if default_btn { 2 } else { 1 };
    for b in 0..border {
        let bx0 = x0 + b;
        let by0 = y0 + b;
        let brw = rw.saturating_sub(b * 2);
        let brh = rh.saturating_sub(b * 2);
        for x in bx0..bx0 + brw {
            put_px(buf, stride, max_h, x, by0, C_BLACK);
            put_px(buf, stride, max_h, x, by0 + brh - 1, C_BLACK);
        }
        for y in by0..by0 + brh {
            put_px(buf, stride, max_h, bx0, y, C_BLACK);
            put_px(buf, stride, max_h, bx0 + brw - 1, y, C_BLACK);
        }
    }
    let tl = if pressed { C_SHADOW } else { C_WHITE };
    let br = if pressed { C_FACE } else { C_SHADOW };
    let i0 = border;
    let i1 = border + 1;
    if rw > i1 * 2 && rh > i1 * 2 {
        for x in x0 + i0..x0 + rw - i0 {
            put_px(buf, stride, max_h, x, y0 + i0, tl);
            put_px(buf, stride, max_h, x, y0 + rh - i0 - 1, br);
        }
        for y in y0 + i0..y0 + rh - i0 {
            put_px(buf, stride, max_h, x0 + i0, y, tl);
            put_px(buf, stride, max_h, x0 + rw - i0 - 1, y, br);
        }
        if !pressed {
            for x in x0 + i1..x0 + rw - i1 {
                put_px(buf, stride, max_h, x, y0 + i1, tl);
                put_px(buf, stride, max_h, x, y0 + rh - i1 - 1, br);
            }
            for y in y0 + i1..y0 + rh - i1 {
                put_px(buf, stride, max_h, x0 + i1, y, tl);
                put_px(buf, stride, max_h, x0 + rw - i1 - 1, y, br);
            }
        }
    }
}

/// Renders a standalone Windows 3.1 push button into `buf`.
pub fn render_win31_button_rgba(buf: &mut [u32], w: usize, h: usize, pressed: bool, default_btn: bool) {
    let cw = w.min(CHROME_MAX_W);
    let ch = h.min(CHROME_MAX_H);
    draw_button_at(buf, cw, ch, 0, 0, cw, ch, pressed, default_btn);
}

/// Draws a classic Windows 3.1 scrollbar (vertical or horizontal) at `(x0, y0, rw, rh)`.
pub fn draw_scrollbar_at(
    buf: &mut [u32],
    stride: usize,
    max_h: usize,
    x0: usize,
    y0: usize,
    rw: usize,
    rh: usize,
    vertical: bool,
    thumb_pos: usize,
    thumb_size: usize,
) {
    if rw < 4 || rh < 4 {
        return;
    }
    fill_rect(buf, stride, max_h, x0, y0, rw, rh, C_SCROLL);
    // Outer 1px black border
    for x in x0..x0 + rw {
        put_px(buf, stride, max_h, x, y0, C_BLACK);
        put_px(buf, stride, max_h, x, y0 + rh - 1, C_BLACK);
    }
    for y in y0..y0 + rh {
        put_px(buf, stride, max_h, x0, y, C_BLACK);
        put_px(buf, stride, max_h, x0 + rw - 1, y, C_BLACK);
    }

    if vertical {
        let btn = rw.min(rh / 2);
        draw_button_at(buf, stride, max_h, x0, y0, rw, btn, false, false);
        draw_button_at(buf, stride, max_h, x0, y0 + rh - btn, rw, btn, false, false);
        // Up arrow triangle
        let cx = x0 + rw / 2;
        let cy1 = y0 + btn / 2;
        put_px(buf, stride, max_h, cx, cy1.saturating_sub(2), C_BLACK);
        for dx in -1i32..=1 {
            put_px(buf, stride, max_h, (cx as i32 + dx) as usize, cy1.saturating_sub(1), C_BLACK);
        }
        for dx in -2i32..=2 {
            put_px(buf, stride, max_h, (cx as i32 + dx) as usize, cy1, C_BLACK);
        }
        // Down arrow triangle
        let cy2 = y0 + rh - btn / 2;
        for dx in -2i32..=2 {
            put_px(buf, stride, max_h, (cx as i32 + dx) as usize, cy2.saturating_sub(1), C_BLACK);
        }
        for dx in -1i32..=1 {
            put_px(buf, stride, max_h, (cx as i32 + dx) as usize, cy2, C_BLACK);
        }
        put_px(buf, stride, max_h, cx, cy2 + 1, C_BLACK);

        // Track thumb
        let track = rh.saturating_sub(btn * 2);
        if track > 4 {
            let th = thumb_size.max(8).min(track);
            let tp = thumb_pos.min(track - th);
            draw_button_at(buf, stride, max_h, x0, y0 + btn + tp, rw, th, false, false);
        }
    } else {
        let btn = rh.min(rw / 2);
        draw_button_at(buf, stride, max_h, x0, y0, btn, rh, false, false);
        draw_button_at(buf, stride, max_h, x0 + rw - btn, y0, btn, rh, false, false);
        let cy = y0 + rh / 2;
        // Left arrow
        let cx1 = x0 + btn / 2;
        put_px(buf, stride, max_h, cx1.saturating_sub(2), cy, C_BLACK);
        for dy in -1i32..=1 {
            put_px(buf, stride, max_h, cx1.saturating_sub(1), (cy as i32 + dy) as usize, C_BLACK);
        }
        for dy in -2i32..=2 {
            put_px(buf, stride, max_h, cx1, (cy as i32 + dy) as usize, C_BLACK);
        }
        // Right arrow
        let cx2 = x0 + rw - btn / 2;
        for dy in -2i32..=2 {
            put_px(buf, stride, max_h, cx2.saturating_sub(1), (cy as i32 + dy) as usize, C_BLACK);
        }
        for dy in -1i32..=1 {
            put_px(buf, stride, max_h, cx2, (cy as i32 + dy) as usize, C_BLACK);
        }
        put_px(buf, stride, max_h, cx2 + 1, cy, C_BLACK);

        let track = rw.saturating_sub(btn * 2);
        if track > 4 {
            let tw = thumb_size.max(8).min(track);
            let tp = thumb_pos.min(track - tw);
            draw_button_at(buf, stride, max_h, x0 + btn + tp, y0, tw, rh, false, false);
        }
    }
}

/// Renders a full authentic Windows 3.1 window with caption buttons, optional menu bar, and scrollbars.
pub fn render_win31_window_ex_rgba(buf: &mut [u32], w: usize, h: usize, style: u32, active: bool) {
    let cw = w.min(CHROME_MAX_W);
    let ch = h.min(CHROME_MAX_H);
    if cw < 16 || ch < 16 {
        return;
    }

    let bw = if (style & WF_SIZEBOX) != 0 {
        4usize
    } else if (style & WF_DLGFRAME) != 0 {
        4usize
    } else {
        1usize
    };
    let border_fill = if active {
        if (style & WF_DLGFRAME) != 0 { C_NAVY } else { C_FACE }
    } else {
        C_WHITE
    };

    fill_rect(buf, cw, ch, 0, 0, cw, ch, C_WHITE);
    // Outer border
    fill_rect(buf, cw, ch, 0, 0, cw, bw, border_fill);
    fill_rect(buf, cw, ch, 0, ch - bw, cw, bw, border_fill);
    fill_rect(buf, cw, ch, 0, 0, bw, ch, border_fill);
    fill_rect(buf, cw, ch, cw - bw, 0, bw, ch, border_fill);

    // 1px outer black frame + inner black frame
    for x in 0..cw {
        put_px(buf, cw, ch, x, 0, C_BLACK);
        put_px(buf, cw, ch, x, ch - 1, C_BLACK);
    }
    for y in 0..ch {
        put_px(buf, cw, ch, 0, y, C_BLACK);
        put_px(buf, cw, ch, cw - 1, y, C_BLACK);
    }
    if bw >= 3 {
        for x in bw - 1..cw - bw + 1 {
            put_px(buf, cw, ch, x, bw - 1, C_BLACK);
            put_px(buf, cw, ch, x, ch - bw, C_BLACK);
        }
        for y in bw - 1..ch - bw + 1 {
            put_px(buf, cw, ch, bw - 1, y, C_BLACK);
            put_px(buf, cw, ch, cw - bw, y, C_BLACK);
        }
    }

    let mut cy = bw;
    let cx = bw;
    let inner_w = cw.saturating_sub(bw * 2);

    // Caption bar & buttons
    if (style & WF_CAPTION) != 0 {
        let cap_h = (SM_CYCAPTION as usize).min(ch.saturating_sub(cy));
        let title_bg = if active { C_NAVY } else { C_WHITE };
        fill_rect(buf, cw, ch, cx, cy, inner_w, cap_h, title_bg);
        // Bottom separator line
        for x in cx..cx + inner_w {
            put_px(buf, cw, ch, x, cy + cap_h - 1, C_BLACK);
        }

        let btn_w = (SM_CXSIZE as usize).min(inner_w / 3);
        // System menu box [-]
        if (style & WF_SYSMENU) != 0 && btn_w >= 8 {
            fill_rect(buf, cw, ch, cx, cy, btn_w, cap_h - 1, C_FACE);
            for y in cy..cy + cap_h {
                put_px(buf, cw, ch, cx + btn_w - 1, y, C_BLACK);
            }
            let my = cy + cap_h / 2;
            fill_rect(buf, cw, ch, cx + 3, my - 1, btn_w.saturating_sub(6), 3, C_BLACK);
            fill_rect(buf, cw, ch, cx + 4, my, btn_w.saturating_sub(8), 1, C_WHITE);
        }

        // Right-side min / max buttons
        let mut rx = cx + inner_w;
        if (style & WF_MAXBOX) != 0 && btn_w >= 8 {
            rx -= btn_w;
            draw_button_at(buf, cw, ch, rx, cy, btn_w, cap_h, false, false);
            let tx = rx + btn_w / 2;
            let ty = cy + cap_h / 2;
            put_px(buf, cw, ch, tx, ty - 2, C_BLACK);
            for dx in -1i32..=1 {
                put_px(buf, cw, ch, (tx as i32 + dx) as usize, ty - 1, C_BLACK);
            }
            for dx in -2i32..=2 {
                put_px(buf, cw, ch, (tx as i32 + dx) as usize, ty, C_BLACK);
            }
        }
        if (style & WF_MINBOX) != 0 && btn_w >= 8 {
            rx -= btn_w;
            draw_button_at(buf, cw, ch, rx, cy, btn_w, cap_h, false, false);
            let tx = rx + btn_w / 2;
            let ty = cy + cap_h / 2;
            for dx in -2i32..=2 {
                put_px(buf, cw, ch, (tx as i32 + dx) as usize, ty - 1, C_BLACK);
            }
            for dx in -1i32..=1 {
                put_px(buf, cw, ch, (tx as i32 + dx) as usize, ty, C_BLACK);
            }
            put_px(buf, cw, ch, tx, ty + 1, C_BLACK);
        }

        cy += cap_h;
    }

    // Menu bar
    if (style & WF_MENU) != 0 && cy < ch.saturating_sub(bw) {
        let mh = (SM_CYMENU as usize).min(ch.saturating_sub(cy + bw));
        fill_rect(buf, cw, ch, cx, cy, inner_w, mh, C_WHITE);
        for x in cx..cx + inner_w {
            put_px(buf, cw, ch, x, cy + mh - 1, C_BLACK);
        }
        cy += mh;
    }

    // Scrollbars
    let sb_v = (style & WF_VSCROLL) != 0;
    let sb_h = (style & WF_HSCROLL) != 0;
    let vw = if sb_v { SM_CXVSCROLL as usize } else { 0 };
    let hh = if sb_h { SM_CYHSCROLL as usize } else { 0 };
    let avail_h = ch.saturating_sub(cy + bw + hh);
    let avail_w = inner_w.saturating_sub(vw);
    if sb_v && avail_h > 4 {
        draw_scrollbar_at(buf, cw, ch, cx + inner_w - vw, cy, vw, avail_h, true, 0, avail_h / 3);
    }
    if sb_h && avail_w > 4 {
        draw_scrollbar_at(buf, cw, ch, cx, cy + avail_h, avail_w, hh, false, 0, avail_w / 3);
    }
    if sb_v && sb_h {
        fill_rect(buf, cw, ch, cx + inner_w - vw, cy + avail_h, vw, hh, C_FACE);
    }
}
