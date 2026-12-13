#![forbid(unsafe_code)]

//! Wave 240: Part Two of the Mona Lisa Draw-Call Pipeline: Unified Draw-Call Executor
//! (RGBA32 Software Rasterizer + Near-Native HTML/CSS Projection + Edition Parity Validator).
//!
//! Executes Windows GDI32, User32, UxTheme, DWM, and ComCtl32 draw-call streams directly onto
//! an RGBA32 framebuffer or compiles the exact same stream into clean, zero-PNG, positioned
//! HTML and CSS with `data-hwnd`, `data-layer`, `data-part`, and `data-state` attributes.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::fmt::Write as _;

// ============================================================================
// Win32 Constants (winuser.h / wingdi.h / uxtheme.h)
// ============================================================================

/// Win32 `DrawEdge` border flags (`winuser.h`).
pub mod edge {
    pub const BDR_RAISEDOUTER: u32 = 0x0001;
    pub const BDR_SUNKENOUTER: u32 = 0x0002;
    pub const BDR_RAISEDINNER: u32 = 0x0004;
    pub const BDR_SUNKENINNER: u32 = 0x0008;

    pub const EDGE_RAISED: u32 = BDR_RAISEDOUTER | BDR_RAISEDINNER;
    pub const EDGE_SUNKEN: u32 = BDR_SUNKENOUTER | BDR_SUNKENINNER;
    pub const EDGE_ETCHED: u32 = BDR_SUNKENOUTER | BDR_RAISEDINNER;
    pub const EDGE_BUMP: u32 = BDR_RAISEDOUTER | BDR_SUNKENINNER;

    pub const BF_LEFT: u32 = 0x0001;
    pub const BF_TOP: u32 = 0x0002;
    pub const BF_RIGHT: u32 = 0x0004;
    pub const BF_BOTTOM: u32 = 0x0008;
    pub const BF_RECT: u32 = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
    pub const BF_MIDDLE: u32 = 0x0800;
    pub const BF_SOFT: u32 = 0x1000;
    pub const BF_FLAT: u32 = 0x4000;
    pub const BF_MONO: u32 = 0x8000;
}

/// Win32 `DrawFrameControl` types and state flags (`winuser.h`).
pub mod dfc {
    pub const DFC_CAPTION: u32 = 1;
    pub const DFC_MENU: u32 = 2;
    pub const DFC_SCROLL: u32 = 3;
    pub const DFC_BUTTON: u32 = 4;

    pub const DFCS_CAPTIONCLOSE: u32 = 0x0000;
    pub const DFCS_CAPTIONMIN: u32 = 0x0001;
    pub const DFCS_CAPTIONMAX: u32 = 0x0002;
    pub const DFCS_CAPTIONRESTORE: u32 = 0x0003;
    pub const DFCS_CAPTIONHELP: u32 = 0x0004;

    pub const DFCS_SCROLLUP: u32 = 0x0000;
    pub const DFCS_SCROLLDOWN: u32 = 0x0001;
    pub const DFCS_SCROLLLEFT: u32 = 0x0002;
    pub const DFCS_SCROLLRIGHT: u32 = 0x0003;

    pub const DFCS_BUTTONCHECK: u32 = 0x0000;
    pub const DFCS_BUTTONRADIO: u32 = 0x0004;
    pub const DFCS_BUTTONPUSH: u32 = 0x0010;

    pub const DFCS_INACTIVE: u32 = 0x0100;
    pub const DFCS_PUSHED: u32 = 0x0200;
    pub const DFCS_CHECKED: u32 = 0x0400;
    pub const DFCS_HOT: u32 = 0x1000;
    pub const DFCS_FLAT: u32 = 0x4000;
    pub const DFCS_MONO: u32 = 0x8000;
}

/// Win32 `DrawText` and `DrawThemeTextEx` flags (`winuser.h`, `uxtheme.h`).
pub mod dt {
    pub const DT_TOP: u32 = 0x0000;
    pub const DT_LEFT: u32 = 0x0000;
    pub const DT_CENTER: u32 = 0x0001;
    pub const DT_RIGHT: u32 = 0x0002;
    pub const DT_VCENTER: u32 = 0x0004;
    pub const DT_BOTTOM: u32 = 0x0008;
    pub const DT_SINGLELINE: u32 = 0x0020;
    pub const DT_NOPREFIX: u32 = 0x0800;
    pub const DT_END_ELLIPSIS: u32 = 0x8000;

    pub const DTT_TEXTCOLOR: u32 = 0x0001;
    pub const DTT_SHADOWCOLOR: u32 = 0x0004;
    pub const DTT_SHADOWOFFSET: u32 = 0x0020;
    pub const DTT_GLOWSIZE: u32 = 0x0800;
    pub const DTT_COMPOSITED: u32 = 0x2000;
}

/// Win32 GDI ternary raster operations (`wingdi.h`).
pub mod rop {
    pub const SRCCOPY: u32 = 0x00CC_0020;
    pub const SRCPAINT: u32 = 0x00EE_0086;
    pub const SRCAND: u32 = 0x0088_00C6;
    pub const SRCINVERT: u32 = 0x0066_0046;
    pub const NOTSRCCOPY: u32 = 0x0033_0008;
    pub const DSTINVERT: u32 = 0x0055_0009;
    pub const BLACKNESS: u32 = 0x0000_0042;
    pub const WHITENESS: u32 = 0x00FF_0062;
}

/// UxTheme window part IDs (`vsstyle.h`).
pub mod wp {
    pub const WP_CAPTION: i32 = 1;
    pub const WP_FRAMELEFT: i32 = 7;
    pub const WP_FRAMERIGHT: i32 = 8;
    pub const WP_FRAMEBOTTOM: i32 = 9;
    pub const WP_MINBUTTON: i32 = 15;
    pub const WP_MAXBUTTON: i32 = 17;
    pub const WP_CLOSEBUTTON: i32 = 18;
    pub const WP_RESTOREBUTTON: i32 = 21;
    pub const WP_HELPBUTTON: i32 = 23;
}

/// Classic NT 5.1 system colors (`drawedge.c` / `GetSysColor`).
pub mod sys_color {
    use super::Rgba;

    pub const COLOR_3DFACE: Rgba = Rgba::rgb(212, 208, 200);
    pub const COLOR_3DHILIGHT: Rgba = Rgba::rgb(255, 255, 255);
    pub const COLOR_3DLIGHT: Rgba = Rgba::rgb(212, 208, 200);
    pub const COLOR_3DSHADOW: Rgba = Rgba::rgb(128, 128, 128);
    pub const COLOR_3DDKSHADOW: Rgba = Rgba::rgb(64, 64, 64);
    pub const COLOR_WINDOW: Rgba = Rgba::rgb(255, 255, 255);
    pub const COLOR_WINDOWTEXT: Rgba = Rgba::rgb(0, 0, 0);
    pub const COLOR_GRAYTEXT: Rgba = Rgba::rgb(128, 128, 128);
    pub const COLOR_HIGHLIGHT: Rgba = Rgba::rgb(10, 36, 106);
    pub const COLOR_HIGHLIGHTTEXT: Rgba = Rgba::rgb(255, 255, 255);
    pub const COLOR_ACTIVECAPTION: Rgba = Rgba::rgb(10, 36, 106);
    pub const COLOR_GRADIENTACTIVECAPTION: Rgba = Rgba::rgb(166, 202, 240);
    pub const COLOR_CAPTIONTEXT: Rgba = Rgba::rgb(255, 255, 255);
}

// ============================================================================
// Core Geometry & Color Primitives
// ============================================================================

/// Win32 `RECT` equivalent with exclusive `right` and `bottom` coordinates.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    #[inline]
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    #[inline]
    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x.saturating_add(w),
            bottom: y.saturating_add(h),
        }
    }

    #[inline]
    pub const fn width(self) -> i32 {
        let w = self.right.saturating_sub(self.left);
        if w > 0 { w } else { 0 }
    }

    #[inline]
    pub const fn height(self) -> i32 {
        let h = self.bottom.saturating_sub(self.top);
        if h > 0 { h } else { 0 }
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    #[inline]
    pub const fn inset(self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left.saturating_add(dx),
            top: self.top.saturating_add(dy),
            right: self.right.saturating_sub(dx),
            bottom: self.bottom.saturating_sub(dy),
        }
    }

    #[inline]
    pub const fn intersect(self, other: Self) -> Self {
        let left = if self.left > other.left {
            self.left
        } else {
            other.left
        };
        let top = if self.top > other.top {
            self.top
        } else {
            other.top
        };
        let right = if self.right < other.right {
            self.right
        } else {
            other.right
        };
        let bottom = if self.bottom < other.bottom {
            self.bottom
        } else {
            other.bottom
        };
        if right <= left || bottom <= top {
            Self::new(0, 0, 0, 0)
        } else {
            Self::new(left, top, right, bottom)
        }
    }

    #[inline]
    pub const fn union(self, other: Self) -> Self {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return self;
        }
        Self {
            left: if self.left < other.left {
                self.left
            } else {
                other.left
            },
            top: if self.top < other.top {
                self.top
            } else {
                other.top
            },
            right: if self.right > other.right {
                self.right
            } else {
                other.right
            },
            bottom: if self.bottom > other.bottom {
                self.bottom
            } else {
                other.bottom
            },
        }
    }

    #[inline]
    pub const fn contains_point(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

/// RGBA8888 color value matching framebuffer byte order `[r, g, b, a]`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const TRANSPARENT: Self = Self::rgba(0, 0, 0, 0);
    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const WHITE: Self = Self::rgb(255, 255, 255);

    #[inline]
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    #[inline]
    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    #[inline]
    pub const fn from_argb_u32(argb: u32) -> Self {
        Self {
            a: ((argb >> 24) & 0xFF) as u8,
            r: ((argb >> 16) & 0xFF) as u8,
            g: ((argb >> 8) & 0xFF) as u8,
            b: (argb & 0xFF) as u8,
        }
    }

    #[inline]
    pub const fn to_argb_u32(self) -> u32 {
        ((self.a as u32) << 24)
            | ((self.r as u32) << 16)
            | ((self.g as u32) << 8)
            | (self.b as u32)
    }

    #[inline]
    pub fn lerp(self, other: Self, num: u32, den: u32) -> Self {
        if den == 0 {
            return self;
        }
        let n = if num > den { den } else { num };
        let inv = den - n;
        Self {
            r: ((self.r as u32 * inv + other.r as u32 * n + den / 2) / den) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * n + den / 2) / den) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * n + den / 2) / den) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * n + den / 2) / den) as u8,
        }
    }

    #[inline]
    pub fn blend_over(self, dst: Self) -> Self {
        if self.a == 255 {
            return self;
        }
        if self.a == 0 {
            return dst;
        }
        let sa = self.a as u32;
        let inv = 255 - sa;
        Self {
            r: ((self.r as u32 * sa + dst.r as u32 * inv + 127) / 255) as u8,
            g: ((self.g as u32 * sa + dst.g as u32 * inv + 127) / 255) as u8,
            b: ((self.b as u32 * sa + dst.b as u32 * inv + 127) / 255) as u8,
            a: (sa + (dst.a as u32 * inv + 127) / 255).min(255) as u8,
        }
    }

    pub fn to_css(self) -> String {
        if self.a == 255 {
            format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
        } else {
            let alpha_pct = (self.a as u32 * 1000 + 127) / 255;
            format!(
                "rgba({},{},{},{}.{:03})",
                self.r,
                self.g,
                self.b,
                alpha_pct / 1000,
                alpha_pct % 1000
            )
        }
    }
}

// ============================================================================
// Edition, Theme, Layer, and Draw-Call IR Definitions
// ============================================================================

/// Target Windows edition for rendering and parity validation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Classic95,
    Classic98,
    Classic2000,
    XpLunaBlue,
    XpLunaOlive,
    XpLunaSilver,
    VistaAero,
    Win7Aero,
    Win10,
    Win11,
}

impl WindowsEdition {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Classic95 => "win95",
            Self::Classic98 => "win98",
            Self::Classic2000 => "win2000",
            Self::XpLunaBlue => "xp-luna-blue",
            Self::XpLunaOlive => "xp-luna-olive",
            Self::XpLunaSilver => "xp-luna-silver",
            Self::VistaAero => "vista-aero",
            Self::Win7Aero => "win7-aero",
            Self::Win10 => "win10",
            Self::Win11 => "win11",
        }
    }

    pub const fn default_font_stack(self) -> &'static str {
        match self {
            Self::Classic95 | Self::Classic98 => "\"MS Sans Serif\", Tahoma, sans-serif",
            Self::Classic2000 | Self::XpLunaBlue | Self::XpLunaOlive | Self::XpLunaSilver => {
                "Tahoma, \"MS Sans Serif\", sans-serif"
            }
            Self::VistaAero | Self::Win7Aero | Self::Win10 | Self::Win11 => {
                "\"Segoe UI\", Tahoma, sans-serif"
            }
        }
    }
}

/// Visual style family for UxTheme 9-slice part rendering.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ThemeVisualStyle {
    Classic,
    LunaBlue,
    LunaOlive,
    LunaSilver,
    AeroGlass,
    Win10Fluent,
    Win11Mica,
}

/// UxTheme class identifiers matching `OpenThemeData` class strings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ThemeClass {
    Window,
    Button,
    Rebar,
    Toolbar,
    Taskbar,
    StartPanel,
    Edit,
    ComboBox,
    ListView,
    TreeView,
    ScrollBar,
    Status,
    Menu,
    Header,
    Tab,
    Progress,
    ExplorerBar,
}

impl ThemeClass {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Window => "WINDOW",
            Self::Button => "BUTTON",
            Self::Rebar => "REBAR",
            Self::Toolbar => "TOOLBAR",
            Self::Taskbar => "TASKBAR",
            Self::StartPanel => "STARTPANEL",
            Self::Edit => "EDIT",
            Self::ComboBox => "COMBOBOX",
            Self::ListView => "LISTVIEW",
            Self::TreeView => "TREEVIEW",
            Self::ScrollBar => "SCROLLBAR",
            Self::Status => "STATUS",
            Self::Menu => "MENU",
            Self::Header => "HEADER",
            Self::Tab => "TAB",
            Self::Progress => "PROGRESS",
            Self::ExplorerBar => "EXPLORERBAR",
        }
    }
}

/// Semantic layer attached to emitted HTML/CSS nodes and draw-call streams.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum DrawLayer {
    Desktop,
    Frame,
    Glass,
    Caption,
    #[default]
    Client,
    Control,
    Overlay,
    Menu,
    Taskbar,
}

impl DrawLayer {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
            Self::Frame => "frame",
            Self::Glass => "glass",
            Self::Caption => "caption",
            Self::Client => "client",
            Self::Control => "control",
            Self::Overlay => "overlay",
            Self::Menu => "menu",
            Self::Taskbar => "taskbar",
        }
    }
}

/// Linear gradient fill axis matching `GRADIENT_FILL_RECT_H` / `GRADIENT_FILL_RECT_V`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GradientDir {
    Horizontal,
    Vertical,
}

/// Text shadow or radial glow halo specification (`TEXTSHADOWOFFSET` or `DTT_GLOWSIZE`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextShadowSpec {
    DropShadow { dx: i32, dy: i32, color: Rgba },
    RadialGlow { radius: u8, color: Rgba },
}

/// Text rasterization request passed to a pluggable font rasterizer or the built-in fallback.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextDrawReq {
    pub rect: Rect,
    pub clip_rect: Rect,
    pub text: String,
    pub font_face: String,
    pub font_pt: u16,
    pub weight: u16,
    pub italic: bool,
    pub color: Rgba,
    pub dt_flags: u32,
    pub shadow: Option<TextShadowSpec>,
}

/// Built-in procedural icon kinds or inline RGBA icon bitmap.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IconKind {
    Folder,
    Computer,
    Document,
    AppWindow,
    Drive,
    Network,
    Gear,
    Warning,
    Error,
    Info,
    CustomRgba {
        width: u32,
        height: u32,
        pixels: Vec<u8>,
    },
}

impl IconKind {
    pub const fn name(&self) -> &'static str {
        match self {
            Self::Folder => "folder",
            Self::Computer => "computer",
            Self::Document => "document",
            Self::AppWindow => "app-window",
            Self::Drive => "drive",
            Self::Network => "network",
            Self::Gear => "gear",
            Self::Warning => "warning",
            Self::Error => "error",
            Self::Info => "info",
            Self::CustomRgba { .. } => "custom",
        }
    }
}

/// Tree-view expand/collapse glyph style.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TreeGlyphStyle {
    /// Classic / XP `[+]` and `[-]` box glyphs.
    ClassicPlusMinus,
    /// Vista / Win 7 / Win 10 / Win 11 right-hollow and down-filled triangles.
    AeroTriangles,
}

/// Single pane inside a ComCtl32 `msctls_statusbar32` control.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusBarPane {
    pub text: String,
    pub width: i32,
    pub sunken: bool,
}

