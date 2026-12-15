//! Interactive state machine and catalog data for Windows Display Properties
//! (`desk.cpl`) and Personalization across Windows 95 through Windows 11.
//!
//! PORT-REF: desk.cpl:desknt5/desk.rc:IDS_TAB_THEMES
//! PORT-REF: desk.cpl:desknt5/backdlg.cpp:BackgroundDlgProc
//! PORT-REF: themeui.dll:themeui/themepg.cpp:CThemePage
//! PORT-REF: themeui.dll:themeui/baseappearpg.cpp:CBaseAppearancePage
//! PORT-REF: themeui.dll:themeui/screensaverpg.cpp:CScreenSaverPg
//! PORT-REF: themeui.dll:themeui/settingspg.cpp:CDisplaySettingsPage

use crate::recomp::modern::{settings_win10, settings_win11};
use super::render::compute_hit_regions;
use super::{Rect, Rgba};

/// Supported Windows editions for Display Properties and Personalization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DisplayEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl DisplayEdition {
    pub const ALL: [DisplayEdition; 10] = [
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXp,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    pub const fn is_classic_property_sheet(self) -> bool {
        matches!(
            self,
            Self::Win95
                | Self::Win98
                | Self::WinMe
                | Self::WinNt4
                | Self::Win2000
                | Self::WinXp
        )
    }

    pub const fn is_xp(self) -> bool {
        matches!(self, Self::WinXp)
    }

    pub const fn is_aero_personalization(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81)
    }

    pub const fn is_fluent_settings(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn window_title(self) -> &'static str {
        if self.is_classic_property_sheet() {
            "Display Properties"
        } else if self.is_aero_personalization() {
            "Personalization"
        } else {
            "Settings"
        }
    }

    pub const fn default_wallpaper_index(self) -> usize {
        match self {
            Self::Win95 | Self::WinNt4 => 0,
            Self::Win98 | Self::WinMe => 1,
            Self::Win2000 => 2,
            Self::WinXp => 3,
            Self::Win7 => 4,
            Self::Win81 => 8,
            Self::Win10 => 5,
            Self::Win11 => 6,
        }
    }

    pub const fn default_color_scheme_index(self) -> usize {
        match self {
            Self::WinXp => 1,
            _ => 0,
        }
    }

    pub const fn default_resolution_index(self) -> usize {
        match self {
            Self::Win95 | Self::WinNt4 => 1,
            Self::Win98 | Self::WinMe | Self::Win2000 | Self::WinXp => 2,
            Self::Win7 | Self::Win81 => 3,
            Self::Win10 | Self::Win11 => 6,
        }
    }
}

/// Five tabs of the `desk.cpl` `SysTabControl32` property sheet.
///
/// PORT-REF: desk.cpl:desknt5/desk.rc:IDS_TAB_THEMES
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DisplayTab {
    Themes,
    Desktop,
    ScreenSaver,
    Appearance,
    Settings,
}

impl DisplayTab {
    pub const ALL: [DisplayTab; 5] = [
        Self::Themes,
        Self::Desktop,
        Self::ScreenSaver,
        Self::Appearance,
        Self::Settings,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Themes => "Themes",
            Self::Desktop => "Desktop",
            Self::ScreenSaver => "Screen Saver",
            Self::Appearance => "Appearance",
            Self::Settings => "Settings",
        }
    }

    pub const fn dialog_id(self) -> &'static str {
        match self {
            Self::Themes => "DLG_THEMESPG",
            Self::Desktop => "DLG_BACKGROUND",
            Self::ScreenSaver => "DLG_SCREENSAVER",
            Self::Appearance => "DLG_APPEARANCEPG",
            Self::Settings => "DLG_SINGLEMONITOR",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            Self::Themes => 0,
            Self::Desktop => 1,
            Self::ScreenSaver => 2,
            Self::Appearance => 3,
            Self::Settings => 4,
        }
    }

    pub const fn from_index(idx: usize) -> Self {
        match idx {
            0 => Self::Themes,
            1 => Self::Desktop,
            2 => Self::ScreenSaver,
            3 => Self::Appearance,
            _ => Self::Settings,
        }
    }
}

/// Wallpaper placement mode on the desktop preview.
///
/// PORT-REF: desk.cpl:desknt5/backdlg.cpp:IDC_TILE
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WallpaperPosition {
    Center,
    Tile,
    Stretch,
}

impl WallpaperPosition {
    pub const ALL: [WallpaperPosition; 3] = [Self::Center, Self::Tile, Self::Stretch];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Center => "Center",
            Self::Tile => "Tile",
            Self::Stretch => "Stretch",
        }
    }
}

/// Visual motif rendered inside the live preview monitor for each wallpaper.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WallpaperPattern {
    Solid,
    Clouds,
    BlissHills,
    AeroBloom,
    FluentHero,
    Win11Bloom,
    GeometricTiles,
    SunsetHorizon,
}

/// Built-in wallpaper catalog entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WallpaperSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub primary: Rgba,
    pub secondary: Rgba,
    pub accent: Rgba,
    pub pattern: WallpaperPattern,
}

pub const WALLPAPERS: [WallpaperSpec; 9] = [
    WallpaperSpec {
        id: "none",
        name: "(None)",
        primary: Rgba::from_hex(0x008080),
        secondary: Rgba::from_hex(0x008080),
        accent: Rgba::from_hex(0x006060),
        pattern: WallpaperPattern::Solid,
    },
    WallpaperSpec {
        id: "clouds",
        name: "Clouds",
        primary: Rgba::from_hex(0x4E94E0),
        secondary: Rgba::from_hex(0x9BC9F6),
        accent: Rgba::from_hex(0xFFFFFF),
        pattern: WallpaperPattern::Clouds,
    },
    WallpaperSpec {
        id: "win2k_blue",
        name: "Windows 2000",
        primary: Rgba::from_hex(0x3A6EA5),
        secondary: Rgba::from_hex(0x3A6EA5),
        accent: Rgba::from_hex(0x699CD1),
        pattern: WallpaperPattern::Solid,
    },
    WallpaperSpec {
        id: "bliss",
        name: "Bliss",
        primary: Rgba::from_hex(0x2B6FD6),
        secondary: Rgba::from_hex(0x4E9A2F),
        accent: Rgba::from_hex(0x7AB4F5),
        pattern: WallpaperPattern::BlissHills,
    },
    WallpaperSpec {
        id: "win7_harmony",
        name: "Harmony",
        primary: Rgba::from_hex(0x0B4F9C),
        secondary: Rgba::from_hex(0x33A6E8),
        accent: Rgba::from_hex(0x9CE8FF),
        pattern: WallpaperPattern::AeroBloom,
    },
    WallpaperSpec {
        id: "win10_hero",
        name: "Hero",
        primary: Rgba::from_hex(0x061A3A),
        secondary: Rgba::from_hex(0x147AE0),
        accent: Rgba::from_hex(0x6AD8FF),
        pattern: WallpaperPattern::FluentHero,
    },
    WallpaperSpec {
        id: "win11_bloom",
        name: "Bloom",
        primary: Rgba::from_hex(0x0A1633),
        secondary: Rgba::from_hex(0x1A6EF0),
        accent: Rgba::from_hex(0x7CCBFF),
        pattern: WallpaperPattern::Win11Bloom,
    },
    WallpaperSpec {
        id: "autumn",
        name: "Autumn",
        primary: Rgba::from_hex(0xB84A24),
        secondary: Rgba::from_hex(0xE89B35),
        accent: Rgba::from_hex(0xF5D278),
        pattern: WallpaperPattern::SunsetHorizon,
    },
    WallpaperSpec {
        id: "win81_lines",
        name: "Lines and Colors",
        primary: Rgba::from_hex(0x008272),
        secondary: Rgba::from_hex(0x0078D7),
        accent: Rgba::from_hex(0xE3008C),
        pattern: WallpaperPattern::GeometricTiles,
    },
];

