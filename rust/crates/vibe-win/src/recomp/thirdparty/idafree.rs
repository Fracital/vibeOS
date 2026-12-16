//! Reassembled IDA Free 5.0 (`idag.exe`, 2,597,888 bytes, x86, entry 0x1650).
//!
//! Authentic PE metadata extracted from `public/app-bundles/vapp-idafree.win2k.669714a3f565.vab`:
//! - Product: Datarescue sa/nv, "The Interactive Disassembler", FileVersion 5.0.0.879
//! - Architecture: PE32 x86 (0x014C), ImageBase 0x0040_0000, EntryRVA 0x1650, 8 sections
//! - Runtime: Borland C++Builder 6 / VCL (`rtl60.bpl`, `vcl60.bpl`, `vclx60.bpl`, `IDA.WLL`)
//! - Resources: 35 Borland VCL `TPF0` DFM forms (625 visual child controls),
//!   23 `TMainMenu`/`TPopupMenu` trees (526 menu items), and authentic
//!   keyboard accelerators from `TIDAWINDOW` `TActionList` and `cfg/idagui.cfg`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "idag.exe";
pub const PE_PRODUCT_NAME: &str = "The Interactive Disassembler";
pub const PE_FILE_VERSION: &str = "5.0.0.879";
pub const PE_IMAGE_BYTES: usize = 2_597_888;
pub const PE_ENTRY_RVA: u32 = 0x1650;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;
pub const PE_SECTION_COUNT: usize = 8;
pub const PE_IMPORT_DESCRIPTOR_COUNT: usize = 50;

// Authentic Borland VCL DFM form resource IDs (35 forms from idag.exe RT_RCDATA).
pub const IDD_TABOUTBOX: u32 = 1001;
pub const IDD_TASKTEXT: u32 = 1002;
pub const IDD_TBREAKPOINTFORM: u32 = 1003;
pub const IDD_TCALLBOX: u32 = 1004;
pub const IDD_TCHOOSER: u32 = 1005;
pub const IDD_TCOPYRIGHTFORM: u32 = 1006;
pub const IDD_TDEMOBOX: u32 = 1007;
pub const IDD_TDESKTOPFORM: u32 = 1008;
pub const IDD_TDYNHELPFORM: u32 = 1009;
pub const IDD_TENUMFORM: u32 = 1010;
pub const IDD_TFCOLORS: u32 = 1011;
pub const IDD_TFLOAD: u32 = 1012;
pub const IDD_TFOPTIONS: u32 = 1013;
pub const IDD_TGRZOOM: u32 = 1014;
pub const IDD_THEXFORM: u32 = 1015;
pub const IDD_TIDAWINDOW: u32 = 1016;
pub const IDD_TLICENSEFORM: u32 = 1017;
pub const IDD_TLOADBINBOX: u32 = 1018;
pub const IDD_TMDIFORM: u32 = 1019;
pub const IDD_TMSGFORM: u32 = 1020;
pub const IDD_TMYDIALOG: u32 = 1021;
pub const IDD_TNAVBOX: u32 = 1022;
pub const IDD_TNEWTEMPLATEFORM: u32 = 1023;
pub const IDD_TNOSIGBOX: u32 = 1024;
pub const IDD_TNOTEBOX: u32 = 1025;
pub const IDD_TREGISTERSFORM: u32 = 1026;
pub const IDD_TSCRIPTBAR: u32 = 1027;
pub const IDD_TSEGTRANSBOX: u32 = 1028;
pub const IDD_TSTRINGTOOLBAR: u32 = 1029;
pub const IDD_TSTRUCFORM: u32 = 1030;
pub const IDD_TSTRUCTUREOFFSETSFORM: u32 = 1031;
pub const IDD_TSTRWINSETUPFORM: u32 = 1032;
pub const IDD_TSUPPORTBOX: u32 = 1033;
pub const IDD_TWAITFORM: u32 = 1034;
pub const IDD_TWELCOMEFORM: u32 = 1035;

// Key child control IDs in DLG_TIDAWINDOW (exact DFM creation order).
pub const IDC_IDA_SPLITTER1: u32 = 1001;
pub const IDC_IDA_PANEL1: u32 = 1002;
pub const IDC_IDA_STATUSBAR1: u32 = 1006;
pub const IDC_IDA_TABCONTROL1: u32 = 1007;
pub const IDC_IDA_TOOLBAR: u32 = 1008;
pub const IDC_IDA_DRAGFILE: u32 = 1163;

// Standard Win32 dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;

// Authentic TIDAWINDOW MainMenu1 / TActionList command IDs.
pub const IDM_NEW_FILE: u32 = 40001;
pub const IDM_LOAD_FILE: u32 = 40002;
pub const IDM_RELOAD: u32 = 40003;
pub const IDM_LOAD: u32 = 40004;
pub const IDM_SAVE: u32 = 40005;
pub const IDM_SAVE_AS: u32 = 40006;
pub const IDM_CLOSE_BASE: u32 = 40007;
pub const IDM_ABORT: u32 = 40008;
pub const IDM_EXIT: u32 = 40009;
pub const IDM_EXECUTE: u32 = 40010;
pub const IDM_EXECUTE_LINE: u32 = 40011;
pub const IDM_EDIT_COPY1: u32 = 40020;
pub const IDM_ANCHOR: u32 = 40021;
pub const IDM_SELECT_IDENTIFIER: u32 = 40022;
pub const IDM_DOCODE: u32 = 40023;
pub const IDM_DODATA: u32 = 40024;
pub const IDM_DO_STRUCT: u32 = 40025;
pub const IDM_DOASCII: u32 = 40026;
pub const IDM_DOARRAY: u32 = 40027;
pub const IDM_DOUNK: u32 = 40028;
pub const IDM_DONAME: u32 = 40029;
pub const IDM_DOFUNC: u32 = 40030;
pub const IDM_DOCOMM: u32 = 40031;
pub const IDM_JUMP: u32 = 40040;
pub const IDM_JUMP_NEW: u32 = 40041;
pub const IDM_RET: u32 = 40042;
pub const IDM_UNDO_RET: u32 = 40043;
pub const IDM_RETALL: u32 = 40044;
pub const IDM_JUMPASK: u32 = 40045;
pub const IDM_JUMPNAME: u32 = 40046;
pub const IDM_JUMP_FUNC: u32 = 40047;
pub const IDM_JUMPSEG: u32 = 40048;
pub const IDM_JUMP_XREF: u32 = 40049;
pub const IDM_XREF_NAME: u32 = 40050;
pub const IDM_JUMP_ENTRY: u32 = 40051;
pub const IDM_MARKPOS: u32 = 40052;
pub const IDM_JUMPPOS: u32 = 40053;
pub const IDM_FIND: u32 = 40060;
pub const IDM_SEARCH_AGAIN: u32 = 40061;
pub const IDM_ASK_BIN_TEXT: u32 = 40062;
pub const IDM_BTEXT: u32 = 40063;
pub const IDM_ASK_NX_IMM: u32 = 40064;
pub const IDM_CALC: u32 = 40070;
pub const IDM_VIEW_GRAPH: u32 = 40071;
pub const IDM_OPEN_DISASM: u32 = 40072;
pub const IDM_OPEN_HEX: u32 = 40073;
pub const IDM_OPEN_STRUCTS: u32 = 40074;
pub const IDM_OPEN_ENUMS: u32 = 40075;
pub const IDM_OPEN_IMPORTS: u32 = 40076;
pub const IDM_OPEN_EXPORTS: u32 = 40077;
pub const IDM_OPEN_FUNCTIONS: u32 = 40078;
pub const IDM_OPEN_STRINGS: u32 = 40079;
pub const IDM_DEBUGGER: u32 = 40080;
pub const IDM_PROCESS_START: u32 = 40081;
pub const IDM_PROCESS_PAUSE: u32 = 40082;
pub const IDM_PROCESS_EXIT: u32 = 40083;
pub const IDM_THREAD_STEP_INTO: u32 = 40084;
pub const IDM_THREAD_STEP_OVER: u32 = 40085;
pub const IDM_THREAD_RUN_UNTIL_RETURN: u32 = 40086;
pub const IDM_THREAD_RUN_TO_CURSOR: u32 = 40087;
pub const IDM_TOGGLE_BPT: u32 = 40088;
pub const IDM_DEL_WATCH: u32 = 40089;
pub const IDM_OPTIONS: u32 = 40090;
pub const IDM_SET_COLORS: u32 = 40091;
pub const IDM_CHANGE_FONT: u32 = 40092;
pub const IDM_ABOUT: u32 = 40095;
pub const IDM_HELP: u32 = 40096;

// Win32 WM_COMMAND / WM_NOTIFY notification codes.
pub const BN_CLICKED: u16 = 0;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD; // (u32)(-3)
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // (u32)(-551)
pub const LVN_ITEMACTIVATE: u32 = 0xFFFF_FF8E; // (u32)(-114)

// Win32 ACCEL flags.
pub const FVIRTKEY: u16 = 0x01;
pub const FSHIFT: u16 = 0x04;
pub const FCONTROL: u16 = 0x08;
pub const FALT: u16 = 0x10;

pub const DLG_TABOUTBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 7, y: 6, cx: 284, cy: 149 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 15, y: 20, cx: 53, cy: 49 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "IDA - The Interactive Disassembler", style: 0x50000000, ex_style: 0x0, x: 72, y: 18, cx: 211, cy: 10 },
    RecompControlSpec { id: 1004, class_name: "STATIC", text: "Freeware Version 5.0", style: 0x50000000, ex_style: 0x0, x: 72, y: 36, cx: 211, cy: 10 },
    RecompControlSpec { id: 1005, class_name: "STATIC", text: "(c) 2010 Hex-Rays SA", style: 0x50000000, ex_style: 0x0, x: 72, y: 55, cx: 211, cy: 10 },
    RecompControlSpec { id: 1006, class_name: "STATIC", text: "http://www.hex-rays.com", style: 0x50000000, ex_style: 0x0, x: 8, y: 140, cx: 279, cy: 11 },
    RecompControlSpec { id: 1007, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 14, y: 20, cx: 53, cy: 49 },
    RecompControlSpec { id: 1008, class_name: "STATIC", text: "StaticText1", style: 0x50000000, ex_style: 0x0, x: 13, y: 66, cx: 270, cy: 74 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 235, y: 164, cx: 53, cy: 19 },
    RecompControlSpec { id: 1010, class_name: "BUTTON", text: "Do not display IDA 6.x info next time", style: 0x50010003, ex_style: 0x0, x: 7, y: 166, cx: 185, cy: 12 },
];
pub const DLG_TABOUTBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TABOUTBOX,
    title: "About",
    font_name: "MS Sans Serif",
    font_size: 11,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 213,
    y: 177,
    cx: 298,
    cy: 188,
    controls: DLG_TABOUTBOX_CONTROLS,
};

pub const DLG_TASKTEXT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Label1", style: 0x50000000, ex_style: 0x0, x: 0, y: 0, cx: 299, cy: 20 },
    RecompControlSpec { id: 1002, class_name: "EDIT", text: "", style: 0x50A10004, ex_style: 0x200, x: 0, y: 20, cx: 299, cy: 89 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "O&K", style: 0x50010001, ex_style: 0x0, x: 48, y: 128, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 123, y: 128, cx: 50, cy: 15 },
    RecompControlSpec { id: 1005, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 197, y: 128, cx: 50, cy: 15 },
];
pub const DLG_TASKTEXT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TASKTEXT,
    title: "Please enter text",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 225,
    y: 277,
    cx: 299,
    cy: 159,
    controls: DLG_TASKTEXT_CONTROLS,
};

pub const DLG_TBREAKPOINTFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "&Address", style: 0x50000000, ex_style: 0x0, x: 5, y: 7, cx: 25, cy: 8 },
    RecompControlSpec { id: 1002, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x200, x: 48, y: 5, cx: 86, cy: 13 },
    RecompControlSpec { id: 1003, class_name: "BUTTON", text: "&Enabled", style: 0x50010003, ex_style: 0x0, x: 5, y: 25, cx: 43, cy: 10 },
    RecompControlSpec { id: 1004, class_name: "BUTTON", text: "&Hardware breakpoint", style: 0x50010003, ex_style: 0x0, x: 53, y: 25, cx: 81, cy: 10 },
    RecompControlSpec { id: 1005, class_name: "BUTTON", text: "Hardware breakpoint settings", style: 0x50000007, ex_style: 0x0, x: 5, y: 39, cx: 129, cy: 65 },
    RecompControlSpec { id: 1006, class_name: "STATIC", text: "&Size :", style: 0x50000000, ex_style: 0x0, x: 11, y: 52, cx: 17, cy: 8 },
    RecompControlSpec { id: 1007, class_name: "STATIC", text: "Modes :", style: 0x50000000, ex_style: 0x0, x: 11, y: 69, cx: 25, cy: 8 },
    RecompControlSpec { id: 1008, class_name: "EDIT", text: "1", style: 0x50810080, ex_style: 0x200, x: 43, y: 49, cx: 33, cy: 13 },
    RecompControlSpec { id: 1009, class_name: "msctls_updown32", text: "", style: 0x50000000, ex_style: 0x0, x: 75, y: 49, cx: 10, cy: 13 },
    RecompControlSpec { id: 1010, class_name: "BUTTON", text: "&Read/Write", style: 0x50010009, ex_style: 0x0, x: 43, y: 69, cx: 75, cy: 10 },
    RecompControlSpec { id: 1011, class_name: "BUTTON", text: "&Write", style: 0x50010009, ex_style: 0x0, x: 43, y: 79, cx: 75, cy: 10 },
    RecompControlSpec { id: 1012, class_name: "BUTTON", text: "E&xecute", style: 0x50010009, ex_style: 0x0, x: 43, y: 89, cx: 75, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "O&K", style: 0x50010001, ex_style: 0x0, x: 5, y: 172, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "&Cancel", style: 0x50010000, ex_style: 0x0, x: 79, y: 172, cx: 50, cy: 15 },
    RecompControlSpec { id: 1015, class_name: "BUTTON", text: "Actions", style: 0x50000007, ex_style: 0x0, x: 5, y: 143, cx: 129, cy: 25 },
    RecompControlSpec { id: 1016, class_name: "BUTTON", text: "Break", style: 0x50010003, ex_style: 0x0, x: 11, y: 153, cx: 38, cy: 10 },
    RecompControlSpec { id: 1017, class_name: "BUTTON", text: "Trace", style: 0x50010003, ex_style: 0x0, x: 80, y: 153, cx: 33, cy: 10 },
    RecompControlSpec { id: 1018, class_name: "BUTTON", text: "Condition", style: 0x50000007, ex_style: 0x0, x: 5, y: 108, cx: 129, cy: 30 },
    RecompControlSpec { id: 1019, class_name: "EDIT", text: "If a condition is specified, actions will only be run if this condition is true when the breakpoint is reached", style: 0x50810080, ex_style: 0x200, x: 11, y: 118, cx: 118, cy: 13 },
];
pub const DLG_TBREAKPOINTFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TBREAKPOINTFORM,
    title: "Breakpoint settings",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 355,
    y: 236,
    cx: 139,
    cy: 191,
    controls: DLG_TBREAKPOINTFORM_CONTROLS,
};

pub const DLG_TCALLBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 0, y: 55, cx: 211, cy: 2 },
    RecompControlSpec { id: 1002, class_name: "SysListView32", text: "", style: 0x50810001, ex_style: 0x200, x: 0, y: 0, cx: 211, cy: 55 },
    RecompControlSpec { id: 1003, class_name: "SysListView32", text: "", style: 0x50810001, ex_style: 0x200, x: 0, y: 57, cx: 211, cy: 49 },
];
pub const DLG_TCALLBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TCALLBOX,
    title: "Function calls",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 283,
    y: 200,
    cx: 211,
    cy: 106,
    controls: DLG_TCALLBOX_CONTROLS,
};

pub const DLG_TCHOOSER_CONTROLS: &[RecompControlSpec] = &[
];
pub const DLG_TCHOOSER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TCHOOSER,
    title: "MyChooser",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 250,
    y: 258,
    cx: 251,
    cy: 106,
    controls: DLG_TCHOOSER_CONTROLS,
};

pub const DLG_TCOPYRIGHTFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "EDIT", text: "", style: 0x50A10004, ex_style: 0x200, x: 0, y: 0, cx: 258, cy: 159 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "Yes, I understand fully that I am proceeding under my own responsability", style: 0x50010000, ex_style: 0x0, x: 9, y: 169, cx: 241, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "No, I have changed my mind", style: 0x50010001, ex_style: 0x0, x: 9, y: 188, cx: 241, cy: 15 },
];
pub const DLG_TCOPYRIGHTFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TCOPYRIGHTFORM,
    title: "Copyright warning",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 365,
    y: 215,
    cx: 258,
    cy: 209,
    controls: DLG_TCOPYRIGHTFORM_CONTROLS,
};

pub const DLG_TDEMOBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 5, y: 5, cx: 187, cy: 99 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 12, y: 11, cx: 43, cy: 39 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "www.hex-rays.com/idapro/idaorder.htm", style: 0x50000000, ex_style: 0x0, x: 7, y: 87, cx: 185, cy: 9 },
    RecompControlSpec { id: 1004, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 12, y: 11, cx: 43, cy: 40 },
    RecompControlSpec { id: 1005, class_name: "STATIC", text: "Thank you for using IDA Freeware!", style: 0x50000000, ex_style: 0x0, x: 11, y: 59, cx: 177, cy: 8 },
    RecompControlSpec { id: 1006, class_name: "STATIC", text: "For information about purchases please visit:", style: 0x50000000, ex_style: 0x0, x: 11, y: 74, cx: 177, cy: 8 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 75, y: 116, cx: 49, cy: 15 },
];
pub const DLG_TDEMOBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TDEMOBOX,
    title: "This is a freeware version",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 151,
    y: 66,
    cx: 198,
    cy: 140,
    controls: DLG_TDEMOBOX_CONTROLS,
};

pub const DLG_TDESKTOPFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "COMBOBOX", text: "Give a name to the desktop. If no name is specified, the desktop is saved in the database.", style: 0x50210003, ex_style: 0x0, x: 5, y: 5, cx: 166, cy: 13 },
    RecompControlSpec { id: 1002, class_name: "BUTTON", text: "Default", style: 0x50010003, ex_style: 0x0, x: 5, y: 25, cx: 65, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 5, y: 39, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 64, y: 39, cx: 50, cy: 15 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x0, x: 123, y: 39, cx: 50, cy: 15 },
];
pub const DLG_TDESKTOPFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TDESKTOPFORM,
    title: "DesktopForm",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 337,
    y: 235,
    cx: 176,
    cy: 61,
    controls: DLG_TDESKTOPFORM_CONTROLS,
};

pub const DLG_TDYNHELPFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "EDIT", text: "", style: 0x50A10004, ex_style: 0x200, x: 0, y: 0, cx: 255, cy: 186 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 96, y: 190, cx: 65, cy: 15 },
];
pub const DLG_TDYNHELPFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TDYNHELPFORM,
    title: "Small help",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 317,
    y: 235,
    cx: 255,
    cy: 210,
    controls: DLG_TDYNHELPFORM_CONTROLS,
};

pub const DLG_TENUMFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "ToolbarWindow32", text: "", style: 0x50000000, ex_style: 0x0, x: 0, y: 0, cx: 273, cy: 20 },
];
pub const DLG_TENUMFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TENUMFORM,
    title: "Enums",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 239,
    y: 223,
    cx: 273,
    cy: 182,
    controls: DLG_TENUMFORM_CONTROLS,
};

pub const DLG_TFCOLORS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 127, y: 193, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 189, y: 193, cx: 50, cy: 15 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x0, x: 250, y: 193, cx: 50, cy: 15 },
    RecompControlSpec { id: 1004, class_name: "SysTabControl32", text: "", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 301, cy: 188 },
    RecompControlSpec { id: 1005, class_name: "SysTabControl32", text: "Disassembly", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1006, class_name: "BUTTON", text: "&Change color", style: 0x50010000, ex_style: 0x0, x: 91, y: 15, cx: 65, cy: 15 },
    RecompControlSpec { id: 1007, class_name: "BUTTON", text: "Color palettes", style: 0x50000007, ex_style: 0x0, x: 16, y: 25, cx: 65, cy: 55 },
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "&Enable colors", style: 0x50010003, ex_style: 0x0, x: 16, y: 10, cx: 65, cy: 10 },
    RecompControlSpec { id: 1009, class_name: "STATIC", text: "Panel1", style: 0x50020000, ex_style: 0x0, x: 16, y: 89, cx: 273, cy: 74 },
    RecompControlSpec { id: 1010, class_name: "BUTTON", text: "Palette &1", style: 0x50010009, ex_style: 0x0, x: 21, y: 34, cx: 54, cy: 10 },
    RecompControlSpec { id: 1011, class_name: "BUTTON", text: "Palette &2", style: 0x50010009, ex_style: 0x0, x: 21, y: 44, cx: 54, cy: 10 },
    RecompControlSpec { id: 1012, class_name: "BUTTON", text: "Palette &3", style: 0x50010009, ex_style: 0x0, x: 21, y: 54, cx: 54, cy: 10 },
    RecompControlSpec { id: 1013, class_name: "BUTTON", text: "Palette &4", style: 0x50010009, ex_style: 0x0, x: 21, y: 64, cx: 54, cy: 10 },
    RecompControlSpec { id: 1014, class_name: "STATIC", text: "Panel2", style: 0x50020000, ex_style: 0x0, x: 92, y: 64, cx: 196, cy: 15 },
    RecompControlSpec { id: 1015, class_name: "STATIC", text: "Label23", style: 0x50000000, ex_style: 0x0, x: 93, y: 65, cx: 37, cy: 10 },
    RecompControlSpec { id: 1016, class_name: "BUTTON", text: "Cu&rrent line prefix", style: 0x50010000, ex_style: 0x0, x: 91, y: 34, cx: 65, cy: 15 },
    RecompControlSpec { id: 1017, class_name: "BUTTON", text: "Background colors", style: 0x50000007, ex_style: 0x0, x: 160, y: 5, cx: 123, cy: 50 },
    RecompControlSpec { id: 1018, class_name: "BUTTON", text: "&Disassembly", style: 0x50010000, ex_style: 0x0, x: 165, y: 15, cx: 54, cy: 15 },
    RecompControlSpec { id: 1019, class_name: "BUTTON", text: "&Selection", style: 0x50010000, ex_style: 0x0, x: 224, y: 15, cx: 54, cy: 15 },
    RecompControlSpec { id: 1020, class_name: "BUTTON", text: "H&int", style: 0x50010000, ex_style: 0x0, x: 224, y: 34, cx: 54, cy: 15 },
    RecompControlSpec { id: 1021, class_name: "BUTTON", text: "&Highlight", style: 0x50010000, ex_style: 0x0, x: 164, y: 34, cx: 55, cy: 15 },
    RecompControlSpec { id: 1022, class_name: "SysTabControl32", text: "Navigation band", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1023, class_name: "LISTBOX", text: "", style: 0x50A10001, ex_style: 0x200, x: 16, y: 15, cx: 81, cy: 84 },
    RecompControlSpec { id: 1024, class_name: "BUTTON", text: "Change color", style: 0x50010000, ex_style: 0x0, x: 16, y: 103, cx: 81, cy: 15 },
    RecompControlSpec { id: 1025, class_name: "STATIC", text: "Panel3", style: 0x50020000, ex_style: 0x0, x: 16, y: 138, cx: 273, cy: 15 },
    RecompControlSpec { id: 1026, class_name: "STATIC", text: "Current color sample", style: 0x50020000, ex_style: 0x0, x: 107, y: 15, cx: 123, cy: 25 },
    RecompControlSpec { id: 1027, class_name: "SysTabControl32", text: "Debugger", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1028, class_name: "STATIC", text: "Breakpoint :", style: 0x50000000, ex_style: 0x0, x: 43, y: 52, cx: 38, cy: 8 },
    RecompControlSpec { id: 1029, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 85, y: 98, cx: 49, cy: 30 },
    RecompControlSpec { id: 1030, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 91, y: 108, cx: 38, cy: 15 },
    RecompControlSpec { id: 1031, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 192, y: 69, cx: 49, cy: 30 },
    RecompControlSpec { id: 1032, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 197, y: 79, cx: 38, cy: 15 },
    RecompControlSpec { id: 1033, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 139, y: 98, cx: 49, cy: 30 },
    RecompControlSpec { id: 1034, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 144, y: 108, cx: 38, cy: 15 },
    RecompControlSpec { id: 1035, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 192, y: 98, cx: 49, cy: 30 },
    RecompControlSpec { id: 1036, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 197, y: 108, cx: 38, cy: 15 },
    RecompControlSpec { id: 1037, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 139, y: 69, cx: 49, cy: 30 },
    RecompControlSpec { id: 1038, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 144, y: 79, cx: 38, cy: 15 },
    RecompControlSpec { id: 1039, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 85, y: 69, cx: 49, cy: 30 },
    RecompControlSpec { id: 1040, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 91, y: 79, cx: 38, cy: 15 },
    RecompControlSpec { id: 1041, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 11, y: 69, cx: 70, cy: 30 },
    RecompControlSpec { id: 1042, class_name: "STATIC", text: "Current IP", style: 0x50000000, ex_style: 0x0, x: 32, y: 81, cx: 31, cy: 8 },
    RecompControlSpec { id: 1043, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 11, y: 98, cx: 70, cy: 30 },
    RecompControlSpec { id: 1044, class_name: "STATIC", text: "Address", style: 0x50000000, ex_style: 0x0, x: 32, y: 111, cx: 25, cy: 8 },
    RecompControlSpec { id: 1045, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 85, y: 39, cx: 49, cy: 30 },
    RecompControlSpec { id: 1046, class_name: "STATIC", text: "None", style: 0x50000000, ex_style: 0x0, x: 101, y: 52, cx: 17, cy: 8 },
    RecompControlSpec { id: 1047, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 139, y: 39, cx: 49, cy: 30 },
    RecompControlSpec { id: 1048, class_name: "STATIC", text: "Enabled", style: 0x50000000, ex_style: 0x0, x: 149, y: 52, cx: 26, cy: 8 },
    RecompControlSpec { id: 1049, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 192, y: 39, cx: 49, cy: 30 },
    RecompControlSpec { id: 1050, class_name: "STATIC", text: "Disabled", style: 0x50000000, ex_style: 0x0, x: 203, y: 52, cx: 27, cy: 8 },
    RecompControlSpec { id: 1051, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 245, y: 39, cx: 49, cy: 30 },
    RecompControlSpec { id: 1052, class_name: "STATIC", text: "Unavailable", style: 0x50000000, ex_style: 0x0, x: 251, y: 52, cx: 37, cy: 8 },
    RecompControlSpec { id: 1053, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 245, y: 69, cx: 49, cy: 30 },
    RecompControlSpec { id: 1054, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 79, cx: 38, cy: 15 },
    RecompControlSpec { id: 1055, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x0, x: 245, y: 98, cx: 49, cy: 30 },
    RecompControlSpec { id: 1056, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 108, cx: 38, cy: 15 },
    RecompControlSpec { id: 1057, class_name: "SysTabControl32", text: "Arrows", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1058, class_name: "BUTTON", text: "Disassembly", style: 0x50000007, ex_style: 0x0, x: 11, y: 5, cx: 145, cy: 70 },
    RecompControlSpec { id: 1059, class_name: "STATIC", text: "Jump in current function", style: 0x50000000, ex_style: 0x0, x: 16, y: 17, cx: 75, cy: 8 },
    RecompControlSpec { id: 1060, class_name: "STATIC", text: "Jump under the cursor", style: 0x50000000, ex_style: 0x0, x: 16, y: 57, cx: 70, cy: 8 },
    RecompControlSpec { id: 1061, class_name: "STATIC", text: "Jump external to function", style: 0x50000000, ex_style: 0x0, x: 16, y: 37, cx: 79, cy: 8 },
    RecompControlSpec { id: 1062, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 107, y: 15, cx: 38, cy: 15 },
    RecompControlSpec { id: 1063, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 107, y: 34, cx: 38, cy: 15 },
    RecompControlSpec { id: 1064, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 107, y: 54, cx: 38, cy: 15 },
    RecompControlSpec { id: 1065, class_name: "BUTTON", text: "Debugger", style: 0x50000007, ex_style: 0x0, x: 160, y: 5, cx: 134, cy: 50 },
    RecompControlSpec { id: 1066, class_name: "STATIC", text: "Jump target", style: 0x50000000, ex_style: 0x0, x: 165, y: 17, cx: 37, cy: 8 },
    RecompControlSpec { id: 1067, class_name: "STATIC", text: "Register target", style: 0x50000000, ex_style: 0x0, x: 165, y: 37, cx: 46, cy: 8 },
    RecompControlSpec { id: 1068, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 15, cx: 38, cy: 15 },
    RecompControlSpec { id: 1069, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 34, cx: 38, cy: 15 },
    RecompControlSpec { id: 1070, class_name: "SysTabControl32", text: "Graph", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1071, class_name: "BUTTON", text: "Background", style: 0x50000007, ex_style: 0x0, x: 11, y: 0, cx: 134, cy: 50 },
    RecompControlSpec { id: 1072, class_name: "STATIC", text: "&Top color", style: 0x50000000, ex_style: 0x0, x: 16, y: 12, cx: 30, cy: 8 },
    RecompControlSpec { id: 1073, class_name: "STATIC", text: "&Bottom color", style: 0x50000000, ex_style: 0x0, x: 16, y: 32, cx: 39, cy: 8 },
    RecompControlSpec { id: 1074, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 101, y: 10, cx: 38, cy: 15 },
    RecompControlSpec { id: 1075, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 101, y: 30, cx: 38, cy: 15 },
    RecompControlSpec { id: 1076, class_name: "BUTTON", text: "Nodes", style: 0x50000007, ex_style: 0x0, x: 160, y: 0, cx: 134, cy: 168 },
    RecompControlSpec { id: 1077, class_name: "STATIC", text: "Normal &title", style: 0x50000000, ex_style: 0x0, x: 165, y: 12, cx: 35, cy: 8 },
    RecompControlSpec { id: 1078, class_name: "STATIC", text: "&Selected title", style: 0x50000000, ex_style: 0x0, x: 165, y: 32, cx: 41, cy: 8 },
    RecompControlSpec { id: 1079, class_name: "STATIC", text: "C&urrent title", style: 0x50000000, ex_style: 0x0, x: 165, y: 52, cx: 35, cy: 8 },
    RecompControlSpec { id: 1080, class_name: "STATIC", text: "Node shado&w", style: 0x50000000, ex_style: 0x0, x: 165, y: 91, cx: 44, cy: 8 },
    RecompControlSpec { id: 1081, class_name: "STATIC", text: "Highlight color &1", style: 0x50000000, ex_style: 0x0, x: 165, y: 111, cx: 51, cy: 8 },
    RecompControlSpec { id: 1082, class_name: "STATIC", text: "Highlight color &2", style: 0x50000000, ex_style: 0x0, x: 165, y: 130, cx: 51, cy: 8 },
    RecompControlSpec { id: 1083, class_name: "STATIC", text: "Forei&gn node", style: 0x50000000, ex_style: 0x0, x: 165, y: 150, cx: 41, cy: 8 },
    RecompControlSpec { id: 1084, class_name: "STATIC", text: "Group &frame", style: 0x50000000, ex_style: 0x0, x: 165, y: 71, cx: 39, cy: 8 },
    RecompControlSpec { id: 1085, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 10, cx: 38, cy: 15 },
    RecompControlSpec { id: 1086, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 30, cx: 38, cy: 15 },
    RecompControlSpec { id: 1087, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 49, cx: 38, cy: 15 },
    RecompControlSpec { id: 1088, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 89, cx: 38, cy: 15 },
    RecompControlSpec { id: 1089, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 108, cx: 38, cy: 15 },
    RecompControlSpec { id: 1090, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 128, cx: 38, cy: 15 },
    RecompControlSpec { id: 1091, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 148, cx: 38, cy: 15 },
    RecompControlSpec { id: 1092, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 69, cx: 38, cy: 15 },
    RecompControlSpec { id: 1093, class_name: "BUTTON", text: "Edges", style: 0x50000007, ex_style: 0x0, x: 11, y: 54, cx: 134, cy: 114 },
    RecompControlSpec { id: 1094, class_name: "STATIC", text: "&Normal edge", style: 0x50000000, ex_style: 0x0, x: 16, y: 66, cx: 40, cy: 8 },
    RecompControlSpec { id: 1095, class_name: "STATIC", text: "&Highlighted edge", style: 0x50000000, ex_style: 0x0, x: 16, y: 126, cx: 53, cy: 8 },
    RecompControlSpec { id: 1096, class_name: "STATIC", text: "&Yes edge", style: 0x50000000, ex_style: 0x0, x: 16, y: 86, cx: 30, cy: 8 },
    RecompControlSpec { id: 1097, class_name: "STATIC", text: "N&o edge", style: 0x50000000, ex_style: 0x0, x: 16, y: 106, cx: 27, cy: 8 },
    RecompControlSpec { id: 1098, class_name: "STATIC", text: "&Current edge", style: 0x50000000, ex_style: 0x0, x: 16, y: 145, cx: 41, cy: 8 },
    RecompControlSpec { id: 1099, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 101, y: 64, cx: 38, cy: 15 },
    RecompControlSpec { id: 1100, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 101, y: 123, cx: 38, cy: 15 },
    RecompControlSpec { id: 1101, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 101, y: 84, cx: 38, cy: 15 },
    RecompControlSpec { id: 1102, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 101, y: 103, cx: 38, cy: 15 },
    RecompControlSpec { id: 1103, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 101, y: 143, cx: 38, cy: 15 },
    RecompControlSpec { id: 1104, class_name: "SysTabControl32", text: "Misc", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1105, class_name: "BUTTON", text: "Messages window", style: 0x50000007, ex_style: 0x0, x: 11, y: 5, cx: 283, cy: 30 },
    RecompControlSpec { id: 1106, class_name: "STATIC", text: "Messages color", style: 0x50000000, ex_style: 0x0, x: 21, y: 17, cx: 49, cy: 8 },
    RecompControlSpec { id: 1107, class_name: "STATIC", text: "Messages background color", style: 0x50000000, ex_style: 0x0, x: 155, y: 17, cx: 89, cy: 8 },
    RecompControlSpec { id: 1108, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 107, y: 15, cx: 38, cy: 15 },
    RecompControlSpec { id: 1109, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 251, y: 15, cx: 38, cy: 15 },
];
pub const DLG_TFCOLORS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TFCOLORS,
    title: "IDA Colors",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 222,
    y: 244,
    cx: 313,
    cy: 212,
    controls: DLG_TFCOLORS_CONTROLS,
};

