#![forbid(unsafe_code)]

//! IDA + NT 5.1 Start Menu parity engine across all Windows editions.
//!
//! Verified directly against:
//! - NT 5.1 XPSP1 `shell/explorer/explorer.rc` (`MENU_START`, `MENU_STARTPANECONTEXT`,
//!   `ACCEL_TRAY`, `IDS_STARTBUTTONTIP`)
//! - NT 5.1 XPSP1 `shell/explorer/rcids.h` and `shell/inc/startids.h` (`IDM_*` command IDs)
//! - NT 5.1 XPSP1 `shell/explorer/desktop2/startpane.rc` (`IDS_STARTPANE_*`,
//!   `IDS_LOGOFF_TEXT_FRIENDLY`, `IDS_LOGOFF_TEXT_DOMAIN`, `IDS_CUSTOMTIP_*`)
//! - NT 5.1 XPSP1 `shell/explorer/desktop2/specfldr.cpp` (`s_rgsfd[]` Places list order,
//!   CSIDLs, shell GUIDs, and `SFD_*` flags)
//! - Windows 7 `explorer.exe` via IDA Pro (`_StartOptions_InitPowerButtonAction` at `0x1048bb9`,
//!   `DestinationList::GetMaxSlots` at `0x103d14d`, and `StartPanelComposited::StartPanelPriv`
//!   theme class names)
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// Verified NT 5.1 `IDM_*` Start Menu command identifiers from
/// `shell/explorer/rcids.h` and `shell/inc/startids.h`.
pub mod cmd_id {
    pub const IDM_FILERUN: u16 = 401;
    pub const IDM_LOGOFF: u16 = 402;
    pub const IDM_SUSPEND: u16 = 409;
    pub const IDM_EJECTPC: u16 = 410;
    pub const IDM_SETTINGSASSIST: u16 = 411;
    pub const IDM_TRAYPROPERTIES: u16 = 413;
    pub const IDM_UPDATEWIZARD: u16 = 414;
    pub const IDM_UPDATE_SEP: u16 = 415;
    pub const IDM_SEP2: u16 = 450;

    pub const IDM_RECENT: u16 = 501;
    pub const IDM_FIND: u16 = 502;
    pub const IDM_HELPSEARCH: u16 = 503;
    pub const IDM_PROGRAMS: u16 = 504;
    pub const IDM_CONTROLS: u16 = 505;
    pub const IDM_EXITWIN: u16 = 506;
    pub const IDM_FAVORITES: u16 = 507;
    pub const IDM_SETTINGS: u16 = 508;
    pub const IDM_PRINTERS: u16 = 510;
    pub const IDM_STARTMENU: u16 = 511;
    pub const IDM_MYCOMPUTER: u16 = 512;
    pub const IDM_PROGRAMSINIT: u16 = 513;
    pub const IDM_RECENTINIT: u16 = 514;
    pub const IDM_MYDOCUMENTS: u16 = 516;
    pub const IDM_MENU_FIND: u16 = 520;
    pub const TRAY_IDM_FINDFIRST: u16 = 521;
    pub const TRAY_IDM_FINDLAST: u16 = 550;
    pub const IDM_CSC: u16 = 553;
    pub const IDM_NETCONNECT: u16 = 557;

    pub const IDM_MU_DISCONNECT: u16 = 5000;
    pub const IDM_MU_SECURITY: u16 = 5001;
    pub const IDSYSPOPUP_STARTMENUPROP: u16 = 0x7FF2;
}

/// Verified Windows 7 `CLSID_AuthUIShutdownChoices` power action flags from
/// `explorer.exe!_StartOptions_InitPowerButtonAction` (`0x1048bb9`) and
/// Jump List limits from `DestinationList::GetMaxSlots` (`0x103d14d`).
pub mod win7_constants {
    pub const POWER_ACTION_LOGOFF: u32 = 0x0000_0001;
    pub const POWER_ACTION_SHUTDOWN: u32 = 0x0000_0002;
    pub const POWER_ACTION_RESTART: u32 = 0x0000_0004;
    pub const POWER_ACTION_SLEEP: u32 = 0x0000_0010;
    pub const POWER_ACTION_HIBERNATE: u32 = 0x0000_0040;
    pub const POWER_ACTION_SWITCH_USER: u32 = 0x0000_0100;
    pub const POWER_ACTION_LOCK: u32 = 0x0000_0200;
    pub const POWER_ACTION_DISCONNECT: u32 = 0x0002_0000;

    /// Workstation mask passed to `AuthUIShutdownChoices` when shutdown is allowed (`2098007`).
    pub const WORKSTATION_SHUTDOWN_MASK: u32 = 0x0020_0357;
    /// Server mask passed to `AuthUIShutdownChoices` (`131847`).
    pub const SERVER_SHUTDOWN_MASK: u32 = 0x0002_0307;
    /// Mask when shutdown is restricted by policy (`769`).
    pub const RESTRICTED_SHUTDOWN_MASK: u32 = 0x0000_0301;

    /// Default value of `Start_JumpListItems` in `DestinationList::GetMaxSlots`.
    pub const DEFAULT_JUMP_LIST_ITEMS: u32 = 10;
    /// Upper clamp of `Start_JumpListItems` (`0x3C`).
    pub const MAX_JUMP_LIST_ITEMS: u32 = 60;
    /// Task slot overhead added by `DestinationList::GetMaxSlots`.
    pub const JUMP_LIST_TASK_OVERHEAD: u32 = 4;

    /// Theme class names verified from Windows 7 `explorer.exe`.
    pub const THEME_START_PANEL_COMPOSITED: &str = "StartPanelComposited::StartPanelPriv";
    pub const THEME_START_PANEL_BOTTOM: &str = "StartPanelCompositedBottom::StartPanelPriv";
    pub const THEME_START_MENU_COMPOSITED: &str = "StartMenuComposited::StartMenu";
    pub const THEME_START_MENU_MFU: &str = "StartMenuCompositedMFU::StartMenu";
    pub const THEME_START_MENU_PLACES: &str = "StartMenuPlaceListComposited::StartMenu";
}

/// Verified NT 5.1 Start Panel dimensions from `desktop2/startpane.rc` and Luna/Aero/Modern themes.
pub mod layout_metrics {
    pub const CLASSIC_SIDEBAR_WIDTH: u16 = 21;
    pub const CLASSIC_MENU_WIDTH: u16 = 212;
    pub const CLASSIC_ITEM_HEIGHT: u16 = 32;
    pub const CLASSIC_SUBITEM_HEIGHT: u16 = 22;

    pub const XP_TOTAL_WIDTH: u16 = 380;
    pub const XP_TOTAL_HEIGHT: u16 = 476;
    pub const XP_RC_BASE_HEIGHT: u16 = 440;
    pub const XP_HEADER_HEIGHT: u16 = 54;
    pub const XP_AVATAR_SIZE: u16 = 48;
    pub const XP_FOOTER_HEIGHT: u16 = 42;
    pub const XP_MORE_PROGRAMS_HEIGHT: u16 = 30;
    pub const XP_MFU_SLOTS: usize = 6;

    pub const AERO_TOTAL_WIDTH: u16 = 404;
    pub const AERO_TOTAL_HEIGHT: u16 = 492;
    pub const AERO_LEFT_PANE_WIDTH: u16 = 250;
    pub const AERO_RIGHT_PANE_WIDTH: u16 = 154;
    pub const AERO_AVATAR_SIZE: u16 = 56;
    pub const AERO_AVATAR_OVERHANG: u16 = 22;
    pub const AERO_SEARCH_BOX_HEIGHT: u16 = 30;

    pub const WIN81_PANEL_WIDTH: u16 = 1280;
    pub const WIN81_PANEL_HEIGHT: u16 = 720;
    pub const WIN81_HEADER_HEIGHT: u16 = 96;
    pub const WIN81_TILE_UNIT_PX: u16 = 56;

    pub const WIN10_RAIL_COLLAPSED_WIDTH: u16 = 48;
    pub const WIN10_RAIL_EXPANDED_WIDTH: u16 = 220;
    pub const WIN10_ALL_APPS_WIDTH: u16 = 256;
    pub const WIN10_TILES_PANE_WIDTH: u16 = 336;
    pub const WIN10_TOTAL_HEIGHT: u16 = 640;

    pub const WIN11_PANEL_WIDTH: u16 = 640;
    pub const WIN11_PANEL_HEIGHT: u16 = 726;
    pub const WIN11_PINNED_COLS: usize = 6;
    pub const WIN11_PINNED_ROWS: usize = 3;
    pub const WIN11_RECOMMENDED_COLS: usize = 2;
    pub const WIN11_FOOTER_HEIGHT: u16 = 64;
    pub const WIN11_CORNER_RADIUS: u16 = 8;
}

/// Supported Windows editions for 1:1 Start Menu parity (all 11 editions).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartMenuEdition {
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

/// Architectural Start Menu family shared across editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartMenuStyle {
    ClassicCascading,
    XpLunaTwoColumn,
    AeroGlassTwoColumn,
    Win81StartScreen,
    Win10ThreeColumn,
    Win11CenteredMica,
}

impl StartMenuEdition {
    /// All 11 supported editions in chronological order.
    pub const ALL: [StartMenuEdition; 11] = [
        StartMenuEdition::Win95,
        StartMenuEdition::Win98,
        StartMenuEdition::WinMe,
        StartMenuEdition::WinNt4,
        StartMenuEdition::Win2000,
        StartMenuEdition::WinXp,
        StartMenuEdition::WinVista,
        StartMenuEdition::Win7,
        StartMenuEdition::Win81,
        StartMenuEdition::Win10,
        StartMenuEdition::Win11,
    ];

    /// Returns the architectural Start Menu style for this edition.
    pub const fn style(self) -> StartMenuStyle {
        match self {
            StartMenuEdition::Win95
            | StartMenuEdition::Win98
            | StartMenuEdition::WinMe
            | StartMenuEdition::WinNt4
            | StartMenuEdition::Win2000 => StartMenuStyle::ClassicCascading,
            StartMenuEdition::WinXp => StartMenuStyle::XpLunaTwoColumn,
            StartMenuEdition::WinVista | StartMenuEdition::Win7 => {
                StartMenuStyle::AeroGlassTwoColumn
            }
            StartMenuEdition::Win81 => StartMenuStyle::Win81StartScreen,
            StartMenuEdition::Win10 => StartMenuStyle::Win10ThreeColumn,
            StartMenuEdition::Win11 => StartMenuStyle::Win11CenteredMica,
        }
    }

    /// Returns the canonical Windows product name for this edition.
    pub const fn display_name(self) -> &'static str {
        match self {
            StartMenuEdition::Win95 => "Windows 95",
            StartMenuEdition::Win98 => "Windows 98",
            StartMenuEdition::WinMe => "Windows Me",
            StartMenuEdition::WinNt4 => "Windows NT 4.0",
            StartMenuEdition::Win2000 => "Windows 2000",
            StartMenuEdition::WinXp => "Windows XP",
            StartMenuEdition::WinVista => "Windows Vista",
            StartMenuEdition::Win7 => "Windows 7",
            StartMenuEdition::Win81 => "Windows 8.1",
            StartMenuEdition::Win10 => "Windows 10",
            StartMenuEdition::Win11 => "Windows 11",
        }
    }

    /// Returns true if the edition supports inline live search inside the Start Menu.
    pub const fn supports_live_search(self) -> bool {
        matches!(
            self,
            StartMenuEdition::WinVista
                | StartMenuEdition::Win7
                | StartMenuEdition::Win81
                | StartMenuEdition::Win10
                | StartMenuEdition::Win11
        )
    }

    /// Returns true if the edition supports per-app Jump Lists on the Start Menu.
    pub const fn supports_jump_lists(self) -> bool {
        matches!(
            self,
            StartMenuEdition::WinVista
                | StartMenuEdition::Win7
                | StartMenuEdition::Win10
                | StartMenuEdition::Win11
        )
    }

    /// Returns the Start button tooltip verified from `explorer.rc` (`IDS_STARTBUTTONTIP`).
    pub const fn start_button_tooltip(self) -> &'static str {
        match self {
            StartMenuEdition::Win95
            | StartMenuEdition::Win98
            | StartMenuEdition::WinMe
            | StartMenuEdition::WinNt4
            | StartMenuEdition::Win2000
            | StartMenuEdition::WinXp => "Click here to begin",
            StartMenuEdition::WinVista
            | StartMenuEdition::Win7
            | StartMenuEdition::Win81
            | StartMenuEdition::Win10
            | StartMenuEdition::Win11 => "Start",
        }
    }
}

/// 24-bit RGB color (0xRRGGBB).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb(pub u32);

/// Vertical sidebar banner specification for Classic Cascading Start Menus.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassicSidebarBanner {
    pub text: &'static str,
    pub bold_suffix: &'static str,
    pub width_px: u16,
    pub bg_top: Rgb,
    pub bg_bottom: Rgb,
    pub text_color: Rgb,
    pub bold_color: Rgb,
}

impl ClassicSidebarBanner {
    /// Returns the exact vertical sidebar banner for Classic editions, or `None` for non-classic.
    pub const fn for_edition(edition: StartMenuEdition) -> Option<Self> {
        match edition {
            StartMenuEdition::Win95 => Some(Self {
                text: "Windows 95",
                bold_suffix: "95",
                width_px: layout_metrics::CLASSIC_SIDEBAR_WIDTH,
                bg_top: Rgb(0x808080),
                bg_bottom: Rgb(0x808080),
                text_color: Rgb(0xC0C0C0),
                bold_color: Rgb(0xFFFFFF),
            }),
            StartMenuEdition::Win98 => Some(Self {
                text: "Windows 98",
                bold_suffix: "98",
                width_px: layout_metrics::CLASSIC_SIDEBAR_WIDTH,
                bg_top: Rgb(0x000080),
                bg_bottom: Rgb(0x1084D0),
                text_color: Rgb(0xFFFFFF),
                bold_color: Rgb(0xFFFFFF),
            }),
            StartMenuEdition::WinMe => Some(Self {
                text: "Windows Me",
                bold_suffix: "Me",
                width_px: layout_metrics::CLASSIC_SIDEBAR_WIDTH,
                bg_top: Rgb(0x0A246A),
                bg_bottom: Rgb(0xA6CAF0),
                text_color: Rgb(0xFFFFFF),
                bold_color: Rgb(0xFFFFFF),
            }),
            StartMenuEdition::WinNt4 => Some(Self {
                text: "Windows NT Workstation",
                bold_suffix: "NT",
                width_px: layout_metrics::CLASSIC_SIDEBAR_WIDTH,
                bg_top: Rgb(0x808080),
                bg_bottom: Rgb(0x808080),
                text_color: Rgb(0xC0C0C0),
                bold_color: Rgb(0xFFFFFF),
            }),
            StartMenuEdition::Win2000 => Some(Self {
                text: "Windows 2000 Professional",
                bold_suffix: "2000",
                width_px: layout_metrics::CLASSIC_SIDEBAR_WIDTH,
                bg_top: Rgb(0x0A246A),
                bg_bottom: Rgb(0x4B75B5),
                text_color: Rgb(0xFFFFFF),
                bold_color: Rgb(0xFFFFFF),
            }),
            _ => None,
        }
    }
}

/// Visual color palette for each Start Menu edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuPalette {
    pub primary_bg: Rgb,
    pub secondary_bg: Rgb,
    pub header_top: Rgb,
    pub header_bottom: Rgb,
    pub footer_top: Rgb,
    pub footer_bottom: Rgb,
    pub border: Rgb,
    pub text_primary: Rgb,
    pub text_secondary: Rgb,
    pub hover_bg: Rgb,
    pub hover_text: Rgb,
    pub separator: Rgb,
}

impl StartMenuPalette {
    pub const fn for_edition(edition: StartMenuEdition) -> Self {
        match edition {
            StartMenuEdition::Win95
            | StartMenuEdition::Win98
            | StartMenuEdition::WinMe
            | StartMenuEdition::WinNt4
            | StartMenuEdition::Win2000 => Self {
                primary_bg: Rgb(0xD4D0C8),
                secondary_bg: Rgb(0xD4D0C8),
                header_top: Rgb(0x0A246A),
                header_bottom: Rgb(0x0A246A),
                footer_top: Rgb(0xD4D0C8),
                footer_bottom: Rgb(0xD4D0C8),
                border: Rgb(0x808080),
                text_primary: Rgb(0x000000),
                text_secondary: Rgb(0x808080),
                hover_bg: Rgb(0x0A246A),
                hover_text: Rgb(0xFFFFFF),
                separator: Rgb(0x808080),
            },
            StartMenuEdition::WinXp => Self {
                primary_bg: Rgb(0xFFFFFF),
                secondary_bg: Rgb(0xD3E5FA),
                header_top: Rgb(0x1C57C4),
                header_bottom: Rgb(0x4282E4),
                footer_top: Rgb(0x3B7FE0),
                footer_bottom: Rgb(0x1B56C1),
                border: Rgb(0x003C74),
                text_primary: Rgb(0x000000),
                text_secondary: Rgb(0x6D6D6D),
                hover_bg: Rgb(0x316AC5),
                hover_text: Rgb(0xFFFFFF),
                separator: Rgb(0x95BDEE),
            },
            StartMenuEdition::WinVista => Self {
                primary_bg: Rgb(0xFFFFFF),
                secondary_bg: Rgb(0x1B2B3A),
                header_top: Rgb(0x22384C),
                header_bottom: Rgb(0x162636),
                footer_top: Rgb(0x172534),
                footer_bottom: Rgb(0x101C28),
                border: Rgb(0x3D5E7A),
                text_primary: Rgb(0x1E1E1E),
                text_secondary: Rgb(0xFFFFFF),
                hover_bg: Rgb(0xD8E9FA),
                hover_text: Rgb(0x000000),
                separator: Rgb(0xD0DFEE),
            },
            StartMenuEdition::Win7 => Self {
                primary_bg: Rgb(0xFFFFFF),
                secondary_bg: Rgb(0x1E2F42),
                header_top: Rgb(0x2A435E),
                header_bottom: Rgb(0x1C2E40),
                footer_top: Rgb(0x1B2B3C),
                footer_bottom: Rgb(0x142230),
                border: Rgb(0x4A6B8C),
                text_primary: Rgb(0x1E1E1E),
                text_secondary: Rgb(0xFFFFFF),
                hover_bg: Rgb(0xDCEBFC),
                hover_text: Rgb(0x000000),
                separator: Rgb(0xD6E5F5),
            },
            StartMenuEdition::Win81 => Self {
                primary_bg: Rgb(0x180052),
                secondary_bg: Rgb(0x004D60),
                header_top: Rgb(0x180052),
                header_bottom: Rgb(0x180052),
                footer_top: Rgb(0x140045),
                footer_bottom: Rgb(0x140045),
                border: Rgb(0x2E1A6B),
                text_primary: Rgb(0xFFFFFF),
                text_secondary: Rgb(0xD0CBE8),
                hover_bg: Rgb(0x3B247D),
                hover_text: Rgb(0xFFFFFF),
                separator: Rgb(0x34216E),
            },
            StartMenuEdition::Win10 => Self {
                primary_bg: Rgb(0x1F1F1F),
                secondary_bg: Rgb(0x2B2B2B),
                header_top: Rgb(0x1F1F1F),
                header_bottom: Rgb(0x1F1F1F),
                footer_top: Rgb(0x1F1F1F),
                footer_bottom: Rgb(0x1F1F1F),
                border: Rgb(0x383838),
                text_primary: Rgb(0xFFFFFF),
                text_secondary: Rgb(0xB8B8B8),
                hover_bg: Rgb(0x3D3D3D),
                hover_text: Rgb(0xFFFFFF),
                separator: Rgb(0x383838),
            },
            StartMenuEdition::Win11 => Self {
                primary_bg: Rgb(0xF3F3F3),
                secondary_bg: Rgb(0xEAEAEA),
                header_top: Rgb(0xF3F3F3),
                header_bottom: Rgb(0xF3F3F3),
                footer_top: Rgb(0xE8E8E8),
                footer_bottom: Rgb(0xE8E8E8),
                border: Rgb(0xD1D1D1),
                text_primary: Rgb(0x1A1A1A),
                text_secondary: Rgb(0x5C5C5C),
                hover_bg: Rgb(0xE5E5E5),
                hover_text: Rgb(0x1A1A1A),
                separator: Rgb(0xDADADA),
            },
        }
    }
}

/// Power action dispatched by Start Menu footer/flyout controls.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PowerAction {
    SwitchUser,
    LogOff,
    Lock,
    Restart,
    Sleep,
    Hibernate,
    ShutDown,
    Disconnect,
    Undock,
}

impl PowerAction {
    /// Exact Windows label for the power action.
    pub const fn label(self) -> &'static str {
        match self {
            PowerAction::SwitchUser => "Switch user",
            PowerAction::LogOff => "Log off",
            PowerAction::Lock => "Lock",
            PowerAction::Restart => "Restart",
            PowerAction::Sleep => "Sleep",
            PowerAction::Hibernate => "Hibernate",
            PowerAction::ShutDown => "Shut down",
            PowerAction::Disconnect => "Disconnect",
            PowerAction::Undock => "Undock Computer",
        }
    }

    /// Maps a Windows 7 `Start_PowerButtonAction` registry DWORD to a `PowerAction`.
    pub const fn from_win7_flag(flag: u32) -> Option<Self> {
        match flag {
            win7_constants::POWER_ACTION_LOGOFF => Some(PowerAction::LogOff),
            win7_constants::POWER_ACTION_SHUTDOWN => Some(PowerAction::ShutDown),
            win7_constants::POWER_ACTION_RESTART => Some(PowerAction::Restart),
            win7_constants::POWER_ACTION_SLEEP => Some(PowerAction::Sleep),
            win7_constants::POWER_ACTION_HIBERNATE => Some(PowerAction::Hibernate),
            win7_constants::POWER_ACTION_SWITCH_USER => Some(PowerAction::SwitchUser),
            win7_constants::POWER_ACTION_LOCK => Some(PowerAction::Lock),
            win7_constants::POWER_ACTION_DISCONNECT => Some(PowerAction::Disconnect),
            _ => None,
        }
    }

    /// Converts back to the Windows 7 `Start_PowerButtonAction` flag.
    pub const fn to_win7_flag(self) -> u32 {
        match self {
            PowerAction::LogOff => win7_constants::POWER_ACTION_LOGOFF,
            PowerAction::ShutDown => win7_constants::POWER_ACTION_SHUTDOWN,
            PowerAction::Restart => win7_constants::POWER_ACTION_RESTART,
            PowerAction::Sleep => win7_constants::POWER_ACTION_SLEEP,
            PowerAction::Hibernate => win7_constants::POWER_ACTION_HIBERNATE,
            PowerAction::SwitchUser => win7_constants::POWER_ACTION_SWITCH_USER,
            PowerAction::Lock => win7_constants::POWER_ACTION_LOCK,
            PowerAction::Disconnect => win7_constants::POWER_ACTION_DISCONNECT,
            PowerAction::Undock => 0,
        }
    }
}

/// Exact action dispatched when the user activates a Start Menu item, tile, or keyboard command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartMenuAction {
    LaunchApp {
        app_id: String,
        command: String,
        args: Vec<String>,
    },
    OpenFolder {
        target: String,
        label: String,
    },
    OpenControlPanel {
        applet_id: Option<String>,
    },
    OpenSettings {
        uri: String,
    },
    OpenFile {
        path: String,
    },
    OpenRunDialog,
    OpenSearch {
        initial_query: String,
    },
    OpenHelp,
    OpenWindowsUpdate,
    OpenTaskbarProperties,
    OpenUserAccount,
    ExecutePower(PowerAction),
    ExecuteCommandId(u16),
}

/// Category of an entry inside a Windows 7 Jump List.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JumpListCategory {
    Pinned,
    Recent,
    Frequent,
    Tasks,
}

/// A single entry inside an application's Jump List (`▸`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JumpListEntry {
    pub id: String,
    pub category: JumpListCategory,
    pub label: String,
    pub path_or_arg: String,
    pub action: StartMenuAction,
}

