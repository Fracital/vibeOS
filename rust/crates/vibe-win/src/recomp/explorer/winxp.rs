//! Reassembled Windows XP Explorer (`explorer.exe`, 1033728 bytes, x86, entry 0x1a55f).
//!
//! All 7 `RT_DIALOG` templates (72 controls), all 5 `RT_MENU` trees (res IDs 204, 205, 210, 211, 6000),
//! the `RT_ACCELERATOR` table (res ID 251, 11 entries), and all 103 `RT_STRING` entries are
//! embedded verbatim from the authentic Windows PE `.rsrc` section.
//!
//! Entry, window class, and dialog dispatch addresses verified via IDA Pro (imagebase 0x01000000):
//! - `ModuleEntry` (`0x0101A55F`) -> `DoInitialization` (`0x0101A15C`) -> `ExplorerWinMain` (`0x0101A5ED`) -> `DoCleanup` (`0x0103AFAE`)
//! - `Shell_TrayWnd`: `CTray::v_WndProc` (`0x01001DC5`) -> `CTray::_Command` (`0x0101C448`), `CTray::DoProperties` (`0x01033137`)
//! - `TrayNotifyWnd`: `CTrayNotify::v_WndProc` (`0x01001BDC`)
//! - `TrayClockWClass`: `CClockCtl::v_WndProc` (`0x010200D5`)
//! - `MSTaskSwWClass`: `CTaskBand::v_WndProc` (`0x010020E9`)
//! - `DV2ControlHost` (XP Start Panel): `CDesktopHost::WndProc` (`0x01006A1B`), `CUserPane::WndProc` (`0x0100418D`), `CLogoffPane::WndProc` (`0x0100A40E`)
//! - `IDD_TASKBAR_OPTIONS` (6): `CTaskBarPropertySheet::TaskbarOptionsDlgProc` (`0x0103A15A`), `_ApplyTaskbarOptionsFromDialog` (`0x010397D8`)
//! - `IDD_CUSTOMIZE_NOTIFICATIONS` (7): `CNotificationsDlg::_ProcessWindowMessage` (`0x0103A8D5`), `OnRestoreDefaults` (`0x01038343`), `OnCloseCmd` (`0x01039425`)
//! - `IDD_CLASSIC_START_MENU` (9): `AdvancedOptDlgProc` (`0x01038C99`)
//! - `IDD_FILE_NAME_WARNING` (20): `CTray::RogueProgramFileDlgProc` (`0x01032FF7`)
//! - `IDD_START_MENU` (205): `CTaskBarPropertySheet::StartMenuDlgProc` (`0x0103A4D5`), `_ApplyStartOptionsFromDialog` (`0x01037461`)
//! - `IDD_START_PANEL_ADVANCED` (1036): `CCustomizeSPPropSheet::AdvancedTabDlgProc` (`0x010395D5`), `OnAdvancedNotify` (`0x0103876F`)
//! - `IDD_START_PANEL_GENERAL` (1135): `CCustomizeSPPropSheet::GeneralTabDlgProc` (`0x010394AD`), `OnCommand` (`0x01038679`), `OnGeneralApply` (`0x01037113`)

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "explorer.exe";
pub const PE_IMAGE_BYTES: usize = 1_033_728;
pub const PE_ENTRY_RVA: u32 = 0x1A55F;
pub const PE_IMAGE_BASE: u32 = 0x0100_0000;

// Authentic explorer.exe WM_COMMAND identifiers (CTray::_Command at 0x0101C448, Menus 204/205/210/211/6000, Accel 251).
pub const TRAYCMD_START_BUTTON: u32 = 304;
pub const TRAYCMD_START_HOTKEY: u32 = 305;
pub const TRAYCMD_START_POPUP: u32 = 306;
pub const TRAYCMD_GROUP_MINIMIZE: u32 = 311;
pub const TRAYCMD_RUN: u32 = 401;
pub const TRAYCMD_LOGOFF: u32 = 402;
pub const TRAYCMD_CASCADE: u32 = 403;
pub const TRAYCMD_TILE_HORZ: u32 = 404;
pub const TRAYCMD_TILE_VERT: u32 = 405;
pub const TRAYCMD_SHOW_DESKTOP: u32 = 407;
pub const TRAYCMD_ADJUST_TIME: u32 = 408;
pub const TRAYCMD_EJECT_PC: u32 = 410;
pub const TRAYCMD_SETTINGS_UI: u32 = 411;
pub const TRAYCMD_PROPERTIES: u32 = 413;
pub const TRAYCMD_MINIMIZE_ALL: u32 = 415;
pub const TRAYCMD_UNDO_MINIMIZE_ALL: u32 = 416;
pub const TRAYCMD_MINIMIZE_ALL_HOTKEY: u32 = 419;
pub const TRAYCMD_TASKMAN: u32 = 420;
pub const TRAYCMD_CUSTOMIZE_NOTIFICATIONS: u32 = 421;
pub const TRAYCMD_LOCK_TASKBAR: u32 = 424;
pub const TRAYCMD_DOCUMENTS: u32 = 501;
pub const TRAYCMD_HELP: u32 = 503;
pub const TRAYCMD_PROGRAMS: u32 = 504;
pub const TRAYCMD_CONTROLS: u32 = 505;
pub const TRAYCMD_SHUTDOWN: u32 = 506;
pub const TRAYCMD_FAVORITES: u32 = 507;
pub const TRAYCMD_SETTINGS: u32 = 508;
pub const TRAYCMD_PRINTERS: u32 = 510;
pub const TRAYCMD_SEARCH_SUBMENU: u32 = 520;
pub const TRAYCMD_SEARCH_EXT_FIRST: u32 = 521;
pub const TRAYCMD_SEARCH_EXT_LAST: u32 = 550;
pub const TRAYCMD_SYNCHRONIZE: u32 = 553;
pub const TRAYCMD_NETWORK_CONNECTIONS: u32 = 557;
pub const TRAYCMD_DISCONNECT: u32 = 5000;
pub const TRAYCMD_WINSECURITY: u32 = 5001;
pub const TRAYCMD_START_ITEM_PROPERTIES: u32 = 32754;
pub const TRAYCMD_CYCLE_FOCUS: u32 = 41008;
pub const TRAYCMD_REFRESH: u32 = 41061;
pub const TRAYCMD_FIND_FILES: u32 = 41093;
pub const TRAYCMD_FIND_COMPUTER: u32 = 41094;
pub const TRAYCMD_GROUP_CLOSE: u32 = 48913;

// Dialog resource IDs.
pub const IDD_TASKBAR_OPTIONS: u32 = 6;
pub const IDD_CUSTOMIZE_NOTIFICATIONS: u32 = 7;
pub const IDD_CLASSIC_START_MENU: u32 = 9;
pub const IDD_FILE_NAME_WARNING: u32 = 20;
pub const IDD_START_MENU: u32 = 205;
pub const IDD_START_PANEL_ADVANCED: u32 = 1036;
pub const IDD_START_PANEL_GENERAL: u32 = 1135;

// Dialog 6 (Taskbar) control IDs.
pub const IDC_TASKBAR_PREVIEW: u32 = 1111;
pub const IDC_LOCK_TASKBAR: u32 = 1105;
pub const IDC_TRAYOPTAUTOHIDE: u32 = 1102;
pub const IDC_TRAYOPTONTOP: u32 = 1101;
pub const IDC_GROUP_BUTTONS: u32 = 1104;
pub const IDC_SHOW_QUICK_LAUNCH: u32 = 1107;
pub const IDC_NOTIFY_PREVIEW: u32 = 1112;
pub const IDC_TRAYOPTSHOWCLOCK: u32 = 1103;
pub const IDC_HIDE_INACTIVE_DESC: u32 = 1106;
pub const IDC_HIDE_INACTIVE_ICONS: u32 = 1000;
pub const IDC_CUSTOMIZE_NOTIFICATIONS: u32 = 1007;

// Dialog 7 (Customize Notifications) control IDs.
pub const IDC_NOTIFY_LIST: u32 = 1005;
pub const IDC_NOTIFY_BEHAVIOR_COMBO: u32 = 1006;
pub const IDC_NOTIFY_RESTORE_DEFAULTS: u32 = 1402;
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Dialog 9 (Customize Classic Start Menu) control IDs.
pub const IDC_STARTMENU_GROUP: u32 = 300;
pub const IDC_STARTMENU_TREE: u32 = 1123;
pub const IDC_RESORT: u32 = 1124;
pub const IDC_KILLDOCUMENTS: u32 = 1125;
pub const IDC_ADDPROGRAM: u32 = 1126;
pub const IDC_DELPROGRAM: u32 = 1127;
pub const IDC_EXPLORE: u32 = 1128;

// Dialog 20 (File Name Warning) control IDs.
pub const IDIGNORE: u32 = 5;
pub const IDC_RENAME: u32 = 1006;
pub const IDC_WARNING_TEXT: u32 = 1007;
pub const IDC_SKIP_FILENAME_CHECK: u32 = 4610;

// Dialog 205 (Start Menu) control IDs.
pub const IDC_STARTMENU_PREVIEW: u32 = 1134;
pub const IDC_STARTMENU_XP_RADIO: u32 = 1132;
pub const IDC_STARTMENU_CLASSIC_RADIO: u32 = 1133;
pub const IDC_CUSTOMIZE_XP_START: u32 = 1131;
pub const IDC_CUSTOMIZE_CLASSIC_START: u32 = 1130;

// Dialog 1036 (Start Panel Advanced) control IDs.
pub const IDC_AUTO_CASCADE: u32 = 1306;
pub const IDC_HIGHLIGHT_NEW_APPS: u32 = 1326;
pub const IDC_SHOW_RECENT_DOCS: u32 = 1308;
pub const IDC_CLEAR_RECENT_DOCS: u32 = 1309;

// Dialog 1135 (Start Panel General) control IDs.
pub const IDC_LARGE_ICONS_RADIO: u32 = 1302;
pub const IDC_SMALL_ICONS_RADIO: u32 = 1303;
pub const IDC_MFU_COUNT_EDIT: u32 = 1304;
pub const IDC_MFU_COUNT_SPIN: u32 = 1305;
pub const IDC_CLEAR_MFU_LIST: u32 = 1310;
pub const IDC_SHOW_INTERNET_CHECK: u32 = 1320;
pub const IDC_INTERNET_CLIENT_COMBO: u32 = 1321;
pub const IDC_SHOW_EMAIL_CHECK: u32 = 1322;
pub const IDC_EMAIL_CLIENT_COMBO: u32 = 1323;

// Tray state flags and private messages.
pub const TRAY_FLAG_ALWAYS_ON_TOP: u32 = 0x0000_0001;
pub const TRAY_FLAG_HIDE_CLOCK: u32 = 0x0000_1000;
pub const TRAY_FLAG_MINIMIZED_ALL: u32 = 0x0200_0000;
pub const ABS_AUTOHIDE: u32 = 0x0000_0001;
pub const TNM_HIDECLOCK: u32 = 0x0402;
pub const TM_BUILDSTARTMENU: u32 = 0x040D;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
const WS_EX_STATICEDGE: u32 = 0x0002_0000;

pub const DLG_TASKBAR_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1111,
        class_name: "STATIC",
        text: "",
        style: 0x5400100E,
        ex_style: 0x00000000,
        x: 13,
        y: 18,
        cx: 223,
        cy: 28,
    },
    RecompControlSpec {
        id: 1105,
        class_name: "BUTTON",
        text: "&Lock the taskbar",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 45,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: 1102,
        class_name: "BUTTON",
        text: "A&uto-hide the taskbar",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 58,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: 1101,
        class_name: "BUTTON",
        text: "Keep the &taskbar on top of other windows",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 71,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: 1104,
        class_name: "BUTTON",
        text: "&Group similar taskbar buttons",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 84,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: 1107,
        class_name: "BUTTON",
        text: "Show &Quick Launch",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 97,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: 1112,
        class_name: "STATIC",
        text: "",
        style: 0x5400100E,
        ex_style: 0x00000000,
        x: 13,
        y: 126,
        cx: 223,
        cy: 28,
    },
    RecompControlSpec {
        id: 1103,
        class_name: "BUTTON",
        text: "Show the cloc&k",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 153,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: 1106,
        class_name: "STATIC",
        text: "You can keep the notification area uncluttered by hiding icons that you have not clicked recently.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 169,
        cx: 223,
        cy: 16,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "BUTTON",
        text: "&Hide inactive icons",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 191,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: 1007,
        class_name: "BUTTON",
        text: "&Customize...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 188,
        y: 191,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Taskbar appearance",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 6,
        y: 6,
        cx: 240,
        cy: 104,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Notification area",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 6,
        y: 114,
        cx: 240,
        cy: 98,
    },
];

pub const DLG_TASKBAR_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: 6,
    title: "Taskbar",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C8,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: DLG_TASKBAR_OPTIONS_CONTROLS,
};

pub const DLG_CUSTOMIZE_NOTIFICATIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1400,
        class_name: "STATIC",
        text: "Windows displays icons for active and urgent notifications, and hides inactive ones. You can change this behavior for items in the list below.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 6,
        y: 6,
        cx: 220,
        cy: 30,
    },
    RecompControlSpec {
        id: 1401,
        class_name: "STATIC",
        text: "Select an item, then choose its notification behavior:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 6,
        y: 40,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "SysListView32",
        text: "List1",
        style: 0x54818005,
        ex_style: 0x00000000,
        x: 6,
        y: 50,
        cx: 220,
        cy: 128,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "COMBOBOX",
        text: "",
        style: 0x44010003,
        ex_style: 0x00000000,
        x: 103,
        y: 178,
        cx: 78,
        cy: 200,
    },
    RecompControlSpec {
        id: 1402,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 164,
        y: 188,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 122,
        y: 220,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 176,
        y: 220,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CUSTOMIZE_NOTIFICATIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: 7,
    title: "Customize Notifications",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C8,
    ex_style: 0x00000400,
    x: 0,
    y: 0,
    cx: 232,
    cy: 240,
    controls: DLG_CUSTOMIZE_NOTIFICATIONS_CONTROLS,
};

pub const DLG_CLASSIC_START_MENU_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 300,
        class_name: "BUTTON",
        text: "Start menu",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 8,
        y: 7,
        cx: 218,
        cy: 114,
    },
    RecompControlSpec {
        id: 650,
        class_name: "STATIC",
        text: "#257",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 19,
        y: 17,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 651,
        class_name: "STATIC",
        text: "You can customize your Start menu by adding or removing items.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 48,
        y: 17,
        cx: 108,
        cy: 39,
    },
    RecompControlSpec {
        id: 1126,
        class_name: "BUTTON",
        text: "A&dd...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 162,
        y: 18,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1127,
        class_name: "BUTTON",
        text: "&Remove...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 162,
        y: 33,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1128,
        class_name: "BUTTON",
        text: "Ad&vanced",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 162,
        y: 49,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1124,
        class_name: "BUTTON",
        text: "&Sort",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 162,
        y: 65,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 652,
        class_name: "STATIC",
        text: "#108",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 20,
        y: 85,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 653,
        class_name: "STATIC",
        text: "To remove records of recently accessed documents, programs, and Web sites, click Clear.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 49,
        y: 85,
        cx: 108,
        cy: 33,
    },
    RecompControlSpec {
        id: 1125,
        class_name: "BUTTON",
        text: "&Clear",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 162,
        y: 94,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1132,
        class_name: "STATIC",
        text: "Advanced S&tart menu options:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 8,
        y: 129,
        cx: 150,
        cy: 8,
    },
    RecompControlSpec {
        id: 1123,
        class_name: "SysTreeView32",
        text: "StartMenuSe&ttings",
        style: 0x50810001,
        ex_style: 0x00000200,
        x: 8,
        y: 139,
        cx: 218,
        cy: 72,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 122,
        y: 220,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 176,
        y: 220,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CLASSIC_START_MENU: RecompDialogSpec = RecompDialogSpec {
    res_id: 9,
    title: "Customize Classic Start Menu",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C8,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 232,
    cy: 240,
    controls: DLG_CLASSIC_START_MENU_CONTROLS,
};

pub const DLG_FILE_NAME_WARNING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 5,
        class_name: "BUTTON",
        text: "&Ignore",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 215,
        y: 60,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "BUTTON",
        text: "&Rename",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 159,
        y: 60,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 7,
        y: 51,
        cx: 258,
        cy: 1,
    },
    RecompControlSpec {
        id: 4610,
        class_name: "BUTTON",
        text: "&Don't perform this check at startup",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 7,
        y: 62,
        cx: 139,
        cy: 10,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "#32515",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 1007,
        class_name: "STATIC",
        text: "There is a file or folder on your computer called \"%s\" which could cause certain applications to not function correctly.  Renaming it to \"%s\" would solve this problem.  Would you like to rename it now?",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 34,
        y: 7,
        cx: 224,
        cy: 37,
    },
];

pub const DLG_FILE_NAME_WARNING: RecompDialogSpec = RecompDialogSpec {
    res_id: 20,
    title: "File Name Warning",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C808C8,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 272,
    cy: 81,
    controls: DLG_FILE_NAME_WARNING_CONTROLS,
};

pub const DLG_START_MENU_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1134,
        class_name: "STATIC",
        text: "",
        style: 0x5400100E,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 183,
        cy: 108,
    },
    RecompControlSpec {
        id: 1132,
        class_name: "BUTTON",
        text: "&Start menu",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 7,
        y: 135,
        cx: 105,
        cy: 10,
    },
    RecompControlSpec {
        id: 1133,
        class_name: "BUTTON",
        text: "Classic Start &menu",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 7,
        y: 175,
        cx: 105,
        cy: 10,
    },
    RecompControlSpec {
        id: 1135,
        class_name: "STATIC",
        text: "Select this menu style for easy access to the Internet, e-mail, and your favorite programs.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 145,
        cx: 150,
        cy: 24,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Select this option to use the menu style from earlier versions of Windows.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 185,
        cx: 150,
        cy: 24,
    },
    RecompControlSpec {
        id: 1131,
        class_name: "BUTTON",
        text: "&Customize...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 192,
        y: 132,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1130,
        class_name: "BUTTON",
        text: "&Customize...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 192,
        y: 172,
        cx: 53,
        cy: 14,
    },
];

pub const DLG_START_MENU: RecompDialogSpec = RecompDialogSpec {
    res_id: 205,
    title: "Start Menu",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C8,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: DLG_START_MENU_CONTROLS,
};

pub const DLG_START_PANEL_ADVANCED_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Start menu settings ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 238,
        cy: 42,
    },
    RecompControlSpec {
        id: 1306,
        class_name: "BUTTON",
        text: "&Open submenus when I pause on them with my mouse",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 21,
        cx: 224,
        cy: 10,
    },
    RecompControlSpec {
        id: 1326,
        class_name: "BUTTON",
        text: "Highlight &newly installed programs",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 35,
        cx: 224,
        cy: 10,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Start &menu items:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 53,
        cx: 238,
        cy: 8,
    },
    RecompControlSpec {
        id: 1123,
        class_name: "SysTreeView32",
        text: "StartMenuSe&ttings",
        style: 0x50810001,
        ex_style: 0x00000200,
        x: 7,
        y: 63,
        cx: 238,
        cy: 67,
    },
    RecompControlSpec {
        id: 1313,
        class_name: "BUTTON",
        text: "Recent documents ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 133,
        cx: 238,
        cy: 56,
    },
    RecompControlSpec {
        id: 1312,
        class_name: "STATIC",
        text: "Select this option to provide quick access to the documents you opened most recently.  Clearing this list does not delete the documents.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 14,
        y: 144,
        cx: 224,
        cy: 21,
    },
    RecompControlSpec {
        id: 1308,
        class_name: "BUTTON",
        text: "List my most &recently opened documents",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 168,
        cx: 147,
        cy: 10,
    },
    RecompControlSpec {
        id: 1309,
        class_name: "BUTTON",
        text: "&Clear List",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 182,
        y: 168,
        cx: 55,
        cy: 14,
    },
];

pub const DLG_START_PANEL_ADVANCED: RecompDialogSpec = RecompDialogSpec {
    res_id: 1036,
    title: "Advanced",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x48C00040,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 251,
    cy: 198,
    controls: DLG_START_PANEL_ADVANCED_CONTROLS,
};

pub const DLG_START_PANEL_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Select an icon size for programs ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 238,
        cy: 37,
    },
    RecompControlSpec {
        id: 1301,
        class_name: "STATIC",
        text: "",
        style: 0x50000203,
        ex_style: 0x00000000,
        x: 17,
        y: 18,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1300,
        class_name: "STATIC",
        text: "",
        style: 0x50000203,
        ex_style: 0x00000000,
        x: 151,
        y: 18,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1302,
        class_name: "BUTTON",
        text: "&Large icons",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 43,
        y: 25,
        cx: 53,
        cy: 10,
    },
    RecompControlSpec {
        id: 1303,
        class_name: "BUTTON",
        text: "&Small icons",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 177,
        y: 25,
        cx: 51,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Programs ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 49,
        cx: 238,
        cy: 70,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "The Start menu contains shortcuts to the programs you use most often.  Clearing the list of shortcuts does not delete the programs.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 14,
        y: 63,
        cx: 224,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Number of programs on Start menu:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 14,
        y: 86,
        cx: 112,
        cy: 8,
    },
    RecompControlSpec {
        id: 1304,
        class_name: "EDIT",
        text: "",
        style: 0x50832002,
        ex_style: 0x00000000,
        x: 133,
        y: 84,
        cx: 27,
        cy: 12,
    },
    RecompControlSpec {
        id: 1305,
        class_name: "msctls_updown32",
        text: "",
        style: 0x508200B6,
        ex_style: 0x00000000,
        x: 160,
        y: 84,
        cx: 11,
        cy: 12,
    },
    RecompControlSpec {
        id: 1310,
        class_name: "BUTTON",
        text: "&Clear List",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 182,
        y: 98,
        cx: 57,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Show on Start menu ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 126,
        cx: 238,
        cy: 63,
    },
    RecompControlSpec {
        id: 1320,
        class_name: "BUTTON",
        text: "&Internet:",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 140,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: 1321,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 98,
        y: 138,
        cx: 140,
        cy: 200,
    },
    RecompControlSpec {
        id: 1322,
        class_name: "BUTTON",
        text: "&E-mail:",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 157,
        cx: 37,
        cy: 10,
    },
    RecompControlSpec {
        id: 1323,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 98,
        y: 155,
        cx: 140,
        cy: 200,
    },
];

pub const DLG_START_PANEL_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: 1135,
    title: "General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 251,
    cy: 198,
    controls: DLG_START_PANEL_GENERAL_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_TASKBAR_OPTIONS,
    &DLG_CUSTOMIZE_NOTIFICATIONS,
    &DLG_CLASSIC_START_MENU,
    &DLG_FILE_NAME_WARNING,
    &DLG_START_MENU,
    &DLG_START_PANEL_ADVANCED,
    &DLG_START_PANEL_GENERAL,
];

