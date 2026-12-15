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

use crate::ported::text_render::{
    draw_text_rgba32, has_host_text_renderer, install_font_smoothing_mode, measure_text_px,
    TextStyle, WindowsFontSmoothingMode,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic Windows 95 chrome metrics and standard system color palette
// ---------------------------------------------------------------------------

pub const WIN95_TITLEBAR_HEIGHT: i32 = 18;
pub const WIN95_FRAME_BORDER: i32 = 2;
pub const WIN95_TASKBAR_HEIGHT: i32 = 28;
pub const WIN95_START_BANNER_WIDTH: i32 = 21;

pub const WIN95_COLOR_DESKTOP: [u8; 4] = [0x00, 0x80, 0x80, 0xFF];
pub const WIN95_COLOR_3DFACE: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
pub const WIN95_COLOR_3DLIGHT: [u8; 4] = [0xDF, 0xDF, 0xDF, 0xFF];
pub const WIN95_COLOR_3DHILIGHT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WIN95_COLOR_3DSHADOW: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
pub const WIN95_COLOR_3DDKSHADOW: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const WIN95_COLOR_ACTIVE_CAPTION: [u8; 4] = [0x00, 0x00, 0x80, 0xFF];
pub const WIN95_COLOR_CAPTION_TEXT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WIN95_COLOR_WINDOW: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WIN95_COLOR_WINDOW_TEXT: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const WIN95_COLOR_START_BANNER: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];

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

    /// Renders either the active property page dialog or the Windows 95 Explorer shell
    /// (desktop, Explorer window, taskbar, sunken tray clock well, and Start menu with
    /// vertical Start banner) to an RGBA32 framebuffer using 1-bit aliased Win 95 typography.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let _smoothing = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);
        let mut buf = vec![0u8; w * h * 4];

        if let Some(dlg) = &self.active_dialog {
            render_win95_dialog(&mut buf, w, h, dlg);
            return buf;
        }

        let wi = width as i32;
        let hi = height as i32;

        if hi <= 40 {
            draw_win95_taskbar(&mut buf, w, h, self, 0, hi, false);
            return buf;
        }

        // Classic Windows 95 teal desktop (#008080).
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: wi,
                h: hi,
            },
            WIN95_COLOR_DESKTOP,
        );

        let taskbar_h = WIN95_TASKBAR_HEIGHT.min(hi);
        let taskbar_y = (hi - taskbar_h).max(0);

        // Classic Windows 95 Explorer window on the desktop when viewport allows.
        let show_window = wi >= 180 && taskbar_y >= 96;
        if show_window {
            let margin_x = if wi >= 320 { 16 } else { 4 };
            let margin_y = if taskbar_y >= 160 { 12 } else { 4 };
            let win_w = (wi - margin_x * 2).min(520).max(160.min(wi));
            let win_h = (taskbar_y - margin_y * 2).min(340).max(88.min(taskbar_y));
            let win_rect = PxRect {
                x: margin_x,
                y: margin_y,
                w: win_w,
                h: win_h,
            };
            let title = load_string(509).unwrap_or("Windows Explorer");
            draw_win95_explorer_window(&mut buf, w, h, win_rect, title);
        }

        // Bottom 28px taskbar with raised Start button and classic sunken tray clock well.
        draw_win95_taskbar(&mut buf, w, h, self, taskbar_y, taskbar_h, show_window);

        // Authentic Start menu anchored above the Start button with 21px vertical Start banner.
        if self.start_menu_open && taskbar_y >= 48 {
            draw_win95_start_menu(&mut buf, w, h, self, taskbar_y);
        }

        buf
    }
}

// ---------------------------------------------------------------------------
// Pixel-crisp Windows 95 chrome rasterization helpers
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum CaptionGlyph {
    Minimize,
    Maximize,
    Close,
    Help,
}

#[inline]
fn put_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 4 <= buf.len() {
        buf[idx..idx + 4].copy_from_slice(&rgba);
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0).min(w as i32);
    let y0 = r.y.max(0).min(h as i32);
    let x1 = (r.x + r.w).max(0).min(w as i32);
    let y1 = (r.y + r.h).max(0).min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row = y as usize * w;
        for x in x0..x1 {
            let idx = (row + x as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x, y, w: len, h: 1 }, rgba);
}

fn vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x, y, w: 1, h: len }, rgba);
}

/// Classic Windows 95 2px 3D raised window/menu frame (`EDGE_RAISED` window variant):
/// outer top/left `#DFDFDF`, inner top/left `#FFFFFF`,
/// inner bottom/right `#808080`, outer bottom/right `#000000`.
fn draw_raised_frame_2px(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    // Outer 1px border
    hline(buf, w, h, r.x, r.y, r.w - 1, WIN95_COLOR_3DLIGHT);
    vline(buf, w, h, r.x, r.y, r.h - 1, WIN95_COLOR_3DLIGHT);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WIN95_COLOR_3DDKSHADOW);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WIN95_COLOR_3DDKSHADOW);

    // Inner 1px border
    hline(buf, w, h, r.x + 1, r.y + 1, r.w - 3, WIN95_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + 1, r.y + 1, r.h - 3, WIN95_COLOR_3DHILIGHT);
    hline(
        buf,
        w,
        h,
        r.x + 1,
        r.y + r.h - 2,
        r.w - 2,
        WIN95_COLOR_3DSHADOW,
    );
    vline(
        buf,
        w,
        h,
        r.x + r.w - 2,
        r.y + 1,
        r.h - 2,
        WIN95_COLOR_3DSHADOW,
    );
}

/// Classic Windows 95 2px 3D raised push button bevel:
/// outer top/left `#FFFFFF`, inner top/left `#DFDFDF`,
/// inner bottom/right `#808080`, outer bottom/right `#000000`.
fn draw_button_bevel_2px(buf: &mut [u8], w: usize, h: usize, r: PxRect, pressed: bool) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    if pressed {
        // Sunken 2px button bevel
        hline(buf, w, h, r.x, r.y, r.w - 1, WIN95_COLOR_3DDKSHADOW);
        vline(buf, w, h, r.x, r.y, r.h - 1, WIN95_COLOR_3DDKSHADOW);
        hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WIN95_COLOR_3DHILIGHT);
        vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WIN95_COLOR_3DHILIGHT);

        hline(buf, w, h, r.x + 1, r.y + 1, r.w - 3, WIN95_COLOR_3DSHADOW);
        vline(buf, w, h, r.x + 1, r.y + 1, r.h - 3, WIN95_COLOR_3DSHADOW);
        hline(
            buf,
            w,
            h,
            r.x + 1,
            r.y + r.h - 2,
            r.w - 2,
            WIN95_COLOR_3DLIGHT,
        );
        vline(
            buf,
            w,
            h,
            r.x + r.w - 2,
            r.y + 1,
            r.h - 2,
            WIN95_COLOR_3DLIGHT,
        );
    } else {
        hline(buf, w, h, r.x, r.y, r.w - 1, WIN95_COLOR_3DHILIGHT);
        vline(buf, w, h, r.x, r.y, r.h - 1, WIN95_COLOR_3DHILIGHT);
        hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WIN95_COLOR_3DDKSHADOW);
        vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WIN95_COLOR_3DDKSHADOW);

        hline(buf, w, h, r.x + 1, r.y + 1, r.w - 3, WIN95_COLOR_3DLIGHT);
        vline(buf, w, h, r.x + 1, r.y + 1, r.h - 3, WIN95_COLOR_3DLIGHT);
        hline(
            buf,
            w,
            h,
            r.x + 1,
            r.y + r.h - 2,
            r.w - 2,
            WIN95_COLOR_3DSHADOW,
        );
        vline(
            buf,
            w,
            h,
            r.x + r.w - 2,
            r.y + 1,
            r.h - 2,
            WIN95_COLOR_3DSHADOW,
        );
    }
}

