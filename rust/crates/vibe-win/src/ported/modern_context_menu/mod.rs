#![forbid(unsafe_code)]

//! Modern Windows 8.1 Metro, Windows 10 Fluent, and Windows 11 Acrylic/Mica
//! context menu engine, alongside Classic, Windows XP, and Windows 7 Aero menu styles.
//!
//! Shared by both `vibe-box` (native desktop) and `vibe-wasm` (web) with zero
//! `std` dependencies (`core` + `alloc` only).

extern crate alloc;

use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

pub mod layout;
pub mod render;

pub use layout::{
    clamp_root_popup, clamp_root_popup_in_work_area, compute_menu_layout, place_submenu_popup,
    place_submenu_popup_in_work_area, HitTarget, MenuLayout, MenuMetrics, QuickActionLayout,
    RowLayout,
};
pub use render::{
    render_context_menu_rgba32, render_context_menu_to_vec, verify_theme_wcag_contrast,
    ContrastReport,
};

/// RGBA8 color in straight-alpha sRGB space.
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

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
            a: 255,
        }
    }

    pub const fn with_alpha(self, a: u8) -> Self {
        Self { a, ..self }
    }

    /// Alpha-composites `self` over an opaque or translucent destination pixel.
    pub fn blend_over(self, dst: Rgba) -> Rgba {
        if self.a == 0 {
            return dst;
        }
        if self.a == 255 {
            return self;
        }
        let sa = self.a as u32;
        let inv_sa = 255 - sa;
        let r = (self.r as u32 * sa + dst.r as u32 * inv_sa + 127) / 255;
        let g = (self.g as u32 * sa + dst.g as u32 * inv_sa + 127) / 255;
        let b = (self.b as u32 * sa + dst.b as u32 * inv_sa + 127) / 255;
        let a = sa + ((dst.a as u32 * inv_sa + 127) / 255);
        Rgba::new(r as u8, g as u8, b as u8, a.min(255) as u8)
    }

    /// WCAG 2.1 relative luminance in `[0.0, 1.0]`.
    pub fn relative_luminance(self) -> f64 {
        fn linearize(c: u8) -> f64 {
            let s = c as f64 / 255.0;
            if s <= 0.03928 {
                s / 12.92
            } else {
                // Fast powf(2.4) via exp/ln not needed in no_std; use Newton/Taylor approximation.
                pow_2_4((s + 0.055) / 1.055)
            }
        }
        0.2126 * linearize(self.r) + 0.7152 * linearize(self.g) + 0.0722 * linearize(self.b)
    }

    /// WCAG 2.1 contrast ratio between `self` and `other` (`1.0` to `21.0`).
    pub fn contrast_ratio(self, other: Rgba) -> f64 {
        let l1 = self.relative_luminance();
        let l2 = other.relative_luminance();
        let (hi, lo) = if l1 >= l2 { (l1, l2) } else { (l2, l1) };
        (hi + 0.05) / (lo + 0.05)
    }
}

/// Pure-core approximation of `x^2.4` for `x in [0.0, 1.0]`, accurate to < 1e-4.
fn pow_2_4(x: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    // x^2.4 = x^2 * x^0.4; compute x^0.4 via fifth root squared: y^5 = x^2.
    let target = x * x;
    let mut y = x;
    for _ in 0..10 {
        let y2 = y * y;
        let y4 = y2 * y2;
        let y5 = y4 * y;
        if y4 == 0.0 {
            break;
        }
        y -= (y5 - target) / (5.0 * y4);
    }
    target * y
}

/// Integer axis-aligned rectangle in screen or menu-local coordinates.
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

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
}

/// Visual era and color scheme for the context menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuEra {
    Classic,
    Xp,
    Win7,
    Win81Metro,
    Win10Light,
    Win10Dark,
    Win11Light,
    Win11Dark,
}

/// Alias for [`MenuEra`] for target-aware context menu callers.
pub type ContextMenuEra = MenuEra;

impl MenuEra {
    pub const ALL: [MenuEra; 8] = [
        MenuEra::Classic,
        MenuEra::Xp,
        MenuEra::Win7,
        MenuEra::Win81Metro,
        MenuEra::Win10Light,
        MenuEra::Win10Dark,
        MenuEra::Win11Light,
        MenuEra::Win11Dark,
    ];

    pub const fn is_win11(self) -> bool {
        matches!(self, MenuEra::Win11Light | MenuEra::Win11Dark)
    }

    pub const fn is_win10(self) -> bool {
        matches!(self, MenuEra::Win10Light | MenuEra::Win10Dark)
    }

    pub const fn is_win81(self) -> bool {
        matches!(self, MenuEra::Win81Metro)
    }

    pub const fn is_dark(self) -> bool {
        matches!(self, MenuEra::Win10Dark | MenuEra::Win11Dark)
    }

    pub const fn has_modern_chevron(self) -> bool {
        matches!(
            self,
            MenuEra::Win81Metro
                | MenuEra::Win10Light
                | MenuEra::Win10Dark
                | MenuEra::Win11Light
                | MenuEra::Win11Dark
        )
    }
}

/// Complete color palette for a given [`MenuEra`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuTheme {
    pub era: MenuEra,
    pub surface: Rgba,
    pub border: Rgba,
    pub inner_border: Rgba,
    pub bevel_light: Rgba,
    pub bevel_mid_light: Rgba,
    pub bevel_shadow: Rgba,
    pub bevel_dark_shadow: Rgba,
    pub hover_fill: Rgba,
    pub hover_border: Rgba,
    pub focus_ring: Rgba,
    pub text: Rgba,
    pub text_hover: Rgba,
    pub text_disabled: Rgba,
    pub text_disabled_highlight: Rgba,
    pub shortcut_text: Rgba,
    pub shortcut_text_hover: Rgba,
    pub icon_tint: Rgba,
    pub icon_hover_tint: Rgba,
    pub icon_disabled_tint: Rgba,
    pub separator_primary: Rgba,
    pub separator_secondary: Rgba,
    pub gutter_separator_left: Rgba,
    pub gutter_separator_right: Rgba,
    pub shadow_color: Rgba,
    pub tooltip_bg: Rgba,
    pub tooltip_border: Rgba,
    pub tooltip_text: Rgba,
}

impl MenuTheme {
    pub const fn for_era(era: MenuEra) -> Self {
        match era {
            MenuEra::Win11Light => Self {
                era,
                // Acrylic/Mica floating light card (#F9F9F9, high opacity so text keeps >= 10:1 contrast).
                surface: Rgba::new(0xF9, 0xF9, 0xF9, 0xF5),
                border: Rgba::new(0x00, 0x00, 0x00, 0x14), // rgba(0,0,0,0.08)
                inner_border: Rgba::TRANSPARENT,
                bevel_light: Rgba::TRANSPARENT,
                bevel_mid_light: Rgba::TRANSPARENT,
                bevel_shadow: Rgba::TRANSPARENT,
                bevel_dark_shadow: Rgba::TRANSPARENT,
                hover_fill: Rgba::from_hex(0xEFEFEF),
                hover_border: Rgba::TRANSPARENT,
                focus_ring: Rgba::from_hex(0x005FB8),
                text: Rgba::from_hex(0x1A1A1A),
                text_hover: Rgba::from_hex(0x1A1A1A),
                text_disabled: Rgba::from_hex(0x9A9A9A),
                text_disabled_highlight: Rgba::TRANSPARENT,
                shortcut_text: Rgba::from_hex(0x5C5C5C),
                shortcut_text_hover: Rgba::from_hex(0x505050),
                icon_tint: Rgba::from_hex(0x2B2B2B),
                icon_hover_tint: Rgba::from_hex(0x1A1A1A),
                icon_disabled_tint: Rgba::from_hex(0xA6A6A6),
                separator_primary: Rgba::new(0x00, 0x00, 0x00, 0x16),
                separator_secondary: Rgba::TRANSPARENT,
                gutter_separator_left: Rgba::TRANSPARENT,
                gutter_separator_right: Rgba::TRANSPARENT,
                shadow_color: Rgba::new(0x00, 0x00, 0x00, 0x36),
                tooltip_bg: Rgba::from_hex(0xFFFFFF),
                tooltip_border: Rgba::new(0x00, 0x00, 0x00, 0x1A),
                tooltip_text: Rgba::from_hex(0x1A1A1A),
            },
            MenuEra::Win11Dark => Self {
                era,
                // Acrylic/Mica floating dark card (#2C2C2C).
                surface: Rgba::new(0x2C, 0x2C, 0x2C, 0xF5),
                border: Rgba::new(0xFF, 0xFF, 0xFF, 0x17), // rgba(255,255,255,0.09)
                inner_border: Rgba::TRANSPARENT,
                bevel_light: Rgba::TRANSPARENT,
                bevel_mid_light: Rgba::TRANSPARENT,
                bevel_shadow: Rgba::TRANSPARENT,
                bevel_dark_shadow: Rgba::TRANSPARENT,
                hover_fill: Rgba::from_hex(0x383838),
                hover_border: Rgba::TRANSPARENT,
                focus_ring: Rgba::from_hex(0x60CDFF),
                text: Rgba::from_hex(0xF5F5F5),
                text_hover: Rgba::from_hex(0xFFFFFF),
                text_disabled: Rgba::from_hex(0x787878),
                text_disabled_highlight: Rgba::TRANSPARENT,
                shortcut_text: Rgba::from_hex(0xB3B3B3),
                shortcut_text_hover: Rgba::from_hex(0xC8C8C8),
                icon_tint: Rgba::from_hex(0xE8E8E8),
                icon_hover_tint: Rgba::from_hex(0xFFFFFF),
                icon_disabled_tint: Rgba::from_hex(0x707070),
                separator_primary: Rgba::new(0xFF, 0xFF, 0xFF, 0x18),
                separator_secondary: Rgba::TRANSPARENT,
                gutter_separator_left: Rgba::TRANSPARENT,
                gutter_separator_right: Rgba::TRANSPARENT,
                shadow_color: Rgba::new(0x00, 0x00, 0x00, 0x60),
                tooltip_bg: Rgba::from_hex(0x242424),
                tooltip_border: Rgba::new(0xFF, 0xFF, 0xFF, 0x1E),
                tooltip_text: Rgba::from_hex(0xF5F5F5),
            },
            MenuEra::Win10Light => Self {
                era,
                surface: Rgba::from_hex(0xEEEEEE),
                border: Rgba::from_hex(0xCCCCCC),
                inner_border: Rgba::TRANSPARENT,
                bevel_light: Rgba::TRANSPARENT,
                bevel_mid_light: Rgba::TRANSPARENT,
                bevel_shadow: Rgba::TRANSPARENT,
                bevel_dark_shadow: Rgba::TRANSPARENT,
                // rgba(0, 0, 0, 0.08) flat Fluent hover fill.
                hover_fill: Rgba::new(0x00, 0x00, 0x00, 0x14),
                hover_border: Rgba::TRANSPARENT,
                focus_ring: Rgba::from_hex(0x0067C0),
                text: Rgba::from_hex(0x111111),
                text_hover: Rgba::from_hex(0x000000),
                text_disabled: Rgba::from_hex(0x8A8A8A),
                text_disabled_highlight: Rgba::TRANSPARENT,
                shortcut_text: Rgba::from_hex(0x555555),
                shortcut_text_hover: Rgba::from_hex(0x3D3D3D),
                icon_tint: Rgba::from_hex(0x222222),
                icon_hover_tint: Rgba::from_hex(0x000000),
                icon_disabled_tint: Rgba::from_hex(0x969696),
                separator_primary: Rgba::from_hex(0xD1D1D1),
                separator_secondary: Rgba::TRANSPARENT,
                gutter_separator_left: Rgba::TRANSPARENT,
                gutter_separator_right: Rgba::TRANSPARENT,
                shadow_color: Rgba::new(0x00, 0x00, 0x00, 0x2E),
                tooltip_bg: Rgba::from_hex(0xF2F2F2),
                tooltip_border: Rgba::from_hex(0xCCCCCC),
                tooltip_text: Rgba::from_hex(0x111111),
            },
            MenuEra::Win10Dark => Self {
                era,
                surface: Rgba::from_hex(0x2B2B2B),
                border: Rgba::from_hex(0x454545),
                inner_border: Rgba::TRANSPARENT,
                bevel_light: Rgba::TRANSPARENT,
                bevel_mid_light: Rgba::TRANSPARENT,
                bevel_shadow: Rgba::TRANSPARENT,
                bevel_dark_shadow: Rgba::TRANSPARENT,
                // rgba(255, 255, 255, 0.10) flat Fluent hover fill.
                hover_fill: Rgba::new(0xFF, 0xFF, 0xFF, 0x1A),
                hover_border: Rgba::TRANSPARENT,
                focus_ring: Rgba::from_hex(0xFFFFFF),
                text: Rgba::from_hex(0xF2F2F2),
                text_hover: Rgba::from_hex(0xFFFFFF),
                text_disabled: Rgba::from_hex(0x767676),
                text_disabled_highlight: Rgba::TRANSPARENT,
                shortcut_text: Rgba::from_hex(0xB5B5B5),
                shortcut_text_hover: Rgba::from_hex(0xD0D0D0),
                icon_tint: Rgba::from_hex(0xE8E8E8),
                icon_hover_tint: Rgba::from_hex(0xFFFFFF),
                icon_disabled_tint: Rgba::from_hex(0x707070),
                separator_primary: Rgba::from_hex(0x444444),
                separator_secondary: Rgba::TRANSPARENT,
                gutter_separator_left: Rgba::TRANSPARENT,
                gutter_separator_right: Rgba::TRANSPARENT,
                shadow_color: Rgba::new(0x00, 0x00, 0x00, 0x55),
                tooltip_bg: Rgba::from_hex(0x2B2B2B),
                tooltip_border: Rgba::from_hex(0x555555),
                tooltip_text: Rgba::from_hex(0xF2F2F2),
            },
            MenuEra::Win81Metro => Self {
                era,
                // Crisp flat Metro menu: #FFFFFF surface, 1px #CCCCCC border, 0px corners,
                // flat #D9D9D9 hover fill, #0078D7 focus accent, zero gloss or bevels.
                surface: Rgba::from_hex(0xFFFFFF),
                border: Rgba::from_hex(0xCCCCCC),
                inner_border: Rgba::TRANSPARENT,
                bevel_light: Rgba::TRANSPARENT,
                bevel_mid_light: Rgba::TRANSPARENT,
                bevel_shadow: Rgba::TRANSPARENT,
                bevel_dark_shadow: Rgba::TRANSPARENT,
                hover_fill: Rgba::from_hex(0xD9D9D9),
                hover_border: Rgba::TRANSPARENT,
                focus_ring: Rgba::from_hex(0x0078D7),
                text: Rgba::from_hex(0x111111),
                text_hover: Rgba::from_hex(0x000000),
                text_disabled: Rgba::from_hex(0x8A8A8A),
                text_disabled_highlight: Rgba::TRANSPARENT,
                shortcut_text: Rgba::from_hex(0x555555),
                shortcut_text_hover: Rgba::from_hex(0x222222),
                icon_tint: Rgba::from_hex(0x1E1E1E),
                icon_hover_tint: Rgba::from_hex(0x000000),
                icon_disabled_tint: Rgba::from_hex(0x9A9A9A),
                separator_primary: Rgba::from_hex(0xD9D9D9),
                separator_secondary: Rgba::TRANSPARENT,
                gutter_separator_left: Rgba::TRANSPARENT,
                gutter_separator_right: Rgba::TRANSPARENT,
                shadow_color: Rgba::new(0x00, 0x00, 0x00, 0x22),
                tooltip_bg: Rgba::from_hex(0xFFFFFF),
                tooltip_border: Rgba::from_hex(0xCCCCCC),
                tooltip_text: Rgba::from_hex(0x111111),
            },
            MenuEra::Win7 => Self {
                era,
                surface: Rgba::from_hex(0xF0F0F0),
                border: Rgba::from_hex(0x979797),
                inner_border: Rgba::from_hex(0xFFFFFF),
                bevel_light: Rgba::TRANSPARENT,
                bevel_mid_light: Rgba::TRANSPARENT,
                bevel_shadow: Rgba::TRANSPARENT,
                bevel_dark_shadow: Rgba::TRANSPARENT,
                hover_fill: Rgba::from_hex(0xE5F2FB),
                hover_border: Rgba::from_hex(0xA8D8EB),
                focus_ring: Rgba::from_hex(0x7DA2CE),
                text: Rgba::from_hex(0x000000),
                text_hover: Rgba::from_hex(0x000000),
                text_disabled: Rgba::from_hex(0x6D6D6D),
                text_disabled_highlight: Rgba::TRANSPARENT,
                shortcut_text: Rgba::from_hex(0x404040),
                shortcut_text_hover: Rgba::from_hex(0x202020),
                icon_tint: Rgba::from_hex(0x222222),
                icon_hover_tint: Rgba::from_hex(0x000000),
                icon_disabled_tint: Rgba::from_hex(0x8C8C8C),
                separator_primary: Rgba::from_hex(0xE0E0E0),
                separator_secondary: Rgba::from_hex(0xFFFFFF),
                gutter_separator_left: Rgba::from_hex(0xE2E3E3),
                gutter_separator_right: Rgba::from_hex(0xFFFFFF),
                shadow_color: Rgba::new(0x00, 0x00, 0x00, 0x28),
                tooltip_bg: Rgba::from_hex(0xFFFFFF),
                tooltip_border: Rgba::from_hex(0x767676),
                tooltip_text: Rgba::from_hex(0x000000),
            },
            MenuEra::Xp => Self {
                era,
                surface: Rgba::from_hex(0xFFFFFF),
                border: Rgba::from_hex(0xACA899),
                inner_border: Rgba::TRANSPARENT,
                bevel_light: Rgba::TRANSPARENT,
                bevel_mid_light: Rgba::TRANSPARENT,
                bevel_shadow: Rgba::TRANSPARENT,
                bevel_dark_shadow: Rgba::TRANSPARENT,
                hover_fill: Rgba::from_hex(0x316AC5),
                hover_border: Rgba::TRANSPARENT,
                focus_ring: Rgba::from_hex(0x316AC5),
                text: Rgba::from_hex(0x000000),
                text_hover: Rgba::from_hex(0xFFFFFF),
                text_disabled: Rgba::from_hex(0xACA899),
                text_disabled_highlight: Rgba::from_hex(0xECE9D8),
                shortcut_text: Rgba::from_hex(0x444444),
                shortcut_text_hover: Rgba::from_hex(0xFFFFFF),
                icon_tint: Rgba::from_hex(0x1A1A1A),
                icon_hover_tint: Rgba::from_hex(0xFFFFFF),
                icon_disabled_tint: Rgba::from_hex(0xACA899),
                separator_primary: Rgba::from_hex(0xACA899),
                separator_secondary: Rgba::TRANSPARENT,
                gutter_separator_left: Rgba::TRANSPARENT,
                gutter_separator_right: Rgba::TRANSPARENT,
                shadow_color: Rgba::new(0x00, 0x00, 0x00, 0x24),
                tooltip_bg: Rgba::from_hex(0xFFFFE1),
                tooltip_border: Rgba::from_hex(0x000000),
                tooltip_text: Rgba::from_hex(0x000000),
            },
            MenuEra::Classic => Self {
                era,
                surface: Rgba::from_hex(0xD4D0C8),
                border: Rgba::from_hex(0x404040),
                inner_border: Rgba::TRANSPARENT,
                bevel_light: Rgba::from_hex(0xDFDFDF),
                bevel_mid_light: Rgba::from_hex(0xFFFFFF),
                bevel_shadow: Rgba::from_hex(0x808080),
                bevel_dark_shadow: Rgba::from_hex(0x404040),
                hover_fill: Rgba::from_hex(0x000080),
                hover_border: Rgba::TRANSPARENT,
                focus_ring: Rgba::from_hex(0x000080),
                text: Rgba::from_hex(0x000000),
                text_hover: Rgba::from_hex(0xFFFFFF),
                text_disabled: Rgba::from_hex(0x808080),
                text_disabled_highlight: Rgba::from_hex(0xFFFFFF),
                shortcut_text: Rgba::from_hex(0x222222),
                shortcut_text_hover: Rgba::from_hex(0xFFFFFF),
                icon_tint: Rgba::from_hex(0x000000),
                icon_hover_tint: Rgba::from_hex(0xFFFFFF),
                icon_disabled_tint: Rgba::from_hex(0x808080),
                separator_primary: Rgba::from_hex(0x808080),
                separator_secondary: Rgba::from_hex(0xFFFFFF),
                gutter_separator_left: Rgba::TRANSPARENT,
                gutter_separator_right: Rgba::TRANSPARENT,
                shadow_color: Rgba::TRANSPARENT,
                tooltip_bg: Rgba::from_hex(0xFFFFE1),
                tooltip_border: Rgba::from_hex(0x000000),
                tooltip_text: Rgba::from_hex(0x000000),
            },
        }
    }
}

