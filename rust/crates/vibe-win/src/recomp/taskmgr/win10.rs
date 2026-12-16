//! Reassembled Windows 10 Task Manager (`Taskmgr.exe`, 7-tab Heatmap edition).
//!
//! Embeds authentic Windows 10 `RT_DIALOG` templates (`Segoe UI`, 9 pt), `RT_MENU`
//! trees, `RT_ACCELERATOR` entries, and `RT_STRING` table entries along with a live
//! Win32 message-driven state machine (`Win10TaskMgrRecomp`) featuring the 7-tab UI
//! (`Processes`, `Performance`, `App history`, `Startup`, `Users`, `Details`, `Services`),
//! Fewer/More details mode switching, 4-tier yellow/orange utilization heatmaps, and the
//! Performance sparkline sidebar.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 resource/message/command identifiers
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "Taskmgr.exe";
pub const PE_SUBSYSTEM_VERSION: (u16, u16) = (10, 0);
pub const PE_BUILD_NUMBER: u32 = 19041;

// Win32 window and dialog messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;

// Common control notification codes
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // (TCN_FIRST - 1) = (-550 - 1) as u32
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // (LVN_FIRST - 1) = (-100 - 1) as u32

// Win32 window and control styles
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_THICKFRAME: u32 = 0x0004_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_MINIMIZEBOX: u32 = 0x0002_0000;
const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

const DS_CONTROL: u32 = 0x0000_0400;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SHELLFONT: u32 = 0x0000_0048;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const BS_GROUPBOX: u32 = 0x0000_0007;

const SS_LEFT: u32 = 0x0000_0000;
const SS_RIGHT: u32 = 0x0000_0002;
const SS_NOPREFIX: u32 = 0x0000_0080;
const SS_NOTIFY: u32 = 0x0000_0100;

const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const LVS_REPORT: u32 = 0x0000_0001;
const LVS_SINGLESEL: u32 = 0x0000_0004;
const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;
const TCS_TABS: u32 = 0x0000_0000;

// Menu item flags
const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

// Accelerator flags
const FVIRTKEY: u16 = 0x0001;
const FSHIFT: u16 = 0x0004;
const FCONTROL: u16 = 0x0008;
const FALT: u16 = 0x0010;

// RT_DIALOG resource IDs
pub const IDD_MAINWND: u32 = 105;
pub const IDD_SIMPLE_VIEW: u32 = 106;
pub const IDD_PERFORMANCE_PAGE: u32 = 108;
pub const IDD_PROCESSES_PAGE: u32 = 110;
pub const IDD_APPHISTORY_PAGE: u32 = 113;
pub const IDD_STARTUP_PAGE: u32 = 114;
pub const IDD_DETAILS_PAGE: u32 = 115;
pub const IDD_SERVICES_PAGE: u32 = 116;
pub const IDD_RUN_NEW_TASK: u32 = 118;
pub const IDD_SELECT_COLUMNS: u32 = 121;
pub const IDD_AFFINITY: u32 = 124;
pub const IDD_END_PROCESS_CONFIRM: u32 = 126;
pub const IDD_SET_PRIORITY: u32 = 127;
pub const IDD_USERS_PAGE: u32 = 3000;

// RT_MENU resource IDs
pub const IDR_MAINMENU: u32 = 106;
pub const IDR_PROC_CONTEXT: u32 = 117;
pub const IDR_DETAILS_CONTEXT: u32 = 118;
pub const IDR_TRAYMENU: u32 = 119;
pub const IDR_PERF_CONTEXT: u32 = 128;
pub const IDR_STARTUP_CONTEXT: u32 = 129;
pub const IDR_SERVICES_CONTEXT: u32 = 130;

// RT_ACCELERATOR resource ID
pub const IDR_ACCELERATORS: u32 = 120;

// Control IDs
pub const IDC_STATIC: u32 = 0xFFFF;
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

pub const IDC_TABS: u32 = 1000;
pub const IDC_PROCLIST: u32 = 1009;
pub const IDC_ENDTASK: u32 = 1010;
pub const IDC_DETAILS_TOGGLE: u32 = 1020;
pub const IDC_SIMPLE_LIST: u32 = 1021;

pub const IDC_PERF_SIDEBAR: u32 = 1100;
pub const IDC_PERF_GRAPH: u32 = 1101;
pub const IDC_PERF_TITLE: u32 = 1102;
pub const IDC_PERF_SUBTITLE: u32 = 1103;
pub const IDC_PERF_UTIL_LABEL: u32 = 1104;
pub const IDC_PERF_UTIL_VAL: u32 = 1105;
pub const IDC_PERF_SPEED_LABEL: u32 = 1106;
pub const IDC_PERF_SPEED_VAL: u32 = 1107;
pub const IDC_PERF_PROCS_LABEL: u32 = 1108;
pub const IDC_PERF_PROCS_VAL: u32 = 1109;
pub const IDC_PERF_THREADS_LABEL: u32 = 1110;
pub const IDC_PERF_THREADS_VAL: u32 = 1111;
pub const IDC_PERF_HANDLES_LABEL: u32 = 1112;
pub const IDC_PERF_HANDLES_VAL: u32 = 1113;
pub const IDC_PERF_UPTIME_LABEL: u32 = 1114;
pub const IDC_PERF_UPTIME_VAL: u32 = 1115;
pub const IDC_OPEN_RESMON: u32 = 1120;

pub const IDC_APPHISTORY_SINCE: u32 = 1300;
pub const IDC_DELETE_HISTORY: u32 = 1301;
pub const IDC_APPHISTORY_LIST: u32 = 1302;

pub const IDC_BIOS_TIME: u32 = 1400;
pub const IDC_STARTUP_LIST: u32 = 1401;
pub const IDC_STARTUP_TOGGLE: u32 = 1402;

pub const IDC_DETAILS_LIST: u32 = 1500;
pub const IDC_DETAILS_ENDTASK: u32 = 1501;

pub const IDC_SERVICES_LIST: u32 = 1600;
pub const IDC_OPEN_SERVICES: u32 = 1601;

pub const IDC_RUN_EDIT: u32 = 1700;
pub const IDC_RUN_ADMIN_CHECK: u32 = 1701;
pub const IDC_RUN_BROWSE: u32 = 1702;

pub const IDC_COL_PID: u32 = 1800;
pub const IDC_COL_STATUS: u32 = 1801;
pub const IDC_COL_USER: u32 = 1802;
pub const IDC_COL_SESSION: u32 = 1803;
pub const IDC_COL_CPU: u32 = 1804;
pub const IDC_COL_CPUTIME: u32 = 1805;
pub const IDC_COL_MEMORY: u32 = 1806;
pub const IDC_COL_COMMIT: u32 = 1807;
pub const IDC_COL_HANDLES: u32 = 1808;
pub const IDC_COL_THREADS: u32 = 1809;
pub const IDC_COL_PRIORITY: u32 = 1810;
pub const IDC_COL_CMDLINE: u32 = 1811;

pub const IDC_AFFINITY_ALL: u32 = 1900;
pub const IDC_AFFINITY_CPU0: u32 = 1901;
pub const IDC_AFFINITY_CPU1: u32 = 1902;
pub const IDC_AFFINITY_CPU2: u32 = 1903;
pub const IDC_AFFINITY_CPU3: u32 = 1904;
pub const IDC_AFFINITY_CPU4: u32 = 1905;
pub const IDC_AFFINITY_CPU5: u32 = 1906;
pub const IDC_AFFINITY_CPU6: u32 = 1907;
pub const IDC_AFFINITY_CPU7: u32 = 1908;

pub const IDC_CONFIRM_TEXT: u32 = 1950;
pub const IDC_CONFIRM_FORCE: u32 = 1951;

pub const IDC_PRIO_REALTIME: u32 = 1960;
pub const IDC_PRIO_HIGH: u32 = 1961;
pub const IDC_PRIO_ABOVE_NORMAL: u32 = 1962;
pub const IDC_PRIO_NORMAL: u32 = 1963;
pub const IDC_PRIO_BELOW_NORMAL: u32 = 1964;
pub const IDC_PRIO_LOW: u32 = 1965;

pub const IDC_USERS_LIST: u32 = 3002;
pub const IDC_DISCONNECT: u32 = 3212;
pub const IDC_MANAGE_USERS: u32 = 3216;

// Menu and command IDs
pub const IDM_RUN: u16 = 40001;
pub const IDM_EXIT: u16 = 40002;
pub const IDM_ALWAYSONTOP: u16 = 40006;
pub const IDM_MINIMIZEONUSE: u16 = 40007;
pub const IDM_HIGH: u16 = 40022;
pub const IDM_NORMAL: u16 = 40023;
pub const IDM_LOW: u16 = 40024;
pub const IDM_PAUSED: u16 = 40025;
pub const IDM_ENDTASK: u16 = 40028;
pub const IDM_ENDPROCESSTREE: u16 = 40029;
pub const IDM_REFRESH: u16 = 40053;
pub const IDM_KERNELTIMES: u16 = 40056;
pub const IDM_HIDEWHENMIN: u16 = 40065;
pub const IDM_NEXTTAB: u16 = 40070;
pub const IDM_PREVTAB: u16 = 40071;
pub const IDM_TOGGLE_DETAILS: u16 = 40072;
pub const IDM_RESTORE: u16 = 40073;

pub const IDM_DEFAULT_TAB_PROCESSES: u16 = 40100;
pub const IDM_DEFAULT_TAB_PERFORMANCE: u16 = 40101;
pub const IDM_DEFAULT_TAB_APPHISTORY: u16 = 40102;
pub const IDM_DEFAULT_TAB_STARTUP: u16 = 40103;
pub const IDM_DEFAULT_TAB_USERS: u16 = 40104;
pub const IDM_DEFAULT_TAB_DETAILS: u16 = 40105;
pub const IDM_DEFAULT_TAB_SERVICES: u16 = 40106;

pub const IDM_FULL_ACCOUNT_NAME: u16 = 40110;
pub const IDM_HISTORY_ALL_PROCS: u16 = 40111;

pub const IDM_GROUP_BY_TYPE: u16 = 40120;
pub const IDM_EXPAND_ALL: u16 = 40121;
pub const IDM_COLLAPSE_ALL: u16 = 40122;
pub const IDM_SHOW_VALUES: u16 = 40130;
pub const IDM_SHOW_PERCENTS: u16 = 40131;

pub const IDM_PROC_EXPAND: u16 = 40140;
pub const IDM_PROC_CREATE_DUMP: u16 = 40141;
pub const IDM_PROC_GOTO_DETAILS: u16 = 40142;
pub const IDM_PROC_OPEN_LOCATION: u16 = 40143;
pub const IDM_PROC_SEARCH_ONLINE: u16 = 40144;
pub const IDM_PROC_PROPERTIES: u16 = 40145;
pub const IDM_PROC_AFFINITY: u16 = 40146;
pub const IDM_PROC_WAIT_CHAIN: u16 = 40147;
pub const IDM_PROC_GOTO_SERVICES: u16 = 40148;

pub const IDM_PRIORITY_REALTIME: u16 = 40150;
pub const IDM_PRIORITY_HIGH: u16 = 40151;
pub const IDM_PRIORITY_ABOVE_NORMAL: u16 = 40152;
pub const IDM_PRIORITY_NORMAL: u16 = 40153;
pub const IDM_PRIORITY_BELOW_NORMAL: u16 = 40154;
pub const IDM_PRIORITY_LOW: u16 = 40155;

pub const IDM_PERF_OVERALL: u16 = 40160;
pub const IDM_PERF_LOGICAL_PROCS: u16 = 40161;
pub const IDM_PERF_SUMMARY_VIEW: u16 = 40162;
pub const IDM_PERF_COPY: u16 = 40163;

pub const IDM_STARTUP_ENABLE: u16 = 40170;
pub const IDM_STARTUP_DISABLE: u16 = 40171;

pub const IDM_SVC_START: u16 = 40180;
pub const IDM_SVC_STOP: u16 = 40181;
pub const IDM_SVC_RESTART: u16 = 40182;
pub const IDM_SVC_OPEN_MSC: u16 = 40183;

// String table IDs
pub const IDS_APPTITLE: u32 = 10001;
pub const IDS_TAB_PROCESSES: u32 = 10010;
pub const IDS_TAB_PERFORMANCE: u32 = 10011;
pub const IDS_TAB_APPHISTORY: u32 = 10012;
pub const IDS_TAB_STARTUP: u32 = 10013;
pub const IDS_TAB_USERS: u32 = 10014;
pub const IDS_TAB_DETAILS: u32 = 10015;
pub const IDS_TAB_SERVICES: u32 = 10016;
pub const IDS_MORE_DETAILS: u32 = 10020;
pub const IDS_FEWER_DETAILS: u32 = 10021;
pub const IDS_END_TASK: u32 = 10022;
pub const IDS_OPEN_RESMON: u32 = 10023;
pub const IDS_DELETE_HISTORY: u32 = 10024;
pub const IDS_GROUP_APPS: u32 = 10030;
pub const IDS_GROUP_BACKGROUND: u32 = 10031;
pub const IDS_GROUP_WINDOWS: u32 = 10032;

// ---------------------------------------------------------------------------
// Authentic Win10 Taskmgr.exe RT_DIALOG templates (14 dialogs)
// ---------------------------------------------------------------------------

pub const DLG_MAINWND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAINWND,
    title: "Task Manager",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
        | WS_CLIPCHILDREN | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 416,
    cy: 332,
    controls: &[
        RecompControlSpec {
            id: IDC_TABS,
            class_name: "SysTabControl32",
            text: "",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_CLIPSIBLINGS | TCS_TABS,
            ex_style: 0,
            x: 0,
            y: 0,
            cx: 416,
            cy: 306,
        },
        RecompControlSpec {
            id: IDC_DETAILS_TOGGLE,
            class_name: "BUTTON",
            text: "Fewer details",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 7,
            y: 311,
            cx: 74,
            cy: 15,
        },
    ],
};

pub const DLG_SIMPLE_VIEW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SIMPLE_VIEW,
    title: "Task Manager",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_CLIPCHILDREN
        | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 248,
    cy: 220,
    controls: &[
        RecompControlSpec {
            id: IDC_SIMPLE_LIST,
            class_name: "SysListView32",
            text: "Running apps",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: WS_EX_CLIENTEDGE,
            x: 7,
            y: 7,
            cx: 234,
            cy: 186,
        },
        RecompControlSpec {
            id: IDC_DETAILS_TOGGLE,
            class_name: "BUTTON",
            text: "More details",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 7,
            y: 199,
            cx: 74,
            cy: 15,
        },
        RecompControlSpec {
            id: IDC_ENDTASK,
            class_name: "BUTTON",
            text: "&End task",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 185,
            y: 199,
            cx: 56,
            cy: 15,
        },
    ],
};

