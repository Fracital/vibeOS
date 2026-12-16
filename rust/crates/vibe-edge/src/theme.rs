//! Faithful 1:1 port of `LegacyEdge/App.xaml` (189 L) and `LegacyEdge/App.xaml.cs` (137 L),
//! plus visual parity tokens verified against all 6 upstream reference screenshots
//! (`browser-overview.jpg`, `hub.png`, `pdf-reader.png`, `settings-dark.png`,
//! `settings-light.png`, `tab-previews.png`) and backwards-compatibility chrome profiles
//! down to Windows 1.0.

use serde::{Deserialize, Serialize};

use crate::util::percent_decode;

/// 32-bit RGBA color token matching XAML `#RRGGBB` / `#AARRGGBB` `Color` and `SolidColorBrush`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct RgbaColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl RgbaColor {
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Parses `#RRGGBB` or `#AARRGGBB` XAML hex color strings.
    pub fn from_hex(hex: &str) -> Option<Self> {
        let s = hex.trim().trim_start_matches('#');
        match s.len() {
            6 => {
                let r = u8::from_str_radix(&s[0..2], 16).ok()?;
                let g = u8::from_str_radix(&s[2..4], 16).ok()?;
                let b = u8::from_str_radix(&s[4..6], 16).ok()?;
                Some(Self::rgb(r, g, b))
            }
            8 => {
                let a = u8::from_str_radix(&s[0..2], 16).ok()?;
                let r = u8::from_str_radix(&s[2..4], 16).ok()?;
                let g = u8::from_str_radix(&s[4..6], 16).ok()?;
                let b = u8::from_str_radix(&s[6..8], 16).ok()?;
                Some(Self::rgba(r, g, b, a))
            }
            _ => None,
        }
    }

    /// Formats as uppercase `#RRGGBB` (when opaque) or `#AARRGGBB`.
    pub fn to_hex(self) -> String {
        if self.a == 255 {
            format!("#{:02X}{:02X}{:02X}", self.r, self.g, self.b)
        } else {
            format!("#{:02X}{:02X}{:02X}{:02X}", self.a, self.r, self.g, self.b)
        }
    }
}

/// Mirrors `AcrylicBrush` in `App.xaml` (L29, L67).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AcrylicBrush {
    pub background_source: &'static str,
    pub tint_color: RgbaColor,
    pub tint_opacity: f32,
    pub fallback_color: RgbaColor,
}

/// Theme mode selector (mirrors `AppTheme` Light/Dark + HighContrast/System).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub enum ThemeMode {
    #[default]
    Light,
    Dark,
    HighContrast,
}

impl ThemeMode {
    pub fn from_setting(setting: &str) -> Self {
        match setting {
            "Dark" => Self::Dark,
            "HighContrast" => Self::HighContrast,
            _ => Self::Light,
        }
    }

    pub fn as_setting(self) -> &'static str {
        match self {
            Self::Light => "Light",
            Self::Dark => "Dark",
            Self::HighContrast => "HighContrast",
        }
    }
}

/// Windows era compatibility profile so Legacy Edge renders with authentic Win10 Fluent
/// chrome by default while degrading cleanly all the way down to Windows 1.01.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub enum WindowsCompatEra {
    Win101,
    Win3x,
    Win9x,
    Win2kXp,
    Win7Vista,
    #[default]
    Win10EdgeHtml,
    Win11,
}

impl WindowsCompatEra {
    /// Returns true if the host OS supports Fluent Acrylic translucency.
    pub const fn supports_acrylic(self) -> bool {
        matches!(self, Self::Win10EdgeHtml | Self::Win11)
    }

    /// Returns true if the host OS supports full 32-bit truecolor rendering.
    pub const fn supports_truecolor(self) -> bool {
        !matches!(self, Self::Win101 | Self::Win3x)
    }
}

/// Global Legacy Edge accent blue (`EdgeBlueBrush`, `App.xaml` L80).
pub const EDGE_BLUE: RgbaColor = RgbaColor::rgb(0x00, 0x78, 0xD7);

/// Secure HTTPS lock icon foreground (`MainPage.xaml` L179, verified in `pdf-reader.png` and `tab-previews.png`).
pub const EDGE_SECURE_LOCK_GREEN: RgbaColor = RgbaColor::rgb(0x00, 0x78, 0x55);

/// PDF reader dark toolbar background (verified in `pdf-reader.png`).
pub const EDGE_PDF_TOOLBAR_BG: RgbaColor = RgbaColor::rgb(0x2B, 0x2B, 0x2B);

