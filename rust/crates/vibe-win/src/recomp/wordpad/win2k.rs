//! Reassembled Windows 2000/XP WordPad (`wordpad.exe`, 185104 bytes, x86, entry 0x178A0).
//!
//! All 8 `RT_DIALOG` templates (53 controls), all 7 `RT_MENU` trees (res IDs 4, 5, 6, 128,
//! 142, 151, 152), all 4 `RT_ACCELERATOR` tables (res IDs 4, 5, 6, 128; 88 entries), and all
//! 187 `RT_STRING` entries are embedded verbatim from the authentic Windows PE `.rsrc` section.
//!
//! Entry and MFC 4.2 (`MFC42u.dll`) dispatch addresses verified via IDA Pro:
//! - `start` (`0x10178A0`) -> `wWinMain` (`0x1017ECE`) -> `AfxWinMain` (`0x1017F24`)
//! - `CWordPadApp::InitInstance` (`0x1011FF2`), message map (`0x1005788`)
//! - `CMainFrame::PreCreateWindow` (`0x100DC10`), message map (`0x1004998`)
//! - `CWordPadDoc` message map (`0x1006028`)
//! - `CWordPadView` message map (`0x1006358`)

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "wordpad.exe";
pub const PE_IMAGE_BYTES: usize = 185_104;
pub const PE_ENTRY_RVA: u32 = 0x178A0;
pub const PE_IMAGE_BASE: u32 = 0x0100_0000;

// Authentic wordpad.exe WM_COMMAND identifiers (Menus 4/5/6/128/142/151/152 and MFC message maps).
pub const ID_FILE_NEW: u32 = 57600;
pub const ID_FILE_OPEN: u32 = 57601;
pub const ID_FILE_SAVE: u32 = 57603;
pub const ID_FILE_SAVE_AS: u32 = 57604;
pub const ID_FILE_PRINT: u32 = 57607;
pub const ID_FILE_PRINT_DIRECT: u32 = 57608;
pub const ID_FILE_PRINT_PREVIEW: u32 = 57609;
pub const ID_FILE_UPDATE: u32 = 57610;
pub const ID_FILE_SEND_MAIL: u32 = 57612;
pub const ID_FILE_MRU_FILE1: u32 = 57616;
pub const ID_APP_ABOUT: u32 = 57664;
pub const ID_APP_EXIT: u32 = 57665;
pub const ID_HELP_TOPICS: u32 = 57666;
pub const ID_CONTEXT_HELP: u32 = 57669;
pub const ID_HELP_FINDER: u32 = 57670;
pub const ID_NEXT_PANE: u32 = 57680;
pub const ID_PREV_PANE: u32 = 57681;

pub const ID_EDIT_CLEAR: u32 = 57632;
pub const ID_EDIT_COPY: u32 = 57634;
pub const ID_EDIT_CUT: u32 = 57635;
pub const ID_EDIT_FIND: u32 = 57636;
pub const ID_EDIT_PASTE: u32 = 57637;
pub const ID_EDIT_PASTE_SPECIAL: u32 = 57639;
pub const ID_EDIT_FIND_NEXT: u32 = 57640;
pub const ID_EDIT_REPLACE: u32 = 57641;
pub const ID_EDIT_SELECT_ALL: u32 = 57642;
pub const ID_EDIT_UNDO: u32 = 57643;
pub const ID_FORMAT_FONT: u32 = 57696;

pub const ID_OLE_INSERT_NEW: u32 = 57856;
pub const ID_OLE_EDIT_LINKS: u32 = 57857;
pub const ID_OLE_EDIT_PROPERTIES: u32 = 57860;
pub const ID_OLE_VERB_FIRST: u32 = 57872;

pub const ID_VIEW_TOOLBAR: u32 = 59392;
pub const ID_VIEW_STATUS_BAR: u32 = 59393;
pub const ID_VIEW_FORMATBAR: u32 = 59396;
pub const ID_VIEW_RULER: u32 = 59397;

pub const ID_CANCEL_EDIT_CNTR: u32 = 32768;
pub const ID_CANCEL_EDIT_SRVR: u32 = 32769;
pub const ID_PAGE_SETUP: u32 = 32771;
pub const ID_VIEW_OPTIONS: u32 = 32776;
pub const ID_INSERT_BULLET: u32 = 32777;
pub const ID_INSERT_DATE_TIME: u32 = 32778;
pub const ID_FORMAT_PARAGRAPH: u32 = 32780;
pub const ID_FORMAT_TABS: u32 = 32781;

// Menu 142 (COLOR_POPUP) color command range: Black..White + Automatic.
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
pub const ID_OLE_VERB_POPUP: u32 = 32811;
pub const ID_PEN_TOGGLE: u32 = 32812;
pub const ID_PEN_LENS: u32 = 32813;
pub const ID_PEN_TAB: u32 = 32814;

// Main window child control IDs (AFX_IDW_PANE_FIRST and control bars).
pub const ID_RICHEDIT_VIEW: u32 = 59648;
pub const ID_TOOLBAR_CTRL: u32 = 59392;
pub const ID_STATUSBAR_CTRL: u32 = 59393;
pub const ID_FORMATBAR_CTRL: u32 = 59396;
pub const ID_RULERBAR_CTRL: u32 = 59397;

// Dialog resource IDs.
pub const IDD_FORMAT_PARA: u32 = 143;
pub const IDD_FORMAT_TAB: u32 = 145;
pub const IDD_PAGE_SETUP_DIALOG: u32 = 150;
pub const IDD_DATEDIALOG: u32 = 151;
pub const IDD_OPTIONS_UNITS: u32 = 158;
pub const IDD_OPTIONS_WRAP: u32 = 159;
pub const IDD_FILENEWDIALOG: u32 = 160;
pub const IDD_DEFAULT_FORMAT_NUMERIC: u32 = 0;
pub const IDD_DEFAULT_FORMAT_NAME: &str = "DEFAULTFORMATDIALOG";

// Dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// IDD_FORMAT_PARA (143)
pub const IDC_PARA_LEFT: u32 = 1000;
pub const IDC_PARA_RIGHT: u32 = 1001;
pub const IDC_PARA_FIRST_LINE: u32 = 1002;
pub const IDC_PARA_ALIGNMENT: u32 = 111;

// IDD_FORMAT_TAB (145)
pub const IDC_TAB_COMBO: u32 = 1019;
pub const IDC_TAB_SET: u32 = 1005;
pub const IDC_TAB_CLEAR: u32 = 1006;
pub const IDC_TAB_CLEARALL: u32 = 1007;

// IDD_PAGE_SETUP_DIALOG (150)
pub const IDC_MARGIN_TOP: u32 = 1016;
pub const IDC_MARGIN_BOTTOM: u32 = 1005;
pub const IDC_MARGIN_LEFT: u32 = 1006;
pub const IDC_MARGIN_RIGHT: u32 = 1007;

// IDD_DATEDIALOG (151) and IDD_FILENEWDIALOG (160)
pub const IDC_LISTBOX: u32 = 1018;

// IDD_OPTIONS_UNITS (158)
pub const IDC_UNITS_IN: u32 = 1024;
pub const IDC_UNITS_CM: u32 = 1025;
pub const IDC_UNITS_PT: u32 = 1026;
pub const IDC_UNITS_PI: u32 = 1027;
pub const IDC_WORDSEL: u32 = 1029;

// IDD_OPTIONS_WRAP (159)
pub const IDC_WRAP_RULER: u32 = 1025;
pub const IDC_WRAP_WINDOW: u32 = 1026;
pub const IDC_WRAP_NONE: u32 = 1027;
pub const IDC_CHECK_TOOLBAR: u32 = 1028;
pub const IDC_CHECK_FORMATBAR: u32 = 1029;
pub const IDC_CHECK_RULERBAR: u32 = 1030;
pub const IDC_CHECK_STATUSBAR: u32 = 1031;

