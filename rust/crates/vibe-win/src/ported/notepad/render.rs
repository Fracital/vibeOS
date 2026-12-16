//! Interactive layout, word-wrap line breaking, caret & baseline alignment,
//! mouse hit-testing / drag selection, and RGBA32 software renderer for NT 5.1 Notepad.

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    draw_text_rgba32, has_host_text_renderer, measure_text_px, TextStyle,
};

use super::rc::{
    MenuEntry, ID_MENUBAR_POPUPS, M_CLEAR, M_COPY, M_CUT, M_GOTO, M_PASTE, M_SELECTALL,
    M_STATUSBAR, M_UNDO, M_WW,
};
use super::state::NotepadState;
use super::wndproc::np_command;

/// Menu bar height in logical pixels (classic Win32 `SM_CYMENU`).
pub const MENU_BAR_HEIGHT: i32 = 20;
/// Dropdown menu item row height in logical pixels.
pub const DROPDOWN_ITEM_HEIGHT: i32 = 20;
/// Dropdown separator row height in logical pixels.
pub const DROPDOWN_SEP_HEIGHT: i32 = 8;
/// Default horizontal padding inside the editor client area.
pub const EDITOR_PADDING_X: i32 = 4;
/// Default vertical padding inside the editor client area.
pub const EDITOR_PADDING_Y: i32 = 4;
/// Default tab stop width in characters (standard Win32 Edit control).
pub const DEFAULT_TAB_WIDTH: usize = 8;
/// Width of the classic `WS_EX_CLIENTEDGE` 2px sunken 3D bevel around the edit control.
pub const CLIENT_EDGE_WIDTH: i32 = 2;
/// Standard Win32 scrollbar thickness (`SM_CXVSCROLL` / `SM_CYHSCROLL` = 17px).
pub const SCROLLBAR_SIZE: i32 = 17;

/// Classic Win32 / Luna palette colors used by the software renderer.
const COL_CHROME_BG: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];
const COL_CHROME_BORDER: [u8; 4] = [0xAC, 0xA8, 0x99, 0xFF];
const COL_CHROME_HIGHLIGHT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const COL_EDGE_SHADOW: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
const COL_EDGE_DKSHADOW: [u8; 4] = [0x40, 0x40, 0x40, 0xFF];
const COL_EDGE_LIGHT: [u8; 4] = [0xF1, 0xEF, 0xE2, 0xFF];
const COL_SCROLL_TRACK: [u8; 4] = [0xF3, 0xF1, 0xE8, 0xFF];
const COL_SCROLL_FACE: [u8; 4] = [0xD4, 0xD0, 0xC8, 0xFF];
const COL_SCROLL_ARROW: [u8; 4] = [0x20, 0x20, 0x20, 0xFF];
const COL_EDITOR_BG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const COL_TEXT_FG: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
const COL_TEXT_DISABLED: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
const COL_SEL_BG: [u8; 4] = [0x31, 0x6A, 0xC5, 0xFF];
const COL_SEL_FG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const COL_CARET: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
const COL_MENU_BORDER: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];

/// Axis-aligned rectangle in logical pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(&self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(&self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Effective rendered glyph height in logical pixels for a `TextStyle`.
///
/// Matches the host TrueType renderer when installed, or the built-in 5x7
/// fallback bitmap font during headless runs.
pub fn effective_glyph_height(style: TextStyle) -> i32 {
    if has_host_text_renderer() {
        (style.size_px.round() as i32).max(8)
    } else {
        let scale = if style.size_px <= 14.0 {
            1
        } else if style.size_px <= 22.0 {
            2
        } else {
            ((style.size_px / 9.0).round() as i32).max(1)
        };
        7 * scale
    }
}

/// Computes the exact top-of-text Y coordinate to vertically center a single line
/// of text inside a bar `[bar_y, bar_y + bar_h)`. Never clips above `bar_y`.
pub fn centered_text_y(bar_y: i32, bar_h: i32, style: TextStyle) -> i32 {
    let glyph_h = effective_glyph_height(style);
    bar_y + (bar_h - glyph_h).max(0) / 2
}

/// Typography and vertical rhythm metrics for Notepad chrome and editor text.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NotepadTextMetrics {
    pub menu_style: TextStyle,
    pub status_style: TextStyle,
    pub editor_style: TextStyle,
    pub editor_glyph_height: i32,
    pub editor_ascent: i32,
    pub line_height: i32,
    pub editor_text_y_offset: i32,
    pub editor_baseline_offset: i32,
    pub padding_x: i32,
    pub padding_y: i32,
    pub tab_width_chars: usize,
}

/// Computes exact text metrics and baseline offsets from `NotepadState`.
pub fn compute_text_metrics(state: &NotepadState) -> NotepadTextMetrics {
    // font_point_size is stored in tenths of a point (default 120 = 12pt).
    let pt = (state.font_point_size.max(60) as f32) / 10.0;
    let editor_px = pt.clamp(8.0, 48.0);
    let editor_style = TextStyle::mono(editor_px);
    let editor_glyph_height = effective_glyph_height(editor_style);
    let line_height = (editor_glyph_height + 4).max((editor_px * 1.35).round() as i32);
    let editor_text_y_offset = (line_height - editor_glyph_height).max(0) / 2;
    // Standard ~80% ascent ratio matches GDI / FreeType Lucida Console & Consolas.
    let editor_ascent = ((editor_glyph_height * 4) + 2) / 5;
    let editor_baseline_offset = editor_text_y_offset + editor_ascent;

    NotepadTextMetrics {
        menu_style: TextStyle::regular(11.0),
        status_style: TextStyle::regular(11.0),
        editor_style,
        editor_glyph_height,
        editor_ascent,
        line_height,
        editor_text_y_offset,
        editor_baseline_offset,
        padding_x: EDITOR_PADDING_X,
        padding_y: EDITOR_PADDING_Y,
        tab_width_chars: DEFAULT_TAB_WIDTH,
    }
}

/// Strips Win32 `&` mnemonic prefixes from menu titles and item labels.
pub fn strip_mnemonic(raw: &str) -> String {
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

/// Splits a menu item text (`"&Copy\tCtrl+C"`) into `(label, shortcut)`.
fn split_menu_item_text(raw: &str) -> (String, String) {
    if let Some(tab_pos) = raw.find('\t') {
        (
            strip_mnemonic(&raw[..tab_pos]),
            raw[tab_pos + 1..].to_string(),
        )
    } else {
        (strip_mnemonic(raw), String::new())
    }
}

/// Layout geometry for a single top-level menu bar button.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuBarItemLayout {
    pub index: usize,
    pub label: String,
    pub rect: Rect,
    pub text_x: i32,
    pub text_y: i32,
}

