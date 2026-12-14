//! Reassembled Windows 3.1 `winfile.exe` (Windows File Manager MDI).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_WINFILE_MAIN`, `DLG_RUN`,
//! `DLG_MOVE_COPY`, `DLG_DELETE`, `DLG_RENAME`, `DLG_MAKEDIR`, `DLG_ATTRIBS`,
//! `DLG_SEARCH`, `DLG_CONFIRM`, `DLG_INCLUDE`, `DLG_LABEL`, `DLG_ABOUT`),
//! `RecompControlSpec` arrays with exact DLU geometry, `RT_MENU` hierarchy
//! (`MENU_WINFILE_MAIN` with File, Disk, Tree, View, Options, Window, Help),
//! and `RT_ACCELERATOR` entries (`ACCEL_WINFILE`) matching `winfile.exe`.
//!
//! `WinfileExeRecomp` drives live `crate::recomp::RecompDialogTree::from_spec`
//! trees in exact `DLGTEMPLATE` HWND order, implements Win32 `WM_INITDIALOG`,
//! `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, and `WM_CLOSE` dispatch, manages
//! multi-window MDI state (drive bar, split directory tree and file list,
//! sorting, filtering, file operations, and search), and renders RGBA32 frames
//! via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (Windows 3.1 winfile.exe)
// ============================================================================

pub const PE_FILE_NAME: &str = "winfile.exe";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const WINFILE_FRAME_CLASS: &str = "WFS_Frame";
pub const WINFILE_TREE_CLASS: &str = "WFS_Tree";
pub const WINFILE_DIR_CLASS: &str = "WFS_Dir";
pub const WINFILE_DRIVES_CLASS: &str = "WFS_Drives";
pub const WINFILE_SEARCH_CLASS: &str = "WFS_Search";

pub const PE_DIALOG_COUNT: usize = 12;
pub const PE_MENU_COUNT: usize = 1;
pub const PE_ACCEL_COUNT: usize = 13;

// Dialog resource IDs (from winfile.h / winfile.rc)
pub const IDD_WINFILE_MAIN: u32 = 100;
pub const IDD_RUN: u32 = 10;
pub const IDD_SEARCH: u32 = 15;
pub const IDD_MOVECOPY: u32 = 16;
pub const IDD_DELETE: u32 = 17;
pub const IDD_RENAME: u32 = 18;
pub const IDD_ATTRIBS: u32 = 19;
pub const IDD_MAKEDIR: u32 = 20;
pub const IDD_INCLUDE: u32 = 24;
pub const IDD_LABEL: u32 = 25;
pub const IDD_CONFIRM: u32 = 30;
pub const IDD_ABOUT: u32 = 45;

// Menu & Accelerator resource IDs
pub const IDR_WINFILE_MENU: u32 = 500;
pub const IDR_WINFILE_ACCEL: u32 = 501;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDD_HELP: u32 = 254;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main MDI frame & child pane control IDs (IDD_WINFILE_MAIN)
pub const IDC_DRIVE_A: u32 = 1001;
pub const IDC_DRIVE_C: u32 = 1003;
pub const IDC_DRIVE_D: u32 = 1004;
pub const IDC_DRIVE_VOLUME_LABEL: u32 = 1010;
pub const IDC_MDI_TITLE_BAR: u32 = 1011;
pub const IDC_DIR_TREE: u32 = 1012;
pub const IDC_SPLITTER: u32 = 1013;
pub const IDC_FILE_LIST: u32 = 1014;
pub const IDC_STATUS_BAR: u32 = 1015;

// Shared modal dialog control IDs (authentic winfile.h IDD_* control IDs)
pub const IDD_DIR: u32 = 101;
pub const IDD_FROM: u32 = 102;
pub const IDD_TO: u32 = 103;
pub const IDD_NAME: u32 = 201;
pub const IDD_DATE: u32 = 202;
pub const IDD_SIZE: u32 = 203;
pub const IDD_LOAD: u32 = 204;
pub const IDD_BROWSE: u32 = 205;
pub const IDD_SEARCHALL: u32 = 206;
pub const IDD_READONLY: u32 = 215;
pub const IDD_HIDDEN: u32 = 216;
pub const IDD_ARCHIVE: u32 = 217;
pub const IDD_SYSTEM: u32 = 218;
pub const IDD_DIRS: u32 = 220;
pub const IDD_DOCS: u32 = 221;
pub const IDD_PROGRAMS: u32 = 222;
pub const IDD_OTHER: u32 = 223;
pub const IDD_SHOWHIDDEN: u32 = 224;
pub const IDD_CONFIRM_DELETE: u32 = 230;
pub const IDD_CONFIRM_SUBDIR: u32 = 231;
pub const IDD_CONFIRM_REPLACE: u32 = 232;
pub const IDD_CONFIRM_MOUSE: u32 = 233;
pub const IDD_CONFIRM_CONFIG: u32 = 234;
pub const IDD_ATTRIBS_GRP: u32 = 240;
pub const IDD_INCLUDE_GRP: u32 = 241;
pub const IDD_CONFIRM_GRP: u32 = 242;
pub const IDD_ABOUT_VERSION: u32 = 243;
pub const IDD_ABOUT_COPY: u32 = 244;

// Authentic winfile.exe Menu Command IDs (File, Disk, Tree, View, Options, Window, Help)
// File menu (100s)
pub const IDM_OPEN: u32 = 101;
pub const IDM_PRINT: u32 = 102;
pub const IDM_ASSOCIATE: u32 = 103;
pub const IDM_SEARCH: u32 = 104;
pub const IDM_RUN: u32 = 105;
pub const IDM_MOVE: u32 = 106;
pub const IDM_COPY: u32 = 107;
pub const IDM_DELETE: u32 = 108;
pub const IDM_RENAME: u32 = 109;
pub const IDM_ATTRIBS: u32 = 110;
pub const IDM_MAKEDIR: u32 = 111;
pub const IDM_SELECT: u32 = 112;
pub const IDM_EXIT: u32 = 115;

// Disk menu (200s)
pub const IDM_DISKCOPY: u32 = 201;
pub const IDM_LABEL: u32 = 202;
pub const IDM_FORMAT: u32 = 203;
pub const IDM_SYSDISK: u32 = 204;
pub const IDM_CONNECT: u32 = 251;
pub const IDM_SELDRIVE: u32 = 252;

// Tree menu (300s)
pub const IDM_EXPONE: u32 = 301;
pub const IDM_EXPSUB: u32 = 302;
pub const IDM_EXPALL: u32 = 303;
pub const IDM_COLLAPSE: u32 = 304;
pub const IDM_ADDPLUSES: u32 = 309;

// View menu (400s)
pub const IDM_BOTH: u32 = 401;
pub const IDM_TREEONLY: u32 = 402;
pub const IDM_DIRONLY: u32 = 403;
pub const IDM_VNAME: u32 = 404;
pub const IDM_VDETAILS: u32 = 405;
pub const IDM_VOTHER: u32 = 406;
pub const IDM_BYNAME: u32 = 407;
pub const IDM_BYTYPE: u32 = 408;
pub const IDM_BYSIZE: u32 = 409;
pub const IDM_BYDATE: u32 = 410;
pub const IDM_VINCLUDE: u32 = 411;
pub const IDM_SPLIT: u32 = 414;

// Options menu (500s)
pub const IDM_CONFIRM: u32 = 501;
pub const IDM_STATUSBAR: u32 = 503;
pub const IDM_MINONRUN: u32 = 505;
pub const IDM_FONT: u32 = 510;
pub const IDM_SAVESETTINGS: u32 = 511;

// Window menu (1700s)
pub const IDM_CASCADE: u32 = 1701;
pub const IDM_TILEHORIZONTALLY: u32 = 1702;
pub const IDM_ARRANGE: u32 = 1703;
pub const IDM_REFRESH: u32 = 1704;
pub const IDM_NEWWINDOW: u32 = 1706;

// Help menu (1800s)
pub const IDM_HELPINDEX: u32 = 1801;
pub const IDM_HELPKEYS: u32 = 1802;
pub const IDM_HELPHELP: u32 = 1803;
pub const IDM_ABOUT: u32 = 1805;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;

// Win32 Notification codes
pub const BN_CLICKED: u16 = 0;
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const TVN_SELCHANGED: i32 = -402;

// Win32 Window & Control Styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SETFONT: u32 = 0x0000_0040;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const SS_NOPREFIX: u32 = 0x0000_0080;

pub const ES_LEFT: u32 = 0x0000_0000;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;

pub const TVS_HASBUTTONS: u32 = 0x0000_0001;
pub const TVS_HASLINES: u32 = 0x0000_0002;
pub const TVS_LINESATROOT: u32 = 0x0000_0004;
pub const TVS_SHOWSELALWAYS: u32 = 0x0000_0020;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

// Menu flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes
pub const VK_RETURN: u16 = 0x0D;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_MULTIPLY: u16 = 0x6A;
pub const VK_ADD: u16 = 0x6B;
pub const VK_SUBTRACT: u16 = 0x6D;
pub const VK_F1: u16 = 0x70;
pub const VK_F4: u16 = 0x73;
pub const VK_F5: u16 = 0x74;
pub const VK_F7: u16 = 0x76;
pub const VK_F8: u16 = 0x77;

// Windows 3.1 Classic 16-Color VGA Palette
pub const WIN31_BG_RGBA: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
pub const WIN31_NAVY_RGBA: [u8; 4] = [0x00, 0x00, 0x80, 0xFF];
pub const WIN31_WHITE_RGBA: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WIN31_BLACK_RGBA: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const WIN31_DKGRAY_RGBA: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
pub const WIN31_YELLOW_RGBA: [u8; 4] = [0xFF, 0xFF, 0x00, 0xFF];
pub const WIN31_OLIVE_RGBA: [u8; 4] = [0x80, 0x80, 0x00, 0xFF];
pub const WIN31_TEAL_RGBA: [u8; 4] = [0x00, 0x80, 0x80, 0xFF];
pub const WIN31_BLUE_RGBA: [u8; 4] = [0x00, 0x00, 0xFF, 0xFF];
pub const WIN31_CYAN_RGBA: [u8; 4] = [0x00, 0xFF, 0xFF, 0xFF];
pub const WIN31_LIME_RGBA: [u8; 4] = [0x00, 0xFF, 0x00, 0xFF];
pub const WIN31_MAROON_RGBA: [u8; 4] = [0x80, 0x00, 0x00, 0xFF];

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry)
// ============================================================================

pub const CONTROLS_WINFILE_MAIN: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DRIVE_A,
        class_name: "BUTTON",
        text: "[a:]",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 2,
        cx: 26,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_DRIVE_C,
        class_name: "BUTTON",
        text: "[c:]",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 32,
        y: 2,
        cx: 26,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_DRIVE_D,
        class_name: "BUTTON",
        text: "[d:]",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 60,
        y: 2,
        cx: 26,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_DRIVE_VOLUME_LABEL,
        class_name: "STATIC",
        text: "C: [MS-DOS_6]",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 92,
        y: 4,
        cx: 260,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MDI_TITLE_BAR,
        class_name: "STATIC",
        text: "C:\\WINDOWS\\*.*",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 4,
        y: 17,
        cx: 352,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_DIR_TREE,
        class_name: "SysTreeView32",
        text: "C:\\",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_BORDER
            | WS_VSCROLL
            | TVS_HASBUTTONS
            | TVS_HASLINES
            | TVS_LINESATROOT
            | TVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 4,
        y: 30,
        cx: 122,
        cy: 168,
    },
    RecompControlSpec {
        id: IDC_SPLITTER,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER,
        ex_style: 0,
        x: 127,
        y: 30,
        cx: 3,
        cy: 168,
    },
    RecompControlSpec {
        id: IDC_FILE_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_BORDER
            | WS_VSCROLL
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 131,
        y: 30,
        cx: 225,
        cy: 168,
    },
    RecompControlSpec {
        id: IDC_STATUS_BAR,
        class_name: "msctls_statusbar32",
        text: "C: 42,840KB free",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 202,
        cx: 360,
        cy: 14,
    },
];

pub const DLG_WINFILE_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WINFILE_MAIN,
    title: "File Manager",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 360,
    cy: 216,
    controls: CONTROLS_WINFILE_MAIN,
};

pub const CONTROLS_RUN: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Command Line:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 134,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 6,
        y: 18,
        cx: 150,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_LOAD,
        class_name: "BUTTON",
        text: "Run &Minimized",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 6,
        y: 38,
        cx: 100,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 165,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 165,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 165,
        y: 40,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 165,
        y: 57,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_RUN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RUN,
    title: "Run",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 15,
    y: 12,
    cx: 210,
    cy: 76,
    controls: CONTROLS_RUN,
};

pub const CONTROLS_MOVECOPY: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_DIR,
        class_name: "STATIC",
        text: "Current Directory: C:\\WINDOWS",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 5,
        y: 6,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&From:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 22,
        cx: 25,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_FROM,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 20,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&To:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 38,
        cx: 25,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_TO,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 36,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 222,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 222,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 222,
        y: 40,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_MOVE_COPY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MOVECOPY,
    title: "Move",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 47,
    y: 59,
    cx: 268,
    cy: 60,
    controls: CONTROLS_MOVECOPY,
};

pub const CONTROLS_DELETE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_DIR,
        class_name: "STATIC",
        text: "Current Directory: C:\\WINDOWS",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 5,
        y: 6,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Delete:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 23,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_FROM,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 40,
        y: 21,
        cx: 162,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 40,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_DELETE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DELETE,
    title: "Delete",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 254,
    cy: 60,
    controls: CONTROLS_DELETE,
};

pub const CONTROLS_RENAME: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_DIR,
        class_name: "STATIC",
        text: "Current Directory: C:\\WINDOWS",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 5,
        y: 6,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&From:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 22,
        cx: 25,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_FROM,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 20,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&To:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 38,
        cx: 25,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_TO,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 36,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 222,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 222,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 222,
        y: 40,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_RENAME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RENAME,
    title: "Rename",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 15,
    y: 12,
    cx: 268,
    cy: 60,
    controls: CONTROLS_RENAME,
};

pub const CONTROLS_MAKEDIR: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_DIR,
        class_name: "STATIC",
        text: "Current Directory: C:\\WINDOWS",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 148,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 23,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 21,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 160,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 160,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 160,
        y: 40,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_MAKEDIR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAKEDIR,
    title: "Create Directory",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 206,
    cy: 60,
    controls: CONTROLS_MAKEDIR,
};

pub const CONTROLS_ATTRIBS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "File Name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_NAME,
        class_name: "STATIC",
        text: "WINFILE.EXE",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 58,
        y: 6,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Path:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 18,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_DIR,
        class_name: "STATIC",
        text: "C:\\WINDOWS",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 58,
        y: 18,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Last Change:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 30,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_DATE,
        class_name: "STATIC",
        text: "3/10/92 3:10:00am",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 58,
        y: 30,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 42,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_SIZE,
        class_name: "STATIC",
        text: "146,864 bytes",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 58,
        y: 42,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_ATTRIBS_GRP,
        class_name: "BUTTON",
        text: "Attributes",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 56,
        cx: 182,
        cy: 42,
    },
    RecompControlSpec {
        id: IDD_READONLY,
        class_name: "BUTTON",
        text: "&Read Only",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 68,
        cx: 72,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_ARCHIVE,
        class_name: "BUTTON",
        text: "&Archive",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 100,
        y: 68,
        cx: 72,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_HIDDEN,
        class_name: "BUTTON",
        text: "&Hidden",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 82,
        cx: 72,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_SYSTEM,
        class_name: "BUTTON",
        text: "&System",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 100,
        y: 82,
        cx: 72,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 196,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 196,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 196,
        y: 40,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_ATTRIBS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ATTRIBS,
    title: "Properties",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 23,
    y: 13,
    cx: 242,
    cy: 104,
    controls: CONTROLS_ATTRIBS,
};

pub const CONTROLS_SEARCH: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Search For:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 6,
        cx: 45,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_NAME,
        class_name: "EDIT",
        text: "*.*",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 52,
        y: 5,
        cx: 152,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Start &From:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 22,
        cx: 45,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_DIR,
        class_name: "EDIT",
        text: "C:\\WINDOWS",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 52,
        y: 21,
        cx: 152,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_SEARCHALL,
        class_name: "BUTTON",
        text: "Search All &Subdirectories",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 52,
        y: 38,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 210,
        y: 5,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 210,
        y: 22,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 210,
        y: 39,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_SEARCH: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SEARCH,
    title: "Search",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 13,
    y: 54,
    cx: 256,
    cy: 58,
    controls: CONTROLS_SEARCH,
};

pub const CONTROLS_CONFIRM: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_CONFIRM_GRP,
        class_name: "BUTTON",
        text: "Confirm On",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 4,
        cx: 158,
        cy: 80,
    },
    RecompControlSpec {
        id: IDD_CONFIRM_DELETE,
        class_name: "BUTTON",
        text: "File &Delete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 16,
        cx: 146,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_CONFIRM_SUBDIR,
        class_name: "BUTTON",
        text: "Directory D&elete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 29,
        cx: 146,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_CONFIRM_REPLACE,
        class_name: "BUTTON",
        text: "File &Replace",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 42,
        cx: 146,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_CONFIRM_MOUSE,
        class_name: "BUTTON",
        text: "&Mouse Action",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 55,
        cx: 146,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_CONFIRM_CONFIG,
        class_name: "BUTTON",
        text: "Disk &Commands",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 68,
        cx: 146,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 168,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 168,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 168,
        y: 40,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_CONFIRM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CONFIRM,
    title: "Confirmation",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 34,
    y: 24,
    cx: 214,
    cy: 90,
    controls: CONTROLS_CONFIRM,
};

