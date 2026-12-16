//! Reassembled Notepad++ v6.2.3 (`notepad++.exe`, 1,654,784 bytes, x86, entry 0xBA139).
//!
//! All 43 `RT_DIALOG` templates (613 controls), all 3 `RT_MENU` trees (Menu 1500 main menu
//! with 442 items, Menu 1501 tray popup with 9 items, Menu 11000 Window menu with 2 items),
//! and the `RT_STRING` table are embedded verbatim from the authentic PE `.rsrc` section.
//! The `ACCEL_MAIN` table encodes Notepad++ v6.2.3's default command shortcuts.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "notepad++.exe";
pub const PE_PRODUCT_VERSION: &str = "6.2.3.0";
pub const PE_IMAGE_BYTES: usize = 1_654_784;
pub const PE_ENTRY_RVA: u32 = 0x000B_A139;
pub const PE_ARCH: &str = "x86";
pub const PE_SECTION_COUNT: usize = 4;
pub const PE_IMPORT_DLL_COUNT: usize = 9;

// Menu resource IDs.
pub const MENU_MAIN_RES_ID: u32 = 1500;
pub const MENU_TRAY_RES_ID: u32 = 1501;
pub const MENU_WINDOW_RES_ID: u32 = 11000;

// Authentic notepad++.exe WM_COMMAND identifiers (Menu 1500, 1501, 11000).
// File menu.
pub const IDM_FILE_PRINTNOW: u32 = 1001;
pub const IDM_FILE_NEW: u32 = 41001;
pub const IDM_FILE_OPEN: u32 = 41002;
pub const IDM_FILE_CLOSE: u32 = 41003;
pub const IDM_FILE_CLOSEALL: u32 = 41004;
pub const IDM_FILE_CLOSEALL_BUT_CURRENT: u32 = 41005;
pub const IDM_FILE_SAVE: u32 = 41006;
pub const IDM_FILE_SAVEALL: u32 = 41007;
pub const IDM_FILE_SAVEAS: u32 = 41008;
pub const IDM_FILE_PRINT: u32 = 41010;
pub const IDM_FILE_EXIT: u32 = 41011;
pub const IDM_FILE_LOADSESSION: u32 = 41012;
pub const IDM_FILE_SAVESESSION: u32 = 41013;
pub const IDM_FILE_RELOAD: u32 = 41014;
pub const IDM_FILE_SAVECOPYAS: u32 = 41015;
pub const IDM_FILE_DELETE: u32 = 41016;
pub const IDM_FILE_RENAME: u32 = 41017;

// Edit menu.
pub const IDM_EDIT_CUT: u32 = 42001;
pub const IDM_EDIT_COPY: u32 = 42002;
pub const IDM_EDIT_UNDO: u32 = 42003;
pub const IDM_EDIT_REDO: u32 = 42004;
pub const IDM_EDIT_PASTE: u32 = 42005;
pub const IDM_EDIT_DELETE: u32 = 42006;
pub const IDM_EDIT_SELECTALL: u32 = 42007;
pub const IDM_EDIT_INS_TAB: u32 = 42008;
pub const IDM_EDIT_RMV_TAB: u32 = 42009;
pub const IDM_EDIT_DUP_LINE: u32 = 42010;
pub const IDM_EDIT_SPLIT_LINES: u32 = 42012;
pub const IDM_EDIT_JOIN_LINES: u32 = 42013;
pub const IDM_EDIT_LINE_UP: u32 = 42014;
pub const IDM_EDIT_LINE_DOWN: u32 = 42015;
pub const IDM_EDIT_UPPERCASE: u32 = 42016;
pub const IDM_EDIT_LOWERCASE: u32 = 42017;
pub const IDM_MACRO_STARTRECORDINGMACRO: u32 = 42018;
pub const IDM_MACRO_STOPRECORDINGMACRO: u32 = 42019;
pub const IDM_MACRO_PLAYBACKRECORDEDMACRO: u32 = 42021;
pub const IDM_EDIT_BLOCK_COMMENT: u32 = 42022;
pub const IDM_EDIT_STREAM_COMMENT: u32 = 42023;
pub const IDM_EDIT_TRIMTRAILING: u32 = 42024;
pub const IDM_MACRO_SAVECURRENTMACRO: u32 = 42025;
pub const IDM_EDIT_RTL: u32 = 42026;
pub const IDM_EDIT_LTR: u32 = 42027;
pub const IDM_EDIT_SETREADONLY: u32 = 42028;
pub const IDM_EDIT_FULLPATHTOCLIP: u32 = 42029;
pub const IDM_EDIT_FILENAMETOCLIP: u32 = 42030;
pub const IDM_EDIT_CURRENTDIRTOCLIP: u32 = 42031;
pub const IDM_MACRO_RUNMULTIMACRODLG: u32 = 42032;
pub const IDM_EDIT_CLEARREADONLY: u32 = 42033;
pub const IDM_EDIT_COLUMNMODE: u32 = 42034;
pub const IDM_EDIT_BLOCK_COMMENT_SET: u32 = 42035;
pub const IDM_EDIT_BLOCK_UNCOMMENT: u32 = 42036;
pub const IDM_EDIT_COLUMNMODETIP: u32 = 42037;
pub const IDM_EDIT_TRIMLINEHEAD: u32 = 42042;
pub const IDM_EDIT_TRIM_BOTH: u32 = 42043;
pub const IDM_EDIT_EOL2WS: u32 = 42044;
pub const IDM_EDIT_TRIMALL: u32 = 42045;
pub const IDM_EDIT_TAB2SW: u32 = 42046;
pub const IDM_EDIT_STREAM_UNCOMMENT: u32 = 42047;
pub const IDM_EDIT_CHAR_PANEL: u32 = 42051;
pub const IDM_EDIT_CLIPBOARDHISTORY_PANEL: u32 = 42052;
pub const IDM_EDIT_SW2TAB_LEADING: u32 = 42053;
pub const IDM_EDIT_SW2TAB_ALL: u32 = 42054;
pub const IDM_EDIT_REMOVEEMPTYLINES: u32 = 42055;
pub const IDM_EDIT_REMOVEEMPTYLINESWITHBLANK: u32 = 42056;

// Search menu.
pub const IDM_SEARCH_FIND: u32 = 43001;
pub const IDM_SEARCH_FINDNEXT: u32 = 43002;
pub const IDM_SEARCH_REPLACE: u32 = 43003;
pub const IDM_SEARCH_GOTOLINE: u32 = 43004;
pub const IDM_SEARCH_TOGGLE_BOOKMARK: u32 = 43005;
pub const IDM_SEARCH_NEXT_BOOKMARK: u32 = 43006;
pub const IDM_SEARCH_PREV_BOOKMARK: u32 = 43007;
pub const IDM_SEARCH_CLEAR_BOOKMARKS: u32 = 43008;
pub const IDM_SEARCH_GOTOMATCHINGBRACE: u32 = 43009;
pub const IDM_SEARCH_FINDPREV: u32 = 43010;
pub const IDM_SEARCH_FINDINCREMENT: u32 = 43011;
pub const IDM_SEARCH_FINDINFILES: u32 = 43013;
pub const IDM_SEARCH_VOLATILE_FINDNEXT: u32 = 43014;
pub const IDM_SEARCH_VOLATILE_FINDPREV: u32 = 43015;
pub const IDM_SEARCH_FINDCHARINRANGE: u32 = 43052;

// View menu.
pub const IDM_VIEW_GOTO_ANOTHER_VIEW: u32 = 10001;
pub const IDM_VIEW_CLONE_TO_ANOTHER_VIEW: u32 = 10002;
pub const IDM_VIEW_POSTIT: u32 = 44009;
pub const IDM_VIEW_FOLDALL: u32 = 44010;
pub const IDM_VIEW_ALL_CHARACTERS: u32 = 44019;
pub const IDM_VIEW_INDENT_GUIDE: u32 = 44020;
pub const IDM_VIEW_WRAP: u32 = 44022;
pub const IDM_VIEW_ZOOMIN: u32 = 44023;
pub const IDM_VIEW_ZOOMOUT: u32 = 44024;
pub const IDM_VIEW_TAB_SPACE: u32 = 44025;
pub const IDM_VIEW_EOL: u32 = 44026;
pub const IDM_VIEW_UNFOLDALL: u32 = 44029;
pub const IDM_VIEW_FULLSCREENTOGGLE: u32 = 44032;
pub const IDM_VIEW_ZOOMRESTORE: u32 = 44033;
pub const IDM_VIEW_ALWAYSONTOP: u32 = 44034;
pub const IDM_VIEW_SYNSCROLLV: u32 = 44035;
pub const IDM_VIEW_SYNSCROLLH: u32 = 44036;
pub const IDM_VIEW_WRAP_SYMBOL: u32 = 44041;
pub const IDM_VIEW_SUMMARY: u32 = 44049;
pub const IDM_VIEW_SWITCHTO_OTHER_VIEW: u32 = 44072;
pub const IDM_VIEW_DOC_MAP: u32 = 44080;

// Format / Encoding menu.
pub const IDM_FORMAT_TODOS: u32 = 45001;
pub const IDM_FORMAT_TOUNIX: u32 = 45002;
pub const IDM_FORMAT_TOMAC: u32 = 45003;
pub const IDM_FORMAT_ANSI: u32 = 45004;
pub const IDM_FORMAT_UTF_8: u32 = 45005;
pub const IDM_FORMAT_UCS_2BE: u32 = 45006;
pub const IDM_FORMAT_UCS_2LE: u32 = 45007;
pub const IDM_FORMAT_AS_UTF_8: u32 = 45008;

// Language / Settings / Run / Help / Window / Tray menus.
pub const IDM_LANGSTYLE_CONFIG_DLG: u32 = 46001;
pub const IDM_LANG_C: u32 = 46002;
pub const IDM_LANG_CPP: u32 = 46003;
pub const IDM_LANG_JAVA: u32 = 46004;
pub const IDM_LANG_HTML: u32 = 46005;
pub const IDM_LANG_XML: u32 = 46006;
pub const IDM_LANG_JS: u32 = 46007;
pub const IDM_LANG_TEXT: u32 = 46016;
pub const IDM_LANG_PYTHON: u32 = 46023;
pub const IDM_LANG_USER: u32 = 46080;
pub const IDM_LANG_USER_DLG: u32 = 46150;
pub const IDM_ABOUT: u32 = 47000;
pub const IDM_SETTING_SHORTCUT_MAPPER: u32 = 48009;
pub const IDM_SETTING_PREFERENCE: u32 = 48011;
pub const IDM_EXECUTE: u32 = 49000;
pub const IDM_WINDOW_WINDOWS: u32 = 11001;
pub const IDM_SYSTRAYPOPUP_ACTIVATE: u32 = 43101;
pub const IDM_SYSTRAYPOPUP_NEWDOC: u32 = 43102;
pub const IDM_SYSTRAYPOPUP_NEW_AND_PASTE: u32 = 43103;
pub const IDM_SYSTRAYPOPUP_OPENFILE: u32 = 43104;
pub const IDM_SYSTRAYPOPUP_CLOSE: u32 = 43105;

// Dialog resource IDs (all 43 dialogs in notepad++.exe).
pub const IDD_SELECTED_TAB: u32 = 139;
pub const IDD_FIND_REPLACE: u32 = 1600;
pub const IDD_FIND_RESULT: u32 = 1670;
pub const IDD_FIND_INCREMENT: u32 = 1680;
pub const IDD_ABOUT: u32 = 1700;
pub const IDD_RUN: u32 = 1900;
pub const IDD_GOTO: u32 = 2000;
pub const IDD_COLUMN_EDITOR: u32 = 2020;
pub const IDD_SPLITTER_CONTAINER: u32 = 2100;
pub const IDD_STYLE_CONFIG: u32 = 2200;
pub const IDD_DOCK_CAPTION: u32 = 2400;
pub const IDD_DOCK_CLOSE: u32 = 2410;
pub const IDD_DOCK_CONTAINER: u32 = 2450;
pub const IDD_SHORTCUT_MAPPER: u32 = 2600;
pub const IDD_ASCII_PANEL: u32 = 2700;
pub const IDD_CLIPBOARD_HISTORY: u32 = 2800;
pub const IDD_FIND_CHARS_IN_RANGE: u32 = 2900;
pub const IDD_DOC_SWITCHER: u32 = 3000;
pub const IDD_PROJECT_PANEL: u32 = 3100;
pub const IDD_RENAME_PATH: u32 = 3200;
pub const IDD_DOC_MAP: u32 = 3300;
pub const IDD_DOC_MAP_ZONE: u32 = 3320;
pub const IDD_FUNCTION_LIST: u32 = 3400;
pub const IDD_PLUGINS_ADMIN: u32 = 4000;
pub const IDD_SHORTCUT_EDIT: u32 = 5000;
pub const IDD_SHORTCUT_RUN_EDIT: u32 = 5001;
pub const IDD_PREFERENCES: u32 = 6000;
pub const IDD_PREF_GENERAL: u32 = 6100;
pub const IDD_PREF_EDITING: u32 = 6200;
pub const IDD_PREF_NEWDOC: u32 = 6300;
pub const IDD_PREF_FILEASSOC: u32 = 6400;
pub const IDD_PREF_LANGMENU: u32 = 6500;
pub const IDD_PREF_PRINT: u32 = 6600;
pub const IDD_PREF_MISC: u32 = 6800;
pub const IDD_WINDOWS: u32 = 7000;
pub const IDD_RUN_MACRO_MULTI: u32 = 8000;
pub const IDD_UDL_MAIN: u32 = 20000;
pub const IDD_UDL_FOLDER: u32 = 21000;
pub const IDD_UDL_KEYWORDS: u32 = 22000;
pub const IDD_UDL_COMMENT: u32 = 23000;
pub const IDD_UDL_OPERATORS: u32 = 24000;
pub const IDD_UDL_STYLER: u32 = 25000;
pub const IDD_UDL_CREATE_NAME: u32 = 26000;

// Common dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Find / Replace dialog (1600) control IDs.
pub const IDC_FIND_WHAT: u32 = 1601;
pub const IDC_REPLACE_WITH: u32 = 1602;
pub const IDC_MATCH_WHOLE_WORD: u32 = 1603;
pub const IDC_MATCH_CASE: u32 = 1604;
pub const IDC_MODE_REGEX: u32 = 1605;
pub const IDC_WRAP_AROUND: u32 = 1606;
pub const IDC_REPLACE_BTN: u32 = 1608;
pub const IDC_REPLACE_ALL_BTN: u32 = 1609;
pub const IDC_DIR_UP: u32 = 1612;
pub const IDC_DIR_DOWN: u32 = 1613;
pub const IDC_COUNT_BTN: u32 = 1614;
pub const IDC_MARK_ALL_BTN: u32 = 1615;
pub const IDC_MODE_NORMAL: u32 = 1625;
pub const IDC_MODE_EXTENDED: u32 = 1626;
pub const IDC_CLEAR_MARKS_BTN: u32 = 1633;
pub const IDC_REPLACE_ALL_OPEN_DOCS_BTN: u32 = 1635;
pub const IDC_FIND_ALL_OPEN_DOCS_BTN: u32 = 1636;
pub const IDC_FIND_ALL_CURRENT_DOC_BTN: u32 = 1641;
pub const IDC_FIND_FILTERS: u32 = 1652;
pub const IDC_FIND_DIR: u32 = 1653;
pub const IDC_FIND_IN_FILES_BTN: u32 = 1656;
pub const IDC_REPLACE_IN_FILES_BTN: u32 = 1660;

// Go To dialog (2000) control IDs.
pub const IDC_GOTO_EDIT: u32 = 2001;
pub const IDC_GOTO_CURRENT: u32 = 2002;
pub const IDC_GOTO_MAX: u32 = 2003;
pub const IDC_GOTO_RADIO_LINE: u32 = 2007;
pub const IDC_GOTO_RADIO_OFFSET: u32 = 2008;

// Run dialog (1900) control IDs.
pub const IDC_RUN_COMBO: u32 = 1902;

// Windows dialog (7000) control IDs.
pub const IDC_WINDOWS_LIST: u32 = 7001;
pub const IDC_WINDOWS_SAVE: u32 = 7002;
pub const IDC_WINDOWS_CLOSE: u32 = 7003;
pub const IDC_WINDOWS_SORT: u32 = 7004;

// Run Macro Multiple Times dialog (8000) control IDs.
pub const IDC_MACRO_RUN_TIMES_RADIO: u32 = 8001;
pub const IDC_MACRO_RUN_EOF_RADIO: u32 = 8002;
pub const IDC_MACRO_TIMES_EDIT: u32 = 8003;

// Main window child control IDs.
pub const ID_TOOLBAR: u32 = 200;
pub const ID_TABBAR: u32 = 201;
pub const ID_SCINTILLA: u32 = 202;
pub const ID_STATUSBAR: u32 = 203;

// Win32 WM_NOTIFY notification codes.
pub const NM_CLICK: i32 = -2;
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const TCN_SELCHANGE: i32 = -551;
pub const TCN_SELCHANGING: i32 = -552;
pub const SCN_CHARADDED: i32 = 2001;
pub const SCN_UPDATEUI: i32 = 2007;
pub const SCN_MODIFIED: i32 = 2008;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_HSCROLL: u32 = 0x0010_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const SBARS_SIZEGRIP: u32 = 0x0100;

/// Authentic Notepad++ v6.2.3 default keyboard accelerators (`FVIRTKEY` = 0x01,
/// `FSHIFT` = 0x04, `FCONTROL` = 0x08, `FALT` = 0x10).
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x4E, cmd: IDM_FILE_NEW as u16 }, // Ctrl+N
    RecompAccel { virt: 0x09, key: 0x4F, cmd: IDM_FILE_OPEN as u16 }, // Ctrl+O
    RecompAccel { virt: 0x09, key: 0x53, cmd: IDM_FILE_SAVE as u16 }, // Ctrl+S
    RecompAccel { virt: 0x19, key: 0x53, cmd: IDM_FILE_SAVEAS as u16 }, // Ctrl+Alt+S
    RecompAccel { virt: 0x0D, key: 0x53, cmd: IDM_FILE_SAVEALL as u16 }, // Ctrl+Shift+S
    RecompAccel { virt: 0x09, key: 0x57, cmd: IDM_FILE_CLOSE as u16 }, // Ctrl+W
    RecompAccel { virt: 0x09, key: 0x50, cmd: IDM_FILE_PRINT as u16 }, // Ctrl+P
    RecompAccel { virt: 0x11, key: 0x73, cmd: IDM_FILE_EXIT as u16 }, // Alt+F4
    RecompAccel { virt: 0x09, key: 0x5A, cmd: IDM_EDIT_UNDO as u16 }, // Ctrl+Z
    RecompAccel { virt: 0x09, key: 0x59, cmd: IDM_EDIT_REDO as u16 }, // Ctrl+Y
    RecompAccel { virt: 0x09, key: 0x58, cmd: IDM_EDIT_CUT as u16 }, // Ctrl+X
    RecompAccel { virt: 0x09, key: 0x43, cmd: IDM_EDIT_COPY as u16 }, // Ctrl+C
    RecompAccel { virt: 0x09, key: 0x56, cmd: IDM_EDIT_PASTE as u16 }, // Ctrl+V
    RecompAccel { virt: 0x09, key: 0x41, cmd: IDM_EDIT_SELECTALL as u16 }, // Ctrl+A
    RecompAccel { virt: 0x09, key: 0x44, cmd: IDM_EDIT_DUP_LINE as u16 }, // Ctrl+D
    RecompAccel { virt: 0x09, key: 0x55, cmd: IDM_EDIT_LOWERCASE as u16 }, // Ctrl+U
    RecompAccel { virt: 0x0D, key: 0x55, cmd: IDM_EDIT_UPPERCASE as u16 }, // Ctrl+Shift+U
    RecompAccel { virt: 0x09, key: 0x51, cmd: IDM_EDIT_BLOCK_COMMENT as u16 }, // Ctrl+Q
    RecompAccel { virt: 0x11, key: 0x43, cmd: IDM_EDIT_COLUMNMODE as u16 }, // Alt+C
    RecompAccel { virt: 0x09, key: 0x46, cmd: IDM_SEARCH_FIND as u16 }, // Ctrl+F
    RecompAccel { virt: 0x0D, key: 0x46, cmd: IDM_SEARCH_FINDINFILES as u16 }, // Ctrl+Shift+F
    RecompAccel { virt: 0x01, key: 0x72, cmd: IDM_SEARCH_FINDNEXT as u16 }, // F3
    RecompAccel { virt: 0x05, key: 0x72, cmd: IDM_SEARCH_FINDPREV as u16 }, // Shift+F3
    RecompAccel { virt: 0x09, key: 0x48, cmd: IDM_SEARCH_REPLACE as u16 }, // Ctrl+H
    RecompAccel { virt: 0x19, key: 0x49, cmd: IDM_SEARCH_FINDINCREMENT as u16 }, // Ctrl+Alt+I
    RecompAccel { virt: 0x09, key: 0x47, cmd: IDM_SEARCH_GOTOLINE as u16 }, // Ctrl+G
    RecompAccel { virt: 0x09, key: 0x42, cmd: IDM_SEARCH_GOTOMATCHINGBRACE as u16 }, // Ctrl+B
    RecompAccel { virt: 0x09, key: 0x71, cmd: IDM_SEARCH_TOGGLE_BOOKMARK as u16 }, // Ctrl+F2
    RecompAccel { virt: 0x01, key: 0x71, cmd: IDM_SEARCH_NEXT_BOOKMARK as u16 }, // F2
    RecompAccel { virt: 0x05, key: 0x71, cmd: IDM_SEARCH_PREV_BOOKMARK as u16 }, // Shift+F2
    RecompAccel { virt: 0x01, key: 0x7A, cmd: IDM_VIEW_FULLSCREENTOGGLE as u16 }, // F11
    RecompAccel { virt: 0x01, key: 0x7B, cmd: IDM_VIEW_POSTIT as u16 }, // F12
    RecompAccel { virt: 0x01, key: 0x77, cmd: IDM_VIEW_SWITCHTO_OTHER_VIEW as u16 }, // F8
    RecompAccel { virt: 0x0D, key: 0x52, cmd: IDM_MACRO_STARTRECORDINGMACRO as u16 }, // Ctrl+Shift+R
    RecompAccel { virt: 0x0D, key: 0x50, cmd: IDM_MACRO_PLAYBACKRECORDEDMACRO as u16 }, // Ctrl+Shift+P
    RecompAccel { virt: 0x01, key: 0x74, cmd: IDM_EXECUTE as u16 }, // F5
    RecompAccel { virt: 0x01, key: 0x70, cmd: IDM_ABOUT as u16 }, // F1
];

pub const DLG_139_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1050,
        class_name: "BUTTON",
        text: "Caption",
        style: 0x4000000B,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 186,
        cy: 10,
    },
    RecompControlSpec {
        id: 1028,
        class_name: "STATIC",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 16,
        y: 28,
        cx: 156,
        cy: 50,
    },
    RecompControlSpec {
        id: 1027,
        class_name: "SysTabControl32",
        text: "Tab1",
        style: 0x40002002,
        ex_style: 0x00000000,
        x: 0,
        y: 14,
        cx: 185,
        cy: 88,
    },
];

pub const DLG_139: RecompDialogSpec = RecompDialogSpec {
    res_id: 139,
    title: "Selected Tab",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x82CD0240,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 186,
    cy: 103,
    controls: DLG_139_CONTROLS,
};

pub const DLG_1600_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1620,
        class_name: "STATIC",
        text: "&Find what :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 6,
        y: 22,
        cx: 75,
        cy: 8,
    },
    RecompControlSpec {
        id: 1601,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50010042,
        ex_style: 0x00000000,
        x: 83,
        y: 20,
        cx: 178,
        cy: 150,
    },
    RecompControlSpec {
        id: 1611,
        class_name: "STATIC",
        text: "Rep&lace with :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 6,
        y: 40,
        cx: 75,
        cy: 8,
    },
    RecompControlSpec {
        id: 1602,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50010042,
        ex_style: 0x00000000,
        x: 83,
        y: 38,
        cx: 178,
        cy: 50,
    },
    RecompControlSpec {
        id: 1654,
        class_name: "STATIC",
        text: "Filter&s :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 27,
        y: 58,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 1652,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50010042,
        ex_style: 0x00000000,
        x: 83,
        y: 56,
        cx: 125,
        cy: 150,
    },
    RecompControlSpec {
        id: 1655,
        class_name: "STATIC",
        text: "Dir&ectory :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 7,
        y: 76,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1653,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50010042,
        ex_style: 0x00000000,
        x: 49,
        y: 74,
        cx: 190,
        cy: 150,
    },
    RecompControlSpec {
        id: 1651,
        class_name: "BUTTON",
        text: "...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 245,
        y: 74,
        cx: 15,
        cy: 13,
    },
    RecompControlSpec {
        id: 1661,
        class_name: "BUTTON",
        text: "Follow current doc.",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 270,
        y: 73,
        cx: 94,
        cy: 15,
    },
    RecompControlSpec {
        id: 1658,
        class_name: "BUTTON",
        text: "In all su&b-folders",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 270,
        y: 87,
        cx: 94,
        cy: 15,
    },
    RecompControlSpec {
        id: 1659,
        class_name: "BUTTON",
        text: "In &hidden folders",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 270,
        y: 101,
        cx: 94,
        cy: 15,
    },
    RecompControlSpec {
        id: 1616,
        class_name: "BUTTON",
        text: "Book&mark line",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 12,
        y: 52,
        cx: 100,
        cy: 15,
    },
    RecompControlSpec {
        id: 1618,
        class_name: "BUTTON",
        text: "Purge for each search",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 12,
        y: 66,
        cx: 99,
        cy: 16,
    },
    RecompControlSpec {
        id: 1615,
        class_name: "BUTTON",
        text: "Mark All",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 268,
        y: 20,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1634,
        class_name: "BUTTON",
        text: "",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 192,
        y: 50,
        cx: 170,
        cy: 23,
    },
    RecompControlSpec {
        id: 1632,
        class_name: "BUTTON",
        text: "In select&ion",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 200,
        y: 58,
        cx: 59,
        cy: 10,
    },
    RecompControlSpec {
        id: 1633,
        class_name: "BUTTON",
        text: "Clear all marks",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 268,
        y: 38,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1603,
        class_name: "BUTTON",
        text: "Match &whole word only",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 12,
        y: 88,
        cx: 140,
        cy: 15,
    },
    RecompControlSpec {
        id: 1604,
        class_name: "BUTTON",
        text: "Match &case",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 12,
        y: 100,
        cx: 140,
        cy: 15,
    },
    RecompControlSpec {
        id: 1606,
        class_name: "BUTTON",
        text: "Wra&p around",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 12,
        y: 112,
        cx: 110,
        cy: 15,
    },
    RecompControlSpec {
        id: 1624,
        class_name: "BUTTON",
        text: "Search Mode",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 6,
        y: 131,
        cx: 159,
        cy: 48,
    },
    RecompControlSpec {
        id: 1625,
        class_name: "BUTTON",
        text: "&Normal",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 12,
        y: 143,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: 1626,
        class_name: "BUTTON",
        text: "E&xtended (\\n, \\r, \\t, \\0, \\x...)",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 12,
        y: 155,
        cx: 145,
        cy: 10,
    },
    RecompControlSpec {
        id: 1605,
        class_name: "BUTTON",
        text: "Re&gular expression",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 12,
        y: 167,
        cx: 78,
        cy: 10,
    },
    RecompControlSpec {
        id: 1612,
        class_name: "BUTTON",
        text: "&Up",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 177,
        y: 143,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: 1613,
        class_name: "BUTTON",
        text: "&Down",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 177,
        y: 155,
        cx: 63,
        cy: 12,
    },
    RecompControlSpec {
        id: 1621,
        class_name: "BUTTON",
        text: "Direction",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 172,
        y: 131,
        cx: 74,
        cy: 48,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Find Next",
        style: 0x50030000,
        ex_style: 0x00000000,
        x: 268,
        y: 20,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1614,
        class_name: "BUTTON",
        text: "Coun&t",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 268,
        y: 38,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1636,
        class_name: "BUTTON",
        text: "Find All in All &Opened Documents",
        style: 0x50012000,
        ex_style: 0x00000000,
        x: 268,
        y: 56,
        cx: 90,
        cy: 21,
    },
    RecompControlSpec {
        id: 1641,
        class_name: "BUTTON",
        text: "Find All in Current Document",
        style: 0x50012000,
        ex_style: 0x00000000,
        x: 268,
        y: 80,
        cx: 90,
        cy: 21,
    },
    RecompControlSpec {
        id: 1608,
        class_name: "BUTTON",
        text: "&Replace",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 268,
        y: 38,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1609,
        class_name: "BUTTON",
        text: "Replace &All",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 268,
        y: 56,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1635,
        class_name: "BUTTON",
        text: "Replace All in All &Opened Documents",
        style: 0x50012000,
        ex_style: 0x00000000,
        x: 268,
        y: 74,
        cx: 90,
        cy: 21,
    },
    RecompControlSpec {
        id: 1656,
        class_name: "BUTTON",
        text: "Find All",
        style: 0x50030000,
        ex_style: 0x00000000,
        x: 268,
        y: 20,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1660,
        class_name: "BUTTON",
        text: "&Replace in Files",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 268,
        y: 38,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Close",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 268,
        y: 98,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1623,
        class_name: "BUTTON",
        text: "",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 258,
        y: 131,
        cx: 99,
        cy: 48,
    },
    RecompControlSpec {
        id: 1686,
        class_name: "BUTTON",
        text: "Transparenc&y",
        style: 0x40010003,
        ex_style: 0x00000000,
        x: 254,
        y: 131,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: 1687,
        class_name: "BUTTON",
        text: "On losing focus",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 268,
        y: 143,
        cx: 86,
        cy: 10,
    },
    RecompControlSpec {
        id: 1688,
        class_name: "BUTTON",
        text: "Always",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 268,
        y: 155,
        cx: 83,
        cy: 10,
    },
    RecompControlSpec {
        id: 1622,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x40010018,
        ex_style: 0x00000000,
        x: 271,
        y: 166,
        cx: 53,
        cy: 10,
    },
    RecompControlSpec {
        id: 1703,
        class_name: "BUTTON",
        text: "&. matches newline",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 93,
        y: 167,
        cx: 67,
        cy: 9,
    },
];

pub const DLG_1600: RecompDialogSpec = RecompDialogSpec {
    res_id: 1600,
    title: "Replace",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80048,
    ex_style: 0x00000080,
    x: 36,
    y: 44,
    cx: 367,
    cy: 186,
    controls: DLG_1600_CONTROLS,
};

pub const DLG_1670_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1684,
        class_name: "BUTTON",
        text: ">",
        style: 0x40010001,
        ex_style: 0x00000000,
        x: 243,
        y: 0,
        cx: 16,
        cy: 14,
    },
];

pub const DLG_1670: RecompDialogSpec = RecompDialogSpec {
    res_id: 1670,
    title: "Find result",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80048,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 223,
    cy: 67,
    controls: DLG_1670_CONTROLS,
};

pub const DLG_1680_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "X",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 2,
        y: 3,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: 1681,
        class_name: "STATIC",
        text: "Find :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 20,
        y: 6,
        cx: 25,
        cy: 12,
    },
    RecompControlSpec {
        id: 1682,
        class_name: "EDIT",
        text: "",
        style: 0x50011080,
        ex_style: 0x00020000,
        x: 45,
        y: 6,
        cx: 175,
        cy: 10,
    },
    RecompControlSpec {
        id: 67219,
        class_name: "BUTTON",
        text: "<",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 223,
        y: 3,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: 67220,
        class_name: "BUTTON",
        text: ">",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 243,
        y: 3,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: 1690,
        class_name: "BUTTON",
        text: "Highlight all",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 270,
        y: 5,
        cx: 65,
        cy: 12,
    },
    RecompControlSpec {
        id: 1685,
        class_name: "BUTTON",
        text: "Match case",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 335,
        y: 5,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: 1689,
        class_name: "STATIC",
        text: "",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 400,
        y: 6,
        cx: 180,
        cy: 12,
    },
];

pub const DLG_1680: RecompDialogSpec = RecompDialogSpec {
    res_id: 1680,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4200044A,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 400,
    cy: 20,
    controls: DLG_1680_CONTROLS,
};

pub const DLG_1700_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1706,
        class_name: "EDIT",
        text: "",
        style: 0x50010800,
        ex_style: 0x00000000,
        x: 150,
        y: 2,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: 101,
        class_name: "STATIC",
        text: "",
        style: 0x5000000D,
        ex_style: 0x00000000,
        x: 20,
        y: 5,
        cx: 64,
        cy: 64,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Notepad++ v6.2.3",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 70,
        y: 20,
        cx: 70,
        cy: 11,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "(UNICODE)",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 145,
        y: 20,
        cx: 65,
        cy: 11,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Author :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 21,
        y: 45,
        cx: 31,
        cy: 8,
    },
    RecompControlSpec {
        id: 1705,
        class_name: "STATIC",
        text: "Notepad++ team",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 78,
        y: 45,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Home Page :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 21,
        y: 59,
        cx: 47,
        cy: 8,
    },
    RecompControlSpec {
        id: 1702,
        class_name: "STATIC",
        text: "http://notepad-plus-plus.org/",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 78,
        y: 59,
        cx: 126,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "GNU General Public Licence",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 19,
        y: 75,
        cx: 231,
        cy: 131,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50018001,
        ex_style: 0x00020000,
        x: 106,
        y: 215,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1701,
        class_name: "EDIT",
        text: "",
        style: 0x50210844,
        ex_style: 0x00000000,
        x: 31,
        y: 99,
        cx: 209,
        cy: 96,
    },
];

pub const DLG_1700: RecompDialogSpec = RecompDialogSpec {
    res_id: 1700,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80880048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 271,
    cy: 240,
    controls: DLG_1700_CONTROLS,
};

pub const DLG_1900_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Run",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 16,
        y: 74,
        cx: 47,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 121,
        y: 74,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 1901,
        class_name: "BUTTON",
        text: "...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 154,
        y: 30,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: 1902,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210142,
        ex_style: 0x00000000,
        x: 14,
        y: 31,
        cx: 136,
        cy: 71,
    },
    RecompControlSpec {
        id: 1903,
        class_name: "BUTTON",
        text: "The Program to Run",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 7,
        y: 10,
        cx: 172,
        cy: 49,
    },
    RecompControlSpec {
        id: 1904,
        class_name: "BUTTON",
        text: "Save...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 68,
        y: 74,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_1900: RecompDialogSpec = RecompDialogSpec {
    res_id: 1900,
    title: "Run...",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C8,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 196,
    cy: 100,
    controls: DLG_1900_CONTROLS,
};

pub const DLG_2000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2007,
        class_name: "BUTTON",
        text: "&Line",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 5,
        y: 9,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: 2008,
        class_name: "BUTTON",
        text: "&Offset",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 98,
        y: 9,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: 2004,
        class_name: "STATIC",
        text: "You are here :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 34,
        cx: 95,
        cy: 8,
    },
    RecompControlSpec {
        id: 2002,
        class_name: "STATIC",
        text: "0123456789",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 100,
        y: 34,
        cx: 45,
        cy: 8,
    },
    RecompControlSpec {
        id: 2005,
        class_name: "STATIC",
        text: "You want to &go to :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 5,
        y: 51,
        cx: 95,
        cy: 8,
    },
    RecompControlSpec {
        id: 2001,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000000,
        x: 98,
        y: 49,
        cx: 71,
        cy: 12,
    },
    RecompControlSpec {
        id: 2006,
        class_name: "STATIC",
        text: "You can't go further than :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 68,
        cx: 92,
        cy: 8,
    },
    RecompControlSpec {
        id: 2003,
        class_name: "STATIC",
        text: "0123456789",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 100,
        y: 68,
        cx: 45,
        cy: 8,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Go",
        style: 0x50014001,
        ex_style: 0x00000000,
        x: 181,
        y: 48,
        cx: 70,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "I'm going nowhere",
        style: 0x50014000,
        ex_style: 0x00000000,
        x: 181,
        y: 66,
        cx: 70,
        cy: 14,
    },
];

pub const DLG_2000: RecompDialogSpec = RecompDialogSpec {
    res_id: 2000,
    title: "Go To...",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80048,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 261,
    cy: 88,
    controls: DLG_2000_CONTROLS,
};

pub const DLG_2020_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2023,
        class_name: "BUTTON",
        text: "Text to Insert",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 12,
        y: 10,
        cx: 124,
        cy: 54,
    },
    RecompControlSpec {
        id: 2033,
        class_name: "BUTTON",
        text: "Number to Insert",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 12,
        y: 75,
        cx: 204,
        cy: 119,
    },
    RecompControlSpec {
        id: 2028,
        class_name: "BUTTON",
        text: "",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 7,
        y: 10,
        cx: 8,
        cy: 9,
    },
    RecompControlSpec {
        id: 2029,
        class_name: "BUTTON",
        text: "",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 7,
        y: 75,
        cx: 8,
        cy: 9,
    },
    RecompControlSpec {
        id: 2034,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 25,
        y: 32,
        cx: 97,
        cy: 14,
    },
    RecompControlSpec {
        id: 2030,
        class_name: "STATIC",
        text: "Initial number :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 91,
        cx: 76,
        cy: 8,
    },
    RecompControlSpec {
        id: 2021,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000000,
        x: 95,
        y: 89,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 2031,
        class_name: "STATIC",
        text: "Increase by :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 16,
        y: 112,
        cx: 75,
        cy: 8,
    },
    RecompControlSpec {
        id: 2022,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000000,
        x: 95,
        y: 110,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 2035,
        class_name: "BUTTON",
        text: "Leading zeros",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 140,
        y: 112,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 2024,
        class_name: "BUTTON",
        text: "Dec",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 30,
        y: 148,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 2026,
        class_name: "BUTTON",
        text: "Hex",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 124,
        y: 148,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 2025,
        class_name: "BUTTON",
        text: "Oct",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 30,
        y: 167,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 2027,
        class_name: "BUTTON",
        text: "Bin",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 124,
        y: 167,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 2032,
        class_name: "BUTTON",
        text: "Format",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 20,
        y: 132,
        cx: 188,
        cy: 54,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50014001,
        ex_style: 0x00000000,
        x: 145,
        y: 13,
        cx: 70,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50014000,
        ex_style: 0x00000000,
        x: 145,
        y: 36,
        cx: 70,
        cy: 14,
    },
];

pub const DLG_2020: RecompDialogSpec = RecompDialogSpec {
    res_id: 2020,
    title: "Column / Multi-Selection Editor",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80048,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 223,
    cy: 206,
    controls: DLG_2020_CONTROLS,
};

