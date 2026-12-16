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

use crate::full_app_catalog::{
    all_apps_grouped, lookup_entry, resolve_launch, AppMenuGroup, CatalogLaunchPlan,
    FullCatalogEntry,
};
use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};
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
pub const IDM_CHILD_DEVELOPMENT: u32 = 404;
pub const IDM_CHILD_INTERNET: u32 = 405;
pub const IDM_CHILD_CREATIVE: u32 = 406;
pub const IDM_CHILD_UTILITIES: u32 = 407;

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

// Classic EGA/VGA 16-color icon palette
const EGA_GREEN: [u8; 4] = [0x00, 0x80, 0x00, 0xFF];
const EGA_OLIVE: [u8; 4] = [0x80, 0x80, 0x00, 0xFF];
const EGA_BROWN: [u8; 4] = [0x80, 0x40, 0x00, 0xFF];
const EGA_RED: [u8; 4] = [0xFF, 0x00, 0x00, 0xFF];
const EGA_LIME: [u8; 4] = [0x00, 0xFF, 0x00, 0xFF];
const EGA_BLUE: [u8; 4] = [0x00, 0x00, 0xFF, 0xFF];
const EGA_MAGENTA: [u8; 4] = [0xFF, 0x00, 0xFF, 0xFF];
const EGA_CYAN: [u8; 4] = [0x00, 0xFF, 0xFF, 0xFF];

// Classic MDI layout metrics (Windows 3.1)
pub const WIN31_OUTER_BORDER_PX: i32 = 1;
pub const WIN31_RESIZE_FRAME_PX: i32 = 3;
pub const WIN31_FRAME_INSET_PX: i32 = 5;
pub const FRAME_TITLE_H: i32 = 18;
pub const FRAME_MENU_H: i32 = 19;
pub const MDI_CHILD_TITLE_H: i32 = 18;
pub const ICON_SIZE_PX: i32 = 32;
pub const ICON_GRID_W: i32 = 76;
pub const ICON_GRID_H: i32 = 64;
pub const MIN_ICON_STRIP_H: i32 = 54;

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
    RecompMenuItem {
        id: IDM_CHILD_DEVELOPMENT,
        flags: MF_STRING,
        text: "&5 Development",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CHILD_INTERNET,
        flags: MF_STRING,
        text: "&6 Internet & Comms",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CHILD_CREATIVE,
        flags: MF_STRING,
        text: "&7 Creative & Media",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CHILD_UTILITIES,
        flags: MF_STRING,
        text: "&8 Utilities & Office",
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

    /// Resolves a Program Manager item command line against the unified
    /// `full_app_catalog` for the Win 3.1 / Progman era (`edition_id = 0`).
    pub fn resolve_item_launch(item: &ProgramItem) -> Option<CatalogLaunchPlan> {
        let token = item.command_line.split_whitespace().next().unwrap_or("");
        resolve_launch(token, 0)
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
        let _smoothing_guard = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&WIN31_MDI_BG_RGBA);
        }

        let iw = width as i32;
        let ih = height as i32;
        let inset = WIN31_FRAME_INSET_PX;

        // 1. Frame outer 1px #000000 border, 3px #C0C0C0 resize frame, inner 1px border,
        //    and exact 19px #000080 navy titlebar with [-], centered bold title, and min/max.
        draw_win31_window_frame_and_titlebar(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: iw,
                h: ih,
            },
            "Program Manager",
            true,
            true,
        );

        // 2. Classic white menu bar (File  Options  Window  Help)
        let menu_y = inset + FRAME_TITLE_H + 1;
        let inner_w = (iw - inset * 2).max(0);
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: inset,
                y: menu_y,
                w: inner_w,
                h: FRAME_MENU_H,
            },
            WIN31_WINDOW_BG_RGBA,
        );
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: inset,
                y: menu_y + FRAME_MENU_H - 1,
                w: inner_w,
                h: 1,
            },
            WIN31_BORDER_RGBA,
        );
        let mut mx = inset + 8;
        for top in MENU_PROGMAN_MAIN {
            let label = top.text.replace('&', "");
            let style = TextStyle::regular(11.0);
            draw_text_rgba32(
                &mut buf,
                w,
                mx,
                menu_y + 5,
                &label,
                WIN31_TEXT_RGBA,
                style,
                iw - inset - 2,
            );
            // Draw authentic Win3.1 1px mnemonic underline under the '&'-prefixed letter.
            if let Some(amp_idx) = top.text.find('&') {
                let prefix = &top.text[..amp_idx];
                if let Some(mnem_ch) = top.text[amp_idx + 1..].chars().next() {
                    let prefix_w = if prefix.is_empty() {
                        0
                    } else {
                        measure_text_px(prefix, style)
                    };
                    let mut ch_buf = [0u8; 4];
                    let ch_str = mnem_ch.encode_utf8(&mut ch_buf);
                    let ch_w = measure_text_px(ch_str, style).max(5);
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: mx + prefix_w,
                            y: menu_y + 16,
                            w: ch_w,
                            h: 1,
                        },
                        WIN31_TEXT_RGBA,
                    );
                }
            }
            mx += measure_text_px(&label, style).max(24) + 14;
        }

        // 3. MDI Client workspace
        let client_y = menu_y + FRAME_MENU_H;
        let client_h = (ih - client_y - inset).max(0);
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: inset,
                y: client_y,
                w: inner_w,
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

        let label_style = TextStyle::regular(9.0);
        let label_line_h: i32 = 9;
        let label_line_step: i32 = 11;

        for idx in open_order {
            let group = &self.groups[idx];
            let is_active = idx == self.active_group;
            let gr = PxRect {
                x: inset + group.rect.x,
                y: client_y + group.rect.y,
                w: group.rect.w,
                h: group.rect.h,
            };
            fill_rect(&mut buf, w, h, gr, WIN31_WINDOW_BG_RGBA);
            draw_win31_window_frame_and_titlebar(&mut buf, w, h, gr, &group.title, is_active, true);

            let child_body_x = gr.x + inset;
            let child_body_y = gr.y + inset + MDI_CHILD_TITLE_H + 1;
            let child_body_r = gr.x + gr.w - inset;
            let child_body_b = gr.y + gr.h - inset;

            // Group program item icons (32x32 Win 3.1 pixel art + tight label highlight)
            for (item_idx, item) in group.items.iter().enumerate() {
                let cell_x = child_body_x + item.pos.0;
                let cell_y = child_body_y + item.pos.1;
                if cell_y + ICON_SIZE_PX + 10 > child_body_b || cell_x + ICON_SIZE_PX > child_body_r
                {
                    continue;
                }
                let icon_x = cell_x + (ICON_GRID_W - ICON_SIZE_PX) / 2;
                let icon_y = cell_y;
                let icon_center_x = icon_x + ICON_SIZE_PX / 2;

                let icon_kind = Win31ProgmanIconKind::from_item(item);
                draw_win31_progman_icon_32x32(&mut buf, w, h, icon_x, icon_y, icon_kind);

                let selected = is_active && self.selected_item == Some(item_idx);
                let max_label_w = (ICON_GRID_W - 6).min(child_body_r - cell_x - 2).max(16);
                let (line1, line2) = wrap_icon_label(&item.description, label_style, max_label_w);
                let label_start_y = icon_y + ICON_SIZE_PX + 3;

                draw_win31_icon_label_line(
                    &mut buf,
                    w,
                    h,
                    icon_center_x,
                    label_start_y,
                    &line1,
                    label_style,
                    label_line_h,
                    max_label_w,
                    selected,
                    child_body_x + 1,
                    child_body_r - 1,
                );
                if let Some(ref l2) = line2 {
                    let line2_y = label_start_y + label_line_step;
                    if line2_y + label_line_h <= child_body_b {
                        draw_win31_icon_label_line(
                            &mut buf,
                            w,
                            h,
                            icon_center_x,
                            line2_y,
                            l2,
                            label_style,
                            label_line_h,
                            max_label_w,
                            selected,
                            child_body_x + 1,
                            child_body_r - 1,
                        );
                    }
                }
            }
        }

        // 5. Draw minimized MDI group icons along the bottom of the MDI client
        let mut min_x = inset + 12;
        let mut min_y = (ih - inset - MIN_ICON_STRIP_H + 4).max(client_y + 4);
        for group in self
            .groups
            .iter()
            .filter(|g| g.window_state == MdiWindowState::Minimized)
        {
            if min_x + ICON_GRID_W > iw - inset && min_x > inset + 12 {
                min_x = inset + 12;
                min_y = (min_y - MIN_ICON_STRIP_H).max(client_y + 4);
            }
            let icon_x = min_x + (ICON_GRID_W - ICON_SIZE_PX) / 2;
            let icon_center_x = icon_x + ICON_SIZE_PX / 2;
            draw_win31_progman_icon_32x32(
                &mut buf,
                w,
                h,
                icon_x,
                min_y,
                Win31ProgmanIconKind::GroupMinimized,
            );
            draw_win31_icon_label_line(
                &mut buf,
                w,
                h,
                icon_center_x,
                min_y + ICON_SIZE_PX + 3,
                &group.title,
                label_style,
                label_line_h,
                ICON_GRID_W - 4,
                false,
                inset + 2,
                iw - inset - 2,
            );
            min_x += ICON_GRID_W + 8;
        }

        // 6. Composite active modal dialog centered over the MDI frame
        if self.active_dialog != ProgmanActiveDialog::MainFrame {
            let dlg_w = (self.dialog_tree.client_size.w + inset * 2).max(160) as u32;
            let dlg_h =
                (self.dialog_tree.client_size.h + FRAME_TITLE_H + inset * 2 + 2).max(80) as u32;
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
            draw_win31_window_frame_and_titlebar(
                &mut buf,
                w,
                h,
                dlg_rect,
                &self.dialog_tree.title,
                true,
                false,
            );
            blit_rgba32(
                &mut buf,
                w,
                h,
                &dlg_body,
                self.dialog_tree.client_size.w.max(1) as usize,
                self.dialog_tree.client_size.h.max(1) as usize,
                ox + inset,
                oy + inset + FRAME_TITLE_H + 1,
            );
        }

        buf
    }
}

