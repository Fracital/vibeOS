// PORT-REF: calc.exe:resource.h:IDD_SCIENTIFIC
// PORT-REF: calc.exe:calc.rc:IDD_SCIENTIFIC
// PORT-REF: calc.exe:scikeys.c:keys

//! Resource definitions, control IDs, menus, dialog templates, string tables,
//! accelerator table, and key colors ported 1:1 from NT 5.1 `calc.exe`.

// Dialog IDs (resource.h)
// PORT-REF: calc.exe:resource.h:IDD_SCIENTIFIC
pub const IDD_SCIENTIFIC: u16 = 101;
pub const IDD_STANDARD: u16 = 102;
pub const IDD_SB: u16 = 103;
pub const IDD_TIMEOUT: u16 = 104;
pub const IDD_PROGRAMMER: u16 = 110;

// Accelerator table (resource.h)
// PORT-REF: calc.exe:resource.h:IDA_ACCELTABLE
pub const IDA_ACCELTABLE: u16 = 105;

// Menu resource IDs (resource.h)
// PORT-REF: calc.exe:resource.h:IDM_CALCMENU
pub const IDM_CALCMENU: u16 = 106;
pub const IDM_DECCALCMENU: u16 = 107;
pub const IDM_HEXCALCMENU: u16 = 108;
pub const IDM_HELPPOPUP: u16 = 109;
pub const IDM_PROGCALCMENU: u16 = 111;

// Menu command IDs (resource.h, consecutive block 300..=317)
// PORT-REF: calc.exe:resource.h:IDM_COPY
pub const IDM_FIRSTMENU: u16 = IDM_COPY;
pub const IDM_COPY: u16 = 300;
pub const IDM_PASTE: u16 = 301;
pub const IDM_ABOUT: u16 = 302;
pub const IDM_USE_SEPARATOR: u16 = 303;
pub const IDM_SC: u16 = 304;
pub const IDM_SSC: u16 = 305;
pub const IDM_HEX: u16 = 306;
pub const IDM_DEC: u16 = 307;
pub const IDM_OCT: u16 = 308;
pub const IDM_BIN: u16 = 309;
pub const IDM_QWORD: u16 = 310;
pub const IDM_DWORD: u16 = 311;
pub const IDM_WORD: u16 = 312;
pub const IDM_BYTE: u16 = 313;
pub const IDM_DEG: u16 = 314;
pub const IDM_RAD: u16 = 315;
pub const IDM_GRAD: u16 = 316;
pub const IDM_HELPTOPICS: u16 = 317;
pub const IDM_PROGRAMMER: u16 = 318;
pub const IDM_LASTMENU: u16 = IDM_PROGRAMMER;

// Radix / Angle / Word-width radio button aliases (resource.h)
// PORT-REF: calc.exe:resource.h:IDC_HEX
pub const IDC_HEX: u16 = IDM_HEX;
pub const IDC_DEC: u16 = IDM_DEC;
pub const IDC_OCT: u16 = IDM_OCT;
pub const IDC_BIN: u16 = IDM_BIN;

pub const IDC_DEG: u16 = IDM_DEG;
pub const IDC_RAD: u16 = IDM_RAD;
pub const IDC_GRAD: u16 = IDM_GRAD;

pub const IDC_QWORD: u16 = IDM_QWORD;
pub const IDC_DWORD: u16 = IDM_DWORD;
pub const IDC_WORD: u16 = IDM_WORD;
pub const IDC_BYTE: u16 = IDM_BYTE;

// Internal right-shift operator code (scicalc.h)
// PORT-REF: calc.exe:scicalc.h:RSHF
pub const RSHF: u16 = 7;

// Key control IDs (resource.h, consecutive 80..=141 matching string table)
// PORT-REF: calc.exe:resource.h:IDC_SIGN
pub const IDC_FIRSTCONTROL: u16 = IDC_SIGN;
pub const IDC_SIGN: u16 = 80;
pub const IDC_CLEAR: u16 = 81;
pub const IDC_CENTR: u16 = 82;
pub const IDC_BACK: u16 = 83;
pub const IDC_STAT: u16 = 84;
pub const IDC_PNT: u16 = 85;

// Modern History flyout control IDs (Win 10/11 Calculator extension).
pub const IDC_HISTORY_TOGGLE: u16 = 410;
pub const IDC_HISTORY_CLEAR: u16 = 411;
pub const IDC_HISTORY_ENTRY_BASE: u16 = 420;

// Binary operators: IDC_AND..=IDC_PWR (86..=95)
// PORT-REF: calc.exe:resource.h:IDC_AND
pub const IDC_AND: u16 = 86;
pub const IDC_OR: u16 = 87;
pub const IDC_XOR: u16 = 88;
pub const IDC_LSHF: u16 = 89;
pub const IDC_DIV: u16 = 90;
pub const IDC_MUL: u16 = 91;
pub const IDC_ADD: u16 = 92;
pub const IDC_SUB: u16 = 93;
pub const IDC_MOD: u16 = 94;
pub const IDC_PWR: u16 = 95;

// Unary operators: IDC_CHOP..=IDC_EQU (96..=112)
// PORT-REF: calc.exe:resource.h:IDC_CHOP
pub const IDC_CHOP: u16 = 96;
pub const IDC_COM: u16 = 97;
pub const IDC_SIN: u16 = 98;
pub const IDC_COS: u16 = 99;
pub const IDC_TAN: u16 = 100;
pub const IDC_LN: u16 = 101;
pub const IDC_LOG: u16 = 102;
pub const IDC_SQRT: u16 = 103;
pub const IDC_SQR: u16 = 104;
pub const IDC_CUB: u16 = 105;
pub const IDC_FAC: u16 = 106;
pub const IDC_REC: u16 = 107;
pub const IDC_DMS: u16 = 108;
pub const IDC_PERCENT: u16 = 109;
pub const IDC_FE: u16 = 110;
pub const IDC_PI: u16 = 111;
pub const IDC_EQU: u16 = 112;

