//! Reassembled Foxit Reader (`Foxit Reader.exe`, 6827264 bytes, x86, entry RVA `0xB2581`).
//!
//! All 57 `RT_DIALOG` templates (499 total `DLGITEMTEMPLATE` controls),
//! all 22 `RT_MENU` resource trees (784 total menu items),
//! and the `RT_ACCELERATOR` table (`140`, 55 entries) are embedded verbatim
//! from the authentic Windows 7 bundle `Foxit Reader.exe` `.rsrc` section.
//!
//! The `FoxitReaderRecomp` state machine instantiates every dialog through
//! `crate::recomp::RecompDialogTree::from_spec` in exact PE `DLGTEMPLATE` HWND order,
//! dispatches `WM_COMMAND`, `WM_NOTIFY`, and `WM_SIZE`, translates accelerators, and
//! renders the live PDF reader workspace and active modal dialogs via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "Foxit Reader.exe";
pub const PE_IMAGE_BYTES: usize = 6827264;
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_ENTRY_RVA: u32 = 0x000B_2581;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;
pub const PE_SIZE_OF_IMAGE: u32 = 0x006A_4000;
pub const WINDOW_CLASS_NAME: &str = "classFoxitReader";

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "comdlg32.dll",
    "WINSPOOL.DRV",
    "ADVAPI32.dll",
    "SHELL32.dll",
    "COMCTL32.dll",
    "oledlg.dll",
    "ole32.dll",
    "OLEPRO32.DLL",
    "OLEAUT32.dll",
    "urlmon.dll",
    "WININET.dll",
    "SHLWAPI.dll",
    "RPCRT4.dll",
    "VERSION.dll",
    "IMM32.dll",
    "AVIFIL32.dll",
    "MSVFW32.dll",
    "MSIMG32.dll",
    "ODBC32.dll",
];

// Authentic Foxit Reader.exe WM_COMMAND identifiers (from MENU 128 and ACCEL 140).
pub const ID_FILE_OPEN: u32 = 57601;
pub const ID_FILE_CONVERT_TO_PDF: u32 = 33111;
pub const ID_FILE_CLOSE: u32 = 57602;
pub const ID_FILE_SAVE: u32 = 57603;
pub const ID_FILE_SAVE_AS: u32 = 32932;
pub const ID_FILE_EMAIL: u32 = 33055;
pub const ID_FILE_PRINT: u32 = 57607;
pub const ID_FILE_PRINT_SETUP: u32 = 57606;
pub const ID_FILE_MRU_FIRST: u32 = 57616;
pub const ID_FILE_PROPERTIES: u32 = 32776;
pub const ID_APP_EXIT: u32 = 57665;

pub const ID_EDIT_MODIFY_CONTENT: u32 = 33112;
pub const ID_EDIT_COPY: u32 = 57634;
pub const ID_EDIT_CUT: u32 = 57635;
pub const ID_EDIT_FIND: u32 = 57636;
pub const ID_EDIT_PASTE: u32 = 57637;
pub const ID_EDIT_SELECT_ALL: u32 = 57642;
pub const ID_EDIT_UNDO: u32 = 57643;
pub const ID_EDIT_FIND_NEXT: u32 = 32903;
pub const ID_EDIT_SEARCH: u32 = 33170;
pub const ID_EDIT_PREFERENCES: u32 = 32985;

pub const ID_VIEW_FULLSCREEN: u32 = 32783;
pub const ID_VIEW_ZOOM_IN: u32 = 32787;
pub const ID_VIEW_ZOOM_OUT: u32 = 32788;
pub const ID_VIEW_ZOOM_TO: u32 = 32789;
pub const ID_VIEW_ACTUAL_SIZE: u32 = 32790;
pub const ID_VIEW_FIT_PAGE: u32 = 32791;
pub const ID_VIEW_FIT_WIDTH: u32 = 32792;
pub const ID_VIEW_SINGLE_PAGE: u32 = 32925;
pub const ID_VIEW_CONTINUOUS: u32 = 32926;
pub const ID_VIEW_FACING: u32 = 32938;
pub const ID_VIEW_CONTINUOUS_FACING: u32 = 32939;
pub const ID_VIEW_COVER_PAGE: u32 = 33172;
pub const ID_VIEW_ROTATE_CW: u32 = 32935;
pub const ID_VIEW_ROTATE_CCW: u32 = 32941;
pub const ID_VIEW_REVERSE: u32 = 32942;
pub const ID_VIEW_RULERS: u32 = 33167;
pub const ID_VIEW_GUIDES: u32 = 33168;
pub const ID_VIEW_ADVERTISEMENT: u32 = 32930;
pub const ID_VIEW_HIDE_MSG_BAR: u32 = 33134;
pub const ID_VIEW_TOOLBAR_FILE: u32 = 33043;
pub const ID_VIEW_TOOLBAR_NAV: u32 = 33044;
pub const ID_VIEW_TOOLBAR_ROTATE: u32 = 33045;
pub const ID_VIEW_TOOLBAR_ZOOM: u32 = 33046;
pub const ID_VIEW_TOOLBAR_BASIC: u32 = 33042;
pub const ID_VIEW_TOOLBAR_TEXT: u32 = 33065;
pub const ID_VIEW_TOOLBAR_DEFAULT: u32 = 33048;
pub const ID_VIEW_TOOLBAR_HIDE: u32 = 33053;
pub const ID_VIEW_NAV_PANELS: u32 = 33179;
pub const ID_VIEW_DOCK_PANELS: u32 = 33181;
pub const ID_VIEW_MENUBAR: u32 = 32898;
pub const ID_VIEW_STATUSBAR: u32 = 59393;
pub const ID_VIEW_AUTOSCROLL: u32 = 33171;

pub const ID_DOC_FIRST_PAGE: u32 = 32777;
pub const ID_DOC_PREV_PAGE: u32 = 32778;
pub const ID_DOC_NEXT_PAGE: u32 = 32779;
pub const ID_DOC_LAST_PAGE: u32 = 32780;
pub const ID_DOC_PREV_VIEW: u32 = 33097;
pub const ID_DOC_NEXT_VIEW: u32 = 33098;
pub const ID_DOC_GOTO_PAGE: u32 = 32781;

pub const ID_TOOL_HAND: u32 = 32784;
pub const ID_TOOL_ZOOM_OUT: u32 = 32785;
pub const ID_TOOL_ZOOM_IN: u32 = 32786;
pub const ID_TOOL_TEXT_VIEWER: u32 = 32793;
pub const ID_TOOL_SELECT_TEXT: u32 = 32977;
pub const ID_TOOL_SNAPSHOT: u32 = 32987;

pub const ID_ADV_DOC_JS: u32 = 33117;
pub const ID_ADV_JS_CONSOLE: u32 = 33118;
pub const ID_ADV_CALC_ORDER: u32 = 33122;

pub const ID_WINDOW_NEW: u32 = 57648;
pub const ID_WINDOW_ARRANGE: u32 = 57649;
pub const ID_WINDOW_CASCADE: u32 = 57650;
pub const ID_WINDOW_TILE: u32 = 57651;
pub const ID_WINDOW_CLOSE: u32 = 33169;
pub const ID_WINDOW_CLOSE_ALL: u32 = 32795;

pub const ID_HELP_DEFAULT_READER: u32 = 32969;
pub const ID_HELP_CHECK_UPDATES: u32 = 33116;
pub const ID_HELP_INSTALL_UPDATES: u32 = 33136;
pub const ID_APP_ABOUT: u32 = 57664;

// Authentic dialog resource IDs.
pub const IDD_ABOUT_SPLASH: u32 = 100;
pub const IDD_PASSWORD: u32 = 130;
pub const IDD_GOTO_PAGE: u32 = 157;
pub const IDD_ZOOM_TO: u32 = 158;
pub const IDD_TEXT_COLORS: u32 = 165;
pub const IDD_DEFAULT_READER: u32 = 252;
pub const IDD_FIND_TEXT: u32 = 274;
pub const IDD_PREFERENCES: u32 = 275;
pub const IDD_PRINT: u32 = 530;
pub const IDD_TEXT_SETTINGS: u32 = 672;
pub const IDD_PDF_FONT: u32 = 673;
pub const IDD_UPDATE_MANAGER: u32 = 793;
pub const IDD_UPDATES: u32 = 796;
pub const IDD_JS_FUNCTIONS: u32 = 813;
pub const IDD_JS_EDITOR: u32 = 814;
pub const IDD_CALC_ORDER: u32 = 815;
pub const IDD_DOC_PROPERTIES: u32 = 875;
pub const IDD_MORE_TOOLS: u32 = 878;
pub const IDD_ALL_DOCUMENTS: u32 = 889;
pub const IDD_UPDATER_PREFS: u32 = 897;

// Standard and dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_PASSWORD_EDIT: u32 = 1000;
pub const IDC_GOTO_PAGE_EDIT: u32 = 1007;
pub const IDC_GOTO_TOTAL_STATIC: u32 = 1008;
pub const IDC_ZOOM_COMBO: u32 = 1009;
pub const IDC_DEFAULT_CHECK_STARTUP: u32 = 1064;
pub const IDC_FIND_WHOLE_WORD: u32 = 1067;
pub const IDC_FIND_MATCH_CASE: u32 = 1068;
pub const IDC_FIND_UP: u32 = 1069;
pub const IDC_FIND_DOWN: u32 = 1070;
pub const IDC_FIND_COMBO: u32 = 1071;
pub const IDC_PREFS_LIST: u32 = 1073;
pub const IDC_PRINT_TO_FILE: u32 = 1122;
pub const IDC_PRINT_ALL: u32 = 1123;
pub const IDC_PRINT_CURRENT_VIEW: u32 = 1127;
pub const IDC_PRINT_CURRENT_PAGE: u32 = 1130;
pub const IDC_PRINT_AUTO_ROTATE: u32 = 1133;
pub const IDC_PRINT_COPIES: u32 = 1147;
pub const IDC_PRINT_AUTO_CENTER: u32 = 1151;
pub const IDC_FIND_NEXT_BTN: u32 = 1153;
pub const IDC_PRINT_REVERSE: u32 = 1226;
pub const IDC_PRINT_COLLATE: u32 = 1229;
pub const IDC_DOC_PROPS_TAB: u32 = 1369;
pub const IDC_UPDATER_AUTO: u32 = 1376;
pub const IDC_UPDATER_WEEK: u32 = 1405;
pub const IDC_UPDATER_MONTH: u32 = 1406;

// Win32 WM_NOTIFY codes.
pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9;
pub const TBN_DROPDOWN: u32 = 0xFFFF_FD3A;
pub const LBN_SELCHANGE: u32 = 1;

pub const DLG_100_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1243,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 47,
        cx: 259,
        cy: 84,
    },
    RecompControlSpec {
        id: 1053,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 144,
        cx: 201,
        cy: 8,
    },
    RecompControlSpec {
        id: 1321,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 151,
        cx: 268,
        cy: 8,
    },
    RecompControlSpec {
        id: 1057,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 162,
        cx: 114,
        cy: 8,
    },
    RecompControlSpec {
        id: 1054,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 170,
        cx: 201,
        cy: 8,
    },
    RecompControlSpec {
        id: 1052,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 136,
        cx: 201,
        cy: 8,
    },
];

pub const DLG_100: RecompDialogSpec = RecompDialogSpec {
    res_id: 100,
    title: "",
    font_name: "Tahoma",
    font_size: 9,
    style: 0x8000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 284,
    cy: 183,
    controls: DLG_100_CONTROLS,
};

pub const DLG_130_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1196,
        class_name: "STATIC",
        text: "Enter Password:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 42,
        y: 27,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "EDIT",
        text: "",
        style: 0x5081_00A0,
        ex_style: 0x0000_0000,
        x: 101,
        y: 24,
        cx: 118,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 147,
        y: 49,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 200,
        y: 49,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1121,
        class_name: "STATIC",
        text: "This file is protected. Please enter a Document Open Password.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 8,
        cx: 204,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#562",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
];

pub const DLG_130: RecompDialogSpec = RecompDialogSpec {
    res_id: 130,
    title: "Password",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 247,
    cy: 68,
    controls: DLG_130_CONTROLS,
};

pub const DLG_147_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1002,
        class_name: "BUTTON",
        text: "Save whole document",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 56,
        y: 8,
        cx: 157,
        cy: 10,
    },
    RecompControlSpec {
        id: 1003,
        class_name: "BUTTON",
        text: "Save current page",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 56,
        y: 20,
        cx: 158,
        cy: 10,
    },
    RecompControlSpec {
        id: 1004,
        class_name: "BUTTON",
        text: "Save page in range:",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 56,
        y: 32,
        cx: 78,
        cy: 10,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 136,
        y: 30,
        cx: 32,
        cy: 56,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 180,
        y: 30,
        cx: 32,
        cy: 56,
    },
    RecompControlSpec {
        id: 1191,
        class_name: "STATIC",
        text: "to",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 170,
        y: 32,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 1223,
        class_name: "BUTTON",
        text: "",
        style: 0x5801_8080,
        ex_style: 0x0000_0000,
        x: 4,
        y: 8,
        cx: 48,
        cy: 38,
    },
    RecompControlSpec {
        id: 1190,
        class_name: "STATIC",
        text: "Save What:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 56,
        y: 50,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1126,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0102,
        ex_style: 0x0000_0000,
        x: 96,
        y: 48,
        cx: 116,
        cy: 48,
    },
];

pub const DLG_147: RecompDialogSpec = RecompDialogSpec {
    res_id: 147,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4680_0C44,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 277,
    cy: 68,
    controls: DLG_147_CONTROLS,
};

pub const DLG_150_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#129",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 4,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 1211,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 32,
        y: 8,
        cx: 307,
        cy: 14,
    },
    RecompControlSpec {
        id: 1244,
        class_name: "BUTTON",
        text: "General",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 29,
        cx: 331,
        cy: 191,
    },
    RecompControlSpec {
        id: 1032,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 52,
        y: 177,
        cx: 278,
        cy: 8,
    },
    RecompControlSpec {
        id: 1201,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 52,
        y: 192,
        cx: 278,
        cy: 8,
    },
    RecompControlSpec {
        id: 1241,
        class_name: "BUTTON",
        text: "Advanced",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 226,
        cx: 331,
        cy: 64,
    },
    RecompControlSpec {
        id: 1243,
        class_name: "STATIC",
        text: "Number of Pages:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 170,
        y: 256,
        cx: 64,
        cy: 8,
    },
    RecompControlSpec {
        id: 1057,
        class_name: "STATIC",
        text: "PDF Version:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 9,
        y: 240,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 1208,
        class_name: "BUTTON",
        text: "More...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 296,
        y: 275,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1242,
        class_name: "STATIC",
        text: "Page Size:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 9,
        y: 256,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 1233,
        class_name: "STATIC",
        text: "Title:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 9,
        y: 41,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1234,
        class_name: "STATIC",
        text: "Subject:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 10,
        y: 59,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1235,
        class_name: "STATIC",
        text: "Author:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 9,
        y: 77,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1238,
        class_name: "STATIC",
        text: "Keywords:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 10,
        y: 147,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1236,
        class_name: "STATIC",
        text: "Creator:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 10,
        y: 95,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1237,
        class_name: "STATIC",
        text: "Producer:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 9,
        y: 113,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1239,
        class_name: "STATIC",
        text: "Created:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 9,
        y: 177,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1240,
        class_name: "STATIC",
        text: "Modified:",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 9,
        y: 192,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1021,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 51,
        y: 41,
        cx: 278,
        cy: 14,
    },
    RecompControlSpec {
        id: 1024,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 52,
        y: 59,
        cx: 278,
        cy: 14,
    },
    RecompControlSpec {
        id: 1026,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 52,
        y: 77,
        cx: 278,
        cy: 14,
    },
    RecompControlSpec {
        id: 1030,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 52,
        y: 95,
        cx: 278,
        cy: 14,
    },
    RecompControlSpec {
        id: 1200,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 52,
        y: 113,
        cx: 278,
        cy: 14,
    },
    RecompControlSpec {
        id: 1028,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0844,
        ex_style: 0x0000_0000,
        x: 52,
        y: 131,
        cx: 278,
        cy: 40,
    },
    RecompControlSpec {
        id: 1205,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 64,
        y: 240,
        cx: 88,
        cy: 8,
    },
    RecompControlSpec {
        id: 1207,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 64,
        y: 256,
        cx: 88,
        cy: 8,
    },
    RecompControlSpec {
        id: 1203,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 241,
        y: 256,
        cx: 88,
        cy: 8,
    },
];

pub const DLG_150: RecompDialogSpec = RecompDialogSpec {
    res_id: 150,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 348,
    cy: 298,
    controls: DLG_150_CONTROLS,
};

pub const DLG_157_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1194,
        class_name: "STATIC",
        text: "&Page:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 10,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1007,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2080,
        ex_style: 0x0000_0000,
        x: 40,
        y: 8,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1195,
        class_name: "STATIC",
        text: "of",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 84,
        y: 8,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 1008,
        class_name: "STATIC",
        text: "0",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 96,
        y: 8,
        cx: 24,
        cy: 8,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 19,
        y: 26,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 63,
        y: 26,
        cx: 40,
        cy: 12,
    },
];

pub const DLG_157: RecompDialogSpec = RecompDialogSpec {
    res_id: 157,
    title: "Go to Page",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 127,
    cy: 43,
    controls: DLG_157_CONTROLS,
};

pub const DLG_158_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1203,
        class_name: "STATIC",
        text: "&Magnification:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 47,
        cy: 8,
    },
    RecompControlSpec {
        id: 1009,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0042,
        ex_style: 0x0000_0000,
        x: 58,
        y: 8,
        cx: 62,
        cy: 64,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 22,
        y: 37,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 67,
        y: 37,
        cx: 40,
        cy: 12,
    },
];

pub const DLG_158: RecompDialogSpec = RecompDialogSpec {
    res_id: 158,
    title: "ZoomTo",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 127,
    cy: 55,
    controls: DLG_158_CONTROLS,
};

pub const DLG_165_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1254,
        class_name: "BUTTON",
        text: "Foreground",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 6,
        cx: 240,
        cy: 72,
    },
    RecompControlSpec {
        id: 1251,
        class_name: "STATIC",
        text: "red:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 18,
        cx: 13,
        cy: 8,
    },
    RecompControlSpec {
        id: 1023,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 32,
        y: 18,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1036,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 80,
        y: 18,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1202,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x5001_0018,
        ex_style: 0x0000_0000,
        x: 124,
        y: 18,
        cx: 120,
        cy: 15,
    },
    RecompControlSpec {
        id: 1252,
        class_name: "STATIC",
        text: "green:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 38,
        cx: 21,
        cy: 8,
    },
    RecompControlSpec {
        id: 1025,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 32,
        y: 38,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1037,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 80,
        y: 38,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1206,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x5001_0018,
        ex_style: 0x0000_0000,
        x: 124,
        y: 38,
        cx: 120,
        cy: 15,
    },
    RecompControlSpec {
        id: 1253,
        class_name: "STATIC",
        text: "blue:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 58,
        cx: 22,
        cy: 8,
    },
    RecompControlSpec {
        id: 1027,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 32,
        y: 58,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1038,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 80,
        y: 58,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1204,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x5001_0018,
        ex_style: 0x0000_0000,
        x: 124,
        y: 58,
        cx: 120,
        cy: 15,
    },
    RecompControlSpec {
        id: 1084,
        class_name: "BUTTON",
        text: "Background",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 80,
        cx: 240,
        cy: 72,
    },
    RecompControlSpec {
        id: 1255,
        class_name: "STATIC",
        text: "red:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 92,
        cx: 13,
        cy: 8,
    },
    RecompControlSpec {
        id: 1029,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 32,
        y: 92,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1039,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 80,
        y: 92,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1210,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x5001_0018,
        ex_style: 0x0000_0000,
        x: 124,
        y: 92,
        cx: 120,
        cy: 15,
    },
    RecompControlSpec {
        id: 1256,
        class_name: "STATIC",
        text: "green:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 112,
        cx: 21,
        cy: 8,
    },
    RecompControlSpec {
        id: 1031,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 32,
        y: 112,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1040,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 80,
        y: 112,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1212,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x5001_0018,
        ex_style: 0x0000_0000,
        x: 124,
        y: 112,
        cx: 120,
        cy: 15,
    },
    RecompControlSpec {
        id: 1257,
        class_name: "STATIC",
        text: "blue:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 132,
        cx: 22,
        cy: 8,
    },
    RecompControlSpec {
        id: 1033,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 32,
        y: 132,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1041,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 80,
        y: 132,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1214,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x5001_0018,
        ex_style: 0x0000_0000,
        x: 124,
        y: 132,
        cx: 120,
        cy: 15,
    },
    RecompControlSpec {
        id: 1042,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 155,
        cx: 240,
        cy: 32,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 159,
        y: 192,
        cx: 43,
        cy: 13,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 205,
        y: 192,
        cx: 43,
        cy: 13,
    },
];

pub const DLG_165: RecompDialogSpec = RecompDialogSpec {
    res_id: 165,
    title: "Text Viewer Colors",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 255,
    cy: 212,
    controls: DLG_165_CONTROLS,
};

pub const DLG_189_CONTROLS: &[RecompControlSpec] = &[
];

pub const DLG_189: RecompDialogSpec = RecompDialogSpec {
    res_id: 189,
    title: "",
    font_name: "Tahoma",
    font_size: 9,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 60,
    cy: 21,
    controls: DLG_189_CONTROLS,
};

pub const DLG_252_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1064,
        class_name: "BUTTON",
        text: "Always perform this check when starting Foxit Reader.",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 92,
        cx: 245,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Yes",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 171,
        y: 108,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&No",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 221,
        y: 108,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1065,
        class_name: "STATIC",
        text: "Currently Foxit Reader is not the default viewer for PDF files in your system. Do you want to set Foxit Reader as your default PDF viewer?",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 225,
        cy: 16,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "After setting Foxit Reader as the default PDF viewer, you will be able to double click  on PDF files to launch Foxit Reader automatically, or view PDF files on the web within Internet Explorer.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 34,
        cx: 225,
        cy: 24,
    },
    RecompControlSpec {
        id: 1229,
        class_name: "STATIC",
        text: "To reset the default PDF reader to other reader, you need to run the other reader, and set the default PDF reader over there.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 66,
        cx: 225,
        cy: 16,
    },
];

pub const DLG_252: RecompDialogSpec = RecompDialogSpec {
    res_id: 252,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 267,
    cy: 127,
    controls: DLG_252_CONTROLS,
};

pub const DLG_274_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1192,
        class_name: "STATIC",
        text: "Fi&nd What:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 39,
        cy: 8,
    },
    RecompControlSpec {
        id: 1071,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 50,
        y: 8,
        cx: 151,
        cy: 56,
    },
    RecompControlSpec {
        id: 1067,
        class_name: "BUTTON",
        text: "Match &whole word only",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 28,
        cx: 94,
        cy: 10,
    },
    RecompControlSpec {
        id: 1068,
        class_name: "BUTTON",
        text: "Match &case",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 44,
        cx: 87,
        cy: 10,
    },
    RecompControlSpec {
        id: 1193,
        class_name: "BUTTON",
        text: "Direction",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 104,
        y: 28,
        cx: 97,
        cy: 28,
    },
    RecompControlSpec {
        id: 1069,
        class_name: "BUTTON",
        text: "&Up",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 110,
        y: 44,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: 1070,
        class_name: "BUTTON",
        text: "&Down",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 157,
        y: 44,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: 1153,
        class_name: "BUTTON",
        text: "&Find Next",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 209,
        y: 8,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 209,
        y: 28,
        cx: 56,
        cy: 14,
    },
];