pub const CONTROLS_INCLUDE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 8,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_NAME,
        class_name: "EDIT",
        text: "*.*",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 6,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_INCLUDE_GRP,
        class_name: "BUTTON",
        text: "File Type",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 22,
        cx: 104,
        cy: 64,
    },
    RecompControlSpec {
        id: IDD_DIRS,
        class_name: "BUTTON",
        text: "&Directories",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 34,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_PROGRAMS,
        class_name: "BUTTON",
        text: "&Programs",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 47,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_DOCS,
        class_name: "BUTTON",
        text: "Docu&ments",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 60,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_OTHER,
        class_name: "BUTTON",
        text: "&Other Files",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 73,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_SHOWHIDDEN,
        class_name: "BUTTON",
        text: "Show Hidden/&System Files",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 6,
        y: 90,
        cx: 110,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 40,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_INCLUDE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_INCLUDE,
    title: "By File Type",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 19,
    y: 37,
    cx: 162,
    cy: 108,
    controls: CONTROLS_INCLUDE,
};

pub const CONTROLS_LABEL: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Label:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 15,
        cx: 30,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_NAME,
        class_name: "EDIT",
        text: "MS-DOS_6",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 38,
        y: 13,
        cx: 112,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 23,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 40,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_LABEL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LABEL,
    title: "Label Disk",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 204,
    cy: 60,
    controls: CONTROLS_LABEL,
};

pub const CONTROLS_ABOUT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Windows File Manager",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 36,
        y: 10,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_ABOUT_VERSION,
        class_name: "STATIC",
        text: "Version 3.1",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 36,
        y: 22,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_ABOUT_COPY,
        class_name: "STATIC",
        text: "Copyright (C) 1985-1992 Microsoft Corp.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 36,
        y: 34,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 78,
        y: 52,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About File Manager",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 30,
    y: 30,
    cx: 196,
    cy: 72,
    controls: CONTROLS_ABOUT,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_WINFILE_MAIN,
    &DLG_RUN,
    &DLG_MOVE_COPY,
    &DLG_DELETE,
    &DLG_RENAME,
    &DLG_MAKEDIR,
    &DLG_ATTRIBS,
    &DLG_SEARCH,
    &DLG_CONFIRM,
    &DLG_INCLUDE,
    &DLG_LABEL,
    &DLG_ABOUT,
];

// ============================================================================
// Authentic Win32 RT_MENU Hierarchy (File/Disk/Tree/View/Options/Window/Help)
// ============================================================================

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_OPEN, flags: MF_STRING, text: "&Open\tEnter", children: &[] },
    RecompMenuItem { id: IDM_MOVE, flags: MF_STRING, text: "&Move...\tF7", children: &[] },
    RecompMenuItem { id: IDM_COPY, flags: MF_STRING, text: "&Copy...\tF8", children: &[] },
    RecompMenuItem { id: IDM_DELETE, flags: MF_STRING, text: "&Delete...\tDel", children: &[] },
    RecompMenuItem { id: IDM_RENAME, flags: MF_STRING, text: "Re&name...", children: &[] },
    RecompMenuItem { id: IDM_ATTRIBS, flags: MF_STRING, text: "&Properties...\tAlt+Enter", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_RUN, flags: MF_STRING, text: "&Run...", children: &[] },
    RecompMenuItem { id: IDM_PRINT, flags: MF_STRING, text: "&Print...", children: &[] },
    RecompMenuItem { id: IDM_ASSOCIATE, flags: MF_STRING, text: "&Associate...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_MAKEDIR, flags: MF_STRING, text: "Cr&eate Directory...", children: &[] },
    RecompMenuItem { id: IDM_SEARCH, flags: MF_STRING, text: "Searc&h...", children: &[] },
    RecompMenuItem { id: IDM_SELECT, flags: MF_STRING, text: "Se&lect Files...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EXIT, flags: MF_STRING, text: "E&xit", children: &[] },
];

pub const MENU_DISK_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_DISKCOPY, flags: MF_STRING, text: "&Copy Disk...", children: &[] },
    RecompMenuItem { id: IDM_LABEL, flags: MF_STRING, text: "&Label Disk...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FORMAT, flags: MF_STRING, text: "&Format Disk...", children: &[] },
    RecompMenuItem { id: IDM_SYSDISK, flags: MF_STRING, text: "&Make System Disk...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_CONNECT, flags: MF_STRING, text: "&Network Connections...", children: &[] },
    RecompMenuItem { id: IDM_SELDRIVE, flags: MF_STRING, text: "&Select Drive...", children: &[] },
];

pub const MENU_TREE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EXPONE, flags: MF_STRING, text: "&Expand One Level\t+", children: &[] },
    RecompMenuItem { id: IDM_EXPSUB, flags: MF_STRING, text: "Expand &Branch\t*", children: &[] },
    RecompMenuItem { id: IDM_EXPALL, flags: MF_STRING, text: "Expand &All\tCtrl+*", children: &[] },
    RecompMenuItem { id: IDM_COLLAPSE, flags: MF_STRING, text: "&Collapse Branch\t-", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ADDPLUSES, flags: MF_STRING, text: "&Indicate Expandable Branches", children: &[] },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_BOTH, flags: MF_STRING, text: "T&ree and Directory", children: &[] },
    RecompMenuItem { id: IDM_TREEONLY, flags: MF_STRING, text: "Tr&ee Only", children: &[] },
    RecompMenuItem { id: IDM_DIRONLY, flags: MF_STRING, text: "Directory &Only", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SPLIT, flags: MF_STRING, text: "Sp&lit", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VNAME, flags: MF_STRING, text: "&Name", children: &[] },
    RecompMenuItem { id: IDM_VDETAILS, flags: MF_STRING, text: "&All File Details", children: &[] },
    RecompMenuItem { id: IDM_VOTHER, flags: MF_STRING, text: "&Partial Details...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_BYNAME, flags: MF_STRING, text: "&Sort by Name", children: &[] },
    RecompMenuItem { id: IDM_BYTYPE, flags: MF_STRING, text: "Sort by &Type", children: &[] },
    RecompMenuItem { id: IDM_BYSIZE, flags: MF_STRING, text: "Sort by &Size", children: &[] },
    RecompMenuItem { id: IDM_BYDATE, flags: MF_STRING, text: "Sort by &Date", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VINCLUDE, flags: MF_STRING, text: "By File &Type...", children: &[] },
];

pub const MENU_OPTIONS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_CONFIRM, flags: MF_STRING, text: "&Confirmation...", children: &[] },
    RecompMenuItem { id: IDM_FONT, flags: MF_STRING, text: "&Font...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_STATUSBAR, flags: MF_STRING, text: "&Status Bar", children: &[] },
    RecompMenuItem { id: IDM_MINONRUN, flags: MF_STRING, text: "&Minimize on Use", children: &[] },
    RecompMenuItem { id: IDM_SAVESETTINGS, flags: MF_STRING, text: "Save Settings on &Exit", children: &[] },
];

pub const MENU_WINDOW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_NEWWINDOW, flags: MF_STRING, text: "&New Window", children: &[] },
    RecompMenuItem { id: IDM_CASCADE, flags: MF_STRING, text: "&Cascade\tShift+F5", children: &[] },
    RecompMenuItem { id: IDM_TILEHORIZONTALLY, flags: MF_STRING, text: "&Tile\tShift+F4", children: &[] },
    RecompMenuItem { id: IDM_ARRANGE, flags: MF_STRING, text: "&Arrange Icons", children: &[] },
    RecompMenuItem { id: IDM_REFRESH, flags: MF_STRING, text: "&Refresh\tF5", children: &[] },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HELPINDEX, flags: MF_STRING, text: "&Contents", children: &[] },
    RecompMenuItem { id: IDM_HELPKEYS, flags: MF_STRING, text: "&Search for Help on...", children: &[] },
    RecompMenuItem { id: IDM_HELPHELP, flags: MF_STRING, text: "&How to Use Help", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ABOUT, flags: MF_STRING, text: "&About File Manager...", children: &[] },
];

pub const MENU_WINFILE_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Disk", children: MENU_DISK_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Tree", children: MENU_TREE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Options", children: MENU_OPTIONS_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Window", children: MENU_WINDOW_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

// ============================================================================
// Authentic Win32 RT_ACCELERATOR Table
// ============================================================================

pub const ACCEL_WINFILE: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY, key: VK_RETURN, cmd: IDM_OPEN as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F7, cmd: IDM_MOVE as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F8, cmd: IDM_COPY as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_DELETE, cmd: IDM_DELETE as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_RETURN, cmd: IDM_ATTRIBS as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_ADD, cmd: IDM_EXPONE as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_MULTIPLY, cmd: IDM_EXPSUB as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_MULTIPLY, cmd: IDM_EXPALL as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_SUBTRACT, cmd: IDM_COLLAPSE as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F5, cmd: IDM_REFRESH as u16 },
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: VK_F4, cmd: IDM_TILEHORIZONTALLY as u16 },
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: VK_F5, cmd: IDM_CASCADE as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F1, cmd: IDM_HELPINDEX as u16 },
];