/// Classic Windows 95 2px 3D sunken field/pane border (`WS_EX_CLIENTEDGE`):
/// outer top/left `#808080`, inner top/left `#000000`,
/// inner bottom/right `#DFDFDF`, outer bottom/right `#FFFFFF`.
fn draw_sunken_2px(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    hline(buf, w, h, r.x, r.y, r.w - 1, WIN95_COLOR_3DSHADOW);
    vline(buf, w, h, r.x, r.y, r.h - 1, WIN95_COLOR_3DSHADOW);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WIN95_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WIN95_COLOR_3DHILIGHT);

    hline(buf, w, h, r.x + 1, r.y + 1, r.w - 3, WIN95_COLOR_3DDKSHADOW);
    vline(buf, w, h, r.x + 1, r.y + 1, r.h - 3, WIN95_COLOR_3DDKSHADOW);
    hline(
        buf,
        w,
        h,
        r.x + 1,
        r.y + r.h - 2,
        r.w - 2,
        WIN95_COLOR_3DLIGHT,
    );
    vline(
        buf,
        w,
        h,
        r.x + r.w - 2,
        r.y + 1,
        r.h - 2,
        WIN95_COLOR_3DLIGHT,
    );
}

/// Classic Windows 95 1px sunken static edge (`WS_EX_STATICEDGE`), used for the
/// taskbar notification / clock well and status bar panes:
/// top/left `#808080`, bottom/right `#FFFFFF`.
fn draw_sunken_1px_well(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    hline(buf, w, h, r.x, r.y, r.w - 1, WIN95_COLOR_3DSHADOW);
    vline(buf, w, h, r.x, r.y, r.h - 1, WIN95_COLOR_3DSHADOW);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WIN95_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WIN95_COLOR_3DHILIGHT);
}

fn draw_dotted_focus_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    for x in r.x..(r.x + r.w) {
        if ((x - r.x) & 1) == 0 {
            put_px(buf, w, h, x, r.y, rgba);
            put_px(buf, w, h, x, r.y + r.h - 1, rgba);
        }
    }
    for y in r.y..(r.y + r.h) {
        if ((y - r.y) & 1) == 0 {
            put_px(buf, w, h, r.x, y, rgba);
            put_px(buf, w, h, r.x + r.w - 1, y, rgba);
        }
    }
}

fn draw_dithered_face(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0).min(w as i32);
    let y0 = r.y.max(0).min(h as i32);
    let x1 = (r.x + r.w).max(0).min(w as i32);
    let y1 = (r.y + r.h).max(0).min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            let color = if ((x + y) & 1) == 0 {
                WIN95_COLOR_3DFACE
            } else {
                WIN95_COLOR_3DHILIGHT
            };
            put_px(buf, w, h, x, y, color);
        }
    }
}

fn draw_caption_button(buf: &mut [u8], w: usize, h: usize, r: PxRect, glyph: CaptionGlyph) {
    fill_rect(buf, w, h, r, WIN95_COLOR_3DFACE);
    draw_button_bevel_2px(buf, w, h, r, false);
    let fg = WIN95_COLOR_WINDOW_TEXT;
    match glyph {
        CaptionGlyph::Close => {
            // Crisp 8x7 double-pixel X centered in 16x14 button.
            let ox = r.x + 4;
            let oy = r.y + 3;
            for i in 0..7 {
                put_px(buf, w, h, ox + i, oy + i, fg);
                put_px(buf, w, h, ox + i + 1, oy + i, fg);
                put_px(buf, w, h, ox + 6 - i, oy + i, fg);
                put_px(buf, w, h, ox + 7 - i, oy + i, fg);
            }
        }
        CaptionGlyph::Minimize => {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: r.x + 4,
                    y: r.y + r.h - 5,
                    w: 6,
                    h: 2,
                },
                fg,
            );
        }
        CaptionGlyph::Maximize => {
            let ox = r.x + 3;
            let oy = r.y + 3;
            fill_rect(buf, w, h, PxRect { x: ox, y: oy, w: 9, h: 2 }, fg);
            hline(buf, w, h, ox, oy + 7, 9, fg);
            vline(buf, w, h, ox, oy, 8, fg);
            vline(buf, w, h, ox + 8, oy, 8, fg);
        }
        CaptionGlyph::Help => {
            let ox = r.x + 5;
            let oy = r.y + 3;
            hline(buf, w, h, ox + 1, oy, 4, fg);
            put_px(buf, w, h, ox, oy + 1, fg);
            put_px(buf, w, h, ox + 1, oy + 1, fg);
            put_px(buf, w, h, ox + 4, oy + 1, fg);
            put_px(buf, w, h, ox + 5, oy + 1, fg);
            put_px(buf, w, h, ox + 4, oy + 2, fg);
            put_px(buf, w, h, ox + 5, oy + 2, fg);
            put_px(buf, w, h, ox + 3, oy + 3, fg);
            put_px(buf, w, h, ox + 4, oy + 3, fg);
            put_px(buf, w, h, ox + 2, oy + 4, fg);
            put_px(buf, w, h, ox + 3, oy + 4, fg);
            put_px(buf, w, h, ox + 2, oy + 5, fg);
            put_px(buf, w, h, ox + 3, oy + 5, fg);
            put_px(buf, w, h, ox + 2, oy + 7, fg);
            put_px(buf, w, h, ox + 3, oy + 7, fg);
        }
    }
}

/// Draws a classic 12x12 yellow Windows 95 folder icon.
fn draw_folder_icon_12(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let tab = [0xFF, 0xFF, 0x00, 0xFF];
    let body = [0xFF, 0xDF, 0x40, 0xFF];
    let shade = [0x80, 0x80, 0x00, 0xFF];
    let outline = WIN95_COLOR_3DDKSHADOW;
    // Folder tab
    hline(buf, w, h, x + 1, y + 1, 4, outline);
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 4, h: 1 }, tab);
    // Folder body
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 3, w: 10, h: 7 }, body);
    hline(buf, w, h, x + 1, y + 3, 9, WIN95_COLOR_3DHILIGHT);
    hline(buf, w, h, x + 1, y + 9, 10, shade);
    vline(buf, w, h, x + 10, y + 3, 7, shade);
    // Crisp 1px outline
    hline(buf, w, h, x + 5, y + 2, 6, outline);
    vline(buf, w, h, x, y + 2, 8, outline);
    vline(buf, w, h, x + 11, y + 3, 7, outline);
    hline(buf, w, h, x + 1, y + 10, 10, outline);
}

/// Draws the authentic Windows 95 16x14 four-color flying flag icon for the Start button.
fn draw_win95_flag_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let red = [0xFF, 0x00, 0x00, 0xFF];
    let green = [0x00, 0x80, 0x00, 0xFF];
    let blue = [0x00, 0x00, 0xFF, 0xFF];
    let yellow = [0xFF, 0xFF, 0x00, 0xFF];
    let blk = WIN95_COLOR_3DDKSHADOW;

    // Trailing pixel dots on the left of the flying flag.
    for &(dx, dy) in &[(0, 4), (1, 3), (0, 7), (2, 5), (1, 9), (2, 8), (3, 10)] {
        put_px(buf, w, h, x + dx, y + dy, blk);
    }

    // Black frame around the 4 flag panes (slanted slightly upward to the right).
    fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 2, w: 11, h: 10 }, blk);
    // Top-left pane (red)
    fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 3, w: 4, h: 3 }, red);
    // Top-right pane (green)
    fill_rect(buf, w, h, PxRect { x: x + 10, y: y + 2, w: 4, h: 4 }, green);
    // Bottom-left pane (blue)
    fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 7, w: 4, h: 4 }, blue);
    // Bottom-right pane (yellow)
    fill_rect(buf, w, h, PxRect { x: x + 10, y: y + 7, w: 4, h: 3 }, yellow);
}

