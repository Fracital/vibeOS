//! 1:1 Windows 3.1 Control Panel (`control.exe`).
//!
//! Implements the exact `Settings` (all 12 applets + `Exit`) and `Help` menus,
//! exact 12 applet icons (`Color`, `Fonts`, `Ports`, `Mouse`, `Desktop`,
//! `Keyboard`, `Printers`, `International`, `Date/Time`, `386 Enhanced`,
//! `Drivers`, `Sound`), authentic Win 3.1 color schemes (including `Windows
//! Default`, `Hotdog Stand`, `Ocean`, `Fluorescent`), and real state for every
//! applet plus `CONTROL.INI` / `WIN.INI` serialization.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use super::{Menu, MenuBar, MenuItem, Point, Win3xEdition};

/// Control Panel menu command identifiers.
pub mod cmd {
    pub const SET_COLOR: u16 = 101;
    pub const SET_FONTS: u16 = 102;
    pub const SET_PORTS: u16 = 103;
    pub const SET_MOUSE: u16 = 104;
    pub const SET_DESKTOP: u16 = 105;
    pub const SET_KEYBOARD: u16 = 106;
    pub const SET_PRINTERS: u16 = 107;
    pub const SET_INTERNATIONAL: u16 = 108;
    pub const SET_DATE_TIME: u16 = 109;
    pub const SET_386_ENHANCED: u16 = 110;
    pub const SET_DRIVERS: u16 = 111;
    pub const SET_SOUND: u16 = 112;
    pub const SET_EXIT: u16 = 113;

    pub const HELP_CONTENTS: u16 = 201;
    pub const HELP_SEARCH: u16 = 202;
    pub const HELP_HOW_TO_USE: u16 = 203;
    pub const HELP_ABOUT: u16 = 204;
}

/// The 12 authentic Windows 3.1 Control Panel applets in exact icon order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlApplet {
    Color,
    Fonts,
    Ports,
    Mouse,
    Desktop,
    Keyboard,
    Printers,
    International,
    DateTime,
    Enhanced386,
    Drivers,
    Sound,
}

impl ControlApplet {
    pub const ALL: [ControlApplet; 12] = [
        ControlApplet::Color,
        ControlApplet::Fonts,
        ControlApplet::Ports,
        ControlApplet::Mouse,
        ControlApplet::Desktop,
        ControlApplet::Keyboard,
        ControlApplet::Printers,
        ControlApplet::International,
        ControlApplet::DateTime,
        ControlApplet::Enhanced386,
        ControlApplet::Drivers,
        ControlApplet::Sound,
    ];

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Color => "Color",
            Self::Fonts => "Fonts",
            Self::Ports => "Ports",
            Self::Mouse => "Mouse",
            Self::Desktop => "Desktop",
            Self::Keyboard => "Keyboard",
            Self::Printers => "Printers",
            Self::International => "International",
            Self::DateTime => "Date/Time",
            Self::Enhanced386 => "386 Enhanced",
            Self::Drivers => "Drivers",
            Self::Sound => "Sound",
        }
    }

    pub fn menu_label(self) -> &'static str {
        match self {
            Self::Color => "&Color",
            Self::Fonts => "&Fonts",
            Self::Ports => "&Ports",
            Self::Mouse => "&Mouse",
            Self::Desktop => "&Desktop",
            Self::Keyboard => "&Keyboard",
            Self::Printers => "P&rinters",
            Self::International => "&International",
            Self::DateTime => "Date/&Time",
            Self::Enhanced386 => "&386 Enhanced",
            Self::Drivers => "Dri&vers",
            Self::Sound => "&Sound",
        }
    }

    pub fn command_id(self) -> u16 {
        match self {
            Self::Color => cmd::SET_COLOR,
            Self::Fonts => cmd::SET_FONTS,
            Self::Ports => cmd::SET_PORTS,
            Self::Mouse => cmd::SET_MOUSE,
            Self::Desktop => cmd::SET_DESKTOP,
            Self::Keyboard => cmd::SET_KEYBOARD,
            Self::Printers => cmd::SET_PRINTERS,
            Self::International => cmd::SET_INTERNATIONAL,
            Self::DateTime => cmd::SET_DATE_TIME,
            Self::Enhanced386 => cmd::SET_386_ENHANCED,
            Self::Drivers => cmd::SET_DRIVERS,
            Self::Sound => cmd::SET_SOUND,
        }
    }

    pub fn cpl_module(self) -> &'static str {
        match self {
            Self::Drivers => "DRIVERS.CPL",
            Self::Sound => "SND.CPL",
            _ => "MAIN.CPL",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::Color => "Sets colors for Windows screen elements",
            Self::Fonts => "Adds and removes fonts and sets TrueType options",
            Self::Ports => "Sets communications settings for serial ports",
            Self::Mouse => "Sets mouse tracking and double-click speeds",
            Self::Desktop => "Sets desktop patterns, wallpaper, screen saver, and sizing grid",
            Self::Keyboard => "Sets keyboard repeat delay and repeat rate",
            Self::Printers => "Installs and removes printers and changes printer settings",
            Self::International => "Sets country, language, keyboard layout, date, and currency",
            Self::DateTime => "Sets the computer's date and time",
            Self::Enhanced386 => "Sets 386 Enhanced mode virtual memory and scheduling",
            Self::Drivers => "Installs, configures, and removes installable multimedia drivers",
            Self::Sound => "Assigns sounds to system events",
        }
    }
}