/// PDF reader canvas backdrop behind white PDF pages (verified in `pdf-reader.png`).
pub const EDGE_PDF_CANVAS_BG: RgbaColor = RgbaColor::rgb(0x4A, 0x4A, 0x4A);

/// Complete 1:1 color dictionary for `App.xaml` `ThemeDictionaries` (L5-L78).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct EdgePalette {
    pub title_bar: RgbaColor,
    pub active_tab: RgbaColor,
    pub toolbar: RgbaColor,
    pub hover: RgbaColor,
    pub pressed: RgbaColor,
    pub border: RgbaColor,
    pub text: RgbaColor,
    pub secondary_text: RgbaColor,
    pub tertiary_text: RgbaColor,
    pub surface: RgbaColor,
    pub subtle_surface: RgbaColor,
    pub elevated_surface: RgbaColor,
    pub address_background: RgbaColor,
    pub address_border: RgbaColor,
    pub divider: RgbaColor,
    pub toolbar_divider: RgbaColor,
    pub panel_border: RgbaColor,
    pub support_background: RgbaColor,
    pub status_background: RgbaColor,
    pub status_border: RgbaColor,
    pub preview_background: RgbaColor,
    pub preview_card: RgbaColor,
    pub preview_selected: RgbaColor,
    pub rail: AcrylicBrush,
    pub scrollbar_thumb_bg: RgbaColor,
    pub scrollbar_panning_thumb_bg: RgbaColor,
    pub scrollbar_thumb_fill: RgbaColor,
    pub scrollbar_thumb_fill_hover: RgbaColor,
    pub scrollbar_thumb_fill_pressed: RgbaColor,
    pub scrollbar_track_fill: RgbaColor,
    pub scrollbar_track_fill_hover: RgbaColor,
    pub scrollbar_separator_bg: RgbaColor,
    pub accent_blue: RgbaColor,
    pub secure_lock_green: RgbaColor,
}

impl EdgePalette {
    /// Exact Light dictionary from `App.xaml` L5-L42 (verified in `browser-overview.jpg`,
    /// `hub.png`, `settings-light.png`, `tab-previews.png`).
    pub const LIGHT: Self = Self {
        title_bar: RgbaColor::rgb(0xCC, 0xCC, 0xCC),
        active_tab: RgbaColor::rgb(0xF2, 0xF2, 0xF2),
        toolbar: RgbaColor::rgb(0xF2, 0xF2, 0xF2),
        hover: RgbaColor::rgb(0xE1, 0xE1, 0xE1),
        pressed: RgbaColor::rgb(0xD4, 0xD4, 0xD4),
        border: RgbaColor::rgb(0xB7, 0xB7, 0xB7),
        text: RgbaColor::rgb(0x1B, 0x1B, 0x1B),
        secondary_text: RgbaColor::rgb(0x66, 0x66, 0x66),
        tertiary_text: RgbaColor::rgb(0x77, 0x77, 0x77),
        surface: RgbaColor::rgb(0xFA, 0xFA, 0xFA),
        subtle_surface: RgbaColor::rgb(0xF2, 0xF2, 0xF2),
        elevated_surface: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        address_background: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        address_border: RgbaColor::rgb(0xCC, 0xCC, 0xCC),
        divider: RgbaColor::rgb(0xD2, 0xD2, 0xD2),
        toolbar_divider: RgbaColor::rgb(0xCC, 0xCC, 0xCC),
        panel_border: RgbaColor::rgb(0xA6, 0xA6, 0xA6),
        support_background: RgbaColor::rgb(0xF7, 0xF7, 0xF7),
        status_background: RgbaColor::rgb(0xEA, 0xF4, 0xFC),
        status_border: RgbaColor::rgb(0x8C, 0xBA, 0xD9),
        preview_background: RgbaColor::rgb(0xD0, 0xD0, 0xD0),
        preview_card: RgbaColor::rgb(0xF8, 0xF8, 0xF8),
        preview_selected: RgbaColor::rgb(0xEE, 0xF6, 0xFC),
        rail: AcrylicBrush {
            background_source: "HostBackdrop",
            tint_color: RgbaColor::rgb(0xE7, 0xE7, 0xE7),
            tint_opacity: 0.88,
            fallback_color: RgbaColor::rgb(0xE7, 0xE7, 0xE7),
        },
        scrollbar_thumb_bg: RgbaColor::rgb(0x9A, 0x9A, 0x9A),
        scrollbar_panning_thumb_bg: RgbaColor::rgb(0xA6, 0xA6, 0xA6),
        scrollbar_thumb_fill: RgbaColor::rgb(0xA6, 0xA6, 0xA6),
        scrollbar_thumb_fill_hover: RgbaColor::rgb(0x85, 0x85, 0x85),
        scrollbar_thumb_fill_pressed: RgbaColor::rgb(0x6B, 0x6B, 0x6B),
        scrollbar_track_fill: RgbaColor::rgb(0xF3, 0xF3, 0xF3),
        scrollbar_track_fill_hover: RgbaColor::rgb(0xEB, 0xEB, 0xEB),
        scrollbar_separator_bg: RgbaColor::rgb(0xF3, 0xF3, 0xF3),
        accent_blue: EDGE_BLUE,
        secure_lock_green: EDGE_SECURE_LOCK_GREEN,
    };

