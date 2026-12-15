#![forbid(unsafe_code)]

//! Live Draw-Call & Near-Native HTML Window Preview + Pre-Warmed Win32 Handle Engine.
//!
//! Renders window previews (Taskbar thumbnails, Alt+Tab cards, and Aero Peek) directly from
//! live UI draw calls and native HTML/CSS DOM elements instead of PNG snapshots. Pre-warms
//! real Win32 window, device-context, menu, and child-control handles so an activating
//! application adopts the exact same handles with zero recreation overhead.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::fmt::Write as _;

/// Standard Win32 window and control style bitmasks (`WS_*`, `ES_*`, `BS_*`, `LVS_*`, `TVS_*`).
pub mod ws {
    pub const WS_OVERLAPPED: u32 = 0x0000_0000;
    pub const WS_POPUP: u32 = 0x8000_0000;
    pub const WS_CHILD: u32 = 0x4000_0000;
    pub const WS_VISIBLE: u32 = 0x1000_0000;
    pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
    pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
    pub const WS_CAPTION: u32 = 0x00C0_0000;
    pub const WS_BORDER: u32 = 0x0080_0000;
    pub const WS_DLGFRAME: u32 = 0x0040_0000;
    pub const WS_VSCROLL: u32 = 0x0020_0000;
    pub const WS_HSCROLL: u32 = 0x0010_0000;
    pub const WS_SYSMENU: u32 = 0x0008_0000;
    pub const WS_THICKFRAME: u32 = 0x0004_0000;
    pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
    pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
    pub const WS_OVERLAPPEDWINDOW: u32 = WS_OVERLAPPED
        | WS_CAPTION
        | WS_SYSMENU
        | WS_THICKFRAME
        | WS_MINIMIZEBOX
        | WS_MAXIMIZEBOX;

    pub const ES_MULTILINE: u32 = 0x0004;
    pub const ES_AUTOVSCROLL: u32 = 0x0040;
    pub const ES_AUTOHSCROLL: u32 = 0x0080;
    pub const ES_RIGHT: u32 = 0x0002;
    pub const ES_READONLY: u32 = 0x0800;

    pub const BS_PUSHBUTTON: u32 = 0x0000;
    pub const BS_DEFPUSHBUTTON: u32 = 0x0001;

    pub const LVS_REPORT: u32 = 0x0001;
    pub const LVS_ICON: u32 = 0x0000;

    pub const TVS_HASBUTTONS: u32 = 0x0001;
    pub const TVS_HASLINES: u32 = 0x0002;
    pub const TVS_LINESATROOT: u32 = 0x0004;

    pub const SBARS_SIZEGRIP: u32 = 0x0100;
    pub const TBSTYLE_FLAT: u32 = 0x0800;
    pub const CBS_DROPDOWN: u32 = 0x0002;
}

/// Supported Windows application and dialog archetypes for pre-warmed previews.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PreviewAppKind {
    Explorer,
    Notepad,
    TaskManager,
    Paint,
    Calculator,
    ControlPanel,
    Regedit,
    WordPad,
    Cmd,
    RunDialog,
    Winver,
    Custom,
}

impl PreviewAppKind {
    /// All built-in preview application archetypes.
    pub const ALL: &'static [PreviewAppKind] = &[
        PreviewAppKind::Explorer,
        PreviewAppKind::Notepad,
        PreviewAppKind::TaskManager,
        PreviewAppKind::Paint,
        PreviewAppKind::Calculator,
        PreviewAppKind::ControlPanel,
        PreviewAppKind::Regedit,
        PreviewAppKind::WordPad,
        PreviewAppKind::Cmd,
        PreviewAppKind::RunDialog,
        PreviewAppKind::Winver,
        PreviewAppKind::Custom,
    ];

    /// Authentic Win32 top-level window class name.
    pub fn window_class(self) -> &'static str {
        match self {
            Self::Explorer => "CabinetWClass",
            Self::Notepad => "Notepad",
            Self::TaskManager => "TaskManagerWindow",
            Self::Paint => "MSPaintApp",
            Self::Calculator => "SciCalc",
            Self::ControlPanel => "CabinetWClass",
            Self::Regedit => "RegEdit_RegEdit",
            Self::WordPad => "WordPadClass",
            Self::Cmd => "ConsoleWindowClass",
            Self::RunDialog => "#32770",
            Self::Winver => "#32770",
            Self::Custom => "CustomWindow",
        }
    }

    /// Default caption title for the application window.
    pub fn default_title(self) -> &'static str {
        match self {
            Self::Explorer => "My Computer",
            Self::Notepad => "Untitled - Notepad",
            Self::TaskManager => "Windows Task Manager",
            Self::Paint => "untitled - Paint",
            Self::Calculator => "Calculator",
            Self::ControlPanel => "Control Panel",
            Self::Regedit => "Registry Editor",
            Self::WordPad => "Document - WordPad",
            Self::Cmd => "C:\\WINDOWS\\system32\\cmd.exe",
            Self::RunDialog => "Run",
            Self::Winver => "About Windows",
            Self::Custom => "Application Window",
        }
    }

    /// Default logical window dimensions in pixels `(width, height)`.
    pub fn default_size(self) -> (i32, i32) {
        match self {
            Self::Explorer => (640, 440),
            Self::Notepad => (560, 400),
            Self::TaskManager => (460, 480),
            Self::Paint => (640, 480),
            Self::Calculator => (260, 260),
            Self::ControlPanel => (620, 420),
            Self::Regedit => (640, 440),
            Self::WordPad => (620, 460),
            Self::Cmd => (640, 360),
            Self::RunDialog => (347, 165),
            Self::Winver => (416, 316),
            Self::Custom => (480, 320),
        }
    }

    /// Executable filename associated with this archetype.
    pub fn exe_name(self) -> &'static str {
        match self {
            Self::Explorer => "explorer.exe",
            Self::Notepad => "notepad.exe",
            Self::TaskManager => "taskmgr.exe",
            Self::Paint => "mspaint.exe",
            Self::Calculator => "calc.exe",
            Self::ControlPanel => "control.exe",
            Self::Regedit => "regedit.exe",
            Self::WordPad => "wordpad.exe",
            Self::Cmd => "cmd.exe",
            Self::RunDialog => "explorer.exe",
            Self::Winver => "winver.exe",
            Self::Custom => "app.exe",
        }
    }

    /// Stable lowercase tag used in DOM `data-app-kind` attributes.
    pub fn dom_tag(self) -> &'static str {
        match self {
            Self::Explorer => "explorer",
            Self::Notepad => "notepad",
            Self::TaskManager => "taskmgr",
            Self::Paint => "paint",
            Self::Calculator => "calculator",
            Self::ControlPanel => "control-panel",
            Self::Regedit => "regedit",
            Self::WordPad => "wordpad",
            Self::Cmd => "cmd",
            Self::RunDialog => "run-dialog",
            Self::Winver => "winver",
            Self::Custom => "custom",
        }
    }

    /// Representative icon glyph for the window titlebar and preview header.
    pub fn icon_glyph(self) -> IconGlyph {
        match self {
            Self::Explorer => IconGlyph::Computer,
            Self::Notepad => IconGlyph::Document,
            Self::TaskManager => IconGlyph::TaskChart,
            Self::Paint => IconGlyph::Palette,
            Self::Calculator => IconGlyph::Calculator,
            Self::ControlPanel => IconGlyph::Gear,
            Self::Regedit => IconGlyph::Registry,
            Self::WordPad => IconGlyph::Document,
            Self::Cmd => IconGlyph::Terminal,
            Self::RunDialog => IconGlyph::Window,
            Self::Winver => IconGlyph::Info,
            Self::Custom => IconGlyph::Window,
        }
    }

    /// Whether this archetype has a standard top-level menu bar (`HMENU != 0`).
    pub fn has_menu_bar(self) -> bool {
        matches!(
            self,
            Self::Explorer
                | Self::Notepad
                | Self::TaskManager
                | Self::Paint
                | Self::Calculator
                | Self::ControlPanel
                | Self::Regedit
                | Self::WordPad
        )
    }
}

/// Visual style era used when emitting preview draw calls and CSS.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PreviewTheme {
    Classic,
    LunaBlue,
    AeroGlass,
    Win10Modern,
    Win11Mica,
}

/// Resolved RGBA palette for a [`PreviewTheme`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ThemePalette {
    pub titlebar_left: Rgba,
    pub titlebar_right: Rgba,
    pub titlebar_text: Rgba,
    pub frame_border: Rgba,
    pub window_bg: Rgba,
    pub client_bg: Rgba,
    pub menu_bg: Rgba,
    pub menu_text: Rgba,
    pub btn_face: Rgba,
    pub btn_highlight: Rgba,
    pub btn_shadow: Rgba,
    pub close_bg: Rgba,
    pub selection_bg: Rgba,
    pub selection_text: Rgba,
    pub text_primary: Rgba,
    pub text_muted: Rgba,
    pub status_bg: Rgba,
    pub corner_radius: u8,
    pub titlebar_height: i32,
    pub font_family: &'static str,
    pub font_size_px: u16,
}

impl PreviewTheme {
    /// Returns the authentic palette metrics for this theme era.
    pub fn palette(self) -> ThemePalette {
        match self {
            Self::Classic => ThemePalette {
                titlebar_left: Rgba::rgb(0x0A, 0x24, 0x6A),
                titlebar_right: Rgba::rgb(0xA6, 0xCA, 0xF0),
                titlebar_text: Rgba::rgb(0xFF, 0xFF, 0xFF),
                frame_border: Rgba::rgb(0x80, 0x80, 0x80),
                window_bg: Rgba::rgb(0xD4, 0xD0, 0xC8),
                client_bg: Rgba::rgb(0xFF, 0xFF, 0xFF),
                menu_bg: Rgba::rgb(0xD4, 0xD0, 0xC8),
                menu_text: Rgba::rgb(0x00, 0x00, 0x00),
                btn_face: Rgba::rgb(0xD4, 0xD0, 0xC8),
                btn_highlight: Rgba::rgb(0xFF, 0xFF, 0xFF),
                btn_shadow: Rgba::rgb(0x80, 0x80, 0x80),
                close_bg: Rgba::rgb(0xD4, 0xD0, 0xC8),
                selection_bg: Rgba::rgb(0x0A, 0x24, 0x6A),
                selection_text: Rgba::rgb(0xFF, 0xFF, 0xFF),
                text_primary: Rgba::rgb(0x00, 0x00, 0x00),
                text_muted: Rgba::rgb(0x55, 0x55, 0x55),
                status_bg: Rgba::rgb(0xD4, 0xD0, 0xC8),
                corner_radius: 0,
                titlebar_height: 22,
                font_family: "Tahoma, sans-serif",
                font_size_px: 11,
            },
            Self::LunaBlue => ThemePalette {
                titlebar_left: Rgba::rgb(0x00, 0x54, 0xE3),
                titlebar_right: Rgba::rgb(0x3D, 0x95, 0xFF),
                titlebar_text: Rgba::rgb(0xFF, 0xFF, 0xFF),
                frame_border: Rgba::rgb(0x00, 0x3C, 0xA5),
                window_bg: Rgba::rgb(0xEC, 0xE9, 0xD8),
                client_bg: Rgba::rgb(0xFF, 0xFF, 0xFF),
                menu_bg: Rgba::rgb(0xEC, 0xE9, 0xD8),
                menu_text: Rgba::rgb(0x00, 0x00, 0x00),
                btn_face: Rgba::rgb(0xEC, 0xE9, 0xD8),
                btn_highlight: Rgba::rgb(0xFF, 0xFF, 0xFF),
                btn_shadow: Rgba::rgb(0xAC, 0xA8, 0x99),
                close_bg: Rgba::rgb(0xD7, 0x43, 0x2E),
                selection_bg: Rgba::rgb(0x31, 0x6A, 0xC5),
                selection_text: Rgba::rgb(0xFF, 0xFF, 0xFF),
                text_primary: Rgba::rgb(0x00, 0x00, 0x00),
                text_muted: Rgba::rgb(0x5A, 0x5A, 0x5A),
                status_bg: Rgba::rgb(0xEC, 0xE9, 0xD8),
                corner_radius: 6,
                titlebar_height: 28,
                font_family: "Tahoma, sans-serif",
                font_size_px: 11,
            },
            Self::AeroGlass => ThemePalette {
                titlebar_left: Rgba::rgba(0x45, 0x80, 0xC4, 0xE6),
                titlebar_right: Rgba::rgba(0x74, 0xB8, 0xFC, 0xE6),
                titlebar_text: Rgba::rgb(0x00, 0x00, 0x00),
                frame_border: Rgba::rgb(0x3B, 0x6E, 0xA5),
                window_bg: Rgba::rgb(0xF0, 0xF0, 0xF0),
                client_bg: Rgba::rgb(0xFF, 0xFF, 0xFF),
                menu_bg: Rgba::rgb(0xF5, 0xF6, 0xF7),
                menu_text: Rgba::rgb(0x1E, 0x1E, 0x1E),
                btn_face: Rgba::rgb(0xE1, 0xE1, 0xE1),
                btn_highlight: Rgba::rgb(0xFF, 0xFF, 0xFF),
                btn_shadow: Rgba::rgb(0xA0, 0xA0, 0xA0),
                close_bg: Rgba::rgb(0xC7, 0x50, 0x50),
                selection_bg: Rgba::rgb(0x33, 0x99, 0xFF),
                selection_text: Rgba::rgb(0xFF, 0xFF, 0xFF),
                text_primary: Rgba::rgb(0x1E, 0x1E, 0x1E),
                text_muted: Rgba::rgb(0x5C, 0x5C, 0x5C),
                status_bg: Rgba::rgb(0xF1, 0xF5, 0xFB),
                corner_radius: 6,
                titlebar_height: 28,
                font_family: "Segoe UI, sans-serif",
                font_size_px: 12,
            },
            Self::Win10Modern => ThemePalette {
                titlebar_left: Rgba::rgb(0xFF, 0xFF, 0xFF),
                titlebar_right: Rgba::rgb(0xFF, 0xFF, 0xFF),
                titlebar_text: Rgba::rgb(0x00, 0x00, 0x00),
                frame_border: Rgba::rgb(0x00, 0x78, 0xD7),
                window_bg: Rgba::rgb(0xF3, 0xF3, 0xF3),
                client_bg: Rgba::rgb(0xFF, 0xFF, 0xFF),
                menu_bg: Rgba::rgb(0xFF, 0xFF, 0xFF),
                menu_text: Rgba::rgb(0x1A, 0x1A, 0x1A),
                btn_face: Rgba::rgb(0xE1, 0xE1, 0xE1),
                btn_highlight: Rgba::rgb(0xFF, 0xFF, 0xFF),
                btn_shadow: Rgba::rgb(0xAD, 0xAD, 0xAD),
                close_bg: Rgba::rgb(0xE8, 0x11, 0x23),
                selection_bg: Rgba::rgb(0x00, 0x78, 0xD7),
                selection_text: Rgba::rgb(0xFF, 0xFF, 0xFF),
                text_primary: Rgba::rgb(0x1A, 0x1A, 0x1A),
                text_muted: Rgba::rgb(0x66, 0x66, 0x66),
                status_bg: Rgba::rgb(0xF3, 0xF3, 0xF3),
                corner_radius: 0,
                titlebar_height: 30,
                font_family: "Segoe UI, sans-serif",
                font_size_px: 12,
            },
            Self::Win11Mica => ThemePalette {
                titlebar_left: Rgba::rgb(0xF3, 0xF6, 0xFB),
                titlebar_right: Rgba::rgb(0xEE, 0xF3, 0xFA),
                titlebar_text: Rgba::rgb(0x1A, 0x1A, 0x1A),
                frame_border: Rgba::rgb(0xC8, 0xD0, 0xDA),
                window_bg: Rgba::rgb(0xF9, 0xF9, 0xF9),
                client_bg: Rgba::rgb(0xFF, 0xFF, 0xFF),
                menu_bg: Rgba::rgb(0xF9, 0xF9, 0xF9),
                menu_text: Rgba::rgb(0x1A, 0x1A, 0x1A),
                btn_face: Rgba::rgb(0xF5, 0xF5, 0xF5),
                btn_highlight: Rgba::rgb(0xFF, 0xFF, 0xFF),
                btn_shadow: Rgba::rgb(0xD0, 0xD0, 0xD0),
                close_bg: Rgba::rgb(0xC4, 0x2B, 0x1C),
                selection_bg: Rgba::rgb(0x00, 0x67, 0xC0),
                selection_text: Rgba::rgb(0xFF, 0xFF, 0xFF),
                text_primary: Rgba::rgb(0x1A, 0x1A, 0x1A),
                text_muted: Rgba::rgb(0x5E, 0x5E, 0x5E),
                status_bg: Rgba::rgb(0xF3, 0xF3, 0xF3),
                corner_radius: 8,
                titlebar_height: 32,
                font_family: "Segoe UI Variable, Segoe UI, sans-serif",
                font_size_px: 12,
            },
        }
    }
}

