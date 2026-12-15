#![forbid(unsafe_code)]

//! Isolated 1:1 Rust port of NT 5.1 `comctl32.dll` v6 treeview and bar controls:
//! - [`treeview`]: `SysTreeView32` (`treeview.c`, `tvmem.c`, `tvpaint.c`)
//! - [`toolbar`]: `ToolbarWindow32` (`toolbar.cpp`)
//! - [`tab`]: `SysTabControl32` (`tab.c`)
//! - [`status`]: `msctls_statusbar32` (`status.c`)

extern crate alloc;

use alloc::string::String;

pub mod status;
pub mod tab;
pub mod toolbar;
pub mod treeview;

/// Standard 96 DPI system edge metric (`SM_CXEDGE` / `g_cxEdge`).
pub const G_CX_EDGE: i32 = 2;
/// Standard 96 DPI system edge metric (`SM_CYEDGE` / `g_cyEdge`).
pub const G_CY_EDGE: i32 = 2;
/// Standard 96 DPI system border metric (`SM_CXBORDER` / `g_cxBorder`).
pub const G_CX_BORDER: i32 = 1;
/// Standard 96 DPI system border metric (`SM_CYBORDER` / `g_cyBorder`).
pub const G_CY_BORDER: i32 = 1;
/// Standard 96 DPI vertical scrollbar width (`SM_CXVSCROLL` / `g_cxVScroll`).
pub const G_CX_VSCROLL: i32 = 16;

/// Win32 virtual key codes used by common control keyboard navigation.
pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_SPACE: u32 = 0x20;
pub const VK_PRIOR: u32 = 0x21;
pub const VK_NEXT: u32 = 0x22;
pub const VK_END: u32 = 0x23;
pub const VK_HOME: u32 = 0x24;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_MULTIPLY: u32 = 0x6A;
pub const VK_ADD: u32 = 0x6B;
pub const VK_SUBTRACT: u32 = 0x6D;

/// `WM_KEYDOWN` message ID.
pub const WM_KEYDOWN: u32 = 0x0100;
/// `WM_USER` base message ID.
pub const WM_USER: u32 = 0x0400;

/// Win32 `POINT` equivalent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Win32 `RECT` equivalent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }

    pub const fn contains(&self, pt: Point) -> bool {
        pt.x >= self.left && pt.x < self.right && pt.y >= self.top && pt.y < self.bottom
    }

    pub fn inflate(&mut self, dx: i32, dy: i32) {
        self.left -= dx;
        self.right += dx;
        self.top -= dy;
        self.bottom += dy;
    }

    pub fn offset(&mut self, dx: i32, dy: i32) {
        self.left += dx;
        self.right += dx;
        self.top += dy;
        self.bottom += dy;
    }
}

/// Visual style era controlling how common controls render chrome and glyphs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisualStyleEra {
    /// Windows 95/98/2000 Classic (unthemed GDI, dotted tree lines, `[+]`/`[-]` boxes).
    Classic,
    /// Windows XP Luna (uxtheme with dotted tree lines and XP glyph boxes).
    LunaXp,
    /// Windows Vista/7 Aero (Explorer tree chevrons, glass/themed toolbars and tabs).
    AeroWin7,
    /// Windows 10/11 Fluent (chevron glyphs, flat highlight bars and tabs).
    FluentWin10_11,
}

impl VisualStyleEra {
    /// Returns true for Windows 7-11 eras that render disclosure chevrons instead
    /// of Classic/XP dotted tree lines and `[+]`/`[-]` boxes.
    pub const fn uses_chevrons(self) -> bool {
        matches!(self, Self::AeroWin7 | Self::FluentWin10_11)
    }

    /// Returns true when uxtheme visual styles are active.
    pub const fn is_themed(self) -> bool {
        !matches!(self, Self::Classic)
    }
}

/// Recorded GDI / UxTheme draw call emitted by the ported `comctl32` controls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ComctlDrawCall {
    FillRect {
        rc: Rect,
        color: u32,
    },
    DottedLine {
        x: i32,
        y: i32,
        length: i32,
        vertical: bool,
        color: u32,
    },
    TreePlusMinusBox {
        center_x: i32,
        center_y: i32,
        half_size: i32,
        is_plus: bool,
        themed: bool,
    },
    TreeChevron {
        rc: Rect,
        expanded: bool,
        hot: bool,
    },
    DrawEdge {
        rc: Rect,
        edge: u32,
        flags: u32,
    },
    DrawThemeBackground {
        class: &'static str,
        part_id: i32,
        state_id: i32,
        rc: Rect,
    },
    DrawIcon {
        rc: Rect,
        image_index: i32,
        disabled: bool,
    },
    DrawText {
        rc: Rect,
        text: String,
        color: u32,
        bold: bool,
        flags: u32,
    },
    DrawDropDownArrow {
        rc: Rect,
        disabled: bool,
    },
    DrawSizeGrip {
        rc: Rect,
        themed: bool,
    },
}

pub use status::{StatusBar32, StatusPart};
pub use tab::{SysTabControl32, TabItem, TcHitTestInfo, TcItem};
pub use toolbar::{TbButton, TbButtonData, ToolbarWindow32};
pub use treeview::{HTreeItem, SysTreeView32, TreeItemNode, TvHitTestInfo, TvInsertStruct, TvItem};

use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, TextStyle, WindowsFontSmoothingMode,
};

/// Five-era Windows scrollbar visual theme selector.
///
/// Splits the shared [`VisualStyleEra::FluentWin10_11`] into distinct Windows 10
/// flat gray bars and Windows 11 thin expanding pills so every era renders its
/// authentic chrome.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScrollbarEra {
    /// Windows 95/98/2000 Classic: 50% stipple track and 2px 3D raised bevels.
    Classic,
    /// Windows XP Luna Blue: periwinkle blue gradient thumb with 3 grip lines.
    XpLuna,
    /// Windows Vista/7 Aero: glossy split-gradient thumb with sky-blue hover glass.
    Win7Aero,
    /// Windows 10: flat gray track, flat thumb, and flat arrow buttons.
    Win10Flat,
    /// Windows 11: thin rounded pill that expands on hover with hover-revealed arrows.
    Win11Pill,
}

impl ScrollbarEra {
    /// Maps a [`VisualStyleEra`] to its default [`ScrollbarEra`].
    pub const fn from_visual_style(era: VisualStyleEra) -> Self {
        match era {
            VisualStyleEra::Classic => Self::Classic,
            VisualStyleEra::LunaXp => Self::XpLuna,
            VisualStyleEra::AeroWin7 => Self::Win7Aero,
            VisualStyleEra::FluentWin10_11 => Self::Win11Pill,
        }
    }

    /// Maps a vibeOS Windows edition ID (`0..=13`) to its native scrollbar era.
    pub const fn from_edition_id(edition_id: u32) -> Self {
        match edition_id {
            0..=5 => Self::Classic,
            6 => Self::XpLuna,
            7..=8 => Self::Win7Aero,
            9..=11 => Self::Win10Flat,
            _ => Self::Win11Pill,
        }
    }

    /// Returns the authentic font smoothing pipeline for this Windows era.
    pub const fn font_smoothing_mode(self) -> WindowsFontSmoothingMode {
        match self {
            Self::Classic => WindowsFontSmoothingMode::Aliased1Bit,
            Self::XpLuna => WindowsFontSmoothingMode::ClearTypeGdiRgb,
            Self::Win7Aero | Self::Win10Flat | Self::Win11Pill => {
                WindowsFontSmoothingMode::DirectWriteClearType
            }
        }
    }

    /// Returns the default UI typography metrics for this Windows era.
    pub const fn default_text_style(self, bold: bool) -> TextStyle {
        let size_px = match self {
            Self::Classic | Self::XpLuna => 11.0,
            Self::Win7Aero | Self::Win10Flat | Self::Win11Pill => 12.0,
        };
        TextStyle::new(size_px, bold, false, false)
    }

    /// Returns exact 96 DPI scrollbar metrics for this era.
    pub const fn metrics(self) -> ScrollbarMetrics {
        match self {
            Self::Classic => ScrollbarMetrics {
                bar_thickness: G_CX_VSCROLL,
                arrow_length: G_CX_VSCROLL,
                min_thumb_length: 16,
                collapsed_pill_thickness: G_CX_VSCROLL,
                expanded_pill_thickness: G_CX_VSCROLL,
            },
            Self::XpLuna | Self::Win7Aero => ScrollbarMetrics {
                bar_thickness: 17,
                arrow_length: 17,
                min_thumb_length: 17,
                collapsed_pill_thickness: 17,
                expanded_pill_thickness: 17,
            },
            Self::Win10Flat => ScrollbarMetrics {
                bar_thickness: 17,
                arrow_length: 17,
                min_thumb_length: 17,
                collapsed_pill_thickness: 17,
                expanded_pill_thickness: 17,
            },
            Self::Win11Pill => ScrollbarMetrics {
                bar_thickness: 12,
                arrow_length: 12,
                min_thumb_length: 24,
                collapsed_pill_thickness: 2,
                expanded_pill_thickness: 6,
            },
        }
    }

    /// Returns DPI-scaled scrollbar metrics for this era (`dpi` in e.g. 96, 120, 144, 192).
    pub const fn metrics_for_dpi(self, dpi: u32) -> ScrollbarMetrics {
        self.metrics().scaled_for_dpi(dpi)
    }
}

/// Scales a 96 DPI pixel metric to `dpi` using Win32 `MulDiv(px, dpi, 96)` rounding.
#[inline]
pub const fn scale_scrollbar_px_for_dpi(px_96: i32, dpi: u32) -> i32 {
    let eff_dpi = if dpi == 0 { 96 } else { dpi } as i64;
    let scaled = (px_96 as i64 * eff_dpi + 48) / 96;
    if px_96 > 0 && scaled < 1 {
        1
    } else {
        scaled as i32
    }
}

/// Exact 96 DPI scrollbar metrics for a [`ScrollbarEra`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScrollbarMetrics {
    pub bar_thickness: i32,
    pub arrow_length: i32,
    pub min_thumb_length: i32,
    pub collapsed_pill_thickness: i32,
    pub expanded_pill_thickness: i32,
}

impl ScrollbarMetrics {
    /// Scales all scrollbar metrics from 96 DPI to `dpi` (`96/120/144/192`).
    pub const fn scaled_for_dpi(self, dpi: u32) -> Self {
        if dpi == 0 || dpi == 96 {
            return self;
        }
        Self {
            bar_thickness: scale_scrollbar_px_for_dpi(self.bar_thickness, dpi),
            arrow_length: scale_scrollbar_px_for_dpi(self.arrow_length, dpi),
            min_thumb_length: scale_scrollbar_px_for_dpi(self.min_thumb_length, dpi),
            collapsed_pill_thickness: scale_scrollbar_px_for_dpi(self.collapsed_pill_thickness, dpi),
            expanded_pill_thickness: scale_scrollbar_px_for_dpi(self.expanded_pill_thickness, dpi),
        }
    }
}

