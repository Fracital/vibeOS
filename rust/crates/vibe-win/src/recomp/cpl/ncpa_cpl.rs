//! Reassembled Windows `ncpa.cpl` (Network Connections Control Panel Applet).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_NETWORK_CONNECTIONS`,
//! `DLG_STATMON_GENERAL_LAN`, `DLG_STATMON_SUPPORT`, `DLG_NETWORK_CONNECTION_DETAILS`,
//! `DLG_LAN_NETWORKING`, `DLG_TCP_IPADDR`, `DLG_REPAIR_PROGRESS`), `RecompControlSpec`
//! arrays with exact DLU geometry, `RT_MENU` hierarchies (`MENU_NCPA_MAIN`,
//! `MENU_ADAPTER_CONTEXT`), and `RT_ACCELERATOR` entries (`ACCEL_NCPA`) matching
//! Windows XP SP3 `ncpa.cpl`, `netshell.dll`, and `netcfgx.dll` (`tcpipcfg`).
//!
//! `NcpaCplRecomp` drives live `crate::recomp::RecompDialogTree::from_spec` trees in
//! exact `DLGTEMPLATE` HWND order, implements Win32 `WM_COMMAND`, `WM_NOTIFY`,
//! `WM_SIZE`, `WM_TIMER`, `WM_INITDIALOG`, and `WM_CLOSE` dispatch, manages LAN and
//! Wi-Fi adapters (Status, Properties, TCP/IP v4 DHCP/Static configuration, Disable/Enable,
//! and multi-step Repair), and renders RGBA32 frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (NT 5.1 ncpa.cpl / netshell / tcpipcfg)
// ============================================================================

pub const PE_FILE_NAME: &str = "ncpa.cpl";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const CPL_ENTRY_EXPORT: &str = "CPlApplet";
pub const PE_DIALOG_COUNT: usize = 7;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 9;

// Dialog resource IDs (netshell.dll / statmon.rc / lanui.rc / tcpipcfg)
pub const IDD_NETWORK_CONNECTIONS: u32 = 2000;
pub const IDD_STATMON_GENERAL_LAN: u32 = 2001;
pub const IDD_LAN_NETWORKING: u32 = 2002;
pub const IDD_STATMON_SUPPORT: u32 = 2003;
pub const IDD_NETWORK_CONNECTION_DETAILS: u32 = 2004;
pub const IDD_REPAIR_PROGRESS: u32 = 2005;
pub const IDD_TCP_IPADDR: u32 = 2323;

// Menu resource IDs
pub const IDR_NCPA_MAIN_MENU: u32 = 3000;
pub const IDR_ADAPTER_CONTEXT_MENU: u32 = 3001;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main Network Connections folder controls (IDD_NETWORK_CONNECTIONS)
pub const IDC_NCPA_LISTVIEW: u32 = 2010;
pub const IDC_NCPA_STATUSBAR: u32 = 2011;
pub const IDC_NCPA_BTN_STATUS: u32 = 2012;
pub const IDC_NCPA_BTN_PROPERTIES: u32 = 2013;
pub const IDC_NCPA_BTN_TOGGLE_ENABLE: u32 = 2014;
pub const IDC_NCPA_BTN_REPAIR: u32 = 2015;
pub const IDC_NCPA_BTN_REFRESH: u32 = 2016;

// Status General tab controls (IDD_STATMON_GENERAL_LAN)
pub const IDC_STAT_GRP_CONNECTION: u32 = 2110;
pub const IDC_STAT_STATUS_VAL: u32 = 2111;
pub const IDC_STAT_DURATION_VAL: u32 = 2112;
pub const IDC_STAT_SPEED_VAL: u32 = 2113;
pub const IDC_STAT_SIGNAL_VAL: u32 = 2114;
pub const IDC_STAT_GRP_ACTIVITY: u32 = 2115;
pub const IDC_STAT_SENT_VAL: u32 = 2116;
pub const IDC_STAT_RECV_VAL: u32 = 2117;
pub const IDC_PSB_PROPERTIES: u32 = 2101;
pub const IDC_PSB_DISCONNECT: u32 = 2102;
pub const IDC_PSB_SUPPORT_TAB: u32 = 2104;

// Status Support tab controls (IDD_STATMON_SUPPORT)
pub const IDC_SUPP_GRP_TCPIP: u32 = 2120;
pub const IDC_SUPP_ADDR_TYPE_VAL: u32 = 2121;
pub const IDC_SUPP_IP_VAL: u32 = 2122;
pub const IDC_SUPP_SUBNET_VAL: u32 = 2123;
pub const IDC_SUPP_GATEWAY_VAL: u32 = 2124;
pub const IDC_PSB_REPAIR: u32 = 2103;
pub const IDC_PSB_DETAILS: u32 = 2105;
pub const IDC_PSB_GENERAL_TAB: u32 = 2106;

// Network Connection Details controls (IDD_NETWORK_CONNECTION_DETAILS)
pub const IDC_DETAILS_LIST: u32 = 2130;

// Adapter Properties controls (IDD_LAN_NETWORKING)
pub const IDC_EDT_ADAPTER: u32 = 2201;
pub const IDC_PSB_CONFIGURE: u32 = 2202;
pub const IDC_LVW_COMPONENTS: u32 = 2203;
pub const IDC_PSB_INSTALL: u32 = 2204;
pub const IDC_PSB_UNINSTALL: u32 = 2205;
pub const IDC_PSB_COMP_PROPERTIES: u32 = 2206;
pub const IDC_GRP_DESCRIPTION: u32 = 2207;
pub const IDC_TXT_DESCRIPTION: u32 = 2208;
pub const IDC_CHK_SHOW_ICON: u32 = 2209;
pub const IDC_CHK_NOTIFY_LIMITED: u32 = 2210;

// Internet Protocol (TCP/IP) Properties controls (IDD_TCP_IPADDR)
pub const IDC_IPADDR_DHCP: u32 = 1000;
pub const IDC_IPADDR_FIXED: u32 = 1001;
pub const IDC_IPADDR_IP: u32 = 1002;
pub const IDC_IPADDR_SUB: u32 = 1003;
pub const IDC_IPADDR_GATE: u32 = 1004;
pub const IDC_DNS_DHCP: u32 = 1009;
pub const IDC_DNS_FIXED: u32 = 1010;
pub const IDC_DNS_PRIMARY: u32 = 1011;
pub const IDC_DNS_SECONDARY: u32 = 1012;
pub const IDC_IPADDR_ADVANCED: u32 = 1013;
pub const IDC_IPADDR_ERROR_TXT: u32 = 1014;

// Repair Progress controls (IDD_REPAIR_PROGRESS)
pub const IDC_REPAIR_STATUS: u32 = 2401;
pub const IDC_REPAIR_PROGRESS: u32 = 2402;

// Menu & Accelerator command IDs
pub const IDM_FILE_NEW_CONNECTION: u32 = 40001;
pub const IDM_FILE_ENABLE_DISABLE: u32 = 40002;
pub const IDM_FILE_STATUS: u32 = 40003;
pub const IDM_FILE_REPAIR: u32 = 40004;
pub const IDM_FILE_CREATE_SHORTCUT: u32 = 40005;
pub const IDM_FILE_DELETE: u32 = 40006;
pub const IDM_FILE_RENAME: u32 = 40007;
pub const IDM_FILE_PROPERTIES: u32 = 40008;
pub const IDM_FILE_CLOSE: u32 = 40009;
pub const IDM_EDIT_SELECT_ALL: u32 = 40010;
pub const IDM_EDIT_INVERT_SELECTION: u32 = 40011;
pub const IDM_VIEW_TILES: u32 = 40020;
pub const IDM_VIEW_ICONS: u32 = 40021;
pub const IDM_VIEW_LIST: u32 = 40022;
pub const IDM_VIEW_DETAILS: u32 = 40023;
pub const IDM_VIEW_REFRESH: u32 = 40024;
pub const IDM_ADV_BRIDGE: u32 = 40030;
pub const IDM_ADV_SETTINGS: u32 = 40031;
pub const IDM_ADV_DIALUP_PREFS: u32 = 40032;
pub const IDM_HELP_TOPICS: u32 = 40040;
pub const IDM_HELP_ABOUT: u32 = 40041;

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
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;
pub const TCN_SELCHANGE: i32 = -551;
pub const IPN_FIELDCHANGED: i32 = -860;

// Win32 Window & Control Styles
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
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
pub const ES_READONLY: u32 = 0x0000_0800;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;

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
pub const VK_F1: u16 = 0x70;
pub const VK_F2: u16 = 0x71;
pub const VK_F5: u16 = 0x74;

// Windows XP Luna dialog face background color (#ECE9D8)
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry)
// ============================================================================

pub const CONTROLS_NETWORK_CONNECTIONS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NCPA_BTN_STATUS,
        class_name: "BUTTON",
        text: "Statu&s",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NCPA_BTN_PROPERTIES,
        class_name: "BUTTON",
        text: "&Properties",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 65,
        y: 6,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NCPA_BTN_TOGGLE_ENABLE,
        class_name: "BUTTON",
        text: "&Disable",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 127,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NCPA_BTN_REPAIR,
        class_name: "BUTTON",
        text: "&Repair",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 185,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NCPA_BTN_REFRESH,
        class_name: "BUTTON",
        text: "Re&fresh",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 243,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NCPA_LISTVIEW,
        class_name: "SysListView32",
        text: "Network Connections",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 25,
        cx: 336,
        cy: 168,
    },
    RecompControlSpec {
        id: IDC_NCPA_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "2 objects",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 198,
        cx: 350,
        cy: 14,
    },
];

