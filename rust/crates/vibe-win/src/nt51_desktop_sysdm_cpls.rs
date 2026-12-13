#![forbid(unsafe_code)]

//! Wave 247: 1:1 NT 5.1 Control Panel Applets & System Properties Dialogs
//! (`desk.cpl`, `sysdm.cpl`, `timedate.cpl`, `main.cpl`, `appwiz.cpl`, `ncpa.cpl`).
//!
//! Verified directly against `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `shell/cpls/desknt5/desk.rc`, `deskid.h` and `shell/themes/themeui/resource.h`
//! - `shell/cpls/system/sysdm.rc`, `resource.h`
//! - `shell/cpls/utc/timedate.rc`, `rc.h`, `timezone.ini`
//! - `shell/cpls/main/main.rc`, `rc.h`
//! - `shell/cpls/appwzdui/appwiz.rc`, `appwizid.h`
//! - `net/config/shell/statmon/statmon.rc`, `lanui/lanui.rc`, `netcfg/tcpipcfg/resource.h`
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// Exact NT 5.1 dialog and control IDs verified against the Windows XP SP1 source tree.
pub mod nt51_ids {
    /// `desk.cpl` and `themeui.dll` IDs (`deskid.h`, `themeui/resource.h`).
    pub mod desk {
        pub const DLG_THEMESPG: u16 = 1000;
        pub const DLG_BACKGROUND: u16 = 151;
        pub const DLG_SCREENSAVER: u16 = 1015;
        pub const DLG_APPEARANCEPG: u16 = 1001;
        pub const DLG_SINGLEMONITOR: u16 = 1007;

        pub const IDS_TAB_THEMES: u16 = 1240;
        pub const IDS_TAB_DESKTOP: u16 = 1241;
        pub const IDS_TAB_SCREENSAVER: u16 = 1242;
        pub const IDS_TAB_APPEARANCE: u16 = 1243;
        pub const IDS_TAB_SETTINGS: u16 = 1244;

        pub const IDC_THPG_THEMELIST: u16 = 1101;
        pub const IDC_THPG_THEME_PREVIEW: u16 = 1103;
        pub const IDC_THPG_SAVEAS: u16 = 1107;
        pub const IDC_THPG_DELETETHEME: u16 = 1108;

        pub const IDC_WALLLIST: u16 = 1101;
        pub const IDC_BROWSEWALL: u16 = 1103;
        pub const IDC_CENTER: u16 = 1104;
        pub const IDC_TILE: u16 = 1105;
        pub const IDC_BACKPREV: u16 = 1108;

        pub const IDC_APPG_APPEARPREVIEW: u16 = 1110;
        pub const IDC_APPG_LOOKFEEL: u16 = 1111;
        pub const IDC_APPG_COLORSCHEME: u16 = 1114;
        pub const IDC_APPG_WNDSIZE: u16 = 1116;

        pub const IDC_COLORBOX: u16 = 1807;
        pub const IDC_SCREENSIZE: u16 = 1808;
        pub const IDC_MONITOR_BITMAP: u16 = 3108;
    }

    /// `sysdm.cpl` IDs (`shell/cpls/system/resource.h`).
    pub mod sysdm {
        pub const IDD_GENERAL: u16 = 101;
        pub const IDD_ADVANCEDPERF: u16 = 103;
        pub const IDD_ENVVARS: u16 = 105;
        pub const IDD_VISUALEFFECTS: u16 = 112;
        pub const IDD_ADVANCED: u16 = 115;
        pub const IDD_HARDWARE: u16 = 2000;

        pub const IDC_ENVVAR_SYS_LB_SYSVARS: u16 = 400;
        pub const IDC_ENVVAR_SYS_LB_USERVARS: u16 = 402;
        pub const IDC_ENVVAR_SYS_NEWSV: u16 = 407;
        pub const IDC_ENVVAR_SYS_EDITSV: u16 = 408;
        pub const IDC_ENVVAR_SYS_DELSV: u16 = 409;
        pub const IDC_ENVVAR_SYS_NEWUV: u16 = 412;
        pub const IDC_ENVVAR_SYS_EDITUV: u16 = 413;
        pub const IDC_ENVVAR_SYS_NDELUV: u16 = 414;

        pub const IDC_DEVMGR_START: u16 = 2006;

        pub const IDC_VFX_TREE: u16 = 2020;
        pub const IDC_VFX_AUTO: u16 = 2021;
        pub const IDC_VFX_BESTLOOKS: u16 = 2022;
        pub const IDC_VFX_BESTPERF: u16 = 2023;
        pub const IDC_VFX_CUSTOM: u16 = 2024;
    }

    /// `timedate.cpl` IDs (`shell/cpls/utc/rc.h`).
    pub mod timedate {
        pub const DLG_DATETIME: u16 = 1;
        pub const DLG_TIMEZONE: u16 = 2;
        pub const DLG_ADVANCED: u16 = 3;

        pub const IDD_AUTOMAGIC: u16 = 100;
        pub const IDD_TIMEZONES: u16 = 101;
        pub const IDD_TIMEMAP: u16 = 102;
        pub const IDD_GROUPBOX1: u16 = 103;
        pub const IDD_GROUPBOX2: u16 = 104;

        pub const DATETIME_HOUR: u16 = 701;
        pub const DATETIME_MINUTE: u16 = 702;
        pub const DATETIME_SECOND: u16 = 703;
        pub const DATETIME_YEAR: u16 = 706;
        pub const DATETIME_TARROW: u16 = 709;
        pub const DATETIME_AMPM: u16 = 710;
        pub const DATETIME_CALENDAR: u16 = 711;
        pub const DATETIME_CLOCK: u16 = 712;
        pub const DATETIME_MONTHNAME: u16 = 713;
        pub const DATETIME_YARROW: u16 = 714;
        pub const DATETIME_CURTZ: u16 = 716;

        pub const DATETIME_AUTOSETFROMINTERNET: u16 = 720;
        pub const DATETIME_INTERNET_SERVER_EDIT: u16 = 721;
        pub const DATETIME_INTERNET_UPDATENOW: u16 = 726;
    }

    /// `main.cpl` IDs (`shell/cpls/main/rc.h`).
    pub mod main {
        pub const DLG_MOUSE_BUTTONS: u16 = 100;
        pub const DLG_MOUSE_POINTER: u16 = 101;
        pub const DLG_MOUSE_MOTION: u16 = 103;
        pub const DLG_HARDWARE: u16 = 106;
        pub const DLG_MOUSE_WHEEL: u16 = 108;

        pub const IDBTN_BUTTONSWAP: u16 = 101;
        pub const MOUSE_CLICKSCROLL: u16 = 105;
        pub const MOUSE_DBLCLK_TEST_AREA: u16 = 106;
        pub const IDCK_CLICKLOCK: u16 = 114;

        pub const ID_CURSORLIST: u16 = 101;
        pub const ID_DEFAULT: u16 = 103;
        pub const ID_SCHEMECOMBO: u16 = 113;
        pub const ID_CURSORSHADOW: u16 = 114;

        pub const MOUSE_SPEEDSCROLL: u16 = 101;
        pub const MOUSE_TRAILS: u16 = 103;
        pub const MOUSE_TRAILSCROLL: u16 = 104;
        pub const MOUSE_SNAPDEF: u16 = 109;
        pub const MOUSE_VANISH: u16 = 114;
        pub const MOUSE_SONAR: u16 = 115;
        pub const MOUSE_ENHANCED_MOTION: u16 = 116;

        pub const IDRAD_SCROLL_LINES: u16 = 103;
        pub const IDRAD_SCROLL_PAGE: u16 = 104;
        pub const IDC_SPIN_SCROLL_LINES: u16 = 106;
    }

    /// `appwiz.cpl` IDs (`shell/cpls/appwzdui/appwiz.rc`).
    pub mod appwiz {
        pub const DLG_INSTUNINSTALL: u16 = 100;
        pub const IDC_PROGRAM_LIST: u16 = 1001;
        pub const IDC_SORT_COMBO: u16 = 1002;
        pub const IDC_SHOW_UPDATES: u16 = 1003;
        pub const IDC_BTN_REMOVE: u16 = 1004;
        pub const IDC_BTN_REPAIR: u16 = 1005;
        pub const IDC_COMPONENTS_LIST: u16 = 1010;
    }

    /// `ncpa.cpl`, `netshell.dll`, and `tcpipcfg` IDs.
    pub mod ncpa {
        pub const IDD_STATMON_GENERAL_LAN: u16 = 2001;
        pub const IDD_LAN_NETWORKING: u16 = 2002;
        pub const IDD_TCP_IPADDR: u16 = 2323;

        pub const IDC_IPADDR_IP: u16 = 1002;
        pub const IDC_IPADDR_SUB: u16 = 1003;
        pub const IDC_IPADDR_GATE: u16 = 1004;
        pub const IDC_DNS_DHCP: u16 = 1009;
        pub const IDC_DNS_FIXED: u16 = 1010;
        pub const IDC_DNS_PRIMARY: u16 = 1011;
        pub const IDC_DNS_SECONDARY: u16 = 1012;
        pub const IDC_PSB_PROPERTIES: u16 = 2101;
        pub const IDC_PSB_DISCONNECT: u16 = 2102;
        pub const IDC_PSB_REPAIR: u16 = 2103;
    }
}

/// Dialog coordinates in pixels/dialog units for draw-call descriptors.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CplRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl CplRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }
}

/// Native Win32 control classes emitted by Control Panel applets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CplControlKind {
    GroupBox,
    Label,
    Button,
    DefaultButton,
    CheckBox,
    RadioButton,
    ComboBox,
    ListBox,
    ListView,
    TreeView,
    EditBox,
    Trackbar,
    SpinButton,
    IpAddressInput,
    WorldMap,
    Separator,
}

/// Lifecycle state of an interactive Control Panel property sheet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CplDialogResult {
    Active,
    Applied,
    Accepted,
    Cancelled,
}

/// Calendar day cell emitted by `DateTimeCpl`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalendarDayCell {
    pub row: u8,
    pub col: u8,
    pub day: u8,
    pub in_current_month: bool,
    pub selected: bool,
    pub is_today: bool,
}

/// Declarative draw-call descriptor emitted by every Control Panel applet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CplDrawCommand {
    WindowFrame {
        title: String,
        width: i32,
        height: i32,
        dialog_id: u16,
    },
    TabStrip {
        tabs: Vec<String>,
        active_index: usize,
        rect: CplRect,
    },
    Control {
        id: u16,
        kind: CplControlKind,
        rect: CplRect,
        text: String,
        enabled: bool,
        checked: bool,
        value: i32,
        min: i32,
        max: i32,
    },
    ListItem {
        control_id: u16,
        index: usize,
        columns: Vec<String>,
        selected: bool,
        checked: bool,
    },
    TreeNode {
        control_id: u16,
        depth: u8,
        text: String,
        expanded: bool,
        selected: bool,
        checked: Option<bool>,
    },
    MonitorPreview {
        rect: CplRect,
        wallpaper: String,
        position: String,
        theme_style: String,
        color_scheme: String,
        resolution: String,
    },
    CalendarHeader {
        rect: CplRect,
        headers: [&'static str; 7],
    },
    CalendarCell {
        rect: CplRect,
        cell: CalendarDayCell,
    },
    ClockHands {
        rect: CplRect,
        hour_12: u8,
        minute: u8,
        second: u8,
        is_pm: bool,
    },
    FooterButtons {
        ok_enabled: bool,
        cancel_enabled: bool,
        apply_enabled: bool,
    },
}

// ============================================================================
// 1. DisplayPropertiesCpl (desk.cpl)
// ============================================================================

/// The 5 tabs of `Display Properties` (`desk.cpl` `IDS_TAB_THEMES..IDS_TAB_SETTINGS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayTab {
    Themes,
    Desktop,
    ScreenSaver,
    Appearance,
    Settings,
}

impl DisplayTab {
    pub const ALL: [DisplayTab; 5] = [
        DisplayTab::Themes,
        DisplayTab::Desktop,
        DisplayTab::ScreenSaver,
        DisplayTab::Appearance,
        DisplayTab::Settings,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            DisplayTab::Themes => "Themes",
            DisplayTab::Desktop => "Desktop",
            DisplayTab::ScreenSaver => "Screen Saver",
            DisplayTab::Appearance => "Appearance",
            DisplayTab::Settings => "Settings",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            DisplayTab::Themes => 0,
            DisplayTab::Desktop => 1,
            DisplayTab::ScreenSaver => 2,
            DisplayTab::Appearance => 3,
            DisplayTab::Settings => 4,
        }
    }

    pub const fn dialog_id(self) -> u16 {
        match self {
            DisplayTab::Themes => nt51_ids::desk::DLG_THEMESPG,
            DisplayTab::Desktop => nt51_ids::desk::DLG_BACKGROUND,
            DisplayTab::ScreenSaver => nt51_ids::desk::DLG_SCREENSAVER,
            DisplayTab::Appearance => nt51_ids::desk::DLG_APPEARANCEPG,
            DisplayTab::Settings => nt51_ids::desk::DLG_SINGLEMONITOR,
        }
    }
}

/// Wallpaper placement mode on the Desktop tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WallpaperPosition {
    Center,
    Tile,
    Stretch,
}

impl WallpaperPosition {
    pub const fn label(self) -> &'static str {
        match self {
            WallpaperPosition::Center => "Center",
            WallpaperPosition::Tile => "Tile",
            WallpaperPosition::Stretch => "Stretch",
        }
    }
}

/// Windows and buttons visual style on the Appearance tab (`IDC_APPG_LOOKFEEL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisualStyle {
    WindowsXpStyle,
    WindowsClassicStyle,
}

impl VisualStyle {
    pub const fn label(self) -> &'static str {
        match self {
            VisualStyle::WindowsXpStyle => "Windows XP style",
            VisualStyle::WindowsClassicStyle => "Windows Classic style",
        }
    }
}

/// Color scheme on the Appearance tab (`IDC_APPG_COLORSCHEME`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColorScheme {
    DefaultBlue,
    OliveGreen,
    Silver,
    WindowsStandard,
}

impl ColorScheme {
    pub const fn label(self) -> &'static str {
        match self {
            ColorScheme::DefaultBlue => "Default (blue)",
            ColorScheme::OliveGreen => "Olive Green",
            ColorScheme::Silver => "Silver",
            ColorScheme::WindowsStandard => "Windows Standard",
        }
    }

    pub const fn primary_accent_rgb(self) -> (u8, u8, u8) {
        match self {
            ColorScheme::DefaultBlue => (0, 84, 227),
            ColorScheme::OliveGreen => (139, 161, 105),
            ColorScheme::Silver => (176, 179, 198),
            ColorScheme::WindowsStandard => (10, 36, 106),
        }
    }
}

/// Color quality dropdown on the Settings tab (`IDC_COLORBOX`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColorQuality {
    Medium16Bit,
    Highest32Bit,
}

impl ColorQuality {
    pub const fn label(self) -> &'static str {
        match self {
            ColorQuality::Medium16Bit => "Medium (16 bit)",
            ColorQuality::Highest32Bit => "Highest (32 bit)",
        }
    }

    pub const fn bits_per_pixel(self) -> u8 {
        match self {
            ColorQuality::Medium16Bit => 16,
            ColorQuality::Highest32Bit => 32,
        }
    }
}

/// Font size selector on the Appearance tab (`IDC_APPG_WNDSIZE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppearanceFontSize {
    Normal,
    Large,
    ExtraLarge,
}

impl AppearanceFontSize {
    pub const fn label(self) -> &'static str {
        match self {
            AppearanceFontSize::Normal => "Normal",
            AppearanceFontSize::Large => "Large Fonts",
            AppearanceFontSize::ExtraLarge => "Extra Large Fonts",
        }
    }
}

/// Supported screen resolutions for the Settings tab slider (`640x480`..`1920x1080`).
pub const DISPLAY_RESOLUTIONS: [(u16, u16); 12] = [
    (640, 480),
    (800, 600),
    (1024, 768),
    (1152, 864),
    (1280, 720),
    (1280, 800),
    (1280, 1024),
    (1366, 768),
    (1440, 900),
    (1600, 900),
    (1680, 1050),
    (1920, 1080),
];

/// Default built-in wallpaper catalog for `desk.cpl`.
pub const DEFAULT_WALLPAPERS: [&str; 7] = [
    "(None)",
    "Autumn",
    "Azul",
    "Bliss",
    "Bloom",
    "Harmony",
    "Hero",
];

/// Built-in NT 5.1 screen savers.
pub const DEFAULT_SCREENSAVERS: [&str; 8] = [
    "(None)",
    "3D FlowerBox",
    "3D Pipes",
    "3D Text",
    "Blank",
    "Marquee",
    "Starfield",
    "Windows XP",
];