/// Classic Windows 3.1 Program Manager 32x32 16-color icon identifiers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Win31ProgmanIconKind {
    FileManager,
    ControlPanel,
    PrintManager,
    ClipboardViewer,
    MsDosPrompt,
    WindowsSetup,
    PifEditor,
    ReadMe,
    GroupMinimized,
}

impl Win31ProgmanIconKind {
    pub const ALL: [Self; 9] = [
        Self::FileManager,
        Self::ControlPanel,
        Self::PrintManager,
        Self::ClipboardViewer,
        Self::MsDosPrompt,
        Self::WindowsSetup,
        Self::PifEditor,
        Self::ReadMe,
        Self::GroupMinimized,
    ];

    pub fn from_item(item: &ProgramItem) -> Self {
        let cmd = item.command_line.to_ascii_lowercase();
        let desc = item.description.to_ascii_lowercase();
        if cmd.contains("winfile") || desc.contains("file manager") {
            Self::FileManager
        } else if cmd.contains("control") || desc.contains("control panel") {
            Self::ControlPanel
        } else if cmd.contains("printman") || desc.contains("print manager") {
            Self::PrintManager
        } else if cmd.contains("clipbrd") || desc.contains("clipboard") {
            Self::ClipboardViewer
        } else if cmd.contains("command.com") || desc.contains("ms-dos") {
            Self::MsDosPrompt
        } else if cmd.contains("setup") || desc.contains("windows setup") {
            Self::WindowsSetup
        } else if cmd.contains("pifedit") || desc.contains("pif editor") {
            Self::PifEditor
        } else if cmd.contains("readme")
            || desc.contains("read me")
            || cmd.contains("write.exe")
            || cmd.contains("notepad.exe")
        {
            Self::ReadMe
        } else {
            match item.icon_index % 8 {
                0 => Self::FileManager,
                1 => Self::ControlPanel,
                2 => Self::PrintManager,
                3 => Self::ClipboardViewer,
                4 => Self::MsDosPrompt,
                5 => Self::WindowsSetup,
                6 => Self::PifEditor,
                _ => Self::ReadMe,
            }
        }
    }
}

/// Computes the exact Windows 3.1 selected icon label highlight rectangle:
/// strictly `label_w + 4` px wide and `label_h + 2` px tall, centered horizontally
/// under `icon_center_x`.
pub const fn compute_selected_label_highlight_rect(
    icon_center_x: i32,
    label_top_y: i32,
    label_w: i32,
    label_h: i32,
) -> PxRect {
    let w = label_w + 4;
    let h = label_h + 2;
    PxRect {
        x: icon_center_x - w / 2,
        y: label_top_y - 1,
        w,
        h,
    }
}

fn wrap_icon_label(text: &str, style: TextStyle, max_w: i32) -> (String, Option<String>) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return (String::new(), None);
    }
    if measure_text_px(trimmed, style) <= max_w {
        return (trimmed.to_string(), None);
    }
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.len() >= 2 {
        let mut best_split = 1usize;
        for split in 1..words.len() {
            let candidate = words[..split].join(" ");
            if measure_text_px(&candidate, style) <= max_w {
                best_split = split;
            } else {
                break;
            }
        }
        let line1 = words[..best_split].join(" ");
        let line2 = words[best_split..].join(" ");
        return (line1, Some(line2));
    }
    (trimmed.to_string(), None)
}

