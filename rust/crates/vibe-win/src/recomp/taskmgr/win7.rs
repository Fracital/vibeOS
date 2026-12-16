//! Reassembled Windows 7 Task Manager (`taskmgr.exe`, 6-tab Aero edition).
//!
//! Embeds the 16 Win7 `RT_DIALOG` templates (Segoe UI 9pt), 12 `RT_MENU` trees,
//! 10 `RT_ACCELERATOR` entries, and `RT_STRING` table for the 6-tab Aero Task Manager
//! (Applications, Processes, Services, Performance, Networking, Users).

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 resource/message/command identifiers
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "taskmgr.exe";
pub const PE_PRODUCT_VERSION: &str = "6.1.7601.17514";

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
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // (TCN_FIRST - 1) = (-550 - 1) as u32

// RT_DIALOG resource IDs (16 dialogs)
pub const IDD_MAINWND: u32 = 105;
pub const IDD_PERFPAGE: u32 = 108;
pub const IDD_NETPAGE: u32 = 109;
pub const IDD_PROCPAGE: u32 = 110;
pub const IDD_TASKPAGE: u32 = 112;
pub const IDD_CREATEDESKTOP: u32 = 116;
pub const IDD_SELECTPROCCOLS: u32 = 121;
pub const IDD_AFFINITY: u32 = 124;
pub const IDD_SELECTUSERCOLS: u32 = 129;
pub const IDD_MESSAGE: u32 = 250;
pub const IDD_CONNECT_PASSWORD: u32 = 440;
pub const IDD_SELECTNETCOLS: u32 = 2409;
pub const IDD_USERSPAGE: u32 = 3000;
pub const IDD_SVCPAGE: u32 = 5000;
pub const IDD_DUMP_PROGRESS: u32 = 5100;
pub const IDD_WAIT_CHAIN: u32 = 5110;

// RT_MENU resource IDs (12 menus)
pub const IDR_MAINMENU_TASK: u32 = 106;
pub const IDR_TASK_CONTEXT: u32 = 111;
pub const IDR_PROC_CONTEXT: u32 = 117;
pub const IDR_TRAYMENU: u32 = 119;
pub const IDR_MAINMENU_PROC: u32 = 120;
pub const IDR_MAINMENU_PERF: u32 = 121;
pub const IDR_PERF_CONTEXT: u32 = 128;
pub const IDR_MAINMENU_NET: u32 = 2400;
pub const IDR_MAINMENU_USER: u32 = 3200;
pub const IDR_USER_CONTEXT: u32 = 3201;
pub const IDR_MAINMENU_SVC: u32 = 5001;
pub const IDR_SVC_CONTEXT: u32 = 5002;

// RT_ACCELERATOR resource ID
pub const IDR_ACCELERATORS: u32 = 120;

// Control IDs
pub const IDC_TABS: u32 = 1000;
pub const IDC_CPUGRAPH: u32 = 1004;
pub const IDC_MEMGRAPH: u32 = 1005;
pub const IDC_MEMHIST: u32 = 1006;
pub const IDC_SHOWALL: u32 = 1008;
pub const IDC_PROCLIST: u32 = 1009;
pub const IDC_ENDPROCESS: u32 = 1010;
pub const IDC_TOTAL_PHYSICAL: u32 = 1012;
pub const IDC_AVAIL_PHYSICAL: u32 = 1013;
pub const IDC_COMMIT_TOTAL: u32 = 1014;
pub const IDC_CACHED_PHYSICAL: u32 = 1015;
pub const IDC_FREE_PHYSICAL: u32 = 1016;
pub const IDC_KERNEL_PAGED: u32 = 1026;
pub const IDC_TOTAL_HANDLES: u32 = 1034;
pub const IDC_TOTAL_THREADS: u32 = 1036;
pub const IDC_TOTAL_PROCESSES: u32 = 1038;
pub const IDC_KERNEL_NONPAGED: u32 = 1040;
pub const IDC_UPTIME: u32 = 1041;
pub const IDC_RESMON: u32 = 1045;
pub const IDC_SWITCHTO: u32 = 1048;
pub const IDC_TERMINATE: u32 = 1050;
pub const IDC_TASKLIST: u32 = 1053;
pub const IDC_CPUHIST_0: u32 = 1075;
pub const IDC_NICTREE: u32 = 2600;
pub const IDC_NOADAPTERS: u32 = 2603;
pub const IDC_GRAPHSCROLL: u32 = 2606;
pub const IDC_NETGRAPH_0: u32 = 2607;
pub const IDC_USERLIST: u32 = 3002;
pub const IDC_SENDMESSAGE: u32 = 3210;
pub const IDC_DISCONNECT: u32 = 3212;
pub const IDC_LOGOFF: u32 = 3215;
pub const IDC_SVCLIST: u32 = 5002;
pub const IDC_OPEN_SERVICES: u32 = 5003;
pub const IDC_DUMP_PROGRESS: u32 = 5101;
pub const IDC_DUMP_STATUS: u32 = 5102;
pub const IDC_WAIT_TREE: u32 = 5111;

// Menu and command IDs
pub const IDM_RUN: u16 = 40001;
pub const IDM_EXIT: u16 = 40002;
pub const IDM_ALWAYSONTOP: u16 = 40006;
pub const IDM_MINIMIZEONUSE: u16 = 40007;
pub const IDM_LARGEICONS: u16 = 40015;
pub const IDM_SMALLICONS: u16 = 40016;
pub const IDM_DETAILS: u16 = 40017;
pub const IDM_ALLCPUS: u16 = 40018;
pub const IDM_MULTIGRAPH: u16 = 40019;
pub const IDM_ABOUT: u16 = 40021;
pub const IDM_HIGH: u16 = 40022;
pub const IDM_NORMAL: u16 = 40023;
pub const IDM_LOW: u16 = 40024;
pub const IDM_PAUSED: u16 = 40025;
pub const IDM_PROC_DEBUG: u16 = 40027;
pub const IDM_PROC_TERMINATE: u16 = 40028;
pub const IDM_PROC_REALTIME: u16 = 40029;
pub const IDM_PROC_HIGH: u16 = 40030;
pub const IDM_PROC_NORMAL: u16 = 40031;
pub const IDM_PROC_LOW: u16 = 40032;
pub const IDM_PROC_AFFINITY: u16 = 40035;
pub const IDM_SELECT_COLUMNS: u16 = 40040;
pub const IDM_TASK_SWITCHTO: u16 = 40044;
pub const IDM_TASK_BRINGTOFRONT: u16 = 40045;
pub const IDM_TASK_ENDTASK: u16 = 40046;
pub const IDM_TASK_FINDPROCESS: u16 = 40047;
pub const IDM_HELP: u16 = 40049;
pub const IDM_REFRESH: u16 = 40053;
pub const IDM_KERNELTIMES: u16 = 40056;
pub const IDM_HIDE: u16 = 40063;
pub const IDM_HIDEWHENMIN: u16 = 40065;
pub const IDM_PROC_ABOVENORMAL: u16 = 40090;
pub const IDM_PROC_BELOWNORMAL: u16 = 40091;
pub const IDM_NEXTTAB: u16 = 40100;
pub const IDM_PREVTAB: u16 = 40101;
pub const IDM_PROC_TERMINATETREE: u16 = 40105;
pub const IDM_SHOWFULLACCOUNT: u16 = 40110;
pub const IDM_PROC_OPENLOCATION: u16 = 40120;
pub const IDM_PROC_CREATEDUMP: u16 = 40121;
pub const IDM_PROC_PROPERTIES: u16 = 40122;
pub const IDM_PROC_GOTOSERVICES: u16 = 40123;
pub const IDM_PROC_UACVIRT: u16 = 40124;
pub const IDM_NET_BYTESSENT: u16 = 40140;
pub const IDM_NET_BYTESRECV: u16 = 40141;
pub const IDM_NET_BYTESTOTAL: u16 = 40142;
pub const IDM_NET_SHOWSCALE: u16 = 40143;
pub const IDM_NET_AUTOSCALE: u16 = 40144;
pub const IDM_NET_RESET: u16 = 40145;
pub const IDM_SVC_START: u16 = 40200;
pub const IDM_SVC_STOP: u16 = 40201;
pub const IDM_SVC_GOTOPROCESS: u16 = 40202;
pub const IDM_USER_CONNECT: u16 = 40210;
pub const IDM_USER_DISCONNECT: u16 = 40211;
pub const IDM_USER_SENDMESSAGE: u16 = 40212;
pub const IDM_USER_LOGOFF: u16 = 40213;

// Key RT_STRING IDs
pub const IDS_PERFPAGETITLE: u32 = 10000;
pub const IDS_APPTITLE: u32 = 10003;
pub const IDS_PROCPAGETITLE: u32 = 10004;
pub const IDS_SYSTEMIDLE: u32 = 10005;
pub const IDS_TASKPAGETITLE: u32 = 10021;
pub const IDS_NETPAGETITLE: u32 = 10030;
pub const IDS_USERPAGETITLE: u32 = 3001;
pub const IDS_SVCPAGETITLE: u32 = 5004;
pub const IDS_STATUS_PROCS: u32 = 10040;
pub const IDS_STATUS_CPU: u32 = 10041;
pub const IDS_STATUS_PHYSMEM: u32 = 10042;

// Menu item flags
const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

/// Extracted Win7 `RT_MENU` descriptor with its resource ID and root item slice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win7MenuSpec {
    pub res_id: u32,
    pub items: &'static [RecompMenuItem],
}

// ---------------------------------------------------------------------------
// All 16 authentic Windows 7 RT_DIALOG templates (Segoe UI 9pt)
// ---------------------------------------------------------------------------

pub const DLG_MAINWND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TABS,
        class_name: "SysTabControl32",
        text: "Tab1",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 4,
        y: 4,
        cx: 280,
        cy: 256,
    },
];

pub const DLG_MAINWND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAINWND,
    title: "Windows Task Manager",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x82C4_004C,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 288,
    cy: 274,
    controls: DLG_MAINWND_CONTROLS,
};

pub const DLG_TASKPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TASKLIST,
        class_name: "SysListView32",
        text: "Tasks",
        style: 0x5081_0009,
        ex_style: 0x0000_0200,
        x: 7,
        y: 7,
        cx: 266,
        cy: 204,
    },
    RecompControlSpec {
        id: IDC_TERMINATE,
        class_name: "BUTTON",
        text: "&End Task",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 111,
        y: 217,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SWITCHTO,
        class_name: "BUTTON",
        text: "&Switch To",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 165,
        y: 217,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDM_RUN as u32,
        class_name: "BUTTON",
        text: "&New Task...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 221,
        y: 217,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_TASKPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TASKPAGE,
    title: "",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x4000_0448,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 238,
    controls: DLG_TASKPAGE_CONTROLS,
};

pub const DLG_PROCPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROCLIST,
        class_name: "SysListView32",
        text: "Processes",
        style: 0x5081_000D,
        ex_style: 0x0000_0200,
        x: 7,
        y: 7,
        cx: 266,
        cy: 204,
    },
    RecompControlSpec {
        id: IDC_SHOWALL,
        class_name: "BUTTON",
        text: "&Show processes from all users",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 217,
        cx: 122,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ENDPROCESS,
        class_name: "BUTTON",
        text: "&End Process",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 213,
        y: 217,
        cx: 60,
        cy: 14,
    },
];

pub const DLG_PROCPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROCPAGE,
    title: "",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x4000_0448,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 238,
    controls: DLG_PROCPAGE_CONTROLS,
};

pub const DLG_SVCPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SVCLIST,
        class_name: "SysListView32",
        text: "Services",
        style: 0x5081_000D,
        ex_style: 0x0000_0200,
        x: 7,
        y: 7,
        cx: 266,
        cy: 204,
    },
    RecompControlSpec {
        id: IDC_OPEN_SERVICES,
        class_name: "BUTTON",
        text: "&Services...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 217,
        y: 217,
        cx: 56,
        cy: 14,
    },
];

pub const DLG_SVCPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SVCPAGE,
    title: "",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x4000_0448,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 238,
    controls: DLG_SVCPAGE_CONTROLS,
};

