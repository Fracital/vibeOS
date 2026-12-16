//! Reassembled Windows 11 Notepad (`notepad.exe`, 310784 bytes, x86, entry 0x26D50,
//! FileVersion `10.0.22621.1`).
//!
//! `win11-notepad_win11/notepad.exe` uses MUI-split localized resource templates
//! (`en-US\notepad.exe.mui`), so dialog IDs (`11`, `12`, `14`, `"NPENCODINGDIALOG"`),
//! `NPCommand` (`0x40D6FB`) `WM_COMMAND` dispatch IDs (`1..=8`, `16`, `21..=29`, `32..=36`,
//! `64..=66`, `768..=771`), accelerator table names (`MainAcc`, `GlobalAcc`, `SlipUpAcc`),
//! zoom limits (`10..=500` in 10% steps via `EM_GETZOOM`/`EM_SETZOOM`), 5-part status bar,
//! and URIs (`fwlink/?LinkId=834783`, `fwlink/p/?linkid=838060`, `feedback-hub://`,
//! `ms-windows-store://pdp/?PFN=Microsoft.WindowsNotepad_8wekyb3d8bbwe`) are extracted
//! directly from the PE binary and its `.rsrc` metadata.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::gaps::comdlg32_file_open_save::{
    normalize_win_path, ofn_for_notepad, split_win_path, Comdlg32Session, DialogOutcome,
    ExplorerFileDialog, FileDialogKind, FileDialogVfs, OpenFileNameW,
};
use crate::recomp::uxtheme::ThemeEra;
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "notepad.exe";
pub const PE_ORIGINAL_NAME: &str = "NOTEPAD.EXE";
pub const PE_FILE_VERSION: &str = "10.0.22621.1";
pub const PE_IMAGE_BYTES: usize = 310_784;
pub const PE_ENTRY_RVA: u32 = 0x26D50;
pub const PE_IMPORT_DLL_COUNT: usize = 49;

// Authentic Windows 11 notepad.exe URIs extracted from UTF-16LE strings.
pub const HELP_URI: &str = "https://go.microsoft.com/fwlink/?LinkId=834783";
pub const BING_SEARCH_URI: &str = "https://go.microsoft.com/fwlink/p/?linkid=838060";
pub const FEEDBACK_URI: &str = "feedback-hub://?tabid=2&contextid=1010";
pub const STORE_BANNER_URI: &str =
    "ms-windows-store://pdp/?PFN=Microsoft.WindowsNotepad_8wekyb3d8bbwe";
pub const REGISTRY_KEY: &str = r"Software\Microsoft\Notepad";
pub const AUTOSAVE_REGISTRY_KEY: &str = r"Software\Microsoft\Notepad\Autosave";

// Authentic Win11 notepad.exe WM_COMMAND identifiers (verified from NPCommand at 0x40D6FB).
pub const IDM_NEW: u32 = 1;
pub const IDM_OPEN: u32 = 2;
pub const IDM_SAVE: u32 = 3;
pub const IDM_SAVEAS: u32 = 4;
pub const IDM_PAGESETUP: u32 = 5;
pub const IDM_PRINT: u32 = 6;
pub const IDM_EXIT: u32 = 7;
pub const IDM_NEW_WINDOW: u32 = 8;

pub const IDM_UNDO: u32 = 16;
pub const IDM_FIND: u32 = 21;
pub const IDM_FINDNEXT: u32 = 22;
pub const IDM_REPLACE: u32 = 23;
pub const IDM_GOTO: u32 = 24;
pub const IDM_SELECTALL: u32 = 25;
pub const IDM_TIMEDATE: u32 = 26;
pub const IDM_STATUSBAR: u32 = 27;
pub const IDM_FINDPREV: u32 = 28;
pub const IDM_SEARCH_WITH_BING: u32 = 29;
pub const IDM_WORDWRAP: u32 = 32;
pub const IDM_FONT: u32 = 33;
pub const IDM_ZOOM_IN: u32 = 34;
pub const IDM_ZOOM_OUT: u32 = 35;
pub const IDM_ZOOM_RESTORE: u32 = 36;

pub const IDM_HELP_TOPICS: u32 = 64;
pub const IDM_ABOUT: u32 = 65;
pub const IDM_SEND_FEEDBACK: u32 = 66;

pub const IDM_CUT: u32 = 768;
pub const IDM_COPY: u32 = 769;
pub const IDM_PASTE: u32 = 770;
pub const IDM_DELETE: u32 = 771;

// Windows 11 tabbed Notepad command extensions.
pub const IDM_NEW_TAB: u32 = 100;
pub const IDM_CLOSE_TAB: u32 = 101;
pub const IDM_NEXT_TAB: u32 = 102;
pub const IDM_PREV_TAB: u32 = 103;
pub const IDM_REDO: u32 = 104;

// Main window child control IDs.
pub const ID_EDIT: u32 = 15;
pub const ID_STATUSBAR: u32 = 1025;

// Zoom bounds verified from EM_SETZOOM handlers at 0x40DE3C..0x40DEFB.
pub const ZOOM_MIN_PERCENT: u32 = 10;
pub const ZOOM_MAX_PERCENT: u32 = 500;
pub const ZOOM_DEFAULT_PERCENT: u32 = 100;
pub const ZOOM_STEP_PERCENT: u32 = 10;

// Dialog resource IDs (verified from DialogBoxParamW / CreateDialogParamW calls).
pub const IDD_PRINT_ABORT: u32 = 11;
pub const IDD_PAGE_SETUP: u32 = 12;
pub const IDD_GOTO: u32 = 14;
pub const IDD_ENCODING_NUMERIC: u32 = 0;
pub const IDD_ENCODING_NAME: &str = "NPENCODINGDIALOG";

// Dialog control IDs.
pub const IDC_PRINT_FILE: u32 = 20;
pub const IDC_PRINT_PAGE: u32 = 21;
pub const IDC_HEADER_EDIT: u32 = 30;
pub const IDC_FOOTER_EDIT: u32 = 31;
pub const IDC_ENCODING_COMBO: u32 = 257;
pub const IDC_GOTO_LINE_EDIT: u32 = 258;
pub const IDC_MARGIN_LEFT: u32 = 1155;
pub const IDC_MARGIN_TOP: u32 = 1156;
pub const IDC_MARGIN_RIGHT: u32 = 1157;
pub const IDC_MARGIN_BOTTOM: u32 = 1158;
pub const IDC_ORIENT_PORTRAIT: u32 = 1056;
pub const IDC_ORIENT_LANDSCAPE: u32 = 1057;
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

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
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5003_0001,
        ex_style: 0x0000_0000,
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
        ex_style: 0x0000_0000,
        x: 0,
        y: 8,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 20,
        class_name: "STATIC",
        text: "",
        style: 0x5002_8001,
        ex_style: 0x0000_0000,
        x: 0,
        y: 18,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 21,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0001,
        ex_style: 0x0000_0000,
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
    ex_style: 0x0000_0000,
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
        ex_style: 0x0000_0000,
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
        ex_style: 0x0000_0000,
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
        ex_style: 0x0000_0000,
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
        ex_style: 0x0000_0000,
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
        ex_style: 0x0000_0000,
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
        ex_style: 0x0000_0000,
        x: 8,
        y: 69,
        cx: 64,
        cy: 56,
    },
    RecompControlSpec {
        id: 1056,
        class_name: "BUTTON",
        text: "P&ortrait",
        style: 0x5003_0009,
        ex_style: 0x0000_0000,
        x: 16,
        y: 82,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1057,
        class_name: "BUTTON",
        text: "L&andscape",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 16,
        y: 103,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1075,
        class_name: "BUTTON",
        text: "Margins",
        style: 0x5002_0007,
        ex_style: 0x0000_0000,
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
        ex_style: 0x0000_0000,
        x: 88,
        y: 85,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1155,
        class_name: "EDIT",
        text: "",
        style: 0x5001_0080,
        ex_style: 0x0000_0200,
        x: 120,
        y: 82,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1103,
        class_name: "STATIC",
        text: "&Right:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 164,
        y: 85,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1157,
        class_name: "EDIT",
        text: "",
        style: 0x5001_0080,
        ex_style: 0x0000_0200,
        x: 196,
        y: 82,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1104,
        class_name: "STATIC",
        text: "&Top:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 88,
        y: 104,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1156,
        class_name: "EDIT",
        text: "",
        style: 0x5001_0080,
        ex_style: 0x0000_0200,
        x: 120,
        y: 103,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1105,
        class_name: "STATIC",
        text: "&Bottom:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 164,
        y: 104,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1158,
        class_name: "EDIT",
        text: "",
        style: 0x5001_0080,
        ex_style: 0x0000_0200,
        x: 196,
        y: 103,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Header:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 135,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 30,
        class_name: "EDIT",
        text: "",
        style: 0x5001_0080,
        ex_style: 0x0000_0200,
        x: 56,
        y: 133,
        cx: 176,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Footer:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 155,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 31,
        class_name: "EDIT",
        text: "",
        style: 0x5001_0080,
        ex_style: 0x0000_0200,
        x: 56,
        y: 153,
        cx: 176,
        cy: 12,
    },
    RecompControlSpec {
        id: 1074,
        class_name: "BUTTON",
        text: "Preview",
        style: 0x5002_0007,
        ex_style: 0x0000_0000,
        x: 240,
        y: 8,
        cx: 108,
        cy: 157,
    },
    RecompControlSpec {
        id: 1080,
        class_name: "STATIC",
        text: "",
        style: 0x4000_0000,
        ex_style: 0x0000_0000,
        x: 254,
        y: 24,
        cx: 80,
        cy: 128,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5003_0001,
        ex_style: 0x0000_0000,
        x: 240,
        y: 173,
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
        y: 173,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PAGE_SETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_SETUP,
    title: "Page Setup",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00C4,
    ex_style: 0x0000_0004,
    x: 32,
    y: 32,
    cx: 356,
    cy: 195,
    controls: DLG_PAGE_SETUP_CONTROLS,
};

pub const DLG_GOTO_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Line number:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 150,
        cy: 8,
    },
    RecompControlSpec {
        id: 258,
        class_name: "EDIT",
        text: "",
        style: 0x5001_2080,
        ex_style: 0x0000_0200,
        x: 7,
        y: 19,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Go To",
        style: 0x5003_0001,
        ex_style: 0x0000_0000,
        x: 53,
        y: 42,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 107,
        y: 42,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_GOTO: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GOTO,
    title: "Go To Line",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00C4,
    ex_style: 0x0000_0000,
    x: 40,
    y: 40,
    cx: 164,
    cy: 63,
    controls: DLG_GOTO_CONTROLS,
};

pub const DLG_ENCODING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Encoding:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 65,
        y: 2,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: 257,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5023_0003,
        ex_style: 0x0000_0000,
        x: 118,
        y: 0,
        cx: 120,
        cy: 80,
    },
];

pub const DLG_ENCODING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ENCODING_NUMERIC,
    title: "",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x5000_0444,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 18,
    controls: DLG_ENCODING_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_PRINT_ABORT,
    &DLG_PAGE_SETUP,
    &DLG_GOTO,
    &DLG_ENCODING,
];

// Authentic Windows 11 Notepad menu tree (menu resource ID 1).
pub const MENU_VIEW_ZOOM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ZOOM_IN,
        flags: 0x0000,
        text: "Zoom &In\tCtrl+Plus",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ZOOM_OUT,
        flags: 0x0000,
        text: "Zoom &Out\tCtrl+Minus",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ZOOM_RESTORE,
        flags: 0x0080,
        text: "&Restore Default Zoom\tCtrl+0",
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
                id: IDM_NEW,
                flags: 0x0000,
                text: "&New\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_NEW_WINDOW,
                flags: 0x0000,
                text: "New &Window\tCtrl+Shift+N",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OPEN,
                flags: 0x0000,
                text: "&Open...\tCtrl+O",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_SAVE,
                flags: 0x0000,
                text: "&Save\tCtrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_SAVEAS,
                flags: 0x0000,
                text: "Save &As...\tCtrl+Shift+S",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PAGESETUP,
                flags: 0x0000,
                text: "Page Set&up...",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PRINT,
                flags: 0x0000,
                text: "&Print...\tCtrl+P",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EXIT,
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
                id: IDM_UNDO,
                flags: 0x0001,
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
                id: IDM_CUT,
                flags: 0x0001,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_COPY,
                flags: 0x0001,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PASTE,
                flags: 0x0001,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_DELETE,
                flags: 0x0001,
                text: "De&lete\tDel",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_SEARCH_WITH_BING,
                flags: 0x0001,
                text: "&Search with Bing...\tCtrl+E",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FIND,
                flags: 0x0000,
                text: "&Find...\tCtrl+F",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FINDNEXT,
                flags: 0x0000,
                text: "Find &Next\tF3",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FINDPREV,
                flags: 0x0000,
                text: "Find Pre&vious\tShift+F3",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_REPLACE,
                flags: 0x0000,
                text: "&Replace...\tCtrl+H",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_GOTO,
                flags: 0x0000,
                text: "&Go To...\tCtrl+G",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_SELECTALL,
                flags: 0x0000,
                text: "Select &All\tCtrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_TIMEDATE,
                flags: 0x0080,
                text: "Time/&Date\tF5",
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
                id: IDM_WORDWRAP,
                flags: 0x0000,
                text: "&Word Wrap",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FONT,
                flags: 0x0080,
                text: "&Font...",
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
                id: 0,
                flags: 0x0010,
                text: "&Zoom",
                children: MENU_VIEW_ZOOM_ITEMS,
            },
            RecompMenuItem {
                id: IDM_STATUSBAR,
                flags: 0x0080,
                text: "&Status Bar",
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
                id: IDM_HELP_TOPICS,
                flags: 0x0000,
                text: "View &Help",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_SEND_FEEDBACK,
                flags: 0x0000,
                text: "Send &Feedback",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_ABOUT,
                flags: 0x0080,
                text: "&About Notepad",
                children: &[],
            },
        ],
    },
];

// Authentic Win11 accelerator tables (LoadAcceleratorsW for MainAcc, GlobalAcc, SlipUpAcc).
pub const ACCEL_MAINACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x004E, cmd: IDM_NEW as u16 },
    RecompAccel { virt: 0x0D, key: 0x004E, cmd: IDM_NEW_WINDOW as u16 },
    RecompAccel { virt: 0x09, key: 0x004F, cmd: IDM_OPEN as u16 },
    RecompAccel { virt: 0x09, key: 0x0053, cmd: IDM_SAVE as u16 },
    RecompAccel { virt: 0x0D, key: 0x0053, cmd: IDM_SAVEAS as u16 },
    RecompAccel { virt: 0x09, key: 0x0050, cmd: IDM_PRINT as u16 },
    RecompAccel { virt: 0x09, key: 0x002D, cmd: IDM_COPY as u16 },
    RecompAccel { virt: 0x01, key: 0x0070, cmd: IDM_HELP_TOPICS as u16 },
    RecompAccel { virt: 0x01, key: 0x0072, cmd: IDM_FINDNEXT as u16 },
    RecompAccel { virt: 0x05, key: 0x0072, cmd: IDM_FINDPREV as u16 },
    RecompAccel { virt: 0x01, key: 0x0074, cmd: IDM_TIMEDATE as u16 },
    RecompAccel { virt: 0x09, key: 0x0047, cmd: IDM_GOTO as u16 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: IDM_FIND as u16 },
    RecompAccel { virt: 0x0B, key: 0x0048, cmd: IDM_REPLACE as u16 },
    RecompAccel { virt: 0x09, key: 0x0045, cmd: IDM_SEARCH_WITH_BING as u16 },
    RecompAccel { virt: 0x11, key: 0x0008, cmd: IDM_UNDO as u16 },
    RecompAccel { virt: 0x09, key: 0x005A, cmd: IDM_UNDO as u16 },
    RecompAccel { virt: 0x09, key: 0x0058, cmd: IDM_CUT as u16 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: IDM_COPY as u16 },
    RecompAccel { virt: 0x09, key: 0x0056, cmd: IDM_PASTE as u16 },
    RecompAccel { virt: 0x89, key: 0x0041, cmd: IDM_SELECTALL as u16 },
];

pub const ACCEL_GLOBALACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x00BB, cmd: IDM_ZOOM_IN as u16 },
    RecompAccel { virt: 0x09, key: 0x006B, cmd: IDM_ZOOM_IN as u16 },
    RecompAccel { virt: 0x09, key: 0x00BD, cmd: IDM_ZOOM_OUT as u16 },
    RecompAccel { virt: 0x09, key: 0x006D, cmd: IDM_ZOOM_OUT as u16 },
    RecompAccel { virt: 0x09, key: 0x0030, cmd: IDM_ZOOM_RESTORE as u16 },
    RecompAccel { virt: 0x89, key: 0x0060, cmd: IDM_ZOOM_RESTORE as u16 },
];

pub const ACCEL_SLIPUPACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x004E, cmd: IDM_NEW as u16 },
    RecompAccel { virt: 0x0D, key: 0x004E, cmd: IDM_NEW_WINDOW as u16 },
    RecompAccel { virt: 0x09, key: 0x004F, cmd: IDM_OPEN as u16 },
    RecompAccel { virt: 0x09, key: 0x0053, cmd: IDM_SAVE as u16 },
    RecompAccel { virt: 0x0D, key: 0x0053, cmd: IDM_SAVEAS as u16 },
    RecompAccel { virt: 0x09, key: 0x0050, cmd: IDM_PRINT as u16 },
    RecompAccel { virt: 0x09, key: 0x002D, cmd: IDM_COPY as u16 },
    RecompAccel { virt: 0x01, key: 0x0070, cmd: IDM_HELP_TOPICS as u16 },
    RecompAccel { virt: 0x01, key: 0x0072, cmd: IDM_FINDNEXT as u16 },
    RecompAccel { virt: 0x05, key: 0x0072, cmd: IDM_FINDPREV as u16 },
    RecompAccel { virt: 0x01, key: 0x0074, cmd: IDM_TIMEDATE as u16 },
    RecompAccel { virt: 0x09, key: 0x0047, cmd: IDM_GOTO as u16 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: IDM_FIND as u16 },
    RecompAccel { virt: 0x0B, key: 0x0048, cmd: IDM_REPLACE as u16 },
    RecompAccel { virt: 0x09, key: 0x0045, cmd: IDM_SEARCH_WITH_BING as u16 },
    RecompAccel { virt: 0x11, key: 0x0008, cmd: IDM_UNDO as u16 },
    RecompAccel { virt: 0x09, key: 0x005A, cmd: IDM_UNDO as u16 },
    RecompAccel { virt: 0x09, key: 0x0058, cmd: IDM_CUT as u16 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: IDM_COPY as u16 },
    RecompAccel { virt: 0x09, key: 0x0056, cmd: IDM_PASTE as u16 },
    RecompAccel { virt: 0x09, key: 0x0041, cmd: IDM_SELECTALL as u16 },
    RecompAccel { virt: 0x01, key: 0x001B, cmd: IDM_EXIT as u16 },
    RecompAccel { virt: 0x09, key: 0x0044, cmd: IDM_EXIT as u16 },
    RecompAccel { virt: 0x89, key: 0x005A, cmd: IDM_EXIT as u16 },
];