/// Unified executable Windows draw-call IR (1:1 compatible with `win_draw_calls`,
/// `shell_draw_calls`, `apps_draw_calls`, and `draw_call_harness`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExecDrawCall {
    // --- DC & Metadata State ---
    SaveDc,
    RestoreDc,
    IntersectClipRect {
        rect: Rect,
    },
    SetContext {
        hwnd: u32,
        layer: DrawLayer,
    },

    // --- GDI32 ---
    GdiFillRect {
        rect: Rect,
        color: Rgba,
    },
    GdiGradientFill {
        rect: Rect,
        start_color: Rgba,
        end_color: Rgba,
        direction: GradientDir,
    },
    GdiRoundRect {
        rect: Rect,
        radius_x: i32,
        radius_y: i32,
        fill: Rgba,
        stroke: Option<Rgba>,
        stroke_width: i32,
    },
    GdiLine {
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        color: Rgba,
        thickness: i32,
    },
    GdiExtTextOutW {
        rect: Rect,
        text: String,
        font_face: String,
        font_pt: u16,
        weight: u16,
        italic: bool,
        color: Rgba,
        dt_flags: u32,
        clip_rect: Option<Rect>,
        shadow: Option<TextShadowSpec>,
    },
    GdiBitBlt {
        dst: Rect,
        src_width: u32,
        src_height: u32,
        pixels_rgba: Vec<u8>,
        rop: u32,
    },
    GdiAlphaBlend {
        dst: Rect,
        src_width: u32,
        src_height: u32,
        pixels_rgba: Vec<u8>,
        source_constant_alpha: u8,
    },

    // --- User32 ---
    UserDrawEdge {
        rect: Rect,
        edge: u32,
        flags: u32,
        face_color: Option<Rgba>,
    },
    UserDrawFrameControl {
        rect: Rect,
        control_type: u32,
        state: u32,
    },
    UserDrawIconEx {
        rect: Rect,
        icon: IconKind,
        icon_id: u32,
    },

    // --- UxTheme ---
    UxDrawThemeBackground {
        rect: Rect,
        style: ThemeVisualStyle,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
    },
    UxDrawThemeTextEx {
        rect: Rect,
        style: ThemeVisualStyle,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        text: String,
        font_face: String,
        font_pt: u16,
        weight: u16,
        color: Rgba,
        dt_flags: u32,
        glow_size: u8,
        glow_color: Option<Rgba>,
        shadow_offset: Option<(i32, i32)>,
        shadow_color: Option<Rgba>,
    },

    // --- DWM ---
    DwmExtendFrame {
        hwnd: u32,
        left: i32,
        right: i32,
        top: i32,
        bottom: i32,
    },
    DwmCompositeGlass {
        rect: Rect,
        blur_radius: u8,
        tint_color: Rgba,
        tint_alpha: u8,
        reflection_intensity: u8,
        corner_radius: u8,
        active: bool,
    },

    // --- ComCtl32 ---
    ComCtlTreeRow {
        rect: Rect,
        depth: u16,
        indent_px: i32,
        has_children: bool,
        expanded: bool,
        selected: bool,
        glyph_style: TreeGlyphStyle,
        icon: IconKind,
        label: String,
        font_face: String,
        font_pt: u16,
    },
    ComCtlListRow {
        rect: Rect,
        columns: Vec<(i32, String)>,
        icon: Option<IconKind>,
        selected: bool,
        alternate_stripe: bool,
        font_face: String,
        font_pt: u16,
    },
    ComCtlStatusBar {
        rect: Rect,
        panes: Vec<StatusBarPane>,
        size_grip: bool,
        style: ThemeVisualStyle,
        font_face: String,
        font_pt: u16,
    },
}

// ============================================================================
// Execution Telemetry & HTML Render Options
// ============================================================================

/// Per-frame execution telemetry returned by `DrawCallExecutor::execute_rgba32`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ExecStats {
    pub calls_executed: usize,
    pub gdi_calls: usize,
    pub user32_calls: usize,
    pub uxtheme_calls: usize,
    pub dwm_calls: usize,
    pub comctl_calls: usize,
    pub text_calls: usize,
    pub clip_pushes: usize,
    pub clip_pops: usize,
    pub pixels_written: u64,
    pub dirty_rect: Option<Rect>,
}

/// Configuration for `DrawCallExecutor::execute_to_html`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HtmlRenderOptions {
    pub root_width: u32,
    pub root_height: u32,
    pub edition: WindowsEdition,
    pub include_stylesheet: bool,
}

impl Default for HtmlRenderOptions {
    fn default() -> Self {
        Self {
            root_width: 800,
            root_height: 600,
            edition: WindowsEdition::Win7Aero,
            include_stylesheet: true,
        }
    }
}

// ============================================================================
// Unified Draw-Call Executor
// ============================================================================

/// Active DWM frame extension margins recorded by `DwmExtendFrame`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DwmMargins {
    pub left: i32,
    pub right: i32,
    pub top: i32,
    pub bottom: i32,
}

/// Unified Part Two Draw-Call Executor supporting both direct RGBA32 software
/// rasterization and near-native HTML/CSS projection from the exact same IR.
#[derive(Clone, Debug, Default)]
pub struct DrawCallExecutor {
    clip_stack: Vec<Rect>,
    current_hwnd: u32,
    current_layer: DrawLayer,
    dwm_margins: Vec<(u32, DwmMargins)>,
}

impl DrawCallExecutor {
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns the last recorded DWM frame margins for `hwnd`, if any.
    pub fn dwm_margins_for(&self, hwnd: u32) -> Option<DwmMargins> {
        self.dwm_margins
            .iter()
            .rev()
            .find(|(h, _)| *h == hwnd)
            .map(|(_, m)| *m)
    }

    /// Executes an entire `&[ExecDrawCall]` stream directly onto an RGBA32 framebuffer
    /// using the built-in crisp bitmap font fallback.
    pub fn execute_rgba32(
        &mut self,
        calls: &[ExecDrawCall],
        fb: &mut [u8],
        width: u32,
        height: u32,
    ) -> ExecStats {
        let mut fallback = |req: &TextDrawReq, buf: &mut [u8], w: u32, h: u32| {
            rasterize_builtin_text(req, buf, w, h);
        };
        self.execute_rgba32_with_text(calls, fb, width, height, &mut fallback)
    }