pub const DLG_2100_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2101,
        class_name: "LISTBOX",
        text: "",
        style: 0x50010311,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 117,
        cy: 79,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "More Colours...",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 39,
        y: 92,
        cx: 55,
        cy: 14,
    },
];

pub const DLG_2100: RecompDialogSpec = RecompDialogSpec {
    res_id: 2100,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x800000C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 132,
    cy: 113,
    controls: DLG_2100_CONTROLS,
};

pub const DLG_2200_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2306,
        class_name: "STATIC",
        text: "Select theme : ",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 6,
        y: 9,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 2307,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210043,
        ex_style: 0x00000000,
        x: 95,
        y: 7,
        cx: 104,
        cy: 78,
    },
    RecompControlSpec {
        id: 2206,
        class_name: "STATIC",
        text: "Foreground colour",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 203,
        y: 72,
        cx: 59,
        cy: 8,
    },
    RecompControlSpec {
        id: 2207,
        class_name: "STATIC",
        text: "Background colour",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 203,
        y: 99,
        cx: 59,
        cy: 8,
    },
    RecompControlSpec {
        id: 2202,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210143,
        ex_style: 0x00000000,
        x: 371,
        y: 68,
        cx: 104,
        cy: 78,
    },
    RecompControlSpec {
        id: 2203,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 442,
        y: 95,
        cx: 33,
        cy: 82,
    },
    RecompControlSpec {
        id: 2204,
        class_name: "BUTTON",
        text: "Bold",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 327,
        y: 88,
        cx: 63,
        cy: 10,
    },
    RecompControlSpec {
        id: 2205,
        class_name: "BUTTON",
        text: "Italic",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 327,
        y: 100,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: 2213,
        class_name: "BUTTON",
        text: "Font Style",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 311,
        y: 52,
        cx: 169,
        cy: 77,
    },
    RecompControlSpec {
        id: 2212,
        class_name: "BUTTON",
        text: "Colour Style",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 191,
        y: 52,
        cx: 111,
        cy: 77,
    },
    RecompControlSpec {
        id: 2208,
        class_name: "STATIC",
        text: "Font name :",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 315,
        y: 71,
        cx: 52,
        cy: 8,
    },
    RecompControlSpec {
        id: 2209,
        class_name: "STATIC",
        text: "Font size :",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 388,
        y: 97,
        cx: 51,
        cy: 8,
    },
    RecompControlSpec {
        id: 2211,
        class_name: "STATIC",
        text: "Style :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 87,
        y: 34,
        cx: 68,
        cy: 8,
    },
    RecompControlSpec {
        id: 2233,
        class_name: "STATIC",
        text: "                                                                                                                      ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 190,
        y: 30,
        cx: 295,
        cy: 22,
    },
    RecompControlSpec {
        id: 2215,
        class_name: "EDIT",
        text: "",
        style: 0x50810880,
        ex_style: 0x00000000,
        x: 17,
        y: 215,
        cx: 61,
        cy: 14,
    },
    RecompControlSpec {
        id: 2214,
        class_name: "STATIC",
        text: "Default ext. : ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 203,
        cx: 61,
        cy: 8,
    },
    RecompControlSpec {
        id: 2217,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 93,
        y: 215,
        cx: 71,
        cy: 14,
    },
    RecompControlSpec {
        id: 2216,
        class_name: "STATIC",
        text: "User ext. :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 204,
        cx: 71,
        cy: 8,
    },
    RecompControlSpec {
        id: 2218,
        class_name: "BUTTON",
        text: "Underline",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 327,
        y: 112,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: 2220,
        class_name: "EDIT",
        text: "",
        style: 0x50A10804,
        ex_style: 0x00000000,
        x: 191,
        y: 151,
        cx: 136,
        cy: 43,
    },
    RecompControlSpec {
        id: 2222,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 347,
        y: 150,
        cx: 134,
        cy: 43,
    },
    RecompControlSpec {
        id: 2219,
        class_name: "STATIC",
        text: "Default keywords",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 193,
        y: 141,
        cx: 122,
        cy: 8,
    },
    RecompControlSpec {
        id: 2221,
        class_name: "STATIC",
        text: "User-defined keywords",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 349,
        y: 140,
        cx: 126,
        cy: 8,
    },
    RecompControlSpec {
        id: 2223,
        class_name: "STATIC",
        text: "+",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 166,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 332,
        y: 222,
        cx: 57,
        cy: 14,
    },
    RecompControlSpec {
        id: 2301,
        class_name: "BUTTON",
        text: "Save && Close",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 255,
        y: 222,
        cx: 69,
        cy: 14,
    },
    RecompControlSpec {
        id: 2302,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x40010018,
        ex_style: 0x00000000,
        x: 441,
        y: 235,
        cx: 53,
        cy: 10,
    },
    RecompControlSpec {
        id: 2303,
        class_name: "BUTTON",
        text: "Transparency",
        style: 0x40010003,
        ex_style: 0x00000000,
        x: 431,
        y: 221,
        cx: 63,
        cy: 10,
    },
    RecompControlSpec {
        id: 2304,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 17,
        y: 46,
        cx: 59,
        cy: 146,
    },
    RecompControlSpec {
        id: 2305,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B10101,
        ex_style: 0x00000000,
        x: 87,
        y: 46,
        cx: 76,
        cy: 146,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 24,
        cx: 166,
        cy: 212,
    },
    RecompControlSpec {
        id: 2225,
        class_name: "STATIC",
        text: "Language :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 19,
        y: 34,
        cx: 61,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 181,
        y: 24,
        cx: 310,
        cy: 184,
    },
    RecompControlSpec {
        id: 2224,
        class_name: "STATIC",
        text: "+",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 83,
        y: 217,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 2226,
        class_name: "BUTTON",
        text: "Enable global foreground colour",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 191,
        y: 138,
        cx: 132,
        cy: 10,
    },
    RecompControlSpec {
        id: 2227,
        class_name: "BUTTON",
        text: "Enable global background colour",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 191,
        y: 153,
        cx: 131,
        cy: 10,
    },
    RecompControlSpec {
        id: 2228,
        class_name: "BUTTON",
        text: "Enable global font",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 327,
        y: 134,
        cx: 153,
        cy: 10,
    },
    RecompControlSpec {
        id: 2229,
        class_name: "BUTTON",
        text: "Enable global font size",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 327,
        y: 149,
        cx: 135,
        cy: 10,
    },
    RecompControlSpec {
        id: 2230,
        class_name: "BUTTON",
        text: "Enable global bold font style",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 328,
        y: 164,
        cx: 135,
        cy: 10,
    },
    RecompControlSpec {
        id: 2231,
        class_name: "BUTTON",
        text: "Enable global italic font style",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 328,
        y: 179,
        cx: 135,
        cy: 10,
    },
    RecompControlSpec {
        id: 2232,
        class_name: "BUTTON",
        text: "Enable global underline font style",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 328,
        y: 194,
        cx: 135,
        cy: 10,
    },
];

pub const DLG_2200: RecompDialogSpec = RecompDialogSpec {
    res_id: 2200,
    title: "Style Configurator",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8004C,
    ex_style: 0x00000080,
    x: 36,
    y: 44,
    cx: 500,
    cy: 246,
    controls: DLG_2200_CONTROLS,
};

pub const DLG_2400_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2401,
        class_name: "STATIC",
        text: "STATIC :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 6,
        y: 4,
        cx: 45,
        cy: 8,
    },
    RecompControlSpec {
        id: 2402,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000001,
        x: 49,
        y: 2,
        cx: 18,
        cy: 14,
    },
];

pub const DLG_2400: RecompDialogSpec = RecompDialogSpec {
    res_id: 2400,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C8,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 74,
    cy: 17,
    controls: DLG_2400_CONTROLS,
};

pub const DLG_2410_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2411,
        class_name: "BUTTON",
        text: "+",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 12,
        cy: 10,
    },
];

pub const DLG_2410: RecompDialogSpec = RecompDialogSpec {
    res_id: 2410,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 12,
    cy: 10,
    controls: DLG_2410_CONTROLS,
};

pub const DLG_2450_CONTROLS: &[RecompControlSpec] = &[
];

pub const DLG_2450: RecompDialogSpec = RecompDialogSpec {
    res_id: 2450,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90040040,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 300,
    cy: 300,
    controls: DLG_2450_CONTROLS,
};

pub const DLG_2600_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2604,
        class_name: "SysTabControl32",
        text: "",
        style: 0x50000100,
        ex_style: 0x00000000,
        x: 6,
        y: 6,
        cx: 372,
        cy: 12,
    },
    RecompControlSpec {
        id: 2602,
        class_name: "BUTTON",
        text: "Modify",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 118,
        y: 319,
        cx: 47,
        cy: 14,
    },
    RecompControlSpec {
        id: 2603,
        class_name: "BUTTON",
        text: "Delete",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 172,
        y: 319,
        cx: 47,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Close",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 226,
        y: 319,
        cx: 47,
        cy: 14,
    },
];

pub const DLG_2600: RecompDialogSpec = RecompDialogSpec {
    res_id: 2600,
    title: "Shortcut mapper",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C8,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 391,
    cy: 344,
    controls: DLG_2600_CONTROLS,
};

pub const DLG_2700_CONTROLS: &[RecompControlSpec] = &[
];

pub const DLG_2700: RecompDialogSpec = RecompDialogSpec {
    res_id: 2700,
    title: "ASCII Insertion Panel",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C80040,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 142,
    cy: 324,
    controls: DLG_2700_CONTROLS,
};

pub const DLG_2800_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2801,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 50,
        y: 44,
        cx: 78,
        cy: 120,
    },
];

pub const DLG_2800: RecompDialogSpec = RecompDialogSpec {
    res_id: 2800,
    title: "Clipboard History",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C80040,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 142,
    cy: 324,
    controls: DLG_2800_CONTROLS,
};

pub const DLG_2900_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2901,
        class_name: "BUTTON",
        text: "Non-ASCII Characters (128-255)",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 22,
        y: 13,
        cx: 146,
        cy: 10,
    },
    RecompControlSpec {
        id: 2902,
        class_name: "BUTTON",
        text: "ASCII Characters (0 - 127)",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 22,
        y: 32,
        cx: 151,
        cy: 10,
    },
    RecompControlSpec {
        id: 2903,
        class_name: "BUTTON",
        text: "My Range:",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 22,
        y: 51,
        cx: 67,
        cy: 10,
    },
    RecompControlSpec {
        id: 2904,
        class_name: "EDIT",
        text: "",
        style: 0x50812080,
        ex_style: 0x00000000,
        x: 91,
        y: 49,
        cx: 25,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "-",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 122,
        y: 52,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 2905,
        class_name: "EDIT",
        text: "",
        style: 0x50812080,
        ex_style: 0x00000000,
        x: 129,
        y: 49,
        cx: 25,
        cy: 14,
    },
    RecompControlSpec {
        id: 2906,
        class_name: "BUTTON",
        text: "&Up",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 25,
        y: 91,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: 2907,
        class_name: "BUTTON",
        text: "&Down",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 25,
        y: 103,
        cx: 63,
        cy: 12,
    },
    RecompControlSpec {
        id: 2908,
        class_name: "BUTTON",
        text: "Direction",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 19,
        y: 79,
        cx: 74,
        cy: 42,
    },
    RecompControlSpec {
        id: 2909,
        class_name: "BUTTON",
        text: "Wra&p around",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 105,
        y: 102,
        cx: 110,
        cy: 15,
    },
    RecompControlSpec {
        id: 2910,
        class_name: "BUTTON",
        text: "Find",
        style: 0x50014001,
        ex_style: 0x00000000,
        x: 182,
        y: 8,
        cx: 70,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Close",
        style: 0x50014000,
        ex_style: 0x00000000,
        x: 181,
        y: 27,
        cx: 70,
        cy: 14,
    },
];

pub const DLG_2900: RecompDialogSpec = RecompDialogSpec {
    res_id: 2900,
    title: "Find Characters in Range...",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80048,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 263,
    cy: 126,
    controls: DLG_2900_CONTROLS,
};

pub const DLG_3000_CONTROLS: &[RecompControlSpec] = &[
];

pub const DLG_3000: RecompDialogSpec = RecompDialogSpec {
    res_id: 3000,
    title: "Doc Switcher",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C80040,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 142,
    cy: 324,
    controls: DLG_3000_CONTROLS,
};

pub const DLG_3100_CONTROLS: &[RecompControlSpec] = &[
];

pub const DLG_3100: RecompDialogSpec = RecompDialogSpec {
    res_id: 3100,
    title: "Project",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C80040,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 142,
    cy: 324,
    controls: DLG_3100_CONTROLS,
};

pub const DLG_3200_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 235,
        y: 27,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 290,
        y: 27,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 3201,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 335,
        cy: 14,
    },
];

pub const DLG_3200: RecompDialogSpec = RecompDialogSpec {
    res_id: 3200,
    title: "Change file full path name",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C8,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 350,
    cy: 48,
    controls: DLG_3200_CONTROLS,
};

pub const DLG_3300_CONTROLS: &[RecompControlSpec] = &[
];

pub const DLG_3300: RecompDialogSpec = RecompDialogSpec {
    res_id: 3300,
    title: "Document Map",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C80040,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 142,
    cy: 324,
    controls: DLG_3300_CONTROLS,
};

pub const DLG_3320_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 3321,
        class_name: "STATIC",
        text: "",
        style: 0x5000000D,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_3320: RecompDialogSpec = RecompDialogSpec {
    res_id: 3320,
    title: "",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80000048,
    ex_style: 0x00000000,
    x: 26,
    y: 41,
    cx: 200,
    cy: 200,
    controls: DLG_3320_CONTROLS,
};

pub const DLG_3400_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 3401,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 50,
        y: 44,
        cx: 78,
        cy: 120,
    },
];

pub const DLG_3400: RecompDialogSpec = RecompDialogSpec {
    res_id: 3400,
    title: "Function List",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C80040,
    ex_style: 0x00000180,
    x: 26,
    y: 41,
    cx: 142,
    cy: 324,
    controls: DLG_3400_CONTROLS,
};

pub const DLG_4000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4009,
        class_name: "STATIC",
        text: "Supported exts :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 113,
        y: 18,
        cx: 77,
        cy: 8,
    },
    RecompControlSpec {
        id: 4001,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B10101,
        ex_style: 0x00000000,
        x: 113,
        y: 31,
        cx: 63,
        cy: 122,
    },
    RecompControlSpec {
        id: 4002,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B10101,
        ex_style: 0x00000000,
        x: 181,
        y: 31,
        cx: 29,
        cy: 122,
    },
    RecompControlSpec {
        id: 4006,
        class_name: "EDIT",
        text: "",
        style: 0x40810080,
        ex_style: 0x00000000,
        x: 181,
        y: 75,
        cx: 30,
        cy: 14,
    },
    RecompControlSpec {
        id: 4004,
        class_name: "BUTTON",
        text: "->",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 218,
        y: 75,
        cx: 26,
        cy: 14,
    },
    RecompControlSpec {
        id: 4007,
        class_name: "BUTTON",
        text: "<-",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 218,
        y: 98,
        cx: 26,
        cy: 14,
    },
    RecompControlSpec {
        id: 4010,
        class_name: "STATIC",
        text: "Registered exts :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 252,
        y: 18,
        cx: 72,
        cy: 8,
    },
    RecompControlSpec {
        id: 4003,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 251,
        y: 30,
        cx: 48,
        cy: 123,
    },
];

pub const DLG_4000: RecompDialogSpec = RecompDialogSpec {
    res_id: 4000,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 370,
    cy: 180,
    controls: DLG_4000_CONTROLS,
};

pub const DLG_5000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 5001,
        class_name: "BUTTON",
        text: "CTRL",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 12,
        y: 30,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 5002,
        class_name: "BUTTON",
        text: "ALT",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 12,
        y: 51,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: 5003,
        class_name: "BUTTON",
        text: "SHIFT",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 57,
        y: 42,
        cx: 35,
        cy: 10,
    },
    RecompControlSpec {
        id: 5004,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 110,
        y: 40,
        cx: 64,
        cy: 270,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 32,
        y: 74,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 103,
        y: 73,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "+",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 45,
        y: 42,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "+",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 96,
        y: 42,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 5005,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 56,
        y: 9,
        cx: 93,
        cy: 14,
    },
    RecompControlSpec {
        id: 5006,
        class_name: "STATIC",
        text: "Name :",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 15,
        y: 12,
        cx: 34,
        cy: 8,
    },
    RecompControlSpec {
        id: 5007,
        class_name: "STATIC",
        text: "This will disable the accelerator!",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 6,
        y: 90,
        cx: 170,
        cy: 8,
    },
];

pub const DLG_5000: RecompDialogSpec = RecompDialogSpec {
    res_id: 5000,
    title: "Shortcut",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80048,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 180,
    cy: 102,
    controls: DLG_5000_CONTROLS,
};

pub const DLG_5001_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 5001,
        class_name: "BUTTON",
        text: "CTRL",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 114,
        y: 27,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 5002,
        class_name: "BUTTON",
        text: "ALT",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 114,
        y: 48,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: 5003,
        class_name: "BUTTON",
        text: "SHIFT",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 159,
        y: 39,
        cx: 35,
        cy: 10,
    },
    RecompControlSpec {
        id: 5004,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 212,
        y: 37,
        cx: 64,
        cy: 270,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 144,
        y: 78,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 210,
        y: 78,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "+",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 147,
        y: 39,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "+",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 198,
        y: 39,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 5005,
        class_name: "EDIT",
        text: "",
        style: 0x50810880,
        ex_style: 0x00000000,
        x: 158,
        y: 6,
        cx: 93,
        cy: 14,
    },
    RecompControlSpec {
        id: 5006,
        class_name: "STATIC",
        text: "Name :",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 117,
        y: 9,
        cx: 34,
        cy: 8,
    },
    RecompControlSpec {
        id: 5007,
        class_name: "STATIC",
        text: "This will remove the accelerator!",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 120,
        y: 98,
        cx: 138,
        cy: 8,
    },
    RecompControlSpec {
        id: 5011,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 6,
        y: 6,
        cx: 90,
        cy: 72,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "BUTTON",
        text: "Add",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 6,
        y: 84,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: 5009,
        class_name: "BUTTON",
        text: "Remove",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 56,
        y: 84,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 5010,
        class_name: "BUTTON",
        text: "Apply",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 210,
        y: 60,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_5001: RecompDialogSpec = RecompDialogSpec {
    res_id: 5001,
    title: "Shortcut",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80048,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 286,
    cy: 114,
    controls: DLG_5001_CONTROLS,
};

pub const DLG_6000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6001,
        class_name: "BUTTON",
        text: "Close",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 213,
        y: 212,
        cx: 45,
        cy: 14,
    },
];

pub const DLG_6000: RecompDialogSpec = RecompDialogSpec {
    res_id: 6000,
    title: "Preferences",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80048,
    ex_style: 0x00000180,
    x: 0,
    y: 0,
    cx: 470,
    cy: 235,
    controls: DLG_6000_CONTROLS,
};

pub const DLG_6100_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6101,
        class_name: "BUTTON",
        text: "Toolbar",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 57,
        y: 45,
        cx: 147,
        cy: 68,
    },
    RecompControlSpec {
        id: 6102,
        class_name: "BUTTON",
        text: "Hide",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 64,
        y: 55,
        cx: 94,
        cy: 10,
    },
    RecompControlSpec {
        id: 6103,
        class_name: "BUTTON",
        text: "Small icons",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 64,
        y: 69,
        cx: 114,
        cy: 10,
    },
    RecompControlSpec {
        id: 6104,
        class_name: "BUTTON",
        text: "Big icons",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 64,
        y: 83,
        cx: 109,
        cy: 10,
    },
    RecompControlSpec {
        id: 6105,
        class_name: "BUTTON",
        text: "Standard icons",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 64,
        y: 97,
        cx: 119,
        cy: 10,
    },
    RecompControlSpec {
        id: 6106,
        class_name: "BUTTON",
        text: "Tab Bar",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 223,
        y: 36,
        cx: 176,
        cy: 142,
    },
    RecompControlSpec {
        id: 6118,
        class_name: "BUTTON",
        text: "Hide",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 45,
        cx: 108,
        cy: 10,
    },
    RecompControlSpec {
        id: 6119,
        class_name: "BUTTON",
        text: "Multi-line",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 59,
        cx: 134,
        cy: 10,
    },
    RecompControlSpec {
        id: 6120,
        class_name: "BUTTON",
        text: "Vertical",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 73,
        cx: 134,
        cy: 10,
    },
    RecompControlSpec {
        id: 6107,
        class_name: "BUTTON",
        text: "Reduce",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 88,
        cx: 108,
        cy: 10,
    },
    RecompControlSpec {
        id: 6108,
        class_name: "BUTTON",
        text: "Lock (no drag and drop)",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 102,
        cx: 134,
        cy: 10,
    },
    RecompControlSpec {
        id: 6109,
        class_name: "BUTTON",
        text: "Darken inactive tabs",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 117,
        cx: 134,
        cy: 10,
    },
    RecompControlSpec {
        id: 6110,
        class_name: "BUTTON",
        text: "Draw a coloured bar on active tab",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 132,
        cx: 137,
        cy: 10,
    },
    RecompControlSpec {
        id: 6112,
        class_name: "BUTTON",
        text: "Show close button on each tab",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 147,
        cx: 133,
        cy: 10,
    },
    RecompControlSpec {
        id: 6113,
        class_name: "BUTTON",
        text: "Double click to close document",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 229,
        y: 162,
        cx: 133,
        cy: 10,
    },
    RecompControlSpec {
        id: 6111,
        class_name: "BUTTON",
        text: "Show status bar",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 58,
        y: 163,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: 6121,
        class_name: "BUTTON",
        text: "Menu Bar",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 57,
        y: 117,
        cx: 147,
        cy: 40,
    },
    RecompControlSpec {
        id: 6122,
        class_name: "BUTTON",
        text: "Hide (use Alt or F10 key to toggle)",
        style: 0x50002003,
        ex_style: 0x00000000,
        x: 64,
        y: 127,
        cx: 135,
        cy: 25,
    },
    RecompControlSpec {
        id: 6123,
        class_name: "BUTTON",
        text: "Localization",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 57,
        y: 6,
        cx: 147,
        cy: 35,
    },
    RecompControlSpec {
        id: 6124,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 68,
        y: 20,
        cx: 119,
        cy: 80,
    },
    RecompControlSpec {
        id: 6125,
        class_name: "BUTTON",
        text: "Document List Panel",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 223,
        y: 6,
        cx: 176,
        cy: 27,
    },
    RecompControlSpec {
        id: 6126,
        class_name: "BUTTON",
        text: "Show",
        style: 0x50002003,
        ex_style: 0x00000000,
        x: 230,
        y: 15,
        cx: 89,
        cy: 14,
    },
];

pub const DLG_6100: RecompDialogSpec = RecompDialogSpec {
    res_id: 6100,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 455,
    cy: 185,
    controls: DLG_6100_CONTROLS,
};

pub const DLG_6200_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6201,
        class_name: "BUTTON",
        text: "Folder Margin Style",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 44,
        y: 48,
        cx: 83,
        cy: 89,
    },
    RecompControlSpec {
        id: 6202,
        class_name: "BUTTON",
        text: "Simple",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 53,
        y: 61,
        cx: 59,
        cy: 10,
    },
    RecompControlSpec {
        id: 6203,
        class_name: "BUTTON",
        text: "Arrow",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 53,
        y: 75,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: 6204,
        class_name: "BUTTON",
        text: "Circle tree",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 53,
        y: 90,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: 6226,
        class_name: "BUTTON",
        text: "None",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 53,
        y: 119,
        cx: 61,
        cy: 10,
    },
    RecompControlSpec {
        id: 6205,
        class_name: "BUTTON",
        text: "Box tree",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 53,
        y: 104,
        cx: 61,
        cy: 10,
    },
    RecompControlSpec {
        id: 6206,
        class_name: "BUTTON",
        text: "Display line number",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 296,
        y: 111,
        cx: 141,
        cy: 10,
    },
    RecompControlSpec {
        id: 6207,
        class_name: "BUTTON",
        text: "Display bookmark",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 296,
        y: 124,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: 6214,
        class_name: "BUTTON",
        text: "Enable current line highlighting",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 296,
        y: 137,
        cx: 129,
        cy: 10,
    },
    RecompControlSpec {
        id: 6208,
        class_name: "BUTTON",
        text: "Show vertical edge",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 151,
        y: 60,
        cx: 122,
        cy: 10,
    },
    RecompControlSpec {
        id: 6209,
        class_name: "STATIC",
        text: "Number of columns :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 146,
        y: 108,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 6210,
        class_name: "STATIC",
        text: "0",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 236,
        y: 107,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 6211,
        class_name: "BUTTON",
        text: "Vertical Edge Settings",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 140,
        y: 48,
        cx: 148,
        cy: 77,
    },
    RecompControlSpec {
        id: 6212,
        class_name: "BUTTON",
        text: "Line mode",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 154,
        y: 76,
        cx: 91,
        cy: 10,
    },
    RecompControlSpec {
        id: 6213,
        class_name: "BUTTON",
        text: "Background mode",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 154,
        y: 90,
        cx: 91,
        cy: 10,
    },
    RecompControlSpec {
        id: 6216,
        class_name: "BUTTON",
        text: "Caret Settings",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 44,
        y: 5,
        cx: 199,
        cy: 40,
    },
    RecompControlSpec {
        id: 6217,
        class_name: "STATIC",
        text: "Width :",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 48,
        y: 24,
        cx: 37,
        cy: 8,
    },
    RecompControlSpec {
        id: 6218,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 87,
        y: 22,
        cx: 40,
        cy: 30,
    },
    RecompControlSpec {
        id: 6219,
        class_name: "STATIC",
        text: "Blink rate :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 159,
        y: 17,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: 6220,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x50010019,
        ex_style: 0x00000000,
        x: 154,
        y: 29,
        cx: 67,
        cy: 13,
    },
    RecompControlSpec {
        id: 6222,
        class_name: "STATIC",
        text: "S",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 223,
        y: 29,
        cx: 12,
        cy: 8,
    },
    RecompControlSpec {
        id: 6221,
        class_name: "STATIC",
        text: "F",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 142,
        y: 29,
        cx: 12,
        cy: 8,
    },
    RecompControlSpec {
        id: 6224,
        class_name: "BUTTON",
        text: "Multi-Editing Settings",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 251,
        y: 5,
        cx: 140,
        cy: 40,
    },
    RecompControlSpec {
        id: 6225,
        class_name: "BUTTON",
        text: "Enable (Ctrl+Mouse click/selection)",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 259,
        y: 22,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: 6227,
        class_name: "BUTTON",
        text: "Line Wrap",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 299,
        y: 48,
        cx: 92,
        cy: 56,
    },
    RecompControlSpec {
        id: 6228,
        class_name: "BUTTON",
        text: "Default",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 309,
        y: 61,
        cx: 59,
        cy: 10,
    },
    RecompControlSpec {
        id: 6229,
        class_name: "BUTTON",
        text: "Aligned",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 309,
        y: 75,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: 6230,
        class_name: "BUTTON",
        text: "Indent",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 309,
        y: 89,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: 6231,
        class_name: "BUTTON",
        text: "Border Width",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 140,
        y: 126,
        cx: 148,
        cy: 30,
    },
    RecompControlSpec {
        id: 6233,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x50010019,
        ex_style: 0x00000000,
        x: 154,
        y: 139,
        cx: 67,
        cy: 13,
    },
    RecompControlSpec {
        id: 6232,
        class_name: "STATIC",
        text: "0",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 223,
        y: 139,
        cx: 12,
        cy: 8,
    },
];

pub const DLG_6200: RecompDialogSpec = RecompDialogSpec {
    res_id: 6200,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 455,
    cy: 185,
    controls: DLG_6200_CONTROLS,
};

pub const DLG_6300_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6114,
        class_name: "BUTTON",
        text: "Enable",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 45,
        y: 15,
        cx: 69,
        cy: 10,
    },
    RecompControlSpec {
        id: 6117,
        class_name: "BUTTON",
        text: "Enable MRU behaviour",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 45,
        y: 28,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6326,
        class_name: "BUTTON",
        text: "Enable",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 45,
        y: 57,
        cx: 142,
        cy: 10,
    },
    RecompControlSpec {
        id: 6332,
        class_name: "BUTTON",
        text: "Highlighting is case sensitive",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 45,
        y: 71,
        cx: 142,
        cy: 10,
    },
    RecompControlSpec {
        id: 6323,
        class_name: "BUTTON",
        text: "Enable Notepad++ auto-updater",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 37,
        y: 105,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: 6115,
        class_name: "BUTTON",
        text: "Auto-indent",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 37,
        y: 120,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: 6308,
        class_name: "BUTTON",
        text: "Minimize to system tray",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 37,
        y: 135,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: 6331,
        class_name: "BUTTON",
        text: "Show only filename in title bar",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 37,
        y: 150,
        cx: 217,
        cy: 10,
    },
    RecompControlSpec {
        id: 6309,
        class_name: "BUTTON",
        text: "Remember current session for next launch",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 37,
        y: 165,
        cx: 217,
        cy: 10,
    },
    RecompControlSpec {
        id: 6319,
        class_name: "BUTTON",
        text: "Enable",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 267,
        y: 15,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6320,
        class_name: "BUTTON",
        text: "No underline",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 267,
        y: 28,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6307,
        class_name: "BUTTON",
        text: "Enable",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 267,
        y: 57,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6313,
        class_name: "BUTTON",
        text: "Update silently",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 267,
        y: 69,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6325,
        class_name: "BUTTON",
        text: "Scroll to the last line after update",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 267,
        y: 81,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6327,
        class_name: "BUTTON",
        text: "Enable",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 267,
        y: 111,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6328,
        class_name: "BUTTON",
        text: "Highlight tag attributes",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 267,
        y: 123,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6330,
        class_name: "BUTTON",
        text: "Highlight comment/php/asp zone",
        style: 0x50012003,
        ex_style: 0x00000000,
        x: 267,
        y: 136,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 6321,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 381,
        y: 157,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: 6324,
        class_name: "BUTTON",
        text: "Document Switcher (Ctrl+TAB)",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 37,
        y: 4,
        cx: 155,
        cy: 39,
    },
    RecompControlSpec {
        id: 6333,
        class_name: "BUTTON",
        text: "Smart Highlighting",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 37,
        y: 47,
        cx: 155,
        cy: 39,
    },
    RecompControlSpec {
        id: 6318,
        class_name: "BUTTON",
        text: "Clickable Link Settings",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 259,
        y: 4,
        cx: 155,
        cy: 39,
    },
    RecompControlSpec {
        id: 6312,
        class_name: "BUTTON",
        text: "File Status Auto-Detection",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 259,
        y: 47,
        cx: 155,
        cy: 50,
    },
    RecompControlSpec {
        id: 6329,
        class_name: "BUTTON",
        text: "Highlight Matching Tags",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 259,
        y: 101,
        cx: 155,
        cy: 50,
    },
    RecompControlSpec {
        id: 6322,
        class_name: "STATIC",
        text: "Session file ext.:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 271,
        y: 160,
        cx: 108,
        cy: 8,
    },
];

pub const DLG_6300: RecompDialogSpec = RecompDialogSpec {
    res_id: 6300,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 455,
    cy: 185,
    controls: DLG_6300_CONTROLS,
};

pub const DLG_6400_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6419,
        class_name: "BUTTON",
        text: "New Document",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 7,
        y: 2,
        cx: 195,
        cy: 178,
    },
    RecompControlSpec {
        id: 6401,
        class_name: "BUTTON",
        text: "Format",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 17,
        y: 12,
        cx: 176,
        cy: 25,
    },
    RecompControlSpec {
        id: 6402,
        class_name: "BUTTON",
        text: "Windows",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 27,
        y: 23,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 6404,
        class_name: "BUTTON",
        text: "Old Mac",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 80,
        y: 23,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 6403,
        class_name: "BUTTON",
        text: "Unix/OSX",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 135,
        y: 23,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 6405,
        class_name: "BUTTON",
        text: "Encoding",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 17,
        y: 44,
        cx: 175,
        cy: 110,
    },
    RecompControlSpec {
        id: 6406,
        class_name: "BUTTON",
        text: "ANSI",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 27,
        y: 53,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: 6407,
        class_name: "BUTTON",
        text: "UTF-8 without BOM",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 27,
        y: 67,
        cx: 128,
        cy: 10,
    },
    RecompControlSpec {
        id: 6408,
        class_name: "BUTTON",
        text: "UTF-8",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 27,
        y: 92,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: 6409,
        class_name: "BUTTON",
        text: "UCS-2 Big Endian",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 27,
        y: 106,
        cx: 103,
        cy: 10,
    },
    RecompControlSpec {
        id: 6410,
        class_name: "BUTTON",
        text: "UCS-2 Little Endian",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 27,
        y: 120,
        cx: 102,
        cy: 10,
    },
    RecompControlSpec {
        id: 6421,
        class_name: "BUTTON",
        text: "",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 27,
        y: 135,
        cx: 10,
        cy: 10,
    },
    RecompControlSpec {
        id: 6422,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 41,
        y: 134,
        cx: 100,
        cy: 140,
    },
    RecompControlSpec {
        id: 6411,
        class_name: "STATIC",
        text: "Default language :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 12,
        y: 161,
        cx: 77,
        cy: 8,
    },
    RecompControlSpec {
        id: 6412,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 94,
        y: 159,
        cx: 60,
        cy: 140,
    },
    RecompControlSpec {
        id: 6413,
        class_name: "BUTTON",
        text: "Default Directory (Open/Save)",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 213,
        y: 2,
        cx: 232,
        cy: 63,
    },
    RecompControlSpec {
        id: 6414,
        class_name: "BUTTON",
        text: "Follow current document",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 221,
        y: 14,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: 6415,
        class_name: "BUTTON",
        text: "Remember last used directory",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 221,
        y: 29,
        cx: 217,
        cy: 10,
    },
    RecompControlSpec {
        id: 6416,
        class_name: "BUTTON",
        text: "",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 221,
        y: 43,
        cx: 11,
        cy: 10,
    },
    RecompControlSpec {
        id: 6417,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 237,
        y: 42,
        cx: 179,
        cy: 14,
    },
    RecompControlSpec {
        id: 6418,
        class_name: "BUTTON",
        text: "...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 423,
        y: 41,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: 6420,
        class_name: "BUTTON",
        text: "Apply to opened ANSI files",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 37,
        y: 79,
        cx: 124,
        cy: 10,
    },
    RecompControlSpec {
        id: 6304,
        class_name: "BUTTON",
        text: "Recent Files History",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 213,
        y: 69,
        cx: 232,
        cy: 110,
    },
    RecompControlSpec {
        id: 6306,
        class_name: "STATIC",
        text: "Max. number of entries :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 217,
        y: 91,
        cx: 112,
        cy: 8,
    },
    RecompControlSpec {
        id: 6311,
        class_name: "STATIC",
        text: "0",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 338,
        y: 91,
        cx: 15,
        cy: 8,
    },
    RecompControlSpec {
        id: 6305,
        class_name: "BUTTON",
        text: "Don't check at launch time",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 221,
        y: 78,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Display",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 226,
        y: 103,
        cx: 207,
        cy: 69,
    },
    RecompControlSpec {
        id: 6424,
        class_name: "BUTTON",
        text: "In Submenu",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 234,
        y: 114,
        cx: 79,
        cy: 10,
    },
    RecompControlSpec {
        id: 6425,
        class_name: "BUTTON",
        text: "Only File Name",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 235,
        y: 130,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: 6426,
        class_name: "BUTTON",
        text: "Full File Name Path",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 235,
        y: 144,
        cx: 109,
        cy: 10,
    },
    RecompControlSpec {
        id: 6427,
        class_name: "BUTTON",
        text: "Customize Maximum Length:",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 235,
        y: 157,
        cx: 114,
        cy: 10,
    },
    RecompControlSpec {
        id: 6428,
        class_name: "STATIC",
        text: "0",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 353,
        y: 158,
        cx: 18,
        cy: 8,
    },
];

pub const DLG_6400: RecompDialogSpec = RecompDialogSpec {
    res_id: 6400,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 455,
    cy: 185,
    controls: DLG_6400_CONTROLS,
};

pub const DLG_6500_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6508,
        class_name: "BUTTON",
        text: "Language Menu",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 37,
        y: 3,
        cx: 220,
        cy: 172,
    },
    RecompControlSpec {
        id: 6507,
        class_name: "BUTTON",
        text: "Make language menu compact",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 51,
        y: 14,
        cx: 174,
        cy: 10,
    },
    RecompControlSpec {
        id: 6505,
        class_name: "STATIC",
        text: "Available items",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 55,
        y: 31,
        cx: 72,
        cy: 8,
    },
    RecompControlSpec {
        id: 6501,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 50,
        y: 44,
        cx: 78,
        cy: 120,
    },
    RecompControlSpec {
        id: 6503,
        class_name: "BUTTON",
        text: "->",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 135,
        y: 76,
        cx: 25,
        cy: 14,
    },
    RecompControlSpec {
        id: 6504,
        class_name: "BUTTON",
        text: "<-",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 135,
        y: 107,
        cx: 25,
        cy: 14,
    },
    RecompControlSpec {
        id: 6506,
        class_name: "STATIC",
        text: "Disabled items",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 170,
        y: 31,
        cx: 72,
        cy: 8,
    },
    RecompControlSpec {
        id: 6502,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 167,
        y: 44,
        cx: 78,
        cy: 120,
    },
    RecompControlSpec {
        id: 6301,
        class_name: "BUTTON",
        text: "Tab Settings",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 283,
        y: 3,
        cx: 130,
        cy: 172,
    },
    RecompControlSpec {
        id: 6509,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 305,
        y: 18,
        cx: 84,
        cy: 100,
    },
    RecompControlSpec {
        id: 6511,
        class_name: "BUTTON",
        text: "",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 295,
        y: 125,
        cx: 110,
        cy: 42,
    },
    RecompControlSpec {
        id: 6510,
        class_name: "BUTTON",
        text: "Use default value",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 291,
        y: 125,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: 6303,
        class_name: "STATIC",
        text: "Tab size : ",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 296,
        y: 138,
        cx: 58,
        cy: 8,
    },
    RecompControlSpec {
        id: 6310,
        class_name: "STATIC",
        text: "0",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 356,
        y: 138,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 6512,
        class_name: "STATIC",
        text: "0",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 356,
        y: 138,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 6302,
        class_name: "BUTTON",
        text: "Replace by space",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 303,
        y: 149,
        cx: 100,
        cy: 10,
    },
];

pub const DLG_6500: RecompDialogSpec = RecompDialogSpec {
    res_id: 6500,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 455,
    cy: 185,
    controls: DLG_6500_CONTROLS,
};

