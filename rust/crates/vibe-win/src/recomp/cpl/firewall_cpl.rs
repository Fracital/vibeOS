//! Reassembled Windows `firewall.cpl` (Windows Firewall Control Panel Applet).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_FIREWALL_PROPSHEET`,
//! `DLG_PAGE_GENERAL`, `DLG_PAGE_EXCEPTIONS`, `DLG_PAGE_ADVANCED`,
//! `DLG_ADD_PROGRAM`, `DLG_ADD_EDIT_PORT`, `DLG_CHANGE_SCOPE`, `DLG_LOG_SETTINGS`,
//! `DLG_ICMP_SETTINGS`, `DLG_RESTORE_DEFAULTS`), `RecompControlSpec` arrays with
//! exact DLU geometry, `RT_MENU` hierarchies (`MENU_FIREWALL_SYSTEM`,
//! `MENU_EXCEPTIONS_CONTEXT`), and `RT_ACCELERATOR` entries (`ACCEL_FIREWALL_CPL`)
//! matching Windows XP SP2/SP3 `firewall.cpl` and `xpsp2res.dll` / `hnetcfg.dll`.
//!
//! `FirewallCplRecomp` drives live `crate::recomp::RecompDialogTree::from_spec`
//! trees in exact `DLGTEMPLATE` HWND order, implements Win32 `WM_INITDIALOG`,
//! `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, and `WM_CLOSE` dispatch across all three
//! Windows Firewall tabs (General, Exceptions, Advanced) and modal sub-dialogs,
//! and renders RGBA32 frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (NT 5.1 SP2/SP3 firewall.cpl)
// ============================================================================

pub const PE_FILE_NAME: &str = "firewall.cpl";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const CPL_ENTRY_EXPORT: &str = "CPlApplet";
pub const PE_DIALOG_COUNT: usize = 10;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 8;

// Dialog resource IDs (firewall.cpl / xpsp2res.dll)
pub const IDD_FIREWALL_PROPSHEET: u32 = 100;
pub const IDD_PAGE_GENERAL: u32 = 101;
pub const IDD_PAGE_EXCEPTIONS: u32 = 102;
pub const IDD_PAGE_ADVANCED: u32 = 103;
pub const IDD_ADD_PROGRAM: u32 = 104;
pub const IDD_ADD_EDIT_PORT: u32 = 105;
pub const IDD_CHANGE_SCOPE: u32 = 106;
pub const IDD_LOG_SETTINGS: u32 = 107;
pub const IDD_ICMP_SETTINGS: u32 = 108;
pub const IDD_RESTORE_DEFAULTS: u32 = 109;

// Menu resource IDs
pub const IDR_FIREWALL_SYSTEM_MENU: u32 = 300;
pub const IDR_EXCEPTIONS_CONTEXT_MENU: u32 = 301;

// Standard dialog & property sheet button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;
pub const IDHELP: u32 = 9;
pub const IDC_PROPSHEET_TAB: u32 = 12320;
pub const IDC_STATIC: u32 = 0xFFFF_FFFF;

// General tab controls (IDD_PAGE_GENERAL = 101)
pub const IDC_GEN_DESC: u32 = 1000;
pub const IDC_GEN_ICON_ON: u32 = 1001;
pub const IDC_GEN_RADIO_ON: u32 = 1002;
pub const IDC_GEN_ON_DESC: u32 = 1003;
pub const IDC_GEN_CHK_NO_EXCEPTIONS: u32 = 1004;
pub const IDC_GEN_NO_EXC_DESC: u32 = 1005;
pub const IDC_GEN_ICON_OFF: u32 = 1006;
pub const IDC_GEN_RADIO_OFF: u32 = 1007;
pub const IDC_GEN_OFF_DESC: u32 = 1008;
pub const IDC_GEN_LINK_HELP: u32 = 1009;

// Exceptions tab controls (IDD_PAGE_EXCEPTIONS = 102)
pub const IDC_EXC_DESC: u32 = 1100;
pub const IDC_EXC_LIST: u32 = 1101;
pub const IDC_EXC_BTN_ADD_PROGRAM: u32 = 1102;
pub const IDC_EXC_BTN_ADD_PORT: u32 = 1103;
pub const IDC_EXC_BTN_EDIT: u32 = 1104;
pub const IDC_EXC_BTN_DELETE: u32 = 1105;
pub const IDC_EXC_CHK_NOTIFY: u32 = 1106;
pub const IDC_EXC_LINK_RISKS: u32 = 1107;

// Advanced tab controls (IDD_PAGE_ADVANCED = 103)
pub const IDC_ADV_GRP_NET: u32 = 1200;
pub const IDC_ADV_NET_LIST: u32 = 1201;
pub const IDC_ADV_BTN_NET_SETTINGS: u32 = 1202;
pub const IDC_ADV_GRP_LOG: u32 = 1203;
pub const IDC_ADV_BTN_LOG_SETTINGS: u32 = 1204;
pub const IDC_ADV_GRP_ICMP: u32 = 1205;
pub const IDC_ADV_BTN_ICMP_SETTINGS: u32 = 1206;
pub const IDC_ADV_GRP_DEFAULT: u32 = 1207;
pub const IDC_ADV_BTN_RESTORE_DEFAULTS: u32 = 1208;

// Add a Program modal controls (IDD_ADD_PROGRAM = 104)
pub const IDC_ADDPROG_LIST: u32 = 1301;
pub const IDC_ADDPROG_PATH: u32 = 1302;
pub const IDC_ADDPROG_BROWSE: u32 = 1303;
pub const IDC_ADDPROG_SCOPE: u32 = 1304;

// Add/Edit a Port modal controls (IDD_ADD_EDIT_PORT = 105)
pub const IDC_PORT_NAME: u32 = 1401;
pub const IDC_PORT_NUMBER: u32 = 1402;
pub const IDC_PORT_RADIO_TCP: u32 = 1403;
pub const IDC_PORT_RADIO_UDP: u32 = 1404;
pub const IDC_PORT_SCOPE: u32 = 1405;
pub const IDC_PORT_ERROR: u32 = 1406;

// Change Scope modal controls (IDD_CHANGE_SCOPE = 106)
pub const IDC_SCOPE_RADIO_ANY: u32 = 1501;
pub const IDC_SCOPE_RADIO_SUBNET: u32 = 1502;
pub const IDC_SCOPE_RADIO_CUSTOM: u32 = 1503;
pub const IDC_SCOPE_EDIT_CUSTOM: u32 = 1504;

// Log Settings modal controls (IDD_LOG_SETTINGS = 107)
pub const IDC_LOG_GRP_OPTIONS: u32 = 1600;
pub const IDC_LOG_CHK_DROPPED: u32 = 1601;
pub const IDC_LOG_CHK_SUCCESS: u32 = 1602;
pub const IDC_LOG_GRP_FILE: u32 = 1603;
pub const IDC_LOG_EDIT_PATH: u32 = 1604;
pub const IDC_LOG_BTN_BROWSE: u32 = 1605;
pub const IDC_LOG_EDIT_SIZE: u32 = 1606;
pub const IDC_LOG_SPIN_SIZE: u32 = 1607;
pub const IDC_LOG_BTN_DEFAULT: u32 = 1608;

// ICMP Settings modal controls (IDD_ICMP_SETTINGS = 108)
pub const IDC_ICMP_LIST: u32 = 1701;
pub const IDC_ICMP_GRP_DESC: u32 = 1702;
pub const IDC_ICMP_DESC_VAL: u32 = 1703;

// Restore Defaults modal controls (IDD_RESTORE_DEFAULTS = 109)
pub const IDC_RESTORE_ICON: u32 = 1801;

// Menu & Accelerator command IDs
pub const IDM_SYS_RESTORE: u32 = 42001;
pub const IDM_SYS_MOVE: u32 = 42002;
pub const IDM_SYS_CLOSE: u32 = 42003;
pub const IDM_HELP_TOPICS: u32 = 42004;
pub const IDM_HELP_WHATS_THIS: u32 = 42005;
pub const IDM_TAB_NEXT: u32 = 42010;
pub const IDM_TAB_PREV: u32 = 42011;
pub const IDM_EXC_TOGGLE: u32 = 42020;
pub const IDM_EXC_ADD_PROGRAM: u32 = 42021;
pub const IDM_EXC_ADD_PORT: u32 = 42022;
pub const IDM_EXC_EDIT: u32 = 42023;
pub const IDM_EXC_DELETE: u32 = 42024;
pub const IDM_EXC_CHANGE_SCOPE: u32 = 42025;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;

// Win32 Control Notification codes
pub const BN_CLICKED: u16 = 0;
pub const EN_CHANGE: u16 = 0x0300;
pub const NM_CLICK: i32 = -2;
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;
pub const TCN_SELCHANGE: i32 = -551;
pub const UDN_DELTAPOS: i32 = -722;

// Win32 Window & Control Styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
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
pub const SS_ICON: u32 = 0x0000_0003;
pub const SS_NOTIFY: u32 = 0x0000_0100;

pub const ES_LEFT: u32 = 0x0000_0000;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;
pub const ES_READONLY: u32 = 0x0000_0800;
pub const ES_NUMBER: u32 = 0x0000_2000;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;
pub const LVS_NOCOLUMNHEADER: u32 = 0x0000_4000;

pub const TCS_TABS: u32 = 0x0000_0000;
pub const UDS_SETBUDDYINT: u32 = 0x0000_0002;
pub const UDS_ALIGNRIGHT: u32 = 0x0000_0004;
pub const UDS_AUTOBUDDY: u32 = 0x0000_0010;
pub const UDS_ARROWKEYS: u32 = 0x0000_0020;

// Menu flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;

// Virtual key codes
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;

// Windows XP Luna dialog face background color (#ECE9D8)
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];
pub const DEFAULT_LOG_FILE_PATH: &str = "%SystemRoot%\\pfirewall.log";
pub const DEFAULT_LOG_MAX_SIZE_KB: u32 = 4096;
pub const MIN_LOG_MAX_SIZE_KB: u32 = 1;
pub const MAX_LOG_MAX_SIZE_KB: u32 = 32767;

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry)
// ============================================================================

/// `IDD_FIREWALL_PROPSHEET` (100): Host PropertySheet frame for Windows Firewall.
pub const CONTROLS_FIREWALL_PROPSHEET: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROPSHEET_TAB,
        class_name: "SysTabControl32",
        text: "General|Exceptions|Advanced",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP | TCS_TABS,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 252,
        cy: 244,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 152,
        y: 254,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 254,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FIREWALL_PROPSHEET: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FIREWALL_PROPSHEET,
    title: "Windows Firewall",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 264,
    cy: 274,
    controls: CONTROLS_FIREWALL_PROPSHEET,
};

/// `IDD_PAGE_GENERAL` (101): General tab (On/Off and Don't allow exceptions).
pub const CONTROLS_PAGE_GENERAL: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_GEN_DESC,
        class_name: "STATIC",
        text: "Windows Firewall helps protect your computer by preventing unauthorized users from gaining access to your computer through the Internet or a network.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_GEN_ICON_ON,
        class_name: "STATIC",
        text: "#101",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 14,
        y: 42,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_GEN_RADIO_ON,
        class_name: "BUTTON",
        text: "&On (recommended)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 42,
        y: 44,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_GEN_ON_DESC,
        class_name: "STATIC",
        text: "This setting blocks all outside sources from connecting to this computer, with the exception of those selected on the Exceptions tab.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 54,
        y: 57,
        cx: 184,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_GEN_CHK_NO_EXCEPTIONS,
        class_name: "BUTTON",
        text: "&Don't allow exceptions",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 54,
        y: 86,
        cx: 184,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_GEN_NO_EXC_DESC,
        class_name: "STATIC",
        text: "Select this when you connect to public networks in less secure locations, such as airports. You will not be notified when Windows Firewall blocks programs. Selections on the Exceptions tab will be ignored.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 66,
        y: 99,
        cx: 172,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_GEN_ICON_OFF,
        class_name: "STATIC",
        text: "#102",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 14,
        y: 140,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_GEN_RADIO_OFF,
        class_name: "BUTTON",
        text: "O&ff (not recommended)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 42,
        y: 142,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_GEN_OFF_DESC,
        class_name: "STATIC",
        text: "Avoid using this setting. Turning off Windows Firewall may make this computer more vulnerable to viruses and intruders.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 54,
        y: 155,
        cx: 184,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_GEN_LINK_HELP,
        class_name: "STATIC",
        text: "What else should I know about Windows Firewall?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOTIFY,
        ex_style: 0,
        x: 7,
        y: 208,
        cx: 238,
        cy: 12,
    },
];

