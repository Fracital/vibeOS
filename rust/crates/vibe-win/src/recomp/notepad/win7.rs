//! Reassembled Windows 7 Notepad (`win7-notepad_win7/notepad.exe`, 179,712 bytes, x86,
//! entry RVA `0x3689`, 14 imported DLLs).
//!
//! Windows 7 splits localized dialog, menu, accelerator, and string resources into
//! `notepad.exe.mui`. All window classes, control IDs, dialog template IDs (`11`, `12`,
//! `14`, `15`, and `TaskDialogIndirect` save prompt `3000..3003`), menu command IDs,
//! `NpResetMenu` enable/check rules, `CheckSaveTaskDlgBox`, `ShowHelp` (`CLSID_HxHelpPane`),
//! `AddEncodingComboBox`, `SetPageSetupDefaults`, and `GetGlobals` registry defaults are
//! reassembled directly from the decompiled `notepad.exe` binary.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "notepad.exe";
pub const PE_IMAGE_BYTES: usize = 179_712;
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_ENTRY_RVA: u32 = 0x3689;
pub const PE_IMPORT_DLL_COUNT: usize = 14;

/// Windows 7 HelpPane URI passed to `IHxHelpPane::DisplayTask` in `ShowHelp`.
pub const WIN7_HELP_URI: &str =
    "mshelp://windows/?id=5d18d5fb-e737-4a73-b6cc-dccc63720231";
/// SQM datapoint emitted by `FireHelpEntryDataPoint` in `ShowHelp`.
pub const WIN7_HELP_SQM_ENTRY: &str = "HELP_ENTRY_ID_NOTEPAD_HELP";
/// Registry key read/written by `GetGlobals` and `SaveGlobals`.
pub const REG_NOTEPAD_KEY: &str = "Software\\Microsoft\\Notepad";
/// Machine default fonts key checked by `GetGlobals`.
pub const REG_DEFAULT_FONTS_KEY: &str = "Software\\Microsoft\\Notepad\\DefaultFonts";

// Authentic Win7 notepad.exe WM_COMMAND identifiers (verified from NPCommand and NpResetMenu).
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
pub const IDM_HELP_VIEW: u32 = 64;
pub const IDM_ABOUT: u32 = 65;

pub const IDM_CUT: u32 = 768;
pub const IDM_COPY: u32 = 769;
pub const IDM_PASTE: u32 = 770;
pub const IDM_DELETE: u32 = 771;

// Main window child control IDs (verified from NPInit).
pub const ID_EDIT: u32 = 15;
pub const ID_STATUSBAR: u32 = 1025;

// Dialog resource IDs (verified from CreateDialogParamW, DialogBoxParamW, PageSetupDlgW,
// InvokeLegacyOpenDialog/InvokeLegacySaveDialog, and CheckSaveTaskDlgBox).
pub const IDD_PRINT_ABORT: u32 = 11;
pub const IDD_PAGE_SETUP: u32 = 12;
pub const IDD_GOTO: u32 = 14;
pub const IDD_ENCODING: u32 = 15;
pub const IDD_SAVE_TASKDLG: u32 = 3000;

// Dialog control IDs (verified from AbortDlgProc, PageSetupHookProc, GotoDlgProc,
// CheckSaveTaskDlgBox _buttons, and NpOpenDialogHookProc).
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES_SAVE: u32 = 6;
pub const IDNO_DONTSAVE: u32 = 7;
pub const IDC_PRINT_FILE: u32 = 20;
pub const IDC_PRINT_PAGE: u32 = 21;
pub const IDC_HEADER_EDIT: u32 = 30;
pub const IDC_FOOTER_EDIT: u32 = 31;
pub const IDC_ENCODING_COMBO: u32 = 257;
pub const IDC_GOTO_LINE_EDIT: u32 = 258;
pub const IDC_ORIENT_PORTRAIT: u32 = 1056;
pub const IDC_ORIENT_LANDSCAPE: u32 = 1057;
pub const IDC_MARGIN_LEFT: u32 = 1155;
pub const IDC_MARGIN_TOP: u32 = 1156;
pub const IDC_MARGIN_RIGHT: u32 = 1157;
pub const IDC_MARGIN_BOTTOM: u32 = 1158;
pub const IDC_SAVE_PROMPT_TEXT: u32 = 3001;

// Window and edit styles (verified from NPInit and NpReCreate).
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_HSCROLL: u32 = 0x0010_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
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
        cx: 40,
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
        cx: 208,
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
        cx: 208,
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
        cx: 208,
        cy: 8,
    },
];

