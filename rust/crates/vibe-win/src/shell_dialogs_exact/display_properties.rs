//! Authentic Windows Display Properties (`desk.cpl`) across Windows 3.1
//! through Windows 11.

use super::edition::{DialogButton, DialogButtonId, DialogLifecycle, WindowsEdition};

/// Tabs in Display Properties (`desk.cpl`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DisplayPropertiesTabId {
    Themes,
    Desktop,
    ScreenSaver,
    Appearance,
    Settings,
}

impl DisplayPropertiesTabId {
    pub const ALL: [Self; 5] = [
        Self::Themes,
        Self::Desktop,
        Self::ScreenSaver,
        Self::Appearance,
        Self::Settings,
    ];

    pub const fn title(self, edition: WindowsEdition) -> &'static str {
        match self {
            Self::Themes => "Themes",
            Self::Desktop => {
                if matches!(
                    edition,
                    WindowsEdition::Win31
                        | WindowsEdition::Win95
                        | WindowsEdition::Win98
                        | WindowsEdition::WinMe
                        | WindowsEdition::WinNt4
                        | WindowsEdition::Win2000
                ) {
                    "Background"
                } else {
                    "Desktop"
                }
            }
            Self::ScreenSaver => "Screen Saver",
            Self::Appearance => "Appearance",
            Self::Settings => "Settings",
        }
    }
}

/// Wallpaper placement mode on the `Desktop` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WallpaperPosition {
    Center,
    Tile,
    Stretch,
    Fit,
    Fill,
    Span,
}

impl WallpaperPosition {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Center => "Center",
            Self::Tile => "Tile",
            Self::Stretch => "Stretch",
            Self::Fit => "Fit",
            Self::Fill => "Fill",
            Self::Span => "Span",
        }
    }

    /// Positions supported by a given Windows edition.
    pub fn available_for(edition: WindowsEdition) -> Vec<Self> {
        if edition.is_win16() {
            vec![Self::Center, Self::Tile]
        } else if edition < WindowsEdition::Win7 {
            vec![Self::Center, Self::Tile, Self::Stretch]
        } else if edition == WindowsEdition::Win7 {
            vec![Self::Center, Self::Tile, Self::Stretch, Self::Fit, Self::Fill]
        } else {
            vec![
                Self::Center,
                Self::Tile,
                Self::Stretch,
                Self::Fit,
                Self::Fill,
                Self::Span,
            ]
        }
    }
}

/// Built-in Windows screen savers on the `Screen Saver` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScreenSaverKind {
    None,
    Pipes3D,
    Mystify,
    Starfield,
    Blank,
    Marquee,
    Ribbons,
    Bubbles,
}

impl ScreenSaverKind {
    pub const ALL: [Self; 8] = [
        Self::None,
        Self::Pipes3D,
        Self::Mystify,
        Self::Starfield,
        Self::Blank,
        Self::Marquee,
        Self::Ribbons,
        Self::Bubbles,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::None => "(None)",
            Self::Pipes3D => "3D Pipes",
            Self::Mystify => "Mystify",
            Self::Starfield => "Starfield",
            Self::Blank => "Blank",
            Self::Marquee => "Marquee",
            Self::Ribbons => "Ribbons",
            Self::Bubbles => "Bubbles",
        }
    }
}

/// `Windows and buttons:` visual style on the `Appearance` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VisualStyleKind {
    WindowsClassic,
    XpLunaBlue,
    XpLunaOliveGreen,
    XpLunaSilver,
    WindowsAero,
    WindowsMetro,
    FluentLight,
    FluentDark,
}

impl VisualStyleKind {
    pub const fn label(self) -> &'static str {
        match self {
            Self::WindowsClassic => "Windows Classic style",
            Self::XpLunaBlue => "Windows XP style (Default blue)",
            Self::XpLunaOliveGreen => "Windows XP style (Olive Green)",
            Self::XpLunaSilver => "Windows XP style (Silver)",
            Self::WindowsAero => "Windows Aero",
            Self::WindowsMetro => "Windows Basic / Modern",
            Self::FluentLight => "Windows Fluent Light",
            Self::FluentDark => "Windows Fluent Dark",
        }
    }
}

/// `Color scheme:` dropdown on the `Appearance` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ColorSchemeKind {
    DefaultBlue,
    OliveGreen,
    Silver,
    WindowsStandard,
    WindowsClassic,
    HighContrastBlack,
    HighContrastWhite,
    Teal,
}