/// Committed or pending settings snapshot for `DisplayPropertiesCpl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplaySettings {
    pub theme_name: String,
    pub wallpaper_index: usize,
    pub wallpaper_position: WallpaperPosition,
    pub desktop_color_rgb: (u8, u8, u8),
    pub screensaver_index: usize,
    pub screensaver_wait_minutes: u16,
    pub screensaver_password_protect: bool,
    pub visual_style: VisualStyle,
    pub color_scheme: ColorScheme,
    pub font_size: AppearanceFontSize,
    pub resolution_index: usize,
    pub color_quality: ColorQuality,
}

impl Default for DisplaySettings {
    fn default() -> Self {
        Self {
            theme_name: "Windows XP".to_string(),
            wallpaper_index: 3, // "Bliss"
            wallpaper_position: WallpaperPosition::Stretch,
            desktop_color_rgb: (0, 78, 152),
            screensaver_index: 7, // "Windows XP"
            screensaver_wait_minutes: 10,
            screensaver_password_protect: false,
            visual_style: VisualStyle::WindowsXpStyle,
            color_scheme: ColorScheme::DefaultBlue,
            font_size: AppearanceFontSize::Normal,
            resolution_index: 2, // 1024x768
            color_quality: ColorQuality::Highest32Bit,
        }
    }
}

/// Interactive state machine for `desk.cpl` (Display Properties).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayPropertiesCpl {
    pub active_tab: DisplayTab,
    pub wallpapers: Vec<String>,
    pub screensavers: Vec<String>,
    pub adapter_label: String,
    pub committed: DisplaySettings,
    pub pending: DisplaySettings,
    pub result: CplDialogResult,
}

impl Default for DisplayPropertiesCpl {
    fn default() -> Self {
        Self::new()
    }
}

impl DisplayPropertiesCpl {
    pub fn new() -> Self {
        let settings = DisplaySettings::default();
        Self {
            active_tab: DisplayTab::Themes,
            wallpapers: DEFAULT_WALLPAPERS.iter().map(|s| (*s).to_string()).collect(),
            screensavers: DEFAULT_SCREENSAVERS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
            adapter_label: "Plug and Play Monitor on Standard VGA Graphics Adapter".to_string(),
            committed: settings.clone(),
            pending: settings,
            result: CplDialogResult::Active,
        }
    }

    pub fn select_tab(&mut self, tab: DisplayTab) {
        self.active_tab = tab;
    }

    pub fn is_dirty(&self) -> bool {
        self.pending != self.committed
    }

    pub fn select_theme(&mut self, theme_name: &str) {
        self.pending.theme_name = theme_name.to_string();
        if theme_name == "Windows Classic" {
            self.pending.visual_style = VisualStyle::WindowsClassicStyle;
            self.pending.color_scheme = ColorScheme::WindowsStandard;
            self.pending.wallpaper_index = 0; // (None)
        } else if theme_name == "Windows XP" {
            self.pending.visual_style = VisualStyle::WindowsXpStyle;
            self.pending.color_scheme = ColorScheme::DefaultBlue;
            if let Some(idx) = self.wallpapers.iter().position(|w| w == "Bliss") {
                self.pending.wallpaper_index = idx;
            }
        }
    }

    pub fn select_wallpaper(&mut self, name: &str) -> bool {
        if let Some(idx) = self.wallpapers.iter().position(|w| w == name) {
            self.pending.wallpaper_index = idx;
            self.pending.theme_name = "Windows XP (Modified)".to_string();
            true
        } else {
            false
        }
    }

    pub fn add_wallpaper(&mut self, name: &str) -> usize {
        if let Some(idx) = self.wallpapers.iter().position(|w| w == name) {
            self.pending.wallpaper_index = idx;
            idx
        } else {
            self.wallpapers.push(name.to_string());
            let idx = self.wallpapers.len() - 1;
            self.pending.wallpaper_index = idx;
            idx
        }
    }

    pub fn set_wallpaper_position(&mut self, pos: WallpaperPosition) {
        self.pending.wallpaper_position = pos;
    }

    pub fn set_screensaver(&mut self, index: usize, wait_minutes: u16, password_protect: bool) {
        if index < self.screensavers.len() {
            self.pending.screensaver_index = index;
        }
        self.pending.screensaver_wait_minutes = wait_minutes.clamp(1, 999);
        self.pending.screensaver_password_protect = password_protect;
    }

    pub fn set_visual_style(&mut self, style: VisualStyle) {
        self.pending.visual_style = style;
        match style {
            VisualStyle::WindowsClassicStyle => {
                self.pending.color_scheme = ColorScheme::WindowsStandard;
            }
            VisualStyle::WindowsXpStyle => {
                if self.pending.color_scheme == ColorScheme::WindowsStandard {
                    self.pending.color_scheme = ColorScheme::DefaultBlue;
                }
            }
        }
    }

    pub fn set_color_scheme(&mut self, scheme: ColorScheme) {
        self.pending.color_scheme = scheme;
        if scheme == ColorScheme::WindowsStandard {
            self.pending.visual_style = VisualStyle::WindowsClassicStyle;
        } else {
            self.pending.visual_style = VisualStyle::WindowsXpStyle;
        }
    }

    pub fn set_font_size(&mut self, size: AppearanceFontSize) {
        self.pending.font_size = size;
    }

    pub fn set_resolution_slider(&mut self, index: usize) {
        self.pending.resolution_index = index.min(DISPLAY_RESOLUTIONS.len() - 1);
    }

    pub fn set_resolution(&mut self, width: u16, height: u16) -> bool {
        if let Some(idx) = DISPLAY_RESOLUTIONS
            .iter()
            .position(|&(w, h)| w == width && h == height)
        {
            self.pending.resolution_index = idx;
            true
        } else {
            false
        }
    }

    pub fn current_resolution(&self) -> (u16, u16) {
        DISPLAY_RESOLUTIONS[self
            .pending
            .resolution_index
            .min(DISPLAY_RESOLUTIONS.len() - 1)]
    }

    pub fn current_wallpaper(&self) -> &str {
        self.wallpapers
            .get(self.pending.wallpaper_index)
            .map(String::as_str)
            .unwrap_or("(None)")
    }

    pub fn set_color_quality(&mut self, quality: ColorQuality) {
        self.pending.color_quality = quality;
    }

    pub fn apply(&mut self) -> DisplaySettings {
        self.committed = self.pending.clone();
        self.result = CplDialogResult::Applied;
        self.committed.clone()
    }

    pub fn ok(&mut self) -> DisplaySettings {
        self.committed = self.pending.clone();
        self.result = CplDialogResult::Accepted;
        self.committed.clone()
    }

    pub fn cancel(&mut self) {
        self.pending = self.committed.clone();
        self.result = CplDialogResult::Cancelled;
    }

    pub fn build_draw_commands(&self) -> Vec<CplDrawCommand> {
        let mut cmds = Vec::new();
        cmds.push(CplDrawCommand::WindowFrame {
            title: "Display Properties".to_string(),
            width: 404,
            height: 446,
            dialog_id: self.active_tab.dialog_id(),
        });
        cmds.push(CplDrawCommand::TabStrip {
            tabs: DisplayTab::ALL
                .iter()
                .map(|t| t.title().to_string())
                .collect(),
            active_index: self.active_tab.index(),
            rect: CplRect::new(8, 8, 388, 396),
        });

        let (res_w, res_h) = self.current_resolution();
        let res_str = format!("{} by {} pixels", res_w, res_h);

        match self.active_tab {
            DisplayTab::Themes => {
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_THPG_THEMELIST,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(22, 68, 220, 22),
                    text: self.pending.theme_name.clone(),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 2,
                });
                cmds.push(CplDrawCommand::MonitorPreview {
                    rect: CplRect::new(22, 118, 356, 240),
                    wallpaper: self.current_wallpaper().to_string(),
                    position: self.pending.wallpaper_position.label().to_string(),
                    theme_style: self.pending.visual_style.label().to_string(),
                    color_scheme: self.pending.color_scheme.label().to_string(),
                    resolution: res_str,
                });
            }
            DisplayTab::Desktop => {
                cmds.push(CplDrawCommand::MonitorPreview {
                    rect: CplRect::new(112, 42, 180, 146),
                    wallpaper: self.current_wallpaper().to_string(),
                    position: self.pending.wallpaper_position.label().to_string(),
                    theme_style: self.pending.visual_style.label().to_string(),
                    color_scheme: self.pending.color_scheme.label().to_string(),
                    resolution: res_str,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_WALLLIST,
                    kind: CplControlKind::ListBox,
                    rect: CplRect::new(22, 212, 230, 140),
                    text: "Background:".to_string(),
                    enabled: true,
                    checked: false,
                    value: self.pending.wallpaper_index as i32,
                    min: 0,
                    max: self.wallpapers.len().saturating_sub(1) as i32,
                });
                for (i, wall) in self.wallpapers.iter().enumerate() {
                    cmds.push(CplDrawCommand::ListItem {
                        control_id: nt51_ids::desk::IDC_WALLLIST,
                        index: i,
                        columns: vec![wall.clone()],
                        selected: i == self.pending.wallpaper_index,
                        checked: false,
                    });
                }
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_CENTER,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(264, 244, 116, 22),
                    text: self.pending.wallpaper_position.label().to_string(),
                    enabled: self.pending.wallpaper_index != 0,
                    checked: false,
                    value: self.pending.wallpaper_position as i32,
                    min: 0,
                    max: 2,
                });
            }
            DisplayTab::ScreenSaver => {
                let ss_name = self
                    .screensavers
                    .get(self.pending.screensaver_index)
                    .cloned()
                    .unwrap_or_else(|| "(None)".to_string());
                cmds.push(CplDrawCommand::MonitorPreview {
                    rect: CplRect::new(112, 42, 180, 146),
                    wallpaper: ss_name.clone(),
                    position: "Screen Saver".to_string(),
                    theme_style: self.pending.visual_style.label().to_string(),
                    color_scheme: self.pending.color_scheme.label().to_string(),
                    resolution: res_str,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1300,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(26, 222, 176, 22),
                    text: ss_name,
                    enabled: true,
                    checked: false,
                    value: self.pending.screensaver_index as i32,
                    min: 0,
                    max: self.screensavers.len().saturating_sub(1) as i32,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1301,
                    kind: CplControlKind::SpinButton,
                    rect: CplRect::new(66, 254, 54, 20),
                    text: format!("{} minutes", self.pending.screensaver_wait_minutes),
                    enabled: self.pending.screensaver_index != 0,
                    checked: false,
                    value: self.pending.screensaver_wait_minutes as i32,
                    min: 1,
                    max: 999,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1302,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(172, 256, 200, 18),
                    text: "On resume, password protect".to_string(),
                    enabled: self.pending.screensaver_index != 0,
                    checked: self.pending.screensaver_password_protect,
                    value: 0,
                    min: 0,
                    max: 1,
                });
            }
            DisplayTab::Appearance => {
                cmds.push(CplDrawCommand::MonitorPreview {
                    rect: CplRect::new(22, 46, 356, 162),
                    wallpaper: self.current_wallpaper().to_string(),
                    position: self.pending.wallpaper_position.label().to_string(),
                    theme_style: self.pending.visual_style.label().to_string(),
                    color_scheme: self.pending.color_scheme.label().to_string(),
                    resolution: res_str,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_APPG_LOOKFEEL,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(22, 232, 224, 22),
                    text: self.pending.visual_style.label().to_string(),
                    enabled: true,
                    checked: false,
                    value: self.pending.visual_style as i32,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_APPG_COLORSCHEME,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(22, 276, 224, 22),
                    text: self.pending.color_scheme.label().to_string(),
                    enabled: true,
                    checked: false,
                    value: self.pending.color_scheme as i32,
                    min: 0,
                    max: 3,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_APPG_WNDSIZE,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(22, 320, 224, 22),
                    text: self.pending.font_size.label().to_string(),
                    enabled: true,
                    checked: false,
                    value: self.pending.font_size as i32,
                    min: 0,
                    max: 2,
                });
            }
            DisplayTab::Settings => {
                cmds.push(CplDrawCommand::MonitorPreview {
                    rect: CplRect::new(112, 42, 180, 146),
                    wallpaper: "Monitor 1".to_string(),
                    position: "Primary".to_string(),
                    theme_style: self.pending.visual_style.label().to_string(),
                    color_scheme: self.pending.color_scheme.label().to_string(),
                    resolution: res_str.clone(),
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_MONITOR_BITMAP,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(22, 200, 356, 18),
                    text: format!("Display: {}", self.adapter_label),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_SCREENSIZE,
                    kind: CplControlKind::Trackbar,
                    rect: CplRect::new(26, 248, 160, 28),
                    text: res_str,
                    enabled: true,
                    checked: false,
                    value: self.pending.resolution_index as i32,
                    min: 0,
                    max: (DISPLAY_RESOLUTIONS.len() - 1) as i32,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::desk::IDC_COLORBOX,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(210, 248, 168, 22),
                    text: self.pending.color_quality.label().to_string(),
                    enabled: true,
                    checked: false,
                    value: self.pending.color_quality as i32,
                    min: 0,
                    max: 1,
                });
            }
        }

        cmds.push(CplDrawCommand::FooterButtons {
            ok_enabled: true,
            cancel_enabled: true,
            apply_enabled: self.is_dirty(),
        });
        cmds
    }
}

// ============================================================================
// 2. SystemPropertiesCpl (sysdm.cpl)
// ============================================================================

/// The 7 tabs of `System Properties` (`sysdm.cpl` on Windows XP).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemTab {
    General,
    ComputerName,
    Hardware,
    Advanced,
    SystemRestore,
    AutomaticUpdates,
    Remote,
}

impl SystemTab {
    pub const ALL: [SystemTab; 7] = [
        SystemTab::General,
        SystemTab::ComputerName,
        SystemTab::Hardware,
        SystemTab::Advanced,
        SystemTab::SystemRestore,
        SystemTab::AutomaticUpdates,
        SystemTab::Remote,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            SystemTab::General => "General",
            SystemTab::ComputerName => "Computer Name",
            SystemTab::Hardware => "Hardware",
            SystemTab::Advanced => "Advanced",
            SystemTab::SystemRestore => "System Restore",
            SystemTab::AutomaticUpdates => "Automatic Updates",
            SystemTab::Remote => "Remote",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            SystemTab::General => 0,
            SystemTab::ComputerName => 1,
            SystemTab::Hardware => 2,
            SystemTab::Advanced => 3,
            SystemTab::SystemRestore => 4,
            SystemTab::AutomaticUpdates => 5,
            SystemTab::Remote => 6,
        }
    }

    pub const fn dialog_id(self) -> u16 {
        match self {
            SystemTab::General => nt51_ids::sysdm::IDD_GENERAL,
            SystemTab::ComputerName => 102,
            SystemTab::Hardware => nt51_ids::sysdm::IDD_HARDWARE,
            SystemTab::Advanced => nt51_ids::sysdm::IDD_ADVANCED,
            SystemTab::SystemRestore => 116,
            SystemTab::AutomaticUpdates => 117,
            SystemTab::Remote => 118,
        }
    }
}

/// Exact OS edition strings displayed on the General tab (`IDC_GEN_VERSION_0..SERVICE_PACK`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WindowsEdition {
    XpProfessionalSp3,
    XpHomeSp3,
    Server2003Sp2,
    Win7UltimateSp1,
    Custom(String),
}

impl WindowsEdition {
    pub fn display_string(&self) -> String {
        match self {
            WindowsEdition::XpProfessionalSp3 => {
                "Microsoft Windows XP Professional Version 2002 Service Pack 3".to_string()
            }
            WindowsEdition::XpHomeSp3 => {
                "Microsoft Windows XP Home Edition Version 2002 Service Pack 3".to_string()
            }
            WindowsEdition::Server2003Sp2 => {
                "Microsoft Windows Server 2003 Standard Edition Service Pack 2".to_string()
            }
            WindowsEdition::Win7UltimateSp1 => "Windows 7 Ultimate Service Pack 1".to_string(),
            WindowsEdition::Custom(s) => s.clone(),
        }
    }

    pub fn version_lines(&self) -> Vec<String> {
        match self {
            WindowsEdition::XpProfessionalSp3 => vec![
                "Microsoft Windows XP".to_string(),
                "Professional".to_string(),
                "Version 2002".to_string(),
                "Service Pack 3".to_string(),
            ],
            WindowsEdition::XpHomeSp3 => vec![
                "Microsoft Windows XP".to_string(),
                "Home Edition".to_string(),
                "Version 2002".to_string(),
                "Service Pack 3".to_string(),
            ],
            WindowsEdition::Server2003Sp2 => vec![
                "Microsoft Windows Server 2003".to_string(),
                "Standard Edition".to_string(),
                "Service Pack 2".to_string(),
            ],
            WindowsEdition::Win7UltimateSp1 => vec![
                "Windows 7 Ultimate".to_string(),
                "Service Pack 1".to_string(),
            ],
            WindowsEdition::Custom(s) => vec![s.clone()],
        }
    }
}