pub const MENU_START: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem {
                id: 4294967295,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 504,
                flags: 0x0000,
                text: "&Programs",
                children: &[
                    RecompMenuItem {
                        id: 513,
                        flags: 0x0003,
                        text: "(Empty)    ",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 507,
                flags: 0x0000,
                text: "F&avorites",
                children: &[
                    RecompMenuItem {
                        id: 4294967295,
                        flags: 0x0003,
                        text: "(Empty)    ",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 501,
                flags: 0x0000,
                text: "&Documents",
                children: &[
                    RecompMenuItem {
                        id: 514,
                        flags: 0x0003,
                        text: "(Empty)    ",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 508,
                flags: 0x0000,
                text: "&Settings",
                children: &[
                    RecompMenuItem {
                        id: 505,
                        flags: 0x0000,
                        text: "&Control Panel",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 4294967295,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 5001,
                        flags: 0x0000,
                        text: "&Windows Security...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 557,
                        flags: 0x0000,
                        text: "&Network Connections",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 510,
                        flags: 0x0000,
                        text: "&Printers and Faxes",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 413,
                        flags: 0x0000,
                        text: "&Taskbar and Start Menu",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 520,
                flags: 0x0000,
                text: "Sear&ch",
                children: &[
                    RecompMenuItem {
                        id: 4294967295,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 503,
                flags: 0x0000,
                text: "&Help and Support",
                children: &[],
            },
            RecompMenuItem {
                id: 401,
                flags: 0x0000,
                text: "&Run...",
                children: &[],
            },
            RecompMenuItem {
                id: 450,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 553,
                flags: 0x0000,
                text: "S&ynchronize",
                children: &[],
            },
            RecompMenuItem {
                id: 402,
                flags: 0x0000,
                text: "&Log Off %s...",
                children: &[],
            },
            RecompMenuItem {
                id: 5000,
                flags: 0x0000,
                text: "D&isconnect...",
                children: &[],
            },
            RecompMenuItem {
                id: 410,
                flags: 0x0000,
                text: "Undock Comput&er",
                children: &[],
            },
            RecompMenuItem {
                id: 506,
                flags: 0x0000,
                text: "Sh&ut Down...",
                children: &[],
            },
        ],
    },
];

pub const MENU_TASKBAR_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "",
        children: &[
            RecompMenuItem {
                id: 408,
                flags: 0x0000,
                text: "&Adjust Date/Time",
                children: &[],
            },
            RecompMenuItem {
                id: 421,
                flags: 0x0000,
                text: "&Customize Notifications...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 403,
                flags: 0x0000,
                text: "Ca&scade Windows",
                children: &[],
            },
            RecompMenuItem {
                id: 404,
                flags: 0x0000,
                text: "Tile Windows &Horizontally",
                children: &[],
            },
            RecompMenuItem {
                id: 405,
                flags: 0x0000,
                text: "Tile Windows V&ertically",
                children: &[],
            },
            RecompMenuItem {
                id: 407,
                flags: 0x0000,
                text: "&Show the Desktop",
                children: &[],
            },
            RecompMenuItem {
                id: 416,
                flags: 0x0000,
                text: "&Undo",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 420,
                flags: 0x0000,
                text: "Tas&k Manager",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 424,
                flags: 0x0000,
                text: "&Lock the Taskbar",
                children: &[],
            },
            RecompMenuItem {
                id: 413,
                flags: 0x0080,
                text: "P&roperties",
                children: &[],
            },
        ],
    },
];

pub const MENU_TASKBAR_GROUP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 4294967295,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem {
                id: 403,
                flags: 0x0000,
                text: "Ca&scade",
                children: &[],
            },
            RecompMenuItem {
                id: 404,
                flags: 0x0000,
                text: "Tile &Horizontally",
                children: &[],
            },
            RecompMenuItem {
                id: 405,
                flags: 0x0000,
                text: "Tile V&ertically",
                children: &[],
            },
            RecompMenuItem {
                id: 311,
                flags: 0x0000,
                text: "&Minimize Group",
                children: &[],
            },
            RecompMenuItem {
                id: 4294967295,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 48913,
                flags: 0x0000,
                text: "&Close Group",
                children: &[],
            },
        ],
    },
];

pub const MENU_START_ITEM_PROPERTIES: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 4294967295,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem {
                id: 32754,
                flags: 0x0000,
                text: "P&roperties",
                children: &[],
            },
        ],
    },
];

pub const MENU_NETWORK_CONNECTIONS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 4294967295,
        flags: 0x0800,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 1,
        flags: 0x0000,
        text: "&Show all connections",
        children: &[],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (204, MENU_START),
    (205, MENU_TASKBAR_CONTEXT),
    (210, MENU_TASKBAR_GROUP),
    (211, MENU_START_ITEM_PROPERTIES),
    (6000, MENU_NETWORK_CONNECTIONS),
];

pub const ACCEL_MAIN_RES_ID: u32 = 251;
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x0010, key: 0x0073, cmd: 305 },
    RecompAccel { virt: 0x0003, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0007, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x000B, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x000F, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: 41061 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 41008 },
    RecompAccel { virt: 0x0013, key: 0x000D, cmd: 413 },
    RecompAccel { virt: 0x000B, key: 0x005A, cmd: 416 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 41093 },
    RecompAccel { virt: 0x0093, key: 0x004D, cmd: 419 },
];

