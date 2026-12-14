#![forbid(unsafe_code)]

//! Authentic Per-Edition Taskbar Hover Interactions & Live Window
//! Thumbnail Previews (`Win31` through `Win11`).
//!
//! Covers all 12 Windows editions:
//! - **Win 3.1**: no taskbar (`TaskbarHoverStyle::None`).
//! - **Win 95 / 98 / ME / NT 4.0 / 2000**: classic `#FFFFE1` cream
//!   `TOOLTIPS_CLASS` popup with 1px `#000000` border and MS Sans Serif /
//!   Tahoma 8pt title text positioned cleanly above the hovered taskbar button.
//! - **Win XP (Luna)**: `#FFFFE1` tooltip with 1px `#000000` border and a 2px
//!   soft bottom-right drop shadow, Tahoma 8pt title text.
//! - **Win Vista / Win 7 (Aero Glass `TaskListThumbnailWnd`)**: floating
//!   frosted Aero Glass rounded card (`radius = 6px`) 4px above the taskbar,
//!   outer 1px `#304050` border + inner 1px `#FFFFFF` (alpha 0.65) glass
//!   highlight, 2-pass backdrop blur/frost + soft diagonal glass sheen, 24px
//!   header (16x16 icon, title, 18x18 glass/crimson `#E04338` hover close `X`),
//!   and `196x120` max live box-area downsampled thumbnail with 1px `#80A0C0`
//!   inner border. Multiple windows render side-by-side in one unified flyout.
//! - **Win 8 / 8.1**: flat Metro dark-tinted (`#1E1E1E` / `#2D2D30`, `0px`
//!   radius) card with 1px `#454545` border, 16x16 icon, white Segoe UI title,
//!   flat `#E04343` hover close `X`, and live scaled thumbnail.
//! - **Win 10 (Fluent Dark Acrylic)**: translucent dark acrylic
//!   (`rgba(31, 31, 31, 0.92)`, `0px` radius) card with 1px
//!   `rgba(255, 255, 255, 0.14)` border, 16x16 icon, white Segoe UI title,
//!   `#E81123` hover close `X`, and live scaled thumbnail.
//! - **Win 11 (Rounded Mica/Acrylic)**: floating rounded card (`radius = 8px`)
//!   8px above the 48px taskbar, soft 10px drop shadow, translucent
//!   Mica/Acrylic fill, 1px subtle border, 16x16 icon, title, rounded `#C42B1C`
//!   hover close `X`, and 4px rounded-corner live scaled thumbnail.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Core Types & Per-Edition Mapping
// ============================================================================

/// All 12 supported Windows editions in chronological release order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Complete ordered array of all 12 Windows editions.
    pub const ALL: [WindowsEdition; 12] = [
        WindowsEdition::Win31,
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win8,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// Authentic taskbar hover style for this Windows edition.
    pub const fn hover_style(self) -> TaskbarHoverStyle {
        match self {
            WindowsEdition::Win31 => TaskbarHoverStyle::None,
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => TaskbarHoverStyle::ClassicTooltip,
            WindowsEdition::WinXp => TaskbarHoverStyle::XpTooltip,
            WindowsEdition::WinVista | WindowsEdition::Win7 => TaskbarHoverStyle::AeroThumbnail,
            WindowsEdition::Win8 => TaskbarHoverStyle::MetroThumbnail,
            WindowsEdition::Win10 => TaskbarHoverStyle::FluentAcrylicThumbnail,
            WindowsEdition::Win11 => TaskbarHoverStyle::Win11MicaThumbnail,
        }
    }

    /// Default horizontal taskbar height in logical pixels.
    pub const fn default_taskbar_height(self) -> i32 {
        match self {
            WindowsEdition::Win31 => 0,
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => 28,
            WindowsEdition::WinXp => 30,
            WindowsEdition::WinVista => 30,
            WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win10 => 40,
            WindowsEdition::Win11 => 48,
        }
    }

    /// Authentic UI font family name for taskbar hover popups and thumbnails.
    pub const fn ui_font_family(self) -> &'static str {
        match self {
            WindowsEdition::Win31 => "System",
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4 => "MS Sans Serif",
            WindowsEdition::Win2000 | WindowsEdition::WinXp => "Tahoma",
            WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win10 => "Segoe UI",
            WindowsEdition::Win11 => "Segoe UI Variable",
        }
    }

    /// Authentic UI font size in points for taskbar hover popups and thumbnails.
    pub const fn ui_font_pt(self) -> u8 {
        match self {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp => 8,
            WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => 9,
        }
    }

    /// Short edition slug for diagnostics and parity reports.
    pub const fn slug(self) -> &'static str {
        match self {
            WindowsEdition::Win31 => "win31",
            WindowsEdition::Win95 => "win95",
            WindowsEdition::Win98 => "win98",
            WindowsEdition::WinMe => "winme",
            WindowsEdition::WinNt4 => "winnt4",
            WindowsEdition::Win2000 => "win2000",
            WindowsEdition::WinXp => "winxp",
            WindowsEdition::WinVista => "winvista",
            WindowsEdition::Win7 => "win7",
            WindowsEdition::Win8 => "win8",
            WindowsEdition::Win10 => "win10",
            WindowsEdition::Win11 => "win11",
        }
    }
}

/// Per-era taskbar hover interaction style.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TaskbarHoverStyle {
    None,
    ClassicTooltip,
    XpTooltip,
    AeroThumbnail,
    MetroThumbnail,
    FluentAcrylicThumbnail,
    Win11MicaThumbnail,
}

impl TaskbarHoverStyle {
    /// Returns true when the edition displays live window thumbnail cards.
    pub const fn has_thumbnails(self) -> bool {
        matches!(
            self,
            Self::AeroThumbnail
                | Self::MetroThumbnail
                | Self::FluentAcrylicThumbnail
                | Self::Win11MicaThumbnail
        )
    }

    /// Returns true when the edition displays a text-only tooltip popup.
    pub const fn is_tooltip(self) -> bool {
        matches!(self, Self::ClassicTooltip | Self::XpTooltip)
    }
}

/// 2D integer rectangle in desktop pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PreviewRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl PreviewRect {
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

    pub const fn contains(self, px: i32, py: i32) -> bool {
        !self.is_empty() && px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Live window descriptor passed to layout, draw-call emission, and RGBA32
/// thumbnail rendering.
#[derive(Debug, Clone, Copy)]
pub struct ThumbnailItem<'a> {
    pub window_id: u32,
    pub title: &'a str,
    pub icon_rgba: Option<(&'a [u32], u32, u32)>,
    pub window_rgba: &'a [u32],
    pub window_w: u32,
    pub window_h: u32,
    pub hovered: bool,
    pub close_hovered: bool,
}

/// Interactive hit-test result for a taskbar hover preview.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewHit {
    None,
    Card(u32),
    CloseButton(u32),
}

/// Computed per-window geometry inside a [`PreviewLayout`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PreviewItemLayout {
    pub window_id: u32,
    pub card_rect: PreviewRect,
    pub header_rect: PreviewRect,
    pub icon_rect: PreviewRect,
    pub title_rect: PreviewRect,
    pub close_rect: PreviewRect,
    pub thumb_frame_rect: PreviewRect,
    pub thumb_draw_rect: PreviewRect,
}

/// Complete computed geometry for a taskbar hover popup or thumbnail flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewLayout {
    pub style: TaskbarHoverStyle,
    pub visible: bool,
    pub outer_rect: PreviewRect,
    pub corner_radius: i32,
    pub thumb_corner_radius: i32,
    pub items: Vec<PreviewItemLayout>,
}

impl PreviewLayout {
    /// Returns an invisible layout for editions without a taskbar or empty item lists.
    pub fn hidden(style: TaskbarHoverStyle) -> Self {
        Self {
            style,
            visible: false,
            outer_rect: PreviewRect::default(),
            corner_radius: 0,
            thumb_corner_radius: 0,
            items: Vec::new(),
        }
    }

    /// Hit-tests a screen-space coordinate `(x, y)` against close buttons first,
    /// then individual preview cards.
    pub fn hit_test(&self, x: i32, y: i32) -> PreviewHit {
        if !self.visible {
            return PreviewHit::None;
        }
        for item in &self.items {
            if item.close_rect.contains(x, y) {
                return PreviewHit::CloseButton(item.window_id);
            }
        }
        for item in &self.items {
            if item.card_rect.contains(x, y) {
                return PreviewHit::Card(item.window_id);
            }
        }
        PreviewHit::None
    }

    /// Returns the card rectangle for a specific `window_id`, if present.
    pub fn card_rect_for(&self, window_id: u32) -> Option<PreviewRect> {
        self.items
            .iter()
            .find(|i| i.window_id == window_id)
            .map(|i| i.card_rect)
    }

    /// Returns the close button rectangle for a specific `window_id`, if present
    /// and non-empty.
    pub fn close_rect_for(&self, window_id: u32) -> Option<PreviewRect> {
        self.items
            .iter()
            .find(|i| i.window_id == window_id)
            .map(|i| i.close_rect)
            .filter(|r| !r.is_empty())
    }
}

