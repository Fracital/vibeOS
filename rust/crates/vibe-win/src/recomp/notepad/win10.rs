//! Reassembled Windows 10 Notepad (`notepad.exe`, 240128 bytes, x86, entry 0x1BF90).
//!
//! Windows 10 splits localized templates into `notepad.exe.mui` via MRT/MUI.
//! All `WM_COMMAND` identifiers (`1..=7`, `16`, `21..=28`, `32..=36`, `64..=65`, `768..=771`),
//! dialog resource IDs (`11`, `12`, `14`, `15`), child control IDs (`ID_EDIT = 15`,
//! `ID_STATUSBAR = 1025`), accelerator table names (`GlobalAcc`, `MainAcc`, `SlipUpAcc`),
//! 4-part status bar layout (`NPSize`), zoom clamping (`10..=500%`), wrap-around search
//! (`Search`), line-ending modes (`UpdateStatusBarEOL`), DPI font scaling (`WM_DPICHANGED`),
//! and `Search with Bing` (`EM_SEARCHWEB = 0x150F`) are verified directly from
//! `/tmp/recomp-pe/win10-notepad_win10/notepad.exe` via IDA Pro decompilation.

#![forbid(unsafe_code)]

use crate::recomp::{
    mul_div, DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec,
    RecompDialogTree, RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "notepad.exe";
pub const PE_IMAGE_BYTES: usize = 240_128;
pub const PE_ENTRY_RVA: u32 = 0x1_BF90;
pub const PE_IMPORT_DLL_COUNT: usize = 27;
pub const WINDOW_CLASS_NAME: &str = "Notepad";
pub const REGISTRY_SUBKEY: &str = r"Software\Microsoft\Notepad";
pub const HELP_URL: &str = "https://go.microsoft.com/fwlink/?LinkId=834783";
pub const PAGE_SETUP_HELP_URL: &str = "https://go.microsoft.com/fwlink/p/?linkid=838060";

// Authentic Windows 10 notepad.exe WM_COMMAND identifiers (verified from _NPCommand@12).
pub const IDM_NEW: u32 = 1;
pub const IDM_OPEN: u32 = 2;
pub const IDM_SAVE: u32 = 3;
pub const IDM_SAVEAS: u32 = 4;
pub const IDM_PAGESETUP: u32 = 5;
pub const IDM_PRINT: u32 = 6;
pub const IDM_EXIT: u32 = 7;

pub const IDM_UNDO: u32 = 16;
pub const IDM_FIND: u32 = 21;
pub const IDM_FINDNEXT: u32 = 22;
pub const IDM_REPLACE: u32 = 23;
pub const IDM_GOTO: u32 = 24;
pub const IDM_SELECTALL: u32 = 25;
pub const IDM_TIMEDATE: u32 = 26;
pub const IDM_STATUSBAR: u32 = 27;
pub const IDM_SEARCH_BING: u32 = 28;

pub const IDM_WORDWRAP: u32 = 32;
pub const IDM_FONT: u32 = 33;
pub const IDM_ZOOMIN: u32 = 34;
pub const IDM_ZOOMOUT: u32 = 35;
pub const IDM_ZOOMDEFAULT: u32 = 36;

pub const IDM_HELP_TOPICS: u32 = 64;
pub const IDM_ABOUT: u32 = 65;

pub const IDM_CUT: u32 = 768;
pub const IDM_COPY: u32 = 769;
pub const IDM_PASTE: u32 = 770;
pub const IDM_DELETE: u32 = 771;

// Authentic Windows 10 Edit control messages used by notepad.exe.
pub const EM_GETZOOM: u32 = 0x04E0;
pub const EM_SETZOOM: u32 = 0x04E1;
pub const EM_GETENDOFLINE: u32 = 0x150D;
pub const EM_SEARCHWEB: u32 = 0x150F;
pub const EM_GETCARETINDEX: u32 = 0x1512;
pub const EM_LINEFROMCHAR_EX: u32 = 0x1513;
pub const EM_LINEINDEX_EX: u32 = 0x1514;

// Main window child control IDs (verified from _CreateEditControl@16 and _NPInit@16).
pub const ID_EDIT: u32 = 15;
pub const ID_STATUSBAR: u32 = 1025;

// Dialog resource IDs (verified from _NPCommand@12, _NpPrintGivenDC@4, _PageSetupHookProc@16).
pub const IDD_PRINT_ABORT: u32 = 11;
pub const IDD_PAGE_SETUP: u32 = 12;
pub const IDD_GOTO: u32 = 14;
pub const IDD_ENCODING: u32 = 15;

// Dialog control IDs (verified from _AbortDlgProc@16, _PageSetupHookProc@16, _GotoDlgProc@16).
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_PRINT_FILE: u32 = 20;
pub const IDC_PRINT_PAGE: u32 = 21;
pub const IDC_HEADER_EDIT: u32 = 30;
pub const IDC_FOOTER_EDIT: u32 = 31;
pub const IDC_PAGESETUP_HELP_LINK: u32 = 34;
pub const IDC_ENCODING_COMBO: u32 = 257;
pub const IDC_GOTO_LINE_EDIT: u32 = 258;
pub const IDC_ORIENT_PORTRAIT: u32 = 1056;
pub const IDC_ORIENT_LANDSCAPE: u32 = 1057;
pub const IDC_MARGIN_LEFT: u32 = 1155;
pub const IDC_MARGIN_TOP: u32 = 1156;
pub const IDC_MARGIN_RIGHT: u32 = 1157;
pub const IDC_MARGIN_BOTTOM: u32 = 1158;

// Zoom limits verified from _NPCommand@12 (0x22 = +10 clamped to 500, 0x23 = -10 clamped to 10).
pub const ZOOM_MIN_PERCENT: u32 = 10;
pub const ZOOM_MAX_PERCENT: u32 = 500;
pub const ZOOM_DEFAULT_PERCENT: u32 = 100;
pub const ZOOM_STEP_PERCENT: u32 = 10;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_HSCROLL: u32 = 0x0010_0000;
const ES_MULTILINE: u32 = 0x0004;
const ES_AUTOVSCROLL: u32 = 0x0040;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_NOHIDESEL: u32 = 0x0100;
const SBARS_SIZEGRIP: u32 = 0x0100;

pub const DLG_PRINT_ABORT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5003_0001,
        ex_style: 0,
        x: 84,
        y: 44,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Now Printing",
        style: 0x5002_0001,
        ex_style: 0,
        x: 0,
        y: 8,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_PRINT_FILE,
        class_name: "STATIC",
        text: "",
        style: 0x5002_8001,
        ex_style: 0,
        x: 0,
        y: 18,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_PRINT_PAGE,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0001,
        ex_style: 0,
        x: 0,
        y: 28,
        cx: 200,
        cy: 8,
    },
];

pub const DLG_PRINT_ABORT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PRINT_ABORT,
    title: "Notepad",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00C0,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 200,
    cy: 64,
    controls: DLG_PRINT_ABORT_CONTROLS,
};

pub const DLG_PAGE_SETUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1073,
        class_name: "BUTTON",
        text: "Paper",
        style: 0x5002_0007,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 224,
        cy: 56,
    },
    RecompControlSpec {
        id: 1089,
        class_name: "STATIC",
        text: "Si&ze:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 16,
        y: 24,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1137,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5023_0103,
        ex_style: 0,
        x: 64,
        y: 23,
        cx: 160,
        cy: 160,
    },
    RecompControlSpec {
        id: 1090,
        class_name: "STATIC",
        text: "&Source:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 16,
        y: 45,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1138,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5023_0103,
        ex_style: 0,
        x: 64,
        y: 42,
        cx: 160,
        cy: 160,
    },
    RecompControlSpec {
        id: 1072,
        class_name: "BUTTON",
        text: "Orientation",
        style: 0x5002_0007,
        ex_style: 0,
        x: 8,
        y: 69,
        cx: 64,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_ORIENT_PORTRAIT,
        class_name: "BUTTON",
        text: "P&ortrait",
        style: 0x5003_0009,
        ex_style: 0,
        x: 16,
        y: 82,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ORIENT_LANDSCAPE,
        class_name: "BUTTON",
        text: "L&andscape",
        style: 0x5000_0009,
        ex_style: 0,
        x: 16,
        y: 103,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1075,
        class_name: "BUTTON",
        text: "Margins (inches)",
        style: 0x5002_0007,
        ex_style: 0,
        x: 80,
        y: 69,
        cx: 152,
        cy: 56,
    },
    RecompControlSpec {
        id: 1102,
        class_name: "STATIC",
        text: "&Left:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 88,
        y: 85,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_MARGIN_LEFT,
        class_name: "EDIT",
        text: "",
        style: 0x5083_0080,
        ex_style: 0,
        x: 120,
        y: 82,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 1103,
        class_name: "STATIC",
        text: "&Right:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 164,
        y: 85,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_MARGIN_RIGHT,
        class_name: "EDIT",
        text: "",
        style: 0x5083_0080,
        ex_style: 0,
        x: 196,
        y: 82,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 1104,
        class_name: "STATIC",
        text: "&Top:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 88,
        y: 104,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_MARGIN_TOP,
        class_name: "EDIT",
        text: "",
        style: 0x5083_0080,
        ex_style: 0,
        x: 120,
        y: 103,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 1105,
        class_name: "STATIC",
        text: "&Bottom:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 164,
        y: 104,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_MARGIN_BOTTOM,
        class_name: "EDIT",
        text: "",
        style: 0x5083_0080,
        ex_style: 0,
        x: 196,
        y: 103,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 32,
        class_name: "STATIC",
        text: "&Header:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 8,
        y: 135,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_HEADER_EDIT,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0,
        x: 54,
        y: 134,
        cx: 178,
        cy: 12,
    },
    RecompControlSpec {
        id: 33,
        class_name: "STATIC",
        text: "&Footer:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 8,
        y: 155,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FOOTER_EDIT,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0,
        x: 54,
        y: 154,
        cx: 178,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PAGESETUP_HELP_LINK,
        class_name: "SysLink",
        text: "<a>Input values</a>",
        style: 0x5001_0000,
        ex_style: 0,
        x: 54,
        y: 172,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: 1076,
        class_name: "BUTTON",
        text: "Preview",
        style: 0x5002_0007,
        ex_style: 0,
        x: 240,
        y: 8,
        cx: 108,
        cy: 158,
    },
    RecompControlSpec {
        id: 1080,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0005,
        ex_style: 0,
        x: 261,
        y: 32,
        cx: 66,
        cy: 96,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5003_0001,
        ex_style: 0,
        x: 240,
        y: 174,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 298,
        y: 174,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PAGE_SETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_SETUP,
    title: "Page Setup",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C4,
    ex_style: 0x0000_0400,
    x: 32,
    y: 32,
    cx: 356,
    cy: 196,
    controls: DLG_PAGE_SETUP_CONTROLS,
};