/// Layout geometry for a single row inside an open dropdown menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuDropdownItemLayout {
    pub id: Option<u16>,
    pub label: String,
    pub shortcut: String,
    pub rect: Rect,
    pub text_y: i32,
    pub enabled: bool,
    pub checked: bool,
    pub is_separator: bool,
}

/// Complete computed chrome geometry for the Notepad client area.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotepadChromeLayout {
    pub width: i32,
    pub height: i32,
    pub menu_bar_rect: Rect,
    pub menu_items: Vec<MenuBarItemLayout>,
    pub active_dropdown_rect: Option<Rect>,
    pub active_dropdown_items: Vec<MenuDropdownItemLayout>,
    pub editor_frame_rect: Rect,
    pub editor_rect: Rect,
    pub vscroll_rect: Option<Rect>,
    pub hscroll_rect: Option<Rect>,
    pub scroll_corner_rect: Option<Rect>,
    pub status_bar_rect: Option<Rect>,
    pub status_text_x: i32,
    pub status_text_y: i32,
}

/// Computes the exact menu bar, optional dropdown, editor area, and status bar layout.
pub fn compute_chrome_layout(state: &NotepadState, width: i32, height: i32) -> NotepadChromeLayout {
    let w = width.max(1);
    let h = height.max(1);
    let metrics = compute_text_metrics(state);

    let menu_h = MENU_BAR_HEIGHT.min(h);
    let menu_bar_rect = Rect::new(0, 0, w, menu_h);
    let menu_text_y = centered_text_y(menu_bar_rect.y, menu_bar_rect.h, metrics.menu_style);

    let mut menu_items = Vec::with_capacity(ID_MENUBAR_POPUPS.len());
    let mut mx = 4;
    for (idx, popup) in ID_MENUBAR_POPUPS.iter().enumerate() {
        let label = strip_mnemonic(popup.title);
        let text_w = measure_text_px(&label, metrics.menu_style).max(16);
        let pad_x = 8;
        let item_w = text_w + pad_x * 2;
        let rect = Rect::new(mx, menu_bar_rect.y + 1, item_w, (menu_h - 2).max(1));
        menu_items.push(MenuBarItemLayout {
            index: idx,
            label,
            rect,
            text_x: mx + pad_x,
            text_y: menu_text_y,
        });
        mx += item_w;
    }

    let status_bar_rect = if state.status_bar && h > menu_h + 10 {
        let sh = state.status_height.clamp(18, (h - menu_h).max(18));
        Some(Rect::new(0, h - sh, w, sh))
    } else {
        None
    };

    let status_h = status_bar_rect.map_or(0, |r| r.h);
    let editor_frame_rect = Rect::new(0, menu_bar_rect.bottom(), w, (h - menu_h - status_h).max(1));

    // Inset by 2px WS_EX_CLIENTEDGE sunken bevel around the edit control area.
    let bevel = if editor_frame_rect.w > CLIENT_EDGE_WIDTH * 2 + 2
        && editor_frame_rect.h > CLIENT_EDGE_WIDTH * 2 + 2
    {
        CLIENT_EDGE_WIDTH
    } else {
        0
    };
    let inner_x = editor_frame_rect.x + bevel;
    let inner_y = editor_frame_rect.y + bevel;
    let inner_w = (editor_frame_rect.w - bevel * 2).max(1);
    let inner_h = (editor_frame_rect.h - bevel * 2).max(1);

    let show_vscroll = inner_w > SCROLLBAR_SIZE + 8 && inner_h > SCROLLBAR_SIZE * 2;
    let show_hscroll = !state.word_wrap && inner_h > SCROLLBAR_SIZE + 8 && inner_w > SCROLLBAR_SIZE * 2;
    let vs_w = if show_vscroll { SCROLLBAR_SIZE } else { 0 };
    let hs_h = if show_hscroll { SCROLLBAR_SIZE } else { 0 };

    let editor_rect = Rect::new(
        inner_x,
        inner_y,
        (inner_w - vs_w).max(1),
        (inner_h - hs_h).max(1),
    );
    let vscroll_rect = if show_vscroll {
        Some(Rect::new(
            inner_x + inner_w - SCROLLBAR_SIZE,
            inner_y,
            SCROLLBAR_SIZE,
            (inner_h - hs_h).max(1),
        ))
    } else {
        None
    };
    let hscroll_rect = if show_hscroll {
        Some(Rect::new(
            inner_x,
            inner_y + inner_h - SCROLLBAR_SIZE,
            (inner_w - vs_w).max(1),
            SCROLLBAR_SIZE,
        ))
    } else {
        None
    };
    let scroll_corner_rect = if show_vscroll && show_hscroll {
        Some(Rect::new(
            inner_x + inner_w - SCROLLBAR_SIZE,
            inner_y + inner_h - SCROLLBAR_SIZE,
            SCROLLBAR_SIZE,
            SCROLLBAR_SIZE,
        ))
    } else {
        None
    };

    let (status_text_x, status_text_y) = if let Some(sb) = status_bar_rect {
        let st_w = measure_text_px(&state.status_text, metrics.status_style);
        let pane_x = (sb.w - st_w - 24).max(sb.x + 8);
        let st_y = centered_text_y(sb.y, sb.h, metrics.status_style);
        (pane_x, st_y)
    } else {
        (0, 0)
    };

    let mut active_dropdown_rect = None;
    let mut active_dropdown_items = Vec::new();
    if let Some(menu_idx) = state.active_menu {
        if let (Some(popup), Some(header)) = (ID_MENUBAR_POPUPS.get(menu_idx), menu_items.get(menu_idx)) {
            let enable_state = state.reset_menu();
            let mut max_label_w = 64;
            let mut max_short_w = 0;
            for entry in popup.items {
                if let MenuEntry::Item { text, .. } = entry {
                    let (lbl, sc) = split_menu_item_text(text);
                    max_label_w = max_label_w.max(measure_text_px(&lbl, metrics.menu_style));
                    if !sc.is_empty() {
                        max_short_w = max_short_w.max(measure_text_px(&sc, metrics.menu_style));
                    }
                }
            }
            let drop_w = (22 + max_label_w + if max_short_w > 0 { 18 + max_short_w } else { 0 } + 14)
                .min(w.max(80));
            let drop_x = header.rect.x.min((w - drop_w).max(0));
            let drop_y = menu_bar_rect.bottom();

            let mut cur_y = drop_y + 2;
            for entry in popup.items {
                match *entry {
                    MenuEntry::Separator => {
                        let rect = Rect::new(drop_x + 2, cur_y, (drop_w - 4).max(1), DROPDOWN_SEP_HEIGHT);
                        active_dropdown_items.push(MenuDropdownItemLayout {
                            id: None,
                            label: String::new(),
                            shortcut: String::new(),
                            rect,
                            text_y: cur_y,
                            enabled: false,
                            checked: false,
                            is_separator: true,
                        });
                        cur_y += DROPDOWN_SEP_HEIGHT;
                    }
                    MenuEntry::Item { id, text, .. } => {
                        let (label, shortcut) = split_menu_item_text(text);
                        let enabled = match id {
                            M_UNDO => enable_state.undo_enabled,
                            M_CUT => enable_state.cut_enabled,
                            M_COPY => enable_state.copy_enabled,
                            M_PASTE => enable_state.paste_enabled,
                            M_CLEAR => enable_state.clear_enabled,
                            M_SELECTALL => enable_state.select_all_enabled,
                            M_GOTO => enable_state.goto_enabled,
                            M_STATUSBAR => enable_state.status_bar_enabled,
                            _ => true,
                        };
                        let checked = match id {
                            M_WW => enable_state.word_wrap_checked,
                            M_STATUSBAR => enable_state.status_bar_checked,
                            _ => false,
                        };
                        let rect = Rect::new(drop_x + 2, cur_y, (drop_w - 4).max(1), DROPDOWN_ITEM_HEIGHT);
                        let text_y = centered_text_y(rect.y, rect.h, metrics.menu_style);
                        active_dropdown_items.push(MenuDropdownItemLayout {
                            id: Some(id),
                            label,
                            shortcut,
                            rect,
                            text_y,
                            enabled,
                            checked,
                            is_separator: false,
                        });
                        cur_y += DROPDOWN_ITEM_HEIGHT;
                    }
                }
            }
            let drop_h = (cur_y - drop_y + 2).max(4);
            active_dropdown_rect = Some(Rect::new(drop_x, drop_y, drop_w, drop_h));
        }
    }

    NotepadChromeLayout {
        width: w,
        height: h,
        menu_bar_rect,
        menu_items,
        active_dropdown_rect,
        active_dropdown_items,
        editor_frame_rect,
        editor_rect,
        vscroll_rect,
        hscroll_rect,
        scroll_corner_rect,
        status_bar_rect,
        status_text_x,
        status_text_y,
    }
}

