//! Reassembled Windows `msconfig.exe` (System Configuration Utility).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_MSCONFIG_MAIN`,
//! `DLG_PAGE_GENERAL`, `DLG_PAGE_BOOTINI`, `DLG_PAGE_SERVICES`,
//! `DLG_PAGE_STARTUP`, `DLG_PAGE_TOOLS`, `DLG_BOOT_ADVANCED`,
//! `DLG_EXPAND_FILE`, `DLG_RESTART_PROMPT`), `RecompControlSpec` arrays with
//! exact DLU geometry, `RT_MENU` hierarchies (`MENU_MSCONFIG_MAIN`,
//! `MENU_MSCONFIG_CONTEXT`), and `RT_ACCELERATOR` entries (`ACCEL_MSCONFIG`)
//! matching Windows `msconfig.exe`.
//!
//! `MsConfigRecomp` drives live `crate::recomp::RecompDialogTree::from_spec`
//! trees in exact `DLGTEMPLATE` HWND order, implements Win32 `WM_INITDIALOG`,
//! `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, and `WM_CLOSE` dispatch, manages
//! General startup modes, `BOOT.INI` entries and switches, Services checkboxes
//! with Hide All Microsoft Services filtering, Startup item checkboxes, and
//! Tools launching, and renders RGBA32 frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (Windows msconfig.exe)
// ============================================================================

pub const PE_FILE_NAME: &str = "msconfig.exe";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_DIALOG_COUNT: usize = 9;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 11;

// Dialog resource IDs
pub const IDD_MSCONFIG_MAIN: u32 = 100;
pub const IDD_PAGE_GENERAL: u32 = 101;
pub const IDD_PAGE_BOOTINI: u32 = 102;
pub const IDD_PAGE_SERVICES: u32 = 103;
pub const IDD_PAGE_STARTUP: u32 = 104;
pub const IDD_PAGE_TOOLS: u32 = 105;
pub const IDD_BOOT_ADVANCED: u32 = 106;
pub const IDD_EXPAND_FILE: u32 = 107;
pub const IDD_RESTART_PROMPT: u32 = 108;

// Menu resource IDs
pub const IDR_MSCONFIG_MAIN_MENU: u32 = 200;
pub const IDR_MSCONFIG_CONTEXT_MENU: u32 = 201;

// Standard Win32 dialog control IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;
pub const IDC_BTN_APPLY: u32 = 12321;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main PropertySheet controls (IDD_MSCONFIG_MAIN)
pub const IDC_MSCONFIG_TAB: u32 = 1000;
pub const IDC_MSCONFIG_STATUS: u32 = 1001;

// General tab controls (IDD_PAGE_GENERAL)
pub const IDC_GRP_STARTUP_SELECTION: u32 = 1100;
pub const IDC_RB_NORMAL: u32 = 1101;
pub const IDC_RB_DIAGNOSTIC: u32 = 1102;
pub const IDC_RB_SELECTIVE: u32 = 1103;
pub const IDC_CB_SYSTEMINI: u32 = 1104;
pub const IDC_CB_WININI: u32 = 1105;
pub const IDC_CB_SERVICES: u32 = 1106;
pub const IDC_CB_STARTUP: u32 = 1107;
pub const IDC_CB_ORIGINAL_BOOTINI: u32 = 1108;
pub const IDC_BTN_SYS_RESTORE: u32 = 1109;
pub const IDC_BTN_EXPAND_FILE: u32 = 1110;

// BOOT.INI tab controls (IDD_PAGE_BOOTINI)
pub const IDC_LIST_BOOTINI: u32 = 1200;
pub const IDC_BTN_CHECK_PATHS: u32 = 1201;
pub const IDC_BTN_SET_DEFAULT: u32 = 1202;
pub const IDC_BTN_MOVE_UP: u32 = 1203;
pub const IDC_BTN_MOVE_DOWN: u32 = 1204;
pub const IDC_GRP_BOOT_OPTIONS: u32 = 1205;
pub const IDC_CB_SAFEBOOT: u32 = 1206;
pub const IDC_RB_SB_MINIMAL: u32 = 1207;
pub const IDC_RB_SB_NETWORK: u32 = 1208;
pub const IDC_RB_SB_DSREPAIR: u32 = 1209;
pub const IDC_RB_SB_ALTSHELL: u32 = 1210;
pub const IDC_CB_NOGUIBOOT: u32 = 1211;
pub const IDC_CB_BOOTLOG: u32 = 1212;
pub const IDC_CB_BASEVIDEO: u32 = 1213;
pub const IDC_CB_SOS: u32 = 1214;
pub const IDC_EDIT_TIMEOUT: u32 = 1215;
pub const IDC_BTN_BOOT_ADVANCED: u32 = 1216;
pub const IDC_TXT_BOOT_STATUS: u32 = 1217;

// Services tab controls (IDD_PAGE_SERVICES)
pub const IDC_LIST_SERVICES: u32 = 1300;
pub const IDC_CB_HIDE_MS_SERVICES: u32 = 1301;
pub const IDC_TXT_ESSENTIAL_NOTE: u32 = 1302;
pub const IDC_BTN_SVC_ENABLE_ALL: u32 = 1303;
pub const IDC_BTN_SVC_DISABLE_ALL: u32 = 1304;

// Startup tab controls (IDD_PAGE_STARTUP)
pub const IDC_LIST_STARTUP: u32 = 1400;
pub const IDC_BTN_ST_ENABLE_ALL: u32 = 1401;
pub const IDC_BTN_ST_DISABLE_ALL: u32 = 1402;
pub const IDC_TXT_STARTUP_SUMMARY: u32 = 1403;

// Tools tab controls (IDD_PAGE_TOOLS)
pub const IDC_LIST_TOOLS: u32 = 1500;
pub const IDC_EDIT_TOOL_CMD: u32 = 1501;
pub const IDC_BTN_TOOL_LAUNCH: u32 = 1502;
pub const IDC_TXT_TOOL_DESC: u32 = 1503;

// BOOT.INI Advanced Options modal controls (IDD_BOOT_ADVANCED)
pub const IDC_CB_MAXMEM: u32 = 1600;
pub const IDC_EDIT_MAXMEM: u32 = 1601;
pub const IDC_CB_NUMPROC: u32 = 1602;
pub const IDC_EDIT_NUMPROC: u32 = 1603;
pub const IDC_CB_PCILOCK: u32 = 1604;
pub const IDC_CB_DEBUG: u32 = 1605;
pub const IDC_CB_DEBUGPORT: u32 = 1606;
pub const IDC_EDIT_DEBUGPORT: u32 = 1607;
pub const IDC_CB_BAUDRATE: u32 = 1608;
pub const IDC_EDIT_BAUDRATE: u32 = 1609;

// Expand File modal controls (IDD_EXPAND_FILE)
pub const IDC_EDIT_EXPAND_FILE: u32 = 1700;
pub const IDC_EDIT_EXPAND_FROM: u32 = 1701;
pub const IDC_BTN_BROWSE_FROM: u32 = 1702;
pub const IDC_EDIT_EXPAND_TO: u32 = 1703;
pub const IDC_BTN_BROWSE_TO: u32 = 1704;

// Restart prompt modal controls (IDD_RESTART_PROMPT)
pub const IDC_TXT_RESTART_MSG: u32 = 1800;
pub const IDC_CB_DONT_SHOW_RESTART: u32 = 1801;
pub const IDC_BTN_RESTART: u32 = 1802;
pub const IDC_BTN_EXIT_NO_RESTART: u32 = 1803;

// Menu & Accelerator command IDs
pub const IDM_FILE_APPLY: u32 = 40001;
pub const IDM_FILE_RESTORE_DEFAULTS: u32 = 40002;
pub const IDM_FILE_EXPAND_FILE: u32 = 40003;
pub const IDM_FILE_EXIT: u32 = 40004;
pub const IDM_VIEW_TAB_GENERAL: u32 = 40010;
pub const IDM_VIEW_TAB_BOOTINI: u32 = 40011;
pub const IDM_VIEW_TAB_SERVICES: u32 = 40012;
pub const IDM_VIEW_TAB_STARTUP: u32 = 40013;
pub const IDM_VIEW_TAB_TOOLS: u32 = 40014;
pub const IDM_VIEW_REFRESH: u32 = 40015;
pub const IDM_CTX_TOGGLE_ITEM: u32 = 40020;
pub const IDM_CTX_ENABLE_ALL: u32 = 40021;
pub const IDM_CTX_DISABLE_ALL: u32 = 40022;
pub const IDM_CTX_LAUNCH_TOOL: u32 = 40023;
pub const IDM_TOOLS_SYS_RESTORE: u32 = 40030;
pub const IDM_TOOLS_BOOT_ADVANCED: u32 = 40031;
pub const IDM_HELP_TOPICS: u32 = 40040;
pub const IDM_HELP_ABOUT: u32 = 40041;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;

// Win32 Notification codes
pub const NM_DBLCLK: i32 = -3;
pub const NM_CLICK: i32 = -2;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;
pub const TCN_SELCHANGE: i32 = -551;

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
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SHELLFONT: u32 = 0x0000_0048;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;
pub const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const ES_LEFT: u32 = 0x0000_0000;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;
pub const ES_READONLY: u32 = 0x0000_0800;
pub const ES_NUMBER: u32 = 0x0000_2000;

pub const LBS_NOTIFY: u32 = 0x0000_0001;
pub const LBS_NOINTEGRALHEIGHT: u32 = 0x0000_0100;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

pub const TCS_TABS: u32 = 0x0000_0000;

// Menu flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags and virtual key codes
pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_F1: u16 = 0x70;
pub const VK_F5: u16 = 0x74;
pub const VK_1: u16 = 0x31;
pub const VK_2: u16 = 0x32;
pub const VK_3: u16 = 0x33;
pub const VK_4: u16 = 0x34;
pub const VK_5: u16 = 0x35;
pub const VK_A: u16 = 0x41;
pub const VK_D: u16 = 0x44;
pub const VK_E: u16 = 0x45;

// Palette colors for classic/XP dialog rendering
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];
pub const XP_TAB_FACE_RGBA: [u8; 4] = [0xFC, 0xFC, 0xFE, 0xFF];
pub const XP_TAB_INACTIVE_RGBA: [u8; 4] = [0xE4, 0xE0, 0xD0, 0xFF];
pub const XP_HIGHLIGHT_RGBA: [u8; 4] = [0x31, 0x6A, 0xC5, 0xFF];
pub const XP_BORDER_RGBA: [u8; 4] = [0x7F, 0x9D, 0xB9, 0xFF];
pub const XP_HEADER_BG_RGBA: [u8; 4] = [0xEB, 0xEA, 0xDB, 0xFF];

// ============================================================================
// Embedded Win32 RT_DIALOG Templates (Exact DLU Geometry & HWND Order)
// ============================================================================

pub const CONTROLS_MSCONFIG_MAIN: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_MSCONFIG_TAB,
        class_name: "SysTabControl32",
        text: "System Configuration Tabs",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP | TCS_TABS,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 326,
        cy: 224,
    },
    RecompControlSpec {
        id: IDC_MSCONFIG_STATUS,
        class_name: "STATIC",
        text: "Normal Startup",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 239,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 133,
        y: 237,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 185,
        y: 237,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 237,
        y: 237,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 289,
        y: 237,
        cx: 44,
        cy: 14,
    },
];

pub const DLG_MSCONFIG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MSCONFIG_MAIN,
    title: "System Configuration Utility",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 340,
    cy: 258,
    controls: CONTROLS_MSCONFIG_MAIN,
};