/// Color scheme palette rendered in the live Appearance and Themes preview.
///
/// PORT-REF: themeui.dll:themeui/resource.rc:IDS_LEGACYSCHEME_NAME
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ColorSchemeSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub desktop_bg: Rgba,
    pub active_caption_left: Rgba,
    pub active_caption_right: Rgba,
    pub active_caption_text: Rgba,
    pub inactive_caption_left: Rgba,
    pub inactive_caption_right: Rgba,
    pub inactive_caption_text: Rgba,
    pub window_bg: Rgba,
    pub window_text: Rgba,
    pub button_face: Rgba,
    pub button_highlight: Rgba,
    pub button_shadow: Rgba,
}

pub const COLOR_SCHEMES: [ColorSchemeSpec; 8] = [
    ColorSchemeSpec {
        id: "windows_standard",
        name: "Windows Standard",
        desktop_bg: Rgba::from_hex(0x3A6EA5),
        active_caption_left: Rgba::from_hex(0x0A246A),
        active_caption_right: Rgba::from_hex(0xA6CAF0),
        active_caption_text: Rgba::from_hex(0xFFFFFF),
        inactive_caption_left: Rgba::from_hex(0x808080),
        inactive_caption_right: Rgba::from_hex(0xC0C0C0),
        inactive_caption_text: Rgba::from_hex(0xD4D0C8),
        window_bg: Rgba::from_hex(0xFFFFFF),
        window_text: Rgba::from_hex(0x000000),
        button_face: Rgba::from_hex(0xD4D0C8),
        button_highlight: Rgba::from_hex(0xFFFFFF),
        button_shadow: Rgba::from_hex(0x808080),
    },
    ColorSchemeSpec {
        id: "luna_blue",
        name: "Default (blue)",
        desktop_bg: Rgba::from_hex(0x3E8BE6),
        active_caption_left: Rgba::from_hex(0x0054E3),
        active_caption_right: Rgba::from_hex(0x3D95FF),
        active_caption_text: Rgba::from_hex(0xFFFFFF),
        inactive_caption_left: Rgba::from_hex(0x7A96DF),
        inactive_caption_right: Rgba::from_hex(0x9DB9EB),
        inactive_caption_text: Rgba::from_hex(0xD8E4F8),
        window_bg: Rgba::from_hex(0xFFFFFF),
        window_text: Rgba::from_hex(0x000000),
        button_face: Rgba::from_hex(0xECE9D8),
        button_highlight: Rgba::from_hex(0xFFFFFF),
        button_shadow: Rgba::from_hex(0xACA899),
    },
    ColorSchemeSpec {
        id: "luna_olive",
        name: "Olive Green",
        desktop_bg: Rgba::from_hex(0x526B3E),
        active_caption_left: Rgba::from_hex(0x748D56),
        active_caption_right: Rgba::from_hex(0xA9C18A),
        active_caption_text: Rgba::from_hex(0xFFFFFF),
        inactive_caption_left: Rgba::from_hex(0xA6B094),
        inactive_caption_right: Rgba::from_hex(0xC8CFBA),
        inactive_caption_text: Rgba::from_hex(0xF2F5EC),
        window_bg: Rgba::from_hex(0xFFFFFF),
        window_text: Rgba::from_hex(0x000000),
        button_face: Rgba::from_hex(0xF3F2E7),
        button_highlight: Rgba::from_hex(0xFFFFFF),
        button_shadow: Rgba::from_hex(0xA5A28B),
    },
    ColorSchemeSpec {
        id: "luna_silver",
        name: "Silver",
        desktop_bg: Rgba::from_hex(0x4E5C73),
        active_caption_left: Rgba::from_hex(0x888EA2),
        active_caption_right: Rgba::from_hex(0xCFD3DF),
        active_caption_text: Rgba::from_hex(0x000000),
        inactive_caption_left: Rgba::from_hex(0xB8BCC8),
        inactive_caption_right: Rgba::from_hex(0xDCE0EA),
        inactive_caption_text: Rgba::from_hex(0x555866),
        window_bg: Rgba::from_hex(0xFFFFFF),
        window_text: Rgba::from_hex(0x000000),
        button_face: Rgba::from_hex(0xE0DFE3),
        button_highlight: Rgba::from_hex(0xFFFFFF),
        button_shadow: Rgba::from_hex(0x9D9DA1),
    },
    ColorSchemeSpec {
        id: "desert",
        name: "Desert",
        desktop_bg: Rgba::from_hex(0xA28D68),
        active_caption_left: Rgba::from_hex(0x008080),
        active_caption_right: Rgba::from_hex(0x52B0A0),
        active_caption_text: Rgba::from_hex(0xFFFFFF),
        inactive_caption_left: Rgba::from_hex(0xA28D68),
        inactive_caption_right: Rgba::from_hex(0xC6B79B),
        inactive_caption_text: Rgba::from_hex(0xF0E8D8),
        window_bg: Rgba::from_hex(0xFFFFFF),
        window_text: Rgba::from_hex(0x000000),
        button_face: Rgba::from_hex(0xD5CCBB),
        button_highlight: Rgba::from_hex(0xEAE6DD),
        button_shadow: Rgba::from_hex(0xA28D68),
    },
    ColorSchemeSpec {
        id: "eggplant",
        name: "Eggplant",
        desktop_bg: Rgba::from_hex(0x400040),
        active_caption_left: Rgba::from_hex(0x588078),
        active_caption_right: Rgba::from_hex(0x80A8A0),
        active_caption_text: Rgba::from_hex(0xFFFFFF),
        inactive_caption_left: Rgba::from_hex(0x907890),
        inactive_caption_right: Rgba::from_hex(0xB098B0),
        inactive_caption_text: Rgba::from_hex(0xE0D4E0),
        window_bg: Rgba::from_hex(0xFFFFFF),
        window_text: Rgba::from_hex(0x000000),
        button_face: Rgba::from_hex(0xA890A8),
        button_highlight: Rgba::from_hex(0xD4C8D4),
        button_shadow: Rgba::from_hex(0x705870),
    },
    ColorSchemeSpec {
        id: "rainy_day",
        name: "Rainy Day",
        desktop_bg: Rgba::from_hex(0x000000),
        active_caption_left: Rgba::from_hex(0x4F657D),
        active_caption_right: Rgba::from_hex(0x7892AD),
        active_caption_text: Rgba::from_hex(0xFFFFFF),
        inactive_caption_left: Rgba::from_hex(0x788898),
        inactive_caption_right: Rgba::from_hex(0xA0B0C0),
        inactive_caption_text: Rgba::from_hex(0xD8E0E8),
        window_bg: Rgba::from_hex(0xFFFFFF),
        window_text: Rgba::from_hex(0x000000),
        button_face: Rgba::from_hex(0x8399B1),
        button_highlight: Rgba::from_hex(0xC1CCD8),
        button_shadow: Rgba::from_hex(0x4F657D),
    },
    ColorSchemeSpec {
        id: "high_contrast_black",
        name: "High Contrast Black",
        desktop_bg: Rgba::from_hex(0x000000),
        active_caption_left: Rgba::from_hex(0x800080),
        active_caption_right: Rgba::from_hex(0x800080),
        active_caption_text: Rgba::from_hex(0xFFFFFF),
        inactive_caption_left: Rgba::from_hex(0x008000),
        inactive_caption_right: Rgba::from_hex(0x008000),
        inactive_caption_text: Rgba::from_hex(0xFFFFFF),
        window_bg: Rgba::from_hex(0x000000),
        window_text: Rgba::from_hex(0xFFFFFF),
        button_face: Rgba::from_hex(0x000000),
        button_highlight: Rgba::from_hex(0xFFFFFF),
        button_shadow: Rgba::from_hex(0x808080),
    },
];