/// 2D integer rectangle in logical window coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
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
        self.x.saturating_add(self.w)
    }

    pub const fn bottom(self) -> i32 {
        self.y.saturating_add(self.h)
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn inset(self, dx: i32, dy: i32) -> Self {
        Self {
            x: self.x.saturating_add(dx),
            y: self.y.saturating_add(dy),
            w: self.w.saturating_sub(dx.saturating_mul(2)),
            h: self.h.saturating_sub(dy.saturating_mul(2)),
        }
    }

    /// Maps this rectangle from `(src_w, src_h)` to `(dst_w, dst_h)` using exact integer scaling.
    pub fn scale_to(self, src_w: i32, src_h: i32, dst_w: i32, dst_h: i32) -> Self {
        if src_w <= 0 || src_h <= 0 || dst_w <= 0 || dst_h <= 0 {
            return Self::default();
        }
        let x0 = ((self.x as i64) * (dst_w as i64) / (src_w as i64)) as i32;
        let y0 = ((self.y as i64) * (dst_h as i64) / (src_h as i64)) as i32;
        let x1 = ((self.right() as i64) * (dst_w as i64) / (src_w as i64)) as i32;
        let y1 = ((self.bottom() as i64) * (dst_h as i64) / (src_h as i64)) as i32;
        let w = if self.w > 0 && x1 == x0 { 1 } else { (x1 - x0).max(0) };
        let h = if self.h > 0 && y1 == y0 { 1 } else { (y1 - y0).max(0) };
        Self { x: x0, y: y0, w, h }
    }
}

/// Straight-alpha RGBA8888 color.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const TRANSPARENT: Self = Self { r: 0, g: 0, b: 0, a: 0 };

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Formats color as `#RRGGBB` when opaque or `rgba(r,g,b,a)` when translucent.
    pub fn to_css(self) -> String {
        if self.a == 255 {
            format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
        } else {
            let alpha_pct = ((self.a as u32) * 100 + 127) / 255;
            format!(
                "rgba({},{},{},{}.{:02})",
                self.r,
                self.g,
                self.b,
                alpha_pct / 100,
                alpha_pct % 100
            )
        }
    }

    /// Linearly interpolates between `self` and `other` with `t` in `0..=255`.
    pub const fn lerp(self, other: Self, t: u8) -> Self {
        let inv = 255 - (t as u16);
        let t16 = t as u16;
        Self {
            r: (((self.r as u16) * inv + (other.r as u16) * t16) / 255) as u8,
            g: (((self.g as u16) * inv + (other.g as u16) * t16) / 255) as u8,
            b: (((self.b as u16) * inv + (other.b as u16) * t16) / 255) as u8,
            a: (((self.a as u16) * inv + (other.a as u16) * t16) / 255) as u8,
        }
    }
}

/// Monotonic allocator producing unique, non-zero Win32-style handles (`HWND`, `HDC`, `HMENU`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandleAllocator {
    next_hwnd: u32,
    next_hdc: u32,
    next_hmenu: u32,
}

impl Default for HandleAllocator {
    fn default() -> Self {
        Self::new()
    }
}

impl HandleAllocator {
    pub const fn new() -> Self {
        Self {
            next_hwnd: 0x0001_0010,
            next_hdc: 0x0101_0010,
            next_hmenu: 0x0201_0010,
        }
    }

    pub fn alloc_hwnd(&mut self) -> u32 {
        let h = self.next_hwnd;
        self.next_hwnd = self.next_hwnd.wrapping_add(0x10);
        if self.next_hwnd == 0 {
            self.next_hwnd = 0x0001_0010;
        }
        h
    }

    pub fn alloc_hdc(&mut self) -> u32 {
        let h = self.next_hdc;
        self.next_hdc = self.next_hdc.wrapping_add(0x10);
        if self.next_hdc == 0 {
            self.next_hdc = 0x0101_0010;
        }
        h
    }

    pub fn alloc_hmenu(&mut self) -> u32 {
        let h = self.next_hmenu;
        self.next_hmenu = self.next_hmenu.wrapping_add(0x10);
        if self.next_hmenu == 0 {
            self.next_hmenu = 0x0201_0010;
        }
        h
    }
}

/// A pre-warmed Win32 child control handle owned by a [`PrewarmedWindowHandles`] instance.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrewarmedControlHandle {
    pub hwnd: u32,
    pub control_id: u16,
    pub class_name: String,
    pub title: String,
    pub rect: PreviewRect,
    pub style: u32,
}

/// Complete set of pre-warmed Win32 handles for a window and its child controls.
///
/// Created when a preview is instantiated and adopted directly by the running program
/// via [`LivePreviewRegistry::adopt_handles`] so the program writes into the exact same
/// `HWND`, `HDC`, `HMENU`, and child controls without recreating them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrewarmedWindowHandles {
    pub hwnd: u32,
    pub hdc: u32,
    pub hmenu: u32,
    pub app_kind: PreviewAppKind,
    pub class_name: String,
    pub title: String,
    pub rect: PreviewRect,
    pub style: u32,
    pub child_controls: Vec<PrewarmedControlHandle>,
    pub adopted: bool,
    pub owner_pid: Option<u32>,
}

impl PrewarmedWindowHandles {
    /// Looks up a pre-warmed child control by its dialog/control identifier.
    pub fn find_control(&self, control_id: u16) -> Option<&PrewarmedControlHandle> {
        self.child_controls.iter().find(|c| c.control_id == control_id)
    }

    /// Looks up a pre-warmed child control by its `HWND`.
    pub fn find_control_by_hwnd(&self, hwnd: u32) -> Option<&PrewarmedControlHandle> {
        self.child_controls.iter().find(|c| c.hwnd == hwnd)
    }

    /// Looks up the first child control matching a Win32 class name.
    pub fn find_control_by_class(&self, class_name: &str) -> Option<&PrewarmedControlHandle> {
        self.child_controls.iter().find(|c| c.class_name == class_name)
    }

    /// Returns the top-level `HWND` followed by every child control `HWND`.
    pub fn all_hwnds(&self) -> Vec<u32> {
        let mut out = Vec::with_capacity(1 + self.child_controls.len());
        out.push(self.hwnd);
        for c in &self.child_controls {
            out.push(c.hwnd);
        }
        out
    }
}

/// 3D edge bevel style matching Win32 `DrawEdge`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BevelStyle {
    Raised,
    Sunken,
    Etched,
    Bump,
    Flat,
}

/// Horizontal text alignment matching `DT_LEFT`, `DT_CENTER`, `DT_RIGHT`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

/// Built-in vector/pixel icon glyphs for previews without external image assets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IconGlyph {
    Folder,
    Computer,
    Document,
    Terminal,
    Gear,
    Palette,
    Calculator,
    Registry,
    TaskChart,
    Info,
    Window,
    Close,
    Minimize,
    Maximize,
}

/// Visual-style 9-slice theme part identifiers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NineSlicePart {
    WindowFrame,
    TitleBarActive,
    TitleBarInactive,
    ButtonNormal,
    ButtonDefault,
    TabItem,
    EditField,
    StatusBar,
    MenuBar,
    ToolbarBand,
    GroupBox,
}

/// Geometric primitive drawn inside a canvas region (e.g. Paint or Task Manager graphs).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CanvasShape {
    Line { x0: i32, y0: i32, x1: i32, y1: i32 },
    Rect,
    Ellipse,
    Grid { step_x: i32, step_y: i32 },
}

/// Lightweight draw-call operation stored in a [`LivePreviewScene`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PreviewDrawOp {
    FillRect {
        rect: PreviewRect,
        color: Rgba,
    },
    GradientRect {
        rect: PreviewRect,
        start: Rgba,
        end: Rgba,
        horizontal: bool,
    },
    NineSlice {
        rect: PreviewRect,
        part: NineSlicePart,
        bg: Rgba,
        border: Rgba,
        radius: u8,
    },
    BevelEdge {
        rect: PreviewRect,
        style: BevelStyle,
        light: Rgba,
        dark: Rgba,
    },
    TextRun {
        rect: PreviewRect,
        text: String,
        font_family: String,
        font_size_px: u16,
        bold: bool,
        color: Rgba,
        align: TextAlign,
    },
    Icon {
        rect: PreviewRect,
        glyph: IconGlyph,
        primary: Rgba,
        secondary: Rgba,
    },
    Scrollbar {
        rect: PreviewRect,
        vertical: bool,
        thumb_pos_pct: u8,
        thumb_size_pct: u8,
        track: Rgba,
        thumb: Rgba,
    },
    ListRow {
        rect: PreviewRect,
        columns: Vec<String>,
        selected: bool,
        bg: Rgba,
        text_color: Rgba,
        font_size_px: u16,
    },
    TreeRow {
        rect: PreviewRect,
        depth: u8,
        expanded: Option<bool>,
        label: String,
        selected: bool,
        glyph: IconGlyph,
        bg: Rgba,
        text_color: Rgba,
    },
    CanvasPrimitive {
        rect: PreviewRect,
        kind: CanvasShape,
        stroke: Rgba,
        fill: Option<Rgba>,
    },
    ControlAnchor {
        hwnd: u32,
        control_id: u16,
        class_name: String,
        rect: PreviewRect,
    },
}

/// Draw-call scene graph for a single window with dirty-generation (`draw_gen`) tracking.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LivePreviewScene {
    pub hwnd: u32,
    pub hdc: u32,
    pub width: i32,
    pub height: i32,
    pub theme: PreviewTheme,
    pub draw_gen: u64,
    pub ops: Vec<PreviewDrawOp>,
}

impl LivePreviewScene {
    pub fn new(hwnd: u32, hdc: u32, width: i32, height: i32, theme: PreviewTheme) -> Self {
        Self {
            hwnd,
            hdc,
            width: width.max(1),
            height: height.max(1),
            theme,
            draw_gen: 1,
            ops: Vec::new(),
        }
    }

    pub fn push(&mut self, op: PreviewDrawOp) {
        self.ops.push(op);
    }

    pub fn bump_gen(&mut self) -> u64 {
        self.draw_gen = self.draw_gen.wrapping_add(1).max(1);
        self.draw_gen
    }

    pub fn op_count(&self) -> usize {
        self.ops.len()
    }
}

