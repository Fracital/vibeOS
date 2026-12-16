#![forbid(unsafe_code)]

//! 1:1 port of Windows Control Panel from Microsoft NT 5.1 (`shell/cpls/` and
//! `shell/shell32/control*.c`, `cpview.cpp`, `cpnamespc.cpp`, `ctrlfldr.cpp`)
//! plus authentic Windows 95 through Windows 11 multi-column grid and category views.
//!
//! PORT-REF: control.exe:shell32/control1.c:CPL_LoadModule
//! PORT-REF: control.exe:shell32/ctrlfldr.cpp:CControlPanelFolder::CreateViewObject
//! PORT-REF: control.exe:shell32/cpview.cpp:CCplView::_CreateCategoryChoiceElement
//! PORT-REF: control.exe:shell32/cpnamespc.cpp:CCplNamespace

pub mod applets;
pub mod icons;
pub mod layout;
pub mod render;

pub use applets::{
    applets_for_edition, icon_asset_path, modern_category_icon_stem, CategoryTaskSpec,
    CplAppletSpec, ModernCategoryId, ModernCategorySpec, XpCategoryId, XpCategorySpec,
    MODERN_CATEGORIES, WIN10_APPLETS, WIN11_APPLETS, WIN2000_APPLETS, WIN7_APPLETS,
    WIN81_APPLETS, WIN95_APPLETS, WIN98_APPLETS, WINME_APPLETS, WINNT4_APPLETS, WINXP_APPLETS,
    XP_CATEGORIES,
};
pub use layout::{
    compute_layout, CategoryAppletCell, CategoryTaskItem, ClassicIconCell, ControlPanelBodyLayout,
    ControlPanelLayout, DetailsHeaderColumn, DetailsRow, HitTarget, ModernCategoryCell,
    ModernCategoryDetailLayout, ModernHeaderLayout, ModernIconCell, ViewMenuOption,
    XpCategoryCell, XpCategoryDetailLayout, XpCommonTasksPane, XpTaskCard, XpTaskLink,
    CLASSIC_CELL_GAP_X, CLASSIC_CELL_GAP_Y, CLASSIC_CELL_H, CLASSIC_CELL_W, CLASSIC_ICON_SIZE,
    DETAILS_HEADER_HEIGHT, DETAILS_NAME_COL_WIDTH, DETAILS_ROW_HEIGHT, MODERN_CATEGORY_ICON_SIZE,
    MODERN_HEADER_HEIGHT, MODERN_LARGE_COL_W, MODERN_LARGE_ROW_H, MODERN_SMALL_COL_W,
    MODERN_SMALL_ROW_H, XP_CATEGORY_BANNER_HEIGHT, XP_CATEGORY_ICON_SIZE, XP_TASKS_PANE_WIDTH,
};
pub use render::{
    emit_draw_calls, render_control_panel_rgba32, DrawCall, TextAlign, COLOR_BLACK,
    COLOR_CLASSIC_HEADER_FACE, COLOR_CLASSIC_SELECTION, COLOR_MODERN_CATEGORY_GREEN,
    COLOR_MODERN_HEADER_WIN10, COLOR_MODERN_HEADER_WIN7, COLOR_MODERN_TASK_BLUE, COLOR_WHITE,
    COLOR_XP_CARD_BODY, COLOR_XP_HEADING, COLOR_XP_LINK, COLOR_XP_PANE_BOTTOM, COLOR_XP_PANE_TOP,
};

use crate::recomp::app_launcher::RecompAppId;

const VK_BACK: u32 = 0x08;
const VK_RETURN: u32 = 0x0D;
const VK_ESCAPE: u32 = 0x1B;
const VK_SPACE: u32 = 0x20;
const VK_PRIOR: u32 = 0x21;
const VK_NEXT: u32 = 0x22;
const VK_END: u32 = 0x23;
const VK_HOME: u32 = 0x24;
const VK_LEFT: u32 = 0x25;
const VK_UP: u32 = 0x26;
const VK_RIGHT: u32 = 0x27;
const VK_DOWN: u32 = 0x28;
const VK_F5: u32 = 0x74;
const SCROLLBAR_WIDTH: i32 = 16;

/// Axis-aligned integer rectangle in client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const ZERO: Self = Self::new(0, 0, 0, 0);

    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn intersects(self, other: Rect) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }
}

/// Straight-alpha 8-bit sRGB RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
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

    pub const fn lerp(self, other: Rgba, t: u8) -> Rgba {
        let inv = 255 - t as u32;
        let tf = t as u32;
        Rgba {
            r: ((self.r as u32 * inv + other.r as u32 * tf) / 255) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * tf) / 255) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * tf) / 255) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * tf) / 255) as u8,
        }
    }
}

/// Supported Windows Control Panel editions from Windows 95 to Windows 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelEdition {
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

impl ControlPanelEdition {
    pub const ALL: [ControlPanelEdition; 10] = [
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

    /// Subdirectory name under `public/icons/windows-real/cpl/`.
    pub const fn icon_folder(self) -> &'static str {
        match self {
            Self::Win95 => "win95",
            Self::Win98 => "win98",
            Self::WinMe => "winme",
            Self::WinNt4 => "winnt4",
            Self::Win2000 => "win2k",
            Self::WinXp => "winxp",
            Self::Win7 => "win7",
            Self::Win81 => "win81",
            Self::Win10 => "win10",
            Self::Win11 => "win11",
        }
    }

    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000
        )
    }

    pub const fn is_xp(self) -> bool {
        matches!(self, Self::WinXp)
    }

    pub const fn is_modern(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    pub const CLASSIC_VIEW_MODES: [ControlPanelViewMode; 2] = [
        ControlPanelViewMode::ClassicIcons,
        ControlPanelViewMode::ClassicDetails,
    ];

    pub const XP_VIEW_MODES: [ControlPanelViewMode; 3] = [
        ControlPanelViewMode::XpCategory,
        ControlPanelViewMode::ClassicIcons,
        ControlPanelViewMode::ClassicDetails,
    ];

    pub const MODERN_VIEW_MODES: [ControlPanelViewMode; 3] = [
        ControlPanelViewMode::ModernCategory,
        ControlPanelViewMode::ModernLargeIcons,
        ControlPanelViewMode::ModernSmallIcons,
    ];

    pub const fn default_view_mode(self) -> ControlPanelViewMode {
        if self.is_classic() {
            ControlPanelViewMode::ClassicIcons
        } else if self.is_xp() {
            ControlPanelViewMode::XpCategory
        } else {
            ControlPanelViewMode::ModernCategory
        }
    }

    /// Authentic view modes offered by this Windows edition's Control Panel UI.
    pub const fn supported_view_modes(self) -> &'static [ControlPanelViewMode] {
        if self.is_classic() {
            &Self::CLASSIC_VIEW_MODES
        } else if self.is_xp() {
            &Self::XP_VIEW_MODES
        } else {
            &Self::MODERN_VIEW_MODES
        }
    }

    /// Returns true when `mode` is natively offered by this edition's Control Panel.
    pub fn supports_view_mode(self, mode: ControlPanelViewMode) -> bool {
        self.supported_view_modes().contains(&mode)
    }
}

/// Authentic Windows Control Panel view modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelViewMode {
    ClassicIcons,
    ClassicDetails,
    XpCategory,
    ModernCategory,
    ModernLargeIcons,
    ModernSmallIcons,
}

impl ControlPanelViewMode {
    /// Human-readable label shown in the Control Panel View menu or dropdown.
    pub const fn label(self) -> &'static str {
        match self {
            Self::ClassicIcons => "Large Icons",
            Self::ClassicDetails => "Details",
            Self::XpCategory => "Category View",
            Self::ModernCategory => "Category",
            Self::ModernLargeIcons => "Large icons",
            Self::ModernSmallIcons => "Small icons",
        }
    }

    pub const fn is_category(self) -> bool {
        matches!(self, Self::XpCategory | Self::ModernCategory)
    }

    pub const fn is_single_click_open(self) -> bool {
        !matches!(self, Self::ClassicIcons | Self::ClassicDetails)
    }
}

/// Authentic launch destination for a Control Panel applet or external task link.
///
/// Distinguishes dedicated ported Windows Control Panel dialogs and subsystems
/// (such as Display Properties for `desk.cpl` and Help & Support for help links)
/// from general `RecompAppId` launches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelLaunchTarget {
    /// Display Properties / Personalization (`desk.cpl`, `themes.cpl`, `colorcpl.exe`).
    DisplayProperties,
    /// Windows Help and Support (`HelpPane.exe` / `ported::help_support`).
    HelpAndSupport,
    /// System Properties (`sysdm.cpl`).
    SystemProperties,
    /// Date and Time Properties (`timedate.cpl`).
    DateTimeProperties,
    /// Taskbar and Start Menu Properties (`taskbar`).
    TaskbarProperties,
    /// User Accounts (`nusrmgr.cpl`).
    UserAccounts,
    /// Windows Update (`wuaucpl.cpl`).
    WindowsUpdate,
    /// Backing PE-reassembled application (`RecompAppId`).
    RecompApp(RecompAppId),
}

impl ControlPanelLaunchTarget {
    /// Returns the fallback [`RecompAppId`] when a host only dispatches `RecompAppId` values.
    pub const fn fallback_recomp_app_id(self) -> RecompAppId {
        match self {
            Self::DisplayProperties
            | Self::HelpAndSupport
            | Self::TaskbarProperties
            | Self::UserAccounts
            | Self::WindowsUpdate => RecompAppId::Settings,
            Self::SystemProperties => RecompAppId::DxDiag,
            Self::DateTimeProperties => RecompAppId::IntlCpl,
            Self::RecompApp(id) => id,
        }
    }
}

/// Resolve the authentic [`ControlPanelLaunchTarget`] for a Control Panel `.cpl` file and applet ID.
pub fn applet_launch_target(cpl_file: &str, applet_id: &str) -> ControlPanelLaunchTarget {
    let cpl = cpl_file.trim().to_ascii_lowercase();
    let id = applet_id.trim().to_ascii_lowercase();

    match cpl.as_str() {
        "desk.cpl" | "themes.cpl" | "colorcpl.exe" => {
            return ControlPanelLaunchTarget::DisplayProperties;
        }
        "timedate.cpl" => return ControlPanelLaunchTarget::DateTimeProperties,
        "sysdm.cpl" => return ControlPanelLaunchTarget::SystemProperties,
        "taskbar" => return ControlPanelLaunchTarget::TaskbarProperties,
        "nusrmgr.cpl" => return ControlPanelLaunchTarget::UserAccounts,
        "wuaucpl.cpl" => return ControlPanelLaunchTarget::WindowsUpdate,
        "help" | "helppane.exe" | "helpctr.exe" => {
            return ControlPanelLaunchTarget::HelpAndSupport;
        }
        _ => {}
    }

    match id.as_str() {
        "desk" | "themes" | "display" | "personalize" | "color" => {
            ControlPanelLaunchTarget::DisplayProperties
        }
        "help" | "help_support" => ControlPanelLaunchTarget::HelpAndSupport,
        "timedate" => ControlPanelLaunchTarget::DateTimeProperties,
        "sysdm" => ControlPanelLaunchTarget::SystemProperties,
        "taskbar" => ControlPanelLaunchTarget::TaskbarProperties,
        "passwords" | "users" | "nusrmgr" => ControlPanelLaunchTarget::UserAccounts,
        "wuaucpl" | "update" | "windows_update" => ControlPanelLaunchTarget::WindowsUpdate,
        _ => ControlPanelLaunchTarget::RecompApp(recomp_app_id_for_applet(cpl_file, applet_id)),
    }
}