// ============================================================================
// Virtual Filesystem, MDI Window, and File Manager State Types
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WinfileActiveDialog {
    MainMdi,
    Run,
    Move,
    Copy,
    Delete,
    Rename,
    MakeDir,
    Attribs,
    Search,
    Confirm,
    Include,
    Label,
    About,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewPaneMode {
    TreeAndDir,
    TreeOnly,
    DirOnly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewDetailMode {
    NameOnly,
    AllDetails,
    PartialDetails,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SortBy {
    Name,
    Type,
    Size,
    Date,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MdiLayoutMode {
    Normal,
    Cascaded,
    Tiled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileAttributes {
    pub read_only: bool,
    pub hidden: bool,
    pub system: bool,
    pub archive: bool,
    pub directory: bool,
}

impl FileAttributes {
    pub const fn file(read_only: bool, hidden: bool, system: bool, archive: bool) -> Self {
        Self {
            read_only,
            hidden,
            system,
            archive,
            directory: false,
        }
    }

    pub const fn dir() -> Self {
        Self {
            read_only: false,
            hidden: false,
            system: false,
            archive: false,
            directory: true,
        }
    }

    pub fn format_short(self) -> String {
        let mut s = String::with_capacity(4);
        if self.read_only {
            s.push('r');
        }
        if self.hidden {
            s.push('h');
        }
        if self.system {
            s.push('s');
        }
        if self.archive {
            s.push('a');
        }
        if s.is_empty() {
            s.push('-');
        }
        s
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VfsEntry {
    pub parent_dir: String,
    pub name: String,
    pub size: u64,
    pub date_str: String,
    pub date_sort_key: u32,
    pub attrs: FileAttributes,
}

impl VfsEntry {
    pub fn full_path(&self) -> String {
        if self.parent_dir.ends_with('\\') {
            format!("{}{}", self.parent_dir, self.name)
        } else {
            format!("{}\\{}", self.parent_dir, self.name)
        }
    }

    pub fn extension(&self) -> &str {
        match self.name.rsplit_once('.') {
            Some((_, ext)) => ext,
            None => "",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DriveInfo {
    pub letter: char,
    pub label: String,
    pub free_kb: u64,
    pub total_kb: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfirmOptions {
    pub file_delete: bool,
    pub dir_delete: bool,
    pub file_replace: bool,
    pub mouse_action: bool,
    pub disk_commands: bool,
}

impl Default for ConfirmOptions {
    fn default() -> Self {
        Self {
            file_delete: true,
            dir_delete: true,
            file_replace: true,
            mouse_action: true,
            disk_commands: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IncludeFilter {
    pub pattern: String,
    pub dirs: bool,
    pub programs: bool,
    pub documents: bool,
    pub other: bool,
    pub show_hidden_system: bool,
}

impl Default for IncludeFilter {
    fn default() -> Self {
        Self {
            pattern: "*.*".to_string(),
            dirs: true,
            programs: true,
            documents: true,
            other: true,
            show_hidden_system: false,
        }
    }
}

#[derive(Clone, Debug)]
pub struct MdiChildWindow {
    pub id: u32,
    pub drive: char,
    pub current_dir: String,
    pub expanded_dirs: Vec<String>,
    pub selected_file_idx: usize,
    pub pane_mode: ViewPaneMode,
    pub detail_mode: ViewDetailMode,
    pub sort_by: SortBy,
    pub split_percent: u32,
    pub filter: IncludeFilter,
}

impl MdiChildWindow {
    pub fn new(id: u32, drive: char, current_dir: impl Into<String>) -> Self {
        let dir = current_dir.into();
        let root = format!("{}:\\", drive);
        let mut expanded_dirs = vec![root.clone()];
        if !dir.eq_ignore_ascii_case(&root) {
            expanded_dirs.push(dir.clone());
        }
        Self {
            id,
            drive,
            current_dir: dir,
            expanded_dirs,
            selected_file_idx: 0,
            pane_mode: ViewPaneMode::TreeAndDir,
            detail_mode: ViewDetailMode::AllDetails,
            sort_by: SortBy::Name,
            split_percent: 35,
            filter: IncludeFilter::default(),
        }
    }

    pub fn title(&self) -> String {
        if self.current_dir.ends_with('\\') {
            format!("{}{}", self.current_dir, self.filter.pattern)
        } else {
            format!("{}\\{}", self.current_dir, self.filter.pattern)
        }
    }
}

#[derive(Clone, Debug)]
pub struct WinfileExeRecomp {
    pub active_dialog: WinfileActiveDialog,
    pub dialog_tree: RecompDialogTree,
    pub drives: Vec<DriveInfo>,
    pub entries: Vec<VfsEntry>,
    pub mdi_children: Vec<MdiChildWindow>,
    pub active_mdi: usize,
    pub next_mdi_id: u32,
    pub mdi_layout: MdiLayoutMode,
    pub indicate_expandable: bool,
    pub show_status_bar: bool,
    pub minimize_on_use: bool,
    pub save_settings_on_exit: bool,
    pub confirm: ConfirmOptions,
    pub last_run_command: Option<String>,
    pub last_run_minimized: bool,
    pub last_search_results: Vec<String>,
    pub refresh_count: u32,
    pub status_message: String,
    pub closed: bool,
    // Pending modal fields
    pub pending_from: String,
    pub pending_to: String,
    pub pending_name: String,
    pub pending_dir: String,
    pub pending_bool_flags: [bool; 5],
}

impl Default for WinfileExeRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinfileExeRecomp {
    pub fn new() -> Self {
        let drives = vec![
            DriveInfo {
                letter: 'A',
                label: "BOOTDISK".to_string(),
                free_kb: 712,
                total_kb: 1440,
            },
            DriveInfo {
                letter: 'C',
                label: "MS-DOS_6".to_string(),
                free_kb: 42_840,
                total_kb: 81_920,
            },
            DriveInfo {
                letter: 'D',
                label: "WIN31_CD".to_string(),
                free_kb: 0,
                total_kb: 650_000,
            },
        ];

        let entries = default_win31_vfs();
        let mdi_children = vec![MdiChildWindow::new(1, 'C', "C:\\WINDOWS")];
        let dialog_tree =
            RecompDialogTree::from_spec(&DLG_WINFILE_MAIN, 0x0001_0000, DialogBaseUnits::MS_SHELL_DLG_8);

        let mut app = Self {
            active_dialog: WinfileActiveDialog::MainMdi,
            dialog_tree,
            drives,
            entries,
            mdi_children,
            active_mdi: 0,
            next_mdi_id: 2,
            mdi_layout: MdiLayoutMode::Normal,
            indicate_expandable: true,
            show_status_bar: true,
            minimize_on_use: false,
            save_settings_on_exit: true,
            confirm: ConfirmOptions::default(),
            last_run_command: None,
            last_run_minimized: false,
            last_search_results: Vec::new(),
            refresh_count: 0,
            status_message: String::new(),
            closed: false,
            pending_from: String::new(),
            pending_to: String::new(),
            pending_name: String::new(),
            pending_dir: String::new(),
            pending_bool_flags: [false; 5],
        };
        app.sync_active_tree();
        app
    }

    pub fn active_child(&self) -> &MdiChildWindow {
        &self.mdi_children[self.active_mdi]
    }

    pub fn active_child_mut(&mut self) -> &mut MdiChildWindow {
        &mut self.mdi_children[self.active_mdi]
    }

    pub fn current_drive_info(&self) -> &DriveInfo {
        let letter = self.active_child().drive;
        self.drives
            .iter()
            .find(|d| d.letter == letter)
            .unwrap_or(&self.drives[1])
    }

    /// Returns visible directory paths for the active drive's directory tree in order.
    pub fn visible_tree_dirs(&self) -> Vec<String> {
        let child = self.active_child();
        let root = format!("{}:\\", child.drive);
        let mut all_dirs: Vec<String> = self
            .entries
            .iter()
            .filter(|e| e.attrs.directory && e.parent_dir.starts_with(&root))
            .map(|e| e.full_path())
            .collect();
        all_dirs.sort_by(|a, b| a.to_ascii_uppercase().cmp(&b.to_ascii_uppercase()));
        all_dirs.dedup();

        let mut out = vec![root.clone()];
        for dir in all_dirs {
            let parent = parent_path(&dir);
            if child
                .expanded_dirs
                .iter()
                .any(|exp| exp.eq_ignore_ascii_case(&parent))
            {
                out.push(dir);
            }
        }
        out
    }

    /// Returns the filtered and sorted entries in the active MDI child's current directory.
    pub fn visible_file_entries(&self) -> Vec<VfsEntry> {
        let child = self.active_child();
        let cur = child.current_dir.as_str();
        let filter = &child.filter;

        let mut list: Vec<VfsEntry> = self
            .entries
            .iter()
            .filter(|e| e.parent_dir.eq_ignore_ascii_case(cur))
            .filter(|e| {
                if (e.attrs.hidden || e.attrs.system) && !filter.show_hidden_system {
                    return false;
                }
                if e.attrs.directory {
                    return filter.dirs;
                }
                if !wildcard_match(&filter.pattern, &e.name) {
                    return false;
                }
                let ext = e.extension().to_ascii_uppercase();
                let is_prog = matches!(ext.as_str(), "EXE" | "COM" | "BAT" | "PIF");
                let is_doc = matches!(ext.as_str(), "TXT" | "INI" | "WRI" | "HLP" | "DOC");
                if is_prog {
                    filter.programs
                } else if is_doc {
                    filter.documents
                } else {
                    filter.other
                }
            })
            .cloned()
            .collect();

        list.sort_by(|a, b| {
            // Directories always sort first in Windows 3.1 File Manager
            b.attrs.directory.cmp(&a.attrs.directory).then_with(|| {
                match child.sort_by {
                    SortBy::Name => a.name.to_ascii_uppercase().cmp(&b.name.to_ascii_uppercase()),
                    SortBy::Type => a
                        .extension()
                        .to_ascii_uppercase()
                        .cmp(&b.extension().to_ascii_uppercase())
                        .then_with(|| a.name.to_ascii_uppercase().cmp(&b.name.to_ascii_uppercase())),
                    SortBy::Size => b
                        .size
                        .cmp(&a.size)
                        .then_with(|| a.name.to_ascii_uppercase().cmp(&b.name.to_ascii_uppercase())),
                    SortBy::Date => b
                        .date_sort_key
                        .cmp(&a.date_sort_key)
                        .then_with(|| a.name.to_ascii_uppercase().cmp(&b.name.to_ascii_uppercase())),
                }
            })
        });
        list
    }

    pub fn selected_entry(&self) -> Option<VfsEntry> {
        let files = self.visible_file_entries();
        if files.is_empty() {
            return None;
        }
        let idx = self.active_child().selected_file_idx.min(files.len() - 1);
        Some(files[idx].clone())
    }

    /// Opens one of the authentic `winfile.exe` dialog templates in exact HWND order.
    pub fn open_dialog(&mut self, dlg: WinfileActiveDialog) {
        self.active_dialog = dlg;
        let (spec, base_hwnd) = match dlg {
            WinfileActiveDialog::MainMdi => (&DLG_WINFILE_MAIN, 0x0001_0000),
            WinfileActiveDialog::Run => (&DLG_RUN, 0x0002_0000),
            WinfileActiveDialog::Move | WinfileActiveDialog::Copy => (&DLG_MOVE_COPY, 0x0003_0000),
            WinfileActiveDialog::Delete => (&DLG_DELETE, 0x0004_0000),
            WinfileActiveDialog::Rename => (&DLG_RENAME, 0x0005_0000),
            WinfileActiveDialog::MakeDir => (&DLG_MAKEDIR, 0x0006_0000),
            WinfileActiveDialog::Attribs => (&DLG_ATTRIBS, 0x0007_0000),
            WinfileActiveDialog::Search => (&DLG_SEARCH, 0x0008_0000),
            WinfileActiveDialog::Confirm => (&DLG_CONFIRM, 0x0009_0000),
            WinfileActiveDialog::Include => (&DLG_INCLUDE, 0x000A_0000),
            WinfileActiveDialog::Label => (&DLG_LABEL, 0x000B_0000),
            WinfileActiveDialog::About => (&DLG_ABOUT, 0x000C_0000),
        };
        self.dialog_tree =
            RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        if dlg == WinfileActiveDialog::Copy {
            self.dialog_tree.title = "Copy".to_string();
        }
        self.prepare_modal_fields(dlg);
        self.sync_active_tree();
    }

    fn prepare_modal_fields(&mut self, dlg: WinfileActiveDialog) {
        let cur_dir = self.active_child().current_dir.clone();
        let sel_name = self
            .selected_entry()
            .map(|e| e.name)
            .unwrap_or_default();

        match dlg {
            WinfileActiveDialog::MainMdi => {}
            WinfileActiveDialog::Run => {
                self.pending_name = sel_name;
                self.pending_bool_flags = [self.minimize_on_use, false, false, false, false];
            }
            WinfileActiveDialog::Move | WinfileActiveDialog::Copy => {
                self.pending_dir = cur_dir.clone();
                self.pending_from = sel_name;
                self.pending_to = cur_dir;
            }
            WinfileActiveDialog::Delete => {
                self.pending_dir = cur_dir;
                self.pending_from = sel_name;
            }
            WinfileActiveDialog::Rename => {
                self.pending_dir = cur_dir;
                self.pending_from = sel_name.clone();
                self.pending_to = sel_name;
            }
            WinfileActiveDialog::MakeDir => {
                self.pending_dir = cur_dir;
                self.pending_name.clear();
            }
            WinfileActiveDialog::Attribs => {
                let entry = self.selected_entry();
                self.pending_dir = cur_dir;
                if let Some(e) = entry {
                    self.pending_name = e.name;
                    self.pending_bool_flags = [
                        e.attrs.read_only,
                        e.attrs.archive,
                        e.attrs.hidden,
                        e.attrs.system,
                        false,
                    ];
                } else {
                    self.pending_name.clear();
                    self.pending_bool_flags = [false; 5];
                }
            }
            WinfileActiveDialog::Search => {
                self.pending_name = "*.*".to_string();
                self.pending_dir = cur_dir;
                self.pending_bool_flags = [true, false, false, false, false];
            }
            WinfileActiveDialog::Confirm => {
                self.pending_bool_flags = [
                    self.confirm.file_delete,
                    self.confirm.dir_delete,
                    self.confirm.file_replace,
                    self.confirm.mouse_action,
                    self.confirm.disk_commands,
                ];
            }
            WinfileActiveDialog::Include => {
                let f = self.active_child().filter.clone();
                self.pending_name = f.pattern;
                self.pending_bool_flags = [
                    f.dirs,
                    f.programs,
                    f.documents,
                    f.other,
                    f.show_hidden_system,
                ];
            }
            WinfileActiveDialog::Label => {
                self.pending_name = self.current_drive_info().label.clone();
            }
            WinfileActiveDialog::About => {}
        }
    }

    pub fn sync_active_tree(&mut self) {
        match self.active_dialog {
            WinfileActiveDialog::MainMdi => self.sync_main_mdi_tree(),
            WinfileActiveDialog::Run => {
                self.dialog_tree
                    .set_dlg_item_text(IDD_NAME, self.pending_name.clone());
                self.set_control_checked(IDD_LOAD, self.pending_bool_flags[0]);
            }
            WinfileActiveDialog::Move | WinfileActiveDialog::Copy => {
                self.dialog_tree.set_dlg_item_text(
                    IDD_DIR,
                    format!("Current Directory: {}", self.pending_dir),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDD_FROM, self.pending_from.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDD_TO, self.pending_to.clone());
            }
            WinfileActiveDialog::Delete => {
                self.dialog_tree.set_dlg_item_text(
                    IDD_DIR,
                    format!("Current Directory: {}", self.pending_dir),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDD_FROM, self.pending_from.clone());
            }
            WinfileActiveDialog::Rename => {
                self.dialog_tree.set_dlg_item_text(
                    IDD_DIR,
                    format!("Current Directory: {}", self.pending_dir),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDD_FROM, self.pending_from.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDD_TO, self.pending_to.clone());
            }
            WinfileActiveDialog::MakeDir => {
                self.dialog_tree.set_dlg_item_text(
                    IDD_DIR,
                    format!("Current Directory: {}", self.pending_dir),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDD_NAME, self.pending_name.clone());
            }
            WinfileActiveDialog::Attribs => {
                self.dialog_tree
                    .set_dlg_item_text(IDD_NAME, self.pending_name.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDD_DIR, self.pending_dir.clone());
                if let Some(e) = self.selected_entry() {
                    self.dialog_tree
                        .set_dlg_item_text(IDD_DATE, e.date_str.clone());
                    self.dialog_tree
                        .set_dlg_item_text(IDD_SIZE, format!("{} bytes", format_commas(e.size)));
                }
                self.set_control_checked(IDD_READONLY, self.pending_bool_flags[0]);
                self.set_control_checked(IDD_ARCHIVE, self.pending_bool_flags[1]);
                self.set_control_checked(IDD_HIDDEN, self.pending_bool_flags[2]);
                self.set_control_checked(IDD_SYSTEM, self.pending_bool_flags[3]);
            }
            WinfileActiveDialog::Search => {
                self.dialog_tree
                    .set_dlg_item_text(IDD_NAME, self.pending_name.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDD_DIR, self.pending_dir.clone());
                self.set_control_checked(IDD_SEARCHALL, self.pending_bool_flags[0]);
            }
            WinfileActiveDialog::Confirm => {
                self.set_control_checked(IDD_CONFIRM_DELETE, self.pending_bool_flags[0]);
                self.set_control_checked(IDD_CONFIRM_SUBDIR, self.pending_bool_flags[1]);
                self.set_control_checked(IDD_CONFIRM_REPLACE, self.pending_bool_flags[2]);
                self.set_control_checked(IDD_CONFIRM_MOUSE, self.pending_bool_flags[3]);
                self.set_control_checked(IDD_CONFIRM_CONFIG, self.pending_bool_flags[4]);
            }
            WinfileActiveDialog::Include => {
                self.dialog_tree
                    .set_dlg_item_text(IDD_NAME, self.pending_name.clone());
                self.set_control_checked(IDD_DIRS, self.pending_bool_flags[0]);
                self.set_control_checked(IDD_PROGRAMS, self.pending_bool_flags[1]);
                self.set_control_checked(IDD_DOCS, self.pending_bool_flags[2]);
                self.set_control_checked(IDD_OTHER, self.pending_bool_flags[3]);
                self.set_control_checked(IDD_SHOWHIDDEN, self.pending_bool_flags[4]);
            }
            WinfileActiveDialog::Label => {
                self.dialog_tree
                    .set_dlg_item_text(IDD_NAME, self.pending_name.clone());
            }
            WinfileActiveDialog::About => {}
        }
    }

    fn sync_main_mdi_tree(&mut self) {
        let drive = self.current_drive_info().clone();
        let child_title = self.active_child().title();
        let pane_mode = self.active_child().pane_mode;
        let show_status = self.show_status_bar;

        let vol_text = format!("{}: [{}]", drive.letter, drive.label);
        self.dialog_tree
            .set_dlg_item_text(IDC_DRIVE_VOLUME_LABEL, vol_text);
        self.dialog_tree
            .set_dlg_item_text(IDC_MDI_TITLE_BAR, child_title.clone());
        self.dialog_tree.title = format!("File Manager - [{}]", child_title);

        let tree_dirs = self.visible_tree_dirs();
        let files = self.visible_file_entries();
        let total_bytes: u64 = files.iter().map(|f| f.size).sum();

        let status = if !self.status_message.is_empty() {
            self.status_message.clone()
        } else {
            format!(
                "{}: {}KB free   Total {} file(s) ({} bytes)",
                drive.letter,
                format_commas(drive.free_kb),
                files.len(),
                format_commas(total_bytes)
            )
        };
        self.dialog_tree.set_dlg_item_text(IDC_STATUS_BAR, status);

        let tree_summary = tree_dirs.join("\n");
        self.dialog_tree
            .set_dlg_item_text(IDC_DIR_TREE, tree_summary);

        let detail_mode = self.active_child().detail_mode;
        let file_lines: Vec<String> = files
            .iter()
            .map(|f| match detail_mode {
                ViewDetailMode::NameOnly => f.name.clone(),
                ViewDetailMode::AllDetails | ViewDetailMode::PartialDetails => {
                    if f.attrs.directory {
                        format!("{:<14} <DIR>      {}", f.name, f.date_str)
                    } else {
                        format!(
                            "{:<14} {:>10} {} {}",
                            f.name,
                            format_commas(f.size),
                            f.date_str,
                            f.attrs.format_short()
                        )
                    }
                }
            })
            .collect();
        self.dialog_tree
            .set_dlg_item_text(IDC_FILE_LIST, file_lines.join("\n"));

        let cur_letter = drive.letter;
        self.set_control_checked(IDC_DRIVE_A, cur_letter == 'A');
        self.set_control_checked(IDC_DRIVE_C, cur_letter == 'C');
        self.set_control_checked(IDC_DRIVE_D, cur_letter == 'D');

        self.set_control_visible(
            IDC_DIR_TREE,
            matches!(pane_mode, ViewPaneMode::TreeAndDir | ViewPaneMode::TreeOnly),
        );
        self.set_control_visible(IDC_SPLITTER, pane_mode == ViewPaneMode::TreeAndDir);
        self.set_control_visible(
            IDC_FILE_LIST,
            matches!(pane_mode, ViewPaneMode::TreeAndDir | ViewPaneMode::DirOnly),
        );
        self.set_control_visible(IDC_STATUS_BAR, show_status);

        let cur_w = self.dialog_tree.client_size.w;
        let cur_h = self.dialog_tree.client_size.h;
        self.apply_main_mdi_layout(cur_w, cur_h);
    }

    fn compute_main_mdi_layout(&self, width: i32, height: i32) -> MainMdiLayout {
        let w = width.max(240);
        let h = height.max(160);
        let menu_bar = PxRect { x: 0, y: 0, w, h: 18 };
        let drive_bar = PxRect { x: 0, y: 19, w, h: 22 };
        let drive_a = PxRect { x: 6, y: 21, w: 38, h: 18 };
        let drive_c = PxRect { x: 47, y: 21, w: 38, h: 18 };
        let drive_d = PxRect { x: 88, y: 21, w: 38, h: 18 };
        let volume_label = PxRect {
            x: 134,
            y: 23,
            w: (w - 140).max(40),
            h: 14,
        };

        let status_h = if self.show_status_bar { 20 } else { 0 };
        let status_bar = PxRect {
            x: 0,
            y: h - status_h,
            w,
            h: status_h,
        };

        let inner_w = (w - 4).max(100);
        let mdi_title_bar = PxRect {
            x: 2,
            y: 42,
            w: inner_w,
            h: 19,
        };
        let pane_top = 61;
        let pane_h = (h - pane_top - status_h - 2).max(40);
        let splitter_w = 5;
        let split_pct = self.active_child().split_percent.clamp(15, 85) as i32;
        let pane_mode = self.active_child().pane_mode;

        let (dir_tree, splitter, file_list) = match pane_mode {
            ViewPaneMode::TreeAndDir => {
                let tree_w = ((inner_w - splitter_w) * split_pct) / 100;
                let list_x = 2 + tree_w + splitter_w;
                let list_w = (inner_w - tree_w - splitter_w).max(40);
                (
                    PxRect { x: 2, y: pane_top, w: tree_w, h: pane_h },
                    PxRect { x: 2 + tree_w, y: pane_top, w: splitter_w, h: pane_h },
                    PxRect { x: list_x, y: pane_top, w: list_w, h: pane_h },
                )
            }
            ViewPaneMode::TreeOnly => (
                PxRect { x: 2, y: pane_top, w: inner_w, h: pane_h },
                PxRect { x: 0, y: 0, w: 0, h: 0 },
                PxRect { x: 0, y: 0, w: 0, h: 0 },
            ),
            ViewPaneMode::DirOnly => (
                PxRect { x: 0, y: 0, w: 0, h: 0 },
                PxRect { x: 0, y: 0, w: 0, h: 0 },
                PxRect { x: 2, y: pane_top, w: inner_w, h: pane_h },
            ),
        };

        MainMdiLayout {
            menu_bar,
            drive_bar,
            drive_a,
            drive_c,
            drive_d,
            volume_label,
            mdi_title_bar,
            dir_tree,
            splitter,
            file_list,
            status_bar,
        }
    }

    fn apply_main_mdi_layout(&mut self, width: i32, height: i32) {
        if self.active_dialog != WinfileActiveDialog::MainMdi {
            return;
        }
        let layout = self.compute_main_mdi_layout(width, height);
        for c in &mut self.dialog_tree.children {
            match c.control_id {
                IDC_DRIVE_A => c.rect = layout.drive_a,
                IDC_DRIVE_C => c.rect = layout.drive_c,
                IDC_DRIVE_D => c.rect = layout.drive_d,
                IDC_DRIVE_VOLUME_LABEL => c.rect = layout.volume_label,
                IDC_MDI_TITLE_BAR => c.rect = layout.mdi_title_bar,
                IDC_DIR_TREE => c.rect = layout.dir_tree,
                IDC_SPLITTER => c.rect = layout.splitter,
                IDC_FILE_LIST => c.rect = layout.file_list,
                IDC_STATUS_BAR => c.rect = layout.status_bar,
                _ => {}
            }
        }
    }

    fn set_control_checked(&mut self, control_id: u32, checked: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.checked = checked;
        }
    }

    fn set_control_visible(&mut self, control_id: u32, visible: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.visible = visible;
        }
    }

    /// Sets a modal edit field programmatically (simulating WM_SETTEXT / user typing).
    pub fn set_modal_field(&mut self, control_id: u32, text: impl Into<String>) -> bool {
        let val = text.into();
        match control_id {
            IDD_FROM => self.pending_from = val.clone(),
            IDD_TO => self.pending_to = val.clone(),
            IDD_NAME => self.pending_name = val.clone(),
            IDD_DIR => self.pending_dir = val.clone(),
            _ => return false,
        }
        self.dialog_tree.set_dlg_item_text(control_id, val);
        true
    }

    /// Dispatches a keyboard accelerator against `ACCEL_WINFILE`.
    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        if let Some(entry) = ACCEL_WINFILE
            .iter()
            .find(|a| a.virt == virt && a.key == key)
        {
            return self.wm_command(entry.cmd as usize, 0);
        }
        WndProcResult::Unhandled
    }

    /// Primary Win32 `WndProc` / `DlgProc` message dispatcher.
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_active_tree();
                WndProcResult::Handled
            }
            WM_COMMAND => self.wm_command(wparam, lparam),
            WM_NOTIFY => {
                let lp = lparam as i64;
                let code = (lp >> 32) as i32;
                let item = (lp & 0xFFFF_FFFF) as i32;
                self.wm_notify(wparam as u32, code, item)
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height)
            }
            WM_CLOSE => {
                if self.active_dialog != WinfileActiveDialog::MainMdi {
                    self.open_dialog(WinfileActiveDialog::MainMdi);
                    WndProcResult::Handled
                } else {
                    self.closed = true;
                    WndProcResult::Closed
                }
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> WndProcResult {
        let w = width.max(240);
        let h = height.max(160);
        self.dialog_tree.client_size = PxRect { x: 0, y: 0, w, h };
        self.apply_main_mdi_layout(w, h);
        WndProcResult::Handled
    }

    pub fn wm_notify(&mut self, control_id: u32, code: i32, item_index: i32) -> WndProcResult {
        if self.active_dialog != WinfileActiveDialog::MainMdi {
            return WndProcResult::Unhandled;
        }
        match (control_id, code) {
            (IDC_DIR_TREE, TVN_SELCHANGED) => {
                let dirs = self.visible_tree_dirs();
                if item_index >= 0 && (item_index as usize) < dirs.len() {
                    let target = dirs[item_index as usize].clone();
                    let child = self.active_child_mut();
                    child.current_dir = target;
                    child.selected_file_idx = 0;
                    self.status_message.clear();
                    self.sync_active_tree();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_FILE_LIST, LVN_ITEMCHANGED) => {
                let files = self.visible_file_entries();
                if item_index >= 0 && (item_index as usize) < files.len() {
                    self.active_child_mut().selected_file_idx = item_index as usize;
                    self.status_message.clear();
                    self.sync_active_tree();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_FILE_LIST, NM_DBLCLK) => {
                let files = self.visible_file_entries();
                if item_index >= 0 && (item_index as usize) < files.len() {
                    self.active_child_mut().selected_file_idx = item_index as usize;
                    return self.open_selected_entry();
                }
                WndProcResult::Unhandled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_command(&mut self, wparam: usize, _lparam: isize) -> WndProcResult {
        let cmd_id = (wparam & 0xFFFF) as u32;
        if self.active_dialog != WinfileActiveDialog::MainMdi {
            return self.handle_modal_command(cmd_id);
        }

        match cmd_id {
            // Drive bar selection
            IDC_DRIVE_A => self.switch_drive('A'),
            IDC_DRIVE_C => self.switch_drive('C'),
            IDC_DRIVE_D => self.switch_drive('D'),

            // File menu
            IDM_OPEN => self.open_selected_entry(),
            IDM_MOVE => {
                self.open_dialog(WinfileActiveDialog::Move);
                WndProcResult::Handled
            }
            IDM_COPY => {
                self.open_dialog(WinfileActiveDialog::Copy);
                WndProcResult::Handled
            }
            IDM_DELETE => {
                self.open_dialog(WinfileActiveDialog::Delete);
                WndProcResult::Handled
            }
            IDM_RENAME => {
                self.open_dialog(WinfileActiveDialog::Rename);
                WndProcResult::Handled
            }
            IDM_ATTRIBS => {
                self.open_dialog(WinfileActiveDialog::Attribs);
                WndProcResult::Handled
            }
            IDM_RUN => {
                self.open_dialog(WinfileActiveDialog::Run);
                WndProcResult::Handled
            }
            IDM_MAKEDIR => {
                self.open_dialog(WinfileActiveDialog::MakeDir);
                WndProcResult::Handled
            }
            IDM_SEARCH => {
                self.open_dialog(WinfileActiveDialog::Search);
                WndProcResult::Handled
            }
            IDM_PRINT => {
                if let Some(entry) = self.selected_entry() {
                    self.status_message = format!("Printed {}", entry.name);
                    self.sync_active_tree();
                }
                WndProcResult::Handled
            }
            IDM_ASSOCIATE | IDM_SELECT => {
                self.status_message = "File association / selection ready".to_string();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_EXIT => {
                self.closed = true;
                WndProcResult::Closed
            }

            // Disk menu
            IDM_LABEL => {
                self.open_dialog(WinfileActiveDialog::Label);
                WndProcResult::Handled
            }
            IDM_SELDRIVE => {
                let next = match self.active_child().drive {
                    'A' => 'C',
                    'C' => 'D',
                    _ => 'A',
                };
                self.switch_drive(next)
            }
            IDM_DISKCOPY | IDM_FORMAT | IDM_SYSDISK | IDM_CONNECT => {
                self.status_message = format!("Disk command {} completed", cmd_id);
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Tree menu
            IDM_EXPONE => {
                let cur = self.active_child().current_dir.clone();
                self.expand_dir_one(&cur);
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_EXPSUB => {
                let cur = self.active_child().current_dir.clone();
                self.expand_dir_branch(&cur);
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_EXPALL => {
                let root = format!("{}:\\", self.active_child().drive);
                self.expand_dir_branch(&root);
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_COLLAPSE => {
                let cur = self.active_child().current_dir.clone();
                self.collapse_dir_branch(&cur);
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_ADDPLUSES => {
                self.indicate_expandable = !self.indicate_expandable;
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // View menu
            IDM_BOTH => {
                self.active_child_mut().pane_mode = ViewPaneMode::TreeAndDir;
                self.sync_active_tree();
                let sz = self.dialog_tree.client_size;
                self.wm_size(sz.w, sz.h)
            }
            IDM_TREEONLY => {
                self.active_child_mut().pane_mode = ViewPaneMode::TreeOnly;
                self.sync_active_tree();
                let sz = self.dialog_tree.client_size;
                self.wm_size(sz.w, sz.h)
            }
            IDM_DIRONLY => {
                self.active_child_mut().pane_mode = ViewPaneMode::DirOnly;
                self.sync_active_tree();
                let sz = self.dialog_tree.client_size;
                self.wm_size(sz.w, sz.h)
            }
            IDM_SPLIT => {
                let cur = self.active_child().split_percent;
                self.active_child_mut().split_percent = if cur < 50 { 50 } else { 35 };
                let sz = self.dialog_tree.client_size;
                self.wm_size(sz.w, sz.h)
            }
            IDM_VNAME => {
                self.active_child_mut().detail_mode = ViewDetailMode::NameOnly;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_VDETAILS => {
                self.active_child_mut().detail_mode = ViewDetailMode::AllDetails;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_VOTHER => {
                self.active_child_mut().detail_mode = ViewDetailMode::PartialDetails;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_BYNAME => {
                self.active_child_mut().sort_by = SortBy::Name;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_BYTYPE => {
                self.active_child_mut().sort_by = SortBy::Type;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_BYSIZE => {
                self.active_child_mut().sort_by = SortBy::Size;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_BYDATE => {
                self.active_child_mut().sort_by = SortBy::Date;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_VINCLUDE => {
                self.open_dialog(WinfileActiveDialog::Include);
                WndProcResult::Handled
            }

            // Options menu
            IDM_CONFIRM => {
                self.open_dialog(WinfileActiveDialog::Confirm);
                WndProcResult::Handled
            }
            IDM_STATUSBAR => {
                self.show_status_bar = !self.show_status_bar;
                self.sync_active_tree();
                let sz = self.dialog_tree.client_size;
                self.wm_size(sz.w, sz.h)
            }
            IDM_MINONRUN => {
                self.minimize_on_use = !self.minimize_on_use;
                WndProcResult::Handled
            }
            IDM_SAVESETTINGS => {
                self.save_settings_on_exit = !self.save_settings_on_exit;
                WndProcResult::Handled
            }
            IDM_FONT => {
                self.status_message = "Font: MS Sans Serif 8pt".to_string();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Window menu
            IDM_NEWWINDOW => {
                let cloned = self.active_child().clone();
                let new_id = self.next_mdi_id;
                self.next_mdi_id += 1;
                let mut child = cloned;
                child.id = new_id;
                self.mdi_children.push(child);
                self.active_mdi = self.mdi_children.len() - 1;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_CASCADE => {
                self.mdi_layout = MdiLayoutMode::Cascaded;
                self.status_message =
                    format!("Cascaded {} MDI window(s)", self.mdi_children.len());
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_TILEHORIZONTALLY => {
                self.mdi_layout = MdiLayoutMode::Tiled;
                self.status_message = format!("Tiled {} MDI window(s)", self.mdi_children.len());
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_ARRANGE => {
                self.status_message = "Arranged icons".to_string();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_REFRESH => {
                self.refresh_count += 1;
                self.status_message.clear();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Help menu
            IDM_HELPINDEX | IDM_HELPKEYS | IDM_HELPHELP => {
                self.status_message = "Windows 3.1 File Manager Help".to_string();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_ABOUT => {
                self.open_dialog(WinfileActiveDialog::About);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_modal_command(&mut self, cmd_id: u32) -> WndProcResult {
        if cmd_id == IDCANCEL {
            self.open_dialog(WinfileActiveDialog::MainMdi);
            return WndProcResult::Handled;
        }
        if cmd_id == IDD_HELP {
            self.status_message = "Dialog Help".to_string();
            return WndProcResult::Handled;
        }

        // Handle checkbox toggles in modal dialogs
        match (self.active_dialog, cmd_id) {
            (WinfileActiveDialog::Run, IDD_LOAD) => {
                self.pending_bool_flags[0] = !self.pending_bool_flags[0];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Attribs, IDD_READONLY) => {
                self.pending_bool_flags[0] = !self.pending_bool_flags[0];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Attribs, IDD_ARCHIVE) => {
                self.pending_bool_flags[1] = !self.pending_bool_flags[1];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Attribs, IDD_HIDDEN) => {
                self.pending_bool_flags[2] = !self.pending_bool_flags[2];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Attribs, IDD_SYSTEM) => {
                self.pending_bool_flags[3] = !self.pending_bool_flags[3];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Search, IDD_SEARCHALL) => {
                self.pending_bool_flags[0] = !self.pending_bool_flags[0];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Confirm, IDD_CONFIRM_DELETE) => {
                self.pending_bool_flags[0] = !self.pending_bool_flags[0];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Confirm, IDD_CONFIRM_SUBDIR) => {
                self.pending_bool_flags[1] = !self.pending_bool_flags[1];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Confirm, IDD_CONFIRM_REPLACE) => {
                self.pending_bool_flags[2] = !self.pending_bool_flags[2];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Confirm, IDD_CONFIRM_MOUSE) => {
                self.pending_bool_flags[3] = !self.pending_bool_flags[3];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Confirm, IDD_CONFIRM_CONFIG) => {
                self.pending_bool_flags[4] = !self.pending_bool_flags[4];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Include, IDD_DIRS) => {
                self.pending_bool_flags[0] = !self.pending_bool_flags[0];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Include, IDD_PROGRAMS) => {
                self.pending_bool_flags[1] = !self.pending_bool_flags[1];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Include, IDD_DOCS) => {
                self.pending_bool_flags[2] = !self.pending_bool_flags[2];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Include, IDD_OTHER) => {
                self.pending_bool_flags[3] = !self.pending_bool_flags[3];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            (WinfileActiveDialog::Include, IDD_SHOWHIDDEN) => {
                self.pending_bool_flags[4] = !self.pending_bool_flags[4];
                self.sync_active_tree();
                return WndProcResult::Handled;
            }
            _ => {}
        }

        if cmd_id != IDOK {
            return WndProcResult::Unhandled;
        }

        match self.active_dialog {
            WinfileActiveDialog::Run => {
                let cmd = self.pending_name.trim().to_string();
                if !cmd.is_empty() {
                    self.last_run_command = Some(cmd.clone());
                    self.last_run_minimized = self.pending_bool_flags[0];
                    self.status_message = format!("Executed {}", cmd);
                }
            }
            WinfileActiveDialog::Move => {
                self.commit_move_or_copy(true);
            }
            WinfileActiveDialog::Copy => {
                self.commit_move_or_copy(false);
            }
            WinfileActiveDialog::Delete => {
                let cur = self.pending_dir.clone();
                let target = self.pending_from.trim().to_string();
                let before = self.entries.len();
                self.entries.retain(|e| {
                    !(e.parent_dir.eq_ignore_ascii_case(&cur)
                        && e.name.eq_ignore_ascii_case(&target))
                });
                if self.entries.len() < before {
                    self.status_message = format!("Deleted {}", target);
                }
            }
            WinfileActiveDialog::Rename => {
                let cur = self.pending_dir.clone();
                let from = self.pending_from.trim().to_string();
                let to = self.pending_to.trim().to_string();
                if !to.is_empty() {
                    if let Some(entry) = self.entries.iter_mut().find(|e| {
                        e.parent_dir.eq_ignore_ascii_case(&cur)
                            && e.name.eq_ignore_ascii_case(&from)
                    }) {
                        entry.name = to.clone();
                        self.status_message = format!("Renamed {} to {}", from, to);
                    }
                }
            }
            WinfileActiveDialog::MakeDir => {
                let cur = self.pending_dir.clone();
                let name = self.pending_name.trim().to_ascii_uppercase();
                if !name.is_empty()
                    && !self.entries.iter().any(|e| {
                        e.parent_dir.eq_ignore_ascii_case(&cur)
                            && e.name.eq_ignore_ascii_case(&name)
                    })
                {
                    self.entries.push(VfsEntry {
                        parent_dir: cur.clone(),
                        name: name.clone(),
                        size: 0,
                        date_str: "3/10/92 3:10:00am".to_string(),
                        date_sort_key: 19920310,
                        attrs: FileAttributes::dir(),
                    });
                    self.expand_dir_one(&cur);
                    self.status_message = format!("Created directory {}", name);
                }
            }
            WinfileActiveDialog::Attribs => {
                let cur = self.pending_dir.clone();
                let name = self.pending_name.clone();
                if let Some(entry) = self.entries.iter_mut().find(|e| {
                    e.parent_dir.eq_ignore_ascii_case(&cur) && e.name.eq_ignore_ascii_case(&name)
                }) {
                    entry.attrs.read_only = self.pending_bool_flags[0];
                    entry.attrs.archive = self.pending_bool_flags[1];
                    entry.attrs.hidden = self.pending_bool_flags[2];
                    entry.attrs.system = self.pending_bool_flags[3];
                    self.status_message = format!("Updated attributes for {}", name);
                }
            }
            WinfileActiveDialog::Search => {
                let pat = self.pending_name.trim().to_string();
                let start = self.pending_dir.trim().to_ascii_uppercase();
                let recursive = self.pending_bool_flags[0];
                self.last_search_results = self
                    .entries
                    .iter()
                    .filter(|e| {
                        let parent_up = e.parent_dir.to_ascii_uppercase();
                        let in_scope = if recursive {
                            parent_up == start || parent_up.starts_with(&format!("{}\\", start.trim_end_matches('\\')))
                        } else {
                            parent_up == start
                        };
                        in_scope && wildcard_match(&pat, &e.name)
                    })
                    .map(|e| e.full_path())
                    .collect();
                self.status_message = format!(
                    "Search found {} match(es) for {}",
                    self.last_search_results.len(),
                    pat
                );
            }
            WinfileActiveDialog::Confirm => {
                self.confirm.file_delete = self.pending_bool_flags[0];
                self.confirm.dir_delete = self.pending_bool_flags[1];
                self.confirm.file_replace = self.pending_bool_flags[2];
                self.confirm.mouse_action = self.pending_bool_flags[3];
                self.confirm.disk_commands = self.pending_bool_flags[4];
            }
            WinfileActiveDialog::Include => {
                let pat = if self.pending_name.trim().is_empty() {
                    "*.*".to_string()
                } else {
                    self.pending_name.trim().to_string()
                };
                let flags = self.pending_bool_flags;
                let filter = &mut self.active_child_mut().filter;
                filter.pattern = pat;
                filter.dirs = flags[0];
                filter.programs = flags[1];
                filter.documents = flags[2];
                filter.other = flags[3];
                filter.show_hidden_system = flags[4];
            }
            WinfileActiveDialog::Label => {
                let new_label = self.pending_name.trim().to_ascii_uppercase();
                let letter = self.active_child().drive;
                if let Some(d) = self.drives.iter_mut().find(|d| d.letter == letter) {
                    d.label = new_label.chars().take(11).collect();
                }
            }
            WinfileActiveDialog::About | WinfileActiveDialog::MainMdi => {}
        }

        self.open_dialog(WinfileActiveDialog::MainMdi);
        WndProcResult::Handled
    }

    fn commit_move_or_copy(&mut self, is_move: bool) {
        let cur = self.pending_dir.clone();
        let from = self.pending_from.trim().to_string();
        let to = self.pending_to.trim().to_string();
        if from.is_empty() || to.is_empty() {
            return;
        }
        let idx = self.entries.iter().position(|e| {
            e.parent_dir.eq_ignore_ascii_case(&cur) && e.name.eq_ignore_ascii_case(&from)
        });
        let Some(pos) = idx else {
            return;
        };

        // Determine if `to` is an existing directory or a new filename in `cur`
        let to_is_dir = to.ends_with('\\')
            || self
                .entries
                .iter()
                .any(|e| e.attrs.directory && e.full_path().eq_ignore_ascii_case(&to));

        let (dest_dir, dest_name) = if to_is_dir {
            (normalize_dir_path(&to), self.entries[pos].name.clone())
        } else if let Some((dir_part, file_part)) = to.rsplit_once('\\') {
            (normalize_dir_path(dir_part), file_part.to_ascii_uppercase())
        } else {
            (cur.clone(), to.to_ascii_uppercase())
        };

        if is_move {
            self.entries[pos].parent_dir = dest_dir;
            self.entries[pos].name = dest_name.clone();
            self.status_message = format!("Moved {} to {}", from, to);
        } else {
            let mut cloned = self.entries[pos].clone();
            cloned.parent_dir = dest_dir;
            cloned.name = dest_name;
            self.entries.push(cloned);
            self.status_message = format!("Copied {} to {}", from, to);
        }
    }

    fn switch_drive(&mut self, letter: char) -> WndProcResult {
        if !self.drives.iter().any(|d| d.letter == letter) {
            return WndProcResult::Unhandled;
        }
        let root = format!("{}:\\", letter);
        let child = self.active_child_mut();
        child.drive = letter;
        child.current_dir = root.clone();
        child.selected_file_idx = 0;
        if !child
            .expanded_dirs
            .iter()
            .any(|d| d.eq_ignore_ascii_case(&root))
        {
            child.expanded_dirs.push(root);
        }
        self.status_message.clear();
        self.sync_active_tree();
        WndProcResult::Handled
    }

    fn open_selected_entry(&mut self) -> WndProcResult {
        let Some(entry) = self.selected_entry() else {
            return WndProcResult::Handled;
        };
        if entry.attrs.directory {
            let target = entry.full_path();
            let parent = entry.parent_dir.clone();
            self.expand_dir_one(&parent);
            let child = self.active_child_mut();
            child.current_dir = target;
            child.selected_file_idx = 0;
            self.status_message.clear();
            self.sync_active_tree();
        } else {
            let full = entry.full_path();
            self.last_run_command = Some(full.clone());
            self.last_run_minimized = self.minimize_on_use;
            self.status_message = format!("Opened {}", full);
            self.sync_active_tree();
        }
        WndProcResult::Handled
    }

    fn expand_dir_one(&mut self, dir: &str) {
        let child = self.active_child_mut();
        if !child
            .expanded_dirs
            .iter()
            .any(|d| d.eq_ignore_ascii_case(dir))
        {
            child.expanded_dirs.push(dir.to_string());
        }
    }

    fn expand_dir_branch(&mut self, prefix: &str) {
        let prefix_up = prefix.trim_end_matches('\\').to_ascii_uppercase();
        let mut to_add = vec![prefix.to_string()];
        for e in &self.entries {
            if e.attrs.directory {
                let full = e.full_path();
                let full_up = full.to_ascii_uppercase();
                if full_up == prefix_up || full_up.starts_with(&format!("{}\\", prefix_up)) {
                    to_add.push(full);
                }
            }
        }
        let child = self.active_child_mut();
        for dir in to_add {
            if !child
                .expanded_dirs
                .iter()
                .any(|d| d.eq_ignore_ascii_case(&dir))
            {
                child.expanded_dirs.push(dir);
            }
        }
    }

    fn collapse_dir_branch(&mut self, prefix: &str) {
        let prefix_up = prefix.trim_end_matches('\\').to_ascii_uppercase();
        let child = self.active_child_mut();
        child.expanded_dirs.retain(|d| {
            let up = d.trim_end_matches('\\').to_ascii_uppercase();
            !(up == prefix_up || up.starts_with(&format!("{}\\", prefix_up)))
        });
    }

    fn dir_has_subdirs(&self, dir: &str) -> bool {
        self.entries
            .iter()
            .any(|e| e.attrs.directory && e.parent_dir.eq_ignore_ascii_case(dir))
    }

    fn dir_is_expanded(&self, dir: &str) -> bool {
        self.active_child()
            .expanded_dirs
            .iter()
            .any(|d| d.eq_ignore_ascii_case(dir))
    }

    /// Renders the live Windows 3.1 File Manager MDI workspace or active modal dialog to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _font_guard = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&WIN31_BG_RGBA);
        }
        if w < 16 || h < 16 {
            return buf;
        }

        if self.active_dialog == WinfileActiveDialog::MainMdi {
            self.render_main_mdi(&mut buf, w, h);
        } else {
            self.render_modal_dialog(&mut buf, w, h);
        }

        buf
    }

    fn render_main_mdi(&self, buf: &mut [u8], w: usize, h: usize) {
        let layout = self.compute_main_mdi_layout(w as i32, h as i32);
        let ui_font = TextStyle::regular(11.0);
        let bold_font = TextStyle::bold(11.0);

        // 1. Windows 3.1 menu bar strip (white fill, 1px black bottom rule, underlined mnemonics)
        fill_rect(buf, w, h, layout.menu_bar, WIN31_WHITE_RGBA);
        draw_hline(buf, w, h, 0, w as i32, layout.menu_bar.h, WIN31_BLACK_RGBA);
        let mut mx = 6;
        for item in MENU_WINFILE_MAIN {
            let advance = draw_mnemonic_text_rgba32(
                buf,
                w,
                h,
                mx,
                4,
                item.text,
                WIN31_BLACK_RGBA,
                ui_font,
                w as i32 - 4,
            );
            mx += advance + 12;
        }

        // 2. Real Drive Bar (WFS_Drives): silver bar with 16-color Floppy/HDD/CD icons + drive letters
        fill_rect(buf, w, h, layout.drive_bar, WIN31_BG_RGBA);
        draw_hline(buf, w, h, 0, w as i32, layout.drive_bar.y, WIN31_WHITE_RGBA);
        draw_hline(
            buf,
            w,
            h,
            0,
            w as i32,
            layout.drive_bar.y + layout.drive_bar.h,
            WIN31_BLACK_RGBA,
        );

        let cur_drive = self.active_child().drive;
        let drive_specs = [
            ('A', layout.drive_a, ICON_DRIVE_FLOPPY),
            ('C', layout.drive_c, ICON_DRIVE_FIXED),
            ('D', layout.drive_d, ICON_DRIVE_CDROM),
        ];
        for (letter, rect, sprite) in drive_specs {
            let is_active = cur_drive == letter;
            draw_drive_button(buf, w, h, rect, letter, sprite, is_active, ui_font);
        }

        // Volume label beside drive buttons
        let drive_info = self.current_drive_info();
        let vol_text = format!("{}: [{}]", drive_info.letter, drive_info.label);
        draw_text_rgba32(
            buf,
            w,
            layout.volume_label.x,
            layout.volume_label.y + 2,
            &vol_text,
            WIN31_BLACK_RGBA,
            ui_font,
            (layout.volume_label.x + layout.volume_label.w).min(w as i32 - 4),
        );

        // 3. MDI Child Frame & Classic Win 3.1 Navy Title Bar
        let mdi_bottom = if self.show_status_bar {
            layout.status_bar.y - 1
        } else {
            h as i32 - 1
        };
        let mdi_frame = PxRect {
            x: layout.mdi_title_bar.x,
            y: layout.mdi_title_bar.y,
            w: layout.mdi_title_bar.w,
            h: (mdi_bottom - layout.mdi_title_bar.y).max(20),
        };
        draw_rect_border(buf, w, h, mdi_frame, WIN31_BLACK_RGBA);

        let title_r = layout.mdi_title_bar;
        fill_rect(buf, w, h, title_r, WIN31_NAVY_RGBA);
        draw_rect_border(buf, w, h, title_r, WIN31_BLACK_RGBA);

        // Left MDI system menu box (-)
        let btn_size = (title_r.h - 2).max(12);
        let sys_box = PxRect {
            x: title_r.x + 1,
            y: title_r.y + 1,
            w: btn_size,
            h: btn_size,
        };
        fill_rect(buf, w, h, sys_box, WIN31_BG_RGBA);
        draw_vline(
            buf,
            w,
            h,
            sys_box.x + sys_box.w,
            title_r.y,
            title_r.y + title_r.h,
            WIN31_BLACK_RGBA,
        );
        // Classic Win 3.1 horizontal bar inside system menu box
        let bar_y = sys_box.y + sys_box.h / 2 - 1;
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: sys_box.x + 3, y: bar_y, w: sys_box.w - 6, h: 3 },
            WIN31_WHITE_RGBA,
        );
        draw_rect_border(
            buf,
            w,
            h,
            PxRect { x: sys_box.x + 3, y: bar_y, w: sys_box.w - 6, h: 3 },
            WIN31_BLACK_RGBA,
        );
        draw_hline(
            buf,
            w,
            h,
            sys_box.x + 4,
            sys_box.x + sys_box.w - 2,
            bar_y + 3,
            WIN31_DKGRAY_RGBA,
        );

        // Right MDI minimize (down triangle) & maximize/restore (up triangle) buttons
        let max_box = PxRect {
            x: title_r.x + title_r.w - 1 - btn_size,
            y: title_r.y + 1,
            w: btn_size,
            h: btn_size,
        };
        let min_box = PxRect {
            x: max_box.x - 1 - btn_size,
            y: title_r.y + 1,
            w: btn_size,
            h: btn_size,
        };
        draw_win31_bevel_button(buf, w, h, min_box, false);
        draw_vline(
            buf,
            w,
            h,
            min_box.x - 1,
            title_r.y,
            title_r.y + title_r.h,
            WIN31_BLACK_RGBA,
        );
        draw_triangle_down(
            buf,
            w,
            h,
            min_box.x + min_box.w / 2,
            min_box.y + min_box.h / 2 - 1,
            3,
            WIN31_BLACK_RGBA,
        );

        draw_win31_bevel_button(buf, w, h, max_box, false);
        draw_vline(
            buf,
            w,
            h,
            max_box.x - 1,
            title_r.y,
            title_r.y + title_r.h,
            WIN31_BLACK_RGBA,
        );
        draw_triangle_up(
            buf,
            w,
            h,
            max_box.x + max_box.w / 2,
            max_box.y + max_box.h / 2 - 2,
            3,
            WIN31_BLACK_RGBA,
        );

        // Centered bold white MDI child caption
        let child_title = self.active_child().title();
        let caption_left = sys_box.x + sys_box.w + 4;
        let caption_right = min_box.x - 4;
        let caption_w = measure_text_px(&child_title, bold_font);
        let caption_x = (caption_left + ((caption_right - caption_left - caption_w) / 2)).max(caption_left);
        draw_text_rgba32(
            buf,
            w,
            caption_x,
            title_r.y + 4,
            &child_title,
            WIN31_WHITE_RGBA,
            bold_font,
            caption_right,
        );

        // 4. Split Directory Tree Pane (IDC_DIR_TREE)
        let pane_mode = self.active_child().pane_mode;
        if matches!(pane_mode, ViewPaneMode::TreeAndDir | ViewPaneMode::TreeOnly)
            && layout.dir_tree.w > 24
        {
            self.render_dir_tree_pane(buf, w, h, layout.dir_tree, ui_font);
        }

        // 5. Crisp 5px Win 3.1 Splitter Bar (IDC_SPLITTER)
        if pane_mode == ViewPaneMode::TreeAndDir && layout.splitter.w >= 3 {
            let sr = layout.splitter;
            fill_rect(buf, w, h, sr, WIN31_BG_RGBA);
            draw_vline(buf, w, h, sr.x, sr.y, sr.y + sr.h, WIN31_BLACK_RGBA);
            draw_vline(buf, w, h, sr.x + 1, sr.y, sr.y + sr.h, WIN31_WHITE_RGBA);
            draw_vline(
                buf,
                w,
                h,
                sr.x + sr.w - 2,
                sr.y,
                sr.y + sr.h,
                WIN31_DKGRAY_RGBA,
            );
            draw_vline(
                buf,
                w,
                h,
                sr.x + sr.w - 1,
                sr.y,
                sr.y + sr.h,
                WIN31_BLACK_RGBA,
            );
        }

        // 6. Split File List Pane (IDC_FILE_LIST)
        if matches!(pane_mode, ViewPaneMode::TreeAndDir | ViewPaneMode::DirOnly)
            && layout.file_list.w > 24
        {
            self.render_file_list_pane(buf, w, h, layout.file_list, ui_font);
        }

        // 7. Recessed Two-Panel Windows 3.1 Status Bar (IDC_STATUS_BAR)
        if self.show_status_bar && layout.status_bar.h >= 14 {
            let sb = layout.status_bar;
            fill_rect(buf, w, h, sb, WIN31_BG_RGBA);
            draw_hline(buf, w, h, sb.x, sb.x + sb.w, sb.y, WIN31_BLACK_RGBA);

            let left_w = ((sb.w * 36) / 100).max(110).min(sb.w - 40);
            let left_panel = PxRect {
                x: sb.x + 3,
                y: sb.y + 3,
                w: left_w - 4,
                h: sb.h - 5,
            };
            let right_panel = PxRect {
                x: sb.x + left_w + 2,
                y: sb.y + 3,
                w: (sb.w - left_w - 5).max(20),
                h: sb.h - 5,
            };
            draw_recessed_panel(buf, w, h, left_panel);
            draw_recessed_panel(buf, w, h, right_panel);

            let free_text = format!(
                "{}: {}KB free",
                drive_info.letter,
                format_commas(drive_info.free_kb)
            );
            draw_text_rgba32(
                buf,
                w,
                left_panel.x + 5,
                left_panel.y + 2,
                &free_text,
                WIN31_BLACK_RGBA,
                ui_font,
                left_panel.x + left_panel.w - 3,
            );

            let files = self.visible_file_entries();
            let total_bytes: u64 = files.iter().map(|f| f.size).sum();
            let right_text = if !self.status_message.is_empty() {
                self.status_message.clone()
            } else {
                format!(
                    "Total {} file(s) ({} bytes)",
                    files.len(),
                    format_commas(total_bytes)
                )
            };
            draw_text_rgba32(
                buf,
                w,
                right_panel.x + 5,
                right_panel.y + 2,
                &right_text,
                WIN31_BLACK_RGBA,
                ui_font,
                right_panel.x + right_panel.w - 3,
            );
        }
    }

    fn render_dir_tree_pane(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        ui_font: TextStyle,
    ) {
        fill_rect(buf, w, h, r, WIN31_WHITE_RGBA);
        draw_rect_border(buf, w, h, r, WIN31_BLACK_RGBA);

        let sb_w = 16;
        let content_right = r.x + r.w - sb_w - 2;
        if r.w > sb_w + 16 {
            let sb_rect = PxRect {
                x: r.x + r.w - sb_w - 1,
                y: r.y + 1,
                w: sb_w,
                h: (r.h - 2).max(16),
            };
            draw_win31_vscrollbar(buf, w, h, sb_rect);
        }

        let dirs = self.visible_tree_dirs();
        let cur_dir = &self.active_child().current_dir;
        let row_h = 16;
        let base_x = r.x + 6;
        let mut row_y = r.y + 4;

        for (idx, dir) in dirs.iter().enumerate() {
            if row_y + row_h > r.y + r.h - 2 {
                break;
            }
            let depth = dir.matches('\\').count().saturating_sub(1) as i32;
            let is_selected = dir.eq_ignore_ascii_case(cur_dir);
            let has_subs = self.dir_has_subdirs(dir);
            let is_expanded = self.dir_is_expanded(dir);

            let icon_x = base_x + depth * 16;
            let mid_y = row_y + 7;

            // Classic Windows 3.1 tree branch connector lines
            if depth > 0 {
                let parent_trunk_x = base_x + (depth - 1) * 16 + 7;
                // Check if any subsequent visible directory shares the same or shallower parent
                let has_following_sibling = dirs[idx + 1..]
                    .iter()
                    .take_while(|next| {
                        (next.matches('\\').count().saturating_sub(1) as i32) >= depth
                    })
                    .any(|next| (next.matches('\\').count().saturating_sub(1) as i32) == depth);

                let v_end = if has_following_sibling {
                    row_y + row_h
                } else {
                    mid_y + 1
                };
                draw_vline(buf, w, h, parent_trunk_x, row_y, v_end, WIN31_DKGRAY_RGBA);
                draw_hline(buf, w, h, parent_trunk_x, icon_x, mid_y, WIN31_DKGRAY_RGBA);

                // Continue outer ancestor vertical trunks when deeper than 1
                for anc_depth in 1..depth {
                    let anc_trunk_x = base_x + (anc_depth - 1) * 16 + 7;
                    let anc_continues = dirs[idx + 1..]
                        .iter()
                        .take_while(|next| {
                            (next.matches('\\').count().saturating_sub(1) as i32) >= anc_depth
                        })
                        .any(|next| {
                            (next.matches('\\').count().saturating_sub(1) as i32) == anc_depth
                        });
                    if anc_continues {
                        draw_vline(
                            buf,
                            w,
                            h,
                            anc_trunk_x,
                            row_y,
                            row_y + row_h,
                            WIN31_DKGRAY_RGBA,
                        );
                    }
                }
            }

            // Pick crisp 16-color folder icon (open/closed, with +/- when indicate_expandable)
            let folder_sprite = if is_selected {
                if self.indicate_expandable && has_subs && is_expanded {
                    ICON_FOLDER_OPEN_MINUS
                } else {
                    ICON_FOLDER_OPEN
                }
            } else if self.indicate_expandable && has_subs {
                if is_expanded {
                    ICON_FOLDER_CLOSED_MINUS
                } else {
                    ICON_FOLDER_CLOSED_PLUS
                }
            } else {
                ICON_FOLDER_CLOSED
            };
            blit_16color_sprite(buf, w, h, icon_x, row_y + 2, folder_sprite);

            let label = if depth == 0 {
                dir.clone()
            } else {
                dir.rsplit('\\').next().unwrap_or(dir).to_string()
            };
            let label_x = icon_x + 19;
            let label_w = measure_text_px(&label, ui_font);
            let sel_w = (label_w + 6).min((content_right - label_x + 2).max(0));
            if is_selected && sel_w > 2 {
                let sel_rect = PxRect {
                    x: label_x - 2,
                    y: row_y + 1,
                    w: sel_w,
                    h: 14,
                };
                fill_rect(buf, w, h, sel_rect, WIN31_NAVY_RGBA);
                draw_dotted_rect(buf, w, h, sel_rect, WIN31_YELLOW_RGBA);
            }
            draw_text_rgba32(
                buf,
                w,
                label_x + 1,
                row_y + 3,
                &label,
                if is_selected {
                    WIN31_WHITE_RGBA
                } else {
                    WIN31_BLACK_RGBA
                },
                ui_font,
                content_right,
            );

            row_y += row_h;
        }
    }

    fn render_file_list_pane(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        ui_font: TextStyle,
    ) {
        fill_rect(buf, w, h, r, WIN31_WHITE_RGBA);
        draw_rect_border(buf, w, h, r, WIN31_BLACK_RGBA);

        let sb_w = 16;
        let content_right = r.x + r.w - sb_w - 3;
        if r.w > sb_w + 16 {
            let sb_rect = PxRect {
                x: r.x + r.w - sb_w - 1,
                y: r.y + 1,
                w: sb_w,
                h: (r.h - 2).max(16),
            };
            draw_win31_vscrollbar(buf, w, h, sb_rect);
        }

        let files = self.visible_file_entries();
        let sel_idx = self.active_child().selected_file_idx;
        let detail_mode = self.active_child().detail_mode;
        let row_h = 16;
        let mut row_y = r.y + 4;

        // Column X offsets for authentic All File Details tabular alignment
        let icon_x = r.x + 5;
        let name_x = icon_x + 19;
        let size_right_x = name_x + 138;
        let date_x = size_right_x + 12;
        let attr_x = date_x + 114;

        for (idx, f) in files.iter().enumerate() {
            if row_y + row_h > r.y + r.h - 2 {
                break;
            }
            let is_selected = idx == sel_idx;
            let row_rect = PxRect {
                x: r.x + 2,
                y: row_y + 1,
                w: (content_right - r.x - 1).max(0),
                h: 14,
            };
            if is_selected && row_rect.w > 2 {
                fill_rect(buf, w, h, row_rect, WIN31_NAVY_RGBA);
                draw_dotted_rect(buf, w, h, row_rect, WIN31_YELLOW_RGBA);
            }

            let icon_sprite = icon_for_vfs_entry(f);
            blit_16color_sprite(buf, w, h, icon_x, row_y + 2, icon_sprite);

            let fg = if is_selected {
                WIN31_WHITE_RGBA
            } else {
                WIN31_BLACK_RGBA
            };

            match detail_mode {
                ViewDetailMode::NameOnly => {
                    draw_text_rgba32(
                        buf,
                        w,
                        name_x,
                        row_y + 3,
                        &f.name,
                        fg,
                        ui_font,
                        content_right,
                    );
                }
                ViewDetailMode::AllDetails | ViewDetailMode::PartialDetails => {
                    draw_text_rgba32(
                        buf,
                        w,
                        name_x,
                        row_y + 3,
                        &f.name,
                        fg,
                        ui_font,
                        (size_right_x - 4).min(content_right),
                    );
                    if size_right_x < content_right {
                        let size_str = if f.attrs.directory {
                            "<DIR>".to_string()
                        } else {
                            format_commas(f.size)
                        };
                        let sw = measure_text_px(&size_str, ui_font);
                        draw_text_rgba32(
                            buf,
                            w,
                            (size_right_x - sw).max(name_x + 40),
                            row_y + 3,
                            &size_str,
                            fg,
                            ui_font,
                            content_right,
                        );
                    }
                    if date_x + 20 < content_right {
                        draw_text_rgba32(
                            buf,
                            w,
                            date_x,
                            row_y + 3,
                            &f.date_str,
                            fg,
                            ui_font,
                            (attr_x - 4).min(content_right),
                        );
                    }
                    if attr_x + 12 < content_right {
                        let attr_str = f.attrs.format_short();
                        draw_text_rgba32(
                            buf,
                            w,
                            attr_x,
                            row_y + 3,
                            &attr_str,
                            fg,
                            ui_font,
                            content_right,
                        );
                    }
                }
            }

            row_y += row_h;
        }
    }

    fn render_modal_dialog(&self, buf: &mut [u8], w: usize, h: usize) {
        let ui_font = TextStyle::regular(11.0);
        let bold_font = TextStyle::bold(11.0);
        let frame = PxRect {
            x: 0,
            y: 0,
            w: w as i32,
            h: h as i32,
        };
        fill_rect(buf, w, h, frame, WIN31_BG_RGBA);
        draw_rect_border(buf, w, h, frame, WIN31_BLACK_RGBA);

        // Classic Win 3.1 modal dialog caption bar
        let cap_h = 19;
        let cap = PxRect {
            x: 1,
            y: 1,
            w: (w as i32 - 2).max(12),
            h: cap_h,
        };
        fill_rect(buf, w, h, cap, WIN31_NAVY_RGBA);
        draw_hline(buf, w, h, 1, w as i32 - 1, cap_h + 1, WIN31_BLACK_RGBA);

        let sys_box = PxRect {
            x: 2,
            y: 2,
            w: 17,
            h: 17,
        };
        fill_rect(buf, w, h, sys_box, WIN31_BG_RGBA);
        draw_vline(buf, w, h, 19, 1, cap_h + 1, WIN31_BLACK_RGBA);
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: 5, y: 9, w: 11, h: 3 },
            WIN31_WHITE_RGBA,
        );
        draw_rect_border(
            buf,
            w,
            h,
            PxRect { x: 5, y: 9, w: 11, h: 3 },
            WIN31_BLACK_RGBA,
        );

        let title_w = measure_text_px(&self.dialog_tree.title, bold_font);
        let title_x = (22 + ((w as i32 - 26 - title_w) / 2)).max(22);
        draw_text_rgba32(
            buf,
            w,
            title_x,
            5,
            &self.dialog_tree.title,
            WIN31_WHITE_RGBA,
            bold_font,
            w as i32 - 4,
        );

        let y_off = cap_h + 4;
        for c in &self.dialog_tree.children {
            if !c.visible {
                continue;
            }
            let r = PxRect {
                x: c.rect.x + 2,
                y: c.rect.y + y_off,
                w: c.rect.w,
                h: c.rect.h,
            };
            let btn_type = c.style & 0x0F;
            match c.class_name {
                "BUTTON" if btn_type == BS_GROUPBOX => {
                    let grp = PxRect {
                        x: r.x,
                        y: r.y + 6,
                        w: r.w,
                        h: (r.h - 6).max(8),
                    };
                    draw_rect_border(buf, w, h, grp, WIN31_DKGRAY_RGBA);
                    let clean = c.text.replace('&', "");
                    let tw = measure_text_px(&clean, ui_font);
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect { x: r.x + 6, y: r.y, w: tw + 6, h: 13 },
                        WIN31_BG_RGBA,
                    );
                    draw_mnemonic_text_rgba32(
                        buf,
                        w,
                        h,
                        r.x + 9,
                        r.y + 1,
                        &c.text,
                        WIN31_BLACK_RGBA,
                        ui_font,
                        r.x + r.w - 4,
                    );
                }
                "BUTTON" if btn_type == BS_AUTOCHECKBOX => {
                    let box_r = PxRect {
                        x: r.x,
                        y: r.y + ((r.h - 13) / 2).max(0),
                        w: 13,
                        h: 13,
                    };
                    fill_rect(buf, w, h, box_r, WIN31_WHITE_RGBA);
                    draw_rect_border(buf, w, h, box_r, WIN31_BLACK_RGBA);
                    if c.checked {
                        for d in 2..11 {
                            set_px(buf, w, h, box_r.x + d, box_r.y + d, WIN31_BLACK_RGBA);
                            set_px(buf, w, h, box_r.x + 12 - d, box_r.y + d, WIN31_BLACK_RGBA);
                        }
                    }
                    draw_mnemonic_text_rgba32(
                        buf,
                        w,
                        h,
                        box_r.x + 18,
                        r.y + ((r.h - 11) / 2).max(1),
                        &c.text,
                        WIN31_BLACK_RGBA,
                        ui_font,
                        r.x + r.w - 2,
                    );
                }
                "BUTTON" => {
                    let is_def = btn_type == BS_DEFPUSHBUTTON;
                    draw_win31_pushbutton(buf, w, h, r, &c.text, is_def, ui_font);
                }
                "EDIT" => {
                    fill_rect(buf, w, h, r, WIN31_WHITE_RGBA);
                    draw_rect_border(buf, w, h, r, WIN31_BLACK_RGBA);
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 4,
                        r.y + ((r.h - 11) / 2).max(2),
                        &c.text,
                        WIN31_BLACK_RGBA,
                        ui_font,
                        r.x + r.w - 3,
                    );
                }
                _ => {
                    draw_mnemonic_text_rgba32(
                        buf,
                        w,
                        h,
                        r.x,
                        r.y + 1,
                        &c.text,
                        WIN31_BLACK_RGBA,
                        ui_font,
                        r.x + r.w,
                    );
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct MainMdiLayout {
    menu_bar: PxRect,
    drive_bar: PxRect,
    drive_a: PxRect,
    drive_c: PxRect,
    drive_d: PxRect,
    volume_label: PxRect,
    mdi_title_bar: PxRect,
    dir_tree: PxRect,
    splitter: PxRect,
    file_list: PxRect,
    status_bar: PxRect,
}

// ============================================================================
// Crisp 16-Color VGA Icon Sprites (Windows 3.1 File Manager)
// ============================================================================

const ICON_DRIVE_FLOPPY: &[&str] = &[
    "................",
    ".KKKKKKKKKKKKKK.",
    "KWWWWWWWWWWWWWSK",
    "KWSKKKKKKKKKKSGK",
    "KWSSGGKKKKGGSSGK",
    "KWSGGGGGGGGSLLGK",
    "KSSSSSSSSSSSSSGK",
    "KGGGGGGGGGGGGGGK",
    ".KKKKKKKKKKKKKK.",
    "................",
    "................",
];

const ICON_DRIVE_FIXED: &[&str] = &[
    "................",
    "..KKKKKKKKKKKK..",
    ".KWWWWWWWWWWWWK.",
    "KSSSSSSSSSSSSSSK",
    "KSSSSSSSSSSSSSSK",
    "KGGGGGGGGGGGGGGK",
    "KGGSSSSSSSSSLLGK",
    "KGGGGGGGGGGGGGGK",
    ".KKKKKKKKKKKKKK.",
    "................",
    "................",
];

const ICON_DRIVE_CDROM: &[&str] = &[
    ".....KKKKKK.....",
    "...KKWWCCWWKK...",
    "..KWCCWWWWBBWK..",
    ".KKKKKKKKKKKKKK.",
    "KWWWWWWWWWWWWWSK",
    "KSSKKKKKKKKKKSSK",
    "KGGGGGGGGGGSLLGK",
    "KGGGGGGGGGGGGGGK",
    ".KKKKKKKKKKKKKK.",
    "................",
    "................",
];

const ICON_FOLDER_CLOSED: &[&str] = &[
    "................",
    "..KKKKK.........",
    ".KYYYYYK........",
    "KWWWWWWWKKKKKK..",
    "KYYYYYYYYYYYYYK.",
    "KYYYYYYYYYYYYOK.",
    "KYYYYYYYYYYYYOK.",
    "KYYYYYYYYYYYYOK.",
    "KYYYYYYYYYYYYOK.",
    "KOOOOOOOOOOOOOK.",
    ".KKKKKKKKKKKKK..",
    "................",
];

const ICON_FOLDER_CLOSED_PLUS: &[&str] = &[
    "................",
    "..KKKKK.........",
    ".KYYYYYK........",
    "KWWWWWWWKKKKKK..",
    "KYYYYYYKYYYYYYK.",
    "KYYYYYYKYYYYYOK.",
    "KYYYYKKKKKYYYOK.",
    "KYYYYYYKYYYYYOK.",
    "KYYYYYYKYYYYYOK.",
    "KOOOOOOOOOOOOOK.",
    ".KKKKKKKKKKKKK..",
    "................",
];

const ICON_FOLDER_CLOSED_MINUS: &[&str] = &[
    "................",
    "..KKKKK.........",
    ".KYYYYYK........",
    "KWWWWWWWKKKKKK..",
    "KYYYYYYYYYYYYYK.",
    "KYYYYYYYYYYYYOK.",
    "KYYYYKKKKKYYYOK.",
    "KYYYYYYYYYYYYOK.",
    "KYYYYYYYYYYYYOK.",
    "KOOOOOOOOOOOOOK.",
    ".KKKKKKKKKKKKK..",
    "................",
];

const ICON_FOLDER_OPEN: &[&str] = &[
    "................",
    "..KKKKK.........",
    ".KYYYYYK........",
    "KYYYYYYYKKKKK...",
    "KOOOOOOOOOOOOK..",
    "KOOOKKKKKKKKKKK.",
    "KOOKWWWWWWWWWWK.",
    "KOKYYYYYYYYYYK..",
    "KKYYYYYYYYYYOK..",
    "KOOOOOOOOOOOK...",
    ".KKKKKKKKKKK....",
    "................",
];

const ICON_FOLDER_OPEN_MINUS: &[&str] = &[
    "................",
    "..KKKKK.........",
    ".KYYYYYK........",
    "KYYYYYYYKKKKK...",
    "KOOOOOOOOOOOOK..",
    "KOOOKKKKKKKKKKK.",
    "KOOKWWWWWWWWWWK.",
    "KOKYYKKKKKYYYK..",
    "KKYYYYYYYYYYOK..",
    "KOOOOOOOOOOOK...",
    ".KKKKKKKKKKK....",
    "................",
];

const ICON_FILE_PROGRAM: &[&str] = &[
    "................",
    "..KKKKKKKKKKKK..",
    "..KNNNNNNNNNNK..",
    "..KTTTTTTTTTTK..",
    "..KKKKKKKKKKKK..",
    "..KWWWWWWWWWWK..",
    "..KWSSWWWWWWWK..",
    "..KWWWWWWWWWWK..",
    "..KWWWWWWWWWWK..",
    "..KSSSSSSSSSSK..",
    "..KKKKKKKKKKKK..",
    "................",
];

const ICON_FILE_DOCUMENT: &[&str] = &[
    "................",
    "...KKKKKKKK.....",
    "...KWWWWWWKK....",
    "...KWWWWWWKSK...",
    "...KWGGGGWKKKK..",
    "...KWWWWWWWWWK..",
    "...KWGGGGGGWWK..",
    "...KWWWWWWWWWK..",
    "...KWGGGGGGWWK..",
    "...KWWWWWWWWWK..",
    "...KKKKKKKKKKK..",
    "................",
];

const ICON_FILE_SYSTEM: &[&str] = &[
    "................",
    "...KKKKKKKK.....",
    "...KWWWWWWKK....",
    "...KWWWWWWKSK...",
    "...KWWWRWWKKKK..",
    "...KWWWRWWWWWK..",
    "...KWWWRWWWWWK..",
    "...KWWWWWWWWWK..",
    "...KWWWRWWWWWK..",
    "...KWWWWWWWWWK..",
    "...KKKKKKKKKKK..",
    "................",
];

const ICON_FILE_GENERIC: &[&str] = &[
    "................",
    "...KKKKKKKK.....",
    "...KWWWWWWKK....",
    "...KWWWWWWKSK...",
    "...KWWWWWWKKKK..",
    "...KWWWWWWWWWK..",
    "...KWWWWWWWWWK..",
    "...KWWWWWWWWWK..",
    "...KWWWWWWWWWK..",
    "...KWWWWWWWWWK..",
    "...KKKKKKKKKKK..",
    "................",
];

fn icon_for_vfs_entry(entry: &VfsEntry) -> &'static [&'static str] {
    if entry.attrs.directory {
        return ICON_FOLDER_CLOSED;
    }
    let ext = entry.extension().to_ascii_uppercase();
    if entry.attrs.system || matches!(ext.as_str(), "SYS" | "DLL" | "DRV") {
        ICON_FILE_SYSTEM
    } else if matches!(ext.as_str(), "EXE" | "COM" | "BAT" | "PIF") {
        ICON_FILE_PROGRAM
    } else if matches!(ext.as_str(), "TXT" | "INI" | "WRI" | "HLP" | "DOC") {
        ICON_FILE_DOCUMENT
    } else {
        ICON_FILE_GENERIC
    }
}

fn sprite_color(ch: u8) -> Option<[u8; 4]> {
    match ch {
        b'K' => Some(WIN31_BLACK_RGBA),
        b'W' => Some(WIN31_WHITE_RGBA),
        b'S' => Some(WIN31_BG_RGBA),
        b'G' => Some(WIN31_DKGRAY_RGBA),
        b'Y' => Some(WIN31_YELLOW_RGBA),
        b'O' => Some(WIN31_OLIVE_RGBA),
        b'N' => Some(WIN31_NAVY_RGBA),
        b'B' => Some(WIN31_BLUE_RGBA),
        b'T' => Some(WIN31_TEAL_RGBA),
        b'C' => Some(WIN31_CYAN_RGBA),
        b'L' => Some(WIN31_LIME_RGBA),
        b'R' => Some(WIN31_MAROON_RGBA),
        _ => None,
    }
}

fn blit_16color_sprite(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rows: &[&str],
) {
    for (dy, row) in rows.iter().enumerate() {
        let py = y + dy as i32;
        if py < 0 || py >= h as i32 {
            continue;
        }
        for (dx, &b) in row.as_bytes().iter().enumerate() {
            if let Some(color) = sprite_color(b) {
                set_px(buf, w, h, x + dx as i32, py, color);
            }
        }
    }
}

fn set_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, color: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let off = ((y as usize) * w + (x as usize)) * 4;
    buf[off..off + 4].copy_from_slice(&color);
}

fn draw_vline(buf: &mut [u8], w: usize, h: usize, x: i32, y0: i32, y1: i32, color: [u8; 4]) {
    if x < 0 || x >= w as i32 {
        return;
    }
    let sy = y0.max(0) as usize;
    let ey = y1.max(0).min(h as i32) as usize;
    for y in sy..ey {
        let off = (y * w + x as usize) * 4;
        buf[off..off + 4].copy_from_slice(&color);
    }
}

fn draw_dotted_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    for x in r.x..(r.x + r.w) {
        if ((x - r.x) & 1) == 0 {
            set_px(buf, w, h, x, r.y, color);
            set_px(buf, w, h, x, r.y + r.h - 1, color);
        }
    }
    for y in r.y..(r.y + r.h) {
        if ((y - r.y) & 1) == 0 {
            set_px(buf, w, h, r.x, y, color);
            set_px(buf, w, h, r.x + r.w - 1, y, color);
        }
    }
}

fn draw_recessed_panel(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 3 || r.h < 3 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.x + r.w, r.y, WIN31_DKGRAY_RGBA);
    draw_vline(buf, w, h, r.x, r.y, r.y + r.h, WIN31_DKGRAY_RGBA);
    draw_hline(
        buf,
        w,
        h,
        r.x,
        r.x + r.w,
        r.y + r.h - 1,
        WIN31_WHITE_RGBA,
    );
    draw_vline(
        buf,
        w,
        h,
        r.x + r.w - 1,
        r.y,
        r.y + r.h,
        WIN31_WHITE_RGBA,
    );
}

fn draw_win31_bevel_button(buf: &mut [u8], w: usize, h: usize, r: PxRect, sunken: bool) {
    fill_rect(buf, w, h, r, WIN31_BG_RGBA);
    let (tl, br) = if sunken {
        (WIN31_DKGRAY_RGBA, WIN31_WHITE_RGBA)
    } else {
        (WIN31_WHITE_RGBA, WIN31_DKGRAY_RGBA)
    };
    draw_hline(buf, w, h, r.x, r.x + r.w, r.y, tl);
    draw_vline(buf, w, h, r.x, r.y, r.y + r.h, tl);
    draw_hline(buf, w, h, r.x, r.x + r.w, r.y + r.h - 1, br);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.y + r.h, br);
}

fn draw_win31_pushbutton(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    is_default: bool,
    style: TextStyle,
) {
    fill_rect(buf, w, h, r, WIN31_BG_RGBA);
    draw_rect_border(buf, w, h, r, WIN31_BLACK_RGBA);
    let inner = if is_default {
        let mid = PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: (r.w - 2).max(2),
            h: (r.h - 2).max(2),
        };
        draw_rect_border(buf, w, h, mid, WIN31_BLACK_RGBA);
        PxRect {
            x: r.x + 2,
            y: r.y + 2,
            w: (r.w - 4).max(2),
            h: (r.h - 4).max(2),
        }
    } else {
        PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: (r.w - 2).max(2),
            h: (r.h - 2).max(2),
        }
    };
    draw_win31_bevel_button(buf, w, h, inner, false);
    let clean = text.replace('&', "");
    let tw = measure_text_px(&clean, style);
    let tx = r.x + ((r.w - tw) / 2).max(3);
    let ty = r.y + ((r.h - 11) / 2).max(2);
    draw_mnemonic_text_rgba32(buf, w, h, tx, ty, text, WIN31_BLACK_RGBA, style, r.x + r.w - 3);
}

fn draw_drive_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    letter: char,
    sprite: &[&str],
    active: bool,
    style: TextStyle,
) {
    fill_rect(buf, w, h, r, WIN31_BG_RGBA);
    if active {
        // Authentic Win 3.1 active drive frame: crisp 1px black border + sunken inner bevel
        draw_rect_border(buf, w, h, r, WIN31_BLACK_RGBA);
        let inner = PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: (r.w - 2).max(2),
            h: (r.h - 2).max(2),
        };
        draw_win31_bevel_button(buf, w, h, inner, true);
    } else {
        let inner = PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: (r.w - 2).max(2),
            h: (r.h - 2).max(2),
        };
        draw_win31_bevel_button(buf, w, h, inner, false);
        draw_rect_border(buf, w, h, r, WIN31_DKGRAY_RGBA);
    }

    let shift = if active { 1 } else { 0 };
    blit_16color_sprite(buf, w, h, r.x + 4 + shift, r.y + 4 + shift, sprite);
    let label = format!("{}:", letter.to_ascii_lowercase());
    draw_text_rgba32(
        buf,
        w,
        r.x + 22 + shift,
        r.y + 4 + shift,
        &label,
        WIN31_BLACK_RGBA,
        style,
        r.x + r.w - 2,
    );
}

fn draw_triangle_up(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    top_y: i32,
    radius: i32,
    color: [u8; 4],
) {
    for row in 0..=radius {
        draw_hline(buf, w, h, cx - row, cx + row + 1, top_y + row, color);
    }
}

fn draw_triangle_down(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    top_y: i32,
    radius: i32,
    color: [u8; 4],
) {
    for row in 0..=radius {
        let span = radius - row;
        draw_hline(buf, w, h, cx - span, cx + span + 1, top_y + row, color);
    }
}

fn draw_win31_vscrollbar(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 10 || r.h < 36 {
        return;
    }
    // 1px black left separator
    draw_vline(buf, w, h, r.x - 1, r.y, r.y + r.h, WIN31_BLACK_RGBA);

    let btn_h = r.w.min(16);
    let up_btn = PxRect { x: r.x, y: r.y, w: r.w, h: btn_h };
    let dn_btn = PxRect {
        x: r.x,
        y: r.y + r.h - btn_h,
        w: r.w,
        h: btn_h,
    };

    // Classic Win 3.1 50% checkerboard dithered scrollbar track
    let track_y0 = (r.y + btn_h).max(0) as usize;
    let track_y1 = (r.y + r.h - btn_h).max(0).min(h as i32) as usize;
    let track_x0 = r.x.max(0) as usize;
    let track_x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    for py in track_y0..track_y1 {
        for px in track_x0..track_x1 {
            let color = if ((px + py) & 1) == 0 {
                WIN31_WHITE_RGBA
            } else {
                WIN31_BG_RGBA
            };
            let off = (py * w + px) * 4;
            buf[off..off + 4].copy_from_slice(&color);
        }
    }

    // Up arrow button
    draw_win31_bevel_button(buf, w, h, up_btn, false);
    draw_hline(
        buf,
        w,
        h,
        up_btn.x,
        up_btn.x + up_btn.w,
        up_btn.y + up_btn.h - 1,
        WIN31_BLACK_RGBA,
    );
    draw_triangle_up(
        buf,
        w,
        h,
        up_btn.x + up_btn.w / 2,
        up_btn.y + up_btn.h / 2 - 2,
        3,
        WIN31_BLACK_RGBA,
    );

    // Down arrow button
    draw_win31_bevel_button(buf, w, h, dn_btn, false);
    draw_hline(
        buf,
        w,
        h,
        dn_btn.x,
        dn_btn.x + dn_btn.w,
        dn_btn.y,
        WIN31_BLACK_RGBA,
    );
    draw_triangle_down(
        buf,
        w,
        h,
        dn_btn.x + dn_btn.w / 2,
        dn_btn.y + dn_btn.h / 2 - 1,
        3,
        WIN31_BLACK_RGBA,
    );

    // Raised silver scrollbar thumb at top of track
    let track_h = dn_btn.y - (up_btn.y + up_btn.h);
    if track_h >= 16 {
        let thumb_h = (track_h / 3).clamp(14, 36);
        let thumb = PxRect {
            x: r.x,
            y: up_btn.y + up_btn.h,
            w: r.w,
            h: thumb_h,
        };
        draw_win31_bevel_button(buf, w, h, thumb, false);
        draw_hline(
            buf,
            w,
            h,
            thumb.x,
            thumb.x + thumb.w,
            thumb.y + thumb.h - 1,
            WIN31_BLACK_RGBA,
        );
    }
}

/// Draws text containing a Win32 `&` mnemonic prefix, rendering the accelerator underline.
fn draw_mnemonic_text_rgba32(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    text: &str,
    color: [u8; 4],
    style: TextStyle,
    max_x: i32,
) -> i32 {
    let mut clean = String::with_capacity(text.len());
    let mut mnemonic_char_idx = None;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '&' {
            if let Some(&next) = chars.peek() {
                if next == '&' {
                    clean.push('&');
                    chars.next();
                } else if mnemonic_char_idx.is_none() {
                    mnemonic_char_idx = Some(clean.len());
                }
            }
        } else {
            clean.push(ch);
        }
    }

    draw_text_rgba32(buf, w, x, y, &clean, color, style, max_x);
    if let Some(byte_idx) = mnemonic_char_idx {
        if let Some(ch) = clean[byte_idx..].chars().next() {
            let prefix_w = measure_text_px(&clean[..byte_idx], style);
            let mut ch_buf = [0u8; 4];
            let ch_str = ch.encode_utf8(&mut ch_buf);
            let ch_w = measure_text_px(ch_str, style).max(4);
            let ux0 = x + prefix_w;
            let ux1 = (ux0 + ch_w - 1).min(max_x);
            if ux1 > ux0 {
                draw_hline(buf, w, h, ux0, ux1, y + 9, color);
            }
        }
    }
    measure_text_px(&clean, style)
}

// ============================================================================
// Helper Functions
// ============================================================================

pub fn make_lparam(lo: i32, hi: i32) -> isize {
    (((hi as u32) << 16) | ((lo as u32) & 0xFFFF)) as isize
}

pub fn make_notify_lparam(code: i32, item_index: i32) -> isize {
    (((code as i64) << 32) | ((item_index as u32) as i64)) as isize
}

fn parent_path(path: &str) -> String {
    let trimmed = path.trim_end_matches('\\');
    match trimmed.rsplit_once('\\') {
        Some((p, _)) if p.len() == 2 && p.ends_with(':') => format!("{}\\", p),
        Some((p, _)) => p.to_string(),
        None => format!("{}\\", trimmed),
    }
}

fn normalize_dir_path(path: &str) -> String {
    let up = path.trim().to_ascii_uppercase();
    if up.len() == 2 && up.ends_with(':') {
        format!("{}\\", up)
    } else if up.len() > 3 && up.ends_with('\\') {
        up.trim_end_matches('\\').to_string()
    } else {
        up
    }
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_uppercase().chars().collect();
    let t: Vec<char> = text.to_ascii_uppercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_idx, mut match_idx) = (None, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn format_commas(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, ch) in digits.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out.chars().rev().collect()
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let off = row + x * 4;
            buf[off..off + 4].copy_from_slice(&color);
        }
    }
}

fn draw_hline(buf: &mut [u8], w: usize, h: usize, x0: i32, x1: i32, y: i32, color: [u8; 4]) {
    if y < 0 || y >= h as i32 {
        return;
    }
    let sx = x0.max(0) as usize;
    let ex = x1.max(0).min(w as i32) as usize;
    let row = (y as usize) * w * 4;
    for x in sx..ex {
        let off = row + x * 4;
        buf[off..off + 4].copy_from_slice(&color);
    }
}

fn draw_rect_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    draw_hline(buf, w, h, r.x, r.x + r.w, r.y, color);
    draw_hline(buf, w, h, r.x, r.x + r.w, r.y + r.h - 1, color);
    let y0 = r.y.max(0) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        for &x in &[r.x, r.x + r.w - 1] {
            if x >= 0 && x < w as i32 {
                let off = (y * w + x as usize) * 4;
                buf[off..off + 4].copy_from_slice(&color);
            }
        }
    }
}

fn default_win31_vfs() -> Vec<VfsEntry> {
    vec![
        // A:\ floppy drive
        VfsEntry {
            parent_dir: "A:\\".to_string(),
            name: "README.TXT".to_string(),
            size: 4_096,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(false, false, false, true),
        },
        // C:\ root directories & files
        VfsEntry {
            parent_dir: "C:\\".to_string(),
            name: "DOS".to_string(),
            size: 0,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::dir(),
        },
        VfsEntry {
            parent_dir: "C:\\".to_string(),
            name: "TEMP".to_string(),
            size: 0,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::dir(),
        },
        VfsEntry {
            parent_dir: "C:\\".to_string(),
            name: "WINDOWS".to_string(),
            size: 0,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::dir(),
        },
        VfsEntry {
            parent_dir: "C:\\".to_string(),
            name: "AUTOEXEC.BAT".to_string(),
            size: 256,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(false, false, false, true),
        },
        VfsEntry {
            parent_dir: "C:\\".to_string(),
            name: "COMMAND.COM".to_string(),
            size: 54_619,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(true, false, false, false),
        },
        VfsEntry {
            parent_dir: "C:\\".to_string(),
            name: "CONFIG.SYS".to_string(),
            size: 192,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(false, false, false, true),
        },
        VfsEntry {
            parent_dir: "C:\\".to_string(),
            name: "IO.SYS".to_string(),
            size: 40_566,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(true, true, true, false),
        },
        // C:\WINDOWS
        VfsEntry {
            parent_dir: "C:\\WINDOWS".to_string(),
            name: "SYSTEM".to_string(),
            size: 0,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::dir(),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS".to_string(),
            name: "CALC.EXE".to_string(),
            size: 43_072,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(false, false, false, true),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS".to_string(),
            name: "NOTEPAD.EXE".to_string(),
            size: 32_736,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(false, false, false, true),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS".to_string(),
            name: "PROGMAN.EXE".to_string(),
            size: 115_312,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(false, false, false, true),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS".to_string(),
            name: "SYSTEM.INI".to_string(),
            size: 1_420,
            date_str: "3/12/92 8:00:00am".to_string(),
            date_sort_key: 19920312,
            attrs: FileAttributes::file(false, false, false, true),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS".to_string(),
            name: "WIN.INI".to_string(),
            size: 3_842,
            date_str: "3/15/92 9:30:00am".to_string(),
            date_sort_key: 19920315,
            attrs: FileAttributes::file(false, false, false, true),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS".to_string(),
            name: "WINFILE.EXE".to_string(),
            size: 146_864,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(false, false, false, true),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS".to_string(),
            name: "WINFILE.INI".to_string(),
            size: 512,
            date_str: "3/14/92 5:15:00pm".to_string(),
            date_sort_key: 19920314,
            attrs: FileAttributes::file(false, true, false, true),
        },
        // C:\WINDOWS\SYSTEM
        VfsEntry {
            parent_dir: "C:\\WINDOWS\\SYSTEM".to_string(),
            name: "GDI.EXE".to_string(),
            size: 220_800,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(true, false, true, false),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS\\SYSTEM".to_string(),
            name: "KRNL386.EXE".to_string(),
            size: 75_490,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(true, false, true, false),
        },
        VfsEntry {
            parent_dir: "C:\\WINDOWS\\SYSTEM".to_string(),
            name: "USER.EXE".to_string(),
            size: 264_016,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(true, false, true, false),
        },
        // C:\DOS
        VfsEntry {
            parent_dir: "C:\\DOS".to_string(),
            name: "EDIT.COM".to_string(),
            size: 413,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(false, false, false, true),
        },
        // D:\ CD-ROM
        VfsEntry {
            parent_dir: "D:\\".to_string(),
            name: "SETUP.EXE".to_string(),
            size: 422_912,
            date_str: "3/10/92 3:10:00am".to_string(),
            date_sort_key: 19920310,
            attrs: FileAttributes::file(true, false, false, false),
        },
    ]
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_counts_and_menu_tree_match_win31_winfile() {
        assert_eq!(ALL_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(PE_DIALOG_COUNT, 12);
        assert_eq!(ACCEL_WINFILE.len(), PE_ACCEL_COUNT);
        assert_eq!(PE_ACCEL_COUNT, 13);

        // Verify all 7 top-level Windows 3.1 File Manager menus in order
        let top_menus: Vec<&str> = MENU_WINFILE_MAIN.iter().map(|m| m.text).collect();
        assert_eq!(
            top_menus,
            vec!["&File", "&Disk", "&Tree", "&View", "&Options", "&Window", "&Help"]
        );
        assert_eq!(MENU_FILE_ITEMS.len(), 16);
        assert_eq!(MENU_DISK_ITEMS.len(), 8);
        assert_eq!(MENU_TREE_ITEMS.len(), 6);
        assert_eq!(MENU_VIEW_ITEMS.len(), 16);
        assert_eq!(MENU_OPTIONS_ITEMS.len(), 6);
        assert_eq!(MENU_WINDOW_ITEMS.len(), 5);
        assert_eq!(MENU_HELP_ITEMS.len(), 5);

        // Verify every dialog has non-empty controls and valid DLU bounds
        for dlg in ALL_DIALOGS {
            assert!(!dlg.controls.is_empty(), "dialog {} has no controls", dlg.title);
            assert!(dlg.cx > 0 && dlg.cy > 0);
        }
    }

    #[test]
    fn hwnd_order_matches_dlgtemplate_for_all_dialogs() {
        let mut wf = WinfileExeRecomp::new();
        let dialogs = [
            (WinfileActiveDialog::MainMdi, &DLG_WINFILE_MAIN, 0x0001_0000u32),
            (WinfileActiveDialog::Run, &DLG_RUN, 0x0002_0000),
            (WinfileActiveDialog::Move, &DLG_MOVE_COPY, 0x0003_0000),
            (WinfileActiveDialog::Delete, &DLG_DELETE, 0x0004_0000),
            (WinfileActiveDialog::Rename, &DLG_RENAME, 0x0005_0000),
            (WinfileActiveDialog::MakeDir, &DLG_MAKEDIR, 0x0006_0000),
            (WinfileActiveDialog::Attribs, &DLG_ATTRIBS, 0x0007_0000),
            (WinfileActiveDialog::Search, &DLG_SEARCH, 0x0008_0000),
            (WinfileActiveDialog::Confirm, &DLG_CONFIRM, 0x0009_0000),
            (WinfileActiveDialog::Include, &DLG_INCLUDE, 0x000A_0000),
            (WinfileActiveDialog::Label, &DLG_LABEL, 0x000B_0000),
            (WinfileActiveDialog::About, &DLG_ABOUT, 0x000C_0000),
        ];

        for (dlg_kind, spec, base_hwnd) in dialogs {
            wf.open_dialog(dlg_kind);
            assert_eq!(wf.dialog_tree.root_hwnd, base_hwnd);
            assert_eq!(wf.dialog_tree.dialog_res_id, spec.res_id);
            assert_eq!(wf.dialog_tree.children.len(), spec.controls.len());
            for (idx, (child, ctrl)) in wf
                .dialog_tree
                .children
                .iter()
                .zip(spec.controls.iter())
                .enumerate()
            {
                assert_eq!(child.hwnd, base_hwnd + 1 + idx as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn drive_bar_tree_notify_and_file_list_navigation() {
        let mut wf = WinfileExeRecomp::new();
        assert_eq!(wf.active_child().drive, 'C');
        assert_eq!(wf.active_child().current_dir, "C:\\WINDOWS");

        // Switch to drive A: via drive bar button WM_COMMAND
        assert_eq!(
            wf.wnd_proc(WM_COMMAND, IDC_DRIVE_A as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(wf.active_child().drive, 'A');
        assert_eq!(wf.active_child().current_dir, "A:\\");
        assert_eq!(
            wf.dialog_tree.get_dlg_item_text(IDC_DRIVE_VOLUME_LABEL),
            Some("A: [BOOTDISK]")
        );
        assert_eq!(wf.visible_file_entries().len(), 1);
        assert_eq!(wf.visible_file_entries()[0].name, "README.TXT");

        // Switch back to drive C: and select C:\DOS in the directory tree via WM_NOTIFY
        assert_eq!(
            wf.wnd_proc(WM_COMMAND, IDC_DRIVE_C as usize, 0),
            WndProcResult::Handled
        );
        let dirs = wf.visible_tree_dirs();
        let dos_idx = dirs.iter().position(|d| d == "C:\\DOS").unwrap() as i32;
        assert_eq!(
            wf.wnd_proc(
                WM_NOTIFY,
                IDC_DIR_TREE as usize,
                make_notify_lparam(TVN_SELCHANGED, dos_idx)
            ),
            WndProcResult::Handled
        );
        assert_eq!(wf.active_child().current_dir, "C:\\DOS");
        assert_eq!(wf.visible_file_entries()[0].name, "EDIT.COM");

        // Double-click EDIT.COM in file list via NM_DBLCLK
        assert_eq!(
            wf.wnd_proc(
                WM_NOTIFY,
                IDC_FILE_LIST as usize,
                make_notify_lparam(NM_DBLCLK, 0)
            ),
            WndProcResult::Handled
        );
        assert_eq!(wf.last_run_command.as_deref(), Some("C:\\DOS\\EDIT.COM"));
    }

    #[test]
    fn file_operations_mkdir_copy_rename_attribs_delete() {
        let mut wf = WinfileExeRecomp::new();

        // Create directory C:\WINDOWS\GAMES via IDM_MAKEDIR
        assert_eq!(wf.wm_command(IDM_MAKEDIR as usize, 0), WndProcResult::Handled);
        assert_eq!(wf.active_dialog, WinfileActiveDialog::MakeDir);
        assert!(wf.set_modal_field(IDD_NAME, "GAMES"));
        assert_eq!(wf.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(wf.active_dialog, WinfileActiveDialog::MainMdi);
        assert!(wf
            .visible_file_entries()
            .iter()
            .any(|e| e.name == "GAMES" && e.attrs.directory));

        // Select NOTEPAD.EXE and copy to NOTEPAD2.EXE via F8 accelerator
        let notepad_idx = wf
            .visible_file_entries()
            .iter()
            .position(|e| e.name == "NOTEPAD.EXE")
            .unwrap() as i32;
        assert_eq!(
            wf.wm_notify(IDC_FILE_LIST, LVN_ITEMCHANGED, notepad_idx),
            WndProcResult::Handled
        );
        assert_eq!(
            wf.dispatch_accel(FVIRTKEY, VK_F8),
            WndProcResult::Handled
        );
        assert_eq!(wf.active_dialog, WinfileActiveDialog::Copy);
        assert!(wf.set_modal_field(IDD_TO, "NOTEPAD2.EXE"));
        assert_eq!(wf.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert!(wf
            .visible_file_entries()
            .iter()
            .any(|e| e.name == "NOTEPAD2.EXE"));

        // Rename NOTEPAD2.EXE -> NOTES.EXE
        let idx2 = wf
            .visible_file_entries()
            .iter()
            .position(|e| e.name == "NOTEPAD2.EXE")
            .unwrap() as i32;
        wf.wm_notify(IDC_FILE_LIST, LVN_ITEMCHANGED, idx2);
        wf.wm_command(IDM_RENAME as usize, 0);
        assert_eq!(wf.active_dialog, WinfileActiveDialog::Rename);
        wf.set_modal_field(IDD_TO, "NOTES.EXE");
        wf.wm_command(IDOK as usize, 0);
        assert!(wf.visible_file_entries().iter().any(|e| e.name == "NOTES.EXE"));

        // Toggle Read Only attribute via Alt+Enter accelerator
        let notes_idx = wf
            .visible_file_entries()
            .iter()
            .position(|e| e.name == "NOTES.EXE")
            .unwrap() as i32;
        wf.wm_notify(IDC_FILE_LIST, LVN_ITEMCHANGED, notes_idx);
        assert_eq!(
            wf.dispatch_accel(FVIRTKEY | FALT, VK_RETURN),
            WndProcResult::Handled
        );
        assert_eq!(wf.active_dialog, WinfileActiveDialog::Attribs);
        wf.wm_command(IDD_READONLY as usize, 0);
        wf.wm_command(IDOK as usize, 0);
        let notes = wf
            .visible_file_entries()
            .into_iter()
            .find(|e| e.name == "NOTES.EXE")
            .unwrap();
        assert!(notes.attrs.read_only);

        // Delete NOTES.EXE via Delete accelerator
        assert_eq!(
            wf.dispatch_accel(FVIRTKEY, VK_DELETE),
            WndProcResult::Handled
        );
        assert_eq!(wf.active_dialog, WinfileActiveDialog::Delete);
        wf.wm_command(IDOK as usize, 0);
        assert!(!wf.visible_file_entries().iter().any(|e| e.name == "NOTES.EXE"));
    }

    #[test]
    fn view_sort_filter_tree_and_mdi_window_commands() {
        let mut wf = WinfileExeRecomp::new();

        // Sort by Size puts largest file (WINFILE.EXE) right after directories
        wf.wm_command(IDM_BYSIZE as usize, 0);
        let files = wf.visible_file_entries();
        let first_file = files.iter().find(|e| !e.attrs.directory).unwrap();
        assert_eq!(first_file.name, "WINFILE.EXE");

        // By File Type: filter *.INI and show hidden files so WINFILE.INI appears
        wf.wm_command(IDM_VINCLUDE as usize, 0);
        assert_eq!(wf.active_dialog, WinfileActiveDialog::Include);
        wf.set_modal_field(IDD_NAME, "*.INI");
        wf.wm_command(IDD_SHOWHIDDEN as usize, 0);
        wf.wm_command(IDOK as usize, 0);
        let ini_files: Vec<String> = wf
            .visible_file_entries()
            .into_iter()
            .filter(|e| !e.attrs.directory)
            .map(|e| e.name)
            .collect();
        assert!(ini_files.contains(&"WINFILE.INI".to_string()));
        assert!(ini_files.contains(&"WIN.INI".to_string()));
        assert!(!ini_files.contains(&"WINFILE.EXE".to_string()));

        // Tree Expand All and Collapse Branch
        wf.dispatch_accel(FVIRTKEY | FCONTROL, VK_MULTIPLY);
        assert!(wf.visible_tree_dirs().iter().any(|d| d == "C:\\WINDOWS\\SYSTEM"));
        wf.dispatch_accel(FVIRTKEY, VK_SUBTRACT);
        assert!(!wf.visible_tree_dirs().iter().any(|d| d == "C:\\WINDOWS\\SYSTEM"));

        // MDI New Window + Cascade + Tile + Refresh
        wf.wm_command(IDM_NEWWINDOW as usize, 0);
        assert_eq!(wf.mdi_children.len(), 2);
        wf.dispatch_accel(FVIRTKEY | FSHIFT, VK_F5);
        assert_eq!(wf.mdi_layout, MdiLayoutMode::Cascaded);
        wf.dispatch_accel(FVIRTKEY | FSHIFT, VK_F4);
        assert_eq!(wf.mdi_layout, MdiLayoutMode::Tiled);
        wf.dispatch_accel(FVIRTKEY, VK_F5);
        assert_eq!(wf.refresh_count, 1);
    }

    #[test]
    fn search_label_confirm_and_render_rgba32() {
        let mut wf = WinfileExeRecomp::new();

        // Search recursively for *.EXE under C:\WINDOWS
        wf.wm_command(IDM_SEARCH as usize, 0);
        assert_eq!(wf.active_dialog, WinfileActiveDialog::Search);
        wf.set_modal_field(IDD_NAME, "*.EXE");
        wf.wm_command(IDOK as usize, 0);
        assert!(wf.last_search_results.len() >= 6);
        assert!(wf
            .last_search_results
            .iter()
            .any(|p| p == "C:\\WINDOWS\\SYSTEM\\USER.EXE"));

        // Relabel drive C:
        wf.wm_command(IDM_LABEL as usize, 0);
        wf.set_modal_field(IDD_NAME, "WIN31_DISK");
        wf.wm_command(IDOK as usize, 0);
        assert_eq!(wf.current_drive_info().label, "WIN31_DISK");

        // Resize via WM_SIZE and verify split panes + RGBA32 frame rendering
        assert_eq!(
            wf.wnd_proc(WM_SIZE, 0, make_lparam(640, 400)),
            WndProcResult::Handled
        );
        assert_eq!(wf.dialog_tree.client_size.w, 640);
        assert_eq!(wf.dialog_tree.client_size.h, 400);

        let frame = wf.render_rgba32(640, 400);
        assert_eq!(frame.len(), 640 * 400 * 4);
        assert!(frame.chunks_exact(4).any(|px| px == WIN31_NAVY_RGBA));
        assert!(frame.chunks_exact(4).any(|px| px == WIN31_WHITE_RGBA));

        // Switch to DirOnly and verify tree pane hides
        wf.wm_command(IDM_DIRONLY as usize, 0);
        let tree_ctrl = wf
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_DIR_TREE)
            .unwrap();
        assert!(!tree_ctrl.visible);
    }

    fn rect_contains_color(buf: &[u8], w: usize, r: PxRect, color: [u8; 4]) -> bool {
        for y in r.y.max(0)..(r.y + r.h).max(0) {
            for x in r.x.max(0)..(r.x + r.w).max(0) {
                let off = (y as usize * w + x as usize) * 4;
                if buf.get(off..off + 4) == Some(&color) {
                    return true;
                }
            }
        }
        false
    }

    #[test]
    fn drive_bar_icons_and_active_frame_rendering() {
        let mut wf = WinfileExeRecomp::new();
        wf.wm_size(640, 400);
        let layout = wf.compute_main_mdi_layout(640, 400);

        // Drive bar sits cleanly below the 18px menu bar and above the MDI title bar
        assert!(layout.drive_a.y >= layout.menu_bar.h);
        assert!(layout.drive_a.y + layout.drive_a.h <= layout.mdi_title_bar.y);
        assert_eq!(wf.dialog_tree.hit_test_control(layout.drive_a.x + 5, layout.drive_a.y + 5), Some(IDC_DRIVE_A));
        assert_eq!(wf.dialog_tree.hit_test_control(layout.drive_c.x + 5, layout.drive_c.y + 5), Some(IDC_DRIVE_C));
        assert_eq!(wf.dialog_tree.hit_test_control(layout.drive_d.x + 5, layout.drive_d.y + 5), Some(IDC_DRIVE_D));

        let frame_c = wf.render_rgba32(640, 400);
        // 16-color drive icons: lime access LED on A:/C:/D:, cyan sheen on CD-ROM D:
        assert!(rect_contains_color(&frame_c, 640, layout.drive_a, WIN31_LIME_RGBA));
        assert!(rect_contains_color(&frame_c, 640, layout.drive_c, WIN31_LIME_RGBA));
        assert!(rect_contains_color(&frame_c, 640, layout.drive_d, WIN31_CYAN_RGBA));

        // Active drive C: has a crisp 1px black outer frame at top-left corner; A: has dark gray
        let c_off = (layout.drive_c.y as usize * 640 + layout.drive_c.x as usize) * 4;
        let a_off = (layout.drive_a.y as usize * 640 + layout.drive_a.x as usize) * 4;
        assert_eq!(&frame_c[c_off..c_off + 4], &WIN31_BLACK_RGBA);
        assert_eq!(&frame_c[a_off..a_off + 4], &WIN31_DKGRAY_RGBA);

        // Switch to drive A: and verify active border moves from C: to A:
        wf.wm_command(IDC_DRIVE_A as usize, 0);
        let frame_a = wf.render_rgba32(640, 400);
        assert_eq!(&frame_a[a_off..a_off + 4], &WIN31_BLACK_RGBA);
        assert_eq!(&frame_a[c_off..c_off + 4], &WIN31_DKGRAY_RGBA);
    }

    #[test]
    fn split_pane_folder_and_file_icons_16color_palette() {
        let mut wf = WinfileExeRecomp::new();
        wf.wm_size(640, 400);
        let layout = wf.compute_main_mdi_layout(640, 400);
        let frame = wf.render_rgba32(640, 400);

        // Directory tree pane has yellow/olive 16-color folder icons and dark gray tree lines
        assert!(rect_contains_color(&frame, 640, layout.dir_tree, WIN31_YELLOW_RGBA));
        assert!(rect_contains_color(&frame, 640, layout.dir_tree, WIN31_OLIVE_RGBA));
        assert!(rect_contains_color(&frame, 640, layout.dir_tree, WIN31_DKGRAY_RGBA));

        // Splitter bar has 1px black left/right borders and white highlight inside
        let sy = (layout.splitter.y + 10) as usize;
        let sx = layout.splitter.x as usize;
        assert_eq!(&frame[(sy * 640 + sx) * 4..(sy * 640 + sx) * 4 + 4], &WIN31_BLACK_RGBA);
        assert_eq!(&frame[(sy * 640 + sx + 1) * 4..(sy * 640 + sx + 1) * 4 + 4], &WIN31_WHITE_RGBA);
        assert_eq!(
            &frame[(sy * 640 + sx + layout.splitter.w as usize - 1) * 4
                ..(sy * 640 + sx + layout.splitter.w as usize - 1) * 4 + 4],
            &WIN31_BLACK_RGBA
        );

        // File list pane in C:\WINDOWS has folder (SYSTEM) + program icons (.EXE -> teal)
        assert!(rect_contains_color(&frame, 640, layout.file_list, WIN31_YELLOW_RGBA));
        assert!(rect_contains_color(&frame, 640, layout.file_list, WIN31_TEAL_RGBA));
    }

    #[test]
    fn aliased_1bit_ms_sans_serif_text_has_no_gray_aa_halo() {
        let mut wf = WinfileExeRecomp::new();
        wf.wm_size(640, 400);
        let frame = wf.render_rgba32(640, 400);

        // Menu bar (y = 0..18) is pure white background with 1-bit bi-level black text:
        // verify at least some black glyph pixels exist and ZERO intermediate AA gray pixels.
        let mut black_count = 0usize;
        let mut white_count = 0usize;
        for y in 0..18usize {
            for x in 0..640usize {
                let off = (y * 640 + x) * 4;
                let px = [frame[off], frame[off + 1], frame[off + 2], frame[off + 3]];
                if px == WIN31_BLACK_RGBA {
                    black_count += 1;
                } else if px == WIN31_WHITE_RGBA {
                    white_count += 1;
                } else {
                    panic!(
                        "unexpected non-1-bit pixel {:?} at ({}, {}) in Win 3.1 menu bar",
                        px, x, y
                    );
                }
            }
        }
        assert!(black_count > 50, "expected crisp black menu text pixels");
        assert!(white_count > 1000, "expected white menu bar background");
    }

    #[test]
    fn status_bar_recessed_panels_and_modal_dialog_chrome() {
        let mut wf = WinfileExeRecomp::new();
        wf.wm_size(640, 400);
        let layout = wf.compute_main_mdi_layout(640, 400);
        let frame = wf.render_rgba32(640, 400);

        // Recessed status bar panels use both dkgray top/left and white bottom/right bevel edges
        assert!(rect_contains_color(&frame, 640, layout.status_bar, WIN31_DKGRAY_RGBA));
        assert!(rect_contains_color(&frame, 640, layout.status_bar, WIN31_WHITE_RGBA));
        assert!(rect_contains_color(&frame, 640, layout.status_bar, WIN31_BLACK_RGBA));

        // Modal dialog (Properties / Attribs) renders authentic Win 3.1 navy caption + white checkboxes
        wf.wm_command(IDM_ATTRIBS as usize, 0);
        assert_eq!(wf.active_dialog, WinfileActiveDialog::Attribs);
        let modal = wf.render_rgba32(360, 240);
        assert_eq!(modal.len(), 360 * 240 * 4);
        assert!(modal.chunks_exact(4).any(|px| px == WIN31_NAVY_RGBA));
        assert!(modal.chunks_exact(4).any(|px| px == WIN31_WHITE_RGBA));
        assert!(modal.chunks_exact(4).any(|px| px == WIN31_BLACK_RGBA));
    }
}
