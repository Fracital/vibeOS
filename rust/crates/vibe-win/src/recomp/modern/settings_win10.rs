#![forbid(unsafe_code)]

//! Reassembled Windows 10 Settings (`SystemSettings.exe`, 64-bit UWP/Immersive Control Panel).
//!
//! Models the Windows 10 Fluent Design Settings shell hosted in `ApplicationFrameWindow` /
//! `Windows.UI.Core.CoreWindow` (`ms-settings:` URI scheme), including:
//! - Fluent Home category grid (`System`, `Devices`, `Network & Internet`, `Personalization`,
//!   `Apps`, `Accounts`, `Update & Security`) with responsive column layout and search box.
//! - Left Fluent navigation pane with subpages, accent selection bar, and back/forward history.
//! - Authentic `RecompDialogSpec` / `RecompControlSpec` templates (8 dialogs) and `RecompMenuItem`
//!   command trees (2 menus) plus keyboard accelerators.
//! - Complete interactive [`SettingsWin10Recomp`] state machine with hit-testing, keyboard and
//!   mouse dispatch, `ms-settings:` deep linking, `RecompDialogTree` synchronization, and
//!   `uxtheme` (`ThemeEra::Win10Fluent`) RGBA32 software rendering in both Light and Dark modes.

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// PE & Immersive Control Panel metadata constants
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "SystemSettings.exe";
pub const PE_PACKAGE_FAMILY: &str = "windows.immersivecontrolpanel_cw5n1h2txyewy";
pub const PE_APP_USER_MODEL_ID: &str =
    "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel";
pub const PE_WINDOW_CLASS: &str = "ApplicationFrameWindow";
pub const PE_CORE_WINDOW_CLASS: &str = "Windows.UI.Core.CoreWindow";
pub const PE_URI_SCHEME: &str = "ms-settings:";
pub const PE_MACHINE: u16 = 0x8664; // IMAGE_FILE_MACHINE_AMD64
pub const PE_SUBSYSTEM: u16 = 2; // IMAGE_SUBSYSTEM_WINDOWS_GUI

pub const DEFAULT_WIDTH: u32 = 1024;
pub const DEFAULT_HEIGHT: u32 = 700;
pub const HEADER_HEIGHT: i32 = 48;
pub const SIDEBAR_WIDTH: i32 = 264;

// Win32 style constants used in RecompDialogSpec / RecompControlSpec templates.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
const SS_LEFT: u32 = 0x0000_0000;
const LVS_REPORT: u32 = 0x0000_0001;

const MF_POPUP: u32 = 0x0000_0010;
const MF_SEPARATOR: u32 = 0x0000_0800;
const MF_STRING: u32 = 0x0000_0000;

const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;
const FALT: u16 = 0x0010;

// ---------------------------------------------------------------------------
// Dialog, menu, and control IDs
// ---------------------------------------------------------------------------

pub const IDD_SETTINGS_HOME: u32 = 100;
pub const IDD_PAGE_SYSTEM: u32 = 101;
pub const IDD_PAGE_DEVICES: u32 = 102;
pub const IDD_PAGE_NETWORK: u32 = 103;
pub const IDD_PAGE_PERSONALIZATION: u32 = 104;
pub const IDD_PAGE_APPS: u32 = 105;
pub const IDD_PAGE_ACCOUNTS: u32 = 106;
pub const IDD_PAGE_UPDATE_SECURITY: u32 = 107;

pub const IDM_SETTINGS_NAV: u32 = 200;
pub const IDM_APP_CONTEXT: u32 = 201;

// Navigation and global chrome control IDs
pub const IDC_NAV_BACK: u32 = 1001;
pub const IDC_NAV_HOME: u32 = 1002;
pub const IDC_SEARCH_EDIT: u32 = 1003;
pub const IDC_SEARCH_CLEAR: u32 = 1004;
pub const IDC_STATUS_LABEL: u32 = 1005;
pub const IDC_HEADER_TITLE: u32 = 1006;

// Home grid category tile IDs
pub const IDC_TILE_SYSTEM: u32 = 1100;
pub const IDC_TILE_DEVICES: u32 = 1101;
pub const IDC_TILE_NETWORK: u32 = 1102;
pub const IDC_TILE_PERSONALIZATION: u32 = 1103;
pub const IDC_TILE_APPS: u32 = 1104;
pub const IDC_TILE_ACCOUNTS: u32 = 1105;
pub const IDC_TILE_UPDATE_SECURITY: u32 = 1106;

// System page control IDs
pub const IDC_SYS_NIGHT_LIGHT: u32 = 1200;
pub const IDC_SYS_BRIGHTNESS_DOWN: u32 = 1201;
pub const IDC_SYS_BRIGHTNESS_UP: u32 = 1202;
pub const IDC_SYS_BRIGHTNESS_BAR: u32 = 1203;
pub const IDC_SYS_SCALE_COMBO: u32 = 1204;
pub const IDC_SYS_RESOLUTION_COMBO: u32 = 1205;
pub const IDC_SYS_FOCUS_ASSIST: u32 = 1206;
pub const IDC_SYS_SLEEP_CYCLE: u32 = 1207;
pub const IDC_SYS_SOUND_MUTE: u32 = 1208;
pub const IDC_SYS_SOUND_VOL_DOWN: u32 = 1209;
pub const IDC_SYS_SOUND_VOL_UP: u32 = 1210;

// Devices page control IDs
pub const IDC_DEV_BLUETOOTH_TOGGLE: u32 = 1300;
pub const IDC_DEV_ADD_BLUETOOTH: u32 = 1301;
pub const IDC_DEV_LIST: u32 = 1302;
pub const IDC_DEV_REMOVE_SELECTED: u32 = 1303;
pub const IDC_DEV_MOUSE_PRIMARY: u32 = 1304;
pub const IDC_DEV_MOUSE_SPEED_UP: u32 = 1305;

// Network & Internet page control IDs
pub const IDC_NET_STATUS_BANNER: u32 = 1400;
pub const IDC_NET_WIFI_TOGGLE: u32 = 1401;
pub const IDC_NET_AIRPLANE_TOGGLE: u32 = 1402;
pub const IDC_NET_METERED_TOGGLE: u32 = 1403;
pub const IDC_NET_VPN_TOGGLE: u32 = 1404;
pub const IDC_NET_PROXY_TOGGLE: u32 = 1405;
pub const IDC_NET_TROUBLESHOOT: u32 = 1406;

// Personalization page control IDs
pub const IDC_PERS_BACKGROUND_COMBO: u32 = 1500;
pub const IDC_PERS_DARK_MODE: u32 = 1501;
pub const IDC_PERS_TRANSPARENCY: u32 = 1502;
pub const IDC_PERS_ACCENT_TITLEBAR: u32 = 1503;
pub const IDC_PERS_LOCK_TASKBAR: u32 = 1504;
pub const IDC_PERS_ACCENT_BASE: u32 = 1510; // 1510..=1515 (6 accent color swatches)

// Apps page control IDs
pub const IDC_APPS_SEARCH_EDIT: u32 = 1600;
pub const IDC_APPS_SORT_COMBO: u32 = 1601;
pub const IDC_APPS_LIST: u32 = 1602;
pub const IDC_APPS_MODIFY: u32 = 1603;
pub const IDC_APPS_UNINSTALL: u32 = 1604;
pub const IDC_APPS_OPTIONAL_FEATURES: u32 = 1605;

// Accounts page control IDs
pub const IDC_ACCT_DISPLAY_NAME: u32 = 1700;
pub const IDC_ACCT_ROLE_LABEL: u32 = 1701;
pub const IDC_ACCT_SIGNIN_MSA: u32 = 1702;
pub const IDC_ACCT_HELLO_PIN: u32 = 1703;
pub const IDC_ACCT_DYNAMIC_LOCK: u32 = 1704;
pub const IDC_ACCT_SYNC_SETTINGS: u32 = 1705;

// Update & Security page control IDs
pub const IDC_UPD_STATUS_TEXT: u32 = 1800;
pub const IDC_UPD_LAST_CHECKED: u32 = 1801;
pub const IDC_UPD_CHECK_NOW: u32 = 1802;
pub const IDC_UPD_PAUSE_7DAYS: u32 = 1803;
pub const IDC_UPD_PROGRESS: u32 = 1804;
pub const IDC_UPD_DEFENDER_REALTIME: u32 = 1805;
pub const IDC_UPD_DEFENDER_CLOUD: u32 = 1806;
pub const IDC_UPD_DEFENDER_TAMPER: u32 = 1807;

// Menu command IDs
pub const IDM_CMD_HOME: u32 = 40001;
pub const IDM_CMD_BACK: u32 = 40002;
pub const IDM_CMD_FORWARD: u32 = 40003;
pub const IDM_CMD_FOCUS_SEARCH: u32 = 40004;
pub const IDM_CMD_REFRESH: u32 = 40005;
pub const IDM_CMD_LIGHT_MODE: u32 = 40010;
pub const IDM_CMD_DARK_MODE: u32 = 40011;
pub const IDM_CMD_HIGH_CONTRAST: u32 = 40012;
pub const IDM_CMD_HELP: u32 = 40020;
pub const IDM_CMD_FEEDBACK: u32 = 40021;
pub const IDM_CMD_ABOUT: u32 = 40022;
pub const IDM_APP_MOVE: u32 = 40100;
pub const IDM_APP_MODIFY: u32 = 40101;
pub const IDM_APP_ADVANCED: u32 = 40102;
pub const IDM_APP_UNINSTALL: u32 = 40103;

// Virtual key codes
pub const VK_LEFT: u16 = 0x25;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_HOME: u16 = 0x24;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_F5: u16 = 0x74;
pub const VK_KEY_F: u16 = 0x46;

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec / RecompControlSpec templates (8 dialogs)
// ---------------------------------------------------------------------------

const HOME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "Windows Settings",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 10,
        cx: 180,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SEARCH_EDIT,
        class_name: "EDIT",
        text: "Find a setting",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 110,
        y: 30,
        cx: 180,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_TILE_SYSTEM,
        class_name: "BUTTON",
        text: "System",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 18,
        y: 58,
        cx: 112,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_TILE_DEVICES,
        class_name: "BUTTON",
        text: "Devices",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 142,
        y: 58,
        cx: 112,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_TILE_NETWORK,
        class_name: "BUTTON",
        text: "Network & Internet",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 266,
        y: 58,
        cx: 112,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_TILE_PERSONALIZATION,
        class_name: "BUTTON",
        text: "Personalization",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 18,
        y: 112,
        cx: 112,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_TILE_APPS,
        class_name: "BUTTON",
        text: "Apps",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 142,
        y: 112,
        cx: 112,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_TILE_ACCOUNTS,
        class_name: "BUTTON",
        text: "Accounts",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 266,
        y: 112,
        cx: 112,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_TILE_UPDATE_SECURITY,
        class_name: "BUTTON",
        text: "Update & Security",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 18,
        y: 166,
        cx: 112,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_STATUS_LABEL,
        class_name: "STATIC",
        text: "Windows 10 Pro (Build 19045)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 222,
        cx: 260,
        cy: 12,
    },
];

pub const DIALOG_SETTINGS_HOME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_HOME,
    title: "Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 244,
    controls: HOME_CONTROLS,
};

const SYSTEM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "System - Display",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 12,
        cx: 180,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SYS_NIGHT_LIGHT,
        class_name: "BUTTON",
        text: "Night light",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 38,
        cx: 130,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SYS_BRIGHTNESS_DOWN,
        class_name: "BUTTON",
        text: "Brightness -",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 60,
        cx: 64,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SYS_BRIGHTNESS_BAR,
        class_name: "msctls_progress32",
        text: "80%",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 86,
        y: 62,
        cx: 110,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SYS_BRIGHTNESS_UP,
        class_name: "BUTTON",
        text: "Brightness +",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 202,
        y: 60,
        cx: 64,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SYS_SCALE_COMBO,
        class_name: "COMBOBOX",
        text: "100% (Recommended)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 16,
        y: 88,
        cx: 140,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SYS_RESOLUTION_COMBO,
        class_name: "COMBOBOX",
        text: "1920 x 1080",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 16,
        y: 112,
        cx: 140,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SYS_FOCUS_ASSIST,
        class_name: "BUTTON",
        text: "Focus assist (Priority only)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 138,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SYS_SLEEP_CYCLE,
        class_name: "BUTTON",
        text: "Sleep after: 30 min",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 160,
        cx: 140,
        cy: 16,
    },
];

pub const DIALOG_PAGE_SYSTEM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_SYSTEM,
    title: "System",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 244,
    controls: SYSTEM_CONTROLS,
};

const DEVICES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "Devices - Bluetooth & other devices",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 12,
        cx: 200,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DEV_BLUETOOTH_TOGGLE,
        class_name: "BUTTON",
        text: "Bluetooth",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 38,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DEV_ADD_BLUETOOTH,
        class_name: "BUTTON",
        text: "Add Bluetooth or other device",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 60,
        cx: 150,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_DEV_LIST,
        class_name: "SysListView32",
        text: "Paired devices",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LVS_REPORT,
        ex_style: 0,
        x: 16,
        y: 86,
        cx: 260,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_DEV_REMOVE_SELECTED,
        class_name: "BUTTON",
        text: "Remove device",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 170,
        cx: 90,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DEV_MOUSE_PRIMARY,
        class_name: "BUTTON",
        text: "Primary button: Left",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 116,
        y: 170,
        cx: 110,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DEV_MOUSE_SPEED_UP,
        class_name: "BUTTON",
        text: "Cursor speed: 10",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 234,
        y: 170,
        cx: 96,
        cy: 16,
    },
];

pub const DIALOG_PAGE_DEVICES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_DEVICES,
    title: "Devices",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 244,
    controls: DEVICES_CONTROLS,
};

const NETWORK_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "Network & Internet - Status",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 12,
        cx: 200,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NET_STATUS_BANNER,
        class_name: "STATIC",
        text: "You're connected to the Internet",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 36,
        cx: 240,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NET_WIFI_TOGGLE,
        class_name: "BUTTON",
        text: "Wi-Fi",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 58,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NET_AIRPLANE_TOGGLE,
        class_name: "BUTTON",
        text: "Airplane mode",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 78,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NET_METERED_TOGGLE,
        class_name: "BUTTON",
        text: "Set as metered connection",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 98,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NET_VPN_TOGGLE,
        class_name: "BUTTON",
        text: "VPN connection",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 118,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NET_PROXY_TOGGLE,
        class_name: "BUTTON",
        text: "Use a proxy server",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 138,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NET_TROUBLESHOOT,
        class_name: "BUTTON",
        text: "Network troubleshooter",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 164,
        cx: 130,
        cy: 18,
    },
];

pub const DIALOG_PAGE_NETWORK: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_NETWORK,
    title: "Network & Internet",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 244,
    controls: NETWORK_CONTROLS,
};