pub const STRING_TABLE: &[(u32, &str)] = &[
    (300, "Opens the My Documents folder, where you can store letters, reports, notes, and other kinds of documents."),
    (301, "Displays recently opened documents and folders."),
    (302, "Opens the My Music folder, where you can store music and other audio files."),
    (303, "Opens the My Pictures folder, where you can store digital photos, images, and graphics files."),
    (304, "Gives access to, and information about, the disk drives, cameras, scanners, and other hardware connected to your computer."),
    (305, "Gives access to, and information about, folders and files on other computers."),
    (306, "Connects to other computers, networks, and the Internet."),
    (307, "Provides options for you to customize the appearance and functionality of your computer, add or remove programs, and set up network connections and user accounts."),
    (509, "Windows Explorer"),
    (510, "Start Menu"),
    (513, "Windows"),
    (515, "Could not load or run '%1' specified in the registry. Make sure the file exists on your computer or remove the reference to it in the registry."),
    (518, "Taskbar"),
    (524, "Desktop"),
    (529, "There is not enough memory to complete this operation."),
    (530, "Unable to run command.\nThe folder '%1' has been removed."),
    (531, "My Computer or Windows Explorer has not been properly initialized yet. Try again later."),
    (533, "Click here to begin"),
    (534, "&Undo %s"),
    (535, "Cascade"),
    (536, "Tile"),
    (537, "Minimize All"),
    (538, "Windows is running in safe mode.\n\nThis special diagnostic mode of Windows enables you to fix a problem which may be caused by your network or hardware settings. Make sure these settings are correct in Control Panel, and then try starting Windows again.  While in safe mode, some of your devices may not be available."),
    (539, "Windows is running in safe mode.\n\nThis special diagnostic mode of Windows enables you to fix a problem which may be caused by your network or hardware settings. Make sure these settings are correct in Control Panel, and then try starting Windows again.  While in safe mode, some of your devices may not be available.\n\nTo proceed to work in safe mode, click Yes. If you prefer to use System Restore to restore your computer to a previous state, click No."),
    (542, "Hide"),
    (543, "Show hidden icons"),
    (578, "start"),
    (579, "There was an internal error and one of the windows you were using has been closed."),
    (580, "Restrictions"),
    (581, "This operation has been cancelled due to restrictions in effect on this computer. Please contact your system administrator."),
    (590, "Hiding your inactive notification icons..."),
    (591, "To see the hidden icons, click this button."),
    (593, "Notification Area"),
    (594, "Running Applications"),
    (595, "Start"),
    (603, "The application is either too busy or unable to respond to your request to close."),
    (604, "Forcing it to close may cause that application to lose data.  Do you want to force it to close?"),
    (701, "Windows was unable to change the display settings for the new configuration.  Return the computer to the previous state, shut down Windows, and restart the computer in the desired configuration."),
    (702, "There may be a problem with your display settings if you continue. To safely change to a new configuration, you should shut down Windows and restart the computer in the desired configuration. Do you want to continue anyway?"),
    (705, "A toolbar is already hidden on this side of your screen.\nYou can have only one auto-hide toolbar per side."),
    (711, "You cannot drop an item onto a button on the taskbar.\n\nHowever, if you drag the item over a button without releasing the mouse button, the window will open after a moment, allowing you to drop the item inside the window."),
    (716, " (Common)"),
    (717, "This pre-release version of \"Internet Explorer 4.0\" Desktop/Explorer has expired. Please update to the latest release of \"Internet Explorer 4.0\" from WWW.MICROSOFT.COM"),
    (718, "O&pen All Users"),
    (719, "E&xplore All Users"),
    (720, "P&roperties"),
    (722, "Run"),
    (730, "&Log Off..."),
    (731, "T&urn Off Computer..."),
    (732, "helpctr.exe>-FromStartHelp"),
    (733, "<no title>"),
    (800, "Click on the Start button"),
    (801, "You can access all your programs, documents, and settings from the Start Menu. Click on the Start button to begin."),
    (810, "Taskbar and Start Menu Properties"),
    (811, "Display Settings"),
    (812, "Your computer's screen resolution and color depth are currently set to a very low level. You can get a better picture by increasing these settings. To do this, click this balloon."),
    (821, "Take a tour of Windows XP"),
    (822, "To learn about the exciting new features in XP now, click here. To take the tour later, click All Programs on the Start menu, and then click Accessories."),
    (850, "&Show Open Windows"),
    (851, "|Go||"),
    (1000, "Name"),
    (1001, "Behavior"),
    (1002, "Hide when inactive"),
    (1003, "Always hide"),
    (1004, "Always show"),
    (1311, "Customize Start Menu"),
    (1403, "Current Items"),
    (1404, "Past Items"),
    (7000, "Opens a window where you can pick search options and work with search results."),
    (7001, "Opens a central location for Help topics, tutorials, troubleshooting, and other support services."),
    (7003, "Opens a program, folder, document, or Web site."),
    (7004, "Opens your Internet browser."),
    (7005, "Opens your e-mail program so you can send or read a message."),
    (7012, "|Undock Comput&er|&Log Off|T&urn Off Computer|D&isconnect||"),
    (7013, "|Undock Comput&er|&Log Off|Sh&ut Down|D&isconnect||"),
    (7014, "Removes your laptop or notebook computer from a docking station."),
    (7015, "Provides options for closing your programs and logging off, or for leaving your programs running and switching to another user."),
    (7016, "Provides options for turning off or restarting your computer, or for activating Stand By or Hibernate modes."),
    (7017, "Disconnects your session.  You can reconnect to the session when you log on again."),
    (7020, "&Search"),
    (7021, "&Help and Support"),
    (7022, "&Windows Security"),
    (7023, "&Run..."),
    (7024, "Internet"),
    (7025, "E-mail"),
    (8224, "The item you selected is unavailable.  It might have been moved, renamed, or removed.  Do you want to remove it from the list?"),
    (8225, "Remove &from This List"),
    (8226, "All &Programs"),
    (8227, "Displays a list of programs on your computer."),
    (8229, "New programs installed."),
    (8230, "If you want to put the Internet or E-mail icons back on your Start menu, right-click the Start button, click Properties, click Customize, and select the appropriate check box."),
    (8231, "Some items cannot be shown"),
    (8232, "There is not enough room to show all the items you have added to the Start menu.  To display them, please choose smaller menu icons, choose a smaller number of items, or unpin some items."),
    (8233, "Connect &To"),
    (8234, "&Control Panel"),
    (8235, "F&avorites"),
    (8236, "My Recent &Documents"),
    (8256, "440"),
    (8257, "380"),
    (8258, "40"),
    (8259, "30"),
    (8260, "40"),
    (8272, "&Show on Desktop"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, s)| *s)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayFocusRegion {
    StartButton,
    TaskBand,
    TrayNotify,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayUndoAction {
    Cascade,
    Tile,
    MinimizeAll,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotifyIconBehavior {
    HideWhenInactive = 0,
    AlwaysHide = 1,
    AlwaysShow = 2,
}

impl NotifyIconBehavior {
    pub fn label(self) -> &'static str {
        match self {
            Self::HideWhenInactive => load_string(1002).unwrap_or("Hide when inactive"),
            Self::AlwaysHide => load_string(1003).unwrap_or("Always hide"),
            Self::AlwaysShow => load_string(1004).unwrap_or("Always show"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotifyIconRule {
    pub name: String,
    pub behavior: NotifyIconBehavior,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellRestrictions {
    pub no_run: bool,
    pub no_set_taskbar: bool,
    pub no_find: bool,
    pub no_start_panel: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExplorerAction {
    OpenStartMenu,
    CloseStartMenu,
    OpenRunDialog,
    OpenLogOffDialog,
    OpenDisconnectDialog,
    CascadeWindows,
    TileWindowsHorizontal,
    TileWindowsVertical,
    ShowDesktop,
    RunControlPanel(&'static str),
    EjectPc,
    OpenSettingsUi,
    MinimizeAllWindows,
    UndoWindowArrange(TrayUndoAction),
    LaunchProcess(&'static str),
    OpenHelp(&'static str),
    OpenShellFolder(u32),
    OpenShutDownDialog,
    OpenSearchExtension(u16),
    Synchronize,
    OpenNetworkConnections,
    OpenWindowsSecurity,
    OpenStartItemProperties,
    RefreshStartMenu,
    BuildStartMenu,
    FindFiles,
    FindComputer,
    GroupWindowCommand(u32),
    StartMenuAddWizard,
    StartMenuRemoveWizard,
    ExploreStartMenuFolder,
    ResortStartMenu,
    ClearRecentDocuments,
    ClearMfuPrograms,
    RenameFile { from: String, to: String },
    BroadcastSettingChange(&'static str),
}

/// Live Windows XP `explorer.exe` shell state machine reassembled from
/// `CTray::v_WndProc` (`0x01001DC5`), `CTray::_Command` (`0x0101C448`),
/// `CTrayNotify::v_WndProc` (`0x01001BDC`), `CClockCtl::v_WndProc` (`0x010200D5`),
/// and all 7 `DlgProc`s (`0x0103A15A`, `0x0103A8D5`, `0x01038C99`, `0x01032FF7`,
/// `0x0103A4D5`, `0x010395D5`, `0x010394AD`).
#[derive(Clone, Debug)]
pub struct WinXpExplorerRecomp {
    pub shell_tray_hwnd: RecompHwnd,
    pub start_button_hwnd: RecompHwnd,
    pub task_switch_hwnd: RecompHwnd,
    pub tray_notify_hwnd: RecompHwnd,
    pub tray_clock_hwnd: RecompHwnd,
    pub start_panel_hwnd: RecompHwnd,
    pub tray_flags: u32,
    pub autohide_flags: u32,
    pub taskbar_locked: bool,
    pub group_similar_buttons: bool,
    pub show_quick_launch: bool,
    pub hide_inactive_icons: bool,
    pub start_panel_on: bool,
    pub start_large_mfu_icons: bool,
    pub start_min_mfu: u32,
    pub show_internet_on_start: bool,
    pub show_email_on_start: bool,
    pub start_auto_cascade: bool,
    pub start_notify_new_apps: bool,
    pub start_show_recent_docs: bool,
    pub start_menu_open: bool,
    pub desktop_raised: bool,
    pub focus_region: TrayFocusRegion,
    pub last_undo_action: Option<TrayUndoAction>,
    pub recent_documents: Vec<String>,
    pub mfu_programs: Vec<String>,
    pub notification_rules: Vec<NotifyIconRule>,
    pub pending_notification_rules: Vec<NotifyIconRule>,
    pub start_menu_sorted: bool,
    pub restrictions: ShellRestrictions,
    pub active_dialog: Option<RecompDialogTree>,
    pub warning_paths: Option<(String, String)>,
    pub skip_filename_check: bool,
    pub last_dialog_result: Option<u32>,
    pub pending_actions: Vec<ExplorerAction>,
    next_dialog_hwnd: u32,
}

impl Default for WinXpExplorerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinXpExplorerRecomp {
    pub fn new() -> Self {
        let start_label = load_string(578).unwrap_or("start");
        let default_rules = vec![
            NotifyIconRule {
                name: "Volume".to_string(),
                behavior: NotifyIconBehavior::AlwaysShow,
            },
            NotifyIconRule {
                name: "Safely Remove Hardware".to_string(),
                behavior: NotifyIconBehavior::HideWhenInactive,
            },
        ];
        Self {
            shell_tray_hwnd: RecompHwnd {
                hwnd: 0x0001_0001,
                control_id: 0,
                class_name: "Shell_TrayWnd",
                text: String::new(),
                style: WS_POPUP | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                ex_style: WS_EX_TOOLWINDOW,
                rect: PxRect {
                    x: 0,
                    y: 570,
                    w: 800,
                    h: 30,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            start_button_hwnd: RecompHwnd {
                hwnd: 0x0001_0002,
                control_id: TRAYCMD_START_BUTTON,
                class_name: "Button",
                text: start_label.to_string(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect {
                    x: 0,
                    y: 0,
                    w: 98,
                    h: 30,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            task_switch_hwnd: RecompHwnd {
                hwnd: 0x0001_0003,
                control_id: 0,
                class_name: "MSTaskSwWClass",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                ex_style: 0,
                rect: PxRect {
                    x: 102,
                    y: 2,
                    w: 616,
                    h: 26,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            tray_notify_hwnd: RecompHwnd {
                hwnd: 0x0001_0004,
                control_id: 0,
                class_name: "TrayNotifyWnd",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                ex_style: WS_EX_STATICEDGE,
                rect: PxRect {
                    x: 720,
                    y: 0,
                    w: 80,
                    h: 30,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            tray_clock_hwnd: RecompHwnd {
                hwnd: 0x0001_0005,
                control_id: 0,
                class_name: "TrayClockWClass",
                text: "12:00 PM".to_string(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect {
                    x: 14,
                    y: 4,
                    w: 60,
                    h: 22,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            start_panel_hwnd: RecompHwnd {
                hwnd: 0x0001_0006,
                control_id: 0,
                class_name: "DV2ControlHost",
                text: load_string(510).unwrap_or("Start Menu").to_string(),
                style: WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                ex_style: WS_EX_TOOLWINDOW,
                rect: PxRect {
                    x: 0,
                    y: 130,
                    w: 380,
                    h: 440,
                },
                visible: false,
                enabled: true,
                checked: false,
            },
            tray_flags: TRAY_FLAG_ALWAYS_ON_TOP,
            autohide_flags: 0,
            taskbar_locked: true,
            group_similar_buttons: true,
            show_quick_launch: false,
            hide_inactive_icons: true,
            start_panel_on: true,
            start_large_mfu_icons: true,
            start_min_mfu: 6,
            show_internet_on_start: true,
            show_email_on_start: true,
            start_auto_cascade: true,
            start_notify_new_apps: true,
            start_show_recent_docs: true,
            start_menu_open: false,
            desktop_raised: false,
            focus_region: TrayFocusRegion::TaskBand,
            last_undo_action: None,
            recent_documents: vec!["ReadMe.txt".to_string()],
            mfu_programs: vec!["Notepad".to_string(), "Paint".to_string()],
            notification_rules: default_rules.clone(),
            pending_notification_rules: default_rules,
            start_menu_sorted: false,
            restrictions: ShellRestrictions::default(),
            active_dialog: None,
            warning_paths: None,
            skip_filename_check: false,
            last_dialog_result: None,
            pending_actions: Vec::new(),
            next_dialog_hwnd: 0x0002_0000,
        }
    }

    pub fn always_on_top(&self) -> bool {
        (self.tray_flags & TRAY_FLAG_ALWAYS_ON_TOP) != 0
    }

    pub fn auto_hide(&self) -> bool {
        (self.autohide_flags & ABS_AUTOHIDE) != 0
    }

    pub fn show_clock(&self) -> bool {
        (self.tray_flags & TRAY_FLAG_HIDE_CLOCK) == 0
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    /// Instantiates a dialog from `ALL_DIALOGS` in exact `DLGTEMPLATE` HWND order
    /// and executes its authentic `WM_INITDIALOG` setup.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);

        match res_id {
            IDD_TASKBAR_OPTIONS => {
                // Mirrors _TaskbarOptions_OnInitDialog (0x01039650).
                let locked = self.taskbar_locked;
                let auto_hide = self.auto_hide();
                let on_top = self.always_on_top();
                let group = self.group_similar_buttons;
                let quick_launch = self.show_quick_launch;
                let show_clock = self.show_clock();
                let hide_inactive = self.hide_inactive_icons;
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_LOCK_TASKBAR => c.checked = locked,
                        IDC_TRAYOPTAUTOHIDE => c.checked = auto_hide,
                        IDC_TRAYOPTONTOP => c.checked = on_top,
                        IDC_GROUP_BUTTONS => c.checked = group,
                        IDC_SHOW_QUICK_LAUNCH => c.checked = quick_launch,
                        IDC_TRAYOPTSHOWCLOCK => c.checked = show_clock,
                        IDC_HIDE_INACTIVE_ICONS => c.checked = hide_inactive,
                        IDC_CUSTOMIZE_NOTIFICATIONS => c.enabled = hide_inactive,
                        _ => {}
                    }
                }
            }
            IDD_CUSTOMIZE_NOTIFICATIONS => {
                // Mirrors CNotificationsDlg::OnInitDialog (0x01039101).
                self.pending_notification_rules = self.notification_rules.clone();
                if let Some(first) = self.pending_notification_rules.first() {
                    let summary = format!("{} - {}", first.name, first.behavior.label());
                    tree.set_dlg_item_text(IDC_NOTIFY_LIST, summary);
                    tree.set_dlg_item_text(IDC_NOTIFY_BEHAVIOR_COMBO, first.behavior.label());
                }
            }
            IDD_CLASSIC_START_MENU => {
                // Mirrors Advanced_OnInitDialog (0x01037E05).
                let has_recent = !self.recent_documents.is_empty();
                for c in &mut tree.children {
                    if c.control_id == IDC_KILLDOCUMENTS {
                        c.enabled = has_recent;
                    }
                }
            }
            IDD_FILE_NAME_WARNING => {
                // Mirrors CTray::RogueProgramFileDlgProc WM_INITDIALOG (0x01033070..0x010330D2).
                if let Some((ref existing, ref suggested)) = self.warning_paths {
                    if let Some(fmt) = tree.get_dlg_item_text(IDC_WARNING_TEXT) {
                        let formatted = fmt
                            .replacen("%s", existing, 1)
                            .replacen("%s", suggested, 1);
                        tree.set_dlg_item_text(IDC_WARNING_TEXT, formatted);
                    }
                }
                for c in &mut tree.children {
                    if c.control_id == IDC_SKIP_FILENAME_CHECK {
                        c.checked = self.skip_filename_check;
                    }
                }
            }
            IDD_START_MENU => {
                // Mirrors _StartOptions_OnInitDialog (0x01038A95).
                let xp_panel = self.start_panel_on && !self.restrictions.no_start_panel;
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_STARTMENU_XP_RADIO => {
                            c.checked = xp_panel;
                            c.enabled = !self.restrictions.no_start_panel;
                        }
                        IDC_STARTMENU_CLASSIC_RADIO => c.checked = !xp_panel,
                        IDC_CUSTOMIZE_XP_START => c.enabled = xp_panel,
                        IDC_CUSTOMIZE_CLASSIC_START => c.enabled = !xp_panel,
                        _ => {}
                    }
                }
            }
            IDD_START_PANEL_ADVANCED => {
                // Mirrors CCustomizeSPPropSheet::AdvancedTabInit (0x01038908).
                let auto_cascade = self.start_auto_cascade;
                let notify_new = self.start_notify_new_apps;
                let show_recent = self.start_show_recent_docs;
                let has_recent = !self.recent_documents.is_empty();
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_AUTO_CASCADE => c.checked = auto_cascade,
                        IDC_HIGHLIGHT_NEW_APPS => c.checked = notify_new,
                        IDC_SHOW_RECENT_DOCS => c.checked = show_recent,
                        IDC_CLEAR_RECENT_DOCS => c.enabled = has_recent,
                        _ => {}
                    }
                }
            }
            IDD_START_PANEL_GENERAL => {
                // Mirrors CCustomizeSPPropSheet::GeneralTabInit (0x010384FB).
                let large = self.start_large_mfu_icons;
                let mfu_text = self.start_min_mfu.to_string();
                let show_inet = self.show_internet_on_start;
                let show_email = self.show_email_on_start;
                let has_mfu = !self.mfu_programs.is_empty();
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_LARGE_ICONS_RADIO => c.checked = large,
                        IDC_SMALL_ICONS_RADIO => c.checked = !large,
                        IDC_MFU_COUNT_EDIT => c.text = mfu_text.clone(),
                        IDC_CLEAR_MFU_LIST => c.enabled = has_mfu,
                        IDC_SHOW_INTERNET_CHECK => c.checked = show_inet,
                        IDC_INTERNET_CLIENT_COMBO => c.enabled = show_inet,
                        IDC_SHOW_EMAIL_CHECK => c.checked = show_email,
                        IDC_EMAIL_CLIENT_COMBO => c.enabled = show_email,
                        _ => {}
                    }
                }
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Opens Dialog 20 (`File Name Warning`) with the conflicting and suggested paths.
    pub fn open_filename_warning(
        &mut self,
        existing_path: &str,
        suggested_path: &str,
    ) -> &RecompDialogTree {
        self.warning_paths = Some((existing_path.to_string(), suggested_path.to_string()));
        self.open_dialog(IDD_FILE_NAME_WARNING)
            .expect("IDD_FILE_NAME_WARNING is embedded")
    }

    /// Translates a keyboard event against `ACCEL_MAIN` (res ID 251).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    /// Dispatches `TrayNotifyWnd` private messages (`CTrayNotify::v_WndProc` at `0x01001BDC`).
    pub fn tray_notify_message(&mut self, msg: u32, lparam: u32) -> bool {
        match msg {
            TNM_HIDECLOCK => {
                self.tray_clock_hwnd.visible = lparam == 0;
                true
            }
            TM_BUILDSTARTMENU => {
                self.pending_actions.push(ExplorerAction::BuildStartMenu);
                true
            }
            _ => false,
        }
    }

    /// Reassembled `CTray::_Command` (`0x0101C448`) plus Menus 204/205/210/211/6000 dispatch.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            TRAYCMD_START_BUTTON | TRAYCMD_START_HOTKEY => {
                // 0x130 posts 0x132; 0x131 focuses tray and toggles start button state.
                self.start_button_hwnd.checked = !self.start_menu_open;
                self.wm_command(TRAYCMD_START_POPUP)
            }
            TRAYCMD_START_POPUP => {
                self.start_menu_open = !self.start_menu_open;
                self.start_button_hwnd.checked = self.start_menu_open;
                self.start_panel_hwnd.visible = self.start_menu_open && self.start_panel_on;
                self.pending_actions.push(if self.start_menu_open {
                    ExplorerAction::OpenStartMenu
                } else {
                    ExplorerAction::CloseStartMenu
                });
                true
            }
            TRAYCMD_RUN => {
                if self.restrictions.no_run {
                    return false;
                }
                self.pending_actions.push(ExplorerAction::OpenRunDialog);
                true
            }
            TRAYCMD_LOGOFF => {
                self.pending_actions.push(ExplorerAction::OpenLogOffDialog);
                true
            }
            TRAYCMD_DISCONNECT => {
                self.pending_actions
                    .push(ExplorerAction::OpenDisconnectDialog);
                true
            }
            TRAYCMD_CASCADE => {
                self.tray_flags &= !TRAY_FLAG_MINIMIZED_ALL;
                self.last_undo_action = Some(TrayUndoAction::Cascade);
                self.pending_actions.push(ExplorerAction::CascadeWindows);
                true
            }
            TRAYCMD_TILE_HORZ => {
                self.tray_flags &= !TRAY_FLAG_MINIMIZED_ALL;
                self.last_undo_action = Some(TrayUndoAction::Tile);
                self.pending_actions
                    .push(ExplorerAction::TileWindowsHorizontal);
                true
            }
            TRAYCMD_TILE_VERT => {
                self.tray_flags &= !TRAY_FLAG_MINIMIZED_ALL;
                self.last_undo_action = Some(TrayUndoAction::Tile);
                self.pending_actions
                    .push(ExplorerAction::TileWindowsVertical);
                true
            }
            TRAYCMD_SHOW_DESKTOP => {
                self.desktop_raised = !self.desktop_raised;
                self.pending_actions.push(ExplorerAction::ShowDesktop);
                true
            }
            TRAYCMD_ADJUST_TIME => {
                self.pending_actions
                    .push(ExplorerAction::RunControlPanel("timedate.cpl"));
                true
            }
            TRAYCMD_EJECT_PC => {
                self.pending_actions.push(ExplorerAction::EjectPc);
                true
            }
            TRAYCMD_SETTINGS_UI => {
                self.pending_actions.push(ExplorerAction::OpenSettingsUi);
                true
            }
            TRAYCMD_PROPERTIES => {
                if self.restrictions.no_set_taskbar {
                    return false;
                }
                self.open_dialog(IDD_TASKBAR_OPTIONS).is_some()
            }
            TRAYCMD_CUSTOMIZE_NOTIFICATIONS => {
                if self.restrictions.no_set_taskbar {
                    return false;
                }
                // Mirrors CTray::_Command case 0x1A5 -> CTray::DoProperties(5), which sets
                // flag bit 0x04 so TaskbarOptionsDlgProc posts WM_COMMAND 1007 -> Dialog 7.
                self.open_dialog(IDD_CUSTOMIZE_NOTIFICATIONS).is_some()
            }
            TRAYCMD_LOCK_TASKBAR => {
                // Mirrors CTray::_Command case 0x1A8 (toggles TaskbarSizeMove).
                self.taskbar_locked = !self.taskbar_locked;
                self.pending_actions
                    .push(ExplorerAction::BroadcastSettingChange("TraySettings"));
                true
            }
            TRAYCMD_MINIMIZE_ALL | TRAYCMD_MINIMIZE_ALL_HOTKEY => {
                self.tray_flags |= TRAY_FLAG_MINIMIZED_ALL;
                self.last_undo_action = Some(TrayUndoAction::MinimizeAll);
                self.pending_actions
                    .push(ExplorerAction::MinimizeAllWindows);
                true
            }
            TRAYCMD_UNDO_MINIMIZE_ALL => {
                if let Some(undo) = self.last_undo_action.take() {
                    self.tray_flags &= !TRAY_FLAG_MINIMIZED_ALL;
                    self.pending_actions
                        .push(ExplorerAction::UndoWindowArrange(undo));
                    true
                } else {
                    false
                }
            }
            TRAYCMD_TASKMAN => {
                // Mirrors RunSystemMonitor (0x0103AE65) -> taskmgr.exe.
                self.pending_actions
                    .push(ExplorerAction::LaunchProcess("taskmgr.exe"));
                true
            }
            TRAYCMD_HELP => {
                // Mirrors _ExecResourceCmd(0x2DC = 732).
                let target = load_string(732).unwrap_or("helpctr.exe>-FromStartHelp");
                self.pending_actions.push(ExplorerAction::OpenHelp(target));
                true
            }
            TRAYCMD_CONTROLS => {
                // CSIDL_CONTROLS = 3 (_ShowFolder).
                self.pending_actions.push(ExplorerAction::OpenShellFolder(3));
                true
            }
            TRAYCMD_PRINTERS => {
                // CSIDL_PRINTERS = 4 (_ShowFolder).
                self.pending_actions.push(ExplorerAction::OpenShellFolder(4));
                true
            }
            TRAYCMD_SHUTDOWN => {
                self.pending_actions
                    .push(ExplorerAction::OpenShutDownDialog);
                true
            }
            TRAYCMD_SYNCHRONIZE => {
                self.pending_actions.push(ExplorerAction::Synchronize);
                true
            }
            TRAYCMD_NETWORK_CONNECTIONS => {
                self.pending_actions
                    .push(ExplorerAction::OpenNetworkConnections);
                true
            }
            TRAYCMD_WINSECURITY => {
                self.pending_actions
                    .push(ExplorerAction::OpenWindowsSecurity);
                true
            }
            TRAYCMD_START_ITEM_PROPERTIES => {
                self.pending_actions
                    .push(ExplorerAction::OpenStartItemProperties);
                true
            }
            TRAYCMD_CYCLE_FOCUS => {
                self.focus_region = match self.focus_region {
                    TrayFocusRegion::StartButton => TrayFocusRegion::TaskBand,
                    TrayFocusRegion::TaskBand => TrayFocusRegion::TrayNotify,
                    TrayFocusRegion::TrayNotify => TrayFocusRegion::StartButton,
                };
                true
            }
            TRAYCMD_REFRESH => {
                self.pending_actions.push(ExplorerAction::RefreshStartMenu);
                true
            }
            TRAYCMD_FIND_FILES => {
                if self.restrictions.no_find {
                    return false;
                }
                self.pending_actions.push(ExplorerAction::FindFiles);
                true
            }
            TRAYCMD_FIND_COMPUTER => {
                if self.restrictions.no_find {
                    return false;
                }
                self.pending_actions.push(ExplorerAction::FindComputer);
                true
            }
            TRAYCMD_GROUP_MINIMIZE | TRAYCMD_GROUP_CLOSE => {
                self.pending_actions
                    .push(ExplorerAction::GroupWindowCommand(cmd_id));
                true
            }
            TRAYCMD_SEARCH_EXT_FIRST..=TRAYCMD_SEARCH_EXT_LAST => {
                if self.restrictions.no_find {
                    return false;
                }
                let index = (cmd_id - TRAYCMD_SEARCH_EXT_FIRST) as u16;
                self.pending_actions
                    .push(ExplorerAction::OpenSearchExtension(index));
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_COMMAND` inside Dialog 6 (`Taskbar`, `TaskbarOptionsDlgProc` at `0x0103A15A`).
    pub fn dialog_taskbar_command(&mut self, control_id: u32) -> bool {
        let is_taskbar = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_TASKBAR_OPTIONS)
            .unwrap_or(false);
        if !is_taskbar {
            return false;
        }
        if control_id == IDC_CUSTOMIZE_NOTIFICATIONS {
            return self.open_dialog(IDD_CUSTOMIZE_NOTIFICATIONS).is_some();
        }
        let Some(dlg) = self.active_dialog.as_mut() else {
            return false;
        };
        match control_id {
            IDC_LOCK_TASKBAR
            | IDC_TRAYOPTAUTOHIDE
            | IDC_TRAYOPTONTOP
            | IDC_GROUP_BUTTONS
            | IDC_SHOW_QUICK_LAUNCH
            | IDC_TRAYOPTSHOWCLOCK
            | IDC_HIDE_INACTIVE_ICONS => {
                let mut new_hide_inactive = None;
                let mut toggled = false;
                for c in &mut dlg.children {
                    if c.control_id == control_id && c.visible && c.enabled {
                        c.checked = !c.checked;
                        toggled = true;
                        if control_id == IDC_HIDE_INACTIVE_ICONS {
                            new_hide_inactive = Some(c.checked);
                        }
                        break;
                    }
                }
                if let Some(enabled) = new_hide_inactive {
                    if let Some(btn) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_CUSTOMIZE_NOTIFICATIONS)
                    {
                        btn.enabled = enabled;
                    }
                }
                toggled
            }
            _ => false,
        }
    }

    /// Applies Dialog 6 (`Taskbar`, `_ApplyTaskbarOptionsFromDialog` at `0x010397D8`).
    pub fn apply_taskbar_dialog(&mut self) -> bool {
        let (locked, auto_hide, on_top, group, quick_launch, show_clock, hide_inactive) = {
            let Some(dlg) = self.active_dialog.as_ref() else {
                return false;
            };
            if dlg.dialog_res_id != IDD_TASKBAR_OPTIONS {
                return false;
            }
            let is_checked = |id: u32| -> bool {
                dlg.children
                    .iter()
                    .find(|c| c.control_id == id)
                    .map(|c| c.checked)
                    .unwrap_or(false)
            };
            (
                is_checked(IDC_LOCK_TASKBAR),
                is_checked(IDC_TRAYOPTAUTOHIDE),
                is_checked(IDC_TRAYOPTONTOP),
                is_checked(IDC_GROUP_BUTTONS),
                is_checked(IDC_SHOW_QUICK_LAUNCH),
                is_checked(IDC_TRAYOPTSHOWCLOCK),
                is_checked(IDC_HIDE_INACTIVE_ICONS),
            )
        };

        self.taskbar_locked = locked;
        self.group_similar_buttons = group;
        self.show_quick_launch = quick_launch;
        self.hide_inactive_icons = hide_inactive;

        if on_top {
            self.tray_flags |= TRAY_FLAG_ALWAYS_ON_TOP;
        } else {
            self.tray_flags &= !TRAY_FLAG_ALWAYS_ON_TOP;
        }

        if auto_hide {
            self.autohide_flags |= ABS_AUTOHIDE;
        } else {
            self.autohide_flags &= !ABS_AUTOHIDE;
        }

        if show_clock {
            self.tray_flags &= !TRAY_FLAG_HIDE_CLOCK;
        } else {
            self.tray_flags |= TRAY_FLAG_HIDE_CLOCK;
        }
        self.tray_notify_message(TNM_HIDECLOCK, u32::from(!show_clock));

        self.pending_actions
            .push(ExplorerAction::BroadcastSettingChange("TraySettings"));
        true
    }

    /// Dispatches `WM_COMMAND` inside Dialog 7 (`Customize Notifications`,
    /// `CNotificationsDlg::_ProcessWindowMessage` at `0x0103A8D5`).
    pub fn dialog_notifications_command(
        &mut self,
        control_id: u32,
        item_index: Option<usize>,
        new_behavior: Option<NotifyIconBehavior>,
    ) -> Option<u32> {
        let is_notify = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_CUSTOMIZE_NOTIFICATIONS)
            .unwrap_or(false);
        if !is_notify {
            return None;
        }
        match control_id {
            IDC_NOTIFY_BEHAVIOR_COMBO => {
                // Mirrors CNotificationsDlg::OnComboSelEnd (0x010382E1).
                if let (Some(idx), Some(beh)) = (item_index, new_behavior) {
                    if let Some(rule) = self.pending_notification_rules.get_mut(idx) {
                        rule.behavior = beh;
                        let summary = format!("{} - {}", rule.name, rule.behavior.label());
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            dlg.set_dlg_item_text(IDC_NOTIFY_LIST, summary);
                            dlg.set_dlg_item_text(IDC_NOTIFY_BEHAVIOR_COMBO, beh.label());
                        }
                    }
                }
                None
            }
            IDC_NOTIFY_RESTORE_DEFAULTS => {
                // Mirrors CNotificationsDlg::OnRestoreDefaults (0x01038343): resets all to 0 (string 1002).
                for rule in &mut self.pending_notification_rules {
                    rule.behavior = NotifyIconBehavior::HideWhenInactive;
                }
                if let Some(first) = self.pending_notification_rules.first() {
                    let summary = format!("{} - {}", first.name, first.behavior.label());
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_NOTIFY_LIST, summary);
                        dlg.set_dlg_item_text(IDC_NOTIFY_BEHAVIOR_COMBO, first.behavior.label());
                    }
                }
                None
            }
            IDOK => {
                // Mirrors CNotificationsDlg::OnCloseCmd (0x01039425) -> ApplyChanges.
                self.notification_rules = self.pending_notification_rules.clone();
                self.last_dialog_result = Some(IDOK);
                self.active_dialog = None;
                Some(IDOK)
            }
            IDCANCEL => {
                self.pending_notification_rules = self.notification_rules.clone();
                self.last_dialog_result = Some(IDCANCEL);
                self.active_dialog = None;
                Some(IDCANCEL)
            }
            _ => None,
        }
    }

    /// Dispatches `WM_COMMAND` inside Dialog 9 (`Customize Classic Start Menu`,
    /// `AdvancedOptDlgProc` at `0x01038C99`).
    pub fn dialog_classic_start_command(&mut self, control_id: u32) -> bool {
        let is_classic = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_CLASSIC_START_MENU)
            .unwrap_or(false);
        if !is_classic {
            return false;
        }
        match control_id {
            IDC_RESORT => {
                self.start_menu_sorted = true;
                self.pending_actions.push(ExplorerAction::ResortStartMenu);
                true
            }
            IDC_KILLDOCUMENTS => {
                self.recent_documents.clear();
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(btn) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_KILLDOCUMENTS)
                    {
                        btn.enabled = false;
                    }
                }
                self.pending_actions
                    .push(ExplorerAction::ClearRecentDocuments);
                true
            }
            IDC_ADDPROGRAM => {
                self.pending_actions
                    .push(ExplorerAction::StartMenuAddWizard);
                true
            }
            IDC_DELPROGRAM => {
                self.pending_actions
                    .push(ExplorerAction::StartMenuRemoveWizard);
                true
            }
            IDC_EXPLORE => {
                self.pending_actions
                    .push(ExplorerAction::ExploreStartMenuFolder);
                true
            }
            IDOK => {
                self.pending_actions
                    .push(ExplorerAction::BroadcastSettingChange("TraySettings"));
                self.last_dialog_result = Some(IDOK);
                self.active_dialog = None;
                true
            }
            IDCANCEL => {
                self.last_dialog_result = Some(IDCANCEL);
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_COMMAND` inside Dialog 20 (`File Name Warning`,
    /// `CTray::RogueProgramFileDlgProc` at `0x01032FF7`).
    pub fn dialog_filename_warning_command(&mut self, control_id: u32) -> Option<u32> {
        let is_warning = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_FILE_NAME_WARNING)
            .unwrap_or(false);
        if !is_warning {
            return None;
        }
        match control_id {
            IDC_SKIP_FILENAME_CHECK => {
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(chk) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_SKIP_FILENAME_CHECK)
                    {
                        chk.checked = !chk.checked;
                        self.skip_filename_check = chk.checked;
                    }
                }
                None
            }
            IDIGNORE => {
                self.last_dialog_result = Some(IDIGNORE);
                self.active_dialog = None;
                Some(IDIGNORE)
            }
            IDC_RENAME => {
                if let Some((from, to)) = self.warning_paths.clone() {
                    self.pending_actions
                        .push(ExplorerAction::RenameFile { from, to });
                }
                self.last_dialog_result = Some(IDC_RENAME);
                self.active_dialog = None;
                Some(IDC_RENAME)
            }
            _ => None,
        }
    }

    /// Dispatches `WM_COMMAND` inside Dialog 205 (`Start Menu`,
    /// `CTaskBarPropertySheet::StartMenuDlgProc` at `0x0103A4D5`).
    pub fn dialog_start_menu_command(&mut self, control_id: u32) -> bool {
        let is_start = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_START_MENU)
            .unwrap_or(false);
        if !is_start {
            return false;
        }
        match control_id {
            IDC_CUSTOMIZE_CLASSIC_START => self.open_dialog(IDD_CLASSIC_START_MENU).is_some(),
            IDC_CUSTOMIZE_XP_START => self.open_dialog(IDD_START_PANEL_GENERAL).is_some(),
            IDC_STARTMENU_XP_RADIO | IDC_STARTMENU_CLASSIC_RADIO => {
                if control_id == IDC_STARTMENU_XP_RADIO && self.restrictions.no_start_panel {
                    return false;
                }
                let xp_selected = control_id == IDC_STARTMENU_XP_RADIO;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    for c in &mut dlg.children {
                        match c.control_id {
                            IDC_STARTMENU_XP_RADIO => c.checked = xp_selected,
                            IDC_STARTMENU_CLASSIC_RADIO => c.checked = !xp_selected,
                            IDC_CUSTOMIZE_XP_START => c.enabled = xp_selected,
                            IDC_CUSTOMIZE_CLASSIC_START => c.enabled = !xp_selected,
                            _ => {}
                        }
                    }
                }
                true
            }
            _ => false,
        }
    }

    /// Applies Dialog 205 (`Start Menu`, `_ApplyStartOptionsFromDialog` at `0x01037461`).
    pub fn apply_start_menu_dialog(&mut self) -> bool {
        let Some(dlg) = self.active_dialog.as_ref() else {
            return false;
        };
        if dlg.dialog_res_id != IDD_START_MENU {
            return false;
        }
        if self.restrictions.no_start_panel {
            return true;
        }
        let xp_selected = dlg
            .children
            .iter()
            .find(|c| c.control_id == IDC_STARTMENU_XP_RADIO)
            .map(|c| c.checked)
            .unwrap_or(false);
        self.start_panel_on = xp_selected;
        self.tray_notify_message(TM_BUILDSTARTMENU, 0);
        true
    }

    /// Dispatches `WM_COMMAND` inside Dialog 1036 (`Advanced`,
    /// `CCustomizeSPPropSheet::AdvancedTabDlgProc` at `0x010395D5`).
    pub fn dialog_start_panel_advanced_command(&mut self, control_id: u32) -> bool {
        let is_adv = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_START_PANEL_ADVANCED)
            .unwrap_or(false);
        if !is_adv {
            return false;
        }
        match control_id {
            IDC_AUTO_CASCADE | IDC_HIGHLIGHT_NEW_APPS | IDC_SHOW_RECENT_DOCS => {
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(chk) = dlg.children.iter_mut().find(|c| c.control_id == control_id)
                    {
                        chk.checked = !chk.checked;
                        return true;
                    }
                }
                false
            }
            IDC_CLEAR_RECENT_DOCS => {
                self.recent_documents.clear();
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(btn) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_CLEAR_RECENT_DOCS)
                    {
                        btn.enabled = false;
                    }
                }
                self.pending_actions
                    .push(ExplorerAction::ClearRecentDocuments);
                true
            }
            _ => false,
        }
    }

    /// Applies Dialog 1036 (`Advanced`, `OnAdvancedNotify` `PSN_APPLY` at `0x01038839..0x01038893`).
    pub fn apply_start_panel_advanced_dialog(&mut self) -> bool {
        let (auto_cascade, notify_new, show_recent) = {
            let Some(dlg) = self.active_dialog.as_ref() else {
                return false;
            };
            if dlg.dialog_res_id != IDD_START_PANEL_ADVANCED {
                return false;
            }
            let is_checked = |id: u32| -> bool {
                dlg.children
                    .iter()
                    .find(|c| c.control_id == id)
                    .map(|c| c.checked)
                    .unwrap_or(false)
            };
            (
                is_checked(IDC_AUTO_CASCADE),
                is_checked(IDC_HIGHLIGHT_NEW_APPS),
                is_checked(IDC_SHOW_RECENT_DOCS),
            )
        };
        self.start_auto_cascade = auto_cascade;
        self.start_notify_new_apps = notify_new;
        self.start_show_recent_docs = show_recent;
        true
    }

    /// Dispatches `WM_COMMAND` inside Dialog 1135 (`General`,
    /// `CCustomizeSPPropSheet::GeneralTabDlgProc` at `0x010394AD` / `OnCommand` at `0x01038679`).
    pub fn dialog_start_panel_general_command(&mut self, control_id: u32) -> bool {
        let is_gen = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_START_PANEL_GENERAL)
            .unwrap_or(false);
        if !is_gen {
            return false;
        }
        match control_id {
            IDC_LARGE_ICONS_RADIO | IDC_SMALL_ICONS_RADIO => {
                let large = control_id == IDC_LARGE_ICONS_RADIO;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    for c in &mut dlg.children {
                        match c.control_id {
                            IDC_LARGE_ICONS_RADIO => c.checked = large,
                            IDC_SMALL_ICONS_RADIO => c.checked = !large,
                            _ => {}
                        }
                    }
                }
                true
            }
            IDC_CLEAR_MFU_LIST => {
                self.mfu_programs.clear();
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(btn) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_CLEAR_MFU_LIST)
                    {
                        btn.enabled = false;
                    }
                }
                self.pending_actions.push(ExplorerAction::ClearMfuPrograms);
                true
            }
            IDC_SHOW_INTERNET_CHECK | IDC_SHOW_EMAIL_CHECK => {
                let combo_id = control_id + 1;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    let mut checked_val = false;
                    for c in &mut dlg.children {
                        if c.control_id == control_id {
                            c.checked = !c.checked;
                            checked_val = c.checked;
                        }
                    }
                    if let Some(combo) = dlg.children.iter_mut().find(|c| c.control_id == combo_id)
                    {
                        combo.enabled = checked_val;
                    }
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    /// Applies Dialog 1135 (`General`, `CCustomizeSPPropSheet::OnGeneralApply` at `0x01037113`).
    pub fn apply_start_panel_general_dialog(&mut self) -> bool {
        let (large, show_inet, show_email, mfu_count) = {
            let Some(dlg) = self.active_dialog.as_ref() else {
                return false;
            };
            if dlg.dialog_res_id != IDD_START_PANEL_GENERAL {
                return false;
            }
            let is_checked = |id: u32| -> bool {
                dlg.children
                    .iter()
                    .find(|c| c.control_id == id)
                    .map(|c| c.checked)
                    .unwrap_or(false)
            };
            let parsed_mfu = dlg
                .get_dlg_item_text(IDC_MFU_COUNT_EDIT)
                .and_then(|s| s.trim().parse::<u32>().ok())
                .map(|v| v.min(30))
                .unwrap_or(self.start_min_mfu);
            (
                is_checked(IDC_LARGE_ICONS_RADIO),
                is_checked(IDC_SHOW_INTERNET_CHECK),
                is_checked(IDC_SHOW_EMAIL_CHECK),
                parsed_mfu,
            )
        };
        self.start_large_mfu_icons = large;
        self.show_internet_on_start = show_inet;
        self.show_email_on_start = show_email;
        self.start_min_mfu = mfu_count;
        true
    }

    /// Renders the active dialog if one is open; otherwise renders the Windows XP
    /// Luna desktop (Bliss wallpaper, Luna Explorer window with 30px 12-stop royal-blue
    /// titlebar and 21x21 glossy buttons, 30px Luna taskbar, and 2-column Start Menu
    /// when open).
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg_buf) = self.render_active_dialog_rgba32(width, height) {
            return dlg_buf;
        }
        self.render_desktop_rgba32(width, height)
    }

    /// Renders the active Windows XP dialog (`IDD_TASKBAR_OPTIONS`,
    /// `IDD_CUSTOMIZE_NOTIFICATIONS`, `IDD_CLASSIC_START_MENU`, `IDD_FILE_NAME_WARNING`,
    /// `IDD_START_MENU`, `IDD_START_PANEL_ADVANCED`, or `IDD_START_PANEL_GENERAL`)
    /// with authentic 30px 12-stop royal-blue Luna titlebar, 21x21 glossy caption
    /// buttons, Luna Blue controls, live Bliss taskbar/Start Menu previews, and
    /// ClearType GDI typography.
    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        let dlg = self.active_dialog.as_ref()?;
        let _guard = install_font_smoothing_mode(WindowsFontSmoothingMode::ClearTypeGdiRgb);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return Some(buf);
        }
        render_winxp_dialog(&mut buf, w, h, self, dlg);
        Some(buf)
    }

    /// Renders the full Windows XP Luna desktop: Bliss wallpaper, Explorer window
    /// with 30px 12-stop royal-blue titlebar and 21x21 glossy Min/Max/Close buttons,
    /// 30px glossy Luna taskbar, and the 2-column Luna Start Menu (or classic Start
    /// Menu when `start_panel_on` is `false`) if `start_menu_open` is `true`.
    pub fn render_desktop_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _guard = install_font_smoothing_mode(WindowsFontSmoothingMode::ClearTypeGdiRgb);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        let full = PxRect {
            x: 0,
            y: 0,
            w: width as i32,
            h: height as i32,
        };

        // Pure taskbar strip mode for compact height <= 36px.
        if height <= 36 {
            draw_winxp_taskbar(&mut buf, w, h, self, 0, true);
            return buf;
        }

        let taskbar_h = WINXP_LUNA_TASKBAR_HEIGHT.min(height as i32);
        let taskbar_y = height as i32 - taskbar_h;

        // Authentic Bliss wallpaper across the desktop area.
        draw_bliss_wallpaper(&mut buf, w, h, full);

        // Explorer window positioned cleanly above the taskbar when desktop is not raised.
        if !self.desktop_raised && width >= 220 && taskbar_y >= 120 {
            let win_x = 18;
            let win_y = 14;
            let win_w = (width as i32 - win_x * 2).min(560).max(180);
            let win_h = (taskbar_y - win_y - 16).min(360).max(100);
            let win_r = PxRect {
                x: win_x,
                y: win_y,
                w: win_w,
                h: win_h,
            };
            draw_winxp_explorer_window(&mut buf, w, h, self, win_r);
        }

        // 30px glossy Luna Blue taskbar with green Start button and light-blue tray.
        draw_winxp_taskbar(&mut buf, w, h, self, taskbar_y, !self.desktop_raised);

        // 2-column XP Luna Start Menu (or classic fallback) when open.
        if self.start_menu_open {
            if self.start_panel_on && !self.restrictions.no_start_panel {
                draw_winxp_start_panel_2col(&mut buf, w, h, self, taskbar_y);
            } else {
                draw_winxp_classic_start_menu(&mut buf, w, h, taskbar_y);
            }
        }

        buf
    }

    /// Renders a standalone Windows XP Explorer window with 30px 12-stop royal-blue
    /// Luna titlebar, 21x21 glossy Min/Max/Close buttons, Luna menu/toolbar, and
    /// XP blue left Common Tasks pane.
    pub fn render_explorer_window_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _guard = install_font_smoothing_mode(WindowsFontSmoothingMode::ClearTypeGdiRgb);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }
        let win_r = PxRect {
            x: 0,
            y: 0,
            w: width as i32,
            h: height as i32,
        };
        draw_winxp_explorer_window(&mut buf, w, h, self, win_r);
        buf
    }

    /// Renders a standalone Windows XP Bliss wallpaper preview at `(width, height)`.
    pub fn render_bliss_wallpaper_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }
        draw_bliss_wallpaper(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
        );
        buf
    }

    /// Renders the standalone 2-column Windows XP Luna Start Menu (`DV2ControlHost`)
    /// into a `(width, height)` RGBA32 buffer.
    pub fn render_start_menu_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _guard = install_font_smoothing_mode(WindowsFontSmoothingMode::ClearTypeGdiRgb);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }
        if self.start_panel_on && !self.restrictions.no_start_panel {
            draw_winxp_start_panel_2col(&mut buf, w, h, self, height as i32);
        } else {
            draw_winxp_classic_start_menu(&mut buf, w, h, height as i32);
        }
        buf
    }
}