pub const DLG_PAGE_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_GENERAL,
    title: "General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 230,
    controls: CONTROLS_PAGE_GENERAL,
};

/// `IDD_PAGE_EXCEPTIONS` (102): Exceptions tab (Programs and Services list).
pub const CONTROLS_PAGE_EXCEPTIONS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_EXC_DESC,
        class_name: "STATIC",
        text: "Windows Firewall is blocking incoming network connections, except for the programs and services selected below. Adding exceptions allows some programs to work better but might increase your security risk.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "P&rograms and Services:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 38,
        cx: 140,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_EXC_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS
            | LVS_NOCOLUMNHEADER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 49,
        cx: 238,
        cy: 112,
    },
    RecompControlSpec {
        id: IDC_EXC_BTN_ADD_PROGRAM,
        class_name: "BUTTON",
        text: "Add &Program...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 166,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EXC_BTN_ADD_PORT,
        class_name: "BUTTON",
        text: "Add P&ort...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 73,
        y: 166,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EXC_BTN_EDIT,
        class_name: "BUTTON",
        text: "&Edit...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 133,
        y: 166,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EXC_BTN_DELETE,
        class_name: "BUTTON",
        text: "&Delete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 191,
        y: 166,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EXC_CHK_NOTIFY,
        class_name: "BUTTON",
        text: "&Display a notification when Windows Firewall blocks a program",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 188,
        cx: 238,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EXC_LINK_RISKS,
        class_name: "STATIC",
        text: "What are the risks of allowing exceptions?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOTIFY,
        ex_style: 0,
        x: 7,
        y: 208,
        cx: 238,
        cy: 12,
    },
];

pub const DLG_PAGE_EXCEPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_EXCEPTIONS,
    title: "Exceptions",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 230,
    controls: CONTROLS_PAGE_EXCEPTIONS,
};

/// `IDD_PAGE_ADVANCED` (103): Advanced tab (Network Connections, Logging, ICMP, Defaults).
pub const CONTROLS_PAGE_ADVANCED: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ADV_GRP_NET,
        class_name: "BUTTON",
        text: "Network Connection Settings",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 86,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select the network connections that you want to protect with Windows Firewall. To view or change settings for a connection, select it and then click Settings.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 19,
        cx: 222,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_ADV_NET_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS
            | LVS_NOCOLUMNHEADER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 15,
        y: 45,
        cx: 162,
        cy: 41,
    },
    RecompControlSpec {
        id: IDC_ADV_BTN_NET_SETTINGS,
        class_name: "BUTTON",
        text: "&Settings...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 183,
        y: 45,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADV_GRP_LOG,
        class_name: "BUTTON",
        text: "Security Logging",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 98,
        cx: 238,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Create a log file to record information about Windows Firewall activity.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 111,
        cx: 162,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_ADV_BTN_LOG_SETTINGS,
        class_name: "BUTTON",
        text: "S&ettings...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 183,
        y: 113,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADV_GRP_ICMP,
        class_name: "BUTTON",
        text: "ICMP",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 141,
        cx: 238,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Allow your computer to respond to requests for information about your network.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 154,
        cx: 162,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_ADV_BTN_ICMP_SETTINGS,
        class_name: "BUTTON",
        text: "Se&ttings...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 183,
        y: 156,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADV_GRP_DEFAULT,
        class_name: "BUTTON",
        text: "Default Settings",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 184,
        cx: 238,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Restore all Windows Firewall settings to their default values.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 197,
        cx: 150,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_ADV_BTN_RESTORE_DEFAULTS,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 171,
        y: 199,
        cx: 66,
        cy: 14,
    },
];

pub const DLG_PAGE_ADVANCED: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_ADVANCED,
    title: "Advanced",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 230,
    controls: CONTROLS_PAGE_ADVANCED,
};

/// `IDD_ADD_PROGRAM` (104): Add a Program modal dialog.
pub const CONTROLS_ADD_PROGRAM: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select the program you want to add, or click Browse to find one that is not listed.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 218,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Programs:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 28,
        cx: 80,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_ADDPROG_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS
            | LVS_NOCOLUMNHEADER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 39,
        cx: 218,
        cy: 94,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Path:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 138,
        cx: 28,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_ADDPROG_PATH,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 149,
        cx: 162,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_ADDPROG_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 175,
        y: 148,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADDPROG_SCOPE,
        class_name: "BUTTON",
        text: "&Change scope...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 175,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 121,
        y: 175,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 175,
        y: 175,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ADD_PROGRAM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADD_PROGRAM,
    title: "Add a Program",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 196,
    controls: CONTROLS_ADD_PROGRAM,
};

/// `IDD_ADD_EDIT_PORT` (105): Add a Port / Edit a Port modal dialog.
pub const CONTROLS_ADD_EDIT_PORT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Use these settings to open a port through Windows Firewall. To find the port number and protocol, consult the documentation for the program or service you want to use.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 200,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 38,
        cx: 54,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_PORT_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 49,
        cx: 200,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Port number:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 68,
        cx: 60,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_PORT_NUMBER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 79,
        cx: 56,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PORT_RADIO_TCP,
        class_name: "BUTTON",
        text: "&TCP",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 78,
        y: 80,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PORT_RADIO_UDP,
        class_name: "BUTTON",
        text: "&UDP",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 124,
        y: 80,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PORT_ERROR,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 98,
        cx: 200,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PORT_SCOPE,
        class_name: "BUTTON",
        text: "&Change scope...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 127,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 103,
        y: 127,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 157,
        y: 127,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ADD_EDIT_PORT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADD_EDIT_PORT,
    title: "Add a Port",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 214,
    cy: 148,
    controls: CONTROLS_ADD_EDIT_PORT,
};

/// `IDD_CHANGE_SCOPE` (106): Change Scope modal dialog.
pub const CONTROLS_CHANGE_SCOPE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select the set of computers for which this port or program is unblocked:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 220,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_SCOPE_RADIO_ANY,
        class_name: "BUTTON",
        text: "&Any computer (including those on the Internet)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 30,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SCOPE_RADIO_SUBNET,
        class_name: "BUTTON",
        text: "&My network (subnet) only",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 46,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SCOPE_RADIO_CUSTOM,
        class_name: "BUTTON",
        text: "&Custom list:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 62,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SCOPE_EDIT_CUSTOM,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 26,
        y: 76,
        cx: 200,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Example: 192.168.114.201, 192.168.114.201/255.255.255.0, LocalSubnet",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 93,
        cx: 200,
        cy: 18,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 123,
        y: 121,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 177,
        y: 121,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CHANGE_SCOPE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CHANGE_SCOPE,
    title: "Change Scope",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 234,
    cy: 142,
    controls: CONTROLS_CHANGE_SCOPE,
};

/// `IDD_LOG_SETTINGS` (107): Security Logging Settings modal dialog.
pub const CONTROLS_LOG_SETTINGS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_LOG_GRP_OPTIONS,
        class_name: "BUTTON",
        text: "Logging Options",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 212,
        cy: 46,
    },
    RecompControlSpec {
        id: IDC_LOG_CHK_DROPPED,
        class_name: "BUTTON",
        text: "Log &dropped packets",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 21,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LOG_CHK_SUCCESS,
        class_name: "BUTTON",
        text: "Log &successful connections",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 36,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LOG_GRP_FILE,
        class_name: "BUTTON",
        text: "Log File Options",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 59,
        cx: 212,
        cy: 68,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 72,
        cx: 40,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_LOG_EDIT_PATH,
        class_name: "EDIT",
        text: DEFAULT_LOG_FILE_PATH,
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 15,
        y: 83,
        cx: 140,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_LOG_BTN_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 161,
        y: 82,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Size limit (KB):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 105,
        cx: 60,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_LOG_EDIT_SIZE,
        class_name: "EDIT",
        text: "4096",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 80,
        y: 103,
        cx: 48,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_LOG_SPIN_SIZE,
        class_name: "MSCTLS_UPDOWN32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | UDS_ARROWKEYS
            | UDS_AUTOBUDDY
            | UDS_ALIGNRIGHT
            | UDS_SETBUDDYINT,
        ex_style: 0,
        x: 128,
        y: 103,
        cx: 11,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_LOG_BTN_DEFAULT,
        class_name: "BUTTON",
        text: "Restore &Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 137,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 115,
        y: 137,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 169,
        y: 137,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_LOG_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LOG_SETTINGS,
    title: "Log Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 226,
    cy: 158,
    controls: CONTROLS_LOG_SETTINGS,
};

/// `IDD_ICMP_SETTINGS` (108): ICMP Settings modal dialog.
pub const CONTROLS_ICMP_SETTINGS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select the information requests from the Internet to which this computer will respond:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 212,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_ICMP_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS
            | LVS_NOCOLUMNHEADER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 28,
        cx: 212,
        cy: 86,
    },
    RecompControlSpec {
        id: IDC_ICMP_GRP_DESC,
        class_name: "BUTTON",
        text: "Description",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 118,
        cx: 212,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_ICMP_DESC_VAL,
        class_name: "STATIC",
        text: "Messages sent to this computer will be repeated back to the sender. This is commonly used for troubleshooting, for example, to ping a machine.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 130,
        cx: 196,
        cy: 26,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 115,
        y: 165,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 169,
        y: 165,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ICMP_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ICMP_SETTINGS,
    title: "ICMP Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 226,
    cy: 186,
    controls: CONTROLS_ICMP_SETTINGS,
};

/// `IDD_RESTORE_DEFAULTS` (109): Restore Defaults confirmation modal.
pub const CONTROLS_RESTORE_DEFAULTS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_RESTORE_ICON,
        class_name: "STATIC",
        text: "#103",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Restoring the default settings deletes all settings of Windows Firewall that you have made since Windows was installed. This may cause some programs to stop working. Do you want to continue?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 38,
        y: 10,
        cx: 168,
        cy: 38,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 103,
        y: 55,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 157,
        y: 55,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_RESTORE_DEFAULTS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RESTORE_DEFAULTS,
    title: "Restore Defaults",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 214,
    cy: 76,
    controls: CONTROLS_RESTORE_DEFAULTS,
};

/// All 10 embedded Win32 `RT_DIALOG` templates for `firewall.cpl`.
pub const FIREWALL_CPL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_FIREWALL_PROPSHEET,
    &DLG_PAGE_GENERAL,
    &DLG_PAGE_EXCEPTIONS,
    &DLG_PAGE_ADVANCED,
    &DLG_ADD_PROGRAM,
    &DLG_ADD_EDIT_PORT,
    &DLG_CHANGE_SCOPE,
    &DLG_LOG_SETTINGS,
    &DLG_ICMP_SETTINGS,
    &DLG_RESTORE_DEFAULTS,
];

// ============================================================================
// Authentic Win32 RT_MENU Trees & RT_ACCELERATOR Table
// ============================================================================