pub const CONTROLS_PAGE_GENERAL: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_GRP_STARTUP_SELECTION,
        class_name: "BUTTON",
        text: "Startup Selection",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 12,
        y: 24,
        cx: 316,
        cy: 162,
    },
    RecompControlSpec {
        id: IDC_RB_NORMAL,
        class_name: "BUTTON",
        text: "&Normal Startup - load all device drivers and services",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 22,
        y: 40,
        cx: 294,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RB_DIAGNOSTIC,
        class_name: "BUTTON",
        text: "&Diagnostic Startup - load basic devices and services only",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 22,
        y: 58,
        cx: 294,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RB_SELECTIVE,
        class_name: "BUTTON",
        text: "&Selective Startup",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 22,
        y: 76,
        cx: 294,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CB_SYSTEMINI,
        class_name: "BUTTON",
        text: "Process SYSTEM.INI &File",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 36,
        y: 94,
        cx: 260,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CB_WININI,
        class_name: "BUTTON",
        text: "Process WIN.INI F&ile",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 36,
        y: 110,
        cx: 260,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CB_SERVICES,
        class_name: "BUTTON",
        text: "Load System S&ervices",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 36,
        y: 126,
        cx: 260,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CB_STARTUP,
        class_name: "BUTTON",
        text: "Load Startup &Items",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 36,
        y: 142,
        cx: 260,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CB_ORIGINAL_BOOTINI,
        class_name: "BUTTON",
        text: "Use &Original BOOT.INI",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 36,
        y: 158,
        cx: 260,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_BTN_SYS_RESTORE,
        class_name: "BUTTON",
        text: "Launch System &Restore",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 12,
        y: 196,
        cx: 100,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_EXPAND_FILE,
        class_name: "BUTTON",
        text: "&Expand File...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 120,
        y: 196,
        cx: 80,
        cy: 16,
    },
];

pub const DLG_PAGE_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_GENERAL,
    title: "General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_VISIBLE | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 326,
    cy: 220,
    controls: CONTROLS_PAGE_GENERAL,
};

pub const CONTROLS_PAGE_BOOTINI: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_LIST_BOOTINI,
        class_name: "LISTBOX",
        text: "BOOT.INI Entries",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LBS_NOTIFY | LBS_NOINTEGRALHEIGHT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 26,
        cx: 316,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_BTN_CHECK_PATHS,
        class_name: "BUTTON",
        text: "&Check All Boot Paths",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 12,
        y: 86,
        cx: 86,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_SET_DEFAULT,
        class_name: "BUTTON",
        text: "&Set as Default",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 104,
        y: 86,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_MOVE_UP,
        class_name: "BUTTON",
        text: "Move &Up",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 176,
        y: 86,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_MOVE_DOWN,
        class_name: "BUTTON",
        text: "Move Do&wn",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 236,
        y: 86,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_GRP_BOOT_OPTIONS,
        class_name: "BUTTON",
        text: "Boot Options",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 12,
        y: 106,
        cx: 222,
        cy: 98,
    },
    RecompControlSpec {
        id: IDC_CB_SAFEBOOT,
        class_name: "BUTTON",
        text: "/&SAFEBOOT",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 20,
        y: 118,
        cx: 76,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_RB_SB_MINIMAL,
        class_name: "BUTTON",
        text: "&MINIMAL",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 104,
        y: 118,
        cx: 60,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_RB_SB_NETWORK,
        class_name: "BUTTON",
        text: "&NETWORK",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 168,
        y: 118,
        cx: 60,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_RB_SB_DSREPAIR,
        class_name: "BUTTON",
        text: "&DSREPAIR",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 104,
        y: 132,
        cx: 60,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_RB_SB_ALTSHELL,
        class_name: "BUTTON",
        text: "MINIMAL(&ALTERNATESHELL)",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 104,
        y: 146,
        cx: 124,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_CB_NOGUIBOOT,
        class_name: "BUTTON",
        text: "/&NOGUIBOOT",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 20,
        y: 134,
        cx: 76,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_CB_BOOTLOG,
        class_name: "BUTTON",
        text: "/&BOOTLOG",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 20,
        y: 150,
        cx: 76,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_CB_BASEVIDEO,
        class_name: "BUTTON",
        text: "/BASE&VIDEO",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 20,
        y: 166,
        cx: 76,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_CB_SOS,
        class_name: "BUTTON",
        text: "/&SOS",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 20,
        y: 182,
        cx: 76,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Timeout:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 242,
        y: 116,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EDIT_TIMEOUT,
        class_name: "EDIT",
        text: "30",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 278,
        y: 114,
        cx: 26,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "sec",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 308,
        y: 116,
        cx: 18,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BTN_BOOT_ADVANCED,
        class_name: "BUTTON",
        text: "&Advanced Options...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 242,
        y: 138,
        cx: 84,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_TXT_BOOT_STATUS,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 208,
        cx: 316,
        cy: 10,
    },
];

pub const DLG_PAGE_BOOTINI: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_BOOTINI,
    title: "BOOT.INI",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_VISIBLE | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 326,
    cy: 220,
    controls: CONTROLS_PAGE_BOOTINI,
};

pub const CONTROLS_PAGE_SERVICES: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_LIST_SERVICES,
        class_name: "SysListView32",
        text: "Services",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 26,
        cx: 316,
        cy: 146,
    },
    RecompControlSpec {
        id: IDC_CB_HIDE_MS_SERVICES,
        class_name: "BUTTON",
        text: "&Hide All Microsoft Services",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 178,
        cx: 150,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_TXT_ESSENTIAL_NOTE,
        class_name: "STATIC",
        text: "Note: Some secure Microsoft services may not be disabled.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 196,
        cx: 200,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_SVC_ENABLE_ALL,
        class_name: "BUTTON",
        text: "&Enable All",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 214,
        y: 178,
        cx: 54,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_BTN_SVC_DISABLE_ALL,
        class_name: "BUTTON",
        text: "&Disable All",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 274,
        y: 178,
        cx: 54,
        cy: 15,
    },
];

pub const DLG_PAGE_SERVICES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_SERVICES,
    title: "Services",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_VISIBLE | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 326,
    cy: 220,
    controls: CONTROLS_PAGE_SERVICES,
};

pub const CONTROLS_PAGE_STARTUP: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_LIST_STARTUP,
        class_name: "SysListView32",
        text: "Startup Items",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 26,
        cx: 316,
        cy: 152,
    },
    RecompControlSpec {
        id: IDC_TXT_STARTUP_SUMMARY,
        class_name: "STATIC",
        text: "6 of 6 startup items enabled",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 186,
        cx: 196,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_BTN_ST_ENABLE_ALL,
        class_name: "BUTTON",
        text: "&Enable All",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 214,
        y: 184,
        cx: 54,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_BTN_ST_DISABLE_ALL,
        class_name: "BUTTON",
        text: "&Disable All",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 274,
        y: 184,
        cx: 54,
        cy: 15,
    },
];

pub const DLG_PAGE_STARTUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_STARTUP,
    title: "Startup",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_VISIBLE | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 326,
    cy: 220,
    controls: CONTROLS_PAGE_STARTUP,
};

pub const CONTROLS_PAGE_TOOLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_LIST_TOOLS,
        class_name: "SysListView32",
        text: "Diagnostic and System Tools",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 26,
        cx: 316,
        cy: 136,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Selected command:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 168,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EDIT_TOOL_CMD,
        class_name: "EDIT",
        text: "C:\\WINDOWS\\System32\\winver.exe",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 180,
        cx: 248,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_TOOL_LAUNCH,
        class_name: "BUTTON",
        text: "&Launch",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 268,
        y: 180,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TXT_TOOL_DESC,
        class_name: "STATIC",
        text: "Display Windows version information.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 199,
        cx: 316,
        cy: 12,
    },
];

pub const DLG_PAGE_TOOLS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_TOOLS,
    title: "Tools",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_VISIBLE | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 326,
    cy: 220,
    controls: CONTROLS_PAGE_TOOLS,
};

pub const CONTROLS_BOOT_ADVANCED: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CB_NUMPROC,
        class_name: "BUTTON",
        text: "/&NUMPROC=",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 66,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EDIT_NUMPROC,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 84,
        y: 10,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CB_MAXMEM,
        class_name: "BUTTON",
        text: "/&MAXMEM=",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 30,
        cx: 66,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EDIT_MAXMEM,
        class_name: "EDIT",
        text: "512",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 84,
        y: 28,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CB_PCILOCK,
        class_name: "BUTTON",
        text: "/&PCILOCK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 48,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CB_DEBUG,
        class_name: "BUTTON",
        text: "/&DEBUG",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 66,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CB_DEBUGPORT,
        class_name: "BUTTON",
        text: "/DEBUG&PORT=",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 24,
        y: 84,
        cx: 72,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EDIT_DEBUGPORT,
        class_name: "EDIT",
        text: "COM1:",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 100,
        y: 82,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CB_BAUDRATE,
        class_name: "BUTTON",
        text: "/&BAUDRATE=",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 24,
        y: 102,
        cx: 72,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EDIT_BAUDRATE,
        class_name: "EDIT",
        text: "115200",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 100,
        y: 100,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 68,
        y: 124,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 124,
        y: 124,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_BOOT_ADVANCED: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_BOOT_ADVANCED,
    title: "BOOT.INI Advanced Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 186,
    cy: 148,
    controls: CONTROLS_BOOT_ADVANCED,
};

pub const CONTROLS_EXPAND_FILE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "File to &restore:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EDIT_EXPAND_FILE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 22,
        cx: 170,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Restore &from:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 42,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EDIT_EXPAND_FROM,
        class_name: "EDIT",
        text: "D:\\I386",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 54,
        cx: 170,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_BROWSE_FROM,
        class_name: "BUTTON",
        text: "&Browse From...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 186,
        y: 54,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Save file in:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 74,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EDIT_EXPAND_TO,
        class_name: "EDIT",
        text: "C:\\WINDOWS\\System32",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 86,
        cx: 170,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_BROWSE_TO,
        class_name: "BUTTON",
        text: "Browse &To...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 186,
        y: 86,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Expand",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 140,
        y: 112,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 198,
        y: 112,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_EXPAND_FILE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EXPAND_FILE,
    title: "Expand One File from Installation Source",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 258,
    cy: 136,
    controls: CONTROLS_EXPAND_FILE,
};

pub const CONTROLS_RESTART_PROMPT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TXT_RESTART_MSG,
        class_name: "STATIC",
        text: "You must restart your computer for some of the changes made by System Configuration to take effect.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 216,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_CB_DONT_SHOW_RESTART,
        class_name: "BUTTON",
        text: "&Don't show this message again",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 46,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_BTN_RESTART,
        class_name: "BUTTON",
        text: "&Restart",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 42,
        y: 66,
        cx: 68,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_BTN_EXIT_NO_RESTART,
        class_name: "BUTTON",
        text: "Exit &without Restart",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 66,
        cx: 96,
        cy: 15,
    },
];

pub const DLG_RESTART_PROMPT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RESTART_PROMPT,
    title: "System Configuration",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 92,
    controls: CONTROLS_RESTART_PROMPT,
};

pub const MSCONFIG_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MSCONFIG_MAIN,
    &DLG_PAGE_GENERAL,
    &DLG_PAGE_BOOTINI,
    &DLG_PAGE_SERVICES,
    &DLG_PAGE_STARTUP,
    &DLG_PAGE_TOOLS,
    &DLG_BOOT_ADVANCED,
    &DLG_EXPAND_FILE,
    &DLG_RESTART_PROMPT,
];

// ============================================================================
// Embedded Win32 RT_MENU Hierarchies & RT_ACCELERATOR Table
// ============================================================================

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_APPLY,
        flags: MF_STRING,
        text: "&Apply\tAlt+A",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_RESTORE_DEFAULTS,
        flags: MF_STRING,
        text: "&Restore Normal Startup",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EXPAND_FILE,
        flags: MF_STRING,
        text: "&Expand File...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EXIT,
        flags: MF_STRING,
        text: "E&xit\tEsc",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_TAB_GENERAL,
        flags: MF_STRING,
        text: "&General\tAlt+1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TAB_BOOTINI,
        flags: MF_STRING,
        text: "&BOOT.INI\tAlt+2",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TAB_SERVICES,
        flags: MF_STRING,
        text: "&Services\tAlt+3",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TAB_STARTUP,
        flags: MF_STRING,
        text: "S&tartup\tAlt+4",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TAB_TOOLS,
        flags: MF_STRING,
        text: "&Tools\tAlt+5",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_REFRESH,
        flags: MF_STRING,
        text: "&Refresh\tF5",
        children: &[],
    },
];

pub const MENU_TOOLS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TOOLS_SYS_RESTORE,
        flags: MF_STRING,
        text: "Launch System &Restore",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_BOOT_ADVANCED,
        flags: MF_STRING,
        text: "BOOT.INI &Advanced Options...",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_TOPICS,
        flags: MF_STRING,
        text: "&Help Topics\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_ABOUT,
        flags: MF_STRING,
        text: "&About System Configuration Utility",
        children: &[],
    },
];