pub const DLG_TFLOAD_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Label1", style: 0x50000000, ex_style: 0x0, x: 11, y: 5, cx: 21, cy: 8 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "&Loading segment", style: 0x50000000, ex_style: 0x0, x: 11, y: 101, cx: 54, cy: 8 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "Loading &offset", style: 0x50000000, ex_style: 0x0, x: 11, y: 116, cx: 45, cy: 8 },
    RecompControlSpec { id: 1004, class_name: "STATIC", text: "Processor t&ype", style: 0x50000000, ex_style: 0x0, x: 11, y: 64, cx: 47, cy: 8 },
    RecompControlSpec { id: 1005, class_name: "STATIC", text: "System &DLL directory", style: 0x50000000, ex_style: 0x0, x: 11, y: 226, cx: 67, cy: 8 },
    RecompControlSpec { id: 1006, class_name: "EDIT", text: "loadseg", style: 0x50810080, ex_style: 0x200, x: 80, y: 98, cx: 65, cy: 13 },
    RecompControlSpec { id: 1007, class_name: "EDIT", text: "loadoff", style: 0x50810080, ex_style: 0x200, x: 80, y: 113, cx: 65, cy: 13 },
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "Options", style: 0x50000007, ex_style: 0x0, x: 11, y: 133, cx: 134, cy: 84 },
    RecompControlSpec { id: 1009, class_name: "BUTTON", text: "&Create segments", style: 0x50010003, ex_style: 0x0, x: 21, y: 143, cx: 97, cy: 10 },
    RecompControlSpec { id: 1010, class_name: "BUTTON", text: "Load &resources", style: 0x50010003, ex_style: 0x0, x: 21, y: 153, cx: 97, cy: 10 },
    RecompControlSpec { id: 1011, class_name: "BUTTON", text: "Rename DLL en&tries", style: 0x50010003, ex_style: 0x0, x: 21, y: 162, cx: 97, cy: 10 },
    RecompControlSpec { id: 1012, class_name: "BUTTON", text: "&Manual load", style: 0x50010003, ex_style: 0x0, x: 21, y: 172, cx: 97, cy: 10 },
    RecompControlSpec { id: 1013, class_name: "BUTTON", text: "&Fill segment gaps", style: 0x50010003, ex_style: 0x0, x: 21, y: 182, cx: 102, cy: 10 },
    RecompControlSpec { id: 1014, class_name: "BUTTON", text: "Make &imports segment", style: 0x50010003, ex_style: 0x0, x: 21, y: 192, cx: 97, cy: 10 },
    RecompControlSpec { id: 1015, class_name: "BUTTON", text: "Do not &align segments", style: 0x50010003, ex_style: 0x0, x: 21, y: 202, cx: 97, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 44, y: 246, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 103, y: 246, cx: 50, cy: 15 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x0, x: 161, y: 246, cx: 50, cy: 15 },
    RecompControlSpec { id: 1019, class_name: "COMBOBOX", text: "Press \"Set\" button to change the processor type", style: 0x50210003, ex_style: 0x0, x: 11, y: 74, cx: 209, cy: 13 },
    RecompControlSpec { id: 1020, class_name: "BUTTON", text: "Set", style: 0x50010000, ex_style: 0x0, x: 224, y: 73, cx: 22, cy: 15 },
    RecompControlSpec { id: 1021, class_name: "BUTTON", text: "Analysis", style: 0x50000007, ex_style: 0x0, x: 155, y: 94, cx: 91, cy: 35 },
    RecompControlSpec { id: 1022, class_name: "BUTTON", text: "&Enabled", style: 0x50010003, ex_style: 0x0, x: 165, y: 103, cx: 65, cy: 10 },
    RecompControlSpec { id: 1023, class_name: "BUTTON", text: "&Indicator enabled", style: 0x50010003, ex_style: 0x0, x: 165, y: 113, cx: 70, cy: 10 },
    RecompControlSpec { id: 1024, class_name: "BUTTON", text: "Kernel options&1", style: 0x50010000, ex_style: 0x0, x: 155, y: 143, cx: 91, cy: 15 },
    RecompControlSpec { id: 1025, class_name: "BUTTON", text: "Kernel options&2", style: 0x50010000, ex_style: 0x0, x: 155, y: 167, cx: 91, cy: 15 },
    RecompControlSpec { id: 1026, class_name: "BUTTON", text: "&Processor options", style: 0x50010000, ex_style: 0x0, x: 155, y: 192, cx: 91, cy: 15 },
    RecompControlSpec { id: 1027, class_name: "EDIT", text: "dlldir", style: 0x50810080, ex_style: 0x200, x: 85, y: 224, cx: 150, cy: 13 },
    RecompControlSpec { id: 1028, class_name: "LISTBOX", text: "The input file possibly has the listed formats", style: 0x50A10001, ex_style: 0x200, x: 11, y: 15, cx: 235, cy: 45 },
    RecompControlSpec { id: 1029, class_name: "BUTTON", text: "...", style: 0x40010000, ex_style: 0x0, x: 240, y: 226, cx: 11, cy: 10 },
];
pub const DLG_TFLOAD: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TFLOAD,
    title: "Load a new file",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 331,
    y: 199,
    cx: 255,
    cy: 268,
    controls: DLG_TFLOAD_CONTROLS,
};

pub const DLG_TFOPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 127, y: 193, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 189, y: 193, cx: 50, cy: 15 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x0, x: 250, y: 193, cx: 50, cy: 15 },
    RecompControlSpec { id: 1004, class_name: "SysTabControl32", text: "", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 301, cy: 188 },
    RecompControlSpec { id: 1005, class_name: "SysTabControl32", text: "Disassembly", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1006, class_name: "STATIC", text: "I&nstructions indention", style: 0x50000000, ex_style: 0x0, x: 160, y: 103, cx: 67, cy: 8 },
    RecompControlSpec { id: 1007, class_name: "STATIC", text: "Co&mments indention", style: 0x50000000, ex_style: 0x0, x: 160, y: 118, cx: 63, cy: 8 },
    RecompControlSpec { id: 1008, class_name: "STATIC", text: "Right mar&gin", style: 0x50000000, ex_style: 0x0, x: 160, y: 133, cx: 39, cy: 8 },
    RecompControlSpec { id: 1009, class_name: "STATIC", text: "&Low suspiciousness limit", style: 0x50000000, ex_style: 0x0, x: 11, y: 133, cx: 76, cy: 8 },
    RecompControlSpec { id: 1010, class_name: "STATIC", text: "&High suspiciousness limit", style: 0x50000000, ex_style: 0x0, x: 11, y: 148, cx: 77, cy: 8 },
    RecompControlSpec { id: 1011, class_name: "STATIC", text: "Line prefix example: 1000:0FE4", style: 0x50000000, ex_style: 0x0, x: 27, y: 113, cx: 99, cy: 8 },
    RecompControlSpec { id: 1012, class_name: "STATIC", text: "Spaces for tabulation", style: 0x50000000, ex_style: 0x0, x: 160, y: 148, cx: 67, cy: 8 },
    RecompControlSpec { id: 1013, class_name: "BUTTON", text: "Address representation", style: 0x50000007, ex_style: 0x0, x: 11, y: 0, cx: 129, cy: 45 },
    RecompControlSpec { id: 1014, class_name: "BUTTON", text: "&Use segment names", style: 0x50010003, ex_style: 0x0, x: 16, y: 30, cx: 91, cy: 10 },
    RecompControlSpec { id: 1015, class_name: "BUTTON", text: "Include &segment addresses", style: 0x50010003, ex_style: 0x0, x: 16, y: 20, cx: 102, cy: 10 },
    RecompControlSpec { id: 1016, class_name: "BUTTON", text: "&Function offsets", style: 0x50010003, ex_style: 0x0, x: 16, y: 10, cx: 102, cy: 10 },
    RecompControlSpec { id: 1017, class_name: "BUTTON", text: "Display disassembly lines", style: 0x50000007, ex_style: 0x0, x: 11, y: 49, cx: 129, cy: 55 },
    RecompControlSpec { id: 1018, class_name: "BUTTON", text: "&Empty lines", style: 0x50010003, ex_style: 0x0, x: 16, y: 59, cx: 102, cy: 10 },
    RecompControlSpec { id: 1019, class_name: "BUTTON", text: "Borders between data/code", style: 0x50010003, ex_style: 0x0, x: 16, y: 69, cx: 102, cy: 10 },
    RecompControlSpec { id: 1020, class_name: "BUTTON", text: "S&ource line numbers", style: 0x50010003, ex_style: 0x0, x: 16, y: 89, cx: 97, cy: 10 },
    RecompControlSpec { id: 1021, class_name: "BUTTON", text: "Basic block boundaries", style: 0x50010003, ex_style: 0x0, x: 16, y: 79, cx: 102, cy: 10 },
    RecompControlSpec { id: 1022, class_name: "BUTTON", text: "Display disassembly line parts", style: 0x50000007, ex_style: 0x0, x: 160, y: 0, cx: 134, cy: 94 },
    RecompControlSpec { id: 1023, class_name: "STATIC", text: "Number of opco&de bytes", style: 0x50000000, ex_style: 0x0, x: 165, y: 79, cx: 77, cy: 8 },
    RecompControlSpec { id: 1024, class_name: "BUTTON", text: "&Comments", style: 0x50010003, ex_style: 0x0, x: 165, y: 30, cx: 113, cy: 10 },
    RecompControlSpec { id: 1025, class_name: "BUTTON", text: "Line &prefixes", style: 0x50010003, ex_style: 0x0, x: 165, y: 10, cx: 102, cy: 10 },
    RecompControlSpec { id: 1026, class_name: "BUTTON", text: "&Repeatable comments", style: 0x50010003, ex_style: 0x0, x: 165, y: 39, cx: 113, cy: 10 },
    RecompControlSpec { id: 1027, class_name: "BUTTON", text: "&Auto comments", style: 0x50010003, ex_style: 0x0, x: 165, y: 49, cx: 113, cy: 10 },
    RecompControlSpec { id: 1028, class_name: "BUTTON", text: "Bad &instruction <BAD> marks", style: 0x50010003, ex_style: 0x0, x: 165, y: 59, cx: 113, cy: 10 },
    RecompControlSpec { id: 1029, class_name: "BUTTON", text: "Stac&k pointer", style: 0x50010003, ex_style: 0x0, x: 165, y: 20, cx: 113, cy: 10 },
    RecompControlSpec { id: 1030, class_name: "EDIT", text: "opcodes", style: 0x50810080, ex_style: 0x200, x: 245, y: 76, cx: 27, cy: 13 },
    RecompControlSpec { id: 1031, class_name: "EDIT", text: "indent", style: 0x50810080, ex_style: 0x200, x: 267, y: 101, cx: 27, cy: 13 },
    RecompControlSpec { id: 1032, class_name: "EDIT", text: "comind", style: 0x50810080, ex_style: 0x200, x: 267, y: 116, cx: 27, cy: 13 },
    RecompControlSpec { id: 1033, class_name: "EDIT", text: "rmargin", style: 0x50810080, ex_style: 0x200, x: 267, y: 130, cx: 27, cy: 13 },
    RecompControlSpec { id: 1034, class_name: "EDIT", text: "lowoff", style: 0x50810080, ex_style: 0x200, x: 91, y: 130, cx: 59, cy: 13 },
    RecompControlSpec { id: 1035, class_name: "EDIT", text: "highoff", style: 0x50810080, ex_style: 0x200, x: 91, y: 145, cx: 59, cy: 13 },
    RecompControlSpec { id: 1036, class_name: "EDIT", text: "tabulation_spaces", style: 0x50810080, ex_style: 0x200, x: 267, y: 145, cx: 27, cy: 13 },
    RecompControlSpec { id: 1037, class_name: "SysTabControl32", text: "Analysis", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1038, class_name: "STATIC", text: "Target &processor", style: 0x50000000, ex_style: 0x0, x: 11, y: 30, cx: 53, cy: 8 },
    RecompControlSpec { id: 1039, class_name: "STATIC", text: "Target &assembler", style: 0x50000000, ex_style: 0x0, x: 11, y: 52, cx: 54, cy: 8 },
    RecompControlSpec { id: 1040, class_name: "COMBOBOX", text: "", style: 0x50210003, ex_style: 0x0, x: 75, y: 27, cx: 166, cy: 13 },
    RecompControlSpec { id: 1041, class_name: "COMBOBOX", text: "", style: 0x50210003, ex_style: 0x0, x: 75, y: 49, cx: 166, cy: 13 },
    RecompControlSpec { id: 1042, class_name: "BUTTON", text: "Analysis", style: 0x50000007, ex_style: 0x0, x: 21, y: 74, cx: 91, cy: 45 },
    RecompControlSpec { id: 1043, class_name: "BUTTON", text: "&Enabled", style: 0x50010003, ex_style: 0x0, x: 32, y: 84, cx: 65, cy: 10 },
    RecompControlSpec { id: 1044, class_name: "BUTTON", text: "&Indicator enabled", style: 0x50010003, ex_style: 0x0, x: 32, y: 98, cx: 70, cy: 10 },
    RecompControlSpec { id: 1045, class_name: "BUTTON", text: "Kernel options&1", style: 0x50010000, ex_style: 0x0, x: 139, y: 79, cx: 70, cy: 15 },
    RecompControlSpec { id: 1046, class_name: "BUTTON", text: "Processo&r specific analysis options", style: 0x50010000, ex_style: 0x0, x: 139, y: 103, cx: 150, cy: 15 },
    RecompControlSpec { id: 1047, class_name: "BUTTON", text: "&Set", style: 0x58010000, ex_style: 0x0, x: 251, y: 25, cx: 22, cy: 15 },
    RecompControlSpec { id: 1048, class_name: "BUTTON", text: "Kernel options&2", style: 0x50010000, ex_style: 0x0, x: 219, y: 79, cx: 70, cy: 15 },
    RecompControlSpec { id: 1049, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 139, y: 128, cx: 150, cy: 15 },
    RecompControlSpec { id: 1050, class_name: "SysTabControl32", text: "Cross-references", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1051, class_name: "STATIC", text: "CREF: ", style: 0x50000000, ex_style: 0x0, x: 53, y: 94, cx: 23, cy: 8 },
    RecompControlSpec { id: 1052, class_name: "STATIC", text: "1000:", style: 0x50000000, ex_style: 0x0, x: 80, y: 94, cx: 18, cy: 8 },
    RecompControlSpec { id: 1053, class_name: "STATIC", text: "Example:", style: 0x50000000, ex_style: 0x0, x: 21, y: 94, cx: 29, cy: 8 },
    RecompControlSpec { id: 1054, class_name: "STATIC", text: "0FE0", style: 0x50000000, ex_style: 0x0, x: 101, y: 94, cx: 17, cy: 8 },
    RecompControlSpec { id: 1055, class_name: "STATIC", text: "Right &margin", style: 0x50000000, ex_style: 0x0, x: 149, y: 22, cx: 39, cy: 8 },
    RecompControlSpec { id: 1056, class_name: "STATIC", text: "Cross reference &depth", style: 0x50000000, ex_style: 0x0, x: 149, y: 42, cx: 69, cy: 8 },
    RecompControlSpec { id: 1057, class_name: "STATIC", text: "&Number of displayed xrefs", style: 0x50000000, ex_style: 0x0, x: 149, y: 62, cx: 81, cy: 8 },
    RecompControlSpec { id: 1058, class_name: "BUTTON", text: "Cross reference parts", style: 0x50000007, ex_style: 0x0, x: 16, y: 15, cx: 118, cy: 70 },
    RecompControlSpec { id: 1059, class_name: "BUTTON", text: "Display xref &type mark", style: 0x50010003, ex_style: 0x0, x: 21, y: 39, cx: 102, cy: 10 },
    RecompControlSpec { id: 1060, class_name: "BUTTON", text: "Display &function offsets", style: 0x50010003, ex_style: 0x0, x: 21, y: 54, cx: 102, cy: 10 },
    RecompControlSpec { id: 1061, class_name: "BUTTON", text: "Display xref &values", style: 0x50010003, ex_style: 0x0, x: 21, y: 25, cx: 102, cy: 10 },
    RecompControlSpec { id: 1062, class_name: "BUTTON", text: "Display se&gments in xrefs", style: 0x50010003, ex_style: 0x0, x: 21, y: 69, cx: 102, cy: 10 },
    RecompControlSpec { id: 1063, class_name: "EDIT", text: "margin", style: 0x50810080, ex_style: 0x200, x: 245, y: 20, cx: 43, cy: 13 },
    RecompControlSpec { id: 1064, class_name: "EDIT", text: "depth", style: 0x50810080, ex_style: 0x200, x: 245, y: 39, cx: 43, cy: 13 },
    RecompControlSpec { id: 1065, class_name: "EDIT", text: "xrefnum", style: 0x50810080, ex_style: 0x200, x: 245, y: 59, cx: 43, cy: 13 },
    RecompControlSpec { id: 1066, class_name: "SysTabControl32", text: "Strings", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1067, class_name: "STATIC", text: "ASCII next &line char (forces next line)", style: 0x50000000, ex_style: 0x0, x: 11, y: 52, cx: 115, cy: 8 },
    RecompControlSpec { id: 1068, class_name: "STATIC", text: "String type", style: 0x50000000, ex_style: 0x0, x: 11, y: 74, cx: 33, cy: 8 },
    RecompControlSpec { id: 1069, class_name: "STATIC", text: "String termination symbol 1", style: 0x50000000, ex_style: 0x0, x: 11, y: 91, cx: 83, cy: 8 },
    RecompControlSpec { id: 1070, class_name: "STATIC", text: "String termination symbol 2", style: 0x50000000, ex_style: 0x0, x: 11, y: 106, cx: 83, cy: 8 },
    RecompControlSpec { id: 1071, class_name: "BUTTON", text: "Name generation", style: 0x50000007, ex_style: 0x0, x: 165, y: 5, cx: 123, cy: 129 },
    RecompControlSpec { id: 1072, class_name: "STATIC", text: "Pre&fix", style: 0x50000000, ex_style: 0x0, x: 176, y: 17, cx: 17, cy: 8 },
    RecompControlSpec { id: 1073, class_name: "EDIT", text: "nameprefix", style: 0x50810080, ex_style: 0x200, x: 203, y: 15, cx: 81, cy: 13 },
    RecompControlSpec { id: 1074, class_name: "BUTTON", text: "&Mask as autogenerated", style: 0x50010003, ex_style: 0x0, x: 176, y: 34, cx: 102, cy: 10 },
    RecompControlSpec { id: 1075, class_name: "BUTTON", text: "Generate &serial names", style: 0x50010003, ex_style: 0x0, x: 176, y: 64, cx: 102, cy: 10 },
    RecompControlSpec { id: 1076, class_name: "BUTTON", text: "Serial names", style: 0x50000007, ex_style: 0x0, x: 171, y: 79, cx: 113, cy: 50 },
    RecompControlSpec { id: 1077, class_name: "STATIC", text: "&Number", style: 0x50000000, ex_style: 0x0, x: 176, y: 91, cx: 25, cy: 8 },
    RecompControlSpec { id: 1078, class_name: "STATIC", text: "&Width", style: 0x50000000, ex_style: 0x0, x: 176, y: 111, cx: 19, cy: 8 },
    RecompControlSpec { id: 1079, class_name: "EDIT", text: "sernum", style: 0x50810080, ex_style: 0x200, x: 208, y: 89, cx: 70, cy: 13 },
    RecompControlSpec { id: 1080, class_name: "EDIT", text: "serwidth", style: 0x50810080, ex_style: 0x200, x: 208, y: 108, cx: 70, cy: 13 },
    RecompControlSpec { id: 1081, class_name: "BUTTON", text: "Preserve case", style: 0x50010003, ex_style: 0x0, x: 176, y: 49, cx: 107, cy: 10 },
    RecompControlSpec { id: 1082, class_name: "BUTTON", text: "&Generate names", style: 0x50010003, ex_style: 0x0, x: 11, y: 10, cx: 118, cy: 10 },
    RecompControlSpec { id: 1083, class_name: "EDIT", text: "asciibreak", style: 0x50810080, ex_style: 0x200, x: 128, y: 49, cx: 22, cy: 13 },
    RecompControlSpec { id: 1084, class_name: "BUTTON", text: "&Comment ASCII references", style: 0x50010003, ex_style: 0x0, x: 11, y: 25, cx: 118, cy: 10 },
    RecompControlSpec { id: 1085, class_name: "COMBOBOX", text: "Default string type", style: 0x50210003, ex_style: 0x0, x: 53, y: 71, cx: 97, cy: 13 },
    RecompControlSpec { id: 1086, class_name: "EDIT", text: "strterm1", style: 0x50810080, ex_style: 0x200, x: 112, y: 89, cx: 33, cy: 13 },
    RecompControlSpec { id: 1087, class_name: "EDIT", text: "strterm2", style: 0x50810080, ex_style: 0x200, x: 112, y: 103, cx: 33, cy: 13 },
    RecompControlSpec { id: 1088, class_name: "SysTabControl32", text: "Browser", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1089, class_name: "STATIC", text: "Number of lines for &auto scroll", style: 0x50000000, ex_style: 0x0, x: 16, y: 89, cx: 93, cy: 8 },
    RecompControlSpec { id: 1090, class_name: "STATIC", text: "Number of lines for identifiers hints", style: 0x50000000, ex_style: 0x0, x: 16, y: 30, cx: 107, cy: 8 },
    RecompControlSpec { id: 1091, class_name: "STATIC", text: "Number of items in navigation stack drop-down menus", style: 0x50000000, ex_style: 0x0, x: 16, y: 64, cx: 112, cy: 16 },
    RecompControlSpec { id: 1092, class_name: "STATIC", text: "Delay for identifier hints (milliseconds)", style: 0x50000000, ex_style: 0x0, x: 16, y: 44, cx: 116, cy: 8 },
    RecompControlSpec { id: 1093, class_name: "BUTTON", text: "Auto &highlight the current identifier", style: 0x50010003, ex_style: 0x0, x: 16, y: 10, cx: 129, cy: 10 },
    RecompControlSpec { id: 1094, class_name: "EDIT", text: "auto_scroll", style: 0x50810080, ex_style: 0x200, x: 139, y: 86, cx: 33, cy: 13 },
    RecompControlSpec { id: 1095, class_name: "EDIT", text: "hint_lines", style: 0x50810080, ex_style: 0x200, x: 139, y: 27, cx: 33, cy: 13 },
    RecompControlSpec { id: 1096, class_name: "BUTTON", text: "Mouse wheel permits to resize", style: 0x50010003, ex_style: 0x0, x: 181, y: 30, cx: 107, cy: 10 },
    RecompControlSpec { id: 1097, class_name: "EDIT", text: "navigation_stack_lines", style: 0x50810080, ex_style: 0x200, x: 139, y: 63, cx: 33, cy: 13 },
    RecompControlSpec { id: 1098, class_name: "EDIT", text: "hint_delay", style: 0x50810080, ex_style: 0x200, x: 139, y: 42, cx: 33, cy: 13 },
    RecompControlSpec { id: 1099, class_name: "SysTabControl32", text: "Graph", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1100, class_name: "BUTTON", text: "Use &graph view by default", style: 0x50010003, ex_style: 0x0, x: 11, y: 5, cx: 166, cy: 10 },
    RecompControlSpec { id: 1101, class_name: "BUTTON", text: "Enable graph &animation", style: 0x50010003, ex_style: 0x0, x: 11, y: 20, cx: 166, cy: 10 },
    RecompControlSpec { id: 1102, class_name: "BUTTON", text: "Draw node shado&ws", style: 0x50010003, ex_style: 0x0, x: 11, y: 34, cx: 166, cy: 10 },
    RecompControlSpec { id: 1103, class_name: "BUTTON", text: "Auto &fit graph into window", style: 0x50010003, ex_style: 0x0, x: 11, y: 49, cx: 166, cy: 10 },
    RecompControlSpec { id: 1104, class_name: "BUTTON", text: "Fit window max &zoom level 100%", style: 0x50010003, ex_style: 0x0, x: 11, y: 64, cx: 166, cy: 10 },
    RecompControlSpec { id: 1105, class_name: "BUTTON", text: "Re-layout graph if nodes &overlap", style: 0x50010003, ex_style: 0x0, x: 11, y: 79, cx: 166, cy: 10 },
    RecompControlSpec { id: 1106, class_name: "BUTTON", text: "Re-layout graph upon &screen refresh", style: 0x50010003, ex_style: 0x0, x: 11, y: 94, cx: 166, cy: 10 },
    RecompControlSpec { id: 1107, class_name: "BUTTON", text: "&Truncate at the right margin", style: 0x50010003, ex_style: 0x0, x: 11, y: 108, cx: 166, cy: 10 },
    RecompControlSpec { id: 1108, class_name: "BUTTON", text: "&Lock graph layout", style: 0x50010003, ex_style: 0x0, x: 11, y: 123, cx: 166, cy: 10 },
    RecompControlSpec { id: 1109, class_name: "SysTabControl32", text: "Misc", style: 0x50010000, ex_style: 0x0, x: 5, y: 0, cx: 40, cy: 12 },
    RecompControlSpec { id: 1110, class_name: "STATIC", text: "&Editor", style: 0x50000000, ex_style: 0x0, x: 16, y: 44, cx: 18, cy: 8 },
    RecompControlSpec { id: 1111, class_name: "STATIC", text: "&Navigation band refresh interval (milliseconds)", style: 0x50000000, ex_style: 0x0, x: 16, y: 64, cx: 143, cy: 8 },
    RecompControlSpec { id: 1112, class_name: "EDIT", text: "Editor", style: 0x50810080, ex_style: 0x200, x: 64, y: 42, cx: 225, cy: 13 },
    RecompControlSpec { id: 1113, class_name: "BUTTON", text: "&Unhide collapsed items automatically when jumping to them", style: 0x50010003, ex_style: 0x0, x: 16, y: 10, cx: 225, cy: 10 },
    RecompControlSpec { id: 1114, class_name: "BUTTON", text: "La&zy jumps", style: 0x50010003, ex_style: 0x0, x: 16, y: 25, cx: 225, cy: 10 },
    RecompControlSpec { id: 1115, class_name: "EDIT", text: "How often the navigation bar is refereshed", style: 0x50810080, ex_style: 0x200, x: 203, y: 62, cx: 86, cy: 13 },
    RecompControlSpec { id: 1116, class_name: "BUTTON", text: "C&onvert already defined bytes", style: 0x50000007, ex_style: 0x0, x: 16, y: 81, cx: 273, cy: 25 },
    RecompControlSpec { id: 1117, class_name: "BUTTON", text: "Always convert", style: 0x50010009, ex_style: 0x0, x: 21, y: 91, cx: 70, cy: 10 },
    RecompControlSpec { id: 1118, class_name: "BUTTON", text: "Ask to convert", style: 0x50010009, ex_style: 0x0, x: 123, y: 91, cx: 65, cy: 10 },
    RecompControlSpec { id: 1119, class_name: "BUTTON", text: "Never convert", style: 0x50010009, ex_style: 0x0, x: 224, y: 91, cx: 59, cy: 10 },
    RecompControlSpec { id: 1120, class_name: "BUTTON", text: "Associate .IDB file extension with IDA", style: 0x50010003, ex_style: 0x0, x: 16, y: 113, cx: 134, cy: 10 },
    RecompControlSpec { id: 1121, class_name: "BUTTON", text: "Enable autocomplete in forms", style: 0x50010003, ex_style: 0x0, x: 16, y: 128, cx: 134, cy: 10 },
    RecompControlSpec { id: 1122, class_name: "BUTTON", text: "Use templates in Welcome page", style: 0x50010003, ex_style: 0x0, x: 16, y: 143, cx: 134, cy: 10 },
    RecompControlSpec { id: 1123, class_name: "BUTTON", text: "&Default", style: 0x40010003, ex_style: 0x0, x: 10, y: 198, cx: 49, cy: 10 },
];
pub const DLG_TFOPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TFOPTIONS,
    title: "IDA Options",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 191,
    y: 153,
    cx: 313,
    cy: 212,
    controls: DLG_TFOPTIONS_CONTROLS,
};

pub const DLG_TGRZOOM_CONTROLS: &[RecompControlSpec] = &[
];
pub const DLG_TGRZOOM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TGRZOOM,
    title: "Graph overview",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 130,
    y: 68,
    cx: 133,
    cy: 123,
    controls: DLG_TGRZOOM_CONTROLS,
};

pub const DLG_THEXFORM_CONTROLS: &[RecompControlSpec] = &[
];
pub const DLG_THEXFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_THEXFORM,
    title: "Hex View",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 215,
    y: 142,
    cx: 349,
    cy: 260,
    controls: DLG_THEXFORM_CONTROLS,
};