pub const MENU_SYSTEM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SYS_RESTORE,
        flags: MF_STRING,
        text: "&Restore",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SYS_MOVE,
        flags: MF_STRING,
        text: "&Move",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SYS_CLOSE,
        flags: MF_STRING,
        text: "&Close\tAlt+F4",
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
        id: IDM_HELP_WHATS_THIS,
        flags: MF_STRING,
        text: "&What's This?",
        children: &[],
    },
];

/// System and Help menu tree for the Windows Firewall property sheet.
pub const MENU_FIREWALL_SYSTEM: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&System",
        children: MENU_SYSTEM_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

/// Context menu for the Exceptions list view.
pub const MENU_EXCEPTIONS_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_EXC_TOGGLE,
        flags: MF_STRING,
        text: "&Enable/Disable Exception",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXC_ADD_PROGRAM,
        flags: MF_STRING,
        text: "Add &Program...\tCtrl+P",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXC_ADD_PORT,
        flags: MF_STRING,
        text: "Add P&ort...\tCtrl+O",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXC_EDIT,
        flags: MF_STRING,
        text: "&Edit...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXC_DELETE,
        flags: MF_STRING,
        text: "&Delete\tDel",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXC_CHANGE_SCOPE,
        flags: MF_STRING,
        text: "&Change Scope...",
        children: &[],
    },
];

pub const FIREWALL_CPL_MENUS: &[&[RecompMenuItem]] = &[
    MENU_FIREWALL_SYSTEM,
    MENU_EXCEPTIONS_CONTEXT,
];

/// Authentic `RT_ACCELERATOR` table for Windows Firewall (`firewall.cpl`).
pub const ACCEL_FIREWALL_CPL: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_TAB,
        cmd: IDM_TAB_NEXT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: VK_TAB,
        cmd: IDM_TAB_PREV as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_RETURN,
        cmd: IDOK as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDCANCEL as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE,
        cmd: IDM_EXC_DELETE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'P' as u16,
        cmd: IDM_EXC_ADD_PROGRAM as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'O' as u16,
        cmd: IDM_EXC_ADD_PORT as u16,
    },
];

// ============================================================================
// Domain Model: Tabs, Exceptions, Ports, Scopes, Connections, Logging, ICMP
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FirewallTab {
    General = 0,
    Exceptions = 1,
    Advanced = 2,
}

impl FirewallTab {
    pub const ALL: [FirewallTab; 3] = [
        FirewallTab::General,
        FirewallTab::Exceptions,
        FirewallTab::Advanced,
    ];

    pub const fn from_index(index: usize) -> Option<Self> {
        match index {
            0 => Some(Self::General),
            1 => Some(Self::Exceptions),
            2 => Some(Self::Advanced),
            _ => None,
        }
    }