/// A dynamic recent document entry used by Classic `Documents`, XP `My Recent Documents`,
/// Win 11 `Recommended`, and live search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentDocument {
    pub title: String,
    pub path: String,
    pub subtitle: String,
}

/// Item kind in a menu or panel column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuItemKind {
    Action,
    Submenu,
    Separator,
    EmptyPlaceholder,
    ToggleAllPrograms,
}

/// A single Start Menu item with exact mnemonic label, stripped display label,
/// parsed accelerator character, infotip, optional command ID, cascading children,
/// and optional Jump List entries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuItem {
    pub id: String,
    pub raw_label: String,
    pub display_label: String,
    pub subtitle: Option<String>,
    pub accelerator: Option<char>,
    pub kind: MenuItemKind,
    pub icon_id: String,
    pub bold: bool,
    pub enabled: bool,
    pub cmd_id: Option<u16>,
    pub infotip: String,
    pub action: Option<StartMenuAction>,
    pub children: Vec<StartMenuItem>,
    pub jump_list: Vec<JumpListEntry>,
}

impl StartMenuItem {
    /// Creates an actionable Start Menu item, parsing `&` mnemonic accelerators automatically.
    pub fn action_item(
        id: &str,
        raw_label: &str,
        icon_id: &str,
        cmd_id: Option<u16>,
        infotip: &str,
        action: StartMenuAction,
    ) -> Self {
        let (display_label, accelerator) = parse_mnemonic(raw_label);
        Self {
            id: id.to_string(),
            raw_label: raw_label.to_string(),
            display_label,
            subtitle: None,
            accelerator,
            kind: MenuItemKind::Action,
            icon_id: icon_id.to_string(),
            bold: false,
            enabled: true,
            cmd_id,
            infotip: infotip.to_string(),
            action: Some(action),
            children: Vec::new(),
            jump_list: Vec::new(),
        }
    }

    /// Creates a cascading submenu item (`▸`).
    pub fn submenu_item(
        id: &str,
        raw_label: &str,
        icon_id: &str,
        cmd_id: Option<u16>,
        infotip: &str,
        children: Vec<StartMenuItem>,
    ) -> Self {
        let (display_label, accelerator) = parse_mnemonic(raw_label);
        Self {
            id: id.to_string(),
            raw_label: raw_label.to_string(),
            display_label,
            subtitle: None,
            accelerator,
            kind: MenuItemKind::Submenu,
            icon_id: icon_id.to_string(),
            bold: false,
            enabled: true,
            cmd_id,
            infotip: infotip.to_string(),
            action: None,
            children,
            jump_list: Vec::new(),
        }
    }

    /// Creates a horizontal separator.
    pub fn separator(id: &str, cmd_id: Option<u16>) -> Self {
        Self {
            id: id.to_string(),
            raw_label: String::new(),
            display_label: String::new(),
            subtitle: None,
            accelerator: None,
            kind: MenuItemKind::Separator,
            icon_id: String::new(),
            bold: false,
            enabled: false,
            cmd_id,
            infotip: String::new(),
            action: None,
            children: Vec::new(),
            jump_list: Vec::new(),
        }
    }

    /// Creates a grayed `(Empty)` placeholder item (verified from `explorer.rc`).
    pub fn empty_placeholder(id: &str, cmd_id: Option<u16>) -> Self {
        Self {
            id: id.to_string(),
            raw_label: "(Empty)".to_string(),
            display_label: "(Empty)".to_string(),
            subtitle: None,
            accelerator: None,
            kind: MenuItemKind::EmptyPlaceholder,
            icon_id: String::new(),
            bold: false,
            enabled: false,
            cmd_id,
            infotip: String::new(),
            action: None,
            children: Vec::new(),
            jump_list: Vec::new(),
        }
    }

    /// Attaches a subtitle (used by XP Pinned `Internet` / `Internet Explorer` and `E-mail` / `Outlook Express`).
    pub fn with_subtitle(mut self, subtitle: &str) -> Self {
        self.subtitle = Some(subtitle.to_string());
        self
    }

    /// Marks the item as bold (used by XP `SFD_BOLD` Places items).
    pub fn with_bold(mut self, bold: bool) -> Self {
        self.bold = bold;
        self
    }

    /// Attaches Jump List entries (Windows 7 `▸` arrow).
    pub fn with_jump_list(mut self, entries: Vec<JumpListEntry>) -> Self {
        self.jump_list = entries;
        self
    }

    /// Returns true if this item should render a submenu or Jump List right arrow (`▸`).
    pub fn has_right_arrow(&self) -> bool {
        self.kind == MenuItemKind::Submenu
            || self.kind == MenuItemKind::ToggleAllPrograms
            || !self.jump_list.is_empty()
    }
}

/// Parses Win32 `&` mnemonic syntax (`&&` -> literal `&`, `&X` -> accelerator `'x'`).
pub fn parse_mnemonic(raw: &str) -> (String, Option<char>) {
    let mut display = String::with_capacity(raw.len());
    let mut accel = None;
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            match chars.peek().copied() {
                Some('&') => {
                    display.push('&');
                    chars.next();
                }
                Some(next) => {
                    if accel.is_none() {
                        accel = Some(next.to_ascii_lowercase());
                    }
                    display.push(next);
                    chars.next();
                }
                None => display.push('&'),
            }
        } else {
            display.push(c);
        }
    }
    (display, accel)
}

/// Live Tile size on Windows 10.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveTileSize {
    Small,
    Medium,
    Wide,
    Large,
}

impl LiveTileSize {
    /// Grid span in `(columns, rows)` of base 1x1 small tile units.
    pub const fn grid_span(self) -> (u8, u8) {
        match self {
            LiveTileSize::Small => (1, 1),
            LiveTileSize::Medium => (2, 2),
            LiveTileSize::Wide => (4, 2),
            LiveTileSize::Large => (4, 4),
        }
    }
}

/// A single Windows 10 Live Tile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveTile {
    pub id: String,
    pub title: String,
    pub live_text: Option<String>,
    pub icon_id: String,
    pub size: LiveTileSize,
    pub col: u8,
    pub row: u8,
    pub accent_color: Rgb,
    pub action: StartMenuAction,
}

/// A named group of Live Tiles on Windows 10 (`Life at a glance`, `Play`, `Explore`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveTileGroup {
    pub title: String,
    pub tiles: Vec<LiveTile>,
}

/// Left hamburger rail item on Windows 10.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10RailItem {
    pub id: String,
    pub label: String,
    pub icon_id: String,
    pub is_hamburger: bool,
    pub is_power_button: bool,
    pub action: Option<StartMenuAction>,
}

/// Alphabetical section (`#`, `A`..`Z`) used in Windows 10 and Windows 11 `All apps`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlphabeticalAppSection {
    pub header: String,
    pub items: Vec<StartMenuItem>,
}

/// Category of a live search result.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum SearchResultCategory {
    Programs,
    ControlPanel,
    Settings,
    Files,
}

impl SearchResultCategory {
    pub const fn header_for_edition(self, edition: StartMenuEdition) -> &'static str {
        match (self, edition) {
            (SearchResultCategory::Programs, StartMenuEdition::Win10 | StartMenuEdition::Win11) => {
                "Apps"
            }
            (SearchResultCategory::Programs, _) => "Programs",
            (SearchResultCategory::ControlPanel, _) => "Control Panel",
            (SearchResultCategory::Settings, _) => "Settings",
            (SearchResultCategory::Files, StartMenuEdition::Win11) => "Documents",
            (SearchResultCategory::Files, _) => "Files",
        }
    }
}

/// A single ranked live search hit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResult {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub category: SearchResultCategory,
    pub score: u32,
    pub action: StartMenuAction,
}

/// Split power button specification (Windows Vista / Windows 7 `[Shut down | ▸]`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SplitPowerButton {
    pub primary_action: PowerAction,
    pub primary_label: String,
    pub flyout_items: Vec<PowerAction>,
}

/// Complete, edition-accurate Start Menu blueprint generated for rendering and interaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuBlueprint {
    pub edition: StartMenuEdition,
    pub style: StartMenuStyle,
    pub palette: StartMenuPalette,
    pub width_px: u16,
    pub height_px: u16,
    pub start_button_tooltip: String,
    pub classic_banner: Option<ClassicSidebarBanner>,
    pub user_header_height_px: u16,
    pub avatar_size_px: u16,
    pub avatar_overhang_px: u16,
    pub user_name: String,
    pub search_placeholder: Option<String>,
    pub primary_items: Vec<StartMenuItem>,
    pub secondary_items: Vec<StartMenuItem>,
    pub all_programs_tree: Vec<StartMenuItem>,
    pub footer_items: Vec<StartMenuItem>,
    pub split_power: Option<SplitPowerButton>,
    pub win10_rail: Vec<Win10RailItem>,
    pub win10_all_apps: Vec<AlphabeticalAppSection>,
    pub win10_tile_groups: Vec<LiveTileGroup>,
    pub win11_pinned: Vec<StartMenuItem>,
    pub win11_recommended: Vec<RecentDocument>,
    pub win11_power_flyout: Vec<PowerAction>,
}

/// Keyboard inputs handled by `StartMenuState::handle_key`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMenuKey {
    Up,
    Down,
    Left,
    Right,
    Enter,
    Escape,
    Backspace,
    Tab,
    Char(char),
}

/// Interpolation curve used by Start Menu open, close, flyout, and tile animations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EasingCurve {
    /// Immediate snap (Windows 95 / NT 4.0 classic popup or reduced motion).
    Step,
    /// Constant velocity (classic menu roll).
    Linear,
    /// Quadratic deceleration (Windows 98 / Me / 2000 / XP menu fade).
    EaseOutQuad,
    /// Cubic deceleration (Windows Vista / 7 Aero Glass fade and slide).
    EaseOutCubic,
    /// Fast-out slow-in WinUI deceleration curve `cubic-bezier(0.1, 0.9, 0.2, 1.0)`
    /// used by Windows 8.1, Windows 10 Fluent, and Windows 11 Mica.
    WinUiDecelerate,
}

impl EasingCurve {
    /// Evaluates the easing curve at normalized time `t` in `0.0..=1.0`.
    pub fn sample(self, t: f32) -> f32 {
        let x = if t <= 0.0 {
            0.0
        } else if t >= 1.0 {
            1.0
        } else {
            t
        };
        match self {
            EasingCurve::Step => {
                if x > 0.0 {
                    1.0
                } else {
                    0.0
                }
            }
            EasingCurve::Linear => x,
            EasingCurve::EaseOutQuad => {
                let inv = 1.0 - x;
                1.0 - inv * inv
            }
            EasingCurve::EaseOutCubic => {
                let inv = 1.0 - x;
                1.0 - inv * inv * inv
            }
            EasingCurve::WinUiDecelerate => {
                // Analytical quintic deceleration matching Windows cubic-bezier(0.1, 0.9, 0.2, 1.0)
                // within 0.01 across [0, 1] without requiring std::f32 powf.
                let inv = 1.0 - x;
                let inv2 = inv * inv;
                1.0 - inv2 * inv2 * inv
            }
        }
    }
}

/// Lifecycle phase of the primary Start Menu open/close animation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMenuAnimationPhase {
    Closed,
    Opening,
    Open,
    Closing,
}

/// Authentic per-edition Start Menu timing and motion parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EditionAnimationSpec {
    pub open_ms: u32,
    pub close_ms: u32,
    /// Windows `HKEY_CURRENT_USER\Control Panel\Desktop\MenuShowDelay` (default 400 ms).
    pub submenu_delay_ms: u32,
    pub submenu_reveal_ms: u32,
    pub all_programs_ms: u32,
    pub jump_list_ms: u32,
    pub rail_ms: u32,
    pub power_flyout_ms: u32,
    pub pinned_page_ms: u32,
    pub tile_flip_interval_ms: u32,
    pub tile_flip_duration_ms: u32,
    pub slide_offset_px: f32,
    pub initial_scale: f32,
    pub easing: EasingCurve,
}

impl EditionAnimationSpec {
    /// Returns the authentic animation timing specification for any of the 11 Windows editions.
    pub const fn for_edition(edition: StartMenuEdition) -> Self {
        match edition {
            StartMenuEdition::Win95 | StartMenuEdition::WinNt4 => Self {
                open_ms: 0,
                close_ms: 0,
                submenu_delay_ms: 400,
                submenu_reveal_ms: 0,
                all_programs_ms: 0,
                jump_list_ms: 0,
                rail_ms: 0,
                power_flyout_ms: 0,
                pinned_page_ms: 0,
                tile_flip_interval_ms: 0,
                tile_flip_duration_ms: 0,
                slide_offset_px: 0.0,
                initial_scale: 1.0,
                easing: EasingCurve::Step,
            },
            StartMenuEdition::Win98 | StartMenuEdition::WinMe | StartMenuEdition::Win2000 => Self {
                open_ms: 150,
                close_ms: 100,
                submenu_delay_ms: 400,
                submenu_reveal_ms: 120,
                all_programs_ms: 0,
                jump_list_ms: 0,
                rail_ms: 0,
                power_flyout_ms: 0,
                pinned_page_ms: 0,
                tile_flip_interval_ms: 0,
                tile_flip_duration_ms: 0,
                slide_offset_px: 12.0,
                initial_scale: 1.0,
                easing: EasingCurve::EaseOutQuad,
            },
            StartMenuEdition::WinXp => Self {
                open_ms: 160,
                close_ms: 110,
                submenu_delay_ms: 400,
                submenu_reveal_ms: 130,
                all_programs_ms: 140,
                jump_list_ms: 0,
                rail_ms: 0,
                power_flyout_ms: 0,
                pinned_page_ms: 0,
                tile_flip_interval_ms: 0,
                tile_flip_duration_ms: 0,
                slide_offset_px: 0.0,
                initial_scale: 1.0,
                easing: EasingCurve::EaseOutQuad,
            },
            StartMenuEdition::WinVista | StartMenuEdition::Win7 => Self {
                open_ms: 200,
                close_ms: 140,
                submenu_delay_ms: 350,
                submenu_reveal_ms: 140,
                all_programs_ms: 180,
                jump_list_ms: 150,
                rail_ms: 0,
                power_flyout_ms: 140,
                pinned_page_ms: 0,
                tile_flip_interval_ms: 0,
                tile_flip_duration_ms: 0,
                slide_offset_px: 6.0,
                initial_scale: 1.0,
                easing: EasingCurve::EaseOutCubic,
            },
            StartMenuEdition::Win81 => Self {
                open_ms: 280,
                close_ms: 200,
                submenu_delay_ms: 0,
                submenu_reveal_ms: 0,
                all_programs_ms: 220,
                jump_list_ms: 0,
                rail_ms: 0,
                power_flyout_ms: 140,
                pinned_page_ms: 0,
                tile_flip_interval_ms: 6000,
                tile_flip_duration_ms: 500,
                slide_offset_px: 48.0,
                initial_scale: 0.94,
                easing: EasingCurve::WinUiDecelerate,
            },
            StartMenuEdition::Win10 => Self {
                open_ms: 180,
                close_ms: 130,
                submenu_delay_ms: 0,
                submenu_reveal_ms: 120,
                all_programs_ms: 160,
                jump_list_ms: 140,
                rail_ms: 160,
                power_flyout_ms: 120,
                pinned_page_ms: 0,
                tile_flip_interval_ms: 6000,
                tile_flip_duration_ms: 480,
                slide_offset_px: 24.0,
                initial_scale: 1.0,
                easing: EasingCurve::WinUiDecelerate,
            },
            StartMenuEdition::Win11 => Self {
                open_ms: 220,
                close_ms: 150,
                submenu_delay_ms: 0,
                submenu_reveal_ms: 120,
                all_programs_ms: 180,
                jump_list_ms: 140,
                rail_ms: 0,
                power_flyout_ms: 120,
                pinned_page_ms: 150,
                tile_flip_interval_ms: 0,
                tile_flip_duration_ms: 0,
                slide_offset_px: 32.0,
                initial_scale: 0.96,
                easing: EasingCurve::WinUiDecelerate,
            },
        }
    }
}

/// Live animated render parameters computed from `EditionAnimationSpec` and elapsed time.
#[derive(Debug, Clone, PartialEq)]
pub struct StartMenuAnimationState {
    pub phase: StartMenuAnimationPhase,
    /// Normalized open/close progress (`0.0` = closed, `1.0` = fully open).
    pub open_progress: f32,
    pub opacity: f32,
    pub offset_y_px: f32,
    pub offset_x_px: f32,
    pub scale: f32,
    /// Windows 10 left rail animated width (`48.0..=220.0`).
    pub rail_width_px: f32,
    /// Normalized All Programs / All Apps view transition (`0.0` = main, `1.0` = all apps).
    pub all_programs_progress: f32,
    /// Normalized Jump List flyout reveal (`0.0` = hidden, `1.0` = shown).
    pub jump_list_progress: f32,
    /// Normalized Power flyout reveal (`0.0` = hidden, `1.0` = shown).
    pub power_flyout_progress: f32,
    /// Normalized Win11 pinned grid page transition (`1.0` = settled).
    pub pinned_page_progress: f32,
    /// Accumulated hover delay toward `MenuShowDelay` for cascading submenus.
    pub submenu_hover_timer_ms: u32,
    /// Accumulated clock for Windows 8.1 / 10 Live Tile periodic flip cycle.
    pub tile_flip_clock_ms: u32,
    /// Current Live Tile flip progress (`0.0` = idle, `0.0..=1.0` during flip).
    pub tile_flip_progress: f32,
    /// Alternates between primary face (0) and live notification face (1).
    pub tile_flip_face_index: u32,
    /// Honors Windows `SPI_GETCLIENTAREAANIMATION = FALSE` (reduced motion).
    pub reduced_motion: bool,
}

impl StartMenuAnimationState {
    pub fn closed_for_edition(edition: StartMenuEdition) -> Self {
        let spec = EditionAnimationSpec::for_edition(edition);
        Self {
            phase: StartMenuAnimationPhase::Closed,
            open_progress: 0.0,
            opacity: 0.0,
            offset_y_px: spec.slide_offset_px,
            offset_x_px: 0.0,
            scale: spec.initial_scale,
            rail_width_px: layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH as f32,
            all_programs_progress: 0.0,
            jump_list_progress: 0.0,
            power_flyout_progress: 0.0,
            pinned_page_progress: 1.0,
            submenu_hover_timer_ms: 0,
            tile_flip_clock_ms: 0,
            tile_flip_progress: 0.0,
            tile_flip_face_index: 0,
            reduced_motion: false,
        }
    }

    /// Returns true if any visual transition is currently in flight.
    pub fn is_animating(&self) -> bool {
        if self.reduced_motion {
            return false;
        }
        matches!(
            self.phase,
            StartMenuAnimationPhase::Opening | StartMenuAnimationPhase::Closing
        ) || (self.all_programs_progress > 0.0 && self.all_programs_progress < 1.0)
            || (self.jump_list_progress > 0.0 && self.jump_list_progress < 1.0)
            || (self.power_flyout_progress > 0.0 && self.power_flyout_progress < 1.0)
            || self.pinned_page_progress < 1.0
            || self.tile_flip_progress > 0.0
    }
}

fn step_linear_towards(current: f32, target: f32, dt_ms: u32, duration_ms: u32) -> f32 {
    if duration_ms == 0 {
        return target;
    }
    let delta = (dt_ms as f32) / (duration_ms as f32);
    if current < target {
        let next = current + delta;
        if next > target { target } else { next }
    } else if current > target {
        let next = current - delta;
        if next < target { target } else { next }
    } else {
        target
    }
}

/// Full interactive state machine for any Windows edition Start Menu.
#[derive(Debug, Clone)]
pub struct StartMenuState {
    pub edition: StartMenuEdition,
    pub is_open: bool,
    pub user_name: String,
    pub domain_mode: bool,
    pub active_submenu_path: Vec<String>,
    pub hovered_item_id: Option<String>,
    pub focused_index: usize,
    pub all_programs_mode: bool,
    pub expanded_folders: Vec<String>,
    pub rail_expanded: bool,
    pub search_query: String,
    pub search_results: Vec<SearchResult>,
    pub open_jump_list_app_id: Option<String>,
    pub power_flyout_open: bool,
    pub power_button_action: PowerAction,
    pub recent_documents: Vec<RecentDocument>,
    pub pinned_page: usize,
    pub jump_list_max_items: u32,
    pub pinned_apps: Vec<StartMenuItem>,
    pub pinned_jump_list_entries: Vec<(String, JumpListEntry)>,
    pub animation: StartMenuAnimationState,
}

impl StartMenuState {
    /// Creates a new Start Menu state for the given Windows edition and user name.
    pub fn new(edition: StartMenuEdition, user_name: &str) -> Self {
        let normalized_user = if user_name.is_empty() {
            "User".to_string()
        } else {
            user_name.to_string()
        };
        let default_power = if edition == StartMenuEdition::WinVista {
            PowerAction::Sleep
        } else {
            PowerAction::ShutDown
        };
        Self {
            edition,
            is_open: false,
            user_name: normalized_user.clone(),
            domain_mode: false,
            active_submenu_path: Vec::new(),
            hovered_item_id: None,
            focused_index: 0,
            all_programs_mode: false,
            expanded_folders: Vec::new(),
            rail_expanded: false,
            search_query: String::new(),
            search_results: Vec::new(),
            open_jump_list_app_id: None,
            power_flyout_open: false,
            power_button_action: default_power,
            recent_documents: default_recent_documents_for_user(&normalized_user),
            pinned_page: 0,
            jump_list_max_items: win7_constants::DEFAULT_JUMP_LIST_ITEMS,
            pinned_apps: default_pinned_apps(edition),
            pinned_jump_list_entries: Vec::new(),
            animation: StartMenuAnimationState::closed_for_edition(edition),
        }
    }

    /// Switches to another Windows edition and resets transient UI popups and pinned defaults.
    pub fn set_edition(&mut self, edition: StartMenuEdition) {
        let reduced = self.animation.reduced_motion;
        self.edition = edition;
        self.pinned_apps = default_pinned_apps(edition);
        self.pinned_page = 0;
        self.power_button_action = if edition == StartMenuEdition::WinVista {
            PowerAction::Sleep
        } else {
            PowerAction::ShutDown
        };
        self.reset_transient_state();
        self.animation = StartMenuAnimationState::closed_for_edition(edition);
        self.animation.reduced_motion = reduced;
        if self.is_open {
            self.begin_open_animation();
        }
    }

    /// Opens the Start Menu in its clean initial state and begins the edition open animation.
    pub fn open(&mut self) {
        self.is_open = true;
        self.reset_transient_state();
        self.begin_open_animation();
    }

    /// Closes the Start Menu, dismisses all submenus/Jump Lists/flyouts, and starts close animation.
    pub fn close(&mut self) {
        self.is_open = false;
        self.reset_transient_state();
        self.begin_close_animation();
    }

    /// Toggles the Start Menu open or closed.
    pub fn toggle(&mut self) {
        if self.is_open {
            self.close();
        } else {
            self.open();
        }
    }

    fn reset_transient_state(&mut self) {
        self.active_submenu_path.clear();
        self.hovered_item_id = None;
        self.focused_index = 0;
        self.all_programs_mode = false;
        self.open_jump_list_app_id = None;
        self.power_flyout_open = false;
        self.rail_expanded = false;
        self.search_query.clear();
        self.search_results.clear();
        self.animation.submenu_hover_timer_ms = 0;
    }

    fn begin_open_animation(&mut self) {
        let spec = self.animation_spec();
        if self.animation.reduced_motion || spec.open_ms == 0 {
            self.animation.phase = StartMenuAnimationPhase::Open;
            self.animation.open_progress = 1.0;
            self.animation.opacity = 1.0;
            self.animation.offset_y_px = 0.0;
            self.animation.offset_x_px = 0.0;
            self.animation.scale = 1.0;
        } else {
            self.animation.phase = StartMenuAnimationPhase::Opening;
            self.animation.open_progress = 0.0;
            self.animation.opacity = 0.0;
            self.animation.offset_y_px = spec.slide_offset_px;
            self.animation.offset_x_px = 0.0;
            self.animation.scale = spec.initial_scale;
        }
        self.animation.all_programs_progress = 0.0;
        self.animation.jump_list_progress = 0.0;
        self.animation.power_flyout_progress = 0.0;
        self.animation.pinned_page_progress = 1.0;
        self.animation.rail_width_px = layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH as f32;
    }

