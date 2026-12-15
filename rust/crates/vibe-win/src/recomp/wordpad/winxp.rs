//! Reassembled Windows XP WordPad (`wordpad.exe`, 214528 bytes, x86, entry 0x19B4D).
//!
//! All 9 `RT_DIALOG` templates (57 controls), all 7 `RT_MENU` trees (res IDs 4, 5, 6, 128,
//! 142, 151, 152), all 4 `RT_ACCELERATOR` tables (res IDs 4, 5, 6, 128), and all 186
//! `RT_STRING` entries are embedded verbatim from the authentic Windows XP PE `.rsrc` section.
//! Command routing and dialog handlers mirror the decompiled MFC message maps of
//! `CWordPadApp`, `CMainFrame`, `CWordPadDoc`, `CWordPadView`, `CRichEdit2View`,
//! `CFormatParaDlg`, `CFormatTabDlg`, `CPageSetupDlg`, `CDateDialog`, `COptionSheet`,
//! and `CFileNewDialog`.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;
use std::fmt;
use std::sync::{Arc, Mutex};

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "wordpad.exe";
pub const PE_IMAGE_BYTES: usize = 214_528;
pub const PE_ENTRY_RVA: u32 = 0x19B4D;

// Authentic wordpad.exe WM_COMMAND identifiers (MFC message maps & Menus 4/5/6/128/142/151/152).
pub const ID_FILE_NEW: u32 = 57600;
pub const ID_FILE_OPEN: u32 = 57601;
pub const ID_FILE_SAVE: u32 = 57603;
pub const ID_FILE_SAVE_AS: u32 = 57604;
pub const ID_FILE_PRINT: u32 = 57607;
pub const ID_FILE_PRINT_DIRECT: u32 = 57608;
pub const ID_FILE_PRINT_PREVIEW: u32 = 57609;
pub const ID_FILE_UPDATE: u32 = 57610;
pub const ID_FILE_SAVE_COPY_AS: u32 = 57611;
pub const ID_FILE_SEND_MAIL: u32 = 57612;
pub const ID_FILE_MRU_FILE1: u32 = 57616;
pub const ID_PAGE_SETUP: u32 = 32771;

pub const ID_EDIT_CLEAR: u32 = 57632;
pub const ID_EDIT_COPY: u32 = 57634;
pub const ID_EDIT_CUT: u32 = 57635;
pub const ID_EDIT_FIND: u32 = 57636;
pub const ID_EDIT_PASTE: u32 = 57637;
pub const ID_EDIT_PASTE_SPECIAL: u32 = 57639;
pub const ID_EDIT_REPEAT: u32 = 57640;
pub const ID_EDIT_REPLACE: u32 = 57641;
pub const ID_EDIT_SELECT_ALL: u32 = 57642;
pub const ID_EDIT_UNDO: u32 = 57643;

pub const ID_APP_ABOUT: u32 = 57664;
pub const ID_APP_EXIT: u32 = 57665;
pub const ID_HELP_FINDER: u32 = 57666;
pub const ID_HELP: u32 = 57670;
pub const ID_CONTEXT_HELP: u32 = 57671;

pub const ID_FORMAT_FONT: u32 = 57696;
pub const ID_OLE_INSERT_NEW: u32 = 57856;
pub const ID_OLE_EDIT_LINKS: u32 = 57857;
pub const ID_OLE_EDIT_PROPERTIES: u32 = 57860;
pub const ID_OLE_VERB_FIRST: u32 = 57872;

pub const ID_VIEW_TOOLBAR: u32 = 59392;
pub const ID_VIEW_STATUS_BAR: u32 = 59393;
pub const ID_VIEW_FORMATBAR: u32 = 59396;
pub const ID_VIEW_RULER: u32 = 59397;
pub const ID_DELAYED_INVALIDATE: u32 = 59398;
pub const AFX_IDW_PANE_FIRST: u32 = 59648;

pub const ID_CANCEL_EDIT_CNTR: u32 = 32768;
pub const ID_CANCEL_EDIT_SRVR: u32 = 32769;
pub const ID_VIEW_OPTIONS: u32 = 32776;
pub const ID_INSERT_BULLET: u32 = 32777;
pub const ID_INSERT_DATE_TIME: u32 = 32778;
pub const ID_FORMAT_PARAGRAPH: u32 = 32780;
pub const ID_FORMAT_TABS: u32 = 32781;

pub const ID_COLOR0: u32 = 32782;
pub const ID_COLOR1: u32 = 32783;
pub const ID_COLOR2: u32 = 32784;
pub const ID_COLOR3: u32 = 32785;
pub const ID_COLOR4: u32 = 32786;
pub const ID_COLOR5: u32 = 32787;
pub const ID_COLOR6: u32 = 32788;
pub const ID_COLOR7: u32 = 32789;
pub const ID_COLOR8: u32 = 32790;
pub const ID_COLOR9: u32 = 32791;
pub const ID_COLOR10: u32 = 32792;
pub const ID_COLOR11: u32 = 32793;
pub const ID_COLOR12: u32 = 32794;
pub const ID_COLOR13: u32 = 32795;
pub const ID_COLOR14: u32 = 32796;
pub const ID_COLOR15: u32 = 32797;
pub const ID_COLOR16: u32 = 32798;

pub const ID_CHAR_BOLD: u32 = 32799;
pub const ID_CHAR_ITALIC: u32 = 32800;
pub const ID_CHAR_COLOR: u32 = 32801;
pub const ID_CHAR_UNDERLINE: u32 = 32802;
pub const ID_PARA_LEFT: u32 = 32803;
pub const ID_PARA_CENTER: u32 = 32804;
pub const ID_PARA_RIGHT: u32 = 32805;

pub const ID_PEN_PERIOD: u32 = 32807;
pub const ID_PEN_SPACE: u32 = 32808;
pub const ID_PEN_BACKSPACE: u32 = 32809;
pub const ID_PEN_NEWLINE: u32 = 32810;
pub const ID_PEN_TOGGLE: u32 = 32812;
pub const ID_PEN_LENS: u32 = 32813;
pub const ID_PEN_TAB: u32 = 32814;

// Dialog resource IDs.
pub const IDD_FORMAT_PARA: u32 = 143;
pub const IDD_FORMAT_TAB: u32 = 145;
pub const IDD_PAGE_SETUP: u32 = 150;
pub const IDD_DATEDIALOG: u32 = 151;
pub const IDD_OPTIONS_UNITS: u32 = 158;
pub const IDD_OPTIONS_WRAP: u32 = 159;
pub const IDD_FILENEWDIALOG: u32 = 160;
pub const IDD_DEFAULT_FORMAT_NUMERIC: u32 = 0;
pub const IDD_DEFAULT_FORMAT_NAME: &str = "DEFAULTFORMATDIALOG";
pub const IDD_UNSUPPORTED_SAVE_FORMAT_NUMERIC: u32 = 1;
pub const IDD_UNSUPPORTED_SAVE_FORMAT_NAME: &str = "UNSUPPORTEDSAVEFORMATDIALOG";

// Dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_COMBO_ALIGNMENT: u32 = 111;
pub const IDC_EDIT_LEFT: u32 = 1000;
pub const IDC_EDIT_RIGHT: u32 = 1001;
pub const IDC_EDIT_FIRST_LINE: u32 = 1002;
pub const IDC_BUTTON_SET: u32 = 1005;
pub const IDC_BUTTON_CLEAR: u32 = 1006;
pub const IDC_BUTTON_CLEARALL: u32 = 1007;
pub const IDC_EDIT_BM: u32 = 1005;
pub const IDC_EDIT_LM: u32 = 1006;
pub const IDC_EDIT_RM: u32 = 1007;
pub const IDC_EDIT_TM: u32 = 1016;
pub const IDC_DATEDIALOG_LIST: u32 = 1018;
pub const IDC_FILENEW_LIST: u32 = 1018;
pub const IDC_COMBO_TABSTOPS: u32 = 1019;
pub const IDC_UNITS_IN: u32 = 1024;
pub const IDC_UNITS_CM: u32 = 1025;
pub const IDC_UNITS_PT: u32 = 1026;
pub const IDC_UNITS_PI: u32 = 1027;
pub const IDC_WORDSEL: u32 = 1029;
pub const IDC_WRAP_RULER: u32 = 1025;
pub const IDC_WRAP_WINDOW: u32 = 1026;
pub const IDC_WRAP_NONE: u32 = 1027;
pub const IDC_CHECK_TOOLBAR: u32 = 1028;
pub const IDC_CHECK_FORMATBAR: u32 = 1029;
pub const IDC_CHECK_RULERBAR: u32 = 1030;
pub const IDC_CHECK_STATUSBAR: u32 = 1031;
pub const IDC_DEFAULT_FORMAT: u32 = 1033;
pub const IDC_ALWAYS_CONVERT_RTF: u32 = 1034;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_HSCROLL: u32 = 0x0010_0000;
const ES_MULTILINE: u32 = 0x0004;
const ES_AUTOVSCROLL: u32 = 0x0040;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_NOHIDESEL: u32 = 0x0100;
const SBARS_SIZEGRIP: u32 = 0x0100;
const MAX_TAB_TWIPS: i32 = 31_680;

pub const DLG_FORMAT_PARA_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1022,
        class_name: "BUTTON",
        text: "Indentation",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 114,
        cy: 75,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Left:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 21,
        cx: 29,
        cy: 8,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 52,
        y: 19,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Right:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 13,
        y: 42,
        cx: 29,
        cy: 8,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 52,
        y: 40,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&First line:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 13,
        y: 63,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 52,
        y: 60,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 1017,
        class_name: "STATIC",
        text: "&Alignment:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 91,
        cx: 37,
        cy: 8,
    },
    RecompControlSpec {
        id: 111,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210003,
        ex_style: 0x00000000,
        x: 52,
        y: 89,
        cx: 60,
        cy: 45,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 128,
        y: 10,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 128,
        y: 27,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FORMAT_PARA: RecompDialogSpec = RecompDialogSpec {
    res_id: 143,
    title: "Paragraph",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 185,
    cy: 112,
    controls: DLG_FORMAT_PARA_CONTROLS,
};

pub const DLG_FORMAT_TAB_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1022,
        class_name: "BUTTON",
        text: "&Tab stop position",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 114,
        cy: 103,
    },
    RecompControlSpec {
        id: 1019,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210001,
        ex_style: 0x00000000,
        x: 13,
        y: 18,
        cx: 101,
        cy: 68,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "BUTTON",
        text: "&Set",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 13,
        y: 87,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "BUTTON",
        text: "Cl&ear",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 66,
        y: 87,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 128,
        y: 10,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 128,
        y: 27,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1007,
        class_name: "BUTTON",
        text: "Clear A&ll",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 128,
        y: 44,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FORMAT_TAB: RecompDialogSpec = RecompDialogSpec {
    res_id: 145,
    title: "Tabs",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 186,
    cy: 119,
    controls: DLG_FORMAT_TAB_CONTROLS,
};

pub const DLG_PAGE_SETUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1022,
        class_name: "BUTTON",
        text: "Page Margins",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 114,
        cy: 98,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Top:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 21,
        cx: 31,
        cy: 8,
    },
    RecompControlSpec {
        id: 1016,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 52,
        y: 19,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Bottom:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 42,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 52,
        y: 40,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Left:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 63,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 52,
        y: 61,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Right:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 84,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 1007,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 52,
        y: 82,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 128,
        y: 10,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 128,
        y: 27,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PAGE_SETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: 150,
    title: "Page Setup",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 185,
    cy: 112,
    controls: DLG_PAGE_SETUP_CONTROLS,
};

pub const DLG_DATEDIALOG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1009,
        class_name: "STATIC",
        text: "&Available formats:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 111,
        cy: 8,
    },
    RecompControlSpec {
        id: 1018,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 7,
        y: 17,
        cx: 113,
        cy: 87,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 127,
        y: 17,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 127,
        y: 34,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_DATEDIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: 151,
    title: "Date and Time",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 185,
    cy: 112,
    controls: DLG_DATEDIALOG_CONTROLS,
};

pub const DLG_OPTIONS_UNITS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1024,
        class_name: "BUTTON",
        text: "&Inches",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 13,
        y: 21,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: 1025,
        class_name: "BUTTON",
        text: "&Centimeters",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 74,
        y: 21,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: 1026,
        class_name: "BUTTON",
        text: "&Points",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 13,
        y: 39,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: 1027,
        class_name: "BUTTON",
        text: "Pica&s",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 74,
        y: 39,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: 1022,
        class_name: "BUTTON",
        text: "Measurement units",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 264,
        cy: 53,
    },
    RecompControlSpec {
        id: 1029,
        class_name: "BUTTON",
        text: "Automatic &word selection",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 7,
        y: 66,
        cx: 106,
        cy: 10,
    },
];

pub const DLG_OPTIONS_UNITS: RecompDialogSpec = RecompDialogSpec {
    res_id: 158,
    title: "Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x58C00040,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 86,
    controls: DLG_OPTIONS_UNITS_CONTROLS,
};

pub const DLG_OPTIONS_WRAP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1022,
        class_name: "BUTTON",
        text: "Word wrap",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 128,
        cy: 72,
    },
    RecompControlSpec {
        id: 1027,
        class_name: "BUTTON",
        text: "&No wrap",
        style: 0x50020009,
        ex_style: 0x00000000,
        x: 13,
        y: 21,
        cx: 81,
        cy: 10,
    },
    RecompControlSpec {
        id: 1026,
        class_name: "BUTTON",
        text: "&Wrap to window",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 13,
        y: 39,
        cx: 81,
        cy: 10,
    },
    RecompControlSpec {
        id: 1025,
        class_name: "BUTTON",
        text: "Wrap to r&uler",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 13,
        y: 57,
        cx: 81,
        cy: 10,
    },
    RecompControlSpec {
        id: 1032,
        class_name: "BUTTON",
        text: "Toolbars",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 144,
        y: 7,
        cx: 128,
        cy: 72,
    },
    RecompControlSpec {
        id: 1028,
        class_name: "BUTTON",
        text: "&Toolbar",
        style: 0x50030003,
        ex_style: 0x00000000,
        x: 153,
        y: 21,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: 1029,
        class_name: "BUTTON",
        text: "&Format bar",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 153,
        y: 35,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: 1030,
        class_name: "BUTTON",
        text: "&Ruler",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 153,
        y: 49,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: 1031,
        class_name: "BUTTON",
        text: "&Status bar",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 153,
        y: 63,
        cx: 68,
        cy: 10,
    },
];

pub const DLG_OPTIONS_WRAP: RecompDialogSpec = RecompDialogSpec {
    res_id: 159,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x58C00040,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 86,
    controls: DLG_OPTIONS_WRAP_CONTROLS,
};

pub const DLG_FILENEWDIALOG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1009,
        class_name: "STATIC",
        text: "New document type:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 111,
        cy: 8,
    },
    RecompControlSpec {
        id: 1018,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10101,
        ex_style: 0x00000000,
        x: 7,
        y: 17,
        cx: 114,
        cy: 87,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 127,
        y: 17,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 127,
        y: 34,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FILENEWDIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: 160,
    title: "New",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 185,
    cy: 112,
    controls: DLG_FILENEWDIALOG_CONTROLS,
};

pub const DLG_DEFAULT_FORMAT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1033,
        class_name: "BUTTON",
        text: "Save in this format by &default",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 68,
        y: 0,
        cx: 200,
        cy: 10,
    },
];

pub const DLG_DEFAULT_FORMAT: RecompDialogSpec = RecompDialogSpec {
    res_id: 0,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x44002444,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 200,
    cy: 10,
    controls: DLG_DEFAULT_FORMAT_CONTROLS,
};

pub const DLG_UNSUPPORTED_SAVE_FORMAT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 42,
        y: 32,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 108,
        y: 32,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "WordPad cannot save this document in its current format.  The document will be converted to Rich Text format.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 186,
        cy: 18,
    },
    RecompControlSpec {
        id: 1034,
        class_name: "BUTTON",
        text: "&Always convert to Rich Text",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 7,
        y: 54,
        cx: 119,
        cy: 10,
    },
];

pub const DLG_UNSUPPORTED_SAVE_FORMAT: RecompDialogSpec = RecompDialogSpec {
    res_id: 1,
    title: "Unsupported Save Format",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 201,
    cy: 71,
    controls: DLG_UNSUPPORTED_SAVE_FORMAT_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_FORMAT_PARA,
    &DLG_FORMAT_TAB,
    &DLG_PAGE_SETUP,
    &DLG_DATEDIALOG,
    &DLG_OPTIONS_UNITS,
    &DLG_OPTIONS_WRAP,
    &DLG_FILENEWDIALOG,
    &DLG_DEFAULT_FORMAT,
    &DLG_UNSUPPORTED_SAVE_FORMAT,
];

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

pub fn dialog_spec_by_name(name: &str) -> Option<&'static RecompDialogSpec> {
    match name {
        IDD_DEFAULT_FORMAT_NAME => Some(&DLG_DEFAULT_FORMAT),
        IDD_UNSUPPORTED_SAVE_FORMAT_NAME => Some(&DLG_UNSUPPORTED_SAVE_FORMAT),
        _ => None,
    }
}

pub const MENU_4: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 57643,
                flags: 0x0000,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: 57639,
                flags: 0x0000,
                text: "Paste &Special...",
                children: &[],
            },
            RecompMenuItem {
                id: 57632,
                flags: 0x0000,
                text: "Cle&ar\tDel",
                children: &[],
            },
            RecompMenuItem {
                id: 57642,
                flags: 0x0000,
                text: "Select A&ll\tCtrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57636,
                flags: 0x0000,
                text: "&Find...\tCtrl+F",
                children: &[],
            },
            RecompMenuItem {
                id: 57640,
                flags: 0x0000,
                text: "Find &Next\tF3",
                children: &[],
            },
            RecompMenuItem {
                id: 57641,
                flags: 0x0000,
                text: "R&eplace...\tCtrl+H",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57857,
                flags: 0x0000,
                text: "Lin&ks...",
                children: &[],
            },
            RecompMenuItem {
                id: 57860,
                flags: 0x0000,
                text: "Object P&roperties\tAlt+Enter",
                children: &[],
            },
            RecompMenuItem {
                id: 57872,
                flags: 0x0080,
                text: "<<OLE VERBS GO HERE>>",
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
                id: 59392,
                flags: 0x0000,
                text: "&Toolbar",
                children: &[],
            },
            RecompMenuItem {
                id: 59396,
                flags: 0x0000,
                text: "&Format Bar",
                children: &[],
            },
            RecompMenuItem {
                id: 59397,
                flags: 0x0000,
                text: "&Ruler",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 32776,
                flags: 0x0080,
                text: "&Options...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Insert",
        children: &[
            RecompMenuItem {
                id: 32778,
                flags: 0x0000,
                text: "&Date and Time...",
                children: &[],
            },
            RecompMenuItem {
                id: 57856,
                flags: 0x0080,
                text: "&Object...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "F&ormat",
        children: &[
            RecompMenuItem {
                id: 57696,
                flags: 0x0000,
                text: "&Font...",
                children: &[],
            },
            RecompMenuItem {
                id: 32777,
                flags: 0x0000,
                text: "&Bullet Style",
                children: &[],
            },
            RecompMenuItem {
                id: 32780,
                flags: 0x0000,
                text: "&Paragraph...",
                children: &[],
            },
            RecompMenuItem {
                id: 32781,
                flags: 0x0080,
                text: "&Tabs...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: 57666,
                flags: 0x0000,
                text: "&Help Topics",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57664,
                flags: 0x0080,
                text: "&About WordPad",
                children: &[],
            },
        ],
    },
];

pub const MENU_5: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 57610,
                flags: 0x0000,
                text: "&Update\tCtrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: 57611,
                flags: 0x0000,
                text: "Save Copy &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57665,
                flags: 0x0080,
                text: "E&xit",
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
                id: 57643,
                flags: 0x0000,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: 57639,
                flags: 0x0000,
                text: "Paste &Special...",
                children: &[],
            },
            RecompMenuItem {
                id: 57632,
                flags: 0x0000,
                text: "Cle&ar\tDel",
                children: &[],
            },
            RecompMenuItem {
                id: 57642,
                flags: 0x0000,
                text: "Select A&ll\tCtrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57636,
                flags: 0x0000,
                text: "&Find...\tCtrl+F",
                children: &[],
            },
            RecompMenuItem {
                id: 57640,
                flags: 0x0000,
                text: "Find &Next\tF3",
                children: &[],
            },
            RecompMenuItem {
                id: 57641,
                flags: 0x0000,
                text: "R&eplace...\tCtrl+H",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57857,
                flags: 0x0000,
                text: "Lin&ks...",
                children: &[],
            },
            RecompMenuItem {
                id: 57860,
                flags: 0x0000,
                text: "Object P&roperties\tAlt+Enter",
                children: &[],
            },
            RecompMenuItem {
                id: 57872,
                flags: 0x0080,
                text: "<<OLE VERBS GO HERE>>",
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
                id: 59392,
                flags: 0x0000,
                text: "&Toolbar",
                children: &[],
            },
            RecompMenuItem {
                id: 59396,
                flags: 0x0000,
                text: "&Format Bar",
                children: &[],
            },
            RecompMenuItem {
                id: 59397,
                flags: 0x0000,
                text: "&Ruler",
                children: &[],
            },
            RecompMenuItem {
                id: 59393,
                flags: 0x0080,
                text: "&Status Bar",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Insert",
        children: &[
            RecompMenuItem {
                id: 32778,
                flags: 0x0000,
                text: "&Date and Time...",
                children: &[],
            },
            RecompMenuItem {
                id: 57856,
                flags: 0x0080,
                text: "&Object...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "F&ormat",
        children: &[
            RecompMenuItem {
                id: 57696,
                flags: 0x0000,
                text: "&Font...",
                children: &[],
            },
            RecompMenuItem {
                id: 32777,
                flags: 0x0000,
                text: "&Bullet Style",
                children: &[],
            },
            RecompMenuItem {
                id: 32780,
                flags: 0x0000,
                text: "&Paragraph...",
                children: &[],
            },
            RecompMenuItem {
                id: 32781,
                flags: 0x0080,
                text: "&Tabs...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: 57666,
                flags: 0x0000,
                text: "&Help Topics",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57664,
                flags: 0x0080,
                text: "&About WordPad",
                children: &[],
            },
        ],
    },
];

pub const MENU_6: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 57600,
                flags: 0x0000,
                text: "&New...\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: 57601,
                flags: 0x0000,
                text: "&Open...\tCtrl+O",
                children: &[],
            },
            RecompMenuItem {
                id: 57603,
                flags: 0x0000,
                text: "&Save\tCtrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: 57604,
                flags: 0x0000,
                text: "Save &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57607,
                flags: 0x0000,
                text: "&Print...\tCtrl+P",
                children: &[],
            },
            RecompMenuItem {
                id: 57609,
                flags: 0x0000,
                text: "Print Pre&view",
                children: &[],
            },
            RecompMenuItem {
                id: 32771,
                flags: 0x0000,
                text: "Page Set&up...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57616,
                flags: 0x0001,
                text: "Recent File",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57612,
                flags: 0x0000,
                text: "Sen&d...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57665,
                flags: 0x0080,
                text: "E&xit",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0080,
        text: "",
        children: &[],
    },
];

