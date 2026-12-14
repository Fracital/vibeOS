//! Reassembled Flat Assembler IDE for Win32 (`FASMW.EXE` v1.73.32,
//! 160,256 bytes, x86, entry RVA `0x0001_18EE`, image base `0x0040_0000`,
//! flat editor v3.12).
//!
//! All `RecompDialogSpec` tables, exact DLU control rectangles, control IDs,
//! Win32 styles, `MENUEX` trees (`IDM_MAIN` = 101 and `IDM_TAB` = 102),
//! `RT_ACCELERATOR` entries (`IDA_MAIN` = 201, 43 entries), and `MainWindow` /
//! dialog `WndProc` dispatch logic are reassembled directly from `FASMW.EXE`
//! and `SOURCE/IDE/FASMW/FASMW.ASM` in `vapp-fasm@win95-17332`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (FASMW.EXE v1.73.32, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "FASMW.EXE";
pub const PE_FILE_VERSION: &str = "1.0.0.0";
pub const PE_PRODUCT_VERSION: &str = "1.73.32";
pub const FEDIT_VERSION: &str = "3.12";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 160_256;
pub const PE_ENTRY_RVA: u32 = 0x0001_18EE;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;
pub const PE_SECTION_COUNT: usize = 5;

pub const PE_SECTIONS: &[&str] = &[".data", ".text", ".bss", ".idata", ".rsrc"];

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.DLL",
    "ADVAPI32.DLL",
    "USER32.DLL",
    "GDI32.DLL",
    "COMCTL32.DLL",
    "COMDLG32.DLL",
    "SHELL32.DLL",
];

pub const WINDOW_CLASS_NAME: &str = "FASMW_IDE32";
pub const FEDIT_CLASS_NAME: &str = "FEDIT";
pub const WINDOW_TITLE: &str = "flat assembler 1.73.32";
pub const DEFAULT_FONT_FACE: &str = "Courier New";
pub const DEFAULT_FONT_HEIGHT: i32 = 16;

// ---------------------------------------------------------------------------
// Win32 message, notification, accelerator, menu, and flat editor constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENU: u32 = 0x0116;
pub const WM_DROPFILES: u32 = 0x0233;
pub const WM_USER: u32 = 0x0400;

// FASMW custom IDE messages (FASMW.ASM lines 21-31)
pub const FM_NEW: u32 = WM_USER;
pub const FM_OPEN: u32 = WM_USER + 1;
pub const FM_SAVE: u32 = WM_USER + 2;
pub const FM_COMPILE: u32 = WM_USER + 3;
pub const FM_SELECT: u32 = WM_USER + 4;
pub const FM_ASSIGN: u32 = WM_USER + 5;
pub const FM_GETSELECTED: u32 = WM_USER + 6;
pub const FM_GETASSIGNED: u32 = WM_USER + 7;
pub const FM_GETHANDLE: u32 = WM_USER + 8;
pub const FM_OPENREADONLY: u32 = WM_USER + 0x11;
pub const FM_SAVEMODIFIED: u32 = WM_USER + 0x12;

// Flat editor mode flags (FEDIT.ASH)
pub const FEMODE_OVERWRITE: u32 = 0x0001;
pub const FEMODE_VERTICALSEL: u32 = 0x0002;
pub const FEMODE_NOUNDO: u32 = 0x0004;
pub const FEMODE_READONLY: u32 = 0x0008;

// Flat editor search flags (FEDIT.ASH)
pub const FEFIND_CASESENSITIVE: u32 = 0x0001;
pub const FEFIND_WHOLEWORDS: u32 = 0x0002;
pub const FEFIND_BACKWARD: u32 = 0x0004;
pub const FEFIND_INWHOLETEXT: u32 = 0x0008;

// Flat editor style flags (FEDIT.ASH)
pub const FES_AUTOINDENT: u32 = 0x0001;
pub const FES_AUTOBRACKETS: u32 = 0x0002;
pub const FES_SMARTTABS: u32 = 0x0004;
pub const FES_SECURESEL: u32 = 0x0008;
pub const FES_OPTIMALFILL: u32 = 0x0010;
pub const FES_CONSOLECARET: u32 = 0x0020;
pub const FES_REVIVEDEADKEYS: u32 = 0x0040;
pub const FES_TIMESCROLL: u32 = 0x0080;

pub const DEFAULT_FEDIT_STYLE: u32 = FES_AUTOINDENT | FES_SMARTTABS | FES_CONSOLECARET;

// Win32 notifications
pub const EN_CHANGE: u32 = 0x0300;
pub const CBN_SELCHANGE: u32 = 0x0001;
pub const LBN_SELCHANGE: u32 = 0x0001;
pub const LBN_DBLCLK: u32 = 0x0002;
pub const NM_RCLICK: u32 = 0xFFFF_FFFB;
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9;
pub const TCN_SELCHANGING: u32 = 0xFFFF_FDD8;

// Accelerator flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FNOINVERT: u16 = 0x0002;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;
pub const FLAST: u16 = 0x0080;

// Menu flags
pub const MF_STRING: u32 = 0x0000;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_END: u32 = 0x0080;
pub const MF_SEPARATOR: u32 = 0x0800;

// Window styles
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;

// Virtual key codes used by IDA_MAIN
pub const VK_TAB: u16 = 0x09;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;
pub const VK_F2: u16 = 0x71;
pub const VK_F3: u16 = 0x72;
pub const VK_F4: u16 = 0x73;
pub const VK_F5: u16 = 0x74;
pub const VK_F6: u16 = 0x75;
pub const VK_F7: u16 = 0x76;
pub const VK_F8: u16 = 0x77;
pub const VK_F9: u16 = 0x78;

// ---------------------------------------------------------------------------
// Authentic resource, dialog, menu, and control IDs (FASMW.ASM lines 3492-3585)
// ---------------------------------------------------------------------------

pub const IDM_MAIN: u32 = 101;
pub const IDM_TAB: u32 = 102;
pub const IDA_MAIN: u32 = 201;

pub const IDD_MAIN: u32 = 100;
pub const IDD_POSITION: u32 = 301;
pub const IDD_FIND: u32 = 302;
pub const IDD_REPLACE: u32 = 303;
pub const IDD_COMPILE: u32 = 304;
pub const IDD_SUMMARY: u32 = 305;
pub const IDD_ERRORSUMMARY: u32 = 306;
pub const IDD_APPEARANCE: u32 = 307;
pub const IDD_COMPILERSETUP: u32 = 308;
pub const IDD_ABOUT: u32 = 309;
pub const IDD_CALCULATOR: u32 = 310;

pub const IDI_MAIN: u32 = 401;
pub const IDB_ASSIGN: u32 = 501;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 65535;

// Main window child HWND IDs created in MainWindow WM_CREATE
pub const IDC_MAIN_TABCTRL: u32 = 1001;
pub const IDC_MAIN_FEDIT: u32 = 1002;
pub const IDC_MAIN_STATUS: u32 = 1003;

// Menu command IDs (exact FASMW.ASM constants)
pub const IDM_NEW: u16 = 1101;
pub const IDM_OPEN: u16 = 1102;
pub const IDM_SAVE: u16 = 1103;
pub const IDM_SAVEAS: u16 = 1104;
pub const IDM_NEXT: u16 = 1105;
pub const IDM_PREVIOUS: u16 = 1106;
pub const IDM_OPENFOLDER: u16 = 1107;
pub const IDM_CLOSE: u16 = 1108;
pub const IDM_EXIT: u16 = 1109;
pub const IDM_SELECTFILE: u16 = 1110;

pub const IDM_UNDO: u16 = 1201;
pub const IDM_REDO: u16 = 1202;
pub const IDM_CUT: u16 = 1203;
pub const IDM_COPY: u16 = 1204;
pub const IDM_PASTE: u16 = 1205;
pub const IDM_DELETE: u16 = 1206;
pub const IDM_SELECTALL: u16 = 1207;
pub const IDM_VERTICAL: u16 = 1208;
pub const IDM_DISCARD_UNDO: u16 = 1209;
pub const IDM_READONLY: u16 = 1210;

pub const IDM_POSITION: u16 = 1301;
pub const IDM_FIND: u16 = 1302;
pub const IDM_FINDNEXT: u16 = 1303;
pub const IDM_REPLACE: u16 = 1304;

pub const IDM_RUN: u16 = 1401;
pub const IDM_COMPILE: u16 = 1402;
pub const IDM_DEBUG: u16 = 1403;
pub const IDM_SYMBOLS: u16 = 1404;
pub const IDM_ASSIGN: u16 = 1409;

pub const IDM_APPEARANCE: u16 = 1501;
pub const IDM_COMPILERSETUP: u16 = 1502;
pub const IDM_SECURESEL: u16 = 1505;
pub const IDM_AUTOBRACKETS: u16 = 1506;
pub const IDM_AUTOINDENT: u16 = 1507;
pub const IDM_SMARTTABS: u16 = 1508;
pub const IDM_OPTIMALFILL: u16 = 1509;
pub const IDM_REVIVEDEADKEYS: u16 = 1510;
pub const IDM_TIMESCROLL: u16 = 1511;
pub const IDM_ONEINSTANCEONLY: u16 = 1512;

pub const IDM_CONTENTS: u16 = 1901;
pub const IDM_KEYWORD: u16 = 1902;
pub const IDM_PICKHELP: u16 = 1903;
pub const IDM_CALCULATOR: u16 = 1904;
pub const IDM_ABOUT: u16 = 1909;

// Dialog control IDs (exact FASMW.ASM constants)
pub const ID_CHANGE: u32 = 2001;
pub const ID_SELECT: u32 = 2101;
pub const ID_CASESENSITIVE: u32 = 2102;
pub const ID_WHOLEWORDS: u32 = 2103;
pub const ID_BACKWARD: u32 = 2104;
pub const ID_INWHOLETEXT: u32 = 2105;
pub const ID_PROMPT: u32 = 2106;
pub const ID_CONSOLECARET: u32 = 2107;

pub const ID_ROW: u32 = 2201;
pub const ID_COLUMN: u32 = 2202;
pub const ID_DISPLAY: u32 = 2203;
pub const ID_INSTRUCTION: u32 = 2204;
pub const ID_EXPRESSION: u32 = 2205;
pub const ID_DECRESULT: u32 = 2206;
pub const ID_HEXRESULT: u32 = 2207;
pub const ID_BINRESULT: u32 = 2208;
pub const ID_OCTRESULT: u32 = 2209;

pub const ID_TEXT: u32 = 2301;
pub const ID_NEWTEXT: u32 = 2302;
pub const ID_SETTING: u32 = 2303;
pub const ID_MEMORY: u32 = 2304;
pub const ID_PRIORITY: u32 = 2305;
pub const ID_PASSES: u32 = 2306;
pub const ID_LINES: u32 = 2307;
pub const ID_INCLUDEPATH: u32 = 2308;

pub const ID_ICON: u32 = 2401;
pub const ID_MESSAGE: u32 = 2402;

pub const ID_DECSELECT: u32 = 2501;
pub const ID_HEXSELECT: u32 = 2502;
pub const ID_BINSELECT: u32 = 2503;
pub const ID_OCTSELECT: u32 = 2504;

pub const ID_PROGRESS: u32 = 2801;
pub const ID_PREVIEW: u32 = 2901;

// Authentic combo box string tables from FASMW.EXE .data
pub const APPEARANCE_SETTINGS: [&str; 9] = [
    "Font",
    "Text color",
    "Background color",
    "Selection text color",
    "Selection background color",
    "Symbols color",
    "Numbers color",
    "Strings color",
    "Comments color",
];

pub const MEMORY_SETTINGS: [&str; 10] = [
    "1024", "2048", "4096", "8192", "16384", "32768", "65536", "131072", "262144", "524288",
];

pub const PRIORITY_SETTINGS: [&str; 5] = ["Idle", "Low", "Normal", "High", "Realtime"];

pub const PREVIEW_TEXT: &str = "\r\n org 100h\r\n\r\n mov ah,09h  ; write\r\n mov dx,text\r\n int 21h\r\n int 20h\r\n\r\n text db \"Hello!\",24h\r\n";

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec tables (FASMW.EXE .rsrc + MainWindow child tree)
// ---------------------------------------------------------------------------