// ============================================================================
// Windows XP Luna Blue (NormalColor) Chrome & Pixel-Perfect Renderer
// ============================================================================

/// Exact Windows XP Luna titlebar height (30px including top rounded edge).
pub const WINXP_LUNA_TITLEBAR_HEIGHT: i32 = 30;
/// Exact Windows XP Luna caption button width and height (21x21).
pub const WINXP_LUNA_CAPTION_BTN_SIZE: i32 = 21;
/// Horizontal gap between adjacent 21x21 Luna caption buttons (2px).
pub const WINXP_LUNA_CAPTION_BTN_GAP: i32 = 2;
/// Vertical offset of 21x21 caption buttons from the top of the 30px titlebar (5px).
pub const WINXP_LUNA_CAPTION_BTN_TOP: i32 = 5;
/// Exact Windows XP Luna glossy side/bottom window frame thickness (`SM_CXSIZEFRAME = 4px`).
pub const WINXP_LUNA_FRAME_BORDER: i32 = 4;
/// Exact Windows XP Luna taskbar height (30px).
pub const WINXP_LUNA_TASKBAR_HEIGHT: i32 = 30;
/// Exact Windows XP Luna green Start button width (98px).
pub const WINXP_LUNA_START_BTN_WIDTH: i32 = 98;
/// Exact Windows XP Luna 2-column Start Menu (`DV2ControlHost`) width (380px).
pub const WINXP_LUNA_START_PANEL_WIDTH: i32 = 380;
/// Exact Windows XP Luna 2-column Start Menu header height (54px).
pub const WINXP_LUNA_START_HEADER_HEIGHT: i32 = 54;
/// Exact Windows XP Luna 2-column Start Menu footer height (42px).
pub const WINXP_LUNA_START_FOOTER_HEIGHT: i32 = 42;
/// Exact Windows XP Luna 2-column Start Menu user avatar tile size (48x48).
pub const WINXP_LUNA_START_AVATAR_SIZE: i32 = 48;

/// Authentic 12-stop royal-blue vertical gradient for the 30px Windows XP Luna
/// active titlebar (`BlueFrameCaption.bmp`, rows `0..=29`).
pub const WINXP_LUNA_TITLEBAR_STOPS: [(u8, [u8; 4]); 12] = [
    (0, [0x00, 0x58, 0xEE, 0xFF]),
    (1, [0x3D, 0x95, 0xFF, 0xFF]),
    (2, [0x2B, 0x83, 0xFB, 0xFF]),
    (4, [0x17, 0x6F, 0xF3, 0xFF]),
    (7, [0x0A, 0x5C, 0xE8, 0xFF]),
    (10, [0x00, 0x54, 0xE3, 0xFF]),
    (13, [0x00, 0x50, 0xDD, 0xFF]),
    (17, [0x00, 0x49, 0xD5, 0xFF]),
    (21, [0x00, 0x42, 0xCC, 0xFF]),
    (24, [0x00, 0x3E, 0xC6, 0xFF]),
    (27, [0x04, 0x44, 0xCE, 0xFF]),
    (29, [0x00, 0x30, 0xA8, 0xFF]),
];

// Authentic Windows XP Luna Blue (NormalColor) SysColors & Chrome Palette.
pub const WINXP_COLOR_3DFACE: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];
pub const WINXP_COLOR_WINDOW: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WINXP_COLOR_WINDOW_TEXT: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const WINXP_COLOR_CAPTION_TEXT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
/// Authentic Windows XP Luna Start button text drop shadow (`#1E4D1E`).
pub const WINXP_COLOR_START_SHADOW: [u8; 4] = [0x1E, 0x4D, 0x1E, 0xFF];
/// Authentic Windows XP Luna titlebar text drop shadow (`#0A1883`).
pub const WINXP_COLOR_CAPTION_SHADOW: [u8; 4] = [0x0A, 0x18, 0x83, 0xFF];
pub const WINXP_COLOR_FRAME_OUTER: [u8; 4] = [0x00, 0x13, 0x8C, 0xFF];
pub const WINXP_COLOR_FRAME_MID: [u8; 4] = [0x00, 0x54, 0xE3, 0xFF];
pub const WINXP_COLOR_FRAME_INNER: [u8; 4] = [0x3D, 0x95, 0xFF, 0xFF];
pub const WINXP_COLOR_CTRL_BORDER: [u8; 4] = [0x7F, 0x9D, 0xB9, 0xFF];
pub const WINXP_COLOR_BTN_BORDER: [u8; 4] = [0x00, 0x3C, 0x74, 0xFF];
pub const WINXP_COLOR_GROUPBOX_BORDER: [u8; 4] = [0xD0, 0xD0, 0xBF, 0xFF];
pub const WINXP_COLOR_GROUPBOX_TEXT: [u8; 4] = [0x00, 0x46, 0xD5, 0xFF];
pub const WINXP_COLOR_GRAY_TEXT: [u8; 4] = [0xAC, 0xA8, 0x99, 0xFF];
pub const WINXP_COLOR_CHECK_BORDER: [u8; 4] = [0x1C, 0x51, 0x80, 0xFF];
pub const WINXP_COLOR_CHECK_MARK: [u8; 4] = [0x21, 0xA1, 0x21, 0xFF];
pub const WINXP_COLOR_START_LEFT_BG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WINXP_COLOR_START_LEFT_TEXT: [u8; 4] = [0x37, 0x37, 0x38, 0xFF];
pub const WINXP_COLOR_START_RIGHT_BG: [u8; 4] = [0xD3, 0xE5, 0xFA, 0xFF];
pub const WINXP_COLOR_START_RIGHT_BORDER: [u8; 4] = [0x95, 0xBD, 0xEE, 0xFF];
pub const WINXP_COLOR_START_RIGHT_TEXT: [u8; 4] = [0x0A, 0x24, 0x6A, 0xFF];
pub const WINXP_COLOR_START_OUTER_FRAME: [u8; 4] = [0x0A, 0x24, 0x6A, 0xFF];
pub const WINXP_COLOR_START_HEADER_TOP: [u8; 4] = [0x1D, 0x56, 0xC8, 0xFF];
pub const WINXP_COLOR_START_HEADER_BOT: [u8; 4] = [0x42, 0x82, 0xE6, 0xFF];
pub const WINXP_COLOR_START_ORANGE_ACCENT: [u8; 4] = [0xE5, 0x97, 0x00, 0xFF];
pub const WINXP_COLOR_START_ALL_PROGS_ARROW: [u8; 4] = [0x3C, 0x9F, 0x3C, 0xFF];
pub const WINXP_COLOR_TASKBAR_TOP_EDGE: [u8; 4] = [0x31, 0x68, 0xD5, 0xFF];
pub const WINXP_COLOR_TASKBAR_HIGHLIGHT: [u8; 4] = [0x49, 0x93, 0xE6, 0xFF];
pub const WINXP_COLOR_TASKBAR_BODY_TOP: [u8; 4] = [0x24, 0x5E, 0xDC, 0xFF];
pub const WINXP_COLOR_TASKBAR_BODY_MID: [u8; 4] = [0x20, 0x56, 0xCF, 0xFF];
pub const WINXP_COLOR_TASKBAR_SHADOW: [u8; 4] = [0x19, 0x41, 0xA5, 0xFF];
pub const WINXP_COLOR_TRAY_TOP: [u8; 4] = [0x52, 0xB5, 0xFA, 0xFF];
pub const WINXP_COLOR_TRAY_BODY_TOP: [u8; 4] = [0x0F, 0x8F, 0xEF, 0xFF];
pub const WINXP_COLOR_TRAY_BODY_BOT: [u8; 4] = [0x12, 0x90, 0xE9, 0xFF];
pub const WINXP_COLOR_TRAY_DIVIDER: [u8; 4] = [0x09, 0x5B, 0xC9, 0xFF];
pub const WINXP_COLOR_CLOSE_BTN_FILL: [u8; 4] = [0xE4, 0x5D, 0x3D, 0xFF];
pub const WINXP_COLOR_CAPTION_BTN_FILL: [u8; 4] = [0x4A, 0x79, 0xF6, 0xFF];
pub const WINXP_COLOR_HIGHLIGHT: [u8; 4] = [0x31, 0x6A, 0xC5, 0xFF];

/// Evaluates the exact 12-stop royal-blue Luna titlebar color for row `row` in `0..30`.
pub fn luna_titlebar_row_color(row: i32) -> [u8; 4] {
    let r = row.clamp(0, WINXP_LUNA_TITLEBAR_HEIGHT - 1) as u8;
    for pair in WINXP_LUNA_TITLEBAR_STOPS.windows(2) {
        let (r0, c0) = pair[0];
        let (r1, c1) = pair[1];
        if r >= r0 && r <= r1 {
            if r1 == r0 {
                return c0;
            }
            let t = (r - r0) as f32 / (r1 - r0) as f32;
            return lerp_rgba(c0, c1, t);
        }
    }
    WINXP_LUNA_TITLEBAR_STOPS[WINXP_LUNA_TITLEBAR_STOPS.len() - 1].1
}

#[inline]
fn put_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    if rgba[3] == 255 {
        buf[idx] = rgba[0];
        buf[idx + 1] = rgba[1];
        buf[idx + 2] = rgba[2];
        buf[idx + 3] = 255;
    } else if rgba[3] > 0 {
        let a = rgba[3] as u32;
        let inv = 255 - a;
        buf[idx] = ((rgba[0] as u32 * a + buf[idx] as u32 * inv + 127) / 255) as u8;
        buf[idx + 1] = ((rgba[1] as u32 * a + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
        buf[idx + 2] = ((rgba[2] as u32 * a + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
        buf[idx + 3] = (a + ((buf[idx + 3] as u32 * inv + 127) / 255)).min(255) as u8;
    }
}

#[inline]
fn lerp_u8(a: u8, b: u8, t: f32) -> u8 {
    let t = t.clamp(0.0, 1.0);
    (a as f32 + (b as f32 - a as f32) * t + 0.5) as u8
}

#[inline]
fn lerp_rgba(a: [u8; 4], b: [u8; 4], t: f32) -> [u8; 4] {
    [
        lerp_u8(a[0], b[0], t),
        lerp_u8(a[1], b[1], t),
        lerp_u8(a[2], b[2], t),
        lerp_u8(a[3], b[3], t),
    ]
}

#[inline]
fn blend_rgb(bg: [u8; 3], fg: [u8; 3], alpha: f32) -> [u8; 3] {
    let a = alpha.clamp(0.0, 1.0);
    [
        lerp_u8(bg[0], fg[0], a),
        lerp_u8(bg[1], fg[1], a),
        lerp_u8(bg[2], fg[2], a),
    ]
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for py in y0..y1 {
        for px in x0..x1 {
            put_px(buf, w, h, px, py, rgba);
        }
    }
}

fn fill_vgrad(buf: &mut [u8], w: usize, h: usize, r: PxRect, top: [u8; 4], bot: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let denom = (r.h - 1).max(1) as f32;
    for dy in 0..r.h {
        let col = lerp_rgba(top, bot, dy as f32 / denom);
        hline(buf, w, h, r.x, r.y + dy, r.w, col);
    }
}

fn hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
    if len <= 0 || y < 0 || y >= h as i32 {
        return;
    }
    let x0 = x.max(0);
    let x1 = (x + len).min(w as i32);
    for px in x0..x1 {
        put_px(buf, w, h, px, y, rgba);
    }
}

fn vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
    if len <= 0 || x < 0 || x >= w as i32 {
        return;
    }
    let y0 = y.max(0);
    let y1 = (y + len).min(h as i32);
    for py in y0..y1 {
        put_px(buf, w, h, x, py, rgba);
    }
}

fn draw_rect_1px(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    hline(buf, w, h, r.x, r.y, r.w, rgba);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, rgba);
    vline(buf, w, h, r.x, r.y, r.h, rgba);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, rgba);
}

#[inline]
fn luna_top_corner_inset(row: i32) -> i32 {
    match row {
        0 => 4,
        1 => 2,
        2 | 3 => 1,
        _ => 0,
    }
}

/// Evaluates an authentic Windows XP Bliss pixel at normalized `(u, v)` in `[0, 1]`.
///
/// Renders clear azure sky (`#2B6FD6 -> #5295EA -> #7AB4F5`), fluffy cumulus
/// clouds, a far rolling green hill (`#66B428 -> #4E9A2F`), and the sweeping
/// foreground sunlit XP hill (`#78BE20 -> #4E9A2F`).
fn sample_bliss_pixel(u: f32, v: f32) -> [u8; 4] {
    let sky_top = [0x2Bu8, 0x6F, 0xD6];
    let sky_mid = [0x52u8, 0x95, 0xEA];
    let sky_hor = [0x7Au8, 0xB4, 0xF5];

    let mut c = if v < 0.34 {
        blend_rgb(sky_top, sky_mid, v / 0.34)
    } else {
        blend_rgb(sky_mid, sky_hor, ((v - 0.34) / 0.26).clamp(0.0, 1.0))
    };

    const BLISS_CLOUDS: [(f32, f32, f32, f32); 8] = [
        (0.24, 0.22, 0.15, 0.075),
        (0.34, 0.20, 0.11, 0.065),
        (0.16, 0.25, 0.09, 0.055),
        (0.64, 0.18, 0.16, 0.070),
        (0.75, 0.22, 0.12, 0.060),
        (0.55, 0.23, 0.10, 0.055),
        (0.86, 0.30, 0.11, 0.050),
        (0.45, 0.33, 0.12, 0.045),
    ];

    if v < 0.56 {
        let mut cd = 0.0f32;
        for &(cx, cy, rx, ry) in &BLISS_CLOUDS {
            let dx = (u - cx) / rx;
            let dy = (v - cy) / ry;
            let d2 = dx * dx + dy * dy;
            if d2 < 1.0 {
                let puff = (1.0 - d2) * (1.0 - d2);
                cd = (cd + puff * 0.75).min(1.0);
            }
        }
        if cd > 0.001 {
            let ccol = blend_rgb(
                [0xFF, 0xFF, 0xFF],
                [0xDC, 0xEA, 0xF8],
                smoothstep(0.18, 0.40, v) * 0.5,
            );
            c = blend_rgb(c, ccol, cd * 0.88);
        }
    }

    // Far rolling hill.
    let ridge_far = 0.51 - 0.065 * (u * 3.6 + 0.35).sin() - 0.02 * (u * 7.2).cos();
    let far_mask = smoothstep(ridge_far - 0.012, ridge_far + 0.012, v);
    if far_mask > 0.001 {
        let depth = ((v - ridge_far) / 0.45).clamp(0.0, 1.0);
        let far_green = blend_rgb([0x66, 0xB4, 0x28], [0x4E, 0x9A, 0x2F], depth);
        c = blend_rgb(c, far_green, far_mask);
    }

    // Foreground sweeping sunlit XP hill.
    let dx = u - 0.32;
    let ridge_near = 0.57 + 0.06 * (u * 3.1 - 0.9).sin() + 0.05 * dx * dx;
    let near_mask = smoothstep(ridge_near - 0.014, ridge_near + 0.014, v);
    if near_mask > 0.001 {
        let depth = ((v - ridge_near) / 0.42).clamp(0.0, 1.0);
        let grass_wave = 0.5 + 0.5 * (u * 14.0 + v * 6.0).sin();
        let near_green = blend_rgb(
            [0x78, 0xBE, 0x20],
            [0x4E, 0x9A, 0x2F],
            (depth * 0.82 + grass_wave * 0.08).clamp(0.0, 1.0),
        );
        c = blend_rgb(c, near_green, near_mask);
    }

    [c[0], c[1], c[2], 0xFF]
}