pub const STRINGS: &[(u32, &str)] = &[
    (1, "Cannot open the %% file.\n\nMake sure a disk is in the drive you specified."),
    (2, "Cannot find the %% file.\n\nDo you want to create a new file?"),
    (3, "Do you want to save changes to %%?"),
    (4, "Untitled"),
    (5, " - Notepad"),
    (6, "Cannot find \"%%\""),
    (7, "Not enough memory available to complete this operation."),
    (8, "The %% file is too large for Notepad.\n\nUse another editor to edit the file."),
    (9, "Notepad"),
    (18, "&f"),
    (19, "Page &p"),
    (20, "Text Documents (*.txt)"),
    (21, "All Files (*.*)"),
    (22, "Open"),
    (23, "Save As"),
    (30, "Notepad - Goto Line"),
    (31, "The line number is beyond the total number of lines"),
    (32, "ANSI"),
    (33, "UTF-16 LE"),
    (34, "UTF-16 BE"),
    (35, "UTF-8"),
    (36, "Page %d"),
    (37, "  Ln %d, Col %d"),
    (46, "UTF-8 with BOM"),
    (47, "Windows (CRLF)"),
    (48, "Unix (LF)"),
    (49, "Macintosh (CR)"),
    (50, "%d%%"),
    (469, "Text Document"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS
        .binary_search_by_key(&id, |(sid, _)| *sid)
        .ok()
        .map(|idx| STRINGS[idx].1)
}

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().find(|d| d.res_id == res_id).copied()
}

/// Line ending mode shown in status bar part 3 (`fWindowsOnlyEOL` support in Win11).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineEnding {
    Crlf,
    Lf,
    Cr,
}

impl LineEnding {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Crlf => "Windows (CRLF)",
            Self::Lf => "Unix (LF)",
            Self::Cr => "Macintosh (CR)",
        }
    }

    pub fn detect(text: &str) -> Self {
        if text.contains("\r\n") {
            Self::Crlf
        } else if text.contains('\n') {
            Self::Lf
        } else if text.contains('\r') {
            Self::Cr
        } else {
            Self::Crlf
        }
    }
}

/// File encoding shown in status bar part 4 (Windows 11 defaults to UTF-8 without BOM).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextEncoding {
    Ansi,
    Utf16Le,
    Utf16Be,
    Utf8,
    Utf8Bom,
}

impl TextEncoding {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Ansi => "ANSI",
            Self::Utf16Le => "UTF-16 LE",
            Self::Utf16Be => "UTF-16 BE",
            Self::Utf8 => "UTF-8",
            Self::Utf8Bom => "UTF-8 with BOM",
        }
    }

    pub fn from_label(label: &str) -> Option<Self> {
        match label.trim() {
            "ANSI" => Some(Self::Ansi),
            "UTF-16 LE" => Some(Self::Utf16Le),
            "UTF-16 BE" => Some(Self::Utf16Be),
            "UTF-8" => Some(Self::Utf8),
            "UTF-8 with BOM" => Some(Self::Utf8Bom),
            _ => None,
        }
    }

    /// Detects encoding from BOM / UTF-8 validity and decodes the payload into UTF-8 text.
    pub fn decode_bytes(bytes: &[u8]) -> (Self, String) {
        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            let text = String::from_utf8_lossy(&bytes[3..]).into_owned();
            return (Self::Utf8Bom, text);
        }
        if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() >= 2 {
            let units: Vec<u16> = bytes[2..]
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            return (Self::Utf16Le, String::from_utf16_lossy(&units));
        }
        if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() >= 2 {
            let units: Vec<u16> = bytes[2..]
                .chunks_exact(2)
                .map(|c| u16::from_be_bytes([c[0], c[1]]))
                .collect();
            return (Self::Utf16Be, String::from_utf16_lossy(&units));
        }
        match std::str::from_utf8(bytes) {
            Ok(s) => (Self::Utf8, s.to_string()),
            Err(_) => {
                let s: String = bytes.iter().map(|&b| b as char).collect();
                (Self::Ansi, s)
            }
        }
    }

    /// Encodes UTF-8 text into raw file bytes matching this Notepad encoding.
    pub fn encode_bytes(self, text: &str) -> Vec<u8> {
        match self {
            Self::Utf8 => text.as_bytes().to_vec(),
            Self::Utf8Bom => {
                let mut out = Vec::with_capacity(3 + text.len());
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
                out.extend_from_slice(text.as_bytes());
                out
            }
            Self::Utf16Le => {
                let mut out = Vec::with_capacity(2 + text.len() * 2);
                out.extend_from_slice(&[0xFF, 0xFE]);
                for unit in text.encode_utf16() {
                    out.extend_from_slice(&unit.to_le_bytes());
                }
                out
            }
            Self::Utf16Be => {
                let mut out = Vec::with_capacity(2 + text.len() * 2);
                out.extend_from_slice(&[0xFE, 0xFF]);
                for unit in text.encode_utf16() {
                    out.extend_from_slice(&unit.to_be_bytes());
                }
                out
            }
            Self::Ansi => text
                .chars()
                .map(|c| if (c as u32) <= 0xFF { c as u8 } else { b'?' })
                .collect(),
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
            header: load_string(18).unwrap_or("&f").to_string(),
            footer: load_string(19).unwrap_or("Page &p").to_string(),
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

/// Independent document state for a single Windows 11 Notepad tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotepadTab {
    pub id: u32,
    pub filename: String,
    pub file_path: Option<String>,
    pub text: String,
    pub sel_start: usize,
    pub sel_end: usize,
    pub modified: bool,
    pub line_ending: LineEnding,
    pub encoding: TextEncoding,
    pub scroll_line: usize,
    pub scroll_col: usize,
    undo_stack: Vec<UndoSnapshot>,
    redo_stack: Vec<UndoSnapshot>,
}

impl NotepadTab {
    fn new_untitled(id: u32) -> Self {
        Self {
            id,
            filename: load_string(4).unwrap_or("Untitled").to_string(),
            file_path: None,
            text: String::new(),
            sel_start: 0,
            sel_end: 0,
            modified: false,
            line_ending: LineEnding::Crlf,
            encoding: TextEncoding::Utf8,
            scroll_line: 0,
            scroll_col: 0,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        }
    }

    fn is_pristine_untitled(&self) -> bool {
        !self.modified
            && self.file_path.is_none()
            && self.text.is_empty()
            && self.filename == load_string(4).unwrap_or("Untitled")
    }
}

/// Focused input field inside the floating Windows 11 Find/Replace bar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FindReplaceField {
    Find,
    Replace,
}

/// Interactive state for the floating Windows 11 Notepad Find/Replace bar.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FindReplaceBarState {
    pub open: bool,
    pub replace_expanded: bool,
    pub active_field: FindReplaceField,
    pub match_count: usize,
    pub current_match_index: Option<usize>,
    pub last_not_found: bool,
}

impl Default for FindReplaceBarState {
    fn default() -> Self {
        Self {
            open: false,
            replace_expanded: false,
            active_field: FindReplaceField::Find,
            match_count: 0,
            current_match_index: None,
            last_not_found: false,
        }
    }
}

/// A single rendered visual line produced by logical line splitting or Word Wrap.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VisualLine {
    pub logical_line: usize,
    pub byte_start: usize,
    pub byte_end: usize,
}

/// Hit-test target returned by clicking on the Windows 11 Notepad chrome or editor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotepadHitTarget {
    Tab(usize),
    TabClose(usize),
    NewTabButton,
    MenuFile,
    MenuEdit,
    MenuView,
    MenuDropdownItem(u32),
    FindToggleReplace,
    FindInput,
    FindPrev,
    FindNext,
    FindMatchCase,
    FindClose,
    ReplaceInput,
    ReplaceOne,
    ReplaceAll,
    Editor { line: usize, col: usize },
    StatusBar,
}

const TAB_BAR_HEIGHT: i32 = 34;
const MENU_BAR_HEIGHT: i32 = 28;
const STATUS_BAR_HEIGHT: i32 = 24;
const EDITOR_PAD_X: i32 = 12;
const EDITOR_PAD_Y: i32 = 10;

/// Live Windows 11 Notepad (`10.0.22621.1`) reassembled state machine.
#[derive(Clone, Debug)]
pub struct Win11NotepadRecomp {
    pub root_hwnd: u32,
    pub title: String,
    pub filename: String,
    pub edit_hwnd: RecompHwnd,
    pub statusbar_hwnd: RecompHwnd,
    pub status_parts: [String; 5],
    pub sel_start: usize,
    pub sel_end: usize,
    pub modified: bool,
    pub word_wrap: bool,
    pub status_bar_visible: bool,
    pub zoom_percent: u32,
    pub line_ending: LineEnding,
    pub encoding: TextEncoding,
    pub store_banner_visible: bool,
    pub clipboard: String,
    pub search_query: String,
    pub replace_text: String,
    pub match_case: bool,
    pub wrap_around: bool,
    pub time_date_stamp: String,
    pub page_setup: PageSetupState,
    pub active_dialog: Option<RecompDialogTree>,
    pub last_command: Option<u32>,
    pub last_saved_text: Option<String>,
    pub last_launched_uri: Option<String>,
    pub new_window_requests: u32,
    pub exit_requested: bool,
    pub tabs: Vec<NotepadTab>,
    pub active_tab: usize,
    pub find_bar: FindReplaceBarState,
    pub comdlg: Comdlg32Session,
    pub file_dialog: Option<ExplorerFileDialog>,
    pub vfs_contents: BTreeMap<String, Vec<u8>>,
    pub font_family: String,
    pub font_size_pt: u16,
    pub font_settings_open: bool,
    pub about_dialog_open: bool,
    pub active_menu: Option<usize>,
    pub hovered_menu: Option<usize>,
    pub hovered_dropdown_item: Option<usize>,
    sel_anchor: usize,
    next_tab_id: u32,
    status_message: String,
    undo_snapshot: Option<UndoSnapshot>,
}

impl Default for Win11NotepadRecomp {
    fn default() -> Self {
        Self::new(0x1000)
    }
}

impl Win11NotepadRecomp {
    pub fn new(root_hwnd: u32) -> Self {
        let untitled = load_string(4).unwrap_or("Untitled");
        let suffix = load_string(5).unwrap_or(" - Notepad");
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
            ex_style: 0x0000_0200,
            rect: PxRect {
                x: 0,
                y: TAB_BAR_HEIGHT + MENU_BAR_HEIGHT,
                w: 760,
                h: 500,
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
                y: 500,
                w: 760,
                h: STATUS_BAR_HEIGHT,
            },
            visible: true,
            enabled: true,
            checked: false,
        };

        let mut vfs_contents = BTreeMap::new();
        vfs_contents.insert(
            normalize_vfs_key("C:\\Documents and Settings\\User\\My Documents\\readme.txt"),
            b"Welcome to Windows 11 Notepad.\r\nUse Ctrl+N for a new tab.\r\n".to_vec(),
        );
        vfs_contents.insert(
            normalize_vfs_key("C:\\Documents and Settings\\User\\My Documents\\notes.txt"),
            b"Shopping list:\r\n- Coffee\r\n- Notebooks\r\n".to_vec(),
        );
        vfs_contents.insert(
            normalize_vfs_key("C:\\Windows\\win.ini"),
            b"[fonts]\r\n[extensions]\r\n".to_vec(),
        );