const PERSONALIZATION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "Personalization - Colors & Background",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 12,
        cx: 210,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERS_BACKGROUND_COMBO,
        class_name: "COMBOBOX",
        text: "Picture",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 16,
        y: 38,
        cx: 140,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PERS_DARK_MODE,
        class_name: "BUTTON",
        text: "Dark app mode",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 62,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERS_TRANSPARENCY,
        class_name: "BUTTON",
        text: "Transparency effects",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 82,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERS_ACCENT_TITLEBAR,
        class_name: "BUTTON",
        text: "Show accent color on title bars",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 102,
        cx: 170,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERS_LOCK_TASKBAR,
        class_name: "BUTTON",
        text: "Lock the taskbar",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 122,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERS_ACCENT_BASE,
        class_name: "BUTTON",
        text: "Windows Blue",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 148,
        cx: 66,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_PERS_ACCENT_BASE + 1,
        class_name: "BUTTON",
        text: "Teal",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 88,
        y: 148,
        cx: 50,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_PERS_ACCENT_BASE + 2,
        class_name: "BUTTON",
        text: "Iris Purple",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 144,
        y: 148,
        cx: 62,
        cy: 18,
    },
];

pub const DIALOG_PAGE_PERSONALIZATION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_PERSONALIZATION,
    title: "Personalization",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 244,
    controls: PERSONALIZATION_CONTROLS,
};

const APPS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "Apps & features",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 12,
        cx: 180,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPS_SEARCH_EDIT,
        class_name: "EDIT",
        text: "Search this list",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 16,
        y: 36,
        cx: 160,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_APPS_SORT_COMBO,
        class_name: "COMBOBOX",
        text: "Sort by: Name",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 184,
        y: 36,
        cx: 110,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_APPS_LIST,
        class_name: "SysListView32",
        text: "Installed applications",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LVS_REPORT,
        ex_style: 0,
        x: 16,
        y: 60,
        cx: 280,
        cy: 100,
    },
    RecompControlSpec {
        id: IDC_APPS_MODIFY,
        class_name: "BUTTON",
        text: "Modify",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 168,
        cx: 66,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_APPS_UNINSTALL,
        class_name: "BUTTON",
        text: "Uninstall",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 90,
        y: 168,
        cx: 66,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_APPS_OPTIONAL_FEATURES,
        class_name: "BUTTON",
        text: "Optional features",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 164,
        y: 168,
        cx: 96,
        cy: 16,
    },
];

pub const DIALOG_PAGE_APPS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_APPS,
    title: "Apps",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 244,
    controls: APPS_CONTROLS,
};

const ACCOUNTS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "Accounts - Your info",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 12,
        cx: 180,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ACCT_DISPLAY_NAME,
        class_name: "STATIC",
        text: "Darcy Reed",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 38,
        cx: 180,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ACCT_ROLE_LABEL,
        class_name: "STATIC",
        text: "Local Account, Administrator",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 54,
        cx: 200,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ACCT_SIGNIN_MSA,
        class_name: "BUTTON",
        text: "Sign in with a Microsoft account instead",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 76,
        cx: 190,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_ACCT_HELLO_PIN,
        class_name: "BUTTON",
        text: "Windows Hello PIN",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 104,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ACCT_DYNAMIC_LOCK,
        class_name: "BUTTON",
        text: "Dynamic lock",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 124,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ACCT_SYNC_SETTINGS,
        class_name: "BUTTON",
        text: "Sync your settings",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 144,
        cx: 150,
        cy: 14,
    },
];

pub const DIALOG_PAGE_ACCOUNTS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_ACCOUNTS,
    title: "Accounts",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 244,
    controls: ACCOUNTS_CONTROLS,
};

const UPDATE_SECURITY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "Update & Security - Windows Update",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 12,
        cx: 210,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UPD_STATUS_TEXT,
        class_name: "STATIC",
        text: "You're up to date",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 36,
        cx: 220,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UPD_LAST_CHECKED,
        class_name: "STATIC",
        text: "Last checked: Today, 09:00 AM",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 52,
        cx: 220,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_UPD_CHECK_NOW,
        class_name: "BUTTON",
        text: "Check for updates",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 72,
        cx: 110,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_UPD_PAUSE_7DAYS,
        class_name: "BUTTON",
        text: "Pause updates for 7 days",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 72,
        cx: 130,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_UPD_PROGRESS,
        class_name: "msctls_progress32",
        text: "0%",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 16,
        y: 98,
        cx: 248,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_UPD_DEFENDER_REALTIME,
        class_name: "BUTTON",
        text: "Real-time protection",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 120,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UPD_DEFENDER_CLOUD,
        class_name: "BUTTON",
        text: "Cloud-delivered protection",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 140,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UPD_DEFENDER_TAMPER,
        class_name: "BUTTON",
        text: "Tamper Protection",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 160,
        cx: 160,
        cy: 14,
    },
];

pub const DIALOG_PAGE_UPDATE_SECURITY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_UPDATE_SECURITY,
    title: "Update & Security",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 244,
    controls: UPDATE_SECURITY_CONTROLS,
};

/// All 8 `RecompDialogSpec` templates embedded in `SystemSettings.exe (Win10)`.
pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DIALOG_SETTINGS_HOME,
    &DIALOG_PAGE_SYSTEM,
    &DIALOG_PAGE_DEVICES,
    &DIALOG_PAGE_NETWORK,
    &DIALOG_PAGE_PERSONALIZATION,
    &DIALOG_PAGE_APPS,
    &DIALOG_PAGE_ACCOUNTS,
    &DIALOG_PAGE_UPDATE_SECURITY,
];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees (2 menus) & keyboard accelerators
// ---------------------------------------------------------------------------

const MENU_CATEGORIES_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDC_TILE_SYSTEM,
        flags: MF_STRING,
        text: "&System",
        children: &[],
    },
    RecompMenuItem {
        id: IDC_TILE_DEVICES,
        flags: MF_STRING,
        text: "&Devices",
        children: &[],
    },
    RecompMenuItem {
        id: IDC_TILE_NETWORK,
        flags: MF_STRING,
        text: "&Network & Internet",
        children: &[],
    },
    RecompMenuItem {
        id: IDC_TILE_PERSONALIZATION,
        flags: MF_STRING,
        text: "&Personalization",
        children: &[],
    },
    RecompMenuItem {
        id: IDC_TILE_APPS,
        flags: MF_STRING,
        text: "&Apps",
        children: &[],
    },
    RecompMenuItem {
        id: IDC_TILE_ACCOUNTS,
        flags: MF_STRING,
        text: "A&ccounts",
        children: &[],
    },
    RecompMenuItem {
        id: IDC_TILE_UPDATE_SECURITY,
        flags: MF_STRING,
        text: "&Update & Security",
        children: &[],
    },
];

const MENU_VIEW_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CMD_LIGHT_MODE,
        flags: MF_STRING,
        text: "&Light mode",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_DARK_MODE,
        flags: MF_STRING,
        text: "&Dark mode",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_HIGH_CONTRAST,
        flags: MF_STRING,
        text: "Toggle &Transparency",
        children: &[],
    },
];

const MENU_HELP_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CMD_HELP,
        flags: MF_STRING,
        text: "Get &help",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_FEEDBACK,
        flags: MF_STRING,
        text: "Give &feedback",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_ABOUT,
        flags: MF_STRING,
        text: "&About Windows Settings",
        children: &[],
    },
];

/// Top-level Windows 10 Settings command/navigation menu tree.
pub const MENU_SETTINGS_NAVIGATION: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CMD_HOME,
        flags: MF_STRING,
        text: "&Home",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Categories",
        children: MENU_CATEGORIES_CHILDREN,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_VIEW_CHILDREN,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "H&elp",
        children: MENU_HELP_CHILDREN,
    },
];

/// Context menu tree for installed entries in Apps & features.
pub const MENU_APP_ITEM_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_APP_MOVE,
        flags: MF_STRING,
        text: "&Move",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_APP_MODIFY,
        flags: MF_STRING,
        text: "Mo&dify",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_APP_ADVANCED,
        flags: MF_STRING,
        text: "&Advanced options",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_APP_UNINSTALL,
        flags: MF_STRING,
        text: "&Uninstall",
        children: &[],
    },
];

/// Keyboard accelerators for Windows 10 Settings navigation.
pub const ACCELERATORS: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_LEFT,
        cmd: IDM_CMD_BACK as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RIGHT,
        cmd: IDM_CMD_FORWARD as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_HOME,
        cmd: IDM_CMD_HOME as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_F,
        cmd: IDM_CMD_FOCUS_SEARCH as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_CMD_REFRESH as u16,
    },
];

// ---------------------------------------------------------------------------
// Domain types: categories, subpages, accent colors, apps, devices, updates
// ---------------------------------------------------------------------------

/// The 7 core Windows 10 Settings Home grid categories.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SettingsCategory {
    System,
    Devices,
    Network,
    Personalization,
    Apps,
    Accounts,
    UpdateSecurity,
}

impl SettingsCategory {
    pub const ALL: [SettingsCategory; 7] = [
        Self::System,
        Self::Devices,
        Self::Network,
        Self::Personalization,
        Self::Apps,
        Self::Accounts,
        Self::UpdateSecurity,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            Self::System => "System",
            Self::Devices => "Devices",
            Self::Network => "Network & Internet",
            Self::Personalization => "Personalization",
            Self::Apps => "Apps",
            Self::Accounts => "Accounts",
            Self::UpdateSecurity => "Update & Security",
        }
    }

    pub const fn subtitle(self) -> &'static str {
        match self {
            Self::System => "Display, sound, notifications, power",
            Self::Devices => "Bluetooth, printers, mouse",
            Self::Network => "Wi-Fi, airplane mode, VPN",
            Self::Personalization => "Background, lock screen, colors",
            Self::Apps => "Uninstall, defaults, optional features",
            Self::Accounts => "Your accounts, email, sync, work, family",
            Self::UpdateSecurity => "Windows Update, recovery, backup",
        }
    }

    pub const fn default_uri(self) -> &'static str {
        match self {
            Self::System => "ms-settings:display",
            Self::Devices => "ms-settings:bluetooth",
            Self::Network => "ms-settings:network-status",
            Self::Personalization => "ms-settings:personalization-background",
            Self::Apps => "ms-settings:appsfeatures",
            Self::Accounts => "ms-settings:yourinfo",
            Self::UpdateSecurity => "ms-settings:windowsupdate",
        }
    }

    pub const fn tile_control_id(self) -> u32 {
        match self {
            Self::System => IDC_TILE_SYSTEM,
            Self::Devices => IDC_TILE_DEVICES,
            Self::Network => IDC_TILE_NETWORK,
            Self::Personalization => IDC_TILE_PERSONALIZATION,
            Self::Apps => IDC_TILE_APPS,
            Self::Accounts => IDC_TILE_ACCOUNTS,
            Self::UpdateSecurity => IDC_TILE_UPDATE_SECURITY,
        }
    }

    pub const fn from_tile_control_id(id: u32) -> Option<Self> {
        match id {
            IDC_TILE_SYSTEM => Some(Self::System),
            IDC_TILE_DEVICES => Some(Self::Devices),
            IDC_TILE_NETWORK => Some(Self::Network),
            IDC_TILE_PERSONALIZATION => Some(Self::Personalization),
            IDC_TILE_APPS => Some(Self::Apps),
            IDC_TILE_ACCOUNTS => Some(Self::Accounts),
            IDC_TILE_UPDATE_SECURITY => Some(Self::UpdateSecurity),
            _ => None,
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::System => &DIALOG_PAGE_SYSTEM,
            Self::Devices => &DIALOG_PAGE_DEVICES,
            Self::Network => &DIALOG_PAGE_NETWORK,
            Self::Personalization => &DIALOG_PAGE_PERSONALIZATION,
            Self::Apps => &DIALOG_PAGE_APPS,
            Self::Accounts => &DIALOG_PAGE_ACCOUNTS,
            Self::UpdateSecurity => &DIALOG_PAGE_UPDATE_SECURITY,
        }
    }

    pub const fn subpages(self) -> &'static [SettingsSubPage] {
        match self {
            Self::System => &[
                SettingsSubPage::Display,
                SettingsSubPage::Sound,
                SettingsSubPage::Notifications,
                SettingsSubPage::PowerSleep,
                SettingsSubPage::Storage,
                SettingsSubPage::About,
            ],
            Self::Devices => &[
                SettingsSubPage::Bluetooth,
                SettingsSubPage::Printers,
                SettingsSubPage::Mouse,
                SettingsSubPage::Typing,
            ],
            Self::Network => &[
                SettingsSubPage::NetworkStatus,
                SettingsSubPage::Wifi,
                SettingsSubPage::Ethernet,
                SettingsSubPage::Vpn,
                SettingsSubPage::Proxy,
            ],
            Self::Personalization => &[
                SettingsSubPage::Background,
                SettingsSubPage::Colors,
                SettingsSubPage::LockScreen,
                SettingsSubPage::Themes,
                SettingsSubPage::Taskbar,
            ],
            Self::Apps => &[
                SettingsSubPage::AppsFeatures,
                SettingsSubPage::DefaultApps,
                SettingsSubPage::Startup,
            ],
            Self::Accounts => &[
                SettingsSubPage::YourInfo,
                SettingsSubPage::EmailAccounts,
                SettingsSubPage::SignInOptions,
            ],
            Self::UpdateSecurity => &[
                SettingsSubPage::WindowsUpdate,
                SettingsSubPage::WindowsSecurity,
                SettingsSubPage::Backup,
                SettingsSubPage::Recovery,
                SettingsSubPage::Activation,
            ],
        }
    }

    pub const fn default_subpage(self) -> SettingsSubPage {
        self.subpages()[0]
    }
}

/// Left navigation pane subpages across the 7 Windows 10 Settings categories.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SettingsSubPage {
    // System
    Display,
    Sound,
    Notifications,
    PowerSleep,
    Storage,
    About,
    // Devices
    Bluetooth,
    Printers,
    Mouse,
    Typing,
    // Network & Internet
    NetworkStatus,
    Wifi,
    Ethernet,
    Vpn,
    Proxy,
    // Personalization
    Background,
    Colors,
    LockScreen,
    Themes,
    Taskbar,
    // Apps
    AppsFeatures,
    DefaultApps,
    Startup,
    // Accounts
    YourInfo,
    EmailAccounts,
    SignInOptions,
    // Update & Security
    WindowsUpdate,
    WindowsSecurity,
    Backup,
    Recovery,
    Activation,
}

