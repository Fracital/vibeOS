//! Unified Windows GDI and UxTheme draw-call IR and recorder.
//!
//! Records Win32 GDI (`FillRect`, `FrameRect`, `DrawEdge`, `DrawFrameControl`,
//! `GradientFill`, `ExtTextOut`, `DrawIconEx`, `BitBlt`, `StretchBlt`,
//! `AlphaBlend`, `Line`, clipping) and `uxtheme.dll` (`DrawThemeBackground`,
//! `DrawThemeText`) operations into a deterministic command stream with
//! per-call telemetry.

use alloc::string::String;
use alloc::vec::Vec;

/// Default UxTheme chroma-key transparent color (`RGB(255, 0, 255)` magenta).
pub const TRANSPARENT_MAGENTA: u32 = 0x00FF_00FF;

// Win32 DrawEdge border flags (`winuser.h`).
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

// Win32 DrawFrameControl type constants (`winuser.h`).
pub const DFC_CAPTION: u32 = 1;
pub const DFC_MENU: u32 = 2;
pub const DFC_SCROLL: u32 = 3;
pub const DFC_BUTTON: u32 = 4;
pub const DFC_POPUPMENU: u32 = 5;

// Win32 DrawFrameControl state constants (`winuser.h`).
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

// Win32 DrawText formatting flags (`winuser.h`).
pub const DT_TOP: u32 = 0x0000;
pub const DT_LEFT: u32 = 0x0000;
pub const DT_CENTER: u32 = 0x0001;
pub const DT_RIGHT: u32 = 0x0002;
pub const DT_VCENTER: u32 = 0x0004;
pub const DT_BOTTOM: u32 = 0x0008;
pub const DT_SINGLELINE: u32 = 0x0020;
pub const DT_NOPREFIX: u32 = 0x0800;
pub const DT_END_ELLIPSIS: u32 = 0x8000;

// Common Win32 ternary raster operations (`wingdi.h`).
pub const ROP_SRCCOPY: u32 = 0x00CC_0020;
pub const ROP_SRCPAINT: u32 = 0x00EE_0086;
pub const ROP_SRCAND: u32 = 0x0088_00C6;
pub const ROP_SRCINVERT: u32 = 0x0066_0046;
pub const ROP_NOTSRCCOPY: u32 = 0x0033_0008;
pub const ROP_DSTINVERT: u32 = 0x0055_0009;
pub const ROP_BLACKNESS: u32 = 0x0000_0042;
pub const ROP_WHITENESS: u32 = 0x00FF_0062;

/// Win32 `RECT` equivalent with exclusive `right` and `bottom` coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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
        self.right.saturating_sub(self.left)
    }

    #[inline]
    pub const fn height(self) -> i32 {
        self.bottom.saturating_sub(self.top)
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    /// Normalize inverted coordinates (matching `DrawNineGrid2` normalization).
    #[inline]
    pub const fn normalize(self) -> Self {
        let (left, right) = if self.left <= self.right {
            (self.left, self.right)
        } else {
            (self.right, self.left)
        };
        let (top, bottom) = if self.top <= self.bottom {
            (self.top, self.bottom)
        } else {
            (self.bottom, self.top)
        };
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    #[inline]
    pub fn intersect(self, other: Self) -> Self {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right);
        let bottom = self.bottom.min(other.bottom);
        if right <= left || bottom <= top {
            Self::default()
        } else {
            Self {
                left,
                top,
                right,
                bottom,
            }
        }
    }

    #[inline]
    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

/// 8-bit per channel RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const TRANSPARENT: Self = Self::new(0, 0, 0, 0);
    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const WHITE: Self = Self::rgb(255, 255, 255);
    pub const MAGENTA: Self = Self::rgb(255, 0, 255);

    #[inline]
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    #[inline]
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    /// Construct from Win32 `COLORREF` (`0x00BBGGRR`) with full opacity.
    #[inline]
    pub const fn from_colorref(cr: u32) -> Self {
        Self {
            r: (cr & 0xFF) as u8,
            g: ((cr >> 8) & 0xFF) as u8,
            b: ((cr >> 16) & 0xFF) as u8,
            a: 255,
        }
    }

    /// Convert RGB channels to Win32 `COLORREF` (`0x00BBGGRR`).
    #[inline]
    pub const fn to_colorref(self) -> u32 {
        (self.r as u32) | ((self.g as u32) << 8) | ((self.b as u32) << 16)
    }

    #[inline]
    pub const fn to_bytes(self) -> [u8; 4] {
        [self.r, self.g, self.b, self.a]
    }

    #[inline]
    pub const fn from_bytes(bytes: [u8; 4]) -> Self {
        Self {
            r: bytes[0],
            g: bytes[1],
            b: bytes[2],
            a: bytes[3],
        }
    }
}