pub const MENU_128: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 57600,
                flags: 0x0000,
                text: "&New...\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: 57601,
                flags: 0x0000,
                text: "&Open...\tCtrl+O",
                children: &[],
            },
            RecompMenuItem {
                id: 57603,
                flags: 0x0000,
                text: "&Save\tCtrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: 57604,
                flags: 0x0000,
                text: "Save &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57607,
                flags: 0x0000,
                text: "&Print...\tCtrl+P",
                children: &[],
            },
            RecompMenuItem {
                id: 57609,
                flags: 0x0000,
                text: "Print Pre&view",
                children: &[],
            },
            RecompMenuItem {
                id: 32771,
                flags: 0x0000,
                text: "Page Set&up...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57616,
                flags: 0x0001,
                text: "Recent File",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57612,
                flags: 0x0000,
                text: "Sen&d...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57665,
                flags: 0x0080,
                text: "E&xit",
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
                id: 57643,
                flags: 0x0000,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: 57639,
                flags: 0x0000,
                text: "Paste &Special...",
                children: &[],
            },
            RecompMenuItem {
                id: 57632,
                flags: 0x0000,
                text: "Cle&ar\tDel",
                children: &[],
            },
            RecompMenuItem {
                id: 57642,
                flags: 0x0000,
                text: "Select A&ll\tCtrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57636,
                flags: 0x0000,
                text: "&Find...\tCtrl+F",
                children: &[],
            },
            RecompMenuItem {
                id: 57640,
                flags: 0x0000,
                text: "Find &Next\tF3",
                children: &[],
            },
            RecompMenuItem {
                id: 57641,
                flags: 0x0000,
                text: "R&eplace...\tCtrl+H",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57857,
                flags: 0x0000,
                text: "Lin&ks...",
                children: &[],
            },
            RecompMenuItem {
                id: 57860,
                flags: 0x0000,
                text: "Object P&roperties\tAlt+Enter",
                children: &[],
            },
            RecompMenuItem {
                id: 57872,
                flags: 0x0080,
                text: "<<OLE VERBS GO HERE>>",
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
                id: 59392,
                flags: 0x0000,
                text: "&Toolbar",
                children: &[],
            },
            RecompMenuItem {
                id: 59396,
                flags: 0x0000,
                text: "&Format Bar",
                children: &[],
            },
            RecompMenuItem {
                id: 59397,
                flags: 0x0000,
                text: "&Ruler",
                children: &[],
            },
            RecompMenuItem {
                id: 59393,
                flags: 0x0000,
                text: "&Status Bar",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 32776,
                flags: 0x0080,
                text: "&Options...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Insert",
        children: &[
            RecompMenuItem {
                id: 32778,
                flags: 0x0000,
                text: "&Date and Time...",
                children: &[],
            },
            RecompMenuItem {
                id: 57856,
                flags: 0x0080,
                text: "&Object...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "F&ormat",
        children: &[
            RecompMenuItem {
                id: 57696,
                flags: 0x0000,
                text: "&Font...",
                children: &[],
            },
            RecompMenuItem {
                id: 32777,
                flags: 0x0000,
                text: "&Bullet Style",
                children: &[],
            },
            RecompMenuItem {
                id: 32780,
                flags: 0x0000,
                text: "&Paragraph...",
                children: &[],
            },
            RecompMenuItem {
                id: 32781,
                flags: 0x0080,
                text: "&Tabs...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: 57666,
                flags: 0x0000,
                text: "&Help Topics",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57664,
                flags: 0x0080,
                text: "&About WordPad",
                children: &[],
            },
        ],
    },
];

pub const MENU_142: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "COLOR_POPUP",
        children: &[
            RecompMenuItem {
                id: 32782,
                flags: 0x0000,
                text: "Black",
                children: &[],
            },
            RecompMenuItem {
                id: 32783,
                flags: 0x0000,
                text: "Maroon",
                children: &[],
            },
            RecompMenuItem {
                id: 32784,
                flags: 0x0000,
                text: "Green",
                children: &[],
            },
            RecompMenuItem {
                id: 32785,
                flags: 0x0000,
                text: "Olive",
                children: &[],
            },
            RecompMenuItem {
                id: 32786,
                flags: 0x0000,
                text: "Navy",
                children: &[],
            },
            RecompMenuItem {
                id: 32787,
                flags: 0x0000,
                text: "Purple",
                children: &[],
            },
            RecompMenuItem {
                id: 32788,
                flags: 0x0000,
                text: "Teal",
                children: &[],
            },
            RecompMenuItem {
                id: 32789,
                flags: 0x0000,
                text: "Gray",
                children: &[],
            },
            RecompMenuItem {
                id: 32790,
                flags: 0x0000,
                text: "Silver",
                children: &[],
            },
            RecompMenuItem {
                id: 32791,
                flags: 0x0000,
                text: "Red",
                children: &[],
            },
            RecompMenuItem {
                id: 32792,
                flags: 0x0000,
                text: "Lime",
                children: &[],
            },
            RecompMenuItem {
                id: 32793,
                flags: 0x0000,
                text: "Yellow",
                children: &[],
            },
            RecompMenuItem {
                id: 32794,
                flags: 0x0000,
                text: "Blue",
                children: &[],
            },
            RecompMenuItem {
                id: 32795,
                flags: 0x0000,
                text: "Fuchsia",
                children: &[],
            },
            RecompMenuItem {
                id: 32796,
                flags: 0x0000,
                text: "Aqua",
                children: &[],
            },
            RecompMenuItem {
                id: 32797,
                flags: 0x0000,
                text: "White",
                children: &[],
            },
            RecompMenuItem {
                id: 32798,
                flags: 0x0080,
                text: "Automatic",
                children: &[],
            },
        ],
    },
];

pub const MENU_151: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "MISC",
        children: &[
            RecompMenuItem {
                id: 32799,
                flags: 0x0000,
                text: "Bold",
                children: &[],
            },
            RecompMenuItem {
                id: 32800,
                flags: 0x0000,
                text: "Italic",
                children: &[],
            },
            RecompMenuItem {
                id: 32801,
                flags: 0x0000,
                text: "Color",
                children: &[],
            },
            RecompMenuItem {
                id: 32802,
                flags: 0x0000,
                text: "Underline",
                children: &[],
            },
            RecompMenuItem {
                id: 32803,
                flags: 0x0000,
                text: "Left",
                children: &[],
            },
            RecompMenuItem {
                id: 32805,
                flags: 0x0000,
                text: "Right",
                children: &[],
            },
            RecompMenuItem {
                id: 32804,
                flags: 0x0000,
                text: "Center",
                children: &[],
            },
            RecompMenuItem {
                id: 57608,
                flags: 0x0000,
                text: "Print Direct",
                children: &[],
            },
            RecompMenuItem {
                id: 32807,
                flags: 0x0000,
                text: "Period",
                children: &[],
            },
            RecompMenuItem {
                id: 32808,
                flags: 0x0000,
                text: "Space",
                children: &[],
            },
            RecompMenuItem {
                id: 32809,
                flags: 0x0000,
                text: "Backspace",
                children: &[],
            },
            RecompMenuItem {
                id: 32810,
                flags: 0x0000,
                text: "New Line",
                children: &[],
            },
            RecompMenuItem {
                id: 32812,
                flags: 0x0000,
                text: "Pen",
                children: &[],
            },
            RecompMenuItem {
                id: 32813,
                flags: 0x0080,
                text: "Lens",
                children: &[],
            },
        ],
    },
];

pub const MENU_152: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "TEXT_POPUP",
        children: &[
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cu&t",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "&Copy",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "&Paste",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57696,
                flags: 0x0000,
                text: "&Font...",
                children: &[],
            },
            RecompMenuItem {
                id: 32777,
                flags: 0x0000,
                text: "&Bullet Style",
                children: &[],
            },
            RecompMenuItem {
                id: 32780,
                flags: 0x0000,
                text: "P&aragraph...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57860,
                flags: 0x0000,
                text: "Object P&roperties",
                children: &[],
            },
            RecompMenuItem {
                id: 32811,
                flags: 0x0000,
                text: "<<OLE VERBS GO HERE>>",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Insert &Keystrokes",
                children: &[
                    RecompMenuItem {
                        id: 32808,
                        flags: 0x0000,
                        text: "Space",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 32814,
                        flags: 0x0000,
                        text: "Tab",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 32810,
                        flags: 0x0080,
                        text: "New Line",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 32813,
                flags: 0x0080,
                text: "E&dit Text...",
                children: &[],
            },
        ],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = MENU_128;
pub const MENU_COLOR_POPUP: &[RecompMenuItem] = MENU_142;
pub const MENU_MISC: &[RecompMenuItem] = MENU_151;
pub const MENU_TEXT_POPUP: &[RecompMenuItem] = MENU_152;

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (4, MENU_4),
    (5, MENU_5),
    (6, MENU_6),
    (128, MENU_128),
    (142, MENU_142),
    (151, MENU_151),
    (152, MENU_152),
];

pub fn menu_spec(res_id: u32) -> Option<&'static [RecompMenuItem]> {
    ALL_MENUS
        .iter()
        .find(|(id, _)| *id == res_id)
        .map(|(_, items)| *items)
}

pub const ACCEL_4: &[RecompAccel] = &[
    RecompAccel { virt: 0x000B, key: 0x0041, cmd: 57642 },
    RecompAccel { virt: 0x000B, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x000F, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x000B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x000B, key: 0x0045, cmd: 32804 },
    RecompAccel { virt: 0x000B, key: 0x0046, cmd: 57636 },
    RecompAccel { virt: 0x000B, key: 0x0048, cmd: 57641 },
    RecompAccel { virt: 0x000B, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x000F, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x000B, key: 0x004C, cmd: 32803 },
    RecompAccel { virt: 0x000B, key: 0x0052, cmd: 32805 },
    RecompAccel { virt: 0x000B, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x000F, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x000B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x0013, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x0007, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x0003, key: 0x001B, cmd: 32769 },
    RecompAccel { virt: 0x0007, key: 0x0070, cmd: 57669 },
    RecompAccel { virt: 0x000B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x0007, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x0013, key: 0x000D, cmd: 57860 },
    RecompAccel { virt: 0x000B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x008B, key: 0x005A, cmd: 57643 },
];

pub const ACCEL_5: &[RecompAccel] = &[
    RecompAccel { virt: 0x000B, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x000F, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x000B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x000B, key: 0x0045, cmd: 32804 },
    RecompAccel { virt: 0x000B, key: 0x0046, cmd: 57636 },
    RecompAccel { virt: 0x000B, key: 0x0048, cmd: 57641 },
    RecompAccel { virt: 0x000B, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x000F, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x000B, key: 0x004C, cmd: 32803 },
    RecompAccel { virt: 0x000B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x000B, key: 0x0052, cmd: 32805 },
    RecompAccel { virt: 0x000B, key: 0x0053, cmd: 57610 },
    RecompAccel { virt: 0x000B, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x000F, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x000B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x0013, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x0007, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x0003, key: 0x001B, cmd: 32768 },
    RecompAccel { virt: 0x0007, key: 0x0070, cmd: 57669 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 57640 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 57680 },
    RecompAccel { virt: 0x0007, key: 0x0075, cmd: 57681 },
    RecompAccel { virt: 0x000B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x0007, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x0013, key: 0x000D, cmd: 57860 },
    RecompAccel { virt: 0x000B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x008B, key: 0x005A, cmd: 57643 },
];

pub const ACCEL_6: &[RecompAccel] = &[
    RecompAccel { virt: 0x000B, key: 0x004E, cmd: 57600 },
    RecompAccel { virt: 0x000B, key: 0x004F, cmd: 57601 },
    RecompAccel { virt: 0x000B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x000B, key: 0x0053, cmd: 57603 },
    RecompAccel { virt: 0x0003, key: 0x001B, cmd: 32768 },
    RecompAccel { virt: 0x0007, key: 0x0070, cmd: 57669 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 57680 },
    RecompAccel { virt: 0x0087, key: 0x0075, cmd: 57681 },
];

pub const ACCEL_128: &[RecompAccel] = &[
    RecompAccel { virt: 0x000B, key: 0x0041, cmd: 57642 },
    RecompAccel { virt: 0x000B, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x000F, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x000B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x000B, key: 0x0045, cmd: 32804 },
    RecompAccel { virt: 0x000B, key: 0x0046, cmd: 57636 },
    RecompAccel { virt: 0x000B, key: 0x0048, cmd: 57641 },
    RecompAccel { virt: 0x000B, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x000F, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x000B, key: 0x004C, cmd: 32803 },
    RecompAccel { virt: 0x000B, key: 0x004E, cmd: 57600 },
    RecompAccel { virt: 0x000B, key: 0x004F, cmd: 57601 },
    RecompAccel { virt: 0x000B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x000B, key: 0x0052, cmd: 32805 },
    RecompAccel { virt: 0x000B, key: 0x0053, cmd: 57603 },
    RecompAccel { virt: 0x000B, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x000F, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x000B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x0013, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x0007, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x0003, key: 0x001B, cmd: 32768 },
    RecompAccel { virt: 0x0007, key: 0x0070, cmd: 57669 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 57640 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 57680 },
    RecompAccel { virt: 0x0007, key: 0x0075, cmd: 57681 },
    RecompAccel { virt: 0x000B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x0007, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x0013, key: 0x000D, cmd: 57860 },
    RecompAccel { virt: 0x000B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x008B, key: 0x005A, cmd: 57643 },
];

pub const ACCEL_MAIN: &[RecompAccel] = ACCEL_128;

pub const ALL_ACCELS: &[(u32, &[RecompAccel])] = &[
    (4, ACCEL_4),
    (5, ACCEL_5),
    (6, ACCEL_6),
    (128, ACCEL_128),
];

pub const STRINGS: &[(u32, &str)] = &[
    (100, "OLE initialization failed.  WordPad can not continue."),
    (102, "Failed to create object.  Make sure the object is entered in the system registry."),
    (103, "This is not a valid measurement."),
    (104, "%d%% complete  Formatting ... please wait."),
    (105, "%d%% complete."),
    (106, "WordPad cannot save this document in its current format.  The document will be saved in the RTF format instead."),
    (107, "Cl&ose"),
    (108, "Could not load the RichEdit control DLL.  The system may be low on memory or the file RICHED20.DLL may be missing or corrupt."),
    (111, "Courier New"),
    (112, "You are about to save the document in a Text-Only format, which will remove all formatting. Are you sure you want to do this?"),
    (113, "Saving File.  Please Wait."),
    (114, "Formatted Text (RTF)\ntext with formatting."),
    (115, "Formatting... Please Wait."),
    (116, "Left"),
    (117, "Center"),
    (118, "Right"),
    (119, "The measurement must be between %1 and %2."),
    (120, "This is not a valid number."),
    (121, "The number must be between 1 and 1638."),
    (122, "Inches"),
    (123, "Centimeters"),
    (124, "Points"),
    (125, "Picas"),
    (128, "WordPad\nDocument\nWordPad Document\nWord for Windows 6.0 (*.doc)\n.DOC\nWordPad.Document.1\nWordPad Document"),
    (129, "Text Document\nText Documents (*.txt)\n*.txt\nText Document"),
    (130, "Rich Text Format (RTF)\nRich Text Format (*.rtf)\n*.rtf\nRich Text Document"),
    (131, "Windows Write\nWindows Write (*.wri)\n*.wri\nWrite Document"),
    (132, "All\nAll Documents (*.*)\n*.*"),
    (133, "Word for Windows 6.0\nWord for Windows (*.doc)\n*.doc\nWord Document"),
    (134, "Word for Windows 2.0\nWord for Windows 2.0 (*.doc)\n*.doc"),
    (136, "%1 already exists.\nDo you want to replace it?"),
    (137, "Text Document - MS-DOS Format\nText Documents - MS-DOS Format (*.txt)\n*.txt\nMS-DOS Text Document"),
    (138, "Unformatted Text\ntext without any formatting"),
    (164, "WordPad has finished searching the document."),
    (165, "Changes the font of the selection.\nFont"),
    (166, "Changes the font size of the selection.\nFont Size"),
    (167, "Formatting"),
    (168, "Standard"),
    (169, "\""),
    (170, "in"),
    (171, "inch"),
    (172, "inches"),
    (173, "cm"),
    (174, "pt"),
    (175, "pi"),
    (176, "There are too many tab stops set in this paragraph."),
    (177, "An error occurred while sending the document."),
    (178, "There is not enough memory. Quit one or more programs and then try again."),
    (179, "Can not load %1 files."),
    (180, "Unable to open %1.  There are too many files already open."),
    (181, "Unable to create %1. This folder is full. Use another folder or delete some files from this folder."),
    (182, "The document %1 is in use by another application and cannot be accessed."),
    (183, "Text"),
    (184, "Rich Text"),
    (185, "Word"),
    (186, "Options"),
    (187, "Write"),
    (188, "Embedded"),
    (189, "Text Document"),
    (190, "Rich Text Document"),
    (191, "Word 6 Document"),
    (192, "Unable to write to %1.\nThe disk is write-protected.\nA file cannot be saved on a write-protected disk."),
    (193, "Unicode Text Document\nUnicode Text Documents (*.txt)\n*.txt\nUnicode Text Document"),
    (194, "Unicode Text Document"),
    (195, "An unexpected error occurred while loading the document.  It may appear truncated."),
    (196, "Word 97\nWord 97 (*.doc)\n*.doc\nWord Document"),
    (198, "WordPad cannot read documents saved by Microsoft Word 5.0."),
    (199, "\""),
    (200, "in"),
    (201, "inch"),
    (202, "inches"),
    (203, "cm"),
    (204, "pt"),
    (205, "pi"),
    (206, "%1\r\nThe above filename is too long."),
    (207, "Changes the font script of the selection.\nFont Script"),
    (208, "Write Document"),
    (209, "Wordpad Document"),
    (32771, "Changes page layout settings.\nPage Setup"),
    (32776, "Sets Options.\nOptions"),
    (32777, "Inserts a bullet on this line.\nBullets"),
    (32778, "Inserts today's date and/or time.\nDate/Time"),
    (32780, "Formats current or selected paragraph(s)."),
    (32781, "Sets Tabs."),
    (32782, "Black"),
    (32783, "Maroon"),
    (32784, "Green"),
    (32785, "Olive"),
    (32786, "Navy"),
    (32787, "Purple"),
    (32788, "Teal"),
    (32789, "Gray"),
    (32790, "Silver"),
    (32791, "Red"),
    (32792, "Lime"),
    (32793, "Yellow"),
    (32794, "Blue"),
    (32795, "Fuchsia"),
    (32796, "Aqua"),
    (32797, "White"),
    (32798, "Automatic"),
    (32799, "Makes the selection bold (toggle).\nBold"),
    (32800, "Makes the selection italic (toggle).\nItalic"),
    (32801, "Formats the selection with a color.\nColor"),
    (32802, "Formats the selection with a continuous underline (toggle).\nUnderline"),
    (32803, "Left-justifies paragraph.\nAlign Left"),
    (32804, "Center-justifies paragraph.\nCenter"),
    (32805, "Right-justifies paragraph.\nAlign Right"),
    (32807, "Inserts a period.\nPeriod"),
    (32808, "Inserts a space.\nSpace"),
    (32809, "Deletes the previous character.\nBackspace"),
    (32810, "Inserts a new line.\nNew Line"),
    (32812, "Pen.\nPen"),
    (32813, "Edit text.\nEdit Text"),
    (32814, "Inserts a tab.\nTab"),
    (57344, "WordPad"),
    (57345, "For Help, press F1"),
    (57346, "Select an object you want to get Help on."),
    (57600, "Creates a new document.\nNew"),
    (57601, "Opens an existing document.\nOpen"),
    (57602, "Closes the active document.\nClose"),
    (57603, "Saves the active document.\nSave"),
    (57604, "Saves the active document with a new name.\nSave As"),
    (57605, "Changes the printing options.\nPage Setup"),
    (57606, "Changes the printer and printing options.\nPrint Setup"),
    (57607, "Prints the active document.\nPrint"),
    (57608, "Prints the active document.\nPrint"),
    (57609, "Displays full pages.\nPrint Preview"),
    (57610, "Updates the container to show any changes.\nUpdate"),
    (57611, "Saves a copy of the active document with a new name.\nSave Copy"),
    (57612, "Sends the document through electronic mail.\nSend"),
    (57616, "Opens this document."),
    (57617, "Opens this document."),
    (57618, "Opens this document."),
    (57619, "Opens this document."),
    (57632, "Erases the selection.\nErase"),
    (57633, "Erases everything.\nErase All"),
    (57634, "Copies the selection and puts it on the Clipboard.\nCopy"),
    (57635, "Cuts the selection and puts it on the Clipboard.\nCut"),
    (57636, "Finds the specified text.\nFind"),
    (57637, "Inserts Clipboard contents.\nPaste"),
    (57638, "Inserts Clipboard contents and a link to its source.\nPaste Link"),
    (57639, "Inserts Clipboard contents with options.\nPaste Special"),
    (57640, "Repeats the last find.\nFind Next"),
    (57641, "Replaces specific text with different text.\nReplace"),
    (57642, "Selects the entire document.\nSelect All"),
    (57643, "Reverses the last action.\nUndo"),
    (57644, "Carries out the previously undone action.\nRedo"),
    (57653, "Splits the active window into panes.\nSplit"),
    (57664, "Displays program information, version number, and copyright.\nAbout"),
    (57665, "Quits the application; prompts you to save documents.\nExit"),
    (57666, "Lists Help topics.\nHelp Index"),
    (57668, "Displays instructions about how to use help.\nHelp"),
    (57669, "Displays Help for the button, menu, or window you click.\nHelp"),
    (57670, "Displays Help for current task or command.\nHelp"),
    (57680, "Switches to the next window pane.\nNext Pane"),
    (57681, "Switches back to the previous window pane.\nPrevious Pane"),
    (57696, "Selects font for current selection\nFont"),
    (57856, "Inserts new embedded object.\nInsert Object"),
    (57857, "Edits linked objects.\nEdit Links"),
    (57858, "Converts object to different type.\nConvert Object"),
    (57860, "Change selected object's properties.\nProperties"),
    (57872, "Activates embedded or linked object."),
    (57873, "Activates embedded or linked object."),
    (57874, "Activates embedded or linked object."),
    (57875, "Activates embedded or linked object."),
    (59136, "EXT"),
    (59137, "CAP"),
    (59138, "NUM"),
    (59139, "SCRL"),
    (59140, "OVR"),
    (59141, "REC"),
    (59392, "Shows or hides the toolbar.\nToggle ToolBar"),
    (59393, "Shows or hides the status bar.\nToggle StatusBar"),
    (59396, "Shows or hides the format bar.\nToggle Format Bar"),
    (59397, "Shows or hides the ruler.\nToggle Ruler"),
    (61184, "Changes the window size."),
    (61185, "Changes the window position."),
    (61186, "Reduces the window to an icon."),
    (61187, "Enlarges the window to full size."),
    (61188, "Switches to the next document window."),
    (61189, "Switches to the previous document window."),
    (61190, "Closes the active window and prompts to save the documents."),
    (61202, "Restores the window to normal size."),
    (61203, "Activates Task List."),
    (61445, "Closes print preview mode\nCancel Preview."),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS
        .binary_search_by_key(&id, |(k, _)| *k)
        .ok()
        .map(|idx| STRINGS[idx].1)
}