/// Fills `rect` with the procedural Windows XP Bliss wallpaper.
fn draw_bliss_wallpaper(buf: &mut [u8], w: usize, h: usize, rect: PxRect) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    let denom_x = (rect.w - 1).max(1) as f32;
    let denom_y = (rect.h - 1).max(1) as f32;
    for dy in 0..rect.h {
        let py = rect.y + dy;
        if py < 0 || py >= h as i32 {
            continue;
        }
        let v = dy as f32 / denom_y;
        for dx in 0..rect.w {
            let px = rect.x + dx;
            if px < 0 || px >= w as i32 {
                continue;
            }
            let u = dx as f32 / denom_x;
            put_px(buf, w, h, px, py, sample_bliss_pixel(u, v));
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LunaCaptionButtonKind {
    Minimize,
    Maximize,
    Close,
    Help,
}

/// Draws an authentic 21x21 Windows XP Luna glossy caption button (blue gloss for
/// Minimize/Maximize/Help, crimson-red gloss for Close) with a 1px white rim,
/// upper specular dome, and crisp white glyph with 1px drop shadow.
fn draw_luna_caption_button_21x21(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    kind: LunaCaptionButtonKind,
) {
    let size = WINXP_LUNA_CAPTION_BTN_SIZE;
    let is_close = kind == LunaCaptionButtonKind::Close;
    let (tl, mid, br, gloss, corner_rim, shadow_col) = if is_close {
        (
            [0xF7, 0x9B, 0x82, 0xFF],
            WINXP_COLOR_CLOSE_BTN_FILL,
            [0x9D, 0x1E, 0x08, 0xFF],
            [0xFF, 0xC6, 0xB4, 0xFF],
            [0xF9, 0xC9, 0xBC, 0xFF],
            [0x7C, 0x1B, 0x0D, 0xFF],
        )
    } else {
        (
            [0x89, 0xB5, 0xFF, 0xFF],
            WINXP_COLOR_CAPTION_BTN_FILL,
            [0x0E, 0x37, 0xB5, 0xFF],
            [0xB2, 0xD2, 0xFF, 0xFF],
            [0xD4, 0xE4, 0xFF, 0xFF],
            WINXP_COLOR_CAPTION_SHADOW,
        )
    };

    for dy in 0..size {
        for dx in 0..size {
            // Rounded 21x21 corners: skip the 4 outer corner pixels.
            let at_x_edge = dx == 0 || dx == size - 1;
            let at_y_edge = dy == 0 || dy == size - 1;
            if at_x_edge && at_y_edge {
                continue;
            }
            let at_x_inner = dx == 1 || dx == size - 2;
            let at_y_inner = dy == 1 || dy == size - 2;
            let col = if at_x_edge || at_y_edge {
                WINXP_COLOR_CAPTION_TEXT
            } else if at_x_inner && at_y_inner {
                corner_rim
            } else {
                // Smooth diagonal glossy dome across interior 19x19.
                let fx = (dx - 1) as f32 / (size - 3) as f32;
                let fy = (dy - 1) as f32 / (size - 3) as f32;
                let diag = (fx * 0.35 + fy * 0.65).clamp(0.0, 1.0);
                let mut base = if diag < 0.45 {
                    lerp_rgba(tl, mid, diag / 0.45)
                } else {
                    lerp_rgba(mid, br, (diag - 0.45) / 0.55)
                };
                if dy <= 6 {
                    let g = (1.0 - (dy - 1) as f32 / 6.0) * 0.42;
                    base = lerp_rgba(base, gloss, g);
                }
                base
            };
            put_px(buf, w, h, x + dx, y + dy, col);
        }
    }

    // Crisp white glyph + 1px drop shadow.
    let draw_glyph = |buf: &mut [u8], ox: i32, oy: i32, col: [u8; 4]| match kind {
        LunaCaptionButtonKind::Minimize => {
            for gx in 5..=12 {
                put_px(buf, w, h, ox + gx, oy + 13, col);
                put_px(buf, w, h, ox + gx, oy + 14, col);
            }
        }
        LunaCaptionButtonKind::Maximize => {
            for gx in 5..=14 {
                put_px(buf, w, h, ox + gx, oy + 5, col);
                put_px(buf, w, h, ox + gx, oy + 6, col);
                put_px(buf, w, h, ox + gx, oy + 14, col);
            }
            for gy in 7..=13 {
                put_px(buf, w, h, ox + 5, oy + gy, col);
                put_px(buf, w, h, ox + 14, oy + gy, col);
            }
        }
        LunaCaptionButtonKind::Close => {
            for i in 0..9 {
                put_px(buf, w, h, ox + 6 + i, oy + 6 + i, col);
                put_px(buf, w, h, ox + 6 + i, oy + 7 + i, col);
                put_px(buf, w, h, ox + 14 - i, oy + 6 + i, col);
                put_px(buf, w, h, ox + 14 - i, oy + 7 + i, col);
            }
        }
        LunaCaptionButtonKind::Help => {
            for &(gx, gy) in &[
                (8, 5),
                (9, 5),
                (10, 5),
                (11, 5),
                (7, 6),
                (8, 6),
                (11, 6),
                (12, 6),
                (12, 7),
                (11, 8),
                (10, 9),
                (10, 10),
                (10, 11),
                (10, 13),
                (10, 14),
            ] {
                put_px(buf, w, h, ox + gx, oy + gy, col);
            }
        }
    };

    draw_glyph(buf, x + 1, y + 1, shadow_col);
    draw_glyph(buf, x, y, WINXP_COLOR_CAPTION_TEXT);
}

/// Draws a 16x16 Windows XP Explorer folder icon with golden gradient tabs and outline.
fn draw_xp_folder_icon_16(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let outline = [0x9C, 0x6F, 0x16, 0xFF];
    let tab_top = [0xFF, 0xE6, 0x8E, 0xFF];
    let body_top = [0xFF, 0xDC, 0x6E, 0xFF];
    let body_bot = [0xE6, 0xA8, 0x2E, 0xFF];
    // Folder tab
    hline(buf, w, h, x + 2, y + 2, 5, outline);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 2,
            y: y + 3,
            w: 5,
            h: 2,
        },
        tab_top,
    );
    // Folder body
    fill_vgrad(
        buf,
        w,
        h,
        PxRect {
            x: x + 2,
            y: y + 5,
            w: 12,
            h: 8,
        },
        body_top,
        body_bot,
    );
    draw_rect_1px(
        buf,
        w,
        h,
        PxRect {
            x: x + 1,
            y: y + 4,
            w: 14,
            h: 10,
        },
        outline,
    );
    hline(buf, w, h, x + 2, y + 5, 12, [0xFF, 0xF5, 0xC2, 0xFF]);
}

/// Draws the 4-pane Windows XP flag logo inside a `size x size` square.
fn draw_xp_flag_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, size: i32) {
    let half = (size / 2).max(2);
    let gap = 1;
    let red = [0xF2, 0x50, 0x22, 0xFF];
    let green = [0x7F, 0xBA, 0x00, 0xFF];
    let blue = [0x00, 0xA4, 0xEF, 0xFF];
    let yellow = [0xFF, 0xB9, 0x00, 0xFF];
    let p = (half - gap).max(2);
    // Slight wave skew characteristic of the XP flag.
    fill_rect(buf, w, h, PxRect { x, y, w: p, h: p }, red);
    fill_rect(buf, w, h, PxRect { x: x + p + gap, y: y + 1, w: p, h: p }, green);
    fill_rect(buf, w, h, PxRect { x, y: y + p + gap, w: p, h: p }, blue);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + p + gap,
            y: y + p + gap + 1,
            w: p,
            h: p,
        },
        yellow,
    );
}

/// Draws an authentic Windows XP Luna window frame: 30px 12-stop royal-blue titlebar
/// with 6px rounded top corners, 4px glossy royal-blue side/bottom borders, 16x16 icon,
/// bold drop-shadowed white caption text, and 21x21 glossy caption buttons.
#[allow(clippy::too_many_arguments)]
fn draw_winxp_luna_window_frame(
    buf: &mut [u8],
    w: usize,
    h: usize,
    win_r: PxRect,
    title: &str,
    show_min_max: bool,
    show_help: bool,
) {
    if win_r.w < 16 || win_r.h < WINXP_LUNA_TITLEBAR_HEIGHT + 4 {
        return;
    }

    // 30px 12-stop royal-blue Luna titlebar with 6px rounded top corners.
    for row in 0..WINXP_LUNA_TITLEBAR_HEIGHT {
        let inset = luna_top_corner_inset(row);
        let row_x = win_r.x + inset;
        let row_w = (win_r.w - inset * 2).max(0);
        let row_col = luna_titlebar_row_color(row);
        let py = win_r.y + row;
        if row == 0 {
            hline(buf, w, h, row_x, py, row_w, WINXP_COLOR_FRAME_OUTER);
        } else {
            hline(buf, w, h, row_x, py, row_w, row_col);
            // 1px dark outer rim along curved top corners and vertical sides.
            put_px(buf, w, h, row_x, py, WINXP_COLOR_FRAME_OUTER);
            if row_w > 1 {
                put_px(buf, w, h, row_x + row_w - 1, py, WINXP_COLOR_FRAME_OUTER);
            }
            if row == 1 && row_w > 4 {
                put_px(buf, w, h, row_x + 1, py, WINXP_COLOR_FRAME_OUTER);
                put_px(buf, w, h, row_x + row_w - 2, py, WINXP_COLOR_FRAME_OUTER);
            }
        }
    }

    // 4px glossy royal-blue left, right, and bottom window borders.
    let body_y = win_r.y + WINXP_LUNA_TITLEBAR_HEIGHT;
    let body_h = (win_r.h - WINXP_LUNA_TITLEBAR_HEIGHT).max(0);
    // Left 4px: outer #00138C, mid #0054E3 (2px), inner bevel #3D95FF
    vline(buf, w, h, win_r.x, body_y, body_h, WINXP_COLOR_FRAME_OUTER);
    vline(buf, w, h, win_r.x + 1, body_y, body_h, WINXP_COLOR_FRAME_MID);
    vline(buf, w, h, win_r.x + 2, body_y, body_h, WINXP_COLOR_FRAME_MID);
    vline(buf, w, h, win_r.x + 3, body_y, body_h, WINXP_COLOR_FRAME_INNER);
    // Right 4px: inner bevel #3D95FF, mid #0054E3 (2px), outer #00138C
    let rx = win_r.x + win_r.w - 1;
    vline(buf, w, h, rx, body_y, body_h, WINXP_COLOR_FRAME_OUTER);
    vline(buf, w, h, rx - 1, body_y, body_h, WINXP_COLOR_FRAME_MID);
    vline(buf, w, h, rx - 2, body_y, body_h, WINXP_COLOR_FRAME_MID);
    vline(buf, w, h, rx - 3, body_y, body_h, WINXP_COLOR_FRAME_INNER);
    // Bottom 4px: inner bevel #3D95FF, mid #0054E3 (2px), outer #00138C
    let by = win_r.y + win_r.h - 1;
    hline(buf, w, h, win_r.x, by, win_r.w, WINXP_COLOR_FRAME_OUTER);
    hline(buf, w, h, win_r.x + 1, by - 1, win_r.w - 2, WINXP_COLOR_FRAME_MID);
    hline(buf, w, h, win_r.x + 2, by - 2, win_r.w - 4, WINXP_COLOR_FRAME_MID);
    hline(buf, w, h, win_r.x + 3, by - 3, win_r.w - 6, WINXP_COLOR_FRAME_INNER);

    // 16x16 icon at (border_left + 4, 7) = (8, 7).
    let icon_x = win_r.x + WINXP_LUNA_FRAME_BORDER + 4;
    let icon_y = win_r.y + (WINXP_LUNA_TITLEBAR_HEIGHT - 16) / 2;
    draw_xp_folder_icon_16(buf, w, h, icon_x, icon_y);

    // Right-aligned 21x21 glossy caption buttons at y = 5, 2px gap.
    let btn_y = win_r.y + WINXP_LUNA_CAPTION_BTN_TOP;
    let close_x = win_r.x + win_r.w - 6 - WINXP_LUNA_CAPTION_BTN_SIZE;
    let mut left_of_buttons = close_x - 4;
    if close_x > win_r.x + 40 {
        draw_luna_caption_button_21x21(buf, w, h, close_x, btn_y, LunaCaptionButtonKind::Close);
    }
    if show_min_max {
        let max_x = close_x - WINXP_LUNA_CAPTION_BTN_GAP - WINXP_LUNA_CAPTION_BTN_SIZE;
        let min_x = max_x - WINXP_LUNA_CAPTION_BTN_GAP - WINXP_LUNA_CAPTION_BTN_SIZE;
        if max_x > win_r.x + 40 {
            draw_luna_caption_button_21x21(buf, w, h, max_x, btn_y, LunaCaptionButtonKind::Maximize);
            left_of_buttons = max_x - 4;
        }
        if min_x > win_r.x + 40 {
            draw_luna_caption_button_21x21(buf, w, h, min_x, btn_y, LunaCaptionButtonKind::Minimize);
            left_of_buttons = min_x - 4;
        }
    } else if show_help {
        let help_x = close_x - WINXP_LUNA_CAPTION_BTN_GAP - WINXP_LUNA_CAPTION_BTN_SIZE;
        if help_x > win_r.x + 40 {
            draw_luna_caption_button_21x21(buf, w, h, help_x, btn_y, LunaCaptionButtonKind::Help);
            left_of_buttons = help_x - 4;
        }
    }

    // Authentic Trebuchet MS Bold 10pt (13px) white caption text with 1px #0A1883 drop shadow.
    let title_x = win_r.x + WINXP_LUNA_FRAME_BORDER + 24;
    let title_y = win_r.y + 8;
    let title_style = TextStyle::bold(13.0);
    if left_of_buttons > title_x + 8 {
        draw_text_rgba32(
            buf,
            w,
            title_x + 1,
            title_y + 1,
            title,
            WINXP_COLOR_CAPTION_SHADOW,
            title_style,
            left_of_buttons,
        );
        draw_text_rgba32(
            buf,
            w,
            title_x,
            title_y,
            title,
            WINXP_COLOR_CAPTION_TEXT,
            title_style,
            left_of_buttons,
        );
    }
}

/// Draws a full Windows XP Luna Explorer window (30px 12-stop royal-blue titlebar,
/// 21x21 glossy Min/Max/Close buttons, Luna menu bar, XP toolbar, Address bar,
/// left blue Common Tasks pane, and white folder view).
fn draw_winxp_explorer_window(
    buf: &mut [u8],
    w: usize,
    h: usize,
    _exp: &WinXpExplorerRecomp,
    win_r: PxRect,
) {
    let client_r = PxRect {
        x: win_r.x + WINXP_LUNA_FRAME_BORDER,
        y: win_r.y + WINXP_LUNA_TITLEBAR_HEIGHT,
        w: (win_r.w - WINXP_LUNA_FRAME_BORDER * 2).max(0),
        h: (win_r.h - WINXP_LUNA_TITLEBAR_HEIGHT - WINXP_LUNA_FRAME_BORDER).max(0),
    };
    fill_rect(buf, w, h, client_r, WINXP_COLOR_3DFACE);
    let title = load_string(509).unwrap_or("Windows Explorer");
    draw_winxp_luna_window_frame(buf, w, h, win_r, title, true, false);

    if client_r.w < 40 || client_r.h < 40 {
        return;
    }

    // Luna Menu Bar (20px)
    let menu_r = PxRect {
        x: client_r.x,
        y: client_r.y,
        w: client_r.w,
        h: 20,
    };
    fill_rect(buf, w, h, menu_r, WINXP_COLOR_3DFACE);
    hline(buf, w, h, menu_r.x, menu_r.y + menu_r.h - 1, menu_r.w, [0xD8, 0xD2, 0xBD, 0xFF]);
    let mut mx = menu_r.x + 8;
    let menu_style = TextStyle::regular(11.0);
    for label in ["File", "Edit", "View", "Favorites", "Tools", "Help"] {
        let tw = measure_text_px(label, menu_style);
        if mx + tw + 6 > menu_r.x + menu_r.w - 4 {
            break;
        }
        draw_text_rgba32(
            buf,
            w,
            mx,
            menu_r.y + 5,
            label,
            WINXP_COLOR_WINDOW_TEXT,
            menu_style,
            menu_r.x + menu_r.w - 4,
        );
        mx += tw + 14;
    }

    // Standard Buttons Toolbar (28px)
    let tb_r = PxRect {
        x: client_r.x,
        y: menu_r.y + menu_r.h,
        w: client_r.w,
        h: 28,
    };
    if tb_r.y + tb_r.h <= client_r.y + client_r.h {
        fill_vgrad(
            buf,
            w,
            h,
            tb_r,
            [0xF9, 0xF8, 0xF3, 0xFF],
            [0xE6, 0xE3, 0xD4, 0xFF],
        );
        hline(buf, w, h, tb_r.x, tb_r.y + tb_r.h - 1, tb_r.w, [0xD0, 0xCC, 0xB8, 0xFF]);
        // Green glossy Back button circle
        let bx = tb_r.x + 10;
        let by = tb_r.y + 5;
        fill_vgrad(
            buf,
            w,
            h,
            PxRect { x: bx, y: by, w: 18, h: 18 },
            [0x65, 0xC8, 0x45, 0xFF],
            [0x26, 0x8A, 0x26, 0xFF],
        );
        draw_rect_1px(buf, w, h, PxRect { x: bx, y: by, w: 18, h: 18 }, [0x1C, 0x6B, 0x1C, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            bx + 24,
            tb_r.y + 9,
            "Back   Search   Folders",
            WINXP_COLOR_WINDOW_TEXT,
            menu_style,
            tb_r.x + tb_r.w - 6,
        );
    }

    // Explorer content area: left Luna Blue Common Tasks pane + right white file list.
    let body_top = tb_r.y + tb_r.h;
    let body_h = (client_r.y + client_r.h - body_top - 18).max(0);
    if body_h > 20 {
        let task_w = (client_r.w / 3).clamp(110, 170).min(client_r.w / 2);
        let task_r = PxRect {
            x: client_r.x,
            y: body_top,
            w: task_w,
            h: body_h,
        };
        fill_vgrad(
            buf,
            w,
            h,
            task_r,
            [0x7B, 0xA2, 0xE7, 0xFF],
            [0x63, 0x75, 0xD6, 0xFF],
        );
        // Rounded task card inside left pane
        if task_r.w > 24 && task_r.h > 56 {
            let card_r = PxRect {
                x: task_r.x + 10,
                y: task_r.y + 10,
                w: task_r.w - 20,
                h: (task_r.h - 20).min(88),
            };
            let hdr_r = PxRect {
                x: card_r.x,
                y: card_r.y,
                w: card_r.w,
                h: 20,
            };
            fill_vgrad(
                buf,
                w,
                h,
                hdr_r,
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0xC6, 0xD3, 0xF7, 0xFF],
            );
            draw_text_rgba32(
                buf,
                w,
                hdr_r.x + 8,
                hdr_r.y + 5,
                "System Tasks",
                [0x21, 0x5D, 0xC6, 0xFF],
                TextStyle::bold(10.0),
                hdr_r.x + hdr_r.w - 4,
            );
            let card_body = PxRect {
                x: card_r.x,
                y: card_r.y + 20,
                w: card_r.w,
                h: (card_r.h - 20).max(0),
            };
            fill_rect(buf, w, h, card_body, [0xD6, 0xDF, 0xF7, 0xFF]);
            draw_rect_1px(buf, w, h, card_r, WINXP_COLOR_WINDOW);
            if card_body.h >= 24 {
                draw_text_rgba32(
                    buf,
                    w,
                    card_body.x + 8,
                    card_body.y + 8,
                    "View system info",
                    [0x21, 0x5D, 0xC6, 0xFF],
                    TextStyle::regular(10.0),
                    card_body.x + card_body.w - 4,
                );
            }
        }

        // Right white file list view.
        let list_r = PxRect {
            x: client_r.x + task_w,
            y: body_top,
            w: (client_r.w - task_w).max(0),
            h: body_h,
        };
        fill_rect(buf, w, h, list_r, WINXP_COLOR_WINDOW);
        vline(buf, w, h, list_r.x, list_r.y, list_r.h, WINXP_COLOR_CTRL_BORDER);
        if list_r.w > 60 && list_r.h > 40 {
            draw_xp_folder_icon_16(buf, w, h, list_r.x + 14, list_r.y + 14);
            draw_text_rgba32(
                buf,
                w,
                list_r.x + 36,
                list_r.y + 17,
                "Local Disk (C:)",
                WINXP_COLOR_WINDOW_TEXT,
                menu_style,
                list_r.x + list_r.w - 8,
            );
        }
    }

    // Status bar (18px) at bottom of client area.
    let status_r = PxRect {
        x: client_r.x,
        y: client_r.y + client_r.h - 18,
        w: client_r.w,
        h: 18,
    };
    fill_rect(buf, w, h, status_r, WINXP_COLOR_3DFACE);
    hline(buf, w, h, status_r.x, status_r.y, status_r.w, [0xD0, 0xCC, 0xB8, 0xFF]);
    draw_text_rgba32(
        buf,
        w,
        status_r.x + 6,
        status_r.y + 4,
        "My Computer",
        WINXP_COLOR_WINDOW_TEXT,
        TextStyle::regular(10.0),
        status_r.x + status_r.w - 6,
    );
}