/// Built-in 16x16 menu icons rendered by [`render`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MenuIcon {
    #[default]
    None,
    Cut,
    Copy,
    Paste,
    Rename,
    Share,
    Delete,
    Open,
    Folder,
    NewFolder,
    Properties,
    Refresh,
    Sort,
    View,
    Terminal,
    Edit,
    Checkmark,
    RadioBullet,
    ShowMore,
    Pin,
    CopyPath,
    Compress,
    Settings,
    Personalize,
    Display,
}

/// The 5 Windows 11 top quick-action icon bar buttons.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuickActionId {
    Cut,
    Copy,
    Rename,
    Share,
    Delete,
}

impl QuickActionId {
    pub const fn command_id(self) -> u32 {
        match self {
            QuickActionId::Cut => cmd_id::CUT,
            QuickActionId::Copy => cmd_id::COPY,
            QuickActionId::Rename => cmd_id::RENAME,
            QuickActionId::Share => cmd_id::SHARE,
            QuickActionId::Delete => cmd_id::DELETE,
        }
    }

    pub const fn icon(self) -> MenuIcon {
        match self {
            QuickActionId::Cut => MenuIcon::Cut,
            QuickActionId::Copy => MenuIcon::Copy,
            QuickActionId::Rename => MenuIcon::Rename,
            QuickActionId::Share => MenuIcon::Share,
            QuickActionId::Delete => MenuIcon::Delete,
        }
    }

    pub const fn tooltip(self) -> &'static str {
        match self {
            QuickActionId::Cut => "Cut (Ctrl+X)",
            QuickActionId::Copy => "Copy (Ctrl+C)",
            QuickActionId::Rename => "Rename (F2)",
            QuickActionId::Share => "Share",
            QuickActionId::Delete => "Delete (Del)",
        }
    }
}

/// Standard shell command IDs for built-in presets.
pub mod cmd_id {
    pub const OPEN: u32 = 1001;
    pub const OPEN_WITH: u32 = 1002;
    pub const EDIT: u32 = 1003;
    pub const OPEN_IN_TERMINAL: u32 = 1004;
    pub const PIN_TO_QUICK_ACCESS: u32 = 1005;
    pub const COPY_AS_PATH: u32 = 1006;
    pub const COMPRESS_TO_ZIP: u32 = 1007;
    pub const CUT: u32 = 1010;
    pub const COPY: u32 = 1011;
    pub const PASTE: u32 = 1012;
    pub const RENAME: u32 = 1013;
    pub const SHARE: u32 = 1014;
    pub const DELETE: u32 = 1015;
    pub const PROPERTIES: u32 = 1020;
    pub const SHOW_MORE_OPTIONS: u32 = 1021;
    pub const VIEW_LARGE: u32 = 1030;
    pub const VIEW_MEDIUM: u32 = 1031;
    pub const VIEW_SMALL: u32 = 1032;
    pub const SORT_NAME: u32 = 1040;
    pub const SORT_SIZE: u32 = 1041;
    pub const SORT_TYPE: u32 = 1042;
    pub const SORT_DATE: u32 = 1043;
    pub const REFRESH: u32 = 1050;
    pub const NEW_FOLDER: u32 = 1060;
    pub const NEW_SHORTCUT: u32 = 1061;
    pub const NEW_TEXT_DOC: u32 = 1062;
    pub const DISPLAY_SETTINGS: u32 = 1070;
    pub const PERSONALIZE: u32 = 1071;
    pub const SCREEN_RESOLUTION: u32 = 1072;
    pub const OPEN_FILE_LOCATION: u32 = 1080;
    pub const PASTE_SHORTCUT: u32 = 1081;
    pub const EMPTY_RECYCLE_BIN: u32 = 1082;
    pub const MANAGE_COMPUTER: u32 = 1083;
    pub const CREATE_SHORTCUT: u32 = 1084;
    pub const VIEW_LIST: u32 = 1033;
    pub const VIEW_DETAILS: u32 = 1034;

    // Taskbar context menu commands.
    pub const TASK_MANAGER: u32 = 2001;
    pub const TASKBAR_SETTINGS: u32 = 2002;
    pub const LOCK_TASKBAR: u32 = 2003;
    pub const CASCADE_WINDOWS: u32 = 2004;
    pub const SHOW_WINDOWS_STACKED: u32 = 2005;
    pub const SHOW_WINDOWS_SIDE_BY_SIDE: u32 = 2006;
    pub const TILE_HORIZONTAL: u32 = 2007;
    pub const TILE_VERTICAL: u32 = 2008;
    pub const SHOW_DESKTOP: u32 = 2009;
    pub const TOOLBAR_ADDRESS: u32 = 2010;
    pub const TOOLBAR_LINKS: u32 = 2011;
    pub const TOOLBAR_DESKTOP: u32 = 2012;
    pub const TOOLBAR_QUICK_LAUNCH: u32 = 2013;
    pub const TOOLBAR_NEW: u32 = 2014;
    pub const SEARCH_HIDDEN: u32 = 2020;
    pub const SEARCH_ICON: u32 = 2021;
    pub const SEARCH_BOX: u32 = 2022;
    pub const SHOW_TASK_VIEW: u32 = 2023;

    // Start button / Win+X Power User menu commands.
    pub const WINX_INSTALLED_APPS: u32 = 3001;
    pub const WINX_POWER_OPTIONS: u32 = 3002;
    pub const WINX_EVENT_VIEWER: u32 = 3003;
    pub const WINX_SYSTEM: u32 = 3004;
    pub const WINX_DEVICE_MANAGER: u32 = 3005;
    pub const WINX_NETWORK_CONNECTIONS: u32 = 3006;
    pub const WINX_DISK_MANAGEMENT: u32 = 3007;
    pub const WINX_COMPUTER_MANAGEMENT: u32 = 3008;
    pub const WINX_TERMINAL: u32 = 3009;
    pub const WINX_SETTINGS: u32 = 3010;
    pub const WINX_FILE_EXPLORER: u32 = 3011;
    pub const WINX_SEARCH: u32 = 3012;
    pub const WINX_RUN: u32 = 3013;
    pub const WINX_SIGN_OUT: u32 = 3014;
    pub const WINX_SLEEP: u32 = 3015;
    pub const WINX_SHUT_DOWN: u32 = 3016;
    pub const WINX_RESTART: u32 = 3017;
    pub const WINX_DESKTOP: u32 = 3018;
    pub const START_EXPLORE: u32 = 3020;
    pub const START_SEARCH: u32 = 3021;
    pub const START_OPEN_EXPLORER: u32 = 3022;

    // Window title bar system menu commands.
    pub const SYS_RESTORE: u32 = 4001;
    pub const SYS_MOVE: u32 = 4002;
    pub const SYS_SIZE: u32 = 4003;
    pub const SYS_MINIMIZE: u32 = 4004;
    pub const SYS_MAXIMIZE: u32 = 4005;
    pub const SYS_CLOSE: u32 = 4006;

    // Edit control context menu commands.
    pub const EDIT_UNDO: u32 = 5001;
    pub const EDIT_SELECT_ALL: u32 = 5002;

    // Additional taskbar, Explorer, Win+X, and notification tray commands.
    pub const MINIMIZE_ALL: u32 = 2024;
    pub const OPEN_IN_NEW_WINDOW: u32 = 1085;
    pub const WINX_POWERSHELL: u32 = 3019;
    pub const TRAY_ADJUST_DATE_TIME: u32 = 6001;
    pub const TRAY_NOTIFICATION_SETTINGS: u32 = 6002;
    pub const TRAY_VOLUME_MIXER: u32 = 6010;
    pub const TRAY_SOUND_SETTINGS: u32 = 6011;
    pub const TRAY_PLAYBACK_DEVICES: u32 = 6012;
    pub const TRAY_RECORDING_DEVICES: u32 = 6013;
    pub const TRAY_SPATIAL_SOUND_OFF: u32 = 6014;
    pub const TRAY_SPATIAL_SOUND_SONIC: u32 = 6015;
    pub const TRAY_TROUBLESHOOT_SOUND: u32 = 6016;
    pub const TRAY_NETWORK_SETTINGS: u32 = 6020;
    pub const TRAY_TROUBLESHOOT_NETWORK: u32 = 6021;
}

/// One button in the Windows 11 44px top quick-action bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickActionButton {
    pub id: QuickActionId,
    pub command_id: u32,
    pub tooltip: String,
    pub icon: MenuIcon,
    pub enabled: bool,
}

impl QuickActionButton {
    pub fn standard(id: QuickActionId, enabled: bool) -> Self {
        Self {
            id,
            command_id: id.command_id(),
            tooltip: id.tooltip().to_string(),
            icon: id.icon(),
            enabled,
        }
    }
}

/// Default 5-button Windows 11 quick-action bar (`Cut`, `Copy`, `Rename`, `Share`, `Delete`).
pub fn default_win11_quick_actions() -> Vec<QuickActionButton> {
    vec![
        QuickActionButton::standard(QuickActionId::Cut, true),
        QuickActionButton::standard(QuickActionId::Copy, true),
        QuickActionButton::standard(QuickActionId::Rename, true),
        QuickActionButton::standard(QuickActionId::Share, true),
        QuickActionButton::standard(QuickActionId::Delete, true),
    ]
}

/// Parsed Win32 menu mnemonic representation for a label string.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedMnemonic {
    /// Label text with single `&` mnemonic prefixes stripped and `&&` unescaped to `&`.
    pub display_text: String,
    /// Lowercase ASCII mnemonic character, if a single `&` prefix was present.
    pub mnemonic_char: Option<char>,
    /// Zero-based character index within `display_text` that should be underlined.
    pub mnemonic_char_index: Option<usize>,
}

/// Parses a Win32 menu item label containing `&` mnemonic markers.
///
/// Examples:
/// - `"&Restore"` -> display `"Restore"`, mnemonic `Some('r')`, index `Some(0)`
/// - `"Cu&t"` -> display `"Cut"`, mnemonic `Some('t')`, index `Some(2)`
/// - `"Open &Network && Internet"` -> display `"Open Network & Internet"`, mnemonic `Some('n')`, index `Some(5)`
pub fn parse_mnemonic(label: &str) -> ParsedMnemonic {
    let mut display_text = String::with_capacity(label.len());
    let mut mnemonic_char = None;
    let mut mnemonic_char_index = None;
    let mut chars = label.chars().peekable();
    let mut display_char_idx = 0usize;

    while let Some(ch) = chars.next() {
        if ch == '&' {
            match chars.peek().copied() {
                Some('&') => {
                    chars.next();
                    display_text.push('&');
                    display_char_idx += 1;
                }
                Some(next_ch) => {
                    chars.next();
                    mnemonic_char = Some(next_ch.to_ascii_lowercase());
                    mnemonic_char_index = Some(display_char_idx);
                    display_text.push(next_ch);
                    display_char_idx += 1;
                }
                None => {
                    // Trailing lone '&' is stripped without setting a mnemonic.
                }
            }
        } else {
            display_text.push(ch);
            display_char_idx += 1;
        }
    }

    ParsedMnemonic {
        display_text,
        mnemonic_char,
        mnemonic_char_index,
    }
}

/// Menu item payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuItemKind {
    Action { command_id: u32 },
    Submenu { children: Vec<MenuItem> },
    Separator,
}

/// A single entry in a context menu or submenu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuItem {
    pub label: String,
    pub shortcut: Option<String>,
    pub icon: MenuIcon,
    pub enabled: bool,
    pub checked: bool,
    pub radio: bool,
    pub default_bold: bool,
    pub is_show_more_options: bool,
    pub kind: MenuItemKind,
}

impl MenuItem {
    pub fn action(label: impl Into<String>, command_id: u32) -> Self {
        Self {
            label: label.into(),
            shortcut: None,
            icon: MenuIcon::None,
            enabled: true,
            checked: false,
            radio: false,
            default_bold: false,
            is_show_more_options: false,
            kind: MenuItemKind::Action { command_id },
        }
    }

    pub fn submenu(label: impl Into<String>, children: Vec<MenuItem>) -> Self {
        Self {
            label: label.into(),
            shortcut: None,
            icon: MenuIcon::None,
            enabled: true,
            checked: false,
            radio: false,
            default_bold: false,
            is_show_more_options: false,
            kind: MenuItemKind::Submenu { children },
        }
    }

    pub fn separator() -> Self {
        Self {
            label: String::new(),
            shortcut: None,
            icon: MenuIcon::None,
            enabled: false,
            checked: false,
            radio: false,
            default_bold: false,
            is_show_more_options: false,
            kind: MenuItemKind::Separator,
        }
    }

    pub fn show_more_options() -> Self {
        Self {
            label: "Show more options".to_string(),
            shortcut: Some("Shift+F10".to_string()),
            icon: MenuIcon::ShowMore,
            enabled: true,
            checked: false,
            radio: false,
            default_bold: false,
            is_show_more_options: true,
            kind: MenuItemKind::Action {
                command_id: cmd_id::SHOW_MORE_OPTIONS,
            },
        }
    }

    pub fn with_icon(mut self, icon: MenuIcon) -> Self {
        self.icon = icon;
        self
    }

    pub fn with_shortcut(mut self, shortcut: impl Into<String>) -> Self {
        self.shortcut = Some(shortcut.into());
        self
    }

    pub fn with_enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    pub fn with_checked(mut self, checked: bool) -> Self {
        self.checked = checked;
        self
    }

    pub fn with_radio(mut self, radio: bool) -> Self {
        self.radio = radio;
        self
    }

    pub fn with_default_bold(mut self, default_bold: bool) -> Self {
        self.default_bold = default_bold;
        self
    }

    pub fn is_separator(&self) -> bool {
        matches!(self.kind, MenuItemKind::Separator)
    }

    pub fn is_submenu(&self) -> bool {
        matches!(self.kind, MenuItemKind::Submenu { .. })
    }

    pub fn is_selectable(&self) -> bool {
        self.enabled && !self.is_separator()
    }

    pub fn submenu_children(&self) -> Option<&[MenuItem]> {
        match &self.kind {
            MenuItemKind::Submenu { children } => Some(children),
            _ => None,
        }
    }

    /// Parses the item's `&` mnemonic prefix and returns the stripped display text + underline index.
    pub fn parsed_mnemonic(&self) -> ParsedMnemonic {
        parse_mnemonic(&self.label)
    }

    /// Returns the item's display label with `&` mnemonic markers stripped.
    pub fn display_label(&self) -> String {
        parse_mnemonic(&self.label).display_text
    }

    /// Returns the item's lowercase mnemonic key, if any.
    pub fn mnemonic_char(&self) -> Option<char> {
        parse_mnemonic(&self.label).mnemonic_char
    }
}

/// Target surface that spawned the context menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContextTarget {
    File,
    Folder,
    Shortcut,
    Desktop,
    FolderBackground,
    Custom,
}