#[allow(clippy::too_many_arguments)]
fn draw_win31_icon_label_line(
    buf: &mut [u8],
    w: usize,
    h: usize,
    icon_center_x: i32,
    label_top_y: i32,
    text: &str,
    style: TextStyle,
    label_h: i32,
    max_label_w: i32,
    selected: bool,
    clip_left: i32,
    clip_right: i32,
) {
    if text.is_empty() {
        return;
    }
    let measured_w = measure_text_px(text, style).clamp(1, max_label_w);
    let text_x = (icon_center_x - measured_w / 2).max(clip_left);
    if selected {
        let mut hl =
            compute_selected_label_highlight_rect(icon_center_x, label_top_y, measured_w, label_h);
        if hl.x < clip_left {
            hl.x = clip_left;
        }
        if hl.x + hl.w > clip_right {
            hl.w = (clip_right - hl.x).max(0);
        }
        fill_rect(buf, w, h, hl, WIN31_ACTIVE_TITLE_RGBA);
    }
    draw_text_rgba32(
        buf,
        w,
        text_x,
        label_top_y,
        text,
        if selected {
            WIN31_WHITE_RGBA
        } else {
            WIN31_TEXT_RGBA
        },
        style,
        (text_x + measured_w + 1).min(clip_right),
    );
}

/// Draws a classic Windows 3.1 window frame and titlebar:
/// - 1px `#000000` outer border
/// - 3px `#C0C0C0` resize frame with corner tick marks
/// - 1px `#000000` inner border
/// - Exact 19px `#000080` navy active bar (or `#FFFFFF` inactive)
/// - Authentic `[-]` left control-menu box
/// - Centered bold white (active) / black (inactive) title text
/// - Raised 3D `▼` (minimize) and `▲` (maximize) caption buttons on the right
fn draw_win31_window_frame_and_titlebar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: PxRect,
    title: &str,
    active: bool,
    show_minmax: bool,
) {
    if rect.w < 24 || rect.h < 28 {
        return;
    }
    // 1. Outer 1px #000000 border
    draw_rect_outline(buf, w, h, rect, WIN31_BORDER_RGBA);

    // 2. 3px #C0C0C0 resize frame
    let rf = WIN31_RESIZE_FRAME_PX;
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: rect.x + 1,
            y: rect.y + 1,
            w: (rect.w - 2).max(0),
            h: rf,
        },
        WIN31_DIALOG_BG_RGBA,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: rect.x + 1,
            y: rect.y + rect.h - 1 - rf,
            w: (rect.w - 2).max(0),
            h: rf,
        },
        WIN31_DIALOG_BG_RGBA,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: rect.x + 1,
            y: rect.y + 1,
            w: rf,
            h: (rect.h - 2).max(0),
        },
        WIN31_DIALOG_BG_RGBA,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: rect.x + rect.w - 1 - rf,
            y: rect.y + 1,
            w: rf,
            h: (rect.h - 2).max(0),
        },
        WIN31_DIALOG_BG_RGBA,
    );

    // Classic Win 3.1 resize corner tick marks in the 3px frame
    let tick = WIN31_FRAME_INSET_PX + FRAME_TITLE_H;
    if rect.w > tick * 2 && rect.h > tick * 2 {
        for tx in [rect.x + tick, rect.x + rect.w - 1 - tick] {
            fill_rect(buf, w, h, PxRect { x: tx, y: rect.y + 1, w: 1, h: rf }, WIN31_BORDER_RGBA);
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: tx,
                    y: rect.y + rect.h - 1 - rf,
                    w: 1,
                    h: rf,
                },
                WIN31_BORDER_RGBA,
            );
        }
        for ty in [rect.y + tick, rect.y + rect.h - 1 - tick] {
            fill_rect(buf, w, h, PxRect { x: rect.x + 1, y: ty, w: rf, h: 1 }, WIN31_BORDER_RGBA);
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: rect.x + rect.w - 1 - rf,
                    y: ty,
                    w: rf,
                    h: 1,
                },
                WIN31_BORDER_RGBA,
            );
        }
    }

    // 3. Inner 1px #000000 border around client + titlebar area
    draw_rect_outline(
        buf,
        w,
        h,
        PxRect {
            x: rect.x + 1 + rf,
            y: rect.y + 1 + rf,
            w: (rect.w - 2 - rf * 2).max(0),
            h: (rect.h - 2 - rf * 2).max(0),
        },
        WIN31_BORDER_RGBA,
    );

    // 4. Exact 19px titlebar (#000080 active, #FFFFFF inactive)
    let inset = WIN31_FRAME_INSET_PX;
    let title_x = rect.x + inset;
    let title_y = rect.y + inset;
    let title_w = (rect.w - inset * 2).max(0);
    let title_h = FRAME_TITLE_H;
    let title_bg = if active {
        WIN31_ACTIVE_TITLE_RGBA
    } else {
        WIN31_INACTIVE_TITLE_RGBA
    };
    let title_fg = if active {
        WIN31_WHITE_RGBA
    } else {
        WIN31_TEXT_RGBA
    };
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: title_x,
            y: title_y,
            w: title_w,
            h: title_h,
        },
        title_bg,
    );
    // 1px black separator immediately below the 19px titlebar
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: title_x,
            y: title_y + title_h,
            w: title_w,
            h: 1,
        },
        WIN31_BORDER_RGBA,
    );

    // 5. Authentic [-] left control-menu box (19x19)
    let sys_w = 19;
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: title_x,
            y: title_y,
            w: sys_w,
            h: title_h,
        },
        WIN31_DIALOG_BG_RGBA,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: title_x + sys_w,
            y: title_y,
            w: 1,
            h: title_h,
        },
        WIN31_BORDER_RGBA,
    );
    // Horizontal control-menu bar inside [-] box
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: title_x + 3,
            y: title_y + 8,
            w: 13,
            h: 3,
        },
        WIN31_BORDER_RGBA,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: title_x + 4,
            y: title_y + 9,
            w: 11,
            h: 1,
        },
        WIN31_WHITE_RGBA,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: title_x + 4,
            y: title_y + 11,
            w: 12,
            h: 1,
        },
        WIN31_SHADOW_RGBA,
    );

    // 6. Authentic raised 3D minimize (down arrow) and maximize (up arrow) buttons
    let mut right_edge = title_x + title_w;
    if show_minmax && title_w > 64 {
        let btn_w = 18;
        let max_x = right_edge - btn_w;
        let min_x = max_x - 1 - btn_w;
        draw_win31_caption_button(buf, w, h, max_x, title_y, btn_w, title_h, false);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: max_x - 1,
                y: title_y,
                w: 1,
                h: title_h,
            },
            WIN31_BORDER_RGBA,
        );
        draw_win31_caption_button(buf, w, h, min_x, title_y, btn_w, title_h, true);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: min_x - 1,
                y: title_y,
                w: 1,
                h: title_h,
            },
            WIN31_BORDER_RGBA,
        );
        right_edge = min_x - 1;
    }

    // 7. Centered bold title text
    let text_left = title_x + sys_w + 3;
    let text_right = (right_edge - 2).max(text_left);
    let style = TextStyle::bold(10.0);
    let tw = measure_text_px(title, style);
    let tx = text_left + ((text_right - text_left - tw) / 2).max(0);
    draw_text_rgba32(buf, w, tx, title_y + 6, title, title_fg, style, text_right);
}