pub const DLG_GOTO_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Line number:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GOTO_LINE_EDIT,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2080,
        ex_style: 0,
        x: 7,
        y: 18,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Go To",
        style: 0x5001_0001,
        ex_style: 0,
        x: 52,
        y: 39,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 107,
        y: 39,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_GOTO: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GOTO,
    title: "Go To Line",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C4,
    ex_style: 0,
    x: 43,
    y: 43,
    cx: 164,
    cy: 60,
    controls: DLG_GOTO_CONTROLS,
};

pub const DLG_ENCODING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 259,
        class_name: "STATIC",
        text: "&Encoding:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 65,
        y: 2,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_ENCODING_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0,
        x: 120,
        y: 0,
        cx: 126,
        cy: 80,
    },
];

pub const DLG_ENCODING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ENCODING,
    title: "",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x4000_0444,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 300,
    cy: 18,
    controls: DLG_ENCODING_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_PRINT_ABORT,
    DLG_PAGE_SETUP,
    DLG_GOTO,
    DLG_ENCODING,
];

// Authentic Windows 10 notepad.exe RT_MENU (res ID 1, verified from NPRegister + _NPCommand@12).
pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_NEW, flags: 0, text: "&New\tCtrl+N", children: &[] },
    RecompMenuItem { id: IDM_OPEN, flags: 0, text: "&Open...\tCtrl+O", children: &[] },
    RecompMenuItem { id: IDM_SAVE, flags: 0, text: "&Save\tCtrl+S", children: &[] },
    RecompMenuItem { id: IDM_SAVEAS, flags: 0, text: "Save &As...", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem { id: IDM_PAGESETUP, flags: 0, text: "Page Set&up...", children: &[] },
    RecompMenuItem { id: IDM_PRINT, flags: 0, text: "&Print...\tCtrl+P", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem { id: IDM_EXIT, flags: 0x0080, text: "E&xit", children: &[] },
];

pub const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_UNDO, flags: 0, text: "&Undo\tCtrl+Z", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem { id: IDM_CUT, flags: 0, text: "Cu&t\tCtrl+X", children: &[] },
    RecompMenuItem { id: IDM_COPY, flags: 0, text: "&Copy\tCtrl+C", children: &[] },
    RecompMenuItem { id: IDM_PASTE, flags: 0, text: "&Paste\tCtrl+V", children: &[] },
    RecompMenuItem { id: IDM_DELETE, flags: 0, text: "De&lete\tDel", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem {
        id: IDM_SEARCH_BING,
        flags: 0,
        text: "Search with &Bing...\tCtrl+E",
        children: &[],
    },
    RecompMenuItem { id: IDM_FIND, flags: 0, text: "&Find...\tCtrl+F", children: &[] },
    RecompMenuItem { id: IDM_FINDNEXT, flags: 0, text: "Find &Next\tF3", children: &[] },
    RecompMenuItem { id: IDM_REPLACE, flags: 0, text: "&Replace...\tCtrl+H", children: &[] },
    RecompMenuItem { id: IDM_GOTO, flags: 0, text: "&Go To...\tCtrl+G", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem { id: IDM_SELECTALL, flags: 0, text: "Select &All\tCtrl+A", children: &[] },
    RecompMenuItem { id: IDM_TIMEDATE, flags: 0x0080, text: "Time/&Date\tF5", children: &[] },
];

pub const MENU_FORMAT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_WORDWRAP, flags: 0, text: "&Word Wrap", children: &[] },
    RecompMenuItem { id: IDM_FONT, flags: 0x0080, text: "&Font...", children: &[] },
];

pub const MENU_VIEW_ZOOM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_ZOOMIN, flags: 0, text: "Zoom &In\tCtrl+Plus", children: &[] },
    RecompMenuItem { id: IDM_ZOOMOUT, flags: 0, text: "Zoom &Out\tCtrl+Minus", children: &[] },
    RecompMenuItem {
        id: IDM_ZOOMDEFAULT,
        flags: 0x0080,
        text: "&Restore Default Zoom\tCtrl+0",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: 0x0010, text: "&Zoom", children: MENU_VIEW_ZOOM_ITEMS },
    RecompMenuItem { id: IDM_STATUSBAR, flags: 0x0080, text: "&Status Bar", children: &[] },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HELP_TOPICS, flags: 0, text: "View &Help", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem { id: IDM_ABOUT, flags: 0x0080, text: "&About Notepad", children: &[] },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: 0x0010, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: 0x0010, text: "&Edit", children: MENU_EDIT_ITEMS },
    RecompMenuItem { id: 0, flags: 0x0010, text: "F&ormat", children: MENU_FORMAT_ITEMS },
    RecompMenuItem { id: 0, flags: 0x0010, text: "&View", children: MENU_VIEW_ITEMS },
    RecompMenuItem { id: 0, flags: 0x0090, text: "&Help", children: MENU_HELP_ITEMS },
];

// Authentic Windows 10 notepad.exe accelerator tables (GlobalAcc, MainAcc, SlipUpAcc).
// GlobalAcc is translated before IsDialogMessageW in _WinMain@16.
pub const ACCEL_GLOBALACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x00BB, cmd: IDM_ZOOMIN as u16 }, // Ctrl+Plus (VK_OEM_PLUS)
    RecompAccel { virt: 0x09, key: 0x006B, cmd: IDM_ZOOMIN as u16 }, // Ctrl+Add (VK_ADD)
    RecompAccel { virt: 0x09, key: 0x00BD, cmd: IDM_ZOOMOUT as u16 }, // Ctrl+Minus (VK_OEM_MINUS)
    RecompAccel { virt: 0x09, key: 0x006D, cmd: IDM_ZOOMOUT as u16 }, // Ctrl+Subtract (VK_SUBTRACT)
    RecompAccel { virt: 0x09, key: 0x0030, cmd: IDM_ZOOMDEFAULT as u16 }, // Ctrl+0
    RecompAccel { virt: 0x89, key: 0x0060, cmd: IDM_ZOOMDEFAULT as u16 }, // Ctrl+Numpad0
];

pub const ACCEL_MAINACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x004E, cmd: IDM_NEW as u16 }, // Ctrl+N
    RecompAccel { virt: 0x09, key: 0x004F, cmd: IDM_OPEN as u16 }, // Ctrl+O
    RecompAccel { virt: 0x09, key: 0x0053, cmd: IDM_SAVE as u16 }, // Ctrl+S
    RecompAccel { virt: 0x09, key: 0x0050, cmd: IDM_PRINT as u16 }, // Ctrl+P
    RecompAccel { virt: 0x09, key: 0x002D, cmd: IDM_COPY as u16 }, // Ctrl+Ins
    RecompAccel { virt: 0x01, key: 0x0070, cmd: IDM_HELP_TOPICS as u16 }, // F1
    RecompAccel { virt: 0x01, key: 0x0072, cmd: IDM_FINDNEXT as u16 }, // F3
    RecompAccel { virt: 0x01, key: 0x0074, cmd: IDM_TIMEDATE as u16 }, // F5
    RecompAccel { virt: 0x09, key: 0x0045, cmd: IDM_SEARCH_BING as u16 }, // Ctrl+E
    RecompAccel { virt: 0x09, key: 0x0047, cmd: IDM_GOTO as u16 }, // Ctrl+G
    RecompAccel { virt: 0x09, key: 0x0046, cmd: IDM_FIND as u16 }, // Ctrl+F
    RecompAccel { virt: 0x09, key: 0x0048, cmd: IDM_REPLACE as u16 }, // Ctrl+H
    RecompAccel { virt: 0x11, key: 0x0008, cmd: IDM_UNDO as u16 }, // Alt+Backspace
    RecompAccel { virt: 0x09, key: 0x005A, cmd: IDM_UNDO as u16 }, // Ctrl+Z
    RecompAccel { virt: 0x09, key: 0x0058, cmd: IDM_CUT as u16 }, // Ctrl+X
    RecompAccel { virt: 0x09, key: 0x0043, cmd: IDM_COPY as u16 }, // Ctrl+C
    RecompAccel { virt: 0x09, key: 0x0056, cmd: IDM_PASTE as u16 }, // Ctrl+V
    RecompAccel { virt: 0x89, key: 0x0041, cmd: IDM_SELECTALL as u16 }, // Ctrl+A
];

