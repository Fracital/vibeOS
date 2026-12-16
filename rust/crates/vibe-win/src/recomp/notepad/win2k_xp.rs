//! Reassembled Windows 2000/XP Notepad (`NOTEPAD.EXE`, 69120 bytes, x86, entry 0x739D).
//!
//! All 4 `RT_DIALOG` templates, the `RT_MENU` tree (res ID 1), both `RT_ACCELERATOR`
//! tables (`MAINACC`, `SLIPUPACC`), and all 46 `RT_STRING` entries are embedded verbatim
//! from the authentic Windows PE `.rsrc` section.

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "NOTEPAD.EXE";
pub const PE_IMAGE_BYTES: usize = 69_120;
pub const PE_ENTRY_RVA: u32 = 0x739D;

// Authentic NOTEPAD.EXE WM_COMMAND identifiers (Menu 1).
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
pub const IDM_WORDWRAP: u32 = 32;
pub const IDM_FONT: u32 = 33;
pub const IDM_HELP_TOPICS: u32 = 64;
pub const IDM_ABOUT: u32 = 65;

pub const IDM_CUT: u32 = 768;
pub const IDM_COPY: u32 = 769;
pub const IDM_PASTE: u32 = 770;
pub const IDM_DELETE: u32 = 771;

// Main window child control IDs (authentic XP NOTEPAD.EXE).
pub const ID_EDIT: u32 = 15;
pub const ID_STATUSBAR: u32 = 1025;

// Dialog resource IDs.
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
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 84,
        y: 44,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Now Printing",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 0,
        y: 8,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 20,
        class_name: "STATIC",
        text: "",
        style: 0x50028001,
        ex_style: 0x00000000,
        x: 0,
        y: 18,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 21,
        class_name: "STATIC",
        text: "",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 0,
        y: 28,
        cx: 200,
        cy: 8,
    },
];

pub const DLG_PRINT_ABORT: RecompDialogSpec = RecompDialogSpec {
    res_id: 11,
    title: "Notepad",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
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
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 8,
        y: 8,
        cx: 224,
        cy: 56,
    },
    RecompControlSpec {
        id: 1089,
        class_name: "STATIC",
        text: "Si&ze:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 16,
        y: 24,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1137,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50230103,
        ex_style: 0x00000000,
        x: 64,
        y: 23,
        cx: 160,
        cy: 160,
    },
    RecompControlSpec {
        id: 1090,
        class_name: "STATIC",
        text: "&Source:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 16,
        y: 45,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1138,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50230103,
        ex_style: 0x00000000,
        x: 64,
        y: 42,
        cx: 160,
        cy: 160,
    },
    RecompControlSpec {
        id: 1072,
        class_name: "BUTTON",
        text: "Orientation",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 8,
        y: 69,
        cx: 64,
        cy: 56,
    },
    RecompControlSpec {
        id: 1056,
        class_name: "BUTTON",
        text: "P&ortrait",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 16,
        y: 82,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1057,
        class_name: "BUTTON",
        text: "L&andscape",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 16,
        y: 103,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1075,
        class_name: "BUTTON",
        text: "Margins",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 80,
        y: 69,
        cx: 152,
        cy: 56,
    },
    RecompControlSpec {
        id: 1102,
        class_name: "STATIC",
        text: "&Left:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 85,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1155,
        class_name: "EDIT",
        text: "",
        style: 0x50830000,
        ex_style: 0x00000000,
        x: 120,
        y: 82,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 1103,
        class_name: "STATIC",
        text: "&Right:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 164,
        y: 85,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1157,
        class_name: "EDIT",
        text: "",
        style: 0x50830000,
        ex_style: 0x00000000,
        x: 196,
        y: 82,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 1104,
        class_name: "STATIC",
        text: "&Top:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 104,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1156,
        class_name: "EDIT",
        text: "",
        style: 0x50830000,
        ex_style: 0x00000000,
        x: 120,
        y: 103,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 1105,
        class_name: "STATIC",
        text: "&Bottom:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 164,
        y: 104,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1158,
        class_name: "EDIT",
        text: "",
        style: 0x50830000,
        ex_style: 0x00000000,
        x: 196,
        y: 103,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: 32,
        class_name: "STATIC",
        text: "&Header:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 8,
        y: 135,
        cx: 29,
        cy: 8,
    },
    RecompControlSpec {
        id: 30,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 56,
        y: 134,
        cx: 174,
        cy: 12,
    },
    RecompControlSpec {
        id: 33,
        class_name: "STATIC",
        text: "&Footer:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 8,
        y: 154,
        cx: 29,
        cy: 8,
    },
    RecompControlSpec {
        id: 31,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 56,
        y: 153,
        cx: 174,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 190,
        y: 174,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 244,
        y: 174,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1026,
        class_name: "BUTTON",
        text: "&Printer...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 298,
        y: 174,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Preview",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 240,
        y: 8,
        cx: 108,
        cy: 158,
    },
    RecompControlSpec {
        id: 1080,
        class_name: "STATIC",
        text: "",
        style: 0x50000006,
        ex_style: 0x00000000,
        x: 254,
        y: 46,
        cx: 80,
        cy: 80,
    },
    RecompControlSpec {
        id: 1081,
        class_name: "STATIC",
        text: "",
        style: 0x50000005,
        ex_style: 0x00000000,
        x: 334,
        y: 50,
        cx: 4,
        cy: 80,
    },
    RecompControlSpec {
        id: 1082,
        class_name: "STATIC",
        text: "",
        style: 0x50000005,
        ex_style: 0x00000000,
        x: 262,
        y: 122,
        cx: 80,
        cy: 4,
    },
];