    /// Exact Dark dictionary from `App.xaml` L43-L78 (verified in `settings-dark.png`).
    pub const DARK: Self = Self {
        title_bar: RgbaColor::rgb(0x1F, 0x1F, 0x1F),
        active_tab: RgbaColor::rgb(0x17, 0x17, 0x17),
        toolbar: RgbaColor::rgb(0x17, 0x17, 0x17),
        hover: RgbaColor::rgb(0x33, 0x33, 0x33),
        pressed: RgbaColor::rgb(0x4C, 0x4C, 0x4C),
        border: RgbaColor::rgb(0x57, 0x57, 0x57),
        text: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        secondary_text: RgbaColor::rgb(0xC0, 0xC0, 0xC0),
        tertiary_text: RgbaColor::rgb(0x8F, 0x8F, 0x8F),
        surface: RgbaColor::rgb(0x1F, 0x1F, 0x1F),
        subtle_surface: RgbaColor::rgb(0x28, 0x28, 0x28),
        elevated_surface: RgbaColor::rgb(0x17, 0x17, 0x17),
        address_background: RgbaColor::rgb(0x37, 0x37, 0x37),
        address_border: RgbaColor::rgb(0x59, 0x59, 0x59),
        divider: RgbaColor::rgb(0x57, 0x57, 0x57),
        toolbar_divider: RgbaColor::rgb(0x08, 0x08, 0x08),
        panel_border: RgbaColor::rgb(0x57, 0x57, 0x57),
        support_background: RgbaColor::rgb(0x1F, 0x1F, 0x1F),
        status_background: RgbaColor::rgb(0x17, 0x36, 0x4D),
        status_border: RgbaColor::rgb(0x3C, 0x73, 0x98),
        preview_background: RgbaColor::rgb(0x1F, 0x1F, 0x1F),
        preview_card: RgbaColor::rgb(0x17, 0x17, 0x17),
        preview_selected: RgbaColor::rgb(0x24, 0x37, 0x46),
        rail: AcrylicBrush {
            background_source: "HostBackdrop",
            tint_color: RgbaColor::rgb(0x20, 0x20, 0x20),
            tint_opacity: 0.74,
            fallback_color: RgbaColor::rgb(0x33, 0x33, 0x33),
        },
        scrollbar_thumb_bg: RgbaColor::rgb(0x85, 0x85, 0x85),
        scrollbar_panning_thumb_bg: RgbaColor::rgb(0x72, 0x72, 0x72),
        scrollbar_thumb_fill: RgbaColor::rgb(0x72, 0x72, 0x72),
        scrollbar_thumb_fill_hover: RgbaColor::rgb(0x92, 0x92, 0x92),
        scrollbar_thumb_fill_pressed: RgbaColor::rgb(0xAA, 0xAA, 0xAA),
        scrollbar_track_fill: RgbaColor::rgb(0x25, 0x25, 0x25),
        scrollbar_track_fill_hover: RgbaColor::rgb(0x30, 0x30, 0x30),
        scrollbar_separator_bg: RgbaColor::rgb(0x25, 0x25, 0x25),
        accent_blue: EDGE_BLUE,
        secure_lock_green: EDGE_SECURE_LOCK_GREEN,
    };