#[allow(clippy::too_many_arguments)]
fn draw_win31_caption_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    bx: i32,
    by: i32,
    bw: i32,
    bh: i32,
    is_minimize: bool,
) {
    fill_rect(buf, w, h, PxRect { x: bx, y: by, w: bw, h: bh }, WIN31_DIALOG_BG_RGBA);
    // 3D raised bevel highlight (top/left white, bottom/right dark gray)
    fill_rect(buf, w, h, PxRect { x: bx, y: by, w: bw - 1, h: 1 }, WIN31_HILITE_RGBA);
    fill_rect(buf, w, h, PxRect { x: bx, y: by, w: 1, h: bh - 1 }, WIN31_HILITE_RGBA);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: bx + 1,
            y: by + bh - 1,
            w: bw - 1,
            h: 1,
        },
        WIN31_SHADOW_RGBA,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: bx + bw - 1,
            y: by + 1,
            w: 1,
            h: bh - 1,
        },
        WIN31_SHADOW_RGBA,
    );
    // Crisp 7x4 1-bit triangle glyph (downward for minimize, upward for maximize)
    let cx = bx + bw / 2;
    let cy = by + (bh - 4) / 2;
    for row in 0..4 {
        let half = if is_minimize { 3 - row } else { row };
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: cx - half,
                y: cy + row,
                w: half * 2 + 1,
                h: 1,
            },
            WIN31_BORDER_RGBA,
        );
    }
}

#[inline]
fn set_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, col: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    buf[idx..idx + 4].copy_from_slice(&col);
}