pub const DLG_PAGE_SETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: 12,
    title: "Page Setup",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C4,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 356,
    cy: 196,
    controls: DLG_PAGE_SETUP_CONTROLS,
};

pub const DLG_GOTO_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1200,
        class_name: "STATIC",
        text: "&Line Number:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 9,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 258,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 55,
        y: 7,
        cx: 57,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 7,
        y: 34,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 78,
        y: 34,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_GOTO: RecompDialogSpec = RecompDialogSpec {
    res_id: 14,
    title: "Goto line",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C820C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 180,
    cy: 57,
    controls: DLG_GOTO_CONTROLS,
};

pub const DLG_ENCODING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 259,
        class_name: "STATIC",
        text: "&Encoding:",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 68,
        y: 1,
        cx: 40,
        cy: 40,
    },
    RecompControlSpec {
        id: 257,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50230003,
        ex_style: 0x00000000,
        x: 130,
        y: 0,
        cx: 164,
        cy: 100,
    },
];

pub const DLG_ENCODING: RecompDialogSpec = RecompDialogSpec {
    res_id: 0,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x44002444,
    ex_style: 0x00000000,
    x: 30,
    y: 17,
    cx: 300,
    cy: 22,
    controls: DLG_ENCODING_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_PRINT_ABORT,
    DLG_PAGE_SETUP,
    DLG_GOTO,
    DLG_ENCODING,
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 1,
                flags: 0x0000,
                text: "&New\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: 2,
                flags: 0x0000,
                text: "&Open...\tCtrl+O",
                children: &[],
            },
            RecompMenuItem {
                id: 3,
                flags: 0x0000,
                text: "&Save\tCtrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: 4,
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
                id: 5,
                flags: 0x0000,
                text: "Page Set&up...",
                children: &[],
            },
            RecompMenuItem {
                id: 6,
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
                id: 7,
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
                id: 16,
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
                id: 768,
                flags: 0x0001,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: 769,
                flags: 0x0001,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 770,
                flags: 0x0001,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: 771,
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
                id: 21,
                flags: 0x0000,
                text: "&Find...\tCtrl+F",
                children: &[],
            },
            RecompMenuItem {
                id: 22,
                flags: 0x0000,
                text: "Find &Next\tF3",
                children: &[],
            },
            RecompMenuItem {
                id: 23,
                flags: 0x0000,
                text: "&Replace...\tCtrl+H",
                children: &[],
            },
            RecompMenuItem {
                id: 24,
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
                id: 25,
                flags: 0x0000,
                text: "Select &All\tCtrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: 26,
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
                id: 32,
                flags: 0x0000,
                text: "&Word Wrap",
                children: &[],
            },
            RecompMenuItem {
                id: 33,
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
                id: 27,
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
                id: 64,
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
                id: 65,
                flags: 0x0080,
                text: "&About Notepad",
                children: &[],
            },
        ],
    },
];