/// Builds the pre-warmed Win32 handle hierarchy for the specified application archetype.
pub fn prewarm_app_handles(
    alloc: &mut HandleAllocator,
    app_kind: PreviewAppKind,
    title: Option<&str>,
    width: i32,
    height: i32,
    theme: PreviewTheme,
) -> PrewarmedWindowHandles {
    let hwnd = alloc.alloc_hwnd();
    let hdc = alloc.alloc_hdc();
    let hmenu = if app_kind.has_menu_bar() {
        alloc.alloc_hmenu()
    } else {
        0
    };
    let pal = theme.palette();
    let title_str = title.unwrap_or_else(|| app_kind.default_title()).to_string();
    let w = width.max(160);
    let h = height.max(100);
    let tb_h = pal.titlebar_height;
    let menu_h = if app_kind.has_menu_bar() { 20 } else { 0 };
    let status_h = 20;
    let client_y = tb_h + menu_h;
    let client_h = (h - client_y - 4).max(40);
    let inner_w = (w - 8).max(120);

    let style = match app_kind {
        PreviewAppKind::RunDialog | PreviewAppKind::Winver => {
            ws::WS_POPUP | ws::WS_CAPTION | ws::WS_SYSMENU | ws::WS_DLGFRAME | ws::WS_VISIBLE
        }
        _ => ws::WS_OVERLAPPEDWINDOW | ws::WS_VISIBLE | ws::WS_CLIPCHILDREN,
    };

    let mut controls = Vec::new();
    let mut add_ctrl =
        |id: u16, class: &str, ctrl_title: &str, rect: PreviewRect, ctrl_style: u32| {
            controls.push(PrewarmedControlHandle {
                hwnd: alloc.alloc_hwnd(),
                control_id: id,
                class_name: class.to_string(),
                title: ctrl_title.to_string(),
                rect,
                style: ws::WS_CHILD | ws::WS_VISIBLE | ctrl_style,
            });
        };

    match app_kind {
        PreviewAppKind::Explorer => {
            add_ctrl(
                0xA001,
                "ReBarWindow32",
                "Toolbar Band",
                PreviewRect::new(4, client_y, inner_w, 28),
                ws::WS_CLIPSIBLINGS,
            );
            add_ctrl(
                0xA002,
                "ToolbarWindow32",
                "Standard Buttons",
                PreviewRect::new(6, client_y + 2, inner_w - 4, 24),
                ws::TBSTYLE_FLAT,
            );
            add_ctrl(
                0xA003,
                "ComboBoxEx32",
                "Address: C:\\",
                PreviewRect::new(4, client_y + 30, inner_w, 22),
                ws::CBS_DROPDOWN,
            );
            let body_y = client_y + 54;
            let body_h = (h - body_y - status_h - 4).max(32);
            let tree_w = (inner_w / 3).clamp(110, 200);
            add_ctrl(
                0xA004,
                "SysTreeView32",
                "Folders",
                PreviewRect::new(4, body_y, tree_w, body_h),
                ws::TVS_HASBUTTONS | ws::TVS_HASLINES | ws::TVS_LINESATROOT | ws::WS_BORDER,
            );
            add_ctrl(
                0xA005,
                "SysListView32",
                "FolderView",
                PreviewRect::new(6 + tree_w, body_y, inner_w - tree_w - 2, body_h),
                ws::LVS_REPORT | ws::WS_BORDER | ws::WS_VSCROLL,
            );
            add_ctrl(
                0xA006,
                "msctls_statusbar32",
                "4 objects",
                PreviewRect::new(4, h - status_h - 4, inner_w, status_h),
                ws::SBARS_SIZEGRIP,
            );
        }
        PreviewAppKind::Notepad => {
            let edit_h = (h - client_y - status_h - 4).max(32);
            add_ctrl(
                15,
                "Edit",
                "",
                PreviewRect::new(4, client_y, inner_w, edit_h),
                ws::ES_MULTILINE
                    | ws::ES_AUTOVSCROLL
                    | ws::ES_AUTOHSCROLL
                    | ws::WS_VSCROLL
                    | ws::WS_HSCROLL,
            );
            add_ctrl(
                1025,
                "msctls_statusbar32",
                "Ln 1, Col 1",
                PreviewRect::new(4, h - status_h - 4, inner_w, status_h),
                ws::SBARS_SIZEGRIP,
            );
        }
        PreviewAppKind::TaskManager => {
            add_ctrl(
                1000,
                "SysTabControl32",
                "Tabs",
                PreviewRect::new(8, client_y + 4, inner_w - 8, client_h - status_h - 8),
                ws::WS_CLIPSIBLINGS,
            );
            let list_h = (client_h - status_h - 68).max(40);
            add_ctrl(
                1009,
                "SysListView32",
                "Processes",
                PreviewRect::new(14, client_y + 28, inner_w - 20, list_h),
                ws::LVS_REPORT | ws::WS_BORDER | ws::WS_VSCROLL,
            );
            add_ctrl(
                1010,
                "Button",
                "End Process",
                PreviewRect::new(inner_w - 100, client_y + 34 + list_h, 94, 24),
                ws::BS_PUSHBUTTON,
            );
            add_ctrl(
                1011,
                "msctls_statusbar32",
                "Processes: 24  CPU Usage: 2%",
                PreviewRect::new(4, h - status_h - 4, inner_w, status_h),
                ws::SBARS_SIZEGRIP,
            );
        }
        PreviewAppKind::Paint => {
            let tool_w = 56;
            let color_h = 34;
            let canvas_h = (client_h - color_h - status_h - 6).max(40);
            add_ctrl(
                2001,
                "AfxControlBar42u",
                "Tool Box",
                PreviewRect::new(4, client_y + 2, tool_w, canvas_h),
                ws::WS_BORDER,
            );
            add_ctrl(
                2002,
                "AfxFrameOrView42u",
                "Canvas",
                PreviewRect::new(
                    6 + tool_w,
                    client_y + 2,
                    (inner_w - tool_w - 2).max(60),
                    canvas_h,
                ),
                ws::WS_BORDER | ws::WS_HSCROLL | ws::WS_VSCROLL,
            );
            add_ctrl(
                2003,
                "AfxControlBar42u",
                "Color Box",
                PreviewRect::new(4, client_y + canvas_h + 4, inner_w, color_h),
                ws::WS_BORDER,
            );
            add_ctrl(
                2004,
                "msctls_statusbar32",
                "For Help, click Help Topics on the Help Menu.",
                PreviewRect::new(4, h - status_h - 4, inner_w, status_h),
                ws::SBARS_SIZEGRIP,
            );
        }
        PreviewAppKind::Calculator => {
            add_ctrl(
                403,
                "Edit",
                "0.",
                PreviewRect::new(10, client_y + 6, inner_w - 12, 24),
                ws::ES_RIGHT | ws::ES_READONLY | ws::WS_BORDER,
            );
            let labels = [
                (83u16, "Backspace"),
                (82, "CE"),
                (81, "C"),
                (131, "7"),
                (132, "8"),
                (133, "9"),
                (91, "/"),
                (128, "4"),
                (129, "5"),
                (130, "6"),
                (92, "*"),
                (125, "1"),
                (126, "2"),
                (127, "3"),
                (94, "-"),
                (124, "0"),
                (84, "."),
                (93, "+"),
                (121, "="),
            ];
            let top_y = client_y + 38;
            let btn_w = ((inner_w - 24) / 4).max(32);
            let btn_h = 26;
            for (idx, (id, lbl)) in labels.iter().enumerate() {
                let (col, row) = if idx < 3 {
                    (idx as i32, 0)
                } else {
                    let g = (idx - 3) as i32;
                    (g % 4, 1 + g / 4)
                };
                let bx = 10 + col * (btn_w + 4);
                let by = top_y + row * (btn_h + 4);
                add_ctrl(
                    *id,
                    "Button",
                    lbl,
                    PreviewRect::new(bx, by, btn_w, btn_h),
                    ws::BS_PUSHBUTTON,
                );
            }
        }
        PreviewAppKind::ControlPanel => {
            add_ctrl(
                0xB001,
                "ToolbarWindow32",
                "Standard Buttons",
                PreviewRect::new(4, client_y, inner_w, 26),
                ws::TBSTYLE_FLAT,
            );
            add_ctrl(
                0xB002,
                "ComboBoxEx32",
                "Control Panel",
                PreviewRect::new(4, client_y + 28, inner_w, 22),
                ws::CBS_DROPDOWN,
            );
            let list_h = (h - client_y - 54 - status_h - 4).max(40);
            add_ctrl(
                0xB003,
                "SysListView32",
                "Control Panel Items",
                PreviewRect::new(4, client_y + 52, inner_w, list_h),
                ws::LVS_ICON | ws::WS_BORDER | ws::WS_VSCROLL,
            );
            add_ctrl(
                0xB004,
                "msctls_statusbar32",
                "Pick a category or applet",
                PreviewRect::new(4, h - status_h - 4, inner_w, status_h),
                ws::SBARS_SIZEGRIP,
            );
        }
        PreviewAppKind::Regedit => {
            let body_h = (h - client_y - status_h - 4).max(40);
            let tree_w = (inner_w / 3).clamp(140, 220);
            add_ctrl(
                3001,
                "SysTreeView32",
                "Registry Tree",
                PreviewRect::new(4, client_y, tree_w, body_h),
                ws::TVS_HASBUTTONS | ws::TVS_HASLINES | ws::TVS_LINESATROOT | ws::WS_BORDER,
            );
            add_ctrl(
                3002,
                "SysListView32",
                "Registry Values",
                PreviewRect::new(6 + tree_w, client_y, inner_w - tree_w - 2, body_h),
                ws::LVS_REPORT | ws::WS_BORDER | ws::WS_VSCROLL,
            );
            add_ctrl(
                3003,
                "msctls_statusbar32",
                "My Computer\\HKEY_LOCAL_MACHINE\\SOFTWARE",
                PreviewRect::new(4, h - status_h - 4, inner_w, status_h),
                ws::SBARS_SIZEGRIP,
            );
        }
        PreviewAppKind::WordPad => {
            add_ctrl(
                4001,
                "ToolbarWindow32",
                "Standard",
                PreviewRect::new(4, client_y, inner_w, 24),
                ws::TBSTYLE_FLAT,
            );
            add_ctrl(
                4002,
                "ToolbarWindow32",
                "Format Bar",
                PreviewRect::new(4, client_y + 26, inner_w, 24),
                ws::TBSTYLE_FLAT,
            );
            let doc_h = (h - client_y - 54 - status_h - 4).max(40);
            add_ctrl(
                4003,
                "RichEdit20W",
                "",
                PreviewRect::new(4, client_y + 52, inner_w, doc_h),
                ws::ES_MULTILINE | ws::WS_VSCROLL | ws::WS_BORDER,
            );
            add_ctrl(
                4004,
                "msctls_statusbar32",
                "For Help, press F1",
                PreviewRect::new(4, h - status_h - 4, inner_w, status_h),
                ws::SBARS_SIZEGRIP,
            );
        }
        PreviewAppKind::Cmd => {
            add_ctrl(
                5001,
                "ConsoleScreenBuffer",
                "C:\\>",
                PreviewRect::new(4, client_y, inner_w - 16, client_h),
                ws::WS_VSCROLL,
            );
            add_ctrl(
                5002,
                "ScrollBar",
                "",
                PreviewRect::new(4 + inner_w - 16, client_y, 16, client_h),
                ws::WS_VSCROLL,
            );
        }
        PreviewAppKind::RunDialog => {
            add_ctrl(
                12297,
                "Static",
                "Type the name of a program, folder, document, or Internet resource.",
                PreviewRect::new(54, tb_h + 12, inner_w - 60, 34),
                0,
            );
            add_ctrl(
                12298,
                "ComboBox",
                "notepad.exe",
                PreviewRect::new(54, tb_h + 56, inner_w - 60, 22),
                ws::CBS_DROPDOWN | ws::WS_BORDER,
            );
            add_ctrl(
                1,
                "Button",
                "OK",
                PreviewRect::new(inner_w - 234, h - 34, 72, 24),
                ws::BS_DEFPUSHBUTTON,
            );
            add_ctrl(
                2,
                "Button",
                "Cancel",
                PreviewRect::new(inner_w - 156, h - 34, 72, 24),
                ws::BS_PUSHBUTTON,
            );
            add_ctrl(
                12288,
                "Button",
                "Browse...",
                PreviewRect::new(inner_w - 78, h - 34, 72, 24),
                ws::BS_PUSHBUTTON,
            );
        }
        PreviewAppKind::Winver => {
            add_ctrl(
                6001,
                "Static",
                "Microsoft Windows",
                PreviewRect::new(12, tb_h + 8, inner_w - 16, 56),
                0,
            );
            add_ctrl(
                6002,
                "Static",
                "Version 5.1 (Build 2600.xpsp_sp3_gdr)",
                PreviewRect::new(16, tb_h + 76, inner_w - 24, 96),
                0,
            );
            add_ctrl(
                1,
                "Button",
                "OK",
                PreviewRect::new(inner_w - 82, h - 34, 74, 24),
                ws::BS_DEFPUSHBUTTON,
            );
        }
        PreviewAppKind::Custom => {
            let body_h = (h - client_y - status_h - 4).max(32);
            add_ctrl(
                7001,
                "Static",
                &title_str,
                PreviewRect::new(4, client_y, inner_w, body_h),
                ws::WS_BORDER,
            );
            add_ctrl(
                7002,
                "msctls_statusbar32",
                "Ready",
                PreviewRect::new(4, h - status_h - 4, inner_w, status_h),
                ws::SBARS_SIZEGRIP,
            );
        }
    }

    PrewarmedWindowHandles {
        hwnd,
        hdc,
        hmenu,
        app_kind,
        class_name: app_kind.window_class().to_string(),
        title: title_str,
        rect: PreviewRect::new(0, 0, w, h),
        style,
        child_controls: controls,
        adopted: false,
        owner_pid: None,
    }
}