/// A single visual row of editor text (after optional Word Wrap).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VisualLine {
    /// 0-based logical line index in the document.
    pub logical_line: usize,
    /// Inclusive starting character index in `state.text`.
    pub start_char: usize,
    /// Exclusive ending character index in `state.text` (excludes trailing `\r`/`\n`).
    pub end_char: usize,
    /// Characters belonging to this visual row.
    pub chars: Vec<char>,
}

/// Expands tab characters in `slice` to spaces aligned to `tab_width` columns.
pub fn expand_tabs(slice: &[char], tab_width: usize) -> String {
    let tw = tab_width.max(1);
    let mut out = String::with_capacity(slice.len());
    let mut col = 0usize;
    for &ch in slice {
        if ch == '\t' {
            let spaces = tw - (col % tw);
            for _ in 0..spaces {
                out.push(' ');
            }
            col += spaces;
        } else {
            out.push(ch);
            col += 1;
        }
    }
    out
}

/// Measures the exact horizontal pixel width of `line_chars[..count]` using the
/// active text renderer and tab-stop expansion.
pub fn measure_line_prefix_px(
    line_chars: &[char],
    count: usize,
    metrics: &NotepadTextMetrics,
) -> i32 {
    let n = count.min(line_chars.len());
    if n == 0 {
        return 0;
    }
    let expanded = expand_tabs(&line_chars[..n], metrics.tab_width_chars);
    measure_text_px(&expanded, metrics.editor_style)
}

/// Builds the visual lines for `state.text`, applying Word Wrap when `state.word_wrap` is enabled.
pub fn layout_visual_lines(
    state: &NotepadState,
    viewport_width: i32,
    metrics: &NotepadTextMetrics,
) -> Vec<VisualLine> {
    let all_chars: Vec<char> = state.text.chars().collect();
    let max_text_w = (viewport_width - metrics.padding_x * 2).max(16);
    let mut visual = Vec::new();

    let mut logical_line = 0usize;
    let mut pos = 0usize;
    loop {
        let line_start = pos;
        while pos < all_chars.len() && all_chars[pos] != '\n' {
            pos += 1;
        }
        let mut line_end = pos;
        if line_end > line_start && all_chars[line_end - 1] == '\r' {
            line_end -= 1;
        }
        let line_slice = &all_chars[line_start..line_end];

        if !state.word_wrap || line_slice.is_empty() {
            visual.push(VisualLine {
                logical_line,
                start_char: line_start,
                end_char: line_end,
                chars: line_slice.to_vec(),
            });
        } else {
            let mut seg_start = 0usize;
            while seg_start < line_slice.len() {
                let remaining = &line_slice[seg_start..];
                let full_w = measure_line_prefix_px(remaining, remaining.len(), metrics);
                if full_w <= max_text_w {
                    visual.push(VisualLine {
                        logical_line,
                        start_char: line_start + seg_start,
                        end_char: line_start + line_slice.len(),
                        chars: remaining.to_vec(),
                    });
                    break;
                }

                // Find largest prefix that fits within max_text_w.
                let mut fit = 1usize;
                let mut last_space_break = None;
                for len in 1..=remaining.len() {
                    let w = measure_line_prefix_px(remaining, len, metrics);
                    if w > max_text_w {
                        break;
                    }
                    fit = len;
                    if remaining[len - 1] == ' ' || remaining[len - 1] == '\t' {
                        last_space_break = Some(len);
                    }
                }

                let break_len = match last_space_break {
                    Some(sp) if sp > 0 && sp < remaining.len() => sp,
                    _ => fit.max(1),
                };

                visual.push(VisualLine {
                    logical_line,
                    start_char: line_start + seg_start,
                    end_char: line_start + seg_start + break_len,
                    chars: remaining[..break_len].to_vec(),
                });
                seg_start += break_len;
            }
        }

        if pos < all_chars.len() && all_chars[pos] == '\n' {
            pos += 1;
            logical_line += 1;
        } else {
            break;
        }
    }

    if visual.is_empty() {
        visual.push(VisualLine {
            logical_line: 0,
            start_char: 0,
            end_char: 0,
            chars: Vec::new(),
        });
    }

    visual
}

/// Visual position and exact bounding box of the caret for a character index.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CaretVisualPos {
    pub visual_row: usize,
    pub x: i32,
    pub row_y: i32,
    pub text_y: i32,
    pub baseline_y: i32,
    pub caret_rect: Rect,
}