        let initial_tab = NotepadTab::new_untitled(1);
        let mut np = Self {
            root_hwnd,
            title: format!("{untitled}{suffix}"),
            filename: untitled.to_string(),
            edit_hwnd,
            statusbar_hwnd,
            status_parts: [
                String::new(),
                "  Ln 1, Col 1".to_string(),
                " 100%".to_string(),
                format!(" {}", LineEnding::Crlf.label()),
                format!(" {}", TextEncoding::Utf8.label()),
            ],
            sel_start: 0,
            sel_end: 0,
            modified: false,
            word_wrap: false,
            status_bar_visible: true,
            zoom_percent: ZOOM_DEFAULT_PERCENT,
            line_ending: LineEnding::Crlf,
            encoding: TextEncoding::Utf8,
            store_banner_visible: false,
            clipboard: String::new(),
            search_query: String::new(),
            replace_text: String::new(),
            match_case: false,
            wrap_around: true,
            time_date_stamp: "12:00 PM 10/5/2021".to_string(),
            page_setup: PageSetupState::default(),
            active_dialog: None,
            last_command: None,
            last_saved_text: None,
            last_launched_uri: None,
            new_window_requests: 0,
            exit_requested: false,
            tabs: vec![initial_tab],
            active_tab: 0,
            find_bar: FindReplaceBarState::default(),
            comdlg: Comdlg32Session::new(FileDialogVfs::with_default_xp_layout()),
            file_dialog: None,
            vfs_contents,
            font_family: "Consolas".to_string(),
            font_size_pt: 11,
            font_settings_open: false,
            about_dialog_open: false,
            active_menu: None,
            hovered_menu: None,
            hovered_dropdown_item: None,
            sel_anchor: 0,
            next_tab_id: 2,
            status_message: String::new(),
            undo_snapshot: None,
        };
        np.update_status_bar();
        np
    }

    pub fn text(&self) -> &str {
        &self.edit_hwnd.text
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

    pub fn tab_count(&self) -> usize {
        self.tabs.len()
    }

    pub fn active_tab_index(&self) -> usize {
        self.active_tab
    }

    pub fn active_tab_ref(&self) -> &NotepadTab {
        &self.tabs[self.active_tab]
    }

    fn sync_active_tab_from_fields(&mut self) {
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.filename = self.filename.clone();
            tab.text = self.edit_hwnd.text.clone();
            tab.sel_start = self.sel_start;
            tab.sel_end = self.sel_end;
            tab.modified = self.modified;
            tab.line_ending = self.line_ending;
            tab.encoding = self.encoding;
        }
    }

    fn load_active_tab_into_fields(&mut self) {
        if let Some(tab) = self.tabs.get(self.active_tab).cloned() {
            self.filename = tab.filename;
            self.edit_hwnd.text = tab.text;
            self.sel_start = tab.sel_start.min(self.edit_hwnd.text.len());
            self.sel_end = tab.sel_end.min(self.edit_hwnd.text.len()).max(self.sel_start);
            self.modified = tab.modified;
            self.line_ending = tab.line_ending;
            self.encoding = tab.encoding;
            self.undo_snapshot = tab.undo_stack.last().cloned();
            self.update_title();
            self.refresh_find_match_metrics();
            self.update_status_bar();
        }
    }

    /// Creates a new untitled tab (`+` button or `Ctrl+N` / `Ctrl+T`) and switches to it.
    pub fn new_tab(&mut self) -> usize {
        self.sync_active_tab_from_fields();
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        self.tabs.push(NotepadTab::new_untitled(id));
        self.active_tab = self.tabs.len() - 1;
        self.status_message.clear();
        self.load_active_tab_into_fields();
        self.active_tab
    }

    /// Switches to the tab at `index`, preserving the current tab's unsaved state and selection.
    pub fn switch_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        if index == self.active_tab {
            self.sync_active_tab_from_fields();
            return true;
        }
        self.sync_active_tab_from_fields();
        self.active_tab = index;
        self.status_message.clear();
        self.load_active_tab_into_fields();
        true
    }

    /// Cycles forward to the next tab (`Ctrl+Tab`).
    pub fn next_tab(&mut self) -> usize {
        if self.tabs.len() <= 1 {
            return self.active_tab;
        }
        let next = (self.active_tab + 1) % self.tabs.len();
        self.switch_tab(next);
        self.active_tab
    }

    /// Cycles backward to the previous tab (`Ctrl+Shift+Tab`).
    pub fn prev_tab(&mut self) -> usize {
        if self.tabs.len() <= 1 {
            return self.active_tab;
        }
        let prev = if self.active_tab == 0 {
            self.tabs.len() - 1
        } else {
            self.active_tab - 1
        };
        self.switch_tab(prev);
        self.active_tab
    }

    /// Closes the tab at `index`. Closing the last remaining tab resets to a fresh Untitled tab
    /// and sets `exit_requested = true` (matching Win 11 Notepad closing the window on last tab).
    pub fn close_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        self.sync_active_tab_from_fields();
        if self.tabs.len() == 1 {
            let id = self.next_tab_id;
            self.next_tab_id += 1;
            self.tabs[0] = NotepadTab::new_untitled(id);
            self.active_tab = 0;
            self.exit_requested = true;
            self.status_message.clear();
            self.load_active_tab_into_fields();
            return true;
        }
        self.tabs.remove(index);
        if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        } else if index < self.active_tab {
            self.active_tab -= 1;
        }
        self.status_message.clear();
        self.load_active_tab_into_fields();
        true
    }

    fn update_title(&mut self) {
        let suffix = load_string(5).unwrap_or(" - Notepad");
        if self.modified {
            self.title = format!("*{}{suffix}", self.filename);
        } else {
            self.title = format!("{}{suffix}", self.filename);
        }
    }

    fn mark_modified(&mut self) {
        self.modified = true;
        self.update_title();
        self.sync_active_tab_from_fields();
    }

    fn push_undo(&mut self) {
        let snap = UndoSnapshot {
            text: self.edit_hwnd.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        };
        self.undo_snapshot = Some(snap.clone());
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.undo_stack.push(snap);
            if tab.undo_stack.len() > 256 {
                tab.undo_stack.remove(0);
            }
            tab.redo_stack.clear();
        }
    }

    /// Reverts the last edit on the active tab (supports multi-level undo).
    pub fn undo(&mut self) -> bool {
        let prev = self
            .tabs
            .get_mut(self.active_tab)
            .and_then(|tab| tab.undo_stack.pop())
            .or_else(|| self.undo_snapshot.take());
        let Some(prev) = prev else {
            return false;
        };
        let cur = UndoSnapshot {
            text: self.edit_hwnd.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        };
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.redo_stack.push(cur);
            self.undo_snapshot = tab.undo_stack.last().cloned();
        }
        self.edit_hwnd.text = prev.text;
        self.sel_start = prev.sel_start.min(self.edit_hwnd.text.len());
        self.sel_end = prev.sel_end.min(self.edit_hwnd.text.len()).max(self.sel_start);
        self.mark_modified();
        self.refresh_find_match_metrics();
        self.update_status_bar();
        true
    }

    /// Re-applies the last undone edit on the active tab (`Ctrl+Y`).
    pub fn redo(&mut self) -> bool {
        let next = self
            .tabs
            .get_mut(self.active_tab)
            .and_then(|tab| tab.redo_stack.pop());
        let Some(next) = next else {
            return false;
        };
        let cur = UndoSnapshot {
            text: self.edit_hwnd.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        };
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.undo_stack.push(cur.clone());
            self.undo_snapshot = Some(cur);
        }
        self.edit_hwnd.text = next.text;
        self.sel_start = next.sel_start.min(self.edit_hwnd.text.len());
        self.sel_end = next.sel_end.min(self.edit_hwnd.text.len()).max(self.sel_start);
        self.mark_modified();
        self.refresh_find_match_metrics();
        self.update_status_bar();
        true
    }

    pub fn open_document(&mut self, filename: impl Into<String>, contents: impl Into<String>) {
        let text = contents.into();
        let name = filename.into();
        self.filename = name;
        self.line_ending = LineEnding::detect(&text);
        self.edit_hwnd.text = text;
        self.sel_start = 0;
        self.sel_end = 0;
        self.modified = false;
        self.undo_snapshot = None;
        self.status_message.clear();
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.file_path = None;
            tab.scroll_line = 0;
            tab.scroll_col = 0;
            tab.undo_stack.clear();
            tab.redo_stack.clear();
        }
        self.sync_active_tab_from_fields();
        self.update_title();
        self.refresh_find_match_metrics();
        self.update_status_bar();
    }

    pub fn set_selection(&mut self, start: usize, end: usize) {
        let len = self.edit_hwnd.text.len();
        let s = snap_to_char_boundary(&self.edit_hwnd.text, start.min(len));
        let e = snap_to_char_boundary(&self.edit_hwnd.text, end.min(len).max(s));
        self.sel_start = s;
        self.sel_end = e;
        self.sync_active_tab_from_fields();
        self.refresh_find_match_metrics();
        self.update_status_bar();
    }

    pub fn insert_text(&mut self, text: &str) {
        self.push_undo();
        let start = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
        let end = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end.max(start));
        self.edit_hwnd.text.replace_range(start..end, text);
        let pos = start + text.len();
        self.sel_start = pos;
        self.sel_end = pos;
        self.status_message.clear();
        self.mark_modified();
        self.refresh_find_match_metrics();
        self.update_status_bar();
    }

    pub fn char_count(&self) -> usize {
        self.edit_hwnd.text.chars().count()
    }

    pub fn selection_char_count(&self) -> usize {
        let s = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
        let e = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end.max(s));
        self.edit_hwnd.text[s..e].chars().count()
    }

    pub fn total_lines(&self) -> usize {
        let mut count = 1usize;
        let bytes = self.edit_hwnd.text.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'\r' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    i += 2;
                } else {
                    i += 1;
                }
                count += 1;
            } else if bytes[i] == b'\n' {
                i += 1;
                count += 1;
            } else {
                i += 1;
            }
        }
        count
    }

    pub fn caret_line_col(&self) -> (usize, usize) {
        let mut line = 1usize;
        let mut col = 1usize;
        let clamped = snap_to_char_boundary(
            &self.edit_hwnd.text,
            self.sel_end.min(self.edit_hwnd.text.len()),
        );
        let prefix = &self.edit_hwnd.text[..clamped];
        let mut chars = prefix.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '\r' {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                line += 1;
                col = 1;
            } else if ch == '\n' {
                line += 1;
                col = 1;
            } else {
                col += 1;
            }
        }
        (line, col)
    }

    /// Moves the caret to a 1-based `(line, col)` clamped to the document bounds.
    pub fn move_caret_to_line_col(&mut self, target_line: usize, target_col: usize) {
        let line_wanted = target_line.max(1);
        let col_wanted = target_col.max(1);
        let offset = line_col_to_byte_offset(&self.edit_hwnd.text, line_wanted, col_wanted);
        self.sel_start = offset;
        self.sel_end = offset;
        self.sync_active_tab_from_fields();
        self.update_status_bar();
    }

    /// Moves the caret directly to the requested 1-based line number (Go To Line).
    pub fn goto_line(&mut self, target: usize) -> Result<usize, &'static str> {
        let err_msg =
            load_string(31).unwrap_or("The line number is beyond the total number of lines");
        if target == 0 {
            return Err(err_msg);
        }
        let mut line = 1usize;
        let mut offset = 0usize;
        if target > 1 {
            let bytes = self.edit_hwnd.text.as_bytes();
            let mut i = 0usize;
            while i < bytes.len() && line < target {
                if bytes[i] == b'\r' {
                    if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                        i += 2;
                    } else {
                        i += 1;
                    }
                    line += 1;
                    offset = i;
                } else if bytes[i] == b'\n' {
                    i += 1;
                    line += 1;
                    offset = i;
                } else {
                    i += 1;
                }
            }
            if line < target {
                return Err(err_msg);
            }
        }
        self.sel_start = offset;
        self.sel_end = offset;
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.scroll_line = target.saturating_sub(1);
            tab.scroll_col = 0;
        }
        self.sync_active_tab_from_fields();
        self.update_status_bar();
        Ok(target)
    }

    /// Computes visual lines for the current document, applying word-boundary wrapping when
    /// `self.word_wrap` is enabled.
    pub fn compute_visual_lines(&self, cols_per_line: usize) -> Vec<VisualLine> {
        let max_cols = cols_per_line.max(1);
        let text = &self.edit_hwnd.text;
        let bytes = text.as_bytes();
        let mut out = Vec::new();
        let mut logical_line = 1usize;
        let mut line_start = 0usize;
        let mut i = 0usize;

        while i <= bytes.len() {
            let is_eol = i == bytes.len() || bytes[i] == b'\n' || bytes[i] == b'\r';
            if is_eol {
                let line_end = i;
                if !self.word_wrap || line_start == line_end {
                    out.push(VisualLine {
                        logical_line,
                        byte_start: line_start,
                        byte_end: line_end,
                    });
                } else {
                    wrap_logical_line(text, logical_line, line_start, line_end, max_cols, &mut out);
                }
                if i == bytes.len() {
                    break;
                }
                if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    i += 2;
                } else {
                    i += 1;
                }
                line_start = i;
                logical_line += 1;
            } else {
                i += 1;
            }
        }

        if out.is_empty() {
            out.push(VisualLine {
                logical_line: 1,
                byte_start: 0,
                byte_end: 0,
            });
        }
        out
    }

    /// Updates all 5 status bar parts. Unlike XP, Win11 keeps the status bar active under Word Wrap.
    pub fn update_status_bar(&mut self) {
        let (ln, col) = self.caret_line_col();
        self.status_parts[0] = self.status_message.clone();
        self.status_parts[1] = format!("  Ln {ln}, Col {col}");
        self.status_parts[2] = format!(" {}%", self.zoom_percent);
        self.status_parts[3] = format!(" {}", self.line_ending.label());
        self.status_parts[4] = format!(" {}", self.encoding.label());
        self.statusbar_hwnd.visible = self.status_bar_visible;
        self.statusbar_hwnd.text = format!(
            "{} |{} |{} |{}",
            self.status_parts[1],
            self.status_parts[2],
            self.status_parts[3],
            self.status_parts[4],
        );
    }

    // ------------------------------------------------------------------------
    // Floating Find / Replace bar
    // ------------------------------------------------------------------------

    /// Opens the Win 11 floating Find bar, pre-populating from any single-line selection.
    pub fn open_find_bar(&mut self) {
        self.prefill_search_from_selection();
        self.find_bar.open = true;
        self.find_bar.replace_expanded = false;
        self.find_bar.active_field = FindReplaceField::Find;
        self.find_bar.last_not_found = false;
        self.refresh_find_match_metrics();
    }

    /// Opens the Win 11 floating Find and Replace bar.
    pub fn open_replace_bar(&mut self) {
        self.prefill_search_from_selection();
        self.find_bar.open = true;
        self.find_bar.replace_expanded = true;
        self.find_bar.active_field = FindReplaceField::Find;
        self.find_bar.last_not_found = false;
        self.refresh_find_match_metrics();
    }

    pub fn close_find_bar(&mut self) {
        self.find_bar.open = false;
        self.find_bar.last_not_found = false;
        self.status_message.clear();
        self.update_status_bar();
    }

    pub fn set_search_query(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
        self.find_bar.last_not_found = false;
        self.refresh_find_match_metrics();
    }

    pub fn set_replace_text(&mut self, text: impl Into<String>) {
        self.replace_text = text.into();
    }

    pub fn toggle_match_case(&mut self) {
        self.match_case = !self.match_case;
        self.refresh_find_match_metrics();
    }

    pub fn toggle_wrap_around(&mut self) {
        self.wrap_around = !self.wrap_around;
    }

    fn prefill_search_from_selection(&mut self) {
        if self.sel_start < self.sel_end {
            let s = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
            let e = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end);
            let sel = &self.edit_hwnd.text[s..e];
            if !sel.contains('\n') && !sel.contains('\r') {
                self.search_query = sel.to_string();
            }
        }
    }

    /// Returns all non-overlapping `(start, end)` byte ranges matching `search_query`.
    pub fn find_all_matches(&self) -> Vec<(usize, usize)> {
        if self.search_query.is_empty() {
            return Vec::new();
        }
        let mut matches = Vec::new();
        let mut cursor = 0usize;
        let qlen = self.search_query.len();
        while cursor < self.edit_hwnd.text.len() {
            let slice = &self.edit_hwnd.text[cursor..];
            if let Some(rel) = find_in_slice(slice, &self.search_query, self.match_case) {
                let start = cursor + rel;
                let end = (start + qlen).min(self.edit_hwnd.text.len());
                matches.push((start, end));
                cursor = end.max(start + 1);
            } else {
                break;
            }
        }
        matches
    }

    fn refresh_find_match_metrics(&mut self) {
        if self.search_query.is_empty() {
            self.find_bar.match_count = 0;
            self.find_bar.current_match_index = None;
            return;
        }
        let matches = self.find_all_matches();
        self.find_bar.match_count = matches.len();
        self.find_bar.current_match_index = matches
            .iter()
            .position(|&(s, e)| s == self.sel_start && e == self.sel_end)
            .map(|idx| idx + 1);
    }

    /// Replaces the currently selected match (if it matches `search_query`) and advances to the
    /// next match. If the current selection does not match, finds the next match first.
    pub fn replace_current(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let s = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
        let e = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end.max(s));
        let selected = &self.edit_hwnd.text[s..e];
        let matches = if self.match_case {
            selected == self.search_query
        } else {
            selected.eq_ignore_ascii_case(&self.search_query)
        };
        if matches {
            let repl = self.replace_text.clone();
            self.insert_text(&repl);
            self.find_next();
            return true;
        }
        self.find_next()
    }

    /// Replaces every non-overlapping occurrence of `search_query` with `replace_text` in a single
    /// undo step, returning the number of replacements performed.
    pub fn replace_all(&mut self) -> usize {
        if self.search_query.is_empty() {
            return 0;
        }
        let matches = self.find_all_matches();
        if matches.is_empty() {
            self.find_bar.last_not_found = true;
            self.status_message = format!("Cannot find \"{}\"", self.search_query);
            self.update_status_bar();
            return 0;
        }
        self.push_undo();
        let mut rebuilt = String::with_capacity(self.edit_hwnd.text.len());
        let mut last = 0usize;
        for &(s, e) in &matches {
            rebuilt.push_str(&self.edit_hwnd.text[last..s]);
            rebuilt.push_str(&self.replace_text);
            last = e;
        }
        rebuilt.push_str(&self.edit_hwnd.text[last..]);
        let count = matches.len();
        self.edit_hwnd.text = rebuilt;
        let end_pos = self.edit_hwnd.text.len();
        self.sel_start = self.sel_start.min(end_pos);
        self.sel_end = self.sel_start;
        self.find_bar.last_not_found = false;
        self.status_message = format!("Replaced {count} occurrences");
        self.mark_modified();
        self.refresh_find_match_metrics();
        self.update_status_bar();
        count
    }

    // ------------------------------------------------------------------------
    // comdlg32.dll Open / Save hooks
    // ------------------------------------------------------------------------

    /// Registers a file's raw bytes into both the Notepad VFS content store and `comdlg.vfs`.
    pub fn register_vfs_file(&mut self, path: &str, bytes: Vec<u8>) {
        let norm = normalize_win_path(path);
        let (dir, _) = split_win_path(&norm);
        if !dir.is_empty() {
            self.comdlg.vfs.add_dir(&dir);
        }
        self.comdlg
            .vfs
            .add_file(&norm, bytes.len() as u64, false, false, "12/14/2026 12:00 PM");
        self.vfs_contents.insert(normalize_vfs_key(&norm), bytes);
    }

    /// Reads raw bytes previously stored or saved at `path` in the Notepad VFS content store.
    pub fn read_vfs_file(&self, path: &str) -> Option<&[u8]> {
        self.vfs_contents.get(&normalize_vfs_key(path)).map(Vec::as_slice)
    }

    /// Builds an authentic Win32 `OPENFILENAMEW` configured for Notepad (`IDM_OPEN`/`IDM_SAVE`/`IDM_SAVEAS`).
    pub fn build_open_file_name(&self, command_id: u32) -> OpenFileNameW {
        let current = self
            .tabs
            .get(self.active_tab)
            .and_then(|t| t.file_path.as_deref())
            .or_else(|| {
                let untitled = load_string(4).unwrap_or("Untitled");
                if self.filename != untitled {
                    Some(self.filename.as_str())
                } else {
                    None
                }
            });
        ofn_for_notepad(command_id, self.root_hwnd, current)
    }

    /// Opens an interactive `comdlg32!GetOpenFileNameW` dialog attached to this Notepad instance.
    pub fn begin_comdlg_open(&mut self) -> Result<&ExplorerFileDialog, u32> {
        let ofn = self.build_open_file_name(IDM_OPEN);
        let dlg = self.comdlg.begin_open_file_name_w(ofn)?;
        self.file_dialog = Some(dlg);
        Ok(self.file_dialog.as_ref().expect("just set"))
    }

    /// Opens an interactive `comdlg32!GetSaveFileNameW` dialog attached to this Notepad instance.
    pub fn begin_comdlg_save_as(&mut self) -> Result<&ExplorerFileDialog, u32> {
        let ofn = self.build_open_file_name(IDM_SAVEAS);
        let dlg = self.comdlg.begin_save_file_name_w(ofn)?;
        self.file_dialog = Some(dlg);
        Ok(self.file_dialog.as_ref().expect("just set"))
    }

    pub fn active_file_dialog(&self) -> Option<&ExplorerFileDialog> {
        self.file_dialog.as_ref()
    }

    pub fn active_file_dialog_mut(&mut self) -> Option<&mut ExplorerFileDialog> {
        self.file_dialog.as_mut()
    }

    /// Completes an active `ExplorerFileDialog` once the user accepts or cancels it.
    pub fn complete_comdlg_dialog(&mut self) -> Result<Option<String>, &'static str> {
        let Some(dlg) = self.file_dialog.take() else {
            return Err("No active comdlg32 file dialog");
        };
        match dlg.outcome {
            DialogOutcome::Accepted => {
                let chosen = normalize_win_path(&dlg.ofn.lpstr_file);
                match dlg.kind {
                    FileDialogKind::Open => {
                        self.load_file_from_vfs_path(&chosen);
                    }
                    FileDialogKind::Save => {
                        self.save_active_tab_to_vfs_path(&chosen);
                    }
                }
                Ok(Some(chosen))
            }
            DialogOutcome::Cancelled => Ok(None),
            DialogOutcome::Running => {
                self.file_dialog = Some(dlg);
                Err("File dialog is still running")
            }
            DialogOutcome::Error(_) => Err("File dialog failed"),
        }
    }

    /// Runs a synchronous `comdlg32!GetOpenFileNameW` session with a caller-supplied driver
    /// closure and opens the selected file into Notepad (reusing a pristine Untitled tab or
    /// creating a new tab).
    pub fn run_comdlg_open<F>(&mut self, driver: F) -> Result<Option<String>, u32>
    where
        F: FnOnce(&mut ExplorerFileDialog, &mut FileDialogVfs),
    {
        let mut ofn = self.build_open_file_name(IDM_OPEN);
        if self.comdlg.get_open_file_name_w(&mut ofn, driver) {
            let chosen = normalize_win_path(&ofn.lpstr_file);
            self.load_file_from_vfs_path(&chosen);
            Ok(Some(chosen))
        } else {
            let err = self.comdlg.comm_dlg_extended_error();
            if err == 0 {
                Ok(None)
            } else {
                Err(err)
            }
        }
    }

    /// Runs a synchronous `comdlg32!GetSaveFileNameW` session with a caller-supplied driver
    /// closure and writes the active tab's encoded bytes into the VFS.
    pub fn run_comdlg_save_as<F>(&mut self, driver: F) -> Result<Option<String>, u32>
    where
        F: FnOnce(&mut ExplorerFileDialog, &mut FileDialogVfs),
    {
        let mut ofn = self.build_open_file_name(IDM_SAVEAS);
        if self.comdlg.get_save_file_name_w(&mut ofn, driver) {
            let chosen = normalize_win_path(&ofn.lpstr_file);
            self.save_active_tab_to_vfs_path(&chosen);
            Ok(Some(chosen))
        } else {
            let err = self.comdlg.comm_dlg_extended_error();
            if err == 0 {
                Ok(None)
            } else {
                Err(err)
            }
        }
    }

    fn load_file_from_vfs_path(&mut self, full_path: &str) {
        let norm = normalize_win_path(full_path);
        let (_, base_name) = split_win_path(&norm);
        let display_name = if base_name.is_empty() {
            norm.clone()
        } else {
            base_name
        };
        let raw_bytes = self
            .vfs_contents
            .get(&normalize_vfs_key(&norm))
            .cloned()
            .unwrap_or_default();
        let (encoding, decoded) = TextEncoding::decode_bytes(&raw_bytes);

        self.sync_active_tab_from_fields();
        let reuse_active = self
            .tabs
            .get(self.active_tab)
            .map(NotepadTab::is_pristine_untitled)
            .unwrap_or(false);
        if !reuse_active {
            self.new_tab();
        }
        self.encoding = encoding;
        self.open_document(display_name, decoded);
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.file_path = Some(norm);
            tab.encoding = encoding;
        }
        self.update_status_bar();
    }

    fn save_active_tab_to_vfs_path(&mut self, full_path: &str) {
        let norm = normalize_win_path(full_path);
        let (_, base_name) = split_win_path(&norm);
        let display_name = if base_name.is_empty() {
            norm.clone()
        } else {
            base_name
        };
        let encoded = self.encoding.encode_bytes(&self.edit_hwnd.text);
        self.register_vfs_file(&norm, encoded);
        self.filename = display_name;
        self.last_saved_text = Some(self.edit_hwnd.text.clone());
        self.modified = false;
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.file_path = Some(norm);
        }
        self.sync_active_tab_from_fields();
        self.update_title();
        self.update_status_bar();
    }

    // ------------------------------------------------------------------------
    // Authentic Win11 dialogs
    // ------------------------------------------------------------------------

    /// Opens an authentic Win11 `RT_DIALOG` template as a live `RecompDialogTree`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let mut tree =
            RecompDialogTree::from_spec(spec, self.root_hwnd + 0x100, DialogBaseUnits::SEGOE_UI_9);
        match res_id {
            IDD_GOTO => {
                let (ln, _) = self.caret_line_col();
                tree.set_dlg_item_text(IDC_GOTO_LINE_EDIT, ln.to_string());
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
                tree.set_dlg_item_text(IDC_PRINT_PAGE, "Page 1");
            }
            IDD_ENCODING_NUMERIC => {
                tree.set_dlg_item_text(IDC_ENCODING_COMBO, self.encoding.label());
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn open_encoding_dialog(&mut self) -> Option<&RecompDialogTree> {
        self.open_dialog(IDD_ENCODING_NUMERIC)
    }

    /// Dispatches `IDOK` / `IDCANCEL` and radio button clicks for the active modal dialog.
    pub fn handle_dialog_command(&mut self, cmd_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        if cmd_id == IDCANCEL {
            self.active_dialog = None;
            return true;
        }
        match res_id {
            IDD_GOTO if cmd_id == IDOK => self.confirm_goto_dialog().is_ok(),
            IDD_PAGE_SETUP if cmd_id == IDOK => self.confirm_page_setup_dialog(),
            IDD_PAGE_SETUP
                if cmd_id == IDC_ORIENT_PORTRAIT || cmd_id == IDC_ORIENT_LANDSCAPE =>
            {
                if let Some(dlg) = self.active_dialog.as_mut() {
                    for c in &mut dlg.children {
                        if c.control_id == IDC_ORIENT_PORTRAIT {
                            c.checked = cmd_id == IDC_ORIENT_PORTRAIT;
                        } else if c.control_id == IDC_ORIENT_LANDSCAPE {
                            c.checked = cmd_id == IDC_ORIENT_LANDSCAPE;
                        }
                    }
                }
                true
            }
            IDD_ENCODING_NUMERIC if cmd_id == IDOK => {
                let enc = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_ENCODING_COMBO))
                    .and_then(TextEncoding::from_label);
                if let Some(enc) = enc {
                    self.encoding = enc;
                    self.sync_active_tab_from_fields();
                    self.update_status_bar();
                }
                self.active_dialog = None;
                true
            }
            IDD_PRINT_ABORT => {
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    /// Commits `IDD_GOTO` (`14`) by moving the caret to the requested 1-based line number.
    pub fn confirm_goto_dialog(&mut self) -> Result<usize, &'static str> {
        let Some(dlg) = &self.active_dialog else {
            return Err("No active dialog");
        };
        if dlg.dialog_res_id != IDD_GOTO {
            return Err("Active dialog is not Go To Line");
        }
        let raw = dlg.get_dlg_item_text(IDC_GOTO_LINE_EDIT).unwrap_or("");
        let target: usize = raw
            .trim()
            .parse()
            .map_err(|_| {
                load_string(31).unwrap_or("The line number is beyond the total number of lines")
            })?;
        let landed = self.goto_line(target)?;
        self.active_dialog = None;
        Ok(landed)
    }

    /// Commits `IDD_PAGE_SETUP` (`12`) into `self.page_setup`.
    pub fn confirm_page_setup_dialog(&mut self) -> bool {
        let Some(dlg) = &self.active_dialog else {
            return false;
        };
        if dlg.dialog_res_id != IDD_PAGE_SETUP {
            return false;
        }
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

    // ------------------------------------------------------------------------
    // WM_COMMAND dispatch (NPCommand)
    // ------------------------------------------------------------------------

    /// Dispatches an authentic Windows 11 `notepad.exe` `WM_COMMAND` identifier (`NPCommand`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_NEW | IDM_NEW_TAB => {
                self.new_tab();
                true
            }
            IDM_CLOSE_TAB => {
                let idx = self.active_tab;
                self.close_tab(idx);
                true
            }
            IDM_NEXT_TAB => {
                self.next_tab();
                true
            }
            IDM_PREV_TAB => {
                self.prev_tab();
                true
            }
            IDM_NEW_WINDOW => {
                self.new_window_requests += 1;
                true
            }
            IDM_OPEN => {
                let _ = self.begin_comdlg_open();
                true
            }
            IDM_SAVE => {
                let untitled = load_string(4).unwrap_or("Untitled");
                let target_path = self
                    .tabs
                    .get(self.active_tab)
                    .and_then(|t| t.file_path.clone())
                    .or_else(|| {
                        if self.filename != untitled {
                            Some(format!(
                                "{}\\{}",
                                self.comdlg.vfs.current_working_dir(),
                                self.filename
                            ))
                        } else {
                            None
                        }
                    });
                if let Some(path) = target_path {
                    self.save_active_tab_to_vfs_path(&path);
                } else {
                    let _ = self.begin_comdlg_save_as();
                }
                true
            }
            IDM_SAVEAS => {
                let _ = self.begin_comdlg_save_as();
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
                self.undo();
                true
            }
            IDM_REDO => {
                self.redo();
                true
            }
            IDM_CUT => {
                if self.sel_start < self.sel_end {
                    self.push_undo();
                    let s = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
                    let e = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end);
                    self.clipboard = self.edit_hwnd.text[s..e].to_string();
                    self.edit_hwnd.text.replace_range(s..e, "");
                    self.sel_start = s;
                    self.sel_end = s;
                    self.mark_modified();
                    self.refresh_find_match_metrics();
                    self.update_status_bar();
                }
                true
            }
            IDM_COPY => {
                if self.sel_start < self.sel_end {
                    let s = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
                    let e = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end);
                    self.clipboard = self.edit_hwnd.text[s..e].to_string();
                }
                true
            }
            IDM_PASTE => {
                let clip = self.clipboard.clone();
                if !clip.is_empty() {
                    self.insert_text(&clip);
                }
                true
            }
            IDM_DELETE => {
                if self.sel_start < self.sel_end {
                    self.push_undo();
                    let s = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
                    let e = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end);
                    self.edit_hwnd.text.replace_range(s..e, "");
                    self.sel_start = s;
                    self.sel_end = s;
                    self.mark_modified();
                    self.refresh_find_match_metrics();
                    self.update_status_bar();
                }
                true
            }
            IDM_SEARCH_WITH_BING => {
                if self.sel_start < self.sel_end {
                    let s = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
                    let e = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end);
                    let query = &self.edit_hwnd.text[s..e];
                    self.last_launched_uri = Some(format!("{BING_SEARCH_URI}&q={query}"));
                }
                true
            }
            IDM_FIND => {
                self.open_find_bar();
                if !self.search_query.is_empty() {
                    self.find_next();
                }
                true
            }
            IDM_FINDNEXT => {
                self.find_next();
                true
            }
            IDM_FINDPREV => {
                self.find_prev();
                true
            }
            IDM_REPLACE => {
                self.open_replace_bar();
                if !self.search_query.is_empty() {
                    self.replace_current();
                }
                true
            }
            IDM_GOTO => {
                self.open_dialog(IDD_GOTO);
                true
            }
            IDM_SELECTALL => {
                self.sel_start = 0;
                self.sel_end = self.edit_hwnd.text.len();
                self.sync_active_tab_from_fields();
                self.update_status_bar();
                true
            }
            IDM_TIMEDATE => {
                let stamp = self.time_date_stamp.clone();
                self.insert_text(&stamp);
                true
            }
            IDM_WORDWRAP => {
                self.word_wrap = !self.word_wrap;
                if self.word_wrap {
                    self.edit_hwnd.style &= !(WS_HSCROLL | ES_AUTOHSCROLL);
                } else {
                    self.edit_hwnd.style |= WS_HSCROLL | ES_AUTOHSCROLL;
                }
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    tab.scroll_col = 0;
                }
                self.update_status_bar();
                true
            }
            IDM_STATUSBAR => {
                self.status_bar_visible = !self.status_bar_visible;
                self.update_status_bar();
                true
            }
            IDM_ZOOM_IN => {
                self.zoom_percent = (self.zoom_percent + ZOOM_STEP_PERCENT).min(ZOOM_MAX_PERCENT);
                self.update_status_bar();
                true
            }
            IDM_ZOOM_OUT => {
                self.zoom_percent = self
                    .zoom_percent
                    .saturating_sub(ZOOM_STEP_PERCENT)
                    .max(ZOOM_MIN_PERCENT);
                self.update_status_bar();
                true
            }
            IDM_ZOOM_RESTORE => {
                self.zoom_percent = ZOOM_DEFAULT_PERCENT;
                self.update_status_bar();
                true
            }
            IDM_HELP_TOPICS => {
                self.last_launched_uri = Some(HELP_URI.to_string());
                true
            }
            IDM_SEND_FEEDBACK => {
                self.last_launched_uri = Some(FEEDBACK_URI.to_string());
                true
            }
            IDM_FONT => {
                self.font_settings_open = !self.font_settings_open;
                true
            }
            IDM_ABOUT => {
                self.about_dialog_open = !self.about_dialog_open;
                true
            }
            _ => false,
        }
    }

    // ------------------------------------------------------------------------
    // Search forward / backward
    // ------------------------------------------------------------------------

    /// Searches forward from `sel_end` for `search_query` (wrapping if `wrap_around` is set).
    pub fn find_next(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let end = snap_to_char_boundary(
            &self.edit_hwnd.text,
            self.sel_end.min(self.edit_hwnd.text.len()),
        );
        let haystack = &self.edit_hwnd.text[end..];
        let found = find_in_slice(haystack, &self.search_query, self.match_case)
            .map(|rel| end + rel)
            .or_else(|| {
                if self.wrap_around {
                    find_in_slice(
                        &self.edit_hwnd.text[..end],
                        &self.search_query,
                        self.match_case,
                    )
                } else {
                    None
                }
            });
        if let Some(start) = found {
            self.sel_start = start;
            self.sel_end = (start + self.search_query.len()).min(self.edit_hwnd.text.len());
            self.find_bar.last_not_found = false;
            self.status_message.clear();
            self.sync_active_tab_from_fields();
            self.refresh_find_match_metrics();
            self.update_status_bar();
            return true;
        }
        self.find_bar.last_not_found = true;
        self.status_message = format!("Cannot find \"{}\"", self.search_query);
        self.refresh_find_match_metrics();
        self.update_status_bar();
        false
    }

    /// Searches backward from `sel_start` for `search_query` (wrapping if `wrap_around` is set).
    pub fn find_prev(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let start_pos = snap_to_char_boundary(
            &self.edit_hwnd.text,
            self.sel_start.min(self.edit_hwnd.text.len()),
        );
        let head = &self.edit_hwnd.text[..start_pos];
        let found = rfind_in_slice(head, &self.search_query, self.match_case).or_else(|| {
            if self.wrap_around {
                rfind_in_slice(
                    &self.edit_hwnd.text[start_pos..],
                    &self.search_query,
                    self.match_case,
                )
                .map(|rel| start_pos + rel)
            } else {
                None
            }
        });
        if let Some(start) = found {
            self.sel_start = start;
            self.sel_end = (start + self.search_query.len()).min(self.edit_hwnd.text.len());
            self.find_bar.last_not_found = false;
            self.status_message.clear();
            self.sync_active_tab_from_fields();
            self.refresh_find_match_metrics();
            self.update_status_bar();
            return true;
        }
        self.find_bar.last_not_found = true;
        self.status_message = format!("Cannot find \"{}\"", self.search_query);
        self.refresh_find_match_metrics();
        self.update_status_bar();
        false
    }

    // ------------------------------------------------------------------------
    // Interactive keyboard and pointer input
    // ------------------------------------------------------------------------

    /// Handles a printable character typed into either the Find/Replace bar or the active editor.
    pub fn handle_char(&mut self, ch: char) -> bool {
        if ch.is_control() && ch != '\t' && ch != '\n' {
            return false;
        }
        if self.find_bar.open {
            if ch == '\n' {
                return if self.find_bar.active_field == FindReplaceField::Replace {
                    self.replace_current()
                } else {
                    self.find_next()
                };
            }
            match self.find_bar.active_field {
                FindReplaceField::Find => {
                    self.search_query.push(ch);
                    self.find_bar.last_not_found = false;
                    self.refresh_find_match_metrics();
                }
                FindReplaceField::Replace => {
                    self.replace_text.push(ch);
                }
            }
            return true;
        }
        let s = ch.to_string();
        self.insert_text(&s);
        true
    }

    /// Handles Win32 virtual key presses (`VK_*`) with Ctrl/Shift modifiers.
    pub fn handle_key_down(&mut self, vk: u16, ctrl: bool, shift: bool) -> bool {
        const VK_BACK: u16 = 0x08;
        const VK_TAB: u16 = 0x09;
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
            if self.file_dialog.is_some() {
                self.file_dialog = None;
                return true;
            }
            if self.active_dialog.is_some() {
                self.active_dialog = None;
                return true;
            }
            if self.active_menu.is_some() {
                self.active_menu = None;
                self.hovered_dropdown_item = None;
                return true;
            }
            if self.find_bar.open {
                self.close_find_bar();
                return true;
            }
            if self.about_dialog_open || self.font_settings_open {
                self.about_dialog_open = false;
                self.font_settings_open = false;
                return true;
            }
            return false;
        }

        if ctrl {
            let norm = if (0x61..=0x7A).contains(&vk) { vk - 32 } else { vk };
            return match norm {
                0x4E if shift => self.wm_command(IDM_NEW_WINDOW),
                0x4E | 0x54 => self.wm_command(IDM_NEW_TAB),
                0x57 => self.wm_command(IDM_CLOSE_TAB),
                VK_TAB if shift => self.wm_command(IDM_PREV_TAB),
                VK_TAB => self.wm_command(IDM_NEXT_TAB),
                0x4F => self.wm_command(IDM_OPEN),
                0x53 if shift => self.wm_command(IDM_SAVEAS),
                0x53 => self.wm_command(IDM_SAVE),
                0x46 => self.wm_command(IDM_FIND),
                0x48 => self.wm_command(IDM_REPLACE),
                0x47 => self.wm_command(IDM_GOTO),
                0x5A => self.wm_command(IDM_UNDO),
                0x59 => self.wm_command(IDM_REDO),
                0x41 => self.wm_command(IDM_SELECTALL),
                0x43 => self.wm_command(IDM_COPY),
                0x58 => self.wm_command(IDM_CUT),
                0x56 => self.wm_command(IDM_PASTE),
                0xBB | 0x6B => self.wm_command(IDM_ZOOM_IN),
                0xBD | 0x6D => self.wm_command(IDM_ZOOM_OUT),
                0x30 | 0x60 => self.wm_command(IDM_ZOOM_RESTORE),
                _ => false,
            };
        }

        if vk == VK_F3 {
            return if shift {
                self.wm_command(IDM_FINDPREV)
            } else {
                self.wm_command(IDM_FINDNEXT)
            };
        }
        if vk == VK_F5 {
            return self.wm_command(IDM_TIMEDATE);
        }

        if self.find_bar.open {
            match vk {
                VK_BACK => {
                    match self.find_bar.active_field {
                        FindReplaceField::Find => {
                            self.search_query.pop();
                            self.refresh_find_match_metrics();
                        }
                        FindReplaceField::Replace => {
                            self.replace_text.pop();
                        }
                    }
                    return true;
                }
                VK_RETURN => {
                    return if self.find_bar.active_field == FindReplaceField::Replace {
                        self.replace_current()
                    } else if shift {
                        self.find_prev()
                    } else {
                        self.find_next()
                    };
                }
                VK_TAB if self.find_bar.replace_expanded => {
                    self.find_bar.active_field = match self.find_bar.active_field {
                        FindReplaceField::Find => FindReplaceField::Replace,
                        FindReplaceField::Replace => FindReplaceField::Find,
                    };
                    return true;
                }
                _ => {}
            }
        }

        match vk {
            VK_RETURN => {
                let eol = match self.line_ending {
                    LineEnding::Crlf => "\r\n",
                    LineEnding::Lf => "\n",
                    LineEnding::Cr => "\r",
                };
                self.insert_text(eol);
                true
            }
            VK_BACK => {
                if self.sel_start < self.sel_end {
                    self.wm_command(IDM_DELETE)
                } else if self.sel_start > 0 {
                    self.push_undo();
                    let cur = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_start);
                    let prev = prev_char_boundary(&self.edit_hwnd.text, cur);
                    self.edit_hwnd.text.replace_range(prev..cur, "");
                    self.sel_start = prev;
                    self.sel_end = prev;
                    self.mark_modified();
                    self.refresh_find_match_metrics();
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
                    let cur = snap_to_char_boundary(&self.edit_hwnd.text, self.sel_end);
                    let next = next_char_boundary(&self.edit_hwnd.text, cur);
                    self.edit_hwnd.text.replace_range(cur..next, "");
                    self.sel_start = cur;
                    self.sel_end = cur;
                    self.mark_modified();
                    self.refresh_find_match_metrics();
                    self.update_status_bar();
                    true
                } else {
                    false
                }
            }
            VK_LEFT => {
                let caret = if self.sel_anchor == self.sel_start {
                    self.sel_end
                } else {
                    self.sel_start
                };
                if shift {
                    let anchor = self.sel_anchor.min(self.edit_hwnd.text.len());
                    let pos = prev_char_boundary(&self.edit_hwnd.text, caret);
                    self.sel_start = anchor.min(pos);
                    self.sel_end = anchor.max(pos);
                    self.sync_active_tab_from_fields();
                    self.update_status_bar();
                } else {
                    let pos = if self.sel_start < self.sel_end {
                        self.sel_start
                    } else {
                        prev_char_boundary(&self.edit_hwnd.text, self.sel_start)
                    };
                    self.sel_anchor = pos;
                    self.set_selection(pos, pos);
                }
                true
            }
            VK_RIGHT => {
                let caret = if self.sel_anchor == self.sel_start {
                    self.sel_end
                } else {
                    self.sel_start
                };
                if shift {
                    let anchor = self.sel_anchor.min(self.edit_hwnd.text.len());
                    let pos = next_char_boundary(&self.edit_hwnd.text, caret);
                    self.sel_start = anchor.min(pos);
                    self.sel_end = anchor.max(pos);
                    self.sync_active_tab_from_fields();
                    self.update_status_bar();
                } else {
                    let pos = if self.sel_start < self.sel_end {
                        self.sel_end
                    } else {
                        next_char_boundary(&self.edit_hwnd.text, self.sel_end)
                    };
                    self.sel_anchor = pos;
                    self.set_selection(pos, pos);
                }
                true
            }
            VK_UP => {
                let anchor = if shift { self.sel_anchor.min(self.edit_hwnd.text.len()) } else { 0 };
                let (ln, col) = self.caret_line_col();
                self.move_caret_to_line_col(ln.saturating_sub(1).max(1), col);
                if shift {
                    let pos = self.sel_end;
                    self.sel_anchor = anchor;
                    self.sel_start = anchor.min(pos);
                    self.sel_end = anchor.max(pos);
                    self.sync_active_tab_from_fields();
                    self.update_status_bar();
                } else {
                    self.sel_anchor = self.sel_start;
                }
                true
            }
            VK_DOWN => {
                let anchor = if shift { self.sel_anchor.min(self.edit_hwnd.text.len()) } else { 0 };
                let (ln, col) = self.caret_line_col();
                let max_ln = self.total_lines();
                self.move_caret_to_line_col((ln + 1).min(max_ln), col);
                if shift {
                    let pos = self.sel_end;
                    self.sel_anchor = anchor;
                    self.sel_start = anchor.min(pos);
                    self.sel_end = anchor.max(pos);
                    self.sync_active_tab_from_fields();
                    self.update_status_bar();
                } else {
                    self.sel_anchor = self.sel_start;
                }
                true
            }
            VK_HOME => {
                let anchor = if shift { self.sel_anchor.min(self.edit_hwnd.text.len()) } else { 0 };
                let (ln, _) = self.caret_line_col();
                self.move_caret_to_line_col(ln, 1);
                if shift {
                    let pos = self.sel_end;
                    self.sel_anchor = anchor;
                    self.sel_start = anchor.min(pos);
                    self.sel_end = anchor.max(pos);
                    self.sync_active_tab_from_fields();
                    self.update_status_bar();
                } else {
                    self.sel_anchor = self.sel_start;
                }
                true
            }
            VK_END => {
                let anchor = if shift { self.sel_anchor.min(self.edit_hwnd.text.len()) } else { 0 };
                let (ln, _) = self.caret_line_col();
                self.move_caret_to_line_col(ln, usize::MAX / 2);
                if shift {
                    let pos = self.sel_end;
                    self.sel_anchor = anchor;
                    self.sel_start = anchor.min(pos);
                    self.sel_end = anchor.max(pos);
                    self.sync_active_tab_from_fields();
                    self.update_status_bar();
                } else {
                    self.sel_anchor = self.sel_start;
                }
                true
            }
            _ => false,
        }
    }

    /// Hit-tests a client-area coordinate `(x, y)` against tabs, `+`, Find/Replace bar, menu,
    /// editor, and status bar.
    pub fn hit_test(&self, x: i32, y: i32, width: u32, height: u32) -> Option<NotepadHitTarget> {
        let w = width as i32;
        let h = height as i32;
        if x < 0 || y < 0 || x >= w || y >= h {
            return None;
        }

        // 0. Open Win 11 menu dropdown overlay sits above everything else
        if let Some(active_idx) = self.active_menu {
            if let Some((drop_rect, rows)) = self.compute_win11_dropdown(active_idx, w) {
                if drop_rect.contains(x, y) {
                    for row in &rows {
                        if !row.is_separator && row.enabled && row.rect.contains(x, y) {
                            return Some(NotepadHitTarget::MenuDropdownItem(row.id));
                        }
                    }
                    return None;
                }
            }
        }

        // 1. Tab bar
        if y < TAB_BAR_HEIGHT {
            let layout = compute_tab_bar_layout(self.tabs.len(), w);
            for (idx, item) in layout.tabs.iter().enumerate() {
                if item.close_rect.contains(x, y) {
                    return Some(NotepadHitTarget::TabClose(idx));
                }
                if item.tab_rect.contains(x, y) {
                    return Some(NotepadHitTarget::Tab(idx));
                }
            }
            if layout.add_rect.contains(x, y) {
                return Some(NotepadHitTarget::NewTabButton);
            }
            return None;
        }

        // 2. Menu bar
        if y < TAB_BAR_HEIGHT + MENU_BAR_HEIGHT {
            if x < 54 {
                return Some(NotepadHitTarget::MenuFile);
            }
            if x < 104 {
                return Some(NotepadHitTarget::MenuEdit);
            }
            if x < 156 {
                return Some(NotepadHitTarget::MenuView);
            }
            return None;
        }

        // 3. Status bar
        if self.status_bar_visible && y >= h - STATUS_BAR_HEIGHT {
            return Some(NotepadHitTarget::StatusBar);
        }

        // 4. Floating Find / Replace bar
        if self.find_bar.open {
            let fb = compute_find_bar_layout(w, self.find_bar.replace_expanded);
            if fb.panel.contains(x, y) {
                if fb.toggle_replace.contains(x, y) {
                    return Some(NotepadHitTarget::FindToggleReplace);
                }
                if fb.find_input.contains(x, y) {
                    return Some(NotepadHitTarget::FindInput);
                }
                if fb.btn_prev.contains(x, y) {
                    return Some(NotepadHitTarget::FindPrev);
                }
                if fb.btn_next.contains(x, y) {
                    return Some(NotepadHitTarget::FindNext);
                }
                if fb.btn_case.contains(x, y) {
                    return Some(NotepadHitTarget::FindMatchCase);
                }
                if fb.btn_close.contains(x, y) {
                    return Some(NotepadHitTarget::FindClose);
                }
                if self.find_bar.replace_expanded {
                    if fb.replace_input.contains(x, y) {
                        return Some(NotepadHitTarget::ReplaceInput);
                    }
                    if fb.btn_replace.contains(x, y) {
                        return Some(NotepadHitTarget::ReplaceOne);
                    }
                    if fb.btn_replace_all.contains(x, y) {
                        return Some(NotepadHitTarget::ReplaceAll);
                    }
                }
                return None;
            }
        }

        // 5. Editor client area
        let editor_top = TAB_BAR_HEIGHT + MENU_BAR_HEIGHT;
        let (_, line_h, char_w) = editor_metrics(self.zoom_percent);
        let vis_row = ((y - editor_top - EDITOR_PAD_Y).max(0) / line_h.max(1)) as usize;
        let vis_col = ((x - EDITOR_PAD_X).max(0) / char_w.max(1)) as usize;
        let cols_per_line = ((w - EDITOR_PAD_X * 2 - 14).max(16) / char_w.max(1)) as usize;
        let vlines = self.compute_visual_lines(cols_per_line);
        let scroll_line = self
            .tabs
            .get(self.active_tab)
            .map(|t| t.scroll_line)
            .unwrap_or(0);
        let target_idx = (scroll_line + vis_row).min(vlines.len().saturating_sub(1));
        let vline = vlines[target_idx];
        Some(NotepadHitTarget::Editor {
            line: vline.logical_line,
            col: vis_col + 1,
        })
    }

    /// Handles a left mouse click at `(x, y)` in a `(width, height)` client viewport.
    pub fn click_at(&mut self, x: i32, y: i32, width: u32, height: u32) -> Option<NotepadHitTarget> {
        let target = self.hit_test(x, y, width, height);
        let Some(target) = target else {
            if self.active_menu.is_some() {
                self.active_menu = None;
                self.hovered_dropdown_item = None;
            }
            return None;
        };
        match target {
            NotepadHitTarget::MenuDropdownItem(cmd_id) => {
                self.active_menu = None;
                self.hovered_dropdown_item = None;
                self.wm_command(cmd_id);
            }
            NotepadHitTarget::MenuFile => {
                self.active_menu = if self.active_menu == Some(0) { None } else { Some(0) };
                self.hovered_menu = Some(0);
                self.hovered_dropdown_item = None;
            }
            NotepadHitTarget::MenuEdit => {
                self.active_menu = if self.active_menu == Some(1) { None } else { Some(1) };
                self.hovered_menu = Some(1);
                self.hovered_dropdown_item = None;
            }
            NotepadHitTarget::MenuView => {
                self.active_menu = if self.active_menu == Some(2) { None } else { Some(2) };
                self.hovered_menu = Some(2);
                self.hovered_dropdown_item = None;
            }
            _ => {
                if self.active_menu.is_some() {
                    self.active_menu = None;
                    self.hovered_dropdown_item = None;
                }
                match target {
                    NotepadHitTarget::Tab(idx) => {
                        self.switch_tab(idx);
                    }
                    NotepadHitTarget::TabClose(idx) => {
                        self.close_tab(idx);
                    }
                    NotepadHitTarget::NewTabButton => {
                        self.new_tab();
                    }
                    NotepadHitTarget::FindToggleReplace => {
                        self.find_bar.replace_expanded = !self.find_bar.replace_expanded;
                    }
                    NotepadHitTarget::FindInput => {
                        self.find_bar.active_field = FindReplaceField::Find;
                    }
                    NotepadHitTarget::FindPrev => {
                        self.find_prev();
                    }
                    NotepadHitTarget::FindNext => {
                        self.find_next();
                    }
                    NotepadHitTarget::FindMatchCase => {
                        self.toggle_match_case();
                    }
                    NotepadHitTarget::FindClose => {
                        self.close_find_bar();
                    }
                    NotepadHitTarget::ReplaceInput => {
                        self.find_bar.active_field = FindReplaceField::Replace;
                    }
                    NotepadHitTarget::ReplaceOne => {
                        self.replace_current();
                    }
                    NotepadHitTarget::ReplaceAll => {
                        self.replace_all();
                    }
                    NotepadHitTarget::Editor { line, col } => {
                        self.move_caret_to_line_col(line, col);
                        self.sel_anchor = self.sel_start;
                    }
                    NotepadHitTarget::StatusBar
                    | NotepadHitTarget::MenuFile
                    | NotepadHitTarget::MenuEdit
                    | NotepadHitTarget::MenuView
                    | NotepadHitTarget::MenuDropdownItem(_) => {}
                }
            }
        }
        Some(target)
    }

    /// Updates Win11 menu bar and dropdown hover highlights for pointer motion at `(x, y)`.
    pub fn hover_at(&mut self, x: i32, y: i32, width: u32, _height: u32) -> bool {
        let prev = (self.active_menu, self.hovered_menu, self.hovered_dropdown_item);
        let menu_y = TAB_BAR_HEIGHT;
        let top_hover = if y >= menu_y && y < menu_y + MENU_BAR_HEIGHT {
            if (6..54).contains(&x) {
                Some(0)
            } else if (54..104).contains(&x) {
                Some(1)
            } else if (104..156).contains(&x) {
                Some(2)
            } else {
                None
            }
        } else {
            None
        };
        self.hovered_menu = top_hover;

        if self.active_menu.is_some() {
            if let Some(idx) = top_hover {
                if self.active_menu != Some(idx) {
                    self.active_menu = Some(idx);
                    self.hovered_dropdown_item = None;
                }
            }
        }

        self.hovered_dropdown_item = if let Some(active_idx) = self.active_menu {
            self.compute_win11_dropdown(active_idx, width as i32)
                .and_then(|(rect, rows)| {
                    if rect.contains(x, y) {
                        rows.iter()
                            .enumerate()
                            .find(|(_, r)| !r.is_separator && r.enabled && r.rect.contains(x, y))
                            .map(|(i, _)| i)
                    } else {
                        None
                    }
                })
        } else {
            None
        };

        (self.active_menu, self.hovered_menu, self.hovered_dropdown_item) != prev
    }

    fn compute_win11_dropdown(
        &self,
        menu_idx: usize,
        width: i32,
    ) -> Option<(PxRect, Vec<Win11DropdownRow>)> {
        let has_sel = self.sel_start < self.sel_end;
        let can_undo = self.undo_snapshot.is_some()
            || self.tabs.get(self.active_tab).is_some_and(|t| !t.undo_stack.is_empty());
        let can_redo = self
            .tabs
            .get(self.active_tab)
            .is_some_and(|t| !t.redo_stack.is_empty());
        let has_clip = !self.clipboard.is_empty();
        let has_text = !self.edit_hwnd.text.is_empty();

        let (anchor_x, entries): (i32, Vec<(u32, &'static str, &'static str, bool, bool)>) =
            match menu_idx {
                0 => (
                    8,
                    vec![
                        (IDM_NEW_TAB, "New tab", "Ctrl+N", true, false),
                        (IDM_NEW_WINDOW, "New window", "Ctrl+Shift+N", true, false),
                        (IDM_OPEN, "Open", "Ctrl+O", true, false),
                        (IDM_SAVE, "Save", "Ctrl+S", true, false),
                        (IDM_SAVEAS, "Save as", "Ctrl+Shift+S", true, false),
                        (0, "", "", false, false),
                        (IDM_PAGESETUP, "Page setup", "", true, false),
                        (IDM_PRINT, "Print", "Ctrl+P", true, false),
                        (0, "", "", false, false),
                        (IDM_CLOSE_TAB, "Close tab", "Ctrl+W", true, false),
                        (IDM_EXIT, "Exit", "", true, false),
                    ],
                ),
                1 => (
                    54,
                    vec![
                        (IDM_UNDO, "Undo", "Ctrl+Z", can_undo, false),
                        (IDM_REDO, "Redo", "Ctrl+Y", can_redo, false),
                        (0, "", "", false, false),
                        (IDM_CUT, "Cut", "Ctrl+X", has_sel, false),
                        (IDM_COPY, "Copy", "Ctrl+C", has_sel, false),
                        (IDM_PASTE, "Paste", "Ctrl+V", has_clip, false),
                        (IDM_DELETE, "Delete", "Del", has_sel, false),
                        (0, "", "", false, false),
                        (IDM_FIND, "Find", "Ctrl+F", has_text, false),
                        (IDM_FINDNEXT, "Find next", "F3", has_text, false),
                        (IDM_FINDPREV, "Find previous", "Shift+F3", has_text, false),
                        (IDM_REPLACE, "Replace", "Ctrl+H", true, false),
                        (IDM_GOTO, "Go to", "Ctrl+G", true, false),
                        (0, "", "", false, false),
                        (IDM_SELECTALL, "Select all", "Ctrl+A", true, false),
                        (IDM_TIMEDATE, "Time/Date", "F5", true, false),
                        (0, "", "", false, false),
                        (IDM_FONT, "Font", "", true, false),
                    ],
                ),
                2 => (
                    104,
                    vec![
                        (IDM_ZOOM_IN, "Zoom in", "Ctrl+Plus", true, false),
                        (IDM_ZOOM_OUT, "Zoom out", "Ctrl+Minus", true, false),
                        (IDM_ZOOM_RESTORE, "Restore default zoom", "Ctrl+0", true, false),
                        (0, "", "", false, false),
                        (IDM_STATUSBAR, "Status bar", "", true, self.status_bar_visible),
                        (IDM_WORDWRAP, "Word wrap", "", true, self.word_wrap),
                    ],
                ),
                _ => return None,
            };

        let drop_w = 216.min(width.max(120));
        let drop_x = anchor_x.min((width - drop_w - 4).max(0));
        let drop_y = TAB_BAR_HEIGHT + MENU_BAR_HEIGHT;
        let mut cur_y = drop_y + 4;
        let mut rows = Vec::with_capacity(entries.len());
        for (id, label, shortcut, enabled, checked) in entries {
            if id == 0 && label.is_empty() {
                rows.push(Win11DropdownRow {
                    id: 0,
                    label,
                    shortcut,
                    rect: PxRect { x: drop_x + 4, y: cur_y, w: drop_w - 8, h: 9 },
                    enabled: false,
                    checked: false,
                    is_separator: true,
                });
                cur_y += 9;
            } else {
                rows.push(Win11DropdownRow {
                    id,
                    label,
                    shortcut,
                    rect: PxRect { x: drop_x + 4, y: cur_y, w: drop_w - 8, h: 24 },
                    enabled,
                    checked,
                    is_separator: false,
                });
                cur_y += 24;
            }
        }
        let drop_h = cur_y - drop_y + 4;
        Some((PxRect { x: drop_x, y: drop_y, w: drop_w, h: drop_h }, rows))
    }

    /// Handles a middle mouse click at `(x, y)` in a `(width, height)` client viewport.
    /// Middle-clicking any tab closes that tab, matching Windows 11 Notepad tab behavior.
    pub fn middle_click_at(
        &mut self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    ) -> Option<NotepadHitTarget> {
        let target = self.hit_test(x, y, width, height)?;
        match target {
            NotepadHitTarget::Tab(idx) | NotepadHitTarget::TabClose(idx) => {
                self.close_tab(idx);
                Some(target)
            }
            _ => None,
        }
    }

    /// Translates a Win32 accelerator key using `ACCEL_MAINACC` and `ACCEL_GLOBALACC`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAINACC
            .iter()
            .chain(ACCEL_GLOBALACC.iter())
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    // ------------------------------------------------------------------------
    // Crisp Windows 11 RGBA32 rendering
    // ------------------------------------------------------------------------

    /// Renders either the active `comdlg32` file dialog, active modal dialog, or the full
    /// Windows 11 tabbed Notepad client area (tab bar, menu bar, wrapped/unwrapped editor,
    /// floating Find/Replace bar, and 5-part status bar) to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(fdlg) = &self.file_dialog {
            let mut buf = vec![0xF3u8; width as usize * height as usize * 4];
            fdlg.render_rgba32_themed(&mut buf, width, height, ThemeEra::Win11WinUi3);
            return buf;
        }
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32_themed(width, height, ThemeEra::Win11WinUi3);
        }

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        if w == 0 || h == 0 {
            return buf;
        }

        // Win 11 Light Mica palette
        const BG_MICA: [u8; 4] = [0xF3, 0xF3, 0xF3, 0xFF];
        const BG_MENU: [u8; 4] = [0xF9, 0xF9, 0xF9, 0xFF];
        const BG_EDITOR: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
        const BORDER_LIGHT: [u8; 4] = [0xE5, 0xE5, 0xE5, 0xFF];
        const BORDER_CARD: [u8; 4] = [0xD0, 0xD0, 0xD0, 0xFF];
        const TEXT_PRIMARY: [u8; 4] = [0x1A, 0x1A, 0x1A, 0xFF];
        const TEXT_SECONDARY: [u8; 4] = [0x5E, 0x5E, 0x5E, 0xFF];
        const ACCENT_BLUE: [u8; 4] = [0x00, 0x67, 0xC0, 0xFF];
        const SEL_FILL: [u8; 4] = [0xCC, 0xE4, 0xF7, 0xFF];
        const MATCH_FILL: [u8; 4] = [0xFF, 0xF2, 0xA8, 0xFF];
        const SCROLL_TRACK: [u8; 4] = [0xF5, 0xF5, 0xF5, 0xFF];
        const SCROLL_THUMB: [u8; 4] = [0xC2, 0xC2, 0xC2, 0xFF];

        let wi = width as i32;
        let hi = height as i32;

        // Clear full surface to white editor background
        fill_rect(&mut buf, w, h, PxRect { x: 0, y: 0, w: wi, h: hi }, BG_EDITOR);

        // 1. Win 11 Tab Bar
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: 0, w: wi, h: TAB_BAR_HEIGHT },
            BG_MICA,
        );
        let tab_layout = compute_tab_bar_layout(self.tabs.len(), wi);
        for (idx, item) in tab_layout.tabs.iter().enumerate() {
            let is_active = idx == self.active_tab;
            let tab = &self.tabs[idx];
            let tab_bg = if is_active { BG_MENU } else { BG_MICA };
            fill_rect(&mut buf, w, h, item.tab_rect, tab_bg);
            if is_active {
                draw_rect_border(&mut buf, w, h, item.tab_rect, BORDER_LIGHT);
                // Seamless bottom join into menu bar
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: item.tab_rect.x + 1,
                        y: item.tab_rect.y + item.tab_rect.h - 1,
                        w: (item.tab_rect.w - 2).max(0),
                        h: 2,
                    },
                    BG_MENU,
                );
            } else {
                // Subtle separator on right edge of inactive tab
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: item.tab_rect.x + item.tab_rect.w - 1,
                        y: item.tab_rect.y + 6,
                        w: 1,
                        h: (item.tab_rect.h - 12).max(2),
                    },
                    BORDER_LIGHT,
                );
            }

            let tab_modified = if is_active { self.modified } else { tab.modified };
            let tab_name = if is_active {
                self.filename.as_str()
            } else {
                tab.filename.as_str()
            };
            let title_x = if tab_modified {
                // Draw Win11 circular unsaved dirty dot indicator inside the tab.
                draw_filled_circle(
                    &mut buf,
                    w,
                    h,
                    item.tab_rect.x + 11,
                    item.tab_rect.y + item.tab_rect.h / 2,
                    3,
                    ACCENT_BLUE,
                );
                item.tab_rect.x + 19
            } else {
                item.tab_rect.x + 10
            };
            let title_color = if is_active { TEXT_PRIMARY } else { TEXT_SECONDARY };
            draw_text_rgba32(
                &mut buf,
                w,
                title_x,
                item.tab_rect.y + 7,
                tab_name,
                title_color,
                TextStyle::new(11.0, is_active, false, false),
                item.close_rect.x - 4,
            );

            // Tab close 'x' glyph
            draw_text_rgba32(
                &mut buf,
                w,
                item.close_rect.x + 4,
                item.close_rect.y + 2,
                "x",
                TEXT_SECONDARY,
                TextStyle::new(11.0, false, false, false),
                item.close_rect.x + item.close_rect.w,
            );
        }

        // '+' New Tab button
        draw_text_rgba32(
            &mut buf,
            w,
            tab_layout.add_rect.x + 7,
            tab_layout.add_rect.y + 3,
            "+",
            TEXT_PRIMARY,
            TextStyle::new(13.0, false, false, false),
            tab_layout.add_rect.x + tab_layout.add_rect.w,
        );

        // 2. Win 11 Menu Bar
        let menu_y = TAB_BAR_HEIGHT;
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: menu_y, w: wi, h: MENU_BAR_HEIGHT },
            BG_MENU,
        );
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: menu_y + MENU_BAR_HEIGHT - 1, w: wi, h: 1 },
            BORDER_LIGHT,
        );
        let menu_items = [
            (0usize, "File", 14, PxRect { x: 6, y: menu_y + 3, w: 46, h: MENU_BAR_HEIGHT - 6 }),
            (1usize, "Edit", 60, PxRect { x: 54, y: menu_y + 3, w: 48, h: MENU_BAR_HEIGHT - 6 }),
            (2usize, "View", 108, PxRect { x: 104, y: menu_y + 3, w: 50, h: MENU_BAR_HEIGHT - 6 }),
        ];
        for (idx, label, mx, btn_rect) in menu_items {
            let is_active = self.active_menu == Some(idx);
            let is_hovered = !is_active && self.hovered_menu == Some(idx);
            if is_active {
                fill_rect(&mut buf, w, h, btn_rect, SEL_FILL);
                draw_rect_border(&mut buf, w, h, btn_rect, BORDER_CARD);
            } else if is_hovered {
                fill_rect(&mut buf, w, h, btn_rect, [0xEA, 0xEA, 0xEA, 0xFF]);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                mx,
                menu_y + 7,
                label,
                TEXT_PRIMARY,
                TextStyle::new(12.0, false, false, false),
                wi - 8,
            );
        }

        // 3. Editor Area
        let editor_top = TAB_BAR_HEIGHT + MENU_BAR_HEIGHT;
        let status_h = if self.status_bar_visible {
            STATUS_BAR_HEIGHT
        } else {
            0
        };
        let editor_bottom = (hi - status_h).max(editor_top);
        let editor_h = (editor_bottom - editor_top).max(0);
        let hscroll_h = if !self.word_wrap && editor_h > 24 { 10 } else { 0 };
        let vscroll_w = if wi > 40 { 10 } else { 0 };
        let text_area_bottom = (editor_bottom - hscroll_h).max(editor_top);
        let text_area_right = (wi - vscroll_w).max(EDITOR_PAD_X);

        let (font_px, line_h, char_w) = editor_metrics(self.zoom_percent);
        let cols_per_line = ((text_area_right - EDITOR_PAD_X * 2).max(16) / char_w.max(1)) as usize;
        let vlines = self.compute_visual_lines(cols_per_line);
        let scroll_line = self
            .tabs
            .get(self.active_tab)
            .map(|t| t.scroll_line)
            .unwrap_or(0);
        let find_matches = if self.find_bar.open && !self.search_query.is_empty() {
            self.find_all_matches()
        } else {
            Vec::new()
        };
        let text_style = TextStyle::new(font_px, false, false, true);

        let mut draw_y = editor_top + EDITOR_PAD_Y;
        for vline in vlines.iter().skip(scroll_line) {
            if draw_y + line_h > text_area_bottom {
                break;
            }
            let slice = &self.edit_hwnd.text[vline.byte_start..vline.byte_end];

            // Draw Find match highlights on this visual line
            for &(ms, me) in &find_matches {
                if me > vline.byte_start && ms < vline.byte_end {
                    let hs = ms.max(vline.byte_start) - vline.byte_start;
                    let he = me.min(vline.byte_end) - vline.byte_start;
                    let x0 = EDITOR_PAD_X + measure_text_px(&slice[..hs], text_style);
                    let x1 = EDITOR_PAD_X + measure_text_px(&slice[..he], text_style);
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: x0,
                            y: draw_y,
                            w: (x1 - x0).max(4),
                            h: line_h,
                        },
                        MATCH_FILL,
                    );
                }
            }

            // Draw active selection highlight on this visual line
            if self.sel_start < self.sel_end
                && self.sel_end > vline.byte_start
                && self.sel_start < vline.byte_end
            {
                let ss = self.sel_start.max(vline.byte_start) - vline.byte_start;
                let se = self.sel_end.min(vline.byte_end) - vline.byte_start;
                let x0 = EDITOR_PAD_X + measure_text_px(&slice[..ss], text_style);
                let x1 = EDITOR_PAD_X + measure_text_px(&slice[..se], text_style);
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: x0,
                        y: draw_y,
                        w: (x1 - x0).max(4),
                        h: line_h,
                    },
                    SEL_FILL,
                );
            }

            if !slice.is_empty() {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    EDITOR_PAD_X,
                    draw_y,
                    slice,
                    TEXT_PRIMARY,
                    text_style,
                    text_area_right - 4,
                );
            }

            // Draw crisp 1px caret if caret falls on this visual line
            if self.sel_end >= vline.byte_start && self.sel_end <= vline.byte_end {
                let rel = self.sel_end - vline.byte_start;
                let cx = EDITOR_PAD_X + measure_text_px(&slice[..rel], text_style);
                if cx < text_area_right {
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: cx,
                            y: draw_y,
                            w: 1,
                            h: line_h.max(12),
                        },
                        TEXT_PRIMARY,
                    );
                }
            }

            draw_y += line_h;
        }

        // Scrollbars
        if vscroll_w > 0 && editor_h > 12 {
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: wi - vscroll_w,
                    y: editor_top,
                    w: vscroll_w,
                    h: editor_h - hscroll_h,
                },
                SCROLL_TRACK,
            );
            let thumb_h = ((editor_h - hscroll_h) / 3).clamp(18, (editor_h - hscroll_h).max(18));
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: wi - vscroll_w + 2,
                    y: editor_top + 4,
                    w: vscroll_w - 4,
                    h: thumb_h,
                },
                SCROLL_THUMB,
            );
        }
        if hscroll_h > 0 && wi > vscroll_w + 12 {
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: 0,
                    y: text_area_bottom,
                    w: wi - vscroll_w,
                    h: hscroll_h,
                },
                SCROLL_TRACK,
            );
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: 4,
                    y: text_area_bottom + 2,
                    w: ((wi - vscroll_w) / 3).max(24),
                    h: hscroll_h - 4,
                },
                SCROLL_THUMB,
            );
        }

        // 4. Floating Win 11 Find / Replace Overlay
        if self.find_bar.open && wi >= 200 && editor_h >= 48 {
            let fb = compute_find_bar_layout(wi, self.find_bar.replace_expanded);
            fill_rect(&mut buf, w, h, fb.panel, BG_MENU);
            draw_rect_border(&mut buf, w, h, fb.panel, BORDER_CARD);

            // Toggle Replace chevron
            let chevron = if self.find_bar.replace_expanded { "v" } else { ">" };
            draw_text_rgba32(
                &mut buf,
                w,
                fb.toggle_replace.x + 5,
                fb.toggle_replace.y + 4,
                chevron,
                TEXT_PRIMARY,
                TextStyle::new(11.0, false, false, false),
                fb.toggle_replace.x + fb.toggle_replace.w,
            );

            // Find input box
            fill_rect(&mut buf, w, h, fb.find_input, BG_EDITOR);
            draw_rect_border(&mut buf, w, h, fb.find_input, BORDER_CARD);
            if self.find_bar.active_field == FindReplaceField::Find {
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: fb.find_input.x,
                        y: fb.find_input.y + fb.find_input.h - 2,
                        w: fb.find_input.w,
                        h: 2,
                    },
                    ACCENT_BLUE,
                );
            }
            let find_label = if self.search_query.is_empty() {
                "Find"
            } else {
                self.search_query.as_str()
            };
            let find_color = if self.search_query.is_empty() {
                TEXT_SECONDARY
            } else {
                TEXT_PRIMARY
            };
            draw_text_rgba32(
                &mut buf,
                w,
                fb.find_input.x + 6,
                fb.find_input.y + 4,
                find_label,
                find_color,
                TextStyle::new(11.0, false, false, false),
                fb.find_input.x + fb.find_input.w - 4,
            );

            // Prev / Next / Case / Close buttons
            draw_text_rgba32(
                &mut buf,
                w,
                fb.btn_prev.x + 6,
                fb.btn_prev.y + 4,
                "^",
                TEXT_PRIMARY,
                TextStyle::new(11.0, false, false, false),
                fb.btn_prev.x + fb.btn_prev.w,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                fb.btn_next.x + 6,
                fb.btn_next.y + 4,
                "v",
                TEXT_PRIMARY,
                TextStyle::new(11.0, false, false, false),
                fb.btn_next.x + fb.btn_next.w,
            );
            if self.match_case {
                fill_rect(&mut buf, w, h, fb.btn_case, SEL_FILL);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                fb.btn_case.x + 4,
                fb.btn_case.y + 4,
                "Aa",
                if self.match_case { ACCENT_BLUE } else { TEXT_PRIMARY },
                TextStyle::new(10.0, self.match_case, false, false),
                fb.btn_case.x + fb.btn_case.w,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                fb.btn_close.x + 6,
                fb.btn_close.y + 4,
                "x",
                TEXT_SECONDARY,
                TextStyle::new(11.0, false, false, false),
                fb.btn_close.x + fb.btn_close.w,
            );

            if self.find_bar.replace_expanded {
                fill_rect(&mut buf, w, h, fb.replace_input, BG_EDITOR);
                draw_rect_border(&mut buf, w, h, fb.replace_input, BORDER_CARD);
                if self.find_bar.active_field == FindReplaceField::Replace {
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: fb.replace_input.x,
                            y: fb.replace_input.y + fb.replace_input.h - 2,
                            w: fb.replace_input.w,
                            h: 2,
                        },
                        ACCENT_BLUE,
                    );
                }
                let repl_label = if self.replace_text.is_empty() {
                    "Replace"
                } else {
                    self.replace_text.as_str()
                };
                let repl_color = if self.replace_text.is_empty() {
                    TEXT_SECONDARY
                } else {
                    TEXT_PRIMARY
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    fb.replace_input.x + 6,
                    fb.replace_input.y + 4,
                    repl_label,
                    repl_color,
                    TextStyle::new(11.0, false, false, false),
                    fb.replace_input.x + fb.replace_input.w - 4,
                );

                fill_rect(&mut buf, w, h, fb.btn_replace, BG_EDITOR);
                draw_rect_border(&mut buf, w, h, fb.btn_replace, BORDER_CARD);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    fb.btn_replace.x + 5,
                    fb.btn_replace.y + 4,
                    "Replace",
                    TEXT_PRIMARY,
                    TextStyle::new(10.0, false, false, false),
                    fb.btn_replace.x + fb.btn_replace.w - 2,
                );

                fill_rect(&mut buf, w, h, fb.btn_replace_all, BG_EDITOR);
                draw_rect_border(&mut buf, w, h, fb.btn_replace_all, BORDER_CARD);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    fb.btn_replace_all.x + 5,
                    fb.btn_replace_all.y + 4,
                    "All",
                    TEXT_PRIMARY,
                    TextStyle::new(10.0, false, false, false),
                    fb.btn_replace_all.x + fb.btn_replace_all.w - 2,
                );
            }
        }

        // 5. Win 11 5-Part Status Bar
        if self.status_bar_visible && hi >= STATUS_BAR_HEIGHT {
            let sy = hi - STATUS_BAR_HEIGHT;
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect { x: 0, y: sy, w: wi, h: STATUS_BAR_HEIGHT },
                BG_MICA,
            );
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect { x: 0, y: sy, w: wi, h: 1 },
                BORDER_LIGHT,
            );

            let status_style = TextStyle::new(11.0, false, false, false);
            let left_text = if self.status_parts[0].is_empty() {
                self.status_parts[1].trim().to_string()
            } else {
                format!("{}   {}", self.status_parts[1].trim(), self.status_parts[0])
            };
            draw_text_rgba32(
                &mut buf,
                w,
                12,
                sy + 6,
                &left_text,
                TEXT_SECONDARY,
                status_style,
                (wi - 220).max(96),
            );

            // Right-aligned Win 11 status parts: Zoom | Line Ending | Encoding
            let right_parts = [
                (self.status_parts[4].trim(), 90),
                (self.status_parts[3].trim(), 110),
                (self.status_parts[2].trim(), 48),
            ];
            let mut cursor_x = wi - 8;
            for (part, slot_w) in right_parts {
                let x0 = cursor_x - slot_w;
                if x0 < 110 {
                    break;
                }
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect { x: x0, y: sy + 5, w: 1, h: STATUS_BAR_HEIGHT - 10 },
                    BORDER_LIGHT,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    x0 + 8,
                    sy + 6,
                    part,
                    TEXT_SECONDARY,
                    status_style,
                    cursor_x - 4,
                );
                cursor_x = x0;
            }
        }

        // 6. Open Win 11 menu dropdown flyout (drawn last on top of editor, find bar, and status bar)
        if let Some(active_idx) = self.active_menu {
            if let Some((drop_rect, rows)) = self.compute_win11_dropdown(active_idx, wi) {
                const TEXT_DISABLED: [u8; 4] = [0x9A, 0x9A, 0x9A, 0xFF];
                fill_rect(&mut buf, w, h, drop_rect, BG_MENU);
                draw_rect_border(&mut buf, w, h, drop_rect, BORDER_CARD);
                let item_style = TextStyle::new(11.0, false, false, false);
                for (idx, row) in rows.iter().enumerate() {
                    if row.is_separator {
                        fill_rect(
                            &mut buf,
                            w,
                            h,
                            PxRect {
                                x: row.rect.x + 6,
                                y: row.rect.y + row.rect.h / 2,
                                w: (row.rect.w - 12).max(1),
                                h: 1,
                            },
                            BORDER_LIGHT,
                        );
                        continue;
                    }
                    let is_hovered = row.enabled && self.hovered_dropdown_item == Some(idx);
                    if is_hovered {
                        fill_rect(&mut buf, w, h, row.rect, SEL_FILL);
                    }
                    let fg = if !row.enabled { TEXT_DISABLED } else { TEXT_PRIMARY };
                    if row.checked {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            row.rect.x + 6,
                            row.rect.y + 6,
                            "*",
                            ACCENT_BLUE,
                            item_style,
                            row.rect.x + 18,
                        );
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        row.rect.x + 22,
                        row.rect.y + 6,
                        row.label,
                        fg,
                        item_style,
                        row.rect.x + row.rect.w - 8,
                    );
                    if !row.shortcut.is_empty() {
                        let sc_w = measure_text_px(row.shortcut, item_style);
                        let sc_x = (row.rect.x + row.rect.w - sc_w - 8).max(row.rect.x + 30);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            sc_x,
                            row.rect.y + 6,
                            row.shortcut,
                            if row.enabled { TEXT_SECONDARY } else { TEXT_DISABLED },
                            item_style,
                            row.rect.x + row.rect.w - 4,
                        );
                    }
                }
            }
        }

        buf
    }
}

