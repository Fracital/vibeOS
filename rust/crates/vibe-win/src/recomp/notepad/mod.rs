//! Reassembled Windows Notepad editions (`#![forbid(unsafe_code)]`).

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::{PxRect, RecompMenuItem};

pub mod win2k_xp;

pub use win2k_xp::Win2kXpNotepadRecomp;
pub mod win10;
pub mod win11;
pub mod win7;

/// Interactive menu bar and dropdown hover/active state for Classic/XP, Win7/8.1, and Win10.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ClassicMenuState {
    pub active_menu: Option<usize>,
    pub hovered_menu: Option<usize>,
    pub hovered_dropdown_item: Option<usize>,
}

/// Outcome of a mouse click on the classic menu bar or open dropdown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ClassicMenuAction {
    None,
    MenuOpened(usize),
    MenuClosed,
    Command(u32),
}

pub(crate) fn strip_mnemonic(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if let Some(&next) = chars.peek() {
                if next == '&' {
                    out.push('&');
                    chars.next();
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

pub(crate) fn split_menu_text(raw: &str) -> (String, String) {
    if let Some(tab) = raw.find('\t') {
        (strip_mnemonic(&raw[..tab]), raw[tab + 1..].to_string())
    } else {
        (strip_mnemonic(raw), String::new())
    }
}

pub(crate) fn is_menu_separator(item: &RecompMenuItem) -> bool {
    item.text.is_empty() && item.id == 0
}

#[derive(Clone, Debug)]
struct TopMenuBtn {
    index: usize,
    label: String,
    rect: PxRect,
    text_x: i32,
}

#[derive(Clone, Debug)]
struct DropdownRow {
    id: u32,
    label: String,
    shortcut: String,
    rect: PxRect,
    enabled: bool,
    checked: bool,
    is_separator: bool,
}

fn compute_top_menu_buttons(menu_items: &[RecompMenuItem], menu_h: i32) -> Vec<TopMenuBtn> {
    let ui_style = TextStyle::regular(11.0);
    let mut btns = Vec::with_capacity(menu_items.len());
    let mut mx = 4i32;
    for (idx, item) in menu_items.iter().enumerate() {
        let label = strip_mnemonic(item.text);
        let tw = measure_text_px(&label, ui_style).max((label.len() as i32) * 6);
        let pad_x = 7;
        let w = tw + pad_x * 2;
        btns.push(TopMenuBtn {
            index: idx,
            label,
            rect: PxRect {
                x: mx,
                y: 1,
                w,
                h: (menu_h - 2).max(1),
            },
            text_x: mx + pad_x,
        });
        mx += w;
    }
    btns
}

fn compute_dropdown_layout(
    menu_items: &[RecompMenuItem],
    active_menu: usize,
    disabled_ids: &[u32],
    checked_ids: &[u32],
    client_w: i32,
    menu_h: i32,
) -> Option<(PxRect, Vec<DropdownRow>)> {
    let popup = menu_items.get(active_menu)?;
    let btns = compute_top_menu_buttons(menu_items, menu_h);
    let header = btns.get(active_menu)?;
    let ui_style = TextStyle::regular(11.0);

    let mut max_lbl_w = 64i32;
    let mut max_sc_w = 0i32;
    for child in popup.children {
        if !is_menu_separator(child) {
            let (lbl, sc) = split_menu_text(child.text);
            max_lbl_w = max_lbl_w.max(measure_text_px(&lbl, ui_style));
            if !sc.is_empty() {
                max_sc_w = max_sc_w.max(measure_text_px(&sc, ui_style));
            }
        }
    }
    let drop_w = (22 + max_lbl_w + if max_sc_w > 0 { 18 + max_sc_w } else { 0 } + 14)
        .min(client_w.max(80));
    let drop_x = header.rect.x.min((client_w - drop_w).max(0));
    let drop_y = menu_h;

    let mut rows = Vec::with_capacity(popup.children.len());
    let mut cur_y = drop_y + 2;
    for child in popup.children {
        if is_menu_separator(child) {
            rows.push(DropdownRow {
                id: 0,
                label: String::new(),
                shortcut: String::new(),
                rect: PxRect {
                    x: drop_x + 2,
                    y: cur_y,
                    w: (drop_w - 4).max(1),
                    h: 8,
                },
                enabled: false,
                checked: false,
                is_separator: true,
            });
            cur_y += 8;
        } else {
            let (label, shortcut) = split_menu_text(child.text);
            let enabled = !disabled_ids.contains(&child.id);
            let checked = checked_ids.contains(&child.id);
            rows.push(DropdownRow {
                id: child.id,
                label,
                shortcut,
                rect: PxRect {
                    x: drop_x + 2,
                    y: cur_y,
                    w: (drop_w - 4).max(1),
                    h: 20,
                },
                enabled,
                checked,
                is_separator: false,
            });
            cur_y += 20;
        }
    }
    let drop_h = (cur_y - drop_y + 2).max(4);
    Some((
        PxRect {
            x: drop_x,
            y: drop_y,
            w: drop_w,
            h: drop_h,
        },
        rows,
    ))
}

pub(crate) fn classic_menu_mouse_move(
    menu_state: &mut ClassicMenuState,
    menu_items: &[RecompMenuItem],
    disabled_ids: &[u32],
    width: u32,
    x: i32,
    y: i32,
) -> bool {
    let prev = *menu_state;
    let menu_h = 20;
    let btns = compute_top_menu_buttons(menu_items, menu_h);
    let hovered_top = if (0..menu_h).contains(&y) {
        btns.iter().find(|b| b.rect.contains(x, y)).map(|b| b.index)
    } else {
        None
    };
    menu_state.hovered_menu = hovered_top;

    // Hover switching across menu bar items when a popup is already open.
    if menu_state.active_menu.is_some() {
        if let Some(idx) = hovered_top {
            if menu_state.active_menu != Some(idx) {
                menu_state.active_menu = Some(idx);
                menu_state.hovered_dropdown_item = None;
            }
        }
    }

    // Track hovered item inside open dropdown.
    menu_state.hovered_dropdown_item = if let Some(active_idx) = menu_state.active_menu {
        compute_dropdown_layout(menu_items, active_idx, disabled_ids, &[], width as i32, menu_h)
            .and_then(|(rect, rows)| {
                if rect.contains(x, y) {
                    rows.iter()
                        .enumerate()
                        .find(|(_, r)| !r.is_separator && r.enabled && r.rect.contains(x, y))
                        .map(|(i, _)| i)
                } else {
                    None
                }
            })
    } else {
        None
    };

    *menu_state != prev
}

pub(crate) fn classic_menu_mouse_down(
    menu_state: &mut ClassicMenuState,
    menu_items: &[RecompMenuItem],
    disabled_ids: &[u32],
    width: u32,
    x: i32,
    y: i32,
) -> ClassicMenuAction {
    let menu_h = 20;
    // 1. Check open dropdown items first.
    if let Some(active_idx) = menu_state.active_menu {
        if let Some((rect, rows)) =
            compute_dropdown_layout(menu_items, active_idx, disabled_ids, &[], width as i32, menu_h)
        {
            if rect.contains(x, y) {
                for row in &rows {
                    if !row.is_separator && row.rect.contains(x, y) {
                        if row.enabled && row.id != 0 {
                            menu_state.active_menu = None;
                            menu_state.hovered_dropdown_item = None;
                            return ClassicMenuAction::Command(row.id);
                        }
                        return ClassicMenuAction::None;
                    }
                }
                return ClassicMenuAction::None;
            }
        }
    }

    // 2. Check top-level menu bar buttons.
    if (0..menu_h).contains(&y) {
        let btns = compute_top_menu_buttons(menu_items, menu_h);
        for btn in &btns {
            if btn.rect.contains(x, y) {
                if menu_state.active_menu == Some(btn.index) {
                    menu_state.active_menu = None;
                    menu_state.hovered_dropdown_item = None;
                    return ClassicMenuAction::MenuClosed;
                }
                menu_state.active_menu = Some(btn.index);
                menu_state.hovered_menu = Some(btn.index);
                menu_state.hovered_dropdown_item = None;
                return ClassicMenuAction::MenuOpened(btn.index);
            }
        }
        if menu_state.active_menu.is_some() {
            menu_state.active_menu = None;
            menu_state.hovered_dropdown_item = None;
            return ClassicMenuAction::MenuClosed;
        }
        return ClassicMenuAction::None;
    }

    // 3. Clicking outside closes any open menu.
    if menu_state.active_menu.is_some() {
        menu_state.active_menu = None;
        menu_state.hovered_dropdown_item = None;
        return ClassicMenuAction::MenuClosed;
    }

    ClassicMenuAction::None
}

/// Shared CRLF-aware text navigation helpers for Classic/XP, Win7/8.1, and Win10 Notepad.
pub(crate) fn prev_char_crlf(text: &str, pos: usize) -> usize {
    let p = pos.min(text.len());
    if p == 0 {
        return 0;
    }
    let prev = text[..p]
        .char_indices()
        .next_back()
        .map(|(i, _)| i)
        .unwrap_or(0);
    if prev > 0 && text.as_bytes()[prev] == b'\n' && text.as_bytes()[prev - 1] == b'\r' {
        prev - 1
    } else {
        prev
    }
}

pub(crate) fn next_char_crlf(text: &str, pos: usize) -> usize {
    let p = pos.min(text.len());
    if p >= text.len() {
        return text.len();
    }
    let bytes = text.as_bytes();
    if bytes[p] == b'\r' && p + 1 < bytes.len() && bytes[p + 1] == b'\n' {
        p + 2
    } else {
        text[p..]
            .chars()
            .next()
            .map(|c| p + c.len_utf8())
            .unwrap_or(text.len())
    }
}

pub(crate) fn line_start_byte(text: &str, byte_pos: usize) -> usize {
    let p = byte_pos.min(text.len());
    let bytes = text.as_bytes();
    let mut i = p;
    while i > 0 {
        if bytes[i - 1] == b'\n' || bytes[i - 1] == b'\r' {
            break;
        }
        i -= 1;
    }
    i
}

pub(crate) fn line_end_byte(text: &str, byte_pos: usize) -> usize {
    let p = byte_pos.min(text.len());
    let bytes = text.as_bytes();
    let mut i = p;
    while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
        i += 1;
    }
    i
}

pub(crate) fn move_vertical_line(text: &str, byte_pos: usize, delta: isize) -> usize {
    let cur_start = line_start_byte(text, byte_pos);
    let col_chars = text[cur_start..byte_pos.min(text.len())].chars().count();
    let bytes = text.as_bytes();
    let mut starts = vec![0usize];
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\r' {
            i += if i + 1 < bytes.len() && bytes[i + 1] == b'\n' { 2 } else { 1 };
            starts.push(i);
        } else if bytes[i] == b'\n' {
            i += 1;
            starts.push(i);
        } else {
            i += 1;
        }
    }
    let cur_line_idx = starts.iter().rposition(|&s| s <= cur_start).unwrap_or(0);
    let target_line_idx = if delta < 0 {
        cur_line_idx.saturating_sub((-delta) as usize)
    } else {
        (cur_line_idx + delta as usize).min(starts.len() - 1)
    };
    let target_start = starts[target_line_idx];
    let target_end = line_end_byte(text, target_start);
    let mut pos = target_start;
    for (idx, ch) in text[target_start..target_end].char_indices().take(col_chars) {
        pos = target_start + idx + ch.len_utf8();
    }
    pos
}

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
    pub menu_items: &'a [RecompMenuItem],
    pub menu_state: ClassicMenuState,
    pub menu_disabled_ids: &'a [u32],
    pub menu_checked_ids: &'a [u32],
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

    // 1. Menu bar (derived from authentic edition MENU_MAIN)
    let menu_h = 20;
    fill_px(&mut buf, w, h, 0, 0, wi, menu_h, v.menu_bg);
    fill_px(&mut buf, w, h, 0, menu_h - 1, wi, 1, v.menu_border);
    let ui_style = TextStyle::regular(11.0);
    let top_btns = compute_top_menu_buttons(v.menu_items, menu_h);
    for btn in &top_btns {
        let is_active = v.menu_state.active_menu == Some(btn.index);
        let is_hovered = !is_active && v.menu_state.hovered_menu == Some(btn.index);
        if is_active {
            fill_px(&mut buf, w, h, btn.rect.x, btn.rect.y, btn.rect.w, btn.rect.h, v.sel_bg);
        } else if is_hovered {
            fill_px(&mut buf, w, h, btn.rect.x, btn.rect.y, btn.rect.w, btn.rect.h, [0xE5, 0xF3, 0xFF, 0xFF]);
            fill_px(&mut buf, w, h, btn.rect.x, btn.rect.y, btn.rect.w, 1, [0x99, 0xD1, 0xFF, 0xFF]);
            fill_px(&mut buf, w, h, btn.rect.x, btn.rect.y + btn.rect.h - 1, btn.rect.w, 1, [0x99, 0xD1, 0xFF, 0xFF]);
            fill_px(&mut buf, w, h, btn.rect.x, btn.rect.y, 1, btn.rect.h, [0x99, 0xD1, 0xFF, 0xFF]);
            fill_px(&mut buf, w, h, btn.rect.x + btn.rect.w - 1, btn.rect.y, 1, btn.rect.h, [0x99, 0xD1, 0xFF, 0xFF]);
        }
        let fg = if is_active { v.sel_fg } else { BLACK };
        draw_text_rgba32(
            &mut buf,
            w,
            btn.text_x,
            4,
            &btn.label,
            fg,
            ui_style,
            (btn.rect.x + btn.rect.w).min(wi),
        );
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

    // 4. Open dropdown menu overlay (drawn last on top of editor and status bar)
    if let Some(active_idx) = v.menu_state.active_menu {
        if let Some((drop_rect, rows)) = compute_dropdown_layout(
            v.menu_items,
            active_idx,
            v.menu_disabled_ids,
            v.menu_checked_ids,
            wi,
            menu_h,
        ) {
            const DISABLED_FG: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
            fill_px(&mut buf, w, h, drop_rect.x, drop_rect.y, drop_rect.w, drop_rect.h, v.menu_bg);
            fill_px(&mut buf, w, h, drop_rect.x, drop_rect.y, drop_rect.w, 1, v.menu_border);
            fill_px(&mut buf, w, h, drop_rect.x, drop_rect.y + drop_rect.h - 1, drop_rect.w, 1, v.menu_border);
            fill_px(&mut buf, w, h, drop_rect.x, drop_rect.y, 1, drop_rect.h, v.menu_border);
            fill_px(&mut buf, w, h, drop_rect.x + drop_rect.w - 1, drop_rect.y, 1, drop_rect.h, v.menu_border);

            for (idx, row) in rows.iter().enumerate() {
                if row.is_separator {
                    let sy = row.rect.y + row.rect.h / 2;
                    fill_px(&mut buf, w, h, row.rect.x + 4, sy, (row.rect.w - 8).max(1), 1, v.menu_border);
                    continue;
                }
                let is_hovered = row.enabled && v.menu_state.hovered_dropdown_item == Some(idx);
                if is_hovered {
                    fill_px(&mut buf, w, h, row.rect.x, row.rect.y, row.rect.w, row.rect.h, v.sel_bg);
                }
                let fg = if !row.enabled {
                    DISABLED_FG
                } else if is_hovered {
                    v.sel_fg
                } else {
                    BLACK
                };
                if row.checked {
                    draw_text_rgba32(&mut buf, w, row.rect.x + 5, row.rect.y + 4, "*", fg, ui_style, row.rect.x + 18);
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    row.rect.x + 20,
                    row.rect.y + 4,
                    &row.label,
                    fg,
                    ui_style,
                    row.rect.x + row.rect.w - 6,
                );
                if !row.shortcut.is_empty() {
                    let sc_w = measure_text_px(&row.shortcut, ui_style);
                    let sc_x = (row.rect.x + row.rect.w - sc_w - 8).max(row.rect.x + 24);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        sc_x,
                        row.rect.y + 4,
                        &row.shortcut,
                        fg,
                        ui_style,
                        row.rect.x + row.rect.w - 4,
                    );
                }
            }
        }
    }

    buf
}