/// Renders an authentic 32x32 Windows 3.1 16-color pixel-art icon with 1px black outlines.
pub fn draw_win31_progman_icon_32x32(
    buf: &mut [u8],
    w: usize,
    h: usize,
    ox: i32,
    oy: i32,
    kind: Win31ProgmanIconKind,
) {
    let rect = |x: i32, y: i32, rw: i32, rh: i32| PxRect {
        x: ox + x,
        y: oy + y,
        w: rw,
        h: rh,
    };
    match kind {
        Win31ProgmanIconKind::FileManager => {
            // Yellow two-drawer filing cabinet with 3D olive shading and metal handles
            fill_rect(buf, w, h, rect(5, 2, 20, 28), WIN31_ICON_GOLD_RGBA);
            fill_rect(buf, w, h, rect(25, 4, 3, 26), EGA_OLIVE);
            fill_rect(buf, w, h, rect(6, 2, 19, 2), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(5, 2, 23, 28), WIN31_BORDER_RGBA);
            // Vertical divider between front face and right shaded side
            fill_rect(buf, w, h, rect(24, 3, 1, 26), WIN31_BORDER_RGBA);
            // Drawer 1 (top)
            draw_rect_outline(buf, w, h, rect(7, 5, 16, 11), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(11, 7, 8, 3), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(11, 7, 8, 3), WIN31_SHADOW_RGBA);
            fill_rect(buf, w, h, rect(12, 12, 6, 2), WIN31_DIALOG_BG_RGBA);
            fill_rect(buf, w, h, rect(12, 13, 6, 1), WIN31_BORDER_RGBA);
            // Drawer 2 (bottom)
            draw_rect_outline(buf, w, h, rect(7, 17, 16, 11), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(11, 19, 8, 3), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(11, 19, 8, 3), WIN31_SHADOW_RGBA);
            fill_rect(buf, w, h, rect(12, 24, 6, 2), WIN31_DIALOG_BG_RGBA);
            fill_rect(buf, w, h, rect(12, 25, 6, 1), WIN31_BORDER_RGBA);
        }
        Win31ProgmanIconKind::ControlPanel => {
            // Classic Win 3.1 PC monitor (top-left) + clock & color sliders (bottom-right)
            fill_rect(buf, w, h, rect(2, 2, 19, 15), WIN31_DIALOG_BG_RGBA);
            draw_rect_outline(buf, w, h, rect(2, 2, 19, 15), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(4, 4, 15, 10), WIN31_ICON_TEAL_RGBA);
            draw_rect_outline(buf, w, h, rect(4, 4, 15, 10), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(5, 5, 4, 2), EGA_CYAN);
            // PC base / keyboard stand
            fill_rect(buf, w, h, rect(4, 17, 15, 5), WIN31_SHADOW_RGBA);
            draw_rect_outline(buf, w, h, rect(4, 17, 15, 5), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(13, 19, 4, 1), EGA_LIME);
            // Clock / control panel card overlapping bottom-right
            fill_rect(buf, w, h, rect(13, 11, 17, 19), WIN31_DIALOG_BG_RGBA);
            draw_rect_outline(buf, w, h, rect(13, 11, 17, 19), WIN31_BORDER_RGBA);
            // Analog clock face
            fill_rect(buf, w, h, rect(16, 13, 11, 9), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(16, 13, 11, 9), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(21, 15, 1, 3), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(21, 17, 4, 1), EGA_RED);
            // Slider bars below clock
            fill_rect(buf, w, h, rect(15, 24, 13, 1), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(18, 23, 3, 3), EGA_BLUE);
            fill_rect(buf, w, h, rect(15, 27, 13, 1), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(23, 26, 3, 3), WIN31_ICON_GOLD_RGBA);
        }
        Win31ProgmanIconKind::PrintManager => {
            // White paper feeding into top of dot-matrix printer
            fill_rect(buf, w, h, rect(7, 2, 18, 12), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(7, 2, 18, 12), WIN31_BORDER_RGBA);
            for ly in [5, 8, 11] {
                fill_rect(buf, w, h, rect(10, ly, 12, 1), WIN31_ACTIVE_TITLE_RGBA);
                set_px(buf, w, h, ox + 8, oy + ly, WIN31_SHADOW_RGBA);
                set_px(buf, w, h, ox + 23, oy + ly, WIN31_SHADOW_RGBA);
            }
            // Printer housing
            fill_rect(buf, w, h, rect(3, 13, 26, 13), WIN31_DIALOG_BG_RGBA);
            fill_rect(buf, w, h, rect(4, 22, 24, 3), WIN31_SHADOW_RGBA);
            draw_rect_outline(buf, w, h, rect(3, 13, 26, 13), WIN31_BORDER_RGBA);
            // Paper slot & roller bar
            fill_rect(buf, w, h, rect(6, 15, 20, 2), WIN31_BORDER_RGBA);
            // Status LEDs (green power + red alert)
            fill_rect(buf, w, h, rect(23, 19, 3, 2), EGA_LIME);
            fill_rect(buf, w, h, rect(19, 19, 3, 2), EGA_RED);
            // Paper output tray at bottom
            fill_rect(buf, w, h, rect(7, 25, 18, 5), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(7, 25, 18, 5), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(10, 27, 12, 1), WIN31_SHADOW_RGBA);
        }
        Win31ProgmanIconKind::ClipboardViewer => {
            // Brown wooden clipboard with silver clip and lined white paper
            fill_rect(buf, w, h, rect(5, 4, 22, 26), EGA_BROWN);
            fill_rect(buf, w, h, rect(6, 5, 20, 1), EGA_OLIVE);
            draw_rect_outline(buf, w, h, rect(5, 4, 22, 26), WIN31_BORDER_RGBA);
            // Metal paper clip at top center
            fill_rect(buf, w, h, rect(11, 1, 10, 6), WIN31_DIALOG_BG_RGBA);
            fill_rect(buf, w, h, rect(12, 2, 8, 2), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(11, 1, 10, 6), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(14, 2, 4, 2), WIN31_SHADOW_RGBA);
            // White paper sheet pinned on clipboard
            fill_rect(buf, w, h, rect(8, 7, 16, 20), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(8, 7, 16, 20), WIN31_BORDER_RGBA);
            for (ly, lw) in [(11, 11), (14, 12), (17, 9), (20, 11), (23, 8)] {
                fill_rect(buf, w, h, rect(10, ly, lw, 1), WIN31_ACTIVE_TITLE_RGBA);
            }
        }
        Win31ProgmanIconKind::MsDosPrompt => {
            // Classic gray CRT monitor with black screen and crisp C:\> prompt
            fill_rect(buf, w, h, rect(2, 2, 28, 21), WIN31_DIALOG_BG_RGBA);
            fill_rect(buf, w, h, rect(3, 21, 26, 1), WIN31_SHADOW_RGBA);
            draw_rect_outline(buf, w, h, rect(2, 2, 28, 21), WIN31_BORDER_RGBA);
            // Black CRT screen
            fill_rect(buf, w, h, rect(5, 5, 22, 14), WIN31_BORDER_RGBA);
            draw_rect_outline(buf, w, h, rect(4, 4, 24, 16), WIN31_SHADOW_RGBA);
            // Crisp pixel-art "C:\>" in bright white/green on black CRT
            // 'C' at (7, 8)
            fill_rect(buf, w, h, rect(7, 8, 3, 1), WIN31_WHITE_RGBA);
            fill_rect(buf, w, h, rect(7, 8, 1, 5), WIN31_WHITE_RGBA);
            fill_rect(buf, w, h, rect(7, 12, 3, 1), WIN31_WHITE_RGBA);
            // ':' at (11, 9) and (11, 11)
            set_px(buf, w, h, ox + 11, oy + 9, WIN31_WHITE_RGBA);
            set_px(buf, w, h, ox + 11, oy + 11, WIN31_WHITE_RGBA);
            // '\' at (13..16, 8..12)
            set_px(buf, w, h, ox + 13, oy + 8, WIN31_WHITE_RGBA);
            set_px(buf, w, h, ox + 14, oy + 10, WIN31_WHITE_RGBA);
            set_px(buf, w, h, ox + 15, oy + 12, WIN31_WHITE_RGBA);
            // '>' at (17..19, 8..12)
            set_px(buf, w, h, ox + 17, oy + 8, WIN31_WHITE_RGBA);
            set_px(buf, w, h, ox + 18, oy + 9, WIN31_WHITE_RGBA);
            set_px(buf, w, h, ox + 19, oy + 10, WIN31_WHITE_RGBA);
            set_px(buf, w, h, ox + 18, oy + 11, WIN31_WHITE_RGBA);
            set_px(buf, w, h, ox + 17, oy + 12, WIN31_WHITE_RGBA);
            // Prompt cursor bar
            fill_rect(buf, w, h, rect(21, 12, 4, 1), EGA_LIME);
            // Monitor pedestal & power LED
            fill_rect(buf, w, h, rect(11, 23, 10, 4), WIN31_SHADOW_RGBA);
            draw_rect_outline(buf, w, h, rect(11, 23, 10, 4), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(6, 26, 20, 4), WIN31_DIALOG_BG_RGBA);
            draw_rect_outline(buf, w, h, rect(6, 26, 20, 4), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(24, 20, 3, 1), WIN31_ICON_TEAL_RGBA);
        }
        Win31ProgmanIconKind::WindowsSetup => {
            // Classic PC in upper-left + blue 3.5" floppy disk in lower-right
            fill_rect(buf, w, h, rect(2, 2, 18, 14), WIN31_DIALOG_BG_RGBA);
            draw_rect_outline(buf, w, h, rect(2, 2, 18, 14), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(4, 4, 14, 9), WIN31_ICON_TEAL_RGBA);
            draw_rect_outline(buf, w, h, rect(4, 4, 14, 9), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(4, 16, 14, 4), WIN31_SHADOW_RGBA);
            draw_rect_outline(buf, w, h, rect(4, 16, 14, 4), WIN31_BORDER_RGBA);
            // Blue 3.5" floppy disk foreground
            fill_rect(buf, w, h, rect(11, 11, 19, 19), EGA_BLUE);
            draw_rect_outline(buf, w, h, rect(11, 11, 19, 19), WIN31_BORDER_RGBA);
            // Corner notch
            set_px(buf, w, h, ox + 29, oy + 11, WIN31_WHITE_RGBA);
            // Silver metal shutter at top
            fill_rect(buf, w, h, rect(15, 11, 11, 7), WIN31_DIALOG_BG_RGBA);
            draw_rect_outline(buf, w, h, rect(15, 11, 11, 7), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(22, 13, 2, 4), WIN31_ACTIVE_TITLE_RGBA);
            // White label at bottom
            fill_rect(buf, w, h, rect(14, 20, 13, 9), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(14, 20, 13, 9), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(15, 21, 11, 2), EGA_RED);
            fill_rect(buf, w, h, rect(16, 25, 9, 1), WIN31_ACTIVE_TITLE_RGBA);
        }
        Win31ProgmanIconKind::PifEditor => {
            // White sheet with drop shadow and red/blue PIF header
            fill_rect(buf, w, h, rect(7, 4, 21, 26), WIN31_SHADOW_RGBA);
            fill_rect(buf, w, h, rect(4, 2, 22, 26), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(4, 2, 22, 26), WIN31_BORDER_RGBA);
            // Red/Blue PIF header bar
            fill_rect(buf, w, h, rect(5, 3, 10, 7), EGA_RED);
            fill_rect(buf, w, h, rect(15, 3, 10, 7), EGA_BLUE);
            fill_rect(buf, w, h, rect(5, 10, 20, 1), WIN31_BORDER_RGBA);
            // Pixel-art white "PIF" letters inside header
            // P
            fill_rect(buf, w, h, rect(7, 4, 1, 5), WIN31_WHITE_RGBA);
            fill_rect(buf, w, h, rect(8, 4, 2, 1), WIN31_WHITE_RGBA);
            fill_rect(buf, w, h, rect(9, 5, 1, 1), WIN31_WHITE_RGBA);
            fill_rect(buf, w, h, rect(8, 6, 2, 1), WIN31_WHITE_RGBA);
            // I
            fill_rect(buf, w, h, rect(14, 4, 1, 5), WIN31_WHITE_RGBA);
            // F
            fill_rect(buf, w, h, rect(18, 4, 1, 5), WIN31_WHITE_RGBA);
            fill_rect(buf, w, h, rect(19, 4, 2, 1), WIN31_WHITE_RGBA);
            fill_rect(buf, w, h, rect(19, 6, 2, 1), WIN31_WHITE_RGBA);
            // Form fields & checkboxes below header
            for ly in [14, 18, 22] {
                draw_rect_outline(buf, w, h, rect(7, ly, 3, 3), WIN31_BORDER_RGBA);
                fill_rect(buf, w, h, rect(12, ly + 1, 11, 1), WIN31_ACTIVE_TITLE_RGBA);
            }
            // Small yellow pencil accent at bottom right
            fill_rect(buf, w, h, rect(22, 22, 6, 3), WIN31_ICON_GOLD_RGBA);
            draw_rect_outline(buf, w, h, rect(22, 22, 6, 3), WIN31_BORDER_RGBA);
        }
        Win31ProgmanIconKind::ReadMe => {
            // Classic white document with folded dog-ear corner & blue text lines
            fill_rect(buf, w, h, rect(5, 2, 22, 28), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(5, 2, 22, 28), WIN31_BORDER_RGBA);
            // Folded top-right dog-ear corner (6x6)
            fill_rect(buf, w, h, rect(21, 2, 6, 6), WIN31_DIALOG_BG_RGBA);
            fill_rect(buf, w, h, rect(21, 2, 1, 6), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(21, 7, 6, 1), WIN31_BORDER_RGBA);
            // Clear outer corner triangle above diagonal and draw diagonal edge
            for d in 0..6 {
                for c in (d + 1)..6 {
                    set_px(buf, w, h, ox + 21 + c, oy + 2 + d, WIN31_WINDOW_BG_RGBA);
                }
                set_px(buf, w, h, ox + 21 + d, oy + 2 + d, WIN31_BORDER_RGBA);
            }
            // Crisp blue text lines
            for (ly, lw) in [(8, 11), (11, 15), (14, 14), (17, 15), (20, 12), (23, 15), (26, 9)] {
                fill_rect(buf, w, h, rect(8, ly, lw, 1), EGA_BLUE);
            }
        }
        Win31ProgmanIconKind::GroupMinimized => {
            // Authentic Win 3.1 miniature group window icon with 6 tiny colorful icon dots inside
            fill_rect(buf, w, h, rect(1, 3, 30, 26), WIN31_WHITE_RGBA);
            draw_rect_outline(buf, w, h, rect(1, 3, 30, 26), WIN31_BORDER_RGBA);
            // Miniature navy title bar
            fill_rect(buf, w, h, rect(2, 4, 28, 5), WIN31_ACTIVE_TITLE_RGBA);
            fill_rect(buf, w, h, rect(2, 9, 28, 1), WIN31_BORDER_RGBA);
            // Tiny control-menu box on left and tiny caption button on right
            fill_rect(buf, w, h, rect(2, 4, 4, 5), WIN31_DIALOG_BG_RGBA);
            fill_rect(buf, w, h, rect(6, 4, 1, 5), WIN31_BORDER_RGBA);
            fill_rect(buf, w, h, rect(26, 4, 4, 5), WIN31_DIALOG_BG_RGBA);
            fill_rect(buf, w, h, rect(25, 4, 1, 5), WIN31_BORDER_RGBA);
            // 6 tiny icon dots (3x2 grid) inside the miniature group window
            let dot_colors = [
                WIN31_ICON_GOLD_RGBA,
                WIN31_ICON_TEAL_RGBA,
                EGA_RED,
                EGA_BLUE,
                EGA_GREEN,
                EGA_MAGENTA,
            ];
            for (idx, col) in dot_colors.iter().enumerate() {
                let col_i = (idx % 3) as i32;
                let row_i = (idx / 3) as i32;
                let dx = 5 + col_i * 8;
                let dy = 12 + row_i * 8;
                fill_rect(buf, w, h, rect(dx, dy, 5, 5), *col);
                draw_rect_outline(buf, w, h, rect(dx, dy, 5, 5), WIN31_BORDER_RGBA);
            }
        }
    }
}

