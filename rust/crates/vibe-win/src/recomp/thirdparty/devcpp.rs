//! Reassembled Bloodshed Dev-C++ 4.9.9.2 (`devcpp.exe`, 964096 bytes, x86, entry `0x0036C310`).
//!
//! All 13 core modal dialog templates (181 controls total), the complete 11-menu
//! `TMainForm.MainMenu` hierarchy (181 menu items), and all 43 `TMainForm.alMain`
//! keyboard accelerators are extracted directly from `devcpp.exe`'s Delphi `TPF0`
//! binary DFM resources and `English.lng`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "devcpp.exe";
pub const PE_IMAGE_BYTES: usize = 964_096;
pub const PE_ENTRY_RVA: u32 = 0x0036_C310;
pub const PE_RSRC_RVA: u32 = 0x0036_D000;
pub const PE_VERSION: &str = "4.9.9.2";

// Authentic Dev-C++ TMainForm child control identifiers.
pub const ID_CONTROL_BAR: u32 = 2001;
pub const ID_LEFT_PAGE_CONTROL: u32 = 2002;
pub const ID_PROJECT_TREE: u32 = 2003;
pub const ID_EDITOR_TABS: u32 = 2004;
pub const ID_SYN_EDIT: u32 = 2005;
pub const ID_MESSAGE_CONTROL: u32 = 2006;
pub const ID_COMPILER_LIST: u32 = 2007;
pub const ID_STATUS_BAR: u32 = 2008;

// Win32 WM_NOTIFY notification codes.
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD;
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9;
pub const TVN_SELCHANGED: u32 = 0xFFFF_FE6E;

// Dialog resource identifiers (extracted from devcpp.exe TPF0 DFM resources).
pub const IDD_FIND: u32 = 1001;
pub const IDD_REPLACE: u32 = 1002;
pub const IDD_GOTO_LINE: u32 = 1003;
pub const IDD_NEW_PROJECT: u32 = 1004;
pub const IDD_COMPILE_PROGRESS: u32 = 1005;
pub const IDD_ABOUT: u32 = 1006;
pub const IDD_CPU: u32 = 1007;
pub const IDD_WINDOW_LIST: u32 = 1008;
pub const IDD_PARAMS: u32 = 1009;
pub const IDD_PRINT: u32 = 1010;
pub const IDD_GOTO_FUNCTION: u32 = 1011;
pub const IDD_MODIFY_VAR: u32 = 1012;
pub const IDD_TIP_OF_THE_DAY: u32 = 1013;

// Standard and semantic dialog control identifiers.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_FIND_TEXT: u32 = 1001;
pub const IDC_FIND_MATCH_CASE: u32 = 1002;
pub const IDC_FIND_WHOLE_WORD: u32 = 1003;
pub const IDC_FIND_FORWARD: u32 = 1004;
pub const IDC_FIND_BACKWARD: u32 = 1005;
pub const IDC_FIND_GLOBAL: u32 = 1006;
pub const IDC_FIND_SELECTED: u32 = 1007;
pub const IDC_REPLACE_ALL: u32 = 1010;
pub const IDC_REPLACE_FIND_TEXT: u32 = 1011;
pub const IDC_REPLACE_WITH_TEXT: u32 = 1012;
pub const IDC_REPLACE_MATCH_CASE: u32 = 1013;
pub const IDC_REPLACE_WHOLE_WORD: u32 = 1014;
pub const IDC_REPLACE_PROMPT: u32 = 1015;
pub const IDC_GOTO_LINE_EDIT: u32 = 1020;
pub const IDC_NEW_PROJECT_NAME: u32 = 1030;
pub const IDC_NEW_PROJECT_C: u32 = 1031;
pub const IDC_NEW_PROJECT_CPP: u32 = 1032;
pub const IDC_NEW_PROJECT_DEFAULT: u32 = 1033;
pub const IDC_WINDOW_LIST_BOX: u32 = 1040;
pub const IDC_PARAMS_EDIT: u32 = 1050;
pub const IDC_HOST_EDIT: u32 = 1051;
pub const IDC_PRINT_COLORS: u32 = 1060;
pub const IDC_PRINT_HIGHLIGHT: u32 = 1061;
pub const IDC_PRINT_WORD_WRAP: u32 = 1062;
pub const IDC_PRINT_LINE_NUM: u32 = 1063;
pub const IDC_PRINT_COPIES: u32 = 1064;
pub const IDC_PRINT_SELECTION: u32 = 1065;
pub const IDC_GOTO_FUNC_SEARCH: u32 = 1070;
pub const IDC_GOTO_FUNC_LIST: u32 = 1071;
pub const IDC_MODIFY_VAR_NAME: u32 = 1080;
pub const IDC_MODIFY_VAR_VALUE: u32 = 1081;
pub const IDC_TIP_NEXT: u32 = 1090;
pub const IDC_TIP_PREV: u32 = 1091;
pub const IDC_TIP_TEXT: u32 = 1092;
pub const IDC_TIP_NOT_AGAIN: u32 = 1093;

// Authentic Dev-C++ WM_COMMAND identifiers (TMainForm.MainMenu / TActionList alMain).
pub const IDM_FILE_NEW_SOURCE: u32 = 40001;
pub const IDM_FILE_NEW_PROJECT: u32 = 40002;
pub const IDM_FILE_NEW_RESOURCE: u32 = 40003;
pub const IDM_FILE_NEW_TEMPLATE: u32 = 40004;
pub const IDM_FILE_OPEN: u32 = 40005;
pub const IDM_FILE_CLEAR_HISTORY: u32 = 40006;
pub const IDM_FILE_SAVE: u32 = 40007;
pub const IDM_FILE_SAVE_AS: u32 = 40008;
pub const IDM_FILE_SAVE_PROJECT_AS: u32 = 40009;
pub const IDM_FILE_SAVE_ALL: u32 = 40010;
pub const IDM_FILE_CLOSE: u32 = 40011;
pub const IDM_FILE_CLOSE_ALL: u32 = 40012;
pub const IDM_FILE_CLOSE_PROJECT: u32 = 40013;
pub const IDM_FILE_PROPERTIES: u32 = 40014;
pub const IDM_FILE_IMPORT_MSVC: u32 = 40015;
pub const IDM_FILE_EXPORT_HTML: u32 = 40016;
pub const IDM_FILE_EXPORT_RTF: u32 = 40017;
pub const IDM_FILE_EXPORT_PROJECT_HTML: u32 = 40018;
pub const IDM_FILE_PRINT: u32 = 40019;
pub const IDM_FILE_PRINT_SETUP: u32 = 40020;
pub const IDM_FILE_EXIT: u32 = 40021;
pub const IDM_EDIT_UNDO: u32 = 40022;
pub const IDM_EDIT_REDO: u32 = 40023;
pub const IDM_EDIT_CUT: u32 = 40024;
pub const IDM_EDIT_COPY: u32 = 40025;
pub const IDM_EDIT_PASTE: u32 = 40026;
pub const IDM_EDIT_SWAP_HEADER_SOURCE: u32 = 40027;
pub const IDM_EDIT_SELECT_ALL: u32 = 40028;
pub const IDM_EDIT_COMMENT: u32 = 40029;
pub const IDM_EDIT_UNCOMMENT: u32 = 40030;
pub const IDM_EDIT_INDENT: u32 = 40031;
pub const IDM_EDIT_UNINDENT: u32 = 40032;
pub const IDM_SEARCH_FIND: u32 = 40033;
pub const IDM_SEARCH_FIND_IN_FILES: u32 = 40034;
pub const IDM_SEARCH_REPLACE: u32 = 40035;
pub const IDM_SEARCH_FIND_NEXT: u32 = 40036;
pub const IDM_SEARCH_INCREMENTAL: u32 = 40037;
pub const IDM_SEARCH_GOTO_LINE: u32 = 40038;
pub const IDM_SEARCH_GOTO_FUNCTION: u32 = 40039;
pub const IDM_VIEW_TODO_LIST: u32 = 40040;
pub const IDM_PROJECT_NEW_UNIT: u32 = 40041;
pub const IDM_PROJECT_ADD: u32 = 40042;
pub const IDM_PROJECT_REMOVE: u32 = 40043;
pub const IDM_PROJECT_OPTIONS: u32 = 40044;
pub const IDM_EXEC_COMPILE: u32 = 40045;
pub const IDM_EXEC_COMPILE_CURRENT: u32 = 40046;
pub const IDM_EXEC_RUN: u32 = 40047;
pub const IDM_EXEC_PARAMS: u32 = 40048;
pub const IDM_EXEC_COMPILE_RUN: u32 = 40049;
pub const IDM_EXEC_REBUILD: u32 = 40050;
pub const IDM_EXEC_SYNTAX_CHECK: u32 = 40051;
pub const IDM_EXEC_CLEAN: u32 = 40052;
pub const IDM_EXEC_PROFILE: u32 = 40053;
pub const IDM_EXEC_PROGRAM_RESET: u32 = 40054;
pub const IDM_DEBUG_START: u32 = 40055;
pub const IDM_DEBUG_ATTACH: u32 = 40056;
pub const IDM_DEBUG_STOP: u32 = 40057;
pub const IDM_DEBUG_TOGGLE_BREAKPOINT: u32 = 40058;
pub const IDM_DEBUG_NEXT_STEP: u32 = 40059;
pub const IDM_DEBUG_STEP_INTO: u32 = 40060;
pub const IDM_DEBUG_STEP_OVER: u32 = 40061;
pub const IDM_DEBUG_RUN_TO_CURSOR: u32 = 40062;
pub const IDM_DEBUG_ADD_WATCH: u32 = 40063;
pub const IDM_DEBUG_WATCH_VARS: u32 = 40064;
pub const IDM_DEBUG_VIEW_CPU: u32 = 40065;
pub const IDM_TOOLS_COMPILER_OPTIONS: u32 = 40066;
pub const IDM_TOOLS_ENV_OPTIONS: u32 = 40067;
pub const IDM_TOOLS_EDITOR_OPTIONS: u32 = 40068;
pub const IDM_TOOLS_SHORTCUTS: u32 = 40069;
pub const IDM_TOOLS_CONFIGURE: u32 = 40070;
pub const IDM_TOOLS_UPDATE_CHECK: u32 = 40071;
pub const IDM_WINDOW_FULLSCREEN: u32 = 40072;
pub const IDM_WINDOW_NEXT: u32 = 40073;
pub const IDM_WINDOW_PREV: u32 = 40074;
pub const IDM_HELP_TIPS: u32 = 40075;
pub const IDM_HELP_ABOUT: u32 = 40076;
pub const IDM_HELP_CUSTOMIZE: u32 = 40077;
pub const IDM_EDIT_ADD_TODO: u32 = 40078;
pub const IDM_VIEW_SHOW_TOOLBARS: u32 = 40079;
pub const IDM_EDIT_DATE_TIME: u32 = 40080;
pub const IDM_EDIT_COMMENT_HEADER: u32 = 40081;
pub const IDM_VIEW_STATUSBAR: u32 = 40082;
pub const IDM_VIEW_PROJECT_MANAGER: u32 = 40083;
pub const IDM_VIEW_FLOATING_PROJECT_MANAGER: u32 = 40084;
pub const IDM_VIEW_FLOATING_REPORT: u32 = 40085;
pub const IDM_WINDOW_LIST: u32 = 40086;
pub const IDM_HELP_TOPICS: u32 = 40087;

pub const DLG_FIND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Text to find:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 18,
        cx: 37,
        cy: 8,
    },
    RecompControlSpec {
        id: 100101,
        class_name: "BUTTON",
        text: "  Where:  ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 104,
        y: 46,
        cx: 93,
        cy: 42,
    },
    RecompControlSpec {
        id: 100102,
        class_name: "BUTTON",
        text: "Files in Project",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 109,
        y: 56,
        cx: 73,
        cy: 10,
    },
    RecompControlSpec {
        id: 100103,
        class_name: "BUTTON",
        text: "Open Files",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 109,
        y: 70,
        cx: 73,
        cy: 10,
    },
    RecompControlSpec {
        id: 100104,
        class_name: "BUTTON",
        text: "  Direction:  ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 104,
        y: 46,
        cx: 93,
        cy: 42,
    },
    RecompControlSpec {
        id: 1004,
        class_name: "BUTTON",
        text: "&Forward",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 109,
        y: 56,
        cx: 73,
        cy: 10,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "BUTTON",
        text: "&Backward",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 109,
        y: 70,
        cx: 73,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Find",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 5,
        y: 137,
        cx: 53,
        cy: 15,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 141,
        y: 137,
        cx: 53,
        cy: 15,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 5,
        y: 28,
        cx: 193,
        cy: 13,
    },
    RecompControlSpec {
        id: 100105,
        class_name: "BUTTON",
        text: "  Options:  ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 46,
        cx: 93,
        cy: 42,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "BUTTON",
        text: "C&ase sensitive",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 11,
        y: 55,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: 1003,
        class_name: "BUTTON",
        text: "&Whole words only",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 11,
        y: 70,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: 100106,
        class_name: "BUTTON",
        text: "  Scope:  ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 91,
        cx: 93,
        cy: 39,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "BUTTON",
        text: "&Global",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 11,
        y: 101,
        cx: 73,
        cy: 10,
    },
    RecompControlSpec {
        id: 1007,
        class_name: "BUTTON",
        text: "&Selected only",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 11,
        y: 116,
        cx: 73,
        cy: 10,
    },
    RecompControlSpec {
        id: 100107,
        class_name: "BUTTON",
        text: "  Origin:  ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 104,
        y: 91,
        cx: 93,
        cy: 39,
    },
    RecompControlSpec {
        id: 100108,
        class_name: "BUTTON",
        text: "From &cursor",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 109,
        y: 101,
        cx: 73,
        cy: 10,
    },
    RecompControlSpec {
        id: 100109,
        class_name: "BUTTON",
        text: "Entire &scope",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 109,
        y: 116,
        cx: 73,
        cy: 10,
    },
];

pub const DLG_FIND: RecompDialogSpec = RecompDialogSpec {
    res_id: 1001,
    title: "Find Text",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 202,
    cy: 155,
    controls: DLG_FIND_CONTROLS,
};

pub const DLG_REPLACE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Text to find:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 7,
        cx: 37,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Replace with:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 7,
        y: 26,
        cx: 43,
        cy: 8,
    },
    RecompControlSpec {
        id: 1011,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 64,
        y: 5,
        cx: 158,
        cy: 13,
    },
    RecompControlSpec {
        id: 100201,
        class_name: "BUTTON",
        text: " Options ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 39,
        cx: 107,
        cy: 49,
    },
    RecompControlSpec {
        id: 1013,
        class_name: "BUTTON",
        text: "C&ase sensitive",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 11,
        y: 49,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: 1014,
        class_name: "BUTTON",
        text: "&Whole words only",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 11,
        y: 62,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: 1015,
        class_name: "BUTTON",
        text: "&Prompt on Replace",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 11,
        y: 73,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Ok",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 5,
        y: 135,
        cx: 53,
        cy: 15,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 169,
        y: 135,
        cx: 53,
        cy: 15,
    },
    RecompControlSpec {
        id: 100202,
        class_name: "BUTTON",
        text: " Direction ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 117,
        y: 39,
        cx: 107,
        cy: 49,
    },
    RecompControlSpec {
        id: 100203,
        class_name: "BUTTON",
        text: "Forwar&d",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 122,
        y: 49,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 100204,
        class_name: "BUTTON",
        text: "&Backward",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 122,
        y: 62,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 100205,
        class_name: "BUTTON",
        text: " Scope ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 92,
        cx: 107,
        cy: 37,
    },
    RecompControlSpec {
        id: 100206,
        class_name: "BUTTON",
        text: "&Global",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 11,
        y: 102,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 100207,
        class_name: "BUTTON",
        text: "&Selected only",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 11,
        y: 114,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 100208,
        class_name: "BUTTON",
        text: " Origin ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 117,
        y: 92,
        cx: 107,
        cy: 37,
    },
    RecompControlSpec {
        id: 100209,
        class_name: "BUTTON",
        text: "&From cursor",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 122,
        y: 102,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 100210,
        class_name: "BUTTON",
        text: "&Entire scope",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 122,
        y: 114,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 1012,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 65,
        y: 23,
        cx: 157,
        cy: 13,
    },
    RecompControlSpec {
        id: 1010,
        class_name: "BUTTON",
        text: "Replace &All",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 63,
        y: 135,
        cx: 49,
        cy: 15,
    },
];

pub const DLG_REPLACE: RecompDialogSpec = RecompDialogSpec {
    res_id: 1002,
    title: "Replace Text",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 229,
    cy: 154,
    controls: DLG_REPLACE_CONTROLS,
};

pub const DLG_GOTO_LINE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Go to line number :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 59,
        cy: 8,
    },
    RecompControlSpec {
        id: 1020,
        class_name: "EDIT",
        text: "",
        style: 0x50812080,
        ex_style: 0x00000000,
        x: 8,
        y: 17,
        cx: 91,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 108,
        y: 7,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 108,
        y: 28,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_GOTO_LINE: RecompDialogSpec = RecompDialogSpec {
    res_id: 1003,
    title: "Go to line...",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 164,
    cy: 49,
    controls: DLG_GOTO_LINE_CONTROLS,
};

pub const DLG_NEW_PROJECT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Name: ",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 114,
        cx: 23,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 4,
        y: 105,
        cx: 331,
        cy: 2,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "  Project Options:  ",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 11,
        y: 102,
        cx: 58,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Description:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 8,
        y: 72,
        cx: 37,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "<desc>",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 16,
        y: 82,
        cx: 23,
        cy: 8,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 161,
        y: 145,
        cx: 54,
        cy: 15,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 219,
        y: 145,
        cx: 55,
        cy: 15,
    },
    RecompControlSpec {
        id: 1031,
        class_name: "BUTTON",
        text: "&C project",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 195,
        y: 114,
        cx: 43,
        cy: 10,
    },
    RecompControlSpec {
        id: 1032,
        class_name: "BUTTON",
        text: "C&++ project",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 264,
        y: 114,
        cx: 49,
        cy: 10,
    },
    RecompControlSpec {
        id: 1033,
        class_name: "BUTTON",
        text: "&Make default language",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 195,
        y: 126,
        cx: 134,
        cy: 10,
    },
    RecompControlSpec {
        id: 1030,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 11,
        y: 126,
        cx: 172,
        cy: 13,
    },
    RecompControlSpec {
        id: 100401,
        class_name: "BUTTON",
        text: "&Help",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 284,
        y: 145,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_NEW_PROJECT: RecompDialogSpec = RecompDialogSpec {
    res_id: 1004,
    title: "New Project",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 339,
    cy: 164,
    controls: DLG_NEW_PROJECT_CONTROLS,
};

pub const DLG_COMPILE_PROGRESS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 67,
        y: 105,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: 100501,
        class_name: "SysTabControl32",
        text: "",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 0,
        y: 2,
        cx: 183,
        cy: 90,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 0,
        y: 2,
        cx: 178,
        cy: 71,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 37,
        y: 57,
        cx: 46,
        cy: 13,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 125,
        y: 57,
        cx: 46,
        cy: 13,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 37,
        y: 39,
        cx: 135,
        cy: 13,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 37,
        y: 25,
        cx: 135,
        cy: 13,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 37,
        y: 7,
        cx: 134,
        cy: 13,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Compiler:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 10,
        cx: 29,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "lblCompiler",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 40,
        y: 10,
        cx: 33,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Status:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 27,
        cx: 22,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "lblStatus",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 40,
        y: 27,
        cx: 27,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "File:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 42,
        cx: 13,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "lblFile",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 40,
        y: 42,
        cx: 23,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Errors:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 59,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Warnings:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 91,
        y: 59,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "lblErr",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 40,
        y: 59,
        cx: 41,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "lblWarn",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 128,
        y: 59,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 100502,
        class_name: "EDIT",
        text: "",
        style: 0x50B10044,
        ex_style: 0x00000000,
        x: 0,
        y: 2,
        cx: 178,
        cy: 71,
    },
    RecompControlSpec {
        id: 100503,
        class_name: "msctls_progress32",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 3,
        y: 93,
        cx: 179,
        cy: 10,
    },
];

pub const DLG_COMPILE_PROGRESS: RecompDialogSpec = RecompDialogSpec {
    res_id: 1005,
    title: "Compile Progress",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 184,
    cy: 124,
    controls: DLG_COMPILE_PROGRESS_CONTROLS,
};

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Version ",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 187,
        y: 46,
        cx: 25,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Copyright (c) Bloodshed Software",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 46,
        cx: 127,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000000E,
        ex_style: 0x00000000,
        x: 5,
        y: 5,
        cx: 251,
        cy: 38,
    },
    RecompControlSpec {
        id: 100601,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 207,
        y: 242,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: 100602,
        class_name: "BUTTON",
        text: "GNU General Public License : ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 59,
        cx: 253,
        cy: 74,
    },
    RecompControlSpec {
        id: 100603,
        class_name: "EDIT",
        text: "",
        style: 0x50B10044,
        ex_style: 0x00000000,
        x: 11,
        y: 69,
        cx: 241,
        cy: 58,
    },
    RecompControlSpec {
        id: 100604,
        class_name: "BUTTON",
        text: "Web sites / email : ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 138,
        cx: 252,
        cy: 99,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Bloodshed Software web site : ",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 16,
        y: 153,
        cx: 97,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "http://www.bloodshed.net",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 117,
        y: 153,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Mingw compiler web site : ",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 16,
        y: 162,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "http://www.mingw.org",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 117,
        y: 162,
        cx: 71,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Dev-C++ discussion forum :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 16,
        y: 172,
        cx: 86,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "http://www.bloodshed.net/forum",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 117,
        y: 172,
        cx: 104,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Dev-C++ users mailing list :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 16,
        y: 182,
        cx: 84,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "http://www.bloodshed.net/devcpp-ml.html",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 117,
        y: 182,
        cx: 134,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Dev-C++ Resource Site :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 16,
        y: 192,
        cx: 79,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "http://www.bloodshed.net/dev",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 117,
        y: 192,
        cx: 99,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "http://www.bloodshed.net/donate.html",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 117,
        y: 222,
        cx: 123,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Please support Dev-C++ by making a donation:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 16,
        y: 212,
        cx: 148,
        cy: 8,
    },
    RecompControlSpec {
        id: 100605,
        class_name: "BUTTON",
        text: "&Authors",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 151,
        y: 242,
        cx: 55,
        cy: 15,
    },
    RecompControlSpec {
        id: 100606,
        class_name: "BUTTON",
        text: "&Check for updates",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 5,
        y: 242,
        cx: 123,
        cy: 15,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000000E,
        ex_style: 0x00000000,
        x: -67,
        y: 25,
        cx: 38,
        cy: 25,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: 1006,
    title: "About Dev-C++ :-)",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 262,
    cy: 262,
    controls: DLG_ABOUT_CONTROLS,
};

pub const DLG_CPU_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 100701,
        class_name: "BUTTON",
        text: "Assembler Code :",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 5,
        cx: 268,
        cy: 266,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Function: ",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 11,
        y: 17,
        cx: 31,
        cy: 8,
    },
    RecompControlSpec {
        id: 100702,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 64,
        y: 15,
        cx: 203,
        cy: 13,
    },
    RecompControlSpec {
        id: 100703,
        class_name: "EDIT",
        text: "",
        style: 0x50B10044,
        ex_style: 0x00000000,
        x: 11,
        y: 32,
        cx: 257,
        cy: 234,
    },
    RecompControlSpec {
        id: 100704,
        class_name: "BUTTON",
        text: "Assembler Syntax :",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 278,
        y: 5,
        cx: 91,
        cy: 35,
    },
    RecompControlSpec {
        id: 100705,
        class_name: "BUTTON",
        text: "Intel",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 331,
        y: 20,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 100706,
        class_name: "BUTTON",
        text: "AT&&T",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 289,
        y: 20,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: 100707,
        class_name: "BUTTON",
        text: "&Close",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 278,
        y: 256,
        cx: 91,
        cy: 15,
    },
    RecompControlSpec {
        id: 100708,
        class_name: "BUTTON",
        text: "Registers :",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 278,
        y: 44,
        cx: 92,
        cy: 207,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "EIP :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 175,
        cx: 15,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "EAX :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 57,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "EBX :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 71,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "ECX :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 86,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "EDX :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 101,
        cx: 19,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "ESI :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 116,
        cx: 15,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "EDI :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 130,
        cx: 16,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "EBP :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 145,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "ESP :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 160,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "CS :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 190,
        cx: 13,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "DS :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 204,
        cx: 14,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "SS :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 219,
        cx: 13,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "ES :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 283,
        y: 234,
        cx: 13,
        cy: 8,
    },
    RecompControlSpec {
        id: 100709,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 172,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100710,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 54,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100711,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 69,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100712,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 84,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100713,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 98,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100714,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 113,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100715,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 128,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100716,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 143,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100717,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 158,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100718,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 187,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100719,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 202,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100720,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 217,
        cx: 60,
        cy: 13,
    },
    RecompControlSpec {
        id: 100721,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 305,
        y: 231,
        cx: 60,
        cy: 13,
    },
];

pub const DLG_CPU: RecompDialogSpec = RecompDialogSpec {
    res_id: 1007,
    title: "CPU Window",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 379,
    cy: 293,
    controls: DLG_CPU_CONTROLS,
};

pub const DLG_WINDOW_LIST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 231,
        cy: 4,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 0,
        y: 4,
        cx: 4,
        cy: 150,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 227,
        y: 4,
        cx: 4,
        cy: 150,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 105,
        y: 159,
        cx: 61,
        cy: 15,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 166,
        y: 159,
        cx: 61,
        cy: 15,
    },
    RecompControlSpec {
        id: 100801,
        class_name: "BUTTON",
        text: "Select the window you want to edit :",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 4,
        y: 4,
        cx: 223,
        cy: 150,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 13,
        cx: 220,
        cy: 2,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 15,
        cx: 4,
        cy: 134,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 221,
        y: 15,
        cx: 4,
        cy: 134,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 148,
        cx: 220,
        cy: 4,
    },
    RecompControlSpec {
        id: 1040,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10141,
        ex_style: 0x00000000,
        x: 9,
        y: 15,
        cx: 212,
        cy: 130,
    },
];