/// Descriptor for an icon in the Control Panel window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppletIcon {
    pub applet: ControlApplet,
    pub label: String,
    pub cpl_file: String,
    pub description: String,
    pub pos: Point,
}

/// 24-bit RGB color used by Windows 3.1 `[colors]` entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    /// Format as Windows 3.1 `WIN.INI` `[colors]` triplet (`"R G B"`).
    pub fn format_ini(self) -> String {
        format!("{} {} {}", self.r, self.g, self.b)
    }

    /// Format as CSS `#RRGGBB`.
    pub fn format_hex(self) -> String {
        format!("#{:02X}{:02X}{:02X}", self.r, self.g, self.b)
    }
}

/// Complete 21-element Windows 3.1 system color scheme.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColorScheme {
    pub name: String,
    pub desktop: Rgb,
    pub app_workspace: Rgb,
    pub window_bg: Rgb,
    pub window_text: Rgb,
    pub menu_bar: Rgb,
    pub menu_text: Rgb,
    pub active_title: Rgb,
    pub inactive_title: Rgb,
    pub active_title_text: Rgb,
    pub active_border: Rgb,
    pub inactive_border: Rgb,
    pub window_frame: Rgb,
    pub scrollbars: Rgb,
    pub button_face: Rgb,
    pub button_shadow: Rgb,
    pub button_text: Rgb,
    pub button_highlight: Rgb,
    pub disabled_text: Rgb,
    pub highlight: Rgb,
    pub highlighted_text: Rgb,
    pub inactive_title_text: Rgb,
}

impl ColorScheme {
    /// Authentic `Windows Default` scheme from Windows 3.1 `CONTROL.INI`.
    pub fn windows_default() -> Self {
        Self {
            name: "Windows Default".to_string(),
            desktop: Rgb::new(192, 192, 192),
            app_workspace: Rgb::new(255, 255, 255),
            window_bg: Rgb::new(255, 255, 255),
            window_text: Rgb::new(0, 0, 0),
            menu_bar: Rgb::new(255, 255, 255),
            menu_text: Rgb::new(0, 0, 0),
            active_title: Rgb::new(0, 0, 128),
            inactive_title: Rgb::new(255, 255, 255),
            active_title_text: Rgb::new(255, 255, 255),
            active_border: Rgb::new(192, 192, 192),
            inactive_border: Rgb::new(192, 192, 192),
            window_frame: Rgb::new(0, 0, 0),
            scrollbars: Rgb::new(192, 192, 192),
            button_face: Rgb::new(192, 192, 192),
            button_shadow: Rgb::new(128, 128, 128),
            button_text: Rgb::new(0, 0, 0),
            button_highlight: Rgb::new(255, 255, 255),
            disabled_text: Rgb::new(192, 192, 192),
            highlight: Rgb::new(0, 0, 128),
            highlighted_text: Rgb::new(255, 255, 255),
            inactive_title_text: Rgb::new(0, 0, 0),
        }
    }