/// Computes the exact pixel coordinates of `char_idx` in `lines` inside `editor_rect`.
pub fn caret_visual_pos(
    state: &NotepadState,
    lines: &[VisualLine],
    char_idx: usize,
    editor_rect: Rect,
    metrics: &NotepadTextMetrics,
) -> CaretVisualPos {
    let scroll_x = if state.word_wrap { 0 } else { state.scroll_x.max(0) };
    let scroll_y = state.scroll_y.max(0);

    let mut target_row = lines.len().saturating_sub(1);
    for (idx, vl) in lines.iter().enumerate() {
        if char_idx < vl.start_char {
            target_row = idx.saturating_sub(1);
            break;
        }
        let is_wrapped_continuation = lines
            .get(idx + 1)
            .is_some_and(|next| next.logical_line == vl.logical_line && next.start_char == vl.end_char);
        if is_wrapped_continuation {
            if char_idx < vl.end_char {
                target_row = idx;
                break;
            }
        } else if char_idx <= vl.end_char {
            target_row = idx;
            break;
        }
    }

    let vl = &lines[target_row];
    let col_chars = char_idx
        .saturating_sub(vl.start_char)
        .min(vl.chars.len());
    let advance_px = measure_line_prefix_px(&vl.chars, col_chars, metrics);
    let x = editor_rect.x + metrics.padding_x + advance_px - scroll_x;
    let row_y = editor_rect.y + metrics.padding_y + (target_row as i32) * metrics.line_height - scroll_y;
    let text_y = row_y + metrics.editor_text_y_offset;
    let baseline_y = row_y + metrics.editor_baseline_offset;
    let caret_rect = Rect::new(x, row_y + 1, 1, (metrics.line_height - 2).max(1));

    CaretVisualPos {
        visual_row: target_row,
        x,
        row_y,
        text_y,
        baseline_y,
        caret_rect,
    }
}

/// Maps a pixel coordinate `(px, py)` inside `editor_rect` to the nearest logical
/// character index in `state.text` (snapping to the closer half of each glyph).
pub fn hit_test_editor_point(
    state: &NotepadState,
    px: i32,
    py: i32,
    editor_rect: Rect,
    metrics: &NotepadTextMetrics,
) -> usize {
    let lines = layout_visual_lines(state, editor_rect.w, metrics);
    if lines.is_empty() {
        return 0;
    }

    let scroll_x = if state.word_wrap { 0 } else { state.scroll_x.max(0) };
    let scroll_y = state.scroll_y.max(0);
    let rel_y = py - editor_rect.y - metrics.padding_y + scroll_y;
    let row = if rel_y < 0 {
        0usize
    } else {
        ((rel_y / metrics.line_height.max(1)) as usize).min(lines.len() - 1)
    };

    let vl = &lines[row];
    let rel_x = (px - editor_rect.x - metrics.padding_x + scroll_x).max(0);
    if rel_x == 0 || vl.chars.is_empty() {
        return vl.start_char;
    }

    let mut prev_x = 0i32;
    for col in 1..=vl.chars.len() {
        let next_x = measure_line_prefix_px(&vl.chars, col, metrics);
        let mid_x = prev_x + (next_x - prev_x) / 2;
        if rel_x < mid_x {
            return vl.start_char + (col - 1);
        }
        prev_x = next_x;
    }

    vl.end_char
}

/// Scrolls `state.scroll_x` and `state.scroll_y` minimally so the active caret is
/// visible inside the editor viewport.
pub fn ensure_caret_visible(state: &mut NotepadState) {
    let layout = compute_chrome_layout(state, state.client_width, state.client_height);
    let metrics = compute_text_metrics(state);
    let lines = layout_visual_lines(state, layout.editor_rect.w, &metrics);
    let caret = caret_visual_pos(state, &lines, state.caret_pos, layout.editor_rect, &metrics);

    let top_limit = layout.editor_rect.y + metrics.padding_y;
    let bottom_limit = layout.editor_rect.bottom() - metrics.padding_y;
    if caret.row_y < top_limit {
        state.scroll_y = (state.scroll_y - (top_limit - caret.row_y)).max(0);
    } else if caret.row_y + metrics.line_height > bottom_limit {
        let delta = (caret.row_y + metrics.line_height) - bottom_limit;
        state.scroll_y = (state.scroll_y + delta).max(0);
    }

    if state.word_wrap {
        state.scroll_x = 0;
    } else {
        let left_limit = layout.editor_rect.x + metrics.padding_x;
        let right_limit = layout.editor_rect.right() - metrics.padding_x - 2;
        if caret.x < left_limit {
            state.scroll_x = (state.scroll_x - (left_limit - caret.x)).max(0);
        } else if caret.x > right_limit {
            state.scroll_x = (state.scroll_x + (caret.x - right_limit)).max(0);
        }
    }
}

/// Outcome of an interactive mouse event on the Notepad window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseHitResult {
    None,
    MenuOpened(usize),
    MenuClosed,
    MenuCommand(u16),
    EditorCaretPlaced(usize),
    EditorSelectionUpdated(usize, usize),
}