pub const DLG_TIDAWINDOW_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 0, y: 252, cx: 528, cy: 2 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "Panel1", style: 0x50020000, ex_style: 0x0, x: 0, y: 254, cx: 528, cy: 87 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "Panel1", style: 0x50020000, ex_style: 0x0, x: 0, y: 254, cx: 528, cy: 76 },
    RecompControlSpec { id: 1004, class_name: "EDIT", text: "Evaluate expression or run IDC built-in function. A ';' or '}' char at the end of the line suppress the printing of the return value.", style: 0x48A10004, ex_style: 0x200, x: 0, y: 317, cx: 528, cy: 12 },
    RecompControlSpec { id: 1005, class_name: "LISTBOX", text: "", style: 0x50A10001, ex_style: 0x200, x: 0, y: 254, cx: 528, cy: 63 },
    RecompControlSpec { id: 1006, class_name: "msctls_statusbar32", text: "hint", style: 0x50000000, ex_style: 0x0, x: 0, y: 329, cx: 528, cy: 12 },
    RecompControlSpec { id: 1007, class_name: "SysTabControl32", text: "", style: 0x50010000, ex_style: 0x0, x: 0, y: 81, cx: 528, cy: 17 },
    RecompControlSpec { id: 1008, class_name: "ToolbarWindow32", text: "", style: 0x40000000, ex_style: 0x0, x: 0, y: 0, cx: 528, cy: 81 },
    RecompControlSpec { id: 1009, class_name: "ToolbarWindow32", text: "Files", style: 0x40000000, ex_style: 0x0, x: 7, y: 1, cx: 31, cy: 14 },
    RecompControlSpec { id: 1010, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 7, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1011, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 23, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1012, class_name: "ToolbarWindow32", text: "Jumps", style: 0x40000000, ex_style: 0x0, x: 47, y: 1, cx: 31, cy: 14 },
    RecompControlSpec { id: 1013, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 47, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1014, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 71, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1015, class_name: "ToolbarWindow32", text: "Views", style: 0x40000000, ex_style: 0x0, x: 7, y: 17, cx: 46, cy: 14 },
    RecompControlSpec { id: 1016, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 7, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1017, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 23, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1018, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 38, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1019, class_name: "ToolbarWindow32", text: "Lists", style: 0x40000000, ex_style: 0x0, x: 250, y: 17, cx: 77, cy: 14 },
    RecompControlSpec { id: 1020, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 250, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1021, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 265, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1022, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 281, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1023, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 296, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1024, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 311, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1025, class_name: "ToolbarWindow32", text: "Segments", style: 0x40000000, ex_style: 0x0, x: 62, y: 49, cx: 46, cy: 14 },
    RecompControlSpec { id: 1026, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 62, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1027, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 77, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1028, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 93, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1029, class_name: "ToolbarWindow32", text: "Signatures - Types", style: 0x50000000, ex_style: 0x0, x: 335, y: 17, cx: 31, cy: 14 },
    RecompControlSpec { id: 1030, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 335, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1031, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 351, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1032, class_name: "ToolbarWindow32", text: "Structures - Enumerations", style: 0x40000000, ex_style: 0x0, x: 7, y: 33, cx: 31, cy: 14 },
    RecompControlSpec { id: 1033, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 7, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1034, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 23, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1035, class_name: "ToolbarWindow32", text: "Analysis", style: 0x40000000, ex_style: 0x0, x: 491, y: 17, cx: 31, cy: 14 },
    RecompControlSpec { id: 1036, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 491, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1037, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 506, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1038, class_name: "ToolbarWindow32", text: "Utilities", style: 0x40000000, ex_style: 0x0, x: 7, y: 49, cx: 46, cy: 14 },
    RecompControlSpec { id: 1039, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 7, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1040, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 23, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1041, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 38, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1042, class_name: "ToolbarWindow32", text: "Edition", style: 0x40000000, ex_style: 0x0, x: 47, y: 33, cx: 107, cy: 14 },
    RecompControlSpec { id: 1043, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 47, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1044, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 62, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1045, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 77, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1046, class_name: "BUTTON", text: "St&rings", style: 0x50000000, ex_style: 0x0, x: 93, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1047, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 117, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1048, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 132, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1049, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 147, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1050, class_name: "ToolbarWindow32", text: "Hide/Unhide", style: 0x40000000, ex_style: 0x0, x: 385, y: 1, cx: 46, cy: 14 },
    RecompControlSpec { id: 1051, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 385, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1052, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 400, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1053, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 415, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1054, class_name: "ToolbarWindow32", text: "Operands", style: 0x40000000, ex_style: 0x0, x: 171, y: 33, cx: 138, cy: 14 },
    RecompControlSpec { id: 1055, class_name: "BUTTON", text: "&Offset", style: 0x50000000, ex_style: 0x0, x: 171, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1056, class_name: "BUTTON", text: "&Number", style: 0x50000000, ex_style: 0x0, x: 195, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1057, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 219, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1058, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 235, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1059, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 250, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1060, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 265, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1061, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 281, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1062, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 296, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1063, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 311, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1064, class_name: "ToolbarWindow32", text: "Cross references", style: 0x40000000, ex_style: 0x0, x: 405, y: 33, cx: 31, cy: 14 },
    RecompControlSpec { id: 1065, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 405, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1066, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 421, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1067, class_name: "ToolbarWindow32", text: "Graphs", style: 0x40000000, ex_style: 0x0, x: 445, y: 33, cx: 77, cy: 14 },
    RecompControlSpec { id: 1068, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 445, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1069, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 460, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1070, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 475, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1071, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 491, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1072, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 506, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1073, class_name: "ToolbarWindow32", text: "Comments", style: 0x40000000, ex_style: 0x0, x: 335, y: 33, cx: 61, cy: 14 },
    RecompControlSpec { id: 1074, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 335, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1075, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 351, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1076, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 366, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1077, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 381, y: 33, cx: 40, cy: 12 },
    RecompControlSpec { id: 1078, class_name: "ToolbarWindow32", text: "Search", style: 0x40000000, ex_style: 0x0, x: 103, y: 1, cx: 272, cy: 14 },
    RecompControlSpec { id: 1079, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 103, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1080, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 119, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1081, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 134, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1082, class_name: "BUTTON", text: "ToolButton10", style: 0x50000000, ex_style: 0x0, x: 149, y: 1, cx: 5, cy: 12 },
    RecompControlSpec { id: 1083, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 155, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1084, class_name: "BUTTON", text: "ToolButton12", style: 0x50000000, ex_style: 0x0, x: 170, y: 1, cx: 5, cy: 12 },
    RecompControlSpec { id: 1085, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 175, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1086, class_name: "BUTTON", text: "ToolButton14", style: 0x50000000, ex_style: 0x0, x: 191, y: 1, cx: 5, cy: 12 },
    RecompControlSpec { id: 1087, class_name: "COMBOBOX", text: "Type of search", style: 0x50210003, ex_style: 0x0, x: 196, y: 1, cx: 95, cy: 13 },
    RecompControlSpec { id: 1088, class_name: "COMBOBOX", text: "", style: 0x50210003, ex_style: 0x0, x: 291, y: 1, cx: 64, cy: 13 },
    RecompControlSpec { id: 1089, class_name: "BUTTON", text: "ToolButtonDivider", style: 0x50000000, ex_style: 0x0, x: 355, y: 1, cx: 5, cy: 12 },
    RecompControlSpec { id: 1090, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 360, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1091, class_name: "ToolbarWindow32", text: "Windows", style: 0x40000000, ex_style: 0x0, x: 439, y: 1, cx: 82, cy: 14 },
    RecompControlSpec { id: 1092, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 439, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1093, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 455, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1094, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 470, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1095, class_name: "BUTTON", text: "ToolButton17", style: 0x50000000, ex_style: 0x0, x: 485, y: 1, cx: 5, cy: 12 },
    RecompControlSpec { id: 1096, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 491, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1097, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 506, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1098, class_name: "ToolbarWindow32", text: "Functions", style: 0x40000000, ex_style: 0x0, x: 117, y: 49, cx: 46, cy: 14 },
    RecompControlSpec { id: 1099, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 117, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1100, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 132, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1101, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 147, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1102, class_name: "ToolbarWindow32", text: "Structures", style: 0x40000000, ex_style: 0x0, x: 355, y: 65, cx: 97, cy: 14 },
    RecompControlSpec { id: 1103, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 355, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1104, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 370, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1105, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 385, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1106, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 401, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1107, class_name: "BUTTON", text: "ToolButton24", style: 0x50000000, ex_style: 0x0, x: 416, y: 65, cx: 5, cy: 12 },
    RecompControlSpec { id: 1108, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 421, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1109, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 437, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1110, class_name: "ToolbarWindow32", text: "Enumerations", style: 0x40000000, ex_style: 0x0, x: 171, y: 49, cx: 97, cy: 14 },
    RecompControlSpec { id: 1111, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 171, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1112, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 187, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1113, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 202, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1114, class_name: "BUTTON", text: "ToolButton30", style: 0x50000000, ex_style: 0x0, x: 217, y: 49, cx: 5, cy: 12 },
    RecompControlSpec { id: 1115, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 223, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1116, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 238, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1117, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 253, y: 49, cx: 40, cy: 12 },
    RecompControlSpec { id: 1118, class_name: "ToolbarWindow32", text: "Debugger commands", style: 0x40000000, ex_style: 0x0, x: 7, y: 65, cx: 149, cy: 14 },
    RecompControlSpec { id: 1119, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 7, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1120, class_name: "BUTTON", text: "Pause the debugged process", style: 0x50000000, ex_style: 0x0, x: 23, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1121, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 38, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1122, class_name: "BUTTON", text: "ToolButton40", style: 0x50000000, ex_style: 0x0, x: 53, y: 65, cx: 5, cy: 12 },
    RecompControlSpec { id: 1123, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 59, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1124, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 74, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1125, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 89, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1126, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 105, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1127, class_name: "BUTTON", text: "ToolButton46", style: 0x50000000, ex_style: 0x0, x: 120, y: 65, cx: 5, cy: 12 },
    RecompControlSpec { id: 1128, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 125, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1129, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 141, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1130, class_name: "ToolbarWindow32", text: "Desktop", style: 0x40000000, ex_style: 0x0, x: 375, y: 17, cx: 97, cy: 14 },
    RecompControlSpec { id: 1131, class_name: "COMBOBOX", text: "Load a desktop configuration", style: 0x50210003, ex_style: 0x0, x: 375, y: 17, cx: 67, cy: 13 },
    RecompControlSpec { id: 1132, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 441, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1133, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 457, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1134, class_name: "ToolbarWindow32", text: "Breakpoints", style: 0x40000000, ex_style: 0x0, x: 165, y: 65, cx: 46, cy: 14 },
    RecompControlSpec { id: 1135, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 165, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1136, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 180, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1137, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 195, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1138, class_name: "ToolbarWindow32", text: "Watches", style: 0x40000000, ex_style: 0x0, x: 219, y: 65, cx: 46, cy: 14 },
    RecompControlSpec { id: 1139, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 219, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1140, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 235, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1141, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 250, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1142, class_name: "ToolbarWindow32", text: "Tracing", style: 0x40000000, ex_style: 0x0, x: 274, y: 65, cx: 72, cy: 14 },
    RecompControlSpec { id: 1143, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 274, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1144, class_name: "BUTTON", text: "ToolButton85", style: 0x50000000, ex_style: 0x0, x: 289, y: 65, cx: 5, cy: 12 },
    RecompControlSpec { id: 1145, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 295, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1146, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 310, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1147, class_name: "BUTTON", text: "ToolButton91", style: 0x50000000, ex_style: 0x0, x: 325, y: 65, cx: 5, cy: 12 },
    RecompControlSpec { id: 1148, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 331, y: 65, cx: 40, cy: 12 },
    RecompControlSpec { id: 1149, class_name: "ToolbarWindow32", text: "Graph view", style: 0x40000000, ex_style: 0x0, x: 62, y: 17, cx: 179, cy: 14 },
    RecompControlSpec { id: 1150, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 62, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1151, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 77, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1152, class_name: "BUTTON", text: "ToolButton108", style: 0x50000000, ex_style: 0x0, x: 93, y: 17, cx: 5, cy: 12 },
    RecompControlSpec { id: 1153, class_name: "BUTTON", text: "", style: 0x40000000, ex_style: 0x0, x: 98, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1154, class_name: "BUTTON", text: "", style: 0x40000000, ex_style: 0x0, x: 113, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1155, class_name: "BUTTON", text: "", style: 0x40000000, ex_style: 0x0, x: 129, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1156, class_name: "BUTTON", text: "ToolButton104", style: 0x40000000, ex_style: 0x0, x: 144, y: 17, cx: 5, cy: 12 },
    RecompControlSpec { id: 1157, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 149, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1158, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 165, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1159, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 180, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1160, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 195, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1161, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 211, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1162, class_name: "BUTTON", text: "", style: 0x50000000, ex_style: 0x0, x: 226, y: 17, cx: 40, cy: 12 },
    RecompControlSpec { id: 1163, class_name: "STATIC", text: "Drag a file here to disassemble ", style: 0x50020000, ex_style: 0x0, x: 0, y: 98, cx: 528, cy: 153 },
];
pub const DLG_TIDAWINDOW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TIDAWINDOW,
    title: "The interactive disassembler",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x10CF0040,
    ex_style: 0x0,
    x: 232,
    y: 185,
    cx: 528,
    cy: 341,
    controls: DLG_TIDAWINDOW_CONTROLS,
};

pub const DLG_TLICENSEFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "EDIT", text: "", style: 0x50A10004, ex_style: 0x200, x: 0, y: 0, cx: 335, cy: 257 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "I Agree", style: 0x50010000, ex_style: 0x0, x: 69, y: 271, cx: 54, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "I Disagree", style: 0x50010000, ex_style: 0x0, x: 203, y: 271, cx: 54, cy: 15 },
];
pub const DLG_TLICENSEFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TLICENSEFORM,
    title: "IDA Pro License",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 266,
    y: 130,
    cx: 335,
    cy: 294,
    controls: DLG_TLICENSEFORM_CONTROLS,
};

pub const DLG_TLOADBINBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Additional binary files can be loaded into the database using the \"File, Load file, Addtional binary file\" command.", style: 0x50000000, ex_style: 0x0, x: 16, y: 222, cx: 182, cy: 16 },
    RecompControlSpec { id: 1002, class_name: "BUTTON", text: "RAM", style: 0x50000007, ex_style: 0x0, x: 16, y: 5, cx: 182, cy: 60 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "RAM start address", style: 0x50000000, ex_style: 0x0, x: 21, y: 32, cx: 58, cy: 8 },
    RecompControlSpec { id: 1004, class_name: "STATIC", text: "RAM size", style: 0x50000000, ex_style: 0x0, x: 21, y: 47, cx: 30, cy: 8 },
    RecompControlSpec { id: 1005, class_name: "BUTTON", text: "Create RAM section", style: 0x50010003, ex_style: 0x0, x: 21, y: 15, cx: 113, cy: 10 },
    RecompControlSpec { id: 1006, class_name: "EDIT", text: "ramea", style: 0x50810080, ex_style: 0x200, x: 101, y: 30, cx: 81, cy: 13 },
    RecompControlSpec { id: 1007, class_name: "EDIT", text: "ramsize", style: 0x50810080, ex_style: 0x200, x: 101, y: 44, cx: 81, cy: 13 },
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "ROM", style: 0x50000007, ex_style: 0x0, x: 16, y: 69, cx: 182, cy: 65 },
    RecompControlSpec { id: 1009, class_name: "STATIC", text: "ROM start address", style: 0x50000000, ex_style: 0x0, x: 21, y: 96, cx: 59, cy: 8 },
    RecompControlSpec { id: 1010, class_name: "STATIC", text: "ROM size", style: 0x50000000, ex_style: 0x0, x: 21, y: 111, cx: 31, cy: 8 },
    RecompControlSpec { id: 1011, class_name: "BUTTON", text: "Create ROM section", style: 0x50010003, ex_style: 0x0, x: 21, y: 79, cx: 113, cy: 10 },
    RecompControlSpec { id: 1012, class_name: "EDIT", text: "romea", style: 0x50810080, ex_style: 0x200, x: 101, y: 94, cx: 81, cy: 13 },
    RecompControlSpec { id: 1013, class_name: "EDIT", text: "romsize", style: 0x50810080, ex_style: 0x200, x: 101, y: 108, cx: 81, cy: 13 },
    RecompControlSpec { id: 1014, class_name: "BUTTON", text: "Input file", style: 0x50000007, ex_style: 0x0, x: 16, y: 143, cx: 182, cy: 74 },
    RecompControlSpec { id: 1015, class_name: "STATIC", text: "Loading address", style: 0x50000000, ex_style: 0x0, x: 21, y: 160, cx: 52, cy: 8 },
    RecompControlSpec { id: 1016, class_name: "STATIC", text: "Loading size", style: 0x50000000, ex_style: 0x0, x: 21, y: 199, cx: 39, cy: 8 },
    RecompControlSpec { id: 1017, class_name: "STATIC", text: "File offset", style: 0x50000000, ex_style: 0x0, x: 21, y: 180, cx: 30, cy: 8 },
    RecompControlSpec { id: 1018, class_name: "EDIT", text: "loadea", style: 0x50810080, ex_style: 0x200, x: 101, y: 158, cx: 81, cy: 13 },
    RecompControlSpec { id: 1019, class_name: "EDIT", text: "loadsize", style: 0x50810080, ex_style: 0x200, x: 101, y: 197, cx: 81, cy: 13 },
    RecompControlSpec { id: 1020, class_name: "EDIT", text: "offset", style: 0x50810080, ex_style: 0x200, x: 101, y: 177, cx: 81, cy: 13 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 48, y: 243, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 117, y: 243, cx: 50, cy: 15 },
];
pub const DLG_TLOADBINBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TLOADBINBOX,
    title: "Disassembly memory organization",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 391,
    y: 52,
    cx: 215,
    cy: 271,
    controls: DLG_TLOADBINBOX_CONTROLS,
};

pub const DLG_TMDIFORM_CONTROLS: &[RecompControlSpec] = &[
];
pub const DLG_TMDIFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TMDIFORM,
    title: "",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 246,
    y: 199,
    cx: 351,
    cy: 145,
    controls: DLG_TMDIFORM_CONTROLS,
};

pub const DLG_TMSGFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "", style: 0x40000000, ex_style: 0x0, x: 7, y: 6, cx: 21, cy: 20 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "Label1", style: 0x40000000, ex_style: 0x0, x: 33, y: 5, cx: 21, cy: 8 },
    RecompControlSpec { id: 1003, class_name: "BUTTON", text: "bYes", style: 0x40010000, ex_style: 0x0, x: 5, y: 74, cx: 50, cy: 15 },
    RecompControlSpec { id: 1004, class_name: "BUTTON", text: "bNo", style: 0x40010000, ex_style: 0x0, x: 69, y: 74, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "bCancel", style: 0x40010000, ex_style: 0x0, x: 133, y: 74, cx: 50, cy: 15 },
    RecompControlSpec { id: 1006, class_name: "BUTTON", text: "", style: 0x40010000, ex_style: 0x0, x: 208, y: 74, cx: 50, cy: 15 },
    RecompControlSpec { id: 1007, class_name: "BUTTON", text: "&Don't display this message again", style: 0x40010003, ex_style: 0x0, x: 5, y: 62, cx: 118, cy: 10 },
];
pub const DLG_TMSGFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TMSGFORM,
    title: "Please confirm",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 349,
    y: 241,
    cx: 191,
    cy: 93,
    controls: DLG_TMSGFORM_CONTROLS,
};

pub const DLG_TMYDIALOG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 21, y: 108, cx: 50, cy: 15 },
    RecompControlSpec { id: 1002, class_name: "BUTTON", text: "No", style: 0x50010000, ex_style: 0x0, x: 80, y: 108, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 139, y: 108, cx: 50, cy: 15 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x0, x: 197, y: 108, cx: 50, cy: 15 },
];
pub const DLG_TMYDIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TMYDIALOG,
    title: "MyDialog",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 191,
    y: 442,
    cx: 277,
    cy: 136,
    controls: DLG_TMYDIALOG_CONTROLS,
};

pub const DLG_TNAVBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Library function ", style: 0x50000000, ex_style: 0x0, x: 230, y: 1, cx: 50, cy: 8 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "Regular function ", style: 0x50000000, ex_style: 0x0, x: 230, y: 10, cx: 54, cy: 8 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "Instruction", style: 0x50000000, ex_style: 0x0, x: 230, y: 20, cx: 33, cy: 8 },
    RecompControlSpec { id: 1004, class_name: "STATIC", text: "Data", style: 0x50000000, ex_style: 0x0, x: 299, y: 1, cx: 15, cy: 8 },
    RecompControlSpec { id: 1005, class_name: "STATIC", text: "Unexplored", style: 0x50000000, ex_style: 0x0, x: 299, y: 10, cx: 36, cy: 8 },
    RecompControlSpec { id: 1006, class_name: "STATIC", text: "Additional display:", style: 0x50000000, ex_style: 0x0, x: 5, y: 30, cx: 56, cy: 8 },
    RecompControlSpec { id: 1007, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 160, y: 30, cx: 3, cy: 8 },
    RecompControlSpec { id: 1008, class_name: "STATIC", text: "External symbol", style: 0x50000000, ex_style: 0x0, x: 299, y: 20, cx: 64, cy: 8 },
    RecompControlSpec { id: 1009, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 217, y: 1, cx: 9, cy: 8 },
    RecompControlSpec { id: 1010, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 217, y: 10, cx: 9, cy: 8 },
    RecompControlSpec { id: 1011, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 217, y: 20, cx: 9, cy: 8 },
    RecompControlSpec { id: 1012, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 287, y: 1, cx: 9, cy: 8 },
    RecompControlSpec { id: 1013, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 287, y: 10, cx: 9, cy: 8 },
    RecompControlSpec { id: 1014, class_name: "COMBOBOX", text: "", style: 0x50210003, ex_style: 0x0, x: 69, y: 27, cx: 86, cy: 13 },
    RecompControlSpec { id: 1015, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 287, y: 20, cx: 9, cy: 8 },
    RecompControlSpec { id: 1016, class_name: "STATIC", text: "Panel1", style: 0x50020000, ex_style: 0x0, x: 0, y: 0, cx: 214, cy: 25 },
];
pub const DLG_TNAVBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TNAVBOX,
    title: "Overview navigator.",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 300,
    y: 118,
    cx: 370,
    cy: 63,
    controls: DLG_TNAVBOX_CONTROLS,
};

pub const DLG_TNEWTEMPLATEFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 93, y: 177, cx: 111, cy: 17 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 93, y: 177, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 151, y: 177, cx: 50, cy: 15 },
    RecompControlSpec { id: 1004, class_name: "SysTabControl32", text: "", style: 0x50010000, ex_style: 0x0, x: 5, y: 5, cx: 283, cy: 168 },
];
pub const DLG_TNEWTEMPLATEFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TNEWTEMPLATEFORM,
    title: "New disassembly database",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 299,
    y: 195,
    cx: 295,
    cy: 199,
    controls: DLG_TNEWTEMPLATEFORM_CONTROLS,
};

pub const DLG_TNOSIGBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "IDA Pro has failed to recognize the compiler used to create this program. This can be because", style: 0x50000000, ex_style: 0x0, x: 11, y: 15, cx: 235, cy: 20 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "1) IDA does not have FLIRT libraries for this compiler. If you have the original object libraries, you may be able to create your own custom FLIRT libraries. Check our web site for further information.", style: 0x50000000, ex_style: 0x0, x: 11, y: 39, cx: 235, cy: 25 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "2) The required FLIRT libraries are available but IDA has not recognized the compiler. If you know which compiler was used to create the program, please use \"File->Load file->FLIRT signature file\" menu item or add a signature file now", style: 0x50000000, ex_style: 0x0, x: 11, y: 84, cx: 235, cy: 35 },
    RecompControlSpec { id: 1004, class_name: "STATIC", text: "www.hex-rays.com/idapro/idaflirt.htm", style: 0x50000000, ex_style: 0x0, x: 10, y: 69, cx: 236, cy: 8 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "O&K", style: 0x50010001, ex_style: 0x0, x: 53, y: 123, cx: 50, cy: 15 },
    RecompControlSpec { id: 1006, class_name: "BUTTON", text: "&Add signature now", style: 0x50010000, ex_style: 0x0, x: 138, y: 123, cx: 76, cy: 15 },
    RecompControlSpec { id: 1007, class_name: "BUTTON", text: "&Don't display this dialog box again", style: 0x50010003, ex_style: 0x0, x: 5, y: 143, cx: 134, cy: 10 },
];
pub const DLG_TNOSIGBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TNOSIGBOX,
    title: "No signature will be applied",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 331,
    y: 254,
    cx: 266,
    cy: 162,
    controls: DLG_TNOSIGBOX_CONTROLS,
};

pub const DLG_TNOTEBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "EDIT", text: "", style: 0x50A10004, ex_style: 0x200, x: 0, y: 0, cx: 245, cy: 193 },
];
pub const DLG_TNOTEBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TNOTEBOX,
    title: "Database notepad",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 157,
    y: 178,
    cx: 245,
    cy: 193,
    controls: DLG_TNOTEBOX_CONTROLS,
};

pub const DLG_TREGISTERSFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "ToolbarWindow32", text: "", style: 0x50000000, ex_style: 0x0, x: 0, y: 0, cx: 89, cy: 20 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 0, y: 20, cx: 89, cy: 129 },
];
pub const DLG_TREGISTERSFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TREGISTERSFORM,
    title: "Debugger",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 492,
    y: 166,
    cx: 95,
    cy: 170,
    controls: DLG_TREGISTERSFORM_CONTROLS,
};

pub const DLG_TSCRIPTBAR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "ToolbarWindow32", text: "ToolBar1", style: 0x50000000, ex_style: 0x0, x: 0, y: 0, cx: 126, cy: 16 },
];
pub const DLG_TSCRIPTBAR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TSCRIPTBAR,
    title: "Recent IDC scripts",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 403,
    y: 138,
    cx: 126,
    cy: 16,
    controls: DLG_TSCRIPTBAR_CONTROLS,
};

pub const DLG_TSEGTRANSBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Unmapped segments", style: 0x50000000, ex_style: 0x0, x: 11, y: 74, cx: 67, cy: 8 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "Segments visible from %s", style: 0x50000000, ex_style: 0x0, x: 112, y: 74, cx: 79, cy: 8 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "Translation for segment:", style: 0x50000000, ex_style: 0x0, x: 11, y: 5, cx: 75, cy: 8 },
    RecompControlSpec { id: 1004, class_name: "LISTBOX", text: "Unmapped segments might still be visible", style: 0x50A10001, ex_style: 0x200, x: 11, y: 84, cx: 75, cy: 94 },
    RecompControlSpec { id: 1005, class_name: "LISTBOX", text: "", style: 0x50A10001, ex_style: 0x200, x: 112, y: 84, cx: 81, cy: 94 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 11, y: 190, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 75, y: 190, cx: 50, cy: 15 },
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 139, y: 190, cx: 50, cy: 15 },
    RecompControlSpec { id: 1009, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 91, y: 108, cx: 17, cy: 15 },
    RecompControlSpec { id: 1010, class_name: "BUTTON", text: "", style: 0x50010000, ex_style: 0x0, x: 91, y: 133, cx: 17, cy: 15 },
    RecompControlSpec { id: 1011, class_name: "SysListView32", text: "", style: 0x50810001, ex_style: 0x200, x: 11, y: 15, cx: 182, cy: 55 },
];
pub const DLG_TSEGTRANSBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TSEGTRANSBOX,
    title: "Segment translation",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 179,
    y: 102,
    cx: 205,
    cy: 216,
    controls: DLG_TSEGTRANSBOX_CONTROLS,
};

pub const DLG_TSTRINGTOOLBAR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "ToolbarWindow32", text: "ToolBar1", style: 0x50000000, ex_style: 0x0, x: 0, y: 0, cx: 133, cy: 111 },
    RecompControlSpec { id: 1002, class_name: "BUTTON", text: "C-style (0 terminated)", style: 0x50000000, ex_style: 0x0, x: 0, y: 1, cx: 40, cy: 12 },
    RecompControlSpec { id: 1003, class_name: "BUTTON", text: "DOS style ($ terminated)", style: 0x50000000, ex_style: 0x0, x: 0, y: 15, cx: 40, cy: 12 },
    RecompControlSpec { id: 1004, class_name: "BUTTON", text: "Pascal style (1 byte length)", style: 0x50000000, ex_style: 0x0, x: 0, y: 28, cx: 40, cy: 12 },
    RecompControlSpec { id: 1005, class_name: "BUTTON", text: "Wide pascal (2 byte length)", style: 0x50000000, ex_style: 0x0, x: 0, y: 42, cx: 40, cy: 12 },
    RecompControlSpec { id: 1006, class_name: "BUTTON", text: "Delphi (4 byte length)", style: 0x50000000, ex_style: 0x0, x: 0, y: 55, cx: 40, cy: 12 },
    RecompControlSpec { id: 1007, class_name: "BUTTON", text: "Unicode", style: 0x50000000, ex_style: 0x0, x: 0, y: 69, cx: 40, cy: 12 },
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "Unicode pascal (2 byte length)", style: 0x50000000, ex_style: 0x0, x: 0, y: 82, cx: 40, cy: 12 },
    RecompControlSpec { id: 1009, class_name: "BUTTON", text: "Unicode wide pascal (4 byte length)", style: 0x50000000, ex_style: 0x0, x: 0, y: 96, cx: 40, cy: 12 },
];
pub const DLG_TSTRINGTOOLBAR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TSTRINGTOOLBAR,
    title: "String toolbar",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 365,
    y: 135,
    cx: 133,
    cy: 111,
    controls: DLG_TSTRINGTOOLBAR_CONTROLS,
};

pub const DLG_TSTRUCFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "ToolbarWindow32", text: "", style: 0x50000000, ex_style: 0x0, x: 0, y: 0, cx: 317, cy: 20 },
];
pub const DLG_TSTRUCFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TSTRUCFORM,
    title: "Structures",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 262,
    y: 180,
    cx: 317,
    cy: 208,
    controls: DLG_TSTRUCFORM_CONTROLS,
};

pub const DLG_TSTRUCTUREOFFSETSFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Register :", style: 0x50000000, ex_style: 0x0, x: 11, y: 5, cx: 30, cy: 8 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "Offset delta :", style: 0x50000000, ex_style: 0x0, x: 80, y: 5, cx: 40, cy: 8 },
    RecompControlSpec { id: 1003, class_name: "COMBOBOX", text: "", style: 0x50210003, ex_style: 0x0, x: 11, y: 17, cx: 43, cy: 13 },
    RecompControlSpec { id: 1004, class_name: "msctls_updown32", text: "", style: 0x50000000, ex_style: 0x0, x: 107, y: 17, cx: 11, cy: 13 },
    RecompControlSpec { id: 1005, class_name: "EDIT", text: "0", style: 0x50810080, ex_style: 0x200, x: 80, y: 17, cx: 27, cy: 13 },
    RecompControlSpec { id: 1006, class_name: "BUTTON", text: "Options", style: 0x50000007, ex_style: 0x0, x: 133, y: 5, cx: 235, cy: 25 },
    RecompControlSpec { id: 1007, class_name: "BUTTON", text: "&Force zero offset field", style: 0x50010003, ex_style: 0x0, x: 283, y: 15, cx: 81, cy: 10 },
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "Hide sub structures without sub unions", style: 0x50010003, ex_style: 0x0, x: 139, y: 15, cx: 139, cy: 10 },
    RecompControlSpec { id: 1009, class_name: "STATIC", text: "PanelStructuresOffsets", style: 0x50020000, ex_style: 0x0, x: 0, y: 34, cx: 369, cy: 255 },
    RecompControlSpec { id: 1010, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 133, y: 34, cx: 2, cy: 255 },
    RecompControlSpec { id: 1011, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 0, y: 34, cx: 133, cy: 255 },
    RecompControlSpec { id: 1012, class_name: "STATIC", text: "Structures and Unions", style: 0x50000000, ex_style: 0x0, x: 1, y: 35, cx: 132, cy: 8 },
    RecompControlSpec { id: 1013, class_name: "SysTreeView32", text: "", style: 0x50810000, ex_style: 0x200, x: 1, y: 43, cx: 132, cy: 246 },
    RecompControlSpec { id: 1014, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 135, y: 34, cx: 233, cy: 255 },
    RecompControlSpec { id: 1015, class_name: "STATIC", text: "Offsets", style: 0x50000000, ex_style: 0x0, x: 136, y: 35, cx: 232, cy: 8 },
    RecompControlSpec { id: 1016, class_name: "SysListView32", text: "", style: 0x50810001, ex_style: 0x200, x: 136, y: 43, cx: 232, cy: 246 },
    RecompControlSpec { id: 1017, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 103, y: 296, cx: 175, cy: 17 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 103, y: 296, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 164, y: 296, cx: 50, cy: 15 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x0, x: 228, y: 296, cx: 50, cy: 15 },
];
pub const DLG_TSTRUCTUREOFFSETSFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TSTRUCTUREOFFSETSFORM,
    title: "Structure offsets",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 224,
    y: 154,
    cx: 371,
    cy: 315,
    controls: DLG_TSTRUCTUREOFFSETSFORM_CONTROLS,
};

pub const DLG_TSTRWINSETUPFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Minimal string length:", style: 0x50000000, ex_style: 0x0, x: 11, y: 158, cx: 65, cy: 8 },
    RecompControlSpec { id: 1002, class_name: "BUTTON", text: "List setup", style: 0x50000007, ex_style: 0x0, x: 5, y: 5, cx: 171, cy: 143 },
    RecompControlSpec { id: 1003, class_name: "BUTTON", text: "Display only defined strings", style: 0x50010003, ex_style: 0x0, x: 16, y: 15, cx: 155, cy: 10 },
    RecompControlSpec { id: 1004, class_name: "BUTTON", text: "Allowed string types", style: 0x50000007, ex_style: 0x0, x: 11, y: 59, cx: 160, cy: 84 },
    RecompControlSpec { id: 1005, class_name: "BUTTON", text: "C (zero terminated)", style: 0x50010003, ex_style: 0x0, x: 16, y: 69, cx: 149, cy: 10 },
    RecompControlSpec { id: 1006, class_name: "BUTTON", text: "Pascal", style: 0x50010003, ex_style: 0x0, x: 16, y: 79, cx: 149, cy: 10 },
    RecompControlSpec { id: 1007, class_name: "BUTTON", text: "Pascal, 2 byte length", style: 0x50010003, ex_style: 0x0, x: 16, y: 89, cx: 149, cy: 10 },
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "Unicode", style: 0x50010003, ex_style: 0x0, x: 16, y: 98, cx: 149, cy: 10 },
    RecompControlSpec { id: 1009, class_name: "BUTTON", text: "Pascal, 4 byte length", style: 0x50010003, ex_style: 0x0, x: 16, y: 108, cx: 149, cy: 10 },
    RecompControlSpec { id: 1010, class_name: "BUTTON", text: "Pascal style Unicode, 2 byte length", style: 0x50010003, ex_style: 0x0, x: 16, y: 118, cx: 149, cy: 10 },
    RecompControlSpec { id: 1011, class_name: "BUTTON", text: "Pascal style Unicode, 4 byte length", style: 0x50010003, ex_style: 0x0, x: 16, y: 128, cx: 149, cy: 10 },
    RecompControlSpec { id: 1012, class_name: "BUTTON", text: "Ignore instructions/data definitions", style: 0x50010003, ex_style: 0x0, x: 16, y: 30, cx: 155, cy: 10 },
    RecompControlSpec { id: 1013, class_name: "BUTTON", text: "Strict ASCII (7-bit) strings", style: 0x50010003, ex_style: 0x0, x: 16, y: 44, cx: 155, cy: 10 },
    RecompControlSpec { id: 1014, class_name: "EDIT", text: "minlen", style: 0x50810080, ex_style: 0x200, x: 80, y: 155, cx: 38, cy: 13 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x0, x: 5, y: 177, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 64, y: 177, cx: 50, cy: 15 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x0, x: 123, y: 177, cx: 50, cy: 15 },
];
pub const DLG_TSTRWINSETUPFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TSTRWINSETUPFORM,
    title: "Setup strings window",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 183,
    y: 248,
    cx: 183,
    cy: 206,
    controls: DLG_TSTRWINSETUPFORM_CONTROLS,
};

pub const DLG_TSUPPORTBOX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x0, x: 5, y: 5, cx: 193, cy: 111 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 12, y: 16, cx: 43, cy: 39 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "IDA - The Interactive Disassembler", style: 0x50000000, ex_style: 0x0, x: 59, y: 15, cx: 134, cy: 8 },
    RecompControlSpec { id: 1004, class_name: "STATIC", text: "www.hex-rays.com", style: 0x50000000, ex_style: 0x0, x: 7, y: 104, cx: 191, cy: 9 },
    RecompControlSpec { id: 1005, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 12, y: 16, cx: 43, cy: 40 },
    RecompControlSpec { id: 1006, class_name: "STATIC", text: "Label1", style: 0x50000000, ex_style: 0x0, x: 11, y: 59, cx: 182, cy: 25 },
    RecompControlSpec { id: 1007, class_name: "STATIC", text: "Label3", style: 0x40000000, ex_style: 0x0, x: 11, y: 89, cx: 182, cy: 15 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "O&K", style: 0x50010001, ex_style: 0x0, x: 138, y: 123, cx: 56, cy: 15 },
    RecompControlSpec { id: 1009, class_name: "BUTTON", text: "&Don't show this message again", style: 0x50010003, ex_style: 0x0, x: 11, y: 126, cx: 118, cy: 10 },
];
pub const DLG_TSUPPORTBOX: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TSUPPORTBOX,
    title: "Support message",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 411,
    y: 261,
    cx: 205,
    cy: 143,
    controls: DLG_TSUPPORTBOX_CONTROLS,
};

pub const DLG_TWAITFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Please wait...", style: 0x50000000, ex_style: 0x0, x: 0, y: 0, cx: 185, cy: 35 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x0, x: 67, y: 39, cx: 50, cy: 15 },
];
pub const DLG_TWAITFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TWAITFORM,
    title: "Please wait...",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 291,
    y: 333,
    cx: 185,
    cy: 62,
    controls: DLG_TWAITFORM_CONTROLS,
};

pub const DLG_TWELCOMEFORM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1001, class_name: "STATIC", text: "Disassemble a new file", style: 0x50000000, ex_style: 0x0, x: 64, y: 10, cx: 71, cy: 8 },
    RecompControlSpec { id: 1002, class_name: "STATIC", text: "Load the old disassembly", style: 0x50000000, ex_style: 0x0, x: 64, y: 59, cx: 79, cy: 8 },
    RecompControlSpec { id: 1003, class_name: "STATIC", text: "Work on your own", style: 0x50000000, ex_style: 0x0, x: 64, y: 34, cx: 58, cy: 8 },
    RecompControlSpec { id: 1004, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 160, y: 5, cx: 43, cy: 39 },
    RecompControlSpec { id: 1005, class_name: "STATIC", text: "", style: 0x50000000, ex_style: 0x0, x: 160, y: 5, cx: 43, cy: 40 },
    RecompControlSpec { id: 1006, class_name: "BUTTON", text: "&New", style: 0x50010000, ex_style: 0x0, x: 5, y: 5, cx: 50, cy: 15 },
    RecompControlSpec { id: 1007, class_name: "BUTTON", text: "&Previous", style: 0x50010001, ex_style: 0x0, x: 5, y: 54, cx: 50, cy: 15 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "&Go", style: 0x50010000, ex_style: 0x0, x: 5, y: 30, cx: 50, cy: 15 },
    RecompControlSpec { id: 1009, class_name: "BUTTON", text: "&Don't display this dialog box again", style: 0x50010003, ex_style: 0x0, x: 5, y: 138, cx: 134, cy: 10 },
    RecompControlSpec { id: 1010, class_name: "LISTBOX", text: "", style: 0x50A10001, ex_style: 0x200, x: 5, y: 74, cx: 198, cy: 60 },
];
pub const DLG_TWELCOMEFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TWELCOMEFORM,
    title: "Welcome to IDA!",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: 0x90C80040,
    ex_style: 0x0,
    x: 170,
    y: 158,
    cx: 210,
    cy: 151,
    controls: DLG_TWELCOMEFORM_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_TABOUTBOX,
    &DLG_TASKTEXT,
    &DLG_TBREAKPOINTFORM,
    &DLG_TCALLBOX,
    &DLG_TCHOOSER,
    &DLG_TCOPYRIGHTFORM,
    &DLG_TDEMOBOX,
    &DLG_TDESKTOPFORM,
    &DLG_TDYNHELPFORM,
    &DLG_TENUMFORM,
    &DLG_TFCOLORS,
    &DLG_TFLOAD,
    &DLG_TFOPTIONS,
    &DLG_TGRZOOM,
    &DLG_THEXFORM,
    &DLG_TIDAWINDOW,
    &DLG_TLICENSEFORM,
    &DLG_TLOADBINBOX,
    &DLG_TMDIFORM,
    &DLG_TMSGFORM,
    &DLG_TMYDIALOG,
    &DLG_TNAVBOX,
    &DLG_TNEWTEMPLATEFORM,
    &DLG_TNOSIGBOX,
    &DLG_TNOTEBOX,
    &DLG_TREGISTERSFORM,
    &DLG_TSCRIPTBAR,
    &DLG_TSEGTRANSBOX,
    &DLG_TSTRINGTOOLBAR,
    &DLG_TSTRUCFORM,
    &DLG_TSTRUCTUREOFFSETSFORM,
    &DLG_TSTRWINSETUPFORM,
    &DLG_TSUPPORTBOX,
    &DLG_TWAITFORM,
    &DLG_TWELCOMEFORM,
];