impl ContextTarget {
    pub const fn uses_win11_quick_actions(self) -> bool {
        matches!(
            self,
            ContextTarget::File | ContextTarget::Folder | ContextTarget::Shortcut
        )
    }
}

/// Complete menu specification (optional Win11 quick-action bar + vertical item list).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextMenuModel {
    pub target: ContextTarget,
    pub quick_actions: Vec<QuickActionButton>,
    pub items: Vec<MenuItem>,
}

impl ContextMenuModel {
    pub fn new(target: ContextTarget, items: Vec<MenuItem>) -> Self {
        Self {
            target,
            quick_actions: Vec::new(),
            items,
        }
    }

    pub fn with_quick_actions(mut self, quick_actions: Vec<QuickActionButton>) -> Self {
        self.quick_actions = quick_actions;
        self
    }

    /// Standard shell context menu for a file, folder, or shortcut.
    pub fn for_shell_item(era: MenuEra, target: ContextTarget) -> Self {
        let is_shortcut = target == ContextTarget::Shortcut;
        let is_folder = target == ContextTarget::Folder;

        if era.is_win11() {
            let mut items = vec![
                MenuItem::action("Open", cmd_id::OPEN)
                    .with_icon(MenuIcon::Open)
                    .with_default_bold(true),
            ];
            if is_shortcut {
                items.push(
                    MenuItem::action("Open file location", cmd_id::OPEN_FILE_LOCATION)
                        .with_icon(MenuIcon::Folder),
                );
            } else if is_folder {
                items.push(
                    MenuItem::action("Open in Terminal", cmd_id::OPEN_IN_TERMINAL)
                        .with_icon(MenuIcon::Terminal),
                );
                items.push(
                    MenuItem::action("Pin to Quick access", cmd_id::PIN_TO_QUICK_ACCESS)
                        .with_icon(MenuIcon::Pin),
                );
            } else {
                items.push(
                    MenuItem::submenu(
                        "Open with",
                        vec![
                            MenuItem::action("Notepad", cmd_id::EDIT).with_icon(MenuIcon::Edit),
                            MenuItem::action("Choose another app", cmd_id::OPEN_WITH)
                                .with_icon(MenuIcon::Open),
                        ],
                    )
                    .with_icon(MenuIcon::Open),
                );
            }
            items.push(MenuItem::separator());
            items.push(
                MenuItem::action("Copy as path", cmd_id::COPY_AS_PATH)
                    .with_icon(MenuIcon::CopyPath)
                    .with_shortcut("Ctrl+Shift+C"),
            );
            items.push(
                MenuItem::action("Compress to ZIP file", cmd_id::COMPRESS_TO_ZIP)
                    .with_icon(MenuIcon::Compress),
            );
            items.push(
                MenuItem::action("Properties", cmd_id::PROPERTIES)
                    .with_icon(MenuIcon::Properties)
                    .with_shortcut("Alt+Enter"),
            );
            items.push(MenuItem::separator());
            items.push(MenuItem::show_more_options());

            let quick_actions = if target.uses_win11_quick_actions() {
                default_win11_quick_actions()
            } else {
                Vec::new()
            };

            return Self {
                target,
                quick_actions,
                items,
            };
        }

        // Win10 / Win7 / XP / Classic traditional vertical layout.
        let mut items = vec![
            MenuItem::action("Open", cmd_id::OPEN)
                .with_icon(MenuIcon::Open)
                .with_default_bold(true),
        ];
        if is_shortcut {
            items.push(
                MenuItem::action("Open file location", cmd_id::OPEN_FILE_LOCATION)
                    .with_icon(MenuIcon::Folder),
            );
        } else if !is_folder {
            items.push(
                MenuItem::submenu(
                    "Open with",
                    vec![
                        MenuItem::action("Notepad", cmd_id::EDIT).with_icon(MenuIcon::Edit),
                        MenuItem::action("Choose another app", cmd_id::OPEN_WITH)
                            .with_icon(MenuIcon::Open),
                    ],
                )
                .with_icon(MenuIcon::Open),
            );
        }
        items.push(MenuItem::separator());
        items.push(
            MenuItem::action("Cut", cmd_id::CUT)
                .with_icon(MenuIcon::Cut)
                .with_shortcut("Ctrl+X"),
        );
        items.push(
            MenuItem::action("Copy", cmd_id::COPY)
                .with_icon(MenuIcon::Copy)
                .with_shortcut("Ctrl+C"),
        );
        items.push(MenuItem::separator());
        items.push(
            MenuItem::action("Delete", cmd_id::DELETE)
                .with_icon(MenuIcon::Delete)
                .with_shortcut("Del"),
        );
        items.push(
            MenuItem::action("Rename", cmd_id::RENAME)
                .with_icon(MenuIcon::Rename)
                .with_shortcut("F2"),
        );
        items.push(MenuItem::separator());
        items.push(
            MenuItem::action("Properties", cmd_id::PROPERTIES)
                .with_icon(MenuIcon::Properties)
                .with_shortcut("Alt+Enter"),
        );

        Self {
            target,
            quick_actions: Vec::new(),
            items,
        }
    }

    /// Standard Desktop background context menu for the given era.
    pub fn for_desktop(era: MenuEra) -> Self {
        let mut items = vec![
            MenuItem::submenu(
                "View",
                vec![
                    MenuItem::action("Large icons", cmd_id::VIEW_LARGE).with_radio(false),
                    MenuItem::action("Medium icons", cmd_id::VIEW_MEDIUM).with_radio(true),
                    MenuItem::action("Small icons", cmd_id::VIEW_SMALL).with_radio(false),
                ],
            )
            .with_icon(MenuIcon::View),
            MenuItem::submenu(
                "Sort by",
                vec![
                    MenuItem::action("Name", cmd_id::SORT_NAME).with_radio(true),
                    MenuItem::action("Size", cmd_id::SORT_SIZE),
                    MenuItem::action("Item type", cmd_id::SORT_TYPE),
                    MenuItem::action("Date modified", cmd_id::SORT_DATE),
                ],
            )
            .with_icon(MenuIcon::Sort),
            MenuItem::action("Refresh", cmd_id::REFRESH)
                .with_icon(MenuIcon::Refresh)
                .with_shortcut("F5"),
            MenuItem::separator(),
            MenuItem::submenu(
                "New",
                vec![
                    MenuItem::action("Folder", cmd_id::NEW_FOLDER).with_icon(MenuIcon::NewFolder),
                    MenuItem::action("Shortcut", cmd_id::NEW_SHORTCUT).with_icon(MenuIcon::Open),
                    MenuItem::separator(),
                    MenuItem::action("Text Document", cmd_id::NEW_TEXT_DOC)
                        .with_icon(MenuIcon::Edit),
                ],
            )
            .with_icon(MenuIcon::NewFolder),
            MenuItem::separator(),
            MenuItem::action("Display settings", cmd_id::DISPLAY_SETTINGS)
                .with_icon(MenuIcon::Display),
            MenuItem::action("Personalize", cmd_id::PERSONALIZE).with_icon(MenuIcon::Personalize),
        ];

        if era.is_win11() {
            items.push(MenuItem::separator());
            items.push(
                MenuItem::action("Open in Terminal", cmd_id::OPEN_IN_TERMINAL)
                    .with_icon(MenuIcon::Terminal),
            );
            items.push(MenuItem::separator());
            items.push(MenuItem::show_more_options());
        }

        Self {
            target: ContextTarget::Desktop,
            quick_actions: Vec::new(),
            items,
        }
    }
}

/// System tray notification icon category for [`build_tray_icon_context_menu`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TrayIconKind {
    Clock,
    Volume,
    Network,
}

/// Strict target-aware hit-test classification for right-click context menus.
///
/// Only interactive shell and control surfaces may spawn a context menu.
/// Non-interactive chrome, blank dialog margins, or dead canvas regions map to
/// [`ContextMenuTarget::None`], which suppresses any popup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContextMenuTarget {
    None,
    DesktopEmpty,
    DesktopIcon { label: String, is_system: bool },
    TaskbarEmpty,
    StartButton,
    WindowTitleBar { can_restore: bool, can_maximize: bool },
    EditControl {
        has_selection: bool,
        can_undo: bool,
        has_clipboard: bool,
    },
    ExplorerBackground,
    ExplorerItem { name: String, is_dir: bool },
    TrayIcon(TrayIconKind),
}

/// Windows edition selector for canonical context menu builders.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MenuEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl MenuEdition {
    pub const ALL: [MenuEdition; 12] = [
        Self::Win31,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXp,
        Self::WinVista,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    pub const fn from_edition_id(edition_id: u32) -> Self {
        match edition_id {
            0 | 31 | 0x0310 => Self::Win31,
            1 | 95 | 0x0400 => Self::Win95,
            2 | 98 | 0x0410 => Self::Win98,
            3 | 0x0490 => Self::WinMe,
            4 | 40 | 0x0404 => Self::WinNt4,
            5 | 2000 | 0x0500 => Self::Win2000,
            6 | 0x0501 => Self::WinXp,
            7 | 0x0600 => Self::WinVista,
            8 | 0x0601 => Self::Win7,
            9 | 81 | 0x0602 | 0x0603 => Self::Win81,
            10 | 0x0a00 => Self::Win10,
            11 | 0x0b00 => Self::Win11,
            _ => Self::Win11,
        }
    }

    pub const fn era(self) -> MenuEra {
        match self {
            Self::Win31 | Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000 => {
                MenuEra::Classic
            }
            Self::WinXp => MenuEra::Xp,
            Self::WinVista | Self::Win7 => MenuEra::Win7,
            Self::Win81 => MenuEra::Win81Metro,
            Self::Win10 => MenuEra::Win10Light,
            Self::Win11 => MenuEra::Win11Light,
        }
    }

    pub const fn is_classic_9x_xp(self) -> bool {
        matches!(
            self,
            Self::Win31
                | Self::Win95
                | Self::Win98
                | Self::WinMe
                | Self::WinNt4
                | Self::Win2000
                | Self::WinXp
        )
    }

    pub const fn has_nt_task_manager_on_taskbar(self) -> bool {
        matches!(self, Self::WinNt4 | Self::Win2000 | Self::WinXp)
    }

    pub const fn is_winx_era(self) -> bool {
        matches!(self, Self::Win81 | Self::Win10 | Self::Win11)
    }
}

/// Maps a canonical sequential (`0..=11`), shorthand decimal, or hex Windows
/// edition ID to its [`MenuEra`].
pub const fn era_for_edition_id(edition_id: u32) -> MenuEra {
    MenuEdition::from_edition_id(edition_id).era()
}

fn build_taskbar_empty_model(edition: MenuEdition) -> ContextMenuModel {
    let items = match edition {
        MenuEdition::Win11 => vec![
            MenuItem::action("Task Manager", cmd_id::TASK_MANAGER).with_icon(MenuIcon::Settings),
            MenuItem::action("Taskbar settings", cmd_id::TASKBAR_SETTINGS)
                .with_icon(MenuIcon::Settings),
        ],
        MenuEdition::Win10 => vec![
            MenuItem::submenu(
                "Toolbars",
                vec![
                    MenuItem::action("Address", cmd_id::TOOLBAR_ADDRESS),
                    MenuItem::action("Links", cmd_id::TOOLBAR_LINKS),
                    MenuItem::action("Desktop", cmd_id::TOOLBAR_DESKTOP),
                    MenuItem::separator(),
                    MenuItem::action("New toolbar...", cmd_id::TOOLBAR_NEW),
                ],
            ),
            MenuItem::submenu(
                "Search",
                vec![
                    MenuItem::action("Hidden", cmd_id::SEARCH_HIDDEN).with_radio(false),
                    MenuItem::action("Show search icon", cmd_id::SEARCH_ICON).with_radio(true),
                    MenuItem::action("Show search box", cmd_id::SEARCH_BOX).with_radio(false),
                ],
            ),
            MenuItem::action("Show Task View button", cmd_id::SHOW_TASK_VIEW).with_checked(true),
            MenuItem::separator(),
            MenuItem::action("Cascade windows", cmd_id::CASCADE_WINDOWS),
            MenuItem::action("Show windows stacked", cmd_id::SHOW_WINDOWS_STACKED),
            MenuItem::action("Show windows side by side", cmd_id::SHOW_WINDOWS_SIDE_BY_SIDE),
            MenuItem::action("Show the desktop", cmd_id::SHOW_DESKTOP),
            MenuItem::separator(),
            MenuItem::action("Task Manager", cmd_id::TASK_MANAGER),
            MenuItem::separator(),
            MenuItem::action("Lock the taskbar", cmd_id::LOCK_TASKBAR).with_checked(true),
            MenuItem::action("Taskbar settings", cmd_id::TASKBAR_SETTINGS)
                .with_icon(MenuIcon::Settings),
        ],
        MenuEdition::WinVista | MenuEdition::Win7 | MenuEdition::Win81 => vec![
            MenuItem::submenu(
                "Toolbars",
                vec![
                    MenuItem::action("Address", cmd_id::TOOLBAR_ADDRESS),
                    MenuItem::action("Links", cmd_id::TOOLBAR_LINKS),
                    MenuItem::action("Desktop", cmd_id::TOOLBAR_DESKTOP),
                    MenuItem::separator(),
                    MenuItem::action("New toolbar...", cmd_id::TOOLBAR_NEW),
                ],
            ),
            MenuItem::separator(),
            MenuItem::action("Cascade windows", cmd_id::CASCADE_WINDOWS),
            MenuItem::action("Show windows stacked", cmd_id::SHOW_WINDOWS_STACKED),
            MenuItem::action("Show windows side by side", cmd_id::SHOW_WINDOWS_SIDE_BY_SIDE),
            MenuItem::action("Show the desktop", cmd_id::SHOW_DESKTOP),
            MenuItem::separator(),
            MenuItem::action("Start Task Manager", cmd_id::TASK_MANAGER),
            MenuItem::separator(),
            MenuItem::action("Lock the taskbar", cmd_id::LOCK_TASKBAR).with_checked(true),
            MenuItem::action("Properties", cmd_id::PROPERTIES),
        ],
        _ => {
            let mut items = vec![
                MenuItem::submenu(
                    "Toolbars",
                    vec![
                        MenuItem::action("Address", cmd_id::TOOLBAR_ADDRESS),
                        MenuItem::action("Links", cmd_id::TOOLBAR_LINKS),
                        MenuItem::action("Desktop", cmd_id::TOOLBAR_DESKTOP),
                        MenuItem::action("Quick Launch", cmd_id::TOOLBAR_QUICK_LAUNCH)
                            .with_checked(true),
                        MenuItem::separator(),
                        MenuItem::action("New Toolbar...", cmd_id::TOOLBAR_NEW),
                    ],
                ),
                MenuItem::separator(),
                MenuItem::action("Cascade Windows", cmd_id::CASCADE_WINDOWS),
                MenuItem::action("Tile Windows Horizontally", cmd_id::TILE_HORIZONTAL),
                MenuItem::action("Tile Windows Vertically", cmd_id::TILE_VERTICAL),
                MenuItem::action("Show the Desktop", cmd_id::SHOW_DESKTOP),
            ];
            if edition.has_nt_task_manager_on_taskbar() {
                items.push(MenuItem::separator());
                items.push(MenuItem::action("Task Manager", cmd_id::TASK_MANAGER));
            }
            items.push(MenuItem::separator());
            if edition == MenuEdition::WinXp {
                items.push(
                    MenuItem::action("Lock the Taskbar", cmd_id::LOCK_TASKBAR).with_checked(true),
                );
            }
            items.push(MenuItem::action("Properties", cmd_id::PROPERTIES));
            items
        }
    };

    ContextMenuModel::new(ContextTarget::Custom, items)
}

fn build_start_button_model(edition: MenuEdition) -> ContextMenuModel {
    let items = if edition.is_winx_era() {
        let apps_label = if edition == MenuEdition::Win11 {
            "Installed apps"
        } else {
            "Apps and Features"
        };
        let shell_label = if edition == MenuEdition::Win11 {
            "Terminal"
        } else {
            "Command Prompt"
        };
        vec![
            MenuItem::action(apps_label, cmd_id::WINX_INSTALLED_APPS),
            MenuItem::action("Power Options", cmd_id::WINX_POWER_OPTIONS),
            MenuItem::action("Event Viewer", cmd_id::WINX_EVENT_VIEWER),
            MenuItem::action("System", cmd_id::WINX_SYSTEM),
            MenuItem::action("Device Manager", cmd_id::WINX_DEVICE_MANAGER),
            MenuItem::action("Network Connections", cmd_id::WINX_NETWORK_CONNECTIONS),
            MenuItem::action("Disk Management", cmd_id::WINX_DISK_MANAGEMENT),
            MenuItem::action("Computer Management", cmd_id::WINX_COMPUTER_MANAGEMENT),
            MenuItem::action(shell_label, cmd_id::WINX_TERMINAL).with_icon(MenuIcon::Terminal),
            MenuItem::separator(),
            MenuItem::action("Task Manager", cmd_id::TASK_MANAGER),
            MenuItem::action("Settings", cmd_id::WINX_SETTINGS).with_icon(MenuIcon::Settings),
            MenuItem::action("File Explorer", cmd_id::WINX_FILE_EXPLORER)
                .with_icon(MenuIcon::Folder),
            MenuItem::action("Search", cmd_id::WINX_SEARCH),
            MenuItem::action("Run", cmd_id::WINX_RUN),
            MenuItem::separator(),
            MenuItem::submenu(
                "Shut down or sign out",
                vec![
                    MenuItem::action("Sign out", cmd_id::WINX_SIGN_OUT),
                    MenuItem::action("Sleep", cmd_id::WINX_SLEEP),
                    MenuItem::action("Shut down", cmd_id::WINX_SHUT_DOWN),
                    MenuItem::action("Restart", cmd_id::WINX_RESTART),
                ],
            ),
            MenuItem::action("Desktop", cmd_id::WINX_DESKTOP),
        ]
    } else if matches!(edition, MenuEdition::WinVista | MenuEdition::Win7) {
        vec![
            MenuItem::action("Properties", cmd_id::PROPERTIES),
            MenuItem::action("Open Windows Explorer", cmd_id::START_OPEN_EXPLORER)
                .with_icon(MenuIcon::Folder),
        ]
    } else {
        vec![
            MenuItem::action("Open", cmd_id::OPEN).with_default_bold(true),
            MenuItem::action("Explore", cmd_id::START_EXPLORE),
            MenuItem::action("Search...", cmd_id::START_SEARCH),
            MenuItem::separator(),
            MenuItem::action("Properties", cmd_id::PROPERTIES),
        ]
    };

    ContextMenuModel::new(ContextTarget::Custom, items)
}