/// Draws a classic 12x12 Windows 95 tray speaker icon inside the notification well.
fn draw_tray_speaker_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let cone = [0x80, 0x80, 0x80, 0xFF];
    let hi = [0xFF, 0xFF, 0x00, 0xFF];
    let blk = WIN95_COLOR_3DDKSHADOW;
    let wave = [0x00, 0x00, 0x80, 0xFF];

    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 4, w: 3, h: 4 }, cone);
    vline(buf, w, h, x + 4, y + 3, 6, cone);
    vline(buf, w, h, x + 5, y + 2, 8, hi);
    vline(buf, w, h, x + 6, y + 1, 10, blk);
    hline(buf, w, h, x + 1, y + 4, 3, blk);
    hline(buf, w, h, x + 1, y + 7, 3, blk);
    vline(buf, w, h, x + 1, y + 4, 4, blk);
    // Sound wave arcs
    vline(buf, w, h, x + 8, y + 4, 4, wave);
    vline(buf, w, h, x + 10, y + 3, 6, wave);
}

/// Draws the exact 18px tall solid `#000080` Windows 95 active titlebar with bold white
/// caption text and authentic 16x14 raised 3D caption buttons.
fn draw_win95_titlebar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: PxRect,
    title: &str,
    show_min_max: bool,
    show_help: bool,
    show_icon: bool,
) {
    let bar = PxRect {
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: WIN95_TITLEBAR_HEIGHT,
    };
    fill_rect(buf, w, h, bar, WIN95_COLOR_ACTIVE_CAPTION);

    let btn_w = 16;
    let btn_h = 14;
    let btn_y = bar.y + 2;
    let mut right_edge = bar.x + bar.w - 2;

    // Close button (always rightmost)
    if right_edge - btn_w > bar.x + 4 {
        let close_r = PxRect {
            x: right_edge - btn_w,
            y: btn_y,
            w: btn_w,
            h: btn_h,
        };
        draw_caption_button(buf, w, h, close_r, CaptionGlyph::Close);
        right_edge = close_r.x - 2;
    }

    if show_min_max {
        if right_edge - btn_w > bar.x + 4 {
            let max_r = PxRect {
                x: right_edge - btn_w,
                y: btn_y,
                w: btn_w,
                h: btn_h,
            };
            draw_caption_button(buf, w, h, max_r, CaptionGlyph::Maximize);
            right_edge = max_r.x;
        }
        if right_edge - btn_w > bar.x + 4 {
            let min_r = PxRect {
                x: right_edge - btn_w,
                y: btn_y,
                w: btn_w,
                h: btn_h,
            };
            draw_caption_button(buf, w, h, min_r, CaptionGlyph::Minimize);
            right_edge = min_r.x - 2;
        }
    } else if show_help && right_edge - btn_w > bar.x + 4 {
        let help_r = PxRect {
            x: right_edge - btn_w,
            y: btn_y,
            w: btn_w,
            h: btn_h,
        };
        draw_caption_button(buf, w, h, help_r, CaptionGlyph::Help);
        right_edge = help_r.x - 2;
    }

    let mut text_x = bar.x + 4;
    if show_icon && bar.w >= 48 {
        draw_folder_icon_12(buf, w, h, bar.x + 3, bar.y + 3);
        text_x = bar.x + 18;
    }

    let style = TextStyle::bold(11.0);
    let text_y = bar.y + 4;
    if text_x < right_edge - 2 {
        draw_text_rgba32(
            buf,
            w,
            text_x,
            text_y,
            title,
            WIN95_COLOR_CAPTION_TEXT,
            style,
            right_edge - 2,
        );
    }
}

/// Draws a classic Windows 95 Explorer window (2px 3D raised frame, exact 18px solid `#000080`
/// titlebar, menu bar, sunken 2px folder/file split panes, and sunken 1px status bar).
fn draw_win95_explorer_window(buf: &mut [u8], w: usize, h: usize, r: PxRect, title: &str) {
    fill_rect(buf, w, h, r, WIN95_COLOR_3DFACE);
    draw_raised_frame_2px(buf, w, h, r);

    let inner_x = r.x + 3;
    let inner_w = (r.w - 6).max(0);
    let titlebar_r = PxRect {
        x: inner_x,
        y: r.y + 3,
        w: inner_w,
        h: WIN95_TITLEBAR_HEIGHT,
    };
    draw_win95_titlebar(buf, w, h, titlebar_r, title, true, false, true);

    // Classic menu bar (18px tall)
    let menu_y = titlebar_r.y + WIN95_TITLEBAR_HEIGHT + 1;
    let menu_h = 18;
    if menu_y + menu_h < r.y + r.h - 24 {
        let mut mx = inner_x + 5;
        for item in ["File", "Edit", "View", "Tools", "Help"] {
            let style = TextStyle::regular(11.0);
            let iw = measure_text_px(item, style);
            if mx + iw < inner_x + inner_w - 4 {
                draw_text_rgba32(
                    buf,
                    w,
                    mx,
                    menu_y + 4,
                    item,
                    WIN95_COLOR_WINDOW_TEXT,
                    style,
                    inner_x + inner_w - 4,
                );
            }
            mx += iw + 12;
        }
        // Etched 2px horizontal divider under menu bar
        hline(buf, w, h, inner_x, menu_y + menu_h - 2, inner_w, WIN95_COLOR_3DSHADOW);
        hline(buf, w, h, inner_x, menu_y + menu_h - 1, inner_w, WIN95_COLOR_3DHILIGHT);
    }

    // Bottom status bar (18px tall) with classic sunken 1px wells
    let status_h = 18;
    let status_y = r.y + r.h - 3 - status_h;
    let client_top = menu_y + menu_h + 2;
    let client_h = (status_y - client_top - 2).max(0);

    if client_h >= 24 && inner_w >= 80 {
        let left_w = ((inner_w * 34) / 100).clamp(52, inner_w - 40);
        let split_gap = 4;
        let right_x = inner_x + left_w + split_gap;
        let right_w = (inner_w - left_w - split_gap).max(0);

        // Left folder tree pane (sunken 2px white client edge)
        let left_pane = PxRect {
            x: inner_x,
            y: client_top,
            w: left_w,
            h: client_h,
        };
        fill_rect(buf, w, h, left_pane, WIN95_COLOR_WINDOW);
        draw_sunken_2px(buf, w, h, left_pane);
        if left_pane.h >= 22 {
            draw_folder_icon_12(buf, w, h, left_pane.x + 6, left_pane.y + 6);
            draw_text_rgba32(
                buf,
                w,
                left_pane.x + 22,
                left_pane.y + 8,
                "Desktop",
                WIN95_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                left_pane.x + left_pane.w - 4,
            );
        }
        if left_pane.h >= 40 {
            draw_folder_icon_12(buf, w, h, left_pane.x + 14, left_pane.y + 24);
            draw_text_rgba32(
                buf,
                w,
                left_pane.x + 30,
                left_pane.y + 26,
                "My Computer",
                WIN95_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                left_pane.x + left_pane.w - 4,
            );
        }

        // Right contents list pane (sunken 2px white client edge + raised 18px column header)
        if right_w >= 32 {
            let right_pane = PxRect {
                x: right_x,
                y: client_top,
                w: right_w,
                h: client_h,
            };
            fill_rect(buf, w, h, right_pane, WIN95_COLOR_WINDOW);
            draw_sunken_2px(buf, w, h, right_pane);

            let hdr_h = 18.min((right_pane.h - 4).max(0));
            if hdr_h >= 12 {
                let hdr_r = PxRect {
                    x: right_pane.x + 2,
                    y: right_pane.y + 2,
                    w: right_pane.w - 4,
                    h: hdr_h,
                };
                fill_rect(buf, w, h, hdr_r, WIN95_COLOR_3DFACE);
                draw_button_bevel_2px(buf, w, h, hdr_r, false);
                draw_text_rgba32(
                    buf,
                    w,
                    hdr_r.x + 5,
                    hdr_r.y + 4,
                    "Name",
                    WIN95_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    hdr_r.x + hdr_r.w - 4,
                );
            }
            if right_pane.h >= 42 {
                draw_folder_icon_12(buf, w, h, right_pane.x + 8, right_pane.y + 24);
                draw_text_rgba32(
                    buf,
                    w,
                    right_pane.x + 24,
                    right_pane.y + 26,
                    "Windows",
                    WIN95_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    right_pane.x + right_pane.w - 4,
                );
            }
        }
    }

    if status_y > menu_y + menu_h && inner_w >= 60 {
        let left_well_w = (inner_w * 55) / 100;
        let left_well = PxRect {
            x: inner_x,
            y: status_y,
            w: left_well_w,
            h: status_h,
        };
        draw_sunken_1px_well(buf, w, h, left_well);
        draw_text_rgba32(
            buf,
            w,
            left_well.x + 4,
            left_well.y + 4,
            "5 object(s)",
            WIN95_COLOR_WINDOW_TEXT,
            TextStyle::regular(11.0),
            left_well.x + left_well.w - 4,
        );

        let right_well = PxRect {
            x: inner_x + left_well_w + 2,
            y: status_y,
            w: (inner_w - left_well_w - 2).max(0),
            h: status_h,
        };
        if right_well.w >= 24 {
            draw_sunken_1px_well(buf, w, h, right_well);
            draw_text_rgba32(
                buf,
                w,
                right_well.x + 4,
                right_well.y + 4,
                "My Computer",
                WIN95_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                right_well.x + right_well.w - 4,
            );
        }
    }
}