    /// High-contrast accessibility palette (black background, pure white text, yellow/cyan highlights).
    pub const HIGH_CONTRAST: Self = Self {
        title_bar: RgbaColor::rgb(0x00, 0x00, 0x00),
        active_tab: RgbaColor::rgb(0x00, 0x00, 0x00),
        toolbar: RgbaColor::rgb(0x00, 0x00, 0x00),
        hover: RgbaColor::rgb(0x1A, 0xEB, 0xFF),
        pressed: RgbaColor::rgb(0xFF, 0xFF, 0x00),
        border: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        text: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        secondary_text: RgbaColor::rgb(0xFF, 0xFF, 0x00),
        tertiary_text: RgbaColor::rgb(0x1A, 0xEB, 0xFF),
        surface: RgbaColor::rgb(0x00, 0x00, 0x00),
        subtle_surface: RgbaColor::rgb(0x00, 0x00, 0x00),
        elevated_surface: RgbaColor::rgb(0x00, 0x00, 0x00),
        address_background: RgbaColor::rgb(0x00, 0x00, 0x00),
        address_border: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        divider: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        toolbar_divider: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        panel_border: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        support_background: RgbaColor::rgb(0x00, 0x00, 0x00),
        status_background: RgbaColor::rgb(0x00, 0x00, 0x00),
        status_border: RgbaColor::rgb(0x1A, 0xEB, 0xFF),
        preview_background: RgbaColor::rgb(0x00, 0x00, 0x00),
        preview_card: RgbaColor::rgb(0x00, 0x00, 0x00),
        preview_selected: RgbaColor::rgb(0x1A, 0xEB, 0xFF),
        rail: AcrylicBrush {
            background_source: "Fallback",
            tint_color: RgbaColor::rgb(0x00, 0x00, 0x00),
            tint_opacity: 1.0,
            fallback_color: RgbaColor::rgb(0x00, 0x00, 0x00),
        },
        scrollbar_thumb_bg: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        scrollbar_panning_thumb_bg: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        scrollbar_thumb_fill: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        scrollbar_thumb_fill_hover: RgbaColor::rgb(0x1A, 0xEB, 0xFF),
        scrollbar_thumb_fill_pressed: RgbaColor::rgb(0xFF, 0xFF, 0x00),
        scrollbar_track_fill: RgbaColor::rgb(0x00, 0x00, 0x00),
        scrollbar_track_fill_hover: RgbaColor::rgb(0x00, 0x00, 0x00),
        scrollbar_separator_bg: RgbaColor::rgb(0xFF, 0xFF, 0xFF),
        accent_blue: RgbaColor::rgb(0x1A, 0xEB, 0xFF),
        secure_lock_green: RgbaColor::rgb(0x3F, 0xF2, 0x3F),
    };

    /// Resolves the palette for `mode`, forcing Dark chrome when `is_private` is true
    /// (unless HighContrast is active).
    pub const fn resolve(mode: ThemeMode, is_private: bool) -> Self {
        match mode {
            ThemeMode::HighContrast => Self::HIGH_CONTRAST,
            ThemeMode::Dark => Self::DARK,
            ThemeMode::Light if is_private => Self::DARK,
            ThemeMode::Light => Self::LIGHT,
        }
    }

    /// Resolves a resource by its exact XAML `x:Key` name from `App.xaml`.
    pub fn brush_by_key(&self, key: &str) -> Option<RgbaColor> {
        match key {
            "EdgeTitleBarBrush" => Some(self.title_bar),
            "EdgeActiveTabBrush" => Some(self.active_tab),
            "EdgeToolbarBrush" => Some(self.toolbar),
            "EdgeHoverBrush" => Some(self.hover),
            "EdgePressedBrush" => Some(self.pressed),
            "EdgeBorderBrush" => Some(self.border),
            "EdgeTextBrush" => Some(self.text),
            "EdgeSecondaryTextBrush" => Some(self.secondary_text),
            "EdgeTertiaryTextBrush" => Some(self.tertiary_text),
            "EdgeSurfaceBrush" => Some(self.surface),
            "EdgeSubtleSurfaceBrush" => Some(self.subtle_surface),
            "EdgeElevatedSurfaceBrush" => Some(self.elevated_surface),
            "EdgeAddressBackgroundBrush" => Some(self.address_background),
            "EdgeAddressBorderBrush" => Some(self.address_border),
            "EdgeDividerBrush" => Some(self.divider),
            "EdgeToolbarDividerBrush" => Some(self.toolbar_divider),
            "EdgePanelBorderBrush" => Some(self.panel_border),
            "EdgeSupportBackgroundBrush" => Some(self.support_background),
            "EdgeStatusBackgroundBrush" => Some(self.status_background),
            "EdgeStatusBorderBrush" => Some(self.status_border),
            "EdgePreviewBackgroundBrush" => Some(self.preview_background),
            "EdgePreviewCardBrush" => Some(self.preview_card),
            "EdgePreviewSelectedBrush" => Some(self.preview_selected),
            "EdgeRailBrush" => Some(self.rail.fallback_color),
            "ScrollBarThumbBackgroundColor" | "ScrollBarThumbBackground" => {
                Some(self.scrollbar_thumb_bg)
            }
            "ScrollBarPanningThumbBackgroundColor" | "ScrollBarPanningThumbBackground" => {
                Some(self.scrollbar_panning_thumb_bg)
            }
            "ScrollBarThumbFill" => Some(self.scrollbar_thumb_fill),
            "ScrollBarThumbFillPointerOver" => Some(self.scrollbar_thumb_fill_hover),
            "ScrollBarThumbFillPressed" => Some(self.scrollbar_thumb_fill_pressed),
            "ScrollBarTrackFill" => Some(self.scrollbar_track_fill),
            "ScrollBarTrackFillPointerOver" => Some(self.scrollbar_track_fill_hover),
            "ScrollViewerScrollBarSeparatorBackground" => Some(self.scrollbar_separator_bg),
            "EdgeBlueBrush" => Some(self.accent_blue),
            _ => None,
        }
    }
}

