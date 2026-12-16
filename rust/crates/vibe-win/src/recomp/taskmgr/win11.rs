//! Reassembled Windows 11 Task Manager (`Taskmgr.exe`, WinUI 3 + Mica).
//!
//! Reassembles the Windows 11 22H2/23H2/24H2 `Taskmgr.exe` Win32 host and XAML Islands
//! (`NavigationView` + DWM Mica backdrop) UI: 13 `RecompDialogSpec` templates (132 controls)
//! using `Segoe UI` 9pt (`DialogBaseUnits::SEGOE_UI_9`), 7 `RecompMenuSpec` trees, 12
//! `RecompAccel` entries, 48 string table entries, and the live `Win11TaskMgrRecomp` state
//! machine driving `RecompDialogTree` in exact `DLGTEMPLATE` HWND creation order.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata, DWM Mica constants, and Win32 message/command IDs
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "Taskmgr.exe";
pub const PE_SUBSYSTEM_VERSION: &str = "10.0.22621";
pub const WINDOW_CLASS_NAME: &str = "TaskManagerWindow";
pub const XAML_HOST_CLASS_NAME: &str = "Windows.UI.Composition.DesktopWindowContentBridge";

// DWM Mica backdrop attributes (dwmapi.h, Windows 11 22H2+)
pub const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
pub const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
pub const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
pub const DWMWCP_ROUND: u32 = 2;
pub const DWMSBT_MAINWINDOW: u32 = 2; // Mica
pub const DWMSBT_TABBEDWINDOW: u32 = 4; // Mica Alt

// Win32 window and dialog messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;

// Virtual key codes used by interactive dispatch
const VK_BACK: u32 = 0x08;
const VK_RETURN: u32 = 0x0D;
const VK_ESCAPE: u32 = 0x1B;
const VK_SPACE: u32 = 0x20;
const VK_UP: u32 = 0x26;
const VK_DOWN: u32 = 0x28;
const VK_DELETE: u32 = 0x2E;
const VK_F5: u32 = 0x74;

// Notification codes
pub const LBN_SELCHANGE: u32 = 1;
pub const EN_CHANGE: u32 = 0x0300;
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // (LVN_FIRST - 1) = (-100 - 1) as u32
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // (TCN_FIRST - 1) = (-550 - 1) as u32

// Common Win32 window and control styles
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_THICKFRAME: u32 = 0x0004_0000;
const WS_MINIMIZEBOX: u32 = 0x0002_0000;
const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;
const DS_SHELLFONT: u32 = 0x0000_0048;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const BS_GROUPBOX: u32 = 0x0000_0007;
const SS_LEFT: u32 = 0x0000_0000;
const SS_RIGHT: u32 = 0x0000_0002;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const LBS_NOTIFY: u32 = 0x0000_0001;
const LVS_REPORT: u32 = 0x0000_0001;
const LVS_SINGLESEL: u32 = 0x0000_0004;
const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

const MAIN_DLG_STYLE: u32 = WS_POPUP
    | WS_CAPTION
    | WS_SYSMENU
    | WS_THICKFRAME
    | WS_MINIMIZEBOX
    | WS_MAXIMIZEBOX
    | WS_CLIPCHILDREN
    | DS_SHELLFONT;
const PAGE_DLG_STYLE: u32 = WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | DS_SETFONT;
const MODAL_DLG_STYLE: u32 =
    WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT;

const CTRL_BTN: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const CTRL_DEFBTN: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const CTRL_CHECK: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const CTRL_RADIO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON;
const CTRL_GROUP: u32 = WS_CHILD | WS_VISIBLE | BS_GROUPBOX;
const CTRL_STATIC: u32 = WS_CHILD | WS_VISIBLE | SS_LEFT;
const CTRL_STATIC_R: u32 = WS_CHILD | WS_VISIBLE | SS_RIGHT;
const CTRL_EDIT: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL;
const CTRL_LISTBOX: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | LBS_NOTIFY;
const CTRL_LISTVIEW: u32 =
    WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS;
const CTRL_COMBO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST;

// RT_DIALOG resource IDs
pub const IDD_MAINWND: u32 = 10000;
pub const IDD_PROCPAGE: u32 = 10100;
pub const IDD_PERFPAGE: u32 = 10101;
pub const IDD_APPHISTORYPAGE: u32 = 10102;
pub const IDD_STARTUPPAGE: u32 = 10103;
pub const IDD_USERSPAGE: u32 = 10104;
pub const IDD_DETAILSPAGE: u32 = 10105;
pub const IDD_SERVICESPAGE: u32 = 10106;
pub const IDD_SETTINGSPAGE: u32 = 10107;
pub const IDD_RUN_NEW_TASK: u32 = 10200;
pub const IDD_AFFINITY: u32 = 10201;
pub const IDD_EFFICIENCY_CONFIRM: u32 = 10202;
pub const IDD_SELECT_COLUMNS: u32 = 10203;

// RT_MENU resource IDs
pub const IDR_PROC_CONTEXT: u32 = 20100;
pub const IDR_DETAILS_CONTEXT: u32 = 20101;
pub const IDR_PERF_CONTEXT: u32 = 20102;
pub const IDR_STARTUP_CONTEXT: u32 = 20103;
pub const IDR_SERVICES_CONTEXT: u32 = 20104;
pub const IDR_TRAY_MENU: u32 = 20105;
pub const IDR_VIEW_SPEED_MENU: u32 = 20106;

// RT_ACCELERATOR resource ID
pub const IDR_ACCELERATORS: u32 = 20200;

// Main shell control IDs
pub const IDC_NAV_TOGGLE: u32 = 1001;
pub const IDC_NAV_LIST: u32 = 1002;
pub const IDC_SEARCH_BOX: u32 = 1003;
pub const IDC_PAGE_HOST: u32 = 1004;
pub const IDC_NAV_SETTINGS: u32 = 1005;

// Processes page control IDs
pub const IDC_PROC_TITLE: u32 = 1100;
pub const IDC_PROC_RUN_NEW: u32 = 1101;
pub const IDC_PROC_END_TASK: u32 = 1102;
pub const IDC_PROC_EFFICIENCY: u32 = 1103;
pub const IDC_PROC_COLLAPSE: u32 = 1104;
pub const IDC_PROC_LIST: u32 = 1105;
pub const IDC_PROC_SUMMARY: u32 = 1106;

// Performance page control IDs
pub const IDC_PERF_TITLE: u32 = 1200;
pub const IDC_PERF_COPY: u32 = 1201;
pub const IDC_PERF_RESMON: u32 = 1202;
pub const IDC_PERF_SIDEBAR: u32 = 1203;
pub const IDC_PERF_GRAPH: u32 = 1204;
pub const IDC_PERF_DEVICE_TITLE: u32 = 1205;
pub const IDC_PERF_UTIL_LABEL: u32 = 1206;
pub const IDC_PERF_UTIL_VAL: u32 = 1207;
pub const IDC_PERF_SPEED_LABEL: u32 = 1208;
pub const IDC_PERF_SPEED_VAL: u32 = 1209;
pub const IDC_PERF_PROCS_LABEL: u32 = 1210;
pub const IDC_PERF_PROCS_VAL: u32 = 1211;
pub const IDC_PERF_THREADS_LABEL: u32 = 1212;
pub const IDC_PERF_THREADS_VAL: u32 = 1213;
pub const IDC_PERF_HANDLES_LABEL: u32 = 1214;
pub const IDC_PERF_HANDLES_VAL: u32 = 1215;
pub const IDC_PERF_UPTIME_LABEL: u32 = 1216;
pub const IDC_PERF_UPTIME_VAL: u32 = 1217;
pub const IDC_PERF_BASE_SPEED: u32 = 1218;
pub const IDC_PERF_SOCKETS: u32 = 1219;
pub const IDC_PERF_CORES: u32 = 1220;
pub const IDC_PERF_LOGICAL: u32 = 1221;
pub const IDC_PERF_VIRT: u32 = 1222;
pub const IDC_PERF_CACHE_L1: u32 = 1223;
pub const IDC_PERF_CACHE_L2: u32 = 1224;
pub const IDC_PERF_CACHE_L3: u32 = 1225;
pub const IDC_PERF_MEM_INUSE: u32 = 1226;
pub const IDC_PERF_MEM_AVAIL: u32 = 1227;
pub const IDC_PERF_MEM_COMMIT: u32 = 1228;
pub const IDC_PERF_MEM_CACHED: u32 = 1229;
pub const IDC_PERF_MEM_PAGED: u32 = 1230;
pub const IDC_PERF_MEM_NONPAGED: u32 = 1231;

// App history page control IDs
pub const IDC_APPHIST_TITLE: u32 = 1300;
pub const IDC_APPHIST_DELETE: u32 = 1301;
pub const IDC_APPHIST_SINCE: u32 = 1302;
pub const IDC_APPHIST_LIST: u32 = 1303;

// Startup apps page control IDs
pub const IDC_STARTUP_TITLE: u32 = 1400;
pub const IDC_STARTUP_ENABLE: u32 = 1401;
pub const IDC_STARTUP_DISABLE: u32 = 1402;
pub const IDC_STARTUP_OPENLOC: u32 = 1403;
pub const IDC_STARTUP_PROPS: u32 = 1404;
pub const IDC_STARTUP_BIOS_TIME: u32 = 1405;
pub const IDC_STARTUP_LIST: u32 = 1406;

// Users page control IDs
pub const IDC_USERS_TITLE: u32 = 1500;
pub const IDC_USERS_DISCONNECT: u32 = 1501;
pub const IDC_USERS_MANAGE: u32 = 1502;
pub const IDC_USERS_LIST: u32 = 1503;

// Details page control IDs
pub const IDC_DETAILS_TITLE: u32 = 1600;
pub const IDC_DETAILS_RUN_NEW: u32 = 1601;
pub const IDC_DETAILS_END_TASK: u32 = 1602;
pub const IDC_DETAILS_END_TREE: u32 = 1603;
pub const IDC_DETAILS_EFFICIENCY: u32 = 1604;
pub const IDC_DETAILS_AFFINITY: u32 = 1605;
pub const IDC_DETAILS_DUMP: u32 = 1606;
pub const IDC_DETAILS_LIST: u32 = 1607;

// Services page control IDs
pub const IDC_SVC_TITLE: u32 = 1700;
pub const IDC_SVC_START: u32 = 1701;
pub const IDC_SVC_STOP: u32 = 1702;
pub const IDC_SVC_RESTART: u32 = 1703;
pub const IDC_SVC_OPEN_MMC: u32 = 1704;
pub const IDC_SVC_LIST: u32 = 1705;

// Settings page control IDs
pub const IDC_SET_TITLE: u32 = 1800;
pub const IDC_SET_GRP_GENERAL: u32 = 1801;
pub const IDC_SET_STARTPAGE_LBL: u32 = 1802;
pub const IDC_SET_STARTPAGE_CMB: u32 = 1803;
pub const IDC_SET_SPEED_LBL: u32 = 1804;
pub const IDC_SET_SPEED_CMB: u32 = 1805;
pub const IDC_SET_GRP_WINMGR: u32 = 1806;
pub const IDC_SET_ALWAYSONTOP: u32 = 1807;
pub const IDC_SET_MINONUSE: u32 = 1808;
pub const IDC_SET_HIDEWHENMIN: u32 = 1809;
pub const IDC_SET_GRP_OTHER: u32 = 1810;
pub const IDC_SET_FULLACCOUNT: u32 = 1811;
pub const IDC_SET_ALLHIST: u32 = 1812;
pub const IDC_SET_EFF_CONFIRM: u32 = 1813;
pub const IDC_SET_GRP_THEME: u32 = 1814;
pub const IDC_SET_THEME_SYSTEM: u32 = 1815;
pub const IDC_SET_THEME_LIGHT: u32 = 1816;
pub const IDC_SET_THEME_DARK: u32 = 1817;
pub const IDC_SET_GRP_ABOUT: u32 = 1818;
pub const IDC_SET_ABOUT_TEXT: u32 = 1819;

// Modal dialog control IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_RUN_DESC: u32 = 2001;
pub const IDC_RUN_OPEN_LBL: u32 = 2002;
pub const IDC_RUN_OPEN_EDIT: u32 = 2003;
pub const IDC_RUN_ADMIN_CHK: u32 = 2004;
pub const IDC_RUN_BROWSE: u32 = 2005;

pub const IDC_AFF_DESC: u32 = 2100;
pub const IDC_AFF_ALL: u32 = 2101;
pub const IDC_AFF_CPU0: u32 = 2102;
pub const IDC_AFF_CPU1: u32 = 2103;
pub const IDC_AFF_CPU2: u32 = 2104;
pub const IDC_AFF_CPU3: u32 = 2105;
pub const IDC_AFF_CPU4: u32 = 2106;
pub const IDC_AFF_CPU5: u32 = 2107;
pub const IDC_AFF_CPU6: u32 = 2108;
pub const IDC_AFF_CPU7: u32 = 2109;

pub const IDC_EFF_DESC: u32 = 2201;
pub const IDC_EFF_DETAIL: u32 = 2202;
pub const IDC_EFF_DONTASK: u32 = 2203;

pub const IDC_COL_DESC: u32 = 2300;
pub const IDC_COL_PID: u32 = 2301;
pub const IDC_COL_STATUS: u32 = 2302;
pub const IDC_COL_USER: u32 = 2303;
pub const IDC_COL_CPU: u32 = 2304;
pub const IDC_COL_MEM: u32 = 2305;
pub const IDC_COL_DISK: u32 = 2306;
pub const IDC_COL_NET: u32 = 2307;
pub const IDC_COL_GPU: u32 = 2308;
pub const IDC_COL_GPU_ENG: u32 = 2309;
pub const IDC_COL_POWER: u32 = 2310;
pub const IDC_COL_EFFICIENCY: u32 = 2311;
pub const IDC_COL_CMDLINE: u32 = 2312;

// Menu and accelerator command IDs
pub const IDM_RUN_NEW_TASK: u16 = 41001;
pub const IDM_EXIT: u16 = 41002;
pub const IDM_REFRESH: u16 = 41003;
pub const IDM_END_TASK: u16 = 41004;
pub const IDM_END_PROCESS_TREE: u16 = 41005;
pub const IDM_EFFICIENCY_MODE: u16 = 41006;
pub const IDM_CREATE_DUMP: u16 = 41007;
pub const IDM_CREATE_KERNEL_DUMP_FULL: u16 = 41008;
pub const IDM_CREATE_KERNEL_DUMP_STACKS: u16 = 41009;
pub const IDM_GO_TO_DETAILS: u16 = 41010;
pub const IDM_OPEN_FILE_LOCATION: u16 = 41011;
pub const IDM_SEARCH_ONLINE: u16 = 41012;
pub const IDM_PROPERTIES: u16 = 41013;
pub const IDM_EXPAND_GROUP: u16 = 41014;
pub const IDM_ANALYZE_WAIT_CHAIN: u16 = 41015;
pub const IDM_SET_AFFINITY: u16 = 41016;

pub const IDM_PRIO_REALTIME: u16 = 41020;
pub const IDM_PRIO_HIGH: u16 = 41021;
pub const IDM_PRIO_ABOVENORMAL: u16 = 41022;
pub const IDM_PRIO_NORMAL: u16 = 41023;
pub const IDM_PRIO_BELOWNORMAL: u16 = 41024;
pub const IDM_PRIO_LOW: u16 = 41025;

pub const IDM_GRAPH_OVERALL: u16 = 41030;
pub const IDM_GRAPH_LOGICAL: u16 = 41031;
pub const IDM_GRAPH_NUMA: u16 = 41032;
pub const IDM_KERNEL_TIMES: u16 = 41033;
pub const IDM_VIEW_SUMMARY: u16 = 41034;
pub const IDM_VIEW_GRAPH_SUMMARY: u16 = 41035;
pub const IDM_COPY_PERF: u16 = 41036;
pub const IDM_OPEN_RESMON: u16 = 41037;

pub const IDM_STARTUP_ENABLE: u16 = 41040;
pub const IDM_STARTUP_DISABLE: u16 = 41041;
pub const IDM_SVC_START: u16 = 41042;
pub const IDM_SVC_STOP: u16 = 41043;
pub const IDM_SVC_RESTART: u16 = 41044;
pub const IDM_SVC_OPEN_MMC: u16 = 41045;
pub const IDM_DELETE_USAGE_HIST: u16 = 41046;
pub const IDM_USER_DISCONNECT: u16 = 41047;
pub const IDM_USER_MANAGE: u16 = 41048;

pub const IDM_SPEED_HIGH: u16 = 41050;
pub const IDM_SPEED_NORMAL: u16 = 41051;
pub const IDM_SPEED_LOW: u16 = 41052;
pub const IDM_SPEED_PAUSED: u16 = 41053;

pub const IDM_ALWAYSONTOP: u16 = 41060;
pub const IDM_MINIMIZEONUSE: u16 = 41061;
pub const IDM_HIDEWHENMIN: u16 = 41062;
pub const IDM_RESTORE: u16 = 41063;
pub const IDM_THEME_SYSTEM: u16 = 41064;
pub const IDM_THEME_LIGHT: u16 = 41065;
pub const IDM_THEME_DARK: u16 = 41066;

pub const IDM_FOCUS_SEARCH: u16 = 41070;
pub const IDM_CLEAR_SEARCH: u16 = 41071;
pub const IDM_NEXT_PAGE: u16 = 41072;
pub const IDM_PREV_PAGE: u16 = 41073;
pub const IDM_OPEN_SETTINGS: u16 = 41074;
pub const IDM_TOGGLE_NAV_PANE: u16 = 41075;
pub const IDM_SELECT_COLUMNS: u16 = 41076;
pub const IDM_HELP: u16 = 41077;

// String table IDs
pub const IDS_APP_TITLE: u32 = 100;
pub const IDS_NAV_PROCESSES: u32 = 101;
pub const IDS_NAV_PERFORMANCE: u32 = 102;
pub const IDS_NAV_APPHISTORY: u32 = 103;
pub const IDS_NAV_STARTUP: u32 = 104;
pub const IDS_NAV_USERS: u32 = 105;
pub const IDS_NAV_DETAILS: u32 = 106;
pub const IDS_NAV_SERVICES: u32 = 107;
pub const IDS_NAV_SETTINGS: u32 = 108;
pub const IDS_SEARCH_PLACEHOLDER: u32 = 109;
pub const IDS_EFFICIENCY_BADGE: u32 = 110;
pub const IDS_RUN_NEW_TASK: u32 = 111;

// ---------------------------------------------------------------------------
// Extracted Win11 Taskmgr.exe RT_DIALOG templates (13 dialogs, 132 controls)
// ---------------------------------------------------------------------------

pub const CTRL_MAINWND: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_TOGGLE,
        class_name: "BUTTON",
        text: "Navigation",
        style: CTRL_BTN,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 24,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_SEARCH_BOX,
        class_name: "EDIT",
        text: "Type a name, publisher, or PID to search",
        style: CTRL_EDIT,
        ex_style: 0,
        x: 130,
        y: 6,
        cx: 260,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_LIST,
        class_name: "LISTBOX",
        text: "NavigationView",
        style: CTRL_LISTBOX,
        ex_style: 0,
        x: 4,
        y: 30,
        cx: 100,
        cy: 278,
    },
    RecompControlSpec {
        id: IDC_NAV_SETTINGS,
        class_name: "BUTTON",
        text: "Settings",
        style: CTRL_BTN,
        ex_style: 0,
        x: 4,
        y: 312,
        cx: 100,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_PAGE_HOST,
        class_name: "STATIC",
        text: "",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 30,
        cx: 408,
        cy: 304,
    },
];

pub const CTRL_PROCPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROC_TITLE,
        class_name: "STATIC",
        text: "Processes",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 6,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROC_RUN_NEW,
        class_name: "BUTTON",
        text: "Run new task",
        style: CTRL_BTN,
        ex_style: 0,
        x: 144,
        y: 4,
        cx: 66,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PROC_END_TASK,
        class_name: "BUTTON",
        text: "End task",
        style: CTRL_BTN,
        ex_style: 0,
        x: 214,
        y: 4,
        cx: 54,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PROC_EFFICIENCY,
        class_name: "BUTTON",
        text: "Efficiency mode",
        style: CTRL_BTN,
        ex_style: 0,
        x: 272,
        y: 4,
        cx: 74,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PROC_COLLAPSE,
        class_name: "BUTTON",
        text: "Collapse all",
        style: CTRL_BTN,
        ex_style: 0,
        x: 350,
        y: 4,
        cx: 52,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PROC_LIST,
        class_name: "SysListView32",
        text: "Processes",
        style: CTRL_LISTVIEW,
        ex_style: 0,
        x: 6,
        y: 26,
        cx: 396,
        cy: 248,
    },
    RecompControlSpec {
        id: IDC_PROC_SUMMARY,
        class_name: "STATIC",
        text: "CPU 14%  |  Memory 42%  |  Disk 2%  |  Network 0%",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 278,
        cx: 392,
        cy: 12,
    },
];

pub const CTRL_PERFPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PERF_TITLE,
        class_name: "STATIC",
        text: "Performance",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 6,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERF_COPY,
        class_name: "BUTTON",
        text: "Copy",
        style: CTRL_BTN,
        ex_style: 0,
        x: 256,
        y: 4,
        cx: 44,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PERF_RESMON,
        class_name: "BUTTON",
        text: "Open Resource Monitor",
        style: CTRL_BTN,
        ex_style: 0,
        x: 304,
        y: 4,
        cx: 98,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PERF_SIDEBAR,
        class_name: "LISTBOX",
        text: "Resources",
        style: CTRL_LISTBOX,
        ex_style: 0,
        x: 6,
        y: 26,
        cx: 94,
        cy: 262,
    },
    RecompControlSpec {
        id: IDC_PERF_DEVICE_TITLE,
        class_name: "STATIC",
        text: "CPU  -  AMD Ryzen 9 7950X 16-Core Processor",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 26,
        cx: 294,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERF_GRAPH,
        class_name: "STATIC",
        text: "Utilization Graph",
        style: CTRL_STATIC | WS_BORDER,
        ex_style: 0,
        x: 108,
        y: 44,
        cx: 294,
        cy: 112,
    },
    RecompControlSpec {
        id: IDC_PERF_UTIL_LABEL,
        class_name: "STATIC",
        text: "Utilization",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 162,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_UTIL_VAL,
        class_name: "STATIC",
        text: "14%",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 174,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERF_SPEED_LABEL,
        class_name: "STATIC",
        text: "Speed",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 164,
        y: 162,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_SPEED_VAL,
        class_name: "STATIC",
        text: "4.50 GHz",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 164,
        y: 174,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERF_PROCS_LABEL,
        class_name: "STATIC",
        text: "Processes",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 194,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_PROCS_VAL,
        class_name: "STATIC",
        text: "148",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 206,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERF_THREADS_LABEL,
        class_name: "STATIC",
        text: "Threads",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 164,
        y: 194,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_THREADS_VAL,
        class_name: "STATIC",
        text: "2410",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 164,
        y: 206,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERF_HANDLES_LABEL,
        class_name: "STATIC",
        text: "Handles",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 218,
        y: 194,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_HANDLES_VAL,
        class_name: "STATIC",
        text: "89420",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 218,
        y: 206,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERF_UPTIME_LABEL,
        class_name: "STATIC",
        text: "Up time",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 226,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_UPTIME_VAL,
        class_name: "STATIC",
        text: "0:04:12:35",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 238,
        cx: 80,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERF_BASE_SPEED,
        class_name: "STATIC",
        text: "Base speed: 4.50 GHz",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 274,
        y: 162,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_SOCKETS,
        class_name: "STATIC",
        text: "Sockets: 1",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 274,
        y: 174,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_CORES,
        class_name: "STATIC",
        text: "Cores: 16",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 274,
        y: 186,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_LOGICAL,
        class_name: "STATIC",
        text: "Logical processors: 32",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 274,
        y: 198,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_VIRT,
        class_name: "STATIC",
        text: "Virtualization: Enabled",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 274,
        y: 210,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_CACHE_L1,
        class_name: "STATIC",
        text: "L1 cache: 1.0 MB",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 274,
        y: 222,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_CACHE_L2,
        class_name: "STATIC",
        text: "L2 cache: 16.0 MB",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 274,
        y: 234,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_CACHE_L3,
        class_name: "STATIC",
        text: "L3 cache: 64.0 MB",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 274,
        y: 246,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_MEM_INUSE,
        class_name: "STATIC",
        text: "In use: 6.7 GB",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 258,
        cx: 76,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_MEM_AVAIL,
        class_name: "STATIC",
        text: "Available: 9.3 GB",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 188,
        y: 258,
        cx: 82,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_MEM_COMMIT,
        class_name: "STATIC",
        text: "Committed: 8.4/18.4 GB",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 108,
        y: 272,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_MEM_CACHED,
        class_name: "STATIC",
        text: "Cached: 4.1 GB",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 208,
        y: 272,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_MEM_PAGED,
        class_name: "STATIC",
        text: "Paged pool: 482 MB",
        style: CTRL_STATIC_R,
        ex_style: 0,
        x: 286,
        y: 258,
        cx: 114,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERF_MEM_NONPAGED,
        class_name: "STATIC",
        text: "Non-paged pool: 214 MB",
        style: CTRL_STATIC_R,
        ex_style: 0,
        x: 286,
        y: 272,
        cx: 114,
        cy: 10,
    },
];