/// Classic/XP Themes tab presets (`DLG_THEMESPG`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClassicThemePreset {
    pub id: &'static str,
    pub name: &'static str,
    pub wallpaper_index: usize,
    pub color_scheme_index: usize,
}

pub const CLASSIC_THEMES: [ClassicThemePreset; 4] = [
    ClassicThemePreset {
        id: "windows_xp",
        name: "Windows XP",
        wallpaper_index: 3,
        color_scheme_index: 1,
    },
    ClassicThemePreset {
        id: "windows_classic",
        name: "Windows Classic",
        wallpaper_index: 0,
        color_scheme_index: 0,
    },
    ClassicThemePreset {
        id: "windows_xp_olive",
        name: "Windows XP (Olive)",
        wallpaper_index: 7,
        color_scheme_index: 2,
    },
    ClassicThemePreset {
        id: "high_contrast",
        name: "High Contrast Black",
        wallpaper_index: 0,
        color_scheme_index: 7,
    },
];

/// Screen saver options for `DLG_SCREENSAVER` and Win7 Personalization.
///
/// PORT-REF: themeui.dll:themeui/screensaverpg.cpp:CScreenSaverPg
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScreenSaverKind {
    None,
    Starfield,
    Mystify,
    Marquee,
    ThreeDPipes,
    WindowsXpLogo,
    Blank,
}

impl ScreenSaverKind {
    pub const ALL: [ScreenSaverKind; 7] = [
        Self::None,
        Self::Starfield,
        Self::Mystify,
        Self::Marquee,
        Self::ThreeDPipes,
        Self::WindowsXpLogo,
        Self::Blank,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::None => "(None)",
            Self::Starfield => "Starfield",
            Self::Mystify => "Mystify",
            Self::Marquee => "Marquee",
            Self::ThreeDPipes => "3D Pipes",
            Self::WindowsXpLogo => "Windows XP",
            Self::Blank => "Blank",
        }
    }
}

/// Screen resolution entry for the `Settings` tab trackbar (`IDC_SCREENSIZE`).
///
/// PORT-REF: themeui.dll:themeui/settingspg.cpp:CDisplaySettingsPage::_UpdateResolutionSlider
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DisplayResolution {
    pub width: u32,
    pub height: u32,
}

impl DisplayResolution {
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }

    pub fn format_pixels(self) -> String {
        format!("{} by {} pixels", self.width, self.height)
    }

    pub fn format_short(self) -> String {
        format!("{}x{}", self.width, self.height)
    }
}

pub const STANDARD_RESOLUTIONS: [DisplayResolution; 7] = [
    DisplayResolution::new(640, 480),
    DisplayResolution::new(800, 600),
    DisplayResolution::new(1024, 768),
    DisplayResolution::new(1280, 800),
    DisplayResolution::new(1280, 1024),
    DisplayResolution::new(1440, 900),
    DisplayResolution::new(1920, 1080),
];

/// Color quality dropdown values on the `Settings` tab (`IDC_COLORBOX`).
///
/// PORT-REF: themeui.dll:themeui/settingspg.cpp:IDC_COLORBOX
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ColorQuality {
    HighColor16,
    TrueColor32,
}

impl ColorQuality {
    pub const ALL: [ColorQuality; 2] = [Self::HighColor16, Self::TrueColor32];

    pub const fn bits_per_pixel(self) -> u8 {
        match self {
            Self::HighColor16 => 16,
            Self::TrueColor32 => 32,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::HighColor16 => "High Color (16 bit)",
            Self::TrueColor32 => "True Color (32 bit)",
        }
    }
}

/// Left task pane links in Windows 7 / 8.1 Personalization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AeroTaskLink {
    ControlPanelHome,
    ChangeDesktopIcons,
    ChangeMousePointers,
    ChangeAccountPicture,
}

impl AeroTaskLink {
    pub const ALL: [AeroTaskLink; 4] = [
        Self::ControlPanelHome,
        Self::ChangeDesktopIcons,
        Self::ChangeMousePointers,
        Self::ChangeAccountPicture,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::ControlPanelHome => "Control Panel Home",
            Self::ChangeDesktopIcons => "Change desktop icons",
            Self::ChangeMousePointers => "Change mouse pointers",
            Self::ChangeAccountPicture => "Change your account picture",
        }
    }
}

/// Bottom 4 live links in Windows 7 / 8.1 Personalization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AeroBottomLink {
    DesktopBackground,
    WindowColor,
    Sounds,
    ScreenSaver,
}

impl AeroBottomLink {
    pub const ALL: [AeroBottomLink; 4] = [
        Self::DesktopBackground,
        Self::WindowColor,
        Self::Sounds,
        Self::ScreenSaver,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::DesktopBackground => "Desktop Background",
            Self::WindowColor => "Window Color",
            Self::Sounds => "Sounds",
            Self::ScreenSaver => "Screen Saver",
        }
    }
}

/// Active sub-view inside Windows 7 / 8.1 Personalization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AeroSubPage {
    ThemesGallery,
    DesktopBackground,
    WindowColor,
    ScreenSaver,
}

/// Windows 7 / 8.1 Aero Theme Gallery card specification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AeroThemeSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub preview_top: Rgba,
    pub preview_bottom: Rgba,
    pub glass_color_index: usize,
    pub wallpaper_index: usize,
    pub is_classic: bool,
}

pub const AERO_THEMES: [AeroThemeSpec; 7] = [
    AeroThemeSpec {
        id: "windows7",
        name: "Windows 7",
        preview_top: Rgba::from_hex(0x1674C8),
        preview_bottom: Rgba::from_hex(0x5CC8F2),
        glass_color_index: 0,
        wallpaper_index: 4,
        is_classic: false,
    },
    AeroThemeSpec {
        id: "architecture",
        name: "Architecture",
        preview_top: Rgba::from_hex(0x4C5C6E),
        preview_bottom: Rgba::from_hex(0xB8C5D4),
        glass_color_index: 10,
        wallpaper_index: 2,
        is_classic: false,
    },
    AeroThemeSpec {
        id: "characters",
        name: "Characters",
        preview_top: Rgba::from_hex(0xD64933),
        preview_bottom: Rgba::from_hex(0xF6B042),
        glass_color_index: 5,
        wallpaper_index: 7,
        is_classic: false,
    },
    AeroThemeSpec {
        id: "landscapes",
        name: "Landscapes",
        preview_top: Rgba::from_hex(0x2D76B8),
        preview_bottom: Rgba::from_hex(0x63A438),
        glass_color_index: 2,
        wallpaper_index: 3,
        is_classic: false,
    },
    AeroThemeSpec {
        id: "nature",
        name: "Nature",
        preview_top: Rgba::from_hex(0x3D8B40),
        preview_bottom: Rgba::from_hex(0xA4D45C),
        glass_color_index: 3,
        wallpaper_index: 3,
        is_classic: false,
    },
    AeroThemeSpec {
        id: "scenes",
        name: "Scenes",
        preview_top: Rgba::from_hex(0x523D82),
        preview_bottom: Rgba::from_hex(0xD4749E),
        glass_color_index: 8,
        wallpaper_index: 7,
        is_classic: false,
    },
    AeroThemeSpec {
        id: "windows_classic",
        name: "Windows Classic",
        preview_top: Rgba::from_hex(0x0A246A),
        preview_bottom: Rgba::from_hex(0x3A6EA5),
        glass_color_index: 11,
        wallpaper_index: 0,
        is_classic: true,
    },
];