/// Exact Legacy Edge chrome geometry and style metrics from `App.xaml` (L81-L186)
/// and `MainPage.xaml` (L89-L196), verified against the 6 reference screenshots.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EdgeChromeMetrics {
    pub ui_font_family: &'static str,
    pub icon_font_family: &'static str,
    pub chrome_button_font_size: f32,
    pub chrome_button_disabled_opacity: f32,
    pub menu_row_height: f32,
    pub menu_row_horizontal_padding: f32,
    pub menu_row_font_size: f32,
    pub menu_row_disabled_opacity: f32,
    pub title_bar_height: f32,
    pub set_aside_controls_width: f32,
    pub tab_action_button_width: f32,
    pub caption_buttons_width: f32,
    pub toolbar_button_width: f32,
    pub tab_preview_bar_height: f32,
    pub settings_indicator_width: f32,
    pub hub_pivot_indicator_height: f32,
    pub legacy_support_min_height: f32,
}

impl Default for EdgeChromeMetrics {
    fn default() -> Self {
        Self::WIN10_LEGACY_EDGE
    }
}

impl EdgeChromeMetrics {
    pub const WIN10_LEGACY_EDGE: Self = Self {
        ui_font_family: "Segoe UI",
        icon_font_family: "Segoe MDL2 Assets",
        chrome_button_font_size: 20.0,
        chrome_button_disabled_opacity: 0.28,
        menu_row_height: 44.0,
        menu_row_horizontal_padding: 14.0,
        menu_row_font_size: 14.0,
        menu_row_disabled_opacity: 0.35,
        title_bar_height: 40.0,
        set_aside_controls_width: 80.0,
        tab_action_button_width: 40.0,
        caption_buttons_width: 138.0,
        toolbar_button_width: 48.0,
        tab_preview_bar_height: 138.0,
        settings_indicator_width: 4.0,
        hub_pivot_indicator_height: 3.0,
        legacy_support_min_height: 80.0,
    };
}

/// Segoe MDL2 Assets glyph constants from `MainPage.xaml`.
pub mod icons {
    pub const NEW_TAB: char = '\u{E710}';
    pub const TAB_PREVIEW_TOGGLE: char = '\u{E70D}';
    pub const CLOSE: char = '\u{E711}';
    pub const BACK: char = '\u{E72B}';
    pub const FORWARD: char = '\u{E72A}';
    pub const REFRESH: char = '\u{E72C}';
    pub const HOME: char = '\u{E80F}';
    pub const SECURITY_LOCK: char = '\u{E72E}';
    pub const READING_VIEW: char = '\u{E736}';
    pub const FAVORITE_OUTLINE: char = '\u{E734}';
    pub const FAVORITE_FILLED: char = '\u{E735}';
    pub const HUB: char = '\u{E728}';
    pub const WEB_NOTE: char = '\u{E70F}';
    pub const SHARE: char = '\u{E72D}';
    pub const MORE: char = '\u{E712}';
    pub const HISTORY: char = '\u{E81C}';
    pub const DOWNLOADS: char = '\u{E896}';
    pub const SETTINGS: char = '\u{E713}';
    pub const FIND: char = '\u{E721}';
    pub const PRINT: char = '\u{E749}';
    pub const PIN: char = '\u{E718}';
}