// ----------------------------------------------------------------------------
// Layout and rendering helpers
// ----------------------------------------------------------------------------

struct Win11DropdownRow {
    id: u32,
    label: &'static str,
    shortcut: &'static str,
    rect: PxRect,
    enabled: bool,
    checked: bool,
    is_separator: bool,
}

struct TabItemLayout {
    tab_rect: PxRect,
    close_rect: PxRect,
}

struct TabBarLayout {
    tabs: Vec<TabItemLayout>,
    add_rect: PxRect,
}

fn compute_tab_bar_layout(tab_count: usize, width: i32) -> TabBarLayout {
    let add_w = 26;
    let pad_left = 8;
    let avail = (width - pad_left - add_w - 16).max(60);
    let count = tab_count.max(1) as i32;
    let tab_w = (avail / count).clamp(72, 190);
    let mut tabs = Vec::with_capacity(tab_count);
    let mut x = pad_left;
    for _ in 0..tab_count {
        let tab_rect = PxRect {
            x,
            y: 4,
            w: tab_w,
            h: TAB_BAR_HEIGHT - 4,
        };
        let close_rect = PxRect {
            x: x + tab_w - 22,
            y: 9,
            w: 16,
            h: 18,
        };
        tabs.push(TabItemLayout {
            tab_rect,
            close_rect,
        });
        x += tab_w + 2;
    }
    let add_rect = PxRect {
        x: x + 2,
        y: 6,
        w: add_w,
        h: 22,
    };
    TabBarLayout { tabs, add_rect }
}