/// Maps authentic `CColorMenu::GetColor` IDs (`ID_COLOR0..=ID_COLOR16`, 32782..=32798)
/// to RGB (`0x00RRGGBB`). `ID_COLOR16` (Automatic) returns `0x000000` (`COLOR_WINDOWTEXT`).
pub const fn color_menu_rgb(cmd_id: u32) -> Option<u32> {
    match cmd_id {
        ID_COLOR0 => Some(0x000000),  // Black
        ID_COLOR1 => Some(0x800000),  // Maroon
        ID_COLOR2 => Some(0x008000),  // Green
        ID_COLOR3 => Some(0x808000),  // Olive
        ID_COLOR4 => Some(0x000080),  // Navy
        ID_COLOR5 => Some(0x800080),  // Purple
        ID_COLOR6 => Some(0x008080),  // Teal
        ID_COLOR7 => Some(0x808080),  // Gray
        ID_COLOR8 => Some(0xC0C0C0),  // Silver
        ID_COLOR9 => Some(0xFF0000),  // Red
        ID_COLOR10 => Some(0x00FF00), // Lime
        ID_COLOR11 => Some(0xFFFF00), // Yellow
        ID_COLOR12 => Some(0x0000FF), // Blue
        ID_COLOR13 => Some(0xFF00FF), // Fuchsia
        ID_COLOR14 => Some(0x00FFFF), // Aqua
        ID_COLOR15 => Some(0xFFFFFF), // White
        ID_COLOR16 => Some(0x000000), // Automatic (COLOR_WINDOWTEXT)
        _ => None,
    }
}