/// Windows UxTheme visual style class identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ThemeClass {
    Window,
    Taskbar,
    TrayNotify,
    StartPanel,
    Button,
    Scrollbar,
    Tab,
    Header,
    Toolbar,
    Edit,
    ComboBox,
    ListView,
    TreeView,
    Menu,
    Status,
    Rebar,
    ExplorerBar,
    Progress,
    Tooltip,
}

impl ThemeClass {
    /// Return the canonical NT 5.1 UxTheme class name.
    pub const fn as_class_name(self) -> &'static str {
        match self {
            Self::Window => "WINDOW",
            Self::Taskbar => "TASKBAR",
            Self::TrayNotify => "TRAYNOTIFY",
            Self::StartPanel => "STARTPANEL",
            Self::Button => "BUTTON",
            Self::Scrollbar => "SCROLLBAR",
            Self::Tab => "TAB",
            Self::Header => "HEADER",
            Self::Toolbar => "TOOLBAR",
            Self::Edit => "EDIT",
            Self::ComboBox => "COMBOBOX",
            Self::ListView => "LISTVIEW",
            Self::TreeView => "TREEVIEW",
            Self::Menu => "MENU",
            Self::Status => "STATUS",
            Self::Rebar => "REBAR",
            Self::ExplorerBar => "EXPLORERBAR",
            Self::Progress => "PROGRESS",
            Self::Tooltip => "TOOLTIP",
        }
    }

    /// Match a Win32 UxTheme class string case-insensitively.
    pub fn from_class_name(name: &str) -> Option<Self> {
        if name.eq_ignore_ascii_case("WINDOW") {
            Some(Self::Window)
        } else if name.eq_ignore_ascii_case("TASKBAR") {
            Some(Self::Taskbar)
        } else if name.eq_ignore_ascii_case("TRAYNOTIFY") {
            Some(Self::TrayNotify)
        } else if name.eq_ignore_ascii_case("STARTPANEL") {
            Some(Self::StartPanel)
        } else if name.eq_ignore_ascii_case("BUTTON") {
            Some(Self::Button)
        } else if name.eq_ignore_ascii_case("SCROLLBAR") {
            Some(Self::Scrollbar)
        } else if name.eq_ignore_ascii_case("TAB") {
            Some(Self::Tab)
        } else if name.eq_ignore_ascii_case("HEADER") {
            Some(Self::Header)
        } else if name.eq_ignore_ascii_case("TOOLBAR") {
            Some(Self::Toolbar)
        } else if name.eq_ignore_ascii_case("EDIT") {
            Some(Self::Edit)
        } else if name.eq_ignore_ascii_case("COMBOBOX") {
            Some(Self::ComboBox)
        } else if name.eq_ignore_ascii_case("LISTVIEW") {
            Some(Self::ListView)
        } else if name.eq_ignore_ascii_case("TREEVIEW") {
            Some(Self::TreeView)
        } else if name.eq_ignore_ascii_case("MENU") {
            Some(Self::Menu)
        } else if name.eq_ignore_ascii_case("STATUS") {
            Some(Self::Status)
        } else if name.eq_ignore_ascii_case("REBAR") {
            Some(Self::Rebar)
        } else if name.eq_ignore_ascii_case("EXPLORERBAR") {
            Some(Self::ExplorerBar)
        } else if name.eq_ignore_ascii_case("PROGRESS") {
            Some(Self::Progress)
        } else if name.eq_ignore_ascii_case("TOOLTIP") {
            Some(Self::Tooltip)
        } else {
            None
        }
    }
}