/// Visual Effects preset radio buttons (`IDD_VISUALEFFECTS`, `IDC_VFX_AUTO..IDC_VFX_CUSTOM`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisualEffectsPreset {
    LetWindowsChoose,
    BestAppearance,
    BestPerformance,
    Custom,
}

impl VisualEffectsPreset {
    pub const fn label(self) -> &'static str {
        match self {
            VisualEffectsPreset::LetWindowsChoose => {
                "Let Windows choose what's best for my computer"
            }
            VisualEffectsPreset::BestAppearance => "Adjust for best appearance",
            VisualEffectsPreset::BestPerformance => "Adjust for best performance",
            VisualEffectsPreset::Custom => "Custom:",
        }
    }
}

/// Authentic NT 5.1 Visual Effects tree items (`sysdm.cpl`).
pub const VISUAL_EFFECT_LABELS: [&str; 16] = [
    "Animate windows when minimizing and maximizing",
    "Fade or slide menus into view",
    "Fade or slide ToolTips into view",
    "Fade out menu items after clicking",
    "Show shadows under menus",
    "Show shadows under mouse pointer",
    "Show translucent selection rectangle",
    "Show window contents while dragging",
    "Slide open combo boxes",
    "Slide taskbar buttons",
    "Smooth edges of screen fonts",
    "Smooth-scroll list boxes",
    "Use a background image for each folder type",
    "Use common tasks in folders",
    "Use drop shadows for icon labels on the desktop",
    "Use visual styles on windows and buttons",
];

/// Device Manager hardware tree node on the Hardware tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceTreeNode {
    pub category: String,
    pub devices: Vec<DeviceEntry>,
    pub expanded: bool,
}

/// Individual hardware device inside a Device Manager category.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceEntry {
    pub name: String,
    pub driver_provider: String,
    pub enabled: bool,
}

/// Environment variable scope (`IDD_ENVVARS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvVarScope {
    User,
    System,
}

/// Single key/value environment variable entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvVarEntry {
    pub name: String,
    pub value: String,
}

/// Automatic Updates mode (`Automatic Updates` tab).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutomaticUpdateMode {
    Automatic,
    DownloadNotify,
    NotifyBeforeDownload,
    TurnOff,
}

/// Snapshot of mutable `sysdm.cpl` settings for Apply/OK/Cancel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemSettings {
    pub computer_description: String,
    pub computer_name: String,
    pub workgroup_name: String,
    pub is_domain: bool,
    pub visual_effects_preset: VisualEffectsPreset,
    pub visual_effects_flags: [bool; 16],
    pub user_env_vars: Vec<EnvVarEntry>,
    pub system_env_vars: Vec<EnvVarEntry>,
    pub turn_off_system_restore: bool,
    pub system_restore_disk_percent: u8,
    pub automatic_update_mode: AutomaticUpdateMode,
    pub allow_remote_assistance: bool,
    pub allow_remote_desktop: bool,
}

impl Default for SystemSettings {
    fn default() -> Self {
        Self {
            computer_description: "Workstation".to_string(),
            computer_name: "WORKSTATION".to_string(),
            workgroup_name: "WORKGROUP".to_string(),
            is_domain: false,
            visual_effects_preset: VisualEffectsPreset::LetWindowsChoose,
            visual_effects_flags: [true; 16],
            user_env_vars: vec![
                EnvVarEntry {
                    name: "TEMP".to_string(),
                    value: "%USERPROFILE%\\Local Settings\\Temp".to_string(),
                },
                EnvVarEntry {
                    name: "TMP".to_string(),
                    value: "%USERPROFILE%\\Local Settings\\Temp".to_string(),
                },
            ],
            system_env_vars: vec![
                EnvVarEntry {
                    name: "ComSpec".to_string(),
                    value: "%SystemRoot%\\system32\\cmd.exe".to_string(),
                },
                EnvVarEntry {
                    name: "OS".to_string(),
                    value: "Windows_NT".to_string(),
                },
                EnvVarEntry {
                    name: "Path".to_string(),
                    value: "%SystemRoot%\\system32;%SystemRoot%;%SystemRoot%\\System32\\Wbem"
                        .to_string(),
                },
                EnvVarEntry {
                    name: "PATHEXT".to_string(),
                    value: ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH".to_string(),
                },
                EnvVarEntry {
                    name: "PROCESSOR_ARCHITECTURE".to_string(),
                    value: "x86".to_string(),
                },
                EnvVarEntry {
                    name: "windir".to_string(),
                    value: "%SystemRoot%".to_string(),
                },
            ],
            turn_off_system_restore: false,
            system_restore_disk_percent: 12,
            automatic_update_mode: AutomaticUpdateMode::Automatic,
            allow_remote_assistance: true,
            allow_remote_desktop: false,
        }
    }
}

/// Interactive state machine for `sysdm.cpl` (System Properties).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemPropertiesCpl {
    pub active_tab: SystemTab,
    pub edition: WindowsEdition,
    pub registered_owner: String,
    pub registered_org: String,
    pub product_id: String,
    pub cpu_description: String,
    pub ram_mb: u32,
    pub device_tree: Vec<DeviceTreeNode>,
    pub device_manager_open: bool,
    pub env_vars_dialog_open: bool,
    pub visual_effects_dialog_open: bool,
    pub committed: SystemSettings,
    pub pending: SystemSettings,
    pub result: CplDialogResult,
}

impl Default for SystemPropertiesCpl {
    fn default() -> Self {
        Self::new(WindowsEdition::XpProfessionalSp3)
    }
}

impl SystemPropertiesCpl {
    pub fn new(edition: WindowsEdition) -> Self {
        let settings = SystemSettings::default();
        let device_tree = vec![
            DeviceTreeNode {
                category: "Computer".to_string(),
                devices: vec![DeviceEntry {
                    name: "ACPI Uniprocessor PC".to_string(),
                    driver_provider: "Microsoft".to_string(),
                    enabled: true,
                }],
                expanded: true,
            },
            DeviceTreeNode {
                category: "Disk drives".to_string(),
                devices: vec![DeviceEntry {
                    name: "IDE Disk Drive 0".to_string(),
                    driver_provider: "Microsoft".to_string(),
                    enabled: true,
                }],
                expanded: false,
            },
            DeviceTreeNode {
                category: "Display adapters".to_string(),
                devices: vec![DeviceEntry {
                    name: "Standard VGA Graphics Adapter".to_string(),
                    driver_provider: "Microsoft".to_string(),
                    enabled: true,
                }],
                expanded: true,
            },
            DeviceTreeNode {
                category: "Keyboards".to_string(),
                devices: vec![DeviceEntry {
                    name: "Standard 101/102-Key or Microsoft Natural PS/2 Keyboard".to_string(),
                    driver_provider: "Microsoft".to_string(),
                    enabled: true,
                }],
                expanded: false,
            },
            DeviceTreeNode {
                category: "Mice and other pointing devices".to_string(),
                devices: vec![DeviceEntry {
                    name: "PS/2 Compatible Mouse".to_string(),
                    driver_provider: "Microsoft".to_string(),
                    enabled: true,
                }],
                expanded: false,
            },
            DeviceTreeNode {
                category: "Network adapters".to_string(),
                devices: vec![DeviceEntry {
                    name: "Intel(R) PRO/1000 MT Desktop Adapter".to_string(),
                    driver_provider: "Intel".to_string(),
                    enabled: true,
                }],
                expanded: true,
            },
            DeviceTreeNode {
                category: "Sound, video and game controllers".to_string(),
                devices: vec![DeviceEntry {
                    name: "Sound Blaster 16 Compatible Audio Device".to_string(),
                    driver_provider: "Microsoft".to_string(),
                    enabled: true,
                }],
                expanded: false,
            },
        ];

        Self {
            active_tab: SystemTab::General,
            edition,
            registered_owner: "User".to_string(),
            registered_org: "Workgroup".to_string(),
            product_id: "55274-640-0000356-23011".to_string(),
            cpu_description: "x86 Family 6 Model 15 Stepping 11, 2.40 GHz".to_string(),
            ram_mb: 512,
            device_tree,
            device_manager_open: false,
            env_vars_dialog_open: false,
            visual_effects_dialog_open: false,
            committed: settings.clone(),
            pending: settings,
            result: CplDialogResult::Active,
        }
    }

    pub fn select_tab(&mut self, tab: SystemTab) {
        self.active_tab = tab;
    }

    pub fn is_dirty(&self) -> bool {
        self.pending != self.committed
    }