impl SettingsSubPage {
    pub const fn title(self) -> &'static str {
        match self {
            Self::Display => "Display",
            Self::Sound => "Sound",
            Self::Notifications => "Notifications & actions",
            Self::PowerSleep => "Power & sleep",
            Self::Storage => "Storage",
            Self::About => "About",
            Self::Bluetooth => "Bluetooth & other devices",
            Self::Printers => "Printers & scanners",
            Self::Mouse => "Mouse",
            Self::Typing => "Typing",
            Self::NetworkStatus => "Status",
            Self::Wifi => "Wi-Fi",
            Self::Ethernet => "Ethernet",
            Self::Vpn => "VPN",
            Self::Proxy => "Proxy",
            Self::Background => "Background",
            Self::Colors => "Colors",
            Self::LockScreen => "Lock screen",
            Self::Themes => "Themes",
            Self::Taskbar => "Taskbar",
            Self::AppsFeatures => "Apps & features",
            Self::DefaultApps => "Default apps",
            Self::Startup => "Startup",
            Self::YourInfo => "Your info",
            Self::EmailAccounts => "Email & accounts",
            Self::SignInOptions => "Sign-in options",
            Self::WindowsUpdate => "Windows Update",
            Self::WindowsSecurity => "Windows Security",
            Self::Backup => "Backup",
            Self::Recovery => "Recovery",
            Self::Activation => "Activation",
        }
    }

    pub const fn category(self) -> SettingsCategory {
        match self {
            Self::Display
            | Self::Sound
            | Self::Notifications
            | Self::PowerSleep
            | Self::Storage
            | Self::About => SettingsCategory::System,
            Self::Bluetooth | Self::Printers | Self::Mouse | Self::Typing => {
                SettingsCategory::Devices
            }
            Self::NetworkStatus | Self::Wifi | Self::Ethernet | Self::Vpn | Self::Proxy => {
                SettingsCategory::Network
            }
            Self::Background
            | Self::Colors
            | Self::LockScreen
            | Self::Themes
            | Self::Taskbar => SettingsCategory::Personalization,
            Self::AppsFeatures | Self::DefaultApps | Self::Startup => SettingsCategory::Apps,
            Self::YourInfo | Self::EmailAccounts | Self::SignInOptions => {
                SettingsCategory::Accounts
            }
            Self::WindowsUpdate
            | Self::WindowsSecurity
            | Self::Backup
            | Self::Recovery
            | Self::Activation => SettingsCategory::UpdateSecurity,
        }
    }

    pub const fn uri(self) -> &'static str {
        match self {
            Self::Display => "ms-settings:display",
            Self::Sound => "ms-settings:sound",
            Self::Notifications => "ms-settings:notifications",
            Self::PowerSleep => "ms-settings:powersleep",
            Self::Storage => "ms-settings:storagesense",
            Self::About => "ms-settings:about",
            Self::Bluetooth => "ms-settings:bluetooth",
            Self::Printers => "ms-settings:printers",
            Self::Mouse => "ms-settings:mousetouchpad",
            Self::Typing => "ms-settings:typing",
            Self::NetworkStatus => "ms-settings:network-status",
            Self::Wifi => "ms-settings:network-wifi",
            Self::Ethernet => "ms-settings:network-ethernet",
            Self::Vpn => "ms-settings:network-vpn",
            Self::Proxy => "ms-settings:network-proxy",
            Self::Background => "ms-settings:personalization-background",
            Self::Colors => "ms-settings:colors",
            Self::LockScreen => "ms-settings:lockscreen",
            Self::Themes => "ms-settings:themes",
            Self::Taskbar => "ms-settings:taskbar",
            Self::AppsFeatures => "ms-settings:appsfeatures",
            Self::DefaultApps => "ms-settings:defaultapps",
            Self::Startup => "ms-settings:startupapps",
            Self::YourInfo => "ms-settings:yourinfo",
            Self::EmailAccounts => "ms-settings:emailandaccounts",
            Self::SignInOptions => "ms-settings:signinoptions",
            Self::WindowsUpdate => "ms-settings:windowsupdate",
            Self::WindowsSecurity => "ms-settings:windowsdefender",
            Self::Backup => "ms-settings:backup",
            Self::Recovery => "ms-settings:recovery",
            Self::Activation => "ms-settings:activation",
        }
    }
}

/// Active view in the Windows 10 Settings window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SettingsView {
    Home,
    Category(SettingsCategory),
}

/// Windows 10 Fluent accent color swatch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccentSwatch {
    pub name: &'static str,
    pub rgba: [u8; 4],
}

pub const FLUENT_ACCENT_SWATCHES: [AccentSwatch; 6] = [
    AccentSwatch {
        name: "Windows Blue",
        rgba: [0x00, 0x78, 0xD7, 0xFF],
    },
    AccentSwatch {
        name: "Teal",
        rgba: [0x00, 0x82, 0x72, 0xFF],
    },
    AccentSwatch {
        name: "Iris Purple",
        rgba: [0x74, 0x4D, 0xA9, 0xFF],
    },
    AccentSwatch {
        name: "Crimson Red",
        rgba: [0xE8, 0x11, 0x23, 0xFF],
    },
    AccentSwatch {
        name: "Tangerine",
        rgba: [0xF7, 0x63, 0x0C, 0xFF],
    },
    AccentSwatch {
        name: "Emerald Green",
        rgba: [0x10, 0x7C, 0x10, 0xFF],
    },
];

pub const DISPLAY_SCALES: [&str; 4] = [
    "100% (Recommended)",
    "125%",
    "150%",
    "175%",
];

pub const DISPLAY_RESOLUTIONS: [&str; 4] = [
    "1920 x 1080",
    "2560 x 1440",
    "1366 x 768",
    "1280 x 720",
];

pub const SLEEP_TIMEOUTS_MIN: [u32; 4] = [15, 30, 60, 0];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BackgroundMode {
    Picture,
    SolidColor,
    Slideshow,
}

impl BackgroundMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Picture => "Picture",
            Self::SolidColor => "Solid color",
            Self::Slideshow => "Slideshow",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Picture => Self::SolidColor,
            Self::SolidColor => Self::Slideshow,
            Self::Slideshow => Self::Picture,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppSortOrder {
    Name,
    Size,
    InstallDate,
}

