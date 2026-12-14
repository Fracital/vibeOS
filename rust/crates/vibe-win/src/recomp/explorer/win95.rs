//! Reassembled Windows 95 Explorer (`EXPLORER.EXE`, 169232 bytes, x86, entry RVA 0x3138).
//!
//! All 3 `RT_DIALOG` templates (23 controls), 4 `RT_MENU` trees (204, 205, 207, 209),
//! 1 `RT_ACCELERATOR` table (251, 9 entries), and 33 `RT_STRING` entries are embedded
//! verbatim from the authentic Windows 95 `EXPLORER.EXE` `.rsrc` section. Window and
//! dialog procedures (`start`, `WinMain`, `Tray_WndProc`, `Tray_OnCreate`, `Tray_OnCommand`,
//! `Tray_OnTimer`, `Tray_Properties`, `Tray_AddPropSheetPages`, `TaskbarOptionsDlgProc`,
//! `TaskbarOptions_Apply`, `StartMenuProgramsDlgProc`, `DeskBarOptionsDlgProc`,
//! `Explorer_ParseCmdLine`) are reassembled from the IDA Pro decompilation.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 window/message/command identifiers
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "EXPLORER.EXE";
pub const PE_IMAGE_BYTES: usize = 169_232;
pub const PE_ENTRY_RVA: u32 = 0x3138;

pub const CLASS_SHELL_TRAY: &str = "Shell_TrayWnd";
pub const CLASS_TRAY_NOTIFY: &str = "TrayNotifyWnd";
pub const CLASS_TRAY_CLOCK: &str = "TrayClockWClass";
pub const CLASS_BUTTON: &str = "button";
pub const CLASS_TOOLTIPS: &str = "tooltips_class32";

// Win32 window and dialog messages handled in Tray_WndProc / DlgProcs
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_ENDSESSION: u32 = 0x0016;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_COPYDATA: u32 = 0x004A;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_DISPLAYCHANGE: u32 = 0x007E;
pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_HOTKEY: u32 = 0x0312;

pub const SC_CLOSE: u32 = 0xF060;
pub const PSN_APPLY: u32 = 0xFFFF_FF36; // (UINT)(-202)

// Authentic Tray_WndProc (0x401786) timer IDs (sub_40ECFF)
pub const TIMER_AUTO_HIDE_CHECK: u32 = 2;
pub const TIMER_AUTO_UNHIDE: u32 = 3;
pub const TIMER_STARTUP_DEFER: u32 = 8;
pub const TIMER_DRAG_START_BTN: u32 = 12;

// Shell_TrayWnd child control IDs (sub_403DE5, sub_404075)
pub const IDC_TRAY_NOTIFY: u32 = 0x012F; // 303
pub const IDC_START_BUTTON: u32 = 0x0130; // 304

// Authentic EXPLORER.EXE WM_COMMAND identifiers (sub_407CFE, Menus 204/205/207/209, Accel 251)
pub const IDM_START_CLICK: u32 = 304; // 0x130
pub const IDM_START_PRESS: u32 = 305; // 0x131
pub const IDM_START_OPEN: u32 = 306; // 0x132

pub const IDM_GROUP_RESTORE: u32 = 310;
pub const IDM_GROUP_MINIMIZE: u32 = 311;
pub const IDM_GROUP_MAXIMIZE: u32 = 312;
pub const IDM_GROUP_CLOSE: u32 = 48913;

pub const IDM_RUN: u32 = 401; // 0x191
pub const IDM_LOGOFF: u32 = 402; // 0x192
pub const IDM_CASCADE: u32 = 403; // 0x193
pub const IDM_HORIZTILE: u32 = 404; // 0x194
pub const IDM_VERTTILE: u32 = 405; // 0x195
pub const IDM_ADJUST_DATETIME: u32 = 408; // 0x198
pub const IDM_SUSPEND: u32 = 409; // 0x199
pub const IDM_EJECTPC: u32 = 410; // 0x19A
pub const IDM_TASKMGR: u32 = 411; // 0x19B
pub const IDM_TRAYPROPERTIES: u32 = 413; // 0x19D
pub const IDM_WINDOWSUPDATE: u32 = 414; // 0x19E
pub const IDM_MINIMIZEALL: u32 = 415; // 0x19F
pub const IDM_UNDO: u32 = 416; // 0x1A0
pub const IDM_OPEN_ACTIVE_PRINTERS: u32 = 418; // 0x1A2
pub const IDM_MINIMIZEALL_HOTKEY: u32 = 419; // 0x1A3

pub const IDM_DOCUMENTS: u32 = 501; // 0x1F5
pub const IDM_HELP: u32 = 503; // 0x1F7
pub const IDM_PROGRAMS: u32 = 504; // 0x1F8
pub const IDM_CONTROLPANEL: u32 = 505; // 0x1F9
pub const IDM_SHUTDOWN: u32 = 506; // 0x1FA
pub const IDM_FAVORITES: u32 = 507; // 0x1FB
pub const IDM_SETTINGS: u32 = 508; // 0x1FC
pub const IDM_PRINTERS: u32 = 510; // 0x1FE
pub const IDM_SETTINGS_EXTRA: u32 = 511; // 0x1FF
pub const IDM_FIND_MENU: u32 = 520; // 0x208
pub const IDM_FIND_FIRST: u32 = 521; // 0x209
pub const IDM_FIND_LAST: u32 = 550; // 0x226
pub const IDM_AD_CUSTOMIZE: u32 = 552;
pub const IDM_AD_UPDATE_NOW: u32 = 553;
pub const IDM_AD_VIEW_AS_WEBPAGE: u32 = 554;
pub const IDM_FOLDER_OPTIONS: u32 = 555;
pub const IDM_ACTIVE_DESKTOP: u32 = 556;

pub const IDM_CYCLE_FOCUS: u32 = 41008; // 0xA030
pub const IDM_REFRESH: u32 = 41061; // 0xA065
pub const IDM_FIND_FILES: u32 = 41093; // 0xA085
pub const IDM_FIND_COMPUTER: u32 = 41094; // 0xA086

// Authentic RT_DIALOG resource IDs
pub const IDD_TASKBAR_OPTIONS: u32 = 6;
pub const IDD_DESKBAR_OPTIONS: u32 = 7;
pub const IDD_START_MENU_PROGRAMS: u32 = 9;

// Authentic RT_MENU resource IDs
pub const IDM_MENU_START: u32 = 204;
pub const IDM_MENU_TRAY_CONTEXT: u32 = 205;
pub const IDM_MENU_PRINTER_CONTEXT: u32 = 207;
pub const IDM_MENU_GROUP_CONTEXT: u32 = 209;

// Authentic RT_ACCELERATOR resource ID
pub const IDA_TRAY_ACCEL: u32 = 251;

// Dialog 6 (Taskbar Options) control IDs
pub const IDC_PREVIEW_FRAME: u32 = 1111;
pub const IDC_PREVIEW_STARTMENU: u32 = 1112;
pub const IDC_PREVIEW_TASKBAR: u32 = 1113;
pub const IDC_PREVIEW_CLOCK: u32 = 1114;
pub const IDC_PREVIEW_AUTOHIDE: u32 = 1115;
pub const IDC_ALWAYS_ON_TOP: u32 = 1101;
pub const IDC_AUTO_HIDE: u32 = 1102;
pub const IDC_SHOW_CLOCK: u32 = 1103;
pub const IDC_SHOW_SMALL_ICONS: u32 = 1130;