pub const DLG_PERFPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_CPUGRAPH, class_name: "BUTTON", text: "CPU Usage Display", style: 0x5800_000B, ex_style: 0x0000_0200, x: 14, y: 17, cx: 48, cy: 46 },
    RecompControlSpec { id: IDC_MEMGRAPH, class_name: "BUTTON", text: "Memory Usage Display", style: 0x5800_000B, ex_style: 0x0000_0200, x: 14, y: 78, cx: 48, cy: 46 },
    RecompControlSpec { id: IDC_MEMHIST, class_name: "BUTTON", text: "Physical Memory Usage History", style: 0x5800_000B, ex_style: 0x0000_0200, x: 82, y: 78, cx: 184, cy: 46 },
    // Physical Memory (MB) counters
    RecompControlSpec { id: 1021, class_name: "STATIC", text: "Total", style: 0x5002_0000, ex_style: 0x0000_0000, x: 14, y: 142, cx: 36, cy: 8 },
    RecompControlSpec { id: IDC_TOTAL_PHYSICAL, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 56, y: 142, cx: 56, cy: 8 },
    RecompControlSpec { id: 1023, class_name: "STATIC", text: "Cached", style: 0x5002_0000, ex_style: 0x0000_0000, x: 14, y: 152, cx: 36, cy: 8 },
    RecompControlSpec { id: IDC_CACHED_PHYSICAL, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 56, y: 152, cx: 56, cy: 8 },
    RecompControlSpec { id: 1022, class_name: "STATIC", text: "Available", style: 0x5002_0000, ex_style: 0x0000_0000, x: 14, y: 162, cx: 36, cy: 8 },
    RecompControlSpec { id: IDC_AVAIL_PHYSICAL, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 56, y: 162, cx: 56, cy: 8 },
    RecompControlSpec { id: 1025, class_name: "STATIC", text: "Free", style: 0x5002_0000, ex_style: 0x0000_0000, x: 14, y: 172, cx: 36, cy: 8 },
    RecompControlSpec { id: IDC_FREE_PHYSICAL, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 56, y: 172, cx: 56, cy: 8 },
    // Kernel Memory (MB) counters
    RecompControlSpec { id: 1031, class_name: "STATIC", text: "Paged", style: 0x5002_0000, ex_style: 0x0000_0000, x: 14, y: 196, cx: 38, cy: 8 },
    RecompControlSpec { id: IDC_KERNEL_PAGED, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 56, y: 196, cx: 56, cy: 8 },
    RecompControlSpec { id: 1039, class_name: "STATIC", text: "Nonpaged", style: 0x5002_0000, ex_style: 0x0000_0000, x: 14, y: 206, cx: 38, cy: 8 },
    RecompControlSpec { id: IDC_KERNEL_NONPAGED, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 56, y: 206, cx: 56, cy: 8 },
    // System counters
    RecompControlSpec { id: 1033, class_name: "STATIC", text: "Handles", style: 0x5002_0000, ex_style: 0x0000_0000, x: 136, y: 142, cx: 44, cy: 8 },
    RecompControlSpec { id: IDC_TOTAL_HANDLES, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 186, y: 142, cx: 76, cy: 8 },
    RecompControlSpec { id: 1035, class_name: "STATIC", text: "Threads", style: 0x5002_0000, ex_style: 0x0000_0000, x: 136, y: 152, cx: 44, cy: 8 },
    RecompControlSpec { id: IDC_TOTAL_THREADS, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 186, y: 152, cx: 76, cy: 8 },
    RecompControlSpec { id: 1037, class_name: "STATIC", text: "Processes", style: 0x5002_0000, ex_style: 0x0000_0000, x: 136, y: 162, cx: 44, cy: 8 },
    RecompControlSpec { id: IDC_TOTAL_PROCESSES, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 186, y: 162, cx: 76, cy: 8 },
    RecompControlSpec { id: 1042, class_name: "STATIC", text: "Up Time", style: 0x5002_0000, ex_style: 0x0000_0000, x: 136, y: 172, cx: 44, cy: 8 },
    RecompControlSpec { id: IDC_UPTIME, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 186, y: 172, cx: 76, cy: 8 },
    RecompControlSpec { id: 1043, class_name: "STATIC", text: "Commit (MB)", style: 0x5002_0000, ex_style: 0x0000_0000, x: 136, y: 182, cx: 46, cy: 8 },
    RecompControlSpec { id: IDC_COMMIT_TOTAL, class_name: "EDIT", text: "", style: 0x5000_0882, ex_style: 0x0000_0000, x: 186, y: 182, cx: 76, cy: 8 },
    // Win7 Resource Monitor button
    RecompControlSpec { id: IDC_RESMON, class_name: "BUTTON", text: "&Resource Monitor...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 182, y: 214, cx: 88, cy: 14 },
    // Frames
    RecompControlSpec { id: 0xFFFF_FFFF, class_name: "DavesFrameClass", text: "CPU Usage", style: 0x5000_0007, ex_style: 0x0000_0004, x: 8, y: 5, cx: 60, cy: 62 },
    RecompControlSpec { id: 1064, class_name: "DavesFrameClass", text: "Memory", style: 0x5000_0007, ex_style: 0x0000_0004, x: 8, y: 68, cx: 60, cy: 62 },
    RecompControlSpec { id: 1002, class_name: "DavesFrameClass", text: "Physical Memory Usage History", style: 0x5000_0007, ex_style: 0x0000_0004, x: 76, y: 68, cx: 196, cy: 62 },
    RecompControlSpec { id: 1020, class_name: "DavesFrameClass", text: "Physical Memory (MB)", style: 0x5000_0007, ex_style: 0x0000_0004, x: 8, y: 132, cx: 112, cy: 52 },
    RecompControlSpec { id: 1029, class_name: "DavesFrameClass", text: "Kernel Memory (MB)", style: 0x5000_0007, ex_style: 0x0000_0004, x: 8, y: 186, cx: 112, cy: 36 },
    RecompControlSpec { id: 1032, class_name: "DavesFrameClass", text: "System", style: 0x5000_0007, ex_style: 0x0000_0004, x: 128, y: 132, cx: 144, cy: 64 },
    // Per-CPU history graph panes (16 logical CPUs)
    RecompControlSpec { id: 1075, class_name: "BUTTON", text: "CPU Usage History", style: 0x5800_000B, ex_style: 0x0000_0200, x: 82, y: 17, cx: 184, cy: 46 },
    RecompControlSpec { id: 1076, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 89, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1077, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 96, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1078, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 103, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1079, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 110, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1080, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 117, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1081, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 124, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1082, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 131, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1083, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 138, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1084, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 145, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1085, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 152, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1086, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 159, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1087, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 166, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1088, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 173, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1089, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 180, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1090, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800_000B, ex_style: 0x0000_0200, x: 187, y: 17, cx: 6, cy: 46 },
    RecompControlSpec { id: 1001, class_name: "DavesFrameClass", text: "CPU Usage History", style: 0x5000_0007, ex_style: 0x0000_0004, x: 76, y: 5, cx: 196, cy: 62 },
];

pub const DLG_PERFPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PERFPAGE,
    title: "",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x4000_0448,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 238,
    controls: DLG_PERFPAGE_CONTROLS,
};

pub const DLG_NETPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NICTREE,
        class_name: "SysListView32",
        text: "Adapters",
        style: 0x5081_0005,
        ex_style: 0x0000_0200,
        x: 7,
        y: 142,
        cx: 266,
        cy: 88,
    },
    RecompControlSpec {
        id: IDC_NOADAPTERS,
        class_name: "STATIC",
        text: "No Active Network Adapters Found.",
        style: 0x4002_0001,
        ex_style: 0x0000_0000,
        x: 40,
        y: 66,
        cx: 200,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_GRAPHSCROLL,
        class_name: "SCROLLBAR",
        text: "",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 264,
        y: 7,
        cx: 10,
        cy: 128,
    },
    RecompControlSpec {
        id: IDC_NETGRAPH_0,
        class_name: "BUTTON",
        text: "Local Area Connection",
        style: 0x5800_000B,
        ex_style: 0x0000_0200,
        x: 7,
        y: 7,
        cx: 254,
        cy: 128,
    },
];

pub const DLG_NETPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NETPAGE,
    title: "",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x4000_0448,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 238,
    controls: DLG_NETPAGE_CONTROLS,
};

pub const DLG_USERSPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_USERLIST,
        class_name: "SysListView32",
        text: "Users",
        style: 0x5081_000D,
        ex_style: 0x0000_0200,
        x: 7,
        y: 7,
        cx: 266,
        cy: 204,
    },
    RecompControlSpec {
        id: IDC_DISCONNECT,
        class_name: "BUTTON",
        text: "&Disconnect",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 101,
        y: 217,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_LOGOFF,
        class_name: "BUTTON",
        text: "&Logoff",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 159,
        y: 217,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SENDMESSAGE,
        class_name: "BUTTON",
        text: "&Send Message...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 211,
        y: 217,
        cx: 62,
        cy: 14,
    },
];

pub const DLG_USERSPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_USERSPAGE,
    title: "",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x4000_0448,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 280,
    cy: 238,
    controls: DLG_USERSPAGE_CONTROLS,
};

pub const DLG_CREATEDESKTOP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0, x: 108, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0, x: 162, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 1060, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0200, x: 40, y: 36, cx: 172, cy: 14 },
    RecompControlSpec { id: 1061, class_name: "STATIC", text: "&Open:", style: 0x5002_0000, ex_style: 0, x: 8, y: 39, cx: 28, cy: 8 },
    RecompControlSpec { id: 1062, class_name: "STATIC", text: "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.", style: 0x5002_0000, ex_style: 0, x: 8, y: 8, cx: 204, cy: 22 },
];

pub const DLG_CREATEDESKTOP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CREATEDESKTOP,
    title: "Create New Task",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 222,
    cy: 85,
    controls: DLG_CREATEDESKTOP_CONTROLS,
};

pub const DLG_SELECTPROCCOLS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0, x: 118, y: 200, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0, x: 172, y: 200, cx: 50, cy: 14 },
    RecompControlSpec { id: 1054, class_name: "STATIC", text: "Select the columns that will appear on the Processes page of Task Manager.", style: 0x5002_0000, ex_style: 0, x: 7, y: 7, cx: 215, cy: 18 },
    RecompControlSpec { id: 1055, class_name: "BUTTON", text: "&PID (Process Identifier)", style: 0x5001_0003, ex_style: 0, x: 7, y: 30, cx: 104, cy: 10 },
    RecompControlSpec { id: 1056, class_name: "BUTTON", text: "&User Name", style: 0x5001_0003, ex_style: 0, x: 7, y: 42, cx: 104, cy: 10 },
    RecompControlSpec { id: 1057, class_name: "BUTTON", text: "&Session ID", style: 0x5001_0003, ex_style: 0, x: 7, y: 54, cx: 104, cy: 10 },
    RecompControlSpec { id: 1058, class_name: "BUTTON", text: "&CPU Usage", style: 0x5001_0003, ex_style: 0, x: 7, y: 66, cx: 104, cy: 10 },
    RecompControlSpec { id: 1059, class_name: "BUTTON", text: "CPU &Time", style: 0x5001_0003, ex_style: 0, x: 7, y: 78, cx: 104, cy: 10 },
    RecompControlSpec { id: 1065, class_name: "BUTTON", text: "Memory - &Working Set", style: 0x5001_0003, ex_style: 0, x: 7, y: 90, cx: 104, cy: 10 },
    RecompControlSpec { id: 1066, class_name: "BUTTON", text: "Memory - P&rivate Working Set", style: 0x5001_0003, ex_style: 0, x: 7, y: 102, cx: 104, cy: 10 },
    RecompControlSpec { id: 1067, class_name: "BUTTON", text: "Memory - C&ommit Size", style: 0x5001_0003, ex_style: 0, x: 7, y: 114, cx: 104, cy: 10 },
    RecompControlSpec { id: 1068, class_name: "BUTTON", text: "Image Path &Name", style: 0x5001_0003, ex_style: 0, x: 116, y: 30, cx: 106, cy: 10 },
    RecompControlSpec { id: 1069, class_name: "BUTTON", text: "Command &Line", style: 0x5001_0003, ex_style: 0, x: 116, y: 42, cx: 106, cy: 10 },
    RecompControlSpec { id: 1070, class_name: "BUTTON", text: "&Description", style: 0x5001_0003, ex_style: 0, x: 116, y: 54, cx: 106, cy: 10 },
    RecompControlSpec { id: 1071, class_name: "BUTTON", text: "UAC &Virtualization", style: 0x5001_0003, ex_style: 0, x: 116, y: 66, cx: 106, cy: 10 },
    RecompControlSpec { id: 1072, class_name: "BUTTON", text: "&Handles", style: 0x5001_0003, ex_style: 0, x: 116, y: 78, cx: 106, cy: 10 },
    RecompControlSpec { id: 1073, class_name: "BUTTON", text: "Th&reads", style: 0x5001_0003, ex_style: 0, x: 116, y: 90, cx: 106, cy: 10 },
    RecompControlSpec { id: 1074, class_name: "BUTTON", text: "I/O Reads", style: 0x5001_0003, ex_style: 0, x: 116, y: 102, cx: 106, cy: 10 },
];

pub const DLG_SELECTPROCCOLS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SELECTPROCCOLS,
    title: "Select Process Page Columns",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 230,
    cy: 222,
    controls: DLG_SELECTPROCCOLS_CONTROLS,
};

pub const DLG_AFFINITY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0, x: 120, y: 138, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0, x: 174, y: 138, cx: 50, cy: 14 },
    RecompControlSpec { id: 1200, class_name: "STATIC", text: "Which processors are allowed to run this process?", style: 0x5002_0000, ex_style: 0, x: 7, y: 7, cx: 218, cy: 12 },
    RecompControlSpec { id: 1201, class_name: "BUTTON", text: "<All Processors>", style: 0x5001_0003, ex_style: 0, x: 14, y: 24, cx: 88, cy: 10 },
    RecompControlSpec { id: 1202, class_name: "BUTTON", text: "CPU 0", style: 0x5001_0003, ex_style: 0, x: 14, y: 38, cx: 48, cy: 10 },
    RecompControlSpec { id: 1203, class_name: "BUTTON", text: "CPU 1", style: 0x5001_0003, ex_style: 0, x: 14, y: 50, cx: 48, cy: 10 },
    RecompControlSpec { id: 1204, class_name: "BUTTON", text: "CPU 2", style: 0x5001_0003, ex_style: 0, x: 14, y: 62, cx: 48, cy: 10 },
    RecompControlSpec { id: 1205, class_name: "BUTTON", text: "CPU 3", style: 0x5001_0003, ex_style: 0, x: 14, y: 74, cx: 48, cy: 10 },
    RecompControlSpec { id: 1206, class_name: "BUTTON", text: "CPU 4", style: 0x5001_0003, ex_style: 0, x: 74, y: 38, cx: 48, cy: 10 },
    RecompControlSpec { id: 1207, class_name: "BUTTON", text: "CPU 5", style: 0x5001_0003, ex_style: 0, x: 74, y: 50, cx: 48, cy: 10 },
    RecompControlSpec { id: 1208, class_name: "BUTTON", text: "CPU 6", style: 0x5001_0003, ex_style: 0, x: 74, y: 62, cx: 48, cy: 10 },
    RecompControlSpec { id: 1209, class_name: "BUTTON", text: "CPU 7", style: 0x5001_0003, ex_style: 0, x: 74, y: 74, cx: 48, cy: 10 },
];

pub const DLG_AFFINITY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_AFFINITY,
    title: "Processor Affinity",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 232,
    cy: 158,
    controls: DLG_AFFINITY_CONTROLS,
};

pub const DLG_SELECTUSERCOLS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0, x: 88, y: 74, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0, x: 142, y: 74, cx: 50, cy: 14 },
    RecompControlSpec { id: 1300, class_name: "STATIC", text: "Select the columns that will appear on the Users page of Task Manager.", style: 0x5002_0000, ex_style: 0, x: 7, y: 7, cx: 186, cy: 18 },
    RecompControlSpec { id: 1301, class_name: "BUTTON", text: "&ID", style: 0x5001_0003, ex_style: 0, x: 7, y: 30, cx: 80, cy: 10 },
    RecompControlSpec { id: 1302, class_name: "BUTTON", text: "&Status", style: 0x5001_0003, ex_style: 0, x: 7, y: 42, cx: 80, cy: 10 },
    RecompControlSpec { id: 1303, class_name: "BUTTON", text: "&Client Name", style: 0x5001_0003, ex_style: 0, x: 100, y: 30, cx: 80, cy: 10 },
    RecompControlSpec { id: 1304, class_name: "BUTTON", text: "S&ession", style: 0x5001_0003, ex_style: 0, x: 100, y: 42, cx: 80, cy: 10 },
];