/// Draws the classic Windows 95 28px taskbar: raised top 2px border, Start button with 4-color
/// flying flag + bold "Start", optional active task button, and classic sunken 1px tray clock well.
fn draw_win95_taskbar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    exp: &Win95ExplorerRecomp,
    taskbar_y: i32,
    taskbar_h: i32,
    show_task_button: bool,
) {
    let wi = w as i32;
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: 0,
            y: taskbar_y,
            w: wi,
            h: taskbar_h,
        },
        WIN95_COLOR_3DFACE,
    );
    // Authentic 2px raised taskbar top edge (#DFDFDF over #FFFFFF)
    hline(buf, w, h, 0, taskbar_y, wi, WIN95_COLOR_3DLIGHT);
    if taskbar_h >= 2 {
        hline(buf, w, h, 0, taskbar_y + 1, wi, WIN95_COLOR_3DHILIGHT);
    }

    let ctrl_y = taskbar_y + if taskbar_h >= 26 { 4 } else { 2 };
    let ctrl_h = (taskbar_h - if taskbar_h >= 26 { 6 } else { 4 }).max(16).min(22);

    // Start button (exact 54x22 on standard 28px taskbar)
    let start_w = 54.min((wi - 4).max(0));
    let start_r = PxRect {
        x: 2,
        y: ctrl_y,
        w: start_w,
        h: ctrl_h,
    };
    let start_pressed = exp.start_menu_open || exp.start_button_hwnd.checked;
    fill_rect(buf, w, h, start_r, WIN95_COLOR_3DFACE);
    if start_pressed && start_r.w > 4 && start_r.h > 4 {
        draw_dithered_face(
            buf,
            w,
            h,
            PxRect {
                x: start_r.x + 2,
                y: start_r.y + 2,
                w: start_r.w - 4,
                h: start_r.h - 4,
            },
        );
    }
    draw_button_bevel_2px(buf, w, h, start_r, start_pressed);

    let shift = i32::from(start_pressed);
    if start_r.w >= 24 {
        draw_win95_flag_icon(
            buf,
            w,
            h,
            start_r.x + 4 + shift,
            start_r.y + ((start_r.h - 14) / 2).max(2) + shift,
        );
    }
    if start_r.w >= 44 {
        let label = if exp.start_button_hwnd.text.is_empty() {
            "Start"
        } else {
            exp.start_button_hwnd.text.as_str()
        };
        draw_text_rgba32(
            buf,
            w,
            start_r.x + 22 + shift,
            start_r.y + ((start_r.h - 10) / 2).max(3) + shift,
            label,
            WIN95_COLOR_WINDOW_TEXT,
            TextStyle::bold(11.0),
            start_r.x + start_r.w - 3,
        );
    }
    if start_pressed && start_r.w >= 10 && start_r.h >= 10 {
        draw_dotted_focus_rect(
            buf,
            w,
            h,
            PxRect {
                x: start_r.x + 3,
                y: start_r.y + 3,
                w: start_r.w - 6,
                h: start_r.h - 6,
            },
            WIN95_COLOR_3DDKSHADOW,
        );
    }

    // Classic sunken 1px tray notification & clock well on the right edge.
    let clock_visible = exp.tray_clock_hwnd.visible;
    let clock_style = TextStyle::regular(11.0);
    let clock_text = exp.tray_clock_hwnd.text.as_str();
    let clock_w = if clock_visible {
        measure_text_px(clock_text, clock_style).max(46)
    } else {
        0
    };
    let desired_tray_w = if clock_visible {
        (clock_w + 28).max(78)
    } else {
        24
    };
    let max_tray_w = (wi - start_r.x - start_r.w - 6).max(0);
    let tray_w = desired_tray_w.min(max_tray_w);
    let tray_r = PxRect {
        x: wi - tray_w - 2,
        y: ctrl_y,
        w: tray_w,
        h: ctrl_h,
    };

    if tray_r.w >= 18 {
        fill_rect(buf, w, h, tray_r, WIN95_COLOR_3DFACE);
        draw_sunken_1px_well(buf, w, h, tray_r);
        let icon_y = tray_r.y + ((tray_r.h - 12) / 2).max(2);
        draw_tray_speaker_icon(buf, w, h, tray_r.x + 4, icon_y);
        if clock_visible && tray_r.w >= 40 {
            let text_x = tray_r.x + 20;
            let text_y = tray_r.y + ((tray_r.h - 10) / 2).max(3);
            draw_text_rgba32(
                buf,
                w,
                text_x,
                text_y,
                clock_text,
                WIN95_COLOR_WINDOW_TEXT,
                clock_style,
                tray_r.x + tray_r.w - 3,
            );
        }
    }

    // Active window taskbar button between Start button and sunken tray well.
    let task_x = start_r.x + start_r.w + 4;
    let task_max_w = tray_r.x - task_x - 4;
    if show_task_button && task_max_w >= 84 {
        let task_r = PxRect {
            x: task_x,
            y: ctrl_y,
            w: task_max_w.min(160),
            h: ctrl_h,
        };
        let active = !exp.start_menu_open;
        if active {
            draw_dithered_face(buf, w, h, task_r);
        } else {
            fill_rect(buf, w, h, task_r, WIN95_COLOR_3DFACE);
        }
        draw_button_bevel_2px(buf, w, h, task_r, active);
        let tshift = i32::from(active);
        draw_folder_icon_12(
            buf,
            w,
            h,
            task_r.x + 4 + tshift,
            task_r.y + ((task_r.h - 12) / 2).max(2) + tshift,
        );
        let title = load_string(509).unwrap_or("Windows Explorer");
        draw_text_rgba32(
            buf,
            w,
            task_r.x + 20 + tshift,
            task_r.y + ((task_r.h - 10) / 2).max(3) + tshift,
            title,
            WIN95_COLOR_WINDOW_TEXT,
            if active {
                TextStyle::bold(11.0)
            } else {
                TextStyle::regular(11.0)
            },
            task_r.x + task_r.w - 4,
        );
    }
}