// Memory buttons (113..=116)
// PORT-REF: calc.exe:resource.h:IDC_MCLEAR
pub const IDC_MCLEAR: u16 = 113;
pub const IDC_RECALL: u16 = 114;
pub const IDC_STORE: u16 = 115;
pub const IDC_MPLUS: u16 = 116;

// Scientific exponent entry (117)
pub const IDC_EXP: u16 = 117;

// Statistics buttons (118..=121)
pub const IDC_AVE: u16 = 118;
pub const IDC_B_SUM: u16 = 119;
pub const IDC_DEV: u16 = 120;
pub const IDC_DATA: u16 = 121;

// Parentheses (122..=123)
pub const IDC_OPENP: u16 = 122;
pub const IDC_CLOSEP: u16 = 123;

// Digit keys 0..=F (124..=139, strictly consecutive)
// PORT-REF: calc.exe:resource.h:IDC_0
pub const IDC_0: u16 = 124;
pub const IDC_1: u16 = 125;
pub const IDC_2: u16 = 126;
pub const IDC_3: u16 = 127;
pub const IDC_4: u16 = 128;
pub const IDC_5: u16 = 129;
pub const IDC_6: u16 = 130;
pub const IDC_7: u16 = 131;
pub const IDC_8: u16 = 132;
pub const IDC_9: u16 = 133;
pub const IDC_A: u16 = 134;
pub const IDC_B: u16 = 135;
pub const IDC_C: u16 = 136;
pub const IDC_D: u16 = 137;
pub const IDC_E: u16 = 138;
pub const IDC_F: u16 = 139;

// Modifier checkboxes (140..=141)
pub const IDC_INV: u16 = 140;
pub const IDC_HYP: u16 = 141;
pub const IDC_LASTCONTROL: u16 = IDC_HYP;

// Display and indicator control IDs (resource.h)
// PORT-REF: calc.exe:resource.h:IDC_MEMTEXT
pub const IDC_MEMTEXT: u16 = 401;
pub const IDC_PARTEXT: u16 = 402;
pub const IDC_DISPLAY: u16 = 403;

// Statistics box control IDs (resource.h)
pub const IDC_CD: u16 = 404;
pub const IDC_CAD: u16 = 405;
pub const ENDBOX: u16 = 406;
pub const IDC_STATLIST: u16 = 407;
pub const IDC_NUMTEXT: u16 = 408;
pub const IDC_NTEXT: u16 = 409;
pub const IDC_LOAD: u16 = 410;
pub const IDC_FOCUS: u16 = 411;
/// Memory subtract (`M-`, Ctrl+Q) extension command ID.
pub const IDC_MMINUS: u16 = 412;

pub const IDC_SIZERCONTROL: u16 = 1000;
pub const IDC_STATIC: u16 = 0xFFFF;

// Error codes (scicalc.h)
// PORT-REF: calc.exe:scicalc.h:SCERR_DIVIDEZERO
pub const SCERR_DIVIDEZERO: usize = 0;
pub const SCERR_DOMAIN: usize = 1;
pub const SCERR_UNDEFINED: usize = 2;
pub const SCERR_POS_INFINITY: usize = 3;
pub const SCERR_NEG_INFINITY: usize = 4;
pub const SCERR_ABORTED: usize = 5;

// String table IDs (resource.h)
// PORT-REF: calc.exe:resource.h:IDS_FIRSTKEY
pub const IDS_FIRSTKEY: usize = 0;
pub const IDS_DECIMAL: usize = 5;
pub const IDS_RADIX: usize = 60;
pub const IDS_HEX_MODES: usize = 64;
pub const IDS_DEC_MODES: usize = 68;
pub const IDS_ERRORS: usize = 71;
pub const IDS_OUTOFMEM: usize = 77;
pub const IDS_TIMEOUT: usize = 78;
pub const IDS_HELPFILE: usize = 79;
pub const IDS_NOPASTE: usize = 80;
pub const IDS_STATMEM: usize = 81;
pub const IDS_CHMHELPFILE: usize = 82;
pub const IDS_CALC: usize = 83;
pub const IDS_NOMEM: usize = 84;
pub const CSTRINGS: usize = IDS_NOMEM;

// Exact NT 5.1 error strings (calc.rc STRINGTABLE IDS_ERRORS..=76)
// PORT-REF: calc.exe:calc.rc:IDS_ERRORS
pub const ERROR_STRINGS: [&str; 6] = [
    "Cannot divide by zero.",
    "Invalid input for function.",
    "Result of function is undefined.",
    "Error: Positive Infinity.",
    "Error: Negative Infinity.",
    "Operation was canceled.",
];