pub const ACCEL_SLIPUPACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x004E, cmd: IDM_NEW as u16 },
    RecompAccel { virt: 0x09, key: 0x004F, cmd: IDM_OPEN as u16 },
    RecompAccel { virt: 0x09, key: 0x0053, cmd: IDM_SAVE as u16 },
    RecompAccel { virt: 0x09, key: 0x0050, cmd: IDM_PRINT as u16 },
    RecompAccel { virt: 0x09, key: 0x002D, cmd: IDM_COPY as u16 },
    RecompAccel { virt: 0x01, key: 0x0070, cmd: IDM_HELP_TOPICS as u16 },
    RecompAccel { virt: 0x01, key: 0x0072, cmd: IDM_FINDNEXT as u16 },
    RecompAccel { virt: 0x01, key: 0x0074, cmd: IDM_TIMEDATE as u16 },
    RecompAccel { virt: 0x09, key: 0x0047, cmd: IDM_GOTO as u16 },
    RecompAccel { virt: 0x09, key: 0x0046, cmd: IDM_FIND as u16 },
    RecompAccel { virt: 0x09, key: 0x0048, cmd: IDM_REPLACE as u16 },
    RecompAccel { virt: 0x11, key: 0x0008, cmd: IDM_UNDO as u16 },
    RecompAccel { virt: 0x09, key: 0x005A, cmd: IDM_UNDO as u16 },
    RecompAccel { virt: 0x09, key: 0x0058, cmd: IDM_CUT as u16 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: IDM_COPY as u16 },
    RecompAccel { virt: 0x09, key: 0x0056, cmd: IDM_PASTE as u16 },
    RecompAccel { virt: 0x09, key: 0x0041, cmd: IDM_SELECTALL as u16 },
    RecompAccel { virt: 0x01, key: 0x001B, cmd: IDM_EXIT as u16 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: IDM_EXIT as u16 },
    RecompAccel { virt: 0x09, key: 0x0044, cmd: IDM_EXIT as u16 },
    RecompAccel { virt: 0x89, key: 0x005A, cmd: IDM_EXIT as u16 },
];

// Authentic Windows 10 notepad.exe string table IDs 1..=56 (verified from rgsz at 0x4011f0).
pub const STRINGS: &[(u32, &str)] = &[
    (1, "Cannot open the %% file.\n\nMake sure a disk is in the drive you specified."),
    (2, "Cannot find the %% file.\n\nDo you want to create a new file?"),
    (3, "Do you want to save changes to %%?"),
    (4, "Untitled"),
    (5, "%1 - Notepad"),
    (6, "Cannot find \"%%\""),
    (7, "Not enough memory available to complete this operation. Quit one or more applications to increase available memory, and then try again."),
    (8, "The %% file is too large for Notepad.\n\nUse another editor to edit the file."),
    (9, "Notepad"),
    (10, "Failed to Initialize File Dialogs. Change the Filename and try again."),
    (11, "Failed to Initialize Print Dialogs. Make sure that your printer is connected properly and use Control Panel to verify that the printer is configured properly."),
    (12, "Cannot print the %% file. Be sure that your printer is connected properly and use Control Panel to verify that the printer is configured properly."),
    (13, "Not a valid file name."),
    (14, "Cannot create the %% file.\n\nMake sure that the path and filename are correct."),
    (15, "Cannot carry out the Word Wrap command because there is too much text in the file."),
    (16, "%%"),
    (17, "notepad.chm"),
    (18, "&f"),
    (19, "Page &p"),
    (20, "Text Documents (*.txt)"),
    (21, "All Files (*.*)"),
    (22, "Open"),
    (23, "Save As"),
    (24, "You cannot quit Windows because the Save As dialog\nbox in Notepad is open. Switch to Notepad, close this\ndialog box, and then try quitting Windows again."),
    (25, "Cannot access your printer.\nBe sure that your printer is connected properly and use Control Panel to verify that the printer is configured properly."),
    (26, "%%\nYou do not have permission to open this file. See the owner of the file or an administrator to obtain permission."),
    (27, "%%\nThis file contains characters in Unicode format which will be lost if you save this file as an ANSI encoded text file. To keep the Unicode information, click Cancel below and then select one of the Unicode options from the Encoding drop down list. Continue?"),
    (28, "Page too small to print one line.\nTry printing using smaller font."),
    (29, "Common Dialog error (0x%04x)"),
    (30, "Notepad - Goto Line"),
    (31, "The line number is beyond the total number of lines"),
    (32, "ANSI"),
    (33, "Unicode"),
    (34, "Unicode big endian"),
    (35, "UTF-8"),
    (36, "Page %d"),
    (37, "   Ln %d, Col %d  "),
    (38, " Compressed,"),
    (39, " Encrypted,"),
    (40, " Hidden,"),
    (41, " Offline,"),
    (42, " ReadOnly,"),
    (43, " System,"),
    (44, " File"),
    (45, "fFpPtTdDcCrRlL"),
    (46, "&Encoding:"),
    (47, "Cannot carry out the Word Wrap command because there is too much text in the file."),
    (48, "&Save"),
    (49, "Do&n't Save"),
    (50, "Cancel"),
    (51, "Windows (CRLF)"),
    (52, "Unix (LF)"),
    (53, "Macintosh (CR)"),
    (54, "Cannot find from top"),
    (55, "Cannot find from bottom"),
    (56, "%d%%"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS
        .binary_search_by_key(&id, |(sid, _)| *sid)
        .ok()
        .map(|idx| STRINGS[idx].1)
}

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().find(|d| d.res_id == res_id)
}

/// Windows 10 Notepad line-ending mode (`EM_GETENDOFLINE` values 1, 2, 3 in `_UpdateStatusBarEOL@4`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineEndingMode {
    Crlf = 1,
    Cr = 2,
    Lf = 3,
}

impl LineEndingMode {
    pub fn detect(text: &str) -> Self {
        let bytes = text.as_bytes();
        for i in 0..bytes.len() {
            if bytes[i] == b'\r' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    return Self::Crlf;
                }
                return Self::Cr;
            }
            if bytes[i] == b'\n' {
                return Self::Lf;
            }
        }
        Self::Crlf
    }

    pub fn status_label(self) -> &'static str {
        match self {
            Self::Crlf => load_string(51).unwrap_or("Windows (CRLF)"),
            Self::Lf => load_string(52).unwrap_or("Unix (LF)"),
            Self::Cr => load_string(53).unwrap_or("Macintosh (CR)"),
        }
    }
}

/// Windows 10 Notepad file encoding options (`_AddEncodingComboBox@4` indices 0..=3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextEncoding {
    Ansi = 0,
    Utf16Le = 1,
    Utf16Be = 2,
    Utf8 = 3,
}