/// Handles a left mouse button press at client coordinates `(x, y)`.
pub fn handle_mouse_down(
    state: &mut NotepadState,
    x: i32,
    y: i32,
    shift: bool,
    formatted_time_date: &str,
) -> MouseHitResult {
    let layout = compute_chrome_layout(state, state.client_width, state.client_height);

    // 1. Check open dropdown items first (overlay sits above editor).
    if let Some(drop_rect) = layout.active_dropdown_rect {
        if drop_rect.contains(x, y) {
            for item in &layout.active_dropdown_items {
                if !item.is_separator && item.rect.contains(x, y) {
                    if item.enabled {
                        if let Some(cmd_id) = item.id {
                            state.active_menu = None;
                            state.hovered_dropdown_item = None;
                            np_command(state, cmd_id, formatted_time_date);
                            return MouseHitResult::MenuCommand(cmd_id);
                        }
                    }
                    return MouseHitResult::None;
                }
            }
            return MouseHitResult::None;
        }
    }

    // 2. Check menu bar buttons.
    if layout.menu_bar_rect.contains(x, y) {
        for item in &layout.menu_items {
            if item.rect.contains(x, y) {
                if state.active_menu == Some(item.index) {
                    state.active_menu = None;
                    state.hovered_dropdown_item = None;
                    return MouseHitResult::MenuClosed;
                }
                state.active_menu = Some(item.index);
                state.hovered_menu = Some(item.index);
                state.hovered_dropdown_item = None;
                state.is_dragging = false;
                return MouseHitResult::MenuOpened(item.index);
            }
        }
        if state.active_menu.is_some() {
            state.active_menu = None;
            return MouseHitResult::MenuClosed;
        }
        return MouseHitResult::None;
    }

    // 3. Clicking outside any menu closes the dropdown.
    if state.active_menu.is_some() {
        state.active_menu = None;
        state.hovered_dropdown_item = None;
    }

    // 4. Click inside scrollbars scrolls vertically or horizontally.
    if let Some(vs) = layout.vscroll_rect {
        if vs.contains(x, y) {
            let metrics = compute_text_metrics(state);
            let lines = layout_visual_lines(state, layout.editor_rect.w, &metrics);
            let total_h = (lines.len() as i32) * metrics.line_height + metrics.padding_y * 2;
            let max_scroll = (total_h - layout.editor_rect.h).max(0);
            let arrow_h = SCROLLBAR_SIZE.min(vs.h / 2);
            if y < vs.y + arrow_h {
                state.scroll_y = (state.scroll_y - metrics.line_height).clamp(0, max_scroll);
            } else if y >= vs.bottom() - arrow_h {
                state.scroll_y = (state.scroll_y + metrics.line_height).clamp(0, max_scroll);
            } else {
                let mid = vs.y + vs.h / 2;
                let page = (layout.editor_rect.h - metrics.line_height).max(metrics.line_height);
                if y < mid {
                    state.scroll_y = (state.scroll_y - page).clamp(0, max_scroll);
                } else {
                    state.scroll_y = (state.scroll_y + page).clamp(0, max_scroll);
                }
            }
            return MouseHitResult::None;
        }
    }
    if let Some(hs) = layout.hscroll_rect {
        if hs.contains(x, y) && !state.word_wrap {
            let metrics = compute_text_metrics(state);
            let lines = layout_visual_lines(state, layout.editor_rect.w, &metrics);
            let content_w = max_visual_line_width(&lines, &metrics) + metrics.padding_x * 2;
            let max_scroll_x = (content_w - layout.editor_rect.w).max(0);
            let arrow_w = SCROLLBAR_SIZE.min(hs.w / 2);
            let step = 24;
            if x < hs.x + arrow_w {
                state.scroll_x = (state.scroll_x - step).clamp(0, max_scroll_x);
            } else if x >= hs.right() - arrow_w {
                state.scroll_x = (state.scroll_x + step).clamp(0, max_scroll_x);
            } else {
                let mid = hs.x + hs.w / 2;
                let page = (layout.editor_rect.w - step).max(step);
                if x < mid {
                    state.scroll_x = (state.scroll_x - page).clamp(0, max_scroll_x);
                } else {
                    state.scroll_x = (state.scroll_x + page).clamp(0, max_scroll_x);
                }
            }
            return MouseHitResult::None;
        }
    }

    // 5. Click inside editor places caret or extends selection (with Shift) and starts drag.
    if layout.editor_rect.contains(x, y) {
        let metrics = compute_text_metrics(state);
        let pos = hit_test_editor_point(state, x, y, layout.editor_rect, &metrics);
        state.is_dragging = true;
        if shift {
            state.extend_selection_to(pos);
            ensure_caret_visible(state);
            return MouseHitResult::EditorSelectionUpdated(state.sel_start, state.sel_end);
        }
        state.set_selection(pos, pos);
        ensure_caret_visible(state);
        return MouseHitResult::EditorCaretPlaced(pos);
    }

    MouseHitResult::None
}

/// Handles mouse movement at client coordinates `(x, y)` for drag selection and menu hover switching.
pub fn handle_mouse_move(
    state: &mut NotepadState,
    x: i32,
    y: i32,
    left_button_down: bool,
) -> MouseHitResult {
    let layout = compute_chrome_layout(state, state.client_width, state.client_height);

    // Track menu bar hover highlight even when no dropdown is open.
    let next_hovered_menu = if layout.menu_bar_rect.contains(x, y) {
        layout
            .menu_items
            .iter()
            .find(|item| item.rect.contains(x, y))
            .map(|item| item.index)
    } else {
        None
    };
    state.hovered_menu = next_hovered_menu;

    // Track open dropdown item hover highlight.
    state.hovered_dropdown_item = if let Some(drop_rect) = layout.active_dropdown_rect {
        if drop_rect.contains(x, y) {
            layout
                .active_dropdown_items
                .iter()
                .enumerate()
                .find(|(_, item)| !item.is_separator && item.enabled && item.rect.contains(x, y))
                .map(|(idx, _)| idx)
        } else {
            None
        }
    } else {
        None
    };

    // Classic Win32 menu bar hover switching when a popup is already open.
    if state.active_menu.is_some() && layout.menu_bar_rect.contains(x, y) {
        for item in &layout.menu_items {
            if item.rect.contains(x, y) && state.active_menu != Some(item.index) {
                state.active_menu = Some(item.index);
                state.hovered_dropdown_item = None;
                return MouseHitResult::MenuOpened(item.index);
            }
        }
    }

    if state.is_dragging && left_button_down {
        let metrics = compute_text_metrics(state);
        let pos = hit_test_editor_point(state, x, y, layout.editor_rect, &metrics);
        state.extend_selection_to(pos);
        ensure_caret_visible(state);
        return MouseHitResult::EditorSelectionUpdated(state.sel_start, state.sel_end);
    }

    MouseHitResult::None
}

/// Ends any active drag selection on left mouse button release.
pub fn handle_mouse_up(state: &mut NotepadState) {
    state.is_dragging = false;
}

/// Handles a double-click inside the editor to select the word under `(x, y)`.
pub fn handle_mouse_double_click(state: &mut NotepadState, x: i32, y: i32) -> MouseHitResult {
    let layout = compute_chrome_layout(state, state.client_width, state.client_height);
    state.active_menu = None;
    state.hovered_dropdown_item = None;
    state.is_dragging = false;
    if layout.editor_rect.contains(x, y) {
        let metrics = compute_text_metrics(state);
        let pos = hit_test_editor_point(state, x, y, layout.editor_rect, &metrics);
        state.select_word_at(pos);
        ensure_caret_visible(state);
        return MouseHitResult::EditorSelectionUpdated(state.sel_start, state.sel_end);
    }
    MouseHitResult::None
}

/// Handles vertical mouse wheel scrolling (`wheel_delta > 0` scrolls up, `< 0` scrolls down).
pub fn handle_mouse_wheel(state: &mut NotepadState, wheel_delta: i16) {
    let layout = compute_chrome_layout(state, state.client_width, state.client_height);
    let metrics = compute_text_metrics(state);
    let lines = layout_visual_lines(state, layout.editor_rect.w, &metrics);
    let total_h = (lines.len() as i32) * metrics.line_height + metrics.padding_y * 2;
    let max_scroll = (total_h - layout.editor_rect.h).max(0);
    let notches = (wheel_delta as i32) / 120;
    let step = if notches == 0 {
        if wheel_delta > 0 { 1 } else if wheel_delta < 0 { -1 } else { 0 }
    } else {
        notches * 3
    };
    state.scroll_y = (state.scroll_y - step * metrics.line_height).clamp(0, max_scroll);
}