pub const CTRL_APPHISTORYPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_APPHIST_TITLE,
        class_name: "STATIC",
        text: "App history",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 6,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPHIST_DELETE,
        class_name: "BUTTON",
        text: "Delete usage history",
        style: CTRL_BTN,
        ex_style: 0,
        x: 302,
        y: 4,
        cx: 100,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_APPHIST_SINCE,
        class_name: "STATIC",
        text: "Resource usage since 2026-11-15",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 24,
        cx: 240,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_APPHIST_LIST,
        class_name: "SysListView32",
        text: "App history",
        style: CTRL_LISTVIEW,
        ex_style: 0,
        x: 6,
        y: 38,
        cx: 396,
        cy: 250,
    },
];

pub const CTRL_STARTUPPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STARTUP_TITLE,
        class_name: "STATIC",
        text: "Startup apps",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 6,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STARTUP_ENABLE,
        class_name: "BUTTON",
        text: "Enable",
        style: CTRL_BTN,
        ex_style: 0,
        x: 168,
        y: 4,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STARTUP_DISABLE,
        class_name: "BUTTON",
        text: "Disable",
        style: CTRL_BTN,
        ex_style: 0,
        x: 220,
        y: 4,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STARTUP_OPENLOC,
        class_name: "BUTTON",
        text: "Open file location",
        style: CTRL_BTN,
        ex_style: 0,
        x: 272,
        y: 4,
        cx: 74,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STARTUP_PROPS,
        class_name: "BUTTON",
        text: "Properties",
        style: CTRL_BTN,
        ex_style: 0,
        x: 350,
        y: 4,
        cx: 52,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STARTUP_BIOS_TIME,
        class_name: "STATIC",
        text: "Last BIOS time: 9.4 seconds",
        style: CTRL_STATIC_R,
        ex_style: 0,
        x: 252,
        y: 24,
        cx: 148,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STARTUP_LIST,
        class_name: "SysListView32",
        text: "Startup apps",
        style: CTRL_LISTVIEW,
        ex_style: 0,
        x: 6,
        y: 38,
        cx: 396,
        cy: 250,
    },
];

pub const CTRL_USERSPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_USERS_TITLE,
        class_name: "STATIC",
        text: "Users",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 6,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_USERS_DISCONNECT,
        class_name: "BUTTON",
        text: "Disconnect",
        style: CTRL_BTN,
        ex_style: 0,
        x: 238,
        y: 4,
        cx: 60,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_USERS_MANAGE,
        class_name: "BUTTON",
        text: "Manage user accounts",
        style: CTRL_BTN,
        ex_style: 0,
        x: 302,
        y: 4,
        cx: 100,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_USERS_LIST,
        class_name: "SysListView32",
        text: "Users",
        style: CTRL_LISTVIEW,
        ex_style: 0,
        x: 6,
        y: 26,
        cx: 396,
        cy: 262,
    },
];

pub const CTRL_DETAILSPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DETAILS_TITLE,
        class_name: "STATIC",
        text: "Details",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 6,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DETAILS_RUN_NEW,
        class_name: "BUTTON",
        text: "Run new task",
        style: CTRL_BTN,
        ex_style: 0,
        x: 72,
        y: 4,
        cx: 58,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DETAILS_END_TASK,
        class_name: "BUTTON",
        text: "End task",
        style: CTRL_BTN,
        ex_style: 0,
        x: 134,
        y: 4,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DETAILS_END_TREE,
        class_name: "BUTTON",
        text: "End tree",
        style: CTRL_BTN,
        ex_style: 0,
        x: 186,
        y: 4,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DETAILS_EFFICIENCY,
        class_name: "BUTTON",
        text: "Efficiency mode",
        style: CTRL_BTN,
        ex_style: 0,
        x: 238,
        y: 4,
        cx: 66,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DETAILS_AFFINITY,
        class_name: "BUTTON",
        text: "Affinity",
        style: CTRL_BTN,
        ex_style: 0,
        x: 308,
        y: 4,
        cx: 44,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DETAILS_DUMP,
        class_name: "BUTTON",
        text: "Live dump",
        style: CTRL_BTN,
        ex_style: 0,
        x: 356,
        y: 4,
        cx: 46,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DETAILS_LIST,
        class_name: "SysListView32",
        text: "Details",
        style: CTRL_LISTVIEW,
        ex_style: 0,
        x: 6,
        y: 26,
        cx: 396,
        cy: 262,
    },
];

pub const CTRL_SERVICESPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SVC_TITLE,
        class_name: "STATIC",
        text: "Services",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 6,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_START,
        class_name: "BUTTON",
        text: "Start",
        style: CTRL_BTN,
        ex_style: 0,
        x: 180,
        y: 4,
        cx: 44,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SVC_STOP,
        class_name: "BUTTON",
        text: "Stop",
        style: CTRL_BTN,
        ex_style: 0,
        x: 228,
        y: 4,
        cx: 44,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SVC_RESTART,
        class_name: "BUTTON",
        text: "Restart",
        style: CTRL_BTN,
        ex_style: 0,
        x: 276,
        y: 4,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SVC_OPEN_MMC,
        class_name: "BUTTON",
        text: "Open Services",
        style: CTRL_BTN,
        ex_style: 0,
        x: 330,
        y: 4,
        cx: 72,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SVC_LIST,
        class_name: "SysListView32",
        text: "Services",
        style: CTRL_LISTVIEW,
        ex_style: 0,
        x: 6,
        y: 26,
        cx: 396,
        cy: 262,
    },
];

pub const CTRL_SETTINGSPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SET_TITLE,
        class_name: "STATIC",
        text: "Settings",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 8,
        y: 6,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_GRP_GENERAL,
        class_name: "BUTTON",
        text: "General",
        style: CTRL_GROUP,
        ex_style: 0,
        x: 8,
        y: 24,
        cx: 392,
        cy: 52,
    },
    RecompControlSpec {
        id: IDC_SET_STARTPAGE_LBL,
        class_name: "STATIC",
        text: "Default start page",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 18,
        y: 38,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_STARTPAGE_CMB,
        class_name: "COMBOBOX",
        text: "Processes",
        style: CTRL_COMBO,
        ex_style: 0,
        x: 260,
        y: 36,
        cx: 128,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_SPEED_LBL,
        class_name: "STATIC",
        text: "Real time update speed",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 18,
        y: 56,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_SPEED_CMB,
        class_name: "COMBOBOX",
        text: "Normal",
        style: CTRL_COMBO,
        ex_style: 0,
        x: 260,
        y: 54,
        cx: 128,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_GRP_WINMGR,
        class_name: "BUTTON",
        text: "Window management",
        style: CTRL_GROUP,
        ex_style: 0,
        x: 8,
        y: 82,
        cx: 392,
        cy: 54,
    },
    RecompControlSpec {
        id: IDC_SET_ALWAYSONTOP,
        class_name: "BUTTON",
        text: "Always on top",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 18,
        y: 94,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_MINONUSE,
        class_name: "BUTTON",
        text: "Minimize on use",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 18,
        y: 108,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_HIDEWHENMIN,
        class_name: "BUTTON",
        text: "Hide when minimized",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 18,
        y: 122,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_GRP_OTHER,
        class_name: "BUTTON",
        text: "Other options",
        style: CTRL_GROUP,
        ex_style: 0,
        x: 8,
        y: 142,
        cx: 392,
        cy: 54,
    },
    RecompControlSpec {
        id: IDC_SET_FULLACCOUNT,
        class_name: "BUTTON",
        text: "Show full account name",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 18,
        y: 154,
        cx: 220,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_ALLHIST,
        class_name: "BUTTON",
        text: "Show history for all processes",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 18,
        y: 168,
        cx: 220,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_EFF_CONFIRM,
        class_name: "BUTTON",
        text: "Always show Efficiency mode confirmation dialog",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 18,
        y: 182,
        cx: 260,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_GRP_THEME,
        class_name: "BUTTON",
        text: "App theme",
        style: CTRL_GROUP,
        ex_style: 0,
        x: 8,
        y: 202,
        cx: 392,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_SET_THEME_SYSTEM,
        class_name: "BUTTON",
        text: "Use system setting",
        style: CTRL_RADIO | WS_GROUP,
        ex_style: 0,
        x: 18,
        y: 218,
        cx: 106,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_THEME_LIGHT,
        class_name: "BUTTON",
        text: "Light",
        style: CTRL_RADIO,
        ex_style: 0,
        x: 132,
        y: 218,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_THEME_DARK,
        class_name: "BUTTON",
        text: "Dark",
        style: CTRL_RADIO,
        ex_style: 0,
        x: 200,
        y: 218,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_GRP_ABOUT,
        class_name: "BUTTON",
        text: "About",
        style: CTRL_GROUP,
        ex_style: 0,
        x: 8,
        y: 250,
        cx: 392,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_SET_ABOUT_TEXT,
        class_name: "STATIC",
        text: "Windows Task Manager 10.0.22621 (WinUI 3 Mica)",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 18,
        y: 266,
        cx: 360,
        cy: 12,
    },
];

pub const CTRL_RUN_NEW_TASK: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_RUN_DESC,
        class_name: "STATIC",
        text: "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 12,
        y: 10,
        cx: 224,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_RUN_OPEN_LBL,
        class_name: "STATIC",
        text: "&Open:",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 12,
        y: 42,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RUN_OPEN_EDIT,
        class_name: "EDIT",
        text: "",
        style: CTRL_EDIT,
        ex_style: 0,
        x: 44,
        y: 40,
        cx: 192,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RUN_ADMIN_CHK,
        class_name: "BUTTON",
        text: "Create this task with administrative privileges.",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 44,
        y: 60,
        cx: 192,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: CTRL_DEFBTN,
        ex_style: 0,
        x: 78,
        y: 82,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: CTRL_BTN,
        ex_style: 0,
        x: 132,
        y: 82,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RUN_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: CTRL_BTN,
        ex_style: 0,
        x: 186,
        y: 82,
        cx: 50,
        cy: 14,
    },
];

pub const CTRL_AFFINITY: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_AFF_DESC,
        class_name: "STATIC",
        text: "Which processors are allowed to run this process?",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 204,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_ALL,
        class_name: "BUTTON",
        text: "<All Processors>",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 24,
        cx: 100,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_CPU0,
        class_name: "BUTTON",
        text: "CPU 0",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 40,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_CPU1,
        class_name: "BUTTON",
        text: "CPU 1",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 54,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_CPU2,
        class_name: "BUTTON",
        text: "CPU 2",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 68,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_CPU3,
        class_name: "BUTTON",
        text: "CPU 3",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 82,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_CPU4,
        class_name: "BUTTON",
        text: "CPU 4",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 112,
        y: 40,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_CPU5,
        class_name: "BUTTON",
        text: "CPU 5",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 112,
        y: 54,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_CPU6,
        class_name: "BUTTON",
        text: "CPU 6",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 112,
        y: 68,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AFF_CPU7,
        class_name: "BUTTON",
        text: "CPU 7",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 112,
        y: 82,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: CTRL_DEFBTN,
        ex_style: 0,
        x: 108,
        y: 104,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: CTRL_BTN,
        ex_style: 0,
        x: 164,
        y: 104,
        cx: 50,
        cy: 14,
    },
];

pub const CTRL_EFFICIENCY_CONFIRM: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_EFF_DESC,
        class_name: "STATIC",
        text: "Do you want to turn on Efficiency mode?",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 12,
        y: 10,
        cx: 216,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EFF_DETAIL,
        class_name: "STATIC",
        text: "Efficiency mode will lower process priority and improve power efficiency but might cause instability for certain processes.",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 12,
        y: 28,
        cx: 216,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_EFF_DONTASK,
        class_name: "BUTTON",
        text: "Don't ask me again",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 58,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Turn on Efficiency mode",
        style: CTRL_DEFBTN,
        ex_style: 0,
        x: 68,
        y: 78,
        cx: 102,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: CTRL_BTN,
        ex_style: 0,
        x: 174,
        y: 78,
        cx: 54,
        cy: 14,
    },
];

pub const CTRL_SELECT_COLUMNS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_COL_DESC,
        class_name: "STATIC",
        text: "Select the columns that will appear on the Details page of Task Manager.",
        style: CTRL_STATIC,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 216,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_COL_PID,
        class_name: "BUTTON",
        text: "PID",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 30,
        cx: 96,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_STATUS,
        class_name: "BUTTON",
        text: "Status",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 44,
        cx: 96,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_USER,
        class_name: "BUTTON",
        text: "User name",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 58,
        cx: 96,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_CPU,
        class_name: "BUTTON",
        text: "CPU",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 72,
        cx: 96,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_MEM,
        class_name: "BUTTON",
        text: "Memory (active private working set)",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 86,
        cx: 132,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_DISK,
        class_name: "BUTTON",
        text: "Disk",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 12,
        y: 100,
        cx: 96,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_NET,
        class_name: "BUTTON",
        text: "Network",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 146,
        y: 30,
        cx: 80,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_GPU,
        class_name: "BUTTON",
        text: "GPU",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 146,
        y: 44,
        cx: 80,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_GPU_ENG,
        class_name: "BUTTON",
        text: "GPU engine",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 146,
        y: 58,
        cx: 80,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_POWER,
        class_name: "BUTTON",
        text: "Power usage",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 146,
        y: 72,
        cx: 80,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_EFFICIENCY,
        class_name: "BUTTON",
        text: "Efficiency mode",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 146,
        y: 86,
        cx: 80,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COL_CMDLINE,
        class_name: "BUTTON",
        text: "Command line",
        style: CTRL_CHECK,
        ex_style: 0,
        x: 146,
        y: 100,
        cx: 80,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: CTRL_DEFBTN,
        ex_style: 0,
        x: 120,
        y: 122,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: CTRL_BTN,
        ex_style: 0,
        x: 176,
        y: 122,
        cx: 50,
        cy: 14,
    },
];

pub const DIALOGS: &[RecompDialogSpec] = &[
    RecompDialogSpec {
        res_id: IDD_MAINWND,
        title: "Task Manager",
        font_name: "Segoe UI",
        font_size: 9,
        style: MAIN_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 520,
        cy: 340,
        controls: CTRL_MAINWND,
    },
    RecompDialogSpec {
        res_id: IDD_PROCPAGE,
        title: "Processes",
        font_name: "Segoe UI",
        font_size: 9,
        style: PAGE_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 408,
        cy: 296,
        controls: CTRL_PROCPAGE,
    },
    RecompDialogSpec {
        res_id: IDD_PERFPAGE,
        title: "Performance",
        font_name: "Segoe UI",
        font_size: 9,
        style: PAGE_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 408,
        cy: 296,
        controls: CTRL_PERFPAGE,
    },
    RecompDialogSpec {
        res_id: IDD_APPHISTORYPAGE,
        title: "App history",
        font_name: "Segoe UI",
        font_size: 9,
        style: PAGE_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 408,
        cy: 296,
        controls: CTRL_APPHISTORYPAGE,
    },
    RecompDialogSpec {
        res_id: IDD_STARTUPPAGE,
        title: "Startup apps",
        font_name: "Segoe UI",
        font_size: 9,
        style: PAGE_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 408,
        cy: 296,
        controls: CTRL_STARTUPPAGE,
    },
    RecompDialogSpec {
        res_id: IDD_USERSPAGE,
        title: "Users",
        font_name: "Segoe UI",
        font_size: 9,
        style: PAGE_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 408,
        cy: 296,
        controls: CTRL_USERSPAGE,
    },
    RecompDialogSpec {
        res_id: IDD_DETAILSPAGE,
        title: "Details",
        font_name: "Segoe UI",
        font_size: 9,
        style: PAGE_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 408,
        cy: 296,
        controls: CTRL_DETAILSPAGE,
    },
    RecompDialogSpec {
        res_id: IDD_SERVICESPAGE,
        title: "Services",
        font_name: "Segoe UI",
        font_size: 9,
        style: PAGE_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 408,
        cy: 296,
        controls: CTRL_SERVICESPAGE,
    },
    RecompDialogSpec {
        res_id: IDD_SETTINGSPAGE,
        title: "Settings",
        font_name: "Segoe UI",
        font_size: 9,
        style: PAGE_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 408,
        cy: 296,
        controls: CTRL_SETTINGSPAGE,
    },
    RecompDialogSpec {
        res_id: IDD_RUN_NEW_TASK,
        title: "Create new task",
        font_name: "Segoe UI",
        font_size: 9,
        style: MODAL_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 248,
        cy: 106,
        controls: CTRL_RUN_NEW_TASK,
    },
    RecompDialogSpec {
        res_id: IDD_AFFINITY,
        title: "Processor affinity",
        font_name: "Segoe UI",
        font_size: 9,
        style: MODAL_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 224,
        cy: 126,
        controls: CTRL_AFFINITY,
    },
    RecompDialogSpec {
        res_id: IDD_EFFICIENCY_CONFIRM,
        title: "Efficiency mode",
        font_name: "Segoe UI",
        font_size: 9,
        style: MODAL_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 240,
        cy: 102,
        controls: CTRL_EFFICIENCY_CONFIRM,
    },
    RecompDialogSpec {
        res_id: IDD_SELECT_COLUMNS,
        title: "Select columns",
        font_name: "Segoe UI",
        font_size: 9,
        style: MODAL_DLG_STYLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 236,
        cy: 146,
        controls: CTRL_SELECT_COLUMNS,
    },
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    DIALOGS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Extracted Win11 Taskmgr.exe RT_MENU trees (7 menus)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompMenuSpec {
    pub res_id: u32,
    pub items: &'static [RecompMenuItem],
}

const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

pub const MENU_PROC_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_EXPAND_GROUP as u32,
        flags: 0,
        text: "&Expand",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_END_TASK as u32,
        flags: 0,
        text: "&End task",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EFFICIENCY_MODE as u32,
        flags: 0,
        text: "Efficiency &mode",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CREATE_DUMP as u32,
        flags: 0,
        text: "Create memory &dump file",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GO_TO_DETAILS as u32,
        flags: 0,
        text: "&Go to details",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_FILE_LOCATION as u32,
        flags: 0,
        text: "&Open file location",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SEARCH_ONLINE as u32,
        flags: 0,
        text: "&Search online",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROPERTIES as u32,
        flags: 0,
        text: "P&roperties",
        children: &[],
    },
];

pub const MENU_SET_PRIORITY_SUB: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_PRIO_REALTIME as u32,
        flags: 0,
        text: "&Realtime",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRIO_HIGH as u32,
        flags: 0,
        text: "&High",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRIO_ABOVENORMAL as u32,
        flags: 0,
        text: "&Above normal",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRIO_NORMAL as u32,
        flags: 0,
        text: "&Normal",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRIO_BELOWNORMAL as u32,
        flags: 0,
        text: "&Below normal",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRIO_LOW as u32,
        flags: 0,
        text: "&Low",
        children: &[],
    },
];

pub const MENU_KERNEL_DUMP_SUB: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CREATE_KERNEL_DUMP_FULL as u32,
        flags: 0,
        text: "Full live kernel memory dump",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CREATE_KERNEL_DUMP_STACKS as u32,
        flags: 0,
        text: "Kernel stacks only",
        children: &[],
    },
];

pub const MENU_DETAILS_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_END_TASK as u32,
        flags: 0,
        text: "&End task",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_END_PROCESS_TREE as u32,
        flags: 0,
        text: "End process &tree",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Set &priority",
        children: MENU_SET_PRIORITY_SUB,
    },
    RecompMenuItem {
        id: IDM_SET_AFFINITY as u32,
        flags: 0,
        text: "Set &affinity",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EFFICIENCY_MODE as u32,
        flags: 0,
        text: "Efficiency &mode",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ANALYZE_WAIT_CHAIN as u32,
        flags: 0,
        text: "Analyze &wait chain",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Create live &kernel memory dump file",
        children: MENU_KERNEL_DUMP_SUB,
    },
    RecompMenuItem {
        id: IDM_CREATE_DUMP as u32,
        flags: 0,
        text: "Create memory &dump file",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_FILE_LOCATION as u32,
        flags: 0,
        text: "&Open file location",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROPERTIES as u32,
        flags: 0,
        text: "P&roperties",
        children: &[],
    },
];

pub const MENU_PERF_CHANGE_GRAPH_SUB: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_GRAPH_OVERALL as u32,
        flags: 0,
        text: "&Overall utilization",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GRAPH_LOGICAL as u32,
        flags: 0,
        text: "&Logical processors",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GRAPH_NUMA as u32,
        flags: 0,
        text: "&NUMA nodes",
        children: &[],
    },
];

pub const MENU_PERF_VIEW_SUB: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_SUMMARY as u32,
        flags: 0,
        text: "&Summary view",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_GRAPH_SUMMARY as u32,
        flags: 0,
        text: "&Graph summary view",
        children: &[],
    },
];

pub const MENU_PERF_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Change &graph to",
        children: MENU_PERF_CHANGE_GRAPH_SUB,
    },
    RecompMenuItem {
        id: IDM_KERNEL_TIMES as u32,
        flags: 0,
        text: "Show &kernel times",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_PERF_VIEW_SUB,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_COPY_PERF as u32,
        flags: 0,
        text: "&Copy",
        children: &[],
    },
];

pub const MENU_STARTUP_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_STARTUP_ENABLE as u32,
        flags: 0,
        text: "&Enable",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_STARTUP_DISABLE as u32,
        flags: 0,
        text: "&Disable",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_FILE_LOCATION as u32,
        flags: 0,
        text: "&Open file location",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SEARCH_ONLINE as u32,
        flags: 0,
        text: "&Search online",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROPERTIES as u32,
        flags: 0,
        text: "P&roperties",
        children: &[],
    },
];

pub const MENU_SERVICES_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SVC_START as u32,
        flags: 0,
        text: "&Start",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_STOP as u32,
        flags: 0,
        text: "S&top",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_RESTART as u32,
        flags: 0,
        text: "&Restart",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GO_TO_DETAILS as u32,
        flags: 0,
        text: "&Go to details",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SEARCH_ONLINE as u32,
        flags: 0,
        text: "Search &online",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_OPEN_MMC as u32,
        flags: 0,
        text: "&Open Services",
        children: &[],
    },
];

pub const MENU_TRAY: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_RESTORE as u32,
        flags: 0,
        text: "&Restore",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ALWAYSONTOP as u32,
        flags: 0,
        text: "&Always on top",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MINIMIZEONUSE as u32,
        flags: 0,
        text: "&Minimize on use",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HIDEWHENMIN as u32,
        flags: 0,
        text: "&Hide when minimized",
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
        flags: 0,
        text: "&Close",
        children: &[],
    },
];

pub const MENU_VIEW_SPEED: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SPEED_HIGH as u32,
        flags: 0,
        text: "&High",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SPEED_NORMAL as u32,
        flags: 0,
        text: "&Normal",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SPEED_LOW as u32,
        flags: 0,
        text: "&Low",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SPEED_PAUSED as u32,
        flags: 0,
        text: "&Paused",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REFRESH as u32,
        flags: 0,
        text: "&Refresh now",
        children: &[],
    },
];

pub const MENUS: &[RecompMenuSpec] = &[
    RecompMenuSpec {
        res_id: IDR_PROC_CONTEXT,
        items: MENU_PROC_CONTEXT,
    },
    RecompMenuSpec {
        res_id: IDR_DETAILS_CONTEXT,
        items: MENU_DETAILS_CONTEXT,
    },
    RecompMenuSpec {
        res_id: IDR_PERF_CONTEXT,
        items: MENU_PERF_CONTEXT,
    },
    RecompMenuSpec {
        res_id: IDR_STARTUP_CONTEXT,
        items: MENU_STARTUP_CONTEXT,
    },
    RecompMenuSpec {
        res_id: IDR_SERVICES_CONTEXT,
        items: MENU_SERVICES_CONTEXT,
    },
    RecompMenuSpec {
        res_id: IDR_TRAY_MENU,
        items: MENU_TRAY,
    },
    RecompMenuSpec {
        res_id: IDR_VIEW_SPEED_MENU,
        items: MENU_VIEW_SPEED,
    },
];

pub fn menu_by_id(res_id: u32) -> Option<&'static RecompMenuSpec> {
    MENUS.iter().find(|m| m.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Extracted Win11 Taskmgr.exe RT_ACCELERATOR table (12 entries)
// ---------------------------------------------------------------------------

// Win32 ACCEL fVirt flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const ACCEL_MAIN: &[RecompAccel] = &[
    // Ctrl+F -> Focus search box
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x0046,
        cmd: IDM_FOCUS_SEARCH,
    },
    // Alt+E -> End task
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: 0x0045,
        cmd: IDM_END_TASK,
    },
    // Alt+N -> Run new task
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: 0x004E,
        cmd: IDM_RUN_NEW_TASK,
    },
    // Alt+V -> Toggle Efficiency mode
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: 0x0056,
        cmd: IDM_EFFICIENCY_MODE,
    },
    // F5 -> Refresh now
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0074,
        cmd: IDM_REFRESH,
    },
    // Delete -> End task
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x002E,
        cmd: IDM_END_TASK,
    },
    // Ctrl+Tab -> Next navigation page
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x0009,
        cmd: IDM_NEXT_PAGE,
    },
    // Ctrl+Shift+Tab -> Previous navigation page
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: 0x0009,
        cmd: IDM_PREV_PAGE,
    },
    // Ctrl+, (VK_OEM_COMMA = 0xBC) -> Open Settings page
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x00BC,
        cmd: IDM_OPEN_SETTINGS,
    },
    // Escape -> Clear search or close modal
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x001B,
        cmd: IDM_CLEAR_SEARCH,
    },
    // Alt+F4 -> Exit Task Manager
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: 0x0073,
        cmd: IDM_EXIT,
    },
    // F1 -> Help
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0070,
        cmd: IDM_HELP,
    },
];