impl TextEncoding {
    pub fn label(self) -> &'static str {
        match self {
            Self::Ansi => load_string(32).unwrap_or("ANSI"),
            Self::Utf16Le => load_string(33).unwrap_or("Unicode"),
            Self::Utf16Be => load_string(34).unwrap_or("Unicode big endian"),
            Self::Utf8 => load_string(35).unwrap_or("UTF-8"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageSetupState {
    pub header: String,
    pub footer: String,
    pub margin_left: String,
    pub margin_right: String,
    pub margin_top: String,
    pub margin_bottom: String,
    pub landscape: bool,
}

impl Default for PageSetupState {
    fn default() -> Self {
        Self {
            header: "&f".to_string(),
            footer: "Page &p".to_string(),
            margin_left: "0.75".to_string(),
            margin_right: "0.75".to_string(),
            margin_top: "1".to_string(),
            margin_bottom: "1".to_string(),
            landscape: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct UndoSnapshot {
    text: String,
    sel_start: usize,
    sel_end: usize,
}

/// Live reassembled Windows 10 Notepad runtime.
#[derive(Clone, Debug)]
pub struct Win10NotepadRecomp {
    pub root_hwnd: u32,
    pub edit_hwnd: RecompHwnd,
    pub statusbar_hwnd: RecompHwnd,
    pub status_parts: [String; 4],
    pub status_part_edges: [i32; 4],
    pub title: String,
    pub filename: String,
    pub modified: bool,
    pub word_wrap: bool,
    pub status_bar_visible: bool,
    pub line_ending: LineEndingMode,
    pub encoding: TextEncoding,
    pub zoom_percent: u32,
    pub dpi: u32,
    pub sel_start: usize,
    pub sel_end: usize,
    pub clipboard: String,
    pub search_query: String,
    pub replace_text: String,
    pub match_case: bool,
    pub wrap_around: bool,
    pub search_reverse: bool,
    pub font_name: String,
    pub point_size_tenths: i32,
    pub time_date_stamp: String,
    pub page_setup: PageSetupState,
    pub last_saved_text: Option<String>,
    pub last_bing_query: Option<String>,
    pub last_help_url: Option<&'static str>,
    pub exit_requested: bool,
    pub last_command: Option<u32>,
    sel_anchor: usize,
    menu_state: super::ClassicMenuState,
    undo_snapshot: Option<UndoSnapshot>,
    active_dialog: Option<RecompDialogTree>,
    next_dialog_hwnd: u32,
}

impl Default for Win10NotepadRecomp {
    fn default() -> Self {
        Self::new(0x0001_0000, 720, 480)
    }
}

impl Win10NotepadRecomp {
    pub fn new(root_hwnd: u32, client_w: i32, client_h: i32) -> Self {
        let status_h = 22;
        let w = client_w.max(1);
        let h = client_h.max(1);
        let edit_hwnd = RecompHwnd {
            hwnd: root_hwnd + 1,
            control_id: ID_EDIT,
            class_name: "EDIT",
            text: String::new(),
            style: WS_CHILD
                | WS_VISIBLE
                | WS_VSCROLL
                | WS_HSCROLL
                | ES_MULTILINE
                | ES_AUTOVSCROLL
                | ES_AUTOHSCROLL
                | ES_NOHIDESEL,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: 0,
                w,
                h: (h - status_h).max(1),
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let statusbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 2,
            control_id: ID_STATUSBAR,
            class_name: "msctls_statusbar32",
            text: String::new(),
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
        let untitled = load_string(4).unwrap_or("Untitled");
        let mut np = Self {
            root_hwnd,
            edit_hwnd,
            statusbar_hwnd,
            status_parts: [
                String::new(),
                LineEndingMode::Crlf.status_label().to_string(),
                "   Ln 1, Col 1  ".to_string(),
                "100%".to_string(),
            ],
            status_part_edges: Self::compute_status_part_edges(w),
            title: Self::format_title(untitled),
            filename: untitled.to_string(),
            modified: false,
            word_wrap: false,
            // Authentic Windows 10 default: _GetGlobals@0 reads StatusBar with default 1.
            status_bar_visible: true,
            line_ending: LineEndingMode::Crlf,
            encoding: TextEncoding::Utf8,
            zoom_percent: ZOOM_DEFAULT_PERCENT,
            dpi: 96,
            sel_start: 0,
            sel_end: 0,
            clipboard: String::new(),
            search_query: String::new(),
            replace_text: String::new(),
            match_case: false,
            wrap_around: true,
            search_reverse: false,
            font_name: "Consolas".to_string(),
            point_size_tenths: 110,
            time_date_stamp: "12:00 PM 10/1/2019".to_string(),
            page_setup: PageSetupState::default(),
            last_saved_text: None,
            last_bing_query: None,
            last_help_url: None,
            exit_requested: false,
            last_command: None,
            sel_anchor: 0,
            menu_state: super::ClassicMenuState::default(),
            undo_snapshot: None,
            active_dialog: None,
            next_dialog_hwnd: root_hwnd + 0x100,
        };
        np.update_status_bar();
        np
    }

    /// Exact 4-part status bar edge calculation from `_NPSize@8`:
    /// `[w/2, 4*w/6, 5*w/6, -1]`.
    pub const fn compute_status_part_edges(client_w: i32) -> [i32; 4] {
        [client_w / 2, (4 * client_w) / 6, (5 * client_w) / 6, -1]
    }

    /// Exact DPI-scaled font pixel height from `WM_DPICHANGED` (`0x2E0`) in `_NPWndProc@16`:
    /// `lfHeight = -MulDiv(iPointSize, DpiForWindow, 720)`.
    pub const fn font_height_px(&self) -> i32 {
        -mul_div(self.point_size_tenths, self.dpi as i32, 720)
    }

    pub fn set_dpi(&mut self, dpi: u32) {
        self.dpi = dpi.max(48);
    }

    pub fn resize_client(&mut self, client_w: i32, client_h: i32) {
        let w = client_w.max(1);
        let h = client_h.max(1);
        let status_h = self.statusbar_hwnd.rect.h;
        self.status_part_edges = Self::compute_status_part_edges(w);
        self.statusbar_hwnd.rect = PxRect {
            x: 0,
            y: (h - status_h).max(0),
            w,
            h: status_h,
        };
        let edit_h = if self.status_bar_visible {
            (h - status_h).max(1)
        } else {
            h
        };
        self.edit_hwnd.rect = PxRect {
            x: 0,
            y: 0,
            w,
            h: edit_h,
        };
    }

    fn format_title(name: &str) -> String {
        let fmt = load_string(5).unwrap_or("%1 - Notepad");
        fmt.replace("%1", name)
    }

    fn update_title(&mut self) {
        let base = Self::format_title(&self.filename);
        self.title = if self.modified {
            format!("*{base}")
        } else {
            base
        };
    }

    pub fn text(&self) -> &str {
        &self.edit_hwnd.text
    }

    pub fn set_text(&mut self, text: impl Into<String>) {
        self.push_undo();
        self.edit_hwnd.text = text.into();
        self.line_ending = LineEndingMode::detect(&self.edit_hwnd.text);
        let len = self.edit_hwnd.text.len();
        self.sel_start = len;
        self.sel_end = len;
        self.sel_anchor = len;
        self.modified = true;
        self.update_title();
        self.update_status_bar();
    }

    pub fn open_document(&mut self, filename: impl Into<String>, content: impl Into<String>) {
        self.filename = filename.into();
        self.edit_hwnd.text = content.into();
        self.line_ending = LineEndingMode::detect(&self.edit_hwnd.text);
        self.sel_start = 0;
        self.sel_end = 0;
        self.sel_anchor = 0;
        self.modified = false;
        self.undo_snapshot = None;
        self.status_parts[0].clear();
        self.update_title();
        self.update_status_bar();
    }

    pub fn set_selection(&mut self, start: usize, end: usize) {
        let len = self.edit_hwnd.text.len();
        let s = start.min(len);
        let e = end.min(len);
        self.sel_anchor = s;
        self.sel_start = s.min(e);
        self.sel_end = s.max(e);
        self.update_status_bar();
    }

    pub fn active_menu(&self) -> Option<usize> {
        self.menu_state.active_menu
    }

    pub fn hovered_menu(&self) -> Option<usize> {
        self.menu_state.hovered_menu
    }

    pub fn hovered_dropdown_item(&self) -> Option<usize> {
        self.menu_state.hovered_dropdown_item
    }

    fn disabled_menu_ids(&self) -> Vec<u32> {
        let mut out = Vec::new();
        let has_sel = self.sel_start < self.sel_end;
        if self.undo_snapshot.is_none() {
            out.push(IDM_UNDO);
        }
        if !has_sel {
            out.push(IDM_CUT);
            out.push(IDM_COPY);
            out.push(IDM_DELETE);
            out.push(IDM_SEARCH_BING);
        }
        if self.clipboard.is_empty() {
            out.push(IDM_PASTE);
        }
        if self.edit_hwnd.text.is_empty() {
            out.push(IDM_FIND);
            out.push(IDM_FINDNEXT);
        }
        if self.word_wrap {
            out.push(IDM_GOTO);
        }
        out
    }

    fn checked_menu_ids(&self) -> Vec<u32> {
        let mut out = Vec::new();
        if self.word_wrap {
            out.push(IDM_WORDWRAP);
        }
        if self.status_bar_visible {
            out.push(IDM_STATUSBAR);
        }
        out
    }

    pub fn handle_mouse_move(&mut self, x: i32, y: i32, width: u32) -> bool {
        let disabled = self.disabled_menu_ids();
        super::classic_menu_mouse_move(&mut self.menu_state, MENU_MAIN, &disabled, width, x, y)
    }

    pub fn handle_mouse_down(&mut self, x: i32, y: i32, width: u32) -> bool {
        let disabled = self.disabled_menu_ids();
        match super::classic_menu_mouse_down(&mut self.menu_state, MENU_MAIN, &disabled, width, x, y) {
            super::ClassicMenuAction::Command(cmd) => self.wm_command(cmd),
            super::ClassicMenuAction::MenuOpened(_) | super::ClassicMenuAction::MenuClosed => true,
            super::ClassicMenuAction::None => false,
        }
    }

    pub fn caret_line_col(&self) -> (usize, usize) {
        let prefix = &self.edit_hwnd.text[..self.sel_end.min(self.edit_hwnd.text.len())];
        let bytes = prefix.as_bytes();
        let mut line = 1usize;
        let mut col = 1usize;
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'\r' {
                line += 1;
                col = 1;
                if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    i += 2;
                } else {
                    i += 1;
                }
            } else if bytes[i] == b'\n' {
                line += 1;
                col = 1;
                i += 1;
            } else {
                let ch = prefix[i..].chars().next().unwrap();
                col += 1;
                i += ch.len_utf8();
            }
        }
        (line, col)
    }

    fn update_status_bar(&mut self) {
        let (line, col) = self.caret_line_col();
        self.status_parts[1] = self.line_ending.status_label().to_string();
        self.status_parts[2] = format!("   Ln {line}, Col {col}  ");
        self.status_parts[3] = format!("{}%", self.zoom_percent);
        // In Windows 10 Notepad, Status Bar remains available even when Word Wrap is ON.
        self.statusbar_hwnd.visible = self.status_bar_visible;
        if self.status_bar_visible {
            self.statusbar_hwnd.style |= WS_VISIBLE;
        } else {
            self.statusbar_hwnd.style &= !WS_VISIBLE;
        }
        self.statusbar_hwnd.text = format!(
            "{} | {} | {} | {}",
            self.status_parts[0], self.status_parts[1], self.status_parts[2], self.status_parts[3]
        );
    }

    fn push_undo(&mut self) {
        self.undo_snapshot = Some(UndoSnapshot {
            text: self.edit_hwnd.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        });
    }

    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base = self.next_dialog_hwnd;
        self.next_dialog_hwnd += 0x100;
        let mut tree = RecompDialogTree::from_spec(spec, base, DialogBaseUnits::SEGOE_UI_9);
        match res_id {
            IDD_GOTO => {
                let (line, _) = self.caret_line_col();
                tree.set_dlg_item_text(IDC_GOTO_LINE_EDIT, line.to_string());
            }
            IDD_PAGE_SETUP => {
                tree.set_dlg_item_text(IDC_HEADER_EDIT, self.page_setup.header.clone());
                tree.set_dlg_item_text(IDC_FOOTER_EDIT, self.page_setup.footer.clone());
                tree.set_dlg_item_text(IDC_MARGIN_LEFT, self.page_setup.margin_left.clone());
                tree.set_dlg_item_text(IDC_MARGIN_RIGHT, self.page_setup.margin_right.clone());
                tree.set_dlg_item_text(IDC_MARGIN_TOP, self.page_setup.margin_top.clone());
                tree.set_dlg_item_text(IDC_MARGIN_BOTTOM, self.page_setup.margin_bottom.clone());
                for c in &mut tree.children {
                    if c.control_id == IDC_ORIENT_PORTRAIT {
                        c.checked = !self.page_setup.landscape;
                    } else if c.control_id == IDC_ORIENT_LANDSCAPE {
                        c.checked = self.page_setup.landscape;
                    }
                }
            }
            IDD_PRINT_ABORT => {
                tree.set_dlg_item_text(IDC_PRINT_FILE, self.filename.clone());
                tree.set_dlg_item_text(IDC_PRINT_PAGE, "Page 1".to_string());
            }
            IDD_ENCODING => {
                tree.set_dlg_item_text(IDC_ENCODING_COMBO, self.encoding.label().to_string());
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

    /// Applies the active Go To Line dialog (`IDD_GOTO = 14`) and moves caret to line N (1-based).
    pub fn confirm_goto_dialog(&mut self) -> Result<usize, &'static str> {
        let line_text = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_GOTO)
            .and_then(|d| d.get_dlg_item_text(IDC_GOTO_LINE_EDIT))
            .ok_or("Go To dialog not open")?
            .trim()
            .to_string();
        let target_line: usize = line_text.parse().map_err(|_| "Invalid line number")?;
        if target_line == 0 {
            return Err("Line number must be >= 1");
        }
        let bytes = self.edit_hwnd.text.as_bytes();
        let mut current_line = 1usize;
        let mut byte_pos = 0usize;
        let mut i = 0usize;
        while i < bytes.len() && current_line < target_line {
            if bytes[i] == b'\r' {
                current_line += 1;
                i += if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    2
                } else {
                    1
                };
                byte_pos = i;
            } else if bytes[i] == b'\n' {
                current_line += 1;
                i += 1;
                byte_pos = i;
            } else {
                i += 1;
            }
        }
        if current_line < target_line {
            return Err(load_string(31).unwrap_or("The line number is beyond the total number of lines"));
        }
        self.sel_start = byte_pos;
        self.sel_end = byte_pos;
        self.active_dialog = None;
        self.update_status_bar();
        Ok(target_line)
    }

    /// Applies the active Page Setup dialog (`IDD_PAGE_SETUP = 12`).
    pub fn confirm_page_setup_dialog(&mut self) -> bool {
        let Some(dlg) = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_PAGE_SETUP)
        else {
            return false;
        };
        if let Some(v) = dlg.get_dlg_item_text(IDC_HEADER_EDIT) {
            self.page_setup.header = v.to_string();
        }
        if let Some(v) = dlg.get_dlg_item_text(IDC_FOOTER_EDIT) {
            self.page_setup.footer = v.to_string();
        }
        if let Some(v) = dlg.get_dlg_item_text(IDC_MARGIN_LEFT) {
            self.page_setup.margin_left = v.to_string();
        }
        if let Some(v) = dlg.get_dlg_item_text(IDC_MARGIN_RIGHT) {
            self.page_setup.margin_right = v.to_string();
        }
        if let Some(v) = dlg.get_dlg_item_text(IDC_MARGIN_TOP) {
            self.page_setup.margin_top = v.to_string();
        }
        if let Some(v) = dlg.get_dlg_item_text(IDC_MARGIN_BOTTOM) {
            self.page_setup.margin_bottom = v.to_string();
        }
        if let Some(c) = dlg
            .children
            .iter()
            .find(|c| c.control_id == IDC_ORIENT_LANDSCAPE)
        {
            self.page_setup.landscape = c.checked;
        }
        self.active_dialog = None;
        true
    }

    /// Dispatches an authentic Windows 10 `notepad.exe` `WM_COMMAND` identifier.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_NEW => {
                self.push_undo();
                self.edit_hwnd.text.clear();
                self.sel_start = 0;
                self.sel_end = 0;
                self.sel_anchor = 0;
                self.modified = false;
                self.line_ending = LineEndingMode::Crlf;
                self.status_parts[0].clear();
                let untitled = load_string(4).unwrap_or("Untitled");
                self.filename = untitled.to_string();
                self.update_title();
                self.update_status_bar();
                true
            }
            IDM_OPEN => {
                self.open_dialog(IDD_ENCODING);
                true
            }
            IDM_SAVE | IDM_SAVEAS => {
                self.last_saved_text = Some(self.edit_hwnd.text.clone());
                self.modified = false;
                self.update_title();
                true
            }
            IDM_PAGESETUP => {
                self.open_dialog(IDD_PAGE_SETUP);
                true
            }
            IDM_PRINT => {
                self.open_dialog(IDD_PRINT_ABORT);
                true
            }
            IDM_EXIT => {
                self.exit_requested = true;
                true
            }
            IDM_UNDO => {
                if let Some(prev) = self.undo_snapshot.take() {
                    let cur = UndoSnapshot {
                        text: self.edit_hwnd.text.clone(),
                        sel_start: self.sel_start,
                        sel_end: self.sel_end,
                    };
                    self.edit_hwnd.text = prev.text;
                    self.sel_start = prev.sel_start;
                    self.sel_end = prev.sel_end;
                    self.sel_anchor = prev.sel_start;
                    self.undo_snapshot = Some(cur);
                    self.modified = true;
                    self.update_title();
                    self.update_status_bar();
                }
                true
            }
            IDM_CUT => {
                if self.sel_start < self.sel_end {
                    self.push_undo();
                    self.clipboard = self.edit_hwnd.text[self.sel_start..self.sel_end].to_string();
                    self.edit_hwnd.text.replace_range(self.sel_start..self.sel_end, "");
                    self.sel_end = self.sel_start;
                    self.sel_anchor = self.sel_start;
                    self.modified = true;
                    self.update_title();
                    self.update_status_bar();
                }
                true
            }
            IDM_COPY => {
                if self.sel_start < self.sel_end {
                    self.clipboard = self.edit_hwnd.text[self.sel_start..self.sel_end].to_string();
                }
                true
            }
            IDM_PASTE => {
                let clip = self.clipboard.clone();
                if !clip.is_empty() {
                    self.push_undo();
                    self.edit_hwnd
                        .text
                        .replace_range(self.sel_start..self.sel_end, &clip);
                    let pos = self.sel_start + clip.len();
                    self.sel_start = pos;
                    self.sel_end = pos;
                    self.sel_anchor = pos;
                    self.modified = true;
                    self.update_title();
                    self.update_status_bar();
                }
                true
            }
            IDM_DELETE => {
                if self.sel_start < self.sel_end {
                    self.push_undo();
                    self.edit_hwnd.text.replace_range(self.sel_start..self.sel_end, "");
                    self.sel_end = self.sel_start;
                    self.sel_anchor = self.sel_start;
                    self.modified = true;
                    self.update_title();
                    self.update_status_bar();
                }
                true
            }
            IDM_SEARCH_BING => {
                if self.sel_start < self.sel_end {
                    self.last_bing_query =
                        Some(self.edit_hwnd.text[self.sel_start..self.sel_end].to_string());
                }
                true
            }
            IDM_FIND | IDM_FINDNEXT => {
                self.find_next();
                true
            }
            IDM_REPLACE => {
                if !self.search_query.is_empty() {
                    let selected = &self.edit_hwnd.text[self.sel_start..self.sel_end];
                    let matches = if self.match_case {
                        selected == self.search_query
                    } else {
                        selected.eq_ignore_ascii_case(&self.search_query)
                    };
                    if matches {
                        let repl = self.replace_text.clone();
                        self.push_undo();
                        self.edit_hwnd
                            .text
                            .replace_range(self.sel_start..self.sel_end, &repl);
                        let pos = self.sel_start + repl.len();
                        self.sel_start = pos;
                        self.sel_end = pos;
                        self.sel_anchor = pos;
                        self.modified = true;
                        self.update_title();
                        self.update_status_bar();
                    }
                    self.find_next();
                }
                true
            }
            IDM_GOTO => {
                if !self.word_wrap {
                    self.open_dialog(IDD_GOTO);
                }
                true
            }
            IDM_SELECTALL => {
                self.sel_start = 0;
                self.sel_end = self.edit_hwnd.text.len();
                self.sel_anchor = 0;
                self.update_status_bar();
                true
            }
            IDM_TIMEDATE => {
                let stamp = self.time_date_stamp.clone();
                self.push_undo();
                self.edit_hwnd
                    .text
                    .replace_range(self.sel_start..self.sel_end, &stamp);
                let pos = self.sel_start + stamp.len();
                self.sel_start = pos;
                self.sel_end = pos;
                self.sel_anchor = pos;
                self.modified = true;
                self.update_title();
                self.update_status_bar();
                true
            }
            IDM_WORDWRAP => {
                self.word_wrap = !self.word_wrap;
                if self.word_wrap {
                    self.edit_hwnd.style &= !(WS_HSCROLL | ES_AUTOHSCROLL);
                } else {
                    self.edit_hwnd.style |= WS_HSCROLL | ES_AUTOHSCROLL;
                }
                self.update_status_bar();
                true
            }
            IDM_STATUSBAR => {
                self.status_bar_visible = !self.status_bar_visible;
                let w = self.edit_hwnd.rect.w;
                let h = self.statusbar_hwnd.rect.y + self.statusbar_hwnd.rect.h;
                self.resize_client(w, h);
                self.update_status_bar();
                true
            }
            IDM_ZOOMIN => {
                self.zoom_percent = (self.zoom_percent + ZOOM_STEP_PERCENT).min(ZOOM_MAX_PERCENT);
                self.update_status_bar();
                true
            }
            IDM_ZOOMOUT => {
                self.zoom_percent = self
                    .zoom_percent
                    .saturating_sub(ZOOM_STEP_PERCENT)
                    .max(ZOOM_MIN_PERCENT);
                self.update_status_bar();
                true
            }
            IDM_ZOOMDEFAULT => {
                self.zoom_percent = ZOOM_DEFAULT_PERCENT;
                self.update_status_bar();
                true
            }
            IDM_HELP_TOPICS => {
                self.last_help_url = Some(HELP_URL);
                true
            }
            IDM_FONT | IDM_ABOUT => true,
            _ => false,
        }
    }