// ============================================================================
// Software RGBA32 Renderer
// ============================================================================

fn fill_rect(buf: &mut [u8], stride_px: usize, fb_h: i32, rect: Rect, rgba: [u8; 4]) {
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(stride_px as i32);
    let y1 = rect.bottom().min(fb_h);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for py in y0..y1 {
        let row_base = (py as usize) * stride_px * 4;
        for px in x0..x1 {
            let idx = row_base + (px as usize) * 4;
            if idx + 3 < buf.len() {
                buf[idx] = rgba[0];
                buf[idx + 1] = rgba[1];
                buf[idx + 2] = rgba[2];
                buf[idx + 3] = rgba[3];
            }
        }
    }
}

fn draw_rect_outline(buf: &mut [u8], stride_px: usize, fb_h: i32, rect: Rect, rgba: [u8; 4]) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x, rect.y, rect.w, 1), rgba);
    fill_rect(
        buf,
        stride_px,
        fb_h,
        Rect::new(rect.x, rect.bottom() - 1, rect.w, 1),
        rgba,
    );
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x, rect.y, 1, rect.h), rgba);
    fill_rect(
        buf,
        stride_px,
        fb_h,
        Rect::new(rect.right() - 1, rect.y, 1, rect.h),
        rgba,
    );
}

fn max_visual_line_width(lines: &[VisualLine], metrics: &NotepadTextMetrics) -> i32 {
    lines
        .iter()
        .map(|vl| measure_line_prefix_px(&vl.chars, vl.chars.len(), metrics))
        .max()
        .unwrap_or(0)
}

fn draw_sunken_client_edge(buf: &mut [u8], stride_px: usize, fb_h: i32, rect: Rect) {
    if rect.w < 4 || rect.h < 4 {
        return;
    }
    // Outer top/left: COLOR_3DSHADOW
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x, rect.y, rect.w - 1, 1), COL_EDGE_SHADOW);
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x, rect.y, 1, rect.h - 1), COL_EDGE_SHADOW);
    // Outer bottom/right: COLOR_3DHILIGHT
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x, rect.bottom() - 1, rect.w, 1), COL_CHROME_HIGHLIGHT);
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.right() - 1, rect.y, 1, rect.h), COL_CHROME_HIGHLIGHT);
    // Inner top/left: COLOR_3DDKSHADOW
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x + 1, rect.y + 1, rect.w - 3, 1), COL_EDGE_DKSHADOW);
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x + 1, rect.y + 1, 1, rect.h - 3), COL_EDGE_DKSHADOW);
    // Inner bottom/right: COLOR_3DLIGHT
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x + 1, rect.bottom() - 2, rect.w - 2, 1), COL_EDGE_LIGHT);
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.right() - 2, rect.y + 1, 1, rect.h - 2), COL_EDGE_LIGHT);
}

fn draw_raised_bevel(buf: &mut [u8], stride_px: usize, fb_h: i32, rect: Rect) {
    if rect.w < 2 || rect.h < 2 {
        return;
    }
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x, rect.y, rect.w - 1, 1), COL_CHROME_HIGHLIGHT);
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x, rect.y, 1, rect.h - 1), COL_CHROME_HIGHLIGHT);
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.x, rect.bottom() - 1, rect.w, 1), COL_EDGE_DKSHADOW);
    fill_rect(buf, stride_px, fb_h, Rect::new(rect.right() - 1, rect.y, 1, rect.h), COL_EDGE_DKSHADOW);
    if rect.w >= 4 && rect.h >= 4 {
        fill_rect(buf, stride_px, fb_h, Rect::new(rect.x + 1, rect.y + 1, rect.w - 3, 1), COL_EDGE_LIGHT);
        fill_rect(buf, stride_px, fb_h, Rect::new(rect.x + 1, rect.y + 1, 1, rect.h - 3), COL_EDGE_LIGHT);
        fill_rect(buf, stride_px, fb_h, Rect::new(rect.x + 1, rect.bottom() - 2, rect.w - 2, 1), COL_EDGE_SHADOW);
        fill_rect(buf, stride_px, fb_h, Rect::new(rect.right() - 2, rect.y + 1, 1, rect.h - 2), COL_EDGE_SHADOW);
    }
}

fn draw_arrow_up(buf: &mut [u8], stride_px: usize, fb_h: i32, btn: Rect) {
    let cx = btn.x + btn.w / 2;
    let cy = btn.y + btn.h / 2 - 1;
    for row in 0..4 {
        fill_rect(
            buf,
            stride_px,
            fb_h,
            Rect::new(cx - row, cy + row, row * 2 + 1, 1),
            COL_SCROLL_ARROW,
        );
    }
}

fn draw_arrow_down(buf: &mut [u8], stride_px: usize, fb_h: i32, btn: Rect) {
    let cx = btn.x + btn.w / 2;
    let cy = btn.y + btn.h / 2 + 2;
    for row in 0..4 {
        fill_rect(
            buf,
            stride_px,
            fb_h,
            Rect::new(cx - row, cy - row, row * 2 + 1, 1),
            COL_SCROLL_ARROW,
        );
    }
}

fn draw_arrow_left(buf: &mut [u8], stride_px: usize, fb_h: i32, btn: Rect) {
    let cx = btn.x + btn.w / 2 - 1;
    let cy = btn.y + btn.h / 2;
    for col in 0..4 {
        fill_rect(
            buf,
            stride_px,
            fb_h,
            Rect::new(cx + col, cy - col, 1, col * 2 + 1),
            COL_SCROLL_ARROW,
        );
    }
}

fn draw_arrow_right(buf: &mut [u8], stride_px: usize, fb_h: i32, btn: Rect) {
    let cx = btn.x + btn.w / 2 + 2;
    let cy = btn.y + btn.h / 2;
    for col in 0..4 {
        fill_rect(
            buf,
            stride_px,
            fb_h,
            Rect::new(cx - col, cy - col, 1, col * 2 + 1),
            COL_SCROLL_ARROW,
        );
    }
}