    /// Iconic `Hotdog Stand` scheme from Windows 3.1 `CONTROL.INI`.
    pub fn hotdog_stand() -> Self {
        Self {
            name: "Hotdog Stand".to_string(),
            desktop: Rgb::new(255, 255, 0),
            app_workspace: Rgb::new(255, 255, 0),
            window_bg: Rgb::new(255, 0, 0),
            window_text: Rgb::new(255, 255, 255),
            menu_bar: Rgb::new(255, 255, 0),
            menu_text: Rgb::new(0, 0, 0),
            active_title: Rgb::new(0, 0, 0),
            inactive_title: Rgb::new(255, 0, 0),
            active_title_text: Rgb::new(255, 255, 255),
            active_border: Rgb::new(255, 0, 0),
            inactive_border: Rgb::new(255, 0, 0),
            window_frame: Rgb::new(0, 0, 0),
            scrollbars: Rgb::new(255, 255, 0),
            button_face: Rgb::new(255, 255, 0),
            button_shadow: Rgb::new(128, 128, 0),
            button_text: Rgb::new(0, 0, 0),
            button_highlight: Rgb::new(255, 255, 255),
            disabled_text: Rgb::new(192, 192, 192),
            highlight: Rgb::new(0, 0, 0),
            highlighted_text: Rgb::new(255, 255, 255),
            inactive_title_text: Rgb::new(255, 255, 255),
        }
    }

    /// Authentic `Ocean` scheme from Windows 3.1 `CONTROL.INI`.
    pub fn ocean() -> Self {
        Self {
            name: "Ocean".to_string(),
            desktop: Rgb::new(0, 128, 128),
            app_workspace: Rgb::new(192, 192, 192),
            window_bg: Rgb::new(255, 255, 255),
            window_text: Rgb::new(0, 0, 0),
            menu_bar: Rgb::new(255, 255, 255),
            menu_text: Rgb::new(0, 0, 0),
            active_title: Rgb::new(0, 64, 128),
            inactive_title: Rgb::new(0, 128, 128),
            active_title_text: Rgb::new(255, 255, 255),
            active_border: Rgb::new(0, 128, 128),
            inactive_border: Rgb::new(192, 192, 192),
            window_frame: Rgb::new(0, 0, 0),
            scrollbars: Rgb::new(0, 128, 128),
            button_face: Rgb::new(192, 192, 192),
            button_shadow: Rgb::new(128, 128, 128),
            button_text: Rgb::new(0, 0, 0),
            button_highlight: Rgb::new(255, 255, 255),
            disabled_text: Rgb::new(128, 128, 128),
            highlight: Rgb::new(0, 128, 128),
            highlighted_text: Rgb::new(255, 255, 255),
            inactive_title_text: Rgb::new(192, 192, 192),
        }
    }

    /// Authentic `Fluorescent` scheme from Windows 3.1 `CONTROL.INI`.
    pub fn fluorescent() -> Self {
        Self {
            name: "Fluorescent".to_string(),
            desktop: Rgb::new(0, 0, 0),
            app_workspace: Rgb::new(128, 128, 128),
            window_bg: Rgb::new(255, 255, 255),
            window_text: Rgb::new(0, 0, 0),
            menu_bar: Rgb::new(0, 255, 0),
            menu_text: Rgb::new(0, 0, 0),
            active_title: Rgb::new(255, 0, 255),
            inactive_title: Rgb::new(0, 0, 0),
            active_title_text: Rgb::new(0, 0, 0),
            active_border: Rgb::new(0, 255, 0),
            inactive_border: Rgb::new(128, 128, 128),
            window_frame: Rgb::new(0, 0, 0),
            scrollbars: Rgb::new(192, 192, 192),
            button_face: Rgb::new(192, 192, 192),
            button_shadow: Rgb::new(128, 128, 128),
            button_text: Rgb::new(0, 0, 0),
            button_highlight: Rgb::new(255, 255, 255),
            disabled_text: Rgb::new(128, 128, 128),
            highlight: Rgb::new(0, 0, 0),
            highlighted_text: Rgb::new(0, 255, 0),
            inactive_title_text: Rgb::new(255, 255, 255),
        }
    }