    pub const fn index(self) -> usize {
        self as usize
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::General => "General",
            Self::Exceptions => "Exceptions",
            Self::Advanced => "Advanced",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::General => Self::Exceptions,
            Self::Exceptions => Self::Advanced,
            Self::Advanced => Self::General,
        }
    }

    pub const fn prev(self) -> Self {
        match self {
            Self::General => Self::Advanced,
            Self::Exceptions => Self::General,
            Self::Advanced => Self::Exceptions,
        }
    }

    pub const fn active_dialog(self) -> FirewallActiveDialog {
        match self {
            Self::General => FirewallActiveDialog::General,
            Self::Exceptions => FirewallActiveDialog::Exceptions,
            Self::Advanced => FirewallActiveDialog::Advanced,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FirewallActiveDialog {
    PropertySheet,
    General,
    Exceptions,
    Advanced,
    AddProgram,
    AddEditPort,
    ChangeScope,
    LogSettings,
    IcmpSettings,
    RestoreDefaults,
}

impl FirewallActiveDialog {
    pub const fn res_id(self) -> u32 {
        match self {
            Self::PropertySheet => IDD_FIREWALL_PROPSHEET,
            Self::General => IDD_PAGE_GENERAL,
            Self::Exceptions => IDD_PAGE_EXCEPTIONS,
            Self::Advanced => IDD_PAGE_ADVANCED,
            Self::AddProgram => IDD_ADD_PROGRAM,
            Self::AddEditPort => IDD_ADD_EDIT_PORT,
            Self::ChangeScope => IDD_CHANGE_SCOPE,
            Self::LogSettings => IDD_LOG_SETTINGS,
            Self::IcmpSettings => IDD_ICMP_SETTINGS,
            Self::RestoreDefaults => IDD_RESTORE_DEFAULTS,
        }
    }

    pub const fn spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::PropertySheet => &DLG_FIREWALL_PROPSHEET,
            Self::General => &DLG_PAGE_GENERAL,
            Self::Exceptions => &DLG_PAGE_EXCEPTIONS,
            Self::Advanced => &DLG_PAGE_ADVANCED,
            Self::AddProgram => &DLG_ADD_PROGRAM,
            Self::AddEditPort => &DLG_ADD_EDIT_PORT,
            Self::ChangeScope => &DLG_CHANGE_SCOPE,
            Self::LogSettings => &DLG_LOG_SETTINGS,
            Self::IcmpSettings => &DLG_ICMP_SETTINGS,
            Self::RestoreDefaults => &DLG_RESTORE_DEFAULTS,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PortProtocol {
    Tcp,
    Udp,
}

impl PortProtocol {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Tcp => "TCP",
            Self::Udp => "UDP",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FirewallScope {
    AnyComputer,
    LocalSubnet,
    CustomList(String),
}

impl FirewallScope {
    pub fn summary(&self) -> String {
        match self {
            Self::AnyComputer => "Any".to_string(),
            Self::LocalSubnet => "LocalSubnet".to_string(),
            Self::CustomList(list) => list.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FirewallExceptionKind {
    Service {
        ports_summary: String,
    },
    Program {
        path: String,
    },
    Port {
        port: u16,
        protocol: PortProtocol,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FirewallException {
    pub name: String,
    pub enabled: bool,
    pub built_in: bool,
    pub scope: FirewallScope,
    pub kind: FirewallExceptionKind,
}

impl FirewallException {
    pub fn default_exceptions() -> Vec<Self> {
        vec![
            Self {
                name: "File and Printer Sharing".to_string(),
                enabled: true,
                built_in: true,
                scope: FirewallScope::LocalSubnet,
                kind: FirewallExceptionKind::Service {
                    ports_summary: "TCP 139, 445; UDP 137, 138".to_string(),
                },
            },
            Self {
                name: "Remote Assistance".to_string(),
                enabled: true,
                built_in: true,
                scope: FirewallScope::AnyComputer,
                kind: FirewallExceptionKind::Service {
                    ports_summary: "TCP 3389".to_string(),
                },
            },
            Self {
                name: "Remote Desktop".to_string(),
                enabled: false,
                built_in: true,
                scope: FirewallScope::AnyComputer,
                kind: FirewallExceptionKind::Service {
                    ports_summary: "TCP 3389".to_string(),
                },
            },
            Self {
                name: "UPnP Framework".to_string(),
                enabled: false,
                built_in: true,
                scope: FirewallScope::LocalSubnet,
                kind: FirewallExceptionKind::Service {
                    ports_summary: "TCP 2869; UDP 1900".to_string(),
                },
            },
        ]
    }

    pub fn display_row(&self) -> String {
        let mark = if self.enabled { "[x]" } else { "[ ]" };
        match &self.kind {
            FirewallExceptionKind::Service { .. } => format!("{} {}", mark, self.name),
            FirewallExceptionKind::Program { .. } => format!("{} {}", mark, self.name),
            FirewallExceptionKind::Port { port, protocol } => {
                format!("{} {} ({} {})", mark, self.name, protocol.label(), port)
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledProgramEntry {
    pub name: String,
    pub path: String,
}

impl InstalledProgramEntry {
    pub fn default_catalog() -> Vec<Self> {
        vec![
            Self {
                name: "Internet Explorer".to_string(),
                path: "C:\\Program Files\\Internet Explorer\\iexplore.exe".to_string(),
            },
            Self {
                name: "Windows Media Player".to_string(),
                path: "C:\\Program Files\\Windows Media Player\\wmplayer.exe".to_string(),
            },
            Self {
                name: "Outlook Express".to_string(),
                path: "C:\\Program Files\\Outlook Express\\msimn.exe".to_string(),
            },
            Self {
                name: "Windows Messenger".to_string(),
                path: "C:\\Program Files\\Messenger\\msmsgs.exe".to_string(),
            },
            Self {
                name: "Notepad".to_string(),
                path: "C:\\WINDOWS\\system32\\notepad.exe".to_string(),
            },
        ]
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkConnectionPolicy {
    pub name: String,
    pub firewall_enabled: bool,
    pub adapter_desc: String,
}

impl NetworkConnectionPolicy {
    pub fn default_connections() -> Vec<Self> {
        vec![
            Self {
                name: "Local Area Connection".to_string(),
                firewall_enabled: true,
                adapter_desc: "Intel(R) PRO/1000 MT Network Connection".to_string(),
            },
            Self {
                name: "Wireless Network Connection".to_string(),
                firewall_enabled: true,
                adapter_desc: "Intel(R) PRO/Wireless 2200BG Network Connection".to_string(),
            },
        ]
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecurityLoggingConfig {
    pub log_dropped_packets: bool,
    pub log_successful_connections: bool,
    pub file_path: String,
    pub max_size_kb: u32,
}

impl Default for SecurityLoggingConfig {
    fn default() -> Self {
        Self {
            log_dropped_packets: false,
            log_successful_connections: false,
            file_path: DEFAULT_LOG_FILE_PATH.to_string(),
            max_size_kb: DEFAULT_LOG_MAX_SIZE_KB,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IcmpRuleSpec {
    pub label: &'static str,
    pub description: &'static str,
    pub default_enabled: bool,
}

pub const ICMP_RULE_COUNT: usize = 10;

pub const ICMP_RULE_SPECS: [IcmpRuleSpec; ICMP_RULE_COUNT] = [
    IcmpRuleSpec {
        label: "Allow incoming echo request",
        description: "Messages sent to this computer will be repeated back to the sender. This is commonly used for troubleshooting, for example, to ping a machine.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow incoming timestamp request",
        description: "Data sent to this computer can be acknowledged with a confirmation message indicating the time that the data was received.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow incoming mask request",
        description: "This computer will listen for and respond to requests for more information about the public network to which it is attached.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow incoming router request",
        description: "This computer will respond to requests for information about the routes it recognizes.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow outgoing destination unreachable",
        description: "Data sent over the Internet that fails to reach this computer due to an error will be discarded and reported with a 'destination unreachable' message as an explanation.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow outgoing source quench",
        description: "When this computer's ability to process incoming data cannot keep up with the rate of a transmission, the data will be dropped and the sender will be asked to slow down.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow outgoing parameter problem",
        description: "When this computer discards data it has received due to a problematic header, it will reply to the sender with a 'bad header' error message.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow outgoing time exceeded",
        description: "When this computer discards an incomplete data transmission because the entire transmission took longer than the allowed time, it will reply to the sender with a 'time expired' message.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow redirect",
        description: "Data sent from this computer will be rerouted if the default path changes.",
        default_enabled: false,
    },
    IcmpRuleSpec {
        label: "Allow outgoing packet too big",
        description: "When this computer must drop an IPv6 packet that exceeds the link MTU, it notifies the sender with a Packet Too Big message.",
        default_enabled: false,
    },
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FirewallConfig {
    pub enabled: bool,
    pub dont_allow_exceptions: bool,
    pub notify_on_block: bool,
    pub exceptions: Vec<FirewallException>,
    pub connections: Vec<NetworkConnectionPolicy>,
    pub logging: SecurityLoggingConfig,
    pub icmp_flags: [bool; ICMP_RULE_COUNT],
}

impl Default for FirewallConfig {
    fn default() -> Self {
        let mut icmp_flags = [false; ICMP_RULE_COUNT];
        for (idx, spec) in ICMP_RULE_SPECS.iter().enumerate() {
            icmp_flags[idx] = spec.default_enabled;
        }
        Self {
            enabled: true,
            dont_allow_exceptions: false,
            notify_on_block: true,
            exceptions: FirewallException::default_exceptions(),
            connections: NetworkConnectionPolicy::default_connections(),
            logging: SecurityLoggingConfig::default(),
            icmp_flags,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FirewallPolicyEvent {
    SetFirewallEnabled(bool),
    SetDontAllowExceptions(bool),
    SetNotifyOnBlock(bool),
    UpdateExceptions(usize),
    UpdateConnections(usize),
    UpdateLogging,
    UpdateIcmp,
    RestoredDefaults,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ScopeReturnTarget {
    AddProgram,
    AddEditPort,
    ExceptionsList,
}

// ============================================================================
// Live State Machine: FirewallCplRecomp
// ============================================================================

#[derive(Clone, Debug)]
pub struct FirewallCplRecomp {
    pub active_tab: FirewallTab,
    pub active_dialog: FirewallActiveDialog,
    pub dialog_tree: RecompDialogTree,
    pub committed: FirewallConfig,
    pub pending: FirewallConfig,
    pub dirty: bool,
    pub closed: bool,
    pub accepted: bool,

    // Selection state
    pub selected_exception_index: usize,
    pub selected_connection_index: usize,
    pub selected_icmp_index: usize,
    pub installed_programs: Vec<InstalledProgramEntry>,
    pub selected_add_program_index: usize,

    // Draft modal state: Add Program
    pub draft_program_name: String,
    pub draft_program_path: String,
    pub draft_program_scope: FirewallScope,

    // Draft modal state: Add/Edit Port
    pub editing_exception_index: Option<usize>,
    pub draft_port_name: String,
    pub draft_port_number: String,
    pub draft_port_protocol: PortProtocol,
    pub draft_port_scope: FirewallScope,
    pub draft_port_error: String,

    // Draft modal state: Change Scope
    pub draft_scope: FirewallScope,
    pub draft_scope_custom_text: String,
    scope_return_target: ScopeReturnTarget,

    // Draft modal state: Log Settings
    pub draft_logging: SecurityLoggingConfig,

    // Draft modal state: ICMP Settings
    pub draft_icmp_flags: [bool; ICMP_RULE_COUNT],

    // Observable host/audit counters
    pub help_requests: u32,
    pub net_settings_requests: u32,
    pub browse_requests: u32,
    pub last_policy_events: Vec<FirewallPolicyEvent>,
}

impl Default for FirewallCplRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl FirewallCplRecomp {
    /// Instantiates `firewall.cpl` on the General tab with authentic Win32 HWND order.
    pub fn new() -> Self {
        let config = FirewallConfig::default();
        let installed_programs = InstalledProgramEntry::default_catalog();
        let first_prog_name = installed_programs[0].name.clone();
        let first_prog_path = installed_programs[0].path.clone();
        let tree = RecompDialogTree::from_spec(
            &DLG_PAGE_GENERAL,
            base_hwnd_for(FirewallActiveDialog::General),
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let mut this = Self {
            active_tab: FirewallTab::General,
            active_dialog: FirewallActiveDialog::General,
            dialog_tree: tree,
            committed: config.clone(),
            pending: config.clone(),
            dirty: false,
            closed: false,
            accepted: false,
            selected_exception_index: 0,
            selected_connection_index: 0,
            selected_icmp_index: 0,
            installed_programs,
            selected_add_program_index: 0,
            draft_program_name: first_prog_name,
            draft_program_path: first_prog_path,
            draft_program_scope: FirewallScope::AnyComputer,
            editing_exception_index: None,
            draft_port_name: String::new(),
            draft_port_number: String::new(),
            draft_port_protocol: PortProtocol::Tcp,
            draft_port_scope: FirewallScope::AnyComputer,
            draft_port_error: String::new(),
            draft_scope: FirewallScope::AnyComputer,
            draft_scope_custom_text: String::new(),
            scope_return_target: ScopeReturnTarget::AddEditPort,
            draft_logging: config.logging.clone(),
            draft_icmp_flags: config.icmp_flags,
            help_requests: 0,
            net_settings_requests: 0,
            browse_requests: 0,
            last_policy_events: Vec::new(),
        };
        this.sync_tree_from_state();
        this
    }

    /// Switches to a property sheet tab and instantiates its `RecompDialogTree`.
    pub fn select_tab(&mut self, tab: FirewallTab) {
        self.active_tab = tab;
        self.open_dialog(tab.active_dialog());
    }

    /// Opens any embedded `firewall.cpl` dialog in exact `DLGTEMPLATE` HWND order.
    pub fn open_dialog(&mut self, dlg: FirewallActiveDialog) {
        let prev_size = self.dialog_tree.client_size;
        self.active_dialog = dlg;
        self.dialog_tree = RecompDialogTree::from_spec(
            dlg.spec(),
            base_hwnd_for(dlg),
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        if prev_size.w > 0 && prev_size.h > 0 {
            self.dialog_tree.client_size = prev_size;
        }
        if dlg == FirewallActiveDialog::AddEditPort && self.editing_exception_index.is_some() {
            self.dialog_tree.title = "Edit a Port".to_string();
        }
        self.sync_tree_from_state();
    }

    /// Dispatches a Win32 message (`WM_INITDIALOG`, `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, `WM_CLOSE`).
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            WM_COMMAND => {
                let control_id = (wparam & 0xFFFF) as u32;
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                self.handle_wm_command(control_id, notify_code, lparam)
            }
            WM_NOTIFY => {
                let control_id = (wparam & 0xFFFF) as u32;
                let code = lparam as i32;
                self.wm_notify(control_id, code, 0)
            }
            WM_SIZE => {
                let width = (lparam as usize & 0xFFFF) as i32;
                let height = ((lparam as usize >> 16) & 0xFFFF) as i32;
                if width > 0 && height > 0 {
                    self.dialog_tree.client_size = PxRect {
                        x: 0,
                        y: 0,
                        w: width,
                        h: height,
                    };
                }
                WndProcResult::Handled
            }
            WM_LBUTTONDOWN => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondown(x, y)
            }
            WM_CLOSE => {
                self.cancel_and_close();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    /// Dispatches a typed Win32 `WM_NOTIFY` event (tab switch, list selection, spin delta, sheet apply/reset).
    pub fn wm_notify(&mut self, control_id: u32, code: i32, item_index: i32) -> WndProcResult {
        match code {
            TCN_SELCHANGE if control_id == IDC_PROPSHEET_TAB => {
                if let Some(tab) = FirewallTab::from_index(item_index.max(0) as usize) {
                    self.select_tab(tab);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            PSN_APPLY => {
                self.commit_pending();
                WndProcResult::Handled
            }
            PSN_RESET => {
                self.revert_pending();
                WndProcResult::Handled
            }
            LVN_ITEMCHANGED => match control_id {
                IDC_EXC_LIST => {
                    let idx = item_index.max(0) as usize;
                    if idx < self.pending.exceptions.len() {
                        self.selected_exception_index = idx;
                        self.sync_tree_from_state();
                        return WndProcResult::Handled;
                    }
                    WndProcResult::Unhandled
                }
                IDC_ADV_NET_LIST => {
                    let idx = item_index.max(0) as usize;
                    if idx < self.pending.connections.len() {
                        self.selected_connection_index = idx;
                        self.sync_tree_from_state();
                        return WndProcResult::Handled;
                    }
                    WndProcResult::Unhandled
                }
                IDC_ADDPROG_LIST => {
                    let idx = item_index.max(0) as usize;
                    if idx < self.installed_programs.len() {
                        self.selected_add_program_index = idx;
                        self.draft_program_name = self.installed_programs[idx].name.clone();
                        self.draft_program_path = self.installed_programs[idx].path.clone();
                        self.sync_tree_from_state();
                        return WndProcResult::Handled;
                    }
                    WndProcResult::Unhandled
                }
                IDC_ICMP_LIST => {
                    let idx = item_index.max(0) as usize;
                    if idx < ICMP_RULE_COUNT {
                        self.selected_icmp_index = idx;
                        self.sync_tree_from_state();
                        return WndProcResult::Handled;
                    }
                    WndProcResult::Unhandled
                }
                _ => WndProcResult::Unhandled,
            },
            NM_CLICK => match control_id {
                IDC_EXC_LIST => {
                    let idx = item_index.max(0) as usize;
                    if idx < self.pending.exceptions.len() {
                        self.selected_exception_index = idx;
                        self.pending.exceptions[idx].enabled =
                            !self.pending.exceptions[idx].enabled;
                        self.dirty = true;
                        self.sync_tree_from_state();
                        return WndProcResult::Handled;
                    }
                    WndProcResult::Unhandled
                }
                IDC_ADV_NET_LIST => {
                    let idx = item_index.max(0) as usize;
                    if idx < self.pending.connections.len() {
                        self.selected_connection_index = idx;
                        self.pending.connections[idx].firewall_enabled =
                            !self.pending.connections[idx].firewall_enabled;
                        self.dirty = true;
                        self.sync_tree_from_state();
                        return WndProcResult::Handled;
                    }
                    WndProcResult::Unhandled
                }
                IDC_ICMP_LIST => {
                    let idx = item_index.max(0) as usize;
                    if idx < ICMP_RULE_COUNT {
                        self.selected_icmp_index = idx;
                        self.draft_icmp_flags[idx] = !self.draft_icmp_flags[idx];
                        self.sync_tree_from_state();
                        return WndProcResult::Handled;
                    }
                    WndProcResult::Unhandled
                }
                _ => WndProcResult::Unhandled,
            },
            NM_DBLCLK => match control_id {
                IDC_EXC_LIST => {
                    let idx = item_index.max(0) as usize;
                    if idx < self.pending.exceptions.len() {
                        self.selected_exception_index = idx;
                        self.begin_edit_selected_exception();
                        return WndProcResult::Handled;
                    }
                    WndProcResult::Unhandled
                }
                _ => WndProcResult::Unhandled,
            },
            UDN_DELTAPOS if control_id == IDC_LOG_SPIN_SIZE => {
                let cur = self.draft_logging.max_size_kb as i64;
                let next = (cur + item_index as i64)
                    .clamp(MIN_LOG_MAX_SIZE_KB as i64, MAX_LOG_MAX_SIZE_KB as i64)
                    as u32;
                self.draft_logging.max_size_kb = next;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    /// Dispatches an accelerator keystroke from `ACCEL_FIREWALL_CPL`.
    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        for accel in ACCEL_FIREWALL_CPL {
            if accel.virt == virt && accel.key == key {
                return self.wnd_proc(WM_COMMAND, accel.cmd as usize, 0);
            }
        }
        WndProcResult::Unhandled
    }

    /// Sets the text of a live EDIT control and updates the corresponding modal draft state.
    pub fn set_edit_text(&mut self, control_id: u32, text: &str) -> bool {
        let updated = match control_id {
            IDC_PORT_NAME => {
                self.draft_port_name = text.to_string();
                self.draft_port_error.clear();
                true
            }
            IDC_PORT_NUMBER => {
                self.draft_port_number = text.to_string();
                self.draft_port_error.clear();
                true
            }
            IDC_SCOPE_EDIT_CUSTOM => {
                self.draft_scope_custom_text = text.to_string();
                true
            }
            IDC_LOG_EDIT_PATH => {
                self.draft_logging.file_path = text.to_string();
                true
            }
            IDC_LOG_EDIT_SIZE => {
                if let Ok(kb) = text.trim().parse::<u32>() {
                    self.draft_logging.max_size_kb =
                        kb.clamp(MIN_LOG_MAX_SIZE_KB, MAX_LOG_MAX_SIZE_KB);
                    true
                } else {
                    false
                }
            }
            IDC_ADDPROG_PATH => {
                self.draft_program_path = text.to_string();
                if let Some(file_name) = text.rsplit(['\\', '/']).next() {
                    if !file_name.is_empty() {
                        self.draft_program_name = file_name
                            .strip_suffix(".exe")
                            .or_else(|| file_name.strip_suffix(".EXE"))
                            .unwrap_or(file_name)
                            .to_string();
                    }
                }
                true
            }
            _ => false,
        };
        if updated {
            let _ = self.dialog_tree.set_dlg_item_text(control_id, text);
            let _ = self.wnd_proc(
                WM_COMMAND,
                make_wparam(control_id as u16, EN_CHANGE),
                0,
            );
        }
        updated
    }

    fn handle_wm_command(
        &mut self,
        control_id: u32,
        notify_code: u16,
        _lparam: isize,
    ) -> WndProcResult {
        if notify_code == EN_CHANGE {
            return WndProcResult::Handled;
        }

        // Global menu & accelerator commands
        match control_id {
            IDM_TAB_NEXT => {
                if self.is_top_level_page() {
                    self.select_tab(self.active_tab.next());
                    return WndProcResult::Handled;
                }
            }
            IDM_TAB_PREV => {
                if self.is_top_level_page() {
                    self.select_tab(self.active_tab.prev());
                    return WndProcResult::Handled;
                }
            }
            IDM_HELP_TOPICS | IDM_HELP_WHATS_THIS | IDHELP => {
                self.help_requests += 1;
                return WndProcResult::Handled;
            }
            IDM_SYS_RESTORE | IDM_SYS_MOVE => {
                return WndProcResult::Handled;
            }
            IDM_SYS_CLOSE => {
                self.cancel_and_close();
                return WndProcResult::Handled;
            }
            _ => {}
        }

        match self.active_dialog {
            FirewallActiveDialog::PropertySheet => match control_id {
                IDOK => {
                    self.commit_pending();
                    self.closed = true;
                    self.accepted = true;
                    WndProcResult::Handled
                }
                IDCANCEL => {
                    self.cancel_and_close();
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            FirewallActiveDialog::General => self.handle_general_command(control_id),
            FirewallActiveDialog::Exceptions => self.handle_exceptions_command(control_id),
            FirewallActiveDialog::Advanced => self.handle_advanced_command(control_id),
            FirewallActiveDialog::AddProgram => self.handle_add_program_command(control_id),
            FirewallActiveDialog::AddEditPort => self.handle_add_edit_port_command(control_id),
            FirewallActiveDialog::ChangeScope => self.handle_change_scope_command(control_id),
            FirewallActiveDialog::LogSettings => self.handle_log_settings_command(control_id),
            FirewallActiveDialog::IcmpSettings => self.handle_icmp_settings_command(control_id),
            FirewallActiveDialog::RestoreDefaults => {
                self.handle_restore_defaults_command(control_id)
            }
        }
    }

    fn handle_general_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_GEN_RADIO_ON => {
                self.pending.enabled = true;
                self.dirty = true;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_GEN_RADIO_OFF => {
                self.pending.enabled = false;
                self.dirty = true;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_GEN_CHK_NO_EXCEPTIONS => {
                if self.pending.enabled {
                    self.pending.dont_allow_exceptions = !self.pending.dont_allow_exceptions;
                    self.dirty = true;
                    self.sync_tree_from_state();
                }
                WndProcResult::Handled
            }
            IDC_GEN_LINK_HELP => {
                self.help_requests += 1;
                WndProcResult::Handled
            }
            IDOK => {
                self.commit_pending();
                self.closed = true;
                self.accepted = true;
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.cancel_and_close();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_exceptions_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_EXC_BTN_ADD_PROGRAM | IDM_EXC_ADD_PROGRAM => {
                self.selected_add_program_index = 0;
                if let Some(first) = self.installed_programs.first() {
                    self.draft_program_name = first.name.clone();
                    self.draft_program_path = first.path.clone();
                }
                self.draft_program_scope = FirewallScope::AnyComputer;
                self.open_dialog(FirewallActiveDialog::AddProgram);
                WndProcResult::Handled
            }
            IDC_EXC_BTN_ADD_PORT | IDM_EXC_ADD_PORT => {
                self.editing_exception_index = None;
                self.draft_port_name.clear();
                self.draft_port_number.clear();
                self.draft_port_protocol = PortProtocol::Tcp;
                self.draft_port_scope = FirewallScope::AnyComputer;
                self.draft_port_error.clear();
                self.open_dialog(FirewallActiveDialog::AddEditPort);
                WndProcResult::Handled
            }
            IDC_EXC_BTN_EDIT | IDM_EXC_EDIT => {
                self.begin_edit_selected_exception();
                WndProcResult::Handled
            }
            IDC_EXC_BTN_DELETE | IDM_EXC_DELETE => {
                if let Some(entry) = self.pending.exceptions.get(self.selected_exception_index) {
                    if !entry.built_in {
                        self.pending.exceptions.remove(self.selected_exception_index);
                        if self.selected_exception_index >= self.pending.exceptions.len()
                            && !self.pending.exceptions.is_empty()
                        {
                            self.selected_exception_index = self.pending.exceptions.len() - 1;
                        }
                        self.dirty = true;
                        self.sync_tree_from_state();
                    }
                }
                WndProcResult::Handled
            }
            IDM_EXC_TOGGLE => {
                if let Some(entry) = self
                    .pending
                    .exceptions
                    .get_mut(self.selected_exception_index)
                {
                    entry.enabled = !entry.enabled;
                    self.dirty = true;
                    self.sync_tree_from_state();
                }
                WndProcResult::Handled
            }
            IDM_EXC_CHANGE_SCOPE => {
                if let Some(entry) = self.pending.exceptions.get(self.selected_exception_index) {
                    self.open_scope_modal(entry.scope.clone(), ScopeReturnTarget::ExceptionsList);
                }
                WndProcResult::Handled
            }
            IDC_EXC_CHK_NOTIFY => {
                self.pending.notify_on_block = !self.pending.notify_on_block;
                self.dirty = true;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_EXC_LINK_RISKS => {
                self.help_requests += 1;
                WndProcResult::Handled
            }
            IDOK => {
                self.commit_pending();
                self.closed = true;
                self.accepted = true;
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.cancel_and_close();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_advanced_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_ADV_BTN_NET_SETTINGS => {
                self.net_settings_requests += 1;
                WndProcResult::Handled
            }
            IDC_ADV_BTN_LOG_SETTINGS => {
                self.draft_logging = self.pending.logging.clone();
                self.open_dialog(FirewallActiveDialog::LogSettings);
                WndProcResult::Handled
            }
            IDC_ADV_BTN_ICMP_SETTINGS => {
                self.draft_icmp_flags = self.pending.icmp_flags;
                self.selected_icmp_index = 0;
                self.open_dialog(FirewallActiveDialog::IcmpSettings);
                WndProcResult::Handled
            }
            IDC_ADV_BTN_RESTORE_DEFAULTS => {
                self.open_dialog(FirewallActiveDialog::RestoreDefaults);
                WndProcResult::Handled
            }
            IDOK => {
                self.commit_pending();
                self.closed = true;
                self.accepted = true;
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.cancel_and_close();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_add_program_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_ADDPROG_BROWSE => {
                self.browse_requests += 1;
                WndProcResult::Handled
            }
            IDC_ADDPROG_SCOPE => {
                self.open_scope_modal(
                    self.draft_program_scope.clone(),
                    ScopeReturnTarget::AddProgram,
                );
                WndProcResult::Handled
            }
            IDOK => {
                let path = self.draft_program_path.trim().to_string();
                let name = if self.draft_program_name.trim().is_empty() {
                    path.rsplit(['\\', '/'])
                        .next()
                        .unwrap_or("Program")
                        .to_string()
                } else {
                    self.draft_program_name.trim().to_string()
                };
                if !path.is_empty() {
                    self.pending.exceptions.push(FirewallException {
                        name,
                        enabled: true,
                        built_in: false,
                        scope: self.draft_program_scope.clone(),
                        kind: FirewallExceptionKind::Program { path },
                    });
                    self.selected_exception_index = self.pending.exceptions.len() - 1;
                    self.dirty = true;
                }
                self.select_tab(FirewallTab::Exceptions);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.select_tab(FirewallTab::Exceptions);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_add_edit_port_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_PORT_RADIO_TCP => {
                self.draft_port_protocol = PortProtocol::Tcp;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_PORT_RADIO_UDP => {
                self.draft_port_protocol = PortProtocol::Udp;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_PORT_SCOPE => {
                self.open_scope_modal(
                    self.draft_port_scope.clone(),
                    ScopeReturnTarget::AddEditPort,
                );
                WndProcResult::Handled
            }
            IDOK => {
                let name = self.draft_port_name.trim().to_string();
                let port_res = self.draft_port_number.trim().parse::<u16>();
                if name.is_empty() {
                    self.draft_port_error = "Enter a name for this port.".to_string();
                    self.sync_tree_from_state();
                    return WndProcResult::Handled;
                }
                let port = match port_res {
                    Ok(p) if p >= 1 => p,
                    _ => {
                        self.draft_port_error =
                            "The port number must be between 1 and 65535.".to_string();
                        self.sync_tree_from_state();
                        return WndProcResult::Handled;
                    }
                };
                let new_entry = FirewallException {
                    name,
                    enabled: true,
                    built_in: false,
                    scope: self.draft_port_scope.clone(),
                    kind: FirewallExceptionKind::Port {
                        port,
                        protocol: self.draft_port_protocol,
                    },
                };
                if let Some(edit_idx) = self.editing_exception_index.take() {
                    if let Some(slot) = self.pending.exceptions.get_mut(edit_idx) {
                        let was_enabled = slot.enabled;
                        *slot = new_entry;
                        slot.enabled = was_enabled;
                    }
                } else {
                    self.pending.exceptions.push(new_entry);
                    self.selected_exception_index = self.pending.exceptions.len() - 1;
                }
                self.draft_port_error.clear();
                self.dirty = true;
                self.select_tab(FirewallTab::Exceptions);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.editing_exception_index = None;
                self.draft_port_error.clear();
                self.select_tab(FirewallTab::Exceptions);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_change_scope_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_SCOPE_RADIO_ANY => {
                self.draft_scope = FirewallScope::AnyComputer;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_SCOPE_RADIO_SUBNET => {
                self.draft_scope = FirewallScope::LocalSubnet;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_SCOPE_RADIO_CUSTOM => {
                self.draft_scope =
                    FirewallScope::CustomList(self.draft_scope_custom_text.clone());
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDOK => {
                let final_scope = match &self.draft_scope {
                    FirewallScope::AnyComputer => FirewallScope::AnyComputer,
                    FirewallScope::LocalSubnet => FirewallScope::LocalSubnet,
                    FirewallScope::CustomList(_) => {
                        FirewallScope::CustomList(self.draft_scope_custom_text.trim().to_string())
                    }
                };
                match self.scope_return_target {
                    ScopeReturnTarget::AddProgram => {
                        self.draft_program_scope = final_scope;
                        self.open_dialog(FirewallActiveDialog::AddProgram);
                    }
                    ScopeReturnTarget::AddEditPort => {
                        self.draft_port_scope = final_scope;
                        self.open_dialog(FirewallActiveDialog::AddEditPort);
                    }
                    ScopeReturnTarget::ExceptionsList => {
                        if let Some(entry) = self
                            .pending
                            .exceptions
                            .get_mut(self.selected_exception_index)
                        {
                            entry.scope = final_scope;
                            self.dirty = true;
                        }
                        self.select_tab(FirewallTab::Exceptions);
                    }
                }
                WndProcResult::Handled
            }
            IDCANCEL => {
                match self.scope_return_target {
                    ScopeReturnTarget::AddProgram => {
                        self.open_dialog(FirewallActiveDialog::AddProgram);
                    }
                    ScopeReturnTarget::AddEditPort => {
                        self.open_dialog(FirewallActiveDialog::AddEditPort);
                    }
                    ScopeReturnTarget::ExceptionsList => {
                        self.select_tab(FirewallTab::Exceptions);
                    }
                }
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_log_settings_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDC_LOG_CHK_DROPPED => {
                self.draft_logging.log_dropped_packets = !self.draft_logging.log_dropped_packets;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_LOG_CHK_SUCCESS => {
                self.draft_logging.log_successful_connections =
                    !self.draft_logging.log_successful_connections;
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDC_LOG_BTN_BROWSE => {
                self.browse_requests += 1;
                WndProcResult::Handled
            }
            IDC_LOG_BTN_DEFAULT => {
                self.draft_logging = SecurityLoggingConfig::default();
                self.sync_tree_from_state();
                WndProcResult::Handled
            }
            IDOK => {
                self.pending.logging = self.draft_logging.clone();
                self.dirty = true;
                self.select_tab(FirewallTab::Advanced);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.select_tab(FirewallTab::Advanced);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_icmp_settings_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDOK => {
                self.pending.icmp_flags = self.draft_icmp_flags;
                self.dirty = true;
                self.select_tab(FirewallTab::Advanced);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.select_tab(FirewallTab::Advanced);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_restore_defaults_command(&mut self, control_id: u32) -> WndProcResult {
        match control_id {
            IDYES => {
                self.pending = FirewallConfig::default();
                self.selected_exception_index = 0;
                self.selected_connection_index = 0;
                self.selected_icmp_index = 0;
                self.dirty = true;
                self.last_policy_events
                    .push(FirewallPolicyEvent::RestoredDefaults);
                self.select_tab(FirewallTab::Advanced);
                WndProcResult::Handled
            }
            IDNO | IDCANCEL => {
                self.select_tab(FirewallTab::Advanced);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn begin_edit_selected_exception(&mut self) {
        let Some(entry) = self.pending.exceptions.get(self.selected_exception_index) else {
            return;
        };
        match &entry.kind {
            FirewallExceptionKind::Port { port, protocol } => {
                self.editing_exception_index = Some(self.selected_exception_index);
                self.draft_port_name = entry.name.clone();
                self.draft_port_number = port.to_string();
                self.draft_port_protocol = *protocol;
                self.draft_port_scope = entry.scope.clone();
                self.draft_port_error.clear();
                self.open_dialog(FirewallActiveDialog::AddEditPort);
            }
            FirewallExceptionKind::Program { .. } | FirewallExceptionKind::Service { .. } => {
                self.open_scope_modal(entry.scope.clone(), ScopeReturnTarget::ExceptionsList);
            }
        }
    }

    fn open_scope_modal(&mut self, current: FirewallScope, return_target: ScopeReturnTarget) {
        self.scope_return_target = return_target;
        self.draft_scope_custom_text = match &current {
            FirewallScope::CustomList(s) => s.clone(),
            _ => String::new(),
        };
        self.draft_scope = current;
        self.open_dialog(FirewallActiveDialog::ChangeScope);
    }

    fn is_top_level_page(&self) -> bool {
        matches!(
            self.active_dialog,
            FirewallActiveDialog::PropertySheet
                | FirewallActiveDialog::General
                | FirewallActiveDialog::Exceptions
                | FirewallActiveDialog::Advanced
        )
    }

    /// Commits pending changes to `committed` and records policy events.
    pub fn commit_pending(&mut self) {
        let mut events = Vec::new();
        if self.pending.enabled != self.committed.enabled {
            events.push(FirewallPolicyEvent::SetFirewallEnabled(self.pending.enabled));
        }
        if self.pending.dont_allow_exceptions != self.committed.dont_allow_exceptions {
            events.push(FirewallPolicyEvent::SetDontAllowExceptions(
                self.pending.dont_allow_exceptions,
            ));
        }
        if self.pending.notify_on_block != self.committed.notify_on_block {
            events.push(FirewallPolicyEvent::SetNotifyOnBlock(
                self.pending.notify_on_block,
            ));
        }
        if self.pending.exceptions != self.committed.exceptions {
            events.push(FirewallPolicyEvent::UpdateExceptions(
                self.pending.exceptions.len(),
            ));
        }
        if self.pending.connections != self.committed.connections {
            events.push(FirewallPolicyEvent::UpdateConnections(
                self.pending.connections.len(),
            ));
        }
        if self.pending.logging != self.committed.logging {
            events.push(FirewallPolicyEvent::UpdateLogging);
        }
        if self.pending.icmp_flags != self.committed.icmp_flags {
            events.push(FirewallPolicyEvent::UpdateIcmp);
        }
        self.committed = self.pending.clone();
        self.dirty = false;
        self.last_policy_events.extend(events);
        self.sync_tree_from_state();
    }

    /// Discards uncommitted edits and restores `pending` from `committed`.
    pub fn revert_pending(&mut self) {
        self.pending = self.committed.clone();
        self.dirty = false;
        self.sync_tree_from_state();
    }

    fn cancel_and_close(&mut self) {
        self.revert_pending();
        self.closed = true;
        self.accepted = false;
    }

    /// Synchronizes child HWND checked, enabled, and text properties from live state.
    pub fn sync_tree_from_state(&mut self) {
        match self.active_dialog {
            FirewallActiveDialog::PropertySheet => {}
            FirewallActiveDialog::General => {
                set_checked(&mut self.dialog_tree, IDC_GEN_RADIO_ON, self.pending.enabled);
                set_checked(
                    &mut self.dialog_tree,
                    IDC_GEN_RADIO_OFF,
                    !self.pending.enabled,
                );
                set_checked(
                    &mut self.dialog_tree,
                    IDC_GEN_CHK_NO_EXCEPTIONS,
                    self.pending.dont_allow_exceptions,
                );
                set_enabled(
                    &mut self.dialog_tree,
                    IDC_GEN_CHK_NO_EXCEPTIONS,
                    self.pending.enabled,
                );
            }
            FirewallActiveDialog::Exceptions => {
                let selected_row = self
                    .pending
                    .exceptions
                    .get(self.selected_exception_index)
                    .map(|e| e.display_row())
                    .unwrap_or_default();
                let can_edit = self
                    .pending
                    .exceptions
                    .get(self.selected_exception_index)
                    .is_some();
                let can_delete = self
                    .pending
                    .exceptions
                    .get(self.selected_exception_index)
                    .is_some_and(|e| !e.built_in);
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_EXC_LIST, selected_row);
                set_enabled(&mut self.dialog_tree, IDC_EXC_BTN_EDIT, can_edit);
                set_enabled(&mut self.dialog_tree, IDC_EXC_BTN_DELETE, can_delete);
                set_checked(
                    &mut self.dialog_tree,
                    IDC_EXC_CHK_NOTIFY,
                    self.pending.notify_on_block,
                );
            }
            FirewallActiveDialog::Advanced => {
                let selected_conn = self
                    .pending
                    .connections
                    .get(self.selected_connection_index)
                    .map(|c| {
                        let mark = if c.firewall_enabled { "[x]" } else { "[ ]" };
                        format!("{} {}", mark, c.name)
                    })
                    .unwrap_or_default();
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_ADV_NET_LIST, selected_conn);
                set_enabled(
                    &mut self.dialog_tree,
                    IDC_ADV_BTN_NET_SETTINGS,
                    !self.pending.connections.is_empty(),
                );
            }
            FirewallActiveDialog::AddProgram => {
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_ADDPROG_PATH, &self.draft_program_path);
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_ADDPROG_LIST, &self.draft_program_name);
            }
            FirewallActiveDialog::AddEditPort => {
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_PORT_NAME, &self.draft_port_name);
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_PORT_NUMBER, &self.draft_port_number);
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_PORT_ERROR, &self.draft_port_error);
                set_checked(
                    &mut self.dialog_tree,
                    IDC_PORT_RADIO_TCP,
                    self.draft_port_protocol == PortProtocol::Tcp,
                );
                set_checked(
                    &mut self.dialog_tree,
                    IDC_PORT_RADIO_UDP,
                    self.draft_port_protocol == PortProtocol::Udp,
                );
            }
            FirewallActiveDialog::ChangeScope => {
                let is_any = matches!(self.draft_scope, FirewallScope::AnyComputer);
                let is_subnet = matches!(self.draft_scope, FirewallScope::LocalSubnet);
                let is_custom = matches!(self.draft_scope, FirewallScope::CustomList(_));
                set_checked(&mut self.dialog_tree, IDC_SCOPE_RADIO_ANY, is_any);
                set_checked(&mut self.dialog_tree, IDC_SCOPE_RADIO_SUBNET, is_subnet);
                set_checked(&mut self.dialog_tree, IDC_SCOPE_RADIO_CUSTOM, is_custom);
                set_enabled(&mut self.dialog_tree, IDC_SCOPE_EDIT_CUSTOM, is_custom);
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_SCOPE_EDIT_CUSTOM, &self.draft_scope_custom_text);
            }
            FirewallActiveDialog::LogSettings => {
                set_checked(
                    &mut self.dialog_tree,
                    IDC_LOG_CHK_DROPPED,
                    self.draft_logging.log_dropped_packets,
                );
                set_checked(
                    &mut self.dialog_tree,
                    IDC_LOG_CHK_SUCCESS,
                    self.draft_logging.log_successful_connections,
                );
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_LOG_EDIT_PATH, &self.draft_logging.file_path);
                let _ = self.dialog_tree.set_dlg_item_text(
                    IDC_LOG_EDIT_SIZE,
                    self.draft_logging.max_size_kb.to_string(),
                );
            }
            FirewallActiveDialog::IcmpSettings => {
                let idx = self.selected_icmp_index.min(ICMP_RULE_COUNT - 1);
                let spec = ICMP_RULE_SPECS[idx];
                let mark = if self.draft_icmp_flags[idx] {
                    "[x]"
                } else {
                    "[ ]"
                };
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_ICMP_LIST, format!("{} {}", mark, spec.label));
                let _ = self
                    .dialog_tree
                    .set_dlg_item_text(IDC_ICMP_DESC_VAL, spec.description);
            }
            FirewallActiveDialog::RestoreDefaults => {}
        }
    }

    /// Renders the active Windows Firewall dialog to a straight-alpha RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, XP_DIALOG_BG_RGBA);
        if w == 0 || h == 0 {
            return buf;
        }

        // Draw property sheet tab strip on the three primary tabs or PropertySheet host
        if self.is_top_level_page() {
            let mut tab_x = 10;
            let tab_y = 4;
            for tab in FirewallTab::ALL {
                let label = tab.label();
                let tab_w = (label.len() as i32 * 7 + 16).max(60);
                let is_active = tab == self.active_tab;
                let bg = if is_active {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0xE4, 0xE0, 0xD4, 0xFF]
                };
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: tab_x,
                        y: if is_active { tab_y } else { tab_y + 2 },
                        w: tab_w,
                        h: if is_active { 18 } else { 16 },
                    },
                    bg,
                );
                draw_border(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: tab_x,
                        y: if is_active { tab_y } else { tab_y + 2 },
                        w: tab_w,
                        h: if is_active { 18 } else { 16 },
                    },
                    [0x91, 0x9B, 0x9C, 0xFF],
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tab_x + 8,
                    tab_y + 4,
                    label,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    tab_x + tab_w - 4,
                );
                tab_x += tab_w + 2;
            }

            // Draw OK / Cancel property sheet buttons on tab pages
            if self.active_dialog != FirewallActiveDialog::PropertySheet {
                let (ok_rect, cancel_rect) = self.sheet_button_rects(width as i32, height as i32);
                for (br, lbl) in [(ok_rect, "OK"), (cancel_rect, "Cancel")] {
                    fill_rect(&mut buf, w, h, br, [0xE4, 0xE1, 0xD5, 0xFF]);
                    draw_border(&mut buf, w, h, br, [0x70, 0x70, 0x70, 0xFF]);
                    let tx = br.x + ((br.w - (lbl.len() as i32 * 6)) / 2).max(4);
                    let ty = br.y + ((br.h - 11) / 2).max(2);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        tx,
                        ty,
                        lbl,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        br.x + br.w - 2,
                    );
                }
            }
        }

        // Overlay checkboxes and radio buttons with live checked indicators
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

        // Overlay rich Win32 list rows, shield badges, and checkbox/radio states
        match self.active_dialog {
            FirewallActiveDialog::General => {
                if let Some(c) = find_child(&self.dialog_tree, IDC_GEN_ICON_ON) {
                    fill_rect(&mut buf, w, h, c.rect, [0x2E, 0x8B, 0x57, 0xFF]);
                    draw_border(&mut buf, w, h, c.rect, [0x1B, 0x5E, 0x20, 0xFF]);
                }
                if let Some(c) = find_child(&self.dialog_tree, IDC_GEN_ICON_OFF) {
                    fill_rect(&mut buf, w, h, c.rect, [0xC6, 0x28, 0x28, 0xFF]);
                    draw_border(&mut buf, w, h, c.rect, [0x7F, 0x1D, 0x1D, 0xFF]);
                }
            }
            FirewallActiveDialog::Exceptions => {
                if let Some(list) = find_child(&self.dialog_tree, IDC_EXC_LIST) {
                    render_list_rows(
                        &mut buf,
                        w,
                        h,
                        list.rect,
                        self.pending
                            .exceptions
                            .iter()
                            .map(|e| e.display_row())
                            .collect::<Vec<_>>()
                            .as_slice(),
                        self.selected_exception_index,
                    );
                }
            }
            FirewallActiveDialog::Advanced => {
                if let Some(list) = find_child(&self.dialog_tree, IDC_ADV_NET_LIST) {
                    let rows: Vec<String> = self
                        .pending
                        .connections
                        .iter()
                        .map(|c| {
                            let mark = if c.firewall_enabled { "[x]" } else { "[ ]" };
                            format!("{} {}", mark, c.name)
                        })
                        .collect();
                    render_list_rows(
                        &mut buf,
                        w,
                        h,
                        list.rect,
                        &rows,
                        self.selected_connection_index,
                    );
                }
            }
            FirewallActiveDialog::AddProgram => {
                if let Some(list) = find_child(&self.dialog_tree, IDC_ADDPROG_LIST) {
                    let rows: Vec<String> = self
                        .installed_programs
                        .iter()
                        .map(|p| p.name.clone())
                        .collect();
                    render_list_rows(
                        &mut buf,
                        w,
                        h,
                        list.rect,
                        &rows,
                        self.selected_add_program_index,
                    );
                }
            }
            FirewallActiveDialog::IcmpSettings => {
                if let Some(list) = find_child(&self.dialog_tree, IDC_ICMP_LIST) {
                    let rows: Vec<String> = ICMP_RULE_SPECS
                        .iter()
                        .enumerate()
                        .map(|(i, spec)| {
                            let mark = if self.draft_icmp_flags[i] {
                                "[x]"
                            } else {
                                "[ ]"
                            };
                            format!("{} {}", mark, spec.label)
                        })
                        .collect();
                    render_list_rows(&mut buf, w, h, list.rect, &rows, self.selected_icmp_index);
                }
            }
            _ => {}
        }

        buf
    }

    fn sheet_button_rects(&self, w: i32, h: i32) -> (PxRect, PxRect) {
        let bw = 72;
        let bh = 22;
        let by = (h - 28).max(8);
        let cancel_x = (w - bw - 10).max(8);
        let ok_x = (cancel_x - bw - 8).max(8);
        (
            PxRect {
                x: ok_x,
                y: by,
                w: bw,
                h: bh,
            },
            PxRect {
                x: cancel_x,
                y: by,
                w: bw,
                h: bh,
            },
        )
    }

    /// Handles left mouse clicks on tab headers, OK/Cancel, checkboxes, radios, lists, and buttons.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> WndProcResult {
        if self.is_top_level_page() {
            let mut tab_x = 10;
            let tab_y = 4;
            for tab in FirewallTab::ALL {
                let label = tab.label();
                let tab_w = (label.len() as i32 * 7 + 16).max(60);
                let tr = PxRect {
                    x: tab_x,
                    y: tab_y,
                    w: tab_w,
                    h: 18,
                };
                if tr.contains(x, y) {
                    self.select_tab(tab);
                    return WndProcResult::Handled;
                }
                tab_x += tab_w + 2;
            }

            if self.active_dialog != FirewallActiveDialog::PropertySheet {
                let (ok_rect, cancel_rect) = self.sheet_button_rects(
                    self.dialog_tree.client_size.w,
                    self.dialog_tree.client_size.h,
                );
                if ok_rect.contains(x, y) {
                    return self.handle_wm_command(IDOK, BN_CLICKED, 0);
                }
                if cancel_rect.contains(x, y) {
                    return self.handle_wm_command(IDCANCEL, BN_CLICKED, 0);
                }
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
                if c.class_name == "BUTTON" && (c.style & 0x000F) == BS_GROUPBOX {
                    return false;
                }
                if c.class_name == "STATIC" {
                    return false;
                }
                c.rect.contains(x, y)
            })
            .map(|c| (c.control_id, c.class_name, c.rect));

        let Some((cid, _class_name, rect)) = hit else {
            return WndProcResult::Unhandled;
        };

        let row = ((y - (rect.y + 2)).max(0) / 15) as usize;
        match cid {
            IDC_EXC_LIST => {
                if row < self.pending.exceptions.len() {
                    self.selected_exception_index = row;
                    if x <= rect.x + 24 {
                        self.pending.exceptions[row].enabled =
                            !self.pending.exceptions[row].enabled;
                        self.dirty = true;
                    }
                    self.sync_tree_from_state();
                    return WndProcResult::Handled;
                }
                WndProcResult::Handled
            }
            IDC_ADV_NET_LIST => {
                if row < self.pending.connections.len() {
                    self.selected_connection_index = row;
                    if x <= rect.x + 24 {
                        self.pending.connections[row].firewall_enabled =
                            !self.pending.connections[row].firewall_enabled;
                        self.dirty = true;
                    }
                    self.sync_tree_from_state();
                    return WndProcResult::Handled;
                }
                WndProcResult::Handled
            }
            IDC_ADDPROG_LIST => {
                if row < self.installed_programs.len() {
                    return self.wm_notify(IDC_ADDPROG_LIST, LVN_ITEMCHANGED, row as i32);
                }
                WndProcResult::Handled
            }
            IDC_ICMP_LIST => {
                if row < self.draft_icmp_flags.len() {
                    self.selected_icmp_index = row;
                    if x <= rect.x + 24 {
                        self.draft_icmp_flags[row] = !self.draft_icmp_flags[row];
                    }
                    self.sync_tree_from_state();
                    return WndProcResult::Handled;
                }
                WndProcResult::Handled
            }
            _ => self.handle_wm_command(cid, BN_CLICKED, 0),
        }
    }
}

// ============================================================================
// Helpers
// ============================================================================

pub const fn make_wparam(low: u16, high: u16) -> usize {
    (low as usize) | ((high as usize) << 16)
}

pub const fn make_lparam(low: u16, high: u16) -> isize {
    ((low as usize) | ((high as usize) << 16)) as isize
}

const fn base_hwnd_for(dlg: FirewallActiveDialog) -> u32 {
    0x0040_0000 + (dlg.res_id() << 8)
}

fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

fn set_enabled(tree: &mut RecompDialogTree, control_id: u32, enabled: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.enabled = enabled;
    }
}

fn find_child(tree: &RecompDialogTree, control_id: u32) -> Option<&crate::recomp::RecompHwnd> {
    tree.children.iter().find(|c| c.control_id == control_id)
}

fn render_list_rows(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: PxRect,
    rows: &[String],
    selected: usize,
) {
    fill_rect(buf, w, h, rect, [0xFF, 0xFF, 0xFF, 0xFF]);
    draw_border(buf, w, h, rect, [0x7F, 0x9D, 0xB9, 0xFF]);
    let row_h = 15;
    for (idx, row) in rows.iter().enumerate() {
        let ry = rect.y + 2 + (idx as i32) * row_h;
        if ry + row_h > rect.y + rect.h - 2 {
            break;
        }
        let is_sel = idx == selected;
        if is_sel {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: rect.x + 2,
                    y: ry,
                    w: (rect.w - 4).max(0),
                    h: row_h,
                },
                [0x31, 0x6A, 0xC5, 0xFF],
            );
        }
        let fg = if is_sel {
            [0xFF, 0xFF, 0xFF, 0xFF]
        } else {
            [0x00, 0x00, 0x00, 0xFF]
        };
        draw_text_rgba32(
            buf,
            w,
            rect.x + 5,
            ry + 2,
            row,
            fg,
            TextStyle::regular(11.0),
            rect.x + rect.w - 4,
        );
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn draw_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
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
        rgba,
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
        rgba,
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
        rgba,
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
        rgba,
    );
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_inventory_counts() {
        assert_eq!(PE_FILE_NAME, "firewall.cpl");
        assert_eq!(PE_ARCH, "x86");
        assert_eq!(PE_MACHINE, 0x014C);
        assert_eq!(CPL_ENTRY_EXPORT, "CPlApplet");
        assert_eq!(FIREWALL_CPL_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(FIREWALL_CPL_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_FIREWALL_CPL.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_FIREWALL_PROPSHEET.controls.len(), 3);
        assert_eq!(DLG_PAGE_GENERAL.controls.len(), 10);
        assert_eq!(DLG_PAGE_EXCEPTIONS.controls.len(), 9);
        assert_eq!(DLG_PAGE_ADVANCED.controls.len(), 13);
        assert_eq!(DLG_ADD_PROGRAM.controls.len(), 9);
        assert_eq!(DLG_ADD_EDIT_PORT.controls.len(), 11);
        assert_eq!(DLG_CHANGE_SCOPE.controls.len(), 8);
        assert_eq!(DLG_LOG_SETTINGS.controls.len(), 13);
        assert_eq!(DLG_ICMP_SETTINGS.controls.len(), 6);
        assert_eq!(DLG_RESTORE_DEFAULTS.controls.len(), 4);

        assert_eq!(MENU_FIREWALL_SYSTEM.len(), 2);
        assert_eq!(MENU_SYSTEM_ITEMS.len(), 4);
        assert_eq!(MENU_HELP_ITEMS.len(), 2);
        assert_eq!(MENU_EXCEPTIONS_CONTEXT.len(), 8);
    }

    #[test]
    fn exact_hwnd_order_across_all_dialogs() {
        let mut cpl = FirewallCplRecomp::new();
        let all_dialogs = [
            FirewallActiveDialog::PropertySheet,
            FirewallActiveDialog::General,
            FirewallActiveDialog::Exceptions,
            FirewallActiveDialog::Advanced,
            FirewallActiveDialog::AddProgram,
            FirewallActiveDialog::AddEditPort,
            FirewallActiveDialog::ChangeScope,
            FirewallActiveDialog::LogSettings,
            FirewallActiveDialog::IcmpSettings,
            FirewallActiveDialog::RestoreDefaults,
        ];

        for dlg in all_dialogs {
            cpl.open_dialog(dlg);
            let spec = dlg.spec();
            assert_eq!(cpl.dialog_tree.dialog_res_id, spec.res_id);
            assert_eq!(cpl.dialog_tree.children.len(), spec.controls.len());
            let base = cpl.dialog_tree.root_hwnd;
            for (idx, (child, ctrl)) in cpl
                .dialog_tree
                .children
                .iter()
                .zip(spec.controls.iter())
                .enumerate()
            {
                assert_eq!(child.hwnd, base + 1 + idx as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
                assert_eq!(
                    child.rect,
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn general_tab_on_off_and_no_exceptions_dispatch() {
        let mut cpl = FirewallCplRecomp::new();
        assert_eq!(cpl.active_tab, FirewallTab::General);
        assert!(cpl.pending.enabled);
        assert!(!cpl.pending.dont_allow_exceptions);

        // Toggle "Don't allow exceptions" while firewall is On
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_GEN_CHK_NO_EXCEPTIONS as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.dont_allow_exceptions);
        assert!(cpl.dirty);

        // Switch firewall Off -> disables "Don't allow exceptions" checkbox
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_GEN_RADIO_OFF as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.enabled);
        let no_exc = find_child(&cpl.dialog_tree, IDC_GEN_CHK_NO_EXCEPTIONS).unwrap();
        assert!(!no_exc.enabled);
        let radio_off = find_child(&cpl.dialog_tree, IDC_GEN_RADIO_OFF).unwrap();
        assert!(radio_off.checked);

        // Help link increments help_requests
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_GEN_LINK_HELP as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.help_requests, 1);

        // Commit via PSN_APPLY records policy events
        assert_eq!(cpl.wm_notify(0, PSN_APPLY, 0), WndProcResult::Handled);
        assert!(!cpl.committed.enabled);
        assert!(cpl.committed.dont_allow_exceptions);
        assert!(!cpl.dirty);
        assert!(cpl
            .last_policy_events
            .contains(&FirewallPolicyEvent::SetFirewallEnabled(false)));
        assert!(cpl
            .last_policy_events
            .contains(&FirewallPolicyEvent::SetDontAllowExceptions(true)));
    }

    #[test]
    fn exceptions_tab_add_port_edit_scope_and_delete() {
        let mut cpl = FirewallCplRecomp::new();
        cpl.select_tab(FirewallTab::Exceptions);
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::Exceptions);
        let initial_count = cpl.pending.exceptions.len();
        assert_eq!(initial_count, 4);

        // Built-in entry cannot be deleted
        let del_btn = find_child(&cpl.dialog_tree, IDC_EXC_BTN_DELETE).unwrap();
        assert!(!del_btn.enabled);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_EXC_BTN_DELETE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.exceptions.len(), initial_count);

        // Open Add a Port modal and validate invalid port rejection
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_EXC_BTN_ADD_PORT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::AddEditPort);
        assert!(cpl.set_edit_text(IDC_PORT_NAME, "HTTP Server"));
        assert!(cpl.set_edit_text(IDC_PORT_NUMBER, "99999"));
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::AddEditPort);
        assert!(!cpl.draft_port_error.is_empty());

        // Fix port number to 8080, switch to UDP, change scope to Custom list
        assert!(cpl.set_edit_text(IDC_PORT_NUMBER, "8080"));
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_PORT_RADIO_UDP as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_PORT_SCOPE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::ChangeScope);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_SCOPE_RADIO_CUSTOM as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.set_edit_text(IDC_SCOPE_EDIT_CUSTOM, "192.168.1.0/255.255.255.0"));
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::AddEditPort);

        // Commit Add Port modal
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::Exceptions);
        assert_eq!(cpl.pending.exceptions.len(), initial_count + 1);
        let added = &cpl.pending.exceptions[initial_count];
        assert_eq!(added.name, "HTTP Server");
        assert_eq!(
            added.kind,
            FirewallExceptionKind::Port {
                port: 8080,
                protocol: PortProtocol::Udp,
            }
        );
        assert_eq!(
            added.scope,
            FirewallScope::CustomList("192.168.1.0/255.255.255.0".to_string())
        );

        // Edit the added port via double-click notification
        assert_eq!(
            cpl.wm_notify(IDC_EXC_LIST, NM_DBLCLK, initial_count as i32),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::AddEditPort);
        assert_eq!(cpl.dialog_tree.title, "Edit a Port");
        assert!(cpl.set_edit_text(IDC_PORT_NUMBER, "8443"));
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_PORT_RADIO_TCP as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.pending.exceptions[initial_count].kind,
            FirewallExceptionKind::Port {
                port: 8443,
                protocol: PortProtocol::Tcp,
            }
        );

        // Toggle checkbox via NM_CLICK then delete the user-added port
        assert_eq!(
            cpl.wm_notify(IDC_EXC_LIST, NM_CLICK, initial_count as i32),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.exceptions[initial_count].enabled);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_EXC_BTN_DELETE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.exceptions.len(), initial_count);
    }

    #[test]
    fn exceptions_tab_add_program_and_notify_checkbox() {
        let mut cpl = FirewallCplRecomp::new();
        cpl.select_tab(FirewallTab::Exceptions);
        let before = cpl.pending.exceptions.len();

        // Add Program via Ctrl+P accelerator
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL, b'P' as u16),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::AddProgram);
        assert_eq!(
            cpl.wm_notify(IDC_ADDPROG_LIST, LVN_ITEMCHANGED, 1),
            WndProcResult::Handled
        );
        assert_eq!(cpl.draft_program_name, "Windows Media Player");
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_ADDPROG_BROWSE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.browse_requests, 1);

        // Confirm Add Program
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::Exceptions);
        assert_eq!(cpl.pending.exceptions.len(), before + 1);
        assert_eq!(cpl.pending.exceptions[before].name, "Windows Media Player");

        // Toggle notification checkbox
        assert!(cpl.pending.notify_on_block);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_EXC_CHK_NOTIFY as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.notify_on_block);
    }

    #[test]
    fn advanced_tab_connections_logging_icmp_and_restore_defaults() {
        let mut cpl = FirewallCplRecomp::new();
        cpl.select_tab(FirewallTab::Advanced);
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::Advanced);

        // Toggle firewall protection on Wireless Network Connection (index 1)
        assert!(cpl.pending.connections[1].firewall_enabled);
        assert_eq!(
            cpl.wm_notify(IDC_ADV_NET_LIST, NM_CLICK, 1),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.connections[1].firewall_enabled);

        // Open Log Settings modal, toggle dropped packets, spin size up by 512 KB
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_ADV_BTN_LOG_SETTINGS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::LogSettings);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_LOG_CHK_DROPPED as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wm_notify(IDC_LOG_SPIN_SIZE, UDN_DELTAPOS, 512),
            WndProcResult::Handled
        );
        assert_eq!(cpl.draft_logging.max_size_kb, 4608);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::Advanced);
        assert!(cpl.pending.logging.log_dropped_packets);
        assert_eq!(cpl.pending.logging.max_size_kb, 4608);

        // Open ICMP Settings modal, toggle incoming echo request (index 0), inspect index 3
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_ADV_BTN_ICMP_SETTINGS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::IcmpSettings);
        assert_eq!(
            cpl.wm_notify(IDC_ICMP_LIST, NM_CLICK, 0),
            WndProcResult::Handled
        );
        assert!(cpl.draft_icmp_flags[0]);
        assert_eq!(
            cpl.wm_notify(IDC_ICMP_LIST, LVN_ITEMCHANGED, 3),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_ICMP_DESC_VAL),
            Some(ICMP_RULE_SPECS[3].description)
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.icmp_flags[0]);

        // Restore Defaults modal -> Yes resets everything back to defaults
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_ADV_BTN_RESTORE_DEFAULTS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::RestoreDefaults);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDYES as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, FirewallActiveDialog::Advanced);
        assert!(cpl.pending.connections[1].firewall_enabled);
        assert!(!cpl.pending.logging.log_dropped_packets);
        assert_eq!(cpl.pending.logging.max_size_kb, DEFAULT_LOG_MAX_SIZE_KB);
        assert!(!cpl.pending.icmp_flags[0]);
        assert!(cpl
            .last_policy_events
            .contains(&FirewallPolicyEvent::RestoredDefaults));
    }

    #[test]
    fn accelerators_cancel_rollback_wm_size_and_render_rgba32() {
        let mut cpl = FirewallCplRecomp::new();

        // Ctrl+Tab cycles General -> Exceptions -> Advanced -> General
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, FirewallTab::Exceptions);
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, FirewallTab::Advanced);
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL | FSHIFT, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, FirewallTab::Exceptions);

        // F1 triggers Help
        assert_eq!(cpl.dispatch_accel(FVIRTKEY, VK_F1), WndProcResult::Handled);
        assert_eq!(cpl.help_requests, 1);

        // Edit then Cancel rolls back uncommitted changes
        cpl.select_tab(FirewallTab::General);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_GEN_RADIO_OFF as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.enabled);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDCANCEL as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.closed);
        assert!(!cpl.accepted);
        assert!(cpl.pending.enabled);
        assert!(cpl.committed.enabled);

        // WM_SIZE and render_rgba32 produce non-blank RGBA32 frames across tabs
        for tab in FirewallTab::ALL {
            cpl.select_tab(tab);
            assert_eq!(
                cpl.wnd_proc(WM_SIZE, 0, make_lparam(420, 400)),
                WndProcResult::Handled
            );
            assert_eq!(cpl.dialog_tree.client_size.w, 420);
            assert_eq!(cpl.dialog_tree.client_size.h, 400);
            let frame = cpl.render_rgba32(420, 400);
            assert_eq!(frame.len(), 420 * 400 * 4);
            assert!(frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));
        }

        // Also render PropertySheet host
        cpl.open_dialog(FirewallActiveDialog::PropertySheet);
        let sheet = cpl.render_rgba32(420, 460);
        assert_eq!(sheet.len(), 420 * 460 * 4);
        assert!(sheet.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));
    }

    #[test]
    fn mouse_clicks_switch_tabs_toggle_firewall_and_ok() {
        let mut cpl = FirewallCplRecomp::new();
        cpl.wnd_proc(WM_SIZE, 0, make_lparam(420, 420));
        let frame_on = cpl.render_rgba32(420, 420);

        // Click "Off (not recommended)" radio button on General tab
        let off_rect = find_child(&cpl.dialog_tree, IDC_GEN_RADIO_OFF)
            .unwrap()
            .rect;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((off_rect.x + 6) as u16, (off_rect.y + 4) as u16)
            ),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.enabled);
        let frame_off = cpl.render_rgba32(420, 420);
        assert_ne!(frame_on, frame_off);

        // Click Exceptions tab header
        let tab1_x = 10 + (FirewallTab::General.label().len() as i32 * 7 + 16).max(60) + 10;
        assert_eq!(
            cpl.wnd_proc(WM_LBUTTONDOWN, 1, make_lparam(tab1_x as u16, 10)),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, FirewallTab::Exceptions);
        let frame_exc = cpl.render_rgba32(420, 420);
        assert_ne!(frame_off, frame_exc);

        // Click checkbox on first exception row to toggle it
        let list_rect = find_child(&cpl.dialog_tree, IDC_EXC_LIST).unwrap().rect;
        let was_enabled = cpl.pending.exceptions[0].enabled;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((list_rect.x + 8) as u16, (list_rect.y + 6) as u16)
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.exceptions[0].enabled, !was_enabled);

        // Click bottom OK button to commit and close
        let (ok_rect, _) = cpl.sheet_button_rects(420, 420);
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((ok_rect.x + 10) as u16, (ok_rect.y + 6) as u16)
            ),
            WndProcResult::Handled
        );
        assert!(cpl.closed);
        assert!(cpl.accepted);
        assert!(!cpl.committed.enabled);
    }
}