pub const DLG_NETWORK_CONNECTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NETWORK_CONNECTIONS,
    title: "Network Connections",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 350,
    cy: 212,
    controls: CONTROLS_NETWORK_CONNECTIONS,
};

pub const CONTROLS_STATMON_GENERAL_LAN: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STAT_GRP_CONNECTION,
        class_name: "BUTTON",
        text: "Connection",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 218,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Status:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 21,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STAT_STATUS_VAL,
        class_name: "STATIC",
        text: "Connected",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 82,
        y: 21,
        cx: 134,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Duration:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 35,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STAT_DURATION_VAL,
        class_name: "STATIC",
        text: "00:00:00",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 82,
        y: 35,
        cx: 134,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Speed:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 49,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STAT_SPEED_VAL,
        class_name: "STATIC",
        text: "100.0 Mbps",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 82,
        y: 49,
        cx: 134,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Signal Strength:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 63,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STAT_SIGNAL_VAL,
        class_name: "STATIC",
        text: "N/A (Wired)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 82,
        y: 63,
        cx: 134,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STAT_GRP_ACTIVITY,
        class_name: "BUTTON",
        text: "Activity",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 89,
        cx: 218,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Sent",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 103,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Received",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 164,
        y: 103,
        cx: 52,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Packets:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 92,
        y: 121,
        cx: 44,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STAT_SENT_VAL,
        class_name: "STATIC",
        text: "42",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 121,
        cx: 68,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STAT_RECV_VAL,
        class_name: "STATIC",
        text: "58",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 146,
        y: 121,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_PSB_PROPERTIES,
        class_name: "BUTTON",
        text: "&Properties",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 154,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PSB_DISCONNECT,
        class_name: "BUTTON",
        text: "&Disable",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 69,
        y: 154,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PSB_SUPPORT_TAB,
        class_name: "BUTTON",
        text: "&Support >>",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 127,
        y: 154,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 181,
        y: 154,
        cx: 44,
        cy: 14,
    },
];

pub const DLG_STATMON_GENERAL_LAN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STATMON_GENERAL_LAN,
    title: "Local Area Connection Status",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 176,
    controls: CONTROLS_STATMON_GENERAL_LAN,
};

pub const CONTROLS_STATMON_SUPPORT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SUPP_GRP_TCPIP,
        class_name: "BUTTON",
        text: "Internet Protocol (TCP/IP)",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 218,
        cy: 112,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Address Type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 23,
        cx: 68,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_SUPP_ADDR_TYPE_VAL,
        class_name: "STATIC",
        text: "Assigned by DHCP",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 90,
        y: 23,
        cx: 126,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "IP Address:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 39,
        cx: 68,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_SUPP_IP_VAL,
        class_name: "STATIC",
        text: "10.0.2.15",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 90,
        y: 39,
        cx: 126,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Subnet Mask:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 55,
        cx: 68,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_SUPP_SUBNET_VAL,
        class_name: "STATIC",
        text: "255.255.255.0",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 90,
        y: 55,
        cx: 126,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Default Gateway:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 71,
        cx: 68,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_SUPP_GATEWAY_VAL,
        class_name: "STATIC",
        text: "10.0.2.2",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 90,
        y: 71,
        cx: 126,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_PSB_DETAILS,
        class_name: "BUTTON",
        text: "&Details...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 95,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PSB_REPAIR,
        class_name: "BUTTON",
        text: "&Repair",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 128,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PSB_GENERAL_TAB,
        class_name: "BUTTON",
        text: "<< &General",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 112,
        y: 128,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 173,
        y: 128,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_STATMON_SUPPORT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STATMON_SUPPORT,
    title: "Local Area Connection Status - Support",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 150,
    controls: CONTROLS_STATMON_SUPPORT,
};

pub const CONTROLS_NETWORK_CONNECTION_DETAILS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Network Connection &Details:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 180,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_DETAILS_LIST,
        class_name: "SysListView32",
        text: "Connection Details",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 19,
        cx: 238,
        cy: 142,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 168,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_NETWORK_CONNECTION_DETAILS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NETWORK_CONNECTION_DETAILS,
    title: "Network Connection Details",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 189,
    controls: CONTROLS_NETWORK_CONNECTION_DETAILS,
};

pub const CONTROLS_LAN_NETWORKING: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Connect using:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 218,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDT_ADAPTER,
        class_name: "EDIT",
        text: "Intel(R) PRO/1000 MT Desktop Adapter",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 18,
        cx: 158,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PSB_CONFIGURE,
        class_name: "BUTTON",
        text: "&Configure...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 171,
        y: 18,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "This connection &uses the following items:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 40,
        cx: 218,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LVW_COMPONENTS,
        class_name: "SysListView32",
        text: "Network Components",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 51,
        cx: 218,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_PSB_INSTALL,
        class_name: "BUTTON",
        text: "&Install...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 120,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PSB_UNINSTALL,
        class_name: "BUTTON",
        text: "&Uninstall",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 82,
        y: 120,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PSB_COMP_PROPERTIES,
        class_name: "BUTTON",
        text: "P&roperties",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 157,
        y: 120,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_GRP_DESCRIPTION,
        class_name: "BUTTON",
        text: "Description",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 140,
        cx: 218,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_TXT_DESCRIPTION,
        class_name: "STATIC",
        text: "Transmission Control Protocol/Internet Protocol.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 151,
        cx: 204,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_CHK_SHOW_ICON,
        class_name: "BUTTON",
        text: "Show &icon in notification area when connected",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 184,
        cx: 218,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CHK_NOTIFY_LIMITED,
        class_name: "BUTTON",
        text: "&Notify me when this connection has limited or no connectivity",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 198,
        cx: 218,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 121,
        y: 216,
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
        y: 216,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_LAN_NETWORKING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LAN_NETWORKING,
    title: "Local Area Connection Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 237,
    controls: CONTROLS_LAN_NETWORKING,
};

pub const CONTROLS_TCP_IPADDR: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "You can get IP settings assigned automatically if your network supports this capability. Otherwise, you need to ask your network administrator for the appropriate IP settings.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 218,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_IPADDR_DHCP,
        class_name: "BUTTON",
        text: "&Obtain an IP address automatically",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 38,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_IPADDR_FIXED,
        class_name: "BUTTON",
        text: "Use the &following IP address:",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 52,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&IP address:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 68,
        cx: 84,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_IPADDR_IP,
        class_name: "SysIPAddress32",
        text: "10.0.2.15",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
        ex_style: WS_EX_CLIENTEDGE,
        x: 118,
        y: 65,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Subnet mask:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 85,
        cx: 84,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_IPADDR_SUB,
        class_name: "SysIPAddress32",
        text: "255.255.255.0",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
        ex_style: WS_EX_CLIENTEDGE,
        x: 118,
        y: 82,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Default gateway:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 102,
        cx: 84,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_IPADDR_GATE,
        class_name: "SysIPAddress32",
        text: "10.0.2.2",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
        ex_style: WS_EX_CLIENTEDGE,
        x: 118,
        y: 99,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DNS_DHCP,
        class_name: "BUTTON",
        text: "Obtain DNS &server address automatically",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 122,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DNS_FIXED,
        class_name: "BUTTON",
        text: "Use the following DNS server addresses:",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 136,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Preferred DNS server:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 152,
        cx: 84,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_DNS_PRIMARY,
        class_name: "SysIPAddress32",
        text: "10.0.2.3",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
        ex_style: WS_EX_CLIENTEDGE,
        x: 118,
        y: 149,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Alternate DNS server:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 169,
        cx: 84,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_DNS_SECONDARY,
        class_name: "SysIPAddress32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
        ex_style: WS_EX_CLIENTEDGE,
        x: 118,
        y: 166,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_IPADDR_ERROR_TXT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 186,
        cx: 218,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_IPADDR_ADVANCED,
        class_name: "BUTTON",
        text: "Ad&vanced...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 202,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 121,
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
        x: 175,
        y: 202,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_TCP_IPADDR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TCP_IPADDR,
    title: "Internet Protocol (TCP/IP) Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 223,
    controls: CONTROLS_TCP_IPADDR,
};

pub const CONTROLS_REPAIR_PROGRESS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Please wait while Windows repairs your connection...",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 216,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_REPAIR_STATUS,
        class_name: "STATIC",
        text: "Renewing your IP address",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 22,
        cx: 216,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_REPAIR_PROGRESS,
        class_name: "msctls_progress32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER,
        ex_style: 0,
        x: 7,
        y: 38,
        cx: 216,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 173,
        y: 58,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_REPAIR_PROGRESS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_REPAIR_PROGRESS,
    title: "Repair Local Area Connection",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 230,
    cy: 79,
    controls: CONTROLS_REPAIR_PROGRESS,
};

/// All 7 embedded Win32 `RT_DIALOG` templates for `ncpa.cpl`.
pub const NCPA_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_NETWORK_CONNECTIONS,
    &DLG_STATMON_GENERAL_LAN,
    &DLG_STATMON_SUPPORT,
    &DLG_NETWORK_CONNECTION_DETAILS,
    &DLG_LAN_NETWORKING,
    &DLG_TCP_IPADDR,
    &DLG_REPAIR_PROGRESS,
];