    /// `Arizona` scheme.
    pub fn arizona() -> Self {
        let mut s = Self::windows_default();
        s.name = "Arizona".to_string();
        s.desktop = Rgb::new(128, 128, 128);
        s.active_title = Rgb::new(0, 128, 128);
        s.inactive_title = Rgb::new(255, 255, 255);
        s.active_border = Rgb::new(128, 64, 0);
        s.highlight = Rgb::new(0, 128, 128);
        s
    }

    /// `Emerald City` scheme.
    pub fn emerald_city() -> Self {
        let mut s = Self::windows_default();
        s.name = "Emerald City".to_string();
        s.desktop = Rgb::new(0, 64, 0);
        s.active_title = Rgb::new(0, 128, 64);
        s.inactive_title = Rgb::new(0, 64, 0);
        s.inactive_title_text = Rgb::new(192, 192, 192);
        s.highlight = Rgb::new(0, 128, 64);
        s
    }

    /// `Monochrome` scheme.
    pub fn monochrome() -> Self {
        let mut s = Self::windows_default();
        s.name = "Monochrome".to_string();
        s.desktop = Rgb::new(192, 192, 192);
        s.active_title = Rgb::new(0, 0, 0);
        s.inactive_title = Rgb::new(255, 255, 255);
        s.highlight = Rgb::new(0, 0, 0);
        s
    }

    /// `Plasma Power Saver` scheme.
    pub fn plasma_power_saver() -> Self {
        let mut s = Self::windows_default();
        s.name = "Plasma Power Saver".to_string();
        s.desktop = Rgb::new(0, 0, 0);
        s.app_workspace = Rgb::new(0, 0, 0);
        s.window_bg = Rgb::new(0, 0, 0);
        s.window_text = Rgb::new(255, 255, 255);
        s.active_title = Rgb::new(128, 0, 128);
        s.inactive_title = Rgb::new(0, 0, 128);
        s.inactive_title_text = Rgb::new(192, 192, 192);
        s.highlight = Rgb::new(128, 0, 128);
        s
    }

    /// Built-in Windows 3.1 color schemes.
    pub fn builtin_schemes() -> Vec<Self> {
        vec![
            Self::windows_default(),
            Self::hotdog_stand(),
            Self::ocean(),
            Self::fluorescent(),
            Self::arizona(),
            Self::emerald_city(),
            Self::monochrome(),
            Self::plasma_power_saver(),
        ]
    }
}

/// `Desktop` applet state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopSettings {
    pub pattern: String,
    pub wallpaper: String,
    pub wallpaper_tiled: bool,
    pub screen_saver: String,
    pub screen_saver_delay_min: u16,
    pub fast_alt_tab: bool,
    pub icon_spacing: u16,
    pub wrap_icon_titles: bool,
    /// Sizing grid granularity (0..=49; Windows 3.1 multiplies by 8 pixels).
    pub sizing_grid_granularity: u8,
    /// Window border width in pixels (1..=50, default 3).
    pub border_width: u8,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            pattern: "(None)".to_string(),
            wallpaper: "(None)".to_string(),
            wallpaper_tiled: true,
            screen_saver: "(None)".to_string(),
            screen_saver_delay_min: 2,
            fast_alt_tab: true,
            icon_spacing: 75,
            wrap_icon_titles: true,
            sizing_grid_granularity: 0,
            border_width: 3,
        }
    }
}

/// `Mouse` applet state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MouseSettings {
    /// Mouse tracking speed (1..=7, default 4).
    pub tracking_speed: u8,
    /// Double-click interval in milliseconds (100..=900, default 452).
    pub double_click_speed_ms: u16,
    pub swap_left_right: bool,
    pub mouse_trails: bool,
}