// Dialog 7 (DeskBar Options) control IDs
pub const IDC_DESKBAR_LIST: u32 = 1135;
pub const IDC_DESKBAR_ADD: u32 = 1132;
pub const IDC_DESKBAR_REMOVE: u32 = 1133;
pub const IDC_DESKBAR_PROPERTIES: u32 = 1134;

// Dialog 9 (Start Menu Programs) control IDs
pub const IDC_GROUP_CUSTOMIZE: u32 = 300;
pub const IDC_GROUP_DOCUMENTS: u32 = 301;
pub const IDC_ICON_STARTMENU: u32 = 650;
pub const IDC_TEXT_STARTMENU: u32 = 651;
pub const IDC_ICON_DOCUMENTS: u32 = 652;
pub const IDC_TEXT_DOCUMENTS: u32 = 653;
pub const IDC_CLEAR_DOCS: u32 = 1125;
pub const IDC_ADD_PROGRAM: u32 = 1126;
pub const IDC_REMOVE_PROGRAM: u32 = 1127;
pub const IDC_ADVANCED: u32 = 1128;

// Authentic state bitmasks from EXPLORER.EXE globals
// dword_415034: taskbar option flags
pub const TRAY_FLAG_ALWAYS_ON_TOP: u32 = 0x0000_0001;
pub const TRAY_FLAG_SMALL_ICONS: u32 = 0x0000_0002;
pub const TRAY_FLAG_RESIZING: u32 = 0x0000_0020;
pub const TRAY_FLAG_START_OPEN: u32 = 0x0000_0100;
pub const TRAY_FLAG_ACTIVE: u32 = 0x0000_0200;
pub const TRAY_FLAG_HIDE_CLOCK: u32 = 0x0000_1000;

// dword_4150F0: auto-hide state flags
pub const AUTOHIDE_ENABLED: u32 = 0x0000_0001;
pub const AUTOHIDE_HIDDEN: u32 = 0x0000_0002;

// Explorer_ParseCmdLine (sub_40C8CF) flags
pub const CMD_FLAG_NEW_WINDOW: u32 = 0x0000_0001; // /N
pub const CMD_FLAG_SINGLE_WINDOW: u32 = 0x0000_0002; // /S
pub const CMD_FLAG_EXPLORE: u32 = 0x0000_0008; // /E
pub const CMD_FLAG_ROOT: u32 = 0x0000_0010; // /ROOT
pub const CMD_FLAG_ROOT_CLSID: u32 = 0x0000_0020; // /ROOT,<CLSID>
pub const CMD_FLAG_SELECT: u32 = 0x0000_0040; // /SELECT
pub const CMD_FLAG_EMBEDDING: u32 = 0x0000_0080; // -embedding
pub const CMD_FLAG_INPROC: u32 = 0x0000_0400; // /InProc
pub const CMD_FLAG_NO_UI: u32 = 0x0000_1000; // /NoUI

// ---------------------------------------------------------------------------
// Exact extracted RT_DIALOG templates (3 dialogs, 23 controls)
// ---------------------------------------------------------------------------

pub const DLG_TASKBAR_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1111,
        class_name: "STATIC",
        text: "",
        style: 1409290254,
        ex_style: 0,
        x: 14,
        y: 14,
        cx: 183,
        cy: 82,
    },
    RecompControlSpec {
        id: 1112,
        class_name: "STATIC",
        text: "",
        style: 1409286158,
        ex_style: 0,
        x: 16,
        y: 15,
        cx: 50,
        cy: 60,
    },
    RecompControlSpec {
        id: 1113,
        class_name: "STATIC",
        text: "",
        style: 1409286158,
        ex_style: 0,
        x: 16,
        y: 76,
        cx: 183,
        cy: 20,
    },
    RecompControlSpec {
        id: 1115,
        class_name: "STATIC",
        text: "",
        style: 1409286158,
        ex_style: 0,
        x: 16,
        y: 76,
        cx: 183,
        cy: 20,
    },
    RecompControlSpec {
        id: 1114,
        class_name: "STATIC",
        text: "",
        style: 1409286158,
        ex_style: 0,
        x: 156,
        y: 76,
        cx: 41,
        cy: 3,
    },
    RecompControlSpec {
        id: 1101,
        class_name: "BUTTON",
        text: "Always on &top",
        style: 1342242819,
        ex_style: 0,
        x: 14,
        y: 107,
        cx: 122,
        cy: 10,
    },
    RecompControlSpec {
        id: 1102,
        class_name: "BUTTON",
        text: "A&uto hide",
        style: 1342242819,
        ex_style: 0,
        x: 14,
        y: 126,
        cx: 122,
        cy: 10,
    },
    RecompControlSpec {
        id: 1130,
        class_name: "BUTTON",
        text: "Show &small icons in Start menu",
        style: 1342242819,
        ex_style: 0,
        x: 14,
        y: 145,
        cx: 122,
        cy: 10,
    },
    RecompControlSpec {
        id: 1103,
        class_name: "BUTTON",
        text: "Show &clock",
        style: 1342242819,
        ex_style: 0,
        x: 14,
        y: 164,
        cx: 122,
        cy: 10,
    },
];

pub const DLG_TASKBAR_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TASKBAR_OPTIONS,
    title: "Taskbar Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429026500,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 212,
    cy: 188,
    controls: DLG_TASKBAR_OPTIONS_CONTROLS,
};

pub const DLG_DESKBAR_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1135,
        class_name: "SysListView32",
        text: "",
        style: 1350680591,
        ex_style: 0,
        x: 13,
        y: 14,
        cx: 177,
        cy: 71,
    },
    RecompControlSpec {
        id: 1132,
        class_name: "BUTTON",
        text: "&Add",
        style: 1476460544,
        ex_style: 0,
        x: 13,
        y: 91,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: 1133,
        class_name: "BUTTON",
        text: "Remo&ve",
        style: 1476460544,
        ex_style: 0,
        x: 69,
        y: 91,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: 1134,
        class_name: "BUTTON",
        text: "P&roperties",
        style: 1476460544,
        ex_style: 0,
        x: 125,
        y: 91,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_DESKBAR_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DESKBAR_OPTIONS,
    title: "DeskBar Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429026500,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 212,
    cy: 188,
    controls: DLG_DESKBAR_OPTIONS_CONTROLS,
};

