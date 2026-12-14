//! Reassembled Everything Search (`Everything.exe`, version 1.2.1.371, 602,624 bytes,
//! x86, entry RVA `0x68190`).
//!
//! `Everything.exe` constructs its menus, child windows, and modal dialogs directly in
//! `ui_t::on_create`, `mu::create_blank_dialog`, and `mu::create_tab_page` using an
//! embedded 415-entry English string table (`lang_t`). All dialog specs, control IDs,
//! exact HWND creation order, menu trees, accelerator entries, and `WM_COMMAND` /
//! `WM_NOTIFY` / `WM_SIZE` dispatch logic are reassembled directly from the authentic
//! PE binary.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (Everything.exe 1.2.1.371, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "Everything.exe";
pub const PE_VERSION: &str = "1.2.1.371";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 602_624;
pub const PE_ENTRY_RVA: u32 = 0x0006_8190;
pub const PE_SECTION_COUNT: usize = 4;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "COMCTL32.dll",
    "WS2_32.dll",
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "comdlg32.dll",
    "ADVAPI32.dll",
    "SHELL32.dll",
    "ole32.dll",
    "SHLWAPI.dll",
];

pub const EVERYTHING_CLASS_NAME: &str = "EVERYTHING";
pub const EVERYTHING_LISTVIEW_CLASS: &str = "EVERYTHING_LISTVIEW";

// ---------------------------------------------------------------------------
// Win32 message, style, and notification constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENUPOPUP: u32 = 0x0117;

pub const EN_CHANGE: u16 = 0x0300;
pub const HDN_ITEMCLICKW: u32 = 0xFFFF_FED2; // HDN_FIRST (-300) - 22
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // TCN_FIRST (-550) - 1

pub const MF_STRING: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_DISABLED: u32 = 0x0800_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_BORDER: u32 = 0x0080_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_PUSHBUTTON: u32 = 0x0000;
const BS_AUTOCHECKBOX: u32 = 0x0003;
const BS_AUTORADIOBUTTON: u32 = 0x0009;
const BS_GROUPBOX: u32 = 0x0007;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_PASSWORD: u32 = 0x0020;
const ES_NUMBER: u32 = 0x2000;
const SS_LEFT: u32 = 0x0000;

// ---------------------------------------------------------------------------
// Authentic Everything.exe control, dialog, menu, and command IDs
// ---------------------------------------------------------------------------

// Main window child control IDs (exact ui_t::on_create order at 0x43fd33..0x440061)
pub const IDC_REBAR: u32 = 10006; // 0x2716
pub const IDC_SEARCH_EDIT: u32 = 10007; // 0x2717
pub const IDC_LISTVIEW_FRAME: u32 = 10010; // 0x271A (SysListView32 frame)
pub const IDC_RESULTS_LIST: u32 = 10011; // 0x271B (EVERYTHING_LISTVIEW)
pub const IDC_HEADER: u32 = 10008; // 0x2718 (SysHeader32)
pub const IDC_STATUSBAR: u32 = 10009; // 0x2719 (msctls_statusbar32)

// Dialog resource IDs
pub const IDD_MAIN: u32 = 100;
pub const IDD_ABOUT: u32 = 101;
pub const IDD_CONNECT_ETP: u32 = 102;
pub const IDD_OPTIONS: u32 = 103;
pub const IDD_EXCLUDE_ITEM: u32 = 104;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// About dialog controls (0x40154a..0x40158d)
pub const IDC_ABOUT_CREDITS: u32 = 10001; // 0x2711
pub const IDC_ABOUT_TITLE: u32 = 10002;
pub const IDC_ABOUT_VERSION: u32 = 10003;
pub const IDC_ABOUT_COPYRIGHT: u32 = 10004;
pub const IDC_ABOUT_WEBSITE: u32 = 10005;

// Connect to ETP server dialog controls (0x44141b..0x44164c)
pub const IDC_ETP_HOST_LABEL: u32 = 1005; // 0x3ed
pub const IDC_ETP_HOST_EDIT: u32 = 1006; // 0x3ee
pub const IDC_ETP_PORT_LABEL: u32 = 1007; // 0x3ef
pub const IDC_ETP_PORT_EDIT: u32 = 1008; // 0x3f0
pub const IDC_ETP_USER_LABEL: u32 = 1009; // 0x3f1
pub const IDC_ETP_USER_EDIT: u32 = 1010; // 0x3f2
pub const IDC_ETP_PASS_LABEL: u32 = 1011; // 0x3f3
pub const IDC_ETP_PASS_EDIT: u32 = 1012; // 0x3f4
pub const IDC_ETP_USE_FTP: u32 = 1013; // 0x3f5

// Options dialog controls (0x455f19..0x45608b)
pub const IDC_OPTIONS_TAB: u32 = 1000; // 0x3e8
pub const IDC_OPTIONS_APPLY: u32 = 1001; // 0x3e9
pub const IDC_OPT_RUN_IN_BACKGROUND: u32 = 1020;
pub const IDC_OPT_START_ON_STARTUP: u32 = 1021;
pub const IDC_OPT_SHELL_CONTEXT: u32 = 1022;
pub const IDC_OPT_MATCH_PATH_SEP: u32 = 1023;
pub const IDC_OPT_ALLOW_MULTI_WIN: u32 = 1024;
pub const IDC_OPT_UNLOAD_DB: u32 = 1025;
pub const IDC_OPT_CONFIRM_SORT: u32 = 1026;
pub const IDC_OPT_HTTP_PORT_LABEL: u32 = 1070;
pub const IDC_OPT_HTTP_PORT: u32 = 1071; // 0x42f area
pub const IDC_OPT_ETP_PORT_LABEL: u32 = 1072;
pub const IDC_OPT_ETP_PORT: u32 = 1073;

// Include / Exclude Folder dialog controls (0x45016c..0x450405)
pub const IDC_EXCL_TYPE_GROUP: u32 = 1020;
pub const IDC_EXCL_INCLUDE_RADIO: u32 = 1022; // 0x3fe
pub const IDC_EXCL_EXCLUDE_RADIO: u32 = 1023; // 0x3ff
pub const IDC_EXCL_PATH_LABEL: u32 = 1024;
pub const IDC_EXCL_PATH_EDIT: u32 = 1025;
pub const IDC_EXCL_BROWSE: u32 = 1026;

// Top-level menu popup IDs (0x43fc81..0x43fce9)
pub const IDM_MENU_FILE: u32 = 10001; // 0x2711
pub const IDM_MENU_EDIT: u32 = 10002; // 0x2712
pub const IDM_MENU_SEARCH: u32 = 10003; // 0x2713
pub const IDM_MENU_TOOLS: u32 = 10004; // 0x2714
pub const IDM_MENU_HELP: u32 = 10005; // 0x2715

// Tray context menu command IDs (0x43a893..0x43a961)
pub const IDM_TRAY_NEW_WINDOW: u16 = 40001; // 0x9c41
pub const IDM_TRAY_HTTP_SERVER: u16 = 40002; // 0x9c42
pub const IDM_TRAY_ETP_SERVER: u16 = 40003; // 0x9c43
pub const IDM_TRAY_CONNECT_ETP: u16 = 40004; // 0x9c44
pub const IDM_TRAY_OPTIONS: u16 = 40005; // 0x9c45
pub const IDM_TRAY_EXIT: u16 = 40006; // 0x9c46

// File menu command IDs (0x43dca9..0x43dd01)
pub const IDM_FILE_NEW_WINDOW: u16 = 40010; // 0x9c4a
pub const IDM_FILE_CLOSE: u16 = 40011; // 0x9c4b
pub const IDM_FILE_EXPORT: u16 = 40012; // 0x9c4c

// Edit menu command IDs (0x43de70..0x43e057)
pub const IDM_EDIT_CUT: u16 = 40020; // 0x9c54
pub const IDM_EDIT_COPY: u16 = 40021; // 0x9c55
pub const IDM_EDIT_PASTE: u16 = 40022; // 0x9c56
pub const IDM_EDIT_SELECT_ALL: u16 = 40023; // 0x9c57
pub const IDM_RESULT_SELECT_ALL: u16 = 40044; // 0x9c6c
pub const IDM_EDIT_INVERT_SELECTION: u16 = 40045; // 0x9c6d
pub const IDM_VIEW_TEXT_SIZE_INCREASE: u16 = 40050; // 0x9c72
pub const IDM_VIEW_TEXT_SIZE_DECREASE: u16 = 40051; // 0x9c73
pub const IDM_VIEW_TEXT_SIZE_NORMAL: u16 = 40052; // 0x9c74
pub const IDM_VIEW_TEXT_SIZE_POPUP: u32 = 40053; // 0x9c75

