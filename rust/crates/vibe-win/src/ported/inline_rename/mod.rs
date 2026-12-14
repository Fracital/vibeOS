#![forbid(unsafe_code)]

//! 1:1 port of Windows NT 5.1 `SHRename` / `LVM_EDITLABEL` inline shortcut and
//! file renaming (`shell/comctl32/v6/lvicon.c` + `shell/shell32/path.c` +
//! `shell/shell32/shlexec.c`), with per-era Windows chrome palettes, exact
//! `ported::text_render` geometry, and an RGBA32 software renderer.

pub mod editor;

pub use editor::{
    initial_selection_range, is_illegal_filename_char, is_reserved_dos_device_name,
    validate_filename, BalloonTip, InlineRenameEditor, KeyModifiers, RenameDrawCall,
    RenameErrorKind, RenameOutcome, RenameRect, RenameSession, RenameThemeEra,
    RenameValidationError, BALLOON_TIMEOUT_MS, CARET_BLINK_MS, COLOR_BALLOON_BG,
    COLOR_BALLOON_BORDER, COLOR_BLACK, COLOR_CLASSIC_BORDER, COLOR_SELECTION_BG,
    COLOR_VISTA7_BORDER, COLOR_WHITE, COLOR_WIN10_BORDER, COLOR_WIN11_ACCENT, COLOR_WIN11_BORDER,
    COLOR_WIN11_TEXT, COLOR_XP_BORDER, EMPTY_NAME_TOOLTIP, EM_GETSEL, EM_HIDEBALLOONTIP,
    EM_LIMITTEXT, EM_SETSEL, EM_SHOWBALLOONTIP, ILLEGAL_CHARS_TOOLTIP, ILLEGAL_FILENAME_CHARS,
    LVM_CANCELEDITLABEL, LVM_EDITLABEL, LVM_EDITLABELA, LVM_EDITLABELW, LVM_FIRST,
    LVM_GETEDITCONTROL, LVN_BEGINLABELEDIT, LVN_BEGINLABELEDITA, LVN_BEGINLABELEDITW,
    LVN_ENDLABELEDIT, LVN_ENDLABELEDITA, LVN_ENDLABELEDITW, LVN_FIRST, MAX_FILENAME_LEN,
    RESERVED_DEVICE_NAME_TOOLTIP, RESERVED_DOS_DEVICE_NAMES, VK_A, VK_BACK, VK_C, VK_DELETE,
    VK_END, VK_ESCAPE, VK_F2, VK_HOME, VK_LEFT, VK_RETURN, VK_RIGHT, VK_V, VK_X,
};

use alloc::string::ToString;
use alloc::vec::Vec;

use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};

// Authentic per-era Windows highlight, bevel, focus halo, and balloon colors (0xAARRGGBB).
pub const COLOR_CLASSIC_SELECTION_BG: u32 = 0xFF0A_246A;
pub const COLOR_XP_SELECTION_BG: u32 = 0xFF31_6AC5;
pub const COLOR_XP_INNER_TOP: u32 = 0xFFE6_EEF5;
pub const COLOR_VISTA7_SELECTION_BG: u32 = 0xFF33_99FF;
pub const COLOR_VISTA7_OUTER_HALO: u32 = 0x80B8_D6FB;
pub const COLOR_VISTA7_INNER_TOP: u32 = 0xFFE3_F0FC;
pub const COLOR_VISTA7_BALLOON_TOP: u32 = 0xFFFF_FFFF;
pub const COLOR_VISTA7_BALLOON_BOTTOM: u32 = 0xFFE4_E5F0;
pub const COLOR_WIN10_BALLOON_BG: u32 = 0xFFFF_FFFF;
pub const COLOR_WIN10_BALLOON_BORDER: u32 = 0xFFCC_CCCC;
pub const COLOR_WIN10_ERROR_BADGE: u32 = 0xFFE8_1123;
pub const COLOR_WIN11_SELECTION_BG: u32 = 0xFF00_67C0;
pub const COLOR_WIN11_TOP_BORDER: u32 = 0xFFE5_E5E5;
pub const COLOR_WIN11_BALLOON_BG: u32 = 0xFFFF_FFFF;
pub const COLOR_WIN11_BALLOON_BORDER: u32 = 0xFFE0_E0E0;
pub const COLOR_WIN11_ERROR_BADGE: u32 = 0xFFC4_2B1C;
pub const COLOR_CLASSIC_ERROR_BADGE: u32 = 0xFFD1_3438;
pub const COLOR_SOFT_SHADOW: u32 = 0x2600_0000;

/// Authentic per-era Windows visual palette and typography metrics for the
/// inline `LVM_EDITLABEL` edit box and its `EM_SHOWBALLOONTIP` validation popup.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InlineRenamePalette {
    pub bg: u32,
    pub border: u32,
    pub top_border: u32,
    pub inner_top_highlight: Option<u32>,
    pub outer_focus_halo: Option<u32>,
    pub bottom_accent: Option<u32>,
    pub bottom_accent_height: i32,
    pub corner_radius: i32,
    pub pad_x: i32,
    pub pad_y: i32,
    pub text_color: u32,
    pub selection_bg: u32,
    pub selection_text: u32,
    pub caret_color: u32,
    pub caret_on_selection: u32,
    pub font_family: &'static str,
    pub text_style: TextStyle,
    pub smoothing: WindowsFontSmoothingMode,
    pub balloon_bg_top: u32,
    pub balloon_bg_bottom: u32,
    pub balloon_border: u32,
    pub balloon_text: u32,
    pub balloon_error_badge: u32,
    pub balloon_radius: i32,
    pub has_box_shadow: bool,
}