fn build_window_titlebar_model(can_restore: bool, can_maximize: bool) -> ContextMenuModel {
    let items = vec![
        MenuItem::action("Restore", cmd_id::SYS_RESTORE).with_enabled(can_restore),
        MenuItem::action("Move", cmd_id::SYS_MOVE).with_enabled(!can_restore),
        MenuItem::action("Size", cmd_id::SYS_SIZE).with_enabled(!can_restore),
        MenuItem::action("Minimize", cmd_id::SYS_MINIMIZE),
        MenuItem::action("Maximize", cmd_id::SYS_MAXIMIZE).with_enabled(can_maximize),
        MenuItem::separator(),
        MenuItem::action("Close", cmd_id::SYS_CLOSE).with_shortcut("Alt+F4"),
    ];
    ContextMenuModel::new(ContextTarget::Custom, items)
}

fn build_edit_control_model(
    has_selection: bool,
    can_undo: bool,
    has_clipboard: bool,
) -> ContextMenuModel {
    let items = vec![
        MenuItem::action("Undo", cmd_id::EDIT_UNDO)
            .with_shortcut("Ctrl+Z")
            .with_enabled(can_undo),
        MenuItem::separator(),
        MenuItem::action("Cut", cmd_id::CUT)
            .with_icon(MenuIcon::Cut)
            .with_shortcut("Ctrl+X")
            .with_enabled(has_selection),
        MenuItem::action("Copy", cmd_id::COPY)
            .with_icon(MenuIcon::Copy)
            .with_shortcut("Ctrl+C")
            .with_enabled(has_selection),
        MenuItem::action("Paste", cmd_id::PASTE)
            .with_icon(MenuIcon::Paste)
            .with_shortcut("Ctrl+V")
            .with_enabled(has_clipboard),
        MenuItem::action("Delete", cmd_id::DELETE)
            .with_icon(MenuIcon::Delete)
            .with_shortcut("Del")
            .with_enabled(has_selection),
        MenuItem::separator(),
        MenuItem::action("Select All", cmd_id::EDIT_SELECT_ALL).with_shortcut("Ctrl+A"),
    ];
    ContextMenuModel::new(ContextTarget::Custom, items)
}

fn build_desktop_empty_model(edition: MenuEdition) -> ContextMenuModel {
    if edition.is_classic_9x_xp() {
        let items = vec![
            MenuItem::submenu(
                "Arrange Icons By",
                vec![
                    MenuItem::action("Name", cmd_id::SORT_NAME).with_radio(true),
                    MenuItem::action("Size", cmd_id::SORT_SIZE),
                    MenuItem::action("Type", cmd_id::SORT_TYPE),
                    MenuItem::action("Modified", cmd_id::SORT_DATE),
                ],
            ),
            MenuItem::action("Refresh", cmd_id::REFRESH).with_shortcut("F5"),
            MenuItem::separator(),
            MenuItem::action("Paste", cmd_id::PASTE).with_enabled(false),
            MenuItem::action("Paste Shortcut", cmd_id::PASTE_SHORTCUT).with_enabled(false),
            MenuItem::separator(),
            MenuItem::submenu(
                "New",
                vec![
                    MenuItem::action("Folder", cmd_id::NEW_FOLDER).with_icon(MenuIcon::NewFolder),
                    MenuItem::action("Shortcut", cmd_id::NEW_SHORTCUT).with_icon(MenuIcon::Open),
                    MenuItem::separator(),
                    MenuItem::action("Text Document", cmd_id::NEW_TEXT_DOC)
                        .with_icon(MenuIcon::Edit),
                ],
            ),
            MenuItem::separator(),
            MenuItem::action("Properties", cmd_id::PROPERTIES).with_icon(MenuIcon::Properties),
        ];
        return ContextMenuModel::new(ContextTarget::Desktop, items);
    }

    if matches!(
        edition,
        MenuEdition::WinVista | MenuEdition::Win7 | MenuEdition::Win81
    ) {
        let mut items = vec![
            MenuItem::submenu(
                "View",
                vec![
                    MenuItem::action("Large icons", cmd_id::VIEW_LARGE).with_radio(false),
                    MenuItem::action("Medium icons", cmd_id::VIEW_MEDIUM).with_radio(true),
                    MenuItem::action("Small icons", cmd_id::VIEW_SMALL).with_radio(false),
                ],
            )
            .with_icon(MenuIcon::View),
            MenuItem::submenu(
                "Sort by",
                vec![
                    MenuItem::action("Name", cmd_id::SORT_NAME).with_radio(true),
                    MenuItem::action("Size", cmd_id::SORT_SIZE),
                    MenuItem::action("Item type", cmd_id::SORT_TYPE),
                    MenuItem::action("Date modified", cmd_id::SORT_DATE),
                ],
            )
            .with_icon(MenuIcon::Sort),
            MenuItem::action("Refresh", cmd_id::REFRESH)
                .with_icon(MenuIcon::Refresh)
                .with_shortcut("F5"),
            MenuItem::separator(),
            MenuItem::action("Paste", cmd_id::PASTE)
                .with_icon(MenuIcon::Paste)
                .with_enabled(false),
            MenuItem::separator(),
            MenuItem::submenu(
                "New",
                vec![
                    MenuItem::action("Folder", cmd_id::NEW_FOLDER).with_icon(MenuIcon::NewFolder),
                    MenuItem::action("Shortcut", cmd_id::NEW_SHORTCUT).with_icon(MenuIcon::Open),
                    MenuItem::separator(),
                    MenuItem::action("Text Document", cmd_id::NEW_TEXT_DOC)
                        .with_icon(MenuIcon::Edit),
                ],
            )
            .with_icon(MenuIcon::NewFolder),
            MenuItem::separator(),
        ];
        if edition != MenuEdition::WinVista {
            items.push(
                MenuItem::action("Screen resolution", cmd_id::SCREEN_RESOLUTION)
                    .with_icon(MenuIcon::Display),
            );
        }
        items.push(
            MenuItem::action("Personalize", cmd_id::PERSONALIZE).with_icon(MenuIcon::Personalize),
        );
        return ContextMenuModel::new(ContextTarget::Desktop, items);
    }

    ContextMenuModel::for_desktop(edition.era())
}

fn build_desktop_icon_model(
    edition: MenuEdition,
    label: &str,
    is_system: bool,
) -> ContextMenuModel {
    let era = edition.era();
    if !is_system {
        return ContextMenuModel::for_shell_item(era, ContextTarget::Shortcut);
    }

    let is_recycle_bin = label.eq_ignore_ascii_case("Recycle Bin");
    let mut items = vec![
        MenuItem::action("Open", cmd_id::OPEN)
            .with_icon(MenuIcon::Open)
            .with_default_bold(true),
    ];

    if is_recycle_bin {
        items.push(
            MenuItem::action("Empty Recycle Bin", cmd_id::EMPTY_RECYCLE_BIN)
                .with_icon(MenuIcon::Delete),
        );
    } else {
        items.push(
            MenuItem::action("Manage", cmd_id::MANAGE_COMPUTER).with_icon(MenuIcon::Settings),
        );
    }

    items.push(MenuItem::separator());
    if !is_recycle_bin {
        items.push(
            MenuItem::action("Create shortcut", cmd_id::CREATE_SHORTCUT)
                .with_icon(MenuIcon::Open),
        );
    }
    items.push(
        MenuItem::action("Rename", cmd_id::RENAME)
            .with_icon(MenuIcon::Rename)
            .with_shortcut("F2"),
    );
    items.push(MenuItem::separator());
    items.push(
        MenuItem::action("Properties", cmd_id::PROPERTIES)
            .with_icon(MenuIcon::Properties)
            .with_shortcut("Alt+Enter"),
    );

    if edition == MenuEdition::Win11 {
        items.push(MenuItem::separator());
        items.push(MenuItem::show_more_options());
    }

    ContextMenuModel::new(ContextTarget::Shortcut, items)
}

fn build_explorer_background_model(edition: MenuEdition) -> ContextMenuModel {
    let view_sub = if edition.is_classic_9x_xp() {
        MenuItem::submenu(
            "View",
            vec![
                MenuItem::action("Large Icons", cmd_id::VIEW_LARGE).with_radio(true),
                MenuItem::action("Small Icons", cmd_id::VIEW_SMALL),
                MenuItem::action("List", cmd_id::VIEW_LIST),
                MenuItem::action("Details", cmd_id::VIEW_DETAILS),
            ],
        )
        .with_icon(MenuIcon::View)
    } else {
        MenuItem::submenu(
            "View",
            vec![
                MenuItem::action("Large icons", cmd_id::VIEW_LARGE),
                MenuItem::action("Medium icons", cmd_id::VIEW_MEDIUM).with_radio(true),
                MenuItem::action("Small icons", cmd_id::VIEW_SMALL),
                MenuItem::action("List", cmd_id::VIEW_LIST),
                MenuItem::action("Details", cmd_id::VIEW_DETAILS),
            ],
        )
        .with_icon(MenuIcon::View)
    };

    let sort_label = if edition.is_classic_9x_xp() {
        "Arrange Icons By"
    } else {
        "Sort by"
    };
    let sort_sub = MenuItem::submenu(
        sort_label,
        vec![
            MenuItem::action("Name", cmd_id::SORT_NAME).with_radio(true),
            MenuItem::action("Date modified", cmd_id::SORT_DATE),
            MenuItem::action("Type", cmd_id::SORT_TYPE),
            MenuItem::action("Size", cmd_id::SORT_SIZE),
        ],
    )
    .with_icon(MenuIcon::Sort);

    let mut items = vec![
        view_sub,
        sort_sub,
        MenuItem::action("Refresh", cmd_id::REFRESH)
            .with_icon(MenuIcon::Refresh)
            .with_shortcut("F5"),
        MenuItem::separator(),
    ];

    if edition != MenuEdition::Win11 {
        items.push(
            MenuItem::action("Paste", cmd_id::PASTE)
                .with_icon(MenuIcon::Paste)
                .with_shortcut("Ctrl+V"),
        );
        items.push(MenuItem::separator());
    }

    items.push(
        MenuItem::submenu(
            "New",
            vec![
                MenuItem::action("Folder", cmd_id::NEW_FOLDER).with_icon(MenuIcon::NewFolder),
                MenuItem::action("Shortcut", cmd_id::NEW_SHORTCUT).with_icon(MenuIcon::Open),
                MenuItem::separator(),
                MenuItem::action("Text Document", cmd_id::NEW_TEXT_DOC)
                    .with_icon(MenuIcon::Edit),
            ],
        )
        .with_icon(MenuIcon::NewFolder),
    );
    items.push(MenuItem::separator());

    if edition == MenuEdition::Win11 {
        items.push(
            MenuItem::action("Open in Terminal", cmd_id::OPEN_IN_TERMINAL)
                .with_icon(MenuIcon::Terminal),
        );
    }
    items.push(
        MenuItem::action("Properties", cmd_id::PROPERTIES)
            .with_icon(MenuIcon::Properties)
            .with_shortcut("Alt+Enter"),
    );
    if edition == MenuEdition::Win11 {
        items.push(MenuItem::separator());
        items.push(MenuItem::show_more_options());
    }

    ContextMenuModel::new(ContextTarget::FolderBackground, items)
}

/// Builds and opens an edition-authentic context menu for `target`, clamped
/// inside `(work_w, work_h)`.
///
/// Returns `None` for [`ContextMenuTarget::None`] so non-interactive chrome,
/// blank margins, and dead canvas regions never open a spurious menu.
pub fn build_context_menu_for_target(
    edition_id: u32,
    target: &ContextMenuTarget,
    anchor_x: i32,
    anchor_y: i32,
    work_w: i32,
    work_h: i32,
) -> Option<ContextMenuState> {
    let edition = MenuEdition::from_edition_id(edition_id);
    let era = edition.era();

    let model = match target {
        ContextMenuTarget::None => return None,
        ContextMenuTarget::DesktopEmpty => build_desktop_empty_model(edition),
        ContextMenuTarget::DesktopIcon { label, is_system } => {
            build_desktop_icon_model(edition, label, *is_system)
        }
        ContextMenuTarget::TaskbarEmpty => build_taskbar_empty_model(edition),
        ContextMenuTarget::StartButton => build_start_button_model(edition),
        ContextMenuTarget::WindowTitleBar {
            can_restore,
            can_maximize,
        } => build_window_titlebar_model(*can_restore, *can_maximize),
        ContextMenuTarget::EditControl {
            has_selection,
            can_undo,
            has_clipboard,
        } => build_edit_control_model(*has_selection, *can_undo, *has_clipboard),
        ContextMenuTarget::ExplorerBackground => build_explorer_background_model(edition),
        ContextMenuTarget::ExplorerItem { name: _, is_dir } => {
            let shell_target = if *is_dir {
                ContextTarget::Folder
            } else {
                ContextTarget::File
            };
            ContextMenuModel::for_shell_item(era, shell_target)
        }
        ContextMenuTarget::TrayIcon(kind) => build_tray_icon_context_menu(edition, *kind),
    };

    let mut state = ContextMenuState::new(era, model);
    state.open_at(anchor_x, anchor_y, work_w, work_h);
    Some(state)
}

/// Builds the canonical Win32 window system menu (`SC_RESTORE`, `SC_MOVE`, `SC_SIZE`,
/// `SC_MINIMIZE`, `SC_MAXIMIZE`, separator, `SC_CLOSE` with `Alt+F4`) with authentic
/// enabled/disabled states and `&` mnemonics.
pub fn build_system_menu(
    _edition: MenuEdition,
    maximized: bool,
    minimized: bool,
    resizable: bool,
) -> ContextMenuModel {
    let can_restore = maximized || minimized;
    let can_move = !maximized && !minimized;
    let can_size = resizable && !maximized && !minimized;
    let can_minimize = !minimized;
    let can_maximize = resizable && !maximized;

    let items = vec![
        MenuItem::action("&Restore", cmd_id::SYS_RESTORE).with_enabled(can_restore),
        MenuItem::action("&Move", cmd_id::SYS_MOVE).with_enabled(can_move),
        MenuItem::action("&Size", cmd_id::SYS_SIZE).with_enabled(can_size),
        MenuItem::action("Mi&nimize", cmd_id::SYS_MINIMIZE).with_enabled(can_minimize),
        MenuItem::action("Ma&ximize", cmd_id::SYS_MAXIMIZE).with_enabled(can_maximize),
        MenuItem::separator(),
        MenuItem::action("&Close", cmd_id::SYS_CLOSE)
            .with_shortcut("Alt+F4")
            .with_default_bold(true),
    ];
    ContextMenuModel::new(ContextTarget::Custom, items)
}

/// Builds the canonical Windows desktop background context menu for `edition`,
/// with authentic View, Sort by / Arrange Icons, Refresh, Paste (`can_paste`),
/// New submenu, and Properties / Personalize / Display settings entries.
pub fn build_desktop_context_menu(edition: MenuEdition, can_paste: bool) -> ContextMenuModel {
    let view_submenu = MenuItem::submenu(
        "&View",
        vec![
            MenuItem::action("Lar&ge icons", cmd_id::VIEW_LARGE).with_radio(false),
            MenuItem::action("&Medium icons", cmd_id::VIEW_MEDIUM).with_radio(true),
            MenuItem::action("S&mall icons", cmd_id::VIEW_SMALL).with_radio(false),
        ],
    )
    .with_icon(MenuIcon::View);

    let sort_label = if edition.is_classic_9x_xp() {
        "Arrange &Icons By"
    } else {
        "&Sort by"
    };
    let sort_submenu = MenuItem::submenu(
        sort_label,
        vec![
            MenuItem::action("&Name", cmd_id::SORT_NAME).with_radio(true),
            MenuItem::action("&Size", cmd_id::SORT_SIZE),
            MenuItem::action("Item &type", cmd_id::SORT_TYPE),
            MenuItem::action("Date &modified", cmd_id::SORT_DATE),
        ],
    )
    .with_icon(MenuIcon::Sort);

    let new_submenu = MenuItem::submenu(
        "Ne&w",
        vec![
            MenuItem::action("&Folder", cmd_id::NEW_FOLDER).with_icon(MenuIcon::NewFolder),
            MenuItem::action("&Shortcut", cmd_id::NEW_SHORTCUT).with_icon(MenuIcon::Open),
            MenuItem::separator(),
            MenuItem::action("&Text Document", cmd_id::NEW_TEXT_DOC).with_icon(MenuIcon::Edit),
        ],
    )
    .with_icon(MenuIcon::NewFolder);

    let mut items = Vec::new();
    if !edition.is_classic_9x_xp() {
        items.push(view_submenu);
    }
    items.push(sort_submenu);
    items.push(
        MenuItem::action("R&efresh", cmd_id::REFRESH)
            .with_icon(MenuIcon::Refresh)
            .with_shortcut("F5"),
    );
    items.push(MenuItem::separator());
    items.push(
        MenuItem::action("&Paste", cmd_id::PASTE)
            .with_icon(MenuIcon::Paste)
            .with_shortcut("Ctrl+V")
            .with_enabled(can_paste),
    );
    if edition.is_classic_9x_xp() {
        items.push(
            MenuItem::action("Paste &Shortcut", cmd_id::PASTE_SHORTCUT).with_enabled(can_paste),
        );
    }
    items.push(MenuItem::separator());
    items.push(new_submenu);
    items.push(MenuItem::separator());

    match edition {
        MenuEdition::Win31
        | MenuEdition::Win95
        | MenuEdition::Win98
        | MenuEdition::WinMe
        | MenuEdition::WinNt4
        | MenuEdition::Win2000
        | MenuEdition::WinXp => {
            items.push(
                MenuItem::action("P&roperties", cmd_id::PROPERTIES)
                    .with_icon(MenuIcon::Properties),
            );
        }
        MenuEdition::WinVista => {
            items.push(
                MenuItem::action("Personal&ize", cmd_id::PERSONALIZE)
                    .with_icon(MenuIcon::Personalize),
            );
        }
        MenuEdition::Win7 | MenuEdition::Win81 => {
            items.push(
                MenuItem::action("Screen &resolution", cmd_id::SCREEN_RESOLUTION)
                    .with_icon(MenuIcon::Display),
            );
            items.push(
                MenuItem::action("Personal&ize", cmd_id::PERSONALIZE)
                    .with_icon(MenuIcon::Personalize),
            );
        }
        MenuEdition::Win10 => {
            items.push(
                MenuItem::action("&Display settings", cmd_id::DISPLAY_SETTINGS)
                    .with_icon(MenuIcon::Display),
            );
            items.push(
                MenuItem::action("Personal&ize", cmd_id::PERSONALIZE)
                    .with_icon(MenuIcon::Personalize),
            );
        }
        MenuEdition::Win11 => {
            items.push(
                MenuItem::action("Open in &Terminal", cmd_id::OPEN_IN_TERMINAL)
                    .with_icon(MenuIcon::Terminal),
            );
            items.push(MenuItem::separator());
            items.push(
                MenuItem::action("&Display settings", cmd_id::DISPLAY_SETTINGS)
                    .with_icon(MenuIcon::Display),
            );
            items.push(
                MenuItem::action("Personal&ize", cmd_id::PERSONALIZE)
                    .with_icon(MenuIcon::Personalize),
            );
            items.push(MenuItem::separator());
            items.push(MenuItem::show_more_options());
        }
    }

    ContextMenuModel::new(ContextTarget::Desktop, items)
}

