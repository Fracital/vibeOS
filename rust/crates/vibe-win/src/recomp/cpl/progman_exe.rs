//! Reassembled Windows 3.1 `progman.exe` (Program Manager MDI Shell).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_PROGMAN_FRAME`, `DLG_CHOOSER`,
//! `DLG_GROUP_PROPS`, `DLG_ITEM_PROPS`, `DLG_MOVE`, `DLG_COPY`, `DLG_RUN`,
//! `DLG_CONFIRM_DELETE`, `DLG_EXIT_WINDOWS`, `DLG_ABOUT`), `RecompControlSpec` arrays
//! with exact DLU geometry, `RT_MENU` hierarchy (`MENU_PROGMAN_MAIN`), and
//! `RT_ACCELERATOR` entries (`ACCEL_PROGMAN`) matching Windows 3.1 / NT 3.x `progman.exe`.
//!
//! `ProgmanExeRecomp` drives live `crate::recomp::RecompDialogTree::from_spec` trees in
//! exact `DLGTEMPLATE` HWND order, implements Win32 `WM_COMMAND`, `WM_NOTIFY`,
//! `WM_SIZE`, `WM_INITDIALOG`, and `WM_CLOSE` dispatch, manages MDI program groups
//! (Main, Accessories, Games, StartUp, and user-created groups) with New, Open, Move,
//! Copy, Delete, Properties, Run, Cascade, Tile, and Arrange Icons, and renders RGBA32
//! frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (Windows 3.1 / NT 3.x progman.exe)
// ============================================================================

pub const PE_FILE_NAME: &str = "progman.exe";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_ENTRY_NAME: &str = "WinMain";
pub const PE_DIALOG_COUNT: usize = 10;
pub const PE_MENU_COUNT: usize = 1;
pub const PE_ACCEL_COUNT: usize = 8;

// Dialog resource IDs (progman.rc)
pub const IDD_PROGMAN_FRAME: u32 = 100;
pub const IDD_CHOOSER: u32 = 1;
pub const IDD_GROUP_PROPS: u32 = 2;
pub const IDD_ITEM_PROPS: u32 = 3;
pub const IDD_MOVE: u32 = 4;
pub const IDD_COPY: u32 = 5;
pub const IDD_RUN: u32 = 6;
pub const IDD_CONFIRM_DELETE: u32 = 7;
pub const IDD_EXIT_WINDOWS: u32 = 8;
pub const IDD_ABOUT: u32 = 9;

// Menu resource ID
pub const IDR_PROGMAN_MENU: u32 = 1;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main MDI frame controls (IDD_PROGMAN_FRAME)
pub const IDC_MDICLIENT: u32 = 1000;
pub const IDC_PM_GROUP_LIST: u32 = 1001;
pub const IDC_PM_ITEM_LIST: u32 = 1002;
pub const IDC_PM_STATUS: u32 = 1003;

// New Program Object dialog controls (IDD_CHOOSER)
pub const IDC_NEW_GROUP_RADIO: u32 = 1101;
pub const IDC_NEW_ITEM_RADIO: u32 = 1102;

// Program Group Properties dialog controls (IDD_GROUP_PROPS)
pub const IDC_GRP_NAME: u32 = 1110;
pub const IDC_GRP_PATH: u32 = 1111;

// Program Item Properties dialog controls (IDD_ITEM_PROPS)
pub const IDC_ITEM_NAME: u32 = 1120;
pub const IDC_ITEM_CMD: u32 = 1121;
pub const IDC_ITEM_DIR: u32 = 1122;
pub const IDC_ITEM_HOTKEY: u32 = 1123;
pub const IDC_ITEM_MINIMIZE: u32 = 1124;
pub const IDC_ITEM_ICON: u32 = 1125;
pub const IDC_ITEM_BROWSE: u32 = 1126;
pub const IDC_ITEM_CHANGEICON: u32 = 1127;

// Move Program Item dialog controls (IDD_MOVE)
pub const IDC_MOVE_ITEM_TXT: u32 = 1130;
pub const IDC_MOVE_FROM_TXT: u32 = 1131;
pub const IDC_MOVE_TO_COMBO: u32 = 1132;

// Copy Program Item dialog controls (IDD_COPY)
pub const IDC_COPY_ITEM_TXT: u32 = 1140;
pub const IDC_COPY_FROM_TXT: u32 = 1141;
pub const IDC_COPY_TO_COMBO: u32 = 1142;

// Run dialog controls (IDD_RUN)
pub const IDC_RUN_CMD: u32 = 1150;
pub const IDC_RUN_MINIMIZE: u32 = 1151;
pub const IDC_RUN_BROWSE: u32 = 1152;

// Delete confirmation dialog controls (IDD_CONFIRM_DELETE)
pub const IDC_DEL_PROMPT: u32 = 1160;

// Exit Windows dialog controls (IDD_EXIT_WINDOWS)
pub const IDC_EXIT_TEXT: u32 = 1170;

// About Program Manager dialog controls (IDD_ABOUT)
pub const IDC_ABOUT_MEM: u32 = 1180;
pub const IDC_ABOUT_RES: u32 = 1181;

// Menu & Accelerator command IDs (progman.h)
pub const IDM_NEW: u32 = 101;
pub const IDM_OPEN: u32 = 102;
pub const IDM_MOVE: u32 = 103;
pub const IDM_COPY: u32 = 104;
pub const IDM_DELETE: u32 = 105;
pub const IDM_PROPS: u32 = 106;
pub const IDM_RUN: u32 = 107;
pub const IDM_EXIT: u32 = 108;

pub const IDM_AUTOARRANGE: u32 = 201;
pub const IDM_MINONRUN: u32 = 202;
pub const IDM_SAVESETTINGS: u32 = 203;

pub const IDM_CASCADE: u32 = 301;
pub const IDM_TILE: u32 = 302;
pub const IDM_ARRANGEICONS: u32 = 303;

pub const IDM_CHILDSTART: u32 = 400;
pub const IDM_CHILD_MAIN: u32 = 400;
pub const IDM_CHILD_ACCESSORIES: u32 = 401;
pub const IDM_CHILD_GAMES: u32 = 402;
pub const IDM_CHILD_STARTUP: u32 = 403;

pub const IDM_HELPINDEX: u32 = 501;
pub const IDM_HELPSEARCH: u32 = 502;
pub const IDM_HELPHELP: u32 = 503;
pub const IDM_HELPTUTORIAL: u32 = 504;
pub const IDM_ABOUT: u32 = 505;

// Win32 Window & Control Styles
pub const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SETFONT: u32 = 0x0000_0040;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;
pub const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const SS_ICON: u32 = 0x0000_0003;

pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;

pub const LBS_NOTIFY: u32 = 0x0000_0001;
pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
pub const CBS_SORT: u32 = 0x0000_0100;

pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

// Menu flags
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;
pub const MF_STRING: u32 = 0x0000;
pub const MF_CHECKED: u32 = 0x0008;

// Accelerator flags & virtual keys
pub const FVIRTKEY: u16 = 0x01;
pub const FSHIFT: u16 = 0x04;
pub const FALT: u16 = 0x10;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;
pub const VK_F4: u16 = 0x73;
pub const VK_F5: u16 = 0x74;
pub const VK_F7: u16 = 0x76;
pub const VK_F8: u16 = 0x77;

// Win32 Messages & Notifications
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_NOTIFY: u32 = 0x004E;

pub const NM_CLICK: i32 = -2;
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const CBN_SELCHANGE: i32 = 1;

// Classic Windows 3.1 palette (RGBA)
pub const WIN31_DIALOG_BG_RGBA: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
pub const WIN31_MDI_BG_RGBA: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
pub const WIN31_WINDOW_BG_RGBA: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WIN31_ACTIVE_TITLE_RGBA: [u8; 4] = [0x00, 0x00, 0x80, 0xFF];
pub const WIN31_INACTIVE_TITLE_RGBA: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WIN31_BORDER_RGBA: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const WIN31_SHADOW_RGBA: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
pub const WIN31_HILITE_RGBA: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WIN31_TEXT_RGBA: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const WIN31_WHITE_RGBA: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WIN31_ICON_TEAL_RGBA: [u8; 4] = [0x00, 0x80, 0x80, 0xFF];
pub const WIN31_ICON_GOLD_RGBA: [u8; 4] = [0xFF, 0xFF, 0x00, 0xFF];

// Classic MDI layout metrics (Windows 3.1)
pub const FRAME_TITLE_H: i32 = 20;
pub const FRAME_MENU_H: i32 = 19;
pub const MDI_CHILD_TITLE_H: i32 = 18;
pub const ICON_GRID_W: i32 = 76;
pub const ICON_GRID_H: i32 = 58;
pub const MIN_ICON_STRIP_H: i32 = 44;

// ============================================================================
// Embedded Authentic Win32 Dialog Templates (RT_DIALOG)
// ============================================================================

pub static DLG_PROGMAN_FRAME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_MDICLIENT,
        class_name: "MDICLIENT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 0,
        y: 0,
        cx: 320,
        cy: 204,
    },
    RecompControlSpec {
        id: IDC_PM_GROUP_LIST,
        class_name: "LISTBOX",
        text: "Main",
        style: WS_CHILD | WS_BORDER | LBS_NOTIFY | WS_VSCROLL,
        ex_style: 0,
        x: 4,
        y: 4,
        cx: 96,
        cy: 180,
    },
    RecompControlSpec {
        id: IDC_PM_ITEM_LIST,
        class_name: "SysListView32",
        text: "File Manager",
        style: WS_CHILD | WS_BORDER | WS_VSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 104,
        y: 4,
        cx: 212,
        cy: 180,
    },
    RecompControlSpec {
        id: IDC_PM_STATUS,
        class_name: "STATIC",
        text: "Main - 8 items",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 206,
        cx: 312,
        cy: 10,
    },
];