// ============================================================================
// Authentic Win32 RT_MENU Trees & RT_ACCELERATOR Table
// ============================================================================

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_FILE_NEW_CONNECTION, flags: MF_STRING, text: "&New Connection...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_ENABLE_DISABLE, flags: MF_STRING, text: "Disa&ble", children: &[] },
    RecompMenuItem { id: IDM_FILE_STATUS, flags: MF_STRING, text: "Statu&s", children: &[] },
    RecompMenuItem { id: IDM_FILE_REPAIR, flags: MF_STRING, text: "Re&pair", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_CREATE_SHORTCUT, flags: MF_STRING, text: "Create &Shortcut", children: &[] },
    RecompMenuItem { id: IDM_FILE_DELETE, flags: MF_STRING, text: "&Delete", children: &[] },
    RecompMenuItem { id: IDM_FILE_RENAME, flags: MF_STRING, text: "Rena&me", children: &[] },
    RecompMenuItem { id: IDM_FILE_PROPERTIES, flags: MF_STRING, text: "P&roperties", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_CLOSE, flags: MF_STRING, text: "&Close", children: &[] },
];

pub const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EDIT_SELECT_ALL, flags: MF_STRING, text: "Select &All\tCtrl+A", children: &[] },
    RecompMenuItem { id: IDM_EDIT_INVERT_SELECTION, flags: MF_STRING, text: "&Invert Selection", children: &[] },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_VIEW_TILES, flags: MF_STRING, text: "Tile&s", children: &[] },
    RecompMenuItem { id: IDM_VIEW_ICONS, flags: MF_STRING, text: "Ico&ns", children: &[] },
    RecompMenuItem { id: IDM_VIEW_LIST, flags: MF_STRING, text: "&List", children: &[] },
    RecompMenuItem { id: IDM_VIEW_DETAILS, flags: MF_STRING, text: "&Details", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_REFRESH, flags: MF_STRING, text: "&Refresh\tF5", children: &[] },
];

pub const MENU_ADVANCED_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_ADV_BRIDGE, flags: MF_STRING, text: "&Bridge Connections", children: &[] },
    RecompMenuItem { id: IDM_ADV_DIALUP_PREFS, flags: MF_STRING, text: "&Dial-up Preferences...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ADV_SETTINGS, flags: MF_STRING, text: "Ad&vanced Settings...", children: &[] },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HELP_TOPICS, flags: MF_STRING, text: "&Help and Support Center\tF1", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_HELP_ABOUT, flags: MF_STRING, text: "&About Windows", children: &[] },
];

/// Top-level menu bar for the Network Connections folder window.
pub const MENU_NCPA_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Edit", children: MENU_EDIT_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Ad&vanced", children: MENU_ADVANCED_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

/// Context menu shown on right-click of a LAN or Wi-Fi adapter.
pub const MENU_ADAPTER_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_FILE_ENABLE_DISABLE, flags: MF_STRING, text: "Disa&ble", children: &[] },
    RecompMenuItem { id: IDM_FILE_STATUS, flags: MF_STRING, text: "Statu&s", children: &[] },
    RecompMenuItem { id: IDM_FILE_REPAIR, flags: MF_STRING, text: "Re&pair", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ADV_BRIDGE, flags: MF_STRING, text: "&Bridge Connections", children: &[] },
    RecompMenuItem { id: IDM_FILE_CREATE_SHORTCUT, flags: MF_STRING, text: "Create &Shortcut", children: &[] },
    RecompMenuItem { id: IDM_FILE_DELETE, flags: MF_STRING, text: "&Delete", children: &[] },
    RecompMenuItem { id: IDM_FILE_RENAME, flags: MF_STRING, text: "Rena&me", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_PROPERTIES, flags: MF_STRING, text: "P&roperties", children: &[] },
];

pub const NCPA_MENUS: &[&[RecompMenuItem]] = &[MENU_NCPA_MAIN, MENU_ADAPTER_CONTEXT];

/// Authentic `RT_ACCELERATOR` table for Network Connections.
pub const ACCEL_NCPA: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY, key: VK_F5, cmd: IDM_VIEW_REFRESH as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_RETURN, cmd: IDM_FILE_PROPERTIES as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F2, cmd: IDM_FILE_RENAME as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_DELETE, cmd: IDM_FILE_DELETE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'A' as u16, cmd: IDM_EDIT_SELECT_ALL as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'W' as u16, cmd: IDM_FILE_CLOSE as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F1, cmd: IDM_HELP_TOPICS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'R' as u16, cmd: IDM_FILE_REPAIR as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_FILE_STATUS as u16 },
];

// ============================================================================
// Domain Model: IPv4, LAN / Wi-Fi Adapters, Components, Repair Steps
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ipv4Addr(pub [u8; 4]);

impl Ipv4Addr {
    pub const fn new(a: u8, b: u8, c: u8, d: u8) -> Self {
        Self([a, b, c, d])
    }

    pub const fn to_u32(self) -> u32 {
        u32::from_be_bytes(self.0)
    }

    pub fn format(self) -> String {
        format!("{}.{}.{}.{}", self.0[0], self.0[1], self.0[2], self.0[3])
    }