// Exact NT 5.1 string table (calc.rc STRINGTABLE 0..=84)
// PORT-REF: calc.exe:calc.rc:STRINGTABLE
pub const STRING_TABLE: [&str; CSTRINGS + 1] = [
    "+/-",       // 0  IDS_FIRSTKEY / IDC_SIGN
    "C",         // 1  IDC_CLEAR
    "CE",        // 2  IDC_CENTR
    "Backspace", // 3  IDC_BACK
    "Sta",       // 4  IDC_STAT
    ".",         // 5  IDS_DECIMAL / IDC_PNT
    "And",       // 6  IDC_AND
    "Or",        // 7  IDC_OR
    "Xor",       // 8  IDC_XOR
    "Lsh",       // 9  IDC_LSHF
    "/",         // 10 IDC_DIV
    "*",         // 11 IDC_MUL
    "+",         // 12 IDC_ADD
    "-",         // 13 IDC_SUB
    "Mod",       // 14 IDC_MOD
    "x^y",       // 15 IDC_PWR
    "Int",       // 16 IDC_CHOP
    "Not",       // 17 IDC_COM
    "sin",       // 18 IDC_SIN
    "cos",       // 19 IDC_COS
    "tan",       // 20 IDC_TAN
    "ln",        // 21 IDC_LN
    "log",       // 22 IDC_LOG
    "sqrt",      // 23 IDC_SQRT
    "x^2",       // 24 IDC_SQR
    "x^3",       // 25 IDC_CUB
    "n!",        // 26 IDC_FAC
    "1/x",       // 27 IDC_REC
    "dms",       // 28 IDC_DMS
    "%",         // 29 IDC_PERCENT
    "F-E",       // 30 IDC_FE
    "pi",        // 31 IDC_PI
    "=",         // 32 IDC_EQU
    "MC",        // 33 IDC_MCLEAR
    "MR",        // 34 IDC_RECALL
    "MS",        // 35 IDC_STORE
    "M+",        // 36 IDC_MPLUS
    "Exp",       // 37 IDC_EXP
    "Ave",       // 38 IDC_AVE
    "Sum",       // 39 IDC_B_SUM
    "s",         // 40 IDC_DEV
    "Dat",       // 41 IDC_DATA
    "(",         // 42 IDC_OPENP
    ")",         // 43 IDC_CLOSEP
    "0",         // 44 IDC_0
    "1",         // 45 IDC_1
    "2",         // 46 IDC_2
    "3",         // 47 IDC_3
    "4",         // 48 IDC_4
    "5",         // 49 IDC_5
    "6",         // 50 IDC_6
    "7",         // 51 IDC_7
    "8",         // 52 IDC_8
    "9",         // 53 IDC_9
    "A",         // 54 IDC_A
    "B",         // 55 IDC_B
    "C",         // 56 IDC_C
    "D",         // 57 IDC_D
    "E",         // 58 IDC_E
    "F",         // 59 IDC_F
    "Hex",       // 60 IDS_RADIX
    "Dec",       // 61
    "Oct",       // 62
    "Bin",       // 63
    "Qword",     // 64 IDS_HEX_MODES
    "Dword",     // 65
    "Word",      // 66
    "Byte",      // 67
    "Degrees",   // 68 IDS_DEC_MODES
    "Radians",   // 69
    "Grads",     // 70
    "Cannot divide by zero.",                                                                      // 71 IDS_ERRORS
    "Invalid input for function.",                                                                 // 72
    "Result of function is undefined.",                                                            // 73
    "Error: Positive Infinity.",                                                                   // 74
    "Error: Negative Infinity.",                                                                   // 75
    "Operation was canceled.",                                                                     // 76
    "Calc does not have enough memory to continue.",                                               // 77 IDS_OUTOFMEM
    "The requested function may take a very long time to complete.\rDo you want to abort the operation now?", // 78 IDS_TIMEOUT
    "calc.hlp",                                                                                    // 79 IDS_HELPFILE
    "Cannot open Clipboard.",                                                                      // 80 IDS_NOPASTE
    "There is not enough memory for data.\rClose one or more programs, and then try again.",       // 81 IDS_STATMEM
    "calc.chm",                                                                                    // 82 IDS_CHMHELPFILE
    "Calculator",                                                                                  // 83 IDS_CALC
    "Not Enough Memory",                                                                           // 84 IDS_NOMEM
];

/// Menu item entry ported from `calc.rc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuItem {
    Command {
        id: u16,
        text: &'static str,
    },
    Separator,
}

/// Top-level popup menu ported from `calc.rc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuPopup {
    pub title: &'static str,
    pub items: &'static [MenuItem],
}

/// Complete menu bar resource ported from `calc.rc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuResource {
    pub id: u16,
    pub popups: &'static [MenuPopup],
}

const EDIT_MENU_ITEMS: &[MenuItem] = &[
    MenuItem::Command {
        id: IDM_COPY,
        text: "&Copy\tCtrl+C",
    },
    MenuItem::Command {
        id: IDM_PASTE,
        text: "&Paste\tCtrl+V",
    },
];

const HELP_MENU_ITEMS: &[MenuItem] = &[
    MenuItem::Command {
        id: IDM_HELPTOPICS,
        text: "&Help Topics ",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_ABOUT,
        text: "&About Calculator",
    },
];

const VIEW_STD_ITEMS: &[MenuItem] = &[
    MenuItem::Command {
        id: IDM_SSC,
        text: "S&tandard",
    },
    MenuItem::Command {
        id: IDM_SC,
        text: "&Scientific",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_USE_SEPARATOR,
        text: "D&igit grouping",
    },
];

const VIEW_DEC_ITEMS: &[MenuItem] = &[
    MenuItem::Command {
        id: IDM_SSC,
        text: "S&tandard",
    },
    MenuItem::Command {
        id: IDM_SC,
        text: "&Scientific",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_HEX,
        text: "&Hex\tF5",
    },
    MenuItem::Command {
        id: IDM_DEC,
        text: "&Decimal\tF6",
    },
    MenuItem::Command {
        id: IDM_OCT,
        text: "&Octal\tF7",
    },
    MenuItem::Command {
        id: IDM_BIN,
        text: "&Binary\tF8",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_DEG,
        text: "D&egrees\tF2",
    },
    MenuItem::Command {
        id: IDM_RAD,
        text: "&Radians\tF3",
    },
    MenuItem::Command {
        id: IDM_GRAD,
        text: "&Grads\tF4",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_USE_SEPARATOR,
        text: "D&igit grouping",
    },
];