struct FindBarLayout {
    panel: PxRect,
    toggle_replace: PxRect,
    find_input: PxRect,
    btn_prev: PxRect,
    btn_next: PxRect,
    btn_case: PxRect,
    btn_close: PxRect,
    replace_input: PxRect,
    btn_replace: PxRect,
    btn_replace_all: PxRect,
}

fn compute_find_bar_layout(width: i32, replace_expanded: bool) -> FindBarLayout {
    let panel_w = 340.min((width - 24).max(200));
    let panel_h = if replace_expanded { 74 } else { 40 };
    let px = (width - panel_w - 16).max(8);
    let py = TAB_BAR_HEIGHT + MENU_BAR_HEIGHT + 6;
    let toggle_replace = PxRect {
        x: px + 6,
        y: py + 8,
        w: 20,
        h: 24,
    };
    let input_w = (panel_w - 134).max(70);
    let find_input = PxRect {
        x: px + 30,
        y: py + 8,
        w: input_w,
        h: 24,
    };
    let bx = find_input.x + find_input.w + 4;
    let btn_prev = PxRect { x: bx, y: py + 8, w: 22, h: 24 };
    let btn_next = PxRect { x: bx + 24, y: py + 8, w: 22, h: 24 };
    let btn_case = PxRect { x: bx + 48, y: py + 8, w: 24, h: 24 };
    let btn_close = PxRect { x: bx + 74, y: py + 8, w: 22, h: 24 };
    let replace_input = PxRect {
        x: px + 30,
        y: py + 40,
        w: input_w,
        h: 24,
    };
    let btn_replace = PxRect {
        x: bx,
        y: py + 40,
        w: 56,
        h: 24,
    };
    let btn_replace_all = PxRect {
        x: bx + 60,
        y: py + 40,
        w: 36,
        h: 24,
    };
    FindBarLayout {
        panel: PxRect {
            x: px,
            y: py,
            w: panel_w,
            h: panel_h,
        },
        toggle_replace,
        find_input,
        btn_prev,
        btn_next,
        btn_case,
        btn_close,
        replace_input,
        btn_replace,
        btn_replace_all,
    }
}