/// Resolve the real PE-reassembled [`RecompAppId`] for a Control Panel `.cpl` file and applet ID.
///
/// Maps every official Control Panel applet across Windows 95 through Windows 11
/// (`appwiz`, `main`, `ncpa`, `intl`, `powercfg`, `firewall`, `sysdm`, `timedate`, and more)
/// to its backing reassembled application.
pub fn recomp_app_id_for_applet(cpl_file: &str, applet_id: &str) -> RecompAppId {
    let cpl = cpl_file.trim().to_ascii_lowercase();
    let id = applet_id.trim().to_ascii_lowercase();

    match cpl.as_str() {
        "appwiz.cpl" => return RecompAppId::AppWizCpl,
        "main.cpl" => return RecompAppId::MainCpl,
        "ncpa.cpl" | "netcpl.cpl" | "telephon.cpl" => return RecompAppId::NcpaCpl,
        "intl.cpl" | "timedate.cpl" => return RecompAppId::IntlCpl,
        "powercfg.cpl" => return RecompAppId::PowerCfg,
        "firewall.cpl" | "wscui.cpl" => return RecompAppId::FirewallCpl,
        "sysdm.cpl" | "hdwwiz.cpl" | "ports.cpl" | "joy.cpl" => return RecompAppId::DxDiag,
        "mmsys.cpl" => return RecompAppId::SndVol32,
        "access.cpl" => return RecompAppId::Osk,
        "inetcpl.cpl" => return RecompAppId::Edge,
        "srvmgr.cpl" | "services.msc" | "admin" => return RecompAppId::ServicesMsc,
        "eventvwr.msc" => return RecompAppId::EventVwr,
        "diskmgmt.msc" => return RecompAppId::DiskMgmt,
        "msconfig.exe" => return RecompAppId::MsConfig,
        "regedit.exe" => return RecompAppId::RegEdit,
        "taskmgr.exe" => return RecompAppId::TaskManager,
        "charmap.exe" => return RecompAppId::CharMap,
        "folder" => return RecompAppId::WinFile,
        "console.cpl" => return RecompAppId::CmdPrompt,
        "desk.cpl" | "themes.cpl" | "colorcpl.exe" | "taskbar" | "nusrmgr.cpl" | "wuaucpl.cpl" => {
            return RecompAppId::Settings;
        }
        _ => {}
    }

    match id.as_str() {
        "appwiz" | "default" => RecompAppId::AppWizCpl,
        "main" | "mouse" | "keyboard" | "printers" | "fonts" => RecompAppId::MainCpl,
        "ncpa" | "modems" | "telephon" => RecompAppId::NcpaCpl,
        "intl" | "timedate" => RecompAppId::IntlCpl,
        "powercfg" => RecompAppId::PowerCfg,
        "firewall" | "wscui" => RecompAppId::FirewallCpl,
        "sysdm" | "hdwwiz" | "devmgr" | "devices" | "ports" | "joy" => RecompAppId::DxDiag,
        "mmsys" | "sounds" => RecompAppId::SndVol32,
        "access" => RecompAppId::Osk,
        "inetcpl" => RecompAppId::Edge,
        "services" | "admin" => RecompAppId::ServicesMsc,
        "eventvwr" => RecompAppId::EventVwr,
        "diskmgmt" => RecompAppId::DiskMgmt,
        "msconfig" => RecompAppId::MsConfig,
        "regedit" => RecompAppId::RegEdit,
        "taskmgr" => RecompAppId::TaskManager,
        "charmap" => RecompAppId::CharMap,
        "folder" => RecompAppId::WinFile,
        "console" => RecompAppId::CmdPrompt,
        _ => RecompAppId::Settings,
    }
}

/// Structured `Shell32::Control_RunDLLW` / `CPlApplet` invocation payload.
///
/// PORT-REF: control.exe:shell32/control1.c:Control_RunDLLW
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlRunDllInvocation {
    pub cpl_file: &'static str,
    pub applet_id: &'static str,
    pub title: &'static str,
    pub command_line: String,
    pub cpl_message: &'static str,
}

/// Normalize a Control Panel target token into a canonical Windows `.cpl` filename.
pub fn canonical_cpl_file(cpl_file: &str, applet_id: &str) -> &'static str {
    let cpl = cpl_file.trim().to_ascii_lowercase();
    let id = applet_id.trim().to_ascii_lowercase();
    match cpl.as_str() {
        "sysdm.cpl" | "hdwwiz.cpl" | "ports.cpl" | "joy.cpl" => "sysdm.cpl",
        "ncpa.cpl" | "netcpl.cpl" | "telephon.cpl" => "ncpa.cpl",
        "mmsys.cpl" => "mmsys.cpl",
        "appwiz.cpl" => "appwiz.cpl",
        "nusrmgr.cpl" => "nusrmgr.cpl",
        "desk.cpl" | "themes.cpl" | "colorcpl.exe" | "taskbar" => "desk.cpl",
        "timedate.cpl" => "timedate.cpl",
        "access.cpl" => "access.cpl",
        "powercfg.cpl" => "powercfg.cpl",
        "firewall.cpl" | "wscui.cpl" => "firewall.cpl",
        "intl.cpl" => "intl.cpl",
        "main.cpl" => "main.cpl",
        "inetcpl.cpl" => "inetcpl.cpl",
        "wuaucpl.cpl" => "wuaucpl.cpl",
        "admin" | "srvmgr.cpl" | "services.msc" => "sysdm.cpl",
        _ => match id.as_str() {
            "sysdm" | "devmgr" | "admin" => "sysdm.cpl",
            "ncpa" | "network" => "ncpa.cpl",
            "mmsys" | "sounds" => "mmsys.cpl",
            "appwiz" => "appwiz.cpl",
            "nusrmgr" | "users" | "passwords" => "nusrmgr.cpl",
            "desk" | "themes" | "taskbar" => "desk.cpl",
            "timedate" => "timedate.cpl",
            "access" => "access.cpl",
            "powercfg" => "powercfg.cpl",
            "firewall" | "wscui" => "firewall.cpl",
            "intl" => "intl.cpl",
            "main" | "mouse" | "keyboard" | "printers" | "fonts" => "main.cpl",
            "inetcpl" => "inetcpl.cpl",
            "wuaucpl" => "wuaucpl.cpl",
            _ => "sysdm.cpl",
        },
    }
}

/// Action returned by `ControlPanelState::handle_click` and `handle_double_click`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlPanelAction {
    None,
    OpenCpl {
        cpl_file: &'static str,
        applet_id: &'static str,
        title: &'static str,
        task_args: Option<&'static str>,
    },
    SwitchView(ControlPanelViewMode),
    EnterCategory(usize),
    BackToHome,
    OpenExternal(&'static str),
}

impl ControlPanelAction {
    /// Returns the authentic [`ControlPanelLaunchTarget`] for this action, if any.
    pub fn launch_target(&self) -> Option<ControlPanelLaunchTarget> {
        match self {
            Self::OpenCpl {
                cpl_file,
                applet_id,
                ..
            } => Some(applet_launch_target(cpl_file, applet_id)),
            Self::OpenExternal(label) => {
                let lower = label.to_ascii_lowercase();
                if lower.contains("help") {
                    Some(ControlPanelLaunchTarget::HelpAndSupport)
                } else if lower.contains("update") {
                    Some(ControlPanelLaunchTarget::WindowsUpdate)
                } else if lower.contains("display")
                    || lower.contains("theme")
                    || lower.contains("personaliz")
                {
                    Some(ControlPanelLaunchTarget::DisplayProperties)
                } else if lower.contains("printer") {
                    Some(ControlPanelLaunchTarget::RecompApp(RecompAppId::MainCpl))
                } else if lower.contains("computer")
                    || lower.contains("network")
                    || lower.contains("document")
                {
                    Some(ControlPanelLaunchTarget::RecompApp(RecompAppId::WinFile))
                } else {
                    Some(ControlPanelLaunchTarget::RecompApp(RecompAppId::Settings))
                }
            }
            Self::None | Self::SwitchView(_) | Self::EnterCategory(_) | Self::BackToHome => None,
        }
    }

    /// Returns the real PE-reassembled [`RecompAppId`] to launch for this action, if any.
    pub fn recomp_app_id(&self) -> Option<RecompAppId> {
        match self {
            Self::OpenCpl {
                cpl_file,
                applet_id,
                ..
            } => Some(recomp_app_id_for_applet(cpl_file, applet_id)),
            Self::OpenExternal(_) => self.launch_target().map(ControlPanelLaunchTarget::fallback_recomp_app_id),
            Self::None | Self::SwitchView(_) | Self::EnterCategory(_) | Self::BackToHome => None,
        }
    }

    /// Returns the `Shell32::Control_RunDLLW` / `CPlApplet` invocation for this action, if any.
    pub fn control_run_dll_invocation(&self) -> Option<ControlRunDllInvocation> {
        match self {
            Self::OpenCpl {
                cpl_file,
                applet_id,
                title,
                task_args,
            } => {
                let canonical = canonical_cpl_file(cpl_file, applet_id);
                let arg_str = task_args.unwrap_or(canonical);
                Some(ControlRunDllInvocation {
                    cpl_file: canonical,
                    applet_id,
                    title,
                    command_line: format!("rundll32.exe shell32.dll,Control_RunDLL {arg_str}"),
                    cpl_message: "CPL_DBLCLK",
                })
            }
            Self::OpenExternal(label) => {
                let lower = label.to_ascii_lowercase();
                let (cpl_file, applet_id) = if lower.contains("update") {
                    ("wuaucpl.cpl", "wuaucpl")
                } else if lower.contains("display")
                    || lower.contains("theme")
                    || lower.contains("personaliz")
                {
                    ("desk.cpl", "desk")
                } else if lower.contains("printer") {
                    ("main.cpl", "printers")
                } else if lower.contains("network") {
                    ("ncpa.cpl", "ncpa")
                } else {
                    ("sysdm.cpl", "sysdm")
                };
                Some(ControlRunDllInvocation {
                    cpl_file,
                    applet_id,
                    title: label,
                    command_line: format!("rundll32.exe shell32.dll,Control_RunDLL {cpl_file}"),
                    cpl_message: "CPL_DBLCLK",
                })
            }
            Self::None | Self::SwitchView(_) | Self::EnterCategory(_) | Self::BackToHome => None,
        }
    }
}

/// Interactive Control Panel state machine.
///
/// PORT-REF: control.exe:shell32/cpview.cpp:CCplView
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPanelState {
    pub edition: ControlPanelEdition,
    pub view_mode: ControlPanelViewMode,
    pub active_category: Option<usize>,
    pub search_query: String,
    pub selected_applet: Option<String>,
    pub hovered_hit: Option<HitTarget>,
    pub view_menu_open: bool,
    pub scroll_y: i32,
}