// ---------------------------------------------------------------------------
// String table (48 entries)
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (IDS_APP_TITLE, "Task Manager"),
    (IDS_NAV_PROCESSES, "Processes"),
    (IDS_NAV_PERFORMANCE, "Performance"),
    (IDS_NAV_APPHISTORY, "App history"),
    (IDS_NAV_STARTUP, "Startup apps"),
    (IDS_NAV_USERS, "Users"),
    (IDS_NAV_DETAILS, "Details"),
    (IDS_NAV_SERVICES, "Services"),
    (IDS_NAV_SETTINGS, "Settings"),
    (IDS_SEARCH_PLACEHOLDER, "Type a name, publisher, or PID to search"),
    (IDS_EFFICIENCY_BADGE, "Efficiency mode"),
    (IDS_RUN_NEW_TASK, "Run new task"),
    (112, "End task"),
    (113, "Collapse all"),
    (114, "Expand all"),
    (115, "Apps"),
    (116, "Background processes"),
    (117, "Windows processes"),
    (118, "CPU"),
    (119, "Memory"),
    (120, "Disk 0 (C:)"),
    (121, "Wi-Fi"),
    (122, "GPU 0"),
    (123, "Open Resource Monitor"),
    (124, "Copy"),
    (125, "Delete usage history"),
    (126, "Enable"),
    (127, "Disable"),
    (128, "Enabled"),
    (129, "Disabled"),
    (130, "Not measured"),
    (131, "Low"),
    (132, "Medium"),
    (133, "High"),
    (134, "Running"),
    (135, "Suspended"),
    (136, "Stopped"),
    (137, "Active"),
    (138, "Disconnected"),
    (139, "Realtime"),
    (140, "Above normal"),
    (141, "Normal"),
    (142, "Below normal"),
    (143, "Use system setting"),
    (144, "Light"),
    (145, "Dark"),
    (146, "Mica"),
    (147, "Create live kernel memory dump file"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|&&(sid, _)| sid == id).map(|&(_, s)| s)
}

// ---------------------------------------------------------------------------
// Live Windows 11 Task Manager domain models and state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11NavPage {
    Processes,
    Performance,
    AppHistory,
    StartupApps,
    Users,
    Details,
    Services,
    Settings,
}

impl Win11NavPage {
    pub const ALL: [Self; 8] = [
        Self::Processes,
        Self::Performance,
        Self::AppHistory,
        Self::StartupApps,
        Self::Users,
        Self::Details,
        Self::Services,
        Self::Settings,
    ];