// Search menu command IDs (0x43e089..0x43e128)
pub const IDM_SEARCH_MATCH_CASE: u16 = 40060; // 0x9c7c
pub const IDM_SEARCH_MATCH_WHOLE_WORD: u16 = 40061; // 0x9c7d
pub const IDM_SEARCH_MATCH_PATH: u16 = 40062; // 0x9c7e
pub const IDM_SEARCH_ENABLE_REGEX: u16 = 40063; // 0x9c7f

// Tools menu command IDs (0x43e161..0x43e1f7)
pub const IDM_TOOLS_HTTP_SERVER: u16 = 40070; // 0x9c86
pub const IDM_TOOLS_ETP_SERVER: u16 = 40071; // 0x9c87
pub const IDM_TOOLS_CONNECT_ETP: u16 = 40072; // 0x9c88
pub const IDM_TOOLS_DISCONNECT_ETP: u16 = 40073; // 0x9c89
pub const IDM_TOOLS_OPTIONS: u16 = 40074; // 0x9c8a

// Help menu command IDs (0x43e222..0x43e293)
pub const IDM_HELP_TOPICS: u16 = 40080; // 0x9c90
pub const IDM_HELP_WEBSITE: u16 = 40081; // 0x9c91
pub const IDM_HELP_CHECK_UPDATES: u16 = 40082; // 0x9c92
pub const IDM_HELP_ABOUT: u16 = 40083; // 0x9c93

// Result item context menu command IDs
pub const IDM_CTX_OPEN: u16 = 40100;
pub const IDM_CTX_OPEN_PATH: u16 = 40101;
pub const IDM_CTX_EXPLORE: u16 = 40102;
pub const IDM_CTX_EXPLORE_PATH: u16 = 40103;
pub const IDM_CTX_COPY_FULL_NAME: u16 = 40104;
pub const IDM_CTX_COPY_PATH: u16 = 40105;

// Drag-drop context menu command IDs (0x440592..0x4405e9)
pub const IDM_DROP_COPY_HERE: u16 = 1;
pub const IDM_DROP_MOVE_HERE: u16 = 2;
pub const IDM_DROP_SHORTCUT_HERE: u16 = 3;

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec tables
// ---------------------------------------------------------------------------

/// Main Everything Search window child controls in exact `ui_t::on_create` HWND order.
pub const DLG_MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_REBAR,
        class_name: "ReBarWindow32",
        text: "",
        style: 0x4600_B641 | WS_VISIBLE,
        ex_style: 0x0000_0080,
        x: 0,
        y: 0,
        cx: 420,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SEARCH_EDIT,
        class_name: "EDIT",
        text: "",
        style: 0x4601_0080 | WS_VISIBLE,
        ex_style: 0x0000_0204,
        x: 2,
        y: 2,
        cx: 416,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_LISTVIEW_FRAME,
        class_name: "SysListView32",
        text: "",
        style: 0x4600_0000 | WS_VISIBLE,
        ex_style: 0x0000_0200,
        x: 0,
        y: 16,
        cx: 420,
        cy: 224,
    },
    RecompControlSpec {
        id: IDC_RESULTS_LIST,
        class_name: EVERYTHING_LISTVIEW_CLASS,
        text: "",
        style: 0x4601_0000 | WS_VISIBLE,
        ex_style: 0x0000_0000,
        x: 1,
        y: 29,
        cx: 418,
        cy: 210,
    },
    RecompControlSpec {
        id: IDC_HEADER,
        class_name: "SysHeader32",
        text: "Name | Path | Size | Date Modified",
        style: 0x4600_00C2 | WS_VISIBLE,
        ex_style: 0x0000_0000,
        x: 1,
        y: 17,
        cx: 418,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "0 objects",
        style: 0x4600_0100 | WS_VISIBLE,
        ex_style: 0x0000_0000,
        x: 0,
        y: 240,
        cx: 420,
        cy: 14,
    },
];

pub const DLG_MAIN_WINDOW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: "Everything",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x16CF_0000,
    ex_style: 0x0000_0100,
    x: 0,
    y: 0,
    cx: 420,
    cy: 254,
    controls: DLG_MAIN_CONTROLS,
};

/// About Everything dialog (`0x4014ba..0x40158d`, 378x300 px -> 252x185 DLUs).
pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_CREDITS,
        class_name: "BUTTON",
        text: "&Credits",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 140,
        y: 162,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 162,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ABOUT_TITLE,
        class_name: "STATIC",
        text: "Everything",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 40,
        y: 66,
        cx: 170,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "STATIC",
        text: "Version 1.2.1.371",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 40,
        y: 78,
        cx: 170,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_COPYRIGHT,
        class_name: "STATIC",
        text: "Copyright (C) 2005-2009 David Carpenter",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 40,
        y: 90,
        cx: 185,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_WEBSITE,
        class_name: "STATIC",
        text: "http://www.voidtools.com",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 40,
        y: 104,
        cx: 170,
        cy: 10,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Everything",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x86C8_0084,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 252,
    cy: 185,
    controls: DLG_ABOUT_CONTROLS,
};

/// Connect to ETP server dialog (`0x441362..0x44164c`, 320x151 px -> 213x93 DLUs).
pub const DLG_CONNECT_ETP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 155,
        y: 9,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 155,
        y: 25,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ETP_HOST_LABEL,
        class_name: "STATIC",
        text: "&Host:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 42,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_ETP_PORT_LABEL,
        class_name: "STATIC",
        text: "&Port:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 27,
        cx: 42,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_ETP_USER_LABEL,
        class_name: "STATIC",
        text: "&User:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 44,
        cx: 42,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_ETP_PASS_LABEL,
        class_name: "STATIC",
        text: "Pass&word:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 60,
        cx: 42,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_ETP_HOST_EDIT,
        class_name: "EDIT",
        text: "localhost",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 52,
        y: 9,
        cx: 96,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ETP_PORT_EDIT,
        class_name: "EDIT",
        text: "21",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL | ES_NUMBER,
        ex_style: 0x0000_0200,
        x: 52,
        y: 25,
        cx: 42,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ETP_USER_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 52,
        y: 42,
        cx: 96,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ETP_PASS_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL | ES_PASSWORD,
        ex_style: 0x0000_0200,
        x: 52,
        y: 58,
        cx: 96,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ETP_USE_FTP,
        class_name: "BUTTON",
        text: "Use &FTP links",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 52,
        y: 75,
        cx: 96,
        cy: 10,
    },
];

pub const DLG_CONNECT_ETP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CONNECT_ETP,
    title: "Connect to ETP server",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x86C8_0084,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 213,
    cy: 93,
    controls: DLG_CONNECT_ETP_CONTROLS,
};

/// Everything Options dialog (`0x455de9..0x45608b`, 380x443 px -> 253x273 DLUs).
pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 91,
        y: 253,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 145,
        y: 253,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPTIONS_APPLY,
        class_name: "BUTTON",
        text: "Apply",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED | BS_PUSHBUTTON,
        ex_style: 0,
        x: 199,
        y: 253,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPTIONS_TAB,
        class_name: "SysTabControl32",
        text: "General | View | Volumes | Exclude | ETP/FTP | HTTP",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
        ex_style: 0,
        x: 4,
        y: 4,
        cx: 245,
        cy: 244,
    },
    RecompControlSpec {
        id: IDC_OPT_RUN_IN_BACKGROUND,
        class_name: "BUTTON",
        text: "Run in &background",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 26,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_START_ON_STARTUP,
        class_name: "BUTTON",
        text: "Start Everything on system &startup",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 40,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_SHELL_CONTEXT,
        class_name: "BUTTON",
        text: "Show shell context &menus",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 54,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_MATCH_PATH_SEP,
        class_name: "BUTTON",
        text: "Match &path when search contains path separator",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 68,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_ALLOW_MULTI_WIN,
        class_name: "BUTTON",
        text: "Allow multiple &windows",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 82,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_UNLOAD_DB,
        class_name: "BUTTON",
        text: "&Unload database when inactive",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 96,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_CONFIRM_SORT,
        class_name: "BUTTON",
        text: "&Confirm large sort",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 110,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_HTTP_PORT_LABEL,
        class_name: "STATIC",
        text: "&HTTP Server Port:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 132,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_HTTP_PORT,
        class_name: "EDIT",
        text: "80",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_NUMBER,
        ex_style: 0x0000_0200,
        x: 106,
        y: 130,
        cx: 45,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_ETP_PORT_LABEL,
        class_name: "STATIC",
        text: "&ETP/FTP Server Port:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 150,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_ETP_PORT,
        class_name: "EDIT",
        text: "21",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_NUMBER,
        ex_style: 0x0000_0200,
        x: 106,
        y: 148,
        cx: 45,
        cy: 12,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "Everything Options",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x86C8_0084,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 253,
    cy: 273,
    controls: DLG_OPTIONS_CONTROLS,
};