// DEFAULTFORMATDIALOG (0)
pub const IDC_DEFAULT_FORMAT: u32 = 1033;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_HSCROLL: u32 = 0x0010_0000;
const ES_MULTILINE: u32 = 0x0004;
const ES_AUTOVSCROLL: u32 = 0x0040;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_NOHIDESEL: u32 = 0x0100;
const ES_SAVESEL: u32 = 0x8000;
const SBARS_SIZEGRIP: u32 = 0x0100;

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
    res_id: IDD_FORMAT_PARA,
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
    res_id: IDD_FORMAT_TAB,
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
    res_id: IDD_PAGE_SETUP_DIALOG,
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

pub const DLG_DATE_TIME_CONTROLS: &[RecompControlSpec] = &[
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

pub const DLG_DATE_TIME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DATEDIALOG,
    title: "Date and Time",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 185,
    cy: 112,
    controls: DLG_DATE_TIME_CONTROLS,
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
    res_id: IDD_OPTIONS_UNITS,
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
    res_id: IDD_OPTIONS_WRAP,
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

pub const DLG_FILE_NEW_CONTROLS: &[RecompControlSpec] = &[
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

pub const DLG_FILE_NEW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FILENEWDIALOG,
    title: "New",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 185,
    cy: 112,
    controls: DLG_FILE_NEW_CONTROLS,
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
    res_id: IDD_DEFAULT_FORMAT_NUMERIC,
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

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_FORMAT_PARA,
    DLG_FORMAT_TAB,
    DLG_PAGE_SETUP,
    DLG_DATE_TIME,
    DLG_OPTIONS_UNITS,
    DLG_OPTIONS_WRAP,
    DLG_FILE_NEW,
    DLG_DEFAULT_FORMAT,
];

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().find(|d| d.res_id == res_id)
}