    /// Executes an entire `&[ExecDrawCall]` stream directly onto an RGBA32 framebuffer,
    /// delegating text rasterization to `text_rasterizer` (for example, FreeType Segoe UI,
    /// Tahoma, or Microsoft Sans Serif from `NativeWinEngine`).
    pub fn execute_rgba32_with_text<F>(
        &mut self,
        calls: &[ExecDrawCall],
        fb: &mut [u8],
        width: u32,
        height: u32,
        text_rasterizer: &mut F,
    ) -> ExecStats
    where
        F: FnMut(&TextDrawReq, &mut [u8], u32, u32),
    {
        let mut stats = ExecStats::default();
        if width == 0 || height == 0 || fb.len() < (width as usize).saturating_mul(height as usize).saturating_mul(4) {
            return stats;
        }

        let bounds = Rect::new(0, 0, width as i32, height as i32);
        self.clip_stack.clear();
        self.clip_stack.push(bounds);
        self.current_hwnd = 0;
        self.current_layer = DrawLayer::Client;

        for call in calls {
            stats.calls_executed += 1;
            let clip = self.active_clip(bounds);

            match call {
                ExecDrawCall::SaveDc => {
                    self.clip_stack.push(clip);
                    stats.clip_pushes += 1;
                }
                ExecDrawCall::RestoreDc => {
                    if self.clip_stack.len() > 1 {
                        self.clip_stack.pop();
                        stats.clip_pops += 1;
                    }
                }
                ExecDrawCall::IntersectClipRect { rect } => {
                    let next = clip.intersect(*rect);
                    if let Some(top) = self.clip_stack.last_mut() {
                        *top = next;
                    }
                }
                ExecDrawCall::SetContext { hwnd, layer } => {
                    self.current_hwnd = *hwnd;
                    self.current_layer = *layer;
                }
                ExecDrawCall::GdiFillRect { rect, color } => {
                    stats.gdi_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += fill_rect_rgba(fb, width, height, r, *color);
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::GdiGradientFill {
                    rect,
                    start_color,
                    end_color,
                    direction,
                } => {
                    stats.gdi_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += gradient_fill_rgba(
                            fb,
                            width,
                            height,
                            *rect,
                            r,
                            *start_color,
                            *end_color,
                            *direction,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::GdiRoundRect {
                    rect,
                    radius_x,
                    radius_y,
                    fill,
                    stroke,
                    stroke_width,
                } => {
                    stats.gdi_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += round_rect_rgba(
                            fb,
                            width,
                            height,
                            *rect,
                            clip,
                            *radius_x,
                            *radius_y,
                            *fill,
                            *stroke,
                            *stroke_width,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::GdiLine {
                    x0,
                    y0,
                    x1,
                    y1,
                    color,
                    thickness,
                } => {
                    stats.gdi_calls += 1;
                    let written = draw_line_rgba(
                        fb,
                        width,
                        height,
                        clip,
                        *x0,
                        *y0,
                        *x1,
                        *y1,
                        *color,
                        (*thickness).max(1),
                    );
                    stats.pixels_written += written;
                    if written > 0 {
                        let min_x = (*x0).min(*x1);
                        let max_x = (*x0).max(*x1).saturating_add((*thickness).max(1));
                        let min_y = (*y0).min(*y1);
                        let max_y = (*y0).max(*y1).saturating_add((*thickness).max(1));
                        record_dirty(&mut stats, Rect::new(min_x, min_y, max_x, max_y).intersect(clip));
                    }
                }
                ExecDrawCall::GdiExtTextOutW {
                    rect,
                    text,
                    font_face,
                    font_pt,
                    weight,
                    italic,
                    color,
                    dt_flags,
                    clip_rect,
                    shadow,
                } => {
                    stats.gdi_calls += 1;
                    stats.text_calls += 1;
                    let effective_clip = match clip_rect {
                        Some(cr) => clip.intersect(*cr),
                        None => clip,
                    };
                    if !effective_clip.is_empty() && !text.is_empty() {
                        let req = TextDrawReq {
                            rect: *rect,
                            clip_rect: effective_clip,
                            text: text.clone(),
                            font_face: font_face.clone(),
                            font_pt: *font_pt,
                            weight: *weight,
                            italic: *italic,
                            color: *color,
                            dt_flags: *dt_flags,
                            shadow: *shadow,
                        };
                        text_rasterizer(&req, fb, width, height);
                        let d = rect.intersect(effective_clip);
                        if !d.is_empty() {
                            record_dirty(&mut stats, d);
                        }
                    }
                }
                ExecDrawCall::GdiBitBlt {
                    dst,
                    src_width,
                    src_height,
                    pixels_rgba,
                    rop: rop_code,
                } => {
                    stats.gdi_calls += 1;
                    let r = dst.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += bitblt_rgba(
                            fb,
                            width,
                            height,
                            *dst,
                            clip,
                            *src_width,
                            *src_height,
                            pixels_rgba,
                            *rop_code,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::GdiAlphaBlend {
                    dst,
                    src_width,
                    src_height,
                    pixels_rgba,
                    source_constant_alpha,
                } => {
                    stats.gdi_calls += 1;
                    let r = dst.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += alphablend_rgba(
                            fb,
                            width,
                            height,
                            *dst,
                            clip,
                            *src_width,
                            *src_height,
                            pixels_rgba,
                            *source_constant_alpha,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::UserDrawEdge {
                    rect,
                    edge: edge_flags,
                    flags,
                    face_color,
                } => {
                    stats.user32_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += draw_edge_nt51(
                            fb,
                            width,
                            height,
                            clip,
                            *rect,
                            *edge_flags,
                            *flags,
                            face_color.unwrap_or(sys_color::COLOR_3DFACE),
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::UserDrawFrameControl {
                    rect,
                    control_type,
                    state,
                } => {
                    stats.user32_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += draw_frame_control_nt51(
                            fb,
                            width,
                            height,
                            clip,
                            *rect,
                            *control_type,
                            *state,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::UserDrawIconEx { rect, icon, .. } => {
                    stats.user32_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += draw_icon_rgba(fb, width, height, clip, *rect, icon);
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::UxDrawThemeBackground {
                    rect,
                    style,
                    class,
                    part_id,
                    state_id,
                } => {
                    stats.uxtheme_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += draw_theme_background_nineslice(
                            fb,
                            width,
                            height,
                            clip,
                            *rect,
                            *style,
                            *class,
                            *part_id,
                            *state_id,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::UxDrawThemeTextEx {
                    rect,
                    text,
                    font_face,
                    font_pt,
                    weight,
                    color,
                    dt_flags,
                    glow_size,
                    glow_color,
                    shadow_offset,
                    shadow_color,
                    ..
                } => {
                    stats.uxtheme_calls += 1;
                    stats.text_calls += 1;
                    if !clip.is_empty() && !text.is_empty() {
                        let shadow = if *glow_size > 0 {
                            Some(TextShadowSpec::RadialGlow {
                                radius: *glow_size,
                                color: glow_color.unwrap_or(Rgba::rgba(255, 255, 255, 215)),
                            })
                        } else if let Some((dx, dy)) = *shadow_offset {
                            Some(TextShadowSpec::DropShadow {
                                dx,
                                dy,
                                color: shadow_color.unwrap_or(Rgba::rgba(0, 0, 0, 140)),
                            })
                        } else {
                            None
                        };
                        let req = TextDrawReq {
                            rect: *rect,
                            clip_rect: clip,
                            text: text.clone(),
                            font_face: font_face.clone(),
                            font_pt: *font_pt,
                            weight: *weight,
                            italic: false,
                            color: *color,
                            dt_flags: *dt_flags,
                            shadow,
                        };
                        text_rasterizer(&req, fb, width, height);
                        let d = rect.intersect(clip);
                        if !d.is_empty() {
                            record_dirty(&mut stats, d);
                        }
                    }
                }
                ExecDrawCall::DwmExtendFrame {
                    hwnd,
                    left,
                    right,
                    top,
                    bottom,
                } => {
                    stats.dwm_calls += 1;
                    self.dwm_margins.push((
                        *hwnd,
                        DwmMargins {
                            left: *left,
                            right: *right,
                            top: *top,
                            bottom: *bottom,
                        },
                    ));
                }
                ExecDrawCall::DwmCompositeGlass {
                    rect,
                    blur_radius,
                    tint_color,
                    tint_alpha,
                    reflection_intensity,
                    corner_radius,
                    active,
                } => {
                    stats.dwm_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += composite_dwm_glass_rgba(
                            fb,
                            width,
                            height,
                            *rect,
                            clip,
                            *blur_radius,
                            *tint_color,
                            *tint_alpha,
                            *reflection_intensity,
                            *corner_radius,
                            *active,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::ComCtlTreeRow {
                    rect,
                    depth,
                    indent_px,
                    has_children,
                    expanded,
                    selected,
                    glyph_style,
                    icon,
                    label,
                    font_face,
                    font_pt,
                } => {
                    stats.comctl_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += draw_comctl_tree_row(
                            fb,
                            width,
                            height,
                            clip,
                            *rect,
                            *depth,
                            *indent_px,
                            *has_children,
                            *expanded,
                            *selected,
                            *glyph_style,
                            icon,
                            label,
                            font_face,
                            *font_pt,
                            text_rasterizer,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::ComCtlListRow {
                    rect,
                    columns,
                    icon,
                    selected,
                    alternate_stripe,
                    font_face,
                    font_pt,
                } => {
                    stats.comctl_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += draw_comctl_list_row(
                            fb,
                            width,
                            height,
                            clip,
                            *rect,
                            columns,
                            icon.as_ref(),
                            *selected,
                            *alternate_stripe,
                            font_face,
                            *font_pt,
                            text_rasterizer,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
                ExecDrawCall::ComCtlStatusBar {
                    rect,
                    panes,
                    size_grip,
                    style,
                    font_face,
                    font_pt,
                } => {
                    stats.comctl_calls += 1;
                    let r = rect.intersect(clip);
                    if !r.is_empty() {
                        stats.pixels_written += draw_comctl_status_bar(
                            fb,
                            width,
                            height,
                            clip,
                            *rect,
                            panes,
                            *size_grip,
                            *style,
                            font_face,
                            *font_pt,
                            text_rasterizer,
                        );
                        record_dirty(&mut stats, r);
                    }
                }
            }
        }

        stats
    }

    /// Backend 2: Compiles the exact same `&[ExecDrawCall]` stream into clean, zero-PNG,
    /// positioned/semantic HTML and CSS with `data-hwnd`, `data-layer`, `data-part`, and
    /// `data-state` attributes.
    pub fn execute_to_html(
        &self,
        calls: &[ExecDrawCall],
        opts: &HtmlRenderOptions,
    ) -> String {
        let mut out = String::with_capacity(calls.len().saturating_mul(160) + 1024);

        if opts.include_stylesheet {
            let _ = writeln!(
                out,
                "<style>\
.vwin-stage{{position:relative;overflow:hidden;box-sizing:border-box;font-family:{};user-select:none;}}\
.vwin-node{{position:absolute;box-sizing:border-box;}}\
.vwin-text{{position:absolute;box-sizing:border-box;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.2;}}\
.vwin-clip{{position:absolute;overflow:hidden;pointer-events:none;}}\
.vwin-glass{{backdrop-filter:blur(var(--blur,6px));-webkit-backdrop-filter:blur(var(--blur,6px));}}\
.vwin-btn{{display:flex;align-items:center;justify-content:center;font-size:10px;line-height:1;}}\
.vwin-row{{display:flex;align-items:center;gap:4px;white-space:nowrap;overflow:hidden;}}\
.vwin-status{{display:flex;align-items:stretch;gap:2px;}}\
</style>",
                opts.edition.default_font_stack()
            );
        }

        let _ = writeln!(
            out,
            "<div class=\"vwin-stage\" data-edition=\"{}\" style=\"width:{}px;height:{}px;\">",
            opts.edition.as_str(),
            opts.root_width,
            opts.root_height
        );

        let mut hwnd: u32 = 0;
        let mut layer = DrawLayer::Client;
        let mut open_clips: usize = 0;

        for call in calls {
            match call {
                ExecDrawCall::SaveDc => {}
                ExecDrawCall::RestoreDc => {
                    if open_clips > 0 {
                        out.push_str("</div>\n");
                        open_clips -= 1;
                    }
                }
                ExecDrawCall::IntersectClipRect { rect } => {
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-clip\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;\">",
                        hwnd,
                        layer.as_str(),
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height()
                    );
                    open_clips += 1;
                }
                ExecDrawCall::SetContext {
                    hwnd: next_hwnd,
                    layer: next_layer,
                } => {
                    hwnd = *next_hwnd;
                    layer = *next_layer;
                }
                ExecDrawCall::GdiFillRect { rect, color } => {
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"GdiFillRect\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;background:{};\"></div>",
                        hwnd,
                        layer.as_str(),
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        color.to_css()
                    );
                }
                ExecDrawCall::GdiGradientFill {
                    rect,
                    start_color,
                    end_color,
                    direction,
                } => {
                    let dir = match direction {
                        GradientDir::Horizontal => "to right",
                        GradientDir::Vertical => "to bottom",
                    };
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"GdiGradientFill\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;background:linear-gradient({},{},{});\"></div>",
                        hwnd,
                        layer.as_str(),
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        dir,
                        start_color.to_css(),
                        end_color.to_css()
                    );
                }
                ExecDrawCall::GdiRoundRect {
                    rect,
                    radius_x,
                    radius_y,
                    fill,
                    stroke,
                    stroke_width,
                } => {
                    let border = match stroke {
                        Some(c) if *stroke_width > 0 => {
                            format!("border:{}px solid {};", stroke_width, c.to_css())
                        }
                        _ => String::new(),
                    };
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"GdiRoundRect\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;border-radius:{}px/{}px;background:{};{}\"></div>",
                        hwnd,
                        layer.as_str(),
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        (*radius_x).max(0),
                        (*radius_y).max(0),
                        fill.to_css(),
                        border
                    );
                }
                ExecDrawCall::GdiLine {
                    x0,
                    y0,
                    x1,
                    y1,
                    color,
                    thickness,
                } => {
                    let min_x = (*x0).min(*x1);
                    let min_y = (*y0).min(*y1);
                    let w = (*x1 - *x0).abs().max(*thickness).max(1);
                    let h = (*y1 - *y0).abs().max(*thickness).max(1);
                    let _ = writeln!(
                        out,
                        "<svg class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"GdiLine\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;\" viewBox=\"0 0 {} {}\"><line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"{}\" stroke-width=\"{}\"/></svg>",
                        hwnd,
                        layer.as_str(),
                        min_x,
                        min_y,
                        w,
                        h,
                        w,
                        h,
                        x0 - min_x,
                        y0 - min_y,
                        x1 - min_x,
                        y1 - min_y,
                        color.to_css(),
                        (*thickness).max(1)
                    );
                }
                ExecDrawCall::GdiExtTextOutW {
                    rect,
                    text,
                    font_face,
                    font_pt,
                    weight,
                    italic,
                    color,
                    dt_flags,
                    shadow,
                    ..
                } => {
                    let align = text_align_css(*dt_flags);
                    let valign = if (*dt_flags & dt::DT_VCENTER) != 0 {
                        "display:flex;align-items:center;"
                    } else {
                        ""
                    };
                    let style_italic = if *italic { "font-style:italic;" } else { "" };
                    let shadow_css = shadow_to_css(*shadow);
                    let _ = writeln!(
                        out,
                        "<span class=\"vwin-text\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"GdiExtTextOutW\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;font-family:'{}',{};font-size:{}pt;font-weight:{};{}color:{};text-align:{};{}{}\">{}</span>",
                        hwnd,
                        layer.as_str(),
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        escape_html(font_face),
                        opts.edition.default_font_stack(),
                        font_pt,
                        weight,
                        style_italic,
                        color.to_css(),
                        align,
                        valign,
                        shadow_css,
                        escape_html(text)
                    );
                }
                ExecDrawCall::GdiBitBlt { dst, rop: rop_code, .. } => {
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"GdiBitBlt\" data-rop=\"0x{:08x}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;\"></div>",
                        hwnd,
                        layer.as_str(),
                        rop_code,
                        dst.left,
                        dst.top,
                        dst.width(),
                        dst.height()
                    );
                }
                ExecDrawCall::GdiAlphaBlend {
                    dst,
                    source_constant_alpha,
                    ..
                } => {
                    let opacity_pct = (*source_constant_alpha as u32 * 1000 + 127) / 255;
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"GdiAlphaBlend\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;opacity:{}.{:03};\"></div>",
                        hwnd,
                        layer.as_str(),
                        dst.left,
                        dst.top,
                        dst.width(),
                        dst.height(),
                        opacity_pct / 1000,
                        opacity_pct % 1000
                    );
                }
                ExecDrawCall::UserDrawEdge {
                    rect,
                    edge: edge_flags,
                    flags,
                    face_color,
                } => {
                    let bg = if (*flags & edge::BF_MIDDLE) != 0 {
                        format!(
                            "background:{};",
                            face_color.unwrap_or(sys_color::COLOR_3DFACE).to_css()
                        )
                    } else {
                        String::new()
                    };
                    let shadow = draw_edge_css(*edge_flags, *flags);
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"UserDrawEdge\" data-part=\"edge\" data-state=\"0x{:x}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;{}{}\"></div>",
                        hwnd,
                        layer.as_str(),
                        edge_flags,
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        bg,
                        shadow
                    );
                }
                ExecDrawCall::UserDrawFrameControl {
                    rect,
                    control_type,
                    state,
                } => {
                    let (part, glyph) = dfc_html_descriptor(*control_type, *state);
                    let pushed = (*state & dfc::DFCS_PUSHED) != 0;
                    let edge_css = if pushed {
                        draw_edge_css(edge::EDGE_SUNKEN, edge::BF_RECT)
                    } else {
                        draw_edge_css(edge::EDGE_RAISED, edge::BF_RECT)
                    };
                    let _ = writeln!(
                        out,
                        "<button type=\"button\" class=\"vwin-node vwin-btn\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"UserDrawFrameControl\" data-part=\"{}\" data-state=\"0x{:x}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;background:{};border:0;padding:0;{}\">{}</button>",
                        hwnd,
                        layer.as_str(),
                        part,
                        state,
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        sys_color::COLOR_3DFACE.to_css(),
                        edge_css,
                        glyph
                    );
                }
                ExecDrawCall::UserDrawIconEx {
                    rect,
                    icon,
                    icon_id,
                } => {
                    let svg = icon_to_inline_svg(icon);
                    let _ = writeln!(
                        out,
                        "<span class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"UserDrawIconEx\" data-part=\"icon-{}\" data-state=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;\">{}</span>",
                        hwnd,
                        layer.as_str(),
                        icon.name(),
                        icon_id,
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        svg
                    );
                }
                ExecDrawCall::UxDrawThemeBackground {
                    rect,
                    style,
                    class,
                    part_id,
                    state_id,
                } => {
                    let css = theme_part_css(*style, *class, *part_id, *state_id);
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"UxDrawThemeBackground\" data-part=\"{}:{}\" data-state=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;{}\"></div>",
                        hwnd,
                        layer.as_str(),
                        class.as_str(),
                        part_id,
                        state_id,
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        css
                    );
                }
                ExecDrawCall::UxDrawThemeTextEx {
                    rect,
                    class,
                    part_id,
                    state_id,
                    text,
                    font_face,
                    font_pt,
                    weight,
                    color,
                    dt_flags,
                    glow_size,
                    glow_color,
                    shadow_offset,
                    shadow_color,
                    ..
                } => {
                    let shadow = if *glow_size > 0 {
                        Some(TextShadowSpec::RadialGlow {
                            radius: *glow_size,
                            color: glow_color.unwrap_or(Rgba::rgba(255, 255, 255, 220)),
                        })
                    } else if let Some((dx, dy)) = *shadow_offset {
                        Some(TextShadowSpec::DropShadow {
                            dx,
                            dy,
                            color: shadow_color.unwrap_or(Rgba::rgba(0, 0, 0, 150)),
                        })
                    } else {
                        None
                    };
                    let align = text_align_css(*dt_flags);
                    let shadow_css = shadow_to_css(shadow);
                    let _ = writeln!(
                        out,
                        "<span class=\"vwin-text\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"UxDrawThemeTextEx\" data-part=\"{}:{}\" data-state=\"{}\" data-glow=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;font-family:'{}',{};font-size:{}pt;font-weight:{};color:{};text-align:{};{}\">{}</span>",
                        hwnd,
                        layer.as_str(),
                        class.as_str(),
                        part_id,
                        state_id,
                        glow_size,
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        escape_html(font_face),
                        opts.edition.default_font_stack(),
                        font_pt,
                        weight,
                        color.to_css(),
                        align,
                        shadow_css,
                        escape_html(text)
                    );
                }
                ExecDrawCall::DwmExtendFrame {
                    hwnd: ext_hwnd,
                    left,
                    right,
                    top,
                    bottom,
                } => {
                    let _ = writeln!(
                        out,
                        "<meta data-hwnd=\"0x{:x}\" data-layer=\"glass\" data-call=\"DwmExtendFrame\" data-margins=\"{},{},{},{}\">",
                        ext_hwnd, left, right, top, bottom
                    );
                }
                ExecDrawCall::DwmCompositeGlass {
                    rect,
                    blur_radius,
                    tint_color,
                    tint_alpha,
                    reflection_intensity,
                    corner_radius,
                    active,
                } => {
                    let tint = Rgba::rgba(tint_color.r, tint_color.g, tint_color.b, *tint_alpha);
                    let streak_alpha = (*reflection_intensity as u32 * 1000 / 255).min(1000);
                    let border_col = if *active {
                        "rgba(255,255,255,0.65)"
                    } else {
                        "rgba(255,255,255,0.35)"
                    };
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node vwin-glass\" data-hwnd=\"0x{:x}\" data-layer=\"glass\" data-call=\"DwmCompositeGlass\" data-part=\"aero-glass\" data-state=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;--blur:{}px;border-radius:{}px;background:linear-gradient(125deg,rgba(255,255,255,0.{:03}) 0%,transparent 38%,rgba(255,255,255,0.{:03}) 52%,transparent 70%),{};box-shadow:inset 0 0 0 1px {};border:1px solid rgba(28,44,64,0.78);\"></div>",
                        hwnd,
                        if *active { "active" } else { "inactive" },
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        blur_radius,
                        corner_radius,
                        streak_alpha / 2,
                        streak_alpha / 3,
                        tint.to_css(),
                        border_col
                    );
                }
                ExecDrawCall::ComCtlTreeRow {
                    rect,
                    depth,
                    indent_px,
                    has_children,
                    expanded,
                    selected,
                    glyph_style,
                    icon,
                    label,
                    font_face,
                    font_pt,
                } => {
                    let pad = (*depth as i32).saturating_mul(*indent_px);
                    let glyph = if !*has_children {
                        ""
                    } else {
                        match (glyph_style, *expanded) {
                            (TreeGlyphStyle::ClassicPlusMinus, true) => "[-]",
                            (TreeGlyphStyle::ClassicPlusMinus, false) => "[+]",
                            (TreeGlyphStyle::AeroTriangles, true) => "&#9698;",
                            (TreeGlyphStyle::AeroTriangles, false) => "&#9655;",
                        }
                    };
                    let bg = if *selected {
                        "background:#316ac5;color:#ffffff;"
                    } else {
                        "color:#000000;"
                    };
                    let _ = writeln!(
                        out,
                        "<div class=\"vwin-node vwin-row\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"ComCtlTreeRow\" data-part=\"tree-item\" data-state=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;padding-left:{}px;font-family:'{}',{};font-size:{}pt;{}\"><span class=\"vwin-glyph\">{}</span>{}<span>{}</span></div>",
                        hwnd,
                        layer.as_str(),
                        if *selected { "selected" } else { "normal" },
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        pad,
                        escape_html(font_face),
                        opts.edition.default_font_stack(),
                        font_pt,
                        bg,
                        glyph,
                        icon_to_inline_svg(icon),
                        escape_html(label)
                    );
                }
                ExecDrawCall::ComCtlListRow {
                    rect,
                    columns,
                    icon,
                    selected,
                    alternate_stripe,
                    font_face,
                    font_pt,
                } => {
                    let bg = if *selected {
                        "background:#316ac5;color:#ffffff;"
                    } else if *alternate_stripe {
                        "background:#f7f9fc;color:#000000;"
                    } else {
                        "background:#ffffff;color:#000000;"
                    };
                    let _ = write!(
                        out,
                        "<div class=\"vwin-node vwin-row\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"ComCtlListRow\" data-part=\"list-item\" data-state=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;font-family:'{}',{};font-size:{}pt;{}\">",
                        hwnd,
                        layer.as_str(),
                        if *selected { "selected" } else { "normal" },
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        escape_html(font_face),
                        opts.edition.default_font_stack(),
                        font_pt,
                        bg
                    );
                    if let Some(ic) = icon {
                        out.push_str(icon_to_inline_svg(ic));
                    }
                    for (col_w, text) in columns {
                        let _ = write!(
                            out,
                            "<span style=\"display:inline-block;width:{}px;overflow:hidden;text-overflow:ellipsis;\">{}</span>",
                            (*col_w).max(0),
                            escape_html(text)
                        );
                    }
                    out.push_str("</div>\n");
                }
                ExecDrawCall::ComCtlStatusBar {
                    rect,
                    panes,
                    size_grip,
                    font_face,
                    font_pt,
                    ..
                } => {
                    let _ = write!(
                        out,
                        "<div class=\"vwin-node vwin-status\" data-hwnd=\"0x{:x}\" data-layer=\"{}\" data-call=\"ComCtlStatusBar\" data-part=\"status-bar\" data-state=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px;background:{};font-family:'{}',{};font-size:{}pt;\">",
                        hwnd,
                        layer.as_str(),
                        if *size_grip { "sizegrip" } else { "plain" },
                        rect.left,
                        rect.top,
                        rect.width(),
                        rect.height(),
                        sys_color::COLOR_3DFACE.to_css(),
                        escape_html(font_face),
                        opts.edition.default_font_stack(),
                        font_pt
                    );
                    for pane in panes {
                        let border = if pane.sunken {
                            "box-shadow:inset 1px 1px 0 #808080,inset -1px -1px 0 #ffffff;"
                        } else {
                            ""
                        };
                        let _ = write!(
                            out,
                            "<span style=\"display:inline-flex;align-items:center;width:{}px;padding:0 4px;{}\">{}</span>",
                            pane.width.max(0),
                            border,
                            escape_html(&pane.text)
                        );
                    }
                    out.push_str("</div>\n");
                }
            }
        }

        while open_clips > 0 {
            out.push_str("</div>\n");
            open_clips -= 1;
        }
        out.push_str("</div>\n");
        out
    }

    #[inline]
    fn active_clip(&self, fallback: Rect) -> Rect {
        self.clip_stack.last().copied().unwrap_or(fallback)
    }
}

// ============================================================================
// Edition Parity Validator (`audit_draw_stream`)
// ============================================================================

/// Severity of a parity audit finding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParityViolationSeverity {
    Error,
    Warning,
}

/// Single parity invariant violation detected in a draw-call stream.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParityViolation {
    pub code: String,
    pub severity: ParityViolationSeverity,
    pub call_index: Option<usize>,
    pub expected: String,
    pub actual: String,
    pub message: String,
}

/// Structured report returned by `audit_draw_stream`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParityAuditReport {
    pub edition: WindowsEdition,
    pub passed: bool,
    pub total_calls: usize,
    pub detected_border_width: Option<i32>,
    pub detected_caption_height: Option<i32>,
    pub detected_button_size: Option<(i32, i32)>,
    pub detected_icon_offset: Option<(i32, i32)>,
    pub detected_glow_size: Option<u8>,
    pub has_dwm_glass: bool,
    pub forbidden_string_hits: Vec<(usize, String)>,
    pub violations: Vec<ParityViolation>,
}

/// Expected edition chrome invariants.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EditionParitySpec {
    pub border_width: i32,
    pub caption_height: i32,
    pub caption_button_size: (i32, i32),
    pub icon_offset: Option<(i32, i32)>,
    pub required_glow_size: Option<u8>,
    pub requires_dwm_glass: bool,
    pub requires_dfc_caption: bool,
}

impl EditionParitySpec {
    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Classic95
            | WindowsEdition::Classic98
            | WindowsEdition::Classic2000 => Self {
                border_width: 4,
                caption_height: 19,
                caption_button_size: (16, 14),
                icon_offset: None,
                required_glow_size: None,
                requires_dwm_glass: false,
                requires_dfc_caption: true,
            },
            WindowsEdition::XpLunaBlue
            | WindowsEdition::XpLunaOlive
            | WindowsEdition::XpLunaSilver => Self {
                border_width: 4,
                caption_height: 30,
                caption_button_size: (21, 21),
                icon_offset: None,
                required_glow_size: None,
                requires_dwm_glass: false,
                requires_dfc_caption: false,
            },
            WindowsEdition::VistaAero | WindowsEdition::Win7Aero => Self {
                border_width: 8,
                caption_height: 29,
                caption_button_size: (29, 20),
                icon_offset: Some((10, 6)),
                required_glow_size: Some(12),
                requires_dwm_glass: true,
                requires_dfc_caption: false,
            },
            WindowsEdition::Win10 | WindowsEdition::Win11 => Self {
                border_width: 1,
                caption_height: 32,
                caption_button_size: (46, 32),
                icon_offset: None,
                required_glow_size: None,
                requires_dwm_glass: false,
                requires_dfc_caption: false,
            },
        }
    }
}

/// Forbidden invented branding or placeholder strings that must never appear in authentic Windows UI.
const FORBIDDEN_STRINGS: &[&str] = &[
    "100% rust",
    "vibedos",
    "vibeos",
    "vibebox",
    "vibenative",
    "vibewin",
    "lorem ipsum",
];

/// Audits any `&[ExecDrawCall]` stream against exact Windows edition invariants
/// (border thickness, caption height, caption button dimensions, icon placement,
/// Aero `DTT_GLOWSIZE=12`, DWM glass presence, balanced `SaveDc`/`RestoreDc`,
/// and zero invented branding strings).
pub fn audit_draw_stream(
    calls: &[ExecDrawCall],
    edition: WindowsEdition,
) -> ParityAuditReport {
    let spec = EditionParitySpec::for_edition(edition);
    let mut violations = Vec::new();
    let mut forbidden_string_hits = Vec::new();

    let mut frame_rect: Option<Rect> = None;
    let mut detected_border_width: Option<i32> = None;
    let mut detected_caption_height: Option<i32> = None;
    let mut detected_button_size: Option<(i32, i32)> = None;
    let mut detected_icon_offset: Option<(i32, i32)> = None;
    let mut detected_glow_size: Option<u8> = None;
    let mut has_dwm_glass = false;
    let mut has_dfc_caption = false;
    let mut layer = DrawLayer::Client;
    let mut dc_depth: i32 = 0;

    for (idx, call) in calls.iter().enumerate() {
        match call {
            ExecDrawCall::SaveDc => dc_depth += 1,
            ExecDrawCall::RestoreDc => {
                dc_depth -= 1;
                if dc_depth < 0 {
                    violations.push(ParityViolation {
                        code: "DC_UNDERFLOW".to_string(),
                        severity: ParityViolationSeverity::Error,
                        call_index: Some(idx),
                        expected: "dc_depth >= 0".to_string(),
                        actual: format!("{}", dc_depth),
                        message: "RestoreDc called without matching SaveDc".to_string(),
                    });
                    dc_depth = 0;
                }
            }
            ExecDrawCall::SetContext { layer: l, .. } => {
                layer = *l;
            }
            ExecDrawCall::DwmCompositeGlass { rect, .. } => {
                has_dwm_glass = true;
                if frame_rect.is_none() {
                    frame_rect = Some(*rect);
                }
            }
            ExecDrawCall::UserDrawEdge { rect, .. } => {
                if layer == DrawLayer::Frame && frame_rect.is_none() {
                    frame_rect = Some(*rect);
                }
            }
            ExecDrawCall::GdiFillRect { rect, .. } => {
                if layer == DrawLayer::Frame && frame_rect.is_none() {
                    frame_rect = Some(*rect);
                } else if layer == DrawLayer::Caption && detected_caption_height.is_none() {
                    detected_caption_height = Some(rect.height());
                    if let Some(fr) = frame_rect {
                        let bw = rect.left - fr.left;
                        if bw > 0 && detected_border_width.is_none() {
                            detected_border_width = Some(bw);
                        }
                    }
                } else if layer == DrawLayer::Client && detected_border_width.is_none() {
                    if let Some(fr) = frame_rect {
                        let bw = rect.left - fr.left;
                        if bw > 0 {
                            detected_border_width = Some(bw);
                        }
                    }
                }
            }
            ExecDrawCall::GdiGradientFill { rect, .. } => {
                if layer == DrawLayer::Caption && detected_caption_height.is_none() {
                    detected_caption_height = Some(rect.height());
                    if let Some(fr) = frame_rect {
                        let bw = rect.left - fr.left;
                        if bw > 0 && detected_border_width.is_none() {
                            detected_border_width = Some(bw);
                        }
                    }
                }
            }
            ExecDrawCall::GdiRoundRect { rect, stroke_width, .. } => {
                if layer == DrawLayer::Frame && frame_rect.is_none() {
                    frame_rect = Some(*rect);
                    if *stroke_width > 0 && detected_border_width.is_none() {
                        detected_border_width = Some(*stroke_width);
                    }
                }
            }
            ExecDrawCall::UxDrawThemeBackground {
                rect,
                class,
                part_id,
                ..
            } => {
                if *class == ThemeClass::Window {
                    match *part_id {
                        wp::WP_CAPTION => {
                            if detected_caption_height.is_none() {
                                detected_caption_height = Some(rect.height());
                            }
                            if frame_rect.is_none() {
                                frame_rect = Some(*rect);
                            }
                        }
                        wp::WP_FRAMELEFT | wp::WP_FRAMERIGHT => {
                            if detected_border_width.is_none() {
                                detected_border_width = Some(rect.width());
                            }
                        }
                        wp::WP_FRAMEBOTTOM => {
                            if detected_border_width.is_none() {
                                detected_border_width = Some(rect.height());
                            }
                        }
                        wp::WP_CLOSEBUTTON
                        | wp::WP_MAXBUTTON
                        | wp::WP_MINBUTTON
                        | wp::WP_RESTOREBUTTON => {
                            if detected_button_size.is_none() {
                                detected_button_size = Some((rect.width(), rect.height()));
                            }
                        }
                        _ => {}
                    }
                }
            }
            ExecDrawCall::UserDrawFrameControl {
                rect,
                control_type,
                ..
            } => {
                if *control_type == dfc::DFC_CAPTION {
                    has_dfc_caption = true;
                    if detected_button_size.is_none() {
                        detected_button_size = Some((rect.width(), rect.height()));
                    }
                }
            }
            ExecDrawCall::UserDrawIconEx { rect, .. } => {
                if layer == DrawLayer::Caption && detected_icon_offset.is_none() {
                    if let Some(fr) = frame_rect {
                        detected_icon_offset = Some((rect.left - fr.left, rect.top - fr.top));
                    } else {
                        detected_icon_offset = Some((rect.left, rect.top));
                    }
                }
            }
            ExecDrawCall::UxDrawThemeTextEx {
                text, glow_size, ..
            } => {
                if *glow_size > 0 && detected_glow_size.is_none() {
                    detected_glow_size = Some(*glow_size);
                }
                check_forbidden_text(idx, text, &mut forbidden_string_hits, &mut violations);
            }
            ExecDrawCall::GdiExtTextOutW { text, shadow, .. } => {
                if let Some(TextShadowSpec::RadialGlow { radius, .. }) = shadow {
                    if *radius > 0 && detected_glow_size.is_none() {
                        detected_glow_size = Some(*radius);
                    }
                }
                check_forbidden_text(idx, text, &mut forbidden_string_hits, &mut violations);
            }
            ExecDrawCall::ComCtlTreeRow { label, .. } => {
                check_forbidden_text(idx, label, &mut forbidden_string_hits, &mut violations);
            }
            ExecDrawCall::ComCtlListRow { columns, .. } => {
                for (_, text) in columns {
                    check_forbidden_text(idx, text, &mut forbidden_string_hits, &mut violations);
                }
            }
            ExecDrawCall::ComCtlStatusBar { panes, .. } => {
                for pane in panes {
                    check_forbidden_text(idx, &pane.text, &mut forbidden_string_hits, &mut violations);
                }
            }
            _ => {}
        }
    }

    if dc_depth != 0 {
        violations.push(ParityViolation {
            code: "DC_UNBALANCED".to_string(),
            severity: ParityViolationSeverity::Error,
            call_index: None,
            expected: "0".to_string(),
            actual: format!("{}", dc_depth),
            message: "Unbalanced SaveDc/RestoreDc stack at end of stream".to_string(),
        });
    }

    if let Some(actual_border) = detected_border_width {
        if actual_border != spec.border_width {
            violations.push(ParityViolation {
                code: "BORDER_WIDTH_MISMATCH".to_string(),
                severity: ParityViolationSeverity::Error,
                call_index: None,
                expected: format!("{}px", spec.border_width),
                actual: format!("{}px", actual_border),
                message: format!(
                    "{} requires border={}px, got {}px",
                    edition.as_str(),
                    spec.border_width,
                    actual_border
                ),
            });
        }
    }

    if let Some(actual_caption) = detected_caption_height {
        if actual_caption != spec.caption_height {
            violations.push(ParityViolation {
                code: "CAPTION_HEIGHT_MISMATCH".to_string(),
                severity: ParityViolationSeverity::Error,
                call_index: None,
                expected: format!("{}px", spec.caption_height),
                actual: format!("{}px", actual_caption),
                message: format!(
                    "{} requires caption={}px, got {}px",
                    edition.as_str(),
                    spec.caption_height,
                    actual_caption
                ),
            });
        }
    }

    if let Some(actual_btn) = detected_button_size {
        if actual_btn != spec.caption_button_size {
            violations.push(ParityViolation {
                code: "CAPTION_BUTTON_SIZE_MISMATCH".to_string(),
                severity: ParityViolationSeverity::Error,
                call_index: None,
                expected: format!("{}x{}", spec.caption_button_size.0, spec.caption_button_size.1),
                actual: format!("{}x{}", actual_btn.0, actual_btn.1),
                message: format!(
                    "{} requires caption button {}x{}, got {}x{}",
                    edition.as_str(),
                    spec.caption_button_size.0,
                    spec.caption_button_size.1,
                    actual_btn.0,
                    actual_btn.1
                ),
            });
        }
    }

    if let Some(expected_icon) = spec.icon_offset {
        match detected_icon_offset {
            Some(actual_icon) if actual_icon == expected_icon => {}
            Some(actual_icon) => {
                violations.push(ParityViolation {
                    code: "ICON_OFFSET_MISMATCH".to_string(),
                    severity: ParityViolationSeverity::Error,
                    call_index: None,
                    expected: format!("({},{})", expected_icon.0, expected_icon.1),
                    actual: format!("({},{})", actual_icon.0, actual_icon.1),
                    message: format!(
                        "{} requires caption icon at ({},{}), got ({},{})",
                        edition.as_str(),
                        expected_icon.0,
                        expected_icon.1,
                        actual_icon.0,
                        actual_icon.1
                    ),
                });
            }
            None => {
                violations.push(ParityViolation {
                    code: "ICON_MISSING".to_string(),
                    severity: ParityViolationSeverity::Warning,
                    call_index: None,
                    expected: format!("({},{})", expected_icon.0, expected_icon.1),
                    actual: "none".to_string(),
                    message: format!("{} caption icon not found in stream", edition.as_str()),
                });
            }
        }
    }

    if let Some(req_glow) = spec.required_glow_size {
        match detected_glow_size {
            Some(g) if g == req_glow => {}
            Some(g) => {
                violations.push(ParityViolation {
                    code: "GLOW_SIZE_MISMATCH".to_string(),
                    severity: ParityViolationSeverity::Error,
                    call_index: None,
                    expected: format!("DTT_GLOWSIZE={}", req_glow),
                    actual: format!("DTT_GLOWSIZE={}", g),
                    message: format!(
                        "{} requires DTT_GLOWSIZE={}, got {}",
                        edition.as_str(),
                        req_glow,
                        g
                    ),
                });
            }
            None => {
                violations.push(ParityViolation {
                    code: "GLOW_SIZE_MISSING".to_string(),
                    severity: ParityViolationSeverity::Error,
                    call_index: None,
                    expected: format!("DTT_GLOWSIZE={}", req_glow),
                    actual: "none".to_string(),
                    message: format!("{} requires DTT_GLOWSIZE={}", edition.as_str(), req_glow),
                });
            }
        }
    }

    if spec.requires_dwm_glass && !has_dwm_glass {
        violations.push(ParityViolation {
            code: "DWM_GLASS_MISSING".to_string(),
            severity: ParityViolationSeverity::Error,
            call_index: None,
            expected: "DwmCompositeGlass".to_string(),
            actual: "none".to_string(),
            message: format!("{} requires DwmCompositeGlass call", edition.as_str()),
        });
    }

    if spec.requires_dfc_caption && !has_dfc_caption {
        violations.push(ParityViolation {
            code: "DFC_CAPTION_MISSING".to_string(),
            severity: ParityViolationSeverity::Error,
            call_index: None,
            expected: "UserDrawFrameControl(DFC_CAPTION)".to_string(),
            actual: "none".to_string(),
            message: format!(
                "{} requires UserDrawFrameControl(DFC_CAPTION) buttons",
                edition.as_str()
            ),
        });
    }

    let passed = !violations
        .iter()
        .any(|v| v.severity == ParityViolationSeverity::Error);

    ParityAuditReport {
        edition,
        passed,
        total_calls: calls.len(),
        detected_border_width,
        detected_caption_height,
        detected_button_size,
        detected_icon_offset,
        detected_glow_size,
        has_dwm_glass,
        forbidden_string_hits,
        violations,
    }
}

fn check_forbidden_text(
    call_index: usize,
    text: &str,
    hits: &mut Vec<(usize, String)>,
    violations: &mut Vec<ParityViolation>,
) {
    let lower = text.to_ascii_lowercase();
    for needle in FORBIDDEN_STRINGS {
        if lower.contains(needle) {
            hits.push((call_index, text.to_string()));
            violations.push(ParityViolation {
                code: "FORBIDDEN_BRANDING_STRING".to_string(),
                severity: ParityViolationSeverity::Error,
                call_index: Some(call_index),
                expected: "authentic Windows UI string".to_string(),
                actual: text.to_string(),
                message: format!("Forbidden invented string '{}' matched in '{}'", needle, text),
            });
            break;
        }
    }
}

// ============================================================================
// Canonical Edition Window Frame Builders
// ============================================================================

/// Builds a canonical Windows Classic (95/98/2000) window draw-call stream
/// (`border=4`, `caption=19`, `16x14` `DFC_CAPTION` Marlett buttons).
pub fn build_classic_window_stream(hwnd: u32, rect: Rect, title: &str) -> Vec<ExecDrawCall> {
    let mut calls = Vec::new();
    let border = 4;
    let caption_h = 19;

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Frame,
    });
    calls.push(ExecDrawCall::UserDrawEdge {
        rect,
        edge: edge::EDGE_RAISED,
        flags: edge::BF_RECT | edge::BF_MIDDLE,
        face_color: Some(sys_color::COLOR_3DFACE),
    });

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Caption,
    });
    let cap_rect = Rect::from_xywh(
        rect.left + border,
        rect.top + border,
        rect.width() - border * 2,
        caption_h,
    );
    calls.push(ExecDrawCall::GdiGradientFill {
        rect: cap_rect,
        start_color: sys_color::COLOR_ACTIVECAPTION,
        end_color: sys_color::COLOR_GRADIENTACTIVECAPTION,
        direction: GradientDir::Horizontal,
    });
    calls.push(ExecDrawCall::UserDrawIconEx {
        rect: Rect::from_xywh(cap_rect.left + 2, cap_rect.top + 1, 16, 16),
        icon: IconKind::AppWindow,
        icon_id: 1,
    });
    calls.push(ExecDrawCall::GdiExtTextOutW {
        rect: Rect::new(cap_rect.left + 22, cap_rect.top, cap_rect.right - 56, cap_rect.bottom),
        text: title.to_string(),
        font_face: "Tahoma".to_string(),
        font_pt: 8,
        weight: 700,
        italic: false,
        color: sys_color::COLOR_CAPTIONTEXT,
        dt_flags: dt::DT_LEFT | dt::DT_VCENTER | dt::DT_SINGLELINE | dt::DT_END_ELLIPSIS,
        clip_rect: Some(cap_rect),
        shadow: None,
    });

    // Classic 16x14 caption buttons (Min, Max, Close).
    let btn_y = cap_rect.top + 2;
    let close_x = cap_rect.right - 18;
    let max_x = close_x - 18;
    let min_x = max_x - 16;
    calls.push(ExecDrawCall::UserDrawFrameControl {
        rect: Rect::from_xywh(min_x, btn_y, 16, 14),
        control_type: dfc::DFC_CAPTION,
        state: dfc::DFCS_CAPTIONMIN,
    });
    calls.push(ExecDrawCall::UserDrawFrameControl {
        rect: Rect::from_xywh(max_x, btn_y, 16, 14),
        control_type: dfc::DFC_CAPTION,
        state: dfc::DFCS_CAPTIONMAX,
    });
    calls.push(ExecDrawCall::UserDrawFrameControl {
        rect: Rect::from_xywh(close_x, btn_y, 16, 14),
        control_type: dfc::DFC_CAPTION,
        state: dfc::DFCS_CAPTIONCLOSE,
    });

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Client,
    });
    let client = Rect::new(
        rect.left + border,
        cap_rect.bottom + 1,
        rect.right - border,
        rect.bottom - border,
    );
    calls.push(ExecDrawCall::GdiFillRect {
        rect: client,
        color: sys_color::COLOR_WINDOW,
    });
    calls
}

/// Builds a canonical Windows XP Luna window draw-call stream
/// (`border=4`, `caption=30`, `21x21` UxTheme caption buttons).
pub fn build_xp_luna_window_stream(
    hwnd: u32,
    rect: Rect,
    title: &str,
    style: ThemeVisualStyle,
) -> Vec<ExecDrawCall> {
    let mut calls = Vec::new();
    let border = 4;
    let caption_h = 30;

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Frame,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(rect.left, rect.top, rect.width(), caption_h),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_CAPTION,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(rect.left, rect.top + caption_h, border, rect.height() - caption_h),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_FRAMELEFT,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(
            rect.right - border,
            rect.top + caption_h,
            border,
            rect.height() - caption_h,
        ),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_FRAMERIGHT,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(rect.left, rect.bottom - border, rect.width(), border),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_FRAMEBOTTOM,
        state_id: 1,
    });

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Caption,
    });
    calls.push(ExecDrawCall::UserDrawIconEx {
        rect: Rect::from_xywh(rect.left + 6, rect.top + 7, 16, 16),
        icon: IconKind::Folder,
        icon_id: 2,
    });
    calls.push(ExecDrawCall::UxDrawThemeTextEx {
        rect: Rect::from_xywh(rect.left + 26, rect.top + 4, rect.width() - 104, caption_h - 6),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_CAPTION,
        state_id: 1,
        text: title.to_string(),
        font_face: "Trebuchet MS".to_string(),
        font_pt: 10,
        weight: 700,
        color: Rgba::WHITE,
        dt_flags: dt::DT_LEFT | dt::DT_VCENTER | dt::DT_SINGLELINE,
        glow_size: 0,
        glow_color: None,
        shadow_offset: Some((1, 1)),
        shadow_color: Some(Rgba::rgba(10, 24, 106, 180)),
    });

    // XP Luna 21x21 caption buttons.
    let btn_y = rect.top + 5;
    let close_x = rect.right - 26;
    let max_x = close_x - 23;
    let min_x = max_x - 23;
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(min_x, btn_y, 21, 21),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_MINBUTTON,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(max_x, btn_y, 21, 21),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_MAXBUTTON,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(close_x, btn_y, 21, 21),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_CLOSEBUTTON,
        state_id: 1,
    });

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Client,
    });
    calls.push(ExecDrawCall::GdiFillRect {
        rect: Rect::new(
            rect.left + border,
            rect.top + caption_h,
            rect.right - border,
            rect.bottom - border,
        ),
        color: Rgba::WHITE,
    });
    calls
}