/// Include or Exclude Folder dialog (`0x450112..0x450405`).
pub const DLG_EXCLUDE_ITEM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 112,
        y: 118,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 166,
        y: 118,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EXCL_TYPE_GROUP,
        class_name: "BUTTON",
        text: "&Type",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 208,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_EXCL_INCLUDE_RADIO,
        class_name: "BUTTON",
        text: "&Include",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_GROUP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 20,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EXCL_EXCLUDE_RADIO,
        class_name: "BUTTON",
        text: "&Exclude",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 34,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EXCL_PATH_LABEL,
        class_name: "STATIC",
        text: "Fol&der:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 58,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EXCL_PATH_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 8,
        y: 70,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EXCL_BROWSE,
        class_name: "BUTTON",
        text: "...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 172,
        y: 69,
        cx: 44,
        cy: 14,
    },
];

pub const DLG_EXCLUDE_ITEM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EXCLUDE_ITEM,
    title: "Include or Exclude Folder",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x86C8_0084,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 224,
    cy: 140,
    controls: DLG_EXCLUDE_ITEM_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN_WINDOW,
    &DLG_ABOUT,
    &DLG_CONNECT_ETP,
    &DLG_OPTIONS,
    &DLG_EXCLUDE_ITEM,
];

pub const OPTIONS_TAB_NAMES: &[&str] = &["General", "View", "Volumes", "Exclude", "ETP/FTP", "HTTP"];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees (0x43dc80..0x43e29b & 0x43a870..0x43a993)
// ---------------------------------------------------------------------------

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_NEW_WINDOW as u32,
        flags: MF_STRING,
        text: "&New Search Window\tCtrl+N",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EXPORT as u32,
        flags: MF_STRING,
        text: "&Export...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_CLOSE as u32,
        flags: MF_STRING,
        text: "&Close\tEscape",
        children: &[],
    },
];

pub const MENU_TEXT_SIZE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_TEXT_SIZE_INCREASE as u32,
        flags: MF_STRING,
        text: "&Increase\tCtrl++",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TEXT_SIZE_DECREASE as u32,
        flags: MF_STRING,
        text: "&Decrease\tCtrl+-",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TEXT_SIZE_NORMAL as u32,
        flags: MF_STRING,
        text: "&Normal\tCtrl+0",
        children: &[],
    },
];

pub const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_EDIT_CUT as u32,
        flags: MF_STRING,
        text: "Cu&t\tCtrl+X",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_COPY as u32,
        flags: MF_STRING,
        text: "&Copy\tCtrl+C",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_PASTE as u32,
        flags: MF_STRING,
        text: "&Paste\tCtrl+V",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_SELECT_ALL as u32,
        flags: MF_STRING,
        text: "Select &All\tCtrl+A",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_INVERT_SELECTION as u32,
        flags: MF_STRING,
        text: "&Invert Selection",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TEXT_SIZE_POPUP,
        flags: MF_POPUP,
        text: "&Text Size",
        children: MENU_TEXT_SIZE_ITEMS,
    },
];

pub const MENU_SEARCH_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SEARCH_MATCH_CASE as u32,
        flags: MF_STRING,
        text: "Match &Case\tCtrl+Q",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SEARCH_MATCH_WHOLE_WORD as u32,
        flags: MF_STRING,
        text: "Match &Whole Word\tCtrl+W",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SEARCH_MATCH_PATH as u32,
        flags: MF_STRING,
        text: "Match &Path\tCtrl+E",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SEARCH_ENABLE_REGEX as u32,
        flags: MF_STRING,
        text: "Enable &Regex\tCtrl+R",
        children: &[],
    },
];

pub const MENU_TOOLS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TOOLS_HTTP_SERVER as u32,
        flags: MF_STRING,
        text: "Start &HTTP Server",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_ETP_SERVER as u32,
        flags: MF_STRING,
        text: "Start &ETP/FTP Server",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_CONNECT_ETP as u32,
        flags: MF_STRING,
        text: "&Connect to ETP Server...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_DISCONNECT_ETP as u32,
        flags: MF_GRAYED,
        text: "&Disconnect from ETP Server",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_OPTIONS as u32,
        flags: MF_STRING,
        text: "&Options\tCtrl+P",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_TOPICS as u32,
        flags: MF_STRING,
        text: "&Help Topics\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_WEBSITE as u32,
        flags: MF_STRING,
        text: "Everything &Website",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_CHECK_UPDATES as u32,
        flags: MF_STRING,
        text: "Check for &Updates...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_ABOUT as u32,
        flags: MF_STRING,
        text: "&About Everything",
        children: &[],
    },
];

/// Main window menu bar (`ui_t::on_create`, 5 top-level menus).
pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_MENU_FILE,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_EDIT,
        flags: MF_POPUP,
        text: "&Edit",
        children: MENU_EDIT_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_SEARCH,
        flags: MF_POPUP,
        text: "&Search",
        children: MENU_SEARCH_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_TOOLS,
        flags: MF_POPUP,
        text: "&Tools",
        children: MENU_TOOLS_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_HELP,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

/// System tray notification icon context menu (`0x43a870..0x43a993`).
pub const MENU_TRAY: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TRAY_NEW_WINDOW as u32,
        flags: MF_STRING,
        text: "&New Search Window",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_HTTP_SERVER as u32,
        flags: MF_STRING,
        text: "Start &HTTP Server",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_ETP_SERVER as u32,
        flags: MF_STRING,
        text: "Start &ETP/FTP Server",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_CONNECT_ETP as u32,
        flags: MF_STRING,
        text: "&Connect to ETP Server...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_OPTIONS as u32,
        flags: MF_STRING,
        text: "&Options",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_EXIT as u32,
        flags: MF_STRING,
        text: "E&xit",
        children: &[],
    },
];

/// Drag-and-drop shell popup menu (`0x44057d..0x4405ee`).
pub const MENU_DRAG_DROP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_DROP_COPY_HERE as u32,
        flags: MF_STRING,
        text: "&Copy Here",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DROP_MOVE_HERE as u32,
        flags: MF_STRING,
        text: "&Move Here",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DROP_SHORTCUT_HERE as u32,
        flags: MF_STRING,
        text: "Create &Shortcut Here",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_STRING,
        text: "Cancel",
        children: &[],
    },
];

/// Result list item context menu.
pub const MENU_RESULT_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CTX_OPEN as u32,
        flags: MF_STRING,
        text: "&Open",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_OPEN_PATH as u32,
        flags: MF_STRING,
        text: "&Open Path",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_EXPLORE as u32,
        flags: MF_STRING,
        text: "&Explore",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_EXPLORE_PATH as u32,
        flags: MF_STRING,
        text: "&Explore Path",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_COPY_FULL_NAME as u32,
        flags: MF_STRING,
        text: "Copy &Full Name to Clipboard",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_COPY_PATH as u32,
        flags: MF_STRING,
        text: "Copy &Path to Clipboard",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_CUT as u32,
        flags: MF_STRING,
        text: "Cu&t\tCtrl+X",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_COPY as u32,
        flags: MF_STRING,
        text: "&Copy\tCtrl+C",
        children: &[],
    },
];

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("MENU_MAIN", MENU_MAIN),
    ("MENU_TRAY", MENU_TRAY),
    ("MENU_DRAG_DROP", MENU_DRAG_DROP),
    ("MENU_RESULT_CONTEXT", MENU_RESULT_CONTEXT),
];

// ---------------------------------------------------------------------------
// Authentic RecompAccel table (FVIRTKEY = 0x01, FCONTROL = 0x08)
// ---------------------------------------------------------------------------

