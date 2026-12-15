//! Reassembled Windows Notepad editions (`#![forbid(unsafe_code)]`).

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

pub mod win2k_xp;

pub use win2k_xp::Win2kXpNotepadRecomp;
pub mod win10;
pub mod win11;
pub mod win7;

/// Visual chrome parameters for Classic/XP, Win7, and Win10 Notepad RGBA32 rendering.
pub(crate) struct ClassicNotepadVisuals<'a> {
    pub menu_bg: [u8; 4],
    pub menu_border: [u8; 4],
    pub status_bg: [u8; 4],
    pub status_border: [u8; 4],
    pub sel_bg: [u8; 4],
    pub sel_fg: [u8; 4],
    pub text: &'a str,
    pub sel_start: usize,
    pub sel_end: usize,
    pub word_wrap: bool,
    pub zoom_percent: u32,
    pub status_visible: bool,
    pub status_left: &'a str,
    pub status_right_parts: &'a [&'a str],
}

fn fill_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, rgba: [u8; 4]) {
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + rw).max(0).min(w as i32) as usize;
    let y1 = (y + rh).max(0).min(h as i32) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let idx = row + px * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

/// Renders Classic/XP, Win7, or Win10 Notepad client area (menu bar, wrapped/unwrapped
/// multiline editor with selection and caret, and live status bar) using `draw_text_rgba32`.
pub(crate) fn render_classic_notepad_rgba32(
    width: u32,
    height: u32,
    v: &ClassicNotepadVisuals<'_>,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
    if w == 0 || h == 0 {
        return buf;
    }
    let wi = width as i32;
    let hi = height as i32;

    const WHITE: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    const BLACK: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
    const SCROLL_TRACK: [u8; 4] = [0xF0, 0xF0, 0xF0, 0xFF];
    const SCROLL_THUMB: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];

    fill_px(&mut buf, w, h, 0, 0, wi, hi, WHITE);

    // 1. Menu bar (File, Edit, Format, View, Help)
    let menu_h = 20;
    fill_px(&mut buf, w, h, 0, 0, wi, menu_h, v.menu_bg);
    fill_px(&mut buf, w, h, 0, menu_h - 1, wi, 1, v.menu_border);
    let ui_style = TextStyle::regular(11.0);
    let mut mx = 8;
    for label in ["File", "Edit", "Format", "View", "Help"] {
        let tw = measure_text_px(label, ui_style).max((label.len() as i32) * 6);
        draw_text_rgba32(&mut buf, w, mx, 4, label, BLACK, ui_style, wi - 4);
        mx += tw + 14;
    }

    // 2. Editor client area
    let status_h = if v.status_visible && hi > menu_h + 24 { 22 } else { 0 };
    let editor_top = menu_h;
    let editor_bottom = (hi - status_h).max(editor_top);
    let editor_h = (editor_bottom - editor_top).max(0);
    let vscroll_w = if wi > 32 { 14 } else { 0 };
    let hscroll_h = if !v.word_wrap && editor_h > 32 { 14 } else { 0 };
    let text_right = (wi - vscroll_w - 4).max(8);
    let text_bottom = (editor_bottom - hscroll_h - 2).max(editor_top);

    let zoom = v.zoom_percent.clamp(10, 500) as f32 / 100.0;
    let font_px = (12.0 * zoom).clamp(8.0, 36.0);
    let editor_style = TextStyle::mono(font_px);
    let line_h = (font_px * 1.4).round().max(12.0) as i32;
    let char_w = measure_text_px("M", editor_style).max((font_px * 0.6).round() as i32).max(5);
    let max_cols = ((text_right - 8).max(char_w) / char_w) as usize;

    // Build visual lines as (byte_start, byte_end) slices of v.text.
    let mut visual_lines: Vec<(usize, usize)> = Vec::new();
    let bytes = v.text.as_bytes();
    let mut pos = 0usize;
    loop {
        let line_start = pos;
        let mut line_end = pos;
        while line_end < bytes.len() && bytes[line_end] != b'\n' && bytes[line_end] != b'\r' {
            line_end += 1;
        }
        if v.word_wrap && max_cols > 0 {
            let line_str = &v.text[line_start..line_end];
            if line_str.is_empty() {
                visual_lines.push((line_start, line_end));
            } else {
                let mut seg_start = line_start;
                let mut col_count = 0usize;
                for (off, _) in line_str.char_indices() {
                    if col_count >= max_cols {
                        let abs_off = line_start + off;
                        visual_lines.push((seg_start, abs_off));
                        seg_start = abs_off;
                        col_count = 0;
                    }
                    col_count += 1;
                }
                visual_lines.push((seg_start, line_end));
            }
        } else {
            visual_lines.push((line_start, line_end));
        }

        if line_end >= bytes.len() {
            break;
        }
        if bytes[line_end] == b'\r' && line_end + 1 < bytes.len() && bytes[line_end + 1] == b'\n' {
            pos = line_end + 2;
        } else {
            pos = line_end + 1;
        }
    }

    let sel_lo = v.sel_start.min(v.sel_end).min(v.text.len());
    let sel_hi = v.sel_start.max(v.sel_end).min(v.text.len());
    let caret_pos = v.sel_end.min(v.text.len());
    let mut caret_drawn = false;

    for (row_idx, &(ls, le)) in visual_lines.iter().enumerate() {
        let y = editor_top + 4 + (row_idx as i32) * line_h;
        if y + line_h > text_bottom {
            break;
        }
        let line_str = &v.text[ls..le];
        let x0 = 6;

        if sel_lo < sel_hi && le > sel_lo && ls < sel_hi {
            let hs = sel_lo.max(ls);
            let he = sel_hi.min(le);
            let pre_w = measure_text_px(&v.text[ls..hs], editor_style);
            let sel_w = measure_text_px(&v.text[hs..he], editor_style).max(4);
            if hs > ls {
                draw_text_rgba32(&mut buf, w, x0, y, &v.text[ls..hs], BLACK, editor_style, text_right);
            }
            fill_px(&mut buf, w, h, x0 + pre_w, y, sel_w, line_h, v.sel_bg);
            draw_text_rgba32(
                &mut buf,
                w,
                x0 + pre_w,
                y,
                &v.text[hs..he],
                v.sel_fg,
                editor_style,
                text_right,
            );
            if he < le {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    x0 + pre_w + sel_w,
                    y,
                    &v.text[he..le],
                    BLACK,
                    editor_style,
                    text_right,
                );
            }
        } else if !line_str.is_empty() {
            draw_text_rgba32(&mut buf, w, x0, y, line_str, BLACK, editor_style, text_right);
        }

        if !caret_drawn && caret_pos >= ls && caret_pos <= le {
            let prefix_w = measure_text_px(&v.text[ls..caret_pos], editor_style);
            fill_px(&mut buf, w, h, x0 + prefix_w, y, 1, line_h.min(16), BLACK);
            caret_drawn = true;
        }
    }

    // Scrollbar tracks
    if vscroll_w > 0 && editor_h > 8 {
        fill_px(&mut buf, w, h, wi - vscroll_w, editor_top, vscroll_w, editor_h - hscroll_h, SCROLL_TRACK);
        fill_px(
            &mut buf,
            w,
            h,
            wi - vscroll_w + 2,
            editor_top + 4,
            vscroll_w - 4,
            ((editor_h - hscroll_h) / 3).max(16).min((editor_h - hscroll_h).max(4)),
            SCROLL_THUMB,
        );
    }
    if hscroll_h > 0 {
        fill_px(&mut buf, w, h, 0, editor_bottom - hscroll_h, wi - vscroll_w, hscroll_h, SCROLL_TRACK);
        fill_px(
            &mut buf,
            w,
            h,
            4,
            editor_bottom - hscroll_h + 2,
            ((wi - vscroll_w) / 3).max(20),
            hscroll_h - 4,
            SCROLL_THUMB,
        );
    }

    // 3. Status bar
    if status_h > 0 {
        let sy = hi - status_h;
        fill_px(&mut buf, w, h, 0, sy, wi, status_h, v.status_bg);
        fill_px(&mut buf, w, h, 0, sy, wi, 1, v.status_border);

        let mut cursor_x = wi - 6;
        for &part in v.status_right_parts.iter().rev() {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let slot_w = (measure_text_px(trimmed, ui_style) + 18).max(52);
            let x0 = cursor_x - slot_w;
            if x0 < 96 {
                break;
            }
            fill_px(&mut buf, w, h, x0, sy + 4, 1, status_h - 8, v.status_border);
            draw_text_rgba32(&mut buf, w, x0 + 8, sy + 5, trimmed, BLACK, ui_style, cursor_x - 4);
            cursor_x = x0;
        }

        let left_trimmed = v.status_left.trim();
        if !left_trimmed.is_empty() {
            let left_x = if v.status_right_parts.is_empty() {
                (wi - 140).max(8)
            } else {
                10
            };
            if v.status_right_parts.is_empty() && left_x > 16 {
                fill_px(&mut buf, w, h, left_x - 8, sy + 4, 1, status_h - 8, v.status_border);
            }
            draw_text_rgba32(&mut buf, w, left_x, sy + 5, left_trimmed, BLACK, ui_style, cursor_x - 4);
        }
    }

    buf
}