impl ControlPanelState {
    pub fn new(edition: ControlPanelEdition) -> Self {
        Self {
            edition,
            view_mode: edition.default_view_mode(),
            active_category: None,
            search_query: String::new(),
            selected_applet: None,
            hovered_hit: None,
            view_menu_open: false,
            scroll_y: 0,
        }
    }

    pub fn set_edition(&mut self, edition: ControlPanelEdition) {
        self.edition = edition;
        self.view_mode = edition.default_view_mode();
        self.active_category = None;
        self.selected_applet = None;
        self.hovered_hit = None;
        self.view_menu_open = false;
        self.scroll_y = 0;
    }

    pub fn set_view_mode(&mut self, mode: ControlPanelViewMode) {
        self.view_mode = mode;
        self.active_category = None;
        self.hovered_hit = None;
        self.view_menu_open = false;
        self.scroll_y = 0;
    }

    /// Cycle through the authentic view modes for the active Windows edition.
    pub fn cycle_view_mode(&mut self) -> ControlPanelAction {
        let modes = self.edition.supported_view_modes();
        let next = match modes.iter().position(|m| *m == self.view_mode) {
            Some(idx) => modes[(idx + 1) % modes.len()],
            None => modes[0],
        };
        self.set_view_mode(next);
        ControlPanelAction::SwitchView(next)
    }

    pub fn enter_category(&mut self, category_index: usize) {
        let limit = match self.view_mode {
            ControlPanelViewMode::XpCategory => XP_CATEGORIES.len(),
            ControlPanelViewMode::ModernCategory => MODERN_CATEGORIES.len(),
            _ => XP_CATEGORIES.len().max(MODERN_CATEGORIES.len()),
        };
        if category_index < limit {
            self.active_category = Some(category_index);
            self.hovered_hit = None;
            self.view_menu_open = false;
            self.scroll_y = 0;
        }
    }

    pub fn navigate_home(&mut self) {
        self.active_category = None;
        self.hovered_hit = None;
        self.view_menu_open = false;
        self.scroll_y = 0;
    }

    pub fn set_search(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
        self.hovered_hit = None;
        self.scroll_y = 0;
    }

    pub fn select_applet(&mut self, applet_id: Option<&str>) {
        self.selected_applet = applet_id.map(|s| s.to_string());
    }

    pub fn layout(&self, viewport: Rect) -> ControlPanelLayout {
        compute_layout(self, viewport)
    }

    pub fn hit_test(&self, viewport: Rect, x: i32, y: i32) -> Option<HitTarget> {
        self.layout(viewport).hit_test(x, y)
    }

    /// Update hover state from pointer movement at `(x, y)` in client coordinates.
    pub fn handle_mouse_move(&mut self, viewport: Rect, x: i32, y: i32) -> Option<HitTarget> {
        let hit = self.hit_test(viewport, x, y);
        self.hovered_hit = hit.clone();
        hit
    }

    /// Clear any active hover highlight when the pointer leaves the Control Panel client area.
    pub fn clear_hover(&mut self) {
        self.hovered_hit = None;
    }

    /// Maximum vertical scroll offset for the active layout and viewport.
    pub fn max_scroll(&self, viewport: Rect) -> i32 {
        let layout = self.layout(viewport);
        (layout.content_height - viewport.h).max(0)
    }

    /// Apply a vertical scroll delta in pixels, clamped to the active layout's scrollable range.
    pub fn handle_scroll(&mut self, viewport: Rect, delta_y: i32) -> i32 {
        let max = self.max_scroll(viewport);
        self.scroll_y = (self.scroll_y + delta_y).clamp(0, max);
        self.scroll_y
    }

    /// Process a single primary click at `(x, y)`.
    ///
    /// Classic `SysListView32` selects an applet on single click and opens it on
    /// double click; XP/Modern category links, tasks, and Modern icon items open
    /// on single click.
    pub fn handle_click(&mut self, viewport: Rect, x: i32, y: i32) -> ControlPanelAction {
        let hit = self.hit_test(viewport, x, y);
        match hit {
            Some(HitTarget::ToggleViewDropdown) => {
                self.view_menu_open = !self.view_menu_open;
                ControlPanelAction::None
            }
            Some(HitTarget::SwitchView(mode)) => {
                self.set_view_mode(mode);
                ControlPanelAction::SwitchView(mode)
            }
            Some(HitTarget::Category(idx)) => {
                self.enter_category(idx);
                ControlPanelAction::EnterCategory(idx)
            }
            Some(HitTarget::BackToHome) => {
                self.navigate_home();
                ControlPanelAction::BackToHome
            }
            Some(HitTarget::CategoryTask {
                cpl_file,
                applet_id,
                title,
                task_args,
            }) => {
                self.view_menu_open = false;
                self.selected_applet = Some(applet_id.to_string());
                ControlPanelAction::OpenCpl {
                    cpl_file,
                    applet_id,
                    title,
                    task_args,
                }
            }
            Some(HitTarget::ExternalLink(label)) => {
                self.view_menu_open = false;
                ControlPanelAction::OpenExternal(label)
            }
            Some(HitTarget::Applet {
                applet_id,
                cpl_file,
                title,
            }) => {
                self.view_menu_open = false;
                self.selected_applet = Some(applet_id.to_string());
                match self.view_mode {
                    ControlPanelViewMode::ClassicIcons | ControlPanelViewMode::ClassicDetails => {
                        ControlPanelAction::None
                    }
                    _ => ControlPanelAction::OpenCpl {
                        cpl_file,
                        applet_id,
                        title,
                        task_args: None,
                    },
                }
            }
            None => {
                self.view_menu_open = false;
                self.selected_applet = None;
                ControlPanelAction::None
            }
        }
    }

    /// Process a primary click and resolve its backing [`RecompAppId`], if an applet launched.
    pub fn handle_click_with_app(
        &mut self,
        viewport: Rect,
        x: i32,
        y: i32,
    ) -> (ControlPanelAction, Option<RecompAppId>) {
        let action = self.handle_click(viewport, x, y);
        let app_id = action.recomp_app_id();
        (action, app_id)
    }

    /// Process a double click at `(x, y)` (launches `.cpl` in Classic icon/details views).
    pub fn handle_double_click(&mut self, viewport: Rect, x: i32, y: i32) -> ControlPanelAction {
        let hit = self.hit_test(viewport, x, y);
        if let Some(HitTarget::Applet {
            applet_id,
            cpl_file,
            title,
        }) = hit
        {
            self.view_menu_open = false;
            self.selected_applet = Some(applet_id.to_string());
            return ControlPanelAction::OpenCpl {
                cpl_file,
                applet_id,
                title,
                task_args: None,
            };
        }
        self.handle_click(viewport, x, y)
    }

    /// Process a double click and resolve its backing [`RecompAppId`], if an applet launched.
    pub fn handle_double_click_with_app(
        &mut self,
        viewport: Rect,
        x: i32,
        y: i32,
    ) -> (ControlPanelAction, Option<RecompAppId>) {
        let action = self.handle_double_click(viewport, x, y);
        let app_id = action.recomp_app_id();
        (action, app_id)
    }

    /// Open an applet from the current edition's catalog by `id` or `.cpl` filename.
    pub fn open_applet(&mut self, id_or_cpl: &str) -> Option<(ControlPanelAction, RecompAppId)> {
        let needle = id_or_cpl.trim().to_ascii_lowercase();
        let spec = applets_for_edition(self.edition).iter().find(|a| {
            a.id.eq_ignore_ascii_case(&needle) || a.cpl_file.eq_ignore_ascii_case(&needle)
        })?;
        self.view_menu_open = false;
        self.selected_applet = Some(spec.id.to_string());
        let action = ControlPanelAction::OpenCpl {
            cpl_file: spec.cpl_file,
            applet_id: spec.id,
            title: spec.name,
            task_args: None,
        };
        let app_id = recomp_app_id_for_applet(spec.cpl_file, spec.id);
        Some((action, app_id))
    }

    /// Resolve the primary `Control_RunDLLW` `.cpl` invocation for a category header index.
    pub fn category_primary_cpl(&self, category_index: usize) -> Option<ControlRunDllInvocation> {
        if self.edition.is_xp() {
            let cat = XP_CATEGORIES.get(category_index)?;
            let task = cat.tasks.first()?;
            let cpl_file = canonical_cpl_file(task.cpl_file, task.applet_id);
            Some(ControlRunDllInvocation {
                cpl_file,
                applet_id: task.applet_id,
                title: cat.title,
                command_line: format!(
                    "rundll32.exe shell32.dll,Control_RunDLL {}",
                    task.task_args.unwrap_or(cpl_file)
                ),
                cpl_message: "CPL_DBLCLK",
            })
        } else {
            let cat = MODERN_CATEGORIES.get(category_index)?;
            let task = cat.tasks.first()?;
            let cpl_file = canonical_cpl_file(task.cpl_file, task.applet_id);
            Some(ControlRunDllInvocation {
                cpl_file,
                applet_id: task.applet_id,
                title: cat.title,
                command_line: format!(
                    "rundll32.exe shell32.dll,Control_RunDLL {}",
                    task.task_args.unwrap_or(cpl_file)
                ),
                cpl_message: "CPL_DBLCLK",
            })
        }
    }

    /// Dispatch a `Shell32::Control_RunDLLW` command line (e.g. `sysdm.cpl`, `desk.cpl,@0,0`).
    ///
    /// PORT-REF: control.exe:shell32/control1.c:Control_RunDLLW
    pub fn dispatch_control_run_dll(&mut self, command_line: &str) -> Option<ControlPanelAction> {
        let trimmed = command_line.trim();
        if trimmed.is_empty() {
            return None;
        }
        // Extract the `.cpl` token from forms like `sysdm.cpl`, `desk.cpl,@0,0`,
        // `control.exe ncpa.cpl`, or `rundll32.exe shell32.dll,Control_RunDLL appwiz.cpl`.
        let token = trimmed
            .split_whitespace()
            .rev()
            .find(|part| part.to_ascii_lowercase().contains(".cpl"))
            .unwrap_or(trimmed);
        let cpl_name = token.split(',').next().unwrap_or(token).trim();
        let needle = cpl_name.to_ascii_lowercase();
        if let Some(spec) = applets_for_edition(self.edition)
            .iter()
            .find(|a| a.cpl_file.eq_ignore_ascii_case(&needle))
        {
            self.view_menu_open = false;
            self.selected_applet = Some(spec.id.to_string());
            return Some(ControlPanelAction::OpenCpl {
                cpl_file: spec.cpl_file,
                applet_id: spec.id,
                title: spec.name,
                task_args: None,
            });
        }
        // Fallback across all canonical modern/XP category tasks if the edition catalog uses an alias.
        for cat in MODERN_CATEGORIES {
            if let Some(task) = cat
                .tasks
                .iter()
                .find(|t| t.cpl_file.eq_ignore_ascii_case(&needle))
            {
                self.view_menu_open = false;
                self.selected_applet = Some(task.applet_id.to_string());
                return Some(ControlPanelAction::OpenCpl {
                    cpl_file: task.cpl_file,
                    applet_id: task.applet_id,
                    title: task.title,
                    task_args: task.task_args,
                });
            }
        }
        for cat in XP_CATEGORIES {
            if let Some(task) = cat
                .tasks
                .iter()
                .find(|t| t.cpl_file.eq_ignore_ascii_case(&needle))
            {
                self.view_menu_open = false;
                self.selected_applet = Some(task.applet_id.to_string());
                return Some(ControlPanelAction::OpenCpl {
                    cpl_file: task.cpl_file,
                    applet_id: task.applet_id,
                    title: task.title,
                    task_args: task.task_args,
                });
            }
        }
        None
    }