pub const DLG_274: RecompDialogSpec = RecompDialogSpec {
    res_id: 274,
    title: "Find Text",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 272,
    cy: 65,
    controls: DLG_274_CONTROLS,
};

pub const DLG_275_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1104,
        class_name: "STATIC",
        text: "Item:",
        style: 0x4002_0000,
        ex_style: 0x0000_0000,
        x: 85,
        y: 7,
        cx: 306,
        cy: 290,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 307,
        y: 302,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 351,
        y: 302,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1073,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A1_0101,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 80,
        cy: 307,
    },
];

pub const DLG_275: RecompDialogSpec = RecompDialogSpec {
    res_id: 275,
    title: "Preferences",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 397,
    cy: 321,
    controls: DLG_275_CONTROLS,
};

pub const DLG_276_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1197,
        class_name: "BUTTON",
        text: "Document Colors Options",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 63,
        cx: 298,
        cy: 107,
    },
    RecompControlSpec {
        id: 1074,
        class_name: "BUTTON",
        text: "&Replace Document Colors",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 77,
        cx: 165,
        cy: 10,
    },
    RecompControlSpec {
        id: 1075,
        class_name: "BUTTON",
        text: "Use &Windows Colors Scheme",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 22,
        y: 91,
        cx: 177,
        cy: 10,
    },
    RecompControlSpec {
        id: 1076,
        class_name: "BUTTON",
        text: "&Custom Color:",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 22,
        y: 103,
        cx: 129,
        cy: 10,
    },
    RecompControlSpec {
        id: 1102,
        class_name: "STATIC",
        text: "Page Background:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 34,
        y: 119,
        cx: 65,
        cy: 8,
    },
    RecompControlSpec {
        id: 1103,
        class_name: "STATIC",
        text: "Document Text:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 34,
        y: 135,
        cx: 64,
        cy: 8,
    },
    RecompControlSpec {
        id: 1084,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 102,
        y: 117,
        cx: 14,
        cy: 12,
    },
    RecompControlSpec {
        id: 1085,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 102,
        y: 133,
        cx: 14,
        cy: 12,
    },
    RecompControlSpec {
        id: 1078,
        class_name: "BUTTON",
        text: "Change &only  the color of black / white content",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 22,
        y: 151,
        cx: 269,
        cy: 10,
    },
    RecompControlSpec {
        id: 1374,
        class_name: "BUTTON",
        text: "Documents Layout",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 298,
        cy: 52,
    },
    RecompControlSpec {
        id: 1375,
        class_name: "BUTTON",
        text: "&Tabbed documents",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 19,
        cx: 240,
        cy: 8,
    },
    RecompControlSpec {
        id: 1376,
        class_name: "BUTTON",
        text: "&Allow Multiple Instances",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 31,
        cx: 269,
        cy: 9,
    },
    RecompControlSpec {
        id: 1377,
        class_name: "BUTTON",
        text: "&Show prompt message before closing all tabs",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 43,
        cx: 269,
        cy: 9,
    },
];

pub const DLG_276: RecompDialogSpec = RecompDialogSpec {
    res_id: 276,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 312,
    cy: 220,
    controls: DLG_276_CONTROLS,
};

pub const DLG_278_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1201,
        class_name: "BUTTON",
        text: "Page Display",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 298,
        cy: 103,
    },
    RecompControlSpec {
        id: 1202,
        class_name: "STATIC",
        text: "Default page l&ayout:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 24,
        cx: 78,
        cy: 8,
    },
    RecompControlSpec {
        id: 1096,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 96,
        y: 24,
        cx: 124,
        cy: 67,
    },
    RecompControlSpec {
        id: 1101,
        class_name: "BUTTON",
        text: "Display &transparency grid",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 38,
        cx: 201,
        cy: 10,
    },
    RecompControlSpec {
        id: 1105,
        class_name: "BUTTON",
        text: "Custom Fa&cing",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 52,
        cx: 79,
        cy: 10,
    },
    RecompControlSpec {
        id: 1112,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_2084,
        ex_style: 0x0000_0000,
        x: 96,
        y: 50,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1204,
        class_name: "STATIC",
        text: "Pages",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 52,
        cx: 22,
        cy: 8,
    },
    RecompControlSpec {
        id: 1252,
        class_name: "BUTTON",
        text: "Custom &Margin",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 70,
        cx: 77,
        cy: 10,
    },
    RecompControlSpec {
        id: 1113,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_2084,
        ex_style: 0x0000_0000,
        x: 96,
        y: 68,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1205,
        class_name: "STATIC",
        text: "Pixels",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 70,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 1111,
        class_name: "BUTTON",
        text: "&Display texts optimized for LCD screen",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 86,
        cx: 275,
        cy: 10,
    },
    RecompControlSpec {
        id: 1203,
        class_name: "BUTTON",
        text: "Magnification",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 119,
        cx: 298,
        cy: 35,
    },
    RecompControlSpec {
        id: 1206,
        class_name: "STATIC",
        text: "Default &zoom:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 134,
        cx: 79,
        cy: 8,
    },
    RecompControlSpec {
        id: 1097,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 104,
        y: 132,
        cx: 100,
        cy: 56,
    },
    RecompControlSpec {
        id: 1207,
        class_name: "STATIC",
        text: "Max Fit &Visible Zoom:",
        style: 0x4002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 152,
        cx: 84,
        cy: 8,
    },
    RecompControlSpec {
        id: 1099,
        class_name: "COMBOBOX",
        text: "",
        style: 0x4021_0002,
        ex_style: 0x0000_0000,
        x: 104,
        y: 150,
        cx: 100,
        cy: 56,
    },
];

pub const DLG_278: RecompDialogSpec = RecompDialogSpec {
    res_id: 278,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 313,
    cy: 220,
    controls: DLG_278_CONTROLS,
};

pub const DLG_300_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1198,
        class_name: "BUTTON",
        text: "Basic Tools",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 8,
        cx: 298,
        cy: 65,
    },
    RecompControlSpec {
        id: 1108,
        class_name: "BUTTON",
        text: "Use fixed resolution for s&napshots",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 20,
        cx: 134,
        cy: 10,
    },
    RecompControlSpec {
        id: 1200,
        class_name: "STATIC",
        text: "Resol&ution:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 153,
        y: 21,
        cx: 49,
        cy: 10,
    },
    RecompControlSpec {
        id: 1086,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_0084,
        ex_style: 0x0000_0000,
        x: 203,
        y: 20,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1344,
        class_name: "BUTTON",
        text: "Create &links from URLs",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 33,
        cx: 149,
        cy: 9,
    },
    RecompControlSpec {
        id: 1345,
        class_name: "BUTTON",
        text: "Minimize to system &tray",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 46,
        cx: 149,
        cy: 9,
    },
    RecompControlSpec {
        id: 1346,
        class_name: "BUTTON",
        text: "Screen &word-capturing",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 59,
        cx: 149,
        cy: 9,
    },
    RecompControlSpec {
        id: 1199,
        class_name: "BUTTON",
        text: "Printer",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 77,
        cx: 298,
        cy: 26,
    },
    RecompControlSpec {
        id: 1253,
        class_name: "BUTTON",
        text: "Print texts as &graphics (ignore font substitution)",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 88,
        cx: 278,
        cy: 10,
    },
    RecompControlSpec {
        id: 1306,
        class_name: "BUTTON",
        text: "History",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 106,
        cx: 298,
        cy: 53,
    },
    RecompControlSpec {
        id: 1329,
        class_name: "STATIC",
        text: "&Maximum number of documents in history list :",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 130,
        cx: 170,
        cy: 10,
    },
    RecompControlSpec {
        id: 1331,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_0084,
        ex_style: 0x0000_0000,
        x: 191,
        y: 127,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1333,
        class_name: "STATIC",
        text: "Ma&ximum number of documents in recently used list:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 144,
        cx: 171,
        cy: 10,
    },
    RecompControlSpec {
        id: 1332,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_0084,
        ex_style: 0x0000_0000,
        x: 191,
        y: 143,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1368,
        class_name: "BUTTON",
        text: "Restore last view settings when reopening",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 116,
        cx: 174,
        cy: 12,
    },
    RecompControlSpec {
        id: 1201,
        class_name: "BUTTON",
        text: "Navigation Panel",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 162,
        cx: 298,
        cy: 26,
    },
    RecompControlSpec {
        id: 1254,
        class_name: "BUTTON",
        text: "&Restore last used panel state when reopening",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 173,
        cx: 278,
        cy: 10,
    },
    RecompControlSpec {
        id: 1383,
        class_name: "BUTTON",
        text: "Tab Bar",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 191,
        cx: 298,
        cy: 43,
    },
    RecompControlSpec {
        id: 1202,
        class_name: "STATIC",
        text: "Max tab &size:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 14,
        y: 216,
        cx: 77,
        cy: 10,
    },
    RecompControlSpec {
        id: 1203,
        class_name: "STATIC",
        text: "(points:140-360)",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 135,
        y: 215,
        cx: 65,
        cy: 10,
    },
    RecompControlSpec {
        id: 1255,
        class_name: "BUTTON",
        text: "Always &show close button",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 14,
        y: 203,
        cx: 278,
        cy: 10,
    },
    RecompControlSpec {
        id: 1087,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_0084,
        ex_style: 0x0000_0000,
        x: 92,
        y: 215,
        cx: 41,
        cy: 12,
    },
    RecompControlSpec {
        id: 1144,
        class_name: "BUTTON",
        text: "Measurement Units",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 237,
        cx: 298,
        cy: 43,
    },
    RecompControlSpec {
        id: 1409,
        class_name: "BUTTON",
        text: "&Inches",
        style: 0x5002_0009,
        ex_style: 0x0000_0000,
        x: 14,
        y: 249,
        cx: 81,
        cy: 10,
    },
    RecompControlSpec {
        id: 1410,
        class_name: "BUTTON",
        text: "&Centimeters",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 108,
        y: 249,
        cx: 81,
        cy: 10,
    },
    RecompControlSpec {
        id: 1411,
        class_name: "BUTTON",
        text: "&Points",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 14,
        y: 264,
        cx: 81,
        cy: 10,
    },
    RecompControlSpec {
        id: 1412,
        class_name: "BUTTON",
        text: "Pi&cas",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 108,
        y: 265,
        cx: 81,
        cy: 10,
    },
];

pub const DLG_300: RecompDialogSpec = RecompDialogSpec {
    res_id: 300,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 314,
    cy: 290,
    controls: DLG_300_CONTROLS,
};

pub const DLG_530_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1199,
        class_name: "BUTTON",
        text: "Printer",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 6,
        y: 3,
        cx: 280,
        cy: 52,
    },
    RecompControlSpec {
        id: 1208,
        class_name: "STATIC",
        text: "&Name:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 16,
        cx: 21,
        cy: 8,
    },
    RecompControlSpec {
        id: 1176,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 40,
        y: 12,
        cx: 180,
        cy: 49,
    },
    RecompControlSpec {
        id: 1120,
        class_name: "BUTTON",
        text: "&Properties",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 227,
        y: 12,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1209,
        class_name: "STATIC",
        text: "Status:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 28,
        cx: 25,
        cy: 8,
    },
    RecompControlSpec {
        id: 1141,
        class_name: "STATIC",
        text: "Prepared",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 43,
        y: 28,
        cx: 177,
        cy: 8,
    },
    RecompControlSpec {
        id: 1122,
        class_name: "BUTTON",
        text: "Print to &file",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 227,
        y: 30,
        cx: 49,
        cy: 10,
    },
    RecompControlSpec {
        id: 1210,
        class_name: "STATIC",
        text: "Type:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 40,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: 1142,
        class_name: "STATIC",
        text: "Foxit PDF Printer",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 43,
        y: 40,
        cx: 174,
        cy: 8,
    },
    RecompControlSpec {
        id: 1139,
        class_name: "BUTTON",
        text: "Printing &Tips",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 340,
        y: 12,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1140,
        class_name: "BUTTON",
        text: "A&dvanced",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 340,
        y: 32,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1211,
        class_name: "BUTTON",
        text: "Print Range",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 6,
        y: 58,
        cx: 214,
        cy: 95,
    },
    RecompControlSpec {
        id: 1123,
        class_name: "BUTTON",
        text: "&All",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 12,
        y: 68,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: 1127,
        class_name: "BUTTON",
        text: "Current &view",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 12,
        y: 81,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: 1130,
        class_name: "BUTTON",
        text: "C&urrent page",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 12,
        y: 94,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: 1216,
        class_name: "BUTTON",
        text: "Pa&ge from:",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 12,
        y: 107,
        cx: 59,
        cy: 10,
    },
    RecompControlSpec {
        id: 1218,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 71,
        y: 107,
        cx: 48,
        cy: 41,
    },
    RecompControlSpec {
        id: 1191,
        class_name: "STATIC",
        text: "&to:",
        style: 0x5002_0001,
        ex_style: 0x0000_0000,
        x: 122,
        y: 107,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: 1220,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 149,
        y: 107,
        cx: 48,
        cy: 41,
    },
    RecompControlSpec {
        id: 1212,
        class_name: "STATIC",
        text: "Su&bset:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 138,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 1224,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 42,
        y: 136,
        cx: 88,
        cy: 46,
    },
    RecompControlSpec {
        id: 1226,
        class_name: "BUTTON",
        text: "R&everse pages",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 134,
        y: 138,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1213,
        class_name: "BUTTON",
        text: "Print Handling",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 6,
        y: 156,
        cx: 214,
        cy: 132,
    },
    RecompControlSpec {
        id: 1214,
        class_name: "STATIC",
        text: "&Copies:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 166,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 1147,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_2084,
        ex_style: 0x0000_0000,
        x: 42,
        y: 166,
        cx: 35,
        cy: 12,
    },
    RecompControlSpec {
        id: 1163,
        class_name: "STATIC",
        text: "&Margins:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 82,
        y: 166,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: 1155,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 110,
        y: 166,
        cx: 24,
        cy: 12,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "in",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 135,
        y: 166,
        cx: 16,
        cy: 8,
    },
    RecompControlSpec {
        id: 1229,
        class_name: "BUTTON",
        text: "C&ollate",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 152,
        y: 167,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1215,
        class_name: "STATIC",
        text: "Page &Scaling:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 180,
        cx: 52,
        cy: 8,
    },
    RecompControlSpec {
        id: 1137,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 70,
        y: 180,
        cx: 82,
        cy: 51,
    },
    RecompControlSpec {
        id: 1217,
        class_name: "STATIC",
        text: "Page A&rrange:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 195,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 1149,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 70,
        y: 195,
        cx: 121,
        cy: 55,
    },
    RecompControlSpec {
        id: 1219,
        class_name: "STATIC",
        text: "Page &Rotate:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 210,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 1153,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 70,
        y: 210,
        cx: 82,
        cy: 43,
    },
    RecompControlSpec {
        id: 1164,
        class_name: "STATIC",
        text: "Page Or&der:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 225,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 1157,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 70,
        y: 225,
        cx: 82,
        cy: 62,
    },
    RecompControlSpec {
        id: 1165,
        class_name: "STATIC",
        text: "Pages per &sheet:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 241,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 1158,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 70,
        y: 241,
        cx: 48,
        cy: 46,
    },
    RecompControlSpec {
        id: 1159,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_2084,
        ex_style: 0x0000_0000,
        x: 120,
        y: 241,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1166,
        class_name: "STATIC",
        text: "b&y",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 154,
        y: 243,
        cx: 9,
        cy: 8,
    },
    RecompControlSpec {
        id: 1160,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_2084,
        ex_style: 0x0000_0000,
        x: 163,
        y: 241,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1133,
        class_name: "BUTTON",
        text: "Auto-&Rotate ",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 42,
        y: 262,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: 1151,
        class_name: "BUTTON",
        text: "Auto-Cen&ter",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 134,
        y: 262,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: 1156,
        class_name: "BUTTON",
        text: "Print Page &Border",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 42,
        y: 272,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: 1221,
        class_name: "STATIC",
        text: "Print &What:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 295,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 1138,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 64,
        y: 291,
        cx: 156,
        cy: 49,
    },
    RecompControlSpec {
        id: 1135,
        class_name: "BUTTON",
        text: "Choose Paper Source by PDF page si&ze",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 11,
        y: 312,
        cx: 199,
        cy: 10,
    },
    RecompControlSpec {
        id: 1154,
        class_name: "BUTTON",
        text: "Preview",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 227,
        y: 58,
        cx: 165,
        cy: 228,
    },
    RecompControlSpec {
        id: 1175,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 242,
        y: 249,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: 1173,
        class_name: "BUTTON",
        text: "",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 276,
        y: 249,
        cx: 12,
        cy: 12,
    },
    RecompControlSpec {
        id: 1167,
        class_name: "BUTTON",
        text: "",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 306,
        y: 249,
        cx: 12,
        cy: 12,
    },
    RecompControlSpec {
        id: 1170,
        class_name: "BUTTON",
        text: "",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 319,
        y: 249,
        cx: 12,
        cy: 12,
    },
    RecompControlSpec {
        id: 1172,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2080,
        ex_style: 0x0000_0000,
        x: 332,
        y: 249,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: 1169,
        class_name: "BUTTON",
        text: "",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 367,
        y: 249,
        cx: 12,
        cy: 12,
    },
    RecompControlSpec {
        id: 1168,
        class_name: "BUTTON",
        text: "",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 379,
        y: 249,
        cx: 12,
        cy: 12,
    },
    RecompControlSpec {
        id: 1171,
        class_name: "STATIC",
        text: "",
        style: 0x5000_1005,
        ex_style: 0x0000_0000,
        x: 229,
        y: 246,
        cx: 163,
        cy: 1,
    },
    RecompControlSpec {
        id: 1222,
        class_name: "STATIC",
        text: "Document:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 230,
        y: 267,
        cx: 35,
        cy: 8,
    },
    RecompControlSpec {
        id: 1223,
        class_name: "STATIC",
        text: "Paper:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 230,
        y: 277,
        cx: 33,
        cy: 8,
    },
    RecompControlSpec {
        id: 1161,
        class_name: "STATIC",
        text: "0.0 x 0.0 in",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 268,
        y: 267,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: 1162,
        class_name: "STATIC",
        text: "0.0 x 0.0 in",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 268,
        y: 277,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: 1225,
        class_name: "STATIC",
        text: "Units:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 335,
        y: 277,
        cx: 25,
        cy: 8,
    },
    RecompControlSpec {
        id: 1144,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 363,
        y: 277,
        cx: 22,
        cy: 8,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 262,
        y: 302,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 308,
        y: 302,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1143,
        class_name: "STATIC",
        text: "Show Page",
        style: 0x5002_000C,
        ex_style: 0x0000_0000,
        x: 243,
        y: 70,
        cx: 149,
        cy: 164,
    },
    RecompControlSpec {
        id: 1174,
        class_name: "BUTTON",
        text: "",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 229,
        y: 249,
        cx: 12,
        cy: 12,
    },
    RecompControlSpec {
        id: 1227,
        class_name: "BUTTON",
        text: "&Pages",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 12,
        y: 122,
        cx: 46,
        cy: 10,
    },
    RecompControlSpec {
        id: 1408,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 71,
        y: 122,
        cx: 126,
        cy: 12,
    },
];

pub const DLG_530: RecompDialogSpec = RecompDialogSpec {
    res_id: 530,
    title: "Print",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 400,
    cy: 338,
    controls: DLG_530_CONTROLS,
};

pub const DLG_672_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1259,
        class_name: "BUTTON",
        text: "Current page width",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 240,
        cy: 48,
    },
    RecompControlSpec {
        id: 1264,
        class_name: "STATIC",
        text: "Minimal width:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 24,
        y: 24,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 1046,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 92,
        y: 24,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 1043,
        class_name: "BUTTON",
        text: "Auto Width",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 24,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: 1045,
        class_name: "BUTTON",
        text: "Auto Rotate",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 40,
        cx: 55,
        cy: 10,
    },
    RecompControlSpec {
        id: 1242,
        class_name: "BUTTON",
        text: "Keep Column",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 24,
        y: 40,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 1260,
        class_name: "BUTTON",
        text: "Current document width",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 58,
        cx: 240,
        cy: 47,
    },
    RecompControlSpec {
        id: 1263,
        class_name: "STATIC",
        text: "Minimal width:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 24,
        y: 74,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 1047,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 92,
        y: 74,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 1058,
        class_name: "BUTTON",
        text: "Auto Width",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 74,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: 1061,
        class_name: "BUTTON",
        text: "Auto Rotate",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 90,
        cx: 55,
        cy: 10,
    },
    RecompControlSpec {
        id: 1060,
        class_name: "BUTTON",
        text: "Keep Column",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 24,
        y: 90,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 1261,
        class_name: "BUTTON",
        text: "System default width",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 109,
        cx: 240,
        cy: 44,
    },
    RecompControlSpec {
        id: 1262,
        class_name: "STATIC",
        text: "Minimal width:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 24,
        y: 125,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 1049,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 92,
        y: 125,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 1240,
        class_name: "BUTTON",
        text: "Auto Width",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 125,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: 1062,
        class_name: "BUTTON",
        text: "Auto Rotate",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 141,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: 1056,
        class_name: "BUTTON",
        text: "Keep Column",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 24,
        y: 141,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 161,
        y: 175,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 208,
        y: 175,
        cx: 40,
        cy: 12,
    },
];

pub const DLG_672: RecompDialogSpec = RecompDialogSpec {
    res_id: 672,
    title: "Text Viewer Settings",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 255,
    cy: 194,
    controls: DLG_672_CONTROLS,
};

pub const DLG_673_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1048,
        class_name: "SysListView32",
        text: "List1",
        style: 0x5081_080D,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 356,
        cy: 163,
    },
    RecompControlSpec {
        id: 1258,
        class_name: "STATIC",
        text: "Target:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 180,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 1050,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 40,
        y: 180,
        cx: 186,
        cy: 14,
    },
    RecompControlSpec {
        id: 1051,
        class_name: "BUTTON",
        text: "Preview",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 235,
        y: 180,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 279,
        y: 180,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 323,
        y: 180,
        cx: 40,
        cy: 12,
    },
];

pub const DLG_673: RecompDialogSpec = RecompDialogSpec {
    res_id: 673,
    title: "PDF Font...",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 370,
    cy: 201,
    controls: DLG_673_CONTROLS,
};

pub const DLG_708_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1154,
        class_name: "STATIC",
        text: "#709",
        style: 0x5000_080E,
        ex_style: 0x0000_0000,
        x: 0,
        y: 0,
        cx: 87,
        cy: 18,
    },
];

pub const DLG_708: RecompDialogSpec = RecompDialogSpec {
    res_id: 708,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 87,
    cy: 18,
    controls: DLG_708_CONTROLS,
};

pub const DLG_723_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 182,
        y: 137,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1227,
        class_name: "STATIC",
        text: "Thanks for using Foxit Reader ! This is an evaluation version with the following limitations:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 319,
        cy: 8,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "1) When you save PDF file modified with Typewriter, an evaluation watermark will be added to the first page.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 28,
        cx: 349,
        cy: 8,
    },
    RecompControlSpec {
        id: 1229,
        class_name: "STATIC",
        text: "2) You can not copy the text contents in Text View mode.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 46,
        cx: 286,
        cy: 8,
    },
    RecompControlSpec {
        id: 1230,
        class_name: "STATIC",
        text: "3) You can not save PDF file as text file.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 64,
        cx: 288,
        cy: 8,
    },
    RecompControlSpec {
        id: 1231,
        class_name: "STATIC",
        text: "If you would like to purchase a license copy of Foxit Reader, please visit our website at ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 82,
        cx: 330,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1232,
        class_name: "STATIC",
        text: "or write to sales@foxitsoftware.com.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 133,
        y: 95,
        cx: 190,
        cy: 8,
    },
    RecompControlSpec {
        id: 1148,
        class_name: "STATIC",
        text: "http://www.foxitsoftware.com",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 95,
        cx: 101,
        cy: 8,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 32,
        y: 116,
        cx: 330,
        cy: 10,
    },
];