/// Builds a canonical Windows 7 Aero Glass window draw-call stream
/// (`border=8`, `caption=29`, `icon=(10,6)`, `DTT_GLOWSIZE=12`, `DwmCompositeGlass`).
pub fn build_win7_aero_window_stream(hwnd: u32, rect: Rect, title: &str) -> Vec<ExecDrawCall> {
    let mut calls = Vec::new();
    let border = 8;
    let caption_h = 29;

    calls.push(ExecDrawCall::DwmExtendFrame {
        hwnd,
        left: border,
        right: border,
        top: caption_h,
        bottom: border,
    });
    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Glass,
    });
    calls.push(ExecDrawCall::DwmCompositeGlass {
        rect,
        blur_radius: 4,
        tint_color: Rgba::rgb(116, 184, 252),
        tint_alpha: 112,
        reflection_intensity: 76,
        corner_radius: 6,
        active: true,
    });

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Caption,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(rect.left + border, rect.top, rect.width() - border * 2, caption_h),
        style: ThemeVisualStyle::AeroGlass,
        class: ThemeClass::Window,
        part_id: wp::WP_CAPTION,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UserDrawIconEx {
        rect: Rect::from_xywh(rect.left + 10, rect.top + 6, 16, 16),
        icon: IconKind::Computer,
        icon_id: 3,
    });
    calls.push(ExecDrawCall::UxDrawThemeTextEx {
        rect: Rect::from_xywh(rect.left + 32, rect.top + 4, rect.width() - 140, 20),
        style: ThemeVisualStyle::AeroGlass,
        class: ThemeClass::Window,
        part_id: wp::WP_CAPTION,
        state_id: 1,
        text: title.to_string(),
        font_face: "Segoe UI".to_string(),
        font_pt: 9,
        weight: 400,
        color: Rgba::BLACK,
        dt_flags: dt::DT_LEFT | dt::DT_VCENTER | dt::DT_SINGLELINE,
        glow_size: 12,
        glow_color: Some(Rgba::rgba(255, 255, 255, 220)),
        shadow_offset: None,
        shadow_color: None,
    });

    // Aero caption button cluster.
    let btn_y = rect.top + 1;
    let close_x = rect.right - border - 29;
    let max_x = close_x - 29;
    let min_x = max_x - 29;
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(min_x, btn_y, 29, 20),
        style: ThemeVisualStyle::AeroGlass,
        class: ThemeClass::Window,
        part_id: wp::WP_MINBUTTON,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(max_x, btn_y, 29, 20),
        style: ThemeVisualStyle::AeroGlass,
        class: ThemeClass::Window,
        part_id: wp::WP_MAXBUTTON,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(close_x, btn_y, 29, 20),
        style: ThemeVisualStyle::AeroGlass,
        class: ThemeClass::Window,
        part_id: wp::WP_CLOSEBUTTON,
        state_id: 1,
    });

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Client,
    });
    calls.push(ExecDrawCall::GdiFillRect {
        rect: Rect::new(
            rect.left + border,
            rect.top + caption_h,
            rect.right - border,
            rect.bottom - border,
        ),
        color: Rgba::WHITE,
    });
    calls
}