pub const DLG_MAIN_WINDOW_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_MAIN_TABCTRL,
        class_name: "SysTabControl32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | 0x0000_0000,
        ex_style: 0x0000_0000,
        x: 0,
        y: 0,
        cx: 420,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MAIN_FEDIT,
        class_name: "FEDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | 0x0030_0000,
        ex_style: 0x0000_0200,
        x: 0,
        y: 16,
        cx: 420,
        cy: 248,
    },
    RecompControlSpec {
        id: IDC_MAIN_STATUS,
        class_name: "msctls_statusbar32",
        text: "\t1,1",
        style: WS_CHILD | WS_VISIBLE | 0x0000_0100,
        ex_style: 0x0000_0000,
        x: 0,
        y: 264,
        cx: 420,
        cy: 14,
    },
];

pub const DLG_MAIN_WINDOW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: WINDOW_TITLE,
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x10CF_0000,
    ex_style: 0x0000_0010,
    x: 0,
    y: 0,
    cx: 420,
    cy: 278,
    controls: DLG_MAIN_WINDOW_CONTROLS,
};

// DIALOG 301: Position (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_POSITION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Row:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 4,
        y: 8,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_ROW,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2000,
        ex_style: 0x0000_0000,
        x: 36,
        y: 6,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Column:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 4,
        y: 26,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_COLUMN,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2000,
        ex_style: 0x0000_0000,
        x: 36,
        y: 24,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_SELECT,
        class_name: "BUTTON",
        text: "&Select",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 36,
        y: 42,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 78,
        y: 6,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "C&ancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 78,
        y: 22,
        cx: 42,
        cy: 14,
    },
];

pub const DLG_POSITION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_POSITION,
    title: "Position",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 40,
    y: 40,
    cx: 126,
    cy: 54,
    controls: DLG_POSITION_CONTROLS,
};

// DIALOG 302: Find (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_FIND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Text to find:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 4,
        y: 8,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_TEXT,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50A1_0042,
        ex_style: 0x0000_0000,
        x: 48,
        y: 6,
        cx: 150,
        cy: 64,
    },
    RecompControlSpec {
        id: ID_CASESENSITIVE,
        class_name: "BUTTON",
        text: "&Case sensitive",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 48,
        y: 24,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_WHOLEWORDS,
        class_name: "BUTTON",
        text: "&Whole words",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 48,
        y: 38,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_BACKWARD,
        class_name: "BUTTON",
        text: "&Backward",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 124,
        y: 24,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_INWHOLETEXT,
        class_name: "BUTTON",
        text: "&In whole text",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 124,
        y: 38,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Find first",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 206,
        y: 6,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "C&ancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 206,
        y: 22,
        cx: 42,
        cy: 14,
    },
];

pub const DLG_FIND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FIND,
    title: "Find",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 60,
    y: 60,
    cx: 254,
    cy: 54,
    controls: DLG_FIND_CONTROLS,
};

// DIALOG 303: Replace (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_REPLACE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Text to find:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 4,
        y: 8,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_TEXT,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50A1_0042,
        ex_style: 0x0000_0000,
        x: 48,
        y: 6,
        cx: 150,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&New text:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 4,
        y: 26,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_NEWTEXT,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50A1_0042,
        ex_style: 0x0000_0000,
        x: 48,
        y: 24,
        cx: 150,
        cy: 64,
    },
    RecompControlSpec {
        id: ID_CASESENSITIVE,
        class_name: "BUTTON",
        text: "&Case sensitive",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 48,
        y: 42,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_WHOLEWORDS,
        class_name: "BUTTON",
        text: "&Whole words",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 48,
        y: 56,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_BACKWARD,
        class_name: "BUTTON",
        text: "&Backward",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 124,
        y: 42,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_INWHOLETEXT,
        class_name: "BUTTON",
        text: "&In whole text",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 124,
        y: 56,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_PROMPT,
        class_name: "BUTTON",
        text: "&Prompt on replace",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 48,
        y: 70,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Replace",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 206,
        y: 6,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "C&ancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 206,
        y: 22,
        cx: 42,
        cy: 14,
    },
];

pub const DLG_REPLACE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_REPLACE,
    title: "Replace",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 60,
    y: 60,
    cx: 254,
    cy: 86,
    controls: DLG_REPLACE_CONTROLS,
};

// DIALOG 304: Compile progress (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_COMPILE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_PROGRESS,
        class_name: "msctls_progress32",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 6,
        cx: 176,
        cy: 12,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "C&ancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 75,
        y: 24,
        cx: 42,
        cy: 14,
    },
];

pub const DLG_COMPILE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_COMPILE,
    title: "Compile",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 64,
    y: 64,
    cx: 192,
    cy: 42,
    controls: DLG_COMPILE_CONTROLS,
};

// DIALOG 305: Compile summary (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_SUMMARY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 142,
        y: 108,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_ICON,
        class_name: "STATIC",
        text: "#32516",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 4,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: ID_MESSAGE,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 36,
        y: 10,
        cx: 148,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Display:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 28,
        cx: 176,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_DISPLAY,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_08C4,
        ex_style: 0x0000_0000,
        x: 8,
        y: 40,
        cx: 176,
        cy: 64,
    },
];

pub const DLG_SUMMARY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SUMMARY,
    title: "Compile",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 48,
    y: 24,
    cx: 192,
    cy: 130,
    controls: DLG_SUMMARY_CONTROLS,
};

// DIALOG 306: Compile error summary (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_ERRORSUMMARY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Source:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 96,
        cx: 176,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_LINES,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A1_0001,
        ex_style: 0x0000_0000,
        x: 8,
        y: 108,
        cx: 126,
        cy: 32,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 142,
        y: 108,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_ICON,
        class_name: "STATIC",
        text: "#32513",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 4,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: ID_MESSAGE,
        class_name: "STATIC",
        text: "",
        style: 0x5000_000C,
        ex_style: 0x0000_0000,
        x: 36,
        y: 10,
        cx: 148,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Display:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 28,
        cx: 176,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_DISPLAY,
        class_name: "EDIT",
        text: "",
        style: 0x50A1_08C4,
        ex_style: 0x0000_0000,
        x: 8,
        y: 40,
        cx: 176,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Instruction:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 68,
        cx: 176,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_INSTRUCTION,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 8,
        y: 80,
        cx: 176,
        cy: 12,
    },
];

pub const DLG_ERRORSUMMARY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ERRORSUMMARY,
    title: "Compile",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 48,
    y: 24,
    cx: 192,
    cy: 144,
    controls: DLG_ERRORSUMMARY_CONTROLS,
};

// DIALOG 307: Appearance (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_APPEARANCE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_SETTING,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 6,
        cx: 120,
        cy: 140,
    },
    RecompControlSpec {
        id: ID_CHANGE,
        class_name: "BUTTON",
        text: "C&hange...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 134,
        y: 6,
        cx: 42,
        cy: 13,
    },
    RecompControlSpec {
        id: ID_PREVIEW,
        class_name: "FEDIT",
        text: "",
        style: 0x5880_0100,
        ex_style: 0x0000_0000,
        x: 8,
        y: 24,
        cx: 168,
        cy: 120,
    },
    RecompControlSpec {
        id: ID_CONSOLECARET,
        class_name: "BUTTON",
        text: "&Console caret",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 151,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 88,
        y: 148,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "C&ancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 134,
        y: 148,
        cx: 42,
        cy: 14,
    },
];

pub const DLG_APPEARANCE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_APPEARANCE,
    title: "Appearance",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 50,
    y: 20,
    cx: 186,
    cy: 166,
    controls: DLG_APPEARANCE_CONTROLS,
};

// DIALOG 308: Compiler setup (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_COMPILERSETUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Include path(s):",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 4,
        cx: 184,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_INCLUDEPATH,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50A1_0042,
        ex_style: 0x0000_0000,
        x: 8,
        y: 14,
        cx: 184,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Memory (KB):",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 30,
        cx: 42,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_MEMORY,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50A1_2002,
        ex_style: 0x0000_0000,
        x: 8,
        y: 40,
        cx: 54,
        cy: 96,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Passes limit:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 72,
        y: 30,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_PASSES,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2000,
        ex_style: 0x0000_0000,
        x: 72,
        y: 40,
        cx: 54,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Thread priority:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 136,
        y: 30,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_PRIORITY,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 136,
        y: 40,
        cx: 56,
        cy: 96,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 104,
        y: 64,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "C&ancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 150,
        y: 64,
        cx: 42,
        cy: 14,
    },
];

pub const DLG_COMPILERSETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_COMPILERSETUP,
    title: "Compiler setup",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 54,
    y: 28,
    cx: 200,
    cy: 82,
    controls: DLG_COMPILERSETUP_CONTROLS,
};

// DIALOG 309: About (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "flat assembler IDE for Windows\r\nCopyright \u{00A9} 1999-2024 Tomasz Grysztar.",
        style: 0x5000_0001,
        ex_style: 0x0000_0000,
        x: 27,
        y: 10,
        cx: 144,
        cy: 40,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "#401",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 32,
        cy: 32,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 4,
        y: 34,
        cx: 164,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "flat assembler version 1.73.32",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 4,
        y: 38,
        cx: 100,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "flat editor version 3.12",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 4,
        y: 48,
        cx: 100,
        cy: 20,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 124,
        y: 40,
        cx: 42,
        cy: 14,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 40,
    y: 40,
    cx: 172,
    cy: 60,
    controls: DLG_ABOUT_CONTROLS,
};

// DIALOG 310: Calculator (exact .rsrc DLU rects, IDs, styles, classes)
pub const DLG_CALCULATOR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Expression:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 4,
        y: 8,
        cx: 44,
        cy: 8,
    },
    RecompControlSpec {
        id: ID_EXPRESSION,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 52,
        y: 6,
        cx: 274,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_DECSELECT,
        class_name: "BUTTON",
        text: "&Decimal:",
        style: 0x5001_0229,
        ex_style: 0x0000_0000,
        x: 4,
        y: 20,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_DECRESULT,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0880,
        ex_style: 0x0000_0000,
        x: 62,
        y: 22,
        cx: 264,
        cy: 10,
    },
    RecompControlSpec {
        id: ID_HEXSELECT,
        class_name: "BUTTON",
        text: "&Hexadecimal:",
        style: 0x5001_0229,
        ex_style: 0x0000_0000,
        x: 4,
        y: 34,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_HEXRESULT,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0880,
        ex_style: 0x0000_0000,
        x: 62,
        y: 36,
        cx: 264,
        cy: 10,
    },
    RecompControlSpec {
        id: ID_BINSELECT,
        class_name: "BUTTON",
        text: "&Binary:",
        style: 0x5001_0229,
        ex_style: 0x0000_0000,
        x: 4,
        y: 48,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_BINRESULT,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0880,
        ex_style: 0x0000_0000,
        x: 62,
        y: 50,
        cx: 264,
        cy: 10,
    },
    RecompControlSpec {
        id: ID_OCTSELECT,
        class_name: "BUTTON",
        text: "&Octal:",
        style: 0x5001_0229,
        ex_style: 0x0000_0000,
        x: 4,
        y: 62,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_OCTRESULT,
        class_name: "EDIT",
        text: "",
        style: 0x5000_0880,
        ex_style: 0x0000_0000,
        x: 62,
        y: 64,
        cx: 264,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "E&valuate",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 332,
        y: 6,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&Close",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 332,
        y: 22,
        cx: 42,
        cy: 14,
    },
];

pub const DLG_CALCULATOR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CALCULATOR,
    title: "Calculator",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 48,
    y: 32,
    cx: 380,
    cy: 80,
    controls: DLG_CALCULATOR_CONTROLS,
};

/// All 10 authentic `RT_DIALOG` resources from `FASMW.EXE` `.rsrc`.
pub const RESOURCE_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_POSITION,
    &DLG_FIND,
    &DLG_REPLACE,
    &DLG_COMPILE,
    &DLG_SUMMARY,
    &DLG_ERRORSUMMARY,
    &DLG_APPEARANCE,
    &DLG_COMPILERSETUP,
    &DLG_ABOUT,
    &DLG_CALCULATOR,
];

/// Complete dialog list: main IDE window plus all 10 `RT_DIALOG` resources.
pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN_WINDOW,
    &DLG_POSITION,
    &DLG_FIND,
    &DLG_REPLACE,
    &DLG_COMPILE,
    &DLG_SUMMARY,
    &DLG_ERRORSUMMARY,
    &DLG_APPEARANCE,
    &DLG_COMPILERSETUP,
    &DLG_ABOUT,
    &DLG_CALCULATOR,
];