fn draw_vscrollbar(
    buf: &mut [u8],
    stride_px: usize,
    fb_h: i32,
    rect: Rect,
    scroll_y: i32,
    content_h: i32,
    viewport_h: i32,
) {
    fill_rect(buf, stride_px, fb_h, rect, COL_SCROLL_TRACK);
    let arrow_h = SCROLLBAR_SIZE.min(rect.h / 2);
    let up_btn = Rect::new(rect.x, rect.y, rect.w, arrow_h);
    let dn_btn = Rect::new(rect.x, rect.bottom() - arrow_h, rect.w, arrow_h);
    fill_rect(buf, stride_px, fb_h, up_btn, COL_SCROLL_FACE);
    draw_raised_bevel(buf, stride_px, fb_h, up_btn);
    draw_arrow_up(buf, stride_px, fb_h, up_btn);

    fill_rect(buf, stride_px, fb_h, dn_btn, COL_SCROLL_FACE);
    draw_raised_bevel(buf, stride_px, fb_h, dn_btn);
    draw_arrow_down(buf, stride_px, fb_h, dn_btn);

    let track_y = up_btn.bottom();
    let track_h = (dn_btn.y - track_y).max(0);
    if track_h >= 8 {
        let total = content_h.max(viewport_h).max(1);
        let max_scroll = (total - viewport_h).max(0);
        let thumb_h = if max_scroll == 0 {
            track_h
        } else {
            (((viewport_h as i64) * (track_h as i64)) / (total as i64))
                .clamp(16, track_h as i64) as i32
        };
        let travel = (track_h - thumb_h).max(0);
        let thumb_y = if max_scroll == 0 {
            track_y
        } else {
            track_y + (((scroll_y.clamp(0, max_scroll) as i64) * (travel as i64)) / (max_scroll as i64)) as i32
        };
        let thumb = Rect::new(rect.x, thumb_y, rect.w, thumb_h);
        fill_rect(buf, stride_px, fb_h, thumb, COL_SCROLL_FACE);
        draw_raised_bevel(buf, stride_px, fb_h, thumb);
    }
}

fn draw_hscrollbar(
    buf: &mut [u8],
    stride_px: usize,
    fb_h: i32,
    rect: Rect,
    scroll_x: i32,
    content_w: i32,
    viewport_w: i32,
) {
    fill_rect(buf, stride_px, fb_h, rect, COL_SCROLL_TRACK);
    let arrow_w = SCROLLBAR_SIZE.min(rect.w / 2);
    let left_btn = Rect::new(rect.x, rect.y, arrow_w, rect.h);
    let right_btn = Rect::new(rect.right() - arrow_w, rect.y, arrow_w, rect.h);
    fill_rect(buf, stride_px, fb_h, left_btn, COL_SCROLL_FACE);
    draw_raised_bevel(buf, stride_px, fb_h, left_btn);
    draw_arrow_left(buf, stride_px, fb_h, left_btn);

    fill_rect(buf, stride_px, fb_h, right_btn, COL_SCROLL_FACE);
    draw_raised_bevel(buf, stride_px, fb_h, right_btn);
    draw_arrow_right(buf, stride_px, fb_h, right_btn);

    let track_x = left_btn.right();
    let track_w = (right_btn.x - track_x).max(0);
    if track_w >= 8 {
        let total = content_w.max(viewport_w).max(1);
        let max_scroll = (total - viewport_w).max(0);
        let thumb_w = if max_scroll == 0 {
            track_w
        } else {
            (((viewport_w as i64) * (track_w as i64)) / (total as i64))
                .clamp(16, track_w as i64) as i32
        };
        let travel = (track_w - thumb_w).max(0);
        let thumb_x = if max_scroll == 0 {
            track_x
        } else {
            track_x + (((scroll_x.clamp(0, max_scroll) as i64) * (travel as i64)) / (max_scroll as i64)) as i32
        };
        let thumb = Rect::new(thumb_x, rect.y, thumb_w, rect.h);
        fill_rect(buf, stride_px, fb_h, thumb, COL_SCROLL_FACE);
        draw_raised_bevel(buf, stride_px, fb_h, thumb);
    }
}