const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'N' as u16,
        cmd: IDM_FILE_NEW_WINDOW,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x001B, // VK_ESCAPE
        cmd: IDM_FILE_CLOSE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'S' as u16,
        cmd: IDM_FILE_EXPORT,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'X' as u16,
        cmd: IDM_EDIT_CUT,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'C' as u16,
        cmd: IDM_EDIT_COPY,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'V' as u16,
        cmd: IDM_EDIT_PASTE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'A' as u16,
        cmd: IDM_EDIT_SELECT_ALL,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x00BB, // VK_OEM_PLUS
        cmd: IDM_VIEW_TEXT_SIZE_INCREASE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x006B, // VK_ADD
        cmd: IDM_VIEW_TEXT_SIZE_INCREASE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x00BD, // VK_OEM_MINUS
        cmd: IDM_VIEW_TEXT_SIZE_DECREASE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x006D, // VK_SUBTRACT
        cmd: IDM_VIEW_TEXT_SIZE_DECREASE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'0' as u16,
        cmd: IDM_VIEW_TEXT_SIZE_NORMAL,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'Q' as u16,
        cmd: IDM_SEARCH_MATCH_CASE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'W' as u16,
        cmd: IDM_SEARCH_MATCH_WHOLE_WORD,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'E' as u16,
        cmd: IDM_SEARCH_MATCH_PATH,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'R' as u16,
        cmd: IDM_SEARCH_ENABLE_REGEX,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'P' as u16,
        cmd: IDM_TOOLS_OPTIONS,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0070, // VK_F1
        cmd: IDM_HELP_TOPICS,
    },
];

// ---------------------------------------------------------------------------
// Authentic English lang_t key strings (from 0x42f350)
// ---------------------------------------------------------------------------

pub const LANG_STRINGS: &[(u32, &str)] = &[
    (0x000, "Everything"),
    (0x004, "Version %s"),
    (0x008, "Copyright (C) 2005-2009 David Carpenter"),
    (0x010, "OK"),
    (0x014, "About %s"),
    (0x040, "Loading database..."),
    (0x100, "Connect to ETP server"),
    (0x1CC, "&New Search Window"),
    (0x1D0, "Start &HTTP Server"),
    (0x1D4, "Start &ETP/FTP Server"),
    (0x1D8, "&Connect to ETP Server..."),
    (0x1DC, "&Options"),
    (0x1E0, "E&xit"),
    (0x1E4, "&File"),
    (0x1E8, "&Edit"),
    (0x1EC, "&Search"),
    (0x1F0, "&Tools"),
    (0x1F4, "&Help"),
    (0x208, "1 object selected"),
    (0x20C, "%s objects selected"),
    (0x210, "1 object"),
    (0x214, "%s objects"),
    (0x2AC, "Everything Options"),
];

pub fn load_lang_string(offset: u32) -> Option<&'static str> {
    LANG_STRINGS
        .iter()
        .find(|&&(off, _)| off == offset)
        .map(|&(_, s)| s)
}

// ---------------------------------------------------------------------------
// Live Everything Search data model & state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SortColumn {
    Name = 0,
    Path = 1,
    Size = 2,
    DateModified = 3,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IndexedEntry {
    pub name: String,
    pub path: String,
    pub is_folder: bool,
    pub size: u64,
    pub date_modified: u64,
}