    /// Sets the NetBIOS computer name (1..=15 ASCII alphanumeric or hyphen chars, uppercased).
    pub fn set_computer_name(&mut self, name: &str) -> Result<(), &'static str> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.len() > 15 {
            return Err("Computer name must be between 1 and 15 characters.");
        }
        if !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("Computer name contains invalid NetBIOS characters.");
        }
        self.pending.computer_name = trimmed.to_ascii_uppercase();
        Ok(())
    }

    pub fn set_workgroup(&mut self, workgroup: &str, is_domain: bool) -> Result<(), &'static str> {
        let trimmed = workgroup.trim();
        if trimmed.is_empty() || trimmed.len() > 15 {
            return Err("Workgroup or domain name must be between 1 and 15 characters.");
        }
        self.pending.workgroup_name = trimmed.to_ascii_uppercase();
        self.pending.is_domain = is_domain;
        Ok(())
    }

    pub fn toggle_device_category(&mut self, category_index: usize) -> bool {
        if let Some(node) = self.device_tree.get_mut(category_index) {
            node.expanded = !node.expanded;
            true
        } else {
            false
        }
    }

    pub fn set_device_enabled(
        &mut self,
        category_index: usize,
        device_index: usize,
        enabled: bool,
    ) -> bool {
        if let Some(dev) = self
            .device_tree
            .get_mut(category_index)
            .and_then(|c| c.devices.get_mut(device_index))
        {
            dev.enabled = enabled;
            true
        } else {
            false
        }
    }

    pub fn set_visual_effects_preset(&mut self, preset: VisualEffectsPreset) {
        self.pending.visual_effects_preset = preset;
        match preset {
            VisualEffectsPreset::LetWindowsChoose | VisualEffectsPreset::BestAppearance => {
                self.pending.visual_effects_flags = [true; 16];
            }
            VisualEffectsPreset::BestPerformance => {
                self.pending.visual_effects_flags = [false; 16];
            }
            VisualEffectsPreset::Custom => {}
        }
    }

    pub fn toggle_visual_effect(&mut self, effect_index: usize) -> bool {
        if effect_index < self.pending.visual_effects_flags.len() {
            self.pending.visual_effects_flags[effect_index] =
                !self.pending.visual_effects_flags[effect_index];
            self.pending.visual_effects_preset = VisualEffectsPreset::Custom;
            true
        } else {
            false
        }
    }

    /// Creates or updates a User or System environment variable (case-insensitive key match).
    pub fn set_env_var(
        &mut self,
        scope: EnvVarScope,
        name: &str,
        value: &str,
    ) -> Result<(), &'static str> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.contains('=') {
            return Err("Invalid environment variable name.");
        }
        let list = match scope {
            EnvVarScope::User => &mut self.pending.user_env_vars,
            EnvVarScope::System => &mut self.pending.system_env_vars,
        };
        if let Some(existing) = list
            .iter_mut()
            .find(|e| e.name.eq_ignore_ascii_case(trimmed))
        {
            existing.value = value.to_string();
        } else {
            list.push(EnvVarEntry {
                name: trimmed.to_string(),
                value: value.to_string(),
            });
            list.sort_by(|a, b| {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            });
        }
        Ok(())
    }

    /// Deletes a User or System environment variable by case-insensitive name.
    pub fn delete_env_var(&mut self, scope: EnvVarScope, name: &str) -> bool {
        let list = match scope {
            EnvVarScope::User => &mut self.pending.user_env_vars,
            EnvVarScope::System => &mut self.pending.system_env_vars,
        };
        if let Some(pos) = list.iter().position(|e| e.name.eq_ignore_ascii_case(name)) {
            list.remove(pos);
            true
        } else {
            false
        }
    }

    pub fn get_env_var(&self, scope: EnvVarScope, name: &str) -> Option<&str> {
        let list = match scope {
            EnvVarScope::User => &self.pending.user_env_vars,
            EnvVarScope::System => &self.pending.system_env_vars,
        };
        list.iter()
            .find(|e| e.name.eq_ignore_ascii_case(name))
            .map(|e| e.value.as_str())
    }

    pub fn apply(&mut self) -> SystemSettings {
        self.committed = self.pending.clone();
        self.result = CplDialogResult::Applied;
        self.committed.clone()
    }

    pub fn ok(&mut self) -> SystemSettings {
        self.committed = self.pending.clone();
        self.result = CplDialogResult::Accepted;
        self.committed.clone()
    }

    pub fn cancel(&mut self) {
        self.pending = self.committed.clone();
        self.result = CplDialogResult::Cancelled;
    }

    pub fn build_draw_commands(&self) -> Vec<CplDrawCommand> {
        let mut cmds = Vec::new();
        cmds.push(CplDrawCommand::WindowFrame {
            title: "System Properties".to_string(),
            width: 416,
            height: 454,
            dialog_id: self.active_tab.dialog_id(),
        });
        cmds.push(CplDrawCommand::TabStrip {
            tabs: SystemTab::ALL
                .iter()
                .map(|t| t.title().to_string())
                .collect(),
            active_index: self.active_tab.index(),
            rect: CplRect::new(8, 8, 400, 404),
        });

        match self.active_tab {
            SystemTab::General => {
                cmds.push(CplDrawCommand::Control {
                    id: 1001,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(186, 46, 200, 16),
                    text: "System:".to_string(),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                for (idx, line) in self.edition.version_lines().iter().enumerate() {
                    cmds.push(CplDrawCommand::Control {
                        id: 1002 + idx as u16,
                        kind: CplControlKind::Label,
                        rect: CplRect::new(202, 64 + (idx as i32 * 16), 196, 16),
                        text: line.clone(),
                        enabled: true,
                        checked: false,
                        value: 0,
                        min: 0,
                        max: 0,
                    });
                }
                cmds.push(CplDrawCommand::Control {
                    id: 1010,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(186, 146, 206, 48),
                    text: format!(
                        "Registered to:\n{}\n{}\n{}",
                        self.registered_owner, self.registered_org, self.product_id
                    ),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1011,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(186, 214, 206, 48),
                    text: format!(
                        "Computer:\n{}\n{} MB of RAM",
                        self.cpu_description, self.ram_mb
                    ),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
            SystemTab::ComputerName => {
                cmds.push(CplDrawCommand::Control {
                    id: 1101,
                    kind: CplControlKind::EditBox,
                    rect: CplRect::new(150, 74, 236, 20),
                    text: self.pending.computer_description.clone(),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1102,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(22, 114, 360, 16),
                    text: format!("Full computer name: {}", self.pending.computer_name),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                let membership = if self.pending.is_domain {
                    "Domain"
                } else {
                    "Workgroup"
                };
                cmds.push(CplDrawCommand::Control {
                    id: 1103,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(22, 138, 360, 16),
                    text: format!("{}: {}", membership, self.pending.workgroup_name),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
            SystemTab::Hardware => {
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::sysdm::IDC_DEVMGR_START,
                    kind: CplControlKind::Button,
                    rect: CplRect::new(262, 54, 126, 24),
                    text: "Device Manager".to_string(),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                for cat in &self.device_tree {
                    cmds.push(CplDrawCommand::TreeNode {
                        control_id: 2050,
                        depth: 0,
                        text: cat.category.clone(),
                        expanded: cat.expanded,
                        selected: false,
                        checked: None,
                    });
                    if cat.expanded {
                        for dev in &cat.devices {
                            let label = if dev.enabled {
                                dev.name.clone()
                            } else {
                                format!("{} (Disabled)", dev.name)
                            };
                            cmds.push(CplDrawCommand::TreeNode {
                                control_id: 2050,
                                depth: 1,
                                text: label,
                                expanded: false,
                                selected: false,
                                checked: None,
                            });
                        }
                    }
                }
            }
            SystemTab::Advanced => {
                let presets = [
                    (
                        nt51_ids::sysdm::IDC_VFX_AUTO,
                        VisualEffectsPreset::LetWindowsChoose,
                    ),
                    (
                        nt51_ids::sysdm::IDC_VFX_BESTLOOKS,
                        VisualEffectsPreset::BestAppearance,
                    ),
                    (
                        nt51_ids::sysdm::IDC_VFX_BESTPERF,
                        VisualEffectsPreset::BestPerformance,
                    ),
                    (
                        nt51_ids::sysdm::IDC_VFX_CUSTOM,
                        VisualEffectsPreset::Custom,
                    ),
                ];
                for (i, &(cid, preset)) in presets.iter().enumerate() {
                    cmds.push(CplDrawCommand::Control {
                        id: cid,
                        kind: CplControlKind::RadioButton,
                        rect: CplRect::new(22, 52 + (i as i32 * 18), 356, 16),
                        text: preset.label().to_string(),
                        enabled: true,
                        checked: self.pending.visual_effects_preset == preset,
                        value: 0,
                        min: 0,
                        max: 1,
                    });
                }
                for (i, label) in VISUAL_EFFECT_LABELS.iter().enumerate() {
                    cmds.push(CplDrawCommand::TreeNode {
                        control_id: nt51_ids::sysdm::IDC_VFX_TREE,
                        depth: 0,
                        text: (*label).to_string(),
                        expanded: false,
                        selected: false,
                        checked: Some(self.pending.visual_effects_flags[i]),
                    });
                }
                for (i, var) in self.pending.user_env_vars.iter().enumerate() {
                    cmds.push(CplDrawCommand::ListItem {
                        control_id: nt51_ids::sysdm::IDC_ENVVAR_SYS_LB_USERVARS,
                        index: i,
                        columns: vec![var.name.clone(), var.value.clone()],
                        selected: false,
                        checked: false,
                    });
                }
                for (i, var) in self.pending.system_env_vars.iter().enumerate() {
                    cmds.push(CplDrawCommand::ListItem {
                        control_id: nt51_ids::sysdm::IDC_ENVVAR_SYS_LB_SYSVARS,
                        index: i,
                        columns: vec![var.name.clone(), var.value.clone()],
                        selected: false,
                        checked: false,
                    });
                }
            }
            SystemTab::SystemRestore => {
                cmds.push(CplDrawCommand::Control {
                    id: 1500,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(22, 58, 340, 18),
                    text: "Turn off System Restore on all drives".to_string(),
                    enabled: true,
                    checked: self.pending.turn_off_system_restore,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1501,
                    kind: CplControlKind::Trackbar,
                    rect: CplRect::new(22, 112, 240, 26),
                    text: format!("Disk space to use: {}%", self.pending.system_restore_disk_percent),
                    enabled: !self.pending.turn_off_system_restore,
                    checked: false,
                    value: self.pending.system_restore_disk_percent as i32,
                    min: 1,
                    max: 12,
                });
            }
            SystemTab::AutomaticUpdates => {
                let modes = [
                    (1600, AutomaticUpdateMode::Automatic, "Automatic (recommended)"),
                    (
                        1601,
                        AutomaticUpdateMode::DownloadNotify,
                        "Download updates for me, but let me choose when to install them.",
                    ),
                    (
                        1602,
                        AutomaticUpdateMode::NotifyBeforeDownload,
                        "Notify me but don't automatically download or install them.",
                    ),
                    (1603, AutomaticUpdateMode::TurnOff, "Turn off Automatic Updates."),
                ];
                for (i, &(cid, mode, label)) in modes.iter().enumerate() {
                    cmds.push(CplDrawCommand::Control {
                        id: cid,
                        kind: CplControlKind::RadioButton,
                        rect: CplRect::new(22, 58 + (i as i32 * 32), 360, 24),
                        text: label.to_string(),
                        enabled: true,
                        checked: self.pending.automatic_update_mode == mode,
                        value: 0,
                        min: 0,
                        max: 1,
                    });
                }
            }
            SystemTab::Remote => {
                cmds.push(CplDrawCommand::Control {
                    id: 1700,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(22, 72, 350, 18),
                    text: "Allow Remote Assistance invitations to be sent from this computer"
                        .to_string(),
                    enabled: true,
                    checked: self.pending.allow_remote_assistance,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1701,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(22, 162, 350, 18),
                    text: "Allow users to connect remotely to this computer".to_string(),
                    enabled: true,
                    checked: self.pending.allow_remote_desktop,
                    value: 0,
                    min: 0,
                    max: 1,
                });
            }
        }

        cmds.push(CplDrawCommand::FooterButtons {
            ok_enabled: true,
            cancel_enabled: true,
            apply_enabled: self.is_dirty(),
        });
        cmds
    }
}

// ============================================================================
// 3. DateTimeCpl (timedate.cpl)
// ============================================================================

/// The 3 tabs of `Date and Time Properties` (`timedate.cpl`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateTimeTab {
    DateAndTime,
    TimeZone,
    InternetTime,
}

impl DateTimeTab {
    pub const ALL: [DateTimeTab; 3] = [
        DateTimeTab::DateAndTime,
        DateTimeTab::TimeZone,
        DateTimeTab::InternetTime,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            DateTimeTab::DateAndTime => "Date & Time",
            DateTimeTab::TimeZone => "Time Zone",
            DateTimeTab::InternetTime => "Internet Time",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            DateTimeTab::DateAndTime => 0,
            DateTimeTab::TimeZone => 1,
            DateTimeTab::InternetTime => 2,
        }
    }

    pub const fn dialog_id(self) -> u16 {
        match self {
            DateTimeTab::DateAndTime => nt51_ids::timedate::DLG_DATETIME,
            DateTimeTab::TimeZone => nt51_ids::timedate::DLG_TIMEZONE,
            DateTimeTab::InternetTime => nt51_ids::timedate::DLG_ADVANCED,
        }
    }
}

/// Day-of-week column headers for `CalWndMain` (`timedate.cpl`).
pub const CALENDAR_DAY_HEADERS: [&str; 7] = ["S", "M", "T", "W", "T", "F", "S"];

/// Month names for `DATETIME_MONTHNAME` combobox.
pub const MONTH_NAMES: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

/// Entry in the Windows XP timezone table (`UTC-12:00` to `UTC+14:00`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsTimeZone {
    pub display_name: &'static str,
    pub standard_name: &'static str,
    pub daylight_name: &'static str,
    pub utc_offset_minutes: i16,
    pub supports_dst: bool,
}

/// Windows timezone table spanning UTC-12:00 through UTC+14:00.
pub const WINDOWS_TIMEZONES: [WindowsTimeZone; 34] = [
    WindowsTimeZone {
        display_name: "(GMT-12:00) International Date Line West",
        standard_name: "Dateline Standard Time",
        daylight_name: "Dateline Daylight Time",
        utc_offset_minutes: -720,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT-11:00) Midway Island, Samoa",
        standard_name: "Samoa Standard Time",
        daylight_name: "Samoa Daylight Time",
        utc_offset_minutes: -660,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT-10:00) Hawaii",
        standard_name: "Hawaiian Standard Time",
        daylight_name: "Hawaiian Daylight Time",
        utc_offset_minutes: -600,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT-09:00) Alaska",
        standard_name: "Alaskan Standard Time",
        daylight_name: "Alaskan Daylight Time",
        utc_offset_minutes: -540,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-08:00) Pacific Time (US & Canada); Tijuana",
        standard_name: "Pacific Standard Time",
        daylight_name: "Pacific Daylight Time",
        utc_offset_minutes: -480,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-07:00) Mountain Time (US & Canada)",
        standard_name: "Mountain Standard Time",
        daylight_name: "Mountain Daylight Time",
        utc_offset_minutes: -420,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-06:00) Central Time (US & Canada)",
        standard_name: "Central Standard Time",
        daylight_name: "Central Daylight Time",
        utc_offset_minutes: -360,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-05:00) Eastern Time (US & Canada)",
        standard_name: "Eastern Standard Time",
        daylight_name: "Eastern Daylight Time",
        utc_offset_minutes: -300,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-04:00) Atlantic Time (Canada)",
        standard_name: "Atlantic Standard Time",
        daylight_name: "Atlantic Daylight Time",
        utc_offset_minutes: -240,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-03:30) Newfoundland",
        standard_name: "Newfoundland Standard Time",
        daylight_name: "Newfoundland Daylight Time",
        utc_offset_minutes: -210,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-03:00) Brasilia",
        standard_name: "E. South America Standard Time",
        daylight_name: "E. South America Daylight Time",
        utc_offset_minutes: -180,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-02:00) Mid-Atlantic",
        standard_name: "Mid-Atlantic Standard Time",
        daylight_name: "Mid-Atlantic Daylight Time",
        utc_offset_minutes: -120,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT-01:00) Azores",
        standard_name: "Azores Standard Time",
        daylight_name: "Azores Daylight Time",
        utc_offset_minutes: -60,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT) Greenwich Mean Time : Dublin, Edinburgh, Lisbon, London",
        standard_name: "GMT Standard Time",
        daylight_name: "GMT Daylight Time",
        utc_offset_minutes: 0,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna",
        standard_name: "W. Europe Standard Time",
        daylight_name: "W. Europe Daylight Time",
        utc_offset_minutes: 60,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+02:00) Athens, Beirut, Istanbul, Minsk",
        standard_name: "GTB Standard Time",
        daylight_name: "GTB Daylight Time",
        utc_offset_minutes: 120,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+03:00) Moscow, St. Petersburg, Volgograd",
        standard_name: "Russian Standard Time",
        daylight_name: "Russian Daylight Time",
        utc_offset_minutes: 180,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+03:30) Tehran",
        standard_name: "Iran Standard Time",
        daylight_name: "Iran Daylight Time",
        utc_offset_minutes: 210,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+04:00) Abu Dhabi, Muscat",
        standard_name: "Arabian Standard Time",
        daylight_name: "Arabian Daylight Time",
        utc_offset_minutes: 240,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+04:30) Kabul",
        standard_name: "Afghanistan Standard Time",
        daylight_name: "Afghanistan Daylight Time",
        utc_offset_minutes: 270,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+05:00) Islamabad, Karachi, Tashkent",
        standard_name: "West Asia Standard Time",
        daylight_name: "West Asia Daylight Time",
        utc_offset_minutes: 300,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+05:30) Chennai, Kolkata, Mumbai, New Delhi",
        standard_name: "India Standard Time",
        daylight_name: "India Daylight Time",
        utc_offset_minutes: 330,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+05:45) Kathmandu",
        standard_name: "Nepal Standard Time",
        daylight_name: "Nepal Daylight Time",
        utc_offset_minutes: 345,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+06:00) Astana, Dhaka",
        standard_name: "Central Asia Standard Time",
        daylight_name: "Central Asia Daylight Time",
        utc_offset_minutes: 360,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+07:00) Bangkok, Hanoi, Jakarta",
        standard_name: "SE Asia Standard Time",
        daylight_name: "SE Asia Daylight Time",
        utc_offset_minutes: 420,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+08:00) Beijing, Chongqing, Hong Kong, Urumqi",
        standard_name: "China Standard Time",
        daylight_name: "China Daylight Time",
        utc_offset_minutes: 480,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+09:00) Osaka, Sapporo, Tokyo",
        standard_name: "Tokyo Standard Time",
        daylight_name: "Tokyo Daylight Time",
        utc_offset_minutes: 540,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+09:30) Adelaide",
        standard_name: "Cen. Australia Standard Time",
        daylight_name: "Cen. Australia Daylight Time",
        utc_offset_minutes: 570,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+10:00) Canberra, Melbourne, Sydney",
        standard_name: "AUS Eastern Standard Time",
        daylight_name: "AUS Eastern Daylight Time",
        utc_offset_minutes: 600,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+11:00) Magadan, Solomon Is., New Caledonia",
        standard_name: "Central Pacific Standard Time",
        daylight_name: "Central Pacific Daylight Time",
        utc_offset_minutes: 660,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+12:00) Auckland, Wellington",
        standard_name: "New Zealand Standard Time",
        daylight_name: "New Zealand Daylight Time",
        utc_offset_minutes: 720,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+13:00) Nuku'alofa",
        standard_name: "Tonga Standard Time",
        daylight_name: "Tonga Daylight Time",
        utc_offset_minutes: 780,
        supports_dst: false,
    },
    WindowsTimeZone {
        display_name: "(GMT+13:45) Chatham Islands",
        standard_name: "Chatham Islands Standard Time",
        daylight_name: "Chatham Islands Daylight Time",
        utc_offset_minutes: 825,
        supports_dst: true,
    },
    WindowsTimeZone {
        display_name: "(GMT+14:00) Kiritimati Island",
        standard_name: "Line Islands Standard Time",
        daylight_name: "Line Islands Daylight Time",
        utc_offset_minutes: 840,
        supports_dst: false,
    },
];

/// Returns `true` if `year` is a Gregorian leap year.
pub const fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

/// Returns the number of days in `(year, month)` where `month` is `1..=12`.
pub const fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Returns the day of week for a Gregorian date (`0` = Sunday .. `6` = Saturday).
pub const fn day_of_week(year: i32, month: u8, day: u8) -> u8 {
    const OFFSETS: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let m = if month < 1 {
        1
    } else if month > 12 {
        12
    } else {
        month
    };
    let y = if m < 3 { year - 1 } else { year };
    let dow = (y + y / 4 - y / 100 + y / 400 + OFFSETS[(m - 1) as usize] + day as i32) % 7;
    let norm = if dow < 0 { dow + 7 } else { dow };
    norm as u8
}

/// Snapshot of mutable `timedate.cpl` settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DateTimeSettings {
    pub year: i32,
    pub month: u8,
    pub day: u8,
    pub hour_12: u8,
    pub minute: u8,
    pub second: u8,
    pub is_pm: bool,
    pub timezone_index: usize,
    pub auto_adjust_dst: bool,
    pub auto_sync_internet_time: bool,
    pub ntp_server: String,
}

impl Default for DateTimeSettings {
    fn default() -> Self {
        Self {
            year: 2002,
            month: 10,
            day: 25,
            hour_12: 12,
            minute: 0,
            second: 0,
            is_pm: true,
            timezone_index: 4, // Pacific Time (US & Canada)
            auto_adjust_dst: true,
            auto_sync_internet_time: true,
            ntp_server: "time.windows.com".to_string(),
        }
    }
}

/// Interactive state machine for `timedate.cpl` (Date and Time Properties).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DateTimeCpl {
    pub active_tab: DateTimeTab,
    pub ntp_servers: Vec<String>,
    pub last_sync_message: String,
    pub committed: DateTimeSettings,
    pub pending: DateTimeSettings,
    pub result: CplDialogResult,
}

impl Default for DateTimeCpl {
    fn default() -> Self {
        Self::new()
    }
}

impl DateTimeCpl {
    pub fn new() -> Self {
        let settings = DateTimeSettings::default();
        Self {
            active_tab: DateTimeTab::DateAndTime,
            ntp_servers: vec![
                "time.windows.com".to_string(),
                "time.nist.gov".to_string(),
            ],
            last_sync_message: "The time was successfully synchronized with time.windows.com."
                .to_string(),
            committed: settings.clone(),
            pending: settings,
            result: CplDialogResult::Active,
        }
    }

    pub fn select_tab(&mut self, tab: DateTimeTab) {
        self.active_tab = tab;
    }

    pub fn is_dirty(&self) -> bool {
        self.pending != self.committed
    }

    pub fn set_date(&mut self, year: i32, month: u8, day: u8) {
        let clamped_year = year.clamp(1980, 2099);
        let clamped_month = month.clamp(1, 12);
        let max_day = days_in_month(clamped_year, clamped_month);
        self.pending.year = clamped_year;
        self.pending.month = clamped_month;
        self.pending.day = day.clamp(1, max_day);
    }

    pub fn set_month(&mut self, month: u8) {
        let clamped = month.clamp(1, 12);
        self.pending.month = clamped;
        let max_day = days_in_month(self.pending.year, clamped);
        if self.pending.day > max_day {
            self.pending.day = max_day;
        }
    }

    pub fn set_year(&mut self, year: i32) {
        self.pending.year = year.clamp(1980, 2099);
        let max_day = days_in_month(self.pending.year, self.pending.month);
        if self.pending.day > max_day {
            self.pending.day = max_day;
        }
    }

    pub fn set_time_12h(&mut self, hour_12: u8, minute: u8, second: u8, is_pm: bool) {
        self.pending.hour_12 = hour_12.clamp(1, 12);
        self.pending.minute = minute.min(59);
        self.pending.second = second.min(59);
        self.pending.is_pm = is_pm;
    }

    pub fn set_time_24h(&mut self, hour_24: u8, minute: u8, second: u8) {
        let h = hour_24.min(23);
        let is_pm = h >= 12;
        let hour_12 = match h % 12 {
            0 => 12,
            v => v,
        };
        self.set_time_12h(hour_12, minute, second, is_pm);
    }