pub const MENU_SRVR_IP: &[RecompMenuItem] = &[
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

pub const MENU_SRVR_EMB: &[RecompMenuItem] = &[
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

pub const MENU_CNTR_IP: &[RecompMenuItem] = &[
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

pub const MENU_MAIN: &[RecompMenuItem] = &[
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

pub const MENU_COLOR_POPUP: &[RecompMenuItem] = &[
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

pub const MENU_MISC: &[RecompMenuItem] = &[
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

pub const MENU_TEXT_POPUP: &[RecompMenuItem] = &[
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

pub const ALL_MENUS: &[(u32, &'static [RecompMenuItem])] = &[
    (4, MENU_SRVR_IP),
    (5, MENU_SRVR_EMB),
    (6, MENU_CNTR_IP),
    (128, MENU_MAIN),
    (142, MENU_COLOR_POPUP),
    (151, MENU_MISC),
    (152, MENU_TEXT_POPUP),
];

pub fn menu_spec(res_id: u32) -> Option<&'static [RecompMenuItem]> {
    ALL_MENUS.iter().find(|(id, _)| *id == res_id).map(|(_, m)| *m)
}

pub const ACCEL_SRVR_IP: &[RecompAccel] = &[
    RecompAccel { virt: 0x0B, key: 0x0041, cmd: 57642 },
    RecompAccel { virt: 0x0B, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x0F, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x0B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x0B, key: 0x0045, cmd: 32804 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 57636 },
    RecompAccel { virt: 0x0B, key: 0x0048, cmd: 57641 },
    RecompAccel { virt: 0x0B, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x0F, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x0B, key: 0x004C, cmd: 32803 },
    RecompAccel { virt: 0x0B, key: 0x0052, cmd: 32805 },
    RecompAccel { virt: 0x0B, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x0F, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x0B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x13, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x07, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x03, key: 0x001B, cmd: 32769 },
    RecompAccel { virt: 0x07, key: 0x0070, cmd: 57669 },
    RecompAccel { virt: 0x0B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x07, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x13, key: 0x000D, cmd: 57860 },
    RecompAccel { virt: 0x0B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x8B, key: 0x005A, cmd: 57643 },
];

pub const ACCEL_SRVR_EMB: &[RecompAccel] = &[
    RecompAccel { virt: 0x0B, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x0F, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x0B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x0B, key: 0x0045, cmd: 32804 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 57636 },
    RecompAccel { virt: 0x0B, key: 0x0048, cmd: 57641 },
    RecompAccel { virt: 0x0B, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x0F, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x0B, key: 0x004C, cmd: 32803 },
    RecompAccel { virt: 0x0B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x0B, key: 0x0052, cmd: 32805 },
    RecompAccel { virt: 0x0B, key: 0x0053, cmd: 57610 },
    RecompAccel { virt: 0x0B, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x0F, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x0B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x13, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x07, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x03, key: 0x001B, cmd: 32768 },
    RecompAccel { virt: 0x07, key: 0x0070, cmd: 57669 },
    RecompAccel { virt: 0x03, key: 0x0072, cmd: 57640 },
    RecompAccel { virt: 0x03, key: 0x0075, cmd: 57680 },
    RecompAccel { virt: 0x07, key: 0x0075, cmd: 57681 },
    RecompAccel { virt: 0x0B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x07, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x13, key: 0x000D, cmd: 57860 },
    RecompAccel { virt: 0x0B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x8B, key: 0x005A, cmd: 57643 },
];

pub const ACCEL_CNTR_IP: &[RecompAccel] = &[
    RecompAccel { virt: 0x0B, key: 0x004E, cmd: 57600 },
    RecompAccel { virt: 0x0B, key: 0x004F, cmd: 57601 },
    RecompAccel { virt: 0x0B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x0B, key: 0x0053, cmd: 57603 },
    RecompAccel { virt: 0x03, key: 0x001B, cmd: 32768 },
    RecompAccel { virt: 0x07, key: 0x0070, cmd: 57669 },
    RecompAccel { virt: 0x03, key: 0x0075, cmd: 57680 },
    RecompAccel { virt: 0x87, key: 0x0075, cmd: 57681 },
];

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x0B, key: 0x0041, cmd: 57642 },
    RecompAccel { virt: 0x0B, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x0F, key: 0x0042, cmd: 32799 },
    RecompAccel { virt: 0x0B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x0B, key: 0x0045, cmd: 32804 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 57636 },
    RecompAccel { virt: 0x0B, key: 0x0048, cmd: 57641 },
    RecompAccel { virt: 0x0B, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x0F, key: 0x0049, cmd: 32800 },
    RecompAccel { virt: 0x0B, key: 0x004C, cmd: 32803 },
    RecompAccel { virt: 0x0B, key: 0x004E, cmd: 57600 },
    RecompAccel { virt: 0x0B, key: 0x004F, cmd: 57601 },
    RecompAccel { virt: 0x0B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x0B, key: 0x0052, cmd: 32805 },
    RecompAccel { virt: 0x0B, key: 0x0053, cmd: 57603 },
    RecompAccel { virt: 0x0B, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x0F, key: 0x0055, cmd: 32802 },
    RecompAccel { virt: 0x0B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x13, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x07, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x03, key: 0x001B, cmd: 32768 },
    RecompAccel { virt: 0x07, key: 0x0070, cmd: 57669 },
    RecompAccel { virt: 0x03, key: 0x0072, cmd: 57640 },
    RecompAccel { virt: 0x03, key: 0x0075, cmd: 57680 },
    RecompAccel { virt: 0x07, key: 0x0075, cmd: 57681 },
    RecompAccel { virt: 0x0B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x07, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x13, key: 0x000D, cmd: 57860 },
    RecompAccel { virt: 0x0B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x8B, key: 0x005A, cmd: 57643 },
];

pub const ALL_ACCELS: &[(u32, &'static [RecompAccel])] = &[
    (4, ACCEL_SRVR_IP),
    (5, ACCEL_SRVR_EMB),
    (6, ACCEL_CNTR_IP),
    (128, ACCEL_MAIN),
];

pub fn accel_spec(res_id: u32) -> Option<&'static [RecompAccel]> {
    ALL_ACCELS.iter().find(|(id, _)| *id == res_id).map(|(_, a)| *a)
}

pub const STRINGS: &[(u32, &'static str)] = &[
    (100, "OLE initialization failed.  WordPad can not continue."),
    (102, "Failed to create object.  Make sure the object is entered in the system registry."),
    (103, "This is not a valid measurement."),
    (104, "%d%% complete  Formatting ... please wait"),
    (105, "%d%% complete"),
    (106, "Can not save this file in its current format.  Do you wish to save this file in a different format?"),
    (107, "Cl&ose"),
    (108, "Could not load the RichEdit control DLL.  The system may be low on memory or the file RICHED20.DLL may be missing or corrupt."),
    (111, "Courier New"),
    (112, "You are about to save the document in a Text-Only format, which will remove all formatting. Are you sure you want to do this?"),
    (113, "Saving File.  Please Wait."),
    (114, "Formatted Text (RTF)\ntext with formatting"),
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
    (126, "This document was created by Microsoft Word. WordPad does not support all of the features provided by Word; therefore, you may lose information by saving this file as a Word file with the same name."),
    (127, "&Save\nSave &As...\nCancel"),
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
    (165, "Changes the font of the selection\nFont"),
    (166, "Changes the font size of the selection\nFont Size"),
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
    (197, "Wordpad cannot save documents created by Word 97.  Would you like to save in a different format?"),
    (198, "WordPad cannot read documents saved by Microsoft Word 5.0"),
    (199, "\""),
    (200, "in"),
    (201, "inch"),
    (202, "inches"),
    (203, "cm"),
    (204, "pt"),
    (205, "pi"),
    (206, "%1\r\nThe above filename is too long."),
    (207, "Changes the font script of the selection\nFont Script"),
    (32771, "Changes page layout settings\nPage Setup"),
    (32776, "Sets Options\nOptions"),
    (32777, "Inserts a bullet on this line\nBullets"),
    (32778, "Inserts today's date and/or time\nDate/Time"),
    (32780, "Formats current or selected paragraph(s)"),
    (32781, "Sets Tabs"),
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
    (32800, "Makes the selection italic (toggle)\nItalic"),
    (32801, "Formats the selection with a color\nColor"),
    (32802, "Formats the selection with a continuous underline (toggle)\nUnderline"),
    (32803, "Left-justifies paragraph\nAlign Left"),
    (32804, "Center-justifies paragraph\nCenter"),
    (32805, "Right-justifies paragraph\nAlign Right"),
    (32807, "Inserts a period\nPeriod"),
    (32808, "Inserts a space\nSpace"),
    (32809, "Deletes the previous character\nBackspace"),
    (32810, "Inserts a new line\nNew Line"),
    (32812, "Pen\nPen"),
    (32813, "Edit text\nEdit Text"),
    (32814, "Inserts a tab\nTab"),
    (57344, "WordPad"),
    (57345, "For Help, press F1"),
    (57346, "Select an object you want to get Help on."),
    (57600, "Creates a new document\nNew"),
    (57601, "Opens an existing document\nOpen"),
    (57602, "Closes the active document\nClose"),
    (57603, "Saves the active document\nSave"),
    (57604, "Saves the active document with a new name\nSave As"),
    (57605, "Changes the printing options\nPage Setup"),
    (57606, "Changes the printer and printing options\nPrint Setup"),
    (57607, "Prints the active document\nPrint"),
    (57608, "Prints the active document\nPrint"),
    (57609, "Displays full pages\nPrint Preview"),
    (57610, "Updates the container to show any changes\nUpdate"),
    (57611, "Saves a copy of the active document with a new name\nSave Copy"),
    (57612, "Sends the document through electronic mail\nSend"),
    (57616, "Opens this document"),
    (57617, "Opens this document"),
    (57618, "Opens this document"),
    (57619, "Opens this document"),
    (57632, "Erases the selection\nErase"),
    (57633, "Erases everything\nErase All"),
    (57634, "Copies the selection and puts it on the Clipboard\nCopy"),
    (57635, "Cuts the selection and puts it on the Clipboard\nCut"),
    (57636, "Finds the specified text\nFind"),
    (57637, "Inserts Clipboard contents\nPaste"),
    (57638, "Inserts Clipboard contents and a link to its source\nPaste Link"),
    (57639, "Inserts Clipboard contents with options\nPaste Special"),
    (57640, "Repeats the last find\nFind Next"),
    (57641, "Replaces specific text with different text\nReplace"),
    (57642, "Selects the entire document\nSelect All"),
    (57643, "Reverses the last action\nUndo"),
    (57644, "Carries out the previously undone action\nRedo"),
    (57653, "Splits the active window into panes\nSplit"),
    (57664, "Displays program information, version number, and copyright\nAbout"),
    (57665, "Quits the application; prompts you to save documents\nExit"),
    (57666, "Lists Help topics\nHelp Index"),
    (57668, "Displays instructions about how to use help\nHelp"),
    (57669, "Displays Help for the button, menu, or window you click\nHelp"),
    (57670, "Displays Help for current task or command\nHelp"),
    (57680, "Switches to the next window pane\nNext Pane"),
    (57681, "Switches back to the previous window pane\nPrevious Pane"),
    (57696, "Selects font for current selection\nFont"),
    (57856, "Inserts new embedded object\nInsert Object"),
    (57857, "Edits linked objects\nEdit Links"),
    (57858, "Converts object to different type\nConvert Object"),
    (57860, "Change selected object's properties\nProperties"),
    (57872, "Activates embedded or linked object"),
    (57873, "Activates embedded or linked object"),
    (57874, "Activates embedded or linked object"),
    (57875, "Activates embedded or linked object"),
    (59136, "EXT"),
    (59137, "CAP"),
    (59138, "NUM"),
    (59139, "SCRL"),
    (59140, "OVR"),
    (59141, "REC"),
    (59392, "Shows or hides the toolbar\nToggle ToolBar"),
    (59393, "Shows or hides the status bar\nToggle StatusBar"),
    (59396, "Shows or hides the format bar\nToggle Format Bar"),
    (59397, "Shows or hides the ruler\nToggle Ruler"),
    (61184, "Changes the window size"),
    (61185, "Changes the window position"),
    (61186, "Reduces the window to an icon"),
    (61187, "Enlarges the window to full size"),
    (61188, "Switches to the next document window"),
    (61189, "Switches to the previous document window"),
    (61190, "Closes the active window and prompts to save the documents"),
    (61202, "Restores the window to normal size"),
    (61203, "Activates Task List"),
    (61445, "Closes print preview mode\nCancel Preview"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(sid, _)| *sid == id).map(|(_, s)| *s)
}


/// Authentic WordPad color palette matching Menu 142 (`ID_COLOR0..ID_COLOR15`, 0x00RRGGBB).
pub const COLOR_PALETTE_RGB: [u32; 16] = [
    0x0000_0000, // Black (32782)
    0x0080_0000, // Maroon (32783)
    0x0000_8000, // Green (32784)
    0x0080_8000, // Olive (32785)
    0x0000_0080, // Navy (32786)
    0x0080_0080, // Purple (32787)
    0x0000_8080, // Teal (32788)
    0x0080_8080, // Gray (32789)
    0x00C0_C0C0, // Silver (32790)
    0x00FF_0000, // Red (32791)
    0x0000_FF00, // Lime (32792)
    0x00FF_FF00, // Yellow (32793)
    0x0000_00FF, // Blue (32794)
    0x00FF_00FF, // Fuchsia (32795)
    0x0000_FFFF, // Aqua (32796)
    0x00FF_FFFF, // White (32797)
];

/// Document format codes matching `CWordPadApp::OnFileNew` (`sub_1012961`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DocType {
    /// Word for Windows 6.0 (`RD_WINWORD6 = 3`).
    WinWord6 = 3,
    /// Rich Text Document (`RD_RICHTEXT = 5`).
    RichText = 5,
    /// Text Document (`RD_TEXT = 6`).
    Text = 6,
    /// Unicode Text Document (`RD_UNICODETEXT = 8`).
    UnicodeText = 8,
}

impl DocType {
    pub fn from_new_dialog_index(index: usize) -> Self {
        match index {
            0 => Self::RichText,
            1 => Self::WinWord6,
            2 => Self::Text,
            _ => Self::UnicodeText,
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::RichText => "Rich Text Document",
            Self::WinWord6 => "Word 6 Document",
            Self::Text => "Text Document",
            Self::UnicodeText => "Unicode Text Document",
        }
    }
}

/// Paragraph alignment (`PFA_LEFT = 1`, `PFA_RIGHT = 2`, `PFA_CENTER = 3`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParaAlignment {
    Left,
    Center,
    Right,
}

impl ParaAlignment {
    pub fn label(self) -> &'static str {
        match self {
            Self::Left => load_string(116).unwrap_or("Left"),
            Self::Center => load_string(117).unwrap_or("Center"),
            Self::Right => load_string(118).unwrap_or("Right"),
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text.trim().to_ascii_lowercase().as_str() {
            "left" | "0" => Some(Self::Left),
            "center" | "1" => Some(Self::Center),
            "right" | "2" => Some(Self::Right),
            _ => None,
        }
    }
}

/// Measurement units from `IDD_OPTIONS_UNITS` (158).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeasurementUnit {
    Inches,
    Centimeters,
    Points,
    Picas,
}

impl MeasurementUnit {
    /// Twips per single unit (1440 twips/in, 567 twips/cm, 20 twips/pt, 240 twips/pica).
    pub const fn twips_per_unit(self) -> i32 {
        match self {
            Self::Inches => 1440,
            Self::Centimeters => 567,
            Self::Points => 20,
            Self::Picas => 240,
        }
    }

    pub fn format_twips(self, twips: i32) -> String {
        let divisor = self.twips_per_unit() as f64;
        let val = (twips as f64) / divisor;
        let suffix = match self {
            Self::Inches => "\"",
            Self::Centimeters => " cm",
            Self::Points => " pt",
            Self::Picas => " pi",
        };
        format!("{val:.2}{suffix}")
    }

    pub fn parse_to_twips(self, raw: &str) -> Result<i32, &'static str> {
        let cleaned = raw
            .trim()
            .trim_end_matches('"')
            .trim_end_matches("cm")
            .trim_end_matches("pt")
            .trim_end_matches("pi")
            .trim_end_matches("in")
            .trim();
        let val: f64 = cleaned.parse().map_err(|_| "Invalid measurement")?;
        let twips = (val * (self.twips_per_unit() as f64)).round() as i32;
        Ok(twips)
    }
}

/// Word wrap modes from `IDD_OPTIONS_WRAP` (159).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WordWrapMode {
    NoWrap,
    WrapToWindow,
    WrapToRuler,
}

/// Active RichEdit character formatting (`CHARFORMAT`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CharFormat {
    pub font_name: String,
    pub font_size_pt: u16,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    /// `None` represents `CFE_AUTOCOLOR` (`0x40000000`, `ID_COLOR16` in `sub_101995C`).
    pub color_rgb: Option<u32>,
}