pub const MENU_MSCONFIG_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_VIEW_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Tools",
        children: MENU_TOOLS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const MENU_MSCONFIG_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CTX_TOGGLE_ITEM,
        flags: MF_STRING,
        text: "&Toggle Checked State",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_ENABLE_ALL,
        flags: MF_STRING,
        text: "&Enable All\tCtrl+E",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_DISABLE_ALL,
        flags: MF_STRING,
        text: "&Disable All\tCtrl+D",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_LAUNCH_TOOL,
        flags: MF_STRING,
        text: "&Launch Selected Tool",
        children: &[],
    },
];

pub const MSCONFIG_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDR_MSCONFIG_MAIN_MENU, MENU_MSCONFIG_MAIN),
    (IDR_MSCONFIG_CONTEXT_MENU, MENU_MSCONFIG_CONTEXT),
];

pub const ACCEL_MSCONFIG: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_1,
        cmd: IDM_VIEW_TAB_GENERAL as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_2,
        cmd: IDM_VIEW_TAB_BOOTINI as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_3,
        cmd: IDM_VIEW_TAB_SERVICES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_4,
        cmd: IDM_VIEW_TAB_STARTUP as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_5,
        cmd: IDM_VIEW_TAB_TOOLS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_A,
        cmd: IDM_FILE_APPLY as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_E,
        cmd: IDM_CTX_ENABLE_ALL as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_D,
        cmd: IDM_CTX_DISABLE_ALL as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_VIEW_REFRESH as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDM_FILE_EXIT as u16,
    },
];

// ============================================================================
// Live Domain Model Types
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MsConfigTab {
    General = 0,
    BootIni = 1,
    Services = 2,
    Startup = 3,
    Tools = 4,
}