pub const DLG_PROCESSES_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROCESSES_PAGE,
    title: "Processes",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | DS_CONTROL | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 408,
    cy: 286,
    controls: &[
        RecompControlSpec {
            id: IDC_PROCLIST,
            class_name: "SysListView32",
            text: "Processes",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: WS_EX_CLIENTEDGE,
            x: 4,
            y: 4,
            cx: 400,
            cy: 258,
        },
        RecompControlSpec {
            id: IDC_ENDTASK,
            class_name: "BUTTON",
            text: "&End task",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 348,
            y: 267,
            cx: 56,
            cy: 15,
        },
    ],
};

pub const DLG_PERFORMANCE_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PERFORMANCE_PAGE,
    title: "Performance",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | DS_CONTROL | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 408,
    cy: 286,
    controls: &[
        RecompControlSpec {
            id: IDC_PERF_SIDEBAR,
            class_name: "SysListView32",
            text: "Performance devices",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | LVS_REPORT | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: 0,
            x: 4,
            y: 4,
            cx: 112,
            cy: 258,
        },
        RecompControlSpec {
            id: IDC_PERF_TITLE,
            class_name: "STATIC",
            text: "CPU",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
            ex_style: 0,
            x: 124,
            y: 6,
            cx: 110,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_PERF_SUBTITLE,
            class_name: "STATIC",
            text: "AMD Ryzen 9 7950X 16-Core Processor",
            style: WS_CHILD | WS_VISIBLE | SS_RIGHT | SS_NOPREFIX,
            ex_style: 0,
            x: 238,
            y: 8,
            cx: 164,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_PERF_GRAPH,
            class_name: "STATIC",
            text: "% Utilization",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_NOTIFY,
            ex_style: 0,
            x: 124,
            y: 24,
            cx: 278,
            cy: 148,
        },
        RecompControlSpec {
            id: IDC_PERF_UTIL_LABEL,
            class_name: "STATIC",
            text: "Utilization",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 124,
            y: 178,
            cx: 54,
            cy: 9,
        },
        RecompControlSpec {
            id: IDC_PERF_UTIL_VAL,
            class_name: "STATIC",
            text: "14%",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 124,
            y: 188,
            cx: 54,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_PERF_SPEED_LABEL,
            class_name: "STATIC",
            text: "Speed",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 184,
            y: 178,
            cx: 66,
            cy: 9,
        },
        RecompControlSpec {
            id: IDC_PERF_SPEED_VAL,
            class_name: "STATIC",
            text: "4.50 GHz",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 184,
            y: 188,
            cx: 66,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_PERF_PROCS_LABEL,
            class_name: "STATIC",
            text: "Processes",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 124,
            y: 206,
            cx: 54,
            cy: 9,
        },
        RecompControlSpec {
            id: IDC_PERF_PROCS_VAL,
            class_name: "STATIC",
            text: "148",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 124,
            y: 216,
            cx: 54,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_PERF_THREADS_LABEL,
            class_name: "STATIC",
            text: "Threads",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 184,
            y: 206,
            cx: 54,
            cy: 9,
        },
        RecompControlSpec {
            id: IDC_PERF_THREADS_VAL,
            class_name: "STATIC",
            text: "2104",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 184,
            y: 216,
            cx: 54,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_PERF_HANDLES_LABEL,
            class_name: "STATIC",
            text: "Handles",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 244,
            y: 206,
            cx: 54,
            cy: 9,
        },
        RecompControlSpec {
            id: IDC_PERF_HANDLES_VAL,
            class_name: "STATIC",
            text: "68420",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 244,
            y: 216,
            cx: 54,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_PERF_UPTIME_LABEL,
            class_name: "STATIC",
            text: "Up time",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 124,
            y: 234,
            cx: 80,
            cy: 9,
        },
        RecompControlSpec {
            id: IDC_PERF_UPTIME_VAL,
            class_name: "STATIC",
            text: "0:04:12:38",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 124,
            y: 244,
            cx: 80,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_OPEN_RESMON,
            class_name: "BUTTON",
            text: "Open Resource Monitor",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 124,
            y: 267,
            cx: 108,
            cy: 15,
        },
    ],
};

pub const DLG_APPHISTORY_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_APPHISTORY_PAGE,
    title: "App history",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | DS_CONTROL | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 408,
    cy: 286,
    controls: &[
        RecompControlSpec {
            id: IDC_APPHISTORY_SINCE,
            class_name: "STATIC",
            text: "Resource usage since 12/01/2026",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
            ex_style: 0,
            x: 6,
            y: 6,
            cx: 180,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_DELETE_HISTORY,
            class_name: "BUTTON",
            text: "Delete usage history",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 312,
            y: 4,
            cx: 92,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_APPHISTORY_LIST,
            class_name: "SysListView32",
            text: "App history",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: WS_EX_CLIENTEDGE,
            x: 4,
            y: 22,
            cx: 400,
            cy: 258,
        },
    ],
};

pub const DLG_STARTUP_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STARTUP_PAGE,
    title: "Startup",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | DS_CONTROL | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 408,
    cy: 286,
    controls: &[
        RecompControlSpec {
            id: IDC_BIOS_TIME,
            class_name: "STATIC",
            text: "Last BIOS time: 3.4 seconds",
            style: WS_CHILD | WS_VISIBLE | SS_RIGHT | SS_NOPREFIX,
            ex_style: 0,
            x: 248,
            y: 6,
            cx: 156,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_STARTUP_LIST,
            class_name: "SysListView32",
            text: "Startup apps",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: WS_EX_CLIENTEDGE,
            x: 4,
            y: 20,
            cx: 400,
            cy: 242,
        },
        RecompControlSpec {
            id: IDC_STARTUP_TOGGLE,
            class_name: "BUTTON",
            text: "&Disable",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 348,
            y: 267,
            cx: 56,
            cy: 15,
        },
    ],
};

pub const DLG_USERS_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_USERS_PAGE,
    title: "Users",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | DS_CONTROL | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 408,
    cy: 286,
    controls: &[
        RecompControlSpec {
            id: IDC_USERS_LIST,
            class_name: "SysListView32",
            text: "Users",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: WS_EX_CLIENTEDGE,
            x: 4,
            y: 4,
            cx: 400,
            cy: 258,
        },
        RecompControlSpec {
            id: IDC_MANAGE_USERS,
            class_name: "BUTTON",
            text: "Manage user accounts",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 242,
            y: 267,
            cx: 100,
            cy: 15,
        },
        RecompControlSpec {
            id: IDC_DISCONNECT,
            class_name: "BUTTON",
            text: "&Disconnect",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 348,
            y: 267,
            cx: 56,
            cy: 15,
        },
    ],
};

pub const DLG_DETAILS_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DETAILS_PAGE,
    title: "Details",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | DS_CONTROL | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 408,
    cy: 286,
    controls: &[
        RecompControlSpec {
            id: IDC_DETAILS_LIST,
            class_name: "SysListView32",
            text: "Details",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: WS_EX_CLIENTEDGE,
            x: 4,
            y: 4,
            cx: 400,
            cy: 258,
        },
        RecompControlSpec {
            id: IDC_DETAILS_ENDTASK,
            class_name: "BUTTON",
            text: "&End task",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 348,
            y: 267,
            cx: 56,
            cy: 15,
        },
    ],
};

pub const DLG_SERVICES_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SERVICES_PAGE,
    title: "Services",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | DS_CONTROL | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 408,
    cy: 286,
    controls: &[
        RecompControlSpec {
            id: IDC_SERVICES_LIST,
            class_name: "SysListView32",
            text: "Services",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: WS_EX_CLIENTEDGE,
            x: 4,
            y: 4,
            cx: 400,
            cy: 258,
        },
        RecompControlSpec {
            id: IDC_OPEN_SERVICES,
            class_name: "BUTTON",
            text: "Open Services",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 326,
            y: 267,
            cx: 78,
            cy: 15,
        },
    ],
};

pub const DLG_RUN_NEW_TASK: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RUN_NEW_TASK,
    title: "Create new task",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 236,
    cy: 102,
    controls: &[
        RecompControlSpec {
            id: IDC_STATIC,
            class_name: "STATIC",
            text: "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 36,
            y: 11,
            cx: 192,
            cy: 20,
        },
        RecompControlSpec {
            id: IDC_STATIC,
            class_name: "STATIC",
            text: "&Open:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 7,
            y: 39,
            cx: 26,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_RUN_EDIT,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
            ex_style: WS_EX_CLIENTEDGE,
            x: 36,
            y: 37,
            cx: 192,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_RUN_ADMIN_CHECK,
            class_name: "BUTTON",
            text: "Create this task with administrative privileges.",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 36,
            y: 56,
            cx: 192,
            cy: 12,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 68,
            y: 80,
            cx: 50,
            cy: 15,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 122,
            y: 80,
            cx: 50,
            cy: 15,
        },
        RecompControlSpec {
            id: IDC_RUN_BROWSE,
            class_name: "BUTTON",
            text: "&Browse...",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 176,
            y: 80,
            cx: 52,
            cy: 15,
        },
    ],
};

pub const DLG_SELECT_COLUMNS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SELECT_COLUMNS,
    title: "Select columns",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 214,
    cy: 214,
    controls: &[
        RecompControlSpec {
            id: IDC_STATIC,
            class_name: "STATIC",
            text: "Select the columns that will appear on the Details page of Task Manager.",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 200,
            cy: 18,
        },
        RecompControlSpec {
            id: IDC_COL_PID,
            class_name: "BUTTON",
            text: "PID",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 30,
            cx: 92,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_STATUS,
            class_name: "BUTTON",
            text: "Status",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 44,
            cx: 92,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_USER,
            class_name: "BUTTON",
            text: "User name",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 58,
            cx: 92,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_SESSION,
            class_name: "BUTTON",
            text: "Session ID",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 72,
            cx: 92,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_CPU,
            class_name: "BUTTON",
            text: "CPU",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 86,
            cx: 92,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_CPUTIME,
            class_name: "BUTTON",
            text: "CPU time",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 100,
            cx: 92,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_MEMORY,
            class_name: "BUTTON",
            text: "Memory (active private working set)",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 30,
            cx: 98,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_COMMIT,
            class_name: "BUTTON",
            text: "Commit size",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 44,
            cx: 98,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_HANDLES,
            class_name: "BUTTON",
            text: "Handles",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 58,
            cx: 98,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_THREADS,
            class_name: "BUTTON",
            text: "Threads",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 72,
            cx: 98,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_PRIORITY,
            class_name: "BUTTON",
            text: "Base priority",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 86,
            cx: 98,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_COL_CMDLINE,
            class_name: "BUTTON",
            text: "Command line",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 100,
            cx: 98,
            cy: 11,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 102,
            y: 192,
            cx: 50,
            cy: 15,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 156,
            y: 192,
            cx: 50,
            cy: 15,
        },
    ],
};

pub const DLG_AFFINITY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_AFFINITY,
    title: "Processor affinity",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 212,
    cy: 162,
    controls: &[
        RecompControlSpec {
            id: IDC_STATIC,
            class_name: "STATIC",
            text: "Which processors are allowed to run this process?",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 198,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_ALL,
            class_name: "BUTTON",
            text: "<All Processors>",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 12,
            y: 26,
            cx: 100,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_CPU0,
            class_name: "BUTTON",
            text: "CPU 0",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 12,
            y: 42,
            cx: 80,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_CPU1,
            class_name: "BUTTON",
            text: "CPU 1",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 12,
            y: 56,
            cx: 80,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_CPU2,
            class_name: "BUTTON",
            text: "CPU 2",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 12,
            y: 70,
            cx: 80,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_CPU3,
            class_name: "BUTTON",
            text: "CPU 3",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 12,
            y: 84,
            cx: 80,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_CPU4,
            class_name: "BUTTON",
            text: "CPU 4",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 42,
            cx: 80,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_CPU5,
            class_name: "BUTTON",
            text: "CPU 5",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 56,
            cx: 80,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_CPU6,
            class_name: "BUTTON",
            text: "CPU 6",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 70,
            cx: 80,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_AFFINITY_CPU7,
            class_name: "BUTTON",
            text: "CPU 7",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 108,
            y: 84,
            cx: 80,
            cy: 11,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 100,
            y: 140,
            cx: 50,
            cy: 15,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 154,
            y: 140,
            cx: 50,
            cy: 15,
        },
    ],
};

pub const DLG_END_PROCESS_CONFIRM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_END_PROCESS_CONFIRM,
    title: "Task Manager",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 224,
    cy: 96,
    controls: &[
        RecompControlSpec {
            id: IDC_CONFIRM_TEXT,
            class_name: "STATIC",
            text: "Do you want to end the selected process? Any unsaved data will be lost.",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 10,
            cx: 204,
            cy: 26,
        },
        RecompControlSpec {
            id: IDC_CONFIRM_FORCE,
            class_name: "BUTTON",
            text: "Abandon unsaved data and shut down",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 44,
            cx: 204,
            cy: 12,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "End process",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 102,
            y: 74,
            cx: 58,
            cy: 15,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 164,
            y: 74,
            cx: 50,
            cy: 15,
        },
    ],
};

pub const DLG_SET_PRIORITY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SET_PRIORITY,
    title: "Change priority",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 186,
    cy: 138,
    controls: &[
        RecompControlSpec {
            id: IDC_STATIC,
            class_name: "BUTTON",
            text: "Base priority class",
            style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 172,
            cy: 104,
        },
        RecompControlSpec {
            id: IDC_PRIO_REALTIME,
            class_name: "BUTTON",
            text: "Realtime",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_GROUP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 16,
            y: 22,
            cx: 120,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_PRIO_HIGH,
            class_name: "BUTTON",
            text: "High",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 16,
            y: 36,
            cx: 120,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_PRIO_ABOVE_NORMAL,
            class_name: "BUTTON",
            text: "Above normal",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 16,
            y: 50,
            cx: 120,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_PRIO_NORMAL,
            class_name: "BUTTON",
            text: "Normal",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 16,
            y: 64,
            cx: 120,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_PRIO_BELOW_NORMAL,
            class_name: "BUTTON",
            text: "Below normal",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 16,
            y: 78,
            cx: 120,
            cy: 11,
        },
        RecompControlSpec {
            id: IDC_PRIO_LOW,
            class_name: "BUTTON",
            text: "Low",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 16,
            y: 92,
            cx: 120,
            cy: 11,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "Change priority",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 62,
            y: 116,
            cx: 62,
            cy: 15,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 128,
            y: 116,
            cx: 50,
            cy: 15,
        },
    ],
};

pub const DIALOGS: &[RecompDialogSpec] = &[
    DLG_MAINWND,
    DLG_SIMPLE_VIEW,
    DLG_PERFORMANCE_PAGE,
    DLG_PROCESSES_PAGE,
    DLG_APPHISTORY_PAGE,
    DLG_STARTUP_PAGE,
    DLG_DETAILS_PAGE,
    DLG_SERVICES_PAGE,
    DLG_RUN_NEW_TASK,
    DLG_SELECT_COLUMNS,
    DLG_AFFINITY,
    DLG_END_PROCESS_CONFIRM,
    DLG_SET_PRIORITY,
    DLG_USERS_PAGE,
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    DIALOGS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Authentic Win10 Taskmgr.exe RT_MENU trees (7 menus)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug)]
pub struct RecompMenuSpec {
    pub res_id: u32,
    pub items: &'static [RecompMenuItem],
}