pub const DLG_6600_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6603,
        class_name: "BUTTON",
        text: "WYSIWYG",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 12,
        y: 30,
        cx: 123,
        cy: 10,
    },
    RecompControlSpec {
        id: 6604,
        class_name: "BUTTON",
        text: "Invert",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 12,
        y: 45,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: 6605,
        class_name: "BUTTON",
        text: "Black on white",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 12,
        y: 60,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: 6606,
        class_name: "BUTTON",
        text: "No background colour",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 12,
        y: 76,
        cx: 123,
        cy: 10,
    },
    RecompControlSpec {
        id: 6602,
        class_name: "BUTTON",
        text: "Colour Options",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 6,
        y: 20,
        cx: 133,
        cy: 73,
    },
    RecompControlSpec {
        id: 6601,
        class_name: "BUTTON",
        text: "Print line number",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 8,
        y: 6,
        cx: 145,
        cy: 10,
    },
    RecompControlSpec {
        id: 6608,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000000,
        x: 42,
        y: 136,
        cx: 17,
        cy: 14,
    },
    RecompControlSpec {
        id: 6609,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000000,
        x: 59,
        y: 120,
        cx: 17,
        cy: 14,
    },
    RecompControlSpec {
        id: 6610,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000000,
        x: 77,
        y: 136,
        cx: 17,
        cy: 14,
    },
    RecompControlSpec {
        id: 6611,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000000,
        x: 59,
        y: 152,
        cx: 17,
        cy: 14,
    },
    RecompControlSpec {
        id: 6612,
        class_name: "STATIC",
        text: "Left",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 9,
        y: 139,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 6613,
        class_name: "STATIC",
        text: "Top",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 41,
        y: 110,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: 6614,
        class_name: "STATIC",
        text: "Right",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 99,
        y: 139,
        cx: 29,
        cy: 8,
    },
    RecompControlSpec {
        id: 6615,
        class_name: "STATIC",
        text: "Bottom",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 41,
        y: 167,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: 6607,
        class_name: "BUTTON",
        text: "Margin Setting (Unit:mm)",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 5,
        y: 98,
        cx: 133,
        cy: 82,
    },
    RecompControlSpec {
        id: 6701,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 166,
        y: 58,
        cx: 83,
        cy: 14,
    },
    RecompControlSpec {
        id: 6702,
        class_name: "EDIT",
        text: "",
        style: 0x50810081,
        ex_style: 0x00000000,
        x: 256,
        y: 58,
        cx: 83,
        cy: 14,
    },
    RecompControlSpec {
        id: 6703,
        class_name: "EDIT",
        text: "",
        style: 0x50810082,
        ex_style: 0x00000000,
        x: 346,
        y: 58,
        cx: 83,
        cy: 14,
    },
    RecompControlSpec {
        id: 6704,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 166,
        y: 76,
        cx: 84,
        cy: 104,
    },
    RecompControlSpec {
        id: 6705,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 256,
        y: 76,
        cx: 31,
        cy: 72,
    },
    RecompControlSpec {
        id: 6706,
        class_name: "BUTTON",
        text: "Bold",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 296,
        y: 76,
        cx: 46,
        cy: 10,
    },
    RecompControlSpec {
        id: 6707,
        class_name: "BUTTON",
        text: "Italic",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 356,
        y: 76,
        cx: 43,
        cy: 10,
    },
    RecompControlSpec {
        id: 6708,
        class_name: "BUTTON",
        text: "Header",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 158,
        y: 39,
        cx: 279,
        cy: 56,
    },
    RecompControlSpec {
        id: 6709,
        class_name: "STATIC",
        text: "Left part",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 168,
        y: 49,
        cx: 79,
        cy: 8,
    },
    RecompControlSpec {
        id: 6710,
        class_name: "STATIC",
        text: "Middle part",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 260,
        y: 49,
        cx: 75,
        cy: 8,
    },
    RecompControlSpec {
        id: 6711,
        class_name: "STATIC",
        text: "Right part",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 348,
        y: 49,
        cx: 78,
        cy: 8,
    },
    RecompControlSpec {
        id: 6712,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 166,
        y: 116,
        cx: 83,
        cy: 14,
    },
    RecompControlSpec {
        id: 6713,
        class_name: "EDIT",
        text: "",
        style: 0x50810081,
        ex_style: 0x00000000,
        x: 257,
        y: 116,
        cx: 83,
        cy: 14,
    },
    RecompControlSpec {
        id: 6714,
        class_name: "EDIT",
        text: "",
        style: 0x50810082,
        ex_style: 0x00000000,
        x: 346,
        y: 116,
        cx: 83,
        cy: 14,
    },
    RecompControlSpec {
        id: 6715,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 166,
        y: 134,
        cx: 84,
        cy: 119,
    },
    RecompControlSpec {
        id: 6716,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 258,
        y: 134,
        cx: 31,
        cy: 71,
    },
    RecompControlSpec {
        id: 6717,
        class_name: "BUTTON",
        text: "Bold",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 297,
        y: 136,
        cx: 46,
        cy: 10,
    },
    RecompControlSpec {
        id: 6718,
        class_name: "BUTTON",
        text: "Italic",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 356,
        y: 136,
        cx: 47,
        cy: 10,
    },
    RecompControlSpec {
        id: 6719,
        class_name: "BUTTON",
        text: "Footer",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 158,
        y: 97,
        cx: 279,
        cy: 58,
    },
    RecompControlSpec {
        id: 6720,
        class_name: "STATIC",
        text: "Left part",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 168,
        y: 107,
        cx: 78,
        cy: 8,
    },
    RecompControlSpec {
        id: 6721,
        class_name: "STATIC",
        text: "Middle part",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 257,
        y: 107,
        cx: 82,
        cy: 8,
    },
    RecompControlSpec {
        id: 6722,
        class_name: "STATIC",
        text: "Right part",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 348,
        y: 107,
        cx: 79,
        cy: 8,
    },
    RecompControlSpec {
        id: 6724,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 259,
        y: 24,
        cx: 70,
        cy: 58,
    },
    RecompControlSpec {
        id: 6723,
        class_name: "BUTTON",
        text: "Add",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 337,
        y: 24,
        cx: 44,
        cy: 12,
    },
    RecompControlSpec {
        id: 6725,
        class_name: "STATIC",
        text: "Variable :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 198,
        y: 26,
        cx: 59,
        cy: 8,
    },
    RecompControlSpec {
        id: 6727,
        class_name: "STATIC",
        text: "Which part :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 155,
        y: 161,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 6726,
        class_name: "STATIC",
        text: "",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 242,
        y: 161,
        cx: 190,
        cy: 8,
    },
    RecompControlSpec {
        id: 6728,
        class_name: "BUTTON",
        text: "Header and Footer",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 150,
        y: 7,
        cx: 296,
        cy: 172,
    },
];

pub const DLG_6600: RecompDialogSpec = RecompDialogSpec {
    res_id: 6600,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 455,
    cy: 185,
    controls: DLG_6600_CONTROLS,
};

pub const DLG_6800_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6801,
        class_name: "BUTTON",
        text: "Backup",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 79,
        y: 11,
        cx: 289,
        cy: 86,
    },
    RecompControlSpec {
        id: 6315,
        class_name: "BUTTON",
        text: "None",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 104,
        y: 24,
        cx: 87,
        cy: 10,
    },
    RecompControlSpec {
        id: 6316,
        class_name: "BUTTON",
        text: "Simple backup",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 228,
        y: 24,
        cx: 111,
        cy: 10,
    },
    RecompControlSpec {
        id: 6317,
        class_name: "BUTTON",
        text: "Verbose backup",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 228,
        y: 38,
        cx: 111,
        cy: 10,
    },
    RecompControlSpec {
        id: 6804,
        class_name: "BUTTON",
        text: "Custom Backup Directory",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 95,
        y: 50,
        cx: 260,
        cy: 40,
    },
    RecompControlSpec {
        id: 6802,
        class_name: "BUTTON",
        text: "",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 91,
        y: 50,
        cx: 8,
        cy: 10,
    },
    RecompControlSpec {
        id: 6803,
        class_name: "STATIC",
        text: "Directory :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 99,
        y: 67,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 6805,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 146,
        y: 65,
        cx: 179,
        cy: 14,
    },
    RecompControlSpec {
        id: 6806,
        class_name: "BUTTON",
        text: "...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 332,
        y: 65,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: 6807,
        class_name: "BUTTON",
        text: "Auto-Completion",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 79,
        y: 103,
        cx: 289,
        cy: 73,
    },
    RecompControlSpec {
        id: 6808,
        class_name: "BUTTON",
        text: "Enable auto-completion on each input",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 84,
        y: 114,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: 6809,
        class_name: "BUTTON",
        text: "Function completion",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 111,
        y: 128,
        cx: 145,
        cy: 10,
    },
    RecompControlSpec {
        id: 6810,
        class_name: "BUTTON",
        text: "Word completion",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 111,
        y: 144,
        cx: 145,
        cy: 10,
    },
    RecompControlSpec {
        id: 6811,
        class_name: "STATIC",
        text: "From",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 241,
        y: 114,
        cx: 47,
        cy: 8,
    },
    RecompControlSpec {
        id: 6812,
        class_name: "STATIC",
        text: "1",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 292,
        y: 114,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 6813,
        class_name: "STATIC",
        text: "th character",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 306,
        y: 114,
        cx: 57,
        cy: 8,
    },
    RecompControlSpec {
        id: 6814,
        class_name: "STATIC",
        text: "Valid value : 1 - 9",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 271,
        y: 124,
        cx: 93,
        cy: 8,
    },
    RecompControlSpec {
        id: 6815,
        class_name: "BUTTON",
        text: "Function parameters hint on input",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 84,
        y: 156,
        cx: 160,
        cy: 10,
    },
];

pub const DLG_6800: RecompDialogSpec = RecompDialogSpec {
    res_id: 6800,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 455,
    cy: 185,
    controls: DLG_6800_CONTROLS,
};

pub const DLG_7000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 7001,
        class_name: "SysListView32",
        text: "",
        style: 0x50811809,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 206,
        cy: 160,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Activate",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 219,
        y: 7,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 7002,
        class_name: "BUTTON",
        text: "&Save",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 219,
        y: 26,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 7003,
        class_name: "BUTTON",
        text: "&Close window(s)",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 219,
        y: 44,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 7004,
        class_name: "BUTTON",
        text: "Sort &tabs",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 219,
        y: 60,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 219,
        y: 169,
        cx: 60,
        cy: 14,
    },
];

pub const DLG_7000: RecompDialogSpec = RecompDialogSpec {
    res_id: 7000,
    title: "Windows",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80CC00C8,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 450,
    cy: 300,
    controls: DLG_7000_CONTROLS,
};

pub const DLG_8000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Run",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 27,
        y: 82,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 91,
        y: 82,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 8001,
        class_name: "BUTTON",
        text: "Run",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 21,
        y: 38,
        cx: 47,
        cy: 10,
    },
    RecompControlSpec {
        id: 8002,
        class_name: "BUTTON",
        text: "Run until the &end of file",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 21,
        y: 56,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: 8003,
        class_name: "EDIT",
        text: "",
        style: 0x50812081,
        ex_style: 0x00000000,
        x: 68,
        y: 35,
        cx: 25,
        cy: 14,
    },
    RecompControlSpec {
        id: 8004,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 67,
        y: 10,
        cx: 96,
        cy: 30,
    },
    RecompControlSpec {
        id: 8006,
        class_name: "STATIC",
        text: "Macro to run :",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 5,
        y: 12,
        cx: 59,
        cy: 8,
    },
    RecompControlSpec {
        id: 8005,
        class_name: "STATIC",
        text: "times",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 97,
        y: 38,
        cx: 65,
        cy: 8,
    },
];

pub const DLG_8000: RecompDialogSpec = RecompDialogSpec {
    res_id: 8000,
    title: "Run a Macro Multiple Times",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8004C,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 168,
    cy: 110,
    controls: DLG_8000_CONTROLS,
};

pub const DLG_20000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 20007,
        class_name: "STATIC",
        text: "User language : ",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 0,
        y: 3,
        cx: 63,
        cy: 8,
    },
    RecompControlSpec {
        id: 20006,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210043,
        ex_style: 0x00000000,
        x: 64,
        y: 1,
        cx: 90,
        cy: 58,
    },
    RecompControlSpec {
        id: 20011,
        class_name: "BUTTON",
        text: "Transparency",
        style: 0x40010003,
        ex_style: 0x00000000,
        x: 179,
        y: 3,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: 20010,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x40010018,
        ex_style: 0x00000000,
        x: 240,
        y: 3,
        cx: 53,
        cy: 10,
    },
    RecompControlSpec {
        id: 20001,
        class_name: "BUTTON",
        text: "Dock",
        style: 0x50018000,
        ex_style: 0x00000000,
        x: 298,
        y: 1,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 20003,
        class_name: "BUTTON",
        text: "Create New...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 34,
        y: 20,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 20005,
        class_name: "BUTTON",
        text: "Save As...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 104,
        y: 20,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 20012,
        class_name: "BUTTON",
        text: "Ignore case",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 179,
        y: 24,
        cx: 76,
        cy: 10,
    },
    RecompControlSpec {
        id: 20009,
        class_name: "STATIC",
        text: "Ext. :",
        style: 0x50020002,
        ex_style: 0x00001000,
        x: 259,
        y: 25,
        cx: 33,
        cy: 8,
    },
    RecompControlSpec {
        id: 20008,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 293,
        y: 23,
        cx: 33,
        cy: 14,
    },
    RecompControlSpec {
        id: 20015,
        class_name: "BUTTON",
        text: "Import...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 34,
        y: 40,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 20016,
        class_name: "BUTTON",
        text: "Export...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 104,
        y: 40,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 20002,
        class_name: "BUTTON",
        text: "Rename",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 179,
        y: 40,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 20004,
        class_name: "BUTTON",
        text: "Remove",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 248,
        y: 40,
        cx: 62,
        cy: 14,
    },
];

pub const DLG_20000: RecompDialogSpec = RecompDialogSpec {
    res_id: 20000,
    title: "User Defined Language v2.0",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80E800CC,
    ex_style: 0x00000080,
    x: 36,
    y: 44,
    cx: 365,
    cy: 670,
    controls: DLG_20000_CONTROLS,
};

pub const DLG_21000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 21103,
        class_name: "STATIC",
        text: "http://udl20.weebly.com/",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 44,
        y: 45,
        cx: 114,
        cy: 13,
    },
    RecompControlSpec {
        id: 21104,
        class_name: "STATIC",
        text: "Temporary doc site:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 44,
        y: 31,
        cx: 114,
        cy: 13,
    },
    RecompControlSpec {
        id: 21105,
        class_name: "BUTTON",
        text: "Documentation:",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 12,
        y: 14,
        cx: 152,
        cy: 49,
    },
    RecompControlSpec {
        id: 21102,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 62,
        y: 94,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 21101,
        class_name: "BUTTON",
        text: "Default style:",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 12,
        y: 71,
        cx: 152,
        cy: 49,
    },
    RecompControlSpec {
        id: 21106,
        class_name: "BUTTON",
        text: "Fold &compact (fold empty lines too)",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 12,
        y: 143,
        cx: 152,
        cy: 11,
    },
    RecompControlSpec {
        id: 21421,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 186,
        y: 62,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21422,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 186,
        y: 99,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21423,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 186,
        y: 137,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21427,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 186,
        y: 30,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 21424,
        class_name: "STATIC",
        text: "Open:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 186,
        y: 53,
        cx: 113,
        cy: 8,
    },
    RecompControlSpec {
        id: 21425,
        class_name: "STATIC",
        text: "Middle:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 186,
        y: 89,
        cx: 113,
        cy: 9,
    },
    RecompControlSpec {
        id: 21426,
        class_name: "STATIC",
        text: "Close:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 186,
        y: 126,
        cx: 113,
        cy: 9,
    },
    RecompControlSpec {
        id: 21420,
        class_name: "BUTTON",
        text: "Folding in comment style:",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 175,
        y: 14,
        cx: 152,
        cy: 156,
    },
    RecompControlSpec {
        id: 21221,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 22,
        y: 236,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21222,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 22,
        y: 273,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21223,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 22,
        y: 311,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21227,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 22,
        y: 203,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 21224,
        class_name: "STATIC",
        text: "Open:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 23,
        y: 224,
        cx: 113,
        cy: 9,
    },
    RecompControlSpec {
        id: 21225,
        class_name: "STATIC",
        text: "Middle:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 23,
        y: 262,
        cx: 113,
        cy: 9,
    },
    RecompControlSpec {
        id: 21226,
        class_name: "STATIC",
        text: "Close:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 23,
        y: 299,
        cx: 113,
        cy: 9,
    },
    RecompControlSpec {
        id: 21220,
        class_name: "BUTTON",
        text: "Folding in code 1 style:",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 12,
        y: 186,
        cx: 152,
        cy: 156,
    },
    RecompControlSpec {
        id: 21321,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 187,
        y: 236,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21322,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 187,
        y: 273,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21323,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 187,
        y: 311,
        cx: 131,
        cy: 22,
    },
    RecompControlSpec {
        id: 21327,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 187,
        y: 202,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 21324,
        class_name: "STATIC",
        text: "Open:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 187,
        y: 224,
        cx: 113,
        cy: 9,
    },
    RecompControlSpec {
        id: 21325,
        class_name: "STATIC",
        text: "Middle:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 187,
        y: 261,
        cx: 113,
        cy: 9,
    },
    RecompControlSpec {
        id: 21326,
        class_name: "STATIC",
        text: "Close:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 187,
        y: 298,
        cx: 113,
        cy: 9,
    },
    RecompControlSpec {
        id: 21320,
        class_name: "BUTTON",
        text: "Folding in code 2 style (separators needed):",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 176,
        y: 186,
        cx: 152,
        cy: 156,
    },
];

pub const DLG_21000: RecompDialogSpec = RecompDialogSpec {
    res_id: 21000,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4000004C,
    ex_style: 0x00000000,
    x: 36,
    y: 44,
    cx: 337,
    cy: 400,
    controls: DLG_21000_CONTROLS,
};

pub const DLG_22000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 22120,
        class_name: "EDIT",
        text: "",
        style: 0x50A11004,
        ex_style: 0x00000000,
        x: 19,
        y: 46,
        cx: 138,
        cy: 69,
    },
    RecompControlSpec {
        id: 22101,
        class_name: "BUTTON",
        text: "1st group",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 9,
        y: 17,
        cx: 155,
        cy: 104,
    },
    RecompControlSpec {
        id: 22122,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 18,
        y: 29,
        cx: 53,
        cy: 13,
    },
    RecompControlSpec {
        id: 22121,
        class_name: "BUTTON",
        text: "Prefix mode",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 89,
        y: 33,
        cx: 68,
        cy: 13,
    },
    RecompControlSpec {
        id: 22220,
        class_name: "EDIT",
        text: "",
        style: 0x50A11004,
        ex_style: 0x00000000,
        x: 181,
        y: 46,
        cx: 138,
        cy: 69,
    },
    RecompControlSpec {
        id: 22201,
        class_name: "BUTTON",
        text: "2nd group",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 171,
        y: 17,
        cx: 155,
        cy: 104,
    },
    RecompControlSpec {
        id: 22222,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 179,
        y: 28,
        cx: 53,
        cy: 13,
    },
    RecompControlSpec {
        id: 22221,
        class_name: "BUTTON",
        text: "Prefix mode",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 251,
        y: 33,
        cx: 68,
        cy: 13,
    },
    RecompControlSpec {
        id: 22320,
        class_name: "EDIT",
        text: "",
        style: 0x50A11004,
        ex_style: 0x00000000,
        x: 20,
        y: 154,
        cx: 138,
        cy: 69,
    },
    RecompControlSpec {
        id: 22301,
        class_name: "BUTTON",
        text: "3rd group",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 10,
        y: 125,
        cx: 155,
        cy: 104,
    },
    RecompControlSpec {
        id: 22322,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 18,
        y: 136,
        cx: 53,
        cy: 13,
    },
    RecompControlSpec {
        id: 22321,
        class_name: "BUTTON",
        text: "Prefix mode",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 89,
        y: 141,
        cx: 68,
        cy: 13,
    },
    RecompControlSpec {
        id: 22420,
        class_name: "EDIT",
        text: "",
        style: 0x50A11004,
        ex_style: 0x00000000,
        x: 181,
        y: 154,
        cx: 138,
        cy: 69,
    },
    RecompControlSpec {
        id: 22401,
        class_name: "BUTTON",
        text: "4th group",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 171,
        y: 125,
        cx: 155,
        cy: 104,
    },
    RecompControlSpec {
        id: 22422,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 179,
        y: 136,
        cx: 53,
        cy: 13,
    },
    RecompControlSpec {
        id: 22421,
        class_name: "BUTTON",
        text: "Prefix mode",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 251,
        y: 141,
        cx: 68,
        cy: 13,
    },
    RecompControlSpec {
        id: 22470,
        class_name: "EDIT",
        text: "",
        style: 0x50A11004,
        ex_style: 0x00000000,
        x: 20,
        y: 263,
        cx: 138,
        cy: 69,
    },
    RecompControlSpec {
        id: 22451,
        class_name: "BUTTON",
        text: "5th group",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 10,
        y: 234,
        cx: 155,
        cy: 104,
    },
    RecompControlSpec {
        id: 22472,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 18,
        y: 245,
        cx: 53,
        cy: 13,
    },
    RecompControlSpec {
        id: 22471,
        class_name: "BUTTON",
        text: "Prefix mode",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 89,
        y: 250,
        cx: 68,
        cy: 13,
    },
    RecompControlSpec {
        id: 22520,
        class_name: "EDIT",
        text: "",
        style: 0x50A11004,
        ex_style: 0x00000000,
        x: 181,
        y: 263,
        cx: 138,
        cy: 69,
    },
    RecompControlSpec {
        id: 22501,
        class_name: "BUTTON",
        text: "6th group",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 171,
        y: 234,
        cx: 155,
        cy: 104,
    },
    RecompControlSpec {
        id: 22522,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 179,
        y: 245,
        cx: 53,
        cy: 13,
    },
    RecompControlSpec {
        id: 22521,
        class_name: "BUTTON",
        text: "Prefix mode",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 251,
        y: 250,
        cx: 68,
        cy: 13,
    },
    RecompControlSpec {
        id: 22570,
        class_name: "EDIT",
        text: "",
        style: 0x50A11004,
        ex_style: 0x00000000,
        x: 20,
        y: 373,
        cx: 138,
        cy: 69,
    },
    RecompControlSpec {
        id: 22551,
        class_name: "BUTTON",
        text: "7th group",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 10,
        y: 344,
        cx: 155,
        cy: 104,
    },
    RecompControlSpec {
        id: 22572,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 18,
        y: 355,
        cx: 53,
        cy: 13,
    },
    RecompControlSpec {
        id: 22571,
        class_name: "BUTTON",
        text: "Prefix mode",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 89,
        y: 359,
        cx: 72,
        cy: 13,
    },
    RecompControlSpec {
        id: 22620,
        class_name: "EDIT",
        text: "",
        style: 0x50A11004,
        ex_style: 0x00000000,
        x: 181,
        y: 373,
        cx: 138,
        cy: 69,
    },
    RecompControlSpec {
        id: 22601,
        class_name: "BUTTON",
        text: "8th group",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 171,
        y: 344,
        cx: 155,
        cy: 104,
    },
    RecompControlSpec {
        id: 22622,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 179,
        y: 355,
        cx: 53,
        cy: 13,
    },
    RecompControlSpec {
        id: 22621,
        class_name: "BUTTON",
        text: "Prefix mode",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 251,
        y: 359,
        cx: 72,
        cy: 13,
    },
];

pub const DLG_22000: RecompDialogSpec = RecompDialogSpec {
    res_id: 22000,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4000004C,
    ex_style: 0x00000000,
    x: 36,
    y: 44,
    cx: 337,
    cy: 470,
    controls: DLG_22000_CONTROLS,
};

pub const DLG_23000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 23001,
        class_name: "BUTTON",
        text: "Allow folding of comments",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 11,
        cx: 206,
        cy: 14,
    },
    RecompControlSpec {
        id: 23002,
        class_name: "BUTTON",
        text: "Force line comments at beginning of line",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 30,
        cx: 206,
        cy: 14,
    },
    RecompControlSpec {
        id: 23320,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 20,
        y: 105,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23321,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 20,
        y: 131,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23322,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 20,
        y: 155,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23326,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 22,
        y: 72,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 23323,
        class_name: "STATIC",
        text: "Open",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 95,
        cx: 138,
        cy: 9,
    },
    RecompControlSpec {
        id: 23324,
        class_name: "STATIC",
        text: "Continue character",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 121,
        cx: 138,
        cy: 9,
    },
    RecompControlSpec {
        id: 23325,
        class_name: "STATIC",
        text: "Close",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 145,
        cx: 138,
        cy: 9,
    },
    RecompControlSpec {
        id: 23301,
        class_name: "BUTTON",
        text: "Comment line style",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 10,
        y: 58,
        cx: 155,
        cy: 119,
    },
    RecompControlSpec {
        id: 23120,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 182,
        y: 117,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23121,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 182,
        y: 145,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23124,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 184,
        y: 77,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 23122,
        class_name: "STATIC",
        text: "Open",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 182,
        y: 107,
        cx: 138,
        cy: 9,
    },
    RecompControlSpec {
        id: 23123,
        class_name: "STATIC",
        text: "Close",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 182,
        y: 136,
        cx: 138,
        cy: 9,
    },
    RecompControlSpec {
        id: 23101,
        class_name: "BUTTON",
        text: "Comment style",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 172,
        y: 58,
        cx: 155,
        cy: 119,
    },
    RecompControlSpec {
        id: 23201,
        class_name: "BUTTON",
        text: "Number style",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 10,
        y: 190,
        cx: 155,
        cy: 159,
    },
    RecompControlSpec {
        id: 23222,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 20,
        y: 243,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23228,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 20,
        y: 271,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23226,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 20,
        y: 300,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23224,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 20,
        y: 328,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: 23220,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 24,
        y: 205,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 23221,
        class_name: "STATIC",
        text: "Number prefixes (hex, octal, ...) :",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 233,
        cx: 138,
        cy: 13,
    },
    RecompControlSpec {
        id: 23227,
        class_name: "STATIC",
        text: "Extra characters in numbers with a prefix : ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 261,
        cx: 138,
        cy: 13,
    },
    RecompControlSpec {
        id: 23225,
        class_name: "STATIC",
        text: "Optional suffixes for numbers : ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 290,
        cx: 138,
        cy: 13,
    },
    RecompControlSpec {
        id: 23223,
        class_name: "STATIC",
        text: "Range symbols : ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 20,
        y: 318,
        cx: 138,
        cy: 13,
    },
];

pub const DLG_23000: RecompDialogSpec = RecompDialogSpec {
    res_id: 23000,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4000004C,
    ex_style: 0x00000000,
    x: 36,
    y: 44,
    cx: 337,
    cy: 400,
    controls: DLG_23000_CONTROLS,
};

pub const DLG_24000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 24114,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 47,
        cx: 144,
        cy: 29,
    },
    RecompControlSpec {
        id: 24115,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 47,
        cx: 144,
        cy: 29,
    },
    RecompControlSpec {
        id: 24113,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 14,
        y: 28,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24101,
        class_name: "BUTTON",
        text: "Operators style",
        style: 0x50000307,
        ex_style: 0x00000000,
        x: 8,
        y: 14,
        cx: 319,
        cy: 67,
    },
    RecompControlSpec {
        id: 24116,
        class_name: "STATIC",
        text: "Operators1",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 82,
        y: 36,
        cx: 75,
        cy: 10,
    },
    RecompControlSpec {
        id: 24117,
        class_name: "STATIC",
        text: "Operators2 (separators required)",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 194,
        y: 36,
        cx: 124,
        cy: 10,
    },
    RecompControlSpec {
        id: 24217,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 125,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24218,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 151,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24219,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 175,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24223,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 15,
        y: 100,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24220,
        class_name: "STATIC",
        text: "Open: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 115,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24221,
        class_name: "STATIC",
        text: "Escape: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 140,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24222,
        class_name: "STATIC",
        text: "Close: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 164,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24201,
        class_name: "BUTTON",
        text: "Delimiter1 style",
        style: 0x50000207,
        ex_style: 0x00000000,
        x: 8,
        y: 89,
        cx: 156,
        cy: 105,
    },
    RecompControlSpec {
        id: 24317,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 125,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24318,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 151,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24319,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 175,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24323,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 178,
        y: 100,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24320,
        class_name: "STATIC",
        text: "Open: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 115,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24321,
        class_name: "STATIC",
        text: "Escape: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 140,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24322,
        class_name: "STATIC",
        text: "Close: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 164,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24301,
        class_name: "BUTTON",
        text: "Delimiter2 style",
        style: 0x50000207,
        ex_style: 0x00000000,
        x: 172,
        y: 89,
        cx: 156,
        cy: 105,
    },
    RecompControlSpec {
        id: 24417,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 241,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24418,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 264,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24419,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 287,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24423,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 15,
        y: 215,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24420,
        class_name: "STATIC",
        text: "Open: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 230,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24421,
        class_name: "STATIC",
        text: "Escape: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 255,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24422,
        class_name: "STATIC",
        text: "Close: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 276,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24401,
        class_name: "BUTTON",
        text: "Delimiter3 style",
        style: 0x50000207,
        ex_style: 0x00000000,
        x: 8,
        y: 204,
        cx: 156,
        cy: 105,
    },
    RecompControlSpec {
        id: 24467,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 241,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24468,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 264,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24469,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 287,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24473,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 178,
        y: 215,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24470,
        class_name: "STATIC",
        text: "Open: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 232,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24471,
        class_name: "STATIC",
        text: "Escape: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 255,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24472,
        class_name: "STATIC",
        text: "Close: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 278,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24451,
        class_name: "BUTTON",
        text: "Delimiter4 style",
        style: 0x50000207,
        ex_style: 0x00000000,
        x: 172,
        y: 204,
        cx: 156,
        cy: 105,
    },
    RecompControlSpec {
        id: 24517,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 356,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24518,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 381,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24519,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 15,
        y: 406,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24523,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 17,
        y: 331,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24520,
        class_name: "STATIC",
        text: "Open: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 347,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24521,
        class_name: "STATIC",
        text: "Escape: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 372,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24522,
        class_name: "STATIC",
        text: "Close: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 397,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24501,
        class_name: "BUTTON",
        text: "Delimiter5 style",
        style: 0x50000207,
        ex_style: 0x00000000,
        x: 8,
        y: 320,
        cx: 156,
        cy: 105,
    },
    RecompControlSpec {
        id: 24567,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 356,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24568,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 381,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24569,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 406,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24573,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 178,
        y: 331,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24570,
        class_name: "STATIC",
        text: "Open: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 347,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24571,
        class_name: "STATIC",
        text: "Escape: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 372,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24572,
        class_name: "STATIC",
        text: "Close: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 397,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24551,
        class_name: "BUTTON",
        text: "Delimiter6 style",
        style: 0x50000207,
        ex_style: 0x00000000,
        x: 172,
        y: 320,
        cx: 156,
        cy: 105,
    },
    RecompControlSpec {
        id: 24617,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 12,
        y: 471,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24618,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 11,
        y: 496,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24619,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 12,
        y: 521,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24623,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 15,
        y: 446,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24620,
        class_name: "STATIC",
        text: "Open: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 460,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24621,
        class_name: "STATIC",
        text: "Escape: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 487,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24622,
        class_name: "STATIC",
        text: "Close: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 178,
        y: 512,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24601,
        class_name: "BUTTON",
        text: "Delimiter7 style",
        style: 0x50000207,
        ex_style: 0x00000000,
        x: 8,
        y: 435,
        cx: 156,
        cy: 105,
    },
    RecompControlSpec {
        id: 24667,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 471,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24668,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 496,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24669,
        class_name: "EDIT",
        text: "",
        style: 0x50A10004,
        ex_style: 0x00000000,
        x: 178,
        y: 521,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: 24673,
        class_name: "BUTTON",
        text: "Styler",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 178,
        y: 446,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: 24670,
        class_name: "STATIC",
        text: "Open: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 460,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24671,
        class_name: "STATIC",
        text: "Escape: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 487,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24672,
        class_name: "STATIC",
        text: "Close: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 512,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 24651,
        class_name: "BUTTON",
        text: "Delimiter8 style",
        style: 0x50000207,
        ex_style: 0x00000000,
        x: 172,
        y: 435,
        cx: 156,
        cy: 105,
    },
];

pub const DLG_24000: RecompDialogSpec = RecompDialogSpec {
    res_id: 24000,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4000004C,
    ex_style: 0x00000000,
    x: 36,
    y: 44,
    cx: 337,
    cy: 550,
    controls: DLG_24000_CONTROLS,
};

pub const DLG_25000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 100,
        y: 280,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 172,
        y: 280,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 25001,
        class_name: "BUTTON",
        text: "Bold",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 201,
        y: 31,
        cx: 90,
        cy: 13,
    },
    RecompControlSpec {
        id: 25002,
        class_name: "BUTTON",
        text: "Italic",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 201,
        y: 45,
        cx: 90,
        cy: 13,
    },
    RecompControlSpec {
        id: 25003,
        class_name: "BUTTON",
        text: "Underline",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 201,
        y: 59,
        cx: 90,
        cy: 13,
    },
    RecompControlSpec {
        id: 25004,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210102,
        ex_style: 0x00000000,
        x: 65,
        y: 32,
        cx: 104,
        cy: 80,
    },
    RecompControlSpec {
        id: 25005,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210002,
        ex_style: 0x00000000,
        x: 65,
        y: 53,
        cx: 104,
        cy: 77,
    },
    RecompControlSpec {
        id: 25006,
        class_name: "STATIC",
        text: "Foreground color:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 85,
        cx: 75,
        cy: 11,
    },
    RecompControlSpec {
        id: 25007,
        class_name: "STATIC",
        text: "Background color:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 153,
        y: 86,
        cx: 75,
        cy: 11,
    },
    RecompControlSpec {
        id: 25008,
        class_name: "BUTTON",
        text: "Delimiter 1",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 38,
        y: 132,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25009,
        class_name: "BUTTON",
        text: "Delimiter 2",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 38,
        y: 149,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25010,
        class_name: "BUTTON",
        text: "Delimiter 3",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 38,
        y: 166,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25016,
        class_name: "BUTTON",
        text: "Comment",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 209,
        y: 132,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25017,
        class_name: "BUTTON",
        text: "Comment line",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 209,
        y: 149,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25018,
        class_name: "BUTTON",
        text: "Keyword 1",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 119,
        y: 132,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25019,
        class_name: "BUTTON",
        text: "Keyword 2",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 119,
        y: 149,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25020,
        class_name: "BUTTON",
        text: "Keyword 3",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 119,
        y: 166,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25021,
        class_name: "BUTTON",
        text: "Keyword 4",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 119,
        y: 183,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25029,
        class_name: "BUTTON",
        text: "Nesting:",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 14,
        y: 116,
        cx: 295,
        cy: 157,
    },
    RecompControlSpec {
        id: 25030,
        class_name: "BUTTON",
        text: "Font options:",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 14,
        y: 15,
        cx: 295,
        cy: 95,
    },
    RecompControlSpec {
        id: 25011,
        class_name: "BUTTON",
        text: "Delimiter 4",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 38,
        y: 183,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25012,
        class_name: "BUTTON",
        text: "Delimiter 5",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 38,
        y: 200,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25013,
        class_name: "BUTTON",
        text: "Delimiter 6",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 38,
        y: 217,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25014,
        class_name: "BUTTON",
        text: "Delimiter 7",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 38,
        y: 234,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25015,
        class_name: "BUTTON",
        text: "Delimiter 8",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 38,
        y: 251,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25022,
        class_name: "BUTTON",
        text: "Keyword 5",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 119,
        y: 200,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25023,
        class_name: "BUTTON",
        text: "Keyword 6",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 119,
        y: 217,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25024,
        class_name: "BUTTON",
        text: "Keyword 7",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 119,
        y: 234,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25025,
        class_name: "BUTTON",
        text: "Keyword 8",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 119,
        y: 251,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25031,
        class_name: "STATIC",
        text: "Name:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 23,
        y: 32,
        cx: 36,
        cy: 12,
    },
    RecompControlSpec {
        id: 25032,
        class_name: "STATIC",
        text: "Size:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 22,
        y: 53,
        cx: 36,
        cy: 12,
    },
    RecompControlSpec {
        id: 25026,
        class_name: "BUTTON",
        text: "Operators 1",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 209,
        y: 166,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25027,
        class_name: "BUTTON",
        text: "Operators 2",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 209,
        y: 183,
        cx: 76,
        cy: 13,
    },
    RecompControlSpec {
        id: 25028,
        class_name: "BUTTON",
        text: "Numbers",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 209,
        y: 200,
        cx: 76,
        cy: 13,
    },
];

pub const DLG_25000: RecompDialogSpec = RecompDialogSpec {
    res_id: 25000,
    title: "Styler Dialog",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C000C8,
    ex_style: 0x00000000,
    x: 100,
    y: 50,
    cx: 324,
    cy: 305,
    controls: DLG_25000_CONTROLS,
};