impl Default for CharFormat {
    fn default() -> Self {
        Self {
            font_name: load_string(111).unwrap_or("Courier New").to_string(),
            font_size_pt: 10,
            bold: false,
            italic: false,
            underline: false,
            color_rgb: None,
        }
    }
}

/// Active RichEdit paragraph formatting (`PARAFORMAT`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParaFormat {
    pub left_indent_twips: i32,
    pub right_indent_twips: i32,
    pub first_line_twips: i32,
    pub alignment: ParaAlignment,
    pub bullet: bool,
    pub tab_stops_twips: Vec<i32>,
}

impl Default for ParaFormat {
    fn default() -> Self {
        Self {
            left_indent_twips: 0,
            right_indent_twips: 0,
            first_line_twips: 0,
            alignment: ParaAlignment::Left,
            bullet: false,
            tab_stops_twips: Vec::new(),
        }
    }
}

/// Page margins in twips (matching `CWordPadView::OnPageSetup`, `sub_10153A7`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageMargins {
    pub top_twips: i32,
    pub bottom_twips: i32,
    pub left_twips: i32,
    pub right_twips: i32,
}

impl Default for PageMargins {
    fn default() -> Self {
        Self {
            top_twips: 1440,
            bottom_twips: 1440,
            left_twips: 1800,
            right_twips: 1800,
        }
    }
}

#[derive(Clone, Debug)]
struct UndoSnapshot {
    text: String,
    sel_start: usize,
    sel_end: usize,
    char_format: CharFormat,
    para_format: ParaFormat,
}

/// Live reassembled Windows 2000/XP WordPad runtime driving authentic `RecompDialogTree` instances.
#[derive(Clone, Debug)]
pub struct Win2kWordPadRecomp {
    pub root_hwnd: u32,
    pub richedit_hwnd: RecompHwnd,
    pub toolbar_hwnd: RecompHwnd,
    pub formatbar_hwnd: RecompHwnd,
    pub ruler_hwnd: RecompHwnd,
    pub statusbar_hwnd: RecompHwnd,
    pub title: String,
    pub filename: String,
    pub doc_type: DocType,
    pub save_default_format: bool,
    pub modified: bool,
    pub sel_start: usize,
    pub sel_end: usize,
    pub clipboard: String,
    pub search_query: String,
    pub replace_text: String,
    pub match_case: bool,
    pub char_format: CharFormat,
    pub para_format: ParaFormat,
    pub margins: PageMargins,
    pub units: MeasurementUnit,
    pub auto_word_selection: bool,
    pub word_wrap: WordWrapMode,
    pub show_toolbar: bool,
    pub show_formatbar: bool,
    pub show_ruler: bool,
    pub show_statusbar: bool,
    pub date_time_formats: Vec<String>,
    pub last_saved_text: Option<String>,
    pub exit_requested: bool,
    pub last_command: Option<u32>,
    undo_snapshot: Option<UndoSnapshot>,
    active_dialog: Option<RecompDialogTree>,
    next_dialog_hwnd: u32,
}

impl Default for Win2kWordPadRecomp {
    fn default() -> Self {
        Self::new(0x0003_0000, 720, 520)
    }
}

