//! Reassembled Windows `appwiz.cpl` (Add or Remove Programs Control Panel Applet).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_APPWIZ_MAIN`, `DLG_ADD_NEW_PROGRAMS`,
//! `DLG_WIN_COMPONENTS`, `DLG_PROGRAM_ACCESS`, `DLG_SUPPORT_INFO`, `DLG_UNINSTALL_CONFIRM`,
//! `DLG_INSTALL_WIZARD`), `RecompControlSpec` arrays with exact DLU geometry, `RT_MENU`
//! hierarchies (`MENU_APPWIZ_MAIN`, `MENU_PROGRAM_CONTEXT`), and `RT_ACCELERATOR` entries
//! (`ACCEL_APPWIZ`) matching Windows XP SP3 `appwiz.cpl` and `sysocmgr.exe`.
//!
//! `AppwizCplRecomp` drives live `crate::recomp::RecompDialogTree::from_spec` trees in
//! exact `DLGTEMPLATE` HWND order, implements Win32 `WM_INITDIALOG`, `WM_COMMAND`,
//! `WM_NOTIFY`, `WM_SIZE`, `WM_TIMER`, and `WM_CLOSE` dispatch, manages Change/Remove
//! Programs, Add New Programs, Windows Components, and Set Program Access and Defaults,
//! and renders RGBA32 frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (NT 5.1 appwiz.cpl / sysocmgr)
// ============================================================================

pub const PE_FILE_NAME: &str = "appwiz.cpl";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const CPL_ENTRY_EXPORT: &str = "CPlApplet";
pub const PE_DIALOG_COUNT: usize = 7;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 9;

// Dialog resource IDs (appwiz.cpl / ocmanage)
pub const IDD_APPWIZ_MAIN: u32 = 100;
pub const IDD_ADD_NEW_PROGRAMS: u32 = 101;
pub const IDD_WIN_COMPONENTS: u32 = 102;
pub const IDD_PROGRAM_ACCESS: u32 = 103;
pub const IDD_SUPPORT_INFO: u32 = 104;
pub const IDD_UNINSTALL_CONFIRM: u32 = 105;
pub const IDD_INSTALL_WIZARD: u32 = 106;

// Menu resource IDs
pub const IDR_APPWIZ_MAIN_MENU: u32 = 200;
pub const IDR_PROGRAM_CONTEXT_MENU: u32 = 201;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;
pub const IDC_STATIC: u32 = 0xFFFF;

// Left navigation rail controls (IDD_APPWIZ_MAIN)
pub const IDC_NAV_CHANGE_REMOVE: u32 = 1001;
pub const IDC_NAV_ADD_NEW: u32 = 1002;
pub const IDC_NAV_WIN_COMPONENTS: u32 = 1003;
pub const IDC_NAV_PROGRAM_ACCESS: u32 = 1004;

// Change or Remove Programs pane controls (IDD_APPWIZ_MAIN)
pub const IDC_HEADER_TITLE: u32 = 1010;
pub const IDC_CHK_SHOW_UPDATES: u32 = 1011;
pub const IDC_LBL_SORT_BY: u32 = 1012;
pub const IDC_CMB_SORT_BY: u32 = 1013;
pub const IDC_ARP_LISTVIEW: u32 = 1014;
pub const IDC_SEL_PROGRAM_NAME: u32 = 1015;
pub const IDC_SEL_SIZE_INFO: u32 = 1016;
pub const IDC_SEL_USAGE_INFO: u32 = 1017;
pub const IDC_BTN_SUPPORT_INFO: u32 = 1018;
pub const IDC_BTN_CHANGE: u32 = 1019;
pub const IDC_BTN_REMOVE: u32 = 1020;
pub const IDC_BTN_CHANGE_REMOVE: u32 = 1021;
pub const IDC_ARP_STATUSBAR: u32 = 1022;

// Add New Programs controls (IDD_ADD_NEW_PROGRAMS)
pub const IDC_BTN_CD_FLOPPY: u32 = 1101;
pub const IDC_BTN_WINDOWS_UPDATE: u32 = 1102;
pub const IDC_ADD_NETWORK_LIST: u32 = 1103;
pub const IDC_BTN_ADD_FROM_NETWORK: u32 = 1104;
pub const IDC_BTN_NETWORK_REFRESH: u32 = 1105;
pub const IDC_ADD_STATUS_TEXT: u32 = 1106;
pub const IDC_ADD_BTN_CLOSE: u32 = 1107;

// Windows Components Wizard controls (IDD_WIN_COMPONENTS)
pub const IDC_WCOMP_LIST: u32 = 1201;
pub const IDC_WCOMP_DESC_GRP: u32 = 1202;
pub const IDC_WCOMP_DESC_TEXT: u32 = 1203;
pub const IDC_WCOMP_SPACE_REQ: u32 = 1204;
pub const IDC_WCOMP_SPACE_AVAIL: u32 = 1205;
pub const IDC_WCOMP_BTN_DETAILS: u32 = 1206;
pub const IDC_WCOMP_BTN_BACK: u32 = 1207;
pub const IDC_WCOMP_BTN_NEXT: u32 = 1208;

// Set Program Access and Defaults controls (IDD_PROGRAM_ACCESS)
pub const IDC_SPAD_MICROSOFT: u32 = 1301;
pub const IDC_SPAD_NON_MICROSOFT: u32 = 1302;
pub const IDC_SPAD_CUSTOM: u32 = 1303;
pub const IDC_SPAD_GRP_DEFAULTS: u32 = 1304;
pub const IDC_SPAD_BROWSER_COMBO: u32 = 1305;
pub const IDC_SPAD_EMAIL_COMBO: u32 = 1306;
pub const IDC_SPAD_MEDIA_COMBO: u32 = 1307;
pub const IDC_SPAD_IM_COMBO: u32 = 1308;
pub const IDC_SPAD_JVM_COMBO: u32 = 1309;
pub const IDC_SPAD_CHK_ENABLE_ACCESS: u32 = 1310;

// Support Info modal controls (IDD_SUPPORT_INFO)
pub const IDC_SUPP_HEADER: u32 = 1401;
pub const IDC_SUPP_PUBLISHER: u32 = 1402;
pub const IDC_SUPP_VERSION: u32 = 1403;
pub const IDC_SUPP_CONTACT: u32 = 1404;
pub const IDC_SUPP_SUPPORT_INFO: u32 = 1405;
pub const IDC_SUPP_HELP_LINK: u32 = 1406;
pub const IDC_SUPP_UPDATE_INFO: u32 = 1407;
pub const IDC_SUPP_COMMENTS: u32 = 1408;
pub const IDC_SUPP_BTN_REPAIR: u32 = 1409;

// Uninstall / Change confirmation and progress controls (IDD_UNINSTALL_CONFIRM)
pub const IDC_UNINST_PROMPT: u32 = 1501;
pub const IDC_UNINST_DETAIL: u32 = 1502;
pub const IDC_UNINST_PROGRESS: u32 = 1503;

// Install From Floppy Disk or CD-ROM wizard controls (IDD_INSTALL_WIZARD)
pub const IDC_INST_PROMPT: u32 = 1601;
pub const IDC_INST_PATH_EDIT: u32 = 1602;
pub const IDC_INST_BTN_BROWSE: u32 = 1603;
pub const IDC_INST_STATUS: u32 = 1604;

// Menu & Accelerator command IDs
pub const IDM_FILE_CHANGE_REMOVE: u32 = 41001;
pub const IDM_FILE_CHANGE: u32 = 41002;
pub const IDM_FILE_REMOVE: u32 = 41003;
pub const IDM_FILE_REPAIR: u32 = 41004;
pub const IDM_FILE_SUPPORT_INFO: u32 = 41005;
pub const IDM_FILE_REFRESH: u32 = 41006;
pub const IDM_FILE_CLOSE: u32 = 41007;

pub const IDM_VIEW_CHANGE_REMOVE: u32 = 41010;
pub const IDM_VIEW_ADD_NEW: u32 = 41011;
pub const IDM_VIEW_WIN_COMPONENTS: u32 = 41012;
pub const IDM_VIEW_PROGRAM_ACCESS: u32 = 41013;
pub const IDM_VIEW_SHOW_UPDATES: u32 = 41014;
pub const IDM_SORT_NAME: u32 = 41020;
pub const IDM_SORT_SIZE: u32 = 41021;
pub const IDM_SORT_FREQUENCY: u32 = 41022;
pub const IDM_SORT_LAST_USED: u32 = 41023;

pub const IDM_HELP_TOPICS: u32 = 41030;
pub const IDM_HELP_ABOUT: u32 = 41031;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_LBUTTONDOWN: u32 = 0x0201;

// Win32 Notification codes
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const NM_CLICK: i32 = -2;
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;

// Win32 Window & Control Styles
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
pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SHELLFONT: u32 = 0x0000_0048;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;
pub const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const SS_RIGHT: u32 = 0x0000_0002;
pub const ES_LEFT: u32 = 0x0000_0000;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;
pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

// Menu flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes
pub const VK_RETURN: u16 = 0x0D;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_1: u16 = 0x31;
pub const VK_2: u16 = 0x32;
pub const VK_3: u16 = 0x33;
pub const VK_4: u16 = 0x34;
pub const VK_U: u16 = 0x55;
pub const VK_F1: u16 = 0x70;
pub const VK_F5: u16 = 0x74;

// Windows XP Luna palette colors
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];
pub const XP_NAV_RAIL_BG_RGBA: [u8; 4] = [0x6B, 0x89, 0xC8, 0xFF];
pub const XP_NAV_SELECTED_BG_RGBA: [u8; 4] = [0xD6, 0xE2, 0xF5, 0xFF];
pub const XP_LIST_HEADER_BG_RGBA: [u8; 4] = [0xE5, 0xE1, 0xD5, 0xFF];
pub const XP_LIST_SELECTED_BG_RGBA: [u8; 4] = [0x31, 0x6A, 0xC5, 0xFF];

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry)
// ============================================================================

pub const CONTROLS_APPWIZ_MAIN: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_CHANGE_REMOVE,
        class_name: "BUTTON",
        text: "C&hange or Remove Programs",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 8,
        cx: 82,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_NAV_ADD_NEW,
        class_name: "BUTTON",
        text: "Add &New Programs",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 46,
        cx: 82,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_NAV_WIN_COMPONENTS,
        class_name: "BUTTON",
        text: "Add/Remove &Windows Components",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 84,
        cx: 82,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_NAV_PROGRAM_ACCESS,
        class_name: "BUTTON",
        text: "Set Program &Access and Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 122,
        cx: 82,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_HEADER_TITLE,
        class_name: "STATIC",
        text: "Currently installed programs:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 96,
        y: 9,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CHK_SHOW_UPDATES,
        class_name: "BUTTON",
        text: "&Show updates",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 220,
        y: 8,
        cx: 66,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LBL_SORT_BY,
        class_name: "STATIC",
        text: "&Sort by:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 292,
        y: 9,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CMB_SORT_BY,
        class_name: "COMBOBOX",
        text: "Name",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 328,
        y: 7,
        cx: 84,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_ARP_LISTVIEW,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_BORDER
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 96,
        y: 24,
        cx: 316,
        cy: 158,
    },
    RecompControlSpec {
        id: IDC_SEL_PROGRAM_NAME,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 96,
        y: 188,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SEL_SIZE_INFO,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 304,
        y: 188,
        cx: 108,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SEL_USAGE_INFO,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 96,
        y: 200,
        cx: 316,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BTN_SUPPORT_INFO,
        class_name: "BUTTON",
        text: "Click here for support &information.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 96,
        y: 214,
        cx: 128,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_CHANGE,
        class_name: "BUTTON",
        text: "C&hange",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 230,
        y: 214,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_REMOVE,
        class_name: "BUTTON",
        text: "&Remove",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 288,
        y: 214,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_CHANGE_REMOVE,
        class_name: "BUTTON",
        text: "Change/&Remove",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 346,
        y: 214,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ARP_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 234,
        cx: 420,
        cy: 14,
    },
];