pub const DLG_START_MENU_PROGRAMS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 300,
        class_name: "BUTTON",
        text: "Customize Start menu",
        style: 1342177287,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 197,
        cy: 87,
    },
    RecompControlSpec {
        id: 301,
        class_name: "BUTTON",
        text: "Documents menu",
        style: 1342177287,
        ex_style: 0,
        x: 7,
        y: 97,
        cx: 197,
        cy: 66,
    },
    RecompControlSpec {
        id: 650,
        class_name: "STATIC",
        text: "#107",
        style: 1342177283,
        ex_style: 0,
        x: 20,
        y: 25,
        cx: 18,
        cy: 20,
    },
    RecompControlSpec {
        id: 651,
        class_name: "STATIC",
        text: "You can customize your Start menu by adding or removing items from it.",
        style: 1342308352,
        ex_style: 0,
        x: 52,
        y: 25,
        cx: 131,
        cy: 20,
    },
    RecompControlSpec {
        id: 1126,
        class_name: "BUTTON",
        text: "&Add...",
        style: 1342242816,
        ex_style: 0,
        x: 23,
        y: 71,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: 1127,
        class_name: "BUTTON",
        text: "&Remove...",
        style: 1342242816,
        ex_style: 0,
        x: 79,
        y: 71,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1128,
        class_name: "BUTTON",
        text: "A&dvanced...",
        style: 1342242816,
        ex_style: 0,
        x: 136,
        y: 71,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: 652,
        class_name: "STATIC",
        text: "#108",
        style: 1342177283,
        ex_style: 0,
        x: 20,
        y: 115,
        cx: 18,
        cy: 20,
    },
    RecompControlSpec {
        id: 653,
        class_name: "STATIC",
        text: "Click the Clear button to remove the contents of the Documents menu and other personal history lists.",
        style: 1342308352,
        ex_style: 0,
        x: 52,
        y: 108,
        cx: 131,
        cy: 30,
    },
    RecompControlSpec {
        id: 1125,
        class_name: "BUTTON",
        text: "&Clear",
        style: 1342242816,
        ex_style: 0,
        x: 136,
        y: 141,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_START_MENU_PROGRAMS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_START_MENU_PROGRAMS,
    title: "Start Menu Programs",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429026500,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 212,
    cy: 188,
    controls: DLG_START_MENU_PROGRAMS_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_TASKBAR_OPTIONS,
    &DLG_DESKBAR_OPTIONS,
    &DLG_START_MENU_PROGRAMS,
];

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS
        .iter()
        .copied()
        .find(|spec| spec.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Exact extracted RT_MENU trees (4 menus: 204, 205, 207, 209)
// ---------------------------------------------------------------------------

pub const MENU_204_PROGRAMS_CHILDREN: &[RecompMenuItem] = &[RecompMenuItem {
    id: 513,
    flags: 3,
    text: "(Empty)    ",
    children: &[],
}];

pub const MENU_204_FAVORITES_CHILDREN: &[RecompMenuItem] = &[RecompMenuItem {
    id: 515,
    flags: 0,
    text: "(Empty)    ",
    children: &[],
}];

pub const MENU_204_DOCUMENTS_CHILDREN: &[RecompMenuItem] = &[RecompMenuItem {
    id: 514,
    flags: 3,
    text: "(Empty)    ",
    children: &[],
}];

pub const MENU_204_ACTIVE_DESKTOP_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 554,
        flags: 0,
        text: "View as &Web Page",
        children: &[],
    },
    RecompMenuItem {
        id: 552,
        flags: 0,
        text: "&Customize my Desktop...",
        children: &[],
    },
    RecompMenuItem {
        id: 553,
        flags: 0,
        text: "&Update Now",
        children: &[],
    },
];

pub const MENU_204_SETTINGS_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 505,
        flags: 0,
        text: "&Control Panel",
        children: &[],
    },
    RecompMenuItem {
        id: 510,
        flags: 0,
        text: "&Printers",
        children: &[],
    },
    RecompMenuItem {
        id: 413,
        flags: 0,
        text: "&Taskbar && Start Menu...",
        children: &[],
    },
    RecompMenuItem {
        id: 555,
        flags: 0,
        text: "&Folder Options...",
        children: &[],
    },
    RecompMenuItem {
        id: 556,
        flags: 0,
        text: "&Active Desktop",
        children: MENU_204_ACTIVE_DESKTOP_CHILDREN,
    },
    RecompMenuItem {
        id: 415,
        flags: 2048,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 414,
        flags: 0,
        text: "Windows Update...",
        children: &[],
    },
];

pub const MENU_204_FIND_CHILDREN: &[RecompMenuItem] = &[RecompMenuItem {
    id: 4294967295,
    flags: 2048,
    text: "",
    children: &[],
}];

pub const MENU_204_ROOT_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 4294967295,
        flags: 2048,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 504,
        flags: 0,
        text: "&Programs",
        children: MENU_204_PROGRAMS_CHILDREN,
    },
    RecompMenuItem {
        id: 507,
        flags: 0,
        text: "F&avorites",
        children: MENU_204_FAVORITES_CHILDREN,
    },
    RecompMenuItem {
        id: 501,
        flags: 0,
        text: "&Documents",
        children: MENU_204_DOCUMENTS_CHILDREN,
    },
    RecompMenuItem {
        id: 508,
        flags: 0,
        text: "&Settings",
        children: MENU_204_SETTINGS_CHILDREN,
    },
    RecompMenuItem {
        id: 520,
        flags: 0,
        text: "&Find",
        children: MENU_204_FIND_CHILDREN,
    },
    RecompMenuItem {
        id: 503,
        flags: 0,
        text: "&Help",
        children: &[],
    },
    RecompMenuItem {
        id: 401,
        flags: 0,
        text: "&Run...",
        children: &[],
    },
    RecompMenuItem {
        id: 450,
        flags: 2048,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 402,
        flags: 0,
        text: "&Log Off %s...",
        children: &[],
    },
    RecompMenuItem {
        id: 409,
        flags: 0,
        text: "Suspe&nd",
        children: &[],
    },
    RecompMenuItem {
        id: 410,
        flags: 0,
        text: "&Eject PC",
        children: &[],
    },
    RecompMenuItem {
        id: 506,
        flags: 0,
        text: "Sh&ut Down...",
        children: &[],
    },
];

pub const MENU_START: &[RecompMenuItem] = &[RecompMenuItem {
    id: 0,
    flags: 0,
    text: "",
    children: MENU_204_ROOT_CHILDREN,
}];

pub const MENU_205_ROOT_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 408,
        flags: 0,
        text: "&Adjust Date/Time",
        children: &[],
    },
    RecompMenuItem {
        id: 403,
        flags: 0,
        text: "Ca&scade Windows",
        children: &[],
    },
    RecompMenuItem {
        id: 404,
        flags: 0,
        text: "Tile Windows &Horizontally",
        children: &[],
    },
    RecompMenuItem {
        id: 405,
        flags: 0,
        text: "Tile Windows V&ertically",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 415,
        flags: 0,
        text: "&Minimize All Windows",
        children: &[],
    },
    RecompMenuItem {
        id: 416,
        flags: 0,
        text: "&Undo",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 413,
        flags: 128,
        text: "P&roperties",
        children: &[],
    },
];

pub const MENU_TRAY_CONTEXT: &[RecompMenuItem] = &[RecompMenuItem {
    id: 0,
    flags: 144,
    text: "",
    children: MENU_205_ROOT_CHILDREN,
}];

pub const MENU_207_ROOT_CHILDREN: &[RecompMenuItem] = &[RecompMenuItem {
    id: 418,
    flags: 128,
    text: "Open Active &Printers",
    children: &[],
}];

pub const MENU_PRINTER_CONTEXT: &[RecompMenuItem] = &[RecompMenuItem {
    id: 0,
    flags: 144,
    text: "",
    children: MENU_207_ROOT_CHILDREN,
}];