pub const DLG_PRINT_ABORT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PRINT_ABORT,
    title: "Notepad",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C8,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 208,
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
        y: 22,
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
        y: 44,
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
        y: 68,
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
        y: 84,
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
        y: 104,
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
        y: 68,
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
        y: 84,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_MARGIN_LEFT,
        class_name: "EDIT",
        text: "",
        style: 0x5083_0000,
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
        y: 84,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_MARGIN_RIGHT,
        class_name: "EDIT",
        text: "",
        style: 0x5083_0000,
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
        style: 0x5083_0000,
        ex_style: 0,
        x: 120,
        y: 102,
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
        style: 0x5083_0000,
        ex_style: 0,
        x: 196,
        y: 102,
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
        y: 134,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_HEADER_EDIT,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0,
        x: 56,
        y: 133,
        cx: 176,
        cy: 12,
    },
    RecompControlSpec {
        id: 33,
        class_name: "STATIC",
        text: "&Footer:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 8,
        y: 154,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FOOTER_EDIT,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0,
        x: 56,
        y: 153,
        cx: 176,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5003_0001,
        ex_style: 0,
        x: 244,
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
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Preview",
        style: 0x5000_0007,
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
        style: 0x5000_0006,
        ex_style: 0,
        x: 254,
        y: 46,
        cx: 80,
        cy: 80,
    },
    RecompControlSpec {
        id: 1081,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0005,
        ex_style: 0,
        x: 334,
        y: 50,
        cx: 4,
        cy: 80,
    },
    RecompControlSpec {
        id: 1082,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0005,
        ex_style: 0,
        x: 262,
        y: 122,
        cx: 80,
        cy: 4,
    },
];

pub const DLG_PAGE_SETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_SETUP,
    title: "Page Setup",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_20C4,
    ex_style: 0,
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
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_GOTO_LINE_EDIT,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2080,
        ex_style: 0,
        x: 7,
        y: 18,
        cx: 146,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Go To",
        style: 0x5001_0001,
        ex_style: 0,
        x: 50,
        y: 38,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 103,
        y: 38,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_GOTO: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GOTO,
    title: "Go To Line",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C4,
    ex_style: 0x0000_0400,
    x: 20,
    y: 20,
    cx: 160,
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
        x: 12,
        y: 2,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ENCODING_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0,
        x: 68,
        y: 0,
        cx: 112,
        cy: 64,
    },
];

pub const DLG_ENCODING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ENCODING,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4400_2444,
    ex_style: 0,
    x: 30,
    y: 17,
    cx: 300,
    cy: 22,
    controls: DLG_ENCODING_CONTROLS,
};

/// Windows 7 `CheckSaveTaskDlgBox` (`TaskDialogIndirect`, title 3000, instruction 3001,
/// custom buttons Save = 6 / 3002 and Don't Save = 7 / 3003, common button Cancel = 2).
pub const DLG_SAVE_TASKDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SAVE_PROMPT_TEXT,
        class_name: "STATIC",
        text: "Do you want to save changes to Untitled?",
        style: 0x5002_0000,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 216,
        cy: 24,
    },
    RecompControlSpec {
        id: IDYES_SAVE,
        class_name: "BUTTON",
        text: "&Save",
        style: 0x5001_0001,
        ex_style: 0,
        x: 66,
        y: 44,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDNO_DONTSAVE,
        class_name: "BUTTON",
        text: "Do&n't Save",
        style: 0x5001_0000,
        ex_style: 0,
        x: 120,
        y: 44,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 180,
        y: 44,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_SAVE_TASKDLG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SAVE_TASKDLG,
    title: "Notepad",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C4,
    ex_style: 0,
    x: 24,
    y: 24,
    cx: 240,
    cy: 68,
    controls: DLG_SAVE_TASKDLG_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_PRINT_ABORT,
    DLG_PAGE_SETUP,
    DLG_GOTO,
    DLG_ENCODING,
    DLG_SAVE_TASKDLG,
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
                text: "Save &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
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
                flags: 0x0800,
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
                flags: 0x0000,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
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
                flags: 0x0800,
                text: "",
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
                flags: 0x0800,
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
        children: &[RecompMenuItem {
            id: IDM_STATUSBAR,
            flags: 0x0080,
            text: "&Status Bar",
            children: &[],
        }],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: IDM_HELP_VIEW,
                flags: 0x0000,
                text: "View &Help",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0800,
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
    (469, "Text Document"),
    (3000, "Notepad"),
    (3001, "Do you want to save changes to %%?"),
    (3002, "&Save"),
    (3003, "Do&n't Save"),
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

/// Encoding indices populated by `AddEncodingComboBox` (`0..=3`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileEncoding {
    Ansi = 0,
    UnicodeLe = 1,
    UnicodeBe = 2,
    Utf8 = 3,
}

