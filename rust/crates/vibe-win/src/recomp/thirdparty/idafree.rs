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
            ],
            client_width,
            client_height,
            dirty: false,
            closed: false,
            pending_actions: Vec::new(),
        };
        app.sync_status_bar();
        app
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
        self.pending_actions.push(IdaAction::JumpTo(ea));
        self.sync_status_bar();
    }

    fn sync_status_bar(&mut self) {
        let mode = if self.graph_mode { "Graph" } else { "Text" };
        let text = format!(
            "{} | {} | 0x{:08X} | {}",
            self.analysis_status,
            self.active_tab.title(),
            self.cursor_ea,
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
            IDM_SAVE | IDM_SAVE_AS => {
                self.dirty = false;
                self.output_log
                    .push("Database saved.".to_string());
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
            IDM_ANCHOR => {
                self.anchor_ea = if self.anchor_ea.is_some() {
                    None
                } else {
                    Some(self.cursor_ea)
                };
                self.sync_status_bar();
                true
            }
            IDM_DOCODE | IDM_DODATA | IDM_DOASCII | IDM_DOUNK | IDM_DONAME | IDM_DOFUNC
            | IDM_DOCOMM => {
                self.dirty = true;
                self.output_log
                    .push(format!("Applied edit cmd {} at 0x{:08X}", cmd_id, self.cursor_ea));
                self.sync_status_bar();
                true
            }
            IDM_JUMP => {
                let next = self.cursor_ea.wrapping_add(4);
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
                    self.pending_actions.push(IdaAction::JumpTo(prev));
                    self.sync_status_bar();
                }
                true
            }
            IDM_UNDO_RET => {
                if let Some(next) = self.nav_forward.pop() {
                    self.nav_back.push(self.cursor_ea);
                    self.cursor_ea = next;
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
            IDM_VIEW_GRAPH => {
                self.graph_mode = !self.graph_mode;
                self.pending_actions
                    .push(IdaAction::ToggleGraphMode(self.graph_mode));
                self.sync_status_bar();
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
                self.pending_actions
                    .push(IdaAction::ToggleBreakpoint(ea, added));
                true
            }
            IDM_PROCESS_START => {
                self.debugger_state = DebuggerState::Running;
                self.pending_actions
                    .push(IdaAction::DebuggerTransition(DebuggerState::Running));
                true
            }
            IDM_PROCESS_PAUSE => {
                self.debugger_state = DebuggerState::Paused;
                self.pending_actions
                    .push(IdaAction::DebuggerTransition(DebuggerState::Paused));
                true
            }
            IDM_PROCESS_EXIT => {
                self.debugger_state = DebuggerState::Idle;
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
            IDM_FIND | IDM_ASK_BIN_TEXT | IDM_ASK_NX_IMM | IDM_EXECUTE_LINE => {
                self.open_dialog(IDD_TASKTEXT);
                true
            }
            _ => false,
        }
    }

    fn switch_tab(&mut self, tab: IdaViewTab) -> bool {
        self.active_tab = tab;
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
                let target_ea = PE_IMAGE_BASE.wrapping_add((param as u32).wrapping_mul(0x10));
                self.jump_to(target_ea);
                true
            }
            _ => false,
        }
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

    /// Renders the live `RecompDialogTree` (plus any active modal dialog) into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);

        if let Some(modal) = &self.active_modal {
            let mw = (modal.client_size.w.max(1) as u32).min(width);
            let mh = (modal.client_size.h.max(1) as u32).min(height);
            let modal_buf = modal.render_rgba32(mw, mh, [0xEC, 0xE9, 0xD8, 0xFF]);
            let ox = ((width - mw) / 2) as usize;
            let oy = ((height - mh) / 2) as usize;
            let stride = width as usize;
            let mstride = mw as usize;
            for y in 0..mh as usize {
                let dst_row = (oy + y) * stride * 4;
                let src_row = y * mstride * 4;
                let dst_start = dst_row + ox * 4;
                let len = mstride * 4;
                buf[dst_start..dst_start + len]
                    .copy_from_slice(&modal_buf[src_row..src_row + len]);
            }
        }
        buf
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
}