    /// Searches forward or backward for `search_query` with authentic Windows 10
    /// wrap-around support (`_Search@4`) and status bar part 0 notifications.
    pub fn find_next(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let text = &self.edit_hwnd.text;
        let query = &self.search_query;
        let mut wrapped = false;

        let match_start = if self.search_reverse {
            let search_end = if self.sel_start != self.sel_end {
                self.sel_start
            } else {
                self.sel_end
            };
            let primary = find_last(&text[..search_end], query, self.match_case);
            if primary.is_some() {
                primary
            } else if self.wrap_around {
                wrapped = true;
                find_last(&text[search_end..], query, self.match_case).map(|r| search_end + r)
            } else {
                None
            }
        } else {
            let primary = find_first(&text[self.sel_end..], query, self.match_case)
                .map(|r| self.sel_end + r);
            if primary.is_some() {
                primary
            } else if self.wrap_around {
                wrapped = true;
                find_first(&text[..self.sel_end], query, self.match_case)
            } else {
                None
            }
        };

        if let Some(start) = match_start {
            self.sel_start = start;
            self.sel_end = start + query.len();
            self.status_parts[0] = if wrapped {
                if self.search_reverse {
                    load_string(54).unwrap_or("Cannot find from top").to_string()
                } else {
                    load_string(55)
                        .unwrap_or("Cannot find from bottom")
                        .to_string()
                }
            } else {
                String::new()
            };
            self.update_status_bar();
            return true;
        }
        false
    }