impl FileEncoding {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Ansi => "ANSI",
            Self::UnicodeLe => "Unicode",
            Self::UnicodeBe => "Unicode big endian",
            Self::Utf8 => "UTF-8",
        }
    }
}

/// Page setup state matching `g_PageSetupDlg` and `SetPageSetupDefaults`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageSetupState {
    pub header: String,
    pub footer: String,
    pub margin_left_milli: u32,
    pub margin_right_milli: u32,
    pub margin_top_milli: u32,
    pub margin_bottom_milli: u32,
    pub metric: bool,
    pub landscape: bool,
}

impl Default for PageSetupState {
    fn default() -> Self {
        Self::imperial()
    }
}

impl PageSetupState {
    /// Imperial defaults from `SetPageSetupDefaults` (`LOCALE_IMEASURE == '1'`).
    pub fn imperial() -> Self {
        Self {
            header: "&f".to_string(),
            footer: "Page &p".to_string(),
            margin_left_milli: 750,
            margin_right_milli: 750,
            margin_top_milli: 1000,
            margin_bottom_milli: 1000,
            metric: false,
            landscape: false,
        }
    }

    /// Metric defaults from `SetPageSetupDefaults` (`LOCALE_IMEASURE != '1'`).
    pub fn metric_default() -> Self {
        Self {
            header: "&f".to_string(),
            footer: "Page &p".to_string(),
            margin_left_milli: 2000,
            margin_right_milli: 2000,
            margin_top_milli: 2500,
            margin_bottom_milli: 2500,
            metric: true,
            landscape: false,
        }
    }

    fn fmt_margin(milli: u32) -> String {
        let whole = milli / 1000;
        let frac = milli % 1000;
        if frac == 0 {
            format!("{whole}")
        } else {
            let trimmed = format!("{frac:03}");
            format!("{whole}.{}", trimmed.trim_end_matches('0'))
        }
    }

    fn parse_margin(s: &str, fallback: u32) -> u32 {
        let trimmed = s.trim();
        if let Ok(val) = trimmed.parse::<f64>() {
            if val.is_finite() && val >= 0.0 {
                return (val * 1000.0).round() as u32;
            }
        }
        fallback
    }
}

/// Snapshot of `NpResetMenu` enable/check states for the Edit, Format, and View menus.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MenuItemStates {
    pub undo_enabled: bool,
    pub cut_enabled: bool,
    pub copy_enabled: bool,
    pub paste_enabled: bool,
    pub delete_enabled: bool,
    pub find_enabled: bool,
    pub find_next_enabled: bool,
    pub goto_enabled: bool,
    pub word_wrap_checked: bool,
    pub status_bar_enabled: bool,
    pub status_bar_checked: bool,
}

/// Pending action paused while `CheckSaveTaskDlgBox` is open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PendingSaveAction {
    NewDocument,
    OpenDocument,
    ExitApp,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct UndoSnapshot {
    text: String,
    sel_start: usize,
    sel_end: usize,
}

/// Live reassembled Windows 7 Notepad runtime.
#[derive(Clone, Debug)]
pub struct Win7NotepadRecomp {
    pub root_hwnd: u32,
    pub edit_hwnd: RecompHwnd,
    pub statusbar_hwnd: RecompHwnd,
    pub title: String,
    pub filename: String,
    pub untitled: bool,
    pub modified: bool,
    pub encoding: FileEncoding,
    pub word_wrap: bool,
    pub status_bar_visible: bool,
    last_status_before_wrap: bool,
    pub run_by_setup: bool,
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
    pub last_help_uri: Option<&'static str>,
    pub exit_requested: bool,
    pub last_command: Option<u32>,
    sel_anchor: usize,
    menu_state: super::ClassicMenuState,
    pending_save_action: Option<PendingSaveAction>,
    undo_snapshot: Option<UndoSnapshot>,
    active_dialog: Option<RecompDialogTree>,
    next_dialog_hwnd: u32,
}

impl Default for Win7NotepadRecomp {
    fn default() -> Self {
        Self::new(0x0001_0000, 640, 480)
    }
}