    /// Process a Win32 virtual-key press (`WM_KEYDOWN`) for keyboard navigation and activation.
    pub fn handle_key_down(&mut self, viewport: Rect, vk: u32) -> ControlPanelAction {
        match vk {
            VK_ESCAPE => {
                if self.view_menu_open {
                    self.view_menu_open = false;
                    ControlPanelAction::None
                } else if self.active_category.is_some() {
                    self.navigate_home();
                    ControlPanelAction::BackToHome
                } else if !self.search_query.is_empty() {
                    self.set_search("");
                    ControlPanelAction::None
                } else {
                    self.selected_applet = None;
                    ControlPanelAction::None
                }
            }
            VK_BACK => {
                if self.active_category.is_some() && self.search_query.is_empty() {
                    self.navigate_home();
                    ControlPanelAction::BackToHome
                } else {
                    ControlPanelAction::None
                }
            }
            VK_F5 => {
                self.view_menu_open = false;
                self.hovered_hit = None;
                ControlPanelAction::None
            }
            VK_PRIOR => {
                let page = (viewport.h - 40).max(40);
                self.handle_scroll(viewport, -page);
                ControlPanelAction::None
            }
            VK_NEXT => {
                let page = (viewport.h - 40).max(40);
                self.handle_scroll(viewport, page);
                ControlPanelAction::None
            }
            VK_RETURN | VK_SPACE => {
                if let Some(sel) = self.selected_applet.clone() {
                    if let Some((action, _)) = self.open_applet(&sel) {
                        return action;
                    }
                }
                ControlPanelAction::None
            }
            VK_LEFT | VK_UP | VK_RIGHT | VK_DOWN | VK_HOME | VK_END => {
                let layout = self.layout(viewport);
                let items = collect_visible_applets(&layout);
                if items.is_empty() {
                    return ControlPanelAction::None;
                }
                let cols = layout.column_count.max(1);
                let cur_idx = self
                    .selected_applet
                    .as_deref()
                    .and_then(|sel| items.iter().position(|it| it.applet_id == sel));
                let next_idx = match (cur_idx, vk) {
                    (_, VK_HOME) => 0,
                    (_, VK_END) => items.len() - 1,
                    (None, _) => 0,
                    (Some(i), VK_RIGHT) => (i + 1).min(items.len() - 1),
                    (Some(i), VK_LEFT) => i.saturating_sub(1),
                    (Some(i), VK_DOWN) => (i + cols).min(items.len() - 1),
                    (Some(i), VK_UP) => i.saturating_sub(cols),
                    (Some(i), _) => i,
                };
                let chosen = &items[next_idx];
                self.selected_applet = Some(chosen.applet_id.to_string());
                self.view_menu_open = false;

                // Keep the newly selected cell visible within the viewport.
                if chosen.rect.y < viewport.y {
                    self.handle_scroll(viewport, chosen.rect.y - viewport.y - 8);
                } else if chosen.rect.bottom() > viewport.bottom() {
                    self.handle_scroll(viewport, chosen.rect.bottom() - viewport.bottom() + 8);
                }
                ControlPanelAction::None
            }
            _ => ControlPanelAction::None,
        }
    }

    pub fn emit_draw_calls(&self, viewport: Rect) -> Vec<DrawCall> {
        let mut calls = emit_draw_calls(self, viewport);
        let layout = self.layout(viewport);

        if let Some(ref hovered) = self.hovered_hit {
            if let Some(rect) = hit_target_rect(&layout, hovered) {
                let (fill, border) = hover_colors_for_edition(self.edition);
                calls.push(DrawCall::FillRect { rect, color: fill });
                calls.push(DrawCall::StrokeRect {
                    rect,
                    color: border,
                    thickness: 1,
                });
            }
        }

        if let Some((track, thumb)) = scrollbar_rects(&layout, viewport, self.scroll_y) {
            let (track_col, thumb_col, border_col) = scrollbar_colors_for_edition(self.edition);
            calls.push(DrawCall::FillRect {
                rect: track,
                color: track_col,
            });
            calls.push(DrawCall::StrokeRect {
                rect: track,
                color: border_col,
                thickness: 1,
            });
            calls.push(DrawCall::FillRect {
                rect: thumb,
                color: thumb_col,
            });
            calls.push(DrawCall::StrokeRect {
                rect: thumb,
                color: border_col,
                thickness: 1,
            });
        }

        calls
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = render_control_panel_rgba32(self, width, height);
        if width == 0 || height == 0 {
            return buf;
        }
        let w = width as usize;
        let h = height as usize;
        let viewport = Rect::new(0, 0, width as i32, height as i32);
        let layout = self.layout(viewport);

        if let Some(ref hovered) = self.hovered_hit {
            if let Some(rect) = hit_target_rect(&layout, hovered) {
                let (fill, border) = hover_colors_for_edition(self.edition);
                blend_rect(&mut buf, w, h, rect, fill);
                stroke_rect_opaque(&mut buf, w, h, rect, border);
            }
        }

        if let Some((track, thumb)) = scrollbar_rects(&layout, viewport, self.scroll_y) {
            let (track_col, thumb_col, border_col) = scrollbar_colors_for_edition(self.edition);
            blend_rect(&mut buf, w, h, track, track_col);
            stroke_rect_opaque(&mut buf, w, h, track, border_col);
            blend_rect(&mut buf, w, h, thumb, thumb_col);
            stroke_rect_opaque(&mut buf, w, h, thumb, border_col);
        }

        buf
    }
}

struct VisibleAppletItem {
    applet_id: &'static str,
    rect: Rect,
}

fn collect_visible_applets(layout: &ControlPanelLayout) -> Vec<VisibleAppletItem> {
    match &layout.body {
        ControlPanelBodyLayout::ClassicIcons { cells, .. } => cells
            .iter()
            .map(|c| VisibleAppletItem {
                applet_id: c.applet_id,
                rect: c.cell_rect,
            })
            .collect(),
        ControlPanelBodyLayout::ClassicDetails { rows, .. } => rows
            .iter()
            .map(|r| VisibleAppletItem {
                applet_id: r.applet_id,
                rect: r.row_rect,
            })
            .collect(),
        ControlPanelBodyLayout::XpCategoryDetail { detail, .. } => detail
            .applets
            .iter()
            .map(|a| VisibleAppletItem {
                applet_id: a.applet_id,
                rect: a.cell_rect,
            })
            .collect(),
        ControlPanelBodyLayout::ModernCategoryDetail { detail, .. } => detail
            .applets
            .iter()
            .map(|a| VisibleAppletItem {
                applet_id: a.applet_id,
                rect: a.cell_rect,
            })
            .collect(),
        ControlPanelBodyLayout::ModernIconGrid { cells, .. } => cells
            .iter()
            .map(|c| VisibleAppletItem {
                applet_id: c.applet_id,
                rect: c.cell_rect,
            })
            .collect(),
        ControlPanelBodyLayout::XpCategoryHome { .. }
        | ControlPanelBodyLayout::ModernCategoryHome { .. } => Vec::new(),
    }
}

fn hit_target_rect(layout: &ControlPanelLayout, target: &HitTarget) -> Option<Rect> {
    match &layout.body {
        ControlPanelBodyLayout::ClassicIcons {
            tasks_pane, cells, ..
        } => {
            if let Some(pane) = tasks_pane {
                if let Some(r) = find_task_pane_target(pane, target) {
                    return Some(r);
                }
            }
            if let HitTarget::Applet { applet_id, .. } = target {
                return cells
                    .iter()
                    .find(|c| c.applet_id == *applet_id)
                    .map(|c| c.cell_rect);
            }
            None
        }
        ControlPanelBodyLayout::ClassicDetails {
            tasks_pane, rows, ..
        } => {
            if let Some(pane) = tasks_pane {
                if let Some(r) = find_task_pane_target(pane, target) {
                    return Some(r);
                }
            }
            if let HitTarget::Applet { applet_id, .. } = target {
                return rows
                    .iter()
                    .find(|r| r.applet_id == *applet_id)
                    .map(|r| r.row_rect);
            }
            None
        }
        ControlPanelBodyLayout::XpCategoryHome {
            tasks_pane,
            categories,
            ..
        } => {
            if let Some(r) = find_task_pane_target(tasks_pane, target) {
                return Some(r);
            }
            if let HitTarget::Category(idx) = target {
                return categories
                    .iter()
                    .find(|c| c.category_index == *idx)
                    .map(|c| c.cell_rect);
            }
            None
        }
        ControlPanelBodyLayout::XpCategoryDetail {
            tasks_pane, detail, ..
        } => {
            if let Some(r) = find_task_pane_target(tasks_pane, target) {
                return Some(r);
            }
            match target {
                HitTarget::CategoryTask {
                    applet_id, title, ..
                } => detail
                    .tasks
                    .iter()
                    .find(|t| t.applet_id == *applet_id && t.title == *title)
                    .map(|t| t.rect),
                HitTarget::Applet { applet_id, .. } => detail
                    .applets
                    .iter()
                    .find(|a| a.applet_id == *applet_id)
                    .map(|a| a.cell_rect),
                _ => None,
            }
        }
        ControlPanelBodyLayout::ModernCategoryHome {
            header, categories, ..
        } => {
            if let Some(r) = find_modern_header_target(header, target) {
                return Some(r);
            }
            match target {
                HitTarget::Category(idx) => categories
                    .iter()
                    .find(|c| c.category_index == *idx)
                    .map(|c| c.cell_rect),
                HitTarget::CategoryTask {
                    applet_id, title, ..
                } => categories
                    .iter()
                    .flat_map(|c| c.tasks.iter())
                    .find(|t| t.applet_id == *applet_id && t.title == *title)
                    .map(|t| t.rect),
                _ => None,
            }
        }
        ControlPanelBodyLayout::ModernCategoryDetail { header, detail, .. } => {
            if let Some(r) = find_modern_header_target(header, target) {
                return Some(r);
            }
            match target {
                HitTarget::CategoryTask {
                    applet_id, title, ..
                } => detail
                    .tasks
                    .iter()
                    .find(|t| t.applet_id == *applet_id && t.title == *title)
                    .map(|t| t.rect),
                HitTarget::Applet { applet_id, .. } => detail
                    .applets
                    .iter()
                    .find(|a| a.applet_id == *applet_id)
                    .map(|a| a.cell_rect),
                _ => None,
            }
        }
        ControlPanelBodyLayout::ModernIconGrid { header, cells, .. } => {
            if let Some(r) = find_modern_header_target(header, target) {
                return Some(r);
            }
            if let HitTarget::Applet { applet_id, .. } = target {
                return cells
                    .iter()
                    .find(|c| c.applet_id == *applet_id)
                    .map(|c| c.cell_rect);
            }
            None
        }
    }
}