pub const MENU_TCALLBOX_POPUPMENU1: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40100, flags: 0x0, text: "Close", children: &[] },
];

pub const MENU_TCHOOSER_POPUPMENU1: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40101, flags: 0x0, text: "Insert...", children: &[] },
    RecompMenuItem { id: 40102, flags: 0x0, text: "Delete", children: &[] },
    RecompMenuItem { id: 40103, flags: 0x0, text: "Edit...", children: &[] },
    RecompMenuItem { id: 40104, flags: 0x0, text: "Refresh", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40105, flags: 0x0, text: "Copy", children: &[] },
];

pub const MENU_TCHOOSER_MAINMENU1: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 40101, flags: 0x0, text: "Insert...", children: &[] },
            RecompMenuItem { id: 40102, flags: 0x0, text: "Delete", children: &[] },
            RecompMenuItem { id: 40103, flags: 0x0, text: "Edit...", children: &[] },
            RecompMenuItem { id: 40104, flags: 0x0, text: "Refresh", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40106, flags: 0x0, text: "Close", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x11,
        text: "&Jump",
        children: &[
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Search",
        children: &[
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40107, flags: 0x0, text: "Search...", children: &[] },
            RecompMenuItem { id: 40108, flags: 0x0, text: "Search again", children: &[] },
        ],
    },
];

pub const MENU_TENUMFORM_MAINMENU1: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 40109, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40110, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40111, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40112, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40113, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40114, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40115, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Comments",
                children: &[
                    RecompMenuItem { id: 40116, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40117, flags: 0x0, text: "", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Jump",
        children: &[
            RecompMenuItem { id: 40118, flags: 0x0, text: "", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Searc&h",
        children: &[
            RecompMenuItem { id: 40119, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40120, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40121, flags: 0x0, text: "", children: &[] },
        ],
    },
];

pub const MENU_TENUMFORM_POPUPMENU1: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40110, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40111, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40112, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40113, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40114, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40115, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40116, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40117, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40122, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40123, flags: 0x0, text: "", children: &[] },
];

pub const MENU_TENUMFORM_POPUPMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40124, flags: 0x0, text: "Enumerations toolbar", children: &[] },
];

pub const MENU_THEXFORM_POPUPMENU1: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40109, flags: 0x0, text: "", children: &[] },
];