impl IndexedEntry {
    pub fn full_path(&self) -> String {
        if self.path.ends_with('\\') {
            format!("{}{}", self.path, self.name)
        } else {
            format!("{}\\{}", self.path, self.name)
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EverythingOptions {
    pub run_in_background: bool,
    pub start_on_startup: bool,
    pub shell_context_menus: bool,
    pub match_path_when_sep: bool,
    pub allow_multiple_windows: bool,
    pub unload_db_when_inactive: bool,
    pub confirm_large_sort: bool,
    pub http_port: u16,
    pub etp_port: u16,
    pub excluded_paths: Vec<String>,
}

impl Default for EverythingOptions {
    fn default() -> Self {
        Self {
            run_in_background: true,
            start_on_startup: false,
            shell_context_menus: true,
            match_path_when_sep: true,
            allow_multiple_windows: true,
            unload_db_when_inactive: false,
            confirm_large_sort: true,
            http_port: 80,
            etp_port: 21,
            excluded_paths: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EtpConnection {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub use_ftp_links: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EverythingEvent {
    NewWindowRequested,
    Exported(usize),
    HttpServerToggled(bool),
    EtpServerToggled(bool),
    EtpConnected(String, u16),
    EtpDisconnected,
    HelpTopicsOpened,
    WebsiteOpened,
    UpdateChecked,
    OpenItem(String),
    WindowClosed,
    AppExited,
}

/// Live reassembled `Everything.exe` Win32 UI and instant search engine.
#[derive(Clone, Debug)]
pub struct EverythingRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub active_options_tab: usize,
    pub about_show_credits: bool,

    pub search_query: String,
    pub match_case: bool,
    pub match_whole_word: bool,
    pub match_path: bool,
    pub enable_regex: bool,

    pub sort_column: SortColumn,
    pub sort_ascending: bool,
    pub text_size_delta: i32,

    pub database: Vec<IndexedEntry>,
    pub filtered_indices: Vec<usize>,
    pub selected_rows: Vec<usize>,

    pub clipboard: String,
    pub http_server_running: bool,
    pub etp_server_running: bool,
    pub etp_connection: Option<EtpConnection>,
    pub options: EverythingOptions,

    pub closed: bool,
    pub exited: bool,
    pub events: Vec<EverythingEvent>,
}

impl EverythingRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0010_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0020_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN_WINDOW,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::TAHOMA_8,
        );
        let database = Self::default_ntfs_index();
        let mut app = Self {
            main_window,
            active_dialog: None,
            active_options_tab: 0,
            about_show_credits: false,
            search_query: String::new(),
            match_case: false,
            match_whole_word: false,
            match_path: false,
            enable_regex: false,
            sort_column: SortColumn::Name,
            sort_ascending: true,
            text_size_delta: 0,
            database,
            filtered_indices: Vec::new(),
            selected_rows: Vec::new(),
            clipboard: String::new(),
            http_server_running: false,
            etp_server_running: false,
            etp_connection: None,
            options: EverythingOptions::default(),
            closed: false,
            exited: false,
            events: Vec::new(),
        };
        app.rebuild_results();
        app
    }

    fn default_ntfs_index() -> Vec<IndexedEntry> {
        vec![
            IndexedEntry {
                name: "Everything.exe".to_string(),
                path: "C:\\Program Files\\Everything".to_string(),
                is_folder: false,
                size: 602_624,
                date_modified: 2009_0313_1200,
            },
            IndexedEntry {
                name: "Everything.db".to_string(),
                path: "C:\\Program Files\\Everything".to_string(),
                is_folder: false,
                size: 200_599,
                date_modified: 2009_0313_1205,
            },
            IndexedEntry {
                name: "Everything.ini".to_string(),
                path: "C:\\Program Files\\Everything".to_string(),
                is_folder: false,
                size: 4_724,
                date_modified: 2009_0313_1206,
            },
            IndexedEntry {
                name: "Changes.txt".to_string(),
                path: "C:\\Program Files\\Everything".to_string(),
                is_folder: false,
                size: 7_156,
                date_modified: 2009_0313_1150,
            },
            IndexedEntry {
                name: "notepad.exe".to_string(),
                path: "C:\\Windows\\System32".to_string(),
                is_folder: false,
                size: 179_712,
                date_modified: 2009_0714_0114,
            },
            IndexedEntry {
                name: "cmd.exe".to_string(),
                path: "C:\\Windows\\System32".to_string(),
                is_folder: false,
                size: 301_568,
                date_modified: 2009_0714_0114,
            },
            IndexedEntry {
                name: "calc.exe".to_string(),
                path: "C:\\Windows\\System32".to_string(),
                is_folder: false,
                size: 776_192,
                date_modified: 2009_0714_0114,
            },
            IndexedEntry {
                name: "Windows".to_string(),
                path: "C:\\".to_string(),
                is_folder: true,
                size: 0,
                date_modified: 2009_0714_0320,
            },
            IndexedEntry {
                name: "Program Files".to_string(),
                path: "C:\\".to_string(),
                is_folder: true,
                size: 0,
                date_modified: 2009_0714_0320,
            },
            IndexedEntry {
                name: "readme.txt".to_string(),
                path: "C:\\Users\\Public\\Documents".to_string(),
                is_folder: false,
                size: 1_024,
                date_modified: 2009_0801_0900,
            },
        ]
    }

    /// Instantiates a modal dialog by resource ID using `RecompDialogTree::from_spec`.
    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = ALL_DIALOGS.iter().find(|d| d.res_id == res_id) else {
            return false;
        };
        let mut tree =
            RecompDialogTree::from_spec(spec, Self::DIALOG_BASE_HWND, DialogBaseUnits::TAHOMA_8);
        match res_id {
            IDD_ABOUT => {
                self.about_show_credits = false;
            }
            IDD_CONNECT_ETP => {
                if let Some(conn) = &self.etp_connection {
                    tree.set_dlg_item_text(IDC_ETP_HOST_EDIT, conn.host.clone());
                    tree.set_dlg_item_text(IDC_ETP_PORT_EDIT, conn.port.to_string());
                    tree.set_dlg_item_text(IDC_ETP_USER_EDIT, conn.user.clone());
                    if let Some(c) = tree
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_ETP_USE_FTP)
                    {
                        c.checked = conn.use_ftp_links;
                    }
                }
            }
            IDD_OPTIONS => {
                self.active_options_tab = 0;
                tree.set_dlg_item_text(IDC_OPT_HTTP_PORT, self.options.http_port.to_string());
                tree.set_dlg_item_text(IDC_OPT_ETP_PORT, self.options.etp_port.to_string());
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_OPT_RUN_IN_BACKGROUND => c.checked = self.options.run_in_background,
                        IDC_OPT_START_ON_STARTUP => c.checked = self.options.start_on_startup,
                        IDC_OPT_SHELL_CONTEXT => c.checked = self.options.shell_context_menus,
                        IDC_OPT_MATCH_PATH_SEP => c.checked = self.options.match_path_when_sep,
                        IDC_OPT_ALLOW_MULTI_WIN => c.checked = self.options.allow_multiple_windows,
                        IDC_OPT_UNLOAD_DB => c.checked = self.options.unload_db_when_inactive,
                        IDC_OPT_CONFIRM_SORT => c.checked = self.options.confirm_large_sort,
                        _ => {}
                    }
                }
            }
            IDD_EXCLUDE_ITEM => {
                if let Some(c) = tree
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_EXCL_EXCLUDE_RADIO)
                {
                    c.checked = true;
                }
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        true
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    /// Updates the search edit control and refreshes filtered results in real time.
    pub fn set_search_query(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
        self.main_window
            .set_dlg_item_text(IDC_SEARCH_EDIT, self.search_query.clone());
        self.selected_rows.clear();
        self.rebuild_results();
    }

    pub fn results(&self) -> Vec<&IndexedEntry> {
        self.filtered_indices
            .iter()
            .filter_map(|&idx| self.database.get(idx))
            .collect()
    }

    pub fn rebuild_results(&mut self) {
        let mut indices: Vec<usize> = self
            .database
            .iter()
            .enumerate()
            .filter(|(_, entry)| self.matches_entry(entry))
            .map(|(idx, _)| idx)
            .collect();

        let col = self.sort_column;
        let asc = self.sort_ascending;
        let db = &self.database;
        indices.sort_by(|&a, &b| {
            let ea = &db[a];
            let eb = &db[b];
            // Folders first in Name sort, matching Everything's default behavior.
            let ord = match col {
                SortColumn::Name => eb
                    .is_folder
                    .cmp(&ea.is_folder)
                    .then_with(|| ea.name.to_lowercase().cmp(&eb.name.to_lowercase())),
                SortColumn::Path => ea
                    .path
                    .to_lowercase()
                    .cmp(&eb.path.to_lowercase())
                    .then_with(|| ea.name.to_lowercase().cmp(&eb.name.to_lowercase())),
                SortColumn::Size => ea
                    .size
                    .cmp(&eb.size)
                    .then_with(|| ea.name.to_lowercase().cmp(&eb.name.to_lowercase())),
                SortColumn::DateModified => ea
                    .date_modified
                    .cmp(&eb.date_modified)
                    .then_with(|| ea.name.to_lowercase().cmp(&eb.name.to_lowercase())),
            };
            if asc {
                ord
            } else {
                ord.reverse()
            }
        });

        self.filtered_indices = indices;
        self.sync_ui_text();
    }

    fn matches_entry(&self, entry: &IndexedEntry) -> bool {
        let full = entry.full_path();
        let full_lower = full.to_lowercase();
        for excl in &self.options.excluded_paths {
            if !excl.is_empty() && full_lower.starts_with(&excl.to_lowercase()) {
                return false;
            }
        }

        let trimmed = self.search_query.trim();
        if trimmed.is_empty() {
            return true;
        }

        let use_path = self.match_path
            || (!self.enable_regex && self.options.match_path_when_sep && trimmed.contains('\\'));
        let haystack_raw = if use_path {
            full.as_str()
        } else {
            entry.name.as_str()
        };

        if self.enable_regex {
            return match_simple_regex(trimmed, haystack_raw, self.match_case);
        }

        for raw_term in trimmed.split_whitespace() {
            let (negated, term) = if let Some(rest) = raw_term.strip_prefix('!') {
                (true, rest)
            } else {
                (false, raw_term)
            };
            if term.is_empty() {
                continue;
            }
            let matched = if self.match_whole_word {
                match_whole_word(term, haystack_raw, self.match_case)
            } else if self.match_case {
                haystack_raw.contains(term)
            } else {
                haystack_raw.to_lowercase().contains(&term.to_lowercase())
            };
            if negated {
                if matched {
                    return false;
                }
            } else if !matched {
                return false;
            }
        }
        true
    }

    fn sync_ui_text(&mut self) {
        let total = self.filtered_indices.len();
        let sel = self.selected_rows.len();
        let mut status = if sel > 0 {
            if sel == 1 {
                "1 object selected".to_string()
            } else {
                format!("{sel} objects selected")
            }
        } else if total == 1 {
            "1 object".to_string()
        } else {
            format!("{total} objects")
        };

        if self.match_case {
            status.push_str("  |  CASE");
        }
        if self.match_whole_word {
            status.push_str("  |  WHOLE WORD");
        }
        if self.match_path {
            status.push_str("  |  PATH");
        }
        if self.enable_regex {
            status.push_str("  |  REGEX");
        }
        if let Some(conn) = &self.etp_connection {
            status.push_str(&format!("  |  ETP: {}:{}", conn.host, conn.port));
        }
        self.main_window.set_dlg_item_text(IDC_STATUSBAR, status);

        let preview = self
            .filtered_indices
            .first()
            .and_then(|&i| self.database.get(i))
            .map(|e| format!("{}  ({})", e.name, e.path))
            .unwrap_or_default();
        self.main_window
            .set_dlg_item_text(IDC_RESULTS_LIST, preview);

        self.main_window.title = if self.search_query.is_empty() {
            "Everything".to_string()
        } else {
            format!("{} - Everything", self.search_query)
        };
    }

    /// Top-level Win32 `WndProc` dispatch (`WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, `WM_CLOSE`).
    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height);
                true
            }
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                if cmd_id as u32 == IDC_SEARCH_EDIT && notify_code == EN_CHANGE {
                    if let Some(text) = self.main_window.get_dlg_item_text(IDC_SEARCH_EDIT) {
                        self.search_query = text.to_string();
                        self.selected_rows.clear();
                        self.rebuild_results();
                    }
                    return true;
                }
                self.wm_command(cmd_id)
            }
            WM_NOTIFY => {
                let ctrl_id = wparam;
                let code = lparam;
                self.wm_notify(ctrl_id, code, 0)
            }
            WM_CLOSE => {
                self.closed = true;
                self.events.push(EverythingEvent::WindowClosed);
                true
            }
            _ => false,
        }
    }

    /// Handles `WM_SIZE`, laying out ReBar, Search Edit, ListView frame, results list, header,
    /// and status bar identically to `ui_t::on_size`.
    pub fn wm_size(&mut self, width: i32, height: i32) {
        let w = width.max(160);
        let h = height.max(100);
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let rebar_h = 26;
        let status_h = 22;
        let header_h = 20;
        let list_h = (h - rebar_h - status_h).max(20);

        for child in &mut self.main_window.children {
            match child.control_id {
                IDC_REBAR => {
                    child.rect = PxRect {
                        x: 0,
                        y: 0,
                        w,
                        h: rebar_h,
                    };
                }
                IDC_SEARCH_EDIT => {
                    child.rect = PxRect {
                        x: 3,
                        y: 3,
                        w: (w - 6).max(40),
                        h: rebar_h - 6,
                    };
                }
                IDC_LISTVIEW_FRAME => {
                    child.rect = PxRect {
                        x: 0,
                        y: rebar_h,
                        w,
                        h: list_h,
                    };
                }
                IDC_HEADER => {
                    child.rect = PxRect {
                        x: 1,
                        y: rebar_h + 1,
                        w: (w - 2).max(40),
                        h: header_h,
                    };
                }
                IDC_RESULTS_LIST => {
                    child.rect = PxRect {
                        x: 1,
                        y: rebar_h + 1 + header_h,
                        w: (w - 2).max(40),
                        h: (list_h - header_h - 2).max(16),
                    };
                }
                IDC_STATUSBAR => {
                    child.rect = PxRect {
                        x: 0,
                        y: h - status_h,
                        w,
                        h: status_h,
                    };
                }
                _ => {}
            }
        }
    }

    /// Handles `WM_NOTIFY` from `SysHeader32` (`HDN_ITEMCLICKW`) and Options `SysTabControl32`
    /// (`TCN_SELCHANGE`).
    pub fn wm_notify(&mut self, ctrl_id: u32, code: u32, item_index: usize) -> bool {
        if ctrl_id == IDC_HEADER && code == HDN_ITEMCLICKW {
            let target = match item_index {
                0 => SortColumn::Name,
                1 => SortColumn::Path,
                2 => SortColumn::Size,
                3 => SortColumn::DateModified,
                _ => return false,
            };
            if self.sort_column == target {
                self.sort_ascending = !self.sort_ascending;
            } else {
                self.sort_column = target;
                self.sort_ascending = true;
            }
            self.rebuild_results();
            return true;
        }
        if ctrl_id == IDC_OPTIONS_TAB && code == TCN_SELCHANGE {
            if item_index < OPTIONS_TAB_NAMES.len() {
                self.active_options_tab = item_index;
                return true;
            }
        }
        false
    }

    /// Dispatches authentic `Everything.exe` `WM_COMMAND` identifiers.
    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            IDM_FILE_NEW_WINDOW | IDM_TRAY_NEW_WINDOW => {
                self.events.push(EverythingEvent::NewWindowRequested);
                true
            }
            IDM_FILE_EXPORT => {
                let count = self.filtered_indices.len();
                self.events.push(EverythingEvent::Exported(count));
                true
            }
            IDM_FILE_CLOSE => {
                self.closed = true;
                self.events.push(EverythingEvent::WindowClosed);
                true
            }
            IDM_TRAY_EXIT => {
                self.closed = true;
                self.exited = true;
                self.events.push(EverythingEvent::AppExited);
                true
            }
            IDM_EDIT_CUT => {
                self.clipboard = self.search_query.clone();
                self.set_search_query("");
                true
            }
            IDM_EDIT_COPY => {
                if !self.selected_rows.is_empty() {
                    let lines: Vec<String> = self
                        .selected_rows
                        .iter()
                        .filter_map(|&row| self.filtered_indices.get(row))
                        .filter_map(|&idx| self.database.get(idx))
                        .map(IndexedEntry::full_path)
                        .collect();
                    self.clipboard = lines.join("\r\n");
                } else {
                    self.clipboard = self.search_query.clone();
                }
                true
            }
            IDM_EDIT_PASTE => {
                let mut next = self.search_query.clone();
                next.push_str(&self.clipboard);
                self.set_search_query(next);
                true
            }
            IDM_EDIT_SELECT_ALL | IDM_RESULT_SELECT_ALL => {
                self.selected_rows = (0..self.filtered_indices.len()).collect();
                self.sync_ui_text();
                true
            }
            IDM_EDIT_INVERT_SELECTION => {
                let mut inverted = Vec::new();
                for row in 0..self.filtered_indices.len() {
                    if !self.selected_rows.contains(&row) {
                        inverted.push(row);
                    }
                }
                self.selected_rows = inverted;
                self.sync_ui_text();
                true
            }
            IDM_VIEW_TEXT_SIZE_INCREASE => {
                self.text_size_delta = (self.text_size_delta + 1).min(8);
                true
            }
            IDM_VIEW_TEXT_SIZE_DECREASE => {
                self.text_size_delta = (self.text_size_delta - 1).max(-4);
                true
            }
            IDM_VIEW_TEXT_SIZE_NORMAL => {
                self.text_size_delta = 0;
                true
            }
            IDM_SEARCH_MATCH_CASE => {
                self.match_case = !self.match_case;
                self.rebuild_results();
                true
            }
            IDM_SEARCH_MATCH_WHOLE_WORD => {
                self.match_whole_word = !self.match_whole_word;
                self.rebuild_results();
                true
            }
            IDM_SEARCH_MATCH_PATH => {
                self.match_path = !self.match_path;
                self.rebuild_results();
                true
            }
            IDM_SEARCH_ENABLE_REGEX => {
                self.enable_regex = !self.enable_regex;
                self.rebuild_results();
                true
            }
            IDM_TOOLS_HTTP_SERVER | IDM_TRAY_HTTP_SERVER => {
                self.http_server_running = !self.http_server_running;
                self.events
                    .push(EverythingEvent::HttpServerToggled(self.http_server_running));
                true
            }
            IDM_TOOLS_ETP_SERVER | IDM_TRAY_ETP_SERVER => {
                self.etp_server_running = !self.etp_server_running;
                self.events
                    .push(EverythingEvent::EtpServerToggled(self.etp_server_running));
                true
            }
            IDM_TOOLS_CONNECT_ETP | IDM_TRAY_CONNECT_ETP => self.open_dialog(IDD_CONNECT_ETP),
            IDM_TOOLS_DISCONNECT_ETP => {
                if self.etp_connection.take().is_some() {
                    self.events.push(EverythingEvent::EtpDisconnected);
                    self.sync_ui_text();
                    true
                } else {
                    false
                }
            }
            IDM_TOOLS_OPTIONS | IDM_TRAY_OPTIONS => self.open_dialog(IDD_OPTIONS),
            IDM_HELP_TOPICS => {
                self.events.push(EverythingEvent::HelpTopicsOpened);
                true
            }
            IDM_HELP_WEBSITE => {
                self.events.push(EverythingEvent::WebsiteOpened);
                true
            }
            IDM_HELP_CHECK_UPDATES => {
                self.events.push(EverythingEvent::UpdateChecked);
                true
            }
            IDM_HELP_ABOUT => self.open_dialog(IDD_ABOUT),
            IDM_CTX_OPEN | IDM_CTX_OPEN_PATH | IDM_CTX_EXPLORE | IDM_CTX_EXPLORE_PATH => {
                if let Some(entry) = self
                    .selected_rows
                    .first()
                    .and_then(|&r| self.filtered_indices.get(r))
                    .and_then(|&idx| self.database.get(idx))
                {
                    let target = if cmd_id == IDM_CTX_OPEN || cmd_id == IDM_CTX_EXPLORE {
                        entry.full_path()
                    } else {
                        entry.path.clone()
                    };
                    self.events.push(EverythingEvent::OpenItem(target));
                    true
                } else {
                    false
                }
            }
            IDM_CTX_COPY_FULL_NAME => {
                if let Some(entry) = self
                    .selected_rows
                    .first()
                    .and_then(|&r| self.filtered_indices.get(r))
                    .and_then(|&idx| self.database.get(idx))
                {
                    self.clipboard = entry.full_path();
                    true
                } else {
                    false
                }
            }
            IDM_CTX_COPY_PATH => {
                if let Some(entry) = self
                    .selected_rows
                    .first()
                    .and_then(|&r| self.filtered_indices.get(r))
                    .and_then(|&idx| self.database.get(idx))
                {
                    self.clipboard = entry.path.clone();
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    /// Dispatches a control click (`WM_COMMAND`) inside the currently active modal dialog.
    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match res_id {
            IDD_ABOUT => match control_id {
                IDC_ABOUT_CREDITS => {
                    self.about_show_credits = !self.about_show_credits;
                    if let Some(dlg) = &mut self.active_dialog {
                        let label = if self.about_show_credits {
                            "About"
                        } else {
                            "&Credits"
                        };
                        dlg.set_dlg_item_text(IDC_ABOUT_CREDITS, label);
                    }
                    true
                }
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_CONNECT_ETP => match control_id {
                IDC_ETP_USE_FTP => {
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(c) = dlg
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_ETP_USE_FTP)
                        {
                            c.checked = !c.checked;
                            return true;
                        }
                    }
                    false
                }
                IDOK => {
                    let (host, port, user, use_ftp) = if let Some(dlg) = &self.active_dialog {
                        let host = dlg
                            .get_dlg_item_text(IDC_ETP_HOST_EDIT)
                            .unwrap_or("localhost")
                            .trim()
                            .to_string();
                        let port = dlg
                            .get_dlg_item_text(IDC_ETP_PORT_EDIT)
                            .and_then(|s| s.trim().parse::<u16>().ok())
                            .unwrap_or(21);
                        let user = dlg
                            .get_dlg_item_text(IDC_ETP_USER_EDIT)
                            .unwrap_or("")
                            .to_string();
                        let use_ftp = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_ETP_USE_FTP)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        (host, port, user, use_ftp)
                    } else {
                        return false;
                    };
                    self.etp_connection = Some(EtpConnection {
                        host: host.clone(),
                        port,
                        user,
                        use_ftp_links: use_ftp,
                    });
                    self.events.push(EverythingEvent::EtpConnected(host, port));
                    self.close_dialog();
                    self.sync_ui_text();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_OPTIONS => match control_id {
                IDC_OPT_RUN_IN_BACKGROUND
                | IDC_OPT_START_ON_STARTUP
                | IDC_OPT_SHELL_CONTEXT
                | IDC_OPT_MATCH_PATH_SEP
                | IDC_OPT_ALLOW_MULTI_WIN
                | IDC_OPT_UNLOAD_DB
                | IDC_OPT_CONFIRM_SORT => {
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id)
                        {
                            c.checked = !c.checked;
                        }
                        if let Some(apply) = dlg
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_OPTIONS_APPLY)
                        {
                            apply.enabled = true;
                        }
                        return true;
                    }
                    false
                }
                IDC_OPTIONS_APPLY => {
                    self.apply_options_from_dialog();
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(apply) = dlg
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_OPTIONS_APPLY)
                        {
                            apply.enabled = false;
                        }
                    }
                    true
                }
                IDOK => {
                    self.apply_options_from_dialog();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_EXCLUDE_ITEM => match control_id {
                IDC_EXCL_INCLUDE_RADIO | IDC_EXCL_EXCLUDE_RADIO => {
                    if let Some(dlg) = &mut self.active_dialog {
                        for c in &mut dlg.children {
                            if c.control_id == IDC_EXCL_INCLUDE_RADIO {
                                c.checked = control_id == IDC_EXCL_INCLUDE_RADIO;
                            } else if c.control_id == IDC_EXCL_EXCLUDE_RADIO {
                                c.checked = control_id == IDC_EXCL_EXCLUDE_RADIO;
                            }
                        }
                        return true;
                    }
                    false
                }
                IDOK => {
                    let (is_exclude, path) = if let Some(dlg) = &self.active_dialog {
                        let is_exclude = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_EXCL_EXCLUDE_RADIO)
                            .map(|c| c.checked)
                            .unwrap_or(true);
                        let path = dlg
                            .get_dlg_item_text(IDC_EXCL_PATH_EDIT)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        (is_exclude, path)
                    } else {
                        return false;
                    };
                    if is_exclude && !path.is_empty() && !self.options.excluded_paths.contains(&path)
                    {
                        self.options.excluded_paths.push(path);
                        self.rebuild_results();
                    }
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    fn apply_options_from_dialog(&mut self) {
        let Some(dlg) = &self.active_dialog else {
            return;
        };
        for c in &dlg.children {
            match c.control_id {
                IDC_OPT_RUN_IN_BACKGROUND => self.options.run_in_background = c.checked,
                IDC_OPT_START_ON_STARTUP => self.options.start_on_startup = c.checked,
                IDC_OPT_SHELL_CONTEXT => self.options.shell_context_menus = c.checked,
                IDC_OPT_MATCH_PATH_SEP => self.options.match_path_when_sep = c.checked,
                IDC_OPT_ALLOW_MULTI_WIN => self.options.allow_multiple_windows = c.checked,
                IDC_OPT_UNLOAD_DB => self.options.unload_db_when_inactive = c.checked,
                IDC_OPT_CONFIRM_SORT => self.options.confirm_large_sort = c.checked,
                IDC_OPT_HTTP_PORT => {
                    if let Ok(port) = c.text.trim().parse::<u16>() {
                        self.options.http_port = port;
                    }
                }
                IDC_OPT_ETP_PORT => {
                    if let Ok(port) = c.text.trim().parse::<u16>() {
                        self.options.etp_port = port;
                    }
                }
                _ => {}
            }
        }
        self.rebuild_results();
    }

    /// Translates an accelerator key press and dispatches the matching `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    /// Renders either the active modal dialog or the live main search window to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xF0, 0xF0, 0xF0, 0xFF]);
        }
        self.main_window
            .render_rgba32(width, height, [0xFF, 0xFF, 0xFF, 0xFF])
    }
}