/// Builds a canonical Windows 10 / 11 window draw-call stream
/// (`border=1`, `caption=32`, `46x32` caption buttons).
pub fn build_win10_window_stream(
    hwnd: u32,
    rect: Rect,
    title: &str,
    style: ThemeVisualStyle,
) -> Vec<ExecDrawCall> {
    let mut calls = Vec::new();
    let border = 1;
    let caption_h = 32;

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Frame,
    });
    calls.push(ExecDrawCall::GdiRoundRect {
        rect,
        radius_x: if style == ThemeVisualStyle::Win11Mica { 8 } else { 0 },
        radius_y: if style == ThemeVisualStyle::Win11Mica { 8 } else { 0 },
        fill: Rgba::WHITE,
        stroke: Some(Rgba::rgb(24, 131, 215)),
        stroke_width: border,
    });

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Caption,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(rect.left + border, rect.top + border, rect.width() - border * 2, caption_h),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_CAPTION,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UserDrawIconEx {
        rect: Rect::from_xywh(rect.left + 10, rect.top + 8, 16, 16),
        icon: IconKind::AppWindow,
        icon_id: 4,
    });
    calls.push(ExecDrawCall::GdiExtTextOutW {
        rect: Rect::from_xywh(rect.left + 32, rect.top + 1, rect.width() - 180, caption_h),
        text: title.to_string(),
        font_face: "Segoe UI".to_string(),
        font_pt: 9,
        weight: 400,
        italic: false,
        color: Rgba::BLACK,
        dt_flags: dt::DT_LEFT | dt::DT_VCENTER | dt::DT_SINGLELINE,
        clip_rect: None,
        shadow: None,
    });

    // Win 10/11 46x32 caption buttons.
    let btn_y = rect.top + border;
    let close_x = rect.right - border - 46;
    let max_x = close_x - 46;
    let min_x = max_x - 46;
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(min_x, btn_y, 46, 32),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_MINBUTTON,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(max_x, btn_y, 46, 32),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_MAXBUTTON,
        state_id: 1,
    });
    calls.push(ExecDrawCall::UxDrawThemeBackground {
        rect: Rect::from_xywh(close_x, btn_y, 46, 32),
        style,
        class: ThemeClass::Window,
        part_id: wp::WP_CLOSEBUTTON,
        state_id: 1,
    });

    calls.push(ExecDrawCall::SetContext {
        hwnd,
        layer: DrawLayer::Client,
    });
    calls.push(ExecDrawCall::GdiFillRect {
        rect: Rect::new(
            rect.left + border,
            rect.top + border + caption_h,
            rect.right - border,
            rect.bottom - border,
        ),
        color: Rgba::WHITE,
    });
    calls
}

// ============================================================================
// RGBA32 Software Rasterizer Internals
// ============================================================================

#[inline]
fn record_dirty(stats: &mut ExecStats, r: Rect) {
    if r.is_empty() {
        return;
    }
    stats.dirty_rect = Some(match stats.dirty_rect {
        Some(existing) => existing.union(r),
        None => r,
    });
}

#[inline]
fn put_pixel(fb: &mut [u8], width: u32, height: u32, clip: Rect, x: i32, y: i32, color: Rgba) -> bool {
    if color.a == 0 || x < 0 || y < 0 || x >= width as i32 || y >= height as i32 || !clip.contains_point(x, y) {
        return false;
    }
    let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
    if idx + 3 >= fb.len() {
        return false;
    }
    if color.a == 255 {
        fb[idx] = color.r;
        fb[idx + 1] = color.g;
        fb[idx + 2] = color.b;
        fb[idx + 3] = 255;
    } else {
        let dst = Rgba::rgba(fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]);
        let blended = color.blend_over(dst);
        fb[idx] = blended.r;
        fb[idx + 1] = blended.g;
        fb[idx + 2] = blended.b;
        fb[idx + 3] = blended.a;
    }
    true
}

fn fill_rect_rgba(fb: &mut [u8], width: u32, height: u32, rect: Rect, color: Rgba) -> u64 {
    if rect.is_empty() || color.a == 0 {
        return 0;
    }
    let mut written = 0u64;
    let y0 = rect.top.max(0);
    let y1 = rect.bottom.min(height as i32);
    let x0 = rect.left.max(0);
    let x1 = rect.right.min(width as i32);
    for y in y0..y1 {
        let row_base = (y as usize) * (width as usize) * 4;
        for x in x0..x1 {
            let idx = row_base + (x as usize) * 4;
            if color.a == 255 {
                fb[idx] = color.r;
                fb[idx + 1] = color.g;
                fb[idx + 2] = color.b;
                fb[idx + 3] = 255;
            } else {
                let dst = Rgba::rgba(fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]);
                let out = color.blend_over(dst);
                fb[idx] = out.r;
                fb[idx + 1] = out.g;
                fb[idx + 2] = out.b;
                fb[idx + 3] = out.a;
            }
            written += 1;
        }
    }
    written
}

#[allow(clippy::too_many_arguments)]
fn gradient_fill_rgba(
    fb: &mut [u8],
    width: u32,
    height: u32,
    full: Rect,
    clipped: Rect,
    start: Rgba,
    end: Rgba,
    dir: GradientDir,
) -> u64 {
    if clipped.is_empty() {
        return 0;
    }
    let span = match dir {
        GradientDir::Horizontal => (full.width() - 1).max(1) as u32,
        GradientDir::Vertical => (full.height() - 1).max(1) as u32,
    };
    let mut written = 0u64;
    for y in clipped.top..clipped.bottom {
        let row_color = if dir == GradientDir::Vertical {
            Some(start.lerp(end, (y - full.top).max(0) as u32, span))
        } else {
            None
        };
        for x in clipped.left..clipped.right {
            let c = match row_color {
                Some(rc) => rc,
                None => start.lerp(end, (x - full.left).max(0) as u32, span),
            };
            if put_pixel(fb, width, height, clipped, x, y, c) {
                written += 1;
            }
        }
    }
    written
}

#[allow(clippy::too_many_arguments)]
fn round_rect_rgba(
    fb: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    clip: Rect,
    rx: i32,
    ry: i32,
    fill: Rgba,
    stroke: Option<Rgba>,
    stroke_width: i32,
) -> u64 {
    let clipped = rect.intersect(clip);
    if clipped.is_empty() {
        return 0;
    }
    let rx = rx.clamp(0, rect.width() / 2);
    let ry = ry.clamp(0, rect.height() / 2);
    let sw = stroke_width.max(0);
    let mut written = 0u64;

    for y in clipped.top..clipped.bottom {
        for x in clipped.left..clipped.right {
            if !inside_rounded_rect(rect, rx, ry, x, y) {
                continue;
            }
            let is_border = stroke.is_some()
                && sw > 0
                && !inside_rounded_rect(rect.inset(sw, sw), (rx - sw).max(0), (ry - sw).max(0), x, y);
            let col = if is_border {
                stroke.unwrap_or(fill)
            } else {
                fill
            };
            if put_pixel(fb, width, height, clip, x, y, col) {
                written += 1;
            }
        }
    }
    written
}

fn inside_rounded_rect(rect: Rect, rx: i32, ry: i32, x: i32, y: i32) -> bool {
    if !rect.contains_point(x, y) {
        return false;
    }
    if rx <= 0 || ry <= 0 {
        return true;
    }
    let dx = if x < rect.left + rx {
        rect.left + rx - x
    } else if x >= rect.right - rx {
        x - (rect.right - rx - 1)
    } else {
        0
    };
    let dy = if y < rect.top + ry {
        rect.top + ry - y
    } else if y >= rect.bottom - ry {
        y - (rect.bottom - ry - 1)
    } else {
        0
    };
    if dx == 0 || dy == 0 {
        return true;
    }
    let lhs = (dx as i64 * dx as i64) * (ry as i64 * ry as i64)
        + (dy as i64 * dy as i64) * (rx as i64 * rx as i64);
    let rhs = (rx as i64 * rx as i64) * (ry as i64 * ry as i64);
    lhs <= rhs
}