impl MsConfigTab {
    pub const ALL: [MsConfigTab; 5] = [
        MsConfigTab::General,
        MsConfigTab::BootIni,
        MsConfigTab::Services,
        MsConfigTab::Startup,
        MsConfigTab::Tools,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            MsConfigTab::General => "General",
            MsConfigTab::BootIni => "BOOT.INI",
            MsConfigTab::Services => "Services",
            MsConfigTab::Startup => "Startup",
            MsConfigTab::Tools => "Tools",
        }
    }

    pub const fn from_index(idx: i32) -> Option<Self> {
        match idx {
            0 => Some(MsConfigTab::General),
            1 => Some(MsConfigTab::BootIni),
            2 => Some(MsConfigTab::Services),
            3 => Some(MsConfigTab::Startup),
            4 => Some(MsConfigTab::Tools),
            _ => None,
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            MsConfigTab::General => &DLG_PAGE_GENERAL,
            MsConfigTab::BootIni => &DLG_PAGE_BOOTINI,
            MsConfigTab::Services => &DLG_PAGE_SERVICES,
            MsConfigTab::Startup => &DLG_PAGE_STARTUP,
            MsConfigTab::Tools => &DLG_PAGE_TOOLS,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MsConfigActiveDialog {
    MainSheet,
    BootAdvanced,
    ExpandFile,
    RestartPrompt,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartupMode {
    Normal,
    Diagnostic,
    Selective,
}

impl StartupMode {
    pub const fn label(self) -> &'static str {
        match self {
            StartupMode::Normal => "Normal Startup",
            StartupMode::Diagnostic => "Diagnostic Startup",
            StartupMode::Selective => "Selective Startup",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SafeBootMode {
    Minimal,
    Network,
    DsRepair,
    AlternateShell,
}

impl SafeBootMode {
    pub const fn switch_arg(self) -> &'static str {
        match self {
            SafeBootMode::Minimal => "MINIMAL",
            SafeBootMode::Network => "NETWORK",
            SafeBootMode::DsRepair => "DSREPAIR",
            SafeBootMode::AlternateShell => "MINIMAL(ALTERNATESHELL)",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BootEntry {
    pub arc_path: String,
    pub description: String,
    pub base_switches: String,
    pub path_valid: bool,
}

impl BootEntry {
    pub fn format_line(&self, opts: &BootOptions, adv: &BootAdvancedOptions) -> String {
        let mut line = format!("{}=\"{}\"", self.arc_path, self.description);
        if !self.base_switches.is_empty() {
            line.push(' ');
            line.push_str(&self.base_switches);
        }
        if opts.safeboot {
            line.push_str(" /SAFEBOOT:");
            line.push_str(opts.safeboot_mode.switch_arg());
        }
        if opts.noguiboot {
            line.push_str(" /NOGUIBOOT");
        }
        if opts.bootlog {
            line.push_str(" /BOOTLOG");
        }
        if opts.basevideo {
            line.push_str(" /BASEVIDEO");
        }
        if opts.sos {
            line.push_str(" /SOS");
        }
        if adv.numproc_enabled {
            line.push_str(&format!(" /NUMPROC={}", adv.numproc));
        }
        if adv.maxmem_enabled {
            line.push_str(&format!(" /MAXMEM={}", adv.maxmem_mb));
        }
        if adv.pcilock {
            line.push_str(" /PCILOCK");
        }
        if adv.debug {
            line.push_str(" /DEBUG");
            if adv.debugport_enabled {
                line.push_str(&format!(" /DEBUGPORT={}", adv.debugport));
            }
            if adv.baudrate_enabled {
                line.push_str(&format!(" /BAUDRATE={}", adv.baudrate));
            }
        }
        line
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BootOptions {
    pub safeboot: bool,
    pub safeboot_mode: SafeBootMode,
    pub noguiboot: bool,
    pub bootlog: bool,
    pub basevideo: bool,
    pub sos: bool,
}

impl Default for BootOptions {
    fn default() -> Self {
        Self {
            safeboot: false,
            safeboot_mode: SafeBootMode::Minimal,
            noguiboot: false,
            bootlog: false,
            basevideo: false,
            sos: false,
        }
    }
}

impl BootOptions {
    pub fn any_modified(&self) -> bool {
        self.safeboot || self.noguiboot || self.bootlog || self.basevideo || self.sos
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BootAdvancedOptions {
    pub numproc_enabled: bool,
    pub numproc: u32,
    pub maxmem_enabled: bool,
    pub maxmem_mb: u32,
    pub pcilock: bool,
    pub debug: bool,
    pub debugport_enabled: bool,
    pub debugport: String,
    pub baudrate_enabled: bool,
    pub baudrate: u32,
}

impl Default for BootAdvancedOptions {
    fn default() -> Self {
        Self {
            numproc_enabled: false,
            numproc: 1,
            maxmem_enabled: false,
            maxmem_mb: 512,
            pcilock: false,
            debug: false,
            debugport_enabled: false,
            debugport: "COM1:".to_string(),
            baudrate_enabled: false,
            baudrate: 115200,
        }
    }
}

impl BootAdvancedOptions {
    pub fn any_modified(&self) -> bool {
        self.numproc_enabled || self.maxmem_enabled || self.pcilock || self.debug
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceRunStatus {
    Running,
    Stopped,
}

impl ServiceRunStatus {
    pub const fn label(self) -> &'static str {
        match self {
            ServiceRunStatus::Running => "Running",
            ServiceRunStatus::Stopped => "Stopped",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServiceEntry {
    pub service_name: String,
    pub display_name: String,
    pub manufacturer: String,
    pub status: ServiceRunStatus,
    pub is_microsoft: bool,
    pub essential: bool,
    pub enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartupItem {
    pub name: String,
    pub command: String,
    pub location: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolEntry {
    pub name: String,
    pub description: String,
    pub command: String,
}

// ============================================================================
// MsConfigRecomp State Machine
// ============================================================================

#[derive(Clone, Debug)]
pub struct MsConfigRecomp {
    pub active_dialog: MsConfigActiveDialog,
    pub active_tab: MsConfigTab,
    pub shell_tree: RecompDialogTree,
    pub dialog_tree: RecompDialogTree,
    pub base_units: DialogBaseUnits,

    // Lifecycle & sheet state
    pub dirty: bool,
    pub reboot_required: bool,
    pub restart_requested: bool,
    pub closed: bool,
    pub dont_show_restart: bool,
    pub apply_count: u32,
    pub refresh_count: u32,
    pub help_count: u32,
    pub system_restore_launched: u32,
    pub last_status_message: String,

    // General tab state
    pub startup_mode: StartupMode,
    pub process_system_ini: bool,
    pub process_win_ini: bool,
    pub load_system_services: bool,
    pub load_startup_items: bool,
    pub use_original_boot_ini: bool,

    // BOOT.INI tab state
    pub boot_entries: Vec<BootEntry>,
    pub selected_boot_index: usize,
    pub default_boot_index: usize,
    pub timeout_seconds: u32,
    pub boot_options: BootOptions,
    pub boot_advanced: BootAdvancedOptions,
    pub pending_boot_advanced: BootAdvancedOptions,
    pub boot_paths_checked: u32,

    // Services tab state
    pub services: Vec<ServiceEntry>,
    pub hide_microsoft_services: bool,
    pub selected_service_row: usize,

    // Startup tab state
    pub startup_items: Vec<StartupItem>,
    pub selected_startup_row: usize,

    // Tools tab state
    pub tools: Vec<ToolEntry>,
    pub selected_tool_index: usize,
    pub launched_tools: Vec<String>,

    // Expand File modal state
    pub expand_file_name: String,
    pub expand_from_path: String,
    pub expand_to_path: String,
    pub expanded_files: Vec<(String, String, String)>,
}

impl Default for MsConfigRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl MsConfigRecomp {
    pub fn new() -> Self {
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let shell_tree = RecompDialogTree::from_spec(&DLG_MSCONFIG_MAIN, 0x0003_0000, base_units);
        let dialog_tree = RecompDialogTree::from_spec(&DLG_PAGE_GENERAL, 0x0003_0100, base_units);

        let mut this = Self {
            active_dialog: MsConfigActiveDialog::MainSheet,
            active_tab: MsConfigTab::General,
            shell_tree,
            dialog_tree,
            base_units,
            dirty: false,
            reboot_required: false,
            restart_requested: false,
            closed: false,
            dont_show_restart: false,
            apply_count: 0,
            refresh_count: 0,
            help_count: 0,
            system_restore_launched: 0,
            last_status_message: String::new(),

            startup_mode: StartupMode::Normal,
            process_system_ini: true,
            process_win_ini: true,
            load_system_services: true,
            load_startup_items: true,
            use_original_boot_ini: true,

            boot_entries: default_boot_entries(),
            selected_boot_index: 0,
            default_boot_index: 0,
            timeout_seconds: 30,
            boot_options: BootOptions::default(),
            boot_advanced: BootAdvancedOptions::default(),
            pending_boot_advanced: BootAdvancedOptions::default(),
            boot_paths_checked: 0,

            services: default_services(),
            hide_microsoft_services: false,
            selected_service_row: 0,

            startup_items: default_startup_items(),
            selected_startup_row: 0,

            tools: default_tools(),
            selected_tool_index: 0,
            launched_tools: Vec::new(),

            expand_file_name: String::new(),
            expand_from_path: "D:\\I386".to_string(),
            expand_to_path: "C:\\WINDOWS\\System32".to_string(),
            expanded_files: Vec::new(),
        };
        this.wm_initdialog();
        this
    }

    pub fn wm_initdialog(&mut self) {
        self.sync_controls();
    }

    pub fn select_tab(&mut self, tab: MsConfigTab) {
        self.active_dialog = MsConfigActiveDialog::MainSheet;
        self.active_tab = tab;
        let base_hwnd = 0x0003_0100 + (tab as u32) * 0x100;
        self.dialog_tree = RecompDialogTree::from_spec(tab.dialog_spec(), base_hwnd, self.base_units);
        self.sync_controls();
    }

    pub fn open_dialog(&mut self, dlg: MsConfigActiveDialog) {
        self.active_dialog = dlg;
        match dlg {
            MsConfigActiveDialog::MainSheet => {
                let base_hwnd = 0x0003_0100 + (self.active_tab as u32) * 0x100;
                self.dialog_tree = RecompDialogTree::from_spec(
                    self.active_tab.dialog_spec(),
                    base_hwnd,
                    self.base_units,
                );
            }
            MsConfigActiveDialog::BootAdvanced => {
                self.pending_boot_advanced = self.boot_advanced.clone();
                self.dialog_tree = RecompDialogTree::from_spec(
                    &DLG_BOOT_ADVANCED,
                    0x0003_0600,
                    self.base_units,
                );
            }
            MsConfigActiveDialog::ExpandFile => {
                self.dialog_tree = RecompDialogTree::from_spec(
                    &DLG_EXPAND_FILE,
                    0x0003_0700,
                    self.base_units,
                );
            }
            MsConfigActiveDialog::RestartPrompt => {
                self.dialog_tree = RecompDialogTree::from_spec(
                    &DLG_RESTART_PROMPT,
                    0x0003_0800,
                    self.base_units,
                );
            }
        }
        self.sync_controls();
    }

    /// Indices into `self.services` currently visible given `hide_microsoft_services`.
    pub fn visible_service_indices(&self) -> Vec<usize> {
        self.services
            .iter()
            .enumerate()
            .filter(|(_, s)| !self.hide_microsoft_services || !s.is_microsoft)
            .map(|(idx, _)| idx)
            .collect()
    }

    /// Generates the full `BOOT.INI` text reflecting current entries, timeout, and flags.
    pub fn render_boot_ini_text(&self) -> String {
        let mut out = String::new();
        out.push_str("[boot loader]\r\n");
        out.push_str(&format!("timeout={}\r\n", self.timeout_seconds));
        if let Some(def) = self.boot_entries.get(self.default_boot_index) {
            out.push_str(&format!("default={}\r\n", def.arc_path));
        }
        out.push_str("[operating systems]\r\n");
        for (idx, entry) in self.boot_entries.iter().enumerate() {
            if idx == self.default_boot_index {
                out.push_str(&entry.format_line(&self.boot_options, &self.boot_advanced));
            } else {
                let empty_opts = BootOptions::default();
                let empty_adv = BootAdvancedOptions::default();
                out.push_str(&entry.format_line(&empty_opts, &empty_adv));
            }
            out.push_str("\r\n");
        }
        out
    }

    /// Sets the `BOOT.INI` timeout in seconds (clamped to Win32 msconfig range 3..=999).
    pub fn set_timeout_seconds(&mut self, seconds: u32) {
        let clamped = seconds.clamp(3, 999);
        if self.timeout_seconds != clamped {
            self.timeout_seconds = clamped;
            self.mark_dirty();
        }
        self.sync_controls();
    }

    /// Toggles a service checkbox by its index in `visible_service_indices()`.
    /// Essential Microsoft services cannot be disabled.
    pub fn toggle_visible_service(&mut self, visible_row: usize) -> bool {
        let vis = self.visible_service_indices();
        let Some(&svc_idx) = vis.get(visible_row) else {
            return false;
        };
        self.selected_service_row = visible_row;
        let svc = &mut self.services[svc_idx];
        if svc.essential && svc.enabled {
            self.last_status_message =
                format!("Essential service '{}' cannot be disabled.", svc.display_name);
            self.sync_controls();
            return false;
        }
        svc.enabled = !svc.enabled;
        self.recompute_startup_mode_from_items();
        self.mark_dirty();
        self.sync_controls();
        true
    }

    /// Toggles a startup item checkbox by index.
    pub fn toggle_startup_item(&mut self, row: usize) -> bool {
        let Some(item) = self.startup_items.get_mut(row) else {
            return false;
        };
        self.selected_startup_row = row;
        item.enabled = !item.enabled;
        self.recompute_startup_mode_from_items();
        self.mark_dirty();
        self.sync_controls();
        true
    }

    /// Launches the currently selected tool from the Tools tab.
    pub fn launch_selected_tool(&mut self) -> Option<String> {
        let tool = self.tools.get(self.selected_tool_index)?;
        let cmd = tool.command.clone();
        self.launched_tools.push(cmd.clone());
        self.last_status_message = format!("Launched {}", cmd);
        self.sync_controls();
        Some(cmd)
    }

    /// Applies pending configuration changes and updates `reboot_required`.
    pub fn apply_changes(&mut self) {
        if !self.dirty {
            return;
        }
        self.dirty = false;
        self.reboot_required = true;
        self.apply_count += 1;
        self.last_status_message = "System Configuration changes applied.".to_string();
        self.sync_controls();
    }

    /// Main Win32 window procedure (`WM_INITDIALOG`, `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, `WM_CLOSE`).
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.wm_initdialog();
                WndProcResult::Handled
            }
            WM_COMMAND => self.wm_command(wparam, lparam),
            WM_NOTIFY => {
                let control_id = wparam as u32;
                let raw = lparam as u64;
                let notify_code = (raw & 0xFFFF_FFFF) as u32 as i32;
                let item_index = ((raw >> 32) & 0xFFFF_FFFF) as u32 as i32;
                self.wm_notify(control_id, notify_code, item_index)
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i16 as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.wm_size(width, height)
            }
            WM_LBUTTONDOWN => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondown(x, y)
            }
            WM_CLOSE => self.wm_close(),
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        for accel in ACCEL_MSCONFIG {
            if accel.virt == virt && accel.key == key {
                return self.wm_command(accel.cmd as usize, 0);
            }
        }
        WndProcResult::Unhandled
    }

    pub fn wm_command(&mut self, wparam: usize, _lparam: isize) -> WndProcResult {
        let control_id = (wparam & 0xFFFF) as u32;

        // Handle modal dialogs first
        match self.active_dialog {
            MsConfigActiveDialog::BootAdvanced => {
                return self.handle_boot_advanced_command(control_id);
            }
            MsConfigActiveDialog::ExpandFile => {
                return self.handle_expand_file_command(control_id);
            }
            MsConfigActiveDialog::RestartPrompt => {
                return self.handle_restart_prompt_command(control_id);
            }
            MsConfigActiveDialog::MainSheet => {}
        }

        match control_id {
            // PropertySheet OK / Cancel / Apply / Help
            IDOK => {
                if self.dirty {
                    self.apply_changes();
                }
                if self.reboot_required && !self.dont_show_restart {
                    self.open_dialog(MsConfigActiveDialog::RestartPrompt);
                    WndProcResult::Handled
                } else {
                    self.closed = true;
                    WndProcResult::Closed
                }
            }
            IDCANCEL | IDM_FILE_EXIT => {
                self.closed = true;
                WndProcResult::Closed
            }
            IDC_BTN_APPLY | IDM_FILE_APPLY => {
                self.apply_changes();
                WndProcResult::Handled
            }
            IDHELP | IDM_HELP_TOPICS => {
                self.help_count += 1;
                self.last_status_message = "Opened System Configuration Utility Help.".to_string();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDM_HELP_ABOUT => {
                self.last_status_message =
                    "System Configuration Utility (msconfig.exe)".to_string();
                self.sync_controls();
                WndProcResult::Handled
            }

            // Menu / Accelerator tab switching
            IDM_VIEW_TAB_GENERAL => {
                self.select_tab(MsConfigTab::General);
                WndProcResult::Handled
            }
            IDM_VIEW_TAB_BOOTINI => {
                self.select_tab(MsConfigTab::BootIni);
                WndProcResult::Handled
            }
            IDM_VIEW_TAB_SERVICES => {
                self.select_tab(MsConfigTab::Services);
                WndProcResult::Handled
            }
            IDM_VIEW_TAB_STARTUP => {
                self.select_tab(MsConfigTab::Startup);
                WndProcResult::Handled
            }
            IDM_VIEW_TAB_TOOLS => {
                self.select_tab(MsConfigTab::Tools);
                WndProcResult::Handled
            }
            IDM_VIEW_REFRESH => {
                self.refresh_count += 1;
                self.sync_controls();
                WndProcResult::Handled
            }

            // General tab commands
            IDC_RB_NORMAL | IDM_FILE_RESTORE_DEFAULTS => {
                self.set_startup_mode(StartupMode::Normal);
                WndProcResult::Handled
            }
            IDC_RB_DIAGNOSTIC => {
                self.set_startup_mode(StartupMode::Diagnostic);
                WndProcResult::Handled
            }
            IDC_RB_SELECTIVE => {
                self.set_startup_mode(StartupMode::Selective);
                WndProcResult::Handled
            }
            IDC_CB_SYSTEMINI => {
                if self.startup_mode == StartupMode::Selective {
                    self.process_system_ini = !self.process_system_ini;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_CB_WININI => {
                if self.startup_mode == StartupMode::Selective {
                    self.process_win_ini = !self.process_win_ini;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_CB_SERVICES => {
                if self.startup_mode == StartupMode::Selective {
                    self.load_system_services = !self.load_system_services;
                    for svc in &mut self.services {
                        if !svc.essential {
                            svc.enabled = self.load_system_services;
                        }
                    }
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_CB_STARTUP => {
                if self.startup_mode == StartupMode::Selective {
                    self.load_startup_items = !self.load_startup_items;
                    for item in &mut self.startup_items {
                        item.enabled = self.load_startup_items;
                    }
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_CB_ORIGINAL_BOOTINI => {
                if self.startup_mode == StartupMode::Selective {
                    self.use_original_boot_ini = !self.use_original_boot_ini;
                    if self.use_original_boot_ini {
                        self.boot_options = BootOptions::default();
                        self.boot_advanced = BootAdvancedOptions::default();
                    }
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_BTN_SYS_RESTORE | IDM_TOOLS_SYS_RESTORE => {
                self.system_restore_launched += 1;
                self.launched_tools
                    .push("C:\\WINDOWS\\System32\\restore\\rstrui.exe".to_string());
                self.last_status_message = "Launched System Restore (rstrui.exe).".to_string();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_BTN_EXPAND_FILE | IDM_FILE_EXPAND_FILE => {
                self.open_dialog(MsConfigActiveDialog::ExpandFile);
                WndProcResult::Handled
            }

            // BOOT.INI tab commands
            IDC_BTN_CHECK_PATHS => {
                self.boot_paths_checked += 1;
                let invalid = self.boot_entries.iter().filter(|e| !e.path_valid).count();
                self.last_status_message = if invalid == 0 {
                    "It appears that all BOOT.INI lines for Microsoft operating systems are OK."
                        .to_string()
                } else {
                    format!("Found {} invalid BOOT.INI path(s).", invalid)
                };
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_BTN_SET_DEFAULT => {
                if self.selected_boot_index < self.boot_entries.len()
                    && self.default_boot_index != self.selected_boot_index
                {
                    self.default_boot_index = self.selected_boot_index;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_BTN_MOVE_UP => {
                if self.selected_boot_index > 0
                    && self.selected_boot_index < self.boot_entries.len()
                {
                    let idx = self.selected_boot_index;
                    self.boot_entries.swap(idx - 1, idx);
                    if self.default_boot_index == idx {
                        self.default_boot_index = idx - 1;
                    } else if self.default_boot_index == idx - 1 {
                        self.default_boot_index = idx;
                    }
                    self.selected_boot_index = idx - 1;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_BTN_MOVE_DOWN => {
                if self.selected_boot_index + 1 < self.boot_entries.len() {
                    let idx = self.selected_boot_index;
                    self.boot_entries.swap(idx, idx + 1);
                    if self.default_boot_index == idx {
                        self.default_boot_index = idx + 1;
                    } else if self.default_boot_index == idx + 1 {
                        self.default_boot_index = idx;
                    }
                    self.selected_boot_index = idx + 1;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_CB_SAFEBOOT => {
                self.boot_options.safeboot = !self.boot_options.safeboot;
                self.sync_boot_ini_modified_flag();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_RB_SB_MINIMAL => {
                if self.boot_options.safeboot {
                    self.boot_options.safeboot_mode = SafeBootMode::Minimal;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_RB_SB_NETWORK => {
                if self.boot_options.safeboot {
                    self.boot_options.safeboot_mode = SafeBootMode::Network;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_RB_SB_DSREPAIR => {
                if self.boot_options.safeboot {
                    self.boot_options.safeboot_mode = SafeBootMode::DsRepair;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_RB_SB_ALTSHELL => {
                if self.boot_options.safeboot {
                    self.boot_options.safeboot_mode = SafeBootMode::AlternateShell;
                    self.mark_dirty();
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_CB_NOGUIBOOT => {
                self.boot_options.noguiboot = !self.boot_options.noguiboot;
                self.sync_boot_ini_modified_flag();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_CB_BOOTLOG => {
                self.boot_options.bootlog = !self.boot_options.bootlog;
                self.sync_boot_ini_modified_flag();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_CB_BASEVIDEO => {
                self.boot_options.basevideo = !self.boot_options.basevideo;
                self.sync_boot_ini_modified_flag();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_CB_SOS => {
                self.boot_options.sos = !self.boot_options.sos;
                self.sync_boot_ini_modified_flag();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_BTN_BOOT_ADVANCED | IDM_TOOLS_BOOT_ADVANCED => {
                self.open_dialog(MsConfigActiveDialog::BootAdvanced);
                WndProcResult::Handled
            }

            // Services tab commands
            IDC_CB_HIDE_MS_SERVICES => {
                self.hide_microsoft_services = !self.hide_microsoft_services;
                let vis_len = self.visible_service_indices().len();
                if vis_len == 0 {
                    self.selected_service_row = 0;
                } else if self.selected_service_row >= vis_len {
                    self.selected_service_row = vis_len - 1;
                }
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_BTN_SVC_ENABLE_ALL => {
                let vis = self.visible_service_indices();
                for idx in vis {
                    self.services[idx].enabled = true;
                }
                self.recompute_startup_mode_from_items();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_BTN_SVC_DISABLE_ALL => {
                let vis = self.visible_service_indices();
                for idx in vis {
                    if !self.services[idx].essential {
                        self.services[idx].enabled = false;
                    }
                }
                self.recompute_startup_mode_from_items();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }

            // Startup tab commands
            IDC_BTN_ST_ENABLE_ALL => {
                for item in &mut self.startup_items {
                    item.enabled = true;
                }
                self.recompute_startup_mode_from_items();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_BTN_ST_DISABLE_ALL => {
                for item in &mut self.startup_items {
                    item.enabled = false;
                }
                self.recompute_startup_mode_from_items();
                self.mark_dirty();
                self.sync_controls();
                WndProcResult::Handled
            }

            // Tools tab commands
            IDC_BTN_TOOL_LAUNCH | IDM_CTX_LAUNCH_TOOL => {
                self.launch_selected_tool();
                WndProcResult::Handled
            }

            // Context menu & accelerator batch actions
            IDM_CTX_TOGGLE_ITEM => match self.active_tab {
                MsConfigTab::Services => {
                    self.toggle_visible_service(self.selected_service_row);
                    WndProcResult::Handled
                }
                MsConfigTab::Startup => {
                    self.toggle_startup_item(self.selected_startup_row);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            IDM_CTX_ENABLE_ALL => match self.active_tab {
                MsConfigTab::Services => self.wm_command(IDC_BTN_SVC_ENABLE_ALL as usize, 0),
                MsConfigTab::Startup => self.wm_command(IDC_BTN_ST_ENABLE_ALL as usize, 0),
                _ => WndProcResult::Unhandled,
            },
            IDM_CTX_DISABLE_ALL => match self.active_tab {
                MsConfigTab::Services => self.wm_command(IDC_BTN_SVC_DISABLE_ALL as usize, 0),
                MsConfigTab::Startup => self.wm_command(IDC_BTN_ST_DISABLE_ALL as usize, 0),
                _ => WndProcResult::Unhandled,
            },

            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, notify_code: i32, item_index: i32) -> WndProcResult {
        match (control_id, notify_code) {
            (IDC_MSCONFIG_TAB, TCN_SELCHANGE) => {
                if let Some(tab) = MsConfigTab::from_index(item_index) {
                    self.select_tab(tab);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_LIST_BOOTINI, LVN_ITEMCHANGED) | (IDC_LIST_BOOTINI, NM_CLICK) => {
                if item_index >= 0 && (item_index as usize) < self.boot_entries.len() {
                    self.selected_boot_index = item_index as usize;
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_LIST_SERVICES, LVN_ITEMCHANGED) => {
                let vis_len = self.visible_service_indices().len();
                if item_index >= 0 && (item_index as usize) < vis_len {
                    self.selected_service_row = item_index as usize;
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_LIST_SERVICES, NM_CLICK) | (IDC_LIST_SERVICES, NM_DBLCLK) => {
                if item_index >= 0 {
                    self.toggle_visible_service(item_index as usize);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_LIST_STARTUP, LVN_ITEMCHANGED) => {
                if item_index >= 0 && (item_index as usize) < self.startup_items.len() {
                    self.selected_startup_row = item_index as usize;
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_LIST_STARTUP, NM_CLICK) | (IDC_LIST_STARTUP, NM_DBLCLK) => {
                if item_index >= 0 {
                    self.toggle_startup_item(item_index as usize);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_LIST_TOOLS, LVN_ITEMCHANGED) | (IDC_LIST_TOOLS, NM_CLICK) => {
                if item_index >= 0 && (item_index as usize) < self.tools.len() {
                    self.selected_tool_index = item_index as usize;
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_LIST_TOOLS, NM_DBLCLK) => {
                if item_index >= 0 && (item_index as usize) < self.tools.len() {
                    self.selected_tool_index = item_index as usize;
                    self.launch_selected_tool();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (_, PSN_APPLY) => {
                self.apply_changes();
                WndProcResult::Handled
            }
            (_, PSN_RESET) => {
                self.closed = true;
                WndProcResult::Closed
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> WndProcResult {
        if width <= 0 || height <= 0 {
            return WndProcResult::Unhandled;
        }
        self.shell_tree.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        let btn_y = (height - 32).max(16);
        let tab_w = (width - 20).max(120);
        let tab_h = (btn_y - 16).max(80);
        for child in &mut self.shell_tree.children {
            match child.control_id {
                IDC_MSCONFIG_TAB => {
                    child.rect = PxRect {
                        x: 10,
                        y: 10,
                        w: tab_w,
                        h: tab_h,
                    };
                }
                IDC_MSCONFIG_STATUS => {
                    child.rect = PxRect {
                        x: 10,
                        y: btn_y + 4,
                        w: (width - 330).max(80),
                        h: 16,
                    };
                }
                IDOK => {
                    child.rect.x = (width - 308).max(10);
                    child.rect.y = btn_y;
                }
                IDCANCEL => {
                    child.rect.x = (width - 232).max(10);
                    child.rect.y = btn_y;
                }
                IDC_BTN_APPLY => {
                    child.rect.x = (width - 156).max(10);
                    child.rect.y = btn_y;
                }
                IDHELP => {
                    child.rect.x = (width - 80).max(10);
                    child.rect.y = btn_y;
                }
                _ => {}
            }
        }
        self.dialog_tree.client_size = PxRect {
            x: 0,
            y: 0,
            w: tab_w,
            h: tab_h,
        };
        WndProcResult::Handled
    }

    pub fn wm_close(&mut self) -> WndProcResult {
        self.closed = true;
        WndProcResult::Closed
    }

    fn handle_boot_advanced_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_CB_NUMPROC => {
                self.pending_boot_advanced.numproc_enabled =
                    !self.pending_boot_advanced.numproc_enabled;
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_CB_MAXMEM => {
                self.pending_boot_advanced.maxmem_enabled =
                    !self.pending_boot_advanced.maxmem_enabled;
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_CB_PCILOCK => {
                self.pending_boot_advanced.pcilock = !self.pending_boot_advanced.pcilock;
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_CB_DEBUG => {
                self.pending_boot_advanced.debug = !self.pending_boot_advanced.debug;
                if !self.pending_boot_advanced.debug {
                    self.pending_boot_advanced.debugport_enabled = false;
                    self.pending_boot_advanced.baudrate_enabled = false;
                }
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_CB_DEBUGPORT => {
                if self.pending_boot_advanced.debug {
                    self.pending_boot_advanced.debugport_enabled =
                        !self.pending_boot_advanced.debugport_enabled;
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDC_CB_BAUDRATE => {
                if self.pending_boot_advanced.debug {
                    self.pending_boot_advanced.baudrate_enabled =
                        !self.pending_boot_advanced.baudrate_enabled;
                    self.sync_controls();
                }
                WndProcResult::Handled
            }
            IDOK => {
                if self.boot_advanced != self.pending_boot_advanced {
                    self.boot_advanced = self.pending_boot_advanced.clone();
                    self.sync_boot_ini_modified_flag();
                    self.mark_dirty();
                }
                self.open_dialog(MsConfigActiveDialog::MainSheet);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.open_dialog(MsConfigActiveDialog::MainSheet);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_expand_file_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_BTN_BROWSE_FROM => {
                self.expand_from_path = "D:\\I386".to_string();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_BTN_BROWSE_TO => {
                self.expand_to_path = "C:\\WINDOWS\\System32".to_string();
                self.sync_controls();
                WndProcResult::Handled
            }
            IDOK => {
                if !self.expand_file_name.trim().is_empty() {
                    self.expanded_files.push((
                        self.expand_file_name.clone(),
                        self.expand_from_path.clone(),
                        self.expand_to_path.clone(),
                    ));
                    self.last_status_message = format!(
                        "Expanded {} to {}",
                        self.expand_file_name, self.expand_to_path
                    );
                }
                self.open_dialog(MsConfigActiveDialog::MainSheet);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.open_dialog(MsConfigActiveDialog::MainSheet);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_restart_prompt_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_CB_DONT_SHOW_RESTART => {
                self.dont_show_restart = !self.dont_show_restart;
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_BTN_RESTART | IDOK => {
                self.restart_requested = true;
                self.closed = true;
                WndProcResult::Closed
            }
            IDC_BTN_EXIT_NO_RESTART | IDCANCEL => {
                self.restart_requested = false;
                self.closed = true;
                WndProcResult::Closed
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn set_startup_mode(&mut self, mode: StartupMode) {
        self.startup_mode = mode;
        match mode {
            StartupMode::Normal => {
                self.process_system_ini = true;
                self.process_win_ini = true;
                self.load_system_services = true;
                self.load_startup_items = true;
                self.use_original_boot_ini = true;
                self.boot_options = BootOptions::default();
                self.boot_advanced = BootAdvancedOptions::default();
                for svc in &mut self.services {
                    svc.enabled = true;
                }
                for item in &mut self.startup_items {
                    item.enabled = true;
                }
            }
            StartupMode::Diagnostic => {
                self.process_system_ini = false;
                self.process_win_ini = false;
                self.load_system_services = false;
                self.load_startup_items = false;
                self.use_original_boot_ini = true;
                for svc in &mut self.services {
                    svc.enabled = svc.essential;
                }
                for item in &mut self.startup_items {
                    item.enabled = false;
                }
            }
            StartupMode::Selective => {}
        }
        self.mark_dirty();
        self.sync_controls();
    }

    fn recompute_startup_mode_from_items(&mut self) {
        let all_svcs_enabled = self.services.iter().all(|s| s.enabled);
        let all_startup_enabled = self.startup_items.iter().all(|i| i.enabled);
        let boot_clean = !self.boot_options.any_modified() && !self.boot_advanced.any_modified();

        self.load_system_services = self.services.iter().any(|s| !s.essential && s.enabled);
        self.load_startup_items = self.startup_items.iter().any(|i| i.enabled);

        if all_svcs_enabled
            && all_startup_enabled
            && boot_clean
            && self.process_system_ini
            && self.process_win_ini
        {
            self.startup_mode = StartupMode::Normal;
        } else {
            self.startup_mode = StartupMode::Selective;
        }
    }

    fn sync_boot_ini_modified_flag(&mut self) {
        let modified = self.boot_options.any_modified() || self.boot_advanced.any_modified();
        self.use_original_boot_ini = !modified;
        if modified && self.startup_mode == StartupMode::Normal {
            self.startup_mode = StartupMode::Selective;
        }
    }

    fn mark_dirty(&mut self) {
        self.dirty = true;
    }

    /// Synchronizes live state into both `shell_tree` and `dialog_tree` HWND items.
    pub fn sync_controls(&mut self) {
        self.shell_tree
            .set_dlg_item_text(IDC_MSCONFIG_STATUS, self.startup_mode.label());
        for child in &mut self.shell_tree.children {
            if child.control_id == IDC_BTN_APPLY {
                child.enabled = self.dirty;
            }
        }

        match self.active_dialog {
            MsConfigActiveDialog::MainSheet => match self.active_tab {
                MsConfigTab::General => {
                    let selective = self.startup_mode == StartupMode::Selective;
                    for child in &mut self.dialog_tree.children {
                        match child.control_id {
                            IDC_RB_NORMAL => {
                                child.checked = self.startup_mode == StartupMode::Normal;
                            }
                            IDC_RB_DIAGNOSTIC => {
                                child.checked = self.startup_mode == StartupMode::Diagnostic;
                            }
                            IDC_RB_SELECTIVE => {
                                child.checked = selective;
                            }
                            IDC_CB_SYSTEMINI => {
                                child.enabled = selective;
                                child.checked = self.process_system_ini;
                            }
                            IDC_CB_WININI => {
                                child.enabled = selective;
                                child.checked = self.process_win_ini;
                            }
                            IDC_CB_SERVICES => {
                                child.enabled = selective;
                                child.checked = self.load_system_services;
                            }
                            IDC_CB_STARTUP => {
                                child.enabled = selective;
                                child.checked = self.load_startup_items;
                            }
                            IDC_CB_ORIGINAL_BOOTINI => {
                                child.enabled = selective;
                                child.checked = self.use_original_boot_ini;
                                child.text = if self.use_original_boot_ini {
                                    "Use &Original BOOT.INI".to_string()
                                } else {
                                    "Use Modified BOOT.INI".to_string()
                                };
                            }
                            _ => {}
                        }
                    }
                }
                MsConfigTab::BootIni => {
                    let sb = self.boot_options.safeboot;
                    let can_up = self.selected_boot_index > 0;
                    let can_down = self.selected_boot_index + 1 < self.boot_entries.len();
                    let can_default = self.selected_boot_index != self.default_boot_index;
                    let timeout_str = self.timeout_seconds.to_string();
                    let status = self.last_status_message.clone();
                    for child in &mut self.dialog_tree.children {
                        match child.control_id {
                            IDC_BTN_SET_DEFAULT => child.enabled = can_default,
                            IDC_BTN_MOVE_UP => child.enabled = can_up,
                            IDC_BTN_MOVE_DOWN => child.enabled = can_down,
                            IDC_CB_SAFEBOOT => child.checked = sb,
                            IDC_RB_SB_MINIMAL => {
                                child.enabled = sb;
                                child.checked =
                                    self.boot_options.safeboot_mode == SafeBootMode::Minimal;
                            }
                            IDC_RB_SB_NETWORK => {
                                child.enabled = sb;
                                child.checked =
                                    self.boot_options.safeboot_mode == SafeBootMode::Network;
                            }
                            IDC_RB_SB_DSREPAIR => {
                                child.enabled = sb;
                                child.checked =
                                    self.boot_options.safeboot_mode == SafeBootMode::DsRepair;
                            }
                            IDC_RB_SB_ALTSHELL => {
                                child.enabled = sb;
                                child.checked =
                                    self.boot_options.safeboot_mode == SafeBootMode::AlternateShell;
                            }
                            IDC_CB_NOGUIBOOT => child.checked = self.boot_options.noguiboot,
                            IDC_CB_BOOTLOG => child.checked = self.boot_options.bootlog,
                            IDC_CB_BASEVIDEO => child.checked = self.boot_options.basevideo,
                            IDC_CB_SOS => child.checked = self.boot_options.sos,
                            IDC_EDIT_TIMEOUT => child.text = timeout_str.clone(),
                            IDC_TXT_BOOT_STATUS => child.text = status.clone(),
                            _ => {}
                        }
                    }
                }
                MsConfigTab::Services => {
                    for child in &mut self.dialog_tree.children {
                        if child.control_id == IDC_CB_HIDE_MS_SERVICES {
                            child.checked = self.hide_microsoft_services;
                        }
                    }
                }
                MsConfigTab::Startup => {
                    let enabled_count = self.startup_items.iter().filter(|i| i.enabled).count();
                    let summary = format!(
                        "{} of {} startup items enabled",
                        enabled_count,
                        self.startup_items.len()
                    );
                    self.dialog_tree
                        .set_dlg_item_text(IDC_TXT_STARTUP_SUMMARY, summary);
                }
                MsConfigTab::Tools => {
                    if let Some(tool) = self.tools.get(self.selected_tool_index) {
                        self.dialog_tree
                            .set_dlg_item_text(IDC_EDIT_TOOL_CMD, tool.command.clone());
                        self.dialog_tree
                            .set_dlg_item_text(IDC_TXT_TOOL_DESC, tool.description.clone());
                    }
                }
            },
            MsConfigActiveDialog::BootAdvanced => {
                let adv = &self.pending_boot_advanced;
                for child in &mut self.dialog_tree.children {
                    match child.control_id {
                        IDC_CB_NUMPROC => child.checked = adv.numproc_enabled,
                        IDC_EDIT_NUMPROC => {
                            child.enabled = adv.numproc_enabled;
                            child.text = adv.numproc.to_string();
                        }
                        IDC_CB_MAXMEM => child.checked = adv.maxmem_enabled,
                        IDC_EDIT_MAXMEM => {
                            child.enabled = adv.maxmem_enabled;
                            child.text = adv.maxmem_mb.to_string();
                        }
                        IDC_CB_PCILOCK => child.checked = adv.pcilock,
                        IDC_CB_DEBUG => child.checked = adv.debug,
                        IDC_CB_DEBUGPORT => {
                            child.enabled = adv.debug;
                            child.checked = adv.debugport_enabled;
                        }
                        IDC_EDIT_DEBUGPORT => {
                            child.enabled = adv.debug && adv.debugport_enabled;
                            child.text = adv.debugport.clone();
                        }
                        IDC_CB_BAUDRATE => {
                            child.enabled = adv.debug;
                            child.checked = adv.baudrate_enabled;
                        }
                        IDC_EDIT_BAUDRATE => {
                            child.enabled = adv.debug && adv.baudrate_enabled;
                            child.text = adv.baudrate.to_string();
                        }
                        _ => {}
                    }
                }
            }
            MsConfigActiveDialog::ExpandFile => {
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_EXPAND_FILE, self.expand_file_name.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_EXPAND_FROM, self.expand_from_path.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_EXPAND_TO, self.expand_to_path.clone());
            }
            MsConfigActiveDialog::RestartPrompt => {
                for child in &mut self.dialog_tree.children {
                    if child.control_id == IDC_CB_DONT_SHOW_RESTART {
                        child.checked = self.dont_show_restart;
                    }
                }
            }
        }
    }

    /// Renders the active System Configuration dialog and custom ListView/Tab controls to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }

        if self.active_dialog != MsConfigActiveDialog::MainSheet {
            let mut buf = self.dialog_tree.render_rgba32(width, height, XP_DIALOG_BG_RGBA);
            self.render_checkbox_glyphs(&mut buf, w, h, &self.dialog_tree);
            return buf;
        }

        let mut buf = self.shell_tree.render_rgba32(width, height, XP_DIALOG_BG_RGBA);

        // Draw PropertySheet tab strip and white tab face
        if let Some(tab_ctrl) = self
            .shell_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MSCONFIG_TAB)
        {
            let tr = tab_ctrl.rect;
            let tab_h = 22;
            let body_rect = PxRect {
                x: tr.x,
                y: tr.y + tab_h,
                w: tr.w,
                h: (tr.h - tab_h).max(1),
            };
            fill_rect(&mut buf, w, h, body_rect, XP_TAB_FACE_RGBA);
            draw_border(&mut buf, w, h, body_rect, XP_BORDER_RGBA);

            let mut tx = tr.x + 2;
            for tab in MsConfigTab::ALL {
                let title = tab.title();
                let tw = (title.len() as i32 * 7 + 16).max(52);
                let active = tab == self.active_tab;
                let pill = PxRect {
                    x: tx,
                    y: if active { tr.y } else { tr.y + 2 },
                    w: tw,
                    h: if active { tab_h + 1 } else { tab_h - 2 },
                };
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    pill,
                    if active {
                        XP_TAB_FACE_RGBA
                    } else {
                        XP_TAB_INACTIVE_RGBA
                    },
                );
                draw_border(&mut buf, w, h, pill, XP_BORDER_RGBA);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    pill.x + 8,
                    pill.y + 5,
                    title,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    pill.x + pill.w - 4,
                );
                tx += tw + 2;
            }
        }

        // Overlay active tab page controls onto the PropertySheet canvas
        let page_buf = self
            .dialog_tree
            .render_rgba32(width, height, [0x00, 0x00, 0x00, 0x00]);
        for (dst, src) in buf.chunks_exact_mut(4).zip(page_buf.chunks_exact(4)) {
            if src[3] != 0 {
                dst.copy_from_slice(src);
            }
        }

        self.render_checkbox_glyphs(&mut buf, w, h, &self.dialog_tree);
        self.render_active_tab_lists(&mut buf, w, h);
        buf
    }

    fn render_checkbox_glyphs(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        tree: &RecompDialogTree,
    ) {
        for c in &tree.children {
            if !c.visible || c.class_name != "BUTTON" {
                continue;
            }
            let btn_type = c.style & 0x0F;
            if btn_type == BS_AUTOCHECKBOX || btn_type == BS_AUTORADIOBUTTON {
                let bg = if self.active_dialog == MsConfigActiveDialog::MainSheet {
                    XP_TAB_FACE_RGBA
                } else {
                    XP_DIALOG_BG_RGBA
                };
                fill_rect(buf, w, h, c.rect, bg);
                let box_rect = PxRect {
                    x: c.rect.x + 2,
                    y: c.rect.y + 2,
                    w: 11,
                    h: 11,
                };
                fill_rect(buf, w, h, box_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
                draw_border(buf, w, h, box_rect, XP_BORDER_RGBA);
                if c.checked {
                    let inner = PxRect {
                        x: box_rect.x + 3,
                        y: box_rect.y + 3,
                        w: 5,
                        h: 5,
                    };
                    fill_rect(buf, w, h, inner, [0x1C, 0x51, 0x80, 0xFF]);
                }
                let clean = c.text.replace('&', "");
                let fg = if c.enabled {
                    [0x00, 0x00, 0x00, 0xFF]
                } else {
                    [0x80, 0x80, 0x80, 0xFF]
                };
                draw_text_rgba32(
                    buf,
                    w,
                    c.rect.x + 17,
                    c.rect.y + 2,
                    &clean,
                    fg,
                    TextStyle::regular(11.0),
                    c.rect.x + c.rect.w,
                );
            }
        }
    }

    /// Handles left mouse clicks on PropertySheet tabs, OK/Cancel/Apply, checkboxes, radios, and lists.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> WndProcResult {
        if self.active_dialog == MsConfigActiveDialog::MainSheet {
            if let Some(tab_ctrl) = self
                .shell_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_MSCONFIG_TAB && c.visible)
            {
                let tr = tab_ctrl.rect;
                let tab_h = 22;
                let mut tx = tr.x + 2;
                for tab in MsConfigTab::ALL {
                    let tw = (tab.title().len() as i32 * 7 + 16).max(52);
                    let pill = PxRect {
                        x: tx,
                        y: tr.y,
                        w: tw,
                        h: tab_h,
                    };
                    if pill.contains(x, y) {
                        self.select_tab(tab);
                        return WndProcResult::Handled;
                    }
                    tx += tw + 2;
                }
            }

            let shell_btn = self
                .shell_tree
                .children
                .iter()
                .rev()
                .find(|c| {
                    c.visible
                        && c.enabled
                        && c.control_id != IDC_MSCONFIG_TAB
                        && c.rect.contains(x, y)
                })
                .map(|c| c.control_id);
            if let Some(cid) = shell_btn {
                return self.wm_command(cid as usize, 0);
            }
        }

        let hit = self
            .dialog_tree
            .children
            .iter()
            .rev()
            .find(|c| {
                if !c.visible || !c.enabled {
                    return false;
                }
                if c.class_name == "BUTTON" && (c.style & 0x0F) == BS_GROUPBOX {
                    return false;
                }
                if c.class_name == "STATIC" {
                    return false;
                }
                c.rect.contains(x, y)
            })
            .map(|c| (c.control_id, c.rect));

        let Some((cid, rect)) = hit else {
            return WndProcResult::Unhandled;
        };

        match cid {
            IDC_LIST_BOOTINI => {
                let row = ((y - (rect.y + 2)).max(0) / 16) as i32;
                self.wm_notify(IDC_LIST_BOOTINI, LVN_ITEMCHANGED, row)
            }
            IDC_LIST_SERVICES => {
                let row = ((y - (rect.y + 20)).max(0) / 16) as usize;
                let visible_indices = self.visible_service_indices();
                if let Some(&svc_idx) = visible_indices.get(row) {
                    self.selected_service_row = row;
                    if x <= rect.x + 24 {
                        self.services[svc_idx].enabled = !self.services[svc_idx].enabled;
                        self.dirty = true;
                    }
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Handled
            }
            IDC_LIST_STARTUP => {
                let row = ((y - (rect.y + 20)).max(0) / 16) as usize;
                if row < self.startup_items.len() {
                    self.selected_startup_row = row;
                    if x <= rect.x + 24 {
                        self.startup_items[row].enabled = !self.startup_items[row].enabled;
                        self.dirty = true;
                    }
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Handled
            }
            IDC_LIST_TOOLS => {
                let row = ((y - (rect.y + 20)).max(0) / 16) as i32;
                self.wm_notify(IDC_LIST_TOOLS, LVN_ITEMCHANGED, row)
            }
            _ => self.wm_command(cid as usize, 0),
        }
    }

    fn render_active_tab_lists(&self, buf: &mut [u8], w: usize, h: usize) {
        match self.active_tab {
            MsConfigTab::BootIni => {
                if let Some(c) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_LIST_BOOTINI)
                {
                    let r = c.rect;
                    let row_h = 16;
                    for (idx, entry) in self.boot_entries.iter().enumerate() {
                        let ry = r.y + 2 + (idx as i32) * row_h;
                        if ry + row_h > r.y + r.h {
                            break;
                        }
                        let selected = idx == self.selected_boot_index;
                        if selected {
                            fill_rect(
                                buf,
                                w,
                                h,
                                PxRect {
                                    x: r.x + 2,
                                    y: ry,
                                    w: (r.w - 4).max(1),
                                    h: row_h,
                                },
                                XP_HIGHLIGHT_RGBA,
                            );
                        }
                        let text = if idx == self.default_boot_index {
                            entry.format_line(&self.boot_options, &self.boot_advanced)
                        } else {
                            format!("{}=\"{}\"", entry.arc_path, entry.description)
                        };
                        let fg = if selected {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            [0x00, 0x00, 0x00, 0xFF]
                        };
                        draw_text_rgba32(
                            buf,
                            w,
                            r.x + 6,
                            ry + 2,
                            &text,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                    }
                }
            }
            MsConfigTab::Services => {
                if let Some(c) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_LIST_SERVICES)
                {
                    let r = c.rect;
                    let header_h = 18;
                    let row_h = 16;
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 1,
                            y: r.y + 1,
                            w: (r.w - 2).max(1),
                            h: header_h,
                        },
                        XP_HEADER_BG_RGBA,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 6,
                        r.y + 3,
                        "Service                         Manufacturer              Status",
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                    for (vis_idx, svc_idx) in self.visible_service_indices().into_iter().enumerate()
                    {
                        let ry = r.y + 1 + header_h + (vis_idx as i32) * row_h;
                        if ry + row_h > r.y + r.h {
                            break;
                        }
                        let svc = &self.services[svc_idx];
                        let selected = vis_idx == self.selected_service_row;
                        if selected {
                            fill_rect(
                                buf,
                                w,
                                h,
                                PxRect {
                                    x: r.x + 2,
                                    y: ry,
                                    w: (r.w - 4).max(1),
                                    h: row_h,
                                },
                                XP_HIGHLIGHT_RGBA,
                            );
                        }
                        let mark = if svc.enabled { "[x]" } else { "[ ]" };
                        let line = format!(
                            "{} {} ({}) - {}",
                            mark,
                            svc.display_name,
                            svc.manufacturer,
                            svc.status.label()
                        );
                        let fg = if selected {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            [0x00, 0x00, 0x00, 0xFF]
                        };
                        draw_text_rgba32(
                            buf,
                            w,
                            r.x + 6,
                            ry + 2,
                            &line,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                    }
                }
            }
            MsConfigTab::Startup => {
                if let Some(c) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_LIST_STARTUP)
                {
                    let r = c.rect;
                    let header_h = 18;
                    let row_h = 16;
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 1,
                            y: r.y + 1,
                            w: (r.w - 2).max(1),
                            h: header_h,
                        },
                        XP_HEADER_BG_RGBA,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 6,
                        r.y + 3,
                        "Startup Item            Command                         Location",
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                    for (idx, item) in self.startup_items.iter().enumerate() {
                        let ry = r.y + 1 + header_h + (idx as i32) * row_h;
                        if ry + row_h > r.y + r.h {
                            break;
                        }
                        let selected = idx == self.selected_startup_row;
                        if selected {
                            fill_rect(
                                buf,
                                w,
                                h,
                                PxRect {
                                    x: r.x + 2,
                                    y: ry,
                                    w: (r.w - 4).max(1),
                                    h: row_h,
                                },
                                XP_HIGHLIGHT_RGBA,
                            );
                        }
                        let mark = if item.enabled { "[x]" } else { "[ ]" };
                        let line = format!("{} {} | {}", mark, item.name, item.command);
                        let fg = if selected {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            [0x00, 0x00, 0x00, 0xFF]
                        };
                        draw_text_rgba32(
                            buf,
                            w,
                            r.x + 6,
                            ry + 2,
                            &line,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                    }
                }
            }
            MsConfigTab::Tools => {
                if let Some(c) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_LIST_TOOLS)
                {
                    let r = c.rect;
                    let header_h = 18;
                    let row_h = 16;
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 1,
                            y: r.y + 1,
                            w: (r.w - 2).max(1),
                            h: header_h,
                        },
                        XP_HEADER_BG_RGBA,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 6,
                        r.y + 3,
                        "Tool Name                       Description",
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                    for (idx, tool) in self.tools.iter().enumerate() {
                        let ry = r.y + 1 + header_h + (idx as i32) * row_h;
                        if ry + row_h > r.y + r.h {
                            break;
                        }
                        let selected = idx == self.selected_tool_index;
                        if selected {
                            fill_rect(
                                buf,
                                w,
                                h,
                                PxRect {
                                    x: r.x + 2,
                                    y: ry,
                                    w: (r.w - 4).max(1),
                                    h: row_h,
                                },
                                XP_HIGHLIGHT_RGBA,
                            );
                        }
                        let line = format!("{} - {}", tool.name, tool.description);
                        let fg = if selected {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            [0x00, 0x00, 0x00, 0xFF]
                        };
                        draw_text_rgba32(
                            buf,
                            w,
                            r.x + 6,
                            ry + 2,
                            &line,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                    }
                }
            }
            MsConfigTab::General => {}
        }
    }
}

fn default_boot_entries() -> Vec<BootEntry> {
    vec![
        BootEntry {
            arc_path: "multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS".to_string(),
            description: "Microsoft Windows XP Professional".to_string(),
            base_switches: "/noexecute=optin /fastdetect".to_string(),
            path_valid: true,
        },
        BootEntry {
            arc_path: "C:\\CMDCONS\\BOOTSECT.DAT".to_string(),
            description: "Microsoft Windows Recovery Console".to_string(),
            base_switches: "/cmdcons".to_string(),
            path_valid: true,
        },
    ]
}

fn default_services() -> Vec<ServiceEntry> {
    vec![
        ServiceEntry {
            service_name: "RpcSs".to_string(),
            display_name: "Remote Procedure Call (RPC)".to_string(),
            manufacturer: "Microsoft Corporation".to_string(),
            status: ServiceRunStatus::Running,
            is_microsoft: true,
            essential: true,
            enabled: true,
        },
        ServiceEntry {
            service_name: "Eventlog".to_string(),
            display_name: "Event Log".to_string(),
            manufacturer: "Microsoft Corporation".to_string(),
            status: ServiceRunStatus::Running,
            is_microsoft: true,
            essential: true,
            enabled: true,
        },
        ServiceEntry {
            service_name: "PlugPlay".to_string(),
            display_name: "Plug and Play".to_string(),
            manufacturer: "Microsoft Corporation".to_string(),
            status: ServiceRunStatus::Running,
            is_microsoft: true,
            essential: true,
            enabled: true,
        },
        ServiceEntry {
            service_name: "Themes".to_string(),
            display_name: "Themes".to_string(),
            manufacturer: "Microsoft Corporation".to_string(),
            status: ServiceRunStatus::Running,
            is_microsoft: true,
            essential: false,
            enabled: true,
        },
        ServiceEntry {
            service_name: "Spooler".to_string(),
            display_name: "Print Spooler".to_string(),
            manufacturer: "Microsoft Corporation".to_string(),
            status: ServiceRunStatus::Running,
            is_microsoft: true,
            essential: false,
            enabled: true,
        },
        ServiceEntry {
            service_name: "wuauserv".to_string(),
            display_name: "Automatic Updates".to_string(),
            manufacturer: "Microsoft Corporation".to_string(),
            status: ServiceRunStatus::Running,
            is_microsoft: true,
            essential: false,
            enabled: true,
        },
        ServiceEntry {
            service_name: "VibeAudioSvc".to_string(),
            display_name: "vibeOS Audio Helper".to_string(),
            manufacturer: "vibeOS Project".to_string(),
            status: ServiceRunStatus::Running,
            is_microsoft: false,
            essential: false,
            enabled: true,
        },
        ServiceEntry {
            service_name: "VibeGuestAgent".to_string(),
            display_name: "vibeOS Guest Integration Service".to_string(),
            manufacturer: "vibeOS Project".to_string(),
            status: ServiceRunStatus::Running,
            is_microsoft: false,
            essential: false,
            enabled: true,
        },
    ]
}

fn default_startup_items() -> Vec<StartupItem> {
    vec![
        StartupItem {
            name: "ctfmon".to_string(),
            command: "C:\\WINDOWS\\System32\\ctfmon.exe".to_string(),
            location: "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run".to_string(),
            enabled: true,
        },
        StartupItem {
            name: "SoundMan".to_string(),
            command: "C:\\WINDOWS\\SOUNDMAN.EXE".to_string(),
            location: "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run".to_string(),
            enabled: true,
        },
        StartupItem {
            name: "VibeTray".to_string(),
            command: "C:\\Program Files\\vibeOS\\vibetray.exe".to_string(),
            location: "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run".to_string(),
            enabled: true,
        },
        StartupItem {
            name: "Reader_sl".to_string(),
            command: "C:\\Program Files\\Adobe\\Reader\\Reader_sl.exe".to_string(),
            location: "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run".to_string(),
            enabled: true,
        },
        StartupItem {
            name: "jusched".to_string(),
            command: "C:\\Program Files\\Java\\jre\\bin\\jusched.exe".to_string(),
            location: "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run".to_string(),
            enabled: true,
        },
        StartupItem {
            name: "QuickLaunchSync".to_string(),
            command: "C:\\Program Files\\vibeOS\\qlsync.exe".to_string(),
            location: "Common Startup".to_string(),
            enabled: true,
        },
    ]
}

fn default_tools() -> Vec<ToolEntry> {
    vec![
        ToolEntry {
            name: "About Windows".to_string(),
            description: "Display Windows version information.".to_string(),
            command: "C:\\WINDOWS\\System32\\winver.exe".to_string(),
        },
        ToolEntry {
            name: "Event Viewer".to_string(),
            description: "View monitoring and troubleshooting messages.".to_string(),
            command: "C:\\WINDOWS\\System32\\eventvwr.msc".to_string(),
        },
        ToolEntry {
            name: "Programs".to_string(),
            description: "Launch Add or Remove Programs.".to_string(),
            command: "C:\\WINDOWS\\System32\\appwiz.cpl".to_string(),
        },
        ToolEntry {
            name: "System Properties".to_string(),
            description: "View basic information about your computer system settings.".to_string(),
            command: "C:\\WINDOWS\\System32\\sysdm.cpl".to_string(),
        },
        ToolEntry {
            name: "Internet Options".to_string(),
            description: "View Internet Properties.".to_string(),
            command: "C:\\WINDOWS\\System32\\inetcpl.cpl".to_string(),
        },
        ToolEntry {
            name: "System Information".to_string(),
            description: "View advanced information about hardware and software settings."
                .to_string(),
            command: "C:\\WINDOWS\\System32\\msinfo32.exe".to_string(),
        },
        ToolEntry {
            name: "Task Manager".to_string(),
            description: "View details about running programs and processes.".to_string(),
            command: "C:\\WINDOWS\\System32\\taskmgr.exe".to_string(),
        },
        ToolEntry {
            name: "Command Prompt".to_string(),
            description: "Open a command prompt window.".to_string(),
            command: "C:\\WINDOWS\\System32\\cmd.exe".to_string(),
        },
        ToolEntry {
            name: "Registry Editor".to_string(),
            description: "Make changes to the Windows registry.".to_string(),
            command: "C:\\WINDOWS\\regedit.exe".to_string(),
        },
        ToolEntry {
            name: "System Restore".to_string(),
            description: "Restore your computer to an earlier state.".to_string(),
            command: "C:\\WINDOWS\\System32\\restore\\rstrui.exe".to_string(),
        },
    ]
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn draw_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y,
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
            x: r.x,
            y: r.y,
            w: 1,
            h: r.h,
        },
        col,
    );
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
        assert_eq!(MSCONFIG_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(MSCONFIG_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_MSCONFIG.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_MSCONFIG_MAIN.controls.len(), 6);
        assert_eq!(DLG_PAGE_GENERAL.controls.len(), 11);
        assert_eq!(DLG_PAGE_BOOTINI.controls.len(), 20);
        assert_eq!(DLG_PAGE_SERVICES.controls.len(), 5);
        assert_eq!(DLG_PAGE_STARTUP.controls.len(), 4);
        assert_eq!(DLG_PAGE_TOOLS.controls.len(), 5);
        assert_eq!(DLG_BOOT_ADVANCED.controls.len(), 12);
        assert_eq!(DLG_EXPAND_FILE.controls.len(), 10);
        assert_eq!(DLG_RESTART_PROMPT.controls.len(), 4);

        assert_eq!(MENU_MSCONFIG_MAIN.len(), 4);
        assert_eq!(MENU_FILE_ITEMS.len(), 5);
        assert_eq!(MENU_VIEW_ITEMS.len(), 7);
        assert_eq!(MENU_MSCONFIG_CONTEXT.len(), 6);
    }

    #[test]
    fn all_dialogs_instantiate_in_exact_hwnd_order() {
        let base_hwnd = 0x0003_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        for spec in MSCONFIG_DIALOGS {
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
    fn general_tab_startup_modes_and_selective_checkboxes() {
        let mut app = MsConfigRecomp::new();
        assert_eq!(app.active_tab, MsConfigTab::General);
        assert_eq!(app.startup_mode, StartupMode::Normal);
        assert!(!app.dirty);

        // Diagnostic startup disables non-essential services and all startup items
        assert_eq!(
            app.wnd_proc(WM_COMMAND, IDC_RB_DIAGNOSTIC as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.startup_mode, StartupMode::Diagnostic);
        assert!(app.dirty);
        assert!(app.startup_items.iter().all(|i| !i.enabled));
        assert!(app.services.iter().filter(|s| s.essential).all(|s| s.enabled));
        assert!(app.services.iter().filter(|s| !s.essential).all(|s| !s.enabled));

        // Selective startup enables the sub-checkboxes in dialog_tree
        assert_eq!(
            app.wnd_proc(WM_COMMAND, IDC_RB_SELECTIVE as usize, 0),
            WndProcResult::Handled
        );
        let cb_startup = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_CB_STARTUP)
            .unwrap();
        assert!(cb_startup.enabled);

        // Toggle Load Startup Items back on
        assert_eq!(
            app.wnd_proc(WM_COMMAND, IDC_CB_STARTUP as usize, 0),
            WndProcResult::Handled
        );
        assert!(app.load_startup_items);
        assert!(app.startup_items.iter().all(|i| i.enabled));

        // Restore Normal startup
        assert_eq!(
            app.wnd_proc(WM_COMMAND, IDC_RB_NORMAL as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.startup_mode, StartupMode::Normal);
        assert!(app.services.iter().all(|s| s.enabled));
    }

    #[test]
    fn boot_ini_tab_switches_reordering_and_advanced_modal() {
        let mut app = MsConfigRecomp::new();
        assert_eq!(
            app.wnd_proc(
                WM_NOTIFY,
                IDC_MSCONFIG_TAB as usize,
                make_notify_lparam(TCN_SELCHANGE, MsConfigTab::BootIni as i32)
            ),
            WndProcResult::Handled
        );
        assert_eq!(app.active_tab, MsConfigTab::BootIni);

        // Toggle /SAFEBOOT and select /SAFEBOOT:NETWORK plus /BOOTLOG
        assert_eq!(
            app.wm_command(IDC_CB_SAFEBOOT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            app.wm_command(IDC_RB_SB_NETWORK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            app.wm_command(IDC_CB_BOOTLOG as usize, 0),
            WndProcResult::Handled
        );
        app.set_timeout_seconds(10);

        let boot_txt = app.render_boot_ini_text();
        assert!(boot_txt.contains("timeout=10"));
        assert!(boot_txt.contains("/SAFEBOOT:NETWORK"));
        assert!(boot_txt.contains("/BOOTLOG"));
        assert!(!app.use_original_boot_ini);

        // Check All Boot Paths updates status text
        assert_eq!(
            app.wm_command(IDC_BTN_CHECK_PATHS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.boot_paths_checked, 1);
        assert!(app
            .dialog_tree
            .get_dlg_item_text(IDC_TXT_BOOT_STATUS)
            .unwrap()
            .contains("OK"));

        // Open BOOT.INI Advanced Options modal, enable /NUMPROC and /DEBUG, commit with IDOK
        assert_eq!(
            app.wm_command(IDC_BTN_BOOT_ADVANCED as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, MsConfigActiveDialog::BootAdvanced);
        assert_eq!(
            app.wm_command(IDC_CB_NUMPROC as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            app.wm_command(IDC_CB_DEBUG as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            app.wm_command(IDC_CB_DEBUGPORT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(app.active_dialog, MsConfigActiveDialog::MainSheet);

        let boot_txt2 = app.render_boot_ini_text();
        assert!(boot_txt2.contains("/NUMPROC=1"));
        assert!(boot_txt2.contains("/DEBUG /DEBUGPORT=COM1:"));

        // Move second boot entry up and verify default follows properly
        assert_eq!(
            app.wm_notify(IDC_LIST_BOOTINI, LVN_ITEMCHANGED, 1),
            WndProcResult::Handled
        );
        assert_eq!(
            app.wm_command(IDC_BTN_MOVE_UP as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.selected_boot_index, 0);
        assert_eq!(app.default_boot_index, 1);
    }

    #[test]
    fn services_hide_microsoft_and_checkbox_protection() {
        let mut app = MsConfigRecomp::new();
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FALT, VK_3),
            WndProcResult::Handled
        );
        assert_eq!(app.active_tab, MsConfigTab::Services);

        let total_svcs = app.services.len();
        assert_eq!(app.visible_service_indices().len(), total_svcs);

        // Attempting to disable essential RPC service (row 0) is rejected
        assert!(!app.toggle_visible_service(0));
        assert!(app.services[0].enabled);

        // Hide All Microsoft Services leaves only non-Microsoft services
        assert_eq!(
            app.wm_command(IDC_CB_HIDE_MS_SERVICES as usize, 0),
            WndProcResult::Handled
        );
        let non_ms = app.visible_service_indices();
        assert_eq!(non_ms.len(), 2);
        assert!(non_ms.iter().all(|&i| !app.services[i].is_microsoft));

        // Disable All only disables the visible non-Microsoft services
        assert_eq!(
            app.wm_command(IDC_BTN_SVC_DISABLE_ALL as usize, 0),
            WndProcResult::Handled
        );
        assert!(non_ms.iter().all(|&i| !app.services[i].enabled));
        assert!(app.services.iter().filter(|s| s.is_microsoft).all(|s| s.enabled));
        assert_eq!(app.startup_mode, StartupMode::Selective);

        // Enable All re-enables visible services
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FCONTROL, VK_E),
            WndProcResult::Handled
        );
        assert!(non_ms.iter().all(|&i| app.services[i].enabled));
    }

    #[test]
    fn startup_checkboxes_tools_launch_and_restart_prompt_flow() {
        let mut app = MsConfigRecomp::new();

        // Switch to Startup tab via Alt+4 and toggle row 2 via WM_NOTIFY NM_CLICK
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FALT, VK_4),
            WndProcResult::Handled
        );
        assert_eq!(app.active_tab, MsConfigTab::Startup);
        assert_eq!(
            app.wm_notify(IDC_LIST_STARTUP, NM_CLICK, 2),
            WndProcResult::Handled
        );
        assert!(!app.startup_items[2].enabled);
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDC_TXT_STARTUP_SUMMARY),
            Some("5 of 6 startup items enabled")
        );

        // Switch to Tools tab via Alt+5, select Task Manager (row 6), and launch it
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FALT, VK_5),
            WndProcResult::Handled
        );
        assert_eq!(app.active_tab, MsConfigTab::Tools);
        assert_eq!(
            app.wm_notify(IDC_LIST_TOOLS, LVN_ITEMCHANGED, 6),
            WndProcResult::Handled
        );
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDC_EDIT_TOOL_CMD),
            Some("C:\\WINDOWS\\System32\\taskmgr.exe")
        );
        assert_eq!(
            app.wm_command(IDC_BTN_TOOL_LAUNCH as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            app.launched_tools.last().map(String::as_str),
            Some("C:\\WINDOWS\\System32\\taskmgr.exe")
        );

        // Click OK while dirty -> applies changes and opens Restart Prompt
        assert_eq!(app.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(app.apply_count, 1);
        assert!(app.reboot_required);
        assert_eq!(app.active_dialog, MsConfigActiveDialog::RestartPrompt);

        // Choose Restart -> sets restart_requested and closes
        assert_eq!(
            app.wm_command(IDC_BTN_RESTART as usize, 0),
            WndProcResult::Closed
        );
        assert!(app.restart_requested);
        assert!(app.closed);
    }

    #[test]
    fn wm_size_and_render_rgba32_produce_valid_frames() {
        let mut app = MsConfigRecomp::new();
        assert_eq!(
            app.wnd_proc(WM_SIZE, 0, make_lparam(560, 420)),
            WndProcResult::Handled
        );
        assert_eq!(app.shell_tree.client_size.w, 560);
        assert_eq!(app.shell_tree.client_size.h, 420);

        for tab in MsConfigTab::ALL {
            app.select_tab(tab);
            let frame = app.render_rgba32(560, 420);
            assert_eq!(frame.len(), 560 * 420 * 4);
            assert!(frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));
        }

        // Render Expand File modal dialog
        app.open_dialog(MsConfigActiveDialog::ExpandFile);
        app.expand_file_name = "notepad.exe".to_string();
        let modal_frame = app.render_rgba32(420, 240);
        assert_eq!(modal_frame.len(), 420 * 240 * 4);
        assert!(modal_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));
        assert_eq!(app.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(app.expanded_files.len(), 1);
    }

    #[test]
    fn mouse_clicks_switch_tabs_toggle_startup_and_apply() {
        let mut app = MsConfigRecomp::new();
        app.wnd_proc(WM_SIZE, 0, make_lparam(560, 420));
        let frame_gen = app.render_rgba32(560, 420);

        // Click Diagnostic Startup radio button on General tab
        let diag_rect = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_RB_DIAGNOSTIC)
            .unwrap()
            .rect;
        assert_eq!(
            app.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((diag_rect.x + 6) as i16, (diag_rect.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert_eq!(app.startup_mode, StartupMode::Diagnostic);
        assert!(app.dirty);
        let frame_diag = app.render_rgba32(560, 420);
        assert_ne!(frame_gen, frame_diag);

        // Click Services tab header
        let tab_rect = app
            .shell_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MSCONFIG_TAB)
            .unwrap()
            .rect;
        let mut tx = tab_rect.x + 2;
        for tab in MsConfigTab::ALL {
            let tw = (tab.title().len() as i32 * 7 + 16).max(52);
            if tab == MsConfigTab::Services {
                assert_eq!(
                    app.wnd_proc(
                        WM_LBUTTONDOWN,
                        1,
                        make_lparam((tx + 8) as i16, (tab_rect.y + 10) as i16),
                    ),
                    WndProcResult::Handled
                );
                break;
            }
            tx += tw + 2;
        }
        assert_eq!(app.active_tab, MsConfigTab::Services);
        let frame_svc = app.render_rgba32(560, 420);
        assert_ne!(frame_diag, frame_svc);

        // Click Apply button in shell_tree
        let apply_rect = app
            .shell_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_BTN_APPLY)
            .unwrap()
            .rect;
        assert_eq!(
            app.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((apply_rect.x + 10) as i16, (apply_rect.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert!(!app.dirty);
        assert_eq!(app.apply_count, 1);
    }
}