/// Direction for `GradientFill` (Win32 `GRADIENT_FILL_RECT_H` / `GRADIENT_FILL_RECT_V`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GradientDirection {
    Horizontal,
    Vertical,
}

/// Text styling parameters for `DrawThemeText` and `ExtTextOut`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextStyle {
    pub font_height: u32,
    pub bold: bool,
    pub color: Rgba,
    pub flags: u32,
}

impl Default for TextStyle {
    fn default() -> Self {
        Self {
            font_height: 8,
            bold: false,
            color: Rgba::BLACK,
            flags: DT_LEFT | DT_TOP | DT_SINGLELINE,
        }
    }
}

/// Owned RGBA32 bitmap payload for `BitBlt`, `StretchBlt`, `AlphaBlend`, and `DrawIconEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BitmapData {
    pub width: u32,
    pub height: u32,
    /// Tightly packed RGBA8888 pixels (`width * height * 4` bytes).
    pub pixels: Vec<u8>,
}

impl BitmapData {
    pub fn new(width: u32, height: u32, pixels: Vec<u8>) -> Self {
        Self {
            width,
            height,
            pixels,
        }
    }

    pub fn solid(width: u32, height: u32, color: Rgba) -> Self {
        let count = (width as usize).saturating_mul(height as usize);
        let mut pixels = Vec::with_capacity(count.saturating_mul(4));
        let b = color.to_bytes();
        for _ in 0..count {
            pixels.extend_from_slice(&b);
        }
        Self {
            width,
            height,
            pixels,
        }
    }

    #[inline]
    pub fn pixel_at(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let idx = ((y as usize).saturating_mul(self.width as usize).saturating_add(x as usize))
            .saturating_mul(4);
        if idx + 4 > self.pixels.len() {
            return None;
        }
        Some([
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        ])
    }
}

/// Blending configuration matching Win32 `BLENDFUNCTION`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlendOp {
    /// Global source constant alpha (`0..=255`).
    pub source_constant_alpha: u8,
    /// When true, combines per-pixel source alpha (`AC_SRC_ALPHA`).
    pub per_pixel_alpha: bool,
    /// When true, source RGB channels are already premultiplied by source alpha.
    pub premultiplied: bool,
}

impl Default for BlendOp {
    fn default() -> Self {
        Self {
            source_constant_alpha: 255,
            per_pixel_alpha: true,
            premultiplied: false,
        }
    }
}

/// Unified Windows GDI and UxTheme draw-call IR.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinDrawCall {
    FillRect {
        rect: Rect,
        color: Rgba,
    },
    FrameRect {
        rect: Rect,
        color: Rgba,
        thickness: u32,
    },
    DrawEdge {
        rect: Rect,
        edge: u32,
        flags: u32,
    },
    DrawFrameControl {
        rect: Rect,
        control_type: u32,
        state: u32,
    },
    GradientFill {
        rect: Rect,
        start_color: Rgba,
        end_color: Rgba,
        direction: GradientDirection,
    },
    DrawThemeBackground {
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        rect: Rect,
        clip_rect: Option<Rect>,
    },
    DrawThemeText {
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        text: String,
        rect: Rect,
        style: TextStyle,
    },
    ExtTextOut {
        x: i32,
        y: i32,
        clip_rect: Option<Rect>,
        opaque_bg: Option<Rgba>,
        text: String,
        style: TextStyle,
    },
    DrawIconEx {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        icon_id: u32,
        pixels: Option<BitmapData>,
    },
    BitBlt {
        dst_x: i32,
        dst_y: i32,
        width: u32,
        height: u32,
        src: BitmapData,
        src_x: i32,
        src_y: i32,
        rop: u32,
    },
    StretchBlt {
        dst_rect: Rect,
        src: BitmapData,
        src_rect: Rect,
        rop: u32,
    },
    AlphaBlend {
        dst_rect: Rect,
        src: BitmapData,
        src_rect: Rect,
        blend: BlendOp,
    },
    Line {
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        color: Rgba,
        thickness: u32,
    },
    SetClip {
        rect: Rect,
    },
    ClearClip,
}