const VIEW_HEX_ITEMS: &[MenuItem] = &[
    MenuItem::Command {
        id: IDM_SSC,
        text: "S&tandard",
    },
    MenuItem::Command {
        id: IDM_SC,
        text: "&Scientific",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_HEX,
        text: "&Hex\tF5",
    },
    MenuItem::Command {
        id: IDM_DEC,
        text: "&Decimal\tF6",
    },
    MenuItem::Command {
        id: IDM_OCT,
        text: "&Octal\tF7",
    },
    MenuItem::Command {
        id: IDM_BIN,
        text: "&Binary\tF8",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_QWORD,
        text: "&Qword\tF12",
    },
    MenuItem::Command {
        id: IDM_DWORD,
        text: "Dwo&rd\tF2",
    },
    MenuItem::Command {
        id: IDM_WORD,
        text: "&Word\tF3",
    },
    MenuItem::Command {
        id: IDM_BYTE,
        text: "B&yte\tF4",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_USE_SEPARATOR,
        text: "D&igit grouping",
    },
];

// PORT-REF: calc.exe:calc.rc:IDM_CALCMENU
pub const MENU_STANDARD: MenuResource = MenuResource {
    id: IDM_CALCMENU,
    popups: &[
        MenuPopup {
            title: "&Edit",
            items: EDIT_MENU_ITEMS,
        },
        MenuPopup {
            title: "&View",
            items: VIEW_STD_ITEMS,
        },
        MenuPopup {
            title: "&Help",
            items: HELP_MENU_ITEMS,
        },
    ],
};

// PORT-REF: calc.exe:calc.rc:IDM_DECCALCMENU
pub const MENU_SCIENTIFIC_DEC: MenuResource = MenuResource {
    id: IDM_DECCALCMENU,
    popups: &[
        MenuPopup {
            title: "&Edit",
            items: EDIT_MENU_ITEMS,
        },
        MenuPopup {
            title: "&View",
            items: VIEW_DEC_ITEMS,
        },
        MenuPopup {
            title: "&Help",
            items: HELP_MENU_ITEMS,
        },
    ],
};

// PORT-REF: calc.exe:calc.rc:IDM_HEXCALCMENU
pub const MENU_SCIENTIFIC_HEX: MenuResource = MenuResource {
    id: IDM_HEXCALCMENU,
    popups: &[
        MenuPopup {
            title: "&Edit",
            items: EDIT_MENU_ITEMS,
        },
        MenuPopup {
            title: "&View",
            items: VIEW_HEX_ITEMS,
        },
        MenuPopup {
            title: "&Help",
            items: HELP_MENU_ITEMS,
        },
    ],
};

const VIEW_PROG_ITEMS: &[MenuItem] = &[
    MenuItem::Command {
        id: IDM_SSC,
        text: "S&tandard",
    },
    MenuItem::Command {
        id: IDM_SC,
        text: "&Scientific",
    },
    MenuItem::Command {
        id: IDM_PROGRAMMER,
        text: "&Programmer",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_HEX,
        text: "&Hex\tF5",
    },
    MenuItem::Command {
        id: IDM_DEC,
        text: "&Decimal\tF6",
    },
    MenuItem::Command {
        id: IDM_OCT,
        text: "&Octal\tF7",
    },
    MenuItem::Command {
        id: IDM_BIN,
        text: "&Binary\tF8",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_QWORD,
        text: "&Qword\tF12",
    },
    MenuItem::Command {
        id: IDM_DWORD,
        text: "Dwo&rd\tF2",
    },
    MenuItem::Command {
        id: IDM_WORD,
        text: "&Word\tF3",
    },
    MenuItem::Command {
        id: IDM_BYTE,
        text: "B&yte\tF4",
    },
    MenuItem::Separator,
    MenuItem::Command {
        id: IDM_USE_SEPARATOR,
        text: "D&igit grouping",
    },
];

pub const MENU_PROGRAMMER: MenuResource = MenuResource {
    id: IDM_PROGCALCMENU,
    popups: &[
        MenuPopup {
            title: "&Edit",
            items: EDIT_MENU_ITEMS,
        },
        MenuPopup {
            title: "&View",
            items: VIEW_PROG_ITEMS,
        },
        MenuPopup {
            title: "&Help",
            items: HELP_MENU_ITEMS,
        },
    ],
};

/// Control kind in `IDD_STANDARD` and `IDD_SCIENTIFIC`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlKind {
    Edit,
    Button,
    CheckBox,
    RadioButton,
    GroupBox,
    CText,
    LText,
}

/// Dialog control geometry in dialog units (DLU) from `calc.rc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ControlTemplate {
    pub id: u16,
    pub kind: ControlKind,
    pub text: &'static str,
    pub x: i16,
    pub y: i16,
    pub w: i16,
    pub h: i16,
}

/// Dialog template in dialog units (DLU) from `calc.rc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DialogTemplate {
    pub id: u16,
    pub width: i16,
    pub height: i16,
    pub caption: &'static str,
    pub class_name: &'static str,
    pub menu_id: u16,
    pub controls: &'static [ControlTemplate],
}