pub const DLG_723: RecompDialogSpec = RecompDialogSpec {
    res_id: 723,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 389,
    cy: 156,
    controls: DLG_723_CONTROLS,
};

pub const DLG_727_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 208,
        y: 22,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1256,
        class_name: "msctls_progress32",
        text: "Progress1",
        style: 0x5080_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 24,
        cx: 188,
        cy: 8,
    },
    RecompControlSpec {
        id: 1255,
        class_name: "STATIC",
        text: "Search...",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 40,
        cx: 185,
        cy: 8,
    },
];

pub const DLG_727: RecompDialogSpec = RecompDialogSpec {
    res_id: 727,
    title: "Progress",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 255,
    cy: 50,
    controls: DLG_727_CONTROLS,
};

pub const DLG_778_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1152,
        class_name: "msctls_progress32",
        text: "Progress1",
        style: 0x5080_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 24,
        cx: 188,
        cy: 8,
    },
    RecompControlSpec {
        id: 1255,
        class_name: "STATIC",
        text: "Printing...",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 40,
        cx: 203,
        cy: 8,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 207,
        y: 22,
        cx: 40,
        cy: 12,
    },
];

pub const DLG_778: RecompDialogSpec = RecompDialogSpec {
    res_id: 778,
    title: "Progress",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C0_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 255,
    cy: 50,
    controls: DLG_778_CONTROLS,
};

pub const DLG_786_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 164,
        y: 96,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1245,
        class_name: "STATIC",
        text: "Thanks  for  using  Foxit  Reader.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 319,
        cy: 8,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "The feature you want to use now, is a part of Foxit Reader Pro Pack. It's not enabled for your copy of Foxit Reader. When you purchase Foxit Reader Pro Pack, you will be able to use this feature.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 26,
        cx: 328,
        cy: 24,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 32,
        y: 80,
        cx: 310,
        cy: 10,
    },
    RecompControlSpec {
        id: 1270,
        class_name: "STATIC",
        text: "Please visit (www.foxitsoftware.com) for details on how to purchase licenses for Foxit Reader Pro   Pack or get it for free from our free offer promotion at (www.foxitsoftware.com/freeoffer).",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 50,
        cx: 332,
        cy: 24,
    },
];

pub const DLG_786: RecompDialogSpec = RecompDialogSpec {
    res_id: 786,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 371,
    cy: 116,
    controls: DLG_786_CONTROLS,
};

pub const DLG_787_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 164,
        y: 112,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1245,
        class_name: "STATIC",
        text: "Thanks  for  using  Foxit  Reader.  ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 324,
        cy: 8,
    },
    RecompControlSpec {
        id: 1246,
        class_name: "STATIC",
        text: "You have modified this document, you can save it here, however, since you don't have a separate license for Foxit Reader Pro Pack, the modified pages will contain some evaluation marks.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 26,
        cx: 328,
        cy: 24,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 32,
        y: 96,
        cx: 303,
        cy: 10,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "You can delete those marks later when you purchase and install a license for Foxit Reader Pro Pack.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 50,
        cx: 329,
        cy: 16,
    },
    RecompControlSpec {
        id: 1270,
        class_name: "STATIC",
        text: "Please visit (www.foxitsoftware.com) for details on how to purchase licenses for Foxit Reader Pro   Pack or get it for free from our free offer promotion at (www.foxitsoftware.com/freeoffer).",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 66,
        cx: 332,
        cy: 24,
    },
];

pub const DLG_787: RecompDialogSpec = RecompDialogSpec {
    res_id: 787,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 371,
    cy: 130,
    controls: DLG_787_CONTROLS,
};

pub const DLG_788_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 164,
        y: 122,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1245,
        class_name: "STATIC",
        text: "Thanks  for  using  Foxit  Reader.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 314,
        cy: 8,
    },
    RecompControlSpec {
        id: 1246,
        class_name: "STATIC",
        text: "The  feature  you  want  to  use  now,  is  a  part  of  Foxit  Reader  Pro Pack.  You  can  still  use  it  here,  however,  if  you  want  to  save  the  PDF  file,  the  modified  pages  will  contain  some  evaluation  marks.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 26,
        cx: 328,
        cy: 32,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 32,
        y: 106,
        cx: 332,
        cy: 10,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "When you purchase Foxit Reader Pro Pack, you will be able to get rid of those evaluation marks easily.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 58,
        cx: 329,
        cy: 16,
    },
    RecompControlSpec {
        id: 1270,
        class_name: "STATIC",
        text: "Please visit (www.foxitsoftware.com) for details on how to purchase licenses for Foxit Reader Pro   Pack or get it for free from our free offer promotion at (www.foxitsoftware.com/freeoffer).",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 74,
        cx: 332,
        cy: 24,
    },
];

pub const DLG_788: RecompDialogSpec = RecompDialogSpec {
    res_id: 788,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 371,
    cy: 142,
    controls: DLG_788_CONTROLS,
};

pub const DLG_791_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 147,
        y: 81,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1227,
        class_name: "STATIC",
        text: "Your PDF document uses CJK(chinese/Japanese/Korean) characters.\nYou need to install FPDFCJK.BIN file in your Foxit application folder ,otherwise sometimes \nsome of those CJK characters can't be displayed correctly.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 289,
        cy: 32,
    },
    RecompControlSpec {
        id: 1148,
        class_name: "STATIC",
        text: "http://www.foxitsoftware.com/pdf/rd_intro.php",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 138,
        y: 48,
        cx: 156,
        cy: 8,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "You can download that file from ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 48,
        cx: 103,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 33,
        y: 65,
        cx: 162,
        cy: 10,
    },
];

pub const DLG_791: RecompDialogSpec = RecompDialogSpec {
    res_id: 791,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 331,
    cy: 100,
    controls: DLG_791_CONTROLS,
};

pub const DLG_792_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Yes",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 228,
        y: 79,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&No",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 276,
        y: 79,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1186,
        class_name: "STATIC",
        text: "Prompt:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 8,
        cx: 280,
        cy: 24,
    },
    RecompControlSpec {
        id: 1226,
        class_name: "STATIC",
        text: "Do you want Foxit Reader to get more information about this component and show up the Download Manager? ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 40,
        cx: 280,
        cy: 24,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#794",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1273,
        class_name: "STATIC",
        text: "NOTE: this will require Internet access to Foxit server.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 63,
        cx: 280,
        cy: 8,
    },
];

pub const DLG_792: RecompDialogSpec = RecompDialogSpec {
    res_id: 792,
    title: "Missing Component Found",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 323,
    cy: 99,
    controls: DLG_792_CONTROLS,
};

pub const DLG_793_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1185,
        class_name: "BUTTON",
        text: "&Download",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 283,
        y: 80,
        cx: 64,
        cy: 24,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 283,
        y: 112,
        cx: 64,
        cy: 24,
    },
    RecompControlSpec {
        id: 1178,
        class_name: "msctls_progress32",
        text: "Progress1",
        style: 0x5080_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 88,
        cx: 260,
        cy: 10,
    },
    RecompControlSpec {
        id: 1187,
        class_name: "STATIC",
        text: "File Name:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 100,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1188,
        class_name: "STATIC",
        text: "Location:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 112,
        cx: 39,
        cy: 8,
    },
    RecompControlSpec {
        id: 1189,
        class_name: "STATIC",
        text: "Time Remaining:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 124,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 1180,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0880,
        ex_style: 0x0000_0000,
        x: 48,
        y: 100,
        cx: 232,
        cy: 12,
    },
    RecompControlSpec {
        id: 1183,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0880,
        ex_style: 0x0000_0000,
        x: 48,
        y: 112,
        cx: 231,
        cy: 12,
    },
    RecompControlSpec {
        id: 1184,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0880,
        ex_style: 0x0000_0000,
        x: 64,
        y: 124,
        cx: 199,
        cy: 12,
    },
    RecompControlSpec {
        id: 1181,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0880,
        ex_style: 0x0000_0000,
        x: 8,
        y: 68,
        cx: 339,
        cy: 14,
    },
    RecompControlSpec {
        id: 1182,
        class_name: "EDIT",
        text: "",
        style: 0x5080_0844,
        ex_style: 0x0000_0000,
        x: 8,
        y: 16,
        cx: 340,
        cy: 48,
    },
    RecompControlSpec {
        id: 1186,
        class_name: "STATIC",
        text: "Description:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 339,
        cy: 8,
    },
];

pub const DLG_793: RecompDialogSpec = RecompDialogSpec {
    res_id: 793,
    title: "Foxit Reader Update Manager",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80CA_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 354,
    cy: 143,
    controls: DLG_793_CONTROLS,
};

pub const DLG_796_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Install",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 279,
        y: 248,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 331,
        y: 248,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1168,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A1_0901,
        ex_style: 0x0000_0000,
        x: 230,
        y: 42,
        cx: 151,
        cy: 120,
    },
    RecompControlSpec {
        id: 1265,
        class_name: "STATIC",
        text: "&Available Updates:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 9,
        y: 32,
        cx: 64,
        cy: 8,
    },
    RecompControlSpec {
        id: 1266,
        class_name: "STATIC",
        text: "Se&lected Updates:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 232,
        y: 32,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: 1269,
        class_name: "STATIC",
        text: "(0.0 KB)",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 296,
        y: 32,
        cx: 55,
        cy: 8,
    },
    RecompControlSpec {
        id: 1169,
        class_name: "BUTTON",
        text: "&Add",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 167,
        y: 81,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: 1170,
        class_name: "BUTTON",
        text: "&Remove",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 166,
        y: 107,
        cx: 57,
        cy: 14,
    },
    RecompControlSpec {
        id: 1182,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0844,
        ex_style: 0x0000_0000,
        x: 7,
        y: 205,
        cx: 373,
        cy: 40,
    },
    RecompControlSpec {
        id: 1186,
        class_name: "STATIC",
        text: "&Description:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 9,
        y: 191,
        cx: 64,
        cy: 8,
    },
    RecompControlSpec {
        id: 1393,
        class_name: "STATIC",
        text: "#893",
        style: 0x5000_000E,
        ex_style: 0x0000_0000,
        x: 0,
        y: 0,
        cx: 389,
        cy: 28,
    },
    RecompControlSpec {
        id: 1396,
        class_name: "SysTreeView32",
        text: "Tree1",
        style: 0x5081_1833,
        ex_style: 0x0000_0000,
        x: 8,
        y: 43,
        cx: 151,
        cy: 119,
    },
    RecompControlSpec {
        id: 3,
        class_name: "BUTTON",
        text: "&Preferences",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 224,
        y: 248,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1173,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 9,
        y: 174,
        cx: 146,
        cy: 14,
    },
    RecompControlSpec {
        id: 1267,
        class_name: "STATIC",
        text: "Si&ze:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 9,
        y: 163,
        cx: 29,
        cy: 8,
    },
];

pub const DLG_796: RecompDialogSpec = RecompDialogSpec {
    res_id: 796,
    title: "Foxit Reader Updates",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80CA_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 389,
    cy: 265,
    controls: DLG_796_CONTROLS,
};

pub const DLG_797_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1383,
        class_name: "STATIC",
        text: "Foxit Reader has encountered a problem and needs to close. We are sorry for the inconvenience.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 21,
        cx: 206,
        cy: 27,
    },
    RecompControlSpec {
        id: 1382,
        class_name: "STATIC",
        text: "Please tell us about the problem.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 50,
        cx: 198,
        cy: 14,
    },
    RecompControlSpec {
        id: 1381,
        class_name: "STATIC",
        text: "We have created an error report named \"crashlog.txt\" under the same directory of Foxit Reader. Please report it to ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 63,
        cx: 195,
        cy: 30,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 98,
        y: 147,
        cx: 36,
        cy: 11,
    },
    RecompControlSpec {
        id: 795,
        class_name: "STATIC",
        text: "http://www.foxitsoftware.com/support/ticket/",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 96,
        cx: 201,
        cy: 8,
    },
    RecompControlSpec {
        id: 1380,
        class_name: "STATIC",
        text: "to help us improve Foxit Reader. And please describe every detail of what you did as the error occurred in the ticket.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 114,
        cx: 199,
        cy: 24,
    },
];

pub const DLG_797: RecompDialogSpec = RecompDialogSpec {
    res_id: 797,
    title: "Crash Report",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 234,
    cy: 174,
    controls: DLG_797_CONTROLS,
};

pub const DLG_810_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1271,
        class_name: "msctls_progress32",
        text: "Progress1",
        style: 0x5080_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 24,
        cx: 240,
        cy: 8,
    },
    RecompControlSpec {
        id: 1272,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0804,
        ex_style: 0x0000_0000,
        x: 8,
        y: 40,
        cx: 240,
        cy: 16,
    },
];

pub const DLG_810: RecompDialogSpec = RecompDialogSpec {
    res_id: 810,
    title: "Progress",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 255,
    cy: 63,
    controls: DLG_810_CONTROLS,
};

pub const DLG_812_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 55,
        y: 24,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1313,
        class_name: "STATIC",
        text: "Checking for updates...",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 8,
        cx: 95,
        cy: 8,
    },
];

pub const DLG_812: RecompDialogSpec = RecompDialogSpec {
    res_id: 812,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 160,
    cy: 46,
    controls: DLG_812_CONTROLS,
};

pub const DLG_813_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Close",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 162,
        y: 30,
        cx: 47,
        cy: 14,
    },
    RecompControlSpec {
        id: 1275,
        class_name: "STATIC",
        text: "Script &Name:",
        style: 0x5002_0200,
        ex_style: 0x0000_0000,
        x: 12,
        y: 10,
        cx: 90,
        cy: 8,
    },
    RecompControlSpec {
        id: 1276,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 12,
        y: 22,
        cx: 140,
        cy: 13,
    },
    RecompControlSpec {
        id: 1277,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A1_0103,
        ex_style: 0x0000_0000,
        x: 12,
        y: 42,
        cx: 140,
        cy: 80,
    },
    RecompControlSpec {
        id: 1278,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_0884,
        ex_style: 0x0000_0000,
        x: 12,
        y: 139,
        cx: 197,
        cy: 91,
    },
    RecompControlSpec {
        id: 1279,
        class_name: "BUTTON",
        text: "&Add",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 162,
        y: 50,
        cx: 47,
        cy: 14,
    },
    RecompControlSpec {
        id: 1280,
        class_name: "BUTTON",
        text: "&Edit",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 162,
        y: 70,
        cx: 47,
        cy: 12,
    },
    RecompControlSpec {
        id: 1281,
        class_name: "BUTTON",
        text: "&Delete",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 162,
        y: 90,
        cx: 47,
        cy: 12,
    },
];

pub const DLG_813: RecompDialogSpec = RecompDialogSpec {
    res_id: 813,
    title: "Java Script Functions",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 222,
    cy: 241,
    controls: DLG_813_CONTROLS,
};

pub const DLG_814_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1317,
        class_name: "STATIC",
        text: "Create and Edit JavaScripts:",
        style: 0x5002_0000,
        ex_style: 0x0000_0020,
        x: 10,
        y: 10,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 1282,
        class_name: "RICHEDIT",
        text: "",
        style: 0x5031_10C4,
        ex_style: 0x0000_0200,
        x: 10,
        y: 20,
        cx: 272,
        cy: 151,
    },
    RecompControlSpec {
        id: 1286,
        class_name: "BUTTON",
        text: "&Font ...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 88,
        y: 182,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1285,
        class_name: "BUTTON",
        text: "&Reload",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 136,
        y: 182,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1284,
        class_name: "BUTTON",
        text: "&Save",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 182,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 1283,
        class_name: "BUTTON",
        text: "&Close",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 232,
        y: 182,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_814: RecompDialogSpec = RecompDialogSpec {
    res_id: 814,
    title: "JavaScript Editor",
    font_name: "Tahoma",
    font_size: 9,
    style: 0x80CD_0840,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 294,
    cy: 203,
    controls: DLG_814_CONTROLS,
};

pub const DLG_815_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1312,
        class_name: "STATIC",
        text: "Form fields:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 10,
        cx: 55,
        cy: 8,
    },
    RecompControlSpec {
        id: 1168,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B1_0101,
        ex_style: 0x0000_0000,
        x: 10,
        y: 20,
        cx: 150,
        cy: 160,
    },
    RecompControlSpec {
        id: 1287,
        class_name: "BUTTON",
        text: "&Up",
        style: 0x5801_0000,
        ex_style: 0x0000_0000,
        x: 165,
        y: 30,
        cx: 45,
        cy: 15,
    },
    RecompControlSpec {
        id: 1288,
        class_name: "BUTTON",
        text: "&Down",
        style: 0x5801_0000,
        ex_style: 0x0000_0000,
        x: 165,
        y: 60,
        cx: 45,
        cy: 15,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5801_0001,
        ex_style: 0x0000_0000,
        x: 45,
        y: 190,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 130,
        y: 190,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_815: RecompDialogSpec = RecompDialogSpec {
    res_id: 815,
    title: "Calculation Order",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 222,
    cy: 211,
    controls: DLG_815_CONTROLS,
};

pub const DLG_816_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1290,
        class_name: "BUTTON",
        text: "Highlight fields",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 188,
        y: 3,
        cx: 67,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#818",
        style: 0x5000_080E,
        ex_style: 0x0000_0000,
        x: 4,
        y: 3,
        cx: 9,
        cy: 10,
    },
    RecompControlSpec {
        id: 1312,
        class_name: "STATIC",
        text: "This document contains interactive form fields.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 4,
        cx: 154,
        cy: 8,
    },
    RecompControlSpec {
        id: 1305,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 174,
        y: 0,
        cx: 8,
        cy: 9,
    },
    RecompControlSpec {
        id: 1311,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 174,
        y: 8,
        cx: 8,
        cy: 9,
    },
];

pub const DLG_816: RecompDialogSpec = RecompDialogSpec {
    res_id: 816,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 260,
    cy: 18,
    controls: DLG_816_CONTROLS,
};

pub const DLG_819_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1314,
        class_name: "BUTTON",
        text: "Highlight Color",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 8,
        cx: 297,
        cy: 176,
    },
    RecompControlSpec {
        id: 1301,
        class_name: "BUTTON",
        text: "&Highlight all fields",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 22,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: 1316,
        class_name: "STATIC",
        text: "Classified fields highlight :",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 40,
        cx: 220,
        cy: 8,
    },
    RecompControlSpec {
        id: 1302,
        class_name: "BUTTON",
        text: "&Combo Box",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 28,
        y: 54,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1297,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 96,
        y: 54,
        cx: 13,
        cy: 12,
    },
    RecompControlSpec {
        id: 1303,
        class_name: "BUTTON",
        text: "Ch&eck Box",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 54,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1296,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 224,
        y: 54,
        cx: 14,
        cy: 12,
    },
    RecompControlSpec {
        id: 14010,
        class_name: "BUTTON",
        text: "&List Box",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 28,
        y: 70,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1294,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 96,
        y: 70,
        cx: 14,
        cy: 12,
    },
    RecompControlSpec {
        id: 14012,
        class_name: "BUTTON",
        text: "P&ush Button",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 70,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1086,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 224,
        y: 70,
        cx: 14,
        cy: 12,
    },
    RecompControlSpec {
        id: 14009,
        class_name: "BUTTON",
        text: "&Radio Button",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 28,
        y: 86,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1298,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 96,
        y: 86,
        cx: 14,
        cy: 12,
    },
    RecompControlSpec {
        id: 14011,
        class_name: "BUTTON",
        text: "&Text Field",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 156,
        y: 86,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1087,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 224,
        y: 86,
        cx: 14,
        cy: 12,
    },
    RecompControlSpec {
        id: 1315,
        class_name: "STATIC",
        text: "O&pacity:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 17,
        y: 109,
        cx: 45,
        cy: 8,
    },
    RecompControlSpec {
        id: 1300,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0082,
        ex_style: 0x0000_0000,
        x: 63,
        y: 107,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1304,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x5001_0018,
        ex_style: 0x0000_0000,
        x: 55,
        y: 126,
        cx: 120,
        cy: 15,
    },
    RecompControlSpec {
        id: 1320,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 63,
        y: 159,
        cx: 120,
        cy: 47,
    },
    RecompControlSpec {
        id: 1319,
        class_name: "STATIC",
        text: "Set highlight la&yer:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 147,
        cx: 147,
        cy: 8,
    },
];

pub const DLG_819: RecompDialogSpec = RecompDialogSpec {
    res_id: 819,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 308,
    cy: 220,
    controls: DLG_819_CONTROLS,
};

pub const DLG_838_CONTROLS: &[RecompControlSpec] = &[
];

pub const DLG_838: RecompDialogSpec = RecompDialogSpec {
    res_id: 838,
    title: "",
    font_name: "System",
    font_size: 10,
    style: 0x4000_0040,
    ex_style: 0x0000_0020,
    x: 0,
    y: 0,
    cx: 24,
    cy: 24,
    controls: DLG_838_CONTROLS,
};

pub const DLG_839_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1328,
        class_name: "BUTTON",
        text: "Register the Key",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 100,
        y: 228,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Keep Evaluating",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 174,
        y: 228,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: 1323,
        class_name: "EDIT",
        text: "",
        style: 0x5081_10C4,
        ex_style: 0x0000_0000,
        x: 7,
        y: 119,
        cx: 246,
        cy: 71,
    },
    RecompControlSpec {
        id: 1326,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 7,
        y: 61,
        cx: 246,
        cy: 15,
    },
    RecompControlSpec {
        id: 1356,
        class_name: "STATIC",
        text: "Please press \"Register the Key\" button if you just saved the key file in the above folder, or copied key file contents into the above box.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 192,
        cx: 246,
        cy: 17,
    },
    RecompControlSpec {
        id: 1357,
        class_name: "STATIC",
        text: "If you don't have a key, please press \"Keep Evaluating\".",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 215,
        cx: 246,
        cy: 10,
    },
    RecompControlSpec {
        id: 1355,
        class_name: "STATIC",
        text: "If you are not sure how you can save the key file correctly, you can also open the received key file with Notepad or other text editor, then copy and paste all contents from the key file into the box below:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 80,
        cx: 246,
        cy: 25,
    },
    RecompControlSpec {
        id: 1273,
        class_name: "STATIC",
        text: "(NOTE: The license key contents start with \"[Foxit Reader Pro]\".)",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 108,
        cx: 246,
        cy: 10,
    },
    RecompControlSpec {
        id: 1354,
        class_name: "STATIC",
        text: "If you have purchased Foxit PDF Reader license from Foxit Software,  you will receive a temporary key immediately and a formal key later. You need to save the key file (\"frpkey.txt\") into the following folder:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 33,
        cx: 246,
        cy: 26,
    },
    RecompControlSpec {
        id: 1353,
        class_name: "STATIC",
        text: "Welcome to Foxit PDF Reader from Foxit Software.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 37,
        y: 13,
        cx: 172,
        cy: 13,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#128",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 20,
        cy: 20,
    },
];

pub const DLG_839: RecompDialogSpec = RecompDialogSpec {
    res_id: 839,
    title: "Registry - Foxit PDF Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 260,
    cy: 250,
    controls: DLG_839_CONTROLS,
};