/// Telemetry counters broken down by `WinDrawCall` variant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DrawCallStats {
    pub fill_rect: u64,
    pub frame_rect: u64,
    pub draw_edge: u64,
    pub draw_frame_control: u64,
    pub gradient_fill: u64,
    pub draw_theme_background: u64,
    pub draw_theme_text: u64,
    pub ext_text_out: u64,
    pub draw_icon_ex: u64,
    pub bit_blt: u64,
    pub stretch_blt: u64,
    pub alpha_blend: u64,
    pub line: u64,
    pub set_clip: u64,
    pub clear_clip: u64,
}

impl DrawCallStats {
    pub const fn new() -> Self {
        Self {
            fill_rect: 0,
            frame_rect: 0,
            draw_edge: 0,
            draw_frame_control: 0,
            gradient_fill: 0,
            draw_theme_background: 0,
            draw_theme_text: 0,
            ext_text_out: 0,
            draw_icon_ex: 0,
            bit_blt: 0,
            stretch_blt: 0,
            alpha_blend: 0,
            line: 0,
            set_clip: 0,
            clear_clip: 0,
        }
    }

    pub fn record(&mut self, call: &WinDrawCall) {
        match call {
            WinDrawCall::FillRect { .. } => self.fill_rect += 1,
            WinDrawCall::FrameRect { .. } => self.frame_rect += 1,
            WinDrawCall::DrawEdge { .. } => self.draw_edge += 1,
            WinDrawCall::DrawFrameControl { .. } => self.draw_frame_control += 1,
            WinDrawCall::GradientFill { .. } => self.gradient_fill += 1,
            WinDrawCall::DrawThemeBackground { .. } => self.draw_theme_background += 1,
            WinDrawCall::DrawThemeText { .. } => self.draw_theme_text += 1,
            WinDrawCall::ExtTextOut { .. } => self.ext_text_out += 1,
            WinDrawCall::DrawIconEx { .. } => self.draw_icon_ex += 1,
            WinDrawCall::BitBlt { .. } => self.bit_blt += 1,
            WinDrawCall::StretchBlt { .. } => self.stretch_blt += 1,
            WinDrawCall::AlphaBlend { .. } => self.alpha_blend += 1,
            WinDrawCall::Line { .. } => self.line += 1,
            WinDrawCall::SetClip { .. } => self.set_clip += 1,
            WinDrawCall::ClearClip => self.clear_clip += 1,
        }
    }

    pub const fn total(&self) -> u64 {
        self.fill_rect
            + self.frame_rect
            + self.draw_edge
            + self.draw_frame_control
            + self.gradient_fill
            + self.draw_theme_background
            + self.draw_theme_text
            + self.ext_text_out
            + self.draw_icon_ex
            + self.bit_blt
            + self.stretch_blt
            + self.alpha_blend
            + self.line
            + self.set_clip
            + self.clear_clip
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }
}

/// Ordered stream of `WinDrawCall` commands with live `DrawCallStats` telemetry.
#[derive(Debug, Clone, Default)]
pub struct WinDrawList {
    calls: Vec<WinDrawCall>,
    stats: DrawCallStats,
}