/// Builds a complete live draw-call scene for the given pre-warmed window handles and theme.
pub fn build_live_preview_scene(
    handles: &PrewarmedWindowHandles,
    theme: PreviewTheme,
    active: bool,
) -> LivePreviewScene {
    let pal = theme.palette();
    let w = handles.rect.w.max(160);
    let h = handles.rect.h.max(100);
    let mut scene = LivePreviewScene::new(handles.hwnd, handles.hdc, w, h, theme);

    // 1. Window outer frame
    scene.push(PreviewDrawOp::NineSlice {
        rect: PreviewRect::new(0, 0, w, h),
        part: NineSlicePart::WindowFrame,
        bg: pal.window_bg,
        border: pal.frame_border,
        radius: pal.corner_radius,
    });

    // 2. Title bar gradient + icon + caption + window buttons
    let tb_h = pal.titlebar_height;
    let tb_rect = PreviewRect::new(1, 1, w - 2, tb_h);
    let (tb_l, tb_r) = if active {
        (pal.titlebar_left, pal.titlebar_right)
    } else {
        (
            Rgba::rgb(0x7A, 0x96, 0xDF),
            Rgba::rgb(0xA8, 0xBD, 0xEB),
        )
    };
    scene.push(PreviewDrawOp::GradientRect {
        rect: tb_rect,
        start: tb_l,
        end: tb_r,
        horizontal: true,
    });
    if theme == PreviewTheme::AeroGlass && active {
        // Active Win7 Aero glass inner 1px white highlight border.
        scene.push(PreviewDrawOp::NineSlice {
            rect: PreviewRect::new(1, 1, (w - 2).max(0), (h - 2).max(0)),
            part: NineSlicePart::WindowFrame,
            bg: Rgba::rgba(0, 0, 0, 0),
            border: Rgba::rgba(0xFF, 0xFF, 0xFF, 0xB8),
            radius: pal.corner_radius.saturating_sub(1),
        });
    }
    scene.push(PreviewDrawOp::Icon {
        rect: PreviewRect::new(6, (tb_h - 14) / 2 + 1, 14, 14),
        glyph: handles.app_kind.icon_glyph(),
        primary: pal.titlebar_text,
        secondary: pal.selection_bg,
    });
    let (caption_font, caption_size_px, caption_bold) = match theme {
        PreviewTheme::LunaBlue => ("Trebuchet MS, Tahoma, sans-serif", 13, true),
        PreviewTheme::AeroGlass => ("Segoe UI, sans-serif", 12, false),
        _ => (pal.font_family, pal.font_size_px, true),
    };
    let caption_rect = PreviewRect::new(24, 2, (w - 92).max(40), tb_h - 2);
    if theme == PreviewTheme::LunaBlue && active {
        // Authentic 1px dark-blue (#0A1883) WinXP Luna caption drop shadow.
        scene.push(PreviewDrawOp::TextRun {
            rect: PreviewRect::new(
                caption_rect.x + 1,
                caption_rect.y + 1,
                caption_rect.w,
                caption_rect.h,
            ),
            text: handles.title.clone(),
            font_family: caption_font.to_string(),
            font_size_px: caption_size_px,
            bold: caption_bold,
            color: Rgba::rgb(0x0A, 0x18, 0x83),
            align: TextAlign::Left,
        });
    }
    scene.push(PreviewDrawOp::TextRun {
        rect: caption_rect,
        text: handles.title.clone(),
        font_family: caption_font.to_string(),
        font_size_px: caption_size_px,
        bold: caption_bold,
        color: pal.titlebar_text,
        align: TextAlign::Left,
    });

    // Minimize / Maximize / Close caption buttons
    let btn_sz = (tb_h - 8).clamp(14, 20);
    let btn_y = (tb_h - btn_sz) / 2 + 1;
    let close_x = w - btn_sz - 6;
    if !matches!(handles.app_kind, PreviewAppKind::RunDialog | PreviewAppKind::Winver) {
        let min_x = close_x - (btn_sz + 3) * 2;
        let max_x = close_x - (btn_sz + 3);
        scene.push(PreviewDrawOp::NineSlice {
            rect: PreviewRect::new(min_x, btn_y, btn_sz, btn_sz),
            part: NineSlicePart::ButtonNormal,
            bg: pal.btn_face,
            border: pal.btn_shadow,
            radius: 2,
        });
        scene.push(PreviewDrawOp::Icon {
            rect: PreviewRect::new(min_x + 3, btn_y + 3, btn_sz - 6, btn_sz - 6),
            glyph: IconGlyph::Minimize,
            primary: pal.text_primary,
            secondary: pal.btn_shadow,
        });
        scene.push(PreviewDrawOp::NineSlice {
            rect: PreviewRect::new(max_x, btn_y, btn_sz, btn_sz),
            part: NineSlicePart::ButtonNormal,
            bg: pal.btn_face,
            border: pal.btn_shadow,
            radius: 2,
        });
        scene.push(PreviewDrawOp::Icon {
            rect: PreviewRect::new(max_x + 3, btn_y + 3, btn_sz - 6, btn_sz - 6),
            glyph: IconGlyph::Maximize,
            primary: pal.text_primary,
            secondary: pal.btn_shadow,
        });
    }
    scene.push(PreviewDrawOp::NineSlice {
        rect: PreviewRect::new(close_x, btn_y, btn_sz, btn_sz),
        part: NineSlicePart::ButtonNormal,
        bg: pal.close_bg,
        border: pal.btn_shadow,
        radius: 2,
    });
    scene.push(PreviewDrawOp::Icon {
        rect: PreviewRect::new(close_x + 3, btn_y + 3, btn_sz - 6, btn_sz - 6),
        glyph: IconGlyph::Close,
        primary: Rgba::rgb(0xFF, 0xFF, 0xFF),
        secondary: pal.close_bg,
    });

    // 3. Optional Menu bar
    let menu_y = tb_h + 1;
    if handles.hmenu != 0 {
        let menu_rect = PreviewRect::new(4, menu_y, w - 8, 19);
        scene.push(PreviewDrawOp::NineSlice {
            rect: menu_rect,
            part: NineSlicePart::MenuBar,
            bg: pal.menu_bg,
            border: pal.btn_shadow,
            radius: 0,
        });
        let menu_text = match handles.app_kind {
            PreviewAppKind::Explorer | PreviewAppKind::ControlPanel => {
                "File   Edit   View   Favorites   Tools   Help"
            }
            PreviewAppKind::Notepad => "File   Edit   Format   View   Help",
            PreviewAppKind::TaskManager => "File   Options   View   Shut Down   Help",
            PreviewAppKind::Paint => "File   Edit   View   Image   Colors   Help",
            PreviewAppKind::Calculator => "Edit   View   Help",
            PreviewAppKind::Regedit => "File   Edit   View   Favorites   Help",
            PreviewAppKind::WordPad => "File   Edit   View   Insert   Format   Help",
            _ => "File   Edit   Help",
        };
        scene.push(PreviewDrawOp::TextRun {
            rect: PreviewRect::new(10, menu_y + 3, w - 20, 14),
            text: menu_text.to_string(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.menu_text,
            align: TextAlign::Left,
        });
    }

    // 4. Emit control anchors and app-specific live UI draw calls
    for ctrl in &handles.child_controls {
        scene.push(PreviewDrawOp::ControlAnchor {
            hwnd: ctrl.hwnd,
            control_id: ctrl.control_id,
            class_name: ctrl.class_name.clone(),
            rect: ctrl.rect,
        });
    }

    match handles.app_kind {
        PreviewAppKind::Explorer => emit_explorer_body(&mut scene, handles, &pal),
        PreviewAppKind::Notepad => emit_notepad_body(&mut scene, handles, &pal),
        PreviewAppKind::TaskManager => emit_taskmgr_body(&mut scene, handles, &pal),
        PreviewAppKind::Paint => emit_paint_body(&mut scene, handles, &pal),
        PreviewAppKind::Calculator => emit_calc_body(&mut scene, handles, &pal),
        PreviewAppKind::ControlPanel => emit_control_panel_body(&mut scene, handles, &pal),
        PreviewAppKind::Regedit => emit_regedit_body(&mut scene, handles, &pal),
        PreviewAppKind::WordPad => emit_wordpad_body(&mut scene, handles, &pal),
        PreviewAppKind::Cmd => emit_cmd_body(&mut scene, handles, &pal),
        PreviewAppKind::RunDialog => emit_run_dialog_body(&mut scene, handles, &pal),
        PreviewAppKind::Winver => emit_winver_body(&mut scene, handles, &pal),
        PreviewAppKind::Custom => emit_custom_body(&mut scene, handles, &pal),
    }

    scene
}

fn emit_status_bar(scene: &mut LivePreviewScene, ctrl: &PrewarmedControlHandle, pal: &ThemePalette) {
    scene.push(PreviewDrawOp::NineSlice {
        rect: ctrl.rect,
        part: NineSlicePart::StatusBar,
        bg: pal.status_bg,
        border: pal.btn_shadow,
        radius: 0,
    });
    scene.push(PreviewDrawOp::BevelEdge {
        rect: ctrl.rect,
        style: BevelStyle::Sunken,
        light: pal.btn_highlight,
        dark: pal.btn_shadow,
    });
    scene.push(PreviewDrawOp::TextRun {
        rect: ctrl.rect.inset(6, 3),
        text: ctrl.title.clone(),
        font_family: pal.font_family.to_string(),
        font_size_px: pal.font_size_px.saturating_sub(1).max(9),
        bold: false,
        color: pal.text_muted,
        align: TextAlign::Left,
    });
}

fn emit_explorer_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(tb) = handles.find_control(0xA002) {
        scene.push(PreviewDrawOp::NineSlice {
            rect: tb.rect,
            part: NineSlicePart::ToolbarBand,
            bg: pal.window_bg,
            border: pal.btn_shadow,
            radius: 0,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: tb.rect.inset(6, 4),
            text: "Back   Forward   Up   |   Search   Folders".to_string(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(addr) = handles.find_control(0xA003) {
        scene.push(PreviewDrawOp::NineSlice {
            rect: addr.rect,
            part: NineSlicePart::EditField,
            bg: pal.client_bg,
            border: pal.btn_shadow,
            radius: 0,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: addr.rect.inset(6, 3),
            text: addr.title.clone(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(tree) = handles.find_control(0xA004) {
        scene.push(PreviewDrawOp::FillRect {
            rect: tree.rect,
            color: pal.client_bg,
        });
        scene.push(PreviewDrawOp::BevelEdge {
            rect: tree.rect,
            style: BevelStyle::Sunken,
            light: pal.btn_highlight,
            dark: pal.btn_shadow,
        });
        let nodes = [
            (0u8, Some(true), "Desktop", false, IconGlyph::Computer),
            (1, Some(true), "My Computer", true, IconGlyph::Computer),
            (2, Some(false), "Local Disk (C:)", false, IconGlyph::Folder),
            (2, Some(false), "WINDOWS", false, IconGlyph::Folder),
            (2, Some(false), "Program Files", false, IconGlyph::Folder),
            (1, None, "My Documents", false, IconGlyph::Folder),
        ];
        for (i, (depth, exp, label, sel, glyph)) in nodes.iter().enumerate() {
            let ry = tree.rect.y + 4 + (i as i32) * 20;
            if ry + 18 > tree.rect.bottom() {
                break;
            }
            scene.push(PreviewDrawOp::TreeRow {
                rect: PreviewRect::new(tree.rect.x + 2, ry, tree.rect.w - 4, 18),
                depth: *depth,
                expanded: *exp,
                label: (*label).to_string(),
                selected: *sel,
                glyph: *glyph,
                bg: if *sel { pal.selection_bg } else { pal.client_bg },
                text_color: if *sel { pal.selection_text } else { pal.text_primary },
            });
        }
    }
    if let Some(list) = handles.find_control(0xA005) {
        scene.push(PreviewDrawOp::FillRect {
            rect: list.rect,
            color: pal.client_bg,
        });
        scene.push(PreviewDrawOp::BevelEdge {
            rect: list.rect,
            style: BevelStyle::Sunken,
            light: pal.btn_highlight,
            dark: pal.btn_shadow,
        });
        let rows: &[(&[&str], bool)] = &[
            (&["Name", "Type", "Total Size"], false),
            (&["Local Disk (C:)", "Local Disk", "40.0 GB"], true),
            (&["Program Files", "File Folder", ""], false),
            (&["WINDOWS", "File Folder", ""], false),
            (&["Documents and Settings", "File Folder", ""], false),
        ];
        for (i, (cols, sel)) in rows.iter().enumerate() {
            let ry = list.rect.y + 2 + (i as i32) * 20;
            if ry + 18 > list.rect.bottom() {
                break;
            }
            let bg = if i == 0 {
                pal.window_bg
            } else if *sel {
                pal.selection_bg
            } else {
                pal.client_bg
            };
            let tc = if *sel { pal.selection_text } else { pal.text_primary };
            scene.push(PreviewDrawOp::ListRow {
                rect: PreviewRect::new(list.rect.x + 2, ry, list.rect.w - 18, 19),
                columns: cols.iter().map(|s| (*s).to_string()).collect(),
                selected: *sel,
                bg,
                text_color: tc,
                font_size_px: pal.font_size_px,
            });
        }
        scene.push(PreviewDrawOp::Scrollbar {
            rect: PreviewRect::new(list.rect.right() - 16, list.rect.y + 2, 14, list.rect.h - 4),
            vertical: true,
            thumb_pos_pct: 10,
            thumb_size_pct: 45,
            track: pal.window_bg,
            thumb: pal.btn_shadow,
        });
    }
    if let Some(sb) = handles.find_control(0xA006) {
        emit_status_bar(scene, sb, pal);
    }
}

fn emit_notepad_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(edit) = handles.find_control(15) {
        scene.push(PreviewDrawOp::FillRect {
            rect: edit.rect,
            color: pal.client_bg,
        });
        scene.push(PreviewDrawOp::BevelEdge {
            rect: edit.rect,
            style: BevelStyle::Sunken,
            light: pal.btn_highlight,
            dark: pal.btn_shadow,
        });
        let lines = [
            "Windows Notepad",
            "Ready for live text input.",
            "Handles pre-warmed for immediate editing.",
        ];
        for (i, line) in lines.iter().enumerate() {
            let ry = edit.rect.y + 8 + (i as i32) * 18;
            if ry + 16 > edit.rect.bottom() {
                break;
            }
            scene.push(PreviewDrawOp::TextRun {
                rect: PreviewRect::new(edit.rect.x + 8, ry, edit.rect.w - 28, 16),
                text: (*line).to_string(),
                font_family: "Lucida Console, Consolas, monospace".to_string(),
                font_size_px: 12,
                bold: false,
                color: pal.text_primary,
                align: TextAlign::Left,
            });
        }
        scene.push(PreviewDrawOp::Scrollbar {
            rect: PreviewRect::new(edit.rect.right() - 16, edit.rect.y + 2, 14, edit.rect.h - 4),
            vertical: true,
            thumb_pos_pct: 0,
            thumb_size_pct: 60,
            track: pal.window_bg,
            thumb: pal.btn_shadow,
        });
    }
    if let Some(sb) = handles.find_control(1025) {
        emit_status_bar(scene, sb, pal);
    }
}

fn emit_taskmgr_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(tabs) = handles.find_control(1000) {
        scene.push(PreviewDrawOp::NineSlice {
            rect: tabs.rect,
            part: NineSlicePart::TabItem,
            bg: pal.window_bg,
            border: pal.btn_shadow,
            radius: 2,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: PreviewRect::new(tabs.rect.x + 8, tabs.rect.y + 4, tabs.rect.w - 16, 16),
            text: "Applications  |  Processes  |  Performance  |  Networking".to_string(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: true,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(list) = handles.find_control(1009) {
        scene.push(PreviewDrawOp::FillRect {
            rect: list.rect,
            color: pal.client_bg,
        });
        scene.push(PreviewDrawOp::BevelEdge {
            rect: list.rect,
            style: BevelStyle::Sunken,
            light: pal.btn_highlight,
            dark: pal.btn_shadow,
        });
        let rows: &[(&[&str], bool)] = &[
            (&["Image Name", "CPU", "Mem Usage"], false),
            (&["explorer.exe", "00", "24,512 K"], true),
            (&["taskmgr.exe", "02", "6,840 K"], false),
            (&["csrss.exe", "00", "4,120 K"], false),
            (&["svchost.exe", "00", "18,200 K"], false),
            (&["System Idle Process", "98", "28 K"], false),
        ];
        for (i, (cols, sel)) in rows.iter().enumerate() {
            let ry = list.rect.y + 2 + (i as i32) * 20;
            if ry + 18 > list.rect.bottom() {
                break;
            }
            scene.push(PreviewDrawOp::ListRow {
                rect: PreviewRect::new(list.rect.x + 2, ry, list.rect.w - 18, 19),
                columns: cols.iter().map(|s| (*s).to_string()).collect(),
                selected: *sel,
                bg: if i == 0 {
                    pal.window_bg
                } else if *sel {
                    pal.selection_bg
                } else {
                    pal.client_bg
                },
                text_color: if *sel { pal.selection_text } else { pal.text_primary },
                font_size_px: pal.font_size_px,
            });
        }
        scene.push(PreviewDrawOp::Scrollbar {
            rect: PreviewRect::new(list.rect.right() - 16, list.rect.y + 2, 14, list.rect.h - 4),
            vertical: true,
            thumb_pos_pct: 5,
            thumb_size_pct: 50,
            track: pal.window_bg,
            thumb: pal.btn_shadow,
        });
    }
    if let Some(btn) = handles.find_control(1010) {
        scene.push(PreviewDrawOp::NineSlice {
            rect: btn.rect,
            part: NineSlicePart::ButtonNormal,
            bg: pal.btn_face,
            border: pal.btn_shadow,
            radius: 2,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: btn.rect.inset(4, 4),
            text: btn.title.clone(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.text_primary,
            align: TextAlign::Center,
        });
    }
    if let Some(sb) = handles.find_control(1011) {
        emit_status_bar(scene, sb, pal);
    }
}

fn emit_paint_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(tools) = handles.find_control(2001) {
        scene.push(PreviewDrawOp::FillRect {
            rect: tools.rect,
            color: pal.window_bg,
        });
        scene.push(PreviewDrawOp::BevelEdge {
            rect: tools.rect,
            style: BevelStyle::Raised,
            light: pal.btn_highlight,
            dark: pal.btn_shadow,
        });
        for i in 0..8 {
            let bx = tools.rect.x + 6 + (i % 2) * 22;
            let by = tools.rect.y + 6 + (i / 2) * 22;
            if by + 18 > tools.rect.bottom() {
                break;
            }
            scene.push(PreviewDrawOp::NineSlice {
                rect: PreviewRect::new(bx, by, 18, 18),
                part: NineSlicePart::ButtonNormal,
                bg: pal.btn_face,
                border: pal.btn_shadow,
                radius: 1,
            });
        }
    }
    if let Some(canvas) = handles.find_control(2002) {
        scene.push(PreviewDrawOp::FillRect {
            rect: canvas.rect,
            color: Rgba::rgb(0x80, 0x80, 0x80),
        });
        let page = PreviewRect::new(
            canvas.rect.x + 6,
            canvas.rect.y + 6,
            (canvas.rect.w - 36).max(60),
            (canvas.rect.h - 28).max(40),
        );
        scene.push(PreviewDrawOp::FillRect {
            rect: page,
            color: Rgba::rgb(0xFF, 0xFF, 0xFF),
        });
        scene.push(PreviewDrawOp::CanvasPrimitive {
            rect: PreviewRect::new(page.x + 16, page.y + 16, 120, 80),
            kind: CanvasShape::Rect,
            stroke: Rgba::rgb(0x00, 0x54, 0xE3),
            fill: Some(Rgba::rgb(0xD8, 0xEC, 0xFF)),
        });
        scene.push(PreviewDrawOp::CanvasPrimitive {
            rect: PreviewRect::new(page.x + 90, page.y + 50, 96, 72),
            kind: CanvasShape::Ellipse,
            stroke: Rgba::rgb(0xC0, 0x20, 0x20),
            fill: Some(Rgba::rgb(0xFF, 0xE4, 0xC4)),
        });
    }
    if let Some(colors) = handles.find_control(2003) {
        scene.push(PreviewDrawOp::FillRect {
            rect: colors.rect,
            color: pal.window_bg,
        });
        let swatches = [
            Rgba::rgb(0x00, 0x00, 0x00),
            Rgba::rgb(0x80, 0x80, 0x80),
            Rgba::rgb(0x80, 0x00, 0x00),
            Rgba::rgb(0x80, 0x80, 0x00),
            Rgba::rgb(0x00, 0x80, 0x00),
            Rgba::rgb(0x00, 0x80, 0x80),
            Rgba::rgb(0x00, 0x00, 0x80),
            Rgba::rgb(0x80, 0x00, 0x80),
            Rgba::rgb(0xFF, 0xFF, 0xFF),
            Rgba::rgb(0xC0, 0xC0, 0xC0),
            Rgba::rgb(0xFF, 0x00, 0x00),
            Rgba::rgb(0xFF, 0xFF, 0x00),
            Rgba::rgb(0x00, 0xFF, 0x00),
            Rgba::rgb(0x00, 0xFF, 0xFF),
            Rgba::rgb(0x00, 0x00, 0xFF),
            Rgba::rgb(0xFF, 0x00, 0xFF),
        ];
        for (i, swatch) in swatches.iter().enumerate() {
            let sx = colors.rect.x + 8 + ((i % 8) as i32) * 16;
            let sy = colors.rect.y + 4 + ((i / 8) as i32) * 14;
            scene.push(PreviewDrawOp::FillRect {
                rect: PreviewRect::new(sx, sy, 12, 12),
                color: *swatch,
            });
        }
    }
    if let Some(sb) = handles.find_control(2004) {
        emit_status_bar(scene, sb, pal);
    }
}

fn emit_calc_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    for ctrl in &handles.child_controls {
        if ctrl.class_name == "Edit" {
            scene.push(PreviewDrawOp::NineSlice {
                rect: ctrl.rect,
                part: NineSlicePart::EditField,
                bg: pal.client_bg,
                border: pal.btn_shadow,
                radius: 0,
            });
            scene.push(PreviewDrawOp::TextRun {
                rect: ctrl.rect.inset(6, 4),
                text: ctrl.title.clone(),
                font_family: "Tahoma, sans-serif".to_string(),
                font_size_px: 13,
                bold: true,
                color: pal.text_primary,
                align: TextAlign::Right,
            });
        } else if ctrl.class_name == "Button" {
            scene.push(PreviewDrawOp::NineSlice {
                rect: ctrl.rect,
                part: NineSlicePart::ButtonNormal,
                bg: pal.btn_face,
                border: pal.btn_shadow,
                radius: 2,
            });
            let fg = if matches!(ctrl.title.as_str(), "+" | "-" | "*" | "/" | "=" | "C" | "CE") {
                Rgba::rgb(0xB0, 0x00, 0x00)
            } else {
                Rgba::rgb(0x00, 0x00, 0x99)
            };
            scene.push(PreviewDrawOp::TextRun {
                rect: ctrl.rect.inset(2, 4),
                text: ctrl.title.clone(),
                font_family: pal.font_family.to_string(),
                font_size_px: 11,
                bold: true,
                color: fg,
                align: TextAlign::Center,
            });
        }
    }
}

fn emit_control_panel_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(addr) = handles.find_control(0xB002) {
        scene.push(PreviewDrawOp::NineSlice {
            rect: addr.rect,
            part: NineSlicePart::EditField,
            bg: pal.client_bg,
            border: pal.btn_shadow,
            radius: 0,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: addr.rect.inset(6, 3),
            text: "Control Panel".to_string(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(list) = handles.find_control(0xB003) {
        scene.push(PreviewDrawOp::FillRect {
            rect: list.rect,
            color: pal.client_bg,
        });
        let applets = [
            "Display",
            "System",
            "Network Connections",
            "Add or Remove Programs",
            "Date and Time",
            "Sounds and Audio Devices",
        ];
        for (i, name) in applets.iter().enumerate() {
            let col = (i % 3) as i32;
            let row = (i / 3) as i32;
            let x = list.rect.x + 16 + col * 185;
            let y = list.rect.y + 16 + row * 56;
            if y + 40 > list.rect.bottom() {
                break;
            }
            scene.push(PreviewDrawOp::Icon {
                rect: PreviewRect::new(x, y, 28, 28),
                glyph: IconGlyph::Gear,
                primary: pal.selection_bg,
                secondary: pal.btn_shadow,
            });
            scene.push(PreviewDrawOp::TextRun {
                rect: PreviewRect::new(x + 34, y + 6, 140, 20),
                text: (*name).to_string(),
                font_family: pal.font_family.to_string(),
                font_size_px: pal.font_size_px,
                bold: false,
                color: pal.text_primary,
                align: TextAlign::Left,
            });
        }
    }
    if let Some(sb) = handles.find_control(0xB004) {
        emit_status_bar(scene, sb, pal);
    }
}

fn emit_regedit_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(tree) = handles.find_control(3001) {
        scene.push(PreviewDrawOp::FillRect {
            rect: tree.rect,
            color: pal.client_bg,
        });
        let hives = [
            (0u8, Some(true), "My Computer", false),
            (1, Some(false), "HKEY_CLASSES_ROOT", false),
            (1, Some(false), "HKEY_CURRENT_USER", false),
            (1, Some(true), "HKEY_LOCAL_MACHINE", true),
            (2, Some(false), "SOFTWARE", false),
            (1, Some(false), "HKEY_USERS", false),
            (1, Some(false), "HKEY_CURRENT_CONFIG", false),
        ];
        for (i, (depth, exp, label, sel)) in hives.iter().enumerate() {
            let ry = tree.rect.y + 4 + (i as i32) * 20;
            if ry + 18 > tree.rect.bottom() {
                break;
            }
            scene.push(PreviewDrawOp::TreeRow {
                rect: PreviewRect::new(tree.rect.x + 2, ry, tree.rect.w - 4, 18),
                depth: *depth,
                expanded: *exp,
                label: (*label).to_string(),
                selected: *sel,
                glyph: IconGlyph::Folder,
                bg: if *sel { pal.selection_bg } else { pal.client_bg },
                text_color: if *sel { pal.selection_text } else { pal.text_primary },
            });
        }
    }
    if let Some(list) = handles.find_control(3002) {
        scene.push(PreviewDrawOp::FillRect {
            rect: list.rect,
            color: pal.client_bg,
        });
        let rows: &[(&[&str], bool)] = &[
            (&["Name", "Type", "Data"], false),
            (&["(Default)", "REG_SZ", "(value not set)"], true),
            (&["CurrentVersion", "REG_SZ", "5.1"], false),
            (&["ProductName", "REG_SZ", "Microsoft Windows XP"], false),
        ];
        for (i, (cols, sel)) in rows.iter().enumerate() {
            let ry = list.rect.y + 2 + (i as i32) * 20;
            if ry + 18 > list.rect.bottom() {
                break;
            }
            scene.push(PreviewDrawOp::ListRow {
                rect: PreviewRect::new(list.rect.x + 2, ry, list.rect.w - 18, 19),
                columns: cols.iter().map(|s| (*s).to_string()).collect(),
                selected: *sel,
                bg: if i == 0 {
                    pal.window_bg
                } else if *sel {
                    pal.selection_bg
                } else {
                    pal.client_bg
                },
                text_color: if *sel { pal.selection_text } else { pal.text_primary },
                font_size_px: pal.font_size_px,
            });
        }
    }
    if let Some(sb) = handles.find_control(3003) {
        emit_status_bar(scene, sb, pal);
    }
}

fn emit_wordpad_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(tb) = handles.find_control(4001) {
        scene.push(PreviewDrawOp::NineSlice {
            rect: tb.rect,
            part: NineSlicePart::ToolbarBand,
            bg: pal.window_bg,
            border: pal.btn_shadow,
            radius: 0,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: tb.rect.inset(6, 4),
            text: "New  Open  Save  |  Print  Find  |  Cut  Copy  Paste".to_string(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(fmt) = handles.find_control(4002) {
        scene.push(PreviewDrawOp::NineSlice {
            rect: fmt.rect,
            part: NineSlicePart::ToolbarBand,
            bg: pal.window_bg,
            border: pal.btn_shadow,
            radius: 0,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: fmt.rect.inset(6, 4),
            text: "Arial   10   |   B   I   U   |   Left  Center  Right".to_string(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(doc) = handles.find_control(4003) {
        scene.push(PreviewDrawOp::FillRect {
            rect: doc.rect,
            color: pal.client_bg,
        });
        scene.push(PreviewDrawOp::BevelEdge {
            rect: doc.rect,
            style: BevelStyle::Sunken,
            light: pal.btn_highlight,
            dark: pal.btn_shadow,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: PreviewRect::new(doc.rect.x + 14, doc.rect.y + 12, doc.rect.w - 28, 18),
            text: "Rich Text Document".to_string(),
            font_family: "Arial, sans-serif".to_string(),
            font_size_px: 13,
            bold: true,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(sb) = handles.find_control(4004) {
        emit_status_bar(scene, sb, pal);
    }
}

fn emit_cmd_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(buf) = handles.find_control(5001) {
        scene.push(PreviewDrawOp::FillRect {
            rect: buf.rect,
            color: Rgba::rgb(0x00, 0x00, 0x00),
        });
        let lines = [
            "Microsoft Windows XP [Version 5.1.2600]",
            "(C) Copyright 1985-2001 Microsoft Corp.",
            "",
            "C:\\Documents and Settings\\Administrator>_",
        ];
        for (i, line) in lines.iter().enumerate() {
            let ry = buf.rect.y + 8 + (i as i32) * 16;
            if ry + 14 > buf.rect.bottom() {
                break;
            }
            scene.push(PreviewDrawOp::TextRun {
                rect: PreviewRect::new(buf.rect.x + 8, ry, buf.rect.w - 16, 14),
                text: (*line).to_string(),
                font_family: "Lucida Console, Consolas, monospace".to_string(),
                font_size_px: 12,
                bold: false,
                color: Rgba::rgb(0xC0, 0xC0, 0xC0),
                align: TextAlign::Left,
            });
        }
    }
    if let Some(sb) = handles.find_control(5002) {
        scene.push(PreviewDrawOp::Scrollbar {
            rect: sb.rect,
            vertical: true,
            thumb_pos_pct: 70,
            thumb_size_pct: 30,
            track: pal.window_bg,
            thumb: pal.btn_shadow,
        });
    }
}

fn emit_run_dialog_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    scene.push(PreviewDrawOp::Icon {
        rect: PreviewRect::new(14, pal.titlebar_height + 14, 28, 28),
        glyph: IconGlyph::Window,
        primary: pal.selection_bg,
        secondary: pal.btn_shadow,
    });
    for ctrl in &handles.child_controls {
        match ctrl.class_name.as_str() {
            "Static" => {
                scene.push(PreviewDrawOp::TextRun {
                    rect: ctrl.rect,
                    text: ctrl.title.clone(),
                    font_family: pal.font_family.to_string(),
                    font_size_px: pal.font_size_px,
                    bold: false,
                    color: pal.text_primary,
                    align: TextAlign::Left,
                });
            }
            "ComboBox" => {
                scene.push(PreviewDrawOp::NineSlice {
                    rect: ctrl.rect,
                    part: NineSlicePart::EditField,
                    bg: pal.client_bg,
                    border: pal.btn_shadow,
                    radius: 0,
                });
                scene.push(PreviewDrawOp::TextRun {
                    rect: ctrl.rect.inset(6, 3),
                    text: ctrl.title.clone(),
                    font_family: pal.font_family.to_string(),
                    font_size_px: pal.font_size_px,
                    bold: false,
                    color: pal.text_primary,
                    align: TextAlign::Left,
                });
            }
            "Button" => {
                let is_def = (ctrl.style & ws::BS_DEFPUSHBUTTON) != 0;
                scene.push(PreviewDrawOp::NineSlice {
                    rect: ctrl.rect,
                    part: if is_def {
                        NineSlicePart::ButtonDefault
                    } else {
                        NineSlicePart::ButtonNormal
                    },
                    bg: pal.btn_face,
                    border: if is_def {
                        pal.selection_bg
                    } else {
                        pal.btn_shadow
                    },
                    radius: 2,
                });
                scene.push(PreviewDrawOp::TextRun {
                    rect: ctrl.rect.inset(4, 4),
                    text: ctrl.title.clone(),
                    font_family: pal.font_family.to_string(),
                    font_size_px: pal.font_size_px,
                    bold: is_def,
                    color: pal.text_primary,
                    align: TextAlign::Center,
                });
            }
            _ => {}
        }
    }
}

fn emit_winver_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(banner) = handles.find_control(6001) {
        scene.push(PreviewDrawOp::GradientRect {
            rect: banner.rect,
            start: pal.titlebar_left,
            end: pal.titlebar_right,
            horizontal: true,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: banner.rect.inset(12, 16),
            text: banner.title.clone(),
            font_family: pal.font_family.to_string(),
            font_size_px: 18,
            bold: true,
            color: pal.titlebar_text,
            align: TextAlign::Left,
        });
    }
    if let Some(info) = handles.find_control(6002) {
        scene.push(PreviewDrawOp::TextRun {
            rect: info.rect,
            text: info.title.clone(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(ok) = handles.find_control(1) {
        scene.push(PreviewDrawOp::NineSlice {
            rect: ok.rect,
            part: NineSlicePart::ButtonDefault,
            bg: pal.btn_face,
            border: pal.selection_bg,
            radius: 2,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: ok.rect.inset(4, 4),
            text: ok.title.clone(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: true,
            color: pal.text_primary,
            align: TextAlign::Center,
        });
    }
}

fn emit_custom_body(
    scene: &mut LivePreviewScene,
    handles: &PrewarmedWindowHandles,
    pal: &ThemePalette,
) {
    if let Some(body) = handles.find_control(7001) {
        scene.push(PreviewDrawOp::FillRect {
            rect: body.rect,
            color: pal.client_bg,
        });
        scene.push(PreviewDrawOp::TextRun {
            rect: body.rect.inset(12, 12),
            text: body.title.clone(),
            font_family: pal.font_family.to_string(),
            font_size_px: pal.font_size_px,
            bold: false,
            color: pal.text_primary,
            align: TextAlign::Left,
        });
    }
    if let Some(sb) = handles.find_control(7002) {
        emit_status_bar(scene, sb, pal);
    }
}

/// Statistics reported by [`replay_scaled_rgba32`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReplayStats {
    pub target_width: u32,
    pub target_height: u32,
    pub ops_replayed: usize,
    pub pixels_touched: usize,
    pub draw_gen: u64,
}

#[inline]
fn put_pixel(
    buf: &mut [u8],
    stride_w: i32,
    height: i32,
    x: i32,
    y: i32,
    c: Rgba,
    touched: &mut usize,
) {
    if x < 0 || y < 0 || x >= stride_w || y >= height || c.a == 0 {
        return;
    }
    let idx = ((y as usize) * (stride_w as usize) + (x as usize)) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    if c.a == 255 {
        buf[idx] = c.r;
        buf[idx + 1] = c.g;
        buf[idx + 2] = c.b;
        buf[idx + 3] = 255;
    } else {
        let a = c.a as u16;
        let inv = 255 - a;
        buf[idx] = (((c.r as u16) * a + (buf[idx] as u16) * inv) / 255) as u8;
        buf[idx + 1] = (((c.g as u16) * a + (buf[idx + 1] as u16) * inv) / 255) as u8;
        buf[idx + 2] = (((c.b as u16) * a + (buf[idx + 2] as u16) * inv) / 255) as u8;
        buf[idx + 3] = 255;
    }
    *touched += 1;
}

fn fill_rect_px(
    buf: &mut [u8],
    tw: i32,
    th: i32,
    r: PreviewRect,
    c: Rgba,
    touched: &mut usize,
) {
    if r.is_empty() || c.a == 0 {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(tw);
    let y1 = r.bottom().min(th);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    if c.a == 255 {
        for y in y0..y1 {
            let row = (y as usize) * (tw as usize);
            for x in x0..x1 {
                let idx = (row + (x as usize)) * 4;
                if idx + 3 < buf.len() {
                    buf[idx] = c.r;
                    buf[idx + 1] = c.g;
                    buf[idx + 2] = c.b;
                    buf[idx + 3] = 255;
                }
            }
        }
        *touched += ((x1 - x0) as usize) * ((y1 - y0) as usize);
    } else {
        for y in y0..y1 {
            for x in x0..x1 {
                put_pixel(buf, tw, th, x, y, c, touched);
            }
        }
    }
}

fn stroke_rect_px(
    buf: &mut [u8],
    tw: i32,
    th: i32,
    r: PreviewRect,
    c: Rgba,
    touched: &mut usize,
) {
    if r.is_empty() {
        return;
    }
    fill_rect_px(buf, tw, th, PreviewRect::new(r.x, r.y, r.w, 1), c, touched);
    fill_rect_px(
        buf,
        tw,
        th,
        PreviewRect::new(r.x, r.bottom() - 1, r.w, 1),
        c,
        touched,
    );
    fill_rect_px(buf, tw, th, PreviewRect::new(r.x, r.y, 1, r.h), c, touched);
    fill_rect_px(
        buf,
        tw,
        th,
        PreviewRect::new(r.right() - 1, r.y, 1, r.h),
        c,
        touched,
    );
}

/// Compact 3x5 glyph bitmask (15 bits, row-major MSB first) for fast thumbnail text replay.
fn micro_glyph_3x5(ch: u8) -> u16 {
    let up = if ch.is_ascii_lowercase() { ch - 32 } else { ch };
    match up {
        b'A' => 0b010_101_111_101_101,
        b'B' => 0b110_101_110_101_110,
        b'C' => 0b011_100_100_100_011,
        b'D' => 0b110_101_101_101_110,
        b'E' => 0b111_100_110_100_111,
        b'F' => 0b111_100_110_100_100,
        b'G' => 0b011_100_101_101_011,
        b'H' => 0b101_101_111_101_101,
        b'I' => 0b111_010_010_010_111,
        b'J' => 0b001_001_001_101_010,
        b'K' => 0b101_101_110_101_101,
        b'L' => 0b100_100_100_100_111,
        b'M' => 0b101_111_111_101_101,
        b'N' => 0b111_101_101_101_101,
        b'O' | b'0' => 0b111_101_101_101_111,
        b'P' => 0b110_101_110_100_100,
        b'Q' => 0b111_101_101_111_001,
        b'R' => 0b110_101_110_101_101,
        b'S' | b'5' => 0b011_100_010_001_110,
        b'T' => 0b111_010_010_010_010,
        b'U' => 0b101_101_101_101_111,
        b'V' => 0b101_101_101_101_010,
        b'W' => 0b101_101_111_111_101,
        b'X' => 0b101_101_010_101_101,
        b'Y' => 0b101_101_010_010_010,
        b'Z' | b'2' => 0b111_001_010_100_111,
        b'1' => 0b010_110_010_010_111,
        b'3' => 0b110_001_010_001_110,
        b'4' => 0b101_101_111_001_001,
        b'6' => 0b011_100_111_101_111,
        b'7' => 0b111_001_010_010_010,
        b'8' => 0b111_101_111_101_111,
        b'9' => 0b111_101_111_001_110,
        b'.' => 0b000_000_000_000_010,
        b':' => 0b000_010_000_010_000,
        b'-' => 0b000_000_111_000_000,
        b'_' => 0b000_000_000_000_111,
        b'/' => 0b001_001_010_100_100,
        b'\\' => 0b100_100_010_001_001,
        b'+' => 0b000_010_111_010_000,
        b'=' => 0b000_111_000_111_000,
        b'|' => 0b010_010_010_010_010,
        b' ' => 0,
        _ => 0b000_111_111_000_000,
    }
}

fn draw_micro_text(
    buf: &mut [u8],
    tw: i32,
    th: i32,
    rect: PreviewRect,
    text: &str,
    color: Rgba,
    align: TextAlign,
    touched: &mut usize,
) {
    if rect.is_empty() || text.is_empty() {
        return;
    }
    let char_w = 4i32;
    let total_w = (text.len() as i32).saturating_mul(char_w);
    let mut cx = match align {
        TextAlign::Left => rect.x,
        TextAlign::Center => rect.x + ((rect.w - total_w) / 2).max(0),
        TextAlign::Right => (rect.right() - total_w).max(rect.x),
    };
    let cy = rect.y + ((rect.h - 5) / 2).max(0);
    for &b in text.as_bytes() {
        if cx + 3 > rect.right() {
            break;
        }
        let bits = micro_glyph_3x5(b);
        if bits != 0 {
            for row in 0..5 {
                for col in 0..3 {
                    let shift = 14 - (row * 3 + col);
                    if (bits >> shift) & 1 != 0 {
                        put_pixel(buf, tw, th, cx + col, cy + row, color, touched);
                    }
                }
            }
        }
        cx += char_w;
    }
}

fn draw_line_px(
    buf: &mut [u8],
    tw: i32,
    th: i32,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    color: Rgba,
    touched: &mut usize,
) {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let mut steps = 0usize;
    let limit = ((dx + (-dy)) as usize).saturating_add(2);
    while steps < limit {
        put_pixel(buf, tw, th, x0, y0, color, touched);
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
        steps += 1;
    }
}

/// Replays a [`LivePreviewScene`] directly into a caller-supplied RGBA8888 buffer at any
/// target preview resolution (for example `200x120` taskbar thumbnail or `180x110` Alt+Tab
/// card) with zero PNG encode/decode and zero heap allocations in the raster loop.
pub fn replay_scaled_rgba32(
    scene: &LivePreviewScene,
    target_width: u32,
    target_height: u32,
    out_rgba: &mut [u8],
) -> ReplayStats {
    let tw = target_width as i32;
    let th = target_height as i32;
    let required = (target_width as usize)
        .saturating_mul(target_height as usize)
        .saturating_mul(4);
    let clear_len = required.min(out_rgba.len());
    for byte in &mut out_rgba[..clear_len] {
        *byte = 0;
    }

    let mut touched = 0usize;
    if tw <= 0 || th <= 0 || out_rgba.len() < 4 {
        return ReplayStats {
            target_width,
            target_height,
            ops_replayed: 0,
            pixels_touched: 0,
            draw_gen: scene.draw_gen,
        };
    }

    let sw = scene.width.max(1);
    let sh = scene.height.max(1);

    for op in &scene.ops {
        match op {
            PreviewDrawOp::FillRect { rect, color } => {
                let r = rect.scale_to(sw, sh, tw, th);
                fill_rect_px(out_rgba, tw, th, r, *color, &mut touched);
            }
            PreviewDrawOp::GradientRect {
                rect,
                start,
                end,
                horizontal,
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                if r.is_empty() {
                    continue;
                }
                let x0 = r.x.max(0);
                let y0 = r.y.max(0);
                let x1 = r.right().min(tw);
                let y1 = r.bottom().min(th);
                if *horizontal {
                    let span = (r.w - 1).max(1);
                    for x in x0..x1 {
                        let t = (((x - r.x) * 255) / span).clamp(0, 255) as u8;
                        let c = start.lerp(*end, t);
                        for y in y0..y1 {
                            put_pixel(out_rgba, tw, th, x, y, c, &mut touched);
                        }
                    }
                } else {
                    let span = (r.h - 1).max(1);
                    for y in y0..y1 {
                        let t = (((y - r.y) * 255) / span).clamp(0, 255) as u8;
                        let c = start.lerp(*end, t);
                        for x in x0..x1 {
                            put_pixel(out_rgba, tw, th, x, y, c, &mut touched);
                        }
                    }
                }
            }
            PreviewDrawOp::NineSlice {
                rect,
                bg,
                border,
                ..
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                fill_rect_px(out_rgba, tw, th, r, *bg, &mut touched);
                stroke_rect_px(out_rgba, tw, th, r, *border, &mut touched);
            }
            PreviewDrawOp::BevelEdge {
                rect,
                style,
                light,
                dark,
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                if r.is_empty() {
                    continue;
                }
                let (tl, br) = match style {
                    BevelStyle::Raised | BevelStyle::Bump => (*light, *dark),
                    BevelStyle::Sunken | BevelStyle::Etched => (*dark, *light),
                    BevelStyle::Flat => (*dark, *dark),
                };
                fill_rect_px(out_rgba, tw, th, PreviewRect::new(r.x, r.y, r.w, 1), tl, &mut touched);
                fill_rect_px(out_rgba, tw, th, PreviewRect::new(r.x, r.y, 1, r.h), tl, &mut touched);
                fill_rect_px(
                    out_rgba,
                    tw,
                    th,
                    PreviewRect::new(r.x, r.bottom() - 1, r.w, 1),
                    br,
                    &mut touched,
                );
                fill_rect_px(
                    out_rgba,
                    tw,
                    th,
                    PreviewRect::new(r.right() - 1, r.y, 1, r.h),
                    br,
                    &mut touched,
                );
            }
            PreviewDrawOp::TextRun {
                rect,
                text,
                color,
                align,
                ..
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                draw_micro_text(out_rgba, tw, th, r, text, *color, *align, &mut touched);
            }
            PreviewDrawOp::Icon {
                rect,
                glyph,
                primary,
                secondary,
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                match glyph {
                    IconGlyph::Close => {
                        draw_line_px(
                            out_rgba,
                            tw,
                            th,
                            r.x,
                            r.y,
                            r.right() - 1,
                            r.bottom() - 1,
                            *primary,
                            &mut touched,
                        );
                        draw_line_px(
                            out_rgba,
                            tw,
                            th,
                            r.right() - 1,
                            r.y,
                            r.x,
                            r.bottom() - 1,
                            *primary,
                            &mut touched,
                        );
                    }
                    IconGlyph::Minimize => {
                        fill_rect_px(
                            out_rgba,
                            tw,
                            th,
                            PreviewRect::new(r.x, r.bottom() - 1, r.w, 1),
                            *primary,
                            &mut touched,
                        );
                    }
                    IconGlyph::Maximize => {
                        stroke_rect_px(out_rgba, tw, th, r, *primary, &mut touched);
                    }
                    _ => {
                        fill_rect_px(out_rgba, tw, th, r, *primary, &mut touched);
                        stroke_rect_px(out_rgba, tw, th, r, *secondary, &mut touched);
                    }
                }
            }
            PreviewDrawOp::Scrollbar {
                rect,
                vertical,
                thumb_pos_pct,
                thumb_size_pct,
                track,
                thumb,
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                fill_rect_px(out_rgba, tw, th, r, *track, &mut touched);
                let pos = (*thumb_pos_pct).min(100) as i32;
                let sz = (*thumb_size_pct).clamp(10, 100) as i32;
                let thumb_rect = if *vertical {
                    let th_h = ((r.h * sz) / 100).max(2);
                    let th_y = r.y + ((r.h - th_h).max(0) * pos) / 100;
                    PreviewRect::new(r.x + 1, th_y, (r.w - 2).max(1), th_h)
                } else {
                    let th_w = ((r.w * sz) / 100).max(2);
                    let th_x = r.x + ((r.w - th_w).max(0) * pos) / 100;
                    PreviewRect::new(th_x, r.y + 1, th_w, (r.h - 2).max(1))
                };
                fill_rect_px(out_rgba, tw, th, thumb_rect, *thumb, &mut touched);
            }
            PreviewDrawOp::ListRow {
                rect,
                columns,
                bg,
                text_color,
                ..
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                fill_rect_px(out_rgba, tw, th, r, *bg, &mut touched);
                if !columns.is_empty() {
                    let col_w = (r.w / (columns.len() as i32)).max(8);
                    for (i, col) in columns.iter().enumerate() {
                        let cr = PreviewRect::new(r.x + (i as i32) * col_w + 1, r.y, col_w - 2, r.h);
                        draw_micro_text(
                            out_rgba,
                            tw,
                            th,
                            cr,
                            col,
                            *text_color,
                            TextAlign::Left,
                            &mut touched,
                        );
                    }
                }
            }
            PreviewDrawOp::TreeRow {
                rect,
                depth,
                label,
                bg,
                text_color,
                ..
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                fill_rect_px(out_rgba, tw, th, r, *bg, &mut touched);
                let indent = ((*depth as i32) * 4).min(r.w / 2);
                let tr = PreviewRect::new(r.x + indent + 2, r.y, (r.w - indent - 2).max(1), r.h);
                draw_micro_text(
                    out_rgba,
                    tw,
                    th,
                    tr,
                    label,
                    *text_color,
                    TextAlign::Left,
                    &mut touched,
                );
            }
            PreviewDrawOp::CanvasPrimitive {
                rect,
                kind,
                stroke,
                fill,
            } => {
                let r = rect.scale_to(sw, sh, tw, th);
                match *kind {
                    CanvasShape::Rect => {
                        if let Some(fc) = fill {
                            fill_rect_px(out_rgba, tw, th, r, *fc, &mut touched);
                        }
                        stroke_rect_px(out_rgba, tw, th, r, *stroke, &mut touched);
                    }
                    CanvasShape::Ellipse => {
                        if r.w > 1 && r.h > 1 {
                            let rx = (r.w as i64) / 2;
                            let ry = (r.h as i64) / 2;
                            let cx = (r.x as i64) + rx;
                            let cy = (r.y as i64) + ry;
                            let rx2 = (rx * rx).max(1);
                            let ry2 = (ry * ry).max(1);
                            let rhs = rx2 * ry2;
                            for py in r.y.max(0)..r.bottom().min(th) {
                                let dy = (py as i64) - cy;
                                for px in r.x.max(0)..r.right().min(tw) {
                                    let dx = (px as i64) - cx;
                                    let lhs = dx * dx * ry2 + dy * dy * rx2;
                                    if lhs <= rhs {
                                        if lhs >= rhs.saturating_sub((rx2 + ry2) * 2) {
                                            put_pixel(out_rgba, tw, th, px, py, *stroke, &mut touched);
                                        } else if let Some(fc) = fill {
                                            put_pixel(out_rgba, tw, th, px, py, *fc, &mut touched);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    CanvasShape::Line { x0, y0, x1, y1 } => {
                        let sx0 = ((x0 as i64) * (tw as i64) / (sw as i64)) as i32;
                        let sy0 = ((y0 as i64) * (th as i64) / (sh as i64)) as i32;
                        let sx1 = ((x1 as i64) * (tw as i64) / (sw as i64)) as i32;
                        let sy1 = ((y1 as i64) * (th as i64) / (sh as i64)) as i32;
                        draw_line_px(out_rgba, tw, th, sx0, sy0, sx1, sy1, *stroke, &mut touched);
                    }
                    CanvasShape::Grid { step_x, step_y } => {
                        let gx = step_x.max(4);
                        let gy = step_y.max(4);
                        let mut x = r.x;
                        while x < r.right() {
                            fill_rect_px(
                                out_rgba,
                                tw,
                                th,
                                PreviewRect::new(x, r.y, 1, r.h),
                                *stroke,
                                &mut touched,
                            );
                            x += gx;
                        }
                        let mut y = r.y;
                        while y < r.bottom() {
                            fill_rect_px(
                                out_rgba,
                                tw,
                                th,
                                PreviewRect::new(r.x, y, r.w, 1),
                                *stroke,
                                &mut touched,
                            );
                            y += gy;
                        }
                    }
                }
            }
            PreviewDrawOp::ControlAnchor { .. } => {}
        }
    }

    ReplayStats {
        target_width,
        target_height,
        ops_replayed: scene.ops.len(),
        pixels_touched: touched,
        draw_gen: scene.draw_gen,
    }
}

/// Allocates an RGBA8888 buffer and replays the scene into it.
pub fn replay_scaled_rgba32_alloc(
    scene: &LivePreviewScene,
    target_width: u32,
    target_height: u32,
) -> (Vec<u8>, ReplayStats) {
    let len = (target_width as usize)
        .saturating_mul(target_height as usize)
        .saturating_mul(4);
    let mut buf = vec![0u8; len];
    let stats = replay_scaled_rgba32(scene, target_width, target_height, &mut buf);
    (buf, stats)
}

/// Configuration for [`emit_preview_html`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PreviewHtmlOptions {
    pub target_width: u32,
    pub target_height: u32,
    pub interactive: bool,
    pub show_close_button: bool,
    pub include_controls_overlay: bool,
}

impl PreviewHtmlOptions {
    /// Standard Windows 7/10/11 taskbar hover thumbnail (`200x120`).
    pub const fn taskbar_thumbnail() -> Self {
        Self {
            target_width: 200,
            target_height: 120,
            interactive: true,
            show_close_button: true,
            include_controls_overlay: true,
        }
    }

    /// Standard Alt+Tab switcher card (`180x110`).
    pub const fn alt_tab_card() -> Self {
        Self {
            target_width: 180,
            target_height: 110,
            interactive: true,
            show_close_button: false,
            include_controls_overlay: true,
        }
    }

    /// Full-size Aero Peek or live native window preview.
    pub const fn full_size(width: u32, height: u32) -> Self {
        Self {
            target_width: width,
            target_height: height,
            interactive: true,
            show_close_button: true,
            include_controls_overlay: true,
        }
    }
}

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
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

/// Emits deterministic, self-contained HTML + inline CSS for a live window preview.
///
/// Every real window and child control element carries `data-hwnd`, `data-hdc`,
/// `data-control-id`, and `data-win-class` attributes so `vibe-html` or a browser DOM
/// renders crisp real text and live clickable handles with zero PNG data URIs.
pub fn emit_preview_html(
    handles: &PrewarmedWindowHandles,
    scene: &LivePreviewScene,
    opts: &PreviewHtmlOptions,
) -> String {
    let sw = scene.width.max(1) as u32;
    let sh = scene.height.max(1) as u32;
    let tw = opts.target_width.max(1);
    let th = opts.target_height.max(1);
    let scale_x_milli = (tw as u64 * 1000) / (sw as u64);
    let scale_y_milli = (th as u64 * 1000) / (sh as u64);
    let scale_milli = scale_x_milli.min(scale_y_milli).max(1);

    let mut html = String::with_capacity(2048);
    let pe = if opts.interactive { "auto" } else { "none" };
    let _ = write!(
        html,
        "<div class=\"win-live-preview\" data-hwnd=\"0x{:08x}\" data-hdc=\"0x{:08x}\" data-hmenu=\"0x{:08x}\" data-win-class=\"{}\" data-app-kind=\"{}\" data-draw-gen=\"{}\" data-adopted=\"{}\" style=\"position:relative;width:{}px;height:{}px;overflow:hidden;box-sizing:border-box;pointer-events:{};user-select:none;\">",
        handles.hwnd,
        handles.hdc,
        handles.hmenu,
        escape_html(&handles.class_name),
        handles.app_kind.dom_tag(),
        scene.draw_gen,
        handles.adopted,
        tw,
        th,
        pe,
    );

    let _ = write!(
        html,
        "<div class=\"win-live-stage\" style=\"position:absolute;left:0;top:0;width:{}px;height:{}px;transform-origin:0 0;transform:scale({}.{:03});\">",
        sw,
        sh,
        scale_milli / 1000,
        scale_milli % 1000,
    );

    for op in &scene.ops {
        match op {
            PreviewDrawOp::FillRect { rect, color } => {
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};\"></div>",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    color.to_css()
                );
            }
            PreviewDrawOp::GradientRect {
                rect,
                start,
                end,
                horizontal,
            } => {
                let dir = if *horizontal { "90deg" } else { "180deg" };
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:linear-gradient({},{},{});\"></div>",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    dir,
                    start.to_css(),
                    end.to_css()
                );
            }
            PreviewDrawOp::NineSlice {
                rect,
                bg,
                border,
                radius,
                ..
            } => {
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};border:1px solid {};border-radius:{}px;box-sizing:border-box;\"></div>",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    bg.to_css(),
                    border.to_css(),
                    radius
                );
            }
            PreviewDrawOp::BevelEdge {
                rect,
                style,
                light,
                dark,
            } => {
                let (tl, br) = match style {
                    BevelStyle::Raised | BevelStyle::Bump => (light.to_css(), dark.to_css()),
                    BevelStyle::Sunken | BevelStyle::Etched => (dark.to_css(), light.to_css()),
                    BevelStyle::Flat => (dark.to_css(), dark.to_css()),
                };
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;border-top:1px solid {};border-left:1px solid {};border-right:1px solid {};border-bottom:1px solid {};box-sizing:border-box;pointer-events:none;\"></div>",
                    rect.x, rect.y, rect.w, rect.h, tl, tl, br, br
                );
            }
            PreviewDrawOp::TextRun {
                rect,
                text,
                font_family,
                font_size_px,
                bold,
                color,
                align,
            } => {
                let ta = match align {
                    TextAlign::Left => "left",
                    TextAlign::Center => "center",
                    TextAlign::Right => "right",
                };
                let fw = if *bold { "700" } else { "400" };
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;font-family:{};font-size:{}px;font-weight:{};color:{};text-align:{};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;\">{}</div>",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    escape_html(font_family),
                    font_size_px,
                    fw,
                    color.to_css(),
                    ta,
                    escape_html(text)
                );
            }
            PreviewDrawOp::Icon {
                rect,
                glyph,
                primary,
                secondary,
            } => {
                let label = match glyph {
                    IconGlyph::Close => "x",
                    IconGlyph::Minimize => "_",
                    IconGlyph::Maximize => "[]",
                    IconGlyph::Terminal => "&gt;_",
                    IconGlyph::Calculator => "+=",
                    IconGlyph::Info => "i",
                    _ => "",
                };
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};border:1px solid {};color:{};font-size:10px;line-height:{}px;text-align:center;box-sizing:border-box;\">{}</div>",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    if label.is_empty() {
                        primary.to_css()
                    } else {
                        "transparent".to_string()
                    },
                    secondary.to_css(),
                    primary.to_css(),
                    rect.h,
                    label
                );
            }
            PreviewDrawOp::Scrollbar {
                rect,
                vertical,
                thumb_pos_pct,
                thumb_size_pct,
                track,
                thumb,
            } => {
                let (thumb_style, _) = if *vertical {
                    (
                        format!(
                            "position:absolute;left:1px;right:1px;top:{}%;height:{}%;background:{};",
                            thumb_pos_pct, thumb_size_pct, thumb.to_css()
                        ),
                        true,
                    )
                } else {
                    (
                        format!(
                            "position:absolute;top:1px;bottom:1px;left:{}%;width:{}%;background:{};",
                            thumb_pos_pct, thumb_size_pct, thumb.to_css()
                        ),
                        false,
                    )
                };
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};\"><div style=\"{}\"></div></div>",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    track.to_css(),
                    thumb_style
                );
            }
            PreviewDrawOp::ListRow {
                rect,
                columns,
                bg,
                text_color,
                font_size_px,
                ..
            } => {
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;display:flex;align-items:center;background:{};color:{};font-size:{}px;padding:0 4px;box-sizing:border-box;\">",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    bg.to_css(),
                    text_color.to_css(),
                    font_size_px
                );
                for col in columns {
                    let _ = write!(
                        html,
                        "<span style=\"flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;\">{}</span>",
                        escape_html(col)
                    );
                }
                html.push_str("</div>");
            }
            PreviewDrawOp::TreeRow {
                rect,
                depth,
                expanded,
                label,
                bg,
                text_color,
                ..
            } => {
                let indent = (*depth as i32) * 12;
                let exp_glyph = match expanded {
                    Some(true) => "[-] ",
                    Some(false) => "[+] ",
                    None => "    ",
                };
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;padding-left:{}px;background:{};color:{};font-size:11px;line-height:{}px;white-space:nowrap;overflow:hidden;box-sizing:border-box;\">{}{}</div>",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    indent + 4,
                    bg.to_css(),
                    text_color.to_css(),
                    rect.h,
                    exp_glyph,
                    escape_html(label)
                );
            }
            PreviewDrawOp::CanvasPrimitive {
                rect,
                kind,
                stroke,
                fill,
            } => {
                let bg = fill.map_or_else(|| "transparent".to_string(), Rgba::to_css);
                let radius = if matches!(kind, CanvasShape::Ellipse) {
                    "50%"
                } else {
                    "0"
                };
                let _ = write!(
                    html,
                    "<div style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};border:1px solid {};border-radius:{};box-sizing:border-box;\"></div>",
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    bg,
                    stroke.to_css(),
                    radius
                );
            }
            PreviewDrawOp::ControlAnchor { .. } => {}
        }
    }

    // Emit live clickable handle overlay for every pre-warmed Win32 child control
    if opts.include_controls_overlay {
        for ctrl in &handles.child_controls {
            let _ = write!(
                html,
                "<div class=\"win-ctrl-handle\" data-hwnd=\"0x{:08x}\" data-hdc=\"0x{:08x}\" data-control-id=\"{}\" data-win-class=\"{}\" data-style=\"0x{:08x}\" title=\"{}\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;box-sizing:border-box;\"></div>",
                ctrl.hwnd,
                handles.hdc,
                ctrl.control_id,
                escape_html(&ctrl.class_name),
                ctrl.style,
                escape_html(&ctrl.title),
                ctrl.rect.x,
                ctrl.rect.y,
                ctrl.rect.w,
                ctrl.rect.h
            );
        }
    }

    html.push_str("</div>");
    if opts.show_close_button {
        let _ = write!(
            html,
            "<button class=\"win-preview-close\" data-action=\"close\" data-hwnd=\"0x{:08x}\" style=\"position:absolute;right:4px;top:4px;width:16px;height:16px;padding:0;border:none;background:#c42b1c;color:#fff;font-size:11px;line-height:16px;cursor:pointer;\">x</button>",
            handles.hwnd
        );
    }
    html.push_str("</div>");
    html
}

/// Internal cached entry stored per window in [`LivePreviewRegistry`].
#[derive(Clone, Debug)]
struct LivePreviewEntry {
    handles: PrewarmedWindowHandles,
    scene: LivePreviewScene,
    cached_html: Option<String>,
    cached_html_gen: u64,
    cached_html_dims: (u32, u32),
    cached_rgba: Option<Vec<u8>>,
    cached_rgba_gen: u64,
    cached_rgba_dims: (u32, u32),
    html_cache_hits: u64,
    rgba_cache_hits: u64,
    z_order: u32,
    minimized: bool,
    active: bool,
}

/// Registry managing pre-warmed Win32 window handles, live draw-call scenes, dirty-gen
/// caches, and zero-copy handle adoption for activating applications.
#[derive(Clone, Debug, Default)]
pub struct LivePreviewRegistry {
    allocator: HandleAllocator,
    entries: BTreeMap<u32, LivePreviewEntry>,
    next_z_order: u32,
}

impl LivePreviewRegistry {
    pub fn new() -> Self {
        Self {
            allocator: HandleAllocator::new(),
            entries: BTreeMap::new(),
            next_z_order: 1,
        }
    }

    /// Pre-warms real Win32 handles and builds the initial live draw-call scene using the
    /// application's default logical dimensions.
    pub fn prewarm_window(
        &mut self,
        app_kind: PreviewAppKind,
        title: Option<&str>,
        theme: PreviewTheme,
    ) -> u32 {
        let (w, h) = app_kind.default_size();
        self.prewarm_window_with_size(app_kind, title, w, h, theme)
    }

    /// Pre-warms real Win32 handles and builds the initial live draw-call scene with explicit
    /// logical dimensions.
    pub fn prewarm_window_with_size(
        &mut self,
        app_kind: PreviewAppKind,
        title: Option<&str>,
        width: i32,
        height: i32,
        theme: PreviewTheme,
    ) -> u32 {
        let handles =
            prewarm_app_handles(&mut self.allocator, app_kind, title, width, height, theme);
        let hwnd = handles.hwnd;
        let scene = build_live_preview_scene(&handles, theme, true);
        let z = self.next_z_order;
        self.next_z_order = self.next_z_order.saturating_add(1);

        for entry in self.entries.values_mut() {
            if entry.active {
                entry.active = false;
                entry.scene = build_live_preview_scene(&entry.handles, entry.scene.theme, false);
                entry.scene.bump_gen();
            }
        }

        self.entries.insert(
            hwnd,
            LivePreviewEntry {
                handles,
                scene,
                cached_html: None,
                cached_html_gen: 0,
                cached_html_dims: (0, 0),
                cached_rgba: None,
                cached_rgba_gen: 0,
                cached_rgba_dims: (0, 0),
                html_cache_hits: 0,
                rgba_cache_hits: 0,
                z_order: z,
                minimized: false,
                active: true,
            },
        );
        hwnd
    }

    pub fn get_handles(&self, hwnd: u32) -> Option<&PrewarmedWindowHandles> {
        self.entries.get(&hwnd).map(|e| &e.handles)
    }

    pub fn get_scene(&self, hwnd: u32) -> Option<&LivePreviewScene> {
        self.entries.get(&hwnd).map(|e| &e.scene)
    }

    /// Mutates a window's draw-call scene in place and advances its `draw_gen` so cached
    /// HTML and scaled RGBA buffers are regenerated on the next read.
    pub fn mutate_scene<F: FnOnce(&mut LivePreviewScene)>(
        &mut self,
        hwnd: u32,
        f: F,
    ) -> Option<u64> {
        let entry = self.entries.get_mut(&hwnd)?;
        f(&mut entry.scene);
        Some(entry.scene.bump_gen())
    }

    /// Updates a window's title and rebuilds its scene with an incremented `draw_gen`.
    pub fn set_title(&mut self, hwnd: u32, new_title: &str) -> bool {
        let Some(entry) = self.entries.get_mut(&hwnd) else {
            return false;
        };
        entry.handles.title = new_title.to_string();
        let next_gen = entry.scene.draw_gen.wrapping_add(1).max(1);
        let mut rebuilt = build_live_preview_scene(&entry.handles, entry.scene.theme, entry.active);
        rebuilt.draw_gen = next_gen;
        entry.scene = rebuilt;
        true
    }

    /// Switches a window's preview theme and rebuilds its scene with an incremented `draw_gen`.
    pub fn set_theme(&mut self, hwnd: u32, theme: PreviewTheme) -> bool {
        let Some(entry) = self.entries.get_mut(&hwnd) else {
            return false;
        };
        let next_gen = entry.scene.draw_gen.wrapping_add(1).max(1);
        let mut rebuilt = build_live_preview_scene(&entry.handles, theme, entry.active);
        rebuilt.draw_gen = next_gen;
        entry.scene = rebuilt;
        true
    }

    /// Marks `hwnd` as the active foreground window and brings it to the top of the z-order.
    pub fn set_active(&mut self, hwnd: u32) -> bool {
        if !self.entries.contains_key(&hwnd) {
            return false;
        }
        let z = self.next_z_order;
        self.next_z_order = self.next_z_order.saturating_add(1);
        for (&id, entry) in self.entries.iter_mut() {
            let should_be_active = id == hwnd;
            if entry.active != should_be_active {
                entry.active = should_be_active;
                let next_gen = entry.scene.draw_gen.wrapping_add(1).max(1);
                let mut rebuilt =
                    build_live_preview_scene(&entry.handles, entry.scene.theme, entry.active);
                rebuilt.draw_gen = next_gen;
                entry.scene = rebuilt;
            }
            if should_be_active {
                entry.z_order = z;
                entry.minimized = false;
            }
        }
        true
    }

    pub fn set_minimized(&mut self, hwnd: u32, minimized: bool) -> bool {
        let Some(entry) = self.entries.get_mut(&hwnd) else {
            return false;
        };
        entry.minimized = minimized;
        true
    }

    /// Transfers ownership of the pre-warmed Win32 handles directly to the activating
    /// application instance (`adopted = true`), preserving the exact `HWND`, `HDC`, `HMENU`,
    /// and child control handles without recreating them.
    pub fn adopt_handles(&mut self, hwnd: u32) -> Option<PrewarmedWindowHandles> {
        let entry = self.entries.get_mut(&hwnd)?;
        entry.handles.adopted = true;
        entry.scene.bump_gen();
        Some(entry.handles.clone())
    }

    /// Same as [`Self::adopt_handles`], while also recording the adopting process ID.
    pub fn adopt_handles_for_pid(
        &mut self,
        hwnd: u32,
        owner_pid: u32,
    ) -> Option<PrewarmedWindowHandles> {
        let entry = self.entries.get_mut(&hwnd)?;
        entry.handles.adopted = true;
        entry.handles.owner_pid = Some(owner_pid);
        entry.scene.bump_gen();
        Some(entry.handles.clone())
    }

    pub fn is_adopted(&self, hwnd: u32) -> bool {
        self.entries.get(&hwnd).is_some_and(|e| e.handles.adopted)
    }

    /// Emits near-native HTML/CSS for `hwnd`, hitting the O(1) `draw_gen` cache whenever the
    /// scene and target dimensions are unchanged.
    pub fn render_html_cached(&mut self, hwnd: u32, opts: &PreviewHtmlOptions) -> Option<&str> {
        let entry = self.entries.get_mut(&hwnd)?;
        let dims = (opts.target_width, opts.target_height);
        if entry.cached_html.is_some()
            && entry.cached_html_gen == entry.scene.draw_gen
            && entry.cached_html_dims == dims
        {
            entry.html_cache_hits = entry.html_cache_hits.saturating_add(1);
            return entry.cached_html.as_deref();
        }
        let html = emit_preview_html(&entry.handles, &entry.scene, opts);
        entry.cached_html = Some(html);
        entry.cached_html_gen = entry.scene.draw_gen;
        entry.cached_html_dims = dims;
        entry.cached_html.as_deref()
    }

    /// Replays the draw-call scene into a scaled RGBA8888 thumbnail buffer, hitting the O(1)
    /// `draw_gen` cache whenever the scene and target dimensions are unchanged.
    pub fn render_rgba_cached(
        &mut self,
        hwnd: u32,
        target_width: u32,
        target_height: u32,
    ) -> Option<&[u8]> {
        let entry = self.entries.get_mut(&hwnd)?;
        let dims = (target_width, target_height);
        if entry.cached_rgba.is_some()
            && entry.cached_rgba_gen == entry.scene.draw_gen
            && entry.cached_rgba_dims == dims
        {
            entry.rgba_cache_hits = entry.rgba_cache_hits.saturating_add(1);
            return entry.cached_rgba.as_deref();
        }
        let (buf, _stats) = replay_scaled_rgba32_alloc(&entry.scene, target_width, target_height);
        entry.cached_rgba = Some(buf);
        entry.cached_rgba_gen = entry.scene.draw_gen;
        entry.cached_rgba_dims = dims;
        entry.cached_rgba.as_deref()
    }

    /// Returns `(draw_gen, html_cache_hits, rgba_cache_hits)` for a registered window.
    pub fn cache_stats(&self, hwnd: u32) -> Option<(u64, u64, u64)> {
        self.entries
            .get(&hwnd)
            .map(|e| (e.scene.draw_gen, e.html_cache_hits, e.rgba_cache_hits))
    }

    pub fn close_window(&mut self, hwnd: u32) -> bool {
        self.entries.remove(&hwnd).is_some()
    }

    pub fn window_count(&self) -> usize {
        self.entries.len()
    }

    /// Returns registered window HWNDs ordered by z-order descending (topmost first).
    pub fn ordered_hwnds(&self) -> Vec<u32> {
        let mut items: Vec<(u32, u32)> = self
            .entries
            .iter()
            .map(|(&hwnd, e)| (e.z_order, hwnd))
            .collect();
        items.sort_by(|a, b| b.0.cmp(&a.0));
        items.into_iter().map(|(_, hwnd)| hwnd).collect()
    }
}

/// Preview strip layout kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewStripKind {
    TaskbarThumbnail,
    AltTab,
}

/// A single live preview card inside a taskbar thumbnail popup or Alt+Tab switcher strip.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreviewCard {
    pub hwnd: u32,
    pub hdc: u32,
    pub title: String,
    pub app_kind: PreviewAppKind,
    pub active: bool,
    pub selected: bool,
    pub adopted: bool,
    pub card_width: u32,
    pub card_height: u32,
    pub draw_gen: u64,
    pub draw_ops: Vec<PreviewDrawOp>,
    pub html: String,
}

/// Complete live preview strip containing all card descriptors and the assembled container HTML.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreviewStrip {
    pub kind: PreviewStripKind,
    pub cards: Vec<PreviewCard>,
    pub container_html: String,
}

/// Builds a Windows 7/10/11 Taskbar hover thumbnail strip for the requested `hwnds`.
///
/// Typical thumbnail dimensions are `200x120`.
pub fn build_taskbar_thumbnail_strip(
    registry: &mut LivePreviewRegistry,
    hwnds: &[u32],
    thumb_width: u32,
    thumb_height: u32,
) -> PreviewStrip {
    let opts = PreviewHtmlOptions {
        target_width: thumb_width,
        target_height: thumb_height,
        interactive: true,
        show_close_button: true,
        include_controls_overlay: true,
    };
    let mut cards = Vec::with_capacity(hwnds.len());
    let mut container = String::from(
        "<div class=\"taskbar-thumbnail-strip\" style=\"display:flex;gap:8px;padding:8px;background:rgba(24,32,48,0.92);border:1px solid rgba(255,255,255,0.22);border-radius:6px;\">",
    );

    for &hwnd in hwnds {
        let html = match registry.render_html_cached(hwnd, &opts) {
            Some(h) => h.to_string(),
            None => continue,
        };
        let Some(entry) = registry.entries.get(&hwnd) else {
            continue;
        };
        let _ = write!(
            container,
            "<div class=\"taskbar-thumb-card\" data-hwnd=\"0x{:08x}\" style=\"display:flex;flex-direction:column;gap:4px;padding:6px;background:rgba(255,255,255,0.08);border:1px solid {};border-radius:4px;\"><div style=\"font-size:11px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:{}px;\">{}</div>{}</div>",
            hwnd,
            if entry.active { "#66b2ff" } else { "rgba(255,255,255,0.16)" },
            thumb_width,
            escape_html(&entry.handles.title),
            html
        );
        cards.push(PreviewCard {
            hwnd,
            hdc: entry.handles.hdc,
            title: entry.handles.title.clone(),
            app_kind: entry.handles.app_kind,
            active: entry.active,
            selected: entry.active,
            adopted: entry.handles.adopted,
            card_width: thumb_width,
            card_height: thumb_height,
            draw_gen: entry.scene.draw_gen,
            draw_ops: entry.scene.ops.clone(),
            html,
        });
    }
    container.push_str("</div>");

    PreviewStrip {
        kind: PreviewStripKind::TaskbarThumbnail,
        cards,
        container_html: container,
    }
}

/// Builds an Alt+Tab live window switcher strip for the requested `hwnds`.
///
/// Typical card dimensions are `180x110`.
pub fn build_alt_tab_strip(
    registry: &mut LivePreviewRegistry,
    hwnds: &[u32],
    selected_hwnd: Option<u32>,
    card_width: u32,
    card_height: u32,
) -> PreviewStrip {
    let opts = PreviewHtmlOptions {
        target_width: card_width,
        target_height: card_height,
        interactive: true,
        show_close_button: false,
        include_controls_overlay: true,
    };
    let mut cards = Vec::with_capacity(hwnds.len());
    let mut container = String::from(
        "<div class=\"alt-tab-strip\" style=\"display:flex;flex-wrap:wrap;gap:10px;padding:12px;background:rgba(20,24,34,0.94);border:1px solid rgba(255,255,255,0.25);border-radius:8px;\">",
    );

    for &hwnd in hwnds {
        let html = match registry.render_html_cached(hwnd, &opts) {
            Some(h) => h.to_string(),
            None => continue,
        };
        let Some(entry) = registry.entries.get(&hwnd) else {
            continue;
        };
        let is_selected = selected_hwnd.map_or(entry.active, |s| s == hwnd);
        let border = if is_selected {
            "2px solid #4cc2ff"
        } else {
            "1px solid rgba(255,255,255,0.18)"
        };
        let _ = write!(
            container,
            "<div class=\"alt-tab-card\" data-hwnd=\"0x{:08x}\" data-selected=\"{}\" style=\"display:flex;flex-direction:column;gap:4px;padding:6px;background:rgba(255,255,255,0.06);border:{};border-radius:5px;\"><div style=\"font-size:11px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:{}px;\">{}</div>{}</div>",
            hwnd,
            is_selected,
            border,
            card_width,
            escape_html(&entry.handles.title),
            html
        );
        cards.push(PreviewCard {
            hwnd,
            hdc: entry.handles.hdc,
            title: entry.handles.title.clone(),
            app_kind: entry.handles.app_kind,
            active: entry.active,
            selected: is_selected,
            adopted: entry.handles.adopted,
            card_width,
            card_height,
            draw_gen: entry.scene.draw_gen,
            draw_ops: entry.scene.ops.clone(),
            html,
        });
    }
    container.push_str("</div>");

    PreviewStrip {
        kind: PreviewStripKind::AltTab,
        cards,
        container_html: container,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::collections::BTreeSet;

    #[test]
    fn handle_allocation_uniqueness_and_child_controls_all_apps() {
        let mut reg = LivePreviewRegistry::new();
        let mut seen_hwnds = BTreeSet::new();
        let mut seen_hdcs = BTreeSet::new();
        let mut seen_hmenus = BTreeSet::new();

        for &kind in PreviewAppKind::ALL {
            let hwnd = reg.prewarm_window(kind, None, PreviewTheme::LunaBlue);
            let h = reg.get_handles(hwnd).expect("prewarmed handles");
            assert_ne!(h.hwnd, 0);
            assert_ne!(h.hdc, 0);
            assert!(seen_hwnds.insert(h.hwnd), "duplicate top-level hwnd for {:?}", kind);
            assert!(seen_hdcs.insert(h.hdc), "duplicate hdc for {:?}", kind);
            if kind.has_menu_bar() {
                assert_ne!(h.hmenu, 0);
                assert!(seen_hmenus.insert(h.hmenu), "duplicate hmenu for {:?}", kind);
            } else {
                assert_eq!(h.hmenu, 0);
            }
            assert!(!h.child_controls.is_empty(), "expected child controls for {:?}", kind);
            for ctrl in &h.child_controls {
                assert_ne!(ctrl.hwnd, 0);
                assert!(
                    seen_hwnds.insert(ctrl.hwnd),
                    "duplicate child hwnd for {:?} control {}",
                    kind,
                    ctrl.class_name
                );
            }
        }

        // Spot-check specific authentic Win32 child controls
        let notepad_hwnd = reg.prewarm_window(PreviewAppKind::Notepad, None, PreviewTheme::Classic);
        let np = reg.get_handles(notepad_hwnd).unwrap();
        assert_eq!(np.class_name, "Notepad");
        assert!(np.find_control_by_class("Edit").is_some());
        assert!(np.find_control_by_class("msctls_statusbar32").is_some());

        let explorer_hwnd = reg.prewarm_window(PreviewAppKind::Explorer, None, PreviewTheme::AeroGlass);
        let ex = reg.get_handles(explorer_hwnd).unwrap();
        assert_eq!(ex.class_name, "CabinetWClass");
        assert!(ex.find_control_by_class("SysTreeView32").is_some());
        assert!(ex.find_control_by_class("SysListView32").is_some());
        assert!(ex.find_control_by_class("ComboBoxEx32").is_some());

        let calc_hwnd = reg.prewarm_window(PreviewAppKind::Calculator, None, PreviewTheme::Win10Modern);
        let calc = reg.get_handles(calc_hwnd).unwrap();
        assert_eq!(calc.class_name, "SciCalc");
        assert!(calc.find_control(403).is_some());
        assert!(calc.child_controls.len() >= 16);

        let tm_hwnd = reg.prewarm_window(PreviewAppKind::TaskManager, None, PreviewTheme::Win11Mica);
        let tm = reg.get_handles(tm_hwnd).unwrap();
        assert!(tm.find_control_by_class("SysTabControl32").is_some());
        assert!(tm.find_control_by_class("SysListView32").is_some());

        let paint_hwnd = reg.prewarm_window(PreviewAppKind::Paint, None, PreviewTheme::LunaBlue);
        let paint = reg.get_handles(paint_hwnd).unwrap();
        assert_eq!(paint.class_name, "MSPaintApp");
        assert!(paint.find_control(2002).is_some());
    }

    #[test]
    fn zero_copy_handle_adoption_preserves_exact_handles() {
        let mut reg = LivePreviewRegistry::new();
        let hwnd = reg.prewarm_window(
            PreviewAppKind::Notepad,
            Some("notes.txt - Notepad"),
            PreviewTheme::AeroGlass,
        );
        assert!(!reg.is_adopted(hwnd));

        let before = reg.get_handles(hwnd).unwrap().clone();
        let adopted = reg.adopt_handles_for_pid(hwnd, 4242).expect("adopt handles");

        assert!(adopted.adopted);
        assert_eq!(adopted.owner_pid, Some(4242));
        assert!(reg.is_adopted(hwnd));
        assert_eq!(adopted.hwnd, before.hwnd);
        assert_eq!(adopted.hdc, before.hdc);
        assert_eq!(adopted.hmenu, before.hmenu);
        assert_eq!(adopted.child_controls, before.child_controls);

        // Also test single-argument adopt_handles(hwnd)
        let hwnd2 = reg.prewarm_window(PreviewAppKind::Explorer, None, PreviewTheme::Win10Modern);
        let before2 = reg.get_handles(hwnd2).unwrap().clone();
        let adopted2 = reg.adopt_handles(hwnd2).expect("adopt handles");
        assert!(adopted2.adopted);
        assert_eq!(adopted2.hwnd, before2.hwnd);
        assert_eq!(adopted2.hdc, before2.hdc);
        assert_eq!(adopted2.child_controls, before2.child_controls);
    }

    #[test]
    fn html_emission_has_live_win32_handles_and_zero_png_blobs() {
        let mut reg = LivePreviewRegistry::new();
        let hwnd = reg.prewarm_window(
            PreviewAppKind::Explorer,
            Some("Local Disk (C:)"),
            PreviewTheme::AeroGlass,
        );
        let handles = reg.get_handles(hwnd).unwrap().clone();
        let scene = reg.get_scene(hwnd).unwrap().clone();
        let html = emit_preview_html(&handles, &scene, &PreviewHtmlOptions::taskbar_thumbnail());

        let expected_hwnd = format!("data-hwnd=\"0x{:08x}\"", handles.hwnd);
        let expected_hdc = format!("data-hdc=\"0x{:08x}\"", handles.hdc);
        assert!(html.contains(&expected_hwnd));
        assert!(html.contains(&expected_hdc));
        assert!(html.contains("data-win-class=\"CabinetWClass\""));
        assert!(html.contains("data-win-class=\"SysTreeView32\""));
        assert!(html.contains("data-win-class=\"SysListView32\""));
        assert!(html.contains("data-control-id=\"40964\""));
        assert!(html.contains("Local Disk (C:)"));

        // Zero PNG snapshots or base64 data URIs
        assert!(!html.contains("data:image/png"));
        assert!(!html.contains("base64,"));
        // Zero invented branding
        assert!(!html.to_ascii_lowercase().contains("vibeos"));
    }

    #[test]
    fn fast_scaled_rgba32_replay_produces_non_empty_thumbnail() {
        let mut reg = LivePreviewRegistry::new();
        let hwnd = reg.prewarm_window(PreviewAppKind::Paint, None, PreviewTheme::LunaBlue);
        let scene = reg.get_scene(hwnd).unwrap().clone();

        let (buf, stats) = replay_scaled_rgba32_alloc(&scene, 200, 120);
        assert_eq!(buf.len(), 200 * 120 * 4);
        assert_eq!(stats.target_width, 200);
        assert_eq!(stats.target_height, 120);
        assert_eq!(stats.ops_replayed, scene.op_count());
        assert!(stats.pixels_touched > 20_000);

        let opaque_pixels = buf.chunks_exact(4).filter(|px| px[3] == 255).count();
        assert!(opaque_pixels > 20_000, "expected filled 200x120 thumbnail");

        // Verify distinct colors exist (titlebar + canvas + shapes)
        let unique_colors: BTreeSet<(u8, u8, u8)> =
            buf.chunks_exact(4).map(|px| (px[0], px[1], px[2])).collect();
        assert!(unique_colors.len() >= 8);
    }

    #[test]
    fn dirty_gen_cache_skips_redundant_rebuilds_and_invalidates_on_change() {
        let mut reg = LivePreviewRegistry::new();
        let hwnd = reg.prewarm_window(PreviewAppKind::Notepad, None, PreviewTheme::Win10Modern);
        let opts = PreviewHtmlOptions::taskbar_thumbnail();

        // First call populates HTML and RGBA caches
        let html1 = reg.render_html_cached(hwnd, &opts).unwrap().to_string();
        let rgba1 = reg.render_rgba_cached(hwnd, 200, 120).unwrap().to_vec();
        assert_eq!(reg.cache_stats(hwnd), Some((1, 0, 0)));

        // Second call with unchanged draw_gen hits O(1) cache
        let html2 = reg.render_html_cached(hwnd, &opts).unwrap().to_string();
        let rgba2 = reg.render_rgba_cached(hwnd, 200, 120).unwrap().to_vec();
        assert_eq!(html1, html2);
        assert_eq!(rgba1, rgba2);
        assert_eq!(reg.cache_stats(hwnd), Some((1, 1, 1)));

        // Mutating title advances draw_gen and invalidates caches
        assert!(reg.set_title(hwnd, "README.txt - Notepad"));
        let (gen_after, _, _) = reg.cache_stats(hwnd).unwrap();
        assert!(gen_after > 1);

        let html3 = reg.render_html_cached(hwnd, &opts).unwrap().to_string();
        assert!(html3.contains("README.txt - Notepad"));
        assert_eq!(reg.cache_stats(hwnd), Some((gen_after, 1, 1)));

        // Next call hits cache again at the new generation
        let _ = reg.render_html_cached(hwnd, &opts).unwrap();
        assert_eq!(reg.cache_stats(hwnd), Some((gen_after, 2, 1)));
    }

    #[test]
    fn taskbar_thumbnail_and_alt_tab_strips_build_live_cards() {
        let mut reg = LivePreviewRegistry::new();
        let h_exp = reg.prewarm_window(PreviewAppKind::Explorer, None, PreviewTheme::AeroGlass);
        let h_np = reg.prewarm_window(PreviewAppKind::Notepad, None, PreviewTheme::AeroGlass);
        let h_cmd = reg.prewarm_window(PreviewAppKind::Cmd, None, PreviewTheme::AeroGlass);

        let hwnds = [h_exp, h_np, h_cmd];
        let tb = build_taskbar_thumbnail_strip(&mut reg, &hwnds, 200, 120);
        assert_eq!(tb.kind, PreviewStripKind::TaskbarThumbnail);
        assert_eq!(tb.cards.len(), 3);
        assert!(tb.container_html.contains("taskbar-thumbnail-strip"));
        assert!(!tb.container_html.contains("data:image/png"));
        for card in &tb.cards {
            assert_eq!(card.card_width, 200);
            assert_eq!(card.card_height, 120);
            assert!(!card.draw_ops.is_empty());
            assert!(card.html.contains(&format!("data-hwnd=\"0x{:08x}\"", card.hwnd)));
        }

        let alt = build_alt_tab_strip(&mut reg, &hwnds, Some(h_np), 180, 110);
        assert_eq!(alt.kind, PreviewStripKind::AltTab);
        assert_eq!(alt.cards.len(), 3);
        assert!(alt.container_html.contains("alt-tab-strip"));
        assert!(alt.cards.iter().any(|c| c.hwnd == h_np && c.selected));
        assert!(alt.cards.iter().any(|c| c.hwnd == h_exp && !c.selected));
    }
}