pub const MENU_MAIN_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: IDM_RUN as u32,
                flags: MF_STRING,
                text: "&Run new task",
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
                flags: MF_STRING,
                text: "E&xit",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Options",
        children: &[
            RecompMenuItem {
                id: IDM_ALWAYSONTOP as u32,
                flags: MF_STRING,
                text: "&Always on top",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_MINIMIZEONUSE as u32,
                flags: MF_STRING,
                text: "&Minimize on use",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_HIDEWHENMIN as u32,
                flags: MF_STRING,
                text: "&Hide when minimized",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "Set default &tab",
                children: &[
                    RecompMenuItem {
                        id: IDM_DEFAULT_TAB_PROCESSES as u32,
                        flags: MF_STRING,
                        text: "Processes",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_DEFAULT_TAB_PERFORMANCE as u32,
                        flags: MF_STRING,
                        text: "Performance",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_DEFAULT_TAB_APPHISTORY as u32,
                        flags: MF_STRING,
                        text: "App history",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_DEFAULT_TAB_STARTUP as u32,
                        flags: MF_STRING,
                        text: "Startup",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_DEFAULT_TAB_USERS as u32,
                        flags: MF_STRING,
                        text: "Users",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_DEFAULT_TAB_DETAILS as u32,
                        flags: MF_STRING,
                        text: "Details",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_DEFAULT_TAB_SERVICES as u32,
                        flags: MF_STRING,
                        text: "Services",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: IDM_FULL_ACCOUNT_NAME as u32,
                flags: MF_STRING,
                text: "Show full &account name",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_HISTORY_ALL_PROCS as u32,
                flags: MF_STRING,
                text: "Show &history for all processes",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: IDM_REFRESH as u32,
                flags: MF_STRING,
                text: "&Refresh now\tF5",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&Update speed",
                children: &[
                    RecompMenuItem {
                        id: IDM_HIGH as u32,
                        flags: MF_STRING,
                        text: "&High",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_NORMAL as u32,
                        flags: MF_STRING,
                        text: "&Normal",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_LOW as u32,
                        flags: MF_STRING,
                        text: "&Low",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_PAUSED as u32,
                        flags: MF_STRING,
                        text: "&Paused",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_GROUP_BY_TYPE as u32,
                flags: MF_STRING,
                text: "&Group by type",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EXPAND_ALL as u32,
                flags: MF_STRING,
                text: "&Expand all",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_COLLAPSE_ALL as u32,
                flags: MF_STRING,
                text: "&Collapse all",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&Status values",
                children: &[
                    RecompMenuItem {
                        id: IDM_SHOW_VALUES as u32,
                        flags: MF_STRING,
                        text: "Show &values",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: IDM_SHOW_PERCENTS as u32,
                        flags: MF_STRING,
                        text: "Show &percents",
                        children: &[],
                    },
                ],
            },
        ],
    },
];

pub const MENU_PROC_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_PROC_EXPAND as u32,
        flags: MF_STRING,
        text: "E&xpand",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ENDTASK as u32,
        flags: MF_STRING,
        text: "&End task",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_CREATE_DUMP as u32,
        flags: MF_STRING,
        text: "Create &dump file",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_GOTO_DETAILS as u32,
        flags: MF_STRING,
        text: "Go to &details",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_OPEN_LOCATION as u32,
        flags: MF_STRING,
        text: "Open file &location",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_SEARCH_ONLINE as u32,
        flags: MF_STRING,
        text: "Search &online",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_PROPERTIES as u32,
        flags: MF_STRING,
        text: "&Properties",
        children: &[],
    },
];

pub const MENU_DETAILS_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ENDTASK as u32,
        flags: MF_STRING,
        text: "&End task",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ENDPROCESSTREE as u32,
        flags: MF_STRING,
        text: "End process &tree",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Set &priority",
        children: &[
            RecompMenuItem {
                id: IDM_PRIORITY_REALTIME as u32,
                flags: MF_STRING,
                text: "&Realtime",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PRIORITY_HIGH as u32,
                flags: MF_STRING,
                text: "&High",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PRIORITY_ABOVE_NORMAL as u32,
                flags: MF_STRING,
                text: "&Above normal",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PRIORITY_NORMAL as u32,
                flags: MF_STRING,
                text: "&Normal",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PRIORITY_BELOW_NORMAL as u32,
                flags: MF_STRING,
                text: "&Below normal",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PRIORITY_LOW as u32,
                flags: MF_STRING,
                text: "&Low",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_PROC_AFFINITY as u32,
        flags: MF_STRING,
        text: "Set &affinity...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_WAIT_CHAIN as u32,
        flags: MF_STRING,
        text: "Analyze &wait chain",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_CREATE_DUMP as u32,
        flags: MF_STRING,
        text: "Create &dump file",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_OPEN_LOCATION as u32,
        flags: MF_STRING,
        text: "Open file &location",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_GOTO_SERVICES as u32,
        flags: MF_STRING,
        text: "Go to &service(s)",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_PROPERTIES as u32,
        flags: MF_STRING,
        text: "&Properties",
        children: &[],
    },
];

pub const MENU_PERF_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Change &graph to",
        children: &[
            RecompMenuItem {
                id: IDM_PERF_OVERALL as u32,
                flags: MF_STRING,
                text: "&Overall utilization",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PERF_LOGICAL_PROCS as u32,
                flags: MF_STRING,
                text: "&Logical processors",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_KERNELTIMES as u32,
        flags: MF_STRING,
        text: "Show &kernel times",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PERF_SUMMARY_VIEW as u32,
        flags: MF_STRING,
        text: "&Graph summary view",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PERF_COPY as u32,
        flags: MF_STRING,
        text: "&Copy",
        children: &[],
    },
];

pub const MENU_STARTUP_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_STARTUP_ENABLE as u32,
        flags: MF_STRING,
        text: "&Enable",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_STARTUP_DISABLE as u32,
        flags: MF_STRING,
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
        id: IDM_PROC_OPEN_LOCATION as u32,
        flags: MF_STRING,
        text: "Open file &location",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_SEARCH_ONLINE as u32,
        flags: MF_STRING,
        text: "Search &online",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_PROPERTIES as u32,
        flags: MF_STRING,
        text: "&Properties",
        children: &[],
    },
];

pub const MENU_SERVICES_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SVC_START as u32,
        flags: MF_STRING,
        text: "&Start",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_STOP as u32,
        flags: MF_STRING,
        text: "S&top",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_RESTART as u32,
        flags: MF_STRING,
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
        id: IDM_SVC_OPEN_MSC as u32,
        flags: MF_STRING,
        text: "Open &Services",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_GOTO_DETAILS as u32,
        flags: MF_STRING,
        text: "Go to &details",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROC_SEARCH_ONLINE as u32,
        flags: MF_STRING,
        text: "Search &online",
        children: &[],
    },
];

pub const MENU_TRAY_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_RESTORE as u32,
        flags: MF_STRING,
        text: "&Restore",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXIT as u32,
        flags: MF_STRING,
        text: "&Close",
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
        flags: MF_STRING,
        text: "&Always on top",
        children: &[],
    },
];

pub const MENUS: &[RecompMenuSpec] = &[
    RecompMenuSpec {
        res_id: IDR_MAINMENU,
        items: MENU_MAIN_ITEMS,
    },
    RecompMenuSpec {
        res_id: IDR_PROC_CONTEXT,
        items: MENU_PROC_CONTEXT_ITEMS,
    },
    RecompMenuSpec {
        res_id: IDR_DETAILS_CONTEXT,
        items: MENU_DETAILS_CONTEXT_ITEMS,
    },
    RecompMenuSpec {
        res_id: IDR_TRAYMENU,
        items: MENU_TRAY_ITEMS,
    },
    RecompMenuSpec {
        res_id: IDR_PERF_CONTEXT,
        items: MENU_PERF_CONTEXT_ITEMS,
    },
    RecompMenuSpec {
        res_id: IDR_STARTUP_CONTEXT,
        items: MENU_STARTUP_CONTEXT_ITEMS,
    },
    RecompMenuSpec {
        res_id: IDR_SERVICES_CONTEXT,
        items: MENU_SERVICES_CONTEXT_ITEMS,
    },
];

pub fn menu_by_id(res_id: u32) -> Option<&'static RecompMenuSpec> {
    MENUS.iter().find(|m| m.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Authentic Win10 Taskmgr.exe RT_ACCELERATOR table (10 entries)
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0074, // VK_F5
        cmd: IDM_REFRESH,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x002E, // VK_DELETE
        cmd: IDM_ENDTASK,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x0009, // Ctrl+Tab
        cmd: IDM_NEXTTAB,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: 0x0009, // Ctrl+Shift+Tab
        cmd: IDM_PREVTAB,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x0022, // Ctrl+PageDown
        cmd: IDM_NEXTTAB,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x0021, // Ctrl+PageUp
        cmd: IDM_PREVTAB,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: 0x0073, // Alt+F4
        cmd: IDM_EXIT,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x004E, // Ctrl+N (Run new task)
        cmd: IDM_RUN,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x0044, // Ctrl+D (Toggle Fewer/More details)
        cmd: IDM_TOGGLE_DETAILS,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: 0x0043, // Ctrl+C (Copy performance summary)
        cmd: IDM_PERF_COPY,
    },
];

// ---------------------------------------------------------------------------
// Authentic Win10 Taskmgr.exe RT_STRING entries
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (IDS_APPTITLE, "Task Manager"),
    (IDS_TAB_PROCESSES, "Processes"),
    (IDS_TAB_PERFORMANCE, "Performance"),
    (IDS_TAB_APPHISTORY, "App history"),
    (IDS_TAB_STARTUP, "Startup"),
    (IDS_TAB_USERS, "Users"),
    (IDS_TAB_DETAILS, "Details"),
    (IDS_TAB_SERVICES, "Services"),
    (IDS_MORE_DETAILS, "More details"),
    (IDS_FEWER_DETAILS, "Fewer details"),
    (IDS_END_TASK, "End task"),
    (IDS_OPEN_RESMON, "Open Resource Monitor"),
    (IDS_DELETE_HISTORY, "Delete usage history"),
    (IDS_GROUP_APPS, "Apps"),
    (IDS_GROUP_BACKGROUND, "Background processes"),
    (IDS_GROUP_WINDOWS, "Windows processes"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|&&(sid, _)| sid == id).map(|&(_, s)| s)
}

// ---------------------------------------------------------------------------
// Domain types for Windows 10 7-tab Heatmap Task Manager
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win10TaskMgrTab {
    Processes,
    Performance,
    AppHistory,
    Startup,
    Users,
    Details,
    Services,
}

impl Win10TaskMgrTab {
    pub const ALL: [Self; 7] = [
        Self::Processes,
        Self::Performance,
        Self::AppHistory,
        Self::Startup,
        Self::Users,
        Self::Details,
        Self::Services,
    ];

