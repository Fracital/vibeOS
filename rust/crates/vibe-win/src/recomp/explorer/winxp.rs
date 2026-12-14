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

    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        self.active_dialog
            .as_ref()
            .map(|d| d.render_rgba32(width, height, [0xEC, 0xE9, 0xD8, 0xFF]))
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
}