#[allow(clippy::too_many_arguments)]
fn draw_line_rgba(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    color: Rgba,
    thickness: i32,
) -> u64 {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let mut written = 0u64;
    let half = thickness / 2;

    loop {
        if thickness <= 1 {
            if put_pixel(fb, width, height, clip, x0, y0, color) {
                written += 1;
            }
        } else {
            for oy in -half..(-half + thickness) {
                for ox in -half..(-half + thickness) {
                    if put_pixel(fb, width, height, clip, x0 + ox, y0 + oy, color) {
                        written += 1;
                    }
                }
            }
        }
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = err * 2;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
    written
}

#[allow(clippy::too_many_arguments)]
fn bitblt_rgba(
    fb: &mut [u8],
    width: u32,
    height: u32,
    dst: Rect,
    clip: Rect,
    src_w: u32,
    src_h: u32,
    pixels: &[u8],
    rop_code: u32,
) -> u64 {
    let clipped = dst.intersect(clip);
    if clipped.is_empty() {
        return 0;
    }
    if rop_code == rop::BLACKNESS {
        return fill_rect_rgba(fb, width, height, clipped, Rgba::BLACK);
    }
    if rop_code == rop::WHITENESS {
        return fill_rect_rgba(fb, width, height, clipped, Rgba::WHITE);
    }
    if src_w == 0 || src_h == 0 || pixels.len() < (src_w as usize * src_h as usize * 4) {
        return 0;
    }
    let mut written = 0u64;
    for y in clipped.top..clipped.bottom {
        let sy = ((y - dst.top) as u32).min(src_h - 1);
        for x in clipped.left..clipped.right {
            let sx = ((x - dst.left) as u32).min(src_w - 1);
            let sidx = ((sy as usize) * (src_w as usize) + (sx as usize)) * 4;
            let didx = ((y as usize) * (width as usize) + (x as usize)) * 4;
            let (sr, sg, sb, sa) = (pixels[sidx], pixels[sidx + 1], pixels[sidx + 2], pixels[sidx + 3]);
            let (dr, dg, db) = (fb[didx], fb[didx + 1], fb[didx + 2]);
            let out = match rop_code {
                rop::SRCPAINT => Rgba::rgb(sr | dr, sg | dg, sb | db),
                rop::SRCAND => Rgba::rgb(sr & dr, sg & dg, sb & db),
                rop::SRCINVERT => Rgba::rgb(sr ^ dr, sg ^ dg, sb ^ db),
                rop::NOTSRCCOPY => Rgba::rgb(!sr, !sg, !sb),
                rop::DSTINVERT => Rgba::rgb(!dr, !dg, !db),
                _ => Rgba::rgba(sr, sg, sb, sa),
            };
            if put_pixel(fb, width, height, clip, x, y, out) {
                written += 1;
            }
        }
    }
    written
}

#[allow(clippy::too_many_arguments)]
fn alphablend_rgba(
    fb: &mut [u8],
    width: u32,
    height: u32,
    dst: Rect,
    clip: Rect,
    src_w: u32,
    src_h: u32,
    pixels: &[u8],
    const_alpha: u8,
) -> u64 {
    let clipped = dst.intersect(clip);
    if clipped.is_empty() || src_w == 0 || src_h == 0 || const_alpha == 0 {
        return 0;
    }
    if pixels.len() < (src_w as usize * src_h as usize * 4) {
        return 0;
    }
    let mut written = 0u64;
    let dw = dst.width().max(1) as u32;
    let dh = dst.height().max(1) as u32;
    for y in clipped.top..clipped.bottom {
        let sy = (((y - dst.top) as u32 * src_h) / dh).min(src_h - 1);
        for x in clipped.left..clipped.right {
            let sx = (((x - dst.left) as u32 * src_w) / dw).min(src_w - 1);
            let sidx = ((sy as usize) * (src_w as usize) + (sx as usize)) * 4;
            let a = ((pixels[sidx + 3] as u32 * const_alpha as u32 + 127) / 255) as u8;
            let col = Rgba::rgba(pixels[sidx], pixels[sidx + 1], pixels[sidx + 2], a);
            if put_pixel(fb, width, height, clip, x, y, col) {
                written += 1;
            }
        }
    }
    written
}

/// Exact NT 5.1 `user32!DrawEdge` (`drawedge.c`) 2px 3D bevel rasterizer.
#[allow(clippy::too_many_arguments)]
fn draw_edge_nt51(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    rect: Rect,
    edge_flags: u32,
    flags: u32,
    face_color: Rgba,
) -> u64 {
    let mut written = 0u64;
    let mut r = rect;

    if (flags & edge::BF_FLAT) != 0 {
        let col = if (flags & edge::BF_MONO) != 0 {
            Rgba::BLACK
        } else {
            sys_color::COLOR_3DSHADOW
        };
        written += draw_border_1px(fb, width, height, clip, r, flags, col, col);
        r = r.inset(1, 1);
        if (flags & edge::BF_MIDDLE) != 0 {
            written += fill_rect_rgba(fb, width, height, r.intersect(clip), face_color);
        }
        return written;
    }

    let soft = (flags & edge::BF_SOFT) != 0;
    let (outer_tl, outer_br) = if (edge_flags & edge::BDR_RAISEDOUTER) != 0 {
        (
            if soft {
                sys_color::COLOR_3DHILIGHT
            } else {
                sys_color::COLOR_3DLIGHT
            },
            sys_color::COLOR_3DDKSHADOW,
        )
    } else if (edge_flags & edge::BDR_SUNKENOUTER) != 0 {
        (
            if soft {
                sys_color::COLOR_3DDKSHADOW
            } else {
                sys_color::COLOR_3DSHADOW
            },
            sys_color::COLOR_3DHILIGHT,
        )
    } else {
        (Rgba::TRANSPARENT, Rgba::TRANSPARENT)
    };

    if outer_tl.a > 0 || outer_br.a > 0 {
        written += draw_border_1px(fb, width, height, clip, r, flags, outer_tl, outer_br);
        r = shrink_for_bf(r, flags);
    }

    let (inner_tl, inner_br) = if (edge_flags & edge::BDR_RAISEDINNER) != 0 {
        (
            if soft {
                sys_color::COLOR_3DLIGHT
            } else {
                sys_color::COLOR_3DHILIGHT
            },
            sys_color::COLOR_3DSHADOW,
        )
    } else if (edge_flags & edge::BDR_SUNKENINNER) != 0 {
        (
            if soft {
                sys_color::COLOR_3DSHADOW
            } else {
                sys_color::COLOR_3DDKSHADOW
            },
            sys_color::COLOR_3DLIGHT,
        )
    } else {
        (Rgba::TRANSPARENT, Rgba::TRANSPARENT)
    };

    if inner_tl.a > 0 || inner_br.a > 0 {
        written += draw_border_1px(fb, width, height, clip, r, flags, inner_tl, inner_br);
        r = shrink_for_bf(r, flags);
    }

    if (flags & edge::BF_MIDDLE) != 0 {
        written += fill_rect_rgba(fb, width, height, r.intersect(clip), face_color);
    }
    written
}

#[allow(clippy::too_many_arguments)]
fn draw_border_1px(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    r: Rect,
    flags: u32,
    tl: Rgba,
    br: Rgba,
) -> u64 {
    if r.is_empty() {
        return 0;
    }
    let mut written = 0u64;
    if (flags & edge::BF_TOP) != 0 {
        written += fill_rect_rgba(
            fb,
            width,
            height,
            Rect::new(r.left, r.top, r.right, r.top + 1).intersect(clip),
            tl,
        );
    }
    if (flags & edge::BF_LEFT) != 0 {
        written += fill_rect_rgba(
            fb,
            width,
            height,
            Rect::new(r.left, r.top, r.left + 1, r.bottom).intersect(clip),
            tl,
        );
    }
    if (flags & edge::BF_BOTTOM) != 0 {
        written += fill_rect_rgba(
            fb,
            width,
            height,
            Rect::new(r.left, r.bottom - 1, r.right, r.bottom).intersect(clip),
            br,
        );
    }
    if (flags & edge::BF_RIGHT) != 0 {
        written += fill_rect_rgba(
            fb,
            width,
            height,
            Rect::new(r.right - 1, r.top, r.right, r.bottom).intersect(clip),
            br,
        );
    }
    written
}

#[inline]
fn shrink_for_bf(r: Rect, flags: u32) -> Rect {
    Rect {
        left: r.left + if (flags & edge::BF_LEFT) != 0 { 1 } else { 0 },
        top: r.top + if (flags & edge::BF_TOP) != 0 { 1 } else { 0 },
        right: r.right - if (flags & edge::BF_RIGHT) != 0 { 1 } else { 0 },
        bottom: r.bottom - if (flags & edge::BF_BOTTOM) != 0 { 1 } else { 0 },
    }
}

/// Exact NT 5.1 `user32!DrawFrameControl` (`DFC_CAPTION`, `DFC_SCROLL`, `DFC_BUTTON`)
/// with pixel-accurate 9x9 Marlett glyphs.
fn draw_frame_control_nt51(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    rect: Rect,
    control_type: u32,
    state: u32,
) -> u64 {
    let mut written = 0u64;
    let pushed = (state & dfc::DFCS_PUSHED) != 0;
    let inactive = (state & dfc::DFCS_INACTIVE) != 0;
    let glyph_color = if inactive {
        sys_color::COLOR_GRAYTEXT
    } else {
        Rgba::BLACK
    };

    match control_type {
        dfc::DFC_CAPTION | dfc::DFC_SCROLL => {
            let e = if pushed { edge::EDGE_SUNKEN } else { edge::EDGE_RAISED };
            written += draw_edge_nt51(
                fb,
                width,
                height,
                clip,
                rect,
                e,
                edge::BF_RECT | edge::BF_MIDDLE,
                sys_color::COLOR_3DFACE,
            );
            let bitmap = if control_type == dfc::DFC_CAPTION {
                match state & 0x000F {
                    dfc::DFCS_CAPTIONMIN => &MARLETT_MIN,
                    dfc::DFCS_CAPTIONMAX => &MARLETT_MAX,
                    dfc::DFCS_CAPTIONRESTORE => &MARLETT_RESTORE,
                    dfc::DFCS_CAPTIONHELP => &MARLETT_HELP,
                    _ => &MARLETT_CLOSE,
                }
            } else {
                match state & 0x000F {
                    dfc::DFCS_SCROLLDOWN => &MARLETT_DOWN,
                    dfc::DFCS_SCROLLLEFT => &MARLETT_LEFT,
                    dfc::DFCS_SCROLLRIGHT => &MARLETT_RIGHT,
                    _ => &MARLETT_UP,
                }
            };
            let ox = rect.left + (rect.width() - 9) / 2 + if pushed { 1 } else { 0 };
            let oy = rect.top + (rect.height() - 9) / 2 + if pushed { 1 } else { 0 };
            written += blit_9x9_mask(fb, width, height, clip, ox, oy, bitmap, glyph_color);
        }
        dfc::DFC_BUTTON => {
            let kind = state & 0x001F;
            if kind == dfc::DFCS_BUTTONPUSH {
                let e = if pushed { edge::EDGE_SUNKEN } else { edge::EDGE_RAISED };
                written += draw_edge_nt51(
                    fb,
                    width,
                    height,
                    clip,
                    rect,
                    e,
                    edge::BF_RECT | edge::BF_MIDDLE,
                    sys_color::COLOR_3DFACE,
                );
            } else if kind == dfc::DFCS_BUTTONRADIO {
                let cx = rect.left + rect.width() / 2;
                let cy = rect.top + rect.height() / 2;
                let rad = (rect.width().min(rect.height()) / 2).max(4);
                written += round_rect_rgba(
                    fb,
                    width,
                    height,
                    Rect::from_xywh(cx - rad, cy - rad, rad * 2, rad * 2),
                    clip,
                    rad,
                    rad,
                    Rgba::WHITE,
                    Some(sys_color::COLOR_3DSHADOW),
                    1,
                );
                if (state & dfc::DFCS_CHECKED) != 0 {
                    written += fill_rect_rgba(
                        fb,
                        width,
                        height,
                        Rect::from_xywh(cx - 2, cy - 2, 4, 4).intersect(clip),
                        glyph_color,
                    );
                }
            } else {
                // Checkbox
                written += draw_edge_nt51(
                    fb,
                    width,
                    height,
                    clip,
                    rect,
                    edge::EDGE_SUNKEN,
                    edge::BF_RECT | edge::BF_MIDDLE,
                    Rgba::WHITE,
                );
                if (state & dfc::DFCS_CHECKED) != 0 {
                    let ox = rect.left + (rect.width() - 9) / 2;
                    let oy = rect.top + (rect.height() - 9) / 2;
                    written += blit_9x9_mask(fb, width, height, clip, ox, oy, &MARLETT_CHECK, glyph_color);
                }
            }
        }
        _ => {
            written += draw_edge_nt51(
                fb,
                width,
                height,
                clip,
                rect,
                edge::EDGE_RAISED,
                edge::BF_RECT | edge::BF_MIDDLE,
                sys_color::COLOR_3DFACE,
            );
        }
    }
    written
}

/// 9x9 Marlett glyph masks (MSB at bit 8).
const MARLETT_CLOSE: [u16; 9] = [
    0b000000000,
    0b011000110,
    0b001101100,
    0b000111000,
    0b000111000,
    0b001101100,
    0b011000110,
    0b000000000,
    0b000000000,
];

const MARLETT_MIN: [u16; 9] = [
    0b000000000,
    0b000000000,
    0b000000000,
    0b000000000,
    0b000000000,
    0b000000000,
    0b011111100,
    0b011111100,
    0b000000000,
];

const MARLETT_MAX: [u16; 9] = [
    0b111111111,
    0b111111111,
    0b100000001,
    0b100000001,
    0b100000001,
    0b100000001,
    0b100000001,
    0b111111111,
    0b000000000,
];

const MARLETT_RESTORE: [u16; 9] = [
    0b001111110,
    0b001111110,
    0b001000010,
    0b111111010,
    0b111111110,
    0b100001000,
    0b100001000,
    0b111111000,
    0b000000000,
];

const MARLETT_HELP: [u16; 9] = [
    0b001111000,
    0b011001100,
    0b000001100,
    0b000011000,
    0b000110000,
    0b000110000,
    0b000000000,
    0b000110000,
    0b000000000,
];

const MARLETT_UP: [u16; 9] = [
    0b000000000,
    0b000000000,
    0b000010000,
    0b000111000,
    0b001111100,
    0b011111110,
    0b000000000,
    0b000000000,
    0b000000000,
];

const MARLETT_DOWN: [u16; 9] = [
    0b000000000,
    0b000000000,
    0b011111110,
    0b001111100,
    0b000111000,
    0b000010000,
    0b000000000,
    0b000000000,
    0b000000000,
];

const MARLETT_LEFT: [u16; 9] = [
    0b000000000,
    0b000010000,
    0b000110000,
    0b001110000,
    0b011110000,
    0b001110000,
    0b000110000,
    0b000010000,
    0b000000000,
];

const MARLETT_RIGHT: [u16; 9] = [
    0b000000000,
    0b000100000,
    0b000110000,
    0b000111000,
    0b000111100,
    0b000111000,
    0b000110000,
    0b000100000,
    0b000000000,
];

const MARLETT_CHECK: [u16; 9] = [
    0b000000000,
    0b000000010,
    0b000000110,
    0b010001100,
    0b011011000,
    0b001110000,
    0b000100000,
    0b000000000,
    0b000000000,
];

#[allow(clippy::too_many_arguments)]
fn blit_9x9_mask(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    ox: i32,
    oy: i32,
    rows: &[u16; 9],
    color: Rgba,
) -> u64 {
    let mut written = 0u64;
    for (r, &bits) in rows.iter().enumerate() {
        for c in 0..9 {
            if (bits & (1u16 << (8 - c))) != 0 && put_pixel(fb, width, height, clip, ox + c, oy + r as i32, color) {
                written += 1;
            }
        }
    }
    written
}

/// Procedural Win32 icon renderer (16x16 / 32x32) or inline RGBA icon blit.
fn draw_icon_rgba(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    rect: Rect,
    icon: &IconKind,
) -> u64 {
    if let IconKind::CustomRgba {
        width: sw,
        height: sh,
        pixels,
    } = icon
    {
        return alphablend_rgba(fb, width, height, rect, clip, *sw, *sh, pixels, 255);
    }

    let (body, accent, border) = match icon {
        IconKind::Folder => (
            Rgba::rgb(245, 206, 98),
            Rgba::rgb(255, 232, 148),
            Rgba::rgb(176, 132, 40),
        ),
        IconKind::Computer => (
            Rgba::rgb(96, 152, 224),
            Rgba::rgb(218, 228, 240),
            Rgba::rgb(52, 74, 102),
        ),
        IconKind::Document => (
            Rgba::WHITE,
            Rgba::rgb(220, 228, 240),
            Rgba::rgb(112, 128, 148),
        ),
        IconKind::AppWindow => (
            Rgba::WHITE,
            Rgba::rgb(34, 98, 204),
            Rgba::rgb(46, 68, 104),
        ),
        IconKind::Drive => (
            Rgba::rgb(188, 196, 206),
            Rgba::rgb(96, 178, 92),
            Rgba::rgb(88, 96, 108),
        ),
        IconKind::Network => (
            Rgba::rgb(88, 162, 226),
            Rgba::rgb(120, 204, 114),
            Rgba::rgb(44, 88, 132),
        ),
        IconKind::Gear => (
            Rgba::rgb(156, 166, 180),
            Rgba::rgb(212, 218, 226),
            Rgba::rgb(72, 82, 96),
        ),
        IconKind::Warning => (
            Rgba::rgb(246, 204, 52),
            Rgba::BLACK,
            Rgba::rgb(168, 124, 16),
        ),
        IconKind::Error => (
            Rgba::rgb(214, 48, 42),
            Rgba::WHITE,
            Rgba::rgb(138, 24, 20),
        ),
        IconKind::Info => (
            Rgba::rgb(46, 126, 216),
            Rgba::WHITE,
            Rgba::rgb(24, 72, 138),
        ),
        IconKind::CustomRgba { .. } => unreachable!(),
    };

    let mut written = 0u64;
    let inner = rect.inset(1, 2);
    written += round_rect_rgba(fb, width, height, inner, clip, 2, 2, body, Some(border), 1);
    let band = Rect::from_xywh(inner.left + 1, inner.top + 1, inner.width() - 2, (inner.height() / 3).max(2));
    written += fill_rect_rgba(fb, width, height, band.intersect(clip), accent);
    written
}

/// Procedural UxTheme 9-slice part renderer for Luna Blue/Olive/Silver, Aero Glass,
/// Win 10 Fluent, and Win 11 Mica.
#[allow(clippy::too_many_arguments)]
fn draw_theme_background_nineslice(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    rect: Rect,
    style: ThemeVisualStyle,
    class: ThemeClass,
    part_id: i32,
    state_id: i32,
) -> u64 {
    let clipped = rect.intersect(clip);
    if clipped.is_empty() {
        return 0;
    }

    match (style, class, part_id) {
        (ThemeVisualStyle::LunaBlue, ThemeClass::Window, wp::WP_CAPTION) => {
            gradient_fill_rgba(
                fb,
                width,
                height,
                rect,
                clipped,
                Rgba::rgb(9, 151, 255),
                Rgba::rgb(0, 83, 238),
                GradientDir::Vertical,
            )
        }
        (ThemeVisualStyle::LunaOlive, ThemeClass::Window, wp::WP_CAPTION) => {
            gradient_fill_rgba(
                fb,
                width,
                height,
                rect,
                clipped,
                Rgba::rgb(183, 198, 145),
                Rgba::rgb(133, 155, 96),
                GradientDir::Vertical,
            )
        }
        (ThemeVisualStyle::LunaSilver, ThemeClass::Window, wp::WP_CAPTION) => {
            gradient_fill_rgba(
                fb,
                width,
                height,
                rect,
                clipped,
                Rgba::rgb(244, 244, 249),
                Rgba::rgb(168, 169, 191),
                GradientDir::Vertical,
            )
        }
        (
            ThemeVisualStyle::LunaBlue | ThemeVisualStyle::LunaOlive | ThemeVisualStyle::LunaSilver,
            ThemeClass::Window,
            wp::WP_FRAMELEFT | wp::WP_FRAMERIGHT | wp::WP_FRAMEBOTTOM,
        ) => {
            let col = match style {
                ThemeVisualStyle::LunaOlive => Rgba::rgb(115, 134, 77),
                ThemeVisualStyle::LunaSilver => Rgba::rgb(138, 138, 156),
                _ => Rgba::rgb(0, 84, 227),
            };
            fill_rect_rgba(fb, width, height, clipped, col)
        }
        (
            ThemeVisualStyle::LunaBlue | ThemeVisualStyle::LunaOlive | ThemeVisualStyle::LunaSilver,
            ThemeClass::Window,
            wp::WP_CLOSEBUTTON | wp::WP_MAXBUTTON | wp::WP_MINBUTTON | wp::WP_RESTOREBUTTON,
        ) => {
            let is_close = part_id == wp::WP_CLOSEBUTTON;
            let fill = if is_close {
                if state_id == 2 {
                    Rgba::rgb(245, 114, 90)
                } else {
                    Rgba::rgb(218, 72, 46)
                }
            } else {
                match style {
                    ThemeVisualStyle::LunaOlive => Rgba::rgb(156, 174, 114),
                    ThemeVisualStyle::LunaSilver => Rgba::rgb(198, 200, 214),
                    _ => Rgba::rgb(46, 118, 240),
                }
            };
            let mut w = round_rect_rgba(fb, width, height, rect, clip, 3, 3, fill, Some(Rgba::WHITE), 1);
            let mask = match part_id {
                wp::WP_MINBUTTON => &MARLETT_MIN,
                wp::WP_MAXBUTTON => &MARLETT_MAX,
                wp::WP_RESTOREBUTTON => &MARLETT_RESTORE,
                _ => &MARLETT_CLOSE,
            };
            let ox = rect.left + (rect.width() - 9) / 2;
            let oy = rect.top + (rect.height() - 9) / 2;
            w += blit_9x9_mask(fb, width, height, clip, ox, oy, mask, Rgba::WHITE);
            w
        }
        (ThemeVisualStyle::AeroGlass, ThemeClass::Window, wp::WP_CAPTION) => {
            // Transparent over DwmCompositeGlass with subtle top gloss highlight.
            let gloss = Rect::from_xywh(rect.left, rect.top + 1, rect.width(), (rect.height() / 2).max(1));
            gradient_fill_rgba(
                fb,
                width,
                height,
                gloss,
                gloss.intersect(clip),
                Rgba::rgba(255, 255, 255, 90),
                Rgba::rgba(255, 255, 255, 12),
                GradientDir::Vertical,
            )
        }
        (
            ThemeVisualStyle::AeroGlass,
            ThemeClass::Window,
            wp::WP_CLOSEBUTTON | wp::WP_MAXBUTTON | wp::WP_MINBUTTON | wp::WP_RESTOREBUTTON,
        ) => {
            let is_close = part_id == wp::WP_CLOSEBUTTON;
            let fill = if is_close {
                Rgba::rgba(204, 68, 56, 210)
            } else {
                Rgba::rgba(220, 236, 252, 130)
            };
            let mut w = round_rect_rgba(
                fb,
                width,
                height,
                rect,
                clip,
                2,
                2,
                fill,
                Some(Rgba::rgba(255, 255, 255, 160)),
                1,
            );
            let mask = match part_id {
                wp::WP_MINBUTTON => &MARLETT_MIN,
                wp::WP_MAXBUTTON => &MARLETT_MAX,
                wp::WP_RESTOREBUTTON => &MARLETT_RESTORE,
                _ => &MARLETT_CLOSE,
            };
            let ox = rect.left + (rect.width() - 9) / 2;
            let oy = rect.top + (rect.height() - 9) / 2;
            w += blit_9x9_mask(fb, width, height, clip, ox, oy, mask, Rgba::WHITE);
            w
        }
        (
            ThemeVisualStyle::Win10Fluent | ThemeVisualStyle::Win11Mica,
            ThemeClass::Window,
            wp::WP_CAPTION,
        ) => {
            let bg = if style == ThemeVisualStyle::Win11Mica {
                Rgba::rgb(243, 243, 243)
            } else {
                Rgba::WHITE
            };
            fill_rect_rgba(fb, width, height, clipped, bg)
        }
        (
            ThemeVisualStyle::Win10Fluent | ThemeVisualStyle::Win11Mica,
            ThemeClass::Window,
            wp::WP_CLOSEBUTTON | wp::WP_MAXBUTTON | wp::WP_MINBUTTON | wp::WP_RESTOREBUTTON,
        ) => {
            let is_close = part_id == wp::WP_CLOSEBUTTON;
            let (bg, fg) = if is_close && state_id == 2 {
                (Rgba::rgb(232, 17, 35), Rgba::WHITE)
            } else if state_id == 2 {
                (Rgba::rgb(229, 229, 229), Rgba::BLACK)
            } else {
                (Rgba::TRANSPARENT, Rgba::BLACK)
            };
            let mut w = fill_rect_rgba(fb, width, height, clipped, bg);
            let mask = match part_id {
                wp::WP_MINBUTTON => &MARLETT_MIN,
                wp::WP_MAXBUTTON => &MARLETT_MAX,
                wp::WP_RESTOREBUTTON => &MARLETT_RESTORE,
                _ => &MARLETT_CLOSE,
            };
            let ox = rect.left + (rect.width() - 9) / 2;
            let oy = rect.top + (rect.height() - 9) / 2;
            w += blit_9x9_mask(fb, width, height, clip, ox, oy, mask, fg);
            w
        }
        _ => {
            // Generic themed control surface.
            let (top, bot, border) = match style {
                ThemeVisualStyle::Classic => (
                    sys_color::COLOR_3DFACE,
                    sys_color::COLOR_3DFACE,
                    sys_color::COLOR_3DSHADOW,
                ),
                ThemeVisualStyle::AeroGlass => (
                    Rgba::rgb(242, 247, 253),
                    Rgba::rgb(214, 229, 245),
                    Rgba::rgb(122, 152, 186),
                ),
                ThemeVisualStyle::Win10Fluent | ThemeVisualStyle::Win11Mica => (
                    Rgba::rgb(249, 249, 249),
                    Rgba::rgb(240, 240, 240),
                    Rgba::rgb(204, 204, 204),
                ),
                _ => (
                    Rgba::rgb(255, 255, 255),
                    Rgba::rgb(232, 228, 214),
                    Rgba::rgb(0, 60, 116),
                ),
            };
            let mut w = gradient_fill_rgba(fb, width, height, rect, clipped, top, bot, GradientDir::Vertical);
            w += draw_border_1px(fb, width, height, clip, rect, edge::BF_RECT, border, border);
            w
        }
    }
}

/// DWM Aero Glass compositor: 2-pass separable box/Gaussian blur over the live RGBA32
/// framebuffer + colorization tint + screen-space diagonal reflection streaks +
/// rounded-corner alpha mask + inner highlight & outer border.
#[allow(clippy::too_many_arguments)]
fn composite_dwm_glass_rgba(
    fb: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    clip: Rect,
    blur_radius: u8,
    tint_color: Rgba,
    tint_alpha: u8,
    reflection_intensity: u8,
    corner_radius: u8,
    active: bool,
) -> u64 {
    let clipped = rect.intersect(clip);
    if clipped.is_empty() {
        return 0;
    }

    let rw = clipped.width() as usize;
    let rh = clipped.height() as usize;
    let mut region = vec![0u8; rw * rh * 4];

    // Snapshot live framebuffer under the glass region.
    for ly in 0..rh {
        let sy = (clipped.top as usize) + ly;
        let src_row = (sy * width as usize + clipped.left as usize) * 4;
        let dst_row = ly * rw * 4;
        region[dst_row..dst_row + rw * 4].copy_from_slice(&fb[src_row..src_row + rw * 4]);
    }

    // 2-pass separable box blur (two iterations approximate Gaussian blur cleanly).
    let rad = (blur_radius as usize).min(12);
    if rad > 0 {
        let mut scratch = vec![0u8; rw * rh * 4];
        for _ in 0..2 {
            separable_blur_h(&region, &mut scratch, rw, rh, rad);
            separable_blur_v(&scratch, &mut region, rw, rh, rad);
        }
    }

    let cr = corner_radius as i32;
    let tint = Rgba::rgba(tint_color.r, tint_color.g, tint_color.b, tint_alpha);
    let mut written = 0u64;

    for ly in 0..rh {
        let y = clipped.top + ly as i32;
        for lx in 0..rw {
            let x = clipped.left + lx as i32;
            if !inside_rounded_rect(rect, cr, cr, x, y) {
                continue;
            }
            let ridx = (ly * rw + lx) * 4;
            let mut pixel = Rgba::rgba(region[ridx], region[ridx + 1], region[ridx + 2], 255);

            // Apply DWM colorization tint.
            pixel = tint.blend_over(pixel);

            // Screen-space diagonal Aero reflection streaks.
            if reflection_intensity > 0 {
                let diag = (x + y * 2) & 0x7F;
                let streak = if (16..34).contains(&diag) || (68..78).contains(&diag) {
                    reflection_intensity / 2
                } else if (34..42).contains(&diag) {
                    reflection_intensity / 4
                } else {
                    0
                };
                if streak > 0 {
                    pixel = Rgba::rgba(255, 255, 255, streak).blend_over(pixel);
                }
            }

            // Crisp Aero outer border (1px) and inner glass highlight (1px).
            let on_outer = !inside_rounded_rect(rect.inset(1, 1), (cr - 1).max(0), (cr - 1).max(0), x, y);
            let on_inner = !on_outer
                && !inside_rounded_rect(rect.inset(2, 2), (cr - 2).max(0), (cr - 2).max(0), x, y);
            if on_outer {
                let border = if active {
                    Rgba::rgba(22, 42, 68, 210)
                } else {
                    Rgba::rgba(74, 88, 106, 175)
                };
                pixel = border.blend_over(pixel);
            } else if on_inner {
                let hi = if active {
                    Rgba::rgba(255, 255, 255, 165)
                } else {
                    Rgba::rgba(255, 255, 255, 95)
                };
                pixel = hi.blend_over(pixel);
            }

            if put_pixel(fb, width, height, clip, x, y, pixel) {
                written += 1;
            }
        }
    }

    written
}

fn separable_blur_h(src: &[u8], dst: &mut [u8], w: usize, h: usize, rad: usize) {
    let win = (rad * 2 + 1) as u32;
    for y in 0..h {
        let row = y * w * 4;
        for x in 0..w {
            let mut sr = 0u32;
            let mut sg = 0u32;
            let mut sb = 0u32;
            for k in 0..=(rad * 2) {
                let sx = (x + k).saturating_sub(rad).min(w - 1);
                let idx = row + sx * 4;
                sr += src[idx] as u32;
                sg += src[idx + 1] as u32;
                sb += src[idx + 2] as u32;
            }
            let out = row + x * 4;
            dst[out] = (sr / win) as u8;
            dst[out + 1] = (sg / win) as u8;
            dst[out + 2] = (sb / win) as u8;
            dst[out + 3] = 255;
        }
    }
}

fn separable_blur_v(src: &[u8], dst: &mut [u8], w: usize, h: usize, rad: usize) {
    let win = (rad * 2 + 1) as u32;
    for y in 0..h {
        for x in 0..w {
            let mut sr = 0u32;
            let mut sg = 0u32;
            let mut sb = 0u32;
            for k in 0..=(rad * 2) {
                let sy = (y + k).saturating_sub(rad).min(h - 1);
                let idx = (sy * w + x) * 4;
                sr += src[idx] as u32;
                sg += src[idx + 1] as u32;
                sb += src[idx + 2] as u32;
            }
            let out = (y * w + x) * 4;
            dst[out] = (sr / win) as u8;
            dst[out + 1] = (sg / win) as u8;
            dst[out + 2] = (sb / win) as u8;
            dst[out + 3] = 255;
        }
    }
}

// ============================================================================
// ComCtl32 Rasterizers
// ============================================================================

#[allow(clippy::too_many_arguments)]
fn draw_comctl_tree_row<F>(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    rect: Rect,
    depth: u16,
    indent_px: i32,
    has_children: bool,
    expanded: bool,
    selected: bool,
    glyph_style: TreeGlyphStyle,
    icon: &IconKind,
    label: &str,
    font_face: &str,
    font_pt: u16,
    text_rasterizer: &mut F,
) -> u64
where
    F: FnMut(&TextDrawReq, &mut [u8], u32, u32),
{
    let mut written = 0u64;
    if selected {
        written += fill_rect_rgba(fb, width, height, rect.intersect(clip), Rgba::rgb(49, 106, 197));
    }

    let x_base = rect.left + (depth as i32) * indent_px.max(8) + 4;
    let cy = rect.top + rect.height() / 2;

    if has_children {
        let gx = x_base;
        let gy = cy - 4;
        match glyph_style {
            TreeGlyphStyle::ClassicPlusMinus => {
                let box_r = Rect::from_xywh(gx, gy, 9, 9);
                written += fill_rect_rgba(fb, width, height, box_r.intersect(clip), Rgba::WHITE);
                written += draw_border_1px(
                    fb,
                    width,
                    height,
                    clip,
                    box_r,
                    edge::BF_RECT,
                    sys_color::COLOR_3DSHADOW,
                    sys_color::COLOR_3DSHADOW,
                );
                written += draw_line_rgba(fb, width, height, clip, gx + 2, gy + 4, gx + 6, gy + 4, Rgba::BLACK, 1);
                if !expanded {
                    written += draw_line_rgba(fb, width, height, clip, gx + 4, gy + 2, gx + 4, gy + 6, Rgba::BLACK, 1);
                }
            }
            TreeGlyphStyle::AeroTriangles => {
                let col = if selected {
                    Rgba::WHITE
                } else if expanded {
                    Rgba::rgb(52, 66, 84)
                } else {
                    Rgba::rgb(122, 134, 148)
                };
                let mask = if expanded { &MARLETT_DOWN } else { &MARLETT_RIGHT };
                written += blit_9x9_mask(fb, width, height, clip, gx, gy, mask, col);
            }
        }
    }

    let icon_r = Rect::from_xywh(x_base + 12, rect.top + (rect.height() - 16) / 2, 16, 16);
    written += draw_icon_rgba(fb, width, height, clip, icon_r, icon);

    let text_r = Rect::new(icon_r.right + 4, rect.top, rect.right - 2, rect.bottom);
    let req = TextDrawReq {
        rect: text_r,
        clip_rect: clip.intersect(rect),
        text: label.to_string(),
        font_face: font_face.to_string(),
        font_pt,
        weight: 400,
        italic: false,
        color: if selected { Rgba::WHITE } else { Rgba::BLACK },
        dt_flags: dt::DT_LEFT | dt::DT_VCENTER | dt::DT_SINGLELINE,
        shadow: None,
    };
    text_rasterizer(&req, fb, width, height);
    written
}

#[allow(clippy::too_many_arguments)]
fn draw_comctl_list_row<F>(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    rect: Rect,
    columns: &[(i32, String)],
    icon: Option<&IconKind>,
    selected: bool,
    alternate_stripe: bool,
    font_face: &str,
    font_pt: u16,
    text_rasterizer: &mut F,
) -> u64
where
    F: FnMut(&TextDrawReq, &mut [u8], u32, u32),
{
    let bg = if selected {
        Rgba::rgb(49, 106, 197)
    } else if alternate_stripe {
        Rgba::rgb(247, 249, 252)
    } else {
        Rgba::WHITE
    };
    let mut written = fill_rect_rgba(fb, width, height, rect.intersect(clip), bg);
    let mut cx = rect.left + 4;
    if let Some(ic) = icon {
        let ir = Rect::from_xywh(cx, rect.top + (rect.height() - 16) / 2, 16, 16);
        written += draw_icon_rgba(fb, width, height, clip, ir, ic);
        cx += 20;
    }

    let fg = if selected { Rgba::WHITE } else { Rgba::BLACK };
    for (col_w, text) in columns {
        let cell = Rect::from_xywh(cx, rect.top, (*col_w).max(0), rect.height());
        let req = TextDrawReq {
            rect: cell,
            clip_rect: clip.intersect(cell),
            text: text.clone(),
            font_face: font_face.to_string(),
            font_pt,
            weight: 400,
            italic: false,
            color: fg,
            dt_flags: dt::DT_LEFT | dt::DT_VCENTER | dt::DT_SINGLELINE,
            shadow: None,
        };
        text_rasterizer(&req, fb, width, height);
        cx += (*col_w).max(0);
    }
    written
}

#[allow(clippy::too_many_arguments)]
fn draw_comctl_status_bar<F>(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    rect: Rect,
    panes: &[StatusBarPane],
    size_grip: bool,
    style: ThemeVisualStyle,
    font_face: &str,
    font_pt: u16,
    text_rasterizer: &mut F,
) -> u64
where
    F: FnMut(&TextDrawReq, &mut [u8], u32, u32),
{
    let bg = match style {
        ThemeVisualStyle::Classic => sys_color::COLOR_3DFACE,
        ThemeVisualStyle::AeroGlass => Rgba::rgb(241, 245, 251),
        ThemeVisualStyle::Win10Fluent | ThemeVisualStyle::Win11Mica => Rgba::rgb(243, 243, 243),
        _ => Rgba::rgb(236, 233, 216),
    };
    let mut written = fill_rect_rgba(fb, width, height, rect.intersect(clip), bg);
    written += draw_line_rgba(
        fb,
        width,
        height,
        clip,
        rect.left,
        rect.top,
        rect.right - 1,
        rect.top,
        sys_color::COLOR_3DSHADOW,
        1,
    );

    let mut px = rect.left + 2;
    for pane in panes {
        let pr = Rect::from_xywh(px, rect.top + 2, pane.width.max(0), (rect.height() - 4).max(0));
        if pane.sunken {
            written += draw_edge_nt51(
                fb,
                width,
                height,
                clip,
                pr,
                edge::BDR_SUNKENOUTER,
                edge::BF_RECT,
                bg,
            );
        }
        let req = TextDrawReq {
            rect: pr.inset(4, 0),
            clip_rect: clip.intersect(pr),
            text: pane.text.clone(),
            font_face: font_face.to_string(),
            font_pt,
            weight: 400,
            italic: false,
            color: Rgba::BLACK,
            dt_flags: dt::DT_LEFT | dt::DT_VCENTER | dt::DT_SINGLELINE,
            shadow: None,
        };
        text_rasterizer(&req, fb, width, height);
        px += pane.width.max(0) + 2;
    }

    if size_grip {
        for i in 0..3 {
            let off = i * 4 + 3;
            written += draw_line_rgba(
                fb,
                width,
                height,
                clip,
                rect.right - off,
                rect.bottom - 2,
                rect.right - 2,
                rect.bottom - off,
                sys_color::COLOR_3DSHADOW,
                1,
            );
        }
    }
    written
}

// ============================================================================
// Built-in Crisp 5x7 Bitmap Font Fallback (with DTT_GLOWSIZE & Drop Shadow)
// ============================================================================

/// Built-in crisp 5x7 bitmap font rasterizer used when no external FreeType callback is supplied.
pub fn rasterize_builtin_text(req: &TextDrawReq, fb: &mut [u8], width: u32, height: u32) {
    if req.text.is_empty() || req.clip_rect.is_empty() {
        return;
    }
    let scale = if req.font_pt >= 14 { 2 } else { 1 };
    let adv_x = 6 * scale;
    let glyph_h = 7 * scale;
    let total_w = (req.text.chars().count() as i32) * adv_x;

    let start_x = if (req.dt_flags & dt::DT_CENTER) != 0 {
        req.rect.left + (req.rect.width() - total_w) / 2
    } else if (req.dt_flags & dt::DT_RIGHT) != 0 {
        req.rect.right - total_w
    } else {
        req.rect.left
    };

    let start_y = if (req.dt_flags & dt::DT_VCENTER) != 0 {
        req.rect.top + (req.rect.height() - glyph_h) / 2
    } else if (req.dt_flags & dt::DT_BOTTOM) != 0 {
        req.rect.bottom - glyph_h
    } else {
        req.rect.top
    };

    // Pass 1: optional radial glow (`DTT_GLOWSIZE`) or drop shadow (`TEXTSHADOWOFFSET`).
    if let Some(shadow) = req.shadow {
        match shadow {
            TextShadowSpec::DropShadow { dx, dy, color } => {
                draw_bitmap_string(
                    fb,
                    width,
                    height,
                    req.clip_rect,
                    start_x + dx,
                    start_y + dy,
                    &req.text,
                    scale,
                    color,
                    false,
                );
            }
            TextShadowSpec::RadialGlow { radius, color } => {
                let r = (radius as i32).clamp(1, 14);
                let step = (r / 3).max(1);
                let mut dy = -r;
                while dy <= r {
                    let mut dx = -r;
                    while dx <= r {
                        let d2 = dx * dx + dy * dy;
                        if d2 <= r * r {
                            let falloff = ((r * r - d2) * color.a as i32) / (r * r * 3).max(1);
                            if falloff > 4 {
                                let c = Rgba::rgba(color.r, color.g, color.b, falloff.min(255) as u8);
                                draw_bitmap_string(
                                    fb,
                                    width,
                                    height,
                                    req.clip_rect,
                                    start_x + dx,
                                    start_y + dy,
                                    &req.text,
                                    scale,
                                    c,
                                    false,
                                );
                            }
                        }
                        dx += step;
                    }
                    dy += step;
                }
            }
        }
    }

    // Pass 2: crisp foreground glyph pass.
    let bold = req.weight >= 600;
    draw_bitmap_string(
        fb,
        width,
        height,
        req.clip_rect,
        start_x,
        start_y,
        &req.text,
        scale,
        req.color,
        bold,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_bitmap_string(
    fb: &mut [u8],
    width: u32,
    height: u32,
    clip: Rect,
    start_x: i32,
    start_y: i32,
    text: &str,
    scale: i32,
    color: Rgba,
    bold: bool,
) {
    let mut cx = start_x;
    let adv_x = 6 * scale;
    for ch in text.chars() {
        let glyph = glyph_5x7(ch);
        for (row_idx, &bits) in glyph.iter().enumerate() {
            for col_idx in 0..5 {
                if (bits & (1u8 << (4 - col_idx))) != 0 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            let px = cx + col_idx * scale + sx;
                            let py = start_y + (row_idx as i32) * scale + sy;
                            put_pixel(fb, width, height, clip, px, py, color);
                            if bold {
                                put_pixel(fb, width, height, clip, px + 1, py, color);
                            }
                        }
                    }
                }
            }
        }
        cx += adv_x;
    }
}

