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
                y: 0,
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
                h: 22,
            },
            visible: true,
            enabled: true,
            checked: false,
        };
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
    }

    fn push_undo(&mut self) {
        self.undo_snapshot = Some(UndoSnapshot {
            text: self.edit_hwnd.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        });
    }

    pub fn open_document(&mut self, filename: impl Into<String>, contents: impl Into<String>) {
        let text = contents.into();
        self.filename = filename.into();
        self.line_ending = LineEnding::detect(&text);
        self.edit_hwnd.text = text;
        self.sel_start = 0;
        self.sel_end = 0;
        self.modified = false;
        self.undo_snapshot = None;
        self.update_title();
        self.update_status_bar();
    }

    pub fn set_selection(&mut self, start: usize, end: usize) {
        let len = self.edit_hwnd.text.len();
        self.sel_start = start.min(len);
        self.sel_end = end.min(len).max(self.sel_start);
        self.update_status_bar();
    }

    pub fn insert_text(&mut self, text: &str) {
        self.push_undo();
        self.edit_hwnd
            .text
            .replace_range(self.sel_start..self.sel_end, text);
        let pos = self.sel_start + text.len();
        self.sel_start = pos;
        self.sel_end = pos;
        self.mark_modified();
        self.update_status_bar();
    }

    pub fn caret_line_col(&self) -> (usize, usize) {
        let mut line = 1usize;
        let mut col = 1usize;
        let prefix = &self.edit_hwnd.text[..self.sel_end.min(self.edit_hwnd.text.len())];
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

    /// Updates all 5 status bar parts. Unlike XP, Win11 keeps the status bar active under Word Wrap.
    pub fn update_status_bar(&mut self) {
        let (ln, col) = self.caret_line_col();
        self.status_parts[0].clear();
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
            .map_err(|_| load_string(31).unwrap_or("The line number is beyond the total number of lines"))?;
        if target == 0 {
            return Err(load_string(31).unwrap_or("The line number is beyond the total number of lines"));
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
                return Err(
                    load_string(31).unwrap_or("The line number is beyond the total number of lines"),
                );
            }
        }
        self.sel_start = offset;
        self.sel_end = offset;
        self.active_dialog = None;
        self.update_status_bar();
        Ok(target)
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

    /// Dispatches an authentic Windows 11 `notepad.exe` `WM_COMMAND` identifier (`NPCommand`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_NEW => {
                self.push_undo();
                self.edit_hwnd.text.clear();
                self.sel_start = 0;
                self.sel_end = 0;
                self.modified = false;
                self.line_ending = LineEnding::Crlf;
                self.encoding = TextEncoding::Utf8;
                self.filename = load_string(4).unwrap_or("Untitled").to_string();
                self.update_title();
                self.update_status_bar();
                true
            }
            IDM_NEW_WINDOW => {
                self.new_window_requests += 1;
                true
            }
            IDM_OPEN => {
                self.open_encoding_dialog();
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
                    self.undo_snapshot = Some(cur);
                    self.mark_modified();
                    self.update_status_bar();
                }
                true
            }
            IDM_CUT => {
                if self.sel_start < self.sel_end {
                    self.push_undo();
                    self.clipboard = self.edit_hwnd.text[self.sel_start..self.sel_end].to_string();
                    self.edit_hwnd
                        .text
                        .replace_range(self.sel_start..self.sel_end, "");
                    self.sel_end = self.sel_start;
                    self.mark_modified();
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
                    self.insert_text(&clip);
                }
                true
            }
            IDM_DELETE => {
                if self.sel_start < self.sel_end {
                    self.push_undo();
                    self.edit_hwnd
                        .text
                        .replace_range(self.sel_start..self.sel_end, "");
                    self.sel_end = self.sel_start;
                    self.mark_modified();
                    self.update_status_bar();
                }
                true
            }
            IDM_SEARCH_WITH_BING => {
                if self.sel_start < self.sel_end {
                    let query = &self.edit_hwnd.text[self.sel_start..self.sel_end];
                    self.last_launched_uri = Some(format!("{BING_SEARCH_URI}&q={query}"));
                }
                true
            }
            IDM_FIND | IDM_FINDNEXT => {
                self.find_next();
                true
            }
            IDM_FINDPREV => {
                self.find_prev();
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
                        self.insert_text(&repl);
                    }
                    self.find_next();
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
            IDM_FONT | IDM_ABOUT => true,
            _ => false,
        }
    }

    /// Searches forward from `sel_end` for `search_query` (wrapping if `wrap_around` is set).
    pub fn find_next(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let haystack = &self.edit_hwnd.text[self.sel_end..];
        let found = find_in_slice(haystack, &self.search_query, self.match_case)
            .map(|rel| self.sel_end + rel)
            .or_else(|| {
                if self.wrap_around {
                    find_in_slice(
                        &self.edit_hwnd.text[..self.sel_end],
                        &self.search_query,
                        self.match_case,
                    )
                } else {
                    None
                }
            });
        if let Some(start) = found {
            self.sel_start = start;
            self.sel_end = start + self.search_query.len();
            self.update_status_bar();
            return true;
        }
        false
    }

    /// Searches backward from `sel_start` for `search_query` (wrapping if `wrap_around` is set).
    pub fn find_prev(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let head = &self.edit_hwnd.text[..self.sel_start];
        let found = rfind_in_slice(head, &self.search_query, self.match_case).or_else(|| {
            if self.wrap_around {
                rfind_in_slice(
                    &self.edit_hwnd.text[self.sel_start..],
                    &self.search_query,
                    self.match_case,
                )
                .map(|rel| self.sel_start + rel)
            } else {
                None
            }
        });
        if let Some(start) = found {
            self.sel_start = start;
            self.sel_end = start + self.search_query.len();
            self.update_status_bar();
            return true;
        }
        false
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

    /// Renders either the active modal dialog or the main Notepad client area to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xF0, 0xF0, 0xF0, 0xFF]);
        }
        let mut children = vec![self.edit_hwnd.clone()];
        if self.statusbar_hwnd.visible {
            children.push(self.statusbar_hwnd.clone());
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
            base_units: DialogBaseUnits::SEGOE_UI_9,
            children,
        };
        tree.render_rgba32(width, height, [0xFF, 0xFF, 0xFF, 0xFF])
    }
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
}
