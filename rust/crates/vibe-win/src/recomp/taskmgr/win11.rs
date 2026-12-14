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
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;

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

    pub fn navigate_to(&mut self, page: Win11NavPage) -> bool {
        self.nav_page = page;
        self.active_context_menu_id = page.context_menu_id();
        let spec = dialog_by_id(page.dialog_id()).expect("valid page dialog");
        self.active_page =
            RecompDialogTree::from_spec(spec, page.base_hwnd(), DialogBaseUnits::SEGOE_UI_9);
        self.sync_active_page_state();
        true
    }

    pub fn open_modal(&mut self, dialog_res_id: u32) -> bool {
        let Some(spec) = dialog_by_id(dialog_res_id) else {
            return false;
        };
        self.active_modal = Some(RecompDialogTree::from_spec(
            spec,
            Self::MODAL_BASE_HWND,
            DialogBaseUnits::SEGOE_UI_9,
        ));
        true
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
            }
            Win11NavPage::Performance => {
                self.active_page.set_dlg_item_text(
                    IDC_PERF_DEVICE_TITLE,
                    self.selected_perf_resource.title(),
                );
                self.active_page.set_dlg_item_text(
                    IDC_PERF_UTIL_VAL,
                    format!("{}%", self.perf.cpu_percent),
                );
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

    pub fn size_layout(&mut self, width: i32, height: i32) {
        let w = width.max(360);
        let h = height.max(260);
        self.main_dialog.client_size = PxRect { x: 0, y: 0, w, h };

        let nav_w = if self.nav_pane_expanded { 176 } else { 48 };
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
                    let sb_w = (w - nav_w - 140).clamp(180, 460);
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
        self.active_page.client_size = PxRect {
            x: 0,
            y: 0,
            w: self.page_host_rect.w,
            h: self.page_host_rect.h,
        };
    }

    pub fn on_timer_tick(&mut self) {
        if self.update_speed == Win11UpdateSpeed::Paused {
            return;
        }
        self.perf.uptime_seconds += 1;
        let delta = ((self.refresh_count % 5) as i16) - 2;
        let next_cpu = (self.perf.cpu_percent as i16 + delta).clamp(2, 98) as u8;
        self.perf.cpu_percent = next_cpu;
        self.cpu_history.push(next_cpu);
        if self.cpu_history.len() > 60 {
            self.cpu_history.remove(0);
        }
        let mem_pct = ((self.perf.mem_in_use_mb * 100) / self.perf.mem_total_mb.max(1)) as u8;
        self.mem_history.push(mem_pct);
        if self.mem_history.len() > 60 {
            self.mem_history.remove(0);
        }
        self.refresh_count += 1;
        self.sync_active_page_state();
    }

    fn end_selected_process(&mut self, include_tree: bool) -> bool {
        let Some(idx) = self.selected_process_index else {
            return false;
        };
        if idx >= self.processes.len() {
            return false;
        }
        let pid = self.processes[idx].pid;
        if include_tree {
            self.processes
                .retain(|p| p.pid != pid && p.parent_pid != pid);
            self.events.push(Win11TaskMgrEvent::EndProcessTree(pid));
        } else {
            self.processes.remove(idx);
            self.events.push(Win11TaskMgrEvent::EndTask(pid));
        }
        self.selected_process_index = if self.processes.is_empty() {
            None
        } else {
            Some(idx.min(self.processes.len() - 1))
        };
        self.perf.processes = self.processes.len() as u32;
        self.sync_active_page_state();
        true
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

    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        // Modal confirmation dialog OK/Cancel dispatch
        if let Some(modal) = &self.active_modal {
            let modal_id = modal.dialog_res_id;
            if cmd_id == IDOK as u16 {
                if modal_id == IDD_EFFICIENCY_CONFIRM {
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
                self.active_modal = None;
                return true;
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
                self.perf.processes = self.processes.len() as u32;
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

        // Top search bar
        if let Some(sb) = self
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_SEARCH_BOX)
        {
            blit_fill(&mut frame, w, h, sb.rect, card_bg);
            stroke_rect(&mut frame, w, h, sb.rect, card_border);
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
        let nav_w = if self.nav_pane_expanded { 176 } else { 48 };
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
            }
            if self.nav_pane_expanded {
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

            // Draw live Performance utilization sparkline inside IDC_PERF_GRAPH
            if self.nav_page == Win11NavPage::Performance {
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
                    let samples = &self.cpu_history;
                    let n = samples.len().max(2);
                    for (idx, &val) in samples.iter().enumerate() {
                        let sx = gr.x + (idx as i32 * gr.w) / (n as i32);
                        let bar_h = ((val as i32) * gr.h) / 100;
                        let sy = gr.y + gr.h - bar_h;
                        blit_fill(
                            &mut frame,
                            w,
                            h,
                            PxRect {
                                x: sx,
                                y: sy,
                                w: (gr.w / n as i32).max(2),
                                h: bar_h.max(1),
                            },
                            accent,
                        );
                    }
                }
            }
        }

        frame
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
}