/// Renders the complete Notepad window (menu bar, editor text, selection, caret,
/// sunken WS_EX_CLIENTEDGE bevel, vertical/horizontal scrollbars, status bar,
/// and optional active dropdown menu) into an RGBA32 framebuffer.
pub fn render_notepad_rgba32(state: &NotepadState, width: u32, height: u32) -> Vec<u8> {
    let w = width.max(1) as i32;
    let h = height.max(1) as i32;
    let stride = w as usize;
    let mut buf = vec![0xFFu8; stride * (h as usize) * 4];

    let layout = compute_chrome_layout(state, w, h);
    let metrics = compute_text_metrics(state);

    // 1. Menu bar background + bottom hairline.
    fill_rect(&mut buf, stride, h, layout.menu_bar_rect, COL_CHROME_BG);
    fill_rect(
        &mut buf,
        stride,
        h,
        Rect::new(0, layout.menu_bar_rect.bottom() - 1, w, 1),
        COL_CHROME_BORDER,
    );
    for item in &layout.menu_items {
        let is_active = state.active_menu == Some(item.index);
        let is_hovered = !is_active && state.hovered_menu == Some(item.index);
        if is_active {
            fill_rect(&mut buf, stride, h, item.rect, COL_SEL_BG);
        } else if is_hovered {
            // Subtle raised highlight on hovered top-level menu bar button.
            fill_rect(&mut buf, stride, h, item.rect, [0xE5, 0xF3, 0xFF, 0xFF]);
            draw_rect_outline(&mut buf, stride, h, item.rect, [0x99, 0xD1, 0xFF, 0xFF]);
        }
        let fg = if is_active { COL_SEL_FG } else { COL_TEXT_FG };
        draw_text_rgba32(
            &mut buf,
            stride,
            item.text_x,
            item.text_y,
            &item.label,
            fg,
            metrics.menu_style,
            item.rect.right().min(w),
        );
    }

    // 2. Editor area sunken WS_EX_CLIENTEDGE 2px bevel, background, text rows, selection highlight, and caret.
    draw_sunken_client_edge(&mut buf, stride, h, layout.editor_frame_rect);
    let ed = layout.editor_rect;
    fill_rect(&mut buf, stride, h, ed, COL_EDITOR_BG);

    let lines = layout_visual_lines(state, ed.w, &metrics);
    let scroll_x = if state.word_wrap { 0 } else { state.scroll_x.max(0) };
    let scroll_y = state.scroll_y.max(0);
    let has_sel = state.sel_start < state.sel_end;
    let clip_right = (ed.right() - metrics.padding_x).max(ed.x);

    for (row_idx, vl) in lines.iter().enumerate() {
        let row_y = ed.y + metrics.padding_y + (row_idx as i32) * metrics.line_height - scroll_y;
        // Strict vertical clip so editor text never bleeds into menu bar or status bar.
        if row_y + metrics.line_height <= ed.y || row_y >= ed.bottom() {
            continue;
        }
        let text_y = row_y + metrics.editor_text_y_offset;
        if text_y < ed.y || text_y + metrics.editor_glyph_height > ed.bottom() {
            continue;
        }

        let base_x = ed.x + metrics.padding_x - scroll_x;

        if has_sel && state.sel_end > vl.start_char && state.sel_start < vl.end_char {
            let local_sel_s = state.sel_start.saturating_sub(vl.start_char).min(vl.chars.len());
            let local_sel_e = state.sel_end.saturating_sub(vl.start_char).min(vl.chars.len());
            let pre_px = measure_line_prefix_px(&vl.chars, local_sel_s, &metrics);
            let sel_end_px = measure_line_prefix_px(&vl.chars, local_sel_e, &metrics);

            let sel_x0 = (base_x + pre_px).max(ed.x);
            let sel_x1 = (base_x + sel_end_px).min(ed.right());
            if sel_x1 > sel_x0 {
                fill_rect(
                    &mut buf,
                    stride,
                    h,
                    Rect::new(sel_x0, row_y.max(ed.y), sel_x1 - sel_x0, metrics.line_height.min(ed.bottom() - row_y.max(ed.y))),
                    COL_SEL_BG,
                );
            }

            if local_sel_s > 0 {
                let pre_text = expand_tabs(&vl.chars[..local_sel_s], metrics.tab_width_chars);
                draw_text_rgba32(
                    &mut buf,
                    stride,
                    base_x,
                    text_y,
                    &pre_text,
                    COL_TEXT_FG,
                    metrics.editor_style,
                    clip_right,
                );
            }
            if local_sel_e > local_sel_s {
                let mid_text = expand_tabs(&vl.chars[local_sel_s..local_sel_e], metrics.tab_width_chars);
                draw_text_rgba32(
                    &mut buf,
                    stride,
                    base_x + pre_px,
                    text_y,
                    &mid_text,
                    COL_SEL_FG,
                    metrics.editor_style,
                    clip_right,
                );
            }
            if local_sel_e < vl.chars.len() {
                let post_text = expand_tabs(&vl.chars[local_sel_e..], metrics.tab_width_chars);
                draw_text_rgba32(
                    &mut buf,
                    stride,
                    base_x + sel_end_px,
                    text_y,
                    &post_text,
                    COL_TEXT_FG,
                    metrics.editor_style,
                    clip_right,
                );
            }
        } else if !vl.chars.is_empty() {
            let line_text = expand_tabs(&vl.chars, metrics.tab_width_chars);
            draw_text_rgba32(
                &mut buf,
                stride,
                base_x,
                text_y,
                &line_text,
                COL_TEXT_FG,
                metrics.editor_style,
                clip_right,
            );
        }
    }

    // 3. Draw caret aligned strictly to the active row and text baseline.
    if state.caret_visible {
        let caret = caret_visual_pos(state, &lines, state.caret_pos, ed, &metrics);
        if caret.caret_rect.x >= ed.x
            && caret.caret_rect.x < ed.right()
            && caret.caret_rect.y >= ed.y
            && caret.caret_rect.bottom() <= ed.bottom()
        {
            fill_rect(&mut buf, stride, h, caret.caret_rect, COL_CARET);
        }
    }

    // 3b. Authentic vertical and horizontal scrollbars (17px track + arrows + proportional thumb).
    let content_h = (lines.len() as i32) * metrics.line_height + metrics.padding_y * 2;
    let content_w = max_visual_line_width(&lines, &metrics) + metrics.padding_x * 2;
    if let Some(vs) = layout.vscroll_rect {
        draw_vscrollbar(&mut buf, stride, h, vs, scroll_y, content_h, ed.h);
    }
    if let Some(hs) = layout.hscroll_rect {
        draw_hscrollbar(&mut buf, stride, h, hs, scroll_x, content_w, ed.w);
    }
    if let Some(corner) = layout.scroll_corner_rect {
        fill_rect(&mut buf, stride, h, corner, COL_CHROME_BG);
    }

    // 4. Status bar (when visible) with crisp vertical centering.
    if let Some(sb) = layout.status_bar_rect {
        fill_rect(&mut buf, stride, h, sb, COL_CHROME_BG);
        fill_rect(&mut buf, stride, h, Rect::new(sb.x, sb.y, sb.w, 1), COL_CHROME_BORDER);
        fill_rect(
            &mut buf,
            stride,
            h,
            Rect::new(sb.x, sb.y + 1, sb.w, 1),
            COL_CHROME_HIGHLIGHT,
        );
        // Sunken separator before the Ln/Col pane.
        let sep_x = (layout.status_text_x - 8).max(sb.x + 2);
        fill_rect(
            &mut buf,
            stride,
            h,
            Rect::new(sep_x, sb.y + 3, 1, (sb.h - 5).max(1)),
            COL_CHROME_BORDER,
        );
        draw_text_rgba32(
            &mut buf,
            stride,
            layout.status_text_x,
            layout.status_text_y,
            &state.status_text,
            COL_TEXT_FG,
            metrics.status_style,
            sb.right() - 4,
        );
    }

    // 5. Open dropdown menu overlay (drawn last on top of editor and status bar).
    if let Some(drop_rect) = layout.active_dropdown_rect {
        fill_rect(&mut buf, stride, h, drop_rect, COL_CHROME_BG);
        draw_rect_outline(&mut buf, stride, h, drop_rect, COL_MENU_BORDER);
        for (idx, item) in layout.active_dropdown_items.iter().enumerate() {
            if item.is_separator {
                let sy = item.rect.y + item.rect.h / 2;
                fill_rect(
                    &mut buf,
                    stride,
                    h,
                    Rect::new(item.rect.x + 4, sy, (item.rect.w - 8).max(1), 1),
                    COL_CHROME_BORDER,
                );
                continue;
            }
            let is_hovered = item.enabled && state.hovered_dropdown_item == Some(idx);
            if is_hovered {
                fill_rect(&mut buf, stride, h, item.rect, COL_SEL_BG);
            }
            let fg = if !item.enabled {
                COL_TEXT_DISABLED
            } else if is_hovered {
                COL_SEL_FG
            } else {
                COL_TEXT_FG
            };
            if item.checked {
                draw_text_rgba32(
                    &mut buf,
                    stride,
                    item.rect.x + 5,
                    item.text_y,
                    "*",
                    fg,
                    metrics.menu_style,
                    item.rect.x + 18,
                );
            }
            draw_text_rgba32(
                &mut buf,
                stride,
                item.rect.x + 20,
                item.text_y,
                &item.label,
                fg,
                metrics.menu_style,
                item.rect.right() - 6,
            );
            if !item.shortcut.is_empty() {
                let sc_w = measure_text_px(&item.shortcut, metrics.menu_style);
                let sc_x = (item.rect.right() - sc_w - 8).max(item.rect.x + 24);
                draw_text_rgba32(
                    &mut buf,
                    stride,
                    sc_x,
                    item.text_y,
                    &item.shortcut,
                    fg,
                    metrics.menu_style,
                    item.rect.right() - 4,
                );
            }
        }
    }

    buf
}