    pub const fn index(self) -> usize {
        match self {
            Self::Processes => 0,
            Self::Performance => 1,
            Self::AppHistory => 2,
            Self::StartupApps => 3,
            Self::Users => 4,
            Self::Details => 5,
            Self::Services => 6,
            Self::Settings => 7,
        }
    }

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::Processes),
            1 => Some(Self::Performance),
            2 => Some(Self::AppHistory),
            3 => Some(Self::StartupApps),
            4 => Some(Self::Users),
            5 => Some(Self::Details),
            6 => Some(Self::Services),
            7 => Some(Self::Settings),
            _ => None,
        }
    }

    pub const fn dialog_id(self) -> u32 {
        match self {
            Self::Processes => IDD_PROCPAGE,
            Self::Performance => IDD_PERFPAGE,
            Self::AppHistory => IDD_APPHISTORYPAGE,
            Self::StartupApps => IDD_STARTUPPAGE,
            Self::Users => IDD_USERSPAGE,
            Self::Details => IDD_DETAILSPAGE,
            Self::Services => IDD_SERVICESPAGE,
            Self::Settings => IDD_SETTINGSPAGE,
        }
    }

    pub const fn context_menu_id(self) -> u32 {
        match self {
            Self::Processes => IDR_PROC_CONTEXT,
            Self::Performance => IDR_PERF_CONTEXT,
            Self::StartupApps => IDR_STARTUP_CONTEXT,
            Self::Details => IDR_DETAILS_CONTEXT,
            Self::Services => IDR_SERVICES_CONTEXT,
            Self::AppHistory | Self::Users | Self::Settings => IDR_TRAY_MENU,
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::Processes => "Processes",
            Self::Performance => "Performance",
            Self::AppHistory => "App history",
            Self::StartupApps => "Startup apps",
            Self::Users => "Users",
            Self::Details => "Details",
            Self::Services => "Services",
            Self::Settings => "Settings",
        }
    }

    pub const fn base_hwnd(self) -> u32 {
        0x0011_0000 + ((self.index() as u32 + 1) * 0x0100)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11Theme {
    System,
    Light,
    Dark,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11UpdateSpeed {
    High,
    Normal,
    Low,
    Paused,
}

impl Win11UpdateSpeed {
    pub const fn interval_ms(self) -> Option<u32> {
        match self {
            Self::High => Some(500),
            Self::Normal => Some(1000),
            Self::Low => Some(4000),
            Self::Paused => None,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::High => "High",
            Self::Normal => "Normal",
            Self::Low => "Low",
            Self::Paused => "Paused",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProcessGroup {
    Apps,
    Background,
    Windows,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProcessPriority {
    Realtime,
    High,
    AboveNormal,
    Normal,
    BelowNormal,
    Low,
}

impl ProcessPriority {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Realtime => "Realtime",
            Self::High => "High",
            Self::AboveNormal => "Above normal",
            Self::Normal => "Normal",
            Self::BelowNormal => "Below normal",
            Self::Low => "Low",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProcessSortColumn {
    Name,
    Status,
    Cpu,
    Memory,
    Disk,
    Network,
    Gpu,
    Pid,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContextMenuTarget {
    ProcessRow { pid: u32, row_index: usize },
    DetailsRow { pid: u32, row_index: usize },
    StartupRow { row_index: usize },
    ServiceRow { row_index: usize },
    PerfGraph,
    Background,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContextMenuItemEntry {
    pub cmd_id: u16,
    pub label: String,
    pub enabled: bool,
    pub checked: bool,
    pub is_separator: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win11ContextMenuState {
    pub menu_res_id: u32,
    pub target: ContextMenuTarget,
    pub x: i32,
    pub y: i32,
    pub hovered_index: Option<usize>,
    pub items: Vec<ContextMenuItemEntry>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PerfResource {
    Cpu,
    Memory,
    Disk,
    Network,
    Gpu,
}

impl PerfResource {
    pub const ALL: [Self; 5] = [
        Self::Cpu,
        Self::Memory,
        Self::Disk,
        Self::Network,
        Self::Gpu,
    ];

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::Cpu),
            1 => Some(Self::Memory),
            2 => Some(Self::Disk),
            3 => Some(Self::Network),
            4 => Some(Self::Gpu),
            _ => None,
        }
    }

    pub const fn index(self) -> usize {
        match self {
            Self::Cpu => 0,
            Self::Memory => 1,
            Self::Disk => 2,
            Self::Network => 3,
            Self::Gpu => 4,
        }
    }

    pub const fn short_label(self) -> &'static str {
        match self {
            Self::Cpu => "CPU",
            Self::Memory => "Memory",
            Self::Disk => "Disk 0 (C:)",
            Self::Network => "Wi-Fi",
            Self::Gpu => "GPU 0",
        }
    }

    pub const fn accent_color(self, dark: bool) -> [u8; 4] {
        match (self, dark) {
            (Self::Cpu, false) => [0x11, 0x7D, 0xBB, 0xFF],
            (Self::Cpu, true) => [0x60, 0xCD, 0xFF, 0xFF],
            (Self::Memory, false) => [0x8B, 0x12, 0xAE, 0xFF],
            (Self::Memory, true) => [0xC5, 0x8A, 0xF9, 0xFF],
            (Self::Disk, false) => [0x4D, 0xA6, 0x0C, 0xFF],
            (Self::Disk, true) => [0x6C, 0xCB, 0x5F, 0xFF],
            (Self::Network, false) => [0xA7, 0x4F, 0x01, 0xFF],
            (Self::Network, true) => [0xFF, 0xB9, 0x00, 0xFF],
            (Self::Gpu, false) => [0x00, 0x78, 0xD4, 0xFF],
            (Self::Gpu, true) => [0x4C, 0xC2, 0xFF, 0xFF],
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::Cpu => "CPU  -  AMD Ryzen 9 7950X 16-Core Processor",
            Self::Memory => "Memory  -  16.0 GB DDR5",
            Self::Disk => "Disk 0 (C:)  -  NVMe SSD",
            Self::Network => "Wi-Fi  -  Intel Wi-Fi 6E AX210",
            Self::Gpu => "GPU 0  -  Microsoft Basic Render Driver",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CpuGraphMode {
    Overall,
    LogicalProcessors,
    NumaNodes,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win11ProcessEntry {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
    pub publisher: String,
    pub user: String,
    pub group: ProcessGroup,
    pub cpu_tenths: u16,
    pub memory_mb: u32,
    pub disk_mb_s_tenths: u16,
    pub net_mbps_tenths: u16,
    pub gpu_percent: u8,
    pub efficiency_mode: bool,
    pub priority: ProcessPriority,
    pub affinity_mask: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartupAppEntry {
    pub name: String,
    pub publisher: String,
    pub enabled: bool,
    pub impact: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServiceEntry {
    pub name: String,
    pub pid: Option<u32>,
    pub description: String,
    pub running: bool,
    pub group: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppHistoryEntry {
    pub name: String,
    pub cpu_seconds: u32,
    pub network_mb: u32,
    pub metered_network_mb: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UserSessionEntry {
    pub user_name: String,
    pub session_id: u32,
    pub active: bool,
    pub cpu_percent: u8,
    pub memory_mb: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win11PerfSnapshot {
    pub cpu_percent: u8,
    pub speed_ghz_hundredths: u16,
    pub processes: u32,
    pub threads: u32,
    pub handles: u32,
    pub uptime_seconds: u64,
    pub mem_in_use_mb: u32,
    pub mem_total_mb: u32,
    pub mem_committed_mb: u32,
    pub mem_commit_limit_mb: u32,
    pub mem_cached_mb: u32,
    pub paged_pool_mb: u32,
    pub nonpaged_pool_mb: u32,
    pub disk_percent: u8,
    pub net_percent: u8,
    pub gpu_percent: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Win11TaskMgrEvent {
    OpenRunNewTask,
    EndTask(u32),
    EndProcessTree(u32),
    EfficiencyModeToggled { pid: u32, enabled: bool },
    PriorityChanged { pid: u32, priority: ProcessPriority },
    OpenAffinityDialog(u32),
    CreateMemoryDump(u32),
    CreateLiveKernelDump { full: bool },
    ServiceStateChanged { name: String, running: bool },
    StartupAppToggled { name: String, enabled: bool },
    UsageHistoryDeleted,
    UserDisconnected(u32),
    OpenResourceMonitor,
    OpenServicesMmc,
    CopiedPerfSummary,
    RefreshRequested,
    ShowHelp,
    ExitRequested,
}

/// Live Windows 11 Task Manager (`Taskmgr.exe`, WinUI 3 + Mica) state machine.
pub struct Win11TaskMgrRecomp {
    pub main_dialog: RecompDialogTree,
    pub active_page: RecompDialogTree,
    pub active_modal: Option<RecompDialogTree>,
    pub nav_page: Win11NavPage,
    pub active_context_menu_id: u32,
    pub nav_pane_expanded: bool,
    pub theme: Win11Theme,
    pub backdrop_type: u32,
    pub corner_preference: u32,
    pub update_speed: Win11UpdateSpeed,
    pub default_start_page: Win11NavPage,
    pub always_on_top: bool,
    pub minimize_on_use: bool,
    pub hide_when_minimized: bool,
    pub show_full_account_name: bool,
    pub show_history_all_processes: bool,
    pub confirm_efficiency_mode: bool,
    pub show_kernel_times: bool,
    pub cpu_graph_mode: CpuGraphMode,
    pub summary_view: bool,
    pub collapsed_groups: bool,
    pub minimized: bool,
    pub closed: bool,
    pub search_focused: bool,
    pub search_query: String,
    pub selected_process_index: Option<usize>,
    pub selected_startup_index: Option<usize>,
    pub selected_service_index: Option<usize>,
    pub selected_user_index: Option<usize>,
    pub selected_perf_resource: PerfResource,
    pub page_host_rect: PxRect,
    pub refresh_count: u32,
    pub cpu_history: Vec<u8>,
    pub mem_history: Vec<u8>,
    pub disk_history: Vec<u8>,
    pub net_history: Vec<u8>,
    pub gpu_history: Vec<u8>,
    pub sort_column: ProcessSortColumn,
    pub sort_ascending: bool,
    pub proc_col_weights: [i32; 6], // [Name, Status, CPU, Memory, Disk, Network]
    pub resizing_col: Option<(usize, i32, i32)>,
    pub context_menu: Option<Win11ContextMenuState>,
    pub hovered_row: Option<usize>,
    pub hovered_nav: Option<Win11NavPage>,
    pub hovered_col: Option<usize>,
    pub hovered_perf_card: Option<usize>,
    pub run_task_input: String,
    pub run_task_admin: bool,
    pub affinity_draft_mask: u32,
    pub next_spawn_pid: u32,
    pub last_copied_perf: Option<String>,
    pub processes: Vec<Win11ProcessEntry>,
    pub startup_apps: Vec<StartupAppEntry>,
    pub services: Vec<ServiceEntry>,
    pub app_history: Vec<AppHistoryEntry>,
    pub users: Vec<UserSessionEntry>,
    pub perf: Win11PerfSnapshot,
    pub events: Vec<Win11TaskMgrEvent>,
}

impl Default for Win11TaskMgrRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win11TaskMgrRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0011_0000;
    pub const MODAL_BASE_HWND: u32 = 0x0011_9000;

    pub fn new() -> Self {
        let main_spec = dialog_by_id(IDD_MAINWND).expect("IDD_MAINWND present");
        let proc_spec = dialog_by_id(IDD_PROCPAGE).expect("IDD_PROCPAGE present");
        let main_dialog =
            RecompDialogTree::from_spec(main_spec, Self::MAIN_BASE_HWND, DialogBaseUnits::SEGOE_UI_9);
        let active_page = RecompDialogTree::from_spec(
            proc_spec,
            Win11NavPage::Processes.base_hwnd(),
            DialogBaseUnits::SEGOE_UI_9,
        );
        let page_host_rect = main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_PAGE_HOST)
            .map(|c| c.rect)
            .unwrap_or(PxRect {
                x: 189,
                y: 56,
                w: 714,
                h: 570,
            });

        let processes = vec![
            Win11ProcessEntry {
                pid: 4120,
                parent_pid: 1024,
                name: "Microsoft Edge".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                group: ProcessGroup::Apps,
                cpu_tenths: 42,
                memory_mb: 612,
                disk_mb_s_tenths: 4,
                net_mbps_tenths: 12,
                gpu_percent: 3,
                efficiency_mode: false,
                priority: ProcessPriority::Normal,
                affinity_mask: 0xFF,
            },
            Win11ProcessEntry {
                pid: 5184,
                parent_pid: 1024,
                name: "Windows Terminal".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                group: ProcessGroup::Apps,
                cpu_tenths: 8,
                memory_mb: 94,
                disk_mb_s_tenths: 0,
                net_mbps_tenths: 0,
                gpu_percent: 1,
                efficiency_mode: false,
                priority: ProcessPriority::Normal,
                affinity_mask: 0xFF,
            },
            Win11ProcessEntry {
                pid: 6208,
                parent_pid: 1024,
                name: "Task Manager".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                group: ProcessGroup::Apps,
                cpu_tenths: 14,
                memory_mb: 68,
                disk_mb_s_tenths: 0,
                net_mbps_tenths: 0,
                gpu_percent: 1,
                efficiency_mode: false,
                priority: ProcessPriority::High,
                affinity_mask: 0xFF,
            },
            Win11ProcessEntry {
                pid: 1024,
                parent_pid: 740,
                name: "Windows Explorer".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                group: ProcessGroup::Windows,
                cpu_tenths: 11,
                memory_mb: 148,
                disk_mb_s_tenths: 2,
                net_mbps_tenths: 0,
                gpu_percent: 2,
                efficiency_mode: false,
                priority: ProcessPriority::Normal,
                affinity_mask: 0xFF,
            },
            Win11ProcessEntry {
                pid: 740,
                parent_pid: 4,
                name: "Desktop Window Manager".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "DWM-1".to_string(),
                group: ProcessGroup::Windows,
                cpu_tenths: 19,
                memory_mb: 116,
                disk_mb_s_tenths: 0,
                net_mbps_tenths: 0,
                gpu_percent: 5,
                efficiency_mode: false,
                priority: ProcessPriority::High,
                affinity_mask: 0xFF,
            },
            Win11ProcessEntry {
                pid: 2890,
                parent_pid: 740,
                name: "SearchHost.exe".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                group: ProcessGroup::Background,
                cpu_tenths: 2,
                memory_mb: 82,
                disk_mb_s_tenths: 0,
                net_mbps_tenths: 0,
                gpu_percent: 0,
                efficiency_mode: true,
                priority: ProcessPriority::Low,
                affinity_mask: 0xFF,
            },
        ];

        let startup_apps = vec![
            StartupAppEntry {
                name: "Windows Security notification icon".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                enabled: true,
                impact: "Low",
            },
            StartupAppEntry {
                name: "Microsoft Edge".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                enabled: true,
                impact: "Medium",
            },
            StartupAppEntry {
                name: "OneDrive".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                enabled: false,
                impact: "High",
            },
        ];

        let services = vec![
            ServiceEntry {
                name: "W32Time".to_string(),
                pid: Some(1420),
                description: "Windows Time".to_string(),
                running: true,
                group: "LocalService".to_string(),
            },
            ServiceEntry {
                name: "Spooler".to_string(),
                pid: Some(1980),
                description: "Print Spooler".to_string(),
                running: true,
                group: "Default".to_string(),
            },
            ServiceEntry {
                name: "wuauserv".to_string(),
                pid: None,
                description: "Windows Update".to_string(),
                running: false,
                group: "netsvcs".to_string(),
            },
        ];

        let app_history = vec![
            AppHistoryEntry {
                name: "Microsoft Store".to_string(),
                cpu_seconds: 124,
                network_mb: 84,
                metered_network_mb: 0,
            },
            AppHistoryEntry {
                name: "Settings".to_string(),
                cpu_seconds: 42,
                network_mb: 6,
                metered_network_mb: 0,
            },
        ];

        let users = vec![UserSessionEntry {
            user_name: "vida".to_string(),
            session_id: 1,
            active: true,
            cpu_percent: 14,
            memory_mb: 1120,
        }];

        let perf = Win11PerfSnapshot {
            cpu_percent: 14,
            speed_ghz_hundredths: 450,
            processes: processes.len() as u32,
            threads: 2410,
            handles: 89420,
            uptime_seconds: 4 * 3600 + 12 * 60 + 35,
            mem_in_use_mb: 6860,
            mem_total_mb: 16384,
            mem_committed_mb: 8600,
            mem_commit_limit_mb: 18840,
            mem_cached_mb: 4198,
            paged_pool_mb: 482,
            nonpaged_pool_mb: 214,
            disk_percent: 2,
            net_percent: 0,
            gpu_percent: 12,
        };

        let mut mgr = Self {
            main_dialog,
            active_page,
            active_modal: None,
            nav_page: Win11NavPage::Processes,
            active_context_menu_id: Win11NavPage::Processes.context_menu_id(),
            nav_pane_expanded: true,
            theme: Win11Theme::Light,
            backdrop_type: DWMSBT_MAINWINDOW,
            corner_preference: DWMWCP_ROUND,
            update_speed: Win11UpdateSpeed::Normal,
            default_start_page: Win11NavPage::Processes,
            always_on_top: false,
            minimize_on_use: false,
            hide_when_minimized: false,
            show_full_account_name: false,
            show_history_all_processes: false,
            confirm_efficiency_mode: true,
            show_kernel_times: false,
            cpu_graph_mode: CpuGraphMode::Overall,
            summary_view: false,
            collapsed_groups: false,
            minimized: false,
            closed: false,
            search_focused: false,
            search_query: String::new(),
            selected_process_index: Some(0),
            selected_startup_index: Some(0),
            selected_service_index: Some(0),
            selected_user_index: Some(0),
            selected_perf_resource: PerfResource::Cpu,
            page_host_rect,
            refresh_count: 0,
            cpu_history: vec![10, 12, 16, 15, 13, 14, 18, 15, 14, 14],
            mem_history: vec![41, 41, 42, 42, 42, 43, 42, 42, 42, 42],
            disk_history: vec![1, 2, 4, 3, 2, 1, 5, 3, 2, 2],
            net_history: vec![0, 1, 0, 2, 1, 0, 1, 0, 0, 0],
            gpu_history: vec![8, 10, 14, 12, 11, 13, 15, 12, 11, 12],
            sort_column: ProcessSortColumn::Name,
            sort_ascending: true,
            proc_col_weights: [36, 12, 13, 13, 13, 13],
            resizing_col: None,
            context_menu: None,
            hovered_row: None,
            hovered_nav: None,
            hovered_col: None,
            hovered_perf_card: None,
            run_task_input: String::new(),
            run_task_admin: false,
            affinity_draft_mask: 0xFF,
            next_spawn_pid: 7000,
            last_copied_perf: None,
            processes,
            startup_apps,
            services,
            app_history,
            users,
            perf,
            events: Vec::new(),
        };
        mgr.wm_initdialog();
        mgr
    }

    pub fn wm_initdialog(&mut self) {
        self.sync_active_page_state();
    }

    pub fn is_dark_theme(&self) -> bool {
        matches!(self.theme, Win11Theme::Dark)
    }

    pub fn filtered_processes(&self) -> Vec<&Win11ProcessEntry> {
        let q = self.search_query.trim().to_ascii_lowercase();
        if q.is_empty() {
            return self.processes.iter().collect();
        }
        self.processes
            .iter()
            .filter(|p| {
                p.name.to_ascii_lowercase().contains(&q)
                    || p.publisher.to_ascii_lowercase().contains(&q)
                    || p.pid.to_string().contains(&q)
            })
            .collect()
    }

    pub fn selected_process(&self) -> Option<&Win11ProcessEntry> {
        self.selected_process_index
            .and_then(|idx| self.processes.get(idx))
    }

    pub fn select_process_by_pid(&mut self, pid: u32) -> bool {
        if let Some(pos) = self.processes.iter().position(|p| p.pid == pid) {
            self.selected_process_index = Some(pos);
            self.sync_active_page_state();
            return true;
        }
        false
    }

    pub fn select_filtered_process(&mut self, filtered_idx: usize) -> bool {
        let pid = self.filtered_processes().get(filtered_idx).map(|p| p.pid);
        if let Some(pid) = pid {
            return self.select_process_by_pid(pid);
        }
        false
    }

    /// Returns the 60-sample utilization history buffer for the given Performance resource.
    pub fn history_for_resource(&self, resource: PerfResource) -> &[u8] {
        match resource {
            PerfResource::Cpu => &self.cpu_history,
            PerfResource::Memory => &self.mem_history,
            PerfResource::Disk => &self.disk_history,
            PerfResource::Network => &self.net_history,
            PerfResource::Gpu => &self.gpu_history,
        }
    }

    /// Replaces the live process table from an external host or kernel snapshot,
    /// preserving selection by PID, re-applying the active sort order, and updating
    /// aggregate CPU, Memory, Disk, Network, and GPU telemetry and sparklines.
    pub fn sync_live_processes(&mut self, live: Vec<Win11ProcessEntry>) {
        let selected_pid = self.selected_process().map(|p| p.pid);
        self.processes = live;
        self.apply_process_sort_preserving_pid(selected_pid);
        self.recompute_perf_from_processes(true);
        self.refresh_count = self.refresh_count.saturating_add(1);
        self.sync_active_page_state();
    }

    /// Inserts or updates a single live process entry by PID and refreshes telemetry.
    pub fn upsert_process(&mut self, entry: Win11ProcessEntry) {
        let selected_pid = self.selected_process().map(|p| p.pid);
        if let Some(existing) = self.processes.iter_mut().find(|p| p.pid == entry.pid) {
            *existing = entry;
        } else {
            self.processes.push(entry);
        }
        self.apply_process_sort_preserving_pid(selected_pid);
        self.recompute_perf_from_processes(false);
        self.sync_active_page_state();
    }

    /// Removes a process by PID without emitting an EndTask user action event.
    pub fn remove_process_by_pid(&mut self, pid: u32) -> bool {
        let Some(pos) = self.processes.iter().position(|p| p.pid == pid) else {
            return false;
        };
        let prev_selected_pid = self.selected_process().map(|p| p.pid);
        self.processes.remove(pos);
        self.restore_selection_after_removal(prev_selected_pid, pos);
        self.recompute_perf_from_processes(false);
        self.sync_active_page_state();
        true
    }

    /// Sorts the process table by the given column (toggling direction if already active)
    /// while keeping the currently selected PID focused.
    pub fn sort_processes_by(&mut self, column: ProcessSortColumn) {
        if self.sort_column == column {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = column;
            self.sort_ascending = matches!(
                column,
                ProcessSortColumn::Name | ProcessSortColumn::Status | ProcessSortColumn::Pid
            );
        }
        let selected_pid = self.selected_process().map(|p| p.pid);
        self.apply_process_sort_preserving_pid(selected_pid);
        self.sync_active_page_state();
    }

    fn apply_process_sort_preserving_pid(&mut self, selected_pid: Option<u32>) {
        let col = self.sort_column;
        let asc = self.sort_ascending;
        self.processes.sort_by(|a, b| {
            let ord = match col {
                ProcessSortColumn::Name => a
                    .name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase()),
                ProcessSortColumn::Status => {
                    let sa = if a.efficiency_mode { "Efficiency mode" } else { "Running" };
                    let sb = if b.efficiency_mode { "Efficiency mode" } else { "Running" };
                    sa.cmp(sb)
                }
                ProcessSortColumn::Cpu => a.cpu_tenths.cmp(&b.cpu_tenths),
                ProcessSortColumn::Memory => a.memory_mb.cmp(&b.memory_mb),
                ProcessSortColumn::Disk => a.disk_mb_s_tenths.cmp(&b.disk_mb_s_tenths),
                ProcessSortColumn::Network => a.net_mbps_tenths.cmp(&b.net_mbps_tenths),
                ProcessSortColumn::Gpu => a.gpu_percent.cmp(&b.gpu_percent),
                ProcessSortColumn::Pid => a.pid.cmp(&b.pid),
            };
            let ordered = if asc { ord } else { ord.reverse() };
            ordered.then_with(|| a.pid.cmp(&b.pid))
        });

        self.selected_process_index = if self.processes.is_empty() {
            None
        } else if let Some(pid) = selected_pid {
            self.processes
                .iter()
                .position(|p| p.pid == pid)
                .or(Some(0))
        } else {
            self.selected_process_index
                .map(|i| i.min(self.processes.len() - 1))
        };
    }

    fn restore_selection_after_removal(&mut self, prev_selected_pid: Option<u32>, removed_idx: usize) {
        if self.processes.is_empty() {
            self.selected_process_index = None;
            return;
        }
        if let Some(pid) = prev_selected_pid {
            if let Some(pos) = self.processes.iter().position(|p| p.pid == pid) {
                self.selected_process_index = Some(pos);
                return;
            }
        }
        self.selected_process_index = Some(removed_idx.min(self.processes.len() - 1));
    }

    fn push_history_sample(buf: &mut Vec<u8>, sample: u8) {
        buf.push(sample.min(100));
        if buf.len() > 60 {
            buf.remove(0);
        }
    }

    fn recompute_perf_from_processes(&mut self, push_history: bool) {
        self.perf.processes = self.processes.len() as u32;
        let total_cpu_tenths: u32 = self.processes.iter().map(|p| p.cpu_tenths as u32).sum();
        let total_mem_mb: u32 = self.processes.iter().map(|p| p.memory_mb).sum();
        let total_disk_tenths: u32 = self.processes.iter().map(|p| p.disk_mb_s_tenths as u32).sum();
        let total_net_tenths: u32 = self.processes.iter().map(|p| p.net_mbps_tenths as u32).sum();
        let total_gpu: u32 = self.processes.iter().map(|p| p.gpu_percent as u32).sum();

        self.perf.cpu_percent = if self.processes.is_empty() {
            0
        } else {
            ((total_cpu_tenths + 5) / 10).clamp(1, 100) as u8
        };
        const BASE_OS_MEM_MB: u32 = 5740;
        self.perf.mem_in_use_mb = BASE_OS_MEM_MB
            .saturating_add(total_mem_mb)
            .min(self.perf.mem_total_mb);
        self.perf.disk_percent = ((total_disk_tenths + 1) / 2).min(100) as u8;
        self.perf.net_percent = ((total_net_tenths + 1) / 2).min(100) as u8;
        self.perf.gpu_percent = total_gpu.min(100) as u8;

        for user in &mut self.users {
            let user_mem: u32 = self
                .processes
                .iter()
                .filter(|p| p.user.eq_ignore_ascii_case(&user.user_name))
                .map(|p| p.memory_mb)
                .sum();
            let user_cpu_tenths: u32 = self
                .processes
                .iter()
                .filter(|p| p.user.eq_ignore_ascii_case(&user.user_name))
                .map(|p| p.cpu_tenths as u32)
                .sum();
            user.memory_mb = user_mem;
            user.cpu_percent = ((user_cpu_tenths + 5) / 10).min(100) as u8;
        }

        if push_history {
            let mem_pct =
                ((self.perf.mem_in_use_mb * 100) / self.perf.mem_total_mb.max(1)).min(100) as u8;
            Self::push_history_sample(&mut self.cpu_history, self.perf.cpu_percent);
            Self::push_history_sample(&mut self.mem_history, mem_pct);
            Self::push_history_sample(&mut self.disk_history, self.perf.disk_percent);
            Self::push_history_sample(&mut self.net_history, self.perf.net_percent);
            Self::push_history_sample(&mut self.gpu_history, self.perf.gpu_percent);
        }
    }

    pub fn navigate_to(&mut self, page: Win11NavPage) -> bool {
        self.context_menu = None;
        self.hovered_row = None;
        self.nav_page = page;
        self.active_context_menu_id = page.context_menu_id();
        let spec = dialog_by_id(page.dialog_id()).expect("valid page dialog");
        self.active_page =
            RecompDialogTree::from_spec(spec, page.base_hwnd(), DialogBaseUnits::SEGOE_UI_9);
        self.reflow_active_page_controls();
        self.sync_active_page_state();
        true
    }

    pub fn open_modal(&mut self, dialog_res_id: u32) -> bool {
        let Some(spec) = dialog_by_id(dialog_res_id) else {
            return false;
        };
        self.context_menu = None;
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::MODAL_BASE_HWND,
            DialogBaseUnits::SEGOE_UI_9,
        );
        match dialog_res_id {
            IDD_RUN_NEW_TASK => {
                tree.set_dlg_item_text(IDC_RUN_OPEN_EDIT, self.run_task_input.clone());
                for child in &mut tree.children {
                    if child.control_id == IDC_RUN_ADMIN_CHK {
                        child.checked = self.run_task_admin;
                    }
                }
            }
            IDD_AFFINITY => {
                let mask = self
                    .selected_process()
                    .map(|p| p.affinity_mask)
                    .unwrap_or(0xFF);
                self.affinity_draft_mask = mask;
                Self::sync_affinity_modal_checks(&mut tree, mask);
            }
            IDD_EFFICIENCY_CONFIRM => {
                for child in &mut tree.children {
                    if child.control_id == IDC_EFF_DONTASK {
                        child.checked = !self.confirm_efficiency_mode;
                    }
                }
            }
            _ => {}
        }
        self.active_modal = Some(tree);
        true
    }

    fn sync_affinity_modal_checks(modal: &mut RecompDialogTree, mask: u32) {
        let all_set = (mask & 0xFF) == 0xFF;
        for child in &mut modal.children {
            match child.control_id {
                IDC_AFF_ALL => child.checked = all_set,
                IDC_AFF_CPU0..=IDC_AFF_CPU7 => {
                    let bit = child.control_id - IDC_AFF_CPU0;
                    child.checked = (mask & (1u32 << bit)) != 0;
                }
                _ => {}
            }
        }
    }

    pub fn close_modal(&mut self) -> bool {
        self.active_modal.take().is_some()
    }

    pub fn set_search_query(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
        let display = if self.search_query.is_empty() {
            load_string(IDS_SEARCH_PLACEHOLDER).unwrap_or_default().to_string()
        } else {
            self.search_query.clone()
        };
        self.main_dialog.set_dlg_item_text(IDC_SEARCH_BOX, display);
        self.sync_active_page_state();
    }

    pub fn sync_active_page_state(&mut self) {
        match self.nav_page {
            Win11NavPage::Processes => {
                let mem_pct = (self.perf.mem_in_use_mb * 100) / self.perf.mem_total_mb.max(1);
                let visible = self.filtered_processes().len();
                let summary = format!(
                    "CPU {}%  |  Memory {}%  |  Disk {}%  |  Network {}%  |  Showing {} of {}",
                    self.perf.cpu_percent,
                    mem_pct,
                    self.perf.disk_percent,
                    self.perf.net_percent,
                    visible,
                    self.processes.len()
                );
                self.active_page.set_dlg_item_text(IDC_PROC_SUMMARY, summary);
                self.active_page.set_dlg_item_text(
                    IDC_PROC_COLLAPSE,
                    if self.collapsed_groups {
                        "Expand all"
                    } else {
                        "Collapse all"
                    },
                );
                let has_sel = self.selected_process().is_some();
                for child in &mut self.active_page.children {
                    if matches!(child.control_id, IDC_PROC_END_TASK | IDC_PROC_EFFICIENCY) {
                        child.enabled = has_sel;
                    }
                }
            }
            Win11NavPage::Details => {
                let has_sel = self.selected_process().is_some();
                for child in &mut self.active_page.children {
                    if matches!(
                        child.control_id,
                        IDC_DETAILS_END_TASK
                            | IDC_DETAILS_END_TREE
                            | IDC_DETAILS_EFFICIENCY
                            | IDC_DETAILS_AFFINITY
                    ) {
                        child.enabled = has_sel;
                    }
                }
            }
            Win11NavPage::Performance => {
                self.active_page.set_dlg_item_text(
                    IDC_PERF_DEVICE_TITLE,
                    self.selected_perf_resource.title(),
                );
                let mem_pct =
                    ((self.perf.mem_in_use_mb * 100) / self.perf.mem_total_mb.max(1)).min(100);
                let util_text = match self.selected_perf_resource {
                    PerfResource::Cpu => format!("{}%", self.perf.cpu_percent),
                    PerfResource::Memory => format!("{mem_pct}%"),
                    PerfResource::Disk => format!("{}%", self.perf.disk_percent),
                    PerfResource::Network => format!("{}%", self.perf.net_percent),
                    PerfResource::Gpu => format!("{}%", self.perf.gpu_percent),
                };
                self.active_page
                    .set_dlg_item_text(IDC_PERF_UTIL_VAL, util_text);
                self.active_page.set_dlg_item_text(
                    IDC_PERF_SPEED_VAL,
                    format!(
                        "{}.{:02} GHz",
                        self.perf.speed_ghz_hundredths / 100,
                        self.perf.speed_ghz_hundredths % 100
                    ),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_PROCS_VAL,
                    self.perf.processes.to_string(),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_THREADS_VAL,
                    self.perf.threads.to_string(),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_HANDLES_VAL,
                    self.perf.handles.to_string(),
                );
                let days = self.perf.uptime_seconds / 86400;
                let hrs = (self.perf.uptime_seconds % 86400) / 3600;
                let mins = (self.perf.uptime_seconds % 3600) / 60;
                let secs = self.perf.uptime_seconds % 60;
                self.active_page.set_dlg_item_text(
                    IDC_PERF_UPTIME_VAL,
                    format!("{days}:{hrs:02}:{mins:02}:{secs:02}"),
                );
                let avail_mb = self.perf.mem_total_mb.saturating_sub(self.perf.mem_in_use_mb);
                self.active_page.set_dlg_item_text(
                    IDC_PERF_MEM_INUSE,
                    format!("In use: {:.1} GB", self.perf.mem_in_use_mb as f32 / 1024.0),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_MEM_AVAIL,
                    format!("Available: {:.1} GB", avail_mb as f32 / 1024.0),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_MEM_COMMIT,
                    format!(
                        "Committed: {:.1}/{:.1} GB",
                        self.perf.mem_committed_mb as f32 / 1024.0,
                        self.perf.mem_commit_limit_mb as f32 / 1024.0
                    ),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_MEM_CACHED,
                    format!("Cached: {:.1} GB", self.perf.mem_cached_mb as f32 / 1024.0),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_MEM_PAGED,
                    format!("Paged pool: {} MB", self.perf.paged_pool_mb),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_MEM_NONPAGED,
                    format!("Non-paged pool: {} MB", self.perf.nonpaged_pool_mb),
                );
            }
            Win11NavPage::Settings => {
                self.active_page.set_dlg_item_text(
                    IDC_SET_STARTPAGE_CMB,
                    self.default_start_page.title(),
                );
                self.active_page
                    .set_dlg_item_text(IDC_SET_SPEED_CMB, self.update_speed.label());
                for child in &mut self.active_page.children {
                    match child.control_id {
                        IDC_SET_ALWAYSONTOP => child.checked = self.always_on_top,
                        IDC_SET_MINONUSE => child.checked = self.minimize_on_use,
                        IDC_SET_HIDEWHENMIN => child.checked = self.hide_when_minimized,
                        IDC_SET_FULLACCOUNT => child.checked = self.show_full_account_name,
                        IDC_SET_ALLHIST => child.checked = self.show_history_all_processes,
                        IDC_SET_EFF_CONFIRM => child.checked = self.confirm_efficiency_mode,
                        IDC_SET_THEME_SYSTEM => child.checked = self.theme == Win11Theme::System,
                        IDC_SET_THEME_LIGHT => child.checked = self.theme == Win11Theme::Light,
                        IDC_SET_THEME_DARK => child.checked = self.theme == Win11Theme::Dark,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    /// Resizes column `col_idx` (0..6) of the Win11 Processes table by adjusting its weight.
    pub fn resize_column(&mut self, col_idx: usize, new_weight: i32) -> i32 {
        if col_idx >= self.proc_col_weights.len() {
            return 0;
        }
        let clamped = new_weight.clamp(8, 60);
        self.proc_col_weights[col_idx] = clamped;
        clamped
    }

    /// Computes contiguous non-overlapping column rectangles for the Win11 Processes table:
    /// `[Name, Status, CPU, Memory, Disk, Network]`.
    fn process_column_rects(&self, lr: PxRect) -> [(ProcessSortColumn, PxRect); 6] {
        let kinds = [
            ProcessSortColumn::Name,
            ProcessSortColumn::Status,
            ProcessSortColumn::Cpu,
            ProcessSortColumn::Memory,
            ProcessSortColumn::Disk,
            ProcessSortColumn::Network,
        ];
        let total_weight: i32 = self.proc_col_weights.iter().sum::<i32>().max(1);
        let mut out = [(ProcessSortColumn::Name, PxRect { x: 0, y: 0, w: 0, h: 0 }); 6];
        let mut cx = lr.x;
        let right_edge = lr.x + lr.w;
        for (i, &kind) in kinds.iter().enumerate() {
            let cw = if i == 5 {
                (right_edge - cx).max(12)
            } else {
                let raw = (lr.w * self.proc_col_weights[i]) / total_weight;
                let max_rem = (right_edge - cx - (5 - i as i32) * 16).max(12);
                raw.clamp(16, max_rem)
            };
            out[i] = (
                kind,
                PxRect {
                    x: cx,
                    y: lr.y,
                    w: cw,
                    h: 24,
                },
            );
            cx += cw;
        }
        out
    }

    fn reflow_active_page_controls(&mut self) {
        let pw = self.page_host_rect.w.max(120);
        let ph = self.page_host_rect.h.max(80);
        self.active_page.client_size = PxRect {
            x: 0,
            y: 0,
            w: pw,
            h: ph,
        };
        let pad = 8;
        for child in &mut self.active_page.children {
            match child.control_id {
                IDC_PROC_LIST
                | IDC_DETAILS_LIST
                | IDC_APPHIST_LIST
                | IDC_STARTUP_LIST
                | IDC_USERS_LIST
                | IDC_SVC_LIST => {
                    let top = child.rect.y.clamp(28, 48);
                    child.rect = PxRect {
                        x: pad,
                        y: top,
                        w: (pw - pad * 2).max(40),
                        h: (ph - top - pad).max(40),
                    };
                }
                IDC_PERF_SIDEBAR => {
                    let top = child.rect.y.clamp(28, 48);
                    let side_w = 164.min((pw / 3).max(80));
                    child.rect = PxRect {
                        x: pad,
                        y: top,
                        w: side_w,
                        h: (ph - top - pad).max(48),
                    };
                }
                IDC_PERF_GRAPH => {
                    let top = child.rect.y.clamp(28, 64);
                    let side_w = 164.min((pw / 3).max(80));
                    let gx = pad + side_w + 10;
                    child.rect = PxRect {
                        x: gx,
                        y: top,
                        w: (pw - gx - pad).max(48),
                        h: ((ph - top - pad) * 58 / 100).max(48),
                    };
                }
                _ => {}
            }
        }
    }

    pub fn size_layout(&mut self, width: i32, height: i32) {
        let w = width.max(360);
        let h = height.max(260);
        self.main_dialog.client_size = PxRect { x: 0, y: 0, w, h };

        let effective_expanded = self.nav_pane_expanded && w >= 460;
        let nav_w = if effective_expanded { 176 } else { 48 };
        let header_h = 44;

        for child in &mut self.main_dialog.children {
            match child.control_id {
                IDC_NAV_TOGGLE => {
                    child.rect = PxRect {
                        x: 8,
                        y: 8,
                        w: 32,
                        h: 28,
                    };
                }
                IDC_SEARCH_BOX => {
                    let max_sb = (w - nav_w - 20).max(80);
                    let sb_w = (w - nav_w - 140).clamp(80, 460).min(max_sb);
                    let sb_x = nav_w + ((w - nav_w - sb_w) / 2).max(8);
                    child.rect = PxRect {
                        x: sb_x,
                        y: 8,
                        w: sb_w,
                        h: 28,
                    };
                }
                IDC_NAV_LIST => {
                    child.rect = PxRect {
                        x: 4,
                        y: header_h,
                        w: nav_w - 8,
                        h: (h - header_h - 44).max(80),
                    };
                }
                IDC_NAV_SETTINGS => {
                    child.rect = PxRect {
                        x: 4,
                        y: (h - 38).max(header_h + 84),
                        w: nav_w - 8,
                        h: 32,
                    };
                }
                IDC_PAGE_HOST => {
                    child.rect = PxRect {
                        x: nav_w + 4,
                        y: header_h,
                        w: (w - nav_w - 12).max(160),
                        h: (h - header_h - 8).max(120),
                    };
                    self.page_host_rect = child.rect;
                }
                _ => {}
            }
        }
        self.reflow_active_page_controls();
    }

    pub fn on_timer_tick(&mut self) {
        if self.update_speed == Win11UpdateSpeed::Paused {
            return;
        }
        self.perf.uptime_seconds += 1;
        let tick = self.refresh_count;
        for (i, proc_entry) in self.processes.iter_mut().enumerate() {
            let phase = ((tick as usize + i * 3) % 7) as i32 - 3;
            let max_cpu = if proc_entry.efficiency_mode { 15 } else { 280 };
            proc_entry.cpu_tenths =
                ((proc_entry.cpu_tenths as i32 + phase * 2).clamp(1, max_cpu)) as u16;
            let disk_wave = if (tick as usize + i) % 4 == 0 { 2 } else { -1 };
            proc_entry.disk_mb_s_tenths =
                ((proc_entry.disk_mb_s_tenths as i32 + disk_wave).clamp(0, 60)) as u16;
        }

        let delta = ((tick % 5) as i16) - 2;
        let next_cpu = (self.perf.cpu_percent as i16 + delta).clamp(2, 98) as u8;
        self.perf.cpu_percent = next_cpu;
        let disk_delta = (((tick.wrapping_mul(3) + 1) % 5) as i16) - 2;
        self.perf.disk_percent = (self.perf.disk_percent as i16 + disk_delta).clamp(0, 95) as u8;
        let net_delta = (((tick + 2) % 3) as i16) - 1;
        self.perf.net_percent = (self.perf.net_percent as i16 + net_delta).clamp(0, 90) as u8;
        let gpu_delta = (((tick + 1) % 5) as i16) - 2;
        self.perf.gpu_percent = (self.perf.gpu_percent as i16 + gpu_delta).clamp(1, 95) as u8;
        self.perf.processes = self.processes.len() as u32;

        let mem_pct =
            ((self.perf.mem_in_use_mb * 100) / self.perf.mem_total_mb.max(1)).min(100) as u8;
        Self::push_history_sample(&mut self.cpu_history, self.perf.cpu_percent);
        Self::push_history_sample(&mut self.mem_history, mem_pct);
        Self::push_history_sample(&mut self.disk_history, self.perf.disk_percent);
        Self::push_history_sample(&mut self.net_history, self.perf.net_percent);
        Self::push_history_sample(&mut self.gpu_history, self.perf.gpu_percent);

        self.refresh_count += 1;
        self.sync_active_page_state();
    }

    /// Ends a single process by PID, updating selection, telemetry, and emitting `EndTask`.
    pub fn end_task_by_pid(&mut self, pid: u32) -> bool {
        let Some(idx) = self.processes.iter().position(|p| p.pid == pid) else {
            return false;
        };
        let prev_selected_pid = self.selected_process().map(|p| p.pid);
        self.processes.remove(idx);
        self.events.push(Win11TaskMgrEvent::EndTask(pid));
        self.restore_selection_after_removal(prev_selected_pid, idx);
        self.recompute_perf_from_processes(false);
        self.sync_active_page_state();
        true
    }

    /// Ends a process and all of its recursive descendants by `parent_pid`.
    pub fn end_process_tree_by_pid(&mut self, root_pid: u32) -> bool {
        let Some(root_idx) = self.processes.iter().position(|p| p.pid == root_pid) else {
            return false;
        };
        let prev_selected_pid = self.selected_process().map(|p| p.pid);
        let mut to_kill = vec![root_pid];
        loop {
            let before = to_kill.len();
            for p in &self.processes {
                if to_kill.contains(&p.parent_pid) && !to_kill.contains(&p.pid) {
                    to_kill.push(p.pid);
                }
            }
            if to_kill.len() == before {
                break;
            }
        }
        self.processes.retain(|p| !to_kill.contains(&p.pid));
        self.events.push(Win11TaskMgrEvent::EndProcessTree(root_pid));
        self.restore_selection_after_removal(prev_selected_pid, root_idx);
        self.recompute_perf_from_processes(false);
        self.sync_active_page_state();
        true
    }

    fn end_selected_process(&mut self, include_tree: bool) -> bool {
        let Some(pid) = self.selected_process().map(|p| p.pid) else {
            return false;
        };
        if include_tree {
            self.end_process_tree_by_pid(pid)
        } else {
            self.end_task_by_pid(pid)
        }
    }

    fn toggle_efficiency_mode(&mut self) -> bool {
        let Some(idx) = self.selected_process_index else {
            return false;
        };
        let Some(proc_entry) = self.processes.get_mut(idx) else {
            return false;
        };
        if !proc_entry.efficiency_mode && self.confirm_efficiency_mode && self.active_modal.is_none()
        {
            self.open_modal(IDD_EFFICIENCY_CONFIRM);
            return true;
        }
        proc_entry.efficiency_mode = !proc_entry.efficiency_mode;
        if proc_entry.efficiency_mode {
            proc_entry.priority = ProcessPriority::Low;
        } else {
            proc_entry.priority = ProcessPriority::Normal;
        }
        let pid = proc_entry.pid;
        let enabled = proc_entry.efficiency_mode;
        self.events
            .push(Win11TaskMgrEvent::EfficiencyModeToggled { pid, enabled });
        true
    }

    fn set_selected_priority(&mut self, priority: ProcessPriority) -> bool {
        let Some(idx) = self.selected_process_index else {
            return false;
        };
        let Some(proc_entry) = self.processes.get_mut(idx) else {
            return false;
        };
        proc_entry.priority = priority;
        let pid = proc_entry.pid;
        self.events
            .push(Win11TaskMgrEvent::PriorityChanged { pid, priority });
        true
    }

    /// Opens the appropriate per-row or background context menu at client coordinates `(x, y)`.
    pub fn open_context_menu_at(&mut self, x: i32, y: i32) -> bool {
        if self.active_modal.is_some() {
            return false;
        }
        let pr = self.page_host_rect;
        let (menu_res_id, target, items) = match self.nav_page {
            Win11NavPage::Processes => {
                if let Some(row_idx) = self.hit_test_list_row(IDC_PROC_LIST, x, y, pr) {
                    let filtered_pid = self.filtered_processes().get(row_idx).map(|p| p.pid);
                    if let Some(pid) = filtered_pid {
                        self.select_process_by_pid(pid);
                        let eff = self
                            .selected_process()
                            .map(|p| p.efficiency_mode)
                            .unwrap_or(false);
                        (
                            IDR_PROC_CONTEXT,
                            ContextMenuTarget::ProcessRow {
                                pid,
                                row_index: row_idx,
                            },
                            self.build_process_row_context_items(eff),
                        )
                    } else {
                        (
                            IDR_VIEW_SPEED_MENU,
                            ContextMenuTarget::Background,
                            self.build_background_context_items(),
                        )
                    }
                } else {
                    (
                        IDR_VIEW_SPEED_MENU,
                        ContextMenuTarget::Background,
                        self.build_background_context_items(),
                    )
                }
            }
            Win11NavPage::Details => {
                if let Some(row_idx) = self.hit_test_list_row(IDC_DETAILS_LIST, x, y, pr) {
                    let filtered_pid = self.filtered_processes().get(row_idx).map(|p| p.pid);
                    if let Some(pid) = filtered_pid {
                        self.select_process_by_pid(pid);
                        let eff = self
                            .selected_process()
                            .map(|p| p.efficiency_mode)
                            .unwrap_or(false);
                        (
                            IDR_DETAILS_CONTEXT,
                            ContextMenuTarget::DetailsRow {
                                pid,
                                row_index: row_idx,
                            },
                            self.build_details_row_context_items(eff),
                        )
                    } else {
                        (
                            IDR_VIEW_SPEED_MENU,
                            ContextMenuTarget::Background,
                            self.build_background_context_items(),
                        )
                    }
                } else {
                    (
                        IDR_VIEW_SPEED_MENU,
                        ContextMenuTarget::Background,
                        self.build_background_context_items(),
                    )
                }
            }
            Win11NavPage::Performance => {
                let in_graph = self
                    .page_control_screen_rect(IDC_PERF_GRAPH)
                    .map(|r| point_in_rect(x, y, r))
                    .unwrap_or(false);
                if in_graph {
                    (
                        IDR_PERF_CONTEXT,
                        ContextMenuTarget::PerfGraph,
                        self.build_perf_graph_context_items(),
                    )
                } else {
                    (
                        IDR_VIEW_SPEED_MENU,
                        ContextMenuTarget::Background,
                        self.build_background_context_items(),
                    )
                }
            }
            Win11NavPage::StartupApps => {
                if let Some(row_idx) = self.hit_test_list_row(IDC_STARTUP_LIST, x, y, pr) {
                    if row_idx < self.startup_apps.len() {
                        self.selected_startup_index = Some(row_idx);
                        let enabled = self.startup_apps[row_idx].enabled;
                        (
                            IDR_STARTUP_CONTEXT,
                            ContextMenuTarget::StartupRow { row_index: row_idx },
                            self.build_startup_row_context_items(enabled),
                        )
                    } else {
                        (
                            IDR_VIEW_SPEED_MENU,
                            ContextMenuTarget::Background,
                            self.build_background_context_items(),
                        )
                    }
                } else {
                    (
                        IDR_VIEW_SPEED_MENU,
                        ContextMenuTarget::Background,
                        self.build_background_context_items(),
                    )
                }
            }
            Win11NavPage::Services => {
                if let Some(row_idx) = self.hit_test_list_row(IDC_SVC_LIST, x, y, pr) {
                    if row_idx < self.services.len() {
                        self.selected_service_index = Some(row_idx);
                        let running = self.services[row_idx].running;
                        (
                            IDR_SERVICES_CONTEXT,
                            ContextMenuTarget::ServiceRow { row_index: row_idx },
                            self.build_service_row_context_items(running),
                        )
                    } else {
                        (
                            IDR_VIEW_SPEED_MENU,
                            ContextMenuTarget::Background,
                            self.build_background_context_items(),
                        )
                    }
                } else {
                    (
                        IDR_VIEW_SPEED_MENU,
                        ContextMenuTarget::Background,
                        self.build_background_context_items(),
                    )
                }
            }
            _ => (
                IDR_VIEW_SPEED_MENU,
                ContextMenuTarget::Background,
                self.build_background_context_items(),
            ),
        };

        self.active_context_menu_id = menu_res_id;
        self.context_menu = Some(Win11ContextMenuState {
            menu_res_id,
            target,
            x,
            y,
            hovered_index: None,
            items,
        });
        true
    }

    pub fn close_context_menu(&mut self) -> bool {
        self.context_menu.take().is_some()
    }

    pub fn activate_context_menu_item(&mut self, item_index: usize) -> bool {
        let Some(menu) = &self.context_menu else {
            return false;
        };
        let Some(item) = menu.items.get(item_index) else {
            return false;
        };
        if item.is_separator || !item.enabled {
            return false;
        }
        let cmd_id = item.cmd_id;
        self.context_menu = None;
        self.wm_command(cmd_id)
    }

    pub fn context_menu_rect(&self, menu: &Win11ContextMenuState) -> PxRect {
        let menu_w = 224;
        let mut menu_h = 8;
        for item in &menu.items {
            menu_h += if item.is_separator { 9 } else { 26 };
        }
        let max_x = (self.main_dialog.client_size.w - menu_w - 4).max(4);
        let max_y = (self.main_dialog.client_size.h - menu_h - 4).max(4);
        PxRect {
            x: menu.x.clamp(4, max_x),
            y: menu.y.clamp(4, max_y),
            w: menu_w,
            h: menu_h,
        }
    }

    fn build_process_row_context_items(&self, efficiency_mode: bool) -> Vec<ContextMenuItemEntry> {
        vec![
            ContextMenuItemEntry {
                cmd_id: IDM_EXPAND_GROUP,
                label: if self.collapsed_groups {
                    "Expand".to_string()
                } else {
                    "Collapse".to_string()
                },
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_END_TASK,
                label: "End task".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_EFFICIENCY_MODE,
                label: "Efficiency mode".to_string(),
                enabled: true,
                checked: efficiency_mode,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_CREATE_DUMP,
                label: "Create memory dump file".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_GO_TO_DETAILS,
                label: "Go to details".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_OPEN_FILE_LOCATION,
                label: "Open file location".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_PROPERTIES,
                label: "Properties".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
        ]
    }

    fn build_details_row_context_items(&self, efficiency_mode: bool) -> Vec<ContextMenuItemEntry> {
        vec![
            ContextMenuItemEntry {
                cmd_id: IDM_END_TASK,
                label: "End task".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_END_PROCESS_TREE,
                label: "End process tree".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_PRIO_HIGH,
                label: "Set priority: High".to_string(),
                enabled: true,
                checked: self
                    .selected_process()
                    .map(|p| p.priority == ProcessPriority::High)
                    .unwrap_or(false),
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_PRIO_NORMAL,
                label: "Set priority: Normal".to_string(),
                enabled: true,
                checked: self
                    .selected_process()
                    .map(|p| p.priority == ProcessPriority::Normal)
                    .unwrap_or(false),
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_SET_AFFINITY,
                label: "Set affinity".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_EFFICIENCY_MODE,
                label: "Efficiency mode".to_string(),
                enabled: true,
                checked: efficiency_mode,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_CREATE_DUMP,
                label: "Create memory dump file".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
        ]
    }

    fn build_perf_graph_context_items(&self) -> Vec<ContextMenuItemEntry> {
        vec![
            ContextMenuItemEntry {
                cmd_id: IDM_GRAPH_OVERALL,
                label: "Overall utilization".to_string(),
                enabled: true,
                checked: self.cpu_graph_mode == CpuGraphMode::Overall,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_GRAPH_LOGICAL,
                label: "Logical processors".to_string(),
                enabled: true,
                checked: self.cpu_graph_mode == CpuGraphMode::LogicalProcessors,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_GRAPH_NUMA,
                label: "NUMA nodes".to_string(),
                enabled: true,
                checked: self.cpu_graph_mode == CpuGraphMode::NumaNodes,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_KERNEL_TIMES,
                label: "Show kernel times".to_string(),
                enabled: true,
                checked: self.show_kernel_times,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_VIEW_SUMMARY,
                label: "Summary view".to_string(),
                enabled: true,
                checked: self.summary_view,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_COPY_PERF,
                label: "Copy".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
        ]
    }

    fn build_startup_row_context_items(&self, enabled: bool) -> Vec<ContextMenuItemEntry> {
        vec![
            ContextMenuItemEntry {
                cmd_id: IDM_STARTUP_ENABLE,
                label: "Enable".to_string(),
                enabled: !enabled,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_STARTUP_DISABLE,
                label: "Disable".to_string(),
                enabled,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_OPEN_FILE_LOCATION,
                label: "Open file location".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_PROPERTIES,
                label: "Properties".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
        ]
    }

    fn build_service_row_context_items(&self, running: bool) -> Vec<ContextMenuItemEntry> {
        vec![
            ContextMenuItemEntry {
                cmd_id: IDM_SVC_START,
                label: "Start".to_string(),
                enabled: !running,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_SVC_STOP,
                label: "Stop".to_string(),
                enabled: running,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_SVC_RESTART,
                label: "Restart".to_string(),
                enabled: running,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_GO_TO_DETAILS,
                label: "Go to details".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_SVC_OPEN_MMC,
                label: "Open Services".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
        ]
    }

    fn build_background_context_items(&self) -> Vec<ContextMenuItemEntry> {
        let mut items = vec![
            ContextMenuItemEntry {
                cmd_id: IDM_RUN_NEW_TASK,
                label: "Run new task".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_REFRESH,
                label: "Refresh now".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_SPEED_HIGH,
                label: "Update speed: High".to_string(),
                enabled: true,
                checked: self.update_speed == Win11UpdateSpeed::High,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_SPEED_NORMAL,
                label: "Update speed: Normal".to_string(),
                enabled: true,
                checked: self.update_speed == Win11UpdateSpeed::Normal,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_SPEED_LOW,
                label: "Update speed: Low".to_string(),
                enabled: true,
                checked: self.update_speed == Win11UpdateSpeed::Low,
                is_separator: false,
            },
            ContextMenuItemEntry {
                cmd_id: IDM_SPEED_PAUSED,
                label: "Update speed: Paused".to_string(),
                enabled: true,
                checked: self.update_speed == Win11UpdateSpeed::Paused,
                is_separator: false,
            },
        ];
        if self.nav_page == Win11NavPage::Processes {
            items.push(ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            });
            items.push(ContextMenuItemEntry {
                cmd_id: IDM_EXPAND_GROUP,
                label: if self.collapsed_groups {
                    "Expand all".to_string()
                } else {
                    "Collapse all".to_string()
                },
                enabled: true,
                checked: false,
                is_separator: false,
            });
        } else if self.nav_page == Win11NavPage::Details {
            items.push(ContextMenuItemEntry {
                cmd_id: 0,
                label: String::new(),
                enabled: false,
                checked: false,
                is_separator: true,
            });
            items.push(ContextMenuItemEntry {
                cmd_id: IDM_SELECT_COLUMNS,
                label: "Select columns...".to_string(),
                enabled: true,
                checked: false,
                is_separator: false,
            });
        }
        items
    }

    fn page_control_screen_rect(&self, control_id: u32) -> Option<PxRect> {
        let pr = self.page_host_rect;
        self.active_page
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| PxRect {
                x: pr.x + c.rect.x,
                y: pr.y + c.rect.y,
                w: c.rect.w,
                h: c.rect.h,
            })
    }

    fn hit_test_list_row(&self, list_ctrl_id: u32, x: i32, y: i32, pr: PxRect) -> Option<usize> {
        let ctrl = self
            .active_page
            .children
            .iter()
            .find(|c| c.control_id == list_ctrl_id)?;
        let lr = PxRect {
            x: pr.x + ctrl.rect.x,
            y: pr.y + ctrl.rect.y,
            w: ctrl.rect.w,
            h: ctrl.rect.h,
        };
        if !point_in_rect(x, y, lr) {
            return None;
        }
        let header_h = 24;
        let row_h = 24;
        let rel_y = y - lr.y - header_h;
        if rel_y < 0 {
            return None;
        }
        Some((rel_y / row_h) as usize)
    }

    fn hit_test_context_menu_item(&self, menu: &Win11ContextMenuState, x: i32, y: i32) -> Option<usize> {
        let mr = self.context_menu_rect(menu);
        if !point_in_rect(x, y, mr) {
            return None;
        }
        let mut cy = mr.y + 4;
        for (idx, item) in menu.items.iter().enumerate() {
            let ih = if item.is_separator { 9 } else { 26 };
            if y >= cy && y < cy + ih {
                return if item.is_separator { None } else { Some(idx) };
            }
            cy += ih;
        }
        None
    }

    fn modal_screen_origin(&self, modal: &RecompDialogTree) -> (i32, i32) {
        let cw = self.main_dialog.client_size.w;
        let ch = self.main_dialog.client_size.h;
        let mx = ((cw - modal.client_size.w) / 2).max(8);
        let my = ((ch - modal.client_size.h) / 2).max(8);
        (mx, my)
    }

    fn handle_left_click(&mut self, x: i32, y: i32) -> bool {
        // 1. Active context menu captures clicks first
        if let Some(menu) = self.context_menu.clone() {
            if let Some(item_idx) = self.hit_test_context_menu_item(&menu, x, y) {
                return self.activate_context_menu_item(item_idx);
            }
            self.context_menu = None;
            return true;
        }

        // 2. Active modal captures clicks next
        if let Some(modal) = &self.active_modal {
            let (mx, my) = self.modal_screen_origin(modal);
            let mut clicked_id = None;
            for child in &modal.children {
                let r = PxRect {
                    x: mx + child.rect.x,
                    y: my + child.rect.y,
                    w: child.rect.w,
                    h: child.rect.h,
                };
                if point_in_rect(x, y, r) {
                    clicked_id = Some(child.control_id);
                    break;
                }
            }
            if let Some(cid) = clicked_id {
                return self.handle_modal_control_click(cid);
            }
            return true;
        }

        // 3. Top shell controls (nav toggle & search box)
        if let Some(toggle) = self
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_NAV_TOGGLE)
        {
            if point_in_rect(x, y, toggle.rect) {
                return self.wm_command(IDC_NAV_TOGGLE as u16);
            }
        }
        if let Some(sb) = self
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_SEARCH_BOX)
        {
            if point_in_rect(x, y, sb.rect) {
                self.search_focused = true;
                return true;
            }
        }
        self.search_focused = false;

        // 4. Left NavigationView rail items
        let nav_w = if self.nav_pane_expanded { 176 } else { 48 };
        let h = self.main_dialog.client_size.h;
        for (i, page) in Win11NavPage::ALL.iter().enumerate() {
            let is_settings = *page == Win11NavPage::Settings;
            let iy = if is_settings {
                (h - 38).max(44)
            } else {
                48 + (i as i32) * 34
            };
            let item_rect = PxRect {
                x: 6,
                y: iy,
                w: nav_w - 12,
                h: 30,
            };
            if point_in_rect(x, y, item_rect) {
                return self.navigate_to(*page);
            }
        }

        // 5. Active page controls
        let pr = self.page_host_rect;
        if !point_in_rect(x, y, pr) {
            return false;
        }

        // Page-specific rich list / sidebar hit-testing
        match self.nav_page {
            Win11NavPage::Processes => {
                if let Some(lr) = self.page_control_screen_rect(IDC_PROC_LIST) {
                    if point_in_rect(x, y, lr) {
                        if y < lr.y + 24 {
                            let cols = self.process_column_rects(lr);
                            for (i, &(kind, cr)) in cols.iter().enumerate() {
                                if i < 5 && (cr.x + cr.w - x).abs() <= 3 {
                                    self.resizing_col = Some((i, x, self.proc_col_weights[i]));
                                    return true;
                                }
                                if point_in_rect(x, y, cr) {
                                    self.sort_processes_by(kind);
                                    return true;
                                }
                            }
                        }
                        let row_idx = ((y - lr.y - 24) / 24) as usize;
                        return self.select_filtered_process(row_idx);
                    }
                }
            }
            Win11NavPage::Details => {
                if let Some(lr) = self.page_control_screen_rect(IDC_DETAILS_LIST) {
                    if point_in_rect(x, y, lr) {
                        if y < lr.y + 24 {
                            let rel_x = x - lr.x;
                            let col = if rel_x < (lr.w * 32) / 100 {
                                ProcessSortColumn::Name
                            } else if rel_x < (lr.w * 46) / 100 {
                                ProcessSortColumn::Pid
                            } else if rel_x < (lr.w * 72) / 100 {
                                ProcessSortColumn::Cpu
                            } else {
                                ProcessSortColumn::Memory
                            };
                            self.sort_processes_by(col);
                            return true;
                        }
                        let row_idx = ((y - lr.y - 24) / 24) as usize;
                        return self.select_filtered_process(row_idx);
                    }
                }
            }
            Win11NavPage::Performance => {
                if let Some(sr) = self.page_control_screen_rect(IDC_PERF_SIDEBAR) {
                    if point_in_rect(x, y, sr) {
                        let card_h = 46;
                        let idx = ((y - sr.y - 4).max(0) / card_h) as usize;
                        if let Some(res) = PerfResource::from_index(idx) {
                            self.selected_perf_resource = res;
                            self.sync_active_page_state();
                            return true;
                        }
                    }
                }
            }
            Win11NavPage::StartupApps => {
                if let Some(row_idx) = self.hit_test_list_row(IDC_STARTUP_LIST, x, y, pr) {
                    if row_idx < self.startup_apps.len() {
                        self.selected_startup_index = Some(row_idx);
                        return true;
                    }
                }
            }
            Win11NavPage::Services => {
                if let Some(row_idx) = self.hit_test_list_row(IDC_SVC_LIST, x, y, pr) {
                    if row_idx < self.services.len() {
                        self.selected_service_index = Some(row_idx);
                        return true;
                    }
                }
            }
            Win11NavPage::Users => {
                if let Some(row_idx) = self.hit_test_list_row(IDC_USERS_LIST, x, y, pr) {
                    if row_idx < self.users.len() {
                        self.selected_user_index = Some(row_idx);
                        return true;
                    }
                }
            }
            _ => {}
        }

        // Toolbar buttons, checkboxes, and radios on the active page
        let mut clicked_ctrl = None;
        for child in &self.active_page.children {
            if child.class_name != "BUTTON" {
                continue;
            }
            let r = PxRect {
                x: pr.x + child.rect.x,
                y: pr.y + child.rect.y,
                w: child.rect.w,
                h: child.rect.h,
            };
            if point_in_rect(x, y, r) && child.enabled {
                clicked_ctrl = Some(child.control_id);
                break;
            }
        }
        if let Some(cid) = clicked_ctrl {
            return self.wm_command(cid as u16);
        }
        false
    }

    fn handle_modal_control_click(&mut self, control_id: u32) -> bool {
        let Some(modal_id) = self.active_modal.as_ref().map(|m| m.dialog_res_id) else {
            return false;
        };
        if control_id == IDOK || control_id == IDCANCEL {
            return self.wm_command(control_id as u16);
        }
        match (modal_id, control_id) {
            (IDD_RUN_NEW_TASK, IDC_RUN_ADMIN_CHK) => {
                self.run_task_admin = !self.run_task_admin;
                if let Some(modal) = &mut self.active_modal {
                    for child in &mut modal.children {
                        if child.control_id == IDC_RUN_ADMIN_CHK {
                            child.checked = self.run_task_admin;
                        }
                    }
                }
                true
            }
            (IDD_EFFICIENCY_CONFIRM, IDC_EFF_DONTASK) => {
                if let Some(modal) = &mut self.active_modal {
                    for child in &mut modal.children {
                        if child.control_id == IDC_EFF_DONTASK {
                            child.checked = !child.checked;
                        }
                    }
                }
                true
            }
            (IDD_AFFINITY, IDC_AFF_ALL) => {
                self.affinity_draft_mask = if (self.affinity_draft_mask & 0xFF) == 0xFF {
                    0x01
                } else {
                    0xFF
                };
                if let Some(modal) = &mut self.active_modal {
                    Self::sync_affinity_modal_checks(modal, self.affinity_draft_mask);
                }
                true
            }
            (IDD_AFFINITY, IDC_AFF_CPU0..=IDC_AFF_CPU7) => {
                let bit = control_id - IDC_AFF_CPU0;
                let toggled = self.affinity_draft_mask ^ (1u32 << bit);
                if (toggled & 0xFF) != 0 {
                    self.affinity_draft_mask = toggled;
                    if let Some(modal) = &mut self.active_modal {
                        Self::sync_affinity_modal_checks(modal, self.affinity_draft_mask);
                    }
                }
                true
            }
            _ => false,
        }
    }

    fn handle_mouse_move(&mut self, x: i32, y: i32) -> bool {
        if let Some((col_idx, start_x, orig_weight)) = self.resizing_col {
            let lr_w = self
                .page_control_screen_rect(IDC_PROC_LIST)
                .map(|r| r.w)
                .unwrap_or(500)
                .max(100);
            let delta_weight = ((x - start_x) * 100) / lr_w;
            self.resize_column(col_idx, orig_weight + delta_weight);
            return true;
        }
        if let Some(menu) = self.context_menu.clone() {
            let hovered = self.hit_test_context_menu_item(&menu, x, y);
            if let Some(m) = &mut self.context_menu {
                if m.hovered_index != hovered {
                    m.hovered_index = hovered;
                    return true;
                }
            }
            return false;
        }

        // Left nav rail hover
        let nav_w = if self.nav_pane_expanded && self.main_dialog.client_size.w >= 460 {
            176
        } else {
            48
        };
        let h = self.main_dialog.client_size.h;
        let mut next_nav = None;
        for (i, page) in Win11NavPage::ALL.iter().enumerate() {
            let is_settings = *page == Win11NavPage::Settings;
            let iy = if is_settings {
                (h - 38).max(44)
            } else {
                48 + (i as i32) * 34
            };
            let item_rect = PxRect {
                x: 6,
                y: iy,
                w: nav_w - 12,
                h: 30,
            };
            if point_in_rect(x, y, item_rect) {
                next_nav = Some(*page);
                break;
            }
        }

        let pr = self.page_host_rect;
        let mut next_col = None;
        let mut next_perf = None;
        if self.nav_page == Win11NavPage::Processes {
            if let Some(lr) = self.page_control_screen_rect(IDC_PROC_LIST) {
                if point_in_rect(x, y, lr) && y < lr.y + 24 {
                    for (i, &(_, cr)) in self.process_column_rects(lr).iter().enumerate() {
                        if point_in_rect(x, y, cr) {
                            next_col = Some(i);
                            break;
                        }
                    }
                }
            }
        } else if self.nav_page == Win11NavPage::Performance {
            if let Some(sr) = self.page_control_screen_rect(IDC_PERF_SIDEBAR) {
                if point_in_rect(x, y, sr) {
                    let idx = ((y - sr.y - 4).max(0) / 46) as usize;
                    if idx < PerfResource::ALL.len() {
                        next_perf = Some(idx);
                    }
                }
            }
        }

        let list_id = match self.nav_page {
            Win11NavPage::Processes => Some(IDC_PROC_LIST),
            Win11NavPage::Details => Some(IDC_DETAILS_LIST),
            Win11NavPage::StartupApps => Some(IDC_STARTUP_LIST),
            Win11NavPage::Services => Some(IDC_SVC_LIST),
            _ => None,
        };
        let next_hover = list_id.and_then(|id| self.hit_test_list_row(id, x, y, pr));
        let changed = self.hovered_row != next_hover
            || self.hovered_nav != next_nav
            || self.hovered_col != next_col
            || self.hovered_perf_card != next_perf;
        self.hovered_row = next_hover;
        self.hovered_nav = next_nav;
        self.hovered_col = next_col;
        self.hovered_perf_card = next_perf;
        changed
    }

    fn handle_key_down(&mut self, vk: u32) -> bool {
        // When search bar or Run new task modal is focused, accept VK_BACK and printable VKs
        // directly from WM_KEYDOWN (as well as WM_CHAR).
        let run_modal_open = self
            .active_modal
            .as_ref()
            .is_some_and(|m| m.dialog_res_id == IDD_RUN_NEW_TASK);
        if self.search_focused || run_modal_open {
            if vk == VK_BACK {
                return self.handle_char(0x08);
            }
            let mapped_char = match vk {
                0x30..=0x39 => Some(vk as u8 as char),
                0x41..=0x5A => Some((vk as u8 as char).to_ascii_lowercase()),
                VK_SPACE => Some(' '),
                0xBE => Some('.'),
                0xBD => Some('-'),
                _ => None,
            };
            if let Some(ch) = mapped_char {
                return self.handle_char(ch as u32);
            }
        }
        match vk {
            VK_ESCAPE => {
                if self.close_context_menu() {
                    return true;
                }
                if self.close_modal() {
                    return true;
                }
                self.wm_command(IDM_CLEAR_SEARCH)
            }
            VK_RETURN => {
                if self.active_modal.is_some() {
                    return self.wm_command(IDOK as u16);
                }
                false
            }
            VK_DELETE => self.wm_command(IDM_END_TASK),
            VK_F5 => self.wm_command(IDM_REFRESH),
            VK_UP => self.step_selection(-1),
            VK_DOWN => self.step_selection(1),
            _ => false,
        }
    }

    fn step_selection(&mut self, delta: isize) -> bool {
        match self.nav_page {
            Win11NavPage::Processes | Win11NavPage::Details => {
                let len = self.processes.len();
                if len == 0 {
                    return false;
                }
                let cur = self.selected_process_index.unwrap_or(0) as isize;
                let next = (cur + delta).clamp(0, (len - 1) as isize) as usize;
                self.selected_process_index = Some(next);
                self.sync_active_page_state();
                true
            }
            Win11NavPage::Performance => {
                let cur = self.selected_perf_resource.index() as isize;
                let next = (cur + delta).clamp(0, (PerfResource::ALL.len() - 1) as isize) as usize;
                if let Some(res) = PerfResource::from_index(next) {
                    self.selected_perf_resource = res;
                    self.sync_active_page_state();
                    return true;
                }
                false
            }
            Win11NavPage::StartupApps => {
                let len = self.startup_apps.len();
                if len == 0 {
                    return false;
                }
                let cur = self.selected_startup_index.unwrap_or(0) as isize;
                self.selected_startup_index =
                    Some((cur + delta).clamp(0, (len - 1) as isize) as usize);
                true
            }
            Win11NavPage::Services => {
                let len = self.services.len();
                if len == 0 {
                    return false;
                }
                let cur = self.selected_service_index.unwrap_or(0) as isize;
                self.selected_service_index =
                    Some((cur + delta).clamp(0, (len - 1) as isize) as usize);
                true
            }
            _ => false,
        }
    }

    fn handle_char(&mut self, ch_code: u32) -> bool {
        let Some(ch) = char::from_u32(ch_code) else {
            return false;
        };
        if let Some(modal) = &mut self.active_modal {
            if modal.dialog_res_id == IDD_RUN_NEW_TASK {
                if ch_code == 0x08 {
                    self.run_task_input.pop();
                } else if !ch.is_control() {
                    self.run_task_input.push(ch);
                } else {
                    return false;
                }
                modal.set_dlg_item_text(IDC_RUN_OPEN_EDIT, self.run_task_input.clone());
                return true;
            }
        }
        if self.search_focused {
            let mut next = self.search_query.clone();
            if ch_code == 0x08 {
                next.pop();
            } else if !ch.is_control() {
                next.push(ch);
            } else {
                return false;
            }
            self.set_search_query(next);
            return true;
        }
        false
    }

    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        // Modal confirmation dialog OK/Cancel dispatch
        if let Some(modal) = &self.active_modal {
            let modal_id = modal.dialog_res_id;
            if cmd_id == IDOK as u16 {
                match modal_id {
                    IDD_EFFICIENCY_CONFIRM => {
                        let dont_ask = modal
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_EFF_DONTASK)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        if dont_ask {
                            self.confirm_efficiency_mode = false;
                        }
                        self.active_modal = None;
                        if let Some(idx) = self.selected_process_index {
                            if let Some(p) = self.processes.get_mut(idx) {
                                p.efficiency_mode = true;
                                p.priority = ProcessPriority::Low;
                                self.events.push(Win11TaskMgrEvent::EfficiencyModeToggled {
                                    pid: p.pid,
                                    enabled: true,
                                });
                            }
                        }
                        return true;
                    }
                    IDD_RUN_NEW_TASK => {
                        let cmd_name = self.run_task_input.trim().to_string();
                        self.active_modal = None;
                        if !cmd_name.is_empty() {
                            let pid = self.next_spawn_pid;
                            self.next_spawn_pid += 4;
                            self.upsert_process(Win11ProcessEntry {
                                pid,
                                parent_pid: 1024,
                                name: cmd_name,
                                publisher: "Local Application".to_string(),
                                user: if self.run_task_admin {
                                    "Administrator".to_string()
                                } else {
                                    "vida".to_string()
                                },
                                group: ProcessGroup::Apps,
                                cpu_tenths: 6,
                                memory_mb: 36,
                                disk_mb_s_tenths: 2,
                                net_mbps_tenths: 0,
                                gpu_percent: 0,
                                efficiency_mode: false,
                                priority: ProcessPriority::Normal,
                                affinity_mask: 0xFF,
                            });
                            self.select_process_by_pid(pid);
                            self.run_task_input.clear();
                        }
                        return true;
                    }
                    IDD_AFFINITY => {
                        let mask = self.affinity_draft_mask;
                        self.active_modal = None;
                        if mask != 0 {
                            if let Some(idx) = self.selected_process_index {
                                if let Some(p) = self.processes.get_mut(idx) {
                                    p.affinity_mask = mask;
                                }
                            }
                        }
                        return true;
                    }
                    _ => {
                        self.active_modal = None;
                        return true;
                    }
                }
            }
            if cmd_id == IDCANCEL as u16 {
                self.active_modal = None;
                return true;
            }
        }

        match cmd_id {
            c if c == IDC_NAV_TOGGLE as u16 || c == IDM_TOGGLE_NAV_PANE => {
                self.nav_pane_expanded = !self.nav_pane_expanded;
                let w = self.main_dialog.client_size.w;
                let h = self.main_dialog.client_size.h;
                self.size_layout(w, h);
                true
            }
            c if c == IDC_NAV_SETTINGS as u16 || c == IDM_OPEN_SETTINGS => {
                self.navigate_to(Win11NavPage::Settings)
            }
            IDM_NEXT_PAGE => {
                let next = (self.nav_page.index() + 1) % Win11NavPage::ALL.len();
                self.navigate_to(Win11NavPage::from_index(next).unwrap_or(Win11NavPage::Processes))
            }
            IDM_PREV_PAGE => {
                let len = Win11NavPage::ALL.len();
                let prev = (self.nav_page.index() + len - 1) % len;
                self.navigate_to(Win11NavPage::from_index(prev).unwrap_or(Win11NavPage::Processes))
            }
            IDM_FOCUS_SEARCH => {
                self.search_focused = true;
                true
            }
            IDM_CLEAR_SEARCH => {
                if self.close_context_menu() {
                    return true;
                }
                if self.active_modal.is_some() {
                    return self.close_modal();
                }
                self.search_focused = false;
                self.set_search_query("");
                true
            }
            c if c == IDM_RUN_NEW_TASK
                || c == IDC_PROC_RUN_NEW as u16
                || c == IDC_DETAILS_RUN_NEW as u16 =>
            {
                self.open_modal(IDD_RUN_NEW_TASK);
                self.events.push(Win11TaskMgrEvent::OpenRunNewTask);
                true
            }
            c if c == IDM_END_TASK
                || c == IDC_PROC_END_TASK as u16
                || c == IDC_DETAILS_END_TASK as u16 =>
            {
                self.end_selected_process(false)
            }
            c if c == IDM_END_PROCESS_TREE || c == IDC_DETAILS_END_TREE as u16 => {
                self.end_selected_process(true)
            }
            c if c == IDM_EFFICIENCY_MODE
                || c == IDC_PROC_EFFICIENCY as u16
                || c == IDC_DETAILS_EFFICIENCY as u16 =>
            {
                self.toggle_efficiency_mode()
            }
            c if c == IDC_PROC_COLLAPSE as u16 || c == IDM_EXPAND_GROUP => {
                self.collapsed_groups = !self.collapsed_groups;
                self.sync_active_page_state();
                true
            }
            IDM_GO_TO_DETAILS => self.navigate_to(Win11NavPage::Details),
            IDM_PRIO_REALTIME => self.set_selected_priority(ProcessPriority::Realtime),
            IDM_PRIO_HIGH => self.set_selected_priority(ProcessPriority::High),
            IDM_PRIO_ABOVENORMAL => self.set_selected_priority(ProcessPriority::AboveNormal),
            IDM_PRIO_NORMAL => self.set_selected_priority(ProcessPriority::Normal),
            IDM_PRIO_BELOWNORMAL => self.set_selected_priority(ProcessPriority::BelowNormal),
            IDM_PRIO_LOW => self.set_selected_priority(ProcessPriority::Low),
            c if c == IDM_SET_AFFINITY || c == IDC_DETAILS_AFFINITY as u16 => {
                if let Some(idx) = self.selected_process_index {
                    if let Some(p) = self.processes.get(idx) {
                        let pid = p.pid;
                        self.open_modal(IDD_AFFINITY);
                        self.events.push(Win11TaskMgrEvent::OpenAffinityDialog(pid));
                        return true;
                    }
                }
                false
            }
            IDM_CREATE_DUMP => {
                if let Some(idx) = self.selected_process_index {
                    if let Some(p) = self.processes.get(idx) {
                        self.events.push(Win11TaskMgrEvent::CreateMemoryDump(p.pid));
                        return true;
                    }
                }
                false
            }
            c if c == IDM_CREATE_KERNEL_DUMP_FULL || c == IDC_DETAILS_DUMP as u16 => {
                self.events
                    .push(Win11TaskMgrEvent::CreateLiveKernelDump { full: true });
                true
            }
            IDM_CREATE_KERNEL_DUMP_STACKS => {
                self.events
                    .push(Win11TaskMgrEvent::CreateLiveKernelDump { full: false });
                true
            }
            IDM_SELECT_COLUMNS => self.open_modal(IDD_SELECT_COLUMNS),
            IDM_GRAPH_OVERALL => {
                self.cpu_graph_mode = CpuGraphMode::Overall;
                true
            }
            IDM_GRAPH_LOGICAL => {
                self.cpu_graph_mode = CpuGraphMode::LogicalProcessors;
                true
            }
            IDM_GRAPH_NUMA => {
                self.cpu_graph_mode = CpuGraphMode::NumaNodes;
                true
            }
            IDM_KERNEL_TIMES => {
                self.show_kernel_times = !self.show_kernel_times;
                true
            }
            IDM_VIEW_SUMMARY => {
                self.summary_view = !self.summary_view;
                true
            }
            IDM_VIEW_GRAPH_SUMMARY => {
                self.summary_view = true;
                true
            }
            c if c == IDM_COPY_PERF || c == IDC_PERF_COPY as u16 => {
                let mem_pct =
                    ((self.perf.mem_in_use_mb * 100) / self.perf.mem_total_mb.max(1)).min(100);
                self.last_copied_perf = Some(format!(
                    "{}\nCPU: {}% ({}.{:02} GHz)\nMemory: {:.1}/{:.1} GB ({}%)\nDisk: {}%  Network: {}%  GPU: {}%\nProcesses: {}  Threads: {}  Handles: {}",
                    self.selected_perf_resource.title(),
                    self.perf.cpu_percent,
                    self.perf.speed_ghz_hundredths / 100,
                    self.perf.speed_ghz_hundredths % 100,
                    self.perf.mem_in_use_mb as f32 / 1024.0,
                    self.perf.mem_total_mb as f32 / 1024.0,
                    mem_pct,
                    self.perf.disk_percent,
                    self.perf.net_percent,
                    self.perf.gpu_percent,
                    self.perf.processes,
                    self.perf.threads,
                    self.perf.handles
                ));
                self.events.push(Win11TaskMgrEvent::CopiedPerfSummary);
                true
            }
            c if c == IDM_OPEN_RESMON || c == IDC_PERF_RESMON as u16 => {
                self.events.push(Win11TaskMgrEvent::OpenResourceMonitor);
                true
            }
            c if c == IDM_DELETE_USAGE_HIST || c == IDC_APPHIST_DELETE as u16 => {
                self.app_history.clear();
                self.events.push(Win11TaskMgrEvent::UsageHistoryDeleted);
                true
            }
            c if c == IDM_STARTUP_ENABLE || c == IDC_STARTUP_ENABLE as u16 => {
                if let Some(idx) = self.selected_startup_index {
                    if let Some(app) = self.startup_apps.get_mut(idx) {
                        app.enabled = true;
                        self.events.push(Win11TaskMgrEvent::StartupAppToggled {
                            name: app.name.clone(),
                            enabled: true,
                        });
                        return true;
                    }
                }
                false
            }
            c if c == IDM_STARTUP_DISABLE || c == IDC_STARTUP_DISABLE as u16 => {
                if let Some(idx) = self.selected_startup_index {
                    if let Some(app) = self.startup_apps.get_mut(idx) {
                        app.enabled = false;
                        self.events.push(Win11TaskMgrEvent::StartupAppToggled {
                            name: app.name.clone(),
                            enabled: false,
                        });
                        return true;
                    }
                }
                false
            }
            c if c == IDM_SVC_START || c == IDC_SVC_START as u16 => {
                if let Some(idx) = self.selected_service_index {
                    if let Some(svc) = self.services.get_mut(idx) {
                        svc.running = true;
                        if svc.pid.is_none() {
                            svc.pid = Some(3200 + idx as u32);
                        }
                        self.events.push(Win11TaskMgrEvent::ServiceStateChanged {
                            name: svc.name.clone(),
                            running: true,
                        });
                        return true;
                    }
                }
                false
            }
            c if c == IDM_SVC_STOP || c == IDC_SVC_STOP as u16 => {
                if let Some(idx) = self.selected_service_index {
                    if let Some(svc) = self.services.get_mut(idx) {
                        svc.running = false;
                        svc.pid = None;
                        self.events.push(Win11TaskMgrEvent::ServiceStateChanged {
                            name: svc.name.clone(),
                            running: false,
                        });
                        return true;
                    }
                }
                false
            }
            c if c == IDM_SVC_RESTART || c == IDC_SVC_RESTART as u16 => {
                if let Some(idx) = self.selected_service_index {
                    if let Some(svc) = self.services.get_mut(idx) {
                        svc.running = true;
                        svc.pid = Some(3400 + idx as u32);
                        self.events.push(Win11TaskMgrEvent::ServiceStateChanged {
                            name: svc.name.clone(),
                            running: true,
                        });
                        return true;
                    }
                }
                false
            }
            c if c == IDM_SVC_OPEN_MMC || c == IDC_SVC_OPEN_MMC as u16 => {
                self.events.push(Win11TaskMgrEvent::OpenServicesMmc);
                true
            }
            c if c == IDM_USER_DISCONNECT || c == IDC_USERS_DISCONNECT as u16 => {
                if let Some(idx) = self.selected_user_index {
                    if let Some(u) = self.users.get_mut(idx) {
                        u.active = false;
                        self.events
                            .push(Win11TaskMgrEvent::UserDisconnected(u.session_id));
                        return true;
                    }
                }
                false
            }
            IDM_SPEED_HIGH => {
                self.update_speed = Win11UpdateSpeed::High;
                self.sync_active_page_state();
                true
            }
            IDM_SPEED_NORMAL => {
                self.update_speed = Win11UpdateSpeed::Normal;
                self.sync_active_page_state();
                true
            }
            IDM_SPEED_LOW => {
                self.update_speed = Win11UpdateSpeed::Low;
                self.sync_active_page_state();
                true
            }
            IDM_SPEED_PAUSED => {
                self.update_speed = Win11UpdateSpeed::Paused;
                self.sync_active_page_state();
                true
            }
            IDM_REFRESH => {
                self.refresh_count += 1;
                self.recompute_perf_from_processes(true);
                self.sync_active_page_state();
                self.events.push(Win11TaskMgrEvent::RefreshRequested);
                true
            }
            c if c == IDM_ALWAYSONTOP || c == IDC_SET_ALWAYSONTOP as u16 => {
                self.always_on_top = !self.always_on_top;
                self.sync_active_page_state();
                true
            }
            c if c == IDM_MINIMIZEONUSE || c == IDC_SET_MINONUSE as u16 => {
                self.minimize_on_use = !self.minimize_on_use;
                self.sync_active_page_state();
                true
            }
            c if c == IDM_HIDEWHENMIN || c == IDC_SET_HIDEWHENMIN as u16 => {
                self.hide_when_minimized = !self.hide_when_minimized;
                self.sync_active_page_state();
                true
            }
            c if c == IDC_SET_FULLACCOUNT as u16 => {
                self.show_full_account_name = !self.show_full_account_name;
                self.sync_active_page_state();
                true
            }
            c if c == IDC_SET_ALLHIST as u16 => {
                self.show_history_all_processes = !self.show_history_all_processes;
                self.sync_active_page_state();
                true
            }
            c if c == IDC_SET_EFF_CONFIRM as u16 => {
                self.confirm_efficiency_mode = !self.confirm_efficiency_mode;
                self.sync_active_page_state();
                true
            }
            c if c == IDM_THEME_SYSTEM || c == IDC_SET_THEME_SYSTEM as u16 => {
                self.theme = Win11Theme::System;
                self.sync_active_page_state();
                true
            }
            c if c == IDM_THEME_LIGHT || c == IDC_SET_THEME_LIGHT as u16 => {
                self.theme = Win11Theme::Light;
                self.sync_active_page_state();
                true
            }
            c if c == IDM_THEME_DARK || c == IDC_SET_THEME_DARK as u16 => {
                self.theme = Win11Theme::Dark;
                self.sync_active_page_state();
                true
            }
            IDM_RESTORE => {
                self.minimized = false;
                true
            }
            IDM_HELP => {
                self.events.push(Win11TaskMgrEvent::ShowHelp);
                true
            }
            IDM_EXIT => {
                self.closed = true;
                self.events.push(Win11TaskMgrEvent::ExitRequested);
                true
            }
            _ => false,
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, code: u32, index: usize) -> bool {
        match (control_id, code) {
            (IDC_NAV_LIST, LBN_SELCHANGE) | (IDC_NAV_LIST, TCN_SELCHANGE) => {
                if let Some(page) = Win11NavPage::from_index(index) {
                    return self.navigate_to(page);
                }
                false
            }
            (IDC_PERF_SIDEBAR, LBN_SELCHANGE) => {
                if let Some(res) = PerfResource::from_index(index) {
                    self.selected_perf_resource = res;
                    self.sync_active_page_state();
                    return true;
                }
                false
            }
            (IDC_PROC_LIST, LVN_ITEMCHANGED) | (IDC_DETAILS_LIST, LVN_ITEMCHANGED) => {
                if index < self.processes.len() {
                    self.selected_process_index = Some(index);
                    self.sync_active_page_state();
                    return true;
                }
                false
            }
            (IDC_STARTUP_LIST, LVN_ITEMCHANGED) => {
                if index < self.startup_apps.len() {
                    self.selected_startup_index = Some(index);
                    return true;
                }
                false
            }
            (IDC_SVC_LIST, LVN_ITEMCHANGED) => {
                if index < self.services.len() {
                    self.selected_service_index = Some(index);
                    return true;
                }
                false
            }
            (IDC_USERS_LIST, LVN_ITEMCHANGED) => {
                if index < self.users.len() {
                    self.selected_user_index = Some(index);
                    return true;
                }
                false
            }
            (IDC_SEARCH_BOX, EN_CHANGE) => {
                self.sync_active_page_state();
                true
            }
            _ => false,
        }
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_INITDIALOG => {
                self.wm_initdialog();
                true
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i16 as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.size_layout(width, height);
                true
            }
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                self.wm_command(cmd_id)
            }
            WM_NOTIFY => self.wm_notify(wparam, LBN_SELCHANGE, lparam as usize),
            WM_TIMER => {
                self.on_timer_tick();
                true
            }
            WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_left_click(x, y)
            }
            WM_LBUTTONUP => {
                let was = self.resizing_col.is_some();
                self.resizing_col = None;
                was
            }
            WM_RBUTTONDOWN | WM_CONTEXTMENU => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.open_context_menu_at(x, y)
            }
            WM_MOUSEMOVE => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_mouse_move(x, y)
            }
            WM_KEYDOWN => self.handle_key_down(wparam),
            WM_CHAR => self.handle_char(wparam),
            WM_CLOSE => self.wm_command(IDM_EXIT),
            _ => false,
        }
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    /// Renders the Windows 11 WinUI 3 Mica Task Manager frame into RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let dark = self.is_dark_theme();
        let mica_base = if dark {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            [0xF3, 0xF3, 0xF3, 0xFF]
        };
        let card_bg = if dark {
            [0x2B, 0x2B, 0x2B, 0xFF]
        } else {
            [0xFA, 0xFA, 0xFA, 0xFF]
        };
        let card_border = if dark {
            [0x3A, 0x3A, 0x3A, 0xFF]
        } else {
            [0xE5, 0xE5, 0xE5, 0xFF]
        };
        let text_col = if dark {
            [0xF3, 0xF3, 0xF3, 0xFF]
        } else {
            [0x1A, 0x1A, 0x1A, 0xFF]
        };
        let accent = if dark {
            [0x60, 0xCD, 0xFF, 0xFF]
        } else {
            [0x00, 0x67, 0xC0, 0xFF]
        };
        let nav_active_bg = if dark {
            [0x2D, 0x2D, 0x2D, 0xFF]
        } else {
            [0xE9, 0xE9, 0xE9, 0xFF]
        };

        let mut frame = vec![0u8; w * h * 4];
        // Subtle Mica backdrop tint (cool blue-violet top-left wash)
        for y in 0..h {
            let yf = y as f32 / (h.max(1) as f32);
            for x in 0..w {
                let xf = x as f32 / (w.max(1) as f32);
                let wash = ((1.0 - xf) * (1.0 - yf) * 8.0) as i32;
                let idx = (y * w + x) * 4;
                if dark {
                    frame[idx] = (mica_base[0] as i32 + wash / 2).clamp(0, 255) as u8;
                    frame[idx + 1] = (mica_base[1] as i32 + wash / 2).clamp(0, 255) as u8;
                    frame[idx + 2] = (mica_base[2] as i32 + wash).clamp(0, 255) as u8;
                    frame[idx + 3] = 0xFF;
                } else {
                    frame[idx] = (mica_base[0] as i32 - wash / 2).clamp(0, 255) as u8;
                    frame[idx + 1] = (mica_base[1] as i32 - wash / 4).clamp(0, 255) as u8;
                    frame[idx + 2] = (mica_base[2] as i32 + wash / 2).clamp(0, 255) as u8;
                    frame[idx + 3] = 0xFF;
                }
            }
        }

        // Top hamburger nav toggle
        if let Some(hb) = self
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_NAV_TOGGLE)
        {
            blit_fill(&mut frame, w, h, hb.rect, nav_active_bg);
            let lx = hb.rect.x + (hb.rect.w - 14) / 2;
            let ty = hb.rect.y + (hb.rect.h - 10) / 2;
            for row in 0..3 {
                blit_fill(
                    &mut frame,
                    w,
                    h,
                    PxRect {
                        x: lx,
                        y: ty + row * 4,
                        w: 14,
                        h: 2,
                    },
                    text_col,
                );
            }
        }

        // Top search bar
        if let Some(sb) = self
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_SEARCH_BOX)
        {
            blit_fill(&mut frame, w, h, sb.rect, card_bg);
            stroke_rect(
                &mut frame,
                w,
                h,
                sb.rect,
                if self.search_focused {
                    accent
                } else {
                    card_border
                },
            );
            draw_text_rgba32(
                &mut frame,
                w,
                sb.rect.x + 8,
                sb.rect.y + 7,
                &sb.text,
                text_col,
                TextStyle::regular(11.0),
                (sb.rect.x + sb.rect.w - 6).min(width as i32),
            );
        }

        // Left WinUI 3 NavigationView rail
        let effective_expanded = self.nav_pane_expanded && (width as i32) >= 460;
        let nav_w = if effective_expanded { 176 } else { 48 };
        let nav_hover_bg = if dark {
            [0x28, 0x28, 0x28, 0xFF]
        } else {
            [0xEE, 0xEE, 0xEE, 0xFF]
        };
        for (i, page) in Win11NavPage::ALL.iter().enumerate() {
            let is_settings = *page == Win11NavPage::Settings;
            let iy = if is_settings {
                (height as i32 - 38).max(44)
            } else {
                48 + (i as i32) * 34
            };
            let item_rect = PxRect {
                x: 6,
                y: iy,
                w: nav_w - 12,
                h: 30,
            };
            if *page == self.nav_page {
                blit_fill(&mut frame, w, h, item_rect, nav_active_bg);
                blit_fill(
                    &mut frame,
                    w,
                    h,
                    PxRect {
                        x: item_rect.x + 2,
                        y: item_rect.y + 7,
                        w: 3,
                        h: 16,
                    },
                    accent,
                );
            } else if self.hovered_nav == Some(*page) {
                blit_fill(&mut frame, w, h, item_rect, nav_hover_bg);
            }
            if effective_expanded {
                draw_text_rgba32(
                    &mut frame,
                    w,
                    item_rect.x + 14,
                    item_rect.y + 8,
                    page.title(),
                    text_col,
                    TextStyle::regular(11.0),
                    (item_rect.x + item_rect.w - 4).min(width as i32),
                );
            }
        }

        // Content card surface and active page composite
        let pr = self.page_host_rect;
        if pr.w > 0 && pr.h > 0 {
            blit_fill(&mut frame, w, h, pr, card_bg);
            stroke_rect(&mut frame, w, h, pr, card_border);
            let page_w = pr.w as u32;
            let page_h = pr.h as u32;
            let page_buf = self.active_page.render_rgba32(page_w, page_h, card_bg);
            let pw = page_w as usize;
            let ph = page_h as usize;
            for py in 0..ph {
                let dy = pr.y + py as i32;
                if dy < 0 || dy >= height as i32 {
                    continue;
                }
                for px in 0..pw {
                    let dx = pr.x + px as i32;
                    if dx < 0 || dx >= width as i32 {
                        continue;
                    }
                    let src = (py * pw + px) * 4;
                    let dst = (dy as usize * w + dx as usize) * 4;
                    frame[dst..dst + 4].copy_from_slice(&page_buf[src..src + 4]);
                }
            }

            match self.nav_page {
                Win11NavPage::Processes => {
                    self.render_processes_table(&mut frame, w, h, pr, dark, accent, text_col);
                }
                Win11NavPage::Details => {
                    self.render_details_table(&mut frame, w, h, pr, dark, accent, text_col);
                }
                Win11NavPage::Performance => {
                    self.render_performance_sparklines(&mut frame, w, h, pr, dark, text_col);
                }
                _ => {}
            }
        }

        // Modal dialog overlay if open
        if let Some(modal) = &self.active_modal {
            self.render_modal_overlay(&mut frame, w, h, modal, dark, card_bg, card_border);
        }

        // Per-row or background context menu popup on top
        if let Some(menu) = &self.context_menu {
            self.render_context_menu_popup(&mut frame, w, h, menu, dark, accent, text_col);
        }

        frame
    }

    #[allow(clippy::too_many_arguments)]
    fn render_processes_table(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        pr: PxRect,
        dark: bool,
        accent: [u8; 4],
        text_col: [u8; 4],
    ) {
        let Some(ctrl) = self
            .active_page
            .children
            .iter()
            .find(|c| c.control_id == IDC_PROC_LIST)
        else {
            return;
        };
        let lr = PxRect {
            x: pr.x + ctrl.rect.x,
            y: pr.y + ctrl.rect.y,
            w: ctrl.rect.w,
            h: ctrl.rect.h,
        };
        let table_bg = if dark {
            [0x24, 0x24, 0x24, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let header_bg = if dark {
            [0x2E, 0x2E, 0x2E, 0xFF]
        } else {
            [0xF3, 0xF3, 0xF3, 0xFF]
        };
        let border_col = if dark {
            [0x3E, 0x3E, 0x3E, 0xFF]
        } else {
            [0xDC, 0xDC, 0xDC, 0xFF]
        };
        let sel_bg = if dark {
            [0x1D, 0x3C, 0x56, 0xFF]
        } else {
            [0xE5, 0xF3, 0xFF, 0xFF]
        };
        let hover_bg = if dark {
            [0x30, 0x30, 0x30, 0xFF]
        } else {
            [0xF5, 0xF7, 0xFA, 0xFF]
        };

        blit_fill(buf, w, h, lr, table_bg);
        stroke_rect(buf, w, h, lr, border_col);

        let header_h = 24;
        let header_rect = PxRect {
            x: lr.x + 1,
            y: lr.y + 1,
            w: (lr.w - 2).max(0),
            h: header_h - 1,
        };
        blit_fill(buf, w, h, header_rect, header_bg);

        let cols = self.process_column_rects(lr);
        let mem_pct = ((self.perf.mem_in_use_mb * 100) / self.perf.mem_total_mb.max(1)).min(100);
        let labels = [
            "Name".to_string(),
            "Status".to_string(),
            format!("CPU {}%", self.perf.cpu_percent),
            format!("Mem {}%", mem_pct),
            format!("Disk {}%", self.perf.disk_percent),
            format!("Net {}%", self.perf.net_percent),
        ];
        let hdr_active_bg = if dark {
            [0x36, 0x3A, 0x42, 0xFF]
        } else {
            [0xE9, 0xF1, 0xFA, 0xFF]
        };
        for (ci, &(kind, cr)) in cols.iter().enumerate() {
            let is_sorted = self.sort_column == kind;
            let is_hovered = self.hovered_col == Some(ci);
            if is_sorted {
                blit_fill(buf, w, h, cr, hdr_active_bg);
            } else if is_hovered {
                blit_fill(buf, w, h, cr, hover_bg);
            }
            if ci > 0 {
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: cr.x,
                        y: cr.y + 3,
                        w: 1,
                        h: (cr.h - 6).max(1),
                    },
                    border_col,
                );
            }
            draw_text_rgba32(
                buf,
                w,
                cr.x + if ci == 0 { 8 } else { 4 },
                lr.y + 6,
                &labels[ci],
                text_col,
                TextStyle::regular(if ci == 0 { 11.0 } else { 10.0 }),
                (cr.x + cr.w - if is_sorted { 14 } else { 3 }).max(cr.x + 4),
            );
            if is_sorted && cr.w >= 18 {
                draw_sort_chevron(
                    buf,
                    w,
                    h,
                    cr.x + cr.w - 8,
                    cr.y + cr.h / 2,
                    !self.sort_ascending,
                    text_col,
                );
            }
        }

        let selected_pid = self.selected_process().map(|p| p.pid);
        let filtered = self.filtered_processes();
        let row_h = 24;
        let mut ry = lr.y + header_h;
        for (row_idx, proc_entry) in filtered.iter().enumerate() {
            if ry + row_h > lr.y + lr.h - 2 {
                break;
            }
            let is_sel = selected_pid == Some(proc_entry.pid);
            let is_hover = self.hovered_row == Some(row_idx);
            let row_rect = PxRect {
                x: lr.x + 1,
                y: ry,
                w: (lr.w - 2).max(0),
                h: row_h,
            };
            if is_sel {
                blit_fill(buf, w, h, row_rect, sel_bg);
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: lr.x + 2,
                        y: ry + 4,
                        w: 3,
                        h: row_h - 8,
                    },
                    accent,
                );
            } else if is_hover {
                blit_fill(buf, w, h, row_rect, hover_bg);
            }

            // Subtle Win11 heatmap cells for CPU, Memory, Disk
            let cpu_heat = heatmap_tint(proc_entry.cpu_tenths as u32 / 2, dark);
            let mem_heat = heatmap_tint(proc_entry.memory_mb / 12, dark);
            let disk_heat = heatmap_tint(proc_entry.disk_mb_s_tenths as u32 * 4, dark);
            if !is_sel {
                for (col_idx, heat) in [(2usize, cpu_heat), (3, mem_heat), (4, disk_heat)] {
                    if let Some(col) = heat {
                        let cr = cols[col_idx].1;
                        blit_fill(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: cr.x,
                                y: ry + 1,
                                w: (cr.w - 1).max(1),
                                h: row_h - 2,
                            },
                            col,
                        );
                    }
                }
            }

            let name_label = if proc_entry.efficiency_mode {
                format!("{} [Eco]", proc_entry.name)
            } else {
                proc_entry.name.clone()
            };
            let status_label = if proc_entry.efficiency_mode {
                "Efficiency"
            } else {
                "Running"
            };
            let cpu_s = format!("{}.{}%", proc_entry.cpu_tenths / 10, proc_entry.cpu_tenths % 10);
            let mem_s = format!("{} MB", proc_entry.memory_mb);
            let disk_s = format!(
                "{}.{} MB/s",
                proc_entry.disk_mb_s_tenths / 10,
                proc_entry.disk_mb_s_tenths % 10
            );
            let net_s = format!(
                "{}.{} Mbps",
                proc_entry.net_mbps_tenths / 10,
                proc_entry.net_mbps_tenths % 10
            );
            let vals: [&str; 6] = [
                &name_label,
                status_label,
                &cpu_s,
                &mem_s,
                &disk_s,
                &net_s,
            ];
            for (ci, val) in vals.iter().enumerate() {
                let cr = cols[ci].1;
                draw_text_rgba32(
                    buf,
                    w,
                    cr.x + if ci == 0 { 10 } else { 4 },
                    ry + 6,
                    val,
                    text_col,
                    TextStyle::regular(if ci == 0 { 11.0 } else { 10.0 }),
                    (cr.x + cr.w - 3).max(cr.x + 4),
                );
            }

            ry += row_h;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_details_table(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        pr: PxRect,
        dark: bool,
        accent: [u8; 4],
        text_col: [u8; 4],
    ) {
        let Some(ctrl) = self
            .active_page
            .children
            .iter()
            .find(|c| c.control_id == IDC_DETAILS_LIST)
        else {
            return;
        };
        let lr = PxRect {
            x: pr.x + ctrl.rect.x,
            y: pr.y + ctrl.rect.y,
            w: ctrl.rect.w,
            h: ctrl.rect.h,
        };
        let table_bg = if dark {
            [0x24, 0x24, 0x24, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let header_bg = if dark {
            [0x2E, 0x2E, 0x2E, 0xFF]
        } else {
            [0xF3, 0xF3, 0xF3, 0xFF]
        };
        let border_col = if dark {
            [0x3E, 0x3E, 0x3E, 0xFF]
        } else {
            [0xDC, 0xDC, 0xDC, 0xFF]
        };
        let sel_bg = if dark {
            [0x1D, 0x3C, 0x56, 0xFF]
        } else {
            [0xE5, 0xF3, 0xFF, 0xFF]
        };

        blit_fill(buf, w, h, lr, table_bg);
        stroke_rect(buf, w, h, lr, border_col);
        blit_fill(
            buf,
            w,
            h,
            PxRect {
                x: lr.x + 1,
                y: lr.y + 1,
                w: (lr.w - 2).max(0),
                h: 23,
            },
            header_bg,
        );

        let col_pid = lr.x + (lr.w * 32) / 100;
        let col_user = lr.x + (lr.w * 46) / 100;
        let col_cpu = lr.x + (lr.w * 64) / 100;
        let col_mem = lr.x + (lr.w * 76) / 100;
        draw_text_rgba32(buf, w, lr.x + 8, lr.y + 6, "Name", text_col, TextStyle::regular(11.0), col_pid - 4);
        draw_text_rgba32(buf, w, col_pid + 4, lr.y + 6, "PID", text_col, TextStyle::regular(10.0), col_user - 4);
        draw_text_rgba32(buf, w, col_user + 4, lr.y + 6, "User", text_col, TextStyle::regular(10.0), col_cpu - 4);
        draw_text_rgba32(buf, w, col_cpu + 4, lr.y + 6, "CPU", text_col, TextStyle::regular(10.0), col_mem - 4);
        draw_text_rgba32(buf, w, col_mem + 4, lr.y + 6, "Memory / Prio", text_col, TextStyle::regular(10.0), lr.x + lr.w - 4);

        let selected_pid = self.selected_process().map(|p| p.pid);
        let mut ry = lr.y + 24;
        for proc_entry in self.filtered_processes() {
            if ry + 24 > lr.y + lr.h - 2 {
                break;
            }
            if selected_pid == Some(proc_entry.pid) {
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: lr.x + 1,
                        y: ry,
                        w: (lr.w - 2).max(0),
                        h: 24,
                    },
                    sel_bg,
                );
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: lr.x + 2,
                        y: ry + 4,
                        w: 3,
                        h: 16,
                    },
                    accent,
                );
            }
            draw_text_rgba32(buf, w, lr.x + 10, ry + 6, &proc_entry.name, text_col, TextStyle::regular(10.0), col_pid - 4);
            draw_text_rgba32(buf, w, col_pid + 4, ry + 6, &proc_entry.pid.to_string(), text_col, TextStyle::regular(10.0), col_user - 4);
            draw_text_rgba32(buf, w, col_user + 4, ry + 6, &proc_entry.user, text_col, TextStyle::regular(10.0), col_cpu - 4);
            draw_text_rgba32(
                buf,
                w,
                col_cpu + 4,
                ry + 6,
                &format!("{}.{}%", proc_entry.cpu_tenths / 10, proc_entry.cpu_tenths % 10),
                text_col,
                TextStyle::regular(10.0),
                col_mem - 4,
            );
            draw_text_rgba32(
                buf,
                w,
                col_mem + 4,
                ry + 6,
                &format!("{} MB ({})", proc_entry.memory_mb, proc_entry.priority.label()),
                text_col,
                TextStyle::regular(10.0),
                lr.x + lr.w - 4,
            );
            ry += 24;
        }
    }

    fn render_performance_sparklines(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        pr: PxRect,
        dark: bool,
        text_col: [u8; 4],
    ) {
        let sub_text = if dark {
            [0xB8, 0xB8, 0xB8, 0xFF]
        } else {
            [0x55, 0x55, 0x55, 0xFF]
        };
        let graph_bg = if dark {
            [0x1E, 0x1E, 0x1E, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let grid_col = if dark {
            [0x2F, 0x2F, 0x2F, 0xFF]
        } else {
            [0xE6, 0xEE, 0xF5, 0xFF]
        };

        // 1. Left Performance sidebar with live CPU, Memory, Disk, Network, GPU mini-sparklines
        if let Some(sidebar) = self
            .active_page
            .children
            .iter()
            .find(|c| c.control_id == IDC_PERF_SIDEBAR)
        {
            let sr = PxRect {
                x: pr.x + sidebar.rect.x,
                y: pr.y + sidebar.rect.y,
                w: sidebar.rect.w,
                h: sidebar.rect.h,
            };
            let sidebar_bg = if dark {
                [0x24, 0x24, 0x24, 0xFF]
            } else {
                [0xF6, 0xF6, 0xF6, 0xFF]
            };
            blit_fill(buf, w, h, sr, sidebar_bg);

            let mem_pct =
                ((self.perf.mem_in_use_mb * 100) / self.perf.mem_total_mb.max(1)).min(100);
            let card_h = 46;
            for (idx, res) in PerfResource::ALL.iter().enumerate() {
                let cy = sr.y + 4 + (idx as i32) * card_h;
                if cy + card_h - 4 > sr.y + sr.h {
                    break;
                }
                let card = PxRect {
                    x: sr.x + 4,
                    y: cy,
                    w: (sr.w - 8).max(20),
                    h: card_h - 4,
                };
                let is_sel = *res == self.selected_perf_resource;
                let res_accent = res.accent_color(dark);
                let bg = if is_sel {
                    if dark {
                        [0x33, 0x33, 0x33, 0xFF]
                    } else {
                        [0xE5, 0xF3, 0xFF, 0xFF]
                    }
                } else if dark {
                    [0x29, 0x29, 0x29, 0xFF]
                } else {
                    [0xFA, 0xFA, 0xFA, 0xFF]
                };
                blit_fill(buf, w, h, card, bg);
                if is_sel {
                    blit_fill(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: card.x + 1,
                            y: card.y + 6,
                            w: 3,
                            h: card.h - 12,
                        },
                        res_accent,
                    );
                }

                // Mini sparkline box
                let spark = PxRect {
                    x: card.x + 8,
                    y: card.y + 6,
                    w: 44.min(card.w / 3).max(16),
                    h: card.h - 12,
                };
                draw_sparkline_graph(
                    buf,
                    w,
                    h,
                    spark,
                    self.history_for_resource(*res),
                    graph_bg,
                    grid_col,
                    res_accent,
                    false,
                );

                let headline = match res {
                    PerfResource::Cpu => format!(
                        "{}% {}.{:02} GHz",
                        self.perf.cpu_percent,
                        self.perf.speed_ghz_hundredths / 100,
                        self.perf.speed_ghz_hundredths % 100
                    ),
                    PerfResource::Memory => format!(
                        "{:.1}/{:.0} GB ({}%)",
                        self.perf.mem_in_use_mb as f32 / 1024.0,
                        self.perf.mem_total_mb as f32 / 1024.0,
                        mem_pct
                    ),
                    PerfResource::Disk => format!("{}%", self.perf.disk_percent),
                    PerfResource::Network => format!("{}%", self.perf.net_percent),
                    PerfResource::Gpu => format!("{}%", self.perf.gpu_percent),
                };
                let tx = spark.x + spark.w + 6;
                draw_text_rgba32(
                    buf,
                    w,
                    tx,
                    card.y + 6,
                    res.short_label(),
                    text_col,
                    TextStyle::regular(11.0),
                    card.x + card.w - 4,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    tx,
                    card.y + 22,
                    &headline,
                    sub_text,
                    TextStyle::regular(9.5),
                    card.x + card.w - 4,
                );
            }
        }

        // 2. Main utilization sparkline graph inside IDC_PERF_GRAPH
        if let Some(graph) = self
            .active_page
            .children
            .iter()
            .find(|c| c.control_id == IDC_PERF_GRAPH)
        {
            let gr = PxRect {
                x: pr.x + graph.rect.x + 2,
                y: pr.y + graph.rect.y + 2,
                w: (graph.rect.w - 4).max(16),
                h: (graph.rect.h - 4).max(16),
            };
            let res_accent = self.selected_perf_resource.accent_color(dark);
            let samples = self.history_for_resource(self.selected_perf_resource);

            if self.selected_perf_resource == PerfResource::Cpu
                && self.cpu_graph_mode == CpuGraphMode::LogicalProcessors
            {
                let cols = 4;
                let rows = 2;
                let gap = 4;
                let cell_w = ((gr.w - gap * (cols - 1)) / cols).max(8);
                let cell_h = ((gr.h - gap * (rows - 1)) / rows).max(8);
                for r in 0..rows {
                    for c in 0..cols {
                        let core_idx = (r * cols + c) as u8;
                        let cell = PxRect {
                            x: gr.x + c * (cell_w + gap),
                            y: gr.y + r * (cell_h + gap),
                            w: cell_w,
                            h: cell_h,
                        };
                        let core_samples: Vec<u8> = samples
                            .iter()
                            .enumerate()
                            .map(|(i, &v)| {
                                let jitter = ((i as u8).wrapping_add(core_idx * 5) % 9) as i16 - 4;
                                (v as i16 + jitter).clamp(1, 100) as u8
                            })
                            .collect();
                        draw_sparkline_graph(
                            buf,
                            w,
                            h,
                            cell,
                            &core_samples,
                            graph_bg,
                            grid_col,
                            res_accent,
                            true,
                        );
                    }
                }
            } else {
                draw_sparkline_graph(
                    buf, w, h, gr, samples, graph_bg, grid_col, res_accent, true,
                );
                if self.selected_perf_resource == PerfResource::Cpu && self.show_kernel_times {
                    let kernel_samples: Vec<u8> =
                        samples.iter().map(|&v| (v / 3).min(100)).collect();
                    let kernel_col = if dark {
                        [0xFF, 0x8C, 0x00, 0xFF]
                    } else {
                        [0xC4, 0x2B, 0x1C, 0xFF]
                    };
                    draw_sparkline_overlay(buf, w, h, gr, &kernel_samples, kernel_col);
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_modal_overlay(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        modal: &RecompDialogTree,
        dark: bool,
        card_bg: [u8; 4],
        card_border: [u8; 4],
    ) {
        // Subtle scrim
        blit_blend(
            buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: w as i32,
                h: h as i32,
            },
            [0x00, 0x00, 0x00, 0x55],
        );
        let (mx, my) = self.modal_screen_origin(modal);
        let mw = modal.client_size.w.max(120) as u32;
        let mh = modal.client_size.h.max(80) as u32;
        let modal_buf = modal.render_rgba32(mw, mh, card_bg);
        let mpw = mw as usize;
        let mph = mh as usize;
        for py in 0..mph {
            let dy = my + py as i32;
            if dy < 0 || dy >= h as i32 {
                continue;
            }
            for px in 0..mpw {
                let dx = mx + px as i32;
                if dx < 0 || dx >= w as i32 {
                    continue;
                }
                let src = (py * mpw + px) * 4;
                let dst = (dy as usize * w + dx as usize) * 4;
                buf[dst..dst + 4].copy_from_slice(&modal_buf[src..src + 4]);
            }
        }
        stroke_rect(
            buf,
            w,
            h,
            PxRect {
                x: mx,
                y: my,
                w: mw as i32,
                h: mh as i32,
            },
            if dark {
                [0x55, 0x55, 0x55, 0xFF]
            } else {
                card_border
            },
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn render_context_menu_popup(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        menu: &Win11ContextMenuState,
        dark: bool,
        accent: [u8; 4],
        text_col: [u8; 4],
    ) {
        let mr = self.context_menu_rect(menu);
        // Drop shadow
        blit_blend(
            buf,
            w,
            h,
            PxRect {
                x: mr.x + 3,
                y: mr.y + 3,
                w: mr.w,
                h: mr.h,
            },
            [0x00, 0x00, 0x00, 0x48],
        );
        let menu_bg = if dark {
            [0x2C, 0x2C, 0x2C, 0xFF]
        } else {
            [0xF9, 0xF9, 0xF9, 0xFF]
        };
        let menu_border = if dark {
            [0x46, 0x46, 0x46, 0xFF]
        } else {
            [0xD2, 0xD2, 0xD2, 0xFF]
        };
        let hover_bg = if dark {
            [0x3A, 0x3A, 0x3A, 0xFF]
        } else {
            [0xEA, 0xEA, 0xEA, 0xFF]
        };
        let disabled_col = if dark {
            [0x77, 0x77, 0x77, 0xFF]
        } else {
            [0x9A, 0x9A, 0x9A, 0xFF]
        };
        let sep_col = if dark {
            [0x40, 0x40, 0x40, 0xFF]
        } else {
            [0xE0, 0xE0, 0xE0, 0xFF]
        };

        blit_fill(buf, w, h, mr, menu_bg);
        stroke_rect(buf, w, h, mr, menu_border);

        let mut cy = mr.y + 4;
        for (idx, item) in menu.items.iter().enumerate() {
            if item.is_separator {
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: mr.x + 8,
                        y: cy + 4,
                        w: (mr.w - 16).max(0),
                        h: 1,
                    },
                    sep_col,
                );
                cy += 9;
                continue;
            }
            if menu.hovered_index == Some(idx) && item.enabled {
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: mr.x + 4,
                        y: cy + 1,
                        w: (mr.w - 8).max(0),
                        h: 24,
                    },
                    hover_bg,
                );
            }
            if item.checked {
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: mr.x + 10,
                        y: cy + 9,
                        w: 6,
                        h: 6,
                    },
                    accent,
                );
            }
            let fg = if item.enabled { text_col } else { disabled_col };
            draw_text_rgba32(
                buf,
                w,
                mr.x + 24,
                cy + 7,
                &item.label,
                fg,
                TextStyle::regular(11.0),
                mr.x + mr.w - 8,
            );
            cy += 26;
        }
    }
}

fn point_in_rect(x: i32, y: i32, r: PxRect) -> bool {
    x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h
}

fn heatmap_tint(intensity: u32, dark: bool) -> Option<[u8; 4]> {
    if intensity < 5 {
        return None;
    }
    if dark {
        if intensity > 40 {
            Some([0x5A, 0x42, 0x16, 0xFF])
        } else if intensity > 18 {
            Some([0x46, 0x36, 0x18, 0xFF])
        } else {
            Some([0x33, 0x2C, 0x1D, 0xFF])
        }
    } else if intensity > 40 {
        Some([0xFF, 0xDC, 0x91, 0xFF])
    } else if intensity > 18 {
        Some([0xFF, 0xEA, 0xB8, 0xFF])
    } else {
        Some([0xFF, 0xF5, 0xDA, 0xFF])
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_sparkline_graph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    samples: &[u8],
    bg: [u8; 4],
    grid: [u8; 4],
    accent: [u8; 4],
    draw_grid: bool,
) {
    blit_fill(buf, w, h, r, bg);
    if draw_grid && r.w >= 24 && r.h >= 24 {
        for gx in 1..4 {
            let x = r.x + (r.w * gx) / 4;
            blit_fill(
                buf,
                w,
                h,
                PxRect {
                    x,
                    y: r.y + 1,
                    w: 1,
                    h: (r.h - 2).max(0),
                },
                grid,
            );
        }
        for gy in 1..4 {
            let y = r.y + (r.h * gy) / 4;
            blit_fill(
                buf,
                w,
                h,
                PxRect {
                    x: r.x + 1,
                    y,
                    w: (r.w - 2).max(0),
                    h: 1,
                },
                grid,
            );
        }
    }

    if !samples.is_empty() && r.w > 2 && r.h > 2 {
        let fill_col = [accent[0], accent[1], accent[2], 0x38];
        let n = samples.len().max(2);
        let mut prev_pt: Option<(i32, i32)> = None;
        for (idx, &val) in samples.iter().enumerate() {
            let clamped = val.min(100) as i32;
            let sx = r.x + 1 + (idx as i32 * (r.w - 2)) / ((n - 1).max(1) as i32);
            let sy = r.y + r.h - 2 - (clamped * (r.h - 3)) / 100;
            let col_w = ((r.w - 2) / n as i32).max(1);
            let fill_h = (r.y + r.h - 1 - sy).max(1);
            blit_blend(
                buf,
                w,
                h,
                PxRect {
                    x: sx,
                    y: sy,
                    w: col_w,
                    h: fill_h,
                },
                fill_col,
            );
            if let Some((px, py)) = prev_pt {
                draw_line_rgba32(buf, w, h, px, py, sx, sy, accent);
            } else {
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: sx,
                        y: sy,
                        w: 2,
                        h: 2,
                    },
                    accent,
                );
            }
            prev_pt = Some((sx, sy));
        }
    }

    stroke_rect(buf, w, h, r, accent);
}

fn draw_sparkline_overlay(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    samples: &[u8],
    col: [u8; 4],
) {
    if samples.len() < 2 || r.w <= 2 || r.h <= 2 {
        return;
    }
    let n = samples.len();
    let mut prev_pt: Option<(i32, i32)> = None;
    for (idx, &val) in samples.iter().enumerate() {
        let clamped = val.min(100) as i32;
        let sx = r.x + 1 + (idx as i32 * (r.w - 2)) / ((n - 1).max(1) as i32);
        let sy = r.y + r.h - 2 - (clamped * (r.h - 3)) / 100;
        if let Some((px, py)) = prev_pt {
            draw_line_rgba32(buf, w, h, px, py, sx, sy, col);
        }
        prev_pt = Some((sx, sy));
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_line_rgba32(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    col: [u8; 4],
) {
    let dx = (x1 - x0).abs();
    let dy = (y1 - y0).abs();
    let steps = dx.max(dy).max(1);
    for s in 0..=steps {
        let x = x0 + ((x1 - x0) * s) / steps;
        let y = y0 + ((y1 - y0) * s) / steps;
        blit_fill(
            buf,
            w,
            h,
            PxRect {
                x,
                y,
                w: 1,
                h: 2,
            },
            col,
        );
    }
}

fn blit_blend(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let alpha = col[3] as u32;
    if alpha == 0 {
        return;
    }
    if alpha == 255 {
        blit_fill(buf, w, h, r, col);
        return;
    }
    let inv = 255 - alpha;
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i] = ((col[0] as u32 * alpha + buf[i] as u32 * inv) / 255) as u8;
            buf[i + 1] = ((col[1] as u32 * alpha + buf[i + 1] as u32 * inv) / 255) as u8;
            buf[i + 2] = ((col[2] as u32 * alpha + buf[i + 2] as u32 * inv) / 255) as u8;
            buf[i + 3] = 0xFF;
        }
    }
}

fn draw_sort_chevron(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, desc: bool, col: [u8; 4]) {
    for row in 0..4 {
        let span = if desc { 3 - row } else { row };
        blit_fill(
            buf,
            w,
            h,
            PxRect {
                x: cx - span,
                y: cy - 2 + row,
                w: span * 2 + 1,
                h: 1,
            },
            col,
        );
    }
}

fn blit_fill(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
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

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    blit_fill(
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
    blit_fill(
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
    blit_fill(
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
    blit_fill(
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

#[cfg(test)]
mod tests {
    use super::*;

    fn count_menu_items(items: &[RecompMenuItem]) -> usize {
        items
            .iter()
            .map(|it| 1 + count_menu_items(it.children))
            .sum()
    }

    #[test]
    fn all_13_dialogs_and_132_controls_verified() {
        assert_eq!(DIALOGS.len(), 13);
        let expected: &[(u32, usize, i16, i16)] = &[
            (IDD_MAINWND, 5, 520, 340),
            (IDD_PROCPAGE, 7, 408, 296),
            (IDD_PERFPAGE, 32, 408, 296),
            (IDD_APPHISTORYPAGE, 4, 408, 296),
            (IDD_STARTUPPAGE, 7, 408, 296),
            (IDD_USERSPAGE, 4, 408, 296),
            (IDD_DETAILSPAGE, 8, 408, 296),
            (IDD_SERVICESPAGE, 6, 408, 296),
            (IDD_SETTINGSPAGE, 20, 408, 296),
            (IDD_RUN_NEW_TASK, 7, 248, 106),
            (IDD_AFFINITY, 12, 224, 126),
            (IDD_EFFICIENCY_CONFIRM, 5, 240, 102),
            (IDD_SELECT_COLUMNS, 15, 236, 146),
        ];
        let expected_total: usize = expected.iter().map(|e| e.1).sum();
        let actual_total: usize = DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(actual_total, expected_total);
        assert_eq!(actual_total, 132);

        for &(res_id, ctrl_count, cx, cy) in expected {
            let dlg = dialog_by_id(res_id).expect("missing dialog");
            assert_eq!(dlg.controls.len(), ctrl_count, "dialog {res_id} control count");
            assert_eq!((dlg.cx, dlg.cy), (cx, cy), "dialog {res_id} DLU size");
            assert_eq!(dlg.font_name, "Segoe UI");
            assert_eq!(dlg.font_size, 9);
        }
    }

    #[test]
    fn all_7_menus_12_accels_and_48_strings_present() {
        assert_eq!(MENUS.len(), 7);
        let expected_menus = [
            IDR_PROC_CONTEXT,
            IDR_DETAILS_CONTEXT,
            IDR_PERF_CONTEXT,
            IDR_STARTUP_CONTEXT,
            IDR_SERVICES_CONTEXT,
            IDR_TRAY_MENU,
            IDR_VIEW_SPEED_MENU,
        ];
        for id in expected_menus {
            let m = menu_by_id(id).expect("missing menu");
            assert!(count_menu_items(m.items) > 0, "menu {id} empty");
        }
        assert_eq!(ACCEL_MAIN.len(), 12);
        assert_eq!(STRINGS.len(), 48);
        assert_eq!(load_string(IDS_APP_TITLE), Some("Task Manager"));
        assert_eq!(load_string(IDS_NAV_PROCESSES), Some("Processes"));
        assert_eq!(load_string(IDS_NAV_PERFORMANCE), Some("Performance"));
        assert_eq!(load_string(IDS_NAV_SETTINGS), Some("Settings"));
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_nav_pages() {
        let mut mgr = Win11TaskMgrRecomp::new();
        assert_eq!(mgr.main_dialog.dialog_res_id, IDD_MAINWND);
        let main_ids: Vec<u32> = mgr
            .main_dialog
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            main_ids,
            vec![
                IDC_NAV_TOGGLE,
                IDC_SEARCH_BOX,
                IDC_NAV_LIST,
                IDC_NAV_SETTINGS,
                IDC_PAGE_HOST
            ]
        );
        for (i, child) in mgr.main_dialog.children.iter().enumerate() {
            assert_eq!(child.hwnd, Win11TaskMgrRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        // Initial page is Processes
        assert_eq!(mgr.active_page.dialog_res_id, IDD_PROCPAGE);
        let proc_ids: Vec<u32> = mgr
            .active_page
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            proc_ids,
            vec![
                IDC_PROC_TITLE,
                IDC_PROC_RUN_NEW,
                IDC_PROC_END_TASK,
                IDC_PROC_EFFICIENCY,
                IDC_PROC_COLLAPSE,
                IDC_PROC_LIST,
                IDC_PROC_SUMMARY
            ]
        );
        for (i, child) in mgr.active_page.children.iter().enumerate() {
            assert_eq!(
                child.hwnd,
                Win11NavPage::Processes.base_hwnd() + 1 + i as u32
            );
        }

        // Switch via WM_NOTIFY to Performance (32 controls in exact order)
        assert!(mgr.wm_notify(
            IDC_NAV_LIST,
            LBN_SELCHANGE,
            Win11NavPage::Performance.index()
        ));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_PERFPAGE);
        assert_eq!(mgr.active_context_menu_id, IDR_PERF_CONTEXT);
        assert_eq!(mgr.active_page.children.len(), 32);
        assert_eq!(mgr.active_page.children[0].control_id, IDC_PERF_TITLE);
        assert_eq!(mgr.active_page.children[5].control_id, IDC_PERF_GRAPH);
        assert_eq!(
            mgr.active_page.get_dlg_item_text(IDC_PERF_UTIL_VAL),
            Some("14%")
        );

        // Switch to Settings via accelerator Ctrl+,
        assert_eq!(
            mgr.translate_accelerator(FVIRTKEY | FCONTROL, 0x00BC),
            Some(IDM_OPEN_SETTINGS)
        );
        assert_eq!(mgr.nav_page, Win11NavPage::Settings);
        assert_eq!(mgr.active_page.dialog_res_id, IDD_SETTINGSPAGE);
        assert_eq!(mgr.active_page.children.len(), 20);
        for (i, child) in mgr.active_page.children.iter().enumerate() {
            assert_eq!(
                child.hwnd,
                Win11NavPage::Settings.base_hwnd() + 1 + i as u32
            );
        }
    }

    #[test]
    fn live_command_dispatch_efficiency_mode_search_and_render() {
        let mut mgr = Win11TaskMgrRecomp::new();

        // WM_SIZE updates main client size and page host rect
        let lparam = ((640u32) << 16) | 960u32;
        assert!(mgr.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(mgr.main_dialog.client_size.w, 960);
        assert_eq!(mgr.main_dialog.client_size.h, 640);
        assert!(mgr.page_host_rect.w > 700);

        // Search filter narrows processes by name/PID
        mgr.set_search_query("Edge");
        assert_eq!(mgr.filtered_processes().len(), 1);
        assert_eq!(mgr.filtered_processes()[0].name, "Microsoft Edge");
        assert_eq!(
            mgr.translate_accelerator(FVIRTKEY, 0x001B),
            Some(IDM_CLEAR_SEARCH)
        );
        assert_eq!(mgr.filtered_processes().len(), mgr.processes.len());

        // Efficiency mode opens confirmation modal when confirm_efficiency_mode is true
        assert!(!mgr.processes[0].efficiency_mode);
        assert!(mgr.wm_command(IDM_EFFICIENCY_MODE));
        assert_eq!(
            mgr.active_modal.as_ref().map(|m| m.dialog_res_id),
            Some(IDD_EFFICIENCY_CONFIRM)
        );
        assert!(mgr.wm_command(IDOK as u16));
        assert!(mgr.active_modal.is_none());
        assert!(mgr.processes[0].efficiency_mode);
        assert_eq!(mgr.processes[0].priority, ProcessPriority::Low);

        // End task removes selected process
        let before = mgr.processes.len();
        assert!(mgr.wm_command(IDM_END_TASK));
        assert_eq!(mgr.processes.len(), before - 1);

        // Startup app disable & Services start/stop
        assert!(mgr.navigate_to(Win11NavPage::StartupApps));
        assert!(mgr.startup_apps[0].enabled);
        assert!(mgr.wm_command(IDM_STARTUP_DISABLE));
        assert!(!mgr.startup_apps[0].enabled);

        assert!(mgr.navigate_to(Win11NavPage::Services));
        assert!(mgr.services[0].running);
        assert!(mgr.wm_command(IDM_SVC_STOP));
        assert!(!mgr.services[0].running);
        assert!(mgr.wm_command(IDM_SVC_START));
        assert!(mgr.services[0].running);

        // Theme toggle, timer tick, and Mica RGBA32 rendering
        assert!(mgr.navigate_to(Win11NavPage::Performance));
        assert!(mgr.dispatch_message(WM_TIMER, 1, 0));
        assert_eq!(mgr.refresh_count, 1);

        assert!(mgr.wm_command(IDM_THEME_DARK));
        assert!(mgr.is_dark_theme());
        let rgba = mgr.render_rgba32(960, 640);
        assert_eq!(rgba.len(), 960 * 640 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px == [0x60, 0xCD, 0xFF, 0xFF]));

        // Exit command marks closed
        assert!(!mgr.closed);
        assert!(mgr.wm_command(IDM_EXIT));
        assert!(mgr.closed);
        assert!(mgr.events.contains(&Win11TaskMgrEvent::ExitRequested));
    }

    fn make_proc(pid: u32, parent_pid: u32, name: &str, cpu_tenths: u16, memory_mb: u32, disk: u16) -> Win11ProcessEntry {
        Win11ProcessEntry {
            pid,
            parent_pid,
            name: name.to_string(),
            publisher: "Test Publisher".to_string(),
            user: "vida".to_string(),
            group: ProcessGroup::Apps,
            cpu_tenths,
            memory_mb,
            disk_mb_s_tenths: disk,
            net_mbps_tenths: 4,
            gpu_percent: 2,
            efficiency_mode: false,
            priority: ProcessPriority::Normal,
            affinity_mask: 0xFF,
        }
    }

    #[test]
    fn live_process_list_sync_preserves_selected_pid_and_updates_telemetry() {
        let mut mgr = Win11TaskMgrRecomp::new();
        assert!(mgr.select_process_by_pid(5184));
        assert_eq!(mgr.selected_process().map(|p| p.pid), Some(5184));

        let cpu_hist_before = mgr.cpu_history.len();
        let mem_hist_before = mgr.mem_history.len();
        let disk_hist_before = mgr.disk_history.len();

        // Sync a new live process snapshot where PID 5184 moved to a different position
        mgr.sync_live_processes(vec![
            make_proc(9001, 1024, "AlphaApp", 120, 400, 14),
            make_proc(5184, 1024, "Windows Terminal", 35, 120, 6),
            make_proc(9002, 1024, "ZetaWorker", 80, 900, 20),
        ]);

        // Selection tracks PID 5184 even after sync and sort
        assert_eq!(mgr.selected_process().map(|p| p.pid), Some(5184));
        assert_eq!(mgr.perf.processes, 3);
        assert_eq!(mgr.perf.cpu_percent, 24);
        assert_eq!(mgr.perf.disk_percent, 20);
        assert_eq!(mgr.perf.mem_in_use_mb, 5740 + 400 + 120 + 900);
        assert_eq!(mgr.cpu_history.len(), cpu_hist_before + 1);
        assert_eq!(mgr.mem_history.len(), mem_hist_before + 1);
        assert_eq!(mgr.disk_history.len(), disk_hist_before + 1);

        // Sort by Memory (defaults descending) while preserving selected PID 5184
        mgr.sort_processes_by(ProcessSortColumn::Memory);
        assert_eq!(mgr.processes[0].pid, 9002);
        assert_eq!(mgr.selected_process().map(|p| p.pid), Some(5184));

        // Upsert updates existing PID in place and inserts new PIDs
        mgr.upsert_process(make_proc(5184, 1024, "Windows Terminal", 50, 1200, 8));
        assert_eq!(mgr.processes.len(), 3);
        assert_eq!(mgr.processes[0].pid, 5184);

        // Removing a non-selected PID keeps selection on 5184
        assert!(mgr.remove_process_by_pid(9001));
        assert_eq!(mgr.processes.len(), 2);
        assert_eq!(mgr.selected_process().map(|p| p.pid), Some(5184));
    }

    #[test]
    fn end_task_and_recursive_process_tree_action() {
        let mut mgr = Win11TaskMgrRecomp::new();
        mgr.sync_live_processes(vec![
            make_proc(100, 4, "ParentHost", 50, 300, 4),
            make_proc(200, 100, "ChildWorker", 40, 200, 2),
            make_proc(300, 200, "GrandchildHelper", 30, 100, 2),
            make_proc(400, 4, "IndependentApp", 20, 250, 0),
        ]);

        let mem_before = mgr.perf.mem_in_use_mb;
        assert!(mgr.select_process_by_pid(400));
        // Delete key ends selected task and lowers memory in use
        assert!(mgr.dispatch_message(WM_KEYDOWN, VK_DELETE, 0));
        assert!(mgr.processes.iter().all(|p| p.pid != 400));
        assert!(mgr.perf.mem_in_use_mb < mem_before);
        assert!(mgr.events.contains(&Win11TaskMgrEvent::EndTask(400)));

        // End process tree recursively terminates ParentHost + ChildWorker + GrandchildHelper
        assert!(mgr.select_process_by_pid(100));
        assert!(mgr.wm_command(IDM_END_PROCESS_TREE));
        assert!(mgr.processes.is_empty());
        assert_eq!(mgr.selected_process_index, None);
        assert!(mgr.events.contains(&Win11TaskMgrEvent::EndProcessTree(100)));

        // Run new task modal spawns a live process when confirmed
        assert!(mgr.wm_command(IDM_RUN_NEW_TASK));
        assert_eq!(
            mgr.active_modal.as_ref().map(|m| m.dialog_res_id),
            Some(IDD_RUN_NEW_TASK)
        );
        for ch in "notepad.exe".chars() {
            assert!(mgr.dispatch_message(WM_CHAR, ch as u32, 0));
        }
        assert!(mgr.wm_command(IDOK as u16));
        assert!(mgr.active_modal.is_none());
        assert_eq!(mgr.processes.len(), 1);
        assert_eq!(mgr.processes[0].name, "notepad.exe");
    }

    #[test]
    fn cpu_mem_disk_sparklines_and_performance_sidebar_interaction() {
        let mut mgr = Win11TaskMgrRecomp::new();
        mgr.size_layout(960, 640);
        assert!(mgr.navigate_to(Win11NavPage::Performance));

        // 70 timer ticks verify 60-sample ring buffer cap across CPU, Memory, Disk, Network, GPU
        for _ in 0..70 {
            mgr.on_timer_tick();
        }
        assert_eq!(mgr.cpu_history.len(), 60);
        assert_eq!(mgr.mem_history.len(), 60);
        assert_eq!(mgr.disk_history.len(), 60);
        assert_eq!(mgr.net_history.len(), 60);
        assert_eq!(mgr.gpu_history.len(), 60);

        // Select Memory resource via WM_NOTIFY and check accent color in RGBA32 frame
        assert!(mgr.wm_notify(
            IDC_PERF_SIDEBAR,
            LBN_SELCHANGE,
            PerfResource::Memory.index()
        ));
        assert_eq!(mgr.selected_perf_resource, PerfResource::Memory);
        let mem_frame = mgr.render_rgba32(960, 640);
        assert!(mem_frame
            .chunks_exact(4)
            .any(|px| px == PerfResource::Memory.accent_color(false)));

        // Click Disk card in sidebar directly via WM_LBUTTONDOWN
        let sr = mgr
            .page_control_screen_rect(IDC_PERF_SIDEBAR)
            .expect("sidebar rect");
        let disk_x = sr.x + 20;
        let disk_y = sr.y + 4 + (PerfResource::Disk.index() as i32) * 46 + 12;
        let lparam = (((disk_y as u16) as u32) << 16) | ((disk_x as u16) as u32);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lparam));
        assert_eq!(mgr.selected_perf_resource, PerfResource::Disk);
        assert_eq!(
            mgr.active_page.get_dlg_item_text(IDC_PERF_UTIL_VAL),
            Some(format!("{}%", mgr.perf.disk_percent).as_str())
        );

        let disk_frame = mgr.render_rgba32(960, 640);
        assert!(disk_frame
            .chunks_exact(4)
            .any(|px| px == PerfResource::Disk.accent_color(false)));

        // Logical processors + kernel times mode renders cleanly and Copy populates summary
        assert!(mgr.wm_notify(
            IDC_PERF_SIDEBAR,
            LBN_SELCHANGE,
            PerfResource::Cpu.index()
        ));
        assert!(mgr.wm_command(IDM_KERNEL_TIMES));
        assert!(mgr.wm_command(IDM_GRAPH_LOGICAL));
        let logical_frame = mgr.render_rgba32(960, 640);
        assert_eq!(logical_frame.len(), 960 * 640 * 4);
        assert!(mgr.wm_command(IDM_COPY_PERF));
        assert!(mgr
            .last_copied_perf
            .as_deref()
            .unwrap_or_default()
            .contains("CPU:"));
    }

    #[test]
    fn per_row_vs_background_context_menu_and_click_activation() {
        let mut mgr = Win11TaskMgrRecomp::new();
        mgr.size_layout(960, 640);

        let lr = mgr
            .page_control_screen_rect(IDC_PROC_LIST)
            .expect("process list rect");

        // 1. Right-click on row 1 (Windows Terminal, PID 5184) -> per-row context menu
        let row1_x = lr.x + 40;
        let row1_y = lr.y + 24 + 24 + 10;
        let row1_lp = (((row1_y as u16) as u32) << 16) | ((row1_x as u16) as u32);
        assert!(mgr.dispatch_message(WM_RBUTTONDOWN, 0, row1_lp));
        let row_menu = mgr.context_menu.clone().expect("row context menu open");
        assert_eq!(row_menu.menu_res_id, IDR_PROC_CONTEXT);
        assert_eq!(
            row_menu.target,
            ContextMenuTarget::ProcessRow {
                pid: 5184,
                row_index: 1
            }
        );
        assert!(row_menu.items.iter().any(|i| i.cmd_id == IDM_END_TASK));

        // Render with popup open to verify RGBA32 path
        let popup_frame = mgr.render_rgba32(960, 640);
        assert_eq!(popup_frame.len(), 960 * 640 * 4);

        // Activate "End task" from the per-row context menu
        let end_idx = row_menu
            .items
            .iter()
            .position(|i| i.cmd_id == IDM_END_TASK)
            .expect("End task item present");
        assert!(mgr.activate_context_menu_item(end_idx));
        assert!(mgr.context_menu.is_none());
        assert!(mgr.processes.iter().all(|p| p.pid != 5184));

        // 2. Right-click empty background below the process rows -> background context menu
        let bg_x = lr.x + 40;
        let bg_y = lr.y + lr.h - 20;
        let bg_lp = (((bg_y as u16) as u32) << 16) | ((bg_x as u16) as u32);
        assert!(mgr.dispatch_message(WM_RBUTTONDOWN, 0, bg_lp));
        let bg_menu = mgr.context_menu.clone().expect("background context menu open");
        assert_eq!(bg_menu.menu_res_id, IDR_VIEW_SPEED_MENU);
        assert_eq!(bg_menu.target, ContextMenuTarget::Background);
        assert!(!bg_menu.items.iter().any(|i| i.cmd_id == IDM_END_TASK));
        assert!(bg_menu.items.iter().any(|i| i.cmd_id == IDM_SPEED_HIGH));

        // Activate "Update speed: High" from the background context menu
        let high_idx = bg_menu
            .items
            .iter()
            .position(|i| i.cmd_id == IDM_SPEED_HIGH)
            .expect("High speed item present");
        assert!(mgr.activate_context_menu_item(high_idx));
        assert_eq!(mgr.update_speed, Win11UpdateSpeed::High);

        // 3. Right-click inside Performance graph -> PerfGraph context menu, dismissed by Escape
        assert!(mgr.navigate_to(Win11NavPage::Performance));
        let gr = mgr
            .page_control_screen_rect(IDC_PERF_GRAPH)
            .expect("perf graph rect");
        let gx = gr.x + 20;
        let gy = gr.y + 20;
        let glp = (((gy as u16) as u32) << 16) | ((gx as u16) as u32);
        assert!(mgr.dispatch_message(WM_CONTEXTMENU, 0, glp));
        assert_eq!(
            mgr.context_menu.as_ref().map(|m| m.target),
            Some(ContextMenuTarget::PerfGraph)
        );
        assert!(mgr.dispatch_message(WM_KEYDOWN, VK_ESCAPE, 0));
        assert!(mgr.context_menu.is_none());
    }

    #[test]
    fn affinity_modal_updates_mask_and_keyboard_navigation_works() {
        let mut mgr = Win11TaskMgrRecomp::new();
        mgr.size_layout(960, 640);
        assert!(mgr.select_process_by_pid(4120));
        assert!(mgr.wm_command(IDM_SET_AFFINITY));
        assert_eq!(
            mgr.active_modal.as_ref().map(|m| m.dialog_res_id),
            Some(IDD_AFFINITY)
        );
        // Toggle CPU 0 off and confirm
        assert!(mgr.handle_modal_control_click(IDC_AFF_CPU0));
        assert!(mgr.wm_command(IDOK as u16));
        assert!(mgr.active_modal.is_none());
        assert_eq!(mgr.selected_process().map(|p| p.affinity_mask), Some(0xFE));

        // Arrow down steps selection to the next process
        let first_idx = mgr.selected_process_index.unwrap();
        assert!(mgr.dispatch_message(WM_KEYDOWN, VK_DOWN, 0));
        assert_eq!(mgr.selected_process_index, Some(first_idx + 1));
    }

    #[test]
    fn win11_status_sort_column_resize_keydown_search_and_responsive_reflow() {
        let mut mgr = Win11TaskMgrRecomp::new();
        mgr.size_layout(960, 620);

        // 1. Clickable Status column sorting + column resizing
        let lr = mgr.page_control_screen_rect(IDC_PROC_LIST).unwrap();
        let cols = mgr.process_column_rects(lr);
        let status_r = cols[1].1;
        let lp_status =
            (((status_r.y + 8) as u32) << 16) | ((status_r.x + status_r.w / 2) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_status));
        assert_eq!(mgr.sort_column, ProcessSortColumn::Status);
        assert_eq!(mgr.resize_column(1, 20), 20);
        let resized_cols = mgr.process_column_rects(lr);
        assert!(resized_cols[1].1.w > status_r.w);
        for pair in resized_cols.windows(2) {
            assert_eq!(pair[0].1.x + pair[0].1.w, pair[1].1.x);
        }

        // 2. Search bar live filtering via WM_KEYDOWN (matching RecompApp host dispatch)
        let sb = mgr
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_SEARCH_BOX)
            .unwrap()
            .rect;
        let lp_sb = (((sb.y + 8) as u32) << 16) | ((sb.x + 12) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_sb));
        assert!(mgr.search_focused);
        for vk in ['E' as u32, 'D' as u32, 'G' as u32, 'E' as u32] {
            assert!(mgr.dispatch_message(WM_KEYDOWN, vk, 0));
        }
        assert_eq!(mgr.search_query, "edge");
        assert!(mgr
            .filtered_processes()
            .iter()
            .all(|p| p.name.to_ascii_lowercase().contains("edge")));
        // Backspace trims query
        assert!(mgr.dispatch_message(WM_KEYDOWN, VK_BACK, 0));
        assert_eq!(mgr.search_query, "edg");

        // 3. Responsive resize reflows active page controls with zero clipping
        for &(w, h) in &[(400, 300), (640, 420), (1100, 720)] {
            mgr.size_layout(w, h);
            let proc_lr = mgr.page_control_screen_rect(IDC_PROC_LIST).unwrap();
            assert!(proc_lr.x + proc_lr.w <= w);
            assert!(proc_lr.y + proc_lr.h <= h);
            let px = mgr.render_rgba32(w as u32, h as u32);
            assert_eq!(px.len(), (w as usize) * (h as usize) * 4);
        }
    }
}