/// Returns the authentic Windows visual palette and typography settings for `era`.
pub const fn inline_rename_palette(era: RenameThemeEra) -> InlineRenamePalette {
    match era {
        RenameThemeEra::Classic => InlineRenamePalette {
            bg: COLOR_WHITE,
            border: COLOR_CLASSIC_BORDER,
            top_border: COLOR_CLASSIC_BORDER,
            inner_top_highlight: None,
            outer_focus_halo: None,
            bottom_accent: None,
            bottom_accent_height: 0,
            corner_radius: 0,
            pad_x: 3,
            pad_y: 2,
            text_color: COLOR_BLACK,
            selection_bg: COLOR_CLASSIC_SELECTION_BG,
            selection_text: COLOR_WHITE,
            caret_color: COLOR_BLACK,
            caret_on_selection: COLOR_WHITE,
            font_family: "MS Sans Serif",
            text_style: TextStyle::regular(11.0),
            smoothing: WindowsFontSmoothingMode::Aliased1Bit,
            balloon_bg_top: COLOR_BALLOON_BG,
            balloon_bg_bottom: COLOR_BALLOON_BG,
            balloon_border: COLOR_CLASSIC_BORDER,
            balloon_text: COLOR_BLACK,
            balloon_error_badge: COLOR_CLASSIC_ERROR_BADGE,
            balloon_radius: 0,
            has_box_shadow: false,
        },
        RenameThemeEra::Xp => InlineRenamePalette {
            bg: COLOR_WHITE,
            border: COLOR_XP_BORDER,
            top_border: COLOR_XP_BORDER,
            inner_top_highlight: Some(COLOR_XP_INNER_TOP),
            outer_focus_halo: None,
            bottom_accent: None,
            bottom_accent_height: 0,
            corner_radius: 0,
            pad_x: 3,
            pad_y: 2,
            text_color: COLOR_BLACK,
            selection_bg: COLOR_XP_SELECTION_BG,
            selection_text: COLOR_WHITE,
            caret_color: COLOR_BLACK,
            caret_on_selection: COLOR_WHITE,
            font_family: "Tahoma",
            text_style: TextStyle::regular(11.0),
            smoothing: WindowsFontSmoothingMode::ClearTypeGdiRgb,
            balloon_bg_top: COLOR_BALLOON_BG,
            balloon_bg_bottom: COLOR_BALLOON_BG,
            balloon_border: COLOR_BALLOON_BORDER,
            balloon_text: COLOR_BLACK,
            balloon_error_badge: COLOR_CLASSIC_ERROR_BADGE,
            balloon_radius: 3,
            has_box_shadow: false,
        },
        RenameThemeEra::Vista7 => InlineRenamePalette {
            bg: COLOR_WHITE,
            border: COLOR_VISTA7_BORDER,
            top_border: COLOR_VISTA7_BORDER,
            inner_top_highlight: Some(COLOR_VISTA7_INNER_TOP),
            outer_focus_halo: Some(COLOR_VISTA7_OUTER_HALO),
            bottom_accent: None,
            bottom_accent_height: 0,
            corner_radius: 0,
            pad_x: 4,
            pad_y: 2,
            text_color: COLOR_BLACK,
            selection_bg: COLOR_VISTA7_SELECTION_BG,
            selection_text: COLOR_WHITE,
            caret_color: COLOR_BLACK,
            caret_on_selection: COLOR_WHITE,
            font_family: "Segoe UI",
            text_style: TextStyle::regular(12.0),
            smoothing: WindowsFontSmoothingMode::DirectWriteClearType,
            balloon_bg_top: COLOR_VISTA7_BALLOON_TOP,
            balloon_bg_bottom: COLOR_VISTA7_BALLOON_BOTTOM,
            balloon_border: COLOR_BALLOON_BORDER,
            balloon_text: COLOR_BLACK,
            balloon_error_badge: COLOR_CLASSIC_ERROR_BADGE,
            balloon_radius: 3,
            has_box_shadow: true,
        },
        RenameThemeEra::Win10 => InlineRenamePalette {
            bg: COLOR_WHITE,
            border: COLOR_WIN10_BORDER,
            top_border: COLOR_WIN10_BORDER,
            inner_top_highlight: None,
            outer_focus_halo: None,
            bottom_accent: None,
            bottom_accent_height: 0,
            corner_radius: 0,
            pad_x: 4,
            pad_y: 2,
            text_color: COLOR_BLACK,
            selection_bg: COLOR_SELECTION_BG,
            selection_text: COLOR_WHITE,
            caret_color: COLOR_BLACK,
            caret_on_selection: COLOR_WHITE,
            font_family: "Segoe UI",
            text_style: TextStyle::regular(12.0),
            smoothing: WindowsFontSmoothingMode::DirectWriteClearType,
            balloon_bg_top: COLOR_WIN10_BALLOON_BG,
            balloon_bg_bottom: COLOR_WIN10_BALLOON_BG,
            balloon_border: COLOR_WIN10_BALLOON_BORDER,
            balloon_text: COLOR_BLACK,
            balloon_error_badge: COLOR_WIN10_ERROR_BADGE,
            balloon_radius: 0,
            has_box_shadow: true,
        },
        RenameThemeEra::Win11 => InlineRenamePalette {
            bg: COLOR_WHITE,
            border: COLOR_WIN11_BORDER,
            top_border: COLOR_WIN11_TOP_BORDER,
            inner_top_highlight: None,
            outer_focus_halo: None,
            bottom_accent: Some(COLOR_WIN11_ACCENT),
            bottom_accent_height: 2,
            corner_radius: 4,
            pad_x: 6,
            pad_y: 2,
            text_color: COLOR_WIN11_TEXT,
            selection_bg: COLOR_WIN11_SELECTION_BG,
            selection_text: COLOR_WHITE,
            caret_color: COLOR_WIN11_TEXT,
            caret_on_selection: COLOR_WHITE,
            font_family: "Segoe UI Variable",
            text_style: TextStyle::regular(12.0),
            smoothing: WindowsFontSmoothingMode::DirectWriteClearType,
            balloon_bg_top: COLOR_WIN11_BALLOON_BG,
            balloon_bg_bottom: COLOR_WIN11_BALLOON_BG,
            balloon_border: COLOR_WIN11_BALLOON_BORDER,
            balloon_text: COLOR_WIN11_TEXT,
            balloon_error_badge: COLOR_WIN11_ERROR_BADGE,
            balloon_radius: 6,
            has_box_shadow: true,
        },
    }
}

/// Measured pixel layout for an active [`RenameSession`], computed using
/// [`crate::ported::text_render::measure_text_px`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InlineRenameLayout {
    pub box_rect: RenameRect,
    pub inner_rect: RenameRect,
    pub text_x: i32,
    pub text_y: i32,
    pub scroll_x: i32,
    pub selection_rect: Option<RenameRect>,
    pub caret_x: i32,
    pub caret_y: i32,
    pub caret_height: i32,
    pub balloon_anchor_x: i32,
    pub balloon_anchor_y: i32,
    pub balloon_rect: Option<RenameRect>,
}

fn char_to_byte_idx(s: &str, char_idx: usize) -> usize {
    if char_idx == 0 {
        return 0;
    }
    s.char_indices()
        .nth(char_idx)
        .map(|(idx, _)| idx)
        .unwrap_or(s.len())
}