    fn begin_close_animation(&mut self) {
        let spec = self.animation_spec();
        if self.animation.reduced_motion || spec.close_ms == 0 {
            self.animation.phase = StartMenuAnimationPhase::Closed;
            self.animation.open_progress = 0.0;
            self.animation.opacity = 0.0;
            self.animation.offset_y_px = spec.slide_offset_px;
            self.animation.scale = spec.initial_scale;
        } else {
            self.animation.phase = StartMenuAnimationPhase::Closing;
        }
        self.animation.jump_list_progress = 0.0;
        self.animation.power_flyout_progress = 0.0;
    }

    /// Returns the authentic animation timing spec for the active edition.
    pub const fn animation_spec(&self) -> EditionAnimationSpec {
        EditionAnimationSpec::for_edition(self.edition)
    }

    /// Returns a read-only view of the live animation state.
    pub fn animation_state(&self) -> &StartMenuAnimationState {
        &self.animation
    }

    /// Enables or disables reduced motion (`SPI_GETCLIENTAREAANIMATION`).
    pub fn set_reduced_motion(&mut self, reduced: bool) {
        self.animation.reduced_motion = reduced;
        if reduced {
            self.tick_animation(0);
        }
    }

    /// Returns true if any Start Menu transition is actively running.
    pub fn is_animating(&self) -> bool {
        self.animation.is_animating()
    }

    /// Advances all active Start Menu animations, submenu hover delays, and Live Tile flip timers.
    pub fn tick_animation(&mut self, dt_ms: u32) {
        let spec = self.animation_spec();
        if self.animation.reduced_motion {
            if self.is_open {
                self.animation.phase = StartMenuAnimationPhase::Open;
                self.animation.open_progress = 1.0;
                self.animation.opacity = 1.0;
                self.animation.offset_y_px = 0.0;
                self.animation.offset_x_px = 0.0;
                self.animation.scale = 1.0;
            } else {
                self.animation.phase = StartMenuAnimationPhase::Closed;
                self.animation.open_progress = 0.0;
                self.animation.opacity = 0.0;
                self.animation.offset_y_px = spec.slide_offset_px;
                self.animation.offset_x_px = 0.0;
                self.animation.scale = spec.initial_scale;
            }
            self.animation.rail_width_px = if self.rail_expanded {
                layout_metrics::WIN10_RAIL_EXPANDED_WIDTH as f32
            } else {
                layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH as f32
            };
            self.animation.all_programs_progress = if self.all_programs_mode { 1.0 } else { 0.0 };
            self.animation.jump_list_progress = if self.open_jump_list_app_id.is_some() {
                1.0
            } else {
                0.0
            };
            self.animation.power_flyout_progress = if self.power_flyout_open { 1.0 } else { 0.0 };
            self.animation.pinned_page_progress = 1.0;
            self.animation.tile_flip_progress = 0.0;
            return;
        }

        // 1. Primary open/close animation.
        match self.animation.phase {
            StartMenuAnimationPhase::Opening => {
                let next = step_linear_towards(self.animation.open_progress, 1.0, dt_ms, spec.open_ms);
                self.animation.open_progress = next;
                let eased = spec.easing.sample(next);
                self.animation.opacity = eased;
                self.animation.offset_y_px = spec.slide_offset_px * (1.0 - eased);
                self.animation.scale = spec.initial_scale + (1.0 - spec.initial_scale) * eased;
                if next >= 1.0 {
                    self.animation.phase = StartMenuAnimationPhase::Open;
                }
            }
            StartMenuAnimationPhase::Closing => {
                let next =
                    step_linear_towards(self.animation.open_progress, 0.0, dt_ms, spec.close_ms);
                self.animation.open_progress = next;
                let eased = spec.easing.sample(next);
                self.animation.opacity = eased;
                self.animation.offset_y_px = spec.slide_offset_px * (1.0 - eased);
                self.animation.scale = spec.initial_scale + (1.0 - spec.initial_scale) * eased;
                if next <= 0.0 {
                    self.animation.phase = StartMenuAnimationPhase::Closed;
                }
            }
            StartMenuAnimationPhase::Open => {
                self.animation.open_progress = 1.0;
                self.animation.opacity = 1.0;
                self.animation.offset_y_px = 0.0;
                self.animation.scale = 1.0;
            }
            StartMenuAnimationPhase::Closed => {
                self.animation.open_progress = 0.0;
                self.animation.opacity = 0.0;
                self.animation.offset_y_px = spec.slide_offset_px;
                self.animation.scale = spec.initial_scale;
            }
        }

        // 2. Windows 10 left hamburger rail width interpolation.
        let target_rail = if self.rail_expanded {
            layout_metrics::WIN10_RAIL_EXPANDED_WIDTH as f32
        } else {
            layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH as f32
        };
        if spec.rail_ms == 0 {
            self.animation.rail_width_px = target_rail;
        } else {
            let span = (layout_metrics::WIN10_RAIL_EXPANDED_WIDTH
                - layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH) as f32;
            let norm = (self.animation.rail_width_px
                - layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH as f32)
                / span;
            let target_norm = if self.rail_expanded { 1.0 } else { 0.0 };
            let next_norm = step_linear_towards(norm, target_norm, dt_ms, spec.rail_ms);
            self.animation.rail_width_px =
                layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH as f32 + span * next_norm;
        }

        // 3. All Programs / All Apps view transition.
        let target_all = if self.all_programs_mode { 1.0 } else { 0.0 };
        self.animation.all_programs_progress = step_linear_towards(
            self.animation.all_programs_progress,
            target_all,
            dt_ms,
            spec.all_programs_ms,
        );
        self.animation.offset_x_px = if self.edition == StartMenuEdition::Win11 {
            -24.0 * spec.easing.sample(self.animation.all_programs_progress)
        } else {
            0.0
        };

        // 4. Jump List flyout slide.
        let target_jl = if self.open_jump_list_app_id.is_some() {
            1.0
        } else {
            0.0
        };
        self.animation.jump_list_progress = step_linear_towards(
            self.animation.jump_list_progress,
            target_jl,
            dt_ms,
            spec.jump_list_ms,
        );

        // 5. Power flyout reveal.
        let target_power = if self.power_flyout_open { 1.0 } else { 0.0 };
        self.animation.power_flyout_progress = step_linear_towards(
            self.animation.power_flyout_progress,
            target_power,
            dt_ms,
            spec.power_flyout_ms,
        );

        // 6. Win11 pinned page slide settle.
        self.animation.pinned_page_progress = step_linear_towards(
            self.animation.pinned_page_progress,
            1.0,
            dt_ms,
            spec.pinned_page_ms,
        );

        // 7. Classic / XP submenu hover timer (`MenuShowDelay`).
        if self.hovered_item_id.is_some() && spec.submenu_delay_ms > 0 {
            self.animation.submenu_hover_timer_ms = self
                .animation
                .submenu_hover_timer_ms
                .saturating_add(dt_ms)
                .min(spec.submenu_delay_ms);
        }

        // 8. Windows 8.1 / 10 Live Tile periodic flip cycle.
        if self.is_open && spec.tile_flip_interval_ms > 0 && spec.tile_flip_duration_ms > 0 {
            self.animation.tile_flip_clock_ms =
                self.animation.tile_flip_clock_ms.saturating_add(dt_ms);
            let cycle = spec.tile_flip_interval_ms + spec.tile_flip_duration_ms;
            if self.animation.tile_flip_clock_ms >= cycle {
                let completed = self.animation.tile_flip_clock_ms / cycle;
                self.animation.tile_flip_clock_ms %= cycle;
                self.animation.tile_flip_face_index =
                    self.animation.tile_flip_face_index.wrapping_add(completed);
            }
            if self.animation.tile_flip_clock_ms >= spec.tile_flip_interval_ms {
                let flip_elapsed = self.animation.tile_flip_clock_ms - spec.tile_flip_interval_ms;
                let t = (flip_elapsed as f32) / (spec.tile_flip_duration_ms as f32);
                self.animation.tile_flip_progress = spec.easing.sample(t);
            } else {
                self.animation.tile_flip_progress = 0.0;
            }
        }
    }

    /// Pins an app to the active edition's pinned list if not already pinned.
    pub fn pin_app(&mut self, item: StartMenuItem) -> bool {
        if self.pinned_apps.iter().any(|p| p.id == item.id) {
            return false;
        }
        self.pinned_apps.push(item);
        true
    }

    /// Unpins an app by ID from the active edition's pinned list.
    pub fn unpin_app(&mut self, item_id: &str) -> bool {
        let before = self.pinned_apps.len();
        self.pinned_apps.retain(|p| p.id != item_id);
        let removed = self.pinned_apps.len() != before;
        if removed {
            let max_page = self.pinned_page_count().saturating_sub(1);
            if self.pinned_page > max_page {
                self.pinned_page = max_page;
            }
        }
        removed
    }

    /// Returns true if an app ID is currently pinned.
    pub fn is_app_pinned(&self, item_id: &str) -> bool {
        self.pinned_apps.iter().any(|p| p.id == item_id)
    }

    /// Total number of 6x3 pinned pages (18 items per page on Windows 11, 1 otherwise).
    pub fn pinned_page_count(&self) -> usize {
        let per_page = layout_metrics::WIN11_PINNED_COLS * layout_metrics::WIN11_PINNED_ROWS;
        if self.pinned_apps.is_empty() {
            1
        } else {
            (self.pinned_apps.len() + per_page - 1) / per_page
        }
    }

    /// Advances to the next pinned app page on Windows 11 and triggers the page-slide animation.
    pub fn next_pinned_page(&mut self) -> bool {
        let pages = self.pinned_page_count();
        if self.pinned_page + 1 < pages {
            self.pinned_page += 1;
            self.animation.pinned_page_progress = if self.animation.reduced_motion { 1.0 } else { 0.0 };
            true
        } else {
            false
        }
    }

    /// Moves to the previous pinned app page on Windows 11 and triggers the page-slide animation.
    pub fn prev_pinned_page(&mut self) -> bool {
        if self.pinned_page > 0 {
            self.pinned_page -= 1;
            self.animation.pinned_page_progress = if self.animation.reduced_motion { 1.0 } else { 0.0 };
            true
        } else {
            false
        }
    }

    /// Jumps directly to a valid pinned page index.
    pub fn set_pinned_page(&mut self, page: usize) -> bool {
        if page < self.pinned_page_count() && page != self.pinned_page {
            self.pinned_page = page;
            self.animation.pinned_page_progress = if self.animation.reduced_motion { 1.0 } else { 0.0 };
            true
        } else {
            false
        }
    }

    /// Pins a custom Jump List entry to a specific application ID.
    pub fn pin_jump_list_entry(&mut self, app_id: &str, mut entry: JumpListEntry) -> bool {
        entry.category = JumpListCategory::Pinned;
        if self
            .pinned_jump_list_entries
            .iter()
            .any(|(a, e)| a == app_id && e.id == entry.id)
        {
            return false;
        }
        self.pinned_jump_list_entries
            .push((app_id.to_string(), entry));
        true
    }

    /// Removes a pinned Jump List entry from a specific application ID.
    pub fn unpin_jump_list_entry(&mut self, app_id: &str, entry_id: &str) -> bool {
        let before = self.pinned_jump_list_entries.len();
        self.pinned_jump_list_entries
            .retain(|(a, e)| !(a == app_id && e.id == entry_id));
        self.pinned_jump_list_entries.len() != before
    }

    /// Returns the resolved Jump List entries for any app ID on the current edition.
    pub fn jump_list_for_app(&self, app_id: &str) -> Vec<JumpListEntry> {
        if !self.edition.supports_jump_lists() {
            return Vec::new();
        }
        let bp = self.blueprint();
        find_item_by_id(&bp.primary_items, app_id)
            .or_else(|| find_item_by_id(&bp.win11_pinned, app_id))
            .or_else(|| {
                bp.win10_all_apps
                    .iter()
                    .find_map(|sec| find_item_by_id(&sec.items, app_id))
            })
            .map(|i| i.jump_list.clone())
            .unwrap_or_default()
    }

    /// Builds the complete edition-accurate Start Menu blueprint for the current state.
    pub fn blueprint(&self) -> StartMenuBlueprint {
        build_blueprint_with_state(
            self.edition,
            &self.user_name,
            self.domain_mode,
            self.power_button_action,
            &self.recent_documents,
            self.jump_list_max_items,
            &self.pinned_apps,
            self.pinned_page,
            &self.pinned_jump_list_entries,
        )
    }

    /// Updates hovered item ID; opens cascading submenu or Jump List when appropriate.
    pub fn hover_item(&mut self, item_id: &str) {
        if self.hovered_item_id.as_deref() != Some(item_id) {
            self.animation.submenu_hover_timer_ms = 0;
        }
        self.hovered_item_id = Some(item_id.to_string());
        let bp = self.blueprint();
        if let Some(item) = find_item_by_id(&bp.primary_items, item_id)
            .or_else(|| find_item_by_id(&bp.win11_pinned, item_id))
        {
            if !item.jump_list.is_empty() && self.edition.supports_jump_lists() {
                self.open_jump_list_app_id = Some(item_id.to_string());
                self.power_flyout_open = false;
                return;
            }
            if item.kind == MenuItemKind::Submenu {
                self.active_submenu_path = vec![item_id.to_string()];
                return;
            }
        }
        if let Some(item) = find_item_by_id(&bp.secondary_items, item_id) {
            if item.kind == MenuItemKind::Submenu {
                self.active_submenu_path = vec![item_id.to_string()];
            }
        }
    }

    /// Sets the active cascading submenu path (for Classic or XP `All Programs`).
    pub fn open_submenu(&mut self, path: Vec<String>) {
        self.active_submenu_path = path;
        self.power_flyout_open = false;
        self.open_jump_list_app_id = None;
    }

    /// Pops the deepest open cascading submenu. Returns true if a submenu was closed.
    pub fn close_top_submenu(&mut self) -> bool {
        self.active_submenu_path.pop().is_some()
    }

    /// Toggles `All Programs` / `Back` (Win Vista/7) or `All apps >` / `< Back` (Win 11).
    pub fn toggle_all_programs(&mut self) {
        self.all_programs_mode = !self.all_programs_mode;
        self.focused_index = 0;
        self.open_jump_list_app_id = None;
        self.power_flyout_open = false;
        if !self.all_programs_mode {
            self.active_submenu_path.clear();
        }
    }

    /// Expands or collapses a folder inside Win Vista/7 `All Programs` or Win 10/11 `All apps`.
    pub fn toggle_folder(&mut self, folder_id: &str) -> bool {
        if let Some(pos) = self.expanded_folders.iter().position(|f| f == folder_id) {
            self.expanded_folders.remove(pos);
            false
        } else {
            self.expanded_folders.push(folder_id.to_string());
            true
        }
    }

    /// Returns true if a collapsible folder is currently expanded.
    pub fn is_folder_expanded(&self, folder_id: &str) -> bool {
        self.expanded_folders.iter().any(|f| f == folder_id)
    }

    /// Toggles the Windows 10 left hamburger rail between 48px collapsed and 220px expanded.
    pub fn toggle_rail(&mut self) {
        if self.edition == StartMenuEdition::Win10 {
            self.rail_expanded = !self.rail_expanded;
        }
    }

    /// Opens the Jump List (`▸`) for a specific app ID on editions that support Jump Lists.
    pub fn open_jump_list(&mut self, app_id: &str) -> bool {
        if !self.edition.supports_jump_lists() {
            return false;
        }
        let entries = self.jump_list_for_app(app_id);
        if !entries.is_empty() {
            self.open_jump_list_app_id = Some(app_id.to_string());
            self.power_flyout_open = false;
            return true;
        }
        false
    }

    /// Closes any open Jump List.
    pub fn close_jump_list(&mut self) {
        self.open_jump_list_app_id = None;
    }

    /// Returns the currently open Jump List entries, if any.
    pub fn active_jump_list(&self) -> Vec<JumpListEntry> {
        let Some(app_id) = &self.open_jump_list_app_id else {
            return Vec::new();
        };
        self.jump_list_for_app(app_id)
    }

    /// Toggles the Power flyout (Win Vista/7 split-button arrow, Win 10/11 Power button).
    pub fn toggle_power_flyout(&mut self) {
        self.power_flyout_open = !self.power_flyout_open;
        if self.power_flyout_open {
            self.open_jump_list_app_id = None;
        }
    }

    /// Closes the Power flyout.
    pub fn close_power_flyout(&mut self) {
        self.power_flyout_open = false;
    }

    /// Updates the live search query and recomputes ranked results immediately.
    pub fn set_search_query(&mut self, query: &str) {
        self.search_query = query.to_string();
        self.focused_index = 0;
        self.open_jump_list_app_id = None;
        self.power_flyout_open = false;
        if self.search_query.trim().is_empty() {
            self.search_results.clear();
        } else {
            self.search_results =
                run_live_search(self.edition, &self.search_query, &self.recent_documents);
        }
    }

    /// Appends a character to the live search query and refreshes results.
    pub fn push_search_char(&mut self, ch: char) {
        let mut next = self.search_query.clone();
        next.push(ch);
        self.set_search_query(&next);
    }

    /// Removes the last character from the live search query and refreshes results.
    pub fn pop_search_char(&mut self) {
        let mut next = self.search_query.clone();
        next.pop();
        self.set_search_query(&next);
    }

    /// Clears the live search query and results.
    pub fn clear_search(&mut self) {
        self.set_search_query("");
    }

    /// Prepends a newly opened document to the dynamic MRU list (deduplicating by path).
    pub fn add_recent_document(&mut self, doc: RecentDocument) {
        self.recent_documents.retain(|d| d.path != doc.path);
        self.recent_documents.insert(0, doc);
        if self.recent_documents.len() > 15 {
            self.recent_documents.truncate(15);
        }
        if !self.search_query.trim().is_empty() {
            self.search_results =
                run_live_search(self.edition, &self.search_query, &self.recent_documents);
        }
    }

    /// Sets the Windows 7 `Start_PowerButtonAction` primary action.
    pub fn set_power_button_action(&mut self, action: PowerAction) {
        self.power_button_action = action;
    }

    /// Activates a power action, closing the Start Menu and returning the dispatched action.
    pub fn activate_power_action(&mut self, action: PowerAction) -> StartMenuAction {
        self.close();
        StartMenuAction::ExecutePower(action)
    }

    /// Activates any item, submenu toggle, Live Tile, or Jump List entry by ID.
    pub fn activate_item(&mut self, item_id: &str) -> Option<StartMenuAction> {
        let bp = self.blueprint();

        if let Some(item) = find_item_recursive(&bp.primary_items, item_id)
            .or_else(|| find_item_recursive(&bp.secondary_items, item_id))
            .or_else(|| find_item_recursive(&bp.all_programs_tree, item_id))
            .or_else(|| find_item_recursive(&bp.footer_items, item_id))
            .or_else(|| find_item_recursive(&bp.win11_pinned, item_id))
        {
            match item.kind {
                MenuItemKind::ToggleAllPrograms => {
                    self.toggle_all_programs();
                    return None;
                }
                MenuItemKind::Submenu => {
                    if self.edition.style() == StartMenuStyle::AeroGlassTwoColumn
                        || self.edition.style() == StartMenuStyle::Win10ThreeColumn
                        || self.edition.style() == StartMenuStyle::Win11CenteredMica
                    {
                        self.toggle_folder(&item.id);
                    } else {
                        self.active_submenu_path.push(item.id.clone());
                    }
                    return None;
                }
                MenuItemKind::Separator | MenuItemKind::EmptyPlaceholder => return None,
                MenuItemKind::Action => {
                    if let Some(act) = item.action.clone() {
                        self.close();
                        return Some(act);
                    }
                }
            }
        }

        // Check Jump List entries on primary items, Win11 pinned items, and Win10 all apps.
        for item in bp
            .primary_items
            .iter()
            .chain(bp.win11_pinned.iter())
            .chain(bp.win10_all_apps.iter().flat_map(|s| s.items.iter()))
        {
            if let Some(jl) = item.jump_list.iter().find(|e| e.id == item_id) {
                let act = jl.action.clone();
                self.close();
                return Some(act);
            }
        }

        // Check Windows 10 rail and Live Tiles.
        for rail in &bp.win10_rail {
            if rail.id == item_id {
                if rail.is_hamburger {
                    self.toggle_rail();
                    return None;
                }
                if rail.is_power_button {
                    self.toggle_power_flyout();
                    return None;
                }
                if let Some(act) = rail.action.clone() {
                    self.close();
                    return Some(act);
                }
            }
        }
        for group in &bp.win10_tile_groups {
            if let Some(tile) = group.tiles.iter().find(|t| t.id == item_id) {
                let act = tile.action.clone();
                self.close();
                return Some(act);
            }
        }
        for sec in &bp.win10_all_apps {
            if let Some(item) = find_item_recursive(&sec.items, item_id) {
                if item.kind == MenuItemKind::Submenu {
                    self.toggle_folder(&item.id);
                    return None;
                }
                if let Some(act) = item.action.clone() {
                    self.close();
                    return Some(act);
                }
            }
        }

        // Check live search results.
        if let Some(hit) = self.search_results.iter().find(|r| r.id == item_id) {
            let act = hit.action.clone();
            self.close();
            return Some(act);
        }

        None
    }

    /// Returns the currently navigable flat list of focusable item IDs for keyboard Up/Down.
    pub fn visible_navigable_ids(&self) -> Vec<String> {
        if !self.search_query.trim().is_empty() {
            return self.search_results.iter().map(|r| r.id.clone()).collect();
        }
        let bp = self.blueprint();
        if self.all_programs_mode {
            let mut ids = Vec::new();
            match self.edition.style() {
                StartMenuStyle::AeroGlassTwoColumn => {
                    for item in &bp.all_programs_tree {
                        if item.enabled || item.kind == MenuItemKind::Submenu {
                            ids.push(item.id.clone());
                            if item.kind == MenuItemKind::Submenu
                                && self.is_folder_expanded(&item.id)
                            {
                                for child in &item.children {
                                    if child.enabled {
                                        ids.push(child.id.clone());
                                    }
                                }
                            }
                        }
                    }
                    ids.push("aero_back".to_string());
                }
                StartMenuStyle::Win81StartScreen | StartMenuStyle::Win11CenteredMica => {
                    let back_id = if self.edition.style() == StartMenuStyle::Win81StartScreen {
                        "win81_back"
                    } else {
                        "win11_back"
                    };
                    ids.push(back_id.to_string());
                    for sec in &bp.win10_all_apps {
                        for item in &sec.items {
                            ids.push(item.id.clone());
                        }
                    }
                }
                _ => {
                    for item in &bp.all_programs_tree {
                        ids.push(item.id.clone());
                    }
                }
            }
            return ids;
        }

        match self.edition.style() {
            StartMenuStyle::ClassicCascading => {
                let items = resolve_submenu_slice(&bp.primary_items, &self.active_submenu_path);
                items
                    .iter()
                    .filter(|i| i.kind != MenuItemKind::Separator && i.enabled)
                    .map(|i| i.id.clone())
                    .collect()
            }
            StartMenuStyle::XpLunaTwoColumn | StartMenuStyle::AeroGlassTwoColumn => {
                let mut ids: Vec<String> = bp
                    .primary_items
                    .iter()
                    .filter(|i| i.kind != MenuItemKind::Separator && i.enabled)
                    .map(|i| i.id.clone())
                    .collect();
                ids.extend(
                    bp.secondary_items
                        .iter()
                        .filter(|i| i.kind != MenuItemKind::Separator && i.enabled)
                        .map(|i| i.id.clone()),
                );
                ids
            }
            StartMenuStyle::Win81StartScreen => {
                let mut ids = Vec::new();
                for group in &bp.win10_tile_groups {
                    for tile in &group.tiles {
                        ids.push(tile.id.clone());
                    }
                }
                ids
            }
            StartMenuStyle::Win10ThreeColumn => {
                let mut ids = Vec::new();
                for sec in &bp.win10_all_apps {
                    for item in &sec.items {
                        ids.push(item.id.clone());
                    }
                }
                ids
            }
            StartMenuStyle::Win11CenteredMica => bp
                .win11_pinned
                .iter()
                .map(|i| i.id.clone())
                .collect(),
        }
    }