impl Win2kWordPadRecomp {
    pub fn new(root_hwnd: u32, client_w: i32, client_h: i32) -> Self {
        let w = client_w.max(1);
        let h = client_h.max(1);
        let bar_h = 26;
        let status_h = 20;
        let edit_top = bar_h * 3;
        let edit_h = (h - edit_top - status_h).max(1);

        let richedit_hwnd = RecompHwnd {
            hwnd: root_hwnd + 1,
            control_id: ID_RICHEDIT_VIEW,
            class_name: "RICHEDIT20W",
            text: String::new(),
            style: WS_CHILD
                | WS_VISIBLE
                | WS_VSCROLL
                | WS_HSCROLL
                | ES_MULTILINE
                | ES_AUTOVSCROLL
                | ES_AUTOHSCROLL
                | ES_NOHIDESEL
                | ES_SAVESEL,
            ex_style: 0x0000_0200,
            rect: PxRect {
                x: 0,
                y: edit_top,
                w,
                h: edit_h,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let toolbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 2,
            control_id: ID_TOOLBAR_CTRL,
            class_name: "ToolbarWindow32",
            text: load_string(168).unwrap_or("Standard").to_string(),
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            rect: PxRect { x: 0, y: 0, w, h: bar_h },
            visible: true,
            enabled: true,
            checked: false,
        };
        let formatbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 3,
            control_id: ID_FORMATBAR_CTRL,
            class_name: "ToolbarWindow32",
            text: load_string(167).unwrap_or("Formatting").to_string(),
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: bar_h,
                w,
                h: bar_h,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let ruler_hwnd = RecompHwnd {
            hwnd: root_hwnd + 4,
            control_id: ID_RULERBAR_CTRL,
            class_name: "WordPadRuler",
            text: String::new(),
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: bar_h * 2,
                w,
                h: bar_h,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let statusbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 5,
            control_id: ID_STATUSBAR_CTRL,
            class_name: "msctls_statusbar32",
            text: "For Help, press F1".to_string(),
            style: WS_CHILD | WS_VISIBLE | SBARS_SIZEGRIP,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: (h - status_h).max(0),
                w,
                h: status_h,
            },
            visible: true,
            enabled: true,
            checked: false,
        };

        Self {
            root_hwnd,
            richedit_hwnd,
            toolbar_hwnd,
            formatbar_hwnd,
            ruler_hwnd,
            statusbar_hwnd,
            title: "Document - WordPad".to_string(),
            filename: "Document".to_string(),
            doc_type: DocType::RichText,
            save_default_format: false,
            modified: false,
            sel_start: 0,
            sel_end: 0,
            clipboard: String::new(),
            search_query: String::new(),
            replace_text: String::new(),
            match_case: false,
            char_format: CharFormat::default(),
            para_format: ParaFormat::default(),
            margins: PageMargins::default(),
            units: MeasurementUnit::Inches,
            auto_word_selection: true,
            word_wrap: WordWrapMode::WrapToWindow,
            show_toolbar: true,
            show_formatbar: true,
            show_ruler: true,
            show_statusbar: true,
            date_time_formats: vec![
                "12/14/2026".to_string(),
                "Monday, December 14, 2026".to_string(),
                "December 14, 2026".to_string(),
                "1:53:56 AM".to_string(),
            ],
            last_saved_text: None,
            exit_requested: false,
            last_command: None,
            undo_snapshot: None,
            active_dialog: None,
            next_dialog_hwnd: root_hwnd + 0x100,
        }
    }

    pub fn text(&self) -> &str {
        &self.richedit_hwnd.text
    }

    pub fn set_text(&mut self, text: impl Into<String>) {
        self.push_undo();
        self.richedit_hwnd.text = text.into();
        let len = self.richedit_hwnd.text.len();
        self.sel_start = len;
        self.sel_end = len;
        self.modified = true;
    }

    pub fn open_document(
        &mut self,
        filename: impl Into<String>,
        content: impl Into<String>,
        doc_type: DocType,
    ) {
        self.filename = filename.into();
        self.doc_type = doc_type;
        self.richedit_hwnd.text = content.into();
        self.sel_start = 0;
        self.sel_end = 0;
        self.modified = false;
        self.undo_snapshot = None;
        self.title = format!("{} - WordPad", self.filename);
    }

    pub fn set_selection(&mut self, start: usize, end: usize) {
        let len = self.richedit_hwnd.text.len();
        let s = start.min(len);
        let e = end.min(len);
        self.sel_start = s.min(e);
        self.sel_end = s.max(e);
    }

    /// Replaces the current selection (`EM_REPLACESEL`, `0xC2`), matching `sub_1015759`.
    pub fn replace_selection(&mut self, replacement: &str) {
        self.push_undo();
        let start = self.sel_start.min(self.richedit_hwnd.text.len());
        let end = self.sel_end.min(self.richedit_hwnd.text.len());
        self.richedit_hwnd.text.replace_range(start..end, replacement);
        let pos = start + replacement.len();
        self.sel_start = pos;
        self.sel_end = pos;
        self.modified = true;
    }

    fn push_undo(&mut self) {
        self.undo_snapshot = Some(UndoSnapshot {
            text: self.richedit_hwnd.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
            char_format: self.char_format.clone(),
            para_format: self.para_format.clone(),
        });
    }

    fn sync_bar_visibility(&mut self) {
        let sync = |bar: &mut RecompHwnd, visible: bool| {
            bar.visible = visible;
            if visible {
                bar.style |= WS_VISIBLE;
            } else {
                bar.style &= !WS_VISIBLE;
            }
        };
        sync(&mut self.toolbar_hwnd, self.show_toolbar);
        sync(&mut self.formatbar_hwnd, self.show_formatbar);
        sync(&mut self.ruler_hwnd, self.show_ruler);
        sync(&mut self.statusbar_hwnd, self.show_statusbar);
    }