    /// Searches backward for `search_query` (wrapping if `wrap_around` is set).
    pub fn find_prev(&mut self) -> bool {
        let prev_dir = self.search_reverse;
        self.search_reverse = true;
        let found = self.find_next();
        self.search_reverse = prev_dir;
        found
    }

    /// Replaces every occurrence of `search_query` with `replace_text` in a single undo step.
    pub fn replace_all(&mut self) -> usize {
        if self.search_query.is_empty() {
            return 0;
        }
        let src = &self.edit_hwnd.text;
        let query = &self.search_query;
        let repl = &self.replace_text;
        let mut out = String::with_capacity(src.len());
        let mut count = 0usize;
        let mut pos = 0usize;
        while let Some(rel) = find_first(&src[pos..], query, self.match_case) {
            out.push_str(&src[pos..pos + rel]);
            out.push_str(repl);
            pos += rel + query.len();
            count += 1;
        }
        out.push_str(&src[pos..]);
        if count > 0 {
            self.push_undo();
            self.edit_hwnd.text = out;
            self.sel_start = 0;
            self.sel_end = 0;
            self.sel_anchor = 0;
            self.modified = true;
            self.update_title();
            self.update_status_bar();
        }
        count
    }

    /// Translates a Win32 accelerator key using `ACCEL_GLOBALACC` first, then `ACCEL_MAINACC`
    /// (matching `_WinMain@16` message loop priority).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_GLOBALACC
            .iter()
            .chain(ACCEL_MAINACC.iter())
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Inserts a printable character at the current selection/caret.
    pub fn handle_char(&mut self, ch: char) -> bool {
        if ch.is_control() && ch != '\t' && ch != '\n' {
            return false;
        }
        self.push_undo();
        let mut s = [0u8; 4];
        let ins = ch.encode_utf8(&mut s);
        let start = self.sel_start.min(self.edit_hwnd.text.len());
        let end = self.sel_end.min(self.edit_hwnd.text.len()).max(start);
        self.edit_hwnd.text.replace_range(start..end, ins);
        let pos = start + ins.len();
        self.sel_start = pos;
        self.sel_end = pos;
        self.sel_anchor = pos;
        self.modified = true;
        self.update_title();
        self.update_status_bar();
        true
    }