/// Windows 7 / 8.1 Aero Glass color swatch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AeroGlassColorSpec {
    pub name: &'static str,
    pub color: Rgba,
}

pub const AERO_GLASS_COLORS: [AeroGlassColorSpec; 12] = [
    AeroGlassColorSpec {
        name: "Sky",
        color: Rgba::from_hex(0x74B8FC),
    },
    AeroGlassColorSpec {
        name: "Twilight",
        color: Rgba::from_hex(0x385EA8),
    },
    AeroGlassColorSpec {
        name: "Sea",
        color: Rgba::from_hex(0x269E8E),
    },
    AeroGlassColorSpec {
        name: "Leaf",
        color: Rgba::from_hex(0x4EA832),
    },
    AeroGlassColorSpec {
        name: "Sun",
        color: Rgba::from_hex(0xF5D033),
    },
    AeroGlassColorSpec {
        name: "Pumpkin",
        color: Rgba::from_hex(0xE87A24),
    },
    AeroGlassColorSpec {
        name: "Ruby",
        color: Rgba::from_hex(0xC93232),
    },
    AeroGlassColorSpec {
        name: "Fuchsia",
        color: Rgba::from_hex(0xD14298),
    },
    AeroGlassColorSpec {
        name: "Violet",
        color: Rgba::from_hex(0x7B4BB8),
    },
    AeroGlassColorSpec {
        name: "Chocolate",
        color: Rgba::from_hex(0x7A4B2A),
    },
    AeroGlassColorSpec {
        name: "Slate",
        color: Rgba::from_hex(0x546476),
    },
    AeroGlassColorSpec {
        name: "Frost",
        color: Rgba::from_hex(0xD8E4F0),
    },
];

/// Left navigation sections for Windows 10 / 11 Settings -> Personalization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FluentNavSection {
    Background,
    Colors,
    LockScreen,
    Themes,
    Fonts,
    Start,
    Taskbar,
}

impl FluentNavSection {
    pub const ALL: [FluentNavSection; 7] = [
        Self::Background,
        Self::Colors,
        Self::LockScreen,
        Self::Themes,
        Self::Fonts,
        Self::Start,
        Self::Taskbar,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Background => "Background",
            Self::Colors => "Colors",
            Self::LockScreen => "Lock screen",
            Self::Themes => "Themes",
            Self::Fonts => "Fonts",
            Self::Start => "Start",
            Self::Taskbar => "Taskbar",
        }
    }
}

/// Windows 10 / 11 app color mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FluentAppMode {
    Light,
    Dark,
}

impl FluentAppMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Light => "Light",
            Self::Dark => "Dark",
        }
    }
}

/// Windows 10 / 11 Fluent accent color swatch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FluentAccentSwatch {
    pub name: &'static str,
    pub color: Rgba,
}

pub const FLUENT_ACCENT_SWATCHES: [FluentAccentSwatch; 12] = [
    FluentAccentSwatch {
        name: "Windows Blue",
        color: Rgba::from_hex(0x0078D4),
    },
    FluentAccentSwatch {
        name: "Navy Blue",
        color: Rgba::from_hex(0x0063B1),
    },
    FluentAccentSwatch {
        name: "Teal",
        color: Rgba::from_hex(0x038387),
    },
    FluentAccentSwatch {
        name: "Mint",
        color: Rgba::from_hex(0x00B294),
    },
    FluentAccentSwatch {
        name: "Green",
        color: Rgba::from_hex(0x107C10),
    },
    FluentAccentSwatch {
        name: "Gold",
        color: Rgba::from_hex(0xFFB900),
    },
    FluentAccentSwatch {
        name: "Orange",
        color: Rgba::from_hex(0xF7630C),
    },
    FluentAccentSwatch {
        name: "Red",
        color: Rgba::from_hex(0xE81123),
    },
    FluentAccentSwatch {
        name: "Rose",
        color: Rgba::from_hex(0xE3008C),
    },
    FluentAccentSwatch {
        name: "Orchid",
        color: Rgba::from_hex(0x881798),
    },
    FluentAccentSwatch {
        name: "Iris",
        color: Rgba::from_hex(0x6B69D6),
    },
    FluentAccentSwatch {
        name: "Storm",
        color: Rgba::from_hex(0x4C4A48),
    },
];

/// Windows 10 / 11 desktop image fit modes in Settings -> Personalization -> Background.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FluentWallpaperFit {
    Fill,
    Fit,
    Stretch,
    Tile,
    Center,
    Span,
}

impl FluentWallpaperFit {
    pub const ALL: [FluentWallpaperFit; 6] = [
        Self::Fill,
        Self::Fit,
        Self::Stretch,
        Self::Tile,
        Self::Center,
        Self::Span,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Fill => "Fill",
            Self::Fit => "Fit",
            Self::Stretch => "Stretch",
            Self::Tile => "Tile",
            Self::Center => "Center",
            Self::Span => "Span",
        }
    }

    pub const fn to_wallpaper_position(self) -> WallpaperPosition {
        match self {
            Self::Tile => WallpaperPosition::Tile,
            Self::Center => WallpaperPosition::Center,
            Self::Fill | Self::Fit | Self::Stretch | Self::Span => WallpaperPosition::Stretch,
        }
    }
}

/// Real wallpaper indices backed by actual assets in `public/icons/windows-real/wallpapers/`:
/// Bloom (6, win11-img0.jpg), Hero (5, win10-img0.jpg), Lines and Colors (8, win81-img0.jpg),
/// Harmony (4, win7-img0.jpg), Bliss (3, winxp-bliss.jpg).
pub const FLUENT_RECENT_WALLPAPERS: [usize; 5] = [6, 5, 8, 4, 3];

/// Authentic top-level Windows 10 / 11 Settings categories backed by
/// `settings_win10::SettingsWin10Recomp` and `settings_win11::Win11SettingsRecomp`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ModernSettingsCategory {
    System,
    BluetoothDevices,
    NetworkInternet,
    Personalization,
    Apps,
    Accounts,
    TimeLanguage,
    Gaming,
    Accessibility,
    PrivacySecurity,
    WindowsUpdate,
}

impl ModernSettingsCategory {
    pub const ALL_WIN11: [ModernSettingsCategory; 11] = [
        Self::System,
        Self::BluetoothDevices,
        Self::NetworkInternet,
        Self::Personalization,
        Self::Apps,
        Self::Accounts,
        Self::TimeLanguage,
        Self::Gaming,
        Self::Accessibility,
        Self::PrivacySecurity,
        Self::WindowsUpdate,
    ];

    pub const ALL_WIN10: [ModernSettingsCategory; 7] = [
        Self::System,
        Self::BluetoothDevices,
        Self::NetworkInternet,
        Self::Personalization,
        Self::Apps,
        Self::Accounts,
        Self::WindowsUpdate,
    ];

