#![forbid(unsafe_code)]

//! Reassembled Windows 11 Microsoft Store UWP (`WinStore.App.exe`,
//! `Microsoft.WindowsStore_8wekyb3d8bbwe`, v22408.1401.6.0).
//!
//! Direct 1:1 Rust port of `recomp-c/uwp/uwp_store.c` covering:
//! - Left navigation rail (Home, Apps, Gaming, Library, Downloads, Settings)
//! - Top header bar with back navigation, search input, and dark/light theme toggle
//! - Featured hero spotlight carousel with prev/next, slide dots, and CTA button
//! - Category and library filter chips with responsive app card grid
//! - Product detail page with ratings, metadata, install/update/open/uninstall controls
//! - Live install queue and downloads manager with pause, resume, cancel, and tick progress
//! - `RecompDialogSpec` / `RecompMenuItem` / `RecompAccel` / `RecompDialogTree` resource tables
//! - Crisp Windows 11 WinUI 3 / Fluent RGBA32 rendering via `recomp::uxtheme`

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// PE / MSIX Package Metadata & Window Classes
// ---------------------------------------------------------------------------

pub const STORE_PE_FILE_NAME: &str = "WinStore.App.exe";
pub const STORE_PACKAGE_FAMILY: &str = "Microsoft.WindowsStore_8wekyb3d8bbwe";
pub const STORE_APP_VERSION: &str = "22408.1401.6.0";
pub const STORE_MAIN_WND_CLASS: &str = "ApplicationFrameWindow";
pub const STORE_CORE_WND_CLASS: &str = "Windows.UI.Core.CoreWindow";
pub const STORE_XAML_ISLAND_CLASS: &str = "Windows.UI.Composition.DesktopWindowContentBridge";

// ---------------------------------------------------------------------------
// Dialog, Menu, and Accelerator Resource IDs
// ---------------------------------------------------------------------------

pub const IDD_STORE_MAIN: u32 = 100;
pub const IDD_STORE_DETAIL: u32 = 101;
pub const IDD_STORE_DOWNLOADS: u32 = 102;
pub const IDD_STORE_SETTINGS: u32 = 103;

pub const IDM_STORE_MAIN: u32 = 200;
pub const IDM_STORE_APP_CTX: u32 = 201;
pub const IDA_STORE_ACCEL: u32 = 300;

// ---------------------------------------------------------------------------
// Win32 Message & Virtual Key Constants
// ---------------------------------------------------------------------------

pub const WM_COMMAND: u32 = 0x0111;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_MOUSEWHEEL: u32 = 0x020A;

pub const VK_BACK: u32 = 0x08;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_F5: u32 = 0x74;
pub const VK_KEY_1: u32 = 0x31;
pub const VK_KEY_2: u32 = 0x32;
pub const VK_KEY_3: u32 = 0x33;
pub const VK_KEY_4: u32 = 0x34;
pub const VK_KEY_5: u32 = 0x35;
pub const VK_KEY_6: u32 = 0x36;
pub const VK_KEY_F: u32 = 0x46;
pub const VK_KEY_R: u32 = 0x52;

pub const STORE_TIMER_DOWNLOAD_TICK: u32 = 1;

// ---------------------------------------------------------------------------
// Control & Command IDs (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

pub const ID_OK: u32 = 1;
pub const ID_CANCEL: u32 = 2;

// Left navigation rail controls
pub const ID_NAV_HOME: u32 = 1001;
pub const ID_NAV_APPS: u32 = 1002;
pub const ID_NAV_GAMING: u32 = 1003;
pub const ID_NAV_LIBRARY: u32 = 1004;
pub const ID_NAV_DOWNLOADS: u32 = 1005;
pub const ID_NAV_SETTINGS: u32 = 1006;
pub const ID_NAV_ACCOUNT: u32 = 1007;

// Top header controls
pub const ID_HDR_BACK: u32 = 1101;
pub const ID_HDR_SEARCH: u32 = 1102;
pub const ID_HDR_SEARCH_GO: u32 = 1103;
pub const ID_HDR_SEARCH_CLEAR: u32 = 1104;
pub const ID_HDR_THEME: u32 = 1105;
pub const ID_HDR_REFRESH: u32 = 1106;

// Featured hero banner controls
pub const ID_HERO_PREV: u32 = 1201;
pub const ID_HERO_NEXT: u32 = 1202;
pub const ID_HERO_ACTION: u32 = 1203;
pub const ID_HERO_DETAILS: u32 = 1204;
pub const ID_HERO_DOT_BASE: u32 = 1210;

// Category and library filter chips
pub const ID_CAT_ALL: u32 = 1301;
pub const ID_CAT_PRODUCTIVITY: u32 = 1302;
pub const ID_CAT_DEVELOPER: u32 = 1303;
pub const ID_CAT_MEDIA: u32 = 1304;
pub const ID_CAT_GAMES: u32 = 1305;
pub const ID_CAT_UTILITIES: u32 = 1306;

pub const ID_LIB_ALL: u32 = 1351;
pub const ID_LIB_INSTALLED: u32 = 1352;
pub const ID_LIB_UPDATES: u32 = 1353;
pub const ID_LIB_GET_UPDATES: u32 = 1354;

// Product detail page controls
pub const ID_DETAIL_PRIMARY: u32 = 1401;
pub const ID_DETAIL_UNINSTALL: u32 = 1402;
pub const ID_DETAIL_SHARE: u32 = 1403;
pub const ID_DETAIL_BACK: u32 = 1404;

// Downloads & install queue controls
pub const ID_DL_CHECK_UPDATES: u32 = 1501;
pub const ID_DL_UPDATE_ALL: u32 = 1502;
pub const ID_DL_PAUSE_ALL: u32 = 1503;
pub const ID_DL_RESUME_ALL: u32 = 1504;
pub const ID_DL_CLEAR_DONE: u32 = 1505;
pub const ID_DL_TICK_STEP: u32 = 1506;

// Settings dialog controls
pub const ID_SET_AUTO_UPDATE: u32 = 1601;
pub const ID_SET_OFFLINE_PERMS: u32 = 1602;
pub const ID_SET_VIDEO_AUTOPLAY: u32 = 1603;
pub const ID_SET_THEME_DARK: u32 = 1604;
pub const ID_SET_THEME_LIGHT: u32 = 1605;
pub const ID_SET_CLOSE: u32 = 1606;

// Dynamic item ID bases
pub const ID_CARD_BASE: u32 = 2000;
pub const ID_CARD_ACTION_BASE: u32 = 2100;
pub const ID_DL_ROW_PAUSE_BASE: u32 = 2200;
pub const ID_DL_ROW_CANCEL_BASE: u32 = 2300;

// ---------------------------------------------------------------------------
// Layout Constants (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

pub const STORE_MAX_APPS: usize = 16;
pub const STORE_MAX_HERO: usize = 3;
pub const STORE_MAX_QUEUE: usize = 8;
pub const STORE_MAX_SEARCH_LEN: usize = 64;

pub const STORE_TITLEBAR_H: i32 = 32;
pub const STORE_HEADER_H: i32 = 52;
pub const STORE_NAV_RAIL_W: i32 = 76;
pub const STORE_NAV_ITEM_H: i32 = 58;
pub const STORE_STATUSBAR_H: i32 = 26;
pub const STORE_CONTENT_PAD: i32 = 20;
pub const STORE_HERO_H: i32 = 210;
pub const STORE_CHIP_BAR_H: i32 = 38;
pub const STORE_CHIP_W: i32 = 104;
pub const STORE_CHIP_H: i32 = 28;
pub const STORE_CHIP_GAP: i32 = 8;

pub const STORE_CARD_W: i32 = 212;
pub const STORE_CARD_H: i32 = 148;
pub const STORE_CARD_GAP: i32 = 14;
pub const STORE_QUEUE_ROW_H: i32 = 68;
pub const STORE_QUEUE_GAP: i32 = 10;

// ---------------------------------------------------------------------------
// Win32 Style Flags for Resource Tables
// ---------------------------------------------------------------------------

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;

const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;
const FALT: u16 = 0x0010;

// ---------------------------------------------------------------------------
// Authentic PE / UWP Resource Tables
// ---------------------------------------------------------------------------

const MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 26,
        cx: 40,
        cy: 22,
    },
    RecompControlSpec {
        id: ID_NAV_APPS,
        class_name: "BUTTON",
        text: "Apps",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 52,
        cx: 40,
        cy: 22,
    },
    RecompControlSpec {
        id: ID_NAV_GAMING,
        class_name: "BUTTON",
        text: "Gaming",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 78,
        cx: 40,
        cy: 22,
    },
    RecompControlSpec {
        id: ID_NAV_LIBRARY,
        class_name: "BUTTON",
        text: "Library",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 104,
        cx: 40,
        cy: 22,
    },
    RecompControlSpec {
        id: ID_NAV_DOWNLOADS,
        class_name: "BUTTON",
        text: "Downloads",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 130,
        cx: 40,
        cy: 22,
    },
    RecompControlSpec {
        id: ID_NAV_SETTINGS,
        class_name: "BUTTON",
        text: "Settings",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 286,
        cx: 40,
        cy: 22,
    },
    RecompControlSpec {
        id: ID_HDR_BACK,
        class_name: "BUTTON",
        text: "Back",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 52,
        y: 6,
        cx: 26,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_HDR_SEARCH,
        class_name: "EDIT",
        text: "Search apps, games, and more",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 120,
        y: 6,
        cx: 220,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_HDR_THEME,
        class_name: "BUTTON",
        text: "Theme",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 438,
        y: 6,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_HERO_ACTION,
        class_name: "BUTTON",
        text: "Get",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 68,
        y: 104,
        cx: 64,
        cy: 18,
    },
];

pub const DIALOG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STORE_MAIN,
    title: "Microsoft Store",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 480,
    cy: 320,
    controls: MAIN_CONTROLS,
};

const DETAIL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_DETAIL_BACK,
        class_name: "BUTTON",
        text: "Back",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 36,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_DETAIL_PRIMARY,
        class_name: "BUTTON",
        text: "Install",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 72,
        y: 44,
        cx: 68,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_DETAIL_UNINSTALL,
        class_name: "BUTTON",
        text: "Uninstall",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 148,
        y: 44,
        cx: 58,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_DETAIL_SHARE,
        class_name: "BUTTON",
        text: "Share",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 214,
        y: 44,
        cx: 44,
        cy: 18,
    },
];

pub const DIALOG_DETAIL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STORE_DETAIL,
    title: "Product Details",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 340,
    cy: 220,
    controls: DETAIL_CONTROLS,
};

const DOWNLOADS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_DL_UPDATE_ALL,
        class_name: "BUTTON",
        text: "Get updates",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 64,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_DL_PAUSE_ALL,
        class_name: "BUTTON",
        text: "Pause all",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 78,
        y: 10,
        cx: 56,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_DL_RESUME_ALL,
        class_name: "BUTTON",
        text: "Resume all",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 140,
        y: 10,
        cx: 60,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_DL_CLEAR_DONE,
        class_name: "BUTTON",
        text: "Clear done",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 206,
        y: 10,
        cx: 60,
        cy: 16,
    },
];

pub const DIALOG_DOWNLOADS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STORE_DOWNLOADS,
    title: "Downloads and updates",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 340,
    cy: 200,
    controls: DOWNLOADS_CONTROLS,
};

const SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_SET_AUTO_UPDATE,
        class_name: "BUTTON",
        text: "Update apps automatically",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 14,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_OFFLINE_PERMS,
        class_name: "BUTTON",
        text: "Offline permissions",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 34,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_VIDEO_AUTOPLAY,
        class_name: "BUTTON",
        text: "Video autoplay",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 54,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_THEME_DARK,
        class_name: "BUTTON",
        text: "Dark theme",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 12,
        y: 78,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_THEME_LIGHT,
        class_name: "BUTTON",
        text: "Light theme",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 96,
        y: 78,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_CLOSE,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 170,
        y: 102,
        cx: 48,
        cy: 16,
    },
];

pub const DIALOG_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STORE_SETTINGS,
    title: "Store Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 230,
    cy: 128,
    controls: SETTINGS_CONTROLS,
};

const MENU_NAV_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: ID_NAV_HOME, flags: MF_STRING, text: "&Home\tCtrl+1", children: &[] },
    RecompMenuItem { id: ID_NAV_APPS, flags: MF_STRING, text: "&Apps\tCtrl+2", children: &[] },
    RecompMenuItem { id: ID_NAV_GAMING, flags: MF_STRING, text: "&Gaming\tCtrl+3", children: &[] },
    RecompMenuItem { id: ID_NAV_LIBRARY, flags: MF_STRING, text: "&Library\tCtrl+4", children: &[] },
    RecompMenuItem { id: ID_NAV_DOWNLOADS, flags: MF_STRING, text: "&Downloads\tCtrl+5", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: ID_NAV_SETTINGS, flags: MF_STRING, text: "&Settings", children: &[] },
];

const MENU_DL_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: ID_DL_CHECK_UPDATES, flags: MF_STRING, text: "&Check for updates\tF5", children: &[] },
    RecompMenuItem { id: ID_DL_PAUSE_ALL, flags: MF_STRING, text: "&Pause all", children: &[] },
    RecompMenuItem { id: ID_DL_RESUME_ALL, flags: MF_STRING, text: "&Resume all", children: &[] },
    RecompMenuItem { id: ID_DL_CLEAR_DONE, flags: MF_STRING, text: "Clear &finished", children: &[] },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Navigate", children: MENU_NAV_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Downloads", children: MENU_DL_ITEMS },
];