// PORT-REF: calc.exe:calc.rc:IDD_STANDARD
pub const STANDARD_CONTROLS: &[ControlTemplate] = &[
    ControlTemplate { id: IDC_DISPLAY, kind: ControlKind::Edit, text: "", x: 5, y: 1, w: 159, h: 14 },
    ControlTemplate { id: IDC_MCLEAR, kind: ControlKind::Button, text: "MC", x: 5, y: 45, w: 24, h: 18 },
    ControlTemplate { id: IDC_RECALL, kind: ControlKind::Button, text: "MR", x: 5, y: 65, w: 24, h: 18 },
    ControlTemplate { id: IDC_STORE, kind: ControlKind::Button, text: "MS", x: 5, y: 85, w: 24, h: 18 },
    ControlTemplate { id: IDC_MPLUS, kind: ControlKind::Button, text: "M+", x: 5, y: 105, w: 24, h: 18 },
    ControlTemplate { id: IDC_7, kind: ControlKind::Button, text: "7", x: 36, y: 45, w: 24, h: 18 },
    ControlTemplate { id: IDC_4, kind: ControlKind::Button, text: "4", x: 36, y: 65, w: 24, h: 18 },
    ControlTemplate { id: IDC_1, kind: ControlKind::Button, text: "1", x: 36, y: 85, w: 24, h: 18 },
    ControlTemplate { id: IDC_0, kind: ControlKind::Button, text: "0", x: 36, y: 105, w: 24, h: 18 },
    ControlTemplate { id: IDC_8, kind: ControlKind::Button, text: "8", x: 62, y: 45, w: 24, h: 18 },
    ControlTemplate { id: IDC_5, kind: ControlKind::Button, text: "5", x: 62, y: 65, w: 24, h: 18 },
    ControlTemplate { id: IDC_2, kind: ControlKind::Button, text: "2", x: 62, y: 85, w: 24, h: 18 },
    ControlTemplate { id: IDC_SIGN, kind: ControlKind::Button, text: "+/-", x: 62, y: 105, w: 24, h: 18 },
    ControlTemplate { id: IDC_9, kind: ControlKind::Button, text: "9", x: 88, y: 45, w: 24, h: 18 },
    ControlTemplate { id: IDC_6, kind: ControlKind::Button, text: "6", x: 88, y: 65, w: 24, h: 18 },
    ControlTemplate { id: IDC_3, kind: ControlKind::Button, text: "3", x: 88, y: 85, w: 24, h: 18 },
    ControlTemplate { id: IDC_PNT, kind: ControlKind::Button, text: ".", x: 88, y: 105, w: 24, h: 18 },
    ControlTemplate { id: IDC_DIV, kind: ControlKind::Button, text: "/", x: 114, y: 45, w: 24, h: 18 },
    ControlTemplate { id: IDC_MUL, kind: ControlKind::Button, text: "*", x: 114, y: 65, w: 24, h: 18 },
    ControlTemplate { id: IDC_SUB, kind: ControlKind::Button, text: "-", x: 114, y: 85, w: 24, h: 18 },
    ControlTemplate { id: IDC_ADD, kind: ControlKind::Button, text: "+", x: 114, y: 105, w: 24, h: 18 },
    ControlTemplate { id: IDC_EQU, kind: ControlKind::Button, text: "=", x: 140, y: 105, w: 24, h: 18 },
    ControlTemplate { id: IDC_BACK, kind: ControlKind::Button, text: "Backspace", x: 36, y: 23, w: 42, h: 18 },
    ControlTemplate { id: IDC_CENTR, kind: ControlKind::Button, text: "CE", x: 80, y: 23, w: 41, h: 18 },
    ControlTemplate { id: IDC_CLEAR, kind: ControlKind::Button, text: "C", x: 123, y: 23, w: 41, h: 18 },
    ControlTemplate { id: IDC_MEMTEXT, kind: ControlKind::CText, text: "", x: 8, y: 24, w: 18, h: 16 },
    ControlTemplate { id: IDC_REC, kind: ControlKind::Button, text: "1/x", x: 140, y: 85, w: 24, h: 18 },
    ControlTemplate { id: IDC_SQRT, kind: ControlKind::Button, text: "sqrt", x: 140, y: 45, w: 24, h: 18 },
    ControlTemplate { id: IDC_PERCENT, kind: ControlKind::Button, text: "%", x: 140, y: 65, w: 24, h: 18 },
    ControlTemplate { id: IDC_SIZERCONTROL, kind: ControlKind::LText, text: "", x: 0, y: 127, w: 1, h: 1 },
];