/// Computes exact measured pixel geometry for `session` in `era`, including
/// horizontal scroll clamping so the caret always remains visible inside the
/// edit box, selection highlight rectangle, and optional balloon tooltip bounds.
pub fn compute_inline_rename_layout(
    session: &RenameSession,
    era: RenameThemeEra,
    viewport_bounds: Option<(i32, i32)>,
) -> InlineRenameLayout {
    let pal = inline_rename_palette(era);
    let rect = session.rect;
    let top_inset = pal.pad_y.max(1);
    let bottom_inset = (pal.pad_y + pal.bottom_accent_height.saturating_sub(1)).max(1);

    let inner_x = rect.x + pal.pad_x;
    let inner_y = rect.y + top_inset;
    let inner_w = (rect.width - pal.pad_x * 2).max(1);
    let inner_h = (rect.height - top_inset - bottom_inset).max(1);
    let inner_rect = RenameRect::new(inner_x, inner_y, inner_w, inner_h);

    let caret_byte = char_to_byte_idx(&session.buffer, session.caret);
    let caret_advance = measure_text_px(&session.buffer[..caret_byte], pal.text_style);
    let scroll_x = if caret_advance > inner_w - 2 {
        caret_advance - (inner_w - 2)
    } else {
        0
    };

    let glyph_h = (pal.text_style.size_px.round() as i32).clamp(7, inner_h.max(7));
    let text_y = inner_y + ((inner_h - glyph_h).max(0)) / 2;
    let text_x = inner_x - scroll_x;

    let (sel_start, sel_end) = session.selection_bounds();
    let selection_rect = if sel_start < sel_end {
        let b_start = char_to_byte_idx(&session.buffer, sel_start);
        let b_end = char_to_byte_idx(&session.buffer, sel_end);
        let raw_x0 = text_x + measure_text_px(&session.buffer[..b_start], pal.text_style);
        let raw_x1 = text_x + measure_text_px(&session.buffer[..b_end], pal.text_style);
        let clipped_x0 = raw_x0.max(inner_x);
        let clipped_x1 = raw_x1.min(inner_rect.right());
        if clipped_x1 > clipped_x0 {
            Some(RenameRect::new(
                clipped_x0,
                inner_y,
                clipped_x1 - clipped_x0,
                inner_h,
            ))
        } else {
            None
        }
    } else {
        None
    };

    let caret_x = (text_x + caret_advance).clamp(inner_x, inner_rect.right().saturating_sub(1));
    let caret_y = inner_y;
    let caret_height = inner_h;

    let balloon_anchor_x = rect.x + (rect.width / 2);
    let balloon_anchor_y = rect.bottom();
    let balloon_rect = session.balloon_tip.as_ref().map(|tip| {
        let mut max_line_w = 0i32;
        let mut line_count = 0i32;
        if !tip.title.is_empty() {
            let title_style = TextStyle::bold(pal.text_style.size_px);
            max_line_w = max_line_w.max(measure_text_px(&tip.title, title_style));
            line_count += 1;
        }
        for line in tip.message.lines() {
            max_line_w = max_line_w.max(measure_text_px(line, pal.text_style));
            line_count += 1;
        }
        let line_h = (pal.text_style.size_px.round() as i32 + 3).max(12);
        let icon_gutter = 26;
        let tip_w = (max_line_w + icon_gutter + 18).clamp(180, 360);
        let tip_h = (line_count.max(1) * line_h + 16).max(38);
        let mut tip_x = (balloon_anchor_x - 24).max(4);
        let mut tip_y = balloon_anchor_y + 7;
        if let Some((vp_w, vp_h)) = viewport_bounds {
            if vp_w > tip_w + 4 {
                tip_x = tip_x.min(vp_w - tip_w - 4).max(4);
            }
            if vp_h > tip_h + 4 && tip_y + tip_h > vp_h - 4 {
                tip_y = (rect.y - tip_h - 7).max(4);
            }
        }
        RenameRect::new(tip_x, tip_y, tip_w, tip_h)
    });

    InlineRenameLayout {
        box_rect: rect,
        inner_rect,
        text_x,
        text_y,
        scroll_x,
        selection_rect,
        caret_x,
        caret_y,
        caret_height,
        balloon_anchor_x,
        balloon_anchor_y,
        balloon_rect,
    }
}

/// Hit-tests a client X coordinate against `session.buffer` using exact
/// [`crate::ported::text_render::measure_text_px`] glyph widths for `era`.
pub fn hit_test_char_index_measured(
    session: &RenameSession,
    px: i32,
    era: RenameThemeEra,
) -> usize {
    let pal = inline_rename_palette(era);
    let layout = compute_inline_rename_layout(session, era, None);
    let rel_x = px - layout.text_x;
    if rel_x <= 0 {
        return 0;
    }

    let mut prev_w = 0i32;
    for (char_idx, (byte_idx, ch)) in session.buffer.char_indices().enumerate() {
        let next_byte = byte_idx + ch.len_utf8();
        let next_w = measure_text_px(&session.buffer[..next_byte], pal.text_style);
        let mid = prev_w + (next_w - prev_w) / 2;
        if rel_x < mid {
            return char_idx;
        }
        prev_w = next_w;
    }
    session.buffer.chars().count()
}