/// 5x7 rotated glyph bitmap table for vertical bottom-to-top "Windows 95" Start banner text.
fn banner_glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'n' => [0x00, 0x00, 0x16, 0x19, 0x11, 0x11, 0x11],
        'd' => [0x01, 0x01, 0x0D, 0x13, 0x11, 0x11, 0x0F],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        _ => [0x00; 7],
    }
}

/// Draws a single 5x7 glyph rotated 90 degrees counter-clockwise (reading bottom-to-top)
/// at 2x vertical-banner scale into the authentic 21px Windows 95 Start banner.
fn draw_vertical_banner_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    clip: PxRect,
    ch: char,
    base_x: i32,
    base_y: i32,
    rgba: [u8; 4],
    bold: bool,
) {
    let rows = banner_glyph_5x7(ch);
    for (row_idx, &bits) in rows.iter().enumerate() {
        for col_idx in 0..5 {
            if (bits & (1 << (4 - col_idx))) != 0 {
                // Rotate 90 degrees CCW: glyph row -> +X, glyph col -> -Y (bottom-to-top).
                let px = base_x + (row_idx as i32) * 2;
                let py = base_y - (col_idx as i32) * 2;
                for dy in 0..2 {
                    for dx in 0..2 {
                        let gx = px + dx;
                        let gy = py - dy;
                        if clip.contains(gx, gy) {
                            put_px(buf, w, h, gx, gy, rgba);
                            if bold && clip.contains(gx, gy - 1) {
                                put_px(buf, w, h, gx, gy - 1, rgba);
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Draws the iconic 21px vertical `#808080` Windows 95 Start menu sidebar banner with
/// rotated bottom-to-top bold `#C0C0C0` "Windows" and bright `#FFFFFF` "95".
fn draw_win95_start_banner(buf: &mut [u8], w: usize, h: usize, banner_r: PxRect) {
    fill_rect(buf, w, h, banner_r, WIN95_COLOR_START_BANNER);
    if banner_r.w < 14 || banner_r.h < 32 {
        return;
    }

    if has_host_text_renderer() {
        let scratch_w = banner_r.h as usize;
        let scratch_h = banner_r.w as usize;
        let mut scratch = vec![0u8; scratch_w * scratch_h * 4];
        let segments: [(&str, bool, [u8; 4]); 2] = [
            ("Windows ", true, WIN95_COLOR_3DFACE),
            ("95", false, WIN95_COLOR_CAPTION_TEXT),
        ];
        let mut cx = 6i32;
        let cy = 3i32;
        for (text, bold, rgba) in segments {
            let style = TextStyle::new(14.0, bold, false, false);
            draw_text_rgba32(
                &mut scratch,
                scratch_w,
                cx,
                cy,
                text,
                rgba,
                style,
                scratch_w as i32,
            );
            cx += measure_text_px(text, style);
        }

        // Composite horizontal scratch text rotated 90 degrees CCW onto the vertical banner.
        for sy in 0..scratch_h {
            let px = banner_r.x + sy as i32;
            if px < 0 || px >= w as i32 || px < banner_r.x || px >= banner_r.x + banner_r.w {
                continue;
            }
            for sx in 0..scratch_w {
                let sidx = (sy * scratch_w + sx) * 4;
                let sa = scratch[sidx + 3];
                if sa == 0 {
                    continue;
                }
                let py = banner_r.y + banner_r.h - 1 - sx as i32;
                if py < 0 || py >= h as i32 || py < banner_r.y || py >= banner_r.y + banner_r.h {
                    continue;
                }
                let didx = ((py as usize) * w + (px as usize)) * 4;
                if didx + 4 > buf.len() {
                    continue;
                }
                let a = sa as u32;
                let inv = 255 - a;
                buf[didx] =
                    ((scratch[sidx] as u32 * a + buf[didx] as u32 * inv + 127) / 255) as u8;
                buf[didx + 1] =
                    ((scratch[sidx + 1] as u32 * a + buf[didx + 1] as u32 * inv + 127) / 255) as u8;
                buf[didx + 2] =
                    ((scratch[sidx + 2] as u32 * a + buf[didx + 2] as u32 * inv + 127) / 255) as u8;
                buf[didx + 3] = buf[didx + 3].max(sa);
            }
        }
        return;
    }

    let base_x = banner_r.x + (banner_r.w - 14) / 2;
    let mut cursor_y = banner_r.y + banner_r.h - 6;

    for ch in "Windows".chars() {
        draw_vertical_banner_glyph(
            buf,
            w,
            h,
            banner_r,
            ch,
            base_x,
            cursor_y,
            WIN95_COLOR_3DFACE,
            true,
        );
        cursor_y -= 12;
    }
    cursor_y -= 4;
    for ch in "95".chars() {
        draw_vertical_banner_glyph(
            buf,
            w,
            h,
            banner_r,
            ch,
            base_x,
            cursor_y,
            WIN95_COLOR_CAPTION_TEXT,
            false,
        );
        cursor_y -= 12;
    }
}

/// Draws a crisp 4x7 right-pointing submenu cascade arrow for Start menu popup items.
fn draw_submenu_arrow(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    for col in 0..4 {
        let half = 3 - col;
        for row in (3 - half)..=(3 + half) {
            put_px(buf, w, h, x + col, y + row, rgba);
        }
    }
}

/// Draws the authentic Windows 95 Start menu anchored above the Start button, featuring
/// a 2px 3D raised frame, 21px vertical `#808080` "Windows 95" banner, and `MENU_204` items.
fn draw_win95_start_menu(
    buf: &mut [u8],
    w: usize,
    h: usize,
    exp: &Win95ExplorerRecomp,
    taskbar_y: i32,
) {
    let wi = w as i32;
    let small = exp.show_small_icons();
    let item_h = if small { 18 } else { 22 };
    let sep_h = 6;

    // Skip the leading separator in MENU_204_ROOT_CHILDREN (slot 0 is the Win95 top placeholder).
    let items: Vec<&RecompMenuItem> = MENU_204_ROOT_CHILDREN
        .iter()
        .skip_while(|m| (m.flags & 2048) != 0)
        .collect();

    let mut content_h = 4;
    for item in &items {
        content_h += if (item.flags & 2048) != 0 {
            sep_h
        } else {
            item_h
        };
    }

    let menu_w = 172.min((wi - 4).max(64));
    let menu_h = (content_h + 4).min(taskbar_y.max(40));
    let menu_r = PxRect {
        x: 2,
        y: (taskbar_y - menu_h + 2).max(0),
        w: menu_w,
        h: menu_h,
    };

    fill_rect(buf, w, h, menu_r, WIN95_COLOR_3DFACE);
    draw_raised_frame_2px(buf, w, h, menu_r);

    // 21px vertical Start banner inset 2px inside the raised border.
    let banner_r = PxRect {
        x: menu_r.x + WIN95_FRAME_BORDER,
        y: menu_r.y + WIN95_FRAME_BORDER,
        w: WIN95_START_BANNER_WIDTH.min((menu_r.w - 4).max(0)),
        h: (menu_r.h - WIN95_FRAME_BORDER * 2).max(0),
    };
    draw_win95_start_banner(buf, w, h, banner_r);

    let list_x = banner_r.x + banner_r.w + 2;
    let list_right = menu_r.x + menu_r.w - 3;
    let mut cy = menu_r.y + 4;
    let style = TextStyle::regular(11.0);

    for item in items {
        let is_sep = (item.flags & 2048) != 0;
        let row_h = if is_sep { sep_h } else { item_h };
        if cy + row_h > menu_r.y + menu_r.h - 2 {
            break;
        }
        if is_sep {
            let sy = cy + 2;
            hline(
                buf,
                w,
                h,
                list_x,
                sy,
                (list_right - list_x).max(0),
                WIN95_COLOR_3DSHADOW,
            );
            hline(
                buf,
                w,
                h,
                list_x,
                sy + 1,
                (list_right - list_x).max(0),
                WIN95_COLOR_3DHILIGHT,
            );
        } else {
            let icon_y = cy + ((row_h - 12) / 2).max(1);
            draw_folder_icon_12(buf, w, h, list_x + 3, icon_y);

            let label = item
                .text
                .replace("&&", "&")
                .replace('&', "")
                .replace(" %s", "");
            let text_y = cy + ((row_h - 10) / 2).max(2);
            let max_text_x = if item.children.is_empty() {
                list_right - 4
            } else {
                list_right - 12
            };
            draw_text_rgba32(
                buf,
                w,
                list_x + 20,
                text_y,
                &label,
                WIN95_COLOR_WINDOW_TEXT,
                style,
                max_text_x,
            );
            if !item.children.is_empty() && list_right - 8 > list_x + 20 {
                draw_submenu_arrow(
                    buf,
                    w,
                    h,
                    list_right - 8,
                    cy + ((row_h - 7) / 2).max(1),
                    WIN95_COLOR_WINDOW_TEXT,
                );
            }
        }
        cy += row_h;
    }
}

/// Draws an etched Windows 95 `BS_GROUPBOX` frame with `#C0C0C0` caption cutout.
fn draw_win95_groupbox(buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str) {
    if r.w < 8 || r.h < 10 {
        return;
    }
    let top = r.y + 5;
    // Shadow rect
    hline(buf, w, h, r.x, top, r.w - 1, WIN95_COLOR_3DSHADOW);
    vline(buf, w, h, r.x, top, r.h - 6, WIN95_COLOR_3DSHADOW);
    hline(buf, w, h, r.x, r.y + r.h - 2, r.w - 1, WIN95_COLOR_3DSHADOW);
    vline(buf, w, h, r.x + r.w - 2, top, r.h - 6, WIN95_COLOR_3DSHADOW);
    // Highlight offset (+1, +1)
    hline(buf, w, h, r.x + 1, top + 1, r.w - 3, WIN95_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + 1, top + 1, r.h - 8, WIN95_COLOR_3DHILIGHT);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WIN95_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + r.w - 1, top, r.h - 5, WIN95_COLOR_3DHILIGHT);

    if !text.is_empty() {
        let clean = text.replace('&', "");
        let style = TextStyle::regular(11.0);
        let tw = measure_text_px(&clean, style);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 7,
                y: r.y,
                w: (tw + 4).min((r.w - 14).max(0)),
                h: 12,
            },
            WIN95_COLOR_3DFACE,
        );
        draw_text_rgba32(
            buf,
            w,
            r.x + 9,
            r.y + 1,
            &clean,
            WIN95_COLOR_WINDOW_TEXT,
            style,
            r.x + r.w - 6,
        );
    }
}

/// Draws a classic 13x13 Windows 95 sunken checkbox with crisp 7x7 checkmark glyph.
fn draw_win95_checkbox(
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
    fill_rect(
        buf,
        w,
        h,
        box_r,
        if enabled {
            WIN95_COLOR_WINDOW
        } else {
            WIN95_COLOR_3DFACE
        },
    );
    draw_sunken_2px(buf, w, h, box_r);

    if checked {
        let chk = if enabled {
            WIN95_COLOR_WINDOW_TEXT
        } else {
            WIN95_COLOR_3DSHADOW
        };
        let ox = box_r.x + 3;
        let oy = box_r.y + 3;
        // Authentic 7x7 Windows 95 checkmark stroke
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
        let tx = box_r.x + 18;
        let ty = r.y + ((r.h - 10) / 2).max(1);
        let style = TextStyle::regular(11.0);
        if enabled {
            draw_text_rgba32(
                buf,
                w,
                tx,
                ty,
                &clean,
                WIN95_COLOR_WINDOW_TEXT,
                style,
                r.x + r.w,
            );
        } else {
            draw_text_rgba32(
                buf,
                w,
                tx + 1,
                ty + 1,
                &clean,
                WIN95_COLOR_3DHILIGHT,
                style,
                r.x + r.w,
            );
            draw_text_rgba32(
                buf,
                w,
                tx,
                ty,
                &clean,
                WIN95_COLOR_3DSHADOW,
                style,
                r.x + r.w,
            );
        }
    }
}

/// Renders an active Windows 95 property page dialog inside an authentic 2px 3D raised window
/// frame with an exact 18px solid `#000080` titlebar and crisp Win 95 classic controls.
fn render_win95_dialog(buf: &mut [u8], w: usize, h: usize, dlg: &RecompDialogTree) {
    let frame_r = PxRect {
        x: 0,
        y: 0,
        w: w as i32,
        h: h as i32,
    };
    fill_rect(buf, w, h, frame_r, WIN95_COLOR_3DFACE);
    draw_raised_frame_2px(buf, w, h, frame_r);

    let titlebar_r = PxRect {
        x: 3,
        y: 3,
        w: (w as i32 - 6).max(0),
        h: WIN95_TITLEBAR_HEIGHT,
    };
    draw_win95_titlebar(buf, w, h, titlebar_r, &dlg.title, false, true, false);

    let off_x = 3;
    let off_y = 3 + WIN95_TITLEBAR_HEIGHT + 3;

    // Pass 1: GroupBoxes first so child controls draw cleanly on top.
    for c in &dlg.children {
        if !c.visible || !c.class_name.eq_ignore_ascii_case("BUTTON") {
            continue;
        }
        if (c.style & 0x0F) != 0x07 {
            continue;
        }
        let r = PxRect {
            x: c.rect.x + off_x,
            y: c.rect.y + off_y,
            w: c.rect.w,
            h: c.rect.h,
        };
        draw_win95_groupbox(buf, w, h, r, &c.text);
    }

    // Read live Taskbar Options checkbox states for the dialog preview monitor.
    let preview_show_clock = dlg
        .children
        .iter()
        .find(|c| c.control_id == IDC_SHOW_CLOCK)
        .is_none_or(|c| c.checked);
    let preview_auto_hide = dlg
        .children
        .iter()
        .find(|c| c.control_id == IDC_AUTO_HIDE)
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
                draw_win95_checkbox(buf, w, h, r, &c.text, c.checked, c.enabled);
            } else {
                fill_rect(buf, w, h, r, WIN95_COLOR_3DFACE);
                draw_button_bevel_2px(buf, w, h, r, false);
                let clean = c.text.replace('&', "");
                let style = TextStyle::regular(11.0);
                let tw = measure_text_px(&clean, style);
                let tx = r.x + ((r.w - tw) / 2).max(4);
                let ty = r.y + ((r.h - 10) / 2).max(2);
                if c.enabled {
                    draw_text_rgba32(
                        buf,
                        w,
                        tx,
                        ty,
                        &clean,
                        WIN95_COLOR_WINDOW_TEXT,
                        style,
                        r.x + r.w - 3,
                    );
                } else {
                    draw_text_rgba32(
                        buf,
                        w,
                        tx + 1,
                        ty + 1,
                        &clean,
                        WIN95_COLOR_3DHILIGHT,
                        style,
                        r.x + r.w - 3,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        tx,
                        ty,
                        &clean,
                        WIN95_COLOR_3DSHADOW,
                        style,
                        r.x + r.w - 3,
                    );
                }
            }
        } else if c.class_name.eq_ignore_ascii_case("SysListView32") {
            fill_rect(buf, w, h, r, WIN95_COLOR_WINDOW);
            draw_sunken_2px(buf, w, h, r);
            if r.w > 8 && r.h > 22 {
                let hdr_r = PxRect {
                    x: r.x + 2,
                    y: r.y + 2,
                    w: r.w - 4,
                    h: 18,
                };
                fill_rect(buf, w, h, hdr_r, WIN95_COLOR_3DFACE);
                draw_button_bevel_2px(buf, w, h, hdr_r, false);
                draw_text_rgba32(
                    buf,
                    w,
                    hdr_r.x + 4,
                    hdr_r.y + 4,
                    "DeskBar",
                    WIN95_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    hdr_r.x + hdr_r.w - 4,
                );
            }
        } else if c.class_name.eq_ignore_ascii_case("STATIC") {
            if dlg.dialog_res_id == IDD_TASKBAR_OPTIONS && c.control_id == IDC_PREVIEW_FRAME {
                // Live mini-desktop preview inside Taskbar Options dialog
                fill_rect(buf, w, h, r, WIN95_COLOR_DESKTOP);
                draw_sunken_2px(buf, w, h, r);
                if !preview_auto_hide && r.w > 24 && r.h > 24 {
                    let mini_tb = PxRect {
                        x: r.x + 2,
                        y: r.y + r.h - 16,
                        w: r.w - 4,
                        h: 14,
                    };
                    fill_rect(buf, w, h, mini_tb, WIN95_COLOR_3DFACE);
                    hline(
                        buf,
                        w,
                        h,
                        mini_tb.x,
                        mini_tb.y,
                        mini_tb.w,
                        WIN95_COLOR_3DHILIGHT,
                    );
                    let mini_start = PxRect {
                        x: mini_tb.x + 2,
                        y: mini_tb.y + 2,
                        w: 28,
                        h: 10,
                    };
                    draw_button_bevel_2px(buf, w, h, mini_start, false);
                    if preview_show_clock && mini_tb.w > 64 {
                        let mini_tray = PxRect {
                            x: mini_tb.x + mini_tb.w - 34,
                            y: mini_tb.y + 2,
                            w: 32,
                            h: 10,
                        };
                        draw_sunken_1px_well(buf, w, h, mini_tray);
                    }
                }
            } else if c.text.starts_with('#') {
                draw_folder_icon_12(
                    buf,
                    w,
                    h,
                    r.x + ((r.w - 12) / 2).max(0),
                    r.y + ((r.h - 12) / 2).max(0),
                );
            } else if !c.text.is_empty() {
                let clean = c.text.replace('&', "");
                draw_text_rgba32(
                    buf,
                    w,
                    r.x,
                    r.y + 1,
                    &clean,
                    WIN95_COLOR_WINDOW_TEXT,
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

    fn px_at(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn win95_dialog_chrome_has_exact_18px_navy_titlebar_and_2px_raised_frame() {
        let mut exp = Win95ExplorerRecomp::default();
        exp.open_dialog(IDD_TASKBAR_OPTIONS);
        let (w, h) = (360u32, 340u32);
        let buf = exp.render_rgba32(w, h);
        assert_eq!(buf.len(), (w * h * 4) as usize);

        // 2px 3D raised outer frame:
        // outer top/left = #DFDFDF, inner top/left = #FFFFFF
        assert_eq!(px_at(&buf, w, 0, 0), WIN95_COLOR_3DLIGHT);
        assert_eq!(px_at(&buf, w, 10, 0), WIN95_COLOR_3DLIGHT);
        assert_eq!(px_at(&buf, w, 0, 10), WIN95_COLOR_3DLIGHT);
        assert_eq!(px_at(&buf, w, 1, 1), WIN95_COLOR_3DHILIGHT);
        assert_eq!(px_at(&buf, w, 10, 1), WIN95_COLOR_3DHILIGHT);
        assert_eq!(px_at(&buf, w, 1, 10), WIN95_COLOR_3DHILIGHT);
        // outer bottom/right = #000000, inner bottom/right = #808080
        assert_eq!(px_at(&buf, w, w - 1, h - 1), WIN95_COLOR_3DDKSHADOW);
        assert_eq!(px_at(&buf, w, 10, h - 1), WIN95_COLOR_3DDKSHADOW);
        assert_eq!(px_at(&buf, w, w - 1, 10), WIN95_COLOR_3DDKSHADOW);
        assert_eq!(px_at(&buf, w, w - 2, h - 2), WIN95_COLOR_3DSHADOW);
        assert_eq!(px_at(&buf, w, 10, h - 2), WIN95_COLOR_3DSHADOW);
        assert_eq!(px_at(&buf, w, w - 2, 10), WIN95_COLOR_3DSHADOW);

        // Exact 18px solid #000080 active titlebar at y = 3..21 (inclusive 3..=20).
        // Sample at x = 220 (past title text, before right-aligned caption buttons).
        assert_eq!(px_at(&buf, w, 220, 2), WIN95_COLOR_3DFACE);
        for y in 3..(3 + WIN95_TITLEBAR_HEIGHT as u32) {
            assert_eq!(
                px_at(&buf, w, 220, y),
                WIN95_COLOR_ACTIVE_CAPTION,
                "expected solid #000080 titlebar pixel at y={y}"
            );
        }
        assert_eq!(
            px_at(&buf, w, 220, 3 + WIN95_TITLEBAR_HEIGHT as u32),
            WIN95_COLOR_3DFACE,
            "titlebar must be exactly 18px tall"
        );

        // White caption text pixels appear inside the 18px titlebar.
        let mut white_caption_pixels = 0usize;
        for y in 3..21 {
            for x in 4..160 {
                if px_at(&buf, w, x, y) == WIN95_COLOR_CAPTION_TEXT {
                    white_caption_pixels += 1;
                }
            }
        }
        assert!(white_caption_pixels > 20, "expected white bold titlebar text");

        // All 3 authentic dialogs render cleanly without panics.
        for &res_id in &[IDD_START_MENU_PROGRAMS, IDD_DESKBAR_OPTIONS] {
            exp.open_dialog(res_id);
            let dlg_buf = exp.render_rgba32(w, h);
            assert_eq!(px_at(&dlg_buf, w, 220, 10), WIN95_COLOR_ACTIVE_CAPTION);
        }
    }

    #[test]
    fn win95_taskbar_has_sunken_tray_clock_well_and_clock_toggle() {
        let mut exp = Win95ExplorerRecomp::win_main("");
        let (w, h) = (640u32, 28u32);
        let with_clock = exp.render_rgba32(w, h);
        assert_eq!(with_clock.len(), (w * h * 4) as usize);

        // Raised 2px taskbar top edge (#DFDFDF over #FFFFFF).
        assert_eq!(px_at(&with_clock, w, 100, 0), WIN95_COLOR_3DLIGHT);
        assert_eq!(px_at(&with_clock, w, 100, 1), WIN95_COLOR_3DHILIGHT);

        // Classic sunken 1px tray clock well on right edge:
        // right border at x = w - 3 (since tray_r.x + tray_r.w == w - 2 -> last px is w - 3),
        // top border at y = 4 (#808080), bottom border at y = 25 (#FFFFFF).
        let tray_right_px = w - 3;
        assert_eq!(px_at(&with_clock, w, tray_right_px - 10, 4), WIN95_COLOR_3DSHADOW);
        assert_eq!(px_at(&with_clock, w, tray_right_px, 12), WIN95_COLOR_3DHILIGHT);
        assert_eq!(px_at(&with_clock, w, tray_right_px - 10, 25), WIN95_COLOR_3DHILIGHT);

        // Clock text draws black pixels inside the right half of the sunken tray well.
        let mut clock_black_px = 0usize;
        for y in 6..23 {
            for x in (w - 58)..(w - 5) {
                if px_at(&with_clock, w, x, y) == WIN95_COLOR_WINDOW_TEXT {
                    clock_black_px += 1;
                }
            }
        }
        assert!(clock_black_px > 15, "expected crisp clock digits inside sunken tray well");

        // Hiding the clock via Taskbar Options shrinks the tray well and removes clock text.
        exp.open_dialog(IDD_TASKBAR_OPTIONS);
        assert!(exp.dlg_proc(WM_COMMAND, IDC_SHOW_CLOCK, 0));
        assert!(exp.dlg_proc(WM_NOTIFY, 0, PSN_APPLY));
        exp.close_dialog();
        assert!(!exp.tray_clock_hwnd.visible);

        let without_clock = exp.render_rgba32(w, h);
        assert_ne!(with_clock, without_clock);
        // Area where clock digits previously sat is now plain taskbar #C0C0C0 face.
        assert_eq!(px_at(&without_clock, w, w - 50, 4), WIN95_COLOR_3DFACE);
    }

    #[test]
    fn win95_start_menu_renders_authentic_21px_vertical_start_banner() {
        let mut exp = Win95ExplorerRecomp::win_main("");
        assert!(exp.wm_command(IDM_START_CLICK));
        assert!(exp.start_menu_open);

        let (w, h) = (640u32, 480u32);
        let buf = exp.render_rgba32(w, h);
        assert_eq!(buf.len(), (w * h * 4) as usize);

        let taskbar_y = h - WIN95_TASKBAR_HEIGHT as u32;
        // Start menu sits anchored at x = 2 above the taskbar.
        // Outer left border at x = 2 (#DFDFDF), inner at x = 3 (#FFFFFF),
        // then 21px wide vertical Start banner at x = 4..25 (#808080 background).
        let sample_y = taskbar_y - 24;
        assert_eq!(px_at(&buf, w, 2, sample_y), WIN95_COLOR_3DLIGHT);
        assert_eq!(px_at(&buf, w, 3, sample_y), WIN95_COLOR_3DHILIGHT);

        let mut banner_gray = 0usize;
        let mut banner_silver_text = 0usize;
        let mut banner_white_95 = 0usize;
        for y in (taskbar_y - 180)..(taskbar_y - 4) {
            for x in 4..(4 + WIN95_START_BANNER_WIDTH as u32) {
                let px = px_at(&buf, w, x, y);
                if px == WIN95_COLOR_START_BANNER {
                    banner_gray += 1;
                } else if px == WIN95_COLOR_3DFACE {
                    banner_silver_text += 1;
                } else if px == WIN95_COLOR_CAPTION_TEXT {
                    banner_white_95 += 1;
                }
            }
        }
        assert!(banner_gray > 500, "expected solid #808080 21px vertical Start banner");
        assert!(banner_silver_text > 40, "expected #C0C0C0 vertical 'Windows' lettering");
        assert!(banner_white_95 > 20, "expected #FFFFFF vertical '95' lettering");
    }

    #[test]
    fn win95_desktop_explorer_window_and_zero_dimension_safety() {
        let exp = Win95ExplorerRecomp::win_main("");
        assert!(exp.render_rgba32(0, 0).is_empty());
        assert!(exp.render_rgba32(0, 100).is_empty());

        let (w, h) = (640u32, 480u32);
        let buf = exp.render_rgba32(w, h);
        // Classic Windows 95 teal desktop visible in top-left corner outside Explorer window.
        assert_eq!(px_at(&buf, w, 2, 2), WIN95_COLOR_DESKTOP);

        // Explorer window at (16, 12) has 2px raised frame and exact 18px #000080 titlebar at y = 15..33.
        assert_eq!(px_at(&buf, w, 16, 12), WIN95_COLOR_3DLIGHT);
        assert_eq!(px_at(&buf, w, 17, 13), WIN95_COLOR_3DHILIGHT);
        assert_eq!(px_at(&buf, w, 240, 14), WIN95_COLOR_3DFACE);
        for y in 15..(15 + WIN95_TITLEBAR_HEIGHT as u32) {
            assert_eq!(px_at(&buf, w, 240, y), WIN95_COLOR_ACTIVE_CAPTION);
        }
        assert_eq!(
            px_at(&buf, w, 240, 15 + WIN95_TITLEBAR_HEIGHT as u32),
            WIN95_COLOR_3DFACE
        );
    }

    #[test]
    fn win95_start_banner_uses_host_truetype_renderer_rotated_90_ccw() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static BANNER_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
        static BANNER_MEASURE_CALLS: AtomicUsize = AtomicUsize::new(0);

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            max_x: i32,
        ) {
            if text == "Windows " || text == "95" {
                BANNER_DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
            }
            let h = (buf.len() / (stride_px * 4)) as i32;
            let span = (text.chars().count() as i32 * 8).min((max_x - x).max(0));
            for dx in 0..span {
                let px = x + dx;
                let py = y + 4;
                if px >= 0 && px < stride_px as i32 && py >= 0 && py < h {
                    let off = ((py as usize) * stride_px + (px as usize)) * 4;
                    buf[off..off + 4].copy_from_slice(&rgba);
                }
            }
        }

        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            if text == "Windows " || text == "95" {
                BANNER_MEASURE_CALLS.fetch_add(1, Ordering::SeqCst);
            }
            (text.chars().count() as i32) * 8
        }

        BANNER_DRAW_CALLS.store(0, Ordering::SeqCst);
        BANNER_MEASURE_CALLS.store(0, Ordering::SeqCst);

        let mut exp = Win95ExplorerRecomp::win_main("");
        assert!(exp.wm_command(IDM_START_CLICK));

        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let (w, h) = (640u32, 480u32);
        let buf = exp.render_rgba32(w, h);

        assert_eq!(BANNER_DRAW_CALLS.load(Ordering::SeqCst), 2);
        assert_eq!(BANNER_MEASURE_CALLS.load(Ordering::SeqCst), 2);

        let taskbar_y = h - WIN95_TASKBAR_HEIGHT as u32;
        let mut silver_px = 0usize;
        let mut white_px = 0usize;
        for y in (taskbar_y - 180)..(taskbar_y - 4) {
            for x in 4..(4 + WIN95_START_BANNER_WIDTH as u32) {
                let px = px_at(&buf, w, x, y);
                if px == WIN95_COLOR_3DFACE {
                    silver_px += 1;
                } else if px == WIN95_COLOR_CAPTION_TEXT {
                    white_px += 1;
                }
            }
        }
        assert!(silver_px > 20, "expected rotated host TrueType 'Windows ' pixels");
        assert!(white_px > 10, "expected rotated host TrueType '95' pixels");
    }
}