fn find_task_pane_target(pane: &XpCommonTasksPane, target: &HitTarget) -> Option<Rect> {
    for card in &pane.cards {
        for link in &card.links {
            if &link.target == target {
                return Some(link.rect);
            }
        }
    }
    None
}

fn find_modern_header_target(header: &ModernHeaderLayout, target: &HitTarget) -> Option<Rect> {
    match target {
        HitTarget::ToggleViewDropdown => Some(header.view_by_button_rect),
        HitTarget::BackToHome => header.back_link_rect,
        HitTarget::SwitchView(mode) => header
            .view_menu_options
            .iter()
            .find(|o| o.mode == *mode)
            .map(|o| o.rect),
        _ => None,
    }
}

fn hover_colors_for_edition(edition: ControlPanelEdition) -> (Rgba, Rgba) {
    if edition.is_modern() {
        (Rgba::new(0xE5, 0xF3, 0xFF, 0x70), Rgba::rgb(0x99, 0xD1, 0xFF))
    } else if edition.is_xp() {
        (Rgba::new(0xC1, 0xD2, 0xEE, 0x68), Rgba::rgb(0x31, 0x6A, 0xC5))
    } else {
        (Rgba::new(0x0A, 0x24, 0x6A, 0x30), Rgba::rgb(0x0A, 0x24, 0x6A))
    }
}

fn scrollbar_colors_for_edition(edition: ControlPanelEdition) -> (Rgba, Rgba, Rgba) {
    if edition.is_modern() {
        (
            Rgba::rgb(0xF0, 0xF0, 0xF0),
            Rgba::rgb(0xCD, 0xCD, 0xCD),
            Rgba::rgb(0xB8, 0xB8, 0xB8),
        )
    } else if edition.is_xp() {
        (
            Rgba::rgb(0xEC, 0xE9, 0xD8),
            Rgba::rgb(0xC6, 0xD7, 0xF4),
            Rgba::rgb(0x7F, 0x9D, 0xB9),
        )
    } else {
        (
            Rgba::rgb(0xE0, 0xE0, 0xE0),
            Rgba::rgb(0xC0, 0xC0, 0xC0),
            Rgba::rgb(0x80, 0x80, 0x80),
        )
    }
}

fn scrollbar_rects(
    layout: &ControlPanelLayout,
    viewport: Rect,
    scroll_y: i32,
) -> Option<(Rect, Rect)> {
    if layout.content_height <= viewport.h || viewport.w < SCROLLBAR_WIDTH * 2 || viewport.h < 40 {
        return None;
    }
    let track = Rect::new(
        viewport.right() - SCROLLBAR_WIDTH,
        viewport.y,
        SCROLLBAR_WIDTH,
        viewport.h,
    );
    let max_scroll = (layout.content_height - viewport.h).max(1);
    let clamped_scroll = scroll_y.clamp(0, max_scroll);
    let thumb_h = ((viewport.h as i64 * viewport.h as i64) / layout.content_height as i64)
        .clamp(24, (viewport.h - 4).max(24) as i64) as i32;
    let travel = (viewport.h - thumb_h).max(0);
    let thumb_y =
        viewport.y + ((clamped_scroll as i64 * travel as i64) / max_scroll as i64) as i32;
    let thumb = Rect::new(track.x + 1, thumb_y, track.w - 2, thumb_h);
    Some((track, thumb))
}

fn blend_rect(buf: &mut [u8], w: usize, h: usize, rect: Rect, color: Rgba) {
    if rect.is_empty() || color.a == 0 {
        return;
    }
    let x0 = rect.x.max(0).min(w as i32) as usize;
    let y0 = rect.y.max(0).min(h as i32) as usize;
    let x1 = rect.right().max(0).min(w as i32) as usize;
    let y1 = rect.bottom().max(0).min(h as i32) as usize;
    let alpha = color.a as u32;
    let inv = 255 - alpha;
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let idx = row + px * 4;
            if alpha == 255 {
                buf[idx] = color.r;
                buf[idx + 1] = color.g;
                buf[idx + 2] = color.b;
                buf[idx + 3] = 255;
            } else {
                buf[idx] = ((color.r as u32 * alpha + buf[idx] as u32 * inv) / 255) as u8;
                buf[idx + 1] = ((color.g as u32 * alpha + buf[idx + 1] as u32 * inv) / 255) as u8;
                buf[idx + 2] = ((color.b as u32 * alpha + buf[idx + 2] as u32 * inv) / 255) as u8;
                buf[idx + 3] = 255;
            }
        }
    }
}