/// Document format constants matching `CWordPadApp::OnFileNew` and `CWordPadDoc::OnViewOptions`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WordPadDocType {
    Word6 = 4,
    Rtf = 5,
    Text = 6,
    UnicodeText = 8,
    Write = 10,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParaAlignment {
    Left,
    Center,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeasurementUnit {
    Inches,
    Centimeters,
    Points,
    Picas,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WordWrapMode {
    NoWrap,
    WrapToWindow,
    WrapToRuler,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CharFormatState {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub color_rgb: u32,
    pub font_name: String,
    pub font_size_pt: u16,
}

impl Default for CharFormatState {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            color_rgb: 0x000000,
            font_name: "Times New Roman".to_string(),
            font_size_pt: 10,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParaFormatState {
    pub alignment: ParaAlignment,
    pub bullet: bool,
    pub left_indent_twips: i32,
    pub right_indent_twips: i32,
    pub first_line_indent_twips: i32,
    pub tab_stops_twips: Vec<i32>,
}

impl Default for ParaFormatState {
    fn default() -> Self {
        Self {
            alignment: ParaAlignment::Left,
            bullet: false,
            left_indent_twips: 0,
            right_indent_twips: 0,
            first_line_indent_twips: 0,
            tab_stops_twips: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageMarginsState {
    pub top: String,
    pub bottom: String,
    pub left: String,
    pub right: String,
}

impl Default for PageMarginsState {
    fn default() -> Self {
        Self {
            top: "1\"".to_string(),
            bottom: "1\"".to_string(),
            left: "1.25\"".to_string(),
            right: "1.25\"".to_string(),
        }
    }
}

/// Authentic Windows XP WordPad `CFormatBar` font point size dropdown list.
pub const FORMAT_BAR_FONT_SIZES: &[u16] = &[
    8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72,
];

/// Standard Windows XP WordPad `CFormatBar` font family dropdown list.
pub const FORMAT_BAR_FONTS: &[&str] = &[
    "Times New Roman",
    "Arial",
    "Courier New",
    "Tahoma",
    "Verdana",
    "Georgia",
    "Comic Sans MS",
    "Trebuchet MS",
];

/// Character formatting span covering byte range `[start..end)` of `richedit_hwnd.text`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormatRun {
    pub start: usize,
    pub end: usize,
    pub format: CharFormatState,
}

/// Interactive control on the WordPad Formatting toolbar (`CFormatBar`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FormatBarButton {
    FontCombo,
    SizeCombo,
    Bold,
    Italic,
    Underline,
    Color,
    AlignLeft,
    AlignCenter,
    AlignRight,
    Bullets,
}

/// Interactive button on the WordPad Standard toolbar (`CToolBar`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StandardToolbarButton {
    New,
    Open,
    Save,
    Print,
    PrintPreview,
    Find,
    Cut,
    Copy,
    Paste,
    Undo,
    DateTime,
}

/// Pluggable host hook for WordPad File Open / Save / Save As operations (RTF, TXT, Unicode TXT).
pub trait WordPadFileHook: Send + Sync {
    fn on_open(&self, filename: &str) -> Result<Vec<u8>, String>;
    fn on_save(
        &self,
        filename: &str,
        doc_type: WordPadDocType,
        data: &[u8],
    ) -> Result<(), String>;
}

/// Thread-safe in-memory implementation of [`WordPadFileHook`] for testing and virtual filesystems.
#[derive(Default)]
pub struct MemoryFileHook {
    files: Mutex<BTreeMap<String, Vec<u8>>>,
}

impl MemoryFileHook {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&self, filename: impl Into<String>, data: impl Into<Vec<u8>>) {
        if let Ok(mut map) = self.files.lock() {
            map.insert(filename.into(), data.into());
        }
    }

    pub fn get(&self, filename: &str) -> Option<Vec<u8>> {
        self.files.lock().ok().and_then(|map| map.get(filename).cloned())
    }

    pub fn contains(&self, filename: &str) -> bool {
        self.files
            .lock()
            .ok()
            .map(|map| map.contains_key(filename))
            .unwrap_or(false)
    }

    pub fn len(&self) -> usize {
        self.files.lock().ok().map(|map| map.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl WordPadFileHook for MemoryFileHook {
    fn on_open(&self, filename: &str) -> Result<Vec<u8>, String> {
        let map = self
            .files
            .lock()
            .map_err(|_| "file hook lock poisoned".to_string())?;
        map.get(filename)
            .cloned()
            .ok_or_else(|| format!("file not found: {}", filename))
    }

    fn on_save(
        &self,
        filename: &str,
        _doc_type: WordPadDocType,
        data: &[u8],
    ) -> Result<(), String> {
        let mut map = self
            .files
            .lock()
            .map_err(|_| "file hook lock poisoned".to_string())?;
        map.insert(filename.to_string(), data.to_vec());
        Ok(())
    }
}

#[derive(Clone)]
struct FileHookSlot(Arc<dyn WordPadFileHook>);

impl fmt::Debug for FileHookSlot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("FileHookSlot(<WordPadFileHook>)")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct UndoSnapshot {
    text: String,
    sel_start: usize,
    sel_end: usize,
    format_runs: Vec<FormatRun>,
    char_format: CharFormatState,
    para_format: ParaFormatState,
}

/// Live reassembled Windows XP WordPad instance (`CWordPadApp` + `CMainFrame` + `CWordPadDoc` +
/// `CWordPadView` / `CRichEdit2View`).
#[derive(Clone, Debug)]
pub struct WinXpWordPadRecomp {
    pub root_hwnd: u32,
    pub toolbar_hwnd: RecompHwnd,
    pub formatbar_hwnd: RecompHwnd,
    pub statusbar_hwnd: RecompHwnd,
    pub rulerbar_hwnd: RecompHwnd,
    pub richedit_hwnd: RecompHwnd,
    pub title: String,
    pub filename: String,
    pub doc_type: WordPadDocType,
    pub sel_start: usize,
    pub sel_end: usize,
    pub modified: bool,
    pub clipboard: String,
    pub search_query: String,
    pub replace_text: String,
    pub match_case: bool,
    pub char_format: CharFormatState,
    pub para_format: ParaFormatState,
    pub page_margins: PageMarginsState,
    pub measurement_unit: MeasurementUnit,
    pub word_wrap: WordWrapMode,
    pub auto_word_selection: bool,
    pub save_default_format: bool,
    pub always_convert_rtf: bool,
    pub toolbar_visible: bool,
    pub formatbar_visible: bool,
    pub ruler_visible: bool,
    pub statusbar_visible: bool,
    pub print_preview: bool,
    pub pen_mode: bool,
    pub selected_date_time: String,
    pub last_command: Option<u32>,
    pub last_saved_text: Option<String>,
    pub exit_requested: bool,
    pub format_runs: Vec<FormatRun>,
    pub color_popup_open: bool,
    pub font_popup_open: bool,
    pub size_popup_open: bool,
    pub last_saved_bytes: Option<Vec<u8>>,
    pub last_io_error: Option<String>,
    pub print_count: u32,
    pub invalidate_count: u32,
    pub pending_open_path: Option<String>,
    file_hook: Option<FileHookSlot>,
    viewport_w: i32,
    viewport_h: i32,
    undo_snapshot: Option<UndoSnapshot>,
    active_dialog: Option<RecompDialogTree>,
    next_dialog_hwnd: u32,
}

impl Default for WinXpWordPadRecomp {
    fn default() -> Self {
        Self::new(0x0003_0000, 640, 480)
    }
}

fn clamp_char_boundary(s: &str, idx: usize) -> usize {
    let mut pos = idx.min(s.len());
    while pos > 0 && !s.is_char_boundary(pos) {
        pos -= 1;
    }
    pos
}

fn status_prompt_first_line(id: u32) -> Option<&'static str> {
    load_string(id).map(|s| s.split('\n').next().unwrap_or(s))
}

fn rgb_to_rgba(rgb: u32) -> [u8; 4] {
    [
        ((rgb >> 16) & 0xFF) as u8,
        ((rgb >> 8) & 0xFF) as u8,
        (rgb & 0xFF) as u8,
        0xFF,
    ]
}

fn fill_px_rect(buf: &mut [u8], stride_w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(stride_w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * stride_w;
        for x in x0..x1 {
            let idx = (row + x) * 4;
            if idx + 4 <= buf.len() {
                buf[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
    }
}

fn draw_rect_border(buf: &mut [u8], stride_w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_px_rect(buf, stride_w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, rgba);
    fill_px_rect(
        buf,
        stride_w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        rgba,
    );
    fill_px_rect(buf, stride_w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, rgba);
    fill_px_rect(
        buf,
        stride_w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        rgba,
    );
}

fn draw_bevel_rect(buf: &mut [u8], stride_w: usize, h: usize, r: PxRect, raised: bool) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    let tl = if raised {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else {
        [0x80, 0x80, 0x80, 0xFF]
    };
    let br = if raised {
        [0x80, 0x80, 0x80, 0xFF]
    } else {
        [0xFF, 0xFF, 0xFF, 0xFF]
    };
    fill_px_rect(buf, stride_w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, tl);
    fill_px_rect(buf, stride_w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, tl);
    fill_px_rect(
        buf,
        stride_w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        br,
    );
    fill_px_rect(
        buf,
        stride_w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        br,
    );
}

fn doc_type_from_filename(filename: &str) -> WordPadDocType {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".rtf") {
        WordPadDocType::Rtf
    } else if lower.ends_with(".doc") {
        WordPadDocType::Word6
    } else if lower.ends_with(".wri") {
        WordPadDocType::Write
    } else if lower.ends_with(".txt") {
        WordPadDocType::Text
    } else {
        WordPadDocType::Rtf
    }
}

fn is_mono_font(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("courier") || lower.contains("consolas") || lower.contains("fixed")
}

fn rtf_escape_text(out: &mut String, text: &str) {
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\r' => {}
            '\n' => out.push_str("\\par\n"),
            '\t' => out.push_str("\\tab "),
            c if (c as u32) < 0x80 => out.push(c),
            c => {
                let code = c as u32;
                if code <= 0xFFFF {
                    let signed = code as i16;
                    out.push_str(&format!("\\u{}?", signed));
                } else {
                    out.push('?');
                }
            }
        }
    }
}

impl WinXpWordPadRecomp {
    /// Instantiates the main WordPad frame and its child controls in authentic
    /// `CMainFrame::OnCreate` order: ToolBar, FormatBar, StatusBar, RulerBar, RichEdit view.
    pub fn new(root_hwnd: u32, width: i32, height: i32) -> Self {
        let toolbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 1,
            control_id: ID_VIEW_TOOLBAR,
            class_name: "ToolbarWindow32",
            text: String::new(),
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: 0,
                w: width,
                h: 26,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let formatbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 2,
            control_id: ID_VIEW_FORMATBAR,
            class_name: "ToolbarWindow32",
            text: String::new(),
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: 26,
                w: width,
                h: 26,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let statusbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 3,
            control_id: ID_VIEW_STATUS_BAR,
            class_name: "msctls_statusbar32",
            text: "For Help, press F1".to_string(),
            style: WS_CHILD | WS_VISIBLE | SBARS_SIZEGRIP,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: (height - 20).max(0),
                w: width,
                h: 20,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let rulerbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 4,
            control_id: ID_VIEW_RULER,
            class_name: "WordPadRuler",
            text: String::new(),
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: 52,
                w: width,
                h: 22,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let richedit_hwnd = RecompHwnd {
            hwnd: root_hwnd + 5,
            control_id: AFX_IDW_PANE_FIRST,
            class_name: "RICHEDIT50W",
            text: String::new(),
            style: WS_CHILD
                | WS_VISIBLE
                | WS_VSCROLL
                | WS_HSCROLL
                | ES_MULTILINE
                | ES_AUTOVSCROLL
                | ES_AUTOHSCROLL
                | ES_NOHIDESEL,
            ex_style: 0x0000_0200,
            rect: PxRect {
                x: 0,
                y: 74,
                w: width,
                h: (height - 94).max(0),
            },
            visible: true,
            enabled: true,
            checked: false,
        };

        Self {
            root_hwnd,
            toolbar_hwnd,
            formatbar_hwnd,
            statusbar_hwnd,
            rulerbar_hwnd,
            richedit_hwnd,
            title: "Document - WordPad".to_string(),
            filename: "Document".to_string(),
            doc_type: WordPadDocType::Rtf,
            sel_start: 0,
            sel_end: 0,
            modified: false,
            clipboard: String::new(),
            search_query: String::new(),
            replace_text: String::new(),
            match_case: false,
            char_format: CharFormatState::default(),
            para_format: ParaFormatState::default(),
            page_margins: PageMarginsState::default(),
            measurement_unit: MeasurementUnit::Inches,
            word_wrap: WordWrapMode::WrapToWindow,
            auto_word_selection: true,
            save_default_format: false,
            always_convert_rtf: false,
            toolbar_visible: true,
            formatbar_visible: true,
            ruler_visible: true,
            statusbar_visible: true,
            print_preview: false,
            pen_mode: false,
            selected_date_time: "12/14/2026".to_string(),
            last_command: None,
            last_saved_text: None,
            exit_requested: false,
            format_runs: Vec::new(),
            color_popup_open: false,
            font_popup_open: false,
            size_popup_open: false,
            last_saved_bytes: None,
            last_io_error: None,
            print_count: 0,
            invalidate_count: 0,
            pending_open_path: None,
            file_hook: None,
            viewport_w: width,
            viewport_h: height,
            undo_snapshot: None,
            active_dialog: None,
            next_dialog_hwnd: root_hwnd + 0x100,
        }
    }

    pub fn text(&self) -> &str {
        &self.richedit_hwnd.text
    }

    pub fn open_document(&mut self, filename: impl Into<String>, text: impl Into<String>) {
        self.filename = filename.into();
        let body = text.into();
        self.doc_type = doc_type_from_filename(&self.filename);
        self.richedit_hwnd.text = body;
        self.sel_start = 0;
        self.sel_end = 0;
        self.modified = false;
        self.undo_snapshot = None;
        self.last_io_error = None;
        self.color_popup_open = false;
        self.font_popup_open = false;
        self.size_popup_open = false;
        self.format_runs.clear();
        if !self.richedit_hwnd.text.is_empty() {
            self.format_runs.push(FormatRun {
                start: 0,
                end: self.richedit_hwnd.text.len(),
                format: self.char_format.clone(),
            });
        }
        self.title = format!("{} - WordPad", self.filename);
    }

    pub fn set_selection(&mut self, start: usize, end: usize) {
        let s = clamp_char_boundary(&self.richedit_hwnd.text, start);
        let e = clamp_char_boundary(&self.richedit_hwnd.text, end);
        self.sel_start = s.min(e);
        self.sel_end = s.max(e);
    }

    /// Resizes the WordPad frame and recalculates all child bar and RichEdit rects.
    pub fn resize(&mut self, width: i32, height: i32) {
        self.viewport_w = width.max(1);
        self.viewport_h = height.max(1);
        self.relayout_bars();
    }

    /// Returns the active character format at `byte_offset`, falling back to `self.char_format`.
    pub fn format_at(&self, byte_offset: usize) -> CharFormatState {
        for run in &self.format_runs {
            if byte_offset >= run.start && byte_offset < run.end {
                return run.format.clone();
            }
        }
        self.char_format.clone()
    }

    /// Updates font family on the active format and any selected text range.
    pub fn set_font_name(&mut self, name: impl Into<String>) {
        let font = name.into();
        self.push_undo();
        self.apply_format_to_selection(|cf| cf.font_name = font.clone());
        self.font_popup_open = false;
        self.statusbar_hwnd.text = format!("Font: {}", self.char_format.font_name);
    }

    /// Updates font size in points (clamped to authentic XP WordPad range 1..=1638)
    /// on the active format and any selected text range.
    pub fn set_font_size(&mut self, size_pt: u16) {
        let clamped = size_pt.clamp(1, 1638);
        self.push_undo();
        self.apply_format_to_selection(|cf| cf.font_size_pt = clamped);
        self.size_popup_open = false;
        self.statusbar_hwnd.text = format!("Font Size: {} pt", clamped);
    }

    /// Updates text color (`0x00RRGGBB`) on the active format and any selected text range.
    pub fn set_char_color(&mut self, color_rgb: u32) {
        let rgb = color_rgb & 0x00FF_FFFF;
        self.push_undo();
        self.apply_format_to_selection(|cf| cf.color_rgb = rgb);
        self.color_popup_open = false;
    }

    /// Inserts `text` at the current caret/selection using the active `char_format`.
    pub fn insert_text(&mut self, text: &str) {
        self.replace_selection(text);
    }

    /// Handles a single typed character (printable char, newline, tab, or backspace).
    pub fn char_input(&mut self, ch: char) -> bool {
        match ch {
            '\u{0008}' => self.wm_command(ID_PEN_BACKSPACE),
            '\r' | '\n' => {
                self.replace_selection("\r\n");
                true
            }
            '\t' => {
                self.replace_selection("\t");
                true
            }
            c if !c.is_control() => {
                let mut buf = [0u8; 4];
                self.replace_selection(c.encode_utf8(&mut buf));
                true
            }
            _ => false,
        }
    }

    /// Handles a Win32 `WM_KEYDOWN` event, translating `ACCEL_MAIN` shortcuts first.
    pub fn key_down(&mut self, vk: u16, ctrl: bool, shift: bool, alt: bool) -> bool {
        let mut virt: u16 = 0x0001; // FVIRTKEY
        if shift {
            virt |= 0x0004;
        }
        if ctrl {
            virt |= 0x0008;
        }
        if alt {
            virt |= 0x0010;
        }
        // ACCEL_128 uses FNOINVERT (0x0002) on most entries; test with and without it.
        if let Some(cmd) = self
            .translate_accelerator(virt | 0x0002, vk)
            .or_else(|| self.translate_accelerator(virt, vk))
        {
            return self.wm_command(cmd as u32);
        }
        match vk {
            0x08 => self.wm_command(ID_PEN_BACKSPACE), // VK_BACK
            0x2E => {
                // VK_DELETE
                if self.sel_start < self.sel_end {
                    self.replace_selection("");
                } else if self.sel_end < self.richedit_hwnd.text.len() {
                    let next = self.richedit_hwnd.text[self.sel_end..]
                        .chars()
                        .next()
                        .map(|c| self.sel_end + c.len_utf8())
                        .unwrap_or(self.sel_end);
                    self.sel_end = next;
                    self.replace_selection("");
                }
                true
            }
            0x25 => {
                // VK_LEFT
                if self.sel_start > 0 {
                    let prev = self.richedit_hwnd.text[..self.sel_start]
                        .char_indices()
                        .last()
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    self.sel_start = prev;
                    if !shift {
                        self.sel_end = prev;
                    }
                } else if !shift {
                    self.sel_end = self.sel_start;
                }
                true
            }
            0x27 => {
                // VK_RIGHT
                let len = self.richedit_hwnd.text.len();
                if self.sel_end < len {
                    let next = self.richedit_hwnd.text[self.sel_end..]
                        .chars()
                        .next()
                        .map(|c| self.sel_end + c.len_utf8())
                        .unwrap_or(len);
                    self.sel_end = next;
                    if !shift {
                        self.sel_start = next;
                    }
                } else if !shift {
                    self.sel_start = self.sel_end;
                }
                true
            }
            0x24 => {
                // VK_HOME
                self.sel_start = 0;
                if !shift {
                    self.sel_end = 0;
                }
                true
            }
            0x23 => {
                // VK_END
                let len = self.richedit_hwnd.text.len();
                self.sel_end = len;
                if !shift {
                    self.sel_start = len;
                }
                true
            }
            0x1B => {
                // VK_ESCAPE
                if self.active_dialog.is_some() {
                    self.active_dialog = None;
                    return true;
                }
                if self.color_popup_open || self.font_popup_open || self.size_popup_open {
                    self.color_popup_open = false;
                    self.font_popup_open = false;
                    self.size_popup_open = false;
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    /// Installs a host file hook for Open/Save RTF and TXT operations.
    pub fn set_file_hook(&mut self, hook: Arc<dyn WordPadFileHook>) {
        self.file_hook = Some(FileHookSlot(hook));
    }

    /// Removes any installed file hook.
    pub fn clear_file_hook(&mut self) {
        self.file_hook = None;
    }

    /// Serializes the current document to RTF 1.x preserving fonts, colors, bold, italic,
    /// underline, font sizes, paragraph alignment, indents, tab stops, and bullets.
    pub fn export_rtf(&self) -> String {
        let mut fonts: Vec<String> = Vec::new();
        let mut colors: Vec<u32> = Vec::new();
        let runs = self.effective_runs();
        {
            let mut add_font = |name: &str| {
                if !fonts.iter().any(|f| f == name) {
                    fonts.push(name.to_string());
                }
            };
            let mut add_color = |rgb: u32| {
                let masked = rgb & 0x00FF_FFFF;
                if !colors.contains(&masked) {
                    colors.push(masked);
                }
            };
            add_font(&self.char_format.font_name);
            add_color(self.char_format.color_rgb);
            for run in &runs {
                add_font(&run.format.font_name);
                add_color(run.format.color_rgb);
            }
        }

        let font_index = |name: &str| -> usize {
            fonts.iter().position(|f| f == name).unwrap_or(0)
        };
        let color_index = |rgb: u32| -> usize {
            let masked = rgb & 0x00FF_FFFF;
            colors.iter().position(|&c| c == masked).map_or(1, |p| p + 1)
        };

        let mut out = String::from("{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl");
        for (i, f) in fonts.iter().enumerate() {
            let family = if is_mono_font(f) { "fmodern" } else { "froman" };
            out.push_str(&format!("{{\\f{}\\{} {};}}", i, family, f));
        }
        out.push_str("}{\\colortbl ;");
        for &c in &colors {
            let r = (c >> 16) & 0xFF;
            let g = (c >> 8) & 0xFF;
            let b = c & 0xFF;
            out.push_str(&format!("\\red{}\\green{}\\blue{};", r, g, b));
        }
        out.push_str("}\\viewkind4\\uc1\\pard");

        match self.para_format.alignment {
            ParaAlignment::Left => out.push_str("\\ql"),
            ParaAlignment::Center => out.push_str("\\qc"),
            ParaAlignment::Right => out.push_str("\\qr"),
        }
        if self.para_format.left_indent_twips != 0 {
            out.push_str(&format!("\\li{}", self.para_format.left_indent_twips));
        }
        if self.para_format.right_indent_twips != 0 {
            out.push_str(&format!("\\ri{}", self.para_format.right_indent_twips));
        }
        if self.para_format.first_line_indent_twips != 0 {
            out.push_str(&format!("\\fi{}", self.para_format.first_line_indent_twips));
        }
        for &tx in &self.para_format.tab_stops_twips {
            out.push_str(&format!("\\tx{}", tx));
        }
        if self.para_format.bullet {
            out.push_str("{\\*\\pn\\pnlvlblt\\pnf0{\\pntxtb\\'B7}}");
        }

        let text = &self.richedit_hwnd.text;
        if runs.is_empty() {
            let f_idx = font_index(&self.char_format.font_name);
            let c_idx = color_index(self.char_format.color_rgb);
            out.push_str(&format!(
                "\\f{}\\fs{}\\cf{}",
                f_idx,
                self.char_format.font_size_pt * 2,
                c_idx
            ));
            if self.char_format.bold {
                out.push_str("\\b");
            }
            if self.char_format.italic {
                out.push_str("\\i");
            }
            if self.char_format.underline {
                out.push_str("\\ul");
            }
            out.push(' ');
        } else {
            for run in runs {
                let start = clamp_char_boundary(text, run.start);
                let end = clamp_char_boundary(text, run.end);
                if start >= end {
                    continue;
                }
                let f_idx = font_index(&run.format.font_name);
                let c_idx = color_index(run.format.color_rgb);
                out.push('{');
                out.push_str(&format!(
                    "\\f{}\\fs{}\\cf{}",
                    f_idx,
                    run.format.font_size_pt * 2,
                    c_idx
                ));
                if run.format.bold {
                    out.push_str("\\b");
                }
                if run.format.italic {
                    out.push_str("\\i");
                }
                if run.format.underline {
                    out.push_str("\\ul");
                }
                out.push(' ');
                rtf_escape_text(&mut out, &text[start..end]);
                out.push('}');
            }
        }
        out.push('}');
        out
    }

    /// Parses an RTF 1.x string into the live WordPad document, restoring text, per-run
    /// character formatting, and paragraph formatting.
    pub fn import_rtf(&mut self, filename: impl Into<String>, rtf: &str) -> Result<(), String> {
        let trimmed = rtf.trim_start();
        if !trimmed.starts_with("{\\rtf") {
            return Err("invalid RTF header: expected {\\rtf".to_string());
        }

        #[derive(Clone)]
        struct RtfState {
            fmt: CharFormatState,
            skip: bool,
            in_fonttbl: bool,
            in_colortbl: bool,
            cur_font_idx: Option<usize>,
            cur_font_name: String,
        }

        let mut font_table: BTreeMap<usize, String> = BTreeMap::new();
        let mut color_table: Vec<u32> = Vec::new();
        let mut cur_r: u32 = 0;
        let mut cur_g: u32 = 0;
        let mut cur_b: u32 = 0;
        let mut color_has_value = false;

        let mut para = ParaFormatState::default();
        let mut out_text = String::new();
        let mut out_runs: Vec<FormatRun> = Vec::new();

        let mut stack: Vec<RtfState> = Vec::new();
        let mut state = RtfState {
            fmt: CharFormatState::default(),
            skip: false,
            in_fonttbl: false,
            in_colortbl: false,
            cur_font_idx: None,
            cur_font_name: String::new(),
        };

        let bytes = trimmed.as_bytes();
        let mut i = 0usize;
        let mut uc_skip: usize = 1;

        while i < bytes.len() {
            let b = bytes[i];
            match b {
                b'{' => {
                    stack.push(state.clone());
                    i += 1;
                }
                b'}' => {
                    if state.in_fonttbl {
                        if let Some(idx) = state.cur_font_idx {
                            let clean = state.cur_font_name.trim().trim_end_matches(';').trim();
                            if !clean.is_empty() {
                                font_table.insert(idx, clean.to_string());
                            }
                        }
                    }
                    if let Some(prev) = stack.pop() {
                        state = prev;
                    }
                    i += 1;
                }
                b'\\' => {
                    i += 1;
                    if i >= bytes.len() {
                        break;
                    }
                    let c = bytes[i];
                    match c {
                        b'\\' | b'{' | b'}' => {
                            if !state.skip && !state.in_fonttbl && !state.in_colortbl {
                                push_rtf_char(&mut out_text, &mut out_runs, c as char, &state.fmt);
                            }
                            i += 1;
                        }
                        b'*' => {
                            // Check if this is the bullet destination `{\*\pn\pnlvlblt...}`
                            let rest = &trimmed[i..];
                            if rest.starts_with("*\\pn\\pnlvlblt") {
                                para.bullet = true;
                            }
                            state.skip = true;
                            i += 1;
                        }
                        b'\'' => {
                            if i + 2 < bytes.len() {
                                let hex = &trimmed[i + 1..i + 3];
                                if let Ok(val) = u8::from_str_radix(hex, 16) {
                                    if !state.skip && !state.in_fonttbl && !state.in_colortbl {
                                        push_rtf_char(
                                            &mut out_text,
                                            &mut out_runs,
                                            val as char,
                                            &state.fmt,
                                        );
                                    }
                                }
                                i += 3;
                            } else {
                                i += 1;
                            }
                        }
                        b'~' => {
                            if !state.skip && !state.in_fonttbl && !state.in_colortbl {
                                push_rtf_char(&mut out_text, &mut out_runs, ' ', &state.fmt);
                            }
                            i += 1;
                        }
                        b'\r' | b'\n' => {
                            if !state.skip && !state.in_fonttbl && !state.in_colortbl {
                                push_rtf_char(&mut out_text, &mut out_runs, '\n', &state.fmt);
                            }
                            i += 1;
                        }
                        b'a'..=b'z' | b'A'..=b'Z' => {
                            let w_start = i;
                            while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                                i += 1;
                            }
                            let word = &trimmed[w_start..i];
                            let mut neg = false;
                            if i < bytes.len() && bytes[i] == b'-' {
                                neg = true;
                                i += 1;
                            }
                            let n_start = i;
                            while i < bytes.len() && bytes[i].is_ascii_digit() {
                                i += 1;
                            }
                            let param: Option<i32> = if i > n_start {
                                trimmed[n_start..i]
                                    .parse::<i32>()
                                    .ok()
                                    .map(|v| if neg { -v } else { v })
                            } else {
                                None
                            };
                            if i < bytes.len() && bytes[i] == b' ' {
                                i += 1;
                            }

                            match word {
                                "fonttbl" => state.in_fonttbl = true,
                                "colortbl" => {
                                    state.in_colortbl = true;
                                    cur_r = 0;
                                    cur_g = 0;
                                    cur_b = 0;
                                    color_has_value = false;
                                }
                                "info" | "stylesheet" | "header" | "footer" | "pict" => {
                                    state.skip = true;
                                }
                                "red" if state.in_colortbl => {
                                    cur_r = param.unwrap_or(0).clamp(0, 255) as u32;
                                    color_has_value = true;
                                }
                                "green" if state.in_colortbl => {
                                    cur_g = param.unwrap_or(0).clamp(0, 255) as u32;
                                    color_has_value = true;
                                }
                                "blue" if state.in_colortbl => {
                                    cur_b = param.unwrap_or(0).clamp(0, 255) as u32;
                                    color_has_value = true;
                                }
                                "f" => {
                                    let idx = param.unwrap_or(0).max(0) as usize;
                                    if state.in_fonttbl {
                                        state.cur_font_idx = Some(idx);
                                        state.cur_font_name.clear();
                                    } else if let Some(name) = font_table.get(&idx) {
                                        state.fmt.font_name = name.clone();
                                    }
                                }
                                "b" if !state.skip => {
                                    state.fmt.bold = param.unwrap_or(1) != 0;
                                }
                                "i" if !state.skip => {
                                    state.fmt.italic = param.unwrap_or(1) != 0;
                                }
                                "ul" if !state.skip => {
                                    state.fmt.underline = param.unwrap_or(1) != 0;
                                }
                                "ulnone" if !state.skip => {
                                    state.fmt.underline = false;
                                }
                                "fs" if !state.skip => {
                                    let half_pts = param.unwrap_or(20).clamp(2, 3276) as u16;
                                    state.fmt.font_size_pt = (half_pts / 2).max(1);
                                }
                                "cf" if !state.skip => {
                                    let idx = param.unwrap_or(0).max(0) as usize;
                                    if idx == 0 {
                                        state.fmt.color_rgb = 0x000000;
                                    } else if let Some(&rgb) = color_table.get(idx) {
                                        state.fmt.color_rgb = rgb;
                                    } else if let Some(&rgb) = color_table.get(idx.saturating_sub(1))
                                    {
                                        state.fmt.color_rgb = rgb;
                                    }
                                }
                                "ql" if !state.skip => para.alignment = ParaAlignment::Left,
                                "qc" if !state.skip => para.alignment = ParaAlignment::Center,
                                "qr" if !state.skip => para.alignment = ParaAlignment::Right,
                                "li" if !state.skip => para.left_indent_twips = param.unwrap_or(0),
                                "ri" if !state.skip => para.right_indent_twips = param.unwrap_or(0),
                                "fi" if !state.skip => {
                                    para.first_line_indent_twips = param.unwrap_or(0);
                                }
                                "tx" if !state.skip => {
                                    let tx = param.unwrap_or(0);
                                    if (0..=MAX_TAB_TWIPS).contains(&tx)
                                        && !para.tab_stops_twips.contains(&tx)
                                    {
                                        para.tab_stops_twips.push(tx);
                                        para.tab_stops_twips.sort_unstable();
                                    }
                                }
                                "par" | "line" if !state.skip && !state.in_fonttbl => {
                                    push_rtf_char(&mut out_text, &mut out_runs, '\n', &state.fmt);
                                }
                                "tab" if !state.skip && !state.in_fonttbl => {
                                    push_rtf_char(&mut out_text, &mut out_runs, '\t', &state.fmt);
                                }
                                "uc" => {
                                    uc_skip = param.unwrap_or(1).max(0) as usize;
                                }
                                "u" if !state.skip && !state.in_fonttbl => {
                                    if let Some(code) = param {
                                        let u = if code < 0 {
                                            (code + 65536) as u32
                                        } else {
                                            code as u32
                                        };
                                        if let Some(ch) = char::from_u32(u) {
                                            push_rtf_char(
                                                &mut out_text,
                                                &mut out_runs,
                                                ch,
                                                &state.fmt,
                                            );
                                        }
                                        // Skip fallback ANSI characters
                                        let mut skipped = 0;
                                        while skipped < uc_skip
                                            && i < bytes.len()
                                            && bytes[i] != b'{'
                                            && bytes[i] != b'}'
                                            && bytes[i] != b'\\'
                                        {
                                            i += 1;
                                            skipped += 1;
                                        }
                                    }
                                }
                                "plain" if !state.skip => {
                                    state.fmt.bold = false;
                                    state.fmt.italic = false;
                                    state.fmt.underline = false;
                                    state.fmt.color_rgb = 0x000000;
                                    state.fmt.font_size_pt = 10;
                                }
                                _ => {}
                            }
                        }
                        _ => {
                            i += 1;
                        }
                    }
                }
                b'\r' | b'\n' => {
                    i += 1;
                }
                _ => {
                    let ch = trimmed[i..].chars().next().unwrap();
                    let ch_len = ch.len_utf8();
                    if state.in_colortbl {
                        if ch == ';' {
                            if color_has_value {
                                color_table.push((cur_r << 16) | (cur_g << 8) | cur_b);
                            } else {
                                // Leading `;` in colortbl reserves index 0 (auto/default color)
                                color_table.push(0x000000);
                            }
                            cur_r = 0;
                            cur_g = 0;
                            cur_b = 0;
                            color_has_value = false;
                        }
                    } else if state.in_fonttbl {
                        if ch == ';' {
                            if let Some(idx) = state.cur_font_idx {
                                let clean = state.cur_font_name.trim();
                                if !clean.is_empty() {
                                    font_table.insert(idx, clean.to_string());
                                }
                            }
                            state.cur_font_name.clear();
                        } else {
                            state.cur_font_name.push(ch);
                        }
                    } else if !state.skip {
                        push_rtf_char(&mut out_text, &mut out_runs, ch, &state.fmt);
                    }
                    i += ch_len;
                }
            }
        }

        self.filename = filename.into();
        self.doc_type = WordPadDocType::Rtf;
        self.richedit_hwnd.text = out_text;
        self.format_runs = out_runs;
        if let Some(first) = self.format_runs.first() {
            self.char_format = first.format.clone();
        } else {
            self.char_format = state.fmt;
        }
        self.para_format = para;
        self.sel_start = 0;
        self.sel_end = 0;
        self.modified = false;
        self.undo_snapshot = None;
        self.last_io_error = None;
        self.color_popup_open = false;
        self.font_popup_open = false;
        self.size_popup_open = false;
        self.title = format!("{} - WordPad", self.filename);
        self.statusbar_hwnd.text = format!("Opened {}", self.filename);
        Ok(())
    }

    /// Exports the document as plain text.
    pub fn export_txt(&self) -> String {
        self.richedit_hwnd.text.clone()
    }

    /// Loads plain text into the document with `WordPadDocType::Text`.
    pub fn import_txt(&mut self, filename: impl Into<String>, text: &str) {
        self.open_document(filename, text);
        self.doc_type = WordPadDocType::Text;
        self.statusbar_hwnd.text = format!("Opened {}", self.filename);
    }

    /// Serializes the document according to `self.doc_type` (RTF 1.x, UTF-16LE Unicode TXT, or TXT).
    pub fn save_bytes(&self) -> Vec<u8> {
        match self.doc_type {
            WordPadDocType::Rtf => self.export_rtf().into_bytes(),
            WordPadDocType::UnicodeText => {
                let mut out = Vec::with_capacity(2 + self.richedit_hwnd.text.len() * 2);
                out.extend_from_slice(&[0xFF, 0xFE]); // UTF-16LE BOM
                for unit in self.richedit_hwnd.text.encode_utf16() {
                    out.extend_from_slice(&unit.to_le_bytes());
                }
                out
            }
            WordPadDocType::Text | WordPadDocType::Word6 | WordPadDocType::Write => {
                self.export_txt().into_bytes()
            }
        }
    }

    /// Auto-detects RTF 1.x, UTF-16LE Unicode TXT, or plain UTF-8 TXT from raw bytes and loads it.
    pub fn open_bytes(
        &mut self,
        filename: impl Into<String>,
        data: &[u8],
    ) -> Result<WordPadDocType, String> {
        let fname = filename.into();
        if data.starts_with(b"{\\rtf") {
            let s = String::from_utf8_lossy(data).into_owned();
            self.import_rtf(fname, &s)?;
            return Ok(WordPadDocType::Rtf);
        }
        if data.len() >= 2 && data[0] == 0xFF && data[1] == 0xFE {
            let mut units = Vec::with_capacity((data.len() - 2) / 2);
            for chunk in data[2..].chunks_exact(2) {
                units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
            }
            let text = String::from_utf16_lossy(&units);
            self.open_document(fname, text);
            self.doc_type = WordPadDocType::UnicodeText;
            self.statusbar_hwnd.text = format!("Opened {}", self.filename);
            return Ok(WordPadDocType::UnicodeText);
        }
        let slice = if data.starts_with(&[0xEF, 0xBB, 0xBF]) {
            &data[3..]
        } else {
            data
        };
        let text = String::from_utf8_lossy(slice).into_owned();
        if text.trim_start().starts_with("{\\rtf") {
            self.import_rtf(fname, &text)?;
            return Ok(WordPadDocType::Rtf);
        }
        self.import_txt(fname, &text);
        Ok(WordPadDocType::Text)
    }

    /// Opens `filename` through the installed [`WordPadFileHook`].
    pub fn open_via_hook(&mut self, filename: &str) -> Result<WordPadDocType, String> {
        let Some(hook) = self.file_hook.clone() else {
            let err = "no file hook installed".to_string();
            self.last_io_error = Some(err.clone());
            return Err(err);
        };
        match hook.0.on_open(filename) {
            Ok(bytes) => {
                let res = self.open_bytes(filename, &bytes);
                if let Err(ref e) = res {
                    self.last_io_error = Some(e.clone());
                }
                res
            }
            Err(e) => {
                self.last_io_error = Some(e.clone());
                self.statusbar_hwnd.text = format!("Open failed: {}", e);
                Err(e)
            }
        }
    }

    /// Saves the current document (optionally under a new `filename`) through the installed
    /// [`WordPadFileHook`], serializing as RTF or TXT according to `self.doc_type` (or filename
    /// extension when renaming).
    pub fn save_via_hook(&mut self, filename: Option<&str>) -> Result<usize, String> {
        if let Some(new_name) = filename {
            self.filename = new_name.to_string();
            self.title = format!("{} - WordPad", self.filename);
            let lower = new_name.to_ascii_lowercase();
            if lower.ends_with(".rtf") {
                self.doc_type = WordPadDocType::Rtf;
            } else if lower.ends_with(".txt") && self.doc_type == WordPadDocType::Rtf {
                self.doc_type = WordPadDocType::Text;
            }
        }
        let bytes = self.save_bytes();
        let len = bytes.len();
        if let Some(hook) = self.file_hook.clone() {
            if let Err(e) = hook.0.on_save(&self.filename, self.doc_type, &bytes) {
                self.last_io_error = Some(e.clone());
                self.statusbar_hwnd.text = format!("Save failed: {}", e);
                return Err(e);
            }
        } else {
            let err = "no file hook installed".to_string();
            self.last_io_error = Some(err.clone());
            return Err(err);
        }
        self.last_saved_text = Some(self.richedit_hwnd.text.clone());
        self.last_saved_bytes = Some(bytes);
        self.last_io_error = None;
        self.modified = false;
        self.statusbar_hwnd.text = format!("Saved {}", self.filename);
        Ok(len)
    }

    fn effective_runs(&self) -> Vec<FormatRun> {
        let len = self.richedit_hwnd.text.len();
        if len == 0 {
            return Vec::new();
        }
        if self.format_runs.is_empty() {
            return vec![FormatRun {
                start: 0,
                end: len,
                format: self.char_format.clone(),
            }];
        }
        let mut out = Vec::with_capacity(self.format_runs.len() + 1);
        let mut cursor = 0usize;
        for run in &self.format_runs {
            let s = run.start.min(len);
            let e = run.end.min(len);
            if s >= e {
                continue;
            }
            if s > cursor {
                out.push(FormatRun {
                    start: cursor,
                    end: s,
                    format: self.char_format.clone(),
                });
            }
            out.push(FormatRun {
                start: s.max(cursor),
                end: e,
                format: run.format.clone(),
            });
            cursor = cursor.max(e);
        }
        if cursor < len {
            out.push(FormatRun {
                start: cursor,
                end: len,
                format: self.char_format.clone(),
            });
        }
        out
    }

    fn normalize_runs(&mut self) {
        let len = self.richedit_hwnd.text.len();
        self.format_runs.retain(|r| r.start < r.end && r.start < len);
        for r in &mut self.format_runs {
            r.end = r.end.min(len);
        }
        self.format_runs.sort_by_key(|r| r.start);
        let mut merged: Vec<FormatRun> = Vec::with_capacity(self.format_runs.len());
        for run in self.format_runs.drain(..) {
            if let Some(last) = merged.last_mut() {
                if last.end == run.start && last.format == run.format {
                    last.end = run.end;
                    continue;
                }
            }
            merged.push(run);
        }
        self.format_runs = merged;
    }

    fn apply_format_to_selection<F: Fn(&mut CharFormatState)>(&mut self, f: F) {
        f(&mut self.char_format);
        if self.sel_start < self.sel_end {
            let sel_s = self.sel_start;
            let sel_e = self.sel_end;
            let existing = self.effective_runs();
            let mut next: Vec<FormatRun> = Vec::with_capacity(existing.len() + 2);
            for run in existing {
                if run.end <= sel_s || run.start >= sel_e {
                    next.push(run);
                    continue;
                }
                if run.start < sel_s {
                    next.push(FormatRun {
                        start: run.start,
                        end: sel_s,
                        format: run.format.clone(),
                    });
                }
                let mid_s = run.start.max(sel_s);
                let mid_e = run.end.min(sel_e);
                if mid_s < mid_e {
                    let mut mid_fmt = run.format.clone();
                    f(&mut mid_fmt);
                    next.push(FormatRun {
                        start: mid_s,
                        end: mid_e,
                        format: mid_fmt,
                    });
                }
                if run.end > sel_e {
                    next.push(FormatRun {
                        start: sel_e,
                        end: run.end,
                        format: run.format,
                    });
                }
            }
            self.format_runs = next;
            self.normalize_runs();
        }
        self.modified = true;
    }

    fn adjust_runs_for_replace(&mut self, start: usize, end: usize, replacement_len: usize) {
        let removed = end.saturating_sub(start);
        let mut next: Vec<FormatRun> = Vec::with_capacity(self.format_runs.len() + 2);
        for run in self.format_runs.drain(..) {
            if run.end <= start {
                next.push(run);
            } else if run.start >= end {
                next.push(FormatRun {
                    start: run.start - removed + replacement_len,
                    end: run.end - removed + replacement_len,
                    format: run.format,
                });
            } else {
                if run.start < start {
                    next.push(FormatRun {
                        start: run.start,
                        end: start,
                        format: run.format.clone(),
                    });
                }
                if run.end > end {
                    next.push(FormatRun {
                        start: start + replacement_len,
                        end: run.end - removed + replacement_len,
                        format: run.format,
                    });
                }
            }
        }
        if replacement_len > 0 {
            next.push(FormatRun {
                start,
                end: start + replacement_len,
                format: self.char_format.clone(),
            });
        }
        self.format_runs = next;
        self.normalize_runs();
    }

    fn push_undo(&mut self) {
        self.undo_snapshot = Some(UndoSnapshot {
            text: self.richedit_hwnd.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
            format_runs: self.format_runs.clone(),
            char_format: self.char_format.clone(),
            para_format: self.para_format.clone(),
        });
    }

    fn replace_selection(&mut self, replacement: &str) {
        self.push_undo();
        let start = clamp_char_boundary(&self.richedit_hwnd.text, self.sel_start);
        let end = clamp_char_boundary(&self.richedit_hwnd.text, self.sel_end);
        let (s, e) = (start.min(end), start.max(end));
        self.richedit_hwnd.text.replace_range(s..e, replacement);
        self.adjust_runs_for_replace(s, e, replacement.len());
        let pos = s + replacement.len();
        self.sel_start = pos;
        self.sel_end = pos;
        self.modified = true;
    }

    fn relayout_bars(&mut self) {
        let w = self.viewport_w.max(1);
        let h = self.viewport_h.max(1);
        let mut y = 0;

        self.toolbar_hwnd.rect = PxRect { x: 0, y, w, h: 26 };
        if self.toolbar_visible {
            y += 26;
        }
        self.formatbar_hwnd.rect = PxRect { x: 0, y, w, h: 26 };
        if self.formatbar_visible {
            y += 26;
        }
        self.rulerbar_hwnd.rect = PxRect { x: 0, y, w, h: 22 };
        if self.ruler_visible {
            y += 22;
        }
        let status_h = if self.statusbar_visible { 20 } else { 0 };
        self.statusbar_hwnd.rect = PxRect {
            x: 0,
            y: (h - 20).max(0),
            w,
            h: 20,
        };
        self.richedit_hwnd.rect = PxRect {
            x: 0,
            y,
            w,
            h: (h - y - status_h).max(0),
        };
    }

    fn sync_bar_visibility(&mut self) {
        let bars = [
            (&mut self.toolbar_hwnd, self.toolbar_visible),
            (&mut self.formatbar_hwnd, self.formatbar_visible),
            (&mut self.rulerbar_hwnd, self.ruler_visible),
            (&mut self.statusbar_hwnd, self.statusbar_visible),
        ];
        for (hwnd, vis) in bars {
            hwnd.visible = vis;
            if vis {
                hwnd.style |= WS_VISIBLE;
            } else {
                hwnd.style &= !WS_VISIBLE;
            }
        }
        self.relayout_bars();
    }

    /// Returns the client pixel rectangle of a Formatting toolbar button.
    pub fn formatbar_button_rect(&self, btn: FormatBarButton) -> PxRect {
        let by = self.formatbar_hwnd.rect.y + 3;
        match btn {
            FormatBarButton::FontCombo => PxRect { x: 4, y: by, w: 130, h: 20 },
            FormatBarButton::SizeCombo => PxRect { x: 138, y: by, w: 46, h: 20 },
            FormatBarButton::Bold => PxRect { x: 192, y: by, w: 22, h: 20 },
            FormatBarButton::Italic => PxRect { x: 216, y: by, w: 22, h: 20 },
            FormatBarButton::Underline => PxRect { x: 240, y: by, w: 22, h: 20 },
            FormatBarButton::Color => PxRect { x: 264, y: by, w: 26, h: 20 },
            FormatBarButton::AlignLeft => PxRect { x: 298, y: by, w: 22, h: 20 },
            FormatBarButton::AlignCenter => PxRect { x: 322, y: by, w: 22, h: 20 },
            FormatBarButton::AlignRight => PxRect { x: 346, y: by, w: 22, h: 20 },
            FormatBarButton::Bullets => PxRect { x: 376, y: by, w: 24, h: 20 },
        }
    }

    /// Returns the client pixel rectangle of a Standard toolbar button.
    pub fn toolbar_button_rect(&self, btn: StandardToolbarButton) -> PxRect {
        let by = self.toolbar_hwnd.rect.y + 3;
        let x = match btn {
            StandardToolbarButton::New => 4,
            StandardToolbarButton::Open => 32,
            StandardToolbarButton::Save => 60,
            StandardToolbarButton::Print => 94,
            StandardToolbarButton::PrintPreview => 122,
            StandardToolbarButton::Find => 156,
            StandardToolbarButton::Cut => 190,
            StandardToolbarButton::Copy => 218,
            StandardToolbarButton::Paste => 246,
            StandardToolbarButton::Undo => 280,
            StandardToolbarButton::DateTime => 314,
        };
        PxRect { x, y: by, w: 26, h: 20 }
    }

    /// Hit-tests the Formatting toolbar (`CFormatBar`) at client pixel coordinates `(x, y)`.
    pub fn hit_test_formatbar(&self, x: i32, y: i32) -> Option<FormatBarButton> {
        if !self.formatbar_visible || !self.formatbar_hwnd.rect.contains(x, y) {
            return None;
        }
        const BUTTONS: &[FormatBarButton] = &[
            FormatBarButton::FontCombo,
            FormatBarButton::SizeCombo,
            FormatBarButton::Bold,
            FormatBarButton::Italic,
            FormatBarButton::Underline,
            FormatBarButton::Color,
            FormatBarButton::AlignLeft,
            FormatBarButton::AlignCenter,
            FormatBarButton::AlignRight,
            FormatBarButton::Bullets,
        ];
        BUTTONS
            .iter()
            .copied()
            .find(|&b| self.formatbar_button_rect(b).contains(x, y))
    }

    /// Hit-tests the Standard toolbar (`CToolBar`) at client pixel coordinates `(x, y)`.
    pub fn hit_test_toolbar(&self, x: i32, y: i32) -> Option<StandardToolbarButton> {
        if !self.toolbar_visible || !self.toolbar_hwnd.rect.contains(x, y) {
            return None;
        }
        const BUTTONS: &[StandardToolbarButton] = &[
            StandardToolbarButton::New,
            StandardToolbarButton::Open,
            StandardToolbarButton::Save,
            StandardToolbarButton::Print,
            StandardToolbarButton::PrintPreview,
            StandardToolbarButton::Find,
            StandardToolbarButton::Cut,
            StandardToolbarButton::Copy,
            StandardToolbarButton::Paste,
            StandardToolbarButton::Undo,
            StandardToolbarButton::DateTime,
        ];
        BUTTONS
            .iter()
            .copied()
            .find(|&b| self.toolbar_button_rect(b).contains(x, y))
    }

    fn color_popup_rect(&self) -> PxRect {
        let btn = self.formatbar_button_rect(FormatBarButton::Color);
        PxRect {
            x: btn.x,
            y: btn.y + btn.h + 1,
            w: 108,
            h: 17 * 16 + 4,
        }
    }

    fn font_popup_rect(&self) -> PxRect {
        let btn = self.formatbar_button_rect(FormatBarButton::FontCombo);
        PxRect {
            x: btn.x,
            y: btn.y + btn.h + 1,
            w: btn.w,
            h: (FORMAT_BAR_FONTS.len() as i32) * 16 + 4,
        }
    }

    fn size_popup_rect(&self) -> PxRect {
        let btn = self.formatbar_button_rect(FormatBarButton::SizeCombo);
        PxRect {
            x: btn.x,
            y: btn.y + btn.h + 1,
            w: 52,
            h: (FORMAT_BAR_FONT_SIZES.len() as i32) * 15 + 4,
        }
    }

    /// Handles a left mouse click at client pixel coordinates `(x, y)`.
    /// Routes clicks to active dialogs, open toolbar dropdown popups, standard toolbar,
    /// formatting toolbar, and the RichEdit document surface.
    pub fn mouse_down(&mut self, x: i32, y: i32) -> bool {
        if let Some(ctrl_id) = self
            .active_dialog
            .as_ref()
            .and_then(|d| d.hit_test_control(x, y))
        {
            // Toggle checkboxes/radio buttons before dispatching command
            if let Some(dlg) = self.active_dialog.as_mut() {
                let res_id = dlg.dialog_res_id;
                if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == ctrl_id) {
                    let bs = c.style & 0x0F;
                    if c.class_name == "BUTTON" && (bs == 0x03 || bs == 0x09) {
                        if bs == 0x09 {
                            // Auto radio button: uncheck sibling radios in same group
                            for other in &mut dlg.children {
                                let same_group = match res_id {
                                    IDD_OPTIONS_UNITS => matches!(
                                        other.control_id,
                                        IDC_UNITS_IN | IDC_UNITS_CM | IDC_UNITS_PT | IDC_UNITS_PI
                                    ),
                                    IDD_OPTIONS_WRAP => matches!(
                                        other.control_id,
                                        IDC_WRAP_NONE | IDC_WRAP_WINDOW | IDC_WRAP_RULER
                                    ),
                                    _ => false,
                                };
                                if same_group {
                                    other.checked = other.control_id == ctrl_id;
                                }
                            }
                            return true;
                        } else {
                            c.checked = !c.checked;
                            return true;
                        }
                    }
                }
            }
            return self.dlg_command(ctrl_id);
        }

        if self.color_popup_open {
            let pop = self.color_popup_rect();
            if pop.contains(x, y) {
                let row = ((y - (pop.y + 2)) / 16).clamp(0, 16) as u32;
                self.color_popup_open = false;
                return self.wm_command(ID_COLOR0 + row);
            }
            self.color_popup_open = false;
        }

        if self.font_popup_open {
            let pop = self.font_popup_rect();
            if pop.contains(x, y) {
                let row = ((y - (pop.y + 2)) / 16) as usize;
                if let Some(&font) = FORMAT_BAR_FONTS.get(row) {
                    self.set_font_name(font);
                    return true;
                }
            }
            self.font_popup_open = false;
        }

        if self.size_popup_open {
            let pop = self.size_popup_rect();
            if pop.contains(x, y) {
                let row = ((y - (pop.y + 2)) / 15) as usize;
                if let Some(&sz) = FORMAT_BAR_FONT_SIZES.get(row) {
                    self.set_font_size(sz);
                    return true;
                }
            }
            self.size_popup_open = false;
        }

        if let Some(btn) = self.hit_test_formatbar(x, y) {
            return match btn {
                FormatBarButton::FontCombo => {
                    self.font_popup_open = !self.font_popup_open;
                    self.size_popup_open = false;
                    self.color_popup_open = false;
                    true
                }
                FormatBarButton::SizeCombo => {
                    self.size_popup_open = !self.size_popup_open;
                    self.font_popup_open = false;
                    self.color_popup_open = false;
                    true
                }
                FormatBarButton::Bold => self.wm_command(ID_CHAR_BOLD),
                FormatBarButton::Italic => self.wm_command(ID_CHAR_ITALIC),
                FormatBarButton::Underline => self.wm_command(ID_CHAR_UNDERLINE),
                FormatBarButton::Color => self.wm_command(ID_CHAR_COLOR),
                FormatBarButton::AlignLeft => self.wm_command(ID_PARA_LEFT),
                FormatBarButton::AlignCenter => self.wm_command(ID_PARA_CENTER),
                FormatBarButton::AlignRight => self.wm_command(ID_PARA_RIGHT),
                FormatBarButton::Bullets => self.wm_command(ID_INSERT_BULLET),
            };
        }

        if let Some(btn) = self.hit_test_toolbar(x, y) {
            let cmd = match btn {
                StandardToolbarButton::New => ID_FILE_NEW,
                StandardToolbarButton::Open => ID_FILE_OPEN,
                StandardToolbarButton::Save => ID_FILE_SAVE,
                StandardToolbarButton::Print => ID_FILE_PRINT,
                StandardToolbarButton::PrintPreview => ID_FILE_PRINT_PREVIEW,
                StandardToolbarButton::Find => ID_EDIT_FIND,
                StandardToolbarButton::Cut => ID_EDIT_CUT,
                StandardToolbarButton::Copy => ID_EDIT_COPY,
                StandardToolbarButton::Paste => ID_EDIT_PASTE,
                StandardToolbarButton::Undo => ID_EDIT_UNDO,
                StandardToolbarButton::DateTime => ID_INSERT_DATE_TIME,
            };
            return self.wm_command(cmd);
        }

        if self.richedit_hwnd.rect.contains(x, y) {
            let line_h = ((self.char_format.font_size_pt as i32) + 6).max(14);
            let rel_y = (y - (self.richedit_hwnd.rect.y + 6)).max(0);
            let target_line = (rel_y / line_h) as usize;
            let rel_x = (x - (self.richedit_hwnd.rect.x + 8)).max(0);
            let approx_col = (rel_x / 7) as usize;

            let mut cur_line = 0usize;
            let mut line_start = 0usize;
            let text = &self.richedit_hwnd.text;
            for (idx, ch) in text.char_indices() {
                if cur_line == target_line {
                    break;
                }
                if ch == '\n' {
                    cur_line += 1;
                    line_start = idx + 1;
                }
            }
            let line_end = text[line_start..]
                .find('\n')
                .map(|off| line_start + off)
                .unwrap_or(text.len());
            let mut pos = line_start;
            for (count, (off, _)) in text[line_start..line_end].char_indices().enumerate() {
                if count >= approx_col {
                    pos = line_start + off;
                    break;
                }
                pos = line_end;
            }
            if text[line_start..line_end].is_empty() {
                pos = line_start;
            }
            self.set_selection(pos, pos);
            return true;
        }

        false
    }

    /// Instantiates a PE dialog resource in exact `DLGTEMPLATE` HWND order and initializes
    /// its controls from current document/app state.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base = self.next_dialog_hwnd;
        self.next_dialog_hwnd += 0x100;
        let mut tree = RecompDialogTree::from_spec(spec, base, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_FORMAT_PARA => {
                tree.set_dlg_item_text(IDC_EDIT_LEFT, self.para_format.left_indent_twips.to_string());
                tree.set_dlg_item_text(
                    IDC_EDIT_RIGHT,
                    self.para_format.right_indent_twips.to_string(),
                );
                tree.set_dlg_item_text(
                    IDC_EDIT_FIRST_LINE,
                    self.para_format.first_line_indent_twips.to_string(),
                );
                let align_str = match self.para_format.alignment {
                    ParaAlignment::Left => load_string(116).unwrap_or("Left"),
                    ParaAlignment::Center => load_string(117).unwrap_or("Center"),
                    ParaAlignment::Right => load_string(118).unwrap_or("Right"),
                };
                tree.set_dlg_item_text(IDC_COMBO_ALIGNMENT, align_str);
            }
            IDD_FORMAT_TAB => {
                let joined = self
                    .para_format
                    .tab_stops_twips
                    .iter()
                    .map(|t| t.to_string())
                    .collect::<Vec<_>>()
                    .join(",");
                tree.set_dlg_item_text(IDC_COMBO_TABSTOPS, joined);
            }
            IDD_PAGE_SETUP => {
                tree.set_dlg_item_text(IDC_EDIT_TM, self.page_margins.top.clone());
                tree.set_dlg_item_text(IDC_EDIT_BM, self.page_margins.bottom.clone());
                tree.set_dlg_item_text(IDC_EDIT_LM, self.page_margins.left.clone());
                tree.set_dlg_item_text(IDC_EDIT_RM, self.page_margins.right.clone());
            }
            IDD_DATEDIALOG => {
                tree.set_dlg_item_text(IDC_DATEDIALOG_LIST, self.selected_date_time.clone());
            }
            IDD_OPTIONS_UNITS => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_UNITS_IN => c.checked = self.measurement_unit == MeasurementUnit::Inches,
                        IDC_UNITS_CM => {
                            c.checked = self.measurement_unit == MeasurementUnit::Centimeters
                        }
                        IDC_UNITS_PT => c.checked = self.measurement_unit == MeasurementUnit::Points,
                        IDC_UNITS_PI => c.checked = self.measurement_unit == MeasurementUnit::Picas,
                        IDC_WORDSEL => c.checked = self.auto_word_selection,
                        _ => {}
                    }
                }
            }
            IDD_OPTIONS_WRAP => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_WRAP_NONE => c.checked = self.word_wrap == WordWrapMode::NoWrap,
                        IDC_WRAP_WINDOW => c.checked = self.word_wrap == WordWrapMode::WrapToWindow,
                        IDC_WRAP_RULER => c.checked = self.word_wrap == WordWrapMode::WrapToRuler,
                        IDC_CHECK_TOOLBAR => c.checked = self.toolbar_visible,
                        IDC_CHECK_FORMATBAR => c.checked = self.formatbar_visible,
                        IDC_CHECK_RULERBAR => c.checked = self.ruler_visible,
                        IDC_CHECK_STATUSBAR => c.checked = self.statusbar_visible,
                        _ => {}
                    }
                }
            }
            IDD_FILENEWDIALOG => {
                let default_type = match self.doc_type {
                    WordPadDocType::Rtf => "Rich Text Document",
                    WordPadDocType::Text => "Text Document",
                    WordPadDocType::UnicodeText => "Unicode Text Document",
                    WordPadDocType::Word6 => "Word 6 Document",
                    WordPadDocType::Write => "Write Document",
                };
                tree.set_dlg_item_text(IDC_FILENEW_LIST, default_type);
            }
            IDD_DEFAULT_FORMAT_NUMERIC => {
                for c in &mut tree.children {
                    if c.control_id == IDC_DEFAULT_FORMAT {
                        c.checked = self.save_default_format;
                    }
                }
            }
            IDD_UNSUPPORTED_SAVE_FORMAT_NUMERIC => {
                for c in &mut tree.children {
                    if c.control_id == IDC_ALWAYS_CONVERT_RTF {
                        c.checked = self.always_convert_rtf;
                    }
                }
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

    /// Dispatches a control command inside the active modal dialog (`CFormatParaDlg`,
    /// `CFormatTabDlg`, `CPageSetupDlg`, `CDateDialog`, `COptionSheet`, `CFileNewDialog`).
    pub fn dlg_command(&mut self, ctrl_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        if ctrl_id == IDCANCEL {
            self.active_dialog = None;
            return true;
        }
        match res_id {
            IDD_FORMAT_PARA if ctrl_id == IDOK => {
                let dlg = self.active_dialog.as_ref().unwrap();
                if let Some(v) = dlg
                    .get_dlg_item_text(IDC_EDIT_LEFT)
                    .and_then(|s| s.trim().parse::<i32>().ok())
                {
                    self.para_format.left_indent_twips = v;
                }
                if let Some(v) = dlg
                    .get_dlg_item_text(IDC_EDIT_RIGHT)
                    .and_then(|s| s.trim().parse::<i32>().ok())
                {
                    self.para_format.right_indent_twips = v;
                }
                if let Some(v) = dlg
                    .get_dlg_item_text(IDC_EDIT_FIRST_LINE)
                    .and_then(|s| s.trim().parse::<i32>().ok())
                {
                    self.para_format.first_line_indent_twips = v;
                }
                if let Some(a) = dlg.get_dlg_item_text(IDC_COMBO_ALIGNMENT) {
                    self.para_format.alignment = match a.trim() {
                        "Center" => ParaAlignment::Center,
                        "Right" => ParaAlignment::Right,
                        _ => ParaAlignment::Left,
                    };
                }
                self.modified = true;
                self.active_dialog = None;
                true
            }
            IDD_FORMAT_TAB => match ctrl_id {
                IDC_BUTTON_SET => {
                    let val = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_COMBO_TABSTOPS))
                        .and_then(|s| s.trim().parse::<i32>().ok());
                    if let Some(twips) = val {
                        if (0..=MAX_TAB_TWIPS).contains(&twips)
                            && !self.para_format.tab_stops_twips.contains(&twips)
                        {
                            self.para_format.tab_stops_twips.push(twips);
                            self.para_format.tab_stops_twips.sort_unstable();
                            self.modified = true;
                        }
                    }
                    true
                }
                IDC_BUTTON_CLEAR => {
                    let val = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_COMBO_TABSTOPS))
                        .and_then(|s| s.trim().parse::<i32>().ok());
                    if let Some(twips) = val {
                        self.para_format.tab_stops_twips.retain(|&t| t != twips);
                        self.modified = true;
                    }
                    true
                }
                IDC_BUTTON_CLEARALL => {
                    self.para_format.tab_stops_twips.clear();
                    if let Some(d) = self.active_dialog.as_mut() {
                        d.set_dlg_item_text(IDC_COMBO_TABSTOPS, "");
                    }
                    self.modified = true;
                    true
                }
                IDOK => {
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            IDD_PAGE_SETUP if ctrl_id == IDOK => {
                let dlg = self.active_dialog.as_ref().unwrap();
                if let Some(v) = dlg.get_dlg_item_text(IDC_EDIT_TM) {
                    self.page_margins.top = v.to_string();
                }
                if let Some(v) = dlg.get_dlg_item_text(IDC_EDIT_BM) {
                    self.page_margins.bottom = v.to_string();
                }
                if let Some(v) = dlg.get_dlg_item_text(IDC_EDIT_LM) {
                    self.page_margins.left = v.to_string();
                }
                if let Some(v) = dlg.get_dlg_item_text(IDC_EDIT_RM) {
                    self.page_margins.right = v.to_string();
                }
                self.active_dialog = None;
                true
            }
            IDD_DATEDIALOG if ctrl_id == IDOK => {
                let text = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_DATEDIALOG_LIST))
                    .unwrap_or(&self.selected_date_time)
                    .to_string();
                self.selected_date_time = text.clone();
                self.active_dialog = None;
                self.replace_selection(&text);
                true
            }
            IDD_OPTIONS_UNITS if ctrl_id == IDOK => {
                let dlg = self.active_dialog.as_ref().unwrap();
                for c in &dlg.children {
                    match c.control_id {
                        IDC_UNITS_IN if c.checked => self.measurement_unit = MeasurementUnit::Inches,
                        IDC_UNITS_CM if c.checked => {
                            self.measurement_unit = MeasurementUnit::Centimeters
                        }
                        IDC_UNITS_PT if c.checked => self.measurement_unit = MeasurementUnit::Points,
                        IDC_UNITS_PI if c.checked => self.measurement_unit = MeasurementUnit::Picas,
                        IDC_WORDSEL => self.auto_word_selection = c.checked,
                        _ => {}
                    }
                }
                self.active_dialog = None;
                true
            }
            IDD_OPTIONS_WRAP if ctrl_id == IDOK => {
                let dlg = self.active_dialog.as_ref().unwrap();
                for c in &dlg.children {
                    match c.control_id {
                        IDC_WRAP_NONE if c.checked => self.word_wrap = WordWrapMode::NoWrap,
                        IDC_WRAP_WINDOW if c.checked => self.word_wrap = WordWrapMode::WrapToWindow,
                        IDC_WRAP_RULER if c.checked => self.word_wrap = WordWrapMode::WrapToRuler,
                        IDC_CHECK_TOOLBAR => self.toolbar_visible = c.checked,
                        IDC_CHECK_FORMATBAR => self.formatbar_visible = c.checked,
                        IDC_CHECK_RULERBAR => self.ruler_visible = c.checked,
                        IDC_CHECK_STATUSBAR => self.statusbar_visible = c.checked,
                        _ => {}
                    }
                }
                self.sync_bar_visibility();
                self.active_dialog = None;
                true
            }
            IDD_FILENEWDIALOG if ctrl_id == IDOK => {
                let choice = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_FILENEW_LIST))
                    .unwrap_or("Rich Text Document")
                    .to_string();
                self.doc_type = match choice.as_str() {
                    "Text Document" => WordPadDocType::Text,
                    "Unicode Text Document" => WordPadDocType::UnicodeText,
                    "Word 6 Document" => WordPadDocType::Word6,
                    "Write Document" => WordPadDocType::Write,
                    _ => WordPadDocType::Rtf,
                };
                self.push_undo();
                self.richedit_hwnd.text.clear();
                self.format_runs.clear();
                self.sel_start = 0;
                self.sel_end = 0;
                self.modified = false;
                self.filename = "Document".to_string();
                self.title = "Document - WordPad".to_string();
                self.active_dialog = None;
                true
            }
            IDD_DEFAULT_FORMAT_NUMERIC if ctrl_id == IDOK => {
                if let Some(c) = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.children.iter().find(|c| c.control_id == IDC_DEFAULT_FORMAT))
                {
                    self.save_default_format = c.checked;
                }
                self.active_dialog = None;
                true
            }
            IDD_UNSUPPORTED_SAVE_FORMAT_NUMERIC if ctrl_id == IDOK => {
                if let Some(c) = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.children.iter().find(|c| c.control_id == IDC_ALWAYS_CONVERT_RTF))
                {
                    self.always_convert_rtf = c.checked;
                }
                self.doc_type = WordPadDocType::Rtf;
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    /// Dispatches an authentic `wordpad.exe` `WM_COMMAND` identifier across
    /// `CWordPadApp`, `CMainFrame`, `CWordPadDoc`, `CWordPadView`, and `CRichEdit2View`.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            // CWordPadApp message map (0x10056B8)
            ID_FILE_NEW => {
                self.open_dialog(IDD_FILENEWDIALOG);
                true
            }
            ID_FILE_OPEN => {
                if let Some(path) = self.pending_open_path.take() {
                    if self.file_hook.is_some() {
                        let _ = self.open_via_hook(&path);
                        return true;
                    }
                }
                self.open_dialog(IDD_DEFAULT_FORMAT_NUMERIC);
                true
            }
            ID_APP_ABOUT => {
                self.statusbar_hwnd.text = "WordPad - Windows XP".to_string();
                true
            }

            // Standard MFC document/frame commands
            ID_FILE_SAVE | ID_FILE_SAVE_AS | ID_FILE_UPDATE | ID_FILE_SAVE_COPY_AS => {
                let bytes = self.save_bytes();
                if let Some(hook) = self.file_hook.clone() {
                    if let Err(e) = hook.0.on_save(&self.filename, self.doc_type, &bytes) {
                        self.last_io_error = Some(e.clone());
                        self.statusbar_hwnd.text = format!("Save failed: {}", e);
                        return true;
                    }
                }
                self.last_saved_text = Some(self.richedit_hwnd.text.clone());
                self.last_saved_bytes = Some(bytes);
                self.last_io_error = None;
                self.modified = false;
                self.statusbar_hwnd.text = format!("Saved {}", self.filename);
                true
            }
            ID_FILE_PRINT | ID_FILE_PRINT_DIRECT => {
                self.print_count = self.print_count.saturating_add(1);
                self.statusbar_hwnd.text = format!("Printed {} (job #{})", self.filename, self.print_count);
                true
            }
            ID_FILE_SEND_MAIL => {
                self.statusbar_hwnd.text = format!("Prepared {} for mail", self.filename);
                true
            }
            ID_FILE_PRINT_PREVIEW => {
                self.print_preview = !self.print_preview;
                self.statusbar_hwnd.text = if self.print_preview {
                    "Print Preview".to_string()
                } else {
                    "For Help, press F1".to_string()
                };
                true
            }
            ID_APP_EXIT => {
                self.exit_requested = true;
                true
            }

            // CMainFrame message map (0x10048F0): OnBarCheck (0x100E2D2)
            ID_VIEW_TOOLBAR => {
                self.toolbar_visible = !self.toolbar_visible;
                self.sync_bar_visibility();
                true
            }
            ID_VIEW_STATUS_BAR => {
                self.statusbar_visible = !self.statusbar_visible;
                self.sync_bar_visibility();
                true
            }
            ID_VIEW_FORMATBAR => {
                self.formatbar_visible = !self.formatbar_visible;
                self.sync_bar_visibility();
                true
            }
            ID_VIEW_RULER => {
                self.ruler_visible = !self.ruler_visible;
                self.sync_bar_visibility();
                true
            }
            ID_PEN_TOGGLE => {
                self.pen_mode = !self.pen_mode;
                true
            }
            ID_CHAR_COLOR => {
                self.color_popup_open = !self.color_popup_open;
                self.font_popup_open = false;
                self.size_popup_open = false;
                if let Some(prompt) = status_prompt_first_line(ID_CHAR_COLOR) {
                    self.statusbar_hwnd.text = prompt.to_string();
                }
                true
            }
            ID_HELP_FINDER | ID_HELP | ID_CONTEXT_HELP => {
                if let Some(prompt) = status_prompt_first_line(cmd_id) {
                    self.statusbar_hwnd.text = prompt.to_string();
                }
                true
            }

            // CWordPadDoc message map (0x1005FA0)
            ID_VIEW_OPTIONS => {
                self.open_dialog(IDD_OPTIONS_UNITS);
                true
            }
            ID_OLE_EDIT_LINKS => {
                if let Some(prompt) = status_prompt_first_line(ID_OLE_EDIT_LINKS) {
                    self.statusbar_hwnd.text = prompt.to_string();
                }
                true
            }

            // CWordPadView message map (0x10063F8)
            ID_PAGE_SETUP => {
                self.open_dialog(IDD_PAGE_SETUP);
                true
            }
            ID_INSERT_DATE_TIME => {
                self.open_dialog(IDD_DATEDIALOG);
                true
            }
            ID_FORMAT_PARAGRAPH => {
                self.open_dialog(IDD_FORMAT_PARA);
                true
            }
            ID_FORMAT_TABS => {
                self.open_dialog(IDD_FORMAT_TAB);
                true
            }
            ID_CHAR_BOLD => {
                self.push_undo();
                let next_bold = !self.char_format.bold;
                self.apply_format_to_selection(|cf| cf.bold = next_bold);
                true
            }
            ID_CHAR_ITALIC => {
                self.push_undo();
                let next_italic = !self.char_format.italic;
                self.apply_format_to_selection(|cf| cf.italic = next_italic);
                true
            }
            ID_CHAR_UNDERLINE => {
                self.push_undo();
                let next_ul = !self.char_format.underline;
                self.apply_format_to_selection(|cf| cf.underline = next_ul);
                true
            }
            ID_PARA_LEFT => {
                self.push_undo();
                self.para_format.alignment = ParaAlignment::Left;
                self.modified = true;
                true
            }
            ID_PARA_CENTER => {
                self.push_undo();
                self.para_format.alignment = ParaAlignment::Center;
                self.modified = true;
                true
            }
            ID_PARA_RIGHT => {
                self.push_undo();
                self.para_format.alignment = ParaAlignment::Right;
                self.modified = true;
                true
            }
            ID_INSERT_BULLET => {
                self.push_undo();
                self.para_format.bullet = !self.para_format.bullet;
                self.modified = true;
                true
            }
            ID_COLOR0..=ID_COLOR16 => {
                if let Some(rgb) = color_menu_rgb(cmd_id) {
                    self.set_char_color(rgb);
                    if let Some(name) = load_string(cmd_id) {
                        self.statusbar_hwnd.text = format!("Color: {}", name);
                    }
                }
                true
            }
            ID_PEN_PERIOD => {
                self.replace_selection(".");
                true
            }
            ID_PEN_SPACE => {
                self.replace_selection(" ");
                true
            }
            ID_PEN_TAB => {
                self.replace_selection("\t");
                true
            }
            ID_PEN_NEWLINE => {
                self.replace_selection("\r\n");
                true
            }
            ID_PEN_BACKSPACE => {
                if self.sel_start < self.sel_end {
                    self.replace_selection("");
                } else if self.sel_start > 0 {
                    let prev = self.richedit_hwnd.text[..self.sel_start]
                        .char_indices()
                        .last()
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    self.sel_start = prev;
                    self.replace_selection("");
                }
                true
            }
            ID_FORMAT_FONT => {
                self.font_popup_open = !self.font_popup_open;
                self.size_popup_open = false;
                self.color_popup_open = false;
                if let Some(prompt) = status_prompt_first_line(ID_FORMAT_FONT) {
                    self.statusbar_hwnd.text = prompt.to_string();
                }
                true
            }
            ID_EDIT_PASTE_SPECIAL => {
                let clip = self.clipboard.clone();
                if !clip.is_empty() {
                    self.replace_selection(&clip);
                }
                true
            }
            ID_DELAYED_INVALIDATE => {
                self.invalidate_count = self.invalidate_count.saturating_add(1);
                self.relayout_bars();
                true
            }
            ID_CANCEL_EDIT_CNTR | ID_CANCEL_EDIT_SRVR => {
                self.active_dialog = None;
                self.color_popup_open = false;
                self.font_popup_open = false;
                self.size_popup_open = false;
                true
            }
            ID_OLE_INSERT_NEW | ID_OLE_EDIT_PROPERTIES | ID_PEN_LENS => {
                if let Some(prompt) = status_prompt_first_line(cmd_id) {
                    self.statusbar_hwnd.text = prompt.to_string();
                }
                true
            }

            // CRichEdit2View message map (0x1002350)
            ID_EDIT_UNDO => {
                if let Some(prev) = self.undo_snapshot.take() {
                    let cur = UndoSnapshot {
                        text: self.richedit_hwnd.text.clone(),
                        sel_start: self.sel_start,
                        sel_end: self.sel_end,
                        format_runs: self.format_runs.clone(),
                        char_format: self.char_format.clone(),
                        para_format: self.para_format.clone(),
                    };
                    self.richedit_hwnd.text = prev.text;
                    self.sel_start = prev.sel_start;
                    self.sel_end = prev.sel_end;
                    self.format_runs = prev.format_runs;
                    self.char_format = prev.char_format;
                    self.para_format = prev.para_format;
                    self.undo_snapshot = Some(cur);
                    self.modified = true;
                }
                true
            }
            ID_EDIT_CUT => {
                if self.sel_start < self.sel_end {
                    self.clipboard =
                        self.richedit_hwnd.text[self.sel_start..self.sel_end].to_string();
                    self.replace_selection("");
                }
                true
            }
            ID_EDIT_COPY => {
                if self.sel_start < self.sel_end {
                    self.clipboard =
                        self.richedit_hwnd.text[self.sel_start..self.sel_end].to_string();
                }
                true
            }
            ID_EDIT_PASTE => {
                let clip = self.clipboard.clone();
                if !clip.is_empty() {
                    self.replace_selection(&clip);
                }
                true
            }
            ID_EDIT_CLEAR => {
                if self.sel_start < self.sel_end {
                    self.replace_selection("");
                }
                true
            }
            ID_EDIT_SELECT_ALL => {
                self.sel_start = 0;
                self.sel_end = self.richedit_hwnd.text.len();
                true
            }
            ID_EDIT_FIND | ID_EDIT_REPEAT => {
                let found = self.find_next();
                if !found && !self.search_query.is_empty() {
                    if let Some(msg) = load_string(164) {
                        self.statusbar_hwnd.text = msg.to_string();
                    }
                }
                true
            }
            ID_EDIT_REPLACE => {
                if !self.search_query.is_empty() {
                    let selected = &self.richedit_hwnd.text[self.sel_start..self.sel_end];
                    let matches = if self.match_case {
                        selected == self.search_query
                    } else {
                        selected.eq_ignore_ascii_case(&self.search_query)
                    };
                    if matches {
                        let repl = self.replace_text.clone();
                        self.replace_selection(&repl);
                    }
                    self.find_next();
                }
                true
            }
            _ => false,
        }
    }

    /// Searches forward from `sel_end` for `search_query` and selects the match if found.
    pub fn find_next(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let haystack = &self.richedit_hwnd.text[self.sel_end..];
        let found = if self.match_case {
            haystack.find(&self.search_query)
        } else {
            haystack
                .to_ascii_lowercase()
                .find(&self.search_query.to_ascii_lowercase())
        };
        if let Some(rel) = found {
            let start = self.sel_end + rel;
            let end = start + self.search_query.len();
            self.sel_start = start;
            self.sel_end = end;
            return true;
        }
        false
    }

    /// Translates a Win32 accelerator key using `ACCEL_MAIN` (`ACCEL_128`).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Renders either the active modal dialog or the live Windows XP WordPad frame
    /// (standard toolbar, interactive formatting toolbar, ruler, formatted RichEdit view,
    /// status bar, and any open dropdown palette) to straight-alpha RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        let face = [0xEC, 0xE9, 0xD8, 0xFF];
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        let black = [0x00, 0x00, 0x00, 0xFF];
        let border_dk = [0x80, 0x80, 0x80, 0xFF];
        let toggle_bg = [0xC1, 0xD2, 0xEE, 0xFF];
        let toggle_bd = [0x31, 0x6A, 0xC5, 0xFF];

        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&face);
        }

        let mut y_cursor = 0i32;

        // 1. Standard Toolbar
        if self.toolbar_visible {
            let bar = PxRect {
                x: 0,
                y: y_cursor,
                w: width as i32,
                h: 26,
            };
            fill_px_rect(&mut buf, w, h, bar, face);
            fill_px_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: 0,
                    y: y_cursor + 25,
                    w: width as i32,
                    h: 1,
                },
                [0xAC, 0xA8, 0x99, 0xFF],
            );
            let std_items: &[(StandardToolbarButton, &str, bool)] = &[
                (StandardToolbarButton::New, "New", false),
                (StandardToolbarButton::Open, "Opn", false),
                (StandardToolbarButton::Save, "Sav", false),
                (StandardToolbarButton::Print, "Prt", false),
                (StandardToolbarButton::PrintPreview, "Prv", self.print_preview),
                (StandardToolbarButton::Find, "Fnd", false),
                (StandardToolbarButton::Cut, "Cut", false),
                (StandardToolbarButton::Copy, "Cpy", false),
                (StandardToolbarButton::Paste, "Pst", false),
                (StandardToolbarButton::Undo, "Und", false),
                (StandardToolbarButton::DateTime, "Dat", false),
            ];
            for &(btn, label, active) in std_items {
                let mut r = self.toolbar_button_rect(btn);
                r.y = y_cursor + 3;
                if r.x + r.w > width as i32 {
                    break;
                }
                if active {
                    fill_px_rect(&mut buf, w, h, r, toggle_bg);
                    draw_rect_border(&mut buf, w, h, r, toggle_bd);
                } else {
                    draw_bevel_rect(&mut buf, w, h, r, true);
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    r.x + 3,
                    r.y + 4,
                    label,
                    black,
                    TextStyle::regular(10.0),
                    r.x + r.w - 2,
                );
            }
            y_cursor += 26;
        }

        // 2. Formatting Toolbar
        let formatbar_y = y_cursor;
        if self.formatbar_visible {
            let bar = PxRect {
                x: 0,
                y: formatbar_y,
                w: width as i32,
                h: 26,
            };
            fill_px_rect(&mut buf, w, h, bar, face);
            fill_px_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: 0,
                    y: formatbar_y + 25,
                    w: width as i32,
                    h: 1,
                },
                [0xAC, 0xA8, 0x99, 0xFF],
            );

            // Font name combobox
            let mut font_r = self.formatbar_button_rect(FormatBarButton::FontCombo);
            font_r.y = formatbar_y + 3;
            fill_px_rect(&mut buf, w, h, font_r, white);
            draw_bevel_rect(&mut buf, w, h, font_r, false);
            draw_text_rgba32(
                &mut buf,
                w,
                font_r.x + 4,
                font_r.y + 4,
                &self.char_format.font_name,
                black,
                TextStyle::regular(11.0),
                font_r.x + font_r.w - 16,
            );
            let drop_r = PxRect {
                x: font_r.x + font_r.w - 15,
                y: font_r.y + 1,
                w: 14,
                h: font_r.h - 2,
            };
            fill_px_rect(&mut buf, w, h, drop_r, face);
            draw_bevel_rect(&mut buf, w, h, drop_r, true);
            // Crisp downward dropdown triangle
            for row in 0..4 {
                let tw = 7 - row * 2;
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: drop_r.x + (drop_r.w - tw) / 2,
                        y: drop_r.y + 7 + row,
                        w: tw,
                        h: 1,
                    },
                    black,
                );
            }

            // Font size combobox
            let mut size_r = self.formatbar_button_rect(FormatBarButton::SizeCombo);
            size_r.y = formatbar_y + 3;
            fill_px_rect(&mut buf, w, h, size_r, white);
            draw_bevel_rect(&mut buf, w, h, size_r, false);
            let sz_str = self.char_format.font_size_pt.to_string();
            draw_text_rgba32(
                &mut buf,
                w,
                size_r.x + 4,
                size_r.y + 4,
                &sz_str,
                black,
                TextStyle::regular(11.0),
                size_r.x + size_r.w - 15,
            );
            let sdrop_r = PxRect {
                x: size_r.x + size_r.w - 14,
                y: size_r.y + 1,
                w: 13,
                h: size_r.h - 2,
            };
            fill_px_rect(&mut buf, w, h, sdrop_r, face);
            draw_bevel_rect(&mut buf, w, h, sdrop_r, true);
            for row in 0..4 {
                let tw = 7 - row * 2;
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: sdrop_r.x + (sdrop_r.w - tw) / 2,
                        y: sdrop_r.y + 7 + row,
                        w: tw,
                        h: 1,
                    },
                    black,
                );
            }

            // B / I / U toggle buttons
            let biu: &[(FormatBarButton, &str, bool, TextStyle, bool)] = &[
                (
                    FormatBarButton::Bold,
                    "B",
                    self.char_format.bold,
                    TextStyle::new(11.0, true, false, false),
                    false,
                ),
                (
                    FormatBarButton::Italic,
                    "I",
                    self.char_format.italic,
                    TextStyle::new(11.0, false, true, false),
                    false,
                ),
                (
                    FormatBarButton::Underline,
                    "U",
                    self.char_format.underline,
                    TextStyle::new(11.0, false, false, false),
                    true,
                ),
            ];
            for &(btn, glyph, active, style, draw_ul) in biu {
                let mut r = self.formatbar_button_rect(btn);
                r.y = formatbar_y + 3;
                if active {
                    fill_px_rect(&mut buf, w, h, r, toggle_bg);
                    draw_rect_border(&mut buf, w, h, r, toggle_bd);
                } else {
                    draw_bevel_rect(&mut buf, w, h, r, true);
                }
                draw_text_rgba32(&mut buf, w, r.x + 7, r.y + 4, glyph, black, style, r.x + r.w - 2);
                if draw_ul {
                    fill_px_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 6,
                            y: r.y + 15,
                            w: 10,
                            h: 1,
                        },
                        black,
                    );
                }
            }

            // Color button with active color bar
            let mut col_r = self.formatbar_button_rect(FormatBarButton::Color);
            col_r.y = formatbar_y + 3;
            if self.color_popup_open {
                fill_px_rect(&mut buf, w, h, col_r, toggle_bg);
                draw_rect_border(&mut buf, w, h, col_r, toggle_bd);
            } else {
                draw_bevel_rect(&mut buf, w, h, col_r, true);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                col_r.x + 7,
                col_r.y + 2,
                "A",
                black,
                TextStyle::bold(11.0),
                col_r.x + col_r.w - 2,
            );
            fill_px_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: col_r.x + 4,
                    y: col_r.y + 14,
                    w: col_r.w - 8,
                    h: 3,
                },
                rgb_to_rgba(self.char_format.color_rgb),
            );

            // Alignment buttons (Left, Center, Right)
            let aligns: &[(FormatBarButton, ParaAlignment)] = &[
                (FormatBarButton::AlignLeft, ParaAlignment::Left),
                (FormatBarButton::AlignCenter, ParaAlignment::Center),
                (FormatBarButton::AlignRight, ParaAlignment::Right),
            ];
            for &(btn, align) in aligns {
                let mut r = self.formatbar_button_rect(btn);
                r.y = formatbar_y + 3;
                if self.para_format.alignment == align {
                    fill_px_rect(&mut buf, w, h, r, toggle_bg);
                    draw_rect_border(&mut buf, w, h, r, toggle_bd);
                } else {
                    draw_bevel_rect(&mut buf, w, h, r, true);
                }
                for row in 0..4 {
                    let lw = if row % 2 == 0 { 14 } else { 9 };
                    let lx = match align {
                        ParaAlignment::Left => r.x + 4,
                        ParaAlignment::Center => r.x + 4 + (14 - lw) / 2,
                        ParaAlignment::Right => r.x + 4 + (14 - lw),
                    };
                    fill_px_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: lx,
                            y: r.y + 4 + row * 3,
                            w: lw,
                            h: 1,
                        },
                        black,
                    );
                }
            }

            // Bullets toggle button
            let mut bul_r = self.formatbar_button_rect(FormatBarButton::Bullets);
            bul_r.y = formatbar_y + 3;
            if self.para_format.bullet {
                fill_px_rect(&mut buf, w, h, bul_r, toggle_bg);
                draw_rect_border(&mut buf, w, h, bul_r, toggle_bd);
            } else {
                draw_bevel_rect(&mut buf, w, h, bul_r, true);
            }
            for row in 0..3 {
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: bul_r.x + 4,
                        y: bul_r.y + 4 + row * 4,
                        w: 2,
                        h: 2,
                    },
                    black,
                );
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: bul_r.x + 8,
                        y: bul_r.y + 5 + row * 4,
                        w: 11,
                        h: 1,
                    },
                    black,
                );
            }

            y_cursor += 26;
        }

        // 3. Ruler Bar
        if self.ruler_visible {
            let ruler_r = PxRect {
                x: 0,
                y: y_cursor,
                w: width as i32,
                h: 22,
            };
            fill_px_rect(&mut buf, w, h, ruler_r, face);
            let track = PxRect {
                x: 8,
                y: y_cursor + 4,
                w: (width as i32 - 16).max(0),
                h: 14,
            };
            fill_px_rect(&mut buf, w, h, track, white);
            draw_rect_border(&mut buf, w, h, track, border_dk);
            // Draw inch ticks (96px per inch, 12px per 1/8 inch)
            let mut tick_x = track.x + 12;
            let mut step = 1i32;
            while tick_x < track.x + track.w - 4 {
                if step % 8 == 0 {
                    let inch_num = (step / 8).to_string();
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        tick_x - 3,
                        track.y + 2,
                        &inch_num,
                        black,
                        TextStyle::regular(9.0),
                        track.x + track.w,
                    );
                } else {
                    let th = if step % 4 == 0 { 6 } else { 3 };
                    fill_px_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: tick_x,
                            y: track.y + track.h - th - 1,
                            w: 1,
                            h: th,
                        },
                        border_dk,
                    );
                }
                tick_x += 12;
                step += 1;
            }
            // Tab stop markers
            for &twips in &self.para_format.tab_stops_twips {
                let tx = track.x + (twips / 15);
                if tx >= track.x && tx + 4 < track.x + track.w {
                    fill_px_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: tx,
                            y: track.y + track.h - 5,
                            w: 1,
                            h: 4,
                        },
                        black,
                    );
                    fill_px_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: tx,
                            y: track.y + track.h - 2,
                            w: 4,
                            h: 1,
                        },
                        black,
                    );
                }
            }
            // Left indent markers (top first-line downward triangle + bottom hanging upward triangle)
            let left_px = (track.x + (self.para_format.left_indent_twips / 15).max(0))
                .clamp(track.x + 4, (track.x + track.w - 12).max(track.x + 4));
            let marker_fill = [0xD4, 0xD0, 0xC8, 0xFF];
            let marker_edge = [0x40, 0x40, 0x40, 0xFF];
            for row in 0..5 {
                let half = 4 - row;
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: left_px - half, y: track.y + row, w: half * 2 + 1, h: 1 },
                    if row == 0 { marker_edge } else { marker_fill },
                );
                fill_px_rect(&mut buf, w, h, PxRect { x: left_px - half, y: track.y + row, w: 1, h: 1 }, marker_edge);
                fill_px_rect(&mut buf, w, h, PxRect { x: left_px + half, y: track.y + row, w: 1, h: 1 }, marker_edge);
            }
            for row in 0..5 {
                let half = row;
                let py = track.y + track.h - 5 + row;
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: left_px - half, y: py, w: half * 2 + 1, h: 1 },
                    if row == 4 { marker_edge } else { marker_fill },
                );
                fill_px_rect(&mut buf, w, h, PxRect { x: left_px - half, y: py, w: 1, h: 1 }, marker_edge);
                fill_px_rect(&mut buf, w, h, PxRect { x: left_px + half, y: py, w: 1, h: 1 }, marker_edge);
            }
            // Right indent marker (bottom upward triangle)
            let right_px = (track.x + track.w - 5 - (self.para_format.right_indent_twips / 15).max(0))
                .clamp(left_px + 8, (track.x + track.w - 5).max(left_px + 8));
            for row in 0..5 {
                let half = row;
                let py = track.y + track.h - 5 + row;
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: right_px - half, y: py, w: half * 2 + 1, h: 1 },
                    if row == 4 { marker_edge } else { marker_fill },
                );
                fill_px_rect(&mut buf, w, h, PxRect { x: right_px - half, y: py, w: 1, h: 1 }, marker_edge);
                fill_px_rect(&mut buf, w, h, PxRect { x: right_px + half, y: py, w: 1, h: 1 }, marker_edge);
            }
            y_cursor += 22;
        }

        // 4. RichEdit Document Surface
        let status_h = if self.statusbar_visible { 20 } else { 0 };
        let edit_r = PxRect {
            x: 0,
            y: y_cursor,
            w: width as i32,
            h: (height as i32 - y_cursor - status_h).max(0),
        };
        fill_px_rect(&mut buf, w, h, edit_r, white);
        draw_bevel_rect(&mut buf, w, h, edit_r, false);

        let left_indent_px = (self.para_format.left_indent_twips / 15).max(0);
        let right_indent_px = (self.para_format.right_indent_twips / 15).max(0);
        let bullet_pad = if self.para_format.bullet { 14 } else { 0 };
        let content_left = edit_r.x + 8 + left_indent_px + bullet_pad;
        let content_right = (edit_r.x + edit_r.w - 8 - right_indent_px).max(content_left + 16);
        let content_w = content_right - content_left;

        let text = &self.richedit_hwnd.text;
        let runs = self.effective_runs();
        let mut line_y = edit_r.y + 6;
        let mut line_start = 0usize;
        let mut caret_drawn = false;

        for raw_line in text.split('\n').chain(std::iter::once("")) {
            if line_start > text.len() {
                break;
            }
            let line = raw_line.trim_end_matches('\r');
            let line_end = line_start + line.len();

            if line_y + 12 > edit_r.y + edit_r.h - 2 {
                break;
            }

            // Collect segments on this line with their formatting
            let mut segs: Vec<(usize, usize, CharFormatState)> = Vec::new();
            for run in &runs {
                if run.end <= line_start || run.start >= line_end {
                    continue;
                }
                let s = run.start.max(line_start);
                let e = run.end.min(line_end);
                if s < e {
                    segs.push((s, e, run.format.clone()));
                }
            }
            if segs.is_empty() && line_start < line_end {
                segs.push((line_start, line_end, self.char_format.clone()));
            }

            let mut total_line_w = 0i32;
            let mut max_line_h = ((self.char_format.font_size_pt as i32) + 5).max(14);
            for (s, e, fmt) in &segs {
                let sz_px = (fmt.font_size_pt as f32 * 1.15).clamp(8.0, 48.0);
                let style = TextStyle::new(sz_px, fmt.bold, fmt.italic, is_mono_font(&fmt.font_name));
                total_line_w += measure_text_px(&text[*s..*e], style);
                max_line_h = max_line_h.max((sz_px as i32) + 4);
            }

            let mut draw_x = match self.para_format.alignment {
                ParaAlignment::Left => content_left,
                ParaAlignment::Center => content_left + ((content_w - total_line_w) / 2).max(0),
                ParaAlignment::Right => content_left + (content_w - total_line_w).max(0),
            };

            if self.para_format.bullet {
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: content_left - 10,
                        y: line_y + (max_line_h / 2) - 2,
                        w: 4,
                        h: 4,
                    },
                    black,
                );
            }

            for (s, e, fmt) in &segs {
                let sz_px = (fmt.font_size_pt as f32 * 1.15).clamp(8.0, 48.0);
                let style = TextStyle::new(sz_px, fmt.bold, fmt.italic, is_mono_font(&fmt.font_name));
                let seg_text = &text[*s..*e];
                let seg_w = measure_text_px(seg_text, style);

                // Selection highlight if this segment overlaps [sel_start..sel_end)
                let overlaps_sel =
                    self.sel_start < self.sel_end && *e > self.sel_start && *s < self.sel_end;
                let fg = if overlaps_sel {
                    fill_px_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: draw_x,
                            y: line_y,
                            w: seg_w.max(1),
                            h: max_line_h,
                        },
                        toggle_bd,
                    );
                    white
                } else {
                    rgb_to_rgba(fmt.color_rgb)
                };

                draw_text_rgba32(
                    &mut buf,
                    w,
                    draw_x,
                    line_y + 1,
                    seg_text,
                    fg,
                    style,
                    content_right,
                );

                if fmt.underline && seg_w > 0 {
                    fill_px_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: draw_x,
                            y: line_y + (sz_px as i32) + 1,
                            w: seg_w.min((content_right - draw_x).max(0)),
                            h: 1,
                        },
                        fg,
                    );
                }

                // Draw caret if collapsed inside this segment
                if !caret_drawn
                    && self.sel_start == self.sel_end
                    && self.sel_end >= *s
                    && self.sel_end <= *e
                {
                    let prefix_w = measure_text_px(&text[*s..self.sel_end], style);
                    fill_px_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: draw_x + prefix_w,
                            y: line_y,
                            w: 1,
                            h: max_line_h,
                        },
                        black,
                    );
                    caret_drawn = true;
                }

                draw_x += seg_w;
            }

            if !caret_drawn
                && self.sel_start == self.sel_end
                && self.sel_end >= line_start
                && self.sel_end <= line_end
            {
                fill_px_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: draw_x,
                        y: line_y,
                        w: 1,
                        h: max_line_h,
                    },
                    black,
                );
                caret_drawn = true;
            }

            line_y += max_line_h;
            let raw_end = line_start + raw_line.len();
            if raw_end >= text.len() {
                break;
            }
            line_start = raw_end + 1;
        }

        // 5. Status Bar
        if self.statusbar_visible {
            let sb_r = PxRect {
                x: 0,
                y: (height as i32 - 20).max(0),
                w: width as i32,
                h: 20,
            };
            fill_px_rect(&mut buf, w, h, sb_r, face);
            draw_bevel_rect(&mut buf, w, h, sb_r, false);
            draw_text_rgba32(
                &mut buf,
                w,
                sb_r.x + 6,
                sb_r.y + 4,
                &self.statusbar_hwnd.text,
                black,
                TextStyle::regular(11.0),
                (sb_r.w - 110).max(40),
            );
            let mode_tag = match self.doc_type {
                WordPadDocType::Rtf => "RTF",
                WordPadDocType::Text => "TXT",
                WordPadDocType::UnicodeText => "UNI",
                WordPadDocType::Word6 => "DOC",
                WordPadDocType::Write => "WRI",
            };
            let mod_mark = if self.modified { "*" } else { "" };
            let right_info = format!(
                "{}{} {}pt",
                mode_tag, mod_mark, self.char_format.font_size_pt
            );
            draw_text_rgba32(
                &mut buf,
                w,
                (sb_r.w - 96).max(6),
                sb_r.y + 4,
                &right_info,
                black,
                TextStyle::regular(10.0),
                sb_r.w - 4,
            );
        }

        // 6. Open Toolbar Dropdown Popups (drawn on top)
        if self.color_popup_open {
            let pop = self.color_popup_rect();
            fill_px_rect(&mut buf, w, h, pop, white);
            draw_rect_border(&mut buf, w, h, pop, border_dk);
            for idx in 0..17u32 {
                let cmd = ID_COLOR0 + idx;
                let row_r = PxRect {
                    x: pop.x + 2,
                    y: pop.y + 2 + (idx as i32) * 16,
                    w: pop.w - 4,
                    h: 15,
                };
                let rgb = color_menu_rgb(cmd).unwrap_or(0);
                if rgb == self.char_format.color_rgb && idx < 16 {
                    fill_px_rect(&mut buf, w, h, row_r, toggle_bg);
                }
                let sw = PxRect {
                    x: row_r.x + 3,
                    y: row_r.y + 2,
                    w: 12,
                    h: 11,
                };
                fill_px_rect(&mut buf, w, h, sw, rgb_to_rgba(rgb));
                draw_rect_border(&mut buf, w, h, sw, black);
                let name = load_string(cmd).unwrap_or("Color");
                draw_text_rgba32(
                    &mut buf,
                    w,
                    row_r.x + 20,
                    row_r.y + 2,
                    name,
                    black,
                    TextStyle::regular(10.0),
                    row_r.x + row_r.w - 2,
                );
            }
        } else if self.font_popup_open {
            let pop = self.font_popup_rect();
            fill_px_rect(&mut buf, w, h, pop, white);
            draw_rect_border(&mut buf, w, h, pop, border_dk);
            for (idx, &font) in FORMAT_BAR_FONTS.iter().enumerate() {
                let row_r = PxRect {
                    x: pop.x + 2,
                    y: pop.y + 2 + (idx as i32) * 16,
                    w: pop.w - 4,
                    h: 15,
                };
                if font == self.char_format.font_name {
                    fill_px_rect(&mut buf, w, h, row_r, toggle_bg);
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    row_r.x + 4,
                    row_r.y + 2,
                    font,
                    black,
                    TextStyle::regular(10.0),
                    row_r.x + row_r.w - 2,
                );
            }
        } else if self.size_popup_open {
            let pop = self.size_popup_rect();
            fill_px_rect(&mut buf, w, h, pop, white);
            draw_rect_border(&mut buf, w, h, pop, border_dk);
            for (idx, &sz) in FORMAT_BAR_FONT_SIZES.iter().enumerate() {
                let row_r = PxRect {
                    x: pop.x + 2,
                    y: pop.y + 2 + (idx as i32) * 15,
                    w: pop.w - 4,
                    h: 14,
                };
                if sz == self.char_format.font_size_pt {
                    fill_px_rect(&mut buf, w, h, row_r, toggle_bg);
                }
                let s = sz.to_string();
                draw_text_rgba32(
                    &mut buf,
                    w,
                    row_r.x + 4,
                    row_r.y + 1,
                    &s,
                    black,
                    TextStyle::regular(10.0),
                    row_r.x + row_r.w - 2,
                );
            }
        }

        buf
    }
}