/// Scrollbar orientation (`SB_VERT` / `SB_HORZ`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScrollbarOrientation {
    Vertical,
    Horizontal,
}

/// Interactive visual state for a scrollbar part.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScrollbarPartState {
    Normal,
    Hot,
    Pressed,
    Disabled,
}

/// Scrollbar hit-test region matching Win32 `SB_*` tracking parts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum ScrollbarHitPart {
    #[default]
    None,
    LineUpOrLeft,
    PageUpOrLeft,
    Thumb,
    PageDownOrRight,
    LineDownOrRight,
}

/// Authentic per-era scrollbar color table in `[R, G, B, A]` format.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScrollbarPalette {
    pub track_start: [u8; 4],
    pub track_end: [u8; 4],
    pub track_border: [u8; 4],
    pub thumb_top: [u8; 4],
    pub thumb_mid_hi: [u8; 4],
    pub thumb_mid_lo: [u8; 4],
    pub thumb_bottom: [u8; 4],
    pub thumb_border: [u8; 4],
    pub thumb_inner_hi: [u8; 4],
    pub thumb_grip_light: [u8; 4],
    pub thumb_grip_dark: [u8; 4],
    pub arrow_bg_top: [u8; 4],
    pub arrow_bg_bottom: [u8; 4],
    pub arrow_border: [u8; 4],
    pub arrow_glyph: [u8; 4],
    pub arrow_glyph_disabled_hi: [u8; 4],
    pub bevel_hi_outer: [u8; 4],
    pub bevel_hi_inner: [u8; 4],
    pub bevel_lo_inner: [u8; 4],
    pub bevel_lo_outer: [u8; 4],
}

impl ScrollbarPalette {
    /// Returns the authentic Windows color palette for `era`, `state`, and `dark_mode`.
    pub const fn for_era(era: ScrollbarEra, state: ScrollbarPartState, dark_mode: bool) -> Self {
        match era {
            ScrollbarEra::Classic => {
                let face = [0xD4, 0xD0, 0xC8, 0xFF];
                let glyph = match state {
                    ScrollbarPartState::Disabled => [0x80, 0x80, 0x80, 0xFF],
                    _ => [0x00, 0x00, 0x00, 0xFF],
                };
                Self {
                    track_start: face,
                    track_end: [0xFF, 0xFF, 0xFF, 0xFF],
                    track_border: [0x80, 0x80, 0x80, 0xFF],
                    thumb_top: face,
                    thumb_mid_hi: face,
                    thumb_mid_lo: face,
                    thumb_bottom: face,
                    thumb_border: [0x40, 0x40, 0x40, 0xFF],
                    thumb_inner_hi: [0xFF, 0xFF, 0xFF, 0xFF],
                    thumb_grip_light: face,
                    thumb_grip_dark: face,
                    arrow_bg_top: face,
                    arrow_bg_bottom: face,
                    arrow_border: [0x40, 0x40, 0x40, 0xFF],
                    arrow_glyph: glyph,
                    arrow_glyph_disabled_hi: [0xFF, 0xFF, 0xFF, 0xFF],
                    bevel_hi_outer: [0xFF, 0xFF, 0xFF, 0xFF],
                    bevel_hi_inner: [0xDF, 0xDF, 0xDF, 0xFF],
                    bevel_lo_inner: [0x80, 0x80, 0x80, 0xFF],
                    bevel_lo_outer: [0x40, 0x40, 0x40, 0xFF],
                }
            }
            ScrollbarEra::XpLuna => {
                let (t_top, t_mid_hi, t_mid_lo, t_bot, border, glyph) = match state {
                    ScrollbarPartState::Normal => (
                        [0xC8, 0xDC, 0xFB, 0xFF],
                        [0xB5, 0xCF, 0xF8, 0xFF],
                        [0xA6, 0xC4, 0xF5, 0xFF],
                        [0x95, 0xB8, 0xF2, 0xFF],
                        [0x7F, 0x9D, 0xB9, 0xFF],
                        [0x4D, 0x61, 0x85, 0xFF],
                    ),
                    ScrollbarPartState::Hot => (
                        [0xDC, 0xEB, 0xFE, 0xFF],
                        [0xCA, 0xDF, 0xFC, 0xFF],
                        [0xBA, 0xD4, 0xFA, 0xFF],
                        [0xA8, 0xC8, 0xF8, 0xFF],
                        [0x6A, 0x91, 0xC6, 0xFF],
                        [0x2F, 0x4C, 0x7A, 0xFF],
                    ),
                    ScrollbarPartState::Pressed => (
                        [0x9C, 0xBD, 0xF5, 0xFF],
                        [0x8C, 0xB1, 0xF0, 0xFF],
                        [0x7E, 0xA6, 0xEC, 0xFF],
                        [0x6F, 0x9A, 0xE6, 0xFF],
                        [0x56, 0x7B, 0xB4, 0xFF],
                        [0x23, 0x3D, 0x68, 0xFF],
                    ),
                    ScrollbarPartState::Disabled => (
                        [0xEC, 0xEA, 0xE2, 0xFF],
                        [0xE6, 0xE4, 0xDC, 0xFF],
                        [0xE0, 0xDE, 0xD6, 0xFF],
                        [0xDA, 0xD8, 0xD0, 0xFF],
                        [0xC4, 0xC2, 0xBA, 0xFF],
                        [0xA0, 0xA0, 0xA0, 0xFF],
                    ),
                };
                Self {
                    track_start: [0xF7, 0xF7, 0xF3, 0xFF],
                    track_end: [0xEE, 0xEE, 0xE6, 0xFF],
                    track_border: [0xDC, 0xDC, 0xD4, 0xFF],
                    thumb_top: t_top,
                    thumb_mid_hi: t_mid_hi,
                    thumb_mid_lo: t_mid_lo,
                    thumb_bottom: t_bot,
                    thumb_border: border,
                    thumb_inner_hi: [0xF2, 0xF7, 0xFF, 0xFF],
                    thumb_grip_light: [0xEE, 0xF4, 0xFE, 0xFF],
                    thumb_grip_dark: [0x6B, 0x8A, 0xC4, 0xFF],
                    arrow_bg_top: t_top,
                    arrow_bg_bottom: t_bot,
                    arrow_border: border,
                    arrow_glyph: glyph,
                    arrow_glyph_disabled_hi: [0xFF, 0xFF, 0xFF, 0xFF],
                    bevel_hi_outer: [0xFF, 0xFF, 0xFF, 0xFF],
                    bevel_hi_inner: [0xEE, 0xF4, 0xFE, 0xFF],
                    bevel_lo_inner: [0x8C, 0xA8, 0xD8, 0xFF],
                    bevel_lo_outer: border,
                }
            }
            ScrollbarEra::Win7Aero => {
                let (t_top, t_mid_hi, t_mid_lo, t_bot, border, glyph) = match state {
                    ScrollbarPartState::Normal => (
                        [0xF3, 0xF3, 0xF3, 0xFF],
                        [0xE6, 0xE6, 0xE6, 0xFF],
                        [0xD6, 0xD6, 0xD6, 0xFF],
                        [0xCE, 0xCE, 0xCE, 0xFF],
                        [0x97, 0x97, 0x97, 0xFF],
                        [0x5A, 0x5A, 0x5A, 0xFF],
                    ),
                    ScrollbarPartState::Hot => (
                        [0xE6, 0xF4, 0xFC, 0xFF],
                        [0xCB, 0xE9, 0xFA, 0xFF],
                        [0xA7, 0xD9, 0xF5, 0xFF],
                        [0x8E, 0xCB, 0xF0, 0xFF],
                        [0x3C, 0x7F, 0xB1, 0xFF],
                        [0x1C, 0x51, 0x80, 0xFF],
                    ),
                    ScrollbarPartState::Pressed => (
                        [0xCE, 0xEC, 0xFA, 0xFF],
                        [0x94, 0xCE, 0xEE, 0xFF],
                        [0x68, 0xB3, 0xDB, 0xFF],
                        [0x55, 0xA3, 0xD1, 0xFF],
                        [0x18, 0x59, 0x8A, 0xFF],
                        [0x0F, 0x35, 0x54, 0xFF],
                    ),
                    ScrollbarPartState::Disabled => (
                        [0xF4, 0xF4, 0xF4, 0xFF],
                        [0xEE, 0xEE, 0xEE, 0xFF],
                        [0xE8, 0xE8, 0xE8, 0xFF],
                        [0xE4, 0xE4, 0xE4, 0xFF],
                        [0xC8, 0xC8, 0xC8, 0xFF],
                        [0xB0, 0xB0, 0xB0, 0xFF],
                    ),
                };
                Self {
                    track_start: [0xF1, 0xF1, 0xF1, 0xFF],
                    track_end: [0xED, 0xED, 0xED, 0xFF],
                    track_border: [0xD9, 0xD9, 0xD9, 0xFF],
                    thumb_top: t_top,
                    thumb_mid_hi: t_mid_hi,
                    thumb_mid_lo: t_mid_lo,
                    thumb_bottom: t_bot,
                    thumb_border: border,
                    thumb_inner_hi: [0xFF, 0xFF, 0xFF, 0xCC],
                    thumb_grip_light: [0xFA, 0xFD, 0xFF, 0xFF],
                    thumb_grip_dark: [0x78, 0x8B, 0x9C, 0xFF],
                    arrow_bg_top: t_top,
                    arrow_bg_bottom: t_bot,
                    arrow_border: border,
                    arrow_glyph: glyph,
                    arrow_glyph_disabled_hi: [0xFF, 0xFF, 0xFF, 0xFF],
                    bevel_hi_outer: [0xFF, 0xFF, 0xFF, 0xFF],
                    bevel_hi_inner: [0xF0, 0xF0, 0xF0, 0xFF],
                    bevel_lo_inner: [0xB4, 0xB4, 0xB4, 0xFF],
                    bevel_lo_outer: border,
                }
            }
            ScrollbarEra::Win10Flat => {
                if dark_mode {
                    let (thumb, arrow_bg, glyph) = match state {
                        ScrollbarPartState::Normal => (
                            [0x4D, 0x4D, 0x4D, 0xFF],
                            [0x17, 0x17, 0x17, 0xFF],
                            [0x99, 0x99, 0x99, 0xFF],
                        ),
                        ScrollbarPartState::Hot => (
                            [0x7A, 0x7A, 0x7A, 0xFF],
                            [0x33, 0x33, 0x33, 0xFF],
                            [0xFF, 0xFF, 0xFF, 0xFF],
                        ),
                        ScrollbarPartState::Pressed => (
                            [0xA6, 0xA6, 0xA6, 0xFF],
                            [0x66, 0x66, 0x66, 0xFF],
                            [0x17, 0x17, 0x17, 0xFF],
                        ),
                        ScrollbarPartState::Disabled => (
                            [0x33, 0x33, 0x33, 0xFF],
                            [0x17, 0x17, 0x17, 0xFF],
                            [0x55, 0x55, 0x55, 0xFF],
                        ),
                    };
                    Self {
                        track_start: [0x17, 0x17, 0x17, 0xFF],
                        track_end: [0x17, 0x17, 0x17, 0xFF],
                        track_border: [0x2A, 0x2A, 0x2A, 0xFF],
                        thumb_top: thumb,
                        thumb_mid_hi: thumb,
                        thumb_mid_lo: thumb,
                        thumb_bottom: thumb,
                        thumb_border: thumb,
                        thumb_inner_hi: thumb,
                        thumb_grip_light: thumb,
                        thumb_grip_dark: thumb,
                        arrow_bg_top: arrow_bg,
                        arrow_bg_bottom: arrow_bg,
                        arrow_border: arrow_bg,
                        arrow_glyph: glyph,
                        arrow_glyph_disabled_hi: arrow_bg,
                        bevel_hi_outer: thumb,
                        bevel_hi_inner: thumb,
                        bevel_lo_inner: thumb,
                        bevel_lo_outer: thumb,
                    }
                } else {
                    let (thumb, arrow_bg, glyph) = match state {
                        ScrollbarPartState::Normal => (
                            [0xCD, 0xCD, 0xCD, 0xFF],
                            [0xF0, 0xF0, 0xF0, 0xFF],
                            [0x60, 0x60, 0x60, 0xFF],
                        ),
                        ScrollbarPartState::Hot => (
                            [0xA6, 0xA6, 0xA6, 0xFF],
                            [0xDA, 0xDA, 0xDA, 0xFF],
                            [0x00, 0x00, 0x00, 0xFF],
                        ),
                        ScrollbarPartState::Pressed => (
                            [0x60, 0x60, 0x60, 0xFF],
                            [0x60, 0x60, 0x60, 0xFF],
                            [0xFF, 0xFF, 0xFF, 0xFF],
                        ),
                        ScrollbarPartState::Disabled => (
                            [0xE0, 0xE0, 0xE0, 0xFF],
                            [0xF0, 0xF0, 0xF0, 0xFF],
                            [0xB0, 0xB0, 0xB0, 0xFF],
                        ),
                    };
                    Self {
                        track_start: [0xF0, 0xF0, 0xF0, 0xFF],
                        track_end: [0xF0, 0xF0, 0xF0, 0xFF],
                        track_border: [0xE4, 0xE4, 0xE4, 0xFF],
                        thumb_top: thumb,
                        thumb_mid_hi: thumb,
                        thumb_mid_lo: thumb,
                        thumb_bottom: thumb,
                        thumb_border: thumb,
                        thumb_inner_hi: thumb,
                        thumb_grip_light: thumb,
                        thumb_grip_dark: thumb,
                        arrow_bg_top: arrow_bg,
                        arrow_bg_bottom: arrow_bg,
                        arrow_border: arrow_bg,
                        arrow_glyph: glyph,
                        arrow_glyph_disabled_hi: arrow_bg,
                        bevel_hi_outer: thumb,
                        bevel_hi_inner: thumb,
                        bevel_lo_inner: thumb,
                        bevel_lo_outer: thumb,
                    }
                }
            }
            ScrollbarEra::Win11Pill => {
                if dark_mode {
                    let (thumb, glyph) = match state {
                        ScrollbarPartState::Normal => {
                            ([0x9F, 0x9F, 0x9F, 0xCC], [0xC4, 0xC4, 0xC4, 0xFF])
                        }
                        ScrollbarPartState::Hot => {
                            ([0xC8, 0xC8, 0xC8, 0xF2], [0xF3, 0xF3, 0xF3, 0xFF])
                        }
                        ScrollbarPartState::Pressed => {
                            ([0xDF, 0xDF, 0xDF, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
                        }
                        ScrollbarPartState::Disabled => {
                            ([0x66, 0x66, 0x66, 0x80], [0x66, 0x66, 0x66, 0x99])
                        }
                    };
                    Self {
                        track_start: [0x2C, 0x2C, 0x2C, 0xE6],
                        track_end: [0x2C, 0x2C, 0x2C, 0xE6],
                        track_border: [0x3D, 0x3D, 0x3D, 0xFF],
                        thumb_top: thumb,
                        thumb_mid_hi: thumb,
                        thumb_mid_lo: thumb,
                        thumb_bottom: thumb,
                        thumb_border: thumb,
                        thumb_inner_hi: thumb,
                        thumb_grip_light: thumb,
                        thumb_grip_dark: thumb,
                        arrow_bg_top: [0x2C, 0x2C, 0x2C, 0x00],
                        arrow_bg_bottom: [0x2C, 0x2C, 0x2C, 0x00],
                        arrow_border: [0x3D, 0x3D, 0x3D, 0x00],
                        arrow_glyph: glyph,
                        arrow_glyph_disabled_hi: [0x00, 0x00, 0x00, 0x00],
                        bevel_hi_outer: thumb,
                        bevel_hi_inner: thumb,
                        bevel_lo_inner: thumb,
                        bevel_lo_outer: thumb,
                    }
                } else {
                    let (thumb, glyph) = match state {
                        ScrollbarPartState::Normal => {
                            ([0x8A, 0x8A, 0x8A, 0xCC], [0x60, 0x60, 0x60, 0xFF])
                        }
                        ScrollbarPartState::Hot => {
                            ([0x60, 0x60, 0x60, 0xEB], [0x3A, 0x3A, 0x3A, 0xFF])
                        }
                        ScrollbarPartState::Pressed => {
                            ([0x45, 0x45, 0x45, 0xFF], [0x1A, 0x1A, 0x1A, 0xFF])
                        }
                        ScrollbarPartState::Disabled => {
                            ([0xB4, 0xB4, 0xB4, 0x80], [0xA8, 0xA8, 0xA8, 0x99])
                        }
                    };
                    Self {
                        track_start: [0xF9, 0xF9, 0xF9, 0xEB],
                        track_end: [0xF9, 0xF9, 0xF9, 0xEB],
                        track_border: [0xE5, 0xE5, 0xE5, 0xFF],
                        thumb_top: thumb,
                        thumb_mid_hi: thumb,
                        thumb_mid_lo: thumb,
                        thumb_bottom: thumb,
                        thumb_border: thumb,
                        thumb_inner_hi: thumb,
                        thumb_grip_light: thumb,
                        thumb_grip_dark: thumb,
                        arrow_bg_top: [0xF9, 0xF9, 0xF9, 0x00],
                        arrow_bg_bottom: [0xF9, 0xF9, 0xF9, 0x00],
                        arrow_border: [0xE5, 0xE5, 0xE5, 0x00],
                        arrow_glyph: glyph,
                        arrow_glyph_disabled_hi: [0x00, 0x00, 0x00, 0x00],
                        bevel_hi_outer: thumb,
                        bevel_hi_inner: thumb,
                        bevel_lo_inner: thumb,
                        bevel_lo_outer: thumb,
                    }
                }
            }
        }
    }
}

/// Complete scrollbar model matching Win32 `SCROLLINFO` plus interactive hover/drag state.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollbarState {
    pub orientation: ScrollbarOrientation,
    pub era: ScrollbarEra,
    pub rect: Rect,
    pub min: i32,
    pub max: i32,
    pub page: u32,
    pub pos: i32,
    pub hovered_part: ScrollbarHitPart,
    pub pressed_part: ScrollbarHitPart,
    /// True when the pointer is anywhere over the scrollbar (drives Win11 pill expansion).
    pub track_hovered: bool,
    /// Animation progress in `[0.0, 1.0]` for Win11 thin-pill to expanded-pill hover morph.
    pub hover_expand_t: f32,
    pub enabled: bool,
    pub dark_mode: bool,
}

/// Computed pixel-exact scrollbar geometry (`CalcTrack` / `SCROLLBARINFO`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollbarLayout {
    pub bar_rect: Rect,
    pub arrow_start: Rect,
    pub arrow_end: Rect,
    pub track_rect: Rect,
    pub thumb_rect: Rect,
    /// Effective cross-axis pill thickness (for Win11: 2px resting up to 6px expanded).
    pub pill_thickness: i32,
    /// Corner radius of the rendered pill or thumb in pixels.
    pub pill_radius: f32,
    /// Whether Win11 hover arrows and pill track backdrop are visible.
    pub show_arrows: bool,
}