pub const MENU_APP_CTX: &[RecompMenuItem] = &[
    RecompMenuItem { id: ID_DETAIL_PRIMARY, flags: MF_STRING, text: "&Get / Open", children: &[] },
    RecompMenuItem { id: ID_DETAIL_UNINSTALL, flags: MF_STRING, text: "&Uninstall", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: ID_DETAIL_SHARE, flags: MF_STRING, text: "&Share link", children: &[] },
];

pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_KEY_1 as u16, cmd: ID_NAV_HOME as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_KEY_2 as u16, cmd: ID_NAV_APPS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_KEY_3 as u16, cmd: ID_NAV_GAMING as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_KEY_4 as u16, cmd: ID_NAV_LIBRARY as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_KEY_5 as u16, cmd: ID_NAV_DOWNLOADS as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F5 as u16, cmd: ID_DL_CHECK_UPDATES as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_LEFT as u16, cmd: ID_HDR_BACK as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_KEY_R as u16, cmd: ID_DL_CHECK_UPDATES as u16 },
];

/// Builds a `RecompDialogTree` for any Store dialog resource ID.
pub fn build_dialog_tree(res_id: u32, base_hwnd: u32) -> Option<RecompDialogTree> {
    let spec = match res_id {
        IDD_STORE_MAIN => &DIALOG_MAIN,
        IDD_STORE_DETAIL => &DIALOG_DETAIL,
        IDD_STORE_DOWNLOADS => &DIALOG_DOWNLOADS,
        IDD_STORE_SETTINGS => &DIALOG_SETTINGS,
        _ => return None,
    };
    Some(RecompDialogTree::from_spec(
        spec,
        base_hwnd,
        DialogBaseUnits::SEGOE_UI_9,
    ))
}