    pub fn hour_24(&self) -> u8 {
        match (self.pending.hour_12, self.pending.is_pm) {
            (12, false) => 0,
            (12, true) => 12,
            (h, false) => h,
            (h, true) => h + 12,
        }
    }

    pub fn formatted_time(&self) -> String {
        format!(
            "{}:{:02}:{:02} {}",
            self.pending.hour_12,
            self.pending.minute,
            self.pending.second,
            if self.pending.is_pm { "PM" } else { "AM" }
        )
    }

    /// Advances the clock by one second, rolling over minute, hour, AM/PM, and calendar day.
    pub fn tick_second(&mut self) {
        if self.pending.second < 59 {
            self.pending.second += 1;
            return;
        }
        self.pending.second = 0;
        if self.pending.minute < 59 {
            self.pending.minute += 1;
            return;
        }
        self.pending.minute = 0;
        let next_h24 = (self.hour_24() + 1) % 24;
        self.set_time_24h(next_h24, 0, 0);
        if next_h24 == 0 {
            let max_d = days_in_month(self.pending.year, self.pending.month);
            if self.pending.day < max_d {
                self.pending.day += 1;
            } else {
                self.pending.day = 1;
                if self.pending.month < 12 {
                    self.pending.month += 1;
                } else {
                    self.pending.month = 1;
                    self.pending.year = (self.pending.year + 1).min(2099);
                }
            }
        }
    }

    /// Computes the exact 6x7 calendar grid (42 cells) for the active month and year.
    pub fn calendar_grid(&self) -> Vec<CalendarDayCell> {
        let year = self.pending.year;
        let month = self.pending.month;
        let first_dow = day_of_week(year, month, 1) as usize;
        let curr_days = days_in_month(year, month);

        let (prev_year, prev_month) = if month == 1 {
            (year - 1, 12)
        } else {
            (year, month - 1)
        };
        let prev_days = days_in_month(prev_year, prev_month);

        let mut cells = Vec::with_capacity(42);
        for idx in 0..42usize {
            let row = (idx / 7) as u8;
            let col = (idx % 7) as u8;
            if idx < first_dow {
                let d = prev_days - (first_dow - idx - 1) as u8;
                cells.push(CalendarDayCell {
                    row,
                    col,
                    day: d,
                    in_current_month: false,
                    selected: false,
                    is_today: false,
                });
            } else if idx < first_dow + curr_days as usize {
                let d = (idx - first_dow + 1) as u8;
                let is_today = year == self.committed.year
                    && month == self.committed.month
                    && d == self.committed.day;
                cells.push(CalendarDayCell {
                    row,
                    col,
                    day: d,
                    in_current_month: true,
                    selected: d == self.pending.day,
                    is_today,
                });
            } else {
                let d = (idx - first_dow - curr_days as usize + 1) as u8;
                cells.push(CalendarDayCell {
                    row,
                    col,
                    day: d,
                    in_current_month: false,
                    selected: false,
                    is_today: false,
                });
            }
        }
        cells
    }

    pub fn select_timezone(&mut self, index: usize) -> bool {
        if index < WINDOWS_TIMEZONES.len() {
            self.pending.timezone_index = index;
            if !WINDOWS_TIMEZONES[index].supports_dst {
                self.pending.auto_adjust_dst = false;
            }
            true
        } else {
            false
        }
    }

    pub fn current_timezone(&self) -> &'static WindowsTimeZone {
        &WINDOWS_TIMEZONES[self
            .pending
            .timezone_index
            .min(WINDOWS_TIMEZONES.len() - 1)]
    }

    pub fn set_auto_adjust_dst(&mut self, enabled: bool) {
        if self.current_timezone().supports_dst {
            self.pending.auto_adjust_dst = enabled;
        }
    }

    pub fn set_ntp_server(&mut self, server: &str) {
        let trimmed = server.trim();
        if !trimmed.is_empty() {
            self.pending.ntp_server = trimmed.to_string();
            if !self.ntp_servers.iter().any(|s| s == trimmed) {
                self.ntp_servers.push(trimmed.to_string());
            }
        }
    }

    pub fn update_now(&mut self) -> String {
        if !self.pending.auto_sync_internet_time {
            self.last_sync_message = "Internet time synchronization is disabled.".to_string();
        } else {
            self.last_sync_message = format!(
                "The time was successfully synchronized with {} on {}/{}/{} at {}.",
                self.pending.ntp_server,
                self.pending.month,
                self.pending.day,
                self.pending.year,
                self.formatted_time()
            );
        }
        self.last_sync_message.clone()
    }

    pub fn apply(&mut self) -> DateTimeSettings {
        self.committed = self.pending.clone();
        self.result = CplDialogResult::Applied;
        self.committed.clone()
    }

    pub fn ok(&mut self) -> DateTimeSettings {
        self.committed = self.pending.clone();
        self.result = CplDialogResult::Accepted;
        self.committed.clone()
    }

    pub fn cancel(&mut self) {
        self.pending = self.committed.clone();
        self.result = CplDialogResult::Cancelled;
    }

    pub fn build_draw_commands(&self) -> Vec<CplDrawCommand> {
        let mut cmds = Vec::new();
        cmds.push(CplDrawCommand::WindowFrame {
            title: "Date and Time Properties".to_string(),
            width: 404,
            height: 356,
            dialog_id: self.active_tab.dialog_id(),
        });
        cmds.push(CplDrawCommand::TabStrip {
            tabs: DateTimeTab::ALL
                .iter()
                .map(|t| t.title().to_string())
                .collect(),
            active_index: self.active_tab.index(),
            rect: CplRect::new(8, 8, 388, 304),
        });

        match self.active_tab {
            DateTimeTab::DateAndTime => {
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::DATETIME_MONTHNAME,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(24, 58, 92, 22),
                    text: MONTH_NAMES[(self.pending.month - 1) as usize].to_string(),
                    enabled: true,
                    checked: false,
                    value: (self.pending.month - 1) as i32,
                    min: 0,
                    max: 11,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::DATETIME_YEAR,
                    kind: CplControlKind::SpinButton,
                    rect: CplRect::new(124, 58, 66, 22),
                    text: format!("{}", self.pending.year),
                    enabled: true,
                    checked: false,
                    value: self.pending.year,
                    min: 1980,
                    max: 2099,
                });
                cmds.push(CplDrawCommand::CalendarHeader {
                    rect: CplRect::new(24, 88, 168, 18),
                    headers: CALENDAR_DAY_HEADERS,
                });
                for cell in self.calendar_grid() {
                    cmds.push(CplDrawCommand::CalendarCell {
                        rect: CplRect::new(
                            24 + (cell.col as i32 * 24),
                            108 + (cell.row as i32 * 20),
                            24,
                            20,
                        ),
                        cell,
                    });
                }
                cmds.push(CplDrawCommand::ClockHands {
                    rect: CplRect::new(232, 54, 132, 132),
                    hour_12: self.pending.hour_12,
                    minute: self.pending.minute,
                    second: self.pending.second,
                    is_pm: self.pending.is_pm,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::DATETIME_HOUR,
                    kind: CplControlKind::EditBox,
                    rect: CplRect::new(246, 198, 104, 22),
                    text: self.formatted_time(),
                    enabled: true,
                    checked: false,
                    value: self.hour_24() as i32,
                    min: 0,
                    max: 23,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::DATETIME_CURTZ,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(16, 278, 372, 16),
                    text: format!("Current time zone: {}", self.current_timezone().standard_name),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
            DateTimeTab::TimeZone => {
                let tz = self.current_timezone();
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::IDD_TIMEZONES,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(18, 46, 368, 22),
                    text: tz.display_name.to_string(),
                    enabled: true,
                    checked: false,
                    value: self.pending.timezone_index as i32,
                    min: 0,
                    max: (WINDOWS_TIMEZONES.len() - 1) as i32,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::IDD_TIMEMAP,
                    kind: CplControlKind::WorldMap,
                    rect: CplRect::new(18, 76, 368, 174),
                    text: tz.standard_name.to_string(),
                    enabled: true,
                    checked: false,
                    value: tz.utc_offset_minutes as i32,
                    min: -720,
                    max: 840,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::IDD_AUTOMAGIC,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(18, 260, 368, 18),
                    text: "Automatically adjust clock for daylight saving changes".to_string(),
                    enabled: tz.supports_dst,
                    checked: self.pending.auto_adjust_dst,
                    value: 0,
                    min: 0,
                    max: 1,
                });
            }
            DateTimeTab::InternetTime => {
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::DATETIME_AUTOSETFROMINTERNET,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(18, 48, 360, 18),
                    text: "Automatically synchronize with an Internet time server".to_string(),
                    enabled: true,
                    checked: self.pending.auto_sync_internet_time,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::DATETIME_INTERNET_SERVER_EDIT,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(82, 78, 186, 22),
                    text: self.pending.ntp_server.clone(),
                    enabled: self.pending.auto_sync_internet_time,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: self.ntp_servers.len().saturating_sub(1) as i32,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::timedate::DATETIME_INTERNET_UPDATENOW,
                    kind: CplControlKind::Button,
                    rect: CplRect::new(278, 77, 102, 24),
                    text: "Update Now".to_string(),
                    enabled: self.pending.auto_sync_internet_time,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 725,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(18, 118, 368, 44),
                    text: self.last_sync_message.clone(),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
        }

        cmds.push(CplDrawCommand::FooterButtons {
            ok_enabled: true,
            cancel_enabled: true,
            apply_enabled: self.is_dirty(),
        });
        cmds
    }
}

// ============================================================================
// 4. MousePropertiesCpl (main.cpl)
// ============================================================================

/// The 5 tabs of `Mouse Properties` (`main.cpl`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseTab {
    Buttons,
    Pointers,
    PointerOptions,
    Wheel,
    Hardware,
}

impl MouseTab {
    pub const ALL: [MouseTab; 5] = [
        MouseTab::Buttons,
        MouseTab::Pointers,
        MouseTab::PointerOptions,
        MouseTab::Wheel,
        MouseTab::Hardware,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            MouseTab::Buttons => "Buttons",
            MouseTab::Pointers => "Pointers",
            MouseTab::PointerOptions => "Pointer Options",
            MouseTab::Wheel => "Wheel",
            MouseTab::Hardware => "Hardware",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            MouseTab::Buttons => 0,
            MouseTab::Pointers => 1,
            MouseTab::PointerOptions => 2,
            MouseTab::Wheel => 3,
            MouseTab::Hardware => 4,
        }
    }

    pub const fn dialog_id(self) -> u16 {
        match self {
            MouseTab::Buttons => nt51_ids::main::DLG_MOUSE_BUTTONS,
            MouseTab::Pointers => nt51_ids::main::DLG_MOUSE_POINTER,
            MouseTab::PointerOptions => nt51_ids::main::DLG_MOUSE_MOTION,
            MouseTab::Wheel => nt51_ids::main::DLG_MOUSE_WHEEL,
            MouseTab::Hardware => nt51_ids::main::DLG_HARDWARE,
        }
    }
}

/// Cursor scheme presets on the Pointers tab (`ID_SCHEMECOMBO`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CursorScheme {
    WindowsDefault,
    WindowsAero,
    WindowsStandard,
    WindowsInverted,
}

impl CursorScheme {
    pub const ALL: [CursorScheme; 4] = [
        CursorScheme::WindowsDefault,
        CursorScheme::WindowsAero,
        CursorScheme::WindowsStandard,
        CursorScheme::WindowsInverted,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            CursorScheme::WindowsDefault => "Windows Default (system scheme)",
            CursorScheme::WindowsAero => "Windows Aero (system scheme)",
            CursorScheme::WindowsStandard => "Windows Standard (system scheme)",
            CursorScheme::WindowsInverted => "Windows Inverted (system scheme)",
        }
    }
}

/// The 15 standard NT 5.1 pointer roles (`main.rc` `IDS_ARROW..IDS_HANDCUR`).
pub const CURSOR_ROLES: [&str; 15] = [
    "Normal Select",
    "Help Select",
    "Working In Background",
    "Busy",
    "Precision Select",
    "Text Select",
    "Handwriting",
    "Unavailable",
    "Vertical Resize",
    "Horizontal Resize",
    "Diagonal Resize 1",
    "Diagonal Resize 2",
    "Move",
    "Alternate Select",
    "Link Select",
];

/// Wheel scrolling mode (`DLG_MOUSE_WHEEL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WheelScrollMode {
    LinesAtATime(u8),
    OneScreenAtATime,
}

/// Snapshot of mutable `main.cpl` mouse settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MouseSettings {
    pub swap_primary_secondary: bool,
    pub double_click_speed: u8,
    pub click_lock_enabled: bool,
    pub click_lock_hold_ms: u16,
    pub cursor_scheme: CursorScheme,
    pub enable_pointer_shadow: bool,
    pub motion_speed: u8,
    pub enhance_pointer_precision: bool,
    pub snap_to_default_button: bool,
    pub display_pointer_trails: bool,
    pub pointer_trail_length: u8,
    pub hide_pointer_while_typing: bool,
    pub show_location_on_ctrl: bool,
    pub wheel_scroll: WheelScrollMode,
}

impl Default for MouseSettings {
    fn default() -> Self {
        Self {
            swap_primary_secondary: false,
            double_click_speed: 6,
            click_lock_enabled: false,
            click_lock_hold_ms: 1200,
            cursor_scheme: CursorScheme::WindowsDefault,
            enable_pointer_shadow: true,
            motion_speed: 10,
            enhance_pointer_precision: true,
            snap_to_default_button: false,
            display_pointer_trails: false,
            pointer_trail_length: 7,
            hide_pointer_while_typing: true,
            show_location_on_ctrl: false,
            wheel_scroll: WheelScrollMode::LinesAtATime(3),
        }
    }
}

/// Interactive state machine for `main.cpl` (Mouse Properties).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MousePropertiesCpl {
    pub active_tab: MouseTab,
    pub test_folder_open: bool,
    pub selected_cursor_role: usize,
    pub hardware_device_name: String,
    pub committed: MouseSettings,
    pub pending: MouseSettings,
    pub result: CplDialogResult,
}

impl Default for MousePropertiesCpl {
    fn default() -> Self {
        Self::new()
    }
}

impl MousePropertiesCpl {
    pub fn new() -> Self {
        let settings = MouseSettings::default();
        Self {
            active_tab: MouseTab::Buttons,
            test_folder_open: false,
            selected_cursor_role: 0,
            hardware_device_name: "PS/2 Compatible Mouse".to_string(),
            committed: settings.clone(),
            pending: settings,
            result: CplDialogResult::Active,
        }
    }

    pub fn select_tab(&mut self, tab: MouseTab) {
        self.active_tab = tab;
    }

    pub fn is_dirty(&self) -> bool {
        self.pending != self.committed
    }

    pub fn set_swap_buttons(&mut self, swapped: bool) {
        self.pending.swap_primary_secondary = swapped;
    }

    /// Sets double-click speed on the NT 5.1 `1..=11` slider scale (`1` = slowest, `11` = fastest).
    pub fn set_double_click_speed(&mut self, speed: u8) {
        self.pending.double_click_speed = speed.clamp(1, 11);
    }

    /// Returns the double-click threshold in milliseconds (`900 ms` at 1, `200 ms` at 11).
    pub fn double_click_time_ms(&self) -> u16 {
        let step = (self.pending.double_click_speed.clamp(1, 11) - 1) as u16;
        900 - step * 70
    }

    pub fn trigger_double_click_test(&mut self) -> bool {
        self.test_folder_open = !self.test_folder_open;
        self.test_folder_open
    }

    pub fn set_cursor_scheme(&mut self, scheme: CursorScheme) {
        self.pending.cursor_scheme = scheme;
    }

    /// Sets pointer motion speed on the Win32 `SPI_SETMOUSESPEED` `1..=20` scale.
    pub fn set_motion_speed(&mut self, speed: u8) {
        self.pending.motion_speed = speed.clamp(1, 20);
    }

    pub fn set_enhance_pointer_precision(&mut self, enabled: bool) {
        self.pending.enhance_pointer_precision = enabled;
    }

    pub fn set_wheel_lines_per_notch(&mut self, lines: u8) {
        self.pending.wheel_scroll = WheelScrollMode::LinesAtATime(lines.clamp(1, 100));
    }

    pub fn set_wheel_one_screen(&mut self) {
        self.pending.wheel_scroll = WheelScrollMode::OneScreenAtATime;
    }

    pub fn apply(&mut self) -> MouseSettings {
        self.committed = self.pending.clone();
        self.result = CplDialogResult::Applied;
        self.committed.clone()
    }