    pub const fn label_for_edition(self, edition: DisplayEdition) -> &'static str {
        if matches!(edition, DisplayEdition::Win10) {
            match self {
                Self::System => "System",
                Self::BluetoothDevices => "Devices",
                Self::NetworkInternet => "Network & Internet",
                Self::Personalization => "Personalization",
                Self::Apps => "Apps",
                Self::Accounts => "Accounts",
                Self::TimeLanguage => "Time & Language",
                Self::Gaming => "Gaming",
                Self::Accessibility => "Ease of Access",
                Self::PrivacySecurity => "Privacy",
                Self::WindowsUpdate => "Update & Security",
            }
        } else {
            match self {
                Self::System => "System",
                Self::BluetoothDevices => "Bluetooth & devices",
                Self::NetworkInternet => "Network & internet",
                Self::Personalization => "Personalization",
                Self::Apps => "Apps",
                Self::Accounts => "Accounts",
                Self::TimeLanguage => "Time & language",
                Self::Gaming => "Gaming",
                Self::Accessibility => "Accessibility",
                Self::PrivacySecurity => "Privacy & security",
                Self::WindowsUpdate => "Windows Update",
            }
        }
    }

    pub const fn to_win10(self) -> settings_win10::SettingsCategory {
        match self {
            Self::System => settings_win10::SettingsCategory::System,
            Self::BluetoothDevices => settings_win10::SettingsCategory::Devices,
            Self::NetworkInternet => settings_win10::SettingsCategory::Network,
            Self::Personalization => settings_win10::SettingsCategory::Personalization,
            Self::Apps => settings_win10::SettingsCategory::Apps,
            Self::Accounts => settings_win10::SettingsCategory::Accounts,
            Self::TimeLanguage
            | Self::Gaming
            | Self::Accessibility
            | Self::PrivacySecurity
            | Self::WindowsUpdate => settings_win10::SettingsCategory::UpdateSecurity,
        }
    }

    pub const fn from_win10(cat: settings_win10::SettingsCategory) -> Self {
        match cat {
            settings_win10::SettingsCategory::System => Self::System,
            settings_win10::SettingsCategory::Devices => Self::BluetoothDevices,
            settings_win10::SettingsCategory::Network => Self::NetworkInternet,
            settings_win10::SettingsCategory::Personalization => Self::Personalization,
            settings_win10::SettingsCategory::Apps => Self::Apps,
            settings_win10::SettingsCategory::Accounts => Self::Accounts,
            settings_win10::SettingsCategory::UpdateSecurity => Self::WindowsUpdate,
        }
    }

    pub const fn to_win11(self) -> settings_win11::SettingsCategory {
        match self {
            Self::System => settings_win11::SettingsCategory::System,
            Self::BluetoothDevices => settings_win11::SettingsCategory::Bluetooth,
            Self::NetworkInternet => settings_win11::SettingsCategory::Network,
            Self::Personalization => settings_win11::SettingsCategory::Personalization,
            Self::Apps => settings_win11::SettingsCategory::Apps,
            Self::Accounts => settings_win11::SettingsCategory::Accounts,
            Self::TimeLanguage => settings_win11::SettingsCategory::TimeLanguage,
            Self::Gaming => settings_win11::SettingsCategory::Gaming,
            Self::Accessibility => settings_win11::SettingsCategory::Accessibility,
            Self::PrivacySecurity => settings_win11::SettingsCategory::PrivacySecurity,
            Self::WindowsUpdate => settings_win11::SettingsCategory::WindowsUpdate,
        }
    }

    pub const fn from_win11(cat: settings_win11::SettingsCategory) -> Self {
        match cat {
            settings_win11::SettingsCategory::Home | settings_win11::SettingsCategory::System => {
                Self::System
            }
            settings_win11::SettingsCategory::Bluetooth => Self::BluetoothDevices,
            settings_win11::SettingsCategory::Network => Self::NetworkInternet,
            settings_win11::SettingsCategory::Personalization => Self::Personalization,
            settings_win11::SettingsCategory::Apps => Self::Apps,
            settings_win11::SettingsCategory::Accounts => Self::Accounts,
            settings_win11::SettingsCategory::TimeLanguage => Self::TimeLanguage,
            settings_win11::SettingsCategory::Gaming => Self::Gaming,
            settings_win11::SettingsCategory::Accessibility => Self::Accessibility,
            settings_win11::SettingsCategory::PrivacySecurity => Self::PrivacySecurity,
            settings_win11::SettingsCategory::WindowsUpdate => Self::WindowsUpdate,
        }
    }
}

/// Snapshot of display and personalization settings emitted on Apply / OK.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplaySettingsSnapshot {
    pub theme_index: usize,
    pub wallpaper_index: usize,
    pub wallpaper_position: WallpaperPosition,
    pub color_scheme_index: usize,
    pub screen_saver: ScreenSaverKind,
    pub screen_saver_wait_minutes: u16,
    pub password_protect: bool,
    pub resolution_index: usize,
    pub color_quality: ColorQuality,
    pub aero_theme_index: usize,
    pub aero_glass_color_index: usize,
    pub aero_transparency: bool,
    pub fluent_mode: FluentAppMode,
    pub fluent_accent_index: usize,
    pub fluent_wallpaper_fit: FluentWallpaperFit,
}

impl DisplaySettingsSnapshot {
    pub fn for_edition(edition: DisplayEdition) -> Self {
        Self {
            theme_index: if edition.is_xp() { 0 } else { 1 },
            wallpaper_index: edition.default_wallpaper_index(),
            wallpaper_position: WallpaperPosition::Stretch,
            color_scheme_index: edition.default_color_scheme_index(),
            screen_saver: if edition.is_xp() {
                ScreenSaverKind::WindowsXpLogo
            } else {
                ScreenSaverKind::None
            },
            screen_saver_wait_minutes: 10,
            password_protect: false,
            resolution_index: edition.default_resolution_index(),
            color_quality: ColorQuality::TrueColor32,
            aero_theme_index: 0,
            aero_glass_color_index: 0,
            aero_transparency: true,
            fluent_mode: if matches!(edition, DisplayEdition::Win11) {
                FluentAppMode::Light
            } else {
                FluentAppMode::Dark
            },
            fluent_accent_index: 0,
            fluent_wallpaper_fit: FluentWallpaperFit::Fill,
        }
    }

    pub fn resolution(&self) -> DisplayResolution {
        STANDARD_RESOLUTIONS[self.resolution_index.min(STANDARD_RESOLUTIONS.len() - 1)]
    }
}

/// Action returned by `DisplayPersonalizationState` event handlers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DisplayChangeAction {
    None,
    Apply(DisplaySettingsSnapshot),
    ApplyAndClose(DisplaySettingsSnapshot),
    Cancel,
    OpenSubDialog(&'static str),
    PreviewScreenSaver(ScreenSaverKind),
}

/// Interactive hit targets across all three edition layouts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HitTarget {
    // Classic / XP property sheet
    Tab(DisplayTab),
    ButtonOk,
    ButtonCancel,
    ButtonApply,
    ThemePreset(usize),
    WallpaperItem(usize),
    WallpaperPos(WallpaperPosition),
    ScreenSaverItem(usize),
    ScreenSaverWaitDec,
    ScreenSaverWaitInc,
    ScreenSaverPasswordToggle,
    ScreenSaverPreview,
    ScreenSaverPower,
    ColorSchemeItem(usize),
    AppearanceEffects,
    AppearanceAdvanced,
    ResolutionTick(usize),
    ColorQualityToggle,
    ColorQualityOption(ColorQuality),
    SettingsTroubleshoot,
    SettingsAdvanced,
    // Win 7 / 8.1 Personalization
    AeroTask(AeroTaskLink),
    AeroThemeCard(usize),
    AeroGlassSwatch(usize),
    AeroTransparencyToggle,
    AeroBottom(AeroBottomLink),
    AeroBackToGallery,
    // Win 10 / 11 Fluent Settings
    FluentNav(FluentNavSection),
    FluentSettingsCategory(ModernSettingsCategory),
    FluentModeToggle(FluentAppMode),
    FluentAccent(usize),
    FluentWallpaperThumb(usize),
    FluentFitToggle,
    FluentFitOption(FluentWallpaperFit),
    FluentApplyNow,
}