    /// Instantiates a real `wordpad.exe` dialog in exact `DLGTEMPLATE` HWND order.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base = self.next_dialog_hwnd;
        self.next_dialog_hwnd += 0x100;
        let mut tree = RecompDialogTree::from_spec(spec, base, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_FORMAT_PARA => {
                tree.set_dlg_item_text(
                    IDC_PARA_LEFT,
                    self.units.format_twips(self.para_format.left_indent_twips),
                );
                tree.set_dlg_item_text(
                    IDC_PARA_RIGHT,
                    self.units.format_twips(self.para_format.right_indent_twips),
                );
                tree.set_dlg_item_text(
                    IDC_PARA_FIRST_LINE,
                    self.units.format_twips(self.para_format.first_line_twips),
                );
                tree.set_dlg_item_text(IDC_PARA_ALIGNMENT, self.para_format.alignment.label());
            }
            IDD_FORMAT_TAB => {
                let first = self
                    .para_format
                    .tab_stops_twips
                    .first()
                    .copied()
                    .map(|t| self.units.format_twips(t))
                    .unwrap_or_default();
                tree.set_dlg_item_text(IDC_TAB_COMBO, first);
            }
            IDD_PAGE_SETUP_DIALOG => {
                tree.set_dlg_item_text(IDC_MARGIN_TOP, self.units.format_twips(self.margins.top_twips));
                tree.set_dlg_item_text(
                    IDC_MARGIN_BOTTOM,
                    self.units.format_twips(self.margins.bottom_twips),
                );
                tree.set_dlg_item_text(
                    IDC_MARGIN_LEFT,
                    self.units.format_twips(self.margins.left_twips),
                );
                tree.set_dlg_item_text(
                    IDC_MARGIN_RIGHT,
                    self.units.format_twips(self.margins.right_twips),
                );
            }
            IDD_DATEDIALOG => {
                let first = self.date_time_formats.first().cloned().unwrap_or_default();
                tree.set_dlg_item_text(IDC_LISTBOX, first);
            }
            IDD_OPTIONS_UNITS => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_UNITS_IN => c.checked = self.units == MeasurementUnit::Inches,
                        IDC_UNITS_CM => c.checked = self.units == MeasurementUnit::Centimeters,
                        IDC_UNITS_PT => c.checked = self.units == MeasurementUnit::Points,
                        IDC_UNITS_PI => c.checked = self.units == MeasurementUnit::Picas,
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
                        IDC_CHECK_TOOLBAR => c.checked = self.show_toolbar,
                        IDC_CHECK_FORMATBAR => c.checked = self.show_formatbar,
                        IDC_CHECK_RULERBAR => c.checked = self.show_ruler,
                        IDC_CHECK_STATUSBAR => c.checked = self.show_statusbar,
                        _ => {}
                    }
                }
            }
            IDD_FILENEWDIALOG => {
                tree.set_dlg_item_text(IDC_LISTBOX, self.doc_type.display_name());
            }
            IDD_DEFAULT_FORMAT_NUMERIC => {
                for c in &mut tree.children {
                    if c.control_id == IDC_DEFAULT_FORMAT {
                        c.checked = self.save_default_format;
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

    /// Applies `IDD_FORMAT_PARA` (143), matching `CWordPadView::OnFormatParagraph` (`sub_10157CB`).
    pub fn confirm_paragraph_dialog(&mut self) -> Result<(), &'static str> {
        let (left_s, right_s, first_s, align_s) = {
            let dlg = self
                .active_dialog
                .as_ref()
                .filter(|d| d.dialog_res_id == IDD_FORMAT_PARA)
                .ok_or("Paragraph dialog not open")?;
            (
                dlg.get_dlg_item_text(IDC_PARA_LEFT).unwrap_or("0").to_string(),
                dlg.get_dlg_item_text(IDC_PARA_RIGHT).unwrap_or("0").to_string(),
                dlg.get_dlg_item_text(IDC_PARA_FIRST_LINE)
                    .unwrap_or("0")
                    .to_string(),
                dlg.get_dlg_item_text(IDC_PARA_ALIGNMENT)
                    .unwrap_or("Left")
                    .to_string(),
            )
        };
        let left = self.units.parse_to_twips(&left_s)?;
        let right = self.units.parse_to_twips(&right_s)?;
        let first = self.units.parse_to_twips(&first_s)?;
        let alignment = ParaAlignment::parse(&align_s).ok_or("Invalid alignment")?;
        self.push_undo();
        self.para_format.left_indent_twips = left;
        self.para_format.right_indent_twips = right;
        self.para_format.first_line_twips = first;
        self.para_format.alignment = alignment;
        self.modified = true;
        self.active_dialog = None;
        Ok(())
    }

    /// Handles Set / Clear / Clear All inside `IDD_FORMAT_TAB` (145) (`sub_1015835`).
    pub fn tab_dialog_command(&mut self, ctrl_id: u32) -> Result<(), &'static str> {
        let tab_text = {
            let dlg = self
                .active_dialog
                .as_ref()
                .filter(|d| d.dialog_res_id == IDD_FORMAT_TAB)
                .ok_or("Tabs dialog not open")?;
            dlg.get_dlg_item_text(IDC_TAB_COMBO).unwrap_or("").to_string()
        };
        match ctrl_id {
            IDC_TAB_SET => {
                let twips = self.units.parse_to_twips(&tab_text)?;
                if !self.para_format.tab_stops_twips.contains(&twips) {
                    self.para_format.tab_stops_twips.push(twips);
                    self.para_format.tab_stops_twips.sort_unstable();
                }
                self.modified = true;
                Ok(())
            }
            IDC_TAB_CLEAR => {
                let twips = self.units.parse_to_twips(&tab_text)?;
                self.para_format.tab_stops_twips.retain(|&t| t != twips);
                self.modified = true;
                Ok(())
            }
            IDC_TAB_CLEARALL => {
                self.para_format.tab_stops_twips.clear();
                self.modified = true;
                Ok(())
            }
            IDOK => {
                self.active_dialog = None;
                Ok(())
            }
            IDCANCEL => {
                self.active_dialog = None;
                Ok(())
            }
            _ => Err("Unknown Tabs dialog control"),
        }
    }

    /// Applies `IDD_PAGE_SETUP_DIALOG` (150), matching `CWordPadView::OnPageSetup` (`sub_10153A7`).
    pub fn confirm_page_setup_dialog(&mut self) -> Result<(), &'static str> {
        let (top_s, bottom_s, left_s, right_s) = {
            let dlg = self
                .active_dialog
                .as_ref()
                .filter(|d| d.dialog_res_id == IDD_PAGE_SETUP_DIALOG)
                .ok_or("Page Setup dialog not open")?;
            (
                dlg.get_dlg_item_text(IDC_MARGIN_TOP).unwrap_or("1").to_string(),
                dlg.get_dlg_item_text(IDC_MARGIN_BOTTOM)
                    .unwrap_or("1")
                    .to_string(),
                dlg.get_dlg_item_text(IDC_MARGIN_LEFT)
                    .unwrap_or("1.25")
                    .to_string(),
                dlg.get_dlg_item_text(IDC_MARGIN_RIGHT)
                    .unwrap_or("1.25")
                    .to_string(),
            )
        };
        self.margins.top_twips = self.units.parse_to_twips(&top_s)?;
        self.margins.bottom_twips = self.units.parse_to_twips(&bottom_s)?;
        self.margins.left_twips = self.units.parse_to_twips(&left_s)?;
        self.margins.right_twips = self.units.parse_to_twips(&right_s)?;
        self.active_dialog = None;
        Ok(())
    }

    /// Applies `IDD_DATEDIALOG` (151), sending `EM_REPLACESEL` (`0xC2`) as in `sub_1015759`.
    pub fn confirm_date_time_dialog(&mut self) -> Option<String> {
        let selected = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_DATEDIALOG)
            .and_then(|d| d.get_dlg_item_text(IDC_LISTBOX))
            .map(str::to_string)?;
        self.active_dialog = None;
        self.replace_selection(&selected);
        Some(selected)
    }

    /// Applies `IDD_OPTIONS_UNITS` (158), matching `CWordPadDoc::OnViewOptions` (`sub_10142E8`).
    pub fn confirm_options_units_dialog(&mut self) -> bool {
        let Some(dlg) = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_OPTIONS_UNITS)
        else {
            return false;
        };
        for c in &dlg.children {
            match c.control_id {
                IDC_UNITS_IN if c.checked => self.units = MeasurementUnit::Inches,
                IDC_UNITS_CM if c.checked => self.units = MeasurementUnit::Centimeters,
                IDC_UNITS_PT if c.checked => self.units = MeasurementUnit::Points,
                IDC_UNITS_PI if c.checked => self.units = MeasurementUnit::Picas,
                IDC_WORDSEL => self.auto_word_selection = c.checked,
                _ => {}
            }
        }
        self.active_dialog = None;
        true
    }

    /// Applies `IDD_OPTIONS_WRAP` (159) word-wrap and toolbar visibility options.
    pub fn confirm_options_wrap_dialog(&mut self) -> bool {
        let Some(dlg) = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_OPTIONS_WRAP)
        else {
            return false;
        };
        for c in &dlg.children {
            match c.control_id {
                IDC_WRAP_NONE if c.checked => self.word_wrap = WordWrapMode::NoWrap,
                IDC_WRAP_WINDOW if c.checked => self.word_wrap = WordWrapMode::WrapToWindow,
                IDC_WRAP_RULER if c.checked => self.word_wrap = WordWrapMode::WrapToRuler,
                IDC_CHECK_TOOLBAR => self.show_toolbar = c.checked,
                IDC_CHECK_FORMATBAR => self.show_formatbar = c.checked,
                IDC_CHECK_RULERBAR => self.show_ruler = c.checked,
                IDC_CHECK_STATUSBAR => self.show_statusbar = c.checked,
                _ => {}
            }
        }
        self.sync_bar_visibility();
        self.active_dialog = None;
        true
    }

    /// Applies `IDD_FILENEWDIALOG` (160), matching `CWordPadApp::OnFileNew` (`sub_1012961`).
    pub fn confirm_file_new_dialog(&mut self, index: usize) -> Option<DocType> {
        self.active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_FILENEWDIALOG)?;
        let doc_type = DocType::from_new_dialog_index(index);
        self.active_dialog = None;
        self.open_document("Document", "", doc_type);
        self.char_format = CharFormat::default();
        self.para_format = ParaFormat::default();
        Some(doc_type)
    }

    pub fn find_next(&mut self) -> Option<(usize, usize)> {
        if self.search_query.is_empty() {
            return None;
        }
        let text = &self.richedit_hwnd.text;
        let from = self.sel_end.min(text.len());
        let found = if self.match_case {
            text[from..].find(&self.search_query).map(|i| from + i)
        } else {
            let hay = text[from..].to_ascii_lowercase();
            let needle = self.search_query.to_ascii_lowercase();
            hay.find(&needle).map(|i| from + i)
        };
        if let Some(start) = found {
            let end = start + self.search_query.len();
            self.sel_start = start;
            self.sel_end = end;
            return Some((start, end));
        }
        None
    }

    /// Dispatches an authentic `wordpad.exe` `WM_COMMAND` identifier across
    /// `CWordPadView`, `CWordPadDoc`, `CMainFrame`, and `CWordPadApp`.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        if (ID_COLOR0..=ID_COLOR15).contains(&cmd_id) {
            self.push_undo();
            self.char_format.color_rgb = Some(COLOR_PALETTE_RGB[(cmd_id - ID_COLOR0) as usize]);
            self.modified = true;
            return true;
        }
        match cmd_id {
            ID_COLOR16 => {
                // CWordPadView::OnColorAutomatic (sub_101995C): sets CFE_AUTOCOLOR (0x40000000).
                self.push_undo();
                self.char_format.color_rgb = None;
                self.modified = true;
                true
            }
            ID_FILE_NEW => {
                self.open_dialog(IDD_FILENEWDIALOG);
                true
            }
            ID_FILE_SAVE | ID_FILE_SAVE_AS | ID_FILE_UPDATE => {
                self.last_saved_text = Some(self.richedit_hwnd.text.clone());
                self.modified = false;
                true
            }
            ID_PAGE_SETUP => {
                self.open_dialog(IDD_PAGE_SETUP_DIALOG);
                true
            }
            ID_APP_EXIT => {
                self.exit_requested = true;
                true
            }
            ID_EDIT_UNDO => {
                if let Some(prev) = self.undo_snapshot.take() {
                    self.richedit_hwnd.text = prev.text;
                    self.sel_start = prev.sel_start;
                    self.sel_end = prev.sel_end;
                    self.char_format = prev.char_format;
                    self.para_format = prev.para_format;
                }
                true
            }
            ID_EDIT_CUT => {
                if self.sel_start < self.sel_end {
                    self.clipboard = self.richedit_hwnd.text[self.sel_start..self.sel_end].to_string();
                    self.replace_selection("");
                }
                true
            }
            ID_EDIT_COPY => {
                if self.sel_start < self.sel_end {
                    self.clipboard = self.richedit_hwnd.text[self.sel_start..self.sel_end].to_string();
                }
                true
            }
            ID_EDIT_PASTE | ID_EDIT_PASTE_SPECIAL => {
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
            ID_EDIT_FIND_NEXT => {
                self.find_next();
                true
            }
            ID_EDIT_REPLACE => {
                if !self.search_query.is_empty() {
                    let repl = self.replace_text.clone();
                    if self.find_next().is_some() {
                        self.replace_selection(&repl);
                    }
                }
                true
            }
            ID_VIEW_TOOLBAR => {
                self.show_toolbar = !self.show_toolbar;
                self.sync_bar_visibility();
                true
            }
            ID_VIEW_FORMATBAR => {
                self.show_formatbar = !self.show_formatbar;
                self.sync_bar_visibility();
                true
            }
            ID_VIEW_RULER => {
                self.show_ruler = !self.show_ruler;
                self.sync_bar_visibility();
                true
            }
            ID_VIEW_STATUS_BAR => {
                self.show_statusbar = !self.show_statusbar;
                self.sync_bar_visibility();
                true
            }
            ID_VIEW_OPTIONS => {
                self.open_dialog(IDD_OPTIONS_UNITS);
                true
            }
            ID_INSERT_DATE_TIME => {
                self.open_dialog(IDD_DATEDIALOG);
                true
            }
            ID_INSERT_BULLET => {
                self.push_undo();
                self.para_format.bullet = !self.para_format.bullet;
                self.modified = true;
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
                self.char_format.bold = !self.char_format.bold;
                self.modified = true;
                true
            }
            ID_CHAR_ITALIC => {
                self.push_undo();
                self.char_format.italic = !self.char_format.italic;
                self.modified = true;
                true
            }
            ID_CHAR_UNDERLINE => {
                self.push_undo();
                self.char_format.underline = !self.char_format.underline;
                self.modified = true;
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
                self.replace_selection("\n");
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
            ID_CANCEL_EDIT_CNTR | ID_CANCEL_EDIT_SRVR => {
                self.close_dialog();
                true
            }
            ID_FILE_OPEN | ID_FILE_PRINT | ID_FILE_PRINT_DIRECT | ID_FILE_PRINT_PREVIEW
            | ID_FILE_SEND_MAIL | ID_FILE_MRU_FILE1 | ID_EDIT_FIND | ID_FORMAT_FONT
            | ID_CHAR_COLOR | ID_OLE_INSERT_NEW | ID_OLE_EDIT_LINKS | ID_OLE_EDIT_PROPERTIES
            | ID_OLE_VERB_FIRST | ID_OLE_VERB_POPUP | ID_APP_ABOUT | ID_HELP_TOPICS
            | ID_HELP_FINDER | ID_CONTEXT_HELP | ID_NEXT_PANE | ID_PREV_PANE
            | ID_PEN_TOGGLE | ID_PEN_LENS => true,
            _ => false,
        }
    }

    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        self.active_dialog
            .as_ref()
            .map(|d| d.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_wordpad_exe() {
        assert_eq!(ALL_DIALOGS.len(), 8);
        assert_eq!(DLG_FORMAT_PARA.controls.len(), 11);
        assert_eq!(DLG_FORMAT_TAB.controls.len(), 7);
        assert_eq!(DLG_PAGE_SETUP.controls.len(), 11);
        assert_eq!(DLG_DATE_TIME.controls.len(), 4);
        assert_eq!(DLG_OPTIONS_UNITS.controls.len(), 6);
        assert_eq!(DLG_OPTIONS_WRAP.controls.len(), 9);
        assert_eq!(DLG_FILE_NEW.controls.len(), 4);
        assert_eq!(DLG_DEFAULT_FORMAT.controls.len(), 1);
        let total_ctrls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_ctrls, 53);

        assert_eq!(ALL_MENUS.len(), 7);
        assert_eq!(MENU_SRVR_IP.len(), 7);
        assert_eq!(MENU_SRVR_EMB.len(), 6);
        assert_eq!(MENU_CNTR_IP.len(), 3);
        assert_eq!(MENU_MAIN.len(), 6);
        assert_eq!(MENU_COLOR_POPUP.len(), 1);
        assert_eq!(MENU_COLOR_POPUP[0].children.len(), 17);
        assert_eq!(MENU_MISC.len(), 1);
        assert_eq!(MENU_MISC[0].children.len(), 14);
        assert_eq!(MENU_TEXT_POPUP.len(), 1);
        assert_eq!(MENU_TEXT_POPUP[0].children.len(), 13);

        assert_eq!(ALL_ACCELS.len(), 4);
        assert_eq!(ACCEL_SRVR_IP.len(), 23);
        assert_eq!(ACCEL_SRVR_EMB.len(), 27);
        assert_eq!(ACCEL_CNTR_IP.len(), 8);
        assert_eq!(ACCEL_MAIN.len(), 30);

        assert_eq!(STRINGS.len(), 187);
        assert_eq!(load_string(111), Some("Courier New"));
        assert_eq!(load_string(116), Some("Left"));
        assert_eq!(load_string(122), Some("Inches"));
        assert!(menu_spec(128).is_some());
        assert!(accel_spec(128).is_some());
    }

    #[test]
    fn all_eight_dialogs_instantiate_in_exact_dlgtemplate_order() {
        let mut wp = Win2kWordPadRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = wp.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn wm_command_formatting_colors_and_view_bars() {
        let mut wp = Win2kWordPadRecomp::default();

        assert!(wp.wm_command(ID_CHAR_BOLD));
        assert!(wp.char_format.bold);
        assert!(wp.wm_command(ID_CHAR_ITALIC));
        assert!(wp.char_format.italic);
        assert!(wp.wm_command(ID_CHAR_UNDERLINE));
        assert!(wp.char_format.underline);

        assert!(wp.wm_command(ID_PARA_CENTER));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Center);
        assert!(wp.wm_command(ID_PARA_RIGHT));
        assert_eq!(wp.para_format.alignment, ParaAlignment::Right);
        assert!(wp.wm_command(ID_INSERT_BULLET));
        assert!(wp.para_format.bullet);

        // Color popup (Menu 142): Red (32791) then Automatic (32798)
        assert!(wp.wm_command(ID_COLOR9));
        assert_eq!(wp.char_format.color_rgb, Some(0x00FF_0000));
        assert!(wp.wm_command(ID_COLOR16));
        assert_eq!(wp.char_format.color_rgb, None);

        // View control bar toggles
        assert!(wp.wm_command(ID_VIEW_TOOLBAR));
        assert!(!wp.show_toolbar);
        assert!(!wp.toolbar_hwnd.visible);
        assert!(wp.wm_command(ID_VIEW_FORMATBAR));
        assert!(!wp.show_formatbar);
        assert!(wp.wm_command(ID_VIEW_RULER));
        assert!(!wp.show_ruler);
        assert!(wp.wm_command(ID_VIEW_STATUS_BAR));
        assert!(!wp.show_statusbar);
    }

    #[test]
    fn wm_command_edit_clipboard_undo_and_find_replace() {
        let mut wp = Win2kWordPadRecomp::default();
        wp.set_text("Hello WordPad");
        wp.set_selection(6, 13);

        assert!(wp.wm_command(ID_EDIT_COPY));
        assert_eq!(wp.clipboard, "WordPad");
        assert!(wp.wm_command(ID_EDIT_CUT));
        assert_eq!(wp.text(), "Hello ");
        assert!(wp.wm_command(ID_EDIT_PASTE));
        assert_eq!(wp.text(), "Hello WordPad");

        assert!(wp.wm_command(ID_PEN_SPACE));
        assert!(wp.wm_command(ID_PEN_PERIOD));
        assert_eq!(wp.text(), "Hello WordPad .");
        assert!(wp.wm_command(ID_EDIT_UNDO));
        assert_eq!(wp.text(), "Hello WordPad ");

        wp.set_selection(0, 0);
        wp.search_query = "WordPad".to_string();
        wp.replace_text = "Win2k".to_string();
        assert!(wp.wm_command(ID_EDIT_REPLACE));
        assert_eq!(wp.text(), "Hello Win2k ");

        assert!(wp.wm_command(ID_EDIT_SELECT_ALL));
        assert_eq!((wp.sel_start, wp.sel_end), (0, wp.text().len()));
        assert!(wp.wm_command(ID_EDIT_CLEAR));
        assert_eq!(wp.text(), "");
    }

    #[test]
    fn wm_command_dialogs_and_accelerators() {
        let mut wp = Win2kWordPadRecomp::default();

        // Paragraph dialog (IDD_FORMAT_PARA = 143)
        assert!(wp.wm_command(ID_FORMAT_PARAGRAPH));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_FORMAT_PARA);
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PARA_LEFT, "0.5");
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PARA_ALIGNMENT, "Center");
        assert_eq!(wp.confirm_paragraph_dialog(), Ok(()));
        assert_eq!(wp.para_format.left_indent_twips, 720);
        assert_eq!(wp.para_format.alignment, ParaAlignment::Center);

        // Tabs dialog (IDD_FORMAT_TAB = 145)
        assert!(wp.wm_command(ID_FORMAT_TABS));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_FORMAT_TAB);
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_TAB_COMBO, "1.5");
        assert_eq!(wp.tab_dialog_command(IDC_TAB_SET), Ok(()));
        assert_eq!(wp.para_format.tab_stops_twips, vec![2160]);
        assert_eq!(wp.tab_dialog_command(IDOK), Ok(()));
        assert!(wp.active_dialog().is_none());

        // Page Setup dialog (IDD_PAGE_SETUP_DIALOG = 150)
        assert!(wp.wm_command(ID_PAGE_SETUP));
        assert_eq!(
            wp.active_dialog().unwrap().dialog_res_id,
            IDD_PAGE_SETUP_DIALOG
        );
        wp.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_MARGIN_TOP, "2");
        assert_eq!(wp.confirm_page_setup_dialog(), Ok(()));
        assert_eq!(wp.margins.top_twips, 2880);

        // Date and Time dialog (IDD_DATEDIALOG = 151)
        assert!(wp.wm_command(ID_INSERT_DATE_TIME));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_DATEDIALOG);
        let inserted = wp.confirm_date_time_dialog().expect("date inserted");
        assert_eq!(wp.text(), inserted);

        // Options Units dialog (IDD_OPTIONS_UNITS = 158)
        assert!(wp.wm_command(ID_VIEW_OPTIONS));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_OPTIONS_UNITS);
        for c in &mut wp.active_dialog_mut().unwrap().children {
            c.checked = c.control_id == IDC_UNITS_CM;
        }
        assert!(wp.confirm_options_units_dialog());
        assert_eq!(wp.units, MeasurementUnit::Centimeters);
        assert!(!wp.auto_word_selection);

        // Options Wrap dialog (IDD_OPTIONS_WRAP = 159)
        wp.open_dialog(IDD_OPTIONS_WRAP).expect("wrap dialog opens");
        for c in &mut wp.active_dialog_mut().unwrap().children {
            c.checked = matches!(c.control_id, IDC_WRAP_RULER | IDC_CHECK_TOOLBAR);
        }
        assert!(wp.confirm_options_wrap_dialog());
        assert_eq!(wp.word_wrap, WordWrapMode::WrapToRuler);
        assert!(wp.show_toolbar);
        assert!(!wp.show_ruler);

        // File New dialog (IDD_FILENEWDIALOG = 160)
        assert!(wp.wm_command(ID_FILE_NEW));
        assert_eq!(wp.active_dialog().unwrap().dialog_res_id, IDD_FILENEWDIALOG);
        let rgba = wp.render_active_dialog_rgba32(320, 220).expect("renders");
        assert_eq!(rgba.len(), 320 * 220 * 4);
        assert_eq!(wp.confirm_file_new_dialog(2), Some(DocType::Text));
        assert_eq!(wp.doc_type, DocType::Text);
        assert_eq!(wp.text(), "");

        // Accelerators (ACCEL_MAIN = 128)
        assert_eq!(wp.translate_accelerator(0x0B, 0x0042), Some(ID_CHAR_BOLD as u16));
        assert_eq!(wp.translate_accelerator(0x0B, 0x0045), Some(ID_PARA_CENTER as u16));
        assert_eq!(wp.translate_accelerator(0x0B, 0x004E), Some(ID_FILE_NEW as u16));
    }
}