impl Win7NotepadRecomp {
    pub fn new(root_hwnd: u32, client_w: i32, client_h: i32) -> Self {
        let status_h = 22;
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
            ex_style: WS_EX_CLIENTEDGE,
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
            text: "   Ln 1, Col 1  ".to_string(),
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
            untitled: true,
            modified: false,
            encoding: FileEncoding::Ansi,
            word_wrap: false,
            status_bar_visible: false,
            last_status_before_wrap: false,
            run_by_setup: false,
            sel_start: 0,
            sel_end: 0,
            clipboard: String::new(),
            search_query: String::new(),
            replace_text: String::new(),
            match_case: false,
            font_name: "Lucida Console".to_string(),
            font_size_pt: 10,
            time_date_stamp: "12:00 PM 10/22/2009".to_string(),
            page_setup: PageSetupState::imperial(),
            last_saved_text: None,
            last_help_uri: None,
            exit_requested: false,
            last_command: None,
            sel_anchor: 0,
            menu_state: super::ClassicMenuState::default(),
            pending_save_action: None,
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
        self.open_document_with_encoding(filename, content, FileEncoding::Ansi);
    }

    pub fn open_document_with_encoding(
        &mut self,
        filename: impl Into<String>,
        content: impl Into<String>,
        encoding: FileEncoding,
    ) {
        self.filename = filename.into();
        self.untitled = false;
        self.encoding = encoding;
        self.edit_hwnd.text = content.into();
        self.sel_start = 0;
        self.sel_end = 0;
        self.modified = false;
        self.undo_snapshot = None;
        let suffix = load_string(5).unwrap_or(" - Notepad");
        self.title = format!("{}{suffix}", self.filename);
        self.update_status_bar();
    }

    /// Parses command-line options from `NPInit` (`/A`, `/W`, `/.SETUP`).
    pub fn apply_command_line_flags(&mut self, args: &str) {
        for token in args.split_whitespace() {
            if token.eq_ignore_ascii_case("/A") {
                self.encoding = FileEncoding::Ansi;
            } else if token.eq_ignore_ascii_case("/W") {
                self.encoding = FileEncoding::UnicodeLe;
            } else if token.eq_ignore_ascii_case("/.SETUP") {
                self.run_by_setup = true;
            }
        }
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
        let st = self.reset_menu_states();
        let mut out = Vec::new();
        if !st.undo_enabled {
            out.push(IDM_UNDO);
        }
        if !st.cut_enabled {
            out.push(IDM_CUT);
        }
        if !st.copy_enabled {
            out.push(IDM_COPY);
        }
        if !st.paste_enabled {
            out.push(IDM_PASTE);
        }
        if !st.delete_enabled {
            out.push(IDM_DELETE);
        }
        if !st.find_enabled {
            out.push(IDM_FIND);
        }
        if !st.find_next_enabled {
            out.push(IDM_FINDNEXT);
        }
        if !st.goto_enabled {
            out.push(IDM_GOTO);
        }
        if !st.status_bar_enabled {
            out.push(IDM_STATUSBAR);
        }
        out
    }