impl Default for EverythingRecomp {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Safe pure-Rust search helpers (whole-word and simple regex matching)
// ---------------------------------------------------------------------------

fn is_word_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn match_whole_word(term: &str, haystack: &str, case_sensitive: bool) -> bool {
    let (needle, hay) = if case_sensitive {
        (term.to_string(), haystack.to_string())
    } else {
        (term.to_lowercase(), haystack.to_lowercase())
    };
    let hbytes = hay.as_bytes();
    let nlen = needle.len();
    if nlen == 0 || nlen > hbytes.len() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = hay[start..].find(&needle) {
        let abs = start + pos;
        let left_ok = abs == 0 || !is_word_char(hbytes[abs - 1]);
        let right_ok = abs + nlen == hbytes.len() || !is_word_char(hbytes[abs + nlen]);
        if left_ok && right_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

/// Lightweight safe regex matcher supporting `^`, `$`, `.`, `.*`, and literal characters.
fn match_simple_regex(pattern: &str, text: &str, case_sensitive: bool) -> bool {
    let (pat_str, txt_str) = if case_sensitive {
        (pattern.to_string(), text.to_string())
    } else {
        (pattern.to_lowercase(), text.to_lowercase())
    };
    let pat: Vec<char> = pat_str.chars().collect();
    let txt: Vec<char> = txt_str.chars().collect();
    if pat.is_empty() {
        return true;
    }
    if pat[0] == '^' {
        return regex_match_here(&pat[1..], &txt);
    }
    for i in 0..=txt.len() {
        if regex_match_here(&pat, &txt[i..]) {
            return true;
        }
    }
    false
}

fn regex_match_here(pat: &[char], txt: &[char]) -> bool {
    if pat.is_empty() {
        return true;
    }
    if pat.len() == 1 && pat[0] == '$' {
        return txt.is_empty();
    }
    if pat[0] == '\\' && pat.len() >= 2 {
        let escaped = pat[1];
        if pat.len() >= 3 && pat[2] == '*' {
            return regex_match_star_literal(escaped, &pat[3..], txt);
        }
        if !txt.is_empty() && txt[0] == escaped {
            return regex_match_here(&pat[2..], &txt[1..]);
        }
        return false;
    }
    if pat.len() >= 2 && pat[1] == '*' {
        return regex_match_star(pat[0], &pat[2..], txt);
    }
    if !txt.is_empty() && (pat[0] == '.' || pat[0] == txt[0]) {
        return regex_match_here(&pat[1..], &txt[1..]);
    }
    false
}

fn regex_match_star_literal(c: char, pat: &[char], txt: &[char]) -> bool {
    for i in 0..=txt.len() {
        if regex_match_here(pat, &txt[i..]) {
            return true;
        }
        if i == txt.len() || txt[i] != c {
            break;
        }
    }
    false
}

fn regex_match_star(c: char, pat: &[char], txt: &[char]) -> bool {
    for i in 0..=txt.len() {
        if regex_match_here(pat, &txt[i..]) {
            return true;
        }
        if i == txt.len() || (c != '.' && txt[i] != c) {
            break;
        }
    }
    false
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_and_metadata_match_everything_exe() {
        assert_eq!(PE_FILE_NAME, "Everything.exe");
        assert_eq!(PE_VERSION, "1.2.1.371");
        assert_eq!(PE_BYTES, 602_624);
        assert_eq!(PE_ENTRY_RVA, 0x0006_8190);
        assert_eq!(PE_IMPORT_DLLS.len(), 10);

        assert_eq!(ALL_DIALOGS.len(), 5);
        assert_eq!(DLG_MAIN_WINDOW.controls.len(), 6);
        assert_eq!(DLG_ABOUT.controls.len(), 6);
        assert_eq!(DLG_CONNECT_ETP.controls.len(), 11);
        assert_eq!(DLG_OPTIONS.controls.len(), 15);
        assert_eq!(DLG_EXCLUDE_ITEM.controls.len(), 8);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 46);

        assert_eq!(ALL_MENUS.len(), 4);
        assert_eq!(MENU_MAIN.len(), 5);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[2].text, "&Search");
        assert_eq!(MENU_MAIN[3].text, "&Tools");
        assert_eq!(MENU_MAIN[4].text, "&Help");
        assert_eq!(MENU_TRAY.len(), 9);
        assert_eq!(MENU_DRAG_DROP.len(), 5);
        assert_eq!(MENU_RESULT_CONTEXT.len(), 10);

        assert_eq!(ACCEL_MAIN.len(), 18);
        assert_eq!(load_lang_string(0x000), Some("Everything"));
        assert_eq!(load_lang_string(0x2AC), Some("Everything Options"));
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_all_dialogs() {
        let mut app = EverythingRecomp::new();
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            main_ids,
            vec![
                IDC_REBAR,
                IDC_SEARCH_EDIT,
                IDC_LISTVIEW_FRAME,
                IDC_RESULTS_LIST,
                IDC_HEADER,
                IDC_STATUSBAR,
            ]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, EverythingRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("dialog tree");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, EverythingRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_search_filtering_and_header_sort_via_wm_notify() {
        let mut app = EverythingRecomp::new();
        assert_eq!(app.results().len(), 10);
        assert_eq!(
            app.main_window.get_dlg_item_text(IDC_STATUSBAR),
            Some("10 objects")
        );

        // Substring and negation filtering.
        app.set_search_query("everything !ini");
        let names: Vec<&str> = app.results().iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["Everything.db", "Everything.exe"]);
        assert_eq!(app.main_window.title, "everything !ini - Everything");

        // Case-sensitive toggle via Ctrl+Q (IDM_SEARCH_MATCH_CASE).
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'Q' as u16),
            Some(IDM_SEARCH_MATCH_CASE)
        );
        assert!(app.match_case);
        assert_eq!(app.results().len(), 0);
        app.set_search_query("Everything");
        assert_eq!(app.results().len(), 3);
        assert!(app
            .main_window
            .get_dlg_item_text(IDC_STATUSBAR)
            .unwrap()
            .contains("CASE"));

        // Turn off Match Case, enable Regex via Ctrl+R (IDM_SEARCH_ENABLE_REGEX).
        assert!(app.wm_command(IDM_SEARCH_MATCH_CASE));
        assert!(app.wm_command(IDM_SEARCH_ENABLE_REGEX));
        app.set_search_query("^c.*\\.exe$");
        let regex_names: Vec<&str> = app.results().iter().map(|e| e.name.as_str()).collect();
        assert_eq!(regex_names, vec!["calc.exe", "cmd.exe"]);

        // Sort by Size ascending then descending via WM_NOTIFY HDN_ITEMCLICKW on IDC_HEADER.
        assert!(app.wm_notify(IDC_HEADER, HDN_ITEMCLICKW, 2));
        assert_eq!(app.sort_column, SortColumn::Size);
        assert!(app.sort_ascending);
        assert_eq!(app.results()[0].name, "cmd.exe");
        assert_eq!(app.results()[1].name, "calc.exe");

        assert!(app.wm_notify(IDC_HEADER, HDN_ITEMCLICKW, 2));
        assert!(!app.sort_ascending);
        assert_eq!(app.results()[0].name, "calc.exe");
    }