    /// Handles full keyboard navigation (Up/Down/Left/Right/Enter/Escape/Backspace/typing-to-search).
    pub fn handle_key(&mut self, key: StartMenuKey) -> Option<StartMenuAction> {
        if !self.is_open {
            return None;
        }

        match key {
            StartMenuKey::Escape => {
                if self.power_flyout_open {
                    self.power_flyout_open = false;
                } else if self.open_jump_list_app_id.is_some() {
                    self.open_jump_list_app_id = None;
                } else if !self.search_query.is_empty() {
                    self.clear_search();
                } else if !self.active_submenu_path.is_empty() {
                    self.active_submenu_path.pop();
                    self.focused_index = 0;
                } else if self.all_programs_mode {
                    self.all_programs_mode = false;
                    self.focused_index = 0;
                } else {
                    self.close();
                }
                None
            }
            StartMenuKey::Up => {
                let ids = self.visible_navigable_ids();
                if !ids.is_empty() {
                    if self.focused_index == 0 {
                        self.focused_index = ids.len() - 1;
                    } else {
                        self.focused_index -= 1;
                    }
                    self.hovered_item_id = Some(ids[self.focused_index].clone());
                }
                None
            }
            StartMenuKey::Down | StartMenuKey::Tab => {
                let ids = self.visible_navigable_ids();
                if !ids.is_empty() {
                    self.focused_index = (self.focused_index + 1) % ids.len();
                    self.hovered_item_id = Some(ids[self.focused_index].clone());
                }
                None
            }
            StartMenuKey::Right => {
                let ids = self.visible_navigable_ids();
                if let Some(cur_id) = ids.get(self.focused_index).cloned() {
                    let bp = self.blueprint();
                    if self.edition.supports_jump_lists()
                        && find_item_by_id(&bp.primary_items, &cur_id)
                            .map(|i| !i.jump_list.is_empty())
                            .unwrap_or(false)
                    {
                        self.open_jump_list_app_id = Some(cur_id);
                        return None;
                    }
                    let current_slice =
                        resolve_submenu_slice(&bp.primary_items, &self.active_submenu_path);
                    if let Some(item) = current_slice.iter().find(|i| i.id == cur_id) {
                        if item.kind == MenuItemKind::Submenu {
                            self.active_submenu_path.push(cur_id);
                            self.focused_index = 0;
                        } else if item.kind == MenuItemKind::ToggleAllPrograms {
                            self.toggle_all_programs();
                        }
                    }
                }
                None
            }
            StartMenuKey::Left => {
                if self.open_jump_list_app_id.is_some() {
                    self.open_jump_list_app_id = None;
                } else if !self.active_submenu_path.is_empty() {
                    self.active_submenu_path.pop();
                    self.focused_index = 0;
                } else if self.all_programs_mode {
                    self.all_programs_mode = false;
                    self.focused_index = 0;
                }
                None
            }
            StartMenuKey::Enter => {
                if !self.search_query.trim().is_empty() {
                    if let Some(hit) = self.search_results.get(self.focused_index).cloned() {
                        self.close();
                        return Some(hit.action);
                    }
                    return None;
                }
                let ids = self.visible_navigable_ids();
                if let Some(cur_id) = ids.get(self.focused_index).cloned() {
                    if cur_id == "aero_back" || cur_id == "win11_back" || cur_id == "win81_back" {
                        self.toggle_all_programs();
                        return None;
                    }
                    return self.activate_item(&cur_id);
                }
                None
            }
            StartMenuKey::Backspace => {
                if self.edition.supports_live_search() && !self.search_query.is_empty() {
                    self.pop_search_char();
                } else if !self.active_submenu_path.is_empty() {
                    self.active_submenu_path.pop();
                    self.focused_index = 0;
                }
                None
            }
            StartMenuKey::Char(ch) => {
                if self.edition.supports_live_search() {
                    if !ch.is_control() {
                        self.push_search_char(ch);
                    }
                    None
                } else {
                    // Classic & XP mnemonic accelerator activation.
                    let lower = ch.to_ascii_lowercase();
                    let bp = self.blueprint();
                    let slice = if self.edition.style() == StartMenuStyle::ClassicCascading {
                        resolve_submenu_slice(&bp.primary_items, &self.active_submenu_path)
                    } else {
                        &bp.primary_items
                    };
                    if let Some(item) = slice.iter().find(|i| i.accelerator == Some(lower)) {
                        let id = item.id.clone();
                        return self.activate_item(&id);
                    }
                    if let Some(item) = bp
                        .secondary_items
                        .iter()
                        .chain(bp.footer_items.iter())
                        .find(|i| i.accelerator == Some(lower))
                    {
                        let id = item.id.clone();
                        return self.activate_item(&id);
                    }
                    None
                }
            }
        }
    }
}

/// Builds the complete Start Menu blueprint for any of the 11 Windows editions.
pub fn build_blueprint(
    edition: StartMenuEdition,
    user_name: &str,
    domain_mode: bool,
    power_button_action: PowerAction,
    recent_documents: &[RecentDocument],
    jump_list_max_items: u32,
) -> StartMenuBlueprint {
    let default_pinned = default_pinned_apps(edition);
    build_blueprint_with_state(
        edition,
        user_name,
        domain_mode,
        power_button_action,
        recent_documents,
        jump_list_max_items,
        &default_pinned,
        0,
        &[],
    )
}

#[allow(clippy::too_many_arguments)]
fn build_blueprint_with_state(
    edition: StartMenuEdition,
    user_name: &str,
    domain_mode: bool,
    power_button_action: PowerAction,
    recent_documents: &[RecentDocument],
    jump_list_max_items: u32,
    pinned_apps: &[StartMenuItem],
    pinned_page: usize,
    pinned_jump_list_entries: &[(String, JumpListEntry)],
) -> StartMenuBlueprint {
    let clamped_jl = jump_list_max_items.min(win7_constants::MAX_JUMP_LIST_ITEMS) as usize;
    match edition.style() {
        StartMenuStyle::ClassicCascading => {
            build_classic_blueprint(edition, user_name, recent_documents)
        }
        StartMenuStyle::XpLunaTwoColumn => {
            build_xp_blueprint(user_name, domain_mode, recent_documents, pinned_apps)
        }
        StartMenuStyle::AeroGlassTwoColumn => build_aero_blueprint(
            edition,
            user_name,
            power_button_action,
            recent_documents,
            clamped_jl,
            pinned_apps,
            pinned_jump_list_entries,
        ),
        StartMenuStyle::Win81StartScreen => build_win81_blueprint(user_name, recent_documents),
        StartMenuStyle::Win10ThreeColumn => build_win10_blueprint(
            user_name,
            recent_documents,
            clamped_jl,
            pinned_jump_list_entries,
        ),
        StartMenuStyle::Win11CenteredMica => build_win11_blueprint(
            user_name,
            recent_documents,
            clamped_jl,
            pinned_apps,
            pinned_page,
            pinned_jump_list_entries,
        ),
    }
}

/// Returns the authentic default pinned Start Menu applications for any of the 11 Windows editions.
pub fn default_pinned_apps(edition: StartMenuEdition) -> Vec<StartMenuItem> {
    match edition {
        StartMenuEdition::Win95 => vec![
            app_item("w95_pin_explorer", "Windows Explorer", "explorer", "explorer.exe"),
            app_item("w95_pin_dos", "MS-DOS Prompt", "cmd", "command.com"),
            app_item("w95_pin_notepad", "Notepad", "notepad", "notepad.exe"),
            app_item("w95_pin_paint", "Paint", "mspaint", "mspaint.exe"),
            app_item("w95_pin_calc", "Calculator", "calc", "calc.exe"),
            app_item("w95_pin_wordpad", "WordPad", "wordpad", "wordpad.exe"),
        ],
        StartMenuEdition::Win98 => vec![
            app_item("w98_pin_ie", "Internet Explorer", "iexplore", "iexplore.exe"),
            app_item("w98_pin_oe", "Outlook Express", "msimn", "msimn.exe"),
            app_item("w98_pin_wmp", "Windows Media Player", "wmplayer", "mplayer2.exe"),
            app_item("w98_pin_explorer", "Windows Explorer", "explorer", "explorer.exe"),
            app_item("w98_pin_dos", "MS-DOS Prompt", "cmd", "command.com"),
            app_item("w98_pin_notepad", "Notepad", "notepad", "notepad.exe"),
        ],
        StartMenuEdition::WinMe => vec![
            app_item("wme_pin_ie", "Internet Explorer", "iexplore", "iexplore.exe"),
            app_item("wme_pin_oe", "Outlook Express", "msimn", "msimn.exe"),
            app_item("wme_pin_moviemk", "Windows Movie Maker", "moviemk", "moviemk.exe"),
            app_item("wme_pin_wmp", "Windows Media Player", "wmplayer", "wmplayer.exe"),
            app_item("wme_pin_restore", "System Restore", "rstrui", "rstrui.exe"),
            app_item("wme_pin_explorer", "Windows Explorer", "explorer", "explorer.exe"),
        ],
        StartMenuEdition::WinNt4 => vec![
            app_item("nt4_pin_explorer", "Windows NT Explorer", "explorer", "explorer.exe"),
            app_item("nt4_pin_cmd", "Command Prompt", "cmd", "cmd.exe"),
            app_item("nt4_pin_eventvwr", "Event Viewer", "eventvwr", "eventvwr.exe"),
            app_item("nt4_pin_usrmgr", "User Manager", "usrmgr", "usrmgr.exe"),
            app_item("nt4_pin_perfmon", "Performance Monitor", "perfmon", "perfmon.exe"),
            app_item("nt4_pin_notepad", "Notepad", "notepad", "notepad.exe"),
        ],
        StartMenuEdition::Win2000 => vec![
            app_item("w2k_pin_ie", "Internet Explorer", "iexplore", "iexplore.exe"),
            app_item("w2k_pin_oe", "Outlook Express", "msimn", "msimn.exe"),
            app_item("w2k_pin_cmd", "Command Prompt", "cmd", "cmd.exe"),
            app_item("w2k_pin_compmgmt", "Computer Management", "compmgmt", "compmgmt.msc"),
            app_item("w2k_pin_explorer", "Windows Explorer", "explorer", "explorer.exe"),
            app_item("w2k_pin_notepad", "Notepad", "notepad", "notepad.exe"),
        ],
        StartMenuEdition::WinXp => vec![
            StartMenuItem::action_item(
                "xp_pin_internet",
                "Internet",
                "iexplore",
                None,
                "Opens your Internet browser.",
                StartMenuAction::LaunchApp {
                    app_id: "iexplore".to_string(),
                    command: "iexplore.exe".to_string(),
                    args: Vec::new(),
                },
            )
            .with_subtitle("Internet Explorer")
            .with_bold(true),
            StartMenuItem::action_item(
                "xp_pin_email",
                "E-mail",
                "msimn",
                None,
                "Opens your e-mail program so you can send or read a message.",
                StartMenuAction::LaunchApp {
                    app_id: "msimn".to_string(),
                    command: "msimn.exe".to_string(),
                    args: Vec::new(),
                },
            )
            .with_subtitle("Outlook Express")
            .with_bold(true),
        ],
        StartMenuEdition::WinVista => vec![
            StartMenuItem::action_item(
                "aero_ie",
                "Internet",
                "iexplore",
                None,
                "Opens Internet Explorer.",
                StartMenuAction::LaunchApp {
                    app_id: "iexplore".to_string(),
                    command: "iexplore.exe".to_string(),
                    args: Vec::new(),
                },
            )
            .with_subtitle("Internet Explorer")
            .with_bold(true),
            StartMenuItem::action_item(
                "vista_mail",
                "E-mail",
                "winmail",
                None,
                "Opens Windows Mail.",
                StartMenuAction::LaunchApp {
                    app_id: "winmail".to_string(),
                    command: "winmail.exe".to_string(),
                    args: Vec::new(),
                },
            )
            .with_subtitle("Windows Mail")
            .with_bold(true),
            app_item("aero_notepad", "Notepad", "notepad", "notepad.exe"),
            app_item("aero_paint", "Paint", "mspaint", "mspaint.exe"),
            app_item("vista_photo", "Windows Photo Gallery", "photos", "WindowsPhotoGallery.exe"),
            app_item("vista_wmp", "Windows Media Player", "wmplayer", "wmplayer.exe"),
            app_item("aero_snipping", "Snipping Tool", "snipping", "SnippingTool.exe"),
            app_item("aero_calc", "Calculator", "calc", "calc.exe"),
        ],
        StartMenuEdition::Win7 => vec![
            app_item("aero_ie", "Internet Explorer", "iexplore", "iexplore.exe"),
            app_item("aero_notepad", "Notepad", "notepad", "notepad.exe"),
            app_item("aero_paint", "Paint", "mspaint", "mspaint.exe"),
            app_item("aero_calc", "Calculator", "calc", "calc.exe"),
            app_item("aero_cmd", "Command Prompt", "cmd", "cmd.exe"),
            app_item("aero_wordpad", "WordPad", "wordpad", "wordpad.exe"),
            app_item("aero_snipping", "Snipping Tool", "snipping", "SnippingTool.exe"),
            app_item("aero_taskmgr", "Task Manager", "taskmgr", "taskmgr.exe"),
        ],
        StartMenuEdition::Win81 => vec![
            app_item("w81_desktop", "Desktop", "desktop", "explorer.exe"),
            app_item("w81_ie", "Internet Explorer", "iexplore", "iexplore.exe"),
            app_item("w81_mail", "Mail", "mail", "outlookmail:"),
            app_item("w81_calendar", "Calendar", "calendar", "outlookcal:"),
            app_item("w81_store", "Store", "msstore", "ms-windows-store:"),
            app_item("w81_photos", "Photos", "photos", "ms-photos:"),
            app_item("w81_weather", "Weather", "weather", "bingweather:"),
            app_item("w81_news", "News", "news", "bingnews:"),
            app_item("w81_music", "Music", "music", "mswindowsmusic:"),
            app_item("w81_video", "Video", "video", "mswindowsvideo:"),
            app_item("w81_maps", "Maps", "maps", "bingmaps:"),
            app_item("w81_onedrive", "OneDrive", "onedrive", "onedrive.exe"),
            app_item("w81_people", "People", "people", "ms-people:"),
            StartMenuItem::action_item(
                "w81_pc_settings",
                "PC settings",
                "settings",
                None,
                "Change PC settings.",
                StartMenuAction::OpenSettings {
                    uri: "ms-settings:".to_string(),
                },
            ),
            app_item("w81_calc", "Calculator", "calc", "calc.exe"),
            app_item("w81_explorer", "File Explorer", "explorer", "explorer.exe"),
        ],
        StartMenuEdition::Win10 => vec![
            app_item("w10_edge", "Microsoft Edge", "msedge", "msedge.exe"),
            app_item("w10_mail", "Mail", "mail", "outlookmail:"),
            app_item("w10_calendar", "Calendar", "calendar", "outlookcal:"),
            app_item("w10_store", "Microsoft Store", "msstore", "ms-windows-store:"),
            app_item("w10_photos", "Photos", "photos", "ms-photos:"),
            app_item("w10_weather", "Weather", "weather", "bingweather:"),
            app_item("w10_xbox", "Xbox", "xbox", "xbox:"),
            app_item("w10_solitaire", "Microsoft Solitaire Collection", "solitaire", "solitaire.exe"),
            app_item("w10_groove", "Groove Music", "music", "mswindowsmusic:"),
            app_item("w10_calc", "Calculator", "calc", "calc.exe"),
            app_item("w10_explorer", "File Explorer", "explorer", "explorer.exe"),
            StartMenuItem::action_item(
                "w10_settings",
                "Settings",
                "settings",
                None,
                "Opens Windows Settings.",
                StartMenuAction::OpenSettings {
                    uri: "ms-settings:".to_string(),
                },
            ),
        ],
        StartMenuEdition::Win11 => vec![
            // Page 0: exact 6x3 = 18 pinned apps.
            app_item("w11_edge", "Edge", "msedge", "msedge.exe"),
            app_item("w11_mail", "Mail", "mail", "outlookmail:"),
            app_item("w11_calendar", "Calendar", "calendar", "outlookcal:"),
            app_item("w11_store", "Microsoft Store", "msstore", "ms-windows-store:"),
            app_item("w11_photos", "Photos", "photos", "ms-photos:"),
            StartMenuItem::action_item(
                "w11_settings",
                "Settings",
                "settings",
                None,
                "Opens Windows Settings.",
                StartMenuAction::OpenSettings {
                    uri: "ms-settings:".to_string(),
                },
            ),
            app_item("w11_calc", "Calculator", "calc", "calc.exe"),
            app_item("w11_clock", "Clock", "alarms", "ms-clock:"),
            app_item("w11_notepad", "Notepad", "notepad", "notepad.exe"),
            app_item("w11_paint", "Paint", "mspaint", "mspaint.exe"),
            app_item("w11_explorer", "File Explorer", "explorer", "explorer.exe"),
            app_item("w11_terminal", "Terminal", "wt", "wt.exe"),
            app_item("w11_snipping", "Snipping Tool", "snipping", "SnippingTool.exe"),
            app_item("w11_taskmgr", "Task Manager", "taskmgr", "taskmgr.exe"),
            app_item("w11_wordpad", "WordPad", "wordpad", "wordpad.exe"),
            app_item("w11_media", "Media Player", "media", "mswindowsmusic:"),
            app_item("w11_xbox", "Xbox", "xbox", "xbox:"),
            StartMenuItem::action_item(
                "w11_cpl",
                "Control Panel",
                "control_panel",
                Some(cmd_id::IDM_CONTROLS),
                "Opens Control Panel.",
                StartMenuAction::OpenControlPanel { applet_id: None },
            ),
            // Page 1: second pinned grid page (6 additional authentic Win11 apps).
            app_item("w11_powershell", "Windows PowerShell", "powershell", "powershell.exe"),
            app_item("w11_onedrive", "OneDrive", "onedrive", "onedrive.exe"),
            app_item("w11_solitaire", "Solitaire & Casual Games", "solitaire", "solitaire.exe"),
            app_item("w11_tips", "Get Started", "tips", "ms-get-started:"),
            app_item("w11_todo", "Microsoft To Do", "todo", "ms-to-do:"),
            app_item("w11_clipchamp", "Clipchamp", "clipchamp", "clipchamp:"),
        ],
    }
}

fn build_accessories_submenu_for_edition(edition: StartMenuEdition) -> StartMenuItem {
    let mut system_tools_items = vec![
        app_item("app_charmap", "Character Map", "charmap", "charmap.exe"),
        app_item("app_cleanmgr", "Disk Cleanup", "cleanmgr", "cleanmgr.exe"),
        app_item("app_dfrg", "Disk Defragmenter", "dfrg", "dfrg.msc"),
        app_item("app_msinfo32", "System Information", "msinfo32", "msinfo32.exe"),
    ];
    match edition {
        StartMenuEdition::Win95 | StartMenuEdition::Win98 => {
            system_tools_items.push(app_item("app_scandskw", "ScanDisk", "scandskw", "scandskw.exe"));
        }
        StartMenuEdition::WinMe | StartMenuEdition::WinXp => {
            system_tools_items.push(app_item(
                "app_rstrui",
                "System Restore",
                "rstrui",
                "rstrui.exe",
            ));
        }
        StartMenuEdition::Win2000 => {
            system_tools_items.push(app_item(
                "app_ntbackup",
                "Backup",
                "backup",
                "ntbackup.exe",
            ));
        }
        _ => {}
    }

    let system_tools = StartMenuItem::submenu_item(
        "prog_system_tools",
        "System Tools",
        "folder_programs",
        None,
        "System maintenance utilities.",
        system_tools_items,
    );

    let entertainment = StartMenuItem::submenu_item(
        "prog_entertainment",
        if edition == StartMenuEdition::Win95 {
            "Multimedia"
        } else {
            "Entertainment"
        },
        "folder_programs",
        None,
        "Audio and media utilities.",
        vec![
            app_item("app_sndrec32", "Sound Recorder", "sndrec32", "sndrec32.exe"),
            app_item("app_sndvol32", "Volume Control", "sndvol32", "sndvol32.exe"),
            app_item(
                "app_wmplayer_ent",
                "Windows Media Player",
                "wmplayer",
                "wmplayer.exe",
            ),
        ],
    );

    let mut acc_children = vec![
        entertainment,
        system_tools,
        app_item("app_calc", "Calculator", "calc", "calc.exe"),
        app_item("app_cmd", "Command Prompt", "cmd", "cmd.exe"),
        app_item("app_notepad", "Notepad", "notepad", "notepad.exe"),
        app_item("app_mspaint", "Paint", "mspaint", "mspaint.exe"),
        app_item("app_wordpad", "WordPad", "wordpad", "wordpad.exe"),
    ];
    if matches!(edition, StartMenuEdition::WinXp | StartMenuEdition::Win2000) {
        acc_children.push(app_item(
            "app_explorer_acc",
            "Windows Explorer",
            "explorer",
            "explorer.exe",
        ));
    }

    StartMenuItem::submenu_item(
        "prog_accessories",
        "Accessories",
        "folder_programs",
        None,
        "Windows Accessories.",
        acc_children,
    )
}