/// Emits upgraded era-authentic draw calls using measured `ported::text_render`
/// geometry and per-era Windows selection, border, caret, and balloon colors.
pub fn emit_era_draw_calls(
    editor: &InlineRenameEditor,
    era: RenameThemeEra,
) -> Vec<RenameDrawCall> {
    let Some(s) = editor.session() else {
        return Vec::new();
    };

    let pal = inline_rename_palette(era);
    let layout = compute_inline_rename_layout(s, era, None);
    let rect = layout.box_rect;
    let mut calls = Vec::new();

    if pal.corner_radius > 0 {
        calls.push(RenameDrawCall::FillRoundedRect {
            rect,
            radius: pal.corner_radius,
            color: pal.bg,
        });
        calls.push(RenameDrawCall::StrokeRoundedRect {
            rect,
            radius: pal.corner_radius,
            color: pal.border,
            thickness: 1,
        });
    } else {
        calls.push(RenameDrawCall::FillRect {
            rect,
            color: pal.bg,
        });
        calls.push(RenameDrawCall::StrokeRect {
            rect,
            color: pal.border,
            thickness: 1,
        });
    }

    if let Some(accent) = pal.bottom_accent {
        let accent_rect = RenameRect::new(
            rect.x + 1,
            (rect.bottom() - pal.bottom_accent_height).max(rect.y),
            (rect.width - 2).max(0),
            pal.bottom_accent_height,
        );
        calls.push(RenameDrawCall::FillRect {
            rect: accent_rect,
            color: accent,
        });
    }

    if let Some(sel_rect) = layout.selection_rect {
        calls.push(RenameDrawCall::FillRect {
            rect: sel_rect,
            color: pal.selection_bg,
        });
    }

    let font_size = pal.text_style.size_px.round() as i32;
    let (sel_start, sel_end) = s.selection_bounds();
    if sel_start < sel_end {
        let b_start = char_to_byte_idx(&s.buffer, sel_start);
        let b_end = char_to_byte_idx(&s.buffer, sel_end);
        let prefix = &s.buffer[..b_start];
        let selected = &s.buffer[b_start..b_end];
        let suffix = &s.buffer[b_end..];

        let sel_x = layout.text_x + measure_text_px(prefix, pal.text_style);
        let suffix_x = layout.text_x + measure_text_px(&s.buffer[..b_end], pal.text_style);

        if !prefix.is_empty() {
            calls.push(RenameDrawCall::DrawText {
                rect: RenameRect::new(
                    layout.text_x,
                    layout.text_y,
                    (sel_x - layout.text_x).max(0),
                    layout.inner_rect.height,
                ),
                text: prefix.to_string(),
                color: pal.text_color,
                font_family: pal.font_family,
                font_size,
            });
        }
        if !selected.is_empty() {
            calls.push(RenameDrawCall::DrawText {
                rect: RenameRect::new(
                    sel_x,
                    layout.text_y,
                    (suffix_x - sel_x).max(0),
                    layout.inner_rect.height,
                ),
                text: selected.to_string(),
                color: pal.selection_text,
                font_family: pal.font_family,
                font_size,
            });
        }
        if !suffix.is_empty() {
            calls.push(RenameDrawCall::DrawText {
                rect: RenameRect::new(
                    suffix_x,
                    layout.text_y,
                    (layout.inner_rect.right() - suffix_x).max(0),
                    layout.inner_rect.height,
                ),
                text: suffix.to_string(),
                color: pal.text_color,
                font_family: pal.font_family,
                font_size,
            });
        }
    } else if !s.buffer.is_empty() {
        calls.push(RenameDrawCall::DrawText {
            rect: RenameRect::new(
                layout.text_x,
                layout.text_y,
                (layout.inner_rect.right() - layout.text_x).max(0),
                layout.inner_rect.height,
            ),
            text: s.buffer.clone(),
            color: pal.text_color,
            font_family: pal.font_family,
            font_size,
        });
    }

    if s.caret_visible {
        let caret_on_sel = sel_start < sel_end && s.caret > sel_start && s.caret < sel_end;
        calls.push(RenameDrawCall::DrawLine {
            x1: layout.caret_x,
            y1: layout.caret_y,
            x2: layout.caret_x,
            y2: layout.caret_y + layout.caret_height,
            color: if caret_on_sel {
                pal.caret_on_selection
            } else {
                pal.caret_color
            },
            thickness: 1,
        });
    }

    if let (Some(tip), Some(tip_rect)) = (s.balloon_tip.as_ref(), layout.balloon_rect) {
        calls.push(RenameDrawCall::BalloonTooltip {
            anchor_x: layout.balloon_anchor_x,
            anchor_y: layout.balloon_anchor_y,
            rect: tip_rect,
            title: tip.title.clone(),
            message: tip.message.clone(),
            bg_color: pal.balloon_bg_top,
            border_color: pal.balloon_border,
            text_color: pal.balloon_text,
        });
    }

    calls
}

#[inline]
fn argb_to_rgba(argb: u32) -> [u8; 4] {
    [
        ((argb >> 16) & 0xFF) as u8,
        ((argb >> 8) & 0xFF) as u8,
        (argb & 0xFF) as u8,
        ((argb >> 24) & 0xFF) as u8,
    ]
}