impl ColorSchemeKind {
    pub const fn label(self) -> &'static str {
        match self {
            Self::DefaultBlue => "Default (blue)",
            Self::OliveGreen => "Olive Green",
            Self::Silver => "Silver",
            Self::WindowsStandard => "Windows Standard",
            Self::WindowsClassic => "Windows Classic",
            Self::HighContrastBlack => "High Contrast Black",
            Self::HighContrastWhite => "High Contrast White",
            Self::Teal => "Teal",
        }
    }
}

/// `Font size:` dropdown on the `Appearance` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DisplayFontSize {
    Normal,
    LargeFonts,
    ExtraLargeFonts,
}

impl DisplayFontSize {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Normal => "Normal",
            Self::LargeFonts => "Large Fonts",
            Self::ExtraLargeFonts => "Extra Large Fonts",
        }
    }
}

/// Screen resolution entry controlled by the `Settings` tab slider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DisplayResolution {
    pub width: u32,
    pub height: u32,
}

impl DisplayResolution {
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }

    pub fn label(self) -> String {
        format!("{} by {} pixels", self.width, self.height)
    }
}

/// Color quality bit depth on the `Settings` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ColorQuality {
    Bits4,
    Bits8,
    Bits16,
    Bits32,
}

impl ColorQuality {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Bits4 => "16 Colors (4 bit)",
            Self::Bits8 => "256 Colors (8 bit)",
            Self::Bits16 => "Medium (16 bit)",
            Self::Bits32 => "Highest (32 bit)",
        }
    }

    pub const fn bpp(self) -> u8 {
        match self {
            Self::Bits4 => 4,
            Self::Bits8 => 8,
            Self::Bits16 => 16,
            Self::Bits32 => 32,
        }
    }
}

/// Named desktop theme preset on the `Themes` tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayThemePreset {
    pub name: String,
    pub wallpaper: String,
    pub wallpaper_position: WallpaperPosition,
    pub background_rgb: (u8, u8, u8),
    pub visual_style: VisualStyleKind,
    pub color_scheme: ColorSchemeKind,
}

/// Editable display settings state across all 5 tabs of `desk.cpl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplaySettingsState {
    pub selected_theme: String,
    pub wallpaper: String,
    pub wallpaper_position: WallpaperPosition,
    pub background_rgb: (u8, u8, u8),
    pub screen_saver: ScreenSaverKind,
    pub screen_saver_wait_minutes: u32,
    pub screen_saver_password_protect: bool,
    pub visual_style: VisualStyleKind,
    pub color_scheme: ColorSchemeKind,
    pub font_size: DisplayFontSize,
    pub resolution_index: usize,
    pub color_quality: ColorQuality,
}

/// Complete Display Properties (`desk.cpl`) dialog state.
#[derive(Debug, Clone)]
pub struct DisplayPropertiesDialog {
    pub edition: WindowsEdition,
    pub tabs: Vec<DisplayPropertiesTabId>,
    pub active_tab: DisplayPropertiesTabId,
    pub themes: Vec<DisplayThemePreset>,
    pub wallpapers: Vec<String>,
    pub resolutions: Vec<DisplayResolution>,
    pub available_color_qualities: Vec<ColorQuality>,
    pub settings: DisplaySettingsState,
    pub previewing_screen_saver: bool,
    pub dirty: bool,
    pub lifecycle: DialogLifecycle,
    committed: DisplaySettingsState,
}