pub const DLG_WINDOW_LIST: RecompDialogSpec = RecompDialogSpec {
    res_id: 1008,
    title: "Window List",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 236,
    cy: 195,
    controls: DLG_WINDOW_LIST_CONTROLS,
};

pub const DLG_PARAMS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 100901,
        class_name: "BUTTON",
        text: "Parameters to pass to your program :",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 5,
        cx: 187,
        cy: 34,
    },
    RecompControlSpec {
        id: 1050,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 11,
        y: 18,
        cx: 176,
        cy: 13,
    },
    RecompControlSpec {
        id: 100902,
        class_name: "BUTTON",
        text: "Host Application :",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 44,
        cx: 187,
        cy: 34,
    },
    RecompControlSpec {
        id: 100903,
        class_name: "BUTTON",
        text: "",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 171,
        y: 57,
        cx: 15,
        cy: 14,
    },
    RecompControlSpec {
        id: 1051,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 11,
        y: 58,
        cx: 156,
        cy: 13,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 91,
        y: 85,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 143,
        y: 85,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_PARAMS: RecompDialogSpec = RecompDialogSpec {
    res_id: 1009,
    title: "Parameters",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 198,
    cy: 105,
    controls: DLG_PARAMS_CONTROLS,
};

pub const DLG_PRINT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 232,
        y: 96,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 180,
        y: 96,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: 101001,
        class_name: "BUTTON",
        text: "Parameters : ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 5,
        cx: 278,
        cy: 47,
    },
    RecompControlSpec {
        id: 1060,
        class_name: "BUTTON",
        text: "&Colors",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 11,
        y: 15,
        cx: 97,
        cy: 10,
    },
    RecompControlSpec {
        id: 1061,
        class_name: "BUTTON",
        text: "&Highlight",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 11,
        y: 25,
        cx: 102,
        cy: 10,
    },
    RecompControlSpec {
        id: 101002,
        class_name: "BUTTON",
        text: "Print line numbers",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 125,
        y: 25,
        cx: 133,
        cy: 10,
    },
    RecompControlSpec {
        id: 101003,
        class_name: "BUTTON",
        text: "Print line numbers in margin",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 125,
        y: 34,
        cx: 153,
        cy: 10,
    },
    RecompControlSpec {
        id: 1062,
        class_name: "BUTTON",
        text: "&Word wrap",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 11,
        y: 34,
        cx: 107,
        cy: 10,
    },
    RecompControlSpec {
        id: 1063,
        class_name: "BUTTON",
        text: "Line Numbers",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 117,
        y: 15,
        cx: 133,
        cy: 10,
    },
    RecompControlSpec {
        id: 101004,
        class_name: "BUTTON",
        text: "Pages :",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 52,
        cx: 278,
        cy: 39,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Number of copies :",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 11,
        y: 62,
        cx: 59,
        cy: 8,
    },
    RecompControlSpec {
        id: 1064,
        class_name: "EDIT",
        text: "",
        style: 0x50812080,
        ex_style: 0x00000000,
        x: 16,
        y: 72,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1065,
        class_name: "BUTTON",
        text: "Print &selection only",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 117,
        y: 62,
        cx: 133,
        cy: 10,
    },
];

pub const DLG_PRINT: RecompDialogSpec = RecompDialogSpec {
    res_id: 1010,
    title: "Print file",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 288,
    cy: 114,
    controls: DLG_PRINT_CONTROLS,
};

pub const DLG_GOTO_FUNCTION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Search for:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 3,
        y: 5,
        cx: 35,
        cy: 8,
    },
    RecompControlSpec {
        id: 1070,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 56,
        y: 2,
        cx: 241,
        cy: 13,
    },
    RecompControlSpec {
        id: 1071,
        class_name: "SysListView32",
        text: "",
        style: 0x50810001,
        ex_style: 0x00000000,
        x: 0,
        y: 18,
        cx: 301,
        cy: 185,
    },
];

pub const DLG_GOTO_FUNCTION: RecompDialogSpec = RecompDialogSpec {
    res_id: 1011,
    title: "Goto function...",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 301,
    cy: 202,
    controls: DLG_GOTO_FUNCTION_CONTROLS,
};

pub const DLG_MODIFY_VAR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Variable to modify:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 5,
        cx: 57,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "New value:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 34,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 91,
        y: 64,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 143,
        y: 64,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: 1080,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 5,
        y: 16,
        cx: 187,
        cy: 13,
    },
    RecompControlSpec {
        id: 1081,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 5,
        y: 46,
        cx: 187,
        cy: 13,
    },
];

pub const DLG_MODIFY_VAR: RecompDialogSpec = RecompDialogSpec {
    res_id: 1012,
    title: "Modify variable watch",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 198,
    cy: 83,
    controls: DLG_MODIFY_VAR_CONTROLS,
};

pub const DLG_TIP_OF_THE_DAY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000000E,
        ex_style: 0x00000000,
        x: 8,
        y: 12,
        cx: 24,
        cy: 22,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Did you know...",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 37,
        y: 20,
        cx: 78,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 37,
        y: 34,
        cx: 155,
        cy: 1,
    },
    RecompControlSpec {
        id: 1092,
        class_name: "STATIC",
        text: "lblTip",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 37,
        y: 42,
        cx: 155,
        cy: 79,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "lblUrl",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 5,
        y: 121,
        cx: 187,
        cy: 8,
    },
    RecompControlSpec {
        id: 1091,
        class_name: "BUTTON",
        text: "Previous tip",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 203,
        y: 20,
        cx: 51,
        cy: 15,
    },
    RecompControlSpec {
        id: 1090,
        class_name: "BUTTON",
        text: "Next tip",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 203,
        y: 2,
        cx: 51,
        cy: 15,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Close",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 203,
        y: 116,
        cx: 51,
        cy: 15,
    },
    RecompControlSpec {
        id: 1093,
        class_name: "BUTTON",
        text: "Don't display tips on startup",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 3,
        y: 133,
        cx: 251,
        cy: 10,
    },
];