    /// Handles Win32 virtual key presses (`VK_*`) with Ctrl/Shift modifiers.
    pub fn handle_key_down(&mut self, vk: u16, ctrl: bool, shift: bool) -> bool {
        const VK_BACK: u16 = 0x08;
        const VK_RETURN: u16 = 0x0D;
        const VK_ESCAPE: u16 = 0x1B;
        const VK_END: u16 = 0x23;
        const VK_HOME: u16 = 0x24;
        const VK_LEFT: u16 = 0x25;
        const VK_UP: u16 = 0x26;
        const VK_RIGHT: u16 = 0x27;
        const VK_DOWN: u16 = 0x28;
        const VK_DELETE: u16 = 0x2E;
        const VK_F3: u16 = 0x72;
        const VK_F5: u16 = 0x74;

        if vk == VK_ESCAPE {
            if self.active_dialog.is_some() {
                self.close_dialog();
                return true;
            }
            if self.menu_state.active_menu.is_some() {
                self.menu_state.active_menu = None;
                self.menu_state.hovered_dropdown_item = None;
                return true;
            }
            return false;
        }
        let move_caret = |np: &mut Self, target: usize, extend: bool| {
            let t = target.min(np.edit_hwnd.text.len());
            if extend {
                let anchor = np.sel_anchor.min(np.edit_hwnd.text.len());
                np.sel_start = anchor.min(t);
                np.sel_end = anchor.max(t);
                np.update_status_bar();
            } else {
                np.set_selection(t, t);
            }
        };
        if ctrl {
            let norm = if (0x61..=0x7A).contains(&vk) { vk - 32 } else { vk };
            return match norm {
                0x41 => self.wm_command(IDM_SELECTALL),
                0x43 => self.wm_command(IDM_COPY),
                0x45 => self.wm_command(IDM_SEARCH_BING),
                0x56 => self.wm_command(IDM_PASTE),
                0x58 => self.wm_command(IDM_CUT),
                0x5A => self.wm_command(IDM_UNDO),
                0x46 => self.wm_command(IDM_FIND),
                0x48 => self.wm_command(IDM_REPLACE),
                0x47 => self.wm_command(IDM_GOTO),
                0x4E => self.wm_command(IDM_NEW),
                0x4F => self.wm_command(IDM_OPEN),
                0x53 if shift => self.wm_command(IDM_SAVEAS),
                0x53 => self.wm_command(IDM_SAVE),
                0x50 => self.wm_command(IDM_PRINT),
                0xBB | 0x6B => self.wm_command(IDM_ZOOMIN),
                0xBD | 0x6D => self.wm_command(IDM_ZOOMOUT),
                0x30 | 0x60 => self.wm_command(IDM_ZOOMDEFAULT),
                VK_HOME => {
                    move_caret(self, 0, shift);
                    true
                }
                VK_END => {
                    let end = self.edit_hwnd.text.len();
                    move_caret(self, end, shift);
                    true
                }
                _ => false,
            };
        }
        let caret = if self.sel_anchor == self.sel_start {
            self.sel_end
        } else {
            self.sel_start
        };
        match vk {
            VK_F5 => self.wm_command(IDM_TIMEDATE),
            VK_F3 => {
                if shift {
                    self.find_prev()
                } else {
                    self.wm_command(IDM_FINDNEXT)
                }
            }
            VK_RETURN => {
                self.push_undo();
                let eol = match self.line_ending {
                    LineEndingMode::Crlf => "\r\n",
                    LineEndingMode::Lf => "\n",
                    LineEndingMode::Cr => "\r",
                };
                let start = self.sel_start.min(self.edit_hwnd.text.len());
                let end = self.sel_end.min(self.edit_hwnd.text.len()).max(start);
                self.edit_hwnd.text.replace_range(start..end, eol);
                let pos = start + eol.len();
                self.sel_start = pos;
                self.sel_end = pos;
                self.sel_anchor = pos;
                self.modified = true;
                self.update_title();
                self.update_status_bar();
                true
            }
            VK_BACK => {
                if self.sel_start < self.sel_end {
                    self.wm_command(IDM_DELETE)
                } else if self.sel_start > 0 {
                    self.push_undo();
                    let cur = self.sel_start.min(self.edit_hwnd.text.len());
                    let prev = super::prev_char_crlf(&self.edit_hwnd.text, cur);
                    self.edit_hwnd.text.replace_range(prev..cur, "");
                    self.sel_start = prev;
                    self.sel_end = prev;
                    self.sel_anchor = prev;
                    self.modified = true;
                    self.update_title();
                    self.update_status_bar();
                    true
                } else {
                    false
                }
            }
            VK_DELETE => {
                if self.sel_start < self.sel_end {
                    self.wm_command(IDM_DELETE)
                } else if self.sel_end < self.edit_hwnd.text.len() {
                    self.push_undo();
                    let cur = self.sel_end;
                    let next = super::next_char_crlf(&self.edit_hwnd.text, cur);
                    self.edit_hwnd.text.replace_range(cur..next, "");
                    self.modified = true;
                    self.update_title();
                    self.update_status_bar();
                    true
                } else {
                    false
                }
            }
            VK_LEFT => {
                let target = if !shift && self.sel_start < self.sel_end {
                    self.sel_start
                } else {
                    super::prev_char_crlf(&self.edit_hwnd.text, caret)
                };
                move_caret(self, target, shift);
                true
            }
            VK_RIGHT => {
                let target = if !shift && self.sel_start < self.sel_end {
                    self.sel_end
                } else {
                    super::next_char_crlf(&self.edit_hwnd.text, caret)
                };
                move_caret(self, target, shift);
                true
            }
            VK_UP => {
                let target = super::move_vertical_line(&self.edit_hwnd.text, caret, -1);
                move_caret(self, target, shift);
                true
            }
            VK_DOWN => {
                let target = super::move_vertical_line(&self.edit_hwnd.text, caret, 1);
                move_caret(self, target, shift);
                true
            }
            VK_HOME => {
                let target = super::line_start_byte(&self.edit_hwnd.text, caret);
                move_caret(self, target, shift);
                true
            }
            VK_END => {
                let target = super::line_end_byte(&self.edit_hwnd.text, caret);
                move_caret(self, target, shift);
                true
            }
            _ => false,
        }
    }

    /// Renders either the active modal dialog or the main Notepad client area to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xF0, 0xF0, 0xF0, 0xFF]);
        }
        let enc_label = self.encoding.label();
        let right_parts = [
            self.status_parts[3].as_str(),
            self.status_parts[1].as_str(),
            enc_label,
        ];
        let disabled = self.disabled_menu_ids();
        let checked = self.checked_menu_ids();
        super::render_classic_notepad_rgba32(
            width,
            height,
            &super::ClassicNotepadVisuals {
                menu_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                menu_border: [0xE5, 0xE5, 0xE5, 0xFF],
                status_bg: [0xF0, 0xF0, 0xF0, 0xFF],
                status_border: [0xD7, 0xD7, 0xD7, 0xFF],
                sel_bg: [0x00, 0x78, 0xD7, 0xFF],
                sel_fg: [0xFF, 0xFF, 0xFF, 0xFF],
                text: &self.edit_hwnd.text,
                sel_start: self.sel_start,
                sel_end: self.sel_end,
                word_wrap: self.word_wrap,
                zoom_percent: self.zoom_percent,
                status_visible: self.statusbar_hwnd.visible,
                status_left: &self.status_parts[2],
                status_right_parts: &right_parts,
                menu_items: MENU_MAIN,
                menu_state: self.menu_state,
                menu_disabled_ids: &disabled,
                menu_checked_ids: &checked,
            },
        )
    }
}

fn find_first(haystack: &str, needle: &str, match_case: bool) -> Option<usize> {
    if match_case {
        haystack.find(needle)
    } else {
        haystack
            .to_ascii_lowercase()
            .find(&needle.to_ascii_lowercase())
    }
}