/// Hit-testable bounding region produced by the layout pass.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HitRegion {
    pub rect: Rect,
    pub target: HitTarget,
}

/// Interactive state machine for `desk.cpl` Display Properties and
/// Win7-Win11 Personalization.
#[derive(Debug, Clone)]
pub struct DisplayPersonalizationState {
    pub edition: DisplayEdition,
    pub active_tab: DisplayTab,
    pub aero_subpage: AeroSubPage,
    pub fluent_section: FluentNavSection,
    pub settings_category: ModernSettingsCategory,
    pub draft: DisplaySettingsSnapshot,
    pub committed: DisplaySettingsSnapshot,
    pub dirty: bool,
    pub color_dropdown_open: bool,
    pub fit_dropdown_open: bool,
    pub selected_monitor: u8,
    pub hovered_hit: Option<HitTarget>,
    /// Most-recently-selected real wallpaper indices (subset of `FLUENT_RECENT_WALLPAPERS`).
    pub recent_wallpapers: Vec<usize>,
    pub win10_settings: settings_win10::SettingsWin10Recomp,
    pub win11_settings: settings_win11::Win11SettingsRecomp,
}

impl PartialEq for DisplayPersonalizationState {
    fn eq(&self, other: &Self) -> bool {
        self.edition == other.edition
            && self.active_tab == other.active_tab
            && self.aero_subpage == other.aero_subpage
            && self.fluent_section == other.fluent_section
            && self.settings_category == other.settings_category
            && self.draft == other.draft
            && self.committed == other.committed
            && self.dirty == other.dirty
            && self.color_dropdown_open == other.color_dropdown_open
            && self.fit_dropdown_open == other.fit_dropdown_open
            && self.selected_monitor == other.selected_monitor
            && self.hovered_hit == other.hovered_hit
            && self.recent_wallpapers == other.recent_wallpapers
    }
}

impl Eq for DisplayPersonalizationState {}

impl DisplayPersonalizationState {
    pub fn new(edition: DisplayEdition) -> Self {
        let initial = DisplaySettingsSnapshot::for_edition(edition);
        let mut win10_settings = settings_win10::SettingsWin10Recomp::new();
        win10_settings.open_category(settings_win10::SettingsCategory::Personalization);
        win10_settings.dark_mode = initial.fluent_mode == FluentAppMode::Dark;

        let mut win11_settings = settings_win11::Win11SettingsRecomp::new();
        win11_settings.navigate_to(settings_win11::SettingsPage::PersonalizationBackground);
        win11_settings.set_dark_mode(initial.fluent_mode == FluentAppMode::Dark);

        let mut recent_wallpapers = Vec::with_capacity(FLUENT_RECENT_WALLPAPERS.len());
        if FLUENT_RECENT_WALLPAPERS.contains(&initial.wallpaper_index) {
            recent_wallpapers.push(initial.wallpaper_index);
        }
        for &idx in &FLUENT_RECENT_WALLPAPERS {
            if !recent_wallpapers.contains(&idx) {
                recent_wallpapers.push(idx);
            }
        }

        Self {
            edition,
            active_tab: DisplayTab::Themes,
            aero_subpage: AeroSubPage::ThemesGallery,
            fluent_section: FluentNavSection::Background,
            settings_category: ModernSettingsCategory::Personalization,
            draft: initial.clone(),
            committed: initial,
            dirty: false,
            color_dropdown_open: false,
            fit_dropdown_open: false,
            selected_monitor: 1,
            hovered_hit: None,
            recent_wallpapers,
            win10_settings,
            win11_settings,
        }
    }

    pub fn record_recent_wallpaper(&mut self, index: usize) {
        if !FLUENT_RECENT_WALLPAPERS.contains(&index) {
            return;
        }
        self.recent_wallpapers.retain(|&i| i != index);
        self.recent_wallpapers.insert(0, index);
        self.recent_wallpapers.truncate(FLUENT_RECENT_WALLPAPERS.len());
    }

    pub fn set_tab(&mut self, tab: DisplayTab) {
        self.active_tab = tab;
        self.color_dropdown_open = false;
    }

    pub fn select_theme(&mut self, index: usize) {
        if let Some(preset) = CLASSIC_THEMES.get(index) {
            self.draft.theme_index = index;
            self.draft.wallpaper_index = preset.wallpaper_index;
            self.draft.color_scheme_index = preset.color_scheme_index;
            self.record_recent_wallpaper(preset.wallpaper_index);
            self.refresh_dirty();
        }
    }

    pub fn select_wallpaper(&mut self, index: usize) {
        if index < WALLPAPERS.len() {
            self.draft.wallpaper_index = index;
            self.record_recent_wallpaper(index);
            self.refresh_dirty();
        }
    }

    pub fn set_wallpaper_position(&mut self, pos: WallpaperPosition) {
        self.draft.wallpaper_position = pos;
        self.refresh_dirty();
    }

    pub fn select_color_scheme(&mut self, index: usize) {
        if index < COLOR_SCHEMES.len() {
            self.draft.color_scheme_index = index;
            self.refresh_dirty();
        }
    }

    pub fn select_screen_saver(&mut self, kind: ScreenSaverKind) {
        self.draft.screen_saver = kind;
        self.refresh_dirty();
    }

    pub fn set_screen_saver_wait(&mut self, minutes: u16) {
        self.draft.screen_saver_wait_minutes = minutes.clamp(1, 999);
        self.refresh_dirty();
    }

    pub fn toggle_password_protect(&mut self) {
        self.draft.password_protect = !self.draft.password_protect;
        self.refresh_dirty();
    }

    pub fn set_resolution_index(&mut self, index: usize) {
        if index < STANDARD_RESOLUTIONS.len() {
            self.draft.resolution_index = index;
            self.refresh_dirty();
        }
    }

    pub fn set_color_quality(&mut self, quality: ColorQuality) {
        self.draft.color_quality = quality;
        self.color_dropdown_open = false;
        self.refresh_dirty();
    }

    pub fn select_aero_theme(&mut self, index: usize) {
        if let Some(theme) = AERO_THEMES.get(index) {
            self.draft.aero_theme_index = index;
            self.draft.aero_glass_color_index = theme.glass_color_index;
            self.draft.wallpaper_index = theme.wallpaper_index;
            self.draft.color_scheme_index = if theme.is_classic { 0 } else { 1 };
            self.record_recent_wallpaper(theme.wallpaper_index);
            self.refresh_dirty();
        }
    }

    pub fn select_aero_glass_color(&mut self, index: usize) {
        if index < AERO_GLASS_COLORS.len() {
            self.draft.aero_glass_color_index = index;
            self.refresh_dirty();
        }
    }

    pub fn toggle_aero_transparency(&mut self) {
        self.draft.aero_transparency = !self.draft.aero_transparency;
        self.refresh_dirty();
    }