pub const ACCEL_MAINACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x004E, cmd: 1 },
    RecompAccel { virt: 0x09, key: 0x004F, cmd: 2 },
    RecompAccel { virt: 0x09, key: 0x0053, cmd: 3 },
    RecompAccel { virt: 0x09, key: 0x0050, cmd: 6 },
    RecompAccel { virt: 0x09, key: 0x002D, cmd: 769 },
    RecompAccel { virt: 0x01, key: 0x0070, cmd: 64 },
    RecompAccel { virt: 0x01, key: 0x0072, cmd: 22 },
    RecompAccel { virt: 0x01, key: 0x0074, cmd: 26 },
    RecompAccel { virt: 0x09, key: 0x0047, cmd: 24 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 21 },
    RecompAccel { virt: 0x0B, key: 0x0048, cmd: 23 },
    RecompAccel { virt: 0x11, key: 0x0008, cmd: 16 },
    RecompAccel { virt: 0x09, key: 0x005A, cmd: 16 },
    RecompAccel { virt: 0x09, key: 0x0058, cmd: 768 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: 769 },
    RecompAccel { virt: 0x09, key: 0x0056, cmd: 770 },
    RecompAccel { virt: 0x89, key: 0x0041, cmd: 25 },
];

pub const ACCEL_SLIPUPACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x004E, cmd: 1 },
    RecompAccel { virt: 0x09, key: 0x004F, cmd: 2 },
    RecompAccel { virt: 0x09, key: 0x0053, cmd: 3 },
    RecompAccel { virt: 0x09, key: 0x0050, cmd: 6 },
    RecompAccel { virt: 0x09, key: 0x002D, cmd: 769 },
    RecompAccel { virt: 0x01, key: 0x0070, cmd: 64 },
    RecompAccel { virt: 0x01, key: 0x0072, cmd: 22 },
    RecompAccel { virt: 0x01, key: 0x0074, cmd: 26 },
    RecompAccel { virt: 0x09, key: 0x0047, cmd: 24 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 21 },
    RecompAccel { virt: 0x0B, key: 0x0048, cmd: 23 },
    RecompAccel { virt: 0x11, key: 0x0008, cmd: 16 },
    RecompAccel { virt: 0x09, key: 0x005A, cmd: 16 },
    RecompAccel { virt: 0x09, key: 0x0058, cmd: 768 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: 769 },
    RecompAccel { virt: 0x09, key: 0x0056, cmd: 770 },
    RecompAccel { virt: 0x09, key: 0x0041, cmd: 25 },
    RecompAccel { virt: 0x01, key: 0x001B, cmd: 7 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: 7 },
    RecompAccel { virt: 0x09, key: 0x0044, cmd: 7 },
    RecompAccel { virt: 0x89, key: 0x005A, cmd: 7 },
];