    pub fn ok(&mut self) -> MouseSettings {
        self.committed = self.pending.clone();
        self.result = CplDialogResult::Accepted;
        self.committed.clone()
    }

    pub fn cancel(&mut self) {
        self.pending = self.committed.clone();
        self.result = CplDialogResult::Cancelled;
    }

    pub fn build_draw_commands(&self) -> Vec<CplDrawCommand> {
        let mut cmds = Vec::new();
        cmds.push(CplDrawCommand::WindowFrame {
            title: "Mouse Properties".to_string(),
            width: 404,
            height: 446,
            dialog_id: self.active_tab.dialog_id(),
        });
        cmds.push(CplDrawCommand::TabStrip {
            tabs: MouseTab::ALL
                .iter()
                .map(|t| t.title().to_string())
                .collect(),
            active_index: self.active_tab.index(),
            rect: CplRect::new(8, 8, 388, 396),
        });

        match self.active_tab {
            MouseTab::Buttons => {
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::IDBTN_BUTTONSWAP,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(24, 58, 220, 18),
                    text: "Switch primary and secondary buttons".to_string(),
                    enabled: true,
                    checked: self.pending.swap_primary_secondary,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::MOUSE_CLICKSCROLL,
                    kind: CplControlKind::Trackbar,
                    rect: CplRect::new(72, 184, 150, 26),
                    text: format!("{} ms", self.double_click_time_ms()),
                    enabled: true,
                    checked: false,
                    value: self.pending.double_click_speed as i32,
                    min: 1,
                    max: 11,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::MOUSE_DBLCLK_TEST_AREA,
                    kind: CplControlKind::Button,
                    rect: CplRect::new(280, 168, 88, 48),
                    text: if self.test_folder_open {
                        "Folder Open".to_string()
                    } else {
                        "Folder Closed".to_string()
                    },
                    enabled: true,
                    checked: self.test_folder_open,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::IDCK_CLICKLOCK,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(24, 272, 180, 18),
                    text: "Turn on ClickLock".to_string(),
                    enabled: true,
                    checked: self.pending.click_lock_enabled,
                    value: 0,
                    min: 0,
                    max: 1,
                });
            }
            MouseTab::Pointers => {
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::ID_SCHEMECOMBO,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(24, 62, 240, 22),
                    text: self.pending.cursor_scheme.label().to_string(),
                    enabled: true,
                    checked: false,
                    value: self.pending.cursor_scheme as i32,
                    min: 0,
                    max: (CursorScheme::ALL.len() - 1) as i32,
                });
                for (i, role) in CURSOR_ROLES.iter().enumerate() {
                    cmds.push(CplDrawCommand::ListItem {
                        control_id: nt51_ids::main::ID_CURSORLIST,
                        index: i,
                        columns: vec![(*role).to_string()],
                        selected: i == self.selected_cursor_role,
                        checked: false,
                    });
                }
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::ID_CURSORSHADOW,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(24, 344, 180, 18),
                    text: "Enable pointer shadow".to_string(),
                    enabled: true,
                    checked: self.pending.enable_pointer_shadow,
                    value: 0,
                    min: 0,
                    max: 1,
                });
            }
            MouseTab::PointerOptions => {
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::MOUSE_SPEEDSCROLL,
                    kind: CplControlKind::Trackbar,
                    rect: CplRect::new(72, 74, 180, 26),
                    text: format!("Speed {}/20", self.pending.motion_speed),
                    enabled: true,
                    checked: false,
                    value: self.pending.motion_speed as i32,
                    min: 1,
                    max: 20,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::MOUSE_ENHANCED_MOTION,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(66, 110, 240, 18),
                    text: "Enhance pointer precision".to_string(),
                    enabled: true,
                    checked: self.pending.enhance_pointer_precision,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::MOUSE_SNAPDEF,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(66, 160, 300, 18),
                    text: "Automatically move pointer to the default button in a dialog box"
                        .to_string(),
                    enabled: true,
                    checked: self.pending.snap_to_default_button,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::MOUSE_TRAILS,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(66, 212, 240, 18),
                    text: "Display pointer trails".to_string(),
                    enabled: true,
                    checked: self.pending.display_pointer_trails,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::MOUSE_VANISH,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(66, 268, 240, 18),
                    text: "Hide pointer while typing".to_string(),
                    enabled: true,
                    checked: self.pending.hide_pointer_while_typing,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::MOUSE_SONAR,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(66, 304, 300, 18),
                    text: "Show location of pointer when I press the CTRL key".to_string(),
                    enabled: true,
                    checked: self.pending.show_location_on_ctrl,
                    value: 0,
                    min: 0,
                    max: 1,
                });
            }
            MouseTab::Wheel => {
                let (lines_checked, lines_val) = match self.pending.wheel_scroll {
                    WheelScrollMode::LinesAtATime(n) => (true, n),
                    WheelScrollMode::OneScreenAtATime => (false, 3),
                };
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::IDRAD_SCROLL_LINES,
                    kind: CplControlKind::RadioButton,
                    rect: CplRect::new(66, 78, 260, 18),
                    text: "The following number of lines at a time:".to_string(),
                    enabled: true,
                    checked: lines_checked,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::IDC_SPIN_SCROLL_LINES,
                    kind: CplControlKind::SpinButton,
                    rect: CplRect::new(84, 102, 64, 22),
                    text: format!("{}", lines_val),
                    enabled: lines_checked,
                    checked: false,
                    value: lines_val as i32,
                    min: 1,
                    max: 100,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::main::IDRAD_SCROLL_PAGE,
                    kind: CplControlKind::RadioButton,
                    rect: CplRect::new(66, 134, 240, 18),
                    text: "One screen at a time".to_string(),
                    enabled: true,
                    checked: !lines_checked,
                    value: 0,
                    min: 0,
                    max: 1,
                });
            }
            MouseTab::Hardware => {
                cmds.push(CplDrawCommand::ListItem {
                    control_id: 1400,
                    index: 0,
                    columns: vec![
                        self.hardware_device_name.clone(),
                        "Mice and other pointing devices".to_string(),
                    ],
                    selected: true,
                    checked: false,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1401,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(24, 212, 356, 48),
                    text: "Manufacturer: Microsoft\nLocation: plugged into PS/2 mouse port\nDevice status: This device is working properly.".to_string(),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
        }

        cmds.push(CplDrawCommand::FooterButtons {
            ok_enabled: true,
            cancel_enabled: true,
            apply_enabled: self.is_dirty(),
        });
        cmds
    }
}

// ============================================================================
// 5. AddRemoveProgramsCpl (appwiz.cpl)
// ============================================================================

/// Left task pane views of `Add or Remove Programs` (`appwiz.cpl`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppWizView {
    ChangeOrRemovePrograms,
    AddNewPrograms,
    AddRemoveWindowsComponents,
    SetProgramAccessAndDefaults,
}

impl AppWizView {
    pub const ALL: [AppWizView; 4] = [
        AppWizView::ChangeOrRemovePrograms,
        AppWizView::AddNewPrograms,
        AppWizView::AddRemoveWindowsComponents,
        AppWizView::SetProgramAccessAndDefaults,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            AppWizView::ChangeOrRemovePrograms => "Change or Remove Programs",
            AppWizView::AddNewPrograms => "Add New Programs",
            AppWizView::AddRemoveWindowsComponents => "Add/Remove Windows Components",
            AppWizView::SetProgramAccessAndDefaults => "Set Program Access and Defaults",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            AppWizView::ChangeOrRemovePrograms => 0,
            AppWizView::AddNewPrograms => 1,
            AppWizView::AddRemoveWindowsComponents => 2,
            AppWizView::SetProgramAccessAndDefaults => 3,
        }
    }
}

/// Usage frequency ratings (`appwiz.rc` `IDS_RARELY`, `IDS_SOMETIMES`, `IDS_OFTEN`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum UsageFrequency {
    Rarely,
    Occasionally,
    Frequently,
}

impl UsageFrequency {
    pub const fn label(self) -> &'static str {
        match self {
            UsageFrequency::Rarely => "rarely",
            UsageFrequency::Occasionally => "occasionally",
            UsageFrequency::Frequently => "frequently",
        }
    }
}

/// Sort key for the installed programs list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgramSortBy {
    Name,
    Size,
    Frequency,
    Date,
}

impl ProgramSortBy {
    pub const fn label(self) -> &'static str {
        match self {
            ProgramSortBy::Name => "Name",
            ProgramSortBy::Size => "Size",
            ProgramSortBy::Frequency => "Frequency of Use",
            ProgramSortBy::Date => "Date Last Used",
        }
    }
}

/// Installed program entry in `appwiz.cpl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledProgram {
    pub name: String,
    pub publisher: String,
    pub version: String,
    /// Size in kilobytes (displayed in MB).
    pub size_kb: u64,
    /// Install date `(year, month, day)`.
    pub install_date: (i32, u8, u8),
    pub frequency: UsageFrequency,
    pub can_repair: bool,
    pub can_remove: bool,
    pub is_update: bool,
}

impl InstalledProgram {
    pub fn size_mb_text(&self) -> String {
        let mb_whole = self.size_kb / 1024;
        let mb_hundredths = ((self.size_kb % 1024) * 100) / 1024;
        format!("{}.{:02} MB", mb_whole, mb_hundredths)
    }

    pub fn install_date_text(&self) -> String {
        format!(
            "{}/{}/{}",
            self.install_date.1, self.install_date.2, self.install_date.0
        )
    }
}

/// Windows optional component checklist item (`Add/Remove Windows Components`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowsComponent {
    pub name: String,
    pub description: String,
    pub size_kb: u64,
    pub installed: bool,
}

/// Interactive state machine for `appwiz.cpl` (Add or Remove Programs).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddRemoveProgramsCpl {
    pub active_view: AppWizView,
    pub programs: Vec<InstalledProgram>,
    pub selected_program: Option<usize>,
    pub sort_by: ProgramSortBy,
    pub show_updates: bool,
    pub components: Vec<WindowsComponent>,
    pub status_message: String,
    pub result: CplDialogResult,
}

impl Default for AddRemoveProgramsCpl {
    fn default() -> Self {
        Self::new()
    }
}

impl AddRemoveProgramsCpl {
    pub fn new() -> Self {
        let programs = vec![
            InstalledProgram {
                name: "Internet Explorer 6 Service Pack 1".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                version: "6.00.2900.5512".to_string(),
                size_kb: 24_576,
                install_date: (2002, 10, 25),
                frequency: UsageFrequency::Frequently,
                can_repair: true,
                can_remove: false,
                is_update: false,
            },
            InstalledProgram {
                name: "Microsoft .NET Framework 2.0 Service Pack 2".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                version: "2.2.30729".to_string(),
                size_kb: 189_440,
                install_date: (2008, 5, 14),
                frequency: UsageFrequency::Occasionally,
                can_repair: true,
                can_remove: true,
                is_update: false,
            },
            InstalledProgram {
                name: "Windows Media Player 9 Series".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                version: "9.00.00.4503".to_string(),
                size_kb: 13_824,
                install_date: (2003, 1, 27),
                frequency: UsageFrequency::Occasionally,
                can_repair: true,
                can_remove: true,
                is_update: false,
            },
            InstalledProgram {
                name: "7-Zip 4.65".to_string(),
                publisher: "Igor Pavlov".to_string(),
                version: "4.65".to_string(),
                size_kb: 3_584,
                install_date: (2009, 2, 3),
                frequency: UsageFrequency::Frequently,
                can_repair: true,
                can_remove: true,
                is_update: false,
            },
            InstalledProgram {
                name: "Security Update for Windows XP (KB958644)".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                version: "1".to_string(),
                size_kb: 1_024,
                install_date: (2008, 10, 23),
                frequency: UsageFrequency::Rarely,
                can_repair: false,
                can_remove: true,
                is_update: true,
            },
        ];

        let components = vec![
            WindowsComponent {
                name: "Accessories and Utilities".to_string(),
                description: "Includes Windows Accessories and Utilities for your computer."
                    .to_string(),
                size_kb: 14_336,
                installed: true,
            },
            WindowsComponent {
                name: "Fax Services".to_string(),
                description: "Enables faxes to be sent and received.".to_string(),
                size_kb: 3_788,
                installed: false,
            },
            WindowsComponent {
                name: "Indexing Service".to_string(),
                description: "Speeds up searches for files on your computer.".to_string(),
                size_kb: 0,
                installed: true,
            },
            WindowsComponent {
                name: "Internet Explorer".to_string(),
                description: "Adds or removes access to Internet Explorer from the Start menu and Desktop.".to_string(),
                size_kb: 0,
                installed: true,
            },
            WindowsComponent {
                name: "Internet Information Services (IIS)".to_string(),
                description: "Provides Web and FTP support, along with support for FrontPage transaction server.".to_string(),
                size_kb: 18_432,
                installed: false,
            },
            WindowsComponent {
                name: "Networking Services".to_string(),
                description: "Contains a variety of specialized, network-related services and protocols.".to_string(),
                size_kb: 1_536,
                installed: true,
            },
            WindowsComponent {
                name: "Outlook Express".to_string(),
                description: "Adds or removes access to Outlook Express from the Start menu and Desktop.".to_string(),
                size_kb: 0,
                installed: true,
            },
            WindowsComponent {
                name: "Windows Media Player".to_string(),
                description: "Adds or removes access to Windows Media Player from the Start menu and Desktop.".to_string(),
                size_kb: 0,
                installed: true,
            },
        ];

        let mut cpl = Self {
            active_view: AppWizView::ChangeOrRemovePrograms,
            programs,
            selected_program: Some(0),
            sort_by: ProgramSortBy::Name,
            show_updates: false,
            components,
            status_message: String::new(),
            result: CplDialogResult::Active,
        };
        cpl.sort_programs(ProgramSortBy::Name);
        cpl
    }

    pub fn select_view(&mut self, view: AppWizView) {
        self.active_view = view;
    }

    pub fn visible_programs(&self) -> Vec<(usize, &InstalledProgram)> {
        self.programs
            .iter()
            .enumerate()
            .filter(|(_, p)| self.show_updates || !p.is_update)
            .collect()
    }

    pub fn sort_programs(&mut self, sort_by: ProgramSortBy) {
        self.sort_by = sort_by;
        match sort_by {
            ProgramSortBy::Name => {
                self.programs.sort_by(|a, b| {
                    a.name
                        .to_ascii_lowercase()
                        .cmp(&b.name.to_ascii_lowercase())
                });
            }
            ProgramSortBy::Size => {
                self.programs.sort_by(|a, b| {
                    b.size_kb
                        .cmp(&a.size_kb)
                        .then_with(|| a.name.cmp(&b.name))
                });
            }
            ProgramSortBy::Frequency => {
                self.programs.sort_by(|a, b| {
                    b.frequency
                        .cmp(&a.frequency)
                        .then_with(|| a.name.cmp(&b.name))
                });
            }
            ProgramSortBy::Date => {
                self.programs.sort_by(|a, b| {
                    b.install_date
                        .cmp(&a.install_date)
                        .then_with(|| a.name.cmp(&b.name))
                });
            }
        }
    }

    pub fn select_program(&mut self, index: usize) -> bool {
        if index < self.programs.len() {
            self.selected_program = Some(index);
            true
        } else {
            false
        }
    }