pub const DLG_APPWIZ_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_APPWIZ_MAIN,
    title: "Add or Remove Programs",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP
        | WS_CAPTION
        | WS_SYSMENU
        | WS_THICKFRAME
        | WS_MINIMIZEBOX
        | WS_MAXIMIZEBOX
        | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 420,
    cy: 248,
    controls: CONTROLS_APPWIZ_MAIN,
};

pub const CONTROLS_ADD_NEW_PROGRAMS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Add a program from CD-ROM or floppy disk",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 10,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BTN_CD_FLOPPY,
        class_name: "BUTTON",
        text: "&CD or Floppy...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 248,
        y: 8,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Add programs from Microsoft",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 34,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BTN_WINDOWS_UPDATE,
        class_name: "BUTTON",
        text: "&Windows Update",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 248,
        y: 32,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Add programs from your network:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 58,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ADD_NETWORK_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_BORDER
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 72,
        cx: 312,
        cy: 108,
    },
    RecompControlSpec {
        id: IDC_ADD_STATUS_TEXT,
        class_name: "STATIC",
        text: "Select a network program and click Add to install it.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 186,
        cx: 312,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BTN_ADD_FROM_NETWORK,
        class_name: "BUTTON",
        text: "&Add",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 148,
        y: 202,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_NETWORK_REFRESH,
        class_name: "BUTTON",
        text: "Re&fresh",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 202,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADD_BTN_CLOSE,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 268,
        y: 202,
        cx: 56,
        cy: 14,
    },
];

pub const DLG_ADD_NEW_PROGRAMS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADD_NEW_PROGRAMS,
    title: "Add New Programs",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 336,
    cy: 224,
    controls: CONTROLS_ADD_NEW_PROGRAMS,
};

pub const CONTROLS_WIN_COMPONENTS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Windows Components",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 8,
        cx: 280,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "To add or remove a component, click the checkbox. A shaded box means that only part of the component will be installed. To see what is included in a component, click Details.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 22,
        cx: 296,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Components:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 48,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_WCOMP_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_BORDER
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 58,
        cx: 296,
        cy: 86,
    },
    RecompControlSpec {
        id: IDC_WCOMP_DESC_GRP,
        class_name: "BUTTON",
        text: "Description",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 12,
        y: 148,
        cx: 296,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_WCOMP_DESC_TEXT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 158,
        cx: 284,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_WCOMP_SPACE_REQ,
        class_name: "STATIC",
        text: "Total disk space required: 0.0 MB",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 186,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WCOMP_SPACE_AVAIL,
        class_name: "STATIC",
        text: "Space available on disk: 12,480.0 MB",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 198,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WCOMP_BTN_DETAILS,
        class_name: "BUTTON",
        text: "&Details...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 248,
        y: 188,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WCOMP_BTN_BACK,
        class_name: "BUTTON",
        text: "< &Back",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 136,
        y: 216,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WCOMP_BTN_NEXT,
        class_name: "BUTTON",
        text: "&Next >",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 216,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 254,
        y: 216,
        cx: 54,
        cy: 14,
    },
];

pub const DLG_WIN_COMPONENTS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN_COMPONENTS,
    title: "Windows Components Wizard",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 320,
    cy: 238,
    controls: CONTROLS_WIN_COMPONENTS,
};

pub const CONTROLS_PROGRAM_ACCESS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Choose a configuration:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 260,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_MICROSOFT,
        class_name: "BUTTON",
        text: "&Microsoft Windows",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 22,
        cx: 240,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_NON_MICROSOFT,
        class_name: "BUTTON",
        text: "&Non-Microsoft",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 36,
        cx: 240,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_CUSTOM,
        class_name: "BUTTON",
        text: "&Custom",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 50,
        cx: 240,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_GRP_DEFAULTS,
        class_name: "BUTTON",
        text: "Default Programs",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 66,
        cx: 280,
        cy: 128,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Choose a default Web &browser:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 80,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_BROWSER_COMBO,
        class_name: "COMBOBOX",
        text: "Internet Explorer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 142,
        y: 78,
        cx: 140,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Choose a default &e-mail program:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 100,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_EMAIL_COMBO,
        class_name: "COMBOBOX",
        text: "Outlook Express",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 142,
        y: 98,
        cx: 140,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Choose a default media &player:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 120,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_MEDIA_COMBO,
        class_name: "COMBOBOX",
        text: "Windows Media Player",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 142,
        y: 118,
        cx: 140,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Choose a default &instant messaging:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 140,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_IM_COMBO,
        class_name: "COMBOBOX",
        text: "Windows Messenger",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 142,
        y: 138,
        cx: 140,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Choose a default &Java VM:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 160,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPAD_JVM_COMBO,
        class_name: "COMBOBOX",
        text: "Sun Java Runtime Environment",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 142,
        y: 158,
        cx: 140,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_SPAD_CHK_ENABLE_ACCESS,
        class_name: "BUTTON",
        text: "Enable access to Microsoft &programs",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 18,
        y: 178,
        cx: 240,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 182,
        y: 202,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 240,
        y: 202,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PROGRAM_ACCESS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROGRAM_ACCESS,
    title: "Set Program Access and Defaults",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 300,
    cy: 224,
    controls: CONTROLS_PROGRAM_ACCESS,
};

pub const CONTROLS_SUPPORT_INFO: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SUPP_HEADER,
        class_name: "STATIC",
        text: "The following information can be used to get technical support.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 232,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Publisher:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SUPP_PUBLISHER,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 80,
        y: 32,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Version:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 46,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SUPP_VERSION,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 80,
        y: 46,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Contact:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 60,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SUPP_CONTACT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 80,
        y: 60,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Support Information:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 74,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SUPP_SUPPORT_INFO,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 80,
        y: 74,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Help Link:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 88,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SUPP_HELP_LINK,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 80,
        y: 88,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Product Updates:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 102,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SUPP_UPDATE_INFO,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 80,
        y: 102,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Comments:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 116,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SUPP_COMMENTS,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 80,
        y: 116,
        cx: 162,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_SUPP_BTN_REPAIR,
        class_name: "BUTTON",
        text: "&Repair",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 142,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 188,
        y: 142,
        cx: 54,
        cy: 14,
    },
];

pub const DLG_SUPPORT_INFO: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SUPPORT_INFO,
    title: "Support Info",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 164,
    controls: CONTROLS_SUPPORT_INFO,
};

pub const CONTROLS_UNINSTALL_CONFIRM: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_UNINST_PROMPT,
        class_name: "STATIC",
        text: "Are you sure you want to remove this program from your computer?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 230,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_UNINST_DETAIL,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UNINST_PROGRESS,
        class_name: "msctls_progress32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER,
        ex_style: 0,
        x: 10,
        y: 48,
        cx: 230,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Yes",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 68,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&No",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 190,
        y: 68,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_UNINSTALL_CONFIRM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UNINSTALL_CONFIRM,
    title: "Add or Remove Programs",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 250,
    cy: 90,
    controls: CONTROLS_UNINSTALL_CONFIRM,
};

pub const CONTROLS_INSTALL_WIZARD: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_INST_PROMPT,
        class_name: "STATIC",
        text: "Type the path to the installation program or click Browse to locate setup.exe.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 256,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Open:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 36,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_INST_PATH_EDIT,
        class_name: "EDIT",
        text: "D:\\setup.exe",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 42,
        y: 34,
        cx: 168,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_INST_BTN_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 214,
        y: 34,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_INST_STATUS,
        class_name: "STATIC",
        text: "Ready to run installation program.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 56,
        cx: 256,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Finish",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 160,
        y: 74,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 216,
        y: 74,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_INSTALL_WIZARD: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_INSTALL_WIZARD,
    title: "Install Program From Floppy Disk or CD-ROM",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 276,
    cy: 96,
    controls: CONTROLS_INSTALL_WIZARD,
};

pub const APPWIZ_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_APPWIZ_MAIN,
    &DLG_ADD_NEW_PROGRAMS,
    &DLG_WIN_COMPONENTS,
    &DLG_PROGRAM_ACCESS,
    &DLG_SUPPORT_INFO,
    &DLG_UNINSTALL_CONFIRM,
    &DLG_INSTALL_WIZARD,
];

// ============================================================================
// Authentic Win32 RT_MENU Trees & RT_ACCELERATOR Table
// ============================================================================

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_CHANGE_REMOVE,
        flags: MF_STRING,
        text: "Change/&Remove",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_CHANGE,
        flags: MF_STRING,
        text: "C&hange",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_REMOVE,
        flags: MF_STRING,
        text: "Re&move\tDel",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_REPAIR,
        flags: MF_STRING,
        text: "Re&pair",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SUPPORT_INFO,
        flags: MF_STRING,
        text: "Support &Information...\tAlt+Enter",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_REFRESH,
        flags: MF_STRING,
        text: "Re&fresh\tF5",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_CLOSE,
        flags: MF_STRING,
        text: "&Close",
        children: &[],
    },
];

pub const MENU_SORT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SORT_NAME,
        flags: MF_STRING,
        text: "&Name",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SORT_SIZE,
        flags: MF_STRING,
        text: "&Size",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SORT_FREQUENCY,
        flags: MF_STRING,
        text: "&Frequency of Use",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SORT_LAST_USED,
        flags: MF_STRING,
        text: "&Date Last Used",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_CHANGE_REMOVE,
        flags: MF_STRING,
        text: "C&hange or Remove Programs\tCtrl+1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ADD_NEW,
        flags: MF_STRING,
        text: "Add &New Programs\tCtrl+2",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_WIN_COMPONENTS,
        flags: MF_STRING,
        text: "Add/Remove &Windows Components\tCtrl+3",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_PROGRAM_ACCESS,
        flags: MF_STRING,
        text: "Set Program &Access and Defaults\tCtrl+4",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SHOW_UPDATES,
        flags: MF_STRING,
        text: "&Show Updates\tCtrl+U",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "S&ort By",
        children: MENU_SORT_ITEMS,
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
        text: "&About Add or Remove Programs",
        children: &[],
    },
];

pub const MENU_APPWIZ_MAIN: &[RecompMenuItem] = &[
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
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const MENU_PROGRAM_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_CHANGE_REMOVE,
        flags: MF_STRING,
        text: "Change/&Remove",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_CHANGE,
        flags: MF_STRING,
        text: "C&hange",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_REMOVE,
        flags: MF_STRING,
        text: "Re&move",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_REPAIR,
        flags: MF_STRING,
        text: "Re&pair",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SUPPORT_INFO,
        flags: MF_STRING,
        text: "Support &Information...",
        children: &[],
    },
];

pub const APPWIZ_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDR_APPWIZ_MAIN_MENU, MENU_APPWIZ_MAIN),
    (IDR_PROGRAM_CONTEXT_MENU, MENU_PROGRAM_CONTEXT),
];