impl ScrollbarState {
    /// Creates a new enabled scrollbar with standard defaults.
    pub const fn new(
        orientation: ScrollbarOrientation,
        era: ScrollbarEra,
        rect: Rect,
        min: i32,
        max: i32,
        page: u32,
        pos: i32,
    ) -> Self {
        Self {
            orientation,
            era,
            rect,
            min,
            max,
            page,
            pos,
            hovered_part: ScrollbarHitPart::None,
            pressed_part: ScrollbarHitPart::None,
            track_hovered: false,
            hover_expand_t: 0.0,
            enabled: true,
            dark_mode: false,
        }
    }

    /// Returns the effective Win11 expansion factor in `[0.0, 1.0]`.
    pub fn effective_expand_t(&self) -> f32 {
        if self.era != ScrollbarEra::Win11Pill {
            return 1.0;
        }
        let target = if self.track_hovered
            || self.hovered_part != ScrollbarHitPart::None
            || self.pressed_part != ScrollbarHitPart::None
        {
            1.0
        } else {
            0.0
        };
        let t = self.hover_expand_t.clamp(0.0, 1.0);
        if target > t {
            target
        } else {
            t
        }
    }

    /// Returns the clamped scroll position within `[min, max_pos]`.
    pub fn clamped_pos(&self) -> i32 {
        let range = (self.max - self.min).max(0);
        let page = (self.page as i32).max(1);
        let max_pos = self.min + (range - page + 1).max(0);
        self.pos.clamp(self.min, max_pos)
    }

    /// Computes exact arrow, track, and thumb rectangles for the current era and state at 96 DPI.
    pub fn compute_layout(&self) -> ScrollbarLayout {
        self.compute_layout_for_dpi(96)
    }