    fn checked_menu_ids(&self) -> Vec<u32> {
        let st = self.reset_menu_states();
        let mut out = Vec::new();
        if st.word_wrap_checked {
            out.push(IDM_WORDWRAP);
        }
        if st.status_bar_checked {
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
        self.statusbar_hwnd.text = format!("   Ln {line}, Col {col}  ");
        let show = self.status_bar_visible && !self.word_wrap;
        self.statusbar_hwnd.visible = show;
        if show {
            self.statusbar_hwnd.style |= WS_VISIBLE;
        } else {
            self.statusbar_hwnd.style &= !WS_VISIBLE;
        }
    }

    /// Computes authentic `NpResetMenu` enable/check states.
    pub fn reset_menu_states(&self) -> MenuItemStates {
        let has_sel = self.sel_start < self.sel_end;
        let has_text = !self.edit_hwnd.text.is_empty();
        MenuItemStates {
            undo_enabled: self.undo_snapshot.is_some(),
            cut_enabled: has_sel,
            copy_enabled: has_sel,
            paste_enabled: !self.clipboard.is_empty(),
            delete_enabled: has_sel,
            find_enabled: has_text,
            find_next_enabled: has_text,
            goto_enabled: !self.word_wrap,
            word_wrap_checked: self.word_wrap,
            status_bar_enabled: !self.word_wrap,
            status_bar_checked: self.status_bar_visible && !self.word_wrap,
        }
    }

    fn push_undo(&mut self) {
        self.undo_snapshot = Some(UndoSnapshot {
            text: self.edit_hwnd.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        });
    }

    fn needs_save_prompt(&self) -> bool {
        if self.untitled && self.edit_hwnd.text.is_empty() {
            return false;
        }
        self.modified
    }

    fn reset_to_untitled(&mut self) {
        self.push_undo();
        self.edit_hwnd.text.clear();
        self.sel_start = 0;
        self.sel_end = 0;
        self.modified = false;
        self.untitled = true;
        let untitled = load_string(4).unwrap_or("Untitled");
        let suffix = load_string(5).unwrap_or(" - Notepad");
        self.filename = untitled.to_string();
        self.title = format!("{untitled}{suffix}");
        self.update_status_bar();
    }

    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base = self.next_dialog_hwnd;
        self.next_dialog_hwnd += 0x100;
        let units = if res_id == IDD_SAVE_TASKDLG {
            DialogBaseUnits::SEGOE_UI_9
        } else {
            DialogBaseUnits::MS_SHELL_DLG_8
        };
        let mut tree = RecompDialogTree::from_spec(spec, base, units);
        match res_id {
            IDD_GOTO => {
                let (line, _) = self.caret_line_col();
                tree.set_dlg_item_text(IDC_GOTO_LINE_EDIT, line.to_string());
            }
            IDD_PAGE_SETUP => {
                tree.set_dlg_item_text(IDC_HEADER_EDIT, self.page_setup.header.clone());
                tree.set_dlg_item_text(IDC_FOOTER_EDIT, self.page_setup.footer.clone());
                tree.set_dlg_item_text(
                    IDC_MARGIN_LEFT,
                    PageSetupState::fmt_margin(self.page_setup.margin_left_milli),
                );
                tree.set_dlg_item_text(
                    IDC_MARGIN_RIGHT,
                    PageSetupState::fmt_margin(self.page_setup.margin_right_milli),
                );
                tree.set_dlg_item_text(
                    IDC_MARGIN_TOP,
                    PageSetupState::fmt_margin(self.page_setup.margin_top_milli),
                );
                tree.set_dlg_item_text(
                    IDC_MARGIN_BOTTOM,
                    PageSetupState::fmt_margin(self.page_setup.margin_bottom_milli),
                );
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
                tree.set_dlg_item_text(IDC_ENCODING_COMBO, self.encoding.label());
            }
            IDD_SAVE_TASKDLG => {
                let tmpl = load_string(3001).unwrap_or("Do you want to save changes to %%?");
                let msg = tmpl.replace("%%", &self.filename);
                tree.set_dlg_item_text(IDC_SAVE_PROMPT_TEXT, msg);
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
        self.pending_save_action = None;
    }

    /// Resolves `CheckSaveTaskDlgBox` (`IDYES_SAVE = 6`, `IDNO_DONTSAVE = 7`, `IDCANCEL = 2`).
    pub fn respond_save_task_dialog(&mut self, button_id: u32) -> bool {
        let is_save_dlg = self
            .active_dialog
            .as_ref()
            .is_some_and(|d| d.dialog_res_id == IDD_SAVE_TASKDLG);
        if !is_save_dlg {
            return false;
        }
        let action = self.pending_save_action.take();
        self.active_dialog = None;
        match button_id {
            IDYES_SAVE => {
                self.last_saved_text = Some(self.edit_hwnd.text.clone());
                self.modified = false;
            }
            IDNO_DONTSAVE => {
                self.modified = false;
            }
            IDCANCEL => return true,
            _ => return false,
        }
        match action {
            Some(PendingSaveAction::NewDocument) => self.reset_to_untitled(),
            Some(PendingSaveAction::OpenDocument) => {
                self.open_dialog(IDD_ENCODING);
            }
            Some(PendingSaveAction::ExitApp) => {
                self.exit_requested = true;
            }
            None => {}
        }
        true
    }

    /// Applies the active Go To Line dialog (`IDD_GOTO = 14`), matching `GotoDlgProc`.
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
        let total_lines = self.edit_hwnd.text.bytes().filter(|&b| b == b'\n').count() + 1;
        if target_line == 0 || target_line > total_lines {
            if let Some(dlg) = self.active_dialog.as_mut() {
                dlg.set_dlg_item_text(IDC_GOTO_LINE_EDIT, total_lines.to_string());
            }
            return Err(load_string(31)
                .unwrap_or("The line number is beyond the total number of lines"));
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
            self.page_setup.margin_left_milli =
                PageSetupState::parse_margin(v, self.page_setup.margin_left_milli);
        }
        if let Some(v) = dlg.get_dlg_item_text(IDC_MARGIN_RIGHT) {
            self.page_setup.margin_right_milli =
                PageSetupState::parse_margin(v, self.page_setup.margin_right_milli);
        }
        if let Some(v) = dlg.get_dlg_item_text(IDC_MARGIN_TOP) {
            self.page_setup.margin_top_milli =
                PageSetupState::parse_margin(v, self.page_setup.margin_top_milli);
        }
        if let Some(v) = dlg.get_dlg_item_text(IDC_MARGIN_BOTTOM) {
            self.page_setup.margin_bottom_milli =
                PageSetupState::parse_margin(v, self.page_setup.margin_bottom_milli);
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

    /// Dispatches an authentic Windows 7 `notepad.exe` `WM_COMMAND` identifier.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_NEW => {
                if self.needs_save_prompt() {
                    self.pending_save_action = Some(PendingSaveAction::NewDocument);
                    self.open_dialog(IDD_SAVE_TASKDLG);
                } else {
                    self.reset_to_untitled();
                }
                true
            }
            IDM_OPEN => {
                if self.needs_save_prompt() {
                    self.pending_save_action = Some(PendingSaveAction::OpenDocument);
                    self.open_dialog(IDD_SAVE_TASKDLG);
                } else {
                    self.open_dialog(IDD_ENCODING);
                }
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
                if self.needs_save_prompt() {
                    self.pending_save_action = Some(PendingSaveAction::ExitApp);
                    self.open_dialog(IDD_SAVE_TASKDLG);
                } else {
                    self.exit_requested = true;
                }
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
                    self.clipboard =
                        self.edit_hwnd.text[self.sel_start..self.sel_end].to_string();
                    self.edit_hwnd
                        .text
                        .replace_range(self.sel_start..self.sel_end, "");
                    self.sel_end = self.sel_start;
                    self.modified = true;
                    self.update_status_bar();
                }
                true
            }
            IDM_COPY => {
                if self.sel_start < self.sel_end {
                    self.clipboard =
                        self.edit_hwnd.text[self.sel_start..self.sel_end].to_string();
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
                    self.edit_hwnd
                        .text
                        .replace_range(self.sel_start..self.sel_end, "");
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
                    self.last_status_before_wrap = self.status_bar_visible;
                    self.status_bar_visible = false;
                } else {
                    self.edit_hwnd.style |= WS_HSCROLL | ES_AUTOHSCROLL;
                    if self.last_status_before_wrap {
                        self.status_bar_visible = true;
                    }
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
            IDM_HELP_VIEW => {
                self.last_help_uri = Some(WIN7_HELP_URI);
                true
            }
            IDM_FONT | IDM_ABOUT => true,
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
            self.sel_anchor = start;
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

    /// Implements `FastReplaceAll`: replaces all occurrences of `search_query` with
    /// `replace_text` and resets the caret to `(0, 0)`.
    pub fn fast_replace_all(&mut self) -> usize {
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
            self.modified = true;
            self.update_status_bar();
        }
        count
    }

    /// Translates a Win32 accelerator key using `ACCEL_MAINACC` or `ACCEL_SLIPUPACC`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        let table = if self.run_by_setup {
            ACCEL_SLIPUPACC
        } else {
            ACCEL_MAINACC
        };
        table
            .iter()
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

    /// Renders either the active modal dialog or the main Notepad client area to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xF0, 0xF0, 0xF0, 0xFF]);
        }
        let disabled = self.disabled_menu_ids();
        let checked = self.checked_menu_ids();
        super::render_classic_notepad_rgba32(
            width,
            height,
            &super::ClassicNotepadVisuals {
                menu_bg: [0xF0, 0xF4, 0xFA, 0xFF],
                menu_border: [0xD6, 0xDE, 0xEB, 0xFF],
                status_bg: [0xF0, 0xF0, 0xF0, 0xFF],
                status_border: [0xD7, 0xD7, 0xD7, 0xFF],
                sel_bg: [0x33, 0x99, 0xFF, 0xFF],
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
    fn win7_pe_metadata_and_resource_tables_match_binary() {
        assert_eq!(PE_FILE_NAME, "notepad.exe");
        assert_eq!(PE_IMAGE_BYTES, 179_712);
        assert_eq!(PE_ENTRY_RVA, 0x3689);
        assert_eq!(PE_IMPORT_DLL_COUNT, 14);

        assert_eq!(ALL_DIALOGS.len(), 5);
        assert_eq!(DLG_PRINT_ABORT.res_id, 11);
        assert_eq!(DLG_PAGE_SETUP.res_id, 12);
        assert_eq!(DLG_GOTO.res_id, 14);
        assert_eq!(DLG_ENCODING.res_id, 15);
        assert_eq!(DLG_SAVE_TASKDLG.res_id, 3000);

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
        assert_eq!(MENU_MAIN[4].children[0].text, "View &Help");

        assert_eq!(ACCEL_MAINACC.len(), 17);
        assert_eq!(ACCEL_SLIPUPACC.len(), 21);
        assert_eq!(load_string(4), Some("Untitled"));
        assert_eq!(load_string(3001), Some("Do you want to save changes to %%?"));
        assert_eq!(load_string(3002), Some("&Save"));
        assert_eq!(load_string(3003), Some("Do&n't Save"));
    }

    #[test]
    fn dialog_trees_instantiate_in_template_order() {
        let mut np = Win7NotepadRecomp::default();
        assert_eq!(np.edit_hwnd.control_id, ID_EDIT);
        assert_eq!(np.edit_hwnd.ex_style, WS_EX_CLIENTEDGE);
        assert_eq!(np.statusbar_hwnd.control_id, ID_STATUSBAR);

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
    fn check_save_task_dialog_and_help_pane_behavior() {
        let mut np = Win7NotepadRecomp::default();
        np.open_document("readme.txt", "hello");
        np.set_text("hello world");
        assert!(np.modified);

        // File -> Exit prompts CheckSaveTaskDlgBox (3000) when modified.
        assert!(np.wm_command(IDM_EXIT));
        assert!(!np.exit_requested);
        let dlg = np.active_dialog().expect("TaskDialogIndirect opens");
        assert_eq!(dlg.dialog_res_id, IDD_SAVE_TASKDLG);
        assert_eq!(
            dlg.get_dlg_item_text(IDC_SAVE_PROMPT_TEXT),
            Some("Do you want to save changes to readme.txt?")
        );

        // Cancel keeps the app open and modified.
        assert!(np.respond_save_task_dialog(IDCANCEL));
        assert!(!np.exit_requested);
        assert!(np.modified);

        // Retry Exit -> Save commits last_saved_text and exits.
        assert!(np.wm_command(IDM_EXIT));
        assert!(np.respond_save_task_dialog(IDYES_SAVE));
        assert_eq!(np.last_saved_text.as_deref(), Some("hello world"));
        assert!(!np.modified);
        assert!(np.exit_requested);

        // Help -> View Help triggers Win7 HxHelpPane URI.
        assert!(np.wm_command(IDM_HELP_VIEW));
        assert_eq!(np.last_help_uri, Some(WIN7_HELP_URI));
    }

    #[test]
    fn editing_goto_wordwrap_menu_states_and_fast_replace_all() {
        let mut np = Win7NotepadRecomp::default();
        np.open_document_with_encoding("log.txt", "alpha\nbeta\nalpha\n", FileEncoding::Utf8);
        assert_eq!(np.encoding, FileEncoding::Utf8);

        let initial_menu = np.reset_menu_states();
        assert!(!initial_menu.cut_enabled);
        assert!(initial_menu.find_enabled);
        assert!(initial_menu.goto_enabled);
        assert!(initial_menu.status_bar_enabled);

        // Status bar + Word Wrap interaction (fLastStatus restoration).
        assert!(np.wm_command(IDM_STATUSBAR));
        assert!(np.statusbar_hwnd.visible);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        assert!(!np.statusbar_hwnd.visible);
        assert!(!np.reset_menu_states().goto_enabled);
        assert!(!np.reset_menu_states().status_bar_enabled);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(!np.word_wrap);
        assert!(np.statusbar_hwnd.visible);

        // Go To Line out-of-range clamps edit text to total lines, then valid jump succeeds.
        assert!(np.wm_command(IDM_GOTO));
        np.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GOTO_LINE_EDIT, "99");
        assert!(np.confirm_goto_dialog().is_err());
        assert_eq!(
            np.active_dialog()
                .unwrap()
                .get_dlg_item_text(IDC_GOTO_LINE_EDIT),
            Some("4")
        );
        np.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GOTO_LINE_EDIT, "2");
        assert_eq!(np.confirm_goto_dialog(), Ok(2));
        assert_eq!(np.caret_line_col(), (2, 1));

        // FastReplaceAll + Undo.
        np.search_query = "ALPHA".to_string();
        np.replace_text = "gamma".to_string();
        np.match_case = false;
        assert_eq!(np.fast_replace_all(), 2);
        assert_eq!(np.text(), "gamma\nbeta\ngamma\n");
        assert!(np.wm_command(IDM_UNDO));
        assert_eq!(np.text(), "alpha\nbeta\nalpha\n");

        // /.SETUP switches accelerator table to SlipUpAcc (Esc -> IDM_EXIT).
        assert_eq!(np.translate_accelerator(0x01, 0x001B), None);
        np.apply_command_line_flags("/W /.SETUP");
        assert_eq!(np.encoding, FileEncoding::UnicodeLe);
        assert!(np.run_by_setup);
        assert_eq!(
            np.translate_accelerator(0x01, 0x001B),
            Some(IDM_EXIT as u16)
        );
    }

    #[test]
    fn page_setup_defaults_and_rgba32_render() {
        let mut np = Win7NotepadRecomp::default();
        assert_eq!(np.page_setup.margin_left_milli, 750);
        assert_eq!(np.page_setup.margin_top_milli, 1000);
        assert_eq!(PageSetupState::metric_default().margin_left_milli, 2000);

        assert!(np.wm_command(IDM_PAGESETUP));
        np.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_HEADER_EDIT, "Win7 Header");
        np.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_MARGIN_LEFT, "1.25");
        assert!(np.confirm_page_setup_dialog());
        assert_eq!(np.page_setup.header, "Win7 Header");
        assert_eq!(np.page_setup.margin_left_milli, 1250);