    pub fn parse(text: &str) -> Result<Self, &'static str> {
        let mut octets = [0u8; 4];
        let mut count = 0usize;
        for part in text.trim().split('.') {
            if count >= 4 {
                return Err("IPv4 address must have exactly 4 octets.");
            }
            let val: u8 = part.parse().map_err(|_| "Invalid IPv4 octet.")?;
            octets[count] = val;
            count += 1;
        }
        if count != 4 {
            return Err("IPv4 address must have exactly 4 octets.");
        }
        Ok(Self(octets))
    }

    /// Returns `true` when the mask has contiguous leading 1 bits and is non-zero.
    pub const fn is_valid_subnet_mask(self) -> bool {
        let bits = self.to_u32();
        if bits == 0 {
            return false;
        }
        let inv = !bits;
        (inv & inv.wrapping_add(1)) == 0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AdapterMediaKind {
    EthernetLan,
    WirelessLan,
}

impl AdapterMediaKind {
    pub const fn type_label(self) -> &'static str {
        match self {
            Self::EthernetLan => "LAN or High-Speed Internet",
            Self::WirelessLan => "LAN or High-Speed Internet (Wireless)",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AdapterStatus {
    Connected,
    Disconnected,
    Disabled,
    Repairing,
}

impl AdapterStatus {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Connected => "Connected",
            Self::Disconnected => "Network cable unplugged",
            Self::Disabled => "Disabled",
            Self::Repairing => "Repairing",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FolderViewMode {
    Tiles,
    Icons,
    List,
    Details,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NcpaActiveDialog {
    ConnectionsFolder,
    StatusGeneral,
    StatusSupport,
    ConnectionDetails,
    AdapterProperties,
    TcpIpv4Properties,
    RepairProgress,
}

impl NcpaActiveDialog {
    pub const fn res_id(self) -> u32 {
        match self {
            Self::ConnectionsFolder => IDD_NETWORK_CONNECTIONS,
            Self::StatusGeneral => IDD_STATMON_GENERAL_LAN,
            Self::StatusSupport => IDD_STATMON_SUPPORT,
            Self::ConnectionDetails => IDD_NETWORK_CONNECTION_DETAILS,
            Self::AdapterProperties => IDD_LAN_NETWORKING,
            Self::TcpIpv4Properties => IDD_TCP_IPADDR,
            Self::RepairProgress => IDD_REPAIR_PROGRESS,
        }
    }

    pub const fn spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::ConnectionsFolder => &DLG_NETWORK_CONNECTIONS,
            Self::StatusGeneral => &DLG_STATMON_GENERAL_LAN,
            Self::StatusSupport => &DLG_STATMON_SUPPORT,
            Self::ConnectionDetails => &DLG_NETWORK_CONNECTION_DETAILS,
            Self::AdapterProperties => &DLG_LAN_NETWORKING,
            Self::TcpIpv4Properties => &DLG_TCP_IPADDR,
            Self::RepairProgress => &DLG_REPAIR_PROGRESS,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AdapterComponent {
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub has_properties: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TcpIpv4Settings {
    pub obtain_ip_auto: bool,
    pub ip_address: Ipv4Addr,
    pub subnet_mask: Ipv4Addr,
    pub default_gateway: Ipv4Addr,
    pub obtain_dns_auto: bool,
    pub preferred_dns: Ipv4Addr,
    pub alternate_dns: Option<Ipv4Addr>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkAdapter {
    pub name: String,
    pub device_name: String,
    pub media_kind: AdapterMediaKind,
    pub mac_address: String,
    pub ssid: Option<String>,
    pub signal_bars: u8,
    pub status: AdapterStatus,
    pub speed_label: String,
    pub duration_secs: u64,
    pub packets_sent: u64,
    pub packets_received: u64,
    pub show_tray_icon: bool,
    pub notify_limited: bool,
    pub dhcp_server: Ipv4Addr,
    pub tcpip: TcpIpv4Settings,
    pub components: Vec<AdapterComponent>,
}

impl NetworkAdapter {
    fn default_components() -> Vec<AdapterComponent> {
        vec![
            AdapterComponent {
                name: "Client for Microsoft Networks".to_string(),
                description: "Allows your computer to access resources on a Microsoft network."
                    .to_string(),
                enabled: true,
                has_properties: true,
            },
            AdapterComponent {
                name: "File and Printer Sharing for Microsoft Networks".to_string(),
                description:
                    "Allows other computers to access resources on your computer using a Microsoft network."
                        .to_string(),
                enabled: true,
                has_properties: false,
            },
            AdapterComponent {
                name: "QoS Packet Scheduler".to_string(),
                description:
                    "Quality of Service Packet Scheduler. This component provides network traffic control."
                        .to_string(),
                enabled: true,
                has_properties: false,
            },
            AdapterComponent {
                name: "Internet Protocol (TCP/IP)".to_string(),
                description:
                    "Transmission Control Protocol/Internet Protocol. The default wide area network protocol."
                        .to_string(),
                enabled: true,
                has_properties: true,
            },
        ]
    }

    pub fn default_lan() -> Self {
        Self {
            name: "Local Area Connection".to_string(),
            device_name: "Intel(R) PRO/1000 MT Desktop Adapter".to_string(),
            media_kind: AdapterMediaKind::EthernetLan,
            mac_address: "52-54-00-12-34-56".to_string(),
            ssid: None,
            signal_bars: 0,
            status: AdapterStatus::Connected,
            speed_label: "100.0 Mbps".to_string(),
            duration_secs: 0,
            packets_sent: 42,
            packets_received: 58,
            show_tray_icon: true,
            notify_limited: true,
            dhcp_server: Ipv4Addr::new(10, 0, 2, 2),
            tcpip: TcpIpv4Settings {
                obtain_ip_auto: true,
                ip_address: Ipv4Addr::new(10, 0, 2, 15),
                subnet_mask: Ipv4Addr::new(255, 255, 255, 0),
                default_gateway: Ipv4Addr::new(10, 0, 2, 2),
                obtain_dns_auto: true,
                preferred_dns: Ipv4Addr::new(10, 0, 2, 3),
                alternate_dns: None,
            },
            components: Self::default_components(),
        }
    }

    pub fn default_wifi() -> Self {
        Self {
            name: "Wireless Network Connection".to_string(),
            device_name: "Intel(R) PRO/Wireless 2200BG Network Connection".to_string(),
            media_kind: AdapterMediaKind::WirelessLan,
            mac_address: "00-13-CE-8A-4B-21".to_string(),
            ssid: Some("vibeOS-WLAN".to_string()),
            signal_bars: 4,
            status: AdapterStatus::Connected,
            speed_label: "54.0 Mbps".to_string(),
            duration_secs: 120,
            packets_sent: 118,
            packets_received: 245,
            show_tray_icon: true,
            notify_limited: true,
            dhcp_server: Ipv4Addr::new(192, 168, 1, 1),
            tcpip: TcpIpv4Settings {
                obtain_ip_auto: true,
                ip_address: Ipv4Addr::new(192, 168, 1, 42),
                subnet_mask: Ipv4Addr::new(255, 255, 255, 0),
                default_gateway: Ipv4Addr::new(192, 168, 1, 1),
                obtain_dns_auto: true,
                preferred_dns: Ipv4Addr::new(192, 168, 1, 1),
                alternate_dns: Some(Ipv4Addr::new(8, 8, 8, 8)),
            },
            components: Self::default_components(),
        }
    }

    pub fn formatted_duration(&self) -> String {
        let h = self.duration_secs / 3600;
        let m = (self.duration_secs % 3600) / 60;
        let s = self.duration_secs % 60;
        format!("{:02}:{:02}:{:02}", h, m, s)
    }

    pub fn signal_label(&self) -> String {
        match self.media_kind {
            AdapterMediaKind::EthernetLan => "N/A (Wired)".to_string(),
            AdapterMediaKind::WirelessLan => {
                let quality = match self.signal_bars {
                    5 => "Excellent",
                    4 => "Very Good",
                    3 => "Good",
                    2 => "Low",
                    1 => "Very Low",
                    _ => "No Signal",
                };
                if let Some(ssid) = &self.ssid {
                    format!("{} ({}/5, {})", quality, self.signal_bars, ssid)
                } else {
                    format!("{} ({}/5)", quality, self.signal_bars)
                }
            }
        }
    }
}

pub const REPAIR_STEPS: &[&str] = &[
    "Disabling network adapter",
    "Enabling network adapter",
    "Renewing your IP address",
    "Clearing the ARP cache",
    "Reloading the NetBIOS name cache",
    "Clearing the DNS resolver cache",
    "Registering with DNS",
    "Finished repairing the connection.",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
    Closed,
}

// ============================================================================
// Live NcpaCplRecomp State Machine
// ============================================================================

/// Live Win32 reassembly state machine for `ncpa.cpl`.
#[derive(Clone, Debug)]
pub struct NcpaCplRecomp {
    pub active_dialog: NcpaActiveDialog,
    pub parent_dialog: NcpaActiveDialog,
    pub dialog_tree: RecompDialogTree,
    pub base_hwnd: u32,
    pub base_units: DialogBaseUnits,
    pub adapters: Vec<NetworkAdapter>,
    pub selected_adapter: usize,
    pub selected_component: usize,
    pub view_mode: FolderViewMode,
    pub pending_tcpip: TcpIpv4Settings,
    pub pending_show_icon: bool,
    pub pending_notify_limited: bool,
    pub pending_error: String,
    pub repair_step_index: usize,
    pub repair_count: u32,
    pub refresh_count: u32,
    pub status_bar_text: String,
    pub closed: bool,
}

impl Default for NcpaCplRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl NcpaCplRecomp {
    pub fn new() -> Self {
        let base_hwnd = 0x0002_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let lan = NetworkAdapter::default_lan();
        let wifi = NetworkAdapter::default_wifi();
        let pending_tcpip = lan.tcpip.clone();
        let pending_show_icon = lan.show_tray_icon;
        let pending_notify_limited = lan.notify_limited;
        let dialog_tree = RecompDialogTree::from_spec(&DLG_NETWORK_CONNECTIONS, base_hwnd, base_units);
        let mut recomp = Self {
            active_dialog: NcpaActiveDialog::ConnectionsFolder,
            parent_dialog: NcpaActiveDialog::ConnectionsFolder,
            dialog_tree,
            base_hwnd,
            base_units,
            adapters: vec![lan, wifi],
            selected_adapter: 0,
            selected_component: 3, // Internet Protocol (TCP/IP)
            view_mode: FolderViewMode::Details,
            pending_tcpip,
            pending_show_icon,
            pending_notify_limited,
            pending_error: String::new(),
            repair_step_index: 0,
            repair_count: 0,
            refresh_count: 0,
            status_bar_text: "2 objects".to_string(),
            closed: false,
        };
        recomp.sync_dialog_controls();
        recomp
    }

    pub fn current_adapter(&self) -> &NetworkAdapter {
        &self.adapters[self.selected_adapter]
    }

    pub fn current_adapter_mut(&mut self) -> &mut NetworkAdapter {
        &mut self.adapters[self.selected_adapter]
    }

    /// Instantiates a fresh `RecompDialogTree` for any embedded `ncpa.cpl` dialog in exact HWND order.
    pub fn open_dialog(&mut self, dialog: NcpaActiveDialog) {
        if dialog != self.active_dialog {
            self.parent_dialog = self.active_dialog;
        }
        self.active_dialog = dialog;
        self.dialog_tree =
            RecompDialogTree::from_spec(dialog.spec(), self.base_hwnd, self.base_units);

        if dialog == NcpaActiveDialog::AdapterProperties {
            let adapter = self.current_adapter().clone();
            self.pending_show_icon = adapter.show_tray_icon;
            self.pending_notify_limited = adapter.notify_limited;
            if self.selected_component >= adapter.components.len() {
                self.selected_component = adapter.components.len().saturating_sub(1);
            }
        } else if dialog == NcpaActiveDialog::TcpIpv4Properties {
            self.pending_tcpip = self.current_adapter().tcpip.clone();
            self.pending_error.clear();
        }
        self.sync_dialog_controls();
    }

    /// Synchronizes all child `RecompHwnd` text, enabled, and checked states from the live model.
    pub fn sync_dialog_controls(&mut self) {
        let adapter = self.current_adapter().clone();
        match self.active_dialog {
            NcpaActiveDialog::ConnectionsFolder => {
                self.dialog_tree.title = "Network Connections".to_string();
                let toggle_label = if adapter.status == AdapterStatus::Disabled {
                    "&Enable"
                } else {
                    "&Disable"
                };
                self.dialog_tree.set_dlg_item_text(IDC_NCPA_BTN_TOGGLE_ENABLE, toggle_label);
                let is_connected = adapter.status == AdapterStatus::Connected;
                self.set_control_enabled(IDC_NCPA_BTN_STATUS, is_connected);
                self.set_control_enabled(IDC_NCPA_BTN_REPAIR, adapter.status != AdapterStatus::Disabled);
                self.status_bar_text = format!(
                    "{} objects | Selected: {} ({})",
                    self.adapters.len(),
                    adapter.name,
                    adapter.status.label()
                );
                self.dialog_tree
                    .set_dlg_item_text(IDC_NCPA_STATUSBAR, self.status_bar_text.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_NCPA_LISTVIEW, format!("{} - {}", adapter.name, adapter.status.label()));
            }
            NcpaActiveDialog::StatusGeneral => {
                self.dialog_tree.title = format!("{} Status", adapter.name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_STAT_STATUS_VAL, adapter.status.label());
                self.dialog_tree
                    .set_dlg_item_text(IDC_STAT_DURATION_VAL, adapter.formatted_duration());
                self.dialog_tree
                    .set_dlg_item_text(IDC_STAT_SPEED_VAL, adapter.speed_label.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_STAT_SIGNAL_VAL, adapter.signal_label());
                self.dialog_tree
                    .set_dlg_item_text(IDC_STAT_SENT_VAL, adapter.packets_sent.to_string());
                self.dialog_tree
                    .set_dlg_item_text(IDC_STAT_RECV_VAL, adapter.packets_received.to_string());
                let btn = if adapter.status == AdapterStatus::Disabled {
                    "&Enable"
                } else {
                    "&Disable"
                };
                self.dialog_tree.set_dlg_item_text(IDC_PSB_DISCONNECT, btn);
            }
            NcpaActiveDialog::StatusSupport => {
                self.dialog_tree.title = format!("{} Status - Support", adapter.name);
                let addr_type = if adapter.tcpip.obtain_ip_auto {
                    "Assigned by DHCP"
                } else {
                    "Manually Configured"
                };
                self.dialog_tree
                    .set_dlg_item_text(IDC_SUPP_ADDR_TYPE_VAL, addr_type);
                self.dialog_tree
                    .set_dlg_item_text(IDC_SUPP_IP_VAL, adapter.tcpip.ip_address.format());
                self.dialog_tree
                    .set_dlg_item_text(IDC_SUPP_SUBNET_VAL, adapter.tcpip.subnet_mask.format());
                self.dialog_tree
                    .set_dlg_item_text(IDC_SUPP_GATEWAY_VAL, adapter.tcpip.default_gateway.format());
            }
            NcpaActiveDialog::ConnectionDetails => {
                self.dialog_tree.title = "Network Connection Details".to_string();
                let summary = format!(
                    "MAC: {} | IP: {} | Mask: {} | GW: {} | DNS: {}",
                    adapter.mac_address,
                    adapter.tcpip.ip_address.format(),
                    adapter.tcpip.subnet_mask.format(),
                    adapter.tcpip.default_gateway.format(),
                    adapter.tcpip.preferred_dns.format()
                );
                self.dialog_tree.set_dlg_item_text(IDC_DETAILS_LIST, summary);
            }
            NcpaActiveDialog::AdapterProperties => {
                self.dialog_tree.title = format!("{} Properties", adapter.name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDT_ADAPTER, adapter.device_name.clone());
                let comp = adapter.components.get(self.selected_component);
                if let Some(c) = comp {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_TXT_DESCRIPTION, c.description.clone());
                    self.dialog_tree
                        .set_dlg_item_text(IDC_LVW_COMPONENTS, c.name.clone());
                    self.set_control_enabled(IDC_PSB_COMP_PROPERTIES, c.has_properties && c.enabled);
                }
                self.set_control_checked(IDC_CHK_SHOW_ICON, self.pending_show_icon);
                self.set_control_checked(IDC_CHK_NOTIFY_LIMITED, self.pending_notify_limited);
            }
            NcpaActiveDialog::TcpIpv4Properties => {
                self.dialog_tree.title = "Internet Protocol (TCP/IP) Properties".to_string();
                let ip_auto = self.pending_tcpip.obtain_ip_auto;
                let dns_auto = self.pending_tcpip.obtain_dns_auto;
                self.set_control_checked(IDC_IPADDR_DHCP, ip_auto);
                self.set_control_checked(IDC_IPADDR_FIXED, !ip_auto);
                self.set_control_enabled(IDC_IPADDR_IP, !ip_auto);
                self.set_control_enabled(IDC_IPADDR_SUB, !ip_auto);
                self.set_control_enabled(IDC_IPADDR_GATE, !ip_auto);
                self.dialog_tree
                    .set_dlg_item_text(IDC_IPADDR_IP, self.pending_tcpip.ip_address.format());
                self.dialog_tree
                    .set_dlg_item_text(IDC_IPADDR_SUB, self.pending_tcpip.subnet_mask.format());
                self.dialog_tree
                    .set_dlg_item_text(IDC_IPADDR_GATE, self.pending_tcpip.default_gateway.format());

                self.set_control_checked(IDC_DNS_DHCP, dns_auto);
                self.set_control_checked(IDC_DNS_FIXED, !dns_auto);
                self.set_control_enabled(IDC_DNS_DHCP, ip_auto);
                self.set_control_enabled(IDC_DNS_PRIMARY, !dns_auto);
                self.set_control_enabled(IDC_DNS_SECONDARY, !dns_auto);
                self.dialog_tree
                    .set_dlg_item_text(IDC_DNS_PRIMARY, self.pending_tcpip.preferred_dns.format());
                let alt = self
                    .pending_tcpip
                    .alternate_dns
                    .map(Ipv4Addr::format)
                    .unwrap_or_default();
                self.dialog_tree.set_dlg_item_text(IDC_DNS_SECONDARY, alt);
                self.dialog_tree
                    .set_dlg_item_text(IDC_IPADDR_ERROR_TXT, self.pending_error.clone());
            }
            NcpaActiveDialog::RepairProgress => {
                self.dialog_tree.title = format!("Repair {}", adapter.name);
                let step = REPAIR_STEPS
                    .get(self.repair_step_index)
                    .copied()
                    .unwrap_or(REPAIR_STEPS[REPAIR_STEPS.len() - 1]);
                self.dialog_tree.set_dlg_item_text(IDC_REPAIR_STATUS, step);
                let done = self.repair_step_index + 1 >= REPAIR_STEPS.len();
                self.set_control_enabled(IDOK, done);
            }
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

    /// Selects a network adapter by index.
    pub fn select_adapter(&mut self, index: usize) -> bool {
        if index < self.adapters.len() {
            self.selected_adapter = index;
            self.pending_tcpip = self.adapters[index].tcpip.clone();
            self.sync_dialog_controls();
            true
        } else {
            false
        }
    }

    /// Toggles the currently selected adapter between Disabled and Connected.
    pub fn toggle_disable_adapter(&mut self) -> AdapterStatus {
        let adapter = self.current_adapter_mut();
        if adapter.status == AdapterStatus::Disabled {
            adapter.status = AdapterStatus::Connected;
            adapter.duration_secs = 0;
        } else {
            adapter.status = AdapterStatus::Disabled;
            adapter.duration_secs = 0;
        }
        let status = adapter.status;
        self.sync_dialog_controls();
        status
    }

    /// Starts the multi-step adapter repair sequence and opens `DLG_REPAIR_PROGRESS`.
    pub fn start_repair(&mut self) {
        let adapter = self.current_adapter_mut();
        adapter.status = AdapterStatus::Repairing;
        self.repair_step_index = 0;
        self.open_dialog(NcpaActiveDialog::RepairProgress);
    }

    /// Advances the repair progress by one step; completes repair on the final step.
    pub fn advance_repair_step(&mut self) -> bool {
        if self.active_dialog != NcpaActiveDialog::RepairProgress {
            return false;
        }
        if self.repair_step_index + 1 < REPAIR_STEPS.len() {
            self.repair_step_index += 1;
            if self.repair_step_index + 1 == REPAIR_STEPS.len() {
                let adapter = self.current_adapter_mut();
                adapter.status = AdapterStatus::Connected;
                adapter.duration_secs = 0;
                self.repair_count += 1;
            }
            self.sync_dialog_controls();
            true
        } else {
            false
        }
    }

    /// Completes all remaining repair steps immediately.
    pub fn finish_repair(&mut self) {
        while self.advance_repair_step() {}
    }

    /// Updates a pending TCP/IP v4 address field from dotted-quad text.
    pub fn set_pending_ipv4_field(&mut self, control_id: u32, text: &str) -> Result<(), &'static str> {
        let trimmed = text.trim();
        if control_id == IDC_DNS_SECONDARY && trimmed.is_empty() {
            self.pending_tcpip.alternate_dns = None;
            self.sync_dialog_controls();
            return Ok(());
        }
        let addr = Ipv4Addr::parse(trimmed)?;
        match control_id {
            IDC_IPADDR_IP => self.pending_tcpip.ip_address = addr,
            IDC_IPADDR_SUB => self.pending_tcpip.subnet_mask = addr,
            IDC_IPADDR_GATE => self.pending_tcpip.default_gateway = addr,
            IDC_DNS_PRIMARY => self.pending_tcpip.preferred_dns = addr,
            IDC_DNS_SECONDARY => self.pending_tcpip.alternate_dns = Some(addr),
            _ => return Err("Unknown IPv4 control ID."),
        }
        self.pending_error.clear();
        self.sync_dialog_controls();
        Ok(())
    }

    /// Validates and commits `pending_tcpip` into the selected adapter.
    pub fn apply_tcpip_settings(&mut self) -> Result<(), &'static str> {
        if !self.pending_tcpip.obtain_ip_auto {
            if self.pending_tcpip.ip_address.to_u32() == 0 {
                self.pending_error = "IP address cannot be 0.0.0.0.".to_string();
                self.sync_dialog_controls();
                return Err("IP address cannot be 0.0.0.0.");
            }
            if !self.pending_tcpip.subnet_mask.is_valid_subnet_mask() {
                self.pending_error = "Subnet mask must be contiguous.".to_string();
                self.sync_dialog_controls();
                return Err("Subnet mask must be contiguous.");
            }
        }
        self.pending_error.clear();
        let next_cfg = self.pending_tcpip.clone();
        self.current_adapter_mut().tcpip = next_cfg;
        Ok(())
    }

    /// Unified Win32 `WndProc` / `DlgProc` dispatcher.
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            WM_COMMAND => self.wm_command(wparam, lparam),
            WM_NOTIFY => {
                let control_id = wparam as u32;
                let lp = lparam as i64;
                let notify_code = (lp & 0xFFFF_FFFF) as i32;
                let item_index = ((lp >> 32) & 0xFFFF_FFFF) as i32;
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
            WM_TIMER => {
                for adapter in &mut self.adapters {
                    if adapter.status == AdapterStatus::Connected {
                        adapter.duration_secs += 1;
                        adapter.packets_sent += 1;
                        adapter.packets_received += 2;
                    }
                }
                if self.active_dialog == NcpaActiveDialog::RepairProgress {
                    self.advance_repair_step();
                } else {
                    self.sync_dialog_controls();
                }
                WndProcResult::Handled
            }
            WM_CLOSE => {
                if self.active_dialog == NcpaActiveDialog::ConnectionsFolder {
                    self.closed = true;
                    WndProcResult::Closed
                } else {
                    self.open_dialog(NcpaActiveDialog::ConnectionsFolder);
                    WndProcResult::Handled
                }
            }
            _ => WndProcResult::Unhandled,
        }
    }

    /// Dispatches a `RecompAccel` keystroke through `ACCEL_NCPA` into `WM_COMMAND`.
    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        if let Some(accel) = ACCEL_NCPA
            .iter()
            .find(|a| a.virt == virt && a.key == key)
        {
            return self.wm_command(accel.cmd as usize, 0);
        }
        WndProcResult::Unhandled
    }

    /// Real Win32 `WM_COMMAND` handler (control ID in low 16 bits of `wparam`, notify in high 16 bits).
    pub fn wm_command(&mut self, wparam: usize, _lparam: isize) -> WndProcResult {
        let cmd_id = (wparam & 0xFFFF) as u32;
        let _notify_code = ((wparam >> 16) & 0xFFFF) as u16;

        // Global menu & accelerator commands
        match cmd_id {
            IDM_FILE_STATUS | IDC_NCPA_BTN_STATUS => {
                if self.current_adapter().status == AdapterStatus::Connected {
                    self.open_dialog(NcpaActiveDialog::StatusGeneral);
                }
                return WndProcResult::Handled;
            }
            IDM_FILE_PROPERTIES | IDC_NCPA_BTN_PROPERTIES | IDC_PSB_PROPERTIES => {
                self.open_dialog(NcpaActiveDialog::AdapterProperties);
                return WndProcResult::Handled;
            }
            IDM_FILE_ENABLE_DISABLE | IDC_NCPA_BTN_TOGGLE_ENABLE | IDC_PSB_DISCONNECT => {
                let new_status = self.toggle_disable_adapter();
                if new_status == AdapterStatus::Disabled
                    && matches!(
                        self.active_dialog,
                        NcpaActiveDialog::StatusGeneral | NcpaActiveDialog::StatusSupport
                    )
                {
                    self.open_dialog(NcpaActiveDialog::ConnectionsFolder);
                }
                return WndProcResult::Handled;
            }
            IDM_FILE_REPAIR | IDC_NCPA_BTN_REPAIR | IDC_PSB_REPAIR => {
                if self.current_adapter().status != AdapterStatus::Disabled {
                    self.start_repair();
                }
                return WndProcResult::Handled;
            }
            IDM_VIEW_REFRESH | IDC_NCPA_BTN_REFRESH => {
                self.refresh_count += 1;
                self.sync_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_TILES => {
                self.view_mode = FolderViewMode::Tiles;
                return WndProcResult::Handled;
            }
            IDM_VIEW_ICONS => {
                self.view_mode = FolderViewMode::Icons;
                return WndProcResult::Handled;
            }
            IDM_VIEW_LIST => {
                self.view_mode = FolderViewMode::List;
                return WndProcResult::Handled;
            }
            IDM_VIEW_DETAILS => {
                self.view_mode = FolderViewMode::Details;
                return WndProcResult::Handled;
            }
            IDM_FILE_CLOSE => {
                self.closed = true;
                return WndProcResult::Closed;
            }
            _ => {}
        }

        // Per-dialog control commands
        match self.active_dialog {
            NcpaActiveDialog::ConnectionsFolder => WndProcResult::Unhandled,
            NcpaActiveDialog::StatusGeneral => match cmd_id {
                IDC_PSB_SUPPORT_TAB => {
                    self.open_dialog(NcpaActiveDialog::StatusSupport);
                    WndProcResult::Handled
                }
                IDCANCEL | IDOK => {
                    self.open_dialog(NcpaActiveDialog::ConnectionsFolder);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            NcpaActiveDialog::StatusSupport => match cmd_id {
                IDC_PSB_DETAILS => {
                    self.open_dialog(NcpaActiveDialog::ConnectionDetails);
                    WndProcResult::Handled
                }
                IDC_PSB_GENERAL_TAB => {
                    self.open_dialog(NcpaActiveDialog::StatusGeneral);
                    WndProcResult::Handled
                }
                IDCANCEL | IDOK => {
                    self.open_dialog(NcpaActiveDialog::ConnectionsFolder);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            NcpaActiveDialog::ConnectionDetails => match cmd_id {
                IDOK | IDCANCEL => {
                    self.open_dialog(NcpaActiveDialog::StatusSupport);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            NcpaActiveDialog::AdapterProperties => match cmd_id {
                IDC_PSB_COMP_PROPERTIES => {
                    let is_tcpip = self
                        .current_adapter()
                        .components
                        .get(self.selected_component)
                        .map(|c| c.name.contains("TCP/IP") && c.enabled)
                        .unwrap_or(false);
                    if is_tcpip {
                        self.open_dialog(NcpaActiveDialog::TcpIpv4Properties);
                    }
                    WndProcResult::Handled
                }
                IDC_CHK_SHOW_ICON => {
                    self.pending_show_icon = !self.pending_show_icon;
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_CHK_NOTIFY_LIMITED => {
                    self.pending_notify_limited = !self.pending_notify_limited;
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                }
                IDOK => {
                    let show_icon = self.pending_show_icon;
                    let notify_limited = self.pending_notify_limited;
                    let adapter = self.current_adapter_mut();
                    adapter.show_tray_icon = show_icon;
                    adapter.notify_limited = notify_limited;
                    self.open_dialog(NcpaActiveDialog::ConnectionsFolder);
                    WndProcResult::Handled
                }
                IDCANCEL => {
                    self.open_dialog(NcpaActiveDialog::ConnectionsFolder);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            NcpaActiveDialog::TcpIpv4Properties => match cmd_id {
                IDC_IPADDR_DHCP => {
                    self.pending_tcpip.obtain_ip_auto = true;
                    self.pending_error.clear();
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_IPADDR_FIXED => {
                    self.pending_tcpip.obtain_ip_auto = false;
                    // Windows XP forces manual DNS when static IP is chosen.
                    self.pending_tcpip.obtain_dns_auto = false;
                    self.pending_error.clear();
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_DNS_DHCP => {
                    if self.pending_tcpip.obtain_ip_auto {
                        self.pending_tcpip.obtain_dns_auto = true;
                        self.pending_error.clear();
                        self.sync_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_DNS_FIXED => {
                    self.pending_tcpip.obtain_dns_auto = false;
                    self.pending_error.clear();
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                }
                IDOK => {
                    if self.apply_tcpip_settings().is_ok() {
                        self.open_dialog(NcpaActiveDialog::AdapterProperties);
                    }
                    WndProcResult::Handled
                }
                IDCANCEL => {
                    self.pending_tcpip = self.current_adapter().tcpip.clone();
                    self.pending_error.clear();
                    self.open_dialog(NcpaActiveDialog::AdapterProperties);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            NcpaActiveDialog::RepairProgress => match cmd_id {
                IDOK | IDCANCEL => {
                    if self.repair_step_index + 1 >= REPAIR_STEPS.len() {
                        self.open_dialog(NcpaActiveDialog::StatusSupport);
                    }
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
        }
    }

    /// Real Win32 `WM_NOTIFY` handler (`LVN_ITEMCHANGED`, `NM_DBLCLK`, `TCN_SELCHANGE`, `PSN_APPLY`, `PSN_RESET`).
    pub fn wm_notify(&mut self, control_id: u32, notify_code: i32, item_index: i32) -> WndProcResult {
        match (self.active_dialog, control_id, notify_code) {
            (NcpaActiveDialog::ConnectionsFolder, IDC_NCPA_LISTVIEW, LVN_ITEMCHANGED) => {
                if item_index >= 0 && (item_index as usize) < self.adapters.len() {
                    self.select_adapter(item_index as usize);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (NcpaActiveDialog::ConnectionsFolder, IDC_NCPA_LISTVIEW, NM_DBLCLK) => {
                if item_index >= 0 && (item_index as usize) < self.adapters.len() {
                    self.select_adapter(item_index as usize);
                }
                if self.current_adapter().status == AdapterStatus::Connected {
                    self.open_dialog(NcpaActiveDialog::StatusGeneral);
                } else {
                    self.open_dialog(NcpaActiveDialog::AdapterProperties);
                }
                WndProcResult::Handled
            }
            (NcpaActiveDialog::AdapterProperties, IDC_LVW_COMPONENTS, LVN_ITEMCHANGED) => {
                let len = self.current_adapter().components.len();
                if item_index >= 0 && (item_index as usize) < len {
                    self.selected_component = item_index as usize;
                    self.sync_dialog_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (NcpaActiveDialog::AdapterProperties, IDC_LVW_COMPONENTS, NM_DBLCLK) => {
                let len = self.current_adapter().components.len();
                if item_index >= 0 && (item_index as usize) < len {
                    self.selected_component = item_index as usize;
                    let is_tcpip = self.current_adapter().components[self.selected_component]
                        .name
                        .contains("TCP/IP");
                    if is_tcpip {
                        self.open_dialog(NcpaActiveDialog::TcpIpv4Properties);
                    } else {
                        let comp_idx = self.selected_component;
                        let comp = &mut self.current_adapter_mut().components[comp_idx];
                        comp.enabled = !comp.enabled;
                        self.sync_dialog_controls();
                    }
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (NcpaActiveDialog::StatusGeneral, _, TCN_SELCHANGE) => {
                self.open_dialog(NcpaActiveDialog::StatusSupport);
                WndProcResult::Handled
            }
            (NcpaActiveDialog::StatusSupport, _, TCN_SELCHANGE) => {
                self.open_dialog(NcpaActiveDialog::StatusGeneral);
                WndProcResult::Handled
            }
            (NcpaActiveDialog::TcpIpv4Properties, _, PSN_APPLY) => {
                let _ = self.apply_tcpip_settings();
                WndProcResult::Handled
            }
            (NcpaActiveDialog::TcpIpv4Properties, _, PSN_RESET) => {
                self.pending_tcpip = self.current_adapter().tcpip.clone();
                self.pending_error.clear();
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            (NcpaActiveDialog::TcpIpv4Properties, _, IPN_FIELDCHANGED) => {
                self.pending_error.clear();
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    /// Real Win32 `WM_SIZE` handler: updates `client_size` and reflows anchored child HWNDs.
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
        if self.active_dialog == NcpaActiveDialog::ConnectionsFolder {
            let status_h = 22;
            let margin = 10;
            let list_top = 40;
            for child in &mut self.dialog_tree.children {
                match child.control_id {
                    IDC_NCPA_LISTVIEW => {
                        child.rect = PxRect {
                            x: margin,
                            y: list_top,
                            w: (width - margin * 2).max(40),
                            h: (height - list_top - status_h - 6).max(40),
                        };
                    }
                    IDC_NCPA_STATUSBAR => {
                        child.rect = PxRect {
                            x: 0,
                            y: (height - status_h).max(0),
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

    /// Renders the active `RecompDialogTree` plus Win32 custom control overlays into an RGBA32 buffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, XP_DIALOG_BG_RGBA);
        let w = width as usize;
        let h = height as usize;

        for child in &self.dialog_tree.children {
            if !child.visible {
                continue;
            }
            let r = child.rect;
            match child.class_name {
                "SysIPAddress32" => {
                    let bg = if child.enabled {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        [0xEC, 0xE9, 0xD8, 0xFF]
                    };
                    fill_rect(&mut buf, w, h, r, bg);
                    draw_border(&mut buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
                    let txt_col = if child.enabled {
                        [0x00, 0x00, 0x00, 0xFF]
                    } else {
                        [0x70, 0x6F, 0x64, 0xFF]
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 5,
                        r.y + 4,
                        &child.text,
                        txt_col,
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
                "msctls_progress32" => {
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_border(&mut buf, w, h, r, [0x68, 0x68, 0x68, 0xFF]);
                    let total = REPAIR_STEPS.len().max(1) as i32;
                    let step = (self.repair_step_index as i32 + 1).min(total);
                    let fill_w = ((r.w - 4).max(0) * step) / total;
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 2,
                            y: r.y + 2,
                            w: fill_w,
                            h: (r.h - 4).max(0),
                        },
                        [0x28, 0xB4, 0x28, 0xFF],
                    );
                }
                "msctls_statusbar32" => {
                    fill_rect(&mut buf, w, h, r, [0xEC, 0xE9, 0xD8, 0xFF]);
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: r.x,
                            y: r.y,
                            w: r.w,
                            h: 1,
                        },
                        [0xAC, 0xA8, 0x99, 0xFF],
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 6,
                        r.y + 4,
                        &child.text,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 6,
                    );
                }
                "SysListView32" => {
                    self.render_listview_rows(&mut buf, w, h, child.control_id, r);
                }
                "BUTTON" => {
                    let kind = child.style & 0x000F;
                    if kind == BS_AUTOCHECKBOX || kind == BS_AUTORADIOBUTTON {
                        fill_rect(&mut buf, w, h, r, XP_DIALOG_BG_RGBA);
                        let bx = PxRect {
                            x: r.x,
                            y: r.y + 1,
                            w: 12,
                            h: 12,
                        };
                        fill_rect(&mut buf, w, h, bx, [0xFF, 0xFF, 0xFF, 0xFF]);
                        draw_border(&mut buf, w, h, bx, [0x1C, 0x51, 0x80, 0xFF]);
                        if child.checked {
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
                        let clean = child.text.replace('&', "");
                        let fg = if child.enabled {
                            [0x00, 0x00, 0x00, 0xFF]
                        } else {
                            [0x80, 0x80, 0x80, 0xFF]
                        };
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 17,
                            r.y + 1,
                            &clean,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w,
                        );
                    }
                }
                _ => {}
            }
        }
        buf
    }

    /// Handles left mouse clicks on listviews, checkboxes, radio buttons, and action buttons.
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
                c.rect.contains(x, y)
            })
            .map(|c| (c.control_id, c.class_name, c.rect));

        let Some((cid, class_name, rect)) = hit else {
            return WndProcResult::Unhandled;
        };

        match class_name {
            "SysListView32" => {
                let header_h = 18;
                let row = ((y - (rect.y + 1 + header_h)).max(0) / 18) as i32;
                self.wm_notify(cid, LVN_ITEMCHANGED, row)
            }
            _ => self.wm_command(cid as usize, 0),
        }
    }

    fn render_listview_rows(&self, buf: &mut [u8], w: usize, h: usize, control_id: u32, r: PxRect) {
        let header_h = 18;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 1,
                y: r.y + 1,
                w: (r.w - 2).max(0),
                h: header_h,
            },
            [0xEB, 0xEA, 0xDB, 0xFF],
        );
        let row_h = 18;
        match control_id {
            IDC_NCPA_LISTVIEW => {
                draw_text_rgba32(
                    buf,
                    w,
                    r.x + 6,
                    r.y + 3,
                    "Name                        Status          Device Name",
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    r.x + r.w - 4,
                );
                for (idx, adapter) in self.adapters.iter().enumerate() {
                    let ry = r.y + 1 + header_h + (idx as i32) * row_h;
                    if ry + row_h >= r.y + r.h {
                        break;
                    }
                    let selected = idx == self.selected_adapter;
                    if selected {
                        fill_rect(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: r.x + 2,
                                y: ry,
                                w: (r.w - 4).max(0),
                                h: row_h,
                            },
                            [0x31, 0x6A, 0xC5, 0xFF],
                        );
                    }
                    let fg = if selected {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        [0x00, 0x00, 0x00, 0xFF]
                    };
                    let line = format!(
                        "{}  |  {}  |  {}",
                        adapter.name,
                        adapter.status.label(),
                        adapter.device_name
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 6,
                        ry + 3,
                        &line,
                        fg,
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
            }
            IDC_LVW_COMPONENTS => {
                draw_text_rgba32(
                    buf,
                    w,
                    r.x + 6,
                    r.y + 3,
                    "Component",
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    r.x + r.w - 4,
                );
                for (idx, comp) in self.current_adapter().components.iter().enumerate() {
                    let ry = r.y + 1 + header_h + (idx as i32) * row_h;
                    if ry + row_h >= r.y + r.h {
                        break;
                    }
                    let selected = idx == self.selected_component;
                    if selected {
                        fill_rect(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: r.x + 2,
                                y: ry,
                                w: (r.w - 4).max(0),
                                h: row_h,
                            },
                            [0x31, 0x6A, 0xC5, 0xFF],
                        );
                    }
                    let fg = if selected {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        [0x00, 0x00, 0x00, 0xFF]
                    };
                    let mark = if comp.enabled { "[x] " } else { "[ ] " };
                    let line = format!("{}{}", mark, comp.name);
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 6,
                        ry + 3,
                        &line,
                        fg,
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
            }
            IDC_DETAILS_LIST => {
                draw_text_rgba32(
                    buf,
                    w,
                    r.x + 6,
                    r.y + 3,
                    "Property                 Value",
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    r.x + r.w - 4,
                );
                let adapter = self.current_adapter();
                let rows = [
                    ("Physical Address", adapter.mac_address.clone()),
                    ("IP Address", adapter.tcpip.ip_address.format()),
                    ("Subnet Mask", adapter.tcpip.subnet_mask.format()),
                    ("Default Gateway", adapter.tcpip.default_gateway.format()),
                    ("DHCP Server", adapter.dhcp_server.format()),
                    ("DNS Server", adapter.tcpip.preferred_dns.format()),
                ];
                for (idx, (k, v)) in rows.iter().enumerate() {
                    let ry = r.y + 1 + header_h + (idx as i32) * row_h;
                    if ry + row_h >= r.y + r.h {
                        break;
                    }
                    let line = format!("{}: {}", k, v);
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 6,
                        ry + 3,
                        &line,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
            }
            _ => {}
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
        assert_eq!(NCPA_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(NCPA_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_NCPA.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_NETWORK_CONNECTIONS.controls.len(), 7);
        assert_eq!(DLG_STATMON_GENERAL_LAN.controls.len(), 19);
        assert_eq!(DLG_STATMON_SUPPORT.controls.len(), 13);
        assert_eq!(DLG_NETWORK_CONNECTION_DETAILS.controls.len(), 3);
        assert_eq!(DLG_LAN_NETWORKING.controls.len(), 14);
        assert_eq!(DLG_TCP_IPADDR.controls.len(), 19);
        assert_eq!(DLG_REPAIR_PROGRESS.controls.len(), 4);

        assert_eq!(MENU_NCPA_MAIN.len(), 5);
        assert_eq!(MENU_FILE_ITEMS.len(), 12);
        assert_eq!(MENU_ADAPTER_CONTEXT.len(), 10);
    }

    #[test]
    fn all_dialogs_instantiate_in_exact_hwnd_order() {
        let base_hwnd = 0x0002_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        for spec in NCPA_DIALOGS {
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
    fn lan_and_wifi_status_and_disable_enable_dispatch() {
        let mut ncpa = NcpaCplRecomp::new();
        assert_eq!(ncpa.adapters.len(), 2);
        assert_eq!(ncpa.current_adapter().name, "Local Area Connection");

        // Select Wi-Fi adapter via WM_NOTIFY LVN_ITEMCHANGED
        assert_eq!(
            ncpa.wnd_proc(WM_NOTIFY, IDC_NCPA_LISTVIEW as usize, make_notify_lparam(LVN_ITEMCHANGED, 1)),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.current_adapter().name, "Wireless Network Connection");

        // Open Status dialog via WM_COMMAND
        assert_eq!(
            ncpa.wnd_proc(WM_COMMAND, IDC_NCPA_BTN_STATUS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::StatusGeneral);
        assert_eq!(
            ncpa.dialog_tree.get_dlg_item_text(IDC_STAT_SPEED_VAL),
            Some("54.0 Mbps")
        );
        assert!(ncpa
            .dialog_tree
            .get_dlg_item_text(IDC_STAT_SIGNAL_VAL)
            .unwrap()
            .contains("vibeOS-WLAN"));

        // Tick 1 Hz timer and verify duration and packet counters advance
        assert_eq!(ncpa.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        assert_eq!(
            ncpa.dialog_tree.get_dlg_item_text(IDC_STAT_DURATION_VAL),
            Some("00:02:01")
        );

        // Disable Wi-Fi adapter from Status dialog returns to folder view
        assert_eq!(
            ncpa.wnd_proc(WM_COMMAND, IDC_PSB_DISCONNECT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.current_adapter().status, AdapterStatus::Disabled);
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::ConnectionsFolder);
        assert_eq!(
            ncpa.dialog_tree.get_dlg_item_text(IDC_NCPA_BTN_TOGGLE_ENABLE),
            Some("&Enable")
        );

        // Re-enable Wi-Fi adapter
        assert_eq!(
            ncpa.wnd_proc(WM_COMMAND, IDC_NCPA_BTN_TOGGLE_ENABLE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.current_adapter().status, AdapterStatus::Connected);
    }

    #[test]
    fn properties_and_tcpip_v4_validation_and_commit() {
        let mut ncpa = NcpaCplRecomp::new();

        // Open Properties via Alt+Enter accelerator
        assert_eq!(
            ncpa.dispatch_accel(FVIRTKEY | FALT, VK_RETURN),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::AdapterProperties);

        // Double-click TCP/IP component (index 3) to open IDD_TCP_IPADDR
        assert_eq!(
            ncpa.wm_notify(IDC_LVW_COMPONENTS, NM_DBLCLK, 3),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::TcpIpv4Properties);

        // Switch to static IPv4; DNS auto becomes unchecked too
        assert_eq!(
            ncpa.wm_command(IDC_IPADDR_FIXED as usize, 0),
            WndProcResult::Handled
        );
        assert!(!ncpa.pending_tcpip.obtain_ip_auto);
        assert!(!ncpa.pending_tcpip.obtain_dns_auto);

        // Reject non-contiguous subnet mask on IDOK
        ncpa.set_pending_ipv4_field(IDC_IPADDR_IP, "192.168.10.50")
            .unwrap();
        ncpa.set_pending_ipv4_field(IDC_IPADDR_SUB, "255.0.255.0")
            .unwrap();
        assert_eq!(ncpa.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::TcpIpv4Properties);
        assert!(!ncpa.pending_error.is_empty());

        // Fix subnet mask, gateway, DNS, and commit
        ncpa.set_pending_ipv4_field(IDC_IPADDR_SUB, "255.255.255.0")
            .unwrap();
        ncpa.set_pending_ipv4_field(IDC_IPADDR_GATE, "192.168.10.1")
            .unwrap();
        ncpa.set_pending_ipv4_field(IDC_DNS_PRIMARY, "1.1.1.1")
            .unwrap();
        ncpa.set_pending_ipv4_field(IDC_DNS_SECONDARY, "8.8.4.4")
            .unwrap();
        assert_eq!(ncpa.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::AdapterProperties);

        let tcpip = &ncpa.current_adapter().tcpip;
        assert!(!tcpip.obtain_ip_auto);
        assert_eq!(tcpip.ip_address, Ipv4Addr::new(192, 168, 10, 50));
        assert_eq!(tcpip.subnet_mask, Ipv4Addr::new(255, 255, 255, 0));
        assert_eq!(tcpip.default_gateway, Ipv4Addr::new(192, 168, 10, 1));
        assert_eq!(tcpip.preferred_dns, Ipv4Addr::new(1, 1, 1, 1));
        assert_eq!(tcpip.alternate_dns, Some(Ipv4Addr::new(8, 8, 4, 4)));
    }

    #[test]
    fn repair_sequence_and_support_details_flow() {
        let mut ncpa = NcpaCplRecomp::new();
        assert_eq!(
            ncpa.wm_command(IDC_NCPA_BTN_STATUS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            ncpa.wm_command(IDC_PSB_SUPPORT_TAB as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::StatusSupport);

        // Open Details modal and close it
        assert_eq!(
            ncpa.wm_command(IDC_PSB_DETAILS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::ConnectionDetails);
        assert_eq!(ncpa.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::StatusSupport);

        // Trigger Repair and step through to completion
        assert_eq!(
            ncpa.wm_command(IDC_PSB_REPAIR as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::RepairProgress);
        assert_eq!(ncpa.current_adapter().status, AdapterStatus::Repairing);

        ncpa.finish_repair();
        assert_eq!(ncpa.current_adapter().status, AdapterStatus::Connected);
        assert_eq!(ncpa.repair_count, 1);
        assert_eq!(ncpa.wm_command(IDOK as usize, 0), WndProcResult::Handled);
        assert_eq!(ncpa.active_dialog, NcpaActiveDialog::StatusSupport);
    }

    #[test]
    fn wm_size_and_render_rgba32_produce_valid_frames() {
        let mut ncpa = NcpaCplRecomp::new();
        assert_eq!(
            ncpa.wnd_proc(WM_SIZE, 0, make_lparam(640, 400)),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.dialog_tree.client_size.w, 640);
        assert_eq!(ncpa.dialog_tree.client_size.h, 400);

        let list = ncpa
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_NCPA_LISTVIEW)
            .unwrap();
        assert_eq!(list.rect.w, 620);

        let frame = ncpa.render_rgba32(640, 400);
        assert_eq!(frame.len(), 640 * 400 * 4);
        assert!(frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        // Render TCP/IP v4 dialog as well
        ncpa.open_dialog(NcpaActiveDialog::TcpIpv4Properties);
        let tcpip_frame = ncpa.render_rgba32(420, 380);
        assert_eq!(tcpip_frame.len(), 420 * 380 * 4);
        assert!(tcpip_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        // Refresh accelerator increments refresh_count
        assert_eq!(ncpa.dispatch_accel(FVIRTKEY, VK_F5), WndProcResult::Handled);
        assert_eq!(ncpa.refresh_count, 1);
    }

    #[test]
    fn mouse_clicks_select_adapter_open_tcpip_and_toggle_dhcp() {
        let mut ncpa = NcpaCplRecomp::new();
        ncpa.wnd_proc(WM_SIZE, 0, make_lparam(640, 400));
        let frame0 = ncpa.render_rgba32(640, 400);

        // Click second row in connections listview
        let list_rect = ncpa
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_NCPA_LISTVIEW)
            .unwrap()
            .rect;
        assert_eq!(
            ncpa.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((list_rect.x + 20) as i16, (list_rect.y + 19 + 22) as i16),
            ),
            WndProcResult::Handled
        );
        assert_eq!(ncpa.selected_adapter, 1);
        let frame1 = ncpa.render_rgba32(640, 400);
        assert_ne!(frame0, frame1);

        // Open TCP/IP v4 properties and click "Use the following IP address" radio
        ncpa.open_dialog(NcpaActiveDialog::TcpIpv4Properties);
        let frame_dhcp = ncpa.render_rgba32(420, 380);
        let static_radio = ncpa
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_IPADDR_FIXED)
            .unwrap()
            .rect;
        assert_eq!(
            ncpa.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((static_radio.x + 8) as i16, (static_radio.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert!(!ncpa.pending_tcpip.obtain_ip_auto);
        let frame_static = ncpa.render_rgba32(420, 380);
        assert_ne!(frame_dhcp, frame_static);
    }
}