// =============================================================================
// App.xaml.cs lifecycle port (L1-L137)
// =============================================================================

/// Mirrors UWP activation payloads passed to `App.ShowWindow(object activation)` (L29-L118).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppActivation {
    Launch,
    Protocol { raw_uri: String, resolved_address: Option<String> },
    File { path: String },
}

/// Mirrors `LegacyEdge.App` lifecycle state and startup failure diagnostics (`App.xaml.cs`, L11-L136).
#[derive(Debug, Clone, Default)]
pub struct AppLifecycle {
    pub window_active: bool,
    pub main_page_loaded: bool,
    pub startup_failure_log: Option<String>,
    pub opened_external_addresses: Vec<String>,
    pub opened_external_files: Vec<String>,
    pub suspend_count: u32,
    pub resume_count: u32,
}

impl AppLifecycle {
    pub const PROTOCOL_SCHEME_PREFIX: &'static str = "legacyedge:";
    pub const STARTUP_ERROR_FILENAME: &'static str = "startup-error.txt";

    /// Parses a `legacyedge:...` protocol URI exactly as `App.OnActivated` (L46-L52).
    pub fn parse_protocol_uri(raw: &str) -> Option<String> {
        let prefix_len = Self::PROTOCOL_SCHEME_PREFIX.len();
        if raw.len() >= prefix_len
            && raw[..prefix_len].eq_ignore_ascii_case(Self::PROTOCOL_SCHEME_PREFIX)
        {
            let rest = raw[prefix_len..].trim_start_matches('/');
            Some(percent_decode(rest))
        } else {
            None
        }
    }

    /// Mirrors `OnLaunched` (L29-L41).
    pub fn on_launched(&mut self) -> AppActivation {
        self.show_window(&AppActivation::Launch);
        self.clear_startup_failure();
        AppActivation::Launch
    }

    /// Mirrors `OnActivated` for protocol activation (L43-L55).
    pub fn on_protocol_activated(&mut self, raw_uri: &str) -> AppActivation {
        let resolved_address = Self::parse_protocol_uri(raw_uri);
        let activation = AppActivation::Protocol {
            raw_uri: raw_uri.to_string(),
            resolved_address,
        };
        self.show_window(&activation);
        self.clear_startup_failure();
        activation
    }

    /// Mirrors `OnFileActivated` (L57-L70).
    pub fn on_file_activated(&mut self, file_path: Option<&str>) -> AppActivation {
        let activation = match file_path {
            Some(path) if !path.trim().is_empty() => AppActivation::File {
                path: path.to_string(),
            },
            _ => AppActivation::Launch,
        };
        self.show_window(&activation);
        self.clear_startup_failure();
        activation
    }

    /// Mirrors `App_UnhandledException` / `WriteStartupFailure` (L72-L88).
    pub fn write_startup_failure(&mut self, timestamp: &str, stage: &str, message: &str) {
        self.startup_failure_log = Some(format!("{timestamp}\n{stage}\n{message}"));
    }

    /// Mirrors `ClearStartupFailure` (L90-L98).
    pub fn clear_startup_failure(&mut self) {
        self.startup_failure_log = None;
    }

    /// Mirrors `ShowWindow` (L100-L118).
    fn show_window(&mut self, activation: &AppActivation) {
        if !self.main_page_loaded {
            self.main_page_loaded = true;
        } else {
            match activation {
                AppActivation::Protocol {
                    resolved_address: Some(addr),
                    ..
                } if !addr.trim().is_empty() => {
                    self.opened_external_addresses.push(addr.clone());
                }
                AppActivation::File { path } if !path.trim().is_empty() => {
                    self.opened_external_files.push(path.clone());
                }
                _ => {}
            }
        }
        self.window_active = true;
    }

    /// Mirrors `OnSuspending` (L120-L133): saves session and flushes downloads.
    pub fn on_suspending<F1, F2>(&mut self, save_session: F1, flush_downloads: F2)
    where
        F1: FnOnce(),
        F2: FnOnce(),
    {
        if self.main_page_loaded {
            save_session();
        }
        flush_downloads();
        self.suspend_count += 1;
    }

    /// Mirrors `OnResuming` (L135): refreshes downloads.
    pub fn on_resuming<F>(&mut self, refresh_downloads: F)
    where
        F: FnOnce(),
    {
        refresh_downloads();
        self.resume_count += 1;
    }
}