// PORT-REF: calc.exe:calc.rc:IDD_SCIENTIFIC
pub const SCIENTIFIC_CONTROLS: &[ControlTemplate] = &[
    ControlTemplate { id: IDC_DISPLAY, kind: ControlKind::Edit, text: "", x: 5, y: 1, w: 305, h: 14 },
    ControlTemplate { id: IDC_HYP, kind: ControlKind::CheckBox, text: "Hyp", x: 49, y: 41, w: 34, h: 10 },
    ControlTemplate { id: IDC_INV, kind: ControlKind::CheckBox, text: "Inv", x: 8, y: 41, w: 34, h: 10 },
    ControlTemplate { id: IDC_STATIC, kind: ControlKind::GroupBox, text: "", x: 5, y: 34, w: 84, h: 20 },
    ControlTemplate { id: IDC_STAT, kind: ControlKind::Button, text: "Sta", x: 5, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_HEX, kind: ControlKind::RadioButton, text: "Hex", x: 8, y: 21, w: 30, h: 10 },
    ControlTemplate { id: IDC_DEC, kind: ControlKind::RadioButton, text: "Dec", x: 41, y: 21, w: 30, h: 10 },
    ControlTemplate { id: IDC_OCT, kind: ControlKind::RadioButton, text: "Oct", x: 74, y: 21, w: 30, h: 10 },
    ControlTemplate { id: IDC_BIN, kind: ControlKind::RadioButton, text: "Bin", x: 107, y: 21, w: 30, h: 10 },
    ControlTemplate { id: IDC_STATIC, kind: ControlKind::GroupBox, text: "", x: 5, y: 14, w: 141, h: 20 },
    ControlTemplate { id: IDC_STATIC, kind: ControlKind::GroupBox, text: "", x: 147, y: 14, w: 163, h: 20 },
    ControlTemplate { id: IDC_DEG, kind: ControlKind::RadioButton, text: "Degrees", x: 150, y: 21, w: 41, h: 10 },
    ControlTemplate { id: IDC_RAD, kind: ControlKind::RadioButton, text: "Radians", x: 204, y: 21, w: 41, h: 10 },
    ControlTemplate { id: IDC_GRAD, kind: ControlKind::RadioButton, text: "Grads", x: 258, y: 21, w: 41, h: 10 },
    ControlTemplate { id: IDC_QWORD, kind: ControlKind::RadioButton, text: "Qword", x: 150, y: 21, w: 38, h: 10 },
    ControlTemplate { id: IDC_DWORD, kind: ControlKind::RadioButton, text: "Dword", x: 190, y: 21, w: 38, h: 10 },
    ControlTemplate { id: IDC_WORD, kind: ControlKind::RadioButton, text: "Word", x: 230, y: 21, w: 38, h: 10 },
    ControlTemplate { id: IDC_BYTE, kind: ControlKind::RadioButton, text: "Byte", x: 270, y: 21, w: 38, h: 10 },
    ControlTemplate { id: IDC_AVE, kind: ControlKind::Button, text: "Ave", x: 5, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_B_SUM, kind: ControlKind::Button, text: "Sum", x: 5, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_DEV, kind: ControlKind::Button, text: "s", x: 5, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_DATA, kind: ControlKind::Button, text: "Dat", x: 5, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_FE, kind: ControlKind::Button, text: "F-E", x: 38, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_DMS, kind: ControlKind::Button, text: "dms", x: 38, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_SIN, kind: ControlKind::Button, text: "sin", x: 38, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_COS, kind: ControlKind::Button, text: "cos", x: 38, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_TAN, kind: ControlKind::Button, text: "tan", x: 38, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_OPENP, kind: ControlKind::Button, text: "(", x: 64, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_EXP, kind: ControlKind::Button, text: "Exp", x: 64, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_PWR, kind: ControlKind::Button, text: "x^y", x: 64, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_CUB, kind: ControlKind::Button, text: "x^3", x: 64, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_SQR, kind: ControlKind::Button, text: "x^2", x: 64, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_CLOSEP, kind: ControlKind::Button, text: ")", x: 90, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_LN, kind: ControlKind::Button, text: "ln", x: 90, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_LOG, kind: ControlKind::Button, text: "log", x: 90, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_FAC, kind: ControlKind::Button, text: "n!", x: 90, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_REC, kind: ControlKind::Button, text: "1/x", x: 90, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_MCLEAR, kind: ControlKind::Button, text: "MC", x: 123, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_RECALL, kind: ControlKind::Button, text: "MR", x: 123, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_STORE, kind: ControlKind::Button, text: "MS", x: 123, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_MPLUS, kind: ControlKind::Button, text: "M+", x: 123, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_PI, kind: ControlKind::Button, text: "pi", x: 123, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_7, kind: ControlKind::Button, text: "7", x: 156, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_4, kind: ControlKind::Button, text: "4", x: 156, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_1, kind: ControlKind::Button, text: "1", x: 156, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_0, kind: ControlKind::Button, text: "0", x: 156, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_A, kind: ControlKind::Button, text: "A", x: 156, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_8, kind: ControlKind::Button, text: "8", x: 182, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_5, kind: ControlKind::Button, text: "5", x: 182, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_2, kind: ControlKind::Button, text: "2", x: 182, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_SIGN, kind: ControlKind::Button, text: "+/-", x: 182, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_B, kind: ControlKind::Button, text: "B", x: 182, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_9, kind: ControlKind::Button, text: "9", x: 208, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_6, kind: ControlKind::Button, text: "6", x: 208, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_3, kind: ControlKind::Button, text: "3", x: 208, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_PNT, kind: ControlKind::Button, text: ".", x: 208, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_C, kind: ControlKind::Button, text: "C", x: 208, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_DIV, kind: ControlKind::Button, text: "/", x: 234, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_MUL, kind: ControlKind::Button, text: "*", x: 234, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_SUB, kind: ControlKind::Button, text: "-", x: 234, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_ADD, kind: ControlKind::Button, text: "+", x: 234, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_D, kind: ControlKind::Button, text: "D", x: 234, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_MOD, kind: ControlKind::Button, text: "Mod", x: 260, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_OR, kind: ControlKind::Button, text: "OR", x: 260, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_LSHF, kind: ControlKind::Button, text: "Lsh", x: 260, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_EQU, kind: ControlKind::Button, text: "=", x: 260, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_E, kind: ControlKind::Button, text: "E", x: 260, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_AND, kind: ControlKind::Button, text: "And", x: 286, y: 60, w: 24, h: 18 },
    ControlTemplate { id: IDC_XOR, kind: ControlKind::Button, text: "Xor", x: 286, y: 80, w: 24, h: 18 },
    ControlTemplate { id: IDC_COM, kind: ControlKind::Button, text: "Not", x: 286, y: 100, w: 24, h: 18 },
    ControlTemplate { id: IDC_CHOP, kind: ControlKind::Button, text: "Int", x: 286, y: 120, w: 24, h: 18 },
    ControlTemplate { id: IDC_F, kind: ControlKind::Button, text: "F", x: 286, y: 140, w: 24, h: 18 },
    ControlTemplate { id: IDC_BACK, kind: ControlKind::Button, text: "Backspace", x: 177, y: 38, w: 43, h: 18 },
    ControlTemplate { id: IDC_CENTR, kind: ControlKind::Button, text: "CE", x: 222, y: 38, w: 43, h: 18 },
    ControlTemplate { id: IDC_CLEAR, kind: ControlKind::Button, text: "C", x: 267, y: 38, w: 43, h: 18 },
    ControlTemplate { id: IDC_MEMTEXT, kind: ControlKind::CText, text: "", x: 126, y: 38, w: 18, h: 16 },
    ControlTemplate { id: IDC_PARTEXT, kind: ControlKind::CText, text: "", x: 93, y: 38, w: 18, h: 16 },
    ControlTemplate { id: IDC_SIZERCONTROL, kind: ControlKind::LText, text: "", x: 0, y: 162, w: 1, h: 1 },
];