impl Default for MouseSettings {
    fn default() -> Self {
        Self {
            tracking_speed: 4,
            double_click_speed_ms: 452,
            swap_left_right: false,
            mouse_trails: false,
        }
    }
}

/// `Date/Time` applet state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DateTimeSettings {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl Default for DateTimeSettings {
    fn default() -> Self {
        Self {
            year: 1992,
            month: 4,
            day: 6,
            hour: 12,
            minute: 0,
            second: 0,
        }
    }
}

impl DateTimeSettings {
    pub fn set_date(&mut self, year: u16, month: u8, day: u8) -> bool {
        if !(1980..=2099).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
            return false;
        }
        self.year = year;
        self.month = month;
        self.day = day;
        true
    }

    pub fn set_time(&mut self, hour: u8, minute: u8, second: u8) -> bool {
        if hour > 23 || minute > 59 || second > 59 {
            return false;
        }
        self.hour = hour;
        self.minute = minute;
        self.second = second;
        true
    }
}

/// `Keyboard` applet state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyboardSettings {
    /// Delay before first repeat (0 = shortest .. 3 = longest).
    pub repeat_delay: u8,
    /// Repeat rate (0 = slowest .. 31 = fastest).
    pub repeat_rate: u8,
}

impl Default for KeyboardSettings {
    fn default() -> Self {
        Self {
            repeat_delay: 1,
            repeat_rate: 31,
        }
    }
}

/// `Sound` applet state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoundSettings {
    pub enable_system_sounds: bool,
    pub event_sounds: BTreeMap<String, String>,
}

impl Default for SoundSettings {
    fn default() -> Self {
        let mut events = BTreeMap::new();
        events.insert("Windows Start".to_string(), "TADA.WAV".to_string());
        events.insert("Windows Exit".to_string(), "CHIMES.WAV".to_string());
        events.insert("Default Beep".to_string(), "DING.WAV".to_string());
        events.insert("Asterisk".to_string(), "CHORD.WAV".to_string());
        events.insert("Critical Stop".to_string(), "CHORD.WAV".to_string());
        events.insert("Exclamation".to_string(), "CHORD.WAV".to_string());
        events.insert("Question".to_string(), "CHORD.WAV".to_string());
        Self {
            enable_system_sounds: true,
            event_sounds: events,
        }
    }
}

/// Serial port configuration for `Ports` applet (`COM1:`..`COM4:`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComPortSettings {
    pub baud_rate: u32,
    pub data_bits: u8,
    pub parity: String,
    pub stop_bits: String,
    pub flow_control: String,
}

impl Default for ComPortSettings {
    fn default() -> Self {
        Self {
            baud_rate: 9600,
            data_bits: 8,
            parity: "None".to_string(),
            stop_bits: "1".to_string(),
            flow_control: "Xon / Xoff".to_string(),
        }
    }
}

/// `Fonts` applet state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FontsSettings {
    pub enable_truetype: bool,
    pub truetype_only: bool,
    pub installed_fonts: Vec<String>,
}

impl Default for FontsSettings {
    fn default() -> Self {
        Self {
            enable_truetype: true,
            truetype_only: false,
            installed_fonts: vec![
                "Arial (TrueType)".to_string(),
                "Courier New (TrueType)".to_string(),
                "Times New Roman (TrueType)".to_string(),
                "Symbol (TrueType)".to_string(),
                "Wingdings (TrueType)".to_string(),
                "MS Sans Serif 8,10,12,14,18,24 (VGA res)".to_string(),
                "MS Serif 8,10,12,14,18,24 (VGA res)".to_string(),
                "Fixedsys (VGA res)".to_string(),
            ],
        }
    }
}

/// `Printers` applet state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintersSettings {
    pub default_printer: Option<String>,
    pub installed_printers: Vec<String>,
    pub use_print_manager: bool,
}

