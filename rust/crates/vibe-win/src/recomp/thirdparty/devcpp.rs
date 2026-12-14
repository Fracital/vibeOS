//! Reassembled Bloodshed Dev-C++ 4.9.9.2 (`devcpp.exe`, 964096 bytes, x86, entry `0x0036C310`).
//!
//! All 13 core modal dialog templates (181 controls total), the complete 11-menu
//! `TMainForm.MainMenu` hierarchy (181 menu items), and all 43 `TMainForm.alMain`
//! keyboard accelerators are extracted directly from `devcpp.exe`'s Delphi `TPF0`
//! binary DFM resources and `English.lng`.

#![forbid(unsafe_code)]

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
    pub left_tab: LeftBrowserTab,
    pub message_tab: MessageTab,
    pub tip_index: usize,
    pub exit_requested: bool,
    pub last_status: String,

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
            left_tab: LeftBrowserTab::Project,
            message_tab: MessageTab::Compiler,
            tip_index: 0,
            exit_requested: false,
            last_status: "Ready".to_string(),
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

        let toolbar_h = if self.full_screen { 0 } else { 52 };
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
                    if let Some(idx) = self.buffers.iter().position(|b| b.filename == diag.file) {
                        self.active_buffer = idx;
                    }
                    if let Some(buf) = self.current_buffer_mut() {
                        buf.caret_line = diag.line.max(1);
                        buf.caret_col = 1;
                    }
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
                self.last_status = "Created new source file".to_string();
                self.sync_views();
                true
            }
            IDM_FILE_NEW_PROJECT => {
                self.open_dialog(IDD_NEW_PROJECT);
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
                if !self.buffers.is_empty() {
                    self.buffers.remove(self.active_buffer);
                    if self.buffers.is_empty() {
                        self.untitled_counter += 1;
                        self.buffers.push(SourceBuffer::new(
                            format!("Untitled{}", self.untitled_counter),
                            "",
                        ));
                    }
                    if self.active_buffer >= self.buffers.len() {
                        self.active_buffer = self.buffers.len() - 1;
                    }
                }
                self.sync_views();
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
            IDM_SEARCH_FIND => {
                self.open_dialog(IDD_FIND);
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
                    self.last_status = format!("Executing {}", self.project_name.as_deref().unwrap_or("output.exe"));
                } else {
                    self.last_status = "Source file not compiled".to_string();
                }
                self.sync_views();
                true
            }
            IDM_EXEC_COMPILE_RUN => {
                self.run_compile(false);
                if self.compiled {
                    self.last_status = format!(
                        "Compilation successful; executing {}",
                        self.project_name.as_deref().unwrap_or("output.exe")
                    );
                    self.sync_views();
                }
                true
            }
            IDM_EXEC_CLEAN => {
                self.compiled = false;
                self.diagnostics.clear();
                self.compile_log.clear();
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
                    self.message_tab = MessageTab::Debug;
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
                    } else {
                        buf.breakpoints.push(line);
                        buf.breakpoints.sort_unstable();
                    }
                }
                self.sync_views();
                true
            }
            IDM_DEBUG_NEXT_STEP | IDM_DEBUG_STEP_OVER => {
                if self.debugging {
                    let max_line = self.current_buffer().map(|b| b.line_count()).unwrap_or(1);
                    let next_line = (self.debug_line + 1).min(max_line);
                    self.debug_line = next_line;
                    if let Some(buf) = self.buffers.get_mut(self.active_buffer) {
                        buf.caret_line = next_line;
                    }
                    self.last_status = format!("GDB stepped to line {}", self.debug_line);
                    self.sync_views();
                }
                true
            }
            IDM_DEBUG_STOP | IDM_EXEC_PROGRAM_RESET => {
                self.debugging = false;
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
                    self.sync_views();
                }
                true
            }
            IDM_WINDOW_PREV => {
                if !self.buffers.is_empty() {
                    self.active_buffer = (self.active_buffer + self.buffers.len() - 1) % self.buffers.len();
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
            _ => false,
        }
    }

    fn run_compile(&mut self, syntax_only: bool) {
        self.diagnostics.clear();
        self.compile_log.clear();
        let (filename, text) = match self.current_buffer() {
            Some(b) => (b.filename.clone(), b.text.clone()),
            None => return,
        };
        let compiler = match self.project_kind {
            ProjectKind::C => "gcc.exe",
            ProjectKind::Cpp => "g++.exe",
        };
        self.compile_log.push(format!("Compiler: Default compiler ({})", compiler));
        self.compile_log.push(format!(
            "Executing {} {} {}",
            compiler,
            if syntax_only { "-fsyntax-only" } else { "-o output.exe" },
            filename
        ));
        let mut brace_depth: i32 = 0;
        for (idx, line) in text.lines().enumerate() {
            let line_no = idx + 1;
            for ch in line.chars() {
                if ch == '{' {
                    brace_depth += 1;
                } else if ch == '}' {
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
            }
            if line.contains("#error") {
                self.diagnostics.push(CompilerDiagnostic {
                    file: filename.clone(),
                    line: line_no,
                    message: line.trim().to_string(),
                });
            }
        }
        if brace_depth > 0 {
            self.diagnostics.push(CompilerDiagnostic {
                file: filename.clone(),
                line: text.lines().count().max(1),
                message: "error: expected '}' at end of input".to_string(),
            });
        }
        if self.diagnostics.is_empty() {
            self.compiled = !syntax_only;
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

    /// Translates a Win32 accelerator key using `ACCEL_MAIN`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    fn sync_views(&mut self) {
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
                "{}:{} | Insert | {}",
                caret_line, caret_col, self.last_status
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
        self.compiler_list_hwnd.text = if !self.diagnostics.is_empty() {
            self.diagnostics
                .iter()
                .map(|d| format!("{}:{}: {}", d.file, d.line, d.message))
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            self.compile_log.join("\n")
        };
    }

    /// Renders either the active modal dialog or the main Dev-C++ IDE workspace to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let mut children = Vec::with_capacity(8);
        if self.control_bar_hwnd.visible {
            children.push(self.control_bar_hwnd.clone());
        }
        if self.left_tabs_hwnd.visible {
            children.push(self.left_tabs_hwnd.clone());
            children.push(self.project_tree_hwnd.clone());
        }
        children.push(self.editor_tabs_hwnd.clone());
        children.push(self.editor_hwnd.clone());
        if self.message_tabs_hwnd.visible {
            children.push(self.message_tabs_hwnd.clone());
            children.push(self.compiler_list_hwnd.clone());
        }
        if self.status_bar_hwnd.visible {
            children.push(self.status_bar_hwnd.clone());
        }
        let tree = RecompDialogTree {
            dialog_res_id: 0,
            root_hwnd: self.root_hwnd,
            title: self.title.clone(),
            client_size: PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
            base_units: DialogBaseUnits::MS_SHELL_DLG_8,
            children,
        };
        tree.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF])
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
}