fn program_item_from_catalog(entry: &FullCatalogEntry, icon_index: u16) -> ProgramItem {
    let working_dir = if entry.is_inbox {
        "C:\\WINDOWS"
    } else {
        "C:\\Program Files"
    };
    ProgramItem::new(entry.display_name, entry.exe_name, working_dir, icon_index)
}

fn push_catalog_entries_dedup(items: &mut Vec<ProgramItem>, entries: &[FullCatalogEntry]) {
    for entry in entries {
        let already = items.iter().any(|existing| {
            existing.command_line.eq_ignore_ascii_case(entry.exe_name)
                || existing.description.eq_ignore_ascii_case(entry.display_name)
                || (entry.id == "cmd"
                    && existing.command_line.eq_ignore_ascii_case("command.com"))
        });
        if !already {
            let idx = (items.len() % 8) as u16;
            items.push(program_item_from_catalog(entry, idx));
        }
    }
}

fn default_win31_groups() -> Vec<ProgramGroup> {
    let grouped = all_apps_grouped(0);
    let entries_for = |target: AppMenuGroup| -> Vec<FullCatalogEntry> {
        grouped
            .iter()
            .find(|sec| sec.group == target)
            .map(|sec| sec.entries.clone())
            .unwrap_or_default()
    };

    // Main group: classic Win 3.1 / NT 3.51 tools + Internet Explorer, Claude,
    // Antigravity, and all remaining System & Admin catalog entries.
    let mut main_items = vec![
        ProgramItem::new("File Manager", "winfile.exe", "C:\\WINDOWS", 0),
        ProgramItem::new("Control Panel", "control.exe", "C:\\WINDOWS", 1),
        ProgramItem::new("Print Manager", "control.exe", "C:\\WINDOWS", 2),
        ProgramItem::new("Clipboard Viewer", "clipbrd.exe", "C:\\WINDOWS", 3),
        ProgramItem::new("MS-DOS Prompt", "command.com", "C:\\WINDOWS", 4),
        ProgramItem::new("Internet Explorer", "iexplore.exe", "C:\\Program Files", 5),
        ProgramItem::new("Claude", "Claude.exe", "C:\\Program Files", 6),
        ProgramItem::new("Antigravity", "Antigravity.exe", "C:\\Program Files", 7),
    ];
    push_catalog_entries_dedup(&mut main_items, &entries_for(AppMenuGroup::SystemAndAdmin));

    // Accessories group: every Accessories entry from full_app_catalog.
    let mut accessories_items = Vec::new();
    push_catalog_entries_dedup(&mut accessories_items, &entries_for(AppMenuGroup::Accessories));

    // Games group: every Games entry from full_app_catalog.
    let mut games_items = Vec::new();
    push_catalog_entries_dedup(&mut games_items, &entries_for(AppMenuGroup::Games));

    // Development group: Claude + all Development entries (Antigravity, VS Code,
    // Cursor, OpenCode, Dev-C++, FASM, IDA Free, etc.).
    let mut dev_items = Vec::new();
    if let Some(claude) = lookup_entry("claude", 0) {
        dev_items.push(program_item_from_catalog(&claude, 0));
    }
    push_catalog_entries_dedup(&mut dev_items, &entries_for(AppMenuGroup::Development));

    // Internet & Comms group: Internet Explorer, Vesktop, Messenger, Microsoft Chat,
    // AtomicFTP, Lynx, and all InternetAndComms entries.
    let mut internet_items = Vec::new();
    push_catalog_entries_dedup(
        &mut internet_items,
        &entries_for(AppMenuGroup::InternetAndComms),
    );

    // Creative & Media group: Paint + all CreativeAndMedia entries (Audacity,
    // Blender, Inkscape, MilkyTracker, Media Player, Movie Maker, etc.).
    let mut creative_items = Vec::new();
    if let Some(paint) = lookup_entry("mspaint", 0) {
        creative_items.push(program_item_from_catalog(&paint, 0));
    }
    push_catalog_entries_dedup(
        &mut creative_items,
        &entries_for(AppMenuGroup::CreativeAndMedia),
    );

    // Utilities & Office group: all remaining vibeDOS suite apps.
    let mut utilities_items = Vec::new();
    push_catalog_entries_dedup(
        &mut utilities_items,
        &entries_for(AppMenuGroup::UtilitiesAndOffice),
    );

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
            z_order: 8,
            items: main_items,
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
            z_order: 7,
            items: accessories_items,
        },
        ProgramGroup {
            title: "Games".to_string(),
            group_file: "GAMES.GRP".to_string(),
            window_state: MdiWindowState::Minimized,
            rect: PxRect {
                x: 52,
                y: 52,
                w: 440,
                h: 220,
            },
            z_order: 6,
            items: games_items,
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
            z_order: 5,
            items: Vec::new(),
        },
        ProgramGroup {
            title: "Development".to_string(),
            group_file: "DEVELOP.GRP".to_string(),
            window_state: MdiWindowState::Minimized,
            rect: PxRect {
                x: 96,
                y: 96,
                w: 440,
                h: 220,
            },
            z_order: 4,
            items: dev_items,
        },
        ProgramGroup {
            title: "Internet & Comms".to_string(),
            group_file: "INTERNET.GRP".to_string(),
            window_state: MdiWindowState::Minimized,
            rect: PxRect {
                x: 118,
                y: 118,
                w: 440,
                h: 220,
            },
            z_order: 3,
            items: internet_items,
        },
        ProgramGroup {
            title: "Creative & Media".to_string(),
            group_file: "CREATIVE.GRP".to_string(),
            window_state: MdiWindowState::Minimized,
            rect: PxRect {
                x: 140,
                y: 140,
                w: 440,
                h: 220,
            },
            z_order: 2,
            items: creative_items,
        },
        ProgramGroup {
            title: "Utilities & Office".to_string(),
            group_file: "UTILOFF.GRP".to_string(),
            window_state: MdiWindowState::Minimized,
            rect: PxRect {
                x: 162,
                y: 162,
                w: 440,
                h: 220,
            },
            z_order: 1,
            items: utilities_items,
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
        assert_eq!(MENU_WINDOW_ITEMS.len(), 12);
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
        assert_eq!(pm.groups.len(), 8);
        assert_eq!(pm.groups[0].title, "Main");
        assert_eq!(pm.groups[1].title, "Accessories");
        assert_eq!(pm.groups[2].title, "Games");
        assert_eq!(pm.groups[3].title, "StartUp");
        assert_eq!(pm.groups[4].title, "Development");
        assert_eq!(pm.groups[5].title, "Internet & Comms");
        assert_eq!(pm.groups[6].title, "Creative & Media");
        assert_eq!(pm.groups[7].title, "Utilities & Office");
        assert_eq!(pm.groups[0].window_state, MdiWindowState::Normal);
        assert_eq!(pm.groups[1].window_state, MdiWindowState::Minimized);

        // Select Notepad in Accessories via Window menu + WM_NOTIFY
        assert_eq!(
            pm.wnd_proc(WM_COMMAND, IDM_CHILD_ACCESSORIES as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(pm.active_group, 1);
        assert_eq!(pm.groups[1].window_state, MdiWindowState::Normal);

        let notepad_idx = pm.groups[1]
            .items
            .iter()
            .position(|it| it.command_line.eq_ignore_ascii_case("notepad.exe"))
            .expect("Notepad must be present in Accessories");

        // Toggle Minimize on Use, then double-click Notepad
        assert_eq!(
            pm.wm_command(IDM_MINONRUN as usize, 0),
            WndProcResult::Handled
        );
        assert!(pm.minimize_on_use);
        assert_eq!(
            pm.wnd_proc(
                WM_NOTIFY,
                IDC_PM_ITEM_LIST as usize,
                make_notify_lparam(NM_DBLCLK, notepad_idx as i32)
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

        pm.set_pending_group_fields("Custom Tools", "");
        assert_eq!(pm.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(pm.active_dialog, ProgmanActiveDialog::MainFrame);
        assert_eq!(pm.groups.len(), 9);
        assert_eq!(pm.groups[8].title, "Custom Tools");
        assert_eq!(pm.groups[8].group_file, "CUSTOMTO.GRP");

        // File -> New -> Program Item inside Custom Tools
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
        assert_eq!(pm.groups[8].items.len(), 1);
        assert_eq!(pm.groups[8].items[0].description, "Turbo C");
        assert_eq!(pm.groups[8].items[0].command_line, "C:\\TC\\BIN\\TC.EXE");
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

    #[test]
    fn win31_progman_icons_are_crisp_distinct_32x32_pixel_art() {
        let mut rendered: Vec<(Win31ProgmanIconKind, Vec<u8>)> = Vec::new();
        for kind in Win31ProgmanIconKind::ALL {
            let mut buf = vec![0xFFu8; 32 * 32 * 4];
            draw_win31_progman_icon_32x32(&mut buf, 32, 32, 0, 0, kind);
            // Every icon has a 1px black outline and multiple non-white EGA colors.
            let has_black_outline = buf.chunks_exact(4).any(|px| px == WIN31_BORDER_RGBA);
            assert!(has_black_outline, "{kind:?} missing 1px black outline");
            let mut unique_colors: Vec<[u8; 4]> = Vec::new();
            for px in buf.chunks_exact(4) {
                let c = [px[0], px[1], px[2], px[3]];
                if !unique_colors.contains(&c) {
                    unique_colors.push(c);
                }
            }
            assert!(
                unique_colors.len() >= 4,
                "{kind:?} looks like a flat placeholder (only {} colors)",
                unique_colors.len()
            );
            rendered.push((kind, buf));
        }

        // All 9 icons must be visually distinct from each other.
        for i in 0..rendered.len() {
            for j in (i + 1)..rendered.len() {
                assert_ne!(
                    rendered[i].1, rendered[j].1,
                    "{:?} and {:?} rendered identically",
                    rendered[i].0, rendered[j].0
                );
            }
        }
    }

    #[test]
    fn win31_selected_label_highlight_is_tight_and_never_overlaps_icon() {
        let label_style = TextStyle::regular(9.0);
        let label = "Read Me";
        let label_w = measure_text_px(label, label_style);
        let label_h = 9;
        let icon_center_x = 100;
        let icon_top_y = 40;
        let label_top_y = icon_top_y + ICON_SIZE_PX + 3;

        let hl =
            compute_selected_label_highlight_rect(icon_center_x, label_top_y, label_w, label_h);
        assert_eq!(hl.w, label_w + 4);
        assert_eq!(hl.h, label_h + 2);
        assert!(hl.w < ICON_GRID_W - 8, "highlight must not stretch to full cell width");
        assert!(
            hl.y >= icon_top_y + ICON_SIZE_PX,
            "highlight must sit strictly below the 32x32 icon"
        );
        assert_eq!(hl.x + hl.w / 2, icon_center_x);
    }

    #[test]
    fn win31_frame_and_mdi_child_titlebars_match_canonical_metrics() {
        let pm = ProgmanExeRecomp::new();
        let w = 640usize;
        let h = 480usize;
        let frame = pm.render_rgba32(w as u32, h as u32);
        let px_at = |x: usize, y: usize| -> [u8; 4] {
            let idx = (y * w + x) * 4;
            [frame[idx], frame[idx + 1], frame[idx + 2], frame[idx + 3]]
        };

        // 1px #000000 outer border
        assert_eq!(px_at(0, 0), WIN31_BORDER_RGBA);
        assert_eq!(px_at(320, 0), WIN31_BORDER_RGBA);
        // 3px #C0C0C0 resize frame at y = 1, 2, 3
        for y in 1..=3 {
            assert_eq!(px_at(320, y), WIN31_DIALOG_BG_RGBA);
        }
        // Inner 1px #000000 border at y = 4
        assert_eq!(px_at(320, 4), WIN31_BORDER_RGBA);
        // Exact 18px #000080 active titlebar at y = 5..23 (at x = 40, clear of [-] and centered text)
        for y in 5..23 {
            assert_eq!(px_at(40, y), WIN31_ACTIVE_TITLE_RGBA);
        }
        // 1px #000000 separator below titlebar at y = 23
        assert_eq!(px_at(40, 23), WIN31_BORDER_RGBA);
        // Left [-] control-menu box at x = 6, y = 6 is #C0C0C0
        assert_eq!(px_at(6, 6), WIN31_DIALOG_BG_RGBA);
        // Right maximize button at x = w - 8, y = 6 is #C0C0C0
        assert_eq!(px_at(w - 8, 6), WIN31_DIALOG_BG_RGBA);
    }

    #[test]
    fn progman_groups_cover_full_vibedos_app_suite() {
        let pm = ProgmanExeRecomp::new();
        let group_by_title = |title: &str| -> &ProgramGroup {
            pm.groups
                .iter()
                .find(|g| g.title == title)
                .unwrap_or_else(|| panic!("missing Progman group: {title}"))
        };

        let has_item = |group_title: &str, needle: &str| -> bool {
            let nl = needle.to_ascii_lowercase();
            group_by_title(group_title).items.iter().any(|it| {
                it.description.to_ascii_lowercase().contains(&nl)
                    || it.command_line.to_ascii_lowercase().contains(&nl)
            })
        };

        // Main group required items
        for req in [
            "File Manager",
            "Control Panel",
            "Print Manager",
            "Clipboard Viewer",
            "MS-DOS Prompt",
            "Internet Explorer",
            "Claude",
            "Antigravity",
        ] {
            assert!(has_item("Main", req), "Main group missing {req}");
        }

        // Games group required items
        for req in [
            "Minesweeper",
            "Solitaire",
            "FreeCell",
            "Hearts",
            "Spider",
            "Pinball",
            "DOOM",
            "Cave Story",
            "Freeciv",
            "Hover!",
        ] {
            assert!(has_item("Games", req), "Games group missing {req}");
        }

        // Development group required items
        for req in [
            "Claude",
            "Antigravity",
            "VS Code",
            "Cursor",
            "OpenCode",
            "Dev-C++",
            "FASM",
            "IDA",
        ] {
            assert!(
                has_item("Development", req),
                "Development group missing {req}"
            );
        }

        // Internet & Comms group required items
        for req in [
            "Internet Explorer",
            "Vesktop",
            "Messenger",
            "Microsoft Chat",
            "AtomicFTP",
            "Lynx",
        ] {
            assert!(
                has_item("Internet & Comms", req),
                "Internet & Comms group missing {req}"
            );
        }

        // Creative & Media group required items
        for req in [
            "Paint",
            "Audacity",
            "Blender",
            "Inkscape",
            "MilkyTracker",
            "Media Player",
            "Movie Maker",
        ] {
            assert!(
                has_item("Creative & Media", req),
                "Creative & Media group missing {req}"
            );
        }

        // Utilities & Office group required items
        for req in ["Everything", "WinRAR", "Foxit"] {
            assert!(
                has_item("Utilities & Office", req),
                "Utilities & Office group missing {req}"
            );
        }

        // Every single entry from full_app_catalog::all_entries_for_edition(0)
        // must be represented in at least one Progman group.
        let catalog = crate::full_app_catalog::all_entries_for_edition(0);
        for entry in &catalog {
            let present = pm.groups.iter().any(|g| {
                g.items.iter().any(|it| {
                    it.command_line.eq_ignore_ascii_case(entry.exe_name)
                        || it.description.eq_ignore_ascii_case(entry.display_name)
                        || (entry.id == "cmd"
                            && it.command_line.eq_ignore_ascii_case("command.com"))
                })
            });
            assert!(
                present,
                "catalog entry {} ({}) missing from Progman groups",
                entry.display_name, entry.exe_name
            );
        }
    }

    #[test]
    fn every_progman_item_resolves_to_launchable_catalog_target() {
        let pm = ProgmanExeRecomp::new();
        let mut total_items = 0usize;
        for group in &pm.groups {
            for item in &group.items {
                total_items += 1;
                let plan = ProgmanExeRecomp::resolve_item_launch(item);
                assert!(
                    plan.is_some(),
                    "Progman item '{}' in group '{}' has unresolvable command '{}'",
                    item.description,
                    group.title,
                    item.command_line
                );
            }
        }
        assert!(
            total_items >= 133,
            "expected at least 133 Progman items across groups, got {total_items}"
        );
    }

    #[test]
    fn progman_render_displays_all_groups_and_suite_icons() {
        let mut pm = ProgmanExeRecomp::new();
        assert_eq!(
            pm.wnd_proc(WM_SIZE, 0, make_lparam(800, 600)),
            WndProcResult::Handled
        );
        let main_frame = pm.render_rgba32(800, 600);
        assert_eq!(main_frame.len(), 800 * 600 * 4);
        assert!(main_frame.chunks_exact(4).any(|px| px == WIN31_ACTIVE_TITLE_RGBA));
        assert!(main_frame.chunks_exact(4).any(|px| px == WIN31_ICON_GOLD_RGBA));

        // Activate Games, Development, Internet & Comms, Creative & Media, and Utilities & Office
        // and verify each produces a distinct rendered frame with icons.
        let mut prev = main_frame;
        for group_idx in [1usize, 2, 4, 5, 6, 7] {
            assert!(pm.activate_group(group_idx));
            let frame = pm.render_rgba32(800, 600);
            assert_eq!(frame.len(), 800 * 600 * 4);
            assert_ne!(
                frame, prev,
                "activating group {} ({}) did not change rendered frame",
                group_idx, pm.groups[group_idx].title
            );
            prev = frame;
        }
    }
}