impl AppSortOrder {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Name => "Sort by: Name",
            Self::Size => "Sort by: Size",
            Self::InstallDate => "Sort by: Install date",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Name => Self::Size,
            Self::Size => Self::InstallDate,
            Self::InstallDate => Self::Name,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairedDevice {
    pub name: String,
    pub kind: String,
    pub connected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledApp {
    pub name: String,
    pub publisher: String,
    pub size_mb: u32,
    pub install_date: String,
    pub can_uninstall: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowsUpdateState {
    UpToDate,
    Checking,
    Downloading(u8),
    PendingRestart,
}

impl WindowsUpdateState {
    pub fn status_text(self) -> String {
        match self {
            Self::UpToDate => "You're up to date".to_string(),
            Self::Checking => "Checking for updates...".to_string(),
            Self::Downloading(pct) => format!("Downloading updates - {}%", pct.min(100)),
            Self::PendingRestart => "Restart required to finish installing updates".to_string(),
        }
    }

    pub const fn progress_pct(self) -> u8 {
        match self {
            Self::UpToDate => 0,
            Self::Checking => 15,
            Self::Downloading(pct) => pct,
            Self::PendingRestart => 100,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SearchResult {
    pub label: String,
    pub category: SettingsCategory,
    pub subpage: SettingsSubPage,
    pub uri: &'static str,
}

// ---------------------------------------------------------------------------
// Responsive Fluent layout & hit-testing geometry
// ---------------------------------------------------------------------------

/// Interactive hit-test target within the Windows 10 Settings viewport.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitTarget {
    BackButton,
    HomeButton,
    SearchBox,
    CategoryTile(SettingsCategory),
    SubPageItem(SettingsSubPage),
    Control(u32),
}

/// Positioned interactive element produced by [`SettingsWin10Recomp::layout`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LayoutItem {
    pub target: HitTarget,
    pub rect: PxRect,
    pub control_id: u32,
}

/// Complete computed layout geometry for a given viewport size.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettingsLayout {
    pub width: u32,
    pub height: u32,
    pub header_rect: PxRect,
    pub back_button_rect: PxRect,
    pub search_rect: PxRect,
    pub sidebar_rect: Option<PxRect>,
    pub content_rect: PxRect,
    pub home_columns: usize,
    pub items: Vec<LayoutItem>,
}

// ---------------------------------------------------------------------------
// Complete interactive Windows 10 Settings state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct SettingsWin10Recomp {
    // Navigation & chrome state
    pub current_view: SettingsView,
    pub active_subpage: SettingsSubPage,
    pub back_stack: Vec<(SettingsView, SettingsSubPage)>,
    pub forward_stack: Vec<(SettingsView, SettingsSubPage)>,
    pub search_query: String,
    pub search_focused: bool,
    pub hovered_target: Option<HitTarget>,
    pub pressed_target: Option<HitTarget>,
    pub last_uri: String,
    pub status_message: String,

    // System settings
    pub night_light: bool,
    pub brightness_pct: u8,
    pub scale_index: usize,
    pub resolution_index: usize,
    pub focus_assist: bool,
    pub sleep_index: usize,

    // Devices settings
    pub bluetooth_enabled: bool,
    pub paired_devices: Vec<PairedDevice>,
    pub selected_device: Option<usize>,
    pub mouse_left_primary: bool,
    pub mouse_speed: u8,

    // Network & Internet settings
    pub wifi_enabled: bool,
    pub airplane_mode: bool,
    pub metered_connection: bool,
    pub vpn_connected: bool,
    pub manual_proxy: bool,
    pub connected_ssid: String,
    pub ip_address: String,

    // Personalization settings
    pub dark_mode: bool,
    pub transparency_effects: bool,
    pub accent_color_index: usize,
    pub accent_on_titlebars: bool,
    pub background_mode: BackgroundMode,
    pub lock_taskbar: bool,

    // Apps settings
    pub installed_apps: Vec<InstalledApp>,
    pub selected_app: Option<usize>,
    pub app_filter: String,
    pub app_sort: AppSortOrder,

    // System settings
    pub sound_volume_pct: u8,
    pub sound_muted: bool,

    // Accounts settings
    pub user_name: String,
    pub account_email: String,
    pub profile_path: String,
    pub is_admin: bool,
    pub signed_in_msa: bool,
    pub windows_hello_pin: bool,
    pub dynamic_lock: bool,
    pub sync_settings: bool,

    // Update & Security settings
    pub update_state: WindowsUpdateState,
    pub updates_paused: bool,
    pub last_checked: String,
    pub defender_realtime: bool,
    pub defender_cloud: bool,
    pub defender_tamper: bool,
    pub available_updates: Vec<String>,
}

impl Default for SettingsWin10Recomp {
    fn default() -> Self {
        Self::new()
    }
}

impl SettingsWin10Recomp {
    /// Creates a new Windows 10 Settings instance on the Fluent Home grid.
    pub fn new() -> Self {
        Self {
            current_view: SettingsView::Home,
            active_subpage: SettingsSubPage::Display,
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            search_query: String::new(),
            search_focused: false,
            hovered_target: None,
            pressed_target: None,
            last_uri: "ms-settings:".to_string(),
            status_message: "Windows 10 Pro (Build 19045)".to_string(),

            night_light: false,
            brightness_pct: 80,
            scale_index: 0,
            resolution_index: 0,
            focus_assist: false,
            sleep_index: 1,

            bluetooth_enabled: true,
            paired_devices: vec![
                PairedDevice {
                    name: "Surface Precision Mouse".to_string(),
                    kind: "Mouse".to_string(),
                    connected: true,
                },
                PairedDevice {
                    name: "Surface Headphones 2".to_string(),
                    kind: "Audio".to_string(),
                    connected: false,
                },
                PairedDevice {
                    name: "Microsoft Print to PDF".to_string(),
                    kind: "Printer".to_string(),
                    connected: true,
                },
            ],
            selected_device: Some(0),
            mouse_left_primary: true,
            mouse_speed: 10,

            wifi_enabled: true,
            airplane_mode: false,
            metered_connection: false,
            vpn_connected: false,
            manual_proxy: false,
            connected_ssid: "VibeNet-5G".to_string(),
            ip_address: "192.168.1.42".to_string(),

            dark_mode: false,
            transparency_effects: true,
            accent_color_index: 0,
            accent_on_titlebars: false,
            background_mode: BackgroundMode::Picture,
            lock_taskbar: true,

            installed_apps: vec![
                InstalledApp {
                    name: "Microsoft Edge".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    size_mb: 312,
                    install_date: "2026-01-15".to_string(),
                    can_uninstall: false,
                },
                InstalledApp {
                    name: "Windows Terminal".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    size_mb: 48,
                    install_date: "2026-03-10".to_string(),
                    can_uninstall: true,
                },
                InstalledApp {
                    name: "7-Zip 24.08 (x64)".to_string(),
                    publisher: "Igor Pavlov".to_string(),
                    size_mb: 6,
                    install_date: "2026-04-02".to_string(),
                    can_uninstall: true,
                },
                InstalledApp {
                    name: "Visual Studio Code".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    size_mb: 384,
                    install_date: "2026-05-19".to_string(),
                    can_uninstall: true,
                },
            ],
            selected_app: Some(1),
            app_filter: String::new(),
            app_sort: AppSortOrder::Name,

            sound_volume_pct: 72,
            sound_muted: false,

            user_name: "Darcy Reed".to_string(),
            account_email: "darcy.reed@vibeos.local".to_string(),
            profile_path: "C:\\Users\\user".to_string(),
            is_admin: true,
            signed_in_msa: false,
            windows_hello_pin: true,
            dynamic_lock: false,
            sync_settings: true,

            update_state: WindowsUpdateState::UpToDate,
            updates_paused: false,
            last_checked: "Today, 09:00 AM".to_string(),
            defender_realtime: true,
            defender_cloud: true,
            defender_tamper: true,
            available_updates: Vec::new(),
        }
    }

    /// Returns the active Fluent accent RGBA color.
    pub fn accent_color(&self) -> [u8; 4] {
        FLUENT_ACCENT_SWATCHES[self.accent_color_index % FLUENT_ACCENT_SWATCHES.len()].rgba
    }

    /// Navigates to a `ms-settings:` deep-link URI. Returns `true` if recognized.
    pub fn navigate_uri(&mut self, uri: &str) -> bool {
        let lower = uri.trim().to_ascii_lowercase();
        let target = lower.strip_prefix("ms-settings:").unwrap_or(&lower);
        match target {
            "" | "home" => {
                self.go_home();
                self.last_uri = "ms-settings:".to_string();
                true
            }
            "display" | "system" => self.push_subpage(SettingsSubPage::Display),
            "sound" => self.push_subpage(SettingsSubPage::Sound),
            "notifications" => self.push_subpage(SettingsSubPage::Notifications),
            "powersleep" => self.push_subpage(SettingsSubPage::PowerSleep),
            "storagesense" | "storage" => self.push_subpage(SettingsSubPage::Storage),
            "about" => self.push_subpage(SettingsSubPage::About),
            "bluetooth" | "connecteddevices" | "devices" => {
                self.push_subpage(SettingsSubPage::Bluetooth)
            }
            "printers" => self.push_subpage(SettingsSubPage::Printers),
            "mousetouchpad" | "mouse" => self.push_subpage(SettingsSubPage::Mouse),
            "typing" => self.push_subpage(SettingsSubPage::Typing),
            "network" | "network-status" => self.push_subpage(SettingsSubPage::NetworkStatus),
            "network-wifi" | "wifi" => self.push_subpage(SettingsSubPage::Wifi),
            "network-ethernet" | "ethernet" => self.push_subpage(SettingsSubPage::Ethernet),
            "network-vpn" | "vpn" => self.push_subpage(SettingsSubPage::Vpn),
            "network-proxy" | "proxy" => self.push_subpage(SettingsSubPage::Proxy),
            "personalization" | "personalization-background" => {
                self.push_subpage(SettingsSubPage::Background)
            }
            "colors" | "personalization-colors" => self.push_subpage(SettingsSubPage::Colors),
            "lockscreen" => self.push_subpage(SettingsSubPage::LockScreen),
            "themes" => self.push_subpage(SettingsSubPage::Themes),
            "taskbar" => self.push_subpage(SettingsSubPage::Taskbar),
            "appsfeatures" | "apps" => self.push_subpage(SettingsSubPage::AppsFeatures),
            "defaultapps" => self.push_subpage(SettingsSubPage::DefaultApps),
            "startupapps" => self.push_subpage(SettingsSubPage::Startup),
            "yourinfo" | "accounts" => self.push_subpage(SettingsSubPage::YourInfo),
            "emailandaccounts" => self.push_subpage(SettingsSubPage::EmailAccounts),
            "signinoptions" => self.push_subpage(SettingsSubPage::SignInOptions),
            "windowsupdate" | "update" => self.push_subpage(SettingsSubPage::WindowsUpdate),
            "windowsdefender" | "security" => self.push_subpage(SettingsSubPage::WindowsSecurity),
            "backup" => self.push_subpage(SettingsSubPage::Backup),
            "recovery" => self.push_subpage(SettingsSubPage::Recovery),
            "activation" => self.push_subpage(SettingsSubPage::Activation),
            _ => false,
        }
    }

    fn push_subpage(&mut self, subpage: SettingsSubPage) -> bool {
        let new_view = SettingsView::Category(subpage.category());
        if self.current_view != new_view || self.active_subpage != subpage {
            self.back_stack.push((self.current_view, self.active_subpage));
            self.forward_stack.clear();
            self.current_view = new_view;
            self.active_subpage = subpage;
        }
        self.last_uri = subpage.uri().to_string();
        self.status_message = format!("{} > {}", subpage.category().title(), subpage.title());
        true
    }

    /// Opens a top-level Settings category at its default subpage.
    pub fn open_category(&mut self, category: SettingsCategory) {
        let _ = self.push_subpage(category.default_subpage());
    }

    /// Switches to a specific subpage in the left navigation pane.
    pub fn select_subpage(&mut self, subpage: SettingsSubPage) {
        let _ = self.push_subpage(subpage);
    }

    /// Returns to the Fluent Home category grid.
    pub fn go_home(&mut self) {
        if self.current_view != SettingsView::Home {
            self.back_stack.push((self.current_view, self.active_subpage));
            self.forward_stack.clear();
            self.current_view = SettingsView::Home;
        }
        self.last_uri = "ms-settings:".to_string();
        self.status_message = "Windows Settings Home".to_string();
    }

    /// Navigates backward in history (Alt+Left or titlebar Back button).
    pub fn go_back(&mut self) -> bool {
        if let Some((prev_view, prev_sub)) = self.back_stack.pop() {
            self.forward_stack
                .push((self.current_view, self.active_subpage));
            self.current_view = prev_view;
            self.active_subpage = prev_sub;
            self.last_uri = match prev_view {
                SettingsView::Home => "ms-settings:".to_string(),
                SettingsView::Category(_) => prev_sub.uri().to_string(),
            };
            true
        } else {
            false
        }
    }

    /// Navigates forward in history (Alt+Right).
    pub fn go_forward(&mut self) -> bool {
        if let Some((next_view, next_sub)) = self.forward_stack.pop() {
            self.back_stack.push((self.current_view, self.active_subpage));
            self.current_view = next_view;
            self.active_subpage = next_sub;
            self.last_uri = match next_view {
                SettingsView::Home => "ms-settings:".to_string(),
                SettingsView::Category(_) => next_sub.uri().to_string(),
            };
            true
        } else {
            false
        }
    }

    /// Updates the "Find a setting" search box query.
    pub fn set_search_query(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
    }

    /// Returns matching categories and subpages for the current search query.
    pub fn search_results(&self) -> Vec<SearchResult> {
        let q = self.search_query.trim().to_ascii_lowercase();
        if q.is_empty() {
            return Vec::new();
        }
        let mut results = Vec::new();
        for &cat in &SettingsCategory::ALL {
            let cat_match = cat.title().to_ascii_lowercase().contains(&q)
                || cat.subtitle().to_ascii_lowercase().contains(&q);
            for &sub in cat.subpages() {
                if cat_match || sub.title().to_ascii_lowercase().contains(&q) {
                    results.push(SearchResult {
                        label: format!("{} ({})", sub.title(), cat.title()),
                        category: cat,
                        subpage: sub,
                        uri: sub.uri(),
                    });
                }
            }
        }
        results
    }

    /// Returns the filtered and sorted list of installed apps for the Apps & features page.
    pub fn visible_apps(&self) -> Vec<(usize, &InstalledApp)> {
        let q = self.app_filter.trim().to_ascii_lowercase();
        let mut items: Vec<(usize, &InstalledApp)> = self
            .installed_apps
            .iter()
            .enumerate()
            .filter(|(_, app)| {
                q.is_empty()
                    || app.name.to_ascii_lowercase().contains(&q)
                    || app.publisher.to_ascii_lowercase().contains(&q)
            })
            .collect();
        match self.app_sort {
            AppSortOrder::Name => items.sort_by(|a, b| a.1.name.cmp(&b.1.name)),
            AppSortOrder::Size => items.sort_by(|a, b| b.1.size_mb.cmp(&a.1.size_mb)),
            AppSortOrder::InstallDate => {
                items.sort_by(|a, b| b.1.install_date.cmp(&a.1.install_date))
            }
        }
        items
    }

    /// Advances an in-progress Windows Update check/download.
    pub fn tick_update(&mut self, delta_pct: u8) {
        match self.update_state {
            WindowsUpdateState::Checking => {
                self.available_updates = vec![
                    "2026-12 Cumulative Update for Windows 10 Version 22H2 (KB5048652)".to_string(),
                    "Security Intelligence Update for Microsoft Defender Antivirus".to_string(),
                ];
                self.update_state = WindowsUpdateState::Downloading(delta_pct.clamp(1, 99));
                self.status_message = self.update_state.status_text();
            }
            WindowsUpdateState::Downloading(pct) => {
                let next = pct.saturating_add(delta_pct.max(1));
                if next >= 100 {
                    self.update_state = WindowsUpdateState::PendingRestart;
                } else {
                    self.update_state = WindowsUpdateState::Downloading(next);
                }
                self.status_message = self.update_state.status_text();
            }
            WindowsUpdateState::UpToDate | WindowsUpdateState::PendingRestart => {}
        }
    }

    /// Dispatches a Win32 control or menu command ID (`WM_COMMAND`).
    pub fn handle_command(&mut self, cmd_id: u32) -> bool {
        if let Some(cat) = SettingsCategory::from_tile_control_id(cmd_id) {
            self.open_category(cat);
            return true;
        }
        if (IDC_PERS_ACCENT_BASE..IDC_PERS_ACCENT_BASE + FLUENT_ACCENT_SWATCHES.len() as u32)
            .contains(&cmd_id)
        {
            self.accent_color_index = (cmd_id - IDC_PERS_ACCENT_BASE) as usize;
            let name = FLUENT_ACCENT_SWATCHES[self.accent_color_index].name;
            self.status_message = format!("Accent color set to {}", name);
            return true;
        }
        match cmd_id {
            IDC_NAV_BACK | IDM_CMD_BACK => self.go_back(),
            IDM_CMD_FORWARD => self.go_forward(),
            IDC_NAV_HOME | IDM_CMD_HOME => {
                self.go_home();
                true
            }
            IDC_SEARCH_EDIT | IDM_CMD_FOCUS_SEARCH => {
                self.search_focused = true;
                true
            }
            IDC_SEARCH_CLEAR => {
                self.search_query.clear();
                true
            }
            IDM_CMD_REFRESH => {
                if self.current_view == SettingsView::Category(SettingsCategory::UpdateSecurity) {
                    self.start_update_check();
                } else {
                    self.status_message = "Refreshed settings view".to_string();
                }
                true
            }
            IDM_CMD_LIGHT_MODE => {
                self.dark_mode = false;
                self.status_message = "App mode set to Light".to_string();
                true
            }
            IDM_CMD_DARK_MODE => {
                self.dark_mode = true;
                self.status_message = "App mode set to Dark".to_string();
                true
            }
            IDM_CMD_HIGH_CONTRAST => {
                self.transparency_effects = !self.transparency_effects;
                true
            }
            IDM_CMD_HELP => {
                self.status_message = "Opened Windows 10 Get Help".to_string();
                true
            }
            IDM_CMD_FEEDBACK => {
                self.status_message = "Opened Feedback Hub".to_string();
                true
            }
            IDM_CMD_ABOUT => {
                self.select_subpage(SettingsSubPage::About);
                true
            }

            // System controls
            IDC_SYS_NIGHT_LIGHT => {
                self.night_light = !self.night_light;
                self.status_message = format!(
                    "Night light {}",
                    if self.night_light { "On" } else { "Off" }
                );
                true
            }
            IDC_SYS_BRIGHTNESS_DOWN => {
                self.brightness_pct = self.brightness_pct.saturating_sub(10).max(10);
                self.status_message = format!("Brightness {}%", self.brightness_pct);
                true
            }
            IDC_SYS_BRIGHTNESS_UP => {
                self.brightness_pct = (self.brightness_pct.saturating_add(10)).min(100);
                self.status_message = format!("Brightness {}%", self.brightness_pct);
                true
            }
            IDC_SYS_SCALE_COMBO => {
                self.scale_index = (self.scale_index + 1) % DISPLAY_SCALES.len();
                self.status_message = format!("Display scale: {}", DISPLAY_SCALES[self.scale_index]);
                true
            }
            IDC_SYS_RESOLUTION_COMBO => {
                self.resolution_index = (self.resolution_index + 1) % DISPLAY_RESOLUTIONS.len();
                self.status_message =
                    format!("Resolution: {}", DISPLAY_RESOLUTIONS[self.resolution_index]);
                true
            }
            IDC_SYS_SOUND_MUTE => {
                self.sound_muted = !self.sound_muted;
                self.status_message = if self.sound_muted {
                    "Sound muted".to_string()
                } else {
                    format!("Sound unmuted ({}%)", self.sound_volume_pct)
                };
                true
            }
            IDC_SYS_SOUND_VOL_DOWN => {
                self.sound_volume_pct = self.sound_volume_pct.saturating_sub(10);
                self.status_message = format!("Volume {}%", self.sound_volume_pct);
                true
            }
            IDC_SYS_SOUND_VOL_UP => {
                self.sound_volume_pct = (self.sound_volume_pct.saturating_add(10)).min(100);
                if self.sound_volume_pct > 0 {
                    self.sound_muted = false;
                }
                self.status_message = format!("Volume {}%", self.sound_volume_pct);
                true
            }
            IDC_SYS_FOCUS_ASSIST => {
                self.focus_assist = !self.focus_assist;
                true
            }
            IDC_SYS_SLEEP_CYCLE => {
                self.sleep_index = (self.sleep_index + 1) % SLEEP_TIMEOUTS_MIN.len();
                true
            }

            // Devices controls
            IDC_DEV_BLUETOOTH_TOGGLE => {
                self.bluetooth_enabled = !self.bluetooth_enabled;
                if !self.bluetooth_enabled {
                    for dev in &mut self.paired_devices {
                        if dev.kind != "Printer" {
                            dev.connected = false;
                        }
                    }
                }
                self.status_message = format!(
                    "Bluetooth {}",
                    if self.bluetooth_enabled { "On" } else { "Off" }
                );
                true
            }
            IDC_DEV_ADD_BLUETOOTH => {
                let idx = self.paired_devices.len() + 1;
                self.paired_devices.push(PairedDevice {
                    name: format!("Bluetooth Device {}", idx),
                    kind: "Peripheral".to_string(),
                    connected: self.bluetooth_enabled,
                });
                self.selected_device = Some(self.paired_devices.len() - 1);
                self.status_message = format!("Paired Bluetooth Device {}", idx);
                true
            }
            IDC_DEV_REMOVE_SELECTED => {
                if let Some(sel) = self.selected_device {
                    if sel < self.paired_devices.len() {
                        let removed = self.paired_devices.remove(sel);
                        self.selected_device = if self.paired_devices.is_empty() {
                            None
                        } else {
                            Some(sel.min(self.paired_devices.len() - 1))
                        };
                        self.status_message = format!("Removed {}", removed.name);
                        return true;
                    }
                }
                false
            }
            IDC_DEV_MOUSE_PRIMARY => {
                self.mouse_left_primary = !self.mouse_left_primary;
                true
            }
            IDC_DEV_MOUSE_SPEED_UP => {
                self.mouse_speed = if self.mouse_speed >= 20 {
                    2
                } else {
                    self.mouse_speed + 2
                };
                true
            }

            // Network controls
            IDC_NET_WIFI_TOGGLE => {
                if !self.airplane_mode {
                    self.wifi_enabled = !self.wifi_enabled;
                    self.status_message =
                        format!("Wi-Fi {}", if self.wifi_enabled { "On" } else { "Off" });
                } else {
                    self.status_message = "Turn off Airplane mode to enable Wi-Fi".to_string();
                }
                true
            }
            IDC_NET_AIRPLANE_TOGGLE => {
                self.airplane_mode = !self.airplane_mode;
                if self.airplane_mode {
                    self.wifi_enabled = false;
                    self.bluetooth_enabled = false;
                    self.vpn_connected = false;
                } else {
                    self.wifi_enabled = true;
                }
                self.status_message = format!(
                    "Airplane mode {}",
                    if self.airplane_mode { "On" } else { "Off" }
                );
                true
            }
            IDC_NET_METERED_TOGGLE => {
                self.metered_connection = !self.metered_connection;
                true
            }
            IDC_NET_VPN_TOGGLE => {
                if self.wifi_enabled && !self.airplane_mode {
                    self.vpn_connected = !self.vpn_connected;
                }
                true
            }
            IDC_NET_PROXY_TOGGLE => {
                self.manual_proxy = !self.manual_proxy;
                true
            }
            IDC_NET_TROUBLESHOOT => {
                self.status_message = if self.wifi_enabled && !self.airplane_mode {
                    "Troubleshooting couldn't identify the problem".to_string()
                } else {
                    "Wi-Fi or Airplane mode is blocking network access".to_string()
                };
                true
            }

            // Personalization controls
            IDC_PERS_BACKGROUND_COMBO => {
                self.background_mode = self.background_mode.next();
                self.status_message = format!("Background: {}", self.background_mode.label());
                true
            }
            IDC_PERS_DARK_MODE => {
                self.dark_mode = !self.dark_mode;
                self.status_message = format!(
                    "App mode: {}",
                    if self.dark_mode { "Dark" } else { "Light" }
                );
                true
            }
            IDC_PERS_TRANSPARENCY => {
                self.transparency_effects = !self.transparency_effects;
                true
            }
            IDC_PERS_ACCENT_TITLEBAR => {
                self.accent_on_titlebars = !self.accent_on_titlebars;
                true
            }
            IDC_PERS_LOCK_TASKBAR => {
                self.lock_taskbar = !self.lock_taskbar;
                true
            }

            // Apps controls
            IDC_APPS_SORT_COMBO => {
                self.app_sort = self.app_sort.next();
                self.status_message = self.app_sort.label().to_string();
                true
            }
            IDC_APPS_MODIFY | IDM_APP_MODIFY => {
                if let Some(sel) = self.selected_app {
                    if let Some(app) = self.installed_apps.get(sel) {
                        self.status_message = format!("Modifying {}", app.name);
                        return true;
                    }
                }
                false
            }
            IDC_APPS_UNINSTALL | IDM_APP_UNINSTALL => {
                if let Some(sel) = self.selected_app {
                    if let Some(app) = self.installed_apps.get(sel) {
                        if !app.can_uninstall {
                            self.status_message =
                                format!("{} is a system component and cannot be uninstalled", app.name);
                            return true;
                        }
                        let removed = self.installed_apps.remove(sel);
                        self.selected_app = if self.installed_apps.is_empty() {
                            None
                        } else {
                            Some(sel.min(self.installed_apps.len() - 1))
                        };
                        self.status_message = format!("Uninstalled {}", removed.name);
                        return true;
                    }
                }
                false
            }
            IDC_APPS_OPTIONAL_FEATURES => {
                self.status_message = "Viewing Optional features".to_string();
                true
            }
            IDM_APP_MOVE => {
                self.status_message = "Move app between drives".to_string();
                true
            }
            IDM_APP_ADVANCED => {
                self.status_message = "Opened app Advanced options".to_string();
                true
            }

            // Accounts controls
            IDC_ACCT_SIGNIN_MSA => {
                self.signed_in_msa = !self.signed_in_msa;
                self.account_email = if self.signed_in_msa {
                    "darcy.reed@vibeos.local".to_string()
                } else {
                    "local@vibeos.internal".to_string()
                };
                self.status_message = if self.signed_in_msa {
                    "Signed in with Microsoft account".to_string()
                } else {
                    "Switched to Local account".to_string()
                };
                true
            }
            IDC_ACCT_HELLO_PIN => {
                self.windows_hello_pin = !self.windows_hello_pin;
                true
            }
            IDC_ACCT_DYNAMIC_LOCK => {
                self.dynamic_lock = !self.dynamic_lock;
                true
            }
            IDC_ACCT_SYNC_SETTINGS => {
                self.sync_settings = !self.sync_settings;
                true
            }

            // Update & Security controls
            IDC_UPD_CHECK_NOW => {
                self.start_update_check();
                true
            }
            IDC_UPD_PAUSE_7DAYS => {
                self.updates_paused = !self.updates_paused;
                self.status_message = if self.updates_paused {
                    "Updates paused for 7 days".to_string()
                } else {
                    "Updates resumed".to_string()
                };
                true
            }
            IDC_UPD_DEFENDER_REALTIME => {
                self.defender_realtime = !self.defender_realtime;
                true
            }
            IDC_UPD_DEFENDER_CLOUD => {
                self.defender_cloud = !self.defender_cloud;
                true
            }
            IDC_UPD_DEFENDER_TAMPER => {
                self.defender_tamper = !self.defender_tamper;
                true
            }
            _ => false,
        }
    }

    fn start_update_check(&mut self) {
        self.updates_paused = false;
        self.update_state = WindowsUpdateState::Checking;
        self.last_checked = "Just now".to_string();
        self.status_message = self.update_state.status_text();
    }

    /// Handles keyboard shortcuts from [`ACCELERATORS`] and Escape.
    pub fn handle_key(&mut self, vk: u16, alt: bool, ctrl: bool) -> bool {
        if vk == VK_ESCAPE {
            if self.search_focused || !self.search_query.is_empty() {
                self.search_focused = false;
                self.search_query.clear();
                return true;
            }
            return self.go_back();
        }
        for accel in ACCELERATORS {
            let need_alt = (accel.virt & FALT) != 0;
            let need_ctrl = (accel.virt & FCONTROL) != 0;
            if accel.key == vk && need_alt == alt && need_ctrl == ctrl {
                return self.handle_command(accel.cmd as u32);
            }
        }
        false
    }

    /// Computes responsive Windows 10 Fluent layout geometry for `(width, height)`.
    pub fn layout(&self, width: u32, height: u32) -> SettingsLayout {
        let w = width as i32;
        let h = height as i32;
        let header_rect = PxRect {
            x: 0,
            y: 0,
            w,
            h: HEADER_HEIGHT.min(h),
        };
        let back_button_rect = PxRect {
            x: 8,
            y: 8,
            w: 36,
            h: 32,
        };

        let mut items = Vec::new();
        if !self.back_stack.is_empty() {
            items.push(LayoutItem {
                target: HitTarget::BackButton,
                rect: back_button_rect,
                control_id: IDC_NAV_BACK,
            });
        }

        match self.current_view {
            SettingsView::Home => {
                let search_w = (w - 80).clamp(200, 380);
                let search_rect = PxRect {
                    x: (w - search_w) / 2,
                    y: HEADER_HEIGHT + 52,
                    w: search_w,
                    h: 34,
                };
                items.push(LayoutItem {
                    target: HitTarget::SearchBox,
                    rect: search_rect,
                    control_id: IDC_SEARCH_EDIT,
                });

                let content_y = search_rect.y + search_rect.h + 36;
                let content_rect = PxRect {
                    x: 24,
                    y: content_y,
                    w: (w - 48).max(160),
                    h: (h - content_y - 24).max(80),
                };

                let tile_w = 216;
                let tile_h = 92;
                let gap = 16;
                let cols = ((content_rect.w + gap) / (tile_w + gap)).clamp(1, 5) as usize;
                let grid_w = (cols as i32) * tile_w + ((cols as i32) - 1) * gap;
                let start_x = content_rect.x + ((content_rect.w - grid_w) / 2).max(0);

                for (idx, &cat) in SettingsCategory::ALL.iter().enumerate() {
                    let col = (idx % cols) as i32;
                    let row = (idx / cols) as i32;
                    let rect = PxRect {
                        x: start_x + col * (tile_w + gap),
                        y: content_rect.y + row * (tile_h + gap),
                        w: tile_w,
                        h: tile_h,
                    };
                    items.push(LayoutItem {
                        target: HitTarget::CategoryTile(cat),
                        rect,
                        control_id: cat.tile_control_id(),
                    });
                }

                SettingsLayout {
                    width,
                    height,
                    header_rect,
                    back_button_rect,
                    search_rect,
                    sidebar_rect: None,
                    content_rect,
                    home_columns: cols,
                    items,
                }
            }
            SettingsView::Category(cat) => {
                let sb_w = SIDEBAR_WIDTH.min((w / 3).max(160));
                let sidebar_rect = PxRect {
                    x: 0,
                    y: HEADER_HEIGHT,
                    w: sb_w,
                    h: (h - HEADER_HEIGHT).max(0),
                };
                let home_rect = PxRect {
                    x: 12,
                    y: HEADER_HEIGHT + 12,
                    w: sb_w - 24,
                    h: 36,
                };
                items.push(LayoutItem {
                    target: HitTarget::HomeButton,
                    rect: home_rect,
                    control_id: IDC_NAV_HOME,
                });

                let search_rect = PxRect {
                    x: 12,
                    y: home_rect.y + home_rect.h + 10,
                    w: sb_w - 24,
                    h: 32,
                };
                items.push(LayoutItem {
                    target: HitTarget::SearchBox,
                    rect: search_rect,
                    control_id: IDC_SEARCH_EDIT,
                });

                let mut sub_y = search_rect.y + search_rect.h + 24;
                for &sub in cat.subpages() {
                    let r = PxRect {
                        x: 0,
                        y: sub_y,
                        w: sb_w,
                        h: 38,
                    };
                    items.push(LayoutItem {
                        target: HitTarget::SubPageItem(sub),
                        rect: r,
                        control_id: 0,
                    });
                    sub_y += 40;
                }

                let content_rect = PxRect {
                    x: sb_w + 28,
                    y: HEADER_HEIGHT + 24,
                    w: (w - sb_w - 56).max(200),
                    h: (h - HEADER_HEIGHT - 48).max(120),
                };

                // Interactive controls inside the category content pane
                let cx = content_rect.x;
                let mut cy = content_rect.y + 52;
                let ctrl_ids = self.category_interactive_controls(cat);
                for cid in ctrl_ids {
                    let is_swatch = (IDC_PERS_ACCENT_BASE
                        ..IDC_PERS_ACCENT_BASE + FLUENT_ACCENT_SWATCHES.len() as u32)
                        .contains(&cid);
                    if is_swatch {
                        let s_idx = (cid - IDC_PERS_ACCENT_BASE) as i32;
                        let rect = PxRect {
                            x: cx + s_idx * 44,
                            y: cy,
                            w: 36,
                            h: 36,
                        };
                        items.push(LayoutItem {
                            target: HitTarget::Control(cid),
                            rect,
                            control_id: cid,
                        });
                    } else {
                        let rect = PxRect {
                            x: cx,
                            y: cy,
                            w: 280.min(content_rect.w),
                            h: 34,
                        };
                        items.push(LayoutItem {
                            target: HitTarget::Control(cid),
                            rect,
                            control_id: cid,
                        });
                        cy += 44;
                    }
                }

                SettingsLayout {
                    width,
                    height,
                    header_rect,
                    back_button_rect,
                    search_rect,
                    sidebar_rect: Some(sidebar_rect),
                    content_rect,
                    home_columns: 0,
                    items,
                }
            }
        }
    }

    fn category_interactive_controls(&self, cat: SettingsCategory) -> Vec<u32> {
        match cat {
            SettingsCategory::System => {
                if self.active_subpage == SettingsSubPage::Sound {
                    vec![
                        IDC_SYS_SOUND_MUTE,
                        IDC_SYS_SOUND_VOL_DOWN,
                        IDC_SYS_SOUND_VOL_UP,
                    ]
                } else {
                    vec![
                        IDC_SYS_NIGHT_LIGHT,
                        IDC_SYS_BRIGHTNESS_DOWN,
                        IDC_SYS_BRIGHTNESS_UP,
                        IDC_SYS_SCALE_COMBO,
                        IDC_SYS_RESOLUTION_COMBO,
                        IDC_SYS_FOCUS_ASSIST,
                        IDC_SYS_SLEEP_CYCLE,
                    ]
                }
            }
            SettingsCategory::Devices => vec![
                IDC_DEV_BLUETOOTH_TOGGLE,
                IDC_DEV_ADD_BLUETOOTH,
                IDC_DEV_REMOVE_SELECTED,
                IDC_DEV_MOUSE_PRIMARY,
                IDC_DEV_MOUSE_SPEED_UP,
            ],
            SettingsCategory::Network => vec![
                IDC_NET_WIFI_TOGGLE,
                IDC_NET_AIRPLANE_TOGGLE,
                IDC_NET_METERED_TOGGLE,
                IDC_NET_VPN_TOGGLE,
                IDC_NET_PROXY_TOGGLE,
                IDC_NET_TROUBLESHOOT,
            ],
            SettingsCategory::Personalization => {
                let mut v = vec![
                    IDC_PERS_BACKGROUND_COMBO,
                    IDC_PERS_DARK_MODE,
                    IDC_PERS_TRANSPARENCY,
                    IDC_PERS_ACCENT_TITLEBAR,
                    IDC_PERS_LOCK_TASKBAR,
                ];
                for i in 0..FLUENT_ACCENT_SWATCHES.len() as u32 {
                    v.push(IDC_PERS_ACCENT_BASE + i);
                }
                v
            }
            SettingsCategory::Apps => vec![
                IDC_APPS_SORT_COMBO,
                IDC_APPS_MODIFY,
                IDC_APPS_UNINSTALL,
                IDC_APPS_OPTIONAL_FEATURES,
            ],
            SettingsCategory::Accounts => vec![
                IDC_ACCT_SIGNIN_MSA,
                IDC_ACCT_HELLO_PIN,
                IDC_ACCT_DYNAMIC_LOCK,
                IDC_ACCT_SYNC_SETTINGS,
            ],
            SettingsCategory::UpdateSecurity => vec![
                IDC_UPD_CHECK_NOW,
                IDC_UPD_PAUSE_7DAYS,
                IDC_UPD_DEFENDER_REALTIME,
                IDC_UPD_DEFENDER_CLOUD,
                IDC_UPD_DEFENDER_TAMPER,
            ],
        }
    }

    /// Hit-tests `(x, y)` against the current Fluent layout.
    pub fn hit_test(&self, width: u32, height: u32, x: i32, y: i32) -> Option<HitTarget> {
        let layout = self.layout(width, height);
        for item in layout.items.iter().rev() {
            if item.rect.contains(x, y) {
                return Some(item.target);
            }
        }
        None
    }

    /// Updates hover state for Fluent Reveal highlight.
    pub fn on_mouse_move(&mut self, width: u32, height: u32, x: i32, y: i32) -> Option<HitTarget> {
        let hit = self.hit_test(width, height, x, y);
        self.hovered_target = hit;
        hit
    }

    /// Records mouse press target.
    pub fn on_mouse_down(&mut self, width: u32, height: u32, x: i32, y: i32) -> Option<HitTarget> {
        let hit = self.hit_test(width, height, x, y);
        self.pressed_target = hit;
        if hit != Some(HitTarget::SearchBox) {
            self.search_focused = false;
        }
        hit
    }

    /// Completes click interaction if release matches pressed target.
    pub fn on_mouse_up(&mut self, width: u32, height: u32, x: i32, y: i32) -> Option<HitTarget> {
        let hit = self.hit_test(width, height, x, y);
        let pressed = self.pressed_target.take();
        if hit.is_some() && hit == pressed {
            match hit.unwrap() {
                HitTarget::BackButton => {
                    self.go_back();
                }
                HitTarget::HomeButton => {
                    self.go_home();
                }
                HitTarget::SearchBox => {
                    self.search_focused = true;
                }
                HitTarget::CategoryTile(cat) => {
                    self.open_category(cat);
                }
                HitTarget::SubPageItem(sub) => {
                    self.select_subpage(sub);
                }
                HitTarget::Control(cid) => {
                    self.handle_command(cid);
                }
            }
        }
        hit
    }

    /// Returns the `RecompDialogSpec` corresponding to the active view.
    pub fn active_dialog_spec(&self) -> &'static RecompDialogSpec {
        match self.current_view {
            SettingsView::Home => &DIALOG_SETTINGS_HOME,
            SettingsView::Category(cat) => cat.dialog_spec(),
        }
    }

    /// Instantiates a live [`RecompDialogTree`] for the active view and syncs live state.
    pub fn build_dialog_tree(&self, base_hwnd: u32) -> RecompDialogTree {
        let mut tree = RecompDialogTree::from_spec(
            self.active_dialog_spec(),
            base_hwnd,
            DialogBaseUnits::SEGOE_UI_9,
        );
        match self.current_view {
            SettingsView::Home => {
                if !self.search_query.is_empty() {
                    tree.set_dlg_item_text(IDC_SEARCH_EDIT, self.search_query.clone());
                }
                tree.set_dlg_item_text(IDC_STATUS_LABEL, self.status_message.clone());
            }
            SettingsView::Category(SettingsCategory::System) => {
                tree.set_dlg_item_text(
                    IDC_HEADER_TITLE,
                    format!("System - {}", self.active_subpage.title()),
                );
                tree.set_dlg_item_text(IDC_SYS_BRIGHTNESS_BAR, format!("{}%", self.brightness_pct));
                tree.set_dlg_item_text(IDC_SYS_SCALE_COMBO, DISPLAY_SCALES[self.scale_index]);
                tree.set_dlg_item_text(
                    IDC_SYS_RESOLUTION_COMBO,
                    DISPLAY_RESOLUTIONS[self.resolution_index],
                );
                let sleep_min = SLEEP_TIMEOUTS_MIN[self.sleep_index];
                let sleep_lbl = if sleep_min == 0 {
                    "Sleep after: Never".to_string()
                } else {
                    format!("Sleep after: {} min", sleep_min)
                };
                tree.set_dlg_item_text(IDC_SYS_SLEEP_CYCLE, sleep_lbl);
                set_checked(&mut tree, IDC_SYS_NIGHT_LIGHT, self.night_light);
                set_checked(&mut tree, IDC_SYS_FOCUS_ASSIST, self.focus_assist);
            }
            SettingsView::Category(SettingsCategory::Devices) => {
                set_checked(&mut tree, IDC_DEV_BLUETOOTH_TOGGLE, self.bluetooth_enabled);
                let names: Vec<&str> = self.paired_devices.iter().map(|d| d.name.as_str()).collect();
                tree.set_dlg_item_text(IDC_DEV_LIST, names.join(", "));
                tree.set_dlg_item_text(
                    IDC_DEV_MOUSE_PRIMARY,
                    if self.mouse_left_primary {
                        "Primary button: Left"
                    } else {
                        "Primary button: Right"
                    },
                );
                tree.set_dlg_item_text(
                    IDC_DEV_MOUSE_SPEED_UP,
                    format!("Cursor speed: {}", self.mouse_speed),
                );
            }
            SettingsView::Category(SettingsCategory::Network) => {
                let banner = if self.airplane_mode {
                    "Airplane mode is turned on".to_string()
                } else if self.wifi_enabled {
                    format!("Connected to {} ({})", self.connected_ssid, self.ip_address)
                } else {
                    "Not connected".to_string()
                };
                tree.set_dlg_item_text(IDC_NET_STATUS_BANNER, banner);
                set_checked(&mut tree, IDC_NET_WIFI_TOGGLE, self.wifi_enabled);
                set_checked(&mut tree, IDC_NET_AIRPLANE_TOGGLE, self.airplane_mode);
                set_checked(&mut tree, IDC_NET_METERED_TOGGLE, self.metered_connection);
                set_checked(&mut tree, IDC_NET_VPN_TOGGLE, self.vpn_connected);
                set_checked(&mut tree, IDC_NET_PROXY_TOGGLE, self.manual_proxy);
            }
            SettingsView::Category(SettingsCategory::Personalization) => {
                tree.set_dlg_item_text(IDC_PERS_BACKGROUND_COMBO, self.background_mode.label());
                set_checked(&mut tree, IDC_PERS_DARK_MODE, self.dark_mode);
                set_checked(&mut tree, IDC_PERS_TRANSPARENCY, self.transparency_effects);
                set_checked(&mut tree, IDC_PERS_ACCENT_TITLEBAR, self.accent_on_titlebars);
                set_checked(&mut tree, IDC_PERS_LOCK_TASKBAR, self.lock_taskbar);
            }
            SettingsView::Category(SettingsCategory::Apps) => {
                tree.set_dlg_item_text(IDC_APPS_SORT_COMBO, self.app_sort.label());
                let app_list: Vec<&str> = self
                    .visible_apps()
                    .into_iter()
                    .map(|(_, a)| a.name.as_str())
                    .collect();
                tree.set_dlg_item_text(IDC_APPS_LIST, app_list.join(", "));
            }
            SettingsView::Category(SettingsCategory::Accounts) => {
                tree.set_dlg_item_text(IDC_ACCT_DISPLAY_NAME, self.user_name.clone());
                let role = if self.signed_in_msa {
                    format!("Microsoft account ({}) | {}", self.account_email, self.profile_path)
                } else if self.is_admin {
                    format!("Local Account, Administrator | {}", self.profile_path)
                } else {
                    format!("Local Account, Standard User | {}", self.profile_path)
                };
                tree.set_dlg_item_text(IDC_ACCT_ROLE_LABEL, role);
                set_checked(&mut tree, IDC_ACCT_HELLO_PIN, self.windows_hello_pin);
                set_checked(&mut tree, IDC_ACCT_DYNAMIC_LOCK, self.dynamic_lock);
                set_checked(&mut tree, IDC_ACCT_SYNC_SETTINGS, self.sync_settings);
            }
            SettingsView::Category(SettingsCategory::UpdateSecurity) => {
                tree.set_dlg_item_text(IDC_UPD_STATUS_TEXT, self.update_state.status_text());
                tree.set_dlg_item_text(
                    IDC_UPD_LAST_CHECKED,
                    format!("Last checked: {}", self.last_checked),
                );
                tree.set_dlg_item_text(
                    IDC_UPD_PROGRESS,
                    format!("{}%", self.update_state.progress_pct()),
                );
                set_checked(&mut tree, IDC_UPD_DEFENDER_REALTIME, self.defender_realtime);
                set_checked(&mut tree, IDC_UPD_DEFENDER_CLOUD, self.defender_cloud);
                set_checked(&mut tree, IDC_UPD_DEFENDER_TAMPER, self.defender_tamper);
            }
        }
        tree
    }

    /// Renders the active view via [`RecompDialogTree::render_rgba32`].
    pub fn render_dialog_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let tree = self.build_dialog_tree(0x0010_0000);
        let bg = if self.dark_mode {
            [0x1F, 0x1F, 0x1F, 0xFF]
        } else {
            ThemeEra::Win10Fluent.palette().window_bg
        };
        tree.render_rgba32(width, height, bg)
    }