pub const STRINGS: &[(u32, &str)] = &[
    (1, "Cannot open the %% file.\n\nMake sure a disk is in the drive you specified."),
    (2, "Cannot find the %% file.\n\nDo you want to create a new file?"),
    (3, "The text in the %% file has changed.\n\nDo you want to save the changes?"),
    (4, "Untitled"),
    (5, " - Notepad"),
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
    (17, "notepad.hlp"),
    (18, "&f"),
    (19, "Page &p"),
    (20, "Text Documents (*.txt)"),
    (21, "All Files "),
    (22, "Open"),
    (23, "Save As"),
    (24, "You cannot quit Windows because the Save As dialog\nbox in Notepad is open.  Switch to Notepad, close this\ndialog box, and then try quitting Windows again."),
    (25, "Cannot access your printer.\nBe sure that your printer is connected properly and use Control Panel to verify that the printer is configured properly."),
    (26, "%%\nYou do not have permission to open this file.  See the owner of the file or an administrator to obtain permission."),
    (27, "%%\n This file contains characters in Unicode format which will be lost if you save this file as an ANSI encoded text file. To keep the Unicode information, click Cancel below and then select one of the Unicode options from the Encoding drop down list. Continue?"),
    (28, "Page too small to print one line.\nTry printing using smaller font."),
    (29, "Common Dialog error (0x%04x)"),
    (30, "Notepad - Goto Line"),
    (31, "Line number out of range"),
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
    (469, "Text Document"),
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

/// Live reassembled Windows 2000/XP Notepad runtime.
#[derive(Clone, Debug)]
pub struct Win2kXpNotepadRecomp {
    pub root_hwnd: u32,
    pub edit_hwnd: RecompHwnd,
    pub statusbar_hwnd: RecompHwnd,
    pub title: String,
    pub filename: String,
    pub modified: bool,
    pub word_wrap: bool,
    pub status_bar_visible: bool,
    pub sel_start: usize,
    pub sel_end: usize,
    pub clipboard: String,
    pub search_query: String,
    pub replace_text: String,
    pub match_case: bool,
    pub font_name: String,
    pub font_size_pt: u16,
    pub time_date_stamp: String,
    pub page_setup: PageSetupState,
    pub last_saved_text: Option<String>,
    pub exit_requested: bool,
    pub last_command: Option<u32>,
    sel_anchor: usize,
    menu_state: super::ClassicMenuState,
    undo_snapshot: Option<UndoSnapshot>,
    active_dialog: Option<RecompDialogTree>,
    next_dialog_hwnd: u32,
}

impl Default for Win2kXpNotepadRecomp {
    fn default() -> Self {
        Self::new(0x0001_0000, 640, 480)
    }
}

impl Win2kXpNotepadRecomp {
    pub fn new(root_hwnd: u32, client_w: i32, client_h: i32) -> Self {
        let status_h = 20;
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
                w: client_w.max(1),
                h: client_h.max(1),
            },
            visible: true,
            enabled: true,
            checked: false,
        };
        let statusbar_hwnd = RecompHwnd {
            hwnd: root_hwnd + 2,
            control_id: ID_STATUSBAR,
            class_name: "msctls_statusbar32",
            text: "   Ln 1, Col 1".to_string(),
            style: WS_CHILD | SBARS_SIZEGRIP,
            ex_style: 0,
            rect: PxRect {
                x: 0,
                y: (client_h - status_h).max(0),
                w: client_w.max(1),
                h: status_h,
            },
            visible: false,
            enabled: true,
            checked: false,
        };
        let untitled = load_string(4).unwrap_or("Untitled");
        let suffix = load_string(5).unwrap_or(" - Notepad");
        Self {
            root_hwnd,
            edit_hwnd,
            statusbar_hwnd,
            title: format!("{untitled}{suffix}"),
            filename: untitled.to_string(),
            modified: false,
            word_wrap: false,
            status_bar_visible: false,
            sel_start: 0,
            sel_end: 0,
            clipboard: String::new(),
            search_query: String::new(),
            replace_text: String::new(),
            match_case: false,
            font_name: "Lucida Console".to_string(),
            font_size_pt: 10,
            time_date_stamp: "12:00 PM 1/1/2002".to_string(),
            page_setup: PageSetupState::default(),
            last_saved_text: None,
            exit_requested: false,
            last_command: None,
            sel_anchor: 0,
            menu_state: super::ClassicMenuState::default(),
            undo_snapshot: None,
            active_dialog: None,
            next_dialog_hwnd: root_hwnd + 0x100,
        }
    }

    pub fn text(&self) -> &str {
        &self.edit_hwnd.text
    }

    pub fn set_text(&mut self, text: impl Into<String>) {
        self.push_undo();
        self.edit_hwnd.text = text.into();
        let len = self.edit_hwnd.text.len();
        self.sel_start = len;
        self.sel_end = len;
        self.modified = true;
        self.update_status_bar();
    }

    pub fn open_document(&mut self, filename: impl Into<String>, content: impl Into<String>) {
        self.filename = filename.into();
        self.edit_hwnd.text = content.into();
        self.sel_start = 0;
        self.sel_end = 0;
        self.modified = false;
        self.undo_snapshot = None;
        let suffix = load_string(5).unwrap_or(" - Notepad");
        self.title = format!("{}{suffix}", self.filename);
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
        }
        if self.clipboard.is_empty() {
            out.push(IDM_PASTE);
        }
        if self.word_wrap {
            out.push(IDM_GOTO);
            out.push(IDM_STATUSBAR);
        }
        out
    }

    fn checked_menu_ids(&self) -> Vec<u32> {
        let mut out = Vec::new();
        if self.word_wrap {
            out.push(IDM_WORDWRAP);
        }
        if self.status_bar_visible && !self.word_wrap {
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
        let mut line = 1usize;
        let mut col = 1usize;
        for ch in prefix.chars() {
            if ch == '\n' {
                line += 1;
                col = 1;
            } else if ch != '\r' {
                col += 1;
            }
        }
        (line, col)
    }

    fn update_status_bar(&mut self) {
        let (line, col) = self.caret_line_col();
        self.statusbar_hwnd.text = format!("   Ln {line}, Col {col}");
        let show = self.status_bar_visible && !self.word_wrap;
        self.statusbar_hwnd.visible = show;
        if show {
            self.statusbar_hwnd.style |= WS_VISIBLE;
        } else {
            self.statusbar_hwnd.style &= !WS_VISIBLE;
        }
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
        let mut tree = RecompDialogTree::from_spec(spec, base, DialogBaseUnits::MS_SHELL_DLG_8);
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
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn open_encoding_dialog(&mut self) -> &RecompDialogTree {
        self.open_dialog(IDD_ENCODING_NUMERIC)
            .expect("NPENCODINGDIALOG spec is embedded")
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
        let mut current_line = 1usize;
        let mut byte_pos = 0usize;
        for (idx, ch) in self.edit_hwnd.text.char_indices() {
            if current_line == target_line {
                byte_pos = idx;
                break;
            }
            if ch == '\n' {
                current_line += 1;
                byte_pos = idx + 1;
            }
        }
        if current_line < target_line {
            return Err("The line number is beyond the total number of lines");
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

    /// Dispatches an authentic `NOTEPAD.EXE` `WM_COMMAND` identifier.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_NEW => {
                self.push_undo();
                self.edit_hwnd.text.clear();
                self.sel_start = 0;
                self.sel_end = 0;
                self.modified = false;
                let untitled = load_string(4).unwrap_or("Untitled");
                let suffix = load_string(5).unwrap_or(" - Notepad");
                self.filename = untitled.to_string();
                self.title = format!("{untitled}{suffix}");
                self.update_status_bar();
                true
            }
            IDM_OPEN => {
                self.open_encoding_dialog();
                true
            }
            IDM_SAVE | IDM_SAVEAS => {
                self.last_saved_text = Some(self.edit_hwnd.text.clone());
                self.modified = false;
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
                    self.modified = true;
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
                    self.modified = true;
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
                    self.modified = true;
                    self.update_status_bar();
                }
                true
            }
            IDM_DELETE => {
                if self.sel_start < self.sel_end {
                    self.push_undo();
                    self.edit_hwnd.text.replace_range(self.sel_start..self.sel_end, "");
                    self.sel_end = self.sel_start;
                    self.modified = true;
                    self.update_status_bar();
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
                        self.modified = true;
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
                self.modified = true;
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
                if !self.word_wrap {
                    self.status_bar_visible = !self.status_bar_visible;
                    self.update_status_bar();
                }
                true
            }
            IDM_FONT | IDM_HELP_TOPICS | IDM_ABOUT => true,
            _ => false,
        }
    }

    /// Searches forward from `sel_end` for `search_query` and selects the match if found.
    pub fn find_next(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let haystack = &self.edit_hwnd.text[self.sel_end..];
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
            self.update_status_bar();
            return true;
        }
        false
    }

    /// Searches backward from `sel_start` for `search_query` and selects the match if found.
    pub fn find_prev(&mut self) -> bool {
        if self.search_query.is_empty() {
            return false;
        }
        let head = &self.edit_hwnd.text[..self.sel_start.min(self.edit_hwnd.text.len())];
        let found = if self.match_case {
            head.rfind(&self.search_query)
        } else {
            head.to_ascii_lowercase()
                .rfind(&self.search_query.to_ascii_lowercase())
        };
        if let Some(start) = found {
            let end = start + self.search_query.len();
            self.sel_start = start;
            self.sel_end = end;
            self.sel_anchor = start;
            self.update_status_bar();
            return true;
        }
        false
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
        if self.match_case {
            while let Some(rel) = src[pos..].find(query) {
                out.push_str(&src[pos..pos + rel]);
                out.push_str(repl);
                pos += rel + query.len();
                count += 1;
            }
            out.push_str(&src[pos..]);
        } else {
            let src_lower = src.to_ascii_lowercase();
            let q_lower = query.to_ascii_lowercase();
            while let Some(rel) = src_lower[pos..].find(&q_lower) {
                out.push_str(&src[pos..pos + rel]);
                out.push_str(repl);
                pos += rel + query.len();
                count += 1;
            }
            out.push_str(&src[pos..]);
        }
        if count > 0 {
            self.push_undo();
            self.edit_hwnd.text = out;
            self.sel_start = 0;
            self.sel_end = 0;
            self.sel_anchor = 0;
            self.modified = true;
            self.update_status_bar();
        }
        count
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
        self.modified = true;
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
                0x56 => self.wm_command(IDM_PASTE),
                0x58 => self.wm_command(IDM_CUT),
                0x5A => self.wm_command(IDM_UNDO),
                0x46 => self.wm_command(IDM_FIND),
                0x48 => self.wm_command(IDM_REPLACE),
                0x47 => self.wm_command(IDM_GOTO),
                0x4E => self.wm_command(IDM_NEW),
                0x4F => self.wm_command(IDM_OPEN),
                0x53 => self.wm_command(IDM_SAVE),
                0x50 => self.wm_command(IDM_PRINT),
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
                let start = self.sel_start.min(self.edit_hwnd.text.len());
                let end = self.sel_end.min(self.edit_hwnd.text.len()).max(start);
                self.edit_hwnd.text.replace_range(start..end, "\r\n");
                let pos = start + 2;
                self.sel_start = pos;
                self.sel_end = pos;
                self.sel_anchor = pos;
                self.modified = true;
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

    /// Translates a Win32 accelerator key using `ACCEL_MAINACC`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAINACC
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Renders either the active modal dialog or the main Notepad client area to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let disabled = self.disabled_menu_ids();
        let checked = self.checked_menu_ids();
        super::render_classic_notepad_rgba32(
            width,
            height,
            &super::ClassicNotepadVisuals {
                menu_bg: [0xD4, 0xD0, 0xC8, 0xFF],
                menu_border: [0x80, 0x80, 0x80, 0xFF],
                status_bg: [0xD4, 0xD0, 0xC8, 0xFF],
                status_border: [0x80, 0x80, 0x80, 0xFF],
                sel_bg: [0x0A, 0x24, 0x6A, 0xFF],
                sel_fg: [0xFF, 0xFF, 0xFF, 0xFF],
                text: &self.edit_hwnd.text,
                sel_start: self.sel_start,
                sel_end: self.sel_end,
                word_wrap: self.word_wrap,
                zoom_percent: 100,
                status_visible: self.statusbar_hwnd.visible,
                status_left: &self.statusbar_hwnd.text,
                status_right_parts: &[],
                menu_items: MENU_MAIN,
                menu_state: self.menu_state,
                menu_disabled_ids: &disabled,
                menu_checked_ids: &checked,
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_notepad_exe() {
        assert_eq!(ALL_DIALOGS.len(), 4);
        assert_eq!(DLG_PRINT_ABORT.controls.len(), 4);
        assert_eq!(DLG_PAGE_SETUP.controls.len(), 28);
        assert_eq!(DLG_GOTO.controls.len(), 4);
        assert_eq!(DLG_ENCODING.controls.len(), 2);
        let total_ctrls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_ctrls, 38);

        assert_eq!(MENU_MAIN.len(), 5);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[0].children.len(), 9);
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[1].children.len(), 14);
        assert_eq!(MENU_MAIN[2].text, "F&ormat");
        assert_eq!(MENU_MAIN[2].children.len(), 2);
        assert_eq!(MENU_MAIN[3].text, "&View");
        assert_eq!(MENU_MAIN[3].children.len(), 1);
        assert_eq!(MENU_MAIN[4].text, "&Help");
        assert_eq!(MENU_MAIN[4].children.len(), 3);

        assert_eq!(ACCEL_MAINACC.len(), 17);
        assert_eq!(ACCEL_SLIPUPACC.len(), 21);
        assert_eq!(STRINGS.len(), 46);
        assert_eq!(load_string(4), Some("Untitled"));
        assert_eq!(load_string(5), Some(" - Notepad"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut np = Win2kXpNotepadRecomp::default();
        assert_eq!(np.edit_hwnd.control_id, ID_EDIT);
        assert_eq!(np.edit_hwnd.class_name, "EDIT");
        assert_eq!(np.statusbar_hwnd.control_id, ID_STATUSBAR);
        assert_eq!(np.statusbar_hwnd.class_name, "msctls_statusbar32");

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
    fn commands_edit_undo_find_goto_wordwrap_statusbar_timedate() {
        let mut np = Win2kXpNotepadRecomp::default();
        np.open_document("notes.txt", "line one\nline two\nline three");
        assert_eq!(np.title, "notes.txt - Notepad");
        assert!(!np.modified);

        // Status bar toggle and Word Wrap interaction
        assert!(np.wm_command(IDM_STATUSBAR));
        assert!(np.status_bar_visible);
        assert!(np.statusbar_hwnd.visible);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        assert!(!np.statusbar_hwnd.visible);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(!np.word_wrap);
        assert!(np.statusbar_hwnd.visible);

        // Go To Line dialog (IDD_GOTO = 14)
        assert!(np.wm_command(IDM_GOTO));
        assert_eq!(np.active_dialog().unwrap().dialog_res_id, IDD_GOTO);
        assert!(np
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GOTO_LINE_EDIT, "3"));
        assert_eq!(np.confirm_goto_dialog(), Ok(3));
        assert_eq!(np.caret_line_col(), (3, 1));
        assert_eq!(np.statusbar_hwnd.text, "   Ln 3, Col 1");

        // Find + Cut + Paste + Undo
        np.set_selection(0, 0);
        np.search_query = "two".to_string();
        assert!(np.wm_command(IDM_FIND));
        assert_eq!(&np.text()[np.sel_start..np.sel_end], "two");
        assert!(np.wm_command(IDM_CUT));
        assert_eq!(np.clipboard, "two");
        assert!(!np.text().contains("two"));
        assert!(np.wm_command(IDM_UNDO));
        assert!(np.text().contains("two"));

        // Time/Date insertion (F5 / IDM_TIMEDATE)
        np.set_selection(0, 0);
        assert!(np.wm_command(IDM_TIMEDATE));
        assert!(np.text().starts_with("12:00 PM 1/1/2002"));

        // Page Setup dialog (IDD_PAGE_SETUP = 12)
        assert!(np.wm_command(IDM_PAGESETUP));
        assert_eq!(np.active_dialog().unwrap().dialog_res_id, IDD_PAGE_SETUP);
        np.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_HEADER_EDIT, "Custom Header");
        assert!(np.confirm_page_setup_dialog());
        assert_eq!(np.page_setup.header, "Custom Header");

        // Save and New
        assert!(np.wm_command(IDM_SAVE));
        assert!(!np.modified);
        assert!(np.last_saved_text.is_some());
        assert!(np.wm_command(IDM_NEW));
        assert_eq!(np.text(), "");
        assert_eq!(np.title, "Untitled - Notepad");

        // Accelerator translation (Ctrl+G -> IDM_GOTO)
        assert_eq!(np.translate_accelerator(0x09, 0x0047), Some(IDM_GOTO as u16));
    }

    #[test]
    fn win2k_xp_shortcuts_f5_wordwrap_statusbar_and_frame_diffs() {
        let mut np = Win2kXpNotepadRecomp::default();
        assert!(np.wm_command(IDM_STATUSBAR));
        assert!(np.statusbar_hwnd.visible);
        let empty_frame = np.render_rgba32(480, 260);

        for ch in "Hello".chars() {
            assert!(np.handle_char(ch));
        }
        assert_eq!(np.text(), "Hello");
        assert!(np.statusbar_hwnd.text.contains("Ln 1, Col 6"));
        let typed_frame = np.render_rgba32(480, 260);
        assert_ne!(empty_frame, typed_frame, "typing must update RGBA32 frame");

        // Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+Z
        assert!(np.handle_key_down(0x41, true, false));
        assert!(np.handle_key_down(0x43, true, false));
        assert_eq!(np.clipboard, "Hello");
        assert!(np.handle_key_down(0x58, true, false));
        assert_eq!(np.text(), "");
        assert!(np.handle_key_down(0x56, true, false));
        assert_eq!(np.text(), "Hello");
        assert!(np.handle_key_down(0x5A, true, false));
        assert_eq!(np.text(), "");
        assert!(np.handle_key_down(0x56, true, false));
        assert_eq!(np.text(), "Hello");

        // F5 Time/Date insert
        assert!(np.handle_key_down(0x74, false, false));
        assert!(np.text().contains("12:00 PM"));
        let f5_frame = np.render_rgba32(480, 260);
        assert_ne!(typed_frame, f5_frame, "F5 Time/Date must update RGBA32 frame");

        // Word Wrap toggle changes layout and frame on a long line
        np.set_text("abcdefghij ".repeat(14));
        let unwrapped = np.render_rgba32(480, 260);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        let wrapped = np.render_rgba32(480, 260);
        assert_ne!(unwrapped, wrapped, "Word Wrap toggle must change RGBA32 frame");
    }

    #[test]
    fn win2k_xp_parity_menu_hover_dropdown_replace_all_goto_and_shift_select() {
        let mut np = Win2kXpNotepadRecomp::default();
        np.open_document("xp.txt", "alpha beta\r\nALPHA gamma");
        let base_fb = np.render_rgba32(480, 260);

        // Menu bar hover and click dropdown rendering.
        assert!(np.handle_mouse_move(14, 10, 480));
        assert_eq!(np.hovered_menu(), Some(0));
        let hover_fb = np.render_rgba32(480, 260);
        assert_ne!(base_fb, hover_fb, "menu hover must update WinXP frame");
        assert!(np.handle_mouse_down(14, 10, 480));
        assert_eq!(np.active_menu(), Some(0));
        let drop_fb = np.render_rgba32(480, 260);
        assert_ne!(hover_fb, drop_fb, "open dropdown must update WinXP frame");
        assert!(np.handle_key_down(0x1B, false, false));
        assert_eq!(np.active_menu(), None);

        // Word Wrap disables Go To dialog in XP Notepad.
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.wm_command(IDM_GOTO));
        assert!(np.active_dialog().is_none());
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.wm_command(IDM_GOTO));
        assert!(np.active_dialog().is_some());
        np.close_dialog();

        // FindNext, FindPrev, ReplaceAll, and single-step Undo.
        np.set_selection(0, 0);
        np.search_query = "alpha".to_string();
        np.replace_text = "omega".to_string();
        np.match_case = false;
        assert!(np.find_next());
        assert_eq!((np.sel_start, np.sel_end), (0, 5));
        assert!(np.find_next());
        assert_eq!((np.sel_start, np.sel_end), (12, 17));
        assert!(np.find_prev());
        assert_eq!((np.sel_start, np.sel_end), (0, 5));
        assert_eq!(np.replace_all(), 2);
        assert_eq!(np.text(), "omega beta\r\nomega gamma");
        assert!(np.wm_command(IDM_UNDO));
        assert_eq!(np.text(), "alpha beta\r\nALPHA gamma");

        // Shift+End selection, CRLF-aware Backspace, and Down arrow navigation.
        np.set_selection(0, 0);
        assert!(np.handle_key_down(0x23, false, true)); // Shift+End
        assert_eq!(&np.text()[np.sel_start..np.sel_end], "alpha beta");
        np.set_selection(12, 12); // start of line 2 right after \r\n
        assert!(np.handle_key_down(0x08, false, false)); // Backspace removes full \r\n
        assert_eq!(np.text(), "alpha betaALPHA gamma");
    }
}