impl Default for PrintersSettings {
    fn default() -> Self {
        Self {
            default_printer: Some("HP LaserJet III on LPT1:".to_string()),
            installed_printers: vec![
                "HP LaserJet III on LPT1:".to_string(),
                "Generic / Text Only on FILE:".to_string(),
            ],
            use_print_manager: true,
        }
    }
}

/// `International` applet state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InternationalSettings {
    pub country: String,
    pub language: String,
    pub keyboard_layout: String,
    pub measurement: String,
    pub list_separator: char,
    pub currency_symbol: String,
    pub short_date_format: String,
}

impl Default for InternationalSettings {
    fn default() -> Self {
        Self {
            country: "United States".to_string(),
            language: "English (American)".to_string(),
            keyboard_layout: "US".to_string(),
            measurement: "English".to_string(),
            list_separator: ',',
            currency_symbol: "$".to_string(),
            short_date_format: "M/d/yy".to_string(),
        }
    }
}

/// `386 Enhanced` applet state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Enhanced386Settings {
    pub swapfile_type: String,
    pub swapfile_size_kb: u32,
    pub use_32bit_disk_access: bool,
    pub foreground_priority: u16,
    pub background_priority: u16,
    pub minimum_timeslice_ms: u16,
}

impl Default for Enhanced386Settings {
    fn default() -> Self {
        Self {
            swapfile_type: "Permanent".to_string(),
            swapfile_size_kb: 8192,
            use_32bit_disk_access: true,
            foreground_priority: 100,
            background_priority: 50,
            minimum_timeslice_ms: 20,
        }
    }
}

/// `Drivers` applet state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriversSettings {
    pub installed_drivers: Vec<String>,
}

impl Default for DriversSettings {
    fn default() -> Self {
        Self {
            installed_drivers: vec![
                "MIDI Mapper".to_string(),
                "Timer".to_string(),
                "Sound Blaster 1.5 Wave and MIDI".to_string(),
                "[MCI] Sound".to_string(),
                "[MCI] MIDI Sequencer".to_string(),
                "[MCI] CD Audio".to_string(),
            ],
        }
    }
}

/// Result returned when executing a Control Panel menu command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlPanelAction {
    None,
    OpenedApplet(ControlApplet),
    OpenHelp(&'static str),
    Exit,
}

/// Complete Windows 3.1 `control.exe` state machine.
#[derive(Debug, Clone)]
pub struct ControlPanel {
    pub edition: Win3xEdition,
    pub icons: Vec<AppletIcon>,
    pub selected_applet: Option<ControlApplet>,
    pub open_applet: Option<ControlApplet>,
    pub color_schemes: Vec<ColorScheme>,
    pub active_scheme_name: String,
    pub desktop: DesktopSettings,
    pub mouse: MouseSettings,
    pub date_time: DateTimeSettings,
    pub keyboard: KeyboardSettings,
    pub sound: SoundSettings,
    pub ports: BTreeMap<String, ComPortSettings>,
    pub fonts: FontsSettings,
    pub printers: PrintersSettings,
    pub international: InternationalSettings,
    pub enhanced_386: Enhanced386Settings,
    pub drivers: DriversSettings,
}

impl ControlPanel {
    /// Create Control Panel with all 12 Win 3.1 applets, built-in color schemes, and default states.
    pub fn new(edition: Win3xEdition) -> Self {
        let mut icons = Vec::with_capacity(12);
        for (idx, &applet) in ControlApplet::ALL.iter().enumerate() {
            let col = (idx % 4) as i32;
            let row = (idx / 4) as i32;
            icons.push(AppletIcon {
                applet,
                label: applet.display_name().to_string(),
                cpl_file: applet.cpl_module().to_string(),
                description: applet.description().to_string(),
                pos: Point::new(24 + col * 86, 16 + row * 72),
            });
        }

        let mut ports = BTreeMap::new();
        for n in 1..=4 {
            ports.insert(format!("COM{}:", n), ComPortSettings::default());
        }

        Self {
            edition,
            icons,
            selected_applet: Some(ControlApplet::Color),
            open_applet: None,
            color_schemes: ColorScheme::builtin_schemes(),
            active_scheme_name: "Windows Default".to_string(),
            desktop: DesktopSettings::default(),
            mouse: MouseSettings::default(),
            date_time: DateTimeSettings::default(),
            keyboard: KeyboardSettings::default(),
            sound: SoundSettings::default(),
            ports,
            fonts: FontsSettings::default(),
            printers: PrintersSettings::default(),
            international: InternationalSettings::default(),
            enhanced_386: Enhanced386Settings::default(),
            drivers: DriversSettings::default(),
        }
    }