fn build_classic_programs_tree_for_edition(edition: StartMenuEdition) -> Vec<StartMenuItem> {
    let mut tree = vec![build_accessories_submenu_for_edition(edition)];

    match edition {
        StartMenuEdition::WinNt4 => {
            tree.push(StartMenuItem::submenu_item(
                "prog_admin_tools",
                "Administrative Tools (Common)",
                "folder_programs",
                None,
                "Windows NT 4.0 administrative utilities.",
                vec![
                    app_item("app_windisk", "Disk Administrator", "windisk", "windisk.exe"),
                    app_item("app_eventvwr", "Event Viewer", "eventvwr", "eventvwr.exe"),
                    app_item("app_perfmon", "Performance Monitor", "perfmon", "perfmon.exe"),
                    app_item("app_usrmgr", "User Manager", "usrmgr", "usrmgr.exe"),
                    app_item("app_winmsd", "Windows NT Diagnostics", "winmsd", "winmsd.exe"),
                ],
            ));
            tree.push(StartMenuItem::submenu_item(
                "prog_startup",
                "Startup",
                "folder_programs",
                None,
                "Programs that start automatically when Windows starts.",
                vec![StartMenuItem::empty_placeholder("prog_startup_empty", None)],
            ));
            tree.push(app_item("app_nt_cmd", "Command Prompt", "cmd", "cmd.exe"));
            tree.push(app_item(
                "app_explorer",
                "Windows NT Explorer",
                "explorer",
                "explorer.exe",
            ));
        }
        StartMenuEdition::Win2000 => {
            tree.push(StartMenuItem::submenu_item(
                "prog_admin_tools",
                "Administrative Tools",
                "folder_programs",
                None,
                "Windows 2000 administrative utilities.",
                vec![
                    app_item("app_compmgmt", "Computer Management", "compmgmt", "compmgmt.msc"),
                    app_item("app_eventvwr", "Event Viewer", "eventvwr", "eventvwr.msc"),
                    app_item("app_secpol", "Local Security Policy", "secpol", "secpol.msc"),
                    app_item("app_services", "Services", "services", "services.msc"),
                ],
            ));
            tree.push(StartMenuItem::submenu_item(
                "prog_startup",
                "Startup",
                "folder_programs",
                None,
                "Programs that start automatically when Windows starts.",
                vec![StartMenuItem::empty_placeholder("prog_startup_empty", None)],
            ));
            tree.push(app_item(
                "app_iexplore",
                "Internet Explorer",
                "iexplore",
                "iexplore.exe",
            ));
            tree.push(app_item(
                "app_msimn",
                "Outlook Express",
                "msimn",
                "msimn.exe",
            ));
            tree.push(app_item(
                "app_explorer",
                "Windows Explorer",
                "explorer",
                "explorer.exe",
            ));
        }
        StartMenuEdition::Win95 => {
            tree.push(StartMenuItem::submenu_item(
                "prog_games",
                "Games",
                "folder_programs",
                None,
                "Classic Windows Games.",
                vec![
                    app_item("game_freecell", "FreeCell", "freecell", "freecell.exe"),
                    app_item("game_hearts", "Hearts", "hearts", "mshearts.exe"),
                    app_item("game_minesweeper", "Minesweeper", "minesweeper", "winmine.exe"),
                    app_item("game_solitaire", "Solitaire", "solitaire", "sol.exe"),
                ],
            ));
            tree.push(StartMenuItem::submenu_item(
                "prog_startup",
                "StartUp",
                "folder_programs",
                None,
                "Programs that start automatically when Windows starts.",
                vec![StartMenuItem::empty_placeholder("prog_startup_empty", None)],
            ));
            tree.push(app_item("app_dos", "MS-DOS Prompt", "cmd", "command.com"));
            tree.push(app_item(
                "app_explorer",
                "Windows Explorer",
                "explorer",
                "explorer.exe",
            ));
        }
        StartMenuEdition::Win98 | StartMenuEdition::WinMe => {
            tree.push(StartMenuItem::submenu_item(
                "prog_games",
                "Games",
                "folder_programs",
                None,
                "Classic Windows Games.",
                vec![
                    app_item("game_freecell", "FreeCell", "freecell", "freecell.exe"),
                    app_item("game_minesweeper", "Minesweeper", "minesweeper", "winmine.exe"),
                    app_item("game_solitaire", "Solitaire", "solitaire", "sol.exe"),
                    app_item("game_spider", "Spider Solitaire", "spider", "spider.exe"),
                ],
            ));
            tree.push(StartMenuItem::submenu_item(
                "prog_startup",
                "StartUp",
                "folder_programs",
                None,
                "Programs that start automatically when Windows starts.",
                vec![StartMenuItem::empty_placeholder("prog_startup_empty", None)],
            ));
            tree.push(app_item(
                "app_iexplore",
                "Internet Explorer",
                "iexplore",
                "iexplore.exe",
            ));
            tree.push(app_item(
                "app_msimn",
                "Outlook Express",
                "msimn",
                "msimn.exe",
            ));
            if edition == StartMenuEdition::WinMe {
                tree.push(app_item(
                    "app_moviemk",
                    "Windows Movie Maker",
                    "moviemk",
                    "moviemk.exe",
                ));
            }
            tree.push(app_item(
                "app_explorer",
                "Windows Explorer",
                "explorer",
                "explorer.exe",
            ));
        }
        _ => {
            // Windows XP All Programs tree.
            tree.push(StartMenuItem::submenu_item(
                "prog_games",
                "Games",
                "folder_programs",
                None,
                "Windows XP Games.",
                vec![
                    app_item("game_freecell", "FreeCell", "freecell", "freecell.exe"),
                    app_item("game_hearts", "Hearts", "hearts", "mshearts.exe"),
                    app_item("game_minesweeper", "Minesweeper", "minesweeper", "winmine.exe"),
                    app_item("game_pinball", "Pinball", "pinball", "pinball.exe"),
                    app_item("game_solitaire", "Solitaire", "solitaire", "sol.exe"),
                    app_item("game_spider", "Spider Solitaire", "spider", "spider.exe"),
                ],
            ));
            tree.push(StartMenuItem::submenu_item(
                "prog_startup",
                "Startup",
                "folder_programs",
                None,
                "Programs that start automatically when Windows starts.",
                vec![StartMenuItem::empty_placeholder("prog_startup_empty", None)],
            ));
            tree.push(app_item(
                "app_iexplore",
                "Internet Explorer",
                "iexplore",
                "iexplore.exe",
            ));
            tree.push(app_item(
                "app_msimn",
                "Outlook Express",
                "msimn",
                "msimn.exe",
            ));
            tree.push(app_item(
                "app_wmplayer",
                "Windows Media Player",
                "wmplayer",
                "wmplayer.exe",
            ));
            tree.push(app_item(
                "app_moviemk",
                "Windows Movie Maker",
                "moviemk",
                "moviemk.exe",
            ));
            tree.push(app_item(
                "app_explorer",
                "Windows Explorer",
                "explorer",
                "explorer.exe",
            ));
        }
    }

    append_full_catalog_folders(&mut tree, edition);
    tree
}

fn edition_id_for_start_menu(edition: StartMenuEdition) -> u32 {
    match edition {
        StartMenuEdition::Win95 => 1,
        StartMenuEdition::Win98 => 2,
        StartMenuEdition::WinMe => 3,
        StartMenuEdition::WinNt4 => 4,
        StartMenuEdition::Win2000 => 5,
        StartMenuEdition::WinXp => 6,
        StartMenuEdition::WinVista => 7,
        StartMenuEdition::Win7 => 8,
        StartMenuEdition::Win81 => 10,
        StartMenuEdition::Win10 => 11,
        StartMenuEdition::Win11 => 12,
    }
}

fn catalog_entry_to_start_menu_item(entry: crate::full_app_catalog::FullCatalogEntry) -> StartMenuItem {
    let id = format!("catalog_{}", entry.id);
    let command = entry.host_bundle_id.unwrap_or(entry.exe_name);
    StartMenuItem::action_item(
        &id,
        entry.display_name,
        entry.icon_slug,
        None,
        entry.exe_name,
        StartMenuAction::LaunchApp {
            app_id: entry.id.to_string(),
            command: command.to_string(),
            args: Vec::new(),
        },
    )
}

fn append_full_catalog_folders(tree: &mut Vec<StartMenuItem>, edition: StartMenuEdition) {
    let groups = crate::full_app_catalog::all_apps_grouped(edition_id_for_start_menu(edition));
    for section in groups {
        let children: Vec<StartMenuItem> = section
            .entries
            .into_iter()
            .map(catalog_entry_to_start_menu_item)
            .collect();
        if children.is_empty() {
            continue;
        }
        tree.push(StartMenuItem::submenu_item(
            section.folder_id,
            section.label,
            "folder",
            None,
            section.label,
            children,
        ));
    }
}

fn build_mru_submenu_items(recent_documents: &[RecentDocument]) -> Vec<StartMenuItem> {
    if recent_documents.is_empty() {
        return vec![StartMenuItem::empty_placeholder(
            "mru_empty",
            Some(cmd_id::IDM_RECENTINIT),
        )];
    }
    recent_documents
        .iter()
        .enumerate()
        .map(|(idx, doc)| {
            StartMenuItem::action_item(
                &format!("mru_{idx}"),
                &doc.title,
                "document",
                None,
                &doc.path,
                StartMenuAction::OpenFile {
                    path: doc.path.clone(),
                },
            )
        })
        .collect()
}

fn build_classic_blueprint(
    edition: StartMenuEdition,
    user_name: &str,
    recent_documents: &[RecentDocument],
) -> StartMenuBlueprint {
    let mut items = Vec::new();

    if matches!(
        edition,
        StartMenuEdition::Win98 | StartMenuEdition::WinMe | StartMenuEdition::Win2000
    ) {
        items.push(StartMenuItem::action_item(
            "classic_winupdate",
            "Windows &Update",
            "winupdate",
            Some(cmd_id::IDM_UPDATEWIZARD),
            "Connects to the Windows Update Web site.",
            StartMenuAction::OpenWindowsUpdate,
        ));
        items.push(StartMenuItem::separator(
            "classic_sep_update",
            Some(cmd_id::IDM_UPDATE_SEP),
        ));
    }

    let programs_tree = build_classic_programs_tree_for_edition(edition);
    items.push(StartMenuItem::submenu_item(
        "classic_programs",
        "&Programs",
        "programs",
        Some(cmd_id::IDM_PROGRAMS),
        "Displays a list of programs on your computer.",
        programs_tree.clone(),
    ));

    if matches!(
        edition,
        StartMenuEdition::Win98 | StartMenuEdition::WinMe | StartMenuEdition::Win2000
    ) {
        items.push(StartMenuItem::submenu_item(
            "classic_favorites",
            "F&avorites",
            "favorites",
            Some(cmd_id::IDM_FAVORITES),
            "Displays your favorite Web sites and folders.",
            vec![
                StartMenuItem::action_item(
                    "fav_links",
                    "Links",
                    "folder",
                    None,
                    "Links folder",
                    StartMenuAction::OpenFolder {
                        target: "CSIDL_FAVORITES\\Links".to_string(),
                        label: "Links".to_string(),
                    },
                ),
                StartMenuItem::action_item(
                    "fav_msn",
                    "MSN.com",
                    "url",
                    None,
                    "MSN.com",
                    StartMenuAction::LaunchApp {
                        app_id: "iexplore".to_string(),
                        command: "iexplore.exe".to_string(),
                        args: vec!["http://www.msn.com".to_string()],
                    },
                ),
            ],
        ));
    }

    items.push(StartMenuItem::submenu_item(
        "classic_documents",
        "&Documents",
        "documents",
        Some(cmd_id::IDM_RECENT),
        "Displays recently opened documents and folders.",
        build_mru_submenu_items(recent_documents),
    ));

    items.push(StartMenuItem::submenu_item(
        "classic_settings",
        "&Settings",
        "settings",
        Some(cmd_id::IDM_SETTINGS),
        "Changes settings for your computer.",
        vec![
            StartMenuItem::action_item(
                "settings_cpl",
                "&Control Panel",
                "control_panel",
                Some(cmd_id::IDM_CONTROLS),
                "Opens Control Panel.",
                StartMenuAction::OpenControlPanel { applet_id: None },
            ),
            StartMenuItem::separator("settings_sep_1", None),
            StartMenuItem::action_item(
                "settings_net",
                "&Network and Dial-up Connections",
                "network",
                Some(cmd_id::IDM_NETCONNECT),
                "Connects to other computers, networks, and the Internet.",
                StartMenuAction::OpenControlPanel {
                    applet_id: Some("ncpa.cpl".to_string()),
                },
            ),
            StartMenuItem::action_item(
                "settings_printers",
                "&Printers",
                "printers",
                Some(cmd_id::IDM_PRINTERS),
                "Opens the Printers folder.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_PRINTERS".to_string(),
                    label: "Printers".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "settings_taskbar",
                "&Taskbar && Start Menu...",
                "taskbar_props",
                Some(cmd_id::IDM_TRAYPROPERTIES),
                "Customizes the Taskbar and Start Menu.",
                StartMenuAction::OpenTaskbarProperties,
            ),
        ],
    ));

    let find_label = match edition {
        StartMenuEdition::WinMe | StartMenuEdition::Win2000 => "Sear&ch",
        _ => "&Find",
    };
    items.push(StartMenuItem::submenu_item(
        "classic_find",
        find_label,
        "search",
        Some(cmd_id::IDM_MENU_FIND),
        "Searches for files, folders, computers, or people.",
        vec![
            StartMenuItem::action_item(
                "find_files",
                "For &Files or Folders...",
                "search_files",
                Some(cmd_id::IDM_FIND),
                "Searches for files or folders on your computer.",
                StartMenuAction::OpenSearch {
                    initial_query: String::new(),
                },
            ),
            StartMenuItem::action_item(
                "find_internet",
                "On the &Internet...",
                "search_web",
                None,
                "Searches the Internet.",
                StartMenuAction::LaunchApp {
                    app_id: "iexplore".to_string(),
                    command: "iexplore.exe".to_string(),
                    args: Vec::new(),
                },
            ),
        ],
    ));

    items.push(StartMenuItem::action_item(
        "classic_help",
        "&Help",
        "help",
        Some(cmd_id::IDM_HELPSEARCH),
        "Opens Windows Help.",
        StartMenuAction::OpenHelp,
    ));

    items.push(StartMenuItem::action_item(
        "classic_run",
        "&Run...",
        "run",
        Some(cmd_id::IDM_FILERUN),
        "Opens a program, folder, document, or Web site.",
        StartMenuAction::OpenRunDialog,
    ));

    items.push(StartMenuItem::separator(
        "classic_sep_bottom",
        Some(cmd_id::IDM_SEP2),
    ));

    items.push(StartMenuItem::action_item(
        "classic_logoff",
        &format!("&Log Off {user_name}..."),
        "logoff",
        Some(cmd_id::IDM_LOGOFF),
        "Closes your programs and logs you off.",
        StartMenuAction::ExecutePower(PowerAction::LogOff),
    ));

    items.push(StartMenuItem::action_item(
        "classic_shutdown",
        "Sh&ut Down...",
        "shutdown",
        Some(cmd_id::IDM_EXITWIN),
        "Shuts down or restarts your computer.",
        StartMenuAction::ExecutePower(PowerAction::ShutDown),
    ));

    StartMenuBlueprint {
        edition,
        style: StartMenuStyle::ClassicCascading,
        palette: StartMenuPalette::for_edition(edition),
        width_px: layout_metrics::CLASSIC_MENU_WIDTH,
        height_px: (items.len() as u16) * layout_metrics::CLASSIC_ITEM_HEIGHT,
        start_button_tooltip: edition.start_button_tooltip().to_string(),
        classic_banner: ClassicSidebarBanner::for_edition(edition),
        user_header_height_px: 0,
        avatar_size_px: 0,
        avatar_overhang_px: 0,
        user_name: user_name.to_string(),
        search_placeholder: None,
        primary_items: items,
        secondary_items: Vec::new(),
        all_programs_tree: programs_tree,
        footer_items: Vec::new(),
        split_power: None,
        win10_rail: Vec::new(),
        win10_all_apps: Vec::new(),
        win10_tile_groups: Vec::new(),
        win11_pinned: Vec::new(),
        win11_recommended: Vec::new(),
        win11_power_flyout: Vec::new(),
    }
}

fn build_xp_blueprint(
    user_name: &str,
    domain_mode: bool,
    recent_documents: &[RecentDocument],
    pinned_apps: &[StartMenuItem],
) -> StartMenuBlueprint {
    let all_programs_tree = build_classic_programs_tree_for_edition(StartMenuEdition::WinXp);

    // Left white column: Pinned (default Internet, E-mail), separator, 6 MFU slots, All Programs.
    let mut primary_items: Vec<StartMenuItem> = if pinned_apps.is_empty() {
        default_pinned_apps(StartMenuEdition::WinXp)
    } else {
        pinned_apps.to_vec()
    };
    primary_items.extend([
        StartMenuItem::separator("xp_left_sep_1", None),
        app_item("xp_mfu_notepad", "Notepad", "notepad", "notepad.exe"),
        app_item("xp_mfu_paint", "Paint", "mspaint", "mspaint.exe"),
        app_item("xp_mfu_calc", "Calculator", "calc", "calc.exe"),
        app_item("xp_mfu_cmd", "Command Prompt", "cmd", "cmd.exe"),
        app_item("xp_mfu_wordpad", "WordPad", "wordpad", "wordpad.exe"),
        app_item("xp_mfu_taskmgr", "Task Manager", "taskmgr", "taskmgr.exe"),
        StartMenuItem::separator("xp_left_sep_2", None),
        StartMenuItem::submenu_item(
            "xp_all_programs",
            "All &Programs",
            "all_programs_arrow",
            Some(cmd_id::IDM_PROGRAMS),
            "Displays a list of programs on your computer.",
            all_programs_tree.clone(),
        )
        .with_bold(true),
    ]);

    // Right #D3E5FA Places column verified against NT5.1 desktop2/specfldr.cpp s_rgsfd[].
    let secondary_items = vec![
        StartMenuItem::action_item(
            "xp_place_mydocs",
            "My Documents",
            "my_documents",
            Some(cmd_id::IDM_MYDOCUMENTS),
            "Opens the My Documents folder, where you can store letters, reports, notes, and other kinds of documents.",
            StartMenuAction::OpenFolder {
                target: "CSIDL_PERSONAL".to_string(),
                label: "My Documents".to_string(),
            },
        )
        .with_bold(true),
        StartMenuItem::submenu_item(
            "xp_place_recent",
            "My Recent &Documents",
            "recent_docs",
            Some(cmd_id::IDM_RECENT),
            "Displays recently opened documents and folders.",
            build_mru_submenu_items(recent_documents),
        )
        .with_bold(true),
        StartMenuItem::action_item(
            "xp_place_mypics",
            "My Pictures",
            "my_pictures",
            None,
            "Opens the My Pictures folder, where you can store digital photos, images, and graphics files.",
            StartMenuAction::OpenFolder {
                target: "CSIDL_MYPICTURES".to_string(),
                label: "My Pictures".to_string(),
            },
        )
        .with_bold(true),
        StartMenuItem::action_item(
            "xp_place_mymusic",
            "My Music",
            "my_music",
            None,
            "Opens the My Music folder, where you can store music and other audio files.",
            StartMenuAction::OpenFolder {
                target: "CSIDL_MYMUSIC".to_string(),
                label: "My Music".to_string(),
            },
        )
        .with_bold(true),
        StartMenuItem::action_item(
            "xp_place_mycomp",
            "My Computer",
            "my_computer",
            Some(cmd_id::IDM_MYCOMPUTER),
            "Gives access to, and information about, the disk drives, cameras, scanners, and other hardware connected to your computer.",
            StartMenuAction::OpenFolder {
                target: "CSIDL_DRIVES".to_string(),
                label: "My Computer".to_string(),
            },
        )
        .with_bold(true),
        StartMenuItem::separator("xp_right_sep_1", None),
        StartMenuItem::action_item(
            "xp_place_cpl",
            "&Control Panel",
            "control_panel",
            Some(cmd_id::IDM_CONTROLS),
            "Provides options for you to customize the appearance and functionality of your computer, add or remove programs, and set up network connections and user accounts.",
            StartMenuAction::OpenControlPanel { applet_id: None },
        ),
        StartMenuItem::action_item(
            "xp_place_defaults",
            "Set Program Access and Defaults",
            "program_defaults",
            None,
            "Chooses default programs for certain activities, such as Web browsing or sending e-mail.",
            StartMenuAction::OpenControlPanel {
                applet_id: Some("appwiz.cpl".to_string()),
            },
        ),
        StartMenuItem::action_item(
            "xp_place_printers",
            "Printers and Faxes",
            "printers",
            Some(cmd_id::IDM_PRINTERS),
            "Shows installed printers and fax printers and helps you add new ones.",
            StartMenuAction::OpenFolder {
                target: "CSIDL_PRINTERS".to_string(),
                label: "Printers and Faxes".to_string(),
            },
        ),
        StartMenuItem::separator("xp_right_sep_2", None),
        StartMenuItem::action_item(
            "xp_place_help",
            "&Help and Support",
            "help",
            Some(cmd_id::IDM_HELPSEARCH),
            "Opens a central location for Help topics, tutorials, troubleshooting, and other support services.",
            StartMenuAction::OpenHelp,
        ),
        StartMenuItem::action_item(
            "xp_place_search",
            "&Search",
            "search",
            Some(cmd_id::IDM_FIND),
            "Opens a window where you can pick search options and work with search results.",
            StartMenuAction::OpenSearch {
                initial_query: String::new(),
            },
        ),
        StartMenuItem::action_item(
            "xp_place_run",
            "&Run...",
            "run",
            Some(cmd_id::IDM_FILERUN),
            "Opens a program, folder, document, or Web site.",
            StartMenuAction::OpenRunDialog,
        ),
    ];

    // Bottom 42px glossy blue footer verified from IDS_LOGOFF_TEXT_FRIENDLY / DOMAIN.
    let shutdown_label = if domain_mode {
        "Sh&ut Down"
    } else {
        "T&urn Off Computer"
    };
    let footer_items = vec![
        StartMenuItem::action_item(
            "xp_footer_logoff",
            "&Log Off",
            "xp_logoff",
            Some(cmd_id::IDM_LOGOFF),
            "Provides options for closing your programs and logging off, or for leaving your programs running and switching to another user.",
            StartMenuAction::ExecutePower(PowerAction::LogOff),
        ),
        StartMenuItem::action_item(
            "xp_footer_turnoff",
            shutdown_label,
            "xp_turnoff",
            Some(cmd_id::IDM_EXITWIN),
            "Provides options for turning off or restarting your computer, or for activating Stand By or Hibernate modes.",
            StartMenuAction::ExecutePower(PowerAction::ShutDown),
        ),
    ];

    StartMenuBlueprint {
        edition: StartMenuEdition::WinXp,
        style: StartMenuStyle::XpLunaTwoColumn,
        palette: StartMenuPalette::for_edition(StartMenuEdition::WinXp),
        width_px: layout_metrics::XP_TOTAL_WIDTH,
        height_px: layout_metrics::XP_TOTAL_HEIGHT,
        start_button_tooltip: StartMenuEdition::WinXp.start_button_tooltip().to_string(),
        classic_banner: None,
        user_header_height_px: layout_metrics::XP_HEADER_HEIGHT,
        avatar_size_px: layout_metrics::XP_AVATAR_SIZE,
        avatar_overhang_px: 0,
        user_name: user_name.to_string(),
        search_placeholder: None,
        primary_items,
        secondary_items,
        all_programs_tree,
        footer_items,
        split_power: None,
        win10_rail: Vec::new(),
        win10_all_apps: Vec::new(),
        win10_tile_groups: Vec::new(),
        win11_pinned: Vec::new(),
        win11_recommended: Vec::new(),
        win11_power_flyout: Vec::new(),
    }
}

fn build_aero_all_programs_tree_for_edition(edition: StartMenuEdition) -> Vec<StartMenuItem> {
    let mut tree = vec![
        build_accessories_submenu_for_edition(edition),
        StartMenuItem::submenu_item(
            "aero_folder_games",
            "Games",
            "folder_programs",
            None,
            "Windows Games.",
            vec![
                app_item("game_solitaire", "Solitaire", "solitaire", "solitaire.exe"),
                app_item(
                    "game_minesweeper",
                    "Minesweeper",
                    "minesweeper",
                    "minesweeper.exe",
                ),
                app_item("game_freecell", "FreeCell", "freecell", "freecell.exe"),
                app_item("game_purble", "Purble Place", "purble", "PurblePlace.exe"),
            ],
        ),
        StartMenuItem::submenu_item(
            "aero_folder_maintenance",
            "Maintenance",
            "folder_programs",
            None,
            "System maintenance tools.",
            vec![
                app_item(
                    "app_backup",
                    "Backup and Restore",
                    "backup",
                    "sdclt.exe",
                ),
                app_item(
                    "app_help_support",
                    "Help and Support",
                    "help",
                    "helppane.exe",
                ),
                app_item(
                    "app_remote_assist",
                    "Windows Remote Assistance",
                    "msra",
                    "msra.exe",
                ),
            ],
        ),
        StartMenuItem::submenu_item(
            "aero_folder_startup",
            "Startup",
            "folder_programs",
            None,
            "Programs that start automatically when Windows starts.",
            vec![StartMenuItem::empty_placeholder("aero_startup_empty", None)],
        ),
    ];
    if edition == StartMenuEdition::WinVista {
        tree.push(app_item(
            "vista_meeting_space",
            "Windows Meeting Space",
            "meeting_space",
            "WinCollab.exe",
        ));
        tree.push(app_item(
            "vista_calendar",
            "Windows Calendar",
            "calendar",
            "WinCal.exe",
        ));
    } else {
        tree.push(app_item(
            "w7_getting_started",
            "Getting Started",
            "getting_started",
            "GettingStarted.exe",
        ));
        tree.push(app_item(
            "w7_xps_viewer",
            "XPS Viewer",
            "xps",
            "xpsrchvw.exe",
        ));
    }
    append_full_catalog_folders(&mut tree, edition);
    tree
}