impl WinDrawList {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            calls: Vec::with_capacity(capacity),
            stats: DrawCallStats::new(),
        }
    }

    pub fn clear(&mut self) {
        self.calls.clear();
        self.stats.reset();
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.calls.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.calls.is_empty()
    }

    #[inline]
    pub fn calls(&self) -> &[WinDrawCall] {
        &self.calls
    }

    #[inline]
    pub fn stats(&self) -> DrawCallStats {
        self.stats
    }

    pub fn push(&mut self, call: WinDrawCall) {
        self.stats.record(&call);
        self.calls.push(call);
    }

    pub fn fill_rect(&mut self, rect: Rect, color: Rgba) {
        self.push(WinDrawCall::FillRect { rect, color });
    }

    pub fn frame_rect(&mut self, rect: Rect, color: Rgba, thickness: u32) {
        self.push(WinDrawCall::FrameRect {
            rect,
            color,
            thickness,
        });
    }

    pub fn draw_edge(&mut self, rect: Rect, edge: u32, flags: u32) {
        self.push(WinDrawCall::DrawEdge { rect, edge, flags });
    }

    pub fn draw_frame_control(&mut self, rect: Rect, control_type: u32, state: u32) {
        self.push(WinDrawCall::DrawFrameControl {
            rect,
            control_type,
            state,
        });
    }

    pub fn gradient_fill(
        &mut self,
        rect: Rect,
        start_color: Rgba,
        end_color: Rgba,
        direction: GradientDirection,
    ) {
        self.push(WinDrawCall::GradientFill {
            rect,
            start_color,
            end_color,
            direction,
        });
    }

    pub fn draw_theme_background(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        rect: Rect,
    ) {
        self.push(WinDrawCall::DrawThemeBackground {
            class,
            part_id,
            state_id,
            rect,
            clip_rect: None,
        });
    }

    pub fn draw_theme_background_clipped(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        rect: Rect,
        clip_rect: Rect,
    ) {
        self.push(WinDrawCall::DrawThemeBackground {
            class,
            part_id,
            state_id,
            rect,
            clip_rect: Some(clip_rect),
        });
    }

    pub fn draw_theme_text(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        text: impl Into<String>,
        rect: Rect,
        style: TextStyle,
    ) {
        self.push(WinDrawCall::DrawThemeText {
            class,
            part_id,
            state_id,
            text: text.into(),
            rect,
            style,
        });
    }

    pub fn ext_text_out(
        &mut self,
        x: i32,
        y: i32,
        clip_rect: Option<Rect>,
        opaque_bg: Option<Rgba>,
        text: impl Into<String>,
        style: TextStyle,
    ) {
        self.push(WinDrawCall::ExtTextOut {
            x,
            y,
            clip_rect,
            opaque_bg,
            text: text.into(),
            style,
        });
    }

    pub fn draw_icon(&mut self, x: i32, y: i32, width: u32, height: u32, icon_id: u32) {
        self.push(WinDrawCall::DrawIconEx {
            x,
            y,
            width,
            height,
            icon_id,
            pixels: None,
        });
    }

    pub fn draw_icon_pixels(
        &mut self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        icon_id: u32,
        pixels: BitmapData,
    ) {
        self.push(WinDrawCall::DrawIconEx {
            x,
            y,
            width,
            height,
            icon_id,
            pixels: Some(pixels),
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub fn bit_blt(
        &mut self,
        dst_x: i32,
        dst_y: i32,
        width: u32,
        height: u32,
        src: BitmapData,
        src_x: i32,
        src_y: i32,
        rop: u32,
    ) {
        self.push(WinDrawCall::BitBlt {
            dst_x,
            dst_y,
            width,
            height,
            src,
            src_x,
            src_y,
            rop,
        });
    }

    pub fn stretch_blt(&mut self, dst_rect: Rect, src: BitmapData, src_rect: Rect, rop: u32) {
        self.push(WinDrawCall::StretchBlt {
            dst_rect,
            src,
            src_rect,
            rop,
        });
    }

    pub fn alpha_blend(
        &mut self,
        dst_rect: Rect,
        src: BitmapData,
        src_rect: Rect,
        blend: BlendOp,
    ) {
        self.push(WinDrawCall::AlphaBlend {
            dst_rect,
            src,
            src_rect,
            blend,
        });
    }

    pub fn line(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, color: Rgba, thickness: u32) {
        self.push(WinDrawCall::Line {
            x0,
            y0,
            x1,
            y1,
            color,
            thickness,
        });
    }

    pub fn set_clip(&mut self, rect: Rect) {
        self.push(WinDrawCall::SetClip { rect });
    }

    pub fn clear_clip(&mut self) {
        self.push(WinDrawCall::ClearClip);
    }
}