pub const DLG_842_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1334,
        class_name: "BUTTON",
        text: "Full Screen Navigation",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 11,
        cx: 298,
        cy: 114,
    },
    RecompControlSpec {
        id: 1336,
        class_name: "BUTTON",
        text: "Show S&croll bar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 17,
        y: 26,
        cx: 97,
        cy: 8,
    },
    RecompControlSpec {
        id: 1340,
        class_name: "BUTTON",
        text: "Show &Bookmark",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 17,
        y: 53,
        cx: 90,
        cy: 8,
    },
    RecompControlSpec {
        id: 1343,
        class_name: "BUTTON",
        text: "Show E&xit Button",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 17,
        y: 79,
        cx: 80,
        cy: 9,
    },
    RecompControlSpec {
        id: 1341,
        class_name: "BUTTON",
        text: "Show S&tatus bar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 17,
        y: 39,
        cx: 69,
        cy: 10,
    },
    RecompControlSpec {
        id: 1342,
        class_name: "BUTTON",
        text: "Show &Menu bar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 17,
        y: 66,
        cx: 65,
        cy: 10,
    },
    RecompControlSpec {
        id: 1335,
        class_name: "BUTTON",
        text: "Full Screen Appearance",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 136,
        cx: 298,
        cy: 36,
    },
    RecompControlSpec {
        id: 1339,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0108,
        ex_style: 0x0000_0001,
        x: 61,
        y: 152,
        cx: 13,
        cy: 11,
    },
    RecompControlSpec {
        id: 1338,
        class_name: "STATIC",
        text: "Background:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 17,
        y: 153,
        cx: 44,
        cy: 11,
    },
    RecompControlSpec {
        id: 1344,
        class_name: "BUTTON",
        text: "&One page at a time",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 17,
        y: 92,
        cx: 80,
        cy: 9,
    },
    RecompControlSpec {
        id: 1345,
        class_name: "BUTTON",
        text: "Le&ft click to go forward one page; right click to go back one page",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 17,
        y: 106,
        cx: 268,
        cy: 9,
    },
];

pub const DLG_842: RecompDialogSpec = RecompDialogSpec {
    res_id: 842,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 319,
    cy: 229,
    controls: DLG_842_CONTROLS,
};

pub const DLG_843_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 140,
        y: 120,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1227,
        class_name: "STATIC",
        text: "Thanks for using Foxit Reader ! ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 33,
        y: 10,
        cx: 265,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 33,
        y: 104,
        cx: 262,
        cy: 10,
    },
    RecompControlSpec {
        id: 1065,
        class_name: "STATIC",
        text: "The license key of Foxit Reader Pro Pack purchased before %s is not supported by the new version 2.1. Please check if you purchased it before %s. ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 33,
        y: 27,
        cx: 258,
        cy: 25,
    },
    RecompControlSpec {
        id: 1359,
        class_name: "STATIC",
        text: "You may choose to stay with your old version or upgrade to the new version. ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 33,
        y: 59,
        cx: 260,
        cy: 10,
    },
    RecompControlSpec {
        id: 1358,
        class_name: "STATIC",
        text: "If you decide to upgrade to the new version, you have to purchase an upgrade license. Please visit our webstore at www.foxitsoftware.com to order it online or write to sales@foxitsoftware.com for more information.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 33,
        y: 71,
        cx: 259,
        cy: 27,
    },
];

pub const DLG_843: RecompDialogSpec = RecompDialogSpec {
    res_id: 843,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 318,
    cy: 139,
    controls: DLG_843_CONTROLS,
};

pub const DLG_844_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1347,
        class_name: "BUTTON",
        text: "&Show file download dialog ",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 26,
        cx: 103,
        cy: 10,
    },
    RecompControlSpec {
        id: 1348,
        class_name: "BUTTON",
        text: "Web Browser Options",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 8,
        y: 11,
        cx: 297,
        cy: 54,
    },
    RecompControlSpec {
        id: 1349,
        class_name: "BUTTON",
        text: "&Display PDF in Browser",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 16,
        y: 43,
        cx: 89,
        cy: 10,
    },
];

pub const DLG_844: RecompDialogSpec = RecompDialogSpec {
    res_id: 844,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 313,
    cy: 232,
    controls: DLG_844_CONTROLS,
};

pub const DLG_849_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 164,
        y: 122,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1245,
        class_name: "STATIC",
        text: "Thanks  for  using  Foxit  Reader.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 314,
        cy: 8,
    },
    RecompControlSpec {
        id: 1246,
        class_name: "STATIC",
        text: "The  feature  you  want  to  use  now,  is  a  part  of  Foxit Form Designer.  You  can  still  use  it  here,  however,  if  you  want  to  save  the  PDF  file,  the  modified  pages  will  contain  some  evaluation  marks.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 26,
        cx: 328,
        cy: 32,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 32,
        y: 106,
        cx: 332,
        cy: 10,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "When you purchase Foxit Form Designer, you will be able to get rid of those evaluation marks easily.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 58,
        cx: 329,
        cy: 16,
    },
    RecompControlSpec {
        id: 1270,
        class_name: "STATIC",
        text: "Please visit (www.foxitsoftware.com) for details on how to purchase licenses for Foxit Form Designer  or get it for free from our free offer promotion at (www.foxitsoftware.com/freeoffer).",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 74,
        cx: 332,
        cy: 24,
    },
];

pub const DLG_849: RecompDialogSpec = RecompDialogSpec {
    res_id: 849,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 371,
    cy: 142,
    controls: DLG_849_CONTROLS,
};

pub const DLG_851_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 164,
        y: 112,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1245,
        class_name: "STATIC",
        text: "Thanks  for  using  Foxit  Reader.  ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 324,
        cy: 8,
    },
    RecompControlSpec {
        id: 1246,
        class_name: "STATIC",
        text: "You have modified this document, you can save it here, however, since you don't have a separate license for Foxit Form Designer, the modified pages will contain some evaluation marks.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 26,
        cx: 328,
        cy: 24,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 32,
        y: 96,
        cx: 303,
        cy: 10,
    },
    RecompControlSpec {
        id: 1228,
        class_name: "STATIC",
        text: "You can delete those marks later when you purchase and install a license for Foxit Form Designer.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 50,
        cx: 329,
        cy: 16,
    },
    RecompControlSpec {
        id: 1270,
        class_name: "STATIC",
        text: "Please visit (www.foxitsoftware.com) for details on how to purchase licenses for Foxit Form Designer  or get it for free from our free offer promotion at (www.foxitsoftware.com/freeoffer).",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 66,
        cx: 332,
        cy: 24,
    },
];

pub const DLG_851: RecompDialogSpec = RecompDialogSpec {
    res_id: 851,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 371,
    cy: 130,
    controls: DLG_851_CONTROLS,
};

pub const DLG_852_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 200,
        y: 50,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#254",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 1360,
        class_name: "STATIC",
        text: "Please select the toolbar setting.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 32,
        y: 8,
        cx: 208,
        cy: 8,
    },
    RecompControlSpec {
        id: 1351,
        class_name: "BUTTON",
        text: "Basic Viewing Setting",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 43,
        y: 24,
        cx: 134,
        cy: 10,
    },
    RecompControlSpec {
        id: 1352,
        class_name: "BUTTON",
        text: "Full Featured Setting",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 43,
        y: 37,
        cx: 128,
        cy: 10,
    },
];

pub const DLG_852: RecompDialogSpec = RecompDialogSpec {
    res_id: 852,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 247,
    cy: 70,
    controls: DLG_852_CONTROLS,
};

pub const DLG_853_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 208,
        y: 22,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1363,
        class_name: "msctls_progress32",
        text: "Progress1",
        style: 0x5080_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 24,
        cx: 188,
        cy: 8,
    },
    RecompControlSpec {
        id: 1255,
        class_name: "STATIC",
        text: "Remove...",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 40,
        cx: 185,
        cy: 8,
    },
];

pub const DLG_853: RecompDialogSpec = RecompDialogSpec {
    res_id: 853,
    title: "Progress",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 255,
    cy: 50,
    controls: DLG_853_CONTROLS,
};

pub const DLG_866_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1367,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0020,
        x: 0,
        y: 30,
        cx: 90,
        cy: 25,
    },
    RecompControlSpec {
        id: 1368,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0020,
        x: 0,
        y: 56,
        cx: 89,
        cy: 25,
    },
    RecompControlSpec {
        id: 1369,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0020,
        x: 0,
        y: 83,
        cx: 89,
        cy: 26,
    },
    RecompControlSpec {
        id: 1370,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0020,
        x: 0,
        y: 110,
        cx: 87,
        cy: 27,
    },
    RecompControlSpec {
        id: 1373,
        class_name: "STATIC",
        text: "Static",
        style: 0x5002_0000,
        ex_style: 0x0000_0020,
        x: 97,
        y: 32,
        cx: 233,
        cy: 164,
    },
    RecompControlSpec {
        id: 1366,
        class_name: "STATIC",
        text: "#867",
        style: 0x5000_000E,
        ex_style: 0x0000_0000,
        x: 0,
        y: 0,
        cx: 371,
        cy: 229,
    },
];

pub const DLG_866: RecompDialogSpec = RecompDialogSpec {
    res_id: 866,
    title: "关于福昕软件",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 333,
    cy: 198,
    controls: DLG_866_CONTROLS,
};

pub const DLG_875_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 240,
        y: 334,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 298,
        y: 334,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1369,
        class_name: "SysTabControl32",
        text: "Tab1",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 348,
        cy: 317,
    },
];

pub const DLG_875: RecompDialogSpec = RecompDialogSpec {
    res_id: 875,
    title: "Document Properties",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 362,
    cy: 355,
    controls: DLG_875_CONTROLS,
};

pub const DLG_876_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1371,
        class_name: "SysTreeView32",
        text: "Tree1",
        style: 0x5081_1005,
        ex_style: 0x0000_0000,
        x: 14,
        y: 21,
        cx: 318,
        cy: 221,
    },
    RecompControlSpec {
        id: 1372,
        class_name: "BUTTON",
        text: "Fonts Used in this Document",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 334,
        cy: 260,
    },
];

pub const DLG_876: RecompDialogSpec = RecompDialogSpec {
    res_id: 876,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 348,
    cy: 298,
    controls: DLG_876_CONTROLS,
};

pub const DLG_878_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 157,
        y: 217,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 208,
        y: 217,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1378,
        class_name: "SysTreeView32",
        text: "Tree1",
        style: 0x5081_1180,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 251,
        cy: 205,
    },
];

pub const DLG_878: RecompDialogSpec = RecompDialogSpec {
    res_id: 878,
    title: "More Tools...",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 265,
    cy: 238,
    controls: DLG_878_CONTROLS,
};

pub const DLG_879_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Close Tabs",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 93,
        y: 47,
        cx: 50,
        cy: 12,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 155,
        y: 47,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#794",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1379,
        class_name: "STATIC",
        text: "Do you want to close all tabs?",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 36,
        y: 15,
        cx: 155,
        cy: 15,
    },
    RecompControlSpec {
        id: 17001,
        class_name: "BUTTON",
        text: "Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 45,
        y: 28,
        cx: 150,
        cy: 13,
    },
];

pub const DLG_879: RecompDialogSpec = RecompDialogSpec {
    res_id: 879,
    title: "Foxit Reader",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 220,
    cy: 66,
    controls: DLG_879_CONTROLS,
};

pub const DLG_889_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 62,
        y: 221,
        cx: 38,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 120,
        y: 221,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: 1167,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B1_0101,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 204,
        cy: 208,
    },
];

pub const DLG_889: RecompDialogSpec = RecompDialogSpec {
    res_id: 889,
    title: "All Documents",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 218,
    cy: 242,
    controls: DLG_889_CONTROLS,
};

pub const DLG_890_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 173,
        y: 65,
        cx: 47,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 173,
        y: 82,
        cx: 47,
        cy: 14,
    },
    RecompControlSpec {
        id: 1384,
        class_name: "STATIC",
        text: "&Width:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 22,
        y: 20,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 1385,
        class_name: "STATIC",
        text: "&Height:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 22,
        y: 44,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: 1386,
        class_name: "STATIC",
        text: "Pa&ge number:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 22,
        y: 68,
        cx: 45,
        cy: 10,
    },
    RecompControlSpec {
        id: 1387,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_2084,
        ex_style: 0x0000_0000,
        x: 55,
        y: 19,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 1388,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_2084,
        ex_style: 0x0000_0000,
        x: 55,
        y: 43,
        cx: 37,
        cy: 12,
    },
    RecompControlSpec {
        id: 1389,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 76,
        y: 67,
        cx: 37,
        cy: 12,
    },
    RecompControlSpec {
        id: 1390,
        class_name: "STATIC",
        text: "points",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 101,
        y: 21,
        cx: 35,
        cy: 8,
    },
    RecompControlSpec {
        id: 1391,
        class_name: "STATIC",
        text: "points",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 102,
        y: 44,
        cx: 35,
        cy: 8,
    },
];

pub const DLG_890: RecompDialogSpec = RecompDialogSpec {
    res_id: 890,
    title: "new page attribute",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 234,
    cy: 108,
    controls: DLG_890_CONTROLS,
};

pub const DLG_897_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 270,
        y: 53,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1397,
        class_name: "BUTTON",
        text: "Updater",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 313,
        cy: 43,
    },
    RecompControlSpec {
        id: 1376,
        class_name: "BUTTON",
        text: "Automatically check for Foxit updates:",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 14,
        y: 17,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: 1405,
        class_name: "BUTTON",
        text: "Each &week",
        style: 0x5002_0009,
        ex_style: 0x0000_0000,
        x: 25,
        y: 32,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 1406,
        class_name: "BUTTON",
        text: "Each &month",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 97,
        y: 32,
        cx: 64,
        cy: 12,
    },
];

pub const DLG_897: RecompDialogSpec = RecompDialogSpec {
    res_id: 897,
    title: "Foxit Updater Preferences",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 327,
    cy: 74,
    controls: DLG_897_CONTROLS,
};

pub const DLG_905_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1410,
        class_name: "BUTTON",
        text: "JavaScript",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 300,
        cy: 29,
    },
    RecompControlSpec {
        id: 1376,
        class_name: "BUTTON",
        text: "&Enable &JavaScript Actions",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 19,
        cx: 278,
        cy: 11,
    },
];

pub const DLG_905: RecompDialogSpec = RecompDialogSpec {
    res_id: 905,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 314,
    cy: 290,
    controls: DLG_905_CONTROLS,
};

pub const DLG_917_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Open",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 162,
        y: 108,
        cx: 50,
        cy: 13,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Do Not Open",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 222,
        y: 108,
        cx: 55,
        cy: 13,
    },
    RecompControlSpec {
        id: 1417,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 35,
        y: 10,
        cx: 244,
        cy: 43,
    },
    RecompControlSpec {
        id: 1418,
        class_name: "STATIC",
        text: "#562",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 17,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1419,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_0844,
        ex_style: 0x0000_0000,
        x: 43,
        y: 61,
        cx: 227,
        cy: 26,
    },
    RecompControlSpec {
        id: 1420,
        class_name: "STATIC",
        text: "File:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 70,
        cx: 26,
        cy: 12,
    },
    RecompControlSpec {
        id: 1376,
        class_name: "BUTTON",
        text: "Do &not show this message again ",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 11,
        y: 97,
        cx: 134,
        cy: 12,
    },
];

pub const DLG_917: RecompDialogSpec = RecompDialogSpec {
    res_id: 917,
    title: "Launch File",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C0_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 285,
    cy: 132,
    controls: DLG_917_CONTROLS,
};

pub const DLG_14201_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Play",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 187,
        y: 113,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 267,
        y: 113,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 14200,
        class_name: "STATIC",
        text: "Multimedia content has been opened.  Please decide whether to play content now and set  option for what to do when you open this document in future.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 19,
        y: 14,
        cx: 314,
        cy: 24,
    },
    RecompControlSpec {
        id: 14201,
        class_name: "BUTTON",
        text: "Play the multimedia this one time",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 19,
        y: 41,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: 14202,
        class_name: "BUTTON",
        text: "Play the multimedia content  and add this document to my  list of trusted documents",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 19,
        y: 65,
        cx: 284,
        cy: 10,
    },
    RecompControlSpec {
        id: 14203,
        class_name: "BUTTON",
        text: "Use current settings as default",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 19,
        y: 89,
        cx: 278,
        cy: 10,
    },
];

pub const DLG_14201: RecompDialogSpec = RecompDialogSpec {
    res_id: 14201,
    title: "Multimedia Content",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 350,
    cy: 145,
    controls: DLG_14201_CONTROLS,
};

pub const DLG_14202_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1411,
        class_name: "BUTTON",
        text: "Viewing comments",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 300,
        cy: 32,
    },
    RecompControlSpec {
        id: 1412,
        class_name: "STATIC",
        text: "Pop-up &Opacity:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 19,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: 1300,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0082,
        ex_style: 0x0000_0000,
        x: 85,
        y: 18,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1304,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x5001_0018,
        ex_style: 0x0000_0000,
        x: 136,
        y: 16,
        cx: 120,
        cy: 15,
    },
];

pub const DLG_14202: RecompDialogSpec = RecompDialogSpec {
    res_id: 14202,
    title: "",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x4000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 314,
    cy: 291,
    controls: DLG_14202_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_100,
    &DLG_130,
    &DLG_147,
    &DLG_150,
    &DLG_157,
    &DLG_158,
    &DLG_165,
    &DLG_189,
    &DLG_252,
    &DLG_274,
    &DLG_275,
    &DLG_276,
    &DLG_278,
    &DLG_300,
    &DLG_530,
    &DLG_672,
    &DLG_673,
    &DLG_708,
    &DLG_723,
    &DLG_727,
    &DLG_778,
    &DLG_786,
    &DLG_787,
    &DLG_788,
    &DLG_791,
    &DLG_792,
    &DLG_793,
    &DLG_796,
    &DLG_797,
    &DLG_810,
    &DLG_812,
    &DLG_813,
    &DLG_814,
    &DLG_815,
    &DLG_816,
    &DLG_819,
    &DLG_838,
    &DLG_839,
    &DLG_842,
    &DLG_843,
    &DLG_844,
    &DLG_849,
    &DLG_851,
    &DLG_852,
    &DLG_853,
    &DLG_866,
    &DLG_875,
    &DLG_876,
    &DLG_878,
    &DLG_879,
    &DLG_889,
    &DLG_890,
    &DLG_897,
    &DLG_905,
    &DLG_917,
    &DLG_14201,
    &DLG_14202,
];