    pub fn set_fluent_section(&mut self, section: FluentNavSection) {
        self.fluent_section = section;
        self.settings_category = ModernSettingsCategory::Personalization;
        self.fit_dropdown_open = false;
        let subpage = match section {
            FluentNavSection::Background => settings_win10::SettingsSubPage::Background,
            FluentNavSection::Colors => settings_win10::SettingsSubPage::Colors,
            FluentNavSection::LockScreen => settings_win10::SettingsSubPage::LockScreen,
            FluentNavSection::Themes => settings_win10::SettingsSubPage::Themes,
            FluentNavSection::Fonts => settings_win10::SettingsSubPage::Themes,
            FluentNavSection::Start => settings_win10::SettingsSubPage::Taskbar,
            FluentNavSection::Taskbar => settings_win10::SettingsSubPage::Taskbar,
        };
        self.win10_settings
            .open_category(settings_win10::SettingsCategory::Personalization);
        self.win10_settings.select_subpage(subpage);
        let win11_page = match section {
            FluentNavSection::Background => settings_win11::SettingsPage::PersonalizationBackground,
            FluentNavSection::Colors => settings_win11::SettingsPage::PersonalizationColors,
            FluentNavSection::Taskbar => settings_win11::SettingsPage::PersonalizationTaskbar,
            _ => settings_win11::SettingsPage::Category(
                settings_win11::SettingsCategory::Personalization,
            ),
        };
        self.win11_settings.navigate_to(win11_page);
    }

    pub fn set_settings_category(&mut self, category: ModernSettingsCategory) {
        self.settings_category = category;
        self.fit_dropdown_open = false;
        self.sync_recomp_settings();
        self.win10_settings.open_category(category.to_win10());
        let win11_page = if category == ModernSettingsCategory::Personalization {
            settings_win11::SettingsPage::PersonalizationBackground
        } else {
            settings_win11::SettingsPage::Category(category.to_win11())
        };
        self.win11_settings.navigate_to(win11_page);
    }

    pub fn set_fluent_wallpaper_fit(&mut self, fit: FluentWallpaperFit) {
        self.draft.fluent_wallpaper_fit = fit;
        self.draft.wallpaper_position = fit.to_wallpaper_position();
        self.fit_dropdown_open = false;
        self.refresh_dirty();
    }

    pub fn sync_recomp_settings(&mut self) {
        let dark = self.draft.fluent_mode == FluentAppMode::Dark;
        self.win10_settings.dark_mode = dark;
        self.win10_settings.accent_color_index =
            self.draft.fluent_accent_index % settings_win10::FLUENT_ACCENT_SWATCHES.len();
        self.win11_settings.set_dark_mode(dark);
        self.win11_settings
            .set_accent_color(self.draft.fluent_accent_index % 6);
    }

    pub fn set_fluent_mode(&mut self, mode: FluentAppMode) {
        self.draft.fluent_mode = mode;
        self.sync_recomp_settings();
        self.refresh_dirty();
    }

    pub fn select_fluent_accent(&mut self, index: usize) {
        if index < FLUENT_ACCENT_SWATCHES.len() {
            self.draft.fluent_accent_index = index;
            self.sync_recomp_settings();
            self.refresh_dirty();
        }
    }

    pub fn apply(&mut self) -> DisplayChangeAction {
        if !self.dirty {
            return DisplayChangeAction::None;
        }
        self.committed = self.draft.clone();
        self.dirty = false;
        DisplayChangeAction::Apply(self.committed.clone())
    }

    pub fn ok(&mut self) -> DisplayChangeAction {
        self.committed = self.draft.clone();
        self.dirty = false;
        DisplayChangeAction::ApplyAndClose(self.committed.clone())
    }

    pub fn cancel(&mut self) -> DisplayChangeAction {
        self.draft = self.committed.clone();
        self.dirty = false;
        self.color_dropdown_open = false;
        DisplayChangeAction::Cancel
    }

    pub fn current_resolution(&self) -> DisplayResolution {
        self.draft.resolution()
    }