pub const ACCEL_APPWIZ: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_FILE_REFRESH as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE,
        cmd: IDM_FILE_REMOVE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RETURN,
        cmd: IDM_FILE_SUPPORT_INFO as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_1,
        cmd: IDM_VIEW_CHANGE_REMOVE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_2,
        cmd: IDM_VIEW_ADD_NEW as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_3,
        cmd: IDM_VIEW_WIN_COMPONENTS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_4,
        cmd: IDM_VIEW_PROGRAM_ACCESS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_U,
        cmd: IDM_VIEW_SHOW_UPDATES as u16,
    },
];

// ============================================================================
// Domain Model: Installed Programs, Network Apps, Components, Program Access
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
    CloseRequested,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppwizActiveDialog {
    ChangeRemoveMain,
    AddNewPrograms,
    WindowsComponents,
    ProgramAccessDefaults,
    SupportInfo,
    UninstallConfirm,
    InstallWizard,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgramSortOrder {
    Name,
    Size,
    FrequencyOfUse,
    DateLastUsed,
}

impl ProgramSortOrder {
    pub fn label(self) -> &'static str {
        match self {
            Self::Name => "Name",
            Self::Size => "Size",
            Self::FrequencyOfUse => "Frequency of Use",
            Self::DateLastUsed => "Date Last Used",
        }
    }

    pub fn from_index(index: usize) -> Self {
        match index {
            1 => Self::Size,
            2 => Self::FrequencyOfUse,
            3 => Self::DateLastUsed,
            _ => Self::Name,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum UsageFrequency {
    Rarely = 1,
    Occasionally = 2,
    Frequently = 3,
}

impl UsageFrequency {
    pub fn label(self) -> &'static str {
        match self {
            Self::Rarely => "rarely",
            Self::Occasionally => "occasionally",
            Self::Frequently => "frequently",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledProgram {
    pub id: String,
    pub display_name: String,
    pub publisher: String,
    pub display_version: String,
    pub estimated_size_kb: u32,
    pub usage: UsageFrequency,
    pub last_used_date: String,
    pub uninstall_string: String,
    pub modify_path: Option<String>,
    pub help_link: String,
    pub contact: String,
    pub support_info: String,
    pub update_info: String,
    pub comments: String,
    pub is_update: bool,
    pub can_repair: bool,
}

impl InstalledProgram {
    pub fn size_mb_text(&self) -> String {
        let mb = (self.estimated_size_kb as f64) / 1024.0;
        format!("{:.2}MB", mb)
    }

    pub fn has_separate_change_remove(&self) -> bool {
        self.modify_path.is_some()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkProgram {
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub size_kb: u32,
    pub source_unc: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowsComponent {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub size_tenth_mb: u32,
    pub installed: bool,
    pub pending_checked: bool,
    pub has_details: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AccessPreset {
    MicrosoftWindows,
    NonMicrosoft,
    Custom,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgramAccessConfig {
    pub preset: AccessPreset,
    pub web_browser: String,
    pub email_program: String,
    pub media_player: String,
    pub instant_messaging: String,
    pub java_vm: String,
    pub enable_microsoft_access: bool,
}

impl Default for ProgramAccessConfig {
    fn default() -> Self {
        Self {
            preset: AccessPreset::MicrosoftWindows,
            web_browser: "Internet Explorer".to_string(),
            email_program: "Outlook Express".to_string(),
            media_player: "Windows Media Player".to_string(),
            instant_messaging: "Windows Messenger".to_string(),
            java_vm: "Sun Java Runtime Environment".to_string(),
            enable_microsoft_access: true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PendingActionKind {
    Remove,
    Change,
    Repair,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UninstallState {
    pub program_id: String,
    pub program_name: String,
    pub command_line: String,
    pub action: PendingActionKind,
    pub in_progress: bool,
    pub progress_percent: u8,
    pub completed: bool,
}

// ============================================================================
// Live State Machine (AppwizCplRecomp)
// ============================================================================

#[derive(Clone, Debug)]
pub struct AppwizCplRecomp {
    pub active_dialog: AppwizActiveDialog,
    pub dialog_tree: RecompDialogTree,
    pub base_hwnd: u32,
    pub base_units: DialogBaseUnits,
    pub programs: Vec<InstalledProgram>,
    pub network_programs: Vec<NetworkProgram>,
    pub components: Vec<WindowsComponent>,
    pub access_config: ProgramAccessConfig,
    pub pending_access: ProgramAccessConfig,
    pub show_updates: bool,
    pub sort_order: ProgramSortOrder,
    pub selected_visible_index: usize,
    pub selected_network_index: usize,
    pub selected_component_index: usize,
    pub uninstall_state: Option<UninstallState>,
    pub install_wizard_path: String,
    pub status_message: String,
    pub disk_available_mb: u32,
    pub refresh_count: u32,
    pub windows_update_launches: u32,
    pub repair_count: u32,
    pub uninstall_count: u32,
    pub install_count: u32,
    pub component_apply_count: u32,
    pub help_open_count: u32,
    pub closed: bool,
}

impl Default for AppwizCplRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl AppwizCplRecomp {
    pub fn new() -> Self {
        let base_hwnd = 0x0003_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let dialog_tree = RecompDialogTree::from_spec(&DLG_APPWIZ_MAIN, base_hwnd, base_units);
        let access_config = ProgramAccessConfig::default();

        let mut app = Self {
            active_dialog: AppwizActiveDialog::ChangeRemoveMain,
            dialog_tree,
            base_hwnd,
            base_units,
            programs: default_installed_programs(),
            network_programs: default_network_programs(),
            components: default_windows_components(),
            pending_access: access_config.clone(),
            access_config,
            show_updates: false,
            sort_order: ProgramSortOrder::Name,
            selected_visible_index: 0,
            selected_network_index: 0,
            selected_component_index: 0,
            uninstall_state: None,
            install_wizard_path: "D:\\setup.exe".to_string(),
            status_message: String::new(),
            disk_available_mb: 12_480,
            refresh_count: 0,
            windows_update_launches: 0,
            repair_count: 0,
            uninstall_count: 0,
            install_count: 0,
            component_apply_count: 0,
            help_open_count: 0,
            closed: false,
        };
        app.sort_programs();
        app.sync_controls();
        app
    }

    pub fn spec_for(dialog: AppwizActiveDialog) -> &'static RecompDialogSpec {
        match dialog {
            AppwizActiveDialog::ChangeRemoveMain => &DLG_APPWIZ_MAIN,
            AppwizActiveDialog::AddNewPrograms => &DLG_ADD_NEW_PROGRAMS,
            AppwizActiveDialog::WindowsComponents => &DLG_WIN_COMPONENTS,
            AppwizActiveDialog::ProgramAccessDefaults => &DLG_PROGRAM_ACCESS,
            AppwizActiveDialog::SupportInfo => &DLG_SUPPORT_INFO,
            AppwizActiveDialog::UninstallConfirm => &DLG_UNINSTALL_CONFIRM,
            AppwizActiveDialog::InstallWizard => &DLG_INSTALL_WIZARD,
        }
    }

    pub fn open_dialog(&mut self, dialog: AppwizActiveDialog) {
        self.active_dialog = dialog;
        let spec = Self::spec_for(dialog);
        self.dialog_tree = RecompDialogTree::from_spec(spec, self.base_hwnd, self.base_units);
        if dialog == AppwizActiveDialog::ProgramAccessDefaults {
            self.pending_access = self.access_config.clone();
        } else if dialog == AppwizActiveDialog::WindowsComponents {
            for c in &mut self.components {
                c.pending_checked = c.installed;
            }
        }
        self.sync_controls();
    }

    pub fn visible_program_indices(&self) -> Vec<usize> {
        self.programs
            .iter()
            .enumerate()
            .filter(|(_, p)| self.show_updates || !p.is_update)
            .map(|(i, _)| i)
            .collect()
    }

    pub fn selected_program(&self) -> Option<&InstalledProgram> {
        let visible = self.visible_program_indices();
        let idx = *visible.get(self.selected_visible_index)?;
        self.programs.get(idx)
    }

    pub fn sort_programs(&mut self) {
        match self.sort_order {
            ProgramSortOrder::Name => {
                self.programs.sort_by(|a, b| {
                    a.display_name
                        .to_ascii_lowercase()
                        .cmp(&b.display_name.to_ascii_lowercase())
                });
            }
            ProgramSortOrder::Size => {
                self.programs.sort_by(|a, b| {
                    b.estimated_size_kb
                        .cmp(&a.estimated_size_kb)
                        .then_with(|| a.display_name.cmp(&b.display_name))
                });
            }
            ProgramSortOrder::FrequencyOfUse => {
                self.programs.sort_by(|a, b| {
                    b.usage
                        .cmp(&a.usage)
                        .then_with(|| a.display_name.cmp(&b.display_name))
                });
            }
            ProgramSortOrder::DateLastUsed => {
                self.programs.sort_by(|a, b| {
                    b.last_used_date
                        .cmp(&a.last_used_date)
                        .then_with(|| a.display_name.cmp(&b.display_name))
                });
            }
        }
        let visible_len = self.visible_program_indices().len();
        if visible_len == 0 {
            self.selected_visible_index = 0;
        } else if self.selected_visible_index >= visible_len {
            self.selected_visible_index = visible_len - 1;
        }
    }

    pub fn total_component_required_tenth_mb(&self) -> u32 {
        self.components
            .iter()
            .filter(|c| c.pending_checked && !c.installed)
            .map(|c| c.size_tenth_mb)
            .sum()
    }

    pub fn toggle_component(&mut self, idx: usize) -> bool {
        if let Some(comp) = self.components.get_mut(idx) {
            comp.pending_checked = !comp.pending_checked;
            self.selected_component_index = idx;
            self.sync_controls();
            return true;
        }
        false
    }

    pub fn set_install_wizard_path(&mut self, path: impl Into<String>) {
        self.install_wizard_path = path.into();
        if self.active_dialog == AppwizActiveDialog::InstallWizard {
            self.dialog_tree
                .set_dlg_item_text(IDC_INST_PATH_EDIT, self.install_wizard_path.clone());
        }
    }

    pub fn set_custom_default_browser(&mut self, browser: impl Into<String>) {
        self.pending_access.preset = AccessPreset::Custom;
        self.pending_access.web_browser = browser.into();
        self.sync_controls();
    }

    pub fn set_custom_default_email(&mut self, email: impl Into<String>) {
        self.pending_access.preset = AccessPreset::Custom;
        self.pending_access.email_program = email.into();
        self.sync_controls();
    }

    pub fn set_custom_default_media(&mut self, media: impl Into<String>) {
        self.pending_access.preset = AccessPreset::Custom;
        self.pending_access.media_player = media.into();
        self.sync_controls();
    }

    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_controls();
                WndProcResult::Handled
            }
            WM_COMMAND => self.wm_command(wparam, lparam),
            WM_NOTIFY => {
                let ctrl_id = wparam as u32;
                let lp = lparam as i64;
                let code = (lp & 0xFFFF_FFFF) as i32;
                let item = ((lp as u64) >> 32) as i32;
                self.wm_notify(ctrl_id, code, item)
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height)
            }
            WM_LBUTTONDOWN => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondown(x, y)
            }
            WM_TIMER => self.wm_timer(wparam as u32),
            WM_CLOSE => self.wm_close(),
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        for acc in ACCEL_APPWIZ {
            if acc.virt == virt && acc.key == key {
                return self.wm_command(acc.cmd as usize, 0);
            }
        }
        WndProcResult::Unhandled
    }

    pub fn wm_command(&mut self, wparam: usize, _lparam: isize) -> WndProcResult {
        let ctrl_id = (wparam & 0xFFFF) as u32;
        let notify_code = ((wparam >> 16) & 0xFFFF) as u16;

        // Global menu/accelerator commands available across views
        match ctrl_id {
            IDM_VIEW_CHANGE_REMOVE | IDC_NAV_CHANGE_REMOVE => {
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                return WndProcResult::Handled;
            }
            IDM_VIEW_ADD_NEW | IDC_NAV_ADD_NEW => {
                self.open_dialog(AppwizActiveDialog::AddNewPrograms);
                return WndProcResult::Handled;
            }
            IDM_VIEW_WIN_COMPONENTS | IDC_NAV_WIN_COMPONENTS => {
                self.open_dialog(AppwizActiveDialog::WindowsComponents);
                return WndProcResult::Handled;
            }
            IDM_VIEW_PROGRAM_ACCESS | IDC_NAV_PROGRAM_ACCESS => {
                self.open_dialog(AppwizActiveDialog::ProgramAccessDefaults);
                return WndProcResult::Handled;
            }
            IDM_VIEW_SHOW_UPDATES | IDC_CHK_SHOW_UPDATES => {
                self.show_updates = !self.show_updates;
                self.sort_programs();
                self.sync_controls();
                return WndProcResult::Handled;
            }
            IDM_SORT_NAME => {
                self.sort_order = ProgramSortOrder::Name;
                self.sort_programs();
                self.sync_controls();
                return WndProcResult::Handled;
            }
            IDM_SORT_SIZE => {
                self.sort_order = ProgramSortOrder::Size;
                self.sort_programs();
                self.sync_controls();
                return WndProcResult::Handled;
            }
            IDM_SORT_FREQUENCY => {
                self.sort_order = ProgramSortOrder::FrequencyOfUse;
                self.sort_programs();
                self.sync_controls();
                return WndProcResult::Handled;
            }
            IDM_SORT_LAST_USED => {
                self.sort_order = ProgramSortOrder::DateLastUsed;
                self.sort_programs();
                self.sync_controls();
                return WndProcResult::Handled;
            }
            IDM_FILE_REFRESH => {
                self.refresh_count += 1;
                self.sort_programs();
                self.status_message = format!(
                    "Refreshed installed programs ({} listed).",
                    self.visible_program_indices().len()
                );
                self.sync_controls();
                return WndProcResult::Handled;
            }
            IDM_HELP_TOPICS | IDHELP => {
                self.help_open_count += 1;
                self.status_message = "Opened Add or Remove Programs Help Topics.".to_string();
                self.sync_controls();
                return WndProcResult::Handled;
            }
            IDM_HELP_ABOUT => {
                self.status_message = "Add or Remove Programs (appwiz.cpl, Windows XP SP3).".to_string();
                self.sync_controls();
                return WndProcResult::Handled;
            }
            IDM_FILE_CLOSE => {
                self.closed = true;
                return WndProcResult::CloseRequested;
            }
            _ => {}
        }

        match self.active_dialog {
            AppwizActiveDialog::ChangeRemoveMain => {
                self.handle_main_command(ctrl_id, notify_code)
            }
            AppwizActiveDialog::AddNewPrograms => self.handle_add_new_command(ctrl_id),
            AppwizActiveDialog::WindowsComponents => self.handle_win_components_command(ctrl_id),
            AppwizActiveDialog::ProgramAccessDefaults => {
                self.handle_program_access_command(ctrl_id)
            }
            AppwizActiveDialog::SupportInfo => self.handle_support_info_command(ctrl_id),
            AppwizActiveDialog::UninstallConfirm => self.handle_uninstall_command(ctrl_id),
            AppwizActiveDialog::InstallWizard => self.handle_install_wizard_command(ctrl_id),
        }
    }

    fn handle_main_command(&mut self, ctrl_id: u32, notify_code: u16) -> WndProcResult {
        match ctrl_id {
            IDC_CMB_SORT_BY => {
                if notify_code == CBN_SELCHANGE || notify_code == BN_CLICKED {
                    let next_idx = match self.sort_order {
                        ProgramSortOrder::Name => 1,
                        ProgramSortOrder::Size => 2,
                        ProgramSortOrder::FrequencyOfUse => 3,
                        ProgramSortOrder::DateLastUsed => 0,
                    };
                    self.sort_order = ProgramSortOrder::from_index(next_idx);
                    self.sort_programs();
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            IDC_BTN_SUPPORT_INFO | IDM_FILE_SUPPORT_INFO => {
                if self.selected_program().is_some() {
                    self.open_dialog(AppwizActiveDialog::SupportInfo);
                }
                WndProcResult::Handled
            }
            IDC_BTN_REMOVE | IDM_FILE_REMOVE => {
                self.begin_program_action(PendingActionKind::Remove);
                WndProcResult::Handled
            }
            IDC_BTN_CHANGE | IDM_FILE_CHANGE => {
                self.begin_program_action(PendingActionKind::Change);
                WndProcResult::Handled
            }
            IDC_BTN_CHANGE_REMOVE | IDM_FILE_CHANGE_REMOVE => {
                self.begin_program_action(PendingActionKind::Remove);
                WndProcResult::Handled
            }
            IDM_FILE_REPAIR => {
                self.begin_program_action(PendingActionKind::Repair);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_add_new_command(&mut self, ctrl_id: u32) -> WndProcResult {
        match ctrl_id {
            IDC_BTN_CD_FLOPPY => {
                self.open_dialog(AppwizActiveDialog::InstallWizard);
                WndProcResult::Handled
            }
            IDC_BTN_WINDOWS_UPDATE => {
                self.windows_update_launches += 1;
                self.status_message = "Checking Windows Update for new programs and updates.".to_string();
                self.dialog_tree
                    .set_dlg_item_text(IDC_ADD_STATUS_TEXT, self.status_message.clone());
                WndProcResult::Handled
            }
            IDC_BTN_ADD_FROM_NETWORK => {
                if let Some(net_app) = self.network_programs.get(self.selected_network_index).cloned()
                {
                    let already_installed = self
                        .programs
                        .iter()
                        .any(|p| p.display_name == net_app.name);
                    if !already_installed {
                        self.programs.push(InstalledProgram {
                            id: format!("net-{}", self.programs.len() + 1),
                            display_name: net_app.name.clone(),
                            publisher: net_app.publisher.clone(),
                            display_version: net_app.version.clone(),
                            estimated_size_kb: net_app.size_kb,
                            usage: UsageFrequency::Occasionally,
                            last_used_date: "12/14/2026".to_string(),
                            uninstall_string: format!("msiexec /x {{{}}}", net_app.name),
                            modify_path: Some(format!("msiexec /i {{{}}}", net_app.name)),
                            help_link: "http://intranet/software".to_string(),
                            contact: "IT Helpdesk".to_string(),
                            support_info: net_app.source_unc.clone(),
                            update_info: "Managed by Group Policy".to_string(),
                            comments: "Installed from Active Directory network share.".to_string(),
                            is_update: false,
                            can_repair: true,
                        });
                        self.install_count += 1;
                        self.sort_programs();
                        self.status_message = format!("Installed {} from network.", net_app.name);
                    } else {
                        self.status_message = format!("{} is already installed.", net_app.name);
                    }
                    self.dialog_tree
                        .set_dlg_item_text(IDC_ADD_STATUS_TEXT, self.status_message.clone());
                }
                WndProcResult::Handled
            }
            IDC_BTN_NETWORK_REFRESH => {
                self.refresh_count += 1;
                self.status_message = format!(
                    "Found {} published network programs.",
                    self.network_programs.len()
                );
                self.dialog_tree
                    .set_dlg_item_text(IDC_ADD_STATUS_TEXT, self.status_message.clone());
                WndProcResult::Handled
            }
            IDC_ADD_BTN_CLOSE | IDCANCEL | IDOK => {
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_win_components_command(&mut self, ctrl_id: u32) -> WndProcResult {
        match ctrl_id {
            IDC_WCOMP_BTN_DETAILS => {
                if let Some(comp) = self.components.get(self.selected_component_index) {
                    self.status_message = if comp.has_details {
                        format!(
                            "{}: {} ({:.1} MB)",
                            comp.name,
                            comp.description,
                            comp.size_tenth_mb as f64 / 10.0
                        )
                    } else {
                        format!("{} has no subcomponents.", comp.name)
                    };
                    self.dialog_tree
                        .set_dlg_item_text(IDC_WCOMP_DESC_TEXT, self.status_message.clone());
                }
                WndProcResult::Handled
            }
            IDC_WCOMP_BTN_NEXT | IDOK => {
                let mut changed = 0usize;
                for c in &mut self.components {
                    if c.installed != c.pending_checked {
                        c.installed = c.pending_checked;
                        changed += 1;
                    }
                }
                self.component_apply_count += 1;
                self.status_message = format!(
                    "Windows Components Wizard completed ({} component change(s) applied).",
                    changed
                );
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                WndProcResult::Handled
            }
            IDCANCEL => {
                for c in &mut self.components {
                    c.pending_checked = c.installed;
                }
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_program_access_command(&mut self, ctrl_id: u32) -> WndProcResult {
        match ctrl_id {
            IDC_SPAD_MICROSOFT => {
                self.pending_access = ProgramAccessConfig {
                    preset: AccessPreset::MicrosoftWindows,
                    web_browser: "Internet Explorer".to_string(),
                    email_program: "Outlook Express".to_string(),
                    media_player: "Windows Media Player".to_string(),
                    instant_messaging: "Windows Messenger".to_string(),
                    java_vm: "Microsoft Virtual Machine".to_string(),
                    enable_microsoft_access: true,
                };
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_SPAD_NON_MICROSOFT => {
                self.pending_access = ProgramAccessConfig {
                    preset: AccessPreset::NonMicrosoft,
                    web_browser: "Mozilla Firefox".to_string(),
                    email_program: "Mozilla Thunderbird".to_string(),
                    media_player: "VLC media player".to_string(),
                    instant_messaging: "Pidgin".to_string(),
                    java_vm: "Sun Java Runtime Environment".to_string(),
                    enable_microsoft_access: false,
                };
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_SPAD_CUSTOM => {
                self.pending_access.preset = AccessPreset::Custom;
                self.sync_controls();
                WndProcResult::Handled
            }
            IDC_SPAD_CHK_ENABLE_ACCESS => {
                self.pending_access.enable_microsoft_access =
                    !self.pending_access.enable_microsoft_access;
                self.pending_access.preset = AccessPreset::Custom;
                self.sync_controls();
                WndProcResult::Handled
            }
            IDOK => {
                self.access_config = self.pending_access.clone();
                self.status_message = format!(
                    "Saved Program Access and Defaults ({:?}).",
                    self.access_config.preset
                );
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.pending_access = self.access_config.clone();
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_support_info_command(&mut self, ctrl_id: u32) -> WndProcResult {
        match ctrl_id {
            IDC_SUPP_BTN_REPAIR => {
                self.begin_program_action(PendingActionKind::Repair);
                WndProcResult::Handled
            }
            IDOK | IDCANCEL => {
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_uninstall_command(&mut self, ctrl_id: u32) -> WndProcResult {
        match ctrl_id {
            IDOK => {
                if let Some(state) = &mut self.uninstall_state {
                    if !state.in_progress && !state.completed {
                        state.in_progress = true;
                        state.progress_percent = 25;
                        self.sync_controls();
                    } else if state.completed {
                        self.uninstall_state = None;
                        self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                    }
                } else {
                    self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                }
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.uninstall_state = None;
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_install_wizard_command(&mut self, ctrl_id: u32) -> WndProcResult {
        match ctrl_id {
            IDC_INST_BTN_BROWSE => {
                self.install_wizard_path = "D:\\Setup\\installer.exe".to_string();
                self.dialog_tree
                    .set_dlg_item_text(IDC_INST_PATH_EDIT, self.install_wizard_path.clone());
                self.dialog_tree.set_dlg_item_text(
                    IDC_INST_STATUS,
                    "Selected D:\\Setup\\installer.exe from CD-ROM.",
                );
                WndProcResult::Handled
            }
            IDOK => {
                let trimmed = self.install_wizard_path.trim().to_string();
                if trimmed.is_empty() {
                    self.dialog_tree.set_dlg_item_text(
                        IDC_INST_STATUS,
                        "Please enter a valid path to an installation program.",
                    );
                    return WndProcResult::Handled;
                }
                let exe_name = trimmed
                    .rsplit(['\\', '/'])
                    .next()
                    .unwrap_or("Program")
                    .trim_end_matches(".exe")
                    .to_string();
                let display = format!("Installed Application ({})", exe_name);
                self.programs.push(InstalledProgram {
                    id: format!("cd-{}", self.programs.len() + 1),
                    display_name: display.clone(),
                    publisher: "Local Media Installer".to_string(),
                    display_version: "1.0.0".to_string(),
                    estimated_size_kb: 18_432,
                    usage: UsageFrequency::Occasionally,
                    last_used_date: "12/14/2026".to_string(),
                    uninstall_string: format!("\"{}\" /uninstall", trimmed),
                    modify_path: None,
                    help_link: "".to_string(),
                    contact: "".to_string(),
                    support_info: trimmed.clone(),
                    update_info: "".to_string(),
                    comments: "Installed via Add New Programs wizard.".to_string(),
                    is_update: false,
                    can_repair: false,
                });
                self.install_count += 1;
                self.sort_programs();
                self.status_message = format!("Installed {} from {}.", display, trimmed);
                self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.open_dialog(AppwizActiveDialog::AddNewPrograms);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn begin_program_action(&mut self, action: PendingActionKind) {
        let Some(prog) = self.selected_program().cloned() else {
            return;
        };
        let command_line = match action {
            PendingActionKind::Remove => prog.uninstall_string.clone(),
            PendingActionKind::Change => prog
                .modify_path
                .clone()
                .unwrap_or_else(|| prog.uninstall_string.clone()),
            PendingActionKind::Repair => format!("msiexec /f {{{}}}", prog.id),
        };
        self.uninstall_state = Some(UninstallState {
            program_id: prog.id,
            program_name: prog.display_name,
            command_line,
            action,
            in_progress: false,
            progress_percent: 0,
            completed: false,
        });
        self.open_dialog(AppwizActiveDialog::UninstallConfirm);
    }

    pub fn finish_uninstall(&mut self) {
        if self.active_dialog != AppwizActiveDialog::UninstallConfirm {
            return;
        }
        if let Some(state) = &mut self.uninstall_state {
            if !state.in_progress && !state.completed {
                state.in_progress = true;
            }
        }
        for _ in 0..5 {
            self.wm_timer(1);
            if self
                .uninstall_state
                .as_ref()
                .map(|s| s.completed)
                .unwrap_or(true)
            {
                break;
            }
        }
    }

    pub fn wm_notify(&mut self, ctrl_id: u32, code: i32, item_index: i32) -> WndProcResult {
        if item_index < 0 && code != PSN_APPLY && code != PSN_RESET {
            return WndProcResult::Unhandled;
        }
        match (self.active_dialog, ctrl_id, code) {
            (AppwizActiveDialog::ChangeRemoveMain, IDC_ARP_LISTVIEW, LVN_ITEMCHANGED) => {
                let visible = self.visible_program_indices();
                let idx = item_index as usize;
                if idx < visible.len() {
                    self.selected_visible_index = idx;
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (AppwizActiveDialog::ChangeRemoveMain, IDC_ARP_LISTVIEW, NM_DBLCLK) => {
                let visible = self.visible_program_indices();
                let idx = item_index as usize;
                if idx < visible.len() {
                    self.selected_visible_index = idx;
                    self.begin_program_action(PendingActionKind::Remove);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (AppwizActiveDialog::AddNewPrograms, IDC_ADD_NETWORK_LIST, LVN_ITEMCHANGED) => {
                let idx = item_index as usize;
                if idx < self.network_programs.len() {
                    self.selected_network_index = idx;
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (AppwizActiveDialog::WindowsComponents, IDC_WCOMP_LIST, LVN_ITEMCHANGED) => {
                let idx = item_index as usize;
                if idx < self.components.len() {
                    self.selected_component_index = idx;
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (AppwizActiveDialog::WindowsComponents, IDC_WCOMP_LIST, NM_CLICK) => {
                if self.toggle_component(item_index as usize) {
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (_, _, PSN_APPLY) => {
                self.wm_command(IDOK as usize, 0)
            }
            (_, _, PSN_RESET) => {
                self.wm_command(IDCANCEL as usize, 0)
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_timer(&mut self, _timer_id: u32) -> WndProcResult {
        if self.active_dialog != AppwizActiveDialog::UninstallConfirm {
            return WndProcResult::Unhandled;
        }
        let mut completed_action: Option<(String, String, PendingActionKind)> = None;
        if let Some(state) = &mut self.uninstall_state {
            if state.in_progress && !state.completed {
                state.progress_percent = state.progress_percent.saturating_add(25).min(100);
                if state.progress_percent >= 100 {
                    state.in_progress = false;
                    state.completed = true;
                    completed_action = Some((
                        state.program_id.clone(),
                        state.program_name.clone(),
                        state.action,
                    ));
                }
            }
        }
        if let Some((prog_id, prog_name, action)) = completed_action {
            match action {
                PendingActionKind::Remove => {
                    self.programs.retain(|p| p.id != prog_id);
                    self.uninstall_count += 1;
                    self.status_message = format!("Removed {}.", prog_name);
                    let visible_len = self.visible_program_indices().len();
                    if visible_len == 0 {
                        self.selected_visible_index = 0;
                    } else if self.selected_visible_index >= visible_len {
                        self.selected_visible_index = visible_len - 1;
                    }
                }
                PendingActionKind::Repair => {
                    self.repair_count += 1;
                    self.status_message = format!("Repaired {}.", prog_name);
                }
                PendingActionKind::Change => {
                    self.status_message = format!("Modified installation of {}.", prog_name);
                }
            }
        }
        self.sync_controls();
        WndProcResult::Handled
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> WndProcResult {
        if width <= 0 || height <= 0 {
            return WndProcResult::Unhandled;
        }
        self.dialog_tree.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        if self.active_dialog == AppwizActiveDialog::ChangeRemoveMain {
            let nav_w = 136;
            let margin = 10;
            let status_h = 22;
            let footer_h = 74;
            let list_x = nav_w + margin;
            let list_y = 38;
            let list_w = (width - list_x - margin).max(120);
            let list_h = (height - list_y - footer_h - status_h).max(64);

            for child in &mut self.dialog_tree.children {
                match child.control_id {
                    IDC_ARP_LISTVIEW => {
                        child.rect = PxRect {
                            x: list_x,
                            y: list_y,
                            w: list_w,
                            h: list_h,
                        };
                    }
                    IDC_SEL_PROGRAM_NAME => {
                        child.rect.x = list_x;
                        child.rect.y = list_y + list_h + 6;
                        child.rect.w = (list_w - 140).max(80);
                    }
                    IDC_SEL_SIZE_INFO => {
                        child.rect.x = list_x + list_w - 134;
                        child.rect.y = list_y + list_h + 6;
                        child.rect.w = 134;
                    }
                    IDC_SEL_USAGE_INFO => {
                        child.rect.x = list_x;
                        child.rect.y = list_y + list_h + 22;
                        child.rect.w = list_w;
                    }
                    IDC_BTN_SUPPORT_INFO => {
                        child.rect.x = list_x;
                        child.rect.y = list_y + list_h + 40;
                    }
                    IDC_BTN_CHANGE => {
                        child.rect.x = (list_x + list_w - 280).max(list_x + 190);
                        child.rect.y = list_y + list_h + 40;
                    }
                    IDC_BTN_REMOVE => {
                        child.rect.x = (list_x + list_w - 194).max(list_x + 250);
                        child.rect.y = list_y + list_h + 40;
                    }
                    IDC_BTN_CHANGE_REMOVE => {
                        child.rect.x = (list_x + list_w - 106).max(list_x + 310);
                        child.rect.y = list_y + list_h + 40;
                    }
                    IDC_ARP_STATUSBAR => {
                        child.rect = PxRect {
                            x: 0,
                            y: height - status_h,
                            w: width,
                            h: status_h,
                        };
                    }
                    _ => {}
                }
            }
        }
        WndProcResult::Handled
    }

    pub fn wm_close(&mut self) -> WndProcResult {
        if self.active_dialog == AppwizActiveDialog::ChangeRemoveMain {
            self.closed = true;
            WndProcResult::CloseRequested
        } else {
            self.uninstall_state = None;
            self.open_dialog(AppwizActiveDialog::ChangeRemoveMain);
            WndProcResult::Handled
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

    fn set_control_enabled(&mut self, control_id: u32, enabled: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.enabled = enabled;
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

    pub fn sync_controls(&mut self) {
        match self.active_dialog {
            AppwizActiveDialog::ChangeRemoveMain => {
                let visible_count = self.visible_program_indices().len();
                self.set_control_checked(IDC_CHK_SHOW_UPDATES, self.show_updates);
                self.dialog_tree
                    .set_dlg_item_text(IDC_CMB_SORT_BY, self.sort_order.label());

                if let Some(prog) = self.selected_program().cloned() {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SEL_PROGRAM_NAME, prog.display_name.clone());
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SEL_SIZE_INFO,
                        format!("Size  {}", prog.size_mb_text()),
                    );
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SEL_USAGE_INFO,
                        format!(
                            "Used  {}   Last Used On  {}",
                            prog.usage.label(),
                            prog.last_used_date
                        ),
                    );
                    let split = prog.has_separate_change_remove();
                    self.set_control_visible(IDC_BTN_CHANGE, split);
                    self.set_control_visible(IDC_BTN_REMOVE, split);
                    self.set_control_visible(IDC_BTN_CHANGE_REMOVE, !split);
                    self.set_control_enabled(IDC_BTN_SUPPORT_INFO, true);
                    self.set_control_enabled(IDC_BTN_CHANGE, split);
                    self.set_control_enabled(IDC_BTN_REMOVE, split);
                    self.set_control_enabled(IDC_BTN_CHANGE_REMOVE, !split);
                } else {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SEL_PROGRAM_NAME, "No programs installed");
                    self.dialog_tree.set_dlg_item_text(IDC_SEL_SIZE_INFO, "");
                    self.dialog_tree.set_dlg_item_text(IDC_SEL_USAGE_INFO, "");
                    self.set_control_enabled(IDC_BTN_SUPPORT_INFO, false);
                    self.set_control_enabled(IDC_BTN_CHANGE, false);
                    self.set_control_enabled(IDC_BTN_REMOVE, false);
                    self.set_control_enabled(IDC_BTN_CHANGE_REMOVE, false);
                }

                let status = if self.status_message.is_empty() {
                    format!(
                        "{} installed program(s) shown  |  Sort: {}",
                        visible_count,
                        self.sort_order.label()
                    )
                } else {
                    self.status_message.clone()
                };
                self.dialog_tree
                    .set_dlg_item_text(IDC_ARP_STATUSBAR, status);
            }
            AppwizActiveDialog::AddNewPrograms => {
                if !self.status_message.is_empty() {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_ADD_STATUS_TEXT, self.status_message.clone());
                }
            }
            AppwizActiveDialog::WindowsComponents => {
                let req_tenth = self.total_component_required_tenth_mb();
                self.dialog_tree.set_dlg_item_text(
                    IDC_WCOMP_SPACE_REQ,
                    format!(
                        "Total disk space required: {}.{} MB",
                        req_tenth / 10,
                        req_tenth % 10
                    ),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_WCOMP_SPACE_AVAIL,
                    format!("Space available on disk: {}.0 MB", self.disk_available_mb),
                );
                if let Some(comp) = self.components.get(self.selected_component_index) {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_WCOMP_DESC_TEXT, comp.description);
                    self.set_control_enabled(IDC_WCOMP_BTN_DETAILS, comp.has_details);
                }
            }
            AppwizActiveDialog::ProgramAccessDefaults => {
                let preset = self.pending_access.preset;
                self.set_control_checked(
                    IDC_SPAD_MICROSOFT,
                    preset == AccessPreset::MicrosoftWindows,
                );
                self.set_control_checked(
                    IDC_SPAD_NON_MICROSOFT,
                    preset == AccessPreset::NonMicrosoft,
                );
                self.set_control_checked(IDC_SPAD_CUSTOM, preset == AccessPreset::Custom);

                let custom_enabled = preset == AccessPreset::Custom;
                self.set_control_enabled(IDC_SPAD_BROWSER_COMBO, custom_enabled);
                self.set_control_enabled(IDC_SPAD_EMAIL_COMBO, custom_enabled);
                self.set_control_enabled(IDC_SPAD_MEDIA_COMBO, custom_enabled);
                self.set_control_enabled(IDC_SPAD_IM_COMBO, custom_enabled);
                self.set_control_enabled(IDC_SPAD_JVM_COMBO, custom_enabled);
                self.set_control_checked(
                    IDC_SPAD_CHK_ENABLE_ACCESS,
                    self.pending_access.enable_microsoft_access,
                );

                self.dialog_tree.set_dlg_item_text(
                    IDC_SPAD_BROWSER_COMBO,
                    self.pending_access.web_browser.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SPAD_EMAIL_COMBO,
                    self.pending_access.email_program.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SPAD_MEDIA_COMBO,
                    self.pending_access.media_player.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SPAD_IM_COMBO,
                    self.pending_access.instant_messaging.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SPAD_JVM_COMBO,
                    self.pending_access.java_vm.clone(),
                );
            }
            AppwizActiveDialog::SupportInfo => {
                if let Some(prog) = self.selected_program().cloned() {
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SUPP_HEADER,
                        format!(
                            "The following information can be used to get technical support for {}.",
                            prog.display_name
                        ),
                    );
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SUPP_PUBLISHER, prog.publisher);
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SUPP_VERSION, prog.display_version);
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SUPP_CONTACT, prog.contact);
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SUPP_SUPPORT_INFO, prog.support_info);
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SUPP_HELP_LINK, prog.help_link);
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SUPP_UPDATE_INFO, prog.update_info);
                    self.dialog_tree
                        .set_dlg_item_text(IDC_SUPP_COMMENTS, prog.comments);
                    self.set_control_enabled(IDC_SUPP_BTN_REPAIR, prog.can_repair);
                }
            }
            AppwizActiveDialog::UninstallConfirm => {
                if let Some(state) = self.uninstall_state.clone() {
                    let verb = match state.action {
                        PendingActionKind::Remove => "remove",
                        PendingActionKind::Change => "modify",
                        PendingActionKind::Repair => "repair",
                    };
                    let prompt = if state.completed {
                        format!("Completed {} of {}.", verb, state.program_name)
                    } else if state.in_progress {
                        format!(
                            "Please wait while Windows runs {} for {} ({}%)...",
                            verb, state.program_name, state.progress_percent
                        )
                    } else {
                        format!(
                            "Are you sure you want to {} {} on your computer?",
                            verb, state.program_name
                        )
                    };
                    self.dialog_tree
                        .set_dlg_item_text(IDC_UNINST_PROMPT, prompt);
                    self.dialog_tree
                        .set_dlg_item_text(IDC_UNINST_DETAIL, state.command_line);
                    self.dialog_tree.set_dlg_item_text(
                        IDOK,
                        if state.completed {
                            "&Close"
                        } else if state.in_progress {
                            "Working..."
                        } else {
                            "&Yes"
                        },
                    );
                    self.set_control_enabled(IDOK, !state.in_progress);
                    self.set_control_enabled(IDCANCEL, !state.in_progress && !state.completed);
                }
            }
            AppwizActiveDialog::InstallWizard => {
                self.dialog_tree
                    .set_dlg_item_text(IDC_INST_PATH_EDIT, self.install_wizard_path.clone());
            }
        }
    }

    /// Renders the active `appwiz.cpl` dialog tree to an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, XP_DIALOG_BG_RGBA);
        let w = width as usize;
        let h = height as usize;

        match self.active_dialog {
            AppwizActiveDialog::ChangeRemoveMain => {
                // Draw XP left blue navigation rail behind the 4 category buttons
                let rail_rect = PxRect {
                    x: 0,
                    y: 0,
                    w: 136.min(width as i32),
                    h: (height as i32 - 22).max(0),
                };
                fill_rect(&mut buf, w, h, rail_rect, XP_NAV_RAIL_BG_RGBA);
                for nav_id in [
                    IDC_NAV_CHANGE_REMOVE,
                    IDC_NAV_ADD_NEW,
                    IDC_NAV_WIN_COMPONENTS,
                    IDC_NAV_PROGRAM_ACCESS,
                ] {
                    if let Some(btn) = self
                        .dialog_tree
                        .children
                        .iter()
                        .find(|c| c.control_id == nav_id)
                    {
                        let bg = if nav_id == IDC_NAV_CHANGE_REMOVE {
                            XP_NAV_SELECTED_BG_RGBA
                        } else {
                            [0x86, 0xA2, 0xDA, 0xFF]
                        };
                        fill_rect(&mut buf, w, h, btn.rect, bg);
                        draw_border(&mut buf, w, h, btn.rect, [0x3D, 0x5C, 0x99, 0xFF]);
                        let clean = btn.text.replace('&', "");
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            btn.rect.x + 6,
                            btn.rect.y + 12,
                            &clean,
                            [0x10, 0x20, 0x40, 0xFF],
                            TextStyle::regular(11.0),
                            btn.rect.x + btn.rect.w - 4,
                        );
                    }
                }

                // Render installed programs inside IDC_ARP_LISTVIEW
                if let Some(lv) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_ARP_LISTVIEW)
                {
                    let r = lv.rect;
                    let header_h = 20;
                    let row_h = 20;
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 1,
                            y: r.y + 1,
                            w: (r.w - 2).max(0),
                            h: header_h,
                        },
                        XP_LIST_HEADER_BG_RGBA,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 6,
                        r.y + 4,
                        "Program Name                                   Size",
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                    let visible = self.visible_program_indices();
                    for (vis_idx, &prog_idx) in visible.iter().enumerate() {
                        let ry = r.y + 1 + header_h + (vis_idx as i32) * row_h;
                        if ry + row_h >= r.y + r.h {
                            break;
                        }
                        let selected = vis_idx == self.selected_visible_index;
                        if selected {
                            fill_rect(
                                &mut buf,
                                w,
                                h,
                                PxRect {
                                    x: r.x + 2,
                                    y: ry,
                                    w: (r.w - 4).max(0),
                                    h: row_h,
                                },
                                XP_LIST_SELECTED_BG_RGBA,
                            );
                        }
                        let prog = &self.programs[prog_idx];
                        let line = format!("{}  ({})", prog.display_name, prog.size_mb_text());
                        let fg = if selected {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            [0x00, 0x00, 0x00, 0xFF]
                        };
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 6,
                            ry + 4,
                            &line,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 6,
                        );
                    }
                }
            }
            AppwizActiveDialog::WindowsComponents => {
                if let Some(lv) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_WCOMP_LIST)
                {
                    let r = lv.rect;
                    let row_h = 18;
                    for (idx, comp) in self.components.iter().enumerate() {
                        let ry = r.y + 4 + (idx as i32) * row_h;
                        if ry + row_h >= r.y + r.h {
                            break;
                        }
                        let selected = idx == self.selected_component_index;
                        if selected {
                            fill_rect(
                                &mut buf,
                                w,
                                h,
                                PxRect {
                                    x: r.x + 2,
                                    y: ry,
                                    w: (r.w - 4).max(0),
                                    h: row_h,
                                },
                                XP_LIST_SELECTED_BG_RGBA,
                            );
                        }
                        let mark = if comp.pending_checked { "[x]" } else { "[ ]" };
                        let line = format!(
                            "{} {} ({}.{} MB)",
                            mark,
                            comp.name,
                            comp.size_tenth_mb / 10,
                            comp.size_tenth_mb % 10
                        );
                        let fg = if selected {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            [0x00, 0x00, 0x00, 0xFF]
                        };
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 6,
                            ry + 3,
                            &line,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 6,
                        );
                    }
                }
            }
            AppwizActiveDialog::UninstallConfirm => {
                if let (Some(bar), Some(state)) = (
                    self.dialog_tree
                        .children
                        .iter()
                        .find(|c| c.control_id == IDC_UNINST_PROGRESS),
                    &self.uninstall_state,
                ) {
                    let r = bar.rect;
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_border(&mut buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
                    let fill_w = ((r.w - 4).max(0) * state.progress_percent as i32) / 100;
                    if fill_w > 0 {
                        fill_rect(
                            &mut buf,
                            w,
                            h,
                            PxRect {
                                x: r.x + 2,
                                y: r.y + 2,
                                w: fill_w,
                                h: (r.h - 4).max(1),
                            },
                            [0x28, 0xC2, 0x3A, 0xFF],
                        );
                    }
                }
            }
            _ => {}
        }

        // Overlay checkboxes and radio buttons with live checked state
        for c in &self.dialog_tree.children {
            if !c.visible || c.class_name != "BUTTON" {
                continue;
            }
            let kind = c.style & 0x000F;
            if kind == BS_AUTOCHECKBOX || kind == BS_AUTORADIOBUTTON {
                fill_rect(&mut buf, w, h, c.rect, XP_DIALOG_BG_RGBA);
                let bx = PxRect {
                    x: c.rect.x,
                    y: c.rect.y + 1,
                    w: 12,
                    h: 12,
                };
                fill_rect(&mut buf, w, h, bx, [0xFF, 0xFF, 0xFF, 0xFF]);
                draw_border(&mut buf, w, h, bx, [0x1C, 0x51, 0x80, 0xFF]);
                if c.checked {
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: bx.x + 3,
                            y: bx.y + 3,
                            w: 6,
                            h: 6,
                        },
                        [0x21, 0xA1, 0x21, 0xFF],
                    );
                }
                let clean = c.text.replace('&', "");
                let fg = if c.enabled {
                    [0x00, 0x00, 0x00, 0xFF]
                } else {
                    [0x80, 0x80, 0x80, 0xFF]
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    c.rect.x + 17,
                    c.rect.y + 1,
                    &clean,
                    fg,
                    TextStyle::regular(11.0),
                    c.rect.x + c.rect.w,
                );
            }
        }

        buf
    }

    /// Handles left mouse clicks on navigation rail buttons, program/component lists, checkboxes, and buttons.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> WndProcResult {
        let hit = self
            .dialog_tree
            .children
            .iter()
            .rev()
            .find(|c| {
                if !c.visible || !c.enabled {
                    return false;
                }
                if c.class_name == "BUTTON" && (c.style & 0x000F) == BS_GROUPBOX {
                    return false;
                }
                if c.class_name == "STATIC" {
                    return false;
                }
                let r = if c.class_name == "COMBOBOX" {
                    PxRect {
                        x: c.rect.x,
                        y: c.rect.y,
                        w: c.rect.w,
                        h: 20,
                    }
                } else {
                    c.rect
                };
                r.contains(x, y)
            })
            .map(|c| (c.control_id, c.class_name, c.rect));

        let Some((cid, class_name, rect)) = hit else {
            return WndProcResult::Unhandled;
        };

        match cid {
            IDC_ARP_LISTVIEW => {
                let header_h = 20;
                let row = ((y - (rect.y + 1 + header_h)).max(0) / 20) as i32;
                self.wm_notify(IDC_ARP_LISTVIEW, LVN_ITEMCHANGED, row)
            }
            IDC_WCOMP_LIST => {
                let row = ((y - (rect.y + 4)).max(0) / 18) as usize;
                if row < self.components.len() {
                    self.selected_component_index = row;
                    if x <= rect.x + 24 {
                        self.components[row].pending_checked =
                            !self.components[row].pending_checked;
                    }
                    self.sync_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Handled
            }
            IDC_CMB_SORT_BY if class_name == "COMBOBOX" => {
                let wp = ((CBN_SELCHANGE as usize) << 16) | (cid as usize);
                self.wm_command(wp, 0)
            }
            _ => self.wm_command(cid as usize, 0),
        }
    }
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

// ============================================================================
// Authentic Default Windows XP SP3 Data
// ============================================================================

fn default_installed_programs() -> Vec<InstalledProgram> {
    vec![
        InstalledProgram {
            id: "7zip-9.20".to_string(),
            display_name: "7-Zip 9.20".to_string(),
            publisher: "Igor Pavlov".to_string(),
            display_version: "9.20".to_string(),
            estimated_size_kb: 4_520,
            usage: UsageFrequency::Frequently,
            last_used_date: "12/14/2026".to_string(),
            uninstall_string: "C:\\Program Files\\7-Zip\\Uninstall.exe".to_string(),
            modify_path: None,
            help_link: "http://www.7-zip.org/".to_string(),
            contact: "Igor Pavlov".to_string(),
            support_info: "http://www.7-zip.org/support.html".to_string(),
            update_info: "http://www.7-zip.org/download.html".to_string(),
            comments: "File archiver with high compression ratio.".to_string(),
            is_update: false,
            can_repair: false,
        },
        InstalledProgram {
            id: "adobe-reader-9".to_string(),
            display_name: "Adobe Reader 9.5".to_string(),
            publisher: "Adobe Systems Incorporated".to_string(),
            display_version: "9.5.0".to_string(),
            estimated_size_kb: 118_784,
            usage: UsageFrequency::Occasionally,
            last_used_date: "12/10/2026".to_string(),
            uninstall_string: "MsiExec.exe /I{AC76BA86-7AD7-1033-7B44-A95000000001}".to_string(),
            modify_path: Some("MsiExec.exe /I{AC76BA86-7AD7-1033-7B44-A95000000001}".to_string()),
            help_link: "http://www.adobe.com/support/".to_string(),
            contact: "Adobe Support".to_string(),
            support_info: "http://www.adobe.com/products/reader/".to_string(),
            update_info: "http://www.adobe.com/downloads/updates/".to_string(),
            comments: "PDF document viewer.".to_string(),
            is_update: false,
            can_repair: true,
        },
        InstalledProgram {
            id: "firefox-3.6".to_string(),
            display_name: "Mozilla Firefox (3.6.28)".to_string(),
            publisher: "Mozilla".to_string(),
            display_version: "3.6.28".to_string(),
            estimated_size_kb: 31_744,
            usage: UsageFrequency::Frequently,
            last_used_date: "12/14/2026".to_string(),
            uninstall_string: "C:\\Program Files\\Mozilla Firefox\\uninstall\\helper.exe".to_string(),
            modify_path: None,
            help_link: "http://support.mozilla.com/".to_string(),
            contact: "Mozilla Corporation".to_string(),
            support_info: "http://www.mozilla.com/".to_string(),
            update_info: "http://www.mozilla.com/firefox/".to_string(),
            comments: "Mozilla Firefox Web Browser.".to_string(),
            is_update: false,
            can_repair: false,
        },
        InstalledProgram {
            id: "ms-office-2003".to_string(),
            display_name: "Microsoft Office Professional Edition 2003".to_string(),
            publisher: "Microsoft Corporation".to_string(),
            display_version: "11.0.8173.0".to_string(),
            estimated_size_kb: 398_336,
            usage: UsageFrequency::Frequently,
            last_used_date: "12/13/2026".to_string(),
            uninstall_string: "MsiExec.exe /X{90110409-6000-11D3-8CFE-0150048383C9}".to_string(),
            modify_path: Some("MsiExec.exe /I{90110409-6000-11D3-8CFE-0150048383C9}".to_string()),
            help_link: "http://support.microsoft.com/".to_string(),
            contact: "Microsoft Product Support Services".to_string(),
            support_info: "http://office.microsoft.com/".to_string(),
            update_info: "http://office.microsoft.com/officeupdate/".to_string(),
            comments: "Word, Excel, PowerPoint, Outlook, and Access.".to_string(),
            is_update: false,
            can_repair: true,
        },
        InstalledProgram {
            id: "vlc-1.1".to_string(),
            display_name: "VLC media player 1.1.11".to_string(),
            publisher: "VideoLAN".to_string(),
            display_version: "1.1.11".to_string(),
            estimated_size_kb: 73_728,
            usage: UsageFrequency::Rarely,
            last_used_date: "11/28/2026".to_string(),
            uninstall_string: "C:\\Program Files\\VideoLAN\\VLC\\uninstall.exe".to_string(),
            modify_path: None,
            help_link: "http://www.videolan.org/support/".to_string(),
            contact: "VideoLAN Team".to_string(),
            support_info: "http://www.videolan.org/vlc/".to_string(),
            update_info: "http://www.videolan.org/vlc/".to_string(),
            comments: "Cross-platform multimedia player.".to_string(),
            is_update: false,
            can_repair: false,
        },
        InstalledProgram {
            id: "kb958644".to_string(),
            display_name: "Security Update for Windows XP (KB958644)".to_string(),
            publisher: "Microsoft Corporation".to_string(),
            display_version: "1".to_string(),
            estimated_size_kb: 1_420,
            usage: UsageFrequency::Rarely,
            last_used_date: "12/01/2026".to_string(),
            uninstall_string: "C:\\WINDOWS\\$NtUninstallKB958644$\\spuninst\\spuninst.exe".to_string(),
            modify_path: None,
            help_link: "http://support.microsoft.com/kb/958644".to_string(),
            contact: "Microsoft Corporation".to_string(),
            support_info: "http://support.microsoft.com/".to_string(),
            update_info: "Windows Update".to_string(),
            comments: "Security update for Server service vulnerability.".to_string(),
            is_update: true,
            can_repair: false,
        },
        InstalledProgram {
            id: "winxp-sp3".to_string(),
            display_name: "Windows XP Service Pack 3".to_string(),
            publisher: "Microsoft Corporation".to_string(),
            display_version: "20080414.031525".to_string(),
            estimated_size_kb: 324_608,
            usage: UsageFrequency::Frequently,
            last_used_date: "12/14/2026".to_string(),
            uninstall_string: "C:\\WINDOWS\\$NtServicePackUninstall$\\spuninst\\spuninst.exe".to_string(),
            modify_path: None,
            help_link: "http://support.microsoft.com/".to_string(),
            contact: "Microsoft Corporation".to_string(),
            support_info: "http://www.microsoft.com/windows/".to_string(),
            update_info: "Windows Update".to_string(),
            comments: "Windows XP Service Pack 3 rollup.".to_string(),
            is_update: true,
            can_repair: false,
        },
    ]
}

fn default_network_programs() -> Vec<NetworkProgram> {
    vec![
        NetworkProgram {
            name: "PuTTY 0.60".to_string(),
            publisher: "Simon Tatham".to_string(),
            version: "0.60".to_string(),
            size_kb: 2_048,
            source_unc: "\\\\filesrv01\\software\\putty\\putty.msi".to_string(),
        },
        NetworkProgram {
            name: "Notepad++ 5.9.8".to_string(),
            publisher: "Don Ho".to_string(),
            version: "5.9.8".to_string(),
            size_kb: 11_264,
            source_unc: "\\\\filesrv01\\software\\npp\\npp.msi".to_string(),
        },
        NetworkProgram {
            name: "WinSCP 4.3.7".to_string(),
            publisher: "Martin Prikryl".to_string(),
            version: "4.3.7".to_string(),
            size_kb: 9_216,
            source_unc: "\\\\filesrv01\\software\\winscp\\winscp.msi".to_string(),
        },
    ]
}

fn default_windows_components() -> Vec<WindowsComponent> {
    vec![
        WindowsComponent {
            id: "accessories",
            name: "Accessories and Utilities",
            description: "Includes Windows Accessories and Utilities for your computer.",
            size_tenth_mb: 145,
            installed: true,
            pending_checked: true,
            has_details: true,
        },
        WindowsComponent {
            id: "fax",
            name: "Fax Services",
            description: "Enables faxes to be sent and received.",
            size_tenth_mb: 34,
            installed: false,
            pending_checked: false,
            has_details: false,
        },
        WindowsComponent {
            id: "indexing",
            name: "Indexing Service",
            description: "Speeds up file searches on your computer.",
            size_tenth_mb: 22,
            installed: false,
            pending_checked: false,
            has_details: false,
        },
        WindowsComponent {
            id: "ie",
            name: "Internet Explorer",
            description: "Adds or removes access to Internet Explorer from the Start menu and Desktop.",
            size_tenth_mb: 0,
            installed: true,
            pending_checked: true,
            has_details: false,
        },
        WindowsComponent {
            id: "iis",
            name: "Internet Information Services (IIS)",
            description: "Provides Web and FTP support, along with support for FrontPage transaction server and ASP.",
            size_tenth_mb: 168,
            installed: false,
            pending_checked: false,
            has_details: true,
        },
        WindowsComponent {
            id: "mgmt",
            name: "Management and Monitoring Tools",
            description: "Includes tools for monitoring and improving network performance.",
            size_tenth_mb: 18,
            installed: false,
            pending_checked: false,
            has_details: true,
        },
        WindowsComponent {
            id: "msmq",
            name: "Message Queuing",
            description: "Provides loosely coupled and reliable network communication services.",
            size_tenth_mb: 46,
            installed: false,
            pending_checked: false,
            has_details: true,
        },
        WindowsComponent {
            id: "netservices",
            name: "Networking Services",
            description: "Contains a variety of specialized, network-related services and protocols.",
            size_tenth_mb: 25,
            installed: true,
            pending_checked: true,
            has_details: true,
        },
        WindowsComponent {
            id: "oe",
            name: "Outlook Express",
            description: "Adds or removes access to Outlook Express from the Start menu and Desktop.",
            size_tenth_mb: 0,
            installed: true,
            pending_checked: true,
            has_details: false,
        },
        WindowsComponent {
            id: "wmp",
            name: "Windows Media Player",
            description: "Adds or removes access to Windows Media Player from the Start menu and Desktop.",
            size_tenth_mb: 0,
            installed: true,
            pending_checked: true,
            has_details: false,
        },
    ]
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
        assert_eq!(APPWIZ_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(APPWIZ_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_APPWIZ.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_APPWIZ_MAIN.controls.len(), 17);
        assert_eq!(DLG_ADD_NEW_PROGRAMS.controls.len(), 10);
        assert_eq!(DLG_WIN_COMPONENTS.controls.len(), 12);
        assert_eq!(DLG_PROGRAM_ACCESS.controls.len(), 18);
        assert_eq!(DLG_SUPPORT_INFO.controls.len(), 17);
        assert_eq!(DLG_UNINSTALL_CONFIRM.controls.len(), 5);
        assert_eq!(DLG_INSTALL_WIZARD.controls.len(), 7);

        assert_eq!(MENU_APPWIZ_MAIN.len(), 3);
        assert_eq!(MENU_FILE_ITEMS.len(), 9);
        assert_eq!(MENU_VIEW_ITEMS.len(), 7);
        assert_eq!(MENU_SORT_ITEMS.len(), 4);
        assert_eq!(MENU_PROGRAM_CONTEXT.len(), 6);
    }

    #[test]
    fn all_dialogs_instantiate_in_exact_hwnd_order() {
        let base_hwnd = 0x0003_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        for spec in APPWIZ_DIALOGS {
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
    fn show_updates_sorting_and_selection_dispatch() {
        let mut app = AppwizCplRecomp::new();
        // Default hides Windows updates (5 regular programs shown, 2 updates hidden)
        assert_eq!(app.visible_program_indices().len(), 5);
        assert_eq!(app.selected_program().unwrap().display_name, "7-Zip 9.20");

        // Toggle Show updates via Ctrl+U accelerator
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FCONTROL, VK_U),
            WndProcResult::Handled
        );
        assert!(app.show_updates);
        assert_eq!(app.visible_program_indices().len(), 7);

        // Sort by Size via menu command (Microsoft Office 2003 is largest)
        assert_eq!(
            app.wnd_proc(WM_COMMAND, IDM_SORT_SIZE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.sort_order, ProgramSortOrder::Size);
        assert_eq!(
            app.selected_program().unwrap().display_name,
            "Microsoft Office Professional Edition 2003"
        );
        // Office has separate Change and Remove buttons
        let btn_change = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_BTN_CHANGE)
            .unwrap();
        let btn_change_remove = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_BTN_CHANGE_REMOVE)
            .unwrap();
        assert!(btn_change.visible);
        assert!(!btn_change_remove.visible);

        // Select item 1 via WM_NOTIFY LVN_ITEMCHANGED
        assert_eq!(
            app.wnd_proc(
                WM_NOTIFY,
                IDC_ARP_LISTVIEW as usize,
                make_notify_lparam(LVN_ITEMCHANGED, 1)
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            app.selected_program().unwrap().display_name,
            "Windows XP Service Pack 3"
        );
    }

    #[test]
    fn support_info_repair_and_uninstall_flow() {
        let mut app = AppwizCplRecomp::new();
        // Select Adobe Reader 9.5 (index 1 alphabetically)
        assert_eq!(
            app.wm_notify(IDC_ARP_LISTVIEW, LVN_ITEMCHANGED, 1),
            WndProcResult::Handled
        );
        assert_eq!(app.selected_program().unwrap().display_name, "Adobe Reader 9.5");

        // Open Support Info via Alt+Enter accelerator
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FALT, VK_RETURN),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, AppwizActiveDialog::SupportInfo);
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDC_SUPP_PUBLISHER),
            Some("Adobe Systems Incorporated")
        );

        // Trigger Repair from Support Info and complete via timer
        assert_eq!(
            app.wm_command(IDC_SUPP_BTN_REPAIR as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, AppwizActiveDialog::UninstallConfirm);
        app.finish_uninstall();
        assert_eq!(app.repair_count, 1);
        assert_eq!(app.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(app.active_dialog, AppwizActiveDialog::ChangeRemoveMain);

        // Now uninstall Adobe Reader 9.5 via Delete accelerator
        assert_eq!(
            app.dispatch_accel(FVIRTKEY, VK_DELETE),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, AppwizActiveDialog::UninstallConfirm);
        assert_eq!(app.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        app.finish_uninstall();
        assert_eq!(app.uninstall_count, 1);
        assert_eq!(app.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(app.active_dialog, AppwizActiveDialog::ChangeRemoveMain);
        assert!(!app
            .programs
            .iter()
            .any(|p| p.display_name == "Adobe Reader 9.5"));
    }

    #[test]
    fn add_new_programs_network_and_cd_wizard_install() {
        let mut app = AppwizCplRecomp::new();
        let initial_count = app.programs.len();

        // Switch to Add New Programs via Ctrl+2
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FCONTROL, VK_2),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, AppwizActiveDialog::AddNewPrograms);

        // Select second network program (Notepad++ 5.9.8) and click Add
        assert_eq!(
            app.wm_notify(IDC_ADD_NETWORK_LIST, LVN_ITEMCHANGED, 1),
            WndProcResult::Handled
        );
        assert_eq!(
            app.wm_command(IDC_BTN_ADD_FROM_NETWORK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.install_count, 1);
        assert_eq!(app.programs.len(), initial_count + 1);
        assert!(app.programs.iter().any(|p| p.display_name == "Notepad++ 5.9.8"));

        // Open CD or Floppy install wizard, browse, and finish
        assert_eq!(
            app.wm_command(IDC_BTN_CD_FLOPPY as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, AppwizActiveDialog::InstallWizard);
        assert_eq!(
            app.wm_command(IDC_INST_BTN_BROWSE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(app.active_dialog, AppwizActiveDialog::ChangeRemoveMain);
        assert_eq!(app.install_count, 2);
        assert_eq!(app.programs.len(), initial_count + 2);
    }

    #[test]
    fn windows_components_wizard_and_program_access_defaults() {
        let mut app = AppwizCplRecomp::new();

        // Open Windows Components Wizard via Ctrl+3
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FCONTROL, VK_3),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, AppwizActiveDialog::WindowsComponents);
        assert_eq!(app.total_component_required_tenth_mb(), 0);

        // Click IIS (index 4, 16.8 MB) to check it via WM_NOTIFY NM_CLICK
        assert_eq!(
            app.wm_notify(IDC_WCOMP_LIST, NM_CLICK, 4),
            WndProcResult::Handled
        );
        assert_eq!(app.total_component_required_tenth_mb(), 168);
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDC_WCOMP_SPACE_REQ),
            Some("Total disk space required: 16.8 MB")
        );

        // Apply via Next >
        assert_eq!(
            app.wm_command(IDC_WCOMP_BTN_NEXT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.component_apply_count, 1);
        assert!(app.components[4].installed);
        assert_eq!(app.active_dialog, AppwizActiveDialog::ChangeRemoveMain);

        // Open Set Program Access and Defaults via Ctrl+4
        assert_eq!(
            app.dispatch_accel(FVIRTKEY | FCONTROL, VK_4),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, AppwizActiveDialog::ProgramAccessDefaults);

        // Select Non-Microsoft preset and commit
        assert_eq!(
            app.wm_command(IDC_SPAD_NON_MICROSOFT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(app.pending_access.preset, AccessPreset::NonMicrosoft);
        assert_eq!(app.pending_access.web_browser, "Mozilla Firefox");
        assert_eq!(app.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(app.active_dialog, AppwizActiveDialog::ChangeRemoveMain);
        assert_eq!(app.access_config.preset, AccessPreset::NonMicrosoft);
        assert_eq!(app.access_config.media_player, "VLC media player");
    }

    #[test]
    fn wm_size_and_render_rgba32_produce_valid_frames() {
        let mut app = AppwizCplRecomp::new();
        assert_eq!(
            app.wnd_proc(WM_SIZE, 0, make_lparam(680, 440)),
            WndProcResult::Handled
        );
        assert_eq!(app.dialog_tree.client_size.w, 680);
        assert_eq!(app.dialog_tree.client_size.h, 440);

        let list = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_ARP_LISTVIEW)
            .unwrap();
        assert_eq!(list.rect.w, 524);

        let frame = app.render_rgba32(680, 440);
        assert_eq!(frame.len(), 680 * 440 * 4);
        assert!(frame.chunks_exact(4).any(|px| px == XP_NAV_RAIL_BG_RGBA));
        assert!(frame.chunks_exact(4).any(|px| px == XP_LIST_SELECTED_BG_RGBA));

        // Render Windows Components dialog as well
        app.open_dialog(AppwizActiveDialog::WindowsComponents);
        let wcomp_frame = app.render_rgba32(520, 400);
        assert_eq!(wcomp_frame.len(), 520 * 400 * 4);
        assert!(wcomp_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        // Refresh accelerator increments refresh_count
        assert_eq!(app.dispatch_accel(FVIRTKEY, VK_F5), WndProcResult::Handled);
        assert_eq!(app.refresh_count, 1);
    }

    #[test]
    fn mouse_clicks_select_program_toggle_updates_and_switch_nav_view() {
        let mut app = AppwizCplRecomp::new();
        app.wnd_proc(WM_SIZE, 0, make_lparam(680, 440));
        let frame0 = app.render_rgba32(680, 440);

        // Click second program row in installed programs listview
        let lv_rect = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_ARP_LISTVIEW)
            .unwrap()
            .rect;
        assert_eq!(
            app.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((lv_rect.x + 20) as i16, (lv_rect.y + 21 + 25) as i16),
            ),
            WndProcResult::Handled
        );
        assert_eq!(app.selected_visible_index, 1);
        let frame1 = app.render_rgba32(680, 440);
        assert_ne!(frame0, frame1);

        // Click "Show updates" checkbox
        let cb_rect = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_CHK_SHOW_UPDATES)
            .unwrap()
            .rect;
        let was_showing = app.show_updates;
        assert_eq!(
            app.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((cb_rect.x + 6) as i16, (cb_rect.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert_eq!(app.show_updates, !was_showing);

        // Click "Add/Remove Windows Components" on left navigation rail
        let nav_rect = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_NAV_WIN_COMPONENTS)
            .unwrap()
            .rect;
        assert_eq!(
            app.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((nav_rect.x + 12) as i16, (nav_rect.y + 12) as i16),
            ),
            WndProcResult::Handled
        );
        assert_eq!(app.active_dialog, AppwizActiveDialog::WindowsComponents);
        let frame_wcomp = app.render_rgba32(680, 440);
        assert_ne!(frame1, frame_wcomp);
    }
}