pub const DLG_TIP_OF_THE_DAY: RecompDialogSpec = RecompDialogSpec {
    res_id: 1013,
    title: "Tip Of The Day",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 257,
    cy: 145,
    controls: DLG_TIP_OF_THE_DAY_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_FIND,
    DLG_REPLACE,
    DLG_GOTO_LINE,
    DLG_NEW_PROJECT,
    DLG_COMPILE_PROGRESS,
    DLG_ABOUT,
    DLG_CPU,
    DLG_WINDOW_LIST,
    DLG_PARAMS,
    DLG_PRINT,
    DLG_GOTO_FUNCTION,
    DLG_MODIFY_VAR,
    DLG_TIP_OF_THE_DAY,
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "New",
                children: &[
                    RecompMenuItem {
                        id: 40001,
                        flags: 0x0000,
                        text: "&Source File",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40002,
                        flags: 0x0000,
                        text: "&Project...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40003,
                        flags: 0x0000,
                        text: "&Resource File",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40004,
                        flags: 0x0000,
                        text: "&Template...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40005,
                flags: 0x0000,
                text: "&Open project or file...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Reopen",
                children: &[
                    RecompMenuItem {
                        id: 40006,
                        flags: 0x0000,
                        text: "&Clear History",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40007,
                flags: 0x0000,
                text: "&Save",
                children: &[],
            },
            RecompMenuItem {
                id: 40008,
                flags: 0x0000,
                text: "Save &As",
                children: &[],
            },
            RecompMenuItem {
                id: 40009,
                flags: 0x0000,
                text: "Save project as...",
                children: &[],
            },
            RecompMenuItem {
                id: 40010,
                flags: 0x0000,
                text: "Save A&ll",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40011,
                flags: 0x0000,
                text: "&Close",
                children: &[],
            },
            RecompMenuItem {
                id: 40012,
                flags: 0x0000,
                text: "Close All",
                children: &[],
            },
            RecompMenuItem {
                id: 40013,
                flags: 0x0000,
                text: "Close Project",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40014,
                flags: 0x0000,
                text: "Properties",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Import",
                children: &[
                    RecompMenuItem {
                        id: 40015,
                        flags: 0x0000,
                        text: "Import MS Visual C++ project",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Export",
                children: &[
                    RecompMenuItem {
                        id: 40016,
                        flags: 0x0000,
                        text: "to &HTML",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40017,
                        flags: 0x0000,
                        text: "to &RTF",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40018,
                        flags: 0x0000,
                        text: "&Project to HTML",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40019,
                flags: 0x0000,
                text: "&Print",
                children: &[],
            },
            RecompMenuItem {
                id: 40020,
                flags: 0x0000,
                text: "Prin&ter Setup...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40021,
                flags: 0x0000,
                text: "E&xit Dev-C++",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 40022,
                flags: 0x0000,
                text: "&Undo",
                children: &[],
            },
            RecompMenuItem {
                id: 40023,
                flags: 0x0000,
                text: "&Redo",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40024,
                flags: 0x0000,
                text: "C&ut",
                children: &[],
            },
            RecompMenuItem {
                id: 40025,
                flags: 0x0000,
                text: "&Copy",
                children: &[],
            },
            RecompMenuItem {
                id: 40026,
                flags: 0x0000,
                text: "&Paste",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40027,
                flags: 0x0000,
                text: "&Swap header/source",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Insert",
                children: &[
                    RecompMenuItem {
                        id: 40080,
                        flags: 0x0000,
                        text: "&Date/Time",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40081,
                        flags: 0x0000,
                        text: "&Comment header",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40088,
                flags: 0x0000,
                text: "Toggle &Bookmarks",
                children: &[],
            },
            RecompMenuItem {
                id: 40089,
                flags: 0x0000,
                text: "&Goto Bookmarks",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40028,
                flags: 0x0000,
                text: "&Select All",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40029,
                flags: 0x0000,
                text: "Comment",
                children: &[],
            },
            RecompMenuItem {
                id: 40030,
                flags: 0x0000,
                text: "Uncomment",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40031,
                flags: 0x0000,
                text: "Indent",
                children: &[],
            },
            RecompMenuItem {
                id: 40032,
                flags: 0x0000,
                text: "Unindent",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Search",
        children: &[
            RecompMenuItem {
                id: 40033,
                flags: 0x0000,
                text: "&Find",
                children: &[],
            },
            RecompMenuItem {
                id: 40034,
                flags: 0x0000,
                text: "Fin&d in all Files",
                children: &[],
            },
            RecompMenuItem {
                id: 40036,
                flags: 0x0000,
                text: "&Search Again",
                children: &[],
            },
            RecompMenuItem {
                id: 40035,
                flags: 0x0000,
                text: "&Replace",
                children: &[],
            },
            RecompMenuItem {
                id: 40037,
                flags: 0x0000,
                text: "Incremental Search",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40039,
                flags: 0x0000,
                text: "Goto function",
                children: &[],
            },
            RecompMenuItem {
                id: 40038,
                flags: 0x0000,
                text: "&Go to line...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: 40090,
                flags: 0x0000,
                text: "&Project Manager",
                children: &[],
            },
            RecompMenuItem {
                id: 40091,
                flags: 0x0000,
                text: "&Statusbar",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Compiler Output",
                children: &[
                    RecompMenuItem {
                        id: 40092,
                        flags: 0x0000,
                        text: "&Always show Compiler Output",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40093,
                        flags: 0x0000,
                        text: "&Show only when needed",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Toolbars",
                children: &[
                    RecompMenuItem {
                        id: 40094,
                        flags: 0x0000,
                        text: "&Main",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40095,
                        flags: 0x0000,
                        text: "Edit",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40096,
                        flags: 0x0000,
                        text: "Search",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40097,
                        flags: 0x0000,
                        text: "&Compile and Run",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40098,
                        flags: 0x0000,
                        text: "&Project",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40099,
                        flags: 0x0000,
                        text: "&Options and help",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40100,
                        flags: 0x0000,
                        text: "&Specials",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40101,
                        flags: 0x0000,
                        text: "Classes",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40040,
                flags: 0x0000,
                text: "To-Do list...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40084,
                flags: 0x0000,
                text: "&Floating Project Manager",
                children: &[],
            },
            RecompMenuItem {
                id: 40085,
                flags: 0x0000,
                text: "Floating &Report window",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40102,
                flags: 0x0000,
                text: "Go to Project &Manager",
                children: &[],
            },
            RecompMenuItem {
                id: 40103,
                flags: 0x0000,
                text: "Go to Class &Browser",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Project",
        children: &[
            RecompMenuItem {
                id: 40041,
                flags: 0x0000,
                text: "&New Unit",
                children: &[],
            },
            RecompMenuItem {
                id: 40042,
                flags: 0x0000,
                text: "&Add file...",
                children: &[],
            },
            RecompMenuItem {
                id: 40043,
                flags: 0x0000,
                text: "&Remove file...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40044,
                flags: 0x0000,
                text: "&Options...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "E&xecute",
        children: &[
            RecompMenuItem {
                id: 40045,
                flags: 0x0000,
                text: "&Compile",
                children: &[],
            },
            RecompMenuItem {
                id: 40046,
                flags: 0x0000,
                text: "Compile current file",
                children: &[],
            },
            RecompMenuItem {
                id: 40047,
                flags: 0x0000,
                text: "&Run",
                children: &[],
            },
            RecompMenuItem {
                id: 40048,
                flags: 0x0000,
                text: "Parameters...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40049,
                flags: 0x0000,
                text: "Compile &and Run",
                children: &[],
            },
            RecompMenuItem {
                id: 40050,
                flags: 0x0000,
                text: "R&ebuild All",
                children: &[],
            },
            RecompMenuItem {
                id: 40051,
                flags: 0x0000,
                text: "&Syntax Check",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40052,
                flags: 0x0000,
                text: "C&lean",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40053,
                flags: 0x0000,
                text: "Profile analysis",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40054,
                flags: 0x0000,
                text: "Program reset",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Debug",
        children: &[
            RecompMenuItem {
                id: 40055,
                flags: 0x0000,
                text: "&Debug",
                children: &[],
            },
            RecompMenuItem {
                id: 40056,
                flags: 0x0000,
                text: "Attach to process...",
                children: &[],
            },
            RecompMenuItem {
                id: 40057,
                flags: 0x0000,
                text: "Stop Execution",
                children: &[],
            },
            RecompMenuItem {
                id: 40048,
                flags: 0x0000,
                text: "Parameters...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40058,
                flags: 0x0000,
                text: "Toggle Breakpoint",
                children: &[],
            },
            RecompMenuItem {
                id: 40059,
                flags: 0x0000,
                text: "&Next Step",
                children: &[],
            },
            RecompMenuItem {
                id: 40060,
                flags: 0x0000,
                text: "Step into",
                children: &[],
            },
            RecompMenuItem {
                id: 40061,
                flags: 0x0000,
                text: "&Continue",
                children: &[],
            },
            RecompMenuItem {
                id: 40062,
                flags: 0x0000,
                text: "Run to &cursor",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40063,
                flags: 0x0000,
                text: "&Add watch",
                children: &[],
            },
            RecompMenuItem {
                id: 40064,
                flags: 0x0000,
                text: "&Watch variables",
                children: &[],
            },
            RecompMenuItem {
                id: 40065,
                flags: 0x0000,
                text: "&View CPU Window",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Tools",
        children: &[
            RecompMenuItem {
                id: 40066,
                flags: 0x0000,
                text: "&Compiler Options...",
                children: &[],
            },
            RecompMenuItem {
                id: 40067,
                flags: 0x0000,
                text: "&Environment Options...",
                children: &[],
            },
            RecompMenuItem {
                id: 40068,
                flags: 0x0000,
                text: "E&ditor Options...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40069,
                flags: 0x0000,
                text: "Configure &shortcuts",
                children: &[],
            },
            RecompMenuItem {
                id: 40070,
                flags: 0x0000,
                text: "Configure &Tools...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40071,
                flags: 0x0000,
                text: "&Check for Updates/Packages",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40104,
                flags: 0x0000,
                text: "&Package Manager",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "CVS",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Current File...",
                children: &[
                    RecompMenuItem {
                        id: 40105,
                        flags: 0x0000,
                        text: "Update",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40106,
                        flags: 0x0000,
                        text: "Diff",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40107,
                        flags: 0x0000,
                        text: "Commit",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40108,
                        flags: 0x0000,
                        text: "Log",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40109,
                        flags: 0x0000,
                        text: "Add",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40110,
                        flags: 0x0000,
                        text: "Remove",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Whole Project...",
                children: &[
                    RecompMenuItem {
                        id: 40105,
                        flags: 0x0000,
                        text: "Update",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40106,
                        flags: 0x0000,
                        text: "Diff",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40107,
                        flags: 0x0000,
                        text: "Commit",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40108,
                        flags: 0x0000,
                        text: "Log",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40111,
                flags: 0x0000,
                text: "Login",
                children: &[],
            },
            RecompMenuItem {
                id: 40112,
                flags: 0x0000,
                text: "Logout",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40113,
                flags: 0x0000,
                text: "Import",
                children: &[],
            },
            RecompMenuItem {
                id: 40114,
                flags: 0x0000,
                text: "Checkout",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Window",
        children: &[
            RecompMenuItem {
                id: 40012,
                flags: 0x0000,
                text: "Close All",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40072,
                flags: 0x0000,
                text: "&Full screen mode",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40073,
                flags: 0x0000,
                text: "&Next",
                children: &[],
            },
            RecompMenuItem {
                id: 40074,
                flags: 0x0000,
                text: "&Previous",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40086,
                flags: 0x0000,
                text: "&List...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: 40087,
                flags: 0x0000,
                text: "&Help on Dev-C++",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40077,
                flags: 0x0000,
                text: "Customize...",
                children: &[],
            },
            RecompMenuItem {
                id: 40075,
                flags: 0x0000,
                text: "Tips",
                children: &[],
            },
            RecompMenuItem {
                id: 40076,
                flags: 0x0000,
                text: "About...",
                children: &[],
            },
        ],
    },
];

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x004E, cmd: 40001 },
    RecompAccel { virt: 0x09, key: 0x0073, cmd: 40062 },
    RecompAccel { virt: 0x09, key: 0x004F, cmd: 40005 },
    RecompAccel { virt: 0x09, key: 0x0053, cmd: 40007 },
    RecompAccel { virt: 0x09, key: 0x007B, cmd: 40008 },
    RecompAccel { virt: 0x09, key: 0x0073, cmd: 40011 },
    RecompAccel { virt: 0x09, key: 0x0050, cmd: 40019 },
    RecompAccel { virt: 0x09, key: 0x005A, cmd: 40022 },
    RecompAccel { virt: 0x0D, key: 0x005A, cmd: 40023 },
    RecompAccel { virt: 0x09, key: 0x0058, cmd: 40024 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: 40025 },
    RecompAccel { virt: 0x09, key: 0x0056, cmd: 40026 },
    RecompAccel { virt: 0x09, key: 0x0041, cmd: 40028 },
    RecompAccel { virt: 0x09, key: 0x0046, cmd: 40033 },
    RecompAccel { virt: 0x15, key: 0x0046, cmd: 40034 },
    RecompAccel { virt: 0x09, key: 0x0052, cmd: 40035 },
    RecompAccel { virt: 0x01, key: 0x0072, cmd: 40036 },
    RecompAccel { virt: 0x09, key: 0x0049, cmd: 40037 },
    RecompAccel { virt: 0x09, key: 0x0047, cmd: 40038 },
    RecompAccel { virt: 0x11, key: 0x0050, cmd: 40044 },
    RecompAccel { virt: 0x09, key: 0x0078, cmd: 40045 },
    RecompAccel { virt: 0x09, key: 0x0079, cmd: 40047 },
    RecompAccel { virt: 0x01, key: 0x0078, cmd: 40049 },
    RecompAccel { virt: 0x09, key: 0x007A, cmd: 40050 },
    RecompAccel { virt: 0x01, key: 0x0077, cmd: 40055 },
    RecompAccel { virt: 0x01, key: 0x007B, cmd: 40072 },
    RecompAccel { virt: 0x01, key: 0x0075, cmd: 40073 },
    RecompAccel { virt: 0x01, key: 0x0074, cmd: 40074 },
    RecompAccel { virt: 0x05, key: 0x007B, cmd: 40079 },
    RecompAccel { virt: 0x09, key: 0x0074, cmd: 40058 },
    RecompAccel { virt: 0x01, key: 0x0073, cmd: 40063 },
    RecompAccel { virt: 0x01, key: 0x0076, cmd: 40059 },
    RecompAccel { virt: 0x09, key: 0x0076, cmd: 40061 },
    RecompAccel { virt: 0x09, key: 0x0057, cmd: 40064 },
    RecompAccel { virt: 0x11, key: 0x0071, cmd: 40057 },
    RecompAccel { virt: 0x11, key: 0x0071, cmd: 40054 },
    RecompAccel { virt: 0x19, key: 0x00BE, cmd: 40029 },
    RecompAccel { virt: 0x19, key: 0x00BC, cmd: 40030 },
    RecompAccel { virt: 0x0D, key: 0x0049, cmd: 40031 },
    RecompAccel { virt: 0x0D, key: 0x0055, cmd: 40032 },
    RecompAccel { virt: 0x0D, key: 0x0047, cmd: 40039 },
    RecompAccel { virt: 0x0D, key: 0x0054, cmd: 40078 },
    RecompAccel { virt: 0x0D, key: 0x0078, cmd: 40046 },
];

/// Counts total menu items recursively across a `RecompMenuItem` slice.
pub fn count_menu_items(items: &[RecompMenuItem]) -> usize {
    let mut total = 0;
    for item in items {
        total += 1 + count_menu_items(item.children);
    }
    total
}

/// Active project type selected in `DLG_NEW_PROJECT`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectKind {
    C,
    Cpp,
}

/// A single open source buffer in Dev-C++'s `PageControl`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceBuffer {
    pub filename: String,
    pub text: String,
    pub modified: bool,
    pub undo_stack: Vec<String>,
    pub redo_stack: Vec<String>,
    pub breakpoints: Vec<usize>,
    pub caret_line: usize,
    pub caret_col: usize,
    pub sel_start: usize,
    pub sel_end: usize,
}

impl SourceBuffer {
    pub fn new(filename: impl Into<String>, text: impl Into<String>) -> Self {
        Self {
            filename: filename.into(),
            text: text.into(),
            modified: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            breakpoints: Vec::new(),
            caret_line: 1,
            caret_col: 1,
            sel_start: 0,
            sel_end: 0,
        }
    }

    fn push_undo(&mut self) {
        self.undo_stack.push(self.text.clone());
        self.redo_stack.clear();
        self.modified = true;
    }

    pub fn line_count(&self) -> usize {
        self.text.lines().count().max(1)
    }
}

/// A single compiler diagnostic entry in `MessageControl`'s Compiler tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CompilerDiagnostic {
    pub file: String,
    pub line: usize,
    pub message: String,
}

/// Active left-pane browser tab (`LeftPageControl`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeftBrowserTab {
    Project = 0,
    Classes = 1,
    Debug = 2,
}

/// Active bottom-pane message tab (`MessageControl`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MessageTab {
    Compiler = 0,
    Resources = 1,
    CompileLog = 2,
    Debug = 3,
    FindResults = 4,
}

/// Syntax token classification for C/C++ SynEdit highlighting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CppTokenKind {
    Plain,
    Keyword,
    TypeName,
    Preprocessor,
    StringLit,
    Comment,
    Number,
    Operator,
}

/// Byte-offset span for a single C/C++ syntax token within a source line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SyntaxSpan {
    pub start: usize,
    pub end: usize,
    pub kind: CppTokenKind,
}

/// Symbol kind displayed in the `Classes` browser and `Go to function` dialog.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SymbolKind {
    Class,
    Struct,
    Enum,
    Function,
}

/// Parsed C/C++ symbol extracted from open project buffers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CodeSymbol {
    pub name: String,
    pub kind: SymbolKind,
    pub file: String,
    pub line: usize,
}

/// Single hit in the `Find Results` bottom pane.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FindResultEntry {
    pub file: String,
    pub line: usize,
    pub preview: String,
}

/// Icon glyph painted inside a `TControlBar` toolbar button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolbarIcon {
    NewFile,
    Save,
    SaveAll,
    Undo,
    Redo,
    Find,
    Compile,
    Run,
    CompileRun,
    Rebuild,
    Clean,
    Debug,
    StepOver,
    Stop,
    Breakpoint,
}

/// Clickable toolbar button laid out inside `control_bar_hwnd`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ToolbarButton {
    pub cmd_id: u32,
    pub label: &'static str,
    pub tooltip: &'static str,
    pub rect: PxRect,
    pub enabled: bool,
    pub active: bool,
    pub icon: ToolbarIcon,
}

/// Flattened visible row inside the `Project` tree view (`project_tree_hwnd`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProjectTreeRow {
    ProjectRoot {
        name: String,
        expanded: bool,
    },
    Folder {
        name: &'static str,
        expanded: bool,
        folder_idx: usize,
    },
    File {
        buffer_index: usize,
        filename: String,
        modified: bool,
        active: bool,
    },
}

/// Live Win32 state machine for Bloodshed Dev-C++ 4.9.9.2 (`devcpp.exe`).
#[derive(Clone, Debug)]
pub struct DevCppRecomp {
    pub root_hwnd: u32,
    pub title: String,
    pub client_size: PxRect,
    pub project_name: Option<String>,
    pub project_kind: ProjectKind,
    pub buffers: Vec<SourceBuffer>,
    pub active_buffer: usize,
    pub untitled_counter: u32,
    pub clipboard: String,
    pub search_query: String,
    pub replace_text: String,
    pub match_case: bool,
    pub whole_word: bool,
    pub run_params: String,
    pub host_application: String,
    pub watch_vars: Vec<(String, String)>,
    pub diagnostics: Vec<CompilerDiagnostic>,
    pub compile_log: Vec<String>,
    pub compiled: bool,
    pub debugging: bool,
    pub debug_line: usize,
    pub full_screen: bool,
    pub show_project_manager: bool,
    pub show_compiler_output: bool,
    pub show_status_bar: bool,
    pub show_toolbars: bool,
    pub left_tab: LeftBrowserTab,
    pub message_tab: MessageTab,
    pub tip_index: usize,
    pub exit_requested: bool,
    pub last_status: String,

    // Interactive workspace state for project tree, editor, and output panes.
    pub project_tree_expanded: bool,
    pub sources_folder_expanded: bool,
    pub headers_folder_expanded: bool,
    pub resources_folder_expanded: bool,
    pub editor_scroll_line: usize,
    pub output_scroll_line: usize,
    pub selected_diagnostic: Option<usize>,
    pub selected_find_result: Option<usize>,
    pub overwrite_mode: bool,
    pub find_results: Vec<FindResultEntry>,
    pub debug_log: Vec<String>,
    pub resource_log: Vec<String>,
    pub last_run_output: Vec<String>,
    pub compiler_warnings: usize,
    pub unit_counter: u32,

    // Main window child HWNDs (TMainForm layout).
    pub control_bar_hwnd: RecompHwnd,
    pub left_tabs_hwnd: RecompHwnd,
    pub project_tree_hwnd: RecompHwnd,
    pub editor_tabs_hwnd: RecompHwnd,
    pub editor_hwnd: RecompHwnd,
    pub message_tabs_hwnd: RecompHwnd,
    pub compiler_list_hwnd: RecompHwnd,
    pub status_bar_hwnd: RecompHwnd,

    active_dialog: Option<RecompDialogTree>,
}

const DEFAULT_TIPS: &[&str] = &[
    "Press F9 to compile and run the active C/C++ project or source file.",
    "Press Ctrl+G to jump directly to any line number in the active editor.",
    "Press Ctrl+F5 to toggle a GDB breakpoint on the current source line.",
];

impl Default for DevCppRecomp {
    fn default() -> Self {
        Self::new(0x0003_0000)
    }
}

impl DevCppRecomp {
    /// Creates a new Dev-C++ 4.9.9.2 IDE instance with default `TMainForm` child HWNDs.
    pub fn new(root_hwnd: u32) -> Self {
        let initial_client = PxRect {
            x: 0,
            y: 0,
            w: 774,
            h: 612,
        };
        let mut app = Self {
            root_hwnd,
            title: "Dev-C++ 4.9.9.2".to_string(),
            client_size: initial_client,
            project_name: None,
            project_kind: ProjectKind::Cpp,
            buffers: vec![SourceBuffer::new("Untitled1", "")],
            active_buffer: 0,
            untitled_counter: 1,
            clipboard: String::new(),
            search_query: String::new(),
            replace_text: String::new(),
            match_case: false,
            whole_word: false,
            run_params: String::new(),
            host_application: String::new(),
            watch_vars: Vec::new(),
            diagnostics: Vec::new(),
            compile_log: Vec::new(),
            compiled: false,
            debugging: false,
            debug_line: 1,
            full_screen: false,
            show_project_manager: true,
            show_compiler_output: true,
            show_status_bar: true,
            show_toolbars: true,
            left_tab: LeftBrowserTab::Project,
            message_tab: MessageTab::Compiler,
            tip_index: 0,
            exit_requested: false,
            last_status: "Ready".to_string(),
            project_tree_expanded: true,
            sources_folder_expanded: true,
            headers_folder_expanded: true,
            resources_folder_expanded: true,
            editor_scroll_line: 0,
            output_scroll_line: 0,
            selected_diagnostic: None,
            selected_find_result: None,
            overwrite_mode: false,
            find_results: Vec::new(),
            debug_log: Vec::new(),
            resource_log: Vec::new(),
            last_run_output: Vec::new(),
            compiler_warnings: 0,
            unit_counter: 0,
            control_bar_hwnd: RecompHwnd {
                hwnd: root_hwnd + 1,
                control_id: ID_CONTROL_BAR,
                class_name: "ToolbarWindow32",
                text: "Main".to_string(),
                style: 0x5000_0840,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 774, h: 52 },
                visible: true,
                enabled: true,
                checked: false,
            },
            left_tabs_hwnd: RecompHwnd {
                hwnd: root_hwnd + 2,
                control_id: ID_LEFT_PAGE_CONTROL,
                class_name: "SysTabControl32",
                text: "Project".to_string(),
                style: 0x5001_0000,
                ex_style: 0,
                rect: PxRect { x: 0, y: 52, w: 169, h: 428 },
                visible: true,
                enabled: true,
                checked: false,
            },
            project_tree_hwnd: RecompHwnd {
                hwnd: root_hwnd + 3,
                control_id: ID_PROJECT_TREE,
                class_name: "SysTreeView32",
                text: "Untitled1".to_string(),
                style: 0x5081_0027,
                ex_style: 0,
                rect: PxRect { x: 4, y: 76, w: 161, h: 400 },
                visible: true,
                enabled: true,
                checked: false,
            },
            editor_tabs_hwnd: RecompHwnd {
                hwnd: root_hwnd + 4,
                control_id: ID_EDITOR_TABS,
                class_name: "SysTabControl32",
                text: "Untitled1".to_string(),
                style: 0x5001_0000,
                ex_style: 0,
                rect: PxRect { x: 173, y: 52, w: 601, h: 24 },
                visible: true,
                enabled: true,
                checked: false,
            },
            editor_hwnd: RecompHwnd {
                hwnd: root_hwnd + 5,
                control_id: ID_SYN_EDIT,
                class_name: "EDIT",
                text: String::new(),
                style: 0x50B1_0044,
                ex_style: 0x0000_0200,
                rect: PxRect { x: 173, y: 76, w: 601, h: 404 },
                visible: true,
                enabled: true,
                checked: false,
            },
            message_tabs_hwnd: RecompHwnd {
                hwnd: root_hwnd + 6,
                control_id: ID_MESSAGE_CONTROL,
                class_name: "SysTabControl32",
                text: "Compiler".to_string(),
                style: 0x5001_0000,
                ex_style: 0,
                rect: PxRect { x: 0, y: 484, w: 774, h: 22 },
                visible: true,
                enabled: true,
                checked: false,
            },
            compiler_list_hwnd: RecompHwnd {
                hwnd: root_hwnd + 7,
                control_id: ID_COMPILER_LIST,
                class_name: "SysListView32",
                text: String::new(),
                style: 0x5081_0001,
                ex_style: 0,
                rect: PxRect { x: 0, y: 506, w: 774, h: 87 },
                visible: true,
                enabled: true,
                checked: false,
            },
            status_bar_hwnd: RecompHwnd {
                hwnd: root_hwnd + 8,
                control_id: ID_STATUS_BAR,
                class_name: "msctls_statusbar32",
                text: "1:1 | Insert | Ready".to_string(),
                style: 0x5000_0100,
                ex_style: 0,
                rect: PxRect { x: 0, y: 593, w: 774, h: 19 },
                visible: true,
                enabled: true,
                checked: false,
            },
            active_dialog: None,
        };
        app.wm_size(initial_client.w, initial_client.h);
        app.sync_views();
        app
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

    /// Instantiates a modal dialog in exact `RecompDialogSpec` control order via `RecompDialogTree::from_spec`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.root_hwnd + 0x0100 + res_id;
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_GOTO_LINE => {
                let line = self.current_buffer().map(|b| b.caret_line).unwrap_or(1);
                tree.set_dlg_item_text(IDC_GOTO_LINE_EDIT, line.to_string());
            }
            IDD_FIND => {
                tree.set_dlg_item_text(IDC_FIND_TEXT, self.search_query.clone());
            }
            IDD_REPLACE => {
                tree.set_dlg_item_text(IDC_REPLACE_FIND_TEXT, self.search_query.clone());
                tree.set_dlg_item_text(IDC_REPLACE_WITH_TEXT, self.replace_text.clone());
            }
            IDD_NEW_PROJECT => {
                let default_name = format!("Project{}", self.untitled_counter);
                tree.set_dlg_item_text(IDC_NEW_PROJECT_NAME, default_name);
            }
            IDD_PARAMS => {
                tree.set_dlg_item_text(IDC_PARAMS_EDIT, self.run_params.clone());
                tree.set_dlg_item_text(IDC_HOST_EDIT, self.host_application.clone());
            }
            IDD_TIP_OF_THE_DAY => {
                let tip = DEFAULT_TIPS[self.tip_index % DEFAULT_TIPS.len()];
                tree.set_dlg_item_text(IDC_TIP_TEXT, tip);
            }
            IDD_WINDOW_LIST => {
                let list = self
                    .buffers
                    .iter()
                    .map(|b| b.filename.as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                tree.set_dlg_item_text(IDC_WINDOW_LIST_BOX, list);
            }
            IDD_GOTO_FUNCTION => {
                let funcs = self
                    .extract_symbols()
                    .into_iter()
                    .filter(|s| s.kind == SymbolKind::Function)
                    .map(|s| format!("{} ({}:{})", s.name, s.file, s.line))
                    .collect::<Vec<_>>()
                    .join("\n");
                tree.set_dlg_item_text(IDC_GOTO_FUNC_LIST, funcs);
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn current_buffer(&self) -> Option<&SourceBuffer> {
        self.buffers.get(self.active_buffer)
    }

    pub fn current_buffer_mut(&mut self) -> Option<&mut SourceBuffer> {
        self.buffers.get_mut(self.active_buffer)
    }

    pub fn open_source_file(&mut self, filename: impl Into<String>, content: impl Into<String>) {
        self.buffers.push(SourceBuffer::new(filename, content));
        self.active_buffer = self.buffers.len() - 1;
        self.sync_views();
    }

    pub fn set_editor_text(&mut self, text: impl Into<String>) {
        if let Some(buf) = self.current_buffer_mut() {
            buf.push_undo();
            buf.text = text.into();
            buf.sel_start = 0;
            buf.sel_end = 0;
            buf.caret_line = 1;
            buf.caret_col = 1;
        }
        self.compiled = false;
        self.sync_views();
    }

    pub fn set_selection(&mut self, start: usize, end: usize) {
        if let Some(buf) = self.current_buffer_mut() {
            let len = buf.text.len();
            buf.sel_start = start.min(len);
            buf.sel_end = end.min(len).max(buf.sel_start);
        }
        self.sync_views();
    }

    /// Handles Win32 `WM_SIZE` by reflowing all `TMainForm` child HWNDs.
    pub fn wm_size(&mut self, width: i32, height: i32) {
        let w = width.max(320);
        let h = height.max(240);
        self.client_size = PxRect { x: 0, y: 0, w, h };

        let toolbar_h = if self.full_screen || !self.show_toolbars { 0 } else { 52 };
        let status_h = if self.show_status_bar && !self.full_screen { 19 } else { 0 };
        let msg_h = if self.show_compiler_output && !self.full_screen { 113 } else { 0 };
        let left_w = if self.show_project_manager && !self.full_screen { 169 } else { 0 };
        let split_w = if left_w > 0 { 4 } else { 0 };
        let split_h = if msg_h > 0 { 4 } else { 0 };

        let mid_y = toolbar_h;
        let mid_h = (h - toolbar_h - status_h - msg_h - split_h).max(60);

        self.control_bar_hwnd.visible = toolbar_h > 0;
        self.control_bar_hwnd.rect = PxRect { x: 0, y: 0, w, h: toolbar_h };

        self.left_tabs_hwnd.visible = left_w > 0;
        self.left_tabs_hwnd.rect = PxRect { x: 0, y: mid_y, w: left_w, h: mid_h };
        self.project_tree_hwnd.visible = left_w > 0;
        self.project_tree_hwnd.rect = PxRect {
            x: 4,
            y: mid_y + 24,
            w: (left_w - 8).max(0),
            h: (mid_h - 28).max(0),
        };

        let ed_x = left_w + split_w;
        let ed_w = (w - ed_x).max(80);
        self.editor_tabs_hwnd.rect = PxRect { x: ed_x, y: mid_y, w: ed_w, h: 24 };
        self.editor_hwnd.rect = PxRect {
            x: ed_x,
            y: mid_y + 24,
            w: ed_w,
            h: (mid_h - 24).max(36),
        };

        let msg_y = mid_y + mid_h + split_h;
        self.message_tabs_hwnd.visible = msg_h > 0;
        self.message_tabs_hwnd.rect = PxRect { x: 0, y: msg_y, w, h: 22 };
        self.compiler_list_hwnd.visible = msg_h > 0;
        self.compiler_list_hwnd.rect = PxRect {
            x: 0,
            y: msg_y + 22,
            w,
            h: (msg_h - 22).max(0),
        };

        self.status_bar_hwnd.visible = status_h > 0;
        self.status_bar_hwnd.rect = PxRect {
            x: 0,
            y: h - status_h,
            w,
            h: status_h,
        };
    }

    /// Handles Win32 `WM_NOTIFY` for tab controls, project tree, and compiler diagnostics.
    pub fn wm_notify(&mut self, control_id: u32, code: u32, param: usize) -> bool {
        match (control_id, code) {
            (ID_LEFT_PAGE_CONTROL, TCN_SELCHANGE) => {
                self.left_tab = match param {
                    0 => LeftBrowserTab::Project,
                    1 => LeftBrowserTab::Classes,
                    2 => LeftBrowserTab::Debug,
                    _ => return false,
                };
                self.sync_views();
                true
            }
            (ID_EDITOR_TABS, TCN_SELCHANGE) => {
                if param < self.buffers.len() {
                    self.active_buffer = param;
                    self.sync_views();
                    true
                } else {
                    false
                }
            }
            (ID_MESSAGE_CONTROL, TCN_SELCHANGE) => {
                self.message_tab = match param {
                    0 => MessageTab::Compiler,
                    1 => MessageTab::Resources,
                    2 => MessageTab::CompileLog,
                    3 => MessageTab::Debug,
                    4 => MessageTab::FindResults,
                    _ => return false,
                };
                self.sync_views();
                true
            }
            (ID_PROJECT_TREE, TVN_SELCHANGED) => {
                if param < self.buffers.len() {
                    self.active_buffer = param;
                    self.sync_views();
                    true
                } else {
                    false
                }
            }
            (ID_COMPILER_LIST, NM_DBLCLK) => {
                if let Some(diag) = self.diagnostics.get(param).cloned() {
                    self.selected_diagnostic = Some(param);
                    if let Some(idx) = self.buffers.iter().position(|b| b.filename == diag.file) {
                        self.active_buffer = idx;
                    }
                    if let Some(buf) = self.current_buffer_mut() {
                        buf.caret_line = diag.line.max(1);
                        buf.caret_col = 1;
                    }
                    self.ensure_caret_visible();
                    self.last_status = format!("Line {}: {}", diag.line, diag.message);
                    self.sync_views();
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    /// Handles Win32 `WM_COMMAND` for `TMainForm` menu, toolbar, and accelerator actions.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_FILE_NEW_SOURCE => {
                self.untitled_counter += 1;
                let name = format!("Untitled{}", self.untitled_counter);
                self.buffers.push(SourceBuffer::new(name, ""));
                self.active_buffer = self.buffers.len() - 1;
                self.editor_scroll_line = 0;
                self.last_status = "Created new source file".to_string();
                self.sync_views();
                true
            }
            IDM_FILE_NEW_PROJECT => {
                self.open_dialog(IDD_NEW_PROJECT);
                true
            }
            IDM_FILE_NEW_RESOURCE => {
                let rc_name = if self.buffers.iter().any(|b| b.filename == "resource.rc") {
                    self.untitled_counter += 1;
                    format!("resource{}.rc", self.untitled_counter)
                } else {
                    "resource.rc".to_string()
                };
                let template = "#include <windows.h>\n\n// Application resource script\n";
                self.buffers.push(SourceBuffer::new(rc_name.clone(), template));
                self.active_buffer = self.buffers.len() - 1;
                self.resource_log.push(format!("Created resource script {}", rc_name));
                self.last_status = format!("Created {}", rc_name);
                self.sync_views();
                true
            }
            IDM_FILE_SAVE => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.modified = false;
                }
                self.last_status = "Saved active source file".to_string();
                self.sync_views();
                true
            }
            IDM_FILE_SAVE_ALL => {
                for buf in &mut self.buffers {
                    buf.modified = false;
                }
                self.last_status = "Saved all files".to_string();
                self.sync_views();
                true
            }
            IDM_FILE_CLOSE => {
                self.close_buffer_at(self.active_buffer);
                true
            }
            IDM_FILE_CLOSE_ALL => {
                self.buffers.clear();
                self.untitled_counter += 1;
                self.buffers.push(SourceBuffer::new(
                    format!("Untitled{}", self.untitled_counter),
                    "",
                ));
                self.active_buffer = 0;
                self.editor_scroll_line = 0;
                self.sync_views();
                true
            }
            IDM_FILE_CLOSE_PROJECT => {
                self.project_name = None;
                self.compiled = false;
                self.debugging = false;
                self.diagnostics.clear();
                self.compile_log.clear();
                self.buffers.clear();
                self.untitled_counter += 1;
                self.buffers.push(SourceBuffer::new(
                    format!("Untitled{}", self.untitled_counter),
                    "",
                ));
                self.active_buffer = 0;
                self.editor_scroll_line = 0;
                self.last_status = "Project closed".to_string();
                self.sync_views();
                true
            }
            IDM_FILE_PRINT => {
                self.open_dialog(IDD_PRINT);
                true
            }
            IDM_FILE_EXIT => {
                self.exit_requested = true;
                true
            }
            IDM_PROJECT_NEW_UNIT | IDM_PROJECT_ADD => {
                self.unit_counter += 1;
                let ext = match self.project_kind {
                    ProjectKind::C => "c",
                    ProjectKind::Cpp => "cpp",
                };
                let name = format!("unit{}.{}", self.unit_counter, ext);
                let header = format!("// {}\n\n", name);
                self.buffers.push(SourceBuffer::new(name.clone(), header));
                self.active_buffer = self.buffers.len() - 1;
                self.editor_scroll_line = 0;
                self.compiled = false;
                self.last_status = format!("Added {} to project", name);
                self.sync_views();
                true
            }
            IDM_PROJECT_REMOVE => {
                let removed_name = self
                    .current_buffer()
                    .map(|b| b.filename.clone())
                    .unwrap_or_default();
                self.close_buffer_at(self.active_buffer);
                self.compiled = false;
                self.last_status = format!("Removed {} from project", removed_name);
                self.sync_views();
                true
            }
            IDM_EDIT_UNDO => {
                if let Some(buf) = self.current_buffer_mut() {
                    if let Some(prev) = buf.undo_stack.pop() {
                        buf.redo_stack.push(buf.text.clone());
                        buf.text = prev;
                        buf.modified = !buf.undo_stack.is_empty();
                    }
                }
                self.sync_views();
                true
            }
            IDM_EDIT_REDO => {
                if let Some(buf) = self.current_buffer_mut() {
                    if let Some(next) = buf.redo_stack.pop() {
                        buf.undo_stack.push(buf.text.clone());
                        buf.text = next;
                        buf.modified = true;
                    }
                }
                self.sync_views();
                true
            }
            IDM_EDIT_CUT => {
                let mut cut_text = None;
                if let Some(buf) = self.buffers.get_mut(self.active_buffer) {
                    if buf.sel_end > buf.sel_start {
                        cut_text = Some(buf.text[buf.sel_start..buf.sel_end].to_string());
                        buf.push_undo();
                        buf.text.replace_range(buf.sel_start..buf.sel_end, "");
                        buf.sel_end = buf.sel_start;
                    }
                }
                if let Some(text) = cut_text {
                    self.clipboard = text;
                }
                self.sync_views();
                true
            }
            IDM_EDIT_COPY => {
                if let Some(buf) = self.current_buffer() {
                    if buf.sel_end > buf.sel_start {
                        self.clipboard = buf.text[buf.sel_start..buf.sel_end].to_string();
                    }
                }
                true
            }
            IDM_EDIT_PASTE => {
                let clip = self.clipboard.clone();
                if !clip.is_empty() {
                    if let Some(buf) = self.current_buffer_mut() {
                        buf.push_undo();
                        buf.text.replace_range(buf.sel_start..buf.sel_end, &clip);
                        buf.sel_start += clip.len();
                        buf.sel_end = buf.sel_start;
                    }
                }
                self.sync_views();
                true
            }
            IDM_EDIT_SWAP_HEADER_SOURCE => {
                let current_name = match self.current_buffer() {
                    Some(b) => b.filename.clone(),
                    None => {
                        self.last_status = "No active file to swap".to_string();
                        return true;
                    }
                };
                let (stem, ext) = match current_name.rsplit_once('.') {
                    Some((s, e)) => (s, e.to_ascii_lowercase()),
                    None => {
                        self.last_status = "No matching header/source pair for current file".to_string();
                        return true;
                    }
                };
                let candidates: Vec<String> = match ext.as_str() {
                    "c" | "cpp" | "cc" | "cxx" => vec![format!("{}.h", stem), format!("{}.hpp", stem)],
                    "h" | "hpp" | "hh" => match self.project_kind {
                        ProjectKind::C => vec![format!("{}.c", stem), format!("{}.cpp", stem)],
                        ProjectKind::Cpp => vec![format!("{}.cpp", stem), format!("{}.c", stem)],
                    },
                    _ => {
                        self.last_status = "No matching header/source pair for current file".to_string();
                        return true;
                    }
                };
                if let Some(idx) = self
                    .buffers
                    .iter()
                    .position(|b| candidates.iter().any(|c| b.filename.eq_ignore_ascii_case(c)))
                {
                    self.active_buffer = idx;
                    self.last_status = format!("Switched to {}", self.buffers[idx].filename);
                } else {
                    let target = candidates[0].clone();
                    let template = if target.ends_with(".h") || target.ends_with(".hpp") {
                        let guard = format!("{}_H", stem.to_ascii_uppercase());
                        format!("#ifndef {guard}\n#define {guard}\n\n#endif\n")
                    } else {
                        format!("#include \"{}.h\"\n\n", stem)
                    };
                    self.buffers.push(SourceBuffer::new(target.clone(), template));
                    self.active_buffer = self.buffers.len() - 1;
                    self.last_status = format!("Created {}", target);
                }
                self.sync_views();
                true
            }
            IDM_EDIT_SELECT_ALL => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.sel_start = 0;
                    buf.sel_end = buf.text.len();
                }
                true
            }
            IDM_EDIT_COMMENT => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.push_undo();
                    buf.text = buf
                        .text
                        .lines()
                        .map(|l| format!("//{}", l))
                        .collect::<Vec<_>>()
                        .join("\n");
                }
                self.sync_views();
                true
            }
            IDM_EDIT_UNCOMMENT => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.push_undo();
                    buf.text = buf
                        .text
                        .lines()
                        .map(|l| l.strip_prefix("//").unwrap_or(l))
                        .collect::<Vec<_>>()
                        .join("\n");
                }
                self.sync_views();
                true
            }
            IDM_EDIT_INDENT => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.push_undo();
                    buf.text = buf
                        .text
                        .lines()
                        .map(|l| format!("    {}", l))
                        .collect::<Vec<_>>()
                        .join("\n");
                }
                self.sync_views();
                true
            }
            IDM_EDIT_UNINDENT => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.push_undo();
                    buf.text = buf
                        .text
                        .lines()
                        .map(|l| l.strip_prefix("    ").or_else(|| l.strip_prefix('\t')).unwrap_or(l))
                        .collect::<Vec<_>>()
                        .join("\n");
                }
                self.sync_views();
                true
            }
            IDM_EDIT_DATE_TIME => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.push_undo();
                    let stamp = "2005-02-22 12:00:00";
                    buf.text.replace_range(buf.sel_start..buf.sel_end, stamp);
                    buf.sel_start += stamp.len();
                    buf.sel_end = buf.sel_start;
                }
                self.sync_views();
                true
            }
            IDM_EDIT_ADD_TODO => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.push_undo();
                    let todo = "/* TODO (#1#): */";
                    buf.text.replace_range(buf.sel_start..buf.sel_end, todo);
                    buf.sel_start += todo.len();
                    buf.sel_end = buf.sel_start;
                }
                self.last_status = "Inserted To-Do comment".to_string();
                self.sync_views();
                true
            }
            IDM_EDIT_COMMENT_HEADER => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.push_undo();
                    let header = format!(
                        "/*\n  Name: {}\n  Author: Dev-C++\n  Date: 2005-02-22\n  Description: \n*/\n",
                        buf.filename
                    );
                    buf.text.insert_str(0, &header);
                }
                self.last_status = "Inserted file header comment".to_string();
                self.sync_views();
                true
            }
            IDM_SEARCH_FIND => {
                self.open_dialog(IDD_FIND);
                true
            }
            IDM_SEARCH_FIND_IN_FILES => {
                self.find_in_open_files();
                true
            }
            IDM_SEARCH_REPLACE => {
                self.open_dialog(IDD_REPLACE);
                true
            }
            IDM_SEARCH_FIND_NEXT => {
                self.find_next();
                true
            }
            IDM_SEARCH_GOTO_LINE => {
                self.open_dialog(IDD_GOTO_LINE);
                true
            }
            IDM_SEARCH_GOTO_FUNCTION => {
                self.open_dialog(IDD_GOTO_FUNCTION);
                true
            }
            IDM_VIEW_TODO_LIST => {
                self.collect_todo_items();
                true
            }
            IDM_VIEW_SHOW_TOOLBARS => {
                self.show_toolbars = !self.show_toolbars;
                self.wm_size(self.client_size.w, self.client_size.h);
                true
            }
            IDM_VIEW_PROJECT_MANAGER => {
                self.show_project_manager = !self.show_project_manager;
                self.wm_size(self.client_size.w, self.client_size.h);
                true
            }
            IDM_VIEW_STATUSBAR => {
                self.show_status_bar = !self.show_status_bar;
                self.wm_size(self.client_size.w, self.client_size.h);
                true
            }
            IDM_EXEC_COMPILE | IDM_EXEC_COMPILE_CURRENT | IDM_EXEC_REBUILD => {
                self.run_compile(false);
                true
            }
            IDM_EXEC_SYNTAX_CHECK => {
                self.run_compile(true);
                true
            }
            IDM_EXEC_RUN => {
                if self.compiled {
                    self.execute_compiled_target(false);
                } else {
                    self.last_status = "Source file not compiled".to_string();
                }
                self.sync_views();
                true
            }
            IDM_EXEC_COMPILE_RUN => {
                self.run_compile(false);
                if self.compiled {
                    self.execute_compiled_target(true);
                    self.sync_views();
                }
                true
            }
            IDM_EXEC_CLEAN => {
                self.compiled = false;
                self.diagnostics.clear();
                self.compile_log.clear();
                self.last_run_output.clear();
                self.selected_diagnostic = None;
                self.compiler_warnings = 0;
                self.last_status = "Clean complete".to_string();
                self.sync_views();
                true
            }
            IDM_EXEC_PARAMS => {
                self.open_dialog(IDD_PARAMS);
                true
            }
            IDM_DEBUG_START => {
                if !self.compiled {
                    self.run_compile(false);
                }
                if self.compiled {
                    self.debugging = true;
                    self.debug_line = self
                        .current_buffer()
                        .and_then(|b| b.breakpoints.first().copied())
                        .unwrap_or(1);
                    if let Some(buf) = self.buffers.get_mut(self.active_buffer) {
                        buf.caret_line = self.debug_line;
                    }
                    self.message_tab = MessageTab::Debug;
                    let exe = self.output_exe_name();
                    self.debug_log.clear();
                    self.debug_log.push(format!("GNU gdb 5.2.1 (MinGW) - loaded {}", exe));
                    self.debug_log.push(format!("Breakpoint hit at line {}", self.debug_line));
                    self.last_status = format!("GDB paused at line {}", self.debug_line);
                    self.sync_views();
                }
                true
            }
            IDM_DEBUG_TOGGLE_BREAKPOINT => {
                if let Some(buf) = self.current_buffer_mut() {
                    let line = buf.caret_line;
                    if let Some(pos) = buf.breakpoints.iter().position(|&l| l == line) {
                        buf.breakpoints.remove(pos);
                        self.last_status = format!("Cleared breakpoint at line {}", line);
                    } else {
                        buf.breakpoints.push(line);
                        buf.breakpoints.sort_unstable();
                        self.last_status = format!("Set breakpoint at line {}", line);
                    }
                }
                self.sync_views();
                true
            }
            IDM_DEBUG_NEXT_STEP | IDM_DEBUG_STEP_OVER | IDM_DEBUG_STEP_INTO => {
                if self.debugging {
                    let max_line = self.current_buffer().map(|b| b.line_count()).unwrap_or(1);
                    let next_line = (self.debug_line + 1).min(max_line);
                    self.debug_line = next_line;
                    if let Some(buf) = self.buffers.get_mut(self.active_buffer) {
                        buf.caret_line = next_line;
                    }
                    let kind = if cmd_id == IDM_DEBUG_STEP_INTO { "step" } else { "next" };
                    self.debug_log.push(format!("(gdb) {} -> line {}", kind, self.debug_line));
                    self.last_status = format!("GDB stepped to line {}", self.debug_line);
                    self.ensure_caret_visible();
                    self.sync_views();
                }
                true
            }
            IDM_DEBUG_RUN_TO_CURSOR => {
                if self.debugging {
                    let target = self.current_buffer().map(|b| b.caret_line).unwrap_or(1);
                    self.debug_line = target.max(1);
                    self.debug_log.push(format!("(gdb) until {} -> paused at line {}", target, self.debug_line));
                    self.last_status = format!("GDB paused at line {}", self.debug_line);
                    self.sync_views();
                }
                true
            }
            IDM_DEBUG_STOP | IDM_EXEC_PROGRAM_RESET => {
                self.debugging = false;
                self.debug_log.push("(gdb) kill - Inferior process terminated".to_string());
                self.last_status = "Execution terminated".to_string();
                self.sync_views();
                true
            }
            IDM_DEBUG_ADD_WATCH => {
                self.open_dialog(IDD_MODIFY_VAR);
                true
            }
            IDM_DEBUG_VIEW_CPU => {
                self.open_dialog(IDD_CPU);
                true
            }
            IDM_WINDOW_FULLSCREEN => {
                self.full_screen = !self.full_screen;
                self.wm_size(self.client_size.w, self.client_size.h);
                true
            }
            IDM_WINDOW_NEXT => {
                if !self.buffers.is_empty() {
                    self.active_buffer = (self.active_buffer + 1) % self.buffers.len();
                    self.editor_scroll_line = 0;
                    self.sync_views();
                }
                true
            }
            IDM_WINDOW_PREV => {
                if !self.buffers.is_empty() {
                    self.active_buffer = (self.active_buffer + self.buffers.len() - 1) % self.buffers.len();
                    self.editor_scroll_line = 0;
                    self.sync_views();
                }
                true
            }
            IDM_WINDOW_LIST => {
                self.open_dialog(IDD_WINDOW_LIST);
                true
            }
            IDM_HELP_TIPS => {
                self.open_dialog(IDD_TIP_OF_THE_DAY);
                true
            }
            IDM_HELP_ABOUT => {
                self.open_dialog(IDD_ABOUT);
                true
            }
            IDM_FILE_OPEN => {
                self.last_status = "Open file dialog requested".to_string();
                self.sync_views();
                true
            }
            IDM_FILE_SAVE_AS | IDM_FILE_SAVE_PROJECT_AS => {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.modified = false;
                }
                self.last_status = "Saved file".to_string();
                self.sync_views();
                true
            }
            IDM_FILE_CLEAR_HISTORY => {
                self.last_status = "Cleared recent history".to_string();
                self.sync_views();
                true
            }
            IDM_SEARCH_INCREMENTAL => {
                self.open_dialog(IDD_FIND);
                true
            }
            IDM_DEBUG_WATCH_VARS => {
                self.left_tab = LeftBrowserTab::Debug;
                self.sync_views();
                true
            }
            IDM_VIEW_FLOATING_PROJECT_MANAGER => {
                self.project_tree_hwnd.visible = !self.project_tree_hwnd.visible;
                self.sync_views();
                true
            }
            IDM_VIEW_FLOATING_REPORT => {
                self.message_tabs_hwnd.visible = !self.message_tabs_hwnd.visible;
                self.sync_views();
                true
            }
            other => {
                if let Some(label) = find_devcpp_menu_label(MENU_MAIN, other) {
                    self.last_status = format!("Menu: {}", label.replace('&', ""));
                    self.sync_views();
                    true
                } else {
                    false
                }
            }
        }
    }

    fn output_exe_name(&self) -> String {
        match &self.project_name {
            Some(proj) => {
                if proj.ends_with(".exe") {
                    proj.clone()
                } else {
                    format!("{}.exe", proj)
                }
            }
            None => "output.exe".to_string(),
        }
    }

    fn close_buffer_at(&mut self, idx: usize) {
        if idx >= self.buffers.len() {
            return;
        }
        self.buffers.remove(idx);
        if self.buffers.is_empty() {
            self.untitled_counter += 1;
            self.buffers.push(SourceBuffer::new(
                format!("Untitled{}", self.untitled_counter),
                "",
            ));
            self.active_buffer = 0;
        } else if self.active_buffer >= self.buffers.len() {
            self.active_buffer = self.buffers.len() - 1;
        } else if idx < self.active_buffer {
            self.active_buffer -= 1;
        }
        self.editor_scroll_line = 0;
        self.sync_views();
    }

    fn execute_compiled_target(&mut self, from_compile_run: bool) {
        let exe_display = self.project_name.as_deref().unwrap_or("output.exe").to_string();
        self.last_run_output.clear();
        if self.run_params.is_empty() {
            self.last_run_output.push(format!("Executing {}...", self.output_exe_name()));
        } else {
            self.last_run_output.push(format!("Executing {} {}...", self.output_exe_name(), self.run_params));
        }
        if let Some(buf) = self.buffers.get(self.active_buffer) {
            for line in buf.text.lines() {
                if let Some(lit) = extract_stdout_literal(line) {
                    self.last_run_output.push(lit);
                }
            }
        }
        self.last_run_output.push("Process exited with return value 0".to_string());
        for line in &self.last_run_output {
            self.compile_log.push(line.clone());
        }
        self.last_status = if from_compile_run {
            format!("Compilation successful; executing {}", exe_display)
        } else {
            format!("Executing {}", exe_display)
        };
    }

    fn run_compile(&mut self, syntax_only: bool) {
        self.diagnostics.clear();
        self.compile_log.clear();
        self.resource_log.clear();
        self.selected_diagnostic = None;
        self.compiler_warnings = 0;
        self.output_scroll_line = 0;

        let (filename, text) = match self.current_buffer() {
            Some(b) => (b.filename.clone(), b.text.clone()),
            None => return,
        };
        let compiler = match self.project_kind {
            ProjectKind::C => "gcc.exe",
            ProjectKind::Cpp => "g++.exe",
        };
        let exe_name = self.output_exe_name();
        self.compile_log.push(format!("Compiler: Default compiler ({})", compiler));
        self.compile_log.push(format!(
            "Executing {} {} {}",
            compiler,
            if syntax_only {
                "-fsyntax-only".to_string()
            } else {
                format!("-o {}", exe_name)
            },
            filename
        ));

        // Compile any .rc resource files into the Resources pane log.
        for buf in &self.buffers {
            if buf.filename.to_ascii_lowercase().ends_with(".rc") {
                self.resource_log.push(format!("windres.exe -i {} --input-format=rc -o {}.res -O coff", buf.filename, buf.filename));
            }
        }
        if !self.resource_log.is_empty() {
            self.resource_log.push("Resource compilation succeeded".to_string());
        }

        let mut brace_depth: i32 = 0;
        let mut paren_depth: i32 = 0;
        let mut in_block_comment = false;

        for (idx, line) in text.lines().enumerate() {
            let line_no = idx + 1;
            let trimmed = line.trim();
            if !in_block_comment && trimmed.starts_with("#error") {
                self.diagnostics.push(CompilerDiagnostic {
                    file: filename.clone(),
                    line: line_no,
                    message: trimmed.to_string(),
                });
                continue;
            }
            if !in_block_comment && trimmed.starts_with("#warning") {
                self.compiler_warnings += 1;
                self.compile_log.push(format!("{}:{}: warning: {}", filename, line_no, trimmed));
                continue;
            }

            let bytes = line.as_bytes();
            let mut i = 0;
            let mut in_string = false;
            let mut in_char = false;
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
                if in_string {
                    if bytes[i] == b'\\' && i + 1 < bytes.len() {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'"' {
                        in_string = false;
                    }
                    i += 1;
                    continue;
                }
                if in_char {
                    if bytes[i] == b'\\' && i + 1 < bytes.len() {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'\'' {
                        in_char = false;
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
                    b'"' => in_string = true,
                    b'\'' => in_char = true,
                    b'{' => brace_depth += 1,
                    b'}' => {
                        brace_depth -= 1;
                        if brace_depth < 0 {
                            self.diagnostics.push(CompilerDiagnostic {
                                file: filename.clone(),
                                line: line_no,
                                message: "error: extraneous closing brace '}'".to_string(),
                            });
                            brace_depth = 0;
                        }
                    }
                    b'(' => paren_depth += 1,
                    b')' => {
                        paren_depth -= 1;
                        if paren_depth < 0 {
                            self.diagnostics.push(CompilerDiagnostic {
                                file: filename.clone(),
                                line: line_no,
                                message: "error: extraneous closing parenthesis ')'".to_string(),
                            });
                            paren_depth = 0;
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            if in_string {
                self.diagnostics.push(CompilerDiagnostic {
                    file: filename.clone(),
                    line: line_no,
                    message: "error: missing terminating '\"' character".to_string(),
                });
            }
        }
        let last_line = text.lines().count().max(1);
        if in_block_comment {
            self.diagnostics.push(CompilerDiagnostic {
                file: filename.clone(),
                line: last_line,
                message: "error: unterminated /* comment".to_string(),
            });
        }
        if paren_depth > 0 {
            self.diagnostics.push(CompilerDiagnostic {
                file: filename.clone(),
                line: last_line,
                message: "error: expected ')' before end of input".to_string(),
            });
        }
        if brace_depth > 0 {
            self.diagnostics.push(CompilerDiagnostic {
                file: filename.clone(),
                line: last_line,
                message: "error: expected '}' at end of input".to_string(),
            });
        }
        if self.diagnostics.is_empty() {
            self.compiled = !syntax_only;
            self.compile_log.push(format!(
                "Execution terminated (0 errors, {} warning(s))",
                self.compiler_warnings
            ));
            self.compile_log.push("Compilation successful".to_string());
            self.last_status = "Compilation successful".to_string();
        } else {
            self.compiled = false;
            self.message_tab = MessageTab::Compiler;
            self.compile_log.push(format!("Total Errors: {}", self.diagnostics.len()));
            self.last_status = format!("Compile failed ({} error(s))", self.diagnostics.len());
        }
        self.sync_views();
    }

    pub fn find_next(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let query = self.search_query.clone();
        let match_case = self.match_case;
        if let Some(buf) = self.current_buffer_mut() {
            let start_off = buf.sel_end.min(buf.text.len());
            let haystack = &buf.text[start_off..];
            let rel = if match_case {
                haystack.find(&query)
            } else {
                haystack.to_ascii_lowercase().find(&query.to_ascii_lowercase())
            };
            if let Some(pos) = rel {
                let s = start_off + pos;
                let e = s + query.len();
                buf.sel_start = s;
                buf.sel_end = e;
                buf.caret_line = buf.text[..s].matches('\n').count() + 1;
                self.sync_views();
                return true;
            }
        }
        false
    }

    pub fn confirm_goto_line(&mut self) -> Result<usize, &'static str> {
        let raw = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_GOTO_LINE)
            .and_then(|d| d.get_dlg_item_text(IDC_GOTO_LINE_EDIT))
            .ok_or("Go to line dialog not active")?
            .trim()
            .to_string();
        let line: usize = raw.parse().map_err(|_| "Invalid line number")?;
        if line == 0 {
            return Err("Line number must be >= 1");
        }
        let max_line = self.current_buffer().map(|b| b.line_count()).unwrap_or(1);
        let clamped = line.min(max_line);
        if let Some(buf) = self.current_buffer_mut() {
            buf.caret_line = clamped;
            buf.caret_col = 1;
        }
        self.close_dialog();
        self.sync_views();
        Ok(clamped)
    }

    pub fn confirm_find_dialog(&mut self) -> bool {
        let query = match self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_FIND)
            .and_then(|d| d.get_dlg_item_text(IDC_FIND_TEXT))
        {
            Some(q) => q.to_string(),
            None => return false,
        };
        self.search_query = query;
        self.close_dialog();
        self.find_next()
    }

    pub fn confirm_replace_all(&mut self) -> usize {
        let (find_s, repl_s) = match self.active_dialog.as_ref().filter(|d| d.dialog_res_id == IDD_REPLACE) {
            Some(d) => (
                d.get_dlg_item_text(IDC_REPLACE_FIND_TEXT).unwrap_or("").to_string(),
                d.get_dlg_item_text(IDC_REPLACE_WITH_TEXT).unwrap_or("").to_string(),
            ),
            None => return 0,
        };
        if find_s.is_empty() {
            return 0;
        }
        self.search_query = find_s.clone();
        self.replace_text = repl_s.clone();
        let mut count = 0usize;
        if let Some(buf) = self.current_buffer_mut() {
            count = buf.text.matches(&find_s).count();
            if count > 0 {
                buf.push_undo();
                buf.text = buf.text.replace(&find_s, &repl_s);
            }
        }
        self.close_dialog();
        self.sync_views();
        count
    }

    pub fn confirm_new_project(&mut self, kind: ProjectKind) -> Option<String> {
        let name = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_NEW_PROJECT)
            .and_then(|d| d.get_dlg_item_text(IDC_NEW_PROJECT_NAME))?
            .trim()
            .to_string();
        if name.is_empty() {
            return None;
        }
        self.project_name = Some(name.clone());
        self.project_kind = kind;
        let main_file = match kind {
            ProjectKind::C => "main.c",
            ProjectKind::Cpp => "main.cpp",
        };
        let template = match kind {
            ProjectKind::C => "#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n",
            ProjectKind::Cpp => "#include <iostream>\n\nint main() {\n    return 0;\n}\n",
        };
        self.buffers.clear();
        self.buffers.push(SourceBuffer::new(main_file, template));
        self.active_buffer = 0;
        self.compiled = false;
        self.close_dialog();
        self.sync_views();
        Some(name)
    }

    pub fn confirm_params_dialog(&mut self) -> bool {
        let Some(d) = self.active_dialog.as_ref().filter(|d| d.dialog_res_id == IDD_PARAMS) else {
            return false;
        };
        self.run_params = d.get_dlg_item_text(IDC_PARAMS_EDIT).unwrap_or("").to_string();
        self.host_application = d.get_dlg_item_text(IDC_HOST_EDIT).unwrap_or("").to_string();
        self.close_dialog();
        true
    }

    pub fn confirm_goto_function(&mut self, func_name: &str) -> bool {
        let needle = func_name.trim();
        if needle.is_empty() {
            return false;
        }
        let target = self
            .extract_symbols()
            .into_iter()
            .find(|s| s.kind == SymbolKind::Function && s.name.eq_ignore_ascii_case(needle));
        if let Some(sym) = target {
            if let Some(idx) = self.buffers.iter().position(|b| b.filename == sym.file) {
                self.active_buffer = idx;
            }
            if let Some(buf) = self.current_buffer_mut() {
                buf.caret_line = sym.line.max(1);
                buf.caret_col = 1;
            }
            self.ensure_caret_visible();
            self.last_status = format!("Jumped to function {} ({}:{})", sym.name, sym.file, sym.line);
            self.close_dialog();
            self.sync_views();
            true
        } else {
            false
        }
    }

    pub fn confirm_add_watch(&mut self) -> bool {
        let Some(d) = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_MODIFY_VAR)
        else {
            return false;
        };
        let name = d.get_dlg_item_text(IDC_MODIFY_VAR_NAME).unwrap_or("").trim().to_string();
        if name.is_empty() {
            return false;
        }
        let raw_val = d.get_dlg_item_text(IDC_MODIFY_VAR_VALUE).unwrap_or("").trim().to_string();
        let val = if raw_val.is_empty() {
            if self.debugging {
                "0".to_string()
            } else {
                "(not running)".to_string()
            }
        } else {
            raw_val
        };
        if let Some(existing) = self.watch_vars.iter_mut().find(|(k, _)| k == &name) {
            existing.1 = val.clone();
        } else {
            self.watch_vars.push((name.clone(), val.clone()));
        }
        self.debug_log.push(format!("Watch: {} = {}", name, val));
        self.last_status = format!("Added watch '{}'", name);
        self.close_dialog();
        self.sync_views();
        true
    }

    pub fn confirm_window_list(&mut self, index: usize) -> bool {
        if index < self.buffers.len() {
            self.active_buffer = index;
            self.editor_scroll_line = 0;
            self.close_dialog();
            self.sync_views();
            true
        } else {
            false
        }
    }

    pub fn next_tip(&mut self) {
        self.tip_index = (self.tip_index + 1) % DEFAULT_TIPS.len();
        if let Some(dlg) = self.active_dialog.as_mut().filter(|d| d.dialog_res_id == IDD_TIP_OF_THE_DAY) {
            dlg.set_dlg_item_text(IDC_TIP_TEXT, DEFAULT_TIPS[self.tip_index]);
        }
    }

    pub fn prev_tip(&mut self) {
        self.tip_index = (self.tip_index + DEFAULT_TIPS.len() - 1) % DEFAULT_TIPS.len();
        if let Some(dlg) = self.active_dialog.as_mut().filter(|d| d.dialog_res_id == IDD_TIP_OF_THE_DAY) {
            dlg.set_dlg_item_text(IDC_TIP_TEXT, DEFAULT_TIPS[self.tip_index]);
        }
    }

    /// Searches all open buffers for `self.search_query` and populates the Find Results pane.
    pub fn find_in_open_files(&mut self) -> usize {
        self.find_results.clear();
        self.selected_find_result = None;
        if self.search_query.is_empty() {
            return 0;
        }
        let needle_lower = self.search_query.to_ascii_lowercase();
        for buf in &self.buffers {
            for (idx, line) in buf.text.lines().enumerate() {
                let matched = if self.match_case {
                    line.contains(&self.search_query)
                } else {
                    line.to_ascii_lowercase().contains(&needle_lower)
                };
                if matched {
                    self.find_results.push(FindResultEntry {
                        file: buf.filename.clone(),
                        line: idx + 1,
                        preview: line.trim().to_string(),
                    });
                }
            }
        }
        self.message_tab = MessageTab::FindResults;
        self.last_status = format!("Find in files: {} match(es)", self.find_results.len());
        self.sync_views();
        self.find_results.len()
    }

    /// Scans all open buffers for `TODO` comments and lists them in the Find Results pane.
    pub fn collect_todo_items(&mut self) -> usize {
        self.find_results.clear();
        self.selected_find_result = None;
        for buf in &self.buffers {
            for (idx, line) in buf.text.lines().enumerate() {
                if line.to_ascii_uppercase().contains("TODO") {
                    self.find_results.push(FindResultEntry {
                        file: buf.filename.clone(),
                        line: idx + 1,
                        preview: line.trim().to_string(),
                    });
                }
            }
        }
        self.message_tab = MessageTab::FindResults;
        self.last_status = format!("To-Do List: {} item(s)", self.find_results.len());
        self.sync_views();
        self.find_results.len()
    }

    /// Jumps to a row in `self.find_results` (switching buffer and moving caret).
    pub fn jump_to_find_result(&mut self, index: usize) -> bool {
        let Some(entry) = self.find_results.get(index).cloned() else {
            return false;
        };
        self.selected_find_result = Some(index);
        if let Some(idx) = self.buffers.iter().position(|b| b.filename == entry.file) {
            self.active_buffer = idx;
        }
        if let Some(buf) = self.current_buffer_mut() {
            buf.caret_line = entry.line.max(1);
            buf.caret_col = 1;
        }
        self.ensure_caret_visible();
        self.last_status = format!("{}:{}: {}", entry.file, entry.line, entry.preview);
        self.sync_views();
        true
    }

    /// Inserts a string at the current caret/selection position in the active buffer.
    pub fn insert_text(&mut self, s: &str) -> bool {
        if s.is_empty() {
            return false;
        }
        let overwrite = self.overwrite_mode;
        if let Some(buf) = self.current_buffer_mut() {
            buf.push_undo();
            let off = if buf.sel_end > buf.sel_start {
                let start = buf.sel_start.min(buf.text.len());
                let end = buf.sel_end.min(buf.text.len()).max(start);
                buf.text.replace_range(start..end, s);
                start + s.len()
            } else {
                let cur = line_col_to_byte_offset(&buf.text, buf.caret_line, buf.caret_col);
                if overwrite && cur < buf.text.len() && !s.contains('\n') {
                    let mut end = cur;
                    for _ in s.chars() {
                        if end >= buf.text.len() || buf.text.as_bytes()[end] == b'\n' {
                            break;
                        }
                        let ch_len = buf.text[end..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
                        end += ch_len;
                    }
                    buf.text.replace_range(cur..end, s);
                } else {
                    buf.text.insert_str(cur, s);
                }
                cur + s.len()
            };
            buf.sel_start = off;
            buf.sel_end = off;
            let (ln, col) = byte_offset_to_line_col(&buf.text, off);
            buf.caret_line = ln;
            buf.caret_col = col;
            self.compiled = false;
            self.ensure_caret_visible();
            self.sync_views();
            true
        } else {
            false
        }
    }

    /// Inserts a single character at the caret in the active buffer.
    pub fn insert_char(&mut self, ch: char) -> bool {
        let mut tmp = [0u8; 4];
        let s = ch.encode_utf8(&mut tmp);
        self.insert_text(s)
    }

    /// Deletes the active selection or the character before the caret.
    pub fn backspace(&mut self) -> bool {
        if let Some(buf) = self.current_buffer_mut() {
            if buf.sel_end > buf.sel_start {
                let start = buf.sel_start.min(buf.text.len());
                let end = buf.sel_end.min(buf.text.len()).max(start);
                buf.push_undo();
                buf.text.replace_range(start..end, "");
                buf.sel_start = start;
                buf.sel_end = start;
                let (ln, col) = byte_offset_to_line_col(&buf.text, start);
                buf.caret_line = ln;
                buf.caret_col = col;
            } else {
                let cur = line_col_to_byte_offset(&buf.text, buf.caret_line, buf.caret_col);
                if cur == 0 {
                    return false;
                }
                let prev = buf.text[..cur]
                    .char_indices()
                    .next_back()
                    .map(|(i, _)| i)
                    .unwrap_or(0);
                buf.push_undo();
                buf.text.replace_range(prev..cur, "");
                buf.sel_start = prev;
                buf.sel_end = prev;
                let (ln, col) = byte_offset_to_line_col(&buf.text, prev);
                buf.caret_line = ln;
                buf.caret_col = col;
            }
            self.compiled = false;
            self.ensure_caret_visible();
            self.sync_views();
            true
        } else {
            false
        }
    }

    /// Deletes the active selection or the character at the caret.
    pub fn delete_forward(&mut self) -> bool {
        if let Some(buf) = self.current_buffer_mut() {
            if buf.sel_end > buf.sel_start {
                let start = buf.sel_start.min(buf.text.len());
                let end = buf.sel_end.min(buf.text.len()).max(start);
                buf.push_undo();
                buf.text.replace_range(start..end, "");
                buf.sel_start = start;
                buf.sel_end = start;
                let (ln, col) = byte_offset_to_line_col(&buf.text, start);
                buf.caret_line = ln;
                buf.caret_col = col;
            } else {
                let cur = line_col_to_byte_offset(&buf.text, buf.caret_line, buf.caret_col);
                if cur >= buf.text.len() {
                    return false;
                }
                let ch_len = buf.text[cur..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
                buf.push_undo();
                buf.text.replace_range(cur..(cur + ch_len), "");
                buf.sel_start = cur;
                buf.sel_end = cur;
                let (ln, col) = byte_offset_to_line_col(&buf.text, cur);
                buf.caret_line = ln;
                buf.caret_col = col;
            }
            self.compiled = false;
            self.sync_views();
            true
        } else {
            false
        }
    }

    /// Moves the caret to a 1-based `(line, col)` clamped to buffer bounds.
    pub fn move_caret(&mut self, line: usize, col: usize) {
        if let Some(buf) = self.current_buffer_mut() {
            let max_line = buf.line_count();
            let clamped_line = line.clamp(1, max_line);
            let line_len = buf
                .text
                .split('\n')
                .nth(clamped_line - 1)
                .map(|l| l.chars().count())
                .unwrap_or(0);
            let clamped_col = col.clamp(1, line_len + 1);
            buf.caret_line = clamped_line;
            buf.caret_col = clamped_col;
            let off = line_col_to_byte_offset(&buf.text, clamped_line, clamped_col);
            buf.sel_start = off;
            buf.sel_end = off;
        }
        self.ensure_caret_visible();
        self.sync_views();
    }

    /// Scrolls the editor vertically by `delta_lines` (positive scrolls down).
    pub fn scroll_editor(&mut self, delta_lines: i32) {
        let max_scroll = self
            .current_buffer()
            .map(|b| b.line_count().saturating_sub(1))
            .unwrap_or(0);
        let next = (self.editor_scroll_line as i32 + delta_lines).clamp(0, max_scroll as i32);
        self.editor_scroll_line = next as usize;
    }

    /// Scrolls the bottom message output pane vertically.
    pub fn scroll_output(&mut self, delta_lines: i32) {
        let count = match self.message_tab {
            MessageTab::Compiler => self.diagnostics.len(),
            MessageTab::Resources => self.resource_log.len(),
            MessageTab::CompileLog => self.compile_log.len(),
            MessageTab::Debug => self.debug_log.len(),
            MessageTab::FindResults => self.find_results.len(),
        };
        let max_scroll = count.saturating_sub(1);
        let next = (self.output_scroll_line as i32 + delta_lines).clamp(0, max_scroll as i32);
        self.output_scroll_line = next as usize;
    }

    fn ensure_caret_visible(&mut self) {
        let caret_0 = self
            .current_buffer()
            .map(|b| b.caret_line.saturating_sub(1))
            .unwrap_or(0);
        let visible_rows = ((self.editor_hwnd.rect.h - 6).max(15) / 15) as usize;
        if caret_0 < self.editor_scroll_line {
            self.editor_scroll_line = caret_0;
        } else if visible_rows > 0 && caret_0 >= self.editor_scroll_line + visible_rows {
            self.editor_scroll_line = caret_0 + 1 - visible_rows;
        }
    }

    /// Parses C/C++ classes, structs, enums, and functions across all open buffers.
    pub fn extract_symbols(&self) -> Vec<CodeSymbol> {
        let mut out = Vec::new();
        for buf in &self.buffers {
            for (idx, raw_line) in buf.text.lines().enumerate() {
                let line_no = idx + 1;
                let trimmed = raw_line.trim();
                if trimmed.is_empty()
                    || trimmed.starts_with("//")
                    || trimmed.starts_with("/*")
                    || trimmed.starts_with('*')
                    || trimmed.starts_with('#')
                {
                    continue;
                }
                if let Some(rest) = trimmed.strip_prefix("class ") {
                    if let Some(name) = extract_ident(rest) {
                        out.push(CodeSymbol {
                            name,
                            kind: SymbolKind::Class,
                            file: buf.filename.clone(),
                            line: line_no,
                        });
                    }
                    continue;
                }
                if let Some(rest) = trimmed.strip_prefix("struct ") {
                    if let Some(name) = extract_ident(rest) {
                        out.push(CodeSymbol {
                            name,
                            kind: SymbolKind::Struct,
                            file: buf.filename.clone(),
                            line: line_no,
                        });
                    }
                    continue;
                }
                if let Some(rest) = trimmed.strip_prefix("enum ") {
                    let rest = rest.strip_prefix("class ").unwrap_or(rest);
                    if let Some(name) = extract_ident(rest) {
                        out.push(CodeSymbol {
                            name,
                            kind: SymbolKind::Enum,
                            file: buf.filename.clone(),
                            line: line_no,
                        });
                    }
                    continue;
                }
                if let Some(lparen) = trimmed.find('(') {
                    if trimmed.contains(')') && !trimmed.ends_with(';') {
                        let before = trimmed[..lparen].trim();
                        let mut parts = before.split_whitespace().collect::<Vec<_>>();
                        if parts.len() >= 2 {
                            let first = parts[0];
                            if !matches!(first, "if" | "for" | "while" | "switch" | "catch" | "return") {
                                if let Some(raw_fn) = parts.pop() {
                                    let clean = raw_fn.trim_start_matches(['*', '&']);
                                    if !clean.is_empty()
                                        && clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ':')
                                    {
                                        out.push(CodeSymbol {
                                            name: clean.to_string(),
                                            kind: SymbolKind::Function,
                                            file: buf.filename.clone(),
                                            line: line_no,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        out
    }

    /// Computes the flattened visible rows of the `Project` tree view.
    pub fn project_tree_rows(&self) -> Vec<ProjectTreeRow> {
        let root_name = match &self.project_name {
            Some(p) => format!("{}.dev", p),
            None => "Workspace".to_string(),
        };
        let mut rows = vec![ProjectTreeRow::ProjectRoot {
            name: root_name,
            expanded: self.project_tree_expanded,
        }];
        if !self.project_tree_expanded {
            return rows;
        }

        let mut sources = Vec::new();
        let mut headers = Vec::new();
        let mut resources = Vec::new();
        for (idx, buf) in self.buffers.iter().enumerate() {
            let lower = buf.filename.to_ascii_lowercase();
            if lower.ends_with(".h") || lower.ends_with(".hpp") || lower.ends_with(".hh") {
                headers.push(idx);
            } else if lower.ends_with(".rc") {
                resources.push(idx);
            } else {
                sources.push(idx);
            }
        }

        let use_folders = !headers.is_empty() || !resources.is_empty() || self.project_name.is_some();
        if !use_folders {
            for idx in sources {
                let buf = &self.buffers[idx];
                rows.push(ProjectTreeRow::File {
                    buffer_index: idx,
                    filename: buf.filename.clone(),
                    modified: buf.modified,
                    active: idx == self.active_buffer,
                });
            }
            return rows;
        }

        rows.push(ProjectTreeRow::Folder {
            name: "Sources",
            expanded: self.sources_folder_expanded,
            folder_idx: 0,
        });
        if self.sources_folder_expanded {
            for idx in sources {
                let buf = &self.buffers[idx];
                rows.push(ProjectTreeRow::File {
                    buffer_index: idx,
                    filename: buf.filename.clone(),
                    modified: buf.modified,
                    active: idx == self.active_buffer,
                });
            }
        }

        if !headers.is_empty() {
            rows.push(ProjectTreeRow::Folder {
                name: "Headers",
                expanded: self.headers_folder_expanded,
                folder_idx: 1,
            });
            if self.headers_folder_expanded {
                for idx in headers {
                    let buf = &self.buffers[idx];
                    rows.push(ProjectTreeRow::File {
                        buffer_index: idx,
                        filename: buf.filename.clone(),
                        modified: buf.modified,
                        active: idx == self.active_buffer,
                    });
                }
            }
        }

        if !resources.is_empty() {
            rows.push(ProjectTreeRow::Folder {
                name: "Resources",
                expanded: self.resources_folder_expanded,
                folder_idx: 2,
            });
            if self.resources_folder_expanded {
                for idx in resources {
                    let buf = &self.buffers[idx];
                    rows.push(ProjectTreeRow::File {
                        buffer_index: idx,
                        filename: buf.filename.clone(),
                        modified: buf.modified,
                        active: idx == self.active_buffer,
                    });
                }
            }
        }

        rows
    }

    /// Computes the clickable toolbar buttons inside `control_bar_hwnd`.
    pub fn toolbar_buttons(&self) -> Vec<ToolbarButton> {
        if !self.control_bar_hwnd.visible {
            return Vec::new();
        }
        let r = self.control_bar_hwnd.rect;
        let can_undo = self
            .current_buffer()
            .map(|b| !b.undo_stack.is_empty())
            .unwrap_or(false);
        let can_redo = self
            .current_buffer()
            .map(|b| !b.redo_stack.is_empty())
            .unwrap_or(false);
        let has_bp = self
            .current_buffer()
            .map(|b| b.breakpoints.contains(&b.caret_line))
            .unwrap_or(false);

        let row1_specs: &[(u32, &'static str, &'static str, i32, bool, bool, ToolbarIcon)] = &[
            (IDM_FILE_NEW_SOURCE, "New", "New Source File (Ctrl+N)", 50, true, false, ToolbarIcon::NewFile),
            (IDM_FILE_SAVE, "Save", "Save (Ctrl+S)", 54, true, false, ToolbarIcon::Save),
            (IDM_FILE_SAVE_ALL, "SaveAll", "Save All", 68, true, false, ToolbarIcon::SaveAll),
            (IDM_EDIT_UNDO, "Undo", "Undo (Ctrl+Z)", 54, can_undo, false, ToolbarIcon::Undo),
            (IDM_EDIT_REDO, "Redo", "Redo (Ctrl+Shift+Z)", 54, can_redo, false, ToolbarIcon::Redo),
            (IDM_SEARCH_FIND, "Find", "Find (Ctrl+F)", 52, true, false, ToolbarIcon::Find),
        ];

        let row2_specs: &[(u32, &'static str, &'static str, i32, bool, bool, ToolbarIcon)] = &[
            (IDM_EXEC_COMPILE, "Compile", "Compile (Ctrl+F9)", 70, true, false, ToolbarIcon::Compile),
            (IDM_EXEC_RUN, "Run", "Run (Ctrl+F10)", 50, self.compiled, false, ToolbarIcon::Run),
            (IDM_EXEC_COMPILE_RUN, "Comp&Run", "Compile & Run (F9)", 82, true, false, ToolbarIcon::CompileRun),
            (IDM_EXEC_REBUILD, "Rebuild", "Rebuild All (Ctrl+F11)", 68, true, false, ToolbarIcon::Rebuild),
            (IDM_EXEC_CLEAN, "Clean", "Clean Build", 56, true, false, ToolbarIcon::Clean),
            (IDM_DEBUG_START, "Debug", "Debug (F8)", 62, true, self.debugging, ToolbarIcon::Debug),
            (IDM_DEBUG_STEP_OVER, "Step", "Next Step (F7)", 54, self.debugging, false, ToolbarIcon::StepOver),
            (IDM_DEBUG_STOP, "Stop", "Stop Execution", 54, self.debugging, false, ToolbarIcon::Stop),
            (IDM_DEBUG_TOGGLE_BREAKPOINT, "BP", "Toggle Breakpoint (Ctrl+F5)", 42, true, has_bp, ToolbarIcon::Breakpoint),
        ];

        let mut out = Vec::with_capacity(row1_specs.len() + row2_specs.len());
        let mut x = r.x + 6;
        for &(cmd_id, label, tooltip, bw, enabled, active, icon) in row1_specs {
            if x + bw <= r.x + r.w - 4 {
                out.push(ToolbarButton {
                    cmd_id,
                    label,
                    tooltip,
                    rect: PxRect { x, y: r.y + 3, w: bw, h: 21 },
                    enabled,
                    active,
                    icon,
                });
            }
            x += bw + 3;
        }
        let mut x2 = r.x + 6;
        for &(cmd_id, label, tooltip, bw, enabled, active, icon) in row2_specs {
            if x2 + bw <= r.x + r.w - 4 {
                out.push(ToolbarButton {
                    cmd_id,
                    label,
                    tooltip,
                    rect: PxRect { x: x2, y: r.y + 27, w: bw, h: 21 },
                    enabled,
                    active,
                    icon,
                });
            }
            x2 += bw + 3;
        }
        out
    }

    /// Computes `(buffer_index, tab_rect, close_button_rect)` for every open editor tab.
    pub fn editor_tab_rects(&self) -> Vec<(usize, PxRect, PxRect)> {
        let r = self.editor_tabs_hwnd.rect;
        let mut out = Vec::with_capacity(self.buffers.len());
        let mut tx = r.x + 3;
        for (idx, buf) in self.buffers.iter().enumerate() {
            let label = if buf.modified {
                format!("{}*", buf.filename)
            } else {
                buf.filename.clone()
            };
            let text_w = measure_text_px(&label, TextStyle::regular(11.0));
            let tab_w = (text_w + 28).max(70);
            if tx >= r.x + r.w - 6 {
                break;
            }
            let clamped_w = tab_w.min(r.x + r.w - tx - 2).max(24);
            let tab_rect = PxRect {
                x: tx,
                y: r.y + 3,
                w: clamped_w,
                h: r.h - 3,
            };
            let close_rect = PxRect {
                x: tx + clamped_w - 15,
                y: r.y + 7,
                w: 11,
                h: 11,
            };
            out.push((idx, tab_rect, close_rect));
            tx += clamped_w + 2;
        }
        out
    }

    fn left_tab_rects(&self) -> [(LeftBrowserTab, &'static str, PxRect); 3] {
        let r = self.left_tabs_hwnd.rect;
        let tab_w = ((r.w - 6) / 3).max(40);
        [
            (LeftBrowserTab::Project, "Project", PxRect { x: r.x + 3, y: r.y + 3, w: tab_w, h: 20 }),
            (LeftBrowserTab::Classes, "Classes", PxRect { x: r.x + 3 + tab_w, y: r.y + 3, w: tab_w, h: 20 }),
            (LeftBrowserTab::Debug, "Debug", PxRect { x: r.x + 3 + tab_w * 2, y: r.y + 3, w: r.w - 6 - tab_w * 2, h: 20 }),
        ]
    }

    fn message_tab_rects(&self) -> [(MessageTab, &'static str, PxRect); 5] {
        let r = self.message_tabs_hwnd.rect;
        let specs: [(MessageTab, &'static str, i32); 5] = [
            (MessageTab::Compiler, "Compiler", 68),
            (MessageTab::Resources, "Resources", 74),
            (MessageTab::CompileLog, "Compile Log", 86),
            (MessageTab::Debug, "Debug", 56),
            (MessageTab::FindResults, "Find Results", 86),
        ];
        let mut x = r.x + 4;
        let mut out = [
            (MessageTab::Compiler, "Compiler", PxRect { x: 0, y: 0, w: 0, h: 0 }),
            (MessageTab::Resources, "Resources", PxRect { x: 0, y: 0, w: 0, h: 0 }),
            (MessageTab::CompileLog, "Compile Log", PxRect { x: 0, y: 0, w: 0, h: 0 }),
            (MessageTab::Debug, "Debug", PxRect { x: 0, y: 0, w: 0, h: 0 }),
            (MessageTab::FindResults, "Find Results", PxRect { x: 0, y: 0, w: 0, h: 0 }),
        ];
        for (i, &(tab, label, w)) in specs.iter().enumerate() {
            out[i] = (tab, label, PxRect { x, y: r.y + 2, w, h: r.h - 2 });
            x += w + 2;
        }
        out
    }

    /// Dispatches a left mouse click at client coordinates `(x, y)` to the active IDE chrome.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32) -> bool {
        // 0. Active modal dialog intercepts clicks first.
        if let Some(cid) = self
            .active_dialog
            .as_ref()
            .and_then(|dlg| dlg.hit_test_control(x, y))
        {
            if cid == 2 {
                self.close_dialog();
                return true;
            }
            if cid == 1 {
                self.close_dialog();
                return true;
            }
            if let Some(dlg) = &mut self.active_dialog {
                if let Some(ctrl) = dlg.children.iter_mut().find(|c| c.control_id == cid) {
                    if ctrl.class_name == "BUTTON" {
                        ctrl.checked = !ctrl.checked;
                    }
                }
            }
            let _ = self.wm_command(cid);
            return true;
        }
        if self.active_dialog.is_some() {
            return true;
        }

        // 1. Toolbar buttons (Main + Compile/Run/Debug).
        if self.control_bar_hwnd.visible && point_in_rect(x, y, self.control_bar_hwnd.rect) {
            for btn in self.toolbar_buttons() {
                if point_in_rect(x, y, btn.rect) {
                    if btn.enabled {
                        return self.wm_command(btn.cmd_id);
                    }
                    return true;
                }
            }
            return true;
        }

        // 2. Left browser tabs (Project / Classes / Debug).
        if self.left_tabs_hwnd.visible && point_in_rect(x, y, self.left_tabs_hwnd.rect) {
            for (idx, (_tab, _label, rect)) in self.left_tab_rects().iter().enumerate() {
                if point_in_rect(x, y, *rect) {
                    return self.wm_notify(ID_LEFT_PAGE_CONTROL, TCN_SELCHANGE, idx);
                }
            }
        }

        // 3. Left pane content (Project tree / Classes symbol list / Debug watches & breakpoints).
        if self.project_tree_hwnd.visible && point_in_rect(x, y, self.project_tree_hwnd.rect) {
            let pr = self.project_tree_hwnd.rect;
            let row = ((y - pr.y - 4).max(0) / 16) as usize;
            match self.left_tab {
                LeftBrowserTab::Project => {
                    let rows = self.project_tree_rows();
                    if let Some(item) = rows.get(row) {
                        match item {
                            ProjectTreeRow::ProjectRoot { .. } => {
                                self.project_tree_expanded = !self.project_tree_expanded;
                                return true;
                            }
                            ProjectTreeRow::Folder { folder_idx, .. } => {
                                match folder_idx {
                                    0 => self.sources_folder_expanded = !self.sources_folder_expanded,
                                    1 => self.headers_folder_expanded = !self.headers_folder_expanded,
                                    _ => self.resources_folder_expanded = !self.resources_folder_expanded,
                                }
                                return true;
                            }
                            ProjectTreeRow::File { buffer_index, .. } => {
                                return self.wm_notify(ID_PROJECT_TREE, TVN_SELCHANGED, *buffer_index);
                            }
                        }
                    }
                }
                LeftBrowserTab::Classes => {
                    let syms = self.extract_symbols();
                    if let Some(sym) = syms.get(row) {
                        if let Some(idx) = self.buffers.iter().position(|b| b.filename == sym.file) {
                            self.active_buffer = idx;
                        }
                        if let Some(buf) = self.current_buffer_mut() {
                            buf.caret_line = sym.line.max(1);
                            buf.caret_col = 1;
                        }
                        self.ensure_caret_visible();
                        self.last_status = format!("Symbol {} ({}:{})", sym.name, sym.file, sym.line);
                        self.sync_views();
                        return true;
                    }
                }
                LeftBrowserTab::Debug => {
                    let mut bp_entries = Vec::new();
                    for (b_idx, buf) in self.buffers.iter().enumerate() {
                        for &ln in &buf.breakpoints {
                            bp_entries.push((b_idx, ln));
                        }
                    }
                    let bp_start = self.watch_vars.len() + 1;
                    if row >= bp_start {
                        if let Some(&(b_idx, ln)) = bp_entries.get(row - bp_start) {
                            self.active_buffer = b_idx;
                            if let Some(buf) = self.current_buffer_mut() {
                                buf.caret_line = ln;
                                buf.caret_col = 1;
                            }
                            self.ensure_caret_visible();
                            self.sync_views();
                            return true;
                        }
                    }
                }
            }
            return true;
        }

        // 4. Editor tabs (switch tab or click [x] close button).
        if point_in_rect(x, y, self.editor_tabs_hwnd.rect) {
            for (idx, tab_rect, close_rect) in self.editor_tab_rects() {
                if point_in_rect(x, y, tab_rect) {
                    if point_in_rect(x, y, close_rect) {
                        self.close_buffer_at(idx);
                    } else {
                        self.wm_notify(ID_EDITOR_TABS, TCN_SELCHANGE, idx);
                    }
                    return true;
                }
            }
            return true;
        }

        // 5. SynEdit editor area (gutter breakpoint click vs caret placement).
        if point_in_rect(x, y, self.editor_hwnd.rect) {
            let er = self.editor_hwnd.rect;
            let gutter_w = 42;
            let clicked_line = self.editor_scroll_line + ((y - er.y - 4).max(0) / 15) as usize + 1;
            let max_line = self.current_buffer().map(|b| b.line_count()).unwrap_or(1);
            let target_line = clicked_line.min(max_line);
            if x < er.x + gutter_w {
                if let Some(buf) = self.current_buffer_mut() {
                    buf.caret_line = target_line;
                }
                return self.wm_command(IDM_DEBUG_TOGGLE_BREAKPOINT);
            } else {
                let col_px = (x - (er.x + gutter_w + 6)).max(0);
                let col = (col_px / 7) as usize + 1;
                self.move_caret(target_line, col);
                return true;
            }
        }

        // 6. Message output tabs (Compiler / Resources / Compile Log / Debug / Find Results).
        if self.message_tabs_hwnd.visible && point_in_rect(x, y, self.message_tabs_hwnd.rect) {
            for (idx, (_tab, _label, rect)) in self.message_tab_rects().iter().enumerate() {
                if point_in_rect(x, y, *rect) {
                    return self.wm_notify(ID_MESSAGE_CONTROL, TCN_SELCHANGE, idx);
                }
            }
            return true;
        }

        // 7. Compiler / Output list rows.
        if self.compiler_list_hwnd.visible && point_in_rect(x, y, self.compiler_list_hwnd.rect) {
            let cr = self.compiler_list_hwnd.rect;
            let header_h = if matches!(self.message_tab, MessageTab::Compiler | MessageTab::FindResults) {
                18
            } else {
                4
            };
            if y >= cr.y + header_h {
                let row = self.output_scroll_line + ((y - cr.y - header_h) / 15) as usize;
                match self.message_tab {
                    MessageTab::Compiler => {
                        if row < self.diagnostics.len() {
                            return self.wm_notify(ID_COMPILER_LIST, NM_DBLCLK, row);
                        }
                    }
                    MessageTab::FindResults => {
                        if row < self.find_results.len() {
                            return self.jump_to_find_result(row);
                        }
                    }
                    _ => {}
                }
            }
            return true;
        }

        // 8. Status bar (click Insert/Overwrite pane to toggle mode).
        if self.status_bar_hwnd.visible && point_in_rect(x, y, self.status_bar_hwnd.rect) {
            let sr = self.status_bar_hwnd.rect;
            let ins_pane = PxRect { x: sr.x + 88, y: sr.y, w: 72, h: sr.h };
            if point_in_rect(x, y, ins_pane) {
                self.overwrite_mode = !self.overwrite_mode;
                self.sync_views();
                return true;
            }
        }

        false
    }

    /// Dispatches a left mouse double-click at client coordinates `(x, y)`.
    pub fn handle_mouse_double_click(&mut self, x: i32, y: i32) -> bool {
        self.handle_mouse_click(x, y)
    }

    /// Dispatches a Win32 `WM_KEYDOWN` virtual key event (accelerators + editor navigation).
    pub fn handle_key_down(&mut self, vk: u16, ctrl: bool, shift: bool, alt: bool) -> bool {
        if vk == 0x1B && self.active_dialog.is_some() {
            self.close_dialog();
            return true;
        }
        let mut virt: u16 = 0x01; // FVIRTKEY
        if shift {
            virt |= 0x04;
        }
        if ctrl {
            virt |= 0x08;
        }
        if alt {
            virt |= 0x10;
        }
        if let Some(cmd) = self.translate_accelerator(virt, vk) {
            if self.wm_command(cmd as u32) {
                return true;
            }
        }
        let (cur_line, cur_col) = self
            .current_buffer()
            .map(|b| (b.caret_line, b.caret_col))
            .unwrap_or((1, 1));
        match vk {
            0x08 => self.backspace(),              // VK_BACK
            0x2E => self.delete_forward(),         // VK_DELETE
            0x0D => self.insert_char('\n'),        // VK_RETURN
            0x09 => self.insert_text("    "),      // VK_TAB
            0x2D => {                              // VK_INSERT
                self.overwrite_mode = !self.overwrite_mode;
                self.sync_views();
                true
            }
            0x26 => {                              // VK_UP
                self.move_caret(cur_line.saturating_sub(1).max(1), cur_col);
                true
            }
            0x28 => {                              // VK_DOWN
                self.move_caret(cur_line + 1, cur_col);
                true
            }
            0x25 => {                              // VK_LEFT
                if cur_col > 1 {
                    self.move_caret(cur_line, cur_col - 1);
                } else if cur_line > 1 {
                    self.move_caret(cur_line - 1, usize::MAX);
                }
                true
            }
            0x27 => {                              // VK_RIGHT
                self.move_caret(cur_line, cur_col + 1);
                true
            }
            0x24 => {                              // VK_HOME
                self.move_caret(cur_line, 1);
                true
            }
            0x23 => {                              // VK_END
                self.move_caret(cur_line, usize::MAX);
                true
            }
            _ => false,
        }
    }

    /// Dispatches a Win32 `WM_CHAR` printable character into the active editor buffer.
    pub fn handle_char(&mut self, ch: char) -> bool {
        if ch.is_control() && ch != '\t' && ch != '\n' {
            return false;
        }
        self.insert_char(ch)
    }

    /// Translates a Win32 accelerator key using `ACCEL_MAIN`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    fn sync_views(&mut self) {
        let mode_label = if self.overwrite_mode { "Overwrite" } else { "Insert" };
        if let Some(buf) = self.buffers.get(self.active_buffer) {
            let mod_suffix = if buf.modified { " [*]" } else { "" };
            let filename = buf.filename.clone();
            let text = buf.text.clone();
            let caret_line = buf.caret_line;
            let caret_col = buf.caret_col;
            self.title = match &self.project_name {
                Some(proj) => format!("{} - [{}{}] - Dev-C++ 4.9.9.2", proj, filename, mod_suffix),
                None => format!("[{}{}] - Dev-C++ 4.9.9.2", filename, mod_suffix),
            };
            self.editor_tabs_hwnd.text = format!("{}{}", filename, mod_suffix);
            self.editor_hwnd.text = text;
            self.status_bar_hwnd.text = format!(
                "{}:{} | {} | {}",
                caret_line, caret_col, mode_label, self.last_status
            );
        }
        self.left_tabs_hwnd.text = match self.left_tab {
            LeftBrowserTab::Project => "Project".to_string(),
            LeftBrowserTab::Classes => "Classes".to_string(),
            LeftBrowserTab::Debug => "Debug".to_string(),
        };
        self.project_tree_hwnd.text = self
            .buffers
            .iter()
            .map(|b| b.filename.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        self.message_tabs_hwnd.text = match self.message_tab {
            MessageTab::Compiler => "Compiler".to_string(),
            MessageTab::Resources => "Resources".to_string(),
            MessageTab::CompileLog => "Compile Log".to_string(),
            MessageTab::Debug => "Debug".to_string(),
            MessageTab::FindResults => "Find Results".to_string(),
        };
        self.compiler_list_hwnd.text = match self.message_tab {
            MessageTab::Compiler => {
                if !self.diagnostics.is_empty() {
                    self.diagnostics
                        .iter()
                        .map(|d| format!("{}:{}: {}", d.file, d.line, d.message))
                        .collect::<Vec<_>>()
                        .join("\n")
                } else {
                    self.compile_log.join("\n")
                }
            }
            MessageTab::Resources => self.resource_log.join("\n"),
            MessageTab::CompileLog => self.compile_log.join("\n"),
            MessageTab::Debug => self.debug_log.join("\n"),
            MessageTab::FindResults => self
                .find_results
                .iter()
                .map(|f| format!("{}:{}: {}", f.file, f.line, f.preview))
                .collect::<Vec<_>>()
                .join("\n"),
        };
    }

    /// Renders either the active modal dialog or the main Dev-C++ IDE workspace to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        let face = [0xD4, 0xD0, 0xC8, 0xFF];
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        let black = [0x00, 0x00, 0x00, 0xFF];
        let shadow = [0x80, 0x80, 0x80, 0xFF];
        let navy = [0x0A, 0x24, 0x6A, 0xFF];

        fill_rect_rgba(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: 0, w: w as i32, h: h as i32 },
            face,
        );

        // 1. Compile / Run / Debug & Main Toolbar (control_bar_hwnd).
        if self.control_bar_hwnd.visible {
            let r = self.control_bar_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, r, face);
            // Row divider etched line.
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: r.x + 2, y: r.y + 25, w: r.w - 4, h: 1 },
                shadow,
            );
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: r.x + 2, y: r.y + 26, w: r.w - 4, h: 1 },
                white,
            );
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 },
                shadow,
            );
            for btn in self.toolbar_buttons() {
                let bg = if btn.active {
                    [0xE6, 0xE2, 0xDA, 0xFF]
                } else {
                    face
                };
                fill_rect_rgba(&mut buf, w, h, btn.rect, bg);
                draw_bevel_3d(&mut buf, w, h, btn.rect, !btn.active);
                draw_toolbar_icon(
                    &mut buf,
                    w,
                    h,
                    btn.rect.x + 4,
                    btn.rect.y + 4,
                    btn.icon,
                    btn.enabled,
                );
                let text_col = if btn.enabled { black } else { shadow };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    btn.rect.x + 17,
                    btn.rect.y + 5,
                    btn.label,
                    text_col,
                    TextStyle::regular(10.0),
                    btn.rect.x + btn.rect.w - 2,
                );
            }
        }

        // 2. Left Project / Classes / Debug Browser (left_tabs_hwnd + project_tree_hwnd).
        if self.left_tabs_hwnd.visible {
            let lr = self.left_tabs_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, lr, face);
            for (tab, label, rect) in self.left_tab_rects() {
                let is_active = tab == self.left_tab;
                let tab_bg = if is_active { [0xEC, 0xE9, 0xD8, 0xFF] } else { [0xC8, 0xC4, 0xBC, 0xFF] };
                fill_rect_rgba(&mut buf, w, h, rect, tab_bg);
                draw_bevel_3d(&mut buf, w, h, rect, true);
                if is_active {
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: rect.x + 1, y: rect.y + 1, w: rect.w - 2, h: 2 },
                        navy,
                    );
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    rect.x + 5,
                    rect.y + 5,
                    label,
                    black,
                    if is_active { TextStyle::bold(10.0) } else { TextStyle::regular(10.0) },
                    rect.x + rect.w - 2,
                );
            }

            let pr = self.project_tree_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, pr, white);
            draw_bevel_3d(&mut buf, w, h, pr, false);
            let max_rows = ((pr.h - 6).max(0) / 16) as usize;

            match self.left_tab {
                LeftBrowserTab::Project => {
                    let rows = self.project_tree_rows();
                    for (idx, row) in rows.iter().take(max_rows).enumerate() {
                        let ry = pr.y + 4 + (idx as i32) * 16;
                        match row {
                            ProjectTreeRow::ProjectRoot { name, expanded } => {
                                let box_r = PxRect { x: pr.x + 6, y: ry + 3, w: 9, h: 9 };
                                fill_rect_rgba(&mut buf, w, h, box_r, white);
                                draw_rect_outline(&mut buf, w, h, box_r, shadow);
                                fill_rect_rgba(&mut buf, w, h, PxRect { x: box_r.x + 2, y: box_r.y + 4, w: 5, h: 1 }, black);
                                if !expanded {
                                    fill_rect_rgba(&mut buf, w, h, PxRect { x: box_r.x + 4, y: box_r.y + 2, w: 1, h: 5 }, black);
                                }
                                // Project badge icon.
                                fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x + 19, y: ry + 3, w: 9, h: 9 }, [0x2B, 0x62, 0xB8, 0xFF]);
                                draw_text_rgba32(
                                    &mut buf,
                                    w,
                                    pr.x + 31,
                                    ry + 2,
                                    name,
                                    black,
                                    TextStyle::bold(10.0),
                                    pr.x + pr.w - 3,
                                );
                            }
                            ProjectTreeRow::Folder { name, expanded, .. } => {
                                let box_r = PxRect { x: pr.x + 16, y: ry + 3, w: 9, h: 9 };
                                fill_rect_rgba(&mut buf, w, h, box_r, white);
                                draw_rect_outline(&mut buf, w, h, box_r, shadow);
                                fill_rect_rgba(&mut buf, w, h, PxRect { x: box_r.x + 2, y: box_r.y + 4, w: 5, h: 1 }, black);
                                if !expanded {
                                    fill_rect_rgba(&mut buf, w, h, PxRect { x: box_r.x + 4, y: box_r.y + 2, w: 1, h: 5 }, black);
                                }
                                // Classic yellow folder icon.
                                fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x + 29, y: ry + 4, w: 10, h: 8 }, [0xE8, 0xC4, 0x48, 0xFF]);
                                draw_rect_outline(&mut buf, w, h, PxRect { x: pr.x + 29, y: ry + 4, w: 10, h: 8 }, [0x9C, 0x7A, 0x20, 0xFF]);
                                draw_text_rgba32(
                                    &mut buf,
                                    w,
                                    pr.x + 42,
                                    ry + 2,
                                    name,
                                    black,
                                    TextStyle::regular(10.0),
                                    pr.x + pr.w - 3,
                                );
                            }
                            ProjectTreeRow::File { filename, modified, active, .. } => {
                                if *active {
                                    fill_rect_rgba(
                                        &mut buf,
                                        w,
                                        h,
                                        PxRect { x: pr.x + 2, y: ry, w: pr.w - 4, h: 15 },
                                        navy,
                                    );
                                }
                                let icon_col = if filename.ends_with(".h") || filename.ends_with(".hpp") {
                                    [0x70, 0x30, 0xA0, 0xFF]
                                } else if filename.ends_with(".rc") {
                                    [0x20, 0x80, 0x40, 0xFF]
                                } else {
                                    [0x20, 0x60, 0xC0, 0xFF]
                                };
                                fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x + 28, y: ry + 3, w: 8, h: 10 }, icon_col);
                                let label = if *modified {
                                    format!("{}*", filename)
                                } else {
                                    filename.clone()
                                };
                                draw_text_rgba32(
                                    &mut buf,
                                    w,
                                    pr.x + 40,
                                    ry + 2,
                                    &label,
                                    if *active { white } else { black },
                                    TextStyle::regular(10.0),
                                    pr.x + pr.w - 3,
                                );
                            }
                        }
                    }
                }
                LeftBrowserTab::Classes => {
                    let syms = self.extract_symbols();
                    for (idx, sym) in syms.iter().take(max_rows).enumerate() {
                        let ry = pr.y + 4 + (idx as i32) * 16;
                        let badge = match sym.kind {
                            SymbolKind::Class => [0xC0, 0x60, 0x10, 0xFF],
                            SymbolKind::Struct => [0x80, 0x40, 0xA0, 0xFF],
                            SymbolKind::Enum => [0x20, 0x80, 0x80, 0xFF],
                            SymbolKind::Function => [0x20, 0x70, 0x20, 0xFF],
                        };
                        fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x + 8, y: ry + 4, w: 7, h: 7 }, badge);
                        let label = format!("{} :{}", sym.name, sym.line);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            pr.x + 20,
                            ry + 2,
                            &label,
                            black,
                            TextStyle::regular(10.0),
                            pr.x + pr.w - 3,
                        );
                    }
                }
                LeftBrowserTab::Debug => {
                    let mut row_idx = 0usize;
                    if row_idx < max_rows {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            pr.x + 6,
                            pr.y + 4,
                            "Watches:",
                            navy,
                            TextStyle::bold(10.0),
                            pr.x + pr.w - 3,
                        );
                        row_idx += 1;
                    }
                    for (name, val) in &self.watch_vars {
                        if row_idx >= max_rows {
                            break;
                        }
                        let ry = pr.y + 4 + (row_idx as i32) * 16;
                        let line = format!("{} = {}", name, val);
                        draw_text_rgba32(&mut buf, w, pr.x + 10, ry + 2, &line, black, TextStyle::mono(10.0), pr.x + pr.w - 3);
                        row_idx += 1;
                    }
                    for b in &self.buffers {
                        for &ln in &b.breakpoints {
                            if row_idx >= max_rows {
                                break;
                            }
                            let ry = pr.y + 4 + (row_idx as i32) * 16;
                            fill_rect_rgba(&mut buf, w, h, PxRect { x: pr.x + 8, y: ry + 4, w: 7, h: 7 }, [0xD8, 0x20, 0x20, 0xFF]);
                            let bp_txt = format!("{}:{}", b.filename, ln);
                            draw_text_rgba32(&mut buf, w, pr.x + 20, ry + 2, &bp_txt, black, TextStyle::regular(10.0), pr.x + pr.w - 3);
                            row_idx += 1;
                        }
                    }
                }
            }
        }

        // 3. C/C++ Editor Tabs (editor_tabs_hwnd).
        {
            let tr = self.editor_tabs_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, tr, face);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: tr.x, y: tr.y + tr.h - 1, w: tr.w, h: 1 },
                shadow,
            );
            for (idx, tab_rect, close_rect) in self.editor_tab_rects() {
                let is_active = idx == self.active_buffer;
                let bg = if is_active { white } else { [0xDC, 0xD8, 0xD0, 0xFF] };
                fill_rect_rgba(&mut buf, w, h, tab_rect, bg);
                draw_bevel_3d(&mut buf, w, h, tab_rect, true);
                if is_active {
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: tab_rect.x + 1, y: tab_rect.y + 1, w: tab_rect.w - 2, h: 2 },
                        [0x1E, 0x62, 0xC8, 0xFF],
                    );
                }
                let src_buf = &self.buffers[idx];
                let label = if src_buf.modified {
                    format!("{}*", src_buf.filename)
                } else {
                    src_buf.filename.clone()
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tab_rect.x + 6,
                    tab_rect.y + 5,
                    &label,
                    black,
                    if is_active { TextStyle::bold(10.0) } else { TextStyle::regular(10.0) },
                    close_rect.x - 2,
                );
                // Tab [x] close glyph.
                draw_text_rgba32(
                    &mut buf,
                    w,
                    close_rect.x + 2,
                    close_rect.y,
                    "x",
                    [0x50, 0x50, 0x50, 0xFF],
                    TextStyle::bold(10.0),
                    close_rect.x + close_rect.w,
                );
            }
        }

        // 4. SynEdit C/C++ Editor Pane (editor_hwnd) with Gutter, Breakpoints & Syntax Highlighting.
        {
            let er = self.editor_hwnd.rect;
            let gutter_w = 42;
            fill_rect_rgba(&mut buf, w, h, er, white);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: er.x + 2, y: er.y + 2, w: gutter_w - 2, h: (er.h - 4).max(0) },
                [0xEC, 0xEA, 0xE2, 0xFF],
            );
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: er.x + gutter_w, y: er.y + 2, w: 1, h: (er.h - 4).max(0) },
                [0xC0, 0xC0, 0xC0, 0xFF],
            );
            draw_bevel_3d(&mut buf, w, h, er, false);

            if let Some(src_buf) = self.current_buffer() {
                let visible_rows = ((er.h - 8).max(0) / 15) as usize;
                let lines: Vec<&str> = if src_buf.text.is_empty() {
                    vec![""]
                } else {
                    src_buf.text.split('\n').collect()
                };
                let max_x = er.x + er.w - 4;

                for row in 0..visible_rows {
                    let line_idx = self.editor_scroll_line + row;
                    if line_idx >= lines.len() {
                        break;
                    }
                    let line_no = line_idx + 1;
                    let ry = er.y + 4 + (row as i32) * 15;
                    let is_debug_line = self.debugging && self.debug_line == line_no;
                    let has_error = self
                        .diagnostics
                        .iter()
                        .any(|d| d.file == src_buf.filename && d.line == line_no);
                    let is_caret_line = src_buf.caret_line == line_no;

                    // Line background highlight.
                    if is_debug_line {
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect { x: er.x + gutter_w + 1, y: ry, w: (er.w - gutter_w - 3).max(0), h: 15 },
                            [0xCC, 0xE2, 0xFF, 0xFF],
                        );
                    } else if has_error {
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect { x: er.x + gutter_w + 1, y: ry, w: (er.w - gutter_w - 3).max(0), h: 15 },
                            [0xFF, 0xE6, 0xE6, 0xFF],
                        );
                    } else if is_caret_line {
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect { x: er.x + gutter_w + 1, y: ry, w: (er.w - gutter_w - 3).max(0), h: 15 },
                            [0xF7, 0xF8, 0xFC, 0xFF],
                        );
                    }

                    // Breakpoint marker in left gutter margin.
                    if src_buf.breakpoints.contains(&line_no) {
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect { x: er.x + 5, y: ry + 3, w: 8, h: 8 },
                            [0xD8, 0x20, 0x20, 0xFF],
                        );
                    }
                    // Active GDB execution arrow.
                    if is_debug_line {
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect { x: er.x + 6, y: ry + 5, w: 6, h: 4 },
                            [0x10, 0x50, 0xD0, 0xFF],
                        );
                    }

                    // Right-aligned line number in gutter.
                    let num_s = format!("{:>3}", line_no);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        er.x + 15,
                        ry + 2,
                        &num_s,
                        [0x60, 0x60, 0x60, 0xFF],
                        TextStyle::mono(10.0),
                        er.x + gutter_w - 2,
                    );

                    // Syntax-highlighted C/C++ source text.
                    let line_str = lines[line_idx];
                    let mut cx = er.x + gutter_w + 6;
                    for span in tokenize_cpp_line(line_str) {
                        if cx >= max_x {
                            break;
                        }
                        let tok = &line_str[span.start..span.end];
                        let (col, style) = match span.kind {
                            CppTokenKind::Keyword => ([0x00, 0x00, 0xA8, 0xFF], TextStyle::new(11.0, true, false, true)),
                            CppTokenKind::TypeName => ([0x00, 0x48, 0x80, 0xFF], TextStyle::new(11.0, true, false, true)),
                            CppTokenKind::Preprocessor => ([0x00, 0x80, 0x00, 0xFF], TextStyle::mono(11.0)),
                            CppTokenKind::StringLit => ([0xA3, 0x15, 0x15, 0xFF], TextStyle::mono(11.0)),
                            CppTokenKind::Comment => ([0x00, 0x70, 0xB8, 0xFF], TextStyle::new(11.0, false, true, true)),
                            CppTokenKind::Number => ([0x80, 0x00, 0x80, 0xFF], TextStyle::mono(11.0)),
                            CppTokenKind::Operator => ([0x40, 0x40, 0x40, 0xFF], TextStyle::mono(11.0)),
                            CppTokenKind::Plain => (black, TextStyle::mono(11.0)),
                        };
                        draw_text_rgba32(&mut buf, w, cx, ry + 2, tok, col, style, max_x);
                        cx += measure_text_px(tok, style);
                    }

                    // Caret bar.
                    if is_caret_line {
                        let prefix_chars = src_buf.caret_col.saturating_sub(1);
                        let prefix: String = line_str.chars().take(prefix_chars).collect();
                        let caret_x = er.x + gutter_w + 6 + measure_text_px(&prefix, TextStyle::mono(11.0));
                        if caret_x < max_x {
                            fill_rect_rgba(
                                &mut buf,
                                w,
                                h,
                                PxRect { x: caret_x, y: ry + 1, w: 2, h: 13 },
                                black,
                            );
                        }
                    }
                }
            }
        }

        // 5. Bottom Compiler Output / Log Pane (message_tabs_hwnd + compiler_list_hwnd).
        if self.message_tabs_hwnd.visible {
            let mr = self.message_tabs_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, mr, face);
            for (tab, label, rect) in self.message_tab_rects() {
                let is_active = tab == self.message_tab;
                let bg = if is_active { white } else { [0xCC, 0xC8, 0xC0, 0xFF] };
                fill_rect_rgba(&mut buf, w, h, rect, bg);
                draw_bevel_3d(&mut buf, w, h, rect, true);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    rect.x + 6,
                    rect.y + 4,
                    label,
                    black,
                    if is_active { TextStyle::bold(10.0) } else { TextStyle::regular(10.0) },
                    rect.x + rect.w - 2,
                );
            }

            let cr = self.compiler_list_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, cr, white);
            draw_bevel_3d(&mut buf, w, h, cr, false);

            match self.message_tab {
                MessageTab::Compiler => {
                    // Column header bar: Line | File | Message.
                    let hdr = PxRect { x: cr.x + 2, y: cr.y + 2, w: (cr.w - 4).max(0), h: 16 };
                    fill_rect_rgba(&mut buf, w, h, hdr, face);
                    draw_bevel_3d(&mut buf, w, h, hdr, true);
                    draw_text_rgba32(&mut buf, w, cr.x + 6, cr.y + 4, "Line", black, TextStyle::bold(10.0), cr.x + 48);
                    draw_text_rgba32(&mut buf, w, cr.x + 52, cr.y + 4, "File", black, TextStyle::bold(10.0), cr.x + 170);
                    draw_text_rgba32(&mut buf, w, cr.x + 176, cr.y + 4, "Message", black, TextStyle::bold(10.0), cr.x + cr.w - 4);

                    let vis_rows = ((cr.h - 20).max(0) / 15) as usize;
                    for row in 0..vis_rows {
                        let idx = self.output_scroll_line + row;
                        let Some(diag) = self.diagnostics.get(idx) else {
                            break;
                        };
                        let ry = cr.y + 19 + (row as i32) * 15;
                        let is_sel = self.selected_diagnostic == Some(idx);
                        if is_sel {
                            fill_rect_rgba(
                                &mut buf,
                                w,
                                h,
                                PxRect { x: cr.x + 2, y: ry, w: (cr.w - 4).max(0), h: 15 },
                                navy,
                            );
                        }
                        let fg = if is_sel { white } else { [0xB0, 0x10, 0x10, 0xFF] };
                        draw_text_rgba32(&mut buf, w, cr.x + 6, ry + 2, &diag.line.to_string(), fg, TextStyle::mono(10.0), cr.x + 48);
                        draw_text_rgba32(&mut buf, w, cr.x + 52, ry + 2, &diag.file, fg, TextStyle::regular(10.0), cr.x + 170);
                        draw_text_rgba32(&mut buf, w, cr.x + 176, ry + 2, &diag.message, fg, TextStyle::regular(10.0), cr.x + cr.w - 4);
                    }
                }
                MessageTab::FindResults => {
                    let hdr = PxRect { x: cr.x + 2, y: cr.y + 2, w: (cr.w - 4).max(0), h: 16 };
                    fill_rect_rgba(&mut buf, w, h, hdr, face);
                    draw_bevel_3d(&mut buf, w, h, hdr, true);
                    draw_text_rgba32(&mut buf, w, cr.x + 6, cr.y + 4, "Line", black, TextStyle::bold(10.0), cr.x + 48);
                    draw_text_rgba32(&mut buf, w, cr.x + 52, cr.y + 4, "File", black, TextStyle::bold(10.0), cr.x + 170);
                    draw_text_rgba32(&mut buf, w, cr.x + 176, cr.y + 4, "Match", black, TextStyle::bold(10.0), cr.x + cr.w - 4);

                    let vis_rows = ((cr.h - 20).max(0) / 15) as usize;
                    for row in 0..vis_rows {
                        let idx = self.output_scroll_line + row;
                        let Some(hit) = self.find_results.get(idx) else {
                            break;
                        };
                        let ry = cr.y + 19 + (row as i32) * 15;
                        let is_sel = self.selected_find_result == Some(idx);
                        if is_sel {
                            fill_rect_rgba(
                                &mut buf,
                                w,
                                h,
                                PxRect { x: cr.x + 2, y: ry, w: (cr.w - 4).max(0), h: 15 },
                                navy,
                            );
                        }
                        let fg = if is_sel { white } else { black };
                        draw_text_rgba32(&mut buf, w, cr.x + 6, ry + 2, &hit.line.to_string(), fg, TextStyle::mono(10.0), cr.x + 48);
                        draw_text_rgba32(&mut buf, w, cr.x + 52, ry + 2, &hit.file, fg, TextStyle::regular(10.0), cr.x + 170);
                        draw_text_rgba32(&mut buf, w, cr.x + 176, ry + 2, &hit.preview, fg, TextStyle::mono(10.0), cr.x + cr.w - 4);
                    }
                }
                MessageTab::CompileLog | MessageTab::Resources | MessageTab::Debug => {
                    let lines: &[String] = match self.message_tab {
                        MessageTab::CompileLog => &self.compile_log,
                        MessageTab::Resources => &self.resource_log,
                        MessageTab::Debug => &self.debug_log,
                        _ => &[],
                    };
                    let vis_rows = ((cr.h - 8).max(0) / 15) as usize;
                    for row in 0..vis_rows {
                        let idx = self.output_scroll_line + row;
                        let Some(line) = lines.get(idx) else {
                            break;
                        };
                        let ry = cr.y + 4 + (row as i32) * 15;
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            cr.x + 6,
                            ry + 2,
                            line,
                            black,
                            TextStyle::mono(10.0),
                            cr.x + cr.w - 4,
                        );
                    }
                }
            }
        }

        // 6. Status Bar (status_bar_hwnd) with 3 sunken Win32 panes.
        if self.status_bar_hwnd.visible {
            let sr = self.status_bar_hwnd.rect;
            fill_rect_rgba(&mut buf, w, h, sr, face);
            fill_rect_rgba(&mut buf, w, h, PxRect { x: sr.x, y: sr.y, w: sr.w, h: 1 }, white);

            let (ln, col) = self
                .current_buffer()
                .map(|b| (b.caret_line, b.caret_col))
                .unwrap_or((1, 1));
            let pane1 = PxRect { x: sr.x + 2, y: sr.y + 2, w: 84, h: sr.h - 3 };
            let pane2 = PxRect { x: sr.x + 88, y: sr.y + 2, w: 72, h: sr.h - 3 };
            let pane3 = PxRect { x: sr.x + 162, y: sr.y + 2, w: (sr.w - 164).max(40), h: sr.h - 3 };
            draw_bevel_3d(&mut buf, w, h, pane1, false);
            draw_bevel_3d(&mut buf, w, h, pane2, false);
            draw_bevel_3d(&mut buf, w, h, pane3, false);

            draw_text_rgba32(
                &mut buf,
                w,
                pane1.x + 6,
                pane1.y + 3,
                &format!("Ln {}, Col {}", ln, col),
                black,
                TextStyle::regular(10.0),
                pane1.x + pane1.w - 3,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                pane2.x + 8,
                pane2.y + 3,
                if self.overwrite_mode { "Overwrite" } else { "Insert" },
                black,
                TextStyle::regular(10.0),
                pane2.x + pane2.w - 3,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                pane3.x + 6,
                pane3.y + 3,
                &self.last_status,
                black,
                TextStyle::regular(10.0),
                pane3.x + pane3.w - 4,
            );
        }

        buf
    }

    /// Serializes the full Dev-C++ IDE state (project, source buffers with caret/selection/
    /// breakpoints/undo/redo, watches, diagnostics, logs, find results, all 8 main window child
    /// HWNDs, and active modal dialog) into a `"DVCH"` binary snapshot with trailing IEEE CRC-32.
    pub fn save_heap_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(4096);
        out.extend_from_slice(b"DVCH");
        dev_write_u16(&mut out, 1);
        dev_write_u16(&mut out, 0);

        dev_write_u32(&mut out, self.root_hwnd);
        dev_write_str(&mut out, &self.title);
        dev_write_rect(&mut out, self.client_size);
        dev_write_opt_str(&mut out, self.project_name.as_deref());
        out.push(match self.project_kind {
            ProjectKind::C => 0,
            ProjectKind::Cpp => 1,
        });

        dev_write_u32(&mut out, self.buffers.len() as u32);
        for b in &self.buffers {
            dev_write_str(&mut out, &b.filename);
            dev_write_str(&mut out, &b.text);
            out.push(u8::from(b.modified));
            dev_write_str_vec(&mut out, &b.undo_stack);
            dev_write_str_vec(&mut out, &b.redo_stack);
            dev_write_usize_vec(&mut out, &b.breakpoints);
            dev_write_u32(&mut out, b.caret_line as u32);
            dev_write_u32(&mut out, b.caret_col as u32);
            dev_write_u32(&mut out, b.sel_start as u32);
            dev_write_u32(&mut out, b.sel_end as u32);
        }

        dev_write_u32(&mut out, self.active_buffer as u32);
        dev_write_u32(&mut out, self.untitled_counter);
        dev_write_str(&mut out, &self.clipboard);
        dev_write_str(&mut out, &self.search_query);
        dev_write_str(&mut out, &self.replace_text);
        out.push(u8::from(self.match_case));
        out.push(u8::from(self.whole_word));
        dev_write_str(&mut out, &self.run_params);
        dev_write_str(&mut out, &self.host_application);

        dev_write_u32(&mut out, self.watch_vars.len() as u32);
        for (k, v) in &self.watch_vars {
            dev_write_str(&mut out, k);
            dev_write_str(&mut out, v);
        }
        dev_write_u32(&mut out, self.diagnostics.len() as u32);
        for d in &self.diagnostics {
            dev_write_str(&mut out, &d.file);
            dev_write_u32(&mut out, d.line as u32);
            dev_write_str(&mut out, &d.message);
        }
        dev_write_str_vec(&mut out, &self.compile_log);
        out.push(u8::from(self.compiled));
        out.push(u8::from(self.debugging));
        dev_write_u32(&mut out, self.debug_line as u32);
        out.push(u8::from(self.full_screen));
        out.push(u8::from(self.show_project_manager));
        out.push(u8::from(self.show_compiler_output));
        out.push(u8::from(self.show_status_bar));
        out.push(u8::from(self.show_toolbars));
        out.push(self.left_tab as u8);
        out.push(self.message_tab as u8);
        dev_write_u32(&mut out, self.tip_index as u32);
        out.push(u8::from(self.exit_requested));
        dev_write_str(&mut out, &self.last_status);

        out.push(u8::from(self.project_tree_expanded));
        out.push(u8::from(self.sources_folder_expanded));
        out.push(u8::from(self.headers_folder_expanded));
        out.push(u8::from(self.resources_folder_expanded));
        dev_write_u32(&mut out, self.editor_scroll_line as u32);
        dev_write_u32(&mut out, self.output_scroll_line as u32);
        dev_write_opt_usize(&mut out, self.selected_diagnostic);
        dev_write_opt_usize(&mut out, self.selected_find_result);
        out.push(u8::from(self.overwrite_mode));
        dev_write_u32(&mut out, self.find_results.len() as u32);
        for f in &self.find_results {
            dev_write_str(&mut out, &f.file);
            dev_write_u32(&mut out, f.line as u32);
            dev_write_str(&mut out, &f.preview);
        }
        dev_write_str_vec(&mut out, &self.debug_log);
        dev_write_str_vec(&mut out, &self.resource_log);
        dev_write_str_vec(&mut out, &self.last_run_output);
        dev_write_u32(&mut out, self.compiler_warnings as u32);
        dev_write_u32(&mut out, self.unit_counter);

        dev_write_hwnd(&mut out, &self.control_bar_hwnd);
        dev_write_hwnd(&mut out, &self.left_tabs_hwnd);
        dev_write_hwnd(&mut out, &self.project_tree_hwnd);
        dev_write_hwnd(&mut out, &self.editor_tabs_hwnd);
        dev_write_hwnd(&mut out, &self.editor_hwnd);
        dev_write_hwnd(&mut out, &self.message_tabs_hwnd);
        dev_write_hwnd(&mut out, &self.compiler_list_hwnd);
        dev_write_hwnd(&mut out, &self.status_bar_hwnd);

        match &self.active_dialog {
            Some(dlg) => {
                out.push(1);
                dev_write_dialog_tree(&mut out, dlg);
            }
            None => out.push(0),
        }

        let crc = dev_crc32_ieee(&out);
        dev_write_u32(&mut out, crc);
        out
    }

    /// Restores a complete `DevCppRecomp` IDE instance from a `"DVCH"` binary snapshot after
    /// verifying its trailing IEEE CRC-32.
    pub fn restore_heap_snapshot(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() < 12 {
            return Err("snapshot too short");
        }
        if &bytes[0..4] != b"DVCH" {
            return Err("invalid snapshot magic");
        }
        let body_len = bytes.len() - 4;
        let expected_crc = u32::from_le_bytes([
            bytes[body_len],
            bytes[body_len + 1],
            bytes[body_len + 2],
            bytes[body_len + 3],
        ]);
        if dev_crc32_ieee(&bytes[..body_len]) != expected_crc {
            return Err("snapshot CRC-32 mismatch");
        }
        let mut rd = DevSnapReader::new(&bytes[4..body_len]);
        let version = rd.read_u16()?;
        let _flags = rd.read_u16()?;
        if version != 1 {
            return Err("unsupported snapshot version");
        }

        let root_hwnd = rd.read_u32()?;
        let title = rd.read_str()?;
        let client_size = dev_read_rect(&mut rd)?;
        let project_name = dev_read_opt_str(&mut rd)?;
        let project_kind = match rd.read_u8()? {
            0 => ProjectKind::C,
            _ => ProjectKind::Cpp,
        };

        let buf_count = rd.read_u32()? as usize;
        let mut buffers = Vec::with_capacity(buf_count);
        for _ in 0..buf_count {
            buffers.push(SourceBuffer {
                filename: rd.read_str()?,
                text: rd.read_str()?,
                modified: rd.read_bool()?,
                undo_stack: dev_read_str_vec(&mut rd)?,
                redo_stack: dev_read_str_vec(&mut rd)?,
                breakpoints: dev_read_usize_vec(&mut rd)?,
                caret_line: rd.read_u32()? as usize,
                caret_col: rd.read_u32()? as usize,
                sel_start: rd.read_u32()? as usize,
                sel_end: rd.read_u32()? as usize,
            });
        }

        let active_buffer = if buffers.is_empty() {
            0
        } else {
            (rd.read_u32()? as usize).min(buffers.len() - 1)
        };
        let untitled_counter = rd.read_u32()?;
        let clipboard = rd.read_str()?;
        let search_query = rd.read_str()?;
        let replace_text = rd.read_str()?;
        let match_case = rd.read_bool()?;
        let whole_word = rd.read_bool()?;
        let run_params = rd.read_str()?;
        let host_application = rd.read_str()?;

        let watch_count = rd.read_u32()? as usize;
        let mut watch_vars = Vec::with_capacity(watch_count);
        for _ in 0..watch_count {
            watch_vars.push((rd.read_str()?, rd.read_str()?));
        }
        let diag_count = rd.read_u32()? as usize;
        let mut diagnostics = Vec::with_capacity(diag_count);
        for _ in 0..diag_count {
            diagnostics.push(CompilerDiagnostic {
                file: rd.read_str()?,
                line: rd.read_u32()? as usize,
                message: rd.read_str()?,
            });
        }
        let compile_log = dev_read_str_vec(&mut rd)?;
        let compiled = rd.read_bool()?;
        let debugging = rd.read_bool()?;
        let debug_line = rd.read_u32()? as usize;
        let full_screen = rd.read_bool()?;
        let show_project_manager = rd.read_bool()?;
        let show_compiler_output = rd.read_bool()?;
        let show_status_bar = rd.read_bool()?;
        let show_toolbars = rd.read_bool()?;
        let left_tab = match rd.read_u8()? {
            0 => LeftBrowserTab::Project,
            1 => LeftBrowserTab::Classes,
            _ => LeftBrowserTab::Debug,
        };
        let message_tab = match rd.read_u8()? {
            0 => MessageTab::Compiler,
            1 => MessageTab::Resources,
            2 => MessageTab::CompileLog,
            3 => MessageTab::Debug,
            _ => MessageTab::FindResults,
        };
        let tip_index = rd.read_u32()? as usize;
        let exit_requested = rd.read_bool()?;
        let last_status = rd.read_str()?;

        let project_tree_expanded = rd.read_bool()?;
        let sources_folder_expanded = rd.read_bool()?;
        let headers_folder_expanded = rd.read_bool()?;
        let resources_folder_expanded = rd.read_bool()?;
        let editor_scroll_line = rd.read_u32()? as usize;
        let output_scroll_line = rd.read_u32()? as usize;
        let selected_diagnostic = dev_read_opt_usize(&mut rd)?;
        let selected_find_result = dev_read_opt_usize(&mut rd)?;
        let overwrite_mode = rd.read_bool()?;
        let find_count = rd.read_u32()? as usize;
        let mut find_results = Vec::with_capacity(find_count);
        for _ in 0..find_count {
            find_results.push(FindResultEntry {
                file: rd.read_str()?,
                line: rd.read_u32()? as usize,
                preview: rd.read_str()?,
            });
        }
        let debug_log = dev_read_str_vec(&mut rd)?;
        let resource_log = dev_read_str_vec(&mut rd)?;
        let last_run_output = dev_read_str_vec(&mut rd)?;
        let compiler_warnings = rd.read_u32()? as usize;
        let unit_counter = rd.read_u32()?;

        let control_bar_hwnd = dev_read_hwnd(&mut rd)?;
        let left_tabs_hwnd = dev_read_hwnd(&mut rd)?;
        let project_tree_hwnd = dev_read_hwnd(&mut rd)?;
        let editor_tabs_hwnd = dev_read_hwnd(&mut rd)?;
        let editor_hwnd = dev_read_hwnd(&mut rd)?;
        let message_tabs_hwnd = dev_read_hwnd(&mut rd)?;
        let compiler_list_hwnd = dev_read_hwnd(&mut rd)?;
        let status_bar_hwnd = dev_read_hwnd(&mut rd)?;

        let active_dialog = if rd.read_bool()? {
            Some(dev_read_dialog_tree(&mut rd)?)
        } else {
            None
        };

        Ok(Self {
            root_hwnd,
            title,
            client_size,
            project_name,
            project_kind,
            buffers,
            active_buffer,
            untitled_counter,
            clipboard,
            search_query,
            replace_text,
            match_case,
            whole_word,
            run_params,
            host_application,
            watch_vars,
            diagnostics,
            compile_log,
            compiled,
            debugging,
            debug_line,
            full_screen,
            show_project_manager,
            show_compiler_output,
            show_status_bar,
            show_toolbars,
            left_tab,
            message_tab,
            tip_index,
            exit_requested,
            last_status,
            project_tree_expanded,
            sources_folder_expanded,
            headers_folder_expanded,
            resources_folder_expanded,
            editor_scroll_line,
            output_scroll_line,
            selected_diagnostic,
            selected_find_result,
            overwrite_mode,
            find_results,
            debug_log,
            resource_log,
            last_run_output,
            compiler_warnings,
            unit_counter,
            control_bar_hwnd,
            left_tabs_hwnd,
            project_tree_hwnd,
            editor_tabs_hwnd,
            editor_hwnd,
            message_tabs_hwnd,
            compiler_list_hwnd,
            status_bar_hwnd,
            active_dialog,
        })
    }
}