    /// Computes exact arrow, track, and thumb rectangles scaled to `dpi` (`96/120/144/192`).
    pub fn compute_layout_for_dpi(&self, dpi: u32) -> ScrollbarLayout {
        let metrics = self.era.metrics_for_dpi(dpi);
        let bar = self.rect;
        let (length, cross) = match self.orientation {
            ScrollbarOrientation::Vertical => (bar.height().max(0), bar.width().max(0)),
            ScrollbarOrientation::Horizontal => (bar.width().max(0), bar.height().max(0)),
        };

        let expand_t = self.effective_expand_t();
        let show_arrows = match self.era {
            ScrollbarEra::Win11Pill => expand_t > 0.25 && length >= metrics.arrow_length * 2 + 12,
            _ => length >= 4,
        };

        let arrow_len = if show_arrows {
            metrics.arrow_length.min(length / 2)
        } else if self.era == ScrollbarEra::Win11Pill {
            // Reserve 2px (scaled) end padding when collapsed so the thin pill floats cleanly.
            scale_scrollbar_px_for_dpi(2, dpi).min(length / 2)
        } else {
            0
        };

        let (arrow_start, arrow_end, track_rect) = match self.orientation {
            ScrollbarOrientation::Vertical => {
                let start = if show_arrows {
                    Rect::new(bar.left, bar.top, bar.right, bar.top + arrow_len)
                } else {
                    Rect::new(bar.left, bar.top, bar.right, bar.top)
                };
                let end = if show_arrows {
                    Rect::new(bar.left, bar.bottom - arrow_len, bar.right, bar.bottom)
                } else {
                    Rect::new(bar.left, bar.bottom, bar.right, bar.bottom)
                };
                let track = Rect::new(
                    bar.left,
                    bar.top + arrow_len,
                    bar.right,
                    (bar.bottom - arrow_len).max(bar.top + arrow_len),
                );
                (start, end, track)
            }
            ScrollbarOrientation::Horizontal => {
                let start = if show_arrows {
                    Rect::new(bar.left, bar.top, bar.left + arrow_len, bar.bottom)
                } else {
                    Rect::new(bar.left, bar.top, bar.left, bar.bottom)
                };
                let end = if show_arrows {
                    Rect::new(bar.right - arrow_len, bar.top, bar.right, bar.bottom)
                } else {
                    Rect::new(bar.right, bar.top, bar.right, bar.bottom)
                };
                let track = Rect::new(
                    bar.left + arrow_len,
                    bar.top,
                    (bar.right - arrow_len).max(bar.left + arrow_len),
                    bar.bottom,
                );
                (start, end, track)
            }
        };

        let track_len = match self.orientation {
            ScrollbarOrientation::Vertical => track_rect.height().max(0),
            ScrollbarOrientation::Horizontal => track_rect.width().max(0),
        };

        let total_span = ((self.max - self.min).max(0) + 1) as i64;
        let page = (self.page as i64).clamp(1, total_span);
        let scrollable = (total_span - page).max(0);

        let thumb_len = if track_len <= 0 || !self.enabled {
            0
        } else if scrollable == 0 {
            track_len
        } else {
            let proportional = ((track_len as i64 * page) / total_span) as i32;
            proportional.clamp(metrics.min_thumb_length.min(track_len), track_len)
        };

        let travel = (track_len - thumb_len).max(0);
        let clamped_pos = self.clamped_pos();
        let thumb_offset = if scrollable > 0 && travel > 0 {
            (((clamped_pos - self.min) as i64 * travel as i64) / scrollable) as i32
        } else {
            0
        };

        let pill_thickness = if self.era == ScrollbarEra::Win11Pill {
            let collapsed = metrics.collapsed_pill_thickness.min(cross.max(1)) as f32;
            let expanded = metrics.expanded_pill_thickness.min(cross.max(1)) as f32;
            (collapsed + (expanded - collapsed) * expand_t).round() as i32
        } else {
            cross
        };

        let pill_radius = match self.era {
            ScrollbarEra::Win11Pill => (pill_thickness as f32 * 0.5).max(1.0),
            ScrollbarEra::XpLuna | ScrollbarEra::Win7Aero => 2.0,
            ScrollbarEra::Classic | ScrollbarEra::Win10Flat => 0.0,
        };

        let thumb_rect = if thumb_len <= 0 {
            Rect::new(track_rect.left, track_rect.top, track_rect.left, track_rect.top)
        } else {
            match self.orientation {
                ScrollbarOrientation::Vertical => {
                    let top = track_rect.top + thumb_offset;
                    let bottom = top + thumb_len;
                    if self.era == ScrollbarEra::Win11Pill {
                        // Align thin pill near the right edge, centering symmetrically as it expands.
                        let margin_right = ((cross - pill_thickness) / 2).max(1);
                        let right = (bar.right - margin_right).max(bar.left + pill_thickness);
                        let left = (right - pill_thickness).max(bar.left);
                        Rect::new(left, top, right, bottom)
                    } else if self.era == ScrollbarEra::Win10Flat {
                        let inset = if cross >= 6 { 1 } else { 0 };
                        Rect::new(bar.left + inset, top, bar.right - inset, bottom)
                    } else {
                        Rect::new(bar.left, top, bar.right, bottom)
                    }
                }
                ScrollbarOrientation::Horizontal => {
                    let left = track_rect.left + thumb_offset;
                    let right = left + thumb_len;
                    if self.era == ScrollbarEra::Win11Pill {
                        let margin_bottom = ((cross - pill_thickness) / 2).max(1);
                        let bottom = (bar.bottom - margin_bottom).max(bar.top + pill_thickness);
                        let top = (bottom - pill_thickness).max(bar.top);
                        Rect::new(left, top, right, bottom)
                    } else if self.era == ScrollbarEra::Win10Flat {
                        let inset = if cross >= 6 { 1 } else { 0 };
                        Rect::new(left, bar.top + inset, right, bar.bottom - inset)
                    } else {
                        Rect::new(left, bar.top, right, bar.bottom)
                    }
                }
            }
        };

        ScrollbarLayout {
            bar_rect: bar,
            arrow_start,
            arrow_end,
            track_rect,
            thumb_rect,
            pill_thickness,
            pill_radius,
            show_arrows,
        }
    }

    /// Hit-tests `pt` against the computed scrollbar layout.
    pub fn hit_test(&self, pt: Point) -> ScrollbarHitPart {
        if !self.enabled || !self.rect.contains(pt) {
            return ScrollbarHitPart::None;
        }
        let layout = self.compute_layout();
        if layout.show_arrows && layout.arrow_start.contains(pt) {
            return ScrollbarHitPart::LineUpOrLeft;
        }
        if layout.show_arrows && layout.arrow_end.contains(pt) {
            return ScrollbarHitPart::LineDownOrRight;
        }
        // For Win11 pills, treat the full bar cross-section alongside the thumb as the thumb hit target.
        let thumb_hit = match self.orientation {
            ScrollbarOrientation::Vertical => Rect::new(
                self.rect.left,
                layout.thumb_rect.top,
                self.rect.right,
                layout.thumb_rect.bottom,
            ),
            ScrollbarOrientation::Horizontal => Rect::new(
                layout.thumb_rect.left,
                self.rect.top,
                layout.thumb_rect.right,
                self.rect.bottom,
            ),
        };
        if thumb_hit.contains(pt) {
            return ScrollbarHitPart::Thumb;
        }
        match self.orientation {
            ScrollbarOrientation::Vertical => {
                if pt.y < layout.thumb_rect.top {
                    ScrollbarHitPart::PageUpOrLeft
                } else {
                    ScrollbarHitPart::PageDownOrRight
                }
            }
            ScrollbarOrientation::Horizontal => {
                if pt.x < layout.thumb_rect.left {
                    ScrollbarHitPart::PageUpOrLeft
                } else {
                    ScrollbarHitPart::PageDownOrRight
                }
            }
        }
    }

    /// Converts a dragged thumb leading-edge coordinate into the corresponding scroll position.
    pub fn pos_from_thumb_coord(&self, thumb_start_coord: i32) -> i32 {
        let layout = self.compute_layout();
        let (track_start, track_len, thumb_len) = match self.orientation {
            ScrollbarOrientation::Vertical => (
                layout.track_rect.top,
                layout.track_rect.height().max(0),
                layout.thumb_rect.height().max(0),
            ),
            ScrollbarOrientation::Horizontal => (
                layout.track_rect.left,
                layout.track_rect.width().max(0),
                layout.thumb_rect.width().max(0),
            ),
        };
        let travel = (track_len - thumb_len).max(0);
        let total_span = ((self.max - self.min).max(0) + 1) as i64;
        let page = (self.page as i64).clamp(1, total_span);
        let scrollable = (total_span - page).max(0);
        if travel <= 0 || scrollable <= 0 {
            return self.min;
        }
        let offset = (thumb_start_coord - track_start).clamp(0, travel) as i64;
        let mapped = self.min + ((offset * scrollable + (travel as i64 / 2)) / travel as i64) as i32;
        mapped.clamp(self.min, self.min + scrollable as i32)
    }

    fn part_state(&self, part: ScrollbarHitPart) -> ScrollbarPartState {
        if !self.enabled {
            return ScrollbarPartState::Disabled;
        }
        if self.pressed_part == part {
            ScrollbarPartState::Pressed
        } else if self.hovered_part == part {
            ScrollbarPartState::Hot
        } else {
            ScrollbarPartState::Normal
        }
    }
}