/// Captured draw-call IR for taskbar hover tooltips and live thumbnail flyouts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrawCall {
    DropShadow {
        rect: PreviewRect,
        offset_x: i32,
        offset_y: i32,
        blur_radius: i32,
        corner_radius: i32,
        color_argb: u32,
    },
    BackdropBlur {
        rect: PreviewRect,
        corner_radius: i32,
        passes: u8,
        tint_argb: u32,
        material: &'static str,
    },
    FillRect {
        rect: PreviewRect,
        color_argb: u32,
    },
    FillRoundedRect {
        rect: PreviewRect,
        corner_radius: i32,
        color_argb: u32,
    },
    StrokeRect {
        rect: PreviewRect,
        thickness: i32,
        color_argb: u32,
    },
    StrokeRoundedRect {
        rect: PreviewRect,
        corner_radius: i32,
        thickness: i32,
        color_argb: u32,
    },
    GlassSheen {
        rect: PreviewRect,
        corner_radius: i32,
        alpha: u8,
    },
    DrawIcon {
        rect: PreviewRect,
        window_id: u32,
        has_custom_icon: bool,
    },
    DrawText {
        rect: PreviewRect,
        text: String,
        font_family: &'static str,
        font_pt: u8,
        color_argb: u32,
    },
    DrawCloseButton {
        rect: PreviewRect,
        window_id: u32,
        corner_radius: i32,
        hovered: bool,
        bg_argb: u32,
        glyph_argb: u32,
    },
    BlitThumbnail {
        frame_rect: PreviewRect,
        draw_rect: PreviewRect,
        window_id: u32,
        src_w: u32,
        src_h: u32,
        corner_radius: i32,
        border_argb: Option<u32>,
    },
}

// ============================================================================
// Layout Constants & Computation
// ============================================================================

const THUMB_MAX_W: i32 = 196;
const THUMB_MAX_H: i32 = 120;
const GLYPH_W: i32 = 5;
const GLYPH_H: i32 = 7;
const GLYPH_ADVANCE: i32 = 6;

/// Fits `(src_w, src_h)` inside `frame` preserving aspect ratio, centered.
fn fit_aspect_rect(frame: PreviewRect, src_w: u32, src_h: u32) -> PreviewRect {
    if frame.is_empty() || src_w == 0 || src_h == 0 {
        return frame;
    }
    let fw = frame.w as i64;
    let fh = frame.h as i64;
    let sw = src_w as i64;
    let sh = src_h as i64;

    // Compare sw / sh against fw / fh without floating-point inaccuracy.
    let (draw_w, draw_h) = if sw * fh >= fw * sh {
        let w = fw;
        let h = ((fw * sh + sw / 2) / sw).clamp(1, fh);
        (w as i32, h as i32)
    } else {
        let h = fh;
        let w = ((fh * sw + sh / 2) / sh).clamp(1, fw);
        (w as i32, h as i32)
    };

    let x = frame.x + (frame.w - draw_w) / 2;
    let y = frame.y + (frame.h - draw_h) / 2;
    PreviewRect::new(x, y, draw_w, draw_h)
}