pub const DLG_SELECTUSERCOLS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SELECTUSERCOLS,
    title: "Select Columns",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 200,
    cy: 96,
    controls: DLG_SELECTUSERCOLS_CONTROLS,
};

pub const DLG_SELECTNETCOLS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0, x: 136, y: 120, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0, x: 190, y: 120, cx: 50, cy: 14 },
    RecompControlSpec { id: 2410, class_name: "STATIC", text: "Select the columns that will appear on the Networking page of Task Manager.", style: 0x5002_0000, ex_style: 0, x: 7, y: 7, cx: 234, cy: 18 },
    RecompControlSpec { id: 2411, class_name: "BUTTON", text: "&Adapter Name", style: 0x5001_0003, ex_style: 0, x: 7, y: 30, cx: 108, cy: 10 },
    RecompControlSpec { id: 2412, class_name: "BUTTON", text: "Network &Utilization", style: 0x5001_0003, ex_style: 0, x: 7, y: 42, cx: 108, cy: 10 },
    RecompControlSpec { id: 2413, class_name: "BUTTON", text: "&Link Speed", style: 0x5001_0003, ex_style: 0, x: 7, y: 54, cx: 108, cy: 10 },
    RecompControlSpec { id: 2414, class_name: "BUTTON", text: "&State", style: 0x5001_0003, ex_style: 0, x: 7, y: 66, cx: 108, cy: 10 },
    RecompControlSpec { id: 2415, class_name: "BUTTON", text: "Bytes &Sent", style: 0x5001_0003, ex_style: 0, x: 126, y: 30, cx: 108, cy: 10 },
    RecompControlSpec { id: 2416, class_name: "BUTTON", text: "Bytes &Received", style: 0x5001_0003, ex_style: 0, x: 126, y: 42, cx: 108, cy: 10 },
    RecompControlSpec { id: 2417, class_name: "BUTTON", text: "Bytes &Total", style: 0x5001_0003, ex_style: 0, x: 126, y: 54, cx: 108, cy: 10 },
];

pub const DLG_SELECTNETCOLS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SELECTNETCOLS,
    title: "Select Columns",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 248,
    cy: 142,
    controls: DLG_SELECTNETCOLS_CONTROLS,
};

pub const DLG_MESSAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 251, class_name: "STATIC", text: "Message &title:", style: 0x5002_0000, ex_style: 0, x: 7, y: 7, cx: 196, cy: 8 },
    RecompControlSpec { id: 252, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0200, x: 7, y: 18, cx: 200, cy: 14 },
    RecompControlSpec { id: 253, class_name: "STATIC", text: "&Message:", style: 0x5002_0000, ex_style: 0, x: 7, y: 38, cx: 196, cy: 8 },
    RecompControlSpec { id: 254, class_name: "EDIT", text: "", style: 0x50A1_00C4, ex_style: 0x0000_0200, x: 7, y: 49, cx: 200, cy: 40 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0, x: 102, y: 95, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0, x: 157, y: 95, cx: 50, cy: 14 },
];

pub const DLG_MESSAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MESSAGE,
    title: "Send Message",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 214,
    cy: 116,
    controls: DLG_MESSAGE_CONTROLS,
};

pub const DLG_CONNECT_PASSWORD_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 441, class_name: "STATIC", text: "Enter password for this user session:", style: 0x5002_0000, ex_style: 0, x: 7, y: 7, cx: 170, cy: 12 },
    RecompControlSpec { id: 442, class_name: "EDIT", text: "", style: 0x5081_00A0, ex_style: 0x0000_0200, x: 7, y: 24, cx: 170, cy: 14 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0, x: 73, y: 47, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0, x: 127, y: 47, cx: 50, cy: 14 },
];

pub const DLG_CONNECT_PASSWORD: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CONNECT_PASSWORD,
    title: "Connect Password Required",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 185,
    cy: 68,
    controls: DLG_CONNECT_PASSWORD_CONTROLS,
};

pub const DLG_DUMP_PROGRESS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_DUMP_STATUS, class_name: "STATIC", text: "Creating dump file...", style: 0x5002_0000, ex_style: 0, x: 7, y: 8, cx: 200, cy: 12 },
    RecompControlSpec { id: IDC_DUMP_PROGRESS, class_name: "msctls_progress32", text: "", style: 0x5000_0008, ex_style: 0, x: 7, y: 24, cx: 200, cy: 12 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0, x: 157, y: 44, cx: 50, cy: 14 },
];

pub const DLG_DUMP_PROGRESS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DUMP_PROGRESS,
    title: "Dumping Process",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 214,
    cy: 66,
    controls: DLG_DUMP_PROGRESS_CONTROLS,
};

pub const DLG_WAIT_CHAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 5112, class_name: "STATIC", text: "Wait chain traversal for selected process:", style: 0x5002_0000, ex_style: 0, x: 7, y: 7, cx: 220, cy: 12 },
    RecompControlSpec { id: IDC_WAIT_TREE, class_name: "SysTreeView32", text: "", style: 0x5081_0007, ex_style: 0x0000_0200, x: 7, y: 22, cx: 220, cy: 96 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0, x: 177, y: 124, cx: 50, cy: 14 },
];

pub const DLG_WAIT_CHAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WAIT_CHAIN,
    title: "Analyze Wait Chain",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 234,
    cy: 145,
    controls: DLG_WAIT_CHAIN_CONTROLS,
};

/// All 16 Windows 7 Task Manager `RT_DIALOG` templates.
pub const DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAINWND,
    &DLG_TASKPAGE,
    &DLG_PROCPAGE,
    &DLG_SVCPAGE,
    &DLG_PERFPAGE,
    &DLG_NETPAGE,
    &DLG_USERSPAGE,
    &DLG_CREATEDESKTOP,
    &DLG_SELECTPROCCOLS,
    &DLG_AFFINITY,
    &DLG_SELECTUSERCOLS,
    &DLG_SELECTNETCOLS,
    &DLG_MESSAGE,
    &DLG_CONNECT_PASSWORD,
    &DLG_DUMP_PROGRESS,
    &DLG_WAIT_CHAIN,
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// All 12 authentic Windows 7 RT_MENU trees
// ---------------------------------------------------------------------------

const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_RUN as u32, flags: MF_STRING, text: "&New Task (Run...)", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EXIT as u32, flags: MF_STRING, text: "E&xit Task Manager", children: &[] },
];

const MENU_OPTIONS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_ALWAYSONTOP as u32, flags: MF_STRING, text: "&Always On Top", children: &[] },
    RecompMenuItem { id: IDM_MINIMIZEONUSE as u32, flags: MF_STRING, text: "&Minimize On Use", children: &[] },
    RecompMenuItem { id: IDM_HIDEWHENMIN as u32, flags: MF_STRING, text: "&Hide When Minimized", children: &[] },
];

const MENU_UPDATE_SPEED_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HIGH as u32, flags: MF_STRING, text: "&High", children: &[] },
    RecompMenuItem { id: IDM_NORMAL as u32, flags: MF_STRING, text: "&Normal", children: &[] },
    RecompMenuItem { id: IDM_LOW as u32, flags: MF_STRING, text: "&Low", children: &[] },
    RecompMenuItem { id: IDM_PAUSED as u32, flags: MF_STRING, text: "&Paused", children: &[] },
];

const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HELP as u32, flags: MF_STRING, text: "Task Manager &Help Topics", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ABOUT as u32, flags: MF_STRING, text: "&About Task Manager", children: &[] },
];

const MENU_VIEW_TASK_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_REFRESH as u32, flags: MF_STRING, text: "&Refresh Now", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Update Speed", children: MENU_UPDATE_SPEED_ITEMS },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_LARGEICONS as u32, flags: MF_STRING, text: "Lar&ge Icons", children: &[] },
    RecompMenuItem { id: IDM_SMALLICONS as u32, flags: MF_STRING, text: "S&mall Icons", children: &[] },
    RecompMenuItem { id: IDM_DETAILS as u32, flags: MF_STRING, text: "&Details", children: &[] },
];

const MENU_MAIN_TASK: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Options", children: MENU_OPTIONS_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_TASK_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

const MENU_VIEW_PROC_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_REFRESH as u32, flags: MF_STRING, text: "&Refresh Now", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Update Speed", children: MENU_UPDATE_SPEED_ITEMS },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SELECT_COLUMNS as u32, flags: MF_STRING, text: "&Select Columns...", children: &[] },
    RecompMenuItem { id: IDM_SHOWFULLACCOUNT as u32, flags: MF_STRING, text: "Show &Full Account Name", children: &[] },
];

const MENU_MAIN_PROC: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Options", children: MENU_OPTIONS_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_PROC_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

const MENU_VIEW_SVC_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_REFRESH as u32, flags: MF_STRING, text: "&Refresh Now", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Update Speed", children: MENU_UPDATE_SPEED_ITEMS },
];

const MENU_MAIN_SVC: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Options", children: MENU_OPTIONS_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_SVC_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

const MENU_CPU_HISTORY_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_ALLCPUS as u32, flags: MF_STRING, text: "One Graph, &All CPUs", children: &[] },
    RecompMenuItem { id: IDM_MULTIGRAPH as u32, flags: MF_STRING, text: "One Graph &Per CPU", children: &[] },
];

const MENU_VIEW_PERF_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_REFRESH as u32, flags: MF_STRING, text: "&Refresh Now", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Update Speed", children: MENU_UPDATE_SPEED_ITEMS },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&CPU History", children: MENU_CPU_HISTORY_ITEMS },
    RecompMenuItem { id: IDM_KERNELTIMES as u32, flags: MF_STRING, text: "&Show Kernel Times", children: &[] },
];

const MENU_MAIN_PERF: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Options", children: MENU_OPTIONS_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_PERF_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

const MENU_NET_HISTORY_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_NET_BYTESSENT as u32, flags: MF_STRING, text: "Bytes &Sent", children: &[] },
    RecompMenuItem { id: IDM_NET_BYTESRECV as u32, flags: MF_STRING, text: "Bytes &Received", children: &[] },
    RecompMenuItem { id: IDM_NET_BYTESTOTAL as u32, flags: MF_STRING, text: "Bytes &Total", children: &[] },
];

const MENU_VIEW_NET_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_REFRESH as u32, flags: MF_STRING, text: "&Refresh Now", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Update Speed", children: MENU_UPDATE_SPEED_ITEMS },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Network Adapter History", children: MENU_NET_HISTORY_ITEMS },
    RecompMenuItem { id: IDM_SELECT_COLUMNS as u32, flags: MF_STRING, text: "&Select Columns...", children: &[] },
    RecompMenuItem { id: IDM_NET_SHOWSCALE as u32, flags: MF_STRING, text: "Show &Scale", children: &[] },
    RecompMenuItem { id: IDM_NET_AUTOSCALE as u32, flags: MF_STRING, text: "&Auto Scale", children: &[] },
    RecompMenuItem { id: IDM_NET_RESET as u32, flags: MF_STRING, text: "R&eset", children: &[] },
];

const MENU_MAIN_NET: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Options", children: MENU_OPTIONS_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_NET_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

const MENU_VIEW_USER_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_REFRESH as u32, flags: MF_STRING, text: "&Refresh Now", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Update Speed", children: MENU_UPDATE_SPEED_ITEMS },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SELECT_COLUMNS as u32, flags: MF_STRING, text: "&Select Columns...", children: &[] },
];

const MENU_MAIN_USER: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Options", children: MENU_OPTIONS_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_USER_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

const MENU_TASK_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TASK_SWITCHTO as u32, flags: MF_STRING, text: "&Switch To", children: &[] },
    RecompMenuItem { id: IDM_TASK_BRINGTOFRONT as u32, flags: MF_STRING, text: "&Bring To Front", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TASK_ENDTASK as u32, flags: MF_STRING, text: "&End Task", children: &[] },
    RecompMenuItem { id: IDM_TASK_FINDPROCESS as u32, flags: MF_STRING, text: "&Go To Process", children: &[] },
];

const MENU_PRIORITY_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_PROC_REALTIME as u32, flags: MF_STRING, text: "&Realtime", children: &[] },
    RecompMenuItem { id: IDM_PROC_HIGH as u32, flags: MF_STRING, text: "&High", children: &[] },
    RecompMenuItem { id: IDM_PROC_ABOVENORMAL as u32, flags: MF_STRING, text: "&Above Normal", children: &[] },
    RecompMenuItem { id: IDM_PROC_NORMAL as u32, flags: MF_STRING, text: "&Normal", children: &[] },
    RecompMenuItem { id: IDM_PROC_BELOWNORMAL as u32, flags: MF_STRING, text: "&Below Normal", children: &[] },
    RecompMenuItem { id: IDM_PROC_LOW as u32, flags: MF_STRING, text: "&Low", children: &[] },
];

const MENU_PROC_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_PROC_OPENLOCATION as u32, flags: MF_STRING, text: "Open File &Location", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PROC_TERMINATE as u32, flags: MF_STRING, text: "&End Process", children: &[] },
    RecompMenuItem { id: IDM_PROC_TERMINATETREE as u32, flags: MF_STRING, text: "End Process &Tree", children: &[] },
    RecompMenuItem { id: IDM_PROC_DEBUG as u32, flags: MF_STRING, text: "&Debug", children: &[] },
    RecompMenuItem { id: IDM_PROC_UACVIRT as u32, flags: MF_STRING, text: "UAC &Virtualization", children: &[] },
    RecompMenuItem { id: IDM_PROC_CREATEDUMP as u32, flags: MF_STRING, text: "Create &Dump File", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Set &Priority", children: MENU_PRIORITY_ITEMS },
    RecompMenuItem { id: IDM_PROC_AFFINITY as u32, flags: MF_STRING, text: "Set &Affinity...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PROC_PROPERTIES as u32, flags: MF_STRING, text: "P&roperties", children: &[] },
    RecompMenuItem { id: IDM_PROC_GOTOSERVICES as u32, flags: MF_STRING, text: "&Go to Service(s)", children: &[] },
];

const MENU_SVC_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_SVC_START as u32, flags: MF_STRING, text: "&Start Service", children: &[] },
    RecompMenuItem { id: IDM_SVC_STOP as u32, flags: MF_STRING, text: "St&op Service", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SVC_GOTOPROCESS as u32, flags: MF_STRING, text: "&Go to Process", children: &[] },
];

