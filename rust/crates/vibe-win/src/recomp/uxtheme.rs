//! Per-edition `uxtheme.dll` 9-slice bitmap scaler and Win32 control skinning engine.
//!
//! Renders authentic Windows control chrome across all 7 visual eras (Windows 3.1,
//! Classic 9x/2000, Windows XP Luna, Windows 7 Aero, Windows 8.1 Metro, Windows 10
//! Fluent, and Windows 11 WinUI 3) into straight-alpha RGBA32 software framebuffers,
//! using [`crate::ported::text_render`] for anti-aliased TrueType labels.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

/// Windows visual style era modeled by the `uxtheme.dll` skinning engine.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ThemeEra {
    /// Windows 3.1 / 3.11 flat gray controls with crisp black borders.
    Win31,
    /// Windows 95 / 98 / ME / 2000 classic 2px 3D chisel bevel controls.
    Classic9x2k,
    /// Windows XP Luna Blue (`luna.msstyles`) rounded controls with orange/blue glows.
    WinXpLuna,
    /// Windows 7 Aero (`aero.msstyles`) split-glass gradients and icy cyan hover glow.
    Win7Aero,
    /// Windows 8.1 Modern / Metro flat sharp-corner controls.
    Win81Metro,
    /// Windows 10 Fluent Design controls with accent borders and filled checkmarks.
    Win10Fluent,
    /// Windows 11 WinUI 3 / Mica rounded controls with subtle elevation strokes.
    Win11WinUi3,
}

impl ThemeEra {
    /// All 7 supported Windows theme eras in chronological order.
    pub const ALL: [ThemeEra; 7] = [
        Self::Win31,
        Self::Classic9x2k,
        Self::WinXpLuna,
        Self::Win7Aero,
        Self::Win81Metro,
        Self::Win10Fluent,
        Self::Win11WinUi3,
    ];

    /// Human-readable display name for this theme era.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Classic9x2k => "Windows Classic (9x/2000)",
            Self::WinXpLuna => "Windows XP Luna",
            Self::Win7Aero => "Windows 7 Aero",
            Self::Win81Metro => "Windows 8.1 Metro",
            Self::Win10Fluent => "Windows 10 Fluent",
            Self::Win11WinUi3 => "Windows 11 WinUI 3",
        }
    }

    /// Default UI text style matching each era's system dialog font metrics.
    pub const fn default_text_style(self) -> TextStyle {
        match self {
            Self::Win31 => TextStyle::regular(11.0),
            Self::Classic9x2k => TextStyle::regular(11.0),
            Self::WinXpLuna => TextStyle::regular(11.0),
            Self::Win7Aero => TextStyle::regular(12.0),
            Self::Win81Metro => TextStyle::regular(12.0),
            Self::Win10Fluent => TextStyle::regular(12.0),
            Self::Win11WinUi3 => TextStyle::regular(12.0),
        }
    }

    /// Core color palette for this theme era.
    pub const fn palette(self) -> ThemePalette {
        match self {
            Self::Win31 => ThemePalette {
                window_bg: [0xC0, 0xC0, 0xC0, 0xFF],
                control_face: [0xC0, 0xC0, 0xC0, 0xFF],
                control_text: [0x00, 0x00, 0x00, 0xFF],
                disabled_text: [0x80, 0x80, 0x80, 0xFF],
                accent: [0x00, 0x00, 0x80, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
                border: [0x00, 0x00, 0x00, 0xFF],
                edit_bg: [0xFF, 0xFF, 0xFF, 0xFF],
            },
            Self::Classic9x2k => ThemePalette {
                window_bg: [0xD4, 0xD0, 0xC8, 0xFF],
                control_face: [0xD4, 0xD0, 0xC8, 0xFF],
                control_text: [0x00, 0x00, 0x00, 0xFF],
                disabled_text: [0x80, 0x80, 0x80, 0xFF],
                accent: [0x0A, 0x24, 0x6A, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
                border: [0x80, 0x80, 0x80, 0xFF],
                edit_bg: [0xFF, 0xFF, 0xFF, 0xFF],
            },
            Self::WinXpLuna => ThemePalette {
                window_bg: [0xEC, 0xE9, 0xD8, 0xFF],
                control_face: [0xF3, 0xF2, 0xEB, 0xFF],
                control_text: [0x00, 0x00, 0x00, 0xFF],
                disabled_text: [0xA1, 0xA1, 0x92, 0xFF],
                accent: [0x31, 0x6A, 0xC5, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
                border: [0x00, 0x3C, 0x74, 0xFF],
                edit_bg: [0xFF, 0xFF, 0xFF, 0xFF],
            },
            Self::Win7Aero => ThemePalette {
                window_bg: [0xF0, 0xF0, 0xF0, 0xFF],
                control_face: [0xEB, 0xEB, 0xEB, 0xFF],
                control_text: [0x00, 0x00, 0x00, 0xFF],
                disabled_text: [0x83, 0x83, 0x83, 0xFF],
                accent: [0x33, 0x99, 0xFF, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
                border: [0x70, 0x70, 0x70, 0xFF],
                edit_bg: [0xFF, 0xFF, 0xFF, 0xFF],
            },
            Self::Win81Metro => ThemePalette {
                window_bg: [0xF0, 0xF0, 0xF0, 0xFF],
                control_face: [0xE1, 0xE1, 0xE1, 0xFF],
                control_text: [0x00, 0x00, 0x00, 0xFF],
                disabled_text: [0x83, 0x83, 0x83, 0xFF],
                accent: [0x00, 0x78, 0xD7, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
                border: [0xAD, 0xAD, 0xAD, 0xFF],
                edit_bg: [0xFF, 0xFF, 0xFF, 0xFF],
            },
            Self::Win10Fluent => ThemePalette {
                window_bg: [0xF3, 0xF3, 0xF3, 0xFF],
                control_face: [0xE1, 0xE1, 0xE1, 0xFF],
                control_text: [0x1A, 0x1A, 0x1A, 0xFF],
                disabled_text: [0x8A, 0x88, 0x86, 0xFF],
                accent: [0x00, 0x78, 0xD7, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
                border: [0x8A, 0x88, 0x86, 0xFF],
                edit_bg: [0xFF, 0xFF, 0xFF, 0xFF],
            },
            Self::Win11WinUi3 => ThemePalette {
                window_bg: [0xF3, 0xF3, 0xF3, 0xFF],
                control_face: [0xFB, 0xFB, 0xFB, 0xFF],
                control_text: [0x1B, 0x1B, 0x1B, 0xFF],
                disabled_text: [0x9D, 0x9D, 0x9D, 0xFF],
                accent: [0x00, 0x67, 0xC0, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
                border: [0xE5, 0xE5, 0xE5, 0xFF],
                edit_bg: [0xFF, 0xFF, 0xFF, 0xFF],
            },
        }
    }
}

/// Core RGBA32 color palette for a [`ThemeEra`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ThemePalette {
    pub window_bg: [u8; 4],
    pub control_face: [u8; 4],
    pub control_text: [u8; 4],
    pub disabled_text: [u8; 4],
    pub accent: [u8; 4],
    pub accent_text: [u8; 4],
    pub border: [u8; 4],
    pub edit_bg: [u8; 4],
}

/// Interactive visual state of a Win32 control (maps to `PBS_*`, `CBS_*`, `ETS_*`, etc.).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ControlState {
    Normal,
    Hot,
    Pressed,
    Disabled,
    Defaulted,
    Checked,
}

impl ControlState {
    /// All 6 supported control states.
    pub const ALL: [ControlState; 6] = [
        Self::Normal,
        Self::Hot,
        Self::Pressed,
        Self::Disabled,
        Self::Defaulted,
        Self::Checked,
    ];
}

/// Standard Win32 common control part rendered by [`draw_theme_background_rgba32`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ThemePart {
    Button,
    Edit,
    ComboBox,
    TabItem,
    ListViewHeader,
    ListViewItem,
    CheckBox,
    RadioButton,
    GroupBox,
    ProgressBar,
    ScrollBar,
}

impl ThemePart {
    /// All 11 supported Win32 control parts.
    pub const ALL: [ThemePart; 11] = [
        Self::Button,
        Self::Edit,
        Self::ComboBox,
        Self::TabItem,
        Self::ListViewHeader,
        Self::ListViewItem,
        Self::CheckBox,
        Self::RadioButton,
        Self::GroupBox,
        Self::ProgressBar,
        Self::ScrollBar,
    ];
}

/// Integer pixel rectangle in destination framebuffer coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ThemeRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl ThemeRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn inset(self, dx: i32, dy: i32) -> Self {
        Self {
            x: self.x + dx,
            y: self.y + dy,
            w: self.w - dx * 2,
            h: self.h - dy * 2,
        }
    }
}

/// Win32 `MARGINS` / `TMT_SIZINGMARGINS` defining the 4 non-stretched corner/border widths.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SizingMargins {
    pub cx_left: u32,
    pub cx_right: u32,
    pub cy_top: u32,
    pub cy_bottom: u32,
}

impl SizingMargins {
    pub const fn new(cx_left: u32, cx_right: u32, cy_top: u32, cy_bottom: u32) -> Self {
        Self {
            cx_left,
            cx_right,
            cy_top,
            cy_bottom,
        }
    }

    pub const fn uniform(margin: u32) -> Self {
        Self {
            cx_left: margin,
            cx_right: margin,
            cy_top: margin,
            cy_bottom: margin,
        }
    }
}

/// Borrowed RGBA32 bitmap with `uxtheme.dll` `SIZINGMARGINS` for distortion-free 9-slice scaling.
#[derive(Clone, Copy, Debug)]
pub struct NineSliceBitmap<'a> {
    pub width: u32,
    pub height: u32,
    pub rgba: &'a [u8],
    pub margins: SizingMargins,
}

impl<'a> NineSliceBitmap<'a> {
    /// Validates dimensions, buffer length, and margin bounds before constructing a 9-slice bitmap.
    pub fn new(width: u32, height: u32, rgba: &'a [u8], margins: SizingMargins) -> Option<Self> {
        let needed = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
        if rgba.len() < needed {
            return None;
        }
        if margins.cx_left.saturating_add(margins.cx_right) > width
            || margins.cy_top.saturating_add(margins.cy_bottom) > height
        {
            return None;
        }
        Some(Self {
            width,
            height,
            rgba,
            margins,
        })
    }
}