    /// Build the exact Control Panel menubar (`Settings` with all 12 applets + `Exit`, `Help`).
    pub fn menubar(&self) -> MenuBar {
        let mut settings_items: Vec<MenuItem> = ControlApplet::ALL
            .iter()
            .map(|&a| MenuItem::command(a.command_id(), a.menu_label(), None))
            .collect();
        settings_items.push(MenuItem::separator());
        settings_items.push(MenuItem::command(cmd::SET_EXIT, "E&xit", None));

        let help_menu = Menu::new(
            "&Help",
            vec![
                MenuItem::command(cmd::HELP_CONTENTS, "&Contents", None),
                MenuItem::command(cmd::HELP_SEARCH, "&Search for Help on...", None),
                MenuItem::command(cmd::HELP_HOW_TO_USE, "&How to Use Help", None),
                MenuItem::separator(),
                MenuItem::command(cmd::HELP_ABOUT, "&About Control Panel...", None),
            ],
        );

        MenuBar {
            menus: vec![Menu::new("&Settings", settings_items), help_menu],
        }
    }

    /// Execute a Control Panel menu command ID.
    pub fn execute_command(&mut self, command_id: u16) -> ControlPanelAction {
        if command_id == cmd::SET_EXIT {
            self.open_applet = None;
            return ControlPanelAction::Exit;
        }
        if let Some(&applet) = ControlApplet::ALL
            .iter()
            .find(|a| a.command_id() == command_id)
        {
            self.selected_applet = Some(applet);
            self.open_applet = Some(applet);
            return ControlPanelAction::OpenedApplet(applet);
        }
        match command_id {
            cmd::HELP_CONTENTS => ControlPanelAction::OpenHelp("Contents"),
            cmd::HELP_SEARCH => ControlPanelAction::OpenHelp("Search"),
            cmd::HELP_HOW_TO_USE => ControlPanelAction::OpenHelp("How to Use Help"),
            cmd::HELP_ABOUT => ControlPanelAction::OpenHelp("About Control Panel"),
            _ => ControlPanelAction::None,
        }
    }