pub const MENU_TIDAWINDOW_MAINMENU1: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&File",
        children: &[
            RecompMenuItem { id: 40001, flags: 0x0, text: "&New...", children: &[] },
            RecompMenuItem { id: 40002, flags: 0x0, text: "&Open...", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Load file",
                children: &[
                    RecompMenuItem { id: 40003, flags: 0x0, text: "&Reload the input file", children: &[] },
                    RecompMenuItem { id: 40004, flags: 0x0, text: "Additional &binary file...", children: &[] },
                    RecompMenuItem { id: 40125, flags: 0x0, text: "ID&S file...", children: &[] },
                    RecompMenuItem { id: 40126, flags: 0x0, text: "&PDB file...", children: &[] },
                    RecompMenuItem { id: 40127, flags: 0x0, text: "&DBG file...", children: &[] },
                    RecompMenuItem { id: 40128, flags: 0x0, text: "&TDS file...", children: &[] },
                    RecompMenuItem { id: 40129, flags: 0x0, text: "&FLIRT signature file...", children: &[] },
                    RecompMenuItem { id: 40130, flags: 0x0, text: "Parse &C header file...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Produce file",
                children: &[
                    RecompMenuItem { id: 40131, flags: 0x0, text: "Create &MAP file...", children: &[] },
                    RecompMenuItem { id: 40132, flags: 0x0, text: "Create &ASM file...", children: &[] },
                    RecompMenuItem { id: 40133, flags: 0x0, text: "Create &INC file...", children: &[] },
                    RecompMenuItem { id: 40134, flags: 0x0, text: "Create &LST file...", children: &[] },
                    RecompMenuItem { id: 40135, flags: 0x0, text: "Create &EXE file...", children: &[] },
                    RecompMenuItem { id: 40136, flags: 0x0, text: "Create &DIF file...", children: &[] },
                    RecompMenuItem { id: 40137, flags: 0x0, text: "Create &HTML file...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40138, flags: 0x0, text: "D&ump database to IDC file...", children: &[] },
                    RecompMenuItem { id: 40139, flags: 0x0, text: "D&ump typeinfo to IDC file...", children: &[] },
                ],
            },
            RecompMenuItem { id: 40010, flags: 0x0, text: "ID&C file...", children: &[] },
            RecompMenuItem { id: 40011, flags: 0x0, text: "IDC command...", children: &[] },
            RecompMenuItem { id: 40005, flags: 0x0, text: "Save", children: &[] },
            RecompMenuItem { id: 40006, flags: 0x0, text: "Save as...", children: &[] },
            RecompMenuItem { id: 40007, flags: 0x0, text: "Close", children: &[] },
            RecompMenuItem { id: 40008, flags: 0x0, text: "&Abort", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40009, flags: 0x0, text: "E&xit", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 40020, flags: 0x0, text: "&Copy", children: &[] },
            RecompMenuItem { id: 40021, flags: 0x0, text: "Begin selection", children: &[] },
            RecompMenuItem { id: 40022, flags: 0x0, text: "Select identifier", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40023, flags: 0x0, text: "&Code", children: &[] },
            RecompMenuItem { id: 40024, flags: 0x0, text: "&Data", children: &[] },
            RecompMenuItem { id: 40025, flags: 0x0, text: "Struct &var...", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "St&rings",
                children: &[
                    RecompMenuItem { id: 40026, flags: 0x0, text: "&ASCII", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40140, flags: 0x0, text: "C-style (0 terminated)", children: &[] },
                    RecompMenuItem { id: 40141, flags: 0x0, text: "DOS style ($ terminated)", children: &[] },
                    RecompMenuItem { id: 40142, flags: 0x0, text: "Pascal style (1 byte length)", children: &[] },
                    RecompMenuItem { id: 40143, flags: 0x0, text: "Wide pascal (2 byte length)", children: &[] },
                    RecompMenuItem { id: 40144, flags: 0x0, text: "Delphi (4 byte length)", children: &[] },
                    RecompMenuItem { id: 40145, flags: 0x0, text: "Unicode", children: &[] },
                    RecompMenuItem { id: 40146, flags: 0x0, text: "Unicode pascal (2 byte length)", children: &[] },
                    RecompMenuItem { id: 40147, flags: 0x0, text: "Unicode wide pascal (4 byte length)", children: &[] },
                ],
            },
            RecompMenuItem { id: 40027, flags: 0x0, text: "Arra&y...", children: &[] },
            RecompMenuItem { id: 40028, flags: 0x0, text: "&Undefine", children: &[] },
            RecompMenuItem { id: 40029, flags: 0x0, text: "Re&name", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Operand type",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x10,
                        text: "&Offset",
                        children: &[
                            RecompMenuItem { id: 40148, flags: 0x0, text: "Offset (&data segment)", children: &[] },
                            RecompMenuItem { id: 40149, flags: 0x0, text: "Offset (&current segment)", children: &[] },
                            RecompMenuItem { id: 40150, flags: 0x0, text: "Offset by (&any segment)...", children: &[] },
                            RecompMenuItem { id: 40151, flags: 0x0, text: "Offset (&user-defined)...", children: &[] },
                            RecompMenuItem { id: 40152, flags: 0x0, text: "Offset (struc&t)...", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x10,
                        text: "&Number",
                        children: &[
                            RecompMenuItem { id: 40153, flags: 0x0, text: "&Number (default)", children: &[] },
                            RecompMenuItem { id: 40154, flags: 0x0, text: "&Hexadecimal", children: &[] },
                            RecompMenuItem { id: 40155, flags: 0x0, text: "&Decimal", children: &[] },
                            RecompMenuItem { id: 40156, flags: 0x0, text: "Octa&l", children: &[] },
                            RecompMenuItem { id: 40157, flags: 0x0, text: "&Binary", children: &[] },
                            RecompMenuItem { id: 40158, flags: 0x0, text: "&Floating point", children: &[] },
                            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                            RecompMenuItem { id: 40159, flags: 0x0, text: "Toggle leading zeroes", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 40160, flags: 0x0, text: "Cha&racter", children: &[] },
                    RecompMenuItem { id: 40161, flags: 0x0, text: "&Segment", children: &[] },
                    RecompMenuItem { id: 40162, flags: 0x0, text: "Enu&m member...", children: &[] },
                    RecompMenuItem { id: 40163, flags: 0x0, text: "Stac&k variable", children: &[] },
                    RecompMenuItem { id: 40164, flags: 0x0, text: "Change si&gn", children: &[] },
                    RecompMenuItem { id: 40165, flags: 0x0, text: "Bit&wise negate", children: &[] },
                    RecompMenuItem { id: 40166, flags: 0x0, text: "Man&ual...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Co&mments",
                children: &[
                    RecompMenuItem { id: 40031, flags: 0x0, text: "Enter comment...", children: &[] },
                    RecompMenuItem { id: 40167, flags: 0x0, text: "Enter &repeatable comment...", children: &[] },
                    RecompMenuItem { id: 40168, flags: 0x0, text: "Enter &anterior lines...", children: &[] },
                    RecompMenuItem { id: 40169, flags: 0x0, text: "Enter &posterior lines...", children: &[] },
                    RecompMenuItem { id: 40170, flags: 0x0, text: "&Insert predefined comment...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Segments",
                children: &[
                    RecompMenuItem { id: 40171, flags: 0x0, text: "&Create segment...", children: &[] },
                    RecompMenuItem { id: 40172, flags: 0x0, text: "&Edit segment...", children: &[] },
                    RecompMenuItem { id: 40173, flags: 0x0, text: "&Delete segment...", children: &[] },
                    RecompMenuItem { id: 40174, flags: 0x0, text: "&Move current segment", children: &[] },
                    RecompMenuItem { id: 40175, flags: 0x0, text: "&Rebase program...", children: &[] },
                    RecompMenuItem { id: 40176, flags: 0x0, text: "Change segment &translation...", children: &[] },
                    RecompMenuItem { id: 40177, flags: 0x0, text: "Change segment register value...", children: &[] },
                    RecompMenuItem { id: 40178, flags: 0x0, text: "Set default segment register value...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "S&tructs",
                children: &[
                    RecompMenuItem { id: 40025, flags: 0x0, text: "Struct &var...", children: &[] },
                    RecompMenuItem { id: 40179, flags: 0x0, text: "&Force zero offset field", children: &[] },
                    RecompMenuItem { id: 40180, flags: 0x0, text: "Se&lect union member...", children: &[] },
                    RecompMenuItem { id: 40181, flags: 0x0, text: "Create struct from data...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Functions",
                children: &[
                    RecompMenuItem { id: 40030, flags: 0x0, text: "&Create function...", children: &[] },
                    RecompMenuItem { id: 40182, flags: 0x0, text: "&Edit function...", children: &[] },
                    RecompMenuItem { id: 40183, flags: 0x0, text: "Append function &tail...", children: &[] },
                    RecompMenuItem { id: 40184, flags: 0x0, text: "Re&move function tail...", children: &[] },
                    RecompMenuItem { id: 40185, flags: 0x0, text: "&Delete function", children: &[] },
                    RecompMenuItem { id: 40186, flags: 0x0, text: "&Set function end", children: &[] },
                    RecompMenuItem { id: 40187, flags: 0x0, text: "Stac&k variables...", children: &[] },
                    RecompMenuItem { id: 40188, flags: 0x0, text: "Change stack &pointer...", children: &[] },
                    RecompMenuItem { id: 40189, flags: 0x0, text: "&Rename register...", children: &[] },
                    RecompMenuItem { id: 40190, flags: 0x0, text: "Set function t&ype...", children: &[] },
                    RecompMenuItem { id: 40191, flags: 0x0, text: "Flow chart", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Patch program",
                children: &[
                    RecompMenuItem { id: 40192, flags: 0x0, text: "Change &byte...", children: &[] },
                    RecompMenuItem { id: 40193, flags: 0x0, text: "Change &word...", children: &[] },
                    RecompMenuItem { id: 40194, flags: 0x0, text: "&Assemble...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Ot&her",
                children: &[
                    RecompMenuItem { id: 40195, flags: 0x0, text: "Create &alignment directive...", children: &[] },
                    RecompMenuItem { id: 40196, flags: 0x0, text: "&Manual instruction...", children: &[] },
                    RecompMenuItem { id: 40197, flags: 0x0, text: "&Color instruction...", children: &[] },
                    RecompMenuItem { id: 40198, flags: 0x0, text: "Toggle &border", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Jump",
        children: &[
            RecompMenuItem { id: 40040, flags: 0x0, text: "Jump to operand", children: &[] },
            RecompMenuItem { id: 40041, flags: 0x0, text: "Jump in a new window", children: &[] },
            RecompMenuItem { id: 40042, flags: 0x0, text: "Jump to previous position", children: &[] },
            RecompMenuItem { id: 40043, flags: 0x0, text: "Jump to next position", children: &[] },
            RecompMenuItem { id: 40044, flags: 0x0, text: "Empty navigation stack", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40045, flags: 0x0, text: "Jump to &address...", children: &[] },
            RecompMenuItem { id: 40046, flags: 0x0, text: "Jump by &name...", children: &[] },
            RecompMenuItem { id: 40047, flags: 0x0, text: "Jump to &function...", children: &[] },
            RecompMenuItem { id: 40048, flags: 0x0, text: "Jump to &segment...", children: &[] },
            RecompMenuItem { id: 40199, flags: 0x0, text: "Jump to se&gment register...", children: &[] },
            RecompMenuItem { id: 40200, flags: 0x0, text: "Jump to &problem...", children: &[] },
            RecompMenuItem { id: 40049, flags: 0x0, text: "Jump to &cross reference...", children: &[] },
            RecompMenuItem { id: 40050, flags: 0x0, text: "Jump to &xref to operand...", children: &[] },
            RecompMenuItem { id: 40051, flags: 0x0, text: "Jump to &entry point...", children: &[] },
            RecompMenuItem { id: 40201, flags: 0x0, text: "Jump to file &offset...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40052, flags: 0x0, text: "Mark position...", children: &[] },
            RecompMenuItem { id: 40053, flags: 0x0, text: "Jump to &marked position...", children: &[] },
            RecompMenuItem { id: 40202, flags: 0x0, text: "Clear mark...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Searc&h",
        children: &[
            RecompMenuItem { id: 40203, flags: 0x0, text: "next &code", children: &[] },
            RecompMenuItem { id: 40204, flags: 0x0, text: "next &data", children: &[] },
            RecompMenuItem { id: 40205, flags: 0x0, text: "next &explored", children: &[] },
            RecompMenuItem { id: 40206, flags: 0x0, text: "next &unexplored", children: &[] },
            RecompMenuItem { id: 40064, flags: 0x0, text: "&immediate value...", children: &[] },
            RecompMenuItem { id: 40207, flags: 0x0, text: "next &immediate value", children: &[] },
            RecompMenuItem { id: 40060, flags: 0x0, text: "text...", children: &[] },
            RecompMenuItem { id: 40061, flags: 0x0, text: "next text", children: &[] },
            RecompMenuItem { id: 40062, flags: 0x0, text: "&sequence of bytes...", children: &[] },
            RecompMenuItem { id: 40063, flags: 0x0, text: "next &sequence of bytes", children: &[] },
            RecompMenuItem { id: 40208, flags: 0x0, text: "not &function", children: &[] },
            RecompMenuItem { id: 40209, flags: 0x0, text: "next &void", children: &[] },
            RecompMenuItem { id: 40210, flags: 0x0, text: "&error operand", children: &[] },
            RecompMenuItem { id: 40211, flags: 0x0, text: "all void operands", children: &[] },
            RecompMenuItem { id: 40212, flags: 0x0, text: "all error operands", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40213, flags: 0x0, text: "Search direction", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Open subviews",
                children: &[
                    RecompMenuItem { id: 40214, flags: 0x0, text: "&Disassembly", children: &[] },
                    RecompMenuItem { id: 40215, flags: 0x0, text: "&Hex dump", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40216, flags: 0x0, text: "&Exports", children: &[] },
                    RecompMenuItem { id: 40217, flags: 0x0, text: "&Imports", children: &[] },
                    RecompMenuItem { id: 40218, flags: 0x0, text: "&Names", children: &[] },
                    RecompMenuItem { id: 40219, flags: 0x0, text: "&Functions", children: &[] },
                    RecompMenuItem { id: 40220, flags: 0x0, text: "Str&ings", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40221, flags: 0x0, text: "&Segments", children: &[] },
                    RecompMenuItem { id: 40222, flags: 0x0, text: "Segment &registers", children: &[] },
                    RecompMenuItem { id: 40223, flags: 0x0, text: "Se&lectors", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40224, flags: 0x0, text: "Si&gnatures", children: &[] },
                    RecompMenuItem { id: 40225, flags: 0x0, text: "T&ype libraries", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40226, flags: 0x0, text: "Struc&tures", children: &[] },
                    RecompMenuItem { id: 40227, flags: 0x0, text: "Enu&merations", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40228, flags: 0x0, text: "Cr&oss references", children: &[] },
                    RecompMenuItem { id: 40229, flags: 0x0, text: "Function calls", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40230, flags: 0x0, text: "Note&pad", children: &[] },
                    RecompMenuItem { id: 40231, flags: 0x0, text: "&Problems", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Graphs",
                children: &[
                    RecompMenuItem { id: 40191, flags: 0x0, text: "Flow chart", children: &[] },
                    RecompMenuItem { id: 40232, flags: 0x8, text: "Print flow chart labels", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40233, flags: 0x0, text: "Function calls", children: &[] },
                    RecompMenuItem { id: 40234, flags: 0x0, text: "Xrefs to", children: &[] },
                    RecompMenuItem { id: 40235, flags: 0x0, text: "Xrefs from", children: &[] },
                    RecompMenuItem { id: 40236, flags: 0x0, text: "User xrefs chart...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Toolbars",
                children: &[
                    RecompMenuItem { id: 40237, flags: 0x0, text: "Main", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40238, flags: 0x0, text: "Files", children: &[] },
                    RecompMenuItem { id: 40239, flags: 0x0, text: "Windows", children: &[] },
                    RecompMenuItem { id: 40240, flags: 0x0, text: "Utilities", children: &[] },
                    RecompMenuItem { id: 40241, flags: 0x0, text: "Analysis", children: &[] },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x10,
                        text: "Navigation",
                        children: &[
                            RecompMenuItem { id: 40242, flags: 0x0, text: "Jumps", children: &[] },
                            RecompMenuItem { id: 40243, flags: 0x0, text: "Search", children: &[] },
                            RecompMenuItem { id: 40244, flags: 0x0, text: "Hide/Unhide", children: &[] },
                            RecompMenuItem { id: 40245, flags: 0x0, text: "Navigation", children: &[] },
                            RecompMenuItem { id: 40246, flags: 0x0, text: "Graph overview", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x10,
                        text: "Views",
                        children: &[
                            RecompMenuItem { id: 40247, flags: 0x0, text: "Views", children: &[] },
                            RecompMenuItem { id: 40248, flags: 0x0, text: "Lists", children: &[] },
                            RecompMenuItem { id: 40249, flags: 0x0, text: "Segments", children: &[] },
                            RecompMenuItem { id: 40250, flags: 0x0, text: "Signatures/Types", children: &[] },
                            RecompMenuItem { id: 40251, flags: 0x0, text: "Structures/Enumerations", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 40252, flags: 0x0, text: "Functions", children: &[] },
                    RecompMenuItem { id: 40253, flags: 0x0, text: "Structures", children: &[] },
                    RecompMenuItem { id: 40254, flags: 0x0, text: "Enumerations", children: &[] },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x10,
                        text: "Disassembly",
                        children: &[
                            RecompMenuItem { id: 40255, flags: 0x0, text: "Edition", children: &[] },
                            RecompMenuItem { id: 40256, flags: 0x0, text: "Strings", children: &[] },
                            RecompMenuItem { id: 40257, flags: 0x0, text: "Operands", children: &[] },
                            RecompMenuItem { id: 40258, flags: 0x0, text: "Cross references", children: &[] },
                            RecompMenuItem { id: 40259, flags: 0x0, text: "Comments", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x10,
                        text: "Debugger",
                        children: &[
                            RecompMenuItem { id: 40260, flags: 0x0, text: "Commands", children: &[] },
                            RecompMenuItem { id: 40261, flags: 0x0, text: "Breakpoints", children: &[] },
                            RecompMenuItem { id: 40262, flags: 0x0, text: "Watches", children: &[] },
                            RecompMenuItem { id: 40263, flags: 0x0, text: "Tracing", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 40264, flags: 0x0, text: "Graphs", children: &[] },
                    RecompMenuItem { id: 40265, flags: 0x0, text: "Graph view", children: &[] },
                    RecompMenuItem { id: 40266, flags: 0x0, text: "IDC scripts", children: &[] },
                    RecompMenuItem { id: 40267, flags: 0x0, text: "Desktops", children: &[] },
                ],
            },
            RecompMenuItem { id: 40070, flags: 0x0, text: "&Calculator...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40268, flags: 0x0, text: "Print segment registers", children: &[] },
            RecompMenuItem { id: 40269, flags: 0x0, text: "Print internal &flags", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40270, flags: 0x0, text: "&Hide", children: &[] },
            RecompMenuItem { id: 40271, flags: 0x0, text: "Unh&ide", children: &[] },
            RecompMenuItem { id: 40272, flags: 0x0, text: "Hide all", children: &[] },
            RecompMenuItem { id: 40273, flags: 0x0, text: "Unhide all", children: &[] },
            RecompMenuItem { id: 40274, flags: 0x0, text: "Delete hidden area", children: &[] },
            RecompMenuItem { id: 40275, flags: 0x0, text: "Setup hidden items", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Debugger",
        children: &[
            RecompMenuItem { id: 40080, flags: 0x0, text: "Debugger window", children: &[] },
            RecompMenuItem { id: 40276, flags: 0x0, text: "Thread list", children: &[] },
            RecompMenuItem { id: 40277, flags: 0x0, text: "Module list", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40081, flags: 0x0, text: "Start process", children: &[] },
            RecompMenuItem { id: 40278, flags: 0x0, text: "Attach to process...", children: &[] },
            RecompMenuItem { id: 40279, flags: 0x0, text: "Process options...", children: &[] },
            RecompMenuItem { id: 40082, flags: 0x0, text: "Pause process", children: &[] },
            RecompMenuItem { id: 40083, flags: 0x0, text: "Terminate process", children: &[] },
            RecompMenuItem { id: 40280, flags: 0x0, text: "Detach from process", children: &[] },
            RecompMenuItem { id: 40281, flags: 0x0, text: "Take memory snapshot", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40084, flags: 0x0, text: "Step into", children: &[] },
            RecompMenuItem { id: 40085, flags: 0x0, text: "Step over", children: &[] },
            RecompMenuItem { id: 40086, flags: 0x0, text: "Run until return", children: &[] },
            RecompMenuItem { id: 40087, flags: 0x0, text: "Run to cursor", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Breakpoints",
                children: &[
                    RecompMenuItem { id: 40282, flags: 0x0, text: "Breakpoint list", children: &[] },
                    RecompMenuItem { id: 40283, flags: 0x0, text: "Add breakpoint", children: &[] },
                    RecompMenuItem { id: 40284, flags: 0x0, text: "Delete breakpoint", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Watches",
                children: &[
                    RecompMenuItem { id: 40285, flags: 0x0, text: "Watch list", children: &[] },
                    RecompMenuItem { id: 40286, flags: 0x0, text: "Add watch", children: &[] },
                    RecompMenuItem { id: 40089, flags: 0x0, text: "Delete watch", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Tracing",
                children: &[
                    RecompMenuItem { id: 40287, flags: 0x0, text: "Trace window", children: &[] },
                    RecompMenuItem { id: 40288, flags: 0x0, text: "Clear trace", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40289, flags: 0x0, text: "Instruction tracing", children: &[] },
                    RecompMenuItem { id: 40290, flags: 0x0, text: "Function tracing", children: &[] },
                    RecompMenuItem { id: 40291, flags: 0x0, text: "Add write trace", children: &[] },
                    RecompMenuItem { id: 40292, flags: 0x0, text: "Add read/write trace", children: &[] },
                    RecompMenuItem { id: 40293, flags: 0x0, text: "Add execution trace", children: &[] },
                    RecompMenuItem { id: 40294, flags: 0x0, text: "Stack trace", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
                    RecompMenuItem { id: 40295, flags: 0x0, text: "Tracing options...", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40296, flags: 0x0, text: "Debugger options...", children: &[] },
            RecompMenuItem { id: 40297, flags: 0x0, text: "Switch debugger...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Debugger",
        children: &[
            RecompMenuItem { id: 40297, flags: 0x0, text: "Switch debugger...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Debugger",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Run",
                children: &[
                    RecompMenuItem { id: 40298, flags: 0x0, text: "", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Attach",
                children: &[
                    RecompMenuItem { id: 40298, flags: 0x0, text: "", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Options",
        children: &[
            RecompMenuItem { id: 40090, flags: 0x0, text: "&General...", children: &[] },
            RecompMenuItem { id: 40091, flags: 0x0, text: "&Colors...", children: &[] },
            RecompMenuItem { id: 40092, flags: 0x0, text: "Font...", children: &[] },
            RecompMenuItem { id: 40299, flags: 0x0, text: "Assembler d&irectives...", children: &[] },
            RecompMenuItem { id: 40300, flags: 0x0, text: "&Name representation...", children: &[] },
            RecompMenuItem { id: 40301, flags: 0x0, text: "De&mangled names...", children: &[] },
            RecompMenuItem { id: 40302, flags: 0x0, text: "Compi&ler...", children: &[] },
            RecompMenuItem { id: 40303, flags: 0x0, text: "ASCII string &style...", children: &[] },
            RecompMenuItem { id: 40304, flags: 0x0, text: "Setup &data types...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Windows",
        children: &[
            RecompMenuItem { id: 40305, flags: 0x0, text: "&Keep auxillary windows on top", children: &[] },
            RecompMenuItem { id: 40306, flags: 0x0, text: "&Load desktop...", children: &[] },
            RecompMenuItem { id: 40307, flags: 0x0, text: "&Save desktop...", children: &[] },
            RecompMenuItem { id: 40308, flags: 0x0, text: "&Delete desktop...", children: &[] },
            RecompMenuItem { id: 40309, flags: 0x0, text: "&Reset desktop", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40310, flags: 0x0, text: "Cascade windows", children: &[] },
            RecompMenuItem { id: 40311, flags: 0x0, text: "Tile windows horizontally", children: &[] },
            RecompMenuItem { id: 40312, flags: 0x0, text: "Tile windows vertically", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40313, flags: 0x0, text: "Minimize all windows", children: &[] },
            RecompMenuItem { id: 40314, flags: 0x0, text: "Arrange icons", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40315, flags: 0x0, text: "Reset hidden messages...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Help",
        children: &[
            RecompMenuItem { id: 40316, flags: 0x0, text: "Help Index", children: &[] },
            RecompMenuItem { id: 40317, flags: 0x0, text: "&External help", children: &[] },
            RecompMenuItem { id: 40318, flags: 0x0, text: "&Keyboard layout", children: &[] },
            RecompMenuItem { id: 40095, flags: 0x0, text: "About program...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40319, flags: 0x0, text: "How to buy IDA", children: &[] },
            RecompMenuItem { id: 40320, flags: 0x0, text: "IDA Pro home page", children: &[] },
            RecompMenuItem { id: 40321, flags: 0x0, text: "IDA Pro support BBS", children: &[] },
            RecompMenuItem { id: 40322, flags: 0x0, text: "Check for free update", children: &[] },
            RecompMenuItem { id: 40323, flags: 0x0, text: "Request free update", children: &[] },
        ],
    },
];

pub const MENU_TIDAWINDOW_PAGEMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40324, flags: 0x0, text: "Next window", children: &[] },
    RecompMenuItem { id: 40325, flags: 0x0, text: "Previous window", children: &[] },
    RecompMenuItem { id: 40100, flags: 0x0, text: "Close window", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40326, flags: 0x0, text: "Desktop window", children: &[] },
    RecompMenuItem { id: 40327, flags: 0x0, text: "Desktop window on top", children: &[] },
];

pub const MENU_TIDAWINDOW_CTXMENU: &[RecompMenuItem] = &[
];

pub const MENU_TIDAWINDOW_STATUSBARMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40328, flags: 0x0, text: "Analysis indicator", children: &[] },
    RecompMenuItem { id: 40329, flags: 0x0, text: "Reanalyze program", children: &[] },
];

pub const MENU_TIDAWINDOW_MESSAGESMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40330, flags: 0x0, text: "Clear", children: &[] },
    RecompMenuItem { id: 40331, flags: 0x0, text: "Copy", children: &[] },
];

pub const MENU_TIDAWINDOW_TOOLBARMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40237, flags: 0x0, text: "Main", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40238, flags: 0x0, text: "Files", children: &[] },
    RecompMenuItem { id: 40239, flags: 0x0, text: "Windows", children: &[] },
    RecompMenuItem { id: 40240, flags: 0x0, text: "Utilities", children: &[] },
    RecompMenuItem { id: 40241, flags: 0x0, text: "Analysis", children: &[] },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Navigation",
        children: &[
            RecompMenuItem { id: 40242, flags: 0x0, text: "Jumps", children: &[] },
            RecompMenuItem { id: 40243, flags: 0x0, text: "Search", children: &[] },
            RecompMenuItem { id: 40244, flags: 0x0, text: "Hide/Unhide", children: &[] },
            RecompMenuItem { id: 40245, flags: 0x0, text: "Navigation", children: &[] },
            RecompMenuItem { id: 40246, flags: 0x0, text: "Graph overview", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Views",
        children: &[
            RecompMenuItem { id: 40247, flags: 0x0, text: "Views", children: &[] },
            RecompMenuItem { id: 40248, flags: 0x0, text: "Lists", children: &[] },
            RecompMenuItem { id: 40249, flags: 0x0, text: "Segments", children: &[] },
            RecompMenuItem { id: 40250, flags: 0x0, text: "Signatures/Types", children: &[] },
            RecompMenuItem { id: 40251, flags: 0x0, text: "Structures/Enumerations", children: &[] },
        ],
    },
    RecompMenuItem { id: 40252, flags: 0x0, text: "Functions", children: &[] },
    RecompMenuItem { id: 40253, flags: 0x0, text: "Structures", children: &[] },
    RecompMenuItem { id: 40254, flags: 0x0, text: "Enumerations", children: &[] },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Disassembly",
        children: &[
            RecompMenuItem { id: 40255, flags: 0x0, text: "Edition", children: &[] },
            RecompMenuItem { id: 40256, flags: 0x0, text: "Strings", children: &[] },
            RecompMenuItem { id: 40257, flags: 0x0, text: "Operands", children: &[] },
            RecompMenuItem { id: 40258, flags: 0x0, text: "Cross references", children: &[] },
            RecompMenuItem { id: 40259, flags: 0x0, text: "Comments", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Debugger",
        children: &[
            RecompMenuItem { id: 40260, flags: 0x0, text: "Commands", children: &[] },
            RecompMenuItem { id: 40261, flags: 0x0, text: "Breakpoints", children: &[] },
            RecompMenuItem { id: 40262, flags: 0x0, text: "Watches", children: &[] },
            RecompMenuItem { id: 40263, flags: 0x0, text: "Tracing", children: &[] },
        ],
    },
    RecompMenuItem { id: 40264, flags: 0x0, text: "Graphs", children: &[] },
    RecompMenuItem { id: 40265, flags: 0x0, text: "Graph view", children: &[] },
    RecompMenuItem { id: 40266, flags: 0x0, text: "IDC scripts", children: &[] },
    RecompMenuItem { id: 40267, flags: 0x0, text: "Desktops", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40332, flags: 0x0, text: "Command line", children: &[] },
];

pub const MENU_TIDAWINDOW_NAVIGATION_STACK_PREVMENU: &[RecompMenuItem] = &[
];

pub const MENU_TIDAWINDOW_NAVIGATION_STACK_NEXTMENU: &[RecompMenuItem] = &[
];

pub const MENU_TIDAWINDOW_COMMANDLINEMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40333, flags: 0x0, text: "E&xecute", children: &[] },
];

pub const MENU_TNAVBOX_POPUPMENU1: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40334, flags: 0x0, text: "Legend visible", children: &[] },
    RecompMenuItem { id: 40335, flags: 0x0, text: "Additional display visible", children: &[] },
];

pub const MENU_TREGISTERSFORM_POPUPMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40336, flags: 0x0, text: "Debugger toolbar", children: &[] },
    RecompMenuItem { id: 40337, flags: 0x0, text: "Breakpoints toolbar", children: &[] },
    RecompMenuItem { id: 40338, flags: 0x0, text: "Watchs toolbar", children: &[] },
    RecompMenuItem { id: 40339, flags: 0x0, text: "Tracing toolbar", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40340, flags: 0x0, text: "Threads list", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
];

pub const MENU_TREGISTERSFORM_POPUPMENUREGISTERS: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40341, flags: 0x0, text: "Jump", children: &[] },
    RecompMenuItem { id: 40342, flags: 0x0, text: "Jump in a new window", children: &[] },
    RecompMenuItem { id: 40343, flags: 0x0, text: "Open register window", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40344, flags: 0x0, text: "Modify value...", children: &[] },
    RecompMenuItem { id: 40345, flags: 0x0, text: "Zero value", children: &[] },
    RecompMenuItem { id: 40346, flags: 0x0, text: "Toggle value", children: &[] },
    RecompMenuItem { id: 40347, flags: 0x0, text: "Increment value", children: &[] },
    RecompMenuItem { id: 40348, flags: 0x0, text: "Decrement value", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40349, flags: 0x0, text: "Copy", children: &[] },
];

pub const MENU_TSCRIPTBAR_POPUPMENU1: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40350, flags: 0x0, text: "&Delete", children: &[] },
];

pub const MENU_TSTRUCFORM_MAINMENU1: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 40109, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40351, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40352, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40353, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40354, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40355, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40356, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40357, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40358, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40359, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40360, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40361, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40362, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Field type",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: 0x10,
                        text: "&Offset",
                        children: &[
                            RecompMenuItem { id: 40363, flags: 0x0, text: "", children: &[] },
                            RecompMenuItem { id: 40364, flags: 0x0, text: "", children: &[] },
                            RecompMenuItem { id: 40365, flags: 0x0, text: "", children: &[] },
                            RecompMenuItem { id: 40366, flags: 0x0, text: "", children: &[] },
                        ],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x10,
                        text: "&Number",
                        children: &[
                            RecompMenuItem { id: 40367, flags: 0x0, text: "", children: &[] },
                            RecompMenuItem { id: 40368, flags: 0x0, text: "", children: &[] },
                            RecompMenuItem { id: 40369, flags: 0x0, text: "", children: &[] },
                            RecompMenuItem { id: 40370, flags: 0x0, text: "", children: &[] },
                            RecompMenuItem { id: 40371, flags: 0x0, text: "", children: &[] },
                        ],
                    },
                    RecompMenuItem { id: 40372, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40373, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40374, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40375, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40376, flags: 0x0, text: "", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "Comments",
                children: &[
                    RecompMenuItem { id: 40116, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40117, flags: 0x0, text: "", children: &[] },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Jump",
        children: &[
            RecompMenuItem { id: 40118, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40377, flags: 0x0, text: "", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "Searc&h",
        children: &[
            RecompMenuItem { id: 40119, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40120, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
            RecompMenuItem { id: 40121, flags: 0x0, text: "", children: &[] },
        ],
    },
];

pub const MENU_TSTRUCFORM_POPUPMENU1: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40352, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40354, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40360, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40361, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40362, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem { id: 40116, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 40117, flags: 0x0, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: 0x800, text: "", children: &[] },
    RecompMenuItem {
        id: 0,
        flags: 0x10,
        text: "&Field type",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Offset",
                children: &[
                    RecompMenuItem { id: 40363, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40364, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40365, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40366, flags: 0x0, text: "", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x10,
                text: "&Number",
                children: &[
                    RecompMenuItem { id: 40367, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40368, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40369, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40370, flags: 0x0, text: "", children: &[] },
                    RecompMenuItem { id: 40371, flags: 0x0, text: "", children: &[] },
                ],
            },
            RecompMenuItem { id: 40372, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40373, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40374, flags: 0x0, text: "", children: &[] },
            RecompMenuItem { id: 40375, flags: 0x0, text: "", children: &[] },
        ],
    },
];

pub const MENU_TSTRUCFORM_POPUPMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 40378, flags: 0x0, text: "Structures toolbar", children: &[] },
];

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("TCALLBOX.PopupMenu1", MENU_TCALLBOX_POPUPMENU1),
    ("TCHOOSER.PopupMenu1", MENU_TCHOOSER_POPUPMENU1),
    ("TCHOOSER.MainMenu1", MENU_TCHOOSER_MAINMENU1),
    ("TENUMFORM.MainMenu1", MENU_TENUMFORM_MAINMENU1),
    ("TENUMFORM.PopupMenu1", MENU_TENUMFORM_POPUPMENU1),
    ("TENUMFORM.PopupMenu", MENU_TENUMFORM_POPUPMENU),
    ("THEXFORM.PopupMenu1", MENU_THEXFORM_POPUPMENU1),
    ("TIDAWINDOW.MainMenu1", MENU_TIDAWINDOW_MAINMENU1),
    ("TIDAWINDOW.pagemenu", MENU_TIDAWINDOW_PAGEMENU),
    ("TIDAWINDOW.ctxmenu", MENU_TIDAWINDOW_CTXMENU),
    ("TIDAWINDOW.StatusbarMenu", MENU_TIDAWINDOW_STATUSBARMENU),
    ("TIDAWINDOW.MessagesMenu", MENU_TIDAWINDOW_MESSAGESMENU),
    ("TIDAWINDOW.ToolbarMenu", MENU_TIDAWINDOW_TOOLBARMENU),
    ("TIDAWINDOW.navigation_stack_prevMenu", MENU_TIDAWINDOW_NAVIGATION_STACK_PREVMENU),
    ("TIDAWINDOW.navigation_stack_nextMenu", MENU_TIDAWINDOW_NAVIGATION_STACK_NEXTMENU),
    ("TIDAWINDOW.CommandLineMenu", MENU_TIDAWINDOW_COMMANDLINEMENU),
    ("TNAVBOX.PopupMenu1", MENU_TNAVBOX_POPUPMENU1),
    ("TREGISTERSFORM.PopupMenu", MENU_TREGISTERSFORM_POPUPMENU),
    ("TREGISTERSFORM.PopupMenuRegisters", MENU_TREGISTERSFORM_POPUPMENUREGISTERS),
    ("TSCRIPTBAR.PopupMenu1", MENU_TSCRIPTBAR_POPUPMENU1),
    ("TSTRUCFORM.MainMenu1", MENU_TSTRUCFORM_MAINMENU1),
    ("TSTRUCFORM.PopupMenu1", MENU_TSTRUCFORM_POPUPMENU1),
    ("TSTRUCFORM.PopupMenu", MENU_TSTRUCFORM_POPUPMENU),
];

/// Authentic IDA Free 5.0 keyboard accelerators from `TIDAWINDOW` `TActionList` and `cfg/idagui.cfg`.
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x58, cmd: IDM_EXIT as u16 }, // Alt+X: Quit
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x57, cmd: IDM_SAVE as u16 }, // Ctrl+W: SaveBase
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x43, cmd: IDM_EDIT_COPY1 as u16 }, // Ctrl+C: EditCopy
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x4C, cmd: IDM_ANCHOR as u16 }, // Alt+L: Begin selection
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: 0x71, cmd: IDM_EXECUTE_LINE as u16 }, // Shift+F2: ExecuteLine
    RecompAccel { virt: FVIRTKEY, key: 0x47, cmd: IDM_JUMPASK as u16 }, // G: JumpAsk
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x4C, cmd: IDM_JUMPNAME as u16 }, // Ctrl+L: JumpName
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x53, cmd: IDM_JUMPSEG as u16 }, // Ctrl+S: JumpSegment
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x50, cmd: IDM_JUMP_FUNC as u16 }, // Ctrl+P: JumpFunction
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x45, cmd: IDM_JUMP_ENTRY as u16 }, // Ctrl+E: JumpEntryPoint
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x58, cmd: IDM_JUMP_XREF as u16 }, // Ctrl+X: JumpXref
    RecompAccel { virt: FVIRTKEY, key: 0x58, cmd: IDM_XREF_NAME as u16 }, // X: JumpOpXref
    RecompAccel { virt: FVIRTKEY, key: 0x0D, cmd: IDM_JUMP as u16 }, // Enter: JumpEnter
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x0D, cmd: IDM_JUMP_NEW as u16 }, // Alt+Enter: JumpEnterNew
    RecompAccel { virt: FVIRTKEY, key: 0x1B, cmd: IDM_RET as u16 }, // Esc: Return
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0D, cmd: IDM_UNDO_RET as u16 }, // Ctrl+Enter: UndoReturn
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x4D, cmd: IDM_MARKPOS as u16 }, // Alt+M: MarkPosition
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x4D, cmd: IDM_JUMPPOS as u16 }, // Ctrl+M: JumpPosition
    RecompAccel { virt: FVIRTKEY, key: 0x43, cmd: IDM_DOCODE as u16 }, // C: MakeCode
    RecompAccel { virt: FVIRTKEY, key: 0x44, cmd: IDM_DODATA as u16 }, // D: MakeData
    RecompAccel { virt: FVIRTKEY, key: 0x41, cmd: IDM_DOASCII as u16 }, // A: MakeStrlit
    RecompAccel { virt: FVIRTKEY, key: 0x55, cmd: IDM_DOUNK as u16 }, // U: MakeUnknown
    RecompAccel { virt: FVIRTKEY, key: 0x4E, cmd: IDM_DONAME as u16 }, // N: MakeName
    RecompAccel { virt: FVIRTKEY, key: 0x50, cmd: IDM_DOFUNC as u16 }, // P: MakeFunction
    RecompAccel { virt: FVIRTKEY, key: 0x20, cmd: IDM_VIEW_GRAPH as u16 }, // Space: Toggle Graph/Text View
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x54, cmd: IDM_FIND as u16 }, // Alt+T: SearchText
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x54, cmd: IDM_SEARCH_AGAIN as u16 }, // Ctrl+T: SearchAgain
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x42, cmd: IDM_ASK_BIN_TEXT as u16 }, // Alt+B: SearchBinary
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x42, cmd: IDM_BTEXT as u16 }, // Ctrl+B: SearchBinaryAgain
    RecompAccel { virt: FVIRTKEY, key: 0x71, cmd: IDM_TOGGLE_BPT as u16 }, // F2: ToggleBreakpoint
    RecompAccel { virt: FVIRTKEY, key: 0x76, cmd: IDM_THREAD_STEP_INTO as u16 }, // F7: StepInto
    RecompAccel { virt: FVIRTKEY, key: 0x77, cmd: IDM_THREAD_STEP_OVER as u16 }, // F8: StepOver
    RecompAccel { virt: FVIRTKEY, key: 0x78, cmd: IDM_PROCESS_START as u16 }, // F9: StartProcess
    RecompAccel { virt: FVIRTKEY, key: 0x2E, cmd: IDM_DEL_WATCH as u16 }, // Delete: DelWatch
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: 0x7B, cmd: IDM_OPEN_STRINGS as u16 }, // Shift+F12: OpenStrings
];

/// Active subview tab in the IDA Free 5.0 main MDI workspace.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IdaViewTab {
    Disassembly = 0,
    HexView = 1,
    Structures = 2,
    Enums = 3,
    Imports = 4,
    Exports = 5,
    Functions = 6,
    Strings = 7,
}

impl IdaViewTab {
    pub const ALL: [Self; 8] = [
        Self::Disassembly,
        Self::HexView,
        Self::Structures,
        Self::Enums,
        Self::Imports,
        Self::Exports,
        Self::Functions,
        Self::Strings,
    ];

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::Disassembly),
            1 => Some(Self::HexView),
            2 => Some(Self::Structures),
            3 => Some(Self::Enums),
            4 => Some(Self::Imports),
            5 => Some(Self::Exports),
            6 => Some(Self::Functions),
            7 => Some(Self::Strings),
            _ => None,
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::Disassembly => "IDA View-A",
            Self::HexView => "Hex View-A",
            Self::Structures => "Structures",
            Self::Enums => "Enums",
            Self::Imports => "Imports",
            Self::Exports => "Exports",
            Self::Functions => "Functions",
            Self::Strings => "Strings",
        }
    }
}

/// Debugger execution state driven by `TIDAWINDOW` Debugger menu actions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DebuggerState {
    Idle,
    Running,
    Paused,
}

/// Side-effect actions recorded by `IdaFreeRecomp` for host/shell integration.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IdaAction {
    OpenDialog(u32),
    CloseModal(u32),
    SaveDatabase,
    CloseDatabase,
    JumpTo(u32),
    ToggleGraphMode(bool),
    ToggleBreakpoint(u32, bool),
    DebuggerTransition(DebuggerState),
    SwitchTab(IdaViewTab),
    PostQuitMessage(i32),
}

/// Counts all items recursively in a `RecompMenuItem` tree.
pub fn count_menu_items(items: &[RecompMenuItem]) -> usize {
    let mut total = 0;
    for item in items {
        total += 1 + count_menu_items(item.children);
    }
    total
}

/// Looks up one of the 35 authentic `idag.exe` DFM dialog specs by resource ID.
pub fn find_dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

/// Entry in the IDA Free Functions window.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdaFunction {
    pub name: String,
    pub segment: &'static str,
    pub start_ea: u32,
    pub end_ea: u32,
    pub flags: &'static str,
    pub frame_size: u32,
    pub xrefs_in: usize,
}

impl IdaFunction {
    /// Length of the function in bytes.
    pub fn length(&self) -> u32 {
        self.end_ea.saturating_sub(self.start_ea)
    }

    /// Returns true if `ea` falls within `[start_ea, end_ea)`.
    pub fn contains_ea(&self, ea: u32) -> bool {
        ea >= self.start_ea && ea < self.end_ea
    }
}

/// Single disassembled line in IDA View-A.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdaDisasmLine {
    pub ea: u32,
    pub segment: &'static str,
    pub bytes: Vec<u8>,
    pub label: Option<String>,
    pub mnemonic: String,
    pub operands: String,
    pub comment: String,
    pub target_ea: Option<u32>,
    pub block_id: usize,
    pub is_data: bool,
}

/// Control-flow edge type in IDA View-A Graph mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IdaEdgeKind {
    TrueBranch,
    FalseBranch,
    Unconditional,
}

/// Basic block node laid out for IDA View-A Graph mode.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdaGraphNode {
    pub block_id: usize,
    pub title: String,
    pub start_ea: u32,
    pub end_ea: u32,
    pub line_indices: Vec<usize>,
    pub rect: PxRect,
}

/// Directed control-flow edge between two basic block nodes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IdaGraphEdge {
    pub from_block: usize,
    pub to_block: usize,
    pub kind: IdaEdgeKind,
}

/// Entry in the IDA Free Imports tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdaImportEntry {
    pub ea: u32,
    pub ordinal: u16,
    pub name: String,
    pub library: String,
}

/// Entry in the IDA Free Exports tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdaExportEntry {
    pub ea: u32,
    pub ordinal: u16,
    pub name: String,
}

/// Entry in the IDA Free Strings tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdaStringEntry {
    pub ea: u32,
    pub length: usize,
    pub str_type: &'static str,
    pub value: String,
}

/// Entry in the IDA Free Structures tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdaStructEntry {
    pub name: String,
    pub size: u32,
    pub fields: Vec<(u32, &'static str, &'static str)>,
}

/// Entry in the IDA Free Enums tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdaEnumEntry {
    pub name: String,
    pub members: Vec<(&'static str, u32)>,
}

#[derive(Clone, Copy, Debug)]
struct IdaLayoutMetrics {
    menu_rect: PxRect,
    toolbar_rect: PxRect,
    navband_rect: PxRect,
    sidebar_rect: Option<PxRect>,
    tab_rect: PxRect,
    workspace_rect: PxRect,
    output_rect: PxRect,
    status_rect: PxRect,
}

/// Live reassembled state machine for IDA Free 5.0 (`idag.exe`).
#[derive(Clone, Debug)]
pub struct IdaFreeRecomp {
    pub dialog_tree: RecompDialogTree,
    pub active_modal: Option<RecompDialogTree>,
    pub database_path: Option<String>,
    pub cursor_ea: u32,
    pub entry_ea: u32,
    pub nav_back: Vec<u32>,
    pub nav_forward: Vec<u32>,
    pub marks: Vec<(u32, String)>,
    pub breakpoints: Vec<u32>,
    pub active_tab: IdaViewTab,
    pub graph_mode: bool,
    pub anchor_ea: Option<u32>,
    pub debugger_state: DebuggerState,
    pub analysis_status: &'static str,
    pub output_log: Vec<String>,
    pub client_width: u32,
    pub client_height: u32,
    pub dirty: bool,
    pub closed: bool,
    pub pending_actions: Vec<IdaAction>,
    // Deepened interactive database and view state.
    pub functions: Vec<IdaFunction>,
    pub disasm_lines: Vec<IdaDisasmLine>,
    pub imports: Vec<IdaImportEntry>,
    pub exports: Vec<IdaExportEntry>,
    pub strings: Vec<IdaStringEntry>,
    pub structures: Vec<IdaStructEntry>,
    pub enums: Vec<IdaEnumEntry>,
    pub hex_base_ea: u32,
    pub hex_bytes: Vec<u8>,
    pub hex_sync_with_disasm: bool,
    pub selected_function_idx: usize,
    pub selected_import_idx: usize,
    pub selected_export_idx: usize,
    pub selected_string_idx: usize,
    pub selected_identifier: Option<String>,
    pub disasm_scroll_line: usize,
    pub hex_scroll_row: usize,
    pub list_scroll_row: usize,
    pub graph_pan_x: i32,
    pub graph_pan_y: i32,
    pub graph_zoom_pct: u32,
    pub show_functions_sidebar: bool,
    pub search_query: String,
    pub clipboard_text: String,
}

impl Default for IdaFreeRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl IdaFreeRecomp {
    pub const ROOT_HWND: u32 = 0x0010_0000;
    pub const MODAL_BASE_HWND: u32 = 0x0020_0000;
    pub const DEFAULT_ENTRY_EA: u32 = PE_IMAGE_BASE + PE_ENTRY_RVA;

    /// Creates a live `IdaFreeRecomp` instance from `DLG_TIDAWINDOW` in exact DFM HWND order.
    pub fn new() -> Self {
        let dialog_tree = RecompDialogTree::from_spec(
            &DLG_TIDAWINDOW,
            Self::ROOT_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let client_width = dialog_tree.client_size.w.max(1) as u32;
        let client_height = dialog_tree.client_size.h.max(1) as u32;
        let mut app = Self {
            dialog_tree,
            active_modal: None,
            database_path: None,
            cursor_ea: Self::DEFAULT_ENTRY_EA,
            entry_ea: Self::DEFAULT_ENTRY_EA,
            nav_back: Vec::new(),
            nav_forward: Vec::new(),
            marks: Vec::new(),
            breakpoints: Vec::new(),
            active_tab: IdaViewTab::Disassembly,
            graph_mode: false,
            anchor_ea: None,
            debugger_state: DebuggerState::Idle,
            analysis_status: "AU: idle",
            output_log: vec![
                "IDA Free 5.0 (The Interactive Disassembler) initialized.".to_string(),
                "Autoanalysis has been finished.".to_string(),
            ],
            client_width,
            client_height,
            dirty: false,
            closed: false,
            pending_actions: Vec::new(),
            functions: Vec::new(),
            disasm_lines: Vec::new(),
            imports: Vec::new(),
            exports: Vec::new(),
            strings: Vec::new(),
            structures: Vec::new(),
            enums: Vec::new(),
            hex_base_ea: Self::DEFAULT_ENTRY_EA & !0xF,
            hex_bytes: Vec::new(),
            hex_sync_with_disasm: true,
            selected_function_idx: 0,
            selected_import_idx: 0,
            selected_export_idx: 0,
            selected_string_idx: 0,
            selected_identifier: None,
            disasm_scroll_line: 0,
            hex_scroll_row: 0,
            list_scroll_row: 0,
            graph_pan_x: 0,
            graph_pan_y: 0,
            graph_zoom_pct: 100,
            show_functions_sidebar: true,
            search_query: String::new(),
            clipboard_text: String::new(),
        };
        app.populate_database_for_entry(Self::DEFAULT_ENTRY_EA);
        app.sync_status_bar();
        app
    }

    fn populate_database_for_entry(&mut self, entry_ea: u32) {
        let base = entry_ea;
        let iat_base = PE_IMAGE_BASE + 0x4000;
        let rdata_base = PE_IMAGE_BASE + 0x3000;

        self.imports = vec![
            IdaImportEntry {
                ea: iat_base,
                ordinal: 0x012B,
                name: "GetModuleHandleA".to_string(),
                library: "KERNEL32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x04,
                ordinal: 0x00A1,
                name: "LoadLibraryA".to_string(),
                library: "KERNEL32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x08,
                ordinal: 0x0134,
                name: "GetProcAddress".to_string(),
                library: "KERNEL32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x0C,
                ordinal: 0x011A,
                name: "GetMessageA".to_string(),
                library: "USER32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x10,
                ordinal: 0x009C,
                name: "DispatchMessageA".to_string(),
                library: "USER32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x14,
                ordinal: 0x007E,
                name: "DefWindowProcA".to_string(),
                library: "USER32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x18,
                ordinal: 0x0054,
                name: "CreateWindowExA".to_string(),
                library: "USER32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x1C,
                ordinal: 0x01BA,
                name: "MessageBoxA".to_string(),
                library: "USER32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x20,
                ordinal: 0x00B7,
                name: "ExitProcess".to_string(),
                library: "KERNEL32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x24,
                ordinal: 0x0212,
                name: "VirtualAlloc".to_string(),
                library: "KERNEL32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x28,
                ordinal: 0x0195,
                name: "RegisterClassA".to_string(),
                library: "USER32".to_string(),
            },
            IdaImportEntry {
                ea: iat_base + 0x2C,
                ordinal: 0x0033,
                name: "BeginPaint".to_string(),
                library: "USER32".to_string(),
            },
        ];

        self.functions = vec![
            IdaFunction {
                name: "start".to_string(),
                segment: ".text",
                start_ea: base,
                end_ea: base + 0x2A,
                flags: "R . . . . T .",
                frame_size: 0x00,
                xrefs_in: 0,
            },
            IdaFunction {
                name: "WinMain".to_string(),
                segment: ".text",
                start_ea: base + 0x30,
                end_ea: base + 0x6F,
                flags: "R . . . . . .",
                frame_size: 0x20,
                xrefs_in: 1,
            },
            IdaFunction {
                name: "init_window_class".to_string(),
                segment: ".text",
                start_ea: base + 0x70,
                end_ea: base + 0x8E,
                flags: "R . . . . . .",
                frame_size: 0x28,
                xrefs_in: 1,
            },
            IdaFunction {
                name: "WndProc".to_string(),
                segment: ".text",
                start_ea: base + 0x90,
                end_ea: base + 0xC4,
                flags: "R . . . . . .",
                frame_size: 0x40,
                xrefs_in: 2,
            },
            IdaFunction {
                name: "check_license".to_string(),
                segment: ".text",
                start_ea: base + 0xD0,
                end_ea: base + 0xFC,
                flags: "R . . . . . .",
                frame_size: 0x10,
                xrefs_in: 1,
            },
            IdaFunction {
                name: "crc32_block".to_string(),
                segment: ".text",
                start_ea: base + 0x100,
                end_ea: base + 0x124,
                flags: "R . . . L . .",
                frame_size: 0x08,
                xrefs_in: 1,
            },
        ];

        self.exports = vec![
            IdaExportEntry {
                ea: base,
                ordinal: 1,
                name: "start".to_string(),
            },
            IdaExportEntry {
                ea: base + 0x30,
                ordinal: 2,
                name: "WinMain".to_string(),
            },
            IdaExportEntry {
                ea: base + 0x90,
                ordinal: 3,
                name: "WndProc".to_string(),
            },
            IdaExportEntry {
                ea: base + 0xD0,
                ordinal: 4,
                name: "check_license".to_string(),
            },
            IdaExportEntry {
                ea: base + 0x100,
                ordinal: 5,
                name: "crc32_block".to_string(),
            },
        ];

        self.strings = vec![
            IdaStringEntry {
                ea: rdata_base,
                length: 28,
                str_type: "C",
                value: "The Interactive Disassembler".to_string(),
            },
            IdaStringEntry {
                ea: rdata_base + 0x20,
                length: 17,
                str_type: "C",
                value: "SampleAppWndClass".to_string(),
            },
            IdaStringEntry {
                ea: rdata_base + 0x40,
                length: 22,
                str_type: "C",
                value: "Registration key valid".to_string(),
            },
            IdaStringEntry {
                ea: rdata_base + 0x60,
                length: 19,
                str_type: "C",
                value: "Invalid license key".to_string(),
            },
            IdaStringEntry {
                ea: rdata_base + 0x80,
                length: 12,
                str_type: "C",
                value: "kernel32.dll".to_string(),
            },
            IdaStringEntry {
                ea: rdata_base + 0xA0,
                length: 26,
                str_type: "C",
                value: "ERROR: failed to open file".to_string(),
            },
            IdaStringEntry {
                ea: rdata_base + 0xC0,
                length: 19,
                str_type: "Unicode",
                value: "C:\\Windows\\System32".to_string(),
            },
        ];

        self.structures = vec![
            IdaStructEntry {
                name: "IMAGE_DOS_HEADER".to_string(),
                size: 0x40,
                fields: vec![
                    (0x00, "dw", "e_magic"),
                    (0x02, "dw", "e_cblp"),
                    (0x04, "dw", "e_cp"),
                    (0x3C, "dd", "e_lfanew"),
                ],
            },
            IdaStructEntry {
                name: "WNDCLASSA".to_string(),
                size: 0x28,
                fields: vec![
                    (0x00, "dd", "style"),
                    (0x04, "dd", "lpfnWndProc"),
                    (0x10, "dd", "hInstance"),
                    (0x24, "dd", "lpszClassName"),
                ],
            },
            IdaStructEntry {
                name: "MSG".to_string(),
                size: 0x1C,
                fields: vec![
                    (0x00, "dd", "hwnd"),
                    (0x04, "dd", "message"),
                    (0x08, "dd", "wParam"),
                    (0x0C, "dd", "lParam"),
                ],
            },
        ];

        self.enums = vec![
            IdaEnumEntry {
                name: "WM_MESSAGE".to_string(),
                members: vec![
                    ("WM_DESTROY", 0x0002),
                    ("WM_SIZE", 0x0005),
                    ("WM_PAINT", 0x000F),
                    ("WM_COMMAND", 0x0111),
                ],
            },
            IdaEnumEntry {
                name: "MB_FLAGS".to_string(),
                members: vec![
                    ("MB_OK", 0x0000),
                    ("MB_OKCANCEL", 0x0001),
                    ("MB_ICONERROR", 0x0010),
                    ("MB_ICONINFORMATION", 0x0040),
                ],
            },
        ];

        self.disasm_lines = vec![
            // Function: start (3 basic blocks)
            IdaDisasmLine {
                ea: base,
                segment: ".text",
                bytes: vec![0x55],
                label: Some("start".to_string()),
                mnemonic: "push".to_string(),
                operands: "ebp".to_string(),
                comment: "; Entry point".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x01,
                segment: ".text",
                bytes: vec![0x8B, 0xEC],
                label: None,
                mnemonic: "mov".to_string(),
                operands: "ebp, esp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x03,
                segment: ".text",
                bytes: vec![0x6A, 0x00],
                label: None,
                mnemonic: "push".to_string(),
                operands: "0".to_string(),
                comment: "; lpModuleName".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x05,
                segment: ".text",
                bytes: vec![0xFF, 0x15, 0x00, 0x40, 0x40, 0x00],
                label: None,
                mnemonic: "call".to_string(),
                operands: "ds:GetModuleHandleA".to_string(),
                comment: "; KERNEL32".to_string(),
                target_ea: Some(iat_base),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x0B,
                segment: ".text",
                bytes: vec![0x85, 0xC0],
                label: None,
                mnemonic: "test".to_string(),
                operands: "eax, eax".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x0D,
                segment: ".text",
                bytes: vec![0x74, 0x11],
                label: None,
                mnemonic: "jz".to_string(),
                operands: format!("short loc_{:08X}", base + 0x20),
                comment: "; branch on null module".to_string(),
                target_ea: Some(base + 0x20),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x0F,
                segment: ".text",
                bytes: vec![0x6A, 0x0A],
                label: Some(format!("loc_{:08X}", base + 0x0F)),
                mnemonic: "push".to_string(),
                operands: "0Ah".to_string(),
                comment: "; SW_SHOWDEFAULT".to_string(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x11,
                segment: ".text",
                bytes: vec![0x6A, 0x00],
                label: None,
                mnemonic: "push".to_string(),
                operands: "0".to_string(),
                comment: "; lpCmdLine".to_string(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x13,
                segment: ".text",
                bytes: vec![0x6A, 0x00],
                label: None,
                mnemonic: "push".to_string(),
                operands: "0".to_string(),
                comment: "; hPrevInstance".to_string(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x15,
                segment: ".text",
                bytes: vec![0x50],
                label: None,
                mnemonic: "push".to_string(),
                operands: "eax".to_string(),
                comment: "; hInstance".to_string(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x16,
                segment: ".text",
                bytes: vec![0xE8, 0x15, 0x00, 0x00, 0x00],
                label: None,
                mnemonic: "call".to_string(),
                operands: "WinMain".to_string(),
                comment: "; main window loop".to_string(),
                target_ea: Some(base + 0x30),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x1B,
                segment: ".text",
                bytes: vec![0x50],
                label: None,
                mnemonic: "push".to_string(),
                operands: "eax".to_string(),
                comment: "; uExitCode".to_string(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x1C,
                segment: ".text",
                bytes: vec![0xEB, 0x04],
                label: None,
                mnemonic: "jmp".to_string(),
                operands: format!("short loc_{:08X}", base + 0x22),
                comment: String::new(),
                target_ea: Some(base + 0x22),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x20,
                segment: ".text",
                bytes: vec![0x6A, 0x01],
                label: Some(format!("loc_{:08X}", base + 0x20)),
                mnemonic: "push".to_string(),
                operands: "1".to_string(),
                comment: "; CODE XREF: start+0Dj".to_string(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x22,
                segment: ".text",
                bytes: vec![0xFF, 0x15, 0x20, 0x40, 0x40, 0x00],
                label: Some(format!("loc_{:08X}", base + 0x22)),
                mnemonic: "call".to_string(),
                operands: "ds:ExitProcess".to_string(),
                comment: "; KERNEL32".to_string(),
                target_ea: Some(iat_base + 0x20),
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x28,
                segment: ".text",
                bytes: vec![0x5D],
                label: None,
                mnemonic: "pop".to_string(),
                operands: "ebp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x29,
                segment: ".text",
                bytes: vec![0xC3],
                label: None,
                mnemonic: "retn".to_string(),
                operands: String::new(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            // Function: WinMain (3 basic blocks)
            IdaDisasmLine {
                ea: base + 0x30,
                segment: ".text",
                bytes: vec![0x55],
                label: Some("WinMain".to_string()),
                mnemonic: "push".to_string(),
                operands: "ebp".to_string(),
                comment: "; CODE XREF: start+16p".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x31,
                segment: ".text",
                bytes: vec![0x8B, 0xEC],
                label: None,
                mnemonic: "mov".to_string(),
                operands: "ebp, esp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x33,
                segment: ".text",
                bytes: vec![0x83, 0xEC, 0x20],
                label: None,
                mnemonic: "sub".to_string(),
                operands: "esp, 20h".to_string(),
                comment: "; MSG msg".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x36,
                segment: ".text",
                bytes: vec![0xE8, 0x35, 0x00, 0x00, 0x00],
                label: None,
                mnemonic: "call".to_string(),
                operands: "init_window_class".to_string(),
                comment: String::new(),
                target_ea: Some(base + 0x70),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x3B,
                segment: ".text",
                bytes: vec![0x85, 0xC0],
                label: None,
                mnemonic: "test".to_string(),
                operands: "eax, eax".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x3D,
                segment: ".text",
                bytes: vec![0x74, 0x22],
                label: None,
                mnemonic: "jz".to_string(),
                operands: format!("short loc_{:08X}", base + 0x61),
                comment: "; registration failed".to_string(),
                target_ea: Some(base + 0x61),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x3F,
                segment: ".text",
                bytes: vec![0x8D, 0x45, 0xE0],
                label: Some(format!("loc_{:08X}", base + 0x3F)),
                mnemonic: "lea".to_string(),
                operands: "eax, [ebp-20h]".to_string(),
                comment: "; lpMsg".to_string(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x42,
                segment: ".text",
                bytes: vec![0x50],
                label: None,
                mnemonic: "push".to_string(),
                operands: "eax".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x43,
                segment: ".text",
                bytes: vec![0xFF, 0x15, 0x0C, 0x40, 0x40, 0x00],
                label: None,
                mnemonic: "call".to_string(),
                operands: "ds:GetMessageA".to_string(),
                comment: "; USER32".to_string(),
                target_ea: Some(iat_base + 0x0C),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x49,
                segment: ".text",
                bytes: vec![0x85, 0xC0],
                label: None,
                mnemonic: "test".to_string(),
                operands: "eax, eax".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x4B,
                segment: ".text",
                bytes: vec![0x74, 0x1A],
                label: None,
                mnemonic: "jz".to_string(),
                operands: format!("short loc_{:08X}", base + 0x67),
                comment: "; WM_QUIT received".to_string(),
                target_ea: Some(base + 0x67),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x4D,
                segment: ".text",
                bytes: vec![0xFF, 0x15, 0x10, 0x40, 0x40, 0x00],
                label: None,
                mnemonic: "call".to_string(),
                operands: "ds:DispatchMessageA".to_string(),
                comment: "; USER32".to_string(),
                target_ea: Some(iat_base + 0x10),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x53,
                segment: ".text",
                bytes: vec![0xEB, 0xEA],
                label: None,
                mnemonic: "jmp".to_string(),
                operands: format!("short loc_{:08X}", base + 0x3F),
                comment: "; next message".to_string(),
                target_ea: Some(base + 0x3F),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x61,
                segment: ".text",
                bytes: vec![0xB8, 0x01, 0x00, 0x00, 0x00],
                label: Some(format!("loc_{:08X}", base + 0x61)),
                mnemonic: "mov".to_string(),
                operands: "eax, 1".to_string(),
                comment: "; error return".to_string(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x67,
                segment: ".text",
                bytes: vec![0x33, 0xC0],
                label: Some(format!("loc_{:08X}", base + 0x67)),
                mnemonic: "xor".to_string(),
                operands: "eax, eax".to_string(),
                comment: "; S_OK".to_string(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x69,
                segment: ".text",
                bytes: vec![0x8B, 0xE5],
                label: None,
                mnemonic: "mov".to_string(),
                operands: "esp, ebp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x6B,
                segment: ".text",
                bytes: vec![0x5D],
                label: None,
                mnemonic: "pop".to_string(),
                operands: "ebp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x6C,
                segment: ".text",
                bytes: vec![0xC2, 0x10, 0x00],
                label: None,
                mnemonic: "retn".to_string(),
                operands: "10h".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            // Function: init_window_class (1 basic block)
            IdaDisasmLine {
                ea: base + 0x70,
                segment: ".text",
                bytes: vec![0x55],
                label: Some("init_window_class".to_string()),
                mnemonic: "push".to_string(),
                operands: "ebp".to_string(),
                comment: "; CODE XREF: WinMain+6p".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x71,
                segment: ".text",
                bytes: vec![0x8B, 0xEC],
                label: None,
                mnemonic: "mov".to_string(),
                operands: "ebp, esp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x73,
                segment: ".text",
                bytes: vec![0x68, 0x20, 0x30, 0x40, 0x00],
                label: None,
                mnemonic: "push".to_string(),
                operands: "offset aSampleAppWndClass".to_string(),
                comment: "; \"SampleAppWndClass\"".to_string(),
                target_ea: Some(rdata_base + 0x20),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x78,
                segment: ".text",
                bytes: vec![0xFF, 0x15, 0x28, 0x40, 0x40, 0x00],
                label: None,
                mnemonic: "call".to_string(),
                operands: "ds:RegisterClassA".to_string(),
                comment: "; USER32".to_string(),
                target_ea: Some(iat_base + 0x28),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x7E,
                segment: ".text",
                bytes: vec![0x5D],
                label: None,
                mnemonic: "pop".to_string(),
                operands: "ebp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x7F,
                segment: ".text",
                bytes: vec![0xC3],
                label: None,
                mnemonic: "retn".to_string(),
                operands: String::new(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            // Function: WndProc (3 basic blocks)
            IdaDisasmLine {
                ea: base + 0x90,
                segment: ".text",
                bytes: vec![0x55],
                label: Some("WndProc".to_string()),
                mnemonic: "push".to_string(),
                operands: "ebp".to_string(),
                comment: "; LRESULT CALLBACK WndProc(...)".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x91,
                segment: ".text",
                bytes: vec![0x8B, 0xEC],
                label: None,
                mnemonic: "mov".to_string(),
                operands: "ebp, esp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x93,
                segment: ".text",
                bytes: vec![0x83, 0x7D, 0x0C, 0x0F],
                label: None,
                mnemonic: "cmp".to_string(),
                operands: "dword ptr [ebp+0Ch], 0Fh".to_string(),
                comment: "; WM_PAINT".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x97,
                segment: ".text",
                bytes: vec![0x75, 0x17],
                label: None,
                mnemonic: "jnz".to_string(),
                operands: format!("short loc_{:08X}", base + 0xB0),
                comment: String::new(),
                target_ea: Some(base + 0xB0),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x99,
                segment: ".text",
                bytes: vec![0xFF, 0x15, 0x2C, 0x40, 0x40, 0x00],
                label: Some(format!("loc_{:08X}", base + 0x99)),
                mnemonic: "call".to_string(),
                operands: "ds:BeginPaint".to_string(),
                comment: "; USER32".to_string(),
                target_ea: Some(iat_base + 0x2C),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x9F,
                segment: ".text",
                bytes: vec![0x33, 0xC0],
                label: None,
                mnemonic: "xor".to_string(),
                operands: "eax, eax".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xA1,
                segment: ".text",
                bytes: vec![0x5D],
                label: None,
                mnemonic: "pop".to_string(),
                operands: "ebp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xA2,
                segment: ".text",
                bytes: vec![0xC2, 0x10, 0x00],
                label: None,
                mnemonic: "retn".to_string(),
                operands: "10h".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xB0,
                segment: ".text",
                bytes: vec![0xFF, 0x15, 0x14, 0x40, 0x40, 0x00],
                label: Some(format!("loc_{:08X}", base + 0xB0)),
                mnemonic: "call".to_string(),
                operands: "ds:DefWindowProcA".to_string(),
                comment: "; USER32".to_string(),
                target_ea: Some(iat_base + 0x14),
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xB6,
                segment: ".text",
                bytes: vec![0x5D],
                label: None,
                mnemonic: "pop".to_string(),
                operands: "ebp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xB7,
                segment: ".text",
                bytes: vec![0xC2, 0x10, 0x00],
                label: None,
                mnemonic: "retn".to_string(),
                operands: "10h".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            // Function: check_license (3 basic blocks)
            IdaDisasmLine {
                ea: base + 0xD0,
                segment: ".text",
                bytes: vec![0x55],
                label: Some("check_license".to_string()),
                mnemonic: "push".to_string(),
                operands: "ebp".to_string(),
                comment: "; bool __cdecl check_license(const char *key)".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xD1,
                segment: ".text",
                bytes: vec![0x8B, 0xEC],
                label: None,
                mnemonic: "mov".to_string(),
                operands: "ebp, esp".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xD3,
                segment: ".text",
                bytes: vec![0xE8, 0x28, 0x00, 0x00, 0x00],
                label: None,
                mnemonic: "call".to_string(),
                operands: "crc32_block".to_string(),
                comment: "; compute checksum".to_string(),
                target_ea: Some(base + 0x100),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xD8,
                segment: ".text",
                bytes: vec![0x3D, 0x37, 0x13, 0x00, 0x00],
                label: None,
                mnemonic: "cmp".to_string(),
                operands: "eax, 1337h".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xDD,
                segment: ".text",
                bytes: vec![0x75, 0x0D],
                label: None,
                mnemonic: "jnz".to_string(),
                operands: format!("short loc_{:08X}", base + 0xEC),
                comment: "; mismatch -> invalid".to_string(),
                target_ea: Some(base + 0xEC),
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xDF,
                segment: ".text",
                bytes: vec![0x68, 0x40, 0x30, 0x40, 0x00],
                label: Some(format!("loc_{:08X}", base + 0xDF)),
                mnemonic: "push".to_string(),
                operands: "offset aRegistrationKeyValid".to_string(),
                comment: "; \"Registration key valid\"".to_string(),
                target_ea: Some(rdata_base + 0x40),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xE4,
                segment: ".text",
                bytes: vec![0xB8, 0x01, 0x00, 0x00, 0x00],
                label: None,
                mnemonic: "mov".to_string(),
                operands: "eax, 1".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xE9,
                segment: ".text",
                bytes: vec![0x5D, 0xC3],
                label: None,
                mnemonic: "retn".to_string(),
                operands: String::new(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xEC,
                segment: ".text",
                bytes: vec![0x68, 0x60, 0x30, 0x40, 0x00],
                label: Some(format!("loc_{:08X}", base + 0xEC)),
                mnemonic: "push".to_string(),
                operands: "offset aInvalidLicenseKey".to_string(),
                comment: "; \"Invalid license key\"".to_string(),
                target_ea: Some(rdata_base + 0x60),
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xF1,
                segment: ".text",
                bytes: vec![0x33, 0xC0],
                label: None,
                mnemonic: "xor".to_string(),
                operands: "eax, eax".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0xF3,
                segment: ".text",
                bytes: vec![0x5D, 0xC3],
                label: None,
                mnemonic: "retn".to_string(),
                operands: String::new(),
                comment: String::new(),
                target_ea: None,
                block_id: 2,
                is_data: false,
            },
            // Function: crc32_block (2 basic blocks)
            IdaDisasmLine {
                ea: base + 0x100,
                segment: ".text",
                bytes: vec![0x33, 0xC0],
                label: Some("crc32_block".to_string()),
                mnemonic: "xor".to_string(),
                operands: "eax, eax".to_string(),
                comment: "; CODE XREF: check_license+3p".to_string(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x102,
                segment: ".text",
                bytes: vec![0x33, 0xC9],
                label: None,
                mnemonic: "xor".to_string(),
                operands: "ecx, ecx".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 0,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x104,
                segment: ".text",
                bytes: vec![0x33, 0x04, 0x0A],
                label: Some(format!("loc_{:08X}", base + 0x104)),
                mnemonic: "xor".to_string(),
                operands: "eax, [edx+ecx]".to_string(),
                comment: "; hash fold".to_string(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x107,
                segment: ".text",
                bytes: vec![0x41],
                label: None,
                mnemonic: "inc".to_string(),
                operands: "ecx".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x108,
                segment: ".text",
                bytes: vec![0x83, 0xF9, 0x10],
                label: None,
                mnemonic: "cmp".to_string(),
                operands: "ecx, 10h".to_string(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x10B,
                segment: ".text",
                bytes: vec![0x72, 0xF7],
                label: None,
                mnemonic: "jb".to_string(),
                operands: format!("short loc_{:08X}", base + 0x104),
                comment: "; loop 16 bytes".to_string(),
                target_ea: Some(base + 0x104),
                block_id: 1,
                is_data: false,
            },
            IdaDisasmLine {
                ea: base + 0x10D,
                segment: ".text",
                bytes: vec![0xC3],
                label: None,
                mnemonic: "retn".to_string(),
                operands: String::new(),
                comment: String::new(),
                target_ea: None,
                block_id: 1,
                is_data: false,
            },
        ];

        // Build contiguous Hex View-1 buffer anchored at entry_ea aligned down to 16 bytes.
        self.hex_base_ea = base & !0xF;
        let hex_len = 0x200usize;
        let mut bytes = vec![0xCCu8; hex_len];
        for line in &self.disasm_lines {
            if line.ea >= self.hex_base_ea {
                let off = (line.ea - self.hex_base_ea) as usize;
                for (i, &b) in line.bytes.iter().enumerate() {
                    if off + i < hex_len {
                        bytes[off + i] = b;
                    }
                }
            }
        }
        // Place readable ASCII preview strings in the tail of the hex buffer.
        let mut str_cursor = 0x140usize;
        for s in &self.strings {
            for &b in s.value.as_bytes() {
                if str_cursor < hex_len {
                    bytes[str_cursor] = b;
                    str_cursor += 1;
                }
            }
            if str_cursor < hex_len {
                bytes[str_cursor] = 0x00;
                str_cursor += 1;
            }
        }
        self.hex_bytes = bytes;
        self.selected_function_idx = 0;
        self.selected_import_idx = 0;
        self.selected_export_idx = 0;
        self.selected_string_idx = 0;
        self.disasm_scroll_line = 0;
        self.hex_scroll_row = 0;
        self.list_scroll_row = 0;
        self.graph_pan_x = 0;
        self.graph_pan_y = 0;
    }

    /// Instantiates any of the 35 authentic `idag.exe` dialogs via `RecompDialogTree::from_spec`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = find_dialog_spec(res_id)?;
        let tree = RecompDialogTree::from_spec(
            spec,
            Self::MODAL_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        self.active_modal = Some(tree);
        self.pending_actions.push(IdaAction::OpenDialog(res_id));
        self.active_modal.as_ref()
    }

    /// Closes the currently open modal dialog, if any.
    pub fn close_modal(&mut self) -> Option<u32> {
        let modal = self.active_modal.take()?;
        let id = modal.dialog_res_id;
        self.pending_actions.push(IdaAction::CloseModal(id));
        Some(id)
    }

    /// Loads a disassembly database / binary and jumps to its entry point.
    pub fn load_database(&mut self, path: impl Into<String>, entry_ea: u32) {
        let path_str = path.into();
        self.entry_ea = entry_ea;
        self.cursor_ea = entry_ea;
        self.nav_back.clear();
        self.nav_forward.clear();
        self.dirty = false;
        self.populate_database_for_entry(entry_ea);
        self.dialog_tree.title = format!("IDA - {}", path_str);
        self.dialog_tree.set_dlg_item_text(
            IDC_IDA_DRAGFILE,
            format!("0x{:08X}: start ; {}", entry_ea, path_str),
        );
        self.output_log
            .push(format!("Loaded {} (entry 0x{:08X})", path_str, entry_ea));
        self.database_path = Some(path_str);
        self.sync_status_bar();
    }

    /// Navigates to `ea`, recording the previous cursor on the navigation back stack.
    pub fn jump_to(&mut self, ea: u32) {
        if ea != self.cursor_ea {
            self.nav_back.push(self.cursor_ea);
            self.nav_forward.clear();
            self.cursor_ea = ea;
        }
        self.sync_selection_to_cursor();
        self.pending_actions.push(IdaAction::JumpTo(ea));
        self.sync_status_bar();
    }

    fn sync_selection_to_cursor(&mut self) {
        if let Some(idx) = self.functions.iter().position(|f| f.contains_ea(self.cursor_ea)) {
            self.selected_function_idx = idx;
        }
        if let Some(line_idx) = self.disasm_lines.iter().position(|l| l.ea == self.cursor_ea) {
            if line_idx < self.disasm_scroll_line {
                self.disasm_scroll_line = line_idx;
            } else if line_idx >= self.disasm_scroll_line + 16 {
                self.disasm_scroll_line = line_idx.saturating_sub(8);
            }
        }
        if self.hex_sync_with_disasm && self.cursor_ea >= self.hex_base_ea {
            let off = (self.cursor_ea - self.hex_base_ea) as usize;
            if off < self.hex_bytes.len() {
                let row = off / 16;
                if row < self.hex_scroll_row || row >= self.hex_scroll_row + 16 {
                    self.hex_scroll_row = row.saturating_sub(4);
                }
            }
        }
    }

    /// Returns the function containing `cursor_ea`, if any.
    pub fn current_function(&self) -> Option<&IdaFunction> {
        self.functions
            .iter()
            .find(|f| f.contains_ea(self.cursor_ea))
            .or_else(|| self.functions.get(self.selected_function_idx))
    }

    /// Selects a function by index, jumps to its start EA, and activates IDA View-A.
    pub fn select_function(&mut self, idx: usize) -> bool {
        let Some(func) = self.functions.get(idx) else {
            return false;
        };
        let ea = func.start_ea;
        let name = func.name.clone();
        self.selected_function_idx = idx;
        self.switch_tab(IdaViewTab::Disassembly);
        self.jump_to(ea);
        self.output_log
            .push(format!("Jumped to function {} (0x{:08X})", name, ea));
        true
    }

    /// Selects an import entry by index and jumps to its IAT address.
    pub fn select_import(&mut self, idx: usize) -> bool {
        let Some(imp) = self.imports.get(idx) else {
            return false;
        };
        let ea = imp.ea;
        let label = format!("{}!{}", imp.library, imp.name);
        self.selected_import_idx = idx;
        self.jump_to(ea);
        self.output_log
            .push(format!("Selected import {} at 0x{:08X}", label, ea));
        true
    }

    /// Selects an export entry by index, jumps to its address, and activates IDA View-A.
    pub fn select_export(&mut self, idx: usize) -> bool {
        let Some(exp) = self.exports.get(idx) else {
            return false;
        };
        let ea = exp.ea;
        let name = exp.name.clone();
        self.selected_export_idx = idx;
        self.switch_tab(IdaViewTab::Disassembly);
        self.jump_to(ea);
        self.output_log
            .push(format!("Jumped to export {} (0x{:08X})", name, ea));
        true
    }

    /// Selects a string entry by index and jumps to its address.
    pub fn select_string(&mut self, idx: usize) -> bool {
        let Some(entry) = self.strings.get(idx) else {
            return false;
        };
        let ea = entry.ea;
        let preview = entry.value.clone();
        self.selected_string_idx = idx;
        self.jump_to(ea);
        self.output_log
            .push(format!("Selected string \"{}\" at 0x{:08X}", preview, ea));
        true
    }

    /// Toggles IDA View-A between Text disassembly and Basic-Block Graph view.
    pub fn toggle_graph_mode(&mut self) -> bool {
        self.graph_mode = !self.graph_mode;
        self.pending_actions
            .push(IdaAction::ToggleGraphMode(self.graph_mode));
        self.sync_status_bar();
        self.graph_mode
    }

    /// Patches a single byte in Hex View-1 and synchronizes matching disassembly bytes.
    pub fn hex_edit_byte(&mut self, ea: u32, value: u8) -> bool {
        if ea < self.hex_base_ea {
            return false;
        }
        let off = (ea - self.hex_base_ea) as usize;
        if off >= self.hex_bytes.len() {
            return false;
        }
        let old = self.hex_bytes[off];
        self.hex_bytes[off] = value;
        for line in &mut self.disasm_lines {
            if ea >= line.ea && ((ea - line.ea) as usize) < line.bytes.len() {
                let idx = (ea - line.ea) as usize;
                line.bytes[idx] = value;
            }
        }
        self.dirty = true;
        self.output_log.push(format!(
            "Patched byte at 0x{:08X}: {:02X} -> {:02X}",
            ea, old, value
        ));
        self.sync_status_bar();
        true
    }

    /// Renames the label/function at `cursor_ea`.
    pub fn rename_at_cursor(&mut self, new_name: impl Into<String>) -> bool {
        let name = new_name.into();
        if name.trim().is_empty() {
            return false;
        }
        let ea = self.cursor_ea;
        let mut renamed = false;
        for func in &mut self.functions {
            if func.start_ea == ea {
                func.name = name.clone();
                renamed = true;
            }
        }
        for line in &mut self.disasm_lines {
            if line.ea == ea {
                line.label = Some(name.clone());
                renamed = true;
            }
        }
        if renamed {
            self.dirty = true;
            self.output_log
                .push(format!("Renamed 0x{:08X} to {}", ea, name));
            self.sync_status_bar();
        }
        renamed
    }

    /// Sets or updates the disassembly comment at `cursor_ea`.
    pub fn set_comment_at_cursor(&mut self, comment: impl Into<String>) -> bool {
        let raw = comment.into();
        let formatted = if raw.starts_with(';') || raw.is_empty() {
            raw
        } else {
            format!("; {}", raw)
        };
        let ea = self.cursor_ea;
        if let Some(line) = self.disasm_lines.iter_mut().find(|l| l.ea == ea) {
            line.comment = formatted;
            self.dirty = true;
            self.output_log
                .push(format!("Updated comment at 0x{:08X}", ea));
            return true;
        }
        false
    }

    /// Case-insensitive text search across disassembly, functions, imports, exports, and strings.
    pub fn search_text(&mut self, query: &str) -> Option<u32> {
        let needle = query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return None;
        }
        self.search_query = query.trim().to_string();

        let mut candidates: Vec<(u32, IdaViewTab)> = Vec::new();
        for l in &self.disasm_lines {
            let label_match = l
                .label
                .as_deref()
                .map(|s| s.to_ascii_lowercase().contains(&needle))
                .unwrap_or(false);
            if label_match
                || l.mnemonic.to_ascii_lowercase().contains(&needle)
                || l.operands.to_ascii_lowercase().contains(&needle)
                || l.comment.to_ascii_lowercase().contains(&needle)
            {
                candidates.push((l.ea, IdaViewTab::Disassembly));
            }
        }
        for f in &self.functions {
            if f.name.to_ascii_lowercase().contains(&needle) {
                candidates.push((f.start_ea, IdaViewTab::Disassembly));
            }
        }
        for imp in &self.imports {
            if imp.name.to_ascii_lowercase().contains(&needle)
                || imp.library.to_ascii_lowercase().contains(&needle)
            {
                candidates.push((imp.ea, IdaViewTab::Imports));
            }
        }
        for exp in &self.exports {
            if exp.name.to_ascii_lowercase().contains(&needle) {
                candidates.push((exp.ea, IdaViewTab::Exports));
            }
        }
        for s in &self.strings {
            if s.value.to_ascii_lowercase().contains(&needle) {
                candidates.push((s.ea, IdaViewTab::Strings));
            }
        }

        let hit = candidates
            .iter()
            .find(|(ea, _)| *ea > self.cursor_ea)
            .or_else(|| candidates.first())
            .copied();

        if let Some((ea, _)) = hit {
            self.jump_to(ea);
            self.output_log
                .push(format!("Search \"{}\" matched at 0x{:08X}", self.search_query, ea));
            Some(ea)
        } else {
            self.output_log
                .push(format!("Search \"{}\": not found", self.search_query));
            None
        }
    }

    /// Builds the basic-block control flow graph for the current function.
    pub fn current_function_graph(&self) -> (Vec<IdaGraphNode>, Vec<IdaGraphEdge>) {
        let Some(func) = self.current_function() else {
            return (Vec::new(), Vec::new());
        };
        let func_line_indices: Vec<usize> = self
            .disasm_lines
            .iter()
            .enumerate()
            .filter(|(_, l)| func.contains_ea(l.ea))
            .map(|(idx, _)| idx)
            .collect();
        if func_line_indices.is_empty() {
            return (Vec::new(), Vec::new());
        }

        let mut block_ids: Vec<usize> = Vec::new();
        for &idx in &func_line_indices {
            let bid = self.disasm_lines[idx].block_id;
            if !block_ids.contains(&bid) {
                block_ids.push(bid);
            }
        }

        let mut nodes: Vec<IdaGraphNode> = Vec::new();
        for (slot, &bid) in block_ids.iter().enumerate() {
            let lines: Vec<usize> = func_line_indices
                .iter()
                .copied()
                .filter(|&idx| self.disasm_lines[idx].block_id == bid)
                .collect();
            let first = &self.disasm_lines[lines[0]];
            let last = &self.disasm_lines[*lines.last().unwrap_or(&lines[0])];
            let title = first
                .label
                .clone()
                .unwrap_or_else(|| format!("loc_{:08X}", first.ea));

            // Deterministic hierarchical layout: entry block centered on row 0,
            // branch targets side-by-side below.
            let node_w = 210;
            let node_h = 20 + (lines.len() as i32) * 14 + 6;
            let (gx, gy) = match slot {
                0 => (120, 14),
                1 => (14, 150),
                2 => (240, 150),
                n => (14 + ((n as i32 - 1) % 2) * 226, 150 + ((n as i32 - 1) / 2) * 130),
            };
            nodes.push(IdaGraphNode {
                block_id: bid,
                title,
                start_ea: first.ea,
                end_ea: last.ea.wrapping_add(last.bytes.len().max(1) as u32),
                line_indices: lines,
                rect: PxRect {
                    x: gx + self.graph_pan_x,
                    y: gy + self.graph_pan_y,
                    w: node_w,
                    h: node_h,
                },
            });
        }

        let mut edges: Vec<IdaGraphEdge> = Vec::new();
        for (i, node) in nodes.iter().enumerate() {
            let Some(&last_idx) = node.line_indices.last() else {
                continue;
            };
            let last = &self.disasm_lines[last_idx];
            let mnem = last.mnemonic.as_str();
            let is_cond = matches!(mnem, "jz" | "jnz" | "je" | "jne" | "jb" | "ja" | "jl" | "jg");
            let is_uncond = mnem == "jmp";
            if is_cond {
                if let Some(target) = last.target_ea {
                    if let Some(dst) = nodes.iter().find(|n| target >= n.start_ea && target < n.end_ea) {
                        edges.push(IdaGraphEdge {
                            from_block: node.block_id,
                            to_block: dst.block_id,
                            kind: IdaEdgeKind::TrueBranch,
                        });
                    }
                }
                if let Some(fallthrough) = nodes.get(i + 1) {
                    edges.push(IdaGraphEdge {
                        from_block: node.block_id,
                        to_block: fallthrough.block_id,
                        kind: IdaEdgeKind::FalseBranch,
                    });
                }
            } else if is_uncond {
                if let Some(target) = last.target_ea {
                    if let Some(dst) = nodes.iter().find(|n| target >= n.start_ea && target < n.end_ea) {
                        edges.push(IdaGraphEdge {
                            from_block: node.block_id,
                            to_block: dst.block_id,
                            kind: IdaEdgeKind::Unconditional,
                        });
                    }
                }
            } else if !mnem.starts_with("ret") {
                if let Some(next_node) = nodes.get(i + 1) {
                    edges.push(IdaGraphEdge {
                        from_block: node.block_id,
                        to_block: next_node.block_id,
                        kind: IdaEdgeKind::Unconditional,
                    });
                }
            }
        }

        (nodes, edges)
    }

    fn sync_status_bar(&mut self) {
        let mode = if self.graph_mode { "Graph" } else { "Text" };
        let loc = if let Some(func) = self.functions.iter().find(|f| f.contains_ea(self.cursor_ea)) {
            let delta = self.cursor_ea - func.start_ea;
            if delta == 0 {
                func.name.clone()
            } else {
                format!("{}+{:X}", func.name, delta)
            }
        } else {
            format!("0x{:08X}", self.cursor_ea)
        };
        let text = format!(
            "{} | {} | 0x{:08X} ({}) | {}",
            self.analysis_status,
            self.active_tab.title(),
            self.cursor_ea,
            loc,
            mode
        );
        self.dialog_tree.set_dlg_item_text(IDC_IDA_STATUSBAR1, text);
    }

    /// Dispatches `WM_COMMAND` for `TIDAWINDOW` menu/action IDs and active modal dialog buttons.
    pub fn wm_command(&mut self, cmd_id: u32, _notify_code: u16) -> bool {
        if self.active_modal.is_some() {
            match cmd_id {
                IDOK | IDCANCEL => {
                    self.close_modal();
                    return true;
                }
                IDHELP => {
                    self.open_dialog(IDD_TDYNHELPFORM);
                    return true;
                }
                _ => {}
            }
        }

        match cmd_id {
            IDM_NEW_FILE => {
                self.open_dialog(IDD_TNEWTEMPLATEFORM);
                true
            }
            IDM_LOAD_FILE | IDM_LOAD => {
                self.open_dialog(IDD_TFLOAD);
                true
            }
            IDM_RELOAD => {
                let entry = self.entry_ea;
                self.populate_database_for_entry(entry);
                self.cursor_ea = entry;
                self.dirty = false;
                self.output_log
                    .push(format!("Reloaded database at entry 0x{:08X}", entry));
                self.sync_status_bar();
                true
            }
            IDM_SAVE | IDM_SAVE_AS => {
                self.dirty = false;
                self.output_log.push("Database saved.".to_string());
                self.pending_actions.push(IdaAction::SaveDatabase);
                self.sync_status_bar();
                true
            }
            IDM_CLOSE_BASE | IDM_ABORT => {
                self.database_path = None;
                self.dirty = false;
                self.dialog_tree.title = DLG_TIDAWINDOW.title.to_string();
                self.dialog_tree
                    .set_dlg_item_text(IDC_IDA_DRAGFILE, "Drag a file here to disassemble ");
                self.pending_actions.push(IdaAction::CloseDatabase);
                self.sync_status_bar();
                true
            }
            IDM_EXIT => {
                self.closed = true;
                self.pending_actions.push(IdaAction::PostQuitMessage(0));
                true
            }
            IDM_EDIT_COPY1 => {
                let copied = if let Some(line) =
                    self.disasm_lines.iter().find(|l| l.ea == self.cursor_ea)
                {
                    format!("{:08X}  {} {}", line.ea, line.mnemonic, line.operands)
                } else {
                    format!("0x{:08X}", self.cursor_ea)
                };
                self.clipboard_text = copied.clone();
                self.output_log.push(format!("Copied: {}", copied));
                true
            }
            IDM_ANCHOR => {
                self.anchor_ea = if self.anchor_ea.is_some() {
                    None
                } else {
                    Some(self.cursor_ea)
                };
                self.sync_status_bar();
                true
            }
            IDM_SELECT_IDENTIFIER => {
                self.selected_identifier = self
                    .disasm_lines
                    .iter()
                    .find(|l| l.ea == self.cursor_ea)
                    .map(|l| {
                        l.label
                            .clone()
                            .unwrap_or_else(|| l.operands.clone())
                    });
                true
            }
            IDM_DOCODE => {
                if let Some(line) = self.disasm_lines.iter_mut().find(|l| l.ea == self.cursor_ea) {
                    line.is_data = false;
                    if line.mnemonic == "db" {
                        line.mnemonic = "nop".to_string();
                        line.operands.clear();
                    }
                }
                self.dirty = true;
                self.output_log
                    .push(format!("Converted 0x{:08X} to code", self.cursor_ea));
                self.sync_status_bar();
                true
            }
            IDM_DODATA | IDM_DOUNK => {
                if let Some(line) = self.disasm_lines.iter_mut().find(|l| l.ea == self.cursor_ea) {
                    line.is_data = true;
                    line.mnemonic = "db".to_string();
                    let first = line.bytes.first().copied().unwrap_or(0x90);
                    line.operands = format!("{:02X}h", first);
                }
                self.dirty = true;
                self.output_log
                    .push(format!("Converted 0x{:08X} to data", self.cursor_ea));
                self.sync_status_bar();
                true
            }
            IDM_DOASCII => {
                let ea = self.cursor_ea;
                if let Some(line) = self.disasm_lines.iter_mut().find(|l| l.ea == ea) {
                    line.is_data = true;
                    line.mnemonic = "db".to_string();
                }
                if !self.strings.iter().any(|s| s.ea == ea) {
                    self.strings.push(IdaStringEntry {
                        ea,
                        length: 4,
                        str_type: "C",
                        value: format!("str_{:08X}", ea),
                    });
                }
                self.dirty = true;
                self.output_log
                    .push(format!("Defined ASCII string at 0x{:08X}", ea));
                self.sync_status_bar();
                true
            }
            IDM_DONAME => {
                let ea = self.cursor_ea;
                let default_name = format!("loc_{:08X}", ea);
                self.rename_at_cursor(default_name);
                self.dirty = true;
                self.sync_status_bar();
                true
            }
            IDM_DOFUNC => {
                let ea = self.cursor_ea;
                if !self.functions.iter().any(|f| f.start_ea == ea) {
                    self.functions.push(IdaFunction {
                        name: format!("sub_{:08X}", ea),
                        segment: ".text",
                        start_ea: ea,
                        end_ea: ea.wrapping_add(0x10),
                        flags: "R . . . . . .",
                        frame_size: 0,
                        xrefs_in: 0,
                    });
                    self.functions.sort_by_key(|f| f.start_ea);
                }
                self.dirty = true;
                self.output_log
                    .push(format!("Created function sub_{:08X}", ea));
                self.sync_status_bar();
                true
            }
            IDM_DOCOMM => {
                self.set_comment_at_cursor("user comment");
                self.dirty = true;
                self.sync_status_bar();
                true
            }
            IDM_JUMP | IDM_JUMP_NEW => {
                let target = self
                    .disasm_lines
                    .iter()
                    .find(|l| l.ea == self.cursor_ea)
                    .and_then(|l| l.target_ea);
                let next = target.unwrap_or_else(|| self.cursor_ea.wrapping_add(4));
                self.jump_to(next);
                true
            }
            IDM_JUMP_ENTRY => {
                let entry = self.entry_ea;
                self.jump_to(entry);
                true
            }
            IDM_JUMPASK | IDM_JUMPNAME | IDM_JUMP_FUNC | IDM_JUMPSEG | IDM_JUMP_XREF
            | IDM_XREF_NAME => {
                self.open_dialog(IDD_TASKTEXT);
                true
            }
            IDM_RET => {
                if let Some(prev) = self.nav_back.pop() {
                    self.nav_forward.push(self.cursor_ea);
                    self.cursor_ea = prev;
                    self.sync_selection_to_cursor();
                    self.pending_actions.push(IdaAction::JumpTo(prev));
                    self.sync_status_bar();
                }
                true
            }
            IDM_UNDO_RET => {
                if let Some(next) = self.nav_forward.pop() {
                    self.nav_back.push(self.cursor_ea);
                    self.cursor_ea = next;
                    self.sync_selection_to_cursor();
                    self.pending_actions.push(IdaAction::JumpTo(next));
                    self.sync_status_bar();
                }
                true
            }
            IDM_RETALL => {
                self.nav_back.clear();
                self.nav_forward.clear();
                true
            }
            IDM_MARKPOS => {
                let ea = self.cursor_ea;
                self.marks.push((ea, format!("mark_{:08X}", ea)));
                self.dirty = true;
                true
            }
            IDM_JUMPPOS => {
                if let Some(&(ea, _)) = self.marks.last() {
                    self.jump_to(ea);
                }
                true
            }
            IDM_SEARCH_AGAIN | IDM_BTEXT => {
                if !self.search_query.is_empty() {
                    let q = self.search_query.clone();
                    self.search_text(&q);
                }
                true
            }
            IDM_CALC => {
                self.output_log.push(format!(
                    "Calc: 0x{:08X} = {} (dec)",
                    self.cursor_ea, self.cursor_ea
                ));
                true
            }
            IDM_VIEW_GRAPH => {
                self.toggle_graph_mode();
                true
            }
            IDM_OPEN_DISASM => self.switch_tab(IdaViewTab::Disassembly),
            IDM_OPEN_HEX => self.switch_tab(IdaViewTab::HexView),
            IDM_OPEN_STRUCTS => self.switch_tab(IdaViewTab::Structures),
            IDM_OPEN_ENUMS => self.switch_tab(IdaViewTab::Enums),
            IDM_OPEN_IMPORTS => self.switch_tab(IdaViewTab::Imports),
            IDM_OPEN_EXPORTS => self.switch_tab(IdaViewTab::Exports),
            IDM_OPEN_FUNCTIONS => self.switch_tab(IdaViewTab::Functions),
            IDM_OPEN_STRINGS => self.switch_tab(IdaViewTab::Strings),
            IDM_TOGGLE_BPT => {
                let ea = self.cursor_ea;
                let added = if let Some(pos) = self.breakpoints.iter().position(|&b| b == ea) {
                    self.breakpoints.remove(pos);
                    false
                } else {
                    self.breakpoints.push(ea);
                    true
                };
                self.output_log.push(if added {
                    format!("Breakpoint set at 0x{:08X}", ea)
                } else {
                    format!("Breakpoint cleared at 0x{:08X}", ea)
                });
                self.pending_actions
                    .push(IdaAction::ToggleBreakpoint(ea, added));
                true
            }
            IDM_PROCESS_START => {
                self.debugger_state = DebuggerState::Running;
                self.output_log.push("Debugger: process started.".to_string());
                self.pending_actions
                    .push(IdaAction::DebuggerTransition(DebuggerState::Running));
                true
            }
            IDM_PROCESS_PAUSE => {
                self.debugger_state = DebuggerState::Paused;
                self.output_log
                    .push(format!("Debugger: paused at 0x{:08X}", self.cursor_ea));
                self.pending_actions
                    .push(IdaAction::DebuggerTransition(DebuggerState::Paused));
                true
            }
            IDM_PROCESS_EXIT => {
                self.debugger_state = DebuggerState::Idle;
                self.output_log.push("Debugger: process terminated.".to_string());
                self.pending_actions
                    .push(IdaAction::DebuggerTransition(DebuggerState::Idle));
                true
            }
            IDM_THREAD_STEP_INTO | IDM_THREAD_STEP_OVER => {
                self.debugger_state = DebuggerState::Paused;
                let next = self.cursor_ea.wrapping_add(2);
                self.jump_to(next);
                self.pending_actions
                    .push(IdaAction::DebuggerTransition(DebuggerState::Paused));
                true
            }
            IDM_THREAD_RUN_UNTIL_RETURN => {
                self.debugger_state = DebuggerState::Paused;
                if let Some(ret_ea) = self
                    .disasm_lines
                    .iter()
                    .find(|l| l.ea >= self.cursor_ea && l.mnemonic.starts_with("ret"))
                    .map(|l| l.ea)
                {
                    self.jump_to(ret_ea);
                }
                self.pending_actions
                    .push(IdaAction::DebuggerTransition(DebuggerState::Paused));
                true
            }
            IDM_THREAD_RUN_TO_CURSOR => {
                self.debugger_state = DebuggerState::Paused;
                self.output_log
                    .push(format!("Debugger: reached cursor 0x{:08X}", self.cursor_ea));
                self.pending_actions
                    .push(IdaAction::DebuggerTransition(DebuggerState::Paused));
                true
            }
            IDM_DEBUGGER => {
                self.open_dialog(IDD_TREGISTERSFORM);
                true
            }
            IDM_OPTIONS => {
                self.open_dialog(IDD_TFOPTIONS);
                true
            }
            IDM_SET_COLORS => {
                self.open_dialog(IDD_TFCOLORS);
                true
            }
            IDM_ABOUT => {
                self.open_dialog(IDD_TABOUTBOX);
                true
            }
            IDM_HELP => {
                self.open_dialog(IDD_TDYNHELPFORM);
                true
            }
            IDM_FIND | IDM_ASK_BIN_TEXT | IDM_ASK_NX_IMM | IDM_EXECUTE_LINE | IDM_EXECUTE => {
                self.open_dialog(IDD_TASKTEXT);
                true
            }
            IDM_CHANGE_FONT => {
                self.open_dialog(IDD_TFCOLORS);
                true
            }
            IDM_DO_STRUCT => {
                self.open_dialog(IDD_TSTRUCFORM);
                true
            }
            IDM_DOARRAY => {
                self.output_log
                    .push(format!("Created array at {:08X}", self.cursor_ea));
                self.sync_status_bar();
                true
            }
            IDM_DEL_WATCH => {
                self.output_log.push("Deleted debugger watch".to_string());
                self.sync_status_bar();
                true
            }
            other => {
                if let Some(label) = find_ida_menu_label(MENU_TIDAWINDOW_MAINMENU1, other) {
                    let clean = label.replace('&', "");
                    let entry = if clean.is_empty() {
                        format!("Menu command {other}")
                    } else {
                        format!("Menu: {clean}")
                    };
                    self.output_log.push(entry);
                    self.sync_status_bar();
                    true
                } else {
                    false
                }
            }
        }
    }

    fn switch_tab(&mut self, tab: IdaViewTab) -> bool {
        self.active_tab = tab;
        self.list_scroll_row = 0;
        self.dialog_tree
            .set_dlg_item_text(IDC_IDA_TABCONTROL1, tab.title());
        self.pending_actions.push(IdaAction::SwitchTab(tab));
        self.sync_status_bar();
        true
    }

    /// Dispatches a keyboard accelerator lookup through `ACCEL_MAIN` into `wm_command`.
    pub fn wm_accel(&mut self, virt: u16, key: u16) -> bool {
        if let Some(accel) = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)
        {
            return self.wm_command(accel.cmd as u32, 1);
        }
        false
    }

    /// Dispatches `WM_NOTIFY` (tab selection changes and list double-click navigation).
    pub fn wm_notify(&mut self, control_id: u32, notify_code: u32, param: usize) -> bool {
        match (control_id, notify_code) {
            (IDC_IDA_TABCONTROL1, TCN_SELCHANGE) => {
                if let Some(tab) = IdaViewTab::from_index(param) {
                    return self.switch_tab(tab);
                }
                false
            }
            (_, NM_DBLCLK) | (_, LVN_ITEMACTIVATE) => {
                match self.active_tab {
                    IdaViewTab::Functions if param < self.functions.len() => {
                        return self.select_function(param);
                    }
                    IdaViewTab::Imports if param < self.imports.len() => {
                        return self.select_import(param);
                    }
                    IdaViewTab::Exports if param < self.exports.len() => {
                        return self.select_export(param);
                    }
                    IdaViewTab::Strings if param < self.strings.len() => {
                        return self.select_string(param);
                    }
                    _ => {}
                }
                let target_ea = PE_IMAGE_BASE.wrapping_add((param as u32).wrapping_mul(0x10));
                self.jump_to(target_ea);
                true
            }
            _ => false,
        }
    }

    /// Handles keyboard navigation (arrow keys, PageUp/Down, Tab switching, Space graph toggle, Enter).
    pub fn wm_keydown(&mut self, vk: u16, shift: bool, ctrl: bool, alt: bool) -> bool {
        let mut virt = FVIRTKEY;
        if shift {
            virt |= FSHIFT;
        }
        if ctrl {
            virt |= FCONTROL;
        }
        if alt {
            virt |= FALT;
        }
        if self.wm_accel(virt, vk) {
            return true;
        }

        const VK_LEFT: u16 = 0x25;
        const VK_UP: u16 = 0x26;
        const VK_RIGHT: u16 = 0x27;
        const VK_DOWN: u16 = 0x28;
        const VK_PRIOR: u16 = 0x21;
        const VK_NEXT: u16 = 0x22;

        match self.active_tab {
            IdaViewTab::Disassembly => match vk {
                VK_UP => self.step_disasm_cursor(-1),
                VK_DOWN => self.step_disasm_cursor(1),
                VK_PRIOR => self.step_disasm_cursor(-8),
                VK_NEXT => self.step_disasm_cursor(8),
                _ => false,
            },
            IdaViewTab::HexView => match vk {
                VK_LEFT => {
                    if self.cursor_ea > self.hex_base_ea {
                        self.jump_to(self.cursor_ea - 1);
                        true
                    } else {
                        false
                    }
                }
                VK_RIGHT => {
                    let max_ea = self.hex_base_ea + self.hex_bytes.len().saturating_sub(1) as u32;
                    if self.cursor_ea < max_ea {
                        self.jump_to(self.cursor_ea + 1);
                        true
                    } else {
                        false
                    }
                }
                VK_UP => {
                    if self.cursor_ea >= self.hex_base_ea + 16 {
                        self.jump_to(self.cursor_ea - 16);
                        true
                    } else {
                        false
                    }
                }
                VK_DOWN => {
                    let max_ea = self.hex_base_ea + self.hex_bytes.len().saturating_sub(1) as u32;
                    if self.cursor_ea + 16 <= max_ea {
                        self.jump_to(self.cursor_ea + 16);
                        true
                    } else {
                        false
                    }
                }
                _ => false,
            },
            IdaViewTab::Functions => match vk {
                VK_UP if self.selected_function_idx > 0 => {
                    self.selected_function_idx -= 1;
                    true
                }
                VK_DOWN if self.selected_function_idx + 1 < self.functions.len() => {
                    self.selected_function_idx += 1;
                    true
                }
                _ => false,
            },
            IdaViewTab::Imports => match vk {
                VK_UP if self.selected_import_idx > 0 => {
                    self.selected_import_idx -= 1;
                    true
                }
                VK_DOWN if self.selected_import_idx + 1 < self.imports.len() => {
                    self.selected_import_idx += 1;
                    true
                }
                _ => false,
            },
            IdaViewTab::Exports => match vk {
                VK_UP if self.selected_export_idx > 0 => {
                    self.selected_export_idx -= 1;
                    true
                }
                VK_DOWN if self.selected_export_idx + 1 < self.exports.len() => {
                    self.selected_export_idx += 1;
                    true
                }
                _ => false,
            },
            IdaViewTab::Strings => match vk {
                VK_UP if self.selected_string_idx > 0 => {
                    self.selected_string_idx -= 1;
                    true
                }
                VK_DOWN if self.selected_string_idx + 1 < self.strings.len() => {
                    self.selected_string_idx += 1;
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    fn step_disasm_cursor(&mut self, delta: isize) -> bool {
        if self.disasm_lines.is_empty() {
            return false;
        }
        let cur = self
            .disasm_lines
            .iter()
            .position(|l| l.ea == self.cursor_ea)
            .unwrap_or(0);
        let next = (cur as isize + delta).clamp(0, (self.disasm_lines.len() - 1) as isize) as usize;
        let ea = self.disasm_lines[next].ea;
        self.cursor_ea = ea;
        self.sync_selection_to_cursor();
        self.sync_status_bar();
        true
    }

    /// Scrolls the active view vertically by wheel delta (positive = up, negative = down).
    pub fn wm_mousewheel(&mut self, delta: i32) -> bool {
        let step = if delta > 0 { -3isize } else { 3isize };
        match self.active_tab {
            IdaViewTab::Disassembly => {
                if self.graph_mode {
                    self.graph_pan_y = (self.graph_pan_y - step as i32 * 10).clamp(-400, 200);
                } else {
                    let max_scroll = self.disasm_lines.len().saturating_sub(1);
                    self.disasm_scroll_line =
                        (self.disasm_scroll_line as isize + step).clamp(0, max_scroll as isize)
                            as usize;
                }
                true
            }
            IdaViewTab::HexView => {
                let total_rows = (self.hex_bytes.len() + 15) / 16;
                let max_scroll = total_rows.saturating_sub(1);
                self.hex_scroll_row =
                    (self.hex_scroll_row as isize + step).clamp(0, max_scroll as isize) as usize;
                true
            }
            _ => {
                self.list_scroll_row =
                    (self.list_scroll_row as isize + step).max(0) as usize;
                true
            }
        }
    }

    fn compute_layout(&self, width: u32, height: u32) -> IdaLayoutMetrics {
        let w = width.max(1) as i32;
        let h = height.max(1) as i32;
        let menu_h = 19;
        let toolbar_h = 26;
        let navband_h = 16;
        let status_h = 20;
        let top_y = menu_h + toolbar_h + navband_h;
        let avail_h = (h - top_y - status_h).max(40);
        let output_h = if avail_h >= 180 { 68 } else { 36 };
        let main_h = (avail_h - output_h).max(32);

        let sidebar_w = if self.show_functions_sidebar && w >= 480 {
            168
        } else {
            0
        };
        let sidebar_rect = if sidebar_w > 0 {
            Some(PxRect {
                x: 0,
                y: top_y,
                w: sidebar_w,
                h: main_h,
            })
        } else {
            None
        };
        let right_x = sidebar_w;
        let right_w = (w - right_x).max(40);
        let tab_h = 22;
        let workspace_rect = PxRect {
            x: right_x,
            y: top_y + tab_h,
            w: right_w,
            h: (main_h - tab_h).max(20),
        };
        IdaLayoutMetrics {
            menu_rect: PxRect { x: 0, y: 0, w, h: menu_h },
            toolbar_rect: PxRect { x: 0, y: menu_h, w, h: toolbar_h },
            navband_rect: PxRect { x: 0, y: menu_h + toolbar_h, w, h: navband_h },
            sidebar_rect,
            tab_rect: PxRect { x: right_x, y: top_y, w: right_w, h: tab_h },
            workspace_rect,
            output_rect: PxRect { x: 0, y: top_y + main_h, w, h: output_h },
            status_rect: PxRect { x: 0, y: (h - status_h).max(0), w, h: status_h },
        }
    }

    fn tab_button_rect(&self, layout: &IdaLayoutMetrics, idx: usize) -> PxRect {
        let count = IdaViewTab::ALL.len() as i32;
        let tab_w = (layout.tab_rect.w / count).clamp(52, 88);
        PxRect {
            x: layout.tab_rect.x + idx as i32 * tab_w,
            y: layout.tab_rect.y + 2,
            w: tab_w - 2,
            h: layout.tab_rect.h - 2,
        }
    }

    /// Handles left mouse click in client pixel coordinates.
    pub fn wm_lbutton_down(&mut self, x: i32, y: i32) -> bool {
        if let Some(modal) = &self.active_modal {
            let mw = (modal.client_size.w.max(1) as u32).min(self.client_width);
            let mh = (modal.client_size.h.max(1) as u32).min(self.client_height);
            let ox = ((self.client_width.saturating_sub(mw)) / 2) as i32;
            let oy = ((self.client_height.saturating_sub(mh)) / 2) as i32;
            if let Some(ctrl_id) = modal.hit_test_control(x - ox, y - oy) {
                return self.wm_command(ctrl_id, BN_CLICKED);
            }
            return false;
        }

        let layout = self.compute_layout(self.client_width, self.client_height);

        // Classic Win32 menu bar clicks.
        if layout.menu_rect.contains(x, y) {
            let items: [(&str, u32); 9] = [
                ("File", IDM_OPEN_FUNCTIONS),
                ("Edit", IDM_DOARRAY),
                ("Jump", IDM_RET),
                ("Search", IDM_FIND),
                ("View", IDM_VIEW_GRAPH),
                ("Debugger", IDM_TOGGLE_BPT),
                ("Options", IDM_OPTIONS),
                ("Windows", IDM_OPEN_HEX),
                ("Help", IDM_ABOUT),
            ];
            let mut mx = 6;
            for (label, cmd) in items {
                let mw = (label.len() as i32) * 7 + 16;
                if x >= mx && x < mx + mw {
                    return self.wm_command(cmd, 0);
                }
                mx += mw;
            }
            return true;
        }

        // Toolbar quick actions.
        if layout.toolbar_rect.contains(x, y) {
            let btn_idx = (x - 4) / 56;
            return match btn_idx {
                0 => self.wm_command(IDM_RET, 0),
                1 => self.wm_command(IDM_UNDO_RET, 0),
                2 => self.wm_command(IDM_VIEW_GRAPH, 0),
                3 => self.wm_command(IDM_TOGGLE_BPT, 0),
                4 => self.wm_command(IDM_OPEN_HEX, 0),
                5 => self.wm_command(IDM_OPEN_IMPORTS, 0),
                6 => self.wm_command(IDM_OPEN_EXPORTS, 0),
                7 => self.wm_command(IDM_OPEN_STRINGS, 0),
                8 => {
                    self.show_functions_sidebar = !self.show_functions_sidebar;
                    true
                }
                _ => false,
            };
        }

        // Navigation band jump.
        if layout.navband_rect.contains(x, y) && !self.hex_bytes.is_empty() {
            let rel = ((x - layout.navband_rect.x).max(0) as u64)
                * (self.hex_bytes.len() as u64)
                / (layout.navband_rect.w.max(1) as u64);
            let target = self.hex_base_ea.wrapping_add(rel as u32);
            self.jump_to(target);
            return true;
        }

        // Docked Functions sidebar click.
        if let Some(sb) = layout.sidebar_rect {
            if sb.contains(x, y) {
                let row_y = y - (sb.y + 34);
                if row_y >= 0 {
                    let idx = (row_y / 16) as usize;
                    if idx < self.functions.len() {
                        return self.select_function(idx);
                    }
                }
                return true;
            }
        }

        // Tab strip click.
        if layout.tab_rect.contains(x, y) {
            for (idx, tab) in IdaViewTab::ALL.iter().copied().enumerate() {
                if self.tab_button_rect(&layout, idx).contains(x, y) {
                    return self.switch_tab(tab);
                }
            }
        }

        // Workspace click.
        if layout.workspace_rect.contains(x, y) {
            let wy = y - layout.workspace_rect.y;
            let wx = x - layout.workspace_rect.x;
            match self.active_tab {
                IdaViewTab::Disassembly => {
                    if self.graph_mode {
                        let (nodes, _) = self.current_function_graph();
                        for node in nodes {
                            if node.rect.contains(wx, wy) {
                                self.jump_to(node.start_ea);
                                return true;
                            }
                        }
                    } else if wy >= 18 {
                        let idx = self.disasm_scroll_line + ((wy - 18) / 15) as usize;
                        if let Some(line) = self.disasm_lines.get(idx) {
                            let ea = line.ea;
                            self.cursor_ea = ea;
                            self.sync_selection_to_cursor();
                            self.sync_status_bar();
                            return true;
                        }
                    }
                }
                IdaViewTab::HexView => {
                    if wy >= 20 {
                        let row = self.hex_scroll_row + ((wy - 20) / 15) as usize;
                        let col = if wx >= 78 {
                            ((wx - 78) / 18).clamp(0, 15) as usize
                        } else {
                            0
                        };
                        let off = row * 16 + col;
                        if off < self.hex_bytes.len() {
                            self.jump_to(self.hex_base_ea + off as u32);
                            return true;
                        }
                    }
                }
                IdaViewTab::Functions => {
                    if wy >= 20 {
                        let idx = self.list_scroll_row + ((wy - 20) / 16) as usize;
                        if idx < self.functions.len() {
                            self.selected_function_idx = idx;
                            return true;
                        }
                    }
                }
                IdaViewTab::Imports => {
                    if wy >= 20 {
                        let idx = self.list_scroll_row + ((wy - 20) / 16) as usize;
                        if idx < self.imports.len() {
                            self.selected_import_idx = idx;
                            return true;
                        }
                    }
                }
                IdaViewTab::Exports => {
                    if wy >= 20 {
                        let idx = self.list_scroll_row + ((wy - 20) / 16) as usize;
                        if idx < self.exports.len() {
                            self.selected_export_idx = idx;
                            return true;
                        }
                    }
                }
                IdaViewTab::Strings => {
                    if wy >= 20 {
                        let idx = self.list_scroll_row + ((wy - 20) / 16) as usize;
                        if idx < self.strings.len() {
                            self.selected_string_idx = idx;
                            return true;
                        }
                    }
                }
                _ => {}
            }
        }
        false
    }

    /// Handles left double-click to follow jump targets or open selected Functions/Imports/Exports/Strings.
    pub fn wm_lbutton_dblclk(&mut self, x: i32, y: i32) -> bool {
        let layout = self.compute_layout(self.client_width, self.client_height);
        if layout.workspace_rect.contains(x, y) {
            let wy = y - layout.workspace_rect.y;
            match self.active_tab {
                IdaViewTab::Disassembly if !self.graph_mode && wy >= 18 => {
                    let idx = self.disasm_scroll_line + ((wy - 18) / 15) as usize;
                    if let Some(target) = self.disasm_lines.get(idx).and_then(|l| l.target_ea) {
                        self.jump_to(target);
                        return true;
                    }
                }
                IdaViewTab::Functions if wy >= 20 => {
                    let idx = self.list_scroll_row + ((wy - 20) / 16) as usize;
                    return self.select_function(idx);
                }
                IdaViewTab::Imports if wy >= 20 => {
                    let idx = self.list_scroll_row + ((wy - 20) / 16) as usize;
                    return self.select_import(idx);
                }
                IdaViewTab::Exports if wy >= 20 => {
                    let idx = self.list_scroll_row + ((wy - 20) / 16) as usize;
                    return self.select_export(idx);
                }
                IdaViewTab::Strings if wy >= 20 => {
                    let idx = self.list_scroll_row + ((wy - 20) / 16) as usize;
                    return self.select_string(idx);
                }
                _ => {}
            }
        }
        self.wm_lbutton_down(x, y)
    }

    /// Reflows the `TIDAWINDOW` client layout (`ToolBar`, `TabControl1`, `DragFile`, `Splitter1`, `Panel1`, `StatusBar1`).
    pub fn wm_size(&mut self, width: u32, height: u32) {
        self.client_width = width.max(1);
        self.client_height = height.max(1);
        let w = self.client_width as i32;
        let h = self.client_height as i32;
        self.dialog_tree.client_size = PxRect { x: 0, y: 0, w, h };

        let toolbar_h = 64.min(h / 4);
        let tab_h = 24;
        let status_h = 20;
        let panel_h = 110.min((h - toolbar_h - tab_h - status_h).max(24) / 3);
        let splitter_h = 3;
        let drag_y = toolbar_h + tab_h;
        let drag_h = (h - drag_y - splitter_h - panel_h).max(20);
        let splitter_y = drag_y + drag_h;
        let panel_y = splitter_y + splitter_h;

        for child in &mut self.dialog_tree.children {
            match child.control_id {
                IDC_IDA_TOOLBAR => {
                    child.rect = PxRect {
                        x: 0,
                        y: 0,
                        w,
                        h: toolbar_h,
                    };
                }
                IDC_IDA_TABCONTROL1 => {
                    child.rect = PxRect {
                        x: 0,
                        y: toolbar_h,
                        w,
                        h: tab_h,
                    };
                }
                IDC_IDA_DRAGFILE => {
                    child.rect = PxRect {
                        x: 0,
                        y: drag_y,
                        w,
                        h: drag_h,
                    };
                }
                IDC_IDA_SPLITTER1 => {
                    child.rect = PxRect {
                        x: 0,
                        y: splitter_y,
                        w,
                        h: splitter_h,
                    };
                }
                IDC_IDA_PANEL1 => {
                    child.rect = PxRect {
                        x: 0,
                        y: panel_y,
                        w,
                        h: panel_h,
                    };
                }
                IDC_IDA_STATUSBAR1 => {
                    child.rect = PxRect {
                        x: 0,
                        y: (h - status_h).max(0),
                        w,
                        h: status_h,
                    };
                }
                _ => {}
            }
        }
    }

    /// Renders the live IDA Free 5.0 workspace (plus any active modal dialog) into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let win_bg = [0xD4, 0xD0, 0xC8, 0xFF];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&win_bg);
        }

        let layout = self.compute_layout(width.max(1), height.max(1));

        // 1. Classic Win32 menu bar.
        ida_fill_rect(&mut buf, w, h, layout.menu_rect, [0xD4, 0xD0, 0xC8, 0xFF]);
        ida_hline(&mut buf, w, h, 0, layout.menu_rect.w, layout.menu_rect.h - 1, [0x80, 0x80, 0x80, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            6,
            4,
            "File   Edit   Jump   Search   View   Debugger   Options   Windows   Help",
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(11.0),
            layout.menu_rect.w - 4,
        );

        // 2. Toolbar with interactive action buttons.
        ida_fill_rect(&mut buf, w, h, layout.toolbar_rect, [0xD4, 0xD0, 0xC8, 0xFF]);
        ida_hline(
            &mut buf,
            w,
            h,
            0,
            layout.toolbar_rect.w,
            layout.toolbar_rect.y + layout.toolbar_rect.h - 1,
            [0x80, 0x80, 0x80, 0xFF],
        );
        let graph_label = if self.graph_mode { "Text" } else { "Graph" };
        let tb_items = [
            "Back",
            "Fwd",
            graph_label,
            "Bpt",
            "Hex",
            "Imps",
            "Exps",
            "Strs",
            "Funcs",
        ];
        for (i, label) in tb_items.iter().enumerate() {
            let bx = 4 + (i as i32) * 56;
            if bx + 52 > layout.toolbar_rect.w {
                break;
            }
            let r = PxRect {
                x: bx,
                y: layout.toolbar_rect.y + 3,
                w: 52,
                h: layout.toolbar_rect.h - 6,
            };
            let pressed = (i == 2 && self.graph_mode)
                || (i == 4 && self.active_tab == IdaViewTab::HexView)
                || (i == 5 && self.active_tab == IdaViewTab::Imports)
                || (i == 6 && self.active_tab == IdaViewTab::Exports)
                || (i == 7 && self.active_tab == IdaViewTab::Strings)
                || (i == 8 && self.show_functions_sidebar);
            ida_fill_rect(
                &mut buf,
                w,
                h,
                r,
                if pressed {
                    [0xE6, 0xE2, 0xDA, 0xFF]
                } else {
                    [0xD4, 0xD0, 0xC8, 0xFF]
                },
            );
            ida_bevel(&mut buf, w, h, r, !pressed);
            draw_text_rgba32(
                &mut buf,
                w,
                r.x + 8,
                r.y + 4,
                label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                r.x + r.w - 2,
            );
        }

        // 3. IDA Navigation Band (segment color map + current EA marker).
        let nb = layout.navband_rect;
        ida_fill_rect(&mut buf, w, h, nb, [0xA0, 0xA0, 0xA0, 0xFF]);
        let code_w = (nb.w * 55) / 100;
        let lib_w = (nb.w * 15) / 100;
        let data_w = (nb.w * 20) / 100;
        ida_fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: nb.x + 1, y: nb.y + 2, w: code_w, h: nb.h - 4 },
            [0x33, 0x66, 0xCC, 0xFF],
        );
        ida_fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: nb.x + 1 + code_w, y: nb.y + 2, w: lib_w, h: nb.h - 4 },
            [0x33, 0xAA, 0xCC, 0xFF],
        );
        ida_fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: nb.x + 1 + code_w + lib_w, y: nb.y + 2, w: data_w, h: nb.h - 4 },
            [0xB8, 0x9C, 0x48, 0xFF],
        );
        if !self.hex_bytes.is_empty() {
            let off = self.cursor_ea.saturating_sub(self.hex_base_ea) as u64;
            let clamped = off.min(self.hex_bytes.len() as u64);
            let mx = nb.x + 1 + ((clamped * (nb.w.saturating_sub(2) as u64)) / (self.hex_bytes.len() as u64)) as i32;
            ida_fill_rect(
                &mut buf,
                w,
                h,
                PxRect { x: mx - 1, y: nb.y + 1, w: 3, h: nb.h - 2 },
                [0xFF, 0xEE, 0x00, 0xFF],
            );
        }
        ida_bevel(&mut buf, w, h, nb, false);

        // 4. Docked Functions Window sidebar.
        if let Some(sb) = layout.sidebar_rect {
            ida_fill_rect(&mut buf, w, h, sb, [0xFF, 0xFF, 0xFF, 0xFF]);
            ida_bevel(&mut buf, w, h, sb, false);
            let cap = PxRect { x: sb.x + 2, y: sb.y + 2, w: sb.w - 4, h: 16 };
            ida_fill_rect(&mut buf, w, h, cap, [0x0A, 0x24, 0x6A, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                cap.x + 4,
                cap.y + 2,
                "Functions window",
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::bold(11.0),
                cap.x + cap.w - 2,
            );
            let hdr = PxRect { x: sb.x + 2, y: sb.y + 18, w: sb.w - 4, h: 16 };
            ida_fill_rect(&mut buf, w, h, hdr, [0xD4, 0xD0, 0xC8, 0xFF]);
            ida_bevel(&mut buf, w, h, hdr, true);
            draw_text_rgba32(
                &mut buf,
                w,
                hdr.x + 4,
                hdr.y + 2,
                "Function       Start",
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                hdr.x + hdr.w - 2,
            );
            for (idx, func) in self.functions.iter().enumerate() {
                let ry = sb.y + 34 + (idx as i32) * 16;
                if ry + 15 > sb.y + sb.h - 2 {
                    break;
                }
                let row_rect = PxRect { x: sb.x + 2, y: ry, w: sb.w - 4, h: 15 };
                let selected = idx == self.selected_function_idx;
                if selected {
                    ida_fill_rect(&mut buf, w, h, row_rect, [0x0A, 0x24, 0x6A, 0xFF]);
                }
                let fg = if selected {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0x00, 0x00, 0x80, 0xFF]
                };
                let line = format!("{:<13} {:06X}", func.name, func.start_ea & 0xFF_FFFF);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    row_rect.x + 3,
                    row_rect.y + 2,
                    &line,
                    fg,
                    TextStyle::mono(10.0),
                    row_rect.x + row_rect.w - 2,
                );
            }
        }

        // 5. Tab Strip.
        ida_fill_rect(&mut buf, w, h, layout.tab_rect, [0xD4, 0xD0, 0xC8, 0xFF]);
        for (idx, tab) in IdaViewTab::ALL.iter().copied().enumerate() {
            let tr = self.tab_button_rect(&layout, idx);
            let active = tab == self.active_tab;
            ida_fill_rect(
                &mut buf,
                w,
                h,
                tr,
                if active {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0xC8, 0xC4, 0xBC, 0xFF]
                },
            );
            ida_bevel(&mut buf, w, h, tr, true);
            let tab_label = match tab {
                IdaViewTab::HexView => "Hex View-1",
                other => other.title(),
            };
            draw_text_rgba32(
                &mut buf,
                w,
                tr.x + 4,
                tr.y + 4,
                tab_label,
                if active {
                    [0x0A, 0x24, 0x6A, 0xFF]
                } else {
                    [0x20, 0x20, 0x20, 0xFF]
                },
                if active {
                    TextStyle::bold(10.0)
                } else {
                    TextStyle::regular(10.0)
                },
                tr.x + tr.w - 2,
            );
        }

        // 6. Active Workspace Pane.
        let ws = layout.workspace_rect;
        ida_fill_rect(&mut buf, w, h, ws, [0xFF, 0xFF, 0xFF, 0xFF]);
        ida_bevel(&mut buf, w, h, ws, false);
        match self.active_tab {
            IdaViewTab::Disassembly => {
                if self.graph_mode {
                    self.render_graph_view(&mut buf, w, h, ws);
                } else {
                    self.render_disasm_text_view(&mut buf, w, h, ws);
                }
            }
            IdaViewTab::HexView => self.render_hex_view(&mut buf, w, h, ws),
            IdaViewTab::Functions => self.render_functions_tab(&mut buf, w, h, ws),
            IdaViewTab::Imports => self.render_imports_tab(&mut buf, w, h, ws),
            IdaViewTab::Exports => self.render_exports_tab(&mut buf, w, h, ws),
            IdaViewTab::Strings => self.render_strings_tab(&mut buf, w, h, ws),
            IdaViewTab::Structures => self.render_structures_tab(&mut buf, w, h, ws),
            IdaViewTab::Enums => self.render_enums_tab(&mut buf, w, h, ws),
        }

        // 7. Output Window panel.
        let out = layout.output_rect;
        ida_fill_rect(&mut buf, w, h, out, [0xFF, 0xFF, 0xFF, 0xFF]);
        ida_bevel(&mut buf, w, h, out, false);
        let out_hdr = PxRect { x: out.x + 2, y: out.y + 2, w: out.w - 4, h: 14 };
        ida_fill_rect(&mut buf, w, h, out_hdr, [0xD4, 0xD0, 0xC8, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            out_hdr.x + 4,
            out_hdr.y + 1,
            "Output window",
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::bold(10.0),
            out_hdr.x + out_hdr.w - 2,
        );
        let max_lines = ((out.h - 18) / 13).max(1) as usize;
        let start_log = self.output_log.len().saturating_sub(max_lines);
        for (i, msg) in self.output_log[start_log..].iter().enumerate() {
            draw_text_rgba32(
                &mut buf,
                w,
                out.x + 6,
                out.y + 18 + (i as i32) * 13,
                msg,
                [0x10, 0x10, 0x10, 0xFF],
                TextStyle::mono(10.0),
                out.x + out.w - 4,
            );
        }

        // 8. Status Bar.
        let st = layout.status_rect;
        ida_fill_rect(&mut buf, w, h, st, [0xD4, 0xD0, 0xC8, 0xFF]);
        ida_bevel(&mut buf, w, h, st, false);
        let status_text = self
            .dialog_tree
            .get_dlg_item_text(IDC_IDA_STATUSBAR1)
            .unwrap_or("AU: idle");
        let dbg_str = match self.debugger_state {
            DebuggerState::Idle => "DBG: idle",
            DebuggerState::Running => "DBG: running",
            DebuggerState::Paused => "DBG: paused",
        };
        let full_status = format!(
            "{} | {} | BPT: {}",
            status_text,
            dbg_str,
            self.breakpoints.len()
        );
        draw_text_rgba32(
            &mut buf,
            w,
            st.x + 6,
            st.y + 4,
            &full_status,
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(11.0),
            st.x + st.w - 6,
        );

        // 9. Active modal dialog overlay.
        if let Some(modal) = &self.active_modal {
            let mw = (modal.client_size.w.max(1) as u32).min(width.max(1));
            let mh = (modal.client_size.h.max(1) as u32).min(height.max(1));
            let modal_buf = modal.render_rgba32(mw, mh, [0xEC, 0xE9, 0xD8, 0xFF]);
            let ox = ((width.max(1) - mw) / 2) as usize;
            let oy = ((height.max(1) - mh) / 2) as usize;
            let mstride = mw as usize;
            for y in 0..mh as usize {
                let dst_row = (oy + y) * w * 4;
                let src_row = y * mstride * 4;
                let dst_start = dst_row + ox * 4;
                let len = mstride * 4;
                buf[dst_start..dst_start + len]
                    .copy_from_slice(&modal_buf[src_row..src_row + len]);
            }
        }
        buf
    }

    fn render_disasm_text_view(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        let hdr = PxRect { x: ws.x + 2, y: ws.y + 2, w: ws.w - 4, h: 16 };
        ida_fill_rect(buf, w, h, hdr, [0xEC, 0xE9, 0xD8, 0xFF]);
        let func_name = self
            .current_function()
            .map(|f| f.name.as_str())
            .unwrap_or("unknown");
        let banner = format!("IDA View-A [Text] - {} (Space: Graph View)", func_name);
        draw_text_rgba32(
            buf,
            w,
            hdr.x + 4,
            hdr.y + 2,
            &banner,
            [0x00, 0x00, 0x80, 0xFF],
            TextStyle::bold(10.0),
            hdr.x + hdr.w - 4,
        );

        let visible_rows = ((ws.h - 20) / 15).max(1) as usize;
        for (slot, line) in self
            .disasm_lines
            .iter()
            .skip(self.disasm_scroll_line)
            .take(visible_rows)
            .enumerate()
        {
            let ry = ws.y + 19 + (slot as i32) * 15;
            let is_cur = line.ea == self.cursor_ea;
            let has_bpt = self.breakpoints.contains(&line.ea);
            if has_bpt {
                ida_fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: ws.x + 2, y: ry, w: ws.w - 4, h: 14 },
                    [0xFF, 0xD6, 0xD6, 0xFF],
                );
                ida_fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: ws.x + 4, y: ry + 3, w: 8, h: 8 },
                    [0xCC, 0x00, 0x00, 0xFF],
                );
            } else if is_cur {
                ida_fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: ws.x + 2, y: ry, w: ws.w - 4, h: 14 },
                    [0xFF, 0xFF, 0xC4, 0xFF],
                );
            }

            let addr_str = format!("{}:{:08X}", line.segment, line.ea);
            draw_text_rgba32(
                buf,
                w,
                ws.x + 16,
                ry + 2,
                &addr_str,
                [0x00, 0x00, 0x80, 0xFF],
                TextStyle::mono(10.0),
                ws.x + ws.w - 4,
            );

            let mnem_col = if line.is_data {
                [0x80, 0x40, 0x00, 0xFF]
            } else if line.target_ea.is_some() {
                [0x00, 0x00, 0xCC, 0xFF]
            } else {
                [0x00, 0x00, 0x80, 0xFF]
            };
            let inst_str = if let Some(lbl) = &line.label {
                format!("{:<10} {:<6} {}", lbl, line.mnemonic, line.operands)
            } else {
                format!("           {:<6} {}", line.mnemonic, line.operands)
            };
            draw_text_rgba32(
                buf,
                w,
                ws.x + 112,
                ry + 2,
                &inst_str,
                mnem_col,
                TextStyle::mono(10.0),
                ws.x + ws.w - 4,
            );

            if !line.comment.is_empty() && ws.w > 340 {
                draw_text_rgba32(
                    buf,
                    w,
                    ws.x + 310,
                    ry + 2,
                    &line.comment,
                    [0x00, 0x64, 0x00, 0xFF],
                    TextStyle::mono(10.0),
                    ws.x + ws.w - 4,
                );
            }
        }
    }

    fn render_graph_view(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        ida_fill_rect(
            buf,
            w,
            h,
            PxRect { x: ws.x + 2, y: ws.y + 2, w: ws.w - 4, h: ws.h - 4 },
            [0xE8, 0xEC, 0xF2, 0xFF],
        );
        let hdr = PxRect { x: ws.x + 2, y: ws.y + 2, w: ws.w - 4, h: 16 };
        ida_fill_rect(buf, w, h, hdr, [0xD8, 0xE2, 0xEE, 0xFF]);
        let func_name = self
            .current_function()
            .map(|f| f.name.as_str())
            .unwrap_or("unknown");
        let banner = format!(
            "IDA View-A [Graph {}%] - {} (Space: Text View)",
            self.graph_zoom_pct, func_name
        );
        draw_text_rgba32(
            buf,
            w,
            hdr.x + 4,
            hdr.y + 2,
            &banner,
            [0x0A, 0x24, 0x6A, 0xFF],
            TextStyle::bold(10.0),
            hdr.x + hdr.w - 4,
        );

        let (nodes, edges) = self.current_function_graph();
        // Draw CFG edges first so nodes sit cleanly on top.
        for edge in &edges {
            let Some(src) = nodes.iter().find(|n| n.block_id == edge.from_block) else {
                continue;
            };
            let Some(dst) = nodes.iter().find(|n| n.block_id == edge.to_block) else {
                continue;
            };
            let col = match edge.kind {
                IdaEdgeKind::TrueBranch => [0x00, 0x88, 0x00, 0xFF],
                IdaEdgeKind::FalseBranch => [0xCC, 0x00, 0x00, 0xFF],
                IdaEdgeKind::Unconditional => [0x00, 0x00, 0xCC, 0xFF],
            };
            let sx = ws.x + src.rect.x + src.rect.w / 2;
            let sy = ws.y + 18 + src.rect.y + src.rect.h;
            let dx = ws.x + dst.rect.x + dst.rect.w / 2;
            let dy = ws.y + 18 + dst.rect.y;
            let mid_y = (sy + dy) / 2;
            ida_vline_clipped(buf, w, h, ws, sx, sy, mid_y, col);
            ida_hline_clipped(buf, w, h, ws, sx.min(dx), sx.max(dx), mid_y, col);
            ida_vline_clipped(buf, w, h, ws, dx, mid_y, dy, col);
        }

        // Draw basic block boxes.
        for node in &nodes {
            let nr = PxRect {
                x: ws.x + node.rect.x,
                y: ws.y + 18 + node.rect.y,
                w: node.rect.w,
                h: node.rect.h,
            };
            if nr.x + nr.w < ws.x || nr.y + nr.h < ws.y || nr.x >= ws.x + ws.w || nr.y >= ws.y + ws.h {
                continue;
            }
            // Drop shadow.
            ida_fill_rect_clipped(
                buf,
                w,
                h,
                ws,
                PxRect { x: nr.x + 3, y: nr.y + 3, w: nr.w, h: nr.h },
                [0xB0, 0xB8, 0xC4, 0xFF],
            );
            // Node body.
            ida_fill_rect_clipped(buf, w, h, ws, nr, [0xFF, 0xFF, 0xFF, 0xFF]);
            let contains_cur = self.cursor_ea >= node.start_ea && self.cursor_ea < node.end_ea;
            let title_bg = if contains_cur {
                [0x2B, 0x5B, 0x84, 0xFF]
            } else {
                [0xB8, 0xC8, 0xDC, 0xFF]
            };
            let title_fg = if contains_cur {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x00, 0x00, 0x40, 0xFF]
            };
            ida_fill_rect_clipped(
                buf,
                w,
                h,
                ws,
                PxRect { x: nr.x + 1, y: nr.y + 1, w: nr.w - 2, h: 16 },
                title_bg,
            );
            draw_text_rgba32(
                buf,
                w,
                nr.x + 5,
                nr.y + 3,
                &node.title,
                title_fg,
                TextStyle::bold(10.0),
                (nr.x + nr.w - 4).min(ws.x + ws.w - 4),
            );
            for (slot, &line_idx) in node.line_indices.iter().enumerate() {
                let line = &self.disasm_lines[line_idx];
                let ly = nr.y + 20 + (slot as i32) * 14;
                if ly + 12 >= ws.y + ws.h - 2 {
                    break;
                }
                if line.ea == self.cursor_ea {
                    ida_fill_rect_clipped(
                        buf,
                        w,
                        h,
                        ws,
                        PxRect { x: nr.x + 2, y: ly - 1, w: nr.w - 4, h: 13 },
                        [0xFF, 0xFF, 0xB0, 0xFF],
                    );
                }
                let text = format!("{:<5} {}", line.mnemonic, line.operands);
                draw_text_rgba32(
                    buf,
                    w,
                    nr.x + 6,
                    ly,
                    &text,
                    [0x00, 0x00, 0x80, 0xFF],
                    TextStyle::mono(10.0),
                    (nr.x + nr.w - 4).min(ws.x + ws.w - 4),
                );
            }
        }
    }

    fn render_hex_view(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        let hdr = PxRect { x: ws.x + 2, y: ws.y + 2, w: ws.w - 4, h: 18 };
        ida_fill_rect(buf, w, h, hdr, [0xEC, 0xE9, 0xD8, 0xFF]);
        let title = format!(
            "Hex View-1  Cursor: 0x{:08X}  {}",
            self.cursor_ea,
            if self.hex_sync_with_disasm {
                "[Synced with IDA View-A]"
            } else {
                "[Unsynced]"
            }
        );
        draw_text_rgba32(
            buf,
            w,
            hdr.x + 4,
            hdr.y + 3,
            &title,
            [0x00, 0x00, 0x80, 0xFF],
            TextStyle::bold(10.0),
            hdr.x + hdr.w - 4,
        );

        let total_rows = (self.hex_bytes.len() + 15) / 16;
        let visible_rows = ((ws.h - 22) / 15).max(1) as usize;
        for slot in 0..visible_rows {
            let row = self.hex_scroll_row + slot;
            if row >= total_rows {
                break;
            }
            let row_ea = self.hex_base_ea + (row as u32) * 16;
            let ry = ws.y + 22 + (slot as i32) * 15;
            let addr = format!("{:08X}", row_ea);
            draw_text_rgba32(
                buf,
                w,
                ws.x + 6,
                ry + 2,
                &addr,
                [0x00, 0x00, 0x80, 0xFF],
                TextStyle::mono(10.0),
                ws.x + 70,
            );

            let mut ascii = String::with_capacity(16);
            for col in 0..16 {
                let off = row * 16 + col;
                if off >= self.hex_bytes.len() {
                    break;
                }
                let b = self.hex_bytes[off];
                let byte_ea = self.hex_base_ea + off as u32;
                let bx = ws.x + 74 + (col as i32) * 18 + if col >= 8 { 6 } else { 0 };
                let is_cur = byte_ea == self.cursor_ea;
                if is_cur {
                    ida_fill_rect(
                        buf,
                        w,
                        h,
                        PxRect { x: bx - 1, y: ry, w: 16, h: 14 },
                        [0x0A, 0x24, 0x6A, 0xFF],
                    );
                }
                let hex_str = format!("{:02X}", b);
                draw_text_rgba32(
                    buf,
                    w,
                    bx,
                    ry + 2,
                    &hex_str,
                    if is_cur {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        [0x10, 0x10, 0x10, 0xFF]
                    },
                    TextStyle::mono(10.0),
                    ws.x + ws.w - 4,
                );
                let ch = if (0x20..=0x7E).contains(&b) {
                    b as char
                } else {
                    '.'
                };
                ascii.push(ch);
            }
            let ascii_x = ws.x + 374;
            if ascii_x < ws.x + ws.w - 20 {
                draw_text_rgba32(
                    buf,
                    w,
                    ascii_x,
                    ry + 2,
                    &ascii,
                    [0x00, 0x64, 0x00, 0xFF],
                    TextStyle::mono(10.0),
                    ws.x + ws.w - 4,
                );
            }
        }
    }

    fn render_table_header(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect, cols: &str) {
        let hdr = PxRect { x: ws.x + 2, y: ws.y + 2, w: ws.w - 4, h: 18 };
        ida_fill_rect(buf, w, h, hdr, [0xD4, 0xD0, 0xC8, 0xFF]);
        ida_bevel(buf, w, h, hdr, true);
        draw_text_rgba32(
            buf,
            w,
            hdr.x + 6,
            hdr.y + 3,
            cols,
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::bold(10.0),
            hdr.x + hdr.w - 4,
        );
    }

    fn render_functions_tab(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        self.render_table_header(
            buf,
            w,
            h,
            ws,
            "Function name          Segment   Start      End        Length  Flags",
        );
        let visible = ((ws.h - 22) / 16).max(1) as usize;
        for (slot, func) in self
            .functions
            .iter()
            .skip(self.list_scroll_row)
            .take(visible)
            .enumerate()
        {
            let idx = self.list_scroll_row + slot;
            let ry = ws.y + 22 + (slot as i32) * 16;
            let sel = idx == self.selected_function_idx;
            if sel {
                ida_fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: ws.x + 2, y: ry, w: ws.w - 4, h: 15 },
                    [0x0A, 0x24, 0x6A, 0xFF],
                );
            } else if idx % 2 == 1 {
                ida_fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: ws.x + 2, y: ry, w: ws.w - 4, h: 15 },
                    [0xF6, 0xF8, 0xFC, 0xFF],
                );
            }
            let row = format!(
                "{:<22} {:<9} {:08X}   {:08X}   {:04X}    {}",
                func.name,
                func.segment,
                func.start_ea,
                func.end_ea,
                func.length(),
                func.flags
            );
            draw_text_rgba32(
                buf,
                w,
                ws.x + 6,
                ry + 2,
                &row,
                if sel {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0x00, 0x00, 0x80, 0xFF]
                },
                TextStyle::mono(10.0),
                ws.x + ws.w - 4,
            );
        }
    }

    fn render_imports_tab(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        self.render_table_header(
            buf,
            w,
            h,
            ws,
            "Address    Ordinal  Name                      Library",
        );
        let visible = ((ws.h - 22) / 16).max(1) as usize;
        for (slot, imp) in self
            .imports
            .iter()
            .skip(self.list_scroll_row)
            .take(visible)
            .enumerate()
        {
            let idx = self.list_scroll_row + slot;
            let ry = ws.y + 22 + (slot as i32) * 16;
            let sel = idx == self.selected_import_idx;
            if sel {
                ida_fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: ws.x + 2, y: ry, w: ws.w - 4, h: 15 },
                    [0x0A, 0x24, 0x6A, 0xFF],
                );
            }
            let row = format!(
                "{:08X}   {:04X}     {:<25} {}",
                imp.ea, imp.ordinal, imp.name, imp.library
            );
            draw_text_rgba32(
                buf,
                w,
                ws.x + 6,
                ry + 2,
                &row,
                if sel {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0x80, 0x00, 0x80, 0xFF]
                },
                TextStyle::mono(10.0),
                ws.x + ws.w - 4,
            );
        }
    }

    fn render_exports_tab(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        self.render_table_header(buf, w, h, ws, "Name                      Address    Ordinal");
        let visible = ((ws.h - 22) / 16).max(1) as usize;
        for (slot, exp) in self
            .exports
            .iter()
            .skip(self.list_scroll_row)
            .take(visible)
            .enumerate()
        {
            let idx = self.list_scroll_row + slot;
            let ry = ws.y + 22 + (slot as i32) * 16;
            let sel = idx == self.selected_export_idx;
            if sel {
                ida_fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: ws.x + 2, y: ry, w: ws.w - 4, h: 15 },
                    [0x0A, 0x24, 0x6A, 0xFF],
                );
            }
            let row = format!("{:<25} {:08X}   {}", exp.name, exp.ea, exp.ordinal);
            draw_text_rgba32(
                buf,
                w,
                ws.x + 6,
                ry + 2,
                &row,
                if sel {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0x00, 0x64, 0x00, 0xFF]
                },
                TextStyle::mono(10.0),
                ws.x + ws.w - 4,
            );
        }
    }

    fn render_strings_tab(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        self.render_table_header(
            buf,
            w,
            h,
            ws,
            "Address    Length  Type     String",
        );
        let visible = ((ws.h - 22) / 16).max(1) as usize;
        for (slot, entry) in self
            .strings
            .iter()
            .skip(self.list_scroll_row)
            .take(visible)
            .enumerate()
        {
            let idx = self.list_scroll_row + slot;
            let ry = ws.y + 22 + (slot as i32) * 16;
            let sel = idx == self.selected_string_idx;
            if sel {
                ida_fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: ws.x + 2, y: ry, w: ws.w - 4, h: 15 },
                    [0x0A, 0x24, 0x6A, 0xFF],
                );
            }
            let row = format!(
                "{:08X}   {:04X}    {:<8} \"{}\"",
                entry.ea, entry.length, entry.str_type, entry.value
            );
            draw_text_rgba32(
                buf,
                w,
                ws.x + 6,
                ry + 2,
                &row,
                if sel {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0x00, 0x60, 0x00, 0xFF]
                },
                TextStyle::mono(10.0),
                ws.x + ws.w - 4,
            );
        }
    }

    fn render_structures_tab(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        self.render_table_header(buf, w, h, ws, "Structures (Insert to add, D to define field)");
        let mut y = ws.y + 24;
        for st in &self.structures {
            if y + 14 >= ws.y + ws.h - 2 {
                break;
            }
            let header = format!("{} struc ; (sizeof=0x{:X})", st.name, st.size);
            draw_text_rgba32(
                buf,
                w,
                ws.x + 8,
                y,
                &header,
                [0x00, 0x00, 0x80, 0xFF],
                TextStyle::mono(10.0),
                ws.x + ws.w - 4,
            );
            y += 14;
            for (off, ty, name) in &st.fields {
                if y + 14 >= ws.y + ws.h - 2 {
                    break;
                }
                let line = format!("  +{:02X}  {:<4} {}", off, ty, name);
                draw_text_rgba32(
                    buf,
                    w,
                    ws.x + 12,
                    y,
                    &line,
                    [0x20, 0x20, 0x20, 0xFF],
                    TextStyle::mono(10.0),
                    ws.x + ws.w - 4,
                );
                y += 14;
            }
            y += 4;
        }
    }

    fn render_enums_tab(&self, buf: &mut [u8], w: usize, h: usize, ws: PxRect) {
        self.render_table_header(buf, w, h, ws, "Enums (Insert to add enum)");
        let mut y = ws.y + 24;
        for en in &self.enums {
            if y + 14 >= ws.y + ws.h - 2 {
                break;
            }
            let header = format!("enum {}", en.name);
            draw_text_rgba32(
                buf,
                w,
                ws.x + 8,
                y,
                &header,
                [0x00, 0x00, 0x80, 0xFF],
                TextStyle::mono(10.0),
                ws.x + ws.w - 4,
            );
            y += 14;
            for (name, val) in &en.members {
                if y + 14 >= ws.y + ws.h - 2 {
                    break;
                }
                let line = format!("  {:<20} = 0x{:04X}", name, val);
                draw_text_rgba32(
                    buf,
                    w,
                    ws.x + 12,
                    y,
                    &line,
                    [0x00, 0x64, 0x00, 0xFF],
                    TextStyle::mono(10.0),
                    ws.x + ws.w - 4,
                );
                y += 14;
            }
            y += 4;
        }
    }
}