fn push_rtf_char(
    out_text: &mut String,
    out_runs: &mut Vec<FormatRun>,
    ch: char,
    fmt: &CharFormatState,
) {
    let start = out_text.len();
    out_text.push(ch);
    let end = out_text.len();
    if let Some(last) = out_runs.last_mut() {
        if last.end == start && last.format == *fmt {
            last.end = end;
            return;
        }
    }
    out_runs.push(FormatRun {
        start,
        end,
        format: fmt.clone(),
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_wordpad_exe() {
        assert_eq!(ALL_DIALOGS.len(), 9);
        assert_eq!(DLG_FORMAT_PARA.controls.len(), 11);
        assert_eq!(DLG_FORMAT_TAB.controls.len(), 7);
        assert_eq!(DLG_PAGE_SETUP.controls.len(), 11);
        assert_eq!(DLG_DATEDIALOG.controls.len(), 4);
        assert_eq!(DLG_OPTIONS_UNITS.controls.len(), 6);
        assert_eq!(DLG_OPTIONS_WRAP.controls.len(), 9);
        assert_eq!(DLG_FILENEWDIALOG.controls.len(), 4);
        assert_eq!(DLG_DEFAULT_FORMAT.controls.len(), 1);
        assert_eq!(DLG_UNSUPPORTED_SAVE_FORMAT.controls.len(), 4);
        let total_ctrls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_ctrls, 57);

        assert_eq!(ALL_MENUS.len(), 7);
        assert_eq!(MENU_MAIN.len(), 6);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[0].children.len(), 14);
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[1].children.len(), 16);
        assert_eq!(MENU_MAIN[2].text, "&View");
        assert_eq!(MENU_MAIN[2].children.len(), 6);
        assert_eq!(MENU_MAIN[3].text, "&Insert");
        assert_eq!(MENU_MAIN[3].children.len(), 2);
        assert_eq!(MENU_MAIN[4].text, "F&ormat");
        assert_eq!(MENU_MAIN[4].children.len(), 4);
        assert_eq!(MENU_MAIN[5].text, "&Help");
        assert_eq!(MENU_MAIN[5].children.len(), 3);
        assert_eq!(MENU_COLOR_POPUP[0].children.len(), 17);
        assert_eq!(MENU_MISC[0].children.len(), 14);
        assert_eq!(MENU_TEXT_POPUP[0].children.len(), 13);

        assert_eq!(ALL_ACCELS.len(), 4);
        assert_eq!(ACCEL_4.len(), 23);
        assert_eq!(ACCEL_5.len(), 27);
        assert_eq!(ACCEL_6.len(), 8);
        assert_eq!(ACCEL_128.len(), 30);

        assert_eq!(STRINGS.len(), 186);
        assert_eq!(load_string(116), Some("Left"));
        assert_eq!(load_string(117), Some("Center"));
        assert_eq!(load_string(118), Some("Right"));
        assert_eq!(load_string(122), Some("Inches"));
        assert!(dialog_spec_by_name(IDD_DEFAULT_FORMAT_NAME).is_some());
        assert!(dialog_spec_by_name(IDD_UNSUPPORTED_SAVE_FORMAT_NAME).is_some());
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut wp = WinXpWordPadRecomp::default();
        assert_eq!(wp.toolbar_hwnd.control_id, ID_VIEW_TOOLBAR);
        assert_eq!(wp.formatbar_hwnd.control_id, ID_VIEW_FORMATBAR);
        assert_eq!(wp.statusbar_hwnd.control_id, ID_VIEW_STATUS_BAR);
        assert_eq!(wp.rulerbar_hwnd.control_id, ID_VIEW_RULER);
        assert_eq!(wp.richedit_hwnd.control_id, AFX_IDW_PANE_FIRST);

        for spec in ALL_DIALOGS {
            let tree = wp.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn wm_command_bars_formatting_and_dialogs() {
        let mut wp = WinXpWordPadRecomp::default();
        wp.open_document("letter.rtf", "Hello WordPad world");
        assert_eq!(wp.title, "letter.rtf - WordPad");

        // CMainFrame::OnBarCheck toggles
        assert!(wp.wm_command(ID_VIEW_TOOLBAR));
        assert!(!wp.toolbar_visible);
        assert!(!wp.toolbar_hwnd.visible);
        assert!(wp.wm_command(ID_VIEW_FORMATBAR));
        assert!(!wp.formatbar_visible);
        assert!(wp.wm_command(ID_VIEW_RULER));
        assert!(!wp.ruler_visible);
        assert!(wp.wm_command(ID_VIEW_STATUS_BAR));
        assert!(!wp.statusbar_visible);
        assert!(wp.wm_command(ID_VIEW_TOOLBAR));
        assert!(wp.toolbar_visible);

        // Character & paragraph formatting
        assert!(wp.wm_command(ID_CHAR_BOLD));
        assert!(wp.wm_command(ID_CHAR_ITALIC));
        assert!(wp.wm_command(ID_CHAR_UNDERLINE));
        assert!(wp.char_format.bold && wp.char_format.italic && wp.char_format.underline);
        assert!(wp.wm_command(ID_COLOR9)); // Red
        assert_eq!(wp.char_format.color_rgb, 0xFF0000);
        assert!(wp.wm_command(ID_COLOR16)); // Automatic
        assert_eq!(wp.char_format.color_rgb, 0x000000);
        assert!(wp.wm_command(ID_PARA_CENTER));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Center);
        assert!(wp.wm_command(ID_INSERT_BULLET));
        assert!(wp.para_format.bullet);

        // Format Paragraph dialog (IDD_FORMAT_PARA = 143)
        assert!(wp.wm_command(ID_FORMAT_PARAGRAPH));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_FORMAT_PARA);
        let dlg = wp.active_dialog_mut().unwrap();
        assert!(dlg.set_dlg_item_text(IDC_EDIT_LEFT, "720"));
        assert!(dlg.set_dlg_item_text(IDC_EDIT_RIGHT, "360"));
        assert!(dlg.set_dlg_item_text(IDC_EDIT_FIRST_LINE, "180"));
        assert!(dlg.set_dlg_item_text(IDC_COMBO_ALIGNMENT, "Right"));
        assert!(wp.dlg_command(IDOK));
        assert_eq!(wp.para_format.left_indent_twips, 720);
        assert_eq!(wp.para_format.right_indent_twips, 360);
        assert_eq!(wp.para_format.first_line_indent_twips, 180);
        assert_eq!(wp.para_format.alignment, ParaAlignment::Right);

        // Format Tabs dialog (IDD_FORMAT_TAB = 145)
        assert!(wp.wm_command(ID_FORMAT_TABS));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_FORMAT_TAB);
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_COMBO_TABSTOPS, "1440");
        assert!(wp.dlg_command(IDC_BUTTON_SET));
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_COMBO_TABSTOPS, "720");
        assert!(wp.dlg_command(IDC_BUTTON_SET));
        assert_eq!(wp.para_format.tab_stops_twips, vec![720, 1440]);
        assert!(wp.dlg_command(IDC_BUTTON_CLEAR));
        assert_eq!(wp.para_format.tab_stops_twips, vec![1440]);
        assert!(wp.dlg_command(IDC_BUTTON_CLEARALL));
        assert!(wp.para_format.tab_stops_twips.is_empty());
        assert!(wp.dlg_command(IDOK));

        // Page Setup dialog (IDD_PAGE_SETUP = 150)
        assert!(wp.wm_command(ID_PAGE_SETUP));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_PAGE_SETUP);
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_EDIT_TM, "0.75\"");
        assert!(wp.dlg_command(IDOK));
        assert_eq!(wp.page_margins.top, "0.75\"");

        // Insert Date and Time dialog (IDD_DATEDIALOG = 151)
        wp.set_selection(wp.text().len(), wp.text().len());
        assert!(wp.wm_command(ID_INSERT_DATE_TIME));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_DATEDIALOG);
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_DATEDIALOG_LIST, " 2026-12-14");
        assert!(wp.dlg_command(IDOK));
        assert!(wp.text().ends_with(" 2026-12-14"));

        // Options Units dialog (IDD_OPTIONS_UNITS = 158)
        assert!(wp.wm_command(ID_VIEW_OPTIONS));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_OPTIONS_UNITS);
        for c in &mut wp.active_dialog_mut().unwrap().children {
            if c.control_id == IDC_UNITS_IN {
                c.checked = false;
            } else if c.control_id == IDC_UNITS_CM {
                c.checked = true;
            }
        }
        assert!(wp.dlg_command(IDOK));
        assert_eq!(wp.measurement_unit, MeasurementUnit::Centimeters);
    }

    #[test]
    fn edit_commands_accelerators_and_render() {
        let mut wp = WinXpWordPadRecomp::default();
        wp.open_document("notes.rtf", "alpha beta gamma");

        // Find + Cut + Undo + Paste
        wp.search_query = "beta".to_string();
        assert!(wp.wm_command(ID_EDIT_FIND));
        assert_eq!(&wp.text()[wp.sel_start..wp.sel_end], "beta");
        assert!(wp.wm_command(ID_EDIT_CUT));
        assert_eq!(wp.clipboard, "beta");
        assert!(!wp.text().contains("beta"));
        assert!(wp.wm_command(ID_EDIT_UNDO));
        assert!(wp.text().contains("beta"));

        // Replace
        wp.replace_text = "BETA".to_string();
        assert!(wp.wm_command(ID_EDIT_REPLACE));
        assert!(wp.text().contains("BETA"));

        // Pen keystrokes & Select All
        wp.set_selection(wp.text().len(), wp.text().len());
        assert!(wp.wm_command(ID_PEN_SPACE));
        assert!(wp.wm_command(ID_PEN_PERIOD));
        assert!(wp.text().ends_with(" ."));
        assert!(wp.wm_command(ID_PEN_BACKSPACE));
        assert!(wp.text().ends_with(' '));
        assert!(wp.wm_command(ID_EDIT_SELECT_ALL));
        assert_eq!((wp.sel_start, wp.sel_end), (0, wp.text().len()));

        // File New dialog (IDD_FILENEWDIALOG = 160)
        assert!(wp.wm_command(ID_FILE_NEW));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_FILENEWDIALOG);
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FILENEW_LIST, "Unicode Text Document");
        assert!(wp.dlg_command(IDOK));
        assert_eq!(wp.doc_type, WordPadDocType::UnicodeText);
        assert_eq!(wp.text(), "");

        // Accelerator translation (Ctrl+B -> ID_CHAR_BOLD, Ctrl+A -> ID_EDIT_SELECT_ALL)
        assert_eq!(wp.translate_accelerator(0x0B, 0x0042), Some(ID_CHAR_BOLD as u16));
        assert_eq!(
            wp.translate_accelerator(0x0B, 0x0041),
            Some(ID_EDIT_SELECT_ALL as u16)
        );

        // Save, Exit, and RGBA32 render
        assert!(wp.wm_command(ID_FILE_SAVE));
        assert!(!wp.modified);
        assert!(wp.wm_command(ID_APP_EXIT));
        assert!(wp.exit_requested);
        let fb = wp.render_rgba32(320, 200);
        assert_eq!(fb.len(), 320 * 200 * 4);
    }

    #[test]
    fn formatting_toolbar_live_clicks_and_per_run_styles() {
        let mut wp = WinXpWordPadRecomp::new(0x0004_0000, 640, 480);
        wp.open_document("report.rtf", "Hello WordPad formatting");

        // Select "WordPad" (bytes 6..13) and click Bold, Italic, Underline on the FormatBar
        wp.set_selection(6, 13);
        let bold_r = wp.formatbar_button_rect(FormatBarButton::Bold);
        let italic_r = wp.formatbar_button_rect(FormatBarButton::Italic);
        let ul_r = wp.formatbar_button_rect(FormatBarButton::Underline);
        assert_eq!(
            wp.hit_test_formatbar(bold_r.x + 4, bold_r.y + 4),
            Some(FormatBarButton::Bold)
        );
        assert!(wp.mouse_down(bold_r.x + 4, bold_r.y + 4));
        assert!(wp.mouse_down(italic_r.x + 4, italic_r.y + 4));
        assert!(wp.mouse_down(ul_r.x + 4, ul_r.y + 4));

        // Only bytes 6..13 should have bold+italic+underline
        assert!(!wp.format_at(0).bold);
        let mid = wp.format_at(6);
        assert!(mid.bold && mid.italic && mid.underline);
        assert!(!wp.format_at(14).bold);

        // Open Font dropdown via click and pick index 2 ("Courier New")
        let font_r = wp.formatbar_button_rect(FormatBarButton::FontCombo);
        assert!(wp.mouse_down(font_r.x + 8, font_r.y + 6));
        assert!(wp.font_popup_open);
        let font_pop = wp.font_popup_rect();
        assert!(wp.mouse_down(font_pop.x + 10, font_pop.y + 2 + 2 * 16 + 4));
        assert!(!wp.font_popup_open);
        assert_eq!(wp.char_format.font_name, "Courier New");
        assert_eq!(wp.format_at(6).font_name, "Courier New");
        assert_eq!(wp.format_at(0).font_name, "Times New Roman");

        // Open Font Size dropdown via click and pick index 6 (16pt)
        let size_r = wp.formatbar_button_rect(FormatBarButton::SizeCombo);
        assert!(wp.mouse_down(size_r.x + 8, size_r.y + 6));
        assert!(wp.size_popup_open);
        let size_pop = wp.size_popup_rect();
        assert!(wp.mouse_down(size_pop.x + 8, size_pop.y + 2 + 6 * 15 + 4));
        assert!(!wp.size_popup_open);
        assert_eq!(wp.char_format.font_size_pt, 16);
        assert_eq!(wp.format_at(6).font_size_pt, 16);

        // Open Color dropdown via click and pick Red (ID_COLOR9, row 9)
        let col_r = wp.formatbar_button_rect(FormatBarButton::Color);
        assert!(wp.mouse_down(col_r.x + 5, col_r.y + 5));
        assert!(wp.color_popup_open);
        let col_pop = wp.color_popup_rect();
        assert!(wp.mouse_down(col_pop.x + 10, col_pop.y + 2 + 9 * 16 + 4));
        assert!(!wp.color_popup_open);
        assert_eq!(wp.char_format.color_rgb, 0xFF0000);
        assert_eq!(wp.format_at(6).color_rgb, 0xFF0000);

        // Alignment & Bullets via toolbar clicks
        let center_r = wp.formatbar_button_rect(FormatBarButton::AlignCenter);
        let right_r = wp.formatbar_button_rect(FormatBarButton::AlignRight);
        let left_r = wp.formatbar_button_rect(FormatBarButton::AlignLeft);
        let bullet_r = wp.formatbar_button_rect(FormatBarButton::Bullets);
        assert!(wp.mouse_down(center_r.x + 4, center_r.y + 4));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Center);
        assert!(wp.mouse_down(right_r.x + 4, right_r.y + 4));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Right);
        assert!(wp.mouse_down(left_r.x + 4, left_r.y + 4));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Left);
        assert!(wp.mouse_down(bullet_r.x + 4, bullet_r.y + 4));
        assert!(wp.para_format.bullet);
    }

    #[test]
    fn rtf_and_txt_open_save_hooks_roundtrip() {
        let store = Arc::new(MemoryFileHook::new());
        let mut wp = WinXpWordPadRecomp::default();
        wp.set_file_hook(store.clone());

        wp.open_document("memo.rtf", "Title\nBody {escaped} \\ok");
        wp.set_selection(0, 5);
        wp.wm_command(ID_CHAR_BOLD);
        wp.set_font_name("Arial");
        wp.set_font_size(18);
        wp.wm_command(ID_COLOR12); // Blue
        wp.wm_command(ID_PARA_CENTER);
        wp.wm_command(ID_INSERT_BULLET);
        wp.para_format.left_indent_twips = 360;
        wp.para_format.tab_stops_twips = vec![720, 1440];

        // Save via WM_COMMAND(ID_FILE_SAVE) -> triggers MemoryFileHook::on_save
        assert!(wp.wm_command(ID_FILE_SAVE));
        assert!(!wp.modified);
        assert!(store.contains("memo.rtf"));
        let saved_rtf = String::from_utf8(store.get("memo.rtf").unwrap()).unwrap();
        assert!(saved_rtf.starts_with("{\\rtf1"));
        assert!(saved_rtf.contains("\\qc"));
        assert!(saved_rtf.contains("\\fs36"));
        assert!(saved_rtf.contains("\\b"));

        // Re-open in a fresh instance via hook and verify full formatting roundtrip
        let mut wp2 = WinXpWordPadRecomp::default();
        wp2.set_file_hook(store.clone());
        let kind = wp2.open_via_hook("memo.rtf").expect("open RTF via hook");
        assert_eq!(kind, WordPadDocType::Rtf);
        assert_eq!(wp2.text(), "Title\nBody {escaped} \\ok");
        assert_eq!(wp2.para_format.alignment, ParaAlignment::Center);
        assert!(wp2.para_format.bullet);
        assert_eq!(wp2.para_format.left_indent_twips, 360);
        assert_eq!(wp2.para_format.tab_stops_twips, vec![720, 1440]);
        let title_fmt = wp2.format_at(0);
        assert!(title_fmt.bold);
        assert_eq!(title_fmt.font_name, "Arial");
        assert_eq!(title_fmt.font_size_pt, 18);
        assert_eq!(title_fmt.color_rgb, 0x0000FF);
        let body_fmt = wp2.format_at(6);
        assert!(!body_fmt.bold);
        assert_eq!(body_fmt.font_size_pt, 10);

        // Save As plain TXT via hook and reopen via WM_COMMAND(ID_FILE_OPEN) + pending_open_path
        let written = wp2.save_via_hook(Some("plain.txt")).expect("save TXT");
        assert!(written > 0);
        assert_eq!(wp2.doc_type, WordPadDocType::Text);
        let mut wp3 = WinXpWordPadRecomp::default();
        wp3.set_file_hook(store.clone());
        wp3.pending_open_path = Some("plain.txt".to_string());
        assert!(wp3.wm_command(ID_FILE_OPEN));
        assert_eq!(wp3.doc_type, WordPadDocType::Text);
        assert_eq!(wp3.text(), "Title\nBody {escaped} \\ok");

        // Unicode UTF-16LE TXT roundtrip
        wp3.doc_type = WordPadDocType::UnicodeText;
        let uni_bytes = wp3.save_bytes();
        assert!(uni_bytes.starts_with(&[0xFF, 0xFE]));
        let mut wp4 = WinXpWordPadRecomp::default();
        assert_eq!(
            wp4.open_bytes("uni.txt", &uni_bytes).unwrap(),
            WordPadDocType::UnicodeText
        );
        assert_eq!(wp4.text(), "Title\nBody {escaped} \\ok");

        // Missing file surfaces error in last_io_error
        assert!(wp3.open_via_hook("missing.rtf").is_err());
        assert!(wp3.last_io_error.is_some());
    }

    #[test]
    fn keyboard_shortcuts_undo_and_rgba32_visual_updates() {
        let mut wp = WinXpWordPadRecomp::new(0x0005_0000, 480, 320);
        wp.open_document("live.rtf", "Hello");
        wp.set_selection(5, 5);
        assert!(wp.char_input(' '));
        assert!(wp.key_down(0x42, true, false, false)); // Ctrl+B -> Bold on
        assert!(wp.char_format.bold);
        assert!(wp.char_input('X'));
        assert!(wp.char_input('P'));
        assert_eq!(wp.text(), "Hello XP");
        assert!(wp.format_at(6).bold);

        // Ctrl+Z undoes last char_input
        assert!(wp.key_down(0x5A, true, false, false));
        assert_eq!(wp.text(), "Hello X");

        // Non-stub commands: print, about, delayed invalidate, bar relayout
        assert!(wp.wm_command(ID_FILE_PRINT));
        assert_eq!(wp.print_count, 1);
        assert!(wp.wm_command(ID_APP_ABOUT));
        assert!(wp.statusbar_hwnd.text.contains("WordPad"));
        assert!(wp.wm_command(ID_DELAYED_INVALIDATE));
        assert_eq!(wp.invalidate_count, 1);

        let before_y = wp.richedit_hwnd.rect.y;
        assert!(wp.wm_command(ID_VIEW_RULER));
        assert!(wp.richedit_hwnd.rect.y < before_y);
        assert!(wp.wm_command(ID_VIEW_RULER));
        assert_eq!(wp.richedit_hwnd.rect.y, before_y);

        // Render before and after opening the color popup and verify frame pixels change
        let fb_normal = wp.render_rgba32(480, 320);
        assert!(wp.wm_command(ID_CHAR_COLOR));
        assert!(wp.color_popup_open);
        let fb_popup = wp.render_rgba32(480, 320);
        assert_ne!(fb_normal, fb_popup);

        // Escape dismisses popup
        assert!(wp.key_down(0x1B, false, false, false));
        assert!(!wp.color_popup_open);
    }

    #[test]
    fn wordpad_formatting_font_alignment_ruler_and_rgba32_frame_diffs() {
        let mut wp = WinXpWordPadRecomp::new(0x5000, 640, 360);
        assert!(wp.ruler_visible);
        let base_frame = wp.render_rgba32(640, 360);

        // Verify ruler tick pixels are rendered inside the ruler bar track.
        let ruler_y = wp.rulerbar_hwnd.rect.y as usize;
        let ruler_slice = &base_frame[ruler_y * 640 * 4..(ruler_y + 22) * 640 * 4];
        let ruler_unique: std::collections::BTreeSet<[u8; 4]> = ruler_slice
            .chunks_exact(4)
            .map(|c| [c[0], c[1], c[2], c[3]])
            .collect();
        assert!(ruler_unique.len() >= 3, "ruler must render track, border, and inch ticks");

        // Click inside editor and type text.
        assert!(wp.mouse_down(wp.richedit_hwnd.rect.x + 16, wp.richedit_hwnd.rect.y + 12));
        for ch in "Rich Text".chars() {
            assert!(wp.char_input(ch));
        }
        assert_eq!(wp.text(), "Rich Text");
        let plain_frame = wp.render_rgba32(640, 360);
        assert_ne!(base_frame, plain_frame, "typing must update WordPad RGBA32 frame");

        // Select all and toggle Bold, Italic, Underline via format bar clicks.
        assert!(wp.key_down(0x41, true, false, false)); // Ctrl+A
        let bold_r = wp.formatbar_button_rect(FormatBarButton::Bold);
        assert!(wp.mouse_down(bold_r.x + 4, bold_r.y + 4));
        assert!(wp.char_format.bold);
        let bold_frame = wp.render_rgba32(640, 360);
        assert_ne!(plain_frame, bold_frame, "Bold toggle must update RGBA32 frame");

        let italic_r = wp.formatbar_button_rect(FormatBarButton::Italic);
        assert!(wp.mouse_down(italic_r.x + 4, italic_r.y + 4));
        assert!(wp.char_format.italic);

        let ul_r = wp.formatbar_button_rect(FormatBarButton::Underline);
        assert!(wp.mouse_down(ul_r.x + 4, ul_r.y + 4));
        assert!(wp.char_format.underline);
        let biu_frame = wp.render_rgba32(640, 360);
        assert_ne!(bold_frame, biu_frame, "Italic + Underline must update RGBA32 frame");

        // Open Font Family dropdown and select Courier New, then Size dropdown and select 18 pt.
        let font_r = wp.formatbar_button_rect(FormatBarButton::FontCombo);
        assert!(wp.mouse_down(font_r.x + 8, font_r.y + 8));
        assert!(wp.font_popup_open);
        let font_pop = wp.font_popup_rect();
        assert!(wp.mouse_down(font_pop.x + 8, font_pop.y + 2 + 16 * 2 + 4));
        assert!(!wp.font_popup_open);
        let font_frame = wp.render_rgba32(640, 360);
        assert_ne!(biu_frame, font_frame, "font family change must update RGBA32 frame");

        let size_r = wp.formatbar_button_rect(FormatBarButton::SizeCombo);
        assert!(wp.mouse_down(size_r.x + 8, size_r.y + 8));
        assert!(wp.size_popup_open);
        let size_pop = wp.size_popup_rect();
        assert!(wp.mouse_down(size_pop.x + 8, size_pop.y + 2 + 15 * 6 + 4));
        assert!(!wp.size_popup_open);
        let size_frame = wp.render_rgba32(640, 360);
        assert_ne!(font_frame, size_frame, "font size change must update RGBA32 frame");

        // Alignment Left -> Center -> Right via format bar clicks.
        let center_r = wp.formatbar_button_rect(FormatBarButton::AlignCenter);
        assert!(wp.mouse_down(center_r.x + 4, center_r.y + 4));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Center);
        let center_frame = wp.render_rgba32(640, 360);
        assert_ne!(size_frame, center_frame, "Center alignment must update RGBA32 frame");

        let right_r = wp.formatbar_button_rect(FormatBarButton::AlignRight);
        assert!(wp.mouse_down(right_r.x + 4, right_r.y + 4));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Right);
        let right_frame = wp.render_rgba32(640, 360);
        assert_ne!(center_frame, right_frame, "Right alignment must update RGBA32 frame");

        let left_r = wp.formatbar_button_rect(FormatBarButton::AlignLeft);
        assert!(wp.mouse_down(left_r.x + 4, left_r.y + 4));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Left);
    }
}