    pub fn current_wallpaper(&self) -> &'static WallpaperSpec {
        &WALLPAPERS[self.draft.wallpaper_index.min(WALLPAPERS.len() - 1)]
    }

    pub fn current_color_scheme(&self) -> &'static ColorSchemeSpec {
        &COLOR_SCHEMES[self.draft.color_scheme_index.min(COLOR_SCHEMES.len() - 1)]
    }

    pub fn current_classic_theme(&self) -> &'static ClassicThemePreset {
        &CLASSIC_THEMES[self.draft.theme_index.min(CLASSIC_THEMES.len() - 1)]
    }

    pub fn current_aero_theme(&self) -> &'static AeroThemeSpec {
        &AERO_THEMES[self.draft.aero_theme_index.min(AERO_THEMES.len() - 1)]
    }

    pub fn current_aero_glass_color(&self) -> &'static AeroGlassColorSpec {
        &AERO_GLASS_COLORS[self
            .draft
            .aero_glass_color_index
            .min(AERO_GLASS_COLORS.len() - 1)]
    }

    pub fn current_fluent_accent(&self) -> &'static FluentAccentSwatch {
        &FLUENT_ACCENT_SWATCHES[self
            .draft
            .fluent_accent_index
            .min(FLUENT_ACCENT_SWATCHES.len() - 1)]
    }

    pub fn hit_test(&self, x: i32, y: i32, width: i32, height: i32) -> Option<HitTarget> {
        let regions = compute_hit_regions(self, width, height);
        // Reverse order so top-most overlays (like open dropdowns) win hit tests.
        for region in regions.iter().rev() {
            if region.rect.contains_point(x, y) {
                return Some(region.target);
            }
        }
        None
    }

    pub fn handle_mouse_move(&mut self, x: i32, y: i32, width: i32, height: i32) {
        if self.edition.is_fluent_settings()
            && self.settings_category != ModernSettingsCategory::Personalization
        {
            let w = width.max(1) as u32;
            let h = height.max(1) as u32;
            if self.edition == DisplayEdition::Win10 {
                self.win10_settings.on_mouse_move(w, h, x, y);
            } else {
                self.win11_settings.handle_wm_size(w, h);
                self.win11_settings.handle_mouse_move(x, y);
            }
            self.hovered_hit = None;
            return;
        }
        self.hovered_hit = self.hit_test(x, y, width, height);
    }

    pub fn handle_click(&mut self, x: i32, y: i32, width: i32, height: i32) -> DisplayChangeAction {
        if self.edition.is_fluent_settings()
            && self.settings_category != ModernSettingsCategory::Personalization
        {
            let w = width.max(1) as u32;
            let h = height.max(1) as u32;
            if self.edition == DisplayEdition::Win10 {
                self.win10_settings.on_mouse_down(w, h, x, y);
                self.win10_settings.on_mouse_up(w, h, x, y);
                if let settings_win10::SettingsView::Category(cat) =
                    self.win10_settings.current_view
                {
                    self.settings_category = ModernSettingsCategory::from_win10(cat);
                }
                let next_mode = if self.win10_settings.dark_mode {
                    FluentAppMode::Dark
                } else {
                    FluentAppMode::Light
                };
                let next_accent =
                    self.win10_settings.accent_color_index % FLUENT_ACCENT_SWATCHES.len();
                if self.draft.fluent_mode != next_mode
                    || self.draft.fluent_accent_index != next_accent
                {
                    self.draft.fluent_mode = next_mode;
                    self.draft.fluent_accent_index = next_accent;
                    self.refresh_dirty();
                    return self.apply();
                }
            } else {
                self.win11_settings.handle_wm_size(w, h);
                self.win11_settings.handle_mouse_click(x, y);
                self.settings_category = ModernSettingsCategory::from_win11(
                    self.win11_settings.active_page.parent_category(),
                );
                let next_mode = if self.win11_settings.personalization.dark_mode {
                    FluentAppMode::Dark
                } else {
                    FluentAppMode::Light
                };
                let next_accent = self.win11_settings.personalization.accent_color_index
                    % FLUENT_ACCENT_SWATCHES.len();
                if self.draft.fluent_mode != next_mode
                    || self.draft.fluent_accent_index != next_accent
                {
                    self.draft.fluent_mode = next_mode;
                    self.draft.fluent_accent_index = next_accent;
                    self.refresh_dirty();
                    return self.apply();
                }
            }
            return DisplayChangeAction::None;
        }

        let Some(target) = self.hit_test(x, y, width, height) else {
            self.color_dropdown_open = false;
            self.fit_dropdown_open = false;
            return DisplayChangeAction::None;
        };

        match target {
            HitTarget::Tab(tab) => {
                self.set_tab(tab);
                DisplayChangeAction::None
            }
            HitTarget::ButtonOk => self.ok(),
            HitTarget::ButtonCancel => self.cancel(),
            HitTarget::ButtonApply => self.apply(),
            HitTarget::ThemePreset(idx) => {
                self.select_theme(idx);
                DisplayChangeAction::None
            }
            HitTarget::WallpaperItem(idx) => {
                self.select_wallpaper(idx);
                DisplayChangeAction::None
            }
            HitTarget::WallpaperPos(pos) => {
                self.set_wallpaper_position(pos);
                DisplayChangeAction::None
            }
            HitTarget::ScreenSaverItem(idx) => {
                if let Some(&kind) = ScreenSaverKind::ALL.get(idx) {
                    self.select_screen_saver(kind);
                }
                DisplayChangeAction::None
            }
            HitTarget::ScreenSaverWaitDec => {
                self.set_screen_saver_wait(self.draft.screen_saver_wait_minutes.saturating_sub(1));
                DisplayChangeAction::None
            }
            HitTarget::ScreenSaverWaitInc => {
                self.set_screen_saver_wait(self.draft.screen_saver_wait_minutes.saturating_add(1));
                DisplayChangeAction::None
            }
            HitTarget::ScreenSaverPasswordToggle => {
                self.toggle_password_protect();
                DisplayChangeAction::None
            }
            HitTarget::ScreenSaverPreview => {
                DisplayChangeAction::PreviewScreenSaver(self.draft.screen_saver)
            }
            HitTarget::ScreenSaverPower => DisplayChangeAction::OpenSubDialog("powercfg.cpl"),
            HitTarget::ColorSchemeItem(idx) => {
                self.select_color_scheme(idx);
                DisplayChangeAction::None
            }
            HitTarget::AppearanceEffects => DisplayChangeAction::OpenSubDialog("DLG_EFFECTS"),
            HitTarget::AppearanceAdvanced => {
                DisplayChangeAction::OpenSubDialog("DLG_APPEARANCE_ADVANCEDPG")
            }
            HitTarget::ResolutionTick(idx) => {
                self.set_resolution_index(idx);
                DisplayChangeAction::None
            }
            HitTarget::ColorQualityToggle => {
                self.color_dropdown_open = !self.color_dropdown_open;
                DisplayChangeAction::None
            }
            HitTarget::ColorQualityOption(quality) => {
                self.set_color_quality(quality);
                DisplayChangeAction::None
            }
            HitTarget::SettingsTroubleshoot => DisplayChangeAction::OpenSubDialog("Troubleshoot"),
            HitTarget::SettingsAdvanced => DisplayChangeAction::OpenSubDialog("AdvancedDisplay"),
            HitTarget::AeroTask(link) => DisplayChangeAction::OpenSubDialog(link.label()),
            HitTarget::AeroThemeCard(idx) => {
                self.select_aero_theme(idx);
                self.apply()
            }
            HitTarget::AeroGlassSwatch(idx) => {
                self.select_aero_glass_color(idx);
                self.apply()
            }
            HitTarget::AeroTransparencyToggle => {
                self.toggle_aero_transparency();
                self.apply()
            }
            HitTarget::AeroBottom(link) => match link {
                AeroBottomLink::DesktopBackground => {
                    self.aero_subpage = AeroSubPage::DesktopBackground;
                    DisplayChangeAction::None
                }
                AeroBottomLink::WindowColor => {
                    self.aero_subpage = AeroSubPage::WindowColor;
                    DisplayChangeAction::None
                }
                AeroBottomLink::Sounds => DisplayChangeAction::OpenSubDialog("mmsys.cpl"),
                AeroBottomLink::ScreenSaver => {
                    self.aero_subpage = AeroSubPage::ScreenSaver;
                    DisplayChangeAction::None
                }
            },
            HitTarget::AeroBackToGallery => {
                self.aero_subpage = AeroSubPage::ThemesGallery;
                DisplayChangeAction::None
            }
            HitTarget::FluentNav(section) => {
                self.set_fluent_section(section);
                DisplayChangeAction::None
            }
            HitTarget::FluentSettingsCategory(cat) => {
                self.set_settings_category(cat);
                DisplayChangeAction::None
            }
            HitTarget::FluentModeToggle(mode) => {
                self.set_fluent_mode(mode);
                self.apply()
            }
            HitTarget::FluentAccent(idx) => {
                self.select_fluent_accent(idx);
                self.apply()
            }
            HitTarget::FluentWallpaperThumb(idx) => {
                self.select_wallpaper(idx);
                self.apply()
            }
            HitTarget::FluentFitToggle => {
                self.fit_dropdown_open = !self.fit_dropdown_open;
                DisplayChangeAction::None
            }
            HitTarget::FluentFitOption(fit) => {
                self.set_fluent_wallpaper_fit(fit);
                self.apply()
            }
            HitTarget::FluentApplyNow => self.apply(),
        }
    }

    /// Keyboard navigation: VK_RETURN (0x0D), VK_ESCAPE (0x1B), VK_LEFT (0x25), VK_RIGHT (0x27).
    pub fn handle_key_down(&mut self, vk: u32) -> DisplayChangeAction {
        match vk {
            0x0D => {
                if self.edition.is_classic_property_sheet() {
                    self.ok()
                } else {
                    self.apply()
                }
            }
            0x1B => {
                if self.edition.is_classic_property_sheet() {
                    self.cancel()
                } else {
                    DisplayChangeAction::Cancel
                }
            }
            0x25 => {
                if self.edition.is_classic_property_sheet()
                    && self.active_tab == DisplayTab::Settings
                {
                    let next = self.draft.resolution_index.saturating_sub(1);
                    self.set_resolution_index(next);
                } else if self.edition.is_classic_property_sheet() {
                    let prev = self.active_tab.index().saturating_sub(1);
                    self.set_tab(DisplayTab::from_index(prev));
                }
                DisplayChangeAction::None
            }
            0x27 => {
                if self.edition.is_classic_property_sheet()
                    && self.active_tab == DisplayTab::Settings
                {
                    let next = (self.draft.resolution_index + 1).min(STANDARD_RESOLUTIONS.len() - 1);
                    self.set_resolution_index(next);
                } else if self.edition.is_classic_property_sheet() {
                    let next = (self.active_tab.index() + 1).min(DisplayTab::ALL.len() - 1);
                    self.set_tab(DisplayTab::from_index(next));
                }
                DisplayChangeAction::None
            }
            _ => DisplayChangeAction::None,
        }
    }

    fn refresh_dirty(&mut self) {
        self.dirty = self.draft != self.committed;
    }
}