    /// Renders the full Windows 10 Fluent Design UI into a straight-alpha RGBA32 buffer using
    /// `uxtheme` (`ThemeEra::Win10Fluent`) primitives and TrueType text rendering.
    pub fn render_fluent_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let accent = self.accent_color();
        let (bg, sidebar_bg, tile_hover_bg, fg, sub_fg, border_col) = if self.dark_mode {
            (
                [0x1F, 0x1F, 0x1F, 0xFF],
                [0x2B, 0x2B, 0x2B, 0xFF],
                [0x33, 0x33, 0x33, 0xFF],
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0xB4, 0xB4, 0xB4, 0xFF],
                [0x48, 0x48, 0x48, 0xFF],
            )
        } else {
            (
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0xF2, 0xF2, 0xF2, 0xFF],
                [0xE6, 0xE6, 0xE6, 0xFF],
                [0x00, 0x00, 0x00, 0xFF],
                [0x66, 0x66, 0x66, 0xFF],
                [0xCC, 0xCC, 0xCC, 0xFF],
            )
        };

        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        let layout = self.layout(width, height);

        // Title bar / header strip
        let header_bg = if self.accent_on_titlebars {
            accent
        } else if self.dark_mode {
            [0x17, 0x17, 0x17, 0xFF]
        } else {
            [0xF2, 0xF2, 0xF2, 0xFF]
        };
        let header_fg = if self.accent_on_titlebars {
            [0xFF, 0xFF, 0xFF, 0xFF]
        } else {
            fg
        };
        fill_rect(&mut buf, w, h, layout.header_rect, header_bg);
        draw_text_rgba32(
            &mut buf,
            w,
            if self.back_stack.is_empty() { 16 } else { 52 },
            16,
            "Settings",
            header_fg,
            TextStyle::regular(13.0),
            width as i32 - 16,
        );

        // Back button if history is non-empty
        if !self.back_stack.is_empty() {
            let st = self.control_state_for(HitTarget::BackButton);
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win10Fluent,
                ThemePart::Button,
                st,
                to_theme_rect(layout.back_button_rect),
                Some("<-"),
                0,
            );
        }

        match self.current_view {
            SettingsView::Home => {
                // Centered "Windows Settings" heading
                let title = "Windows Settings";
                let title_style = TextStyle::bold(24.0);
                let tw = measure_text_px(title, title_style);
                let tx = ((width as i32 - tw) / 2).max(16);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tx,
                    HEADER_HEIGHT + 14,
                    title,
                    fg,
                    title_style,
                    width as i32 - 16,
                );

                // Search box rendered with uxtheme Win10Fluent Edit
                let search_text = if self.search_query.is_empty() {
                    "Find a setting"
                } else {
                    self.search_query.as_str()
                };
                let search_state = if self.search_focused {
                    ControlState::Defaulted
                } else {
                    self.control_state_for(HitTarget::SearchBox)
                };
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    ThemeEra::Win10Fluent,
                    ThemePart::Edit,
                    search_state,
                    to_theme_rect(layout.search_rect),
                    Some(search_text),
                    0,
                );

                // Category tiles in Fluent Home grid
                for item in &layout.items {
                    if let HitTarget::CategoryTile(cat) = item.target {
                        let r = item.rect;
                        let hovered = self.hovered_target == Some(item.target);
                        let pressed = self.pressed_target == Some(item.target);
                        if pressed {
                            fill_rect(&mut buf, w, h, r, border_col);
                        } else if hovered {
                            fill_rect(&mut buf, w, h, r, tile_hover_bg);
                            draw_rect_outline(&mut buf, w, h, r, accent);
                        }
                        // Accent icon glyph square on left of tile
                        let icon_rect = PxRect {
                            x: r.x + 14,
                            y: r.y + 18,
                            w: 28,
                            h: 28,
                        };
                        draw_rect_outline(&mut buf, w, h, icon_rect, accent);
                        let inner_icon = PxRect {
                            x: icon_rect.x + 6,
                            y: icon_rect.y + 6,
                            w: 16,
                            h: 16,
                        };
                        fill_rect(&mut buf, w, h, inner_icon, accent);

                        draw_theme_text_rgba32(
                            &mut buf,
                            w,
                            ThemeEra::Win10Fluent,
                            ControlState::Normal,
                            r.x + 54,
                            r.y + 16,
                            cat.title(),
                            Some(fg),
                            r.x + r.w - 8,
                        );
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 54,
                            r.y + 38,
                            cat.subtitle(),
                            sub_fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 8,
                        );
                    }
                }
            }
            SettingsView::Category(cat) => {
                // Left Fluent acrylic navigation pane
                if let Some(sb) = layout.sidebar_rect {
                    fill_rect(&mut buf, w, h, sb, sidebar_bg);
                    draw_rect_outline(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: sb.x + sb.w - 1,
                            y: sb.y,
                            w: 1,
                            h: sb.h,
                        },
                        border_col,
                    );
                }

                // Home button + sidebar search + subpage items
                for item in &layout.items {
                    match item.target {
                        HitTarget::HomeButton => {
                            let st = self.control_state_for(HitTarget::HomeButton);
                            draw_theme_background_rgba32(
                                &mut buf,
                                w,
                                h,
                                ThemeEra::Win10Fluent,
                                ThemePart::Button,
                                st,
                                to_theme_rect(item.rect),
                                Some("Home"),
                                0,
                            );
                        }
                        HitTarget::SearchBox => {
                            let label = if self.search_query.is_empty() {
                                "Find a setting"
                            } else {
                                self.search_query.as_str()
                            };
                            draw_theme_background_rgba32(
                                &mut buf,
                                w,
                                h,
                                ThemeEra::Win10Fluent,
                                ThemePart::Edit,
                                self.control_state_for(HitTarget::SearchBox),
                                to_theme_rect(item.rect),
                                Some(label),
                                0,
                            );
                        }
                        HitTarget::SubPageItem(sub) => {
                            let active = sub == self.active_subpage;
                            let hovered = self.hovered_target == Some(item.target);
                            if active || hovered {
                                fill_rect(&mut buf, w, h, item.rect, tile_hover_bg);
                            }
                            if active {
                                let bar = PxRect {
                                    x: item.rect.x + 2,
                                    y: item.rect.y + 8,
                                    w: 4,
                                    h: (item.rect.h - 16).max(8),
                                };
                                fill_rounded_rect(&mut buf, w, h, bar, accent, 2);
                            }
                            draw_text_rgba32(
                                &mut buf,
                                w,
                                item.rect.x + 18,
                                item.rect.y + 11,
                                sub.title(),
                                fg,
                                if active {
                                    TextStyle::bold(12.0)
                                } else {
                                    TextStyle::regular(12.0)
                                },
                                item.rect.x + item.rect.w - 8,
                            );
                        }
                        HitTarget::Control(cid) => {
                            self.render_category_control(&mut buf, w, h, cid, item.rect, accent);
                        }
                        HitTarget::BackButton | HitTarget::CategoryTile(_) => {}
                    }
                }

                // Content header
                draw_text_rgba32(
                    &mut buf,
                    w,
                    layout.content_rect.x,
                    layout.content_rect.y,
                    self.active_subpage.title(),
                    fg,
                    TextStyle::bold(22.0),
                    layout.content_rect.x + layout.content_rect.w,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    layout.content_rect.x,
                    layout.content_rect.y + 28,
                    cat.title(),
                    sub_fg,
                    TextStyle::regular(12.0),
                    layout.content_rect.x + layout.content_rect.w,
                );

                // Progress bar / profile summary in content footer
                if cat == SettingsCategory::System {
                    let bar = PxRect {
                        x: layout.content_rect.x,
                        y: (layout.content_rect.y + layout.content_rect.h - 32)
                            .max(layout.content_rect.y + 40),
                        w: 260.min(layout.content_rect.w),
                        h: 16,
                    };
                    if self.active_subpage == SettingsSubPage::Sound {
                        let vol = if self.sound_muted { 0 } else { self.sound_volume_pct };
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win10Fluent,
                            ThemePart::ProgressBar,
                            ControlState::Normal,
                            to_theme_rect(bar),
                            Some("Master volume"),
                            vol,
                        );
                    } else if self.active_subpage == SettingsSubPage::About {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            bar.x,
                            bar.y,
                            &format!(
                                "Registered owner: {} ({})",
                                self.user_name, self.profile_path
                            ),
                            fg,
                            TextStyle::regular(12.0),
                            layout.content_rect.x + layout.content_rect.w,
                        );
                    } else {
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win10Fluent,
                            ThemePart::ProgressBar,
                            ControlState::Normal,
                            to_theme_rect(bar),
                            Some("Brightness"),
                            self.brightness_pct,
                        );
                    }
                } else if cat == SettingsCategory::Accounts {
                    let info_y = (layout.content_rect.y + layout.content_rect.h - 36)
                        .max(layout.content_rect.y + 40);
                    let role_str = if self.signed_in_msa {
                        format!(
                            "{} | Microsoft account ({}) | {}",
                            self.user_name, self.account_email, self.profile_path
                        )
                    } else {
                        format!(
                            "{} | Local Account, Administrator | {}",
                            self.user_name, self.profile_path
                        )
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        layout.content_rect.x,
                        info_y,
                        &role_str,
                        fg,
                        TextStyle::bold(12.0),
                        layout.content_rect.x + layout.content_rect.w,
                    );
                } else if cat == SettingsCategory::UpdateSecurity {
                    let bar = PxRect {
                        x: layout.content_rect.x,
                        y: (layout.content_rect.y + layout.content_rect.h - 32)
                            .max(layout.content_rect.y + 40),
                        w: 280.min(layout.content_rect.w),
                        h: 16,
                    };
                    draw_theme_background_rgba32(
                        &mut buf,
                        w,
                        h,
                        ThemeEra::Win10Fluent,
                        ThemePart::ProgressBar,
                        ControlState::Normal,
                        to_theme_rect(bar),
                        Some(&self.update_state.status_text()),
                        self.update_state.progress_pct(),
                    );
                }
            }
        }

        // Bottom status bar text
        draw_text_rgba32(
            &mut buf,
            w,
            16,
            (height as i32 - 20).max(0),
            &self.status_message,
            sub_fg,
            TextStyle::regular(11.0),
            width as i32 - 16,
        );

        buf
    }

    fn control_state_for(&self, target: HitTarget) -> ControlState {
        if self.pressed_target == Some(target) {
            ControlState::Pressed
        } else if self.hovered_target == Some(target) {
            ControlState::Hot
        } else {
            ControlState::Normal
        }
    }

    fn render_category_control(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        cid: u32,
        rect: PxRect,
        accent: [u8; 4],
    ) {
        if (IDC_PERS_ACCENT_BASE..IDC_PERS_ACCENT_BASE + FLUENT_ACCENT_SWATCHES.len() as u32)
            .contains(&cid)
        {
            let idx = (cid - IDC_PERS_ACCENT_BASE) as usize;
            let swatch = FLUENT_ACCENT_SWATCHES[idx];
            fill_rect(buf, w, h, rect, swatch.rgba);
            if idx == self.accent_color_index {
                draw_rect_outline(buf, w, h, rect, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
            return;
        }

        let (part, checked, label) = self.control_visual_meta(cid);
        if part == ThemePart::CheckBox {
            let hovered = self.hovered_target == Some(HitTarget::Control(cid));
            let row_bg = if self.dark_mode {
                if hovered {
                    [0x2F, 0x2F, 0x2F, 0xFF]
                } else {
                    [0x26, 0x26, 0x26, 0xFF]
                }
            } else if hovered {
                [0xEC, 0xEC, 0xEC, 0xFF]
            } else {
                [0xF6, 0xF6, 0xF6, 0xFF]
            };
            let fg = if self.dark_mode {
                [0xF3, 0xF3, 0xF3, 0xFF]
            } else {
                [0x1A, 0x1A, 0x1A, 0xFF]
            };
            let border = if self.dark_mode {
                [0x50, 0x50, 0x50, 0xFF]
            } else {
                [0x7A, 0x7A, 0x7A, 0xFF]
            };
            fill_rounded_rect(buf, w, h, rect, row_bg, 4);
            let switch_w = 40;
            let switch_h = 20;
            let switch_rect = PxRect {
                x: rect.x + rect.w - switch_w - 38,
                y: rect.y + ((rect.h - switch_h) / 2).max(2),
                w: switch_w,
                h: switch_h,
            };
            draw_text_rgba32(
                buf,
                w,
                rect.x + 10,
                rect.y + ((rect.h - 14) / 2).max(2),
                &label,
                fg,
                TextStyle::regular(12.0),
                switch_rect.x - 8,
            );
            draw_fluent_toggle_switch(buf, w, h, switch_rect, checked, accent, border, self.dark_mode);
            draw_text_rgba32(
                buf,
                w,
                switch_rect.x + switch_rect.w + 8,
                rect.y + ((rect.h - 12) / 2).max(2),
                if checked { "On" } else { "Off" },
                fg,
                TextStyle::regular(11.0),
                rect.x + rect.w - 4,
            );
            return;
        }
        let state = if checked {
            ControlState::Checked
        } else {
            self.control_state_for(HitTarget::Control(cid))
        };
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win10Fluent,
            part,
            state,
            to_theme_rect(rect),
            Some(&label),
            0,
        );
    }

    fn control_visual_meta(&self, cid: u32) -> (ThemePart, bool, String) {
        match cid {
            IDC_SYS_NIGHT_LIGHT => (ThemePart::CheckBox, self.night_light, "Night light".into()),
            IDC_SYS_BRIGHTNESS_DOWN => (
                ThemePart::Button,
                false,
                format!("Brightness - ({}%)", self.brightness_pct),
            ),
            IDC_SYS_BRIGHTNESS_UP => (
                ThemePart::Button,
                false,
                format!("Brightness + ({}%)", self.brightness_pct),
            ),
            IDC_SYS_SCALE_COMBO => (
                ThemePart::ComboBox,
                false,
                DISPLAY_SCALES[self.scale_index].into(),
            ),
            IDC_SYS_RESOLUTION_COMBO => (
                ThemePart::ComboBox,
                false,
                DISPLAY_RESOLUTIONS[self.resolution_index].into(),
            ),
            IDC_SYS_FOCUS_ASSIST => (
                ThemePart::CheckBox,
                self.focus_assist,
                "Focus assist (Priority only)".into(),
            ),
            IDC_SYS_SLEEP_CYCLE => {
                let m = SLEEP_TIMEOUTS_MIN[self.sleep_index];
                let lbl = if m == 0 {
                    "Sleep after: Never".into()
                } else {
                    format!("Sleep after: {} min", m)
                };
                (ThemePart::Button, false, lbl)
            }
            IDC_SYS_SOUND_MUTE => (ThemePart::CheckBox, self.sound_muted, "Mute audio".into()),
            IDC_SYS_SOUND_VOL_DOWN => (
                ThemePart::Button,
                false,
                format!("Volume - ({}%)", self.sound_volume_pct),
            ),
            IDC_SYS_SOUND_VOL_UP => (
                ThemePart::Button,
                false,
                format!("Volume + ({}%)", self.sound_volume_pct),
            ),
            IDC_DEV_BLUETOOTH_TOGGLE => (
                ThemePart::CheckBox,
                self.bluetooth_enabled,
                "Bluetooth".into(),
            ),
            IDC_DEV_ADD_BLUETOOTH => (
                ThemePart::Button,
                false,
                "Add Bluetooth or other device".into(),
            ),
            IDC_DEV_REMOVE_SELECTED => (ThemePart::Button, false, "Remove device".into()),
            IDC_DEV_MOUSE_PRIMARY => (
                ThemePart::Button,
                false,
                if self.mouse_left_primary {
                    "Primary button: Left".into()
                } else {
                    "Primary button: Right".into()
                },
            ),
            IDC_DEV_MOUSE_SPEED_UP => (
                ThemePart::Button,
                false,
                format!("Cursor speed: {}", self.mouse_speed),
            ),
            IDC_NET_WIFI_TOGGLE => (ThemePart::CheckBox, self.wifi_enabled, "Wi-Fi".into()),
            IDC_NET_AIRPLANE_TOGGLE => (
                ThemePart::CheckBox,
                self.airplane_mode,
                "Airplane mode".into(),
            ),
            IDC_NET_METERED_TOGGLE => (
                ThemePart::CheckBox,
                self.metered_connection,
                "Set as metered connection".into(),
            ),
            IDC_NET_VPN_TOGGLE => (
                ThemePart::CheckBox,
                self.vpn_connected,
                "VPN connection".into(),
            ),
            IDC_NET_PROXY_TOGGLE => (
                ThemePart::CheckBox,
                self.manual_proxy,
                "Use a proxy server".into(),
            ),
            IDC_NET_TROUBLESHOOT => (ThemePart::Button, false, "Network troubleshooter".into()),
            IDC_PERS_BACKGROUND_COMBO => (
                ThemePart::ComboBox,
                false,
                self.background_mode.label().into(),
            ),
            IDC_PERS_DARK_MODE => (ThemePart::CheckBox, self.dark_mode, "Dark app mode".into()),
            IDC_PERS_TRANSPARENCY => (
                ThemePart::CheckBox,
                self.transparency_effects,
                "Transparency effects".into(),
            ),
            IDC_PERS_ACCENT_TITLEBAR => (
                ThemePart::CheckBox,
                self.accent_on_titlebars,
                "Show accent color on title bars".into(),
            ),
            IDC_PERS_LOCK_TASKBAR => (
                ThemePart::CheckBox,
                self.lock_taskbar,
                "Lock the taskbar".into(),
            ),
            IDC_APPS_SORT_COMBO => (ThemePart::ComboBox, false, self.app_sort.label().into()),
            IDC_APPS_MODIFY => (ThemePart::Button, false, "Modify".into()),
            IDC_APPS_UNINSTALL => (ThemePart::Button, false, "Uninstall".into()),
            IDC_APPS_OPTIONAL_FEATURES => (ThemePart::Button, false, "Optional features".into()),
            IDC_ACCT_SIGNIN_MSA => (
                ThemePart::Button,
                false,
                if self.signed_in_msa {
                    "Sign in with a local account instead".into()
                } else {
                    "Sign in with a Microsoft account instead".into()
                },
            ),
            IDC_ACCT_HELLO_PIN => (
                ThemePart::CheckBox,
                self.windows_hello_pin,
                "Windows Hello PIN".into(),
            ),
            IDC_ACCT_DYNAMIC_LOCK => (
                ThemePart::CheckBox,
                self.dynamic_lock,
                "Dynamic lock".into(),
            ),
            IDC_ACCT_SYNC_SETTINGS => (
                ThemePart::CheckBox,
                self.sync_settings,
                "Sync your settings".into(),
            ),
            IDC_UPD_CHECK_NOW => (ThemePart::Button, false, "Check for updates".into()),
            IDC_UPD_PAUSE_7DAYS => (
                ThemePart::Button,
                false,
                if self.updates_paused {
                    "Resume updates".into()
                } else {
                    "Pause updates for 7 days".into()
                },
            ),
            IDC_UPD_DEFENDER_REALTIME => (
                ThemePart::CheckBox,
                self.defender_realtime,
                "Real-time protection".into(),
            ),
            IDC_UPD_DEFENDER_CLOUD => (
                ThemePart::CheckBox,
                self.defender_cloud,
                "Cloud-delivered protection".into(),
            ),
            IDC_UPD_DEFENDER_TAMPER => (
                ThemePart::CheckBox,
                self.defender_tamper,
                "Tamper Protection".into(),
            ),
            _ => (ThemePart::Button, false, "Setting".into()),
        }
    }
}

fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

const fn to_theme_rect(r: PxRect) -> ThemeRect {
    ThemeRect::new(r.x, r.y, r.w, r.h)
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn fill_rounded_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4], radius: i32) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let r2 = rad * rad;
    for py in y0..y1 {
        let dy_top = (r.y + rad - py).max(0);
        let dy_bot = (py - (r.y + r.h - 1 - rad)).max(0);
        let dy = dy_top.max(dy_bot);
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            if dy > 0 {
                let dx_left = (r.x + rad - px).max(0);
                let dx_right = (px - (r.x + r.w - 1 - rad)).max(0);
                let dx = dx_left.max(dx_right);
                if dx * dx + dy * dy > r2 {
                    continue;
                }
            }
            let i = row + (px as usize) * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn fill_circle(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, radius: i32, col: [u8; 4]) {
    if radius <= 0 {
        return;
    }
    let r2 = radius * radius;
    let y0 = (cy - radius).max(0);
    let y1 = (cy + radius + 1).min(h as i32);
    let x0 = (cx - radius).max(0);
    let x1 = (cx + radius + 1).min(w as i32);
    for py in y0..y1 {
        let dy = py - cy;
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            let dx = px - cx;
            if dx * dx + dy * dy <= r2 {
                let i = row + (px as usize) * 4;
                buf[i..i + 4].copy_from_slice(&col);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_fluent_toggle_switch(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: PxRect,
    on: bool,
    accent: [u8; 4],
    border: [u8; 4],
    dark: bool,
) {
    let radius = rect.h / 2;
    if on {
        fill_rounded_rect(buf, w, h, rect, accent, radius);
    } else {
        fill_rounded_rect(buf, w, h, rect, border, radius);
        let inner = PxRect {
            x: rect.x + 1,
            y: rect.y + 1,
            w: (rect.w - 2).max(1),
            h: (rect.h - 2).max(1),
        };
        let track_off = if dark {
            [0x2B, 0x2B, 0x2B, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        fill_rounded_rect(buf, w, h, inner, track_off, (radius - 1).max(0));
    }
    let knob_cx = if on {
        rect.x + rect.w - radius
    } else {
        rect.x + radius
    };
    let knob_cy = rect.y + radius;
    let knob_col = if on {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else if dark {
        [0xD0, 0xD0, 0xD0, 0xFF]
    } else {
        [0x33, 0x33, 0x33, 0xFF]
    };
    fill_circle(buf, w, h, knob_cx, knob_cy, (radius - 4).max(4), knob_col);
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: 1,
        },
        col,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        col,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y,
            w: 1,
            h: r.h,
        },
        col,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        col,
    );
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_dialogs_and_menus_are_complete() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 8);
        assert_eq!(SettingsCategory::ALL.len(), 7);
        assert_eq!(MENU_SETTINGS_NAVIGATION.len(), 4);
        assert_eq!(MENU_APP_ITEM_CONTEXT.len(), 5);
        assert_eq!(ACCELERATORS.len(), 5);

        for spec in ALL_DIALOG_SPECS {
            assert!(!spec.controls.is_empty());
            assert_eq!(spec.font_name, "Segoe UI");
            assert_eq!(spec.font_size, 9);
            let tree = RecompDialogTree::from_spec(spec, 0x2000, DialogBaseUnits::SEGOE_UI_9);
            assert_eq!(tree.children.len(), spec.controls.len());
            assert!(tree.client_size.w > 0 && tree.client_size.h > 0);
        }
    }

    #[test]
    fn navigation_history_and_uri_deep_linking() {
        let mut app = SettingsWin10Recomp::new();
        assert_eq!(app.current_view, SettingsView::Home);
        assert!(!app.go_back());

        assert!(app.navigate_uri("ms-settings:network-wifi"));
        assert_eq!(
            app.current_view,
            SettingsView::Category(SettingsCategory::Network)
        );
        assert_eq!(app.active_subpage, SettingsSubPage::Wifi);

        assert!(app.navigate_uri("ms-settings:colors"));
        assert_eq!(
            app.current_view,
            SettingsView::Category(SettingsCategory::Personalization)
        );
        assert_eq!(app.active_subpage, SettingsSubPage::Colors);

        assert!(app.go_back());
        assert_eq!(app.active_subpage, SettingsSubPage::Wifi);

        assert!(app.go_back());
        assert_eq!(app.current_view, SettingsView::Home);

        assert!(app.go_forward());
        assert_eq!(
            app.current_view,
            SettingsView::Category(SettingsCategory::Network)
        );

        assert!(!app.navigate_uri("ms-settings:nonexistent-page"));
    }

    #[test]
    fn search_query_finds_categories_and_subpages() {
        let mut app = SettingsWin10Recomp::new();
        assert!(app.search_results().is_empty());

        app.set_search_query("wi-fi");
        let res = app.search_results();
        assert!(!res.is_empty());
        assert!(res.iter().any(|r| r.subpage == SettingsSubPage::Wifi));

        app.set_search_query("bluetooth");
        let bt = app.search_results();
        assert!(bt.iter().any(|r| r.category == SettingsCategory::Devices));

        assert!(app.handle_key(VK_ESCAPE, false, false));
        assert!(app.search_query.is_empty());
    }

    #[test]
    fn system_and_devices_state_transitions() {
        let mut app = SettingsWin10Recomp::new();
        app.open_category(SettingsCategory::System);
        assert!(!app.night_light);
        assert!(app.handle_command(IDC_SYS_NIGHT_LIGHT));
        assert!(app.night_light);

        let before = app.brightness_pct;
        assert!(app.handle_command(IDC_SYS_BRIGHTNESS_DOWN));
        assert_eq!(app.brightness_pct, before - 10);
        assert!(app.handle_command(IDC_SYS_BRIGHTNESS_UP));
        assert_eq!(app.brightness_pct, before);

        assert!(app.handle_command(IDC_SYS_SCALE_COMBO));
        assert_eq!(app.scale_index, 1);
        assert!(app.handle_command(IDC_SYS_RESOLUTION_COMBO));
        assert_eq!(app.resolution_index, 1);

        app.open_category(SettingsCategory::Devices);
        let initial_count = app.paired_devices.len();
        assert!(app.handle_command(IDC_DEV_ADD_BLUETOOTH));
        assert_eq!(app.paired_devices.len(), initial_count + 1);
        assert!(app.handle_command(IDC_DEV_REMOVE_SELECTED));
        assert_eq!(app.paired_devices.len(), initial_count);
        assert!(app.handle_command(IDC_DEV_BLUETOOTH_TOGGLE));
        assert!(!app.bluetooth_enabled);
    }

    #[test]
    fn network_airplane_mode_and_personalization_transitions() {
        let mut app = SettingsWin10Recomp::new();
        app.open_category(SettingsCategory::Network);
        assert!(app.wifi_enabled);
        assert!(app.handle_command(IDC_NET_VPN_TOGGLE));
        assert!(app.vpn_connected);

        // Enabling airplane mode turns off Wi-Fi, Bluetooth, and VPN.
        assert!(app.handle_command(IDC_NET_AIRPLANE_TOGGLE));
        assert!(app.airplane_mode);
        assert!(!app.wifi_enabled);
        assert!(!app.vpn_connected);

        // Turning off airplane mode restores Wi-Fi.
        assert!(app.handle_command(IDC_NET_AIRPLANE_TOGGLE));
        assert!(!app.airplane_mode);
        assert!(app.wifi_enabled);

        app.open_category(SettingsCategory::Personalization);
        assert!(!app.dark_mode);
        assert!(app.handle_command(IDC_PERS_DARK_MODE));
        assert!(app.dark_mode);
        assert!(app.handle_command(IDC_PERS_ACCENT_BASE + 2));
        assert_eq!(app.accent_color_index, 2);
        assert_eq!(app.accent_color(), FLUENT_ACCENT_SWATCHES[2].rgba);
        assert!(app.handle_command(IDC_PERS_BACKGROUND_COMBO));
        assert_eq!(app.background_mode, BackgroundMode::SolidColor);
    }

    #[test]
    fn apps_accounts_and_windows_update_state_machines() {
        let mut app = SettingsWin10Recomp::new();
        app.open_category(SettingsCategory::Apps);
        let count_before = app.installed_apps.len();

        // System component (index 0: Microsoft Edge) cannot be uninstalled.
        app.selected_app = Some(0);
        assert!(app.handle_command(IDC_APPS_UNINSTALL));
        assert_eq!(app.installed_apps.len(), count_before);

        // User app (index 1: Windows Terminal) can be uninstalled.
        app.selected_app = Some(1);
        assert!(app.handle_command(IDC_APPS_UNINSTALL));
        assert_eq!(app.installed_apps.len(), count_before - 1);

        app.open_category(SettingsCategory::Accounts);
        assert!(!app.signed_in_msa);
        assert!(app.handle_command(IDC_ACCT_SIGNIN_MSA));
        assert!(app.signed_in_msa);
        assert!(app.handle_command(IDC_ACCT_DYNAMIC_LOCK));
        assert!(app.dynamic_lock);

        app.open_category(SettingsCategory::UpdateSecurity);
        assert_eq!(app.update_state, WindowsUpdateState::UpToDate);
        assert!(app.handle_command(IDC_UPD_CHECK_NOW));
        assert_eq!(app.update_state, WindowsUpdateState::Checking);
        app.tick_update(40);
        assert_eq!(app.update_state, WindowsUpdateState::Downloading(40));
        app.tick_update(65);
        assert_eq!(app.update_state, WindowsUpdateState::PendingRestart);
        assert_eq!(app.update_state.progress_pct(), 100);
    }

    #[test]
    fn responsive_home_grid_layout_geometry_and_hit_testing() {
        let mut app = SettingsWin10Recomp::new();

        // Wide viewport fits multiple columns without overlapping tiles.
        let wide = app.layout(1024, 700);
        assert!(wide.home_columns >= 3);
        assert!(wide.sidebar_rect.is_none());
        let tile_items: Vec<&LayoutItem> = wide
            .items
            .iter()
            .filter(|i| matches!(i.target, HitTarget::CategoryTile(_)))
            .collect();
        assert_eq!(tile_items.len(), 7);
        for (i, a) in tile_items.iter().enumerate() {
            assert!(a.rect.x >= 0 && a.rect.y >= HEADER_HEIGHT);
            assert!(a.rect.x + a.rect.w <= 1024);
            for b in tile_items.iter().skip(i + 1) {
                let overlap_x = a.rect.x < b.rect.x + b.rect.w && b.rect.x < a.rect.x + a.rect.w;
                let overlap_y = a.rect.y < b.rect.y + b.rect.h && b.rect.y < a.rect.y + a.rect.h;
                assert!(!(overlap_x && overlap_y), "home grid tiles must not overlap");
            }
        }

        // Narrow viewport collapses to fewer columns.
        let narrow = app.layout(360, 700);
        assert_eq!(narrow.home_columns, 1);

        // Clicking the Personalization tile opens Personalization.
        let pers_tile = tile_items
            .iter()
            .find(|i| i.target == HitTarget::CategoryTile(SettingsCategory::Personalization))
            .unwrap();
        let cx = pers_tile.rect.x + pers_tile.rect.w / 2;
        let cy = pers_tile.rect.y + pers_tile.rect.h / 2;
        assert_eq!(
            app.on_mouse_move(1024, 700, cx, cy),
            Some(HitTarget::CategoryTile(SettingsCategory::Personalization))
        );
        app.on_mouse_down(1024, 700, cx, cy);
        app.on_mouse_up(1024, 700, cx, cy);
        assert_eq!(
            app.current_view,
            SettingsView::Category(SettingsCategory::Personalization)
        );

        // Category view has sidebar + subpages + Back button.
        let cat_layout = app.layout(1024, 700);
        assert!(cat_layout.sidebar_rect.is_some());
        let back = cat_layout.back_button_rect;
        app.on_mouse_down(1024, 700, back.x + 5, back.y + 5);
        app.on_mouse_up(1024, 700, back.x + 5, back.y + 5);
        assert_eq!(app.current_view, SettingsView::Home);
    }

    #[test]
    fn keyboard_accelerators_work() {
        let mut app = SettingsWin10Recomp::new();
        app.open_category(SettingsCategory::UpdateSecurity);
        assert!(app.handle_key(VK_F5, false, false));
        assert_eq!(app.update_state, WindowsUpdateState::Checking);

        assert!(app.handle_key(VK_LEFT, true, false));
        assert_eq!(app.current_view, SettingsView::Home);

        assert!(app.handle_key(VK_RIGHT, true, false));
        assert_eq!(
            app.current_view,
            SettingsView::Category(SettingsCategory::UpdateSecurity)
        );

        assert!(app.handle_key(VK_HOME, true, false));
        assert_eq!(app.current_view, SettingsView::Home);

        assert!(app.handle_key(VK_KEY_F, false, true));
        assert!(app.search_focused);
    }

    #[test]
    fn dialog_tree_sync_and_rgba32_rendering_across_themes() {
        let mut app = SettingsWin10Recomp::new();
        let home_light = app.render_fluent_rgba32(640, 480);
        assert_eq!(home_light.len(), 640 * 480 * 4);
        assert!(home_light.chunks_exact(4).any(|px| px != [0xFF, 0xFF, 0xFF, 0xFF]));

        // Switch to Dark mode and verify rendered output changes.
        app.handle_command(IDM_CMD_DARK_MODE);
        let home_dark = app.render_fluent_rgba32(640, 480);
        assert_eq!(home_dark.len(), 640 * 480 * 4);
        assert_ne!(home_light, home_dark);

        // Render every category page both via Fluent renderer and RecompDialogTree.
        for &cat in &SettingsCategory::ALL {
            app.open_category(cat);
            let tree = app.build_dialog_tree(0x1000);
            assert_eq!(tree.dialog_res_id, cat.dialog_spec().res_id);
            let dlg_buf = app.render_dialog_rgba32(520, 360);
            assert_eq!(dlg_buf.len(), 520 * 360 * 4);

            let fluent_buf = app.render_fluent_rgba32(800, 600);
            assert_eq!(fluent_buf.len(), 800 * 600 * 4);
            assert!(fluent_buf.chunks_exact(4).any(|px| px[3] == 0xFF));
        }
    }

    #[test]
    fn fluent_toggle_switch_click_updates_state_and_frame() {
        let mut app = SettingsWin10Recomp::new();
        app.open_category(SettingsCategory::System);
        let fb_before = app.render_fluent_rgba32(800, 600);
        let layout = app.layout(800, 600);
        let nl = layout
            .items
            .iter()
            .find(|i| i.target == HitTarget::Control(IDC_SYS_NIGHT_LIGHT))
            .expect("Night light toggle rect");
        assert!(!app.night_light);
        assert_eq!(
            app.on_mouse_down(800, 600, nl.rect.x + 12, nl.rect.y + 10),
            Some(HitTarget::Control(IDC_SYS_NIGHT_LIGHT))
        );
        app.on_mouse_up(800, 600, nl.rect.x + 12, nl.rect.y + 10);
        assert!(app.night_light);
        let fb_after = app.render_fluent_rgba32(800, 600);
        assert_ne!(fb_before, fb_after);
    }

    #[test]
    fn darcy_reed_identity_sound_controls_and_host_truetype_rendering() {
        use std::cell::RefCell;

        thread_local! {
            static DRAWN: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
            static MEASURED: RefCell<usize> = const { RefCell::new(0) };
        }

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAWN.with(|d| d.borrow_mut().push(text.to_string()));
            if x >= 0 && y >= 0 && stride_px > 0 {
                let idx = (y as usize * stride_px + x as usize) * 4;
                if idx + 3 < buf.len() {
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }

        fn mock_measure(text: &str, style: TextStyle) -> i32 {
            MEASURED.with(|m| *m.borrow_mut() += 1);
            (text.chars().count() as f32 * style.size_px * 0.55).round() as i32
        }

        let _guard = crate::ported::text_render::install_host_text_renderer(
            mock_draw,
            mock_measure,
        );

        let mut app = SettingsWin10Recomp::new();
        assert_eq!(app.user_name, "Darcy Reed");
        assert_eq!(app.profile_path, "C:\\Users\\user");

        // Render Home and verify host TrueType draw + measure are invoked.
        DRAWN.with(|d| d.borrow_mut().clear());
        MEASURED.with(|m| *m.borrow_mut() = 0);
        let home_fb = app.render_fluent_rgba32(800, 600);
        assert!(!DRAWN.with(|d| d.borrow().is_empty()));
        assert!(MEASURED.with(|m| *m.borrow()) > 0);

        // Render Accounts and verify Darcy Reed and C:\Users\user are rendered via host TrueType.
        DRAWN.with(|d| d.borrow_mut().clear());
        app.open_category(SettingsCategory::Accounts);
        let acct_fb = app.render_fluent_rgba32(800, 600);
        assert_ne!(home_fb, acct_fb);
        let acct_text = DRAWN.with(|d| d.borrow().clone());
        assert!(acct_text.iter().any(|s| s.contains("Darcy Reed")));
        assert!(acct_text.iter().any(|s| s.contains("C:\\Users\\user")));

        // Render System > About and verify Darcy Reed and C:\Users\user.
        DRAWN.with(|d| d.borrow_mut().clear());
        app.navigate_uri("ms-settings:about");
        let _ = app.render_fluent_rgba32(800, 600);
        let about_text = DRAWN.with(|d| d.borrow().clone());
        assert!(about_text.iter().any(|s| s.contains("Darcy Reed") && s.contains("C:\\Users\\user")));

        // Sound subpage volume controls mutate state and change rendered pixels.
        app.navigate_uri("ms-settings:sound");
        let vol_before = app.render_fluent_rgba32(800, 600);
        assert_eq!(app.sound_volume_pct, 72);
        assert!(app.handle_command(IDC_SYS_SOUND_VOL_DOWN));
        assert_eq!(app.sound_volume_pct, 62);
        let vol_after = app.render_fluent_rgba32(800, 600);
        assert_ne!(vol_before, vol_after);
    }
}