pub const MENU_128: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 57601, flags: 0x0000, text: "&Open...\tCtrl+O", children: &[] },
            RecompMenuItem { id: 33111, flags: 0x0000, text: "Con&vert to PDF...", children: &[] },
            RecompMenuItem { id: 57602, flags: 0x0000, text: "&Close\tCtrl+W", children: &[] },
            RecompMenuItem { id: 57603, flags: 0x0000, text: "Save\tCtrl+S", children: &[] },
            RecompMenuItem { id: 32932, flags: 0x0000, text: "Save &As...\tCtrl+Shift+S", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33055, flags: 0x0000, text: "Emai&l...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57607, flags: 0x0000, text: "&Print...\tCtrl+P", children: &[] },
            RecompMenuItem { id: 57606, flags: 0x0000, text: "P&rint Setup...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57616, flags: 0x0000, text: "Recent File", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32776, flags: 0x0000, text: "Proper&ties...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57665, flags: 0x0080, text: "E&xit\tCtrl+Q", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 33112, flags: 0x0000, text: "&Modify Content...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57634, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 57636, flags: 0x0000, text: "&Find Text...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 32903, flags: 0x0000, text: "Find &Next\tF3", children: &[] },
            RecompMenuItem { id: 33170, flags: 0x0000, text: "Search...\tCtrl+Shift+F", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32985, flags: 0x0080, text: "&Preferences...\tCtrl+K", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 32783, flags: 0x0000, text: "&Full Screen\tF11", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32787, flags: 0x0000, text: "Zoom &In\tCtrl+Num +", children: &[] },
            RecompMenuItem { id: 32788, flags: 0x0000, text: "Zoom &Out\tCtrl+Num -", children: &[] },
            RecompMenuItem { id: 32789, flags: 0x0000, text: "Zoom &To...\tCtrl+M", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32790, flags: 0x0000, text: "A&ctual Size\tCtrl+1", children: &[] },
            RecompMenuItem { id: 32791, flags: 0x0000, text: "Fit &Page\tCtrl+2", children: &[] },
            RecompMenuItem { id: 32792, flags: 0x0000, text: "Fit &Width\tCtrl+3", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Page La&yout",
                children: &[
                    RecompMenuItem { id: 32925, flags: 0x0000, text: "Sin&gle Page", children: &[] },
                    RecompMenuItem { id: 32926, flags: 0x0000, text: "&Continuous", children: &[] },
                    RecompMenuItem { id: 32938, flags: 0x0000, text: "&Facing", children: &[] },
                    RecompMenuItem { id: 32939, flags: 0x0000, text: "Con&tinuous Facing", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33172, flags: 0x0080, text: "Show Co&ver Page During  Facing", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Rotate &View",
                children: &[
                    RecompMenuItem { id: 32935, flags: 0x0000, text: "&Clockwise\tCtrl+Shift+Plus", children: &[] },
                    RecompMenuItem { id: 32941, flags: 0x0080, text: "Counterclock&wise\tCtrl+Shift+Minus", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32942, flags: 0x0000, text: "&Reverse View", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33167, flags: 0x0000, text: "Rul&ers\tCtrl+R", children: &[] },
            RecompMenuItem { id: 33168, flags: 0x0000, text: "&Guides", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32930, flags: 0x0000, text: "&Advertisement", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33134, flags: 0x0000, text: "Hide Document &Message Bar", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Too&lbars",
                children: &[
                    RecompMenuItem { id: 33043, flags: 0x0000, text: "&File", children: &[] },
                    RecompMenuItem { id: 33044, flags: 0x0000, text: "Na&vigation", children: &[] },
                    RecompMenuItem { id: 33045, flags: 0x0000, text: "Rotate Vie&w", children: &[] },
                    RecompMenuItem { id: 33046, flags: 0x0000, text: "&Zoom", children: &[] },
                    RecompMenuItem { id: 33042, flags: 0x0000, text: "Ba&sic", children: &[] },
                    RecompMenuItem { id: 33065, flags: 0x0000, text: "Te&xt Viewer", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33048, flags: 0x0000, text: "&Default Toolbars\tAlt+F8", children: &[] },
                    RecompMenuItem { id: 33053, flags: 0x0080, text: "Hide Toolbars\tF8", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Navigation Panels",
                children: &[
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33179, flags: 0x0000, text: "S&how Navigation Panel Buttons\tF4", children: &[] },
                    RecompMenuItem { id: 33181, flags: 0x0080, text: "Doc&k All Panels", children: &[] },
                ],
            },
            RecompMenuItem { id: 32898, flags: 0x0000, text: "&Menu Bar\tF9", children: &[] },
            RecompMenuItem { id: 59393, flags: 0x0000, text: "&Status Bar", children: &[] },
            RecompMenuItem { id: 33171, flags: 0x0080, text: "A&utoScroll\t\tCtrl+Shift+H", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Language",
        children: &[
            RecompMenuItem { id: 40801, flags: 0x0080, text: "&Default", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Document",
        children: &[
            RecompMenuItem { id: 32777, flags: 0x0000, text: "&First Page\tHome", children: &[] },
            RecompMenuItem { id: 32778, flags: 0x0000, text: "&Previous Page\tLeft Arrow", children: &[] },
            RecompMenuItem { id: 32779, flags: 0x0000, text: "&Next Page\tRight Arrow", children: &[] },
            RecompMenuItem { id: 32780, flags: 0x0000, text: "&Last Page\tEnd", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33097, flags: 0x0000, text: "Previous &View\tAlt+Left Arrow ", children: &[] },
            RecompMenuItem { id: 33098, flags: 0x0000, text: "Next Vie&w\tAlt+Right Arrow", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32781, flags: 0x0080, text: "&Go to Page...\tCtrl+Shift+N", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Tools",
        children: &[
            RecompMenuItem { id: 32784, flags: 0x0000, text: "&Hand Tool\tAlt+3", children: &[] },
            RecompMenuItem { id: 32977, flags: 0x0000, text: "Se&lect Text\tAlt+6", children: &[] },
            RecompMenuItem { id: 32987, flags: 0x0000, text: "&Snapshot\tAlt+7", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32793, flags: 0x0000, text: "Text &Viewer\tAlt+9", children: &[] },
            RecompMenuItem { id: 32797, flags: 0x0000, text: "&Funcy\tAlt+0", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0090,
                text: "Zoom Tools",
                children: &[
                    RecompMenuItem { id: 32785, flags: 0x0000, text: "Zoom &Out Tool\tAlt+4", children: &[] },
                    RecompMenuItem { id: 32786, flags: 0x0080, text: "Zoom &In Tool \tAlt+5", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Advanced",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Comments Utilities",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "&Export comments data",
                        children: &[
                            RecompMenuItem { id: 33137, flags: 0x0000, text: "To &form data file (FDF) ...", children: &[] },
                            RecompMenuItem { id: 33138, flags: 0x0080, text: "To &E-mail address ...", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 33139, flags: 0x0080, text: "&Import comments data ...", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33118, flags: 0x0000, text: "JavaScript &Console...", children: &[] },
            RecompMenuItem { id: 33117, flags: 0x0000, text: "&Document Javascript...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0090,
                text: "&Form Utilities",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "&Export form data",
                        children: &[
                            RecompMenuItem { id: 33132, flags: 0x0000, text: "To &form data file (FDF) ...", children: &[] },
                            RecompMenuItem { id: 33133, flags: 0x0080, text: "To &E-mail address ...", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 33120, flags: 0x0000, text: "&Import form data ...", children: &[] },
                    RecompMenuItem { id: 33121, flags: 0x0000, text: "&Reset form ...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33122, flags: 0x0000, text: "Set calculation order ...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33135, flags: 0x0080, text: "Always &Hide Document Message Bar", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Window",
        children: &[
            RecompMenuItem { id: 57648, flags: 0x0000, text: "&New Window", children: &[] },
            RecompMenuItem { id: 57650, flags: 0x0000, text: "&Cascade", children: &[] },
            RecompMenuItem { id: 57651, flags: 0x0000, text: "&Tile", children: &[] },
            RecompMenuItem { id: 57649, flags: 0x0000, text: "&Arrange Icons", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33169, flags: 0x0000, text: "Cl&ose", children: &[] },
            RecompMenuItem { id: 32795, flags: 0x0080, text: "Close Al&l\tCtrl+Shift+W", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 32969, flags: 0x0000, text: "&Set to Default PDF Reader", children: &[] },
            RecompMenuItem { id: 33141, flags: 0x0000, text: "Install &License Key", children: &[] },
            RecompMenuItem { id: 33116, flags: 0x0000, text: "&Check for Updates Now...", children: &[] },
            RecompMenuItem { id: 33136, flags: 0x0000, text: "&Install Updates...", children: &[] },
            RecompMenuItem { id: 33153, flags: 0x0000, text: "&Remove Evaluation Marks", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33191, flags: 0x0000, text: "&User manual", children: &[] },
            RecompMenuItem { id: 33192, flags: 0x0000, text: "C&ommandline help...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33174, flags: 0x0000, text: "&Free offers", children: &[] },
            RecompMenuItem { id: 33146, flags: 0x0000, text: "&Ticket Support", children: &[] },
            RecompMenuItem { id: 32774, flags: 0x0000, text: "Foxit Software &Home Page", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57664, flags: 0x0080, text: "&About Foxit Reader...", children: &[] },
        ],
    },
];

pub const MENU_129: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 57601, flags: 0x0000, text: "&Open...\tCtrl+O", children: &[] },
            RecompMenuItem { id: 33111, flags: 0x0000, text: "Con&vert to PDF...", children: &[] },
            RecompMenuItem { id: 57602, flags: 0x0000, text: "&Close\tCtrl+W", children: &[] },
            RecompMenuItem { id: 57603, flags: 0x0000, text: "Save\tCtrl+S", children: &[] },
            RecompMenuItem { id: 32932, flags: 0x0000, text: "Save &As...\tCtrl+Shift+S", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33055, flags: 0x0000, text: "Emai&l...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57607, flags: 0x0000, text: "&Print...\tCtrl+P", children: &[] },
            RecompMenuItem { id: 57606, flags: 0x0000, text: "P&rint Setup...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57616, flags: 0x0000, text: "Recent File", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32776, flags: 0x0000, text: "Proper&ties...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57665, flags: 0x0080, text: "E&xit\tCtrl+Q", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 33112, flags: 0x0000, text: "&Modify Content...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57634, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 57636, flags: 0x0000, text: "&Find Text...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 32903, flags: 0x0000, text: "Find &Next\tF3", children: &[] },
            RecompMenuItem { id: 33170, flags: 0x0000, text: "Search...\tCtrl+Shift+F", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32985, flags: 0x0080, text: "&Preferences...\tCtrl+K", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 32783, flags: 0x0000, text: "&Full Screen\tF11", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32787, flags: 0x0000, text: "Zoom &In\tCtrl+Num +", children: &[] },
            RecompMenuItem { id: 32788, flags: 0x0000, text: "Zoom &Out\tCtrl+Num -", children: &[] },
            RecompMenuItem { id: 32789, flags: 0x0000, text: "Zoom &To...\tCtrl+M", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32790, flags: 0x0000, text: "A&ctual Size\tCtrl+1", children: &[] },
            RecompMenuItem { id: 32791, flags: 0x0000, text: "Fit &Page\tCtrl+2", children: &[] },
            RecompMenuItem { id: 32792, flags: 0x0000, text: "Fit &Width\tCtrl+3", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Page La&yout",
                children: &[
                    RecompMenuItem { id: 32925, flags: 0x0000, text: "Sin&gle Page", children: &[] },
                    RecompMenuItem { id: 32926, flags: 0x0000, text: "&Continuous", children: &[] },
                    RecompMenuItem { id: 32938, flags: 0x0000, text: "&Facing", children: &[] },
                    RecompMenuItem { id: 32939, flags: 0x0000, text: "Con&tinuous Facing", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33172, flags: 0x0080, text: "Show Co&ver Page During Facing", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Rotate &View",
                children: &[
                    RecompMenuItem { id: 32935, flags: 0x0000, text: "&Clockwise\tCtrl+Shift+Plus", children: &[] },
                    RecompMenuItem { id: 32941, flags: 0x0080, text: "Counterclock&wise\tCtrl+Shift+Minus", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32942, flags: 0x0000, text: "&Reverse View", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33167, flags: 0x0000, text: "Rul&ers\tCtrl+R", children: &[] },
            RecompMenuItem { id: 33168, flags: 0x0000, text: "&Guides", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32930, flags: 0x0000, text: "&Advertisement", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33134, flags: 0x0000, text: "Hide Document &Message Bar", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Too&lbars",
                children: &[
                    RecompMenuItem { id: 33043, flags: 0x0000, text: "&File", children: &[] },
                    RecompMenuItem { id: 33044, flags: 0x0000, text: "Na&vigation", children: &[] },
                    RecompMenuItem { id: 33045, flags: 0x0000, text: "Rotate Vie&w", children: &[] },
                    RecompMenuItem { id: 33046, flags: 0x0000, text: "&Zoom", children: &[] },
                    RecompMenuItem { id: 33042, flags: 0x0000, text: "Ba&sic", children: &[] },
                    RecompMenuItem { id: 33104, flags: 0x0000, text: "&Help", children: &[] },
                    RecompMenuItem { id: 33065, flags: 0x0000, text: "Te&xt Viewer", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33048, flags: 0x0000, text: "&Reset Toolbars\tAlt+F8", children: &[] },
                    RecompMenuItem { id: 33049, flags: 0x0000, text: "&Dock All Toolbars\tCtrl+F8", children: &[] },
                    RecompMenuItem { id: 33053, flags: 0x0080, text: "Hide Toolbars\tF8", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Navigation Panels",
                children: &[
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33179, flags: 0x0000, text: "S&how Navigation Panel\tF4", children: &[] },
                    RecompMenuItem { id: 33181, flags: 0x0080, text: "Doc&k All Panels", children: &[] },
                ],
            },
            RecompMenuItem { id: 32898, flags: 0x0000, text: "&Menu Bar\tF9", children: &[] },
            RecompMenuItem { id: 59393, flags: 0x0000, text: "&Status Bar", children: &[] },
            RecompMenuItem { id: 33171, flags: 0x0080, text: "A&utoScroll\t\tCtrl+Shift+H", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Language",
        children: &[
            RecompMenuItem { id: 40801, flags: 0x0080, text: "&Default", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Document",
        children: &[
            RecompMenuItem { id: 32777, flags: 0x0000, text: "&First Page\tHome", children: &[] },
            RecompMenuItem { id: 32778, flags: 0x0000, text: "&Previous Page\tLeft Arrow", children: &[] },
            RecompMenuItem { id: 32779, flags: 0x0000, text: "&Next Page\tRight Arrow", children: &[] },
            RecompMenuItem { id: 32780, flags: 0x0000, text: "&Last Page\tEnd", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33097, flags: 0x0000, text: "Previous &View\tAlt+Left Arrow ", children: &[] },
            RecompMenuItem { id: 33098, flags: 0x0000, text: "Next Vie&w\tAlt+Right Arrow", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32781, flags: 0x0080, text: "&Go to Page...\tCtrl+Shift+N", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Tools",
        children: &[
            RecompMenuItem { id: 32784, flags: 0x0000, text: "&Hand Tool\tAlt+3", children: &[] },
            RecompMenuItem { id: 32977, flags: 0x0000, text: "Se&lect Text\tAlt+6", children: &[] },
            RecompMenuItem { id: 32987, flags: 0x0000, text: "&Snapshot\tAlt+7", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32793, flags: 0x0000, text: "Text &Viewer\tAlt+9", children: &[] },
            RecompMenuItem { id: 32797, flags: 0x0000, text: "&Funcy\tAlt+0", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0090,
                text: "Zoom Tools",
                children: &[
                    RecompMenuItem { id: 32785, flags: 0x0000, text: "Zoom &Out Tool\tAlt+4", children: &[] },
                    RecompMenuItem { id: 32786, flags: 0x0080, text: "Zoom &In Tool \tAlt+5", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Advanced",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Comments Utilities",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "&Export comments data",
                        children: &[
                            RecompMenuItem { id: 33137, flags: 0x0000, text: "To &form data file (FDF) ...", children: &[] },
                            RecompMenuItem { id: 33138, flags: 0x0080, text: "To &E-mail address ...", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 33139, flags: 0x0080, text: "&Import comments data ...", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33118, flags: 0x0000, text: "JavaScript &Console...", children: &[] },
            RecompMenuItem { id: 33117, flags: 0x0000, text: "Document Javascript...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0090,
                text: "&Form Utilities",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "&Export form data",
                        children: &[
                            RecompMenuItem { id: 33132, flags: 0x0000, text: "To &form data file (FDF) ...", children: &[] },
                            RecompMenuItem { id: 33133, flags: 0x0080, text: "To &E-mail address ...", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 33120, flags: 0x0000, text: "&Import form data from ...", children: &[] },
                    RecompMenuItem { id: 33121, flags: 0x0000, text: "&Reset form ...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33122, flags: 0x0000, text: "Set calculation order ...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33135, flags: 0x0080, text: "Always &Hide Document Message Bar", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Window",
        children: &[
            RecompMenuItem { id: 57648, flags: 0x0000, text: "&New Window", children: &[] },
            RecompMenuItem { id: 57650, flags: 0x0000, text: "&Cascade", children: &[] },
            RecompMenuItem { id: 57651, flags: 0x0000, text: "&Tile", children: &[] },
            RecompMenuItem { id: 57649, flags: 0x0000, text: "&Arrange Icons", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33169, flags: 0x0000, text: "Cl&ose", children: &[] },
            RecompMenuItem { id: 32795, flags: 0x0080, text: "Close Al&l\tCtrl+Shift+W", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 32969, flags: 0x0000, text: "&Set to Default PDF Reader", children: &[] },
            RecompMenuItem { id: 33141, flags: 0x0000, text: "Install &License Key", children: &[] },
            RecompMenuItem { id: 33116, flags: 0x0000, text: "&Check for Updates Now...", children: &[] },
            RecompMenuItem { id: 33136, flags: 0x0000, text: "&Install Updates...", children: &[] },
            RecompMenuItem { id: 33153, flags: 0x0000, text: "&Remove Evaluation Marks", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33174, flags: 0x0000, text: "&Free offers", children: &[] },
            RecompMenuItem { id: 33146, flags: 0x0000, text: "&Ticket Support", children: &[] },
            RecompMenuItem { id: 32774, flags: 0x0000, text: "Foxit Software &Home Page", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57664, flags: 0x0080, text: "&About Foxit Reader...", children: &[] },
        ],
    },
];

pub const MENU_130: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 57601, flags: 0x0000, text: "&Open...\tCtrl+O", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Create PDF",
                children: &[
                    RecompMenuItem { id: 33111, flags: 0x0000, text: "Con&vert to PDF...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33187, flags: 0x0080, text: "From &Blank Page", children: &[] },
                ],
            },
            RecompMenuItem { id: 57602, flags: 0x0000, text: "&Close\tCtrl+W", children: &[] },
            RecompMenuItem { id: 57603, flags: 0x0000, text: "Save\tCtrl+S", children: &[] },
            RecompMenuItem { id: 32932, flags: 0x0000, text: "Save &As...\tCtrl+Shift+S", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33055, flags: 0x0000, text: "Emai&l...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57607, flags: 0x0000, text: "&Print...\tCtrl+P", children: &[] },
            RecompMenuItem { id: 57606, flags: 0x0000, text: "P&rint Setup...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57616, flags: 0x0000, text: "Recent File", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32776, flags: 0x0000, text: "Proper&ties...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57665, flags: 0x0080, text: "E&xit\tCtrl+Q", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 33112, flags: 0x0000, text: "&Modify Content...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57634, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 57636, flags: 0x0000, text: "&Find Text...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 32903, flags: 0x0000, text: "Find &Next\tF3", children: &[] },
            RecompMenuItem { id: 33170, flags: 0x0000, text: "Search...\tShift+Ctrl+F", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32985, flags: 0x0080, text: "&Preferences...\tCtrl+K", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 32782, flags: 0x0000, text: "&Bookmark\tAlt+1", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32783, flags: 0x0000, text: "&Full Screen\tAlt+2", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32787, flags: 0x0000, text: "Zoom &In\tCtrl+Num +", children: &[] },
            RecompMenuItem { id: 32788, flags: 0x0000, text: "Zoom &Out\tCtrl+Num -", children: &[] },
            RecompMenuItem { id: 32789, flags: 0x0000, text: "Zoom &To...\tCtrl+M", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32790, flags: 0x0000, text: "&Actual Size\tCtrl+1", children: &[] },
            RecompMenuItem { id: 32791, flags: 0x0000, text: "Fit &Page\tCtrl+2", children: &[] },
            RecompMenuItem { id: 32792, flags: 0x0000, text: "Fit &Width\tCtrl+3", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Page La&yout",
                children: &[
                    RecompMenuItem { id: 32925, flags: 0x0000, text: "Sin&gle Page", children: &[] },
                    RecompMenuItem { id: 32926, flags: 0x0000, text: "&Continuous", children: &[] },
                    RecompMenuItem { id: 32938, flags: 0x0000, text: "&Facing", children: &[] },
                    RecompMenuItem { id: 32939, flags: 0x0000, text: "Con&tinuous Facing", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33172, flags: 0x0080, text: "Show Co&ver Page During Facing", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Rotate &View",
                children: &[
                    RecompMenuItem { id: 32935, flags: 0x0000, text: "&Clockwise\tShift+Ctrl+Plus", children: &[] },
                    RecompMenuItem { id: 32941, flags: 0x0080, text: "Counterclock&wise\tShift+Ctrl+Minus", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32942, flags: 0x0000, text: "&Reverse View", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33167, flags: 0x0000, text: "Rul&ers\tCtrl+R", children: &[] },
            RecompMenuItem { id: 33168, flags: 0x0000, text: "&Guides", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32930, flags: 0x0000, text: "&Advertisement", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33134, flags: 0x0000, text: "Hide Document &Message Bar", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Toolbars",
                children: &[
                    RecompMenuItem { id: 33043, flags: 0x0000, text: "&File", children: &[] },
                    RecompMenuItem { id: 33044, flags: 0x0000, text: "Na&vigation", children: &[] },
                    RecompMenuItem { id: 33045, flags: 0x0000, text: "Rotate Vie&w", children: &[] },
                    RecompMenuItem { id: 33046, flags: 0x0000, text: "&Zoom", children: &[] },
                    RecompMenuItem { id: 33042, flags: 0x0000, text: "Ba&sic", children: &[] },
                    RecompMenuItem { id: 33104, flags: 0x0000, text: "&Help", children: &[] },
                    RecompMenuItem { id: 33065, flags: 0x0000, text: "Te&xt Viewer", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33048, flags: 0x0000, text: "&Reset Toolbars\tAlt+F8", children: &[] },
                    RecompMenuItem { id: 33049, flags: 0x0000, text: "&Dock All Toolbars\tCtrl+F8", children: &[] },
                    RecompMenuItem { id: 33053, flags: 0x0080, text: "Hide Toolbars\tF8", children: &[] },
                ],
            },
            RecompMenuItem { id: 32898, flags: 0x0000, text: "&Menu Bar", children: &[] },
            RecompMenuItem { id: 59393, flags: 0x0000, text: "&Status Bar", children: &[] },
            RecompMenuItem { id: 33171, flags: 0x0080, text: "A&utoScroll\t\tShift+Ctrl+H", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Language",
        children: &[
            RecompMenuItem { id: 40801, flags: 0x0080, text: "&Default", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Document",
        children: &[
            RecompMenuItem { id: 32777, flags: 0x0000, text: "&First Page\tHome", children: &[] },
            RecompMenuItem { id: 32778, flags: 0x0000, text: "&Previous Page\tLeft Arrow", children: &[] },
            RecompMenuItem { id: 32779, flags: 0x0000, text: "&Next Page\tRight Arrow", children: &[] },
            RecompMenuItem { id: 32780, flags: 0x0000, text: "&Last Page\tEnd", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33097, flags: 0x0000, text: "Previous &View\tAlt+Left Arrow ", children: &[] },
            RecompMenuItem { id: 33098, flags: 0x0000, text: "Next Vie&w\tAlt+Right Arrow", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32781, flags: 0x0080, text: "&Go to Page...\tShift+Ctrl+N", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Tools",
        children: &[
            RecompMenuItem { id: 32784, flags: 0x0000, text: "&Hand Tool\tAlt+3", children: &[] },
            RecompMenuItem { id: 32977, flags: 0x0000, text: "Se&lect Text\tAlt+6", children: &[] },
            RecompMenuItem { id: 32987, flags: 0x0000, text: "&Snapshot\tAlt+7", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32793, flags: 0x0000, text: "Text &Viewer\tAlt+9", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0090,
                text: "Zoom Tools",
                children: &[
                    RecompMenuItem { id: 32785, flags: 0x0000, text: "Zoom &Out Tool\tAlt+4", children: &[] },
                    RecompMenuItem { id: 32786, flags: 0x0080, text: "Zoom &In Tool \tAlt+5", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Advanced",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Comments Utilities",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "&Export comments data",
                        children: &[
                            RecompMenuItem { id: 33137, flags: 0x0000, text: "To &form data file (FDF) ...", children: &[] },
                            RecompMenuItem { id: 33138, flags: 0x0080, text: "To &E-mail address ...", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 33139, flags: 0x0080, text: "&Import comments data ...", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33118, flags: 0x0000, text: "JavaScript &Console...", children: &[] },
            RecompMenuItem { id: 33117, flags: 0x0000, text: "Document Javascript...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0090,
                text: "&Form Utilities",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "&Export form data",
                        children: &[
                            RecompMenuItem { id: 33132, flags: 0x0000, text: "To &form data file (FDF) ...", children: &[] },
                            RecompMenuItem { id: 33133, flags: 0x0080, text: "To &E-mail address ...", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 33120, flags: 0x0000, text: "&Import form data from ...", children: &[] },
                    RecompMenuItem { id: 33121, flags: 0x0000, text: "&Reset form ...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33122, flags: 0x0000, text: "Set calculation order ...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33135, flags: 0x0080, text: "Always &Hide Document Message Bar", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Window",
        children: &[
            RecompMenuItem { id: 57648, flags: 0x0000, text: "&New Window", children: &[] },
            RecompMenuItem { id: 57650, flags: 0x0000, text: "&Cascade", children: &[] },
            RecompMenuItem { id: 57651, flags: 0x0000, text: "&Tile", children: &[] },
            RecompMenuItem { id: 57649, flags: 0x0000, text: "&Arrange Icons", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33169, flags: 0x0000, text: "Cl&ose", children: &[] },
            RecompMenuItem { id: 32795, flags: 0x0080, text: "Close Al&l\tCtrl+Shift+W", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 32969, flags: 0x0000, text: "&Set to Default PDF Reader", children: &[] },
            RecompMenuItem { id: 33141, flags: 0x0000, text: "Install &License Key", children: &[] },
            RecompMenuItem { id: 33116, flags: 0x0000, text: "&Check for Updates Now...", children: &[] },
            RecompMenuItem { id: 33136, flags: 0x0000, text: "&Install Updates...", children: &[] },
            RecompMenuItem { id: 33153, flags: 0x0000, text: "&Remove Evaluation Marks", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33174, flags: 0x0000, text: "&Free offers", children: &[] },
            RecompMenuItem { id: 33146, flags: 0x0000, text: "&Ticket Support", children: &[] },
            RecompMenuItem { id: 32774, flags: 0x0000, text: "Foxit Software &Home Page", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57664, flags: 0x0080, text: "&About Foxit Reader...", children: &[] },
        ],
    },
];

pub const MENU_159: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Bars",
        children: &[
            RecompMenuItem { id: 33043, flags: 0x0000, text: "&File", children: &[] },
            RecompMenuItem { id: 33044, flags: 0x0000, text: "Na&vigation", children: &[] },
            RecompMenuItem { id: 33045, flags: 0x0000, text: "Rotate Vie&w", children: &[] },
            RecompMenuItem { id: 33046, flags: 0x0000, text: "&Zoom", children: &[] },
            RecompMenuItem { id: 33042, flags: 0x0000, text: "Basi&c", children: &[] },
            RecompMenuItem { id: 33065, flags: 0x0000, text: "Te&xt Viewer", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33048, flags: 0x0000, text: "&Default Toolbars\tAlt+F8", children: &[] },
            RecompMenuItem { id: 33053, flags: 0x0000, text: "Hide Toolbars\tF8", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32930, flags: 0x0000, text: "&Advertisement", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33134, flags: 0x0000, text: "Hide Document Messa&ge Bar", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32898, flags: 0x0000, text: "&MenuBar", children: &[] },
            RecompMenuItem { id: 59393, flags: 0x0000, text: "&StatusBar", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33175, flags: 0x0080, text: "&More Tools...", children: &[] },
        ],
    },
];

pub const MENU_160: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "ZoomIn",
        children: &[
            RecompMenuItem { id: 33152, flags: 0x0000, text: "6400%", children: &[] },
            RecompMenuItem { id: 33151, flags: 0x0000, text: "3200%", children: &[] },
            RecompMenuItem { id: 32865, flags: 0x0000, text: "1600%", children: &[] },
            RecompMenuItem { id: 32866, flags: 0x0000, text: "800%", children: &[] },
            RecompMenuItem { id: 32867, flags: 0x0000, text: "400%", children: &[] },
            RecompMenuItem { id: 32868, flags: 0x0000, text: "200%", children: &[] },
            RecompMenuItem { id: 32869, flags: 0x0000, text: "150%", children: &[] },
            RecompMenuItem { id: 32870, flags: 0x0000, text: "125%", children: &[] },
            RecompMenuItem { id: 32871, flags: 0x0080, text: "100%", children: &[] },
        ],
    },
];

pub const MENU_161: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "ZoomOut",
        children: &[
            RecompMenuItem { id: 32871, flags: 0x0000, text: "100%", children: &[] },
            RecompMenuItem { id: 33148, flags: 0x0000, text: "75%", children: &[] },
            RecompMenuItem { id: 33149, flags: 0x0000, text: "66.67%", children: &[] },
            RecompMenuItem { id: 32873, flags: 0x0000, text: "50%", children: &[] },
            RecompMenuItem { id: 33150, flags: 0x0000, text: "33.33%", children: &[] },
            RecompMenuItem { id: 32874, flags: 0x0000, text: "25%", children: &[] },
            RecompMenuItem { id: 32875, flags: 0x0000, text: "12.5%", children: &[] },
            RecompMenuItem { id: 32876, flags: 0x0080, text: "8.33%", children: &[] },
        ],
    },
];

pub const MENU_163: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&View",
        children: &[
            RecompMenuItem { id: 32783, flags: 0x0000, text: "&Full Screen\tF11", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32787, flags: 0x0000, text: "Zoom &In\tCtrl+Num +", children: &[] },
            RecompMenuItem { id: 32788, flags: 0x0000, text: "Zoom &Out\tCtrl+Num -", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32790, flags: 0x0000, text: "&Actual Size\tCtrl+1", children: &[] },
            RecompMenuItem { id: 32791, flags: 0x0000, text: "Fit &Page\tCtrl+2", children: &[] },
            RecompMenuItem { id: 32792, flags: 0x0000, text: "Fit &Width\tCtrl+3", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32935, flags: 0x0000, text: "&Clockwise\tCtrl+Shift+Plus", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32942, flags: 0x0000, text: "&Reverse View", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33167, flags: 0x0000, text: "Rul&ers\tCtrl+R", children: &[] },
            RecompMenuItem { id: 33168, flags: 0x0000, text: "Guide&s", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33179, flags: 0x0080, text: "S&how Navigation Panel Buttons\tF4", children: &[] },
        ],
    },
];

pub const MENU_164: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Help",
        children: &[
            RecompMenuItem { id: 32969, flags: 0x0000, text: "&Set to Default PDF Reader", children: &[] },
            RecompMenuItem { id: 33141, flags: 0x0000, text: "Install License Key", children: &[] },
            RecompMenuItem { id: 33116, flags: 0x0000, text: "Check for Updates Now...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33146, flags: 0x0000, text: "&Ticket Support", children: &[] },
            RecompMenuItem { id: 32774, flags: 0x0000, text: "Foxit Software &Home Page", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57664, flags: 0x0080, text: "&About Foxit Reader...", children: &[] },
        ],
    },
];

pub const MENU_205: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 57601, flags: 0x0000, text: "&Open...\tCtrl+O", children: &[] },
            RecompMenuItem { id: 57602, flags: 0x0000, text: "&Close\tCtrl+W", children: &[] },
            RecompMenuItem { id: 57603, flags: 0x0000, text: "Save\tCtrl+S", children: &[] },
            RecompMenuItem { id: 32932, flags: 0x0000, text: "Save &As...\tCtrl+Shift+S", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57607, flags: 0x0000, text: "&Print...\tCtrl+P", children: &[] },
            RecompMenuItem { id: 57606, flags: 0x0000, text: "P&rint Setup...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57616, flags: 0x0000, text: "Recent File", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32776, flags: 0x0000, text: "Proper&ties...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57665, flags: 0x0080, text: "E&xit\tCtrl+Q", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 57634, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 57636, flags: 0x0000, text: "&Find Text...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 32903, flags: 0x0000, text: "Find &Next\tF3", children: &[] },
            RecompMenuItem { id: 33170, flags: 0x0000, text: "Search...\tShift+Ctrl+F", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32985, flags: 0x0080, text: "&Preferences...\tCtrl+K", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 32782, flags: 0x0000, text: "&Bookmark\tAlt+1", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32783, flags: 0x0000, text: "&Full Screen\tAlt+2", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32787, flags: 0x0000, text: "Zoom &In\tCtrl+Num +", children: &[] },
            RecompMenuItem { id: 32788, flags: 0x0000, text: "Zoom &Out\tCtrl+Num -", children: &[] },
            RecompMenuItem { id: 32789, flags: 0x0000, text: "Zoom &To...\tCtrl+M", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32790, flags: 0x0000, text: "&Actual Size\tCtrl+1", children: &[] },
            RecompMenuItem { id: 32791, flags: 0x0000, text: "Fit &Page\tCtrl+2", children: &[] },
            RecompMenuItem { id: 32792, flags: 0x0000, text: "Fit &Width\tCtrl+3", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Page La&yout",
                children: &[
                    RecompMenuItem { id: 32925, flags: 0x0000, text: "Sin&gle Page", children: &[] },
                    RecompMenuItem { id: 32926, flags: 0x0000, text: "&Continuous", children: &[] },
                    RecompMenuItem { id: 32938, flags: 0x0000, text: "&Facing", children: &[] },
                    RecompMenuItem { id: 32939, flags: 0x0080, text: "Con&tinuous Facing", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Rotate &View",
                children: &[
                    RecompMenuItem { id: 32935, flags: 0x0000, text: "&Clockwise\tCtrl+Shift+Plus", children: &[] },
                    RecompMenuItem { id: 32941, flags: 0x0080, text: "Counterclock&wise\tCtrl+Shift+Minus", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32942, flags: 0x0000, text: "&Reverse View", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32930, flags: 0x0000, text: "&Advertisement", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Toolbars",
                children: &[
                    RecompMenuItem { id: 33043, flags: 0x0000, text: "&File", children: &[] },
                    RecompMenuItem { id: 33044, flags: 0x0000, text: "Na&vigation", children: &[] },
                    RecompMenuItem { id: 33045, flags: 0x0000, text: "Rotate Vie&w", children: &[] },
                    RecompMenuItem { id: 33046, flags: 0x0000, text: "&Zoom", children: &[] },
                    RecompMenuItem { id: 33042, flags: 0x0000, text: "Ba&sic", children: &[] },
                    RecompMenuItem { id: 33104, flags: 0x0000, text: "&Help", children: &[] },
                    RecompMenuItem { id: 33065, flags: 0x0000, text: "Te&xt Viewer", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33048, flags: 0x0000, text: "&Reset Toolbars\tAlt+F8", children: &[] },
                    RecompMenuItem { id: 33049, flags: 0x0000, text: "&Dock All Toolbars\tCtrl+F8", children: &[] },
                    RecompMenuItem { id: 33053, flags: 0x0080, text: "Hide Toolbars\tF8", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Navigation Panels",
                children: &[
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33179, flags: 0x0000, text: "S&how Navigation Panel\tF4", children: &[] },
                    RecompMenuItem { id: 33180, flags: 0x0000, text: "Reset Panels", children: &[] },
                    RecompMenuItem { id: 33181, flags: 0x0080, text: "Doc&k All Panels", children: &[] },
                ],
            },
            RecompMenuItem { id: 32898, flags: 0x0000, text: "&Menu Bar", children: &[] },
            RecompMenuItem { id: 59393, flags: 0x0080, text: "&Status Bar", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Document",
        children: &[
            RecompMenuItem { id: 32777, flags: 0x0000, text: "&First Page\tHome", children: &[] },
            RecompMenuItem { id: 32778, flags: 0x0000, text: "&Previous Page\tLeft Arrow", children: &[] },
            RecompMenuItem { id: 32779, flags: 0x0000, text: "&Next Page\tRight Arrow", children: &[] },
            RecompMenuItem { id: 32780, flags: 0x0000, text: "&Last Page\tEnd", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33097, flags: 0x0000, text: "Previous &View\tAlt+Left Arrow ", children: &[] },
            RecompMenuItem { id: 33098, flags: 0x0000, text: "Next Vie&w\tAlt+Right Arrow", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32781, flags: 0x0080, text: "&Go to Page...\tCtrl+Shift+N", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Tools",
        children: &[
            RecompMenuItem { id: 32784, flags: 0x0000, text: "&Hand Tool\tAlt+3", children: &[] },
            RecompMenuItem { id: 32785, flags: 0x0000, text: "Zoom &Out Tool\tAlt+4", children: &[] },
            RecompMenuItem { id: 32786, flags: 0x0000, text: "Zoom &In Tool \tAlt+5", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32977, flags: 0x0000, text: "Se&lect Text\tAlt+6", children: &[] },
            RecompMenuItem { id: 32987, flags: 0x0000, text: "&Snapshot\tAlt+7", children: &[] },
            RecompMenuItem { id: 32793, flags: 0x0080, text: "Text &Viewer\tAlt+9", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Window",
        children: &[
            RecompMenuItem { id: 57648, flags: 0x0000, text: "&New Window", children: &[] },
            RecompMenuItem { id: 57650, flags: 0x0000, text: "&Cascade", children: &[] },
            RecompMenuItem { id: 57651, flags: 0x0000, text: "&Tile", children: &[] },
            RecompMenuItem { id: 57649, flags: 0x0000, text: "&Arrange Icons", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33169, flags: 0x0000, text: "Cl&ose", children: &[] },
            RecompMenuItem { id: 32795, flags: 0x0080, text: "Close Al&l\tCtrl+Shift+W", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 32969, flags: 0x0000, text: "&Set to Default PDF Reader", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32774, flags: 0x0000, text: "Foxit Software &Home Page", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57664, flags: 0x0080, text: "&About Foxit Reader...", children: &[] },
        ],
    },
];

pub const MENU_209: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 57601, flags: 0x0000, text: "&Open...\tCtrl+O", children: &[] },
            RecompMenuItem { id: 57602, flags: 0x0000, text: "&Close\tCtrl+W", children: &[] },
            RecompMenuItem { id: 57603, flags: 0x0000, text: "Save\tCtrl+S", children: &[] },
            RecompMenuItem { id: 32932, flags: 0x0000, text: "Save &As...\tCtrl+Shift+S", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57607, flags: 0x0000, text: "&Print...\tCtrl+P", children: &[] },
            RecompMenuItem { id: 57606, flags: 0x0000, text: "P&rint Setup...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57616, flags: 0x0000, text: "Recent File", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32776, flags: 0x0000, text: "Proper&ties...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57665, flags: 0x0080, text: "E&xit\tCtrl+Q", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 57634, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 57636, flags: 0x0000, text: "&Find Text...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 32903, flags: 0x0000, text: "Find &Next\tF3", children: &[] },
            RecompMenuItem { id: 33170, flags: 0x0000, text: "Search...\tShift+Ctrl+F", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32985, flags: 0x0080, text: "&Preferences...\tCtrl+K", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 32782, flags: 0x0000, text: "&Bookmark\tAlt+1", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32783, flags: 0x0000, text: "&Full Screen\tAlt+2", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32787, flags: 0x0000, text: "Zoom &In\tCtrl+Num +", children: &[] },
            RecompMenuItem { id: 32788, flags: 0x0000, text: "Zoom &Out\tCtrl+Num -", children: &[] },
            RecompMenuItem { id: 32789, flags: 0x0000, text: "Zoom &To...\tCtrl+M", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32790, flags: 0x0000, text: "&Actual Size\tCtrl+1", children: &[] },
            RecompMenuItem { id: 32791, flags: 0x0000, text: "Fit &Page\tCtrl+2", children: &[] },
            RecompMenuItem { id: 32792, flags: 0x0000, text: "Fit &Width\tCtrl+3", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Page La&yout",
                children: &[
                    RecompMenuItem { id: 32925, flags: 0x0000, text: "Sin&gle Page", children: &[] },
                    RecompMenuItem { id: 32926, flags: 0x0000, text: "&Continuous", children: &[] },
                    RecompMenuItem { id: 32938, flags: 0x0000, text: "&Facing", children: &[] },
                    RecompMenuItem { id: 32939, flags: 0x0080, text: "Con&tinuous Facing", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Rotate &View",
                children: &[
                    RecompMenuItem { id: 32935, flags: 0x0000, text: "&Clockwise\tShift+Ctrl+Plus", children: &[] },
                    RecompMenuItem { id: 32941, flags: 0x0080, text: "Counterclock&wise\tShift+Ctrl+Minus", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32942, flags: 0x0000, text: "&Reverse View", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32930, flags: 0x0000, text: "&Advertisement", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Toolbars",
                children: &[
                    RecompMenuItem { id: 33043, flags: 0x0000, text: "&File", children: &[] },
                    RecompMenuItem { id: 33044, flags: 0x0000, text: "Na&vigation", children: &[] },
                    RecompMenuItem { id: 33045, flags: 0x0000, text: "Rotate Vie&w", children: &[] },
                    RecompMenuItem { id: 33046, flags: 0x0000, text: "&Zoom", children: &[] },
                    RecompMenuItem { id: 33042, flags: 0x0000, text: "Ba&sic", children: &[] },
                    RecompMenuItem { id: 33104, flags: 0x0000, text: "&Help", children: &[] },
                    RecompMenuItem { id: 33065, flags: 0x0000, text: "Te&xt Viewer", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33048, flags: 0x0000, text: "&Reset Toolbars\tAlt+F8", children: &[] },
                    RecompMenuItem { id: 33049, flags: 0x0000, text: "&Dock All Toolbars\tCtrl+F8", children: &[] },
                    RecompMenuItem { id: 33053, flags: 0x0080, text: "Hide Toolbars\tF8", children: &[] },
                ],
            },
            RecompMenuItem { id: 32898, flags: 0x0000, text: "&Menu Bar", children: &[] },
            RecompMenuItem { id: 59393, flags: 0x0080, text: "&Status Bar", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Document",
        children: &[
            RecompMenuItem { id: 32777, flags: 0x0000, text: "&First Page\tHome", children: &[] },
            RecompMenuItem { id: 32778, flags: 0x0000, text: "&Previous Page\tLeft Arrow", children: &[] },
            RecompMenuItem { id: 32779, flags: 0x0000, text: "&Next Page\tRight Arrow", children: &[] },
            RecompMenuItem { id: 32780, flags: 0x0000, text: "&Last Page\tEnd", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33097, flags: 0x0000, text: "Previous &View\tAlt+Left Arrow ", children: &[] },
            RecompMenuItem { id: 33098, flags: 0x0000, text: "Next Vie&w\tAlt+Right Arrow", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32781, flags: 0x0080, text: "&Go to Page...\tShift+Ctrl+N", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Tools",
        children: &[
            RecompMenuItem { id: 32784, flags: 0x0000, text: "&Hand Tool\tAlt+3", children: &[] },
            RecompMenuItem { id: 32785, flags: 0x0000, text: "Zoom &Out Tool\tAlt+4", children: &[] },
            RecompMenuItem { id: 32786, flags: 0x0000, text: "Zoom &In Tool \tAlt+5", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32977, flags: 0x0000, text: "Se&lect Text\tAlt+6", children: &[] },
            RecompMenuItem { id: 32987, flags: 0x0000, text: "&Snapshot\tAlt+7", children: &[] },
            RecompMenuItem { id: 32793, flags: 0x0080, text: "Text &Viewer\tAlt+9", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Window",
        children: &[
            RecompMenuItem { id: 57648, flags: 0x0000, text: "&New Window", children: &[] },
            RecompMenuItem { id: 57650, flags: 0x0000, text: "&Cascade", children: &[] },
            RecompMenuItem { id: 57651, flags: 0x0000, text: "&Tile", children: &[] },
            RecompMenuItem { id: 57649, flags: 0x0000, text: "&Arrange Icons", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33169, flags: 0x0000, text: "Cl&ose", children: &[] },
            RecompMenuItem { id: 32795, flags: 0x0080, text: "Close Al&l\tCtrl+Shift+W", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 32969, flags: 0x0000, text: "&Set to Default PDF Reader", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32774, flags: 0x0000, text: "Foxit Software &Home Page", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57664, flags: 0x0080, text: "&About Foxit Reader...", children: &[] },
        ],
    },
];

pub const MENU_245: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&View",
        children: &[
            RecompMenuItem { id: 32787, flags: 0x0000, text: "Zoom &In\tCtrl+Num +", children: &[] },
            RecompMenuItem { id: 32788, flags: 0x0000, text: "Zoom &Out\tCtrl+Num -", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32790, flags: 0x0000, text: "&Actual Size\tCtrl+1", children: &[] },
            RecompMenuItem { id: 32791, flags: 0x0000, text: "Fit &Page\tCtrl+2", children: &[] },
            RecompMenuItem { id: 32792, flags: 0x0000, text: "Fit &Width\tCtrl+3", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32935, flags: 0x0000, text: "&Clockwise\tCtrl+Shift+Plus", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 32942, flags: 0x0000, text: "&Reverse View", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33167, flags: 0x0000, text: "Rul&ers\tCtrl+R", children: &[] },
            RecompMenuItem { id: 33168, flags: 0x0000, text: "Guide&s", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33179, flags: 0x0080, text: "S&how Navigation Panel Buttons\tF4", children: &[] },
        ],
    },
];

pub const MENU_266: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Select Text",
        children: &[
            RecompMenuItem { id: 57634, flags: 0x0080, text: "&Copy              \tCtrl+C", children: &[] },
        ],
    },
];

pub const MENU_623: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "TextView",
        children: &[
            RecompMenuItem { id: 57643, flags: 0x0000, text: "&Undo\tCtrl+Z", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57635, flags: 0x0000, text: "Cu&t\tCtrl+X", children: &[] },
            RecompMenuItem { id: 57634, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 57637, flags: 0x0000, text: "&Paste\tCtrl+V", children: &[] },
            RecompMenuItem { id: 32901, flags: 0x0000, text: "&Delete\tDel", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57636, flags: 0x0000, text: "&Find...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 32903, flags: 0x0000, text: "Find &Next...\tF3", children: &[] },
            RecompMenuItem { id: 57641, flags: 0x0000, text: "&Replace...\tCtrl+H", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57642, flags: 0x0080, text: "Select &All\tCtrl+A", children: &[] },
        ],
    },
];

pub const MENU_653: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Toolbars",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x0090,
                text: "Show Button Labels",
                children: &[
                    RecompMenuItem { id: 33050, flags: 0x0000, text: "&Default Labels", children: &[] },
                    RecompMenuItem { id: 33051, flags: 0x0000, text: "&All Labels", children: &[] },
                    RecompMenuItem { id: 33052, flags: 0x0080, text: "&No Labels", children: &[] },
                ],
            },
        ],
    },
];

pub const MENU_720: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "TextView",
        children: &[
            RecompMenuItem { id: 57634, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57636, flags: 0x0000, text: "&Find...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 32903, flags: 0x0000, text: "Find &Next...\tF3", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 57642, flags: 0x0080, text: "Select &All\tCtrl+A", children: &[] },
        ],
    },
];

pub const MENU_828: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "highlight",
        children: &[
            RecompMenuItem { id: 33131, flags: 0x0000, text: "&All Fields", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33129, flags: 0x0000, text: "&Combo Box", children: &[] },
            RecompMenuItem { id: 33125, flags: 0x0000, text: "C&heck Box", children: &[] },
            RecompMenuItem { id: 33130, flags: 0x0000, text: "&List Box", children: &[] },
            RecompMenuItem { id: 33126, flags: 0x0000, text: "P&ush Button", children: &[] },
            RecompMenuItem { id: 33127, flags: 0x0000, text: "&Radio Button", children: &[] },
            RecompMenuItem { id: 33128, flags: 0x0000, text: "&Text Field", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33134, flags: 0x0080, text: "Hide Document &Message Bar", children: &[] },
        ],
    },
];

pub const MENU_840: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Export",
        children: &[
            RecompMenuItem { id: 32932, flags: 0x0000, text: "Save &As...\tCtrl+Shift+S", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33147, flags: 0x0000, text: "Save As a Copy...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33055, flags: 0x0000, text: "Emai&l...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Comments Utilities",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "&Export comments data",
                        children: &[
                            RecompMenuItem { id: 33137, flags: 0x0000, text: "To &form data file (FDF) ...", children: &[] },
                            RecompMenuItem { id: 33138, flags: 0x0080, text: "To &E-mail address ...", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 33139, flags: 0x0080, text: "&Import comments data ...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0090,
                text: "&Form Utilities",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "&Export form data",
                        children: &[
                            RecompMenuItem { id: 33132, flags: 0x0000, text: "To &form data file (FDF) ...", children: &[] },
                            RecompMenuItem { id: 33133, flags: 0x0080, text: "To &E-mail address ...", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 33120, flags: 0x0000, text: "&Import form data from ...", children: &[] },
                    RecompMenuItem { id: 33121, flags: 0x0000, text: "&Reset form ...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33122, flags: 0x0000, text: "Set calculation order ...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 33134, flags: 0x0080, text: "Hide Document &Message Bar", children: &[] },
                ],
            },
        ],
    },
];

pub const MENU_841: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "ZoomTool",
        children: &[
            RecompMenuItem { id: 32785, flags: 0x0000, text: "Zoom &Out Tool\tAlt+4", children: &[] },
            RecompMenuItem { id: 32786, flags: 0x0080, text: "Zoom &In Tool \tAlt+5", children: &[] },
        ],
    },
];

pub const MENU_857: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "minitotray",
        children: &[
            RecompMenuItem { id: 33155, flags: 0x0080, text: "Minimize To Tray", children: &[] },
        ],
    },
];

pub const MENU_858: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Tray",
        children: &[
            RecompMenuItem { id: 33156, flags: 0x0000, text: "&Show", children: &[] },
            RecompMenuItem { id: 33176, flags: 0x0000, text: "Normal &Minimize", children: &[] },
            RecompMenuItem { id: 33157, flags: 0x0080, text: "E&xit (Q)", children: &[] },
        ],
    },
];

pub const MENU_868: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Ruler",
        children: &[
            RecompMenuItem { id: 33158, flags: 0x0000, text: "Points", children: &[] },
            RecompMenuItem { id: 33159, flags: 0x0000, text: "Picas", children: &[] },
            RecompMenuItem { id: 33160, flags: 0x0000, text: "Millimeters", children: &[] },
            RecompMenuItem { id: 33161, flags: 0x0000, text: "Centimeters", children: &[] },
            RecompMenuItem { id: 33162, flags: 0x0000, text: "Inches", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33163, flags: 0x0000, text: "Show Guides", children: &[] },
            RecompMenuItem { id: 33164, flags: 0x0000, text: "&Clear Guides on Page", children: &[] },
            RecompMenuItem { id: 33165, flags: 0x0000, text: "Clear &All Guides", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33166, flags: 0x0080, text: "&Hide Rulers", children: &[] },
        ],
    },
];

pub const MENU_887: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "tabbar",
        children: &[
            RecompMenuItem { id: 33183, flags: 0x0000, text: "&Close Tab", children: &[] },
            RecompMenuItem { id: 33184, flags: 0x0000, text: "Close &All", children: &[] },
            RecompMenuItem { id: 33185, flags: 0x0000, text: "Close &Others", children: &[] },
            RecompMenuItem { id: 33188, flags: 0x0000, text: "Close &Left", children: &[] },
            RecompMenuItem { id: 33189, flags: 0x0000, text: "Close &Right", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 33190, flags: 0x0080, text: "&Print Current Tab...", children: &[] },
        ],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (128, MENU_128),
    (129, MENU_129),
    (130, MENU_130),
    (159, MENU_159),
    (160, MENU_160),
    (161, MENU_161),
    (163, MENU_163),
    (164, MENU_164),
    (205, MENU_205),
    (209, MENU_209),
    (245, MENU_245),
    (266, MENU_266),
    (623, MENU_623),
    (653, MENU_653),
    (720, MENU_720),
    (828, MENU_828),
    (840, MENU_840),
    (841, MENU_841),
    (857, MENU_857),
    (858, MENU_858),
    (868, MENU_868),
    (887, MENU_887),
];

pub const ACCEL_140: &[RecompAccel] = &[
    RecompAccel { virt: 0x0B, key: 0x0031, cmd: 32790 },
    RecompAccel { virt: 0x13, key: 0x0031, cmd: 32782 },
    RecompAccel { virt: 0x0B, key: 0x00BB, cmd: 32787 },
    RecompAccel { virt: 0x0F, key: 0x00BB, cmd: 32935 },
    RecompAccel { virt: 0x0B, key: 0x00BD, cmd: 32788 },
    RecompAccel { virt: 0x0F, key: 0x00BD, cmd: 32941 },
    RecompAccel { virt: 0x0B, key: 0x0032, cmd: 32791 },
    RecompAccel { virt: 0x13, key: 0x0032, cmd: 32783 },
    RecompAccel { virt: 0x0B, key: 0x0033, cmd: 32792 },
    RecompAccel { virt: 0x13, key: 0x0033, cmd: 32784 },
    RecompAccel { virt: 0x0B, key: 0x0034, cmd: 32793 },
    RecompAccel { virt: 0x13, key: 0x0034, cmd: 32785 },
    RecompAccel { virt: 0x0B, key: 0x0035, cmd: 32794 },
    RecompAccel { virt: 0x13, key: 0x0035, cmd: 32786 },
    RecompAccel { virt: 0x13, key: 0x0036, cmd: 32977 },
    RecompAccel { virt: 0x13, key: 0x0037, cmd: 32987 },
    RecompAccel { virt: 0x13, key: 0x0039, cmd: 32793 },
    RecompAccel { virt: 0x0B, key: 0x0041, cmd: 57642 },
    RecompAccel { virt: 0x0F, key: 0x0041, cmd: 32901 },
    RecompAccel { virt: 0x0B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 57636 },
    RecompAccel { virt: 0x0B, key: 0x0047, cmd: 32781 },
    RecompAccel { virt: 0x0B, key: 0x0048, cmd: 57641 },
    RecompAccel { virt: 0x0B, key: 0x004B, cmd: 32985 },
    RecompAccel { virt: 0x0B, key: 0x004D, cmd: 32789 },
    RecompAccel { virt: 0x0F, key: 0x004E, cmd: 32781 },
    RecompAccel { virt: 0x0B, key: 0x004F, cmd: 57601 },
    RecompAccel { virt: 0x0B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x0B, key: 0x0051, cmd: 57665 },
    RecompAccel { virt: 0x0B, key: 0x0053, cmd: 57603 },
    RecompAccel { virt: 0x0F, key: 0x0053, cmd: 32932 },
    RecompAccel { virt: 0x0B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x0B, key: 0x006B, cmd: 32787 },
    RecompAccel { virt: 0x0F, key: 0x006B, cmd: 32935 },
    RecompAccel { virt: 0x13, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x0B, key: 0x0011, cmd: 33057 },
    RecompAccel { virt: 0x07, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x03, key: 0x0023, cmd: 32780 },
    RecompAccel { virt: 0x03, key: 0x0072, cmd: 32903 },
    RecompAccel { virt: 0x03, key: 0x0075, cmd: 57680 },
    RecompAccel { virt: 0x07, key: 0x0075, cmd: 57681 },
    RecompAccel { virt: 0x03, key: 0x0077, cmd: 33053 },
    RecompAccel { virt: 0x0B, key: 0x0077, cmd: 33049 },
    RecompAccel { virt: 0x13, key: 0x0077, cmd: 33048 },
    RecompAccel { virt: 0x03, key: 0x0024, cmd: 32777 },
    RecompAccel { virt: 0x0B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x07, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x03, key: 0x0025, cmd: 32778 },
    RecompAccel { virt: 0x03, key: 0x0027, cmd: 32779 },
    RecompAccel { virt: 0x0B, key: 0x006D, cmd: 32788 },
    RecompAccel { virt: 0x0F, key: 0x006D, cmd: 32941 },
    RecompAccel { virt: 0x0B, key: 0x0057, cmd: 57602 },
    RecompAccel { virt: 0x0F, key: 0x0057, cmd: 32795 },
    RecompAccel { virt: 0x0B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x0B, key: 0x005A, cmd: 57643 },
];

/// Returns the total item count (recursive) in a menu slice.
pub fn count_menu_items(items: &[RecompMenuItem]) -> usize {
    let mut total = 0;
    for item in items {
        total += 1 + count_menu_items(item.children);
    }
    total
}

/// Looks up a dialog specification by its numeric PE resource ID.
pub fn find_dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

/// Looks up a menu tree by its numeric PE resource ID.
pub fn find_menu(res_id: u32) -> Option<&'static [RecompMenuItem]> {
    ALL_MENUS
        .iter()
        .find(|(id, _)| *id == res_id)
        .map(|(_, items)| *items)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PageLayout {
    SinglePage,
    Continuous,
    Facing,
    ContinuousFacing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActiveTool {
    Hand,
    SelectText,
    Snapshot,
    TextViewer,
    ZoomIn,
    ZoomOut,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ZoomMode {
    Custom,
    ActualSize,
    FitPage,
    FitWidth,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrintRangeMode {
    All,
    CurrentView,
    CurrentPage,
    Pages,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolbarVisibility {
    pub file: bool,
    pub navigation: bool,
    pub rotate_view: bool,
    pub zoom: bool,
    pub basic: bool,
    pub text_viewer: bool,
    pub all_hidden: bool,
}

impl Default for ToolbarVisibility {
    fn default() -> Self {
        Self {
            file: true,
            navigation: true,
            rotate_view: true,
            zoom: true,
            basic: true,
            text_viewer: false,
            all_hidden: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FindState {
    pub query: String,
    pub match_whole_word: bool,
    pub match_case: bool,
    pub search_up: bool,
    pub last_match_page: Option<u32>,
}

impl Default for FindState {
    fn default() -> Self {
        Self {
            query: String::new(),
            match_whole_word: false,
            match_case: false,
            search_up: false,
            last_match_page: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrintSettings {
    pub range_mode: PrintRangeMode,
    pub copies: u32,
    pub collate: bool,
    pub reverse_pages: bool,
    pub print_to_file: bool,
    pub auto_rotate: bool,
    pub auto_center: bool,
    pub last_printed_jobs: u32,
}

impl Default for PrintSettings {
    fn default() -> Self {
        Self {
            range_mode: PrintRangeMode::All,
            copies: 1,
            collate: true,
            reverse_pages: false,
            print_to_file: false,
            auto_rotate: true,
            auto_center: true,
            last_printed_jobs: 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PdfDocumentTab {
    pub title: String,
    pub path: String,
    pub page_count: u32,
    pub current_page: u32,
    pub zoom_percent: u32,
    pub zoom_mode: ZoomMode,
    pub rotation_deg: u16,
    pub view_history: Vec<u32>,
    pub history_cursor: usize,
    pub password_protected: bool,
    pub unlocked: bool,
    pub modified: bool,
    pub pages_text: Vec<String>,
}

impl PdfDocumentTab {
    pub fn new(title: impl Into<String>, path: impl Into<String>, page_count: u32) -> Self {
        let count = page_count.max(1);
        let title_s = title.into();
        let mut pages_text = Vec::with_capacity(count as usize);
        for p in 1..=count {
            pages_text.push(format!("{title_s} - Page {p} of {count}"));
        }
        Self {
            title: title_s,
            path: path.into(),
            page_count: count,
            current_page: 1,
            zoom_percent: 100,
            zoom_mode: ZoomMode::ActualSize,
            rotation_deg: 0,
            view_history: vec![1],
            history_cursor: 0,
            password_protected: false,
            unlocked: true,
            modified: false,
            pages_text,
        }
    }

    pub fn goto_page(&mut self, page: u32) -> bool {
        let clamped = page.clamp(1, self.page_count);
        if clamped == self.current_page {
            return false;
        }
        self.current_page = clamped;
        if self.history_cursor + 1 < self.view_history.len() {
            self.view_history.truncate(self.history_cursor + 1);
        }
        self.view_history.push(clamped);
        self.history_cursor = self.view_history.len() - 1;
        true
    }
}

/// Live reassembled state machine for `Foxit Reader.exe`.
#[derive(Clone, Debug)]
pub struct FoxitReaderRecomp {
    pub title: String,
    pub status_text: String,
    pub client_width: u32,
    pub client_height: u32,
    pub documents: Vec<PdfDocumentTab>,
    pub active_doc: Option<usize>,
    pub page_layout: PageLayout,
    pub show_cover_page_facing: bool,
    pub active_tool: ActiveTool,
    pub fullscreen: bool,
    pub reverse_view: bool,
    pub show_rulers: bool,
    pub show_guides: bool,
    pub show_advertisement: bool,
    pub hide_doc_message_bar: bool,
    pub show_menubar: bool,
    pub show_statusbar: bool,
    pub show_nav_panels: bool,
    pub auto_scroll: bool,
    pub toolbars: ToolbarVisibility,
    pub find_state: FindState,
    pub print_settings: PrintSettings,
    pub check_default_on_startup: bool,
    pub default_reader_set: bool,
    pub updater_auto_check: bool,
    pub updater_weekly: bool,
    pub updates_checked: bool,
    pub active_prefs_category: usize,
    pub active_props_tab: usize,
    pub last_notify_id: u32,
    pub last_notify_code: u32,
    pub clipboard_text: String,
    pub next_dialog_hwnd: u32,
    pub active_dialog: Option<RecompDialogTree>,
    pub exit_requested: bool,
}

impl Default for FoxitReaderRecomp {
    fn default() -> Self {
        Self {
            title: "Foxit Reader".to_string(),
            status_text: "Ready".to_string(),
            client_width: 960,
            client_height: 680,
            documents: Vec::new(),
            active_doc: None,
            page_layout: PageLayout::Continuous,
            show_cover_page_facing: false,
            active_tool: ActiveTool::Hand,
            fullscreen: false,
            reverse_view: false,
            show_rulers: false,
            show_guides: false,
            show_advertisement: true,
            hide_doc_message_bar: false,
            show_menubar: true,
            show_statusbar: true,
            show_nav_panels: true,
            auto_scroll: false,
            toolbars: ToolbarVisibility::default(),
            find_state: FindState::default(),
            print_settings: PrintSettings::default(),
            check_default_on_startup: true,
            default_reader_set: false,
            updater_auto_check: true,
            updater_weekly: true,
            updates_checked: false,
            active_prefs_category: 0,
            active_props_tab: 0,
            last_notify_id: 0,
            last_notify_code: 0,
            clipboard_text: String::new(),
            next_dialog_hwnd: 0x0002_0000,
            active_dialog: None,
            exit_requested: false,
        }
    }
}

impl FoxitReaderRecomp {
    pub fn open_document(&mut self, doc: PdfDocumentTab) -> usize {
        let idx = self.documents.len();
        self.documents.push(doc);
        self.active_doc = Some(idx);
        self.sync_title_and_status();
        idx
    }

    pub fn current_doc(&self) -> Option<&PdfDocumentTab> {
        self.active_doc.and_then(|i| self.documents.get(i))
    }

    pub fn current_doc_mut(&mut self) -> Option<&mut PdfDocumentTab> {
        self.active_doc.and_then(|i| self.documents.get_mut(i))
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    /// Instantiates any of the 57 embedded PE dialogs in exact `DLGTEMPLATE` HWND order.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = find_dialog_spec(res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::TAHOMA_8);

        match res_id {
            IDD_GOTO_PAGE => {
                if let Some(doc) = self.current_doc() {
                    tree.set_dlg_item_text(IDC_GOTO_PAGE_EDIT, doc.current_page.to_string());
                    tree.set_dlg_item_text(IDC_GOTO_TOTAL_STATIC, doc.page_count.to_string());
                }
            }
            IDD_ZOOM_TO => {
                if let Some(doc) = self.current_doc() {
                    tree.set_dlg_item_text(IDC_ZOOM_COMBO, format!("{}%", doc.zoom_percent));
                }
            }
            IDD_FIND_TEXT => {
                tree.set_dlg_item_text(IDC_FIND_COMBO, self.find_state.query.clone());
                Self::set_check(&mut tree, IDC_FIND_WHOLE_WORD, self.find_state.match_whole_word);
                Self::set_check(&mut tree, IDC_FIND_MATCH_CASE, self.find_state.match_case);
                Self::set_check(&mut tree, IDC_FIND_UP, self.find_state.search_up);
                Self::set_check(&mut tree, IDC_FIND_DOWN, !self.find_state.search_up);
            }
            IDD_PRINT => {
                tree.set_dlg_item_text(IDC_PRINT_COPIES, self.print_settings.copies.to_string());
                Self::set_check(&mut tree, IDC_PRINT_ALL, self.print_settings.range_mode == PrintRangeMode::All);
                Self::set_check(&mut tree, IDC_PRINT_CURRENT_VIEW, self.print_settings.range_mode == PrintRangeMode::CurrentView);
                Self::set_check(&mut tree, IDC_PRINT_CURRENT_PAGE, self.print_settings.range_mode == PrintRangeMode::CurrentPage);
                Self::set_check(&mut tree, IDC_PRINT_COLLATE, self.print_settings.collate);
                Self::set_check(&mut tree, IDC_PRINT_REVERSE, self.print_settings.reverse_pages);
                Self::set_check(&mut tree, IDC_PRINT_TO_FILE, self.print_settings.print_to_file);
                Self::set_check(&mut tree, IDC_PRINT_AUTO_ROTATE, self.print_settings.auto_rotate);
                Self::set_check(&mut tree, IDC_PRINT_AUTO_CENTER, self.print_settings.auto_center);
            }
            IDD_DEFAULT_READER => {
                Self::set_check(&mut tree, IDC_DEFAULT_CHECK_STARTUP, self.check_default_on_startup);
            }
            IDD_UPDATER_PREFS => {
                Self::set_check(&mut tree, IDC_UPDATER_AUTO, self.updater_auto_check);
                Self::set_check(&mut tree, IDC_UPDATER_WEEK, self.updater_weekly);
                Self::set_check(&mut tree, IDC_UPDATER_MONTH, !self.updater_weekly);
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    /// Translates `(virt, key)` against the authentic `ACCEL_140` table.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_140
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    /// Dispatches Win32 `WM_COMMAND` identifiers from `MENU_128` and `ACCEL_140`.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            ID_FILE_OPEN => {
                let n = self.documents.len() + 1;
                let doc = PdfDocumentTab::new(
                    format!("Document{n}.pdf"),
                    format!("C:\\Documents\\Document{n}.pdf"),
                    12,
                );
                self.open_document(doc);
                true
            }
            ID_FILE_CLOSE | ID_WINDOW_CLOSE => {
                if let Some(idx) = self.active_doc {
                    self.documents.remove(idx);
                    if self.documents.is_empty() {
                        self.active_doc = None;
                    } else {
                        self.active_doc = Some(idx.min(self.documents.len() - 1));
                    }
                    self.sync_title_and_status();
                }
                true
            }
            ID_WINDOW_CLOSE_ALL => {
                self.documents.clear();
                self.active_doc = None;
                self.sync_title_and_status();
                true
            }
            ID_FILE_SAVE | ID_FILE_SAVE_AS => {
                if let Some(doc) = self.current_doc_mut() {
                    doc.modified = false;
                }
                self.status_text = "Document saved".to_string();
                true
            }
            ID_FILE_PRINT => {
                self.open_dialog(IDD_PRINT);
                true
            }
            ID_FILE_PROPERTIES => {
                self.open_dialog(IDD_DOC_PROPERTIES);
                true
            }
            ID_APP_EXIT => {
                self.exit_requested = true;
                true
            }
            ID_EDIT_COPY => {
                if let Some(doc) = self.current_doc() {
                    let p = (doc.current_page as usize).saturating_sub(1);
                    if let Some(txt) = doc.pages_text.get(p) {
                        self.clipboard_text = txt.clone();
                    }
                }
                true
            }
            ID_EDIT_FIND | ID_EDIT_SEARCH => {
                self.open_dialog(IDD_FIND_TEXT);
                true
            }
            ID_EDIT_FIND_NEXT => {
                self.perform_find_next();
                true
            }
            ID_EDIT_PREFERENCES => {
                self.open_dialog(IDD_PREFERENCES);
                true
            }
            ID_VIEW_FULLSCREEN => {
                self.fullscreen = !self.fullscreen;
                self.sync_title_and_status();
                true
            }
            ID_VIEW_ZOOM_IN => {
                if let Some(doc) = self.current_doc_mut() {
                    doc.zoom_percent = (doc.zoom_percent + 25).min(6400);
                    doc.zoom_mode = ZoomMode::Custom;
                }
                self.sync_title_and_status();
                true
            }
            ID_VIEW_ZOOM_OUT => {
                if let Some(doc) = self.current_doc_mut() {
                    doc.zoom_percent = doc.zoom_percent.saturating_sub(25).max(8);
                    doc.zoom_mode = ZoomMode::Custom;
                }
                self.sync_title_and_status();
                true
            }
            ID_VIEW_ZOOM_TO => {
                self.open_dialog(IDD_ZOOM_TO);
                true
            }
            ID_VIEW_ACTUAL_SIZE => {
                if let Some(doc) = self.current_doc_mut() {
                    doc.zoom_percent = 100;
                    doc.zoom_mode = ZoomMode::ActualSize;
                }
                self.sync_title_and_status();
                true
            }
            ID_VIEW_FIT_PAGE => {
                let target_zoom = self.compute_fit_page_zoom();
                if let Some(doc) = self.current_doc_mut() {
                    doc.zoom_percent = target_zoom;
                    doc.zoom_mode = ZoomMode::FitPage;
                }
                self.sync_title_and_status();
                true
            }
            ID_VIEW_FIT_WIDTH => {
                let target_zoom = self.compute_fit_width_zoom();
                if let Some(doc) = self.current_doc_mut() {
                    doc.zoom_percent = target_zoom;
                    doc.zoom_mode = ZoomMode::FitWidth;
                }
                self.sync_title_and_status();
                true
            }
            ID_VIEW_SINGLE_PAGE => {
                self.page_layout = PageLayout::SinglePage;
                true
            }
            ID_VIEW_CONTINUOUS => {
                self.page_layout = PageLayout::Continuous;
                true
            }
            ID_VIEW_FACING => {
                self.page_layout = PageLayout::Facing;
                true
            }
            ID_VIEW_CONTINUOUS_FACING => {
                self.page_layout = PageLayout::ContinuousFacing;
                true
            }
            ID_VIEW_COVER_PAGE => {
                self.show_cover_page_facing = !self.show_cover_page_facing;
                true
            }
            ID_VIEW_ROTATE_CW => {
                if let Some(doc) = self.current_doc_mut() {
                    doc.rotation_deg = (doc.rotation_deg + 90) % 360;
                }
                self.sync_title_and_status();
                true
            }
            ID_VIEW_ROTATE_CCW => {
                if let Some(doc) = self.current_doc_mut() {
                    doc.rotation_deg = (doc.rotation_deg + 270) % 360;
                }
                self.sync_title_and_status();
                true
            }
            ID_VIEW_REVERSE => {
                self.reverse_view = !self.reverse_view;
                true
            }
            ID_VIEW_RULERS => {
                self.show_rulers = !self.show_rulers;
                true
            }
            ID_VIEW_GUIDES => {
                self.show_guides = !self.show_guides;
                true
            }
            ID_VIEW_ADVERTISEMENT => {
                self.show_advertisement = !self.show_advertisement;
                true
            }
            ID_VIEW_HIDE_MSG_BAR => {
                self.hide_doc_message_bar = !self.hide_doc_message_bar;
                true
            }
            ID_VIEW_TOOLBAR_FILE => {
                self.toolbars.file = !self.toolbars.file;
                true
            }
            ID_VIEW_TOOLBAR_NAV => {
                self.toolbars.navigation = !self.toolbars.navigation;
                true
            }
            ID_VIEW_TOOLBAR_ROTATE => {
                self.toolbars.rotate_view = !self.toolbars.rotate_view;
                true
            }
            ID_VIEW_TOOLBAR_ZOOM => {
                self.toolbars.zoom = !self.toolbars.zoom;
                true
            }
            ID_VIEW_TOOLBAR_BASIC => {
                self.toolbars.basic = !self.toolbars.basic;
                true
            }
            ID_VIEW_TOOLBAR_TEXT => {
                self.toolbars.text_viewer = !self.toolbars.text_viewer;
                true
            }
            ID_VIEW_TOOLBAR_DEFAULT => {
                self.toolbars = ToolbarVisibility::default();
                true
            }
            ID_VIEW_TOOLBAR_HIDE => {
                self.toolbars.all_hidden = !self.toolbars.all_hidden;
                true
            }
            ID_VIEW_NAV_PANELS => {
                self.show_nav_panels = !self.show_nav_panels;
                true
            }
            ID_VIEW_MENUBAR => {
                self.show_menubar = !self.show_menubar;
                true
            }
            ID_VIEW_STATUSBAR => {
                self.show_statusbar = !self.show_statusbar;
                true
            }
            ID_VIEW_AUTOSCROLL => {
                self.auto_scroll = !self.auto_scroll;
                true
            }
            ID_DOC_FIRST_PAGE => {
                if let Some(doc) = self.current_doc_mut() {
                    doc.goto_page(1);
                }
                self.sync_title_and_status();
                true
            }
            ID_DOC_PREV_PAGE => {
                if let Some(doc) = self.current_doc_mut() {
                    let prev = doc.current_page.saturating_sub(1).max(1);
                    doc.goto_page(prev);
                }
                self.sync_title_and_status();
                true
            }
            ID_DOC_NEXT_PAGE => {
                if let Some(doc) = self.current_doc_mut() {
                    let next = (doc.current_page + 1).min(doc.page_count);
                    doc.goto_page(next);
                }
                self.sync_title_and_status();
                true
            }
            ID_DOC_LAST_PAGE => {
                if let Some(doc) = self.current_doc_mut() {
                    let last = doc.page_count;
                    doc.goto_page(last);
                }
                self.sync_title_and_status();
                true
            }
            ID_DOC_PREV_VIEW => {
                if let Some(doc) = self.current_doc_mut() {
                    if doc.history_cursor > 0 {
                        doc.history_cursor -= 1;
                        doc.current_page = doc.view_history[doc.history_cursor];
                    }
                }
                self.sync_title_and_status();
                true
            }
            ID_DOC_NEXT_VIEW => {
                if let Some(doc) = self.current_doc_mut() {
                    if doc.history_cursor + 1 < doc.view_history.len() {
                        doc.history_cursor += 1;
                        doc.current_page = doc.view_history[doc.history_cursor];
                    }
                }
                self.sync_title_and_status();
                true
            }
            ID_DOC_GOTO_PAGE => {
                self.open_dialog(IDD_GOTO_PAGE);
                true
            }
            ID_TOOL_HAND => {
                self.active_tool = ActiveTool::Hand;
                true
            }
            ID_TOOL_SELECT_TEXT => {
                self.active_tool = ActiveTool::SelectText;
                true
            }
            ID_TOOL_SNAPSHOT => {
                self.active_tool = ActiveTool::Snapshot;
                true
            }
            ID_TOOL_TEXT_VIEWER => {
                self.active_tool = ActiveTool::TextViewer;
                true
            }
            ID_TOOL_ZOOM_IN => {
                self.active_tool = ActiveTool::ZoomIn;
                true
            }
            ID_TOOL_ZOOM_OUT => {
                self.active_tool = ActiveTool::ZoomOut;
                true
            }
            ID_ADV_DOC_JS => {
                self.open_dialog(IDD_JS_FUNCTIONS);
                true
            }
            ID_ADV_JS_CONSOLE => {
                self.open_dialog(IDD_JS_EDITOR);
                true
            }
            ID_ADV_CALC_ORDER => {
                self.open_dialog(IDD_CALC_ORDER);
                true
            }
            ID_HELP_DEFAULT_READER => {
                self.open_dialog(IDD_DEFAULT_READER);
                true
            }
            ID_HELP_CHECK_UPDATES => {
                self.updates_checked = true;
                self.open_dialog(IDD_UPDATES);
                true
            }
            ID_HELP_INSTALL_UPDATES => {
                self.open_dialog(IDD_UPDATE_MANAGER);
                true
            }
            ID_APP_ABOUT => {
                self.open_dialog(IDD_ABOUT_SPLASH);
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_COMMAND` inside the currently open modal dialog (`DlgProc`).
    pub fn dialog_command(&mut self, ctrl_id: u32) -> Option<i32> {
        let dlg_id = self.active_dialog.as_ref()?.dialog_res_id;
        match dlg_id {
            IDD_GOTO_PAGE => match ctrl_id {
                IDOK => {
                    let page_str = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_GOTO_PAGE_EDIT))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if let Ok(page) = page_str.parse::<u32>() {
                        if let Some(doc) = self.current_doc_mut() {
                            doc.goto_page(page);
                        }
                        self.sync_title_and_status();
                    }
                    self.active_dialog = None;
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_ZOOM_TO => match ctrl_id {
                IDOK => {
                    let zoom_str = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_ZOOM_COMBO))
                        .unwrap_or("")
                        .trim()
                        .trim_end_matches('%')
                        .to_string();
                    if let Ok(z) = zoom_str.parse::<u32>() {
                        if let Some(doc) = self.current_doc_mut() {
                            doc.zoom_percent = z.clamp(8, 6400);
                            doc.zoom_mode = ZoomMode::Custom;
                        }
                        self.sync_title_and_status();
                    }
                    self.active_dialog = None;
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_FIND_TEXT => match ctrl_id {
                IDC_FIND_WHOLE_WORD => {
                    self.find_state.match_whole_word = !self.find_state.match_whole_word;
                    if let Some(d) = self.active_dialog.as_mut() {
                        Self::set_check(d, IDC_FIND_WHOLE_WORD, self.find_state.match_whole_word);
                    }
                    None
                }
                IDC_FIND_MATCH_CASE => {
                    self.find_state.match_case = !self.find_state.match_case;
                    if let Some(d) = self.active_dialog.as_mut() {
                        Self::set_check(d, IDC_FIND_MATCH_CASE, self.find_state.match_case);
                    }
                    None
                }
                IDC_FIND_UP => {
                    self.find_state.search_up = true;
                    if let Some(d) = self.active_dialog.as_mut() {
                        Self::set_check(d, IDC_FIND_UP, true);
                        Self::set_check(d, IDC_FIND_DOWN, false);
                    }
                    None
                }
                IDC_FIND_DOWN => {
                    self.find_state.search_up = false;
                    if let Some(d) = self.active_dialog.as_mut() {
                        Self::set_check(d, IDC_FIND_UP, false);
                        Self::set_check(d, IDC_FIND_DOWN, true);
                    }
                    None
                }
                IDC_FIND_NEXT_BTN | IDOK => {
                    let query = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_FIND_COMBO))
                        .unwrap_or("")
                        .to_string();
                    self.find_state.query = query;
                    self.perform_find_next();
                    None
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_PRINT => match ctrl_id {
                IDC_PRINT_ALL => {
                    self.print_settings.range_mode = PrintRangeMode::All;
                    None
                }
                IDC_PRINT_CURRENT_VIEW => {
                    self.print_settings.range_mode = PrintRangeMode::CurrentView;
                    None
                }
                IDC_PRINT_CURRENT_PAGE => {
                    self.print_settings.range_mode = PrintRangeMode::CurrentPage;
                    None
                }
                IDC_PRINT_COLLATE => {
                    self.print_settings.collate = !self.print_settings.collate;
                    None
                }
                IDC_PRINT_REVERSE => {
                    self.print_settings.reverse_pages = !self.print_settings.reverse_pages;
                    None
                }
                IDC_PRINT_TO_FILE => {
                    self.print_settings.print_to_file = !self.print_settings.print_to_file;
                    None
                }
                IDC_PRINT_AUTO_ROTATE => {
                    self.print_settings.auto_rotate = !self.print_settings.auto_rotate;
                    None
                }
                IDC_PRINT_AUTO_CENTER => {
                    self.print_settings.auto_center = !self.print_settings.auto_center;
                    None
                }
                IDOK => {
                    let copies = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_PRINT_COPIES))
                        .and_then(|s| s.trim().parse::<u32>().ok())
                        .unwrap_or(1)
                        .max(1);
                    self.print_settings.copies = copies;
                    self.print_settings.last_printed_jobs += 1;
                    self.status_text = format!("Printed {} copy(s)", copies);
                    self.active_dialog = None;
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_PASSWORD => match ctrl_id {
                IDOK => {
                    let entered = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_PASSWORD_EDIT))
                        .unwrap_or("")
                        .to_string();
                    if !entered.is_empty() {
                        if let Some(doc) = self.current_doc_mut() {
                            doc.unlocked = true;
                        }
                    }
                    self.active_dialog = None;
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_DEFAULT_READER => match ctrl_id {
                IDC_DEFAULT_CHECK_STARTUP => {
                    self.check_default_on_startup = !self.check_default_on_startup;
                    if let Some(d) = self.active_dialog.as_mut() {
                        Self::set_check(d, IDC_DEFAULT_CHECK_STARTUP, self.check_default_on_startup);
                    }
                    None
                }
                IDOK => {
                    self.default_reader_set = true;
                    self.active_dialog = None;
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_UPDATER_PREFS => match ctrl_id {
                IDC_UPDATER_AUTO => {
                    self.updater_auto_check = !self.updater_auto_check;
                    None
                }
                IDC_UPDATER_WEEK => {
                    self.updater_weekly = true;
                    None
                }
                IDC_UPDATER_MONTH => {
                    self.updater_weekly = false;
                    None
                }
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    Some(ctrl_id as i32)
                }
                _ => None,
            },
            _ => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    Some(ctrl_id as i32)
                }
                _ => None,
            },
        }
    }

    /// Dispatches Win32 `WM_NOTIFY` from common controls (e.g. `SysTabControl32`, `LISTBOX`, toolbars).
    pub fn wm_notify(&mut self, ctrl_id: u32, notify_code: u32, index: usize) -> bool {
        self.last_notify_id = ctrl_id;
        self.last_notify_code = notify_code;
        match (ctrl_id, notify_code) {
            (IDC_DOC_PROPS_TAB, TCN_SELCHANGE) => {
                self.active_props_tab = index;
                true
            }
            (IDC_PREFS_LIST, LBN_SELCHANGE) | (IDC_PREFS_LIST, NM_CLICK) => {
                self.active_prefs_category = index;
                true
            }
            (_, TBN_DROPDOWN) => true,
            _ => false,
        }
    }

    /// Dispatches Win32 `WM_SIZE` and updates fit-page / fit-width zoom when active.
    pub fn wm_size(&mut self, width: u32, height: u32) {
        self.client_width = width.max(160);
        self.client_height = height.max(120);
        let fit_page = self.compute_fit_page_zoom();
        let fit_width = self.compute_fit_width_zoom();
        if let Some(doc) = self.current_doc_mut() {
            match doc.zoom_mode {
                ZoomMode::FitPage => doc.zoom_percent = fit_page,
                ZoomMode::FitWidth => doc.zoom_percent = fit_width,
                _ => {}
            }
        }
        self.sync_title_and_status();
    }

    /// Renders the live Foxit Reader frame (menu bar, toolbars, tab bar, PDF page canvas,
    /// status bar) and any active `RecompDialogTree` centered on top into an RGBA32 buffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        fill_rect_raw(&mut buf, w, h, PxRect { x: 0, y: 0, w: width as i32, h: height as i32 }, [0x80, 0x80, 0x80, 0xFF]);

        let mut top_y = 0i32;

        // Menu bar (from MENU_128)
        if self.show_menubar && !self.fullscreen {
            fill_rect_raw(&mut buf, w, h, PxRect { x: 0, y: top_y, w: width as i32, h: 20 }, [0xEC, 0xE9, 0xD8, 0xFF]);
            let mut mx = 6i32;
            for item in MENU_128 {
                let label = item.text.replace('&', "");
                draw_text_rgba32(
                    &mut buf,
                    w,
                    mx,
                    top_y + 4,
                    &label,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    width as i32 - 4,
                );
                mx += (label.len() as i32) * 7 + 14;
            }
            top_y += 20;
        }

        // Toolbar strip
        if !self.toolbars.all_hidden && !self.fullscreen {
            fill_rect_raw(&mut buf, w, h, PxRect { x: 0, y: top_y, w: width as i32, h: 26 }, [0xDF, 0xDB, 0xCD, 0xFF]);
            let tool_label = match self.active_tool {
                ActiveTool::Hand => "Tool: Hand",
                ActiveTool::SelectText => "Tool: Select Text",
                ActiveTool::Snapshot => "Tool: Snapshot",
                ActiveTool::TextViewer => "Tool: Text Viewer",
                ActiveTool::ZoomIn => "Tool: Zoom In",
                ActiveTool::ZoomOut => "Tool: Zoom Out",
            };
            draw_text_rgba32(
                &mut buf,
                w,
                8,
                top_y + 7,
                tool_label,
                [0x1A, 0x1A, 0x1A, 0xFF],
                TextStyle::regular(11.0),
                width as i32 - 8,
            );
            top_y += 26;
        }

        // Document tab bar
        if !self.documents.is_empty() && !self.fullscreen {
            fill_rect_raw(&mut buf, w, h, PxRect { x: 0, y: top_y, w: width as i32, h: 22 }, [0xD4, 0xD0, 0xC8, 0xFF]);
            let mut tx = 4i32;
            for (idx, doc) in self.documents.iter().enumerate() {
                let is_active = self.active_doc == Some(idx);
                let tab_w = ((doc.title.len() as i32) * 7 + 20).clamp(80, 180);
                let bg = if is_active {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0xC8, 0xC4, 0xBC, 0xFF]
                };
                fill_rect_raw(&mut buf, w, h, PxRect { x: tx, y: top_y + 2, w: tab_w, h: 20 }, bg);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tx + 6,
                    top_y + 6,
                    &doc.title,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    tx + tab_w - 4,
                );
                tx += tab_w + 2;
            }
            top_y += 22;
        }

        let bottom_h = if self.show_statusbar && !self.fullscreen { 20 } else { 0 };
        let canvas_h = (height as i32 - top_y - bottom_h).max(20);

        // PDF Page canvas
        if let Some(doc) = self.current_doc() {
            let page_w = ((width as i32 * 60 / 100) * doc.zoom_percent as i32 / 100).clamp(120, width as i32 - 24);
            let page_h = (canvas_h - 24).max(60);
            let page_x = ((width as i32 - page_w) / 2).max(12);
            let page_y = top_y + 12;
            fill_rect_raw(&mut buf, w, h, PxRect { x: page_x + 3, y: page_y + 3, w: page_w, h: page_h }, [0x40, 0x40, 0x40, 0xFF]);
            fill_rect_raw(&mut buf, w, h, PxRect { x: page_x, y: page_y, w: page_w, h: page_h }, [0xFF, 0xFF, 0xFF, 0xFF]);
            let p_idx = (doc.current_page as usize).saturating_sub(1);
            let line = doc
                .pages_text
                .get(p_idx)
                .map(|s| s.as_str())
                .unwrap_or("Foxit Reader");
            draw_text_rgba32(
                &mut buf,
                w,
                page_x + 16,
                page_y + 20,
                line,
                [0x10, 0x10, 0x10, 0xFF],
                TextStyle::regular(12.0),
                page_x + page_w - 16,
            );
        }

        // Status bar
        if bottom_h > 0 {
            let sy = height as i32 - bottom_h;
            fill_rect_raw(&mut buf, w, h, PxRect { x: 0, y: sy, w: width as i32, h: bottom_h }, [0xEC, 0xE9, 0xD8, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                6,
                sy + 4,
                &self.status_text,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                width as i32 - 6,
            );
        }

        // Composite active modal dialog centered on top
        if let Some(dlg) = &self.active_dialog {
            let dw = (dlg.client_size.w.max(64) as u32).min(width);
            let dh = (dlg.client_size.h.max(48) as u32).min(height);
            let dlg_buf = dlg.render_rgba32(dw, dh, [0xEC, 0xE9, 0xD8, 0xFF]);
            let ox = ((width - dw) / 2) as usize;
            let oy = ((height - dh) / 2) as usize;
            for y in 0..dh as usize {
                let dst_row = (oy + y) * w * 4;
                let src_row = y * (dw as usize) * 4;
                let row_bytes = (dw as usize) * 4;
                buf[dst_row + ox * 4..dst_row + ox * 4 + row_bytes]
                    .copy_from_slice(&dlg_buf[src_row..src_row + row_bytes]);
            }
        }

        buf
    }

    fn set_check(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
        if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.checked = checked;
        }
    }

    fn compute_fit_page_zoom(&self) -> u32 {
        let avail_h = self.client_height.saturating_sub(110).max(100);
        ((avail_h * 100) / 792).clamp(25, 400)
    }

    fn compute_fit_width_zoom(&self) -> u32 {
        let avail_w = self.client_width.saturating_sub(48).max(120);
        ((avail_w * 100) / 612).clamp(25, 400)
    }

    fn perform_find_next(&mut self) {
        let query = self.find_state.query.clone();
        if query.is_empty() {
            return;
        }
        let match_case = self.find_state.match_case;
        let search_up = self.find_state.search_up;
        let found_page = if let Some(doc) = self.current_doc() {
            let total = doc.pages_text.len();
            if total == 0 {
                None
            } else {
                let start = (doc.current_page as usize).saturating_sub(1);
                let mut hit = None;
                for step in 0..total {
                    let idx = if search_up {
                        (start + total - step) % total
                    } else {
                        (start + step) % total
                    };
                    let hay = &doc.pages_text[idx];
                    let matched = if match_case {
                        hay.contains(&query)
                    } else {
                        hay.to_ascii_lowercase().contains(&query.to_ascii_lowercase())
                    };
                    if matched {
                        hit = Some((idx + 1) as u32);
                        break;
                    }
                }
                hit
            }
        } else {
            None
        };
        self.find_state.last_match_page = found_page;
        if let Some(p) = found_page {
            if let Some(doc) = self.current_doc_mut() {
                doc.goto_page(p);
            }
            self.status_text = format!("Found '{}' on page {}", query, p);
        } else {
            self.status_text = format!("'{}' not found", query);
        }
    }

    fn sync_title_and_status(&mut self) {
        let (title, status) = if let Some(doc) = self.current_doc() {
            (
                format!("{} - Foxit Reader", doc.title),
                format!(
                    "Page {} / {} | {}% | Rot {} deg",
                    doc.current_page, doc.page_count, doc.zoom_percent, doc.rotation_deg
                ),
            )
        } else {
            ("Foxit Reader".to_string(), "Ready".to_string())
        };
        self.title = title;
        self.status_text = status;
    }
}

fn fill_rect_raw(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authentic_pe_resource_counts_match_binary() {
        assert_eq!(PE_FILE_NAME, "Foxit Reader.exe");
        assert_eq!(PE_IMAGE_BYTES, 6_827_264);
        assert_eq!(PE_MACHINE, 0x014C);
        assert_eq!(PE_ENTRY_RVA, 0x000B_2581);
        assert_eq!(PE_IMPORT_DLLS.len(), 22);

        assert_eq!(ALL_DIALOGS.len(), 57);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 499);

        assert_eq!(ALL_MENUS.len(), 22);
        let total_menu_items: usize = ALL_MENUS
            .iter()
            .map(|(_, items)| count_menu_items(items))
            .sum();
        assert_eq!(total_menu_items, 784);
        assert_eq!(MENU_128.len(), 9);
        assert_eq!(count_menu_items(MENU_128), 141);

        assert_eq!(ACCEL_140.len(), 55);
    }

    #[test]
    fn all_57_dialogs_instantiate_in_exact_hwnd_order() {
        let mut app = FoxitReaderRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = app.open_dialog(spec.res_id).expect("dialog spec exists");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.title, spec.title);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + idx as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::TAHOMA_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn wm_command_document_navigation_zoom_rotate_and_accels() {
        let mut app = FoxitReaderRecomp::default();

        // Ctrl+O -> ID_FILE_OPEN (57601)
        assert_eq!(app.translate_accelerator(0x0B, 0x004F), Some(ID_FILE_OPEN as u16));
        assert!(app.wm_command(ID_FILE_OPEN));
        assert_eq!(app.documents.len(), 1);
        assert_eq!(app.current_doc().unwrap().current_page, 1);

        // Next / Last / First / Previous View navigation
        assert!(app.wm_command(ID_DOC_NEXT_PAGE));
        assert_eq!(app.current_doc().unwrap().current_page, 2);
        assert!(app.wm_command(ID_DOC_LAST_PAGE));
        assert_eq!(app.current_doc().unwrap().current_page, 12);
        assert!(app.wm_command(ID_DOC_PREV_VIEW));
        assert_eq!(app.current_doc().unwrap().current_page, 2);
        assert!(app.wm_command(ID_DOC_NEXT_VIEW));
        assert_eq!(app.current_doc().unwrap().current_page, 12);
        assert!(app.wm_command(ID_DOC_FIRST_PAGE));
        assert_eq!(app.current_doc().unwrap().current_page, 1);

        // Zoom In, Zoom Out, Actual Size (Ctrl+1), Rotate CW/CCW
        assert_eq!(app.translate_accelerator(0x0B, 0x0031), Some(ID_VIEW_ACTUAL_SIZE as u16));
        assert!(app.wm_command(ID_VIEW_ZOOM_IN));
        assert_eq!(app.current_doc().unwrap().zoom_percent, 125);
        assert!(app.wm_command(ID_VIEW_ZOOM_OUT));
        assert_eq!(app.current_doc().unwrap().zoom_percent, 100);
        assert!(app.wm_command(ID_VIEW_ROTATE_CW));
        assert_eq!(app.current_doc().unwrap().rotation_deg, 90);
        assert!(app.wm_command(ID_VIEW_ROTATE_CCW));
        assert_eq!(app.current_doc().unwrap().rotation_deg, 0);

        // Tools and Layout
        assert!(app.wm_command(ID_TOOL_SELECT_TEXT));
        assert_eq!(app.active_tool, ActiveTool::SelectText);
        assert!(app.wm_command(ID_VIEW_FACING));
        assert_eq!(app.page_layout, PageLayout::Facing);
        assert!(app.wm_command(ID_VIEW_FULLSCREEN));
        assert!(app.fullscreen);

        // Ctrl+Q -> ID_APP_EXIT (57665)
        assert_eq!(app.translate_accelerator(0x0B, 0x0051), Some(ID_APP_EXIT as u16));
        assert!(app.wm_command(ID_APP_EXIT));
        assert!(app.exit_requested);
    }

    #[test]
    fn live_dialog_commands_goto_zoom_find_print_and_default_reader() {
        let mut app = FoxitReaderRecomp::default();
        let mut doc = PdfDocumentTab::new("Manual.pdf", "C:\\Manual.pdf", 5);
        doc.pages_text[3] = "Foxit Reader Search Target".to_string();
        app.open_document(doc);

        // Go to Page (157)
        assert!(app.wm_command(ID_DOC_GOTO_PAGE));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_GOTO_PAGE);
        assert_eq!(
            app.active_dialog().unwrap().get_dlg_item_text(IDC_GOTO_TOTAL_STATIC),
            Some("5")
        );
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GOTO_PAGE_EDIT, "3");
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.current_doc().unwrap().current_page, 3);
        assert!(app.active_dialog().is_none());

        // ZoomTo (158)
        assert!(app.wm_command(ID_VIEW_ZOOM_TO));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_ZOOM_TO);
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_ZOOM_COMBO, "175%");
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.current_doc().unwrap().zoom_percent, 175);

        // Find Text (274)
        assert!(app.wm_command(ID_EDIT_FIND));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_FIND_TEXT);
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FIND_COMBO, "Search Target");
        assert_eq!(app.dialog_command(IDC_FIND_NEXT_BTN), None);
        assert_eq!(app.find_state.last_match_page, Some(4));
        assert_eq!(app.current_doc().unwrap().current_page, 4);
        assert_eq!(app.dialog_command(IDCANCEL), Some(IDCANCEL as i32));

        // Print (530)
        assert!(app.wm_command(ID_FILE_PRINT));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_PRINT);
        assert_eq!(app.active_dialog().unwrap().children.len(), 69);
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PRINT_COPIES, "3");
        assert_eq!(app.dialog_command(IDC_PRINT_CURRENT_PAGE), None);
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.print_settings.copies, 3);
        assert_eq!(app.print_settings.range_mode, PrintRangeMode::CurrentPage);
        assert_eq!(app.print_settings.last_printed_jobs, 1);

        // Default Reader (252)
        assert!(app.wm_command(ID_HELP_DEFAULT_READER));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_DEFAULT_READER);
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
        assert!(app.default_reader_set);
    }

    #[test]
    fn wm_notify_wm_size_and_render_rgba32() {
        let mut app = FoxitReaderRecomp::default();
        assert!(app.wm_command(ID_FILE_OPEN));
        assert!(app.wm_command(ID_VIEW_FIT_WIDTH));
        let z1 = app.current_doc().unwrap().zoom_percent;
        app.wm_size(1280, 900);
        let z2 = app.current_doc().unwrap().zoom_percent;
        assert!(z2 > z1);

        // WM_NOTIFY on Document Properties SysTabControl32 (1369) and Preferences LISTBOX (1073)
        assert!(app.wm_command(ID_FILE_PROPERTIES));
        assert!(app.wm_notify(IDC_DOC_PROPS_TAB, TCN_SELCHANGE, 2));
        assert_eq!(app.active_props_tab, 2);
        assert!(app.wm_command(ID_EDIT_PREFERENCES));
        assert!(app.wm_notify(IDC_PREFS_LIST, LBN_SELCHANGE, 4));
        assert_eq!(app.active_prefs_category, 4);

        // Render both with modal dialog and without
        let buf_dlg = app.render_rgba32(640, 480);
        assert_eq!(buf_dlg.len(), 640 * 480 * 4);
        assert!(buf_dlg.iter().any(|&b| b != 0));

        app.close_dialog();
        let buf_main = app.render_rgba32(640, 480);
        assert_eq!(buf_main.len(), 640 * 480 * 4);
        assert_ne!(buf_dlg, buf_main);
    }
}