    /// Return the currently active color scheme.
    pub fn active_color_scheme(&self) -> &ColorScheme {
        self.color_schemes
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case(&self.active_scheme_name))
            .unwrap_or(&self.color_schemes[0])
    }

    /// Activate a color scheme by name (case-insensitive).
    pub fn select_color_scheme(&mut self, name: &str) -> bool {
        if let Some(found) = self
            .color_schemes
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case(name))
            .map(|s| s.name.clone())
        {
            self.active_scheme_name = found;
            true
        } else {
            false
        }
    }

    /// Save or overwrite a custom color scheme and make it active.
    pub fn save_custom_scheme(&mut self, scheme: ColorScheme) {
        let name = scheme.name.clone();
        if let Some(existing) = self
            .color_schemes
            .iter_mut()
            .find(|s| s.name.eq_ignore_ascii_case(&name))
        {
            *existing = scheme;
        } else {
            self.color_schemes.push(scheme);
        }
        self.active_scheme_name = name;
    }

    /// Update Desktop wallpaper, pattern, tiling, and sizing grid granularity.
    pub fn apply_desktop_settings(
        &mut self,
        wallpaper: &str,
        pattern: &str,
        tiled: bool,
        granularity: u8,
    ) {
        self.desktop.wallpaper = wallpaper.to_string();
        self.desktop.pattern = pattern.to_string();
        self.desktop.wallpaper_tiled = tiled;
        self.desktop.sizing_grid_granularity = granularity.min(49);
    }

    /// Update Mouse double-click speed (clamped to authentic 100..=900 ms) and tracking speed.
    pub fn apply_mouse_settings(
        &mut self,
        tracking_speed: u8,
        double_click_speed_ms: u16,
        swap_left_right: bool,
        mouse_trails: bool,
    ) {
        self.mouse.tracking_speed = tracking_speed.clamp(1, 7);
        self.mouse.double_click_speed_ms = double_click_speed_ms.clamp(100, 900);
        self.mouse.swap_left_right = swap_left_right;
        self.mouse.mouse_trails = mouse_trails;
    }

    /// Serialize the `[colors]`, `[Desktop]`, and `[windows]` sections of `WIN.INI`.
    pub fn serialize_win_ini_sections(&self) -> String {
        let c = self.active_color_scheme();
        let mut out = String::new();
        let _ = writeln!(out, "[colors]");
        let _ = writeln!(out, "Background={}", c.desktop.format_ini());
        let _ = writeln!(out, "AppWorkspace={}", c.app_workspace.format_ini());
        let _ = writeln!(out, "Window={}", c.window_bg.format_ini());
        let _ = writeln!(out, "WindowText={}", c.window_text.format_ini());
        let _ = writeln!(out, "Menu={}", c.menu_bar.format_ini());
        let _ = writeln!(out, "MenuText={}", c.menu_text.format_ini());
        let _ = writeln!(out, "ActiveTitle={}", c.active_title.format_ini());
        let _ = writeln!(out, "InactiveTitle={}", c.inactive_title.format_ini());
        let _ = writeln!(out, "TitleText={}", c.active_title_text.format_ini());
        let _ = writeln!(out, "ActiveBorder={}", c.active_border.format_ini());
        let _ = writeln!(out, "InactiveBorder={}", c.inactive_border.format_ini());
        let _ = writeln!(out, "WindowFrame={}", c.window_frame.format_ini());
        let _ = writeln!(out, "Scrollbar={}", c.scrollbars.format_ini());
        let _ = writeln!(out, "ButtonFace={}", c.button_face.format_ini());
        let _ = writeln!(out, "ButtonShadow={}", c.button_shadow.format_ini());
        let _ = writeln!(out, "ButtonText={}", c.button_text.format_ini());
        let _ = writeln!(out, "ButtonHilight={}", c.button_highlight.format_ini());
        let _ = writeln!(out, "GrayText={}", c.disabled_text.format_ini());
        let _ = writeln!(out, "Hilight={}", c.highlight.format_ini());
        let _ = writeln!(out, "HilightText={}", c.highlighted_text.format_ini());
        let _ = writeln!(
            out,
            "InactiveTitleText={}",
            c.inactive_title_text.format_ini()
        );
        let _ = writeln!(out);
        let _ = writeln!(out, "[Desktop]");
        let _ = writeln!(out, "Pattern={}", self.desktop.pattern);
        let _ = writeln!(out, "Wallpaper={}", self.desktop.wallpaper);
        let _ = writeln!(
            out,
            "TileWallpaper={}",
            if self.desktop.wallpaper_tiled { 1 } else { 0 }
        );
        let _ = writeln!(
            out,
            "GridGranularity={}",
            self.desktop.sizing_grid_granularity
        );
        let _ = writeln!(out, "IconSpacing={}", self.desktop.icon_spacing);
        let _ = writeln!(out);
        let _ = writeln!(out, "[windows]");
        let _ = writeln!(out, "DoubleClickSpeed={}", self.mouse.double_click_speed_ms);
        let _ = writeln!(
            out,
            "SwapMouseButtons={}",
            if self.mouse.swap_left_right { 1 } else { 0 }
        );
        let _ = writeln!(out, "BorderWidth={}", self.desktop.border_width);
        out
    }

    /// Serialize `CONTROL.INI` (`[current]` color scheme entry).
    pub fn serialize_control_ini(&self) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "[current]");
        let _ = writeln!(out, "color schemes={}", self.active_scheme_name);
        out
    }
}