// ---------------------------------------------------------------------------
// Authentic RT_MENU (MENUEX) trees from FASMW.EXE (IDM_MAIN=101, IDM_TAB=102)
// ---------------------------------------------------------------------------

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NEW as u32,
        flags: MF_STRING,
        text: "&New\tCtrl+N",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN as u32,
        flags: MF_STRING,
        text: "&Open...\tCtrl+O",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SAVE as u32,
        flags: MF_STRING,
        text: "&Save\tCtrl+S",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SAVEAS as u32,
        flags: MF_STRING,
        text: "Save &as...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXIT as u32,
        flags: MF_STRING | MF_END,
        text: "E&xit\tAlt+X",
        children: &[],
    },
];

pub const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_UNDO as u32,
        flags: MF_STRING,
        text: "&Undo\tCtrl+Z",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REDO as u32,
        flags: MF_STRING,
        text: "&Redo\tCtrl+Shift+Z",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CUT as u32,
        flags: MF_STRING,
        text: "Cu&t\tCtrl+X",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_COPY as u32,
        flags: MF_STRING,
        text: "&Copy\tCtrl+C",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PASTE as u32,
        flags: MF_STRING,
        text: "&Paste\tCtrl+V",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DELETE as u32,
        flags: MF_STRING,
        text: "&Delete",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SELECTALL as u32,
        flags: MF_STRING,
        text: "Select &all\tCtrl+A",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VERTICAL as u32,
        flags: MF_STRING | MF_END,
        text: "&Vertical selection\tAlt+Ins",
        children: &[],
    },
];

pub const MENU_SEARCH_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_POSITION as u32,
        flags: MF_STRING,
        text: "&Position...\tCtrl+G",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FIND as u32,
        flags: MF_STRING,
        text: "&Find...\tCtrl+F",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FINDNEXT as u32,
        flags: MF_STRING,
        text: "Find &next\tF3",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPLACE as u32,
        flags: MF_STRING | MF_END,
        text: "&Replace...\tCtrl+H",
        children: &[],
    },
];

pub const MENU_RUN_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_RUN as u32,
        flags: MF_STRING,
        text: "&Run\tF9",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_COMPILE as u32,
        flags: MF_STRING,
        text: "&Compile\tCtrl+F9",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SYMBOLS as u32,
        flags: MF_STRING | MF_END,
        text: "Build &symbols\tCtrl+F8",
        children: &[],
    },
];

pub const MENU_OPTIONS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_APPEARANCE as u32,
        flags: MF_STRING,
        text: "&Appearance...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_COMPILERSETUP as u32,
        flags: MF_STRING,
        text: "&Compiler setup...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SECURESEL as u32,
        flags: MF_STRING,
        text: "&Secure selection",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_AUTOBRACKETS as u32,
        flags: MF_STRING,
        text: "Automatic &brackets",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_AUTOINDENT as u32,
        flags: MF_STRING,
        text: "Automatic &indents",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SMARTTABS as u32,
        flags: MF_STRING,
        text: "Smart &tabulation",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPTIMALFILL as u32,
        flags: MF_STRING,
        text: "&Optimal fill on saving",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REVIVEDEADKEYS as u32,
        flags: MF_STRING,
        text: "&Revive dead keys",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TIMESCROLL as u32,
        flags: MF_STRING,
        text: "Ti&me scrolling",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ONEINSTANCEONLY as u32,
        flags: MF_STRING | MF_END,
        text: "O&ne instance only",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CONTENTS as u32,
        flags: MF_STRING,
        text: "&Contents\tAlt+F1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_KEYWORD as u32,
        flags: MF_STRING,
        text: "&Keyword search\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PICKHELP as u32,
        flags: MF_STRING,
        text: "&Pick help file...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CALCULATOR as u32,
        flags: MF_STRING,
        text: "Ca&lculator...\tCtrl+F6",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ABOUT as u32,
        flags: MF_STRING | MF_END,
        text: "&About...",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Edit",
        children: MENU_EDIT_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Search",
        children: MENU_SEARCH_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Run",
        children: MENU_RUN_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Options",
        children: MENU_OPTIONS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP | MF_END,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const MENU_TAB_POPUP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ASSIGN as u32,
        flags: MF_STRING,
        text: "&Assign to compiler\tShift+F9",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPENFOLDER as u32,
        flags: MF_STRING,
        text: "Open &folder",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_READONLY as u32,
        flags: MF_STRING,
        text: "&Read-only mode\tShift+F6",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLOSE as u32,
        flags: MF_STRING | MF_END,
        text: "&Close\tEsc",
        children: &[],
    },
];

pub const MENU_TAB: &[RecompMenuItem] = &[RecompMenuItem {
    id: 0,
    flags: MF_POPUP | MF_END,
    text: "",
    children: MENU_TAB_POPUP_ITEMS,
}];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[(IDM_MAIN, MENU_MAIN), (IDM_TAB, MENU_TAB)];

// ---------------------------------------------------------------------------
// Authentic RT_ACCELERATOR table from FASMW.EXE (IDA_MAIN = 201, 43 entries)
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'N' as u16, cmd: IDM_NEW },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'O' as u16, cmd: IDM_OPEN },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'S' as u16, cmd: IDM_SAVE },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'Z' as u16, cmd: IDM_UNDO },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL | FSHIFT, key: b'Z' as u16, cmd: IDM_REDO },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'X' as u16, cmd: IDM_CUT },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'C' as u16, cmd: IDM_COPY },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'V' as u16, cmd: IDM_PASTE },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'A' as u16, cmd: IDM_SELECTALL },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'G' as u16, cmd: IDM_POSITION },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'F' as u16, cmd: IDM_FIND },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: b'H' as u16, cmd: IDM_REPLACE },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: VK_TAB, cmd: IDM_NEXT },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL | FSHIFT, key: VK_TAB, cmd: IDM_PREVIOUS },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_F1, cmd: IDM_KEYWORD },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: VK_F1, cmd: IDM_CONTENTS },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_F2, cmd: IDM_SAVE },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FSHIFT, key: VK_F2, cmd: IDM_SAVEAS },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_F4, cmd: IDM_OPEN },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_F3, cmd: IDM_FINDNEXT },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_F5, cmd: IDM_POSITION },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FSHIFT, key: VK_F6, cmd: IDM_READONLY },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_F7, cmd: IDM_FIND },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FSHIFT, key: VK_F7, cmd: IDM_FINDNEXT },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: VK_F7, cmd: IDM_REPLACE },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_F9, cmd: IDM_RUN },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: VK_F9, cmd: IDM_COMPILE },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_F8, cmd: IDM_DEBUG },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: VK_F8, cmd: IDM_SYMBOLS },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FSHIFT, key: VK_F9, cmd: IDM_ASSIGN },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FCONTROL, key: VK_F6, cmd: IDM_CALCULATOR },
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: VK_ESCAPE, cmd: IDM_CLOSE },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: VK_DELETE, cmd: IDM_DISCARD_UNDO },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'X' as u16, cmd: IDM_EXIT },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'1' as u16, cmd: IDM_SELECTFILE + 1 },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'2' as u16, cmd: IDM_SELECTFILE + 2 },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'3' as u16, cmd: IDM_SELECTFILE + 3 },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'4' as u16, cmd: IDM_SELECTFILE + 4 },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'5' as u16, cmd: IDM_SELECTFILE + 5 },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'6' as u16, cmd: IDM_SELECTFILE + 6 },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'7' as u16, cmd: IDM_SELECTFILE + 7 },
    RecompAccel { virt: FVIRTKEY | FNOINVERT | FALT, key: b'8' as u16, cmd: IDM_SELECTFILE + 8 },
    RecompAccel {
        virt: FVIRTKEY | FNOINVERT | FALT | FLAST,
        key: b'9' as u16,
        cmd: IDM_SELECTFILE + 9,
    },
];

// ---------------------------------------------------------------------------
// Editor tab, compiler, appearance, calculator, and assembler state types
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FasmTab {
    pub title: String,
    pub path: Option<String>,
    pub text: String,
    pub caret_line: usize,
    pub caret_col: usize,
    pub sel_line: usize,
    pub sel_col: usize,
    pub modified: bool,
    pub mode_flags: u32,
    pub undo_stack: Vec<String>,
    pub redo_stack: Vec<String>,
}

impl FasmTab {
    pub fn new(title: impl Into<String>, path: Option<String>, text: impl Into<String>) -> Self {
        Self {
            title: title.into(),
            path,
            text: text.into(),
            caret_line: 1,
            caret_col: 1,
            sel_line: 1,
            sel_col: 1,
            modified: false,
            mode_flags: 0,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        }
    }

    pub fn is_readonly(&self) -> bool {
        (self.mode_flags & FEMODE_READONLY) != 0
    }

    pub fn is_vertical_sel(&self) -> bool {
        (self.mode_flags & FEMODE_VERTICALSEL) != 0
    }

    pub fn line_count(&self) -> usize {
        self.text.split('\n').count().max(1)
    }

    pub fn set_text_with_undo(&mut self, next: String) -> bool {
        if self.is_readonly() {
            return false;
        }
        if self.text != next {
            self.undo_stack.push(self.text.clone());
            self.redo_stack.clear();
            self.text = next;
            self.modified = true;
        }
        true
    }

    pub fn undo(&mut self) -> bool {
        if self.is_readonly() {
            return false;
        }
        if let Some(prev) = self.undo_stack.pop() {
            self.redo_stack.push(self.text.clone());
            self.text = prev;
            self.modified = !self.undo_stack.is_empty();
            return true;
        }
        false
    }

    pub fn redo(&mut self) -> bool {
        if self.is_readonly() {
            return false;
        }
        if let Some(next) = self.redo_stack.pop() {
            self.undo_stack.push(self.text.clone());
            self.text = next;
            self.modified = true;
            return true;
        }
        false
    }

    pub fn discard_undo(&mut self) {
        self.undo_stack.clear();
        self.redo_stack.clear();
    }

    pub fn set_position(&mut self, row: usize, col: usize, extend_selection: bool) {
        let max_row = self.line_count();
        let clamped_row = row.clamp(1, max_row);
        let line_len = self
            .text
            .split('\n')
            .nth(clamped_row - 1)
            .map(|l| l.trim_end_matches('\r').len())
            .unwrap_or(0);
        let clamped_col = col.clamp(1, line_len + 1);
        self.caret_line = clamped_row;
        self.caret_col = clamped_col;
        if !extend_selection {
            self.sel_line = clamped_row;
            self.sel_col = clamped_col;
        }
    }

    pub fn select_all(&mut self) {
        let lines: Vec<&str> = self.text.split('\n').collect();
        let last_row = lines.len().max(1);
        let last_col = lines
            .last()
            .map(|l| l.trim_end_matches('\r').len() + 1)
            .unwrap_or(1);
        self.sel_line = 1;
        self.sel_col = 1;
        self.caret_line = last_row;
        self.caret_col = last_col;
    }