pub const MENU_209_ROOT_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 403,
        flags: 0,
        text: "C&ascade",
        children: &[],
    },
    RecompMenuItem {
        id: 404,
        flags: 0,
        text: "Tile &Horizontally",
        children: &[],
    },
    RecompMenuItem {
        id: 405,
        flags: 0,
        text: "Tile &Vertically",
        children: &[],
    },
    RecompMenuItem {
        id: 4294967295,
        flags: 2048,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 310,
        flags: 3,
        text: "&Restore",
        children: &[],
    },
    RecompMenuItem {
        id: 311,
        flags: 3,
        text: "Mi&nimize",
        children: &[],
    },
    RecompMenuItem {
        id: 312,
        flags: 3,
        text: "Ma&ximize",
        children: &[],
    },
    RecompMenuItem {
        id: 4294967295,
        flags: 2048,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 48913,
        flags: 3,
        text: "&Close",
        children: &[],
    },
];

pub const MENU_GROUP_CONTEXT: &[RecompMenuItem] = &[RecompMenuItem {
    id: 4294967295,
    flags: 0,
    text: "",
    children: MENU_209_ROOT_CHILDREN,
}];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDM_MENU_START, MENU_START),
    (IDM_MENU_TRAY_CONTEXT, MENU_TRAY_CONTEXT),
    (IDM_MENU_PRINTER_CONTEXT, MENU_PRINTER_CONTEXT),
    (IDM_MENU_GROUP_CONTEXT, MENU_GROUP_CONTEXT),
];

pub fn menu_items(res_id: u32) -> Option<&'static [RecompMenuItem]> {
    ALL_MENUS
        .iter()
        .find(|(id, _)| *id == res_id)
        .map(|(_, items)| *items)
}

// ---------------------------------------------------------------------------
// Exact extracted RT_ACCELERATOR table (res ID 251, 9 entries)
// ---------------------------------------------------------------------------

pub const ACCEL_TRAY: &[RecompAccel] = &[
    RecompAccel {
        virt: 16,
        key: 115,
        cmd: 305,
    },
    RecompAccel {
        virt: 3,
        key: 9,
        cmd: 41008,
    },
    RecompAccel {
        virt: 7,
        key: 9,
        cmd: 41008,
    },
    RecompAccel {
        virt: 3,
        key: 116,
        cmd: 41061,
    },
    RecompAccel {
        virt: 3,
        key: 117,
        cmd: 41008,
    },
    RecompAccel {
        virt: 19,
        key: 13,
        cmd: 413,
    },
    RecompAccel {
        virt: 11,
        key: 90,
        cmd: 416,
    },
    RecompAccel {
        virt: 3,
        key: 114,
        cmd: 41093,
    },
    RecompAccel {
        virt: 147,
        key: 77,
        cmd: 419,
    },
];

// ---------------------------------------------------------------------------
// Exact extracted RT_STRING table (33 entries)
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (509, "Windows Explorer"),
    (513, "Windows"),
    (515, "Could not load or run '%1' specified in the WIN.INI file. Make sure the file exists on your computer or remove the reference to it in the WIN.INI file."),
    (516, "%1!ld! document(s) pending for %2"),
    (517, "%s (error)"),
    (518, "Taskbar"),
    (524, "Desktop"),
    (527, "Unable to run this command."),
    (529, "There is not enough memory to complete this operation."),
    (530, "Unable to run command.\nThe folder '%1' has been removed."),
    (531, "My Computer or Windows Explorer has not been properly initialized yet. Try again later."),
    (533, "Click here to begin."),
    (534, "&Undo %s"),
    (535, "Cascade"),
    (536, "Tile"),
    (537, "Minimize All"),
    (538, "Windows is running in safe mode.\n\nThis special diagnostic mode of Windows enables you to fix the problem that is keeping you from starting Windows normally."),
    (539, " The problem could be caused by your network or hardware settings. Make sure these settings are correct in Control Panel, and then try starting Windows again."),
    (540, " For more information, see the Troubleshooting section in Help. While in safe mode, some of your devices may not be available."),
    (578, "Start"),
    (579, "There was an internal error and one of the windows you were using has been closed. It is recommended that you save your work and close all programs, and then restart your computer."),
    (580, "Restrictions"),
    (581, "This operation has been cancelled due to restrictions in effect on this computer. Please contact your system administrator."),
    (605, "Surface/Restore Desktop"),
    (651, "The object that '%1'\nrefers to has been removed or is unaccessible."),
    (701, "Windows was unable to change the display settings for the new configuration.  Return the computer to the previous state, shut down Windows, and restart the computer in the desired configuration."),
    (702, "There may be a problem with your display settings if you continue. To safely change to a new configuration, you should shut down Windows and restart the computer in the desired configuration. Do you want to continue anyway?"),
    (705, "A toolbar is already hidden on this side of your screen.\nYou can have only one auto-hide toolbar per side."),
    (711, "You cannot drag an item onto a button on the taskbar.\n\nHowever, if you do this without releasing the mouse button, the window will open and you can then drag the item into the window."),
    (716, " (Common)"),
    (717, "This pre-release version of \"Internet Explorer 4.0\" Desktop/Explorer has expired. Please update to the latest release of \"Internet Explorer 4.0\" from WWW.MICROSOFT.COM"),
    (722, "Run"),
    (730, "&Log Off..."),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