#[inline]
fn blend_pixel_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    x: i32,
    y: i32,
    rgba: [u8; 4],
) {
    if x < 0 || y < 0 || rgba[3] == 0 {
        return;
    }
    let ux = x as usize;
    let uy = y as usize;
    if ux >= stride_px || uy >= fb_height {
        return;
    }
    let idx = (uy * stride_px + ux) * 4;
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
    let a = rgba[3] as u32;
    let inv = 255 - a;
    buf[idx] = ((rgba[0] as u32 * a + buf[idx] as u32 * inv + 127) / 255) as u8;
    buf[idx + 1] = ((rgba[1] as u32 * a + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
    buf[idx + 2] = ((rgba[2] as u32 * a + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
    buf[idx + 3] = (a + (buf[idx + 3] as u32 * inv + 127) / 255).min(255) as u8;
}

#[inline]
fn lerp_channel(a: u8, b: u8, t_num: i32, t_den: i32) -> u8 {
    if t_den <= 0 {
        return a;
    }
    let t = t_num.clamp(0, t_den);
    ((a as i32 * (t_den - t) + b as i32 * t + t_den / 2) / t_den) as u8
}

#[inline]
fn lerp_rgba(a: [u8; 4], b: [u8; 4], t_num: i32, t_den: i32) -> [u8; 4] {
    [
        lerp_channel(a[0], b[0], t_num, t_den),
        lerp_channel(a[1], b[1], t_num, t_den),
        lerp_channel(a[2], b[2], t_num, t_den),
        lerp_channel(a[3], b[3], t_num, t_den),
    ]
}

fn fill_solid_rect(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    rc: Rect,
    rgba: [u8; 4],
) {
    for y in rc.top..rc.bottom {
        for x in rc.left..rc.right {
            blend_pixel_rgba32(buf, stride_px, fb_height, x, y, rgba);
        }
    }
}

fn draw_1px_border(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    rc: Rect,
    rgba: [u8; 4],
    skip_corners: bool,
) {
    if rc.width() <= 0 || rc.height() <= 0 {
        return;
    }
    let inset = if skip_corners && rc.width() >= 3 && rc.height() >= 3 {
        1
    } else {
        0
    };
    for x in (rc.left + inset)..(rc.right - inset) {
        blend_pixel_rgba32(buf, stride_px, fb_height, x, rc.top, rgba);
        blend_pixel_rgba32(buf, stride_px, fb_height, x, rc.bottom - 1, rgba);
    }
    for y in (rc.top + inset)..(rc.bottom - inset) {
        blend_pixel_rgba32(buf, stride_px, fb_height, rc.left, y, rgba);
        blend_pixel_rgba32(buf, stride_px, fb_height, rc.right - 1, y, rgba);
    }
}

fn draw_classic_bevel_box(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    rc: Rect,
    palette: &ScrollbarPalette,
    pressed: bool,
) {
    if rc.width() <= 0 || rc.height() <= 0 {
        return;
    }
    fill_solid_rect(buf, stride_px, fb_height, rc, palette.thumb_top);
    if pressed {
        // Win95/2000 pressed scrollbar button: flat 1px dark shadow border.
        draw_1px_border(buf, stride_px, fb_height, rc, palette.bevel_lo_inner, false);
        return;
    }
    // Outer raised 1px bevel (top/left = highlight, bottom/right = dark shadow).
    for x in rc.left..rc.right {
        blend_pixel_rgba32(buf, stride_px, fb_height, x, rc.top, palette.bevel_hi_inner);
        blend_pixel_rgba32(
            buf,
            stride_px,
            fb_height,
            x,
            rc.bottom - 1,
            palette.bevel_lo_outer,
        );
    }
    for y in rc.top..rc.bottom {
        blend_pixel_rgba32(buf, stride_px, fb_height, rc.left, y, palette.bevel_hi_inner);
        blend_pixel_rgba32(
            buf,
            stride_px,
            fb_height,
            rc.right - 1,
            y,
            palette.bevel_lo_outer,
        );
    }
    // Inner raised 1px bevel (top/left = bright white, bottom/right = mid shadow).
    if rc.width() >= 4 && rc.height() >= 4 {
        let inner = Rect::new(rc.left + 1, rc.top + 1, rc.right - 1, rc.bottom - 1);
        for x in inner.left..inner.right {
            blend_pixel_rgba32(
                buf,
                stride_px,
                fb_height,
                x,
                inner.top,
                palette.bevel_hi_outer,
            );
            blend_pixel_rgba32(
                buf,
                stride_px,
                fb_height,
                x,
                inner.bottom - 1,
                palette.bevel_lo_inner,
            );
        }
        for y in inner.top..inner.bottom {
            blend_pixel_rgba32(
                buf,
                stride_px,
                fb_height,
                inner.left,
                y,
                palette.bevel_hi_outer,
            );
            blend_pixel_rgba32(
                buf,
                stride_px,
                fb_height,
                inner.right - 1,
                y,
                palette.bevel_lo_inner,
            );
        }
    }
}

fn fill_gradient_rect(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    rc: Rect,
    start: [u8; 4],
    end: [u8; 4],
    horizontal_gradient: bool,
) {
    let span = if horizontal_gradient {
        (rc.width() - 1).max(1)
    } else {
        (rc.height() - 1).max(1)
    };
    for y in rc.top..rc.bottom {
        for x in rc.left..rc.right {
            let step = if horizontal_gradient {
                x - rc.left
            } else {
                y - rc.top
            };
            let color = lerp_rgba(start, end, step, span);
            blend_pixel_rgba32(buf, stride_px, fb_height, x, y, color);
        }
    }
}

fn fill_glossy_split_rect(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    rc: Rect,
    palette: &ScrollbarPalette,
    cross_is_horizontal: bool,
) {
    let span = if cross_is_horizontal {
        rc.width().max(1)
    } else {
        rc.height().max(1)
    };
    let mid = (span / 2).max(1);
    let lower_span = (span - mid).max(1);
    for y in rc.top..rc.bottom {
        for x in rc.left..rc.right {
            let pos = if cross_is_horizontal {
                x - rc.left
            } else {
                y - rc.top
            };
            let color = if pos < mid {
                lerp_rgba(palette.thumb_top, palette.thumb_mid_hi, pos, (mid - 1).max(1))
            } else {
                lerp_rgba(
                    palette.thumb_mid_lo,
                    palette.thumb_bottom,
                    pos - mid,
                    (lower_span - 1).max(1),
                )
            };
            blend_pixel_rgba32(buf, stride_px, fb_height, x, y, color);
        }
    }
}

fn draw_thumb_grip_lines(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    rc: Rect,
    orientation: ScrollbarOrientation,
    light: [u8; 4],
    dark: [u8; 4],
) {
    let cx = rc.left + rc.width() / 2;
    let cy = rc.top + rc.height() / 2;
    match orientation {
        ScrollbarOrientation::Vertical => {
            if rc.height() < 14 || rc.width() < 8 {
                return;
            }
            let half_w = ((rc.width() - 8) / 2).clamp(2, 4);
            for rib in -1..=1 {
                let y = cy + rib * 2;
                for x in (cx - half_w)..=(cx + half_w) {
                    blend_pixel_rgba32(buf, stride_px, fb_height, x, y, dark);
                    blend_pixel_rgba32(buf, stride_px, fb_height, x, y + 1, light);
                }
            }
        }
        ScrollbarOrientation::Horizontal => {
            if rc.width() < 14 || rc.height() < 8 {
                return;
            }
            let half_h = ((rc.height() - 8) / 2).clamp(2, 4);
            for rib in -1..=1 {
                let x = cx + rib * 2;
                for y in (cy - half_h)..=(cy + half_h) {
                    blend_pixel_rgba32(buf, stride_px, fb_height, x, y, dark);
                    blend_pixel_rgba32(buf, stride_px, fb_height, x + 1, y, light);
                }
            }
        }
    }
}

fn draw_arrow_triangle(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    rc: Rect,
    orientation: ScrollbarOrientation,
    is_start: bool,
    color: [u8; 4],
    offset: Point,
    compact: bool,
) {
    if rc.width() < 5 || rc.height() < 5 {
        return;
    }
    let cx = rc.left + rc.width() / 2 + offset.x;
    let cy = rc.top + rc.height() / 2 + offset.y;
    let rows = if compact { 3 } else { 4 };
    match orientation {
        ScrollbarOrientation::Vertical => {
            let start_y = cy - rows / 2;
            for r in 0..rows {
                let half = if is_start { r } else { rows - 1 - r };
                let y = start_y + r;
                for x in (cx - half)..=(cx + half) {
                    blend_pixel_rgba32(buf, stride_px, fb_height, x, y, color);
                }
            }
        }
        ScrollbarOrientation::Horizontal => {
            let start_x = cx - rows / 2;
            for c in 0..rows {
                let half = if is_start { c } else { rows - 1 - c };
                let x = start_x + c;
                for y in (cy - half)..=(cy + half) {
                    blend_pixel_rgba32(buf, stride_px, fb_height, x, y, color);
                }
            }
        }
    }
}

fn fill_pill_sdf_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
    rc: Rect,
    radius: f32,
    rgba: [u8; 4],
) {
    if rc.width() <= 0 || rc.height() <= 0 || rgba[3] == 0 {
        return;
    }
    let w = rc.width() as f32;
    let h = rc.height() as f32;
    let r = radius.min(w * 0.5).min(h * 0.5).max(0.0);
    let half_w = w * 0.5;
    let half_h = h * 0.5;
    let cx = rc.left as f32 + half_w;
    let cy = rc.top as f32 + half_h;
    let bx = (half_w - r).max(0.0);
    let by = (half_h - r).max(0.0);

    for y in rc.top..rc.bottom {
        let py = y as f32 + 0.5;
        let qy = (py - cy).abs() - by;
        for x in rc.left..rc.right {
            let px = x as f32 + 0.5;
            let qx = (px - cx).abs() - bx;
            let dx = qx.max(0.0);
            let dy = qy.max(0.0);
            let dist = (dx * dx + dy * dy).sqrt() + qx.max(qy).min(0.0) - r;
            let cov = (0.5 - dist).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }
            let alpha = ((rgba[3] as f32 * cov).round() as i32).clamp(0, 255) as u8;
            if alpha > 0 {
                blend_pixel_rgba32(
                    buf,
                    stride_px,
                    fb_height,
                    x,
                    y,
                    [rgba[0], rgba[1], rgba[2], alpha],
                );
            }
        }
    }
}

/// Renders a pixel-perfect Windows scrollbar for all five eras directly into an RGBA32 buffer.
///
/// Supports Classic 3D bevels with 50% stipple track, XP Luna periwinkle blue gradient thumb
/// with grip ribs, Win7 glossy two-half Aero thumb with sky-blue hover glass, Win10 flat gray
/// chrome, and Win11 thin rounded pill expanding smoothly on hover.
pub fn render_scrollbar_rgba32(
    state: &ScrollbarState,
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
) {
    if stride_px == 0 || fb_height == 0 || state.rect.width() <= 0 || state.rect.height() <= 0 {
        return;
    }

    let layout = state.compute_layout();
    let base_palette = ScrollbarPalette::for_era(
        state.era,
        if state.enabled {
            ScrollbarPartState::Normal
        } else {
            ScrollbarPartState::Disabled
        },
        state.dark_mode,
    );
    let cross_is_horizontal = state.orientation == ScrollbarOrientation::Vertical;

    // 1. Track background
    match state.era {
        ScrollbarEra::Classic => {
            let invert_page_up = state.pressed_part == ScrollbarHitPart::PageUpOrLeft;
            let invert_page_down = state.pressed_part == ScrollbarHitPart::PageDownOrRight;
            for y in layout.track_rect.top..layout.track_rect.bottom {
                for x in layout.track_rect.left..layout.track_rect.right {
                    let in_up = match state.orientation {
                        ScrollbarOrientation::Vertical => y < layout.thumb_rect.top,
                        ScrollbarOrientation::Horizontal => x < layout.thumb_rect.left,
                    };
                    let in_down = match state.orientation {
                        ScrollbarOrientation::Vertical => y >= layout.thumb_rect.bottom,
                        ScrollbarOrientation::Horizontal => x >= layout.thumb_rect.right,
                    };
                    let inverted = (in_up && invert_page_up) || (in_down && invert_page_down);
                    let mut color = if ((x + y) & 1) == 0 {
                        base_palette.track_start
                    } else {
                        base_palette.track_end
                    };
                    if inverted {
                        color = [255 - color[0], 255 - color[1], 255 - color[2], 255];
                    }
                    blend_pixel_rgba32(buf, stride_px, fb_height, x, y, color);
                }
            }
        }
        ScrollbarEra::XpLuna | ScrollbarEra::Win7Aero => {
            fill_gradient_rect(
                buf,
                stride_px,
                fb_height,
                layout.bar_rect,
                base_palette.track_start,
                base_palette.track_end,
                cross_is_horizontal,
            );
            // Crisp 1px inner track separator line on the leading edge.
            if cross_is_horizontal {
                for y in layout.bar_rect.top..layout.bar_rect.bottom {
                    blend_pixel_rgba32(
                        buf,
                        stride_px,
                        fb_height,
                        layout.bar_rect.left,
                        y,
                        base_palette.track_border,
                    );
                }
            } else {
                for x in layout.bar_rect.left..layout.bar_rect.right {
                    blend_pixel_rgba32(
                        buf,
                        stride_px,
                        fb_height,
                        x,
                        layout.bar_rect.top,
                        base_palette.track_border,
                    );
                }
            }
        }
        ScrollbarEra::Win10Flat => {
            fill_solid_rect(buf, stride_px, fb_height, layout.bar_rect, base_palette.track_start);
        }
        ScrollbarEra::Win11Pill => {
            let expand_t = state.effective_expand_t();
            if expand_t > 0.05 {
                let mut bg = base_palette.track_start;
                bg[3] = ((bg[3] as f32 * expand_t).round() as i32).clamp(0, 255) as u8;
                let track_radius = (layout.bar_rect.width().min(layout.bar_rect.height()) as f32
                    * 0.5)
                    .min(6.0);
                fill_pill_sdf_rgba32(buf, stride_px, fb_height, layout.bar_rect, track_radius, bg);
            }
        }
    }

    // 2. Arrow buttons (LineUp/Left and LineDown/Right)
    if layout.show_arrows {
        let arrows = [
            (layout.arrow_start, ScrollbarHitPart::LineUpOrLeft, true),
            (layout.arrow_end, ScrollbarHitPart::LineDownOrRight, false),
        ];
        for (arc, part, is_start) in arrows {
            if arc.width() <= 0 || arc.height() <= 0 {
                continue;
            }
            let pstate = state.part_state(part);
            let pal = ScrollbarPalette::for_era(state.era, pstate, state.dark_mode);
            let pressed = pstate == ScrollbarPartState::Pressed;
            match state.era {
                ScrollbarEra::Classic => {
                    draw_classic_bevel_box(buf, stride_px, fb_height, arc, &pal, pressed);
                    let shift = if pressed { Point::new(1, 1) } else { Point::new(0, 0) };
                    if pstate == ScrollbarPartState::Disabled {
                        draw_arrow_triangle(
                            buf,
                            stride_px,
                            fb_height,
                            arc,
                            state.orientation,
                            is_start,
                            pal.arrow_glyph_disabled_hi,
                            Point::new(1, 1),
                            false,
                        );
                    }
                    draw_arrow_triangle(
                        buf,
                        stride_px,
                        fb_height,
                        arc,
                        state.orientation,
                        is_start,
                        pal.arrow_glyph,
                        shift,
                        false,
                    );
                }
                ScrollbarEra::XpLuna => {
                    let inner = Rect::new(arc.left + 1, arc.top + 1, arc.right - 1, arc.bottom - 1);
                    fill_gradient_rect(
                        buf,
                        stride_px,
                        fb_height,
                        inner,
                        pal.arrow_bg_top,
                        pal.arrow_bg_bottom,
                        cross_is_horizontal,
                    );
                    draw_1px_border(buf, stride_px, fb_height, arc, pal.arrow_border, true);
                    draw_arrow_triangle(
                        buf,
                        stride_px,
                        fb_height,
                        arc,
                        state.orientation,
                        is_start,
                        pal.arrow_glyph,
                        Point::new(0, 0),
                        false,
                    );
                }
                ScrollbarEra::Win7Aero => {
                    let inner = Rect::new(arc.left + 1, arc.top + 1, arc.right - 1, arc.bottom - 1);
                    fill_glossy_split_rect(
                        buf,
                        stride_px,
                        fb_height,
                        inner,
                        &pal,
                        cross_is_horizontal,
                    );
                    draw_1px_border(buf, stride_px, fb_height, arc, pal.arrow_border, true);
                    draw_arrow_triangle(
                        buf,
                        stride_px,
                        fb_height,
                        arc,
                        state.orientation,
                        is_start,
                        pal.arrow_glyph,
                        Point::new(0, 0),
                        false,
                    );
                }
                ScrollbarEra::Win10Flat => {
                    fill_solid_rect(buf, stride_px, fb_height, arc, pal.arrow_bg_top);
                    draw_arrow_triangle(
                        buf,
                        stride_px,
                        fb_height,
                        arc,
                        state.orientation,
                        is_start,
                        pal.arrow_glyph,
                        Point::new(0, 0),
                        false,
                    );
                }
                ScrollbarEra::Win11Pill => {
                    let expand_t = state.effective_expand_t();
                    let mut glyph = pal.arrow_glyph;
                    glyph[3] = ((glyph[3] as f32 * expand_t).round() as i32).clamp(0, 255) as u8;
                    draw_arrow_triangle(
                        buf,
                        stride_px,
                        fb_height,
                        arc,
                        state.orientation,
                        is_start,
                        glyph,
                        Point::new(0, 0),
                        true,
                    );
                }
            }
        }
    }

    // 3. Thumb
    let trc = layout.thumb_rect;
    if trc.width() <= 0 || trc.height() <= 0 {
        return;
    }
    let thumb_state = if state.era == ScrollbarEra::Win11Pill
        && state.track_hovered
        && state.pressed_part != ScrollbarHitPart::Thumb
        && state.hovered_part == ScrollbarHitPart::None
        && state.enabled
    {
        ScrollbarPartState::Hot
    } else {
        state.part_state(ScrollbarHitPart::Thumb)
    };
    let thumb_pal = ScrollbarPalette::for_era(state.era, thumb_state, state.dark_mode);

    match state.era {
        ScrollbarEra::Classic => {
            draw_classic_bevel_box(buf, stride_px, fb_height, trc, &thumb_pal, false);
        }
        ScrollbarEra::XpLuna => {
            let inner = Rect::new(trc.left + 1, trc.top + 1, trc.right - 1, trc.bottom - 1);
            fill_gradient_rect(
                buf,
                stride_px,
                fb_height,
                inner,
                thumb_pal.thumb_top,
                thumb_pal.thumb_bottom,
                cross_is_horizontal,
            );
            // 1px bright inner specular edge along the top/left of the Luna thumb.
            if inner.width() >= 2 && inner.height() >= 2 {
                for x in inner.left..inner.right {
                    blend_pixel_rgba32(
                        buf,
                        stride_px,
                        fb_height,
                        x,
                        inner.top,
                        thumb_pal.thumb_inner_hi,
                    );
                }
                for y in inner.top..inner.bottom {
                    blend_pixel_rgba32(
                        buf,
                        stride_px,
                        fb_height,
                        inner.left,
                        y,
                        thumb_pal.thumb_inner_hi,
                    );
                }
            }
            draw_1px_border(buf, stride_px, fb_height, trc, thumb_pal.thumb_border, true);
            draw_thumb_grip_lines(
                buf,
                stride_px,
                fb_height,
                trc,
                state.orientation,
                thumb_pal.thumb_grip_light,
                thumb_pal.thumb_grip_dark,
            );
        }
        ScrollbarEra::Win7Aero => {
            let inner = Rect::new(trc.left + 1, trc.top + 1, trc.right - 1, trc.bottom - 1);
            fill_glossy_split_rect(
                buf,
                stride_px,
                fb_height,
                inner,
                &thumb_pal,
                cross_is_horizontal,
            );
            if inner.width() >= 2 && inner.height() >= 2 {
                draw_1px_border(
                    buf,
                    stride_px,
                    fb_height,
                    inner,
                    thumb_pal.thumb_inner_hi,
                    false,
                );
            }
            draw_1px_border(buf, stride_px, fb_height, trc, thumb_pal.thumb_border, true);
            draw_thumb_grip_lines(
                buf,
                stride_px,
                fb_height,
                trc,
                state.orientation,
                thumb_pal.thumb_grip_light,
                thumb_pal.thumb_grip_dark,
            );
        }
        ScrollbarEra::Win10Flat => {
            fill_solid_rect(buf, stride_px, fb_height, trc, thumb_pal.thumb_top);
        }
        ScrollbarEra::Win11Pill => {
            fill_pill_sdf_rgba32(
                buf,
                stride_px,
                fb_height,
                trc,
                layout.pill_radius,
                thumb_pal.thumb_top,
            );
        }
    }
}

/// Converts a Win32 `COLORREF` (`0x00BBGGRR`) to `[R, G, B, 255]`.
#[inline]
const fn colorref_to_rgba(colorref: u32) -> [u8; 4] {
    [
        (colorref & 0xFF) as u8,
        ((colorref >> 8) & 0xFF) as u8,
        ((colorref >> 16) & 0xFF) as u8,
        0xFF,
    ]
}

/// Rasterizes recorded [`ComctlDrawCall`] primitives into an RGBA32 framebuffer
/// using era-authentic [`ported::text_render`](crate::ported::text_render) typography
/// and 1px crisp borders.
pub fn render_comctl_draw_calls_rgba32(
    calls: &[ComctlDrawCall],
    era: VisualStyleEra,
    buf: &mut [u8],
    stride_px: usize,
    fb_height: usize,
) {
    if stride_px == 0 || fb_height == 0 {
        return;
    }
    let sb_era = ScrollbarEra::from_visual_style(era);
    let _smoothing_guard = install_font_smoothing_mode(sb_era.font_smoothing_mode());

    for call in calls {
        match call {
            ComctlDrawCall::FillRect { rc, color } => {
                fill_solid_rect(buf, stride_px, fb_height, *rc, colorref_to_rgba(*color));
            }
            ComctlDrawCall::DottedLine {
                x,
                y,
                length,
                vertical,
                color,
            } => {
                let rgba = colorref_to_rgba(*color);
                for i in (0..*length).step_by(2) {
                    let (px, py) = if *vertical { (*x, *y + i) } else { (*x + i, *y) };
                    blend_pixel_rgba32(buf, stride_px, fb_height, px, py, rgba);
                }
            }
            ComctlDrawCall::TreePlusMinusBox {
                center_x,
                center_y,
                half_size,
                is_plus,
                themed,
            } => {
                let rc = Rect::new(
                    *center_x - *half_size,
                    *center_y - *half_size,
                    *center_x + *half_size + 1,
                    *center_y + *half_size + 1,
                );
                fill_solid_rect(buf, stride_px, fb_height, rc, [0xFF, 0xFF, 0xFF, 0xFF]);
                let border = if *themed {
                    [0x78, 0x98, 0xB5, 0xFF]
                } else {
                    [0x80, 0x80, 0x80, 0xFF]
                };
                draw_1px_border(buf, stride_px, fb_height, rc, border, false);
                let arm = (*half_size - 2).max(1);
                let glyph = [0x00, 0x00, 0x00, 0xFF];
                for dx in -arm..=arm {
                    blend_pixel_rgba32(buf, stride_px, fb_height, *center_x + dx, *center_y, glyph);
                }
                if *is_plus {
                    for dy in -arm..=arm {
                        blend_pixel_rgba32(
                            buf,
                            stride_px,
                            fb_height,
                            *center_x,
                            *center_y + dy,
                            glyph,
                        );
                    }
                }
            }
            ComctlDrawCall::TreeChevron { rc, expanded, hot } => {
                let color = if *hot {
                    [0x1C, 0xA8, 0xF0, 0xFF]
                } else if *expanded {
                    [0x3B, 0x3B, 0x3B, 0xFF]
                } else {
                    [0x78, 0x78, 0x78, 0xFF]
                };
                let cx = rc.left + rc.width() / 2;
                let cy = rc.top + rc.height() / 2;
                if *expanded {
                    for i in 0..4 {
                        blend_pixel_rgba32(buf, stride_px, fb_height, cx - 3 + i, cy - 1 + i, color);
                        blend_pixel_rgba32(buf, stride_px, fb_height, cx + 3 - i, cy - 1 + i, color);
                    }
                } else {
                    for i in 0..4 {
                        blend_pixel_rgba32(buf, stride_px, fb_height, cx - 1 + i, cy - 3 + i, color);
                        blend_pixel_rgba32(buf, stride_px, fb_height, cx - 1 + i, cy + 3 - i, color);
                    }
                }
            }
            ComctlDrawCall::DrawEdge { rc, edge, .. } => {
                let pal = ScrollbarPalette::for_era(
                    ScrollbarEra::Classic,
                    ScrollbarPartState::Normal,
                    false,
                );
                let sunken = (*edge & 0x0A) != 0;
                draw_classic_bevel_box(buf, stride_px, fb_height, *rc, &pal, sunken);
            }
            ComctlDrawCall::DrawThemeBackground { rc, state_id, .. } => {
                let pstate = match *state_id {
                    2 => ScrollbarPartState::Hot,
                    3 => ScrollbarPartState::Pressed,
                    4 => ScrollbarPartState::Disabled,
                    _ => ScrollbarPartState::Normal,
                };
                let pal = ScrollbarPalette::for_era(sb_era, pstate, false);
                fill_gradient_rect(buf, stride_px, fb_height, *rc, pal.thumb_top, pal.thumb_bottom, false);
                draw_1px_border(buf, stride_px, fb_height, *rc, pal.thumb_border, true);
            }
            ComctlDrawCall::DrawText {
                rc,
                text,
                color,
                bold,
                ..
            } => {
                let style = sb_era.default_text_style(*bold);
                let y = rc.top + ((rc.height() - style.size_px.round() as i32) / 2).max(0);
                draw_text_rgba32(
                    buf,
                    stride_px,
                    rc.left,
                    y,
                    text,
                    colorref_to_rgba(*color),
                    style,
                    rc.right,
                );
            }
            ComctlDrawCall::DrawDropDownArrow { rc, disabled } => {
                let glyph = if *disabled {
                    [0x80, 0x80, 0x80, 0xFF]
                } else {
                    [0x20, 0x20, 0x20, 0xFF]
                };
                draw_arrow_triangle(
                    buf,
                    stride_px,
                    fb_height,
                    *rc,
                    ScrollbarOrientation::Vertical,
                    false,
                    glyph,
                    Point::new(0, 0),
                    true,
                );
            }
            ComctlDrawCall::DrawSizeGrip { rc, themed } => {
                let dot_dark = if *themed {
                    [0x9C, 0x9C, 0x9C, 0xFF]
                } else {
                    [0x80, 0x80, 0x80, 0xFF]
                };
                let dot_light = [0xFF, 0xFF, 0xFF, 0xFF];
                for row in 0..3 {
                    for col in 0..=(2 - row) {
                        let px = rc.right - 4 - col * 4;
                        let py = rc.bottom - 4 - row * 4;
                        blend_pixel_rgba32(buf, stride_px, fb_height, px, py, dot_dark);
                        blend_pixel_rgba32(buf, stride_px, fb_height, px + 1, py + 1, dot_light);
                    }
                }
            }
            ComctlDrawCall::DrawIcon { rc, disabled, .. } => {
                let border = if *disabled {
                    [0xA0, 0xA0, 0xA0, 0xFF]
                } else {
                    [0x4A, 0x7A, 0xB5, 0xFF]
                };
                draw_1px_border(buf, stride_px, fb_height, *rc, border, false);
            }
        }
    }
}

#[cfg(test)]
mod scrollbar_tests {
    use alloc::vec;
    use alloc::vec::Vec;

    use super::*;

    fn pixel_at(buf: &[u8], stride: usize, x: i32, y: i32) -> [u8; 4] {
        let idx = (y as usize * stride + x as usize) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn classic_scrollbar_renders_3d_bevel_and_dither_track() {
        let state = ScrollbarState::new(
            ScrollbarOrientation::Vertical,
            ScrollbarEra::Classic,
            Rect::new(0, 0, 16, 120),
            0,
            100,
            25,
            10,
        );
        let mut buf = vec![0u8; 16 * 120 * 4];
        render_scrollbar_rgba32(&state, &mut buf, 16, 120);

        let layout = state.compute_layout();
        assert_eq!(layout.arrow_start, Rect::new(0, 0, 16, 16));
        assert_eq!(layout.arrow_end, Rect::new(0, 104, 16, 120));
        assert!(layout.thumb_rect.height() >= 16);

        // Classic 3D bevel on thumb: bright inner highlight at (left+1, top+1) and dark shadow at bottom-right.
        let hi = pixel_at(&buf, 16, layout.thumb_rect.left + 1, layout.thumb_rect.top + 1);
        let lo = pixel_at(
            &buf,
            16,
            layout.thumb_rect.right - 1,
            layout.thumb_rect.bottom - 1,
        );
        assert_eq!(hi, [0xFF, 0xFF, 0xFF, 0xFF]);
        assert_eq!(lo, [0x40, 0x40, 0x40, 0xFF]);

        // Classic 50% checkerboard dither in track below thumb.
        let ty = (layout.thumb_rect.bottom + 4).min(layout.arrow_end.top - 2);
        let p0 = pixel_at(&buf, 16, 4, ty);
        let p1 = pixel_at(&buf, 16, 5, ty);
        assert_ne!(p0, p1, "Classic track must alternate 50% stipple pixels");
    }

    #[test]
    fn xp_luna_scrollbar_renders_blue_gradient_thumb_and_grip_lines() {
        let state = ScrollbarState::new(
            ScrollbarOrientation::Vertical,
            ScrollbarEra::XpLuna,
            Rect::new(0, 0, 17, 140),
            0,
            100,
            30,
            20,
        );
        let mut buf = vec![0u8; 17 * 140 * 4];
        render_scrollbar_rgba32(&state, &mut buf, 17, 140);

        let layout = state.compute_layout();
        let trc = layout.thumb_rect;

        // Luna blue thumb: blue channel dominates red across the gradient.
        let left_px = pixel_at(&buf, 17, trc.left + 2, trc.top + 3);
        let right_px = pixel_at(&buf, 17, trc.right - 2, trc.top + 3);
        assert!(left_px[2] > left_px[0], "XP Luna thumb must be blue-tinted");
        assert!(right_px[2] > right_px[0]);
        assert!(
            left_px[0] > right_px[0],
            "XP Luna thumb must have a left-to-right blue gradient"
        );

        // 1px crisp Luna border on thumb edge (skipping rounded corner).
        let border_px = pixel_at(&buf, 17, trc.left + 2, trc.top);
        assert_eq!(border_px, [0x7F, 0x9D, 0xB9, 0xFF]);

        // Centered grip rib dark line at thumb midpoint.
        let cy = trc.top + trc.height() / 2;
        let cx = trc.left + trc.width() / 2;
        assert_eq!(pixel_at(&buf, 17, cx, cy), [0x6B, 0x8A, 0xC4, 0xFF]);
    }

    #[test]
    fn win7_aero_scrollbar_renders_glossy_split_and_blue_hover() {
        let mut state = ScrollbarState::new(
            ScrollbarOrientation::Vertical,
            ScrollbarEra::Win7Aero,
            Rect::new(0, 0, 17, 140),
            0,
            100,
            30,
            20,
        );
        let mut buf_normal = vec![0u8; 17 * 140 * 4];
        render_scrollbar_rgba32(&state, &mut buf_normal, 17, 140);

        let layout = state.compute_layout();
        let trc = layout.thumb_rect;
        let upper_half = pixel_at(&buf_normal, 17, trc.left + 3, trc.top + 3);
        let lower_half = pixel_at(&buf_normal, 17, trc.right - 3, trc.top + 3);
        assert!(
            upper_half[0] > lower_half[0],
            "Win7 glossy thumb must be brighter on the gloss highlight half"
        );

        state.hovered_part = ScrollbarHitPart::Thumb;
        let mut buf_hot = vec![0u8; 17 * 140 * 4];
        render_scrollbar_rgba32(&state, &mut buf_hot, 17, 140);
        let hot_px = pixel_at(&buf_hot, 17, trc.right - 3, trc.top + 3);
        assert!(
            hot_px[2] > hot_px[0] + 20,
            "Win7 hovered thumb must shift to Aero sky-blue glass"
        );
    }

    #[test]
    fn win10_flat_scrollbar_renders_flat_gray_and_darkens_on_hover_press() {
        let mut state = ScrollbarState::new(
            ScrollbarOrientation::Vertical,
            ScrollbarEra::Win10Flat,
            Rect::new(0, 0, 17, 120),
            0,
            100,
            25,
            0,
        );
        let layout = state.compute_layout();
        let cx = layout.thumb_rect.left + layout.thumb_rect.width() / 2;
        let cy = layout.thumb_rect.top + layout.thumb_rect.height() / 2;

        let mut buf_norm = vec![0u8; 17 * 120 * 4];
        render_scrollbar_rgba32(&state, &mut buf_norm, 17, 120);
        let p_norm = pixel_at(&buf_norm, 17, cx, cy);
        assert_eq!(p_norm, [0xCD, 0xCD, 0xCD, 0xFF]);

        state.hovered_part = ScrollbarHitPart::Thumb;
        let mut buf_hot = vec![0u8; 17 * 120 * 4];
        render_scrollbar_rgba32(&state, &mut buf_hot, 17, 120);
        let p_hot = pixel_at(&buf_hot, 17, cx, cy);
        assert_eq!(p_hot, [0xA6, 0xA6, 0xA6, 0xFF]);

        state.pressed_part = ScrollbarHitPart::Thumb;
        let mut buf_press = vec![0u8; 17 * 120 * 4];
        render_scrollbar_rgba32(&state, &mut buf_press, 17, 120);
        let p_press = pixel_at(&buf_press, 17, cx, cy);
        assert_eq!(p_press, [0x60, 0x60, 0x60, 0xFF]);
    }

    #[test]
    fn win11_thin_pill_expands_on_hover_and_reveals_arrows() {
        let mut state = ScrollbarState::new(
            ScrollbarOrientation::Vertical,
            ScrollbarEra::Win11Pill,
            Rect::new(0, 0, 12, 120),
            0,
            100,
            25,
            15,
        );

        let collapsed = state.compute_layout();
        assert_eq!(collapsed.pill_thickness, 2);
        assert_eq!(collapsed.thumb_rect.width(), 2);
        assert!(!collapsed.show_arrows);

        let mut buf_idle = vec![0xFFu8; 12 * 120 * 4];
        render_scrollbar_rgba32(&state, &mut buf_idle, 12, 120);
        // Track backdrop remains transparent when idle (white background untouched on left).
        assert_eq!(pixel_at(&buf_idle, 12, 1, 60), [0xFF, 0xFF, 0xFF, 0xFF]);

        // Mid-animation at hover_expand_t = 0.5 -> thickness interpolates to 4px.
        state.hover_expand_t = 0.5;
        let mid = state.compute_layout();
        assert_eq!(mid.pill_thickness, 4);
        assert!(mid.show_arrows);

        // Full hover expansion -> 6px pill with visible track and arrows.
        state.track_hovered = true;
        let expanded = state.compute_layout();
        assert_eq!(expanded.pill_thickness, 6);
        assert_eq!(expanded.thumb_rect.width(), 6);
        assert!(expanded.show_arrows);

        let mut buf_hover = vec![0xFFu8; 12 * 120 * 4];
        render_scrollbar_rgba32(&state, &mut buf_hover, 12, 120);
        let pill_center = pixel_at(
            &buf_hover,
            12,
            expanded.thumb_rect.left + 3,
            expanded.thumb_rect.top + expanded.thumb_rect.height() / 2,
        );
        assert!(
            pill_center[0] < 0x80,
            "Expanded Win11 pill must render dark gray thumb body"
        );
    }

    #[test]
    fn horizontal_hit_test_and_drag_position_roundtrip() {
        let state = ScrollbarState::new(
            ScrollbarOrientation::Horizontal,
            ScrollbarEra::Win10Flat,
            Rect::new(0, 0, 200, 17),
            0,
            100,
            20,
            40,
        );
        let layout = state.compute_layout();
        assert_eq!(
            state.hit_test(Point::new(5, 8)),
            ScrollbarHitPart::LineUpOrLeft
        );
        assert_eq!(
            state.hit_test(Point::new(195, 8)),
            ScrollbarHitPart::LineDownOrRight
        );
        assert_eq!(
            state.hit_test(Point::new(layout.thumb_rect.left + 4, 8)),
            ScrollbarHitPart::Thumb
        );
        assert_eq!(
            state.hit_test(Point::new(layout.track_rect.left + 2, 8)),
            ScrollbarHitPart::PageUpOrLeft
        );
        assert_eq!(
            state.hit_test(Point::new(layout.track_rect.right - 2, 8)),
            ScrollbarHitPart::PageDownOrRight
        );
        assert_eq!(state.hit_test(Point::new(50, 30)), ScrollbarHitPart::None);

        let roundtrip = state.pos_from_thumb_coord(layout.thumb_rect.left);
        assert!((roundtrip - 40).abs() <= 1);
    }

    #[test]
    fn all_five_eras_produce_distinct_pixel_output() {
        let eras = [
            ScrollbarEra::Classic,
            ScrollbarEra::XpLuna,
            ScrollbarEra::Win7Aero,
            ScrollbarEra::Win10Flat,
            ScrollbarEra::Win11Pill,
        ];
        let mut buffers: Vec<Vec<u8>> = Vec::new();
        for era in eras {
            let state = ScrollbarState::new(
                ScrollbarOrientation::Vertical,
                era,
                Rect::new(0, 0, 17, 100),
                0,
                100,
                25,
                25,
            );
            let mut buf = vec![0xFFu8; 17 * 100 * 4];
            render_scrollbar_rgba32(&state, &mut buf, 17, 100);
            buffers.push(buf);
        }
        for i in 0..buffers.len() {
            for j in (i + 1)..buffers.len() {
                assert_ne!(
                    buffers[i], buffers[j],
                    "Eras {:?} and {:?} must render distinct chrome",
                    eras[i], eras[j]
                );
            }
        }
    }

    #[test]
    fn render_comctl_draw_calls_uses_text_render_per_era() {
        let calls = vec![
            ComctlDrawCall::FillRect {
                rc: Rect::new(0, 0, 120, 24),
                color: 0x00FFFFFF,
            },
            ComctlDrawCall::TreePlusMinusBox {
                center_x: 10,
                center_y: 12,
                half_size: 4,
                is_plus: true,
                themed: true,
            },
            ComctlDrawCall::DrawText {
                rc: Rect::new(20, 2, 118, 22),
                text: String::from("System32"),
                color: 0x00000000,
                bold: false,
                flags: 0,
            },
        ];
        let mut buf = vec![0u8; 120 * 24 * 4];
        render_comctl_draw_calls_rgba32(&calls, VisualStyleEra::AeroWin7, &mut buf, 120, 24);

        // Verify dark text pixels were rasterized inside the text rect.
        let mut dark_pixels = 0usize;
        for y in 2..22 {
            for x in 20..118 {
                let p = pixel_at(&buf, 120, x, y);
                if p[0] < 128 && p[1] < 128 && p[2] < 128 {
                    dark_pixels += 1;
                }
            }
        }
        assert!(dark_pixels > 15, "Expected rendered text pixels via text_render");
    }

    #[test]
    fn scrollbar_era_widths_and_dpi_scaling_96_120_144_192() {
        assert_eq!(ScrollbarEra::Classic.metrics().bar_thickness, 16);
        assert_eq!(ScrollbarEra::Classic.metrics().arrow_length, 16);
        assert_eq!(ScrollbarEra::XpLuna.metrics().bar_thickness, 17);
        assert_eq!(ScrollbarEra::Win7Aero.metrics().bar_thickness, 17);
        assert_eq!(ScrollbarEra::Win10Flat.metrics().bar_thickness, 17);
        assert_eq!(ScrollbarEra::Win11Pill.metrics().bar_thickness, 12);

        // Classic 16px at 96 -> 20px at 120 -> 24px at 144 -> 32px at 192.
        let classic_expected = [(96, 16), (120, 20), (144, 24), (192, 32)];
        for (dpi, expected) in classic_expected {
            let m = ScrollbarEra::Classic.metrics_for_dpi(dpi);
            assert_eq!(m.bar_thickness, expected);
            assert_eq!(m.arrow_length, expected);
            let st = ScrollbarState::new(
                ScrollbarOrientation::Vertical,
                ScrollbarEra::Classic,
                Rect::new(0, 0, expected, 240),
                0,
                200,
                40,
                0,
            );
            let layout = st.compute_layout_for_dpi(dpi);
            assert_eq!(layout.arrow_start.width(), expected);
            assert_eq!(layout.arrow_start.height(), expected);
            assert_eq!(layout.arrow_end.width(), expected);
            assert_eq!(layout.arrow_end.height(), expected);
        }

        // XP/Win7/Win10 17px at 96 -> 21px at 120 -> 26px at 144 -> 34px at 192.
        let modern_expected = [(96, 17), (120, 21), (144, 26), (192, 34)];
        for era in [
            ScrollbarEra::XpLuna,
            ScrollbarEra::Win7Aero,
            ScrollbarEra::Win10Flat,
        ] {
            for (dpi, expected) in modern_expected {
                let m = era.metrics_for_dpi(dpi);
                assert_eq!(m.bar_thickness, expected);
                assert_eq!(m.arrow_length, expected);
                assert_eq!(m.min_thumb_length, expected);
            }
        }
    }

    #[test]
    fn long_document_enforces_minimum_thumb_size_without_collapse() {
        let eras = [
            ScrollbarEra::Classic,
            ScrollbarEra::XpLuna,
            ScrollbarEra::Win7Aero,
            ScrollbarEra::Win10Flat,
            ScrollbarEra::Win11Pill,
        ];
        for era in eras {
            for dpi in [96u32, 120, 144, 192] {
                let m = era.metrics_for_dpi(dpi);
                let mut st = ScrollbarState::new(
                    ScrollbarOrientation::Vertical,
                    era,
                    Rect::new(0, 0, m.bar_thickness, 400),
                    0,
                    1_000_000,
                    10,
                    500_000,
                );
                let layout = st.compute_layout_for_dpi(dpi);
                assert_eq!(
                    layout.thumb_rect.height(),
                    m.min_thumb_length,
                    "Thumb collapsed on long document for {:?} at {} DPI",
                    era,
                    dpi
                );
                assert!(layout.thumb_rect.top >= layout.track_rect.top);
                assert!(layout.thumb_rect.bottom <= layout.track_rect.bottom);

                // Verify top and bottom endpoints reach track edges cleanly.
                st.pos = 0;
                let top_layout = st.compute_layout_for_dpi(dpi);
                assert_eq!(top_layout.thumb_rect.top, top_layout.track_rect.top);

                st.pos = 1_000_000;
                let bot_layout = st.compute_layout_for_dpi(dpi);
                assert_eq!(bot_layout.thumb_rect.bottom, bot_layout.track_rect.bottom);
            }
        }
    }

    #[test]
    fn classic_pressed_arrow_renders_flat_sunken_bevel() {
        let mut state = ScrollbarState::new(
            ScrollbarOrientation::Vertical,
            ScrollbarEra::Classic,
            Rect::new(0, 0, 16, 120),
            0,
            100,
            25,
            10,
        );
        state.pressed_part = ScrollbarHitPart::LineUpOrLeft;
        let mut buf = vec![0u8; 16 * 120 * 4];
        render_scrollbar_rgba32(&state, &mut buf, 16, 120);

        // Pressed classic arrow uses flat 1px dark shadow (#808080) border instead of raised bevel.
        assert_eq!(pixel_at(&buf, 16, 0, 0), [0x80, 0x80, 0x80, 0xFF]);
        assert_eq!(pixel_at(&buf, 16, 15, 15), [0x80, 0x80, 0x80, 0xFF]);
    }
}