    pub fn repair_selected(&mut self) -> Result<String, &'static str> {
        let idx = self.selected_program.ok_or("No program selected.")?;
        let prog = self.programs.get(idx).ok_or("Invalid program selection.")?;
        if !prog.can_repair {
            return Err("This program does not support repair.");
        }
        let msg = format!("Repaired {} (version {}).", prog.name, prog.version);
        self.status_message = msg.clone();
        Ok(msg)
    }

    pub fn uninstall_selected(&mut self) -> Result<String, &'static str> {
        let idx = self.selected_program.ok_or("No program selected.")?;
        let prog = self.programs.get(idx).ok_or("Invalid program selection.")?;
        if !prog.can_remove {
            return Err("This program cannot be removed.");
        }
        let removed = self.programs.remove(idx);
        if self.programs.is_empty() {
            self.selected_program = None;
        } else {
            self.selected_program = Some(idx.min(self.programs.len() - 1));
        }
        let msg = format!("Removed {}.", removed.name);
        self.status_message = msg.clone();
        Ok(msg)
    }

    pub fn toggle_component(&mut self, index: usize) -> bool {
        if let Some(comp) = self.components.get_mut(index) {
            comp.installed = !comp.installed;
            true
        } else {
            false
        }
    }

    pub fn total_installed_components_kb(&self) -> u64 {
        self.components
            .iter()
            .filter(|c| c.installed)
            .map(|c| c.size_kb)
            .sum()
    }

    pub fn build_draw_commands(&self) -> Vec<CplDrawCommand> {
        let mut cmds = Vec::new();
        cmds.push(CplDrawCommand::WindowFrame {
            title: "Add or Remove Programs".to_string(),
            width: 660,
            height: 480,
            dialog_id: nt51_ids::appwiz::DLG_INSTUNINSTALL,
        });
        cmds.push(CplDrawCommand::TabStrip {
            tabs: AppWizView::ALL
                .iter()
                .map(|v| v.title().to_string())
                .collect(),
            active_index: self.active_view.index(),
            rect: CplRect::new(8, 8, 148, 432),
        });

        match self.active_view {
            AppWizView::ChangeOrRemovePrograms => {
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::appwiz::IDC_SHOW_UPDATES,
                    kind: CplControlKind::CheckBox,
                    rect: CplRect::new(168, 16, 120, 18),
                    text: "Show updates".to_string(),
                    enabled: true,
                    checked: self.show_updates,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::appwiz::IDC_SORT_COMBO,
                    kind: CplControlKind::ComboBox,
                    rect: CplRect::new(496, 14, 148, 22),
                    text: self.sort_by.label().to_string(),
                    enabled: true,
                    checked: false,
                    value: self.sort_by as i32,
                    min: 0,
                    max: 3,
                });
                for (vis_idx, (real_idx, prog)) in self.visible_programs().into_iter().enumerate() {
                    cmds.push(CplDrawCommand::ListItem {
                        control_id: nt51_ids::appwiz::IDC_PROGRAM_LIST,
                        index: vis_idx,
                        columns: vec![
                            prog.name.clone(),
                            prog.publisher.clone(),
                            prog.version.clone(),
                            prog.size_mb_text(),
                            prog.install_date_text(),
                            prog.frequency.label().to_string(),
                        ],
                        selected: self.selected_program == Some(real_idx),
                        checked: false,
                    });
                }
                let (can_repair, can_remove) = self
                    .selected_program
                    .and_then(|i| self.programs.get(i))
                    .map(|p| (p.can_repair, p.can_remove))
                    .unwrap_or((false, false));
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::appwiz::IDC_BTN_REPAIR,
                    kind: CplControlKind::Button,
                    rect: CplRect::new(462, 412, 86, 24),
                    text: "Repair".to_string(),
                    enabled: can_repair,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::appwiz::IDC_BTN_REMOVE,
                    kind: CplControlKind::Button,
                    rect: CplRect::new(556, 412, 86, 24),
                    text: "Remove".to_string(),
                    enabled: can_remove,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
            AppWizView::AddRemoveWindowsComponents => {
                for (i, comp) in self.components.iter().enumerate() {
                    cmds.push(CplDrawCommand::ListItem {
                        control_id: nt51_ids::appwiz::IDC_COMPONENTS_LIST,
                        index: i,
                        columns: vec![
                            comp.name.clone(),
                            format!("{}.{} MB", comp.size_kb / 1024, (comp.size_kb % 1024) / 103),
                        ],
                        selected: false,
                        checked: comp.installed,
                    });
                }
            }
            AppWizView::AddNewPrograms | AppWizView::SetProgramAccessAndDefaults => {
                cmds.push(CplDrawCommand::Control {
                    id: 1099,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(168, 42, 470, 48),
                    text: self.active_view.title().to_string(),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
        }

        cmds
    }
}

// ============================================================================
// 6. NetworkConnectionsCpl (ncpa.cpl)
// ============================================================================

/// IPv4 address with formatting and subnet mask validation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv4Address(pub [u8; 4]);

impl Ipv4Address {
    pub const fn new(a: u8, b: u8, c: u8, d: u8) -> Self {
        Self([a, b, c, d])
    }

    pub fn to_u32(self) -> u32 {
        u32::from_be_bytes(self.0)
    }

    pub fn format(self) -> String {
        format!("{}.{}.{}.{}", self.0[0], self.0[1], self.0[2], self.0[3])
    }

    pub fn parse(text: &str) -> Result<Self, &'static str> {
        let mut octets = [0u8; 4];
        let mut count = 0usize;
        for part in text.trim().split('.') {
            if count >= 4 {
                return Err("IPv4 address must have exactly 4 octets.");
            }
            let val: u8 = part.parse().map_err(|_| "Invalid IPv4 octet.")?;
            octets[count] = val;
            count += 1;
        }
        if count != 4 {
            return Err("IPv4 address must have exactly 4 octets.");
        }
        Ok(Self(octets))
    }

    /// Returns `true` if the mask consists of contiguous leading 1 bits (and is non-zero).
    pub fn is_valid_subnet_mask(self) -> bool {
        let bits = self.to_u32();
        if bits == 0 {
            return false;
        }
        let inv = !bits;
        (inv & inv.wrapping_add(1)) == 0
    }
}

/// NIC link speed display value (`statmon.rc`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkSpeed {
    Mbps10,
    Mbps100,
    Gbps1,
}

impl LinkSpeed {
    pub const fn label(self) -> &'static str {
        match self {
            LinkSpeed::Mbps10 => "10.0 Mbps",
            LinkSpeed::Mbps100 => "100.0 Mbps",
            LinkSpeed::Gbps1 => "1.0 Gbps",
        }
    }
}

/// Adapter connection state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectionState {
    Connected,
    Disconnected,
    Disabled,
    Repairing,
}

impl ConnectionState {
    pub const fn label(self) -> &'static str {
        match self {
            ConnectionState::Connected => "Connected",
            ConnectionState::Disconnected => "Disconnected",
            ConnectionState::Disabled => "Disabled",
            ConnectionState::Repairing => "Repairing",
        }
    }
}

/// Active sub-dialog inside `ncpa.cpl`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NcpaView {
    ConnectionsFolder,
    StatusGeneral,
    StatusSupport,
    PropertiesGeneral,
    TcpIpv4Properties,
}

impl NcpaView {
    pub const fn dialog_id(self) -> u16 {
        match self {
            NcpaView::ConnectionsFolder => 2000,
            NcpaView::StatusGeneral => nt51_ids::ncpa::IDD_STATMON_GENERAL_LAN,
            NcpaView::StatusSupport => 2003,
            NcpaView::PropertiesGeneral => nt51_ids::ncpa::IDD_LAN_NETWORKING,
            NcpaView::TcpIpv4Properties => nt51_ids::ncpa::IDD_TCP_IPADDR,
        }
    }
}

/// Network protocol/client item in `Local Area Connection Properties` (`lanui.rc`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkComponentItem {
    pub name: String,
    pub description: String,
    pub enabled: bool,
}

/// Internet Protocol (TCP/IP) properties (`IDD_TCP_IPADDR`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TcpIpv4Config {
    pub obtain_ip_automatically: bool,
    pub ip_address: Ipv4Address,
    pub subnet_mask: Ipv4Address,
    pub default_gateway: Ipv4Address,
    pub obtain_dns_automatically: bool,
    pub preferred_dns: Ipv4Address,
    pub alternate_dns: Option<Ipv4Address>,
}

impl Default for TcpIpv4Config {
    fn default() -> Self {
        Self {
            obtain_ip_automatically: true,
            ip_address: Ipv4Address::new(10, 0, 2, 15),
            subnet_mask: Ipv4Address::new(255, 255, 255, 0),
            default_gateway: Ipv4Address::new(10, 0, 2, 2),
            obtain_dns_automatically: true,
            preferred_dns: Ipv4Address::new(10, 0, 2, 3),
            alternate_dns: None,
        }
    }
}

/// Network interface state (`Local Area Connection`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkConnection {
    pub name: String,
    pub adapter_name: String,
    pub mac_address: String,
    pub state: ConnectionState,
    pub link_speed: LinkSpeed,
    pub duration_secs: u64,
    pub packets_sent: u64,
    pub packets_received: u64,
    pub bytes_sent: u64,
    pub bytes_received: u64,
    pub show_tray_icon: bool,
    pub tcpip: TcpIpv4Config,
    pub components: Vec<NetworkComponentItem>,
}

impl NetworkConnection {
    pub fn default_lan() -> Self {
        Self {
            name: "Local Area Connection".to_string(),
            adapter_name: "Intel(R) PRO/1000 MT Desktop Adapter".to_string(),
            mac_address: "52-54-00-12-34-56".to_string(),
            state: ConnectionState::Connected,
            link_speed: LinkSpeed::Mbps100,
            duration_secs: 0,
            packets_sent: 42,
            packets_received: 58,
            bytes_sent: 6_144,
            bytes_received: 18_432,
            show_tray_icon: true,
            tcpip: TcpIpv4Config::default(),
            components: vec![
                NetworkComponentItem {
                    name: "Client for Microsoft Networks".to_string(),
                    description: "Allows your computer to access resources on a Microsoft network."
                        .to_string(),
                    enabled: true,
                },
                NetworkComponentItem {
                    name: "File and Printer Sharing for Microsoft Networks".to_string(),
                    description:
                        "Allows other computers to access resources on your computer using a Microsoft network."
                            .to_string(),
                    enabled: true,
                },
                NetworkComponentItem {
                    name: "QoS Packet Scheduler".to_string(),
                    description:
                        "Quality of Service Packet Scheduler. This component provides network traffic control."
                            .to_string(),
                    enabled: true,
                },
                NetworkComponentItem {
                    name: "Internet Protocol (TCP/IP)".to_string(),
                    description:
                        "Transmission Control Protocol/Internet Protocol. The default wide area network protocol."
                            .to_string(),
                    enabled: true,
                },
            ],
        }
    }

    pub fn formatted_duration(&self) -> String {
        let h = self.duration_secs / 3600;
        let m = (self.duration_secs % 3600) / 60;
        let s = self.duration_secs % 60;
        format!("{:02}:{:02}:{:02}", h, m, s)
    }
}

/// Interactive state machine for `ncpa.cpl` (Network Connections).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkConnectionsCpl {
    pub active_view: NcpaView,
    pub connections: Vec<NetworkConnection>,
    pub selected_connection: usize,
    pub pending_tcpip: TcpIpv4Config,
    pub repair_count: u32,
    pub status_message: String,
    pub result: CplDialogResult,
}

impl Default for NetworkConnectionsCpl {
    fn default() -> Self {
        Self::new()
    }
}

impl NetworkConnectionsCpl {
    pub fn new() -> Self {
        let lan = NetworkConnection::default_lan();
        let pending_tcpip = lan.tcpip.clone();
        Self {
            active_view: NcpaView::ConnectionsFolder,
            connections: vec![lan],
            selected_connection: 0,
            pending_tcpip,
            repair_count: 0,
            status_message: String::new(),
            result: CplDialogResult::Active,
        }
    }

    pub fn current(&self) -> &NetworkConnection {
        &self.connections[self
            .selected_connection
            .min(self.connections.len() - 1)]
    }

    fn current_mut(&mut self) -> &mut NetworkConnection {
        let idx = self
            .selected_connection
            .min(self.connections.len() - 1);
        &mut self.connections[idx]
    }

    pub fn open_status(&mut self) {
        self.active_view = NcpaView::StatusGeneral;
    }

    pub fn open_support(&mut self) {
        self.active_view = NcpaView::StatusSupport;
    }

    pub fn open_properties(&mut self) {
        self.active_view = NcpaView::PropertiesGeneral;
    }

    pub fn open_tcpip_properties(&mut self) {
        self.pending_tcpip = self.current().tcpip.clone();
        self.active_view = NcpaView::TcpIpv4Properties;
    }

    pub fn enable_connection(&mut self) {
        let conn = self.current_mut();
        conn.state = ConnectionState::Connected;
        conn.duration_secs = 0;
        self.status_message = format!("{} enabled.", conn.name);
    }

    pub fn disable_connection(&mut self) {
        let conn = self.current_mut();
        conn.state = ConnectionState::Disabled;
        conn.duration_secs = 0;
        self.status_message = format!("{} disabled.", conn.name);
    }