pub const DIALOG_STANDARD: DialogTemplate = DialogTemplate {
    id: IDD_STANDARD,
    width: 169,
    height: 129,
    caption: "Calculator",
    class_name: "SciCalc",
    menu_id: IDM_CALCMENU,
    controls: STANDARD_CONTROLS,
};

pub const DIALOG_SCIENTIFIC: DialogTemplate = DialogTemplate {
    id: IDD_SCIENTIFIC,
    width: 316,
    height: 164,
    caption: "Calculator",
    class_name: "SciCalc",
    menu_id: IDM_DECCALCMENU,
    controls: SCIENTIFIC_CONTROLS,
};

pub const PROGRAMMER_CONTROLS: &[ControlTemplate] = &[
    ControlTemplate { id: IDC_DISPLAY, kind: ControlKind::Edit, text: "", x: 5, y: 2, w: 306, h: 15 },
    ControlTemplate { id: IDC_STATIC, kind: ControlKind::GroupBox, text: "", x: 5, y: 52, w: 141, h: 20 },
    ControlTemplate { id: IDC_HEX, kind: ControlKind::RadioButton, text: "Hex", x: 8, y: 58, w: 30, h: 10 },
    ControlTemplate { id: IDC_DEC, kind: ControlKind::RadioButton, text: "Dec", x: 41, y: 58, w: 30, h: 10 },
    ControlTemplate { id: IDC_OCT, kind: ControlKind::RadioButton, text: "Oct", x: 74, y: 58, w: 30, h: 10 },
    ControlTemplate { id: IDC_BIN, kind: ControlKind::RadioButton, text: "Bin", x: 107, y: 58, w: 30, h: 10 },
    ControlTemplate { id: IDC_STATIC, kind: ControlKind::GroupBox, text: "", x: 148, y: 52, w: 163, h: 20 },
    ControlTemplate { id: IDC_QWORD, kind: ControlKind::RadioButton, text: "Qword", x: 151, y: 58, w: 38, h: 10 },
    ControlTemplate { id: IDC_DWORD, kind: ControlKind::RadioButton, text: "Dword", x: 191, y: 58, w: 38, h: 10 },
    ControlTemplate { id: IDC_WORD, kind: ControlKind::RadioButton, text: "Word", x: 231, y: 58, w: 38, h: 10 },
    ControlTemplate { id: IDC_BYTE, kind: ControlKind::RadioButton, text: "Byte", x: 271, y: 58, w: 38, h: 10 },
    ControlTemplate { id: IDC_PARTEXT, kind: ControlKind::CText, text: "", x: 5, y: 77, w: 24, h: 16 },
    ControlTemplate { id: IDC_MEMTEXT, kind: ControlKind::CText, text: "", x: 33, y: 77, w: 24, h: 16 },
    ControlTemplate { id: IDC_BACK, kind: ControlKind::Button, text: "Backspace", x: 177, y: 76, w: 43, h: 18 },
    ControlTemplate { id: IDC_CENTR, kind: ControlKind::Button, text: "CE", x: 222, y: 76, w: 43, h: 18 },
    ControlTemplate { id: IDC_CLEAR, kind: ControlKind::Button, text: "C", x: 267, y: 76, w: 43, h: 18 },
    // Row 0 (y: 98)
    ControlTemplate { id: IDC_OPENP, kind: ControlKind::Button, text: "(", x: 5, y: 98, w: 41, h: 18 },
    ControlTemplate { id: IDC_CLOSEP, kind: ControlKind::Button, text: ")", x: 49, y: 98, w: 41, h: 18 },
    ControlTemplate { id: IDC_MCLEAR, kind: ControlKind::Button, text: "MC", x: 93, y: 98, w: 41, h: 18 },
    ControlTemplate { id: IDC_7, kind: ControlKind::Button, text: "7", x: 137, y: 98, w: 41, h: 18 },
    ControlTemplate { id: IDC_8, kind: ControlKind::Button, text: "8", x: 181, y: 98, w: 41, h: 18 },
    ControlTemplate { id: IDC_9, kind: ControlKind::Button, text: "9", x: 225, y: 98, w: 41, h: 18 },
    ControlTemplate { id: IDC_DIV, kind: ControlKind::Button, text: "/", x: 269, y: 98, w: 41, h: 18 },
    // Row 1 (y: 118)
    ControlTemplate { id: IDC_AND, kind: ControlKind::Button, text: "And", x: 5, y: 118, w: 41, h: 18 },
    ControlTemplate { id: IDC_OR, kind: ControlKind::Button, text: "Or", x: 49, y: 118, w: 41, h: 18 },
    ControlTemplate { id: IDC_RECALL, kind: ControlKind::Button, text: "MR", x: 93, y: 118, w: 41, h: 18 },
    ControlTemplate { id: IDC_4, kind: ControlKind::Button, text: "4", x: 137, y: 118, w: 41, h: 18 },
    ControlTemplate { id: IDC_5, kind: ControlKind::Button, text: "5", x: 181, y: 118, w: 41, h: 18 },
    ControlTemplate { id: IDC_6, kind: ControlKind::Button, text: "6", x: 225, y: 118, w: 41, h: 18 },
    ControlTemplate { id: IDC_MUL, kind: ControlKind::Button, text: "*", x: 269, y: 118, w: 41, h: 18 },
    // Row 2 (y: 138)
    ControlTemplate { id: IDC_XOR, kind: ControlKind::Button, text: "Xor", x: 5, y: 138, w: 41, h: 18 },
    ControlTemplate { id: IDC_COM, kind: ControlKind::Button, text: "Not", x: 49, y: 138, w: 41, h: 18 },
    ControlTemplate { id: IDC_STORE, kind: ControlKind::Button, text: "MS", x: 93, y: 138, w: 41, h: 18 },
    ControlTemplate { id: IDC_1, kind: ControlKind::Button, text: "1", x: 137, y: 138, w: 41, h: 18 },
    ControlTemplate { id: IDC_2, kind: ControlKind::Button, text: "2", x: 181, y: 138, w: 41, h: 18 },
    ControlTemplate { id: IDC_3, kind: ControlKind::Button, text: "3", x: 225, y: 138, w: 41, h: 18 },
    ControlTemplate { id: IDC_SUB, kind: ControlKind::Button, text: "-", x: 269, y: 138, w: 41, h: 18 },
    // Row 3 (y: 158)
    ControlTemplate { id: IDC_LSHF, kind: ControlKind::Button, text: "Lsh", x: 5, y: 158, w: 41, h: 18 },
    ControlTemplate { id: IDC_MOD, kind: ControlKind::Button, text: "Mod", x: 49, y: 158, w: 41, h: 18 },
    ControlTemplate { id: IDC_MPLUS, kind: ControlKind::Button, text: "M+", x: 93, y: 158, w: 41, h: 18 },
    ControlTemplate { id: IDC_0, kind: ControlKind::Button, text: "0", x: 137, y: 158, w: 41, h: 18 },
    ControlTemplate { id: IDC_SIGN, kind: ControlKind::Button, text: "+/-", x: 181, y: 158, w: 41, h: 18 },
    ControlTemplate { id: IDC_EQU, kind: ControlKind::Button, text: "=", x: 225, y: 158, w: 41, h: 18 },
    ControlTemplate { id: IDC_ADD, kind: ControlKind::Button, text: "+", x: 269, y: 158, w: 41, h: 18 },
    // Row 4 (y: 178)
    ControlTemplate { id: IDC_A, kind: ControlKind::Button, text: "A", x: 5, y: 178, w: 41, h: 18 },
    ControlTemplate { id: IDC_B, kind: ControlKind::Button, text: "B", x: 49, y: 178, w: 41, h: 18 },
    ControlTemplate { id: IDC_C, kind: ControlKind::Button, text: "C", x: 93, y: 178, w: 41, h: 18 },
    ControlTemplate { id: IDC_D, kind: ControlKind::Button, text: "D", x: 137, y: 178, w: 41, h: 18 },
    ControlTemplate { id: IDC_E, kind: ControlKind::Button, text: "E", x: 181, y: 178, w: 41, h: 18 },
    ControlTemplate { id: IDC_F, kind: ControlKind::Button, text: "F", x: 225, y: 178, w: 41, h: 18 },
    ControlTemplate { id: IDC_INV, kind: ControlKind::CheckBox, text: "Inv", x: 271, y: 182, w: 38, h: 10 },
    ControlTemplate { id: IDC_SIZERCONTROL, kind: ControlKind::LText, text: "", x: 0, y: 199, w: 1, h: 1 },
];