// ---------------------------------------------------------------------------
// Enumerations (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreNavPage {
    Home = 0,
    Apps = 1,
    Gaming = 2,
    Library = 3,
    Downloads = 4,
    Settings = 5,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreViewMode {
    Page = 0,
    Detail = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreCategory {
    All = 0,
    Productivity = 1,
    Developer = 2,
    Media = 3,
    Games = 4,
    Utilities = 5,
}

impl StoreCategory {
    pub const fn label(self) -> &'static str {
        match self {
            Self::All => "All",
            Self::Productivity => "Productivity",
            Self::Developer => "Developer",
            Self::Media => "Media",
            Self::Games => "Games",
            Self::Utilities => "Utilities",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreLibraryFilter {
    All = 0,
    Installed = 1,
    Updates = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreDownloadStatus {
    Queued = 0,
    Downloading = 1,
    Installing = 2,
    Paused = 3,
    Completed = 4,
    Canceled = 5,
}

impl StoreDownloadStatus {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Queued => "Queued",
            Self::Downloading => "Downloading",
            Self::Installing => "Installing",
            Self::Paused => "Paused",
            Self::Completed => "Completed",
            Self::Canceled => "Canceled",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreTheme {
    Dark = 0,
    Light = 1,
}

// ---------------------------------------------------------------------------
// Geometry & Data Structures (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StoreRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl StoreRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            x,
            y,
            w: if w > 0 { w } else { 0 },
            h: if h > 0 { h } else { 0 },
        }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        self.w > 0 && self.h > 0 && px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }

    const fn to_theme_rect(self) -> ThemeRect {
        ThemeRect::new(self.x, self.y, self.w, self.h)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoreAppEntry {
    pub id: u32,
    pub name: &'static str,
    pub publisher: &'static str,
    pub version: &'static str,
    pub tagline: &'static str,
    pub description: &'static str,
    pub category: StoreCategory,
    pub size_mb: u32,
    pub rating_tenths: u16,
    pub review_count: u32,
    pub price_cents: u32,
    pub accent_rgba: u32,
    pub installed: bool,
    pub update_available: bool,
    pub is_game: bool,
    pub featured_hero: bool,
}

impl StoreAppEntry {
    pub fn price_label(&self) -> String {
        if self.price_cents == 0 {
            "Free".to_string()
        } else {
            format!("${}.{:02}", self.price_cents / 100, self.price_cents % 100)
        }
    }

    pub fn rating_label(&self) -> String {
        format!("{}.{}", self.rating_tenths / 10, self.rating_tenths % 10)
    }

    pub fn size_label(&self) -> String {
        if self.size_mb >= 1000 {
            format!("{}.{} GB", self.size_mb / 1000, (self.size_mb % 1000) / 100)
        } else {
            format!("{} MB", self.size_mb)
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StoreDownloadItem {
    pub active: bool,
    pub app_index: usize,
    pub status: StoreDownloadStatus,
    pub progress_pct: u8,
    pub downloaded_mb: u32,
    pub total_mb: u32,
    pub speed_mbps: u32,
    pub is_update: bool,
}

impl Default for StoreDownloadItem {
    fn default() -> Self {
        Self {
            active: false,
            app_index: 0,
            status: StoreDownloadStatus::Queued,
            progress_pct: 0,
            downloaded_mb: 0,
            total_mb: 0,
            speed_mbps: 0,
            is_update: false,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StoreLayout {
    pub width: i32,
    pub height: i32,
    pub titlebar: StoreRect,
    pub nav_rail: StoreRect,
    pub header: StoreRect,
    pub content: StoreRect,
    pub search_box: StoreRect,
    pub back_btn: StoreRect,
    pub theme_btn: StoreRect,
    pub hero_banner: StoreRect,
    pub chip_bar: StoreRect,
    pub card_grid: StoreRect,
    pub queue_header: StoreRect,
    pub queue_list: StoreRect,
    pub detail_panel: StoreRect,
    pub statusbar: StoreRect,
    pub card_cols: i32,
}

#[derive(Clone, Debug)]
pub struct StoreState {
    pub nav_page: StoreNavPage,
    pub view_mode: StoreViewMode,
    pub category_filter: StoreCategory,
    pub library_filter: StoreLibraryFilter,
    pub theme: StoreTheme,

    pub hero_slide: usize,
    pub hero_app_indices: [usize; STORE_MAX_HERO],
    pub hero_count: usize,

    pub apps: Vec<StoreAppEntry>,
    pub selected_app: usize,

    pub queue: Vec<StoreDownloadItem>,

    pub search_query: String,
    pub search_focused: bool,
    pub scroll_y: i32,
    pub launch_count: u32,
    pub last_launched_app: usize,

    pub auto_update: bool,
    pub offline_perms: bool,
    pub video_autoplay: bool,
    pub signed_in: bool,
    pub account_name: &'static str,
    pub account_email: &'static str,
    pub user_profile_dir: &'static str,
    pub status_message: &'static str,
    pub hovered_id: u32,
}

// ---------------------------------------------------------------------------
// Catalog Initialization (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
fn store_make_app(
    id: u32,
    name: &'static str,
    publisher: &'static str,
    version: &'static str,
    tagline: &'static str,
    description: &'static str,
    category: StoreCategory,
    size_mb: u32,
    rating_tenths: u16,
    review_count: u32,
    price_cents: u32,
    accent_rgba: u32,
    installed: bool,
    update_available: bool,
    is_game: bool,
    featured_hero: bool,
) -> StoreAppEntry {
    StoreAppEntry {
        id,
        name,
        publisher,
        version,
        tagline,
        description,
        category,
        size_mb,
        rating_tenths,
        review_count,
        price_cents,
        accent_rgba,
        installed,
        update_available,
        is_game,
        featured_hero,
    }
}

pub fn store_init() -> StoreState {
    let apps = vec![
        store_make_app(
            101,
            "Windows Terminal",
            "Microsoft Corporation",
            "1.21.2361.0",
            "Fast, tabbed terminal for PowerShell, CMD, and WSL",
            "Modern command-line host with GPU-accelerated text rendering, split panes, profiles, and Unicode support.",
            StoreCategory::Developer,
            42,
            48,
            14820,
            0,
            0x0078_D4FF,
            true,
            false,
            false,
            true,
        ),
        store_make_app(
            102,
            "Microsoft PowerToys",
            "Microsoft Corporation",
            "0.84.1.0",
            "Power user utilities for Windows 11 productivity",
            "Includes FancyZones, Color Picker, PowerRename, Command Palette, Image Resizer, and Keyboard Manager.",
            StoreCategory::Utilities,
            215,
            49,
            22410,
            0,
            0x0099_BCFF,
            true,
            true,
            false,
            true,
        ),
        store_make_app(
            103,
            "Visual Studio Code",
            "Microsoft Corporation",
            "1.94.2.0",
            "Code editing redefined with extensions and debugging",
            "Lightweight yet full-featured source code editor with Git integration, IntelliSense, and terminal support.",
            StoreCategory::Developer,
            118,
            48,
            31200,
            0,
            0x0066_B8FF,
            false,
            false,
            false,
            false,
        ),
        store_make_app(
            104,
            "Spotify Music",
            "Spotify AB",
            "1.2.48.0",
            "Stream songs, albums, and podcasts",
            "Discover new music, curated playlists, and podcasts across desktop and mobile devices.",
            StoreCategory::Media,
            164,
            45,
            48900,
            0,
            0x1DB9_54FF,
            true,
            false,
            false,
            false,
        ),
        store_make_app(
            105,
            "Discord",
            "Discord Inc.",
            "1.0.9163.0",
            "Voice, video, and text chat for communities",
            "Hang out with friends in low-latency voice channels, share screens, and organize servers.",
            StoreCategory::Productivity,
            145,
            46,
            36700,
            0,
            0x5865_F2FF,
            false,
            false,
            false,
            false,
        ),
        store_make_app(
            106,
            "Paint.NET",
            "dotPDN LLC",
            "5.0.13.0",
            "Layer-based image and photo editor for Windows",
            "Fast raster graphics editor with layers, blend modes, unlimited undo history, and plugin effects.",
            StoreCategory::Media,
            68,
            47,
            12950,
            999,
            0xE748_56FF,
            false,
            false,
            false,
            false,
        ),
        store_make_app(
            107,
            "Ubuntu 24.04 LTS",
            "Canonical Group Limited",
            "2404.1.12.0",
            "Linux environment on Windows Subsystem for Linux",
            "Run Ubuntu CLI tools, compilers, containers, and shells side by side with Windows apps.",
            StoreCategory::Developer,
            580,
            46,
            9840,
            0,
            0xE954_20FF,
            true,
            false,
            false,
            false,
        ),
        store_make_app(
            108,
            "VLC Media Player",
            "VideoLAN",
            "3.0.21.0",
            "Open-source multimedia player for all formats",
            "Plays local files, streams, and optical discs without extra codec packs.",
            StoreCategory::Media,
            84,
            47,
            27650,
            0,
            0xFF88_00FF,
            true,
            true,
            false,
            false,
        ),
        store_make_app(
            109,
            "Minecraft Launcher",
            "Mojang",
            "2.28.14.0",
            "Unified launcher for Minecraft Java and Bedrock",
            "Manage installations, skins, realms, and updates for Minecraft on Windows.",
            StoreCategory::Games,
            320,
            44,
            64200,
            0,
            0x3C85_27FF,
            true,
            false,
            true,
            false,
        ),
        store_make_app(
            110,
            "Forza Horizon 5",
            "Xbox Game Studios",
            "3.656.386.0",
            "Open-world racing across Mexico",
            "Explore hundreds of cars, seasonal festivals, and multiplayer events with HDR visuals.",
            StoreCategory::Games,
            112000,
            47,
            41300,
            5999,
            0xD83B_01FF,
            false,
            false,
            true,
            true,
        ),
        store_make_app(
            111,
            "Halo Infinite",
            "Xbox Game Studios",
            "6.10025.0.0",
            "Free-to-play arena multiplayer and campaign",
            "Classic Spartan combat with Forge maps, ranked playlists, and seasonal operations.",
            StoreCategory::Games,
            48500,
            43,
            38100,
            0,
            0x107C_10FF,
            false,
            false,
            true,
            false,
        ),
        store_make_app(
            112,
            "Sea of Thieves",
            "Rare Ltd",
            "2.131.540.0",
            "Shared-world pirate adventure with friends",
            "Sail, battle, and hunt for treasure across dynamic seas in solo or crew voyages.",
            StoreCategory::Games,
            82400,
            45,
            29400,
            3999,
            0x0082_72FF,
            false,
            false,
            true,
            false,
        ),
    ];

    let initial_dl = StoreDownloadItem {
        active: true,
        app_index: 1, // Microsoft PowerToys update
        status: StoreDownloadStatus::Downloading,
        progress_pct: 35,
        downloaded_mb: (apps[1].size_mb * 35) / 100,
        total_mb: apps[1].size_mb,
        speed_mbps: 48,
        is_update: true,
    };

    StoreState {
        nav_page: StoreNavPage::Home,
        view_mode: StoreViewMode::Page,
        category_filter: StoreCategory::All,
        library_filter: StoreLibraryFilter::All,
        theme: StoreTheme::Dark,
        hero_slide: 0,
        hero_app_indices: [0, 1, 9],
        hero_count: 3,
        apps,
        selected_app: 0,
        queue: vec![initial_dl],
        search_query: String::new(),
        search_focused: false,
        scroll_y: 0,
        launch_count: 0,
        last_launched_app: 0,
        auto_update: true,
        offline_perms: true,
        video_autoplay: false,
        signed_in: true,
        account_name: "Darcy Reed",
        account_email: "darcy.reed@vibeos.local",
        user_profile_dir: r"C:\Users\user",
        status_message: "Ready",
        hovered_id: 0,
    }
}

impl Default for StoreState {
    fn default() -> Self {
        store_init()
    }
}

// ---------------------------------------------------------------------------
// Filtering & Queue Query Helpers (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

fn str_contains_ci(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack
        .to_ascii_lowercase()
        .contains(&needle.to_ascii_lowercase())
}

pub fn store_app_matches_page(st: &StoreState, app_index: usize) -> bool {
    let Some(app) = st.apps.get(app_index) else {
        return false;
    };

    if !st.search_query.is_empty() {
        let hit_name = str_contains_ci(app.name, &st.search_query);
        let hit_pub = str_contains_ci(app.publisher, &st.search_query);
        let hit_tag = str_contains_ci(app.tagline, &st.search_query);
        if !hit_name && !hit_pub && !hit_tag {
            return false;
        }
    }

    match st.nav_page {
        StoreNavPage::Home => {
            if st.category_filter != StoreCategory::All && app.category != st.category_filter {
                return false;
            }
            true
        }
        StoreNavPage::Apps => {
            if app.is_game {
                return false;
            }
            if st.category_filter != StoreCategory::All && app.category != st.category_filter {
                return false;
            }
            true
        }
        StoreNavPage::Gaming => app.is_game,
        StoreNavPage::Library => match st.library_filter {
            StoreLibraryFilter::All => app.installed || app.update_available,
            StoreLibraryFilter::Installed => app.installed,
            StoreLibraryFilter::Updates => app.installed && app.update_available,
        },
        StoreNavPage::Downloads | StoreNavPage::Settings => false,
    }
}

pub fn store_collect_visible_apps(st: &StoreState) -> Vec<usize> {
    let mut out = Vec::with_capacity(st.apps.len());
    for i in 0..st.apps.len() {
        if store_app_matches_page(st, i) {
            out.push(i);
        }
    }
    out
}

pub fn store_find_queue_slot_for_app(st: &StoreState, app_index: usize) -> Option<usize> {
    st.queue.iter().position(|item| {
        item.active
            && item.app_index == app_index
            && item.status != StoreDownloadStatus::Completed
            && item.status != StoreDownloadStatus::Canceled
    })
}

pub fn store_active_download_count(st: &StoreState) -> usize {
    st.queue
        .iter()
        .filter(|item| {
            item.active
                && matches!(
                    item.status,
                    StoreDownloadStatus::Queued
                        | StoreDownloadStatus::Downloading
                        | StoreDownloadStatus::Installing
                        | StoreDownloadStatus::Paused
                )
        })
        .count()
}

pub fn store_updates_available_count(st: &StoreState) -> usize {
    st.apps
        .iter()
        .filter(|a| a.installed && a.update_available)
        .count()
}

// ---------------------------------------------------------------------------
// Install Queue Operations (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

pub fn store_enqueue_app(st: &mut StoreState, app_index: usize, is_update: bool) -> bool {
    if app_index >= st.apps.len() {
        return false;
    }

    if let Some(existing) = store_find_queue_slot_for_app(st, app_index) {
        if st.queue[existing].status == StoreDownloadStatus::Paused {
            st.queue[existing].status = StoreDownloadStatus::Downloading;
            st.status_message = "Resumed download";
        }
        return true;
    }

    if st.queue.len() >= STORE_MAX_QUEUE {
        st.status_message = "Download queue full";
        return false;
    }

    let has_downloading = st.queue.iter().any(|item| {
        item.active
            && matches!(
                item.status,
                StoreDownloadStatus::Downloading | StoreDownloadStatus::Installing
            )
    });

    st.queue.push(StoreDownloadItem {
        active: true,
        app_index,
        status: if has_downloading {
            StoreDownloadStatus::Queued
        } else {
            StoreDownloadStatus::Downloading
        },
        progress_pct: 0,
        downloaded_mb: 0,
        total_mb: st.apps[app_index].size_mb,
        speed_mbps: if has_downloading { 0 } else { 52 },
        is_update,
    });
    st.status_message = if is_update {
        "Update queued"
    } else {
        "Download started"
    };
    true
}

pub fn store_promote_next_queued(st: &mut StoreState) {
    let any_active = st.queue.iter().any(|item| {
        item.active
            && matches!(
                item.status,
                StoreDownloadStatus::Downloading | StoreDownloadStatus::Installing
            )
    });
    if any_active {
        return;
    }
    if let Some(next) = st
        .queue
        .iter_mut()
        .find(|item| item.active && item.status == StoreDownloadStatus::Queued)
    {
        next.status = StoreDownloadStatus::Downloading;
        next.speed_mbps = 54;
    }
}

pub fn store_tick_downloads(st: &mut StoreState, delta_pct: u8) -> usize {
    if delta_pct == 0 {
        return 0;
    }
    let mut completed_now = 0usize;

    for (i, item) in st.queue.iter_mut().enumerate() {
        if !item.active {
            continue;
        }
        match item.status {
            StoreDownloadStatus::Downloading => {
                let next_pct = item.progress_pct as u32 + delta_pct as u32;
                if next_pct >= 85 {
                    item.progress_pct = 85;
                    item.downloaded_mb = item.total_mb;
                    item.status = StoreDownloadStatus::Installing;
                    item.speed_mbps = 0;
                } else {
                    item.progress_pct = next_pct as u8;
                    item.downloaded_mb = (item.total_mb * next_pct) / 100;
                    item.speed_mbps = 48 + (((i as u32) * 7) % 24);
                }
            }
            StoreDownloadStatus::Installing => {
                let next_pct = item.progress_pct as u32 + delta_pct as u32;
                if next_pct >= 100 {
                    item.progress_pct = 100;
                    item.downloaded_mb = item.total_mb;
                    item.status = StoreDownloadStatus::Completed;
                    item.speed_mbps = 0;
                    if let Some(app) = st.apps.get_mut(item.app_index) {
                        app.installed = true;
                        app.update_available = false;
                    }
                    completed_now += 1;
                    st.status_message = "Installation completed";
                } else {
                    item.progress_pct = next_pct as u8;
                }
            }
            _ => {}
        }
    }

    store_promote_next_queued(st);
    completed_now
}

pub fn store_clear_finished_downloads(st: &mut StoreState) {
    st.queue.retain(|item| {
        item.active
            && item.status != StoreDownloadStatus::Completed
            && item.status != StoreDownloadStatus::Canceled
    });
}

pub fn store_set_search_query(st: &mut StoreState, query: &str) {
    st.search_query = query.chars().take(STORE_MAX_SEARCH_LEN - 1).collect();
    st.scroll_y = 0;
}

// ---------------------------------------------------------------------------
// Layout Geometry Computation (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

pub fn store_compute_layout(st: &StoreState, width: i32, height: i32) -> StoreLayout {
    let w = width.max(360);
    let h = height.max(280);
    let main_x = STORE_NAV_RAIL_W;
    let main_w = w - STORE_NAV_RAIL_W;
    let body_y = STORE_TITLEBAR_H + STORE_HEADER_H;
    let body_h = h - body_y - STORE_STATUSBAR_H;
    let inner_x = main_x + STORE_CONTENT_PAD;
    let inner_w = main_w - (STORE_CONTENT_PAD * 2);
    let mut cur_y = body_y + STORE_CONTENT_PAD;

    let search_w = (main_w - 260).clamp(160, 460);
    let cols = ((inner_w + STORE_CARD_GAP) / (STORE_CARD_W + STORE_CARD_GAP)).max(1);

    let mut out = StoreLayout {
        width: w,
        height: h,
        titlebar: StoreRect::new(0, 0, w, STORE_TITLEBAR_H),
        nav_rail: StoreRect::new(0, STORE_TITLEBAR_H, STORE_NAV_RAIL_W, h - STORE_TITLEBAR_H - STORE_STATUSBAR_H),
        header: StoreRect::new(main_x, STORE_TITLEBAR_H, main_w, STORE_HEADER_H),
        content: StoreRect::new(main_x, body_y, main_w, body_h),
        search_box: StoreRect::new(main_x + (main_w - search_w) / 2, STORE_TITLEBAR_H + 10, search_w, 32),
        back_btn: StoreRect::new(main_x + 12, STORE_TITLEBAR_H + 10, 32, 32),
        theme_btn: StoreRect::new(w - 46, STORE_TITLEBAR_H + 10, 32, 32),
        hero_banner: StoreRect::default(),
        chip_bar: StoreRect::default(),
        card_grid: StoreRect::default(),
        queue_header: StoreRect::default(),
        queue_list: StoreRect::default(),
        detail_panel: StoreRect::default(),
        statusbar: StoreRect::new(0, h - STORE_STATUSBAR_H, w, STORE_STATUSBAR_H),
        card_cols: cols,
    };

    if st.view_mode == StoreViewMode::Detail {
        out.detail_panel = StoreRect::new(inner_x, cur_y, inner_w, body_h - STORE_CONTENT_PAD * 2);
        return out;
    }

    match st.nav_page {
        StoreNavPage::Home | StoreNavPage::Apps | StoreNavPage::Gaming => {
            if st.search_query.is_empty() && st.nav_page == StoreNavPage::Home {
                out.hero_banner = StoreRect::new(inner_x, cur_y, inner_w, STORE_HERO_H);
                cur_y += STORE_HERO_H + 16;
            }
            if st.nav_page != StoreNavPage::Gaming {
                out.chip_bar = StoreRect::new(inner_x, cur_y, inner_w, STORE_CHIP_BAR_H);
                cur_y += STORE_CHIP_BAR_H + 12;
            }
            out.card_grid = StoreRect::new(inner_x, cur_y, inner_w, (body_y + body_h) - cur_y - 12);
        }
        StoreNavPage::Library => {
            out.chip_bar = StoreRect::new(inner_x, cur_y, inner_w, STORE_CHIP_BAR_H);
            cur_y += STORE_CHIP_BAR_H + 14;
            out.card_grid = StoreRect::new(inner_x, cur_y, inner_w, (body_y + body_h) - cur_y - 12);
        }
        StoreNavPage::Downloads => {
            out.queue_header = StoreRect::new(inner_x, cur_y, inner_w, 44);
            cur_y += 56;
            out.queue_list = StoreRect::new(inner_x, cur_y, inner_w, (body_y + body_h) - cur_y - 12);
        }
        StoreNavPage::Settings => {
            out.detail_panel = StoreRect::new(inner_x, cur_y, inner_w, body_h - STORE_CONTENT_PAD * 2);
        }
    }

    out
}

pub fn store_nav_item_rect(lay: &StoreLayout, slot: usize) -> StoreRect {
    if slot < 5 {
        StoreRect::new(
            lay.nav_rail.x + 6,
            lay.nav_rail.y + 8 + (slot as i32) * STORE_NAV_ITEM_H,
            lay.nav_rail.w - 12,
            STORE_NAV_ITEM_H - 6,
        )
    } else {
        StoreRect::new(
            lay.nav_rail.x + 6,
            lay.nav_rail.y + lay.nav_rail.h - STORE_NAV_ITEM_H - 6,
            lay.nav_rail.w - 12,
            STORE_NAV_ITEM_H - 6,
        )
    }
}

pub fn store_hero_cta_rect(lay: &StoreLayout) -> StoreRect {
    if lay.hero_banner.h <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(
        lay.hero_banner.x + 28,
        lay.hero_banner.y + lay.hero_banner.h - 54,
        126,
        34,
    )
}

pub fn store_hero_prev_rect(lay: &StoreLayout) -> StoreRect {
    if lay.hero_banner.h <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(
        lay.hero_banner.x + lay.hero_banner.w - 86,
        lay.hero_banner.y + lay.hero_banner.h - 46,
        32,
        28,
    )
}

pub fn store_hero_next_rect(lay: &StoreLayout) -> StoreRect {
    if lay.hero_banner.h <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(
        lay.hero_banner.x + lay.hero_banner.w - 46,
        lay.hero_banner.y + lay.hero_banner.h - 46,
        32,
        28,
    )
}

pub fn store_hero_dot_rect(lay: &StoreLayout, idx: usize, count: usize) -> StoreRect {
    if lay.hero_banner.h <= 0 || count == 0 || idx >= count {
        return StoreRect::default();
    }
    let total_w = (count as i32) * 18 - 6;
    let start_x = lay.hero_banner.x + (lay.hero_banner.w - total_w) / 2;
    StoreRect::new(
        start_x + (idx as i32) * 18,
        lay.hero_banner.y + lay.hero_banner.h - 20,
        12,
        12,
    )
}

pub fn store_chip_rect(lay: &StoreLayout, idx: usize) -> StoreRect {
    if lay.chip_bar.h <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(
        lay.chip_bar.x + (idx as i32) * (STORE_CHIP_W + STORE_CHIP_GAP),
        lay.chip_bar.y + 4,
        STORE_CHIP_W,
        STORE_CHIP_H,
    )
}

pub fn store_lib_get_updates_rect(lay: &StoreLayout) -> StoreRect {
    if lay.chip_bar.h <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(
        lay.chip_bar.x + lay.chip_bar.w - 130,
        lay.chip_bar.y + 4,
        130,
        STORE_CHIP_H,
    )
}

pub fn store_card_rect(lay: &StoreLayout, visible_idx: usize, scroll_y: i32) -> StoreRect {
    if lay.card_grid.w <= 0 || lay.card_cols <= 0 {
        return StoreRect::default();
    }
    let cols = lay.card_cols as usize;
    let col = (visible_idx % cols) as i32;
    let row = (visible_idx / cols) as i32;
    StoreRect::new(
        lay.card_grid.x + col * (STORE_CARD_W + STORE_CARD_GAP),
        lay.card_grid.y + row * (STORE_CARD_H + STORE_CARD_GAP) - scroll_y,
        STORE_CARD_W,
        STORE_CARD_H,
    )
}

pub fn store_card_action_rect(card: StoreRect) -> StoreRect {
    StoreRect::new(card.x + card.w - 86, card.y + card.h - 36, 74, 26)
}

pub fn store_queue_row_rect(lay: &StoreLayout, slot: usize) -> StoreRect {
    if lay.queue_list.w <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(
        lay.queue_list.x,
        lay.queue_list.y + (slot as i32) * (STORE_QUEUE_ROW_H + STORE_QUEUE_GAP),
        lay.queue_list.w,
        STORE_QUEUE_ROW_H,
    )
}

pub fn store_queue_pause_rect(row: StoreRect) -> StoreRect {
    StoreRect::new(row.x + row.w - 168, row.y + (row.h - 28) / 2, 76, 28)
}

pub fn store_queue_cancel_rect(row: StoreRect) -> StoreRect {
    StoreRect::new(row.x + row.w - 84, row.y + (row.h - 28) / 2, 72, 28)
}

pub fn store_queue_header_btn_rect(lay: &StoreLayout, idx: usize) -> StoreRect {
    let btn_w = 112;
    let gap = 8;
    if lay.queue_header.w <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(
        lay.queue_header.x + lay.queue_header.w - (4 - idx as i32) * (btn_w + gap) + gap,
        lay.queue_header.y + 8,
        btn_w,
        28,
    )
}

pub fn store_detail_primary_btn_rect(lay: &StoreLayout) -> StoreRect {
    if lay.detail_panel.w <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(lay.detail_panel.x + 116, lay.detail_panel.y + 84, 132, 34)
}

pub fn store_detail_uninstall_btn_rect(lay: &StoreLayout) -> StoreRect {
    if lay.detail_panel.w <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(lay.detail_panel.x + 258, lay.detail_panel.y + 84, 104, 34)
}

pub fn store_settings_toggle_rect(lay: &StoreLayout, row: usize) -> StoreRect {
    if lay.detail_panel.w <= 0 {
        return StoreRect::default();
    }
    StoreRect::new(
        lay.detail_panel.x + lay.detail_panel.w - 110,
        lay.detail_panel.y + 56 + (row as i32) * 54,
        88,
        30,
    )
}

// ---------------------------------------------------------------------------
// Hit Testing (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

pub fn store_hit_test(st: &StoreState, lay: &StoreLayout, px: i32, py: i32) -> u32 {
    if lay.nav_rail.contains(px, py) {
        const NAV_IDS: [u32; 6] = [
            ID_NAV_HOME,
            ID_NAV_APPS,
            ID_NAV_GAMING,
            ID_NAV_LIBRARY,
            ID_NAV_DOWNLOADS,
            ID_NAV_SETTINGS,
        ];
        for (i, &id) in NAV_IDS.iter().enumerate() {
            if store_nav_item_rect(lay, i).contains(px, py) {
                return id;
            }
        }
        return 0;
    }

    if lay.header.contains(px, py) {
        if lay.back_btn.contains(px, py) {
            return ID_HDR_BACK;
        }
        if lay.theme_btn.contains(px, py) {
            return ID_HDR_THEME;
        }
        if lay.search_box.contains(px, py) {
            let clear_r = StoreRect::new(
                lay.search_box.x + lay.search_box.w - 30,
                lay.search_box.y + 4,
                24,
                24,
            );
            if !st.search_query.is_empty() && clear_r.contains(px, py) {
                return ID_HDR_SEARCH_CLEAR;
            }
            return ID_HDR_SEARCH;
        }
        return 0;
    }

    if st.view_mode == StoreViewMode::Detail {
        if store_detail_primary_btn_rect(lay).contains(px, py) {
            return ID_DETAIL_PRIMARY;
        }
        if st.selected_app < st.apps.len()
            && st.apps[st.selected_app].installed
            && store_detail_uninstall_btn_rect(lay).contains(px, py)
        {
            return ID_DETAIL_UNINSTALL;
        }
        return 0;
    }

    if st.nav_page == StoreNavPage::Settings {
        const SET_IDS: [u32; 4] = [
            ID_SET_AUTO_UPDATE,
            ID_SET_OFFLINE_PERMS,
            ID_SET_VIDEO_AUTOPLAY,
            ID_HDR_THEME,
        ];
        for (i, &id) in SET_IDS.iter().enumerate() {
            if store_settings_toggle_rect(lay, i).contains(px, py) {
                return id;
            }
        }
        return 0;
    }

    if st.nav_page == StoreNavPage::Downloads {
        const HDR_IDS: [u32; 4] = [
            ID_DL_UPDATE_ALL,
            ID_DL_PAUSE_ALL,
            ID_DL_RESUME_ALL,
            ID_DL_CLEAR_DONE,
        ];
        for (i, &id) in HDR_IDS.iter().enumerate() {
            if store_queue_header_btn_rect(lay, i).contains(px, py) {
                return id;
            }
        }
        for i in 0..st.queue.len() {
            let row = store_queue_row_rect(lay, i);
            if store_queue_pause_rect(row).contains(px, py) {
                return ID_DL_ROW_PAUSE_BASE + i as u32;
            }
            if store_queue_cancel_rect(row).contains(px, py) {
                return ID_DL_ROW_CANCEL_BASE + i as u32;
            }
        }
        return 0;
    }

    if lay.hero_banner.h > 0 && lay.hero_banner.contains(px, py) {
        if store_hero_cta_rect(lay).contains(px, py) {
            return ID_HERO_ACTION;
        }
        if store_hero_prev_rect(lay).contains(px, py) {
            return ID_HERO_PREV;
        }
        if store_hero_next_rect(lay).contains(px, py) {
            return ID_HERO_NEXT;
        }
        for i in 0..st.hero_count {
            if store_hero_dot_rect(lay, i, st.hero_count).contains(px, py) {
                return ID_HERO_DOT_BASE + i as u32;
            }
        }
        return ID_HERO_DETAILS;
    }

    if lay.chip_bar.h > 0 && lay.chip_bar.contains(px, py) {
        if st.nav_page == StoreNavPage::Library {
            const LIB_IDS: [u32; 3] = [ID_LIB_ALL, ID_LIB_INSTALLED, ID_LIB_UPDATES];
            for (i, &id) in LIB_IDS.iter().enumerate() {
                if store_chip_rect(lay, i).contains(px, py) {
                    return id;
                }
            }
            if store_lib_get_updates_rect(lay).contains(px, py) {
                return ID_LIB_GET_UPDATES;
            }
        } else {
            const CAT_IDS: [u32; 6] = [
                ID_CAT_ALL,
                ID_CAT_PRODUCTIVITY,
                ID_CAT_DEVELOPER,
                ID_CAT_MEDIA,
                ID_CAT_GAMES,
                ID_CAT_UTILITIES,
            ];
            let chip_count = if st.nav_page == StoreNavPage::Apps { 5 } else { 6 };
            for (i, &id) in CAT_IDS.iter().take(chip_count).enumerate() {
                if store_chip_rect(lay, i).contains(px, py) {
                    return id;
                }
            }
        }
        return 0;
    }

    if lay.card_grid.h > 0 && lay.card_grid.contains(px, py) {
        let vis = store_collect_visible_apps(st);
        for (i, &app_idx) in vis.iter().enumerate() {
            let card = store_card_rect(lay, i, st.scroll_y);
            if card.contains(px, py) {
                if store_card_action_rect(card).contains(px, py) {
                    return ID_CARD_ACTION_BASE + app_idx as u32;
                }
                return ID_CARD_BASE + app_idx as u32;
            }
        }
    }

    0
}

// ---------------------------------------------------------------------------
// Command Dispatch & WndProc (exact 1:1 with recomp-c/uwp/uwp_store.c)
// ---------------------------------------------------------------------------

fn store_trigger_app_primary_action(st: &mut StoreState, app_index: usize) -> bool {
    let Some(app) = st.apps.get(app_index) else {
        return false;
    };
    let installed = app.installed;
    let update_available = app.update_available;
    if installed && !update_available {
        st.launch_count += 1;
        st.last_launched_app = app_index;
        st.status_message = "Launched app";
        return true;
    }
    store_enqueue_app(st, app_index, installed && update_available)
}

pub fn store_dispatch_command(st: &mut StoreState, cmd_id: u32) -> bool {
    if (ID_CARD_BASE..ID_CARD_BASE + STORE_MAX_APPS as u32).contains(&cmd_id) {
        let app_idx = (cmd_id - ID_CARD_BASE) as usize;
        if app_idx < st.apps.len() {
            st.selected_app = app_idx;
            st.view_mode = StoreViewMode::Detail;
            st.status_message = "Viewing product details";
            return true;
        }
        return false;
    }

    if (ID_CARD_ACTION_BASE..ID_CARD_ACTION_BASE + STORE_MAX_APPS as u32).contains(&cmd_id) {
        let app_idx = (cmd_id - ID_CARD_ACTION_BASE) as usize;
        return store_trigger_app_primary_action(st, app_idx);
    }

    if (ID_HERO_DOT_BASE..ID_HERO_DOT_BASE + STORE_MAX_HERO as u32).contains(&cmd_id) {
        let slide = (cmd_id - ID_HERO_DOT_BASE) as usize;
        if slide < st.hero_count {
            st.hero_slide = slide;
            return true;
        }
        return false;
    }

    if (ID_DL_ROW_PAUSE_BASE..ID_DL_ROW_PAUSE_BASE + STORE_MAX_QUEUE as u32).contains(&cmd_id) {
        let slot = (cmd_id - ID_DL_ROW_PAUSE_BASE) as usize;
        if let Some(item) = st.queue.get_mut(slot) {
            if item.active {
                match item.status {
                    StoreDownloadStatus::Downloading | StoreDownloadStatus::Queued => {
                        item.status = StoreDownloadStatus::Paused;
                        item.speed_mbps = 0;
                        st.status_message = "Download paused";
                        store_promote_next_queued(st);
                        return true;
                    }
                    StoreDownloadStatus::Paused => {
                        item.status = StoreDownloadStatus::Downloading;
                        item.speed_mbps = 50;
                        st.status_message = "Download resumed";
                        return true;
                    }
                    _ => {}
                }
            }
        }
        return false;
    }

    if (ID_DL_ROW_CANCEL_BASE..ID_DL_ROW_CANCEL_BASE + STORE_MAX_QUEUE as u32).contains(&cmd_id) {
        let slot = (cmd_id - ID_DL_ROW_CANCEL_BASE) as usize;
        if let Some(item) = st.queue.get_mut(slot) {
            if item.active {
                item.status = StoreDownloadStatus::Canceled;
                item.speed_mbps = 0;
                st.status_message = "Download canceled";
                store_promote_next_queued(st);
                return true;
            }
        }
        return false;
    }

    match cmd_id {
        ID_NAV_HOME => {
            st.nav_page = StoreNavPage::Home;
            st.view_mode = StoreViewMode::Page;
            st.scroll_y = 0;
            st.status_message = "Home";
            true
        }
        ID_NAV_APPS => {
            st.nav_page = StoreNavPage::Apps;
            st.view_mode = StoreViewMode::Page;
            if st.category_filter == StoreCategory::Games {
                st.category_filter = StoreCategory::All;
            }
            st.scroll_y = 0;
            st.status_message = "Apps";
            true
        }
        ID_NAV_GAMING => {
            st.nav_page = StoreNavPage::Gaming;
            st.view_mode = StoreViewMode::Page;
            st.scroll_y = 0;
            st.status_message = "Gaming";
            true
        }
        ID_NAV_LIBRARY => {
            st.nav_page = StoreNavPage::Library;
            st.view_mode = StoreViewMode::Page;
            st.scroll_y = 0;
            st.status_message = "Library";
            true
        }
        ID_NAV_DOWNLOADS => {
            st.nav_page = StoreNavPage::Downloads;
            st.view_mode = StoreViewMode::Page;
            st.scroll_y = 0;
            st.status_message = "Downloads";
            true
        }
        ID_NAV_SETTINGS => {
            st.nav_page = StoreNavPage::Settings;
            st.view_mode = StoreViewMode::Page;
            st.scroll_y = 0;
            st.status_message = "Settings";
            true
        }
        ID_HDR_BACK | ID_DETAIL_BACK => {
            if st.view_mode == StoreViewMode::Detail {
                st.view_mode = StoreViewMode::Page;
                st.status_message = "Returned to catalog";
                true
            } else if st.nav_page != StoreNavPage::Home {
                st.nav_page = StoreNavPage::Home;
                st.scroll_y = 0;
                true
            } else {
                false
            }
        }
        ID_HDR_SEARCH => {
            st.search_focused = true;
            st.status_message = "Search active";
            true
        }
        ID_HDR_SEARCH_CLEAR => {
            st.search_query.clear();
            st.scroll_y = 0;
            st.status_message = "Search cleared";
            true
        }
        ID_HDR_THEME => {
            st.theme = match st.theme {
                StoreTheme::Dark => StoreTheme::Light,
                StoreTheme::Light => StoreTheme::Dark,
            };
            st.status_message = match st.theme {
                StoreTheme::Dark => "Dark theme",
                StoreTheme::Light => "Light theme",
            };
            true
        }
        ID_HERO_PREV => {
            if st.hero_count > 0 {
                st.hero_slide = if st.hero_slide == 0 {
                    st.hero_count - 1
                } else {
                    st.hero_slide - 1
                };
                true
            } else {
                false
            }
        }
        ID_HERO_NEXT => {
            if st.hero_count > 0 {
                st.hero_slide = (st.hero_slide + 1) % st.hero_count;
                true
            } else {
                false
            }
        }
        ID_HERO_ACTION => {
            if st.hero_slide < st.hero_count {
                let app_idx = st.hero_app_indices[st.hero_slide];
                store_trigger_app_primary_action(st, app_idx)
            } else {
                false
            }
        }
        ID_HERO_DETAILS => {
            if st.hero_slide < st.hero_count {
                st.selected_app = st.hero_app_indices[st.hero_slide];
                st.view_mode = StoreViewMode::Detail;
                true
            } else {
                false
            }
        }
        ID_CAT_ALL => {
            st.category_filter = StoreCategory::All;
            st.scroll_y = 0;
            true
        }
        ID_CAT_PRODUCTIVITY => {
            st.category_filter = StoreCategory::Productivity;
            st.scroll_y = 0;
            true
        }
        ID_CAT_DEVELOPER => {
            st.category_filter = StoreCategory::Developer;
            st.scroll_y = 0;
            true
        }
        ID_CAT_MEDIA => {
            st.category_filter = StoreCategory::Media;
            st.scroll_y = 0;
            true
        }
        ID_CAT_GAMES => {
            st.category_filter = StoreCategory::Games;
            st.scroll_y = 0;
            true
        }
        ID_CAT_UTILITIES => {
            st.category_filter = StoreCategory::Utilities;
            st.scroll_y = 0;
            true
        }
        ID_LIB_ALL => {
            st.library_filter = StoreLibraryFilter::All;
            true
        }
        ID_LIB_INSTALLED => {
            st.library_filter = StoreLibraryFilter::Installed;
            true
        }
        ID_LIB_UPDATES => {
            st.library_filter = StoreLibraryFilter::Updates;
            true
        }
        ID_LIB_GET_UPDATES | ID_DL_CHECK_UPDATES | ID_DL_UPDATE_ALL => {
            let mut queued = 0usize;
            let count = st.apps.len();
            for i in 0..count {
                if st.apps[i].installed && st.apps[i].update_available && store_enqueue_app(st, i, true) {
                    queued += 1;
                }
            }
            st.status_message = if queued > 0 {
                "Updates queued"
            } else {
                "All apps up to date"
            };
            true
        }
        ID_DETAIL_PRIMARY => store_trigger_app_primary_action(st, st.selected_app),
        ID_DETAIL_UNINSTALL => {
            if let Some(app) = st.apps.get_mut(st.selected_app) {
                if app.installed {
                    app.installed = false;
                    app.update_available = false;
                    st.status_message = "App uninstalled";
                    return true;
                }
            }
            false
        }
        ID_DL_PAUSE_ALL => {
            for item in &mut st.queue {
                if item.active
                    && matches!(
                        item.status,
                        StoreDownloadStatus::Downloading | StoreDownloadStatus::Queued
                    )
                {
                    item.status = StoreDownloadStatus::Paused;
                    item.speed_mbps = 0;
                }
            }
            st.status_message = "All downloads paused";
            true
        }
        ID_DL_RESUME_ALL => {
            for item in &mut st.queue {
                if item.active && item.status == StoreDownloadStatus::Paused {
                    item.status = StoreDownloadStatus::Queued;
                }
            }
            store_promote_next_queued(st);
            st.status_message = "Downloads resumed";
            true
        }
        ID_DL_CLEAR_DONE => {
            store_clear_finished_downloads(st);
            st.status_message = "Cleared finished downloads";
            true
        }
        ID_DL_TICK_STEP => {
            let _ = store_tick_downloads(st, 20);
            true
        }
        ID_SET_AUTO_UPDATE => {
            st.auto_update = !st.auto_update;
            true
        }
        ID_SET_OFFLINE_PERMS => {
            st.offline_perms = !st.offline_perms;
            true
        }
        ID_SET_VIDEO_AUTOPLAY => {
            st.video_autoplay = !st.video_autoplay;
            true
        }
        ID_SET_THEME_DARK => {
            st.theme = StoreTheme::Dark;
            true
        }
        ID_SET_THEME_LIGHT => {
            st.theme = StoreTheme::Light;
            true
        }
        _ => false,
    }
}

impl StoreState {
    pub fn compute_layout(&self, width: i32, height: i32) -> StoreLayout {
        store_compute_layout(self, width, height)
    }

    pub fn wnd_proc(
        &mut self,
        msg: u32,
        wparam: usize,
        lparam: isize,
        width: i32,
        height: i32,
    ) -> isize {
        match msg {
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u32;
                i32::from(store_dispatch_command(self, cmd_id)) as isize
            }
            WM_MOUSEMOVE => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let lay = self.compute_layout(width, height);
                let hit = store_hit_test(self, &lay, px, py);
                if self.hovered_id != hit {
                    self.hovered_id = hit;
                    1
                } else {
                    0
                }
            }
            WM_LBUTTONDOWN => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let lay = self.compute_layout(width, height);
                let hit = store_hit_test(self, &lay, px, py);
                let had_focus = self.search_focused;
                if hit != ID_HDR_SEARCH && hit != ID_HDR_SEARCH_CLEAR {
                    self.search_focused = false;
                }
                if hit != 0 {
                    i32::from(store_dispatch_command(self, hit)) as isize
                } else if had_focus {
                    1
                } else {
                    0
                }
            }
            WM_CHAR => {
                if !self.search_focused {
                    return 0;
                }
                let code = wparam as u32;
                if (0x20..=0x7E).contains(&code) {
                    if let Some(ch) = char::from_u32(code) {
                        if self.search_query.len() < 64 {
                            self.search_query.push(ch);
                            self.scroll_y = 0;
                            self.view_mode = StoreViewMode::Page;
                            self.status_message = "Search updated";
                            return 1;
                        }
                    }
                }
                0
            }
            WM_MOUSEWHEEL => {
                let delta = ((wparam >> 16) & 0xFFFF) as i16;
                if delta > 0 {
                    self.scroll_y = (self.scroll_y - 48).max(0);
                } else if delta < 0 {
                    self.scroll_y = (self.scroll_y + 48).min(600);
                }
                1
            }
            WM_TIMER => {
                if (wparam as u32) == STORE_TIMER_DOWNLOAD_TICK {
                    let _ = store_tick_downloads(self, 15);
                    1
                } else {
                    0
                }
            }
            WM_KEYDOWN => {
                let vk = wparam as u32;
                if self.search_focused {
                    return match vk {
                        VK_BACK => {
                            if self.search_query.pop().is_some() {
                                self.scroll_y = 0;
                                self.status_message = "Search updated";
                                1
                            } else {
                                0
                            }
                        }
                        VK_ESCAPE => {
                            if !self.search_query.is_empty() {
                                self.search_query.clear();
                                self.scroll_y = 0;
                                self.status_message = "Search cleared";
                            } else {
                                self.search_focused = false;
                            }
                            1
                        }
                        VK_RETURN => {
                            self.search_focused = false;
                            self.view_mode = StoreViewMode::Page;
                            self.status_message = "Search submitted";
                            1
                        }
                        _ => 0,
                    };
                }
                match vk {
                    VK_ESCAPE | VK_BACK => {
                        i32::from(store_dispatch_command(self, ID_HDR_BACK)) as isize
                    }
                    VK_LEFT => {
                        if self.nav_page == StoreNavPage::Home && self.view_mode == StoreViewMode::Page {
                            i32::from(store_dispatch_command(self, ID_HERO_PREV)) as isize
                        } else {
                            0
                        }
                    }
                    VK_RIGHT => {
                        if self.nav_page == StoreNavPage::Home && self.view_mode == StoreViewMode::Page {
                            i32::from(store_dispatch_command(self, ID_HERO_NEXT)) as isize
                        } else {
                            0
                        }
                    }
                    VK_F5 => i32::from(store_dispatch_command(self, ID_DL_CHECK_UPDATES)) as isize,
                    VK_KEY_1 => i32::from(store_dispatch_command(self, ID_NAV_HOME)) as isize,
                    VK_KEY_2 => i32::from(store_dispatch_command(self, ID_NAV_APPS)) as isize,
                    VK_KEY_3 => i32::from(store_dispatch_command(self, ID_NAV_GAMING)) as isize,
                    VK_KEY_4 => i32::from(store_dispatch_command(self, ID_NAV_LIBRARY)) as isize,
                    VK_KEY_5 => i32::from(store_dispatch_command(self, ID_NAV_DOWNLOADS)) as isize,
                    VK_KEY_6 => i32::from(store_dispatch_command(self, ID_NAV_SETTINGS)) as isize,
                    _ => 0,
                }
            }
            _ => 0,
        }
    }

    pub fn app_action_label(&self, app_index: usize) -> &'static str {
        if let Some(slot) = store_find_queue_slot_for_app(self, app_index) {
            return match self.queue[slot].status {
                StoreDownloadStatus::Paused => "Resume",
                StoreDownloadStatus::Installing => "Installing",
                StoreDownloadStatus::Downloading => "Downloading",
                StoreDownloadStatus::Queued => "Queued",
                _ => "Get",
            };
        }
        let Some(app) = self.apps.get(app_index) else {
            return "Get";
        };
        if app.installed && app.update_available {
            "Update"
        } else if app.installed {
            "Open"
        } else {
            "Get"
        }
    }
}

// ---------------------------------------------------------------------------
// Crisp WinUI 3 / Fluent RGBA32 Renderer (using recomp::uxtheme)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct StorePalette {
    bg: [u8; 4],
    chrome: [u8; 4],
    surface: [u8; 4],
    surface_alt: [u8; 4],
    border: [u8; 4],
    accent: [u8; 4],
    accent_text: [u8; 4],
    text: [u8; 4],
    text_muted: [u8; 4],
    badge_bg: [u8; 4],
}

fn store_palette(theme: StoreTheme) -> StorePalette {
    match theme {
        StoreTheme::Dark => StorePalette {
            bg: [0x1C, 0x1C, 0x1F, 0xFF],
            chrome: [0x17, 0x17, 0x1A, 0xFF],
            surface: [0x26, 0x26, 0x2B, 0xFF],
            surface_alt: [0x2F, 0x2F, 0x36, 0xFF],
            border: [0x3D, 0x3D, 0x45, 0xFF],
            accent: [0x4C, 0xC2, 0xFF, 0xFF],
            accent_text: [0x10, 0x18, 0x20, 0xFF],
            text: [0xF3, 0xF3, 0xF7, 0xFF],
            text_muted: [0xA8, 0xA8, 0xB4, 0xFF],
            badge_bg: [0x00, 0x78, 0xD4, 0xFF],
        },
        StoreTheme::Light => StorePalette {
            bg: [0xF3, 0xF4, 0xF8, 0xFF],
            chrome: [0xEA, 0xEC, 0xF2, 0xFF],
            surface: [0xFF, 0xFF, 0xFF, 0xFF],
            surface_alt: [0xF7, 0xF8, 0xFB, 0xFF],
            border: [0xD6, 0xDA, 0xE2, 0xFF],
            accent: [0x00, 0x67, 0xC0, 0xFF],
            accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
            text: [0x19, 0x1B, 0x20, 0xFF],
            text_muted: [0x5B, 0x61, 0x6E, 0xFF],
            badge_bg: [0x00, 0x67, 0xC0, 0xFF],
        },
    }
}

fn unpack_rgba(hex: u32) -> [u8; 4] {
    [
        ((hex >> 24) & 0xFF) as u8,
        ((hex >> 16) & 0xFF) as u8,
        ((hex >> 8) & 0xFF) as u8,
        (hex & 0xFF) as u8,
    ]
}

fn fill_rect_rgba(buf: &mut [u8], fb_w: usize, fb_h: usize, r: StoreRect, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(fb_w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(fb_h as i32).max(0) as usize;
    for y in y0..y1 {
        let row_start = y * fb_w * 4;
        for x in x0..x1 {
            let idx = row_start + x * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn stroke_rect_rgba(buf: &mut [u8], fb_w: usize, fb_h: usize, r: StoreRect, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect_rgba(buf, fb_w, fb_h, StoreRect::new(r.x, r.y, r.w, 1), color);
    fill_rect_rgba(buf, fb_w, fb_h, StoreRect::new(r.x, r.y + r.h - 1, r.w, 1), color);
    fill_rect_rgba(buf, fb_w, fb_h, StoreRect::new(r.x, r.y, 1, r.h), color);
    fill_rect_rgba(buf, fb_w, fb_h, StoreRect::new(r.x + r.w - 1, r.y, 1, r.h), color);
}

fn fill_rounded_rect_rgba(
    buf: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    r: StoreRect,
    color: [u8; 4],
    radius: i32,
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(fb_w as i32);
    let y1 = (r.y + r.h).min(fb_h as i32);
    let rad_f = rad as f32;
    for py in y0..y1 {
        let dy_top = (r.y + rad - py).max(0) as f32;
        let dy_bot = (py - (r.y + r.h - 1 - rad)).max(0) as f32;
        let dy = dy_top.max(dy_bot);
        let row = (py as usize) * fb_w * 4;
        for px in x0..x1 {
            let cov = if dy > 0.0 && rad > 0 {
                let dx_left = (r.x + rad - px).max(0) as f32;
                let dx_right = (px - (r.x + r.w - 1 - rad)).max(0) as f32;
                let dx = dx_left.max(dx_right);
                if dx > 0.0 {
                    (rad_f + 0.5 - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0)
                } else {
                    1.0
                }
            } else {
                1.0
            };
            if cov <= 0.0 {
                continue;
            }
            let idx = row + (px as usize) * 4;
            if cov >= 0.999 && color[3] == 255 {
                buf[idx..idx + 4].copy_from_slice(&color);
            } else {
                let sa = (color[3] as f32 / 255.0) * cov;
                let inv = 1.0 - sa;
                buf[idx] = (color[0] as f32 * sa + buf[idx] as f32 * inv + 0.5) as u8;
                buf[idx + 1] = (color[1] as f32 * sa + buf[idx + 1] as f32 * inv + 0.5) as u8;
                buf[idx + 2] = (color[2] as f32 * sa + buf[idx + 2] as f32 * inv + 0.5) as u8;
                buf[idx + 3] = (255.0 * (sa + (buf[idx + 3] as f32 / 255.0) * inv) + 0.5) as u8;
            }
        }
    }
}

fn fill_circle_rgba(
    buf: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    cx: i32,
    cy: i32,
    radius: i32,
    color: [u8; 4],
) {
    if radius <= 0 {
        return;
    }
    let r2 = radius * radius;
    let y0 = (cy - radius).max(0);
    let y1 = (cy + radius + 1).min(fb_h as i32);
    let x0 = (cx - radius).max(0);
    let x1 = (cx + radius + 1).min(fb_w as i32);
    for py in y0..y1 {
        let dy = py - cy;
        let row = (py as usize) * fb_w * 4;
        for px in x0..x1 {
            let dx = px - cx;
            if dx * dx + dy * dy <= r2 {
                let idx = row + (px as usize) * 4;
                buf[idx..idx + 4].copy_from_slice(&color);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_store_toggle_switch(
    buf: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    rect: StoreRect,
    on: bool,
    pal: &StorePalette,
) {
    let radius = rect.h / 2;
    if on {
        fill_rounded_rect_rgba(buf, fb_w, fb_h, rect, pal.accent, radius);
    } else {
        fill_rounded_rect_rgba(buf, fb_w, fb_h, rect, pal.border, radius);
        let inner = StoreRect::new(
            rect.x + 1,
            rect.y + 1,
            (rect.w - 2).max(1),
            (rect.h - 2).max(1),
        );
        fill_rounded_rect_rgba(buf, fb_w, fb_h, inner, pal.surface_alt, (radius - 1).max(0));
    }
    let knob_cx = if on {
        rect.x + rect.w - radius
    } else {
        rect.x + radius
    };
    let knob_cy = rect.y + radius;
    let knob_col = if on { pal.accent_text } else { pal.text_muted };
    fill_circle_rgba(buf, fb_w, fb_h, knob_cx, knob_cy, (radius - 4).max(4), knob_col);
}

fn fill_gradient_h_rgba(
    buf: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    r: StoreRect,
    left: [u8; 4],
    right: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(fb_w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(fb_h as i32).max(0) as usize;
    let span = (r.w.max(1)) as i32;
    for y in y0..y1 {
        let row_start = y * fb_w * 4;
        for x in x0..x1 {
            let t = ((x as i32 - r.x).clamp(0, span) * 255) / span;
            let inv = 255 - t;
            let px = [
                ((left[0] as i32 * inv + right[0] as i32 * t) / 255) as u8,
                ((left[1] as i32 * inv + right[1] as i32 * t) / 255) as u8,
                ((left[2] as i32 * inv + right[2] as i32 * t) / 255) as u8,
                0xFF,
            ];
            let idx = row_start + x * 4;
            buf[idx..idx + 4].copy_from_slice(&px);
        }
    }
}

impl StoreState {
    /// Renders the complete Microsoft Store UWP window into a straight-alpha RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let pal = store_palette(self.theme);
        let lay = self.compute_layout(width as i32, height as i32);

        let mut buf = vec![0u8; w * h * 4];
        fill_rect_rgba(&mut buf, w, h, StoreRect::new(0, 0, width as i32, height as i32), pal.bg);

        // Title bar
        fill_rect_rgba(&mut buf, w, h, lay.titlebar, pal.chrome);
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            StoreRect::new(12, 8, 16, 16),
            pal.badge_bg,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            36,
            9,
            "Microsoft Store",
            pal.text,
            TextStyle::bold(12.0),
            lay.titlebar.w - 16,
        );
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            StoreRect::new(0, lay.titlebar.h - 1, lay.titlebar.w, 1),
            pal.border,
        );

        // Left navigation rail
        fill_rect_rgba(&mut buf, w, h, lay.nav_rail, pal.chrome);
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            StoreRect::new(lay.nav_rail.w - 1, lay.nav_rail.y, 1, lay.nav_rail.h),
            pal.border,
        );
        const NAV_LABELS: [(StoreNavPage, u32, &str); 6] = [
            (StoreNavPage::Home, ID_NAV_HOME, "Home"),
            (StoreNavPage::Apps, ID_NAV_APPS, "Apps"),
            (StoreNavPage::Gaming, ID_NAV_GAMING, "Gaming"),
            (StoreNavPage::Library, ID_NAV_LIBRARY, "Library"),
            (StoreNavPage::Downloads, ID_NAV_DOWNLOADS, "Queue"),
            (StoreNavPage::Settings, ID_NAV_SETTINGS, "Settings"),
        ];
        let active_dl = store_active_download_count(self);
        for (slot, (page, nav_id, label)) in NAV_LABELS.iter().enumerate() {
            let r = store_nav_item_rect(&lay, slot);
            let is_active = self.nav_page == *page && self.view_mode == StoreViewMode::Page;
            let is_hovered = self.hovered_id == *nav_id;
            if is_active {
                fill_rounded_rect_rgba(&mut buf, w, h, r, pal.surface, 5);
                fill_rounded_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    StoreRect::new(r.x + 1, r.y + 10, 3, (r.h - 20).max(8)),
                    pal.accent,
                    1,
                );
            } else if is_hovered {
                fill_rounded_rect_rgba(&mut buf, w, h, r, pal.surface_alt, 5);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                r.x + 8,
                r.y + 20,
                label,
                if is_active { pal.accent } else { pal.text_muted },
                TextStyle::regular(10.5),
                r.x + r.w - 4,
            );
            if *page == StoreNavPage::Downloads && active_dl > 0 {
                let badge = StoreRect::new(r.x + r.w - 18, r.y + 6, 14, 14);
                fill_rect_rgba(&mut buf, w, h, badge, pal.badge_bg);
                let count_s = active_dl.to_string();
                draw_text_rgba32(
                    &mut buf,
                    w,
                    badge.x + 3,
                    badge.y + 2,
                    &count_s,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::bold(9.0),
                    badge.x + badge.w,
                );
            }
        }

        // Top header bar (back button, search box, theme toggle)
        fill_rect_rgba(&mut buf, w, h, lay.header, pal.bg);
        let back_state = if self.view_mode == StoreViewMode::Detail || self.nav_page != StoreNavPage::Home {
            ControlState::Normal
        } else {
            ControlState::Disabled
        };
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            ThemeEra::Win11WinUi3,
            ThemePart::Button,
            back_state,
            lay.back_btn.to_theme_rect(),
            None,
            0,
        );
        draw_theme_text_rgba32(
            &mut buf,
            w,
            ThemeEra::Win11WinUi3,
            back_state,
            lay.back_btn.x + 10,
            lay.back_btn.y + 8,
            "<",
            Some(pal.text),
            lay.back_btn.x + lay.back_btn.w - 4,
        );

        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            ThemeEra::Win11WinUi3,
            ThemePart::Edit,
            ControlState::Normal,
            lay.search_box.to_theme_rect(),
            None,
            0,
        );
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            StoreRect::new(lay.search_box.x + 1, lay.search_box.y + 1, lay.search_box.w - 2, lay.search_box.h - 2),
            pal.surface,
        );
        stroke_rect_rgba(
            &mut buf,
            w,
            h,
            lay.search_box,
            if self.search_focused { pal.accent } else { pal.border },
        );
        let search_txt = if self.search_query.is_empty() {
            "Search apps, games, and more"
        } else {
            self.search_query.as_str()
        };
        draw_text_rgba32(
            &mut buf,
            w,
            lay.search_box.x + 12,
            lay.search_box.y + 9,
            search_txt,
            if self.search_query.is_empty() {
                pal.text_muted
            } else {
                pal.text
            },
            TextStyle::regular(11.5),
            lay.search_box.x + lay.search_box.w - 30,
        );
        if self.search_focused {
            let caret_offset = if self.search_query.is_empty() {
                0
            } else {
                measure_text_px(&self.search_query, TextStyle::regular(11.5))
            };
            let caret_x = (lay.search_box.x + 12 + caret_offset + 1)
                .min(lay.search_box.x + lay.search_box.w - 32);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                StoreRect::new(caret_x, lay.search_box.y + 7, 1, lay.search_box.h - 14),
                pal.accent,
            );
        }
        if !self.search_query.is_empty() {
            let clear_r = StoreRect::new(
                lay.search_box.x + lay.search_box.w - 28,
                lay.search_box.y + 5,
                22,
                22,
            );
            fill_rounded_rect_rgba(&mut buf, w, h, clear_r, pal.surface_alt, 4);
            draw_text_rgba32(
                &mut buf,
                w,
                clear_r.x + 7,
                clear_r.y + 5,
                "X",
                pal.text_muted,
                TextStyle::bold(10.0),
                clear_r.x + clear_r.w,
            );
        }

        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            ThemeEra::Win11WinUi3,
            ThemePart::Button,
            ControlState::Normal,
            lay.theme_btn.to_theme_rect(),
            None,
            0,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            lay.theme_btn.x + 8,
            lay.theme_btn.y + 9,
            if self.theme == StoreTheme::Dark { "Lt" } else { "Dk" },
            pal.text,
            TextStyle::bold(10.0),
            lay.theme_btn.x + lay.theme_btn.w - 2,
        );

        // Main content area
        if self.view_mode == StoreViewMode::Detail {
            self.render_detail_panel(&mut buf, w, h, &lay, pal);
        } else {
            match self.nav_page {
                StoreNavPage::Downloads => self.render_downloads_page(&mut buf, w, h, &lay, pal),
                StoreNavPage::Settings => self.render_settings_page(&mut buf, w, h, &lay, pal),
                _ => self.render_catalog_page(&mut buf, w, h, &lay, pal),
            }
        }

        // Statusbar
        fill_rect_rgba(&mut buf, w, h, lay.statusbar, pal.chrome);
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            StoreRect::new(0, lay.statusbar.y, lay.statusbar.w, 1),
            pal.border,
        );
        let status_line = format!(
            "{} | {} | {} updates | {} active downloads",
            self.status_message,
            self.account_name,
            store_updates_available_count(self),
            active_dl
        );
        draw_text_rgba32(
            &mut buf,
            w,
            12,
            lay.statusbar.y + 7,
            &status_line,
            pal.text_muted,
            TextStyle::regular(10.5),
            lay.statusbar.w - 12,
        );

        buf
    }

    fn render_catalog_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        lay: &StoreLayout,
        pal: StorePalette,
    ) {
        // Featured hero banner
        if lay.hero_banner.h > 0 && self.hero_slide < self.hero_count {
            let app_idx = self.hero_app_indices[self.hero_slide];
            if let Some(hero) = self.apps.get(app_idx) {
                let accent = unpack_rgba(hero.accent_rgba);
                let right_col = [
                    accent[0] / 3,
                    accent[1] / 3,
                    accent[2] / 3,
                    0xFF,
                ];
                fill_gradient_h_rgba(buf, w, h, lay.hero_banner, accent, right_col);
                stroke_rect_rgba(buf, w, h, lay.hero_banner, pal.border);

                draw_text_rgba32(
                    buf,
                    w,
                    lay.hero_banner.x + 28,
                    lay.hero_banner.y + 24,
                    "FEATURED",
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::bold(10.0),
                    lay.hero_banner.x + lay.hero_banner.w - 28,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    lay.hero_banner.x + 28,
                    lay.hero_banner.y + 48,
                    hero.name,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::bold(22.0),
                    lay.hero_banner.x + lay.hero_banner.w - 28,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    lay.hero_banner.x + 28,
                    lay.hero_banner.y + 84,
                    hero.tagline,
                    [0xEE, 0xF3, 0xFA, 0xFF],
                    TextStyle::regular(13.0),
                    lay.hero_banner.x + lay.hero_banner.w - 28,
                );
                let meta = format!(
                    "{} | {} * | {}",
                    hero.publisher,
                    hero.rating_label(),
                    hero.price_label()
                );
                draw_text_rgba32(
                    buf,
                    w,
                    lay.hero_banner.x + 28,
                    lay.hero_banner.y + 112,
                    &meta,
                    [0xE0, 0xEA, 0xF5, 0xFF],
                    TextStyle::regular(11.0),
                    lay.hero_banner.x + lay.hero_banner.w - 28,
                );

                // Hero CTA button
                let cta = store_hero_cta_rect(lay);
                fill_rect_rgba(buf, w, h, cta, [0xFF, 0xFF, 0xFF, 0xFF]);
                draw_text_rgba32(
                    buf,
                    w,
                    cta.x + 28,
                    cta.y + 10,
                    self.app_action_label(app_idx),
                    [0x10, 0x18, 0x20, 0xFF],
                    TextStyle::bold(12.0),
                    cta.x + cta.w - 8,
                );

                // Prev / Next arrows
                let prev_r = store_hero_prev_rect(lay);
                let next_r = store_hero_next_rect(lay);
                fill_rect_rgba(buf, w, h, prev_r, [0x20, 0x20, 0x26, 0xFF]);
                fill_rect_rgba(buf, w, h, next_r, [0x20, 0x20, 0x26, 0xFF]);
                draw_text_rgba32(buf, w, prev_r.x + 11, prev_r.y + 7, "<", [0xFF, 0xFF, 0xFF, 0xFF], TextStyle::bold(12.0), prev_r.x + prev_r.w);
                draw_text_rgba32(buf, w, next_r.x + 11, next_r.y + 7, ">", [0xFF, 0xFF, 0xFF, 0xFF], TextStyle::bold(12.0), next_r.x + next_r.w);

                // Slide dots
                for i in 0..self.hero_count {
                    let dot = store_hero_dot_rect(lay, i, self.hero_count);
                    let col = if i == self.hero_slide {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        [0x80, 0x90, 0xA0, 0xFF]
                    };
                    fill_rect_rgba(buf, w, h, dot, col);
                }
            }
        }

        // Category or Library filter chips
        if lay.chip_bar.h > 0 {
            if self.nav_page == StoreNavPage::Library {
                const LIB_CHIPS: [(StoreLibraryFilter, &str); 3] = [
                    (StoreLibraryFilter::All, "All"),
                    (StoreLibraryFilter::Installed, "Installed"),
                    (StoreLibraryFilter::Updates, "Updates"),
                ];
                for (i, (flt, lbl)) in LIB_CHIPS.iter().enumerate() {
                    let r = store_chip_rect(lay, i);
                    let selected = self.library_filter == *flt;
                    fill_rect_rgba(buf, w, h, r, if selected { pal.accent } else { pal.surface });
                    stroke_rect_rgba(buf, w, h, r, pal.border);
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 14,
                        r.y + 8,
                        lbl,
                        if selected { pal.accent_text } else { pal.text },
                        TextStyle::regular(11.0),
                        r.x + r.w - 6,
                    );
                }
                let upd_r = store_lib_get_updates_rect(lay);
                fill_rect_rgba(buf, w, h, upd_r, pal.accent);
                draw_text_rgba32(
                    buf,
                    w,
                    upd_r.x + 18,
                    upd_r.y + 8,
                    "Get updates",
                    pal.accent_text,
                    TextStyle::bold(11.0),
                    upd_r.x + upd_r.w - 6,
                );
            } else {
                const CAT_CHIPS: [StoreCategory; 6] = [
                    StoreCategory::All,
                    StoreCategory::Productivity,
                    StoreCategory::Developer,
                    StoreCategory::Media,
                    StoreCategory::Games,
                    StoreCategory::Utilities,
                ];
                let chip_count = if self.nav_page == StoreNavPage::Apps { 5 } else { 6 };
                for (i, &cat) in CAT_CHIPS.iter().take(chip_count).enumerate() {
                    let r = store_chip_rect(lay, i);
                    let selected = self.category_filter == cat;
                    fill_rect_rgba(buf, w, h, r, if selected { pal.accent } else { pal.surface });
                    stroke_rect_rgba(buf, w, h, r, pal.border);
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 12,
                        r.y + 8,
                        cat.label(),
                        if selected { pal.accent_text } else { pal.text },
                        TextStyle::regular(11.0),
                        r.x + r.w - 6,
                    );
                }
            }
        }

        // App card grid
        let vis = store_collect_visible_apps(self);
        for (i, &app_idx) in vis.iter().enumerate() {
            let card = store_card_rect(lay, i, self.scroll_y);
            if card.y + card.h < lay.card_grid.y || card.y > lay.card_grid.y + lay.card_grid.h {
                continue;
            }
            let app = &self.apps[app_idx];
            fill_rect_rgba(buf, w, h, card, pal.surface);
            stroke_rect_rgba(buf, w, h, card, pal.border);

            // App icon tile
            let icon_r = StoreRect::new(card.x + 14, card.y + 14, 44, 44);
            fill_rect_rgba(buf, w, h, icon_r, unpack_rgba(app.accent_rgba));
            let monogram: String = app.name.chars().take(2).collect();
            draw_text_rgba32(
                buf,
                w,
                icon_r.x + 12,
                icon_r.y + 14,
                &monogram,
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::bold(14.0),
                icon_r.x + icon_r.w - 4,
            );

            // App title & publisher
            draw_text_rgba32(
                buf,
                w,
                card.x + 68,
                card.y + 16,
                app.name,
                pal.text,
                TextStyle::bold(12.0),
                card.x + card.w - 10,
            );
            draw_text_rgba32(
                buf,
                w,
                card.x + 68,
                card.y + 36,
                app.publisher,
                pal.text_muted,
                TextStyle::regular(10.0),
                card.x + card.w - 10,
            );

            // Rating & price
            let rating_price = format!("{} *  {}", app.rating_label(), app.price_label());
            draw_text_rgba32(
                buf,
                w,
                card.x + 14,
                card.y + 74,
                &rating_price,
                pal.text_muted,
                TextStyle::regular(10.5),
                card.x + card.w - 12,
            );

            // Quick action button
            let act_r = store_card_action_rect(card);
            let act_lbl = self.app_action_label(app_idx);
            let is_primary = act_lbl == "Get" || act_lbl == "Update";
            fill_rect_rgba(
                buf,
                w,
                h,
                act_r,
                if is_primary { pal.accent } else { pal.surface_alt },
            );
            stroke_rect_rgba(buf, w, h, act_r, pal.border);
            draw_text_rgba32(
                buf,
                w,
                act_r.x + 10,
                act_r.y + 7,
                act_lbl,
                if is_primary { pal.accent_text } else { pal.text },
                TextStyle::bold(10.5),
                act_r.x + act_r.w - 4,
            );
        }
    }

    fn render_detail_panel(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        lay: &StoreLayout,
        pal: StorePalette,
    ) {
        let Some(app) = self.apps.get(self.selected_app) else {
            return;
        };
        let dp = lay.detail_panel;
        fill_rect_rgba(buf, w, h, dp, pal.surface);
        stroke_rect_rgba(buf, w, h, dp, pal.border);

        let icon_r = StoreRect::new(dp.x + 24, dp.y + 24, 76, 76);
        fill_rect_rgba(buf, w, h, icon_r, unpack_rgba(app.accent_rgba));

        draw_text_rgba32(
            buf,
            w,
            dp.x + 116,
            dp.y + 24,
            app.name,
            pal.text,
            TextStyle::bold(20.0),
            dp.x + dp.w - 20,
        );
        let pub_line = format!(
            "{} | v{} | {} | {} * ({} reviews)",
            app.publisher,
            app.version,
            app.size_label(),
            app.rating_label(),
            app.review_count
        );
        draw_text_rgba32(
            buf,
            w,
            dp.x + 116,
            dp.y + 54,
            &pub_line,
            pal.text_muted,
            TextStyle::regular(11.5),
            dp.x + dp.w - 20,
        );

        // Primary CTA
        let pri = store_detail_primary_btn_rect(lay);
        fill_rect_rgba(buf, w, h, pri, pal.accent);
        draw_text_rgba32(
            buf,
            w,
            pri.x + 28,
            pri.y + 10,
            self.app_action_label(self.selected_app),
            pal.accent_text,
            TextStyle::bold(12.0),
            pri.x + pri.w - 8,
        );

        // Uninstall button when installed
        if app.installed {
            let uni = store_detail_uninstall_btn_rect(lay);
            fill_rect_rgba(buf, w, h, uni, pal.surface_alt);
            stroke_rect_rgba(buf, w, h, uni, pal.border);
            draw_text_rgba32(
                buf,
                w,
                uni.x + 18,
                uni.y + 10,
                "Uninstall",
                pal.text,
                TextStyle::regular(11.5),
                uni.x + uni.w - 8,
            );
        }

        // Description
        draw_text_rgba32(
            buf,
            w,
            dp.x + 24,
            dp.y + 144,
            "Description",
            pal.text,
            TextStyle::bold(13.0),
            dp.x + dp.w - 24,
        );
        draw_text_rgba32(
            buf,
            w,
            dp.x + 24,
            dp.y + 170,
            app.description,
            pal.text_muted,
            TextStyle::regular(12.0),
            dp.x + dp.w - 24,
        );
    }

    fn render_downloads_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        lay: &StoreLayout,
        pal: StorePalette,
    ) {
        draw_text_rgba32(
            buf,
            w,
            lay.queue_header.x,
            lay.queue_header.y + 12,
            "Downloads and updates",
            pal.text,
            TextStyle::bold(17.0),
            lay.queue_header.x + 260,
        );

        const HDR_LABELS: [&str; 4] = ["Get updates", "Pause all", "Resume all", "Clear done"];
        for (i, lbl) in HDR_LABELS.iter().enumerate() {
            let r = store_queue_header_btn_rect(lay, i);
            fill_rect_rgba(buf, w, h, r, if i == 0 { pal.accent } else { pal.surface });
            stroke_rect_rgba(buf, w, h, r, pal.border);
            draw_text_rgba32(
                buf,
                w,
                r.x + 14,
                r.y + 8,
                lbl,
                if i == 0 { pal.accent_text } else { pal.text },
                TextStyle::regular(11.0),
                r.x + r.w - 6,
            );
        }

        for (slot, item) in self.queue.iter().enumerate() {
            let row = store_queue_row_rect(lay, slot);
            fill_rect_rgba(buf, w, h, row, pal.surface);
            stroke_rect_rgba(buf, w, h, row, pal.border);

            let app_name = self
                .apps
                .get(item.app_index)
                .map(|a| a.name)
                .unwrap_or("Package");
            draw_text_rgba32(
                buf,
                w,
                row.x + 16,
                row.y + 12,
                app_name,
                pal.text,
                TextStyle::bold(12.5),
                row.x + row.w - 180,
            );
            let sub = format!(
                "{} | {}% | {}/{} MB",
                item.status.label(),
                item.progress_pct,
                item.downloaded_mb,
                item.total_mb
            );
            draw_text_rgba32(
                buf,
                w,
                row.x + 16,
                row.y + 32,
                &sub,
                pal.text_muted,
                TextStyle::regular(10.5),
                row.x + row.w - 180,
            );

            // Progress bar
            let bar_r = StoreRect::new(row.x + 16, row.y + 52, (row.w - 204).max(40), 6);
            draw_theme_background_rgba32(
                buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::ProgressBar,
                ControlState::Normal,
                bar_r.to_theme_rect(),
                None,
                item.progress_pct,
            );
            fill_rect_rgba(buf, w, h, bar_r, pal.surface_alt);
            let fill_w = (bar_r.w * item.progress_pct as i32) / 100;
            fill_rect_rgba(buf, w, h, StoreRect::new(bar_r.x, bar_r.y, fill_w, bar_r.h), pal.accent);

            // Pause / Resume & Cancel buttons
            let pause_r = store_queue_pause_rect(row);
            let cancel_r = store_queue_cancel_rect(row);
            fill_rect_rgba(buf, w, h, pause_r, pal.surface_alt);
            stroke_rect_rgba(buf, w, h, pause_r, pal.border);
            draw_text_rgba32(
                buf,
                w,
                pause_r.x + 12,
                pause_r.y + 8,
                if item.status == StoreDownloadStatus::Paused {
                    "Resume"
                } else {
                    "Pause"
                },
                pal.text,
                TextStyle::regular(10.5),
                pause_r.x + pause_r.w - 4,
            );

            fill_rect_rgba(buf, w, h, cancel_r, pal.surface_alt);
            stroke_rect_rgba(buf, w, h, cancel_r, pal.border);
            draw_text_rgba32(
                buf,
                w,
                cancel_r.x + 14,
                cancel_r.y + 8,
                "Cancel",
                pal.text,
                TextStyle::regular(10.5),
                cancel_r.x + cancel_r.w - 4,
            );
        }
    }

    fn render_settings_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        lay: &StoreLayout,
        pal: StorePalette,
    ) {
        let dp = lay.detail_panel;
        fill_rect_rgba(buf, w, h, dp, pal.surface);
        stroke_rect_rgba(buf, w, h, dp, pal.border);

        draw_text_rgba32(
            buf,
            w,
            dp.x + 24,
            dp.y + 18,
            "App settings",
            pal.text,
            TextStyle::bold(17.0),
            dp.x + dp.w - 24,
        );

        let rows = [
            ("App updates", "Update apps automatically", self.auto_update),
            ("Offline permissions", "Run licensed apps offline on this PC", self.offline_perms),
            ("Video autoplay", "Play trailer videos automatically", self.video_autoplay),
            ("Dark theme", "Use Windows 11 dark Fluent surfaces", self.theme == StoreTheme::Dark),
        ];

        for (idx, (title, sub, on)) in rows.iter().enumerate() {
            let ry = dp.y + 56 + (idx as i32) * 54;
            draw_text_rgba32(buf, w, dp.x + 24, ry, title, pal.text, TextStyle::bold(12.5), dp.x + dp.w - 130);
            draw_text_rgba32(buf, w, dp.x + 24, ry + 18, sub, pal.text_muted, TextStyle::regular(10.5), dp.x + dp.w - 130);

            let tog = store_settings_toggle_rect(lay, idx);
            let pill = StoreRect::new(tog.x, tog.y + ((tog.h - 20) / 2).max(0), 42.min(tog.w), 20);
            draw_store_toggle_switch(buf, w, h, pill, *on, &pal);
            draw_text_rgba32(
                buf,
                w,
                pill.x + pill.w + 8,
                tog.y + 8,
                if *on { "On" } else { "Off" },
                pal.text,
                TextStyle::bold(11.0),
                tog.x + tog.w + 20,
            );
        }

        // Account identity card
        let acct_y = dp.y + 56 + (rows.len() as i32) * 54 + 14;
        if acct_y + 74 <= dp.y + dp.h {
            let acct_rect = StoreRect::new(dp.x + 24, acct_y, (dp.w - 48).max(160), 68);
            fill_rounded_rect_rgba(buf, w, h, acct_rect, pal.surface_alt, 6);
            stroke_rect_rgba(buf, w, h, acct_rect, pal.border);
            let acct_hdr = format!("Account: {}", self.account_name);
            draw_text_rgba32(
                buf,
                w,
                acct_rect.x + 14,
                acct_rect.y + 10,
                &acct_hdr,
                pal.text,
                TextStyle::bold(12.0),
                acct_rect.x + acct_rect.w - 14,
            );
            let acct_sub = format!("{}  |  Library: {}", self.account_email, self.user_profile_dir);
            draw_text_rgba32(
                buf,
                w,
                acct_rect.x + 14,
                acct_rect.y + 34,
                &acct_sub,
                pal.text_muted,
                TextStyle::regular(10.5),
                acct_rect.x + acct_rect.w - 14,
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_tables_and_dialog_tree_build() {
        assert_eq!(STORE_PE_FILE_NAME, "WinStore.App.exe");
        assert_eq!(STORE_PACKAGE_FAMILY, "Microsoft.WindowsStore_8wekyb3d8bbwe");
        assert!(!MENU_MAIN.is_empty());
        assert!(!MENU_APP_CTX.is_empty());
        assert!(!ACCEL_TABLE.is_empty());

        for id in [
            IDD_STORE_MAIN,
            IDD_STORE_DETAIL,
            IDD_STORE_DOWNLOADS,
            IDD_STORE_SETTINGS,
        ] {
            let tree = build_dialog_tree(id, 0x5000).expect("dialog tree");
            assert_eq!(tree.dialog_res_id, id);
            assert!(!tree.children.is_empty());
        }
        assert!(build_dialog_tree(9999, 0x5000).is_none());
    }

    #[test]
    fn nav_rail_and_category_filtering() {
        let mut st = store_init();
        assert_eq!(store_collect_visible_apps(&st).len(), 12);

        assert!(store_dispatch_command(&mut st, ID_NAV_APPS));
        assert_eq!(st.nav_page, StoreNavPage::Apps);
        let apps_only = store_collect_visible_apps(&st);
        assert_eq!(apps_only.len(), 8);
        assert!(apps_only.iter().all(|&i| !st.apps[i].is_game));

        assert!(store_dispatch_command(&mut st, ID_CAT_DEVELOPER));
        assert_eq!(store_collect_visible_apps(&st).len(), 3);

        assert!(store_dispatch_command(&mut st, ID_NAV_GAMING));
        let games = store_collect_visible_apps(&st);
        assert_eq!(games.len(), 4);
        assert!(games.iter().all(|&i| st.apps[i].is_game));

        assert!(store_dispatch_command(&mut st, ID_NAV_LIBRARY));
        assert_eq!(store_collect_visible_apps(&st).len(), 6);
        assert!(store_dispatch_command(&mut st, ID_LIB_UPDATES));
        assert_eq!(store_collect_visible_apps(&st).len(), 2);
    }

    #[test]
    fn search_filtering_and_clear() {
        let mut st = store_init();
        store_set_search_query(&mut st, "terminal");
        let vis = store_collect_visible_apps(&st);
        assert_eq!(vis, vec![0]);

        store_set_search_query(&mut st, "MICROSOFT");
        assert_eq!(store_collect_visible_apps(&st).len(), 3);

        assert!(store_dispatch_command(&mut st, ID_HDR_SEARCH_CLEAR));
        assert!(st.search_query.is_empty());
        assert_eq!(store_collect_visible_apps(&st).len(), 12);
    }

    #[test]
    fn hero_carousel_and_detail_navigation() {
        let mut st = store_init();
        assert_eq!(st.hero_slide, 0);
        assert!(store_dispatch_command(&mut st, ID_HERO_NEXT));
        assert_eq!(st.hero_slide, 1);
        assert!(store_dispatch_command(&mut st, ID_HERO_PREV));
        assert_eq!(st.hero_slide, 0);
        assert!(store_dispatch_command(&mut st, ID_HERO_DOT_BASE + 2));
        assert_eq!(st.hero_slide, 2);

        assert!(store_dispatch_command(&mut st, ID_HERO_DETAILS));
        assert_eq!(st.view_mode, StoreViewMode::Detail);
        assert_eq!(st.selected_app, 9); // Forza Horizon 5

        assert!(store_dispatch_command(&mut st, ID_HDR_BACK));
        assert_eq!(st.view_mode, StoreViewMode::Page);
    }

    #[test]
    fn install_queue_lifecycle_pause_resume_cancel_and_complete() {
        let mut st = store_init();
        assert_eq!(store_active_download_count(&st), 1);

        // Enqueue Visual Studio Code (index 2, not installed)
        assert!(store_dispatch_command(&mut st, ID_CARD_ACTION_BASE + 2));
        assert_eq!(st.queue.len(), 2);
        assert_eq!(st.queue[1].status, StoreDownloadStatus::Queued);

        // Pause row 0 -> row 1 gets promoted to Downloading
        assert!(store_dispatch_command(&mut st, ID_DL_ROW_PAUSE_BASE));
        assert_eq!(st.queue[0].status, StoreDownloadStatus::Paused);
        assert_eq!(st.queue[1].status, StoreDownloadStatus::Downloading);

        // Tick row 1 all the way to Completed
        for _ in 0..6 {
            let _ = store_tick_downloads(&mut st, 25);
        }
        assert_eq!(st.queue[1].status, StoreDownloadStatus::Completed);
        assert!(st.apps[2].installed);

        // Resume all and cancel row 0
        assert!(store_dispatch_command(&mut st, ID_DL_RESUME_ALL));
        assert_eq!(st.queue[0].status, StoreDownloadStatus::Downloading);
        assert!(store_dispatch_command(&mut st, ID_DL_ROW_CANCEL_BASE));
        assert_eq!(st.queue[0].status, StoreDownloadStatus::Canceled);

        // Clear finished removes both Completed and Canceled
        assert!(store_dispatch_command(&mut st, ID_DL_CLEAR_DONE));
        assert!(st.queue.is_empty());
    }

    #[test]
    fn hit_testing_and_wndproc_routing() {
        let mut st = store_init();
        let lay = st.compute_layout(1280, 720);

        // Nav rail Downloads hit
        let dl_nav = store_nav_item_rect(&lay, 4);
        assert_eq!(store_hit_test(&st, &lay, dl_nav.x + 10, dl_nav.y + 10), ID_NAV_DOWNLOADS);

        // Hero CTA hit
        let cta = store_hero_cta_rect(&lay);
        assert_eq!(store_hit_test(&st, &lay, cta.x + 10, cta.y + 10), ID_HERO_ACTION);

        // Click first card via WM_LBUTTONDOWN -> opens Detail
        let card0 = store_card_rect(&lay, 0, 0);
        let lp = (((card0.y + 10) as isize) << 16) | ((card0.x + 10) as isize & 0xFFFF);
        assert_eq!(st.wnd_proc(WM_LBUTTONDOWN, 0, lp, 1280, 720), 1);
        assert_eq!(st.view_mode, StoreViewMode::Detail);

        // Escape returns to catalog
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_ESCAPE as usize, 0, 1280, 720), 1);
        assert_eq!(st.view_mode, StoreViewMode::Page);

        // Timer advances downloads
        let before = st.queue[0].progress_pct;
        assert_eq!(st.wnd_proc(WM_TIMER, STORE_TIMER_DOWNLOAD_TICK as usize, 0, 1280, 720), 1);
        assert!(st.queue[0].progress_pct > before);
    }

    #[test]
    fn rgba32_renders_all_pages_and_themes() {
        let mut st = store_init();
        let home_dark = st.render_rgba32(1024, 640);
        assert_eq!(home_dark.len(), 1024 * 640 * 4);

        assert!(store_dispatch_command(&mut st, ID_HDR_THEME));
        let home_light = st.render_rgba32(1024, 640);
        assert_ne!(home_dark, home_light);

        assert!(store_dispatch_command(&mut st, ID_NAV_DOWNLOADS));
        let dl_frame = st.render_rgba32(1024, 640);
        assert_ne!(home_light, dl_frame);

        assert!(store_dispatch_command(&mut st, ID_NAV_SETTINGS));
        let set_frame = st.render_rgba32(1024, 640);
        assert_ne!(dl_frame, set_frame);

        assert!(store_dispatch_command(&mut st, ID_CARD_BASE + 2));
        let detail_frame = st.render_rgba32(1024, 640);
        assert_ne!(set_frame, detail_frame);

        // Narrow viewport smoke test
        let narrow = st.render_rgba32(380, 320);
        assert_eq!(narrow.len(), 380 * 320 * 4);
    }

    #[test]
    fn hover_and_settings_toggle_switches_update_state_and_frame() {
        let mut st = store_init();
        let lay = st.compute_layout(1024, 640);
        let fb_idle = st.render_rgba32(1024, 640);

        // Hover Apps nav item via WM_MOUSEMOVE -> updates hovered_id and frame.
        let apps_nav = store_nav_item_rect(&lay, 1);
        let lp_nav = (((apps_nav.y + 10) as isize) << 16) | ((apps_nav.x + 10) as isize);
        assert_eq!(st.wnd_proc(WM_MOUSEMOVE, 0, lp_nav, 1024, 640), 1);
        assert_eq!(st.hovered_id, ID_NAV_APPS);
        let fb_hover = st.render_rgba32(1024, 640);
        assert_ne!(fb_idle, fb_hover);

        // Navigate to Settings and toggle Auto-update pill switch via WM_LBUTTONDOWN.
        assert!(store_dispatch_command(&mut st, ID_NAV_SETTINGS));
        let fb_settings_before = st.render_rgba32(1024, 640);
        let lay_set = st.compute_layout(1024, 640);
        let tog0 = store_settings_toggle_rect(&lay_set, 0);
        let lp_tog = (((tog0.y + 8) as isize) << 16) | ((tog0.x + 10) as isize);
        assert!(st.auto_update);
        assert_eq!(st.wnd_proc(WM_LBUTTONDOWN, 0, lp_tog, 1024, 640), 1);
        assert!(!st.auto_update);
        let fb_settings_after = st.render_rgba32(1024, 640);
        assert_ne!(fb_settings_before, fb_settings_after);
    }

    #[test]
    fn interactive_search_typing_nav_clicks_darcy_identity_and_host_truetype_render() {
        use std::cell::Cell;
        use crate::ported::text_render::install_host_text_renderer;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut st = store_init();
        assert_eq!(st.account_name, "Darcy Reed");
        assert_eq!(st.account_email, "darcy.reed@vibeos.local");
        assert_eq!(st.user_profile_dir, r"C:\Users\user");

        let lay = st.compute_layout(1024, 640);
        let fb_idle = st.render_rgba32(1024, 640);

        // Click search box to focus it
        let lp_search = (((lay.search_box.y + 12) as isize) << 16) | ((lay.search_box.x + 20) as isize);
        assert_eq!(st.wnd_proc(WM_LBUTTONDOWN, 0, lp_search, 1024, 640), 1);
        assert!(st.search_focused);
        let fb_focused = st.render_rgba32(1024, 640);
        assert_ne!(fb_idle, fb_focused);

        // Type "Term" via WM_CHAR and verify live filtering + pixel diff
        for ch in "Term".chars() {
            assert_eq!(st.wnd_proc(WM_CHAR, ch as usize, 0, 1024, 640), 1);
        }
        assert_eq!(st.search_query, "Term");
        let visible = store_collect_visible_apps(&st);
        assert!(!visible.is_empty());
        assert!(visible.len() < st.apps.len());
        let fb_typed = st.render_rgba32(1024, 640);
        assert_ne!(fb_focused, fb_typed);

        // Backspace via VK_BACK while focused
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_BACK as usize, 0, 1024, 640), 1);
        assert_eq!(st.search_query, "Ter");

        // Click clear 'X' button inside search box
        let lp_clear = (((lay.search_box.y + 14) as isize) << 16)
            | ((lay.search_box.x + lay.search_box.w - 16) as isize);
        assert_eq!(st.wnd_proc(WM_LBUTTONDOWN, 0, lp_clear, 1024, 640), 1);
        assert!(st.search_query.is_empty());

        // Press Enter to unfocus search, then VK_KEY_6 to jump to Settings
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_RETURN as usize, 0, 1024, 640), 1);
        assert!(!st.search_focused);
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_KEY_6 as usize, 0, 1024, 640), 1);
        assert_eq!(st.nav_page, StoreNavPage::Settings);
        let fb_settings = st.render_rgba32(1024, 640);
        assert_ne!(fb_idle, fb_settings);

        // Focus search again with a query so both draw and measure callbacks fire
        assert_eq!(st.wnd_proc(WM_LBUTTONDOWN, 0, lp_search, 1024, 640), 1);
        assert_eq!(st.wnd_proc(WM_CHAR, 'V' as usize, 0, 1024, 640), 1);
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = st.render_rgba32(1024, 640);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