impl DisplayPropertiesDialog {
    /// Open Display Properties (`desk.cpl`) for the given Windows edition.
    pub fn new(edition: WindowsEdition) -> Self {
        let themes = build_themes();
        let wallpapers = vec![
            "(None)".to_string(),
            "Bliss".to_string(),
            "Azul".to_string(),
            "Autumn".to_string(),
            "Clouds".to_string(),
            "Harmony".to_string(),
            "Windows 7 Harmony".to_string(),
            "Hero".to_string(),
            "Bloom".to_string(),
            "Forest".to_string(),
        ];
        let resolutions = vec![
            DisplayResolution::new(640, 480),
            DisplayResolution::new(800, 600),
            DisplayResolution::new(1024, 768),
            DisplayResolution::new(1280, 720),
            DisplayResolution::new(1280, 1024),
            DisplayResolution::new(1366, 768),
            DisplayResolution::new(1600, 900),
            DisplayResolution::new(1920, 1080),
            DisplayResolution::new(2560, 1440),
        ];
        let available_color_qualities = if edition.is_win16() {
            vec![ColorQuality::Bits4, ColorQuality::Bits8]
        } else if edition.is_win9x() || edition == WindowsEdition::WinNt4 {
            vec![
                ColorQuality::Bits8,
                ColorQuality::Bits16,
                ColorQuality::Bits32,
            ]
        } else {
            vec![ColorQuality::Bits16, ColorQuality::Bits32]
        };

        let (theme_name, default_res_idx, default_bpp) = match edition {
            WindowsEdition::Win31 => ("Windows Classic", 0, ColorQuality::Bits8),
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4 => ("Windows Classic", 1, ColorQuality::Bits16),
            WindowsEdition::Win2000 => ("Windows Classic", 2, ColorQuality::Bits32),
            WindowsEdition::WinXp => ("Windows XP", 2, ColorQuality::Bits32),
            WindowsEdition::WinVista => ("Windows Vista", 3, ColorQuality::Bits32),
            WindowsEdition::Win7 => ("Windows 7", 5, ColorQuality::Bits32),
            WindowsEdition::Win8 | WindowsEdition::Win81 => ("Windows 8", 7, ColorQuality::Bits32),
            WindowsEdition::Win10 => ("Windows 10", 7, ColorQuality::Bits32),
            WindowsEdition::Win11 => ("Windows 11", 7, ColorQuality::Bits32),
        };

        let preset = themes
            .iter()
            .find(|t| t.name == theme_name)
            .cloned()
            .unwrap_or_else(|| themes[0].clone());

        let settings = DisplaySettingsState {
            selected_theme: preset.name,
            wallpaper: preset.wallpaper,
            wallpaper_position: preset.wallpaper_position,
            background_rgb: preset.background_rgb,
            screen_saver: ScreenSaverKind::None,
            screen_saver_wait_minutes: 10,
            screen_saver_password_protect: false,
            visual_style: preset.visual_style,
            color_scheme: preset.color_scheme,
            font_size: DisplayFontSize::Normal,
            resolution_index: default_res_idx,
            color_quality: default_bpp,
        };

        Self {
            edition,
            tabs: DisplayPropertiesTabId::ALL.to_vec(),
            active_tab: DisplayPropertiesTabId::Themes,
            themes,
            wallpapers,
            resolutions,
            available_color_qualities,
            committed: settings.clone(),
            settings,
            previewing_screen_saver: false,
            dirty: false,
            lifecycle: DialogLifecycle::Open,
        }
    }