/// Draws the authentic 30px Windows XP Luna Blue taskbar with glossy royal-blue
/// vertical gradient, green rounded Start button (`98x30`), optional Quick Launch
/// band, Luna taskband button, and light-blue notification area with clock.
fn draw_winxp_taskbar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    exp: &WinXpExplorerRecomp,
    taskbar_y: i32,
    show_task_button: bool,
) {
    let wi = w as i32;
    let tb_h = WINXP_LUNA_TASKBAR_HEIGHT.min((h as i32 - taskbar_y).max(0));
    if tb_h <= 0 || wi <= 0 {
        return;
    }

    // 5-stop glossy royal-blue taskbar vertical gradient.
    let tb_stops: [(f32, [u8; 4]); 5] = [
        (0.0, WINXP_COLOR_TASKBAR_TOP_EDGE),
        (0.10, WINXP_COLOR_TASKBAR_HIGHLIGHT),
        (0.26, WINXP_COLOR_TASKBAR_BODY_TOP),
        (0.83, WINXP_COLOR_TASKBAR_BODY_MID),
        (1.0, WINXP_COLOR_TASKBAR_SHADOW),
    ];
    let denom = (tb_h - 1).max(1) as f32;
    for row in 0..tb_h {
        let t = row as f32 / denom;
        let mut col = tb_stops[4].1;
        for pair in tb_stops.windows(2) {
            if t >= pair[0].0 && t <= pair[1].0 {
                let local = (t - pair[0].0) / (pair[1].0 - pair[0].0).max(0.0001);
                col = lerp_rgba(pair[0].1, pair[1].1, local);
                break;
            }
        }
        hline(buf, w, h, 0, taskbar_y + row, wi, col);
    }

    // Authentic green glossy Start button (98x30, rounded right-edge bevel, top specular gradient).
    let start_w = WINXP_LUNA_START_BTN_WIDTH.min(wi);
    let pressed = exp.start_menu_open;
    let (s_top_spec, s_top, s_mid, s_bot, s_bot_inner, s_right_hi, s_right_mid, s_bevel) =
        if pressed {
            (
                [0x4A, 0x9C, 0x4A, 0xFF],
                [0x24, 0x73, 0x24, 0xFF],
                [0x1E, 0x6A, 0x1E, 0xFF],
                [0x15, 0x5E, 0x15, 0xFF],
                [0x12, 0x52, 0x12, 0xFF],
                [0x39, 0x8A, 0x39, 0xFF],
                [0x19, 0x5A, 0x19, 0xFF],
                [0x0F, 0x45, 0x0F, 0xFF],
            )
        } else {
            (
                [0x9A, 0xE2, 0x9A, 0xFF],
                [0x3E, 0xA4, 0x3E, 0xFF],
                [0x2C, 0x8D, 0x2C, 0xFF],
                [0x1D, 0x7E, 0x1D, 0xFF],
                [0x17, 0x68, 0x17, 0xFF],
                [0x6E, 0xC8, 0x6E, 0xFF],
                [0x1E, 0x6B, 0x1E, 0xFF],
                [0x13, 0x59, 0x13, 0xFF],
            )
        };
    for row in 0..tb_h {
        let t = row as f32 / denom;
        // Rounded right-hand curve on the XP green Start pill.
        let dist_mid = ((row as f32 - tb_h as f32 * 0.5).abs() / (tb_h as f32 * 0.5)).min(1.0);
        let right_trim = (dist_mid * dist_mid * 9.0).round() as i32;
        let span = (start_w - right_trim).max(0);
        let col = if row == 0 || row == tb_h - 1 {
            s_bevel
        } else if row <= 5 {
            // Smooth top specular highlight gradient tapering into the upper green body.
            let spec_t = (row - 1) as f32 / 4.0;
            lerp_rgba(s_top_spec, s_top, spec_t)
        } else if row == tb_h - 2 {
            s_bot_inner
        } else if t < 0.55 {
            lerp_rgba(s_top, s_mid, ((t - 0.16) / 0.39).clamp(0.0, 1.0))
        } else {
            lerp_rgba(s_mid, s_bot, ((t - 0.55) / 0.45).clamp(0.0, 1.0))
        };
        hline(buf, w, h, 0, taskbar_y + row, span, col);
        // Authentic 3-layer rounded right-edge bevel (inner specular rim, mid transition, dark outer).
        if row > 0 && row < tb_h - 1 {
            if span > 3 {
                put_px(
                    buf,
                    w,
                    h,
                    span - 3,
                    taskbar_y + row,
                    lerp_rgba(col, s_right_hi, 0.45),
                );
            }
            if span > 2 {
                put_px(buf, w, h, span - 2, taskbar_y + row, s_right_mid);
            }
        }
        if span > 1 {
            put_px(buf, w, h, span - 1, taskbar_y + row, s_bevel);
        }
    }
    let shift = i32::from(pressed);
    if start_w >= 64 {
        draw_xp_flag_icon(
            buf,
            w,
            h,
            10 + shift,
            taskbar_y + ((tb_h - 14) / 2).max(2) + shift,
            14,
        );
        let start_label = load_string(578).unwrap_or("start");
        let start_style = TextStyle::new(14.0, true, true, false);
        let tx = 30 + shift;
        let ty = taskbar_y + ((tb_h - 14) / 2).max(2) + shift;
        draw_text_rgba32(
            buf,
            w,
            tx + 1,
            ty + 1,
            start_label,
            WINXP_COLOR_START_SHADOW,
            start_style,
            start_w - 8,
        );
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            start_label,
            WINXP_COLOR_CAPTION_TEXT,
            start_style,
            start_w - 8,
        );
    }

    // Light-blue glossy Notification Area / System Tray on the right.
    let clock_visible = exp.show_clock() && exp.tray_clock_hwnd.visible;
    let clock_text = exp.tray_clock_hwnd.text.as_str();
    let clock_style = TextStyle::regular(11.0);
    let clock_w = if clock_visible {
        measure_text_px(clock_text, clock_style)
    } else {
        0
    };
    let chevron_extra = if exp.hide_inactive_icons { 14 } else { 0 };
    let tray_w = (if clock_visible {
        (clock_w + 30 + chevron_extra).max(76)
    } else {
        28 + chevron_extra
    })
    .min((wi - start_w - 6).max(0));
    let tray_x = wi - tray_w;

    if tray_w >= 20 {
        for row in 0..tb_h {
            let col = if row == 0 {
                WINXP_COLOR_TRAY_DIVIDER
            } else if row == 1 {
                WINXP_COLOR_TRAY_TOP
            } else {
                lerp_rgba(
                    WINXP_COLOR_TRAY_BODY_TOP,
                    WINXP_COLOR_TRAY_BODY_BOT,
                    row as f32 / denom,
                )
            };
            hline(buf, w, h, tray_x, taskbar_y + row, tray_w, col);
        }
        vline(buf, w, h, tray_x, taskbar_y, tb_h, WINXP_COLOR_TRAY_DIVIDER);
        vline(buf, w, h, tray_x + 1, taskbar_y + 1, tb_h - 1, WINXP_COLOR_TRAY_TOP);

        // Inactive-icon chevron when hide_inactive_icons is enabled.
        let mut cursor_x = tray_x + 5;
        if exp.hide_inactive_icons && tray_w >= 36 {
            let cy = taskbar_y + tb_h / 2;
            for i in 0..4 {
                put_px(buf, w, h, cursor_x + i, cy - i, WINXP_COLOR_CAPTION_TEXT);
                put_px(buf, w, h, cursor_x + i, cy + i, WINXP_COLOR_CAPTION_TEXT);
            }
            cursor_x += 12;
        }
        // Mini tray volume speaker glyph.
        let sy = taskbar_y + (tb_h - 8) / 2;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: cursor_x,
                y: sy + 2,
                w: 3,
                h: 4,
            },
            [0xE6, 0xF2, 0xFF, 0xFF],
        );
        vline(buf, w, h, cursor_x + 3, sy + 1, 6, [0xE6, 0xF2, 0xFF, 0xFF]);
        vline(buf, w, h, cursor_x + 4, sy, 8, [0xE6, 0xF2, 0xFF, 0xFF]);
        cursor_x += 10;

        if clock_visible && tray_w >= 46 {
            draw_text_rgba32(
                buf,
                w,
                cursor_x + 2,
                taskbar_y + ((tb_h - 10) / 2).max(4),
                clock_text,
                WINXP_COLOR_CAPTION_TEXT,
                clock_style,
                wi - 4,
            );
        }
    }

    // Optional Quick Launch bar between Start button and TaskBand.
    let mut task_x = start_w + 6;
    if exp.show_quick_launch && tray_x - task_x > 64 {
        // Etched gripper dots
        for gy in (taskbar_y + 6..taskbar_y + tb_h - 6).step_by(3) {
            put_px(buf, w, h, task_x, gy, [0x17, 0x44, 0xA4, 0xFF]);
            put_px(buf, w, h, task_x + 1, gy + 1, [0x6D, 0xA8, 0xF5, 0xFF]);
        }
        draw_xp_folder_icon_16(buf, w, h, task_x + 6, taskbar_y + (tb_h - 16) / 2);
        task_x += 28;
    }

    // Active Luna Blue taskband button.
    let task_max_w = tray_x - task_x - 6;
    if show_task_button && task_max_w >= 80 {
        let btn_r = PxRect {
            x: task_x,
            y: taskbar_y + 3,
            w: task_max_w.min(168),
            h: (tb_h - 6).max(16),
        };
        let active = !exp.start_menu_open;
        let (b_top, b_bot) = if active {
            ([0x1B, 0x4E, 0xB5, 0xFF], [0x24, 0x5E, 0xDC, 0xFF])
        } else {
            ([0x4C, 0x90, 0xF8, 0xFF], [0x2B, 0x6F, 0xE2, 0xFF])
        };
        fill_vgrad(buf, w, h, btn_r, b_top, b_bot);
        draw_rect_1px(buf, w, h, btn_r, [0x17, 0x44, 0xA4, 0xFF]);
        hline(
            buf,
            w,
            h,
            btn_r.x + 1,
            btn_r.y + 1,
            btn_r.w - 2,
            if active {
                [0x15, 0x3D, 0x96, 0xFF]
            } else {
                [0x76, 0xB0, 0xFF, 0xFF]
            },
        );
        draw_xp_folder_icon_16(buf, w, h, btn_r.x + 5, btn_r.y + (btn_r.h - 16) / 2);
        let title = load_string(509).unwrap_or("Windows Explorer");
        draw_text_rgba32(
            buf,
            w,
            btn_r.x + 24,
            btn_r.y + ((btn_r.h - 10) / 2).max(2),
            title,
            WINXP_COLOR_CAPTION_TEXT,
            TextStyle::regular(11.0),
            btn_r.x + btn_r.w - 5,
        );
    }
}

/// Draws the authentic 2-column Windows XP Luna Start Menu (`DV2ControlHost`,
/// `380x440`):
/// - 54px glossy royal-blue user header with 48x48 framed avatar and drop-shadowed username
/// - Left white (`#FFFFFF`) column: pinned Internet/E-mail, MFU program list, and
///   "All Programs" strip with green triangular arrow
/// - Right light-blue (`#D3E5FA`) column with 1px `#95BDEE` divider: My Documents,
///   My Recent Documents, My Pictures, My Music, My Computer, Control Panel,
///   Connect To, Printers and Faxes, Help and Support, Search, Run
/// - 42px glossy royal-blue footer with Log Off and Turn Off Computer buttons
fn draw_winxp_start_panel_2col(
    buf: &mut [u8],
    w: usize,
    h: usize,
    exp: &WinXpExplorerRecomp,
    taskbar_y: i32,
) {
    let wi = w as i32;
    let panel_w = WINXP_LUNA_START_PANEL_WIDTH.min(wi.max(1));
    let panel_h = 440.min(taskbar_y.max(140));
    let panel_r = PxRect {
        x: 0,
        y: (taskbar_y - panel_h).max(0),
        w: panel_w,
        h: panel_h,
    };

    let header_h = WINXP_LUNA_START_HEADER_HEIGHT.min((panel_r.h / 3).max(28));
    let footer_h = WINXP_LUNA_START_FOOTER_HEIGHT.min((panel_r.h / 4).max(24));
    let body_y = panel_r.y + header_h;
    let body_h = (panel_r.h - header_h - footer_h).max(0);
    let left_w = panel_r.w / 2;
    let right_w = panel_r.w - left_w;

    // 1. Glossy royal-blue user header (54px) with 6px rounded top corners.
    for row in 0..header_h {
        let inset = luna_top_corner_inset(row);
        let rx = panel_r.x + inset;
        let rw = (panel_r.w - inset * 2).max(0);
        let py = panel_r.y + row;
        if row == 0 {
            hline(buf, w, h, rx, py, rw, WINXP_COLOR_START_OUTER_FRAME);
        } else {
            let t = row as f32 / (header_h - 1).max(1) as f32;
            let mut col = lerp_rgba(
                WINXP_COLOR_START_HEADER_TOP,
                WINXP_COLOR_START_HEADER_BOT,
                t,
            );
            if row <= 3 {
                col = lerp_rgba(col, [0x76, 0xB2, 0xFF, 0xFF], 0.55 - row as f32 * 0.12);
            }
            hline(buf, w, h, rx, py, rw, col);
            put_px(buf, w, h, rx, py, WINXP_COLOR_START_OUTER_FRAME);
            if rw > 1 {
                put_px(buf, w, h, rx + rw - 1, py, WINXP_COLOR_START_OUTER_FRAME);
            }
        }
    }

    // Warm XP Luna orange accent line at the bottom of the user header.
    if panel_r.w > 8 {
        let accent_y = panel_r.y + header_h - 1;
        for dx in 2..(panel_r.w - 2) {
            let u = dx as f32 / (panel_r.w - 4).max(1) as f32;
            let edge_fade = (1.0 - (u * 2.0 - 1.0).abs()).clamp(0.0, 1.0);
            let col = lerp_rgba(
                WINXP_COLOR_START_HEADER_BOT,
                WINXP_COLOR_START_ORANGE_ACCENT,
                edge_fade,
            );
            put_px(buf, w, h, panel_r.x + dx, accent_y, col);
        }
    }

    // 48x48 user avatar tile with 2px white frame + user name.
    let av_size = WINXP_LUNA_START_AVATAR_SIZE.min((header_h - 6).max(16));
    let av_r = PxRect {
        x: panel_r.x + 6,
        y: panel_r.y + (header_h - av_size) / 2,
        w: av_size,
        h: av_size,
    };
    fill_vgrad(
        buf,
        w,
        h,
        av_r,
        [0x8D, 0xC4, 0xF7, 0xFF],
        [0x3E, 0x7A, 0xC6, 0xFF],
    );
    // Stylized XP user silhouette inside avatar tile
    if av_r.w >= 24 {
        let cx = av_r.x + av_r.w / 2;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: cx - 6,
                y: av_r.y + 8,
                w: 12,
                h: 12,
            },
            [0xF6, 0xD2, 0xA8, 0xFF],
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: cx - 12,
                y: av_r.y + 22,
                w: 24,
                h: (av_r.h - 26).max(6),
            },
            [0xE8, 0x6C, 0x24, 0xFF],
        );
    }
    draw_rect_1px(buf, w, h, av_r, WINXP_COLOR_START_OUTER_FRAME);
    draw_rect_1px(
        buf,
        w,
        h,
        PxRect {
            x: av_r.x + 1,
            y: av_r.y + 1,
            w: av_r.w - 2,
            h: av_r.h - 2,
        },
        WINXP_COLOR_CAPTION_TEXT,
    );
    draw_rect_1px(
        buf,
        w,
        h,
        PxRect {
            x: av_r.x + 2,
            y: av_r.y + 2,
            w: av_r.w - 4,
            h: av_r.h - 4,
        },
        WINXP_COLOR_CAPTION_TEXT,
    );

    let uname_x = av_r.x + av_r.w + 10;
    let uname_y = panel_r.y + (header_h - 14) / 2;
    let uname_style = TextStyle::bold(14.0);
    draw_text_rgba32(
        buf,
        w,
        uname_x + 1,
        uname_y + 1,
        "Administrator",
        [0x09, 0x42, 0x8B, 0xFF],
        uname_style,
        panel_r.x + panel_r.w - 8,
    );
    draw_text_rgba32(
        buf,
        w,
        uname_x,
        uname_y,
        "Administrator",
        WINXP_COLOR_CAPTION_TEXT,
        uname_style,
        panel_r.x + panel_r.w - 8,
    );

    // 2. Two-column body: Left white (#FFFFFF) + Right Luna light-blue (#D3E5FA).
    let left_col = PxRect {
        x: panel_r.x + 2,
        y: body_y,
        w: (left_w - 2).max(0),
        h: body_h,
    };
    let right_col = PxRect {
        x: panel_r.x + left_w,
        y: body_y,
        w: (right_w - 2).max(0),
        h: body_h,
    };
    fill_rect(buf, w, h, left_col, WINXP_COLOR_START_LEFT_BG);
    fill_rect(buf, w, h, right_col, WINXP_COLOR_START_RIGHT_BG);
    // 1px #95BDEE vertical column divider between left white and right light-blue panes.
    vline(
        buf,
        w,
        h,
        right_col.x,
        body_y,
        body_h,
        WINXP_COLOR_START_RIGHT_BORDER,
    );

    // Left column items: Pinned Internet & E-mail + MFU list + All Programs bar.
    let all_progs_h = 30.min(body_h);
    let left_limit_y = body_y + body_h - all_progs_h;
    let mut ly = body_y + 8;
    let row_h = if exp.start_large_mfu_icons { 32 } else { 22 };

    if exp.show_internet_on_start && ly + 28 <= left_limit_y {
        // Blue Internet Explorer globe icon
        fill_vgrad(
            buf,
            w,
            h,
            PxRect { x: left_col.x + 8, y: ly + 4, w: 18, h: 18 },
            [0x4A, 0xB3, 0xFF, 0xFF],
            [0x15, 0x5E, 0xC8, 0xFF],
        );
        draw_text_rgba32(
            buf,
            w,
            left_col.x + 32,
            ly + 3,
            load_string(7024).unwrap_or("Internet"),
            WINXP_COLOR_START_LEFT_TEXT,
            TextStyle::bold(11.0),
            left_col.x + left_col.w - 6,
        );
        draw_text_rgba32(
            buf,
            w,
            left_col.x + 32,
            ly + 15,
            "Internet Explorer",
            [0x80, 0x80, 0x80, 0xFF],
            TextStyle::regular(10.0),
            left_col.x + left_col.w - 6,
        );
        ly += 30;
    }

    if exp.show_email_on_start && ly + 28 <= left_limit_y {
        // Envelope icon for Outlook Express
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: left_col.x + 8, y: ly + 6, w: 18, h: 13 },
            [0xF7, 0xF5, 0xE6, 0xFF],
        );
        draw_rect_1px(
            buf,
            w,
            h,
            PxRect { x: left_col.x + 8, y: ly + 6, w: 18, h: 13 },
            [0x31, 0x6A, 0xC5, 0xFF],
        );
        draw_text_rgba32(
            buf,
            w,
            left_col.x + 32,
            ly + 3,
            load_string(7025).unwrap_or("E-mail"),
            WINXP_COLOR_START_LEFT_TEXT,
            TextStyle::bold(11.0),
            left_col.x + left_col.w - 6,
        );
        draw_text_rgba32(
            buf,
            w,
            left_col.x + 32,
            ly + 15,
            "Outlook Express",
            [0x80, 0x80, 0x80, 0xFF],
            TextStyle::regular(10.0),
            left_col.x + left_col.w - 6,
        );
        ly += 30;
    }

    // Horizontal separator between pinned items and MFU list.
    if ly + 6 < left_limit_y {
        hline(
            buf,
            w,
            h,
            left_col.x + 10,
            ly + 2,
            (left_col.w - 20).max(0),
            [0xD3, 0xD3, 0xD3, 0xFF],
        );
        ly += 8;
    }

    for prog in exp.mfu_programs.iter().take(exp.start_min_mfu as usize) {
        if ly + row_h > left_limit_y {
            break;
        }
        draw_xp_folder_icon_16(buf, w, h, left_col.x + 9, ly + ((row_h - 16) / 2).max(1));
        draw_text_rgba32(
            buf,
            w,
            left_col.x + 32,
            ly + ((row_h - 10) / 2).max(2),
            prog,
            WINXP_COLOR_START_LEFT_TEXT,
            TextStyle::regular(11.0),
            left_col.x + left_col.w - 6,
        );
        ly += row_h;
    }

    // "All Programs" footer strip at the bottom of the left white column.
    if all_progs_h >= 18 {
        hline(
            buf,
            w,
            h,
            left_col.x + 10,
            left_limit_y,
            (left_col.w - 20).max(0),
            [0xD3, 0xD3, 0xD3, 0xFF],
        );
        let all_label = load_string(8226)
            .unwrap_or("All Programs")
            .replace('&', "");
        let all_style = TextStyle::bold(11.0);
        let tw = measure_text_px(&all_label, all_style);
        let ax = left_col.x + ((left_col.w - tw - 16) / 2).max(10);
        let ay = left_limit_y + ((all_progs_h - 10) / 2).max(3);
        draw_text_rgba32(
            buf,
            w,
            ax,
            ay,
            &all_label,
            WINXP_COLOR_START_LEFT_TEXT,
            all_style,
            left_col.x + left_col.w - 18,
        );
        // Authentic green triangular All Programs arrow (#3C9F3C).
        let arrow_x = (ax + tw + 6).min(left_col.x + left_col.w - 14);
        let arrow_cy = left_limit_y + all_progs_h / 2;
        for col_i in 0..6 {
            let half = 5 - col_i;
            for dy in -half..=half {
                put_px(
                    buf,
                    w,
                    h,
                    arrow_x + col_i,
                    arrow_cy + dy,
                    WINXP_COLOR_START_ALL_PROGS_ARROW,
                );
            }
        }
    }

    // Right column (#D3E5FA): shell folders + system places + utilities.
    let mut ry = body_y + 8;
    let right_limit_y = body_y + body_h - 6;
    let mut places: Vec<(&str, bool)> = vec![("My Documents", true)];
    if exp.start_show_recent_docs {
        places.push(("My Recent Documents", true));
    }
    places.extend_from_slice(&[
        ("My Pictures", true),
        ("My Music", true),
        ("My Computer", true),
        ("---", false),
        ("Control Panel", false),
        ("Connect To", false),
        ("Printers and Faxes", false),
        ("---", false),
        ("Help and Support", false),
        ("Search", false),
        ("Run...", false),
    ]);

    for (label, bold) in places {
        if label == "---" {
            if ry + 6 < right_limit_y {
                hline(
                    buf,
                    w,
                    h,
                    right_col.x + 10,
                    ry + 2,
                    (right_col.w - 20).max(0),
                    WINXP_COLOR_START_RIGHT_BORDER,
                );
                ry += 7;
            }
            continue;
        }
        if ry + 22 > right_limit_y {
            break;
        }
        draw_xp_folder_icon_16(buf, w, h, right_col.x + 8, ry + 3);
        draw_text_rgba32(
            buf,
            w,
            right_col.x + 28,
            ry + 6,
            label,
            WINXP_COLOR_START_RIGHT_TEXT,
            if bold {
                TextStyle::bold(11.0)
            } else {
                TextStyle::regular(11.0)
            },
            right_col.x + right_col.w - 6,
        );
        ry += 22;
    }

    // 3. Glossy royal-blue Log Off / Turn Off Computer footer (42px).
    let footer_r = PxRect {
        x: panel_r.x,
        y: panel_r.y + panel_r.h - footer_h,
        w: panel_r.w,
        h: footer_h,
    };
    fill_vgrad(
        buf,
        w,
        h,
        footer_r,
        WINXP_COLOR_START_HEADER_BOT,
        WINXP_COLOR_START_HEADER_TOP,
    );
    hline(
        buf,
        w,
        h,
        footer_r.x + 1,
        footer_r.y,
        footer_r.w - 2,
        [0x6A, 0xA2, 0xF5, 0xFF],
    );

    if footer_r.w >= 200 {
        let fy = footer_r.y + (footer_r.h - 18) / 2;
        // Turn Off Computer (crimson button) on the right
        let shut_x = footer_r.x + footer_r.w - 134;
        fill_vgrad(
            buf,
            w,
            h,
            PxRect { x: shut_x, y: fy, w: 18, h: 18 },
            [0xF4, 0x7A, 0x5B, 0xFF],
            [0xC2, 0x2F, 0x16, 0xFF],
        );
        draw_rect_1px(buf, w, h, PxRect { x: shut_x, y: fy, w: 18, h: 18 }, WINXP_COLOR_CAPTION_TEXT);
        draw_text_rgba32(
            buf,
            w,
            shut_x + 23,
            fy + 4,
            "Turn Off Computer",
            WINXP_COLOR_CAPTION_TEXT,
            TextStyle::regular(11.0),
            footer_r.x + footer_r.w - 6,
        );

        // Log Off (amber key button) to the left of Turn Off Computer
        let log_x = shut_x - 74;
        if log_x > footer_r.x + 8 {
            fill_vgrad(
                buf,
                w,
                h,
                PxRect { x: log_x, y: fy, w: 18, h: 18 },
                [0xFF, 0xCE, 0x45, 0xFF],
                [0xD8, 0x8C, 0x10, 0xFF],
            );
            draw_rect_1px(
                buf,
                w,
                h,
                PxRect { x: log_x, y: fy, w: 18, h: 18 },
                WINXP_COLOR_CAPTION_TEXT,
            );
            draw_text_rgba32(
                buf,
                w,
                log_x + 23,
                fy + 4,
                "Log Off",
                WINXP_COLOR_CAPTION_TEXT,
                TextStyle::regular(11.0),
                shut_x - 4,
            );
        }
    }

    // Crisp outer 2px Luna frame on left, right, and bottom of Start Panel.
    vline(buf, w, h, panel_r.x, body_y, body_h + footer_h, WINXP_COLOR_START_OUTER_FRAME);
    vline(buf, w, h, panel_r.x + 1, body_y, body_h + footer_h, WINXP_COLOR_TASKBAR_BODY_TOP);
    vline(
        buf,
        w,
        h,
        panel_r.x + panel_r.w - 1,
        body_y,
        body_h + footer_h,
        WINXP_COLOR_START_OUTER_FRAME,
    );
    vline(
        buf,
        w,
        h,
        panel_r.x + panel_r.w - 2,
        body_y,
        body_h + footer_h,
        WINXP_COLOR_TASKBAR_BODY_TOP,
    );
    hline(
        buf,
        w,
        h,
        panel_r.x,
        panel_r.y + panel_r.h - 1,
        panel_r.w,
        WINXP_COLOR_START_OUTER_FRAME,
    );
}