fn ida_put_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let off = ((y as usize) * w + (x as usize)) * 4;
    buf[off..off + 4].copy_from_slice(&rgba);
}

fn ida_fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0).min(w as i32);
    let y0 = r.y.max(0).min(h as i32);
    let x1 = (r.x + r.w).max(0).min(w as i32);
    let y1 = (r.y + r.h).max(0).min(h as i32);
    for y in y0..y1 {
        let row = (y as usize) * w * 4;
        for x in x0..x1 {
            let off = row + (x as usize) * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn ida_fill_rect_clipped(
    buf: &mut [u8],
    w: usize,
    h: usize,
    clip: PxRect,
    r: PxRect,
    rgba: [u8; 4],
) {
    let x0 = r.x.max(clip.x + 2).max(0).min(w as i32);
    let y0 = r.y.max(clip.y + 18).max(0).min(h as i32);
    let x1 = (r.x + r.w).min(clip.x + clip.w - 2).max(0).min(w as i32);
    let y1 = (r.y + r.h).min(clip.y + clip.h - 2).max(0).min(h as i32);
    for y in y0..y1 {
        let row = (y as usize) * w * 4;
        for x in x0..x1 {
            let off = row + (x as usize) * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn ida_hline(buf: &mut [u8], w: usize, h: usize, x0: i32, x1: i32, y: i32, rgba: [u8; 4]) {
    for x in x0..x1 {
        ida_put_px(buf, w, h, x, y, rgba);
    }
}

fn ida_hline_clipped(
    buf: &mut [u8],
    w: usize,
    h: usize,
    clip: PxRect,
    x0: i32,
    x1: i32,
    y: i32,
    rgba: [u8; 4],
) {
    if y < clip.y + 18 || y >= clip.y + clip.h - 2 {
        return;
    }
    let sx0 = x0.max(clip.x + 2);
    let sx1 = x1.min(clip.x + clip.w - 2);
    for x in sx0..=sx1 {
        ida_put_px(buf, w, h, x, y, rgba);
    }
}

fn ida_vline_clipped(
    buf: &mut [u8],
    w: usize,
    h: usize,
    clip: PxRect,
    x: i32,
    y0: i32,
    y1: i32,
    rgba: [u8; 4],
) {
    if x < clip.x + 2 || x >= clip.x + clip.w - 2 {
        return;
    }
    let sy0 = y0.min(y1).max(clip.y + 18);
    let sy1 = y0.max(y1).min(clip.y + clip.h - 2);
    for y in sy0..=sy1 {
        ida_put_px(buf, w, h, x, y, rgba);
    }
}

fn ida_bevel(buf: &mut [u8], w: usize, h: usize, r: PxRect, raised: bool) {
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
    for x in r.x..r.x + r.w {
        ida_put_px(buf, w, h, x, r.y, tl);
        ida_put_px(buf, w, h, x, r.y + r.h - 1, br);
    }
    for y in r.y..r.y + r.h {
        ida_put_px(buf, w, h, r.x, y, tl);
        ida_put_px(buf, w, h, r.x + r.w - 1, y, br);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_rsrc_counts_match_idag_pe() {
        assert_eq!(ALL_DIALOGS.len(), 35);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 625);
        assert_eq!(ALL_MENUS.len(), 23);

        let total_menu_items: usize = ALL_MENUS
            .iter()
            .map(|(_, items)| count_menu_items(items))
            .sum();
        assert_eq!(total_menu_items, 526);
        assert_eq!(MENU_TIDAWINDOW_MAINMENU1.len(), 11);
        assert_eq!(count_menu_items(MENU_TIDAWINDOW_MAINMENU1), 325);
        assert_eq!(ACCEL_MAIN.len(), 35);

        assert_eq!(DLG_TIDAWINDOW.title, "The interactive disassembler");
        assert_eq!(DLG_TABOUTBOX.title, "About");
        assert_eq!(DLG_TWELCOMEFORM.title, "Welcome to IDA!");
        assert_eq!(DLG_TFLOAD.title, "Load a new file");
        assert_eq!(DLG_TFOPTIONS.title, "IDA Options");
    }

    #[test]
    fn exact_hwnd_creation_order_and_dlu_mapping() {
        let app = IdaFreeRecomp::new();
        assert_eq!(app.dialog_tree.root_hwnd, IdaFreeRecomp::ROOT_HWND);
        assert_eq!(
            app.dialog_tree.children.len(),
            DLG_TIDAWINDOW.controls.len()
        );

        for (idx, (child, spec)) in app
            .dialog_tree
            .children
            .iter()
            .zip(DLG_TIDAWINDOW.controls.iter())
            .enumerate()
        {
            assert_eq!(child.hwnd, IdaFreeRecomp::ROOT_HWND + 1 + idx as u32);
            assert_eq!(child.control_id, spec.id);
            assert_eq!(child.class_name, spec.class_name);
            assert_eq!(
                child.rect,
                DialogBaseUnits::MS_SHELL_DLG_8.map_rect(spec.x, spec.y, spec.cx, spec.cy)
            );
        }

        // Verify every one of the 35 dialogs instantiates cleanly in exact HWND order.
        for spec in ALL_DIALOGS {
            let tree = RecompDialogTree::from_spec(
                spec,
                IdaFreeRecomp::MODAL_BASE_HWND,
                DialogBaseUnits::MS_SHELL_DLG_8,
            );
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, child) in tree.children.iter().enumerate() {
                assert_eq!(child.hwnd, IdaFreeRecomp::MODAL_BASE_HWND + 1 + idx as u32);
                assert_eq!(child.control_id, spec.controls[idx].id);
            }
        }
    }

    #[test]
    fn live_wm_command_navigation_and_modals() {
        let mut app = IdaFreeRecomp::new();
        app.load_database("sample.exe", 0x0040_1000);
        assert_eq!(app.cursor_ea, 0x0040_1000);
        assert_eq!(app.dialog_tree.title, "IDA - sample.exe");

        // Jump forward, then Esc (Return) and Ctrl+Enter (UndoReturn).
        assert!(app.wm_command(IDM_JUMP, 0));
        assert_eq!(app.cursor_ea, 0x0040_1004);
        assert!(app.wm_command(IDM_RET, 0));
        assert_eq!(app.cursor_ea, 0x0040_1000);
        assert!(app.wm_command(IDM_UNDO_RET, 0));
        assert_eq!(app.cursor_ea, 0x0040_1004);

        // Toggle graph view and breakpoints.
        assert!(app.wm_command(IDM_VIEW_GRAPH, 0));
        assert!(app.graph_mode);
        assert!(app.wm_command(IDM_TOGGLE_BPT, 0));
        assert_eq!(app.breakpoints, vec![0x0040_1004]);
        assert!(app.wm_command(IDM_TOGGLE_BPT, 0));
        assert!(app.breakpoints.is_empty());

        // Debugger run -> pause -> step -> exit.
        assert!(app.wm_command(IDM_PROCESS_START, 0));
        assert_eq!(app.debugger_state, DebuggerState::Running);
        assert!(app.wm_command(IDM_THREAD_STEP_INTO, 0));
        assert_eq!(app.debugger_state, DebuggerState::Paused);
        assert_eq!(app.cursor_ea, 0x0040_1006);
        assert!(app.wm_command(IDM_PROCESS_EXIT, 0));
        assert_eq!(app.debugger_state, DebuggerState::Idle);

        // Open About modal and dismiss with IDOK.
        assert!(app.wm_command(IDM_ABOUT, 0));
        assert_eq!(
            app.active_modal.as_ref().map(|m| m.dialog_res_id),
            Some(IDD_TABOUTBOX)
        );
        assert!(app.wm_command(IDOK, BN_CLICKED));
        assert!(app.active_modal.is_none());

        // Exit sets closed flag and queues PostQuitMessage(0).
        assert!(app.wm_command(IDM_EXIT, 0));
        assert!(app.closed);
        assert!(app.pending_actions.contains(&IdaAction::PostQuitMessage(0)));
    }

    #[test]
    fn live_wm_accel_notify_size_and_render() {
        let mut app = IdaFreeRecomp::new();

        // Accelerator: Space toggles graph mode, F2 sets breakpoint, Alt+X quits.
        assert!(app.wm_accel(FVIRTKEY, 0x20));
        assert!(app.graph_mode);
        assert!(app.wm_accel(FVIRTKEY, 0x71));
        assert_eq!(app.breakpoints.len(), 1);

        // WM_NOTIFY: switch tab to Hex View-A via TCN_SELCHANGE.
        assert!(app.wm_notify(IDC_IDA_TABCONTROL1, TCN_SELCHANGE, 1));
        assert_eq!(app.active_tab, IdaViewTab::HexView);

        // WM_NOTIFY: double-click jumps to target EA.
        assert!(app.wm_notify(IDC_IDA_DRAGFILE, NM_DBLCLK, 0x12));
        assert_eq!(app.cursor_ea, PE_IMAGE_BASE + 0x120);

        // WM_SIZE reflows ToolBar, TabControl1, DragFile, Splitter1, Panel1, StatusBar1.
        app.wm_size(1024, 768);
        assert_eq!(app.client_width, 1024);
        assert_eq!(app.client_height, 768);
        let drag = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_IDA_DRAGFILE)
            .expect("IDC_IDA_DRAGFILE present");
        assert_eq!(drag.rect.w, 1024);
        assert!(drag.rect.h > 400);

        // render_rgba32 returns exact RGBA32 buffer size with visible UI content.
        let fb = app.render_rgba32(640, 480);
        assert_eq!(fb.len(), 640 * 480 * 4);
        let non_bg = fb
            .chunks_exact(4)
            .filter(|px| *px != [0xD4, 0xD0, 0xC8, 0xFF])
            .count();
        assert!(non_bg > 0, "rendered framebuffer should draw visible controls");

        // Render with an open modal dialog overlaid.
        assert!(app.open_dialog(IDD_TWELCOMEFORM).is_some());
        let fb_modal = app.render_rgba32(640, 480);
        assert_eq!(fb_modal.len(), 640 * 480 * 4);
        assert_ne!(fb, fb_modal);
    }

    #[test]
    fn functions_list_and_disasm_graph_toggle() {
        let mut app = IdaFreeRecomp::new();
        app.load_database("target.exe", 0x0040_1000);
        assert!(app.functions.len() >= 6);
        assert_eq!(app.functions[0].name, "start");
        assert_eq!(app.functions[1].name, "WinMain");

        // Select WinMain from the Functions list and verify CFG basic blocks and edges.
        assert!(app.select_function(1));
        assert_eq!(app.active_tab, IdaViewTab::Disassembly);
        assert_eq!(app.cursor_ea, 0x0040_1030);
        assert_eq!(app.current_function().map(|f| f.name.as_str()), Some("WinMain"));

        let (nodes, edges) = app.current_function_graph();
        assert_eq!(nodes.len(), 3);
        assert!(edges.iter().any(|e| e.kind == IdaEdgeKind::TrueBranch));
        assert!(edges.iter().any(|e| e.kind == IdaEdgeKind::FalseBranch));

        // Render Text mode vs Graph mode and verify distinct framebuffers.
        app.wm_size(800, 600);
        let text_fb = app.render_rgba32(800, 600);
        assert!(app.toggle_graph_mode());
        let graph_fb = app.render_rgba32(800, 600);
        assert_ne!(text_fb, graph_fb);

        // Follow call instruction target via IDM_JUMP (Enter) and return via IDM_RET (Esc).
        app.jump_to(0x0040_1036); // call init_window_class
        assert!(app.wm_command(IDM_JUMP, 0));
        assert_eq!(app.cursor_ea, 0x0040_1070);
        assert_eq!(
            app.current_function().map(|f| f.name.as_str()),
            Some("init_window_class")
        );
        assert!(app.wm_command(IDM_RET, 0));
        assert_eq!(app.cursor_ea, 0x0040_1036);
    }

    #[test]
    fn hex_view_sync_edit_and_rendering() {
        let mut app = IdaFreeRecomp::new();
        app.load_database("target.exe", 0x0040_1000);
        assert!(app.wm_command(IDM_OPEN_HEX, 0));
        assert_eq!(app.active_tab, IdaViewTab::HexView);
        assert_eq!(app.hex_bytes[0], 0x55); // push ebp

        // Patch first opcode byte in Hex View-1 and verify sync to disassembly bytes.
        assert!(app.hex_edit_byte(0x0040_1000, 0x90));
        assert!(app.dirty);
        assert_eq!(app.hex_bytes[0], 0x90);
        assert_eq!(app.disasm_lines[0].bytes[0], 0x90);

        // Arrow navigation inside Hex View-1 moves cursor by 1 byte / 16 bytes.
        assert!(app.wm_keydown(0x27, false, false, false)); // VK_RIGHT
        assert_eq!(app.cursor_ea, 0x0040_1001);
        assert!(app.wm_keydown(0x28, false, false, false)); // VK_DOWN
        assert_eq!(app.cursor_ea, 0x0040_1011);

        let fb_hex = app.render_rgba32(800, 600);
        assert_eq!(fb_hex.len(), 800 * 600 * 4);
    }

    #[test]
    fn imports_exports_strings_tabs_and_search() {
        let mut app = IdaFreeRecomp::new();
        app.load_database("target.exe", 0x0040_1000);
        app.wm_size(800, 600);

        // Imports tab + double-click via WM_NOTIFY.
        assert!(app.wm_command(IDM_OPEN_IMPORTS, 0));
        assert_eq!(app.active_tab, IdaViewTab::Imports);
        let fb_imports = app.render_rgba32(800, 600);
        assert!(app.wm_notify(IDC_IDA_DRAGFILE, NM_DBLCLK, 3));
        assert_eq!(app.cursor_ea, app.imports[3].ea);

        // Exports tab + double-click jumps to export and switches to Disassembly.
        assert!(app.wm_command(IDM_OPEN_EXPORTS, 0));
        assert_eq!(app.active_tab, IdaViewTab::Exports);
        let fb_exports = app.render_rgba32(800, 600);
        assert_ne!(fb_imports, fb_exports);
        assert!(app.wm_notify(IDC_IDA_DRAGFILE, NM_DBLCLK, 3));
        assert_eq!(app.active_tab, IdaViewTab::Disassembly);
        assert_eq!(app.cursor_ea, app.exports[3].ea);

        // Strings tab via Shift+F12 accelerator.
        assert!(app.wm_accel(FVIRTKEY | FSHIFT, 0x7B));
        assert_eq!(app.active_tab, IdaViewTab::Strings);
        let fb_strings = app.render_rgba32(800, 600);
        assert_ne!(fb_exports, fb_strings);
        assert!(app.select_string(2));
        assert_eq!(app.cursor_ea, app.strings[2].ea);

        // Search across symbols and strings: first hit is `call crc32_block`,
        // then Search Again advances to the `crc32_block` function definition.
        let found = app.search_text("crc32_block");
        assert_eq!(found, Some(0x0040_10D3));
        assert_eq!(app.cursor_ea, 0x0040_10D3);
        assert!(app.wm_command(IDM_SEARCH_AGAIN, 0));
        assert_eq!(app.cursor_ea, 0x0040_1100);

        // Rename, comment, and make data/code transitions.
        assert!(app.rename_at_cursor("hash_block"));
        assert_eq!(app.functions.iter().find(|f| f.start_ea == 0x0040_1100).unwrap().name, "hash_block");
        assert!(app.set_comment_at_cursor("CRC32 loop"));
        assert!(app.wm_command(IDM_DODATA, 0));
        assert!(app.disasm_lines.iter().find(|l| l.ea == 0x0040_1100).unwrap().is_data);
        assert!(app.wm_command(IDM_DOCODE, 0));
        assert!(!app.disasm_lines.iter().find(|l| l.ea == 0x0040_1100).unwrap().is_data);
    }

    #[test]
    fn mouse_clicks_switch_tabs_and_sidebar_functions() {
        let mut app = IdaFreeRecomp::new();
        app.load_database("target.exe", 0x0040_1000);
        app.wm_size(800, 600);

        // Click docked Functions sidebar row 3 (WndProc).
        let layout = app.compute_layout(800, 600);
        let sb = layout.sidebar_rect.expect("sidebar visible at 800px width");
        assert!(app.wm_lbutton_down(sb.x + 20, sb.y + 34 + 3 * 16 + 4));
        assert_eq!(app.selected_function_idx, 3);
        assert_eq!(app.cursor_ea, 0x0040_1090);

        // Click Hex View-1 tab button.
        let hex_tab_rect = app.tab_button_rect(&layout, 1);
        assert!(app.wm_lbutton_down(hex_tab_rect.x + 10, hex_tab_rect.y + 6));
        assert_eq!(app.active_tab, IdaViewTab::HexView);

        // Click toolbar Graph/Text button.
        assert!(app.wm_lbutton_down(4 + 2 * 56 + 10, layout.toolbar_rect.y + 10));
        assert!(app.graph_mode);
    }

    #[test]
    fn exhaustive_idafree_menu_toolbar_tabs_and_render_probe() {
        fn collect_ids(items: &[RecompMenuItem], out: &mut Vec<u32>) {
            for item in items {
                if item.id != 0 && !item.text.is_empty() {
                    out.push(item.id);
                }
                collect_ids(item.children, out);
            }
        }
        let mut ids = Vec::new();
        collect_ids(MENU_TIDAWINDOW_MAINMENU1, &mut ids);
        assert!(!ids.is_empty());

        let mut app = IdaFreeRecomp::new();
        app.load_database("target.exe", 0x0040_1000);
        app.wm_size(800, 600);
        for &id in &ids {
            assert!(
                app.wm_command(id, 0),
                "IDA Free MENU_TIDAWINDOW_MAINMENU1 command {id} must not be a dead no-op"
            );
            if app.active_modal.is_some() {
                app.close_modal();
            }
        }

        // Probe menu bar clicks, all 9 toolbar buttons, and all view tabs.
        let layout = app.compute_layout(800, 600);
        assert!(app.wm_lbutton_down(12, layout.menu_rect.y + 8));
        if app.active_modal.is_some() {
            app.close_modal();
        }
        for btn_idx in 0..9 {
            assert!(app.wm_lbutton_down(4 + btn_idx * 56 + 10, layout.toolbar_rect.y + 10));
            if app.active_modal.is_some() {
                app.close_modal();
            }
        }
        let tab_layout = app.compute_layout(800, 600);
        for idx in 0..IdaViewTab::ALL.len() {
            let r = app.tab_button_rect(&tab_layout, idx);
            assert!(app.wm_lbutton_down(r.x + 6, r.y + 6));
        }
        let fb = app.render_rgba32(800, 600);
        assert_eq!(fb.len(), 800 * 600 * 4);
        assert!(fb.chunks_exact(4).any(|px| px[0] != 0 || px[1] != 0 || px[2] != 0));
    }
}

fn find_ida_menu_label(items: &[RecompMenuItem], id: u32) -> Option<&'static str> {
    for item in items {
        if item.id == id && (item.flags & 0x0800) == 0 && !item.text.is_empty() {
            return Some(item.text);
        }
        if let Some(found) = find_ida_menu_label(item.children, id) {
            return Some(found);
        }
    }
    None
}