const MENU_PERF_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_KERNELTIMES as u32, flags: MF_STRING, text: "&Show Kernel Times", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ALLCPUS as u32, flags: MF_STRING, text: "One Graph, &All CPUs", children: &[] },
    RecompMenuItem { id: IDM_MULTIGRAPH as u32, flags: MF_STRING, text: "One Graph &Per CPU", children: &[] },
];

const MENU_USER_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_USER_CONNECT as u32, flags: MF_STRING, text: "&Connect", children: &[] },
    RecompMenuItem { id: IDM_USER_DISCONNECT as u32, flags: MF_STRING, text: "&Disconnect", children: &[] },
    RecompMenuItem { id: IDM_USER_SENDMESSAGE as u32, flags: MF_STRING, text: "&Send Message...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_USER_LOGOFF as u32, flags: MF_STRING, text: "&Logoff", children: &[] },
];

const MENU_TRAY: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_REFRESH as u32, flags: MF_STRING, text: "&Restore", children: &[] },
    RecompMenuItem { id: IDM_EXIT as u32, flags: MF_STRING, text: "&Close", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ALWAYSONTOP as u32, flags: MF_STRING, text: "&Always On Top", children: &[] },
];

/// All 12 Windows 7 Task Manager `RT_MENU` trees.
pub const MENUS: &[Win7MenuSpec] = &[
    Win7MenuSpec { res_id: IDR_MAINMENU_TASK, items: MENU_MAIN_TASK },
    Win7MenuSpec { res_id: IDR_MAINMENU_PROC, items: MENU_MAIN_PROC },
    Win7MenuSpec { res_id: IDR_MAINMENU_SVC, items: MENU_MAIN_SVC },
    Win7MenuSpec { res_id: IDR_MAINMENU_PERF, items: MENU_MAIN_PERF },
    Win7MenuSpec { res_id: IDR_MAINMENU_NET, items: MENU_MAIN_NET },
    Win7MenuSpec { res_id: IDR_MAINMENU_USER, items: MENU_MAIN_USER },
    Win7MenuSpec { res_id: IDR_TASK_CONTEXT, items: MENU_TASK_CONTEXT },
    Win7MenuSpec { res_id: IDR_PROC_CONTEXT, items: MENU_PROC_CONTEXT },
    Win7MenuSpec { res_id: IDR_SVC_CONTEXT, items: MENU_SVC_CONTEXT },
    Win7MenuSpec { res_id: IDR_PERF_CONTEXT, items: MENU_PERF_CONTEXT },
    Win7MenuSpec { res_id: IDR_USER_CONTEXT, items: MENU_USER_CONTEXT },
    Win7MenuSpec { res_id: IDR_TRAYMENU, items: MENU_TRAY },
];

pub fn menu_by_id(res_id: u32) -> Option<&'static Win7MenuSpec> {
    MENUS.iter().find(|m| m.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Authentic RT_ACCELERATOR table (10 entries)
// ---------------------------------------------------------------------------

// Accelerator fVirt flags: FVIRTKEY = 0x01, FSHIFT = 0x04, FCONTROL = 0x08, FALT = 0x10
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: IDM_REFRESH },         // F5
    RecompAccel { virt: 0x000B, key: 0x0009, cmd: IDM_NEXTTAB },         // Ctrl+Tab
    RecompAccel { virt: 0x000F, key: 0x0009, cmd: IDM_PREVTAB },         // Ctrl+Shift+Tab
    RecompAccel { virt: 0x000B, key: 0x0022, cmd: IDM_NEXTTAB },         // Ctrl+PageDown
    RecompAccel { virt: 0x000B, key: 0x0021, cmd: IDM_PREVTAB },         // Ctrl+PageUp
    RecompAccel { virt: 0x0003, key: 0x001B, cmd: IDM_HIDE },            // Esc
    RecompAccel { virt: 0x0003, key: 0x0070, cmd: IDM_HELP },            // F1
    RecompAccel { virt: 0x0003, key: 0x002E, cmd: IDM_TASK_ENDTASK },    // Del
    RecompAccel { virt: 0x0013, key: 0x0073, cmd: IDM_EXIT },            // Alt+F4
    RecompAccel { virt: 0x000B, key: 0x004E, cmd: IDM_RUN },             // Ctrl+N
];

// ---------------------------------------------------------------------------
// Authentic RT_STRING entries
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (IDS_APPTITLE, "Windows Task Manager"),
    (IDS_TASKPAGETITLE, "Applications"),
    (IDS_PROCPAGETITLE, "Processes"),
    (IDS_SVCPAGETITLE, "Services"),
    (IDS_PERFPAGETITLE, "Performance"),
    (IDS_NETPAGETITLE, "Networking"),
    (IDS_USERPAGETITLE, "Users"),
    (IDS_SYSTEMIDLE, "System Idle Process"),
    (IDS_STATUS_PROCS, "Processes: %d"),
    (IDS_STATUS_CPU, "CPU Usage: %d%%"),
    (IDS_STATUS_PHYSMEM, "Physical Memory: %d%%"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|&&(sid, _)| sid == id).map(|&(_, s)| s)
}

// ---------------------------------------------------------------------------
// Live Windows 7 6-tab Aero Task Manager state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win7TaskMgrTab {
    Applications,
    Processes,
    Services,
    Performance,
    Networking,
    Users,
}

impl Win7TaskMgrTab {
    pub const ALL: [Self; 6] = [
        Self::Applications,
        Self::Processes,
        Self::Services,
        Self::Performance,
        Self::Networking,
        Self::Users,
    ];