        let fb = np.render_rgba32(160, 96);
        assert_eq!(fb.len(), 160 * 96 * 4);
    }

    #[test]
    fn win7_shortcuts_f5_wordwrap_statusbar_and_frame_diffs() {
        let mut np = Win7NotepadRecomp::default();
        assert!(np.wm_command(IDM_STATUSBAR));
        assert!(np.statusbar_hwnd.visible);
        let empty_frame = np.render_rgba32(480, 260);

        for ch in "Win7".chars() {
            assert!(np.handle_char(ch));
        }
        assert_eq!(np.text(), "Win7");
        assert!(np.statusbar_hwnd.text.contains("Ln 1, Col 5"));
        let typed_frame = np.render_rgba32(480, 260);
        assert_ne!(empty_frame, typed_frame, "typing must update Win7 RGBA32 frame");

        // Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+Z
        assert!(np.handle_key_down(0x41, true, false));
        assert!(np.handle_key_down(0x43, true, false));
        assert_eq!(np.clipboard, "Win7");
        assert!(np.handle_key_down(0x58, true, false));
        assert_eq!(np.text(), "");
        assert!(np.handle_key_down(0x56, true, false));
        assert_eq!(np.text(), "Win7");
        assert!(np.handle_key_down(0x5A, true, false));
        assert_eq!(np.text(), "");
        assert!(np.handle_key_down(0x56, true, false));

        // F5 Time/Date insert
        assert!(np.handle_key_down(0x74, false, false));
        assert!(np.text().len() > 4);
        let f5_frame = np.render_rgba32(480, 260);
        assert_ne!(typed_frame, f5_frame, "F5 Time/Date must update Win7 RGBA32 frame");

        // Word Wrap toggle changes layout and frame on a long line
        np.set_text("0123456789 ".repeat(14));
        let unwrapped = np.render_rgba32(480, 260);
        assert!(np.wm_command(IDM_WORDWRAP));
        assert!(np.word_wrap);
        let wrapped = np.render_rgba32(480, 260);
        assert_ne!(unwrapped, wrapped, "Word Wrap toggle must change Win7 RGBA32 frame");
    }

    #[test]
    fn win7_parity_menu_hover_dropdown_find_prev_shift_select_and_crlf() {
        let mut np = Win7NotepadRecomp::default();
        np.open_document("win7.txt", "first line\r\nsecond first");
        let base_fb = np.render_rgba32(480, 260);

        // Menu bar hover + dropdown open + Escape close.
        assert!(np.handle_mouse_move(14, 10, 480));
        assert_eq!(np.hovered_menu(), Some(0));
        let hover_fb = np.render_rgba32(480, 260);
        assert_ne!(base_fb, hover_fb, "menu hover must update Win7 frame");
        assert!(np.handle_mouse_down(14, 10, 480));
        assert_eq!(np.active_menu(), Some(0));
        let drop_fb = np.render_rgba32(480, 260);
        assert_ne!(hover_fb, drop_fb, "open dropdown must update Win7 frame");
        assert!(np.handle_key_down(0x1B, false, false));
        assert_eq!(np.active_menu(), None);

        // FindNext + Shift+F3 FindPrev.
        np.search_query = "first".to_string();
        assert!(np.handle_key_down(0x72, false, false));
        assert_eq!((np.sel_start, np.sel_end), (0, 5));
        assert!(np.handle_key_down(0x72, false, false));
        assert_eq!((np.sel_start, np.sel_end), (19, 24));
        assert!(np.handle_key_down(0x72, false, true));
        assert_eq!((np.sel_start, np.sel_end), (0, 5));

        // Shift+End selection and Down arrow line movement.
        np.set_selection(0, 0);
        assert!(np.handle_key_down(0x23, false, true));
        assert_eq!(&np.text()[np.sel_start..np.sel_end], "first line");
        np.set_selection(0, 0);
        assert!(np.handle_key_down(0x28, false, false)); // Down
        assert_eq!(np.caret_line_col(), (2, 1));
        assert!(np.handle_key_down(0x08, false, false)); // Backspace removes full CRLF
        assert_eq!(np.text(), "first linesecond first");
    }
}