/// Draws the classic single-column Windows XP Start Menu when `start_panel_on == false`.
fn draw_winxp_classic_start_menu(buf: &mut [u8], w: usize, h: usize, taskbar_y: i32) {
    let items: Vec<&RecompMenuItem> = MENU_START[0]
        .children
        .iter()
        .skip_while(|m| (m.flags & 0x0800) != 0)
        .collect();
    let item_h = 22;
    let sep_h = 6;
    let mut content_h = 6;
    for it in &items {
        content_h += if (it.flags & 0x0800) != 0 { sep_h } else { item_h };
    }
    let menu_w = 196.min((w as i32 - 4).max(80));
    let menu_h = content_h.min(taskbar_y.max(40));
    let menu_r = PxRect {
        x: 2,
        y: (taskbar_y - menu_h).max(0),
        w: menu_w,
        h: menu_h,
    };
    fill_rect(buf, w, h, menu_r, WINXP_COLOR_3DFACE);
    draw_rect_1px(buf, w, h, menu_r, WINXP_COLOR_FRAME_OUTER);

    // 21px vertical blue XP sidebar banner
    let banner_r = PxRect {
        x: menu_r.x + 2,
        y: menu_r.y + 2,
        w: 21,
        h: (menu_r.h - 4).max(0),
    };
    fill_vgrad(
        buf,
        w,
        h,
        banner_r,
        WINXP_COLOR_START_HEADER_BOT,
        WINXP_COLOR_START_HEADER_TOP,
    );

    let list_x = banner_r.x + banner_r.w + 4;
    let mut cy = menu_r.y + 4;
    for it in items {
        let is_sep = (it.flags & 0x0800) != 0;
        let rh = if is_sep { sep_h } else { item_h };
        if cy + rh > menu_r.y + menu_r.h - 2 {
            break;
        }
        if is_sep {
            hline(
                buf,
                w,
                h,
                list_x,
                cy + 2,
                (menu_r.x + menu_r.w - list_x - 4).max(0),
                WINXP_COLOR_GRAY_TEXT,
            );
        } else {
            let clean = it.text.replace('&', "").replace(" %s", "");
            draw_text_rgba32(
                buf,
                w,
                list_x + 4,
                cy + 5,
                &clean,
                WINXP_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                menu_r.x + menu_r.w - 6,
            );
        }
        cy += rh;
    }
}

/// Draws a rounded Windows XP Luna PushButton with `#003C74` border, vertical warm
/// cream gradient, and orange `#F3B753` inner highlight on default pushbuttons.
fn draw_luna_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    enabled: bool,
    is_default: bool,
) {
    if r.w < 6 || r.h < 6 {
        return;
    }
    fill_vgrad(
        buf,
        w,
        h,
        PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: r.w - 2,
            h: r.h - 2,
        },
        [0xFF, 0xFF, 0xFF, 0xFF],
        [0xE2, 0xDF, 0xD5, 0xFF],
    );
    let border_col = if enabled {
        WINXP_COLOR_BTN_BORDER
    } else {
        [0xC9, 0xC7, 0xBA, 0xFF]
    };
    draw_rect_1px(buf, w, h, r, border_col);
    if is_default && enabled && r.w > 6 && r.h > 6 {
        draw_rect_1px(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 1,
                y: r.y + 1,
                w: r.w - 2,
                h: r.h - 2,
            },
            [0x6A, 0xA2, 0xF5, 0xFF],
        );
    }

    let clean = text.replace('&', "");
    let style = TextStyle::regular(11.0);
    let tw = measure_text_px(&clean, style);
    let tx = r.x + ((r.w - tw) / 2).max(4);
    let ty = r.y + ((r.h - 10) / 2).max(2);
    draw_text_rgba32(
        buf,
        w,
        tx,
        ty,
        &clean,
        if enabled {
            WINXP_COLOR_WINDOW_TEXT
        } else {
            WINXP_COLOR_GRAY_TEXT
        },
        style,
        r.x + r.w - 3,
    );
}

/// Draws a Windows XP Luna GroupBox with `#D0D0BF` 1px border and `#0046D5` royal-blue header.
fn draw_luna_groupbox(buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str) {
    if r.w < 10 || r.h < 12 {
        return;
    }
    let box_r = PxRect {
        x: r.x,
        y: r.y + 5,
        w: r.w,
        h: r.h - 5,
    };
    draw_rect_1px(buf, w, h, box_r, WINXP_COLOR_GROUPBOX_BORDER);
    if !text.is_empty() {
        let clean = text.trim().replace('&', "");
        let style = TextStyle::regular(11.0);
        let tw = measure_text_px(&clean, style);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 7,
                y: r.y,
                w: (tw + 6).min((r.w - 14).max(0)),
                h: 12,
            },
            WINXP_COLOR_3DFACE,
        );
        draw_text_rgba32(
            buf,
            w,
            r.x + 10,
            r.y + 1,
            &clean,
            WINXP_COLOR_GROUPBOX_TEXT,
            style,
            r.x + r.w - 6,
        );
    }
}

/// Draws an authentic 13x13 Windows XP Luna checkbox (`#1C5180` border, `#21A121` green check).
fn draw_luna_checkbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    checked: bool,
    enabled: bool,
) {
    let box_r = PxRect {
        x: r.x,
        y: r.y + ((r.h - 13) / 2).max(0),
        w: 13,
        h: 13,
    };
    fill_vgrad(
        buf,
        w,
        h,
        box_r,
        if enabled {
            [0xDC, 0xDC, 0xD6, 0xFF]
        } else {
            WINXP_COLOR_3DFACE
        },
        WINXP_COLOR_WINDOW,
    );
    draw_rect_1px(
        buf,
        w,
        h,
        box_r,
        if enabled {
            WINXP_COLOR_CHECK_BORDER
        } else {
            WINXP_COLOR_GRAY_TEXT
        },
    );
    if checked {
        let chk = if enabled {
            WINXP_COLOR_CHECK_MARK
        } else {
            WINXP_COLOR_GRAY_TEXT
        };
        let ox = box_r.x + 3;
        let oy = box_r.y + 3;
        for &(dx, dy) in &[
            (0, 2),
            (0, 3),
            (0, 4),
            (1, 3),
            (1, 4),
            (1, 5),
            (2, 4),
            (2, 5),
            (2, 6),
            (3, 3),
            (3, 4),
            (3, 5),
            (4, 2),
            (4, 3),
            (4, 4),
            (5, 1),
            (5, 2),
            (5, 3),
            (6, 0),
            (6, 1),
            (6, 2),
        ] {
            put_px(buf, w, h, ox + dx, oy + dy, chk);
        }
    }
    if !text.is_empty() {
        let clean = text.replace('&', "");
        draw_text_rgba32(
            buf,
            w,
            box_r.x + 18,
            r.y + ((r.h - 10) / 2).max(1),
            &clean,
            if enabled {
                WINXP_COLOR_WINDOW_TEXT
            } else {
                WINXP_COLOR_GRAY_TEXT
            },
            TextStyle::regular(11.0),
            r.x + r.w,
        );
    }
}

/// Draws an authentic 13x13 Windows XP Luna radio button with `#21A121` green dot.
fn draw_luna_radio(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    checked: bool,
    enabled: bool,
) {
    let cx = r.x + 6;
    let cy = r.y + (r.h / 2).max(6);
    let border = if enabled {
        WINXP_COLOR_CHECK_BORDER
    } else {
        WINXP_COLOR_GRAY_TEXT
    };
    for dy in -6..=6 {
        for dx in -6..=6 {
            let d2 = dx * dx + dy * dy;
            if d2 <= 36 {
                let col = if d2 >= 25 {
                    border
                } else if checked && d2 <= 6 {
                    if enabled {
                        WINXP_COLOR_CHECK_MARK
                    } else {
                        WINXP_COLOR_GRAY_TEXT
                    }
                } else {
                    WINXP_COLOR_WINDOW
                };
                put_px(buf, w, h, cx + dx, cy + dy, col);
            }
        }
    }
    if !text.is_empty() {
        let clean = text.replace('&', "");
        draw_text_rgba32(
            buf,
            w,
            r.x + 18,
            r.y + ((r.h - 10) / 2).max(1),
            &clean,
            if enabled {
                WINXP_COLOR_WINDOW_TEXT
            } else {
                WINXP_COLOR_GRAY_TEXT
            },
            TextStyle::regular(11.0),
            r.x + r.w,
        );
    }
}

/// Draws a live mini Bliss + Luna Taskbar / Start Menu preview inside Dialog 6
/// (`IDC_TASKBAR_PREVIEW`, `IDC_NOTIFY_PREVIEW`) or Dialog 205 (`IDC_STARTMENU_PREVIEW`).
fn draw_luna_dialog_bliss_preview(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    dlg_res_id: u32,
    ctrl_id: u32,
    xp_start_selected: bool,
    show_clock: bool,
    auto_hide: bool,
) {
    if r.w < 16 || r.h < 16 {
        return;
    }
    let inner = PxRect {
        x: r.x + 1,
        y: r.y + 1,
        w: r.w - 2,
        h: r.h - 2,
    };
    draw_bliss_wallpaper(buf, w, h, inner);
    draw_rect_1px(buf, w, h, r, WINXP_COLOR_CTRL_BORDER);

    if dlg_res_id == IDD_START_MENU && ctrl_id == IDC_STARTMENU_PREVIEW {
        // Mini Luna taskbar at bottom of preview
        let tb_h = 14.min(inner.h / 4);
        let tb_y = inner.y + inner.h - tb_h;
        fill_vgrad(
            buf,
            w,
            h,
            PxRect { x: inner.x, y: tb_y, w: inner.w, h: tb_h },
            WINXP_COLOR_TASKBAR_BODY_TOP,
            WINXP_COLOR_TASKBAR_SHADOW,
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: inner.x, y: tb_y, w: 34.min(inner.w), h: tb_h },
            [0x2B, 0x8A, 0x2B, 0xFF],
        );

        // Mini 2-column Luna Start Menu (or classic single-column) above the mini taskbar.
        let sm_h = (inner.h - tb_h - 10).max(24);
        let sm_y = tb_y - sm_h;
        if xp_start_selected {
            let sm_w = (inner.w * 2 / 3).clamp(80, 150).min(inner.w - 6);
            let sm_r = PxRect { x: inner.x + 2, y: sm_y, w: sm_w, h: sm_h };
            let hdr_h = 16.min(sm_h / 4);
            let ftr_h = 12.min(sm_h / 5);
            fill_vgrad(
                buf,
                w,
                h,
                PxRect { x: sm_r.x, y: sm_r.y, w: sm_r.w, h: hdr_h },
                WINXP_COLOR_START_HEADER_TOP,
                WINXP_COLOR_START_HEADER_BOT,
            );
            let body_h = (sm_r.h - hdr_h - ftr_h).max(0);
            let lw = sm_r.w / 2;
            fill_rect(
                buf,
                w,
                h,
                PxRect { x: sm_r.x, y: sm_r.y + hdr_h, w: lw, h: body_h },
                WINXP_COLOR_START_LEFT_BG,
            );
            fill_rect(
                buf,
                w,
                h,
                PxRect { x: sm_r.x + lw, y: sm_r.y + hdr_h, w: sm_r.w - lw, h: body_h },
                WINXP_COLOR_START_RIGHT_BG,
            );
            fill_vgrad(
                buf,
                w,
                h,
                PxRect { x: sm_r.x, y: sm_r.y + sm_r.h - ftr_h, w: sm_r.w, h: ftr_h },
                WINXP_COLOR_START_HEADER_BOT,
                WINXP_COLOR_START_HEADER_TOP,
            );
            draw_rect_1px(buf, w, h, sm_r, WINXP_COLOR_START_OUTER_FRAME);
        } else {
            let sm_w = (inner.w / 3).clamp(48, 90).min(inner.w - 6);
            let sm_r = PxRect { x: inner.x + 2, y: sm_y, w: sm_w, h: sm_h };
            fill_rect(buf, w, h, sm_r, WINXP_COLOR_3DFACE);
            fill_rect(
                buf,
                w,
                h,
                PxRect { x: sm_r.x + 1, y: sm_r.y + 1, w: 10, h: sm_r.h - 2 },
                WINXP_COLOR_START_HEADER_TOP,
            );
            draw_rect_1px(buf, w, h, sm_r, WINXP_COLOR_FRAME_OUTER);
        }
    } else if dlg_res_id == IDD_TASKBAR_OPTIONS && !auto_hide {
        let tb_h = 16.min(inner.h / 2);
        let tb_y = inner.y + inner.h - tb_h;
        fill_vgrad(
            buf,
            w,
            h,
            PxRect { x: inner.x, y: tb_y, w: inner.w, h: tb_h },
            WINXP_COLOR_TASKBAR_BODY_TOP,
            WINXP_COLOR_TASKBAR_SHADOW,
        );
        if ctrl_id == IDC_TASKBAR_PREVIEW {
            fill_rect(
                buf,
                w,
                h,
                PxRect { x: inner.x, y: tb_y, w: 38.min(inner.w), h: tb_h },
                [0x2B, 0x8A, 0x2B, 0xFF],
            );
        } else if ctrl_id == IDC_NOTIFY_PREVIEW && show_clock && inner.w > 48 {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: inner.x + inner.w - 46,
                    y: tb_y,
                    w: 46,
                    h: tb_h,
                },
                WINXP_COLOR_TRAY_BODY_TOP,
            );
        }
    }
}