    pub const fn index(self) -> usize {
        match self {
            Self::Processes => 0,
            Self::Performance => 1,
            Self::AppHistory => 2,
            Self::Startup => 3,
            Self::Users => 4,
            Self::Details => 5,
            Self::Services => 6,
        }
    }

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::Processes),
            1 => Some(Self::Performance),
            2 => Some(Self::AppHistory),
            3 => Some(Self::Startup),
            4 => Some(Self::Users),
            5 => Some(Self::Details),
            6 => Some(Self::Services),
            _ => None,
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::Processes => "Processes",
            Self::Performance => "Performance",
            Self::AppHistory => "App history",
            Self::Startup => "Startup",
            Self::Users => "Users",
            Self::Details => "Details",
            Self::Services => "Services",
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::Processes => &DLG_PROCESSES_PAGE,
            Self::Performance => &DLG_PERFORMANCE_PAGE,
            Self::AppHistory => &DLG_APPHISTORY_PAGE,
            Self::Startup => &DLG_STARTUP_PAGE,
            Self::Users => &DLG_USERS_PAGE,
            Self::Details => &DLG_DETAILS_PAGE,
            Self::Services => &DLG_SERVICES_PAGE,
        }
    }

    pub const fn base_hwnd(self) -> u32 {
        match self {
            Self::Processes => 0x0021_0000,
            Self::Performance => 0x0022_0000,
            Self::AppHistory => 0x0023_0000,
            Self::Startup => 0x0024_0000,
            Self::Users => 0x0025_0000,
            Self::Details => 0x0026_0000,
            Self::Services => 0x0027_0000,
        }
    }

    pub const fn context_menu_id(self) -> u32 {
        match self {
            Self::Processes => IDR_PROC_CONTEXT,
            Self::Performance => IDR_PERF_CONTEXT,
            Self::Startup => IDR_STARTUP_CONTEXT,
            Self::Details => IDR_DETAILS_CONTEXT,
            Self::Services => IDR_SERVICES_CONTEXT,
            Self::AppHistory | Self::Users => IDR_PROC_CONTEXT,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateSpeed {
    High,
    Normal,
    Low,
    Paused,
}

impl UpdateSpeed {
    pub const fn interval_ms(self) -> u32 {
        match self {
            Self::High => 500,
            Self::Normal => 1000,
            Self::Low => 4000,
            Self::Paused => 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProcessGroup {
    App,
    Background,
    Windows,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PriorityClass {
    Realtime,
    High,
    AboveNormal,
    Normal,
    BelowNormal,
    Low,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValueDisplayMode {
    Values,
    Percents,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Win10ProcessEntry {
    pub pid: u32,
    pub name: String,
    pub image_name: String,
    pub group: ProcessGroup,
    pub status: String,
    pub user: String,
    pub cpu_pct: u8,
    pub mem_mb: u32,
    pub disk_mb_s: f32,
    pub net_mbps: f32,
    pub gpu_pct: u8,
    pub priority: PriorityClass,
    pub affinity_mask: u32,
    pub description: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PerfDeviceKind {
    Cpu,
    Memory,
    Disk,
    Ethernet,
    Gpu,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PerfSidebarDevice {
    pub kind: PerfDeviceKind,
    pub label: String,
    pub subtitle: String,
    pub headline: String,
    pub detail_primary: String,
    pub history: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppHistoryEntry {
    pub name: String,
    pub cpu_time_sec: u32,
    pub network_mb: u32,
    pub metered_mb: u32,
    pub tile_updates_mb: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartupEntry {
    pub name: String,
    pub publisher: String,
    pub enabled: bool,
    pub impact: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UserSessionEntry {
    pub user: String,
    pub status: String,
    pub cpu_pct: u8,
    pub mem_mb: u32,
    pub disk_pct: u8,
    pub net_pct: u8,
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
pub enum Win10TaskMgrEvent {
    RunNewTask,
    ExitRequested,
    RefreshRequested,
    EndProcess(u32),
    EndProcessTree(u32),
    PriorityChanged(u32, PriorityClass),
    StartupToggled(String, bool),
    HistoryDeleted,
    ServiceStateChanged(String, bool),
    OpenResourceMonitor,
    OpenServicesMsc,
    DisconnectUser(String),
    CopyPerfSummary,
}

/// Returns the authentic Windows 10 Task Manager 4-tier yellow/orange heatmap RGBA color.
pub const fn heatmap_color(pct: u8) -> [u8; 4] {
    if pct >= 60 {
        [0xF2, 0x8C, 0x38, 0xFF]
    } else if pct >= 25 {
        [0xF8, 0xB9, 0x68, 0xFF]
    } else if pct >= 5 {
        [0xFC, 0xE1, 0x9A, 0xFF]
    } else {
        [0xFF, 0xF4, 0xC3, 0xFF]
    }
}

// ---------------------------------------------------------------------------
// Live Windows 10 Task Manager state machine
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10ProcessSortColumn {
    Name,
    Status,
    Cpu,
    Memory,
    Disk,
    Network,
    Gpu,
}

pub struct Win10TaskMgrRecomp {
    pub main_dialog: RecompDialogTree,
    pub active_page: RecompDialogTree,
    pub active_tab: Win10TaskMgrTab,
    pub default_tab: Win10TaskMgrTab,
    pub active_menu_id: u32,
    pub fewer_details: bool,
    pub tab_display_rect: PxRect,

    // Options and View state
    pub always_on_top: bool,
    pub minimize_on_use: bool,
    pub hide_when_minimized: bool,
    pub minimized: bool,
    pub closed: bool,
    pub show_full_account_name: bool,
    pub show_history_all_procs: bool,
    pub group_by_type: bool,
    pub groups_expanded: bool,
    pub value_display_mode: ValueDisplayMode,
    pub update_speed: UpdateSpeed,
    pub perf_logical_processors: bool,
    pub show_kernel_times: bool,
    pub perf_summary_view: bool,
    pub refresh_count: u32,

    // Live data backing the 7 tabs
    pub processes: Vec<Win10ProcessEntry>,
    pub selected_process_index: Option<usize>,
    pub sort_column: Win10ProcessSortColumn,
    pub sort_ascending: bool,
    pub column_widths: [i32; 6], // [Status, CPU, Memory, Disk, Network, GPU]
    pub resizing_col: Option<(usize, i32, i32)>,
    pub hovered_tab: Option<Win10TaskMgrTab>,
    pub hovered_row: Option<usize>,
    pub hovered_col: Option<usize>,
    pub hovered_perf_device: Option<usize>,
    pub perf_devices: Vec<PerfSidebarDevice>,
    pub selected_perf_device: usize,
    pub app_history: Vec<AppHistoryEntry>,
    pub startup_apps: Vec<StartupEntry>,
    pub selected_startup_index: Option<usize>,
    pub users: Vec<UserSessionEntry>,
    pub selected_user_index: Option<usize>,
    pub services: Vec<ServiceEntry>,
    pub selected_service_index: Option<usize>,
    pub last_bios_time_tenths: u32,
    pub uptime_seconds: u64,

    pub events: Vec<Win10TaskMgrEvent>,
}

impl Default for Win10TaskMgrRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win10TaskMgrRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0020_0000;
    pub const SIMPLE_BASE_HWND: u32 = 0x0020_8000;

    /// Instantiates Windows 10 Task Manager in More details (7-tab) mode using
    /// `RecompDialogTree::from_spec` in exact DLGTEMPLATE HWND order.
    pub fn new() -> Self {
        let main_dialog = RecompDialogTree::from_spec(
            &DLG_MAINWND,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::SEGOE_UI_9,
        );
        let active_tab = Win10TaskMgrTab::Processes;
        let active_page = RecompDialogTree::from_spec(
            active_tab.dialog_spec(),
            active_tab.base_hwnd(),
            DialogBaseUnits::SEGOE_UI_9,
        );

        let processes = vec![
            Win10ProcessEntry {
                pid: 4120,
                name: "Microsoft Edge".to_string(),
                image_name: "msedge.exe".to_string(),
                group: ProcessGroup::App,
                status: String::new(),
                user: "vida".to_string(),
                cpu_pct: 12,
                mem_mb: 642,
                disk_mb_s: 1.4,
                net_mbps: 2.8,
                gpu_pct: 6,
                priority: PriorityClass::Normal,
                affinity_mask: 0xFF,
                description: "Microsoft Edge".to_string(),
            },
            Win10ProcessEntry {
                pid: 3184,
                name: "Windows Explorer".to_string(),
                image_name: "explorer.exe".to_string(),
                group: ProcessGroup::App,
                status: String::new(),
                user: "vida".to_string(),
                cpu_pct: 2,
                mem_mb: 118,
                disk_mb_s: 0.2,
                net_mbps: 0.0,
                gpu_pct: 2,
                priority: PriorityClass::Normal,
                affinity_mask: 0xFF,
                description: "Windows Explorer".to_string(),
            },
            Win10ProcessEntry {
                pid: 5012,
                name: "Task Manager".to_string(),
                image_name: "Taskmgr.exe".to_string(),
                group: ProcessGroup::App,
                status: String::new(),
                user: "vida".to_string(),
                cpu_pct: 1,
                mem_mb: 44,
                disk_mb_s: 0.0,
                net_mbps: 0.0,
                gpu_pct: 1,
                priority: PriorityClass::High,
                affinity_mask: 0xFF,
                description: "Task Manager".to_string(),
            },
            Win10ProcessEntry {
                pid: 1844,
                name: "Antimalware Service Executable".to_string(),
                image_name: "MsMpEng.exe".to_string(),
                group: ProcessGroup::Background,
                status: String::new(),
                user: "SYSTEM".to_string(),
                cpu_pct: 4,
                mem_mb: 248,
                disk_mb_s: 3.1,
                net_mbps: 0.1,
                gpu_pct: 0,
                priority: PriorityClass::Normal,
                affinity_mask: 0xFF,
                description: "Antimalware Service Executable".to_string(),
            },
            Win10ProcessEntry {
                pid: 892,
                name: "Desktop Window Manager".to_string(),
                image_name: "dwm.exe".to_string(),
                group: ProcessGroup::Windows,
                status: String::new(),
                user: "DWM-1".to_string(),
                cpu_pct: 3,
                mem_mb: 96,
                disk_mb_s: 0.0,
                net_mbps: 0.0,
                gpu_pct: 4,
                priority: PriorityClass::High,
                affinity_mask: 0xFF,
                description: "Desktop Window Manager".to_string(),
            },
            Win10ProcessEntry {
                pid: 4,
                name: "System".to_string(),
                image_name: "ntoskrnl.exe".to_string(),
                group: ProcessGroup::Windows,
                status: String::new(),
                user: "SYSTEM".to_string(),
                cpu_pct: 1,
                mem_mb: 16,
                disk_mb_s: 0.4,
                net_mbps: 0.0,
                gpu_pct: 0,
                priority: PriorityClass::Normal,
                affinity_mask: 0xFF,
                description: "NT Kernel & System".to_string(),
            },
        ];

        let perf_devices = vec![
            PerfSidebarDevice {
                kind: PerfDeviceKind::Cpu,
                label: "CPU".to_string(),
                subtitle: "AMD Ryzen 9 7950X 16-Core Processor".to_string(),
                headline: "14% 4.50 GHz".to_string(),
                detail_primary: "14%".to_string(),
                history: vec![
                    10, 12, 15, 11, 14, 18, 22, 16, 13, 14, 12, 15, 19, 17, 14, 12, 11, 13, 16, 14,
                ],
            },
            PerfSidebarDevice {
                kind: PerfDeviceKind::Memory,
                label: "Memory".to_string(),
                subtitle: "16.0 GB DDR5".to_string(),
                headline: "6.7/16.0 GB (42%)".to_string(),
                detail_primary: "42%".to_string(),
                history: vec![
                    38, 39, 40, 40, 41, 41, 42, 42, 41, 42, 42, 43, 42, 42, 41, 42, 42, 42, 42, 42,
                ],
            },
            PerfSidebarDevice {
                kind: PerfDeviceKind::Disk,
                label: "Disk 0 (C:)".to_string(),
                subtitle: "NVMe SSD 1 TB".to_string(),
                headline: "3%".to_string(),
                detail_primary: "3%".to_string(),
                history: vec![
                    1, 2, 0, 4, 8, 5, 2, 1, 0, 3, 6, 4, 2, 1, 2, 5, 3, 2, 1, 3,
                ],
            },
            PerfSidebarDevice {
                kind: PerfDeviceKind::Ethernet,
                label: "Ethernet".to_string(),
                subtitle: "Intel(R) I225-V Gigabit".to_string(),
                headline: "S: 0.4 R: 2.8 Mbps".to_string(),
                detail_primary: "3.2 Mbps".to_string(),
                history: vec![
                    2, 4, 6, 5, 8, 12, 9, 4, 3, 5, 7, 6, 4, 3, 5, 8, 6, 4, 3, 4,
                ],
            },
            PerfSidebarDevice {
                kind: PerfDeviceKind::Gpu,
                label: "GPU 0".to_string(),
                subtitle: "Microsoft Basic Render Driver".to_string(),
                headline: "8%".to_string(),
                detail_primary: "8%".to_string(),
                history: vec![
                    5, 6, 7, 8, 10, 9, 7, 6, 8, 9, 11, 8, 7, 6, 8, 9, 8, 7, 8, 8,
                ],
            },
        ];

        let app_history = vec![
            AppHistoryEntry {
                name: "Microsoft Edge".to_string(),
                cpu_time_sec: 842,
                network_mb: 1240,
                metered_mb: 0,
                tile_updates_mb: 4,
            },
            AppHistoryEntry {
                name: "Microsoft Store".to_string(),
                cpu_time_sec: 114,
                network_mb: 312,
                metered_mb: 0,
                tile_updates_mb: 12,
            },
            AppHistoryEntry {
                name: "Settings".to_string(),
                cpu_time_sec: 28,
                network_mb: 6,
                metered_mb: 0,
                tile_updates_mb: 0,
            },
        ];

        let startup_apps = vec![
            StartupEntry {
                name: "Windows Security notification icon".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                enabled: true,
                impact: "Low".to_string(),
            },
            StartupEntry {
                name: "Microsoft OneDrive".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                enabled: true,
                impact: "High".to_string(),
            },
            StartupEntry {
                name: "Cortana".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                enabled: false,
                impact: "None".to_string(),
            },
        ];

        let users = vec![UserSessionEntry {
            user: "vida".to_string(),
            status: "Active".to_string(),
            cpu_pct: 15,
            mem_mb: 804,
            disk_pct: 2,
            net_pct: 1,
        }];

        let services = vec![
            ServiceEntry {
                name: "Dhcp".to_string(),
                pid: Some(1124),
                description: "DHCP Client".to_string(),
                running: true,
                group: "LocalServiceNetworkRestricted".to_string(),
            },
            ServiceEntry {
                name: "Dnscache".to_string(),
                pid: Some(1208),
                description: "DNS Client".to_string(),
                running: true,
                group: "NetworkService".to_string(),
            },
            ServiceEntry {
                name: "Spooler".to_string(),
                pid: None,
                description: "Print Spooler".to_string(),
                running: false,
                group: String::new(),
            },
        ];

        let mut this = Self {
            main_dialog,
            active_page,
            active_tab,
            default_tab: Win10TaskMgrTab::Processes,
            active_menu_id: IDR_MAINMENU,
            fewer_details: false,
            tab_display_rect: PxRect {
                x: 0,
                y: 0,
                w: 0,
                h: 0,
            },
            always_on_top: false,
            minimize_on_use: true,
            hide_when_minimized: false,
            minimized: false,
            closed: false,
            show_full_account_name: false,
            show_history_all_procs: false,
            group_by_type: true,
            groups_expanded: true,
            value_display_mode: ValueDisplayMode::Values,
            update_speed: UpdateSpeed::Normal,
            perf_logical_processors: false,
            show_kernel_times: false,
            perf_summary_view: false,
            refresh_count: 0,
            processes,
            selected_process_index: Some(0),
            sort_column: Win10ProcessSortColumn::Name,
            sort_ascending: true,
            column_widths: [64, 58, 58, 58, 58, 58],
            resizing_col: None,
            hovered_tab: None,
            hovered_row: None,
            hovered_col: None,
            hovered_perf_device: None,
            perf_devices,
            selected_perf_device: 0,
            app_history,
            startup_apps,
            selected_startup_index: Some(0),
            users,
            selected_user_index: Some(0),
            services,
            selected_service_index: Some(0),
            last_bios_time_tenths: 34,
            uptime_seconds: 15_158,
            events: Vec::new(),
        };
        this.wm_initdialog();
        this
    }

    /// Runs `WM_INITDIALOG` layout and initial control text synchronization.
    pub fn wm_initdialog(&mut self) {
        let w = self.main_dialog.client_size.w;
        let h = self.main_dialog.client_size.h;
        self.size_child_page(w, h);
        self.sync_active_page_state();
    }

    /// Mirrors `WM_SIZE`: resizes `IDC_TABS` / footer buttons and repositions the active page.
    pub fn size_child_page(&mut self, width: i32, height: i32) {
        self.main_dialog.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };

        if self.fewer_details {
            let footer_h = 36;
            let pad = 10;
            let avail_w = (width - pad * 2).max(80);
            let more_w = 112.min((avail_w * 56 / 100).max(40));
            let end_w = 86.min((avail_w - more_w - 6).max(36));
            for child in &mut self.main_dialog.children {
                match child.control_id {
                    IDC_SIMPLE_LIST => {
                        child.rect = PxRect {
                            x: pad,
                            y: pad,
                            w: avail_w,
                            h: (height - pad * 2 - footer_h).max(60),
                        };
                    }
                    IDC_DETAILS_TOGGLE => {
                        child.rect = PxRect {
                            x: pad,
                            y: (height - footer_h + 6).max(pad),
                            w: more_w,
                            h: 24,
                        };
                    }
                    IDC_ENDTASK => {
                        child.rect = PxRect {
                            x: (width - pad - end_w).max(pad + more_w + 6),
                            y: (height - footer_h + 6).max(pad),
                            w: end_w,
                            h: 24,
                        };
                    }
                    _ => {}
                }
            }
            self.tab_display_rect = PxRect {
                x: 0,
                y: 0,
                w: 0,
                h: 0,
            };
            return;
        }

        let menubar_h = 22;
        let footer_h = 36;
        let tab_h = (height - menubar_h - footer_h).max(60);

        for child in &mut self.main_dialog.children {
            match child.control_id {
                IDC_TABS => {
                    child.rect = PxRect {
                        x: 0,
                        y: menubar_h,
                        w: width.max(120),
                        h: tab_h,
                    };
                }
                IDC_DETAILS_TOGGLE => {
                    child.rect = PxRect {
                        x: 10,
                        y: (height - footer_h + 6).max(menubar_h + 24),
                        w: 112.min((width - 20).max(48)),
                        h: 24,
                    };
                }
                _ => {}
            }
        }

        let tab_strip_h = 24;
        self.tab_display_rect = PxRect {
            x: 0,
            y: menubar_h + tab_strip_h,
            w: width.max(120),
            h: (tab_h - tab_strip_h).max(40),
        };
        let pw = self.tab_display_rect.w;
        let ph = self.tab_display_rect.h;
        self.active_page.client_size = PxRect {
            x: 0,
            y: 0,
            w: pw,
            h: ph,
        };
        // Responsively reflow active page child controls to fill the resized page rect.
        let list_h = (ph - 34).max(32);
        for child in &mut self.active_page.children {
            match child.control_id {
                IDC_PROCLIST
                | IDC_APPHISTORY_LIST
                | IDC_STARTUP_LIST
                | IDC_USERS_LIST
                | IDC_DETAILS_LIST
                | IDC_SERVICES_LIST => {
                    child.rect = PxRect {
                        x: 6,
                        y: 6,
                        w: (pw - 12).max(40),
                        h: list_h,
                    };
                }
                IDC_ENDTASK | IDC_DETAILS_ENDTASK | IDC_STARTUP_TOGGLE | IDC_DISCONNECT => {
                    let bw = 84.min((pw - 16).max(40));
                    child.rect = PxRect {
                        x: (pw - bw - 10).max(8),
                        y: (ph - 24).max(4),
                        w: bw,
                        h: 20,
                    };
                }
                IDC_OPEN_RESMON | IDC_OPEN_SERVICES | IDC_DELETE_HISTORY => {
                    let bw = 136.min((pw - 16).max(48));
                    child.rect = PxRect {
                        x: (pw - bw - 10).max(8),
                        y: (ph - 24).max(4),
                        w: bw,
                        h: 20,
                    };
                }
                _ => {}
            }
        }
    }

    /// Switches between Fewer details (`IDD_SIMPLE_VIEW`) and More details (`IDD_MAINWND` + 7 tabs).
    pub fn set_fewer_details(&mut self, fewer: bool) {
        if self.fewer_details == fewer {
            return;
        }
        self.fewer_details = fewer;
        let cur_w = self.main_dialog.client_size.w;
        let cur_h = self.main_dialog.client_size.h;
        if fewer {
            self.main_dialog = RecompDialogTree::from_spec(
                &DLG_SIMPLE_VIEW,
                Self::SIMPLE_BASE_HWND,
                DialogBaseUnits::SEGOE_UI_9,
            );
            self.size_child_page(
                self.main_dialog.client_size.w.min(cur_w.max(360)),
                self.main_dialog.client_size.h.min(cur_h.max(320)),
            );
        } else {
            self.main_dialog = RecompDialogTree::from_spec(
                &DLG_MAINWND,
                Self::MAIN_BASE_HWND,
                DialogBaseUnits::SEGOE_UI_9,
            );
            self.active_page = RecompDialogTree::from_spec(
                self.active_tab.dialog_spec(),
                self.active_tab.base_hwnd(),
                DialogBaseUnits::SEGOE_UI_9,
            );
            self.size_child_page(
                self.main_dialog.client_size.w.max(cur_w),
                self.main_dialog.client_size.h.max(cur_h),
            );
        }
        self.sync_active_page_state();
    }

    /// Switches the active tab in response to `TCN_SELCHANGE` on `IDC_TABS`.
    pub fn on_tcn_selchange(&mut self, new_index: usize) -> bool {
        let Some(new_tab) = Win10TaskMgrTab::from_index(new_index) else {
            return false;
        };
        if self.fewer_details {
            self.set_fewer_details(false);
        }
        self.active_tab = new_tab;
        self.active_page = RecompDialogTree::from_spec(
            new_tab.dialog_spec(),
            new_tab.base_hwnd(),
            DialogBaseUnits::SEGOE_UI_9,
        );
        let w = self.main_dialog.client_size.w;
        let h = self.main_dialog.client_size.h;
        self.size_child_page(w, h);
        self.sync_active_page_state();
        true
    }

    /// Selects a device in the Performance tab sparkline sidebar (`LVN_ITEMCHANGED`).
    pub fn select_perf_device(&mut self, index: usize) -> bool {
        if index >= self.perf_devices.len() {
            return false;
        }
        self.selected_perf_device = index;
        self.sync_perf_controls();
        true
    }

    /// Aggregate resource totals shown in the Processes tab heatmap column headers.
    pub fn aggregate_totals(&self) -> (u8, u8, u8, u8, u8) {
        let cpu: u32 = self.processes.iter().map(|p| p.cpu_pct as u32).sum();
        let mem_mb: u32 = self.processes.iter().map(|p| p.mem_mb).sum();
        let mem_pct = ((mem_mb * 100) / 16_384).min(100) as u8;
        let disk_sum: f32 = self.processes.iter().map(|p| p.disk_mb_s).sum();
        let disk_pct = (disk_sum * 10.0).min(100.0) as u8;
        let net_sum: f32 = self.processes.iter().map(|p| p.net_mbps).sum();
        let net_pct = (net_sum * 4.0).min(100.0) as u8;
        let gpu: u32 = self.processes.iter().map(|p| p.gpu_pct as u32).sum();
        (
            cpu.min(100) as u8,
            mem_pct,
            disk_pct,
            net_pct,
            gpu.min(100) as u8,
        )
    }

    /// Syncs dynamic text and button labels on the active page or simple view.
    pub fn sync_active_page_state(&mut self) {
        if self.fewer_details {
            let apps = self
                .processes
                .iter()
                .filter(|p| p.group == ProcessGroup::App)
                .map(|p| p.name.as_str())
                .collect::<Vec<_>>()
                .join(" | ");
            self.main_dialog.set_dlg_item_text(IDC_SIMPLE_LIST, apps);
            self.main_dialog
                .set_dlg_item_text(IDC_DETAILS_TOGGLE, "More details");
            return;
        }

        self.main_dialog
            .set_dlg_item_text(IDC_DETAILS_TOGGLE, "Fewer details");

        match self.active_tab {
            Win10TaskMgrTab::Processes => {
                let summary = self
                    .processes
                    .iter()
                    .map(|p| format!("{} ({}% CPU, {} MB)", p.name, p.cpu_pct, p.mem_mb))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_PROCLIST, summary);
            }
            Win10TaskMgrTab::Performance => {
                self.sync_perf_controls();
            }
            Win10TaskMgrTab::AppHistory => {
                let summary = self
                    .app_history
                    .iter()
                    .map(|a| format!("{} ({}s, {} MB)", a.name, a.cpu_time_sec, a.network_mb))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page
                    .set_dlg_item_text(IDC_APPHISTORY_LIST, summary);
            }
            Win10TaskMgrTab::Startup => {
                self.active_page.set_dlg_item_text(
                    IDC_BIOS_TIME,
                    format!(
                        "Last BIOS time: {}.{} seconds",
                        self.last_bios_time_tenths / 10,
                        self.last_bios_time_tenths % 10
                    ),
                );
                let summary = self
                    .startup_apps
                    .iter()
                    .map(|s| {
                        let st = if s.enabled { "Enabled" } else { "Disabled" };
                        format!("{} [{}]", s.name, st)
                    })
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page
                    .set_dlg_item_text(IDC_STARTUP_LIST, summary);
                let toggle_label = self
                    .selected_startup_index
                    .and_then(|i| self.startup_apps.get(i))
                    .map(|s| if s.enabled { "&Disable" } else { "&Enable" })
                    .unwrap_or("&Disable");
                self.active_page
                    .set_dlg_item_text(IDC_STARTUP_TOGGLE, toggle_label);
            }
            Win10TaskMgrTab::Users => {
                let summary = self
                    .users
                    .iter()
                    .map(|u| format!("{} [{}]", u.user, u.status))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_USERS_LIST, summary);
            }
            Win10TaskMgrTab::Details => {
                let summary = self
                    .processes
                    .iter()
                    .map(|p| format!("{} (PID {})", p.image_name, p.pid))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page
                    .set_dlg_item_text(IDC_DETAILS_LIST, summary);
            }
            Win10TaskMgrTab::Services => {
                let summary = self
                    .services
                    .iter()
                    .map(|s| {
                        let st = if s.running { "Running" } else { "Stopped" };
                        format!("{} [{}]", s.name, st)
                    })
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page
                    .set_dlg_item_text(IDC_SERVICES_LIST, summary);
            }
        }
    }

    /// Updates `IDD_PERFORMANCE_PAGE` static `HWND`s for the selected sidebar device.
    pub fn sync_perf_controls(&mut self) {
        if self.fewer_details || self.active_page.dialog_res_id != IDD_PERFORMANCE_PAGE {
            return;
        }
        let Some(dev) = self.perf_devices.get(self.selected_perf_device).cloned() else {
            return;
        };
        self.active_page
            .set_dlg_item_text(IDC_PERF_TITLE, dev.label);
        self.active_page
            .set_dlg_item_text(IDC_PERF_SUBTITLE, dev.subtitle);
        self.active_page
            .set_dlg_item_text(IDC_PERF_UTIL_VAL, dev.detail_primary);
        self.active_page
            .set_dlg_item_text(IDC_PERF_PROCS_VAL, self.processes.len().to_string());
        let hours = self.uptime_seconds / 3600;
        let mins = (self.uptime_seconds % 3600) / 60;
        let secs = self.uptime_seconds % 60;
        self.active_page.set_dlg_item_text(
            IDC_PERF_UPTIME_VAL,
            format!("0:{hours:02}:{mins:02}:{secs:02}"),
        );
    }

    fn end_selected_process(&mut self, tree: bool) -> bool {
        let Some(idx) = self.selected_process_index else {
            return false;
        };
        if idx >= self.processes.len() {
            return false;
        }
        let removed = self.processes.remove(idx);
        self.selected_process_index = if self.processes.is_empty() {
            None
        } else {
            Some(idx.min(self.processes.len() - 1))
        };
        if tree {
            self.events.push(Win10TaskMgrEvent::EndProcessTree(removed.pid));
        } else {
            self.events.push(Win10TaskMgrEvent::EndProcess(removed.pid));
        }
        self.sync_active_page_state();
        true
    }

    fn set_selected_priority(&mut self, priority: PriorityClass) -> bool {
        let Some(idx) = self.selected_process_index else {
            return false;
        };
        let Some(proc_entry) = self.processes.get_mut(idx) else {
            return false;
        };
        proc_entry.priority = priority;
        let pid = proc_entry.pid;
        self.events
            .push(Win10TaskMgrEvent::PriorityChanged(pid, priority));
        true
    }

    fn set_selected_startup(&mut self, enabled: Option<bool>) -> bool {
        let Some(idx) = self.selected_startup_index else {
            return false;
        };
        let Some(item) = self.startup_apps.get_mut(idx) else {
            return false;
        };
        item.enabled = enabled.unwrap_or(!item.enabled);
        let name = item.name.clone();
        let state = item.enabled;
        self.events
            .push(Win10TaskMgrEvent::StartupToggled(name, state));
        self.sync_active_page_state();
        true
    }

    fn set_selected_service(&mut self, running: bool) -> bool {
        let Some(idx) = self.selected_service_index else {
            return false;
        };
        let Some(svc) = self.services.get_mut(idx) else {
            return false;
        };
        svc.running = running;
        if !running {
            svc.pid = None;
        } else if svc.pid.is_none() {
            svc.pid = Some(2400 + idx as u32 * 16);
        }
        let name = svc.name.clone();
        self.events
            .push(Win10TaskMgrEvent::ServiceStateChanged(name, running));
        self.sync_active_page_state();
        true
    }

    /// Handles `WM_COMMAND` for menus, accelerators, and child control buttons.
    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            IDM_RUN => {
                self.events.push(Win10TaskMgrEvent::RunNewTask);
                true
            }
            IDM_EXIT => {
                self.closed = true;
                self.events.push(Win10TaskMgrEvent::ExitRequested);
                true
            }
            IDM_RESTORE => {
                self.minimized = false;
                true
            }
            IDM_ALWAYSONTOP => {
                self.always_on_top = !self.always_on_top;
                true
            }
            IDM_MINIMIZEONUSE => {
                self.minimize_on_use = !self.minimize_on_use;
                true
            }
            IDM_HIDEWHENMIN => {
                self.hide_when_minimized = !self.hide_when_minimized;
                true
            }
            IDM_FULL_ACCOUNT_NAME => {
                self.show_full_account_name = !self.show_full_account_name;
                true
            }
            IDM_HISTORY_ALL_PROCS => {
                self.show_history_all_procs = !self.show_history_all_procs;
                true
            }
            IDM_DEFAULT_TAB_PROCESSES => {
                self.default_tab = Win10TaskMgrTab::Processes;
                true
            }
            IDM_DEFAULT_TAB_PERFORMANCE => {
                self.default_tab = Win10TaskMgrTab::Performance;
                true
            }
            IDM_DEFAULT_TAB_APPHISTORY => {
                self.default_tab = Win10TaskMgrTab::AppHistory;
                true
            }
            IDM_DEFAULT_TAB_STARTUP => {
                self.default_tab = Win10TaskMgrTab::Startup;
                true
            }
            IDM_DEFAULT_TAB_USERS => {
                self.default_tab = Win10TaskMgrTab::Users;
                true
            }
            IDM_DEFAULT_TAB_DETAILS => {
                self.default_tab = Win10TaskMgrTab::Details;
                true
            }
            IDM_DEFAULT_TAB_SERVICES => {
                self.default_tab = Win10TaskMgrTab::Services;
                true
            }
            IDM_HIGH => {
                self.update_speed = UpdateSpeed::High;
                true
            }
            IDM_NORMAL => {
                self.update_speed = UpdateSpeed::Normal;
                true
            }
            IDM_LOW => {
                self.update_speed = UpdateSpeed::Low;
                true
            }
            IDM_PAUSED => {
                self.update_speed = UpdateSpeed::Paused;
                true
            }
            IDM_REFRESH => {
                self.refresh_count += 1;
                self.uptime_seconds += 1;
                let tick = self.refresh_count as usize;
                for (i, dev) in self.perf_devices.iter_mut().enumerate() {
                    let wave = (((tick + i * 3) % 7) as i16) - 3;
                    let base = dev.history.last().copied().unwrap_or(18) as i16;
                    let delta = if wave == 0 { 2 } else { wave };
                    let next = (base + delta).clamp(1, 98) as u8;
                    if dev.history.len() >= 60 {
                        dev.history.remove(0);
                    }
                    dev.history.push(next);
                }
                self.sync_active_page_state();
                self.events.push(Win10TaskMgrEvent::RefreshRequested);
                true
            }
            IDM_GROUP_BY_TYPE => {
                self.group_by_type = !self.group_by_type;
                true
            }
            IDM_EXPAND_ALL => {
                self.groups_expanded = true;
                true
            }
            IDM_COLLAPSE_ALL => {
                self.groups_expanded = false;
                true
            }
            IDM_SHOW_VALUES => {
                self.value_display_mode = ValueDisplayMode::Values;
                true
            }
            IDM_SHOW_PERCENTS => {
                self.value_display_mode = ValueDisplayMode::Percents;
                true
            }
            IDM_NEXTTAB => {
                let next = (self.active_tab.index() + 1) % Win10TaskMgrTab::ALL.len();
                self.on_tcn_selchange(next)
            }
            IDM_PREVTAB => {
                let len = Win10TaskMgrTab::ALL.len();
                let prev = (self.active_tab.index() + len - 1) % len;
                self.on_tcn_selchange(prev)
            }
            IDM_TOGGLE_DETAILS => {
                self.set_fewer_details(!self.fewer_details);
                true
            }
            IDM_PERF_OVERALL => {
                self.perf_logical_processors = false;
                true
            }
            IDM_PERF_LOGICAL_PROCS => {
                self.perf_logical_processors = true;
                true
            }
            IDM_KERNELTIMES => {
                self.show_kernel_times = !self.show_kernel_times;
                true
            }
            IDM_PERF_SUMMARY_VIEW => {
                self.perf_summary_view = !self.perf_summary_view;
                true
            }
            IDM_PERF_COPY => {
                self.events.push(Win10TaskMgrEvent::CopyPerfSummary);
                true
            }
            IDM_PROC_GOTO_DETAILS => self.on_tcn_selchange(Win10TaskMgrTab::Details.index()),
            IDM_PROC_GOTO_SERVICES => self.on_tcn_selchange(Win10TaskMgrTab::Services.index()),
            IDM_PRIORITY_REALTIME => self.set_selected_priority(PriorityClass::Realtime),
            IDM_PRIORITY_HIGH => self.set_selected_priority(PriorityClass::High),
            IDM_PRIORITY_ABOVE_NORMAL => self.set_selected_priority(PriorityClass::AboveNormal),
            IDM_PRIORITY_NORMAL => self.set_selected_priority(PriorityClass::Normal),
            IDM_PRIORITY_BELOW_NORMAL => self.set_selected_priority(PriorityClass::BelowNormal),
            IDM_PRIORITY_LOW => self.set_selected_priority(PriorityClass::Low),
            IDM_STARTUP_ENABLE => self.set_selected_startup(Some(true)),
            IDM_STARTUP_DISABLE => self.set_selected_startup(Some(false)),
            IDM_SVC_START => self.set_selected_service(true),
            IDM_SVC_STOP => self.set_selected_service(false),
            IDM_SVC_RESTART => {
                let _ = self.set_selected_service(false);
                self.set_selected_service(true)
            }
            IDM_SVC_OPEN_MSC => {
                self.events.push(Win10TaskMgrEvent::OpenServicesMsc);
                true
            }
            IDM_ENDTASK => self.end_selected_process(false),
            IDM_ENDPROCESSTREE => self.end_selected_process(true),
            c if c == IDC_DETAILS_TOGGLE as u16 => {
                self.set_fewer_details(!self.fewer_details);
                true
            }
            c if c == IDC_ENDTASK as u16 || c == IDC_DETAILS_ENDTASK as u16 => {
                self.end_selected_process(false)
            }
            c if c == IDC_OPEN_RESMON as u16 => {
                self.events.push(Win10TaskMgrEvent::OpenResourceMonitor);
                true
            }
            c if c == IDC_DELETE_HISTORY as u16 => {
                self.app_history.clear();
                self.events.push(Win10TaskMgrEvent::HistoryDeleted);
                self.sync_active_page_state();
                true
            }
            c if c == IDC_STARTUP_TOGGLE as u16 => self.set_selected_startup(None),
            c if c == IDC_OPEN_SERVICES as u16 => {
                self.events.push(Win10TaskMgrEvent::OpenServicesMsc);
                true
            }
            c if c == IDC_DISCONNECT as u16 => {
                if let Some(idx) = self.selected_user_index {
                    if let Some(u) = self.users.get_mut(idx) {
                        u.status = "Disconnected".to_string();
                        self.events
                            .push(Win10TaskMgrEvent::DisconnectUser(u.user.clone()));
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            _ => false,
        }
    }

    /// Handles `WM_NOTIFY` (`TCN_SELCHANGE` on `IDC_TABS`, `LVN_ITEMCHANGED` on `IDC_PERF_SIDEBAR`).
    pub fn wm_notify(&mut self, control_id: u32, code: u32, item_index: usize) -> bool {
        if control_id == IDC_TABS && code == TCN_SELCHANGE {
            return self.on_tcn_selchange(item_index);
        }
        if control_id == IDC_PERF_SIDEBAR && code == LVN_ITEMCHANGED {
            return self.select_perf_device(item_index);
        }
        false
    }

    /// Sorts `self.processes` by `col`, toggling direction on repeated clicks and preserving
    /// the selected PID.
    pub fn sort_processes_by(&mut self, col: Win10ProcessSortColumn) {
        let selected_pid = self
            .selected_process_index
            .and_then(|idx| self.processes.get(idx))
            .map(|p| p.pid);
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            self.sort_ascending = matches!(
                col,
                Win10ProcessSortColumn::Name | Win10ProcessSortColumn::Status
            );
        }
        let asc = self.sort_ascending;
        self.processes.sort_by(|a, b| {
            let ord = match col {
                Win10ProcessSortColumn::Name => {
                    a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase())
                }
                Win10ProcessSortColumn::Status => {
                    let sa = if a.status.is_empty() { "running" } else { &a.status };
                    let sb = if b.status.is_empty() { "running" } else { &b.status };
                    sa.to_ascii_lowercase().cmp(&sb.to_ascii_lowercase())
                }
                Win10ProcessSortColumn::Cpu => a.cpu_pct.cmp(&b.cpu_pct),
                Win10ProcessSortColumn::Memory => a.mem_mb.cmp(&b.mem_mb),
                Win10ProcessSortColumn::Disk => a
                    .disk_mb_s
                    .partial_cmp(&b.disk_mb_s)
                    .unwrap_or(std::cmp::Ordering::Equal),
                Win10ProcessSortColumn::Network => a
                    .net_mbps
                    .partial_cmp(&b.net_mbps)
                    .unwrap_or(std::cmp::Ordering::Equal),
                Win10ProcessSortColumn::Gpu => a.gpu_pct.cmp(&b.gpu_pct),
            };
            let primary = if asc { ord } else { ord.reverse() };
            primary.then_with(|| a.pid.cmp(&b.pid))
        });
        if let Some(pid) = selected_pid {
            self.selected_process_index = self.processes.iter().position(|p| p.pid == pid);
        }
        self.sync_active_page_state();
    }

    /// Resizes a right-side column (`0=Status, 1=CPU, 2=Memory, 3=Disk, 4=Network, 5=GPU`).
    pub fn resize_column(&mut self, col_idx: usize, width: i32) -> i32 {
        if col_idx >= self.column_widths.len() {
            return 0;
        }
        let clamped = width.clamp(32, 220);
        self.column_widths[col_idx] = clamped;
        clamped
    }

    /// Computes contiguous non-overlapping column rectangles for the Win10 Processes table:
    /// `[Name, Status, CPU, Memory, Disk, Network, GPU]`.
    fn process_column_rects(&self, pr: PxRect) -> [(Win10ProcessSortColumn, PxRect); 7] {
        let hdr_y = pr.y + 6;
        let left_x = pr.x + 6;
        let right_x = (pr.x + pr.w - 10).max(left_x + 70);
        let total_w = (right_x - left_x).max(70);
        let min_name_w = (total_w / 4).clamp(40, 120);
        let fixed_sum: i32 = self.column_widths.iter().sum();
        let scale = if fixed_sum + min_name_w > total_w {
            (total_w - min_name_w).max(60) as f32 / fixed_sum.max(1) as f32
        } else {
            1.0
        };
        let mut cw = [0i32; 6];
        for i in 0..6 {
            cw[i] = ((self.column_widths[i] as f32 * scale).round() as i32).max(16);
        }
        let used_right: i32 = cw.iter().sum();
        let name_w = (total_w - used_right).max(16);
        let kinds = [
            Win10ProcessSortColumn::Name,
            Win10ProcessSortColumn::Status,
            Win10ProcessSortColumn::Cpu,
            Win10ProcessSortColumn::Memory,
            Win10ProcessSortColumn::Disk,
            Win10ProcessSortColumn::Network,
            Win10ProcessSortColumn::Gpu,
        ];
        let mut out = [(Win10ProcessSortColumn::Name, PxRect { x: 0, y: 0, w: 0, h: 0 }); 7];
        let mut cx = left_x;
        for (idx, &kind) in kinds.iter().enumerate() {
            let w = if idx == 0 {
                name_w
            } else if idx == 6 {
                (right_x - cx).max(12)
            } else {
                cw[idx - 1].min((right_x - cx - (6 - idx as i32) * 12).max(12))
            };
            out[idx] = (
                kind,
                PxRect {
                    x: cx,
                    y: hdr_y,
                    w,
                    h: 24,
                },
            );
            cx += w;
        }
        out
    }

    fn tab_rects(&self) -> Vec<(Win10TaskMgrTab, PxRect)> {
        let total_w = (self.main_dialog.client_size.w - 8).max(120);
        let raw: Vec<i32> = Win10TaskMgrTab::ALL
            .iter()
            .map(|t| (t.title().len() as i32 * 6 + 16).max(56))
            .collect();
        let gaps = 2 * (Win10TaskMgrTab::ALL.len().saturating_sub(1) as i32);
        let raw_sum: i32 = raw.iter().sum::<i32>() + gaps;
        let scale = if raw_sum > total_w {
            (total_w - gaps).max(112) as f32 / raw.iter().sum::<i32>().max(1) as f32
        } else {
            1.0
        };
        let mut tx = 4;
        let mut out = Vec::with_capacity(Win10TaskMgrTab::ALL.len());
        for (i, &tab) in Win10TaskMgrTab::ALL.iter().enumerate() {
            let tw = ((raw[i] as f32 * scale).floor() as i32).max(24);
            let clamped = if i + 1 == Win10TaskMgrTab::ALL.len() {
                tw.min((self.main_dialog.client_size.w - 4 - tx).max(20))
            } else {
                tw
            };
            out.push((
                tab,
                PxRect {
                    x: tx,
                    y: 24,
                    w: clamped,
                    h: 22,
                },
            ));
            tx += clamped + 2;
        }
        out
    }

    fn end_task_button_rect(&self, pr: PxRect) -> PxRect {
        let bw = 84.min((pr.w - 16).max(40));
        PxRect {
            x: (pr.x + pr.w - bw - 10).max(pr.x + 8),
            y: (pr.y + pr.h - 24).max(pr.y + 4),
            w: bw,
            h: 20,
        }
    }

    fn handle_mouse_move(&mut self, x: i32, y: i32) -> bool {
        if let Some((col_idx, start_x, orig_w)) = self.resizing_col {
            self.resize_column(col_idx, orig_w + (x - start_x));
            return true;
        }
        let next_tab = if !self.fewer_details {
            self.tab_rects()
                .into_iter()
                .find(|(_, r)| pt_in_rect(x, y, *r))
                .map(|(t, _)| t)
        } else {
            None
        };
        let pr = self.tab_display_rect;
        let mut next_col = None;
        let mut next_row = None;
        let mut next_perf = None;
        if !self.fewer_details && pr.w > 0 && pr.h > 0 {
            match self.active_tab {
                Win10TaskMgrTab::Processes => {
                    let cols = self.process_column_rects(pr);
                    for (i, (_, cr)) in cols.iter().enumerate() {
                        if pt_in_rect(x, y, *cr) {
                            next_col = Some(i);
                            break;
                        }
                    }
                    let rows_top = pr.y + 32;
                    if y >= rows_top && y < pr.y + pr.h - 26 && x >= pr.x + 6 && x < pr.x + pr.w - 6 {
                        let row_idx = ((y - rows_top) / 21) as usize;
                        if row_idx < self.processes.len() {
                            next_row = Some(row_idx);
                        }
                    }
                }
                Win10TaskMgrTab::Performance => {
                    let side_w = 180.min(pr.w / 3).max(110);
                    if x >= pr.x + 8 && x < pr.x + side_w - 4 && y >= pr.y + 8 {
                        let idx = ((y - (pr.y + 8)) / 44) as usize;
                        if idx < self.perf_devices.len() {
                            next_perf = Some(idx);
                        }
                    }
                }
                _ => {}
            }
        }
        let changed = self.hovered_tab != next_tab
            || self.hovered_col != next_col
            || self.hovered_row != next_row
            || self.hovered_perf_device != next_perf;
        self.hovered_tab = next_tab;
        self.hovered_col = next_col;
        self.hovered_row = next_row;
        self.hovered_perf_device = next_perf;
        changed
    }

    fn handle_left_click(&mut self, x: i32, y: i32) -> bool {
        // 1. Main dialog footer buttons (Fewer/More details, and End task in simple view)
        let main_btn = self.main_dialog.children.iter().find_map(|c| {
            if matches!(c.control_id, IDC_DETAILS_TOGGLE | IDC_ENDTASK) && pt_in_rect(x, y, c.rect) {
                return Some(c.control_id as u16);
            }
            None
        });
        if let Some(cid) = main_btn {
            return self.wm_command(cid);
        }

        // 2. Simple (Fewer details) view app row selection
        if self.fewer_details {
            let app_count = self
                .processes
                .iter()
                .filter(|p| p.group == ProcessGroup::App)
                .count();
            if y >= 18 && x >= 14 {
                let row = ((y - 18) / 24) as usize;
                if row < app_count {
                    self.selected_process_index = Some(row);
                    self.sync_active_page_state();
                    return true;
                }
            }
            return false;
        }

        // 3. Top menu bar ("File" triggers Run new task)
        if (0..22).contains(&y) && (4..42).contains(&x) {
            return self.wm_command(IDM_RUN);
        }

        // 4. 7-tab strip at y = 22..46
        if (22..46).contains(&y) {
            for (tab, rect) in self.tab_rects() {
                if x >= rect.x && x < rect.x + rect.w {
                    return self.on_tcn_selchange(tab.index());
                }
            }
        }

        let pr = self.tab_display_rect;
        if pr.w <= 0 || pr.h <= 0 {
            return false;
        }

        match self.active_tab {
            Win10TaskMgrTab::Processes => {
                let end_btn = self.end_task_button_rect(pr);
                if pt_in_rect(x, y, end_btn) {
                    return self.end_selected_process(false);
                }
                let cols = self.process_column_rects(pr);
                let hdr_y = pr.y + 6;
                // Column header click -> sort or divider drag
                if y >= hdr_y && y < hdr_y + 24 {
                    for (idx, &(kind, cr)) in cols.iter().enumerate() {
                        if idx > 0 && idx < 6 && (cr.x + cr.w - x).abs() <= 3 {
                            self.resizing_col = Some((idx - 1, x, self.column_widths[idx - 1]));
                            return true;
                        }
                        if pt_in_rect(x, y, cr) {
                            self.sort_processes_by(kind);
                            return true;
                        }
                    }
                }
                // Process row click -> select
                let rows_top = hdr_y + 26;
                if y >= rows_top && y < pr.y + pr.h - 26 && x >= pr.x + 6 && x < pr.x + pr.w - 6 {
                    let row_idx = ((y - rows_top) / 21) as usize;
                    if row_idx < self.processes.len() {
                        self.selected_process_index = Some(row_idx);
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            Win10TaskMgrTab::Performance => {
                let side_w = 180.min(pr.w / 3).max(110);
                if x >= pr.x + 8 && x < pr.x + side_w - 4 && y >= pr.y + 8 {
                    let idx = ((y - (pr.y + 8)) / 44) as usize;
                    if idx < self.perf_devices.len() {
                        return self.select_perf_device(idx);
                    }
                }
                self.click_active_page_button(x, y, pr)
            }
            Win10TaskMgrTab::Startup => {
                let rows_top = pr.y + 30;
                if y >= rows_top && y < pr.y + pr.h - 28 {
                    let row = ((y - rows_top) / 20) as usize;
                    if row < self.startup_apps.len() {
                        self.selected_startup_index = Some(row);
                        self.sync_active_page_state();
                        return true;
                    }
                }
                self.click_active_page_button(x, y, pr)
            }
            Win10TaskMgrTab::Users => {
                let rows_top = pr.y + 30;
                if y >= rows_top && y < pr.y + pr.h - 28 {
                    let row = ((y - rows_top) / 20) as usize;
                    if row < self.users.len() {
                        self.selected_user_index = Some(row);
                        self.sync_active_page_state();
                        return true;
                    }
                }
                self.click_active_page_button(x, y, pr)
            }
            Win10TaskMgrTab::Details => {
                let rows_top = pr.y + 30;
                if y >= rows_top && y < pr.y + pr.h - 28 {
                    let row = ((y - rows_top) / 20) as usize;
                    if row < self.processes.len() {
                        self.selected_process_index = Some(row);
                        self.sync_active_page_state();
                        return true;
                    }
                }
                self.click_active_page_button(x, y, pr)
            }
            Win10TaskMgrTab::Services => {
                let rows_top = pr.y + 30;
                if y >= rows_top && y < pr.y + pr.h - 28 {
                    let row = ((y - rows_top) / 20) as usize;
                    if row < self.services.len() {
                        self.selected_service_index = Some(row);
                        self.sync_active_page_state();
                        return true;
                    }
                }
                self.click_active_page_button(x, y, pr)
            }
            Win10TaskMgrTab::AppHistory => self.click_active_page_button(x, y, pr),
        }
    }

    fn click_active_page_button(&mut self, x: i32, y: i32, pr: PxRect) -> bool {
        let clicked = self.active_page.children.iter().find_map(|c| {
            if c.class_name == "BUTTON" && c.visible && c.enabled {
                let r = PxRect {
                    x: pr.x + c.rect.x,
                    y: pr.y + c.rect.y,
                    w: c.rect.w,
                    h: c.rect.h,
                };
                if pt_in_rect(x, y, r) {
                    return Some(c.control_id as u16);
                }
            }
            None
        });
        if let Some(cid) = clicked {
            self.wm_command(cid)
        } else {
            false
        }
    }

    fn handle_key_down(&mut self, vk: u32) -> bool {
        match vk {
            0x26 => {
                // VK_UP
                if let Some(idx) = self.selected_process_index {
                    if idx > 0 {
                        self.selected_process_index = Some(idx - 1);
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            0x28 => {
                // VK_DOWN
                if let Some(idx) = self.selected_process_index {
                    if idx + 1 < self.processes.len() {
                        self.selected_process_index = Some(idx + 1);
                        self.sync_active_page_state();
                        return true;
                    }
                } else if !self.processes.is_empty() {
                    self.selected_process_index = Some(0);
                    self.sync_active_page_state();
                    return true;
                }
                false
            }
            0x2E => self.end_selected_process(false), // VK_DELETE
            0x74 => self.wm_command(IDM_REFRESH),     // VK_F5
            _ => false,
        }
    }

    /// Unified Win32 dialog procedure dispatcher.
    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_INITDIALOG => {
                self.wm_initdialog();
                true
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i16 as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.size_child_page(width, height);
                true
            }
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                self.wm_command(cmd_id)
            }
            WM_NOTIFY => {
                let code = if wparam == IDC_PERF_SIDEBAR {
                    LVN_ITEMCHANGED
                } else {
                    TCN_SELCHANGE
                };
                self.wm_notify(wparam, code, lparam as usize)
            }
            WM_TIMER => {
                if self.update_speed != UpdateSpeed::Paused {
                    self.wm_command(IDM_REFRESH)
                } else {
                    false
                }
            }
            WM_MOUSEMOVE => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_mouse_move(x, y)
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
            WM_KEYDOWN => self.handle_key_down(wparam),
            WM_CLOSE => self.wm_command(IDM_EXIT),
            _ => false,
        }
    }

    /// Looks up a keystroke in `ACCEL_MAIN` and dispatches its `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    /// Renders Windows 10 Task Manager (menu bar, 7-tab strip, active page, heatmap cells,
    /// Performance sparkline sidebar, and Fewer/More details footer) to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = [0xFF, 0xFF, 0xFF, 0xFF];
        let mut frame = self.main_dialog.render_rgba32(width, height, bg);
        let w = width as usize;
        let h = height as usize;

        if self.fewer_details {
            self.render_simple_rows(&mut frame, w, h);
            return frame;
        }

        // Top menu bar: File | Options | View
        blit_fill(
            &mut frame,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: 22,
            },
            [0xF5, 0xF6, 0xF7, 0xFF],
        );
        let mut mx = 8;
        for label in ["File", "Options", "View"] {
            draw_text_rgba32(
                &mut frame,
                w,
                mx,
                5,
                label,
                [0x1A, 0x1A, 0x1A, 0xFF],
                TextStyle::regular(11.0),
                (mx + 64).min(width as i32),
            );
            mx += label.len() as i32 * 7 + 16;
        }

        // 7-tab strip at y = 22..46
        blit_fill(
            &mut frame,
            w,
            h,
            PxRect {
                x: 0,
                y: 22,
                w: width as i32,
                h: 24,
            },
            [0xF0, 0xF0, 0xF0, 0xFF],
        );
        for (tab, tab_rect) in self.tab_rects() {
            let label = tab.title();
            let active = tab == self.active_tab;
            let hovered = !active && self.hovered_tab == Some(tab);
            let fill = if active {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else if hovered {
                [0xE5, 0xF1, 0xFB, 0xFF]
            } else {
                [0xF0, 0xF0, 0xF0, 0xFF]
            };
            blit_fill(&mut frame, w, h, tab_rect, fill);
            if active {
                // Win10 blue top accent line on active tab
                blit_fill(
                    &mut frame,
                    w,
                    h,
                    PxRect {
                        x: tab_rect.x,
                        y: tab_rect.y,
                        w: tab_rect.w,
                        h: 2,
                    },
                    [0x00, 0x78, 0xD7, 0xFF],
                );
            }
            draw_text_rgba32(
                &mut frame,
                w,
                tab_rect.x + 8,
                tab_rect.y + 6,
                label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                (tab_rect.x + tab_rect.w - 4).min(width as i32),
            );
        }

        // Composite active child dialog page
        let pr = self.tab_display_rect;
        if pr.w > 0 && pr.h > 0 {
            let page_w = pr.w as u32;
            let page_h = pr.h as u32;
            let page_buf = self.active_page.render_rgba32(page_w, page_h, bg);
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

            // Tab-specific rich Win10 overlays
            match self.active_tab {
                Win10TaskMgrTab::Processes => self.render_processes_heatmap(&mut frame, w, h, pr),
                Win10TaskMgrTab::Performance => {
                    self.render_performance_sparklines(&mut frame, w, h, pr)
                }
                _ => {}
            }
        }

        frame
    }

    fn render_simple_rows(&self, buf: &mut [u8], w: usize, h: usize) {
        let mut ry = 18;
        for (idx, p) in self
            .processes
            .iter()
            .filter(|p| p.group == ProcessGroup::App)
            .enumerate()
        {
            if ry + 22 > h as i32 - 42 {
                break;
            }
            let bg = if Some(idx) == self.selected_process_index {
                [0xCC, 0xE8, 0xFF, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            blit_fill(
                buf,
                w,
                h,
                PxRect {
                    x: 14,
                    y: ry,
                    w: (w as i32 - 28).max(40),
                    h: 22,
                },
                bg,
            );
            draw_text_rgba32(
                buf,
                w,
                22,
                ry + 5,
                &p.name,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                (w as i32 - 20).max(24),
            );
            ry += 24;
        }
    }

    fn render_processes_heatmap(&self, buf: &mut [u8], w: usize, h: usize, pr: PxRect) {
        let (tot_cpu, tot_mem, tot_disk, tot_net, tot_gpu) = self.aggregate_totals();
        let cols = self.process_column_rects(pr);
        let hdr_y = pr.y + 6;
        let labels = [
            "Name".to_string(),
            "Status".to_string(),
            format!("{tot_cpu}% CPU"),
            format!("{tot_mem}% Mem"),
            format!("{tot_disk}% Disk"),
            format!("{tot_net}% Net"),
            format!("{tot_gpu}% GPU"),
        ];
        blit_fill(
            buf,
            w,
            h,
            PxRect {
                x: pr.x + 6,
                y: hdr_y,
                w: (pr.w - 12).max(40),
                h: 24,
            },
            [0xF7, 0xF7, 0xF7, 0xFF],
        );
        for (idx, &(kind, cr)) in cols.iter().enumerate() {
            let is_sorted = self.sort_column == kind;
            let is_hovered = self.hovered_col == Some(idx);
            if is_sorted {
                blit_fill(buf, w, h, cr, [0xEE, 0xF4, 0xFB, 0xFF]);
            } else if is_hovered {
                blit_fill(buf, w, h, cr, [0xE8, 0xF0, 0xFA, 0xFF]);
            }
            if idx > 0 {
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
                    [0xD5, 0xD5, 0xD5, 0xFF],
                );
            }
            let text_max = (cr.x + cr.w - if is_sorted { 14 } else { 3 }).max(cr.x + 4);
            draw_text_rgba32(
                buf,
                w,
                cr.x + 4,
                hdr_y + 6,
                &labels[idx],
                [0x22, 0x22, 0x22, 0xFF],
                TextStyle::regular(if idx == 0 { 11.0 } else { 10.0 }),
                text_max,
            );
            if is_sorted && cr.w >= 18 {
                draw_sort_chevron(
                    buf,
                    w,
                    h,
                    cr.x + cr.w - 8,
                    cr.y + cr.h / 2,
                    !self.sort_ascending,
                    [0x22, 0x22, 0x22, 0xFF],
                );
            }
        }

        let mut ry = hdr_y + 26;
        for (idx, p) in self.processes.iter().enumerate() {
            if ry + 20 > pr.y + pr.h - 26 {
                break;
            }
            let sel = Some(idx) == self.selected_process_index;
            let hov = !sel && self.hovered_row == Some(idx);
            let row_bg = if sel {
                [0xCC, 0xE8, 0xFF, 0xFF]
            } else if hov {
                [0xF0, 0xF6, 0xFC, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            blit_fill(
                buf,
                w,
                h,
                PxRect {
                    x: pr.x + 6,
                    y: ry,
                    w: (pr.w - 12).max(40),
                    h: 20,
                },
                row_bg,
            );
            let name_r = cols[0].1;
            draw_text_rgba32(
                buf,
                w,
                name_r.x + 8,
                ry + 4,
                &p.name,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                (name_r.x + name_r.w - 4).max(name_r.x + 12),
            );
            let status_r = cols[1].1;
            let status_txt = if p.status.is_empty() { "Running" } else { &p.status };
            draw_text_rgba32(
                buf,
                w,
                status_r.x + 4,
                ry + 4,
                status_txt,
                [0x44, 0x44, 0x44, 0xFF],
                TextStyle::regular(10.0),
                (status_r.x + status_r.w - 2).max(status_r.x + 6),
            );

            let heat_cells = [
                (cols[2].1, p.cpu_pct, format!("{}%", p.cpu_pct)),
                (
                    cols[3].1,
                    ((p.mem_mb / 8).min(100)) as u8,
                    format!("{} MB", p.mem_mb),
                ),
                (
                    cols[4].1,
                    (p.disk_mb_s * 10.0).min(100.0) as u8,
                    format!("{:.1} MB/s", p.disk_mb_s),
                ),
                (
                    cols[5].1,
                    (p.net_mbps * 4.0).min(100.0) as u8,
                    format!("{:.1} Mbps", p.net_mbps),
                ),
                (cols[6].1, p.gpu_pct, format!("{}%", p.gpu_pct)),
            ];
            for (cr, pct, text) in heat_cells {
                if !sel {
                    blit_fill(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: cr.x,
                            y: ry,
                            w: (cr.w - 1).max(1),
                            h: 19,
                        },
                        heatmap_color(pct),
                    );
                }
                draw_text_rgba32(
                    buf,
                    w,
                    cr.x + 4,
                    ry + 4,
                    &text,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(10.0),
                    (cr.x + cr.w - 2).max(cr.x + 6),
                );
            }
            ry += 21;
        }

        // Bottom-right End task button
        let end_btn = self.end_task_button_rect(pr);
        blit_fill(buf, w, h, end_btn, [0xE1, 0xE1, 0xE1, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            end_btn.x + 14,
            end_btn.y + 4,
            "End task",
            [0x1A, 0x1A, 0x1A, 0xFF],
            TextStyle::regular(10.0),
            end_btn.x + end_btn.w - 4,
        );
    }

    fn render_performance_sparklines(&self, buf: &mut [u8], w: usize, h: usize, pr: PxRect) {
        let side_w = 180.min(pr.w / 3).max(110);
        let mut sy = pr.y + 8;
        for (idx, dev) in self.perf_devices.iter().enumerate() {
            if sy + 44 > pr.y + pr.h - 10 {
                break;
            }
            let bg = if idx == self.selected_perf_device {
                [0xE5, 0xF3, 0xFF, 0xFF]
            } else {
                [0xFA, 0xFA, 0xFA, 0xFF]
            };
            blit_fill(
                buf,
                w,
                h,
                PxRect {
                    x: pr.x + 8,
                    y: sy,
                    w: side_w - 12,
                    h: 40,
                },
                bg,
            );
            // Mini sparkline box
            let spark = PxRect {
                x: pr.x + 12,
                y: sy + 6,
                w: 44,
                h: 28,
            };
            blit_fill(buf, w, h, spark, [0xFF, 0xFF, 0xFF, 0xFF]);
            let accent = match dev.kind {
                PerfDeviceKind::Cpu => [0x11, 0x7D, 0xBB, 0xFF],
                PerfDeviceKind::Memory => [0x8B, 0x12, 0xAE, 0xFF],
                PerfDeviceKind::Disk => [0x4D, 0xA6, 0x0C, 0xFF],
                PerfDeviceKind::Ethernet => [0xA7, 0x4F, 0x01, 0xFF],
                PerfDeviceKind::Gpu => [0x11, 0x7D, 0xBB, 0xFF],
            };
            let n = dev.history.len().max(1);
            for (i, &val) in dev.history.iter().enumerate() {
                let bx = spark.x + (i as i32 * spark.w) / n as i32;
                let bh = ((val as i32 * (spark.h - 2)) / 100).max(1);
                blit_fill(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: bx,
                        y: spark.y + spark.h - bh - 1,
                        w: 2,
                        h: bh,
                    },
                    accent,
                );
            }
            draw_text_rgba32(
                buf,
                w,
                pr.x + 62,
                sy + 6,
                &dev.label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                pr.x + side_w - 8,
            );
            draw_text_rgba32(
                buf,
                w,
                pr.x + 62,
                sy + 20,
                &dev.headline,
                [0x55, 0x55, 0x55, 0xFF],
                TextStyle::regular(10.0),
                pr.x + side_w - 8,
            );
            sy += 46;
        }
    }
}

fn pt_in_rect(x: i32, y: i32, r: PxRect) -> bool {
    x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h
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
    fn all_14_dialogs_and_controls_match_win10_rsrc() {
        assert_eq!(DIALOGS.len(), 14);
        let total_controls: usize = DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 84);

        let expected: &[(u32, usize, i16, i16)] = &[
            (IDD_MAINWND, 2, 416, 332),
            (IDD_SIMPLE_VIEW, 3, 248, 220),
            (IDD_PERFORMANCE_PAGE, 17, 408, 286),
            (IDD_PROCESSES_PAGE, 2, 408, 286),
            (IDD_APPHISTORY_PAGE, 3, 408, 286),
            (IDD_STARTUP_PAGE, 3, 408, 286),
            (IDD_DETAILS_PAGE, 2, 408, 286),
            (IDD_SERVICES_PAGE, 2, 408, 286),
            (IDD_RUN_NEW_TASK, 7, 236, 102),
            (IDD_SELECT_COLUMNS, 15, 214, 214),
            (IDD_AFFINITY, 12, 212, 162),
            (IDD_END_PROCESS_CONFIRM, 4, 224, 96),
            (IDD_SET_PRIORITY, 9, 186, 138),
            (IDD_USERS_PAGE, 3, 408, 286),
        ];
        for &(res_id, ctrl_count, cx, cy) in expected {
            let dlg = dialog_by_id(res_id).expect("missing dialog");
            assert_eq!(dlg.controls.len(), ctrl_count, "dialog {res_id} control count");
            assert_eq!((dlg.cx, dlg.cy), (cx, cy), "dialog {res_id} DLU size");
            assert_eq!(dlg.font_name, "Segoe UI");
            assert_eq!(dlg.font_size, 9);
        }
    }

    #[test]
    fn all_7_menus_10_accels_and_16_strings_present() {
        assert_eq!(MENUS.len(), 7);
        let expected_menu_ids = [
            IDR_MAINMENU,
            IDR_PROC_CONTEXT,
            IDR_DETAILS_CONTEXT,
            IDR_TRAYMENU,
            IDR_PERF_CONTEXT,
            IDR_STARTUP_CONTEXT,
            IDR_SERVICES_CONTEXT,
        ];
        for id in expected_menu_ids {
            let m = menu_by_id(id).expect("missing menu");
            assert!(count_menu_items(m.items) > 0, "menu {id} empty");
        }
        assert_eq!(ACCEL_MAIN.len(), 10);
        assert_eq!(STRINGS.len(), 16);
        assert_eq!(load_string(IDS_APPTITLE), Some("Task Manager"));
        assert_eq!(load_string(IDS_TAB_PROCESSES), Some("Processes"));
        assert_eq!(load_string(IDS_TAB_PERFORMANCE), Some("Performance"));
        assert_eq!(load_string(IDS_TAB_APPHISTORY), Some("App history"));
        assert_eq!(load_string(IDS_TAB_STARTUP), Some("Startup"));
        assert_eq!(load_string(IDS_TAB_USERS), Some("Users"));
        assert_eq!(load_string(IDS_TAB_DETAILS), Some("Details"));
        assert_eq!(load_string(IDS_TAB_SERVICES), Some("Services"));
    }

    #[test]
    fn exact_hwnd_creation_order_across_all_7_tabs_and_simple_view() {
        let mut mgr = Win10TaskMgrRecomp::new();
        assert_eq!(mgr.main_dialog.dialog_res_id, IDD_MAINWND);
        assert_eq!(
            mgr.main_dialog
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![IDC_TABS, IDC_DETAILS_TOGGLE]
        );
        for (i, child) in mgr.main_dialog.children.iter().enumerate() {
            assert_eq!(child.hwnd, Win10TaskMgrRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        // Initial tab: Processes
        assert_eq!(mgr.active_tab, Win10TaskMgrTab::Processes);
        assert_eq!(mgr.active_page.dialog_res_id, IDD_PROCESSES_PAGE);
        assert_eq!(
            mgr.active_page
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![IDC_PROCLIST, IDC_ENDTASK]
        );

        // Switch through remaining 6 tabs and check exact DLGTEMPLATE HWND order
        let tab_expectations: &[(Win10TaskMgrTab, u32, usize, u32)] = &[
            (Win10TaskMgrTab::Performance, IDD_PERFORMANCE_PAGE, 17, IDC_PERF_SIDEBAR),
            (Win10TaskMgrTab::AppHistory, IDD_APPHISTORY_PAGE, 3, IDC_APPHISTORY_SINCE),
            (Win10TaskMgrTab::Startup, IDD_STARTUP_PAGE, 3, IDC_BIOS_TIME),
            (Win10TaskMgrTab::Users, IDD_USERS_PAGE, 3, IDC_USERS_LIST),
            (Win10TaskMgrTab::Details, IDD_DETAILS_PAGE, 2, IDC_DETAILS_LIST),
            (Win10TaskMgrTab::Services, IDD_SERVICES_PAGE, 2, IDC_SERVICES_LIST),
        ];
        for &(tab, res_id, count, first_id) in tab_expectations {
            assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, tab.index()));
            assert_eq!(mgr.active_tab, tab);
            assert_eq!(mgr.active_page.dialog_res_id, res_id);
            assert_eq!(mgr.active_page.children.len(), count);
            assert_eq!(mgr.active_page.children[0].control_id, first_id);
            for (i, child) in mgr.active_page.children.iter().enumerate() {
                assert_eq!(child.hwnd, tab.base_hwnd() + 1 + i as u32);
            }
        }

        // Fewer details mode uses IDD_SIMPLE_VIEW in exact HWND order
        assert!(mgr.wm_command(IDC_DETAILS_TOGGLE as u16));
        assert!(mgr.fewer_details);
        assert_eq!(mgr.main_dialog.dialog_res_id, IDD_SIMPLE_VIEW);
        assert_eq!(
            mgr.main_dialog
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![IDC_SIMPLE_LIST, IDC_DETAILS_TOGGLE, IDC_ENDTASK]
        );
        for (i, child) in mgr.main_dialog.children.iter().enumerate() {
            assert_eq!(child.hwnd, Win10TaskMgrRecomp::SIMPLE_BASE_HWND + 1 + i as u32);
        }
    }

    #[test]
    fn live_command_dispatch_heatmap_sparklines_and_render() {
        let mut mgr = Win10TaskMgrRecomp::new();

        // WM_SIZE updates main dialog and tab display rect
        let lparam = ((540u32) << 16) | 720u32;
        assert!(mgr.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(mgr.main_dialog.client_size.w, 720);
        assert_eq!(mgr.main_dialog.client_size.h, 540);
        assert_eq!(mgr.tab_display_rect.w, 720);
        assert!(mgr.tab_display_rect.h > 440);

        // Verify 4-tier heatmap color scale
        assert_eq!(heatmap_color(0), [0xFF, 0xF4, 0xC3, 0xFF]);
        assert_eq!(heatmap_color(12), [0xFC, 0xE1, 0x9A, 0xFF]);
        assert_eq!(heatmap_color(35), [0xF8, 0xB9, 0x68, 0xFF]);
        assert_eq!(heatmap_color(80), [0xF2, 0x8C, 0x38, 0xFF]);

        // Options & View commands
        assert!(mgr.wm_command(IDM_ALWAYSONTOP));
        assert!(mgr.always_on_top);
        assert!(mgr.wm_command(IDM_HIGH));
        assert_eq!(mgr.update_speed, UpdateSpeed::High);
        assert_eq!(mgr.update_speed.interval_ms(), 500);
        assert!(mgr.wm_command(IDM_SHOW_PERCENTS));
        assert_eq!(mgr.value_display_mode, ValueDisplayMode::Percents);
        assert!(mgr.wm_command(IDM_GROUP_BY_TYPE));
        assert!(!mgr.group_by_type);

        // Render Processes tab with heatmap cells
        let proc_rgba = mgr.render_rgba32(720, 540);
        assert_eq!(proc_rgba.len(), 720 * 540 * 4);
        assert!(proc_rgba
            .chunks_exact(4)
            .any(|px| px == heatmap_color(12) || px == heatmap_color(0)));

        // Ctrl+Tab switches to Performance; LVN_ITEMCHANGED selects Memory
        assert_eq!(
            mgr.translate_accelerator(FVIRTKEY | FCONTROL, 0x0009),
            Some(IDM_NEXTTAB)
        );
        assert_eq!(mgr.active_tab, Win10TaskMgrTab::Performance);
        assert!(mgr.wm_notify(IDC_PERF_SIDEBAR, LVN_ITEMCHANGED, 1));
        assert_eq!(mgr.active_page.get_dlg_item_text(IDC_PERF_TITLE), Some("Memory"));
        let perf_rgba = mgr.render_rgba32(720, 540);
        assert_eq!(perf_rgba.len(), 720 * 540 * 4);

        // Startup toggle, App history delete, Service stop/start, Priority change, End task
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win10TaskMgrTab::Startup.index()));
        assert!(mgr.startup_apps[0].enabled);
        assert!(mgr.wm_command(IDC_STARTUP_TOGGLE as u16));
        assert!(!mgr.startup_apps[0].enabled);

        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win10TaskMgrTab::AppHistory.index()));
        assert!(!mgr.app_history.is_empty());
        assert!(mgr.wm_command(IDC_DELETE_HISTORY as u16));
        assert!(mgr.app_history.is_empty());

        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win10TaskMgrTab::Services.index()));
        assert!(mgr.services[0].running);
        assert!(mgr.wm_command(IDM_SVC_STOP));
        assert!(!mgr.services[0].running);
        assert!(mgr.wm_command(IDM_SVC_START));
        assert!(mgr.services[0].running);

        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win10TaskMgrTab::Details.index()));
        assert!(mgr.wm_command(IDM_PRIORITY_ABOVE_NORMAL));
        assert_eq!(mgr.processes[0].priority, PriorityClass::AboveNormal);

        let before = mgr.processes.len();
        assert_eq!(mgr.translate_accelerator(FVIRTKEY, 0x002E), Some(IDM_ENDTASK));
        assert_eq!(mgr.processes.len(), before - 1);

        // F5 refreshes and WM_CLOSE exits
        assert_eq!(mgr.translate_accelerator(FVIRTKEY, 0x0074), Some(IDM_REFRESH));
        assert_eq!(mgr.refresh_count, 1);
        assert!(mgr.dispatch_message(WM_CLOSE, 0, 0));
        assert!(mgr.closed);
        assert!(mgr.events.contains(&Win10TaskMgrEvent::ExitRequested));
    }

    #[test]
    fn win10_interactive_clicks_sorting_end_task_and_timer_graph_ticks() {
        let mut mgr = Win10TaskMgrRecomp::new();
        mgr.size_child_page(720, 540);
        let pr = mgr.tab_display_rect;

        // 1. Clickable column header sorting (Memory descending, then toggle ascending).
        let col_w = 58;
        let right_x = (pr.x + pr.w - 10).max(pr.x + 160);
        let mem_hdr_x = right_x - col_w * 4 + 10;
        let hdr_y = pr.y + 14;
        let lp_mem = ((hdr_y as u32) << 16) | (mem_hdr_x as u32 & 0xFFFF);
        let before_sort = mgr.render_rgba32(720, 540);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_mem));
        assert_eq!(mgr.sort_column, Win10ProcessSortColumn::Memory);
        assert!(!mgr.sort_ascending);
        assert!(mgr.processes[0].mem_mb >= mgr.processes[1].mem_mb);
        let after_sort = mgr.render_rgba32(720, 540);
        assert_ne!(before_sort, after_sort);

        // Toggle ascending
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_mem));
        assert!(mgr.sort_ascending);
        assert!(mgr.processes[0].mem_mb <= mgr.processes[1].mem_mb);

        // 2. Click End task button removes selected process.
        let count_before = mgr.processes.len();
        let end_btn = mgr.end_task_button_rect(pr);
        let lp_end = (((end_btn.y + 8) as u32) << 16) | ((end_btn.x + 20) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_end));
        assert_eq!(mgr.processes.len(), count_before - 1);

        // 3. Click tab strip to switch to Performance, Users, Details, Services.
        let mut tx = 4;
        for tab in Win10TaskMgrTab::ALL {
            let tab_w = (tab.title().len() as i32 * 6 + 16).max(56);
            let lp_tab = (32u32 << 16) | ((tx + tab_w / 2) as u32 & 0xFFFF);
            assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_tab));
            assert_eq!(mgr.active_tab, tab);
            tx += tab_w + 2;
        }

        // 4. Switch to Performance tab and verify WM_TIMER advances CPU/Memory sparkline graphs.
        assert!(mgr.on_tcn_selchange(Win10TaskMgrTab::Performance.index()));
        let perf_before = mgr.render_rgba32(720, 540);
        let cpu_len_before = mgr.perf_devices[0].history.len();
        for _ in 0..4 {
            assert!(mgr.dispatch_message(WM_TIMER, 1, 0));
        }
        assert_eq!(mgr.perf_devices[0].history.len(), (cpu_len_before + 4).min(60));
        let perf_after = mgr.render_rgba32(720, 540);
        assert_ne!(perf_before, perf_after, "WM_TIMER must update Win10 performance graph frame");
    }

    #[test]
    fn win10_fewer_details_click_status_sort_column_resize_and_narrow_reflow() {
        let mut mgr = Win10TaskMgrRecomp::new();
        mgr.size_child_page(720, 540);

        // Click Status column header to sort by Status.
        let pr = mgr.tab_display_rect;
        let cols = mgr.process_column_rects(pr);
        let status_r = cols[1].1;
        let lp_status =
            (((status_r.y + 8) as u32) << 16) | ((status_r.x + status_r.w / 2) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_status));
        assert_eq!(mgr.sort_column, Win10ProcessSortColumn::Status);

        // Resize Status column and verify narrow viewport reflow stays non-overlapping.
        assert_eq!(mgr.resize_column(0, 90), 90);
        mgr.size_child_page(340, 280);
        let narrow_cols = mgr.process_column_rects(mgr.tab_display_rect);
        for pair in narrow_cols.windows(2) {
            assert_eq!(pair[0].1.x + pair[0].1.w, pair[1].1.x);
        }

        // Click Fewer details button -> enters simple view, then click More details -> returns.
        mgr.size_child_page(720, 540);
        let toggle = mgr
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_DETAILS_TOGGLE)
            .unwrap()
            .rect;
        let lp_toggle = (((toggle.y + 8) as u32) << 16) | ((toggle.x + 12) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_toggle));
        assert!(mgr.fewer_details);

        let more = mgr
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_DETAILS_TOGGLE)
            .unwrap()
            .rect;
        let lp_more = (((more.y + 8) as u32) << 16) | ((more.x + 12) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_more));
        assert!(!mgr.fewer_details);
    }
}