/// Draws a [`NineSliceBitmap`] into a straight-alpha RGBA32 buffer using authentic
/// `uxtheme.dll` `SIZINGMARGINS` 9-slice scaling.
///
/// The 4 corner slices are copied 1:1 with zero distortion whenever the destination
/// rectangle is at least as wide as `cx_left + cx_right` and as tall as `cy_top + cy_bottom`.
/// When the destination is smaller than the combined margins, margins shrink proportionally
/// just like Windows `DrawThemeBackground`.
pub fn draw_9slice_rgba32(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    rect: ThemeRect,
    src: &NineSliceBitmap<'_>,
) {
    if rect.is_empty() || src.width == 0 || src.height == 0 || dst_w == 0 || dst_h == 0 {
        return;
    }
    let needed_src = (src.width as usize)
        .saturating_mul(src.height as usize)
        .saturating_mul(4);
    let needed_dst = dst_w.saturating_mul(dst_h).saturating_mul(4);
    if src.rgba.len() < needed_src || dst.len() < needed_dst {
        return;
    }

    let dw = rect.w as u32;
    let dh = rect.h as u32;

    let sl = src.margins.cx_left.min(src.width);
    let sr = src.margins.cx_right.min(src.width - sl);
    let st = src.margins.cy_top.min(src.height);
    let sb = src.margins.cy_bottom.min(src.height - st);
    let scw = src.width - sl - sr;
    let sch = src.height - st - sb;

    let (dl, dr, dcw) = if dw >= sl + sr {
        (sl, sr, dw - sl - sr)
    } else if sl + sr > 0 {
        let l = (dw * sl) / (sl + sr);
        (l, dw - l, 0)
    } else {
        (0, 0, dw)
    };

    let (dt, db, dch) = if dh >= st + sb {
        (st, sb, dh - st - sb)
    } else if st + sb > 0 {
        let t = (dh * st) / (st + sb);
        (t, dh - t, 0)
    } else {
        (0, 0, dh)
    };

    let sx_cols = [(0, sl), (sl, scw), (sl + scw, sr)];
    let sy_rows = [(0, st), (st, sch), (st + sch, sb)];
    let dx_cols = [
        (rect.x, dl),
        (rect.x + dl as i32, dcw),
        (rect.x + (dl + dcw) as i32, dr),
    ];
    let dy_rows = [
        (rect.y, dt),
        (rect.y + dt as i32, dch),
        (rect.y + (dt + dch) as i32, db),
    ];

    for row in 0..3 {
        let (sy, sh) = sy_rows[row];
        let (dy, rdh) = dy_rows[row];
        if sh == 0 || rdh == 0 {
            continue;
        }
        for col in 0..3 {
            let (sx, sw) = sx_cols[col];
            let (dx, rdw) = dx_cols[col];
            if sw == 0 || rdw == 0 {
                continue;
            }
            blit_scaled_region(
                dst, dst_w, dst_h, src, sx, sy, sw, sh, dx, dy, rdw, rdh,
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn blit_scaled_region(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    src: &NineSliceBitmap<'_>,
    sx: u32,
    sy: u32,
    sw: u32,
    sh: u32,
    dx: i32,
    dy: i32,
    dw: u32,
    dh: u32,
) {
    let x_start = dx.max(0);
    let y_start = dy.max(0);
    let x_end = (dx + dw as i32).min(dst_w as i32);
    let y_end = (dy + dh as i32).min(dst_h as i32);
    if x_start >= x_end || y_start >= y_end {
        return;
    }

    let src_stride = src.width as usize;
    let exact = sw == dw && sh == dh;

    for py in y_start..y_end {
        let local_y = (py - dy) as u64;
        let src_y = if exact {
            sy + local_y as u32
        } else {
            sy + ((local_y * sh as u64) / dh as u64).min(sh as u64 - 1) as u32
        };
        let src_row = src_y as usize * src_stride;
        let dst_row = py as usize * dst_w;

        for px in x_start..x_end {
            let local_x = (px - dx) as u64;
            let src_x = if exact {
                sx + local_x as u32
            } else {
                sx + ((local_x * sw as u64) / dw as u64).min(sw as u64 - 1) as u32
            };
            let sidx = (src_row + src_x as usize) * 4;
            let rgba = [
                src.rgba[sidx],
                src.rgba[sidx + 1],
                src.rgba[sidx + 2],
                src.rgba[sidx + 3],
            ];
            if rgba[3] == 0 {
                continue;
            }
            blend_pixel(dst, dst_row + px as usize, rgba);
        }
    }
}

/// Draws a themed Win32 control background, border, glyph, and optional AA TrueType label
/// into an RGBA32 framebuffer for any of the 7 [`ThemeEra`]s.
///
/// - `label`: optional control caption (e.g. button text, tab title, checkbox label, edit value).
/// - `value_pct`: 0..=100 fill percentage for [`ThemePart::ProgressBar`] or thumb position for
///   [`ThemePart::ScrollBar`].
#[allow(clippy::too_many_arguments)]
pub fn draw_theme_background_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    era: ThemeEra,
    part: ThemePart,
    state: ControlState,
    rect: ThemeRect,
    label: Option<&str>,
    value_pct: u8,
) {
    if rect.is_empty() || stride_px == 0 || height_px == 0 {
        return;
    }
    if buf.len() < stride_px.saturating_mul(height_px).saturating_mul(4) {
        return;
    }

    match part {
        ThemePart::Button => draw_button(buf, stride_px, height_px, era, state, rect, label),
        ThemePart::Edit => draw_edit(buf, stride_px, height_px, era, state, rect, label),
        ThemePart::ComboBox => draw_combobox(buf, stride_px, height_px, era, state, rect, label),
        ThemePart::TabItem => draw_tab_item(buf, stride_px, height_px, era, state, rect, label),
        ThemePart::ListViewHeader => {
            draw_listview_header(buf, stride_px, height_px, era, state, rect, label);
        }
        ThemePart::ListViewItem => {
            draw_listview_item(buf, stride_px, height_px, era, state, rect, label);
        }
        ThemePart::CheckBox => draw_checkbox(buf, stride_px, height_px, era, state, rect, label),
        ThemePart::RadioButton => {
            draw_radiobutton(buf, stride_px, height_px, era, state, rect, label);
        }
        ThemePart::GroupBox => draw_groupbox(buf, stride_px, height_px, era, state, rect, label),
        ThemePart::ProgressBar => {
            draw_progressbar(buf, stride_px, height_px, era, state, rect, label, value_pct);
        }
        ThemePart::ScrollBar => {
            draw_scrollbar(buf, stride_px, height_px, era, state, rect, value_pct);
        }
    }
}

/// Draws themed UI text using [`crate::ported::text_render::draw_text_rgba32`], applying
/// classic etched-white disabled shadows on Windows 3.1 and Windows 9x/2000.
#[allow(clippy::too_many_arguments)]
pub fn draw_theme_text_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    era: ThemeEra,
    state: ControlState,
    x: i32,
    y: i32,
    text: &str,
    color_override: Option<[u8; 4]>,
    max_x: i32,
) {
    if text.is_empty() || stride_px == 0 {
        return;
    }
    let clean = strip_mnemonic(text);
    let pal = era.palette();
    let style = era.default_text_style();
    if state == ControlState::Disabled {
        if matches!(era, ThemeEra::Win31 | ThemeEra::Classic9x2k) {
            draw_text_rgba32(
                buf,
                stride_px,
                x + 1,
                y + 1,
                &clean,
                [0xFF, 0xFF, 0xFF, 0xFF],
                style,
                max_x,
            );
        }
        draw_text_rgba32(buf, stride_px, x, y, &clean, pal.disabled_text, style, max_x);
    } else {
        let fg = color_override.unwrap_or(pal.control_text);
        draw_text_rgba32(buf, stride_px, x, y, &clean, fg, style, max_x);
    }
}

fn strip_mnemonic(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if chars.peek() == Some(&'&') {
                out.push('&');
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

fn draw_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    let pressed = matches!(state, ControlState::Pressed | ControlState::Checked);
    let mut text_color: Option<[u8; 4]> = None;

    match era {
        ThemeEra::Win31 => {
            fill_rect(buf, w, h, r, [0xC0, 0xC0, 0xC0, 0xFF]);
            draw_rect_outline(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
            let inner = r.inset(1, 1);
            if state == ControlState::Defaulted {
                draw_rect_outline(buf, w, h, inner, [0x00, 0x00, 0x00, 0xFF]);
                draw_bevel_1px(buf, w, h, r.inset(2, 2), [0xFF, 0xFF, 0xFF, 0xFF], [0x80, 0x80, 0x80, 0xFF]);
            } else if pressed {
                draw_bevel_1px(buf, w, h, inner, [0x80, 0x80, 0x80, 0xFF], [0xC0, 0xC0, 0xC0, 0xFF]);
            } else {
                draw_bevel_1px(buf, w, h, inner, [0xFF, 0xFF, 0xFF, 0xFF], [0x80, 0x80, 0x80, 0xFF]);
                draw_bevel_1px(buf, w, h, r.inset(2, 2), [0xFF, 0xFF, 0xFF, 0xFF], [0x80, 0x80, 0x80, 0xFF]);
            }
        }
        ThemeEra::Classic9x2k => {
            fill_rect(buf, w, h, r, [0xD4, 0xD0, 0xC8, 0xFF]);
            let work = if state == ControlState::Defaulted {
                draw_rect_outline(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
                r.inset(1, 1)
            } else {
                r
            };
            if pressed {
                draw_rect_outline(buf, w, h, work, [0x80, 0x80, 0x80, 0xFF]);
            } else {
                draw_classic_3d_bevel(buf, w, h, work, true);
            }
            if state == ControlState::Checked {
                draw_checker_overlay(buf, w, h, work.inset(2, 2), [0xFF, 0xFF, 0xFF, 0x60]);
            }
        }
        ThemeEra::WinXpLuna => {
            let (border, glow, top_col, bot_col) = match state {
                ControlState::Normal => (
                    [0x00, 0x3C, 0x74, 0xFF],
                    Some([0xFF, 0xFF, 0xFF, 0xCC]),
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0xD6, 0xD0, 0xC5, 0xFF],
                ),
                ControlState::Hot => (
                    [0x00, 0x3C, 0x74, 0xFF],
                    Some([0xF8, 0xB3, 0x30, 0xFF]),
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0xE5, 0xE2, 0xD6, 0xFF],
                ),
                ControlState::Defaulted => (
                    [0x00, 0x3C, 0x74, 0xFF],
                    Some([0x69, 0x82, 0xEE, 0xFF]),
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0xDD, 0xD9, 0xCE, 0xFF],
                ),
                ControlState::Pressed | ControlState::Checked => (
                    [0x00, 0x3C, 0x74, 0xFF],
                    Some([0xB4, 0xB2, 0xA4, 0xFF]),
                    [0xD6, 0xD3, 0xC7, 0xFF],
                    [0xEE, 0xEC, 0xE2, 0xFF],
                ),
                ControlState::Disabled => (
                    [0xC9, 0xC7, 0xBA, 0xFF],
                    None,
                    [0xF5, 0xF4, 0xEA, 0xFF],
                    [0xF5, 0xF4, 0xEA, 0xFF],
                ),
            };
            let tpl = build_rounded_9slice_rgba32(
                16, 16, 3, border, glow, top_col, bot_col, None,
            );
            let ns = NineSliceBitmap {
                width: 16,
                height: 16,
                rgba: &tpl,
                margins: SizingMargins::uniform(4),
            };
            draw_9slice_rgba32(buf, w, h, r, &ns);
        }
        ThemeEra::Win7Aero => {
            let (border, glow, top_a, top_b, bot_a, bot_b) = match state {
                ControlState::Normal => (
                    [0x70, 0x70, 0x70, 0xFF],
                    Some([0xFF, 0xFF, 0xFF, 0xA0]),
                    [0xF2, 0xF2, 0xF2, 0xFF],
                    [0xEB, 0xEB, 0xEB, 0xFF],
                    [0xDD, 0xDD, 0xDD, 0xFF],
                    [0xCF, 0xCF, 0xCF, 0xFF],
                ),
                ControlState::Hot => (
                    [0x3C, 0x7F, 0xB1, 0xFF],
                    Some([0xFA, 0xFD, 0xFF, 0xCC]),
                    [0xEA, 0xF6, 0xFD, 0xFF],
                    [0xD9, 0xF0, 0xFC, 0xFF],
                    [0xBE, 0xE6, 0xFD, 0xFF],
                    [0xA7, 0xD9, 0xF5, 0xFF],
                ),
                ControlState::Defaulted => (
                    [0x3C, 0x7F, 0xB1, 0xFF],
                    Some([0x8C, 0xE0, 0xFF, 0xFF]),
                    [0xF2, 0xF2, 0xF2, 0xFF],
                    [0xEA, 0xF5, 0xFC, 0xFF],
                    [0xD5, 0xEC, 0xFA, 0xFF],
                    [0xC3, 0xE3, 0xF7, 0xFF],
                ),
                ControlState::Pressed | ControlState::Checked => (
                    [0x2C, 0x62, 0x8B, 0xFF],
                    Some([0x9E, 0xB0, 0xBA, 0xB0]),
                    [0xE5, 0xF4, 0xFC, 0xFF],
                    [0xC4, 0xE5, 0xF6, 0xFF],
                    [0x98, 0xD1, 0xEF, 0xFF],
                    [0x68, 0xB3, 0xDB, 0xFF],
                ),
                ControlState::Disabled => (
                    [0xAD, 0xB2, 0xB5, 0xFF],
                    None,
                    [0xF4, 0xF4, 0xF4, 0xFF],
                    [0xF4, 0xF4, 0xF4, 0xFF],
                    [0xF4, 0xF4, 0xF4, 0xFF],
                    [0xF4, 0xF4, 0xF4, 0xFF],
                ),
            };
            let tpl = build_rounded_9slice_rgba32(
                16,
                20,
                3,
                border,
                glow,
                top_a,
                top_b,
                Some((bot_a, bot_b)),
            );
            let ns = NineSliceBitmap {
                width: 16,
                height: 20,
                rgba: &tpl,
                margins: SizingMargins::uniform(4),
            };
            draw_9slice_rgba32(buf, w, h, r, &ns);
        }
        ThemeEra::Win81Metro => {
            let (fill, border, thick) = match state {
                ControlState::Normal => ([0xE1, 0xE1, 0xE1, 0xFF], [0xAD, 0xAD, 0xAD, 0xFF], false),
                ControlState::Hot => ([0xE5, 0xF1, 0xFB, 0xFF], [0x00, 0x78, 0xD7, 0xFF], false),
                ControlState::Pressed | ControlState::Checked => {
                    ([0xCC, 0xE4, 0xF7, 0xFF], [0x00, 0x54, 0x99, 0xFF], false)
                }
                ControlState::Defaulted => {
                    ([0xE1, 0xE1, 0xE1, 0xFF], [0x00, 0x78, 0xD7, 0xFF], true)
                }
                ControlState::Disabled => {
                    ([0xCC, 0xCC, 0xCC, 0xFF], [0xBF, 0xBF, 0xBF, 0xFF], false)
                }
            };
            fill_rect(buf, w, h, r, fill);
            draw_rect_outline(buf, w, h, r, border);
            if thick {
                draw_rect_outline(buf, w, h, r.inset(1, 1), border);
            }
        }
        ThemeEra::Win10Fluent => {
            let (fill, border, thick) = match state {
                ControlState::Normal => ([0xE1, 0xE1, 0xE1, 0xFF], [0xAD, 0xAD, 0xAD, 0xFF], false),
                ControlState::Hot => ([0xE5, 0xF1, 0xFB, 0xFF], [0x00, 0x78, 0xD7, 0xFF], false),
                ControlState::Pressed => ([0xCC, 0xE4, 0xF7, 0xFF], [0x00, 0x5A, 0x9E, 0xFF], false),
                ControlState::Checked => ([0x00, 0x78, 0xD7, 0xFF], [0x00, 0x5A, 0x9E, 0xFF], false),
                ControlState::Defaulted => {
                    ([0x00, 0x78, 0xD7, 0xFF], [0x00, 0x5A, 0x9E, 0xFF], true)
                }
                ControlState::Disabled => {
                    ([0xCC, 0xCC, 0xCC, 0xFF], [0xBF, 0xBF, 0xBF, 0xFF], false)
                }
            };
            if matches!(state, ControlState::Defaulted | ControlState::Checked) {
                text_color = Some([0xFF, 0xFF, 0xFF, 0xFF]);
            }
            fill_rect(buf, w, h, r, fill);
            draw_rect_outline(buf, w, h, r, border);
            if thick {
                draw_rect_outline(buf, w, h, r.inset(1, 1), [0xFF, 0xFF, 0xFF, 0x80]);
            }
        }
        ThemeEra::Win11WinUi3 => {
            let (fill, border, bottom_stroke) = match state {
                ControlState::Normal => (
                    [0xFB, 0xFB, 0xFB, 0xFF],
                    [0xE5, 0xE5, 0xE5, 0xFF],
                    [0xCC, 0xCC, 0xCC, 0xFF],
                ),
                ControlState::Hot => (
                    [0xF6, 0xF6, 0xF6, 0xFF],
                    [0xE5, 0xE5, 0xE5, 0xFF],
                    [0xCC, 0xCC, 0xCC, 0xFF],
                ),
                ControlState::Pressed => (
                    [0xF2, 0xF2, 0xF2, 0xFF],
                    [0xE5, 0xE5, 0xE5, 0xFF],
                    [0xE5, 0xE5, 0xE5, 0xFF],
                ),
                ControlState::Defaulted | ControlState::Checked => {
                    text_color = Some([0xFF, 0xFF, 0xFF, 0xFF]);
                    (
                        [0x00, 0x67, 0xC0, 0xFF],
                        [0x00, 0x67, 0xC0, 0xFF],
                        [0x00, 0x3E, 0x73, 0xFF],
                    )
                }
                ControlState::Disabled => (
                    [0xF5, 0xF5, 0xF5, 0xFF],
                    [0xE5, 0xE5, 0xE5, 0xFF],
                    [0xE5, 0xE5, 0xE5, 0xFF],
                ),
            };
            let tpl = build_rounded_9slice_rgba32(
                18, 18, 4, border, None, fill, fill, None,
            );
            let ns = NineSliceBitmap {
                width: 18,
                height: 18,
                rgba: &tpl,
                margins: SizingMargins::uniform(5),
            };
            draw_9slice_rgba32(buf, w, h, r, &ns);
            // WinUI 3 bottom elevation hairline
            if r.w > 8 && r.h > 2 {
                fill_rect(
                    buf,
                    w,
                    h,
                    ThemeRect::new(r.x + 4, r.bottom() - 1, r.w - 8, 1),
                    bottom_stroke,
                );
            }
        }
    }

    if let Some(text) = label {
        let clean = strip_mnemonic(text);
        let style = era.default_text_style();
        let tw = measure_text_px(&clean, style);
        let th = (style.size_px.round() as i32).max(7);
        let shift = if pressed && matches!(era, ThemeEra::Win31 | ThemeEra::Classic9x2k) {
            1
        } else {
            0
        };
        let tx = r.x + ((r.w - tw) / 2).max(3) + shift;
        let ty = r.y + ((r.h - th) / 2).max(1) + shift;
        draw_theme_text_rgba32(buf, w, era, state, tx, ty, text, text_color, r.right() - 3);
    }
}

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

fn draw_edit(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    let disabled = state == ControlState::Disabled;
    let focused = matches!(state, ControlState::Defaulted | ControlState::Checked);
    let hot = state == ControlState::Hot;

    match era {
        ThemeEra::Win31 => {
            let bg = if disabled { [0xC0, 0xC0, 0xC0, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
            fill_rect(buf, w, h, r, bg);
            draw_rect_outline(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
        }
        ThemeEra::Classic9x2k => {
            let bg = if disabled { [0xD4, 0xD0, 0xC8, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
            fill_rect(buf, w, h, r, bg);
            draw_classic_3d_bevel(buf, w, h, r, false);
        }
        ThemeEra::WinXpLuna => {
            let bg = if disabled { [0xEB, 0xEB, 0xE4, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
            let border = if disabled {
                [0xCA, 0xC8, 0xBB, 0xFF]
            } else {
                [0x7F, 0x9D, 0xB9, 0xFF]
            };
            fill_rect(buf, w, h, r, bg);
            draw_rect_outline(buf, w, h, r, border);
        }
        ThemeEra::Win7Aero => {
            let bg = if disabled { [0xF0, 0xF0, 0xF0, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
            fill_rect(buf, w, h, r, bg);
            if focused || hot {
                draw_rect_outline(buf, w, h, r, [0x57, 0x94, 0xBF, 0xFF]);
                draw_bevel_1px(buf, w, h, r.inset(1, 1), [0xC5, 0xDA, 0xED, 0xFF], [0xE3, 0xED, 0xF7, 0xFF]);
            } else {
                draw_bevel_1px(buf, w, h, r, [0xAB, 0xAD, 0xB3, 0xFF], [0xE3, 0xE9, 0xEF, 0xFF]);
            }
        }
        ThemeEra::Win81Metro => {
            let bg = if disabled { [0xF0, 0xF0, 0xF0, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
            let border = if focused || hot {
                [0x00, 0x78, 0xD7, 0xFF]
            } else {
                [0x7A, 0x7A, 0x7A, 0xFF]
            };
            fill_rect(buf, w, h, r, bg);
            draw_rect_outline(buf, w, h, r, border);
        }
        ThemeEra::Win10Fluent => {
            let bg = if disabled { [0xF3, 0xF3, 0xF3, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
            let border = if focused {
                [0x00, 0x78, 0xD7, 0xFF]
            } else if hot {
                [0x32, 0x31, 0x30, 0xFF]
            } else {
                [0x8A, 0x88, 0x86, 0xFF]
            };
            fill_rect(buf, w, h, r, bg);
            draw_rect_outline(buf, w, h, r, border);
            if focused && r.h >= 3 {
                fill_rect(buf, w, h, ThemeRect::new(r.x, r.bottom() - 2, r.w, 2), [0x00, 0x78, 0xD7, 0xFF]);
            }
        }
        ThemeEra::Win11WinUi3 => {
            let bg = if disabled { [0xF5, 0xF5, 0xF5, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
            let tpl = build_rounded_9slice_rgba32(
                18, 18, 4, [0xE5, 0xE5, 0xE5, 0xFF], None, bg, bg, None,
            );
            let ns = NineSliceBitmap {
                width: 18,
                height: 18,
                rgba: &tpl,
                margins: SizingMargins::uniform(5),
            };
            draw_9slice_rgba32(buf, w, h, r, &ns);
            if r.w > 8 && r.h >= 3 {
                let (bar_col, bar_h) = if focused {
                    ([0x00, 0x67, 0xC0, 0xFF], 2)
                } else if hot {
                    ([0x66, 0x66, 0x66, 0xFF], 1)
                } else {
                    ([0x86, 0x86, 0x86, 0xFF], 1)
                };
                fill_rect(
                    buf,
                    w,
                    h,
                    ThemeRect::new(r.x + 4, r.bottom() - bar_h, r.w - 8, bar_h),
                    bar_col,
                );
            }
        }
    }

    if let Some(text) = label {
        let style = era.default_text_style();
        let th = (style.size_px.round() as i32).max(7);
        let ty = r.y + ((r.h - th) / 2).max(2);
        draw_theme_text_rgba32(buf, w, era, state, r.x + 5, ty, text, None, r.right() - 4);
    }
}

// ---------------------------------------------------------------------------
// ComboBox
// ---------------------------------------------------------------------------

fn draw_combobox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    let drop_w = (r.h - 2).clamp(14, 20).min(r.w / 2);
    let edit_r = ThemeRect::new(r.x, r.y, r.w, r.h);
    draw_edit(buf, w, h, era, state, edit_r, None);

    let btn_r = ThemeRect::new(r.right() - drop_w - 1, r.y + 1, drop_w, (r.h - 2).max(1));
    match era {
        ThemeEra::Win31 => {
            fill_rect(buf, w, h, btn_r, [0xC0, 0xC0, 0xC0, 0xFF]);
            draw_rect_outline(buf, w, h, btn_r, [0x00, 0x00, 0x00, 0xFF]);
            draw_bevel_1px(buf, w, h, btn_r.inset(1, 1), [0xFF, 0xFF, 0xFF, 0xFF], [0x80, 0x80, 0x80, 0xFF]);
        }
        ThemeEra::Classic9x2k => {
            fill_rect(buf, w, h, btn_r, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_classic_3d_bevel(buf, w, h, btn_r, state != ControlState::Pressed);
        }
        ThemeEra::WinXpLuna => {
            let (top, bot, border) = match state {
                ControlState::Hot => ([0xEA, 0xF3, 0xFF, 0xFF], [0xB9, 0xD7, 0xFC, 0xFF], [0x7F, 0x9D, 0xB9, 0xFF]),
                ControlState::Pressed => ([0xA6, 0xC0, 0xEB, 0xFF], [0xD6, 0xE3, 0xFA, 0xFF], [0x7F, 0x9D, 0xB9, 0xFF]),
                _ => ([0xDF, 0xE9, 0xF9, 0xFF], [0xB4, 0xCE, 0xF2, 0xFF], [0x99, 0xB4, 0xD1, 0xFF]),
            };
            fill_vgradient(buf, w, h, btn_r, top, bot);
            draw_rect_outline(buf, w, h, btn_r, border);
        }
        ThemeEra::Win7Aero => {
            let (top, bot) = match state {
                ControlState::Hot => ([0xE8, 0xF6, 0xFD, 0xFF], [0xA9, 0xDB, 0xF6, 0xFF]),
                ControlState::Pressed => ([0xC2, 0xE4, 0xF6, 0xFF], [0x6E, 0xB6, 0xDD, 0xFF]),
                _ => ([0xF3, 0xF3, 0xF3, 0xFF], [0xDA, 0xDA, 0xDA, 0xFF]),
            };
            fill_vgradient(buf, w, h, btn_r, top, bot);
            fill_rect(buf, w, h, ThemeRect::new(btn_r.x, btn_r.y, 1, btn_r.h), [0xB5, 0xB5, 0xB5, 0xFF]);
        }
        ThemeEra::Win81Metro | ThemeEra::Win10Fluent => {
            let bg = match state {
                ControlState::Hot => [0xE5, 0xF1, 0xFB, 0xFF],
                ControlState::Pressed => [0xCC, 0xE4, 0xF7, 0xFF],
                _ => [0xF5, 0xF5, 0xF5, 0xFF],
            };
            fill_rect(buf, w, h, btn_r, bg);
        }
        ThemeEra::Win11WinUi3 => {
            let bg = match state {
                ControlState::Hot => [0xF3, 0xF3, 0xF3, 0xFF],
                ControlState::Pressed => [0xEA, 0xEA, 0xEA, 0xFF],
                _ => [0xFF, 0xFF, 0xFF, 0x00],
            };
            if bg[3] > 0 {
                fill_rect(buf, w, h, btn_r.inset(1, 1), bg);
            }
        }
    }

    let arrow_col = if state == ControlState::Disabled {
        era.palette().disabled_text
    } else if era == ThemeEra::WinXpLuna {
        [0x4D, 0x61, 0x85, 0xFF]
    } else {
        [0x20, 0x20, 0x20, 0xFF]
    };
    draw_chevron_down(
        buf,
        w,
        h,
        btn_r.x + btn_r.w / 2,
        btn_r.y + btn_r.h / 2,
        arrow_col,
    );

    if let Some(text) = label {
        let style = era.default_text_style();
        let th = (style.size_px.round() as i32).max(7);
        let ty = r.y + ((r.h - th) / 2).max(2);
        draw_theme_text_rgba32(buf, w, era, state, r.x + 5, ty, text, None, btn_r.x - 2);
    }
}

// ---------------------------------------------------------------------------
// TabItem
// ---------------------------------------------------------------------------

fn draw_tab_item(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    let selected = matches!(state, ControlState::Checked | ControlState::Defaulted);

    match era {
        ThemeEra::Win31 => {
            let bg = if selected { [0xE0, 0xE0, 0xE0, 0xFF] } else { [0xC0, 0xC0, 0xC0, 0xFF] };
            fill_rect(buf, w, h, r, bg);
            draw_tab_outline_top(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF], !selected);
        }
        ThemeEra::Classic9x2k => {
            fill_rect(buf, w, h, r, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_bevel_1px(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF], [0x40, 0x40, 0x40, 0xFF]);
            if selected {
                fill_rect(buf, w, h, ThemeRect::new(r.x + 1, r.bottom() - 1, r.w - 2, 1), [0xD4, 0xD0, 0xC8, 0xFF]);
            }
        }
        ThemeEra::WinXpLuna => {
            let (top, bot) = if selected {
                ([0xFF, 0xFF, 0xFF, 0xFF], [0xFC, 0xFC, 0xFE, 0xFF])
            } else if state == ControlState::Hot {
                ([0xFF, 0xFA, 0xEB, 0xFF], [0xF2, 0xEE, 0xE2, 0xFF])
            } else {
                ([0xFF, 0xFF, 0xFF, 0xFF], [0xEA, 0xE7, 0xDC, 0xFF])
            };
            fill_vgradient(buf, w, h, r, top, bot);
            draw_tab_outline_top(buf, w, h, r, [0x91, 0x9B, 0x9C, 0xFF], !selected);
            // Signature XP Luna orange top accent on selected or hovered tab
            if selected || state == ControlState::Hot {
                let bar_h = if selected { 3 } else { 2 };
                fill_rect(
                    buf,
                    w,
                    h,
                    ThemeRect::new(r.x + 1, r.y + 1, (r.w - 2).max(0), bar_h),
                    [0xE6, 0x8B, 0x2C, 0xFF],
                );
            }
        }
        ThemeEra::Win7Aero => {
            let (top, bot, border) = if selected {
                ([0xFF, 0xFF, 0xFF, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF], [0x8C, 0x8E, 0x94, 0xFF])
            } else if state == ControlState::Hot {
                ([0xEA, 0xF6, 0xFD, 0xFF], [0xC6, 0xE6, 0xFA, 0xFF], [0x3C, 0x7F, 0xB1, 0xFF])
            } else {
                ([0xF2, 0xF2, 0xF2, 0xFF], [0xDD, 0xDD, 0xDD, 0xFF], [0x8C, 0x8E, 0x94, 0xFF])
            };
            fill_vgradient(buf, w, h, r, top, bot);
            draw_tab_outline_top(buf, w, h, r, border, !selected);
        }
        ThemeEra::Win81Metro => {
            let bg = if selected {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else if state == ControlState::Hot {
                [0xD8, 0xEA, 0xF9, 0xFF]
            } else {
                [0xF0, 0xF0, 0xF0, 0xFF]
            };
            fill_rect(buf, w, h, r, bg);
            draw_tab_outline_top(buf, w, h, r, [0xD9, 0xD9, 0xD9, 0xFF], !selected);
        }
        ThemeEra::Win10Fluent => {
            let bg = if selected {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else if state == ControlState::Hot {
                [0xE8, 0xE8, 0xE8, 0xFF]
            } else {
                [0xF3, 0xF3, 0xF3, 0xFF]
            };
            fill_rect(buf, w, h, r, bg);
            if selected {
                fill_rect(
                    buf,
                    w,
                    h,
                    ThemeRect::new(r.x + 2, r.bottom() - 2, (r.w - 4).max(0), 2),
                    [0x00, 0x78, 0xD7, 0xFF],
                );
            }
        }
        ThemeEra::Win11WinUi3 => {
            let bg = if selected {
                [0xF9, 0xF9, 0xF9, 0xFF]
            } else if state == ControlState::Hot {
                [0xED, 0xED, 0xED, 0xFF]
            } else {
                [0xF3, 0xF3, 0xF3, 0xFF]
            };
            let tpl = build_rounded_9slice_rgba32(
                16, 16, 4, [0xE5, 0xE5, 0xE5, 0xFF], None, bg, bg, None,
            );
            let ns = NineSliceBitmap {
                width: 16,
                height: 16,
                rgba: &tpl,
                margins: SizingMargins::uniform(4),
            };
            draw_9slice_rgba32(buf, w, h, r, &ns);
            if selected && r.w > 10 {
                fill_rect(
                    buf,
                    w,
                    h,
                    ThemeRect::new(r.x + 6, r.bottom() - 3, r.w - 12, 3),
                    [0x00, 0x67, 0xC0, 0xFF],
                );
            }
        }
    }

    if let Some(text) = label {
        let clean = strip_mnemonic(text);
        let style = era.default_text_style();
        let tw = measure_text_px(&clean, style);
        let th = (style.size_px.round() as i32).max(7);
        let tx = r.x + ((r.w - tw) / 2).max(3);
        let ty = r.y + ((r.h - th) / 2).max(2);
        draw_theme_text_rgba32(buf, w, era, state, tx, ty, text, None, r.right() - 3);
    }
}

// ---------------------------------------------------------------------------
// ListViewHeader
// ---------------------------------------------------------------------------

fn draw_listview_header(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    match era {
        ThemeEra::Win31 => {
            fill_rect(buf, w, h, r, [0xC0, 0xC0, 0xC0, 0xFF]);
            draw_rect_outline(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
        }
        ThemeEra::Classic9x2k => {
            fill_rect(buf, w, h, r, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_classic_3d_bevel(buf, w, h, r, state != ControlState::Pressed);
        }
        ThemeEra::WinXpLuna => {
            let (top, bot) = match state {
                ControlState::Hot => ([0xFA, 0xF9, 0xF4, 0xFF], [0xF4, 0xF3, 0xEC, 0xFF]),
                ControlState::Pressed => ([0xDF, 0xDC, 0xCE, 0xFF], [0xEB, 0xE8, 0xDC, 0xFF]),
                _ => ([0xF2, 0xF0, 0xE6, 0xFF], [0xE2, 0xDE, 0xCD, 0xFF]),
            };
            fill_vgradient(buf, w, h, r, top, bot);
            fill_rect(buf, w, h, ThemeRect::new(r.x, r.bottom() - 2, r.w, 2), [0xD6, 0xD2, 0xC2, 0xFF]);
            if state == ControlState::Hot {
                fill_rect(buf, w, h, ThemeRect::new(r.x, r.bottom() - 2, r.w, 2), [0xF8, 0xB3, 0x30, 0xFF]);
            }
            fill_rect(buf, w, h, ThemeRect::new(r.right() - 1, r.y + 2, 1, (r.h - 5).max(0)), [0xC5, 0xC2, 0xB2, 0xFF]);
        }
        ThemeEra::Win7Aero => {
            let (top, bot) = match state {
                ControlState::Hot => ([0xF0, 0xFA, 0xFF, 0xFF], [0xD3, 0xEE, 0xFC, 0xFF]),
                ControlState::Pressed => ([0xC9, 0xE7, 0xF8, 0xFF], [0xA9, 0xD8, 0xF3, 0xFF]),
                _ => ([0xFF, 0xFF, 0xFF, 0xFF], [0xEC, 0xEE, 0xF2, 0xFF]),
            };
            fill_vgradient(buf, w, h, r, top, bot);
            fill_rect(buf, w, h, ThemeRect::new(r.x, r.bottom() - 1, r.w, 1), [0xD5, 0xD5, 0xD5, 0xFF]);
            fill_rect(buf, w, h, ThemeRect::new(r.right() - 1, r.y, 1, r.h), [0xD5, 0xD5, 0xD5, 0xFF]);
        }
        ThemeEra::Win81Metro | ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => {
            let bg = match (era, state) {
                (ThemeEra::Win11WinUi3, ControlState::Hot) => [0xF0, 0xF0, 0xF0, 0xFF],
                (ThemeEra::Win11WinUi3, _) => [0xF9, 0xF9, 0xF9, 0xFF],
                (_, ControlState::Hot) => [0xD9, 0xEB, 0xF9, 0xFF],
                (_, ControlState::Pressed) => [0xBC, 0xDC, 0xF4, 0xFF],
                _ => [0xFF, 0xFF, 0xFF, 0xFF],
            };
            fill_rect(buf, w, h, r, bg);
            fill_rect(buf, w, h, ThemeRect::new(r.x, r.bottom() - 1, r.w, 1), [0xE5, 0xE5, 0xE5, 0xFF]);
            fill_rect(buf, w, h, ThemeRect::new(r.right() - 1, r.y + 3, 1, (r.h - 6).max(0)), [0xE5, 0xE5, 0xE5, 0xFF]);
        }
    }

    if let Some(text) = label {
        let style = era.default_text_style();
        let th = (style.size_px.round() as i32).max(7);
        let ty = r.y + ((r.h - th) / 2).max(1);
        draw_theme_text_rgba32(buf, w, era, state, r.x + 6, ty, text, None, r.right() - 4);
    }
}

// ---------------------------------------------------------------------------
// ListViewItem
// ---------------------------------------------------------------------------

fn draw_listview_item(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    let selected = matches!(state, ControlState::Checked | ControlState::Pressed | ControlState::Defaulted);
    let hot = state == ControlState::Hot;
    let mut text_color: Option<[u8; 4]> = None;

    match era {
        ThemeEra::Win31 => {
            if selected {
                fill_rect(buf, w, h, r, [0x00, 0x00, 0x80, 0xFF]);
                text_color = Some([0xFF, 0xFF, 0xFF, 0xFF]);
            } else {
                fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }
        ThemeEra::Classic9x2k => {
            if selected {
                fill_rect(buf, w, h, r, [0x0A, 0x24, 0x6A, 0xFF]);
                text_color = Some([0xFF, 0xFF, 0xFF, 0xFF]);
            } else {
                fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }
        ThemeEra::WinXpLuna => {
            if selected {
                fill_rect(buf, w, h, r, [0x31, 0x6A, 0xC5, 0xFF]);
                text_color = Some([0xFF, 0xFF, 0xFF, 0xFF]);
            } else if hot {
                fill_rect(buf, w, h, r, [0xEF, 0xF5, 0xFF, 0xFF]);
            } else {
                fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }
        ThemeEra::Win7Aero => {
            if selected {
                fill_vgradient(buf, w, h, r, [0xDC, 0xEE, 0xFF, 0xFF], [0xC1, 0xDE, 0xFF, 0xFF]);
                draw_rect_outline(buf, w, h, r, [0x7D, 0xA2, 0xCE, 0xFF]);
            } else if hot {
                fill_vgradient(buf, w, h, r, [0xFA, 0xFD, 0xFF, 0xFF], [0xE5, 0xF3, 0xFF, 0xFF]);
                draw_rect_outline(buf, w, h, r, [0xB8, 0xD6, 0xFB, 0xFF]);
            } else {
                fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }
        ThemeEra::Win81Metro => {
            if selected {
                fill_rect(buf, w, h, r, [0xCD, 0xE8, 0xFF, 0xFF]);
                draw_rect_outline(buf, w, h, r, [0x99, 0xD1, 0xFF, 0xFF]);
            } else if hot {
                fill_rect(buf, w, h, r, [0xE5, 0xF3, 0xFF, 0xFF]);
            } else {
                fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }
        ThemeEra::Win10Fluent => {
            if selected {
                fill_rect(buf, w, h, r, [0xCC, 0xE8, 0xFF, 0xFF]);
                draw_rect_outline(buf, w, h, r, [0x99, 0xD1, 0xFF, 0xFF]);
            } else if hot {
                fill_rect(buf, w, h, r, [0xE5, 0xF3, 0xFF, 0xFF]);
            } else {
                fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }
        ThemeEra::Win11WinUi3 => {
            if selected || hot {
                let bg = if selected {
                    [0xE5, 0xF1, 0xFB, 0xFF]
                } else {
                    [0xF0, 0xF0, 0xF0, 0xFF]
                };
                let tpl = build_rounded_9slice_rgba32(16, 16, 4, bg, None, bg, bg, None);
                let ns = NineSliceBitmap {
                    width: 16,
                    height: 16,
                    rgba: &tpl,
                    margins: SizingMargins::uniform(4),
                };
                draw_9slice_rgba32(buf, w, h, r, &ns);
                if selected && r.h >= 8 {
                    // WinUI 3 left accent selection pill
                    fill_rect(
                        buf,
                        w,
                        h,
                        ThemeRect::new(r.x + 1, r.y + 3, 3, r.h - 6),
                        [0x00, 0x67, 0xC0, 0xFF],
                    );
                }
            } else {
                fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }
    }

    if let Some(text) = label {
        let style = era.default_text_style();
        let th = (style.size_px.round() as i32).max(7);
        let ty = r.y + ((r.h - th) / 2).max(1);
        let pad_x = if era == ThemeEra::Win11WinUi3 { 8 } else { 6 };
        draw_theme_text_rgba32(buf, w, era, state, r.x + pad_x, ty, text, text_color, r.right() - 4);
    }
}

// ---------------------------------------------------------------------------
// CheckBox
// ---------------------------------------------------------------------------

fn draw_checkbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    let box_sz = 13.min(r.h).min(r.w);
    let bx = r.x;
    let by = r.y + (r.h - box_sz) / 2;
    let br = ThemeRect::new(bx, by, box_sz, box_sz);
    let checked = state == ControlState::Checked;
    let disabled = state == ControlState::Disabled;

    match era {
        ThemeEra::Win31 => {
            fill_rect(buf, w, h, br, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_rect_outline(buf, w, h, br, [0x00, 0x00, 0x00, 0xFF]);
            if checked {
                // Authentic Windows 3.1 diagonal cross ('X') inside checkbox
                for i in 2..(box_sz - 2) {
                    set_pixel(buf, w, h, bx + i, by + i, [0x00, 0x00, 0x00, 0xFF]);
                    set_pixel(buf, w, h, bx + box_sz - 1 - i, by + i, [0x00, 0x00, 0x00, 0xFF]);
                }
            }
        }
        ThemeEra::Classic9x2k => {
            let bg = if disabled || state == ControlState::Pressed {
                [0xD4, 0xD0, 0xC8, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            fill_rect(buf, w, h, br, bg);
            draw_classic_3d_bevel(buf, w, h, br, false);
            if checked {
                draw_checkmark(buf, w, h, bx + 3, by + 3, [0x00, 0x00, 0x00, 0xFF]);
            }
        }
        ThemeEra::WinXpLuna => {
            let border = if disabled { [0xCA, 0xC8, 0xBB, 0xFF] } else { [0x1C, 0x51, 0x80, 0xFF] };
            fill_vgradient(buf, w, h, br, [0xDC, 0xDC, 0xD7, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_rect_outline(buf, w, h, br, border);
            if state == ControlState::Hot {
                draw_rect_outline(buf, w, h, br.inset(1, 1), [0xF8, 0xB3, 0x30, 0xFF]);
            }
            if checked {
                draw_checkmark(buf, w, h, bx + 3, by + 3, [0x21, 0xA1, 0x21, 0xFF]);
            }
        }
        ThemeEra::Win7Aero => {
            let border = if matches!(state, ControlState::Hot | ControlState::Pressed) {
                [0x3C, 0x7F, 0xB1, 0xFF]
            } else {
                [0x8E, 0x8F, 0x8F, 0xFF]
            };
            fill_vgradient(buf, w, h, br, [0xE6, 0xE8, 0xEB, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_rect_outline(buf, w, h, br, border);
            if checked {
                draw_checkmark(buf, w, h, bx + 3, by + 3, [0x2B, 0x4B, 0x6F, 0xFF]);
            }
        }
        ThemeEra::Win81Metro => {
            let border = if matches!(state, ControlState::Hot | ControlState::Defaulted) {
                [0x00, 0x78, 0xD7, 0xFF]
            } else {
                [0x33, 0x33, 0x33, 0xFF]
            };
            fill_rect(buf, w, h, br, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_rect_outline(buf, w, h, br, border);
            if checked {
                draw_checkmark(buf, w, h, bx + 3, by + 3, [0x00, 0x00, 0x00, 0xFF]);
            }
        }
        ThemeEra::Win10Fluent => {
            if checked {
                fill_rect(buf, w, h, br, [0x00, 0x78, 0xD7, 0xFF]);
                draw_checkmark(buf, w, h, bx + 3, by + 3, [0xFF, 0xFF, 0xFF, 0xFF]);
            } else {
                fill_rect(buf, w, h, br, [0xFF, 0xFF, 0xFF, 0xFF]);
                let border = if state == ControlState::Hot {
                    [0x00, 0x78, 0xD7, 0xFF]
                } else {
                    [0x32, 0x31, 0x30, 0xFF]
                };
                draw_rect_outline(buf, w, h, br, border);
            }
        }
        ThemeEra::Win11WinUi3 => {
            let (fill, border) = if checked {
                ([0x00, 0x67, 0xC0, 0xFF], [0x00, 0x67, 0xC0, 0xFF])
            } else if state == ControlState::Hot {
                ([0xF3, 0xF3, 0xF3, 0xFF], [0x60, 0x60, 0x60, 0xFF])
            } else {
                ([0xFB, 0xFB, 0xFB, 0xFF], [0x86, 0x86, 0x86, 0xFF])
            };
            let tpl = build_rounded_9slice_rgba32(13, 13, 3, border, None, fill, fill, None);
            let ns = NineSliceBitmap {
                width: 13,
                height: 13,
                rgba: &tpl,
                margins: SizingMargins::uniform(3),
            };
            draw_9slice_rgba32(buf, w, h, br, &ns);
            if checked {
                draw_checkmark(buf, w, h, bx + 3, by + 3, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }
    }

    if let Some(text) = label {
        let style = era.default_text_style();
        let th = (style.size_px.round() as i32).max(7);
        let ty = r.y + ((r.h - th) / 2).max(1);
        draw_theme_text_rgba32(buf, w, era, state, bx + box_sz + 5, ty, text, None, r.right());
    }
}

// ---------------------------------------------------------------------------
// RadioButton
// ---------------------------------------------------------------------------

fn draw_radiobutton(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    let rad = 6;
    let cx = r.x + rad;
    let cy = r.y + r.h / 2;
    let checked = state == ControlState::Checked;

    let (ring_col, fill_col, dot_col) = match era {
        ThemeEra::Win31 => ([0x00, 0x00, 0x00, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF]),
        ThemeEra::Classic9x2k => ([0x80, 0x80, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF]),
        ThemeEra::WinXpLuna => (
            if state == ControlState::Hot { [0xF8, 0xB3, 0x30, 0xFF] } else { [0x1C, 0x51, 0x80, 0xFF] },
            [0xF7, 0xF7, 0xF5, 0xFF],
            [0x21, 0xA1, 0x21, 0xFF],
        ),
        ThemeEra::Win7Aero => (
            if state == ControlState::Hot { [0x3C, 0x7F, 0xB1, 0xFF] } else { [0x8E, 0x8F, 0x8F, 0xFF] },
            [0xF4, 0xF5, 0xF7, 0xFF],
            [0x2B, 0x4B, 0x6F, 0xFF],
        ),
        ThemeEra::Win81Metro => (
            if state == ControlState::Hot { [0x00, 0x78, 0xD7, 0xFF] } else { [0x33, 0x33, 0x33, 0xFF] },
            [0xFF, 0xFF, 0xFF, 0xFF],
            [0x00, 0x00, 0x00, 0xFF],
        ),
        ThemeEra::Win10Fluent => (
            if checked || state == ControlState::Hot { [0x00, 0x78, 0xD7, 0xFF] } else { [0x32, 0x31, 0x30, 0xFF] },
            [0xFF, 0xFF, 0xFF, 0xFF],
            [0x00, 0x78, 0xD7, 0xFF],
        ),
        ThemeEra::Win11WinUi3 => {
            if checked {
                ([0x00, 0x67, 0xC0, 0xFF], [0x00, 0x67, 0xC0, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
            } else {
                ([0x86, 0x86, 0x86, 0xFF], [0xFB, 0xFB, 0xFB, 0xFF], [0x00, 0x67, 0xC0, 0xFF])
            }
        }
    };

    draw_circle_filled(buf, w, h, cx, cy, rad, ring_col);
    draw_circle_filled(buf, w, h, cx, cy, rad - 1, fill_col);
    if checked {
        draw_circle_filled(buf, w, h, cx, cy, 2, dot_col);
    }

    if let Some(text) = label {
        let style = era.default_text_style();
        let th = (style.size_px.round() as i32).max(7);
        let ty = r.y + ((r.h - th) / 2).max(1);
        draw_theme_text_rgba32(buf, w, era, state, cx + rad + 6, ty, text, None, r.right());
    }
}

// ---------------------------------------------------------------------------
// GroupBox
// ---------------------------------------------------------------------------

fn draw_groupbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
) {
    let frame = ThemeRect::new(r.x, r.y + 6, r.w, (r.h - 6).max(2));
    let pal = era.palette();

    match era {
        ThemeEra::Win31 => {
            draw_rect_outline(buf, w, h, frame, [0x00, 0x00, 0x00, 0xFF]);
        }
        ThemeEra::Classic9x2k => {
            draw_rect_outline(buf, w, h, frame, [0x80, 0x80, 0x80, 0xFF]);
            draw_rect_outline(buf, w, h, frame.inset(1, 1), [0xFF, 0xFF, 0xFF, 0xFF]);
        }
        ThemeEra::WinXpLuna => {
            draw_rect_outline(buf, w, h, frame, [0xD0, 0xD0, 0xBF, 0xFF]);
        }
        ThemeEra::Win7Aero => {
            draw_rect_outline(buf, w, h, frame, [0xD5, 0xDF, 0xE5, 0xFF]);
        }
        ThemeEra::Win81Metro | ThemeEra::Win10Fluent => {
            draw_rect_outline(buf, w, h, frame, [0xD2, 0xD0, 0xCE, 0xFF]);
        }
        ThemeEra::Win11WinUi3 => {
            let tpl = build_rounded_9slice_rgba32(
                16,
                16,
                4,
                [0xE5, 0xE5, 0xE5, 0xFF],
                None,
                [0x00, 0x00, 0x00, 0x00],
                [0x00, 0x00, 0x00, 0x00],
                None,
            );
            let ns = NineSliceBitmap {
                width: 16,
                height: 16,
                rgba: &tpl,
                margins: SizingMargins::uniform(4),
            };
            draw_9slice_rgba32(buf, w, h, frame, &ns);
        }
    }

    if let Some(text) = label {
        let clean = strip_mnemonic(text);
        let tw = measure_text_px(&clean, era.default_text_style());
        // Knock out the top border behind the group box caption
        fill_rect(buf, w, h, ThemeRect::new(r.x + 8, r.y + 4, tw + 6, 5), pal.window_bg);
        let caption_col = match era {
            ThemeEra::WinXpLuna => Some([0x00, 0x46, 0xD5, 0xFF]),
            ThemeEra::Win7Aero => Some([0x00, 0x33, 0x99, 0xFF]),
            _ => None,
        };
        draw_theme_text_rgba32(buf, w, era, state, r.x + 11, r.y, text, caption_col, r.right() - 6);
    }
}

// ---------------------------------------------------------------------------
// ProgressBar
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
fn draw_progressbar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    label: Option<&str>,
    value_pct: u8,
) {
    let pct = value_pct.min(100) as i32;
    let inner = r.inset(2, 2);
    let fill_w = if inner.w > 0 { (inner.w * pct) / 100 } else { 0 };

    match era {
        ThemeEra::Win31 => {
            fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_rect_outline(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
            fill_rect(buf, w, h, ThemeRect::new(inner.x, inner.y, fill_w, inner.h), [0x00, 0x00, 0x80, 0xFF]);
        }
        ThemeEra::Classic9x2k => {
            fill_rect(buf, w, h, r, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_bevel_1px(buf, w, h, r, [0x80, 0x80, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]);
            // Segmented Win9x/2k navy blocks (8px block + 2px gap)
            let mut x = inner.x;
            let limit = inner.x + fill_w;
            while x < limit {
                let bw = 8.min(limit - x);
                fill_rect(buf, w, h, ThemeRect::new(x, inner.y, bw, inner.h), [0x0A, 0x24, 0x6A, 0xFF]);
                x += 10;
            }
        }
        ThemeEra::WinXpLuna => {
            let tpl = build_rounded_9slice_rgba32(
                16,
                16,
                3,
                [0x68, 0x68, 0x68, 0xFF],
                Some([0xBE, 0xBE, 0xBE, 0xFF]),
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0xF5, 0xF5, 0xF5, 0xFF],
                None,
            );
            let ns = NineSliceBitmap {
                width: 16,
                height: 16,
                rgba: &tpl,
                margins: SizingMargins::uniform(4),
            };
            draw_9slice_rgba32(buf, w, h, r, &ns);
            // Segmented glossy XP green chunks
            let mut x = inner.x + 1;
            let limit = inner.x + fill_w;
            while x < limit {
                let bw = 7.min(limit - x);
                fill_vgradient(
                    buf,
                    w,
                    h,
                    ThemeRect::new(x, inner.y + 1, bw, (inner.h - 2).max(1)),
                    [0x4A, 0xDF, 0x4A, 0xFF],
                    [0x1A, 0xA8, 0x1A, 0xFF],
                );
                x += 9;
            }
        }
        ThemeEra::Win7Aero => {
            let tpl = build_rounded_9slice_rgba32(
                16,
                16,
                2,
                [0xBC, 0xBC, 0xBC, 0xFF],
                Some([0xFF, 0xFF, 0xFF, 0xB0]),
                [0xE6, 0xE6, 0xE6, 0xFF],
                [0xD4, 0xD4, 0xD4, 0xFF],
                None,
            );
            let ns = NineSliceBitmap {
                width: 16,
                height: 16,
                rgba: &tpl,
                margins: SizingMargins::uniform(3),
            };
            draw_9slice_rgba32(buf, w, h, r, &ns);
            if fill_w > 0 {
                let bar = ThemeRect::new(inner.x, inner.y, fill_w, inner.h);
                let mid = (bar.h / 2).max(1);
                fill_vgradient(
                    buf,
                    w,
                    h,
                    ThemeRect::new(bar.x, bar.y, bar.w, mid),
                    [0xCD, 0xFB, 0xCD, 0xFF],
                    [0x24, 0xD2, 0x42, 0xFF],
                );
                fill_vgradient(
                    buf,
                    w,
                    h,
                    ThemeRect::new(bar.x, bar.y + mid, bar.w, (bar.h - mid).max(0)),
                    [0x06, 0xB0, 0x25, 0xFF],
                    [0x1A, 0xC8, 0x36, 0xFF],
                );
            }
        }
        ThemeEra::Win81Metro => {
            fill_rect(buf, w, h, r, [0xE6, 0xE6, 0xE6, 0xFF]);
            draw_rect_outline(buf, w, h, r, [0xBC, 0xBC, 0xBC, 0xFF]);
            fill_rect(buf, w, h, ThemeRect::new(r.x + 1, r.y + 1, fill_w, (r.h - 2).max(1)), [0x06, 0xB0, 0x25, 0xFF]);
        }
        ThemeEra::Win10Fluent => {
            fill_rect(buf, w, h, r, [0xE6, 0xE6, 0xE6, 0xFF]);
            fill_rect(buf, w, h, ThemeRect::new(r.x, r.y, (r.w * pct) / 100, r.h), [0x00, 0x78, 0xD7, 0xFF]);
        }
        ThemeEra::Win11WinUi3 => {
            let track_h = r.h.min(6).max(3);
            let ty = r.y + (r.h - track_h) / 2;
            let track = ThemeRect::new(r.x, ty, r.w, track_h);
            fill_rect(buf, w, h, track, [0xD6, 0xD6, 0xD6, 0xFF]);
            let fw = (r.w * pct) / 100;
            if fw > 0 {
                fill_rect(buf, w, h, ThemeRect::new(r.x, ty, fw, track_h), [0x00, 0x67, 0xC0, 0xFF]);
            }
        }
    }

    if let Some(text) = label {
        let clean = strip_mnemonic(text);
        let style = era.default_text_style();
        let tw = measure_text_px(&clean, style);
        let th = (style.size_px.round() as i32).max(7);
        let tx = r.x + ((r.w - tw) / 2).max(2);
        let ty = r.y + ((r.h - th) / 2).max(1);
        draw_theme_text_rgba32(buf, w, era, state, tx, ty, text, None, r.right() - 2);
    }
}

// ---------------------------------------------------------------------------
// ScrollBar
// ---------------------------------------------------------------------------

fn draw_scrollbar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: ThemeEra,
    state: ControlState,
    r: ThemeRect,
    value_pct: u8,
) {
    let horizontal = r.w > r.h;
    let pct = value_pct.min(100) as i32;
    let btn_sz = if horizontal { r.h.min(17) } else { r.w.min(17) };

    // Track background
    match era {
        ThemeEra::Win31 | ThemeEra::Classic9x2k => {
            fill_rect(buf, w, h, r, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_checker_overlay(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xB0]);
        }
        ThemeEra::WinXpLuna => {
            fill_rect(buf, w, h, r, [0xF3, 0xF1, 0xE8, 0xFF]);
        }
        ThemeEra::Win7Aero | ThemeEra::Win81Metro | ThemeEra::Win10Fluent => {
            fill_rect(buf, w, h, r, [0xF0, 0xF0, 0xF0, 0xFF]);
        }
        ThemeEra::Win11WinUi3 => {
            fill_rect(buf, w, h, r, [0xF3, 0xF3, 0xF3, 0xFF]);
        }
    }

    // Arrow end-cap buttons (for eras with explicit scrollbar arrows)
    let track_r = if horizontal && r.w > btn_sz * 2 + 8 {
        let left_btn = ThemeRect::new(r.x, r.y, btn_sz, r.h);
        let right_btn = ThemeRect::new(r.right() - btn_sz, r.y, btn_sz, r.h);
        draw_scroll_arrow_cap(buf, w, h, era, left_btn);
        draw_scroll_arrow_cap(buf, w, h, era, right_btn);
        ThemeRect::new(r.x + btn_sz, r.y, r.w - btn_sz * 2, r.h)
    } else if !horizontal && r.h > btn_sz * 2 + 8 {
        let top_btn = ThemeRect::new(r.x, r.y, r.w, btn_sz);
        let bot_btn = ThemeRect::new(r.x, r.bottom() - btn_sz, r.w, btn_sz);
        draw_scroll_arrow_cap(buf, w, h, era, top_btn);
        draw_scroll_arrow_cap(buf, w, h, era, bot_btn);
        ThemeRect::new(r.x, r.y + btn_sz, r.w, r.h - btn_sz * 2)
    } else {
        r
    };

    // Thumb geometry
    let thumb = if horizontal {
        let tw = (track_r.w / 3).max(16).min(track_r.w);
        let avail = (track_r.w - tw).max(0);
        let tx = track_r.x + (avail * pct) / 100;
        ThemeRect::new(tx, track_r.y + 1, tw, (track_r.h - 2).max(2))
    } else {
        let th = (track_r.h / 3).max(16).min(track_r.h);
        let avail = (track_r.h - th).max(0);
        let ty = track_r.y + (avail * pct) / 100;
        ThemeRect::new(track_r.x + 1, ty, (track_r.w - 2).max(2), th)
    };

    match era {
        ThemeEra::Win31 => {
            fill_rect(buf, w, h, thumb, [0xC0, 0xC0, 0xC0, 0xFF]);
            draw_rect_outline(buf, w, h, thumb, [0x00, 0x00, 0x00, 0xFF]);
            draw_bevel_1px(buf, w, h, thumb.inset(1, 1), [0xFF, 0xFF, 0xFF, 0xFF], [0x80, 0x80, 0x80, 0xFF]);
        }
        ThemeEra::Classic9x2k => {
            fill_rect(buf, w, h, thumb, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_classic_3d_bevel(buf, w, h, thumb, true);
        }
        ThemeEra::WinXpLuna => {
            let (top, bot) = match state {
                ControlState::Hot => ([0xD8, 0xE7, 0xFF, 0xFF], [0xB3, 0xCF, 0xFA, 0xFF]),
                ControlState::Pressed => ([0x9A, 0xB8, 0xE8, 0xFF], [0xC1, 0xD6, 0xF7, 0xFF]),
                _ => ([0xC5, 0xD7, 0xFA, 0xFF], [0xA0, 0xBD, 0xF4, 0xFF]),
            };
            fill_vgradient(buf, w, h, thumb, top, bot);
            draw_rect_outline(buf, w, h, thumb, [0x7F, 0x9D, 0xB9, 0xFF]);
        }
        ThemeEra::Win7Aero => {
            let (top, bot, border) = match state {
                ControlState::Hot => ([0xE6, 0xF6, 0xFD, 0xFF], [0xA9, 0xDB, 0xF6, 0xFF], [0x3C, 0x7F, 0xB1, 0xFF]),
                ControlState::Pressed => ([0xC4, 0xE5, 0xF6, 0xFF], [0x6E, 0xB6, 0xDD, 0xFF], [0x2C, 0x62, 0x8B, 0xFF]),
                _ => ([0xEE, 0xEE, 0xEE, 0xFF], [0xCD, 0xCD, 0xCD, 0xFF], [0x97, 0x97, 0x97, 0xFF]),
            };
            fill_vgradient(buf, w, h, thumb, top, bot);
            draw_rect_outline(buf, w, h, thumb, border);
        }
        ThemeEra::Win81Metro | ThemeEra::Win10Fluent => {
            let col = match state {
                ControlState::Hot => [0xA6, 0xA6, 0xA6, 0xFF],
                ControlState::Pressed => [0x60, 0x60, 0x60, 0xFF],
                _ => [0xCD, 0xCD, 0xCD, 0xFF],
            };
            fill_rect(buf, w, h, thumb, col);
        }
        ThemeEra::Win11WinUi3 => {
            let col = match state {
                ControlState::Hot => [0x60, 0x60, 0x60, 0xFF],
                ControlState::Pressed => [0x45, 0x45, 0x45, 0xFF],
                _ => [0x8A, 0x8A, 0x8A, 0xFF],
            };
            let pill = thumb.inset(2, 2);
            if !pill.is_empty() {
                let tpl = build_rounded_9slice_rgba32(12, 12, 3, col, None, col, col, None);
                let ns = NineSliceBitmap {
                    width: 12,
                    height: 12,
                    rgba: &tpl,
                    margins: SizingMargins::uniform(3),
                };
                draw_9slice_rgba32(buf, w, h, pill, &ns);
            }
        }
    }
}

fn draw_scroll_arrow_cap(buf: &mut [u8], w: usize, h: usize, era: ThemeEra, r: ThemeRect) {
    match era {
        ThemeEra::Win31 => {
            fill_rect(buf, w, h, r, [0xC0, 0xC0, 0xC0, 0xFF]);
            draw_rect_outline(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
        }
        ThemeEra::Classic9x2k => {
            fill_rect(buf, w, h, r, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_classic_3d_bevel(buf, w, h, r, true);
        }
        ThemeEra::WinXpLuna => {
            fill_vgradient(buf, w, h, r, [0xDF, 0xE9, 0xF9, 0xFF], [0xB4, 0xCE, 0xF2, 0xFF]);
            draw_rect_outline(buf, w, h, r, [0x99, 0xB4, 0xD1, 0xFF]);
        }
        ThemeEra::Win7Aero => {
            fill_vgradient(buf, w, h, r, [0xF2, 0xF2, 0xF2, 0xFF], [0xDD, 0xDD, 0xDD, 0xFF]);
            draw_rect_outline(buf, w, h, r, [0xB8, 0xB8, 0xB8, 0xFF]);
        }
        ThemeEra::Win81Metro | ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => {
            fill_rect(buf, w, h, r, [0xF0, 0xF0, 0xF0, 0xFF]);
        }
    }
    // Centered indicator dot/arrow
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    fill_rect(buf, w, h, ThemeRect::new(cx - 1, cy - 1, 3, 3), [0x50, 0x50, 0x50, 0xFF]);
}

// ---------------------------------------------------------------------------
// Procedural 9-slice rounded template generator
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
fn build_rounded_9slice_rgba32(
    width: u32,
    height: u32,
    radius: u32,
    border: [u8; 4],
    inner_glow: Option<[u8; 4]>,
    top_a: [u8; 4],
    top_b: [u8; 4],
    split_bottom: Option<([u8; 4], [u8; 4])>,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut out = vec![0u8; w * h * 4];
    let r = radius as i32;
    let wi = width as i32;
    let hi = height as i32;
    let mid_y = (hi / 2).max(1);

    for y in 0..hi {
        let fill = if let Some((bot_a, bot_b)) = split_bottom {
            if y < mid_y {
                lerp_rgba(top_a, top_b, y, (mid_y - 1).max(1))
            } else {
                lerp_rgba(bot_a, bot_b, y - mid_y, (hi - 1 - mid_y).max(1))
            }
        } else {
            lerp_rgba(top_a, top_b, y, (hi - 1).max(1))
        };

        for x in 0..wi {
            let dist = rounded_corner_dist(x, y, wi, hi, r);
            let idx = (y as usize * w + x as usize) * 4;
            if dist > 0 {
                // Outside rounded corner: transparent
                continue;
            }
            let on_border = x == 0 || y == 0 || x == wi - 1 || y == hi - 1 || dist == 0;
            let on_inner = x == 1 || y == 1 || x == wi - 2 || y == hi - 2 || dist == -1;
            let col = if on_border {
                border
            } else if on_inner {
                if let Some(g) = inner_glow {
                    blend_rgba_over(fill, g)
                } else {
                    fill
                }
            } else {
                fill
            };
            out[idx..idx + 4].copy_from_slice(&col);
        }
    }
    out
}

/// Returns >0 outside rounded corner, 0 on corner arc border, -1 on inner rim, <=-2 interior.
fn rounded_corner_dist(x: i32, y: i32, w: i32, h: i32, r: i32) -> i32 {
    if r <= 0 {
        return -2;
    }
    let dx = if x < r {
        r - x
    } else if x >= w - r {
        x - (w - 1 - r)
    } else {
        0
    };
    let dy = if y < r {
        r - y
    } else if y >= h - r {
        y - (h - 1 - r)
    } else {
        0
    };
    if dx == 0 || dy == 0 {
        return -2;
    }
    let d2 = dx * dx + dy * dy;
    let r2 = r * r;
    if d2 > r2 {
        1
    } else if d2 > (r - 1) * (r - 1) {
        0
    } else if d2 > (r - 2).max(0) * (r - 2).max(0) {
        -1
    } else {
        -2
    }
}

// ---------------------------------------------------------------------------
// Low-level software RGBA32 drawing primitives
// ---------------------------------------------------------------------------

#[inline]
fn blend_pixel(buf: &mut [u8], pixel_idx: usize, rgba: [u8; 4]) {
    let idx = pixel_idx * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    let sa = rgba[3] as u32;
    if sa == 255 {
        buf[idx..idx + 4].copy_from_slice(&rgba);
    } else if sa > 0 {
        let inv = 255 - sa;
        buf[idx] = ((rgba[0] as u32 * sa + buf[idx] as u32 * inv + 127) / 255) as u8;
        buf[idx + 1] = ((rgba[1] as u32 * sa + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
        buf[idx + 2] = ((rgba[2] as u32 * sa + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
        buf[idx + 3] = (sa + ((buf[idx + 3] as u32 * inv + 127) / 255)).min(255) as u8;
    }
}

#[inline]
fn blend_rgba_over(dst: [u8; 4], src: [u8; 4]) -> [u8; 4] {
    let sa = src[3] as u32;
    if sa == 255 {
        return src;
    }
    if sa == 0 {
        return dst;
    }
    let inv = 255 - sa;
    [
        ((src[0] as u32 * sa + dst[0] as u32 * inv + 127) / 255) as u8,
        ((src[1] as u32 * sa + dst[1] as u32 * inv + 127) / 255) as u8,
        ((src[2] as u32 * sa + dst[2] as u32 * inv + 127) / 255) as u8,
        (sa + ((dst[3] as u32 * inv + 127) / 255)).min(255) as u8,
    ]
}

#[inline]
fn lerp_rgba(a: [u8; 4], b: [u8; 4], num: i32, den: i32) -> [u8; 4] {
    let t = num.clamp(0, den) as u32;
    let d = den.max(1) as u32;
    let inv = d - t;
    [
        ((a[0] as u32 * inv + b[0] as u32 * t + d / 2) / d) as u8,
        ((a[1] as u32 * inv + b[1] as u32 * t + d / 2) / d) as u8,
        ((a[2] as u32 * inv + b[2] as u32 * t + d / 2) / d) as u8,
        ((a[3] as u32 * inv + b[3] as u32 * t + d / 2) / d) as u8,
    ]
}

#[inline]
fn set_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h {
        blend_pixel(buf, y as usize * w + x as usize, rgba);
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: ThemeRect, rgba: [u8; 4]) {
    if r.is_empty() || rgba[3] == 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = r.right().max(0).min(w as i32) as usize;
    let y1 = r.bottom().max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            blend_pixel(buf, row + x, rgba);
        }
    }
}

fn fill_vgradient(buf: &mut [u8], w: usize, h: usize, r: ThemeRect, top: [u8; 4], bot: [u8; 4]) {
    if r.is_empty() {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = r.right().max(0).min(w as i32) as usize;
    let y1 = r.bottom().max(0).min(h as i32) as usize;
    let den = (r.h - 1).max(1);
    for y in y0..y1 {
        let col = lerp_rgba(top, bot, y as i32 - r.y, den);
        let row = y * w;
        for x in x0..x1 {
            blend_pixel(buf, row + x, col);
        }
    }
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: ThemeRect, rgba: [u8; 4]) {
    if r.is_empty() {
        return;
    }
    fill_rect(buf, w, h, ThemeRect::new(r.x, r.y, r.w, 1), rgba);
    fill_rect(buf, w, h, ThemeRect::new(r.x, r.bottom() - 1, r.w, 1), rgba);
    fill_rect(buf, w, h, ThemeRect::new(r.x, r.y, 1, r.h), rgba);
    fill_rect(buf, w, h, ThemeRect::new(r.right() - 1, r.y, 1, r.h), rgba);
}

fn draw_tab_outline_top(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: ThemeRect,
    rgba: [u8; 4],
    include_bottom: bool,
) {
    if r.is_empty() {
        return;
    }
    fill_rect(buf, w, h, ThemeRect::new(r.x, r.y, r.w, 1), rgba);
    fill_rect(buf, w, h, ThemeRect::new(r.x, r.y, 1, r.h), rgba);
    fill_rect(buf, w, h, ThemeRect::new(r.right() - 1, r.y, 1, r.h), rgba);
    if include_bottom {
        fill_rect(buf, w, h, ThemeRect::new(r.x, r.bottom() - 1, r.w, 1), rgba);
    }
}

fn draw_bevel_1px(buf: &mut [u8], w: usize, h: usize, r: ThemeRect, tl: [u8; 4], br: [u8; 4]) {
    if r.is_empty() {
        return;
    }
    fill_rect(buf, w, h, ThemeRect::new(r.x, r.y, r.w, 1), tl);
    fill_rect(buf, w, h, ThemeRect::new(r.x, r.y, 1, r.h), tl);
    fill_rect(buf, w, h, ThemeRect::new(r.x, r.bottom() - 1, r.w, 1), br);
    fill_rect(buf, w, h, ThemeRect::new(r.right() - 1, r.y, 1, r.h), br);
}

fn draw_classic_3d_bevel(buf: &mut [u8], w: usize, h: usize, r: ThemeRect, raised: bool) {
    if raised {
        draw_bevel_1px(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF], [0x40, 0x40, 0x40, 0xFF]);
        draw_bevel_1px(buf, w, h, r.inset(1, 1), [0xDF, 0xDC, 0xD5, 0xFF], [0x80, 0x80, 0x80, 0xFF]);
    } else {
        draw_bevel_1px(buf, w, h, r, [0x80, 0x80, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_bevel_1px(buf, w, h, r.inset(1, 1), [0x40, 0x40, 0x40, 0xFF], [0xD4, 0xD0, 0xC8, 0xFF]);
    }
}

fn draw_checker_overlay(buf: &mut [u8], w: usize, h: usize, r: ThemeRect, rgba: [u8; 4]) {
    if r.is_empty() {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = r.right().max(0).min(w as i32) as usize;
    let y1 = r.bottom().max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            if (x + y) & 1 == 0 {
                blend_pixel(buf, row + x, rgba);
            }
        }
    }
}

fn draw_chevron_down(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, rgba: [u8; 4]) {
    for row in 0..4 {
        let half = 3 - row;
        for dx in -half..=half {
            set_pixel(buf, w, h, cx + dx, cy - 1 + row, rgba);
        }
    }
}

fn draw_checkmark(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    const PTS: [(i32, i32); 14] = [
        (0, 3),
        (0, 4),
        (1, 4),
        (1, 5),
        (2, 5),
        (2, 6),
        (3, 4),
        (3, 5),
        (4, 3),
        (4, 4),
        (5, 2),
        (5, 3),
        (6, 1),
        (6, 2),
    ];
    for (dx, dy) in PTS {
        set_pixel(buf, w, h, x + dx, y + dy, rgba);
    }
}

fn draw_circle_filled(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, r: i32, rgba: [u8; 4]) {
    let r2 = r * r;
    for dy in -r..=r {
        for dx in -r..=r {
            if dx * dx + dy * dy <= r2 {
                set_pixel(buf, w, h, cx + dx, cy + dy, rgba);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ported::text_render::install_host_text_renderer;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn make_labeled_9slice_source() -> Vec<u8> {
        // 12x12 source with 3px margins on every side and unique colors per region
        let w = 12usize;
        let h = 12usize;
        let mut src = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let col: [u8; 4] = match (x < 3, x >= 9, y < 3, y >= 9) {
                    (true, _, true, _) => [10 + x as u8, 20 + y as u8, 30, 255], // TL corner
                    (_, true, true, _) => [40 + (x - 9) as u8, 50 + y as u8, 60, 255], // TR corner
                    (true, _, _, true) => [70 + x as u8, 80 + (y - 9) as u8, 90, 255], // BL corner
                    (_, true, _, true) => [100 + (x - 9) as u8, 110 + (y - 9) as u8, 120, 255], // BR corner
                    (false, false, true, false) => [200, 10, 10, 255], // Top edge
                    (false, false, false, true) => [10, 200, 10, 255], // Bottom edge
                    (true, false, false, false) => [10, 10, 200, 255], // Left edge
                    (false, true, false, false) => [200, 200, 10, 255], // Right edge
                    _ => [128, 64, 192, 255],                          // Center
                };
                let i = (y * w + x) * 4;
                src[i..i + 4].copy_from_slice(&col);
            }
        }
        src
    }

    #[test]
    fn nine_slice_preserves_all_four_corners_verbatim() {
        let src_buf = make_labeled_9slice_source();
        let ns = NineSliceBitmap::new(12, 12, &src_buf, SizingMargins::uniform(3))
            .expect("valid 9-slice bitmap");

        let dst_w = 64usize;
        let dst_h = 48usize;
        let mut dst = vec![0u8; dst_w * dst_h * 4];
        let rect = ThemeRect::new(6, 5, 48, 30);
        draw_9slice_rgba32(&mut dst, dst_w, dst_h, rect, &ns);

        // Verify all 4 corners (3x3 each) are bit-for-bit identical without distortion
        for cy in 0..3usize {
            for cx in 0..3usize {
                // Top-left
                let s_tl = (cy * 12 + cx) * 4;
                let d_tl = ((rect.y as usize + cy) * dst_w + (rect.x as usize + cx)) * 4;
                assert_eq!(&dst[d_tl..d_tl + 4], &src_buf[s_tl..s_tl + 4], "TL mismatch");

                // Top-right
                let s_tr = (cy * 12 + (9 + cx)) * 4;
                let d_tr = ((rect.y as usize + cy) * dst_w + (rect.right() as usize - 3 + cx)) * 4;
                assert_eq!(&dst[d_tr..d_tr + 4], &src_buf[s_tr..s_tr + 4], "TR mismatch");

                // Bottom-left
                let s_bl = ((9 + cy) * 12 + cx) * 4;
                let d_bl = ((rect.bottom() as usize - 3 + cy) * dst_w + (rect.x as usize + cx)) * 4;
                assert_eq!(&dst[d_bl..d_bl + 4], &src_buf[s_bl..s_bl + 4], "BL mismatch");

                // Bottom-right
                let s_br = ((9 + cy) * 12 + (9 + cx)) * 4;
                let d_br = ((rect.bottom() as usize - 3 + cy) * dst_w
                    + (rect.right() as usize - 3 + cx))
                    * 4;
                assert_eq!(&dst[d_br..d_br + 4], &src_buf[s_br..s_br + 4], "BR mismatch");
            }
        }

        // Verify stretched center and edges
        let center_idx = ((rect.y as usize + 15) * dst_w + (rect.x as usize + 24)) * 4;
        assert_eq!(&dst[center_idx..center_idx + 4], &[128, 64, 192, 255]);

        let top_edge_idx = ((rect.y as usize + 1) * dst_w + (rect.x as usize + 24)) * 4;
        assert_eq!(&dst[top_edge_idx..top_edge_idx + 4], &[200, 10, 10, 255]);

        let left_edge_idx = ((rect.y as usize + 15) * dst_w + (rect.x as usize + 1)) * 4;
        assert_eq!(&dst[left_edge_idx..left_edge_idx + 4], &[10, 10, 200, 255]);
    }

    #[test]
    fn nine_slice_handles_shrunk_dest_and_negative_clipping() {
        let src_buf = make_labeled_9slice_source();
        let ns = NineSliceBitmap::new(12, 12, &src_buf, SizingMargins::uniform(3))
            .expect("valid 9-slice bitmap");

        let mut dst = vec![0u8; 20 * 20 * 4];
        // Destination smaller than cx_left + cx_right (4 < 6)
        draw_9slice_rgba32(&mut dst, 20, 20, ThemeRect::new(2, 2, 4, 4), &ns);
        // Partially off-screen negative origin and overflowing right/bottom
        draw_9slice_rgba32(&mut dst, 20, 20, ThemeRect::new(-4, -3, 30, 30), &ns);

        let non_zero = dst.chunks_exact(4).filter(|px| px[3] > 0).count();
        assert_eq!(non_zero, 20 * 20);
    }

    #[test]
    fn nine_slice_rejects_invalid_margins() {
        let buf = vec![0u8; 8 * 8 * 4];
        assert!(NineSliceBitmap::new(8, 8, &buf, SizingMargins::new(5, 4, 2, 2)).is_none());
        assert!(NineSliceBitmap::new(8, 8, &buf[..16], SizingMargins::uniform(2)).is_none());
    }

    #[test]
    fn all_seven_theme_eras_render_all_eleven_controls() {
        let sentinel = [0xFE, 0x01, 0xFE, 0xFF];
        let w = 140usize;
        let h = 44usize;

        for era in ThemeEra::ALL {
            for part in ThemePart::ALL {
                for state in ControlState::ALL {
                    let mut buf = vec![0u8; w * h * 4];
                    for px in buf.chunks_exact_mut(4) {
                        px.copy_from_slice(&sentinel);
                    }
                    let rect = if part == ThemePart::ScrollBar {
                        ThemeRect::new(4, 4, 18, 36)
                    } else {
                        ThemeRect::new(4, 4, 130, 32)
                    };
                    draw_theme_background_rgba32(
                        &mut buf,
                        w,
                        h,
                        era,
                        part,
                        state,
                        rect,
                        Some("Sample"),
                        65,
                    );
                    let changed = buf.chunks_exact(4).filter(|px| *px != sentinel).count();
                    assert!(
                        changed > 20,
                        "expected visible pixels for {:?} / {:?} / {:?}, got {}",
                        era,
                        part,
                        state,
                        changed
                    );
                }
            }
        }
    }

    #[test]
    fn all_seven_theme_eras_produce_visually_distinct_buttons() {
        let w = 100usize;
        let h = 32usize;
        let mut renders: Vec<(ThemeEra, Vec<u8>)> = Vec::new();

        for era in ThemeEra::ALL {
            let mut buf = vec![0u8; w * h * 4];
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                era,
                ThemePart::Button,
                ControlState::Defaulted,
                ThemeRect::new(4, 4, 92, 24),
                Some("OK"),
                0,
            );
            renders.push((era, buf));
        }

        for i in 0..renders.len() {
            for j in (i + 1)..renders.len() {
                assert_ne!(
                    renders[i].1, renders[j].1,
                    "eras {:?} and {:?} produced identical button renders",
                    renders[i].0, renders[j].0
                );
            }
        }
    }

    #[test]
    fn progress_bar_and_scrollbar_respond_to_value_pct() {
        let w = 120usize;
        let h = 28usize;

        for era in ThemeEra::ALL {
            let mut low = vec![0u8; w * h * 4];
            let mut high = vec![0u8; w * h * 4];
            draw_theme_background_rgba32(
                &mut low,
                w,
                h,
                era,
                ThemePart::ProgressBar,
                ControlState::Normal,
                ThemeRect::new(4, 4, 112, 18),
                None,
                10,
            );
            draw_theme_background_rgba32(
                &mut high,
                w,
                h,
                era,
                ThemePart::ProgressBar,
                ControlState::Normal,
                ThemeRect::new(4, 4, 112, 18),
                None,
                90,
            );
            assert_ne!(low, high, "progress bar did not vary with value_pct for {:?}", era);

            let mut sb_top = vec![0u8; w * h * 4];
            let mut sb_bot = vec![0u8; w * h * 4];
            draw_theme_background_rgba32(
                &mut sb_top,
                w,
                h,
                era,
                ThemePart::ScrollBar,
                ControlState::Normal,
                ThemeRect::new(4, 4, 112, 18),
                None,
                0,
            );
            draw_theme_background_rgba32(
                &mut sb_bot,
                w,
                h,
                era,
                ThemePart::ScrollBar,
                ControlState::Normal,
                ThemeRect::new(4, 4, 112, 18),
                None,
                100,
            );
            assert_ne!(sb_top, sb_bot, "scrollbar thumb did not move for {:?}", era);
        }
    }

    #[test]
    fn labels_delegate_to_ported_text_render_host_hook() {
        static DRAW_COUNT: AtomicUsize = AtomicUsize::new(0);
        static MEASURE_COUNT: AtomicUsize = AtomicUsize::new(0);

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            _text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_COUNT.fetch_add(1, Ordering::SeqCst);
            if x >= 0 && y >= 0 && (x as usize) < stride_px {
                let idx = (y as usize * stride_px + x as usize) * 4;
                if idx + 3 < buf.len() {
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }

        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_COUNT.fetch_add(1, Ordering::SeqCst);
            text.len() as i32 * 7
        }

        DRAW_COUNT.store(0, Ordering::SeqCst);
        MEASURE_COUNT.store(0, Ordering::SeqCst);

        let mut buf = vec![0u8; 100 * 32 * 4];
        {
            let _guard = install_host_text_renderer(mock_draw, mock_measure);
            draw_theme_background_rgba32(
                &mut buf,
                100,
                32,
                ThemeEra::Win7Aero,
                ThemePart::Button,
                ControlState::Normal,
                ThemeRect::new(4, 4, 92, 24),
                Some("&Apply"),
                0,
            );
        }

        assert_eq!(DRAW_COUNT.load(Ordering::SeqCst), 1);
        assert_eq!(MEASURE_COUNT.load(Ordering::SeqCst), 1);
    }
}