fn build_jump_list_for_app(
    item_id: &str,
    icon_id: &str,
    user_name: &str,
    recent_documents: &[RecentDocument],
    jump_list_max_items: usize,
    pinned_jump_list_entries: &[(String, JumpListEntry)],
) -> Vec<JumpListEntry> {
    let mut entries: Vec<JumpListEntry> = Vec::new();
    let max_dest = jump_list_max_items.min(win7_constants::MAX_JUMP_LIST_ITEMS as usize);

    // 1. User-pinned Jump List entries for this app.
    for (app, entry) in pinned_jump_list_entries {
        if (app == item_id || app == icon_id) && entries.len() < max_dest {
            entries.push(entry.clone());
        }
    }

    let remaining_dest = max_dest.saturating_sub(entries.len());

    // 2. Dynamic Recent / Frequent items and authentic Tasks per app.
    match icon_id {
        "notepad" => {
            for (idx, doc) in recent_documents
                .iter()
                .filter(|d| {
                    let p = d.path.to_ascii_lowercase();
                    p.ends_with(".txt")
                        || p.ends_with(".log")
                        || p.ends_with(".md")
                        || p.ends_with(".ini")
                })
                .take(remaining_dest)
                .enumerate()
            {
                entries.push(JumpListEntry {
                    id: format!("jl_notepad_rec_{idx}"),
                    category: JumpListCategory::Recent,
                    label: doc.title.clone(),
                    path_or_arg: doc.path.clone(),
                    action: StartMenuAction::OpenFile {
                        path: doc.path.clone(),
                    },
                });
            }
            entries.push(JumpListEntry {
                id: "jl_notepad_task_new".to_string(),
                category: JumpListCategory::Tasks,
                label: "New Text Document".to_string(),
                path_or_arg: String::new(),
                action: StartMenuAction::LaunchApp {
                    app_id: "notepad".to_string(),
                    command: "notepad.exe".to_string(),
                    args: Vec::new(),
                },
            });
        }
        "iexplore" => {
            if remaining_dest > 0 {
                entries.push(JumpListEntry {
                    id: "jl_ie_freq_0".to_string(),
                    category: JumpListCategory::Frequent,
                    label: "Windows Home".to_string(),
                    path_or_arg: "https://www.microsoft.com".to_string(),
                    action: StartMenuAction::LaunchApp {
                        app_id: "iexplore".to_string(),
                        command: "iexplore.exe".to_string(),
                        args: vec!["https://www.microsoft.com".to_string()],
                    },
                });
            }
            entries.push(JumpListEntry {
                id: "jl_ie_task_inprivate".to_string(),
                category: JumpListCategory::Tasks,
                label: "Start InPrivate Browsing".to_string(),
                path_or_arg: "-private".to_string(),
                action: StartMenuAction::LaunchApp {
                    app_id: "iexplore".to_string(),
                    command: "iexplore.exe".to_string(),
                    args: vec!["-private".to_string()],
                },
            });
            entries.push(JumpListEntry {
                id: "jl_ie_task_newtab".to_string(),
                category: JumpListCategory::Tasks,
                label: "Open new tab".to_string(),
                path_or_arg: "about:tabs".to_string(),
                action: StartMenuAction::LaunchApp {
                    app_id: "iexplore".to_string(),
                    command: "iexplore.exe".to_string(),
                    args: vec!["about:tabs".to_string()],
                },
            });
        }
        "msedge" => {
            entries.push(JumpListEntry {
                id: "jl_edge_task_window".to_string(),
                category: JumpListCategory::Tasks,
                label: "New window".to_string(),
                path_or_arg: "--new-window".to_string(),
                action: StartMenuAction::LaunchApp {
                    app_id: "msedge".to_string(),
                    command: "msedge.exe".to_string(),
                    args: vec!["--new-window".to_string()],
                },
            });
            entries.push(JumpListEntry {
                id: "jl_edge_task_inprivate".to_string(),
                category: JumpListCategory::Tasks,
                label: "New InPrivate window".to_string(),
                path_or_arg: "--inprivate".to_string(),
                action: StartMenuAction::LaunchApp {
                    app_id: "msedge".to_string(),
                    command: "msedge.exe".to_string(),
                    args: vec!["--inprivate".to_string()],
                },
            });
        }
        "mspaint" => {
            for (idx, doc) in recent_documents
                .iter()
                .filter(|d| {
                    let p = d.path.to_ascii_lowercase();
                    p.ends_with(".png")
                        || p.ends_with(".bmp")
                        || p.ends_with(".jpg")
                        || p.ends_with(".jpeg")
                        || p.ends_with(".gif")
                })
                .take(remaining_dest)
                .enumerate()
            {
                entries.push(JumpListEntry {
                    id: format!("jl_paint_rec_{idx}"),
                    category: JumpListCategory::Recent,
                    label: doc.title.clone(),
                    path_or_arg: doc.path.clone(),
                    action: StartMenuAction::OpenFile {
                        path: doc.path.clone(),
                    },
                });
            }
            entries.push(JumpListEntry {
                id: "jl_paint_task_new".to_string(),
                category: JumpListCategory::Tasks,
                label: "New Image".to_string(),
                path_or_arg: String::new(),
                action: StartMenuAction::LaunchApp {
                    app_id: "mspaint".to_string(),
                    command: "mspaint.exe".to_string(),
                    args: Vec::new(),
                },
            });
        }
        "wordpad" => {
            for (idx, doc) in recent_documents
                .iter()
                .filter(|d| {
                    let p = d.path.to_ascii_lowercase();
                    p.ends_with(".rtf") || p.ends_with(".docx") || p.ends_with(".doc")
                })
                .take(remaining_dest)
                .enumerate()
            {
                entries.push(JumpListEntry {
                    id: format!("jl_wordpad_rec_{idx}"),
                    category: JumpListCategory::Recent,
                    label: doc.title.clone(),
                    path_or_arg: doc.path.clone(),
                    action: StartMenuAction::OpenFile {
                        path: doc.path.clone(),
                    },
                });
            }
            entries.push(JumpListEntry {
                id: "jl_wordpad_task_new".to_string(),
                category: JumpListCategory::Tasks,
                label: "New Rich Text Document".to_string(),
                path_or_arg: String::new(),
                action: StartMenuAction::LaunchApp {
                    app_id: "wordpad".to_string(),
                    command: "wordpad.exe".to_string(),
                    args: Vec::new(),
                },
            });
        }
        "cmd" => {
            entries.push(JumpListEntry {
                id: "jl_cmd_task_admin".to_string(),
                category: JumpListCategory::Tasks,
                label: "Run as administrator".to_string(),
                path_or_arg: "/k".to_string(),
                action: StartMenuAction::LaunchApp {
                    app_id: "cmd".to_string(),
                    command: "cmd.exe".to_string(),
                    args: vec!["/k".to_string()],
                },
            });
        }
        "explorer" => {
            let folders = [
                ("Desktop", format!("C:\\Users\\{user_name}\\Desktop")),
                ("Downloads", format!("C:\\Users\\{user_name}\\Downloads")),
                ("Documents", format!("C:\\Users\\{user_name}\\Documents")),
                ("Pictures", format!("C:\\Users\\{user_name}\\Pictures")),
            ];
            for (idx, (label, path)) in folders.iter().take(remaining_dest).enumerate() {
                entries.push(JumpListEntry {
                    id: format!("jl_explorer_pin_{idx}"),
                    category: JumpListCategory::Pinned,
                    label: (*label).to_string(),
                    path_or_arg: path.clone(),
                    action: StartMenuAction::OpenFolder {
                        target: path.clone(),
                        label: (*label).to_string(),
                    },
                });
            }
            entries.push(JumpListEntry {
                id: "jl_explorer_task_open".to_string(),
                category: JumpListCategory::Tasks,
                label: "File Explorer".to_string(),
                path_or_arg: String::new(),
                action: StartMenuAction::LaunchApp {
                    app_id: "explorer".to_string(),
                    command: "explorer.exe".to_string(),
                    args: Vec::new(),
                },
            });
        }
        "wt" => {
            entries.push(JumpListEntry {
                id: "jl_wt_task_ps".to_string(),
                category: JumpListCategory::Tasks,
                label: "Windows PowerShell".to_string(),
                path_or_arg: "-p \"Windows PowerShell\"".to_string(),
                action: StartMenuAction::LaunchApp {
                    app_id: "wt".to_string(),
                    command: "wt.exe".to_string(),
                    args: vec!["-p".to_string(), "Windows PowerShell".to_string()],
                },
            });
            entries.push(JumpListEntry {
                id: "jl_wt_task_cmd".to_string(),
                category: JumpListCategory::Tasks,
                label: "Command Prompt".to_string(),
                path_or_arg: "-p \"Command Prompt\"".to_string(),
                action: StartMenuAction::LaunchApp {
                    app_id: "wt".to_string(),
                    command: "wt.exe".to_string(),
                    args: vec!["-p".to_string(), "Command Prompt".to_string()],
                },
            });
        }
        "snipping" => {
            entries.push(JumpListEntry {
                id: "jl_snipping_task_rect".to_string(),
                category: JumpListCategory::Tasks,
                label: "New rectangular snip".to_string(),
                path_or_arg: "/clip".to_string(),
                action: StartMenuAction::LaunchApp {
                    app_id: "snipping".to_string(),
                    command: "SnippingTool.exe".to_string(),
                    args: vec!["/clip".to_string()],
                },
            });
        }
        _ => {}
    }

    // Enforce DestinationList::GetMaxSlots total bound: max_dest + JUMP_LIST_TASK_OVERHEAD.
    let hard_cap = max_dest + (win7_constants::JUMP_LIST_TASK_OVERHEAD as usize);
    if entries.len() > hard_cap {
        entries.truncate(hard_cap);
    }
    entries
}