fn find_last(haystack: &str, needle: &str, match_case: bool) -> Option<usize> {
    if match_case {
        haystack.rfind(needle)
    } else {
        haystack
            .to_ascii_lowercase()
            .rfind(&needle.to_ascii_lowercase())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_and_resources_match_win10_notepad() {
        assert_eq!(PE_FILE_NAME, "notepad.exe");
        assert_eq!(PE_IMAGE_BYTES, 240_128);
        assert_eq!(PE_ENTRY_RVA, 0x1_BF90);
        assert_eq!(PE_IMPORT_DLL_COUNT, 27);
        assert_eq!(WINDOW_CLASS_NAME, "Notepad");

        assert_eq!(ALL_DIALOGS.len(), 4);
        assert_eq!(DLG_PRINT_ABORT.controls.len(), 4);
        assert_eq!(DLG_PAGE_SETUP.controls.len(), 26);
        assert_eq!(DLG_GOTO.controls.len(), 4);
        assert_eq!(DLG_ENCODING.controls.len(), 2);

        assert_eq!(MENU_MAIN.len(), 5);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert!(MENU_EDIT_ITEMS.iter().any(|m| m.id == IDM_SEARCH_BING));
        assert_eq!(MENU_MAIN[2].text, "F&ormat");
        assert_eq!(MENU_MAIN[3].text, "&View");
        assert_eq!(MENU_VIEW_ITEMS[0].text, "&Zoom");
        assert_eq!(MENU_VIEW_ZOOM_ITEMS.len(), 3);
        assert_eq!(MENU_MAIN[4].text, "&Help");

        assert_eq!(ACCEL_GLOBALACC.len(), 6);
        assert_eq!(ACCEL_MAINACC.len(), 18);
        assert_eq!(ACCEL_SLIPUPACC.len(), 21);
        assert_eq!(STRINGS.len(), 56);
        assert_eq!(load_string(4), Some("Untitled"));
        assert_eq!(load_string(5), Some("%1 - Notepad"));
        assert_eq!(load_string(51), Some("Windows (CRLF)"));
        assert_eq!(load_string(52), Some("Unix (LF)"));
        assert_eq!(load_string(53), Some("Macintosh (CR)"));
        assert_eq!(load_string(56), Some("%d%%"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut np = Win10NotepadRecomp::default();
        assert_eq!(np.edit_hwnd.control_id, ID_EDIT);
        assert_eq!(np.statusbar_hwnd.control_id, ID_STATUSBAR);
        assert!(np.status_bar_visible);
        assert!(np.statusbar_hwnd.visible);

        for spec in ALL_DIALOGS {
            let tree = np.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn win10_zoom_and_global_accelerators() {
        let mut np = Win10NotepadRecomp::default();
        assert_eq!(np.zoom_percent, 100);
        assert_eq!(np.status_parts[3], "100%");

        assert_eq!(
            np.translate_accelerator(0x09, 0x00BB),
            Some(IDM_ZOOMIN as u16)
        );
        assert_eq!(
            np.translate_accelerator(0x09, 0x00BD),
            Some(IDM_ZOOMOUT as u16)
        );
        assert_eq!(
            np.translate_accelerator(0x09, 0x0030),
            Some(IDM_ZOOMDEFAULT as u16)
        );
        assert_eq!(
            np.translate_accelerator(0x09, 0x0045),
            Some(IDM_SEARCH_BING as u16)
        );

        assert!(np.wm_command(IDM_ZOOMIN));
        assert_eq!(np.zoom_percent, 110);
        assert_eq!(np.status_parts[3], "110%");

        for _ in 0..50 {
            np.wm_command(IDM_ZOOMIN);
        }
        assert_eq!(np.zoom_percent, ZOOM_MAX_PERCENT);
        assert_eq!(np.status_parts[3], "500%");

        for _ in 0..60 {
            np.wm_command(IDM_ZOOMOUT);
        }
        assert_eq!(np.zoom_percent, ZOOM_MIN_PERCENT);
        assert_eq!(np.status_parts[3], "10%");

        assert!(np.wm_command(IDM_ZOOMDEFAULT));
        assert_eq!(np.zoom_percent, ZOOM_DEFAULT_PERCENT);
        assert_eq!(np.status_parts[3], "100%");
    }

    #[test]
    fn win10_status_bar_eol_wordwrap_and_dpi() {
        let mut np = Win10NotepadRecomp::new(0x0001_0000, 600, 400);
        assert_eq!(np.status_part_edges, [300, 400, 500, -1]);

        // Status bar stays visible with Word Wrap enabled in Win10 Notepad.
        assert!(np.status_bar_visible);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        assert!(np.statusbar_hwnd.visible);

        // Toggle status bar off and back on.
        assert!(np.wm_command(IDM_STATUSBAR));
        assert!(!np.statusbar_hwnd.visible);
        assert!(np.wm_command(IDM_STATUSBAR));
        assert!(np.statusbar_hwnd.visible);

        // Line-ending detection across CRLF, LF, CR.
        np.open_document("unix.txt", "alpha\nbeta\ngamma");
        assert_eq!(np.line_ending, LineEndingMode::Lf);
        assert_eq!(np.status_parts[1], "Unix (LF)");

        np.open_document("mac.txt", "one\rtwo");
        assert_eq!(np.line_ending, LineEndingMode::Cr);
        assert_eq!(np.status_parts[1], "Macintosh (CR)");

        np.open_document("win.txt", "a\r\nb\r\nc");
        assert_eq!(np.line_ending, LineEndingMode::Crlf);
        assert_eq!(np.status_parts[1], "Windows (CRLF)");

        // DPI font height scaling: -MulDiv(110, 96, 720) == -15, at 192 DPI == -29.
        assert_eq!(np.font_height_px(), -15);
        np.set_dpi(192);
        assert_eq!(np.font_height_px(), -29);
    }

    #[test]
    fn win10_wrap_around_search_bing_goto_and_editing() {
        let mut np = Win10NotepadRecomp::default();
        np.open_document("notes.txt", "hello world\nhello win10\nend");
        assert_eq!(np.title, "notes.txt - Notepad");

        // Wrap-around forward search
        np.search_query = "hello".to_string();
        assert!(np.wm_command(IDM_FIND));
        assert_eq!((np.sel_start, np.sel_end), (0, 5));
        assert!(np.status_parts[0].is_empty());

        assert!(np.wm_command(IDM_FINDNEXT));
        assert_eq!((np.sel_start, np.sel_end), (12, 17));
        assert!(np.status_parts[0].is_empty());

        // Wraps back to first match and updates status bar part 0
        assert!(np.wm_command(IDM_FINDNEXT));
        assert_eq!((np.sel_start, np.sel_end), (0, 5));
        assert!(!np.status_parts[0].is_empty());

        // Search with Bing uses current selection
        assert!(np.wm_command(IDM_SEARCH_BING));
        assert_eq!(np.last_bing_query.as_deref(), Some("hello"));

        // Go To Line 3
        assert!(np.wm_command(IDM_GOTO));
        assert_eq!(np.active_dialog().unwrap().dialog_res_id, IDD_GOTO);
        assert!(np
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GOTO_LINE_EDIT, "3"));
        assert_eq!(np.confirm_goto_dialog(), Ok(3));
        assert_eq!(np.caret_line_col(), (3, 1));
        assert_eq!(np.status_parts[2], "   Ln 3, Col 1  ");

        // Page Setup + Help URL
        assert!(np.wm_command(IDM_PAGESETUP));
        np.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FOOTER_EDIT, "Win10 Page &p");
        assert!(np.confirm_page_setup_dialog());
        assert_eq!(np.page_setup.footer, "Win10 Page &p");
        assert!(np.wm_command(IDM_HELP_TOPICS));
        assert_eq!(np.last_help_url, Some(HELP_URL));

        // Cut + Undo + Time/Date + Save + New
        np.set_selection(0, 5);
        assert!(np.wm_command(IDM_CUT));
        assert_eq!(np.clipboard, "hello");
        assert!(np.wm_command(IDM_UNDO));
        assert!(np.text().starts_with("hello"));
        assert!(np.wm_command(IDM_SAVE));
        assert!(!np.modified);
        assert!(np.wm_command(IDM_NEW));
        assert_eq!(np.text(), "");
        assert_eq!(np.title, "Untitled - Notepad");
    }

    #[test]
    fn render_rgba32_produces_valid_buffers() {
        let mut np = Win10NotepadRecomp::default();
        let main_buf = np.render_rgba32(320, 200);
        assert_eq!(main_buf.len(), 320 * 200 * 4);
        assert!(np.wm_command(IDM_GOTO));
        let dlg_buf = np.render_rgba32(320, 200);
        assert_eq!(dlg_buf.len(), 320 * 200 * 4);
    }

    #[test]
    fn win10_shortcuts_f5_wordwrap_utf8_crlf_statusbar_and_frame_diffs() {
        let mut np = Win10NotepadRecomp::default();
        assert!(np.status_bar_visible);
        assert_eq!(np.status_parts[1], "Windows (CRLF)");
        assert_eq!(np.encoding.label(), "UTF-8");
        assert!(np.status_parts[2].contains("Ln 1, Col 1"));
        let empty_frame = np.render_rgba32(560, 280);

        for ch in "Win10".chars() {
            assert!(np.handle_char(ch));
        }
        assert_eq!(np.text(), "Win10");
        assert!(np.status_parts[2].contains("Ln 1, Col 6"));
        let typed_frame = np.render_rgba32(560, 280);
        assert_ne!(empty_frame, typed_frame, "typing must update Win10 RGBA32 frame");

        // Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+Z
        assert!(np.handle_key_down(0x41, true, false));
        assert!(np.handle_key_down(0x43, true, false));
        assert_eq!(np.clipboard, "Win10");
        assert!(np.handle_key_down(0x58, true, false));
        assert_eq!(np.text(), "");
        assert!(np.handle_key_down(0x56, true, false));
        assert_eq!(np.text(), "Win10");
        assert!(np.handle_key_down(0x5A, true, false));
        assert_eq!(np.text(), "");
        assert!(np.handle_key_down(0x56, true, false));

        // F5 Time/Date insert
        assert!(np.handle_key_down(0x74, false, false));
        assert!(np.text().len() > 5);
        let f5_frame = np.render_rgba32(560, 280);
        assert_ne!(typed_frame, f5_frame, "F5 Time/Date must update Win10 RGBA32 frame");

        // Word Wrap toggle changes layout and rendered frame on a long line
        np.set_text("abcdefghij ".repeat(16));
        let unwrapped = np.render_rgba32(560, 280);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        let wrapped = np.render_rgba32(560, 280);
        assert_ne!(unwrapped, wrapped, "Word Wrap toggle must change Win10 RGBA32 frame");
    }

    #[test]
    fn win10_parity_dirty_star_title_menu_hover_dropdown_replace_all_and_shift_select() {
        let mut np = Win10NotepadRecomp::default();
        assert_eq!(np.title, "Untitled - Notepad");

        // Typing sets modified and prefixes '*' to Win10 title; Save clears '*'.
        assert!(np.handle_char('A'));
        assert!(np.modified);
        assert_eq!(np.title, "*Untitled - Notepad");
        assert!(np.wm_command(IDM_SAVE));
        assert!(!np.modified);
        assert_eq!(np.title, "Untitled - Notepad");

        // Open file, ReplaceAll marks dirty with '*', Undo reverts text.
        np.open_document("report.txt", "foo one\r\nFOO two");
        assert_eq!(np.title, "report.txt - Notepad");
        np.search_query = "foo".to_string();
        np.replace_text = "bar".to_string();
        np.match_case = false;
        assert_eq!(np.replace_all(), 2);
        assert_eq!(np.text(), "bar one\r\nbar two");
        assert_eq!(np.title, "*report.txt - Notepad");
        assert!(np.wm_command(IDM_UNDO));
        assert_eq!(np.text(), "foo one\r\nFOO two");

        // Shift+F3 reverse search with wrap-around.
        np.set_selection(0, 0);
        assert!(np.handle_key_down(0x72, false, true));
        assert_eq!((np.sel_start, np.sel_end), (9, 12));

        // Menu bar hover and dropdown click rendering.
        let base_fb = np.render_rgba32(560, 280);
        assert!(np.handle_mouse_move(14, 10, 560));
        assert_eq!(np.hovered_menu(), Some(0));
        let hover_fb = np.render_rgba32(560, 280);
        assert_ne!(base_fb, hover_fb, "menu hover must update Win10 frame");
        assert!(np.handle_mouse_down(14, 10, 560));
        assert_eq!(np.active_menu(), Some(0));
        let drop_fb = np.render_rgba32(560, 280);
        assert_ne!(hover_fb, drop_fb, "open dropdown must update Win10 frame");
        assert!(np.handle_key_down(0x1B, false, false));
        assert_eq!(np.active_menu(), None);

        // Shift+End selection and CRLF-aware Backspace.
        np.set_selection(0, 0);
        assert!(np.handle_key_down(0x23, false, true));
        assert_eq!(&np.text()[np.sel_start..np.sel_end], "foo one");
        np.set_selection(9, 9);
        assert!(np.handle_key_down(0x08, false, false));
        assert_eq!(np.text(), "foo oneFOO two");
    }
}