/// Renders an active Windows XP dialog inside an authentic Luna Blue window frame
/// (30px 12-stop royal-blue titlebar, 21x21 glossy Close / Help buttons, `#ECE9D8`
/// surface, Luna controls, and live Bliss previews).
fn render_winxp_dialog(
    buf: &mut [u8],
    w: usize,
    h: usize,
    _exp: &WinXpExplorerRecomp,
    dlg: &RecompDialogTree,
) {
    let win_r = PxRect {
        x: 0,
        y: 0,
        w: w as i32,
        h: h as i32,
    };
    let client_r = PxRect {
        x: WINXP_LUNA_FRAME_BORDER,
        y: WINXP_LUNA_TITLEBAR_HEIGHT,
        w: (w as i32 - WINXP_LUNA_FRAME_BORDER * 2).max(0),
        h: (h as i32 - WINXP_LUNA_TITLEBAR_HEIGHT - WINXP_LUNA_FRAME_BORDER).max(0),
    };
    fill_rect(buf, w, h, client_r, WINXP_COLOR_3DFACE);
    let has_context_help = ALL_DIALOGS
        .iter()
        .find(|spec| spec.res_id == dlg.dialog_res_id)
        .is_some_and(|spec| (spec.ex_style & 0x0000_0400) != 0);
    draw_winxp_luna_window_frame(buf, w, h, win_r, &dlg.title, false, has_context_help);

    let off_x = WINXP_LUNA_FRAME_BORDER;
    let off_y = WINXP_LUNA_TITLEBAR_HEIGHT + 2;

    // Pass 1: GroupBoxes first so child controls draw cleanly on top.
    for c in &dlg.children {
        if !c.visible || !c.class_name.eq_ignore_ascii_case("BUTTON") {
            continue;
        }
        if (c.style & 0x0F) != 0x07 {
            continue;
        }
        draw_luna_groupbox(
            buf,
            w,
            h,
            PxRect {
                x: c.rect.x + off_x,
                y: c.rect.y + off_y,
                w: c.rect.w,
                h: c.rect.h,
            },
            &c.text,
        );
    }

    let preview_xp_start = dlg
        .children
        .iter()
        .find(|c| c.control_id == IDC_STARTMENU_XP_RADIO)
        .is_none_or(|c| c.checked);
    let preview_show_clock = dlg
        .children
        .iter()
        .find(|c| c.control_id == IDC_TRAYOPTSHOWCLOCK)
        .is_none_or(|c| c.checked);
    let preview_auto_hide = dlg
        .children
        .iter()
        .find(|c| c.control_id == IDC_TRAYOPTAUTOHIDE)
        .is_some_and(|c| c.checked);

    // Pass 2: Remaining controls in exact DLGTEMPLATE Z-order.
    for c in &dlg.children {
        if !c.visible {
            continue;
        }
        let r = PxRect {
            x: c.rect.x + off_x,
            y: c.rect.y + off_y,
            w: c.rect.w,
            h: c.rect.h,
        };
        if c.class_name.eq_ignore_ascii_case("BUTTON") {
            let bs_type = c.style & 0x0F;
            if bs_type == 0x07 {
                continue;
            }
            if matches!(bs_type, 0x02 | 0x03 | 0x05 | 0x06) {
                draw_luna_checkbox(buf, w, h, r, &c.text, c.checked, c.enabled);
            } else if matches!(bs_type, 0x04 | 0x09) {
                draw_luna_radio(buf, w, h, r, &c.text, c.checked, c.enabled);
            } else {
                draw_luna_button(buf, w, h, r, &c.text, c.enabled, bs_type == 0x01);
            }
        } else if c.class_name.eq_ignore_ascii_case("EDIT") {
            fill_rect(buf, w, h, r, WINXP_COLOR_WINDOW);
            draw_rect_1px(buf, w, h, r, WINXP_COLOR_CTRL_BORDER);
            if !c.text.is_empty() {
                draw_text_rgba32(
                    buf,
                    w,
                    r.x + 4,
                    r.y + ((r.h - 10) / 2).max(2),
                    &c.text,
                    WINXP_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    r.x + r.w - 3,
                );
            }
        } else if c.class_name.eq_ignore_ascii_case("COMBOBOX") {
            let cb_r = PxRect {
                x: r.x,
                y: r.y,
                w: r.w,
                h: r.h.min(21),
            };
            fill_rect(
                buf,
                w,
                h,
                cb_r,
                if c.enabled {
                    WINXP_COLOR_WINDOW
                } else {
                    WINXP_COLOR_3DFACE
                },
            );
            draw_rect_1px(buf, w, h, cb_r, WINXP_COLOR_CTRL_BORDER);
            if cb_r.w > 18 {
                let drop_r = PxRect {
                    x: cb_r.x + cb_r.w - 17,
                    y: cb_r.y + 1,
                    w: 16,
                    h: (cb_r.h - 2).max(1),
                };
                fill_vgrad(
                    buf,
                    w,
                    h,
                    drop_r,
                    [0xC6, 0xD8, 0xFA, 0xFF],
                    [0x98, 0xB8, 0xF2, 0xFF],
                );
                // Downward chevron
                let cx = drop_r.x + 8;
                let cy = drop_r.y + drop_r.h / 2;
                for i in 0..3 {
                    hline(
                        buf,
                        w,
                        h,
                        cx - (2 - i),
                        cy - 1 + i,
                        (2 - i) * 2 + 1,
                        [0x4D, 0x61, 0x85, 0xFF],
                    );
                }
            }
            if !c.text.is_empty() {
                draw_text_rgba32(
                    buf,
                    w,
                    cb_r.x + 4,
                    cb_r.y + 5,
                    &c.text,
                    if c.enabled {
                        WINXP_COLOR_WINDOW_TEXT
                    } else {
                        WINXP_COLOR_GRAY_TEXT
                    },
                    TextStyle::regular(11.0),
                    cb_r.x + cb_r.w - 20,
                );
            }
        } else if c.class_name.eq_ignore_ascii_case("SysListView32")
            || c.class_name.eq_ignore_ascii_case("SysTreeView32")
        {
            fill_rect(buf, w, h, r, WINXP_COLOR_WINDOW);
            draw_rect_1px(buf, w, h, r, WINXP_COLOR_CTRL_BORDER);
            if c.class_name.eq_ignore_ascii_case("SysListView32") && r.w > 12 && r.h > 22 {
                let hdr_r = PxRect {
                    x: r.x + 1,
                    y: r.y + 1,
                    w: r.w - 2,
                    h: 18,
                };
                fill_vgrad(
                    buf,
                    w,
                    h,
                    hdr_r,
                    [0xFB, 0xFA, 0xF6, 0xFF],
                    [0xE2, 0xDE, 0xCD, 0xFF],
                );
                hline(
                    buf,
                    w,
                    h,
                    hdr_r.x,
                    hdr_r.y + hdr_r.h - 1,
                    hdr_r.w,
                    [0xCB, 0xC7, 0xB8, 0xFF],
                );
                draw_text_rgba32(
                    buf,
                    w,
                    hdr_r.x + 6,
                    hdr_r.y + 4,
                    load_string(1000).unwrap_or("Name"),
                    WINXP_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    hdr_r.x + hdr_r.w - 6,
                );
            }
            if !c.text.is_empty() && c.text != "List1" && c.text != "StartMenuSe&ttings" {
                draw_text_rgba32(
                    buf,
                    w,
                    r.x + 6,
                    r.y + 24,
                    &c.text,
                    WINXP_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    r.x + r.w - 6,
                );
            }
        } else if c.class_name.eq_ignore_ascii_case("msctls_updown32") {
            fill_vgrad(
                buf,
                w,
                h,
                r,
                [0xC6, 0xD8, 0xFA, 0xFF],
                [0x98, 0xB8, 0xF2, 0xFF],
            );
            draw_rect_1px(buf, w, h, r, WINXP_COLOR_CTRL_BORDER);
            hline(buf, w, h, r.x, r.y + r.h / 2, r.w, WINXP_COLOR_CTRL_BORDER);
        } else if c.class_name.eq_ignore_ascii_case("STATIC") {
            if (dlg.dialog_res_id == IDD_TASKBAR_OPTIONS
                && (c.control_id == IDC_TASKBAR_PREVIEW || c.control_id == IDC_NOTIFY_PREVIEW))
                || (dlg.dialog_res_id == IDD_START_MENU && c.control_id == IDC_STARTMENU_PREVIEW)
            {
                draw_luna_dialog_bliss_preview(
                    buf,
                    w,
                    h,
                    r,
                    dlg.dialog_res_id,
                    c.control_id,
                    preview_xp_start,
                    preview_show_clock,
                    preview_auto_hide,
                );
            } else if c.text.starts_with('#') || c.control_id == 1300 || c.control_id == 1301 {
                draw_xp_folder_icon_16(
                    buf,
                    w,
                    h,
                    r.x + ((r.w - 16) / 2).max(0),
                    r.y + ((r.h - 16) / 2).max(0),
                );
            } else if r.h <= 2 && c.text.is_empty() {
                hline(buf, w, h, r.x, r.y, r.w, WINXP_COLOR_GROUPBOX_BORDER);
            } else if !c.text.is_empty() {
                let clean = c.text.replace('&', "");
                draw_text_rgba32(
                    buf,
                    w,
                    r.x,
                    r.y + 1,
                    &clean,
                    WINXP_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    r.x + r.w,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count_menu_items(items: &[RecompMenuItem]) -> usize {
        items
            .iter()
            .map(|it| 1 + count_menu_items(it.children))
            .sum()
    }

    #[test]
    fn embedded_rsrc_counts_match_pe() {
        assert_eq!(ALL_DIALOGS.len(), 7);
        assert_eq!(DLG_TASKBAR_OPTIONS.controls.len(), 13);
        assert_eq!(DLG_CUSTOMIZE_NOTIFICATIONS.controls.len(), 7);
        assert_eq!(DLG_CLASSIC_START_MENU.controls.len(), 14);
        assert_eq!(DLG_FILE_NAME_WARNING.controls.len(), 6);
        assert_eq!(DLG_START_MENU.controls.len(), 7);
        assert_eq!(DLG_START_PANEL_ADVANCED.controls.len(), 9);
        assert_eq!(DLG_START_PANEL_GENERAL.controls.len(), 16);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 72);

        assert_eq!(ALL_MENUS.len(), 5);
        assert_eq!(count_menu_items(MENU_START), 25);
        assert_eq!(count_menu_items(MENU_TASKBAR_CONTEXT), 14);
        assert_eq!(count_menu_items(MENU_TASKBAR_GROUP), 7);
        assert_eq!(count_menu_items(MENU_START_ITEM_PROPERTIES), 2);
        assert_eq!(count_menu_items(MENU_NETWORK_CONNECTIONS), 2);

        assert_eq!(ACCEL_MAIN.len(), 11);
        assert_eq!(STRING_TABLE.len(), 103);
        assert_eq!(load_string(509), Some("Windows Explorer"));
        assert_eq!(load_string(578), Some("start"));
        assert_eq!(load_string(732), Some("helpctr.exe>-FromStartHelp"));
        assert_eq!(load_string(810), Some("Taskbar and Start Menu Properties"));
        assert_eq!(load_string(1002), Some("Hide when inactive"));
    }

    #[test]
    fn dlgtemplate_hwnd_order_and_dlu_mapping() {
        let mut exp = WinXpExplorerRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = exp.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
                assert_eq!(hwnd.ex_style, ctrl.ex_style);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn wm_command_tray_dispatch_and_restrictions() {
        let mut exp = WinXpExplorerRecomp::default();

        assert!(exp.wm_command(TRAYCMD_START_BUTTON));
        assert!(exp.start_menu_open);
        assert!(exp.start_button_hwnd.checked);
        assert!(exp.start_panel_hwnd.visible);
        assert!(exp.wm_command(TRAYCMD_START_HOTKEY));
        assert!(!exp.start_menu_open);
        assert!(!exp.start_panel_hwnd.visible);

        assert!(exp.taskbar_locked);
        assert!(exp.wm_command(TRAYCMD_LOCK_TASKBAR));
        assert!(!exp.taskbar_locked);

        assert!(exp.wm_command(TRAYCMD_CASCADE));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::Cascade));
        assert!(exp.wm_command(TRAYCMD_TILE_HORZ));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::Tile));
        assert!(exp.wm_command(TRAYCMD_MINIMIZE_ALL));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::MinimizeAll));
        assert_ne!(exp.tray_flags & TRAY_FLAG_MINIMIZED_ALL, 0);
        assert!(exp.wm_command(TRAYCMD_UNDO_MINIMIZE_ALL));
        assert_eq!(exp.last_undo_action, None);
        assert_eq!(exp.tray_flags & TRAY_FLAG_MINIMIZED_ALL, 0);

        assert!(exp.wm_command(TRAYCMD_SHOW_DESKTOP));
        assert!(exp.desktop_raised);
        assert!(exp.wm_command(TRAYCMD_TASKMAN));
        assert!(exp.wm_command(TRAYCMD_ADJUST_TIME));
        assert!(exp.wm_command(TRAYCMD_CONTROLS));
        assert!(exp.wm_command(TRAYCMD_PRINTERS));
        assert!(exp.wm_command(TRAYCMD_HELP));
        assert!(exp.wm_command(TRAYCMD_DISCONNECT));
        assert!(exp.wm_command(TRAYCMD_WINSECURITY));
        assert!(exp.wm_command(TRAYCMD_SHUTDOWN));
        assert!(exp.wm_command(TRAYCMD_GROUP_MINIMIZE));
        assert!(exp.wm_command(TRAYCMD_GROUP_CLOSE));
        assert!(exp.wm_command(TRAYCMD_START_ITEM_PROPERTIES));
        assert!(exp.wm_command(TRAYCMD_SEARCH_EXT_FIRST + 3));

        // Focus cycling (TRAYCMD_CYCLE_FOCUS = 41008)
        assert_eq!(exp.focus_region, TrayFocusRegion::TaskBand);
        assert!(exp.wm_command(TRAYCMD_CYCLE_FOCUS));
        assert_eq!(exp.focus_region, TrayFocusRegion::TrayNotify);
        assert!(exp.wm_command(TRAYCMD_CYCLE_FOCUS));
        assert_eq!(exp.focus_region, TrayFocusRegion::StartButton);

        // Policy restrictions
        exp.restrictions.no_run = true;
        assert!(!exp.wm_command(TRAYCMD_RUN));
        exp.restrictions.no_set_taskbar = true;
        assert!(!exp.wm_command(TRAYCMD_PROPERTIES));
        assert!(!exp.wm_command(TRAYCMD_CUSTOMIZE_NOTIFICATIONS));
        exp.restrictions.no_find = true;
        assert!(!exp.wm_command(TRAYCMD_FIND_FILES));
        assert!(!exp.wm_command(TRAYCMD_SEARCH_EXT_FIRST));

        // Accelerators (res ID 251)
        assert_eq!(
            exp.translate_accelerator(0x0010, 0x0073),
            Some(TRAYCMD_START_HOTKEY as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0013, 0x000D),
            Some(TRAYCMD_PROPERTIES as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x000B, 0x005A),
            Some(TRAYCMD_UNDO_MINIMIZE_ALL as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0003, 0x0074),
            Some(TRAYCMD_REFRESH as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0003, 0x0072),
            Some(TRAYCMD_FIND_FILES as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0093, 0x004D),
            Some(TRAYCMD_MINIMIZE_ALL_HOTKEY as u16)
        );
    }

    #[test]
    fn all_seven_dialog_procs_and_rendering() {
        let mut exp = WinXpExplorerRecomp::default();

        // Dialog 6 (Taskbar) opened via TRAYCMD_PROPERTIES (413)
        assert!(exp.wm_command(TRAYCMD_PROPERTIES));
        assert_eq!(
            exp.active_dialog().unwrap().dialog_res_id,
            IDD_TASKBAR_OPTIONS
        );
        assert!(exp.dialog_taskbar_command(IDC_LOCK_TASKBAR));
        assert!(exp.dialog_taskbar_command(IDC_TRAYOPTAUTOHIDE));
        assert!(exp.dialog_taskbar_command(IDC_GROUP_BUTTONS));
        assert!(exp.dialog_taskbar_command(IDC_SHOW_QUICK_LAUNCH));
        assert!(exp.dialog_taskbar_command(IDC_TRAYOPTSHOWCLOCK));
        assert!(exp.apply_taskbar_dialog());
        assert!(!exp.taskbar_locked);
        assert!(exp.auto_hide());
        assert!(!exp.group_similar_buttons);
        assert!(exp.show_quick_launch);
        assert!(!exp.show_clock());
        assert!(!exp.tray_clock_hwnd.visible);

        // Clicking Customize (1007) in Dialog 6 opens Dialog 7 (Customize Notifications)
        assert!(exp.dialog_taskbar_command(IDC_CUSTOMIZE_NOTIFICATIONS));
        assert_eq!(
            exp.active_dialog().unwrap().dialog_res_id,
            IDD_CUSTOMIZE_NOTIFICATIONS
        );
        assert_eq!(
            exp.dialog_notifications_command(
                IDC_NOTIFY_BEHAVIOR_COMBO,
                Some(0),
                Some(NotifyIconBehavior::AlwaysHide)
            ),
            None
        );
        assert_eq!(
            exp.pending_notification_rules[0].behavior,
            NotifyIconBehavior::AlwaysHide
        );
        assert_eq!(
            exp.dialog_notifications_command(IDC_NOTIFY_RESTORE_DEFAULTS, None, None),
            None
        );
        assert_eq!(
            exp.pending_notification_rules[0].behavior,
            NotifyIconBehavior::HideWhenInactive
        );
        assert_eq!(exp.dialog_notifications_command(IDOK, None, None), Some(IDOK));
        assert_eq!(
            exp.notification_rules[0].behavior,
            NotifyIconBehavior::HideWhenInactive
        );

        // Dialog 205 (Start Menu) switches between XP Start Panel and Classic
        exp.open_dialog(IDD_START_MENU).expect("start menu opens");
        assert!(exp.dialog_start_menu_command(IDC_STARTMENU_CLASSIC_RADIO));
        assert!(exp.apply_start_menu_dialog());
        assert!(!exp.start_panel_on);

        // Dialog 9 (Customize Classic Start Menu) via button 1130
        assert!(exp.dialog_start_menu_command(IDC_CUSTOMIZE_CLASSIC_START));
        assert_eq!(
            exp.active_dialog().unwrap().dialog_res_id,
            IDD_CLASSIC_START_MENU
        );
        assert!(exp.dialog_classic_start_command(IDC_RESORT));
        assert!(exp.start_menu_sorted);
        assert!(exp.dialog_classic_start_command(IDC_KILLDOCUMENTS));
        assert!(exp.recent_documents.is_empty());
        assert!(exp.dialog_classic_start_command(IDOK));
        assert!(exp.active_dialog().is_none());

        // Dialog 1135 (Start Panel General)
        exp.open_dialog(IDD_START_PANEL_GENERAL)
            .expect("general opens");
        assert!(exp.dialog_start_panel_general_command(IDC_SMALL_ICONS_RADIO));
        assert!(exp.dialog_start_panel_general_command(IDC_SHOW_INTERNET_CHECK));
        assert!(exp.dialog_start_panel_general_command(IDC_CLEAR_MFU_LIST));
        assert!(exp.mfu_programs.is_empty());
        exp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_MFU_COUNT_EDIT, "99");
        assert!(exp.apply_start_panel_general_dialog());
        assert!(!exp.start_large_mfu_icons);
        assert!(!exp.show_internet_on_start);
        assert_eq!(exp.start_min_mfu, 30);

        // Dialog 1036 (Start Panel Advanced)
        exp.recent_documents.push("Notes.txt".to_string());
        exp.open_dialog(IDD_START_PANEL_ADVANCED)
            .expect("advanced opens");
        assert!(exp.dialog_start_panel_advanced_command(IDC_AUTO_CASCADE));
        assert!(exp.dialog_start_panel_advanced_command(IDC_HIGHLIGHT_NEW_APPS));
        assert!(exp.dialog_start_panel_advanced_command(IDC_CLEAR_RECENT_DOCS));
        assert!(exp.recent_documents.is_empty());
        assert!(exp.apply_start_panel_advanced_dialog());
        assert!(!exp.start_auto_cascade);
        assert!(!exp.start_notify_new_apps);

        // Dialog 20 (File Name Warning) + RGBA32 rendering
        exp.open_filename_warning(r"C:\Program", r"C:\Program1");
        let text = exp
            .active_dialog()
            .unwrap()
            .get_dlg_item_text(IDC_WARNING_TEXT)
            .unwrap();
        assert!(text.contains(r#""C:\Program""#));
        assert!(text.contains(r#""C:\Program1""#));
        let rgba = exp
            .render_active_dialog_rgba32(420, 140)
            .expect("renders");
        assert_eq!(rgba.len(), 420 * 140 * 4);
        assert_eq!(
            exp.dialog_filename_warning_command(IDC_SKIP_FILENAME_CHECK),
            None
        );
        assert!(exp.skip_filename_check);
        assert_eq!(
            exp.dialog_filename_warning_command(IDC_RENAME),
            Some(IDC_RENAME)
        );
        assert_eq!(exp.last_dialog_result, Some(IDC_RENAME));
        assert!(exp.active_dialog().is_none());
    }

    fn px_at(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn winxp_luna_30px_12stop_titlebar_and_21x21_glossy_buttons() {
        assert_eq!(WINXP_LUNA_TITLEBAR_HEIGHT, 30);
        assert_eq!(WINXP_LUNA_TITLEBAR_STOPS.len(), 12);
        assert_eq!(WINXP_LUNA_CAPTION_BTN_SIZE, 21);

        let exp = WinXpExplorerRecomp::default();
        let (w, h) = (480u32, 320u32);
        let buf = exp.render_explorer_window_rgba32(w, h);
        assert_eq!(buf.len(), (w * h * 4) as usize);

        // Rounded top-left corner leaves (0, 0) transparent and starts outer rim at x = 4.
        assert_eq!(px_at(&buf, w, 0, 0), [0, 0, 0, 0]);
        assert_eq!(px_at(&buf, w, 4, 0), WINXP_COLOR_FRAME_OUTER);

        // Verify all 12 gradient stops along the 30px royal-blue Luna titlebar at x = 220
        // (past title text, well before right-aligned 21x21 buttons).
        for &(row, expected_col) in &WINXP_LUNA_TITLEBAR_STOPS {
            if row == 0 {
                assert_eq!(px_at(&buf, w, 220, 0), WINXP_COLOR_FRAME_OUTER);
            } else {
                assert_eq!(
                    px_at(&buf, w, 220, row as u32),
                    expected_col,
                    "12-stop Luna titlebar mismatch at row {row}"
                );
            }
        }
        // Row 30 transitions cleanly into the #ECE9D8 Luna menu bar below the 30px titlebar.
        assert_eq!(
            px_at(&buf, w, 220, WINXP_LUNA_TITLEBAR_HEIGHT as u32),
            WINXP_COLOR_3DFACE
        );

        // 4px glossy royal-blue left frame border (#00138C, #0054E3, #0054E3, #3D95FF).
        assert_eq!(px_at(&buf, w, 0, 80), WINXP_COLOR_FRAME_OUTER);
        assert_eq!(px_at(&buf, w, 1, 80), WINXP_COLOR_FRAME_MID);
        assert_eq!(px_at(&buf, w, 2, 80), WINXP_COLOR_FRAME_MID);
        assert_eq!(px_at(&buf, w, 3, 80), WINXP_COLOR_FRAME_INNER);

        // 21x21 glossy caption buttons at y = 5..26, right-aligned with 2px gaps:
        // Close at w - 27, Max at w - 50, Min at w - 73.
        let btn_y = WINXP_LUNA_CAPTION_BTN_TOP as u32;
        let close_x = w - 27;
        let max_x = w - 50;
        let min_x = w - 73;

        for &bx in &[min_x, max_x, close_x] {
            // 1px crisp white border on top and bottom edges of each 21x21 button.
            assert_eq!(px_at(&buf, w, bx + 10, btn_y), WINXP_COLOR_CAPTION_TEXT);
            assert_eq!(
                px_at(&buf, w, bx + 10, btn_y + WINXP_LUNA_CAPTION_BTN_SIZE as u32 - 1),
                WINXP_COLOR_CAPTION_TEXT
            );
        }

        // Close button has crimson-red glossy fill and white X glyph at center.
        let close_fill = px_at(&buf, w, close_x + 3, btn_y + 10);
        assert!(
            close_fill[0] > close_fill[2].saturating_add(60),
            "expected crimson Close button fill, got {close_fill:?}"
        );
        assert_eq!(
            px_at(&buf, w, close_x + 10, btn_y + 10),
            WINXP_COLOR_CAPTION_TEXT
        );

        // Maximize and Minimize buttons have royal-blue glossy fill + white glyphs.
        let max_fill = px_at(&buf, w, max_x + 3, btn_y + 10);
        assert!(
            max_fill[2] > max_fill[0].saturating_add(40),
            "expected glossy blue Maximize button fill, got {max_fill:?}"
        );
        assert_eq!(
            px_at(&buf, w, min_x + 8, btn_y + 13),
            WINXP_COLOR_CAPTION_TEXT
        );
        assert_eq!(
            px_at(&buf, w, min_x + 9, btn_y + 15),
            WINXP_COLOR_CAPTION_SHADOW
        );

        // White bold caption text pixels appear in the titlebar.
        let mut white_title_px = 0usize;
        for y in 7..23 {
            for x in 28..180 {
                if px_at(&buf, w, x, y) == WINXP_COLOR_CAPTION_TEXT {
                    white_title_px += 1;
                }
            }
        }
        assert!(white_title_px > 20, "expected white bold Luna titlebar text");
    }

    #[test]
    fn winxp_bliss_wallpaper_preview_desktop_and_dialogs() {
        let mut exp = WinXpExplorerRecomp::default();
        let (w, h) = (320u32, 200u32);
        let bliss = exp.render_bliss_wallpaper_rgba32(w, h);
        assert_eq!(bliss.len(), (w * h * 4) as usize);

        // Upper sky is clear azure blue.
        let sky = px_at(&bliss, w, 10, 10);
        assert!(
            sky[2] > sky[0].saturating_add(60),
            "expected azure Bliss sky at top-left, got {sky:?}"
        );

        // Cumulus cloud bright pixels exist in upper-middle sky.
        let mut cloud_px = 0usize;
        for y in 20..80 {
            for x in 40..280 {
                let p = px_at(&bliss, w, x, y);
                if p[0] > 210 && p[1] > 220 && p[2] > 235 {
                    cloud_px += 1;
                }
            }
        }
        assert!(cloud_px > 100, "expected Bliss cumulus clouds in sky");

        // Rolling sunlit green hills in bottom third.
        let hill = px_at(&bliss, w, 160, 175);
        assert!(
            hill[1] > hill[0].saturating_add(20) && hill[1] > hill[2].saturating_add(40),
            "expected lush green Bliss hill in lower third, got {hill:?}"
        );

        // Dialog 205 (Start Menu) IDC_STARTMENU_PREVIEW renders live Bliss preview and
        // responds to switching between XP 2-column Start Menu and Classic Start Menu.
        exp.open_dialog(IDD_START_MENU);
        let dlg_xp = exp.render_active_dialog_rgba32(420, 420).unwrap();
        assert!(exp.dialog_start_menu_command(IDC_STARTMENU_CLASSIC_RADIO));
        let dlg_classic = exp.render_active_dialog_rgba32(420, 420).unwrap();
        assert_ne!(
            dlg_xp, dlg_classic,
            "Dialog 205 Bliss Start Menu preview must update when toggling XP vs Classic"
        );
    }

    #[test]
    fn winxp_two_column_start_menu_and_classic_fallback() {
        let mut exp = WinXpExplorerRecomp::default();
        assert!(exp.wm_command(TRAYCMD_START_BUTTON));
        assert!(exp.start_menu_open);

        let (w, h) = (640u32, 500u32);
        let buf = exp.render_desktop_rgba32(w, h);
        assert_eq!(buf.len(), (w * h * 4) as usize);

        let taskbar_y = h - WINXP_LUNA_TASKBAR_HEIGHT as u32;
        let panel_y = taskbar_y - 440;
        let mid_body_y = panel_y + 180;

        // 54px glossy blue header at top of Start Panel.
        let hdr_px = px_at(&buf, w, 200, panel_y + 16);
        assert!(
            hdr_px[2] > hdr_px[0].saturating_add(60),
            "expected glossy royal-blue Start Panel header, got {hdr_px:?}"
        );

        // Two-column split: left white (#FFFFFF), 1px #95BDEE divider at x = 190,
        // right light Luna blue (#D3E5FA).
        let divider_x = (WINXP_LUNA_START_PANEL_WIDTH / 2) as u32;
        assert_eq!(
            px_at(&buf, w, 160, mid_body_y),
            WINXP_COLOR_START_LEFT_BG
        );
        assert_eq!(
            px_at(&buf, w, divider_x, mid_body_y),
            WINXP_COLOR_START_RIGHT_BORDER
        );
        assert_eq!(
            px_at(&buf, w, divider_x + 140, mid_body_y),
            WINXP_COLOR_START_RIGHT_BG
        );

        // Green triangular "All Programs" arrow in left column footer.
        let mut arrow_green = 0usize;
        for y in (taskbar_y - 76)..(taskbar_y - 42) {
            for x in 10..divider_x {
                if px_at(&buf, w, x, y) == WINXP_COLOR_START_ALL_PROGS_ARROW {
                    arrow_green += 1;
                }
            }
        }
        assert!(arrow_green > 15, "expected green All Programs arrow");

        // 42px glossy blue footer at bottom of Start Panel.
        let ftr_px = px_at(&buf, w, 40, taskbar_y - 16);
        assert!(
            ftr_px[2] > ftr_px[0].saturating_add(60),
            "expected glossy royal-blue Start Panel footer, got {ftr_px:?}"
        );

        // Classic fallback when start_panel_on is false renders single-column #ECE9D8 menu.
        exp.start_panel_on = false;
        let classic = exp.render_start_menu_rgba32(380, 440);
        let luna = {
            exp.start_panel_on = true;
            exp.render_start_menu_rgba32(380, 440)
        };
        assert_ne!(classic, luna);
    }

    #[test]
    fn winxp_luna_30px_taskbar_and_all_dialogs_zero_dim_safety() {
        let mut exp = WinXpExplorerRecomp::default();
        assert!(exp.render_rgba32(0, 0).is_empty());
        assert!(exp.render_explorer_window_rgba32(0, 100).is_empty());
        assert!(exp.render_bliss_wallpaper_rgba32(100, 0).is_empty());
        assert!(exp.render_start_menu_rgba32(0, 0).is_empty());

        // Compact 30px taskbar strip renders green Start button on left and light-blue tray on right.
        let (w, h) = (640u32, 30u32);
        let tb_with_clock = exp.render_desktop_rgba32(w, h);
        let start_px = px_at(&tb_with_clock, w, 6, 15);
        assert!(
            start_px[1] > start_px[0].saturating_add(30)
                && start_px[1] > start_px[2].saturating_add(30),
            "expected green glossy Luna Start button, got {start_px:?}"
        );
        let tray_px = px_at(&tb_with_clock, w, w - 4, 15);
        assert!(
            tray_px[2] > tray_px[0].saturating_add(100),
            "expected light-blue Luna notification area, got {tray_px:?}"
        );

        // Hiding clock updates taskbar rendering.
        exp.tray_notify_message(TNM_HIDECLOCK, 1);
        let tb_no_clock = exp.render_desktop_rgba32(w, h);
        assert_ne!(tb_with_clock, tb_no_clock);

        // All 7 embedded dialogs render with 30px 12-stop Luna titlebar and 21x21 Close button.
        for spec in ALL_DIALOGS {
            exp.open_dialog(spec.res_id).expect("dialog opens");
            let buf = exp.render_active_dialog_rgba32(420, 380).unwrap();
            assert_eq!(buf.len(), 420 * 380 * 4);
            assert_eq!(
                px_at(&buf, 420, 220, 10),
                luna_titlebar_row_color(10),
                "dialog {} missing 12-stop Luna titlebar",
                spec.res_id
            );
            assert_eq!(
                px_at(&buf, 420, 420 - 27 + 10, 5),
                WINXP_COLOR_CAPTION_TEXT,
                "dialog {} missing 21x21 white-bordered Close button",
                spec.res_id
            );
        }
    }
}