    pub fn repair_connection(&mut self) -> Result<String, &'static str> {
        if self.current().state == ConnectionState::Disabled {
            return Err("Cannot repair a disabled connection.");
        }
        self.repair_count += 1;
        let conn = self.current_mut();
        conn.state = ConnectionState::Connected;
        if conn.tcpip.obtain_ip_automatically {
            conn.tcpip.ip_address = Ipv4Address::new(10, 0, 2, 15);
            conn.tcpip.subnet_mask = Ipv4Address::new(255, 255, 255, 0);
            conn.tcpip.default_gateway = Ipv4Address::new(10, 0, 2, 2);
            conn.tcpip.preferred_dns = Ipv4Address::new(10, 0, 2, 3);
        }
        let msg = format!(
            "Windows has finished repairing the problem on {}.",
            conn.name
        );
        self.status_message = msg.clone();
        Ok(msg)
    }

    pub fn record_traffic(
        &mut self,
        tx_packets: u64,
        tx_bytes: u64,
        rx_packets: u64,
        rx_bytes: u64,
    ) {
        let conn = self.current_mut();
        if conn.state == ConnectionState::Connected {
            conn.packets_sent = conn.packets_sent.saturating_add(tx_packets);
            conn.bytes_sent = conn.bytes_sent.saturating_add(tx_bytes);
            conn.packets_received = conn.packets_received.saturating_add(rx_packets);
            conn.bytes_received = conn.bytes_received.saturating_add(rx_bytes);
        }
    }

    pub fn tick_duration(&mut self, seconds: u64) {
        let conn = self.current_mut();
        if conn.state == ConnectionState::Connected {
            conn.duration_secs = conn.duration_secs.saturating_add(seconds);
        }
    }

    pub fn set_link_speed(&mut self, speed: LinkSpeed) {
        self.current_mut().link_speed = speed;
    }

    pub fn apply_tcpip_config(&mut self, cfg: TcpIpv4Config) -> Result<(), &'static str> {
        if !cfg.obtain_ip_automatically {
            if cfg.ip_address.0 == [0, 0, 0, 0] {
                return Err("Static IP address cannot be 0.0.0.0.");
            }
            if !cfg.subnet_mask.is_valid_subnet_mask() {
                return Err("Subnet mask must be contiguous.");
            }
        }
        self.pending_tcpip = cfg.clone();
        self.current_mut().tcpip = cfg;
        self.result = CplDialogResult::Applied;
        Ok(())
    }

    pub fn build_draw_commands(&self) -> Vec<CplDrawCommand> {
        let conn = self.current();
        let mut cmds = Vec::new();
        let title = match self.active_view {
            NcpaView::ConnectionsFolder => "Network Connections".to_string(),
            NcpaView::StatusGeneral | NcpaView::StatusSupport => {
                format!("{} Status", conn.name)
            }
            NcpaView::PropertiesGeneral => format!("{} Properties", conn.name),
            NcpaView::TcpIpv4Properties => "Internet Protocol (TCP/IP) Properties".to_string(),
        };

        cmds.push(CplDrawCommand::WindowFrame {
            title,
            width: 396,
            height: 368,
            dialog_id: self.active_view.dialog_id(),
        });

        match self.active_view {
            NcpaView::ConnectionsFolder => {
                for (i, c) in self.connections.iter().enumerate() {
                    cmds.push(CplDrawCommand::ListItem {
                        control_id: 2001,
                        index: i,
                        columns: vec![
                            c.name.clone(),
                            c.state.label().to_string(),
                            c.adapter_name.clone(),
                        ],
                        selected: i == self.selected_connection,
                        checked: false,
                    });
                }
            }
            NcpaView::StatusGeneral => {
                cmds.push(CplDrawCommand::TabStrip {
                    tabs: vec!["General".to_string(), "Support".to_string()],
                    active_index: 0,
                    rect: CplRect::new(8, 8, 380, 310),
                });
                cmds.push(CplDrawCommand::Control {
                    id: 2010,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(24, 52, 340, 64),
                    text: format!(
                        "Status: {}\nDuration: {}\nSpeed: {}",
                        conn.state.label(),
                        conn.formatted_duration(),
                        conn.link_speed.label()
                    ),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 2011,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(24, 142, 340, 48),
                    text: format!(
                        "Packets Sent: {}    Received: {}",
                        conn.packets_sent, conn.packets_received
                    ),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_PSB_PROPERTIES,
                    kind: CplControlKind::Button,
                    rect: CplRect::new(24, 274, 92, 24),
                    text: "Properties".to_string(),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_PSB_DISCONNECT,
                    kind: CplControlKind::Button,
                    rect: CplRect::new(124, 274, 92, 24),
                    text: if conn.state == ConnectionState::Disabled {
                        "Enable".to_string()
                    } else {
                        "Disable".to_string()
                    },
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
            NcpaView::StatusSupport => {
                cmds.push(CplDrawCommand::TabStrip {
                    tabs: vec!["General".to_string(), "Support".to_string()],
                    active_index: 1,
                    rect: CplRect::new(8, 8, 380, 310),
                });
                let addr_type = if conn.tcpip.obtain_ip_automatically {
                    "Assigned by DHCP"
                } else {
                    "Manually Configured"
                };
                cmds.push(CplDrawCommand::Control {
                    id: 2020,
                    kind: CplControlKind::Label,
                    rect: CplRect::new(24, 52, 340, 108),
                    text: format!(
                        "Address Type: {}\nIP Address: {}\nSubnet Mask: {}\nDefault Gateway: {}\nDNS Server: {}",
                        addr_type,
                        conn.tcpip.ip_address.format(),
                        conn.tcpip.subnet_mask.format(),
                        conn.tcpip.default_gateway.format(),
                        conn.tcpip.preferred_dns.format()
                    ),
                    enabled: true,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_PSB_REPAIR,
                    kind: CplControlKind::Button,
                    rect: CplRect::new(24, 274, 92, 24),
                    text: "Repair".to_string(),
                    enabled: conn.state != ConnectionState::Disabled,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
            }
            NcpaView::PropertiesGeneral => {
                cmds.push(CplDrawCommand::Control {
                    id: 2030,
                    kind: CplControlKind::EditBox,
                    rect: CplRect::new(16, 42, 360, 22),
                    text: conn.adapter_name.clone(),
                    enabled: false,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                for (i, comp) in conn.components.iter().enumerate() {
                    cmds.push(CplDrawCommand::ListItem {
                        control_id: 2031,
                        index: i,
                        columns: vec![comp.name.clone()],
                        selected: i == 3,
                        checked: comp.enabled,
                    });
                }
                cmds.push(CplDrawCommand::FooterButtons {
                    ok_enabled: true,
                    cancel_enabled: true,
                    apply_enabled: false,
                });
            }
            NcpaView::TcpIpv4Properties => {
                let dhcp = self.pending_tcpip.obtain_ip_automatically;
                cmds.push(CplDrawCommand::Control {
                    id: 1000,
                    kind: CplControlKind::RadioButton,
                    rect: CplRect::new(20, 48, 340, 18),
                    text: "Obtain an IP address automatically".to_string(),
                    enabled: true,
                    checked: dhcp,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: 1001,
                    kind: CplControlKind::RadioButton,
                    rect: CplRect::new(20, 72, 340, 18),
                    text: "Use the following IP address:".to_string(),
                    enabled: true,
                    checked: !dhcp,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_IPADDR_IP,
                    kind: CplControlKind::IpAddressInput,
                    rect: CplRect::new(186, 98, 160, 22),
                    text: self.pending_tcpip.ip_address.format(),
                    enabled: !dhcp,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_IPADDR_SUB,
                    kind: CplControlKind::IpAddressInput,
                    rect: CplRect::new(186, 126, 160, 22),
                    text: self.pending_tcpip.subnet_mask.format(),
                    enabled: !dhcp,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_IPADDR_GATE,
                    kind: CplControlKind::IpAddressInput,
                    rect: CplRect::new(186, 154, 160, 22),
                    text: self.pending_tcpip.default_gateway.format(),
                    enabled: !dhcp,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                let dns_dhcp = self.pending_tcpip.obtain_dns_automatically;
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_DNS_DHCP,
                    kind: CplControlKind::RadioButton,
                    rect: CplRect::new(20, 196, 340, 18),
                    text: "Obtain DNS server address automatically".to_string(),
                    enabled: dhcp,
                    checked: dns_dhcp,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_DNS_FIXED,
                    kind: CplControlKind::RadioButton,
                    rect: CplRect::new(20, 220, 340, 18),
                    text: "Use the following DNS server addresses:".to_string(),
                    enabled: true,
                    checked: !dns_dhcp,
                    value: 0,
                    min: 0,
                    max: 1,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_DNS_PRIMARY,
                    kind: CplControlKind::IpAddressInput,
                    rect: CplRect::new(186, 246, 160, 22),
                    text: self.pending_tcpip.preferred_dns.format(),
                    enabled: !dns_dhcp,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::Control {
                    id: nt51_ids::ncpa::IDC_DNS_SECONDARY,
                    kind: CplControlKind::IpAddressInput,
                    rect: CplRect::new(186, 274, 160, 22),
                    text: self
                        .pending_tcpip
                        .alternate_dns
                        .map(|ip| ip.format())
                        .unwrap_or_default(),
                    enabled: !dns_dhcp,
                    checked: false,
                    value: 0,
                    min: 0,
                    max: 0,
                });
                cmds.push(CplDrawCommand::FooterButtons {
                    ok_enabled: true,
                    cancel_enabled: true,
                    apply_enabled: false,
                });
            }
        }

        cmds
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desk_cpl_tabs_wallpaper_appearance_settings_and_apply_cancel() {
        let mut desk = DisplayPropertiesCpl::new();
        assert_eq!(DisplayTab::ALL.len(), 5);
        assert_eq!(DisplayTab::Themes.title(), "Themes");
        assert_eq!(DisplayTab::Desktop.title(), "Desktop");
        assert_eq!(DisplayTab::ScreenSaver.title(), "Screen Saver");
        assert_eq!(DisplayTab::Appearance.title(), "Appearance");
        assert_eq!(DisplayTab::Settings.title(), "Settings");
        assert_eq!(desk.current_wallpaper(), "Bliss");
        assert!(!desk.is_dirty());

        assert!(desk.select_wallpaper("Azul"));
        desk.set_wallpaper_position(WallpaperPosition::Tile);
        desk.set_visual_style(VisualStyle::WindowsXpStyle);
        desk.set_color_scheme(ColorScheme::OliveGreen);
        assert!(desk.set_resolution(1920, 1080));
        desk.set_color_quality(ColorQuality::Medium16Bit);
        assert!(desk.is_dirty());

        // Cancel reverts all pending edits.
        desk.cancel();
        assert!(!desk.is_dirty());
        assert_eq!(desk.current_wallpaper(), "Bliss");
        assert_eq!(desk.current_resolution(), (1024, 768));
        assert_eq!(desk.result, CplDialogResult::Cancelled);

        // Apply commits pending edits.
        assert!(desk.select_wallpaper("Harmony"));
        desk.set_resolution_slider(0);
        assert_eq!(desk.current_resolution(), (640, 480));
        let applied = desk.apply();
        assert_eq!(applied.resolution_index, 0);
        assert!(!desk.is_dirty());
        assert_eq!(desk.result, CplDialogResult::Applied);

        desk.select_tab(DisplayTab::Settings);
        let cmds = desk.build_draw_commands();
        assert!(cmds.iter().any(|c| matches!(
            c,
            CplDrawCommand::Control {
                id: nt51_ids::desk::IDC_SCREENSIZE,
                ..
            }
        )));
    }

    #[test]
    fn sysdm_cpl_tabs_edition_env_vars_and_visual_effects() {
        let mut sys = SystemPropertiesCpl::new(WindowsEdition::XpProfessionalSp3);
        assert_eq!(SystemTab::ALL.len(), 7);
        assert_eq!(
            sys.edition.display_string(),
            "Microsoft Windows XP Professional Version 2002 Service Pack 3"
        );
        assert_eq!(
            WindowsEdition::Win7UltimateSp1.display_string(),
            "Windows 7 Ultimate Service Pack 1"
        );

        assert!(sys.set_computer_name("dev-box01").is_ok());
        assert_eq!(sys.pending.computer_name, "DEV-BOX01");
        assert!(sys.set_computer_name("NAME_TOO_LONG_123456").is_err());

        // Environment variable CRUD (case-insensitive).
        assert!(sys
            .set_env_var(EnvVarScope::User, "VIBE_MODE", "native")
            .is_ok());
        assert_eq!(
            sys.get_env_var(EnvVarScope::User, "vibe_mode"),
            Some("native")
        );
        assert!(sys
            .set_env_var(EnvVarScope::User, "vibe_mode", "jit")
            .is_ok());
        assert_eq!(sys.get_env_var(EnvVarScope::User, "VIBE_MODE"), Some("jit"));
        assert!(sys.delete_env_var(EnvVarScope::User, "VIBE_MODE"));
        assert_eq!(sys.get_env_var(EnvVarScope::User, "VIBE_MODE"), None);

        // Visual effects presets and custom override.
        sys.set_visual_effects_preset(VisualEffectsPreset::BestPerformance);
        assert!(sys.pending.visual_effects_flags.iter().all(|&f| !f));
        assert!(sys.toggle_visual_effect(15));
        assert_eq!(
            sys.pending.visual_effects_preset,
            VisualEffectsPreset::Custom
        );

        // Device Manager toggle.
        assert!(sys.toggle_device_category(1));
        assert!(sys.set_device_enabled(2, 0, false));

        sys.select_tab(SystemTab::Advanced);
        let cmds = sys.build_draw_commands();
        assert!(cmds.iter().any(|c| matches!(
            c,
            CplDrawCommand::TreeNode {
                control_id: nt51_ids::sysdm::IDC_VFX_TREE,
                ..
            }
        )));
    }

    #[test]
    fn timedate_cpl_calendar_leap_years_timezones_and_ntp() {
        assert!(is_leap_year(2000));
        assert!(is_leap_year(2024));
        assert!(!is_leap_year(1900));
        assert!(!is_leap_year(2023));
        assert_eq!(days_in_month(2024, 2), 29);
        assert_eq!(days_in_month(2023, 2), 28);
        // 2024-02-29 was a Thursday (4).
        assert_eq!(day_of_week(2024, 2, 29), 4);
        // 2002-10-25 was a Friday (5).
        assert_eq!(day_of_week(2002, 10, 25), 5);

        let mut dt = DateTimeCpl::new();
        assert_eq!(DateTimeTab::ALL.len(), 3);
        dt.set_date(2024, 1, 31);
        dt.set_month(2);
        assert_eq!(dt.pending.day, 29);
        dt.set_year(2023);
        assert_eq!(dt.pending.day, 28);

        let grid = dt.calendar_grid();
        assert_eq!(grid.len(), 42);
        assert_eq!(grid.iter().filter(|c| c.in_current_month).count(), 28);
        assert_eq!(grid.iter().filter(|c| c.selected).count(), 1);

        // Midnight rollover check.
        dt.set_date(2024, 2, 28);
        dt.set_time_24h(23, 59, 59);
        assert_eq!(dt.formatted_time(), "11:59:59 PM");
        dt.tick_second();
        assert_eq!(dt.pending.day, 29);
        assert_eq!(dt.formatted_time(), "12:00:00 AM");

        // Full UTC-12 to UTC+14 timezone coverage.
        assert_eq!(WINDOWS_TIMEZONES.first().unwrap().utc_offset_minutes, -720);
        assert_eq!(WINDOWS_TIMEZONES.last().unwrap().utc_offset_minutes, 840);
        assert!(dt.select_timezone(WINDOWS_TIMEZONES.len() - 1));
        assert!(!dt.pending.auto_adjust_dst);

        assert_eq!(dt.pending.ntp_server, "time.windows.com");
        let sync_msg = dt.update_now();
        assert!(sync_msg.contains("time.windows.com"));
    }

    #[test]
    fn main_cpl_mouse_buttons_pointers_motion_and_wheel() {
        let mut mouse = MousePropertiesCpl::new();
        assert_eq!(MouseTab::ALL.len(), 5);

        mouse.set_swap_buttons(true);
        mouse.set_double_click_speed(11);
        assert_eq!(mouse.double_click_time_ms(), 200);
        mouse.set_double_click_speed(1);
        assert_eq!(mouse.double_click_time_ms(), 900);
        assert!(mouse.trigger_double_click_test());

        mouse.set_cursor_scheme(CursorScheme::WindowsInverted);
        mouse.set_motion_speed(25); // clamps to 20
        assert_eq!(mouse.pending.motion_speed, 20);
        mouse.set_enhance_pointer_precision(false);
        mouse.set_wheel_lines_per_notch(5);
        assert_eq!(mouse.pending.wheel_scroll, WheelScrollMode::LinesAtATime(5));

        mouse.ok();
        assert_eq!(mouse.result, CplDialogResult::Accepted);
        assert!(!mouse.is_dirty());

        mouse.select_tab(MouseTab::PointerOptions);
        let cmds = mouse.build_draw_commands();
        assert!(cmds.iter().any(|c| matches!(
            c,
            CplDrawCommand::Control {
                id: nt51_ids::main::MOUSE_SPEEDSCROLL,
                value: 20,
                ..
            }
        )));
    }

    #[test]
    fn appwiz_cpl_sort_uninstall_repair_and_components() {
        let mut appwiz = AddRemoveProgramsCpl::new();
        assert_eq!(appwiz.visible_programs().len(), 4);
        appwiz.show_updates = true;
        assert_eq!(appwiz.visible_programs().len(), 5);

        appwiz.sort_programs(ProgramSortBy::Size);
        assert!(appwiz.programs[0].size_kb >= appwiz.programs[1].size_kb);

        // Select 7-Zip and repair then remove it.
        let zip_idx = appwiz
            .programs
            .iter()
            .position(|p| p.name.contains("7-Zip"))
            .unwrap();
        assert!(appwiz.select_program(zip_idx));
        assert!(appwiz.repair_selected().unwrap().contains("7-Zip"));
        assert!(appwiz.uninstall_selected().unwrap().contains("7-Zip"));
        assert!(!appwiz.programs.iter().any(|p| p.name.contains("7-Zip")));

        // Toggle IIS component on and verify total KB grows.
        let before_kb = appwiz.total_installed_components_kb();
        let iis_idx = appwiz
            .components
            .iter()
            .position(|c| c.name.contains("IIS"))
            .unwrap();
        assert!(appwiz.toggle_component(iis_idx));
        assert!(appwiz.total_installed_components_kb() > before_kb);
    }

    #[test]
    fn ncpa_cpl_lan_nat_defaults_status_repair_and_tcpip_validation() {
        let mut ncpa = NetworkConnectionsCpl::new();
        let lan = ncpa.current();
        assert_eq!(lan.name, "Local Area Connection");
        assert_eq!(lan.tcpip.ip_address.format(), "10.0.2.15");
        assert_eq!(lan.tcpip.subnet_mask.format(), "255.255.255.0");
        assert_eq!(lan.tcpip.default_gateway.format(), "10.0.2.2");
        assert_eq!(lan.tcpip.preferred_dns.format(), "10.0.2.3");
        assert_eq!(lan.link_speed.label(), "100.0 Mbps");

        ncpa.record_traffic(10, 1500, 20, 3000);
        ncpa.tick_duration(3661);
        assert_eq!(ncpa.current().formatted_duration(), "01:01:01");
        assert_eq!(ncpa.current().packets_sent, 52);
        assert_eq!(ncpa.current().packets_received, 78);

        ncpa.disable_connection();
        assert_eq!(ncpa.current().state, ConnectionState::Disabled);
        assert!(ncpa.repair_connection().is_err());

        ncpa.enable_connection();
        assert!(ncpa.repair_connection().is_ok());
        assert_eq!(ncpa.repair_count, 1);

        // Invalid non-contiguous subnet mask must fail.
        let bad_cfg = TcpIpv4Config {
            obtain_ip_automatically: false,
            ip_address: Ipv4Address::parse("192.168.1.50").unwrap(),
            subnet_mask: Ipv4Address::new(255, 0, 255, 0),
            default_gateway: Ipv4Address::new(192, 168, 1, 1),
            obtain_dns_automatically: false,
            preferred_dns: Ipv4Address::new(1, 1, 1, 1),
            alternate_dns: Some(Ipv4Address::new(8, 8, 8, 8)),
        };
        assert!(ncpa.apply_tcpip_config(bad_cfg).is_err());

        // Valid static IPv4 config succeeds.
        let good_cfg = TcpIpv4Config {
            obtain_ip_automatically: false,
            ip_address: Ipv4Address::parse("192.168.1.50").unwrap(),
            subnet_mask: Ipv4Address::new(255, 255, 255, 0),
            default_gateway: Ipv4Address::new(192, 168, 1, 1),
            obtain_dns_automatically: false,
            preferred_dns: Ipv4Address::new(1, 1, 1, 1),
            alternate_dns: Some(Ipv4Address::new(8, 8, 8, 8)),
        };
        assert!(ncpa.apply_tcpip_config(good_cfg).is_ok());
        assert_eq!(ncpa.current().tcpip.ip_address.format(), "192.168.1.50");

        ncpa.open_tcpip_properties();
        let cmds = ncpa.build_draw_commands();
        assert!(cmds.iter().any(|c| matches!(
            c,
            CplDrawCommand::Control {
                id: nt51_ids::ncpa::IDC_IPADDR_IP,
                ..
            }
        )));
    }
}