    /// Authentic window title for this edition.
    pub const fn title(&self) -> &'static str {
        if self.edition.is_win16() {
            "Desktop"
        } else {
            "Display Properties"
        }
    }

    /// Switch active tab.
    pub fn select_tab(&mut self, tab: DisplayPropertiesTabId) {
        self.active_tab = tab;
    }

    /// Footer buttons (`OK`, `Cancel`, `Apply`).
    pub fn buttons(&self) -> Vec<DialogButton> {
        vec![
            DialogButton::new(DialogButtonId::Ok, "OK", true, true),
            DialogButton::new(DialogButtonId::Cancel, "Cancel", true, false),
            DialogButton::new(DialogButtonId::Apply, "Apply", self.dirty, false),
        ]
    }

    /// Select a named theme on the `Themes` tab, updating wallpaper and appearance.
    pub fn select_theme(&mut self, theme_name: &str) -> bool {
        if let Some(preset) = self.themes.iter().find(|t| t.name == theme_name).cloned() {
            self.settings.selected_theme = preset.name;
            self.settings.wallpaper = preset.wallpaper;
            self.settings.wallpaper_position = preset.wallpaper_position;
            self.settings.background_rgb = preset.background_rgb;
            self.settings.visual_style = preset.visual_style;
            self.settings.color_scheme = preset.color_scheme;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    /// Select wallpaper on the `Desktop` tab.
    pub fn set_wallpaper(&mut self, wallpaper: impl Into<String>) {
        self.settings.wallpaper = wallpaper.into();
        self.dirty = true;
    }

    /// Set wallpaper placement mode if supported by the current edition.
    pub fn set_wallpaper_position(&mut self, position: WallpaperPosition) -> bool {
        if WallpaperPosition::available_for(self.edition).contains(&position) {
            self.settings.wallpaper_position = position;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    /// Configure the `Screen Saver` tab.
    pub fn set_screen_saver(&mut self, saver: ScreenSaverKind) {
        self.settings.screen_saver = saver;
        self.dirty = true;
    }

    pub fn set_screen_saver_wait_minutes(&mut self, minutes: u32) {
        self.settings.screen_saver_wait_minutes = minutes.clamp(1, 9999);
        self.dirty = true;
    }

    pub fn set_screen_saver_password_protect(&mut self, enabled: bool) {
        self.settings.screen_saver_password_protect = enabled;
        self.dirty = true;
    }

    /// Configure `Appearance` tab visual style, color scheme, and font size.
    pub fn set_visual_style(&mut self, style: VisualStyleKind) {
        self.settings.visual_style = style;
        match style {
            VisualStyleKind::XpLunaBlue => self.settings.color_scheme = ColorSchemeKind::DefaultBlue,
            VisualStyleKind::XpLunaOliveGreen => {
                self.settings.color_scheme = ColorSchemeKind::OliveGreen;
            }
            VisualStyleKind::XpLunaSilver => self.settings.color_scheme = ColorSchemeKind::Silver,
            VisualStyleKind::WindowsClassic => {
                self.settings.color_scheme = ColorSchemeKind::WindowsStandard;
            }
            _ => {}
        }
        self.dirty = true;
    }

    pub fn set_color_scheme(&mut self, scheme: ColorSchemeKind) {
        self.settings.color_scheme = scheme;
        self.dirty = true;
    }

    pub fn set_font_size(&mut self, font_size: DisplayFontSize) {
        self.settings.font_size = font_size;
        self.dirty = true;
    }

    /// Current screen resolution selected by the `Settings` slider.
    pub fn current_resolution(&self) -> DisplayResolution {
        self.resolutions
            .get(self.settings.resolution_index)
            .copied()
            .unwrap_or(DisplayResolution::new(1024, 768))
    }

    /// Move the `Settings` resolution slider to an index.
    pub fn set_resolution_index(&mut self, index: usize) -> bool {
        if index < self.resolutions.len() {
            self.settings.resolution_index = index;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    /// Set `Color quality` (e.g. 16-bit / 32-bit) if supported by the current edition.
    pub fn set_color_quality(&mut self, quality: ColorQuality) -> bool {
        if self.available_color_qualities.contains(&quality) {
            self.settings.color_quality = quality;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    pub fn apply(&mut self) {
        self.committed = self.settings.clone();
        self.dirty = false;
    }

    pub fn accept(&mut self) {
        self.apply();
        self.previewing_screen_saver = false;
        self.lifecycle = DialogLifecycle::Accepted;
    }

    pub fn cancel(&mut self) {
        self.settings = self.committed.clone();
        self.dirty = false;
        self.previewing_screen_saver = false;
        self.lifecycle = DialogLifecycle::Cancelled;
    }
}

fn build_themes() -> Vec<DisplayThemePreset> {
    vec![
        DisplayThemePreset {
            name: "Windows Classic".to_string(),
            wallpaper: "(None)".to_string(),
            wallpaper_position: WallpaperPosition::Center,
            background_rgb: (0, 128, 128),
            visual_style: VisualStyleKind::WindowsClassic,
            color_scheme: ColorSchemeKind::WindowsStandard,
        },
        DisplayThemePreset {
            name: "Windows XP".to_string(),
            wallpaper: "Bliss".to_string(),
            wallpaper_position: WallpaperPosition::Stretch,
            background_rgb: (0, 78, 152),
            visual_style: VisualStyleKind::XpLunaBlue,
            color_scheme: ColorSchemeKind::DefaultBlue,
        },
        DisplayThemePreset {
            name: "Windows Vista".to_string(),
            wallpaper: "Harmony".to_string(),
            wallpaper_position: WallpaperPosition::Stretch,
            background_rgb: (0, 78, 152),
            visual_style: VisualStyleKind::WindowsAero,
            color_scheme: ColorSchemeKind::DefaultBlue,
        },
        DisplayThemePreset {
            name: "Windows 7".to_string(),
            wallpaper: "Windows 7 Harmony".to_string(),
            wallpaper_position: WallpaperPosition::Fill,
            background_rgb: (0, 78, 152),
            visual_style: VisualStyleKind::WindowsAero,
            color_scheme: ColorSchemeKind::DefaultBlue,
        },
        DisplayThemePreset {
            name: "Windows 8".to_string(),
            wallpaper: "Harmony".to_string(),
            wallpaper_position: WallpaperPosition::Fill,
            background_rgb: (24, 0, 82),
            visual_style: VisualStyleKind::WindowsMetro,
            color_scheme: ColorSchemeKind::DefaultBlue,
        },
        DisplayThemePreset {
            name: "Windows 10".to_string(),
            wallpaper: "Hero".to_string(),
            wallpaper_position: WallpaperPosition::Fill,
            background_rgb: (0, 120, 215),
            visual_style: VisualStyleKind::FluentLight,
            color_scheme: ColorSchemeKind::DefaultBlue,
        },
        DisplayThemePreset {
            name: "Windows 11".to_string(),
            wallpaper: "Bloom".to_string(),
            wallpaper_position: WallpaperPosition::Fill,
            background_rgb: (0, 103, 192),
            visual_style: VisualStyleKind::FluentLight,
            color_scheme: ColorSchemeKind::DefaultBlue,
        },
    ]
}