/// Builds the canonical Windows taskbar context menu for `edition` and `taskbar_locked`.
pub fn build_taskbar_context_menu(edition: MenuEdition, taskbar_locked: bool) -> ContextMenuModel {
    let toolbars_sub = MenuItem::submenu(
        "&Toolbars",
        vec![
            MenuItem::action("&Address", cmd_id::TOOLBAR_ADDRESS),
            MenuItem::action("&Links", cmd_id::TOOLBAR_LINKS),
            MenuItem::action("&Desktop", cmd_id::TOOLBAR_DESKTOP),
            MenuItem::separator(),
            MenuItem::action("&New toolbar...", cmd_id::TOOLBAR_NEW),
        ],
    );

    let items = if edition.is_classic_9x_xp() {
        let mut v = vec![
            toolbars_sub,
            MenuItem::separator(),
            MenuItem::action("&Cascade Windows", cmd_id::CASCADE_WINDOWS),
            MenuItem::action("Tile Windows &Horizontally", cmd_id::TILE_HORIZONTAL),
            MenuItem::action("Tile Windows V&ertically", cmd_id::TILE_VERTICAL),
            MenuItem::action("&Minimize All Windows", cmd_id::MINIMIZE_ALL),
            MenuItem::separator(),
            MenuItem::action("Task &Manager", cmd_id::TASK_MANAGER),
            MenuItem::separator(),
            MenuItem::action("&Lock the Taskbar", cmd_id::LOCK_TASKBAR)
                .with_checked(taskbar_locked),
            MenuItem::action("P&roperties", cmd_id::PROPERTIES),
        ];
        if matches!(
            edition,
            MenuEdition::Win31 | MenuEdition::Win95 | MenuEdition::Win98 | MenuEdition::WinMe
        ) {
            // Classic 9x used Show the Desktop alongside Minimize All.
            v[5] = MenuItem::action("&Minimize All Windows", cmd_id::MINIMIZE_ALL);
        }
        v
    } else if matches!(edition, MenuEdition::Win10 | MenuEdition::Win11) {
        vec![
            toolbars_sub,
            MenuItem::separator(),
            MenuItem::action("&Cascade windows", cmd_id::CASCADE_WINDOWS),
            MenuItem::action("Show windows s&tacked", cmd_id::SHOW_WINDOWS_STACKED),
            MenuItem::action("Show windows &side by side", cmd_id::SHOW_WINDOWS_SIDE_BY_SIDE),
            MenuItem::action("&Show the desktop", cmd_id::SHOW_DESKTOP),
            MenuItem::separator(),
            MenuItem::action("Task &Manager", cmd_id::TASK_MANAGER)
                .with_icon(MenuIcon::Settings),
            MenuItem::separator(),
            MenuItem::action("&Lock the taskbar", cmd_id::LOCK_TASKBAR)
                .with_checked(taskbar_locked),
            MenuItem::action("&Taskbar settings", cmd_id::TASKBAR_SETTINGS)
                .with_icon(MenuIcon::Settings),
        ]
    } else {
        vec![
            toolbars_sub,
            MenuItem::separator(),
            MenuItem::action("&Cascade windows", cmd_id::CASCADE_WINDOWS),
            MenuItem::action("Show windows s&tacked", cmd_id::SHOW_WINDOWS_STACKED),
            MenuItem::action("Show windows &side by side", cmd_id::SHOW_WINDOWS_SIDE_BY_SIDE),
            MenuItem::action("&Show the desktop", cmd_id::SHOW_DESKTOP),
            MenuItem::separator(),
            MenuItem::action("Start Task &Manager", cmd_id::TASK_MANAGER),
            MenuItem::separator(),
            MenuItem::action("&Lock the taskbar", cmd_id::LOCK_TASKBAR)
                .with_checked(taskbar_locked),
            MenuItem::action("P&roperties", cmd_id::PROPERTIES),
        ]
    };

    ContextMenuModel::new(ContextTarget::Custom, items)
}

/// Builds the canonical Start button context menu:
/// - Classic / XP / Vista / Win7: Open, Explore, Search/Find, Separator, Properties
/// - Win8.1 / Win10 / Win11: Win+X Power User menu with Apps and Features, Task Manager,
///   Terminal / PowerShell, File Explorer, Search, Run, Shut down or sign out submenu, Desktop.
pub fn build_start_button_context_menu(edition: MenuEdition) -> ContextMenuModel {
    let items = if edition.is_winx_era() {
        let apps_label = if edition == MenuEdition::Win11 {
            "Installed &apps"
        } else {
            "&Apps and Features"
        };
        let shell_label = if edition == MenuEdition::Win11 {
            "&Terminal"
        } else {
            "Windows &PowerShell"
        };
        vec![
            MenuItem::action(apps_label, cmd_id::WINX_INSTALLED_APPS),
            MenuItem::action("&Power Options", cmd_id::WINX_POWER_OPTIONS),
            MenuItem::action("Event &Viewer", cmd_id::WINX_EVENT_VIEWER),
            MenuItem::action("S&ystem", cmd_id::WINX_SYSTEM),
            MenuItem::action("Device &Manager", cmd_id::WINX_DEVICE_MANAGER),
            MenuItem::action("Net&work Connections", cmd_id::WINX_NETWORK_CONNECTIONS),
            MenuItem::action("Dis&k Management", cmd_id::WINX_DISK_MANAGEMENT),
            MenuItem::action("Computer Mana&gement", cmd_id::WINX_COMPUTER_MANAGEMENT),
            MenuItem::action(shell_label, cmd_id::WINX_TERMINAL).with_icon(MenuIcon::Terminal),
            MenuItem::separator(),
            MenuItem::action("&Task Manager", cmd_id::TASK_MANAGER),
            MenuItem::action("Setti&ngs", cmd_id::WINX_SETTINGS).with_icon(MenuIcon::Settings),
            MenuItem::action("File &Explorer", cmd_id::WINX_FILE_EXPLORER)
                .with_icon(MenuIcon::Folder),
            MenuItem::action("&Search", cmd_id::WINX_SEARCH),
            MenuItem::action("&Run", cmd_id::WINX_RUN),
            MenuItem::separator(),
            MenuItem::submenu(
                "&Shut down or sign out",
                vec![
                    MenuItem::action("&Sign out", cmd_id::WINX_SIGN_OUT),
                    MenuItem::action("S&leep", cmd_id::WINX_SLEEP),
                    MenuItem::action("Sh&ut down", cmd_id::WINX_SHUT_DOWN),
                    MenuItem::action("&Restart", cmd_id::WINX_RESTART),
                ],
            ),
            MenuItem::action("&Desktop", cmd_id::WINX_DESKTOP),
        ]
    } else {
        let search_label = if matches!(
            edition,
            MenuEdition::Win31 | MenuEdition::Win95 | MenuEdition::Win98 | MenuEdition::WinNt4
        ) {
            "&Find..."
        } else {
            "&Search..."
        };
        vec![
            MenuItem::action("&Open", cmd_id::OPEN).with_default_bold(true),
            MenuItem::action("&Explore", cmd_id::START_EXPLORE).with_icon(MenuIcon::Folder),
            MenuItem::action(search_label, cmd_id::START_SEARCH),
            MenuItem::separator(),
            MenuItem::action("P&roperties", cmd_id::PROPERTIES).with_icon(MenuIcon::Properties),
        ]
    };

    ContextMenuModel::new(ContextTarget::Custom, items)
}

/// Builds the canonical File Explorer item context menu for a file or directory.
pub fn build_explorer_item_context_menu(
    edition: MenuEdition,
    is_dir: bool,
    can_paste: bool,
) -> ContextMenuModel {
    let target = if is_dir {
        ContextTarget::Folder
    } else {
        ContextTarget::File
    };
    let explore_label = if edition.is_classic_9x_xp() {
        "&Explore"
    } else {
        "Open in new &window"
    };

    let mut items = vec![
        MenuItem::action("&Open", cmd_id::OPEN)
            .with_icon(MenuIcon::Open)
            .with_default_bold(true),
    ];
    if is_dir {
        items.push(
            MenuItem::action(explore_label, cmd_id::OPEN_IN_NEW_WINDOW)
                .with_icon(MenuIcon::Folder),
        );
    } else {
        items.push(
            MenuItem::action("Open in new &window", cmd_id::OPEN_IN_NEW_WINDOW)
                .with_icon(MenuIcon::Open)
                .with_enabled(false),
        );
    }

    items.extend([
        MenuItem::separator(),
        MenuItem::action("Cu&t", cmd_id::CUT)
            .with_icon(MenuIcon::Cut)
            .with_shortcut("Ctrl+X"),
        MenuItem::action("&Copy", cmd_id::COPY)
            .with_icon(MenuIcon::Copy)
            .with_shortcut("Ctrl+C"),
        MenuItem::action("&Paste", cmd_id::PASTE)
            .with_icon(MenuIcon::Paste)
            .with_shortcut("Ctrl+V")
            .with_enabled(can_paste),
        MenuItem::separator(),
        MenuItem::action("&Delete", cmd_id::DELETE)
            .with_icon(MenuIcon::Delete)
            .with_shortcut("Del"),
        MenuItem::action("Rena&me", cmd_id::RENAME)
            .with_icon(MenuIcon::Rename)
            .with_shortcut("F2"),
        MenuItem::separator(),
        MenuItem::action("P&roperties", cmd_id::PROPERTIES)
            .with_icon(MenuIcon::Properties)
            .with_shortcut("Alt+Enter"),
    ]);

    if edition == MenuEdition::Win11 {
        items.push(MenuItem::separator());
        items.push(MenuItem::show_more_options());
        ContextMenuModel::new(target, items).with_quick_actions(default_win11_quick_actions())
    } else {
        ContextMenuModel::new(target, items)
    }
}

/// Builds the canonical Win32 Edit control context menu (`Undo`, `Cut`, `Copy`, `Paste`,
/// `Delete`, `Select All`) with authentic shortcuts, `&` mnemonics, and enabled states.
pub fn build_edit_context_menu(
    _edition: MenuEdition,
    can_undo: bool,
    has_selection: bool,
    can_paste: bool,
    can_select_all: bool,
) -> ContextMenuModel {
    let items = vec![
        MenuItem::action("&Undo", cmd_id::EDIT_UNDO)
            .with_shortcut("Ctrl+Z")
            .with_enabled(can_undo),
        MenuItem::separator(),
        MenuItem::action("Cu&t", cmd_id::CUT)
            .with_icon(MenuIcon::Cut)
            .with_shortcut("Ctrl+X")
            .with_enabled(has_selection),
        MenuItem::action("&Copy", cmd_id::COPY)
            .with_icon(MenuIcon::Copy)
            .with_shortcut("Ctrl+C")
            .with_enabled(has_selection),
        MenuItem::action("&Paste", cmd_id::PASTE)
            .with_icon(MenuIcon::Paste)
            .with_shortcut("Ctrl+V")
            .with_enabled(can_paste),
        MenuItem::action("&Delete", cmd_id::DELETE)
            .with_icon(MenuIcon::Delete)
            .with_shortcut("Del")
            .with_enabled(has_selection),
        MenuItem::separator(),
        MenuItem::action("Select &All", cmd_id::EDIT_SELECT_ALL)
            .with_shortcut("Ctrl+A")
            .with_enabled(can_select_all),
    ];
    ContextMenuModel::new(ContextTarget::Custom, items)
}

/// Builds the canonical system tray icon context menu for Clock, Volume, or Network icons.
pub fn build_tray_icon_context_menu(
    edition: MenuEdition,
    kind: TrayIconKind,
) -> ContextMenuModel {
    let items = match kind {
        TrayIconKind::Clock => {
            let mut v = vec![
                MenuItem::action("&Adjust date/time", cmd_id::TRAY_ADJUST_DATE_TIME)
                    .with_icon(MenuIcon::Settings)
                    .with_default_bold(true),
            ];
            if !edition.is_classic_9x_xp() {
                v.push(MenuItem::separator());
                v.push(
                    MenuItem::action(
                        "&Notification settings",
                        cmd_id::TRAY_NOTIFICATION_SETTINGS,
                    )
                    .with_icon(MenuIcon::Settings),
                );
            }
            v
        }
        TrayIconKind::Volume => {
            let sound_label = if edition.is_winx_era() {
                "Open &Sound settings"
            } else {
                "&Playback devices"
            };
            vec![
                MenuItem::action("Open &Volume Mixer", cmd_id::TRAY_VOLUME_MIXER)
                    .with_icon(MenuIcon::Settings),
                MenuItem::action(sound_label, cmd_id::TRAY_SOUND_SETTINGS)
                    .with_icon(MenuIcon::Settings),
                MenuItem::submenu(
                    "Spatial s&ound",
                    vec![
                        MenuItem::action("&Off", cmd_id::TRAY_SPATIAL_SOUND_OFF).with_radio(true),
                        MenuItem::action(
                            "&Windows Sonic for Headphones",
                            cmd_id::TRAY_SPATIAL_SOUND_SONIC,
                        ),
                    ],
                ),
                MenuItem::separator(),
                MenuItem::action("&Troubleshoot sound problems", cmd_id::TRAY_TROUBLESHOOT_SOUND),
            ]
        }
        TrayIconKind::Network => {
            let net_label = if edition.is_winx_era() {
                "Open &Network && Internet settings"
            } else {
                "Open &Network and Sharing Center"
            };
            vec![
                MenuItem::action(net_label, cmd_id::TRAY_NETWORK_SETTINGS)
                    .with_icon(MenuIcon::Settings)
                    .with_default_bold(true),
                MenuItem::separator(),
                MenuItem::action("&Troubleshoot problems", cmd_id::TRAY_TROUBLESHOOT_NETWORK),
            ]
        }
    };

    ContextMenuModel::new(ContextTarget::Custom, items)
}

/// Keyboard input recognized by [`ContextMenuState::on_key_down`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuKey {
    Up,
    Down,
    Right,
    Left,
    Enter,
    Escape,
    Home,
    End,
    ShiftF10,
}

/// Event produced by interactive input or timer ticks on [`ContextMenuState`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuEvent {
    None,
    HoverChanged,
    SubmenuOpened { level: usize },
    SubmenuClosed { level: usize },
    Invoked { command_id: u32, label: String },
    QuickActionInvoked {
        action: QuickActionId,
        command_id: u32,
    },
    ShowMoreOptions,
    Dismissed,
}

/// Active tooltip for a hovered Windows 11 quick-action button.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TooltipState {
    pub text: String,
    pub anchor: Rect,
}