pub static DLG_PROGMAN_FRAME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROGMAN_FRAME,
    title: "Program Manager",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPCHILDREN | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 320,
    cy: 220,
    controls: DLG_PROGMAN_FRAME_CONTROLS,
};

pub static DLG_CHOOSER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "New",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 4,
        cx: 104,
        cy: 62,
    },
    RecompControlSpec {
        id: IDC_NEW_GROUP_RADIO,
        class_name: "BUTTON",
        text: "Program &Group",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 12,
        y: 18,
        cx: 92,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NEW_ITEM_RADIO,
        class_name: "BUTTON",
        text: "Program &Item",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 12,
        y: 36,
        cx: 92,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 6,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 24,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 46,
        cx: 42,
        cy: 14,
    },
];

pub static DLG_CHOOSER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CHOOSER,
    title: "New Program Object",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 166,
    cy: 72,
    controls: DLG_CHOOSER_CONTROLS,
};

pub static DLG_GROUP_PROPS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Description:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 10,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_GRP_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 58,
        y: 8,
        cx: 94,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Group File:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 28,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_GRP_PATH,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 58,
        y: 26,
        cx: 94,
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
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 24,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 46,
        cx: 42,
        cy: 14,
    },
];

pub static DLG_GROUP_PROPS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GROUP_PROPS,
    title: "Program Group Properties",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 206,
    cy: 74,
    controls: DLG_GROUP_PROPS_CONTROLS,
};

pub static DLG_ITEM_PROPS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Description:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 10,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ITEM_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 72,
        y: 8,
        cx: 114,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Command Line:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 26,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ITEM_CMD,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 72,
        y: 24,
        cx: 114,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Working Directory:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 42,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ITEM_DIR,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 72,
        y: 40,
        cx: 114,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Shortcut Key:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 58,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ITEM_HOTKEY,
        class_name: "EDIT",
        text: "None",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 72,
        y: 56,
        cx: 114,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ITEM_MINIMIZE,
        class_name: "BUTTON",
        text: "Run &Minimized",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 72,
        y: 74,
        cx: 80,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ITEM_ICON,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 26,
        y: 78,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 6,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 24,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ITEM_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 42,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ITEM_CHANGEICON,
        class_name: "BUTTON",
        text: "Change &Icon...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 60,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 78,
        cx: 42,
        cy: 14,
    },
];

pub static DLG_ITEM_PROPS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ITEM_PROPS,
    title: "Program Item Properties",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 242,
    cy: 116,
    controls: DLG_ITEM_PROPS_CONTROLS,
};

pub static DLG_MOVE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Move Program Item:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 8,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MOVE_ITEM_TXT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 78,
        y: 8,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "From Group:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 20,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MOVE_FROM_TXT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 78,
        y: 20,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&To Group:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 36,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MOVE_TO_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST | CBS_SORT,
        ex_style: 0,
        x: 6,
        y: 48,
        cx: 134,
        cy: 64,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 146,
        y: 6,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 146,
        y: 24,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 146,
        y: 46,
        cx: 42,
        cy: 14,
    },
];

pub static DLG_MOVE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MOVE,
    title: "Move Program Item",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 194,
    cy: 78,
    controls: DLG_MOVE_CONTROLS,
};

pub static DLG_COPY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Copy Program Item:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 8,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_COPY_ITEM_TXT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 78,
        y: 8,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "From Group:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 20,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_COPY_FROM_TXT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 78,
        y: 20,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&To Group:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 36,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_COPY_TO_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST | CBS_SORT,
        ex_style: 0,
        x: 6,
        y: 48,
        cx: 134,
        cy: 64,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 146,
        y: 6,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 146,
        y: 24,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 146,
        y: 46,
        cx: 42,
        cy: 14,
    },
];

pub static DLG_COPY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_COPY,
    title: "Copy Program Item",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 194,
    cy: 78,
    controls: DLG_COPY_CONTROLS,
};

pub static DLG_RUN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Command Line:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 8,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RUN_CMD,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 6,
        y: 20,
        cx: 144,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RUN_MINIMIZE,
        class_name: "BUTTON",
        text: "Run &Minimized",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 6,
        y: 40,
        cx: 80,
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
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 24,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RUN_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 42,
        cx: 42,
        cy: 14,
    },
];

pub static DLG_RUN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RUN,
    title: "Run",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 206,
    cy: 68,
    controls: DLG_RUN_CONTROLS,
};

pub static DLG_CONFIRM_DELETE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DEL_PROMPT,
        class_name: "STATIC",
        text: "Are you sure you want to delete the selected item?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 176,
        cy: 24,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Yes",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 44,
        y: 42,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&No",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 106,
        y: 42,
        cx: 46,
        cy: 14,
    },
];

pub static DLG_CONFIRM_DELETE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CONFIRM_DELETE,
    title: "Delete",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 24,
    y: 24,
    cx: 196,
    cy: 64,
    controls: DLG_CONFIRM_DELETE_CONTROLS,
};

pub static DLG_EXIT_WINDOWS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_EXIT_TEXT,
        class_name: "STATIC",
        text: "This will end your Windows session.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 164,
        cy: 16,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 40,
        y: 36,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 102,
        y: 36,
        cx: 46,
        cy: 14,
    },
];

pub static DLG_EXIT_WINDOWS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EXIT_WINDOWS,
    title: "Exit Windows",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 24,
    y: 24,
    cx: 188,
    cy: 58,
    controls: DLG_EXIT_WINDOWS_CONTROLS,
};

pub static DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Microsoft Windows 3.1",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 10,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Program Manager",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 24,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Copyright (C) 1985-1992 Microsoft Corp.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 38,
        cx: 178,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_MEM,
        class_name: "STATIC",
        text: "Memory: 15,872 KB Free",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 56,
        cx: 178,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_RES,
        class_name: "STATIC",
        text: "System Resources: 84% Free",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 68,
        cx: 178,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 154,
        y: 10,
        cx: 42,
        cy: 14,
    },
];

pub static DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Program Manager",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 24,
    y: 24,
    cx: 204,
    cy: 92,
    controls: DLG_ABOUT_CONTROLS,
};

pub static PROGMAN_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_PROGMAN_FRAME,
    &DLG_CHOOSER,
    &DLG_GROUP_PROPS,
    &DLG_ITEM_PROPS,
    &DLG_MOVE,
    &DLG_COPY,
    &DLG_RUN,
    &DLG_CONFIRM_DELETE,
    &DLG_EXIT_WINDOWS,
    &DLG_ABOUT,
];

// ============================================================================
// Embedded Authentic Win32 Menu Hierarchy (RT_MENU)
// ============================================================================

pub static MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NEW,
        flags: MF_STRING,
        text: "&New...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN,
        flags: MF_STRING,
        text: "&Open\tEnter",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MOVE,
        flags: MF_STRING,
        text: "&Move...\tF7",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_COPY,
        flags: MF_STRING,
        text: "&Copy...\tF8",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DELETE,
        flags: MF_STRING,
        text: "&Delete\tDel",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROPS,
        flags: MF_STRING,
        text: "&Properties...\tAlt+Enter",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_RUN,
        flags: MF_STRING,
        text: "&Run...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXIT,
        flags: MF_STRING,
        text: "E&xit Windows...",
        children: &[],
    },
];

pub static MENU_OPTIONS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_AUTOARRANGE,
        flags: MF_STRING | MF_CHECKED,
        text: "&Auto Arrange",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MINONRUN,
        flags: MF_STRING,
        text: "&Minimize on Use",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SAVESETTINGS,
        flags: MF_STRING | MF_CHECKED,
        text: "&Save Settings on Exit",
        children: &[],
    },
];

pub static MENU_WINDOW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CASCADE,
        flags: MF_STRING,
        text: "&Cascade\tShift+F5",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TILE,
        flags: MF_STRING,
        text: "&Tile\tShift+F4",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ARRANGEICONS,
        flags: MF_STRING,
        text: "&Arrange Icons",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CHILD_MAIN,
        flags: MF_STRING | MF_CHECKED,
        text: "&1 Main",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CHILD_ACCESSORIES,
        flags: MF_STRING,
        text: "&2 Accessories",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CHILD_GAMES,
        flags: MF_STRING,
        text: "&3 Games",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CHILD_STARTUP,
        flags: MF_STRING,
        text: "&4 StartUp",
        children: &[],
    },
];

pub static MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELPINDEX,
        flags: MF_STRING,
        text: "&Contents",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELPSEARCH,
        flags: MF_STRING,
        text: "&Search for Help on...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELPHELP,
        flags: MF_STRING,
        text: "&How to Use Help",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELPTUTORIAL,
        flags: MF_STRING,
        text: "&Windows Tutorial",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ABOUT,
        flags: MF_STRING,
        text: "&About Program Manager...",
        children: &[],
    },
];

pub static MENU_PROGMAN_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Options",
        children: MENU_OPTIONS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Window",
        children: MENU_WINDOW_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub static PROGMAN_MENUS: &[(u32, &[RecompMenuItem])] = &[(IDR_PROGMAN_MENU, MENU_PROGMAN_MAIN)];