/// Computes the exact screen-clamped layout for the taskbar hover tooltip or
/// live thumbnail flyout for `edition`.
pub fn compute_preview_layout(
    edition: WindowsEdition,
    anchor_button_rect: PreviewRect,
    screen_w: i32,
    screen_h: i32,
    items: &[ThumbnailItem<'_>],
) -> PreviewLayout {
    let style = edition.hover_style();
    if style == TaskbarHoverStyle::None || items.is_empty() || screen_w <= 0 || screen_h <= 0 {
        return PreviewLayout::hidden(style);
    }

    match style {
        TaskbarHoverStyle::None => PreviewLayout::hidden(style),
        TaskbarHoverStyle::ClassicTooltip | TaskbarHoverStyle::XpTooltip => {
            compute_tooltip_layout(style, anchor_button_rect, screen_w, screen_h, &items[0])
        }
        TaskbarHoverStyle::AeroThumbnail
        | TaskbarHoverStyle::MetroThumbnail
        | TaskbarHoverStyle::FluentAcrylicThumbnail
        | TaskbarHoverStyle::Win11MicaThumbnail => {
            compute_thumbnail_flyout_layout(style, anchor_button_rect, screen_w, screen_h, items)
        }
    }
}

fn compute_tooltip_layout(
    style: TaskbarHoverStyle,
    anchor: PreviewRect,
    screen_w: i32,
    screen_h: i32,
    item: &ThumbnailItem<'_>,
) -> PreviewLayout {
    let margin = 2;
    let char_count = item.title.chars().count().max(1) as i32;
    let text_w = char_count * GLYPH_ADVANCE;
    let max_w = (screen_w - margin * 2).max(24);
    let w = (text_w + 10).clamp(32.min(max_w), max_w);
    let h = 18.min((screen_h - margin * 2).max(12));

    let anchor_cx = anchor.x + anchor.w / 2;
    let raw_x = anchor_cx - w / 2;
    let x = raw_x.clamp(margin, (screen_w - w - margin).max(margin));

    let gap_above = 2;
    let raw_y = anchor.y - h - gap_above;
    let y = raw_y.clamp(margin, (screen_h - h - margin).max(margin));

    let outer = PreviewRect::new(x, y, w, h);
    let title_rect = PreviewRect::new(x + 5, y, (w - 10).max(0), h);

    PreviewLayout {
        style,
        visible: true,
        outer_rect: outer,
        corner_radius: 0,
        thumb_corner_radius: 0,
        items: vec![PreviewItemLayout {
            window_id: item.window_id,
            card_rect: outer,
            header_rect: outer,
            icon_rect: PreviewRect::default(),
            title_rect,
            close_rect: PreviewRect::default(),
            thumb_frame_rect: PreviewRect::default(),
            thumb_draw_rect: PreviewRect::default(),
        }],
    }
}

fn compute_thumbnail_flyout_layout(
    style: TaskbarHoverStyle,
    anchor: PreviewRect,
    screen_w: i32,
    screen_h: i32,
    items: &[ThumbnailItem<'_>],
) -> PreviewLayout {
    let (
        outer_pad_x,
        outer_pad_y,
        card_gap,
        card_pad_x,
        card_pad_bottom,
        header_h,
        close_size,
        gap_above_taskbar,
        screen_margin,
        corner_radius,
        thumb_corner_radius,
    ) = match style {
        TaskbarHoverStyle::AeroThumbnail => (8, 8, 6, 8, 8, 24, 18, 4, 4, 6, 0),
        TaskbarHoverStyle::MetroThumbnail => (6, 6, 4, 8, 8, 26, 20, 2, 2, 0, 0),
        TaskbarHoverStyle::FluentAcrylicThumbnail => (6, 6, 4, 8, 8, 28, 22, 0, 2, 0, 0),
        TaskbarHoverStyle::Win11MicaThumbnail => (8, 8, 6, 8, 8, 28, 22, 8, 8, 8, 4),
        _ => unreachable!(),
    };

    let count = items.len() as i32;
    let base_card_w = THUMB_MAX_W + card_pad_x * 2;
    let avail_w = (screen_w - screen_margin * 2 - outer_pad_x * 2 - card_gap * (count - 1)).max(64);
    let card_w = base_card_w.min((avail_w / count).max(64));
    let thumb_w = (card_w - card_pad_x * 2).clamp(32, THUMB_MAX_W);

    // Keep thumbnail height proportional when width shrinks on narrow viewports.
    let thumb_h = if thumb_w < THUMB_MAX_W {
        ((THUMB_MAX_H * thumb_w + THUMB_MAX_W / 2) / THUMB_MAX_W).clamp(24, THUMB_MAX_H)
    } else {
        THUMB_MAX_H
    };

    let card_h = header_h + 2 + thumb_h + card_pad_bottom;
    let outer_w = (outer_pad_x * 2 + count * card_w + (count - 1) * card_gap)
        .min((screen_w - screen_margin * 2).max(1));
    let outer_h = (outer_pad_y * 2 + card_h).min((screen_h - screen_margin * 2).max(1));

    let anchor_cx = anchor.x + anchor.w / 2;
    let raw_x = anchor_cx - outer_w / 2;
    let max_x = (screen_w - outer_w - screen_margin).max(screen_margin);
    let outer_x = raw_x.clamp(screen_margin, max_x);

    let raw_y = anchor.y - outer_h - gap_above_taskbar;
    let max_y = (screen_h - outer_h - screen_margin).max(screen_margin);
    let outer_y = raw_y.clamp(screen_margin, max_y);

    let outer_rect = PreviewRect::new(outer_x, outer_y, outer_w, outer_h);

    let mut laid_out = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        let cx = outer_x + outer_pad_x + (idx as i32) * (card_w + card_gap);
        let cy = outer_y + outer_pad_y;

        let card_rect = PreviewRect::new(cx, cy, card_w, card_h);
        let header_rect = PreviewRect::new(cx, cy, card_w, header_h);
        let icon_rect = PreviewRect::new(cx + 8, cy + (header_h - 16) / 2, 16, 16);
        let close_rect = PreviewRect::new(
            cx + card_w - close_size - 4,
            cy + (header_h - close_size) / 2,
            close_size,
            close_size,
        );
        let title_x = cx + 28;
        let title_w = (close_rect.x - 4 - title_x).max(0);
        let title_rect = PreviewRect::new(title_x, cy, title_w, header_h);

        let thumb_frame_rect = PreviewRect::new(cx + card_pad_x, cy + header_h + 2, thumb_w, thumb_h);
        let thumb_draw_rect = fit_aspect_rect(thumb_frame_rect, item.window_w, item.window_h);

        laid_out.push(PreviewItemLayout {
            window_id: item.window_id,
            card_rect,
            header_rect,
            icon_rect,
            title_rect,
            close_rect,
            thumb_frame_rect,
            thumb_draw_rect,
        });
    }

    PreviewLayout {
        style,
        visible: true,
        outer_rect,
        corner_radius,
        thumb_corner_radius,
        items: laid_out,
    }
}

// ============================================================================
// Captured Draw-Call Emission
// ============================================================================

/// Emits the complete, ordered list of [`DrawCall`] primitives for the hovered
/// taskbar button on `edition`.
///
/// Win 3.1 has no taskbar and returns an empty `Vec`. Every other edition
/// (`Win95` through `Win11`) emits its authentic tooltip or live thumbnail
/// flyout draw calls.
pub fn emit_taskbar_preview_draw_calls(
    edition: WindowsEdition,
    anchor_button_rect: PreviewRect,
    screen_w: i32,
    screen_h: i32,
    items: &[ThumbnailItem<'_>],
) -> Vec<DrawCall> {
    let layout = compute_preview_layout(edition, anchor_button_rect, screen_w, screen_h, items);
    if !layout.visible {
        return Vec::new();
    }

    let mut calls = Vec::new();
    let font_family = edition.ui_font_family();
    let font_pt = edition.ui_font_pt();

    match layout.style {
        TaskbarHoverStyle::None => {}
        TaskbarHoverStyle::ClassicTooltip => {
            let item = &items[0];
            let il = &layout.items[0];
            // Classic #FFFFE1 cream tooltip with 1px #000000 border.
            calls.push(DrawCall::FillRect {
                rect: layout.outer_rect,
                color_argb: 0xFFFF_FFE1,
            });
            calls.push(DrawCall::StrokeRect {
                rect: layout.outer_rect,
                thickness: 1,
                color_argb: 0xFF00_0000,
            });
            calls.push(DrawCall::DrawText {
                rect: il.title_rect,
                text: String::from(item.title),
                font_family,
                font_pt,
                color_argb: 0xFF00_0000,
            });
        }
        TaskbarHoverStyle::XpTooltip => {
            let item = &items[0];
            let il = &layout.items[0];
            // XP Luna tooltip: 2px soft bottom-right drop shadow + #FFFFE1 fill + 1px #000000 border.
            calls.push(DrawCall::DropShadow {
                rect: layout.outer_rect,
                offset_x: 2,
                offset_y: 2,
                blur_radius: 2,
                corner_radius: 0,
                color_argb: 0x6000_0000,
            });
            calls.push(DrawCall::FillRect {
                rect: layout.outer_rect,
                color_argb: 0xFFFF_FFE1,
            });
            calls.push(DrawCall::StrokeRect {
                rect: layout.outer_rect,
                thickness: 1,
                color_argb: 0xFF00_0000,
            });
            calls.push(DrawCall::DrawText {
                rect: il.title_rect,
                text: String::from(item.title),
                font_family,
                font_pt,
                color_argb: 0xFF00_0000,
            });
        }
        TaskbarHoverStyle::AeroThumbnail => {
            // Vista / Win7 Aero Glass TaskListThumbnailWnd.
            calls.push(DrawCall::DropShadow {
                rect: layout.outer_rect,
                offset_x: 0,
                offset_y: 2,
                blur_radius: 4,
                corner_radius: layout.corner_radius,
                color_argb: 0x7000_0000,
            });
            calls.push(DrawCall::BackdropBlur {
                rect: layout.outer_rect,
                corner_radius: layout.corner_radius,
                passes: 2,
                tint_argb: 0xB8C8_DCF0,
                material: "AeroGlass",
            });
            calls.push(DrawCall::GlassSheen {
                rect: layout.outer_rect,
                corner_radius: layout.corner_radius,
                alpha: 48,
            });
            // Outer 1px #304050 border + inner 1px #FFFFFF (alpha 0.65 = 0xA6) glass highlight.
            calls.push(DrawCall::StrokeRoundedRect {
                rect: layout.outer_rect,
                corner_radius: layout.corner_radius,
                thickness: 1,
                color_argb: 0xFF30_4050,
            });
            let inner = PreviewRect::new(
                layout.outer_rect.x + 1,
                layout.outer_rect.y + 1,
                (layout.outer_rect.w - 2).max(0),
                (layout.outer_rect.h - 2).max(0),
            );
            calls.push(DrawCall::StrokeRoundedRect {
                rect: inner,
                corner_radius: (layout.corner_radius - 1).max(0),
                thickness: 1,
                color_argb: 0xA6FF_FFFF,
            });

            for (item, il) in items.iter().zip(layout.items.iter()) {
                if item.hovered {
                    calls.push(DrawCall::FillRoundedRect {
                        rect: il.card_rect,
                        corner_radius: 4,
                        color_argb: 0x38FF_FFFF,
                    });
                }
                calls.push(DrawCall::DrawIcon {
                    rect: il.icon_rect,
                    window_id: item.window_id,
                    has_custom_icon: item.icon_rgba.is_some(),
                });
                calls.push(DrawCall::DrawText {
                    rect: il.title_rect,
                    text: String::from(item.title),
                    font_family,
                    font_pt,
                    color_argb: 0xFF10_1820,
                });
                let close_bg = if item.close_hovered {
                    0xFFE0_4338
                } else {
                    0x40FF_FFFF
                };
                let close_glyph = if item.close_hovered {
                    0xFFFF_FFFF
                } else {
                    0xFF28_3440
                };
                calls.push(DrawCall::DrawCloseButton {
                    rect: il.close_rect,
                    window_id: item.window_id,
                    corner_radius: 3,
                    hovered: item.close_hovered,
                    bg_argb: close_bg,
                    glyph_argb: close_glyph,
                });
                calls.push(DrawCall::BlitThumbnail {
                    frame_rect: il.thumb_frame_rect,
                    draw_rect: il.thumb_draw_rect,
                    window_id: item.window_id,
                    src_w: item.window_w,
                    src_h: item.window_h,
                    corner_radius: layout.thumb_corner_radius,
                    border_argb: Some(0xFF80_A0C0),
                });
            }
        }
        TaskbarHoverStyle::MetroThumbnail => {
            // Win 8 / 8.1 flat Metro dark-tinted card (0px radius).
            calls.push(DrawCall::FillRect {
                rect: layout.outer_rect,
                color_argb: 0xF21E_1E1E,
            });
            calls.push(DrawCall::StrokeRect {
                rect: layout.outer_rect,
                thickness: 1,
                color_argb: 0xFF45_4545,
            });

            for (item, il) in items.iter().zip(layout.items.iter()) {
                if item.hovered {
                    calls.push(DrawCall::FillRect {
                        rect: il.card_rect,
                        color_argb: 0xFF2D_2D30,
                    });
                }
                calls.push(DrawCall::DrawIcon {
                    rect: il.icon_rect,
                    window_id: item.window_id,
                    has_custom_icon: item.icon_rgba.is_some(),
                });
                calls.push(DrawCall::DrawText {
                    rect: il.title_rect,
                    text: String::from(item.title),
                    font_family,
                    font_pt,
                    color_argb: 0xFFFF_FFFF,
                });
                calls.push(DrawCall::DrawCloseButton {
                    rect: il.close_rect,
                    window_id: item.window_id,
                    corner_radius: 0,
                    hovered: item.close_hovered,
                    bg_argb: if item.close_hovered {
                        0xFFE0_4343
                    } else {
                        0x0000_0000
                    },
                    glyph_argb: 0xFFFF_FFFF,
                });
                calls.push(DrawCall::BlitThumbnail {
                    frame_rect: il.thumb_frame_rect,
                    draw_rect: il.thumb_draw_rect,
                    window_id: item.window_id,
                    src_w: item.window_w,
                    src_h: item.window_h,
                    corner_radius: 0,
                    border_argb: Some(0xFF3A_3A3E),
                });
            }
        }
        TaskbarHoverStyle::FluentAcrylicThumbnail => {
            // Win 10 Fluent Dark Acrylic (rgba(31, 31, 31, 0.92) -> alpha 235 = 0xEB).
            calls.push(DrawCall::BackdropBlur {
                rect: layout.outer_rect,
                corner_radius: 0,
                passes: 2,
                tint_argb: 0xEB1F_1F1F,
                material: "FluentAcrylic",
            });
            calls.push(DrawCall::StrokeRect {
                rect: layout.outer_rect,
                thickness: 1,
                color_argb: 0x24FF_FFFF, // rgba(255,255,255,0.14)
            });

            for (item, il) in items.iter().zip(layout.items.iter()) {
                if item.hovered {
                    calls.push(DrawCall::FillRect {
                        rect: il.card_rect,
                        color_argb: 0x1CFF_FFFF,
                    });
                }
                calls.push(DrawCall::DrawIcon {
                    rect: il.icon_rect,
                    window_id: item.window_id,
                    has_custom_icon: item.icon_rgba.is_some(),
                });
                calls.push(DrawCall::DrawText {
                    rect: il.title_rect,
                    text: String::from(item.title),
                    font_family,
                    font_pt,
                    color_argb: 0xFFFF_FFFF,
                });
                calls.push(DrawCall::DrawCloseButton {
                    rect: il.close_rect,
                    window_id: item.window_id,
                    corner_radius: 0,
                    hovered: item.close_hovered,
                    bg_argb: if item.close_hovered {
                        0xFFE8_1123
                    } else {
                        0x0000_0000
                    },
                    glyph_argb: 0xFFFF_FFFF,
                });
                calls.push(DrawCall::BlitThumbnail {
                    frame_rect: il.thumb_frame_rect,
                    draw_rect: il.thumb_draw_rect,
                    window_id: item.window_id,
                    src_w: item.window_w,
                    src_h: item.window_h,
                    corner_radius: 0,
                    border_argb: Some(0x28FF_FFFF),
                });
            }
        }
        TaskbarHoverStyle::Win11MicaThumbnail => {
            // Win 11 floating rounded Mica/Acrylic card (radius 8px, 10px soft shadow).
            calls.push(DrawCall::DropShadow {
                rect: layout.outer_rect,
                offset_x: 0,
                offset_y: 4,
                blur_radius: 10,
                corner_radius: layout.corner_radius,
                color_argb: 0x5800_0000,
            });
            calls.push(DrawCall::BackdropBlur {
                rect: layout.outer_rect,
                corner_radius: layout.corner_radius,
                passes: 2,
                tint_argb: 0xE628_282C,
                material: "Win11Mica",
            });
            calls.push(DrawCall::StrokeRoundedRect {
                rect: layout.outer_rect,
                corner_radius: layout.corner_radius,
                thickness: 1,
                color_argb: 0x2AFF_FFFF,
            });

            for (item, il) in items.iter().zip(layout.items.iter()) {
                if item.hovered {
                    calls.push(DrawCall::FillRoundedRect {
                        rect: il.card_rect,
                        corner_radius: 6,
                        color_argb: 0x18FF_FFFF,
                    });
                }
                calls.push(DrawCall::DrawIcon {
                    rect: il.icon_rect,
                    window_id: item.window_id,
                    has_custom_icon: item.icon_rgba.is_some(),
                });
                calls.push(DrawCall::DrawText {
                    rect: il.title_rect,
                    text: String::from(item.title),
                    font_family,
                    font_pt,
                    color_argb: 0xFFF5_F5F7,
                });
                calls.push(DrawCall::DrawCloseButton {
                    rect: il.close_rect,
                    window_id: item.window_id,
                    corner_radius: 4,
                    hovered: item.close_hovered,
                    bg_argb: if item.close_hovered {
                        0xFFC4_2B1C
                    } else {
                        0x0000_0000
                    },
                    glyph_argb: 0xFFFF_FFFF,
                });
                calls.push(DrawCall::BlitThumbnail {
                    frame_rect: il.thumb_frame_rect,
                    draw_rect: il.thumb_draw_rect,
                    window_id: item.window_id,
                    src_w: item.window_w,
                    src_h: item.window_h,
                    corner_radius: layout.thumb_corner_radius,
                    border_argb: Some(0x24FF_FFFF),
                });
            }
        }
    }

    calls
}

// ============================================================================
// Direct ARGB/XRGB32 Framebuffer Renderer
// ============================================================================

/// Renders the per-edition taskbar hover tooltip or live thumbnail preview
/// directly into an ARGB/XRGB `u32` framebuffer (`0xAARRGGBB`, row-major
/// `fb_w * fb_h`) and returns the computed [`PreviewLayout`].
pub fn render_taskbar_hover_preview_rgba32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    edition: WindowsEdition,
    anchor_button_rect: PreviewRect,
    items: &[ThumbnailItem<'_>],
) -> PreviewLayout {
    render_taskbar_hover_preview_rgba32_with_text(
        fb,
        fb_w,
        fb_h,
        edition,
        anchor_button_rect,
        items,
        |fb, fb_w, fb_h, rect, text, _font_family, _font_pt, color_argb| {
            draw_bitmap_text(fb, fb_w, fb_h, rect, text, color_argb);
        },
    )
}

/// Renders the per-edition taskbar hover tooltip or live thumbnail preview
/// using a caller-supplied TrueType text rasterizer for [`DrawCall::DrawText`].
pub fn render_taskbar_hover_preview_rgba32_with_text<F>(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    edition: WindowsEdition,
    anchor_button_rect: PreviewRect,
    items: &[ThumbnailItem<'_>],
    mut on_draw_text: F,
) -> PreviewLayout
where
    F: FnMut(&mut [u32], u32, u32, PreviewRect, &str, &'static str, u8, u32),
{
    let layout = compute_preview_layout(
        edition,
        anchor_button_rect,
        fb_w as i32,
        fb_h as i32,
        items,
    );
    if !layout.visible || fb_w == 0 || fb_h == 0 || fb.len() < (fb_w as usize) * (fb_h as usize) {
        return layout;
    }

    let calls = emit_taskbar_preview_draw_calls(
        edition,
        anchor_button_rect,
        fb_w as i32,
        fb_h as i32,
        items,
    );

    for call in &calls {
        match call {
            DrawCall::DropShadow {
                rect,
                offset_x,
                offset_y,
                blur_radius,
                corner_radius,
                color_argb,
            } => {
                draw_drop_shadow(
                    fb,
                    fb_w,
                    fb_h,
                    *rect,
                    *offset_x,
                    *offset_y,
                    *blur_radius,
                    *corner_radius,
                    *color_argb,
                );
            }
            DrawCall::BackdropBlur {
                rect,
                corner_radius,
                passes,
                tint_argb,
                ..
            } => {
                apply_backdrop_blur_and_tint(
                    fb,
                    fb_w,
                    fb_h,
                    *rect,
                    *corner_radius,
                    *passes,
                    *tint_argb,
                );
            }
            DrawCall::FillRect { rect, color_argb } => {
                fill_rect_argb(fb, fb_w, fb_h, *rect, *color_argb);
            }
            DrawCall::FillRoundedRect {
                rect,
                corner_radius,
                color_argb,
            } => {
                fill_rounded_rect_argb(fb, fb_w, fb_h, *rect, *corner_radius, *color_argb);
            }
            DrawCall::StrokeRect {
                rect,
                thickness,
                color_argb,
            } => {
                stroke_rect_argb(fb, fb_w, fb_h, *rect, *thickness, *color_argb);
            }
            DrawCall::StrokeRoundedRect {
                rect,
                corner_radius,
                thickness,
                color_argb,
            } => {
                stroke_rounded_rect_argb(
                    fb,
                    fb_w,
                    fb_h,
                    *rect,
                    *corner_radius,
                    *thickness,
                    *color_argb,
                );
            }
            DrawCall::GlassSheen {
                rect,
                corner_radius,
                alpha,
            } => {
                draw_aero_glass_sheen(fb, fb_w, fb_h, *rect, *corner_radius, *alpha);
            }
            DrawCall::DrawIcon {
                rect, window_id, ..
            } => {
                let icon_opt = items
                    .iter()
                    .find(|i| i.window_id == *window_id)
                    .and_then(|i| i.icon_rgba);
                if let Some((icon_px, iw, ih)) = icon_opt {
                    blit_box_downsampled(fb, fb_w, fb_h, icon_px, iw, ih, *rect, 0);
                } else {
                    draw_default_app_icon(fb, fb_w, fb_h, *rect);
                }
            }
            DrawCall::DrawText {
                rect,
                text,
                font_family,
                font_pt,
                color_argb,
            } => {
                on_draw_text(fb, fb_w, fb_h, *rect, text, font_family, *font_pt, *color_argb);
            }
            DrawCall::DrawCloseButton {
                rect,
                corner_radius,
                bg_argb,
                glyph_argb,
                ..
            } => {
                if (*bg_argb >> 24) > 0 {
                    if *corner_radius > 0 {
                        fill_rounded_rect_argb(fb, fb_w, fb_h, *rect, *corner_radius, *bg_argb);
                    } else {
                        fill_rect_argb(fb, fb_w, fb_h, *rect, *bg_argb);
                    }
                }
                draw_close_x_glyph(fb, fb_w, fb_h, *rect, *glyph_argb);
            }
            DrawCall::BlitThumbnail {
                frame_rect,
                draw_rect,
                window_id,
                corner_radius,
                border_argb,
                ..
            } => {
                if let Some(item) = items.iter().find(|i| i.window_id == *window_id) {
                    // Subtle dark backing inside the thumbnail well if letterboxed.
                    if *corner_radius > 0 {
                        fill_rounded_rect_argb(fb, fb_w, fb_h, *frame_rect, *corner_radius, 0x3000_0000);
                    } else {
                        fill_rect_argb(fb, fb_w, fb_h, *frame_rect, 0x3000_0000);
                    }
                    blit_box_downsampled(
                        fb,
                        fb_w,
                        fb_h,
                        item.window_rgba,
                        item.window_w,
                        item.window_h,
                        *draw_rect,
                        *corner_radius,
                    );
                }
                if let Some(border) = border_argb {
                    if *corner_radius > 0 {
                        stroke_rounded_rect_argb(fb, fb_w, fb_h, *frame_rect, *corner_radius, 1, *border);
                    } else {
                        stroke_rect_argb(fb, fb_w, fb_h, *frame_rect, 1, *border);
                    }
                }
            }
        }
    }

    layout
}

// ============================================================================
// Pixel Blending, Rounded-Rect SDF, Blur, and Box-Area Downsampling
// ============================================================================

#[inline]
const fn argb_channels(c: u32) -> (u8, u8, u8, u8) {
    (
        ((c >> 24) & 0xFF) as u8,
        ((c >> 16) & 0xFF) as u8,
        ((c >> 8) & 0xFF) as u8,
        (c & 0xFF) as u8,
    )
}

#[inline]
const fn pack_argb(a: u8, r: u8, g: u8, b: u8) -> u32 {
    ((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

#[inline]
fn blend_pixel(dst: u32, src: u32) -> u32 {
    let (sa, sr, sg, sb) = argb_channels(src);
    if sa == 0 {
        return dst;
    }
    if sa == 255 {
        return src;
    }
    let (_, dr, dg, db) = argb_channels(dst);
    let inv = 255u32 - sa as u32;
    let r = ((sr as u32 * sa as u32 + dr as u32 * inv + 127) / 255) as u8;
    let g = ((sg as u32 * sa as u32 + dg as u32 * inv + 127) / 255) as u8;
    let b = ((sb as u32 * sa as u32 + db as u32 * inv + 127) / 255) as u8;
    pack_argb(255, r, g, b)
}

#[inline]
fn blend_at(fb: &mut [u32], fb_w: u32, fb_h: u32, x: i32, y: i32, color: u32) {
    if x < 0 || y < 0 || x >= fb_w as i32 || y >= fb_h as i32 {
        return;
    }
    let idx = (y as usize) * (fb_w as usize) + (x as usize);
    fb[idx] = blend_pixel(fb[idx], color);
}

#[inline]
fn scale_alpha(color: u32, factor: f32) -> u32 {
    let (a, r, g, b) = argb_channels(color);
    let na = ((a as f32 * factor).clamp(0.0, 255.0) + 0.5) as u8;
    pack_argb(na, r, g, b)
}

/// Signed distance to a rounded rectangle centered at `(w/2, h/2)`.
/// Negative values are inside, positive values are outside.
#[inline]
fn rounded_rect_sdf(px: f32, py: f32, w: f32, h: f32, radius: f32) -> f32 {
    let r = radius.min(w * 0.5).min(h * 0.5).max(0.0);
    let qx = (px - w * 0.5).abs() - (w * 0.5 - r);
    let qy = (py - h * 0.5).abs() - (h * 0.5 - r);
    let ox = qx.max(0.0);
    let oy = qy.max(0.0);
    let outside = sqrt_f32(ox * ox + oy * oy);
    let inside = qx.max(qy).min(0.0);
    outside + inside - r
}

/// `no_std`-compatible Newton-Raphson `f32` square root.
#[inline]
fn sqrt_f32(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    // Fast initial estimate using IEEE-754 bit manipulation.
    let mut y = f32::from_bits((x.to_bits() >> 1) + 0x1FC0_0000);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y
}

#[inline]
fn sdf_coverage(sdf: f32) -> f32 {
    (0.5 - sdf).clamp(0.0, 1.0)
}

fn fill_rect_argb(fb: &mut [u32], fb_w: u32, fb_h: u32, rect: PreviewRect, color: u32) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(fb_w as i32);
    let y1 = rect.bottom().min(fb_h as i32);
    for y in y0..y1 {
        let row = (y as usize) * (fb_w as usize);
        for x in x0..x1 {
            fb[row + x as usize] = blend_pixel(fb[row + x as usize], color);
        }
    }
}

fn fill_rounded_rect_argb(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: PreviewRect,
    radius: i32,
    color: u32,
) {
    if rect.is_empty() {
        return;
    }
    if radius <= 0 {
        fill_rect_argb(fb, fb_w, fb_h, rect, color);
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(fb_w as i32);
    let y1 = rect.bottom().min(fb_h as i32);
    let w = rect.w as f32;
    let h = rect.h as f32;
    let r = radius as f32;
    for y in y0..y1 {
        let ly = (y - rect.y) as f32 + 0.5;
        let row = (y as usize) * (fb_w as usize);
        for x in x0..x1 {
            let lx = (x - rect.x) as f32 + 0.5;
            let cov = sdf_coverage(rounded_rect_sdf(lx, ly, w, h, r));
            if cov > 0.0 {
                let c = scale_alpha(color, cov);
                fb[row + x as usize] = blend_pixel(fb[row + x as usize], c);
            }
        }
    }
}

fn stroke_rect_argb(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: PreviewRect,
    thickness: i32,
    color: u32,
) {
    if rect.is_empty() || thickness <= 0 {
        return;
    }
    let t = thickness.min(rect.w / 2).min(rect.h / 2).max(1);
    fill_rect_argb(fb, fb_w, fb_h, PreviewRect::new(rect.x, rect.y, rect.w, t), color);
    fill_rect_argb(
        fb,
        fb_w,
        fb_h,
        PreviewRect::new(rect.x, rect.bottom() - t, rect.w, t),
        color,
    );
    fill_rect_argb(
        fb,
        fb_w,
        fb_h,
        PreviewRect::new(rect.x, rect.y + t, t, (rect.h - t * 2).max(0)),
        color,
    );
    fill_rect_argb(
        fb,
        fb_w,
        fb_h,
        PreviewRect::new(rect.right() - t, rect.y + t, t, (rect.h - t * 2).max(0)),
        color,
    );
}

fn stroke_rounded_rect_argb(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: PreviewRect,
    radius: i32,
    thickness: i32,
    color: u32,
) {
    if rect.is_empty() || thickness <= 0 {
        return;
    }
    if radius <= 0 {
        stroke_rect_argb(fb, fb_w, fb_h, rect, thickness, color);
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(fb_w as i32);
    let y1 = rect.bottom().min(fb_h as i32);
    let w = rect.w as f32;
    let h = rect.h as f32;
    let r = radius as f32;
    let t = thickness as f32;
    for y in y0..y1 {
        let ly = (y - rect.y) as f32 + 0.5;
        let row = (y as usize) * (fb_w as usize);
        for x in x0..x1 {
            let lx = (x - rect.x) as f32 + 0.5;
            let sdf = rounded_rect_sdf(lx, ly, w, h, r);
            let outer_cov = sdf_coverage(sdf);
            let inner_cov = sdf_coverage(sdf + t);
            let ring = (outer_cov - inner_cov).clamp(0.0, 1.0);
            if ring > 0.0 {
                let c = scale_alpha(color, ring);
                fb[row + x as usize] = blend_pixel(fb[row + x as usize], c);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_drop_shadow(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: PreviewRect,
    offset_x: i32,
    offset_y: i32,
    blur_radius: i32,
    corner_radius: i32,
    color: u32,
) {
    if rect.is_empty() || blur_radius <= 0 {
        return;
    }
    let pad = blur_radius;
    let sx0 = (rect.x + offset_x - pad).max(0);
    let sy0 = (rect.y + offset_y - pad).max(0);
    let sx1 = (rect.right() + offset_x + pad).min(fb_w as i32);
    let sy1 = (rect.bottom() + offset_y + pad).min(fb_h as i32);

    let w = rect.w as f32;
    let h = rect.h as f32;
    let r = corner_radius as f32;
    let blur = blur_radius as f32;

    for y in sy0..sy1 {
        let ly = (y - (rect.y + offset_y)) as f32 + 0.5;
        let row = (y as usize) * (fb_w as usize);
        for x in sx0..sx1 {
            let lx = (x - (rect.x + offset_x)) as f32 + 0.5;
            let sdf = rounded_rect_sdf(lx, ly, w, h, r);
            if sdf < blur {
                let t = (1.0 - (sdf.max(0.0) / blur)).clamp(0.0, 1.0);
                // Smooth quadratic falloff for soft shadow edge.
                let falloff = t * t;
                let c = scale_alpha(color, falloff);
                fb[row + x as usize] = blend_pixel(fb[row + x as usize], c);
            }
        }
    }
}

/// 2-pass separable box blur over the existing framebuffer behind `rect`,
/// composited with `tint_argb` inside the rounded rectangle mask.
fn apply_backdrop_blur_and_tint(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: PreviewRect,
    corner_radius: i32,
    passes: u8,
    tint_argb: u32,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(fb_w as i32);
    let y1 = rect.bottom().min(fb_h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let rw = (x1 - x0) as usize;
    let rh = (y1 - y0) as usize;
    let mut buf_a = vec![0u32; rw * rh];
    let mut buf_b = vec![0u32; rw * rh];

    for y in 0..rh {
        let src_row = ((y0 as usize) + y) * (fb_w as usize) + (x0 as usize);
        buf_a[y * rw..(y + 1) * rw].copy_from_slice(&fb[src_row..src_row + rw]);
    }

    let rad = 3isize;
    for _ in 0..passes.max(1) {
        // Horizontal pass: buf_a -> buf_b
        for y in 0..rh {
            let row = y * rw;
            for x in 0..rw {
                let mut sr = 0u32;
                let mut sg = 0u32;
                let mut sb = 0u32;
                let mut cnt = 0u32;
                let k0 = (x as isize - rad).max(0) as usize;
                let k1 = (x as isize + rad).min((rw - 1) as isize) as usize;
                for kx in k0..=k1 {
                    let (_, r, g, b) = argb_channels(buf_a[row + kx]);
                    sr += r as u32;
                    sg += g as u32;
                    sb += b as u32;
                    cnt += 1;
                }
                buf_b[row + x] = pack_argb(255, (sr / cnt) as u8, (sg / cnt) as u8, (sb / cnt) as u8);
            }
        }
        // Vertical pass: buf_b -> buf_a
        for y in 0..rh {
            let k0 = (y as isize - rad).max(0) as usize;
            let k1 = (y as isize + rad).min((rh - 1) as isize) as usize;
            for x in 0..rw {
                let mut sr = 0u32;
                let mut sg = 0u32;
                let mut sb = 0u32;
                let mut cnt = 0u32;
                for ky in k0..=k1 {
                    let (_, r, g, b) = argb_channels(buf_b[ky * rw + x]);
                    sr += r as u32;
                    sg += g as u32;
                    sb += b as u32;
                    cnt += 1;
                }
                buf_a[y * rw + x] =
                    pack_argb(255, (sr / cnt) as u8, (sg / cnt) as u8, (sb / cnt) as u8);
            }
        }
    }

    let w = rect.w as f32;
    let h = rect.h as f32;
    let r = corner_radius as f32;

    for y in 0..rh {
        let py = y0 + y as i32;
        let ly = (py - rect.y) as f32 + 0.5;
        let fb_row = (py as usize) * (fb_w as usize);
        for x in 0..rw {
            let px = x0 + x as i32;
            let lx = (px - rect.x) as f32 + 0.5;
            let cov = if corner_radius > 0 {
                sdf_coverage(rounded_rect_sdf(lx, ly, w, h, r))
            } else {
                1.0
            };
            if cov > 0.0 {
                let frosted = blend_pixel(buf_a[y * rw + x], tint_argb);
                let out = if cov >= 0.999 {
                    frosted
                } else {
                    blend_pixel(fb[fb_row + px as usize], scale_alpha(frosted, cov))
                };
                fb[fb_row + px as usize] = out;
            }
        }
    }
}

/// Renders soft diagonal Aero Glass specular sheen bands inside `rect`.
fn draw_aero_glass_sheen(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: PreviewRect,
    corner_radius: i32,
    max_alpha: u8,
) {
    if rect.is_empty() || max_alpha == 0 {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(fb_w as i32);
    let y1 = rect.bottom().min(fb_h as i32);
    let w = rect.w as f32;
    let h = rect.h as f32;
    let r = corner_radius as f32;

    for y in y0..y1 {
        let ly = (y - rect.y) as f32 + 0.5;
        let row = (y as usize) * (fb_w as usize);
        // Subtle top-to-bottom vertical gloss fade + diagonal reflection stripe.
        let v_fade = (1.0 - (ly / h) * 0.65).clamp(0.0, 1.0);
        for x in x0..x1 {
            let lx = (x - rect.x) as f32 + 0.5;
            let cov = if corner_radius > 0 {
                sdf_coverage(rounded_rect_sdf(lx, ly, w, h, r))
            } else {
                1.0
            };
            if cov <= 0.0 {
                continue;
            }
            let diag = (lx * 0.7 + ly) as i32;
            let band = ((diag % 96) + 96) % 96;
            let stripe = if (12..34).contains(&band) {
                1.0f32
            } else if (44..56).contains(&band) {
                0.55f32
            } else {
                0.2f32
            };
            let a = ((max_alpha as f32) * v_fade * stripe * cov + 0.5) as u8;
            if a > 0 {
                fb[row + x as usize] = blend_pixel(fb[row + x as usize], pack_argb(a, 255, 255, 255));
            }
        }
    }
}

/// Premultiplied box-area downsampling of a live ARGB/XRGB window framebuffer
/// slice into `dst_rect`, optionally clipped to a rounded rectangle.
#[allow(clippy::too_many_arguments)]
fn blit_box_downsampled(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    src: &[u32],
    src_w: u32,
    src_h: u32,
    dst: PreviewRect,
    corner_radius: i32,
) {
    if dst.is_empty()
        || src_w == 0
        || src_h == 0
        || src.len() < (src_w as usize) * (src_h as usize)
    {
        return;
    }

    let x0 = dst.x.max(0);
    let y0 = dst.y.max(0);
    let x1 = dst.right().min(fb_w as i32);
    let y1 = dst.bottom().min(fb_h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let scale_x = src_w as f32 / dst.w as f32;
    let scale_y = src_h as f32 / dst.h as f32;
    let dw = dst.w as f32;
    let dh = dst.h as f32;
    let dr = corner_radius as f32;

    for py in y0..y1 {
        let dy = py - dst.y;
        let ly = dy as f32 + 0.5;
        let sy0 = (dy as f32 * scale_y).clamp(0.0, src_h as f32);
        let sy1 = (((dy + 1) as f32) * scale_y).clamp(sy0 + 1e-4, src_h as f32);
        let iy0 = (sy0 as u32).min(src_h - 1);
        let iy1 = ((sy1 - 1e-5).max(sy0) as u32).min(src_h - 1);

        let fb_row = (py as usize) * (fb_w as usize);

        for px in x0..x1 {
            let dx = px - dst.x;
            let lx = dx as f32 + 0.5;
            let mask_cov = if corner_radius > 0 {
                sdf_coverage(rounded_rect_sdf(lx, ly, dw, dh, dr))
            } else {
                1.0
            };
            if mask_cov <= 0.0 {
                continue;
            }

            let sx0 = (dx as f32 * scale_x).clamp(0.0, src_w as f32);
            let sx1 = (((dx + 1) as f32) * scale_x).clamp(sx0 + 1e-4, src_w as f32);
            let ix0 = (sx0 as u32).min(src_w - 1);
            let ix1 = ((sx1 - 1e-5).max(sx0) as u32).min(src_w - 1);

            let mut acc_r = 0.0f32;
            let mut acc_g = 0.0f32;
            let mut acc_b = 0.0f32;
            let mut acc_a = 0.0f32;
            let mut total_w = 0.0f32;

            for sy in iy0..=iy1 {
                let wy = ((sy + 1) as f32).min(sy1) - (sy as f32).max(sy0);
                let wy = wy.max(1e-4);
                let src_row = (sy as usize) * (src_w as usize);
                for sx in ix0..=ix1 {
                    let wx = ((sx + 1) as f32).min(sx1) - (sx as f32).max(sx0);
                    let w = wx.max(1e-4) * wy;
                    let (a_u8, r_u8, g_u8, b_u8) = argb_channels(src[src_row + sx as usize]);
                    // Treat XRGB (alpha == 0 with non-zero RGB) or opaque ARGB properly.
                    let a_norm = a_u8 as f32 / 255.0;
                    acc_r += (r_u8 as f32) * a_norm * w;
                    acc_g += (g_u8 as f32) * a_norm * w;
                    acc_b += (b_u8 as f32) * a_norm * w;
                    acc_a += a_norm * w;
                    total_w += w;
                }
            }

            if total_w > 0.0 && acc_a > 0.0 {
                let out_a = ((acc_a / total_w) * mask_cov * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
                let out_r = ((acc_r / acc_a) + 0.5).clamp(0.0, 255.0) as u8;
                let out_g = ((acc_g / acc_a) + 0.5).clamp(0.0, 255.0) as u8;
                let out_b = ((acc_b / acc_a) + 0.5).clamp(0.0, 255.0) as u8;
                fb[fb_row + px as usize] =
                    blend_pixel(fb[fb_row + px as usize], pack_argb(out_a, out_r, out_g, out_b));
            }
        }
    }
}

/// Draws a fallback 16x16 classic mini-window app icon when `icon_rgba` is `None`.
fn draw_default_app_icon(fb: &mut [u32], fb_w: u32, fb_h: u32, rect: PreviewRect) {
    if rect.is_empty() {
        return;
    }
    fill_rect_argb(fb, fb_w, fb_h, rect, 0xFFF4_F7FA);
    let title_h = (rect.h / 4).max(3);
    fill_rect_argb(
        fb,
        fb_w,
        fb_h,
        PreviewRect::new(rect.x, rect.y, rect.w, title_h),
        0xFF2B_6CB0,
    );
    stroke_rect_argb(fb, fb_w, fb_h, rect, 1, 0xFF3A_4A5C);
}

/// Draws a crisp centered `X` close glyph inside `rect`.
fn draw_close_x_glyph(fb: &mut [u32], fb_w: u32, fb_h: u32, rect: PreviewRect, color: u32) {
    if rect.is_empty() {
        return;
    }
    let cx = rect.x + rect.w / 2;
    let cy = rect.y + rect.h / 2;
    let half = ((rect.w.min(rect.h) - 10) / 2).clamp(3, 5);
    for d in -half..=half {
        blend_at(fb, fb_w, fb_h, cx + d, cy + d, color);
        blend_at(fb, fb_w, fb_h, cx + d, cy - d, color);
        // Subtle 1px horizontal thickening for crisp readability at 1x DPI.
        if d < half {
            blend_at(fb, fb_w, fb_h, cx + d + 1, cy + d, scale_alpha(color, 0.55));
            blend_at(fb, fb_w, fb_h, cx + d + 1, cy - d, scale_alpha(color, 0.55));
        }
    }
}

// ============================================================================
// Built-In 5x7 ASCII Bitmap Font (Zero External Dependencies)
// ============================================================================

fn draw_bitmap_text(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: PreviewRect,
    text: &str,
    color: u32,
) {
    if rect.is_empty() || text.is_empty() {
        return;
    }
    let max_chars = (rect.w / GLYPH_ADVANCE).max(0) as usize;
    if max_chars == 0 {
        return;
    }

    let total_chars = text.chars().count();
    let truncate = total_chars > max_chars && max_chars >= 3;
    let draw_count = if truncate {
        max_chars - 3
    } else {
        total_chars.min(max_chars)
    };

    let mut cur_x = rect.x;
    let base_y = rect.y + ((rect.h - GLYPH_H) / 2).max(0);

    for ch in text.chars().take(draw_count) {
        draw_glyph_5x7(fb, fb_w, fb_h, cur_x, base_y, ch, color);
        cur_x += GLYPH_ADVANCE;
    }
    if truncate {
        for _ in 0..3 {
            draw_glyph_5x7(fb, fb_w, fb_h, cur_x, base_y, '.', color);
            cur_x += GLYPH_ADVANCE;
        }
    }
}

fn draw_glyph_5x7(fb: &mut [u32], fb_w: u32, fb_h: u32, x: i32, y: i32, ch: char, color: u32) {
    let rows = glyph_5x7_rows(ch);
    for (ry, &bits) in rows.iter().enumerate() {
        for rx in 0..GLYPH_W {
            if (bits & (1 << (4 - rx))) != 0 {
                blend_at(fb, fb_w, fb_h, x + rx, y + ry as i32, color);
            }
        }
    }
}

fn glyph_5x7_rows(ch: char) -> [u8; 7] {
    match ch {
        ' ' => [0, 0, 0, 0, 0, 0, 0],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        'A' | 'a' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' | 'b' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' | 'c' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' | 'd' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' | 'e' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' | 'f' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' | 'g' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' | 'h' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' | 'i' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' | 'j' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
        'K' | 'k' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' | 'l' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' | 'm' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' | 'n' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' | 'o' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' | 'p' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' | 'q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' | 'r' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' | 's' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' | 't' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' | 'u' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' | 'v' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' | 'w' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' | 'x' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' | 'y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' | 'z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        _ => [0x0E, 0x11, 0x02, 0x04, 0x04, 0x00, 0x04],
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn make_solid_window(w: u32, h: u32, color: u32) -> Vec<u32> {
        vec![color; (w * h) as usize]
    }

    fn make_split_window(w: u32, h: u32, top_color: u32, bottom_color: u32) -> Vec<u32> {
        let mut px = vec![0u32; (w * h) as usize];
        for y in 0..h {
            let c = if y < h / 2 { top_color } else { bottom_color };
            for x in 0..w {
                px[(y * w + x) as usize] = c;
            }
        }
        px
    }

    #[test]
    fn all_12_editions_map_to_authentic_hover_styles() {
        assert_eq!(WindowsEdition::ALL.len(), 12);
        assert_eq!(WindowsEdition::Win31.hover_style(), TaskbarHoverStyle::None);
        assert_eq!(
            WindowsEdition::Win95.hover_style(),
            TaskbarHoverStyle::ClassicTooltip
        );
        assert_eq!(
            WindowsEdition::Win98.hover_style(),
            TaskbarHoverStyle::ClassicTooltip
        );
        assert_eq!(
            WindowsEdition::WinMe.hover_style(),
            TaskbarHoverStyle::ClassicTooltip
        );
        assert_eq!(
            WindowsEdition::WinNt4.hover_style(),
            TaskbarHoverStyle::ClassicTooltip
        );
        assert_eq!(
            WindowsEdition::Win2000.hover_style(),
            TaskbarHoverStyle::ClassicTooltip
        );
        assert_eq!(
            WindowsEdition::WinXp.hover_style(),
            TaskbarHoverStyle::XpTooltip
        );
        assert_eq!(
            WindowsEdition::WinVista.hover_style(),
            TaskbarHoverStyle::AeroThumbnail
        );
        assert_eq!(
            WindowsEdition::Win7.hover_style(),
            TaskbarHoverStyle::AeroThumbnail
        );
        assert_eq!(
            WindowsEdition::Win8.hover_style(),
            TaskbarHoverStyle::MetroThumbnail
        );
        assert_eq!(
            WindowsEdition::Win10.hover_style(),
            TaskbarHoverStyle::FluentAcrylicThumbnail
        );
        assert_eq!(
            WindowsEdition::Win11.hover_style(),
            TaskbarHoverStyle::Win11MicaThumbnail
        );
    }

    #[test]
    fn layout_clamps_inside_screen_bounds_for_left_and_right_edges() {
        let win_px = make_solid_window(400, 300, 0xFF33_6699);
        let item = ThumbnailItem {
            window_id: 1,
            title: "Untitled - Notepad",
            icon_rgba: None,
            window_rgba: &win_px,
            window_w: 400,
            window_h: 300,
            hovered: true,
            close_hovered: false,
        };

        let screen_w = 800;
        let screen_h = 600;

        for edition in WindowsEdition::ALL {
            let tb_h = edition.default_taskbar_height();
            let left_anchor = PreviewRect::new(0, screen_h - tb_h, 48, tb_h);
            let right_anchor = PreviewRect::new(screen_w - 48, screen_h - tb_h, 48, tb_h);

            for anchor in [left_anchor, right_anchor] {
                let layout =
                    compute_preview_layout(edition, anchor, screen_w, screen_h, &[item]);
                if edition == WindowsEdition::Win31 {
                    assert!(!layout.visible);
                    assert!(layout.items.is_empty());
                    continue;
                }
                assert!(layout.visible, "{} should be visible", edition.slug());
                assert!(
                    layout.outer_rect.x >= 0,
                    "{} x={} < 0",
                    edition.slug(),
                    layout.outer_rect.x
                );
                assert!(
                    layout.outer_rect.y >= 0,
                    "{} y={} < 0",
                    edition.slug(),
                    layout.outer_rect.y
                );
                assert!(
                    layout.outer_rect.right() <= screen_w,
                    "{} right={} > {}",
                    edition.slug(),
                    layout.outer_rect.right(),
                    screen_w
                );
                assert!(
                    layout.outer_rect.bottom() <= screen_h,
                    "{} bottom={} > {}",
                    edition.slug(),
                    layout.outer_rect.bottom(),
                    screen_h
                );
                assert!(
                    layout.outer_rect.bottom() <= anchor.y,
                    "{} preview should sit above taskbar anchor",
                    edition.slug()
                );
            }
        }
    }

    #[test]
    fn hit_test_detects_close_button_and_card_across_multi_window_flyout() {
        let win1 = make_solid_window(320, 240, 0xFF10_50A0);
        let win2 = make_solid_window(320, 240, 0xFFA0_3020);
        let items = [
            ThumbnailItem {
                window_id: 101,
                title: "Document 1 - WordPad",
                icon_rgba: None,
                window_rgba: &win1,
                window_w: 320,
                window_h: 240,
                hovered: false,
                close_hovered: false,
            },
            ThumbnailItem {
                window_id: 202,
                title: "Document 2 - WordPad",
                icon_rgba: None,
                window_rgba: &win2,
                window_w: 320,
                window_h: 240,
                hovered: true,
                close_hovered: true,
            },
        ];

        for edition in [
            WindowsEdition::WinVista,
            WindowsEdition::Win7,
            WindowsEdition::Win8,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ] {
            let anchor = PreviewRect::new(240, 720, 48, 48);
            let layout = compute_preview_layout(edition, anchor, 1024, 768, &items);
            assert_eq!(layout.items.len(), 2);

            // Cards must be side-by-side in one unified flyout container.
            assert!(layout.items[1].card_rect.x > layout.items[0].card_rect.right());
            assert_eq!(layout.items[0].card_rect.y, layout.items[1].card_rect.y);

            // Hit-test close buttons.
            let c1 = layout.close_rect_for(101).unwrap();
            let c2 = layout.close_rect_for(202).unwrap();
            assert_eq!(
                layout.hit_test(c1.x + c1.w / 2, c1.y + c1.h / 2),
                PreviewHit::CloseButton(101)
            );
            assert_eq!(
                layout.hit_test(c2.x + c2.w / 2, c2.y + c2.h / 2),
                PreviewHit::CloseButton(202)
            );

            // Hit-test card body (thumbnail area).
            let t1 = layout.items[0].thumb_frame_rect;
            let t2 = layout.items[1].thumb_frame_rect;
            assert_eq!(
                layout.hit_test(t1.x + t1.w / 2, t1.y + t1.h / 2),
                PreviewHit::Card(101)
            );
            assert_eq!(
                layout.hit_test(t2.x + t2.w / 2, t2.y + t2.h / 2),
                PreviewHit::Card(202)
            );

            // Outside the flyout returns None.
            assert_eq!(layout.hit_test(0, 0), PreviewHit::None);
        }
    }

    #[test]
    fn emit_draw_calls_covers_all_12_editions_with_era_specific_primitives() {
        let win_px = make_solid_window(640, 480, 0xFF22_77CC);
        let item = ThumbnailItem {
            window_id: 7,
            title: "Command Prompt",
            icon_rgba: None,
            window_rgba: &win_px,
            window_w: 640,
            window_h: 480,
            hovered: true,
            close_hovered: true,
        };

        for edition in WindowsEdition::ALL {
            let tb_h = edition.default_taskbar_height();
            let anchor = PreviewRect::new(160, 768 - tb_h, 120, tb_h);
            let calls = emit_taskbar_preview_draw_calls(edition, anchor, 1024, 768, &[item]);

            match edition.hover_style() {
                TaskbarHoverStyle::None => {
                    assert!(calls.is_empty(), "Win 3.1 has no taskbar");
                }
                TaskbarHoverStyle::ClassicTooltip => {
                    assert!(!calls.is_empty());
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::FillRect {
                            color_argb: 0xFFFF_FFE1,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::StrokeRect {
                            color_argb: 0xFF00_0000,
                            ..
                        }
                    )));
                    assert!(!calls.iter().any(|c| matches!(c, DrawCall::BlitThumbnail { .. })));
                    assert!(!calls.iter().any(|c| matches!(c, DrawCall::DropShadow { .. })));
                }
                TaskbarHoverStyle::XpTooltip => {
                    assert!(!calls.is_empty());
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::DropShadow {
                            offset_x: 2,
                            offset_y: 2,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::FillRect {
                            color_argb: 0xFFFF_FFE1,
                            ..
                        }
                    )));
                    assert!(!calls.iter().any(|c| matches!(c, DrawCall::BlitThumbnail { .. })));
                }
                TaskbarHoverStyle::AeroThumbnail => {
                    assert!(!calls.is_empty());
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::BackdropBlur {
                            corner_radius: 6,
                            passes: 2,
                            material: "AeroGlass",
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(c, DrawCall::GlassSheen { .. })));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::DrawCloseButton {
                            bg_argb: 0xFFE0_4338,
                            hovered: true,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::BlitThumbnail {
                            border_argb: Some(0xFF80_A0C0),
                            ..
                        }
                    )));
                }
                TaskbarHoverStyle::MetroThumbnail => {
                    assert!(!calls.is_empty());
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::StrokeRect {
                            color_argb: 0xFF45_4545,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::DrawCloseButton {
                            bg_argb: 0xFFE0_4343,
                            corner_radius: 0,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(c, DrawCall::BlitThumbnail { .. })));
                }
                TaskbarHoverStyle::FluentAcrylicThumbnail => {
                    assert!(!calls.is_empty());
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::BackdropBlur {
                            material: "FluentAcrylic",
                            corner_radius: 0,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::DrawCloseButton {
                            bg_argb: 0xFFE8_1123,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(c, DrawCall::BlitThumbnail { .. })));
                }
                TaskbarHoverStyle::Win11MicaThumbnail => {
                    assert!(!calls.is_empty());
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::DropShadow {
                            blur_radius: 10,
                            corner_radius: 8,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::BackdropBlur {
                            material: "Win11Mica",
                            corner_radius: 8,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::DrawCloseButton {
                            bg_argb: 0xFFC4_2B1C,
                            corner_radius: 4,
                            ..
                        }
                    )));
                    assert!(calls.iter().any(|c| matches!(
                        c,
                        DrawCall::BlitThumbnail {
                            corner_radius: 4,
                            ..
                        }
                    )));
                }
            }
        }
    }

    #[test]
    fn render_rgba32_downsamples_live_window_and_paints_all_editions() {
        let fb_w = 512u32;
        let fb_h = 320u32;
        let bg_color = 0xFF18_3048;

        // Top half bright red, bottom half bright green so we verify real downsampling.
        let win_px = make_split_window(320, 200, 0xFFE0_2020, 0xFF20_D040);
        let icon_px = make_solid_window(16, 16, 0xFFFF_D000);

        let item = ThumbnailItem {
            window_id: 42,
            title: "Explorer - C:\\Windows",
            icon_rgba: Some((&icon_px, 16, 16)),
            window_rgba: &win_px,
            window_w: 320,
            window_h: 200,
            hovered: true,
            close_hovered: true,
        };

        for edition in WindowsEdition::ALL {
            let mut fb = vec![bg_color; (fb_w * fb_h) as usize];
            let tb_h = edition.default_taskbar_height();
            let anchor = PreviewRect::new(200, fb_h as i32 - tb_h, 64, tb_h);

            let layout =
                render_taskbar_hover_preview_rgba32(&mut fb, fb_w, fb_h, edition, anchor, &[item]);

            if edition == WindowsEdition::Win31 {
                assert!(!layout.visible);
                assert!(fb.iter().all(|&p| p == bg_color));
                continue;
            }

            assert!(layout.visible);
            let changed = fb.iter().filter(|&&p| p != bg_color).count();
            assert!(
                changed > 100,
                "{} should paint visible pixels into framebuffer (changed={})",
                edition.slug(),
                changed
            );

            if edition.hover_style().has_thumbnails() {
                let td = layout.items[0].thumb_draw_rect;
                // Sample upper-center of downsampled thumbnail -> red-dominant.
                let top_x = (td.x + td.w / 2) as usize;
                let top_y = (td.y + td.h / 4) as usize;
                let (_, tr, tg, tb) = argb_channels(fb[top_y * fb_w as usize + top_x]);
                assert!(
                    tr > 180 && tr > tg + 100 && tr > tb + 100,
                    "{} top thumbnail sample should be red, got ({},{},{})",
                    edition.slug(),
                    tr,
                    tg,
                    tb
                );

                // Sample lower-center of downsampled thumbnail -> green-dominant.
                let bot_y = (td.y + (td.h * 3) / 4) as usize;
                let (_, br, bg, bb) = argb_channels(fb[bot_y * fb_w as usize + top_x]);
                assert!(
                    bg > 160 && bg > br + 100 && bg > bb + 80,
                    "{} bottom thumbnail sample should be green, got ({},{},{})",
                    edition.slug(),
                    br,
                    bg,
                    bb
                );

                // Verify custom yellow icon rendered.
                let ic = layout.items[0].icon_rect;
                let ic_px = fb[(ic.y + 8) as usize * fb_w as usize + (ic.x + 8) as usize];
                let (_, ir, ig, ib) = argb_channels(ic_px);
                assert!(
                    ir > 200 && ig > 180 && ib < 40,
                    "{} icon should be yellow, got ({},{},{})",
                    edition.slug(),
                    ir,
                    ig,
                    ib
                );
            } else {
                // Classic / XP tooltip: interior should contain #FFFFE1 cream pixels.
                let o = layout.outer_rect;
                let cream = fb[(o.y + 2) as usize * fb_w as usize + (o.x + 2) as usize];
                assert_eq!(
                    cream, 0xFFFF_FFE1,
                    "{} tooltip fill must be #FFFFE1",
                    edition.slug()
                );
            }
        }
    }

    #[test]
    fn aspect_ratio_preserved_for_tall_and_ultrawide_windows() {
        let tall = make_solid_window(200, 600, 0xFF40_80C0);
        let wide = make_solid_window(800, 200, 0xFF80_40C0);
        let items = [
            ThumbnailItem {
                window_id: 1,
                title: "Tall",
                icon_rgba: None,
                window_rgba: &tall,
                window_w: 200,
                window_h: 600,
                hovered: false,
                close_hovered: false,
            },
            ThumbnailItem {
                window_id: 2,
                title: "Wide",
                icon_rgba: None,
                window_rgba: &wide,
                window_w: 800,
                window_h: 200,
                hovered: false,
                close_hovered: false,
            },
        ];

        let layout = compute_preview_layout(
            WindowsEdition::Win7,
            PreviewRect::new(400, 728, 48, 40),
            1024,
            768,
            &items,
        );
        let d_tall = layout.items[0].thumb_draw_rect;
        let d_wide = layout.items[1].thumb_draw_rect;

        assert_eq!(d_tall.h, 120);
        assert_eq!(d_tall.w, 40);
        assert_eq!(d_wide.w, 196);
        assert_eq!(d_wide.h, 49);
    }
}