/// Compact 5x7 ASCII bitmap font table (upper/lower/digits/punctuation).
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        ' ' => [0, 0, 0, 0, 0, 0, 0],
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        _ => [0x1F, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1F],
    }
}

// ============================================================================
// HTML/CSS Projection Helpers (Zero PNGs)
// ============================================================================

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn text_align_css(dt_flags: u32) -> &'static str {
    if (dt_flags & dt::DT_CENTER) != 0 {
        "center"
    } else if (dt_flags & dt::DT_RIGHT) != 0 {
        "right"
    } else {
        "left"
    }
}

fn shadow_to_css(shadow: Option<TextShadowSpec>) -> String {
    match shadow {
        None => String::new(),
        Some(TextShadowSpec::DropShadow { dx, dy, color }) => {
            format!("text-shadow:{}px {}px 0 {};", dx, dy, color.to_css())
        }
        Some(TextShadowSpec::RadialGlow { radius, color }) => {
            let c = color.to_css();
            format!(
                "text-shadow:0 0 {}px {},0 0 {}px {};",
                radius,
                c,
                (radius / 2).max(1),
                c
            )
        }
    }
}

fn draw_edge_css(edge_flags: u32, flags: u32) -> String {
    if (flags & edge::BF_FLAT) != 0 {
        return "box-shadow:inset 0 0 0 1px #808080;".to_string();
    }
    match edge_flags {
        edge::EDGE_RAISED => {
            "box-shadow:inset 1px 1px 0 #ffffff,inset -1px -1px 0 #404040,inset 2px 2px 0 #d4d0c8,inset -2px -2px 0 #808080;"
                .to_string()
        }
        edge::EDGE_SUNKEN => {
            "box-shadow:inset 1px 1px 0 #808080,inset -1px -1px 0 #ffffff,inset 2px 2px 0 #404040,inset -2px -2px 0 #d4d0c8;"
                .to_string()
        }
        edge::EDGE_ETCHED => {
            "box-shadow:inset 1px 1px 0 #808080,inset -1px -1px 0 #ffffff,inset 2px 2px 0 #ffffff,inset -2px -2px 0 #808080;"
                .to_string()
        }
        _ => "box-shadow:inset 1px 1px 0 #ffffff,inset -1px -1px 0 #808080;".to_string(),
    }
}