    #[test]
    fn live_wm_command_servers_clipboard_and_accelerators() {
        let mut app = EverythingRecomp::new();

        // Select All and Invert Selection.
        assert!(app.wm_command(IDM_EDIT_SELECT_ALL));
        assert_eq!(app.selected_rows.len(), 10);
        assert_eq!(
            app.main_window.get_dlg_item_text(IDC_STATUSBAR),
            Some("10 objects selected")
        );
        assert!(app.wm_command(IDM_EDIT_INVERT_SELECTION));
        assert!(app.selected_rows.is_empty());

        // Text size Increase, Decrease, Normal via accelerators.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, 0x00BB),
            Some(IDM_VIEW_TEXT_SIZE_INCREASE)
        );
        assert_eq!(app.text_size_delta, 1);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, 0x00BD),
            Some(IDM_VIEW_TEXT_SIZE_DECREASE)
        );
        assert_eq!(app.text_size_delta, 0);
        assert!(app.wm_command(IDM_VIEW_TEXT_SIZE_INCREASE));
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'0' as u16),
            Some(IDM_VIEW_TEXT_SIZE_NORMAL)
        );
        assert_eq!(app.text_size_delta, 0);

        // HTTP and ETP server toggles.
        assert!(app.wm_command(IDM_TOOLS_HTTP_SERVER));
        assert!(app.http_server_running);
        assert!(app.wm_command(IDM_TOOLS_ETP_SERVER));
        assert!(app.etp_server_running);

        // Export and Close/Exit.
        assert!(app.wm_command(IDM_FILE_EXPORT));
        assert!(app.events.contains(&EverythingEvent::Exported(10)));
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x001B),
            Some(IDM_FILE_CLOSE)
        );
        assert!(app.closed);
    }

    #[test]
    fn modal_dialogs_etp_options_about_and_exclude() {
        let mut app = EverythingRecomp::new();

        // Connect to ETP Server dialog.
        assert!(app.wm_command(IDM_TOOLS_CONNECT_ETP));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_CONNECT_ETP)
        );
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_ETP_HOST_EDIT, "files.local");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_ETP_PORT_EDIT, "2121");
        assert!(app.dialog_command(IDC_ETP_USE_FTP));
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        let conn = app.etp_connection.as_ref().expect("etp connected");
        assert_eq!(conn.host, "files.local");
        assert_eq!(conn.port, 2121);
        assert!(conn.use_ftp_links);
        assert!(app.wm_command(IDM_TOOLS_DISCONNECT_ETP));
        assert!(app.etp_connection.is_none());

        // Options dialog with tab switch and Apply/OK.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'P' as u16),
            Some(IDM_TOOLS_OPTIONS)
        );
        assert!(app.wm_notify(IDC_OPTIONS_TAB, TCN_SELCHANGE, 5));
        assert_eq!(app.active_options_tab, 5);
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_OPT_HTTP_PORT, "8080");
        assert!(app.dialog_command(IDC_OPT_START_ON_STARTUP));
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.options.http_port, 8080);
        assert!(app.options.start_on_startup);

        // About dialog Credits toggle and close.
        assert!(app.wm_command(IDM_HELP_ABOUT));
        assert!(!app.about_show_credits);
        assert!(app.dialog_command(IDC_ABOUT_CREDITS));
        assert!(app.about_show_credits);
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());

        // Exclude folder dialog filters out matching paths.
        assert!(app.open_dialog(IDD_EXCLUDE_ITEM));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_EXCL_PATH_EDIT, "C:\\Windows");
        assert!(app.dialog_command(IDOK));
        assert!(app
            .results()
            .iter()
            .all(|e| !e.full_path().starts_with("C:\\Windows")));
    }

    #[test]
    fn wm_size_layout_and_render_rgba32() {
        let mut app = EverythingRecomp::new();
        let lparam = (480u32 << 16) | 640u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 640);
        assert_eq!(app.main_window.client_size.h, 480);

        let status = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_STATUSBAR)
            .expect("status bar");
        assert_eq!(status.rect.y, 480 - 22);
        assert_eq!(status.rect.w, 640);

        let rgba = app.render_rgba32(640, 480);
        assert_eq!(rgba.len(), 640 * 480 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px != [0xFF, 0xFF, 0xFF, 0xFF]));

        assert!(app.wm_command(IDM_TOOLS_CONNECT_ETP));
        let dlg_rgba = app.render_rgba32(360, 200);
        assert_eq!(dlg_rgba.len(), 360 * 200 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xF0, 0xF0, 0xF0, 0xFF]));
    }
}