    pub const fn index(self) -> usize {
        match self {
            Self::Applications => 0,
            Self::Processes => 1,
            Self::Services => 2,
            Self::Performance => 3,
            Self::Networking => 4,
            Self::Users => 5,
        }
    }

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::Applications),
            1 => Some(Self::Processes),
            2 => Some(Self::Services),
            3 => Some(Self::Performance),
            4 => Some(Self::Networking),
            5 => Some(Self::Users),
            _ => None,
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::Applications => "Applications",
            Self::Processes => "Processes",
            Self::Services => "Services",
            Self::Performance => "Performance",
            Self::Networking => "Networking",
            Self::Users => "Users",
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::Applications => &DLG_TASKPAGE,
            Self::Processes => &DLG_PROCPAGE,
            Self::Services => &DLG_SVCPAGE,
            Self::Performance => &DLG_PERFPAGE,
            Self::Networking => &DLG_NETPAGE,
            Self::Users => &DLG_USERSPAGE,
        }
    }

    pub const fn menu_id(self) -> u32 {
        match self {
            Self::Applications => IDR_MAINMENU_TASK,
            Self::Processes => IDR_MAINMENU_PROC,
            Self::Services => IDR_MAINMENU_SVC,
            Self::Performance => IDR_MAINMENU_PERF,
            Self::Networking => IDR_MAINMENU_NET,
            Self::Users => IDR_MAINMENU_USER,
        }
    }

    pub const fn base_hwnd(self) -> u32 {
        match self {
            Self::Applications => 0x0002_1000,
            Self::Processes => 0x0002_2000,
            Self::Services => 0x0002_3000,
            Self::Performance => 0x0002_4000,
            Self::Networking => 0x0002_5000,
            Self::Users => 0x0002_6000,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win7UpdateSpeed {
    High,
    Normal,
    Low,
    Paused,
}

impl Win7UpdateSpeed {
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
pub enum Win7ServiceStatus {
    Running,
    Stopped,
}

impl Win7ServiceStatus {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Running => "Running",
            Self::Stopped => "Stopped",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win7TaskEntry {
    pub hwnd: u32,
    pub pid: u32,
    pub title: String,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win7ProcessEntry {
    pub pid: u32,
    pub image_name: String,
    pub user_name: String,
    pub cpu_percent: u8,
    pub private_working_set_kb: u64,
    pub description: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win7ServiceEntry {
    pub name: String,
    pub pid: Option<u32>,
    pub description: String,
    pub status: Win7ServiceStatus,
    pub group: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win7NetAdapterEntry {
    pub name: String,
    pub utilization_pct: u8,
    pub link_speed_mbps: u32,
    pub connected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win7UserSessionEntry {
    pub session_id: u32,
    pub user_name: String,
    pub status: String,
    pub client_name: String,
    pub session_name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win7PerfSnapshot {
    pub cpu_percent: u8,
    pub phys_mem_percent: u8,
    pub handles: u32,
    pub threads: u32,
    pub processes: u32,
    pub uptime_seconds: u64,
    pub commit_current_mb: u32,
    pub commit_limit_mb: u32,
    pub phys_total_mb: u32,
    pub phys_cached_mb: u32,
    pub phys_avail_mb: u32,
    pub phys_free_mb: u32,
    pub kernel_paged_mb: u32,
    pub kernel_nonpaged_mb: u32,
}

impl Default for Win7PerfSnapshot {
    fn default() -> Self {
        Self {
            cpu_percent: 4,
            phys_mem_percent: 32,
            handles: 14_820,
            threads: 612,
            processes: 42,
            uptime_seconds: 3_942,
            commit_current_mb: 1_540,
            commit_limit_mb: 8_190,
            phys_total_mb: 4_095,
            phys_cached_mb: 1_128,
            phys_avail_mb: 2_784,
            phys_free_mb: 1_656,
            kernel_paged_mb: 184,
            kernel_nonpaged_mb: 62,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Win7TaskMgrEvent {
    RunNewTask,
    ExitRequested,
    RefreshRequested,
    ShowAbout,
    ShowHelp,
    TerminateTask(u32),
    SwitchToTask(u32),
    EndProcess(u32),
    CreateDumpFile(u32),
    OpenFileLocation(u32),
    ShowProcessProperties(u32),
    OpenServicesMsc,
    StartService(String),
    StopService(String),
    LaunchResourceMonitor,
    DisconnectSession(u32),
    LogoffSession(u32),
    SendMessageToSession(u32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win7ProcessSortColumn {
    Name,
    User,
    Cpu,
    Memory,
    Description,
}

/// Live reassembled Windows 7 Task Manager (6-tab Aero) driving `RecompDialogTree`.
#[derive(Clone, Debug)]
pub struct Win7TaskMgrRecomp {
    pub main_dialog: RecompDialogTree,
    pub active_tab: Win7TaskMgrTab,
    pub active_page: RecompDialogTree,
    pub active_menu_id: u32,
    pub tab_display_rect: PxRect,
    pub always_on_top: bool,
    pub minimize_on_use: bool,
    pub hide_when_minimized: bool,
    pub minimized: bool,
    pub show_all_users: bool,
    pub show_full_account_name: bool,
    pub show_kernel_times: bool,
    pub multi_cpu_graph: bool,
    pub net_show_scale: bool,
    pub net_auto_scale: bool,
    pub update_speed: Win7UpdateSpeed,
    pub closed: bool,
    pub refresh_count: u32,
    pub tasks: Vec<Win7TaskEntry>,
    pub selected_task_index: Option<usize>,
    pub processes: Vec<Win7ProcessEntry>,
    pub selected_process_index: Option<usize>,
    pub sort_column: Win7ProcessSortColumn,
    pub sort_ascending: bool,
    pub column_widths: [i32; 5],
    pub resizing_col: Option<(usize, i32, i32)>,
    pub hovered_tab: Option<Win7TaskMgrTab>,
    pub hovered_row: Option<usize>,
    pub hovered_col: Option<usize>,
    pub cpu_history: Vec<u8>,
    pub mem_history: Vec<u8>,
    pub net_history: Vec<u8>,
    pub services: Vec<Win7ServiceEntry>,
    pub selected_service_index: Option<usize>,
    pub adapters: Vec<Win7NetAdapterEntry>,
    pub users: Vec<Win7UserSessionEntry>,
    pub selected_user_index: Option<usize>,
    pub perf: Win7PerfSnapshot,
    pub events: Vec<Win7TaskMgrEvent>,
}

impl Default for Win7TaskMgrRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win7TaskMgrRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0002_0000;

    /// Instantiates `IDD_MAINWND` and the initial `IDD_TASKPAGE` in exact PE `HWND` order
    /// using `DialogBaseUnits::SEGOE_UI_9`.
    pub fn new() -> Self {
        let main_dialog = RecompDialogTree::from_spec(
            &DLG_MAINWND,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::SEGOE_UI_9,
        );
        let initial_tab = Win7TaskMgrTab::Applications;
        let active_page = RecompDialogTree::from_spec(
            initial_tab.dialog_spec(),
            initial_tab.base_hwnd(),
            DialogBaseUnits::SEGOE_UI_9,
        );
        let mut mgr = Self {
            main_dialog,
            active_tab: initial_tab,
            active_page,
            active_menu_id: initial_tab.menu_id(),
            tab_display_rect: PxRect {
                x: 8,
                y: 30,
                w: 480,
                h: 400,
            },
            always_on_top: false,
            minimize_on_use: true,
            hide_when_minimized: false,
            minimized: false,
            show_all_users: false,
            show_full_account_name: false,
            show_kernel_times: false,
            multi_cpu_graph: true,
            net_show_scale: true,
            net_auto_scale: true,
            update_speed: Win7UpdateSpeed::Normal,
            closed: false,
            refresh_count: 0,
            tasks: vec![
                Win7TaskEntry {
                    hwnd: 0x0004_0010,
                    pid: 2104,
                    title: "Command Prompt".to_string(),
                    status: "Running".to_string(),
                },
                Win7TaskEntry {
                    hwnd: 0x0004_0020,
                    pid: 2480,
                    title: "Untitled - Notepad".to_string(),
                    status: "Running".to_string(),
                },
            ],
            selected_task_index: Some(0),
            processes: vec![
                Win7ProcessEntry {
                    pid: 0,
                    image_name: load_string(IDS_SYSTEMIDLE)
                        .unwrap_or("System Idle Process")
                        .to_string(),
                    user_name: "SYSTEM".to_string(),
                    cpu_percent: 96,
                    private_working_set_kb: 24,
                    description: "Percentage of time the processor is idle".to_string(),
                },
                Win7ProcessEntry {
                    pid: 4,
                    image_name: "System".to_string(),
                    user_name: "SYSTEM".to_string(),
                    cpu_percent: 1,
                    private_working_set_kb: 288,
                    description: "NT Kernel & System".to_string(),
                },
                Win7ProcessEntry {
                    pid: 624,
                    image_name: "svchost.exe".to_string(),
                    user_name: "LOCAL SERVICE".to_string(),
                    cpu_percent: 0,
                    private_working_set_kb: 8_412,
                    description: "Host Process for Windows Services".to_string(),
                },
                Win7ProcessEntry {
                    pid: 1620,
                    image_name: "dwm.exe".to_string(),
                    user_name: "Darcy Reed".to_string(),
                    cpu_percent: 1,
                    private_working_set_kb: 22_140,
                    description: "Desktop Window Manager".to_string(),
                },
                Win7ProcessEntry {
                    pid: 1840,
                    image_name: "explorer.exe".to_string(),
                    user_name: "Darcy Reed".to_string(),
                    cpu_percent: 1,
                    private_working_set_kb: 31_600,
                    description: "Windows Explorer".to_string(),
                },
                Win7ProcessEntry {
                    pid: 2104,
                    image_name: "cmd.exe".to_string(),
                    user_name: "Darcy Reed".to_string(),
                    cpu_percent: 0,
                    private_working_set_kb: 2_820,
                    description: "Windows Command Processor".to_string(),
                },
                Win7ProcessEntry {
                    pid: 2480,
                    image_name: "notepad.exe".to_string(),
                    user_name: "Darcy Reed".to_string(),
                    cpu_percent: 0,
                    private_working_set_kb: 4_120,
                    description: "Notepad".to_string(),
                },
                Win7ProcessEntry {
                    pid: 2912,
                    image_name: "taskmgr.exe".to_string(),
                    user_name: "Darcy Reed".to_string(),
                    cpu_percent: 1,
                    private_working_set_kb: 7_420,
                    description: "Windows Task Manager".to_string(),
                },
            ],
            selected_process_index: Some(7),
            sort_column: Win7ProcessSortColumn::Name,
            sort_ascending: true,
            column_widths: [116, 82, 42, 74, 140],
            resizing_col: None,
            hovered_tab: None,
            hovered_row: None,
            hovered_col: None,
            cpu_history: vec![6, 9, 12, 8, 15, 11, 9, 14, 10, 8, 11, 7],
            mem_history: vec![34, 34, 35, 35, 36, 36, 35, 37, 37, 36, 36, 35],
            net_history: vec![1, 3, 5, 2, 4, 7, 3, 2, 3, 4, 2, 1],
            services: vec![
                Win7ServiceEntry {
                    name: "UxSms".to_string(),
                    pid: Some(624),
                    description: "Desktop Window Manager Session Manager".to_string(),
                    status: Win7ServiceStatus::Running,
                    group: "netsvcs".to_string(),
                },
                Win7ServiceEntry {
                    name: "Themes".to_string(),
                    pid: Some(624),
                    description: "Themes".to_string(),
                    status: Win7ServiceStatus::Running,
                    group: "netsvcs".to_string(),
                },
                Win7ServiceEntry {
                    name: "Spooler".to_string(),
                    pid: None,
                    description: "Print Spooler".to_string(),
                    status: Win7ServiceStatus::Stopped,
                    group: "".to_string(),
                },
            ],
            selected_service_index: Some(0),
            adapters: vec![Win7NetAdapterEntry {
                name: "Local Area Connection".to_string(),
                utilization_pct: 1,
                link_speed_mbps: 1000,
                connected: true,
            }],
            users: vec![Win7UserSessionEntry {
                session_id: 1,
                user_name: "Darcy Reed".to_string(),
                status: "Active".to_string(),
                client_name: "".to_string(),
                session_name: "Console".to_string(),
            }],
            selected_user_index: Some(0),
            perf: Win7PerfSnapshot::default(),
            events: Vec::new(),
        };
        mgr.wm_initdialog();
        mgr
    }

    /// Handles `WM_INITDIALOG` for `IDD_MAINWND`.
    pub fn wm_initdialog(&mut self) {
        self.main_dialog.title = load_string(IDS_APPTITLE)
            .unwrap_or("Windows Task Manager")
            .to_string();
        let w = self.main_dialog.client_size.w;
        let h = self.main_dialog.client_size.h;
        self.size_child_page(w, h);
        self.sync_active_page_state();
    }

    /// Handles `WM_SIZE`: resizes `IDC_TABS` and lays out anchored controls on the active page.
    pub fn size_child_page(&mut self, client_w: i32, client_h: i32) {
        let w = client_w.max(200);
        let h = client_h.max(180);
        self.main_dialog.client_size = PxRect { x: 0, y: 0, w, h };

        let status_bar_h = 22;
        let margin = 8;
        let tab_rect = PxRect {
            x: margin,
            y: margin,
            w: (w - margin * 2).max(60),
            h: (h - status_bar_h - margin * 2).max(60),
        };
        if let Some(tab_ctrl) = self
            .main_dialog
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_TABS)
        {
            tab_ctrl.rect = tab_rect;
        }

        let tab_header_h = 24;
        let page_rect = PxRect {
            x: tab_rect.x + 4,
            y: tab_rect.y + tab_header_h,
            w: (tab_rect.w - 8).max(40),
            h: (tab_rect.h - tab_header_h - 4).max(40),
        };
        self.tab_display_rect = page_rect;
        self.active_page.client_size = PxRect {
            x: 0,
            y: 0,
            w: page_rect.w,
            h: page_rect.h,
        };

        let btn_h = 24;
        let pad = 8;
        let btn_y = (page_rect.h - btn_h - pad).max(pad);

        match self.active_tab {
            Win7TaskMgrTab::Applications => {
                let avail_w = (page_rect.w - pad * 2).max(60);
                if let Some(lv) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_TASKLIST)
                {
                    lv.rect = PxRect {
                        x: pad,
                        y: pad,
                        w: avail_w,
                        h: (btn_y - pad * 2).max(16),
                    };
                }
                let btn_w = 84.min(((avail_w - pad * 2) / 3).max(36));
                let run_x = (page_rect.w - pad - btn_w).max(pad);
                let switch_x = (run_x - pad - btn_w).max(pad);
                let end_x = (switch_x - pad - btn_w).max(pad);
                for (cid, bx) in [
                    (IDC_TERMINATE, end_x),
                    (IDC_SWITCHTO, switch_x),
                    (IDM_RUN as u32, run_x),
                ] {
                    if let Some(btn) = self
                        .active_page
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == cid)
                    {
                        btn.rect = PxRect {
                            x: bx,
                            y: btn_y,
                            w: btn_w,
                            h: btn_h,
                        };
                    }
                }
            }
            Win7TaskMgrTab::Processes => {
                let avail_w = (page_rect.w - pad * 2).max(60);
                let btn_w = 96.min((avail_w / 3).max(44));
                if let Some(lv) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_PROCLIST)
                {
                    lv.rect = PxRect {
                        x: pad,
                        y: pad,
                        w: avail_w,
                        h: (btn_y - pad * 2).max(16),
                    };
                }
                if let Some(show_all) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SHOWALL)
                {
                    show_all.rect = PxRect {
                        x: pad,
                        y: btn_y,
                        w: 192.min((avail_w - btn_w - pad).max(40)),
                        h: btn_h,
                    };
                }
                if let Some(btn) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_ENDPROCESS)
                {
                    btn.rect = PxRect {
                        x: (page_rect.w - pad - btn_w).max(pad),
                        y: btn_y,
                        w: btn_w,
                        h: btn_h,
                    };
                }
            }
            Win7TaskMgrTab::Services => {
                if let Some(lv) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SVCLIST)
                {
                    lv.rect = PxRect {
                        x: pad,
                        y: pad,
                        w: (page_rect.w - pad * 2).max(16),
                        h: (btn_y - pad * 2).max(16),
                    };
                }
                if let Some(btn) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_OPEN_SERVICES)
                {
                    let btn_w = 88;
                    btn.rect = PxRect {
                        x: (page_rect.w - pad - btn_w).max(pad),
                        y: btn_y,
                        w: btn_w,
                        h: btn_h,
                    };
                }
            }
            Win7TaskMgrTab::Users => {
                if let Some(lv) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_USERLIST)
                {
                    lv.rect = PxRect {
                        x: pad,
                        y: pad,
                        w: (page_rect.w - pad * 2).max(16),
                        h: (btn_y - pad * 2).max(16),
                    };
                }
                let send_w = 104;
                let logoff_w = 78;
                let disc_w = 86;
                let send_x = (page_rect.w - pad - send_w).max(pad);
                let logoff_x = (send_x - pad - logoff_w).max(pad);
                let disc_x = (logoff_x - pad - disc_w).max(pad);
                for (cid, bx, bw) in [
                    (IDC_DISCONNECT, disc_x, disc_w),
                    (IDC_LOGOFF, logoff_x, logoff_w),
                    (IDC_SENDMESSAGE, send_x, send_w),
                ] {
                    if let Some(btn) = self
                        .active_page
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == cid)
                    {
                        btn.rect = PxRect {
                            x: bx,
                            y: btn_y,
                            w: bw,
                            h: btn_h,
                        };
                    }
                }
            }
            Win7TaskMgrTab::Performance => {
                if let Some(resmon) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_RESMON)
                {
                    let btn_w = 132;
                    resmon.rect = PxRect {
                        x: (page_rect.w - pad - btn_w).max(pad),
                        y: btn_y,
                        w: btn_w,
                        h: btn_h,
                    };
                }
            }
            Win7TaskMgrTab::Networking => {
                // Keep exact DLGTEMPLATE MapDialogRect positions for adapter graph and list.
            }
        }
    }

    /// Handles `TCN_SELCHANGE` from `IDC_TABS`: switches tab page, menu ID, and instantiates
    /// the new tab's `RecompDialogTree` in exact `DLGTEMPLATE` `HWND` order.
    pub fn on_tcn_selchange(&mut self, tab_index: usize) -> bool {
        let Some(new_tab) = Win7TaskMgrTab::from_index(tab_index) else {
            return false;
        };
        self.active_tab = new_tab;
        self.active_menu_id = new_tab.menu_id();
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

    /// Syncs dynamic control text and state on the active tab page.
    pub fn sync_active_page_state(&mut self) {
        match self.active_tab {
            Win7TaskMgrTab::Applications => {
                let summary = self
                    .tasks
                    .iter()
                    .map(|t| format!("{} [{}]", t.title, t.status))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_TASKLIST, summary);
            }
            Win7TaskMgrTab::Processes => {
                let summary = self
                    .processes
                    .iter()
                    .map(|p| {
                        format!(
                            "{} (PID {}, {} K)",
                            p.image_name, p.pid, p.private_working_set_kb
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_PROCLIST, summary);
                if let Some(btn) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SHOWALL)
                {
                    btn.checked = self.show_all_users;
                }
            }
            Win7TaskMgrTab::Services => {
                let summary = self
                    .services
                    .iter()
                    .map(|s| format!("{} [{}]", s.name, s.status.label()))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_SVCLIST, summary);
            }
            Win7TaskMgrTab::Performance => {
                self.sync_perf_controls();
            }
            Win7TaskMgrTab::Networking => {
                let has_adapters = !self.adapters.is_empty();
                let summary = self
                    .adapters
                    .iter()
                    .map(|a| {
                        format!(
                            "{} ({}%, {} Mbps)",
                            a.name, a.utilization_pct, a.link_speed_mbps
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_NICTREE, summary);
                if let Some(lbl) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_NOADAPTERS)
                {
                    lbl.visible = !has_adapters;
                }
            }
            Win7TaskMgrTab::Users => {
                let summary = self
                    .users
                    .iter()
                    .map(|u| format!("{} (ID {}, {})", u.user_name, u.session_id, u.status))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_USERLIST, summary);
            }
        }
    }

    /// Updates all `IDD_PERFPAGE` counter `EDIT` `HWND`s with Win7 MB/System formatted values.
    pub fn sync_perf_controls(&mut self) {
        if self.active_page.dialog_res_id != IDD_PERFPAGE {
            return;
        }
        let p = self.perf;
        self.active_page
            .set_dlg_item_text(IDC_TOTAL_PHYSICAL, p.phys_total_mb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_CACHED_PHYSICAL, p.phys_cached_mb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_AVAIL_PHYSICAL, p.phys_avail_mb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_FREE_PHYSICAL, p.phys_free_mb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_KERNEL_PAGED, p.kernel_paged_mb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_KERNEL_NONPAGED, p.kernel_nonpaged_mb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_TOTAL_HANDLES, p.handles.to_string());
        self.active_page
            .set_dlg_item_text(IDC_TOTAL_THREADS, p.threads.to_string());
        self.active_page
            .set_dlg_item_text(IDC_TOTAL_PROCESSES, p.processes.to_string());
        self.active_page
            .set_dlg_item_text(IDC_UPTIME, format_uptime(p.uptime_seconds));
        self.active_page.set_dlg_item_text(
            IDC_COMMIT_TOTAL,
            format!("{} / {}", p.commit_current_mb, p.commit_limit_mb),
        );
    }

    /// Handles `WM_COMMAND` for main menus, context menus, accelerators, and active page buttons.
    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            IDM_RUN => {
                self.events.push(Win7TaskMgrEvent::RunNewTask);
                true
            }
            IDM_EXIT => {
                self.closed = true;
                self.events.push(Win7TaskMgrEvent::ExitRequested);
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
            IDM_HIDE => {
                self.minimized = true;
                true
            }
            IDM_HIGH => {
                self.update_speed = Win7UpdateSpeed::High;
                true
            }
            IDM_NORMAL => {
                self.update_speed = Win7UpdateSpeed::Normal;
                true
            }
            IDM_LOW => {
                self.update_speed = Win7UpdateSpeed::Low;
                true
            }
            IDM_PAUSED => {
                self.update_speed = Win7UpdateSpeed::Paused;
                true
            }
            IDM_REFRESH => {
                self.refresh_count += 1;
                self.perf.processes = self.processes.len() as u32;
                let next_cpu = self.perf.cpu_percent.clamp(1, 99);
                let next_mem = self.perf.phys_mem_percent.clamp(1, 99);
                let next_net = (((self.refresh_count as u8) * 3 + 2) % 35 + 1).min(99);
                for (hist, val) in [
                    (&mut self.cpu_history, next_cpu),
                    (&mut self.mem_history, next_mem),
                    (&mut self.net_history, next_net),
                ] {
                    if hist.len() >= 60 {
                        hist.remove(0);
                    }
                    hist.push(val);
                }
                self.sync_active_page_state();
                self.events.push(Win7TaskMgrEvent::RefreshRequested);
                true
            }
            IDM_NEXTTAB => {
                let next = (self.active_tab.index() + 1) % Win7TaskMgrTab::ALL.len();
                self.on_tcn_selchange(next)
            }
            IDM_PREVTAB => {
                let len = Win7TaskMgrTab::ALL.len();
                let prev = (self.active_tab.index() + len - 1) % len;
                self.on_tcn_selchange(prev)
            }
            IDM_ALLCPUS => {
                self.multi_cpu_graph = false;
                true
            }
            IDM_MULTIGRAPH => {
                self.multi_cpu_graph = true;
                true
            }
            IDM_KERNELTIMES => {
                self.show_kernel_times = !self.show_kernel_times;
                true
            }
            IDM_SHOWFULLACCOUNT => {
                self.show_full_account_name = !self.show_full_account_name;
                true
            }
            IDM_NET_SHOWSCALE => {
                self.net_show_scale = !self.net_show_scale;
                true
            }
            IDM_NET_AUTOSCALE => {
                self.net_auto_scale = !self.net_auto_scale;
                true
            }
            IDM_ABOUT => {
                self.events.push(Win7TaskMgrEvent::ShowAbout);
                true
            }
            IDM_HELP => {
                self.events.push(Win7TaskMgrEvent::ShowHelp);
                true
            }
            c if c == IDC_TERMINATE as u16 || c == IDM_TASK_ENDTASK => {
                if let Some(idx) = self.selected_task_index {
                    if idx < self.tasks.len() {
                        let removed = self.tasks.remove(idx);
                        self.selected_task_index = if self.tasks.is_empty() {
                            None
                        } else {
                            Some(idx.min(self.tasks.len() - 1))
                        };
                        self.events
                            .push(Win7TaskMgrEvent::TerminateTask(removed.hwnd));
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            c if c == IDC_SWITCHTO as u16 || c == IDM_TASK_SWITCHTO => {
                if let Some(idx) = self.selected_task_index {
                    if let Some(task) = self.tasks.get(idx) {
                        let hwnd = task.hwnd;
                        if self.minimize_on_use {
                            self.minimized = true;
                        }
                        self.events.push(Win7TaskMgrEvent::SwitchToTask(hwnd));
                        return true;
                    }
                }
                false
            }
            IDM_TASK_FINDPROCESS => {
                if let Some(idx) = self.selected_task_index {
                    if let Some(task) = self.tasks.get(idx) {
                        let target_pid = task.pid;
                        if let Some(pidx) =
                            self.processes.iter().position(|p| p.pid == target_pid)
                        {
                            self.selected_process_index = Some(pidx);
                        }
                        return self.on_tcn_selchange(Win7TaskMgrTab::Processes.index());
                    }
                }
                false
            }
            c if c == IDC_ENDPROCESS as u16
                || c == IDM_PROC_TERMINATE
                || c == IDM_PROC_TERMINATETREE =>
            {
                if let Some(idx) = self.selected_process_index {
                    if idx < self.processes.len() {
                        let removed = self.processes.remove(idx);
                        self.selected_process_index = if self.processes.is_empty() {
                            None
                        } else {
                            Some(idx.min(self.processes.len() - 1))
                        };
                        self.perf.processes = self.processes.len() as u32;
                        self.events.push(Win7TaskMgrEvent::EndProcess(removed.pid));
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            c if c == IDC_SHOWALL as u16 => {
                self.show_all_users = !self.show_all_users;
                self.sync_active_page_state();
                true
            }
            IDM_PROC_CREATEDUMP => {
                if let Some(pid) = self
                    .selected_process_index
                    .and_then(|i| self.processes.get(i))
                    .map(|p| p.pid)
                {
                    self.events.push(Win7TaskMgrEvent::CreateDumpFile(pid));
                    return true;
                }
                false
            }
            IDM_PROC_OPENLOCATION => {
                if let Some(pid) = self
                    .selected_process_index
                    .and_then(|i| self.processes.get(i))
                    .map(|p| p.pid)
                {
                    self.events.push(Win7TaskMgrEvent::OpenFileLocation(pid));
                    return true;
                }
                false
            }
            IDM_PROC_PROPERTIES => {
                if let Some(pid) = self
                    .selected_process_index
                    .and_then(|i| self.processes.get(i))
                    .map(|p| p.pid)
                {
                    self.events
                        .push(Win7TaskMgrEvent::ShowProcessProperties(pid));
                    return true;
                }
                false
            }
            IDM_PROC_GOTOSERVICES => {
                if let Some(pid) = self
                    .selected_process_index
                    .and_then(|i| self.processes.get(i))
                    .map(|p| p.pid)
                {
                    if let Some(sidx) = self.services.iter().position(|s| s.pid == Some(pid)) {
                        self.selected_service_index = Some(sidx);
                    }
                    return self.on_tcn_selchange(Win7TaskMgrTab::Services.index());
                }
                false
            }
            c if c == IDC_OPEN_SERVICES as u16 => {
                self.events.push(Win7TaskMgrEvent::OpenServicesMsc);
                true
            }
            IDM_SVC_START => {
                if let Some(idx) = self.selected_service_index {
                    if let Some(svc) = self.services.get_mut(idx) {
                        svc.status = Win7ServiceStatus::Running;
                        if svc.pid.is_none() {
                            svc.pid = Some(624);
                        }
                        let name = svc.name.clone();
                        self.events.push(Win7TaskMgrEvent::StartService(name));
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            IDM_SVC_STOP => {
                if let Some(idx) = self.selected_service_index {
                    if let Some(svc) = self.services.get_mut(idx) {
                        svc.status = Win7ServiceStatus::Stopped;
                        svc.pid = None;
                        let name = svc.name.clone();
                        self.events.push(Win7TaskMgrEvent::StopService(name));
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            IDM_SVC_GOTOPROCESS => {
                if let Some(pid) = self
                    .selected_service_index
                    .and_then(|i| self.services.get(i))
                    .and_then(|s| s.pid)
                {
                    if let Some(pidx) = self.processes.iter().position(|p| p.pid == pid) {
                        self.selected_process_index = Some(pidx);
                    }
                    return self.on_tcn_selchange(Win7TaskMgrTab::Processes.index());
                }
                false
            }
            c if c == IDC_RESMON as u16 => {
                self.events.push(Win7TaskMgrEvent::LaunchResourceMonitor);
                true
            }
            c if c == IDC_DISCONNECT as u16 || c == IDM_USER_DISCONNECT => {
                if let Some(idx) = self.selected_user_index {
                    if let Some(user) = self.users.get_mut(idx) {
                        user.status = "Disconnected".to_string();
                        let sid = user.session_id;
                        self.events.push(Win7TaskMgrEvent::DisconnectSession(sid));
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            c if c == IDC_LOGOFF as u16 || c == IDM_USER_LOGOFF => {
                if let Some(idx) = self.selected_user_index {
                    if idx < self.users.len() {
                        let removed = self.users.remove(idx);
                        self.selected_user_index = if self.users.is_empty() {
                            None
                        } else {
                            Some(idx.min(self.users.len() - 1))
                        };
                        self.events
                            .push(Win7TaskMgrEvent::LogoffSession(removed.session_id));
                        self.sync_active_page_state();
                        return true;
                    }
                }
                false
            }
            c if c == IDC_SENDMESSAGE as u16 || c == IDM_USER_SENDMESSAGE => {
                if let Some(sid) = self
                    .selected_user_index
                    .and_then(|i| self.users.get(i))
                    .map(|u| u.session_id)
                {
                    self.events
                        .push(Win7TaskMgrEvent::SendMessageToSession(sid));
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    /// Handles `WM_NOTIFY` (such as `TCN_SELCHANGE` from `IDC_TABS`).
    pub fn wm_notify(&mut self, control_id: u32, code: u32, new_tab: usize) -> bool {
        if control_id == IDC_TABS && code == TCN_SELCHANGE {
            return self.on_tcn_selchange(new_tab);
        }
        false
    }

    /// Sorts `self.processes` by `col`, toggling direction on repeated clicks and preserving
    /// the selected PID.
    pub fn sort_processes_by(&mut self, col: Win7ProcessSortColumn) {
        let selected_pid = self
            .selected_process_index
            .and_then(|i| self.processes.get(i))
            .map(|p| p.pid);
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            self.sort_ascending = matches!(
                col,
                Win7ProcessSortColumn::Name
                    | Win7ProcessSortColumn::User
                    | Win7ProcessSortColumn::Description
            );
        }
        let asc = self.sort_ascending;
        self.processes.sort_by(|a, b| {
            let ord = match col {
                Win7ProcessSortColumn::Name => a
                    .image_name
                    .to_ascii_lowercase()
                    .cmp(&b.image_name.to_ascii_lowercase()),
                Win7ProcessSortColumn::User => a
                    .user_name
                    .to_ascii_lowercase()
                    .cmp(&b.user_name.to_ascii_lowercase()),
                Win7ProcessSortColumn::Cpu => a.cpu_percent.cmp(&b.cpu_percent),
                Win7ProcessSortColumn::Memory => {
                    a.private_working_set_kb.cmp(&b.private_working_set_kb)
                }
                Win7ProcessSortColumn::Description => a
                    .description
                    .to_ascii_lowercase()
                    .cmp(&b.description.to_ascii_lowercase()),
            };
            let primary = if asc { ord } else { ord.reverse() };
            primary.then_with(|| a.pid.cmp(&b.pid))
        });
        if let Some(pid) = selected_pid {
            self.selected_process_index = self.processes.iter().position(|p| p.pid == pid);
        }
        self.sync_active_page_state();
    }

    /// Resizes column `col_idx` (0..5) in the Processes list view.
    pub fn resize_column(&mut self, col_idx: usize, width: i32) -> i32 {
        if col_idx >= self.column_widths.len() {
            return 0;
        }
        let clamped = width.clamp(32, 360);
        self.column_widths[col_idx] = clamped;
        clamped
    }

    fn process_column_rects(&self, list_rect: PxRect) -> [(Win7ProcessSortColumn, &'static str, PxRect); 5] {
        let cols = [
            (Win7ProcessSortColumn::Name, "Image Name"),
            (Win7ProcessSortColumn::User, "User Name"),
            (Win7ProcessSortColumn::Cpu, "CPU"),
            (Win7ProcessSortColumn::Memory, "Memory"),
            (Win7ProcessSortColumn::Description, "Description"),
        ];
        let total_w = list_rect.w.max(60);
        let raw_sum: i32 = self.column_widths.iter().sum::<i32>().max(1);
        let scale = if raw_sum > total_w {
            total_w as f32 / raw_sum as f32
        } else {
            1.0
        };
        let mut cx = list_rect.x;
        let mut out = [(Win7ProcessSortColumn::Name, "", PxRect { x: 0, y: 0, w: 0, h: 0 }); 5];
        for (i, &(kind, label)) in cols.iter().enumerate() {
            let cw = if i == 4 {
                (list_rect.x + list_rect.w - cx).max(20)
            } else {
                let scaled = (self.column_widths[i] as f32 * scale).round() as i32;
                let max_rem = (list_rect.x + list_rect.w - cx - (4 - i as i32) * 20).max(20);
                scaled.clamp(20, max_rem)
            };
            out[i] = (
                kind,
                label,
                PxRect {
                    x: cx,
                    y: list_rect.y,
                    w: cw,
                    h: 20,
                },
            );
            cx += cw;
        }
        out
    }

    fn page_control_screen_rect(&self, control_id: u32) -> Option<PxRect> {
        let ctrl = self
            .active_page
            .children
            .iter()
            .find(|c| c.control_id == control_id)?;
        Some(PxRect {
            x: self.tab_display_rect.x + ctrl.rect.x,
            y: self.tab_display_rect.y + ctrl.rect.y,
            w: ctrl.rect.w,
            h: ctrl.rect.h,
        })
    }

    fn tab_rects(&self) -> Vec<(Win7TaskMgrTab, PxRect)> {
        let Some(tab_ctrl) = self
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_TABS)
        else {
            return Vec::new();
        };
        let avail_w = (tab_ctrl.rect.w - 4).max(120);
        let raw: Vec<i32> = Win7TaskMgrTab::ALL
            .iter()
            .map(|t| (t.title().len() as i32 * 6 + 16).max(54))
            .collect();
        let gaps = 2 * (Win7TaskMgrTab::ALL.len().saturating_sub(1) as i32);
        let raw_sum: i32 = raw.iter().sum::<i32>() + gaps;
        let scale = if raw_sum > avail_w {
            (avail_w - gaps).max(96) as f32 / raw.iter().sum::<i32>().max(1) as f32
        } else {
            1.0
        };
        let mut tx = tab_ctrl.rect.x + 2;
        let ty = tab_ctrl.rect.y + 2;
        let mut out = Vec::with_capacity(Win7TaskMgrTab::ALL.len());
        for (i, &tab) in Win7TaskMgrTab::ALL.iter().enumerate() {
            let tw = ((raw[i] as f32 * scale).floor() as i32).max(28);
            let clamped = if i + 1 == Win7TaskMgrTab::ALL.len() {
                tw.min((tab_ctrl.rect.x + tab_ctrl.rect.w - 2 - tx).max(24))
            } else {
                tw
            };
            let is_active = tab == self.active_tab;
            out.push((
                tab,
                PxRect {
                    x: tx,
                    y: if is_active { ty - 1 } else { ty + 1 },
                    w: clamped,
                    h: if is_active { 21 } else { 19 },
                },
            ));
            tx += clamped + 2;
        }
        out
    }

    /// Unified Win32 dialog procedure dispatcher (`WM_INITDIALOG`, `WM_SIZE`, `WM_COMMAND`,
    /// `WM_NOTIFY`, `WM_CLOSE`).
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
            WM_NOTIFY => self.wm_notify(wparam, TCN_SELCHANGE, lparam as usize),
            WM_TIMER => {
                if self.update_speed != Win7UpdateSpeed::Paused {
                    self.perf.cpu_percent = ((self.perf.cpu_percent as u16 + 3) % 90 + 4) as u8;
                    self.perf.phys_mem_percent =
                        ((self.perf.phys_mem_percent as u16 + 1) % 80 + 15) as u8;
                    self.wm_command(IDM_REFRESH)
                } else {
                    false
                }
            }
            WM_MOUSEMOVE => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if let Some((col_idx, start_x, orig_w)) = self.resizing_col {
                    self.resize_column(col_idx, orig_w + (x - start_x));
                    return true;
                }
                let next_tab = self
                    .tab_rects()
                    .into_iter()
                    .find(|(_, r)| pt_in_rect(x, y, *r))
                    .map(|(t, _)| t);
                let mut next_col = None;
                let mut next_row = None;
                if self.active_tab == Win7TaskMgrTab::Processes {
                    if let Some(lr) = self.page_control_screen_rect(IDC_PROCLIST) {
                        if pt_in_rect(x, y, lr) {
                            if y < lr.y + 20 {
                                for (i, (_, _, cr)) in self.process_column_rects(lr).iter().enumerate() {
                                    if pt_in_rect(x, y, *cr) {
                                        next_col = Some(i);
                                        break;
                                    }
                                }
                            } else {
                                let row = ((y - (lr.y + 20)) / 18) as usize;
                                if row < self.processes.len() {
                                    next_row = Some(row);
                                }
                            }
                        }
                    }
                }
                let changed = self.hovered_tab != next_tab
                    || self.hovered_col != next_col
                    || self.hovered_row != next_row;
                self.hovered_tab = next_tab;
                self.hovered_col = next_col;
                self.hovered_row = next_row;
                changed
            }
            WM_LBUTTONUP => {
                let was = self.resizing_col.is_some();
                self.resizing_col = None;
                was
            }
            WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                // 1. Aero tab strip clicks
                for (tab, rect) in self.tab_rects() {
                    if pt_in_rect(x, y, rect) {
                        return self.on_tcn_selchange(tab.index());
                    }
                }
                // 2. Active page ListView column headers & rows
                match self.active_tab {
                    Win7TaskMgrTab::Applications => {
                        if let Some(lr) = self.page_control_screen_rect(IDC_TASKLIST) {
                            if pt_in_rect(x, y, lr) && y >= lr.y + 20 {
                                let row = ((y - (lr.y + 20)) / 18) as usize;
                                if row < self.tasks.len() {
                                    self.selected_task_index = Some(row);
                                    self.sync_active_page_state();
                                    return true;
                                }
                            }
                        }
                    }
                    Win7TaskMgrTab::Processes => {
                        if let Some(lr) = self.page_control_screen_rect(IDC_PROCLIST) {
                            if pt_in_rect(x, y, lr) {
                                if y < lr.y + 20 {
                                    let cols = self.process_column_rects(lr);
                                    for (i, &(kind, _, cr)) in cols.iter().enumerate() {
                                        if i < 4 && (cr.x + cr.w - x).abs() <= 3 {
                                            self.resizing_col = Some((i, x, self.column_widths[i]));
                                            return true;
                                        }
                                        if pt_in_rect(x, y, cr) {
                                            self.sort_processes_by(kind);
                                            return true;
                                        }
                                    }
                                } else {
                                    let row = ((y - (lr.y + 20)) / 18) as usize;
                                    if row < self.processes.len() {
                                        self.selected_process_index = Some(row);
                                        self.sync_active_page_state();
                                        return true;
                                    }
                                }
                            }
                        }
                    }
                    Win7TaskMgrTab::Services => {
                        if let Some(lr) = self.page_control_screen_rect(IDC_SVCLIST) {
                            if pt_in_rect(x, y, lr) && y >= lr.y + 20 {
                                let row = ((y - (lr.y + 20)) / 18) as usize;
                                if row < self.services.len() {
                                    self.selected_service_index = Some(row);
                                    self.sync_active_page_state();
                                    return true;
                                }
                            }
                        }
                    }
                    Win7TaskMgrTab::Users => {
                        if let Some(lr) = self.page_control_screen_rect(IDC_USERLIST) {
                            if pt_in_rect(x, y, lr) && y >= lr.y + 20 {
                                let row = ((y - (lr.y + 20)) / 18) as usize;
                                if row < self.users.len() {
                                    self.selected_user_index = Some(row);
                                    self.sync_active_page_state();
                                    return true;
                                }
                            }
                        }
                    }
                    _ => {}
                }
                // 3. Active page buttons
                let pr = self.tab_display_rect;
                let clicked_btn = self.active_page.children.iter().find_map(|c| {
                    if c.class_name == "BUTTON" && c.visible && c.enabled && (c.style & 0x0F) != 0x0B {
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
                if let Some(cid) = clicked_btn {
                    return self.wm_command(cid);
                }
                false
            }
            WM_KEYDOWN => match wparam {
                0x26 => match self.active_tab {
                    Win7TaskMgrTab::Applications => {
                        if let Some(i) = self.selected_task_index {
                            if i > 0 {
                                self.selected_task_index = Some(i - 1);
                                return true;
                            }
                        }
                        false
                    }
                    Win7TaskMgrTab::Processes => {
                        if let Some(i) = self.selected_process_index {
                            if i > 0 {
                                self.selected_process_index = Some(i - 1);
                                return true;
                            }
                        }
                        false
                    }
                    _ => false,
                },
                0x28 => match self.active_tab {
                    Win7TaskMgrTab::Applications => {
                        if let Some(i) = self.selected_task_index {
                            if i + 1 < self.tasks.len() {
                                self.selected_task_index = Some(i + 1);
                                return true;
                            }
                        }
                        false
                    }
                    Win7TaskMgrTab::Processes => {
                        if let Some(i) = self.selected_process_index {
                            if i + 1 < self.processes.len() {
                                self.selected_process_index = Some(i + 1);
                                return true;
                            }
                        }
                        false
                    }
                    _ => false,
                },
                0x2E => match self.active_tab {
                    Win7TaskMgrTab::Applications => self.wm_command(IDM_TASK_ENDTASK),
                    Win7TaskMgrTab::Processes => self.wm_command(IDM_PROC_TERMINATE),
                    _ => false,
                },
                0x74 => self.wm_command(IDM_REFRESH),
                _ => false,
            },
            WM_CLOSE => self.wm_command(IDM_EXIT),
            _ => false,
        }
    }

    /// Looks up a keystroke in `ACCEL_MAIN` and dispatches the corresponding `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    /// Returns the three authentic Win7 status bar panes (`Processes`, `CPU Usage`, `Physical Memory`).
    pub fn status_bar_text(&self) -> (String, String, String) {
        (
            format!("Processes: {}", self.perf.processes),
            format!("CPU Usage: {}%", self.perf.cpu_percent),
            format!("Physical Memory: {}%", self.perf.phys_mem_percent),
        )
    }

    /// Renders `IDD_MAINWND` with Windows 7 Aero tab strip, active `RecompDialogTree`,
    /// owner-draw performance/network graph grids, and the 3-pane Win7 status bar.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let aero_bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let mut frame = self.main_dialog.render_rgba32(width, height, aero_bg);
        let w = width as usize;
        let h = height as usize;

        // Draw Aero tab strip along the top of IDC_TABS.
        for (tab, tab_box) in self.tab_rects() {
            let label = tab.title();
            let is_active = tab == self.active_tab;
            let is_hovered = !is_active && self.hovered_tab == Some(tab);
            let fill = if is_active {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else if is_hovered {
                [0xE9, 0xF2, 0xFC, 0xFF]
            } else {
                [0xEA, 0xEA, 0xEA, 0xFF]
            };
            blit_fill(&mut frame, w, h, tab_box, fill);
            draw_border(&mut frame, w, h, tab_box, [0x89, 0x8C, 0x95, 0xFF]);
            if is_active {
                blit_fill(
                    &mut frame,
                    w,
                    h,
                    PxRect { x: tab_box.x + 1, y: tab_box.y, w: (tab_box.w - 2).max(0), h: 2 },
                    [0x3C, 0x7F, 0xB1, 0xFF],
                );
            }
            draw_text_rgba32(
                &mut frame,
                w,
                tab_box.x + 6,
                tab_box.y + 4,
                label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                (tab_box.x + tab_box.w - 2).min(width as i32),
            );
        }

        // Composite active child page at tab_display_rect.
        let pr = self.tab_display_rect;
        if pr.w > 0 && pr.h > 0 {
            let page_w = pr.w as u32;
            let page_h = pr.h as u32;
            let page_bg = [0xFF, 0xFF, 0xFF, 0xFF];
            let mut page_buf = self.active_page.render_rgba32(page_w, page_h, page_bg);

            // Render authentic black/dark-green scrolling graph grids on Performance and Networking tabs.
            if self.active_tab == Win7TaskMgrTab::Performance
                || self.active_tab == Win7TaskMgrTab::Networking
            {
                let pw = page_w as usize;
                let ph = page_h as usize;
                let mut graph_idx = 0usize;
                for c in &self.active_page.children {
                    if c.visible && c.class_name == "BUTTON" && (c.style & 0x0F) == 0x0B {
                        let samples = if self.active_tab == Win7TaskMgrTab::Networking {
                            &self.net_history
                        } else if graph_idx % 2 == 0 {
                            &self.cpu_history
                        } else {
                            &self.mem_history
                        };
                        draw_graph_grid(&mut page_buf, pw, ph, c.rect, samples);
                        graph_idx += 1;
                    }
                }
            }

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

            if self.active_tab == Win7TaskMgrTab::Processes {
                if let Some(lr) = self.page_control_screen_rect(IDC_PROCLIST) {
                    blit_fill(&mut frame, w, h, lr, [0xFF, 0xFF, 0xFF, 0xFF]);
                    let cols = self.process_column_rects(lr);
                    for (i, &(kind, label, cr)) in cols.iter().enumerate() {
                        let is_sorted = self.sort_column == kind;
                        let is_hovered = self.hovered_col == Some(i);
                        let hbg = if is_sorted {
                            [0xDF, 0xEC, 0xFA, 0xFF]
                        } else if is_hovered {
                            [0xEC, 0xF4, 0xFC, 0xFF]
                        } else {
                            [0xF4, 0xF5, 0xF7, 0xFF]
                        };
                        blit_fill(&mut frame, w, h, cr, hbg);
                        if i > 0 {
                            blit_fill(&mut frame, w, h, PxRect { x: cr.x, y: cr.y + 2, w: 1, h: cr.h - 4 }, [0xC5, 0xC8, 0xCC, 0xFF]);
                        }
                        draw_text_rgba32(
                            &mut frame,
                            w,
                            cr.x + 4,
                            cr.y + 4,
                            label,
                            [0, 0, 0, 255],
                            TextStyle::bold(10.0),
                            (cr.x + cr.w - if is_sorted { 14 } else { 4 }).max(cr.x + 4),
                        );
                        if is_sorted && cr.w >= 20 {
                            draw_sort_chevron(
                                &mut frame,
                                w,
                                h,
                                cr.x + cr.w - 8,
                                cr.y + cr.h / 2,
                                !self.sort_ascending,
                                [0x22, 0x22, 0x22, 0xFF],
                            );
                        }
                    }
                    for (i, p) in self.processes.iter().enumerate() {
                        let ry = lr.y + 20 + i as i32 * 18;
                        if ry + 18 > lr.y + lr.h {
                            break;
                        }
                        let sel = self.selected_process_index == Some(i);
                        let hov = !sel && self.hovered_row == Some(i);
                        let (rbg, rfg) = if sel {
                            ([0xCC, 0xE8, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                        } else if hov {
                            ([0xF0, 0xF6, 0xFC, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                        } else {
                            ([0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                        };
                        blit_fill(&mut frame, w, h, PxRect { x: lr.x + 1, y: ry, w: (lr.w - 2).max(0), h: 18 }, rbg);
                        let cpu_s = format!("{:02}", p.cpu_percent);
                        let mem_s = format!("{} K", p.private_working_set_kb);
                        let vals = [
                            p.image_name.as_str(),
                            p.user_name.as_str(),
                            &cpu_s,
                            &mem_s,
                            p.description.as_str(),
                        ];
                        for (ci, val) in vals.iter().enumerate() {
                            let cr = cols[ci].2;
                            draw_text_rgba32(&mut frame, w, cr.x + 4, ry + 3, val, rfg, TextStyle::regular(11.0), cr.x + cr.w - 4);
                        }
                    }
                }
            }
        }

        // Draw bottom Aero status bar with the 3 authentic Win7 panes.
        let sb_y = (height as i32 - 20).max(0);
        blit_fill(
            &mut frame,
            w,
            h,
            PxRect {
                x: 0,
                y: sb_y,
                w: width as i32,
                h: 20,
            },
            aero_bg,
        );
        blit_fill(
            &mut frame,
            w,
            h,
            PxRect {
                x: 0,
                y: sb_y,
                w: width as i32,
                h: 1,
            },
            [0xDF, 0xDF, 0xDF, 0xFF],
        );
        let (p0, p1, p2) = self.status_bar_text();
        let usable_w = (width as i32 - 16).max(120);
        let w0 = (usable_w * 28 / 100).max(52);
        let w1 = (usable_w * 28 / 100).max(52);
        let panes = [
            (0, w0, &p0),
            (w0, w1, &p1),
            (w0 + w1, (usable_w - w0 - w1).max(64), &p2),
        ];
        for (px, pw, text) in panes {
            if px > 0 {
                blit_fill(
                    &mut frame,
                    w,
                    h,
                    PxRect {
                        x: px,
                        y: sb_y + 3,
                        w: 1,
                        h: 14,
                    },
                    [0xC8, 0xC8, 0xC8, 0xFF],
                );
            }
            draw_text_rgba32(
                &mut frame,
                w,
                px + 8,
                sb_y + 4,
                text,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                (px + pw - 4).min(width as i32 - 16),
            );
        }

        frame
    }
}

fn format_uptime(secs: u64) -> String {
    let days = secs / 86_400;
    let hours = (secs % 86_400) / 3_600;
    let mins = (secs % 3_600) / 60;
    let rem = secs % 60;
    format!("{days}:{hours:02}:{mins:02}:{rem:02}")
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

fn draw_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    blit_fill(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    blit_fill(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    blit_fill(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    blit_fill(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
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

fn draw_graph_grid(buf: &mut [u8], w: usize, h: usize, r: PxRect, samples: &[u8]) {
    blit_fill(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
    let grid_col = [0x00, 0x80, 0x40, 0xFF];
    let mut gx = r.x + 12;
    while gx < r.x + r.w {
        blit_fill(buf, w, h, PxRect { x: gx, y: r.y, w: 1, h: r.h }, grid_col);
        gx += 12;
    }
    let mut gy = r.y + 12;
    while gy < r.y + r.h {
        blit_fill(buf, w, h, PxRect { x: r.x, y: gy, w: r.w, h: 1 }, grid_col);
        gy += 12;
    }
    if samples.is_empty() || r.w <= 4 || r.h <= 4 {
        return;
    }
    let inner_w = (r.w - 4) as usize;
    let inner_h = (r.h - 4).max(1);
    let n = samples.len();
    for px in 0..inner_w {
        let t = if inner_w <= 1 {
            0.0
        } else {
            (px as f32) / ((inner_w - 1) as f32) * ((n.saturating_sub(1)) as f32)
        };
        let i0 = (t.floor() as usize).min(n - 1);
        let i1 = (i0 + 1).min(n - 1);
        let frac = t - i0 as f32;
        let val = (samples[i0] as f32) * (1.0 - frac) + (samples[i1] as f32) * frac;
        let bh = ((inner_h as f32) * val.clamp(0.0, 100.0) / 100.0).round() as i32;
        let trace_y = (r.y + r.h - 2 - bh.clamp(1, inner_h)).max(r.y);
        blit_fill(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 2 + px as i32,
                y: trace_y,
                w: 1,
                h: 2,
            },
            [0x00, 0xFF, 0x00, 0xFF],
        );
    }
    // Crisp 100% / 0% scale labels strictly inside the black graph frame (zero border clipping).
    if r.w >= 48 && r.h >= 28 {
        let lbl_col = [0xFF, 0xFF, 0x00, 0xFF];
        let style = TextStyle::regular(9.0);
        let rx = (r.x + r.w - 28).max(r.x + 3);
        draw_text_rgba32(buf, w, rx, r.y + 3, "100%", lbl_col, style, r.x + r.w - 2);
        let bot_y = (r.y + r.h - 12).max(r.y + 14);
        draw_text_rgba32(buf, w, (r.x + r.w - 18).max(r.x + 3), bot_y, "0%", lbl_col, style, r.x + r.w - 2);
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
    fn all_16_win7_dialogs_and_controls_present() {
        assert_eq!(DIALOGS.len(), 16);
        let expected: &[(u32, usize, i16, i16)] = &[
            (IDD_MAINWND, 1, 288, 274),
            (IDD_TASKPAGE, 4, 280, 238),
            (IDD_PROCPAGE, 3, 280, 238),
            (IDD_SVCPAGE, 2, 280, 238),
            (IDD_PERFPAGE, 49, 280, 238),
            (IDD_NETPAGE, 4, 280, 238),
            (IDD_USERSPAGE, 4, 280, 238),
            (IDD_CREATEDESKTOP, 5, 222, 85),
            (IDD_SELECTPROCCOLS, 18, 230, 222),
            (IDD_AFFINITY, 12, 232, 158),
            (IDD_SELECTUSERCOLS, 7, 200, 96),
            (IDD_SELECTNETCOLS, 10, 248, 142),
            (IDD_MESSAGE, 6, 214, 116),
            (IDD_CONNECT_PASSWORD, 4, 185, 68),
            (IDD_DUMP_PROGRESS, 3, 214, 66),
            (IDD_WAIT_CHAIN, 3, 234, 145),
        ];
        let mut total = 0usize;
        for &(res_id, ctrl_count, cx, cy) in expected {
            let dlg = dialog_by_id(res_id).expect("missing Win7 dialog");
            assert_eq!(dlg.controls.len(), ctrl_count, "dialog {res_id} control count");
            assert_eq!((dlg.cx, dlg.cy), (cx, cy), "dialog {res_id} DLU size");
            assert_eq!(dlg.font_name, "Segoe UI");
            assert_eq!(dlg.font_size, 9);
            total += dlg.controls.len();
        }
        assert_eq!(total, 135);
    }

    #[test]
    fn all_12_menus_10_accels_and_strings_present() {
        assert_eq!(MENUS.len(), 12);
        let expected_menu_ids = [
            IDR_MAINMENU_TASK,
            IDR_MAINMENU_PROC,
            IDR_MAINMENU_SVC,
            IDR_MAINMENU_PERF,
            IDR_MAINMENU_NET,
            IDR_MAINMENU_USER,
            IDR_TASK_CONTEXT,
            IDR_PROC_CONTEXT,
            IDR_SVC_CONTEXT,
            IDR_PERF_CONTEXT,
            IDR_USER_CONTEXT,
            IDR_TRAYMENU,
        ];
        for id in expected_menu_ids {
            let m = menu_by_id(id).expect("missing Win7 menu");
            assert!(count_menu_items(m.items) > 0, "menu {id} empty");
        }
        assert_eq!(ACCEL_MAIN.len(), 10);
        assert_eq!(load_string(IDS_APPTITLE), Some("Windows Task Manager"));
        assert_eq!(load_string(IDS_SVCPAGETITLE), Some("Services"));
        assert_eq!(load_string(IDS_STATUS_PHYSMEM), Some("Physical Memory: %d%%"));
    }

    #[test]
    fn exact_hwnd_creation_order_across_all_6_tabs() {
        let mut mgr = Win7TaskMgrRecomp::new();
        assert_eq!(mgr.main_dialog.dialog_res_id, IDD_MAINWND);
        assert_eq!(mgr.main_dialog.base_units, DialogBaseUnits::SEGOE_UI_9);
        assert_eq!(mgr.main_dialog.children.len(), 1);
        assert_eq!(mgr.main_dialog.children[0].control_id, IDC_TABS);
        assert_eq!(
            mgr.main_dialog.children[0].hwnd,
            Win7TaskMgrRecomp::MAIN_BASE_HWND + 1
        );

        // Tab 0: Applications
        assert_eq!(mgr.active_page.dialog_res_id, IDD_TASKPAGE);
        assert_eq!(
            mgr.active_page
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![IDC_TASKLIST, IDC_TERMINATE, IDC_SWITCHTO, IDM_RUN as u32]
        );
        for (i, c) in mgr.active_page.children.iter().enumerate() {
            assert_eq!(c.hwnd, Win7TaskMgrTab::Applications.base_hwnd() + 1 + i as u32);
        }

        // Tab 1: Processes
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win7TaskMgrTab::Processes.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_PROCPAGE);
        assert_eq!(mgr.active_menu_id, IDR_MAINMENU_PROC);
        assert_eq!(
            mgr.active_page
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![IDC_PROCLIST, IDC_SHOWALL, IDC_ENDPROCESS]
        );

        // Tab 2: Services (new in Win7)
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win7TaskMgrTab::Services.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_SVCPAGE);
        assert_eq!(mgr.active_menu_id, IDR_MAINMENU_SVC);
        assert_eq!(
            mgr.active_page
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![IDC_SVCLIST, IDC_OPEN_SERVICES]
        );
        for (i, c) in mgr.active_page.children.iter().enumerate() {
            assert_eq!(c.hwnd, Win7TaskMgrTab::Services.base_hwnd() + 1 + i as u32);
        }

        // Tab 3: Performance (49 controls including IDC_RESMON)
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win7TaskMgrTab::Performance.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_PERFPAGE);
        assert_eq!(mgr.active_menu_id, IDR_MAINMENU_PERF);
        assert_eq!(mgr.active_page.children.len(), 49);
        assert_eq!(mgr.active_page.children[0].control_id, IDC_CPUGRAPH);
        assert_eq!(
            mgr.active_page.get_dlg_item_text(IDC_TOTAL_PHYSICAL),
            Some("4095")
        );
        assert_eq!(
            mgr.active_page.get_dlg_item_text(IDC_UPTIME),
            Some("0:01:05:42")
        );

        // Tab 4: Networking
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win7TaskMgrTab::Networking.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_NETPAGE);
        assert_eq!(mgr.active_menu_id, IDR_MAINMENU_NET);
        assert_eq!(
            mgr.active_page
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![IDC_NICTREE, IDC_NOADAPTERS, IDC_GRAPHSCROLL, IDC_NETGRAPH_0]
        );

        // Tab 5: Users
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win7TaskMgrTab::Users.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_USERSPAGE);
        assert_eq!(mgr.active_menu_id, IDR_MAINMENU_USER);
        assert_eq!(
            mgr.active_page
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![IDC_USERLIST, IDC_DISCONNECT, IDC_LOGOFF, IDC_SENDMESSAGE]
        );
    }

    #[test]
    fn live_win7_commands_services_resmon_and_render() {
        let mut mgr = Win7TaskMgrRecomp::new();

        // WM_SIZE resizes main dialog and active page.
        let lparam = ((480u32) << 16) | 520u32;
        assert!(mgr.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(mgr.main_dialog.client_size.w, 520);
        assert_eq!(mgr.main_dialog.client_size.h, 480);

        // Win7 status bar shows Physical Memory %.
        let (p0, p1, p2) = mgr.status_bar_text();
        assert_eq!(p0, "Processes: 42");
        assert_eq!(p1, "CPU Usage: 4%");
        assert_eq!(p2, "Physical Memory: 32%");

        // Accelerator Ctrl+Tab cycles Applications -> Processes -> Services.
        assert_eq!(mgr.translate_accelerator(0x000B, 0x0009), Some(IDM_NEXTTAB));
        assert_eq!(mgr.active_tab, Win7TaskMgrTab::Processes);

        // Win7 Process commands: UAC Show All, Create Dump File, Open File Location.
        assert!(mgr.wm_command(IDC_SHOWALL as u16));
        assert!(mgr.show_all_users);
        assert!(mgr.wm_command(IDM_PROC_CREATEDUMP));
        assert!(mgr.wm_command(IDM_PROC_OPENLOCATION));
        assert!(mgr
            .events
            .contains(&Win7TaskMgrEvent::CreateDumpFile(2912)));
        assert!(mgr
            .events
            .contains(&Win7TaskMgrEvent::OpenFileLocation(2912)));

        // Advance to Services tab and exercise Stop / Start / Open Services / Go to Process.
        assert_eq!(mgr.translate_accelerator(0x000B, 0x0009), Some(IDM_NEXTTAB));
        assert_eq!(mgr.active_tab, Win7TaskMgrTab::Services);
        assert!(mgr.wm_command(IDC_OPEN_SERVICES as u16));
        assert!(mgr.wm_command(IDM_SVC_STOP));
        assert_eq!(mgr.services[0].status, Win7ServiceStatus::Stopped);
        assert!(mgr.wm_command(IDM_SVC_START));
        assert_eq!(mgr.services[0].status, Win7ServiceStatus::Running);
        assert!(mgr.wm_command(IDM_SVC_GOTOPROCESS));
        assert_eq!(mgr.active_tab, Win7TaskMgrTab::Processes);

        // Performance tab: Resource Monitor button + Aero render_rgba32 with dark graph grids.
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, Win7TaskMgrTab::Performance.index()));
        assert!(mgr.wm_command(IDC_RESMON as u16));
        assert!(mgr
            .events
            .contains(&Win7TaskMgrEvent::LaunchResourceMonitor));

        let rgba = mgr.render_rgba32(520, 480);
        assert_eq!(rgba.len(), 520 * 480 * 4);
        // Verify green graph grid pixels and Aero background are both rendered.
        assert!(rgba.chunks_exact(4).any(|px| px == [0x00, 0xFF, 0x00, 0xFF]));
        assert!(rgba.chunks_exact(4).any(|px| px == [0xF0, 0xF0, 0xF0, 0xFF]));

        // Exit command closes cleanly.
        assert!(mgr.wm_command(IDM_EXIT));
        assert!(mgr.closed);
        assert!(mgr.events.contains(&Win7TaskMgrEvent::ExitRequested));
    }

    #[test]
    fn win7_column_sorting_resize_buttons_and_scrolling_perf_graph() {
        let mut mgr = Win7TaskMgrRecomp::new();
        mgr.size_child_page(560, 460);
        assert!(mgr.on_tcn_selchange(Win7TaskMgrTab::Processes.index()));

        // Click Memory header -> descending sort (explorer.exe 31600 K first).
        let lr = mgr.page_control_screen_rect(IDC_PROCLIST).unwrap();
        let cols = mgr.process_column_rects(lr);
        let mem_r = cols[3].2;
        let lp_mem = (((mem_r.y + 8) as u32) << 16) | ((mem_r.x + mem_r.w / 2) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_mem));
        assert_eq!(mgr.sort_column, Win7ProcessSortColumn::Memory);
        assert!(!mgr.sort_ascending);
        assert!(mgr.processes[0].private_working_set_kb >= mgr.processes[1].private_working_set_kb);

        // Column resize and narrow viewport reflow.
        assert_eq!(mgr.resize_column(0, 160), 160);
        mgr.size_child_page(300, 240);
        let narrow_lr = mgr.page_control_screen_rect(IDC_PROCLIST).unwrap();
        let narrow_cols = mgr.process_column_rects(narrow_lr);
        assert_eq!(
            narrow_cols[4].2.x + narrow_cols[4].2.w,
            narrow_lr.x + narrow_lr.w
        );

        // Performance tab WM_TIMER ticks advance scrolling history.
        assert!(mgr.on_tcn_selchange(Win7TaskMgrTab::Performance.index()));
        mgr.size_child_page(560, 460);
        let before = mgr.render_rgba32(560, 460);
        let len_before = mgr.cpu_history.len();
        for _ in 0..4 {
            assert!(mgr.dispatch_message(WM_TIMER, 1, 0));
        }
        assert_eq!(mgr.cpu_history.len(), (len_before + 4).min(60));
        assert_ne!(before, mgr.render_rgba32(560, 460));
    }
}