pub const DIALOG_PROGRAMMER: DialogTemplate = DialogTemplate {
    id: IDD_PROGRAMMER,
    width: 316,
    height: 201,
    caption: "Calculator",
    class_name: "SciCalc",
    menu_id: IDM_PROGCALCMENU,
    controls: PROGRAMMER_CONTROLS,
};

// Key colors from scikeys.c (RGB packed as 0x00BBGGRR Win32 COLORREF)
// PORT-REF: calc.exe:scikeys.c:GetKeyColor
pub const COLOR_RED: u32 = 0x0000_00FF;
pub const COLOR_PURPLE: u32 = 0x00FF_00FF;
pub const COLOR_BLUE: u32 = 0x00FF_0000;
pub const COLOR_BTNTEXT: u32 = 0x0000_0000;

/// Returns true if `id` is one of Calc's command buttons (`IDC_SIGN..=IDC_F`).
// PORT-REF: calc.exe:scikeys.c:IsValidID
pub const fn is_valid_id(id: u16) -> bool {
    id >= IDC_SIGN && id <= IDC_F
}

/// Returns the Win32 COLORREF text color for a calculator button ID.
// PORT-REF: calc.exe:scikeys.c:GetKeyColor
pub const fn get_key_color(id: u16, is_standard: bool, high_contrast: bool) -> u32 {
    if high_contrast || !is_valid_id(id) {
        return COLOR_BTNTEXT;
    }
    if is_standard && id == IDC_REC {
        return COLOR_BLUE;
    }
    match id {
        IDC_SIGN | IDC_PNT | IDC_STAT | IDC_SQRT | IDC_PERCENT | IDC_PI | IDC_AVE | IDC_B_SUM
        | IDC_DEV | IDC_DATA | IDC_0..=IDC_F => COLOR_BLUE,
        IDC_CLEAR | IDC_CENTR | IDC_BACK | IDC_AND | IDC_OR | IDC_XOR | IDC_LSHF | IDC_DIV
        | IDC_MUL | IDC_ADD | IDC_SUB | IDC_MOD | IDC_CHOP | IDC_COM | IDC_EQU | IDC_MCLEAR
        | IDC_RECALL | IDC_STORE | IDC_MPLUS => COLOR_RED,
        IDC_PWR | IDC_SIN | IDC_COS | IDC_TAN | IDC_LN | IDC_LOG | IDC_SQR | IDC_CUB | IDC_FAC
        | IDC_REC | IDC_DMS | IDC_FE | IDC_EXP | IDC_OPENP | IDC_CLOSEP => COLOR_PURPLE,
        _ => COLOR_BTNTEXT,
    }
}

/// Returns the resource string for a key ID (`IDC_SIGN..=IDC_F`).
// PORT-REF: calc.exe:scicalc.h:INDEXFROMID
pub fn key_label(id: u16) -> Option<&'static str> {
    if is_valid_id(id) {
        Some(STRING_TABLE[(id - IDC_FIRSTCONTROL) as usize])
    } else {
        None
    }
}