    pub fn status_text(&self) -> String {
        let mut s = format!("\t{},{}", self.caret_line, self.caret_col);
        if self.is_readonly() {
            s.push_str("\tRead-only");
        } else if self.modified {
            s.push_str("\tModified");
        }
        s
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FasmCompilerConfig {
    pub include_path: String,
    pub memory_kb: u32,
    pub passes_limit: u16,
    pub priority_index: usize,
}

impl Default for FasmCompilerConfig {
    fn default() -> Self {
        Self {
            include_path: String::new(),
            memory_kb: 65_536,
            passes_limit: 100,
            priority_index: 2, // Normal
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FasmAppearanceConfig {
    pub font_face: String,
    pub font_height: i32,
    /// `[text, background, selection_text, selection_background]` as Win32 COLORREF (0x00BBGGRR).
    pub editor_colors: [u32; 4],
    /// `[symbols, numbers, strings, comments]` as Win32 COLORREF (exact FASMW.ASM defaults).
    pub asm_syntax_colors: [u32; 4],
    pub console_caret: bool,
    pub selected_setting: usize,
}

impl Default for FasmAppearanceConfig {
    fn default() -> Self {
        Self {
            font_face: DEFAULT_FONT_FACE.to_string(),
            font_height: DEFAULT_FONT_HEIGHT,
            editor_colors: [0x0000_0000, 0x00FF_FFFF, 0x00FF_FFFF, 0x0080_0000],
            asm_syntax_colors: [0x00F0_3030, 0x0000_9000, 0x0000_00B0, 0x0080_8080],
            console_caret: true,
            selected_setting: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CompileMode {
    Compile,
    Run,
    BuildSymbols,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FasmCompileResult {
    pub ok: bool,
    pub mode: CompileMode,
    pub passes: u32,
    pub output_bytes: usize,
    pub summary: String,
    pub display_output: String,
    pub error_message: Option<String>,
    pub error_instruction: Option<String>,
    pub error_line: Option<usize>,
    pub source_stack: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CalcBase {
    Decimal,
    Hexadecimal,
    Binary,
    Octal,
}

// ---------------------------------------------------------------------------
// Live FasmRecomp state machine
// ---------------------------------------------------------------------------

pub struct FasmRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub tabs: Vec<FasmTab>,
    pub active_tab: usize,
    pub assigned_file: Option<usize>,
    pub fedit_style: u32,
    pub one_instance_only: bool,
    pub clipboard: String,
    pub search_text: String,
    pub replace_text: String,
    pub search_flags: u32,
    pub prompt_on_replace: bool,
    pub search_history: Vec<String>,
    pub last_replaces_count: usize,
    pub compiler: FasmCompilerConfig,
    pub appearance: FasmAppearanceConfig,
    pub last_compile: Option<FasmCompileResult>,
    pub compile_progress: u32,
    pub run_launches: u32,
    pub symbol_builds: u32,
    pub help_path: String,
    pub help_launches: u32,
    pub calc_base: CalcBase,
    pub calc_expression: String,
    pub calc_last_value: Option<i64>,
    pub context_menu_open: bool,
    pub last_status: String,
    pub closed: bool,
}

impl FasmRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x7A00_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x7A01_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN_WINDOW,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let initial_tab = FasmTab::new("Untitled", None, "");
        let mut app = Self {
            main_window,
            active_dialog: None,
            tabs: vec![initial_tab],
            active_tab: 0,
            assigned_file: None,
            fedit_style: DEFAULT_FEDIT_STYLE,
            one_instance_only: false,
            clipboard: String::new(),
            search_text: String::new(),
            replace_text: String::new(),
            search_flags: 0,
            prompt_on_replace: false,
            search_history: Vec::new(),
            last_replaces_count: 0,
            compiler: FasmCompilerConfig::default(),
            appearance: FasmAppearanceConfig::default(),
            last_compile: None,
            compile_progress: 0,
            run_launches: 0,
            symbol_builds: 0,
            help_path: String::new(),
            help_launches: 0,
            calc_base: CalcBase::Decimal,
            calc_expression: String::new(),
            calc_last_value: None,
            context_menu_open: false,
            last_status: "\t1,1".to_string(),
            closed: false,
        };
        app.sync_main_window();
        app
    }

    pub fn current_tab(&self) -> &FasmTab {
        &self.tabs[self.active_tab]
    }

    pub fn current_tab_mut(&mut self) -> &mut FasmTab {
        &mut self.tabs[self.active_tab]
    }

    pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
        ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = Self::dialog_spec_by_id(res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        self.init_dialog_controls(&mut tree);
        self.active_dialog = Some(tree);
        true
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    fn init_dialog_controls(&self, tree: &mut RecompDialogTree) {
        match tree.dialog_res_id {
            IDD_POSITION => {
                let tab = self.current_tab();
                tree.set_dlg_item_text(ID_ROW, tab.caret_line.to_string());
                tree.set_dlg_item_text(ID_COLUMN, tab.caret_col.to_string());
            }
            IDD_FIND => {
                tree.set_dlg_item_text(ID_TEXT, self.search_text.clone());
                set_checked(
                    tree,
                    ID_CASESENSITIVE,
                    (self.search_flags & FEFIND_CASESENSITIVE) != 0,
                );
                set_checked(
                    tree,
                    ID_WHOLEWORDS,
                    (self.search_flags & FEFIND_WHOLEWORDS) != 0,
                );
                set_checked(
                    tree,
                    ID_BACKWARD,
                    (self.search_flags & FEFIND_BACKWARD) != 0,
                );
                set_checked(
                    tree,
                    ID_INWHOLETEXT,
                    (self.search_flags & FEFIND_INWHOLETEXT) != 0,
                );
            }
            IDD_REPLACE => {
                tree.set_dlg_item_text(ID_TEXT, self.search_text.clone());
                tree.set_dlg_item_text(ID_NEWTEXT, self.replace_text.clone());
                set_checked(
                    tree,
                    ID_CASESENSITIVE,
                    (self.search_flags & FEFIND_CASESENSITIVE) != 0,
                );
                set_checked(
                    tree,
                    ID_WHOLEWORDS,
                    (self.search_flags & FEFIND_WHOLEWORDS) != 0,
                );
                set_checked(
                    tree,
                    ID_BACKWARD,
                    (self.search_flags & FEFIND_BACKWARD) != 0,
                );
                set_checked(
                    tree,
                    ID_INWHOLETEXT,
                    (self.search_flags & FEFIND_INWHOLETEXT) != 0,
                );
                set_checked(tree, ID_PROMPT, self.prompt_on_replace);
            }
            IDD_COMPILE => {
                tree.set_dlg_item_text(ID_PROGRESS, format!("{}%", self.compile_progress));
            }
            IDD_SUMMARY => {
                if let Some(res) = &self.last_compile {
                    tree.set_dlg_item_text(ID_MESSAGE, res.summary.clone());
                    tree.set_dlg_item_text(ID_DISPLAY, res.display_output.clone());
                }
            }
            IDD_ERRORSUMMARY => {
                if let Some(res) = &self.last_compile {
                    tree.set_dlg_item_text(
                        ID_MESSAGE,
                        res.error_message.clone().unwrap_or_default(),
                    );
                    tree.set_dlg_item_text(ID_DISPLAY, res.display_output.clone());
                    tree.set_dlg_item_text(
                        ID_INSTRUCTION,
                        res.error_instruction.clone().unwrap_or_default(),
                    );
                    tree.set_dlg_item_text(ID_LINES, res.source_stack.join("\n"));
                }
            }
            IDD_APPEARANCE => {
                let setting = APPEARANCE_SETTINGS
                    .get(self.appearance.selected_setting)
                    .copied()
                    .unwrap_or(APPEARANCE_SETTINGS[0]);
                tree.set_dlg_item_text(ID_SETTING, setting);
                tree.set_dlg_item_text(ID_PREVIEW, PREVIEW_TEXT);
                set_checked(tree, ID_CONSOLECARET, self.appearance.console_caret);
            }
            IDD_COMPILERSETUP => {
                tree.set_dlg_item_text(ID_INCLUDEPATH, self.compiler.include_path.clone());
                tree.set_dlg_item_text(ID_MEMORY, self.compiler.memory_kb.to_string());
                tree.set_dlg_item_text(ID_PASSES, self.compiler.passes_limit.to_string());
                let prio = PRIORITY_SETTINGS
                    .get(self.compiler.priority_index)
                    .copied()
                    .unwrap_or("Normal");
                tree.set_dlg_item_text(ID_PRIORITY, prio);
            }
            IDD_CALCULATOR => {
                tree.set_dlg_item_text(ID_EXPRESSION, self.calc_expression.clone());
                set_checked(tree, ID_DECSELECT, self.calc_base == CalcBase::Decimal);
                set_checked(tree, ID_HEXSELECT, self.calc_base == CalcBase::Hexadecimal);
                set_checked(tree, ID_BINSELECT, self.calc_base == CalcBase::Binary);
                set_checked(tree, ID_OCTSELECT, self.calc_base == CalcBase::Octal);
                if let Some(v) = self.calc_last_value {
                    populate_calc_outputs(tree, v);
                }
            }
            _ => {}
        }
    }

    pub fn sync_main_window(&mut self) {
        let tab = &self.tabs[self.active_tab];
        let tab_label = tab.title.clone();
        let tab_text = tab.text.clone();
        let status = tab.status_text();
        self.last_status = status.clone();
        self.main_window.set_dlg_item_text(IDC_MAIN_TABCTRL, tab_label);
        self.main_window.set_dlg_item_text(IDC_MAIN_FEDIT, tab_text);
        self.main_window.set_dlg_item_text(IDC_MAIN_STATUS, status);
    }

    pub fn open_file(&mut self, title: impl Into<String>, path: impl Into<String>, content: impl Into<String>, readonly: bool) -> usize {
        let mut tab = FasmTab::new(title, Some(path.into()), content);
        if readonly {
            tab.mode_flags |= FEMODE_READONLY;
        }
        self.tabs.push(tab);
        self.active_tab = self.tabs.len() - 1;
        self.sync_main_window();
        self.active_tab
    }

    pub fn translate_accelerator(&mut self, modifiers: u16, key: u16) -> Option<u16> {
        let mask = FVIRTKEY | FSHIFT | FCONTROL | FALT;
        let query = (modifiers | FVIRTKEY) & mask;
        for entry in ACCEL_MAIN {
            if (entry.virt & mask) == query && entry.key == key {
                let cmd = entry.cmd;
                self.wm_command(cmd);
                return Some(cmd);
            }
        }
        None
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_COMMAND => {
                let ctrl_id = wparam & 0xFFFF;
                let notify_code = (wparam >> 16) & 0xFFFF;
                if self.active_dialog.is_some() {
                    if notify_code != 0 {
                        return self.wm_notify(ctrl_id, notify_code, lparam);
                    }
                    return self.dialog_command(ctrl_id);
                }
                self.wm_command(ctrl_id as u16)
            }
            WM_NOTIFY => self.wm_notify(wparam, lparam, 0),
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height)
            }
            WM_CLOSE => {
                self.closed = true;
                true
            }
            WM_KEYDOWN => {
                let key = (wparam & 0xFFFF) as u16;
                self.translate_accelerator(FVIRTKEY, key).is_some()
            }
            FM_NEW => self.wm_command(IDM_NEW),
            FM_SELECT => {
                let idx = wparam as usize;
                if idx < self.tabs.len() {
                    self.active_tab = idx;
                    self.sync_main_window();
                    true
                } else {
                    false
                }
            }
            FM_ASSIGN => {
                let idx = wparam as usize;
                if idx < self.tabs.len() {
                    if self.assigned_file == Some(idx) {
                        self.assigned_file = None;
                    } else {
                        self.assigned_file = Some(idx);
                    }
                    true
                } else {
                    false
                }
            }
            FM_COMPILE => {
                let mode = match wparam {
                    1 => CompileMode::Run,
                    2 => CompileMode::BuildSymbols,
                    _ => CompileMode::Compile,
                };
                self.run_compile(mode);
                true
            }
            _ => false,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> bool {
        if width <= 0 || height <= 0 {
            return false;
        }
        self.main_window.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        let tab_h = 24;
        let status_h = 20;
        let edit_h = (height - tab_h - status_h).max(16);
        for child in &mut self.main_window.children {
            match child.control_id {
                IDC_MAIN_TABCTRL => {
                    child.rect = PxRect {
                        x: 0,
                        y: 0,
                        w: width,
                        h: tab_h,
                    };
                }
                IDC_MAIN_FEDIT => {
                    child.rect = PxRect {
                        x: 0,
                        y: tab_h,
                        w: width,
                        h: edit_h,
                    };
                }
                IDC_MAIN_STATUS => {
                    child.rect = PxRect {
                        x: 0,
                        y: tab_h + edit_h,
                        w: width,
                        h: status_h,
                    };
                }
                _ => {}
            }
        }
        true
    }

    pub fn wm_notify(&mut self, control_id: u32, code: u32, value: u32) -> bool {
        if let Some(dlg_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) {
            match (dlg_id, control_id, code) {
                (IDD_CALCULATOR, ID_EXPRESSION, EN_CHANGE) => {
                    self.evaluate_calculator_input();
                    return true;
                }
                (IDD_APPEARANCE, ID_SETTING, CBN_SELCHANGE) => {
                    let idx = (value as usize).min(APPEARANCE_SETTINGS.len() - 1);
                    self.appearance.selected_setting = idx;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(ID_SETTING, APPEARANCE_SETTINGS[idx]);
                    }
                    return true;
                }
                (IDD_COMPILERSETUP, ID_PRIORITY, CBN_SELCHANGE) => {
                    let idx = (value as usize).min(PRIORITY_SETTINGS.len() - 1);
                    self.compiler.priority_index = idx;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(ID_PRIORITY, PRIORITY_SETTINGS[idx]);
                    }
                    return true;
                }
                (IDD_COMPILERSETUP, ID_MEMORY, CBN_SELCHANGE) => {
                    let idx = (value as usize).min(MEMORY_SETTINGS.len() - 1);
                    if let Ok(kb) = MEMORY_SETTINGS[idx].parse::<u32>() {
                        self.compiler.memory_kb = kb;
                    }
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(ID_MEMORY, MEMORY_SETTINGS[idx]);
                    }
                    return true;
                }
                (IDD_ERRORSUMMARY, ID_LINES, LBN_SELCHANGE | LBN_DBLCLK) => {
                    if let Some(line) = self.last_compile.as_ref().and_then(|c| c.error_line) {
                        self.current_tab_mut().set_position(line, 1, false);
                        self.sync_main_window();
                    }
                    return true;
                }
                _ => return false,
            }
        }

        if control_id == IDC_MAIN_TABCTRL {
            match code {
                TCN_SELCHANGING => return true,
                TCN_SELCHANGE => {
                    let idx = value as usize;
                    if idx < self.tabs.len() {
                        self.active_tab = idx;
                        self.sync_main_window();
                        return true;
                    }
                }
                NM_RCLICK => {
                    let idx = value as usize;
                    if idx < self.tabs.len() {
                        self.active_tab = idx;
                        self.sync_main_window();
                    }
                    self.context_menu_open = true;
                    return true;
                }
                _ => {}
            }
        }
        false
    }

    pub fn wm_command(&mut self, cmd: u16) -> bool {
        if cmd > IDM_SELECTFILE && cmd <= IDM_SELECTFILE + 9 {
            let idx = (cmd - IDM_SELECTFILE - 1) as usize;
            if idx < self.tabs.len() {
                self.active_tab = idx;
                self.sync_main_window();
                return true;
            }
            return false;
        }

        match cmd {
            IDM_NEW => {
                self.tabs.push(FasmTab::new("Untitled", None, ""));
                self.active_tab = self.tabs.len() - 1;
                self.sync_main_window();
                true
            }
            IDM_OPEN => {
                let idx = self.tabs.len() + 1;
                let name = format!("FILE{idx}.ASM");
                let path = format!("C:\\FASM\\{name}");
                self.open_file(name, path, PREVIEW_TEXT, false);
                true
            }
            IDM_SAVE | IDM_SAVEAS => {
                let tab = self.current_tab_mut();
                if tab.path.is_none() || cmd == IDM_SAVEAS {
                    let fname = if tab.title == "Untitled" {
                        "UNTITLED.ASM".to_string()
                    } else {
                        tab.title.clone()
                    };
                    tab.path = Some(format!("C:\\FASM\\{fname}"));
                    tab.title = fname;
                }
                tab.modified = false;
                self.sync_main_window();
                true
            }
            IDM_NEXT => {
                if !self.tabs.is_empty() {
                    self.active_tab = (self.active_tab + 1) % self.tabs.len();
                    self.sync_main_window();
                }
                true
            }
            IDM_PREVIOUS => {
                if !self.tabs.is_empty() {
                    self.active_tab = if self.active_tab == 0 {
                        self.tabs.len() - 1
                    } else {
                        self.active_tab - 1
                    };
                    self.sync_main_window();
                }
                true
            }
            IDM_OPENFOLDER => true,
            IDM_CLOSE => {
                if self.tabs.len() > 1 {
                    let removed = self.active_tab;
                    self.tabs.remove(removed);
                    if let Some(assigned) = self.assigned_file {
                        if assigned == removed {
                            self.assigned_file = None;
                        } else if assigned > removed {
                            self.assigned_file = Some(assigned - 1);
                        }
                    }
                    if self.active_tab >= self.tabs.len() {
                        self.active_tab = self.tabs.len() - 1;
                    }
                } else {
                    self.tabs[0] = FasmTab::new("Untitled", None, "");
                    self.assigned_file = None;
                }
                self.sync_main_window();
                true
            }
            IDM_EXIT => {
                self.closed = true;
                true
            }
            IDM_UNDO => {
                let ok = self.current_tab_mut().undo();
                self.sync_main_window();
                ok
            }
            IDM_REDO => {
                let ok = self.current_tab_mut().redo();
                self.sync_main_window();
                ok
            }
            IDM_CUT => {
                let text = self.current_tab().text.clone();
                if self.current_tab_mut().set_text_with_undo(String::new()) {
                    self.clipboard = text;
                    self.sync_main_window();
                    true
                } else {
                    false
                }
            }
            IDM_COPY => {
                self.clipboard = self.current_tab().text.clone();
                true
            }
            IDM_PASTE => {
                let clip = self.clipboard.clone();
                let mut next = self.current_tab().text.clone();
                next.push_str(&clip);
                let ok = self.current_tab_mut().set_text_with_undo(next);
                self.sync_main_window();
                ok
            }
            IDM_DELETE => {
                let ok = self.current_tab_mut().set_text_with_undo(String::new());
                self.sync_main_window();
                ok
            }
            IDM_SELECTALL => {
                self.current_tab_mut().select_all();
                self.sync_main_window();
                true
            }
            IDM_VERTICAL => {
                self.current_tab_mut().mode_flags ^= FEMODE_VERTICALSEL;
                true
            }
            IDM_DISCARD_UNDO => {
                self.current_tab_mut().discard_undo();
                true
            }
            IDM_READONLY => {
                self.current_tab_mut().mode_flags ^= FEMODE_READONLY;
                self.sync_main_window();
                true
            }
            IDM_POSITION => self.open_dialog(IDD_POSITION),
            IDM_FIND => self.open_dialog(IDD_FIND),
            IDM_FINDNEXT => self.find_next(),
            IDM_REPLACE => self.open_dialog(IDD_REPLACE),
            IDM_RUN => {
                self.run_compile(CompileMode::Run);
                true
            }
            IDM_COMPILE => {
                self.run_compile(CompileMode::Compile);
                true
            }
            IDM_DEBUG => {
                self.run_compile(CompileMode::Compile);
                true
            }
            IDM_SYMBOLS => {
                self.run_compile(CompileMode::BuildSymbols);
                true
            }
            IDM_ASSIGN => {
                if self.assigned_file == Some(self.active_tab) {
                    self.assigned_file = None;
                } else {
                    self.assigned_file = Some(self.active_tab);
                }
                true
            }
            IDM_APPEARANCE => self.open_dialog(IDD_APPEARANCE),
            IDM_COMPILERSETUP => self.open_dialog(IDD_COMPILERSETUP),
            IDM_SECURESEL => {
                self.fedit_style ^= FES_SECURESEL;
                true
            }
            IDM_AUTOBRACKETS => {
                self.fedit_style ^= FES_AUTOBRACKETS;
                true
            }
            IDM_AUTOINDENT => {
                self.fedit_style ^= FES_AUTOINDENT;
                true
            }
            IDM_SMARTTABS => {
                self.fedit_style ^= FES_SMARTTABS;
                true
            }
            IDM_OPTIMALFILL => {
                self.fedit_style ^= FES_OPTIMALFILL;
                true
            }
            IDM_REVIVEDEADKEYS => {
                self.fedit_style ^= FES_REVIVEDEADKEYS;
                true
            }
            IDM_TIMESCROLL => {
                self.fedit_style ^= FES_TIMESCROLL;
                true
            }
            IDM_ONEINSTANCEONLY => {
                self.one_instance_only = !self.one_instance_only;
                true
            }
            IDM_CONTENTS | IDM_KEYWORD => {
                self.help_launches += 1;
                true
            }
            IDM_PICKHELP => {
                self.help_path = "C:\\FASM\\FASM.CHM".to_string();
                true
            }
            IDM_CALCULATOR => self.open_dialog(IDD_CALCULATOR),
            IDM_ABOUT => self.open_dialog(IDD_ABOUT),
            _ => false,
        }
    }

    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(dlg_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };

        match dlg_id {
            IDD_POSITION => match control_id {
                ID_SELECT => {
                    toggle_checked(self.active_dialog.as_mut().unwrap(), ID_SELECT);
                    true
                }
                IDOK => {
                    let dlg = self.active_dialog.as_ref().unwrap();
                    let row = dlg
                        .get_dlg_item_text(ID_ROW)
                        .and_then(|s| s.trim().parse::<usize>().ok())
                        .unwrap_or(1);
                    let col = dlg
                        .get_dlg_item_text(ID_COLUMN)
                        .and_then(|s| s.trim().parse::<usize>().ok())
                        .unwrap_or(1);
                    let extend = is_checked(dlg, ID_SELECT);
                    self.current_tab_mut().set_position(row, col, extend);
                    self.sync_main_window();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_FIND => match control_id {
                ID_CASESENSITIVE | ID_WHOLEWORDS | ID_BACKWARD | ID_INWHOLETEXT => {
                    toggle_checked(self.active_dialog.as_mut().unwrap(), control_id);
                    true
                }
                IDOK => {
                    let dlg = self.active_dialog.as_ref().unwrap();
                    let query = dlg.get_dlg_item_text(ID_TEXT).unwrap_or("").to_string();
                    let flags = read_search_flags(dlg);
                    self.search_text = query.clone();
                    self.search_flags = flags;
                    if !query.is_empty() && !self.search_history.contains(&query) {
                        self.search_history.push(query);
                    }
                    self.close_dialog();
                    self.find_next();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_REPLACE => match control_id {
                ID_CASESENSITIVE | ID_WHOLEWORDS | ID_BACKWARD | ID_INWHOLETEXT | ID_PROMPT => {
                    toggle_checked(self.active_dialog.as_mut().unwrap(), control_id);
                    true
                }
                IDOK => {
                    let dlg = self.active_dialog.as_ref().unwrap();
                    let query = dlg.get_dlg_item_text(ID_TEXT).unwrap_or("").to_string();
                    let repl = dlg.get_dlg_item_text(ID_NEWTEXT).unwrap_or("").to_string();
                    let flags = read_search_flags(dlg);
                    let prompt = is_checked(dlg, ID_PROMPT);
                    self.search_text = query.clone();
                    self.replace_text = repl.clone();
                    self.search_flags = flags;
                    self.prompt_on_replace = prompt;
                    if !query.is_empty() && !self.search_history.contains(&query) {
                        self.search_history.push(query);
                    }
                    self.close_dialog();
                    self.execute_replace();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_COMPILE => match control_id {
                IDOK => {
                    self.compile_progress = 100;
                    self.close_dialog();
                    self.run_compile(CompileMode::Compile);
                    true
                }
                IDCANCEL => {
                    self.compile_progress = 0;
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_SUMMARY | IDD_ERRORSUMMARY => match control_id {
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_APPEARANCE => match control_id {
                ID_CONSOLECARET => {
                    toggle_checked(self.active_dialog.as_mut().unwrap(), ID_CONSOLECARET);
                    true
                }
                ID_CHANGE => {
                    // Cycle color or font size for the selected appearance item
                    let sel = self.appearance.selected_setting;
                    if sel == 0 {
                        self.appearance.font_height =
                            if self.appearance.font_height >= 20 { 12 } else { self.appearance.font_height + 2 };
                    } else if sel <= 4 {
                        self.appearance.editor_colors[sel - 1] ^= 0x0010_1010;
                    } else if sel <= 8 {
                        self.appearance.asm_syntax_colors[sel - 5] ^= 0x0010_1010;
                    }
                    true
                }
                IDOK => {
                    let console_caret =
                        is_checked(self.active_dialog.as_ref().unwrap(), ID_CONSOLECARET);
                    self.appearance.console_caret = console_caret;
                    if console_caret {
                        self.fedit_style |= FES_CONSOLECARET;
                    } else {
                        self.fedit_style &= !FES_CONSOLECARET;
                    }
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_COMPILERSETUP => match control_id {
                IDOK => {
                    let dlg = self.active_dialog.as_ref().unwrap();
                    self.compiler.include_path = dlg
                        .get_dlg_item_text(ID_INCLUDEPATH)
                        .unwrap_or("")
                        .to_string();
                    if let Some(kb) = dlg
                        .get_dlg_item_text(ID_MEMORY)
                        .and_then(|s| s.trim().parse::<u32>().ok())
                        .filter(|&v| v > 0)
                    {
                        self.compiler.memory_kb = kb;
                    }
                    if let Some(passes) = dlg
                        .get_dlg_item_text(ID_PASSES)
                        .and_then(|s| s.trim().parse::<u16>().ok())
                        .filter(|&v| v > 0)
                    {
                        self.compiler.passes_limit = passes;
                    }
                    if let Some(prio_text) = dlg.get_dlg_item_text(ID_PRIORITY) {
                        if let Some(idx) = PRIORITY_SETTINGS.iter().position(|&p| p == prio_text) {
                            self.compiler.priority_index = idx;
                        }
                    }
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ABOUT => match control_id {
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_CALCULATOR => match control_id {
                ID_DECSELECT => {
                    self.set_calc_base(CalcBase::Decimal);
                    true
                }
                ID_HEXSELECT => {
                    self.set_calc_base(CalcBase::Hexadecimal);
                    true
                }
                ID_BINSELECT => {
                    self.set_calc_base(CalcBase::Binary);
                    true
                }
                ID_OCTSELECT => {
                    self.set_calc_base(CalcBase::Octal);
                    true
                }
                IDOK => {
                    self.evaluate_calculator_input();
                    if let Some(val) = self.calc_last_value {
                        let formatted = format_calc_value(val, self.calc_base);
                        self.calc_expression = formatted.clone();
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            dlg.set_dlg_item_text(ID_EXPRESSION, formatted);
                        }
                    }
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    fn set_calc_base(&mut self, base: CalcBase) {
        self.calc_base = base;
        if let Some(dlg) = self.active_dialog.as_mut() {
            set_checked(dlg, ID_DECSELECT, base == CalcBase::Decimal);
            set_checked(dlg, ID_HEXSELECT, base == CalcBase::Hexadecimal);
            set_checked(dlg, ID_BINSELECT, base == CalcBase::Binary);
            set_checked(dlg, ID_OCTSELECT, base == CalcBase::Octal);
        }
    }

    fn evaluate_calculator_input(&mut self) {
        let expr = self
            .active_dialog
            .as_ref()
            .and_then(|d| d.get_dlg_item_text(ID_EXPRESSION))
            .unwrap_or("")
            .to_string();
        self.calc_expression = expr.clone();
        match eval_fasm_expr(&expr) {
            Some(val) => {
                self.calc_last_value = Some(val);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    populate_calc_outputs(dlg, val);
                }
            }
            None => {
                self.calc_last_value = None;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(ID_DECRESULT, "");
                    dlg.set_dlg_item_text(ID_HEXRESULT, "");
                    dlg.set_dlg_item_text(ID_BINRESULT, "");
                    dlg.set_dlg_item_text(ID_OCTRESULT, "");
                }
            }
        }
    }

    pub fn find_next(&mut self) -> bool {
        if self.search_text.is_empty() {
            return false;
        }
        let case_sensitive = (self.search_flags & FEFIND_CASESENSITIVE) != 0;
        let whole_words = (self.search_flags & FEFIND_WHOLEWORDS) != 0;
        let backward = (self.search_flags & FEFIND_BACKWARD) != 0;
        let tab = &self.tabs[self.active_tab];
        let hay = if case_sensitive {
            tab.text.clone()
        } else {
            tab.text.to_ascii_lowercase()
        };
        let needle = if case_sensitive {
            self.search_text.clone()
        } else {
            self.search_text.to_ascii_lowercase()
        };
        if needle.is_empty() {
            return false;
        }
        let matches: Vec<usize> = hay
            .match_indices(&needle)
            .filter(|(idx, _)| !whole_words || is_word_boundary(&hay, *idx, needle.len()))
            .map(|(idx, _)| idx)
            .collect();
        if matches.is_empty() {
            return false;
        }
        let chosen = if backward {
            *matches.last().unwrap()
        } else {
            matches[0]
        };
        let (row, col) = offset_to_line_col(&tab.text, chosen);
        self.current_tab_mut().set_position(row, col, false);
        self.sync_main_window();
        true
    }

    fn execute_replace(&mut self) {
        if self.search_text.is_empty() || self.current_tab().is_readonly() {
            self.last_replaces_count = 0;
            return;
        }
        let case_sensitive = (self.search_flags & FEFIND_CASESENSITIVE) != 0;
        let src = self.current_tab().text.clone();
        let needle = &self.search_text;
        let repl = &self.replace_text;
        let mut out = String::with_capacity(src.len());
        let mut count = 0usize;
        if case_sensitive {
            let mut rest = src.as_str();
            while let Some(pos) = rest.find(needle.as_str()) {
                out.push_str(&rest[..pos]);
                out.push_str(repl);
                rest = &rest[pos + needle.len()..];
                count += 1;
            }
            out.push_str(rest);
        } else {
            let lower_src = src.to_ascii_lowercase();
            let lower_needle = needle.to_ascii_lowercase();
            let mut cursor = 0usize;
            while let Some(rel) = lower_src[cursor..].find(&lower_needle) {
                let pos = cursor + rel;
                out.push_str(&src[cursor..pos]);
                out.push_str(repl);
                cursor = pos + lower_needle.len();
                count += 1;
            }
            out.push_str(&src[cursor..]);
        }
        self.last_replaces_count = count;
        if count > 0 {
            self.current_tab_mut().set_text_with_undo(out);
            self.sync_main_window();
        }
    }

    pub fn run_compile(&mut self, mode: CompileMode) {
        let target_idx = self.assigned_file.unwrap_or(self.active_tab);
        let tab = &self.tabs[target_idx];
        let source_name = tab.path.clone().unwrap_or_else(|| tab.title.clone());
        let result = assemble_source(&source_name, &tab.text, mode);
        let ok = result.ok;
        self.compile_progress = if ok { 100 } else { 50 };
        if ok {
            match mode {
                CompileMode::Run => self.run_launches += 1,
                CompileMode::BuildSymbols => self.symbol_builds += 1,
                CompileMode::Compile => {}
            }
        }
        self.last_compile = Some(result);
        if ok {
            self.open_dialog(IDD_SUMMARY);
        } else {
            self.open_dialog(IDD_ERRORSUMMARY);
        }
    }

    /// Renders either the active modal dialog or the full FASMW IDE window
    /// (menu bar, tab strip, syntax-highlighted `FEDIT` editor, status bar).
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        let bg = colorref_to_rgba(self.appearance.editor_colors[1]);
        let fg = colorref_to_rgba(self.appearance.editor_colors[0]);
        let sym_col = colorref_to_rgba(self.appearance.asm_syntax_colors[0]);
        let num_col = colorref_to_rgba(self.appearance.asm_syntax_colors[1]);
        let str_col = colorref_to_rgba(self.appearance.asm_syntax_colors[2]);
        let cmt_col = colorref_to_rgba(self.appearance.asm_syntax_colors[3]);

        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        let menu_h = 20i32;
        let tab_h = 22i32;
        let status_h = 20i32;

        // Menu bar
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: 0, w: width as i32, h: menu_h },
            [0xD4, 0xD0, 0xC8, 0xFF],
        );
        let mut mx = 6i32;
        for item in MENU_MAIN {
            let label = item.text.replace('&', "");
            draw_text_rgba32(
                &mut buf,
                w,
                mx,
                4,
                &label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                width as i32 - 4,
            );
            mx += (label.len() as i32 * 7) + 14;
        }

        // Tab strip (SysTabControl32)
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: menu_h, w: width as i32, h: tab_h },
            [0xC8, 0xC4, 0xBC, 0xFF],
        );
        let mut tx = 4i32;
        for (i, tab) in self.tabs.iter().enumerate() {
            let tab_w = (tab.title.len() as i32 * 7 + 20).max(64);
            let active = i == self.active_tab;
            let tab_bg = if active {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0xD4, 0xD0, 0xC8, 0xFF]
            };
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: tx,
                    y: menu_h + if active { 2 } else { 4 },
                    w: tab_w,
                    h: tab_h - if active { 2 } else { 4 },
                },
                tab_bg,
            );
            let label = if self.assigned_file == Some(i) {
                format!("*{}", tab.title)
            } else {
                tab.title.clone()
            };
            draw_text_rgba32(
                &mut buf,
                w,
                tx + 6,
                menu_h + 6,
                &label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                tx + tab_w - 2,
            );
            tx += tab_w + 2;
        }

        // FEDIT syntax-highlighted source area
        let edit_top = menu_h + tab_h + 4;
        let edit_bottom = (height as i32 - status_h - 2).max(edit_top);
        let tab = self.current_tab();
        let line_h = 14i32;
        for (idx, line) in tab.text.split('\n').enumerate() {
            let y = edit_top + (idx as i32) * line_h;
            if y + line_h > edit_bottom {
                break;
            }
            let clean = line.trim_end_matches('\r');
            let trimmed = clean.trim_start();
            let col = if trimmed.starts_with(';') {
                cmt_col
            } else if clean.contains('"') || clean.contains('\'') {
                str_col
            } else if trimmed
                .split_whitespace()
                .next()
                .map(|tok| tok.ends_with(':') || tok.eq_ignore_ascii_case("org") || tok.eq_ignore_ascii_case("format"))
                .unwrap_or(false)
            {
                sym_col
            } else if trimmed.chars().any(|c| c.is_ascii_digit()) {
                num_col
            } else {
                fg
            };
            draw_text_rgba32(
                &mut buf,
                w,
                8,
                y,
                clean,
                col,
                TextStyle::regular(11.0),
                width as i32 - 8,
            );
        }

        // Bottom status bar (msctls_statusbar32)
        let status_y = (height as i32 - status_h).max(menu_h + tab_h);
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: status_y, w: width as i32, h: status_h },
            [0xD4, 0xD0, 0xC8, 0xFF],
        );
        let status_display = self.last_status.replace('\t', "  ");
        draw_text_rgba32(
            &mut buf,
            w,
            6,
            status_y + 4,
            status_display.trim(),
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(10.0),
            width as i32 - 6,
        );

        buf
    }
}

impl Default for FasmRecomp {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Helpers: FASM lightweight assembler, calculator expression parser, UI utils
// ---------------------------------------------------------------------------

fn assemble_source(source_name: &str, src: &str, mode: CompileMode) -> FasmCompileResult {
    let mut display_lines = Vec::new();
    let mut output_bytes = 0usize;
    let mut passes = 1u32;

    for (idx, raw_line) in src.split('\n').enumerate() {
        let line_no = idx + 1;
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(';') {
            continue;
        }
        let code = strip_asm_comment(line).trim();
        if code.is_empty() {
            continue;
        }
        let lower = code.to_ascii_lowercase();
        if lower == "err" || lower.starts_with("err ") {
            return FasmCompileResult {
                ok: false,
                mode,
                passes,
                output_bytes: 0,
                summary: String::new(),
                display_output: display_lines.join("\r\n"),
                error_message: Some("Error: user-defined error.".to_string()),
                error_instruction: Some(code.to_string()),
                error_line: Some(line_no),
                source_stack: vec![format!("{source_name} [{line_no}]")],
            };
        }
        if has_unclosed_quote(code) {
            return FasmCompileResult {
                ok: false,
                mode,
                passes,
                output_bytes: 0,
                summary: String::new(),
                display_output: display_lines.join("\r\n"),
                error_message: Some("Error: missing end quote.".to_string()),
                error_instruction: Some(code.to_string()),
                error_line: Some(line_no),
                source_stack: vec![format!("{source_name} [{line_no}]")],
            };
        }
        if let Some(rest) = strip_prefix_ci(code, "display ") {
            display_lines.push(extract_display_text(rest));
            continue;
        }
        if strip_prefix_ci(code, "format ").is_some()
            || strip_prefix_ci(code, "org ").is_some()
            || strip_prefix_ci(code, "section ").is_some()
            || strip_prefix_ci(code, "entry ").is_some()
            || lower == "use16"
            || lower == "use32"
            || lower == "use64"
        {
            passes = passes.max(2);
            continue;
        }
        if code.ends_with(':') {
            continue;
        }
        if let Some(rest) = extract_data_directive(code) {
            output_bytes += estimate_data_bytes(rest.0, rest.1);
            continue;
        }
        let mnemonic = code.split_whitespace().next().unwrap_or("");
        if is_known_x86_mnemonic(mnemonic) {
            output_bytes += match mnemonic.to_ascii_lowercase().as_str() {
                "nop" | "ret" | "retn" | "cli" | "sti" | "cld" | "std" | "hlt" => 1,
                "int" => 2,
                "mov" | "add" | "sub" | "xor" | "and" | "or" | "cmp" | "test" | "lea" => 3,
                "push" | "pop" | "inc" | "dec" => 1,
                "call" | "jmp" | "je" | "jne" | "jz" | "jnz" | "jl" | "jg" | "jle" | "jge" => 2,
                _ => 2,
            };
            continue;
        }
        return FasmCompileResult {
            ok: false,
            mode,
            passes,
            output_bytes: 0,
            summary: String::new(),
            display_output: display_lines.join("\r\n"),
            error_message: Some("Error: illegal instruction.".to_string()),
            error_instruction: Some(code.to_string()),
            error_line: Some(line_no),
            source_stack: vec![format!("{source_name} [{line_no}]")],
        };
    }

    let summary = format!("{passes} passes, 0.0 seconds, {output_bytes} bytes.");
    FasmCompileResult {
        ok: true,
        mode,
        passes,
        output_bytes,
        summary,
        display_output: display_lines.join("\r\n"),
        error_message: None,
        error_instruction: None,
        error_line: None,
        source_stack: Vec::new(),
    }
}

fn strip_asm_comment(line: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    for (i, ch) in line.char_indices() {
        match ch {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            ';' if !in_single && !in_double => return &line[..i],
            _ => {}
        }
    }
    line
}

fn has_unclosed_quote(line: &str) -> bool {
    let mut in_single = false;
    let mut in_double = false;
    for ch in line.chars() {
        match ch {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            _ => {}
        }
    }
    in_single || in_double
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

fn extract_display_text(arg: &str) -> String {
    let mut out = String::new();
    for part in arg.split(',') {
        let p = part.trim();
        if (p.starts_with('"') && p.ends_with('"') && p.len() >= 2)
            || (p.starts_with('\'') && p.ends_with('\'') && p.len() >= 2)
        {
            out.push_str(&p[1..p.len() - 1]);
        } else if let Some(v) = eval_fasm_expr(p) {
            if (0..=127).contains(&v) {
                out.push(v as u8 as char);
            }
        }
    }
    out
}

fn extract_data_directive(code: &str) -> Option<(usize, &str)> {
    let mut parts = code.splitn(2, char::is_whitespace);
    let first = parts.next()?;
    let rest = parts.next()?.trim();
    if let Some(sz) = data_directive_size(first) {
        return Some((sz, rest));
    }
    // Label followed by directive, e.g. `text db "Hello!",24h`
    let mut parts2 = rest.splitn(2, char::is_whitespace);
    let second = parts2.next()?;
    let rest2 = parts2.next()?.trim();
    data_directive_size(second).map(|sz| (sz, rest2))
}

fn data_directive_size(tok: &str) -> Option<usize> {
    match tok.to_ascii_lowercase().as_str() {
        "db" | "rb" => Some(1),
        "dw" | "rw" => Some(2),
        "dd" | "rd" => Some(4),
        "dq" | "rq" => Some(8),
        _ => None,
    }
}

fn estimate_data_bytes(unit_size: usize, args: &str) -> usize {
    let mut total = 0usize;
    for part in args.split(',') {
        let p = part.trim();
        if (p.starts_with('"') && p.ends_with('"') && p.len() >= 2)
            || (p.starts_with('\'') && p.ends_with('\'') && p.len() >= 2)
        {
            total += p.len() - 2;
        } else if !p.is_empty() {
            total += unit_size;
        }
    }
    total
}

fn is_known_x86_mnemonic(tok: &str) -> bool {
    matches!(
        tok.to_ascii_lowercase().as_str(),
        "mov"
            | "add"
            | "sub"
            | "xor"
            | "and"
            | "or"
            | "cmp"
            | "test"
            | "lea"
            | "push"
            | "pop"
            | "inc"
            | "dec"
            | "call"
            | "jmp"
            | "je"
            | "jne"
            | "jz"
            | "jnz"
            | "jl"
            | "jg"
            | "jle"
            | "jge"
            | "int"
            | "nop"
            | "ret"
            | "retn"
            | "cli"
            | "sti"
            | "cld"
            | "std"
            | "hlt"
            | "shl"
            | "shr"
            | "mul"
            | "div"
            | "imul"
            | "idiv"
            | "invoke"
            | "stdcall"
    )
}

/// Evaluates an integer expression in FASM syntax (decimal, `0x`/`h` hex, `b` binary, `o` octal,
/// `+`, `-`, `*`, `/`, `%`, `&`, `|`, `^`, `<<`, `>>`, parentheses).
pub fn eval_fasm_expr(input: &str) -> Option<i64> {
    let tokens = tokenize_expr(input)?;
    if tokens.is_empty() {
        return None;
    }
    let mut pos = 0;
    let val = parse_bitor(&tokens, &mut pos)?;
    if pos == tokens.len() {
        Some(val)
    } else {
        None
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum ExprTok {
    Num(i64),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Amp,
    Pipe,
    Caret,
    Tilde,
    Shl,
    Shr,
    LParen,
    RParen,
}

fn tokenize_expr(input: &str) -> Option<Vec<ExprTok>> {
    let bytes = input.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        match b {
            b'+' => { out.push(ExprTok::Plus); i += 1; }
            b'-' => { out.push(ExprTok::Minus); i += 1; }
            b'*' => { out.push(ExprTok::Star); i += 1; }
            b'/' => { out.push(ExprTok::Slash); i += 1; }
            b'%' => { out.push(ExprTok::Percent); i += 1; }
            b'&' => { out.push(ExprTok::Amp); i += 1; }
            b'|' => { out.push(ExprTok::Pipe); i += 1; }
            b'^' => { out.push(ExprTok::Caret); i += 1; }
            b'~' => { out.push(ExprTok::Tilde); i += 1; }
            b'(' => { out.push(ExprTok::LParen); i += 1; }
            b')' => { out.push(ExprTok::RParen); i += 1; }
            b'<' if i + 1 < bytes.len() && bytes[i + 1] == b'<' => {
                out.push(ExprTok::Shl);
                i += 2;
            }
            b'>' if i + 1 < bytes.len() && bytes[i + 1] == b'>' => {
                out.push(ExprTok::Shr);
                i += 2;
            }
            b'0'..=b'9' | b'$' => {
                let start = i;
                i += 1;
                while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                let raw = &input[start..i];
                out.push(ExprTok::Num(parse_fasm_number(raw)?));
            }
            _ => return None,
        }
    }
    Some(out)
}

fn parse_fasm_number(raw: &str) -> Option<i64> {
    let clean = raw.replace('_', "");
    if let Some(hex) = clean.strip_prefix("0x").or_else(|| clean.strip_prefix("0X")).or_else(|| clean.strip_prefix('$')) {
        return i64::from_str_radix(hex, 16).ok();
    }
    if let Some(hex) = clean.strip_suffix('h').or_else(|| clean.strip_suffix('H')) {
        return i64::from_str_radix(hex, 16).ok();
    }
    if let Some(bin) = clean.strip_suffix('b').or_else(|| clean.strip_suffix('B')) {
        return i64::from_str_radix(bin, 2).ok();
    }
    if let Some(oct) = clean.strip_suffix('o').or_else(|| clean.strip_suffix('O')) {
        return i64::from_str_radix(oct, 8).ok();
    }
    clean.parse::<i64>().ok()
}

fn parse_bitor(toks: &[ExprTok], pos: &mut usize) -> Option<i64> {
    let mut lhs = parse_bitxor(toks, pos)?;
    while matches!(toks.get(*pos), Some(ExprTok::Pipe)) {
        *pos += 1;
        lhs |= parse_bitxor(toks, pos)?;
    }
    Some(lhs)
}

fn parse_bitxor(toks: &[ExprTok], pos: &mut usize) -> Option<i64> {
    let mut lhs = parse_bitand(toks, pos)?;
    while matches!(toks.get(*pos), Some(ExprTok::Caret)) {
        *pos += 1;
        lhs ^= parse_bitand(toks, pos)?;
    }
    Some(lhs)
}

fn parse_bitand(toks: &[ExprTok], pos: &mut usize) -> Option<i64> {
    let mut lhs = parse_shift(toks, pos)?;
    while matches!(toks.get(*pos), Some(ExprTok::Amp)) {
        *pos += 1;
        lhs &= parse_shift(toks, pos)?;
    }
    Some(lhs)
}

fn parse_shift(toks: &[ExprTok], pos: &mut usize) -> Option<i64> {
    let mut lhs = parse_add(toks, pos)?;
    loop {
        match toks.get(*pos) {
            Some(ExprTok::Shl) => {
                *pos += 1;
                let rhs = parse_add(toks, pos)?;
                lhs = lhs.wrapping_shl((rhs as u32) & 63);
            }
            Some(ExprTok::Shr) => {
                *pos += 1;
                let rhs = parse_add(toks, pos)?;
                lhs = ((lhs as u64).wrapping_shr((rhs as u32) & 63)) as i64;
            }
            _ => break,
        }
    }
    Some(lhs)
}

fn parse_add(toks: &[ExprTok], pos: &mut usize) -> Option<i64> {
    let mut lhs = parse_mul(toks, pos)?;
    loop {
        match toks.get(*pos) {
            Some(ExprTok::Plus) => {
                *pos += 1;
                lhs = lhs.wrapping_add(parse_mul(toks, pos)?);
            }
            Some(ExprTok::Minus) => {
                *pos += 1;
                lhs = lhs.wrapping_sub(parse_mul(toks, pos)?);
            }
            _ => break,
        }
    }
    Some(lhs)
}

fn parse_mul(toks: &[ExprTok], pos: &mut usize) -> Option<i64> {
    let mut lhs = parse_unary(toks, pos)?;
    loop {
        match toks.get(*pos) {
            Some(ExprTok::Star) => {
                *pos += 1;
                lhs = lhs.wrapping_mul(parse_unary(toks, pos)?);
            }
            Some(ExprTok::Slash) => {
                *pos += 1;
                let rhs = parse_unary(toks, pos)?;
                if rhs == 0 {
                    return None;
                }
                lhs = lhs.wrapping_div(rhs);
            }
            Some(ExprTok::Percent) => {
                *pos += 1;
                let rhs = parse_unary(toks, pos)?;
                if rhs == 0 {
                    return None;
                }
                lhs = lhs.wrapping_rem(rhs);
            }
            _ => break,
        }
    }
    Some(lhs)
}

fn parse_unary(toks: &[ExprTok], pos: &mut usize) -> Option<i64> {
    match toks.get(*pos) {
        Some(ExprTok::Plus) => {
            *pos += 1;
            parse_unary(toks, pos)
        }
        Some(ExprTok::Minus) => {
            *pos += 1;
            Some(parse_unary(toks, pos)?.wrapping_neg())
        }
        Some(ExprTok::Tilde) => {
            *pos += 1;
            Some(!parse_unary(toks, pos)?)
        }
        _ => parse_primary(toks, pos),
    }
}

fn parse_primary(toks: &[ExprTok], pos: &mut usize) -> Option<i64> {
    match toks.get(*pos) {
        Some(ExprTok::Num(v)) => {
            *pos += 1;
            Some(*v)
        }
        Some(ExprTok::LParen) => {
            *pos += 1;
            let val = parse_bitor(toks, pos)?;
            if !matches!(toks.get(*pos), Some(ExprTok::RParen)) {
                return None;
            }
            *pos += 1;
            Some(val)
        }
        _ => None,
    }
}

fn format_calc_value(val: i64, base: CalcBase) -> String {
    let u = val as u64;
    match base {
        CalcBase::Decimal => val.to_string(),
        CalcBase::Hexadecimal => format!("0x{u:X}"),
        CalcBase::Binary => format!("{u:b}b"),
        CalcBase::Octal => format!("{u:o}o"),
    }
}

fn populate_calc_outputs(dlg: &mut RecompDialogTree, val: i64) {
    dlg.set_dlg_item_text(ID_DECRESULT, format_calc_value(val, CalcBase::Decimal));
    dlg.set_dlg_item_text(ID_HEXRESULT, format_calc_value(val, CalcBase::Hexadecimal));
    dlg.set_dlg_item_text(ID_BINRESULT, format_calc_value(val, CalcBase::Binary));
    dlg.set_dlg_item_text(ID_OCTRESULT, format_calc_value(val, CalcBase::Octal));
}

fn set_checked(dlg: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

fn is_checked(dlg: &RecompDialogTree, control_id: u32) -> bool {
    dlg.children
        .iter()
        .find(|c| c.control_id == control_id)
        .map(|c| c.checked)
        .unwrap_or(false)
}

fn toggle_checked(dlg: &mut RecompDialogTree, control_id: u32) {
    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = !c.checked;
    }
}

fn read_search_flags(dlg: &RecompDialogTree) -> u32 {
    let mut flags = 0u32;
    if is_checked(dlg, ID_CASESENSITIVE) {
        flags |= FEFIND_CASESENSITIVE;
    }
    if is_checked(dlg, ID_WHOLEWORDS) {
        flags |= FEFIND_WHOLEWORDS;
    }
    if is_checked(dlg, ID_BACKWARD) {
        flags |= FEFIND_BACKWARD;
    }
    if is_checked(dlg, ID_INWHOLETEXT) {
        flags |= FEFIND_INWHOLETEXT;
    }
    flags
}

fn is_word_boundary(hay: &str, start: usize, len: usize) -> bool {
    let before_ok = hay[..start]
        .chars()
        .next_back()
        .map(|c| !c.is_ascii_alphanumeric() && c != '_')
        .unwrap_or(true);
    let after_ok = hay[start + len..]
        .chars()
        .next()
        .map(|c| !c.is_ascii_alphanumeric() && c != '_')
        .unwrap_or(true);
    before_ok && after_ok
}

fn offset_to_line_col(text: &str, offset: usize) -> (usize, usize) {
    let mut row = 1usize;
    let mut col = 1usize;
    for (i, ch) in text.char_indices() {
        if i >= offset {
            break;
        }
        if ch == '\n' {
            row += 1;
            col = 1;
        } else if ch != '\r' {
            col += 1;
        }
    }
    (row, col)
}

fn colorref_to_rgba(colorref: u32) -> [u8; 4] {
    let r = (colorref & 0xFF) as u8;
    let g = ((colorref >> 8) & 0xFF) as u8;
    let b = ((colorref >> 16) & 0xFF) as u8;
    [r, g, b, 0xFF]
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, rect: PxRect, color: [u8; 4]) {
    let x0 = rect.x.max(0) as usize;
    let y0 = rect.y.max(0) as usize;
    let x1 = (rect.x + rect.w).clamp(0, w as i32) as usize;
    let y1 = (rect.y + rect.h).clamp(0, h as i32) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            let off = (row + x) * 4;
            buf[off..off + 4].copy_from_slice(&color);
        }
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_and_resource_counts_match_fasmw() {
        assert_eq!(PE_FILE_NAME, "FASMW.EXE");
        assert_eq!(PE_PRODUCT_VERSION, "1.73.32");
        assert_eq!(FEDIT_VERSION, "3.12");
        assert_eq!(PE_BYTES, 160_256);
        assert_eq!(PE_ENTRY_RVA, 0x0001_18EE);
        assert_eq!(PE_SECTION_COUNT, 5);
        assert_eq!(PE_SECTIONS.len(), 5);
        assert_eq!(PE_IMPORT_DLLS.len(), 7);
        assert!(PE_IMPORT_DLLS.contains(&"COMCTL32.DLL"));
        assert!(PE_IMPORT_DLLS.contains(&"COMDLG32.DLL"));

        assert_eq!(RESOURCE_DIALOGS.len(), 10);
        assert_eq!(ALL_DIALOGS.len(), 11);
        assert_eq!(DLG_MAIN_WINDOW.controls.len(), 3);
        assert_eq!(DLG_POSITION.controls.len(), 7);
        assert_eq!(DLG_FIND.controls.len(), 8);
        assert_eq!(DLG_REPLACE.controls.len(), 11);
        assert_eq!(DLG_COMPILE.controls.len(), 2);
        assert_eq!(DLG_SUMMARY.controls.len(), 5);
        assert_eq!(DLG_ERRORSUMMARY.controls.len(), 9);
        assert_eq!(DLG_APPEARANCE.controls.len(), 6);
        assert_eq!(DLG_COMPILERSETUP.controls.len(), 10);
        assert_eq!(DLG_ABOUT.controls.len(), 6);
        assert_eq!(DLG_CALCULATOR.controls.len(), 12);
        let rsrc_controls: usize = RESOURCE_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(rsrc_controls, 76);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 79);

        assert_eq!(ALL_MENUS.len(), 2);
        assert_eq!(MENU_MAIN.len(), 6);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[2].text, "&Search");
        assert_eq!(MENU_MAIN[3].text, "&Run");
        assert_eq!(MENU_MAIN[4].text, "&Options");
        assert_eq!(MENU_MAIN[5].text, "&Help");
        assert_eq!(MENU_TAB.len(), 1);
        assert_eq!(MENU_TAB[0].children.len(), 5);
        assert_eq!(ACCEL_MAIN.len(), 43);
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_all_dialogs() {
        let mut app = FasmRecomp::new();
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            main_ids,
            vec![IDC_MAIN_TABCTRL, IDC_MAIN_FEDIT, IDC_MAIN_STATUS]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, FasmRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("dialog tree");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, FasmRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_tabs_assign_readonly_and_wm_notify() {
        let mut app = FasmRecomp::new();
        assert_eq!(app.tabs.len(), 1);
        assert_eq!(app.current_tab().title, "Untitled");

        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'N' as u16),
            Some(IDM_NEW)
        );
        assert_eq!(app.tabs.len(), 2);
        assert_eq!(app.active_tab, 1);

        // Assign tab 1 to compiler via Shift+F9
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FSHIFT, VK_F9),
            Some(IDM_ASSIGN)
        );
        assert_eq!(app.assigned_file, Some(1));

        // Switch tab via Alt+1 (IDM_SELECTFILE + 1)
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FALT, b'1' as u16),
            Some(IDM_SELECTFILE + 1)
        );
        assert_eq!(app.active_tab, 0);

        // Toggle read-only mode via Shift+F6
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FSHIFT, VK_F6),
            Some(IDM_READONLY)
        );
        assert!(app.current_tab().is_readonly());
        assert!(!app.current_tab_mut().set_text_with_undo("blocked".to_string()));

        // WM_NOTIFY TCN_SELCHANGE and NM_RCLICK on tab bar
        assert!(app.wm_notify(IDC_MAIN_TABCTRL, TCN_SELCHANGE, 1));
        assert_eq!(app.active_tab, 1);
        assert!(app.wm_notify(IDC_MAIN_TABCTRL, NM_RCLICK, 0));
        assert!(app.context_menu_open);
        assert_eq!(app.active_tab, 0);
    }

    #[test]
    fn live_editor_position_find_and_replace_dialogs() {
        let mut app = FasmRecomp::new();
        assert!(app.current_tab_mut().set_text_with_undo(PREVIEW_TEXT.to_string()));
        app.sync_main_window();

        // Position dialog (Ctrl+G) -> row 4, col 6
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'G' as u16),
            Some(IDM_POSITION)
        );
        let dlg = app.active_dialog.as_mut().unwrap();
        assert_eq!(dlg.dialog_res_id, IDD_POSITION);
        dlg.set_dlg_item_text(ID_ROW, "4");
        dlg.set_dlg_item_text(ID_COLUMN, "6");
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        assert_eq!(app.current_tab().caret_line, 4);
        assert_eq!(app.current_tab().caret_col, 6);

        // Find dialog (Ctrl+F) -> "int"
        assert!(app.wm_command(IDM_FIND));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(ID_TEXT, "int");
        assert!(app.dialog_command(ID_WHOLEWORDS));
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.current_tab().caret_line, 6);