// ============================================================================
// Embedded Authentic Win32 Accelerator Table (RT_ACCELERATOR)
// ============================================================================

pub static ACCEL_PROGMAN: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_RETURN,
        cmd: IDM_OPEN as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RETURN,
        cmd: IDM_PROPS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE,
        cmd: IDM_DELETE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F7,
        cmd: IDM_MOVE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F8,
        cmd: IDM_COPY as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FSHIFT,
        key: VK_F5,
        cmd: IDM_CASCADE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FSHIFT,
        key: VK_F4,
        cmd: IDM_TILE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELPINDEX as u16,
    },
];

// ============================================================================
// Live MDI Program Group & State Machine Types
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MdiWindowState {
    Normal,
    Minimized,
    Maximized,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgmanActiveDialog {
    MainFrame,
    NewChooser,
    NewGroup,
    EditGroup,
    NewItem,
    EditItem,
    MoveItem,
    CopyItem,
    RunProgram,
    ConfirmDeleteItem,
    ConfirmDeleteGroup,
    ExitWindows,
    About,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgramItem {
    pub description: String,
    pub command_line: String,
    pub working_dir: String,
    pub shortcut_key: String,
    pub run_minimized: bool,
    pub icon_index: u16,
    pub pos: (i32, i32),
}

impl ProgramItem {
    pub fn new(description: &str, command_line: &str, working_dir: &str, icon_index: u16) -> Self {
        Self {
            description: description.to_string(),
            command_line: command_line.to_string(),
            working_dir: working_dir.to_string(),
            shortcut_key: "None".to_string(),
            run_minimized: false,
            icon_index,
            pos: (16, 12),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgramGroup {
    pub title: String,
    pub group_file: String,
    pub window_state: MdiWindowState,
    pub rect: PxRect,
    pub z_order: u32,
    pub items: Vec<ProgramItem>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchedProgram {
    pub command_line: String,
    pub working_dir: String,
    pub run_minimized: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingGroupEdit {
    pub description: String,
    pub group_file: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingItemEdit {
    pub description: String,
    pub command_line: String,
    pub working_dir: String,
    pub shortcut_key: String,
    pub run_minimized: bool,
    pub icon_index: u16,
}

#[derive(Clone, Debug)]
pub struct ProgmanExeRecomp {
    pub base_units: DialogBaseUnits,
    pub active_dialog: ProgmanActiveDialog,
    pub frame_tree: RecompDialogTree,
    pub dialog_tree: RecompDialogTree,
    pub groups: Vec<ProgramGroup>,
    pub active_group: usize,
    pub selected_item: Option<usize>,
    pub auto_arrange: bool,
    pub minimize_on_use: bool,
    pub save_settings_on_exit: bool,
    pub frame_minimized: bool,
    pub exit_requested: bool,
    pub settings_saved: bool,
    pub help_topic: String,
    pub launched: Vec<LaunchedProgram>,
    pub chooser_is_group: bool,
    pub pending_group: PendingGroupEdit,
    pub pending_item: PendingItemEdit,
    pub pending_target_group: usize,
    pub pending_run_cmd: String,
    pub pending_run_minimized: bool,
    pub mdi_client_rect: PxRect,
    pub next_z_order: u32,
}

impl Default for ProgmanExeRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl ProgmanExeRecomp {
    pub fn new() -> Self {
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let frame_tree = RecompDialogTree::from_spec(&DLG_PROGMAN_FRAME, 0x0001_0000, base_units);
        let dialog_tree = frame_tree.clone();
        let mdi_client_rect = PxRect {
            x: 0,
            y: FRAME_TITLE_H + FRAME_MENU_H,
            w: 640,
            h: 480 - (FRAME_TITLE_H + FRAME_MENU_H),
        };

        let mut recomp = Self {
            base_units,
            active_dialog: ProgmanActiveDialog::MainFrame,
            frame_tree,
            dialog_tree,
            groups: default_win31_groups(),
            active_group: 0,
            selected_item: Some(0),
            auto_arrange: true,
            minimize_on_use: false,
            save_settings_on_exit: true,
            frame_minimized: false,
            exit_requested: false,
            settings_saved: false,
            help_topic: String::new(),
            launched: Vec::new(),
            chooser_is_group: false,
            pending_group: PendingGroupEdit {
                description: String::new(),
                group_file: String::new(),
            },
            pending_item: PendingItemEdit {
                description: String::new(),
                command_line: String::new(),
                working_dir: "C:\\WINDOWS".to_string(),
                shortcut_key: "None".to_string(),
                run_minimized: false,
                icon_index: 0,
            },
            pending_target_group: 0,
            pending_run_cmd: String::new(),
            pending_run_minimized: false,
            mdi_client_rect,
            next_z_order: 10,
        };

        for idx in 0..recomp.groups.len() {
            recomp.arrange_group_icons(idx);
        }
        recomp.sync_frame_tree();
        recomp
    }

    pub fn current_group(&self) -> Option<&ProgramGroup> {
        self.groups.get(self.active_group)
    }

    pub fn current_item(&self) -> Option<&ProgramItem> {
        let group = self.groups.get(self.active_group)?;
        let item_idx = self.selected_item?;
        group.items.get(item_idx)
    }

    pub fn open_dialog(&mut self, which: ProgmanActiveDialog) {
        self.active_dialog = which;
        let spec = match which {
            ProgmanActiveDialog::MainFrame => {
                self.sync_frame_tree();
                self.dialog_tree = self.frame_tree.clone();
                return;
            }
            ProgmanActiveDialog::NewChooser => &DLG_CHOOSER,
            ProgmanActiveDialog::NewGroup | ProgmanActiveDialog::EditGroup => &DLG_GROUP_PROPS,
            ProgmanActiveDialog::NewItem | ProgmanActiveDialog::EditItem => &DLG_ITEM_PROPS,
            ProgmanActiveDialog::MoveItem => &DLG_MOVE,
            ProgmanActiveDialog::CopyItem => &DLG_COPY,
            ProgmanActiveDialog::RunProgram => &DLG_RUN,
            ProgmanActiveDialog::ConfirmDeleteItem | ProgmanActiveDialog::ConfirmDeleteGroup => {
                &DLG_CONFIRM_DELETE
            }
            ProgmanActiveDialog::ExitWindows => &DLG_EXIT_WINDOWS,
            ProgmanActiveDialog::About => &DLG_ABOUT,
        };

        self.dialog_tree = RecompDialogTree::from_spec(spec, 0x0002_0000, self.base_units);
        self.sync_active_dialog_controls();
    }

    pub fn sync_frame_tree(&mut self) {
        if let Some(group) = self.groups.get(self.active_group) {
            self.frame_tree
                .set_dlg_item_text(IDC_PM_GROUP_LIST, group.title.clone());
            let item_label = self
                .selected_item
                .and_then(|i| group.items.get(i))
                .map(|it| it.description.as_str())
                .unwrap_or("(none)");
            self.frame_tree
                .set_dlg_item_text(IDC_PM_ITEM_LIST, item_label.to_string());
            self.frame_tree.set_dlg_item_text(
                IDC_PM_STATUS,
                format!("{} - {} items", group.title, group.items.len()),
            );
        } else {
            self.frame_tree
                .set_dlg_item_text(IDC_PM_STATUS, "No groups");
        }
        if self.active_dialog == ProgmanActiveDialog::MainFrame {
            self.dialog_tree = self.frame_tree.clone();
        }
    }

    fn sync_active_dialog_controls(&mut self) {
        match self.active_dialog {
            ProgmanActiveDialog::MainFrame => self.sync_frame_tree(),
            ProgmanActiveDialog::NewChooser => {
                self.set_checked(IDC_NEW_GROUP_RADIO, self.chooser_is_group);
                self.set_checked(IDC_NEW_ITEM_RADIO, !self.chooser_is_group);
            }
            ProgmanActiveDialog::NewGroup | ProgmanActiveDialog::EditGroup => {
                self.dialog_tree
                    .set_dlg_item_text(IDC_GRP_NAME, self.pending_group.description.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_GRP_PATH, self.pending_group.group_file.clone());
            }
            ProgmanActiveDialog::NewItem | ProgmanActiveDialog::EditItem => {
                self.dialog_tree
                    .set_dlg_item_text(IDC_ITEM_NAME, self.pending_item.description.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_ITEM_CMD, self.pending_item.command_line.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_ITEM_DIR, self.pending_item.working_dir.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_ITEM_HOTKEY, self.pending_item.shortcut_key.clone());
                self.set_checked(IDC_ITEM_MINIMIZE, self.pending_item.run_minimized);
            }
            ProgmanActiveDialog::MoveItem => {
                let item_name = self
                    .current_item()
                    .map(|i| i.description.clone())
                    .unwrap_or_default();
                let from_name = self
                    .current_group()
                    .map(|g| g.title.clone())
                    .unwrap_or_default();
                let to_name = self
                    .groups
                    .get(self.pending_target_group)
                    .map(|g| g.title.clone())
                    .unwrap_or_default();
                self.dialog_tree
                    .set_dlg_item_text(IDC_MOVE_ITEM_TXT, item_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_MOVE_FROM_TXT, from_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_MOVE_TO_COMBO, to_name);
            }
            ProgmanActiveDialog::CopyItem => {
                let item_name = self
                    .current_item()
                    .map(|i| i.description.clone())
                    .unwrap_or_default();
                let from_name = self
                    .current_group()
                    .map(|g| g.title.clone())
                    .unwrap_or_default();
                let to_name = self
                    .groups
                    .get(self.pending_target_group)
                    .map(|g| g.title.clone())
                    .unwrap_or_default();
                self.dialog_tree
                    .set_dlg_item_text(IDC_COPY_ITEM_TXT, item_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_COPY_FROM_TXT, from_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_COPY_TO_COMBO, to_name);
            }
            ProgmanActiveDialog::RunProgram => {
                self.dialog_tree
                    .set_dlg_item_text(IDC_RUN_CMD, self.pending_run_cmd.clone());
                self.set_checked(IDC_RUN_MINIMIZE, self.pending_run_minimized);
            }
            ProgmanActiveDialog::ConfirmDeleteItem => {
                let name = self
                    .current_item()
                    .map(|i| i.description.as_str())
                    .unwrap_or("the selected item");
                self.dialog_tree.set_dlg_item_text(
                    IDC_DEL_PROMPT,
                    format!("Are you sure you want to delete the item '{name}'?"),
                );
            }
            ProgmanActiveDialog::ConfirmDeleteGroup => {
                let name = self
                    .current_group()
                    .map(|g| g.title.as_str())
                    .unwrap_or("the selected group");
                self.dialog_tree.set_dlg_item_text(
                    IDC_DEL_PROMPT,
                    format!("Are you sure you want to delete the group '{name}'?"),
                );
            }
            ProgmanActiveDialog::ExitWindows | ProgmanActiveDialog::About => {}
        }
    }

    fn set_checked(&mut self, control_id: u32, checked: bool) {
        if let Some(child) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            child.checked = checked;
        }
    }

    pub fn set_pending_group_fields(&mut self, description: &str, group_file: &str) {
        self.pending_group.description = description.to_string();
        self.pending_group.group_file = group_file.to_string();
        if matches!(
            self.active_dialog,
            ProgmanActiveDialog::NewGroup | ProgmanActiveDialog::EditGroup
        ) {
            self.sync_active_dialog_controls();
        }
    }

    pub fn set_pending_item_fields(
        &mut self,
        description: &str,
        command_line: &str,
        working_dir: &str,
        shortcut_key: &str,
        run_minimized: bool,
    ) {
        self.pending_item.description = description.to_string();
        self.pending_item.command_line = command_line.to_string();
        self.pending_item.working_dir = working_dir.to_string();
        self.pending_item.shortcut_key = shortcut_key.to_string();
        self.pending_item.run_minimized = run_minimized;
        if matches!(
            self.active_dialog,
            ProgmanActiveDialog::NewItem | ProgmanActiveDialog::EditItem
        ) {
            self.sync_active_dialog_controls();
        }
    }

    pub fn set_pending_target_group(&mut self, target_group: usize) {
        if target_group < self.groups.len() {
            self.pending_target_group = target_group;
            if matches!(
                self.active_dialog,
                ProgmanActiveDialog::MoveItem | ProgmanActiveDialog::CopyItem
            ) {
                self.sync_active_dialog_controls();
            }
        }
    }

    pub fn set_pending_run(&mut self, command_line: &str, run_minimized: bool) {
        self.pending_run_cmd = command_line.to_string();
        self.pending_run_minimized = run_minimized;
        if self.active_dialog == ProgmanActiveDialog::RunProgram {
            self.sync_active_dialog_controls();
        }
    }

    pub fn activate_group(&mut self, group_idx: usize) -> bool {
        if group_idx >= self.groups.len() {
            return false;
        }
        self.active_group = group_idx;
        let z = self.next_z_order;
        self.next_z_order += 1;
        let group = &mut self.groups[group_idx];
        group.z_order = z;
        if group.window_state == MdiWindowState::Minimized {
            group.window_state = MdiWindowState::Normal;
        }
        self.selected_item = if group.items.is_empty() {
            None
        } else {
            Some(0)
        };
        self.sync_frame_tree();
        true
    }

    pub fn minimize_group(&mut self, group_idx: usize) -> bool {
        if let Some(group) = self.groups.get_mut(group_idx) {
            group.window_state = MdiWindowState::Minimized;
            if self.active_group == group_idx {
                self.selected_item = None;
            }
            self.sync_frame_tree();
            return true;
        }
        false
    }

    pub fn maximize_group(&mut self, group_idx: usize) -> bool {
        if group_idx >= self.groups.len() {
            return false;
        }
        self.active_group = group_idx;
        let z = self.next_z_order;
        self.next_z_order += 1;
        let client = self.mdi_client_rect;
        let group = &mut self.groups[group_idx];
        group.window_state = MdiWindowState::Maximized;
        group.z_order = z;
        group.rect = PxRect {
            x: 0,
            y: 0,
            w: client.w,
            h: client.h,
        };
        self.arrange_group_icons(group_idx);
        self.sync_frame_tree();
        true
    }

    pub fn cascade_windows(&mut self) {
        let open_indices: Vec<usize> = self
            .groups
            .iter()
            .enumerate()
            .filter(|(_, g)| g.window_state != MdiWindowState::Minimized)
            .map(|(i, _)| i)
            .collect();
        if open_indices.is_empty() {
            return;
        }

        let avail_w = (self.mdi_client_rect.w - 16).max(200);
        let avail_h = (self.mdi_client_rect.h - MIN_ICON_STRIP_H - 12).max(140);
        let win_w = ((avail_w * 3) / 4).max(200);
        let win_h = ((avail_h * 3) / 4).max(130);
        let step_x = 22;
        let step_y = 22;

        for (slot, idx) in open_indices.into_iter().enumerate() {
            let z = self.next_z_order;
            self.next_z_order += 1;
            let x = (slot as i32) * step_x;
            let y = (slot as i32) * step_y;
            let group = &mut self.groups[idx];
            group.window_state = MdiWindowState::Normal;
            group.z_order = z;
            group.rect = PxRect {
                x,
                y,
                w: win_w.min((self.mdi_client_rect.w - x).max(160)),
                h: win_h.min((avail_h - y).max(110)),
            };
            self.arrange_group_icons(idx);
        }
        self.sync_frame_tree();
    }

    pub fn tile_windows(&mut self) {
        let open_indices: Vec<usize> = self
            .groups
            .iter()
            .enumerate()
            .filter(|(_, g)| g.window_state != MdiWindowState::Minimized)
            .map(|(i, _)| i)
            .collect();
        let count = open_indices.len();
        if count == 0 {
            return;
        }

        let avail_w = self.mdi_client_rect.w.max(200);
        let avail_h = (self.mdi_client_rect.h - MIN_ICON_STRIP_H).max(120);
        let cols = if count <= 3 { 1 } else { 2 };
        let rows_per_col = count.div_ceil(cols);
        let col_w = avail_w / (cols as i32);

        for (slot, idx) in open_indices.into_iter().enumerate() {
            let col = slot / rows_per_col;
            let row = slot % rows_per_col;
            let items_in_this_col = if col == cols - 1 {
                count - col * rows_per_col
            } else {
                rows_per_col
            };
            let row_h = avail_h / (items_in_this_col as i32);
            let x = (col as i32) * col_w;
            let y = (row as i32) * row_h;
            let w = if col == cols - 1 {
                avail_w - x
            } else {
                col_w
            };
            let h = if row == items_in_this_col - 1 {
                avail_h - y
            } else {
                row_h
            };

            let group = &mut self.groups[idx];
            group.window_state = MdiWindowState::Normal;
            group.rect = PxRect { x, y, w, h };
            self.arrange_group_icons(idx);
        }
        self.sync_frame_tree();
    }

    pub fn arrange_group_icons(&mut self, group_idx: usize) {
        if let Some(group) = self.groups.get_mut(group_idx) {
            let inner_w = (group.rect.w - 16).max(ICON_GRID_W);
            let cols = (inner_w / ICON_GRID_W).max(1) as usize;
            for (idx, item) in group.items.iter_mut().enumerate() {
                let col = (idx % cols) as i32;
                let row = (idx / cols) as i32;
                item.pos = (12 + col * ICON_GRID_W, 10 + row * ICON_GRID_H);
            }
        }
    }

    pub fn launch_selected_item(&mut self) -> bool {
        let Some(group) = self.groups.get(self.active_group) else {
            return false;
        };
        if group.window_state == MdiWindowState::Minimized {
            self.activate_group(self.active_group);
            return true;
        }
        let Some(item_idx) = self.selected_item else {
            return false;
        };
        let Some(item) = group.items.get(item_idx).cloned() else {
            return false;
        };
        self.launched.push(LaunchedProgram {
            command_line: item.command_line,
            working_dir: item.working_dir,
            run_minimized: item.run_minimized,
        });
        if self.minimize_on_use {
            self.frame_minimized = true;
        }
        true
    }

    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        if let Some(entry) = ACCEL_PROGMAN
            .iter()
            .find(|a| a.virt == virt && a.key == key)
        {
            return self.wm_command(entry.cmd as usize, 0);
        }
        WndProcResult::Unhandled
    }

    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            WM_COMMAND => self.wm_command(wparam, lparam),
            WM_NOTIFY => {
                let code = (lparam as u64 & 0xFFFF_FFFF) as u32 as i32;
                let item_index = ((lparam as u64) >> 32) as u32 as i32;
                self.wm_notify(wparam as u32, code, item_index)
            }
            WM_SIZE => {
                let width = (lparam as usize & 0xFFFF) as u16 as i32;
                let height = ((lparam as usize >> 16) & 0xFFFF) as u16 as i32;
                self.wm_size(width, height)
            }
            WM_CLOSE => {
                if self.active_dialog == ProgmanActiveDialog::MainFrame {
                    self.open_dialog(ProgmanActiveDialog::ExitWindows);
                } else {
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                }
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> WndProcResult {
        let w = width.max(240);
        let h = height.max(180);
        self.frame_tree.client_size = PxRect { x: 0, y: 0, w, h };
        self.mdi_client_rect = PxRect {
            x: 0,
            y: FRAME_TITLE_H + FRAME_MENU_H,
            w,
            h: (h - FRAME_TITLE_H - FRAME_MENU_H).max(100),
        };
        if let Some(mdi) = self
            .frame_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_MDICLIENT)
        {
            mdi.rect = PxRect {
                x: 0,
                y: 0,
                w,
                h: (h - 20).max(80),
            };
        }
        if let Some(status) = self
            .frame_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_PM_STATUS)
        {
            status.rect = PxRect {
                x: 4,
                y: h - 16,
                w: (w - 8).max(60),
                h: 14,
            };
        }
        if self.active_dialog == ProgmanActiveDialog::MainFrame {
            self.dialog_tree = self.frame_tree.clone();
        }
        WndProcResult::Handled
    }

    pub fn wm_notify(&mut self, control_id: u32, code: i32, item_index: i32) -> WndProcResult {
        if item_index < 0 {
            return WndProcResult::Unhandled;
        }
        let idx = item_index as usize;
        match (self.active_dialog, control_id, code) {
            (ProgmanActiveDialog::MainFrame, IDC_PM_GROUP_LIST, LVN_ITEMCHANGED | NM_CLICK) => {
                if self.activate_group(idx) {
                    WndProcResult::Handled
                } else {
                    WndProcResult::Unhandled
                }
            }
            (ProgmanActiveDialog::MainFrame, IDC_PM_ITEM_LIST, LVN_ITEMCHANGED | NM_CLICK) => {
                if let Some(group) = self.groups.get(self.active_group) {
                    if idx < group.items.len() {
                        self.selected_item = Some(idx);
                        self.sync_frame_tree();
                        return WndProcResult::Handled;
                    }
                }
                WndProcResult::Unhandled
            }
            (ProgmanActiveDialog::MainFrame, IDC_PM_ITEM_LIST, NM_DBLCLK) => {
                if let Some(group) = self.groups.get(self.active_group) {
                    if idx < group.items.len() {
                        self.selected_item = Some(idx);
                        self.launch_selected_item();
                        self.sync_frame_tree();
                        return WndProcResult::Handled;
                    }
                }
                WndProcResult::Unhandled
            }
            (
                ProgmanActiveDialog::MoveItem,
                IDC_MOVE_TO_COMBO,
                CBN_SELCHANGE | LVN_ITEMCHANGED,
            )
            | (
                ProgmanActiveDialog::CopyItem,
                IDC_COPY_TO_COMBO,
                CBN_SELCHANGE | LVN_ITEMCHANGED,
            ) => {
                if idx < self.groups.len() {
                    self.set_pending_target_group(idx);
                    WndProcResult::Handled
                } else {
                    WndProcResult::Unhandled
                }
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_command(&mut self, wparam: usize, _lparam: isize) -> WndProcResult {
        let cmd_id = (wparam & 0xFFFF) as u32;

        if self.active_dialog != ProgmanActiveDialog::MainFrame {
            return self.handle_modal_command(cmd_id);
        }

        if cmd_id >= IDM_CHILDSTART && ((cmd_id - IDM_CHILDSTART) as usize) < self.groups.len() {
            let group_idx = (cmd_id - IDM_CHILDSTART) as usize;
            self.activate_group(group_idx);
            return WndProcResult::Handled;
        }

        match cmd_id {
            IDM_NEW => {
                self.chooser_is_group = false;
                self.open_dialog(ProgmanActiveDialog::NewChooser);
                WndProcResult::Handled
            }
            IDM_OPEN => {
                self.launch_selected_item();
                WndProcResult::Handled
            }
            IDM_MOVE => {
                if self.current_item().is_some() && self.groups.len() > 1 {
                    self.pending_target_group = (self.active_group + 1) % self.groups.len();
                    self.open_dialog(ProgmanActiveDialog::MoveItem);
                }
                WndProcResult::Handled
            }
            IDM_COPY => {
                if self.current_item().is_some() && !self.groups.is_empty() {
                    self.pending_target_group = (self.active_group + 1) % self.groups.len();
                    self.open_dialog(ProgmanActiveDialog::CopyItem);
                }
                WndProcResult::Handled
            }
            IDM_DELETE => {
                if self.current_item().is_some() {
                    self.open_dialog(ProgmanActiveDialog::ConfirmDeleteItem);
                } else if self.current_group().is_some() {
                    self.open_dialog(ProgmanActiveDialog::ConfirmDeleteGroup);
                }
                WndProcResult::Handled
            }
            IDM_PROPS => {
                if let Some(item) = self.current_item().cloned() {
                    self.pending_item = PendingItemEdit {
                        description: item.description,
                        command_line: item.command_line,
                        working_dir: item.working_dir,
                        shortcut_key: item.shortcut_key,
                        run_minimized: item.run_minimized,
                        icon_index: item.icon_index,
                    };
                    self.open_dialog(ProgmanActiveDialog::EditItem);
                } else if let Some(group) = self.current_group().cloned() {
                    self.pending_group = PendingGroupEdit {
                        description: group.title,
                        group_file: group.group_file,
                    };
                    self.open_dialog(ProgmanActiveDialog::EditGroup);
                }
                WndProcResult::Handled
            }
            IDM_RUN => {
                self.pending_run_cmd.clear();
                self.pending_run_minimized = false;
                self.open_dialog(ProgmanActiveDialog::RunProgram);
                WndProcResult::Handled
            }
            IDM_EXIT => {
                self.open_dialog(ProgmanActiveDialog::ExitWindows);
                WndProcResult::Handled
            }
            IDM_AUTOARRANGE => {
                self.auto_arrange = !self.auto_arrange;
                if self.auto_arrange {
                    self.arrange_group_icons(self.active_group);
                }
                WndProcResult::Handled
            }
            IDM_MINONRUN => {
                self.minimize_on_use = !self.minimize_on_use;
                WndProcResult::Handled
            }
            IDM_SAVESETTINGS => {
                self.save_settings_on_exit = !self.save_settings_on_exit;
                WndProcResult::Handled
            }
            IDM_CASCADE => {
                self.cascade_windows();
                WndProcResult::Handled
            }
            IDM_TILE => {
                self.tile_windows();
                WndProcResult::Handled
            }
            IDM_ARRANGEICONS => {
                self.arrange_group_icons(self.active_group);
                WndProcResult::Handled
            }
            IDM_HELPINDEX => {
                self.help_topic = "Program Manager Help Contents".to_string();
                WndProcResult::Handled
            }
            IDM_HELPSEARCH => {
                self.help_topic = "Search for Help".to_string();
                WndProcResult::Handled
            }
            IDM_HELPHELP => {
                self.help_topic = "How to Use Help".to_string();
                WndProcResult::Handled
            }
            IDM_HELPTUTORIAL => {
                self.help_topic = "Windows Tutorial".to_string();
                WndProcResult::Handled
            }
            IDM_ABOUT => {
                self.open_dialog(ProgmanActiveDialog::About);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_modal_command(&mut self, cmd_id: u32) -> WndProcResult {
        if cmd_id == IDCANCEL {
            self.open_dialog(ProgmanActiveDialog::MainFrame);
            return WndProcResult::Handled;
        }
        if cmd_id == IDHELP {
            self.help_topic = format!("Help: {:?}", self.active_dialog);
            return WndProcResult::Handled;
        }

        match self.active_dialog {
            ProgmanActiveDialog::NewChooser => match cmd_id {
                IDC_NEW_GROUP_RADIO => {
                    self.chooser_is_group = true;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_NEW_ITEM_RADIO => {
                    self.chooser_is_group = false;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDOK => {
                    if self.chooser_is_group {
                        self.pending_group = PendingGroupEdit {
                            description: String::new(),
                            group_file: String::new(),
                        };
                        self.open_dialog(ProgmanActiveDialog::NewGroup);
                    } else {
                        self.pending_item = PendingItemEdit {
                            description: String::new(),
                            command_line: String::new(),
                            working_dir: "C:\\WINDOWS".to_string(),
                            shortcut_key: "None".to_string(),
                            run_minimized: false,
                            icon_index: 0,
                        };
                        self.open_dialog(ProgmanActiveDialog::NewItem);
                    }
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            ProgmanActiveDialog::NewGroup => {
                if cmd_id == IDOK {
                    let title = self.pending_group.description.trim().to_string();
                    if title.is_empty() {
                        return WndProcResult::Handled;
                    }
                    let file = if self.pending_group.group_file.trim().is_empty() {
                        derive_grp_filename(&title)
                    } else {
                        self.pending_group.group_file.trim().to_string()
                    };
                    let z = self.next_z_order;
                    self.next_z_order += 1;
                    let offset = (self.groups.len() as i32) * 18;
                    self.groups.push(ProgramGroup {
                        title,
                        group_file: file,
                        window_state: MdiWindowState::Normal,
                        rect: PxRect {
                            x: 16 + offset,
                            y: 16 + offset,
                            w: 380,
                            h: 220,
                        },
                        z_order: z,
                        items: Vec::new(),
                    });
                    self.active_group = self.groups.len() - 1;
                    self.selected_item = None;
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            ProgmanActiveDialog::EditGroup => {
                if cmd_id == IDOK {
                    let title = self.pending_group.description.trim().to_string();
                    if !title.is_empty() {
                        if let Some(group) = self.groups.get_mut(self.active_group) {
                            group.title = title;
                            if !self.pending_group.group_file.trim().is_empty() {
                                group.group_file = self.pending_group.group_file.trim().to_string();
                            }
                        }
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            ProgmanActiveDialog::NewItem => match cmd_id {
                IDC_ITEM_MINIMIZE => {
                    self.pending_item.run_minimized = !self.pending_item.run_minimized;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_ITEM_CHANGEICON => {
                    self.pending_item.icon_index = (self.pending_item.icon_index + 1) % 16;
                    WndProcResult::Handled
                }
                IDOK => {
                    let cmd = self.pending_item.command_line.trim().to_string();
                    if cmd.is_empty() {
                        return WndProcResult::Handled;
                    }
                    let desc = if self.pending_item.description.trim().is_empty() {
                        cmd.clone()
                    } else {
                        self.pending_item.description.trim().to_string()
                    };
                    if let Some(group) = self.groups.get_mut(self.active_group) {
                        group.items.push(ProgramItem {
                            description: desc,
                            command_line: cmd,
                            working_dir: self.pending_item.working_dir.clone(),
                            shortcut_key: self.pending_item.shortcut_key.clone(),
                            run_minimized: self.pending_item.run_minimized,
                            icon_index: self.pending_item.icon_index,
                            pos: (16, 12),
                        });
                        self.selected_item = Some(group.items.len() - 1);
                    }
                    if self.auto_arrange {
                        self.arrange_group_icons(self.active_group);
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            ProgmanActiveDialog::EditItem => match cmd_id {
                IDC_ITEM_MINIMIZE => {
                    self.pending_item.run_minimized = !self.pending_item.run_minimized;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_ITEM_CHANGEICON => {
                    self.pending_item.icon_index = (self.pending_item.icon_index + 1) % 16;
                    WndProcResult::Handled
                }
                IDOK => {
                    if let (Some(group), Some(item_idx)) = (
                        self.groups.get_mut(self.active_group),
                        self.selected_item,
                    ) {
                        if let Some(item) = group.items.get_mut(item_idx) {
                            if !self.pending_item.description.trim().is_empty() {
                                item.description = self.pending_item.description.trim().to_string();
                            }
                            if !self.pending_item.command_line.trim().is_empty() {
                                item.command_line =
                                    self.pending_item.command_line.trim().to_string();
                            }
                            item.working_dir = self.pending_item.working_dir.clone();
                            item.shortcut_key = self.pending_item.shortcut_key.clone();
                            item.run_minimized = self.pending_item.run_minimized;
                            item.icon_index = self.pending_item.icon_index;
                        }
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            ProgmanActiveDialog::MoveItem => {
                if cmd_id == IDOK {
                    let src = self.active_group;
                    let dst = self.pending_target_group;
                    if src != dst && dst < self.groups.len() {
                        if let Some(item_idx) = self.selected_item {
                            if item_idx < self.groups[src].items.len() {
                                let item = self.groups[src].items.remove(item_idx);
                                self.groups[dst].items.push(item);
                                if self.auto_arrange {
                                    self.arrange_group_icons(src);
                                    self.arrange_group_icons(dst);
                                }
                                self.selected_item = if self.groups[src].items.is_empty() {
                                    None
                                } else {
                                    Some(item_idx.min(self.groups[src].items.len() - 1))
                                };
                            }
                        }
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            ProgmanActiveDialog::CopyItem => {
                if cmd_id == IDOK {
                    let src = self.active_group;
                    let dst = self.pending_target_group;
                    if dst < self.groups.len() {
                        if let Some(item) = self
                            .selected_item
                            .and_then(|idx| self.groups[src].items.get(idx))
                            .cloned()
                        {
                            self.groups[dst].items.push(item);
                            if self.auto_arrange {
                                self.arrange_group_icons(dst);
                            }
                        }
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            ProgmanActiveDialog::RunProgram => match cmd_id {
                IDC_RUN_MINIMIZE => {
                    self.pending_run_minimized = !self.pending_run_minimized;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDOK => {
                    let cmd = self.pending_run_cmd.trim().to_string();
                    if !cmd.is_empty() {
                        self.launched.push(LaunchedProgram {
                            command_line: cmd,
                            working_dir: "C:\\WINDOWS".to_string(),
                            run_minimized: self.pending_run_minimized,
                        });
                        if self.minimize_on_use {
                            self.frame_minimized = true;
                        }
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            ProgmanActiveDialog::ConfirmDeleteItem => {
                if cmd_id == IDOK {
                    if let (Some(group), Some(item_idx)) = (
                        self.groups.get_mut(self.active_group),
                        self.selected_item,
                    ) {
                        if item_idx < group.items.len() {
                            group.items.remove(item_idx);
                            self.selected_item = if group.items.is_empty() {
                                None
                            } else {
                                Some(item_idx.min(group.items.len() - 1))
                            };
                        }
                    }
                    if self.auto_arrange {
                        self.arrange_group_icons(self.active_group);
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            ProgmanActiveDialog::ConfirmDeleteGroup => {
                if cmd_id == IDOK && self.active_group < self.groups.len() {
                    self.groups.remove(self.active_group);
                    if self.groups.is_empty() {
                        self.active_group = 0;
                        self.selected_item = None;
                    } else {
                        self.active_group = self.active_group.min(self.groups.len() - 1);
                        self.selected_item = if self.groups[self.active_group].items.is_empty() {
                            None
                        } else {
                            Some(0)
                        };
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            ProgmanActiveDialog::ExitWindows => {
                if cmd_id == IDOK {
                    self.exit_requested = true;
                    if self.save_settings_on_exit {
                        self.settings_saved = true;
                    }
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            ProgmanActiveDialog::About => {
                if cmd_id == IDOK {
                    self.open_dialog(ProgmanActiveDialog::MainFrame);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            ProgmanActiveDialog::MainFrame => WndProcResult::Unhandled,
        }
    }

    /// Renders the Windows 3.1 Program Manager MDI shell (and active modal dialog, if any)
    /// into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&WIN31_MDI_BG_RGBA);
        }

        let iw = width as i32;
        let ih = height as i32;

        // 1. Frame outer border & classic Windows 3.1 navy titlebar
        draw_rect_outline(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: iw,
                h: ih,
            },
            WIN31_BORDER_RGBA,
        );
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 1,
                y: 1,
                w: (iw - 2).max(0),
                h: FRAME_TITLE_H - 1,
            },
            WIN31_ACTIVE_TITLE_RGBA,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            26,
            4,
            "Program Manager",
            WIN31_WHITE_RGBA,
            TextStyle::bold(11.0),
            iw - 26,
        );

        // System menu box on left of titlebar
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 2,
                y: 2,
                w: 16,
                h: FRAME_TITLE_H - 3,
            },
            WIN31_DIALOG_BG_RGBA,
        );
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 5,
                y: 9,
                w: 10,
                h: 3,
            },
            WIN31_BORDER_RGBA,
        );

        // 2. Classic white menu bar (File  Options  Window  Help)
        let menu_y = FRAME_TITLE_H;
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 1,
                y: menu_y,
                w: (iw - 2).max(0),
                h: FRAME_MENU_H,
            },
            WIN31_WINDOW_BG_RGBA,
        );
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 1,
                y: menu_y + FRAME_MENU_H - 1,
                w: (iw - 2).max(0),
                h: 1,
            },
            WIN31_BORDER_RGBA,
        );
        let mut mx = 10;
        for top in MENU_PROGMAN_MAIN {
            let label = top.text.replace('&', "");
            draw_text_rgba32(
                &mut buf,
                w,
                mx,
                menu_y + 4,
                &label,
                WIN31_TEXT_RGBA,
                TextStyle::regular(11.0),
                iw - 4,
            );
            mx += (label.len() as i32) * 7 + 16;
        }

        // 3. MDI Client workspace
        let client_y = FRAME_TITLE_H + FRAME_MENU_H;
        let client_h = (ih - client_y - 1).max(0);
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 1,
                y: client_y,
                w: (iw - 2).max(0),
                h: client_h,
            },
            WIN31_WINDOW_BG_RGBA,
        );

        // 4. Draw non-minimized MDI child group windows in Z-order
        let mut open_order: Vec<usize> = self
            .groups
            .iter()
            .enumerate()
            .filter(|(_, g)| g.window_state != MdiWindowState::Minimized)
            .map(|(i, _)| i)
            .collect();
        open_order.sort_by_key(|&i| self.groups[i].z_order);

        for idx in open_order {
            let group = &self.groups[idx];
            let is_active = idx == self.active_group;
            let gr = PxRect {
                x: 1 + group.rect.x,
                y: client_y + group.rect.y,
                w: group.rect.w,
                h: group.rect.h,
            };
            fill_rect(&mut buf, w, h, gr, WIN31_WINDOW_BG_RGBA);
            draw_rect_outline(&mut buf, w, h, gr, WIN31_BORDER_RGBA);

            // MDI child titlebar
            let title_bg = if is_active {
                WIN31_ACTIVE_TITLE_RGBA
            } else {
                WIN31_INACTIVE_TITLE_RGBA
            };
            let title_fg = if is_active {
                WIN31_WHITE_RGBA
            } else {
                WIN31_TEXT_RGBA
            };
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: gr.x + 1,
                    y: gr.y + 1,
                    w: (gr.w - 2).max(0),
                    h: MDI_CHILD_TITLE_H,
                },
                title_bg,
            );
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: gr.x + 1,
                    y: gr.y + MDI_CHILD_TITLE_H,
                    w: (gr.w - 2).max(0),
                    h: 1,
                },
                WIN31_BORDER_RGBA,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                gr.x + 10,
                gr.y + 4,
                &group.title,
                title_fg,
                TextStyle::bold(10.0),
                gr.x + gr.w - 8,
            );

            // Group program item icons
            for (item_idx, item) in group.items.iter().enumerate() {
                let ix = gr.x + item.pos.0;
                let iy = gr.y + MDI_CHILD_TITLE_H + item.pos.1;
                if iy + 36 > gr.y + gr.h - 2 || ix + 32 > gr.x + gr.w - 2 {
                    continue;
                }
                let icon_rect = PxRect {
                    x: ix + 16,
                    y: iy,
                    w: 24,
                    h: 24,
                };
                let icon_col = if item_idx % 2 == 0 {
                    WIN31_ICON_TEAL_RGBA
                } else {
                    WIN31_ICON_GOLD_RGBA
                };
                fill_rect(&mut buf, w, h, icon_rect, icon_col);
                draw_rect_outline(&mut buf, w, h, icon_rect, WIN31_BORDER_RGBA);

                let selected = is_active && self.selected_item == Some(item_idx);
                if selected {
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: ix + 2,
                            y: iy + 26,
                            w: ICON_GRID_W - 8,
                            h: 13,
                        },
                        WIN31_ACTIVE_TITLE_RGBA,
                    );
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    ix + 4,
                    iy + 27,
                    &item.description,
                    if selected {
                        WIN31_WHITE_RGBA
                    } else {
                        WIN31_TEXT_RGBA
                    },
                    TextStyle::regular(9.0),
                    (ix + ICON_GRID_W - 6).min(gr.x + gr.w - 4),
                );
            }
        }

        // 5. Draw minimized MDI group icons along the bottom of the MDI client
        let mut min_x = 16;
        let min_y = (ih - MIN_ICON_STRIP_H + 4).max(client_y + 4);
        for group in self
            .groups
            .iter()
            .filter(|g| g.window_state == MdiWindowState::Minimized)
        {
            let icon_rect = PxRect {
                x: min_x + 14,
                y: min_y,
                w: 24,
                h: 20,
            };
            fill_rect(&mut buf, w, h, icon_rect, WIN31_DIALOG_BG_RGBA);
            draw_rect_outline(&mut buf, w, h, icon_rect, WIN31_BORDER_RGBA);
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: icon_rect.x + 1,
                    y: icon_rect.y + 1,
                    w: icon_rect.w - 2,
                    h: 5,
                },
                WIN31_ACTIVE_TITLE_RGBA,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                min_x,
                min_y + 22,
                &group.title,
                WIN31_TEXT_RGBA,
                TextStyle::regular(9.0),
                min_x + 76,
            );
            min_x += 84;
        }

        // 6. Composite active modal dialog centered over the MDI frame
        if self.active_dialog != ProgmanActiveDialog::MainFrame {
            let dlg_w = (self.dialog_tree.client_size.w + 4).max(160) as u32;
            let dlg_h = (self.dialog_tree.client_size.h + FRAME_TITLE_H + 4).max(80) as u32;
            let dlg_body = self.dialog_tree.render_rgba32(
                self.dialog_tree.client_size.w.max(1) as u32,
                self.dialog_tree.client_size.h.max(1) as u32,
                WIN31_DIALOG_BG_RGBA,
            );
            let ox = ((iw - dlg_w as i32) / 2).max(2);
            let oy = ((ih - dlg_h as i32) / 2).max(2);
            let dlg_rect = PxRect {
                x: ox,
                y: oy,
                w: dlg_w as i32,
                h: dlg_h as i32,
            };
            fill_rect(&mut buf, w, h, dlg_rect, WIN31_DIALOG_BG_RGBA);
            draw_rect_outline(&mut buf, w, h, dlg_rect, WIN31_BORDER_RGBA);
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: ox + 1,
                    y: oy + 1,
                    w: (dlg_w as i32 - 2).max(0),
                    h: FRAME_TITLE_H,
                },
                WIN31_ACTIVE_TITLE_RGBA,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                ox + 8,
                oy + 5,
                &self.dialog_tree.title,
                WIN31_WHITE_RGBA,
                TextStyle::bold(10.0),
                ox + dlg_w as i32 - 8,
            );
            blit_rgba32(
                &mut buf,
                w,
                h,
                &dlg_body,
                self.dialog_tree.client_size.w.max(1) as usize,
                self.dialog_tree.client_size.h.max(1) as usize,
                ox + 2,
                oy + FRAME_TITLE_H + 2,
            );
        }

        buf
    }
}

fn default_win31_groups() -> Vec<ProgramGroup> {
    vec![
        ProgramGroup {
            title: "Main".to_string(),
            group_file: "MAIN.GRP".to_string(),
            window_state: MdiWindowState::Normal,
            rect: PxRect {
                x: 8,
                y: 8,
                w: 440,
                h: 220,
            },
            z_order: 4,
            items: vec![
                ProgramItem::new("File Manager", "winfile.exe", "C:\\WINDOWS", 0),
                ProgramItem::new("Control Panel", "control.exe", "C:\\WINDOWS", 1),
                ProgramItem::new("Print Manager", "printman.exe", "C:\\WINDOWS", 2),
                ProgramItem::new("Clipboard Viewer", "clipbrd.exe", "C:\\WINDOWS", 3),
                ProgramItem::new("MS-DOS Prompt", "command.com", "C:\\WINDOWS", 4),
                ProgramItem::new("Windows Setup", "setup.exe", "C:\\WINDOWS", 5),
                ProgramItem::new("PIF Editor", "pifedit.exe", "C:\\WINDOWS", 6),
                ProgramItem::new("Read Me", "write.exe readme.wri", "C:\\WINDOWS", 7),
            ],
        },
        ProgramGroup {
            title: "Accessories".to_string(),
            group_file: "ACCESSOR.GRP".to_string(),
            window_state: MdiWindowState::Minimized,
            rect: PxRect {
                x: 30,
                y: 30,
                w: 440,
                h: 220,
            },
            z_order: 3,
            items: vec![
                ProgramItem::new("Write", "write.exe", "C:\\WINDOWS", 0),
                ProgramItem::new("Paintbrush", "pbrush.exe", "C:\\WINDOWS", 1),
                ProgramItem::new("Terminal", "terminal.exe", "C:\\WINDOWS", 2),
                ProgramItem::new("Notepad", "notepad.exe", "C:\\WINDOWS", 3),
                ProgramItem::new("Recorder", "recorder.exe", "C:\\WINDOWS", 4),
                ProgramItem::new("Cardfile", "cardfile.exe", "C:\\WINDOWS", 5),
                ProgramItem::new("Calendar", "calendar.exe", "C:\\WINDOWS", 6),
                ProgramItem::new("Calculator", "calc.exe", "C:\\WINDOWS", 7),
                ProgramItem::new("Clock", "clock.exe", "C:\\WINDOWS", 8),
                ProgramItem::new("Character Map", "charmap.exe", "C:\\WINDOWS", 9),
            ],
        },
        ProgramGroup {
            title: "Games".to_string(),
            group_file: "GAMES.GRP".to_string(),
            window_state: MdiWindowState::Minimized,
            rect: PxRect {
                x: 52,
                y: 52,
                w: 360,
                h: 180,
            },
            z_order: 2,
            items: vec![
                ProgramItem::new("Solitaire", "sol.exe", "C:\\WINDOWS", 0),
                ProgramItem::new("Minesweeper", "winmine.exe", "C:\\WINDOWS", 1),
            ],
        },
        ProgramGroup {
            title: "StartUp".to_string(),
            group_file: "STARTUP.GRP".to_string(),
            window_state: MdiWindowState::Minimized,
            rect: PxRect {
                x: 74,
                y: 74,
                w: 340,
                h: 160,
            },
            z_order: 1,
            items: Vec::new(),
        },
    ]
}

fn derive_grp_filename(title: &str) -> String {
    let stem: String = title
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if stem.is_empty() {
        "GROUP.GRP".to_string()
    } else {
        format!("{stem}.GRP")
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            let idx = (row + x) * 4;
            buf[idx..idx + 4].copy_from_slice(&col);
        }
    }
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        col,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        col,
    );
}

#[allow(clippy::too_many_arguments)]
fn blit_rgba32(
    dst: &mut [u8],
    dw: usize,
    dh: usize,
    src: &[u8],
    sw: usize,
    sh: usize,
    ox: i32,
    oy: i32,
) {
    for sy in 0..sh {
        let dy = oy + sy as i32;
        if dy < 0 || dy >= dh as i32 {
            continue;
        }
        let drow = (dy as usize) * dw;
        let srow = sy * sw;
        for sx in 0..sw {
            let dx = ox + sx as i32;
            if dx < 0 || dx >= dw as i32 {
                continue;
            }
            let di = (drow + dx as usize) * 4;
            let si = (srow + sx) * 4;
            dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn make_lparam(lo: i16, hi: i16) -> isize {
        ((lo as u16 as usize) | ((hi as u16 as usize) << 16)) as isize
    }

    fn make_notify_lparam(notify_code: i32, item_index: i32) -> isize {
        let lo = (notify_code as u32) as u64;
        let hi = (item_index as u32) as u64;
        (lo | (hi << 32)) as isize
    }

    #[test]
    fn embedded_resource_counts_match_metadata() {
        assert_eq!(PROGMAN_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(PROGMAN_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_PROGMAN.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_PROGMAN_FRAME.controls.len(), 4);
        assert_eq!(DLG_CHOOSER.controls.len(), 6);
        assert_eq!(DLG_GROUP_PROPS.controls.len(), 7);
        assert_eq!(DLG_ITEM_PROPS.controls.len(), 15);
        assert_eq!(DLG_MOVE.controls.len(), 9);
        assert_eq!(DLG_COPY.controls.len(), 9);
        assert_eq!(DLG_RUN.controls.len(), 6);
        assert_eq!(DLG_CONFIRM_DELETE.controls.len(), 3);
        assert_eq!(DLG_EXIT_WINDOWS.controls.len(), 3);
        assert_eq!(DLG_ABOUT.controls.len(), 6);

        assert_eq!(MENU_PROGMAN_MAIN.len(), 4);
        assert_eq!(MENU_FILE_ITEMS.len(), 10);
        assert_eq!(MENU_OPTIONS_ITEMS.len(), 3);
        assert_eq!(MENU_WINDOW_ITEMS.len(), 8);
        assert_eq!(MENU_HELP_ITEMS.len(), 6);
    }

    #[test]
    fn all_dialogs_instantiate_in_exact_hwnd_order() {
        let base_hwnd = 0x0003_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        for spec in PROGMAN_DIALOGS {
            let tree = RecompDialogTree::from_spec(spec, base_hwnd, base_units);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.root_hwnd, base_hwnd);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (child, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(child.hwnd, base_hwnd + 1 + idx as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
                assert_eq!(child.style, ctrl.style);
            }
        }
    }

    #[test]
    fn default_win31_groups_and_open_launch_dispatch() {
        let mut pm = ProgmanExeRecomp::new();
        assert_eq!(pm.groups.len(), 4);
        assert_eq!(pm.groups[0].title, "Main");
        assert_eq!(pm.groups[1].title, "Accessories");
        assert_eq!(pm.groups[2].title, "Games");
        assert_eq!(pm.groups[3].title, "StartUp");
        assert_eq!(pm.groups[0].window_state, MdiWindowState::Normal);
        assert_eq!(pm.groups[1].window_state, MdiWindowState::Minimized);

        // Select Notepad in Accessories via Window menu + WM_NOTIFY
        assert_eq!(
            pm.wnd_proc(WM_COMMAND, IDM_CHILD_ACCESSORIES as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(pm.active_group, 1);
        assert_eq!(pm.groups[1].window_state, MdiWindowState::Normal);

        // Toggle Minimize on Use, then double-click Notepad (index 3)
        assert_eq!(
            pm.wm_command(IDM_MINONRUN as usize, 0),
            WndProcResult::Handled
        );
        assert!(pm.minimize_on_use);
        assert_eq!(
            pm.wnd_proc(
                WM_NOTIFY,
                IDC_PM_ITEM_LIST as usize,
                make_notify_lparam(NM_DBLCLK, 3)
            ),
            WndProcResult::Handled
        );
        assert_eq!(pm.launched.len(), 1);
        assert_eq!(pm.launched[0].command_line, "notepad.exe");
        assert!(pm.frame_minimized);
    }

    #[test]
    fn new_group_and_new_item_flow() {
        let mut pm = ProgmanExeRecomp::new();

        // File -> New -> Program Group
        assert_eq!(pm.wm_command(IDM_NEW as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::NewChooser);
        assert_eq!(
            pm.wm_command(IDC_NEW_GROUP_RADIO as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::NewGroup);

        pm.set_pending_group_fields("Development", "");
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::MainFrame);
        assert_eq!(pm.groups.len(), 5);
        assert_eq!(pm.groups[4].title, "Development");
        assert_eq!(pm.groups[4].group_file, "DEVELOPM.GRP");

        // File -> New -> Program Item inside Development
        assert_eq!(pm.wm_command(IDM_NEW as usize, 0), WndProcResult::Handled);
        assert_eq!(
            pm.wm_command(IDC_NEW_ITEM_RADIO as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::NewItem);

        pm.set_pending_item_fields("Turbo C", "C:\\TC\\BIN\\TC.EXE", "C:\\TC", "Ctrl+Alt+T", false);
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::MainFrame);
        assert_eq!(pm.groups[4].items.len(), 1);
        assert_eq!(pm.groups[4].items[0].description, "Turbo C");
        assert_eq!(pm.groups[4].items[0].command_line, "C:\\TC\\BIN\\TC.EXE");
    }

    #[test]
    fn move_copy_properties_and_delete_dispatch() {
        let mut pm = ProgmanExeRecomp::new();
        let main_count_initial = pm.groups[0].items.len();
        let startup_count_initial = pm.groups[3].items.len();

        // Copy File Manager (Main[0]) to StartUp (group 3) via F8 accelerator
        assert_eq!(pm.dispatch_accel(FVIRTKEY, VK_F8), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::CopyItem);
        assert_eq!(
            pm.wm_notify(IDC_COPY_TO_COMBO, CBN_SELCHANGE, 3),
            WndProcResult::Handled
        );
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.groups[0].items.len(), main_count_initial);
        assert_eq!(pm.groups[3].items.len(), startup_count_initial + 1);
        assert_eq!(pm.groups[3].items[0].description, "File Manager");

        // Move Control Panel (Main[1]) to StartUp (group 3) via F7 accelerator
        assert_eq!(
            pm.wm_notify(IDC_PM_ITEM_LIST, LVN_ITEMCHANGED, 1),
            WndProcResult::Handled
        );
        assert_eq!(pm.dispatch_accel(FVIRTKEY, VK_F7), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::MoveItem);
        pm.set_pending_target_group(3);
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.groups[0].items.len(), main_count_initial - 1);
        assert_eq!(pm.groups[3].items.len(), startup_count_initial + 2);
        assert_eq!(pm.groups[3].items[1].description, "Control Panel");

        // Edit properties of Main[0] via Alt+Enter accelerator
        assert_eq!(
            pm.wm_notify(IDC_PM_ITEM_LIST, LVN_ITEMCHANGED, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            pm.dispatch_accel(FVIRTKEY | FALT, VK_RETURN),
            WndProcResult::Handled
        );
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::EditItem);
        pm.set_pending_item_fields("WinFile 3.1", "winfile.exe", "C:\\WINDOWS", "None", true);
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.groups[0].items[0].description, "WinFile 3.1");
        assert!(pm.groups[0].items[0].run_minimized);

        // Delete item via Del accelerator + Yes confirmation
        assert_eq!(
            pm.dispatch_accel(FVIRTKEY, VK_DELETE),
            WndProcResult::Handled
        );
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::ConfirmDeleteItem);
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.groups[0].items.len(), main_count_initial - 2);
    }

    #[test]
    fn mdi_cascade_tile_run_exit_and_render_rgba32() {
        let mut pm = ProgmanExeRecomp::new();
        assert_eq!(
            pm.wnd_proc(WM_SIZE, 0, make_lparam(640, 480)),
            WndProcResult::Handled
        );

        // Open Accessories and Games so 3 MDI child windows are open
        pm.activate_group(1);
        pm.activate_group(2);

        // Cascade via Shift+F5
        assert_eq!(
            pm.dispatch_accel(FVIRTKEY | FSHIFT, VK_F5),
            WndProcResult::Handled
        );
        assert_eq!(pm.groups[0].rect.x, 0);
        assert_eq!(pm.groups[1].rect.x, 22);
        assert_eq!(pm.groups[2].rect.x, 44);
        assert_eq!(pm.groups[2].rect.y, 44);

        // Tile via Shift+F4
        assert_eq!(
            pm.dispatch_accel(FVIRTKEY | FSHIFT, VK_F4),
            WndProcResult::Handled
        );
        assert_eq!(pm.groups[0].rect.x, 0);
        assert_eq!(pm.groups[0].rect.w, 640);
        assert!(pm.groups[1].rect.y > pm.groups[0].rect.y);
        assert!(pm.groups[2].rect.y > pm.groups[1].rect.y);

        // Render MDI desktop frame
        let frame = pm.render_rgba32(640, 480);
        assert_eq!(frame.len(), 640 * 480 * 4);
        assert!(frame.chunks_exact(4).any(|px| px == WIN31_ACTIVE_TITLE_RGBA));
        assert!(frame.chunks_exact(4).any(|px| px == WIN31_ICON_TEAL_RGBA));

        // Run dialog dispatch
        assert_eq!(pm.wm_command(IDM_RUN as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::RunProgram);
        pm.set_pending_run("calc.exe", true);
        let modal_frame = pm.render_rgba32(640, 480);
        assert_eq!(modal_frame.len(), 640 * 480 * 4);
        assert_ne!(modal_frame, frame);
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.launched.len(), 1);
        assert_eq!(pm.launched[0].command_line, "calc.exe");
        assert!(pm.launched[0].run_minimized);

        // Exit Windows dialog saves settings and flags exit_requested
        assert_eq!(pm.wnd_proc(WM_CLOSE, 0, 0), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::ExitWindows);
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert!(pm.exit_requested);
        assert!(pm.settings_saved);
    }
}