fn dfc_html_descriptor(control_type: u32, state: u32) -> (&'static str, &'static str) {
    match control_type {
        dfc::DFC_CAPTION => match state & 0x000F {
            dfc::DFCS_CAPTIONMIN => ("caption-min", "&#8211;"),
            dfc::DFCS_CAPTIONMAX => ("caption-max", "&#9633;"),
            dfc::DFCS_CAPTIONRESTORE => ("caption-restore", "&#10697;"),
            dfc::DFCS_CAPTIONHELP => ("caption-help", "?"),
            _ => ("caption-close", "&#10005;"),
        },
        dfc::DFC_SCROLL => match state & 0x000F {
            dfc::DFCS_SCROLLDOWN => ("scroll-down", "&#9662;"),
            dfc::DFCS_SCROLLLEFT => ("scroll-left", "&#9666;"),
            dfc::DFCS_SCROLLRIGHT => ("scroll-right", "&#9656;"),
            _ => ("scroll-up", "&#9652;"),
        },
        dfc::DFC_BUTTON => {
            if (state & 0x001F) == dfc::DFCS_BUTTONRADIO {
                ("button-radio", if (state & dfc::DFCS_CHECKED) != 0 { "&#9673;" } else { "&#9675;" })
            } else if (state & 0x001F) == dfc::DFCS_BUTTONPUSH {
                ("button-push", "")
            } else {
                ("button-check", if (state & dfc::DFCS_CHECKED) != 0 { "&#10003;" } else { "" })
            }
        }
        _ => ("control", ""),
    }
}

fn theme_part_css(style: ThemeVisualStyle, class: ThemeClass, part_id: i32, state_id: i32) -> String {
    match (style, class, part_id) {
        (ThemeVisualStyle::LunaBlue, ThemeClass::Window, wp::WP_CAPTION) => {
            "background:linear-gradient(to bottom,#0997ff,#0053ee);border-radius:6px 6px 0 0;".to_string()
        }
        (ThemeVisualStyle::LunaOlive, ThemeClass::Window, wp::WP_CAPTION) => {
            "background:linear-gradient(to bottom,#b7c691,#859b60);border-radius:6px 6px 0 0;".to_string()
        }
        (ThemeVisualStyle::LunaSilver, ThemeClass::Window, wp::WP_CAPTION) => {
            "background:linear-gradient(to bottom,#f4f4f9,#a8a9bf);border-radius:6px 6px 0 0;".to_string()
        }
        (ThemeVisualStyle::LunaBlue, ThemeClass::Window, wp::WP_FRAMELEFT | wp::WP_FRAMERIGHT | wp::WP_FRAMEBOTTOM) => {
            "background:#0054e3;".to_string()
        }
        (ThemeVisualStyle::AeroGlass, ThemeClass::Window, wp::WP_CAPTION) => {
            "background:linear-gradient(to bottom,rgba(255,255,255,0.35),rgba(255,255,255,0.05));".to_string()
        }
        (ThemeVisualStyle::AeroGlass, ThemeClass::Window, wp::WP_CLOSEBUTTON) => {
            "background:linear-gradient(to bottom,#e47b6e,#c4392b);border:1px solid rgba(255,255,255,0.65);border-radius:2px;".to_string()
        }
        (ThemeVisualStyle::Win10Fluent | ThemeVisualStyle::Win11Mica, ThemeClass::Window, wp::WP_CAPTION) => {
            let bg = if style == ThemeVisualStyle::Win11Mica { "#f3f3f3" } else { "#ffffff" };
            format!("background:{};", bg)
        }
        (ThemeVisualStyle::Win10Fluent | ThemeVisualStyle::Win11Mica, ThemeClass::Window, wp::WP_CLOSEBUTTON) => {
            if state_id == 2 {
                "background:#e81123;color:#ffffff;".to_string()
            } else {
                "background:transparent;color:#000000;".to_string()
            }
        }
        _ => "background:linear-gradient(to bottom,#ffffff,#e8e4d6);border:1px solid #7a98ba;".to_string(),
    }
}

fn icon_to_inline_svg(icon: &IconKind) -> &'static str {
    match icon {
        IconKind::Folder => "<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\"><rect x=\"1\" y=\"4\" width=\"14\" height=\"10\" rx=\"1\" fill=\"#f5ce62\" stroke=\"#b08428\"/><rect x=\"1\" y=\"2\" width=\"6\" height=\"3\" rx=\"1\" fill=\"#ffe894\" stroke=\"#b08428\"/></svg>",
        IconKind::Computer => "<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\"><rect x=\"2\" y=\"2\" width=\"12\" height=\"9\" rx=\"1\" fill=\"#6098e0\" stroke=\"#344a66\"/><rect x=\"5\" y=\"12\" width=\"6\" height=\"2\" fill=\"#808e9e\"/></svg>",
        IconKind::Document => "<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\"><rect x=\"3\" y=\"1\" width=\"10\" height=\"14\" fill=\"#ffffff\" stroke=\"#708094\"/><line x1=\"5\" y1=\"5\" x2=\"11\" y2=\"5\" stroke=\"#94a4b8\"/><line x1=\"5\" y1=\"8\" x2=\"11\" y2=\"8\" stroke=\"#94a4b8\"/></svg>",
        _ => "<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\"><rect x=\"1\" y=\"2\" width=\"14\" height=\"12\" rx=\"1\" fill=\"#ffffff\" stroke=\"#2e4468\"/><rect x=\"2\" y=\"3\" width=\"12\" height=\"3\" fill=\"#2262cc\"/></svg>",
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel_at(fb: &[u8], width: u32, x: u32, y: u32) -> Rgba {
        let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
        Rgba::rgba(fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3])
    }

    #[test]
    fn rgba32_executes_classic_window_with_exact_drawedge_and_dfc() {
        let mut exec = DrawCallExecutor::new();
        let rect = Rect::from_xywh(10, 10, 320, 220);
        let calls = build_classic_window_stream(0x1001, rect, "Notepad - Untitled");
        let mut fb = vec![0u8; 400 * 300 * 4];

        let stats = exec.execute_rgba32(&calls, &mut fb, 400, 300);
        assert!(stats.user32_calls >= 5);
        assert!(stats.gdi_calls >= 3);
        assert!(stats.pixels_written > 10_000);
        assert_eq!(stats.dirty_rect, Some(rect));

        // NT 5.1 DrawEdge EDGE_RAISED outer top-left is COLOR_3DLIGHT, inner is COLOR_3DHILIGHT.
        assert_eq!(pixel_at(&fb, 400, 10, 10), sys_color::COLOR_3DLIGHT);
        assert_eq!(pixel_at(&fb, 400, 11, 11), sys_color::COLOR_3DHILIGHT);
        assert_eq!(pixel_at(&fb, 400, 329, 229), sys_color::COLOR_3DDKSHADOW);

        // Audit must pass Classic invariants (border=4, caption=19, 16x14 DFC_CAPTION).
        let report = audit_draw_stream(&calls, WindowsEdition::Classic2000);
        assert!(report.passed, "violations: {:?}", report.violations);
        assert_eq!(report.detected_border_width, Some(4));
        assert_eq!(report.detected_caption_height, Some(19));
        assert_eq!(report.detected_button_size, Some((16, 14)));
    }

    #[test]
    fn rgba32_executes_xp_luna_stream_and_passes_audit() {
        let mut exec = DrawCallExecutor::new();
        let rect = Rect::from_xywh(20, 20, 360, 240);
        let calls = build_xp_luna_window_stream(0x2001, rect, "My Computer", ThemeVisualStyle::LunaBlue);
        let mut fb = vec![0u8; 420 * 300 * 4];

        let stats = exec.execute_rgba32(&calls, &mut fb, 420, 300);
        assert!(stats.uxtheme_calls >= 8);
        assert!(stats.text_calls >= 1);

        // Top of Luna Blue caption is bright blue RGB(9, 151, 255).
        let cap_px = pixel_at(&fb, 420, 120, 20);
        assert_eq!(cap_px, Rgba::rgb(9, 151, 255));

        let report = audit_draw_stream(&calls, WindowsEdition::XpLunaBlue);
        assert!(report.passed, "violations: {:?}", report.violations);
        assert_eq!(report.detected_border_width, Some(4));
        assert_eq!(report.detected_caption_height, Some(30));
        assert_eq!(report.detected_button_size, Some((21, 21)));
    }

    #[test]
    fn rgba32_executes_win7_aero_glass_blur_and_passes_audit() {
        let mut exec = DrawCallExecutor::new();
        let rect = Rect::from_xywh(16, 16, 360, 220);
        let mut calls = Vec::new();
        // Paint high-contrast wallpaper stripes underneath so glass blur visibly mixes them.
        calls.push(ExecDrawCall::GdiFillRect {
            rect: Rect::from_xywh(0, 0, 200, 260),
            color: Rgba::rgb(20, 40, 120),
        });
        calls.push(ExecDrawCall::GdiFillRect {
            rect: Rect::from_xywh(200, 0, 200, 260),
            color: Rgba::rgb(240, 220, 60),
        });
        calls.extend(build_win7_aero_window_stream(0x3001, rect, "Computer"));

        let mut fb = vec![0u8; 400 * 260 * 4];
        let stats = exec.execute_rgba32(&calls, &mut fb, 400, 260);
        assert!(stats.dwm_calls >= 2);
        assert_eq!(
            exec.dwm_margins_for(0x3001),
            Some(DwmMargins {
                left: 8,
                right: 8,
                top: 29,
                bottom: 8
            })
        );

        // Verify the seam at x=200 inside the glass top border (y=24) was blurred and tinted,
        // no longer equal to the raw wallpaper colors.
        let seam_px = pixel_at(&fb, 400, 200, 24);
        assert_ne!(seam_px, Rgba::rgb(20, 40, 120));
        assert_ne!(seam_px, Rgba::rgb(240, 220, 60));

        let report = audit_draw_stream(&calls, WindowsEdition::Win7Aero);
        assert!(report.passed, "violations: {:?}", report.violations);
        assert_eq!(report.detected_border_width, Some(8));
        assert_eq!(report.detected_caption_height, Some(29));
        assert_eq!(report.detected_icon_offset, Some((10, 6)));
        assert_eq!(report.detected_glow_size, Some(12));
        assert!(report.has_dwm_glass);
    }

    #[test]
    fn rgba32_executes_win10_win11_stream_and_passes_audit() {
        let mut exec = DrawCallExecutor::new();
        let rect = Rect::from_xywh(10, 10, 400, 260);
        let calls = build_win10_window_stream(0x4001, rect, "File Explorer", ThemeVisualStyle::Win10Fluent);
        let mut fb = vec![0u8; 440 * 300 * 4];

        let stats = exec.execute_rgba32(&calls, &mut fb, 440, 300);
        assert!(stats.pixels_written > 20_000);

        let report = audit_draw_stream(&calls, WindowsEdition::Win10);
        assert!(report.passed, "violations: {:?}", report.violations);
        assert_eq!(report.detected_border_width, Some(1));
        assert_eq!(report.detected_caption_height, Some(32));
        assert_eq!(report.detected_button_size, Some((46, 32)));
    }

    #[test]
    fn clipping_stack_restricts_pixels_and_restores_properly() {
        let mut exec = DrawCallExecutor::new();
        let calls = vec![
            ExecDrawCall::SaveDc,
            ExecDrawCall::IntersectClipRect {
                rect: Rect::from_xywh(10, 10, 20, 20),
            },
            ExecDrawCall::GdiFillRect {
                rect: Rect::from_xywh(0, 0, 100, 100),
                color: Rgba::rgb(255, 0, 0),
            },
            ExecDrawCall::RestoreDc,
            ExecDrawCall::GdiFillRect {
                rect: Rect::from_xywh(50, 50, 10, 10),
                color: Rgba::rgb(0, 255, 0),
            },
        ];

        let mut fb = vec![0u8; 100 * 100 * 4];
        let stats = exec.execute_rgba32(&calls, &mut fb, 100, 100);
        assert_eq!(stats.clip_pushes, 1);
        assert_eq!(stats.clip_pops, 1);
        assert_eq!(pixel_at(&fb, 100, 5, 5), Rgba::TRANSPARENT);
        assert_eq!(pixel_at(&fb, 100, 15, 15), Rgba::rgb(255, 0, 0));
        assert_eq!(pixel_at(&fb, 100, 55, 55), Rgba::rgb(0, 255, 0));
    }

    #[test]
    fn html_projection_is_zero_png_with_semantic_data_attributes() {
        let exec = DrawCallExecutor::new();
        let mut calls = build_win7_aero_window_stream(0x7777, Rect::from_xywh(0, 0, 640, 400), "Documents");
        calls.push(ExecDrawCall::ComCtlTreeRow {
            rect: Rect::from_xywh(12, 40, 180, 20),
            depth: 1,
            indent_px: 16,
            has_children: true,
            expanded: true,
            selected: true,
            glyph_style: TreeGlyphStyle::AeroTriangles,
            icon: IconKind::Folder,
            label: "Libraries".to_string(),
            font_face: "Segoe UI".to_string(),
            font_pt: 9,
        });
        calls.push(ExecDrawCall::ComCtlStatusBar {
            rect: Rect::from_xywh(8, 370, 624, 22),
            panes: vec![StatusBarPane {
                text: "3 items".to_string(),
                width: 140,
                sunken: true,
            }],
            size_grip: true,
            style: ThemeVisualStyle::AeroGlass,
            font_face: "Segoe UI".to_string(),
            font_pt: 9,
        });

        let html = exec.execute_to_html(
            &calls,
            &HtmlRenderOptions {
                root_width: 640,
                root_height: 400,
                edition: WindowsEdition::Win7Aero,
                include_stylesheet: true,
            },
        );

        assert!(!html.contains("data:image/png"));
        assert!(!html.contains(".png"));
        assert!(!html.contains("<img"));
        assert!(html.contains("data-hwnd=\"0x7777\""));
        assert!(html.contains("data-layer=\"glass\""));
        assert!(html.contains("data-part=\"WINDOW:1\""));
        assert!(html.contains("data-state=\"1\""));
        assert!(html.contains("data-glow=\"12\""));
        assert!(html.contains("Documents"));
        assert!(html.contains("Libraries"));
        assert!(html.contains("3 items"));
    }

    #[test]
    fn audit_catches_bad_borders_missing_glow_and_slop_strings() {
        // Bad Aero stream: wrong border (4px instead of 8px), wrong glow (0), invented branding string.
        let bad_calls = vec![
            ExecDrawCall::SetContext {
                hwnd: 0x9999,
                layer: DrawLayer::Frame,
            },
            ExecDrawCall::GdiFillRect {
                rect: Rect::from_xywh(0, 0, 400, 300),
                color: Rgba::rgb(200, 220, 240),
            },
            ExecDrawCall::SetContext {
                hwnd: 0x9999,
                layer: DrawLayer::Caption,
            },
            ExecDrawCall::GdiFillRect {
                rect: Rect::from_xywh(4, 0, 392, 24),
                color: Rgba::rgb(120, 160, 210),
            },
            ExecDrawCall::GdiExtTextOutW {
                rect: Rect::from_xywh(30, 4, 240, 18),
                text: "100% Rust vibeDOS Desktop".to_string(),
                font_face: "Segoe UI".to_string(),
                font_pt: 9,
                weight: 400,
                italic: false,
                color: Rgba::BLACK,
                dt_flags: dt::DT_LEFT,
                clip_rect: None,
                shadow: None,
            },
        ];

        let report = audit_draw_stream(&bad_calls, WindowsEdition::Win7Aero);
        assert!(!report.passed);
        assert_eq!(report.forbidden_string_hits.len(), 1);
        assert!(report.violations.iter().any(|v| v.code == "BORDER_WIDTH_MISMATCH"));
        assert!(report.violations.iter().any(|v| v.code == "CAPTION_HEIGHT_MISMATCH"));
        assert!(report.violations.iter().any(|v| v.code == "GLOW_SIZE_MISSING"));
        assert!(report.violations.iter().any(|v| v.code == "DWM_GLASS_MISSING"));
        assert!(report.violations.iter().any(|v| v.code == "FORBIDDEN_BRANDING_STRING"));
    }

    #[test]
    fn pluggable_text_rasterizer_callback_is_invoked() {
        let mut exec = DrawCallExecutor::new();
        let calls = build_win7_aero_window_stream(0x5555, Rect::from_xywh(0, 0, 320, 200), "Control Panel");
        let mut fb = vec![0u8; 320 * 200 * 4];
        let mut captured_texts = Vec::new();

        exec.execute_rgba32_with_text(&calls, &mut fb, 320, 200, &mut |req, buf, w, h| {
            captured_texts.push((req.text.clone(), req.font_face.clone(), req.shadow));
            rasterize_builtin_text(req, buf, w, h);
        });

        assert_eq!(captured_texts.len(), 1);
        assert_eq!(captured_texts[0].0, "Control Panel");
        assert_eq!(captured_texts[0].1, "Segoe UI");
        assert!(matches!(
            captured_texts[0].2,
            Some(TextShadowSpec::RadialGlow { radius: 12, .. })
        ));
    }
}