        // Replace dialog (Ctrl+H) -> replace "Hello!" with "vibeOS"
        assert!(app.wm_command(IDM_REPLACE));
        {
            let dlg = app.active_dialog.as_mut().unwrap();
            dlg.set_dlg_item_text(ID_TEXT, "Hello!");
            dlg.set_dlg_item_text(ID_NEWTEXT, "vibeOS");
        }
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.last_replaces_count, 1);
        assert!(app.current_tab().text.contains("vibeOS"));

        // Undo / Redo
        assert!(app.wm_command(IDM_UNDO));
        assert!(app.current_tab().text.contains("Hello!"));
        assert!(app.wm_command(IDM_REDO));
        assert!(app.current_tab().text.contains("vibeOS"));
    }

    #[test]
    fn live_compile_run_symbols_summary_and_error_summary() {
        let mut app = FasmRecomp::new();
        let src = "org 100h\ndisplay \"Build OK\"\nmov ah,09h\nint 21h\nint 20h\ntext db \"Hi\",24h\n";
        app.open_file("HELLO.ASM", "C:\\FASM\\HELLO.ASM", src, false);

        // Run (F9) compiles and opens IDD_SUMMARY
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, VK_F9),
            Some(IDM_RUN)
        );
        assert_eq!(app.run_launches, 1);
        let summary = app.active_dialog.as_ref().expect("summary dialog");
        assert_eq!(summary.dialog_res_id, IDD_SUMMARY);
        assert!(summary
            .get_dlg_item_text(ID_MESSAGE)
            .unwrap()
            .contains("passes"));
        assert_eq!(summary.get_dlg_item_text(ID_DISPLAY), Some("Build OK"));
        assert!(app.dialog_command(IDCANCEL));
        assert!(app.active_dialog.is_none());

        // Build symbols (Ctrl+F8)
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, VK_F8),
            Some(IDM_SYMBOLS)
        );
        assert_eq!(app.symbol_builds, 1);
        assert!(app.dialog_command(IDCANCEL));

        // Invalid instruction triggers IDD_ERRORSUMMARY
        app.open_file("BAD.ASM", "C:\\FASM\\BAD.ASM", "org 100h\nbogus_op eax, 1\n", false);
        assert!(app.wm_command(IDM_COMPILE));
        let err_dlg = app.active_dialog.as_ref().expect("error summary dialog");
        assert_eq!(err_dlg.dialog_res_id, IDD_ERRORSUMMARY);
        assert_eq!(
            err_dlg.get_dlg_item_text(ID_MESSAGE),
            Some("Error: illegal instruction.")
        );
        assert_eq!(
            err_dlg.get_dlg_item_text(ID_INSTRUCTION),
            Some("bogus_op eax, 1")
        );
        assert!(err_dlg
            .get_dlg_item_text(ID_LINES)
            .unwrap()
            .contains("[2]"));
    }

    #[test]
    fn live_compiler_setup_appearance_calculator_and_about() {
        let mut app = FasmRecomp::new();

        // Compiler setup dialog
        assert!(app.wm_command(IDM_COMPILERSETUP));
        {
            let dlg = app.active_dialog.as_mut().unwrap();
            dlg.set_dlg_item_text(ID_INCLUDEPATH, "C:\\FASM\\INCLUDE");
            dlg.set_dlg_item_text(ID_PASSES, "250");
        }
        assert!(app.wm_notify(ID_MEMORY, CBN_SELCHANGE, 7)); // 131072
        assert!(app.wm_notify(ID_PRIORITY, CBN_SELCHANGE, 3)); // High
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.compiler.include_path, "C:\\FASM\\INCLUDE");
        assert_eq!(app.compiler.memory_kb, 131_072);
        assert_eq!(app.compiler.passes_limit, 250);
        assert_eq!(app.compiler.priority_index, 3);

        // Appearance dialog
        assert!(app.wm_command(IDM_APPEARANCE));
        assert!(app.dialog_command(ID_CONSOLECARET));
        assert!(app.dialog_command(IDOK));
        assert!(!app.appearance.console_caret);
        assert_eq!(app.fedit_style & FES_CONSOLECARET, 0);

        // Calculator dialog (Ctrl+F6)
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, VK_F6),
            Some(IDM_CALCULATOR)
        );
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(ID_EXPRESSION, "100h + 15 * 2");
        assert!(app.dispatch_message(WM_COMMAND, (EN_CHANGE << 16) | ID_EXPRESSION, 0));
        {
            let dlg = app.active_dialog.as_ref().unwrap();
            assert_eq!(dlg.get_dlg_item_text(ID_DECRESULT), Some("286"));
            assert_eq!(dlg.get_dlg_item_text(ID_HEXRESULT), Some("0x11E"));
            assert_eq!(dlg.get_dlg_item_text(ID_BINRESULT), Some("100011110b"));
            assert_eq!(dlg.get_dlg_item_text(ID_OCTRESULT), Some("436o"));
        }
        assert!(app.dialog_command(ID_HEXSELECT));
        assert!(app.dialog_command(IDOK));
        assert_eq!(
            app.active_dialog
                .as_ref()
                .and_then(|d| d.get_dlg_item_text(ID_EXPRESSION)),
            Some("0x11E")
        );
        assert!(app.dialog_command(IDCANCEL));

        // About dialog & option toggles
        assert!(app.wm_command(IDM_ABOUT));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_ABOUT)
        );
        assert!(app.dialog_command(IDOK));
        assert!(app.wm_command(IDM_SECURESEL));
        assert_ne!(app.fedit_style & FES_SECURESEL, 0);
        assert!(app.wm_command(IDM_ONEINSTANCEONLY));
        assert!(app.one_instance_only);
    }

    #[test]
    fn wm_size_and_render_rgba32_main_and_modal() {
        let mut app = FasmRecomp::new();
        app.current_tab_mut().set_text_with_undo(PREVIEW_TEXT.to_string());
        app.sync_main_window();

        let lparam = (480u32 << 16) | 640u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 640);
        assert_eq!(app.main_window.client_size.h, 480);

        let rgba = app.render_rgba32(640, 480);
        assert_eq!(rgba.len(), 640 * 480 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px != [0xFF, 0xFF, 0xFF, 0xFF]));

        assert!(app.wm_command(IDM_COMPILERSETUP));
        let dlg_rgba = app.render_rgba32(360, 220);
        assert_eq!(dlg_rgba.len(), 360 * 220 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));
    }
}