fn editor_metrics(zoom_percent: u32) -> (f32, i32, i32) {
    let font_px = (12.0 * (zoom_percent as f32 / 100.0)).clamp(8.0, 36.0);
    let line_h = (font_px * 1.45).round() as i32;
    let char_w = (font_px * 0.6).round().max(5.0) as i32;
    (font_px, line_h.max(12), char_w)
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn draw_rect_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, rgba);
    fill_rect(
        buf,
        w,
        h,
        PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 },
        rgba,
    );
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, rgba);
    fill_rect(
        buf,
        w,
        h,
        PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h },
        rgba,
    );
}

fn draw_filled_circle(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    radius: i32,
    rgba: [u8; 4],
) {
    let r2 = radius * radius;
    for dy in -radius..=radius {
        let py = cy + dy;
        if py < 0 || py >= h as i32 {
            continue;
        }
        for dx in -radius..=radius {
            if dx * dx + dy * dy <= r2 {
                let px = cx + dx;
                if px >= 0 && px < w as i32 {
                    let idx = (py as usize * w + px as usize) * 4;
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }
    }
}

fn wrap_logical_line(
    text: &str,
    logical_line: usize,
    line_start: usize,
    line_end: usize,
    max_cols: usize,
    out: &mut Vec<VisualLine>,
) {
    let mut seg_start = line_start;
    while seg_start < line_end {
        let rem = &text[seg_start..line_end];
        let mut chars = 0usize;
        let mut last_break_end = None;
        let mut hard_end = line_end;

        for (rel_idx, ch) in rem.char_indices() {
            let next_rel = rel_idx + ch.len_utf8();
            chars += 1;
            if ch == ' ' || ch == '\t' {
                last_break_end = Some(seg_start + next_rel);
            }
            if chars == max_cols {
                hard_end = seg_start + next_rel;
                break;
            }
        }

        if chars < max_cols || hard_end >= line_end {
            out.push(VisualLine {
                logical_line,
                byte_start: seg_start,
                byte_end: line_end,
            });
            break;
        }

        let cut = last_break_end
            .filter(|&b| b > seg_start && b <= hard_end)
            .unwrap_or(hard_end);
        out.push(VisualLine {
            logical_line,
            byte_start: seg_start,
            byte_end: cut,
        });
        seg_start = cut;
    }
}

fn normalize_vfs_key(path: &str) -> String {
    normalize_win_path(path).to_ascii_lowercase()
}

fn snap_to_char_boundary(s: &str, idx: usize) -> usize {
    let mut i = idx.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn prev_char_boundary(s: &str, idx: usize) -> usize {
    let cur = snap_to_char_boundary(s, idx);
    if cur == 0 {
        return 0;
    }
    let mut i = cur - 1;
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn next_char_boundary(s: &str, idx: usize) -> usize {
    let cur = snap_to_char_boundary(s, idx);
    if cur >= s.len() {
        return s.len();
    }
    let mut i = cur + 1;
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

fn line_col_to_byte_offset(text: &str, target_line: usize, target_col: usize) -> usize {
    let mut line = 1usize;
    let mut col = 1usize;
    let mut iter = text.char_indices().peekable();
    while let Some((idx, ch)) = iter.next() {
        if line == target_line && col == target_col {
            return idx;
        }
        if ch == '\r' {
            if line == target_line {
                return idx;
            }
            if iter.peek().map(|&(_, c)| c) == Some('\n') {
                iter.next();
            }
            line += 1;
            col = 1;
        } else if ch == '\n' {
            if line == target_line {
                return idx;
            }
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
    }
    text.len()
}

fn find_in_slice(haystack: &str, needle: &str, match_case: bool) -> Option<usize> {
    if match_case {
        haystack.find(needle)
    } else {
        haystack
            .to_ascii_lowercase()
            .find(&needle.to_ascii_lowercase())
    }
}

fn rfind_in_slice(haystack: &str, needle: &str, match_case: bool) -> Option<usize> {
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
    use crate::recomp::gaps::comdlg32_file_open_save::{WM_COMMAND, IDOK as COMDLG_IDOK};

    #[test]
    fn pe_metadata_and_resources_match_win11_notepad() {
        assert_eq!(PE_FILE_NAME, "notepad.exe");
        assert_eq!(PE_FILE_VERSION, "10.0.22621.1");
        assert_eq!(PE_IMAGE_BYTES, 310_784);
        assert_eq!(PE_ENTRY_RVA, 0x26D50);
        assert_eq!(PE_IMPORT_DLL_COUNT, 49);

        assert_eq!(ALL_DIALOGS.len(), 4);
        assert_eq!(DLG_PRINT_ABORT.controls.len(), 4);
        assert_eq!(DLG_PAGE_SETUP.controls.len(), 25);
        assert_eq!(DLG_GOTO.controls.len(), 4);
        assert_eq!(DLG_ENCODING.controls.len(), 2);

        assert_eq!(MENU_MAIN.len(), 5);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[0].children.len(), 10);
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[1].children.len(), 16);
        assert_eq!(MENU_MAIN[2].text, "F&ormat");
        assert_eq!(MENU_MAIN[2].children.len(), 2);
        assert_eq!(MENU_MAIN[3].text, "&View");
        assert_eq!(MENU_MAIN[3].children.len(), 2);
        assert_eq!(MENU_MAIN[3].children[0].children.len(), 3);
        assert_eq!(MENU_MAIN[4].text, "&Help");
        assert_eq!(MENU_MAIN[4].children.len(), 4);

        assert_eq!(ACCEL_MAINACC.len(), 21);
        assert_eq!(ACCEL_GLOBALACC.len(), 6);
        assert_eq!(ACCEL_SLIPUPACC.len(), 24);
        assert_eq!(load_string(4), Some("Untitled"));
        assert_eq!(load_string(46), Some("UTF-8 with BOM"));
        assert_eq!(load_string(47), Some("Windows (CRLF)"));
    }

    #[test]
    fn dialogs_instantiate_in_exact_dlgtemplate_order() {
        let mut np = Win11NotepadRecomp::default();
        assert_eq!(np.edit_hwnd.control_id, ID_EDIT);
        assert_eq!(np.statusbar_hwnd.control_id, ID_STATUSBAR);
        assert!(np.status_bar_visible);

        for spec in ALL_DIALOGS {
            let tree = np.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.children.len(), spec.controls.len());
            assert_eq!(tree.base_units, DialogBaseUnits::SEGOE_UI_9);
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn win11_zoom_eol_modified_star_and_status_bar() {
        let mut np = Win11NotepadRecomp::default();
        np.open_document("readme.md", "alpha\nbeta\ngamma");
        assert_eq!(np.title, "readme.md - Notepad");
        assert_eq!(np.line_ending, LineEnding::Lf);
        assert_eq!(np.encoding, TextEncoding::Utf8);
        assert_eq!(np.status_parts[3], " Unix (LF)");
        assert_eq!(np.status_parts[4], " UTF-8");

        // Status bar stays visible when Word Wrap is enabled in Win11.
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        assert!(np.statusbar_hwnd.visible);

        // Zoom In, Zoom Out, Restore Default Zoom (10%..500% in 10% steps).
        assert!(np.wm_command(IDM_ZOOM_IN));
        assert_eq!(np.zoom_percent, 110);
        assert_eq!(np.status_parts[2], " 110%");
        for _ in 0..50 {
            np.wm_command(IDM_ZOOM_IN);
        }
        assert_eq!(np.zoom_percent, ZOOM_MAX_PERCENT);
        assert!(np.wm_command(IDM_ZOOM_RESTORE));
        assert_eq!(np.zoom_percent, ZOOM_DEFAULT_PERCENT);
        for _ in 0..20 {
            np.wm_command(IDM_ZOOM_OUT);
        }
        assert_eq!(np.zoom_percent, ZOOM_MIN_PERCENT);

        // Modified title indicator '*' prefix.
        np.insert_text("# ");
        assert!(np.modified);
        assert_eq!(np.title, "*readme.md - Notepad");
        assert!(np.wm_command(IDM_SAVE));
        assert!(!np.modified);
        assert_eq!(np.title, "readme.md - Notepad");
    }

    #[test]
    fn win11_find_wrap_bing_feedback_goto_and_accelerators() {
        let mut np = Win11NotepadRecomp::default();
        np.open_document("notes.txt", "one\r\ntwo\r\nthree\r\ntwo");
        assert_eq!(np.line_ending, LineEnding::Crlf);

        // Find Next and Find Previous with wrap-around.
        np.search_query = "two".to_string();
        assert!(np.wm_command(IDM_FINDNEXT));
        assert_eq!(np.sel_start, 5);
        assert!(np.wm_command(IDM_FINDNEXT));
        assert_eq!(np.sel_start, 17);
        assert!(np.wm_command(IDM_FINDNEXT));
        assert_eq!(np.sel_start, 5);
        assert!(np.wm_command(IDM_FINDPREV));
        assert_eq!(np.sel_start, 17);

        // Search with Bing, Help, Send Feedback, New Window.
        assert!(np.wm_command(IDM_SEARCH_WITH_BING));
        assert_eq!(
            np.last_launched_uri.as_deref(),
            Some("https://go.microsoft.com/fwlink/p/?linkid=838060&q=two")
        );
        assert!(np.wm_command(IDM_HELP_TOPICS));
        assert_eq!(np.last_launched_uri.as_deref(), Some(HELP_URI));
        assert!(np.wm_command(IDM_SEND_FEEDBACK));
        assert_eq!(np.last_launched_uri.as_deref(), Some(FEEDBACK_URI));
        assert!(np.wm_command(IDM_NEW_WINDOW));
        assert_eq!(np.new_window_requests, 1);

        // Go To Line dialog.
        assert!(np.wm_command(IDM_GOTO));
        np.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GOTO_LINE_EDIT, "3");
        assert_eq!(np.confirm_goto_dialog(), Ok(3));
        assert_eq!(np.caret_line_col(), (3, 1));

        // Accelerators across MainAcc and GlobalAcc.
        assert_eq!(
            np.translate_accelerator(0x0D, 0x004E),
            Some(IDM_NEW_WINDOW as u16)
        );
        assert_eq!(
            np.translate_accelerator(0x05, 0x0072),
            Some(IDM_FINDPREV as u16)
        );
        assert_eq!(
            np.translate_accelerator(0x09, 0x0045),
            Some(IDM_SEARCH_WITH_BING as u16)
        );
        assert_eq!(
            np.translate_accelerator(0x09, 0x00BB),
            Some(IDM_ZOOM_IN as u16)
        );
        assert_eq!(
            np.translate_accelerator(0x09, 0x00BD),
            Some(IDM_ZOOM_OUT as u16)
        );
        assert_eq!(
            np.translate_accelerator(0x09, 0x0030),
            Some(IDM_ZOOM_RESTORE as u16)
        );

        // Render smoke test.
        let px = np.render_rgba32(160, 120);
        assert_eq!(px.len(), 160 * 120 * 4);
    }

    #[test]
    fn win11_tabs_new_switch_close_and_click_hit_testing() {
        let mut np = Win11NotepadRecomp::default();
        assert_eq!(np.tab_count(), 1);
        assert_eq!(np.active_tab_index(), 0);

        np.open_document("first.txt", "Tab one body");
        np.insert_text("!");
        assert!(np.modified);

        // Create second tab via '+' button click in tab bar.
        let layout = compute_tab_bar_layout(np.tab_count(), 640);
        let hit = np.click_at(
            layout.add_rect.x + 4,
            layout.add_rect.y + 4,
            640,
            400,
        );
        assert_eq!(hit, Some(NotepadHitTarget::NewTabButton));
        assert_eq!(np.tab_count(), 2);
        assert_eq!(np.active_tab_index(), 1);
        assert_eq!(np.filename, "Untitled");
        assert_eq!(np.text(), "");

        np.insert_text("Tab two text");
        assert_eq!(np.text(), "Tab two text");

        // Switch back to tab 0 via tab bar click and verify state is preserved.
        let layout2 = compute_tab_bar_layout(np.tab_count(), 640);
        let hit0 = np.click_at(
            layout2.tabs[0].tab_rect.x + 12,
            layout2.tabs[0].tab_rect.y + 10,
            640,
            400,
        );
        assert_eq!(hit0, Some(NotepadHitTarget::Tab(0)));
        assert_eq!(np.active_tab_index(), 0);
        assert_eq!(np.filename, "first.txt");
        assert_eq!(np.text(), "!Tab one body");
        assert!(np.modified);

        // Cycle tabs with Ctrl+Tab and close tab 1 via its 'x' close button.
        assert!(np.wm_command(IDM_NEXT_TAB));
        assert_eq!(np.active_tab_index(), 1);
        let hit_close = np.click_at(
            layout2.tabs[1].close_rect.x + 4,
            layout2.tabs[1].close_rect.y + 4,
            640,
            400,
        );
        assert_eq!(hit_close, Some(NotepadHitTarget::TabClose(1)));
        assert_eq!(np.tab_count(), 1);
        assert_eq!(np.active_tab_index(), 0);
        assert_eq!(np.filename, "first.txt");
        assert!(!np.exit_requested);

        // Closing the last tab resets to a clean Untitled tab and flags exit_requested.
        assert!(np.wm_command(IDM_CLOSE_TAB));
        assert_eq!(np.tab_count(), 1);
        assert_eq!(np.filename, "Untitled");
        assert_eq!(np.text(), "");
        assert!(np.exit_requested);
    }

    #[test]
    fn win11_find_replace_bar_replace_all_and_undo() {
        let mut np = Win11NotepadRecomp::default();
        np.open_document("script.txt", "Foo bar foo BAZ foo");

        // Open Replace bar via Ctrl+H command.
        assert!(np.wm_command(IDM_REPLACE));
        assert!(np.find_bar.open);
        assert!(np.find_bar.replace_expanded);

        // Case-insensitive search finds all 3 occurrences.
        np.set_search_query("foo");
        assert_eq!(np.find_bar.match_count, 3);
        assert!(np.find_next());
        assert_eq!((np.sel_start, np.sel_end), (0, 3));
        assert_eq!(np.find_bar.current_match_index, Some(1));

        // Toggle Match Case: only 2 lowercase "foo" matches remain.
        np.toggle_match_case();
        assert!(np.match_case);
        assert_eq!(np.find_bar.match_count, 2);
        assert!(np.find_next());
        assert_eq!((np.sel_start, np.sel_end), (8, 11));

        // Replace All replaces both lowercase occurrences in one undo step.
        np.set_replace_text("qux");
        assert_eq!(np.replace_all(), 2);
        assert_eq!(np.text(), "Foo bar qux BAZ qux");
        assert!(np.modified);

        // Undo restores the document in one step, Redo re-applies it.
        assert!(np.undo());
        assert_eq!(np.text(), "Foo bar foo BAZ foo");
        assert!(np.redo());
        assert_eq!(np.text(), "Foo bar qux BAZ qux");

        // Not-found updates status bar part 0 and last_not_found.
        np.set_search_query("missing_token");
        assert!(!np.find_next());
        assert!(np.find_bar.last_not_found);
        assert_eq!(np.status_parts[0], "Cannot find \"missing_token\"");

        // Clicking close button on Find bar closes it.
        let fb = compute_find_bar_layout(640, true);
        let hit = np.click_at(fb.btn_close.x + 4, fb.btn_close.y + 4, 640, 400);
        assert_eq!(hit, Some(NotepadHitTarget::FindClose));
        assert!(!np.find_bar.open);
    }

    #[test]
    fn win11_goto_line_and_word_wrap_visual_lines() {
        let mut np = Win11NotepadRecomp::default();
        np.open_document(
            "wrap.txt",
            "The quick brown fox jumps over the lazy dog\r\nSecond line\r\nThird line",
        );
        assert_eq!(np.total_lines(), 3);

        // Direct Go To Line and out-of-range error handling.
        assert_eq!(np.goto_line(2), Ok(2));
        assert_eq!(np.caret_line_col(), (2, 1));
        assert_eq!(np.status_parts[1], "  Ln 2, Col 1");
        assert!(np.goto_line(0).is_err());
        assert!(np.goto_line(4).is_err());

        // Word Wrap off: 3 logical lines -> 3 visual lines.
        let unwrapped = np.compute_visual_lines(16);
        assert_eq!(unwrapped.len(), 3);

        // Word Wrap on: first line wraps cleanly at word boundaries.
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        assert!(np.statusbar_hwnd.visible);
        let wrapped = np.compute_visual_lines(16);
        assert!(wrapped.len() > 3);
        assert_eq!(wrapped[0].logical_line, 1);
        assert_eq!(wrapped[1].logical_line, 1);

        // Render frames with word wrap on vs off visibly differ.
        let frame_wrapped = np.render_rgba32(360, 220);
        assert!(np.wm_command(IDM_WORDWRAP));
        let frame_unwrapped = np.render_rgba32(360, 220);
        assert_ne!(frame_wrapped, frame_unwrapped);
    }

    #[test]
    fn win11_keyboard_navigation_and_ln_col_status_bar() {
        let mut np = Win11NotepadRecomp::default();
        for ch in "Hello".chars() {
            assert!(np.handle_char(ch));
        }
        assert!(np.handle_key_down(0x0D, false, false)); // Enter (CRLF)
        for ch in "World".chars() {
            assert!(np.handle_char(ch));
        }
        assert_eq!(np.text(), "Hello\r\nWorld");
        assert_eq!(np.caret_line_col(), (2, 6));
        assert_eq!(np.status_parts[1], "  Ln 2, Col 6");

        // Up arrow moves to Ln 1, Col 6; Home moves to Ln 1, Col 1.
        assert!(np.handle_key_down(0x26, false, false));
        assert_eq!(np.caret_line_col(), (1, 6));
        assert!(np.handle_key_down(0x24, false, false));
        assert_eq!(np.caret_line_col(), (1, 1));
        assert_eq!(np.status_parts[1], "  Ln 1, Col 1");

        // Backspace after moving right deletes 'H'.
        assert!(np.handle_key_down(0x27, false, false));
        assert!(np.handle_key_down(0x08, false, false));
        assert_eq!(np.text(), "ello\r\nWorld");
        assert_eq!(np.caret_line_col(), (1, 1));
    }

    #[test]
    fn win11_comdlg32_open_and_save_hooks_roundtrip() {
        let mut np = Win11NotepadRecomp::default();
        let utf16_sample = TextEncoding::Utf16Le.encode_bytes("Line A\r\nLine B");
        np.register_vfs_file(
            "C:\\Documents and Settings\\User\\My Documents\\utf16_note.txt",
            utf16_sample,
        );

        // Open via synchronous comdlg32!GetOpenFileNameW hook.
        let opened = np
            .run_comdlg_open(|dlg, vfs| {
                dlg.set_file_name_text("utf16_note.txt");
                dlg.dlg_proc(WM_COMMAND, COMDLG_IDOK as usize, 0, vfs);
            })
            .expect("open succeeds");
        assert_eq!(
            opened.as_deref(),
            Some("C:\\Documents and Settings\\User\\My Documents\\utf16_note.txt")
        );
        assert_eq!(np.filename, "utf16_note.txt");
        assert_eq!(np.encoding, TextEncoding::Utf16Le);
        assert_eq!(np.text(), "Line A\r\nLine B");
        assert_eq!(np.status_parts[4], " UTF-16 LE");
        assert!(!np.modified);

        // Edit and save to a new path via comdlg32!GetSaveFileNameW hook.
        np.insert_text("Header\r\n");
        assert!(np.modified);
        let saved = np
            .run_comdlg_save_as(|dlg, vfs| {
                dlg.set_file_name_text("saved_copy.txt");
                dlg.dlg_proc(WM_COMMAND, COMDLG_IDOK as usize, 0, vfs);
            })
            .expect("save succeeds");
        let saved_path = saved.expect("path returned");
        assert!(saved_path.ends_with("saved_copy.txt"));
        assert!(!np.modified);
        assert_eq!(np.filename, "saved_copy.txt");
        let stored = np.read_vfs_file(&saved_path).expect("written to VFS");
        let (enc, decoded) = TextEncoding::decode_bytes(stored);
        assert_eq!(enc, TextEncoding::Utf16Le);
        assert_eq!(decoded, "Header\r\nLine A\r\nLine B");

        // Interactive comdlg32 open hook via IDM_OPEN renders and completes cleanly.
        assert!(np.wm_command(IDM_OPEN));
        assert!(np.active_file_dialog().is_some());
        let dlg_frame = np.render_rgba32(480, 320);
        assert_eq!(dlg_frame.len(), 480 * 320 * 4);
        {
            let mut vfs = np.comdlg.vfs.clone();
            let dlg = np.active_file_dialog_mut().unwrap();
            dlg.set_file_name_text("readme.txt");
            dlg.dlg_proc(WM_COMMAND, COMDLG_IDOK as usize, 0, &mut vfs);
            np.comdlg.vfs = vfs;
        }
        let completed = np.complete_comdlg_dialog().expect("complete dialog");
        assert!(completed.unwrap().ends_with("readme.txt"));
        assert_eq!(np.tab_count(), 2);
        assert_eq!(np.filename, "readme.txt");
        assert!(np.text().contains("Windows 11 Notepad"));
    }

    #[test]
    fn win11_rgba32_rendering_draws_tabs_editor_find_bar_and_status_bar() {
        let mut np = Win11NotepadRecomp::default();
        np.open_document("demo.txt", "Alpha Beta\r\nGamma Beta");
        np.new_tab();
        np.switch_tab(0);
        np.open_replace_bar();
        np.set_search_query("Beta");
        np.find_next();

        let frame = np.render_rgba32(640, 360);
        assert_eq!(frame.len(), 640 * 360 * 4);
        // Verify non-uniform crisp UI rendering (multiple distinct colors across chrome & text).
        let unique_pixels: std::collections::BTreeSet<[u8; 4]> = frame
            .chunks_exact(4)
            .map(|c| [c[0], c[1], c[2], c[3]])
            .collect();
        assert!(unique_pixels.len() > 8);
    }

    #[test]
    fn win11_multitab_middle_click_dirty_dot_f5_shortcuts_wordwrap_and_frame_diffs() {
        let mut np = Win11NotepadRecomp::default();
        assert_eq!(np.tab_count(), 1);
        assert_eq!(np.status_parts[1].trim(), "Ln 1, Col 1");
        assert_eq!(np.status_parts[3].trim(), "Windows (CRLF)");
        assert_eq!(np.status_parts[4].trim(), "UTF-8");

        let clean_frame = np.render_rgba32(640, 360);

        // Type text and verify unsaved dirty dot indicator renders in tab 0.
        assert!(np.handle_char('H'));
        assert!(np.handle_char('i'));
        assert!(np.modified);
        let dirty_frame = np.render_rgba32(640, 360);
        assert_ne!(clean_frame, dirty_frame, "typing + dirty dot must update RGBA32 frame");

        // Verify the Win11 accent blue dirty dot pixel is drawn in the tab bar strip.
        let tab_layout = compute_tab_bar_layout(np.tab_count(), 640);
        let dot_x = (tab_layout.tabs[0].tab_rect.x + 11) as usize;
        let dot_y = (tab_layout.tabs[0].tab_rect.y + tab_layout.tabs[0].tab_rect.h / 2) as usize;
        let dot_idx = (dot_y * 640 + dot_x) * 4;
        assert_eq!(
            &dirty_frame[dot_idx..dot_idx + 4],
            &[0x00, 0x67, 0xC0, 0xFF],
            "dirty tab must display Win11 accent-blue unsaved dot indicator"
        );

        // Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+Z roundtrip.
        assert!(np.handle_key_down(0x41, true, false)); // Ctrl+A
        assert!(np.handle_key_down(0x43, true, false)); // Ctrl+C
        assert_eq!(np.clipboard, "Hi");
        assert!(np.handle_key_down(0x58, true, false)); // Ctrl+X
        assert_eq!(np.text(), "");
        assert!(np.handle_key_down(0x56, true, false)); // Ctrl+V
        assert_eq!(np.text(), "Hi");
        assert!(np.handle_key_down(0x5A, true, false)); // Ctrl+Z
        assert_eq!(np.text(), "");
        assert!(np.handle_key_down(0x56, true, false)); // Ctrl+V back
        assert_eq!(np.text(), "Hi");

        // F5 inserts Time/Date and updates status bar Ln/Col.
        assert!(np.handle_key_down(0x74, false, false)); // F5
        assert!(np.text().starts_with("Hi"));
        assert!(np.text().len() > 2, "F5 must insert time/date stamp");
        let after_f5_frame = np.render_rgba32(640, 360);
        assert_ne!(dirty_frame, after_f5_frame, "F5 timestamp must update RGBA32 frame");

        // Word Wrap toggle changes layout and rendered frame on a long line.
        np.open_document("wrap.txt", "0123456789 ".repeat(14));
        let unwrapped_frame = np.render_rgba32(480, 240);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        let wrapped_frame = np.render_rgba32(480, 240);
        assert_ne!(unwrapped_frame, wrapped_frame, "Word Wrap toggle must change rendered frame");

        // Multi-tab '+' click, 'x' close click, and middle-click close.
        let layout1 = compute_tab_bar_layout(np.tab_count(), 640);
        let add_click = np.click_at(
            layout1.add_rect.x + 6,
            layout1.add_rect.y + 6,
            640,
            360,
        );
        assert_eq!(add_click, Some(NotepadHitTarget::NewTabButton));
        assert_eq!(np.tab_count(), 2);

        let layout2 = compute_tab_bar_layout(np.tab_count(), 640);
        let add_click2 = np.click_at(
            layout2.add_rect.x + 6,
            layout2.add_rect.y + 6,
            640,
            360,
        );
        assert_eq!(add_click2, Some(NotepadHitTarget::NewTabButton));
        assert_eq!(np.tab_count(), 3);

        // Middle-click tab 1 closes it.
        let layout3 = compute_tab_bar_layout(np.tab_count(), 640);
        let mid = np.middle_click_at(
            layout3.tabs[1].tab_rect.x + 20,
            layout3.tabs[1].tab_rect.y + 10,
            640,
            360,
        );
        assert_eq!(mid, Some(NotepadHitTarget::Tab(1)));
        assert_eq!(np.tab_count(), 2);

        // Click 'x' close button on tab 1 closes it back to 1 tab.
        let layout4 = compute_tab_bar_layout(np.tab_count(), 640);
        let close_click = np.click_at(
            layout4.tabs[1].close_rect.x + 4,
            layout4.tabs[1].close_rect.y + 4,
            640,
            360,
        );
        assert_eq!(close_click, Some(NotepadHitTarget::TabClose(1)));
        assert_eq!(np.tab_count(), 1);
    }

    #[test]
    fn win11_parity_menu_hover_dropdown_click_and_shift_selection() {
        let mut np = Win11NotepadRecomp::default();
        np.open_document("notes.txt", "hello world\r\nsecond line");
        let base_fb = np.render_rgba32(640, 360);

        // Hover over View menu button highlights it in RGBA32.
        let menu_y = TAB_BAR_HEIGHT + MENU_BAR_HEIGHT / 2;
        assert!(np.hover_at(120, menu_y, 640, 360));
        assert_eq!(np.hovered_menu, Some(2));
        let hover_fb = np.render_rgba32(640, 360);
        assert_ne!(base_fb, hover_fb, "Win11 menu bar hover must update RGBA32 frame");

        // Click View menu opens dropdown flyout and draws overlay.
        assert_eq!(np.click_at(120, menu_y, 640, 360), Some(NotepadHitTarget::MenuView));
        assert_eq!(np.active_menu, Some(2));
        let drop_fb = np.render_rgba32(640, 360);
        assert_ne!(hover_fb, drop_fb, "Win11 open dropdown must update RGBA32 frame");

        // Hover and click "Word wrap" in the View dropdown.
        let (_, rows) = np.compute_win11_dropdown(2, 640).expect("View dropdown");
        let ww_row = rows.iter().find(|r| r.id == IDM_WORDWRAP).expect("Word wrap row");
        assert!(np.hover_at(ww_row.rect.x + 12, ww_row.rect.y + 8, 640, 360));
        assert!(np.hovered_dropdown_item.is_some());
        let drop_hover_fb = np.render_rgba32(640, 360);
        assert_ne!(drop_fb, drop_hover_fb, "Win11 dropdown item hover must update RGBA32 frame");

        assert_eq!(
            np.click_at(ww_row.rect.x + 12, ww_row.rect.y + 8, 640, 360),
            Some(NotepadHitTarget::MenuDropdownItem(IDM_WORDWRAP))
        );
        assert!(np.word_wrap);
        assert_eq!(np.active_menu, None);

        // Shift+End selects "hello world", Ctrl+C/Ctrl+X/Ctrl+Z roundtrips cleanly.
        np.set_selection(0, 0);
        assert!(np.handle_key_down(0x23, false, true)); // Shift+End
        assert_eq!(&np.text()[np.sel_start..np.sel_end], "hello world");
        assert!(np.handle_key_down(0x43, true, false)); // Ctrl+C
        assert_eq!(np.clipboard, "hello world");
        assert!(np.handle_key_down(0x58, true, false)); // Ctrl+X
        assert_eq!(np.text(), "\r\nsecond line");
        assert!(np.handle_key_down(0x5A, true, false)); // Ctrl+Z
        assert_eq!(np.text(), "hello world\r\nsecond line");
    }
}