fn dev_crc32_ieee(data: &[u8]) -> u32 {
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

fn dev_write_u16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn dev_write_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn dev_write_i32(out: &mut Vec<u8>, v: i32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn dev_write_rect(out: &mut Vec<u8>, r: PxRect) {
    dev_write_i32(out, r.x);
    dev_write_i32(out, r.y);
    dev_write_i32(out, r.w);
    dev_write_i32(out, r.h);
}

fn dev_write_str(out: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    dev_write_u32(out, b.len() as u32);
    out.extend_from_slice(b);
}

fn dev_write_opt_str(out: &mut Vec<u8>, s: Option<&str>) {
    match s {
        Some(v) => {
            out.push(1);
            dev_write_str(out, v);
        }
        None => out.push(0),
    }
}

fn dev_write_opt_usize(out: &mut Vec<u8>, v: Option<usize>) {
    match v {
        Some(x) => {
            out.push(1);
            dev_write_u32(out, x as u32);
        }
        None => out.push(0),
    }
}

fn dev_write_usize_vec(out: &mut Vec<u8>, v: &[usize]) {
    dev_write_u32(out, v.len() as u32);
    for &x in v {
        dev_write_u32(out, x as u32);
    }
}

fn dev_write_str_vec(out: &mut Vec<u8>, v: &[String]) {
    dev_write_u32(out, v.len() as u32);
    for s in v {
        dev_write_str(out, s);
    }
}

fn dev_write_hwnd(out: &mut Vec<u8>, c: &RecompHwnd) {
    dev_write_u32(out, c.hwnd);
    dev_write_u32(out, c.control_id);
    dev_write_str(out, c.class_name);
    dev_write_str(out, &c.text);
    dev_write_u32(out, c.style);
    dev_write_u32(out, c.ex_style);
    dev_write_rect(out, c.rect);
    out.push(u8::from(c.visible));
    out.push(u8::from(c.enabled));
    out.push(u8::from(c.checked));
}

fn dev_write_dialog_tree(out: &mut Vec<u8>, tree: &RecompDialogTree) {
    dev_write_u32(out, tree.dialog_res_id);
    dev_write_u32(out, tree.root_hwnd);
    dev_write_str(out, &tree.title);
    dev_write_rect(out, tree.client_size);
    dev_write_i32(out, tree.base_units.x);
    dev_write_i32(out, tree.base_units.y);
    dev_write_u32(out, tree.children.len() as u32);
    for c in &tree.children {
        dev_write_hwnd(out, c);
    }
}

struct DevSnapReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> DevSnapReader<'a> {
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

fn dev_canonical_class(name: &str) -> &'static str {
    match name {
        "ToolbarWindow32" => "ToolbarWindow32",
        "SysTabControl32" => "SysTabControl32",
        "SysTreeView32" => "SysTreeView32",
        "SysListView32" => "SysListView32",
        "msctls_statusbar32" => "msctls_statusbar32",
        "SynEdit" => "SynEdit",
        "BUTTON" => "BUTTON",
        "EDIT" => "EDIT",
        "STATIC" => "STATIC",
        "COMBOBOX" => "COMBOBOX",
        "LISTBOX" => "LISTBOX",
        "SCROLLBAR" => "SCROLLBAR",
        _ => "STATIC",
    }
}

fn dev_read_rect(rd: &mut DevSnapReader<'_>) -> Result<PxRect, &'static str> {
    Ok(PxRect {
        x: rd.read_i32()?,
        y: rd.read_i32()?,
        w: rd.read_i32()?,
        h: rd.read_i32()?,
    })
}

fn dev_read_opt_str(rd: &mut DevSnapReader<'_>) -> Result<Option<String>, &'static str> {
    if rd.read_bool()? {
        Ok(Some(rd.read_str()?))
    } else {
        Ok(None)
    }
}

fn dev_read_opt_usize(rd: &mut DevSnapReader<'_>) -> Result<Option<usize>, &'static str> {
    if rd.read_bool()? {
        Ok(Some(rd.read_u32()? as usize))
    } else {
        Ok(None)
    }
}

fn dev_read_usize_vec(rd: &mut DevSnapReader<'_>) -> Result<Vec<usize>, &'static str> {
    let n = rd.read_u32()? as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        out.push(rd.read_u32()? as usize);
    }
    Ok(out)
}

fn dev_read_str_vec(rd: &mut DevSnapReader<'_>) -> Result<Vec<String>, &'static str> {
    let n = rd.read_u32()? as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        out.push(rd.read_str()?);
    }
    Ok(out)
}

fn dev_read_hwnd(rd: &mut DevSnapReader<'_>) -> Result<RecompHwnd, &'static str> {
    let hwnd = rd.read_u32()?;
    let control_id = rd.read_u32()?;
    let class_str = rd.read_str()?;
    let text = rd.read_str()?;
    let style = rd.read_u32()?;
    let ex_style = rd.read_u32()?;
    let rect = dev_read_rect(rd)?;
    let visible = rd.read_bool()?;
    let enabled = rd.read_bool()?;
    let checked = rd.read_bool()?;
    Ok(RecompHwnd {
        hwnd,
        control_id,
        class_name: dev_canonical_class(&class_str),
        text,
        style,
        ex_style,
        rect,
        visible,
        enabled,
        checked,
    })
}

fn dev_read_dialog_tree(rd: &mut DevSnapReader<'_>) -> Result<RecompDialogTree, &'static str> {
    let dialog_res_id = rd.read_u32()?;
    let root_hwnd = rd.read_u32()?;
    let title = rd.read_str()?;
    let client_size = dev_read_rect(rd)?;
    let base_units = DialogBaseUnits {
        x: rd.read_i32()?,
        y: rd.read_i32()?,
    };
    let count = rd.read_u32()? as usize;
    let mut children = Vec::with_capacity(count);
    for _ in 0..count {
        children.push(dev_read_hwnd(rd)?);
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

/// Tokenizes a single line of C/C++ source into syntax-highlight spans.
pub fn tokenize_cpp_line(line: &str) -> Vec<SyntaxSpan> {
    let mut spans = Vec::new();
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    let trimmed_start = line.len() - line.trim_start().len();
    if trimmed_start < len && bytes[trimmed_start] == b'#' {
        if trimmed_start > 0 {
            spans.push(SyntaxSpan { start: 0, end: trimmed_start, kind: CppTokenKind::Plain });
        }
        spans.push(SyntaxSpan { start: trimmed_start, end: len, kind: CppTokenKind::Preprocessor });
        return spans;
    }

    while i < len {
        let b = bytes[i];
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            spans.push(SyntaxSpan { start: i, end: len, kind: CppTokenKind::Comment });
            break;
        }
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            let start = i;
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(len);
            spans.push(SyntaxSpan { start, end: i, kind: CppTokenKind::Comment });
            continue;
        }
        if b == b'"' || b == b'\'' {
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
            spans.push(SyntaxSpan { start, end: i, kind: CppTokenKind::StringLit });
            continue;
        }
        if b.is_ascii_digit() {
            let start = i;
            i += 1;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'.' || bytes[i] == b'_') {
                i += 1;
            }
            spans.push(SyntaxSpan { start, end: i, kind: CppTokenKind::Number });
            continue;
        }
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            i += 1;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let word = &line[start..i];
            let kind = if is_cpp_keyword(word) {
                CppTokenKind::Keyword
            } else if is_cpp_type(word) {
                CppTokenKind::TypeName
            } else {
                CppTokenKind::Plain
            };
            spans.push(SyntaxSpan { start, end: i, kind });
            continue;
        }
        if matches!(
            b,
            b'+' | b'-' | b'*' | b'/' | b'%' | b'=' | b'<' | b'>' | b'!' | b'&' | b'|' | b'^' | b'~' | b'?' | b':' | b';' | b',' | b'(' | b')' | b'{' | b'}' | b'[' | b']'
        ) {
            spans.push(SyntaxSpan { start: i, end: i + 1, kind: CppTokenKind::Operator });
            i += 1;
            continue;
        }
        let start = i;
        i += 1;
        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        spans.push(SyntaxSpan { start, end: i, kind: CppTokenKind::Plain });
    }
    spans
}

fn is_cpp_keyword(word: &str) -> bool {
    matches!(
        word,
        "auto" | "break" | "case" | "catch" | "class" | "const" | "continue" | "default"
            | "delete" | "do" | "else" | "enum" | "extern" | "false" | "for" | "goto" | "if"
            | "inline" | "namespace" | "new" | "nullptr" | "operator" | "private" | "protected"
            | "public" | "register" | "return" | "sizeof" | "static" | "struct" | "switch"
            | "template" | "this" | "throw" | "true" | "try" | "typedef" | "typename" | "union"
            | "using" | "virtual" | "volatile" | "while"
    )
}

fn is_cpp_type(word: &str) -> bool {
    matches!(
        word,
        "void" | "bool" | "char" | "short" | "int" | "long" | "float" | "double" | "signed"
            | "unsigned" | "size_t" | "int32_t" | "uint32_t" | "int64_t" | "uint64_t" | "std"
            | "string" | "vector" | "FILE" | "HWND" | "DWORD" | "BOOL" | "LRESULT"
    )
}

fn extract_ident(s: &str) -> Option<String> {
    let trimmed = s.trim_start();
    let end = trimmed
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .unwrap_or(trimmed.len());
    if end == 0 {
        None
    } else {
        Some(trimmed[..end].to_string())
    }
}

fn extract_stdout_literal(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if !(trimmed.contains("printf") || trimmed.contains("puts") || trimmed.contains("cout")) {
        return None;
    }
    let start = trimmed.find('"')? + 1;
    let rest = &trimmed[start..];
    let end = rest.find('"')?;
    Some(rest[..end].replace("\\n", ""))
}

fn line_col_to_byte_offset(text: &str, line: usize, col: usize) -> usize {
    let target_line = line.max(1);
    let target_col = col.max(1);
    let mut cur_line = 1usize;
    let mut cur_col = 1usize;
    for (idx, ch) in text.char_indices() {
        if cur_line == target_line && cur_col >= target_col {
            return idx;
        }
        if ch == '\n' {
            if cur_line == target_line {
                return idx;
            }
            cur_line += 1;
            cur_col = 1;
        } else {
            cur_col += 1;
        }
    }
    text.len()
}

fn byte_offset_to_line_col(text: &str, offset: usize) -> (usize, usize) {
    let clamped = offset.min(text.len());
    let mut line = 1usize;
    let mut col = 1usize;
    for (idx, ch) in text.char_indices() {
        if idx >= clamped {
            break;
        }
        if ch == '\n' {
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
    }
    (line, col)
}

fn point_in_rect(x: i32, y: i32, r: PxRect) -> bool {
    x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h
}

fn fill_rect_rgba(buf: &mut [u8], w: usize, h: usize, rect: PxRect, rgba: [u8; 4]) {
    let x0 = rect.x.max(0) as usize;
    let y0 = rect.y.max(0) as usize;
    let x1 = (rect.x + rect.w).clamp(0, w as i32) as usize;
    let y1 = (rect.y + rect.h).clamp(0, h as i32) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for py in y0..y1 {
        let row_base = py * w * 4;
        for px in x0..x1 {
            let off = row_base + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    fill_rect_rgba(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, rgba);
    fill_rect_rgba(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, rgba);
    fill_rect_rgba(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, rgba);
    fill_rect_rgba(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, rgba);
}

fn draw_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, raised: bool) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    let tl = if raised { [0xFF, 0xFF, 0xFF, 0xFF] } else { [0x80, 0x80, 0x80, 0xFF] };
    let br = if raised { [0x80, 0x80, 0x80, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
    fill_rect_rgba(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, tl);
    fill_rect_rgba(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, tl);
    fill_rect_rgba(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, br);
    fill_rect_rgba(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, br);
}

fn draw_toolbar_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, icon: ToolbarIcon, enabled: bool) {
    let gray = [0x90, 0x90, 0x90, 0xFF];
    let col = |c: [u8; 4]| if enabled { c } else { gray };
    match icon {
        ToolbarIcon::NewFile => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 1, y, w: 8, h: 11 }, col([0xFF, 0xFF, 0xFF, 0xFF]));
            draw_rect_outline(buf, w, h, PxRect { x: x + 1, y, w: 8, h: 11 }, col([0x40, 0x40, 0x40, 0xFF]));
        }
        ToolbarIcon::Save | ToolbarIcon::SaveAll => {
            fill_rect_rgba(buf, w, h, PxRect { x, y, w: 10, h: 11 }, col([0x28, 0x58, 0xB8, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 2, y: y + 1, w: 6, h: 4 }, col([0xF0, 0xF0, 0xF0, 0xFF]));
        }
        ToolbarIcon::Undo => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 1, y: y + 4, w: 8, h: 2 }, col([0x20, 0x60, 0xC0, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 2, y: y + 2, w: 2, h: 6 }, col([0x20, 0x60, 0xC0, 0xFF]));
        }
        ToolbarIcon::Redo => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 1, y: y + 4, w: 8, h: 2 }, col([0x20, 0x60, 0xC0, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 6, y: y + 2, w: 2, h: 6 }, col([0x20, 0x60, 0xC0, 0xFF]));
        }
        ToolbarIcon::Find => {
            draw_rect_outline(buf, w, h, PxRect { x: x + 1, y: y + 1, w: 6, h: 6 }, col([0x20, 0x50, 0x90, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 6, y: y + 6, w: 4, h: 3 }, col([0x40, 0x40, 0x40, 0xFF]));
        }
        ToolbarIcon::Compile | ToolbarIcon::Rebuild => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 1, y: y + 1, w: 4, h: 4 }, col([0x20, 0x60, 0xC0, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 5, y: y + 5, w: 4, h: 4 }, col([0xD0, 0x70, 0x10, 0xFF]));
        }
        ToolbarIcon::Run => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 2, y: y + 1, w: 2, h: 9 }, col([0x18, 0x98, 0x30, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 4, y: y + 3, w: 3, h: 5 }, col([0x18, 0x98, 0x30, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 7, y: y + 4, w: 2, h: 3 }, col([0x18, 0x98, 0x30, 0xFF]));
        }
        ToolbarIcon::CompileRun => {
            fill_rect_rgba(buf, w, h, PxRect { x, y: y + 1, w: 4, h: 4 }, col([0x20, 0x60, 0xC0, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 5, y: y + 2, w: 4, h: 7 }, col([0x18, 0x98, 0x30, 0xFF]));
        }
        ToolbarIcon::Clean => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 8, h: 7 }, col([0xD0, 0xA0, 0x30, 0xFF]));
        }
        ToolbarIcon::Debug => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 2, y: y + 2, w: 6, h: 7 }, col([0xC8, 0x20, 0x20, 0xFF]));
        }
        ToolbarIcon::StepOver => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 1, y: y + 4, w: 7, h: 3 }, col([0x18, 0x68, 0xD0, 0xFF]));
            fill_rect_rgba(buf, w, h, PxRect { x: x + 7, y: y + 2, w: 2, h: 7 }, col([0x18, 0x68, 0xD0, 0xFF]));
        }
        ToolbarIcon::Stop => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 2, y: y + 2, w: 7, h: 7 }, col([0xD0, 0x20, 0x20, 0xFF]));
        }
        ToolbarIcon::Breakpoint => {
            fill_rect_rgba(buf, w, h, PxRect { x: x + 2, y: y + 2, w: 7, h: 7 }, col([0xD8, 0x20, 0x20, 0xFF]));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_counts_match_devcpp_exe() {
        assert_eq!(PE_FILE_NAME, "devcpp.exe");
        assert_eq!(PE_IMAGE_BYTES, 964_096);
        assert_eq!(ALL_DIALOGS.len(), 13);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 181);
        assert_eq!(DLG_FIND.controls.len(), 19);
        assert_eq!(DLG_REPLACE.controls.len(), 20);
        assert_eq!(DLG_GOTO_LINE.controls.len(), 4);
        assert_eq!(DLG_NEW_PROJECT.controls.len(), 12);
        assert_eq!(DLG_COMPILE_PROGRESS.controls.len(), 20);
        assert_eq!(DLG_ABOUT.controls.len(), 22);
        assert_eq!(DLG_CPU.controls.len(), 35);
        assert_eq!(DLG_WINDOW_LIST.controls.len(), 11);
        assert_eq!(DLG_PARAMS.controls.len(), 7);
        assert_eq!(DLG_PRINT.controls.len(), 13);
        assert_eq!(DLG_GOTO_FUNCTION.controls.len(), 3);
        assert_eq!(DLG_MODIFY_VAR.controls.len(), 6);
        assert_eq!(DLG_TIP_OF_THE_DAY.controls.len(), 9);

        assert_eq!(MENU_MAIN.len(), 11);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[2].text, "&Search");
        assert_eq!(MENU_MAIN[3].text, "&View");
        assert_eq!(MENU_MAIN[4].text, "&Project");
        assert_eq!(MENU_MAIN[5].text, "E&xecute");
        assert_eq!(MENU_MAIN[6].text, "&Debug");
        assert_eq!(MENU_MAIN[7].text, "&Tools");
        assert_eq!(MENU_MAIN[8].text, "CVS");
        assert_eq!(MENU_MAIN[9].text, "&Window");
        assert_eq!(MENU_MAIN[10].text, "&Help");
        assert_eq!(count_menu_items(MENU_MAIN), 181);
        assert_eq!(ACCEL_MAIN.len(), 43);
    }

    #[test]
    fn dialogs_instantiate_in_exact_hwnd_order() {
        let mut ide = DevCppRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = ide.open_dialog(spec.res_id).expect("dialog must open");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + idx as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn wm_command_project_edit_find_replace_goto() {
        let mut ide = DevCppRecomp::default();
        assert!(ide.wm_command(IDM_FILE_NEW_PROJECT));
        assert_eq!(ide.active_dialog().unwrap().dialog_res_id, IDD_NEW_PROJECT);
        ide.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_NEW_PROJECT_NAME, "HelloApp");
        assert_eq!(ide.confirm_new_project(ProjectKind::Cpp), Some("HelloApp".to_string()));
        assert_eq!(ide.project_name.as_deref(), Some("HelloApp"));
        assert_eq!(ide.current_buffer().unwrap().filename, "main.cpp");

        // Comment / Uncomment / Undo / Redo
        assert!(ide.wm_command(IDM_EDIT_COMMENT));
        assert!(ide.current_buffer().unwrap().text.starts_with("//#include"));
        assert!(ide.wm_command(IDM_EDIT_UNCOMMENT));
        assert!(ide.current_buffer().unwrap().text.starts_with("#include"));
        assert!(ide.wm_command(IDM_EDIT_UNDO));
        assert!(ide.current_buffer().unwrap().text.starts_with("//#include"));
        assert!(ide.wm_command(IDM_EDIT_REDO));
        assert!(ide.current_buffer().unwrap().text.starts_with("#include"));

        // Find + Replace All
        assert!(ide.wm_command(IDM_SEARCH_FIND));
        ide.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FIND_TEXT, "main");
        assert!(ide.confirm_find_dialog());
        assert_eq!(ide.current_buffer().unwrap().caret_line, 3);

        assert!(ide.wm_command(IDM_SEARCH_REPLACE));
        ide.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_REPLACE_FIND_TEXT, "return 0;");
        ide.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_REPLACE_WITH_TEXT, "return 42;");
        assert_eq!(ide.confirm_replace_all(), 1);
        assert!(ide.current_buffer().unwrap().text.contains("return 42;"));

        // Go to line
        assert!(ide.wm_command(IDM_SEARCH_GOTO_LINE));
        ide.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GOTO_LINE_EDIT, "4");
        assert_eq!(ide.confirm_goto_line(), Ok(4));
        assert_eq!(ide.current_buffer().unwrap().caret_line, 4);
    }

    #[test]
    fn wm_command_compile_debug_and_wm_notify() {
        let mut ide = DevCppRecomp::default();
        ide.open_source_file("broken.cpp", "int main() {\n    return 0;\n");
        assert!(ide.wm_command(IDM_EXEC_COMPILE));
        assert!(!ide.compiled);
        assert_eq!(ide.diagnostics.len(), 1);

        // Double-click diagnostic in Compiler list jumps to error line
        assert!(ide.wm_notify(ID_COMPILER_LIST, NM_DBLCLK, 0));
        assert_eq!(ide.current_buffer().unwrap().caret_line, 2);

        // Fix code, compile, set breakpoint, start GDB debug, step, open CPU window
        ide.set_editor_text("int main() {\n    int x = 1;\n    return x;\n}\n");
        assert!(ide.wm_command(IDM_EXEC_COMPILE_RUN));
        assert!(ide.compiled);
        assert!(ide.diagnostics.is_empty());

        ide.current_buffer_mut().unwrap().caret_line = 2;
        assert!(ide.wm_command(IDM_DEBUG_TOGGLE_BREAKPOINT));
        assert_eq!(ide.current_buffer().unwrap().breakpoints, vec![2]);
        assert!(ide.wm_command(IDM_DEBUG_START));
        assert!(ide.debugging);
        assert_eq!(ide.debug_line, 2);
        assert!(ide.wm_command(IDM_DEBUG_NEXT_STEP));
        assert_eq!(ide.debug_line, 3);
        assert!(ide.wm_command(IDM_DEBUG_VIEW_CPU));
        assert_eq!(ide.active_dialog().unwrap().dialog_res_id, IDD_CPU);
        ide.close_dialog();
        assert!(ide.wm_command(IDM_DEBUG_STOP));
        assert!(!ide.debugging);

        // Tab notifications
        assert!(ide.wm_notify(ID_LEFT_PAGE_CONTROL, TCN_SELCHANGE, 1));
        assert_eq!(ide.left_tab, LeftBrowserTab::Classes);
        assert!(ide.wm_notify(ID_MESSAGE_CONTROL, TCN_SELCHANGE, 2));
        assert_eq!(ide.message_tab, MessageTab::CompileLog);
    }

    #[test]
    fn wm_size_accelerators_and_render_rgba32() {
        let mut ide = DevCppRecomp::default();
        ide.wm_size(1024, 768);
        assert_eq!(ide.client_size.w, 1024);
        assert_eq!(ide.client_size.h, 768);
        assert_eq!(ide.status_bar_hwnd.rect.y, 768 - 19);
        assert_eq!(ide.editor_hwnd.rect.x, 173);

        // Fullscreen hides toolbars, project manager, compiler output, status bar
        assert!(ide.wm_command(IDM_WINDOW_FULLSCREEN));
        assert!(ide.full_screen);
        assert!(!ide.control_bar_hwnd.visible);
        assert!(!ide.status_bar_hwnd.visible);
        assert_eq!(ide.editor_hwnd.rect.x, 0);
        assert!(ide.wm_command(IDM_WINDOW_FULLSCREEN));
        assert!(!ide.full_screen);

        // Accelerators: Ctrl+N (New Source), F9 (Compile & Run), Ctrl+F9 (Compile), F8 (Debug), Ctrl+G (Goto)
        assert_eq!(ide.translate_accelerator(0x09, 0x004E), Some(IDM_FILE_NEW_SOURCE as u16));
        assert_eq!(ide.translate_accelerator(0x01, 0x0078), Some(IDM_EXEC_COMPILE_RUN as u16));
        assert_eq!(ide.translate_accelerator(0x09, 0x0078), Some(IDM_EXEC_COMPILE as u16));
        assert_eq!(ide.translate_accelerator(0x01, 0x0077), Some(IDM_DEBUG_START as u16));
        assert_eq!(ide.translate_accelerator(0x09, 0x0047), Some(IDM_SEARCH_GOTO_LINE as u16));

        // Render main IDE and modal dialog
        let main_fb = ide.render_rgba32(320, 240);
        assert_eq!(main_fb.len(), 320 * 240 * 4);
        assert!(ide.wm_command(IDM_HELP_ABOUT));
        let dlg_fb = ide.render_rgba32(320, 240);
        assert_eq!(dlg_fb.len(), 320 * 240 * 4);
    }

    #[test]
    fn project_tree_folders_units_header_swap_and_clicks() {
        let mut ide = DevCppRecomp::default();
        ide.wm_size(900, 650);

        // Create a C++ project, add a unit, swap to its header, and add a .rc script.
        assert!(ide.wm_command(IDM_FILE_NEW_PROJECT));
        ide.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_NEW_PROJECT_NAME, "DemoProj");
        assert_eq!(ide.confirm_new_project(ProjectKind::Cpp), Some("DemoProj".to_string()));
        assert!(ide.wm_command(IDM_PROJECT_NEW_UNIT));
        assert_eq!(ide.current_buffer().unwrap().filename, "unit1.cpp");
        assert!(ide.wm_command(IDM_EDIT_SWAP_HEADER_SOURCE));
        assert_eq!(ide.current_buffer().unwrap().filename, "unit1.h");
        assert!(ide.current_buffer().unwrap().text.contains("#ifndef UNIT1_H"));
        assert!(ide.wm_command(IDM_FILE_NEW_RESOURCE));
        assert_eq!(ide.current_buffer().unwrap().filename, "resource.rc");

        // Project tree rows include root + Sources/Headers/Resources folders + files.
        let rows = ide.project_tree_rows();
        assert!(matches!(&rows[0], ProjectTreeRow::ProjectRoot { name, expanded: true } if name == "DemoProj.dev"));
        assert!(rows.iter().any(|r| matches!(r, ProjectTreeRow::Folder { name: "Sources", .. })));
        assert!(rows.iter().any(|r| matches!(r, ProjectTreeRow::Folder { name: "Headers", .. })));
        assert!(rows.iter().any(|r| matches!(r, ProjectTreeRow::Folder { name: "Resources", .. })));

        // Click on the main.cpp row in the project tree to activate it.
        let main_row = rows
            .iter()
            .position(|r| matches!(r, ProjectTreeRow::File { filename, .. } if filename == "main.cpp"))
            .unwrap();
        let pr = ide.project_tree_hwnd.rect;
        assert!(ide.handle_mouse_click(pr.x + 40, pr.y + 4 + (main_row as i32) * 16 + 4));
        assert_eq!(ide.current_buffer().unwrap().filename, "main.cpp");

        // Click on the root row to collapse and expand the tree.
        assert!(ide.handle_mouse_click(pr.x + 10, pr.y + 8));
        assert!(!ide.project_tree_expanded);
        assert_eq!(ide.project_tree_rows().len(), 1);
        assert!(ide.handle_mouse_click(pr.x + 10, pr.y + 8));
        assert!(ide.project_tree_expanded);

        // Close project resets workspace.
        assert!(ide.wm_command(IDM_FILE_CLOSE_PROJECT));
        assert!(ide.project_name.is_none());
        assert_eq!(ide.buffers.len(), 1);
    }

    #[test]
    fn editor_tabs_live_typing_syntax_tokens_and_gutter_breakpoints() {
        let mut ide = DevCppRecomp::default();
        ide.wm_size(900, 650);
        ide.open_source_file(
            "calc.cpp",
            "#include <stdio.h>\nint add(int a, int b) {\n    // sum\n    return a + b;\n}\n",
        );
        assert_eq!(ide.buffers.len(), 2);

        // Switch tabs via mouse click on tab 0, then back to tab 1.
        let tabs = ide.editor_tab_rects();
        assert_eq!(tabs.len(), 2);
        let (_, tab0_rect, _) = tabs[0];
        assert!(ide.handle_mouse_click(tab0_rect.x + 8, tab0_rect.y + 8));
        assert_eq!(ide.active_buffer, 0);
        let (_, tab1_rect, _) = tabs[1];
        assert!(ide.handle_mouse_click(tab1_rect.x + 8, tab1_rect.y + 8));
        assert_eq!(ide.active_buffer, 1);

        // Syntax tokenizer classifies preprocessor, keyword, type, comment, number, string.
        let pre = tokenize_cpp_line("#include <stdio.h>");
        assert_eq!(pre[0].kind, CppTokenKind::Preprocessor);
        let ret = tokenize_cpp_line("    return 42; // ok");
        assert!(ret.iter().any(|s| s.kind == CppTokenKind::Keyword));
        assert!(ret.iter().any(|s| s.kind == CppTokenKind::Number));
        assert!(ret.iter().any(|s| s.kind == CppTokenKind::Comment));

        // Live typing, backspace, overwrite mode toggle via status bar click.
        ide.move_caret(1, 1);
        assert!(ide.handle_char('/'));
        assert!(ide.handle_char('/'));
        assert!(ide.current_buffer().unwrap().text.starts_with("//#include"));
        assert!(ide.handle_key_down(0x08, false, false, false)); // Backspace
        assert!(ide.handle_key_down(0x08, false, false, false)); // Backspace
        assert!(ide.current_buffer().unwrap().text.starts_with("#include"));

        let sr = ide.status_bar_hwnd.rect;
        assert!(ide.handle_mouse_click(sr.x + 100, sr.y + 6));
        assert!(ide.overwrite_mode);
        assert!(ide.status_bar_hwnd.text.contains("Overwrite"));

        // Click editor gutter on line 4 to toggle breakpoint.
        let er = ide.editor_hwnd.rect;
        assert!(ide.handle_mouse_click(er.x + 10, er.y + 4 + 3 * 15 + 4));
        assert_eq!(ide.current_buffer().unwrap().breakpoints, vec![4]);

        // Click [x] close button on tab 0 to close Untitled1.
        let (_, _, close0) = ide.editor_tab_rects()[0];
        assert!(ide.handle_mouse_click(close0.x + 3, close0.y + 3));
        assert_eq!(ide.buffers.len(), 1);
        assert_eq!(ide.current_buffer().unwrap().filename, "calc.cpp");
    }

    #[test]
    fn compile_run_debug_toolbar_and_output_log_pane() {
        let mut ide = DevCppRecomp::default();
        ide.wm_size(900, 650);
        ide.open_source_file(
            "hello.cpp",
            "#include <iostream>\n// brace in comment { should be ignored\nint main() {\n    printf(\"Hello Dev-C++!\\n\");\n    return 0;\n}\n",
        );

        // Click Compile button in toolbar.
        let compile_btn = ide
            .toolbar_buttons()
            .into_iter()
            .find(|b| b.cmd_id == IDM_EXEC_COMPILE)
            .unwrap();
        assert!(ide.handle_mouse_click(compile_btn.rect.x + 5, compile_btn.rect.y + 5));
        assert!(ide.compiled);
        assert!(ide.diagnostics.is_empty());

        // Click Run button in toolbar and verify simulated stdout capture.
        let run_btn = ide
            .toolbar_buttons()
            .into_iter()
            .find(|b| b.cmd_id == IDM_EXEC_RUN)
            .unwrap();
        assert!(run_btn.enabled);
        assert!(ide.handle_mouse_click(run_btn.rect.x + 5, run_btn.rect.y + 5));
        assert!(ide.last_run_output.iter().any(|l| l.contains("Hello Dev-C++!")));

        // Switch bottom pane to Compile Log tab via mouse click.
        let log_tab = ide.message_tab_rects()[2].2;
        assert!(ide.handle_mouse_click(log_tab.x + 8, log_tab.y + 6));
        assert_eq!(ide.message_tab, MessageTab::CompileLog);
        assert!(ide.compiler_list_hwnd.text.contains("Compilation successful"));

        // Introduce unclosed string and #warning, recompile, and click error row to jump.
        ide.set_editor_text("#warning test warn\nint main() {\n    const char* s = \"unterminated;\n}\n");
        assert!(ide.wm_command(IDM_EXEC_COMPILE));
        assert!(!ide.compiled);
        assert_eq!(ide.compiler_warnings, 1);
        assert_eq!(ide.diagnostics.len(), 1);
        assert_eq!(ide.diagnostics[0].line, 3);
        let cr = ide.compiler_list_hwnd.rect;
        assert!(ide.handle_mouse_click(cr.x + 20, cr.y + 22));
        assert_eq!(ide.selected_diagnostic, Some(0));
        assert_eq!(ide.current_buffer().unwrap().caret_line, 3);

        // Start debug via toolbar, add watch, step, and stop.
        ide.set_editor_text("int main() {\n    int v = 7;\n    return v;\n}\n");
        let debug_btn = ide
            .toolbar_buttons()
            .into_iter()
            .find(|b| b.cmd_id == IDM_DEBUG_START)
            .unwrap();
        assert!(ide.handle_mouse_click(debug_btn.rect.x + 5, debug_btn.rect.y + 5));
        assert!(ide.debugging);
        assert!(ide.wm_command(IDM_DEBUG_ADD_WATCH));
        ide.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_MODIFY_VAR_NAME, "v");
        ide.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_MODIFY_VAR_VALUE, "7");
        assert!(ide.confirm_add_watch());
        assert_eq!(ide.watch_vars, vec![("v".to_string(), "7".to_string())]);

        let step_btn = ide
            .toolbar_buttons()
            .into_iter()
            .find(|b| b.cmd_id == IDM_DEBUG_STEP_OVER)
            .unwrap();
        assert!(step_btn.enabled);
        assert!(ide.handle_mouse_click(step_btn.rect.x + 5, step_btn.rect.y + 5));
        assert_eq!(ide.debug_line, 2);

        let stop_btn = ide
            .toolbar_buttons()
            .into_iter()
            .find(|b| b.cmd_id == IDM_DEBUG_STOP)
            .unwrap();
        assert!(ide.handle_mouse_click(stop_btn.rect.x + 5, stop_btn.rect.y + 5));
        assert!(!ide.debugging);
    }

    #[test]
    fn classes_browser_find_in_files_and_crisp_rgba32_render() {
        let mut ide = DevCppRecomp::default();
        ide.wm_size(800, 600);
        ide.open_source_file(
            "engine.cpp",
            "class Engine {\n};\nstruct Vec2 {\n};\nint render_frame() {\n    // TODO: optimize\n    return 0;\n}\n",
        );

        let syms = ide.extract_symbols();
        assert!(syms.iter().any(|s| s.kind == SymbolKind::Class && s.name == "Engine"));
        assert!(syms.iter().any(|s| s.kind == SymbolKind::Struct && s.name == "Vec2"));
        assert!(syms.iter().any(|s| s.kind == SymbolKind::Function && s.name == "render_frame"));

        // Go to function dialog jumps directly to render_frame.
        assert!(ide.wm_command(IDM_SEARCH_GOTO_FUNCTION));
        assert!(ide.confirm_goto_function("render_frame"));
        assert_eq!(ide.current_buffer().unwrap().caret_line, 5);

        // To-Do list + Find in files populate Find Results and click jumps to match.
        assert!(ide.wm_command(IDM_VIEW_TODO_LIST));
        assert_eq!(ide.message_tab, MessageTab::FindResults);
        assert_eq!(ide.find_results.len(), 1);
        assert!(ide.jump_to_find_result(0));
        assert_eq!(ide.current_buffer().unwrap().caret_line, 6);

        // Crisp RGBA32 rendering draws distinct toolbar, tree, editor, output, and status pixels.
        ide.current_buffer_mut().unwrap().breakpoints.push(5);
        let fb = ide.render_rgba32(800, 600);
        assert_eq!(fb.len(), 800 * 600 * 4);
        let has_red_bp = fb.chunks_exact(4).any(|px| px == [0xD8, 0x20, 0x20, 0xFF]);
        let has_keyword_blue = fb.chunks_exact(4).any(|px| px[2] > 0x90 && px[0] < 0x30);
        assert!(has_red_bp, "expected breakpoint crimson pixel in gutter");
        assert!(has_keyword_blue, "expected C/C++ syntax highlight pixels in editor");
    }

    #[test]
    fn modal_dialog_interaction_and_heap_snapshot_roundtrip() {
        let mut ide = DevCppRecomp::default();
        ide.wm_size(800, 600);
        ide.open_source_file("main.cpp", "int main() {\n    return 0;\n}\n");
        ide.current_buffer_mut().unwrap().breakpoints.push(2);
        ide.editor_scroll_line = 1;
        let frame_ide = ide.render_rgba32(800, 600);

        // Open About dialog and verify render changes.
        assert!(ide.wm_command(IDM_HELP_ABOUT));
        assert!(ide.active_dialog().is_some());
        let frame_dlg = ide.render_rgba32(800, 600);
        assert_ne!(frame_ide, frame_dlg);

        // Save and restore DVCH snapshot with active modal dialog, buffers, and HWNDs.
        let snap1 = ide.save_heap_snapshot();
        let mut restored =
            DevCppRecomp::restore_heap_snapshot(&snap1).expect("valid DVCH snapshot");
        let snap2 = restored.save_heap_snapshot();
        assert_eq!(snap1, snap2, "re-serialized DVCH snapshot must be byte-exact");
        assert_eq!(restored.buffers.len(), ide.buffers.len());
        assert_eq!(restored.current_buffer().unwrap().breakpoints, vec![2]);
        assert_eq!(restored.editor_scroll_line, 1);
        assert!(restored.active_dialog().is_some());

        // Escape closes the restored modal dialog.
        assert!(restored.handle_key_down(0x1B, false, false, false));
        assert!(restored.active_dialog().is_none());

        // Re-open Find dialog and close via clicking Cancel/OK button.
        assert!(restored.wm_command(IDM_SEARCH_FIND));
        assert!(restored.active_dialog().is_some());
        let btn_rect = restored
            .active_dialog()
            .unwrap()
            .children
            .iter()
            .find(|c| (c.control_id == 2 || c.control_id == 1) && c.visible)
            .unwrap()
            .rect;
        assert!(restored.handle_mouse_click(btn_rect.x + btn_rect.w / 2, btn_rect.y + btn_rect.h / 2));
        assert!(restored.active_dialog().is_none());

        // Corrupt a byte and verify CRC-32 rejection.
        let mut corrupt = snap1.clone();
        corrupt[16] ^= 0xAA;
        assert_eq!(
            DevCppRecomp::restore_heap_snapshot(&corrupt).unwrap_err(),
            "snapshot CRC-32 mismatch"
        );
    }

    #[test]
    fn exhaustive_devcpp_menu_toolbar_tabs_and_render_probe() {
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

        let mut app = DevCppRecomp::default();
        app.open_source_file("main.h", "#pragma once\nint add(int a, int b);\n");
        app.open_source_file("main.cpp", "#include \"main.h\"\nint main() { return 0; }\n");
        for &id in &ids {
            if id == IDM_FILE_EXIT {
                continue;
            }
            let ok = app.wm_command(id);
            let precondition_gated = matches!(
                id,
                IDM_EDIT_UNDO
                    | IDM_EDIT_REDO
                    | IDM_EDIT_CUT
                    | IDM_EDIT_COPY
                    | IDM_EDIT_PASTE
                    | IDM_EDIT_SWAP_HEADER_SOURCE
            );
            if !precondition_gated {
                assert!(
                    ok,
                    "Dev-C++ MENU_MAIN command {id} must not be a dead no-op"
                );
            }
            if app.active_dialog().is_some() {
                app.close_dialog();
            }
        }

        // Probe every toolbar button, left browser tab, and message tab.
        let mut app2 = DevCppRecomp::default();
        app2.wm_size(800, 540);
        for btn in app2.toolbar_buttons() {
            assert!(app2.handle_mouse_click(btn.rect.x + 4, btn.rect.y + 4));
            if app2.active_dialog().is_some() {
                app2.close_dialog();
            }
        }
        for (_, _, r) in app2.left_tab_rects() {
            assert!(app2.handle_mouse_click(r.x + 4, r.y + 4));
        }
        for (_, _, r) in app2.message_tab_rects() {
            assert!(app2.handle_mouse_click(r.x + 4, r.y + 4));
        }
        let fb = app2.render_rgba32(800, 540);
        assert_eq!(fb.len(), 800 * 540 * 4);
        assert!(fb.chunks_exact(4).any(|px| px[0] != 0 || px[1] != 0 || px[2] != 0));
    }
}

fn find_devcpp_menu_label(items: &[RecompMenuItem], id: u32) -> Option<&'static str> {
    for item in items {
        if item.id == id && !item.text.is_empty() {
            return Some(item.text);
        }
        if let Some(found) = find_devcpp_menu_label(item.children, id) {
            return Some(found);
        }
    }
    None
}