fn stroke_rect_opaque(buf: &mut [u8], w: usize, h: usize, rect: Rect, color: Rgba) {
    if rect.is_empty() {
        return;
    }
    let opaque = Rgba::rgb(color.r, color.g, color.b);
    blend_rect(buf, w, h, Rect::new(rect.x, rect.y, rect.w, 1), opaque);
    blend_rect(
        buf,
        w,
        h,
        Rect::new(rect.x, rect.bottom() - 1, rect.w, 1),
        opaque,
    );
    blend_rect(buf, w, h, Rect::new(rect.x, rect.y, 1, rect.h), opaque);
    blend_rect(
        buf,
        w,
        h,
        Rect::new(rect.right() - 1, rect.y, 1, rect.h),
        opaque,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    const VP_800X600: Rect = Rect::new(0, 0, 800, 600);

    fn assert_no_overlaps(rects: &[Rect], label: &str) {
        for i in 0..rects.len() {
            for j in (i + 1)..rects.len() {
                assert!(
                    !rects[i].intersects(rects[j]),
                    "{}: cell {} ({:?}) overlaps cell {} ({:?})",
                    label,
                    i,
                    rects[i],
                    j,
                    rects[j]
                );
            }
        }
    }

    #[test]
    fn classic_editions_render_multi_column_75x75_grid_without_overlaps_or_descriptions() {
        for edition in [
            ControlPanelEdition::Win95,
            ControlPanelEdition::Win98,
            ControlPanelEdition::WinMe,
            ControlPanelEdition::WinNt4,
            ControlPanelEdition::Win2000,
        ] {
            let state = ControlPanelState::new(edition);
            assert_eq!(state.view_mode, ControlPanelViewMode::ClassicIcons);
            let layout = state.layout(VP_800X600);
            assert!(
                layout.column_count >= 6,
                "{:?} should have >= 6 columns on 800x600, got {}",
                edition,
                layout.column_count
            );

            let rects = layout.primary_cell_rects();
            assert!(!rects.is_empty());
            assert_no_overlaps(&rects, edition.icon_folder());

            if let ControlPanelBodyLayout::ClassicIcons { cells, .. } = &layout.body {
                let mut distinct_x: Vec<i32> = cells.iter().map(|c| c.cell_rect.x).collect();
                distinct_x.sort();
                distinct_x.dedup();
                assert!(distinct_x.len() >= 2, "{:?} must span >= 2 X columns", edition);

                for cell in cells {
                    assert_eq!(cell.cell_rect.w, CLASSIC_CELL_W);
                    assert_eq!(cell.cell_rect.h, CLASSIC_CELL_H);
                    assert_eq!(cell.icon_rect.w, 32);
                    assert_eq!(cell.icon_rect.h, 32);
                    // Icon labels must NEVER cram descriptions/comments into the label.
                    assert!(
                        !cell.label.contains('.'),
                        "classic icon label should be official name only, got {:?}",
                        cell.label
                    );
                }
            } else {
                panic!("expected ClassicIcons body for {:?}", edition);
            }
        }
    }

    #[test]
    fn classic_details_view_has_name_and_comments_columns() {
        let mut state = ControlPanelState::new(ControlPanelEdition::Win2000);
        state.set_view_mode(ControlPanelViewMode::ClassicDetails);
        let layout = state.layout(VP_800X600);
        assert_eq!(layout.column_count, 2);

        if let ControlPanelBodyLayout::ClassicDetails { columns, rows, .. } = &layout.body {
            assert_eq!(columns.len(), 2);
            assert_eq!(columns[0].title, "Name");
            assert_eq!(columns[1].title, "Comments");
            assert!(!rows.is_empty());
            assert_no_overlaps(&layout.primary_cell_rects(), "classic_details");
        } else {
            panic!("expected ClassicDetails body");
        }
    }

    #[test]
    fn xp_category_view_has_10_categories_2_columns_and_switches_to_classic() {
        let mut state = ControlPanelState::new(ControlPanelEdition::WinXp);
        assert_eq!(state.view_mode, ControlPanelViewMode::XpCategory);
        let layout = state.layout(VP_800X600);
        assert_eq!(layout.column_count, 2);

        let (switch_pt, first_cat_pt) = match &layout.body {
            ControlPanelBodyLayout::XpCategoryHome {
                tasks_pane,
                directive_text,
                categories,
                ..
            } => {
                assert_eq!(*directive_text, "Pick a category");
                assert_eq!(categories.len(), 10);
                assert_no_overlaps(&layout.primary_cell_rects(), "xp_categories");

                let col0_x = categories[0].cell_rect.x;
                let col1_x = categories[1].cell_rect.x;
                assert!(col1_x > col0_x, "XP categories must lay out in 2 columns");
                assert_eq!(categories[0].icon_rect.w, 48);
                assert_eq!(categories[0].icon_rect.h, 48);

                let switch_link = &tasks_pane.cards[0].links[0];
                assert_eq!(switch_link.label, "Switch to Classic View");
                let sx = switch_link.rect.x + 4;
                let sy = switch_link.rect.y + 4;
                let cx = categories[0].cell_rect.x + 10;
                let cy = categories[0].cell_rect.y + 10;
                ((sx, sy), (cx, cy))
            }
            _ => panic!("expected XpCategoryHome"),
        };

        // Drill into Appearance and Themes.
        let action = state.handle_click(VP_800X600, first_cat_pt.0, first_cat_pt.1);
        assert_eq!(action, ControlPanelAction::EnterCategory(0));
        let detail_layout = state.layout(VP_800X600);
        assert_eq!(detail_layout.column_count, 2);
        if let ControlPanelBodyLayout::XpCategoryDetail { detail, .. } = &detail_layout.body {
            assert_eq!(detail.banner_title, "Appearance and Themes");
            assert_eq!(detail.tasks_header_text, "Pick a task...");
            assert_eq!(detail.applets_header_text, "or pick a Control Panel icon");
            assert!(!detail.tasks.is_empty());
            assert!(!detail.applets.is_empty());
            assert_no_overlaps(&detail_layout.primary_cell_rects(), "xp_detail_applets");
        } else {
            panic!("expected XpCategoryDetail");
        }

        // Go home and switch to Classic View.
        state.navigate_home();
        let sw_action = state.handle_click(VP_800X600, switch_pt.0, switch_pt.1);
        assert_eq!(
            sw_action,
            ControlPanelAction::SwitchView(ControlPanelViewMode::ClassicIcons)
        );
        let classic_layout = state.layout(VP_800X600);
        assert!(classic_layout.column_count >= 5);
        assert_no_overlaps(&classic_layout.primary_cell_rects(), "xp_classic_grid");
    }

    #[test]
    fn modern_control_panel_supports_category_large_and_small_multi_column_views() {
        for edition in [
            ControlPanelEdition::Win7,
            ControlPanelEdition::Win81,
            ControlPanelEdition::Win10,
            ControlPanelEdition::Win11,
        ] {
            let mut state = ControlPanelState::new(edition);
            assert_eq!(state.view_mode, ControlPanelViewMode::ModernCategory);

            let cat_layout = state.layout(VP_800X600);
            assert_eq!(cat_layout.column_count, 2);
            let btn_pt = match &cat_layout.body {
                ControlPanelBodyLayout::ModernCategoryHome {
                    header, categories, ..
                } => {
                    assert_eq!(header.title_text, "Adjust your computer's settings");
                    assert_eq!(header.view_by_current_label, "Category");
                    assert_eq!(categories.len(), 8);
                    assert_no_overlaps(&cat_layout.primary_cell_rects(), edition.icon_folder());
                    assert!(categories[1].cell_rect.x > categories[0].cell_rect.x);
                    (
                        header.view_by_button_rect.x + 8,
                        header.view_by_button_rect.y + 8,
                    )
                }
                _ => panic!("expected ModernCategoryHome"),
            };

            // Open "View by:" dropdown and switch to Large icons.
            state.handle_click(VP_800X600, btn_pt.0, btn_pt.1);
            assert!(state.view_menu_open);
            let menu_layout = state.layout(VP_800X600);
            let large_pt = match &menu_layout.body {
                ControlPanelBodyLayout::ModernCategoryHome { header, .. } => {
                    let opt = &header.view_menu_options[1];
                    assert_eq!(opt.label, "Large icons");
                    (opt.rect.x + 8, opt.rect.y + 8)
                }
                _ => panic!("expected ModernCategoryHome with open menu"),
            };

            let act = state.handle_click(VP_800X600, large_pt.0, large_pt.1);
            assert_eq!(
                act,
                ControlPanelAction::SwitchView(ControlPanelViewMode::ModernLargeIcons)
            );
            let large_layout = state.layout(VP_800X600);
            assert!(large_layout.column_count >= 3);
            assert_no_overlaps(&large_layout.primary_cell_rects(), "modern_large_icons");

            // Switch to Small icons.
            state.set_view_mode(ControlPanelViewMode::ModernSmallIcons);
            let small_layout = state.layout(VP_800X600);
            assert!(small_layout.column_count >= 3);
            assert_no_overlaps(&small_layout.primary_cell_rects(), "modern_small_icons");
        }
    }

    #[test]
    fn click_to_open_cpl_and_search_filter_work() {
        let mut state = ControlPanelState::new(ControlPanelEdition::Win98);
        let layout = state.layout(VP_800X600);
        let first_cell = match &layout.body {
            ControlPanelBodyLayout::ClassicIcons { cells, .. } => cells[0].clone(),
            _ => panic!("expected ClassicIcons"),
        };
        let cx = first_cell.cell_rect.x + 10;
        let cy = first_cell.cell_rect.y + 10;

        // Single click selects; double click launches .cpl.
        assert_eq!(state.handle_click(VP_800X600, cx, cy), ControlPanelAction::None);
        assert_eq!(
            state.selected_applet.as_deref(),
            Some(first_cell.applet_id)
        );
        assert_eq!(
            state.handle_double_click(VP_800X600, cx, cy),
            ControlPanelAction::OpenCpl {
                cpl_file: first_cell.cpl_file,
                applet_id: first_cell.applet_id,
                title: first_cell.label,
                task_args: None,
            }
        );

        // Search filter narrows results cleanly.
        let mut xp = ControlPanelState::new(ControlPanelEdition::WinXp);
        xp.set_search("display");
        let filtered_layout = xp.layout(VP_800X600);
        if let ControlPanelBodyLayout::ClassicIcons { cells, .. } = &filtered_layout.body {
            assert!(cells.iter().any(|c| c.cpl_file == "desk.cpl"));
            assert!(cells.len() < WINXP_APPLETS.len());
        } else {
            panic!("expected search results in ClassicIcons grid");
        }
    }

    #[test]
    fn draw_calls_and_rgba32_render_authentic_palettes_for_all_editions() {
        for edition in ControlPanelEdition::ALL {
            let state = ControlPanelState::new(edition);
            let calls = state.emit_draw_calls(VP_800X600);
            assert!(!calls.is_empty());

            // Verify real icon paths.
            let icon_calls: Vec<&str> = calls
                .iter()
                .filter_map(|c| match c {
                    DrawCall::Icon { path, .. } => Some(path.as_str()),
                    _ => None,
                })
                .collect();
            assert!(!icon_calls.is_empty());
            let prefix = format!("icons/windows-real/cpl/{}/", edition.icon_folder());
            for p in icon_calls {
                assert!(p.starts_with(&prefix), "unexpected icon path: {}", p);
            }

            // Render RGBA32 and check non-blank output.
            let buf = state.render_rgba32(800, 600);
            assert_eq!(buf.len(), 800 * 600 * 4);
            let non_white = buf
                .chunks_exact(4)
                .filter(|px| px[0] != 255 || px[1] != 255 || px[2] != 255)
                .count();
            assert!(non_white > 1000, "{:?} rendered blank framebuffer", edition);
        }

        // Verify XP Luna left pane blue gradient (#7BA2E7 at top-left).
        let xp = ControlPanelState::new(ControlPanelEdition::WinXp);
        let xp_buf = xp.render_rgba32(800, 600);
        assert_eq!(xp_buf[0], COLOR_XP_PANE_TOP.r);
        assert_eq!(xp_buf[1], COLOR_XP_PANE_TOP.g);
        assert_eq!(xp_buf[2], COLOR_XP_PANE_TOP.b);

        // Verify Modern Control Panel emits #006E12 green category links and #0066CC blue tasks.
        let win7 = ControlPanelState::new(ControlPanelEdition::Win7);
        let calls = win7.emit_draw_calls(VP_800X600);
        assert!(calls.iter().any(|c| matches!(
            c,
            DrawCall::Text { color, .. } if *color == COLOR_MODERN_CATEGORY_GREEN
        )));
        assert!(calls.iter().any(|c| matches!(
            c,
            DrawCall::Text { color, .. } if *color == COLOR_MODERN_TASK_BLUE
        )));
    }

    #[test]
    fn clicking_core_applets_returns_real_recomp_app_ids() {
        let mut win11 = ControlPanelState::new(ControlPanelEdition::Win11);
        win11.set_view_mode(ControlPanelViewMode::ModernLargeIcons);
        let tall_vp = Rect::new(0, 0, 1024, 1600);
        let layout = win11.layout(tall_vp);
        let cells = match &layout.body {
            ControlPanelBodyLayout::ModernIconGrid { cells, .. } => cells.clone(),
            _ => panic!("expected ModernIconGrid for Win11 Large icons"),
        };

        let expected_mappings: &[(&str, RecompAppId)] = &[
            ("appwiz", RecompAppId::AppWizCpl),
            ("mouse", RecompAppId::MainCpl),
            ("ncpa", RecompAppId::NcpaCpl),
            ("intl", RecompAppId::IntlCpl),
            ("powercfg", RecompAppId::PowerCfg),
            ("firewall", RecompAppId::FirewallCpl),
            ("sysdm", RecompAppId::DxDiag),
            ("timedate", RecompAppId::IntlCpl),
        ];

        for &(applet_id, expected_app) in expected_mappings {
            let cell = cells
                .iter()
                .find(|c| c.applet_id == applet_id)
                .unwrap_or_else(|| panic!("missing applet {} in Win11 catalog", applet_id));
            let cx = cell.cell_rect.x + cell.cell_rect.w / 2;
            let cy = cell.cell_rect.y + cell.cell_rect.h / 2;
            let (action, app_id) = win11.handle_click_with_app(tall_vp, cx, cy);
            assert!(
                matches!(action, ControlPanelAction::OpenCpl { applet_id: id, .. } if id == applet_id),
                "clicking {} returned {:?}",
                applet_id,
                action
            );
            assert_eq!(
                app_id,
                Some(expected_app),
                "applet {} should resolve to {:?}",
                applet_id,
                expected_app
            );
        }

        // Direct cpl_file resolution checks for all 8 named CPL families.
        assert_eq!(recomp_app_id_for_applet("appwiz.cpl", "appwiz"), RecompAppId::AppWizCpl);
        assert_eq!(recomp_app_id_for_applet("main.cpl", "main"), RecompAppId::MainCpl);
        assert_eq!(recomp_app_id_for_applet("ncpa.cpl", "ncpa"), RecompAppId::NcpaCpl);
        assert_eq!(recomp_app_id_for_applet("intl.cpl", "intl"), RecompAppId::IntlCpl);
        assert_eq!(recomp_app_id_for_applet("powercfg.cpl", "powercfg"), RecompAppId::PowerCfg);
        assert_eq!(recomp_app_id_for_applet("firewall.cpl", "firewall"), RecompAppId::FirewallCpl);
        assert_eq!(recomp_app_id_for_applet("sysdm.cpl", "sysdm"), RecompAppId::DxDiag);
        assert_eq!(recomp_app_id_for_applet("timedate.cpl", "timedate"), RecompAppId::IntlCpl);
    }

    #[test]
    fn every_applet_across_all_editions_resolves_to_recomp_app_id() {
        for edition in ControlPanelEdition::ALL {
            let mut state = ControlPanelState::new(edition);
            for spec in applets_for_edition(edition) {
                let (action, app_id) = state
                    .open_applet(spec.id)
                    .unwrap_or_else(|| panic!("failed to open {} on {:?}", spec.id, edition));
                assert_eq!(action.recomp_app_id(), Some(app_id));
                assert_eq!(state.selected_applet.as_deref(), Some(spec.id));
            }
        }
    }

    #[test]
    fn edition_view_modes_cycle_authentically_and_small_large_icons_differ() {
        // Classic editions cycle Large Icons <-> Details.
        let mut w98 = ControlPanelState::new(ControlPanelEdition::Win98);
        assert_eq!(
            w98.edition.supported_view_modes(),
            &[ControlPanelViewMode::ClassicIcons, ControlPanelViewMode::ClassicDetails]
        );
        assert_eq!(
            w98.cycle_view_mode(),
            ControlPanelAction::SwitchView(ControlPanelViewMode::ClassicDetails)
        );
        assert_eq!(
            w98.cycle_view_mode(),
            ControlPanelAction::SwitchView(ControlPanelViewMode::ClassicIcons)
        );

        // XP cycles Category -> Classic Icons -> Classic Details -> Category.
        let mut xp = ControlPanelState::new(ControlPanelEdition::WinXp);
        assert!(xp.edition.supports_view_mode(ControlPanelViewMode::XpCategory));
        assert!(!xp.edition.supports_view_mode(ControlPanelViewMode::ModernSmallIcons));
        assert_eq!(
            xp.cycle_view_mode(),
            ControlPanelAction::SwitchView(ControlPanelViewMode::ClassicIcons)
        );
        assert_eq!(
            xp.cycle_view_mode(),
            ControlPanelAction::SwitchView(ControlPanelViewMode::ClassicDetails)
        );
        assert_eq!(
            xp.cycle_view_mode(),
            ControlPanelAction::SwitchView(ControlPanelViewMode::XpCategory)
        );

        // Modern editions cycle Category -> Large icons -> Small icons -> Category.
        let mut w11 = ControlPanelState::new(ControlPanelEdition::Win11);
        assert_eq!(
            w11.cycle_view_mode(),
            ControlPanelAction::SwitchView(ControlPanelViewMode::ModernLargeIcons)
        );
        let large_layout = w11.layout(VP_800X600);
        let large_icon_size = match &large_layout.body {
            ControlPanelBodyLayout::ModernIconGrid { cells, .. } => cells[0].icon_size,
            _ => panic!("expected ModernIcons for Large icons"),
        };
        assert_eq!(large_icon_size, 32);

        assert_eq!(
            w11.cycle_view_mode(),
            ControlPanelAction::SwitchView(ControlPanelViewMode::ModernSmallIcons)
        );
        let small_layout = w11.layout(VP_800X600);
        let small_icon_size = match &small_layout.body {
            ControlPanelBodyLayout::ModernIconGrid { cells, .. } => cells[0].icon_size,
            _ => panic!("expected ModernIcons for Small icons"),
        };
        assert_eq!(small_icon_size, 16);
        assert_eq!(
            w11.cycle_view_mode(),
            ControlPanelAction::SwitchView(ControlPanelViewMode::ModernCategory)
        );
    }

    #[test]
    fn hover_scroll_keyboard_and_rgba32_overlays_work() {
        let mut state = ControlPanelState::new(ControlPanelEdition::Win7);
        state.set_view_mode(ControlPanelViewMode::ModernLargeIcons);
        let compact_vp = Rect::new(0, 0, 640, 260);

        // Scrollable overflow produces a clamped scroll_y and visible scrollbar.
        let max_s = state.max_scroll(compact_vp);
        assert!(max_s > 0, "compact viewport should overflow vertically");
        assert_eq!(state.handle_scroll(compact_vp, 99999), max_s);
        assert_eq!(state.handle_scroll(compact_vp, -99999), 0);

        // Hover over first applet cell updates hovered_hit and changes RGBA32 pixels crisply.
        let layout = state.layout(compact_vp);
        let first_cell = match &layout.body {
            ControlPanelBodyLayout::ModernIconGrid { cells, .. } => cells[0].clone(),
            _ => panic!("expected ModernIcons"),
        };
        let base_buf = state.render_rgba32(640, 260);
        let hit = state.handle_mouse_move(
            compact_vp,
            first_cell.cell_rect.x + 8,
            first_cell.cell_rect.y + 8,
        );
        assert!(matches!(hit, Some(HitTarget::Applet { .. })));
        let hover_buf = state.render_rgba32(640, 260);
        assert_ne!(base_buf, hover_buf, "hover highlight should render into RGBA32");
        state.clear_hover();
        assert_eq!(state.hovered_hit, None);

        // Keyboard navigation moves selection and Enter opens the selected applet.
        state.handle_key_down(compact_vp, VK_HOME);
        assert_eq!(state.selected_applet.as_deref(), Some(first_cell.applet_id));
        state.handle_key_down(compact_vp, VK_RIGHT);
        assert_ne!(state.selected_applet.as_deref(), Some(first_cell.applet_id));
        let enter_action = state.handle_key_down(compact_vp, VK_RETURN);
        assert!(matches!(enter_action, ControlPanelAction::OpenCpl { .. }));
        assert!(enter_action.recomp_app_id().is_some());

        // Escape navigates back from an active category.
        state.set_view_mode(ControlPanelViewMode::ModernCategory);
        state.enter_category(0);
        assert_eq!(state.active_category, Some(0));
        assert_eq!(
            state.handle_key_down(compact_vp, VK_ESCAPE),
            ControlPanelAction::BackToHome
        );
        assert_eq!(state.active_category, None);
    }

    #[test]
    fn applet_launch_target_routes_desk_help_and_mmc_cleanly() {
        assert_eq!(
            applet_launch_target("desk.cpl", "desk"),
            ControlPanelLaunchTarget::DisplayProperties
        );
        assert_eq!(
            applet_launch_target("themes.cpl", "themes"),
            ControlPanelLaunchTarget::DisplayProperties
        );
        assert_eq!(
            ControlPanelAction::OpenExternal("Help and Support").launch_target(),
            Some(ControlPanelLaunchTarget::HelpAndSupport)
        );
        assert_ne!(
            ControlPanelAction::OpenExternal("Help and Support").recomp_app_id(),
            Some(RecompAppId::WinVer)
        );
        assert_eq!(
            ControlPanelAction::OpenExternal("Windows Update").launch_target(),
            Some(ControlPanelLaunchTarget::WindowsUpdate)
        );
        assert_eq!(
            applet_launch_target("eventvwr.msc", "eventvwr"),
            ControlPanelLaunchTarget::RecompApp(RecompAppId::EventVwr)
        );
        assert_eq!(
            applet_launch_target("diskmgmt.msc", "diskmgmt"),
            ControlPanelLaunchTarget::RecompApp(RecompAppId::DiskMgmt)
        );
    }

    #[test]
    fn control_panel_uses_host_truetype_renderer_with_zero_bitmap_fallbacks() {
        use std::cell::RefCell;

        thread_local! {
            static DRAW_COUNT: RefCell<usize> = const { RefCell::new(0) };
            static MEASURE_COUNT: RefCell<usize> = const { RefCell::new(0) };
        }

        fn mock_draw(
            _buf: &mut [u8],
            _stride_px: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            DRAW_COUNT.with(|c| *c.borrow_mut() += 1);
        }

        fn mock_measure(text: &str, style: crate::ported::text_render::TextStyle) -> i32 {
            MEASURE_COUNT.with(|c| *c.borrow_mut() += 1);
            (text.chars().count() as f32 * style.size_px * 0.55).round() as i32
        }

        let _guard = crate::ported::text_render::install_host_text_renderer(
            mock_draw,
            mock_measure,
        );

        for edition in [
            ControlPanelEdition::WinXp,
            ControlPanelEdition::Win7,
            ControlPanelEdition::Win10,
            ControlPanelEdition::Win11,
        ] {
            DRAW_COUNT.with(|c| *c.borrow_mut() = 0);
            MEASURE_COUNT.with(|c| *c.borrow_mut() = 0);
            let state = ControlPanelState::new(edition);
            let buf = render_control_panel_rgba32(&state, 800, 560);
            assert_eq!(buf.len(), 800 * 560 * 4);
            assert!(
                DRAW_COUNT.with(|c| *c.borrow()) > 0,
                "edition {:?} must invoke host draw_text_rgba32",
                edition
            );
            assert!(
                MEASURE_COUNT.with(|c| *c.borrow()) > 0,
                "edition {:?} must invoke host measure_text_px",
                edition
            );
        }
    }

    #[test]
    fn category_icons_render_distinct_multicolor_vectors_across_editions() {
        use std::collections::HashSet;

        for edition in [
            ControlPanelEdition::WinXp,
            ControlPanelEdition::Win7,
            ControlPanelEdition::Win81,
            ControlPanelEdition::Win10,
            ControlPanelEdition::Win11,
        ] {
            let state = ControlPanelState::new(edition);
            let w = 800u32;
            let h = 600u32;
            let buf = render_control_panel_rgba32(&state, w, h);
            let calls = emit_draw_calls(&state, Rect::new(0, 0, w as i32, h as i32));
            let mut icon_hashes: Vec<(&'static str, u64)> = Vec::new();

            for call in &calls {
                if let DrawCall::Icon { rect, stem, .. } = call {
                    let mut unique_colors: HashSet<[u8; 3]> = HashSet::new();
                    let mut hash: u64 = 14695981039346656037;
                    for y in rect.y.max(0)..rect.bottom().min(h as i32) {
                        for x in rect.x.max(0)..rect.right().min(w as i32) {
                            let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                            let rgb = [buf[idx], buf[idx + 1], buf[idx + 2]];
                            unique_colors.insert(rgb);
                            for b in rgb {
                                hash ^= b as u64;
                                hash = hash.wrapping_mul(1099511628211);
                            }
                        }
                    }
                    // Anti-aliased multi-color vector icons have far more than 3 unique colors
                    // (a flat colored square with highlight only had 3: white + accent + highlight).
                    assert!(
                        unique_colors.len() >= 12,
                        "edition {:?} icon '{}' rendered only {} unique colors (expected rich anti-aliased vector)",
                        edition,
                        stem,
                        unique_colors.len()
                    );
                    icon_hashes.push((stem, hash));
                }
            }
            assert!(
                !icon_hashes.is_empty(),
                "edition {:?} must emit category icons",
                edition
            );
            // Every category icon in the edition home view must be visually distinct.
            let unique_hashes: HashSet<u64> = icon_hashes.iter().map(|(_, h)| *h).collect();
            assert_eq!(
                unique_hashes.len(),
                icon_hashes.len(),
                "edition {:?} had duplicate category icon bitmaps: {:?}",
                edition,
                icon_hashes
            );
        }
    }

    #[test]
    fn modern_category_sublinks_do_not_clip_at_standard_or_narrow_viewports() {
        for width in [560i32, 620, 800] {
            let state = ControlPanelState::new(ControlPanelEdition::Win10);
            let viewport = Rect::new(0, 0, width, 560);
            let layout = compute_layout(&state, viewport);
            if let ControlPanelBodyLayout::ModernCategoryHome { categories, .. } = &layout.body {
                let task_style = crate::ported::text_render::TextStyle::regular(11.0);
                for cat in categories {
                    for task in &cat.tasks {
                        let w_px =
                            crate::ported::text_render::measure_text_px(task.title, task_style);
                        if w_px > task.rect.w {
                            assert!(
                                task.rect.h >= 28,
                                "width {}: task '{}' ({}px > {}px) must allocate multi-line rect height, got {}",
                                width,
                                task.title,
                                w_px,
                                task.rect.w,
                                task.rect.h
                            );
                        }
                    }
                }
                // Verify no two category cells overlap vertically or horizontally.
                for i in 0..categories.len() {
                    for j in (i + 1)..categories.len() {
                        let a = categories[i].cell_rect;
                        let b = categories[j].cell_rect;
                        let overlaps = a.x < b.right()
                            && a.right() > b.x
                            && a.y < b.bottom()
                            && a.bottom() > b.y;
                        assert!(
                            !overlaps,
                            "width {}: category cells {} and {} overlap: {:?} vs {:?}",
                            width,
                            i,
                            j,
                            a,
                            b
                        );
                    }
                }
            } else {
                panic!("expected ModernCategoryHome for Win10");
            }
        }
    }

    #[test]
    fn all_modern_and_xp_categories_and_sublinks_dispatch_real_cpl_targets() {
        let vp = Rect::new(0, 0, 900, 720);

        // 1. All 8 modern categories + every sublink on Win10
        let mut modern = ControlPanelState::new(ControlPanelEdition::Win10);
        let layout = modern.layout(vp);
        let categories = match layout.body {
            ControlPanelBodyLayout::ModernCategoryHome { categories, .. } => categories,
            _ => panic!("expected ModernCategoryHome"),
        };
        assert_eq!(categories.len(), 8);

        let mut seen_cpls = std::collections::BTreeSet::new();
        for cat in &categories {
            // Category header has a primary Control_RunDLLW .cpl invocation and enters detail view on click.
            let primary = modern
                .category_primary_cpl(cat.category_index)
                .expect("every modern category must resolve a primary .cpl");
            assert!(
                primary.cpl_file.ends_with(".cpl"),
                "category '{}' primary target '{}' must end with .cpl",
                cat.title,
                primary.cpl_file
            );
            seen_cpls.insert(primary.cpl_file);

            // Click every sublink in this category and verify real OpenCpl + Control_RunDLLW dispatch.
            for task in &cat.tasks {
                let mut probe = ControlPanelState::new(ControlPanelEdition::Win10);
                let action = probe.handle_click(
                    vp,
                    task.rect.x + 6,
                    task.rect.y + task.rect.h / 2,
                );
                assert!(
                    matches!(action, ControlPanelAction::OpenCpl { .. }),
                    "modern sublink '{}' must dispatch OpenCpl, got {:?}",
                    task.title,
                    action
                );
                let inv = action
                    .control_run_dll_invocation()
                    .expect("OpenCpl must produce Control_RunDLLW invocation");
                assert!(inv.cpl_file.ends_with(".cpl"));
                assert_eq!(inv.cpl_message, "CPL_DBLCLK");
                assert!(inv.command_line.contains("Control_RunDLL"));
                seen_cpls.insert(inv.cpl_file);
            }

            // Clicking the category header enters category detail view.
            let mut cat_state = ControlPanelState::new(ControlPanelEdition::Win10);
            let act = cat_state.handle_click(
                vp,
                cat.title_rect.x + 8,
                cat.title_rect.y + cat.title_rect.h / 2,
            );
            assert_eq!(act, ControlPanelAction::EnterCategory(cat.category_index));
        }

        // Verify all 12 core .cpl targets are covered across modern categories and Control_RunDLLW dispatch.
        let required_cpls = [
            "sysdm.cpl",
            "ncpa.cpl",
            "mmsys.cpl",
            "appwiz.cpl",
            "nusrmgr.cpl",
            "desk.cpl",
            "timedate.cpl",
            "access.cpl",
            "powercfg.cpl",
            "firewall.cpl",
            "intl.cpl",
            "main.cpl",
        ];
        for cpl in required_cpls {
            assert!(
                seen_cpls.contains(cpl),
                "expected modern category sublinks to dispatch '{}', got {:?}",
                cpl,
                seen_cpls
            );
            let dispatched = modern
                .dispatch_control_run_dll(&format!("rundll32.exe shell32.dll,Control_RunDLL {cpl}"))
                .unwrap_or_else(|| panic!("dispatch_control_run_dll failed for {cpl}"));
            let inv = dispatched
                .control_run_dll_invocation()
                .expect("Control_RunDLLW invocation");
            assert_eq!(inv.cpl_file, cpl);
        }

        // 2. All 10 WinXP categories + every sublink inside each category detail view
        let xp = ControlPanelState::new(ControlPanelEdition::WinXp);
        let xp_layout = xp.layout(vp);
        let xp_cats = match xp_layout.body {
            ControlPanelBodyLayout::XpCategoryHome { categories, .. } => categories,
            _ => panic!("expected XpCategoryHome"),
        };
        assert_eq!(xp_cats.len(), 10);
        for cat in &xp_cats {
            let primary = xp
                .category_primary_cpl(cat.category_index)
                .expect("every XP category must resolve a primary .cpl");
            assert!(primary.cpl_file.ends_with(".cpl"));

            let mut detail_state = ControlPanelState::new(ControlPanelEdition::WinXp);
            let enter = detail_state.handle_click(
                vp,
                cat.cell_rect.x + 12,
                cat.cell_rect.y + 12,
            );
            assert_eq!(enter, ControlPanelAction::EnterCategory(cat.category_index));

            let detail_layout = detail_state.layout(vp);
            let tasks = match detail_layout.body {
                ControlPanelBodyLayout::XpCategoryDetail { detail, .. } => detail.tasks,
                _ => panic!("expected XpCategoryDetail"),
            };
            assert!(!tasks.is_empty(), "XP category '{}' must have clickable tasks", cat.title);
            for task in &tasks {
                let act = detail_state.handle_click(
                    vp,
                    task.rect.x + 6,
                    task.rect.y + task.rect.h / 2,
                );
                assert!(
                    matches!(act, ControlPanelAction::OpenCpl { .. }),
                    "XP task '{}' must dispatch OpenCpl, got {:?}",
                    task.title,
                    act
                );
                let inv = act.control_run_dll_invocation().expect("Control_RunDLLW");
                assert!(inv.cpl_file.ends_with(".cpl"));
            }
        }
    }

    #[test]
    fn view_by_dropdown_switches_modes_and_hover_underlines_render() {
        let vp = Rect::new(0, 0, 820, 620);
        let mut state = ControlPanelState::new(ControlPanelEdition::Win11);
        assert_eq!(state.view_mode, ControlPanelViewMode::ModernCategory);

        // Hover a category header and verify underline: true draw call + distinct RGBA32 pixels.
        let home_layout = state.layout(vp);
        let (first_cat_title, first_task_rect, view_btn) = match home_layout.body {
            ControlPanelBodyLayout::ModernCategoryHome {
                header, categories, ..
            } => (
                categories[0].title_rect,
                categories[0].tasks[0].rect,
                header.view_by_button_rect,
            ),
            _ => panic!("expected ModernCategoryHome"),
        };

        let unhovered_buf = render_control_panel_rgba32(&state, vp.w as u32, vp.h as u32);

        state.handle_mouse_move(vp, first_cat_title.x + 10, first_cat_title.y + 8);
        let cat_calls = emit_draw_calls(&state, vp);
        assert!(
            cat_calls.iter().any(|c| matches!(
                c,
                DrawCall::Text { text, underline: true, .. } if text == "System and Security"
            )),
            "hovered modern category header must emit underline: true"
        );
        let hovered_cat_buf = render_control_panel_rgba32(&state, vp.w as u32, vp.h as u32);
        assert_ne!(
            unhovered_buf, hovered_cat_buf,
            "hover underline on category header must change rendered RGBA32 pixels"
        );

        // Hover a sublink and verify underline: true draw call.
        state.handle_mouse_move(vp, first_task_rect.x + 10, first_task_rect.y + 6);
        let task_calls = emit_draw_calls(&state, vp);
        assert!(
            task_calls
                .iter()
                .any(|c| matches!(c, DrawCall::Text { underline: true, .. })),
            "hovered modern sublink must emit underline: true"
        );

        // Click View by dropdown -> select Large icons -> select Small icons -> back to Category.
        let toggle = state.handle_click(vp, view_btn.x + 8, view_btn.y + 8);
        assert_eq!(toggle, ControlPanelAction::None);
        assert!(state.view_menu_open);

        let open_layout = state.layout(vp);
        let large_rect = match open_layout.body {
            ControlPanelBodyLayout::ModernCategoryHome { header, .. } => header
                .view_menu_options
                .iter()
                .find(|o| o.mode == ControlPanelViewMode::ModernLargeIcons)
                .expect("Large icons option")
                .rect,
            _ => panic!("expected ModernCategoryHome with open menu"),
        };
        let sw_large = state.handle_click(vp, large_rect.x + 8, large_rect.y + 8);
        assert_eq!(
            sw_large,
            ControlPanelAction::SwitchView(ControlPanelViewMode::ModernLargeIcons)
        );
        assert_eq!(state.view_mode, ControlPanelViewMode::ModernLargeIcons);
        assert!(!state.view_menu_open);

        // Open View by again in Large icons view and switch to Small icons.
        let large_layout = state.layout(vp);
        let large_btn = match large_layout.body {
            ControlPanelBodyLayout::ModernIconGrid { header, cells, .. } => {
                assert!(!cells.is_empty());
                header.view_by_button_rect
            }
            _ => panic!("expected ModernIconGrid for Large icons"),
        };
        state.handle_click(vp, large_btn.x + 8, large_btn.y + 8);
        assert!(state.view_menu_open);
        let small_rect = match state.layout(vp).body {
            ControlPanelBodyLayout::ModernIconGrid { header, .. } => header
                .view_menu_options
                .iter()
                .find(|o| o.mode == ControlPanelViewMode::ModernSmallIcons)
                .expect("Small icons option")
                .rect,
            _ => panic!("expected ModernIconGrid with open menu"),
        };
        let sw_small = state.handle_click(vp, small_rect.x + 8, small_rect.y + 8);
        assert_eq!(
            sw_small,
            ControlPanelAction::SwitchView(ControlPanelViewMode::ModernSmallIcons)
        );
        assert_eq!(state.view_mode, ControlPanelViewMode::ModernSmallIcons);

        // Switch back to Category view.
        let small_btn = match state.layout(vp).body {
            ControlPanelBodyLayout::ModernIconGrid { header, .. } => header.view_by_button_rect,
            _ => panic!("expected ModernIconGrid for Small icons"),
        };
        state.handle_click(vp, small_btn.x + 8, small_btn.y + 8);
        let cat_rect = match state.layout(vp).body {
            ControlPanelBodyLayout::ModernIconGrid { header, .. } => header
                .view_menu_options
                .iter()
                .find(|o| o.mode == ControlPanelViewMode::ModernCategory)
                .expect("Category option")
                .rect,
            _ => panic!("expected ModernIconGrid with open menu"),
        };
        let sw_cat = state.handle_click(vp, cat_rect.x + 8, cat_rect.y + 8);
        assert_eq!(
            sw_cat,
            ControlPanelAction::SwitchView(ControlPanelViewMode::ModernCategory)
        );
        assert_eq!(state.view_mode, ControlPanelViewMode::ModernCategory);

        // Verify XP category hover underline as well.
        let mut xp = ControlPanelState::new(ControlPanelEdition::WinXp);
        let xp_cat_rect = match xp.layout(vp).body {
            ControlPanelBodyLayout::XpCategoryHome { categories, .. } => categories[0].cell_rect,
            _ => panic!("expected XpCategoryHome"),
        };
        xp.handle_mouse_move(vp, xp_cat_rect.x + 12, xp_cat_rect.y + 12);
        let xp_calls = emit_draw_calls(&xp, vp);
        assert!(
            xp_calls
                .iter()
                .any(|c| matches!(c, DrawCall::Text { underline: true, .. })),
            "hovered XP category must emit underline: true"
        );
    }
}