#[inline]
fn blend_px(buf: &mut [u8], width: usize, height: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if rgba[3] == 0 || x < 0 || y < 0 || x >= width as i32 || y >= height as i32 {
        return;
    }
    let idx = (y as usize * width + x as usize) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    if rgba[3] == 255 {
        buf[idx] = rgba[0];
        buf[idx + 1] = rgba[1];
        buf[idx + 2] = rgba[2];
        buf[idx + 3] = 255;
        return;
    }
    let sa = rgba[3] as u32;
    let inv = 255 - sa;
    buf[idx] = ((rgba[0] as u32 * sa + buf[idx] as u32 * inv + 127) / 255) as u8;
    buf[idx + 1] = ((rgba[1] as u32 * sa + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
    buf[idx + 2] = ((rgba[2] as u32 * sa + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
    buf[idx + 3] = (sa + ((buf[idx + 3] as u32 * inv + 127) / 255)).min(255) as u8;
}

fn fill_rect(buf: &mut [u8], width: usize, height: usize, rect: RenameRect, argb: u32) {
    if rect.width <= 0 || rect.height <= 0 {
        return;
    }
    let rgba = argb_to_rgba(argb);
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = rect.bottom().min(height as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            blend_px(buf, width, height, x, y, rgba);
        }
    }
}

fn stroke_rect_1px(buf: &mut [u8], width: usize, height: usize, rect: RenameRect, argb: u32) {
    if rect.width <= 0 || rect.height <= 0 {
        return;
    }
    let rgba = argb_to_rgba(argb);
    let x0 = rect.x;
    let y0 = rect.y;
    let x1 = rect.right() - 1;
    let y1 = rect.bottom() - 1;

    for x in x0..=x1 {
        blend_px(buf, width, height, x, y0, rgba);
        if y1 > y0 {
            blend_px(buf, width, height, x, y1, rgba);
        }
    }
    for y in (y0 + 1)..y1 {
        blend_px(buf, width, height, x0, y, rgba);
        if x1 > x0 {
            blend_px(buf, width, height, x1, y, rgba);
        }
    }
}

fn lerp_channel(a: u8, b: u8, t_num: i32, t_den: i32) -> u8 {
    if t_den <= 0 {
        return a;
    }
    let a = a as i32;
    let b = b as i32;
    (a + ((b - a) * t_num + t_den / 2) / t_den).clamp(0, 255) as u8
}

/// Evaluates the signed distance from pixel center `(px, py)` to a rounded rect.
/// Negative values are inside, `0.0` is on the boundary, positive is outside.
fn rounded_rect_sdf(px: f32, py: f32, rect: RenameRect, radius: f32) -> f32 {
    let half_w = rect.width as f32 * 0.5;
    let half_h = rect.height as f32 * 0.5;
    let cx = rect.x as f32 + half_w;
    let cy = rect.y as f32 + half_h;
    let r = radius.min(half_w).min(half_h).max(0.0);

    let dx = (px - cx).abs() - (half_w - r);
    let dy = (py - cy).abs() - (half_h - r);
    let outside = (dx.max(0.0).powi(2) + dy.max(0.0).powi(2)).sqrt();
    let inside = dx.max(dy).min(0.0);
    outside + inside - r
}

#[allow(clippy::too_many_arguments)]
fn draw_rounded_box(
    buf: &mut [u8],
    width: usize,
    height: usize,
    rect: RenameRect,
    radius: i32,
    fill_top_argb: u32,
    fill_bottom_argb: u32,
    border_argb: u32,
    top_border_argb: u32,
    bottom_accent: Option<(u32, i32)>,
) {
    if rect.width <= 0 || rect.height <= 0 {
        return;
    }
    let r = radius.max(0) as f32;
    let fill_top = argb_to_rgba(fill_top_argb);
    let fill_bot = argb_to_rgba(fill_bottom_argb);
    let border = argb_to_rgba(border_argb);
    let top_border = argb_to_rgba(top_border_argb);

    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = rect.bottom().min(height as i32);
    let span_y = (rect.height - 1).max(1);

    for y in y0..y1 {
        let ty = y - rect.y;
        let row_fill = if fill_top_argb == fill_bottom_argb {
            fill_top
        } else {
            [
                lerp_channel(fill_top[0], fill_bot[0], ty, span_y),
                lerp_channel(fill_top[1], fill_bot[1], ty, span_y),
                lerp_channel(fill_top[2], fill_bot[2], ty, span_y),
                lerp_channel(fill_top[3], fill_bot[3], ty, span_y),
            ]
        };

        for x in x0..x1 {
            let d = rounded_rect_sdf(x as f32 + 0.5, y as f32 + 0.5, rect, r);
            if d >= 0.5 {
                continue;
            }
            let outer_cov = (0.5 - d).clamp(0.0, 1.0);
            let is_bottom_accent = bottom_accent.is_some_and(|(_, ah)| y >= rect.bottom() - ah);

            if is_bottom_accent {
                if let Some((accent_argb, _)) = bottom_accent {
                    let mut ac = argb_to_rgba(accent_argb);
                    ac[3] = ((ac[3] as f32) * outer_cov).round().clamp(0.0, 255.0) as u8;
                    blend_px(buf, width, height, x, y, ac);
                }
            } else if d > -1.0 {
                let border_rgba = if y < rect.bottom() - 2 {
                    top_border
                } else {
                    border
                };
                let inner_cov = (-0.5 - d).clamp(0.0, 1.0);
                let border_cov = (outer_cov - inner_cov).clamp(0.0, 1.0);
                if inner_cov > 0.0 {
                    let mut fc = row_fill;
                    fc[3] = ((fc[3] as f32) * inner_cov).round().clamp(0.0, 255.0) as u8;
                    blend_px(buf, width, height, x, y, fc);
                }
                if border_cov > 0.0 {
                    let mut bc = border_rgba;
                    bc[3] = ((bc[3] as f32) * border_cov).round().clamp(0.0, 255.0) as u8;
                    blend_px(buf, width, height, x, y, bc);
                }
            } else {
                blend_px(buf, width, height, x, y, row_fill);
            }
        }
    }
}

/// Draws a text slice with left-edge clipping at `clip_left` and right-edge
/// clipping at `clip_right`, advancing past characters scrolled off the left.
#[allow(clippy::too_many_arguments)]
fn draw_clipped_text_run(
    buf: &mut [u8],
    stride_px: usize,
    origin_x: i32,
    y: i32,
    text: &str,
    rgba: [u8; 4],
    style: TextStyle,
    clip_left: i32,
    clip_right: i32,
) {
    if text.is_empty() || clip_right <= clip_left {
        return;
    }
    if origin_x >= clip_left {
        if origin_x < clip_right {
            draw_text_rgba32(buf, stride_px, origin_x, y, text, rgba, style, clip_right);
        }
        return;
    }

    // Advance character-by-character until the visible portion starts at or after clip_left.
    for (byte_idx, _) in text.char_indices() {
        let prefix_w = measure_text_px(&text[..byte_idx], style);
        let draw_x = origin_x + prefix_w;
        if draw_x >= clip_left {
            if draw_x < clip_right {
                draw_text_rgba32(
                    buf,
                    stride_px,
                    draw_x,
                    y,
                    &text[byte_idx..],
                    rgba,
                    style,
                    clip_right,
                );
            }
            return;
        }
    }
}

/// Draws a crisp 14x14 Windows circular red error icon with a white X.
fn draw_error_badge(
    buf: &mut [u8],
    width: usize,
    height: usize,
    cx: i32,
    cy: i32,
    badge_argb: u32,
) {
    let badge = argb_to_rgba(badge_argb);
    let white = [255u8, 255, 255, 255];
    let radius = 6.5f32;
    for dy in -7..=7 {
        for dx in -7..=7 {
            let dist = ((dx as f32).powi(2) + (dy as f32).powi(2)).sqrt();
            let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                let mut c = badge;
                c[3] = ((c[3] as f32) * cov).round().clamp(0.0, 255.0) as u8;
                blend_px(buf, width, height, cx + dx, cy + dy, c);
            }
        }
    }
    // White 2px-thick X inside the circle.
    for d in -3..=3 {
        blend_px(buf, width, height, cx + d, cy + d, white);
        blend_px(buf, width, height, cx + d, cy + d + 1, white);
        blend_px(buf, width, height, cx + d, cy - d, white);
        blend_px(buf, width, height, cx + d, cy - d - 1, white);
    }
}

/// Draws the validation balloon tooltip (`EM_SHOWBALLOONTIP`) with drop shadow,
/// pointer beak, error icon, and per-era `ported::text_render` typography.
#[allow(clippy::too_many_arguments)]
fn render_balloon_tooltip_rgba32(
    buf: &mut [u8],
    width: usize,
    height: usize,
    tip: &BalloonTip,
    tip_rect: RenameRect,
    anchor_x: i32,
    anchor_y: i32,
    pal: &InlineRenamePalette,
) {
    // 1. Soft drop shadow behind the balloon.
    let shadow_rect = RenameRect::new(tip_rect.x + 2, tip_rect.y + 2, tip_rect.width, tip_rect.height);
    if pal.balloon_radius > 0 {
        draw_rounded_box(
            buf,
            width,
            height,
            shadow_rect,
            pal.balloon_radius,
            COLOR_SOFT_SHADOW,
            COLOR_SOFT_SHADOW,
            COLOR_SOFT_SHADOW,
            COLOR_SOFT_SHADOW,
            None,
        );
    } else {
        fill_rect(buf, width, height, shadow_rect, COLOR_SOFT_SHADOW);
    }

    // 2. Balloon body and 1px border.
    if pal.balloon_radius > 0 {
        draw_rounded_box(
            buf,
            width,
            height,
            tip_rect,
            pal.balloon_radius,
            pal.balloon_bg_top,
            pal.balloon_bg_bottom,
            pal.balloon_border,
            pal.balloon_border,
            None,
        );
    } else {
        fill_rect(buf, width, height, tip_rect, pal.balloon_bg_top);
        stroke_rect_1px(buf, width, height, tip_rect, pal.balloon_border);
    }

    // 3. Pointer beak connecting the balloon to the edit box.
    let beak_h = 6;
    let beak_x = anchor_x.clamp(tip_rect.x + 12, (tip_rect.right() - 12).max(tip_rect.x + 12));
    let bg_rgba = argb_to_rgba(pal.balloon_bg_top);
    let border_rgba = argb_to_rgba(pal.balloon_border);
    if tip_rect.y >= anchor_y {
        // Balloon is below the edit box: draw upward-pointing beak on top edge.
        for row in 0..=beak_h {
            let py = tip_rect.y - beak_h + row;
            let half = row;
            for dx in -half..=half {
                let px = beak_x + dx;
                if dx == -half || dx == half {
                    blend_px(buf, width, height, px, py, border_rgba);
                } else {
                    blend_px(buf, width, height, px, py, bg_rgba);
                }
            }
        }
        // Erase overlapped top border inside the beak base.
        for dx in -(beak_h - 1)..=(beak_h - 1) {
            blend_px(buf, width, height, beak_x + dx, tip_rect.y, bg_rgba);
        }
    } else {
        // Balloon is flipped above the edit box: draw downward-pointing beak on bottom edge.
        let bot_bg_rgba = argb_to_rgba(pal.balloon_bg_bottom);
        let base_y = tip_rect.bottom() - 1;
        for row in 0..=beak_h {
            let py = base_y + row;
            let half = beak_h - row;
            for dx in -half..=half {
                let px = beak_x + dx;
                if dx == -half || dx == half {
                    blend_px(buf, width, height, px, py, border_rgba);
                } else {
                    blend_px(buf, width, height, px, py, bot_bg_rgba);
                }
            }
        }
        for dx in -(beak_h - 1)..=(beak_h - 1) {
            blend_px(buf, width, height, beak_x + dx, base_y, bot_bg_rgba);
        }
    }

    // 4. Error icon and multi-line text.
    let icon_cx = tip_rect.x + 15;
    let icon_cy = tip_rect.y + 15;
    draw_error_badge(buf, width, height, icon_cx, icon_cy, pal.balloon_error_badge);

    let text_x = tip_rect.x + 28;
    let max_x = (tip_rect.right() - 8).max(text_x);
    let text_rgba = argb_to_rgba(pal.balloon_text);
    let line_h = (pal.text_style.size_px.round() as i32 + 3).max(12);
    let mut cur_y = tip_rect.y + 8;

    if !tip.title.is_empty() {
        let title_style = TextStyle::bold(pal.text_style.size_px);
        draw_text_rgba32(
            buf,
            width,
            text_x,
            cur_y,
            &tip.title,
            text_rgba,
            title_style,
            max_x,
        );
        cur_y += line_h;
    }

    for line in tip.message.lines() {
        if cur_y + 7 > tip_rect.bottom() - 4 {
            break;
        }
        draw_text_rgba32(
            buf,
            width,
            text_x,
            cur_y,
            line,
            text_rgba,
            pal.text_style,
            max_x,
        );
        cur_y += line_h;
    }
}

/// Renders an active [`InlineRenameEditor`] directly into an RGBA32 framebuffer
/// (`buf.len() >= width * height * 4`) using authentic per-era Windows chrome,
/// 1px crisp borders, `ported::text_render` typography, selection highlight,
/// crisp blinking caret, and optional validation balloon tooltip.
///
/// Returns `true` if an active rename session was drawn, or `false` if the
/// editor is idle or the framebuffer dimensions are invalid.
pub fn render_inline_rename_rgba32(
    buf: &mut [u8],
    width: usize,
    height: usize,
    editor: &InlineRenameEditor,
    era: RenameThemeEra,
) -> bool {
    let Some(s) = editor.session() else {
        return false;
    };
    if width == 0 || height == 0 || buf.len() < width.saturating_mul(height).saturating_mul(4) {
        return false;
    }

    let pal = inline_rename_palette(era);
    let _smoothing_guard = install_font_smoothing_mode(pal.smoothing);
    let layout = compute_inline_rename_layout(s, era, Some((width as i32, height as i32)));
    let rect = layout.box_rect;

    // 1. Optional subtle drop shadow or Aero outer focus halo.
    if pal.has_box_shadow {
        let shadow_rect = RenameRect::new(rect.x + 1, rect.y + 2, rect.width, rect.height);
        if pal.corner_radius > 0 {
            draw_rounded_box(
                buf,
                width,
                height,
                shadow_rect,
                pal.corner_radius,
                COLOR_SOFT_SHADOW,
                COLOR_SOFT_SHADOW,
                COLOR_SOFT_SHADOW,
                COLOR_SOFT_SHADOW,
                None,
            );
        } else {
            fill_rect(buf, width, height, shadow_rect, COLOR_SOFT_SHADOW);
        }
    }

    if let Some(halo) = pal.outer_focus_halo {
        let halo_rect = RenameRect::new(rect.x - 1, rect.y - 1, rect.width + 2, rect.height + 2);
        stroke_rect_1px(buf, width, height, halo_rect, halo);
    }

    // 2. Edit box background, 1px crisp border, and Win 11 2px bottom accent bar.
    if pal.corner_radius > 0 {
        draw_rounded_box(
            buf,
            width,
            height,
            rect,
            pal.corner_radius,
            pal.bg,
            pal.bg,
            pal.border,
            pal.top_border,
            pal.bottom_accent.map(|c| (c, pal.bottom_accent_height)),
        );
    } else {
        fill_rect(buf, width, height, rect, pal.bg);
        stroke_rect_1px(buf, width, height, rect, pal.border);
        if let Some(inner_top) = pal.inner_top_highlight {
            if rect.width > 2 && rect.height > 2 {
                fill_rect(
                    buf,
                    width,
                    height,
                    RenameRect::new(rect.x + 1, rect.y + 1, rect.width - 2, 1),
                    inner_top,
                );
            }
        }
    }

    // 3. Selection highlight rectangle.
    if let Some(sel_rect) = layout.selection_rect {
        fill_rect(buf, width, height, sel_rect, pal.selection_bg);
    }

    // 4. Era-matched typography via `ported::text_render`.
    let clip_left = layout.inner_rect.x;
    let clip_right = layout.inner_rect.right();
    let normal_rgba = argb_to_rgba(pal.text_color);
    let sel_rgba = argb_to_rgba(pal.selection_text);
    let (sel_start, sel_end) = s.selection_bounds();

    if sel_start < sel_end {
        let b_start = char_to_byte_idx(&s.buffer, sel_start);
        let b_end = char_to_byte_idx(&s.buffer, sel_end);
        let prefix = &s.buffer[..b_start];
        let selected = &s.buffer[b_start..b_end];
        let suffix = &s.buffer[b_end..];

        let sel_x = layout.text_x + measure_text_px(prefix, pal.text_style);
        let suffix_x = layout.text_x + measure_text_px(&s.buffer[..b_end], pal.text_style);

        draw_clipped_text_run(
            buf,
            width,
            layout.text_x,
            layout.text_y,
            prefix,
            normal_rgba,
            pal.text_style,
            clip_left,
            clip_right,
        );
        draw_clipped_text_run(
            buf,
            width,
            sel_x,
            layout.text_y,
            selected,
            sel_rgba,
            pal.text_style,
            clip_left,
            clip_right,
        );
        draw_clipped_text_run(
            buf,
            width,
            suffix_x,
            layout.text_y,
            suffix,
            normal_rgba,
            pal.text_style,
            clip_left,
            clip_right,
        );
    } else if !s.buffer.is_empty() {
        draw_clipped_text_run(
            buf,
            width,
            layout.text_x,
            layout.text_y,
            &s.buffer,
            normal_rgba,
            pal.text_style,
            clip_left,
            clip_right,
        );
    }

    // 5. Crisp 1px blinking caret.
    if s.caret_visible {
        let caret_inside_sel = sel_start < sel_end && s.caret > sel_start && s.caret < sel_end;
        let caret_argb = if caret_inside_sel {
            pal.caret_on_selection
        } else {
            pal.caret_color
        };
        let caret_rect = RenameRect::new(layout.caret_x, layout.caret_y, 1, layout.caret_height);
        fill_rect(buf, width, height, caret_rect, caret_argb);
    }

    // 6. Optional validation balloon tooltip (EM_SHOWBALLOONTIP).
    if let (Some(tip), Some(tip_rect)) = (s.balloon_tip.as_ref(), layout.balloon_rect) {
        render_balloon_tooltip_rgba32(
            buf,
            width,
            height,
            tip,
            tip_rect,
            layout.balloon_anchor_x,
            layout.balloon_anchor_y,
            &pal,
        );
    }

    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOX_RECT: RenameRect = RenameRect::new(32, 48, 160, 22);

    fn read_px(buf: &[u8], width: usize, x: i32, y: i32) -> [u8; 4] {
        let idx = (y as usize * width + x as usize) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn renders_crisp_1px_borders_and_selection_for_all_windows_eras() {
        let eras = [
            (
                RenameThemeEra::Classic,
                COLOR_CLASSIC_BORDER,
                COLOR_CLASSIC_SELECTION_BG,
                WindowsFontSmoothingMode::Aliased1Bit,
            ),
            (
                RenameThemeEra::Xp,
                COLOR_XP_BORDER,
                COLOR_XP_SELECTION_BG,
                WindowsFontSmoothingMode::ClearTypeGdiRgb,
            ),
            (
                RenameThemeEra::Vista7,
                COLOR_VISTA7_BORDER,
                COLOR_VISTA7_SELECTION_BG,
                WindowsFontSmoothingMode::DirectWriteClearType,
            ),
            (
                RenameThemeEra::Win10,
                COLOR_WIN10_BORDER,
                COLOR_SELECTION_BG,
                WindowsFontSmoothingMode::DirectWriteClearType,
            ),
            (
                RenameThemeEra::Win11,
                COLOR_WIN11_TOP_BORDER,
                COLOR_WIN11_SELECTION_BG,
                WindowsFontSmoothingMode::DirectWriteClearType,
            ),
        ];

        for (era, expected_top_border, expected_sel, expected_smoothing) in eras {
            let pal = inline_rename_palette(era);
            assert_eq!(pal.smoothing, expected_smoothing);
            assert_eq!(pal.selection_bg, expected_sel);

            let mut editor = InlineRenameEditor::new();
            editor.begin_rename(1, "Shortcut.lnk", true, BOX_RECT);

            let (w, h) = (320usize, 180usize);
            let mut fb = vec![0x30u8; w * h * 4];
            assert!(render_inline_rename_rgba32(&mut fb, w, h, &editor, era));

            // Top border midpoint is crisp 1px in the era's authentic border color.
            let mid_x = BOX_RECT.x + BOX_RECT.width / 2;
            assert_eq!(
                read_px(&fb, w, mid_x, BOX_RECT.y),
                argb_to_rgba(expected_top_border),
                "top border mismatch for {era:?}"
            );

            // Win11 draws a 2px #0067C0 bottom accent bar.
            if era == RenameThemeEra::Win11 {
                assert_eq!(
                    read_px(&fb, w, mid_x, BOX_RECT.bottom() - 1),
                    argb_to_rgba(COLOR_WIN11_ACCENT)
                );
                assert_eq!(
                    read_px(&fb, w, mid_x, BOX_RECT.bottom() - 2),
                    argb_to_rgba(COLOR_WIN11_ACCENT)
                );
            }

            // Selection highlight pixels exist in the era's authentic highlight color.
            let layout = compute_inline_rename_layout(editor.session().unwrap(), era, None);
            let sel = layout.selection_rect.expect("stem should be selected");
            let sel_rgba = argb_to_rgba(expected_sel);
            let mut found_sel = false;
            for py in sel.y..sel.bottom() {
                for px in sel.x..sel.right() {
                    if read_px(&fb, w, px, py) == sel_rgba {
                        found_sel = true;
                        break;
                    }
                }
            }
            assert!(found_sel, "selection highlight missing for {era:?}");
        }
    }

    #[test]
    fn blinking_caret_toggles_pixels_at_530ms_interval() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(10, "readme.txt", true, BOX_RECT);
        // Collapse selection so caret sits over white background.
        editor.on_key_down(VK_RIGHT, KeyModifiers::default());

        let layout =
            compute_inline_rename_layout(editor.session().unwrap(), RenameThemeEra::Win10, None);
        let (w, h) = (320usize, 180usize);

        let mut fb_on = vec![0u8; w * h * 4];
        assert!(render_inline_rename_rgba32(
            &mut fb_on,
            w,
            h,
            &editor,
            RenameThemeEra::Win10
        ));
        assert_eq!(
            read_px(&fb_on, w, layout.caret_x, layout.caret_y + 1),
            argb_to_rgba(COLOR_BLACK),
            "caret should be visible before 530ms"
        );

        editor.tick(CARET_BLINK_MS);
        let mut fb_off = vec![0u8; w * h * 4];
        assert!(render_inline_rename_rgba32(
            &mut fb_off,
            w,
            h,
            &editor,
            RenameThemeEra::Win10
        ));
        assert_eq!(
            read_px(&fb_off, w, layout.caret_x, layout.caret_y + 1),
            argb_to_rgba(COLOR_WHITE),
            "caret should disappear after 530ms"
        );
    }

    #[test]
    fn enter_commits_escape_cancels_and_idle_draws_nothing() {
        let mut editor = InlineRenameEditor::new();
        let (w, h) = (320usize, 180usize);
        let mut fb = vec![0x11u8; w * h * 4];
        assert!(!render_inline_rename_rgba32(
            &mut fb,
            w,
            h,
            &editor,
            RenameThemeEra::Win11
        ));

        // F2 rename -> type new stem -> Enter commits.
        editor.begin_rename(77, "OldLink.lnk", true, BOX_RECT);
        for ch in "NewLink".chars() {
            assert_eq!(editor.on_char(ch), RenameOutcome::Active);
        }
        assert_eq!(
            editor.on_key_down(VK_RETURN, KeyModifiers::default()),
            RenameOutcome::Committed {
                target_id: 77,
                new_name: "NewLink.lnk".to_string(),
            }
        );
        assert!(!editor.is_active());

        // Start another rename -> edit -> Escape cancels and leaves editor idle.
        editor.begin_rename(77, "NewLink.lnk", true, BOX_RECT);
        editor.on_char('X');
        assert_eq!(
            editor.on_key_down(VK_ESCAPE, KeyModifiers::default()),
            RenameOutcome::Cancelled
        );
        assert!(!editor.is_active());
        assert!(!render_inline_rename_rgba32(
            &mut fb,
            w,
            h,
            &editor,
            RenameThemeEra::Win11
        ));
    }

    #[test]
    fn validation_error_renders_balloon_tooltip_with_error_badge() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(9, "report.txt", true, BOX_RECT);
        editor.on_char('?');
        let outcome = editor.on_key_down(VK_RETURN, KeyModifiers::default());
        assert_eq!(
            outcome,
            RenameOutcome::InvalidName {
                kind: RenameErrorKind::IllegalCharacters,
                message: ILLEGAL_CHARS_TOOLTIP,
            }
        );
        assert!(editor.is_active());

        let (w, h) = (440usize, 220usize);
        let mut fb = vec![0x20u8; w * h * 4];
        assert!(render_inline_rename_rgba32(
            &mut fb,
            w,
            h,
            &editor,
            RenameThemeEra::Win10
        ));

        let layout = compute_inline_rename_layout(
            editor.session().unwrap(),
            RenameThemeEra::Win10,
            Some((w as i32, h as i32)),
        );
        let tip_rect = layout.balloon_rect.expect("balloon rect should be computed");
        let badge_rgba = argb_to_rgba(COLOR_WIN10_ERROR_BADGE);
        let mut found_badge = false;
        for py in tip_rect.y..tip_rect.bottom() {
            for px in tip_rect.x..tip_rect.right() {
                if read_px(&fb, w, px, py) == badge_rgba {
                    found_badge = true;
                    break;
                }
            }
        }
        assert!(found_badge, "balloon error badge pixels should be rendered");

        // Reserved DOS device name also rejected.
        editor.begin_rename(10, "doc.txt", true, BOX_RECT);
        for ch in "CON".chars() {
            editor.on_char(ch);
        }
        assert_eq!(
            editor.commit(),
            RenameOutcome::InvalidName {
                kind: RenameErrorKind::ReservedDeviceName,
                message: RESERVED_DEVICE_NAME_TOOLTIP,
            }
        );
    }

    #[test]
    fn long_filename_scrolls_horizontally_and_measured_hit_test_tracks_chars() {
        let mut editor = InlineRenameEditor::new();
        let narrow = RenameRect::new(20, 20, 64, 22);
        editor.begin_rename(
            5,
            "very_long_desktop_shortcut_filename_example.lnk",
            true,
            narrow,
        );
        editor.on_key_down(VK_END, KeyModifiers::default());

        let s = editor.session().unwrap();
        let layout = compute_inline_rename_layout(s, RenameThemeEra::Win11, Some((200, 120)));
        assert!(layout.scroll_x > 0, "long name must scroll horizontally");
        assert!(
            layout.caret_x >= layout.inner_rect.x && layout.caret_x < layout.inner_rect.right(),
            "caret must remain inside inner rect"
        );

        let end_idx = hit_test_char_index_measured(s, layout.caret_x, RenameThemeEra::Win11);
        assert_eq!(end_idx, s.buffer.chars().count());

        let (w, h) = (200usize, 120usize);
        let mut fb = vec![0u8; w * h * 4];
        assert!(render_inline_rename_rgba32(
            &mut fb,
            w,
            h,
            &editor,
            RenameThemeEra::Win11
        ));
    }

    #[test]
    fn emit_era_draw_calls_uses_per_era_selection_colors() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(3, "notes.txt", true, BOX_RECT);

        let xp_calls = emit_era_draw_calls(&editor, RenameThemeEra::Xp);
        assert!(xp_calls.iter().any(|c| matches!(
            c,
            RenameDrawCall::FillRect {
                color: COLOR_XP_SELECTION_BG,
                ..
            }
        )));

        let win11_calls = emit_era_draw_calls(&editor, RenameThemeEra::Win11);
        assert!(win11_calls.iter().any(|c| matches!(
            c,
            RenameDrawCall::FillRect {
                color: COLOR_WIN11_SELECTION_BG,
                ..
            }
        )));
    }
}