/// State for one open popup level (level 0 = root menu, level >= 1 = cascading submenu).
#[derive(Debug, Clone)]
pub struct OpenMenuLevel {
    pub rect: Rect,
    pub layout: MenuLayout,
    pub hovered_item: Option<usize>,
    pub hovered_quick_action: Option<usize>,
    pub keyboard_focus: bool,
    pub opened_submenu_item: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PendingSubmenuOpen {
    level: usize,
    item_index: usize,
    elapsed_ms: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PendingSubmenuClose {
    from_level: usize,
    elapsed_ms: u32,
}

/// Full interactive state machine for modern and classic context menus.
#[derive(Debug, Clone)]
pub struct ContextMenuState {
    pub era: MenuEra,
    pub model: ContextMenuModel,
    pub open: bool,
    pub screen_w: i32,
    pub screen_h: i32,
    pub work_area: Rect,
    pub levels: Vec<OpenMenuLevel>,
    pub submenu_open_delay_ms: u32,
    pub submenu_close_delay_ms: u32,
    pending_open: Option<PendingSubmenuOpen>,
    pending_close: Option<PendingSubmenuClose>,
}

impl ContextMenuState {
    pub fn new(era: MenuEra, model: ContextMenuModel) -> Self {
        Self {
            era,
            model,
            open: false,
            screen_w: 1280,
            screen_h: 720,
            work_area: Rect::new(0, 0, 1280, 720),
            levels: Vec::new(),
            submenu_open_delay_ms: 220,
            submenu_close_delay_ms: 300,
            pending_open: None,
            pending_close: None,
        }
    }

    pub fn theme(&self) -> MenuTheme {
        MenuTheme::for_era(self.era)
    }

    pub fn metrics(&self) -> MenuMetrics {
        MenuMetrics::for_era(self.era)
    }

    /// Opens the root menu at `(x, y)` clamped inside `(screen_w, screen_h)`.
    pub fn open_at(&mut self, x: i32, y: i32, screen_w: i32, screen_h: i32) {
        let sw = screen_w.max(1);
        let sh = screen_h.max(1);
        self.open_at_in_work_area(x, y, Rect::new(0, 0, sw, sh));
    }

    /// Opens the root menu at `(x, y)` strictly clamped and edge-flipped inside
    /// `work_area` (viewport minus taskbar) so neither the root menu nor any
    /// cascaded submenu clips offscreen or overlaps the taskbar.
    pub fn open_at_in_work_area(&mut self, x: i32, y: i32, work_area: Rect) {
        let wa = Rect::new(
            work_area.x,
            work_area.y,
            work_area.w.max(1),
            work_area.h.max(1),
        );
        self.work_area = wa;
        self.screen_w = wa.right().max(1);
        self.screen_h = wa.bottom().max(1);
        let quick_actions = if self.era.is_win11() {
            self.model.quick_actions.as_slice()
        } else {
            &[]
        };
        let layout = compute_menu_layout(self.era, quick_actions, &self.model.items);
        let rect = clamp_root_popup_in_work_area(x, y, layout.width, layout.height, wa);
        self.levels.clear();
        self.levels.push(OpenMenuLevel {
            rect,
            layout,
            hovered_item: None,
            hovered_quick_action: None,
            keyboard_focus: false,
            opened_submenu_item: None,
        });
        self.pending_open = None;
        self.pending_close = None;
        self.open = true;
    }

    /// Closes the menu and all open cascading submenus.
    pub fn close(&mut self) {
        self.open = false;
        self.levels.clear();
        self.pending_open = None;
        self.pending_close = None;
    }

    /// Returns the items slice for a given open popup level.
    pub fn items_at_level(&self, level: usize) -> Option<&[MenuItem]> {
        let mut items: &[MenuItem] = &self.model.items;
        for depth in 0..level {
            let open_idx = self.levels.get(depth)?.opened_submenu_item?;
            items = items.get(open_idx)?.submenu_children()?;
        }
        Some(items)
    }

    /// Returns the quick-action buttons shown on the root level (Win11 only).
    pub fn visible_quick_actions(&self) -> &[QuickActionButton] {
        if self.era.is_win11() {
            &self.model.quick_actions
        } else {
            &[]
        }
    }

    /// Returns the active tooltip if a Win11 quick-action button is hovered.
    pub fn active_tooltip(&self) -> Option<TooltipState> {
        if !self.open || !self.era.is_win11() {
            return None;
        }
        let root = self.levels.first()?;
        let idx = root.hovered_quick_action?;
        let btn = self.model.quick_actions.get(idx)?;
        let btn_layout = root.layout.quick_actions.get(idx)?;
        let anchor = Rect::new(
            root.rect.x + btn_layout.rect.x,
            root.rect.y + btn_layout.rect.y,
            btn_layout.rect.w,
            btn_layout.rect.h,
        );
        Some(TooltipState {
            text: btn.tooltip.clone(),
            anchor,
        })
    }

    /// Advances hover-grace timers for cascading submenu auto-open and auto-close.
    pub fn tick(&mut self, dt_ms: u32) -> MenuEvent {
        if !self.open {
            return MenuEvent::None;
        }

        if let Some(mut pending) = self.pending_open {
            pending.elapsed_ms = pending.elapsed_ms.saturating_add(dt_ms);
            if pending.elapsed_ms >= self.submenu_open_delay_ms {
                self.pending_open = None;
                self.pending_close = None;
                if self.open_submenu_at(pending.level, pending.item_index) {
                    return MenuEvent::SubmenuOpened {
                        level: pending.level + 1,
                    };
                }
            } else {
                self.pending_open = Some(pending);
            }
        }

        if let Some(mut pending) = self.pending_close {
            pending.elapsed_ms = pending.elapsed_ms.saturating_add(dt_ms);
            if pending.elapsed_ms >= self.submenu_close_delay_ms {
                self.pending_close = None;
                if self.levels.len() > pending.from_level + 1 {
                    self.truncate_submenus_after(pending.from_level);
                    return MenuEvent::SubmenuClosed {
                        level: pending.from_level + 1,
                    };
                }
            } else {
                self.pending_close = Some(pending);
            }
        }

        MenuEvent::None
    }

    /// Processes pointer motion in screen coordinates.
    pub fn on_mouse_move(&mut self, x: i32, y: i32) -> MenuEvent {
        if !self.open {
            return MenuEvent::None;
        }

        // Check top-most level first so overlapping submenus take priority.
        let mut hit_level = None;
        for idx in (0..self.levels.len()).rev() {
            if self.levels[idx].rect.contains(x, y) {
                hit_level = Some(idx);
                break;
            }
        }

        let Some(level_idx) = hit_level else {
            // Pointer moved outside all menus; clear hover on the deepest level only.
            if let Some(last) = self.levels.last_mut() {
                if last.hovered_item.is_some() || last.hovered_quick_action.is_some() {
                    last.hovered_item = None;
                    last.hovered_quick_action = None;
                    return MenuEvent::HoverChanged;
                }
            }
            return MenuEvent::None;
        };

        let local_x = x - self.levels[level_idx].rect.x;
        let local_y = y - self.levels[level_idx].rect.y;
        let hit = self.levels[level_idx].layout.hit_test(local_x, local_y);

        // Moving into a child submenu cancels any pending close on its parent.
        if let Some(pending) = self.pending_close {
            if level_idx > pending.from_level {
                self.pending_close = None;
            }
        }

        match hit {
            HitTarget::QuickAction(qa_idx) => {
                let enabled = self
                    .model
                    .quick_actions
                    .get(qa_idx)
                    .is_some_and(|b| b.enabled);
                let new_qa = if enabled { Some(qa_idx) } else { None };
                let changed = self.levels[level_idx].hovered_quick_action != new_qa
                    || self.levels[level_idx].hovered_item.is_some();
                self.levels[level_idx].hovered_quick_action = new_qa;
                self.levels[level_idx].hovered_item = None;
                self.levels[level_idx].keyboard_focus = false;
                self.pending_open = None;
                if self.levels.len() > level_idx + 1 {
                    self.schedule_close_after(level_idx);
                }
                if changed {
                    MenuEvent::HoverChanged
                } else {
                    MenuEvent::None
                }
            }
            HitTarget::Item(item_idx) => {
                let (selectable, is_submenu) = self
                    .items_at_level(level_idx)
                    .and_then(|items| items.get(item_idx))
                    .map(|it| (it.is_selectable(), it.is_submenu()))
                    .unwrap_or((false, false));

                let new_item = if selectable { Some(item_idx) } else { None };
                let changed = self.levels[level_idx].hovered_item != new_item
                    || self.levels[level_idx].hovered_quick_action.is_some();
                self.levels[level_idx].hovered_item = new_item;
                self.levels[level_idx].hovered_quick_action = None;
                self.levels[level_idx].keyboard_focus = false;

                if selectable && is_submenu {
                    self.pending_close = None;
                    if self.levels[level_idx].opened_submenu_item != Some(item_idx) {
                        let already_pending = self.pending_open.is_some_and(|p| {
                            p.level == level_idx && p.item_index == item_idx
                        });
                        if !already_pending {
                            self.pending_open = Some(PendingSubmenuOpen {
                                level: level_idx,
                                item_index: item_idx,
                                elapsed_ms: 0,
                            });
                        }
                    }
                } else {
                    self.pending_open = None;
                    if self.levels.len() > level_idx + 1
                        && self.levels[level_idx].opened_submenu_item != new_item
                    {
                        self.schedule_close_after(level_idx);
                    }
                }

                if changed {
                    MenuEvent::HoverChanged
                } else {
                    MenuEvent::None
                }
            }
            HitTarget::None => MenuEvent::None,
        }
    }

    /// Processes a primary mouse click in screen coordinates.
    pub fn on_mouse_down(&mut self, x: i32, y: i32) -> MenuEvent {
        if !self.open {
            return MenuEvent::None;
        }

        let mut hit_level = None;
        for idx in (0..self.levels.len()).rev() {
            if self.levels[idx].rect.contains(x, y) {
                hit_level = Some(idx);
                break;
            }
        }

        let Some(level_idx) = hit_level else {
            self.close();
            return MenuEvent::Dismissed;
        };

        let local_x = x - self.levels[level_idx].rect.x;
        let local_y = y - self.levels[level_idx].rect.y;
        match self.levels[level_idx].layout.hit_test(local_x, local_y) {
            HitTarget::QuickAction(qa_idx) => {
                if let Some(btn) = self.model.quick_actions.get(qa_idx).cloned() {
                    if btn.enabled {
                        self.close();
                        return MenuEvent::QuickActionInvoked {
                            action: btn.id,
                            command_id: btn.command_id,
                        };
                    }
                }
                MenuEvent::None
            }
            HitTarget::Item(item_idx) => self.activate_item(level_idx, item_idx),
            HitTarget::None => MenuEvent::None,
        }
    }

    /// Processes keyboard navigation (`Up`, `Down`, `Right`, `Left`, `Enter`, `Escape`, `Home`, `End`, `ShiftF10`).
    pub fn on_key_down(&mut self, key: MenuKey) -> MenuEvent {
        if !self.open || self.levels.is_empty() {
            return MenuEvent::None;
        }

        let active_level = self.levels.len() - 1;
        match key {
            MenuKey::Escape => {
                if active_level > 0 {
                    self.truncate_submenus_after(active_level - 1);
                    MenuEvent::SubmenuClosed {
                        level: active_level,
                    }
                } else {
                    self.close();
                    MenuEvent::Dismissed
                }
            }
            MenuKey::ShiftF10 => {
                if self.era.is_win11()
                    && self
                        .model
                        .items
                        .iter()
                        .any(|it| it.is_show_more_options && it.enabled)
                {
                    self.close();
                    MenuEvent::ShowMoreOptions
                } else {
                    MenuEvent::None
                }
            }
            MenuKey::Down => self.step_vertical(active_level, 1),
            MenuKey::Up => self.step_vertical(active_level, -1),
            MenuKey::Home => self.focus_edge_item(active_level, false),
            MenuKey::End => self.focus_edge_item(active_level, true),
            MenuKey::Right => {
                if active_level == 0 {
                    if let Some(qa_idx) = self.levels[0].hovered_quick_action {
                        return self.step_quick_action(qa_idx, 1);
                    }
                }
                if let Some(item_idx) = self.levels[active_level].hovered_item {
                    let is_sub = self
                        .items_at_level(active_level)
                        .and_then(|items| items.get(item_idx))
                        .is_some_and(|it| it.is_selectable() && it.is_submenu());
                    if is_sub && self.open_submenu_at(active_level, item_idx) {
                        let new_level = active_level + 1;
                        self.focus_edge_item(new_level, false);
                        return MenuEvent::SubmenuOpened { level: new_level };
                    }
                }
                MenuEvent::None
            }
            MenuKey::Left => {
                if active_level > 0 {
                    self.truncate_submenus_after(active_level - 1);
                    self.levels[active_level - 1].keyboard_focus = true;
                    return MenuEvent::SubmenuClosed {
                        level: active_level,
                    };
                }
                if let Some(qa_idx) = self.levels[0].hovered_quick_action {
                    return self.step_quick_action(qa_idx, -1);
                }
                MenuEvent::None
            }
            MenuKey::Enter => {
                if active_level == 0 {
                    if let Some(qa_idx) = self.levels[0].hovered_quick_action {
                        if let Some(btn) = self.model.quick_actions.get(qa_idx).cloned() {
                            if btn.enabled {
                                self.close();
                                return MenuEvent::QuickActionInvoked {
                                    action: btn.id,
                                    command_id: btn.command_id,
                                };
                            }
                        }
                    }
                }
                if let Some(item_idx) = self.levels[active_level].hovered_item {
                    return self.activate_item(active_level, item_idx);
                }
                MenuEvent::None
            }
        }
    }

    fn activate_item(&mut self, level_idx: usize, item_idx: usize) -> MenuEvent {
        let item = match self
            .items_at_level(level_idx)
            .and_then(|items| items.get(item_idx))
            .cloned()
        {
            Some(it) if it.is_selectable() => it,
            _ => return MenuEvent::None,
        };

        if item.is_show_more_options {
            self.close();
            return MenuEvent::ShowMoreOptions;
        }

        match item.kind {
            MenuItemKind::Action { command_id } => {
                self.close();
                MenuEvent::Invoked {
                    command_id,
                    label: item.label,
                }
            }
            MenuItemKind::Submenu { .. } => {
                if self.open_submenu_at(level_idx, item_idx) {
                    MenuEvent::SubmenuOpened {
                        level: level_idx + 1,
                    }
                } else {
                    MenuEvent::None
                }
            }
            MenuItemKind::Separator => MenuEvent::None,
        }
    }

    fn open_submenu_at(&mut self, parent_level: usize, item_idx: usize) -> bool {
        let children = match self
            .items_at_level(parent_level)
            .and_then(|items| items.get(item_idx))
            .and_then(|it| it.submenu_children())
        {
            Some(c) if !c.is_empty() => c.to_vec(),
            _ => return false,
        };

        self.truncate_submenus_after(parent_level);

        let parent_rect = self.levels[parent_level].rect;
        let row_rect = match self.levels[parent_level]
            .layout
            .rows
            .iter()
            .find(|r| r.item_index == item_idx)
        {
            Some(r) => Rect::new(
                parent_rect.x + r.rect.x,
                parent_rect.y + r.rect.y,
                r.rect.w,
                r.rect.h,
            ),
            None => return false,
        };

        let sub_layout = compute_menu_layout(self.era, &[], &children);
        let sub_rect = place_submenu_popup_in_work_area(
            parent_rect,
            row_rect,
            sub_layout.width,
            sub_layout.height,
            self.work_area,
            self.era,
        );

        self.levels[parent_level].opened_submenu_item = Some(item_idx);
        self.levels[parent_level].hovered_item = Some(item_idx);
        self.levels.push(OpenMenuLevel {
            rect: sub_rect,
            layout: sub_layout,
            hovered_item: None,
            hovered_quick_action: None,
            keyboard_focus: false,
            opened_submenu_item: None,
        });
        true
    }

    fn truncate_submenus_after(&mut self, keep_level: usize) {
        self.levels.truncate(keep_level + 1);
        if let Some(level) = self.levels.get_mut(keep_level) {
            level.opened_submenu_item = None;
        }
        self.pending_open = None;
        self.pending_close = None;
    }

    fn schedule_close_after(&mut self, from_level: usize) {
        if self
            .pending_close
            .is_some_and(|p| p.from_level == from_level)
        {
            return;
        }
        self.pending_close = Some(PendingSubmenuClose {
            from_level,
            elapsed_ms: 0,
        });
    }

    fn step_vertical(&mut self, level_idx: usize, delta: i32) -> MenuEvent {
        let selectable: Vec<usize> = match self.items_at_level(level_idx) {
            Some(items) => items
                .iter()
                .enumerate()
                .filter(|(_, it)| it.is_selectable())
                .map(|(i, _)| i)
                .collect(),
            None => return MenuEvent::None,
        };
        if selectable.is_empty() {
            return MenuEvent::None;
        }

        let current = self.levels[level_idx].hovered_item;
        let next = match current.and_then(|cur| selectable.iter().position(|&i| i == cur)) {
            Some(pos) => {
                let len = selectable.len() as i32;
                let next_pos = (pos as i32 + delta).rem_euclid(len) as usize;
                selectable[next_pos]
            }
            None => {
                if delta >= 0 {
                    selectable[0]
                } else {
                    selectable[selectable.len() - 1]
                }
            }
        };

        self.levels[level_idx].hovered_item = Some(next);
        self.levels[level_idx].hovered_quick_action = None;
        self.levels[level_idx].keyboard_focus = true;
        MenuEvent::HoverChanged
    }

    fn focus_edge_item(&mut self, level_idx: usize, to_end: bool) -> MenuEvent {
        let target = self.items_at_level(level_idx).and_then(|items| {
            if to_end {
                items.iter().rposition(|it| it.is_selectable())
            } else {
                items.iter().position(|it| it.is_selectable())
            }
        });
        if let Some(idx) = target {
            self.levels[level_idx].hovered_item = Some(idx);
            self.levels[level_idx].hovered_quick_action = None;
            self.levels[level_idx].keyboard_focus = true;
            MenuEvent::HoverChanged
        } else {
            MenuEvent::None
        }
    }

    fn step_quick_action(&mut self, current: usize, delta: i32) -> MenuEvent {
        let enabled: Vec<usize> = self
            .model
            .quick_actions
            .iter()
            .enumerate()
            .filter(|(_, b)| b.enabled)
            .map(|(i, _)| i)
            .collect();
        if enabled.is_empty() {
            return MenuEvent::None;
        }
        let pos = enabled.iter().position(|&i| i == current).unwrap_or(0);
        let next_pos = (pos as i32 + delta).rem_euclid(enabled.len() as i32) as usize;
        self.levels[0].hovered_quick_action = Some(enabled[next_pos]);
        self.levels[0].keyboard_focus = true;
        MenuEvent::HoverChanged
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win11_metrics_and_quick_action_bar_layout() {
        let model = ContextMenuModel::for_shell_item(MenuEra::Win11Light, ContextTarget::File);
        assert_eq!(model.quick_actions.len(), 5);
        assert!(model.items.last().unwrap().is_show_more_options);

        let metrics = MenuMetrics::for_era(MenuEra::Win11Light);
        assert_eq!(metrics.corner_radius, 8);
        assert_eq!(metrics.shadow_radius, 12);
        assert_eq!(metrics.quick_bar_height, 44);
        assert_eq!(metrics.quick_btn_size, 32);
        assert_eq!(metrics.row_height, 32);
        assert_eq!(metrics.row_inset_x, 4);
        assert_eq!(metrics.row_pill_radius, 4);

        let layout = compute_menu_layout(MenuEra::Win11Light, &model.quick_actions, &model.items);
        let bar = layout.quick_bar_rect.expect("Win11 file menu has quick bar");
        assert_eq!(bar.h, 44);
        assert_eq!(layout.quick_actions.len(), 5);
        for btn in &layout.quick_actions {
            assert_eq!(btn.rect.w, 32);
            assert_eq!(btn.rect.h, 32);
            assert!(bar.contains(btn.rect.x, btn.rect.y));
        }
        // Verify spacious 32px rows with 4px horizontal inset.
        let first_row = layout.rows.iter().find(|r| !r.is_separator).unwrap();
        assert_eq!(first_row.rect.h, 32);
        assert_eq!(first_row.pill_rect.x, 4);
        assert_eq!(first_row.pill_rect.w, layout.width - 8);
    }

    #[test]
    fn win10_fluent_square_and_spacious_rows() {
        for era in [MenuEra::Win10Light, MenuEra::Win10Dark] {
            let metrics = MenuMetrics::for_era(era);
            assert_eq!(metrics.corner_radius, 0);
            assert_eq!(metrics.row_height, 30);
            assert_eq!(metrics.row_inset_x, 0);
            assert_eq!(metrics.row_pill_radius, 0);

            let model = ContextMenuModel::for_shell_item(era, ContextTarget::File);
            assert!(model.quick_actions.is_empty());
            let layout = compute_menu_layout(era, &model.quick_actions, &model.items);
            assert!(layout.quick_bar_rect.is_none());
            let first_row = layout.rows.iter().find(|r| !r.is_separator).unwrap();
            assert_eq!(first_row.rect.h, 30);
        }
    }

    #[test]
    fn classic_xp_win7_row_geometry() {
        for era in [MenuEra::Classic, MenuEra::Xp, MenuEra::Win7] {
            let metrics = MenuMetrics::for_era(era);
            assert_eq!(metrics.row_height, 22);
            assert_eq!(metrics.corner_radius, 0);
        }
        assert_eq!(MenuMetrics::for_era(MenuEra::Win7).row_pill_radius, 2);
        assert_eq!(MenuMetrics::for_era(MenuEra::Win7).gutter_separator_x, Some(28));
        assert_eq!(MenuMetrics::for_era(MenuEra::Classic).shadow_radius, 0);
    }

    #[test]
    fn screen_clamped_popup_positioning() {
        let model = ContextMenuModel::for_desktop(MenuEra::Win11Dark);
        let mut state = ContextMenuState::new(MenuEra::Win11Dark, model);

        // Request near bottom-right corner; popup must flip/clamp inside 800x600.
        state.open_at(790, 590, 800, 600);
        assert!(state.open);
        let r = state.levels[0].rect;
        assert!(r.x >= 0 && r.right() <= 800, "rect {:?} out of X bounds", r);
        assert!(r.y >= 0 && r.bottom() <= 600, "rect {:?} out of Y bounds", r);
    }

    #[test]
    fn quick_action_hit_testing_tooltip_and_invocation() {
        let model = ContextMenuModel::for_shell_item(MenuEra::Win11Light, ContextTarget::Shortcut);
        let mut state = ContextMenuState::new(MenuEra::Win11Light, model);
        state.open_at(40, 40, 1280, 720);

        let root_rect = state.levels[0].rect;
        let rename_btn = state.levels[0].layout.quick_actions[2].rect;
        let cx = root_rect.x + rename_btn.x + rename_btn.w / 2;
        let cy = root_rect.y + rename_btn.y + rename_btn.h / 2;

        assert_eq!(state.on_mouse_move(cx, cy), MenuEvent::HoverChanged);
        let tip = state.active_tooltip().expect("tooltip visible on hover");
        assert_eq!(tip.text, "Rename (F2)");

        assert_eq!(
            state.on_mouse_down(cx, cy),
            MenuEvent::QuickActionInvoked {
                action: QuickActionId::Rename,
                command_id: cmd_id::RENAME,
            }
        );
        assert!(!state.open);
    }

    #[test]
    fn cascading_submenu_hover_grace_and_keyboard_navigation() {
        let model = ContextMenuModel::for_desktop(MenuEra::Win11Light);
        let mut state = ContextMenuState::new(MenuEra::Win11Light, model);
        state.open_at(20, 20, 1280, 720);

        // Hover "View" (index 0, submenu).
        let root_rect = state.levels[0].rect;
        let view_row = state.levels[0].layout.rows[0].rect;
        let vx = root_rect.x + view_row.x + 20;
        let vy = root_rect.y + view_row.y + view_row.h / 2;
        assert_eq!(state.on_mouse_move(vx, vy), MenuEvent::HoverChanged);
        assert_eq!(state.levels.len(), 1);

        // Before delay expires, submenu stays closed.
        assert_eq!(state.tick(100), MenuEvent::None);
        assert_eq!(state.levels.len(), 1);

        // After delay expires, submenu opens automatically.
        assert_eq!(state.tick(150), MenuEvent::SubmenuOpened { level: 1 });
        assert_eq!(state.levels.len(), 2);

        // Move to non-submenu item "Refresh" (index 2); submenu stays open during grace window.
        let refresh_row = state.levels[0].layout.rows[2].rect;
        let rx = root_rect.x + refresh_row.x + 20;
        let ry = root_rect.y + refresh_row.y + refresh_row.h / 2;
        assert_eq!(state.on_mouse_move(rx, ry), MenuEvent::HoverChanged);
        assert_eq!(state.tick(100), MenuEvent::None);
        assert_eq!(state.levels.len(), 2);

        // After grace window expires, submenu closes.
        assert_eq!(state.tick(250), MenuEvent::SubmenuClosed { level: 1 });
        assert_eq!(state.levels.len(), 1);

        // Keyboard navigation: Home -> "View", Right -> opens submenu, Down -> "Medium icons", Enter -> invokes.
        assert_eq!(state.on_key_down(MenuKey::Home), MenuEvent::HoverChanged);
        assert_eq!(
            state.on_key_down(MenuKey::Right),
            MenuEvent::SubmenuOpened { level: 1 }
        );
        assert_eq!(state.levels.len(), 2);
        assert_eq!(state.on_key_down(MenuKey::Down), MenuEvent::HoverChanged);
        assert_eq!(
            state.on_key_down(MenuKey::Enter),
            MenuEvent::Invoked {
                command_id: cmd_id::VIEW_MEDIUM,
                label: "Medium icons".to_string(),
            }
        );
        assert!(!state.open);
    }

    #[test]
    fn keyboard_left_and_escape_close_nested_submenu_then_root() {
        let model = ContextMenuModel::for_desktop(MenuEra::Win10Dark);
        let mut state = ContextMenuState::new(MenuEra::Win10Dark, model);
        state.open_at(10, 10, 1280, 720);

        state.on_key_down(MenuKey::Down); // "View"
        assert_eq!(
            state.on_key_down(MenuKey::Right),
            MenuEvent::SubmenuOpened { level: 1 }
        );
        assert_eq!(
            state.on_key_down(MenuKey::Left),
            MenuEvent::SubmenuClosed { level: 1 }
        );
        assert!(state.open);
        assert_eq!(state.levels.len(), 1);

        assert_eq!(state.on_key_down(MenuKey::Escape), MenuEvent::Dismissed);
        assert!(!state.open);
    }

    #[test]
    fn shift_f10_triggers_show_more_options_on_win11() {
        let model = ContextMenuModel::for_shell_item(MenuEra::Win11Dark, ContextTarget::Folder);
        let mut state = ContextMenuState::new(MenuEra::Win11Dark, model);
        state.open_at(50, 50, 1280, 720);
        assert_eq!(state.on_key_down(MenuKey::ShiftF10), MenuEvent::ShowMoreOptions);
        assert!(!state.open);
    }

    #[test]
    fn render_all_eras_and_verify_wcag_contrast() {
        for era in MenuEra::ALL {
            let report = verify_theme_wcag_contrast(era);
            assert!(
                report.passes_aa,
                "WCAG AA contrast failed for {:?}: {:?}",
                era, report
            );

            let model = ContextMenuModel::for_shell_item(era, ContextTarget::File);
            let mut state = ContextMenuState::new(era, model);
            state.open_at(24, 24, 640, 480);
            state.on_key_down(MenuKey::Down);

            let bg = if era.is_dark() {
                Rgba::from_hex(0x181818)
            } else {
                Rgba::from_hex(0xD8E4F0)
            };
            let buf = render_context_menu_to_vec(&state, 640, 480, bg);
            assert_eq!(buf.len(), 640 * 480 * 4);

            // Verify menu pixels actually drew over the background inside the menu rect.
            let r = state.levels[0].rect;
            let mut changed_pixels = 0usize;
            for py in r.y.max(0)..r.bottom().min(480) {
                for px in r.x.max(0)..r.right().min(640) {
                    let off = ((py as usize) * 640 + (px as usize)) * 4;
                    if buf[off] != bg.r || buf[off + 1] != bg.g || buf[off + 2] != bg.b {
                        changed_pixels += 1;
                    }
                }
            }
            assert!(
                changed_pixels > 5000,
                "expected visible menu pixels for {:?}, got {}",
                era,
                changed_pixels
            );
        }
    }

    #[test]
    fn target_none_always_returns_none_for_all_editions() {
        let edition_ids = [
            0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0x0310, 0x0400, 0x0404, 0x0410, 0x0490, 0x0500,
            0x0501, 0x0600, 0x0601, 0x0603, 0x0a00, 0x0b00, 999,
        ];
        for id in edition_ids {
            assert!(
                build_context_menu_for_target(id, &ContextMenuTarget::None, 100, 100, 1280, 720)
                    .is_none(),
                "ContextMenuTarget::None must never open a menu for edition_id={}",
                id
            );
        }
    }

    #[test]
    fn win11_taskbar_empty_has_strictly_two_items() {
        for win11_id in [11, 0x0b00] {
            let state = build_context_menu_for_target(
                win11_id,
                &ContextMenuTarget::TaskbarEmpty,
                600,
                700,
                1280,
                720,
            )
            .expect("Win 11 TaskbarEmpty opens a menu");
            assert!(state.open);
            assert_eq!(state.era, MenuEra::Win11Light);
            assert!(state.model.quick_actions.is_empty());
            let labels: Vec<&str> = state
                .model
                .items
                .iter()
                .map(|it| it.label.as_str())
                .collect();
            assert_eq!(labels, vec!["Task Manager", "Taskbar settings"]);
        }
    }

    #[test]
    fn taskbar_empty_is_edition_authentic_across_all_eras() {
        // Win 10
        let win10 = build_context_menu_for_target(
            10,
            &ContextMenuTarget::TaskbarEmpty,
            200,
            700,
            1280,
            720,
        )
        .unwrap();
        assert_eq!(win10.era, MenuEra::Win10Light);
        let win10_labels: Vec<&str> = win10
            .model
            .items
            .iter()
            .filter(|i| !i.is_separator())
            .map(|i| i.label.as_str())
            .collect();
        assert_eq!(
            win10_labels,
            vec![
                "Toolbars",
                "Search",
                "Show Task View button",
                "Cascade windows",
                "Show windows stacked",
                "Show windows side by side",
                "Show the desktop",
                "Task Manager",
                "Lock the taskbar",
                "Taskbar settings",
            ]
        );

        // Win 7 and Win 8.1
        for (id, expected_era) in [(8, MenuEra::Win7), (9, MenuEra::Win81Metro)] {
            let st = build_context_menu_for_target(
                id,
                &ContextMenuTarget::TaskbarEmpty,
                200,
                700,
                1280,
                720,
            )
            .unwrap();
            assert_eq!(st.era, expected_era);
            let labels: Vec<&str> = st
                .model
                .items
                .iter()
                .filter(|i| !i.is_separator())
                .map(|i| i.label.as_str())
                .collect();
            assert_eq!(
                labels,
                vec![
                    "Toolbars",
                    "Cascade windows",
                    "Show windows stacked",
                    "Show windows side by side",
                    "Show the desktop",
                    "Start Task Manager",
                    "Lock the taskbar",
                    "Properties",
                ]
            );
        }

        // Win 95 (no Task Manager, no Lock the Taskbar) vs Win XP (both present)
        let win95 = build_context_menu_for_target(
            1,
            &ContextMenuTarget::TaskbarEmpty,
            200,
            700,
            1280,
            720,
        )
        .unwrap();
        assert_eq!(win95.era, MenuEra::Classic);
        let win95_labels: Vec<&str> = win95
            .model
            .items
            .iter()
            .filter(|i| !i.is_separator())
            .map(|i| i.label.as_str())
            .collect();
        assert!(!win95_labels.contains(&"Task Manager"));
        assert!(!win95_labels.contains(&"Lock the Taskbar"));
        assert!(win95_labels.contains(&"Tile Windows Horizontally"));
        assert!(win95_labels.contains(&"Properties"));

        let winxp = build_context_menu_for_target(
            6,
            &ContextMenuTarget::TaskbarEmpty,
            200,
            700,
            1280,
            720,
        )
        .unwrap();
        assert_eq!(winxp.era, MenuEra::Xp);
        let winxp_labels: Vec<&str> = winxp
            .model
            .items
            .iter()
            .filter(|i| !i.is_separator())
            .map(|i| i.label.as_str())
            .collect();
        assert!(winxp_labels.contains(&"Task Manager"));
        assert!(winxp_labels.contains(&"Lock the Taskbar"));
        assert!(winxp_labels.contains(&"Properties"));
    }

    #[test]
    fn start_button_returns_winx_power_user_menu_on_win81_10_11() {
        for (id, expected_era, first_label, shell_label) in [
            (9, MenuEra::Win81Metro, "Apps and Features", "Command Prompt"),
            (10, MenuEra::Win10Light, "Apps and Features", "Command Prompt"),
            (11, MenuEra::Win11Light, "Installed apps", "Terminal"),
        ] {
            let st = build_context_menu_for_target(
                id,
                &ContextMenuTarget::StartButton,
                16,
                700,
                1280,
                720,
            )
            .unwrap();
            assert_eq!(st.era, expected_era);
            let labels: Vec<&str> = st
                .model
                .items
                .iter()
                .filter(|i| !i.is_separator())
                .map(|i| i.label.as_str())
                .collect();
            assert_eq!(
                labels,
                vec![
                    first_label,
                    "Power Options",
                    "Event Viewer",
                    "System",
                    "Device Manager",
                    "Network Connections",
                    "Disk Management",
                    "Computer Management",
                    shell_label,
                    "Task Manager",
                    "Settings",
                    "File Explorer",
                    "Search",
                    "Run",
                    "Shut down or sign out",
                    "Desktop",
                ]
            );
            let shutdown = st
                .model
                .items
                .iter()
                .find(|i| i.label == "Shut down or sign out")
                .unwrap();
            assert!(shutdown.is_submenu());
        }
    }

    #[test]
    fn start_button_classic_and_win7_menus() {
        let win7 = build_context_menu_for_target(
            8,
            &ContextMenuTarget::StartButton,
            16,
            700,
            1280,
            720,
        )
        .unwrap();
        let win7_labels: Vec<&str> = win7
            .model
            .items
            .iter()
            .filter(|i| !i.is_separator())
            .map(|i| i.label.as_str())
            .collect();
        assert_eq!(win7_labels, vec!["Properties", "Open Windows Explorer"]);

        let winxp = build_context_menu_for_target(
            6,
            &ContextMenuTarget::StartButton,
            16,
            700,
            1280,
            720,
        )
        .unwrap();
        let winxp_labels: Vec<&str> = winxp
            .model
            .items
            .iter()
            .filter(|i| !i.is_separator())
            .map(|i| i.label.as_str())
            .collect();
        assert_eq!(
            winxp_labels,
            vec!["Open", "Explore", "Search...", "Properties"]
        );
    }

    #[test]
    fn window_titlebar_and_edit_control_menus_respect_flags() {
        let tb = build_context_menu_for_target(
            10,
            &ContextMenuTarget::WindowTitleBar {
                can_restore: true,
                can_maximize: false,
            },
            100,
            40,
            1280,
            720,
        )
        .unwrap();
        let restore = tb.model.items.iter().find(|i| i.label == "Restore").unwrap();
        let maximize = tb.model.items.iter().find(|i| i.label == "Maximize").unwrap();
        let close = tb.model.items.iter().find(|i| i.label == "Close").unwrap();
        assert!(restore.enabled);
        assert!(!maximize.enabled);
        assert_eq!(close.shortcut.as_deref(), Some("Alt+F4"));

        let edit = build_context_menu_for_target(
            8,
            &ContextMenuTarget::EditControl {
                has_selection: false,
                can_undo: true,
                has_clipboard: true,
            },
            200,
            200,
            1280,
            720,
        )
        .unwrap();
        let undo = edit.model.items.iter().find(|i| i.label == "Undo").unwrap();
        let cut = edit.model.items.iter().find(|i| i.label == "Cut").unwrap();
        let copy = edit.model.items.iter().find(|i| i.label == "Copy").unwrap();
        let paste = edit.model.items.iter().find(|i| i.label == "Paste").unwrap();
        let delete = edit.model.items.iter().find(|i| i.label == "Delete").unwrap();
        let select_all = edit
            .model
            .items
            .iter()
            .find(|i| i.label == "Select All")
            .unwrap();
        assert!(undo.enabled);
        assert!(!cut.enabled);
        assert!(!copy.enabled);
        assert!(paste.enabled);
        assert!(!delete.enabled);
        assert!(select_all.enabled);
    }

    #[test]
    fn desktop_and_explorer_targets_match_edition_history() {
        // Classic DesktopEmpty has Properties, not Personalize.
        let win98_desk = build_context_menu_for_target(
            2,
            &ContextMenuTarget::DesktopEmpty,
            300,
            300,
            1280,
            720,
        )
        .unwrap();
        assert!(win98_desk.model.items.iter().any(|i| i.label == "Properties"));
        assert!(!win98_desk.model.items.iter().any(|i| i.label == "Personalize"));

        // Win 7 DesktopEmpty has Personalize + Screen resolution, no Show more options.
        let win7_desk = build_context_menu_for_target(
            8,
            &ContextMenuTarget::DesktopEmpty,
            300,
            300,
            1280,
            720,
        )
        .unwrap();
        assert!(win7_desk.model.items.iter().any(|i| i.label == "Personalize"));
        assert!(win7_desk
            .model
            .items
            .iter()
            .any(|i| i.label == "Screen resolution"));
        assert!(!win7_desk.model.items.iter().any(|i| i.is_show_more_options));

        // Win 11 DesktopEmpty has Display settings, Personalize, and Show more options.
        let win11_desk = build_context_menu_for_target(
            11,
            &ContextMenuTarget::DesktopEmpty,
            300,
            300,
            1280,
            720,
        )
        .unwrap();
        assert!(win11_desk
            .model
            .items
            .iter()
            .any(|i| i.label == "Display settings"));
        assert!(win11_desk.model.items.iter().any(|i| i.label == "Personalize"));
        assert!(win11_desk.model.items.iter().any(|i| i.is_show_more_options));

        // System DesktopIcon (Recycle Bin) includes Empty Recycle Bin.
        let recycle = build_context_menu_for_target(
            11,
            &ContextMenuTarget::DesktopIcon {
                label: "Recycle Bin".to_string(),
                is_system: true,
            },
            100,
            100,
            1280,
            720,
        )
        .unwrap();
        assert!(recycle
            .model
            .items
            .iter()
            .any(|i| i.label == "Empty Recycle Bin"));

        // ExplorerBackground & ExplorerItem on Win 11.
        let exp_bg = build_context_menu_for_target(
            11,
            &ContextMenuTarget::ExplorerBackground,
            400,
            300,
            1280,
            720,
        )
        .unwrap();
        assert!(exp_bg.model.items.iter().any(|i| i.is_show_more_options));

        let exp_item = build_context_menu_for_target(
            11,
            &ContextMenuTarget::ExplorerItem {
                name: "Projects".to_string(),
                is_dir: true,
            },
            400,
            300,
            1280,
            720,
        )
        .unwrap();
        assert_eq!(exp_item.model.quick_actions.len(), 5);
        assert!(exp_item
            .model
            .items
            .iter()
            .any(|i| i.label == "Open in Terminal"));
    }

    #[test]
    fn parse_mnemonic_strips_prefix_and_handles_escaped_ampersand() {
        let p1 = parse_mnemonic("&Restore");
        assert_eq!(p1.display_text, "Restore");
        assert_eq!(p1.mnemonic_char, Some('r'));
        assert_eq!(p1.mnemonic_char_index, Some(0));

        let p2 = parse_mnemonic("Cu&t");
        assert_eq!(p2.display_text, "Cut");
        assert_eq!(p2.mnemonic_char, Some('t'));
        assert_eq!(p2.mnemonic_char_index, Some(2));

        let p3 = parse_mnemonic("Open &Network && Internet settings");
        assert_eq!(p3.display_text, "Open Network & Internet settings");
        assert_eq!(p3.mnemonic_char, Some('n'));
        assert_eq!(p3.mnemonic_char_index, Some(5));

        let p4 = parse_mnemonic("Plain Label");
        assert_eq!(p4.display_text, "Plain Label");
        assert_eq!(p4.mnemonic_char, None);
        assert_eq!(p4.mnemonic_char_index, None);

        let item = MenuItem::action("&Close", cmd_id::SYS_CLOSE);
        assert_eq!(item.display_label(), "Close");
        assert_eq!(item.mnemonic_char(), Some('c'));
    }

    #[test]
    fn canonical_system_menu_respects_window_state_flags() {
        // Normal resizable window: Restore disabled, Move/Size/Min/Max/Close enabled.
        let normal = build_system_menu(MenuEdition::Win10, false, false, true);
        fn by_id(m: &ContextMenuModel, id: u32) -> &MenuItem {
            m.items
                .iter()
                .find(|i| matches!(i.kind, MenuItemKind::Action { command_id } if command_id == id))
                .unwrap()
        }
        assert!(!by_id(&normal, cmd_id::SYS_RESTORE).enabled);
        assert!(by_id(&normal, cmd_id::SYS_MOVE).enabled);
        assert!(by_id(&normal, cmd_id::SYS_SIZE).enabled);
        assert!(by_id(&normal, cmd_id::SYS_MINIMIZE).enabled);
        assert!(by_id(&normal, cmd_id::SYS_MAXIMIZE).enabled);
        let close = by_id(&normal, cmd_id::SYS_CLOSE);
        assert!(close.enabled);
        assert_eq!(close.shortcut.as_deref(), Some("Alt+F4"));
        assert_eq!(close.display_label(), "Close");
        assert_eq!(close.mnemonic_char(), Some('c'));

        // Maximized window: Restore enabled, Move/Size/Maximize disabled.
        let maxd = build_system_menu(MenuEdition::Win7, true, false, true);
        assert!(by_id(&maxd, cmd_id::SYS_RESTORE).enabled);
        assert!(!by_id(&maxd, cmd_id::SYS_MOVE).enabled);
        assert!(!by_id(&maxd, cmd_id::SYS_SIZE).enabled);
        assert!(by_id(&maxd, cmd_id::SYS_MINIMIZE).enabled);
        assert!(!by_id(&maxd, cmd_id::SYS_MAXIMIZE).enabled);

        // Minimized non-resizable window: Restore enabled, Move/Size/Minimize/Maximize disabled.
        let mind = build_system_menu(MenuEdition::Win95, false, true, false);
        assert!(by_id(&mind, cmd_id::SYS_RESTORE).enabled);
        assert!(!by_id(&mind, cmd_id::SYS_MOVE).enabled);
        assert!(!by_id(&mind, cmd_id::SYS_SIZE).enabled);
        assert!(!by_id(&mind, cmd_id::SYS_MINIMIZE).enabled);
        assert!(!by_id(&mind, cmd_id::SYS_MAXIMIZE).enabled);
    }

    #[test]
    fn canonical_desktop_taskbar_and_start_menus_cover_all_eras() {
        // Desktop context menu: Classic has Properties & Arrange Icons By; Win11 has Display settings, Personalize & View.
        let desk_xp = build_desktop_context_menu(MenuEdition::WinXp, false);
        assert!(desk_xp
            .items
            .iter()
            .any(|i| i.display_label() == "Arrange Icons By" && i.is_submenu()));
        assert!(desk_xp
            .items
            .iter()
            .any(|i| i.display_label() == "Paste" && !i.enabled));
        assert!(desk_xp
            .items
            .iter()
            .any(|i| i.display_label() == "New" && i.is_submenu()));
        assert!(desk_xp
            .items
            .iter()
            .any(|i| i.display_label() == "Properties"));

        let desk_11 = build_desktop_context_menu(MenuEdition::Win11, true);
        let view = desk_11
            .items
            .iter()
            .find(|i| i.display_label() == "View")
            .unwrap();
        assert!(view.is_submenu());
        assert!(view
            .submenu_children()
            .unwrap()
            .iter()
            .any(|c| c.radio && c.display_label() == "Medium icons"));
        assert!(desk_11
            .items
            .iter()
            .any(|i| i.display_label() == "Paste" && i.enabled));
        assert!(desk_11
            .items
            .iter()
            .any(|i| i.display_label() == "Display settings"));
        assert!(desk_11
            .items
            .iter()
            .any(|i| i.display_label() == "Personalize"));

        // Taskbar context menu: Lock the taskbar checked flag + Toolbars submenu.
        let tb_locked = build_taskbar_context_menu(MenuEdition::Win10, true);
        assert!(tb_locked
            .items
            .iter()
            .any(|i| i.display_label() == "Toolbars" && i.is_submenu()));
        assert!(tb_locked
            .items
            .iter()
            .any(|i| i.display_label() == "Lock the taskbar" && i.checked));
        let tb_unlocked = build_taskbar_context_menu(MenuEdition::Win7, false);
        assert!(tb_unlocked
            .items
            .iter()
            .any(|i| i.display_label() == "Lock the taskbar" && !i.checked));
        assert!(tb_unlocked
            .items
            .iter()
            .any(|i| i.display_label() == "Properties"));

        // Start button context menu: Classic/7 vs Win+X on 8.1/10/11.
        let start_98 = build_start_button_context_menu(MenuEdition::Win98);
        assert!(start_98.items.iter().any(|i| i.display_label() == "Open"));
        assert!(start_98.items.iter().any(|i| i.display_label() == "Explore"));
        assert!(start_98.items.iter().any(|i| i.display_label() == "Find..."));

        let start_10 = build_start_button_context_menu(MenuEdition::Win10);
        assert!(start_10
            .items
            .iter()
            .any(|i| i.display_label() == "Apps and Features"));
        assert!(start_10
            .items
            .iter()
            .any(|i| i.display_label() == "Windows PowerShell"));
        assert!(start_10
            .items
            .iter()
            .any(|i| i.display_label() == "Shut down or sign out" && i.is_submenu()));
    }

    #[test]
    fn canonical_explorer_edit_and_tray_menus_verify_items_and_shortcuts() {
        let exp_dir = build_explorer_item_context_menu(MenuEdition::Win11, true, true);
        assert_eq!(exp_dir.quick_actions.len(), 5);
        assert!(exp_dir
            .items
            .iter()
            .any(|i| i.display_label() == "Open" && i.default_bold));
        assert!(exp_dir
            .items
            .iter()
            .any(|i| i.display_label() == "Open in new window" && i.enabled));
        assert!(exp_dir
            .items
            .iter()
            .any(|i| i.display_label() == "Paste" && i.enabled && i.shortcut.as_deref() == Some("Ctrl+V")));
        assert!(exp_dir
            .items
            .iter()
            .any(|i| i.display_label() == "Rename" && i.shortcut.as_deref() == Some("F2")));
        assert!(exp_dir
            .items
            .iter()
            .any(|i| i.display_label() == "Delete" && i.shortcut.as_deref() == Some("Del")));

        let edit = build_edit_context_menu(MenuEdition::WinXp, true, false, true, false);
        fn find_disp<'a>(m: &'a ContextMenuModel, name: &str) -> &'a MenuItem {
            m.items.iter().find(|i| i.display_label() == name).unwrap()
        }
        assert!(find_disp(&edit, "Undo").enabled);
        assert_eq!(find_disp(&edit, "Undo").shortcut.as_deref(), Some("Ctrl+Z"));
        assert!(!find_disp(&edit, "Cut").enabled);
        assert!(!find_disp(&edit, "Copy").enabled);
        assert!(find_disp(&edit, "Paste").enabled);
        assert!(!find_disp(&edit, "Delete").enabled);
        assert!(!find_disp(&edit, "Select All").enabled);
        assert_eq!(find_disp(&edit, "Select All").shortcut.as_deref(), Some("Ctrl+A"));

        let clock = build_tray_icon_context_menu(MenuEdition::Win10, TrayIconKind::Clock);
        assert!(clock
            .items
            .iter()
            .any(|i| i.display_label() == "Adjust date/time"));

        let volume = build_tray_icon_context_menu(MenuEdition::Win11, TrayIconKind::Volume);
        assert!(volume
            .items
            .iter()
            .any(|i| i.display_label() == "Open Volume Mixer"));
        assert!(volume
            .items
            .iter()
            .any(|i| i.display_label() == "Spatial sound" && i.is_submenu()));

        let net = build_tray_icon_context_menu(MenuEdition::Win10, TrayIconKind::Network);
        assert!(net
            .items
            .iter()
            .any(|i| i.display_label() == "Open Network & Internet settings"));
        assert!(net
            .items
            .iter()
            .any(|i| i.display_label() == "Troubleshoot problems"));

        // Tray target also works through build_context_menu_for_target.
        let tray_state = build_context_menu_for_target(
            10,
            &ContextMenuTarget::TrayIcon(TrayIconKind::Volume),
            1200,
            700,
            1280,
            720,
        )
        .unwrap();
        assert!(tray_state.open);
    }

    #[test]
    fn cross_edition_context_menu_hover_submenu_expansion_and_dispatch() {
        let editions = [
            (MenuEdition::Win11, MenuEra::Win11Light),
            (MenuEdition::Win10, MenuEra::Win10Light),
            (MenuEdition::Win81, MenuEra::Win81Metro),
            (MenuEdition::Win7, MenuEra::Win7),
            (MenuEdition::WinXp, MenuEra::Xp),
            (MenuEdition::Win2000, MenuEra::Classic),
        ];

        for (edition, era) in editions {
            let model = build_desktop_context_menu(edition, true);
            // Verify zero dead action items (command_id == 0) in root or any submenu.
            fn assert_no_dead_actions(items: &[MenuItem]) {
                for it in items {
                    if let MenuItemKind::Action { command_id } = it.kind {
                        if !it.is_show_more_options {
                            assert_ne!(command_id, 0, "dead menu item: {}", it.label);
                        }
                    }
                    if let Some(children) = it.submenu_children() {
                        assert!(!children.is_empty(), "empty submenu: {}", it.label);
                        assert_no_dead_actions(children);
                    }
                }
            }
            assert_no_dead_actions(&model.items);

            // Test hover highlight + submenu expansion + child item dispatch for New -> Folder / Text Document.
            let mut state = ContextMenuState::new(era, model.clone());
            state.open_at(80, 60, 1024, 768);
            let bg = Rgba::new(0x18, 0x24, 0x38, 0xFF);
            let initial_fb = render_context_menu_to_vec(&state, 640, 480, bg);

            // Find "New" submenu row and hover over it.
            let new_idx = model
                .items
                .iter()
                .position(|i| i.display_label() == "New")
                .expect("New submenu present");
            let new_row = state.levels[0]
                .layout
                .rows
                .iter()
                .find(|r| r.item_index == new_idx)
                .unwrap()
                .rect;
            let sx = state.levels[0].rect.x + new_row.x + 12;
            let sy = state.levels[0].rect.y + new_row.y + new_row.h / 2;
            assert_eq!(state.on_mouse_move(sx, sy), MenuEvent::HoverChanged);
            let hover_fb = render_context_menu_to_vec(&state, 640, 480, bg);
            assert_ne!(initial_fb, hover_fb, "{edition:?}: hover must update RGBA32 frame");

            // Submenu opens after hover delay tick (400ms).
            assert_eq!(state.tick(450), MenuEvent::SubmenuOpened { level: 1 });
            assert_eq!(state.levels.len(), 2);
            let sub_fb = render_context_menu_to_vec(&state, 640, 480, bg);
            assert_ne!(hover_fb, sub_fb, "{edition:?}: open submenu must update RGBA32 frame");

            // Click "Text Document" inside the New submenu.
            let sub_items = state.items_at_level(1).expect("submenu items");
            let txt_idx = sub_items
                .iter()
                .position(|i| i.display_label() == "Text Document")
                .expect("Text Document item");
            let txt_row = state.levels[1]
                .layout
                .rows
                .iter()
                .find(|r| r.item_index == txt_idx)
                .unwrap()
                .rect;
            let tx = state.levels[1].rect.x + txt_row.x + 12;
            let ty = state.levels[1].rect.y + txt_row.y + txt_row.h / 2;
            let ev = state.on_mouse_down(tx, ty);
            assert!(
                matches!(ev, MenuEvent::Invoked { command_id, .. } if command_id == cmd_id::NEW_TEXT_DOC),
                "{edition:?}: expected NEW_TEXT_DOC, got {ev:?}"
            );
            assert!(!state.open);

            // Also verify Sort by / Arrange Icons By -> Date modified and (on Vista+) View -> Large icons.
            let mut state2 = ContextMenuState::new(era, model.clone());
            state2.open_at(80, 60, 1024, 768);
            let sort_idx = model
                .items
                .iter()
                .position(|i| {
                    let lbl = i.display_label();
                    lbl == "Sort by" || lbl == "Arrange Icons By"
                })
                .expect("Sort submenu present");
            let sort_row = state2.levels[0]
                .layout
                .rows
                .iter()
                .find(|r| r.item_index == sort_idx)
                .unwrap()
                .rect;
            let ev_open = state2.on_mouse_down(
                state2.levels[0].rect.x + sort_row.x + 10,
                state2.levels[0].rect.y + sort_row.y + sort_row.h / 2,
            );
            assert_eq!(ev_open, MenuEvent::SubmenuOpened { level: 1 });
            let date_idx = state2
                .items_at_level(1)
                .unwrap()
                .iter()
                .position(|i| i.display_label() == "Date modified")
                .expect("Date modified item");
            let date_row = state2.levels[1]
                .layout
                .rows
                .iter()
                .find(|r| r.item_index == date_idx)
                .unwrap()
                .rect;
            let ev_sort = state2.on_mouse_down(
                state2.levels[1].rect.x + date_row.x + 10,
                state2.levels[1].rect.y + date_row.y + date_row.h / 2,
            );
            assert!(matches!(
                ev_sort,
                MenuEvent::Invoked { command_id, .. } if command_id == cmd_id::SORT_DATE
            ));
        }
    }
}