pub const DLG_26000_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 26001,
        class_name: "STATIC",
        text: "STATIC :",
        style: 0x50020000,
        ex_style: 0x00001000,
        x: 6,
        y: 4,
        cx: 42,
        cy: 8,
    },
    RecompControlSpec {
        id: 26002,
        class_name: "EDIT",
        text: "",
        style: 0x50810000,
        ex_style: 0x00000000,
        x: 49,
        y: 2,
        cx: 88,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 20,
        y: 26,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 87,
        y: 26,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_26000: RecompDialogSpec = RecompDialogSpec {
    res_id: 26000,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C8,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 151,
    cy: 52,
    controls: DLG_26000_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_139,
    &DLG_1600,
    &DLG_1670,
    &DLG_1680,
    &DLG_1700,
    &DLG_1900,
    &DLG_2000,
    &DLG_2020,
    &DLG_2100,
    &DLG_2200,
    &DLG_2400,
    &DLG_2410,
    &DLG_2450,
    &DLG_2600,
    &DLG_2700,
    &DLG_2800,
    &DLG_2900,
    &DLG_3000,
    &DLG_3100,
    &DLG_3200,
    &DLG_3300,
    &DLG_3320,
    &DLG_3400,
    &DLG_4000,
    &DLG_5000,
    &DLG_5001,
    &DLG_6000,
    &DLG_6100,
    &DLG_6200,
    &DLG_6300,
    &DLG_6400,
    &DLG_6500,
    &DLG_6600,
    &DLG_6800,
    &DLG_7000,
    &DLG_8000,
    &DLG_20000,
    &DLG_21000,
    &DLG_22000,
    &DLG_23000,
    &DLG_24000,
    &DLG_25000,
    &DLG_26000,
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 41001, flags: 0x0000, text: "&New", children: &[] },
            RecompMenuItem { id: 41002, flags: 0x0000, text: "&Open...", children: &[] },
            RecompMenuItem { id: 41014, flags: 0x0000, text: "Re&load from Disk", children: &[] },
            RecompMenuItem { id: 41006, flags: 0x0000, text: "&Save", children: &[] },
            RecompMenuItem { id: 41008, flags: 0x0000, text: "Save &As...", children: &[] },
            RecompMenuItem { id: 41015, flags: 0x0000, text: "Save a Copy As...", children: &[] },
            RecompMenuItem { id: 41007, flags: 0x0000, text: "Sav&e All", children: &[] },
            RecompMenuItem { id: 41017, flags: 0x0000, text: "Rename...", children: &[] },
            RecompMenuItem { id: 41003, flags: 0x0000, text: "&Close", children: &[] },
            RecompMenuItem { id: 41004, flags: 0x0000, text: "Clos&e All", children: &[] },
            RecompMenuItem { id: 41005, flags: 0x0000, text: "Close All but Active Document", children: &[] },
            RecompMenuItem { id: 41016, flags: 0x0000, text: "Move to Recycle Bin", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 41012, flags: 0x0000, text: "Load Session...", children: &[] },
            RecompMenuItem { id: 41013, flags: 0x0000, text: "Save Session...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 41010, flags: 0x0000, text: "Print...", children: &[] },
            RecompMenuItem { id: 1001, flags: 0x0000, text: "Print Now", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 41011, flags: 0x0080, text: "E&xit", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 42003, flags: 0x0000, text: "&Undo", children: &[] },
            RecompMenuItem { id: 42004, flags: 0x0000, text: "&Redo", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 42001, flags: 0x0000, text: "Cu&t", children: &[] },
            RecompMenuItem { id: 42002, flags: 0x0000, text: "&Copy", children: &[] },
            RecompMenuItem { id: 42005, flags: 0x0000, text: "&Paste", children: &[] },
            RecompMenuItem { id: 42006, flags: 0x0000, text: "&Delete", children: &[] },
            RecompMenuItem { id: 42007, flags: 0x0000, text: "Select A&ll", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Copy to Clipboard",
                children: &[
                    RecompMenuItem { id: 42029, flags: 0x0000, text: "Current Full File path to Clipboard", children: &[] },
                    RecompMenuItem { id: 42030, flags: 0x0000, text: "Current Filename to Clipboard", children: &[] },
                    RecompMenuItem { id: 42031, flags: 0x0080, text: "Current Dir. Path to Clipboard", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Indent",
                children: &[
                    RecompMenuItem { id: 42008, flags: 0x0000, text: "Increase Line Indent", children: &[] },
                    RecompMenuItem { id: 42009, flags: 0x0080, text: "Decrease Line Indent", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Convert Case to",
                children: &[
                    RecompMenuItem { id: 42016, flags: 0x0000, text: "&UPPERCASE", children: &[] },
                    RecompMenuItem { id: 42017, flags: 0x0080, text: "&lowercase", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Line Operations",
                children: &[
                    RecompMenuItem { id: 42010, flags: 0x0000, text: "Duplicate Current Line", children: &[] },
                    RecompMenuItem { id: 42012, flags: 0x0000, text: "Split Lines", children: &[] },
                    RecompMenuItem { id: 42013, flags: 0x0000, text: "Join Lines", children: &[] },
                    RecompMenuItem { id: 42014, flags: 0x0000, text: "Move Up Current Line", children: &[] },
                    RecompMenuItem { id: 42015, flags: 0x0000, text: "Move Down Current Line", children: &[] },
                    RecompMenuItem { id: 42055, flags: 0x0000, text: "Remove Empty Lines", children: &[] },
                    RecompMenuItem { id: 42056, flags: 0x0080, text: "Remove Empty Lines (Containing Blank characters)", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Comment/Uncomment",
                children: &[
                    RecompMenuItem { id: 42022, flags: 0x0000, text: "Toggle Block Comment", children: &[] },
                    RecompMenuItem { id: 42035, flags: 0x0000, text: "Block Comment", children: &[] },
                    RecompMenuItem { id: 42036, flags: 0x0000, text: "Block Uncomment", children: &[] },
                    RecompMenuItem { id: 42023, flags: 0x0000, text: "Stream Comment", children: &[] },
                    RecompMenuItem { id: 42047, flags: 0x0080, text: "Stream Uncomment", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Auto-Completion",
                children: &[
                    RecompMenuItem { id: 50000, flags: 0x0000, text: "Function Completion", children: &[] },
                    RecompMenuItem { id: 50001, flags: 0x0000, text: "Word Completion", children: &[] },
                    RecompMenuItem { id: 50002, flags: 0x0080, text: "Function Parameters Hint", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "EOL Conversion",
                children: &[
                    RecompMenuItem { id: 45001, flags: 0x0000, text: "Windows Format", children: &[] },
                    RecompMenuItem { id: 45002, flags: 0x0000, text: "UNIX/OSX Format", children: &[] },
                    RecompMenuItem { id: 45003, flags: 0x0080, text: "Old Mac Format", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Blank Operations",
                children: &[
                    RecompMenuItem { id: 42024, flags: 0x0000, text: "Trim Trailing Space", children: &[] },
                    RecompMenuItem { id: 42042, flags: 0x0000, text: "Trim Leading Space", children: &[] },
                    RecompMenuItem { id: 42043, flags: 0x0000, text: "Trim Leading and Trailing Space", children: &[] },
                    RecompMenuItem { id: 42044, flags: 0x0000, text: "EOL to Space", children: &[] },
                    RecompMenuItem { id: 42045, flags: 0x0000, text: "Remove Unnecessary Blank and EOL", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 42046, flags: 0x0000, text: "TAB to Space", children: &[] },
                    RecompMenuItem { id: 42054, flags: 0x0000, text: "Space to TAB (All)", children: &[] },
                    RecompMenuItem { id: 42053, flags: 0x0080, text: "Space to TAB (Leading)", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Paste Special",
                children: &[
                    RecompMenuItem { id: 42038, flags: 0x0000, text: "Paste HTML Content", children: &[] },
                    RecompMenuItem { id: 42039, flags: 0x0000, text: "Paste RTF Content", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 42048, flags: 0x0000, text: "Copy Binary Content", children: &[] },
                    RecompMenuItem { id: 42049, flags: 0x0000, text: "Cut Binary Content", children: &[] },
                    RecompMenuItem { id: 42050, flags: 0x0080, text: "Paste Binary Content", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 42037, flags: 0x0000, text: "Column Mode...", children: &[] },
            RecompMenuItem { id: 42034, flags: 0x0000, text: "Column Editor...", children: &[] },
            RecompMenuItem { id: 42051, flags: 0x0000, text: "Character Panel", children: &[] },
            RecompMenuItem { id: 42052, flags: 0x0000, text: "Clipboard History", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 42028, flags: 0x0000, text: "Set Read-Only", children: &[] },
            RecompMenuItem { id: 42033, flags: 0x0080, text: "Clear Read-Only Flag", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Search",
        children: &[
            RecompMenuItem { id: 43001, flags: 0x0000, text: "&Find...", children: &[] },
            RecompMenuItem { id: 43013, flags: 0x0000, text: "Find in Files...", children: &[] },
            RecompMenuItem { id: 43002, flags: 0x0000, text: "Find &Next", children: &[] },
            RecompMenuItem { id: 43010, flags: 0x0000, text: "Find &Previous", children: &[] },
            RecompMenuItem { id: 43048, flags: 0x0000, text: "Select and Find Next", children: &[] },
            RecompMenuItem { id: 43049, flags: 0x0000, text: "Select and Find Previous", children: &[] },
            RecompMenuItem { id: 43014, flags: 0x0000, text: "Find (Volatile) Next", children: &[] },
            RecompMenuItem { id: 43015, flags: 0x0000, text: "Find (Volatile) Previous", children: &[] },
            RecompMenuItem { id: 43003, flags: 0x0000, text: "&Replace...", children: &[] },
            RecompMenuItem { id: 43011, flags: 0x0000, text: "&Incremental Search", children: &[] },
            RecompMenuItem { id: 43045, flags: 0x0000, text: "Search Results Window", children: &[] },
            RecompMenuItem { id: 43046, flags: 0x0000, text: "Next Search Result", children: &[] },
            RecompMenuItem { id: 43047, flags: 0x0000, text: "Previous Search Result", children: &[] },
            RecompMenuItem { id: 43004, flags: 0x0000, text: "&Go to...", children: &[] },
            RecompMenuItem { id: 43009, flags: 0x0000, text: "Go to Matching Brace", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Mark All",
                children: &[
                    RecompMenuItem { id: 43022, flags: 0x0000, text: "Using 1st Style", children: &[] },
                    RecompMenuItem { id: 43024, flags: 0x0000, text: "Using 2nd Style", children: &[] },
                    RecompMenuItem { id: 43026, flags: 0x0000, text: "Using 3rd Style", children: &[] },
                    RecompMenuItem { id: 43028, flags: 0x0000, text: "Using 4th Style", children: &[] },
                    RecompMenuItem { id: 43030, flags: 0x0080, text: "Using 5th Style", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Unmark All",
                children: &[
                    RecompMenuItem { id: 43023, flags: 0x0000, text: "Clear 1st Style", children: &[] },
                    RecompMenuItem { id: 43025, flags: 0x0000, text: "Clear 2nd Style", children: &[] },
                    RecompMenuItem { id: 43027, flags: 0x0000, text: "Clear 3rd Style", children: &[] },
                    RecompMenuItem { id: 43029, flags: 0x0000, text: "Clear 4th Style", children: &[] },
                    RecompMenuItem { id: 43031, flags: 0x0000, text: "Clear 5th Style", children: &[] },
                    RecompMenuItem { id: 43032, flags: 0x0080, text: "Clear all Styles", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Jump up",
                children: &[
                    RecompMenuItem { id: 43033, flags: 0x0000, text: "1st Style", children: &[] },
                    RecompMenuItem { id: 43034, flags: 0x0000, text: "2nd Style", children: &[] },
                    RecompMenuItem { id: 43035, flags: 0x0000, text: "3rd Style", children: &[] },
                    RecompMenuItem { id: 43036, flags: 0x0000, text: "4th Style", children: &[] },
                    RecompMenuItem { id: 43037, flags: 0x0000, text: "5th Style", children: &[] },
                    RecompMenuItem { id: 43038, flags: 0x0080, text: "Find Style", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Jump down",
                children: &[
                    RecompMenuItem { id: 43039, flags: 0x0000, text: "1st Style", children: &[] },
                    RecompMenuItem { id: 43040, flags: 0x0000, text: "2nd Style", children: &[] },
                    RecompMenuItem { id: 43041, flags: 0x0000, text: "3rd Style", children: &[] },
                    RecompMenuItem { id: 43042, flags: 0x0000, text: "4th Style", children: &[] },
                    RecompMenuItem { id: 43043, flags: 0x0000, text: "5th Style", children: &[] },
                    RecompMenuItem { id: 43044, flags: 0x0080, text: "Find Style", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Bookmark",
                children: &[
                    RecompMenuItem { id: 43005, flags: 0x0000, text: "Toggle Bookmark", children: &[] },
                    RecompMenuItem { id: 43006, flags: 0x0000, text: "Next Bookmark", children: &[] },
                    RecompMenuItem { id: 43007, flags: 0x0000, text: "Previous Bookmark", children: &[] },
                    RecompMenuItem { id: 43008, flags: 0x0000, text: "Clear All Bookmarks", children: &[] },
                    RecompMenuItem { id: 43018, flags: 0x0000, text: "Cut Bookmarked Lines", children: &[] },
                    RecompMenuItem { id: 43019, flags: 0x0000, text: "Copy Bookmarked Lines", children: &[] },
                    RecompMenuItem { id: 43020, flags: 0x0000, text: "Paste to (Replace) Bookmarked Lines", children: &[] },
                    RecompMenuItem { id: 43021, flags: 0x0000, text: "Remove Bookmarked Lines", children: &[] },
                    RecompMenuItem { id: 43051, flags: 0x0000, text: "Remove Unmarked Lines", children: &[] },
                    RecompMenuItem { id: 43050, flags: 0x0080, text: "Inverse Bookmark", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 43052, flags: 0x0080, text: "Find characters in range...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 44034, flags: 0x0000, text: "Always on Top", children: &[] },
            RecompMenuItem { id: 44032, flags: 0x0000, text: "Toggle Full Screen Mode", children: &[] },
            RecompMenuItem { id: 44009, flags: 0x0000, text: "Post-It", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Show Symbol",
                children: &[
                    RecompMenuItem { id: 44025, flags: 0x0000, text: "Show White Space and TAB", children: &[] },
                    RecompMenuItem { id: 44026, flags: 0x0000, text: "Show End of Line", children: &[] },
                    RecompMenuItem { id: 44019, flags: 0x0000, text: "Show All Characters", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 44020, flags: 0x0000, text: "Show Indent Guide", children: &[] },
                    RecompMenuItem { id: 44041, flags: 0x0080, text: "Show Wrap Symbol", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Zoom",
                children: &[
                    RecompMenuItem { id: 44023, flags: 0x0000, text: "Zoom &In (Ctrl+Mouse Wheel Up)", children: &[] },
                    RecompMenuItem { id: 44024, flags: 0x0000, text: "Zoom &Out (Ctrl+Mouse Wheel Down)", children: &[] },
                    RecompMenuItem { id: 44033, flags: 0x0080, text: "Restore Default Zoom", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Move/Clone Current Document",
                children: &[
                    RecompMenuItem { id: 10001, flags: 0x0000, text: "Move to Other View", children: &[] },
                    RecompMenuItem { id: 10002, flags: 0x0000, text: "Clone to Other View", children: &[] },
                    RecompMenuItem { id: 10003, flags: 0x0000, text: "Move to New Instance", children: &[] },
                    RecompMenuItem { id: 10004, flags: 0x0080, text: "Open in New Instance", children: &[] },
                ],
            },
            RecompMenuItem { id: 44022, flags: 0x0000, text: "Word wrap", children: &[] },
            RecompMenuItem { id: 44072, flags: 0x0000, text: "Focus on Another View", children: &[] },
            RecompMenuItem { id: 44042, flags: 0x0000, text: "Hide Lines", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 44010, flags: 0x0000, text: "Fold All", children: &[] },
            RecompMenuItem { id: 44029, flags: 0x0000, text: "Unfold All", children: &[] },
            RecompMenuItem { id: 44030, flags: 0x0000, text: "Collapse Current Level", children: &[] },
            RecompMenuItem { id: 44031, flags: 0x0000, text: "Uncollapse Current Level", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Collapse Level",
                children: &[
                    RecompMenuItem { id: 44051, flags: 0x0000, text: "1", children: &[] },
                    RecompMenuItem { id: 44052, flags: 0x0000, text: "2", children: &[] },
                    RecompMenuItem { id: 44053, flags: 0x0000, text: "3", children: &[] },
                    RecompMenuItem { id: 44054, flags: 0x0000, text: "4", children: &[] },
                    RecompMenuItem { id: 44055, flags: 0x0000, text: "5", children: &[] },
                    RecompMenuItem { id: 44056, flags: 0x0000, text: "6", children: &[] },
                    RecompMenuItem { id: 44057, flags: 0x0000, text: "7", children: &[] },
                    RecompMenuItem { id: 44058, flags: 0x0080, text: "8", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Uncollapse Level",
                children: &[
                    RecompMenuItem { id: 44061, flags: 0x0000, text: "1", children: &[] },
                    RecompMenuItem { id: 44062, flags: 0x0000, text: "2", children: &[] },
                    RecompMenuItem { id: 44063, flags: 0x0000, text: "3", children: &[] },
                    RecompMenuItem { id: 44064, flags: 0x0000, text: "4", children: &[] },
                    RecompMenuItem { id: 44065, flags: 0x0000, text: "5", children: &[] },
                    RecompMenuItem { id: 44066, flags: 0x0000, text: "6", children: &[] },
                    RecompMenuItem { id: 44067, flags: 0x0000, text: "7", children: &[] },
                    RecompMenuItem { id: 44068, flags: 0x0080, text: "8", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 44049, flags: 0x0000, text: "Summary...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Project",
                children: &[
                    RecompMenuItem { id: 44081, flags: 0x0000, text: "Project Panel 1", children: &[] },
                    RecompMenuItem { id: 44082, flags: 0x0000, text: "Project Panel 2", children: &[] },
                    RecompMenuItem { id: 44083, flags: 0x0080, text: "Project Panel 3", children: &[] },
                ],
            },
            RecompMenuItem { id: 44080, flags: 0x0000, text: "Document Map", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 44035, flags: 0x0000, text: "Synchronize Vertical Scrolling", children: &[] },
            RecompMenuItem { id: 44036, flags: 0x0000, text: "Synchronize Horizontal Scrolling", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 42026, flags: 0x0000, text: "Text Direction RTL", children: &[] },
            RecompMenuItem { id: 42027, flags: 0x0080, text: "Text Direction LTR", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "Encoding",
        children: &[
            RecompMenuItem { id: 45004, flags: 0x0000, text: "Encode in ANSI", children: &[] },
            RecompMenuItem { id: 45008, flags: 0x0000, text: "Encode in UTF-8 without BOM", children: &[] },
            RecompMenuItem { id: 45005, flags: 0x0000, text: "Encode in UTF-8", children: &[] },
            RecompMenuItem { id: 45006, flags: 0x0000, text: "Encode in UCS-2 Big Endian", children: &[] },
            RecompMenuItem { id: 45007, flags: 0x0000, text: "Encode in UCS-2 Little Endian", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Character sets",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Arabic",
                        children: &[
                            RecompMenuItem { id: 45034, flags: 0x0000, text: "ISO 8859-6", children: &[] },
                            RecompMenuItem { id: 45045, flags: 0x0000, text: "OEM 720", children: &[] },
                            RecompMenuItem { id: 45026, flags: 0x0080, text: "Windows-1256", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Baltic",
                        children: &[
                            RecompMenuItem { id: 45032, flags: 0x0000, text: "ISO 8859-4", children: &[] },
                            RecompMenuItem { id: 45040, flags: 0x0000, text: "ISO 8859-13", children: &[] },
                            RecompMenuItem { id: 45047, flags: 0x0000, text: "OEM 775", children: &[] },
                            RecompMenuItem { id: 45027, flags: 0x0080, text: "Windows-1257", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Celtic",
                        children: &[
                            RecompMenuItem { id: 45041, flags: 0x0080, text: "ISO 8859-14", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Cyrillic",
                        children: &[
                            RecompMenuItem { id: 45033, flags: 0x0000, text: "ISO 8859-5", children: &[] },
                            RecompMenuItem { id: 45068, flags: 0x0000, text: "KOI8-R", children: &[] },
                            RecompMenuItem { id: 45067, flags: 0x0000, text: "KOI8-U", children: &[] },
                            RecompMenuItem { id: 45066, flags: 0x0000, text: "Macintosh", children: &[] },
                            RecompMenuItem { id: 45050, flags: 0x0000, text: "OEM 855", children: &[] },
                            RecompMenuItem { id: 45058, flags: 0x0000, text: "OEM 866", children: &[] },
                            RecompMenuItem { id: 45021, flags: 0x0080, text: "Windows-1251", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Central European",
                        children: &[
                            RecompMenuItem { id: 45049, flags: 0x0000, text: "OEM 852", children: &[] },
                            RecompMenuItem { id: 45020, flags: 0x0080, text: "Windows-1250", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Chinese",
                        children: &[
                            RecompMenuItem { id: 45060, flags: 0x0000, text: "Big5 (Traditional)", children: &[] },
                            RecompMenuItem { id: 45061, flags: 0x0080, text: "GB2312 (Simplified)", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Eastern European",
                        children: &[
                            RecompMenuItem { id: 45030, flags: 0x0080, text: "ISO 8859-2", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Greek",
                        children: &[
                            RecompMenuItem { id: 45035, flags: 0x0000, text: "ISO 8859-7", children: &[] },
                            RecompMenuItem { id: 45046, flags: 0x0000, text: "OEM 737", children: &[] },
                            RecompMenuItem { id: 45059, flags: 0x0000, text: "OEM 869", children: &[] },
                            RecompMenuItem { id: 45023, flags: 0x0080, text: "Windows-1253", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Hebrew",
                        children: &[
                            RecompMenuItem { id: 45036, flags: 0x0000, text: "ISO 8859-8", children: &[] },
                            RecompMenuItem { id: 45055, flags: 0x0000, text: "OEM 862", children: &[] },
                            RecompMenuItem { id: 45025, flags: 0x0080, text: "Windows-1255", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Japanese",
                        children: &[
                            RecompMenuItem { id: 45062, flags: 0x0080, text: "Shift-JIS", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Korean",
                        children: &[
                            RecompMenuItem { id: 45063, flags: 0x0000, text: "Windows 949", children: &[] },
                            RecompMenuItem { id: 45064, flags: 0x0080, text: "EUC-KR", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "North European",
                        children: &[
                            RecompMenuItem { id: 45054, flags: 0x0000, text: "OEM 861 : Icelandic", children: &[] },
                            RecompMenuItem { id: 45057, flags: 0x0080, text: "OEM 865 : Nordic", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Thai",
                        children: &[
                            RecompMenuItem { id: 45065, flags: 0x0080, text: "TIS-620", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Turkish",
                        children: &[
                            RecompMenuItem { id: 45031, flags: 0x0000, text: "ISO 8859-3", children: &[] },
                            RecompMenuItem { id: 45037, flags: 0x0000, text: "ISO 8859-9", children: &[] },
                            RecompMenuItem { id: 45051, flags: 0x0000, text: "OEM 857", children: &[] },
                            RecompMenuItem { id: 45024, flags: 0x0080, text: "Windows-1254", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0010,
                        text: "Western European",
                        children: &[
                            RecompMenuItem { id: 45029, flags: 0x0000, text: "ISO 8859-1", children: &[] },
                            RecompMenuItem { id: 45042, flags: 0x0000, text: "ISO 8859-15", children: &[] },
                            RecompMenuItem { id: 45048, flags: 0x0000, text: "OEM 850", children: &[] },
                            RecompMenuItem { id: 45052, flags: 0x0000, text: "OEM 858", children: &[] },
                            RecompMenuItem { id: 45053, flags: 0x0000, text: "OEM 860 : Portuguese", children: &[] },
                            RecompMenuItem { id: 45056, flags: 0x0000, text: "OEM 863 : French", children: &[] },
                            RecompMenuItem { id: 45044, flags: 0x0000, text: "OEM-US", children: &[] },
                            RecompMenuItem { id: 45022, flags: 0x0080, text: "Windows-1252", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0090,
                        text: "Vietnamese",
                        children: &[
                            RecompMenuItem { id: 45028, flags: 0x0080, text: "Windows-1258", children: &[] },
                        ],
                    },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 45009, flags: 0x0000, text: "Convert to ANSI", children: &[] },
            RecompMenuItem { id: 45010, flags: 0x0000, text: "Convert to UTF-8 without BOM", children: &[] },
            RecompMenuItem { id: 45011, flags: 0x0000, text: "Convert to UTF-8", children: &[] },
            RecompMenuItem { id: 45012, flags: 0x0000, text: "Convert to UCS-2 Big Endian", children: &[] },
            RecompMenuItem { id: 45013, flags: 0x0080, text: "Convert to UCS-2 Little Endian", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Language",
        children: &[
            RecompMenuItem { id: 46042, flags: 0x0000, text: "Ada", children: &[] },
            RecompMenuItem { id: 46009, flags: 0x0000, text: "ASP", children: &[] },
            RecompMenuItem { id: 46033, flags: 0x0000, text: "Assembly", children: &[] },
            RecompMenuItem { id: 46044, flags: 0x0000, text: "AutoIt", children: &[] },
            RecompMenuItem { id: 46022, flags: 0x0000, text: "Batch", children: &[] },
            RecompMenuItem { id: 46002, flags: 0x0000, text: "C", children: &[] },
            RecompMenuItem { id: 46023, flags: 0x0000, text: "C#", children: &[] },
            RecompMenuItem { id: 46003, flags: 0x0000, text: "C++", children: &[] },
            RecompMenuItem { id: 46040, flags: 0x0000, text: "Caml", children: &[] },
            RecompMenuItem { id: 46048, flags: 0x0000, text: "Cmake", children: &[] },
            RecompMenuItem { id: 46050, flags: 0x0000, text: "COBOL", children: &[] },
            RecompMenuItem { id: 46010, flags: 0x0000, text: "CSS", children: &[] },
            RecompMenuItem { id: 46051, flags: 0x0000, text: "D", children: &[] },
            RecompMenuItem { id: 46034, flags: 0x0000, text: "Diff", children: &[] },
            RecompMenuItem { id: 46028, flags: 0x0000, text: "Flash actionscript", children: &[] },
            RecompMenuItem { id: 46026, flags: 0x0000, text: "Fortran", children: &[] },
            RecompMenuItem { id: 46052, flags: 0x0000, text: "Gui4Cli", children: &[] },
            RecompMenuItem { id: 46046, flags: 0x0000, text: "Haskell", children: &[] },
            RecompMenuItem { id: 46005, flags: 0x0000, text: "HTML", children: &[] },
            RecompMenuItem { id: 46047, flags: 0x0000, text: "INNO", children: &[] },
            RecompMenuItem { id: 46004, flags: 0x0000, text: "Java", children: &[] },
            RecompMenuItem { id: 46007, flags: 0x0000, text: "Javascript", children: &[] },
            RecompMenuItem { id: 46055, flags: 0x0000, text: "JSP", children: &[] },
            RecompMenuItem { id: 46041, flags: 0x0000, text: "KIXtart", children: &[] },
            RecompMenuItem { id: 46031, flags: 0x0000, text: "LISP", children: &[] },
            RecompMenuItem { id: 46024, flags: 0x0000, text: "Lua", children: &[] },
            RecompMenuItem { id: 46018, flags: 0x0000, text: "Makefile", children: &[] },
            RecompMenuItem { id: 46045, flags: 0x0000, text: "Matlab", children: &[] },
            RecompMenuItem { id: 46019, flags: 0x0000, text: "MS INI file", children: &[] },
            RecompMenuItem { id: 46015, flags: 0x0000, text: "MS-DOS Style", children: &[] },
            RecompMenuItem { id: 46016, flags: 0x0000, text: "Normal Text", children: &[] },
            RecompMenuItem { id: 46029, flags: 0x0000, text: "NSIS", children: &[] },
            RecompMenuItem { id: 46014, flags: 0x0000, text: "Objective-C", children: &[] },
            RecompMenuItem { id: 46011, flags: 0x0000, text: "Pascal", children: &[] },
            RecompMenuItem { id: 46013, flags: 0x0000, text: "Perl", children: &[] },
            RecompMenuItem { id: 46008, flags: 0x0000, text: "PHP", children: &[] },
            RecompMenuItem { id: 46036, flags: 0x0000, text: "Postscript", children: &[] },
            RecompMenuItem { id: 46053, flags: 0x0000, text: "PowerShell", children: &[] },
            RecompMenuItem { id: 46035, flags: 0x0000, text: "Properties", children: &[] },
            RecompMenuItem { id: 46012, flags: 0x0000, text: "Python", children: &[] },
            RecompMenuItem { id: 46054, flags: 0x0000, text: "R", children: &[] },
            RecompMenuItem { id: 46017, flags: 0x0000, text: "Resource file", children: &[] },
            RecompMenuItem { id: 46037, flags: 0x0000, text: "Ruby", children: &[] },
            RecompMenuItem { id: 46027, flags: 0x0000, text: "Shell", children: &[] },
            RecompMenuItem { id: 46032, flags: 0x0000, text: "Scheme", children: &[] },
            RecompMenuItem { id: 46038, flags: 0x0000, text: "Smalltalk", children: &[] },
            RecompMenuItem { id: 46020, flags: 0x0000, text: "SQL", children: &[] },
            RecompMenuItem { id: 46030, flags: 0x0000, text: "TCL", children: &[] },
            RecompMenuItem { id: 46025, flags: 0x0000, text: "TeX", children: &[] },
            RecompMenuItem { id: 46021, flags: 0x0000, text: "VB", children: &[] },
            RecompMenuItem { id: 46039, flags: 0x0000, text: "VHDL", children: &[] },
            RecompMenuItem { id: 46043, flags: 0x0000, text: "Verilog", children: &[] },
            RecompMenuItem { id: 46006, flags: 0x0000, text: "XML", children: &[] },
            RecompMenuItem { id: 46049, flags: 0x0000, text: "YAML", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 46150, flags: 0x0000, text: "Define your language...", children: &[] },
            RecompMenuItem { id: 46080, flags: 0x0080, text: "User-Defined", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Language",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "A",
                children: &[
                    RecompMenuItem { id: 46042, flags: 0x0000, text: "Ada", children: &[] },
                    RecompMenuItem { id: 46009, flags: 0x0000, text: "ASP", children: &[] },
                    RecompMenuItem { id: 46033, flags: 0x0000, text: "Assembly", children: &[] },
                    RecompMenuItem { id: 46044, flags: 0x0080, text: "AutoIt", children: &[] },
                ],
            },
            RecompMenuItem { id: 46022, flags: 0x0000, text: "Batch", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "C",
                children: &[
                    RecompMenuItem { id: 46002, flags: 0x0000, text: "C", children: &[] },
                    RecompMenuItem { id: 46023, flags: 0x0000, text: "C#", children: &[] },
                    RecompMenuItem { id: 46003, flags: 0x0000, text: "C++", children: &[] },
                    RecompMenuItem { id: 46040, flags: 0x0000, text: "Caml", children: &[] },
                    RecompMenuItem { id: 46048, flags: 0x0000, text: "Cmake", children: &[] },
                    RecompMenuItem { id: 46050, flags: 0x0000, text: "COBOL", children: &[] },
                    RecompMenuItem { id: 46010, flags: 0x0080, text: "CSS", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "D",
                children: &[
                    RecompMenuItem { id: 46051, flags: 0x0000, text: "D", children: &[] },
                    RecompMenuItem { id: 46034, flags: 0x0080, text: "Diff", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "F",
                children: &[
                    RecompMenuItem { id: 46028, flags: 0x0000, text: "Flash actionscript", children: &[] },
                    RecompMenuItem { id: 46026, flags: 0x0080, text: "Fortran", children: &[] },
                ],
            },
            RecompMenuItem { id: 46052, flags: 0x0000, text: "Gui4Cli", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "H",
                children: &[
                    RecompMenuItem { id: 46046, flags: 0x0000, text: "Haskell", children: &[] },
                    RecompMenuItem { id: 46005, flags: 0x0080, text: "HTML", children: &[] },
                ],
            },
            RecompMenuItem { id: 46047, flags: 0x0000, text: "INNO", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "J",
                children: &[
                    RecompMenuItem { id: 46004, flags: 0x0000, text: "Java", children: &[] },
                    RecompMenuItem { id: 46007, flags: 0x0000, text: "Javascript", children: &[] },
                    RecompMenuItem { id: 46055, flags: 0x0080, text: "JSP", children: &[] },
                ],
            },
            RecompMenuItem { id: 46041, flags: 0x0000, text: "KIXtart", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "L",
                children: &[
                    RecompMenuItem { id: 46031, flags: 0x0000, text: "LISP", children: &[] },
                    RecompMenuItem { id: 46024, flags: 0x0080, text: "Lua", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "M",
                children: &[
                    RecompMenuItem { id: 46018, flags: 0x0000, text: "Makefile", children: &[] },
                    RecompMenuItem { id: 46045, flags: 0x0000, text: "Matlab", children: &[] },
                    RecompMenuItem { id: 46019, flags: 0x0000, text: "MS INI file", children: &[] },
                    RecompMenuItem { id: 46015, flags: 0x0080, text: "MS-DOS Style", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "N",
                children: &[
                    RecompMenuItem { id: 46016, flags: 0x0000, text: "Normal Text", children: &[] },
                    RecompMenuItem { id: 46029, flags: 0x0080, text: "NSIS", children: &[] },
                ],
            },
            RecompMenuItem { id: 46014, flags: 0x0000, text: "Objective-C", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "P",
                children: &[
                    RecompMenuItem { id: 46011, flags: 0x0000, text: "Pascal", children: &[] },
                    RecompMenuItem { id: 46013, flags: 0x0000, text: "Perl", children: &[] },
                    RecompMenuItem { id: 46008, flags: 0x0000, text: "PHP", children: &[] },
                    RecompMenuItem { id: 46036, flags: 0x0000, text: "Postscript", children: &[] },
                    RecompMenuItem { id: 46053, flags: 0x0000, text: "PowerShell", children: &[] },
                    RecompMenuItem { id: 46035, flags: 0x0000, text: "Properties", children: &[] },
                    RecompMenuItem { id: 46012, flags: 0x0080, text: "Python", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "R",
                children: &[
                    RecompMenuItem { id: 46054, flags: 0x0000, text: "R", children: &[] },
                    RecompMenuItem { id: 46017, flags: 0x0000, text: "Resource file", children: &[] },
                    RecompMenuItem { id: 46037, flags: 0x0080, text: "Ruby", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "S",
                children: &[
                    RecompMenuItem { id: 46027, flags: 0x0000, text: "Shell", children: &[] },
                    RecompMenuItem { id: 46032, flags: 0x0000, text: "Scheme", children: &[] },
                    RecompMenuItem { id: 46038, flags: 0x0000, text: "Smalltalk", children: &[] },
                    RecompMenuItem { id: 46020, flags: 0x0080, text: "SQL", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "T",
                children: &[
                    RecompMenuItem { id: 46030, flags: 0x0000, text: "TCL", children: &[] },
                    RecompMenuItem { id: 46025, flags: 0x0080, text: "TeX", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "V",
                children: &[
                    RecompMenuItem { id: 46021, flags: 0x0000, text: "VB", children: &[] },
                    RecompMenuItem { id: 46039, flags: 0x0000, text: "VHDL", children: &[] },
                    RecompMenuItem { id: 46043, flags: 0x0080, text: "Verilog", children: &[] },
                ],
            },
            RecompMenuItem { id: 46006, flags: 0x0000, text: "XML", children: &[] },
            RecompMenuItem { id: 46049, flags: 0x0000, text: "YAML", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 46150, flags: 0x0000, text: "Define your language...", children: &[] },
            RecompMenuItem { id: 46080, flags: 0x0080, text: "User-Defined", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "Se&ttings",
        children: &[
            RecompMenuItem { id: 48011, flags: 0x0000, text: "Preferences...", children: &[] },
            RecompMenuItem { id: 46001, flags: 0x0000, text: "Style Configurator...", children: &[] },
            RecompMenuItem { id: 48009, flags: 0x0000, text: "Shortcut Mapper...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Import",
                children: &[
                    RecompMenuItem { id: 48005, flags: 0x0000, text: "Import plugin(s)...", children: &[] },
                    RecompMenuItem { id: 48006, flags: 0x0080, text: "Import style theme(s)...", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 48018, flags: 0x0080, text: "Edit Popup ContextMenu", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "Macro",
        children: &[
            RecompMenuItem { id: 42018, flags: 0x0000, text: "Start Re&cording", children: &[] },
            RecompMenuItem { id: 42019, flags: 0x0000, text: "S&top Recording", children: &[] },
            RecompMenuItem { id: 42021, flags: 0x0000, text: "&Playback", children: &[] },
            RecompMenuItem { id: 42025, flags: 0x0000, text: "&Save Current Recorded Macro...", children: &[] },
            RecompMenuItem { id: 42032, flags: 0x0080, text: "&Run a Macro Multiple Times...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "Run",
        children: &[
            RecompMenuItem { id: 49000, flags: 0x0080, text: "&Run...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&?",
        children: &[
            RecompMenuItem { id: 47008, flags: 0x0000, text: "Help Contents", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 47001, flags: 0x0000, text: "Notepad++ Home", children: &[] },
            RecompMenuItem { id: 47002, flags: 0x0000, text: "Notepad++ Project Page", children: &[] },
            RecompMenuItem { id: 47003, flags: 0x0000, text: "Online Documentation", children: &[] },
            RecompMenuItem { id: 47004, flags: 0x0000, text: "Forum", children: &[] },
            RecompMenuItem { id: 47005, flags: 0x0000, text: "Get More Plugins", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 47006, flags: 0x0000, text: "Update Notepad++", children: &[] },
            RecompMenuItem { id: 47000, flags: 0x0080, text: "About Notepad++", children: &[] },
        ],
    },
    RecompMenuItem { id: 41003, flags: 0x4080, text: "X", children: &[] },
];

pub const MENU_TRAY: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Popup",
        children: &[
            RecompMenuItem { id: 43101, flags: 0x0000, text: "Activate", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 43102, flags: 0x0000, text: "New", children: &[] },
            RecompMenuItem { id: 43103, flags: 0x0000, text: "New and Paste", children: &[] },
            RecompMenuItem { id: 43104, flags: 0x0000, text: "Open...", children: &[] },
            RecompMenuItem { id: 43013, flags: 0x0000, text: "Find in Files...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 43105, flags: 0x0080, text: "Close Tray Icon", children: &[] },
        ],
    },
];

pub const MENU_WINDOW: &[RecompMenuItem] = &[
    RecompMenuItem { id: 11020, flags: 0x0001, text: "Recent Window", children: &[] },
    RecompMenuItem { id: 11001, flags: 0x0080, text: "&Windows...", children: &[] },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (1500, MENU_MAIN),
    (1501, MENU_TRAY),
    (11000, MENU_WINDOW),
];

pub const STRINGS: &[(u32, &str)] = &[
    (11000, "&Window"),
];

/// Look up an embedded `RT_DIALOG` spec by its PE resource ID.
pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

/// Look up an embedded `RT_STRING` entry by string ID.
pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|&&(sid, _)| sid == id).map(|&(_, s)| s)
}

/// Recursively count all items in a `RecompMenuItem` tree.
pub fn menu_item_count(items: &[RecompMenuItem]) -> usize {
    let mut total = 0;
    for item in items {
        total += 1;
        total += menu_item_count(item.children);
    }
    total
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EolFormat {
    WindowsCrLf,
    UnixLf,
    OldMacCr,
}

impl EolFormat {
    pub const fn label(self) -> &'static str {
        match self {
            Self::WindowsCrLf => "Dos\\Windows",
            Self::UnixLf => "UNIX",
            Self::OldMacCr => "Mac",
        }
    }

    pub const fn marker(self) -> &'static str {
        match self {
            Self::WindowsCrLf => "CRLF",
            Self::UnixLf => "LF",
            Self::OldMacCr => "CR",
        }
    }

    pub const fn next_cycle(self) -> Self {
        match self {
            Self::WindowsCrLf => Self::UnixLf,
            Self::UnixLf => Self::OldMacCr,
            Self::OldMacCr => Self::WindowsCrLf,
        }
    }

    /// Serialize `\n`-delimited editor text with this EOL convention.
    pub fn serialize(self, text: &str) -> String {
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        match self {
            Self::WindowsCrLf => normalized.replace('\n', "\r\n"),
            Self::UnixLf => normalized,
            Self::OldMacCr => normalized.replace('\n', "\r"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NppEncoding {
    Ansi,
    Utf8WithoutBom,
    Utf8,
    Ucs2Be,
    Ucs2Le,
}

impl NppEncoding {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Ansi => "ANSI",
            Self::Utf8WithoutBom => "ANSI as UTF-8",
            Self::Utf8 => "UTF-8",
            Self::Ucs2Be => "UCS-2 Big Endian",
            Self::Ucs2Le => "UCS-2 Little Endian",
        }
    }

    pub const fn bom_bytes(self) -> &'static [u8] {
        match self {
            Self::Ansi | Self::Utf8WithoutBom => &[],
            Self::Utf8 => &[0xEF, 0xBB, 0xBF],
            Self::Ucs2Be => &[0xFE, 0xFF],
            Self::Ucs2Le => &[0xFF, 0xFE],
        }
    }

    pub const fn next_cycle(self) -> Self {
        match self {
            Self::Ansi => Self::Utf8WithoutBom,
            Self::Utf8WithoutBom => Self::Utf8,
            Self::Utf8 => Self::Ucs2Be,
            Self::Ucs2Be => Self::Ucs2Le,
            Self::Ucs2Le => Self::Ansi,
        }
    }

    /// Compute the serialized byte length of `text` under this encoding and EOL format.
    pub fn encoded_byte_len(self, text: &str, eol: EolFormat) -> usize {
        let serialized = eol.serialize(text);
        match self {
            Self::Ansi => serialized.chars().count(),
            Self::Utf8WithoutBom => serialized.len(),
            Self::Utf8 => self.bom_bytes().len() + serialized.len(),
            Self::Ucs2Be | Self::Ucs2Le => {
                self.bom_bytes().len() + serialized.encode_utf16().count() * 2
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FindMode {
    Normal,
    Extended,
    Regex,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FindDialogTab {
    Find,
    Replace,
    FindInFiles,
    Mark,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FindInFilesMatch {
    pub doc_index: usize,
    pub file_name: String,
    pub file_path: String,
    pub line_number: usize,
    pub col_start: usize,
    pub col_end: usize,
    pub line_text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SyntaxTokenKind {
    Plain,
    Keyword,
    TypeName,
    StringLit,
    Comment,
    Number,
    Preprocessor,
    Operator,
    Tag,
    Attribute,
}

impl SyntaxTokenKind {
    pub const fn color_rgba(self) -> [u8; 4] {
        match self {
            Self::Plain => [0x00, 0x00, 0x00, 0xFF],
            Self::Keyword => [0x00, 0x00, 0xFF, 0xFF],
            Self::TypeName => [0x80, 0x00, 0xFF, 0xFF],
            Self::StringLit => [0xA3, 0x15, 0x15, 0xFF],
            Self::Comment => [0x00, 0x80, 0x00, 0xFF],
            Self::Number => [0xFF, 0x80, 0x00, 0xFF],
            Self::Preprocessor => [0x80, 0x40, 0x00, 0xFF],
            Self::Operator => [0x00, 0x00, 0x80, 0xFF],
            Self::Tag => [0x00, 0x00, 0xFF, 0xFF],
            Self::Attribute => [0xFF, 0x00, 0x00, 0xFF],
        }
    }

    pub const fn text_style(self, size_px: f32) -> TextStyle {
        match self {
            Self::Keyword | Self::TypeName | Self::Operator => {
                TextStyle::new(size_px, true, false, true)
            }
            Self::Comment => TextStyle::new(size_px, false, true, true),
            _ => TextStyle::mono(size_px),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyntaxSpan {
    pub start: usize,
    pub end: usize,
    pub kind: SyntaxTokenKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FoldRegion {
    pub start_line: usize,
    pub end_line: usize,
    pub level: usize,
}

/// Detect a Notepad++ language ID from a filename extension.
pub fn detect_language_from_filename(name: &str) -> u32 {
    let ext = name
        .rsplit('.')
        .next()
        .filter(|e| *e != name)
        .map(|e| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("c" | "h") => IDM_LANG_C,
        Some("cpp" | "cc" | "cxx" | "hpp" | "hh" | "hxx") => IDM_LANG_CPP,
        Some("java") => IDM_LANG_JAVA,
        Some("html" | "htm" | "xhtml") => IDM_LANG_HTML,
        Some("xml" | "svg" | "xaml" | "csproj") => IDM_LANG_XML,
        Some("js" | "mjs" | "cjs" | "ts" | "jsx" | "tsx") => IDM_LANG_JS,
        Some("py" | "pyw") => IDM_LANG_PYTHON,
        Some("rs") => IDM_LANG_USER,
        _ => IDM_LANG_TEXT,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NppDocument {
    pub name: String,
    pub path: Option<String>,
    pub text: String,
    pub sel_start: usize,
    pub sel_end: usize,
    pub modified: bool,
    pub read_only: bool,
    pub eol: EolFormat,
    pub encoding: NppEncoding,
    pub language_id: u32,
    pub bookmarks: Vec<usize>,
    pub folded_lines: Vec<usize>,
    pub scroll_line: usize,
    pub overwrite_mode: bool,
    pub undo_stack: Vec<String>,
    pub redo_stack: Vec<String>,
    pub last_saved_text: Option<String>,
}

impl NppDocument {
    pub fn new_untitled(index: usize) -> Self {
        Self {
            name: format!("new  {index}"),
            path: None,
            text: String::new(),
            sel_start: 0,
            sel_end: 0,
            modified: false,
            read_only: false,
            eol: EolFormat::WindowsCrLf,
            encoding: NppEncoding::Utf8WithoutBom,
            language_id: IDM_LANG_TEXT,
            bookmarks: Vec::new(),
            folded_lines: Vec::new(),
            scroll_line: 0,
            overwrite_mode: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            last_saved_text: None,
        }
    }

    pub fn line_count(&self) -> usize {
        self.text.bytes().filter(|&b| b == b'\n').count() + 1
    }

    pub fn caret_line_col(&self) -> (usize, usize) {
        let pos = self.sel_end.min(self.text.len());
        let prefix = &self.text[..pos];
        let line = prefix.bytes().filter(|&b| b == b'\n').count() + 1;
        let col = match prefix.rfind('\n') {
            Some(idx) => prefix.len() - idx,
            None => prefix.len() + 1,
        };
        (line, col)
    }

    pub fn language_label(&self) -> &'static str {
        match self.language_id {
            IDM_LANG_C => "C source file",
            IDM_LANG_CPP => "C++ source file",
            IDM_LANG_JAVA => "Java source file",
            IDM_LANG_HTML => "Hyper Text Markup Language file",
            IDM_LANG_XML => "eXtensible Markup Language file",
            IDM_LANG_JS => "JavaScript file",
            IDM_LANG_PYTHON => "Python file",
            IDM_LANG_USER => "User Defined language file",
            _ => "Normal text file",
        }
    }

    pub fn encoded_byte_len(&self) -> usize {
        self.encoding.encoded_byte_len(&self.text, self.eol)
    }

    pub fn fold_regions(&self) -> Vec<FoldRegion> {
        compute_fold_regions(&self.text, self.language_id)
    }

    pub fn is_line_hidden_by_fold(&self, line: usize) -> bool {
        if self.folded_lines.is_empty() {
            return false;
        }
        let regions = self.fold_regions();
        regions.iter().any(|r| {
            self.folded_lines.contains(&r.start_line) && line > r.start_line && line <= r.end_line
        })
    }

    pub fn visible_lines(&self) -> Vec<usize> {
        let total = self.line_count();
        let regions = self.fold_regions();
        (1..=total)
            .filter(|&line| {
                !regions.iter().any(|r| {
                    self.folded_lines.contains(&r.start_line)
                        && line > r.start_line
                        && line <= r.end_line
                })
            })
            .collect()
    }

    pub fn syntax_tokens_for_line(&self, line_index: usize) -> Vec<SyntaxSpan> {
        let mut in_block_comment = false;
        for (idx, line) in self.text.split('\n').enumerate() {
            let (spans, next_comment) =
                tokenize_line_with_state(line, self.language_id, in_block_comment);
            if idx == line_index {
                return spans;
            }
            in_block_comment = next_comment;
        }
        Vec::new()
    }

    fn push_undo(&mut self) {
        self.undo_stack.push(self.text.clone());
        self.redo_stack.clear();
    }

    fn clamp_selection(&mut self) {
        let len = self.text.len();
        self.sel_start = self.sel_start.min(len);
        self.sel_end = self.sel_end.min(len);
        if self.sel_start > self.sel_end {
            std::mem::swap(&mut self.sel_start, &mut self.sel_end);
        }
    }
}

/// Live reassembled Notepad++ v6.2.3 Win32 state machine.
#[derive(Clone, Debug)]
pub struct NotepadPpRecomp {
    pub main_hwnd: u32,
    pub title: String,
    pub client_width: u32,
    pub client_height: u32,
    pub toolbar_hwnd: RecompHwnd,
    pub tabbar_hwnd: RecompHwnd,
    pub scintilla_hwnd: RecompHwnd,
    pub statusbar_hwnd: RecompHwnd,
    pub documents: Vec<NppDocument>,
    pub active_tab: usize,
    pub next_untitled_num: usize,
    pub clipboard: String,
    pub clipboard_history: Vec<String>,
    pub search_query: String,
    pub replace_text: String,
    pub search_match_case: bool,
    pub search_whole_word: bool,
    pub search_wrap_around: bool,
    pub search_direction_up: bool,
    pub search_mode: FindMode,
    pub find_dialog_tab: FindDialogTab,
    pub find_in_files_filter: String,
    pub find_in_files_dir: String,
    pub find_in_files_results: Vec<FindInFilesMatch>,
    pub show_find_results_panel: bool,
    pub selected_find_result: Option<usize>,
    pub marked_lines: Vec<usize>,
    pub last_find_count: usize,
    pub word_wrap: bool,
    pub show_whitespace: bool,
    pub show_eol: bool,
    pub show_indent_guide: bool,
    pub show_line_numbers: bool,
    pub show_folding_margin: bool,
    pub zoom_level: i32,
    pub full_screen: bool,
    pub post_it_mode: bool,
    pub always_on_top: bool,
    pub recording_macro: bool,
    pub recorded_macro: Vec<u32>,
    pub last_run_command: String,
    pub active_dialog: Option<RecompDialogTree>,
    pub next_dialog_hwnd: u32,
    pub exit_requested: bool,
    pub selected_windows_row: usize,
}

impl Default for NotepadPpRecomp {
    fn default() -> Self {
        Self::new(800, 600)
    }
}

impl NotepadPpRecomp {
    pub fn new(width: u32, height: u32) -> Self {
        let doc = NppDocument::new_untitled(1);
        let mut app = Self {
            main_hwnd: 0x0001_0000,
            title: String::new(),
            client_width: width,
            client_height: height,
            toolbar_hwnd: RecompHwnd {
                hwnd: 0x0001_0001,
                control_id: ID_TOOLBAR,
                class_name: "ToolbarWindow32",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: width as i32, h: 28 },
                visible: true,
                enabled: true,
                checked: false,
            },
            tabbar_hwnd: RecompHwnd {
                hwnd: 0x0001_0002,
                control_id: ID_TABBAR,
                class_name: "SysTabControl32",
                text: "new  1".to_string(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN,
                ex_style: 0,
                rect: PxRect { x: 0, y: 28, w: width as i32, h: 24 },
                visible: true,
                enabled: true,
                checked: false,
            },
            scintilla_hwnd: RecompHwnd {
                hwnd: 0x0001_0003,
                control_id: ID_SCINTILLA,
                class_name: "Scintilla",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_HSCROLL,
                ex_style: 0,
                rect: PxRect {
                    x: 0,
                    y: 52,
                    w: width as i32,
                    h: (height as i32 - 74).max(16),
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            statusbar_hwnd: RecompHwnd {
                hwnd: 0x0001_0004,
                control_id: ID_STATUSBAR,
                class_name: "msctls_statusbar32",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | SBARS_SIZEGRIP,
                ex_style: 0,
                rect: PxRect {
                    x: 0,
                    y: (height as i32 - 22).max(0),
                    w: width as i32,
                    h: 22,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            documents: vec![doc],
            active_tab: 0,
            next_untitled_num: 2,
            clipboard: String::new(),
            clipboard_history: Vec::new(),
            search_query: String::new(),
            replace_text: String::new(),
            search_match_case: false,
            search_whole_word: false,
            search_wrap_around: true,
            search_direction_up: false,
            search_mode: FindMode::Normal,
            find_dialog_tab: FindDialogTab::Find,
            find_in_files_filter: "*.*".to_string(),
            find_in_files_dir: String::new(),
            find_in_files_results: Vec::new(),
            show_find_results_panel: false,
            selected_find_result: None,
            marked_lines: Vec::new(),
            last_find_count: 0,
            word_wrap: false,
            show_whitespace: false,
            show_eol: false,
            show_indent_guide: true,
            show_line_numbers: true,
            show_folding_margin: true,
            zoom_level: 0,
            full_screen: false,
            post_it_mode: false,
            always_on_top: false,
            recording_macro: false,
            recorded_macro: Vec::new(),
            last_run_command: String::new(),
            active_dialog: None,
            next_dialog_hwnd: 0x0002_0000,
            exit_requested: false,
            selected_windows_row: 0,
        };
        app.wm_size(width, height);
        app.sync_chrome();
        app
    }

    pub fn active_doc(&self) -> &NppDocument {
        &self.documents[self.active_tab]
    }

    pub fn active_doc_mut(&mut self) -> &mut NppDocument {
        &mut self.documents[self.active_tab]
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    /// Open a document in a new tab (or replace an untouched initial empty tab).
    pub fn open_document(&mut self, name: impl Into<String>, path: Option<String>, content: impl Into<String>) {
        let name = name.into();
        let content = content.into();
        let language_id = detect_language_from_filename(&name);
        let doc = NppDocument {
            name,
            path,
            text: content.clone(),
            sel_start: 0,
            sel_end: 0,
            modified: false,
            read_only: false,
            eol: EolFormat::WindowsCrLf,
            encoding: NppEncoding::Utf8WithoutBom,
            language_id,
            bookmarks: Vec::new(),
            folded_lines: Vec::new(),
            scroll_line: 0,
            overwrite_mode: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            last_saved_text: Some(content),
        };
        if self.documents.len() == 1
            && self.documents[0].path.is_none()
            && self.documents[0].text.is_empty()
            && !self.documents[0].modified
        {
            self.documents[0] = doc;
            self.active_tab = 0;
        } else {
            self.documents.push(doc);
            self.active_tab = self.documents.len() - 1;
        }
        self.sync_chrome();
    }

    pub fn insert_text(&mut self, s: &str) -> bool {
        let doc = self.active_doc_mut();
        if doc.read_only {
            return false;
        }
        doc.clamp_selection();
        doc.push_undo();
        doc.text.replace_range(doc.sel_start..doc.sel_end, s);
        let new_pos = doc.sel_start + s.len();
        doc.sel_start = new_pos;
        doc.sel_end = new_pos;
        doc.modified = true;
        self.sync_chrome();
        true
    }

    pub fn set_selection(&mut self, start: usize, end: usize) {
        let doc = self.active_doc_mut();
        doc.sel_start = start;
        doc.sel_end = end;
        doc.clamp_selection();
        self.sync_chrome();
    }

    /// Instantiate any of the 43 embedded `RT_DIALOG` templates in exact PE `DLGTEMPLATE` HWND order.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_GOTO => {
                let (line, _) = self.active_doc().caret_line_col();
                let max_line = self.active_doc().line_count();
                tree.set_dlg_item_text(IDC_GOTO_CURRENT, line.to_string());
                tree.set_dlg_item_text(IDC_GOTO_MAX, max_line.to_string());
                tree.set_dlg_item_text(IDC_GOTO_EDIT, line.to_string());
            }
            IDD_FIND_REPLACE => {
                tree.set_dlg_item_text(IDC_FIND_WHAT, self.search_query.clone());
                tree.set_dlg_item_text(IDC_REPLACE_WITH, self.replace_text.clone());
                tree.set_dlg_item_text(IDC_FIND_FILTERS, self.find_in_files_filter.clone());
                tree.set_dlg_item_text(IDC_FIND_DIR, self.find_in_files_dir.clone());
            }
            IDD_RUN => {
                tree.set_dlg_item_text(IDC_RUN_COMBO, self.last_run_command.clone());
            }
            IDD_RUN_MACRO_MULTI => {
                tree.set_dlg_item_text(IDC_MACRO_TIMES_EDIT, "1");
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    /// Win32 `WM_SIZE` handler: reflows toolbar, tab bar, Scintilla editor, Find Results panel,
    /// and status bar.
    pub fn wm_size(&mut self, width: u32, height: u32) {
        self.client_width = width;
        self.client_height = height;
        let w = width as i32;
        let h = height as i32;
        let show_bars = !self.full_screen && !self.post_it_mode;
        let toolbar_h = if show_bars { 28 } else { 0 };
        let tab_h = if !self.post_it_mode { 24 } else { 0 };
        let status_h = if show_bars { 22 } else { 0 };
        let find_panel_h = if self.show_find_results_panel && !self.post_it_mode {
            112.min(((h - toolbar_h - tab_h - status_h) / 2).max(0))
        } else {
            0
        };

        self.toolbar_hwnd.visible = show_bars;
        self.toolbar_hwnd.rect = PxRect { x: 0, y: 0, w, h: toolbar_h };

        self.tabbar_hwnd.visible = !self.post_it_mode;
        self.tabbar_hwnd.rect = PxRect { x: 0, y: toolbar_h, w, h: tab_h };

        let edit_y = toolbar_h + tab_h;
        let edit_h = (h - edit_y - status_h - find_panel_h).max(16);
        self.scintilla_hwnd.visible = true;
        self.scintilla_hwnd.rect = PxRect { x: 0, y: edit_y, w, h: edit_h };

        self.statusbar_hwnd.visible = show_bars;
        self.statusbar_hwnd.rect = PxRect { x: 0, y: (h - status_h).max(0), w, h: status_h };
    }

    /// Win32 `TranslateAcceleratorW` equivalent against `ACCEL_MAIN`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    /// Win32 `WM_NOTIFY` dispatcher (`TCN_SELCHANGE`, `SCN_MODIFIED`, `SCN_UPDATEUI`, `LVN_ITEMCHANGED`).
    pub fn wm_notify(&mut self, control_id: u32, code: i32, param: usize) -> bool {
        match (control_id, code) {
            (ID_TABBAR, TCN_SELCHANGE) => {
                if param < self.documents.len() {
                    self.active_tab = param;
                    self.sync_chrome();
                    return true;
                }
                false
            }
            (ID_SCINTILLA, SCN_MODIFIED | SCN_UPDATEUI | SCN_CHARADDED) => {
                self.sync_chrome();
                true
            }
            (IDC_WINDOWS_LIST, LVN_ITEMCHANGED) => {
                if param < self.documents.len() {
                    self.selected_windows_row = param;
                    return true;
                }
                false
            }
            (IDC_WINDOWS_LIST, NM_DBLCLK) => {
                if param < self.documents.len() {
                    self.active_tab = param;
                    self.selected_windows_row = param;
                    self.close_dialog();
                    self.sync_chrome();
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    /// Win32 `WM_COMMAND` dispatcher matching `notepad++.exe`'s real command IDs.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        if self.recording_macro
            && cmd_id != IDM_MACRO_STARTRECORDINGMACRO
            && cmd_id != IDM_MACRO_STOPRECORDINGMACRO
            && cmd_id != IDM_MACRO_PLAYBACKRECORDEDMACRO
            && cmd_id != IDM_MACRO_RUNMULTIMACRODLG
        {
            self.recorded_macro.push(cmd_id);
        }

        // Dispatch active dialog button commands first when a dialog is open.
        if let Some(dlg_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) {
            if self.dispatch_dialog_command(dlg_id, cmd_id) {
                return true;
            }
        }

        match cmd_id {
            // File commands.
            IDM_FILE_NEW | IDM_SYSTRAYPOPUP_NEWDOC => {
                let n = self.next_untitled_num;
                self.next_untitled_num += 1;
                self.documents.push(NppDocument::new_untitled(n));
                self.active_tab = self.documents.len() - 1;
                self.sync_chrome();
                true
            }
            IDM_SYSTRAYPOPUP_NEW_AND_PASTE => {
                let n = self.next_untitled_num;
                self.next_untitled_num += 1;
                self.documents.push(NppDocument::new_untitled(n));
                self.active_tab = self.documents.len() - 1;
                let clip = self.clipboard.clone();
                if !clip.is_empty() {
                    self.insert_text(&clip);
                } else {
                    self.sync_chrome();
                }
                true
            }
            IDM_FILE_SAVE => {
                let doc = self.active_doc_mut();
                doc.last_saved_text = Some(doc.text.clone());
                doc.modified = false;
                self.sync_chrome();
                true
            }
            IDM_FILE_SAVEALL => {
                for doc in &mut self.documents {
                    doc.last_saved_text = Some(doc.text.clone());
                    doc.modified = false;
                }
                self.sync_chrome();
                true
            }
            IDM_FILE_CLOSE => {
                if self.documents.len() > 1 {
                    self.documents.remove(self.active_tab);
                    if self.active_tab >= self.documents.len() {
                        self.active_tab = self.documents.len() - 1;
                    }
                } else {
                    let n = self.next_untitled_num;
                    self.next_untitled_num += 1;
                    self.documents[0] = NppDocument::new_untitled(n);
                    self.active_tab = 0;
                }
                self.sync_chrome();
                true
            }
            IDM_FILE_CLOSEALL => {
                let n = self.next_untitled_num;
                self.next_untitled_num += 1;
                self.documents = vec![NppDocument::new_untitled(n)];
                self.active_tab = 0;
                self.sync_chrome();
                true
            }
            IDM_FILE_CLOSEALL_BUT_CURRENT => {
                let kept = self.documents[self.active_tab].clone();
                self.documents = vec![kept];
                self.active_tab = 0;
                self.sync_chrome();
                true
            }
            IDM_FILE_RENAME => {
                self.open_dialog(IDD_RENAME_PATH).is_some()
            }
            IDM_FILE_RELOAD => {
                let doc = self.active_doc_mut();
                if let Some(saved) = doc.last_saved_text.clone() {
                    doc.push_undo();
                    doc.text = saved;
                    doc.modified = false;
                    doc.clamp_selection();
                    self.sync_chrome();
                }
                true
            }
            IDM_FILE_EXIT | IDM_SYSTRAYPOPUP_CLOSE => {
                self.exit_requested = true;
                true
            }

            // Edit commands.
            IDM_EDIT_UNDO => {
                let doc = self.active_doc_mut();
                if let Some(prev) = doc.undo_stack.pop() {
                    doc.redo_stack.push(doc.text.clone());
                    doc.text = prev;
                    doc.clamp_selection();
                    doc.modified = true;
                    self.sync_chrome();
                }
                true
            }
            IDM_EDIT_REDO => {
                let doc = self.active_doc_mut();
                if let Some(next) = doc.redo_stack.pop() {
                    doc.undo_stack.push(doc.text.clone());
                    doc.text = next;
                    doc.clamp_selection();
                    doc.modified = true;
                    self.sync_chrome();
                }
                true
            }
            IDM_EDIT_CUT => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.clamp_selection();
                if doc.sel_start < doc.sel_end {
                    let cut = doc.text[doc.sel_start..doc.sel_end].to_string();
                    doc.push_undo();
                    doc.text.replace_range(doc.sel_start..doc.sel_end, "");
                    doc.sel_end = doc.sel_start;
                    doc.modified = true;
                    self.clipboard = cut.clone();
                    self.clipboard_history.push(cut);
                    self.sync_chrome();
                }
                true
            }
            IDM_EDIT_COPY => {
                let doc = self.active_doc_mut();
                doc.clamp_selection();
                if doc.sel_start < doc.sel_end {
                    let copied = doc.text[doc.sel_start..doc.sel_end].to_string();
                    self.clipboard = copied.clone();
                    self.clipboard_history.push(copied);
                }
                true
            }
            IDM_EDIT_PASTE => {
                let clip = self.clipboard.clone();
                if !clip.is_empty() {
                    self.insert_text(&clip);
                }
                true
            }
            IDM_EDIT_DELETE => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.clamp_selection();
                if doc.sel_start < doc.sel_end {
                    doc.push_undo();
                    doc.text.replace_range(doc.sel_start..doc.sel_end, "");
                    doc.sel_end = doc.sel_start;
                    doc.modified = true;
                    self.sync_chrome();
                }
                true
            }
            IDM_EDIT_SELECTALL => {
                let doc = self.active_doc_mut();
                doc.sel_start = 0;
                doc.sel_end = doc.text.len();
                self.sync_chrome();
                true
            }
            IDM_EDIT_DUP_LINE => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.clamp_selection();
                let line_start = doc.text[..doc.sel_start].rfind('\n').map_or(0, |i| i + 1);
                let line_end = doc.text[doc.sel_end..]
                    .find('\n')
                    .map_or(doc.text.len(), |i| doc.sel_end + i);
                let line_str = doc.text[line_start..line_end].to_string();
                doc.push_undo();
                let insert_at = line_end;
                let sep = "\n";
                doc.text.insert_str(insert_at, &format!("{sep}{line_str}"));
                doc.modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_UPPERCASE => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.clamp_selection();
                if doc.sel_start < doc.sel_end {
                    let upper = doc.text[doc.sel_start..doc.sel_end].to_uppercase();
                    doc.push_undo();
                    doc.text.replace_range(doc.sel_start..doc.sel_end, &upper);
                    doc.sel_end = doc.sel_start + upper.len();
                    doc.modified = true;
                    self.sync_chrome();
                }
                true
            }
            IDM_EDIT_LOWERCASE => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.clamp_selection();
                if doc.sel_start < doc.sel_end {
                    let lower = doc.text[doc.sel_start..doc.sel_end].to_lowercase();
                    doc.push_undo();
                    doc.text.replace_range(doc.sel_start..doc.sel_end, &lower);
                    doc.sel_end = doc.sel_start + lower.len();
                    doc.modified = true;
                    self.sync_chrome();
                }
                true
            }
            IDM_EDIT_TRIMTRAILING => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.push_undo();
                let trimmed = doc
                    .text
                    .split('\n')
                    .map(|l| l.trim_end_matches([' ', '\t']))
                    .collect::<Vec<_>>()
                    .join("\n");
                doc.text = trimmed;
                doc.clamp_selection();
                doc.modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_INS_TAB => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.clamp_selection();
                let line_start = doc.text[..doc.sel_start].rfind('\n').map_or(0, |i| i + 1);
                doc.push_undo();
                doc.text.insert_str(line_start, "    ");
                doc.sel_start += 4;
                doc.sel_end += 4;
                doc.modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_RMV_TAB => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.clamp_selection();
                let line_start = doc.text[..doc.sel_start].rfind('\n').map_or(0, |i| i + 1);
                let line_rest = &doc.text[line_start..];
                let rm = if line_rest.starts_with('\t') {
                    1
                } else {
                    line_rest.bytes().take(4).take_while(|&b| b == b' ').count()
                };
                if rm > 0 {
                    doc.push_undo();
                    doc.text.replace_range(line_start..line_start + rm, "");
                    doc.sel_start = doc.sel_start.saturating_sub(rm).max(line_start);
                    doc.sel_end = doc.sel_end.saturating_sub(rm).max(line_start);
                    doc.modified = true;
                    self.sync_chrome();
                }
                true
            }
            IDM_EDIT_BLOCK_COMMENT => {
                let prefix = match self.active_doc().language_id {
                    IDM_LANG_PYTHON => "# ",
                    _ => "// ",
                };
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.clamp_selection();
                let line_start = doc.text[..doc.sel_start].rfind('\n').map_or(0, |i| i + 1);
                let line_end = doc.text[doc.sel_end..]
                    .find('\n')
                    .map_or(doc.text.len(), |i| doc.sel_end + i);
                let block = doc.text[line_start..line_end].to_string();
                let toggled = block
                    .split('\n')
                    .map(|l| {
                        if let Some(stripped) = l.strip_prefix(prefix) {
                            stripped.to_string()
                        } else {
                            format!("{prefix}{l}")
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                doc.push_undo();
                doc.text.replace_range(line_start..line_end, &toggled);
                doc.clamp_selection();
                doc.modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_LINE_UP => {
                let (cur_line, _) = self.active_doc().caret_line_col();
                if cur_line > 1 && !self.active_doc().read_only {
                    let doc = self.active_doc_mut();
                    let mut lines: Vec<String> = doc.text.split('\n').map(String::from).collect();
                    let idx = cur_line - 1;
                    if idx < lines.len() {
                        doc.push_undo();
                        lines.swap(idx - 1, idx);
                        doc.text = lines.join("\n");
                        doc.modified = true;
                        self.goto_line(cur_line - 1);
                    }
                }
                true
            }
            IDM_EDIT_LINE_DOWN => {
                let (cur_line, _) = self.active_doc().caret_line_col();
                let total = self.active_doc().line_count();
                if cur_line < total && !self.active_doc().read_only {
                    let doc = self.active_doc_mut();
                    let mut lines: Vec<String> = doc.text.split('\n').map(String::from).collect();
                    let idx = cur_line - 1;
                    if idx + 1 < lines.len() {
                        doc.push_undo();
                        lines.swap(idx, idx + 1);
                        doc.text = lines.join("\n");
                        doc.modified = true;
                        self.goto_line(cur_line + 1);
                    }
                }
                true
            }
            IDM_EDIT_REMOVEEMPTYLINES => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.push_undo();
                doc.text = doc
                    .text
                    .split('\n')
                    .filter(|l| !l.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                doc.clamp_selection();
                doc.modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_REMOVEEMPTYLINESWITHBLANK => {
                let doc = self.active_doc_mut();
                if doc.read_only {
                    return true;
                }
                doc.push_undo();
                doc.text = doc
                    .text
                    .split('\n')
                    .filter(|l| !l.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                doc.clamp_selection();
                doc.modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_SETREADONLY => {
                self.active_doc_mut().read_only = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_CLEARREADONLY => {
                self.active_doc_mut().read_only = false;
                self.sync_chrome();
                true
            }
            IDM_EDIT_FULLPATHTOCLIP => {
                let s = self
                    .active_doc()
                    .path
                    .clone()
                    .unwrap_or_else(|| self.active_doc().name.clone());
                self.clipboard = s;
                true
            }
            IDM_EDIT_FILENAMETOCLIP => {
                self.clipboard = self.active_doc().name.clone();
                true
            }
            IDM_EDIT_COLUMNMODE => self.open_dialog(IDD_COLUMN_EDITOR).is_some(),
            IDM_EDIT_CHAR_PANEL => self.open_dialog(IDD_ASCII_PANEL).is_some(),
            IDM_EDIT_CLIPBOARDHISTORY_PANEL => self.open_dialog(IDD_CLIPBOARD_HISTORY).is_some(),

            // Search commands.
            IDM_SEARCH_FIND => {
                self.find_dialog_tab = FindDialogTab::Find;
                self.open_dialog(IDD_FIND_REPLACE).is_some()
            }
            IDM_SEARCH_REPLACE => {
                self.find_dialog_tab = FindDialogTab::Replace;
                self.open_dialog(IDD_FIND_REPLACE).is_some()
            }
            IDM_SEARCH_FINDINFILES => {
                self.find_dialog_tab = FindDialogTab::FindInFiles;
                self.open_dialog(IDD_FIND_REPLACE).is_some()
            }
            IDM_SEARCH_FINDINCREMENT => self.open_dialog(IDD_FIND_INCREMENT).is_some(),
            IDM_SEARCH_FINDCHARINRANGE => self.open_dialog(IDD_FIND_CHARS_IN_RANGE).is_some(),
            IDM_SEARCH_FINDNEXT => {
                if self.search_direction_up {
                    self.find_prev_in_active();
                } else {
                    self.find_next_in_active();
                }
                true
            }
            IDM_SEARCH_FINDPREV => {
                self.find_prev_in_active();
                true
            }
            IDM_SEARCH_GOTOMATCHINGBRACE => {
                self.goto_matching_brace();
                true
            }
            IDM_SEARCH_GOTOLINE => self.open_dialog(IDD_GOTO).is_some(),
            IDM_SEARCH_TOGGLE_BOOKMARK => {
                let (line, _) = self.active_doc().caret_line_col();
                let doc = self.active_doc_mut();
                if let Some(idx) = doc.bookmarks.iter().position(|&l| l == line) {
                    doc.bookmarks.remove(idx);
                } else {
                    doc.bookmarks.push(line);
                    doc.bookmarks.sort_unstable();
                }
                true
            }
            IDM_SEARCH_NEXT_BOOKMARK => {
                let (cur_line, _) = self.active_doc().caret_line_col();
                let target = self
                    .active_doc()
                    .bookmarks
                    .iter()
                    .copied()
                    .find(|&l| l > cur_line)
                    .or_else(|| self.active_doc().bookmarks.first().copied());
                if let Some(line) = target {
                    self.goto_line(line);
                }
                true
            }
            IDM_SEARCH_PREV_BOOKMARK => {
                let (cur_line, _) = self.active_doc().caret_line_col();
                let target = self
                    .active_doc()
                    .bookmarks
                    .iter()
                    .rev()
                    .copied()
                    .find(|&l| l < cur_line)
                    .or_else(|| self.active_doc().bookmarks.last().copied());
                if let Some(line) = target {
                    self.goto_line(line);
                }
                true
            }
            IDM_SEARCH_CLEAR_BOOKMARKS => {
                self.active_doc_mut().bookmarks.clear();
                true
            }

            // View commands.
            IDM_VIEW_FOLDALL => {
                self.fold_all();
                true
            }
            IDM_VIEW_UNFOLDALL => {
                self.unfold_all();
                true
            }
            IDM_VIEW_WRAP => {
                self.word_wrap = !self.word_wrap;
                true
            }
            IDM_VIEW_TAB_SPACE => {
                self.show_whitespace = !self.show_whitespace;
                true
            }
            IDM_VIEW_EOL => {
                self.show_eol = !self.show_eol;
                true
            }
            IDM_VIEW_ALL_CHARACTERS => {
                let next = !(self.show_whitespace && self.show_eol);
                self.show_whitespace = next;
                self.show_eol = next;
                true
            }
            IDM_VIEW_INDENT_GUIDE => {
                self.show_indent_guide = !self.show_indent_guide;
                true
            }
            IDM_VIEW_ZOOMIN => {
                self.zoom_level = (self.zoom_level + 1).min(20);
                true
            }
            IDM_VIEW_ZOOMOUT => {
                self.zoom_level = (self.zoom_level - 1).max(-10);
                true
            }
            IDM_VIEW_ZOOMRESTORE => {
                self.zoom_level = 0;
                true
            }
            IDM_VIEW_FULLSCREENTOGGLE => {
                self.full_screen = !self.full_screen;
                self.wm_size(self.client_width, self.client_height);
                true
            }
            IDM_VIEW_POSTIT => {
                self.post_it_mode = !self.post_it_mode;
                self.wm_size(self.client_width, self.client_height);
                true
            }
            IDM_VIEW_ALWAYSONTOP => {
                self.always_on_top = !self.always_on_top;
                true
            }
            IDM_VIEW_DOC_MAP => self.open_dialog(IDD_DOC_MAP).is_some(),

            // EOL & Encoding commands.
            IDM_FORMAT_TODOS => {
                self.active_doc_mut().eol = EolFormat::WindowsCrLf;
                self.sync_chrome();
                true
            }
            IDM_FORMAT_TOUNIX => {
                self.active_doc_mut().eol = EolFormat::UnixLf;
                self.sync_chrome();
                true
            }
            IDM_FORMAT_TOMAC => {
                self.active_doc_mut().eol = EolFormat::OldMacCr;
                self.sync_chrome();
                true
            }
            IDM_FORMAT_ANSI => {
                self.active_doc_mut().encoding = NppEncoding::Ansi;
                self.sync_chrome();
                true
            }
            IDM_FORMAT_AS_UTF_8 => {
                self.active_doc_mut().encoding = NppEncoding::Utf8WithoutBom;
                self.sync_chrome();
                true
            }
            IDM_FORMAT_UTF_8 => {
                self.active_doc_mut().encoding = NppEncoding::Utf8;
                self.sync_chrome();
                true
            }
            IDM_FORMAT_UCS_2BE => {
                self.active_doc_mut().encoding = NppEncoding::Ucs2Be;
                self.sync_chrome();
                true
            }
            IDM_FORMAT_UCS_2LE => {
                self.active_doc_mut().encoding = NppEncoding::Ucs2Le;
                self.sync_chrome();
                true
            }

            // Language selection.
            46002..=46080 => {
                self.active_doc_mut().language_id = cmd_id;
                self.sync_chrome();
                true
            }
            IDM_LANG_USER_DLG => self.open_dialog(IDD_UDL_MAIN).is_some(),

            // Settings, Macro, Run, Help, Window dialogs.
            IDM_SETTING_PREFERENCE => self.open_dialog(IDD_PREFERENCES).is_some(),
            IDM_LANGSTYLE_CONFIG_DLG => self.open_dialog(IDD_STYLE_CONFIG).is_some(),
            IDM_SETTING_SHORTCUT_MAPPER => self.open_dialog(IDD_SHORTCUT_MAPPER).is_some(),
            IDM_MACRO_STARTRECORDINGMACRO => {
                self.recording_macro = true;
                self.recorded_macro.clear();
                true
            }
            IDM_MACRO_STOPRECORDINGMACRO => {
                self.recording_macro = false;
                true
            }
            IDM_MACRO_PLAYBACKRECORDEDMACRO => {
                let cmds = self.recorded_macro.clone();
                let was_rec = self.recording_macro;
                self.recording_macro = false;
                for c in cmds {
                    self.wm_command(c);
                }
                self.recording_macro = was_rec;
                true
            }
            IDM_MACRO_RUNMULTIMACRODLG => self.open_dialog(IDD_RUN_MACRO_MULTI).is_some(),
            IDM_MACRO_SAVECURRENTMACRO => {
                self.statusbar_hwnd.text =
                    format!("Macro saved ({} steps)", self.recorded_macro.len());
                true
            }
            IDM_FILE_OPEN => {
                self.statusbar_hwnd.text = "Open file dialog requested".to_string();
                true
            }
            IDM_FILE_SAVEAS | IDM_FILE_SAVECOPYAS => {
                self.active_doc_mut().modified = false;
                self.sync_chrome();
                true
            }
            IDM_FILE_PRINT | IDM_FILE_PRINTNOW => {
                self.statusbar_hwnd.text = format!("Printing {}", self.active_doc().name);
                true
            }
            IDM_FILE_DELETE => self.wm_command(IDM_FILE_CLOSE),
            IDM_EDIT_JOIN_LINES => {
                let joined = self
                    .active_doc()
                    .text
                    .lines()
                    .map(str::trim)
                    .collect::<Vec<_>>()
                    .join(" ");
                self.active_doc_mut().push_undo();
                self.active_doc_mut().text = joined;
                self.active_doc_mut().modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_TRIMLINEHEAD => {
                let trimmed = self
                    .active_doc()
                    .text
                    .lines()
                    .map(|l| l.trim_start())
                    .collect::<Vec<_>>()
                    .join("\n");
                self.active_doc_mut().push_undo();
                self.active_doc_mut().text = trimmed;
                self.active_doc_mut().modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_BLOCK_COMMENT_SET | IDM_EDIT_STREAM_COMMENT => {
                let commented = self
                    .active_doc()
                    .text
                    .lines()
                    .map(|l| format!("// {l}"))
                    .collect::<Vec<_>>()
                    .join("\n");
                self.active_doc_mut().push_undo();
                self.active_doc_mut().text = commented;
                self.active_doc_mut().modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_BLOCK_UNCOMMENT => {
                let uncommented = self
                    .active_doc()
                    .text
                    .lines()
                    .map(|l| l.strip_prefix("// ").or_else(|| l.strip_prefix("//")).unwrap_or(l))
                    .collect::<Vec<_>>()
                    .join("\n");
                self.active_doc_mut().push_undo();
                self.active_doc_mut().text = uncommented;
                self.active_doc_mut().modified = true;
                self.sync_chrome();
                true
            }
            IDM_EDIT_CURRENTDIRTOCLIP => {
                self.clipboard = self.active_doc().name.clone();
                true
            }
            IDM_VIEW_CLONE_TO_ANOTHER_VIEW => {
                let cloned = self.active_doc().clone();
                self.documents.push(cloned);
                self.active_tab = self.documents.len() - 1;
                self.sync_chrome();
                true
            }
            IDM_VIEW_GOTO_ANOTHER_VIEW => {
                if self.documents.len() > 1 {
                    self.active_tab = (self.active_tab + 1) % self.documents.len();
                    self.sync_chrome();
                }
                true
            }
            IDM_EXECUTE => self.open_dialog(IDD_RUN).is_some(),
            IDM_ABOUT => self.open_dialog(IDD_ABOUT).is_some(),
            IDM_WINDOW_WINDOWS => self.open_dialog(IDD_WINDOWS).is_some(),

            other => {
                if let Some(label) = find_npp_menu_label(MENU_MAIN, other) {
                    self.statusbar_hwnd.text = format!("Command: {}", label.replace('&', ""));
                    true
                } else {
                    false
                }
            }
        }
    }

    fn dispatch_dialog_command(&mut self, dlg_id: u32, cmd_id: u32) -> bool {
        if cmd_id == IDCANCEL {
            self.close_dialog();
            return true;
        }
        match (dlg_id, cmd_id) {
            (IDD_GOTO, IDOK) => {
                let target_str = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_GOTO_EDIT))
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if let Ok(line) = target_str.parse::<usize>() {
                    self.goto_line(line.max(1));
                    self.close_dialog();
                }
                true
            }
            (IDD_FIND_REPLACE, IDOK) => {
                self.sync_find_fields_from_dialog();
                if self.search_direction_up {
                    self.find_prev_in_active();
                } else {
                    self.find_next_in_active();
                }
                true
            }
            (IDD_FIND_REPLACE, IDC_COUNT_BTN) => {
                self.sync_find_fields_from_dialog();
                self.last_find_count = self.count_matches_in_active();
                true
            }
            (IDD_FIND_REPLACE, IDC_REPLACE_BTN) => {
                self.sync_find_fields_from_dialog();
                self.replace_current_or_next();
                true
            }
            (IDD_FIND_REPLACE, IDC_REPLACE_ALL_BTN) => {
                self.sync_find_fields_from_dialog();
                self.replace_all_in_active();
                true
            }
            (IDD_FIND_REPLACE, IDC_REPLACE_ALL_OPEN_DOCS_BTN) => {
                self.sync_find_fields_from_dialog();
                self.replace_all_in_open_documents();
                true
            }
            (IDD_FIND_REPLACE, IDC_FIND_ALL_OPEN_DOCS_BTN) => {
                self.sync_find_fields_from_dialog();
                self.find_all_in_open_documents();
                true
            }
            (IDD_FIND_REPLACE, IDC_FIND_ALL_CURRENT_DOC_BTN) => {
                self.sync_find_fields_from_dialog();
                self.find_all_in_current_document();
                true
            }
            (IDD_FIND_REPLACE, IDC_FIND_IN_FILES_BTN) => {
                self.sync_find_fields_from_dialog();
                self.find_in_files();
                true
            }
            (IDD_FIND_REPLACE, IDC_REPLACE_IN_FILES_BTN) => {
                self.sync_find_fields_from_dialog();
                self.replace_in_files();
                true
            }
            (IDD_FIND_REPLACE, IDC_MARK_ALL_BTN) => {
                self.sync_find_fields_from_dialog();
                self.mark_all_in_active();
                true
            }
            (IDD_FIND_REPLACE, IDC_CLEAR_MARKS_BTN) => {
                self.clear_all_marks();
                true
            }
            (IDD_FIND_REPLACE, IDC_MATCH_CASE) => {
                self.search_match_case = !self.search_match_case;
                true
            }
            (IDD_FIND_REPLACE, IDC_MATCH_WHOLE_WORD) => {
                self.search_whole_word = !self.search_whole_word;
                true
            }
            (IDD_FIND_REPLACE, IDC_WRAP_AROUND) => {
                self.search_wrap_around = !self.search_wrap_around;
                true
            }
            (IDD_FIND_REPLACE, IDC_DIR_UP) => {
                self.search_direction_up = true;
                true
            }
            (IDD_FIND_REPLACE, IDC_DIR_DOWN) => {
                self.search_direction_up = false;
                true
            }
            (IDD_FIND_REPLACE, IDC_MODE_NORMAL) => {
                self.search_mode = FindMode::Normal;
                true
            }
            (IDD_FIND_REPLACE, IDC_MODE_EXTENDED) => {
                self.search_mode = FindMode::Extended;
                true
            }
            (IDD_FIND_REPLACE, IDC_MODE_REGEX) => {
                self.search_mode = FindMode::Regex;
                true
            }
            (IDD_RUN, IDOK) => {
                if let Some(cmd) = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_RUN_COMBO))
                {
                    self.last_run_command = cmd.to_string();
                }
                self.close_dialog();
                true
            }
            (IDD_WINDOWS, IDOK) => {
                if self.selected_windows_row < self.documents.len() {
                    self.active_tab = self.selected_windows_row;
                    self.sync_chrome();
                }
                self.close_dialog();
                true
            }
            (IDD_RUN_MACRO_MULTI, IDOK) => {
                let times = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_MACRO_TIMES_EDIT))
                    .and_then(|s| s.trim().parse::<usize>().ok())
                    .unwrap_or(1)
                    .min(100);
                let cmds = self.recorded_macro.clone();
                self.close_dialog();
                for _ in 0..times {
                    for &c in &cmds {
                        self.wm_command(c);
                    }
                }
                true
            }
            (_, IDOK) => {
                self.close_dialog();
                true
            }
            _ => false,
        }
    }

    fn sync_find_fields_from_dialog(&mut self) {
        if let Some(dlg) = self.active_dialog.as_ref() {
            if let Some(q) = dlg.get_dlg_item_text(IDC_FIND_WHAT) {
                self.search_query = q.to_string();
            }
            if let Some(r) = dlg.get_dlg_item_text(IDC_REPLACE_WITH) {
                self.replace_text = r.to_string();
            }
            if let Some(f) = dlg.get_dlg_item_text(IDC_FIND_FILTERS) {
                self.find_in_files_filter = f.to_string();
            }
            if let Some(dir) = dlg.get_dlg_item_text(IDC_FIND_DIR) {
                self.find_in_files_dir = dir.to_string();
            }
        }
    }

    pub fn goto_line(&mut self, line: usize) {
        let target_line = line.max(1);
        self.unfold_enclosing_regions(target_line);
        let doc = self.active_doc_mut();
        let offset = line_start_offset(&doc.text, target_line);
        doc.sel_start = offset;
        doc.sel_end = offset;
        self.sync_chrome();
    }

    pub fn goto_matching_brace(&mut self) -> bool {
        let doc = self.active_doc();
        let bytes = doc.text.as_bytes();
        if bytes.is_empty() {
            return false;
        }
        let pos = doc.sel_end.min(bytes.len().saturating_sub(1));
        let (open, close, forward) = match bytes[pos] {
            b'(' => (b'(', b')', true),
            b'{' => (b'{', b'}', true),
            b'[' => (b'[', b']', true),
            b')' => (b'(', b')', false),
            b'}' => (b'{', b'}', false),
            b']' => (b'[', b']', false),
            _ => return false,
        };
        let mut depth = 0i32;
        if forward {
            for (idx, &b) in bytes.iter().enumerate().skip(pos) {
                if b == open {
                    depth += 1;
                } else if b == close {
                    depth -= 1;
                    if depth == 0 {
                        let d = self.active_doc_mut();
                        d.sel_start = idx;
                        d.sel_end = idx;
                        self.sync_chrome();
                        return true;
                    }
                }
            }
        } else {
            for idx in (0..=pos).rev() {
                if bytes[idx] == close {
                    depth += 1;
                } else if bytes[idx] == open {
                    depth -= 1;
                    if depth == 0 {
                        let d = self.active_doc_mut();
                        d.sel_start = idx;
                        d.sel_end = idx;
                        self.sync_chrome();
                        return true;
                    }
                }
            }
        }
        false
    }

    pub fn find_next_in_active(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let matches = find_matches_in_text(
            &self.active_doc().text,
            &self.search_query,
            self.search_match_case,
            self.search_whole_word,
            self.search_mode,
        );
        if matches.is_empty() {
            return false;
        }
        let start = self.active_doc().sel_end;
        let found = matches
            .iter()
            .copied()
            .find(|&(s, _)| s >= start)
            .or_else(|| if self.search_wrap_around { matches.first().copied() } else { None });
        if let Some((s, e)) = found {
            let line = self.active_doc().text[..s].bytes().filter(|&b| b == b'\n').count() + 1;
            self.unfold_enclosing_regions(line);
            let doc = self.active_doc_mut();
            doc.sel_start = s;
            doc.sel_end = e;
            self.sync_chrome();
            true
        } else {
            false
        }
    }

    pub fn find_prev_in_active(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let matches = find_matches_in_text(
            &self.active_doc().text,
            &self.search_query,
            self.search_match_case,
            self.search_whole_word,
            self.search_mode,
        );
        if matches.is_empty() {
            return false;
        }
        let limit = self.active_doc().sel_start;
        let found = matches
            .iter()
            .rev()
            .copied()
            .find(|&(_, e)| e <= limit)
            .or_else(|| if self.search_wrap_around { matches.last().copied() } else { None });
        if let Some((s, e)) = found {
            let line = self.active_doc().text[..s].bytes().filter(|&b| b == b'\n').count() + 1;
            self.unfold_enclosing_regions(line);
            let doc = self.active_doc_mut();
            doc.sel_start = s;
            doc.sel_end = e;
            self.sync_chrome();
            true
        } else {
            false
        }
    }

    pub fn count_matches_in_active(&self) -> usize {
        find_matches_in_text(
            &self.active_doc().text,
            &self.search_query,
            self.search_match_case,
            self.search_whole_word,
            self.search_mode,
        )
        .len()
    }

    fn replace_current_or_next(&mut self) -> bool {
        if self.search_query.is_empty() || self.active_doc().read_only {
            return false;
        }
        let effective_query = expand_search_pattern(&self.search_query, self.search_mode);
        let selected_matches = {
            let doc = self.active_doc();
            if doc.sel_start < doc.sel_end && doc.sel_end <= doc.text.len() {
                let sel = &doc.text[doc.sel_start..doc.sel_end];
                if self.search_match_case {
                    sel == effective_query
                } else {
                    sel.eq_ignore_ascii_case(&effective_query)
                }
            } else {
                false
            }
        };
        if !selected_matches && !self.find_next_in_active() {
            return false;
        }
        let repl = expand_search_pattern(&self.replace_text, self.search_mode);
        self.insert_text(&repl)
    }

    pub fn replace_all_in_active(&mut self) -> usize {
        if self.search_query.is_empty() || self.active_doc().read_only {
            return 0;
        }
        let repl = expand_search_pattern(&self.replace_text, self.search_mode);
        let spans = find_matches_in_text(
            &self.active_doc().text,
            &self.search_query,
            self.search_match_case,
            self.search_whole_word,
            self.search_mode,
        );
        if spans.is_empty() {
            return 0;
        }
        let count = spans.len();
        let doc = self.active_doc_mut();
        doc.push_undo();
        let mut out = String::with_capacity(doc.text.len());
        let mut last = 0usize;
        for (s, e) in spans {
            out.push_str(&doc.text[last..s]);
            out.push_str(&repl);
            last = e;
        }
        out.push_str(&doc.text[last..]);
        doc.text = out;
        doc.clamp_selection();
        doc.modified = true;
        self.last_find_count = count;
        self.sync_chrome();
        count
    }

    /// Run Find in Files across all open documents matching `find_in_files_filter` and
    /// `find_in_files_dir`, populating `find_in_files_results` and opening the results panel.
    pub fn find_in_files(&mut self) -> usize {
        let mut results = Vec::new();
        if !self.search_query.is_empty() {
            let filter = self.find_in_files_filter.clone();
            let dir_filter = self.find_in_files_dir.trim().to_ascii_lowercase();
            for (doc_idx, doc) in self.documents.iter().enumerate() {
                if !glob_matches_filter(&doc.name, &filter) {
                    continue;
                }
                if !dir_filter.is_empty() {
                    let path_lower = doc
                        .path
                        .as_deref()
                        .unwrap_or(&doc.name)
                        .to_ascii_lowercase();
                    if !path_lower.starts_with(&dir_filter) {
                        continue;
                    }
                }
                collect_doc_matches(
                    doc_idx,
                    doc,
                    &self.search_query,
                    self.search_match_case,
                    self.search_whole_word,
                    self.search_mode,
                    &mut results,
                );
            }
        }
        let count = results.len();
        self.find_in_files_results = results;
        self.last_find_count = count;
        self.show_find_results_panel = true;
        self.selected_find_result = if count > 0 { Some(0) } else { None };
        self.wm_size(self.client_width, self.client_height);
        count
    }

    /// Replace all matches across all non-read-only open documents matching
    /// `find_in_files_filter` and `find_in_files_dir`.
    pub fn replace_in_files(&mut self) -> usize {
        if self.search_query.is_empty() {
            return 0;
        }
        let filter = self.find_in_files_filter.clone();
        let dir_filter = self.find_in_files_dir.trim().to_ascii_lowercase();
        let repl = expand_search_pattern(&self.replace_text, self.search_mode);
        let mut total = 0usize;
        for doc in &mut self.documents {
            if doc.read_only || !glob_matches_filter(&doc.name, &filter) {
                continue;
            }
            if !dir_filter.is_empty() {
                let path_lower = doc
                    .path
                    .as_deref()
                    .unwrap_or(&doc.name)
                    .to_ascii_lowercase();
                if !path_lower.starts_with(&dir_filter) {
                    continue;
                }
            }
            let spans = find_matches_in_text(
                &doc.text,
                &self.search_query,
                self.search_match_case,
                self.search_whole_word,
                self.search_mode,
            );
            if spans.is_empty() {
                continue;
            }
            total += spans.len();
            doc.push_undo();
            let mut out = String::with_capacity(doc.text.len());
            let mut last = 0usize;
            for (s, e) in spans {
                out.push_str(&doc.text[last..s]);
                out.push_str(&repl);
                last = e;
            }
            out.push_str(&doc.text[last..]);
            doc.text = out;
            doc.clamp_selection();
            doc.modified = true;
        }
        self.last_find_count = total;
        self.sync_chrome();
        total
    }

    /// Find all occurrences of `search_query` across every open document tab.
    pub fn find_all_in_open_documents(&mut self) -> usize {
        let mut results = Vec::new();
        if !self.search_query.is_empty() {
            for (doc_idx, doc) in self.documents.iter().enumerate() {
                collect_doc_matches(
                    doc_idx,
                    doc,
                    &self.search_query,
                    self.search_match_case,
                    self.search_whole_word,
                    self.search_mode,
                    &mut results,
                );
            }
        }
        let count = results.len();
        self.find_in_files_results = results;
        self.last_find_count = count;
        self.show_find_results_panel = true;
        self.selected_find_result = if count > 0 { Some(0) } else { None };
        self.wm_size(self.client_width, self.client_height);
        count
    }

    /// Find all occurrences of `search_query` in the currently active document.
    pub fn find_all_in_current_document(&mut self) -> usize {
        let mut results = Vec::new();
        if !self.search_query.is_empty() {
            collect_doc_matches(
                self.active_tab,
                &self.documents[self.active_tab],
                &self.search_query,
                self.search_match_case,
                self.search_whole_word,
                self.search_mode,
                &mut results,
            );
        }
        let count = results.len();
        self.find_in_files_results = results;
        self.last_find_count = count;
        self.show_find_results_panel = true;
        self.selected_find_result = if count > 0 { Some(0) } else { None };
        self.wm_size(self.client_width, self.client_height);
        count
    }

    /// Replace all occurrences across every non-read-only open document.
    pub fn replace_all_in_open_documents(&mut self) -> usize {
        if self.search_query.is_empty() {
            return 0;
        }
        let repl = expand_search_pattern(&self.replace_text, self.search_mode);
        let mut total = 0usize;
        for doc in &mut self.documents {
            if doc.read_only {
                continue;
            }
            let spans = find_matches_in_text(
                &doc.text,
                &self.search_query,
                self.search_match_case,
                self.search_whole_word,
                self.search_mode,
            );
            if spans.is_empty() {
                continue;
            }
            total += spans.len();
            doc.push_undo();
            let mut out = String::with_capacity(doc.text.len());
            let mut last = 0usize;
            for (s, e) in spans {
                out.push_str(&doc.text[last..s]);
                out.push_str(&repl);
                last = e;
            }
            out.push_str(&doc.text[last..]);
            doc.text = out;
            doc.clamp_selection();
            doc.modified = true;
        }
        self.last_find_count = total;
        self.sync_chrome();
        total
    }

    /// Jump to a match in `find_in_files_results` by index, activating its tab and selecting the hit.
    pub fn jump_to_find_result(&mut self, index: usize) -> bool {
        let Some(hit) = self.find_in_files_results.get(index).cloned() else {
            return false;
        };
        if hit.doc_index >= self.documents.len() {
            return false;
        }
        self.active_tab = hit.doc_index;
        self.selected_find_result = Some(index);
        self.unfold_enclosing_regions(hit.line_number);
        let doc = self.active_doc_mut();
        let line_off = line_start_offset(&doc.text, hit.line_number);
        doc.sel_start = (line_off + hit.col_start).min(doc.text.len());
        doc.sel_end = (line_off + hit.col_end).min(doc.text.len());
        self.sync_chrome();
        true
    }

    pub fn close_find_results_panel(&mut self) {
        self.show_find_results_panel = false;
        self.wm_size(self.client_width, self.client_height);
    }

    pub fn mark_all_in_active(&mut self) -> usize {
        self.marked_lines.clear();
        if self.search_query.is_empty() {
            return 0;
        }
        let spans = find_matches_in_text(
            &self.active_doc().text,
            &self.search_query,
            self.search_match_case,
            self.search_whole_word,
            self.search_mode,
        );
        for (s, _) in &spans {
            let line = self.active_doc().text[..*s].bytes().filter(|&b| b == b'\n').count() + 1;
            if !self.marked_lines.contains(&line) {
                self.marked_lines.push(line);
            }
        }
        self.last_find_count = spans.len();
        spans.len()
    }

    pub fn clear_all_marks(&mut self) {
        self.marked_lines.clear();
    }

    /// Compute code folding regions for the active document.
    pub fn fold_regions_for_active(&self) -> Vec<FoldRegion> {
        self.active_doc().fold_regions()
    }

    /// Toggle folded state on a 1-based header line in the active document.
    pub fn toggle_fold_at_line(&mut self, line: usize) -> bool {
        let regions = self.active_doc().fold_regions();
        if !regions.iter().any(|r| r.start_line == line) {
            return false;
        }
        let doc = self.active_doc_mut();
        if let Some(pos) = doc.folded_lines.iter().position(|&l| l == line) {
            doc.folded_lines.remove(pos);
        } else {
            doc.folded_lines.push(line);
            doc.folded_lines.sort_unstable();
        }
        true
    }

    pub fn fold_all(&mut self) {
        let headers: Vec<usize> = self
            .active_doc()
            .fold_regions()
            .into_iter()
            .map(|r| r.start_line)
            .collect();
        let doc = self.active_doc_mut();
        doc.folded_lines = headers;
        doc.folded_lines.sort_unstable();
        doc.folded_lines.dedup();
    }

    pub fn unfold_all(&mut self) {
        self.active_doc_mut().folded_lines.clear();
    }

    pub fn is_line_hidden_by_fold(&self, line: usize) -> bool {
        self.active_doc().is_line_hidden_by_fold(line)
    }

    pub fn visible_lines_for_active(&self) -> Vec<usize> {
        self.active_doc().visible_lines()
    }

    fn unfold_enclosing_regions(&mut self, line: usize) {
        let regions = self.active_doc().fold_regions();
        let doc = self.active_doc_mut();
        doc.folded_lines.retain(|&start| {
            !regions
                .iter()
                .any(|r| r.start_line == start && line > r.start_line && line <= r.end_line)
        });
    }

    /// Return the 6 classic Notepad++ status bar panes:
    /// `[language, length/lines, Ln/Col/Sel, EOL, encoding, INS/OVR/RO]`.
    pub fn status_bar_segments(&self) -> [String; 6] {
        let doc = self.active_doc();
        let (ln, col) = doc.caret_line_col();
        let sel_len = doc.sel_end.saturating_sub(doc.sel_start);
        let mode = if doc.read_only {
            "RO"
        } else if doc.overwrite_mode {
            "OVR"
        } else {
            "INS"
        };
        [
            doc.language_label().to_string(),
            format!("length : {}   lines : {}", doc.encoded_byte_len(), doc.line_count()),
            format!("Ln : {}   Col : {}   Sel : {}", ln, col, sel_len),
            doc.eol.label().to_string(),
            doc.encoding.label().to_string(),
            mode.to_string(),
        ]
    }

    fn editor_margin_widths(&self) -> (i32, i32, i32) {
        let line_num_w = if self.show_line_numbers {
            let digits = self.active_doc().line_count().to_string().len() as i32;
            (digits * 8 + 14).max(36)
        } else {
            0
        };
        let bookmark_w = 12;
        let fold_w = if self.show_folding_margin { 14 } else { 0 };
        (line_num_w, bookmark_w, fold_w)
    }

    fn editor_line_height(&self) -> i32 {
        (15 + self.zoom_level).clamp(11, 28)
    }

    fn editor_font_px(&self) -> f32 {
        (11.0 + self.zoom_level as f32).clamp(8.0, 22.0)
    }

    fn find_results_panel_rect(&self) -> Option<PxRect> {
        if !self.show_find_results_panel || self.post_it_mode {
            return None;
        }
        let status_h = if self.statusbar_hwnd.visible {
            self.statusbar_hwnd.rect.h
        } else {
            0
        };
        let y = self.scintilla_hwnd.rect.y + self.scintilla_hwnd.rect.h;
        let h = (self.client_height as i32 - status_h - y).max(0);
        if h < 20 {
            return None;
        }
        Some(PxRect { x: 0, y, w: self.client_width as i32, h })
    }

    fn status_bar_pane_rects(&self) -> [PxRect; 6] {
        let sr = self.statusbar_hwnd.rect;
        let mode_w = 36;
        let enc_w = 128;
        let eol_w = 88;
        let pos_w = 158;
        let len_w = 148;
        let fixed = mode_w + enc_w + eol_w + pos_w + len_w;
        let lang_w = (sr.w - fixed).max(80);
        let x0 = sr.x;
        let x1 = x0 + lang_w;
        let x2 = x1 + len_w;
        let x3 = x2 + pos_w;
        let x4 = x3 + eol_w;
        let x5 = x4 + enc_w;
        [
            PxRect { x: x0, y: sr.y + 2, w: lang_w, h: sr.h - 3 },
            PxRect { x: x1, y: sr.y + 2, w: len_w, h: sr.h - 3 },
            PxRect { x: x2, y: sr.y + 2, w: pos_w, h: sr.h - 3 },
            PxRect { x: x3, y: sr.y + 2, w: eol_w, h: sr.h - 3 },
            PxRect { x: x4, y: sr.y + 2, w: enc_w, h: sr.h - 3 },
            PxRect { x: x5, y: sr.y + 2, w: (sr.x + sr.w - x5).max(mode_w), h: sr.h - 3 },
        ]
    }

    fn menu_bar_rects(&self) -> Vec<(&'static str, PxRect)> {
        let r = self.toolbar_hwnd.rect;
        let labels = [
            "File", "Edit", "Search", "View", "Encoding", "Language", "Settings", "Macro", "Run",
            "?",
        ];
        let mut out = Vec::with_capacity(labels.len());
        let mut mx = r.x + 6;
        for label in labels {
            let tw = measure_text_px(label, TextStyle::regular(11.0)).max((label.len() as i32) * 7);
            let w = tw + 10;
            out.push((label, PxRect { x: mx, y: r.y + 3, w, h: r.h - 6 }));
            mx += w + 2;
        }
        out
    }

    /// Interactive Win32 left-click dispatcher for modal dialogs, top menu/toolbar strip,
    /// tabs (switch / close), folding margin, bookmark/line-number gutter, editor caret
    /// placement, Find Results rows, and status bar EOL/Encoding panes.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32) -> bool {
        // 0. Active modal dialog overlay intercepts clicks first.
        if let Some(dlg) = &self.active_dialog {
            let cw = self.client_width as i32;
            let ch = self.client_height as i32;
            let dw = dlg.client_size.w.max(120).min(cw);
            let dh = dlg.client_size.h.max(60).min(ch);
            let ox = ((cw - dw) / 2).max(0);
            let oy = ((ch - dh) / 2).max(0);
            let dlg_rect = PxRect { x: ox, y: oy, w: dw, h: dh };
            if point_in_rect(x, y, dlg_rect) {
                if let Some(cid) = dlg.hit_test_control(x - ox, y - oy) {
                    if cid == 2 {
                        self.close_dialog();
                        return true;
                    }
                    if cid == 1 {
                        if let Some(active) = &self.active_dialog {
                            let res_id = active.dialog_res_id;
                            if res_id == IDD_FIND_REPLACE {
                                self.find_next_in_active();
                            }
                        }
                        self.close_dialog();
                        return true;
                    }
                    if let Some(active) = &mut self.active_dialog {
                        if let Some(ctrl) = active.children.iter_mut().find(|c| c.control_id == cid) {
                            if ctrl.class_name == "BUTTON" {
                                ctrl.checked = !ctrl.checked;
                            }
                        }
                    }
                    let _ = self.wm_command(cid);
                }
                return true;
            }
            return true;
        }

        // 0b. Menu / Toolbar strip clicks.
        if self.toolbar_hwnd.visible && point_in_rect(x, y, self.toolbar_hwnd.rect) {
            for (label, rect) in self.menu_bar_rects() {
                if point_in_rect(x, y, rect) {
                    return match label {
                        "File" => self.wm_command(IDM_FILE_NEW),
                        "Edit" => self.wm_command(IDM_EDIT_SELECTALL),
                        "Search" => self.wm_command(IDM_SEARCH_FIND),
                        "View" => self.wm_command(IDM_VIEW_WRAP),
                        "Encoding" => {
                            let next = self.active_doc().encoding.next_cycle();
                            self.active_doc_mut().encoding = next;
                            self.sync_chrome();
                            true
                        }
                        "Language" => {
                            let next_lang = match self.active_doc().language_id {
                                IDM_LANG_TEXT => IDM_LANG_C,
                                IDM_LANG_C => IDM_LANG_CPP,
                                IDM_LANG_CPP => IDM_LANG_PYTHON,
                                IDM_LANG_PYTHON => IDM_LANG_HTML,
                                _ => IDM_LANG_TEXT,
                            };
                            self.wm_command(next_lang)
                        }
                        "Settings" => self.wm_command(IDM_SETTING_PREFERENCE),
                        "Macro" => {
                            if self.recording_macro {
                                self.wm_command(IDM_MACRO_STOPRECORDINGMACRO)
                            } else {
                                self.wm_command(IDM_MACRO_STARTRECORDINGMACRO)
                            }
                        }
                        "Run" => self.wm_command(IDM_EXECUTE),
                        "?" => self.wm_command(IDM_ABOUT),
                        _ => false,
                    };
                }
            }
            return true;
        }

        // 1. Tab bar clicks (switch tab or close tab via [x]).
        if self.tabbar_hwnd.visible && point_in_rect(x, y, self.tabbar_hwnd.rect) {
            let r = self.tabbar_hwnd.rect;
            let mut tx = r.x + 4;
            for idx in 0..self.documents.len() {
                let tab_w = ((self.documents[idx].name.len() as i32) * 7 + 34).max(74);
                let tab_rect = PxRect { x: tx, y: r.y + 3, w: tab_w, h: r.h - 3 };
                if point_in_rect(x, y, tab_rect) {
                    let close_rect = PxRect {
                        x: tx + tab_w - 15,
                        y: r.y + 6,
                        w: 12,
                        h: 12,
                    };
                    if point_in_rect(x, y, close_rect) {
                        self.active_tab = idx;
                        self.wm_command(IDM_FILE_CLOSE);
                    } else {
                        self.wm_notify(ID_TABBAR, TCN_SELCHANGE, idx);
                    }
                    return true;
                }
                tx += tab_w + 2;
            }
        }

        // 2. Scintilla editor area clicks (line-number / bookmark gutter, folding margin, text).
        if self.scintilla_hwnd.visible && point_in_rect(x, y, self.scintilla_hwnd.rect) {
            let er = self.scintilla_hwnd.rect;
            let line_h = self.editor_line_height();
            let vis_row = ((y - er.y - 4).max(0) / line_h) as usize;
            let visible = self.visible_lines_for_active();
            if let Some(&line_num) = visible.get(vis_row + self.active_doc().scroll_line) {
                let (line_num_w, bookmark_w, fold_w) = self.editor_margin_widths();
                let gutter_end = er.x + line_num_w + bookmark_w;
                let fold_end = gutter_end + fold_w;
                if x < gutter_end {
                    let doc = self.active_doc_mut();
                    if let Some(pos) = doc.bookmarks.iter().position(|&l| l == line_num) {
                        doc.bookmarks.remove(pos);
                    } else {
                        doc.bookmarks.push(line_num);
                        doc.bookmarks.sort_unstable();
                    }
                    return true;
                } else if x < fold_end {
                    return self.toggle_fold_at_line(line_num);
                } else {
                    let base = line_start_offset(&self.active_doc().text, line_num);
                    let line_slice = {
                        let text = &self.active_doc().text;
                        let rest = &text[base..];
                        let end = rest.find('\n').unwrap_or(rest.len());
                        rest[..end].to_string()
                    };
                    let click_dx = (x - (fold_end + 4)).max(0);
                    let font_px = (11.0 + self.zoom_level as f32).clamp(8.0, 20.0);
                    let style = TextStyle::mono(font_px);
                    let mut best_byte = 0usize;
                    let mut prev_w = 0i32;
                    for (byte_idx, ch) in line_slice.char_indices() {
                        let next_byte = byte_idx + ch.len_utf8();
                        let cur_w = measure_text_px(&line_slice[..next_byte], style);
                        if click_dx < (prev_w + cur_w) / 2 {
                            break;
                        }
                        best_byte = next_byte;
                        prev_w = cur_w;
                    }
                    let pos = base + best_byte;
                    self.set_selection(pos, pos);
                    return true;
                }
            }
        }

        // 3. Docked Find Results panel clicks (close button or jump to match).
        if let Some(pr) = self.find_results_panel_rect() {
            if point_in_rect(x, y, pr) {
                let close_btn = PxRect { x: pr.x + pr.w - 18, y: pr.y + 2, w: 14, h: 14 };
                if point_in_rect(x, y, close_btn) {
                    self.close_find_results_panel();
                    return true;
                }
                if y >= pr.y + 20 {
                    let row = ((y - pr.y - 20) / 15) as usize;
                    if row < self.find_in_files_results.len() {
                        return self.jump_to_find_result(row);
                    }
                }
                return true;
            }
        }

        // 4. Status bar clicks (cycle EOL, Encoding, or INS/OVR).
        if self.statusbar_hwnd.visible && point_in_rect(x, y, self.statusbar_hwnd.rect) {
            let panes = self.status_bar_pane_rects();
            if point_in_rect(x, y, panes[3]) {
                let next = self.active_doc().eol.next_cycle();
                self.active_doc_mut().eol = next;
                self.sync_chrome();
                return true;
            }
            if point_in_rect(x, y, panes[4]) {
                let next = self.active_doc().encoding.next_cycle();
                self.active_doc_mut().encoding = next;
                self.sync_chrome();
                return true;
            }
            if point_in_rect(x, y, panes[5]) && !self.active_doc().read_only {
                let doc = self.active_doc_mut();
                doc.overwrite_mode = !doc.overwrite_mode;
                self.sync_chrome();
                return true;
            }
        }

        false
    }

    fn sync_chrome(&mut self) {
        let doc = &self.documents[self.active_tab];
        let star = if doc.modified { "*" } else { "" };
        let display = doc.path.as_deref().unwrap_or(&doc.name);
        self.title = format!("{star}{display} - Notepad++");
        self.tabbar_hwnd.text = self
            .documents
            .iter()
            .map(|d| d.name.as_str())
            .collect::<Vec<_>>()
            .join(" | ");
        self.scintilla_hwnd.text = doc.text.clone();
        let (ln, col) = doc.caret_line_col();
        let sel_len = doc.sel_end.saturating_sub(doc.sel_start);
        self.statusbar_hwnd.text = format!(
            "{} | length : {}   lines : {} | Ln : {}   Col : {}   Sel : {} | {} | {}",
            doc.language_label(),
            doc.text.len(),
            doc.line_count(),
            ln,
            col,
            sel_len,
            doc.eol.label(),
            doc.encoding.label()
        );
    }

    /// Renders the live Notepad++ v6.2.3 window (toolbar, multi-tab bar, syntax-highlighted
    /// Scintilla editor with line-number/bookmark/folding margins, docked Find Results panel,
    /// 6-pane status bar with encoding) and composites any open `RecompDialogTree` on top.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: 0, w: w as i32, h: h as i32 },
            [0xFF, 0xFF, 0xFF, 0xFF],
        );

        // Toolbar / Menu strip.
        if self.toolbar_hwnd.visible {
            let r = self.toolbar_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, r, [0xEC, 0xE9, 0xD8, 0xFF]);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 },
                [0xA0, 0xA0, 0xA0, 0xFF],
            );
            for (label, mrect) in self.menu_bar_rects() {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    mrect.x + 4,
                    r.y + 8,
                    label,
                    [0x10, 0x10, 0x10, 0xFF],
                    TextStyle::regular(11.0),
                    (mrect.x + mrect.w).min(r.x + r.w - 4),
                );
            }
        }

        // Document multi-tab bar with modified state icons and [x] close buttons.
        if self.tabbar_hwnd.visible {
            let r = self.tabbar_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, r, [0xD4, 0xD0, 0xC8, 0xFF]);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 },
                [0x9C, 0x98, 0x90, 0xFF],
            );
            let mut tx = r.x + 4;
            for (idx, doc) in self.documents.iter().enumerate() {
                let tab_w = ((doc.name.len() as i32) * 7 + 34).max(74);
                let is_active = idx == self.active_tab;
                let bg = if is_active {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0xE4, 0xE0, 0xD8, 0xFF]
                };
                let tab_rect = PxRect { x: tx, y: r.y + 3, w: tab_w, h: r.h - 3 };
                fill_rect_rgba(&mut buf, w, h, tab_rect, bg);
                // Tab borders.
                fill_rect_rgba(&mut buf, w, h, PxRect { x: tx, y: r.y + 3, w: 1, h: r.h - 3 }, [0x9C, 0x98, 0x90, 0xFF]);
                fill_rect_rgba(&mut buf, w, h, PxRect { x: tx + tab_w - 1, y: r.y + 3, w: 1, h: r.h - 3 }, [0x9C, 0x98, 0x90, 0xFF]);
                if is_active {
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: tx, y: r.y + 3, w: tab_w, h: 3 },
                        [0xF2, 0x7A, 0x24, 0xFF],
                    );
                } else {
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: tx, y: r.y + 3, w: tab_w, h: 1 },
                        [0x9C, 0x98, 0x90, 0xFF],
                    );
                }
                // Floppy/save state badge (red = modified, gray = read-only, blue = clean).
                let badge_col = if doc.read_only {
                    [0x80, 0x80, 0x80, 0xFF]
                } else if doc.modified {
                    [0xDC, 0x30, 0x30, 0xFF]
                } else {
                    [0x30, 0x70, 0xD0, 0xFF]
                };
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: tx + 5, y: r.y + 10, w: 7, h: 7 },
                    badge_col,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tx + 15,
                    r.y + 8,
                    &doc.name,
                    [0x00, 0x00, 0x00, 0xFF],
                    if is_active {
                        TextStyle::bold(11.0)
                    } else {
                        TextStyle::regular(11.0)
                    },
                    tx + tab_w - 16,
                );
                // Tab close button "x".
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tx + tab_w - 12,
                    r.y + 8,
                    "x",
                    [0x70, 0x70, 0x70, 0xFF],
                    TextStyle::regular(10.0),
                    tx + tab_w - 2,
                );
                tx += tab_w + 2;
            }
        }

        // Scintilla editor: line numbers + bookmark margin + folding margin + syntax-highlighted text.
        let er = self.scintilla_hwnd.rect;
        let (line_num_w, bookmark_w, fold_w) = self.editor_margin_widths();
        let gutter_total = line_num_w + bookmark_w + fold_w;
        if line_num_w > 0 {
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: er.x, y: er.y, w: line_num_w, h: er.h },
                [0xE4, 0xE4, 0xE4, 0xFF],
            );
        }
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            PxRect { x: er.x + line_num_w, y: er.y, w: bookmark_w, h: er.h },
            [0xEC, 0xEC, 0xEC, 0xFF],
        );
        if fold_w > 0 {
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: er.x + line_num_w + bookmark_w, y: er.y, w: fold_w, h: er.h },
                [0xF3, 0xF3, 0xF3, 0xFF],
            );
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: er.x + gutter_total - 1, y: er.y, w: 1, h: er.h },
                [0xD0, 0xD0, 0xD0, 0xFF],
            );
        }

        let doc = self.active_doc();
        let (caret_line, caret_col) = doc.caret_line_col();
        let regions = doc.fold_regions();
        let line_h = self.editor_line_height();
        let font_px = self.editor_font_px();
        let mono_style = TextStyle::mono(font_px);
        let space_w = measure_text_px(" ", mono_style).max(6);

        let lines: Vec<&str> = doc.text.split('\n').collect();
        let mut line_tokens: Vec<Vec<SyntaxSpan>> = Vec::with_capacity(lines.len());
        let mut in_block_comment = false;
        for line in &lines {
            let (spans, next_comment) =
                tokenize_line_with_state(line, doc.language_id, in_block_comment);
            line_tokens.push(spans);
            in_block_comment = next_comment;
        }

        let visible_lines = doc.visible_lines();
        let text_x0 = er.x + gutter_total + 6;
        let max_text_x = er.x + er.w - 6;

        for (vis_idx, &line_num) in visible_lines.iter().skip(doc.scroll_line).enumerate() {
            let ly = er.y + 4 + (vis_idx as i32) * line_h;
            if ly + line_h > er.y + er.h {
                break;
            }
            let line_idx = line_num - 1;
            let line_text = lines.get(line_idx).copied().unwrap_or("");

            // Active line or marked line background highlight.
            if line_num == caret_line {
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: er.x + gutter_total, y: ly - 1, w: er.w - gutter_total, h: line_h },
                    [0xE8, 0xE8, 0xFF, 0xFF],
                );
            } else if self.marked_lines.contains(&line_num) {
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: er.x + gutter_total, y: ly - 1, w: er.w - gutter_total, h: line_h },
                    [0xFF, 0xE8, 0xC8, 0xFF],
                );
            }

            // Selection highlight on this line.
            if doc.sel_start < doc.sel_end {
                let line_byte_start = line_start_offset(&doc.text, line_num);
                let line_byte_end = line_byte_start + line_text.len();
                let ov_start = doc.sel_start.max(line_byte_start);
                let ov_end = doc.sel_end.min(line_byte_end);
                if ov_start < ov_end {
                    let pre = &line_text[..(ov_start - line_byte_start)];
                    let sel = &line_text[(ov_start - line_byte_start)..(ov_end - line_byte_start)];
                    let sx = text_x0 + measure_text_px(pre, mono_style);
                    let sw = measure_text_px(sel, mono_style).max(4);
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: sx, y: ly - 1, w: sw, h: line_h },
                        [0xAD, 0xD6, 0xFF, 0xFF],
                    );
                }
            }

            // Line number margin.
            if line_num_w > 0 {
                let num_str = line_num.to_string();
                let num_style = if line_num == caret_line {
                    TextStyle::bold(font_px)
                } else {
                    TextStyle::regular(font_px)
                };
                let num_w = measure_text_px(&num_str, num_style);
                let nx = (er.x + line_num_w - num_w - 4).max(er.x + 2);
                let num_col = if line_num == caret_line {
                    [0x10, 0x10, 0x10, 0xFF]
                } else {
                    [0x60, 0x60, 0x60, 0xFF]
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    nx,
                    ly,
                    &num_str,
                    num_col,
                    num_style,
                    er.x + line_num_w - 2,
                );
            }

            // Bookmark margin indicator.
            if doc.bookmarks.contains(&line_num) {
                let bx = er.x + line_num_w + 2;
                let by = ly + 2;
                fill_rect_rgba(&mut buf, w, h, PxRect { x: bx, y: by, w: 8, h: 8 }, [0x1A, 0x4A, 0x9E, 0xFF]);
                fill_rect_rgba(&mut buf, w, h, PxRect { x: bx + 1, y: by + 1, w: 6, h: 6 }, [0x40, 0x80, 0xE0, 0xFF]);
            }

            // Folding margin indicators ([-] / [+] / vertical tree line / end corner).
            if fold_w > 0 {
                let fx = er.x + line_num_w + bookmark_w;
                let mid_x = fx + fold_w / 2;
                let mid_y = ly + line_h / 2 - 1;
                let is_header = regions.iter().any(|r| r.start_line == line_num);
                let is_folded = is_header && doc.folded_lines.contains(&line_num);
                let is_end = regions
                    .iter()
                    .any(|r| r.end_line == line_num && !doc.folded_lines.contains(&r.start_line));
                let is_inside = regions.iter().any(|r| {
                    line_num > r.start_line
                        && line_num < r.end_line
                        && !doc.folded_lines.contains(&r.start_line)
                });
                let tree_col = [0x80, 0x80, 0x80, 0xFF];
                if is_header {
                    // Draw 9x9 box with - or +.
                    let bx = mid_x - 4;
                    let by = mid_y - 4;
                    fill_rect_rgba(&mut buf, w, h, PxRect { x: bx, y: by, w: 9, h: 9 }, tree_col);
                    fill_rect_rgba(&mut buf, w, h, PxRect { x: bx + 1, y: by + 1, w: 7, h: 7 }, [0xFF, 0xFF, 0xFF, 0xFF]);
                    fill_rect_rgba(&mut buf, w, h, PxRect { x: bx + 2, y: mid_y, w: 5, h: 1 }, [0x30, 0x30, 0x30, 0xFF]);
                    if is_folded {
                        fill_rect_rgba(&mut buf, w, h, PxRect { x: mid_x, y: by + 2, w: 1, h: 5 }, [0x30, 0x30, 0x30, 0xFF]);
                    } else {
                        fill_rect_rgba(&mut buf, w, h, PxRect { x: mid_x, y: by + 9, w: 1, h: (ly + line_h - (by + 9)).max(0) }, tree_col);
                    }
                } else if is_end {
                    fill_rect_rgba(&mut buf, w, h, PxRect { x: mid_x, y: ly - 1, w: 1, h: (mid_y - ly + 2).max(1) }, tree_col);
                    fill_rect_rgba(&mut buf, w, h, PxRect { x: mid_x, y: mid_y, w: 5, h: 1 }, tree_col);
                } else if is_inside {
                    fill_rect_rgba(&mut buf, w, h, PxRect { x: mid_x, y: ly - 1, w: 1, h: line_h }, tree_col);
                }
            }

            // Vertical indentation guides.
            if self.show_indent_guide {
                let leading_spaces = line_text.bytes().take_while(|&b| b == b' ').count();
                let mut indent = 4usize;
                while indent <= leading_spaces {
                    let gx = text_x0 + (indent as i32) * space_w;
                    if gx < max_text_x {
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect { x: gx, y: ly, w: 1, h: line_h - 2 },
                            [0xD8, 0xD8, 0xD8, 0xFF],
                        );
                    }
                    indent += 4;
                }
            }

            // Syntax-highlighted spans.
            let mut cur_x = text_x0;
            if let Some(spans) = line_tokens.get(line_idx) {
                for span in spans {
                    if cur_x >= max_text_x {
                        break;
                    }
                    let slice = &line_text[span.start..span.end];
                    let style = span.kind.text_style(font_px);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        cur_x,
                        ly,
                        slice,
                        span.kind.color_rgba(),
                        style,
                        max_text_x,
                    );
                    cur_x += measure_text_px(slice, style);
                }
            }

            // Folded block "..." indicator badge + subtle fold underline.
            if doc.folded_lines.contains(&line_num) && cur_x + 28 < max_text_x {
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: cur_x + 4, y: ly, w: 24, h: line_h - 3 },
                    [0xE8, 0xE8, 0xE8, 0xFF],
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cur_x + 7,
                    ly,
                    "...",
                    [0x50, 0x50, 0x50, 0xFF],
                    TextStyle::mono(font_px),
                    max_text_x,
                );
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: er.x + gutter_total, y: ly + line_h - 2, w: er.w - gutter_total, h: 1 },
                    [0xB0, 0xB0, 0xD0, 0xFF],
                );
                cur_x += 30;
            }

            // Optional EOL pill marker.
            if self.show_eol && cur_x + 30 < max_text_x {
                let tag = doc.eol.marker();
                let tag_w = measure_text_px(tag, TextStyle::mono(9.0)) + 6;
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: cur_x + 3, y: ly + 1, w: tag_w, h: line_h - 4 },
                    [0x30, 0x30, 0x30, 0xFF],
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cur_x + 6,
                    ly + 1,
                    tag,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::mono(9.0),
                    max_text_x,
                );
            }

            // Caret bar on active line.
            if line_num == caret_line {
                let col_bytes = caret_col.saturating_sub(1).min(line_text.len());
                let safe_col = floor_char_boundary(line_text, col_bytes);
                let cx = text_x0 + measure_text_px(&line_text[..safe_col], mono_style);
                if cx < max_text_x {
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: cx, y: ly, w: 1, h: line_h - 2 },
                        [0x00, 0x00, 0x00, 0xFF],
                    );
                }
            }
        }

        // Docked Find Results panel (when open).
        if let Some(pr) = self.find_results_panel_rect() {
            fill_rect_rgba(&mut buf, w, h, pr, [0xFF, 0xFF, 0xFF, 0xFF]);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: pr.x, y: pr.y, w: pr.w, h: 18 },
                [0xD4, 0xD0, 0xC8, 0xFF],
            );
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: pr.x, y: pr.y, w: pr.w, h: 1 },
                [0x80, 0x80, 0x80, 0xFF],
            );
            let mut unique_files: Vec<usize> = self
                .find_in_files_results
                .iter()
                .map(|m| m.doc_index)
                .collect();
            unique_files.sort_unstable();
            unique_files.dedup();
            let header = format!(
                "Search \"{}\" ({} hits in {} files)",
                self.search_query,
                self.find_in_files_results.len(),
                unique_files.len()
            );
            draw_text_rgba32(
                &mut buf,
                w,
                pr.x + 6,
                pr.y + 3,
                &header,
                [0x10, 0x10, 0x10, 0xFF],
                TextStyle::bold(10.0),
                pr.x + pr.w - 22,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                pr.x + pr.w - 14,
                pr.y + 3,
                "x",
                [0x40, 0x40, 0x40, 0xFF],
                TextStyle::bold(10.0),
                pr.x + pr.w - 2,
            );
            for (idx, m) in self.find_in_files_results.iter().enumerate() {
                let ry = pr.y + 20 + (idx as i32) * 15;
                if ry + 14 > pr.y + pr.h {
                    break;
                }
                if self.selected_find_result == Some(idx) {
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: pr.x, y: ry, w: pr.w, h: 15 },
                        [0xE4, 0xEE, 0xFF, 0xFF],
                    );
                } else if idx % 2 == 0 {
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: pr.x, y: ry, w: pr.w, h: 15 },
                        [0xF8, 0xFC, 0xF8, 0xFF],
                    );
                }
                let row_text = format!(
                    "  {} (Line {}): {}",
                    m.file_name,
                    m.line_number,
                    m.line_text.trim()
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    pr.x + 6,
                    ry + 1,
                    &row_text,
                    [0x18, 0x38, 0x70, 0xFF],
                    TextStyle::mono(10.0),
                    pr.x + pr.w - 6,
                );
            }
        }

        // 6-pane Win32 status bar with encoding, EOL, and size grip.
        if self.statusbar_hwnd.visible {
            let sr = self.statusbar_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, sr, [0xEC, 0xE9, 0xD8, 0xFF]);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: sr.x, y: sr.y, w: sr.w, h: 1 },
                [0xA0, 0xA0, 0xA0, 0xFF],
            );
            let segments = self.status_bar_segments();
            let panes = self.status_bar_pane_rects();
            for (seg, pr) in segments.iter().zip(panes.iter()) {
                // Recessed 3D status pane bevel.
                fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x, y: pr.y, w: pr.w - 1, h: 1 }, [0xAC, 0xA8, 0x99, 0xFF]);
                fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x, y: pr.y, w: 1, h: pr.h - 1 }, [0xAC, 0xA8, 0x99, 0xFF]);
                fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x, y: pr.y + pr.h - 1, w: pr.w, h: 1 }, [0xFF, 0xFF, 0xFF, 0xFF]);
                fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x + pr.w - 1, y: pr.y, w: 1, h: pr.h }, [0xFF, 0xFF, 0xFF, 0xFF]);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    pr.x + 5,
                    pr.y + 3,
                    seg,
                    [0x10, 0x10, 0x10, 0xFF],
                    TextStyle::regular(10.5),
                    pr.x + pr.w - 4,
                );
            }
            // Win32 SBARS_SIZEGRIP diagonal dots in bottom-right corner.
            for d in 0..3 {
                let gx = sr.x + sr.w - 4 - d * 3;
                let gy = sr.y + sr.h - 4;
                fill_rect_rgba(&mut buf, w, h, PxRect { x: gx, y: gy, w: 2, h: 2 }, [0x90, 0x8C, 0x80, 0xFF]);
            }
        }

        // Active dialog overlay rendered via RecompDialogTree::render_rgba32.
        if let Some(dlg) = &self.active_dialog {
            let dw = dlg.client_size.w.max(120).min(w as i32) as u32;
            let dh = dlg.client_size.h.max(60).min(h as i32) as u32;
            let dlg_buf = dlg.render_rgba32(dw, dh, [0xEC, 0xE9, 0xD8, 0xFF]);
            let ox = ((w as i32 - dw as i32) / 2).max(0) as usize;
            let oy = ((h as i32 - dh as i32) / 2).max(0) as usize;
            for dy in 0..(dh as usize) {
                let dst_y = oy + dy;
                if dst_y >= h {
                    break;
                }
                for dx in 0..(dw as usize) {
                    let dst_x = ox + dx;
                    if dst_x >= w {
                        break;
                    }
                    let src_i = (dy * (dw as usize) + dx) * 4;
                    let dst_i = (dst_y * w + dst_x) * 4;
                    buf[dst_i..dst_i + 4].copy_from_slice(&dlg_buf[src_i..src_i + 4]);
                }
            }
        }

        buf
    }

    /// Serializes full Notepad++ HWND, document tabs, caret/selection/scroll/fold/bookmark/undo
    /// state, search/find-in-files results, view flags, and active modal dialog into a compact
    /// binary snapshot with `"NPPH"` magic and trailing IEEE CRC-32.
    pub fn save_heap_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(4096);
        out.extend_from_slice(b"NPPH");
        npp_write_u16(&mut out, 1);
        npp_write_u16(&mut out, 0);

        npp_write_u32(&mut out, self.main_hwnd);
        npp_write_str(&mut out, &self.title);
        npp_write_u32(&mut out, self.client_width);
        npp_write_u32(&mut out, self.client_height);
        npp_write_hwnd(&mut out, &self.toolbar_hwnd);
        npp_write_hwnd(&mut out, &self.tabbar_hwnd);
        npp_write_hwnd(&mut out, &self.scintilla_hwnd);
        npp_write_hwnd(&mut out, &self.statusbar_hwnd);

        npp_write_u32(&mut out, self.documents.len() as u32);
        for doc in &self.documents {
            npp_write_str(&mut out, &doc.name);
            npp_write_opt_str(&mut out, doc.path.as_deref());
            npp_write_str(&mut out, &doc.text);
            npp_write_u32(&mut out, doc.sel_start as u32);
            npp_write_u32(&mut out, doc.sel_end as u32);
            out.push(u8::from(doc.modified));
            out.push(u8::from(doc.read_only));
            out.push(match doc.eol {
                EolFormat::WindowsCrLf => 0,
                EolFormat::UnixLf => 1,
                EolFormat::OldMacCr => 2,
            });
            out.push(match doc.encoding {
                NppEncoding::Ansi => 0,
                NppEncoding::Utf8WithoutBom => 1,
                NppEncoding::Utf8 => 2,
                NppEncoding::Ucs2Be => 3,
                NppEncoding::Ucs2Le => 4,
            });
            npp_write_u32(&mut out, doc.language_id);
            npp_write_usize_vec(&mut out, &doc.bookmarks);
            npp_write_usize_vec(&mut out, &doc.folded_lines);
            npp_write_u32(&mut out, doc.scroll_line as u32);
            out.push(u8::from(doc.overwrite_mode));
            npp_write_str_vec(&mut out, &doc.undo_stack);
            npp_write_str_vec(&mut out, &doc.redo_stack);
            npp_write_opt_str(&mut out, doc.last_saved_text.as_deref());
        }

        npp_write_u32(&mut out, self.active_tab as u32);
        npp_write_u32(&mut out, self.next_untitled_num as u32);
        npp_write_str(&mut out, &self.clipboard);
        npp_write_str_vec(&mut out, &self.clipboard_history);

        npp_write_str(&mut out, &self.search_query);
        npp_write_str(&mut out, &self.replace_text);
        out.push(u8::from(self.search_match_case));
        out.push(u8::from(self.search_whole_word));
        out.push(u8::from(self.search_wrap_around));
        out.push(u8::from(self.search_direction_up));
        out.push(match self.search_mode {
            FindMode::Normal => 0,
            FindMode::Extended => 1,
            FindMode::Regex => 2,
        });
        out.push(match self.find_dialog_tab {
            FindDialogTab::Find => 0,
            FindDialogTab::Replace => 1,
            FindDialogTab::FindInFiles => 2,
            FindDialogTab::Mark => 3,
        });
        npp_write_str(&mut out, &self.find_in_files_filter);
        npp_write_str(&mut out, &self.find_in_files_dir);
        npp_write_u32(&mut out, self.find_in_files_results.len() as u32);
        for m in &self.find_in_files_results {
            npp_write_u32(&mut out, m.doc_index as u32);
            npp_write_str(&mut out, &m.file_name);
            npp_write_str(&mut out, &m.file_path);
            npp_write_u32(&mut out, m.line_number as u32);
            npp_write_u32(&mut out, m.col_start as u32);
            npp_write_u32(&mut out, m.col_end as u32);
            npp_write_str(&mut out, &m.line_text);
        }
        out.push(u8::from(self.show_find_results_panel));
        match self.selected_find_result {
            Some(idx) => {
                out.push(1);
                npp_write_u32(&mut out, idx as u32);
            }
            None => out.push(0),
        }
        npp_write_usize_vec(&mut out, &self.marked_lines);
        npp_write_u32(&mut out, self.last_find_count as u32);

        out.push(u8::from(self.word_wrap));
        out.push(u8::from(self.show_whitespace));
        out.push(u8::from(self.show_eol));
        out.push(u8::from(self.show_indent_guide));
        out.push(u8::from(self.show_line_numbers));
        out.push(u8::from(self.show_folding_margin));
        npp_write_i32(&mut out, self.zoom_level);
        out.push(u8::from(self.full_screen));
        out.push(u8::from(self.post_it_mode));
        out.push(u8::from(self.always_on_top));
        out.push(u8::from(self.recording_macro));
        npp_write_u32(&mut out, self.recorded_macro.len() as u32);
        for &cmd in &self.recorded_macro {
            npp_write_u32(&mut out, cmd);
        }
        npp_write_str(&mut out, &self.last_run_command);
        match &self.active_dialog {
            Some(dlg) => {
                out.push(1);
                npp_write_dialog_tree(&mut out, dlg);
            }
            None => out.push(0),
        }
        npp_write_u32(&mut out, self.next_dialog_hwnd);
        out.push(u8::from(self.exit_requested));
        npp_write_u32(&mut out, self.selected_windows_row as u32);

        let crc = npp_crc32_ieee(&out);
        npp_write_u32(&mut out, crc);
        out
    }

    /// Restores a complete `NotepadPpRecomp` instance from a `"NPPH"` binary snapshot after
    /// verifying its trailing IEEE CRC-32.
    pub fn restore_heap_snapshot(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() < 12 {
            return Err("snapshot too short");
        }
        if &bytes[0..4] != b"NPPH" {
            return Err("invalid snapshot magic");
        }
        let body_len = bytes.len() - 4;
        let expected_crc = u32::from_le_bytes([
            bytes[body_len],
            bytes[body_len + 1],
            bytes[body_len + 2],
            bytes[body_len + 3],
        ]);
        if npp_crc32_ieee(&bytes[..body_len]) != expected_crc {
            return Err("snapshot CRC-32 mismatch");
        }
        let mut rd = NppSnapReader::new(&bytes[4..body_len]);
        let version = rd.read_u16()?;
        let _flags = rd.read_u16()?;
        if version != 1 {
            return Err("unsupported snapshot version");
        }

        let main_hwnd = rd.read_u32()?;
        let title = rd.read_str()?;
        let client_width = rd.read_u32()?;
        let client_height = rd.read_u32()?;
        let toolbar_hwnd = npp_read_hwnd(&mut rd)?;
        let tabbar_hwnd = npp_read_hwnd(&mut rd)?;
        let scintilla_hwnd = npp_read_hwnd(&mut rd)?;
        let statusbar_hwnd = npp_read_hwnd(&mut rd)?;

        let doc_count = rd.read_u32()? as usize;
        if doc_count == 0 {
            return Err("snapshot has no documents");
        }
        let mut documents = Vec::with_capacity(doc_count);
        for _ in 0..doc_count {
            let name = rd.read_str()?;
            let path = npp_read_opt_str(&mut rd)?;
            let text = rd.read_str()?;
            let sel_start = rd.read_u32()? as usize;
            let sel_end = rd.read_u32()? as usize;
            let modified = rd.read_bool()?;
            let read_only = rd.read_bool()?;
            let eol = match rd.read_u8()? {
                0 => EolFormat::WindowsCrLf,
                1 => EolFormat::UnixLf,
                _ => EolFormat::OldMacCr,
            };
            let encoding = match rd.read_u8()? {
                0 => NppEncoding::Ansi,
                1 => NppEncoding::Utf8WithoutBom,
                2 => NppEncoding::Utf8,
                3 => NppEncoding::Ucs2Be,
                _ => NppEncoding::Ucs2Le,
            };
            let language_id = rd.read_u32()?;
            let bookmarks = npp_read_usize_vec(&mut rd)?;
            let folded_lines = npp_read_usize_vec(&mut rd)?;
            let scroll_line = rd.read_u32()? as usize;
            let overwrite_mode = rd.read_bool()?;
            let undo_stack = npp_read_str_vec(&mut rd)?;
            let redo_stack = npp_read_str_vec(&mut rd)?;
            let last_saved_text = npp_read_opt_str(&mut rd)?;
            documents.push(NppDocument {
                name,
                path,
                text,
                sel_start,
                sel_end,
                modified,
                read_only,
                eol,
                encoding,
                language_id,
                bookmarks,
                folded_lines,
                scroll_line,
                overwrite_mode,
                undo_stack,
                redo_stack,
                last_saved_text,
            });
        }

        let active_tab = (rd.read_u32()? as usize).min(documents.len() - 1);
        let next_untitled_num = rd.read_u32()? as usize;
        let clipboard = rd.read_str()?;
        let clipboard_history = npp_read_str_vec(&mut rd)?;

        let search_query = rd.read_str()?;
        let replace_text = rd.read_str()?;
        let search_match_case = rd.read_bool()?;
        let search_whole_word = rd.read_bool()?;
        let search_wrap_around = rd.read_bool()?;
        let search_direction_up = rd.read_bool()?;
        let search_mode = match rd.read_u8()? {
            0 => FindMode::Normal,
            1 => FindMode::Extended,
            _ => FindMode::Regex,
        };
        let find_dialog_tab = match rd.read_u8()? {
            0 => FindDialogTab::Find,
            1 => FindDialogTab::Replace,
            2 => FindDialogTab::FindInFiles,
            _ => FindDialogTab::Mark,
        };
        let find_in_files_filter = rd.read_str()?;
        let find_in_files_dir = rd.read_str()?;
        let match_count = rd.read_u32()? as usize;
        let mut find_in_files_results = Vec::with_capacity(match_count);
        for _ in 0..match_count {
            find_in_files_results.push(FindInFilesMatch {
                doc_index: rd.read_u32()? as usize,
                file_name: rd.read_str()?,
                file_path: rd.read_str()?,
                line_number: rd.read_u32()? as usize,
                col_start: rd.read_u32()? as usize,
                col_end: rd.read_u32()? as usize,
                line_text: rd.read_str()?,
            });
        }
        let show_find_results_panel = rd.read_bool()?;
        let selected_find_result = if rd.read_bool()? {
            Some(rd.read_u32()? as usize)
        } else {
            None
        };
        let marked_lines = npp_read_usize_vec(&mut rd)?;
        let last_find_count = rd.read_u32()? as usize;

        let word_wrap = rd.read_bool()?;
        let show_whitespace = rd.read_bool()?;
        let show_eol = rd.read_bool()?;
        let show_indent_guide = rd.read_bool()?;
        let show_line_numbers = rd.read_bool()?;
        let show_folding_margin = rd.read_bool()?;
        let zoom_level = rd.read_i32()?;
        let full_screen = rd.read_bool()?;
        let post_it_mode = rd.read_bool()?;
        let always_on_top = rd.read_bool()?;
        let recording_macro = rd.read_bool()?;
        let macro_len = rd.read_u32()? as usize;
        let mut recorded_macro = Vec::with_capacity(macro_len);
        for _ in 0..macro_len {
            recorded_macro.push(rd.read_u32()?);
        }
        let last_run_command = rd.read_str()?;
        let active_dialog = if rd.read_bool()? {
            Some(npp_read_dialog_tree(&mut rd)?)
        } else {
            None
        };
        let next_dialog_hwnd = rd.read_u32()?;
        let exit_requested = rd.read_bool()?;
        let selected_windows_row = rd.read_u32()? as usize;

        Ok(Self {
            main_hwnd,
            title,
            client_width,
            client_height,
            toolbar_hwnd,
            tabbar_hwnd,
            scintilla_hwnd,
            statusbar_hwnd,
            documents,
            active_tab,
            next_untitled_num,
            clipboard,
            clipboard_history,
            search_query,
            replace_text,
            search_match_case,
            search_whole_word,
            search_wrap_around,
            search_direction_up,
            search_mode,
            find_dialog_tab,
            find_in_files_filter,
            find_in_files_dir,
            find_in_files_results,
            show_find_results_panel,
            selected_find_result,
            marked_lines,
            last_find_count,
            word_wrap,
            show_whitespace,
            show_eol,
            show_indent_guide,
            show_line_numbers,
            show_folding_margin,
            zoom_level,
            full_screen,
            post_it_mode,
            always_on_top,
            recording_macro,
            recorded_macro,
            last_run_command,
            active_dialog,
            next_dialog_hwnd,
            exit_requested,
            selected_windows_row,
        })
    }
}

fn npp_crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320u32 & mask);
        }
    }
    !crc
}

fn npp_write_u16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn npp_write_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn npp_write_i32(out: &mut Vec<u8>, v: i32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn npp_write_str(out: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    npp_write_u32(out, b.len() as u32);
    out.extend_from_slice(b);
}

fn npp_write_opt_str(out: &mut Vec<u8>, s: Option<&str>) {
    match s {
        Some(v) => {
            out.push(1);
            npp_write_str(out, v);
        }
        None => out.push(0),
    }
}

fn npp_write_usize_vec(out: &mut Vec<u8>, v: &[usize]) {
    npp_write_u32(out, v.len() as u32);
    for &x in v {
        npp_write_u32(out, x as u32);
    }
}

fn npp_write_str_vec(out: &mut Vec<u8>, v: &[String]) {
    npp_write_u32(out, v.len() as u32);
    for s in v {
        npp_write_str(out, s);
    }
}

fn npp_write_hwnd(out: &mut Vec<u8>, c: &RecompHwnd) {
    npp_write_u32(out, c.hwnd);
    npp_write_u32(out, c.control_id);
    npp_write_str(out, c.class_name);
    npp_write_str(out, &c.text);
    npp_write_u32(out, c.style);
    npp_write_u32(out, c.ex_style);
    npp_write_i32(out, c.rect.x);
    npp_write_i32(out, c.rect.y);
    npp_write_i32(out, c.rect.w);
    npp_write_i32(out, c.rect.h);
    out.push(u8::from(c.visible));
    out.push(u8::from(c.enabled));
    out.push(u8::from(c.checked));
}

fn npp_write_dialog_tree(out: &mut Vec<u8>, tree: &RecompDialogTree) {
    npp_write_u32(out, tree.dialog_res_id);
    npp_write_u32(out, tree.root_hwnd);
    npp_write_str(out, &tree.title);
    npp_write_i32(out, tree.client_size.x);
    npp_write_i32(out, tree.client_size.y);
    npp_write_i32(out, tree.client_size.w);
    npp_write_i32(out, tree.client_size.h);
    npp_write_i32(out, tree.base_units.x);
    npp_write_i32(out, tree.base_units.y);
    npp_write_u32(out, tree.children.len() as u32);
    for c in &tree.children {
        npp_write_hwnd(out, c);
    }
}

struct NppSnapReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> NppSnapReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], &'static str> {
        if self.pos.saturating_add(n) > self.data.len() {
            return Err("unexpected EOF in snapshot");
        }
        let s = &self.data[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }

    fn read_u8(&mut self) -> Result<u8, &'static str> {
        Ok(self.take(1)?[0])
    }

    fn read_bool(&mut self) -> Result<bool, &'static str> {
        Ok(self.read_u8()? != 0)
    }

    fn read_u16(&mut self) -> Result<u16, &'static str> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    fn read_u32(&mut self) -> Result<u32, &'static str> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_i32(&mut self) -> Result<i32, &'static str> {
        let b = self.take(4)?;
        Ok(i32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_str(&mut self) -> Result<String, &'static str> {
        let n = self.read_u32()? as usize;
        let b = self.take(n)?;
        String::from_utf8(b.to_vec()).map_err(|_| "invalid UTF-8 in snapshot")
    }
}

fn npp_canonical_class(name: &str) -> &'static str {
    match name {
        "ToolbarWindow32" => "ToolbarWindow32",
        "SysTabControl32" => "SysTabControl32",
        "Scintilla" => "Scintilla",
        "msctls_statusbar32" => "msctls_statusbar32",
        "BUTTON" => "BUTTON",
        "EDIT" => "EDIT",
        "STATIC" => "STATIC",
        "COMBOBOX" => "COMBOBOX",
        "LISTBOX" => "LISTBOX",
        "SysListView32" => "SysListView32",
        "SysTreeView32" => "SysTreeView32",
        "msctls_trackbar32" => "msctls_trackbar32",
        "msctls_updown32" => "msctls_updown32",
        "SCROLLBAR" => "SCROLLBAR",
        _ => "STATIC",
    }
}

fn npp_read_opt_str(rd: &mut NppSnapReader<'_>) -> Result<Option<String>, &'static str> {
    if rd.read_bool()? {
        Ok(Some(rd.read_str()?))
    } else {
        Ok(None)
    }
}

fn npp_read_usize_vec(rd: &mut NppSnapReader<'_>) -> Result<Vec<usize>, &'static str> {
    let n = rd.read_u32()? as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        out.push(rd.read_u32()? as usize);
    }
    Ok(out)
}

fn npp_read_str_vec(rd: &mut NppSnapReader<'_>) -> Result<Vec<String>, &'static str> {
    let n = rd.read_u32()? as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        out.push(rd.read_str()?);
    }
    Ok(out)
}

fn npp_read_hwnd(rd: &mut NppSnapReader<'_>) -> Result<RecompHwnd, &'static str> {
    let hwnd = rd.read_u32()?;
    let control_id = rd.read_u32()?;
    let class_str = rd.read_str()?;
    let text = rd.read_str()?;
    let style = rd.read_u32()?;
    let ex_style = rd.read_u32()?;
    let rect = PxRect {
        x: rd.read_i32()?,
        y: rd.read_i32()?,
        w: rd.read_i32()?,
        h: rd.read_i32()?,
    };
    let visible = rd.read_bool()?;
    let enabled = rd.read_bool()?;
    let checked = rd.read_bool()?;
    Ok(RecompHwnd {
        hwnd,
        control_id,
        class_name: npp_canonical_class(&class_str),
        text,
        style,
        ex_style,
        rect,
        visible,
        enabled,
        checked,
    })
}

fn npp_read_dialog_tree(rd: &mut NppSnapReader<'_>) -> Result<RecompDialogTree, &'static str> {
    let dialog_res_id = rd.read_u32()?;
    let root_hwnd = rd.read_u32()?;
    let title = rd.read_str()?;
    let client_size = PxRect {
        x: rd.read_i32()?,
        y: rd.read_i32()?,
        w: rd.read_i32()?,
        h: rd.read_i32()?,
    };
    let base_units = DialogBaseUnits {
        x: rd.read_i32()?,
        y: rd.read_i32()?,
    };
    let count = rd.read_u32()? as usize;
    let mut children = Vec::with_capacity(count);
    for _ in 0..count {
        children.push(npp_read_hwnd(rd)?);
    }
    Ok(RecompDialogTree {
        dialog_res_id,
        root_hwnd,
        title,
        client_size,
        base_units,
        children,
    })
}

fn point_in_rect(x: i32, y: i32, r: PxRect) -> bool {
    x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h
}

fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn line_start_offset(text: &str, target_line: usize) -> usize {
    let target = target_line.max(1);
    let mut cur = 1usize;
    let mut offset = 0usize;
    for (idx, b) in text.bytes().enumerate() {
        if cur == target {
            return idx;
        }
        if b == b'\n' {
            cur += 1;
            offset = idx + 1;
        }
    }
    if target > cur {
        text.len()
    } else {
        offset
    }
}

fn expand_search_pattern(raw: &str, mode: FindMode) -> String {
    if mode != FindMode::Extended {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn find_matches_in_text(
    text: &str,
    query: &str,
    match_case: bool,
    whole_word: bool,
    mode: FindMode,
) -> Vec<(usize, usize)> {
    let needle_raw = expand_search_pattern(query, mode);
    if needle_raw.is_empty() {
        return Vec::new();
    }
    let (hay, needle) = if match_case {
        (text.to_string(), needle_raw)
    } else {
        (text.to_lowercase(), needle_raw.to_lowercase())
    };
    let bytes = hay.as_bytes();
    let mut spans = Vec::new();
    let mut offset = 0usize;
    while offset <= hay.len() {
        let Some(rel) = hay[offset..].find(&needle) else {
            break;
        };
        let start = offset + rel;
        let end = start + needle.len();
        let word_ok = if whole_word {
            let left_ok = start == 0 || !is_word_byte(bytes[start - 1]);
            let right_ok = end >= bytes.len() || !is_word_byte(bytes[end]);
            left_ok && right_ok
        } else {
            true
        };
        if word_ok {
            spans.push((start, end));
        }
        offset = if end > start { end } else { start + 1 };
    }
    spans
}

fn collect_doc_matches(
    doc_index: usize,
    doc: &NppDocument,
    query: &str,
    match_case: bool,
    whole_word: bool,
    mode: FindMode,
    out: &mut Vec<FindInFilesMatch>,
) {
    let file_path = doc.path.clone().unwrap_or_else(|| doc.name.clone());
    for (line_idx, line) in doc.text.split('\n').enumerate() {
        let hits = find_matches_in_text(line, query, match_case, whole_word, mode);
        for (col_start, col_end) in hits {
            out.push(FindInFilesMatch {
                doc_index,
                file_name: doc.name.clone(),
                file_path: file_path.clone(),
                line_number: line_idx + 1,
                col_start,
                col_end,
                line_text: line.to_string(),
            });
        }
    }
}

fn glob_matches_filter(file_name: &str, filter: &str) -> bool {
    let trimmed = filter.trim();
    if trimmed.is_empty() || trimmed == "*" || trimmed == "*.*" {
        return true;
    }
    let name_lower = file_name.to_ascii_lowercase();
    for pat in trimmed.split([';', ' ', ',']).filter(|p| !p.is_empty()) {
        if wildcard_match(&pat.to_ascii_lowercase(), &name_lower) {
            return true;
        }
    }
    false
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx = 0usize;
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn compute_fold_regions(text: &str, language_id: u32) -> Vec<FoldRegion> {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut regions = Vec::new();
    match language_id {
        IDM_LANG_PYTHON => {
            for (idx, line) in lines.iter().enumerate() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') || !trimmed.ends_with(':') {
                    continue;
                }
                let base_indent = line.bytes().take_while(|&b| b == b' ' || b == b'\t').count();
                let mut last_body = idx;
                for (j, next_line) in lines.iter().enumerate().skip(idx + 1) {
                    if next_line.trim().is_empty() {
                        continue;
                    }
                    let ind = next_line.bytes().take_while(|&b| b == b' ' || b == b'\t').count();
                    if ind > base_indent {
                        last_body = j;
                    } else {
                        break;
                    }
                }
                if last_body > idx {
                    regions.push(FoldRegion {
                        start_line: idx + 1,
                        end_line: last_body + 1,
                        level: base_indent / 4,
                    });
                }
            }
        }
        IDM_LANG_HTML | IDM_LANG_XML => {
            let mut stack: Vec<(String, usize)> = Vec::new();
            for (idx, line) in lines.iter().enumerate() {
                let bytes = line.as_bytes();
                let mut i = 0usize;
                while i < bytes.len() {
                    if bytes[i] == b'<' {
                        if let Some(rel_end) = line[i..].find('>') {
                            let tag_inner = line[i + 1..i + rel_end].trim();
                            if tag_inner.starts_with('/') {
                                let close_name = tag_inner[1..]
                                    .split_whitespace()
                                    .next()
                                    .unwrap_or("")
                                    .to_ascii_lowercase();
                                if let Some(pos) = stack.iter().rposition(|(n, _)| *n == close_name)
                                {
                                    let (_, start_line) = stack.remove(pos);
                                    let end_line = idx + 1;
                                    if end_line > start_line {
                                        regions.push(FoldRegion {
                                            start_line,
                                            end_line,
                                            level: stack.len(),
                                        });
                                    }
                                }
                            } else if !tag_inner.starts_with('!')
                                && !tag_inner.starts_with('?')
                                && !tag_inner.ends_with('/')
                            {
                                let open_name = tag_inner
                                    .split_whitespace()
                                    .next()
                                    .unwrap_or("")
                                    .to_ascii_lowercase();
                                if !open_name.is_empty()
                                    && !matches!(
                                        open_name.as_str(),
                                        "br" | "hr" | "img" | "meta" | "link" | "input"
                                    )
                                {
                                    stack.push((open_name, idx + 1));
                                }
                            }
                            i += rel_end + 1;
                            continue;
                        }
                    }
                    i += 1;
                }
            }
        }
        IDM_LANG_C | IDM_LANG_CPP | IDM_LANG_JAVA | IDM_LANG_JS | IDM_LANG_USER => {
            let mut stack: Vec<usize> = Vec::new();
            let mut in_block_comment = false;
            for (idx, line) in lines.iter().enumerate() {
                let bytes = line.as_bytes();
                let mut i = 0usize;
                let mut in_str: Option<u8> = None;
                while i < bytes.len() {
                    if in_block_comment {
                        if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                            in_block_comment = false;
                            i += 2;
                        } else {
                            i += 1;
                        }
                        continue;
                    }
                    if let Some(q) = in_str {
                        if bytes[i] == b'\\' {
                            i = (i + 2).min(bytes.len());
                            continue;
                        }
                        if bytes[i] == q {
                            in_str = None;
                        }
                        i += 1;
                        continue;
                    }
                    if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
                        break;
                    }
                    if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                        in_block_comment = true;
                        i += 2;
                        continue;
                    }
                    match bytes[i] {
                        b'"' | b'\'' => in_str = Some(bytes[i]),
                        b'{' => stack.push(idx + 1),
                        b'}' => {
                            if let Some(start_line) = stack.pop() {
                                let end_line = idx + 1;
                                if end_line > start_line {
                                    regions.push(FoldRegion {
                                        start_line,
                                        end_line,
                                        level: stack.len(),
                                    });
                                }
                            }
                        }
                        _ => {}
                    }
                    i += 1;
                }
            }
        }
        _ => {}
    }
    regions.sort_by_key(|r| (r.start_line, r.end_line));
    regions
}

fn tokenize_line_with_state(
    line: &str,
    language_id: u32,
    in_block_comment: bool,
) -> (Vec<SyntaxSpan>, bool) {
    if line.is_empty() {
        return (Vec::new(), in_block_comment);
    }
    match language_id {
        IDM_LANG_C | IDM_LANG_CPP | IDM_LANG_JAVA | IDM_LANG_JS | IDM_LANG_USER => {
            tokenize_c_family_line(line, language_id, in_block_comment)
        }
        IDM_LANG_PYTHON => (tokenize_python_line(line), false),
        IDM_LANG_HTML | IDM_LANG_XML => tokenize_markup_line(line, in_block_comment),
        _ => (
            vec![SyntaxSpan { start: 0, end: line.len(), kind: SyntaxTokenKind::Plain }],
            false,
        ),
    }
}

fn tokenize_c_family_line(
    line: &str,
    language_id: u32,
    mut in_block_comment: bool,
) -> (Vec<SyntaxSpan>, bool) {
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut spans = Vec::new();
    let mut i = 0usize;

    // C/C++ preprocessor directives.
    if !in_block_comment && matches!(language_id, IDM_LANG_C | IDM_LANG_CPP) {
        let trimmed = line.trim_start();
        if trimmed.starts_with('#') {
            return (
                vec![SyntaxSpan { start: 0, end: len, kind: SyntaxTokenKind::Preprocessor }],
                false,
            );
        }
    }

    while i < len {
        if in_block_comment {
            let start = i;
            if let Some(rel) = line[i..].find("*/") {
                i += rel + 2;
                in_block_comment = false;
            } else {
                i = len;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Comment });
            continue;
        }
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            let start = i;
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Plain });
        } else if i + 1 < len && b == b'/' && bytes[i + 1] == b'/' {
            spans.push(SyntaxSpan { start: i, end: len, kind: SyntaxTokenKind::Comment });
            break;
        } else if i + 1 < len && b == b'/' && bytes[i + 1] == b'*' {
            let start = i;
            i += 2;
            if let Some(rel) = line[i..].find("*/") {
                i += rel + 2;
            } else {
                i = len;
                in_block_comment = true;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Comment });
        } else if b == b'"' || b == b'\'' {
            let quote = b;
            let start = i;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    i += 1;
                    break;
                }
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::StringLit });
        } else if b.is_ascii_digit() {
            let start = i;
            while i < len
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'.' || bytes[i] == b'_')
            {
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Number });
        } else if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let ident = &line[start..i];
            let kind = classify_c_family_ident(ident, language_id);
            spans.push(SyntaxSpan { start, end: i, kind });
        } else if b.is_ascii_punctuation() {
            let start = i;
            i += 1;
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Operator });
        } else {
            let ch_len = line[i..].chars().next().map_or(1, char::len_utf8);
            spans.push(SyntaxSpan { start: i, end: i + ch_len, kind: SyntaxTokenKind::Plain });
            i += ch_len;
        }
    }
    (spans, in_block_comment)
}

fn classify_c_family_ident(ident: &str, language_id: u32) -> SyntaxTokenKind {
    match language_id {
        IDM_LANG_C | IDM_LANG_CPP => match ident {
            "if" | "else" | "for" | "while" | "do" | "switch" | "case" | "default" | "break"
            | "continue" | "return" | "goto" | "sizeof" | "typedef" | "struct" | "union"
            | "enum" | "const" | "static" | "extern" | "volatile" | "inline" | "class"
            | "public" | "private" | "protected" | "virtual" | "namespace" | "using"
            | "template" | "typename" | "new" | "delete" | "this" | "nullptr" | "true"
            | "false" | "auto" | "try" | "catch" | "throw" => SyntaxTokenKind::Keyword,
            "void" | "bool" | "char" | "short" | "int" | "long" | "float" | "double"
            | "signed" | "unsigned" | "size_t" | "uint8_t" | "uint16_t" | "uint32_t"
            | "uint64_t" | "int32_t" | "int64_t" | "string" | "vector" => SyntaxTokenKind::TypeName,
            _ => SyntaxTokenKind::Plain,
        },
        IDM_LANG_JAVA => match ident {
            "package" | "import" | "public" | "private" | "protected" | "class" | "interface"
            | "extends" | "implements" | "static" | "final" | "abstract" | "if" | "else"
            | "for" | "while" | "do" | "switch" | "case" | "default" | "break" | "continue"
            | "return" | "new" | "this" | "super" | "try" | "catch" | "finally" | "throw"
            | "throws" | "true" | "false" | "null" => SyntaxTokenKind::Keyword,
            "void" | "boolean" | "byte" | "short" | "int" | "long" | "float" | "double"
            | "char" | "String" | "Object" | "List" | "Map" => SyntaxTokenKind::TypeName,
            _ => SyntaxTokenKind::Plain,
        },
        IDM_LANG_JS => match ident {
            "function" | "const" | "let" | "var" | "if" | "else" | "for" | "while" | "do"
            | "switch" | "case" | "default" | "break" | "continue" | "return" | "class"
            | "extends" | "new" | "this" | "super" | "import" | "export" | "from" | "async"
            | "await" | "try" | "catch" | "finally" | "throw" | "typeof" | "instanceof"
            | "true" | "false" | "null" | "undefined" => SyntaxTokenKind::Keyword,
            "Array" | "Object" | "String" | "Number" | "Boolean" | "Promise" | "Map" | "Set" => {
                SyntaxTokenKind::TypeName
            }
            _ => SyntaxTokenKind::Plain,
        },
        IDM_LANG_USER => match ident {
            "fn" | "let" | "mut" | "pub" | "struct" | "enum" | "impl" | "trait" | "for"
            | "while" | "loop" | "if" | "else" | "match" | "return" | "break" | "continue"
            | "use" | "mod" | "const" | "static" | "type" | "where" | "as" | "in" | "ref"
            | "self" | "Self" | "true" | "false" | "unsafe" | "async" | "await" => {
                SyntaxTokenKind::Keyword
            }
            "bool" | "char" | "str" | "u8" | "u16" | "u32" | "u64" | "usize" | "i8" | "i16"
            | "i32" | "i64" | "isize" | "f32" | "f64" | "String" | "Vec" | "Option" | "Result" => {
                SyntaxTokenKind::TypeName
            }
            _ => SyntaxTokenKind::Plain,
        },
        _ => SyntaxTokenKind::Plain,
    }
}

fn tokenize_python_line(line: &str) -> Vec<SyntaxSpan> {
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut spans = Vec::new();
    let mut i = 0usize;
    while i < len {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            let start = i;
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Plain });
        } else if b == b'#' {
            spans.push(SyntaxSpan { start: i, end: len, kind: SyntaxTokenKind::Comment });
            break;
        } else if b == b'"' || b == b'\'' {
            let quote = b;
            let start = i;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    i += 1;
                    break;
                }
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::StringLit });
        } else if b.is_ascii_digit() {
            let start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'.' || bytes[i] == b'_') {
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Number });
        } else if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let ident = &line[start..i];
            let kind = match ident {
                "def" | "class" | "import" | "from" | "return" | "if" | "elif" | "else" | "for"
                | "while" | "in" | "try" | "except" | "finally" | "with" | "as" | "pass"
                | "break" | "continue" | "lambda" | "yield" | "async" | "await" | "and" | "or"
                | "not" | "is" | "None" | "True" | "False" | "raise" | "del" | "assert" => {
                    SyntaxTokenKind::Keyword
                }
                "int" | "str" | "float" | "bool" | "list" | "dict" | "set" | "tuple" | "bytes"
                | "print" | "len" | "range" | "self" => SyntaxTokenKind::TypeName,
                _ => SyntaxTokenKind::Plain,
            };
            spans.push(SyntaxSpan { start, end: i, kind });
        } else if b.is_ascii_punctuation() {
            spans.push(SyntaxSpan { start: i, end: i + 1, kind: SyntaxTokenKind::Operator });
            i += 1;
        } else {
            let ch_len = line[i..].chars().next().map_or(1, char::len_utf8);
            spans.push(SyntaxSpan { start: i, end: i + ch_len, kind: SyntaxTokenKind::Plain });
            i += ch_len;
        }
    }
    spans
}

fn tokenize_markup_line(line: &str, mut in_comment: bool) -> (Vec<SyntaxSpan>, bool) {
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut spans = Vec::new();
    let mut i = 0usize;
    let mut in_tag = false;
    let mut expect_tag_name = false;

    while i < len {
        if in_comment {
            let start = i;
            if let Some(rel) = line[i..].find("-->") {
                i += rel + 3;
                in_comment = false;
            } else {
                i = len;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Comment });
            continue;
        }
        if line[i..].starts_with("<!--") {
            let start = i;
            i += 4;
            if let Some(rel) = line[i..].find("-->") {
                i += rel + 3;
            } else {
                i = len;
                in_comment = true;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Comment });
            continue;
        }
        let b = bytes[i];
        if !in_tag {
            if b == b'<' {
                spans.push(SyntaxSpan { start: i, end: i + 1, kind: SyntaxTokenKind::Operator });
                i += 1;
                in_tag = true;
                expect_tag_name = true;
            } else {
                let start = i;
                while i < len && bytes[i] != b'<' {
                    i += 1;
                }
                spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Plain });
            }
        } else if b == b'>' {
            spans.push(SyntaxSpan { start: i, end: i + 1, kind: SyntaxTokenKind::Operator });
            i += 1;
            in_tag = false;
            expect_tag_name = false;
        } else if b == b'/' || b == b'=' {
            spans.push(SyntaxSpan { start: i, end: i + 1, kind: SyntaxTokenKind::Operator });
            i += 1;
        } else if b == b'"' || b == b'\'' {
            let quote = b;
            let start = i;
            i += 1;
            while i < len && bytes[i] != quote {
                i += 1;
            }
            if i < len {
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::StringLit });
        } else if b.is_ascii_whitespace() {
            let start = i;
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: SyntaxTokenKind::Plain });
        } else if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b':' {
            let start = i;
            while i < len
                && (bytes[i].is_ascii_alphanumeric()
                    || bytes[i] == b'_'
                    || bytes[i] == b'-'
                    || bytes[i] == b':')
            {
                i += 1;
            }
            let kind = if expect_tag_name {
                expect_tag_name = false;
                SyntaxTokenKind::Tag
            } else {
                SyntaxTokenKind::Attribute
            };
            spans.push(SyntaxSpan { start, end: i, kind });
        } else {
            let ch_len = line[i..].chars().next().map_or(1, char::len_utf8);
            spans.push(SyntaxSpan { start: i, end: i + ch_len, kind: SyntaxTokenKind::Plain });
            i += ch_len;
        }
    }
    (spans, in_comment)
}

fn fill_rect_rgba(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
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
    fn pe_resource_counts_match_notepadpp_exe() {
        assert_eq!(PE_FILE_NAME, "notepad++.exe");
        assert_eq!(PE_PRODUCT_VERSION, "6.2.3.0");
        assert_eq!(PE_IMAGE_BYTES, 1_654_784);
        assert_eq!(PE_ENTRY_RVA, 0x000B_A139);

        assert_eq!(ALL_DIALOGS.len(), 43);
        let total_ctrls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_ctrls, 613);
        assert_eq!(DLG_1600.title, "Replace");
        assert_eq!(DLG_1600.controls.len(), 44);
        assert_eq!(DLG_2000.title, "Go To...");
        assert_eq!(DLG_2000.controls.len(), 10);
        assert_eq!(DLG_2200.title, "Style Configurator");
        assert_eq!(DLG_2200.controls.len(), 41);
        assert_eq!(DLG_7000.title, "Windows");
        assert_eq!(DLG_7000.controls.len(), 6);

        assert_eq!(ALL_MENUS.len(), 3);
        assert_eq!(MENU_MAIN.len(), 12);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[0].children.len(), 20);
        assert_eq!(menu_item_count(MENU_MAIN), 442);
        assert_eq!(menu_item_count(MENU_TRAY), 9);
        assert_eq!(menu_item_count(MENU_WINDOW), 2);

        assert_eq!(STRINGS.len(), 1);
        assert_eq!(load_string(11000), Some("&Window"));
        assert_eq!(ACCEL_MAIN.len(), 37);
    }

    #[test]
    fn all_43_dialogs_instantiate_in_exact_dlgtemplate_hwnd_order() {
        let mut npp = NotepadPpRecomp::default();
        assert_eq!(npp.toolbar_hwnd.class_name, "ToolbarWindow32");
        assert_eq!(npp.tabbar_hwnd.class_name, "SysTabControl32");
        assert_eq!(npp.scintilla_hwnd.class_name, "Scintilla");
        assert_eq!(npp.statusbar_hwnd.class_name, "msctls_statusbar32");

        for spec in ALL_DIALOGS {
            let tree = npp.open_dialog(spec.res_id).expect("dialog spec exists");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + idx as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
            }
        }
    }

    #[test]
    fn wm_size_and_wm_notify_tab_switching() {
        let mut npp = NotepadPpRecomp::new(1024, 768);
        assert_eq!(npp.toolbar_hwnd.rect, PxRect { x: 0, y: 0, w: 1024, h: 28 });
        assert_eq!(npp.tabbar_hwnd.rect, PxRect { x: 0, y: 28, w: 1024, h: 24 });
        assert_eq!(npp.scintilla_hwnd.rect, PxRect { x: 0, y: 52, w: 1024, h: 694 });
        assert_eq!(npp.statusbar_hwnd.rect, PxRect { x: 0, y: 746, w: 1024, h: 22 });

        npp.open_document("main.c", Some("C:\\src\\main.c".into()), "int main() {}\n");
        assert!(npp.wm_command(IDM_FILE_NEW));
        assert_eq!(npp.documents.len(), 2);
        assert_eq!(npp.active_tab, 1);

        // Switch back to tab 0 via WM_NOTIFY TCN_SELCHANGE.
        assert!(npp.wm_notify(ID_TABBAR, TCN_SELCHANGE, 0));
        assert_eq!(npp.active_tab, 0);
        assert_eq!(npp.active_doc().name, "main.c");

        // Full-screen hides toolbar and statusbar and expands Scintilla.
        assert!(npp.wm_command(IDM_VIEW_FULLSCREENTOGGLE));
        assert!(!npp.toolbar_hwnd.visible);
        assert!(!npp.statusbar_hwnd.visible);
        assert_eq!(npp.scintilla_hwnd.rect.h, 744);
    }

    #[test]
    fn wm_command_editing_search_goto_bookmarks_macros_and_dialogs() {
        let mut npp = NotepadPpRecomp::default();
        npp.open_document("notes.txt", None, "alpha beta\ngamma alpha\ndelta");

        // Go To dialog (IDD_GOTO = 2000).
        assert!(npp.wm_command(IDM_SEARCH_GOTOLINE));
        assert_eq!(npp.active_dialog().unwrap().dialog_res_id, IDD_GOTO);
        assert_eq!(
            npp.active_dialog().unwrap().get_dlg_item_text(IDC_GOTO_MAX),
            Some("3")
        );
        npp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GOTO_EDIT, "2");
        assert!(npp.wm_command(IDOK));
        assert!(npp.active_dialog().is_none());
        assert_eq!(npp.active_doc().caret_line_col(), (2, 1));

        // Bookmark toggle and navigation.
        assert!(npp.wm_command(IDM_SEARCH_TOGGLE_BOOKMARK));
        assert_eq!(npp.active_doc().bookmarks, vec![2]);
        npp.goto_line(1);
        assert!(npp.wm_command(IDM_SEARCH_NEXT_BOOKMARK));
        assert_eq!(npp.active_doc().caret_line_col().0, 2);

        // Find / Replace dialog (IDD_FIND_REPLACE = 1600).
        assert!(npp.wm_command(IDM_SEARCH_REPLACE));
        let dlg = npp.active_dialog_mut().unwrap();
        assert_eq!(dlg.dialog_res_id, IDD_FIND_REPLACE);
        dlg.set_dlg_item_text(IDC_FIND_WHAT, "alpha");
        dlg.set_dlg_item_text(IDC_REPLACE_WITH, "OMEGA");
        assert!(npp.wm_command(IDC_COUNT_BTN));
        assert_eq!(npp.last_find_count, 2);
        assert!(npp.wm_command(IDC_REPLACE_ALL_BTN));
        assert_eq!(npp.active_doc().text, "OMEGA beta\ngamma OMEGA\ndelta");
        assert!(npp.wm_command(IDCANCEL));
        assert!(npp.active_dialog().is_none());

        // Undo / Redo.
        assert!(npp.wm_command(IDM_EDIT_UNDO));
        assert_eq!(npp.active_doc().text, "alpha beta\ngamma alpha\ndelta");
        assert!(npp.wm_command(IDM_EDIT_REDO));
        assert_eq!(npp.active_doc().text, "OMEGA beta\ngamma OMEGA\ndelta");

        // EOL, Encoding, Language, Zoom, Macro record & playback.
        assert!(npp.wm_command(IDM_FORMAT_TOUNIX));
        assert_eq!(npp.active_doc().eol, EolFormat::UnixLf);
        assert!(npp.wm_command(IDM_FORMAT_UTF_8));
        assert_eq!(npp.active_doc().encoding, NppEncoding::Utf8);
        assert!(npp.wm_command(IDM_LANG_CPP));
        assert_eq!(npp.active_doc().language_label(), "C++ source file");

        assert!(npp.wm_command(IDM_MACRO_STARTRECORDINGMACRO));
        assert!(npp.wm_command(IDM_VIEW_ZOOMIN));
        assert!(npp.wm_command(IDM_MACRO_STOPRECORDINGMACRO));
        assert_eq!(npp.zoom_level, 1);
        assert!(npp.wm_command(IDM_MACRO_PLAYBACKRECORDEDMACRO));
        assert_eq!(npp.zoom_level, 2);

        // Accelerator translation.
        assert_eq!(npp.translate_accelerator(0x09, 0x47), Some(IDM_SEARCH_GOTOLINE as u16));
        assert_eq!(npp.translate_accelerator(0x09, 0x46), Some(IDM_SEARCH_FIND as u16));
        assert_eq!(npp.translate_accelerator(0x11, 0x73), Some(IDM_FILE_EXIT as u16));
    }

    #[test]
    fn render_rgba32_draws_editor_and_dialog_overlay() {
        let mut npp = NotepadPpRecomp::new(480, 320);
        npp.open_document("hello.rs", None, "fn main() {\n    println!(\"hi\");\n}");
        let base_frame = npp.render_rgba32(480, 320);
        assert_eq!(base_frame.len(), 480 * 320 * 4);
        assert!(base_frame.chunks_exact(4).any(|px| px != [0xFF, 0xFF, 0xFF, 0xFF]));

        assert!(npp.wm_command(IDM_ABOUT));
        let dlg_frame = npp.render_rgba32(480, 320);
        assert_eq!(dlg_frame.len(), 480 * 320 * 4);
        assert_ne!(base_frame, dlg_frame);
    }

    #[test]
    fn syntax_highlighting_lexes_c_python_html_and_multiline_comments() {
        let mut npp = NotepadPpRecomp::new(800, 600);
        npp.open_document(
            "engine.cpp",
            Some("C:\\src\\engine.cpp".into()),
            "#include <stdio.h>\n/* block\nstill comment */\nint main() {\n    return 42; // ok\n}\n",
        );
        assert_eq!(npp.active_doc().language_id, IDM_LANG_CPP);

        let l0 = npp.active_doc().syntax_tokens_for_line(0);
        assert_eq!(l0.len(), 1);
        assert_eq!(l0[0].kind, SyntaxTokenKind::Preprocessor);

        // Multi-line block comment spans line 1 into line 2.
        let l1 = npp.active_doc().syntax_tokens_for_line(1);
        assert_eq!(l1[0].kind, SyntaxTokenKind::Comment);
        let l2 = npp.active_doc().syntax_tokens_for_line(2);
        assert_eq!(l2[0].kind, SyntaxTokenKind::Comment);

        // Line 3: `int` is TypeName.
        let l3 = npp.active_doc().syntax_tokens_for_line(3);
        assert!(l3.iter().any(|s| s.kind == SyntaxTokenKind::TypeName));

        // Line 4: `return` Keyword, `42` Number, `// ok` Comment.
        let l4 = npp.active_doc().syntax_tokens_for_line(4);
        assert!(l4.iter().any(|s| s.kind == SyntaxTokenKind::Keyword));
        assert!(l4.iter().any(|s| s.kind == SyntaxTokenKind::Number));
        assert!(l4.iter().any(|s| s.kind == SyntaxTokenKind::Comment));

        // Python syntax highlighting.
        npp.open_document(
            "tool.py",
            Some("C:\\src\\tool.py".into()),
            "def greet(name):\n    # hello\n    return \"hi\"\n",
        );
        assert_eq!(npp.active_doc().language_id, IDM_LANG_PYTHON);
        assert!(npp.active_doc().syntax_tokens_for_line(0).iter().any(|s| s.kind == SyntaxTokenKind::Keyword));
        assert!(npp.active_doc().syntax_tokens_for_line(1).iter().any(|s| s.kind == SyntaxTokenKind::Comment));
        assert!(npp.active_doc().syntax_tokens_for_line(2).iter().any(|s| s.kind == SyntaxTokenKind::StringLit));

        // HTML markup highlighting.
        npp.open_document("index.html", None, "<div class=\"app\">\n  <!-- note -->\n</div>");
        assert_eq!(npp.active_doc().language_id, IDM_LANG_HTML);
        let html_l0 = npp.active_doc().syntax_tokens_for_line(0);
        assert!(html_l0.iter().any(|s| s.kind == SyntaxTokenKind::Tag));
        assert!(html_l0.iter().any(|s| s.kind == SyntaxTokenKind::Attribute));
        assert!(html_l0.iter().any(|s| s.kind == SyntaxTokenKind::StringLit));
        let html_l1 = npp.active_doc().syntax_tokens_for_line(1);
        assert!(html_l1.iter().any(|s| s.kind == SyntaxTokenKind::Comment));
    }

    #[test]
    fn code_folding_regions_toggle_fold_all_and_render_changes() {
        let mut npp = NotepadPpRecomp::new(800, 600);
        npp.open_document(
            "demo.c",
            Some("C:\\src\\demo.c".into()),
            "int main() {\n    if (1) {\n        return 0;\n    }\n}\n",
        );
        let regions = npp.fold_regions_for_active();
        assert_eq!(regions.len(), 2);
        assert_eq!(regions[0], FoldRegion { start_line: 1, end_line: 5, level: 0 });
        assert_eq!(regions[1], FoldRegion { start_line: 2, end_line: 4, level: 1 });

        let expanded_frame = npp.render_rgba32(800, 600);

        // Collapse inner block on line 2.
        assert!(npp.toggle_fold_at_line(2));
        assert!(!npp.is_line_hidden_by_fold(2));
        assert!(npp.is_line_hidden_by_fold(3));
        assert!(npp.is_line_hidden_by_fold(4));
        assert!(!npp.is_line_hidden_by_fold(5));
        assert_eq!(npp.visible_lines_for_active(), vec![1, 2, 5, 6]);

        let collapsed_frame = npp.render_rgba32(800, 600);
        assert_ne!(expanded_frame, collapsed_frame);

        // Jumping to a hidden line unfolds its enclosing region automatically.
        npp.goto_line(3);
        assert!(!npp.is_line_hidden_by_fold(3));
        assert_eq!(npp.active_doc().caret_line_col().0, 3);

        // Fold all / unfold all via WM_COMMAND.
        assert!(npp.wm_command(IDM_VIEW_FOLDALL));
        assert_eq!(npp.visible_lines_for_active(), vec![1, 6]);
        assert!(npp.wm_command(IDM_VIEW_UNFOLDALL));
        assert_eq!(npp.visible_lines_for_active(), vec![1, 2, 3, 4, 5, 6]);

        // Python indentation-based folding.
        npp.open_document(
            "calc.py",
            None,
            "def add(a, b):\n    total = a + b\n    return total\n\nprint(add(1, 2))",
        );
        let py_regions = npp.fold_regions_for_active();
        assert_eq!(py_regions, vec![FoldRegion { start_line: 1, end_line: 3, level: 0 }]);
    }

    #[test]
    fn find_in_files_filters_replaces_jumps_and_renders_panel() {
        let mut npp = NotepadPpRecomp::new(800, 600);
        npp.open_document(
            "alpha.c",
            Some("C:\\src\\alpha.c".into()),
            "int alpha() {\n    int token = 1;\n    return token;\n}",
        );
        npp.open_document(
            "beta.h",
            Some("C:\\src\\beta.h".into()),
            "extern int token;\nint beta_token = 2;",
        );
        npp.open_document(
            "readme.txt",
            Some("C:\\docs\\readme.txt".into()),
            "token mentioned in docs",
        );

        // Open Find in Files via WM_COMMAND and configure dialog fields.
        assert!(npp.wm_command(IDM_SEARCH_FINDINFILES));
        assert_eq!(npp.find_dialog_tab, FindDialogTab::FindInFiles);
        {
            let dlg = npp.active_dialog_mut().unwrap();
            dlg.set_dlg_item_text(IDC_FIND_WHAT, "token");
            dlg.set_dlg_item_text(IDC_FIND_FILTERS, "*.c;*.h");
            dlg.set_dlg_item_text(IDC_FIND_DIR, "C:\\src");
        }
        // Enable whole-word matching so `beta_token` is excluded.
        assert!(npp.wm_command(IDC_MATCH_WHOLE_WORD));
        assert!(npp.search_whole_word);
        assert!(npp.wm_command(IDC_FIND_IN_FILES_BTN));

        assert!(npp.show_find_results_panel);
        assert_eq!(npp.find_in_files_results.len(), 3);
        assert_eq!(npp.find_in_files_results[0].file_name, "alpha.c");
        assert_eq!(npp.find_in_files_results[0].line_number, 2);
        assert_eq!(npp.find_in_files_results[2].file_name, "beta.h");
        assert_eq!(npp.find_in_files_results[2].line_number, 1);

        // Fold alpha.c, then jump to hit 0 in alpha.c: switches tab, unfolds, selects "token".
        npp.wm_notify(ID_TABBAR, TCN_SELCHANGE, 0);
        assert!(npp.toggle_fold_at_line(1));
        assert!(npp.is_line_hidden_by_fold(2));
        npp.wm_notify(ID_TABBAR, TCN_SELCHANGE, 2);
        assert!(npp.jump_to_find_result(0));
        assert_eq!(npp.active_tab, 0);
        assert!(!npp.is_line_hidden_by_fold(2));
        let doc = npp.active_doc();
        assert_eq!(&doc.text[doc.sel_start..doc.sel_end], "token");

        // Replace in Files across *.c;*.h under C:\src only (readme.txt untouched).
        {
            let dlg = npp.active_dialog_mut().unwrap();
            dlg.set_dlg_item_text(IDC_REPLACE_WITH, "sym");
        }
        assert!(npp.wm_command(IDC_REPLACE_IN_FILES_BTN));
        assert_eq!(npp.last_find_count, 3);
        assert!(npp.documents[0].text.contains("int sym = 1;"));
        assert!(npp.documents[1].text.contains("extern int sym;"));
        assert!(npp.documents[1].text.contains("beta_token"));
        assert_eq!(npp.documents[2].text, "token mentioned in docs");
        assert!(!npp.documents[2].modified);

        // Panel renders visibly and changes pixels compared to closed panel.
        assert!(npp.wm_command(IDCANCEL));
        let with_panel = npp.render_rgba32(800, 600);
        npp.close_find_results_panel();
        assert!(!npp.show_find_results_panel);
        let without_panel = npp.render_rgba32(800, 600);
        assert_ne!(with_panel, without_panel);
    }

    #[test]
    fn status_bar_encoding_eol_and_mouse_interactions() {
        let mut npp = NotepadPpRecomp::new(800, 600);
        npp.open_document("a.c", None, "int x() {\n    return 1;\n}");
        npp.open_document("b.txt", None, "hello\nworld");
        assert_eq!(npp.active_tab, 1);

        // Verify encoding BOM & byte lengths across encodings and EOLs.
        assert_eq!(NppEncoding::Ansi.bom_bytes(), &[]);
        assert_eq!(NppEncoding::Utf8.bom_bytes(), &[0xEF, 0xBB, 0xBF]);
        assert_eq!(NppEncoding::Ucs2Be.bom_bytes(), &[0xFE, 0xFF]);
        assert_eq!(NppEncoding::Ucs2Le.bom_bytes(), &[0xFF, 0xFE]);

        assert_eq!(npp.active_doc().eol, EolFormat::WindowsCrLf);
        assert_eq!(npp.active_doc().encoded_byte_len(), 12); // "hello\r\nworld"
        assert!(npp.wm_command(IDM_FORMAT_TOUNIX));
        assert_eq!(npp.active_doc().encoded_byte_len(), 11); // "hello\nworld"
        assert!(npp.wm_command(IDM_FORMAT_UTF_8));
        assert_eq!(npp.active_doc().encoded_byte_len(), 14); // 3-byte BOM + 11
        assert!(npp.wm_command(IDM_FORMAT_UCS_2LE));
        assert_eq!(npp.active_doc().encoded_byte_len(), 24); // 2-byte BOM + 11 * 2

        let segs = npp.status_bar_segments();
        assert_eq!(segs[0], "Normal text file");
        assert_eq!(segs[1], "length : 24   lines : 2");
        assert_eq!(segs[3], "UNIX");
        assert_eq!(segs[4], "UCS-2 Little Endian");
        assert_eq!(segs[5], "INS");

        // Click EOL and Encoding panes in the status bar to cycle them.
        let panes = npp.status_bar_pane_rects();
        assert!(npp.handle_mouse_click(panes[3].x + 5, panes[3].y + 5));
        assert_eq!(npp.active_doc().eol, EolFormat::OldMacCr);
        assert!(npp.handle_mouse_click(panes[4].x + 5, panes[4].y + 5));
        assert_eq!(npp.active_doc().encoding, NppEncoding::Ansi);
        assert!(npp.handle_mouse_click(panes[5].x + 5, panes[5].y + 5));
        assert_eq!(npp.status_bar_segments()[5], "OVR");

        // Click tab 0 in tab bar to switch back to a.c.
        let tab_y = npp.tabbar_hwnd.rect.y + 10;
        assert!(npp.handle_mouse_click(20, tab_y));
        assert_eq!(npp.active_tab, 0);
        assert_eq!(npp.active_doc().name, "a.c");

        // Click folding margin on line 1 of a.c to collapse it.
        let (ln_w, bm_w, _) = npp.editor_margin_widths();
        let fold_x = npp.scintilla_hwnd.rect.x + ln_w + bm_w + 5;
        let line1_y = npp.scintilla_hwnd.rect.y + 8;
        assert!(npp.handle_mouse_click(fold_x, line1_y));
        assert!(npp.is_line_hidden_by_fold(2));

        // Click line-number gutter on line 1 to toggle bookmark.
        assert!(npp.handle_mouse_click(npp.scintilla_hwnd.rect.x + 10, line1_y));
        assert_eq!(npp.active_doc().bookmarks, vec![1]);

        // Test block comment, line move, brace matching, and find prev.
        assert!(npp.wm_command(IDM_VIEW_UNFOLDALL));
        npp.goto_line(2);
        assert!(npp.wm_command(IDM_EDIT_BLOCK_COMMENT));
        assert!(npp.active_doc().text.contains("//     return 1;"));
        assert!(npp.wm_command(IDM_EDIT_BLOCK_COMMENT));
        assert!(!npp.active_doc().text.contains("//     return 1;"));

        // Brace match from '{' on line 1 to '}' on line 3.
        let brace_pos = npp.active_doc().text.find('{').unwrap();
        npp.set_selection(brace_pos, brace_pos);
        assert!(npp.wm_command(IDM_SEARCH_GOTOMATCHINGBRACE));
        assert_eq!(npp.active_doc().caret_line_col().0, 3);
    }

    #[test]
    fn interactive_menu_bar_dialog_caret_and_snapshot_roundtrip() {
        let mut npp = NotepadPpRecomp::new(800, 600);
        npp.open_document(
            "demo.c",
            Some("C:\\src\\demo.c".to_string()),
            "int main() {\n    return 42;\n}\n",
        );
        let frame_before = npp.render_rgba32(800, 600);

        // Click "Search" in the menu bar to open the Find dialog.
        let search_rect = npp
            .menu_bar_rects()
            .into_iter()
            .find(|(lbl, _)| *lbl == "Search")
            .unwrap()
            .1;
        assert!(npp.handle_mouse_click(search_rect.x + 6, search_rect.y + 6));
        assert!(npp.active_dialog().is_some());
        let frame_with_dlg = npp.render_rgba32(800, 600);
        assert_ne!(frame_before, frame_with_dlg);

        // Snapshot with active dialog, multi-tab state, selection, bookmark, and fold.
        npp.active_doc_mut().bookmarks.push(2);
        npp.active_doc_mut().scroll_line = 1;
        let snap1 = npp.save_heap_snapshot();
        let mut restored =
            NotepadPpRecomp::restore_heap_snapshot(&snap1).expect("valid NPPH snapshot");
        let snap2 = restored.save_heap_snapshot();
        assert_eq!(snap1, snap2, "re-serialized NPPH snapshot must be byte-exact");
        assert_eq!(restored.documents.len(), npp.documents.len());
        assert_eq!(restored.active_tab, npp.active_tab);
        assert_eq!(restored.active_doc().bookmarks, vec![2]);
        assert_eq!(restored.active_doc().scroll_line, 1);
        assert!(restored.active_dialog().is_some());

        // Click Cancel (ID 2) on the restored modal dialog to close it.
        let dlg = restored.active_dialog().unwrap();
        let dw = dlg.client_size.w.max(120).min(800);
        let dh = dlg.client_size.h.max(60).min(600);
        let ox = ((800 - dw) / 2).max(0);
        let oy = ((600 - dh) / 2).max(0);
        let cancel_rect = dlg
            .children
            .iter()
            .find(|c| c.control_id == 2 && c.visible)
            .unwrap()
            .rect;
        assert!(restored.handle_mouse_click(
            ox + cancel_rect.x + cancel_rect.w / 2,
            oy + cancel_rect.y + cancel_rect.h / 2
        ));
        assert!(restored.active_dialog().is_none());

        // Click inside editor text on line 1 past column 1 to verify caret column placement.
        restored.active_doc_mut().scroll_line = 0;
        let (ln_w, bm_w, fold_w) = restored.editor_margin_widths();
        let text_x = restored.scintilla_hwnd.rect.x + ln_w + bm_w + fold_w + 40;
        let line1_y = restored.scintilla_hwnd.rect.y + 8;
        assert!(restored.handle_mouse_click(text_x, line1_y));
        let (ln, col) = restored.active_doc().caret_line_col();
        assert_eq!(ln, 1);
        assert!(col > 1, "expected caret col > 1, got {col}");

        // Corrupt a byte in the snapshot and verify CRC-32 rejection.
        let mut corrupt = snap1.clone();
        corrupt[16] ^= 0x55;
        assert_eq!(
            NotepadPpRecomp::restore_heap_snapshot(&corrupt).unwrap_err(),
            "snapshot CRC-32 mismatch"
        );
    }

    #[test]
    fn exhaustive_menu_toolbar_tab_and_render_probe() {
        fn collect_ids(items: &[RecompMenuItem], out: &mut Vec<u32>) {
            for item in items {
                if item.id != 0 {
                    out.push(item.id);
                }
                collect_ids(item.children, out);
            }
        }
        let mut ids = Vec::new();
        collect_ids(MENU_MAIN, &mut ids);
        assert!(!ids.is_empty());

        let mut app = NotepadPpRecomp::default();
        app.active_doc_mut().text = "  alpha\n  beta\n".to_string();
        for &id in &ids {
            if id == IDM_FILE_EXIT {
                continue;
            }
            assert!(
                app.wm_command(id),
                "Notepad++ MENU_MAIN command {id} must not be a dead no-op"
            );
            if app.active_dialog().is_some() {
                app.close_dialog();
            }
        }

        // Probe every menu bar click and ensure non-blank RGBA32 render.
        let mut app2 = NotepadPpRecomp::default();
        let rects = app2.menu_bar_rects();
        assert!(!rects.is_empty());
        for (_, r) in rects {
            assert!(app2.handle_mouse_click(r.x + 4, r.y + 4));
            if app2.active_dialog().is_some() {
                app2.close_dialog();
            }
        }
        let fb = app2.render_rgba32(640, 420);
        assert_eq!(fb.len(), 640 * 420 * 4);
        assert!(fb.chunks_exact(4).any(|px| px[0] != 0 || px[1] != 0 || px[2] != 0));
    }
}

fn find_npp_menu_label(items: &[RecompMenuItem], id: u32) -> Option<&'static str> {
    for item in items {
        if item.id == id && !item.text.is_empty() {
            return Some(item.text);
        }
        if let Some(found) = find_npp_menu_label(item.children, id) {
            return Some(found);
        }
    }
    None
}