// ---------------------------------------------------------------------------
// Reassembled EXPLORER.EXE state and WndProc/DlgProc dispatch
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedCmdLine {
    pub flags: u32,
    pub target_path: Option<String>,
    pub root_path: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExplorerAction {
    OpenStartMenu,
    OpenRunDialog,
    LogoffDialog,
    CascadeWindows,
    TileWindowsHorizontal,
    TileWindowsVertical,
    MinimizeAllWindows,
    UndoArrangement(u32),
    RunControlPanel(&'static str),
    SuspendSystem,
    EjectPc,
    LaunchTaskManager,
    OpenTaskbarProperties,
    OpenWindowsUpdate,
    OpenFolderOptions,
    OpenShellFolder(u32),
    OpenHelp,
    ShutDownDialog,
    OpenFindExtension(u32),
    FindFiles,
    FindComputer,
    CycleFocus,
    RefreshShell,
    OpenActivePrinters,
    ActiveDesktopCommand(u32),
    ClearDocumentsMru,
    AddStartMenuShortcut,
    RemoveStartMenuShortcut,
    ExploreStartMenuFolder,
    RestrictedCancelled,
}

#[derive(Clone, Debug)]
pub struct Win95ExplorerRecomp {
    pub root_hwnd: u32,
    pub start_button_hwnd: RecompHwnd,
    pub tray_notify_hwnd: RecompHwnd,
    pub tray_clock_hwnd: RecompHwnd,
    pub tooltips_hwnd: RecompHwnd,
    /// Mirrors `dword_415034`: always on top (0x1), small icons (0x2), hide clock (0x1000).
    pub tray_flags: u32,
    /// Mirrors `dword_4150F0`: auto-hide enabled (0x1), currently hidden (0x2).
    pub autohide_flags: u32,
    /// Mirrors `dword_4150E8`: docked screen edge (0=left, 1=top, 2=right, 3=bottom).
    pub docked_edge: u32,
    pub start_menu_open: bool,
    pub focus_ring_index: u8,
    pub undo_action_string_id: Option<u32>,
    pub minimized_all: bool,
    pub documents_mru_cleared: bool,
    pub active_desktop_web_view: bool,
    pub shutdown_requested: bool,
    pub logoff_requested: bool,
    pub restrictions_no_find: bool,
    pub restrictions_no_tray_context_menu: bool,
    pub last_command: Option<u32>,
    pub last_action: Option<ExplorerAction>,
    pub active_dialog: Option<RecompDialogTree>,
    pub open_prop_pages: Vec<u32>,
    pub prop_sheet_dirty: bool,
    pub parsed_cmd_line: ParsedCmdLine,
    next_dialog_hwnd: u32,
}

impl Default for Win95ExplorerRecomp {
    fn default() -> Self {
        Self::new(0x0001_0000)
    }
}

impl Win95ExplorerRecomp {
    pub fn new(root_hwnd: u32) -> Self {
        let start_text = load_string(578).unwrap_or("Start").to_string();
        let tooltip_text = load_string(533)
            .unwrap_or("Click here to begin.")
            .to_string();
        let start_button_hwnd = RecompHwnd {
            hwnd: root_hwnd + 1,
            control_id: IDC_START_BUTTON,
            class_name: CLASS_BUTTON,
            text: start_text,
            style: 0x5400_0D80,
            ex_style: 0,
            rect: PxRect {
                x: 2,
                y: 2,
                w: 54,
                h: 22,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let tray_notify_hwnd = RecompHwnd {
            hwnd: root_hwnd + 2,
            control_id: IDC_TRAY_NOTIFY,
            class_name: CLASS_TRAY_NOTIFY,
            text: String::new(),
            style: 0x5600_0000,
            ex_style: 0x0002_0000,
            rect: PxRect {
                x: 560,
                y: 2,
                w: 78,
                h: 22,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let tray_clock_hwnd = RecompHwnd {
            hwnd: root_hwnd + 3,
            control_id: 0,
            class_name: CLASS_TRAY_CLOCK,
            text: "12:00 PM".to_string(),
            style: 0x5000_0000,
            ex_style: 0,
            rect: PxRect {
                x: 580,
                y: 4,
                w: 54,
                h: 18,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let tooltips_hwnd = RecompHwnd {
            hwnd: root_hwnd + 4,
            control_id: 0,
            class_name: CLASS_TOOLTIPS,
            text: tooltip_text,
            style: 0x8000_0003,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: 0,
                w: 0,
                h: 0,
            },
            visible: false,
            enabled: true,
            checked: false,
        };

        Self {
            root_hwnd,
            start_button_hwnd,
            tray_notify_hwnd,
            tray_clock_hwnd,
            tooltips_hwnd,
            tray_flags: TRAY_FLAG_ALWAYS_ON_TOP,
            autohide_flags: 0,
            docked_edge: 3,
            start_menu_open: false,
            focus_ring_index: 0,
            undo_action_string_id: None,
            minimized_all: false,
            documents_mru_cleared: false,
            active_desktop_web_view: false,
            shutdown_requested: false,
            logoff_requested: false,
            restrictions_no_find: false,
            restrictions_no_tray_context_menu: false,
            last_command: None,
            last_action: None,
            active_dialog: None,
            open_prop_pages: Vec::new(),
            prop_sheet_dirty: false,
            parsed_cmd_line: ParsedCmdLine {
                flags: 0,
                target_path: None,
                root_path: None,
            },
            next_dialog_hwnd: root_hwnd + 0x0100,
        }
    }

    /// Reassembled `WinMain` (`sub_4031AB`) entry initialization.
    pub fn win_main(cmd_line: &str) -> Self {
        let mut app = Self::default();
        app.parsed_cmd_line = Self::parse_cmd_line(cmd_line);
        app.tray_wnd_proc(WM_CREATE, 0, 0);
        app
    }

    /// Reassembled `Explorer_ParseCmdLine` (`sub_40C8CF`).
    pub fn parse_cmd_line(cmd_line: &str) -> ParsedCmdLine {
        let trimmed = cmd_line.trim();
        if trimmed.is_empty() {
            return ParsedCmdLine {
                flags: CMD_FLAG_NEW_WINDOW | CMD_FLAG_EXPLORE,
                target_path: Some("C:\\".to_string()),
                root_path: None,
            };
        }

        let mut flags = 0u32;
        let mut target_path = None;
        let mut root_path = None;
        let tokens: Vec<&str> = trimmed
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        let mut idx = 0;
        while idx < tokens.len() {
            let tok = tokens[idx];
            if tok.eq_ignore_ascii_case("/N") {
                flags |= CMD_FLAG_NEW_WINDOW;
            } else if tok.eq_ignore_ascii_case("/S") {
                flags |= CMD_FLAG_SINGLE_WINDOW;
            } else if tok.eq_ignore_ascii_case("/E") {
                flags |= CMD_FLAG_EXPLORE;
            } else if tok.eq_ignore_ascii_case("/SELECT") {
                flags |= CMD_FLAG_SELECT;
            } else if tok.eq_ignore_ascii_case("/NoUI") {
                flags |= CMD_FLAG_NO_UI;
            } else if tok.eq_ignore_ascii_case("-embedding") {
                flags |= CMD_FLAG_EMBEDDING;
            } else if tok.eq_ignore_ascii_case("/InProc") {
                if idx + 1 < tokens.len() {
                    idx += 1;
                    flags |= CMD_FLAG_INPROC;
                }
            } else if tok.eq_ignore_ascii_case("/ROOT") {
                if idx + 1 < tokens.len() {
                    idx += 1;
                    let arg = tokens[idx];
                    if arg.starts_with('{') && arg.ends_with('}') {
                        flags |= CMD_FLAG_ROOT_CLSID;
                    }
                    root_path = Some(arg.to_string());
                    flags |= CMD_FLAG_ROOT;
                }
            } else {
                target_path = Some(tok.to_string());
            }
            idx += 1;
        }

        ParsedCmdLine {
            flags,
            target_path,
            root_path,
        }
    }

    pub fn always_on_top(&self) -> bool {
        (self.tray_flags & TRAY_FLAG_ALWAYS_ON_TOP) != 0
    }

    pub fn auto_hide(&self) -> bool {
        (self.autohide_flags & AUTOHIDE_ENABLED) != 0
    }

    pub fn show_small_icons(&self) -> bool {
        (self.tray_flags & TRAY_FLAG_SMALL_ICONS) != 0
    }

    pub fn show_clock(&self) -> bool {
        (self.tray_flags & TRAY_FLAG_HIDE_CLOCK) == 0
    }

    /// Reassembled `Tray_AddPropSheetPages` (`sub_40E6A8`) + `Tray_Properties` (`sub_40F9E5`).
    /// Adds Dialog 6 (Taskbar Options), Dialog 9 (Start Menu Programs), and Dialog 7
    /// (DeskBar Options) when `ctrl_held` is true (`GetAsyncKeyState(VK_CONTROL) < 0`).
    pub fn open_taskbar_properties(&mut self, ctrl_held: bool) -> &[u32] {
        self.open_prop_pages.clear();
        self.open_prop_pages.push(IDD_TASKBAR_OPTIONS);
        self.open_prop_pages.push(IDD_START_MENU_PROGRAMS);
        if ctrl_held {
            self.open_prop_pages.push(IDD_DESKBAR_OPTIONS);
        }
        self.prop_sheet_dirty = false;
        self.open_dialog(IDD_TASKBAR_OPTIONS);
        &self.open_prop_pages
    }

    /// Instantiates a dialog in exact `DLGTEMPLATE` HWND order and runs its `WM_INITDIALOG`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base = self.next_dialog_hwnd;
        self.next_dialog_hwnd += 0x0100;
        let mut tree = RecompDialogTree::from_spec(spec, base, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_TASKBAR_OPTIONS => {
                // Reassembled WM_INITDIALOG in sub_40E54F
                for child in &mut tree.children {
                    match child.control_id {
                        IDC_ALWAYS_ON_TOP => child.checked = self.always_on_top(),
                        IDC_AUTO_HIDE => child.checked = self.auto_hide(),
                        IDC_SHOW_SMALL_ICONS => child.checked = self.show_small_icons(),
                        IDC_SHOW_CLOCK => child.checked = self.show_clock(),
                        _ => {}
                    }
                }
            }
            IDD_START_MENU_PROGRAMS => {
                // Reassembled WM_INITDIALOG in sub_40C546 (sub_40C42B)
                for child in &mut tree.children {
                    if child.control_id == IDC_CLEAR_DOCS {
                        child.enabled = !self.documents_mru_cleared;
                    }
                }
            }
            IDD_DESKBAR_OPTIONS => {
                // Reassembled WM_INITDIALOG in sub_412358
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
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

    /// Reassembled `Shell_TrayWnd` `Tray_WndProc` (`sub_401786`).
    pub fn tray_wnd_proc(&mut self, msg: u32, wparam: u32, lparam: u32) -> i32 {
        match msg {
            WM_CREATE => {
                self.tray_clock_hwnd.visible = self.show_clock();
                0
            }
            WM_DESTROY => {
                self.start_menu_open = false;
                0
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                if width > 140 {
                    self.tray_notify_hwnd.rect.x = width - self.tray_notify_hwnd.rect.w - 2;
                    self.tray_clock_hwnd.rect.x = width - self.tray_clock_hwnd.rect.w - 6;
                }
                0
            }
            WM_ACTIVATE => {
                if wparam != 0 {
                    self.tray_flags |= TRAY_FLAG_ACTIVE;
                    self.autohide_flags &= !AUTOHIDE_HIDDEN;
                } else {
                    self.tray_flags &= !TRAY_FLAG_ACTIVE;
                }
                0
            }
            WM_SETFOCUS => {
                self.focus_ring_index = 0;
                0
            }
            WM_CLOSE => {
                self.wm_command(IDM_SHUTDOWN);
                0
            }
            WM_SYSCOMMAND => {
                if (wparam & 0xFFF0) == SC_CLOSE {
                    self.wm_command(IDM_SHUTDOWN);
                    0
                } else {
                    1
                }
            }
            WM_COMMAND => {
                let cmd_id = wparam & 0xFFFF;
                i32::from(self.wm_command(cmd_id))
            }
            WM_TIMER => {
                // Reassembled Tray_OnTimer (sub_40ECFF)
                match wparam {
                    TIMER_AUTO_HIDE_CHECK => {
                        if self.auto_hide()
                            && (self.tray_flags & TRAY_FLAG_RESIZING) == 0
                            && (self.tray_flags & TRAY_FLAG_ACTIVE) == 0
                        {
                            self.autohide_flags |= AUTOHIDE_HIDDEN;
                        }
                    }
                    TIMER_AUTO_UNHIDE => {
                        if self.auto_hide() {
                            self.autohide_flags &= !AUTOHIDE_HIDDEN;
                        }
                    }
                    TIMER_DRAG_START_BTN => {
                        self.start_button_hwnd.checked = true;
                    }
                    TIMER_STARTUP_DEFER => {}
                    _ => {}
                }
                0
            }
            WM_CONTEXTMENU => {
                if self.restrictions_no_tray_context_menu {
                    self.last_action = Some(ExplorerAction::RestrictedCancelled);
                    return 0;
                }
                1
            }
            _ => 0,
        }
    }

    /// Reassembled `Tray_OnCommand` (`sub_407CFE`) plus Start/Tray menu commands.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_START_CLICK => {
                // 0x130 posts WM_COMMAND 0x132 (IDM_START_OPEN)
                self.start_button_hwnd.checked = true;
                self.wm_command(IDM_START_OPEN)
            }
            IDM_START_PRESS => {
                // 0x131 depresses and releases Start button
                self.start_button_hwnd.checked = false;
                true
            }
            IDM_START_OPEN => {
                // 0x132 opens Start menu when not already open
                if (self.tray_flags & TRAY_FLAG_START_OPEN) == 0 {
                    self.start_menu_open = true;
                    self.tray_flags |= TRAY_FLAG_START_OPEN;
                    self.last_action = Some(ExplorerAction::OpenStartMenu);
                }
                true
            }
            IDM_RUN => {
                self.start_menu_open = false;
                self.tray_flags &= !TRAY_FLAG_START_OPEN;
                self.last_action = Some(ExplorerAction::OpenRunDialog);
                true
            }
            IDM_LOGOFF => {
                self.logoff_requested = true;
                self.last_action = Some(ExplorerAction::LogoffDialog);
                true
            }
            IDM_CASCADE => {
                self.undo_action_string_id = Some(535);
                self.minimized_all = false;
                self.last_action = Some(ExplorerAction::CascadeWindows);
                true
            }
            IDM_HORIZTILE => {
                self.undo_action_string_id = Some(536);
                self.minimized_all = false;
                self.last_action = Some(ExplorerAction::TileWindowsHorizontal);
                true
            }
            IDM_VERTTILE => {
                self.undo_action_string_id = Some(536);
                self.minimized_all = false;
                self.last_action = Some(ExplorerAction::TileWindowsVertical);
                true
            }
            IDM_ADJUST_DATETIME => {
                self.last_action = Some(ExplorerAction::RunControlPanel("timedate.cpl"));
                true
            }
            IDM_SUSPEND => {
                self.last_action = Some(ExplorerAction::SuspendSystem);
                true
            }
            IDM_EJECTPC => {
                self.last_action = Some(ExplorerAction::EjectPc);
                true
            }
            IDM_TASKMGR => {
                self.last_action = Some(ExplorerAction::LaunchTaskManager);
                true
            }
            IDM_TRAYPROPERTIES => {
                self.open_taskbar_properties(false);
                self.last_action = Some(ExplorerAction::OpenTaskbarProperties);
                true
            }
            IDM_WINDOWSUPDATE => {
                self.last_action = Some(ExplorerAction::OpenWindowsUpdate);
                true
            }
            IDM_MINIMIZEALL | IDM_MINIMIZEALL_HOTKEY => {
                self.undo_action_string_id = Some(537);
                self.minimized_all = true;
                self.last_action = Some(ExplorerAction::MinimizeAllWindows);
                true
            }
            IDM_UNDO => {
                if let Some(prev) = self.undo_action_string_id.take() {
                    if prev == 537 {
                        self.minimized_all = false;
                    }
                    self.last_action = Some(ExplorerAction::UndoArrangement(prev));
                }
                true
            }
            IDM_OPEN_ACTIVE_PRINTERS => {
                self.last_action = Some(ExplorerAction::OpenActivePrinters);
                true
            }
            IDM_DOCUMENTS | IDM_PROGRAMS | IDM_FAVORITES | IDM_SETTINGS_EXTRA => {
                self.last_action = Some(ExplorerAction::OpenShellFolder(cmd_id));
                true
            }
            IDM_HELP => {
                self.last_action = Some(ExplorerAction::OpenHelp);
                true
            }
            IDM_CONTROLPANEL => {
                // sub_40FB55(hwnd, CSIDL_CONTROLS = 3, 2)
                self.last_action = Some(ExplorerAction::OpenShellFolder(3));
                true
            }
            IDM_PRINTERS => {
                // sub_40FB55(hwnd, CSIDL_PRINTERS = 4, 2)
                self.last_action = Some(ExplorerAction::OpenShellFolder(4));
                true
            }
            IDM_SHUTDOWN => {
                self.shutdown_requested = true;
                self.last_action = Some(ExplorerAction::ShutDownDialog);
                true
            }
            IDM_FOLDER_OPTIONS => {
                self.last_action = Some(ExplorerAction::OpenFolderOptions);
                true
            }
            IDM_AD_VIEW_AS_WEBPAGE => {
                self.active_desktop_web_view = !self.active_desktop_web_view;
                self.last_action = Some(ExplorerAction::ActiveDesktopCommand(cmd_id));
                true
            }
            IDM_AD_CUSTOMIZE | IDM_AD_UPDATE_NOW => {
                self.last_action = Some(ExplorerAction::ActiveDesktopCommand(cmd_id));
                true
            }
            IDM_FIND_FIRST..=IDM_FIND_LAST => {
                if self.restrictions_no_find {
                    self.last_action = Some(ExplorerAction::RestrictedCancelled);
                } else {
                    self.last_action =
                        Some(ExplorerAction::OpenFindExtension(cmd_id - IDM_FIND_FIRST));
                }
                true
            }
            IDM_CYCLE_FOCUS => {
                self.focus_ring_index = (self.focus_ring_index + 1) % 3;
                self.last_action = Some(ExplorerAction::CycleFocus);
                true
            }
            IDM_REFRESH => {
                self.last_action = Some(ExplorerAction::RefreshShell);
                true
            }
            IDM_FIND_FILES => {
                self.last_action = Some(ExplorerAction::FindFiles);
                true
            }
            IDM_FIND_COMPUTER => {
                self.last_action = Some(ExplorerAction::FindComputer);
                true
            }
            _ => false,
        }
    }

    /// Reassembled `TaskbarOptionsDlgProc` (`sub_40E54F`), `StartMenuProgramsDlgProc`
    /// (`sub_40C546`), and `DeskBarOptionsDlgProc` (`sub_412358`).
    pub fn dlg_proc(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };

        match res_id {
            IDD_TASKBAR_OPTIONS => match msg {
                WM_COMMAND => {
                    let ctrl_id = wparam & 0xFFFF;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(ctrl) = dlg.children.iter_mut().find(|c| c.control_id == ctrl_id)
                        {
                            if matches!(
                                ctrl_id,
                                IDC_ALWAYS_ON_TOP
                                    | IDC_AUTO_HIDE
                                    | IDC_SHOW_SMALL_ICONS
                                    | IDC_SHOW_CLOCK
                            ) {
                                ctrl.checked = !ctrl.checked;
                                self.prop_sheet_dirty = true;
                                return true;
                            }
                        }
                    }
                    false
                }
                WM_NOTIFY => {
                    if lparam == PSN_APPLY {
                        self.apply_taskbar_options();
                        return true;
                    }
                    false
                }
                _ => false,
            },
            IDD_START_MENU_PROGRAMS => match msg {
                WM_COMMAND => {
                    let ctrl_id = wparam & 0xFFFF;
                    match ctrl_id {
                        IDC_CLEAR_DOCS => {
                            // 0x465 in sub_40C546: clears Documents MRU and disables button
                            self.documents_mru_cleared = true;
                            if let Some(dlg) = self.active_dialog.as_mut() {
                                if let Some(btn) = dlg
                                    .children
                                    .iter_mut()
                                    .find(|c| c.control_id == IDC_CLEAR_DOCS)
                                {
                                    btn.enabled = false;
                                }
                            }
                            self.last_action = Some(ExplorerAction::ClearDocumentsMru);
                            true
                        }
                        IDC_ADD_PROGRAM => {
                            // 0x466 in sub_40C546
                            self.last_action = Some(ExplorerAction::AddStartMenuShortcut);
                            true
                        }
                        IDC_REMOVE_PROGRAM => {
                            // 0x467 in sub_40C546
                            self.last_action = Some(ExplorerAction::RemoveStartMenuShortcut);
                            true
                        }
                        IDC_ADVANCED => {
                            // 0x468 in sub_40C546
                            self.last_action = Some(ExplorerAction::ExploreStartMenuFolder);
                            true
                        }
                        _ => false,
                    }
                }
                _ => false,
            },
            IDD_DESKBAR_OPTIONS => matches!(msg, WM_COMMAND | WM_HELP | WM_CONTEXTMENU),
            _ => false,
        }
    }

    /// Reassembled `TaskbarOptions_Apply` (`sub_40E1E6`).
    pub fn apply_taskbar_options(&mut self) -> bool {
        let Some(dlg) = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_TASKBAR_OPTIONS)
        else {
            return false;
        };

        let is_checked = |id: u32| {
            dlg.children
                .iter()
                .find(|c| c.control_id == id)
                .is_some_and(|c| c.checked)
        };

        if is_checked(IDC_ALWAYS_ON_TOP) {
            self.tray_flags |= TRAY_FLAG_ALWAYS_ON_TOP;
        } else {
            self.tray_flags &= !TRAY_FLAG_ALWAYS_ON_TOP;
        }

        if is_checked(IDC_AUTO_HIDE) {
            self.autohide_flags |= AUTOHIDE_ENABLED;
        } else {
            self.autohide_flags &= !(AUTOHIDE_ENABLED | AUTOHIDE_HIDDEN);
        }

        if is_checked(IDC_SHOW_SMALL_ICONS) {
            self.tray_flags |= TRAY_FLAG_SMALL_ICONS;
        } else {
            self.tray_flags &= !TRAY_FLAG_SMALL_ICONS;
        }

        let show_clock = is_checked(IDC_SHOW_CLOCK);
        if show_clock {
            self.tray_flags &= !TRAY_FLAG_HIDE_CLOCK;
        } else {
            self.tray_flags |= TRAY_FLAG_HIDE_CLOCK;
        }
        self.tray_clock_hwnd.visible = show_clock;
        self.prop_sheet_dirty = false;
        true
    }

    /// Translates a Win32 accelerator key using `ACCEL_TRAY` (res ID 251).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_TRAY
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Renders either the active property page dialog or the taskbar HWND tree to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xC0, 0xC0, 0xC0, 0xFF]);
        }
        let mut children = vec![
            self.start_button_hwnd.clone(),
            self.tray_notify_hwnd.clone(),
        ];
        if self.tray_clock_hwnd.visible {
            children.push(self.tray_clock_hwnd.clone());
        }
        let tree = RecompDialogTree {
            dialog_res_id: 0,
            root_hwnd: self.root_hwnd,
            title: load_string(518).unwrap_or("Taskbar").to_string(),
            client_size: PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
            base_units: DialogBaseUnits::MS_SHELL_DLG_8,
            children,
        };
        tree.render_rgba32(width, height, [0xC0, 0xC0, 0xC0, 0xFF])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_explorer_exe() {
        assert_eq!(ALL_DIALOGS.len(), 3);
        assert_eq!(DLG_TASKBAR_OPTIONS.controls.len(), 9);
        assert_eq!(DLG_DESKBAR_OPTIONS.controls.len(), 4);
        assert_eq!(DLG_START_MENU_PROGRAMS.controls.len(), 10);
        let total_ctrls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_ctrls, 23);

        assert_eq!(ALL_MENUS.len(), 4);
        assert_eq!(menu_items(IDM_MENU_START).unwrap()[0].children.len(), 13);
        assert_eq!(
            menu_items(IDM_MENU_TRAY_CONTEXT).unwrap()[0].children.len(),
            9
        );
        assert_eq!(
            menu_items(IDM_MENU_PRINTER_CONTEXT).unwrap()[0]
                .children
                .len(),
            1
        );
        assert_eq!(
            menu_items(IDM_MENU_GROUP_CONTEXT).unwrap()[0]
                .children
                .len(),
            9
        );

        assert_eq!(ACCEL_TRAY.len(), 9);
        assert_eq!(STRINGS.len(), 33);
        assert_eq!(load_string(509), Some("Windows Explorer"));
        assert_eq!(load_string(518), Some("Taskbar"));
        assert_eq!(load_string(578), Some("Start"));
        assert_eq!(load_string(533), Some("Click here to begin."));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut exp = Win95ExplorerRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = exp.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.title, spec.title);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.text, ctrl.text);
                assert_eq!(hwnd.style, ctrl.style);
                assert_eq!(hwnd.ex_style, ctrl.ex_style);
                let expected_rect = DialogBaseUnits::MS_SHELL_DLG_8
                    .map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy);
                assert_eq!(hwnd.rect, expected_rect);
            }
        }
    }

    #[test]
    fn live_wm_command_dispatch_matches_tray_on_command() {
        let mut exp = Win95ExplorerRecomp::win_main("");
        assert_eq!(
            exp.parsed_cmd_line.flags,
            CMD_FLAG_NEW_WINDOW | CMD_FLAG_EXPLORE
        );

        assert!(exp.wm_command(IDM_START_CLICK));
        assert!(exp.start_menu_open);
        assert_eq!(exp.last_action, Some(ExplorerAction::OpenStartMenu));

        assert!(exp.wm_command(IDM_RUN));
        assert!(!exp.start_menu_open);
        assert_eq!(exp.last_action, Some(ExplorerAction::OpenRunDialog));

        assert!(exp.wm_command(IDM_CASCADE));
        assert_eq!(exp.undo_action_string_id, Some(535));
        assert_eq!(exp.last_action, Some(ExplorerAction::CascadeWindows));

        assert!(exp.wm_command(IDM_MINIMIZEALL));
        assert!(exp.minimized_all);
        assert_eq!(exp.undo_action_string_id, Some(537));

        assert!(exp.wm_command(IDM_UNDO));
        assert!(!exp.minimized_all);
        assert_eq!(exp.undo_action_string_id, None);
        assert_eq!(exp.last_action, Some(ExplorerAction::UndoArrangement(537)));

        assert!(exp.wm_command(IDM_CONTROLPANEL));
        assert_eq!(exp.last_action, Some(ExplorerAction::OpenShellFolder(3)));

        assert!(exp.wm_command(IDM_PRINTERS));
        assert_eq!(exp.last_action, Some(ExplorerAction::OpenShellFolder(4)));

        assert!(exp.wm_command(IDM_ADJUST_DATETIME));
        assert_eq!(
            exp.last_action,
            Some(ExplorerAction::RunControlPanel("timedate.cpl"))
        );

        assert!(exp.wm_command(IDM_FIND_FILES));
        assert_eq!(exp.last_action, Some(ExplorerAction::FindFiles));

        exp.restrictions_no_find = true;
        assert!(exp.wm_command(IDM_FIND_FIRST));
        assert_eq!(exp.last_action, Some(ExplorerAction::RestrictedCancelled));

        assert!(exp.wm_command(IDM_SHUTDOWN));
        assert!(exp.shutdown_requested);
        assert_eq!(exp.last_action, Some(ExplorerAction::ShutDownDialog));
    }

    #[test]
    fn taskbar_properties_and_dialogs_apply_state() {
        let mut exp = Win95ExplorerRecomp::default();

        // Normal properties opens Dialog 6 and Dialog 9
        assert_eq!(
            exp.open_taskbar_properties(false),
            &[IDD_TASKBAR_OPTIONS, IDD_START_MENU_PROGRAMS]
        );
        // Holding Ctrl adds hidden Dialog 7 (DeskBar Options) as in sub_40E6A8
        assert_eq!(
            exp.open_taskbar_properties(true),
            &[
                IDD_TASKBAR_OPTIONS,
                IDD_START_MENU_PROGRAMS,
                IDD_DESKBAR_OPTIONS
            ]
        );

        // Toggle Auto hide (1102), Small icons (1130), and Show clock (1103) then apply
        assert!(exp.dlg_proc(WM_COMMAND, IDC_AUTO_HIDE, 0));
        assert!(exp.dlg_proc(WM_COMMAND, IDC_SHOW_SMALL_ICONS, 0));
        assert!(exp.dlg_proc(WM_COMMAND, IDC_SHOW_CLOCK, 0));
        assert!(exp.prop_sheet_dirty);

        assert!(exp.dlg_proc(WM_NOTIFY, 0, PSN_APPLY));
        assert!(!exp.prop_sheet_dirty);
        assert!(exp.always_on_top());
        assert!(exp.auto_hide());
        assert!(exp.show_small_icons());
        assert!(!exp.show_clock());
        assert!(!exp.tray_clock_hwnd.visible);

        // Start Menu Programs dialog: Clear button (1125) clears MRU and disables itself
        exp.open_dialog(IDD_START_MENU_PROGRAMS);
        assert!(exp.dlg_proc(WM_COMMAND, IDC_CLEAR_DOCS, 0));
        assert!(exp.documents_mru_cleared);
        let clear_btn = exp
            .active_dialog()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDC_CLEAR_DOCS)
            .unwrap();
        assert!(!clear_btn.enabled);
    }

    #[test]
    fn accelerators_and_cmdline_match_explorer_exe() {
        let exp = Win95ExplorerRecomp::default();
        // Alt+Enter -> 413 (Taskbar Properties)
        assert_eq!(exp.translate_accelerator(19, 13), Some(413));
        // F3 -> 41093 (Find Files)
        assert_eq!(exp.translate_accelerator(3, 114), Some(41093));
        // Ctrl+Z -> 416 (Undo)
        assert_eq!(exp.translate_accelerator(11, 90), Some(416));
        // Win+M (virt 147 = 0x93, masked with 0x7F = 19) -> 419 (Minimize All)
        assert_eq!(exp.translate_accelerator(147, 77), Some(419));

        let parsed = Win95ExplorerRecomp::parse_cmd_line("/E,/ROOT,C:\\Windows,/SELECT,notepad.exe");
        assert_eq!(
            parsed.flags,
            CMD_FLAG_EXPLORE | CMD_FLAG_ROOT | CMD_FLAG_SELECT
        );
        assert_eq!(parsed.root_path.as_deref(), Some("C:\\Windows"));
        assert_eq!(parsed.target_path.as_deref(), Some("notepad.exe"));
    }
}