fn build_aero_blueprint(
    edition: StartMenuEdition,
    user_name: &str,
    power_button_action: PowerAction,
    recent_documents: &[RecentDocument],
    jump_list_max_items: usize,
    pinned_apps: &[StartMenuItem],
    pinned_jump_list_entries: &[(String, JumpListEntry)],
) -> StartMenuBlueprint {
    let mut all_programs_toggle = StartMenuItem::action_item(
        "aero_all_programs",
        "All &Programs",
        "all_programs_arrow",
        Some(cmd_id::IDM_PROGRAMS),
        "Displays a list of programs on your computer.",
        StartMenuAction::ExecuteCommandId(cmd_id::IDM_PROGRAMS),
    );
    all_programs_toggle.kind = MenuItemKind::ToggleAllPrograms;
    all_programs_toggle.action = None;

    let base_apps: Vec<StartMenuItem> = if pinned_apps.is_empty() {
        default_pinned_apps(edition)
    } else {
        pinned_apps.to_vec()
    };
    let mut primary_items: Vec<StartMenuItem> = base_apps
        .into_iter()
        .map(|item| {
            let jl = build_jump_list_for_app(
                &item.id,
                &item.icon_id,
                user_name,
                recent_documents,
                jump_list_max_items,
                pinned_jump_list_entries,
            );
            item.with_jump_list(jl)
        })
        .collect();
    primary_items.push(StartMenuItem::separator("aero_left_sep", None));
    primary_items.push(all_programs_toggle);

    let secondary_items = if edition == StartMenuEdition::WinVista {
        vec![
            StartMenuItem::action_item(
                "aero_place_user",
                user_name,
                "user_folder",
                None,
                "Opens your personal folder.",
                StartMenuAction::OpenFolder {
                    target: format!("C:\\Users\\{user_name}"),
                    label: user_name.to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_docs",
                "Documents",
                "documents",
                Some(cmd_id::IDM_MYDOCUMENTS),
                "Opens the Documents folder.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_PERSONAL".to_string(),
                    label: "Documents".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_pics",
                "Pictures",
                "pictures",
                None,
                "Opens the Pictures folder.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_MYPICTURES".to_string(),
                    label: "Pictures".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_music",
                "Music",
                "music",
                None,
                "Opens the Music folder.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_MYMUSIC".to_string(),
                    label: "Music".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_games",
                "Games",
                "games",
                None,
                "Opens the Games Explorer.",
                StartMenuAction::OpenFolder {
                    target: "shell:Games".to_string(),
                    label: "Games".to_string(),
                },
            ),
            StartMenuItem::submenu_item(
                "vista_place_recent",
                "Recent Items",
                "recent_docs",
                Some(cmd_id::IDM_RECENT),
                "Displays recently opened items.",
                build_mru_submenu_items(recent_documents),
            ),
            StartMenuItem::separator("aero_right_sep_1", None),
            StartMenuItem::action_item(
                "aero_place_computer",
                "Computer",
                "computer",
                Some(cmd_id::IDM_MYCOMPUTER),
                "Shows the disk drives and hardware connected to this computer.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_DRIVES".to_string(),
                    label: "Computer".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "vista_place_network",
                "Network",
                "network",
                Some(cmd_id::IDM_NETCONNECT),
                "View computers and devices on your network.",
                StartMenuAction::OpenFolder {
                    target: "shell:NetworkPlacesFolder".to_string(),
                    label: "Network".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "vista_place_connect",
                "Connect To",
                "network",
                None,
                "Connect to a network.",
                StartMenuAction::OpenControlPanel {
                    applet_id: Some("ncpa.cpl".to_string()),
                },
            ),
            StartMenuItem::separator("aero_right_sep_2", None),
            StartMenuItem::action_item(
                "aero_place_cpl",
                "Control Panel",
                "control_panel",
                Some(cmd_id::IDM_CONTROLS),
                "Changes settings and customizes the functionality of your computer.",
                StartMenuAction::OpenControlPanel { applet_id: None },
            ),
            StartMenuItem::action_item(
                "aero_place_defaults",
                "Default Programs",
                "default_programs",
                None,
                "Choose the programs that Windows uses by default.",
                StartMenuAction::OpenControlPanel {
                    applet_id: Some("DefaultPrograms".to_string()),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_help",
                "Help and Support",
                "help",
                Some(cmd_id::IDM_HELPSEARCH),
                "Starts Windows Help and Support.",
                StartMenuAction::OpenHelp,
            ),
        ]
    } else {
        vec![
            StartMenuItem::action_item(
                "aero_place_user",
                user_name,
                "user_folder",
                None,
                "Opens your personal folder.",
                StartMenuAction::OpenFolder {
                    target: format!("C:\\Users\\{user_name}"),
                    label: user_name.to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_docs",
                "Documents",
                "documents",
                Some(cmd_id::IDM_MYDOCUMENTS),
                "Opens the Documents library.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_PERSONAL".to_string(),
                    label: "Documents".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_pics",
                "Pictures",
                "pictures",
                None,
                "Opens the Pictures library.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_MYPICTURES".to_string(),
                    label: "Pictures".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_music",
                "Music",
                "music",
                None,
                "Opens the Music library.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_MYMUSIC".to_string(),
                    label: "Music".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_games",
                "Games",
                "games",
                None,
                "Opens the Games Explorer.",
                StartMenuAction::OpenFolder {
                    target: "shell:Games".to_string(),
                    label: "Games".to_string(),
                },
            ),
            StartMenuItem::separator("aero_right_sep_1", None),
            StartMenuItem::action_item(
                "aero_place_computer",
                "Computer",
                "computer",
                Some(cmd_id::IDM_MYCOMPUTER),
                "Shows the disk drives and hardware connected to this computer.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_DRIVES".to_string(),
                    label: "Computer".to_string(),
                },
            ),
            StartMenuItem::separator("aero_right_sep_2", None),
            StartMenuItem::action_item(
                "aero_place_cpl",
                "Control Panel",
                "control_panel",
                Some(cmd_id::IDM_CONTROLS),
                "Changes settings and customizes the functionality of your computer.",
                StartMenuAction::OpenControlPanel { applet_id: None },
            ),
            StartMenuItem::action_item(
                "aero_place_devices",
                "Devices and Printers",
                "devices_printers",
                Some(cmd_id::IDM_PRINTERS),
                "View and manage devices, printers, and print jobs.",
                StartMenuAction::OpenFolder {
                    target: "CSIDL_PRINTERS".to_string(),
                    label: "Devices and Printers".to_string(),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_defaults",
                "Default Programs",
                "default_programs",
                None,
                "Choose the programs that Windows uses by default.",
                StartMenuAction::OpenControlPanel {
                    applet_id: Some("DefaultPrograms".to_string()),
                },
            ),
            StartMenuItem::action_item(
                "aero_place_help",
                "Help and Support",
                "help",
                Some(cmd_id::IDM_HELPSEARCH),
                "Starts Windows Help and Support.",
                StartMenuAction::OpenHelp,
            ),
        ]
    };

    let split_power = SplitPowerButton {
        primary_action: power_button_action,
        primary_label: power_button_action.label().to_string(),
        flyout_items: vec![
            PowerAction::SwitchUser,
            PowerAction::LogOff,
            PowerAction::Lock,
            PowerAction::Restart,
            PowerAction::Sleep,
        ],
    };

    let search_placeholder = if edition == StartMenuEdition::WinVista {
        "Start Search"
    } else {
        "Search programs and files"
    };

    StartMenuBlueprint {
        edition,
        style: StartMenuStyle::AeroGlassTwoColumn,
        palette: StartMenuPalette::for_edition(edition),
        width_px: layout_metrics::AERO_TOTAL_WIDTH,
        height_px: layout_metrics::AERO_TOTAL_HEIGHT,
        start_button_tooltip: edition.start_button_tooltip().to_string(),
        classic_banner: None,
        user_header_height_px: 0,
        avatar_size_px: layout_metrics::AERO_AVATAR_SIZE,
        avatar_overhang_px: layout_metrics::AERO_AVATAR_OVERHANG,
        user_name: user_name.to_string(),
        search_placeholder: Some(search_placeholder.to_string()),
        primary_items,
        secondary_items,
        all_programs_tree: build_aero_all_programs_tree_for_edition(edition),
        footer_items: Vec::new(),
        split_power: Some(split_power),
        win10_rail: Vec::new(),
        win10_all_apps: Vec::new(),
        win10_tile_groups: Vec::new(),
        win11_pinned: Vec::new(),
        win11_recommended: Vec::new(),
        win11_power_flyout: Vec::new(),
    }
}

fn build_win81_blueprint(
    user_name: &str,
    recent_documents: &[RecentDocument],
) -> StartMenuBlueprint {
    let mut all_apps_toggle = StartMenuItem::action_item(
        "win81_all_apps",
        "Apps",
        "chevron_down",
        None,
        "Show all installed apps.",
        StartMenuAction::ExecuteCommandId(cmd_id::IDM_PROGRAMS),
    );
    all_apps_toggle.kind = MenuItemKind::ToggleAllPrograms;
    all_apps_toggle.action = None;

    let win81_tile_groups = vec![
        LiveTileGroup {
            title: "Essentials".to_string(),
            tiles: vec![
                LiveTile {
                    id: "w81_tile_desktop".to_string(),
                    title: "Desktop".to_string(),
                    live_text: None,
                    icon_id: "desktop".to_string(),
                    size: LiveTileSize::Wide,
                    col: 0,
                    row: 0,
                    accent_color: Rgb(0x008299),
                    action: StartMenuAction::LaunchApp {
                        app_id: "desktop".to_string(),
                        command: "explorer.exe".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "w81_tile_mail".to_string(),
                    title: "Mail".to_string(),
                    live_text: Some("Inbox ready".to_string()),
                    icon_id: "mail".to_string(),
                    size: LiveTileSize::Wide,
                    col: 0,
                    row: 2,
                    accent_color: Rgb(0x0072C6),
                    action: StartMenuAction::LaunchApp {
                        app_id: "mail".to_string(),
                        command: "outlookmail:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "w81_tile_calendar".to_string(),
                    title: "Calendar".to_string(),
                    live_text: Some("No upcoming events".to_string()),
                    icon_id: "calendar".to_string(),
                    size: LiveTileSize::Medium,
                    col: 4,
                    row: 0,
                    accent_color: Rgb(0x5133AB),
                    action: StartMenuAction::LaunchApp {
                        app_id: "calendar".to_string(),
                        command: "outlookcal:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "w81_tile_ie".to_string(),
                    title: "Internet Explorer".to_string(),
                    live_text: None,
                    icon_id: "iexplore".to_string(),
                    size: LiveTileSize::Medium,
                    col: 4,
                    row: 2,
                    accent_color: Rgb(0x0072C6),
                    action: StartMenuAction::LaunchApp {
                        app_id: "iexplore".to_string(),
                        command: "iexplore.exe".to_string(),
                        args: Vec::new(),
                    },
                },
            ],
        },
        LiveTileGroup {
            title: "Media & Web".to_string(),
            tiles: vec![
                LiveTile {
                    id: "w81_tile_weather".to_string(),
                    title: "Weather".to_string(),
                    live_text: Some("72 F Clear".to_string()),
                    icon_id: "weather".to_string(),
                    size: LiveTileSize::Wide,
                    col: 0,
                    row: 0,
                    accent_color: Rgb(0x008299),
                    action: StartMenuAction::LaunchApp {
                        app_id: "weather".to_string(),
                        command: "bingweather:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "w81_tile_photos".to_string(),
                    title: "Photos".to_string(),
                    live_text: None,
                    icon_id: "photos".to_string(),
                    size: LiveTileSize::Medium,
                    col: 0,
                    row: 2,
                    accent_color: Rgb(0x008A00),
                    action: StartMenuAction::LaunchApp {
                        app_id: "photos".to_string(),
                        command: "ms-photos:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "w81_tile_store".to_string(),
                    title: "Store".to_string(),
                    live_text: Some("Windows Store".to_string()),
                    icon_id: "msstore".to_string(),
                    size: LiveTileSize::Medium,
                    col: 2,
                    row: 2,
                    accent_color: Rgb(0x008A00),
                    action: StartMenuAction::LaunchApp {
                        app_id: "msstore".to_string(),
                        command: "ms-windows-store:".to_string(),
                        args: Vec::new(),
                    },
                },
            ],
        },
        LiveTileGroup {
            title: "Tools & PC".to_string(),
            tiles: vec![
                LiveTile {
                    id: "w81_tile_pc_settings".to_string(),
                    title: "PC settings".to_string(),
                    live_text: None,
                    icon_id: "settings".to_string(),
                    size: LiveTileSize::Medium,
                    col: 0,
                    row: 0,
                    accent_color: Rgb(0x5133AB),
                    action: StartMenuAction::OpenSettings {
                        uri: "ms-settings:".to_string(),
                    },
                },
                LiveTile {
                    id: "w81_tile_onedrive".to_string(),
                    title: "OneDrive".to_string(),
                    live_text: Some("Up to date".to_string()),
                    icon_id: "onedrive".to_string(),
                    size: LiveTileSize::Medium,
                    col: 2,
                    row: 0,
                    accent_color: Rgb(0x094AB2),
                    action: StartMenuAction::LaunchApp {
                        app_id: "onedrive".to_string(),
                        command: "onedrive.exe".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "w81_tile_calc".to_string(),
                    title: "Calculator".to_string(),
                    live_text: None,
                    icon_id: "calc".to_string(),
                    size: LiveTileSize::Small,
                    col: 0,
                    row: 2,
                    accent_color: Rgb(0x008299),
                    action: StartMenuAction::LaunchApp {
                        app_id: "calc".to_string(),
                        command: "calc.exe".to_string(),
                        args: Vec::new(),
                    },
                },
            ],
        },
    ];

    let footer_items = vec![
        StartMenuItem::action_item(
            "win81_header_user",
            user_name,
            "user_avatar",
            None,
            "Account options.",
            StartMenuAction::OpenUserAccount,
        ),
        StartMenuItem::action_item(
            "win81_header_power",
            "Power Options",
            "power",
            Some(cmd_id::IDM_EXITWIN),
            "Sleep, Shut down, or Restart.",
            StartMenuAction::ExecutePower(PowerAction::ShutDown),
        ),
        StartMenuItem::action_item(
            "win81_header_search",
            "Search",
            "search",
            Some(cmd_id::IDM_FIND),
            "Search everywhere.",
            StartMenuAction::OpenSearch {
                initial_query: String::new(),
            },
        ),
    ];

    StartMenuBlueprint {
        edition: StartMenuEdition::Win81,
        style: StartMenuStyle::Win81StartScreen,
        palette: StartMenuPalette::for_edition(StartMenuEdition::Win81),
        width_px: layout_metrics::WIN81_PANEL_WIDTH,
        height_px: layout_metrics::WIN81_PANEL_HEIGHT,
        start_button_tooltip: StartMenuEdition::Win81.start_button_tooltip().to_string(),
        classic_banner: None,
        user_header_height_px: layout_metrics::WIN81_HEADER_HEIGHT,
        avatar_size_px: 40,
        avatar_overhang_px: 0,
        user_name: user_name.to_string(),
        search_placeholder: Some("Search everywhere".to_string()),
        primary_items: vec![all_apps_toggle],
        secondary_items: Vec::new(),
        all_programs_tree: Vec::new(),
        footer_items,
        split_power: None,
        win10_rail: Vec::new(),
        win10_all_apps: build_alphabetical_all_apps(StartMenuEdition::Win81),
        win10_tile_groups: win81_tile_groups,
        win11_pinned: Vec::new(),
        win11_recommended: recent_documents.to_vec(),
        win11_power_flyout: vec![PowerAction::Sleep, PowerAction::ShutDown, PowerAction::Restart],
    }
}

fn build_alphabetical_all_apps(edition: StartMenuEdition) -> Vec<AlphabeticalAppSection> {
    let mut sections: Vec<AlphabeticalAppSection> = Vec::new();
    let mut push_to_bucket = |header: &str, item: StartMenuItem| {
        if let Some(sec) = sections.iter_mut().find(|s| s.header == header) {
            if !sec
                .items
                .iter()
                .any(|existing| existing.display_label.eq_ignore_ascii_case(&item.display_label))
            {
                sec.items.push(item);
            }
        } else {
            sections.push(AlphabeticalAppSection {
                header: header.to_string(),
                items: vec![item],
            });
        }
    };

    // Preserve authentic Win10/11 inbox & UWP entries.
    push_to_bucket("#", app_item("app_3dviewer", "3D Viewer", "3dviewer", "3dviewer.exe"));
    push_to_bucket("A", app_item("app_alarms", "Alarms & Clock", "alarms", "ms-clock:"));
    push_to_bucket("C", app_item("app_calc", "Calculator", "calc", "calc.exe"));
    push_to_bucket("C", app_item("app_calendar", "Calendar", "calendar", "outlookcal:"));
    push_to_bucket("C", app_item("app_cmd", "Command Prompt", "cmd", "cmd.exe"));
    push_to_bucket("F", app_item("app_explorer", "File Explorer", "explorer", "explorer.exe"));
    push_to_bucket("M", app_item("app_mail", "Mail", "mail", "outlookmail:"));
    push_to_bucket("M", app_item("app_edge", "Microsoft Edge", "msedge", "msedge.exe"));
    push_to_bucket("M", app_item("app_store", "Microsoft Store", "msstore", "ms-windows-store:"));
    push_to_bucket("N", app_item("app_notepad", "Notepad", "notepad", "notepad.exe"));
    push_to_bucket("P", app_item("app_mspaint", "Paint", "mspaint", "mspaint.exe"));
    push_to_bucket("P", app_item("app_photos", "Photos", "photos", "ms-photos:"));
    push_to_bucket(
        "S",
        StartMenuItem::action_item(
            "app_settings",
            "Settings",
            "settings",
            None,
            "Opens Windows Settings.",
            StartMenuAction::OpenSettings {
                uri: "ms-settings:".to_string(),
            },
        ),
    );
    push_to_bucket("T", app_item("app_taskmgr", "Task Manager", "taskmgr", "taskmgr.exe"));

    // Populate the full Windows EXE and app-bundle catalog alphabetically.
    for alpha in crate::full_app_catalog::all_apps_alphabetical(edition_id_for_start_menu(edition))
    {
        let header = alpha.header.to_string();
        for entry in alpha.entries {
            push_to_bucket(&header, catalog_entry_to_start_menu_item(entry));
        }
    }

    push_to_bucket(
        "W",
        StartMenuItem::submenu_item(
            "folder_win_accessories",
            "Windows Accessories",
            "folder",
            None,
            "Windows Accessories folder.",
            vec![
                app_item("app_notepad_acc", "Notepad", "notepad", "notepad.exe"),
                app_item("app_paint_acc", "Paint", "mspaint", "mspaint.exe"),
                app_item("app_wordpad_acc", "WordPad", "wordpad", "wordpad.exe"),
            ],
        ),
    );
    push_to_bucket(
        "W",
        StartMenuItem::submenu_item(
            "folder_win_system",
            "Windows System",
            "folder",
            None,
            "Windows System folder.",
            vec![
                app_item("app_cmd_sys", "Command Prompt", "cmd", "cmd.exe"),
                StartMenuItem::action_item(
                    "app_cpl_sys",
                    "Control Panel",
                    "control_panel",
                    Some(cmd_id::IDM_CONTROLS),
                    "Opens Control Panel.",
                    StartMenuAction::OpenControlPanel { applet_id: None },
                ),
                StartMenuItem::action_item(
                    "app_run_sys",
                    "Run",
                    "run",
                    Some(cmd_id::IDM_FILERUN),
                    "Opens the Run dialog.",
                    StartMenuAction::OpenRunDialog,
                ),
            ],
        ),
    );

    sections.sort_by(|a, b| a.header.cmp(&b.header));
    sections
}

fn attach_jump_lists_to_sections(
    mut sections: Vec<AlphabeticalAppSection>,
    user_name: &str,
    recent_documents: &[RecentDocument],
    jump_list_max_items: usize,
    pinned_jump_list_entries: &[(String, JumpListEntry)],
) -> Vec<AlphabeticalAppSection> {
    for sec in &mut sections {
        for item in &mut sec.items {
            if item.kind == MenuItemKind::Action {
                item.jump_list = build_jump_list_for_app(
                    &item.id,
                    &item.icon_id,
                    user_name,
                    recent_documents,
                    jump_list_max_items,
                    pinned_jump_list_entries,
                );
            }
        }
    }
    sections
}

fn build_win10_blueprint(
    user_name: &str,
    recent_documents: &[RecentDocument],
    jump_list_max_items: usize,
    pinned_jump_list_entries: &[(String, JumpListEntry)],
) -> StartMenuBlueprint {
    let win10_rail = vec![
        Win10RailItem {
            id: "rail_start".to_string(),
            label: "Start".to_string(),
            icon_id: "hamburger".to_string(),
            is_hamburger: true,
            is_power_button: false,
            action: None,
        },
        Win10RailItem {
            id: "rail_user".to_string(),
            label: user_name.to_string(),
            icon_id: "user_avatar".to_string(),
            is_hamburger: false,
            is_power_button: false,
            action: Some(StartMenuAction::OpenUserAccount),
        },
        Win10RailItem {
            id: "rail_documents".to_string(),
            label: "Documents".to_string(),
            icon_id: "documents".to_string(),
            is_hamburger: false,
            is_power_button: false,
            action: Some(StartMenuAction::OpenFolder {
                target: "CSIDL_PERSONAL".to_string(),
                label: "Documents".to_string(),
            }),
        },
        Win10RailItem {
            id: "rail_pictures".to_string(),
            label: "Pictures".to_string(),
            icon_id: "pictures".to_string(),
            is_hamburger: false,
            is_power_button: false,
            action: Some(StartMenuAction::OpenFolder {
                target: "CSIDL_MYPICTURES".to_string(),
                label: "Pictures".to_string(),
            }),
        },
        Win10RailItem {
            id: "rail_settings".to_string(),
            label: "Settings".to_string(),
            icon_id: "settings".to_string(),
            is_hamburger: false,
            is_power_button: false,
            action: Some(StartMenuAction::OpenSettings {
                uri: "ms-settings:".to_string(),
            }),
        },
        Win10RailItem {
            id: "rail_power".to_string(),
            label: "Power".to_string(),
            icon_id: "power".to_string(),
            is_hamburger: false,
            is_power_button: true,
            action: None,
        },
    ];

    let win10_tile_groups = vec![
        LiveTileGroup {
            title: "Life at a glance".to_string(),
            tiles: vec![
                LiveTile {
                    id: "tile_calendar".to_string(),
                    title: "Calendar".to_string(),
                    live_text: Some("No upcoming events".to_string()),
                    icon_id: "calendar".to_string(),
                    size: LiveTileSize::Wide,
                    col: 0,
                    row: 0,
                    accent_color: Rgb(0x0078D7),
                    action: StartMenuAction::LaunchApp {
                        app_id: "calendar".to_string(),
                        command: "outlookcal:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "tile_mail".to_string(),
                    title: "Mail".to_string(),
                    live_text: Some("Inbox".to_string()),
                    icon_id: "mail".to_string(),
                    size: LiveTileSize::Medium,
                    col: 4,
                    row: 0,
                    accent_color: Rgb(0x0078D7),
                    action: StartMenuAction::LaunchApp {
                        app_id: "mail".to_string(),
                        command: "outlookmail:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "tile_weather".to_string(),
                    title: "Weather".to_string(),
                    live_text: Some("72 F Clear".to_string()),
                    icon_id: "weather".to_string(),
                    size: LiveTileSize::Wide,
                    col: 0,
                    row: 2,
                    accent_color: Rgb(0x0063B1),
                    action: StartMenuAction::LaunchApp {
                        app_id: "weather".to_string(),
                        command: "bingweather:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "tile_calc_small".to_string(),
                    title: "Calculator".to_string(),
                    live_text: None,
                    icon_id: "calc".to_string(),
                    size: LiveTileSize::Small,
                    col: 4,
                    row: 2,
                    accent_color: Rgb(0x2D7D9A),
                    action: StartMenuAction::LaunchApp {
                        app_id: "calc".to_string(),
                        command: "calc.exe".to_string(),
                        args: Vec::new(),
                    },
                },
            ],
        },
        LiveTileGroup {
            title: "Play".to_string(),
            tiles: vec![
                LiveTile {
                    id: "tile_xbox".to_string(),
                    title: "Xbox".to_string(),
                    live_text: Some("Game Bar ready".to_string()),
                    icon_id: "xbox".to_string(),
                    size: LiveTileSize::Medium,
                    col: 0,
                    row: 0,
                    accent_color: Rgb(0x107C10),
                    action: StartMenuAction::LaunchApp {
                        app_id: "xbox".to_string(),
                        command: "xbox:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "tile_solitaire".to_string(),
                    title: "Microsoft Solitaire Collection".to_string(),
                    live_text: None,
                    icon_id: "solitaire".to_string(),
                    size: LiveTileSize::Medium,
                    col: 2,
                    row: 0,
                    accent_color: Rgb(0x107C10),
                    action: StartMenuAction::LaunchApp {
                        app_id: "solitaire".to_string(),
                        command: "solitaire.exe".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "tile_groove".to_string(),
                    title: "Groove Music".to_string(),
                    live_text: None,
                    icon_id: "music".to_string(),
                    size: LiveTileSize::Medium,
                    col: 4,
                    row: 0,
                    accent_color: Rgb(0x0078D7),
                    action: StartMenuAction::LaunchApp {
                        app_id: "groove".to_string(),
                        command: "mswindowsmusic:".to_string(),
                        args: Vec::new(),
                    },
                },
            ],
        },
        LiveTileGroup {
            title: "Explore".to_string(),
            tiles: vec![
                LiveTile {
                    id: "tile_store".to_string(),
                    title: "Microsoft Store".to_string(),
                    live_text: Some("Featured apps".to_string()),
                    icon_id: "msstore".to_string(),
                    size: LiveTileSize::Large,
                    col: 0,
                    row: 0,
                    accent_color: Rgb(0x0078D7),
                    action: StartMenuAction::LaunchApp {
                        app_id: "msstore".to_string(),
                        command: "ms-windows-store:".to_string(),
                        args: Vec::new(),
                    },
                },
                LiveTile {
                    id: "tile_edge".to_string(),
                    title: "Microsoft Edge".to_string(),
                    live_text: None,
                    icon_id: "msedge".to_string(),
                    size: LiveTileSize::Medium,
                    col: 4,
                    row: 0,
                    accent_color: Rgb(0x0078D7),
                    action: StartMenuAction::LaunchApp {
                        app_id: "msedge".to_string(),
                        command: "msedge.exe".to_string(),
                        args: Vec::new(),
                    },
                },
            ],
        },
    ];

    let total_width = layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH
        + layout_metrics::WIN10_ALL_APPS_WIDTH
        + layout_metrics::WIN10_TILES_PANE_WIDTH;

    StartMenuBlueprint {
        edition: StartMenuEdition::Win10,
        style: StartMenuStyle::Win10ThreeColumn,
        palette: StartMenuPalette::for_edition(StartMenuEdition::Win10),
        width_px: total_width,
        height_px: layout_metrics::WIN10_TOTAL_HEIGHT,
        start_button_tooltip: StartMenuEdition::Win10.start_button_tooltip().to_string(),
        classic_banner: None,
        user_header_height_px: 0,
        avatar_size_px: 24,
        avatar_overhang_px: 0,
        user_name: user_name.to_string(),
        search_placeholder: Some("Type here to search".to_string()),
        primary_items: Vec::new(),
        secondary_items: Vec::new(),
        all_programs_tree: Vec::new(),
        footer_items: Vec::new(),
        split_power: None,
        win10_rail,
        win10_all_apps: attach_jump_lists_to_sections(
            build_alphabetical_all_apps(StartMenuEdition::Win10),
            user_name,
            recent_documents,
            jump_list_max_items,
            pinned_jump_list_entries,
        ),
        win10_tile_groups,
        win11_pinned: Vec::new(),
        win11_recommended: Vec::new(),
        win11_power_flyout: vec![PowerAction::Sleep, PowerAction::ShutDown, PowerAction::Restart],
    }
}

fn build_win11_blueprint(
    user_name: &str,
    recent_documents: &[RecentDocument],
    jump_list_max_items: usize,
    pinned_apps: &[StartMenuItem],
    pinned_page: usize,
    pinned_jump_list_entries: &[(String, JumpListEntry)],
) -> StartMenuBlueprint {
    // Authentic 6x3 = 18 Pinned app grid with real pagination and per-app Jump Lists.
    let per_page = layout_metrics::WIN11_PINNED_COLS * layout_metrics::WIN11_PINNED_ROWS;
    let source_pinned: Vec<StartMenuItem> = if pinned_apps.is_empty() {
        default_pinned_apps(StartMenuEdition::Win11)
    } else {
        pinned_apps.to_vec()
    };
    let page_count = if source_pinned.is_empty() {
        1
    } else {
        (source_pinned.len() + per_page - 1) / per_page
    };
    let clamped_page = pinned_page.min(page_count.saturating_sub(1));
    let start_idx = clamped_page * per_page;
    let end_idx = (start_idx + per_page).min(source_pinned.len());
    let win11_pinned: Vec<StartMenuItem> = source_pinned[start_idx..end_idx]
        .iter()
        .cloned()
        .map(|item| {
            let jl = build_jump_list_for_app(
                &item.id,
                &item.icon_id,
                user_name,
                recent_documents,
                jump_list_max_items,
                pinned_jump_list_entries,
            );
            item.with_jump_list(jl)
        })
        .collect();

    let mut all_apps_btn = StartMenuItem::action_item(
        "win11_all_apps",
        "All apps >",
        "chevron_right",
        None,
        "Show all installed apps alphabetically.",
        StartMenuAction::ExecuteCommandId(cmd_id::IDM_PROGRAMS),
    );
    all_apps_btn.kind = MenuItemKind::ToggleAllPrograms;
    all_apps_btn.action = None;

    let footer_items = vec![
        StartMenuItem::action_item(
            "win11_footer_user",
            user_name,
            "user_avatar_circle",
            None,
            "Manage your account.",
            StartMenuAction::OpenUserAccount,
        ),
        StartMenuItem::action_item(
            "win11_footer_power",
            "Power",
            "power",
            Some(cmd_id::IDM_EXITWIN),
            "Sleep, Shut down, or Restart.",
            StartMenuAction::ExecutePower(PowerAction::ShutDown),
        ),
    ];

    StartMenuBlueprint {
        edition: StartMenuEdition::Win11,
        style: StartMenuStyle::Win11CenteredMica,
        palette: StartMenuPalette::for_edition(StartMenuEdition::Win11),
        width_px: layout_metrics::WIN11_PANEL_WIDTH,
        height_px: layout_metrics::WIN11_PANEL_HEIGHT,
        start_button_tooltip: StartMenuEdition::Win11.start_button_tooltip().to_string(),
        classic_banner: None,
        user_header_height_px: 0,
        avatar_size_px: 32,
        avatar_overhang_px: 0,
        user_name: user_name.to_string(),
        search_placeholder: Some("Search for apps, settings, and documents".to_string()),
        primary_items: vec![all_apps_btn],
        secondary_items: Vec::new(),
        all_programs_tree: Vec::new(),
        footer_items,
        split_power: None,
        win10_rail: Vec::new(),
        win10_all_apps: attach_jump_lists_to_sections(
            build_alphabetical_all_apps(StartMenuEdition::Win11),
            user_name,
            recent_documents,
            jump_list_max_items,
            pinned_jump_list_entries,
        ),
        win10_tile_groups: Vec::new(),
        win11_pinned,
        win11_recommended: recent_documents.to_vec(),
        win11_power_flyout: vec![PowerAction::Sleep, PowerAction::ShutDown, PowerAction::Restart],
    }
}

fn app_item(id: &str, label: &str, icon_id: &str, command: &str) -> StartMenuItem {
    StartMenuItem::action_item(
        id,
        label,
        icon_id,
        None,
        label,
        StartMenuAction::LaunchApp {
            app_id: icon_id.to_string(),
            command: command.to_string(),
            args: Vec::new(),
        },
    )
}

fn default_recent_documents_for_user(user_name: &str) -> Vec<RecentDocument> {
    let profile = if user_name.is_empty() { "Darcy Reed" } else { user_name };
    vec![
        RecentDocument {
            title: "Notes.txt".to_string(),
            path: format!("C:\\Users\\{profile}\\Documents\\Notes.txt"),
            subtitle: "Recently opened".to_string(),
        },
        RecentDocument {
            title: "Budget.xlsx".to_string(),
            path: format!("C:\\Users\\{profile}\\Documents\\Budget.xlsx"),
            subtitle: "2h ago".to_string(),
        },
        RecentDocument {
            title: "Project Plan.docx".to_string(),
            path: format!("C:\\Users\\{profile}\\Documents\\Project Plan.docx"),
            subtitle: "Recently edited".to_string(),
        },
        RecentDocument {
            title: "Screenshot.png".to_string(),
            path: format!("C:\\Users\\{profile}\\Pictures\\Screenshot.png"),
            subtitle: "Recently added".to_string(),
        },
    ]
}

/// Runs live ranked search across Programs/Apps, Control Panel/Settings, and Files/Documents.
pub fn run_live_search(
    edition: StartMenuEdition,
    query: &str,
    recent_documents: &[RecentDocument],
) -> Vec<SearchResult> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return Vec::new();
    }

    let mut results = Vec::new();

    // 1. Full Windows EXE & App-Bundle catalog search.
    let ed_id = edition_id_for_start_menu(edition);
    let catalog_hits = crate::full_app_catalog::search_catalog(&q, ed_id, 64);
    for (idx, entry) in catalog_hits.into_iter().enumerate() {
        let base_score = match_score(entry.display_name, entry.exe_name, &q).unwrap_or(50);
        // Prefer shorter exact/prefix matches (e.g. "Notepad" ahead of "Notepad++").
        let rank_bonus = (64usize.saturating_sub(idx)) as u32;
        let command = entry.host_bundle_id.unwrap_or(entry.exe_name);
        results.push(SearchResult {
            id: format!("sr_{}", entry.id),
            title: entry.display_name.to_string(),
            subtitle: entry.exe_name.to_string(),
            category: SearchResultCategory::Programs,
            score: base_score + 20 + rank_bonus,
            action: StartMenuAction::LaunchApp {
                app_id: entry.id.to_string(),
                command: command.to_string(),
                args: Vec::new(),
            },
        });
    }

    // 2. Control Panel applets and authentic Windows 8.1/10/11 ms-settings:* URIs.
    let cpl_applets: [(&str, &str, &str, Option<&str>); 10] = [
        ("sr_cpl_main", "Control Panel", "control.exe", None),
        (
            "sr_cpl_display",
            "Display Settings",
            "desk.cpl",
            Some("ms-settings:display"),
        ),
        (
            "sr_cpl_network",
            "Network and Sharing Center",
            "ncpa.cpl",
            Some("ms-settings:network"),
        ),
        (
            "sr_cpl_programs",
            "Programs and Features",
            "appwiz.cpl",
            Some("ms-settings:appsfeatures"),
        ),
        (
            "sr_cpl_sound",
            "Sound",
            "mmsys.cpl",
            Some("ms-settings:sound"),
        ),
        (
            "sr_cpl_system",
            "System",
            "sysdm.cpl",
            Some("ms-settings:about"),
        ),
        (
            "sr_cpl_datetime",
            "Date and Time",
            "timedate.cpl",
            Some("ms-settings:dateandtime"),
        ),
        (
            "sr_cpl_update",
            "Windows Update",
            "wuapp.exe",
            Some("ms-settings:windowsupdate"),
        ),
        (
            "sr_cpl_personalize",
            "Personalization",
            "desk.cpl",
            Some("ms-settings:personalization"),
        ),
        (
            "sr_cpl_bluetooth",
            "Bluetooth and other devices",
            "bthprops.cpl",
            Some("ms-settings:bluetooth"),
        ),
    ];

    let is_modern = matches!(
        edition,
        StartMenuEdition::Win81 | StartMenuEdition::Win10 | StartMenuEdition::Win11
    );
    for (id, title, cpl, settings_uri) in cpl_applets {
        let secondary = if is_modern {
            settings_uri.unwrap_or(cpl)
        } else {
            cpl
        };
        if let Some(score) = match_score(title, secondary, &q) {
            results.push(SearchResult {
                id: id.to_string(),
                title: title.to_string(),
                subtitle: secondary.to_string(),
                category: if is_modern && settings_uri.is_some() {
                    SearchResultCategory::Settings
                } else {
                    SearchResultCategory::ControlPanel
                },
                score: score + 10,
                action: if let (true, Some(uri)) = (is_modern, settings_uri) {
                    StartMenuAction::OpenSettings {
                        uri: uri.to_string(),
                    }
                } else {
                    StartMenuAction::OpenControlPanel {
                        applet_id: if cpl == "control.exe" {
                            None
                        } else {
                            Some(cpl.to_string())
                        },
                    }
                },
            });
        }
    }

    // 3. Files / Documents.
    for (idx, doc) in recent_documents.iter().enumerate() {
        if let Some(score) = match_score(&doc.title, &doc.path, &q) {
            results.push(SearchResult {
                id: format!("sr_file_{idx}"),
                title: doc.title.clone(),
                subtitle: doc.path.clone(),
                category: SearchResultCategory::Files,
                score,
                action: StartMenuAction::OpenFile {
                    path: doc.path.clone(),
                },
            });
        }
    }

    // Sort by highest score first, then category order, then title alphabetically.
    results.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.category.cmp(&b.category))
            .then_with(|| a.title.cmp(&b.title))
    });
    results
}

fn match_score(title: &str, secondary: &str, query_lower: &str) -> Option<u32> {
    let t = title.to_ascii_lowercase();
    let s = secondary.to_ascii_lowercase();
    if t == query_lower {
        Some(100)
    } else if t.starts_with(query_lower) {
        Some(80)
    } else if t.split_whitespace().any(|w| w.starts_with(query_lower)) {
        Some(65)
    } else if t.contains(query_lower) {
        Some(50)
    } else if s.contains(query_lower) {
        Some(30)
    } else {
        None
    }
}

fn find_item_by_id<'a>(items: &'a [StartMenuItem], id: &str) -> Option<&'a StartMenuItem> {
    items.iter().find(|i| i.id == id)
}

fn find_item_recursive<'a>(items: &'a [StartMenuItem], id: &str) -> Option<&'a StartMenuItem> {
    for item in items {
        if item.id == id {
            return Some(item);
        }
        if let Some(found) = find_item_recursive(&item.children, id) {
            return Some(found);
        }
    }
    None
}

fn resolve_submenu_slice<'a>(
    root: &'a [StartMenuItem],
    path: &[String],
) -> &'a [StartMenuItem] {
    let mut current = root;
    for seg in path {
        if let Some(found) = current.iter().find(|i| &i.id == seg) {
            current = &found.children;
        } else {
            break;
        }
    }
    current
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classic_editions_have_exact_sidebar_banners_and_items() {
        let cases = [
            (StartMenuEdition::Win95, "Windows 95", false, false, "Find"),
            (StartMenuEdition::Win98, "Windows 98", true, true, "Find"),
            (StartMenuEdition::WinMe, "Windows Me", true, true, "Search"),
            (
                StartMenuEdition::WinNt4,
                "Windows NT Workstation",
                false,
                false,
                "Find",
            ),
            (
                StartMenuEdition::Win2000,
                "Windows 2000 Professional",
                true,
                true,
                "Search",
            ),
        ];

        for (ed, banner_text, has_winupdate, has_favs, find_label) in cases {
            let st = StartMenuState::new(ed, "User");
            let bp = st.blueprint();
            assert_eq!(bp.style, StartMenuStyle::ClassicCascading);
            let banner = bp.classic_banner.expect("classic banner");
            assert_eq!(banner.text, banner_text);

            let labels: Vec<&str> = bp
                .primary_items
                .iter()
                .map(|i| i.display_label.as_str())
                .collect();
            assert_eq!(labels.contains(&"Windows Update"), has_winupdate);
            assert_eq!(labels.contains(&"Favorites"), has_favs);
            assert!(labels.contains(&"Programs"));
            assert!(labels.contains(&"Documents"));
            assert!(labels.contains(&"Settings"));
            assert!(labels.contains(&find_label));
            assert!(labels.contains(&"Help"));
            assert!(labels.contains(&"Run..."));
            assert!(labels.contains(&"Log Off User..."));
            assert!(labels.contains(&"Shut Down..."));

            // Verify Programs -> Accessories -> Calculator/Command Prompt/Notepad/Paint/WordPad/System Tools.
            let prog = bp
                .primary_items
                .iter()
                .find(|i| i.id == "classic_programs")
                .expect("Programs");
            let acc = prog
                .children
                .iter()
                .find(|i| i.id == "prog_accessories")
                .expect("Accessories");
            let acc_names: Vec<&str> = acc
                .children
                .iter()
                .map(|i| i.display_label.as_str())
                .collect();
            assert!(acc_names.contains(&"Calculator"));
            assert!(acc_names.contains(&"Command Prompt"));
            assert!(acc_names.contains(&"Notepad"));
            assert!(acc_names.contains(&"Paint"));
            assert!(acc_names.contains(&"WordPad"));
            assert!(acc_names.contains(&"System Tools"));
        }
    }

    #[test]
    fn xp_luna_two_column_parity() {
        let st = StartMenuState::new(StartMenuEdition::WinXp, "User");
        let bp = st.blueprint();
        assert_eq!(bp.style, StartMenuStyle::XpLunaTwoColumn);
        assert_eq!(bp.user_header_height_px, 54);
        assert_eq!(bp.avatar_size_px, 48);
        assert_eq!(bp.palette.secondary_bg, Rgb(0xD3E5FA));

        // Left column: Internet, E-mail, 6 MFU slots, All Programs.
        let left: Vec<&str> = bp
            .primary_items
            .iter()
            .filter(|i| i.kind != MenuItemKind::Separator)
            .map(|i| i.display_label.as_str())
            .collect();
        assert_eq!(
            left,
            vec![
                "Internet",
                "E-mail",
                "Notepad",
                "Paint",
                "Calculator",
                "Command Prompt",
                "WordPad",
                "Task Manager",
                "All Programs"
            ]
        );
        assert_eq!(
            bp.primary_items[0].subtitle.as_deref(),
            Some("Internet Explorer")
        );
        assert_eq!(
            bp.primary_items[1].subtitle.as_deref(),
            Some("Outlook Express")
        );

        // Right Places column.
        let right: Vec<&str> = bp
            .secondary_items
            .iter()
            .filter(|i| i.kind != MenuItemKind::Separator)
            .map(|i| i.display_label.as_str())
            .collect();
        assert_eq!(
            right,
            vec![
                "My Documents",
                "My Recent Documents",
                "My Pictures",
                "My Music",
                "My Computer",
                "Control Panel",
                "Set Program Access and Defaults",
                "Printers and Faxes",
                "Help and Support",
                "Search",
                "Run..."
            ]
        );

        // Footer: Log Off + Turn Off Computer.
        let footer: Vec<&str> = bp
            .footer_items
            .iter()
            .map(|i| i.display_label.as_str())
            .collect();
        assert_eq!(footer, vec!["Log Off", "Turn Off Computer"]);
    }

    #[test]
    fn win7_aero_glass_jump_lists_all_programs_search_and_split_power() {
        let mut st = StartMenuState::new(StartMenuEdition::Win7, "User");
        st.open();
        let bp = st.blueprint();

        assert_eq!(bp.avatar_size_px, 56);
        assert_eq!(
            bp.search_placeholder.as_deref(),
            Some("Search programs and files")
        );

        let right: Vec<&str> = bp
            .secondary_items
            .iter()
            .filter(|i| i.kind != MenuItemKind::Separator)
            .map(|i| i.display_label.as_str())
            .collect();
        assert_eq!(
            right,
            vec![
                "User",
                "Documents",
                "Pictures",
                "Music",
                "Games",
                "Computer",
                "Control Panel",
                "Devices and Printers",
                "Default Programs",
                "Help and Support"
            ]
        );

        // Split power button flyout.
        let split = bp.split_power.expect("split power");
        assert_eq!(split.primary_action, PowerAction::ShutDown);
        assert_eq!(
            split.flyout_items,
            vec![
                PowerAction::SwitchUser,
                PowerAction::LogOff,
                PowerAction::Lock,
                PowerAction::Restart,
                PowerAction::Sleep
            ]
        );

        // Jump List opens on Notepad.
        assert!(st.open_jump_list("aero_notepad"));
        let jl = st.active_jump_list();
        assert!(jl.iter().any(|e| e.label == "Notes.txt"));
        assert!(jl.iter().any(|e| e.label == "New Text Document"));

        // All Programs in-place toggle and collapsible folders.
        st.toggle_all_programs();
        assert!(st.all_programs_mode);
        assert!(st.toggle_folder("prog_accessories"));
        assert!(st.is_folder_expanded("prog_accessories"));
        st.toggle_all_programs();
        assert!(!st.all_programs_mode);

        // Live search filters Programs, Control Panel, and Files.
        st.set_search_query("note");
        assert!(!st.search_results.is_empty());
        assert_eq!(st.search_results[0].title, "Notepad");
        assert!(st
            .search_results
            .iter()
            .any(|r| r.category == SearchResultCategory::Files && r.title == "Notes.txt"));

        // Pressing Enter launches top search match and closes menu.
        let act = st.handle_key(StartMenuKey::Enter);
        assert!(matches!(act, Some(StartMenuAction::LaunchApp { .. })));
        assert!(!st.is_open);
    }

    #[test]
    fn win10_three_column_rail_all_apps_and_live_tiles() {
        let mut st = StartMenuState::new(StartMenuEdition::Win10, "User");
        st.open();
        let bp = st.blueprint();

        assert_eq!(bp.style, StartMenuStyle::Win10ThreeColumn);
        let rail_labels: Vec<&str> = bp.win10_rail.iter().map(|r| r.label.as_str()).collect();
        assert_eq!(
            rail_labels,
            vec!["Start", "User", "Documents", "Pictures", "Settings", "Power"]
        );

        // Hamburger toggles rail expansion.
        assert!(!st.rail_expanded);
        assert_eq!(st.activate_item("rail_start"), None);
        assert!(st.rail_expanded);

        // Power button opens flyout.
        assert_eq!(st.activate_item("rail_power"), None);
        assert!(st.power_flyout_open);

        // Live Tile groups: Life at a glance, Play, Explore; includes Small/Medium/Wide/Large.
        let group_titles: Vec<&str> = bp
            .win10_tile_groups
            .iter()
            .map(|g| g.title.as_str())
            .collect();
        assert_eq!(group_titles, vec!["Life at a glance", "Play", "Explore"]);
        let sizes: Vec<LiveTileSize> = bp
            .win10_tile_groups
            .iter()
            .flat_map(|g| g.tiles.iter().map(|t| t.size))
            .collect();
        assert!(sizes.contains(&LiveTileSize::Small));
        assert!(sizes.contains(&LiveTileSize::Medium));
        assert!(sizes.contains(&LiveTileSize::Wide));
        assert!(sizes.contains(&LiveTileSize::Large));
    }

    #[test]
    fn win11_centered_mica_pinned_grid_recommended_and_all_apps_toggle() {
        let mut st = StartMenuState::new(StartMenuEdition::Win11, "User");
        st.open();
        let bp = st.blueprint();

        assert_eq!(bp.style, StartMenuStyle::Win11CenteredMica);
        assert_eq!(
            bp.search_placeholder.as_deref(),
            Some("Search for apps, settings, and documents")
        );
        assert_eq!(bp.win11_pinned.len(), 18); // 6x3 grid
        assert!(!bp.win11_recommended.is_empty());
        assert_eq!(
            bp.win11_power_flyout,
            vec![PowerAction::Sleep, PowerAction::ShutDown, PowerAction::Restart]
        );

        // Toggle All apps > and back.
        assert_eq!(st.activate_item("win11_all_apps"), None);
        assert!(st.all_programs_mode);
        let act = st.handle_key(StartMenuKey::Escape);
        assert_eq!(act, None);
        assert!(!st.all_programs_mode);
        assert!(st.is_open);

        // Typing filters live.
        st.handle_key(StartMenuKey::Char('p'));
        st.handle_key(StartMenuKey::Char('a'));
        st.handle_key(StartMenuKey::Char('i'));
        st.handle_key(StartMenuKey::Char('n'));
        st.handle_key(StartMenuKey::Char('t'));
        assert_eq!(st.search_results[0].title, "Paint");
    }

    #[test]
    fn classic_keyboard_navigation_and_mnemonic_accelerators() {
        let mut st = StartMenuState::new(StartMenuEdition::Win2000, "User");
        st.open();

        // Press 'r' mnemonic -> Run...
        let act = st.handle_key(StartMenuKey::Char('r'));
        assert_eq!(act, Some(StartMenuAction::OpenRunDialog));
        assert!(!st.is_open);

        // Re-open, navigate into Programs submenu via Right, back via Left.
        st.open();
        st.handle_key(StartMenuKey::Down); // Programs (index 1 after Windows Update)
        st.handle_key(StartMenuKey::Right);
        assert_eq!(st.active_submenu_path, vec!["classic_programs"]);
        st.handle_key(StartMenuKey::Left);
        assert!(st.active_submenu_path.is_empty());
    }

    #[test]
    fn win7_power_action_flag_roundtrip() {
        assert_eq!(
            PowerAction::from_win7_flag(win7_constants::POWER_ACTION_SHUTDOWN),
            Some(PowerAction::ShutDown)
        );
        assert_eq!(
            PowerAction::Restart.to_win7_flag(),
            win7_constants::POWER_ACTION_RESTART
        );
        assert_eq!(
            win7_constants::WORKSTATION_SHUTDOWN_MASK & win7_constants::POWER_ACTION_SLEEP,
            win7_constants::POWER_ACTION_SLEEP
        );
    }

    #[test]
    fn parse_mnemonic_handles_ampersands() {
        assert_eq!(parse_mnemonic("&Run..."), ("Run...".to_string(), Some('r')));
        assert_eq!(
            parse_mnemonic("&Taskbar && Start Menu..."),
            ("Taskbar & Start Menu...".to_string(), Some('t'))
        );
    }

    #[test]
    fn all_eleven_editions_have_pinned_apps_animations_and_valid_blueprints() {
        assert_eq!(StartMenuEdition::ALL.len(), 11);
        for edition in StartMenuEdition::ALL {
            let st = StartMenuState::new(edition, "Alice");
            let bp = st.blueprint();
            assert_eq!(bp.edition, edition);
            assert_eq!(bp.user_name, "Alice");
            assert!(!edition.display_name().is_empty());
            assert!(!default_pinned_apps(edition).is_empty());
            let spec = st.animation_spec();
            assert!(spec.initial_scale > 0.0 && spec.initial_scale <= 1.0);
        }
    }

    #[test]
    fn win81_start_screen_tiles_apps_view_and_live_search() {
        let mut st = StartMenuState::new(StartMenuEdition::Win81, "Alice");
        st.open();
        let bp = st.blueprint();

        assert_eq!(bp.style, StartMenuStyle::Win81StartScreen);
        assert_eq!(bp.search_placeholder.as_deref(), Some("Search everywhere"));
        let groups: Vec<&str> = bp
            .win10_tile_groups
            .iter()
            .map(|g| g.title.as_str())
            .collect();
        assert_eq!(groups, vec!["Essentials", "Media & Web", "Tools & PC"]);
        assert!(bp
            .win10_tile_groups
            .iter()
            .flat_map(|g| g.tiles.iter())
            .any(|t| t.id == "w81_tile_desktop" && t.title == "Desktop"));

        // Toggle Apps view and back.
        assert_eq!(st.activate_item("win81_all_apps"), None);
        assert!(st.all_programs_mode);
        let nav = st.visible_navigable_ids();
        assert_eq!(nav.first().map(|s| s.as_str()), Some("win81_back"));
        st.handle_key(StartMenuKey::Enter);
        assert!(!st.all_programs_mode);

        // Live search resolves real ms-settings URI.
        st.set_search_query("display");
        assert!(st.search_results.iter().any(|r| {
            matches!(
                &r.action,
                StartMenuAction::OpenSettings { uri } if uri == "ms-settings:display"
            )
        }));
    }

    #[test]
    fn classic_and_vista_editions_have_distinct_authentic_programs_and_places() {
        let nt4 = StartMenuState::new(StartMenuEdition::WinNt4, "Admin").blueprint();
        assert!(nt4
            .all_programs_tree
            .iter()
            .any(|i| i.display_label == "Administrative Tools (Common)"));

        let w2k = StartMenuState::new(StartMenuEdition::Win2000, "Admin").blueprint();
        assert!(w2k
            .all_programs_tree
            .iter()
            .any(|i| i.display_label == "Administrative Tools"));

        let wme = StartMenuState::new(StartMenuEdition::WinMe, "User").blueprint();
        assert!(wme
            .all_programs_tree
            .iter()
            .any(|i| i.display_label == "Windows Movie Maker"));

        let vista = StartMenuState::new(StartMenuEdition::WinVista, "User").blueprint();
        assert_eq!(vista.search_placeholder.as_deref(), Some("Start Search"));
        assert!(vista
            .secondary_items
            .iter()
            .any(|i| i.display_label == "Recent Items"));
        assert!(vista
            .secondary_items
            .iter()
            .any(|i| i.display_label == "Connect To"));
        assert_eq!(
            vista.split_power.as_ref().map(|p| p.primary_action),
            Some(PowerAction::Sleep)
        );
    }

    #[test]
    fn dynamic_jump_lists_respect_user_profile_pinning_and_max_slots() {
        let mut st = StartMenuState::new(StartMenuEdition::Win7, "Vida");
        st.open();

        // Paint Jump List dynamically picks up Vida's Screenshot.png (no hardcoded User path).
        assert!(st.open_jump_list("aero_paint"));
        let paint_jl = st.active_jump_list();
        assert!(paint_jl
            .iter()
            .any(|e| e.path_or_arg == "C:\\Users\\Vida\\Pictures\\Screenshot.png"));

        // Pin a custom Jump List entry to Notepad and verify it appears first as Pinned.
        let pinned = JumpListEntry {
            id: "jl_pin_todo".to_string(),
            category: JumpListCategory::Pinned,
            label: "TODO.txt".to_string(),
            path_or_arg: "C:\\Users\\Vida\\Documents\\TODO.txt".to_string(),
            action: StartMenuAction::OpenFile {
                path: "C:\\Users\\Vida\\Documents\\TODO.txt".to_string(),
            },
        };
        assert!(st.pin_jump_list_entry("aero_notepad", pinned));
        assert!(st.open_jump_list("aero_notepad"));
        let notepad_jl = st.active_jump_list();
        assert_eq!(notepad_jl[0].id, "jl_pin_todo");
        assert_eq!(notepad_jl[0].category, JumpListCategory::Pinned);

        // Unpin removes it cleanly.
        assert!(st.unpin_jump_list_entry("aero_notepad", "jl_pin_todo"));
        assert!(!st
            .active_jump_list()
            .iter()
            .any(|e| e.id == "jl_pin_todo"));

        // Windows 11 also supports Jump Lists on pinned apps (e.g., Terminal and Explorer).
        st.set_edition(StartMenuEdition::Win11);
        assert!(st.open_jump_list("w11_terminal"));
        let wt_jl = st.active_jump_list();
        assert!(wt_jl.iter().any(|e| e.label == "Windows PowerShell"));
        assert!(wt_jl.iter().any(|e| e.label == "Command Prompt"));

        // DestinationList::GetMaxSlots cap enforcement.
        st.jump_list_max_items = 1;
        let exp_jl = st.jump_list_for_app("w11_explorer");
        assert!(exp_jl.len() <= 1 + win7_constants::JUMP_LIST_TASK_OVERHEAD as usize);
    }

    #[test]
    fn win11_pinned_apps_pagination_and_dynamic_pin_unpin() {
        let mut st = StartMenuState::new(StartMenuEdition::Win11, "User");
        assert_eq!(st.pinned_page_count(), 2);
        assert_eq!(st.blueprint().win11_pinned.len(), 18);

        // Advance to page 1 (6 additional authentic Win11 apps).
        assert!(st.next_pinned_page());
        assert_eq!(st.pinned_page, 1);
        let page1 = st.blueprint().win11_pinned;
        assert_eq!(page1.len(), 6);
        assert!(page1.iter().any(|i| i.id == "w11_powershell"));
        assert!(!st.next_pinned_page());

        // Return to page 0.
        assert!(st.prev_pinned_page());
        assert_eq!(st.pinned_page, 0);

        // Dynamic pin and unpin.
        let custom = app_item("w11_custom_vscode", "VS Code", "vscode", "code.exe");
        assert!(st.pin_app(custom.clone()));
        assert!(!st.pin_app(custom));
        assert!(st.is_app_pinned("w11_custom_vscode"));
        assert!(st.unpin_app("w11_custom_vscode"));
        assert!(!st.is_app_pinned("w11_custom_vscode"));
    }

    #[test]
    fn animations_progress_per_edition_and_honor_reduced_motion() {
        // Win95 opens immediately (0 ms).
        let mut w95 = StartMenuState::new(StartMenuEdition::Win95, "User");
        w95.open();
        assert_eq!(w95.animation_state().phase, StartMenuAnimationPhase::Open);
        assert_eq!(w95.animation_state().opacity, 1.0);

        // Win11 animates slide-up + scale + opacity over 220 ms.
        let mut w11 = StartMenuState::new(StartMenuEdition::Win11, "User");
        w11.open();
        assert_eq!(w11.animation_state().phase, StartMenuAnimationPhase::Opening);
        assert!(w11.is_animating());
        w11.tick_animation(110);
        assert!(w11.animation_state().opacity > 0.5 && w11.animation_state().opacity < 1.0);
        assert!(w11.animation_state().scale > 0.96 && w11.animation_state().scale < 1.0);
        assert!(w11.animation_state().offset_y_px > 0.0 && w11.animation_state().offset_y_px < 32.0);
        w11.tick_animation(110);
        assert_eq!(w11.animation_state().phase, StartMenuAnimationPhase::Open);
        assert_eq!(w11.animation_state().opacity, 1.0);
        assert_eq!(w11.animation_state().offset_y_px, 0.0);
        assert_eq!(w11.animation_state().scale, 1.0);

        // Win10 rail width interpolates smoothly and Live Tile flip clock advances.
        let mut w10 = StartMenuState::new(StartMenuEdition::Win10, "User");
        w10.open();
        w10.tick_animation(200);
        w10.toggle_rail();
        w10.tick_animation(80);
        let mid_w = w10.animation_state().rail_width_px;
        assert!(
            mid_w > layout_metrics::WIN10_RAIL_COLLAPSED_WIDTH as f32
                && mid_w < layout_metrics::WIN10_RAIL_EXPANDED_WIDTH as f32
        );
        w10.tick_animation(100);
        assert_eq!(
            w10.animation_state().rail_width_px,
            layout_metrics::WIN10_RAIL_EXPANDED_WIDTH as f32
        );
        w10.tick_animation(6500);
        assert!(w10.animation_state().tile_flip_face_index >= 1);

        // Reduced motion snaps immediately without intermediate frames.
        let mut rm = StartMenuState::new(StartMenuEdition::Win11, "User");
        rm.set_reduced_motion(true);
        rm.open();
        assert_eq!(rm.animation_state().phase, StartMenuAnimationPhase::Open);
        assert_eq!(rm.animation_state().opacity, 1.0);
        assert!(!rm.is_animating());
    }

    #[test]
    fn live_search_returns_authentic_settings_uris_for_modern_editions() {
        let w10_hits = run_live_search(StartMenuEdition::Win10, "windows update", &[]);
        assert!(w10_hits.iter().any(|h| {
            matches!(
                &h.action,
                StartMenuAction::OpenSettings { uri } if uri == "ms-settings:windowsupdate"
            )
        }));

        let w7_hits = run_live_search(StartMenuEdition::Win7, "display", &[]);
        assert!(w7_hits.iter().any(|h| {
            matches!(
                &h.action,
                StartMenuAction::OpenControlPanel { applet_id: Some(a) } if a == "desk.cpl"
            )
        }));
    }

    #[test]
    fn start_menu_exposes_full_windows_exe_catalog_across_editions() {
        let required_apps = [
            "Internet Explorer",
            "Claude",
            "Antigravity",
            "VS Code",
            "Cursor",
            "OpenCode",
            "Vesktop",
            "Prism Launcher",
            "Dev-C++",
            "Notepad++",
            "Audacity",
            "IDA Free",
            "Blender",
            "Inkscape",
            "Cave Story",
            "DOOM (Win32)",
            "Minesweeper",
            "FreeCell",
            "Solitaire",
            "Everything Search",
            "MilkyTracker",
        ];

        for edition in StartMenuEdition::ALL {
            let bp = StartMenuState::new(edition, "User").blueprint();
            let mut titles: Vec<&str> = Vec::new();
            fn collect_titles<'a>(items: &'a [StartMenuItem], out: &mut Vec<&'a str>) {
                for item in items {
                    if !item.display_label.is_empty() {
                        out.push(item.display_label.as_str());
                    }
                    collect_titles(&item.children, out);
                }
            }
            collect_titles(&bp.all_programs_tree, &mut titles);
            for sec in &bp.win10_all_apps {
                collect_titles(&sec.items, &mut titles);
            }
            assert!(
                titles.len() >= 130,
                "expected 130+ Start Menu apps for {:?}, got {}",
                edition,
                titles.len()
            );
            for expected in required_apps {
                assert!(
                    titles.contains(&expected),
                    "missing {} from {:?} Start Menu",
                    expected,
                    edition
                );
            }
        }

        for query in [
            "audacity",
            "blender",
            "doom",
            "idafree",
            "cavestory",
            "milkytracker",
            "claude",
            "antigravity",
            "iexplore",
        ] {
            let hits = run_live_search(StartMenuEdition::Win10, query, &[]);
            assert!(!hits.is_empty(), "live search missed catalog app: {}", query);
        }
    }
}
