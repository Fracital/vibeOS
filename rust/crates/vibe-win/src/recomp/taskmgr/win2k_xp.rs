//! Reassembled Windows 2000/XP Task Manager (`taskmgr.exe`).
//!
//! All 15 `RT_DIALOG` templates (211 controls), 11 `RT_MENU` trees, 10 `RT_ACCELERATOR`
//! entries, and 198 `RT_STRING` entries are extracted verbatim from the authentic
//! Windows XP x86 `taskmgr.exe` `.rsrc` section.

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
pub const PE_BYTES: usize = 135_680;
pub const PE_ENTRY_RVA: u32 = 0x5944;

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

// RT_DIALOG resource IDs
pub const IDD_MAINWND: u32 = 105;
pub const IDD_PERFPAGE: u32 = 108;
pub const IDD_NETPAGE: u32 = 109;
pub const IDD_PROCPAGE: u32 = 110;
pub const IDD_TASKPAGE: u32 = 112;
pub const IDD_CREATEDESKTOP: u32 = 116;
pub const IDD_SELECTPROCCOLS: u32 = 121;
pub const IDD_AFFINITY: u32 = 124;
pub const IDD_SELECTUSERCOLS: u32 = 129;
pub const IDD_SHADOWWARN: u32 = 214;
pub const IDD_SHADOWSTART: u32 = 240;
pub const IDD_MESSAGE: u32 = 250;
pub const IDD_CONNECT_PASSWORD: u32 = 440;
pub const IDD_SELECTNETCOLS: u32 = 2409;
pub const IDD_USERSPAGE: u32 = 3000;

// RT_MENU resource IDs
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
pub const IDR_SHUTDOWN: u32 = 4001;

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
pub const IDC_FILE_CACHE: u32 = 1015;
pub const IDC_COMMIT_LIMIT: u32 = 1017;
pub const IDC_COMMIT_PEAK: u32 = 1018;
pub const IDC_KERNEL_TOTAL: u32 = 1019;
pub const IDC_KERNEL_PAGED: u32 = 1026;
pub const IDC_TOTAL_HANDLES: u32 = 1034;
pub const IDC_TOTAL_THREADS: u32 = 1036;
pub const IDC_TOTAL_PROCESSES: u32 = 1038;
pub const IDC_KERNEL_NONPAGED: u32 = 1040;
pub const IDC_SWITCHTO: u32 = 1048;
pub const IDC_BRINGTOFRONT: u32 = 1049;
pub const IDC_TERMINATE: u32 = 1050;
pub const IDC_TASKLIST: u32 = 1053;
pub const IDC_CPUHIST_0: u32 = 1075;
pub const IDC_NICTREE: u32 = 2600;
pub const IDC_NOADAPTERS: u32 = 2603;
pub const IDC_GRAPHSCROLL: u32 = 2606;
pub const IDC_USERLIST: u32 = 3002;
pub const IDC_SENDMESSAGE: u32 = 3210;
pub const IDC_DISCONNECT: u32 = 3212;
pub const IDC_LOGOFF: u32 = 3215;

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
pub const IDM_PROC_TERMINATE: u16 = 40028;
pub const IDM_TASK_SWITCHTO: u16 = 40044;
pub const IDM_TASK_ENDTASK: u16 = 40046;
pub const IDM_HELP: u16 = 40049;
pub const IDM_REFRESH: u16 = 40053;
pub const IDM_KERNELTIMES: u16 = 40056;
pub const IDM_HIDE: u16 = 40063;
pub const IDM_HIDEWHENMIN: u16 = 40065;
pub const IDM_SHOW16BIT: u16 = 40098;
pub const IDM_NEXTTAB: u16 = 40100;
pub const IDM_PREVTAB: u16 = 40101;
pub const IDM_PROC_TERMINATETREE: u16 = 40105;

// Key RT_STRING IDs
pub const IDS_PERFPAGETITLE: u32 = 10000;
pub const IDS_APPTITLE: u32 = 10003;
pub const IDS_PROCPAGETITLE: u32 = 10004;
pub const IDS_TASKPAGETITLE: u32 = 10021;
pub const IDS_NETPAGETITLE: u32 = 10030;
pub const IDS_USERPAGETITLE: u32 = 3001;

/// Extracted PE `RT_MENU` descriptor with its resource ID and root item slice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompMenuSpec {
    pub res_id: u32,
    pub items: &'static [RecompMenuItem],
}

// ---------------------------------------------------------------------------
// All 15 authentic RT_DIALOG templates (211 controls)
// ---------------------------------------------------------------------------

pub const DLG_MAINWND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1000, class_name: "SysTabControl32", text: "Tab1", style: 0x50010000, ex_style: 0x00000000, x: 3, y: 3, cx: 91, cy: 116 },
];

pub const DLG_MAINWND: RecompDialogSpec = RecompDialogSpec {
    res_id: 105,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x82C4004C,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 264,
    cy: 247,
    controls: DLG_MAINWND_CONTROLS,
};

pub const DLG_PERFPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1004, class_name: "BUTTON", text: "CPU Usage Display", style: 0x5800000B, ex_style: 0x00000200, x: 14, y: 17, cx: 48, cy: 44 },
    RecompControlSpec { id: 1005, class_name: "BUTTON", text: "Memory Usage Display", style: 0x5800000B, ex_style: 0x00000200, x: 14, y: 77, cx: 48, cy: 44 },
    RecompControlSpec { id: 1006, class_name: "BUTTON", text: "Memory Usage History", style: 0x5800000B, ex_style: 0x00000200, x: 82, y: 77, cx: 48, cy: 44 },
    RecompControlSpec { id: 1033, class_name: "STATIC", text: "Handles", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 139, cx: 32, cy: 8 },
    RecompControlSpec { id: 1034, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 59, y: 139, cx: 57, cy: 8 },
    RecompControlSpec { id: 1035, class_name: "STATIC", text: "Threads", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 148, cx: 32, cy: 8 },
    RecompControlSpec { id: 1036, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 59, y: 148, cx: 57, cy: 8 },
    RecompControlSpec { id: 1037, class_name: "STATIC", text: "Processes", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 157, cx: 34, cy: 8 },
    RecompControlSpec { id: 1038, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 59, y: 157, cx: 57, cy: 8 },
    RecompControlSpec { id: 1025, class_name: "STATIC", text: "Total", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 183, cx: 32, cy: 8 },
    RecompControlSpec { id: 1014, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 59, y: 183, cx: 57, cy: 8 },
    RecompControlSpec { id: 1027, class_name: "STATIC", text: "Limit", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 192, cx: 32, cy: 8 },
    RecompControlSpec { id: 1017, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 59, y: 192, cx: 57, cy: 8 },
    RecompControlSpec { id: 1028, class_name: "STATIC", text: "Peak", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 201, cx: 32, cy: 8 },
    RecompControlSpec { id: 1018, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 59, y: 201, cx: 57, cy: 8 },
    RecompControlSpec { id: 1021, class_name: "STATIC", text: "Total", style: 0x50020000, ex_style: 0x00000000, x: 136, y: 139, cx: 32, cy: 8 },
    RecompControlSpec { id: 1012, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 182, y: 139, cx: 57, cy: 8 },
    RecompControlSpec { id: 1022, class_name: "STATIC", text: "Available", style: 0x50020000, ex_style: 0x00000000, x: 136, y: 148, cx: 32, cy: 8 },
    RecompControlSpec { id: 1013, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 182, y: 148, cx: 57, cy: 8 },
    RecompControlSpec { id: 1023, class_name: "STATIC", text: "System Cache", style: 0x50020000, ex_style: 0x00000000, x: 136, y: 157, cx: 68, cy: 8 },
    RecompControlSpec { id: 1015, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 182, y: 157, cx: 57, cy: 8 },
    RecompControlSpec { id: 1030, class_name: "STATIC", text: "Total", style: 0x50020000, ex_style: 0x00000000, x: 136, y: 183, cx: 32, cy: 8 },
    RecompControlSpec { id: 1019, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 182, y: 183, cx: 57, cy: 8 },
    RecompControlSpec { id: 1031, class_name: "STATIC", text: "Paged", style: 0x50020000, ex_style: 0x00000000, x: 136, y: 192, cx: 32, cy: 8 },
    RecompControlSpec { id: 1026, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 182, y: 192, cx: 57, cy: 8 },
    RecompControlSpec { id: 1039, class_name: "STATIC", text: "Nonpaged", style: 0x50020000, ex_style: 0x00000000, x: 136, y: 201, cx: 34, cy: 8 },
    RecompControlSpec { id: 1040, class_name: "EDIT", text: "", style: 0x50000882, ex_style: 0x00000000, x: 182, y: 201, cx: 57, cy: 8 },
    RecompControlSpec { id: 4294967295, class_name: "DavesFrameClass", text: "CPU Usage", style: 0x50000007, ex_style: 0x00000004, x: 8, y: 5, cx: 60, cy: 60 },
    RecompControlSpec { id: 1064, class_name: "DavesFrameClass", text: "PF Usage", style: 0x50000007, ex_style: 0x00000004, x: 8, y: 67, cx: 60, cy: 60 },
    RecompControlSpec { id: 1002, class_name: "DavesFrameClass", text: "Page File Usage History", style: 0x50000007, ex_style: 0x00000004, x: 78, y: 67, cx: 60, cy: 60 },
    RecompControlSpec { id: 1032, class_name: "DavesFrameClass", text: "Totals", style: 0x50000007, ex_style: 0x00000004, x: 8, y: 129, cx: 113, cy: 39 },
    RecompControlSpec { id: 1075, class_name: "BUTTON", text: "CPU Usage History", style: 0x5800000B, ex_style: 0x00000200, x: 82, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1076, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 89, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1077, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 96, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1078, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 102, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1079, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 109, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1080, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 116, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1081, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 122, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1082, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 129, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1083, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 137, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1084, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 145, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1085, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 152, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1086, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 159, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1087, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 166, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1088, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 173, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1089, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 180, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1090, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 187, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1091, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 194, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1092, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 201, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1093, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 208, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1094, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 214, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1095, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 221, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1096, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 228, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1097, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 234, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1098, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 241, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1099, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 249, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1100, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 257, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1101, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 264, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1102, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 271, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1103, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 278, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1104, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 285, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1105, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 292, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1106, class_name: "BUTTON", text: "CPU Usage History", style: 0x4800000B, ex_style: 0x00000200, x: 299, y: 15, cx: 6, cy: 44 },
    RecompControlSpec { id: 1001, class_name: "DavesFrameClass", text: "CPU Usage History", style: 0x50000007, ex_style: 0x00000004, x: 78, y: 5, cx: 8, cy: 60 },
    RecompControlSpec { id: 1020, class_name: "DavesFrameClass", text: "Physical Memory (K)", style: 0x50000007, ex_style: 0x00000004, x: 130, y: 129, cx: 114, cy: 39 },
    RecompControlSpec { id: 1024, class_name: "DavesFrameClass", text: "Commit Charge (K)", style: 0x50000007, ex_style: 0x00000004, x: 8, y: 173, cx: 113, cy: 39 },
    RecompControlSpec { id: 1029, class_name: "DavesFrameClass", text: "Kernel Memory (K)", style: 0x50000007, ex_style: 0x00000004, x: 130, y: 173, cx: 114, cy: 39 },
];

pub const DLG_PERFPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: 108,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000448,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 438,
    cy: 303,
    controls: DLG_PERFPAGE_CONTROLS,
};

pub const DLG_NETPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 2600, class_name: "SysListView32", text: "Totals", style: 0x50810005, ex_style: 0x00000000, x: 9, y: 9, cx: 376, cy: 131 },
    RecompControlSpec { id: 2603, class_name: "STATIC", text: "No Active Network Adapters Found.", style: 0x50020001, ex_style: 0x00000000, x: 14, y: 139, cx: 32, cy: 8 },
    RecompControlSpec { id: 2606, class_name: "SCROLLBAR", text: "", style: 0x50010001, ex_style: 0x00000000, x: 290, y: 5, cx: 10, cy: 136 },
];

pub const DLG_NETPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: 109,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000448,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 438,
    cy: 303,
    controls: DLG_NETPAGE_CONTROLS,
};

pub const DLG_PROCPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1009, class_name: "SysListView32", text: "Processes", style: 0x50810005, ex_style: 0x00000000, x: 9, y: 9, cx: 376, cy: 131 },
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "&Show processes from all users", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 144, cx: 120, cy: 10 },
    RecompControlSpec { id: 1010, class_name: "BUTTON", text: "&End Process", style: 0x50010000, ex_style: 0x00000000, x: 320, y: 144, cx: 66, cy: 14 },
];

pub const DLG_PROCPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: 110,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4200044C,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 393,
    cy: 197,
    controls: DLG_PROCPAGE_CONTROLS,
};

pub const DLG_TASKPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1053, class_name: "SysListView32", text: "Tasks", style: 0x50810001, ex_style: 0x00000000, x: 9, y: 9, cx: 378, cy: 139 },
    RecompControlSpec { id: 1050, class_name: "BUTTON", text: "&End Task", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 152, cx: 53, cy: 14 },
    RecompControlSpec { id: 1048, class_name: "BUTTON", text: "&Switch To", style: 0x50010001, ex_style: 0x00000000, x: 280, y: 152, cx: 53, cy: 14 },
    RecompControlSpec { id: 40001, class_name: "BUTTON", text: "&New Task...", style: 0x50010000, ex_style: 0x00000000, x: 336, y: 152, cx: 53, cy: 14 },
];

pub const DLG_TASKPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: 112,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4200044C,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 393,
    cy: 177,
    controls: DLG_TASKPAGE_CONTROLS,
};

pub const DLG_CREATEDESKTOP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 108, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 162, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 1058, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 41, y: 30, cx: 172, cy: 14 },
    RecompControlSpec { id: 1059, class_name: "BUTTON", text: "Create an &Explorer on the new desktop", style: 0x50010003, ex_style: 0x00000000, x: 41, y: 46, cx: 158, cy: 10 },
    RecompControlSpec { id: 4294967295, class_name: "STATIC", text: "Enter the name that will identify the new desktop.", style: 0x50020000, ex_style: 0x00000000, x: 41, y: 10, cx: 155, cy: 8 },
    RecompControlSpec { id: 4294967295, class_name: "STATIC", text: "#107", style: 0x50000003, ex_style: 0x00000000, x: 8, y: 3, cx: 18, cy: 20 },
    RecompControlSpec { id: 4294967295, class_name: "STATIC", text: "Desktop:", style: 0x50020000, ex_style: 0x00000000, x: 4, y: 33, cx: 30, cy: 8 },
];

pub const DLG_CREATEDESKTOP: RecompDialogSpec = RecompDialogSpec {
    res_id: 116,
    title: "Create New Desktop",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C810C8,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 222,
    cy: 85,
    controls: DLG_CREATEDESKTOP_CONTROLS,
};

pub const DLG_SELECTPROCCOLS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 83, y: 176, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 137, y: 176, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Select the columns that will appear on the Process page of the Task Manager.", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 4, cx: 177, cy: 19 },
    RecompControlSpec { id: 1061, class_name: "BUTTON", text: "&Image Name", style: 0x58010003, ex_style: 0x00000000, x: 7, y: 26, cx: 87, cy: 10 },
    RecompControlSpec { id: 1062, class_name: "BUTTON", text: "&PID (Process Identifier)", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 37, cx: 87, cy: 10 },
    RecompControlSpec { id: 1063, class_name: "BUTTON", text: "&CPU Usage", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 48, cx: 87, cy: 10 },
    RecompControlSpec { id: 1064, class_name: "BUTTON", text: "CPU Tim&e", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 59, cx: 87, cy: 10 },
    RecompControlSpec { id: 1065, class_name: "BUTTON", text: "&Memory Usage", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 70, cx: 87, cy: 10 },
    RecompControlSpec { id: 1066, class_name: "BUTTON", text: "Memory Usage &Delta", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 81, cx: 87, cy: 10 },
    RecompControlSpec { id: 1075, class_name: "BUTTON", text: "Pea&k Memory Usage", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 92, cx: 92, cy: 10 },
    RecompControlSpec { id: 1067, class_name: "BUTTON", text: "Page &Faults", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 103, cx: 87, cy: 10 },
    RecompControlSpec { id: 1084, class_name: "BUTTON", text: "&USER Objects", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 114, cx: 87, cy: 10 },
    RecompControlSpec { id: 2032, class_name: "BUTTON", text: "I/O Reads", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 125, cx: 87, cy: 10 },
    RecompControlSpec { id: 2035, class_name: "BUTTON", text: "I/O Read Bytes", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 136, cx: 87, cy: 10 },
    RecompControlSpec { id: 1087, class_name: "BUTTON", text: "&Session ID", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 147, cx: 63, cy: 10 },
    RecompControlSpec { id: 1088, class_name: "BUTTON", text: "User &Name", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 158, cx: 63, cy: 10 },
    RecompControlSpec { id: 1068, class_name: "BUTTON", text: "Page F&aults Delta", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 26, cx: 87, cy: 10 },
    RecompControlSpec { id: 1069, class_name: "BUTTON", text: "&Virtual Memory Size", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 37, cx: 87, cy: 10 },
    RecompControlSpec { id: 1070, class_name: "BUTTON", text: "Pa&ged Pool", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 48, cx: 87, cy: 10 },
    RecompControlSpec { id: 1071, class_name: "BUTTON", text: "N&on-paged Pool", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 59, cx: 87, cy: 10 },
    RecompControlSpec { id: 1072, class_name: "BUTTON", text: "Base P&riority", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 70, cx: 87, cy: 10 },
    RecompControlSpec { id: 1073, class_name: "BUTTON", text: "&Handle Count", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 81, cx: 87, cy: 10 },
    RecompControlSpec { id: 1074, class_name: "BUTTON", text: "&Thread Count", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 92, cx: 87, cy: 10 },
    RecompControlSpec { id: 1085, class_name: "BUTTON", text: "GDI Ob&jects", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 103, cx: 87, cy: 10 },
    RecompControlSpec { id: 2033, class_name: "BUTTON", text: "I/O Writes", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 114, cx: 87, cy: 10 },
    RecompControlSpec { id: 2036, class_name: "BUTTON", text: "I/O Write Bytes", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 125, cx: 87, cy: 10 },
    RecompControlSpec { id: 2034, class_name: "BUTTON", text: "I/O Other", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 136, cx: 87, cy: 10 },
    RecompControlSpec { id: 2037, class_name: "BUTTON", text: "I/O Other Bytes", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 147, cx: 87, cy: 10 },
];

pub const DLG_SELECTPROCCOLS: RecompDialogSpec = RecompDialogSpec {
    res_id: 121,
    title: "Select Columns",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C8,
    ex_style: 0x00000000,
    x: 20,
    y: 20,
    cx: 195,
    cy: 198,
    controls: DLG_SELECTPROCCOLS_CONTROLS,
};

pub const DLG_AFFINITY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 2000, class_name: "BUTTON", text: "CPU 0", style: 0x50010003, ex_style: 0x00000000, x: 13, y: 35, cx: 37, cy: 10 },
    RecompControlSpec { id: 2001, class_name: "BUTTON", text: "CPU 1", style: 0x50010003, ex_style: 0x00000000, x: 13, y: 47, cx: 37, cy: 10 },
    RecompControlSpec { id: 2002, class_name: "BUTTON", text: "CPU 2", style: 0x50010003, ex_style: 0x00000000, x: 13, y: 59, cx: 37, cy: 10 },
    RecompControlSpec { id: 2003, class_name: "BUTTON", text: "CPU 3", style: 0x50010003, ex_style: 0x00000000, x: 13, y: 71, cx: 37, cy: 10 },
    RecompControlSpec { id: 2004, class_name: "BUTTON", text: "CPU 4", style: 0x50010003, ex_style: 0x00000000, x: 13, y: 83, cx: 37, cy: 10 },
    RecompControlSpec { id: 2005, class_name: "BUTTON", text: "CPU 5", style: 0x50010003, ex_style: 0x00000000, x: 13, y: 95, cx: 37, cy: 10 },
    RecompControlSpec { id: 2006, class_name: "BUTTON", text: "CPU 6", style: 0x50010003, ex_style: 0x00000000, x: 13, y: 107, cx: 37, cy: 10 },
    RecompControlSpec { id: 2007, class_name: "BUTTON", text: "CPU 7", style: 0x50010003, ex_style: 0x00000000, x: 13, y: 119, cx: 37, cy: 10 },
    RecompControlSpec { id: 2008, class_name: "BUTTON", text: "CPU 8", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 35, cx: 37, cy: 10 },
    RecompControlSpec { id: 2009, class_name: "BUTTON", text: "CPU 9", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 47, cx: 37, cy: 10 },
    RecompControlSpec { id: 2010, class_name: "BUTTON", text: "CPU 10", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 59, cx: 41, cy: 10 },
    RecompControlSpec { id: 2011, class_name: "BUTTON", text: "CPU 11", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 71, cx: 41, cy: 10 },
    RecompControlSpec { id: 2012, class_name: "BUTTON", text: "CPU 12", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 83, cx: 41, cy: 10 },
    RecompControlSpec { id: 2013, class_name: "BUTTON", text: "CPU 13", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 95, cx: 41, cy: 10 },
    RecompControlSpec { id: 2014, class_name: "BUTTON", text: "CPU 14", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 107, cx: 41, cy: 10 },
    RecompControlSpec { id: 2015, class_name: "BUTTON", text: "CPU 15", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 119, cx: 41, cy: 10 },
    RecompControlSpec { id: 2016, class_name: "BUTTON", text: "CPU 16", style: 0x50010003, ex_style: 0x00000000, x: 119, y: 35, cx: 41, cy: 10 },
    RecompControlSpec { id: 2017, class_name: "BUTTON", text: "CPU 17", style: 0x50010003, ex_style: 0x00000000, x: 119, y: 47, cx: 41, cy: 10 },
    RecompControlSpec { id: 2018, class_name: "BUTTON", text: "CPU 18", style: 0x50010003, ex_style: 0x00000000, x: 119, y: 59, cx: 41, cy: 10 },
    RecompControlSpec { id: 2019, class_name: "BUTTON", text: "CPU 19", style: 0x50010003, ex_style: 0x00000000, x: 119, y: 71, cx: 41, cy: 10 },
    RecompControlSpec { id: 2020, class_name: "BUTTON", text: "CPU 20", style: 0x50010003, ex_style: 0x00000000, x: 119, y: 83, cx: 41, cy: 10 },
    RecompControlSpec { id: 2021, class_name: "BUTTON", text: "CPU 21", style: 0x50010003, ex_style: 0x00000000, x: 119, y: 95, cx: 41, cy: 10 },
    RecompControlSpec { id: 2022, class_name: "BUTTON", text: "CPU 22", style: 0x50010003, ex_style: 0x00000000, x: 119, y: 107, cx: 41, cy: 10 },
    RecompControlSpec { id: 2023, class_name: "BUTTON", text: "CPU 23", style: 0x50010003, ex_style: 0x00000000, x: 119, y: 119, cx: 41, cy: 10 },
    RecompControlSpec { id: 2024, class_name: "BUTTON", text: "CPU 24", style: 0x50010003, ex_style: 0x00000000, x: 178, y: 35, cx: 38, cy: 10 },
    RecompControlSpec { id: 2025, class_name: "BUTTON", text: "CPU 25", style: 0x50010003, ex_style: 0x00000000, x: 178, y: 47, cx: 38, cy: 10 },
    RecompControlSpec { id: 2026, class_name: "BUTTON", text: "CPU 26", style: 0x50010003, ex_style: 0x00000000, x: 178, y: 59, cx: 38, cy: 10 },
    RecompControlSpec { id: 2027, class_name: "BUTTON", text: "CPU 27", style: 0x50010003, ex_style: 0x00000000, x: 178, y: 71, cx: 38, cy: 10 },
    RecompControlSpec { id: 2028, class_name: "BUTTON", text: "CPU 28", style: 0x50010003, ex_style: 0x00000000, x: 178, y: 83, cx: 38, cy: 10 },
    RecompControlSpec { id: 2029, class_name: "BUTTON", text: "CPU 29", style: 0x50010003, ex_style: 0x00000000, x: 178, y: 95, cx: 38, cy: 10 },
    RecompControlSpec { id: 2030, class_name: "BUTTON", text: "CPU 30", style: 0x50010003, ex_style: 0x00000000, x: 178, y: 107, cx: 38, cy: 10 },
    RecompControlSpec { id: 2031, class_name: "BUTTON", text: "CPU 31", style: 0x50010003, ex_style: 0x00000000, x: 178, y: 119, cx: 38, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 121, y: 138, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 175, y: 138, cx: 50, cy: 14 },
    RecompControlSpec { id: 4294967295, class_name: "STATIC", text: "The Processor Affinity setting controls which CPUs the process will be allowed to execute on.", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 6, cx: 218, cy: 19 },
];

pub const DLG_AFFINITY: RecompDialogSpec = RecompDialogSpec {
    res_id: 124,
    title: "Processor Affinity",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C8,
    ex_style: 0x00000000,
    x: 20,
    y: 20,
    cx: 232,
    cy: 157,
    controls: DLG_AFFINITY_CONTROLS,
};

pub const DLG_SELECTUSERCOLS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 89, y: 71, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 143, y: 71, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Select the columns that will appear on the Users page of the Task Manager.", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 4, cx: 177, cy: 19 },
    RecompControlSpec { id: 1076, class_name: "BUTTON", text: "&User Name", style: 0x58010003, ex_style: 0x00000000, x: 7, y: 26, cx: 87, cy: 10 },
    RecompControlSpec { id: 1077, class_name: "BUTTON", text: "&ID", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 37, cx: 87, cy: 10 },
    RecompControlSpec { id: 1078, class_name: "BUTTON", text: "&Status", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 47, cx: 87, cy: 10 },
    RecompControlSpec { id: 1081, class_name: "BUTTON", text: "&Client Name", style: 0x50010003, ex_style: 0x00000000, x: 106, y: 36, cx: 87, cy: 10 },
    RecompControlSpec { id: 1079, class_name: "BUTTON", text: "S&ession", style: 0x50010003, ex_style: 0x00000000, x: 106, y: 47, cx: 87, cy: 10 },
];

pub const DLG_SELECTUSERCOLS: RecompDialogSpec = RecompDialogSpec {
    res_id: 129,
    title: "Select Columns",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 200,
    cy: 92,
    controls: DLG_SELECTUSERCOLS_CONTROLS,
};

pub const DLG_SHADOWWARN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Please wait while Terminal Services establishes the remote control session...", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 7, cx: 198, cy: 18 },
];

pub const DLG_SHADOWWARN: RecompDialogSpec = RecompDialogSpec {
    res_id: 214,
    title: "Remote Control",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C000C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 212,
    cy: 78,
    controls: DLG_SHADOWWARN_CONTROLS,
};

pub const DLG_SHADOWSTART_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 4294967295, class_name: "BUTTON", text: "Hot key", style: 0x50020007, ex_style: 0x00000000, x: 7, y: 7, cx: 207, cy: 69 },
    RecompControlSpec { id: 397, class_name: "STATIC", text: "To end a remote control session, press this key, plus the keys selected below:", style: 0x50020000, ex_style: 0x00000000, x: 16, y: 20, cx: 135, cy: 24 },
    RecompControlSpec { id: 396, class_name: "STATIC", text: "To end a remote control session, press this key on the numeric keypad, plus the keys selected below:", style: 0x50020000, ex_style: 0x00000000, x: 16, y: 20, cx: 135, cy: 32 },
    RecompControlSpec { id: 241, class_name: "COMBOBOX", text: "", style: 0x50210003, ex_style: 0x00000000, x: 157, y: 19, cx: 48, cy: 46 },
    RecompControlSpec { id: 242, class_name: "BUTTON", text: "Shift", style: 0x50030003, ex_style: 0x00000000, x: 17, y: 58, cx: 26, cy: 10 },
    RecompControlSpec { id: 243, class_name: "BUTTON", text: "Ctrl", style: 0x50010003, ex_style: 0x00000000, x: 65, y: 58, cx: 30, cy: 10 },
    RecompControlSpec { id: 244, class_name: "BUTTON", text: "Alt", style: 0x50010003, ex_style: 0x00000000, x: 114, y: 58, cx: 26, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50030001, ex_style: 0x00000000, x: 56, y: 86, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 110, y: 86, cx: 50, cy: 14 },
    RecompControlSpec { id: 57670, class_name: "BUTTON", text: "&Help", style: 0x50010000, ex_style: 0x00000000, x: 164, y: 86, cx: 50, cy: 14 },
];

pub const DLG_SHADOWSTART: RecompDialogSpec = RecompDialogSpec {
    res_id: 240,
    title: "Remote Control",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000400,
    x: 50,
    y: 50,
    cx: 221,
    cy: 108,
    controls: DLG_SHADOWSTART_CONTROLS,
};

pub const DLG_MESSAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 4294967295, class_name: "STATIC", text: "&Message title:", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 7, cx: 200, cy: 8 },
    RecompControlSpec { id: 251, class_name: "EDIT", text: "", style: 0x50810044, ex_style: 0x00000000, x: 7, y: 17, cx: 200, cy: 25 },
    RecompControlSpec { id: 4294967295, class_name: "STATIC", text: "Me&ssage:", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 50, cx: 200, cy: 8 },
    RecompControlSpec { id: 252, class_name: "EDIT", text: "", style: 0x50810044, ex_style: 0x00000000, x: 7, y: 60, cx: 200, cy: 25 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50030001, ex_style: 0x00000000, x: 49, y: 95, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 103, y: 95, cx: 50, cy: 14 },
    RecompControlSpec { id: 57670, class_name: "BUTTON", text: "&Help", style: 0x50010000, ex_style: 0x00000000, x: 157, y: 95, cx: 50, cy: 14 },
];

pub const DLG_MESSAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: 250,
    title: "Send Message",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000400,
    x: 50,
    y: 50,
    cx: 214,
    cy: 116,
    controls: DLG_MESSAGE_CONTROLS,
};

pub const DLG_CONNECT_PASSWORD_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 441, class_name: "STATIC", text: "Enter the selected User's password:", style: 0x50020001, ex_style: 0x00000000, x: 5, y: 10, cx: 175, cy: 8 },
    RecompControlSpec { id: 442, class_name: "EDIT", text: "", style: 0x508100A0, ex_style: 0x00000000, x: 58, y: 25, cx: 68, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50030001, ex_style: 0x00000000, x: 30, y: 50, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 101, y: 50, cx: 50, cy: 14 },
];

pub const DLG_CONNECT_PASSWORD: RecompDialogSpec = RecompDialogSpec {
    res_id: 440,
    title: "Connect Password Required",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 50,
    y: 50,
    cx: 185,
    cy: 68,
    controls: DLG_CONNECT_PASSWORD_CONTROLS,
};

pub const DLG_SELECTNETCOLS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 83, y: 176, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 137, y: 176, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Select the columns that will appear on the Networking page of the Task Manager.", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 4, cx: 177, cy: 19 },
    RecompControlSpec { id: 50100, class_name: "BUTTON", text: "Network Adapter Name", style: 0x58010003, ex_style: 0x00000000, x: 7, y: 26, cx: 117, cy: 10 },
    RecompControlSpec { id: 50101, class_name: "BUTTON", text: "Adapter Description", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 37, cx: 117, cy: 10 },
    RecompControlSpec { id: 50102, class_name: "BUTTON", text: "Network Utilization", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 48, cx: 117, cy: 10 },
    RecompControlSpec { id: 50103, class_name: "BUTTON", text: "Link Speed", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 59, cx: 117, cy: 10 },
    RecompControlSpec { id: 50104, class_name: "BUTTON", text: "State", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 70, cx: 117, cy: 10 },
    RecompControlSpec { id: 50105, class_name: "BUTTON", text: "Bytes Sent Throughput", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 81, cx: 117, cy: 10 },
    RecompControlSpec { id: 50106, class_name: "BUTTON", text: "Bytes Received Throughput", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 92, cx: 117, cy: 10 },
    RecompControlSpec { id: 50107, class_name: "BUTTON", text: "Bytes Throughput", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 103, cx: 117, cy: 10 },
    RecompControlSpec { id: 50108, class_name: "BUTTON", text: "Bytes Sent", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 114, cx: 117, cy: 10 },
    RecompControlSpec { id: 50109, class_name: "BUTTON", text: "Bytes Received", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 125, cx: 117, cy: 10 },
    RecompControlSpec { id: 50110, class_name: "BUTTON", text: "Bytes", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 136, cx: 117, cy: 10 },
    RecompControlSpec { id: 50111, class_name: "BUTTON", text: "Bytes Sent/Interval", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 147, cx: 117, cy: 10 },
    RecompControlSpec { id: 50112, class_name: "BUTTON", text: "Bytes Received/Interval", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 158, cx: 117, cy: 10 },
    RecompControlSpec { id: 50113, class_name: "BUTTON", text: "Bytes/Interval", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 26, cx: 117, cy: 10 },
    RecompControlSpec { id: 50114, class_name: "BUTTON", text: "Unicasts Sent", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 37, cx: 117, cy: 10 },
    RecompControlSpec { id: 50115, class_name: "BUTTON", text: "Unicasts Received", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 48, cx: 117, cy: 10 },
    RecompControlSpec { id: 50116, class_name: "BUTTON", text: "Unicasts", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 59, cx: 117, cy: 10 },
    RecompControlSpec { id: 50117, class_name: "BUTTON", text: "Unicasts Sent/Interval", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 70, cx: 117, cy: 10 },
    RecompControlSpec { id: 50118, class_name: "BUTTON", text: "Unicasts Received/Interval", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 81, cx: 117, cy: 10 },
    RecompControlSpec { id: 50119, class_name: "BUTTON", text: "Unicasts/Interval", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 92, cx: 117, cy: 10 },
    RecompControlSpec { id: 50120, class_name: "BUTTON", text: "Nonunicasts Sent", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 103, cx: 117, cy: 10 },
    RecompControlSpec { id: 50121, class_name: "BUTTON", text: "Nonunicasts Received", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 114, cx: 117, cy: 10 },
    RecompControlSpec { id: 50122, class_name: "BUTTON", text: "Nonunicasts", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 125, cx: 117, cy: 10 },
    RecompControlSpec { id: 50123, class_name: "BUTTON", text: "Nonunicasts Sent/Interval", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 136, cx: 117, cy: 10 },
    RecompControlSpec { id: 50124, class_name: "BUTTON", text: "Nonunicasts Received/Interval", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 147, cx: 117, cy: 10 },
    RecompControlSpec { id: 50125, class_name: "BUTTON", text: "Nonunicasts/Interval", style: 0x50010003, ex_style: 0x00000000, x: 133, y: 158, cx: 117, cy: 10 },
];

pub const DLG_SELECTNETCOLS: RecompDialogSpec = RecompDialogSpec {
    res_id: 2409,
    title: "Select Columns",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C8,
    ex_style: 0x00000000,
    x: 20,
    y: 20,
    cx: 250,
    cy: 198,
    controls: DLG_SELECTNETCOLS_CONTROLS,
};

pub const DLG_USERSPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 3002, class_name: "SysListView32", text: "Users", style: 0x50810001, ex_style: 0x00000000, x: 9, y: 9, cx: 376, cy: 131 },
    RecompControlSpec { id: 3212, class_name: "BUTTON", text: "&Disconnect", style: 0x50010000, ex_style: 0x00000000, x: 203, y: 144, cx: 55, cy: 14 },
    RecompControlSpec { id: 3215, class_name: "BUTTON", text: "&Logoff", style: 0x50010000, ex_style: 0x00000000, x: 263, y: 144, cx: 52, cy: 14 },
    RecompControlSpec { id: 3210, class_name: "BUTTON", text: "&Send Message...", style: 0x50010001, ex_style: 0x00000000, x: 320, y: 144, cx: 66, cy: 14 },
];

pub const DLG_USERSPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: 3000,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x4200044C,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 393,
    cy: 197,
    controls: DLG_USERSPAGE_CONTROLS,
};

pub const DIALOGS: &[RecompDialogSpec] = &[
    DLG_MAINWND,
    DLG_PERFPAGE,
    DLG_NETPAGE,
    DLG_PROCPAGE,
    DLG_TASKPAGE,
    DLG_CREATEDESKTOP,
    DLG_SELECTPROCCOLS,
    DLG_AFFINITY,
    DLG_SELECTUSERCOLS,
    DLG_SHADOWWARN,
    DLG_SHADOWSTART,
    DLG_MESSAGE,
    DLG_CONNECT_PASSWORD,
    DLG_SELECTNETCOLS,
    DLG_USERSPAGE,
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    DIALOGS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// All 11 authentic RT_MENU trees
// ---------------------------------------------------------------------------

pub const MENU_MAIN_TASKPAGE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 40001, flags: 0x0000, text: "&New Task (Run...)", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40002, flags: 0x0080, text: "E&xit Task Manager", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Options",
        children: &[
            RecompMenuItem { id: 40006, flags: 0x0000, text: "&Always On Top", children: &[] },
            RecompMenuItem { id: 40007, flags: 0x0008, text: "&Minimize On Use", children: &[] },
            RecompMenuItem { id: 40065, flags: 0x0088, text: "&Hide When Minimized", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 40053, flags: 0x0000, text: "&Refresh Now", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Update Speed",
                children: &[
                    RecompMenuItem { id: 40022, flags: 0x0000, text: "&High", children: &[] },
                    RecompMenuItem { id: 40023, flags: 0x0000, text: "&Normal", children: &[] },
                    RecompMenuItem { id: 40024, flags: 0x0000, text: "&Low", children: &[] },
                    RecompMenuItem { id: 40025, flags: 0x0080, text: "&Paused", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40015, flags: 0x0000, text: "Lar&ge Icons", children: &[] },
            RecompMenuItem { id: 40016, flags: 0x0000, text: "S&mall Icons", children: &[] },
            RecompMenuItem { id: 40017, flags: 0x0080, text: "&Details", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Windows",
        children: &[
            RecompMenuItem { id: 40042, flags: 0x0000, text: "Tile &Horizontally", children: &[] },
            RecompMenuItem { id: 30043, flags: 0x0000, text: "Tile &Vertically", children: &[] },
            RecompMenuItem { id: 40039, flags: 0x0000, text: "&Minimize", children: &[] },
            RecompMenuItem { id: 40040, flags: 0x0000, text: "Ma&ximize", children: &[] },
            RecompMenuItem { id: 40041, flags: 0x0000, text: "&Cascade", children: &[] },
            RecompMenuItem { id: 40045, flags: 0x0080, text: "&Bring To Front", children: &[] },
        ],
    },
    RecompMenuItem { id: 4000, flags: 0x0000, text: "Sh&ut Down", children: &[] },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 40049, flags: 0x0000, text: "Task Manager &Help Topics", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40021, flags: 0x0080, text: "&About Task Manager", children: &[] },
        ],
    },
];

pub const MENU_MAIN_TASKPAGE: RecompMenuSpec = RecompMenuSpec {
    res_id: 106,
    items: MENU_MAIN_TASKPAGE_ITEMS,
};

pub const MENU_TASK_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Banana",
        children: &[
            RecompMenuItem { id: 40028, flags: 0x0000, text: "&End Process", children: &[] },
            RecompMenuItem { id: 40105, flags: 0x0000, text: "End Process &Tree", children: &[] },
            RecompMenuItem { id: 40027, flags: 0x0000, text: "&Debug", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Set &Priority",
                children: &[
                    RecompMenuItem { id: 40029, flags: 0x0000, text: "&Realtime", children: &[] },
                    RecompMenuItem { id: 40031, flags: 0x0000, text: "&High", children: &[] },
                    RecompMenuItem { id: 40030, flags: 0x0000, text: "&AboveNormal", children: &[] },
                    RecompMenuItem { id: 40032, flags: 0x0000, text: "&Normal", children: &[] },
                    RecompMenuItem { id: 40033, flags: 0x0000, text: "&BelowNormal", children: &[] },
                    RecompMenuItem { id: 40034, flags: 0x0080, text: "&Low", children: &[] },
                ],
            },
            RecompMenuItem { id: 40055, flags: 0x0080, text: "Set &Affinity...", children: &[] },
        ],
    },
];

pub const MENU_TASK_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 111,
    items: MENU_TASK_CONTEXT_ITEMS,
};

pub const MENU_PROC_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Apple",
        children: &[
            RecompMenuItem { id: 40044, flags: 0x0000, text: "&Switch To", children: &[] },
            RecompMenuItem { id: 40045, flags: 0x0000, text: "&Bring To Front", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40039, flags: 0x0000, text: "&Minimize", children: &[] },
            RecompMenuItem { id: 40040, flags: 0x0000, text: "Ma&ximize", children: &[] },
            RecompMenuItem { id: 40041, flags: 0x0000, text: "&Cascade", children: &[] },
            RecompMenuItem { id: 40042, flags: 0x0000, text: "Tile &Horizontally", children: &[] },
            RecompMenuItem { id: 30043, flags: 0x0000, text: "Tile &Vertically", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40046, flags: 0x0000, text: "&End Task", children: &[] },
            RecompMenuItem { id: 40047, flags: 0x0080, text: "&Go To Process", children: &[] },
        ],
    },
];

pub const MENU_PROC_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 117,
    items: MENU_PROC_CONTEXT_ITEMS,
};

pub const MENU_TRAY_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Peach",
        children: &[
            RecompMenuItem { id: 40001, flags: 0x0000, text: "New Task (&Run...)", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40015, flags: 0x0000, text: "Lar&ge Icons", children: &[] },
            RecompMenuItem { id: 40016, flags: 0x0000, text: "S&mall Icons", children: &[] },
            RecompMenuItem { id: 40017, flags: 0x0080, text: "&Details", children: &[] },
        ],
    },
];

pub const MENU_TRAY_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 119,
    items: MENU_TRAY_CONTEXT_ITEMS,
};

pub const MENU_MAIN_PROCPAGE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 40001, flags: 0x0000, text: "&New Task (Run..)", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40002, flags: 0x0080, text: "E&xit Task Manager", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Options",
        children: &[
            RecompMenuItem { id: 40006, flags: 0x0000, text: "&Always On Top", children: &[] },
            RecompMenuItem { id: 40007, flags: 0x0008, text: "&Minimize On Use", children: &[] },
            RecompMenuItem { id: 40065, flags: 0x0088, text: "&Hide When Minimized", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 40053, flags: 0x0000, text: "&Refresh Now", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Update Speed",
                children: &[
                    RecompMenuItem { id: 40022, flags: 0x0000, text: "&High", children: &[] },
                    RecompMenuItem { id: 40023, flags: 0x0000, text: "&Normal", children: &[] },
                    RecompMenuItem { id: 40024, flags: 0x0000, text: "&Low", children: &[] },
                    RecompMenuItem { id: 40025, flags: 0x0080, text: "&Paused", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&CPU History",
                children: &[
                    RecompMenuItem { id: 40018, flags: 0x0000, text: "&One Graph, All CPUs", children: &[] },
                    RecompMenuItem { id: 40019, flags: 0x0080, text: "One Graph &Per CPU", children: &[] },
                ],
            },
            RecompMenuItem { id: 40056, flags: 0x0080, text: "&Show Kernel Times", children: &[] },
        ],
    },
    RecompMenuItem { id: 4000, flags: 0x0000, text: "Sh&ut Down", children: &[] },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 40049, flags: 0x0000, text: "Task Manager &Help Topics", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40021, flags: 0x0080, text: "&About Task Manager", children: &[] },
        ],
    },
];

pub const MENU_MAIN_PROCPAGE: RecompMenuSpec = RecompMenuSpec {
    res_id: 120,
    items: MENU_MAIN_PROCPAGE_ITEMS,
};

pub const MENU_MAIN_PERFPAGE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 40001, flags: 0x0000, text: "&New Task (Run...)", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40002, flags: 0x0080, text: "E&xit Task Manager", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Options",
        children: &[
            RecompMenuItem { id: 40006, flags: 0x0000, text: "&Always On Top", children: &[] },
            RecompMenuItem { id: 40007, flags: 0x0008, text: "&Minimize On Use", children: &[] },
            RecompMenuItem { id: 40065, flags: 0x0008, text: "&Hide When Minimized", children: &[] },
            RecompMenuItem { id: 40098, flags: 0x0088, text: "&Show 16-bit tasks", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 40053, flags: 0x0000, text: "&Refresh Now", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Update Speed",
                children: &[
                    RecompMenuItem { id: 40022, flags: 0x0000, text: "&High", children: &[] },
                    RecompMenuItem { id: 40023, flags: 0x0000, text: "&Normal", children: &[] },
                    RecompMenuItem { id: 40024, flags: 0x0000, text: "&Low", children: &[] },
                    RecompMenuItem { id: 40025, flags: 0x0080, text: "&Paused", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40052, flags: 0x0080, text: "&Select Columns...", children: &[] },
        ],
    },
    RecompMenuItem { id: 4000, flags: 0x0000, text: "Sh&ut Down", children: &[] },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 40049, flags: 0x0000, text: "Task Manager &Help Topics", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40021, flags: 0x0080, text: "&About Task Manager", children: &[] },
        ],
    },
];

pub const MENU_MAIN_PERFPAGE: RecompMenuSpec = RecompMenuSpec {
    res_id: 121,
    items: MENU_MAIN_PERFPAGE_ITEMS,
};

pub const MENU_PERF_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Pear",
        children: &[
            RecompMenuItem { id: 40064, flags: 0x0000, text: "&Restore", children: &[] },
            RecompMenuItem { id: 40002, flags: 0x0000, text: "&Close", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40006, flags: 0x0080, text: "&Always on Top", children: &[] },
        ],
    },
];

pub const MENU_PERF_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 128,
    items: MENU_PERF_CONTEXT_ITEMS,
};

pub const MENU_MAIN_NETPAGE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 40002, flags: 0x0080, text: "E&xit Task Manager", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Options",
        children: &[
            RecompMenuItem { id: 40006, flags: 0x0000, text: "&Always On Top", children: &[] },
            RecompMenuItem { id: 40007, flags: 0x0008, text: "&Minimize On Use", children: &[] },
            RecompMenuItem { id: 40065, flags: 0x0008, text: "&Hide When Minimized", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 2410, flags: 0x0008, text: "&Tab Always Active", children: &[] },
            RecompMenuItem { id: 2405, flags: 0x0008, text: "Show &Cumulative Data", children: &[] },
            RecompMenuItem { id: 2407, flags: 0x0008, text: "A&uto Scale", children: &[] },
            RecompMenuItem { id: 2406, flags: 0x0000, text: "&Reset", children: &[] },
            RecompMenuItem { id: 2408, flags: 0x0088, text: "&Show Scale", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 40053, flags: 0x0000, text: "&Refresh Now", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Update Speed",
                children: &[
                    RecompMenuItem { id: 40022, flags: 0x0000, text: "&High", children: &[] },
                    RecompMenuItem { id: 40023, flags: 0x0000, text: "&Normal", children: &[] },
                    RecompMenuItem { id: 40024, flags: 0x0000, text: "&Low", children: &[] },
                    RecompMenuItem { id: 40025, flags: 0x0080, text: "&Paused", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Network Adapter History",
                children: &[
                    RecompMenuItem { id: 2401, flags: 0x0000, text: "Bytes &Sent\t(Red)", children: &[] },
                    RecompMenuItem { id: 2402, flags: 0x0000, text: "Bytes &Received\t(Yellow)", children: &[] },
                    RecompMenuItem { id: 2403, flags: 0x0080, text: "Bytes &Total\t(Green)", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 2404, flags: 0x0080, text: "&Select Columns...", children: &[] },
        ],
    },
    RecompMenuItem { id: 4000, flags: 0x0000, text: "Sh&ut Down", children: &[] },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 40049, flags: 0x0000, text: "Task Manager &Help Topics", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40021, flags: 0x0080, text: "&About Task Manager", children: &[] },
        ],
    },
];

pub const MENU_MAIN_NETPAGE: RecompMenuSpec = RecompMenuSpec {
    res_id: 2400,
    items: MENU_MAIN_NETPAGE_ITEMS,
};

pub const MENU_MAIN_USERSPAGE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 40001, flags: 0x0000, text: "&New Task (Run...)", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40002, flags: 0x0080, text: "E&xit Task Manager", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Options",
        children: &[
            RecompMenuItem { id: 40006, flags: 0x0000, text: "&Always On Top", children: &[] },
            RecompMenuItem { id: 40007, flags: 0x0008, text: "&Minimize On Use", children: &[] },
            RecompMenuItem { id: 40065, flags: 0x0008, text: "&Hide When Minimized", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 3220, flags: 0x0080, text: "&Show Full Account Name", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 40053, flags: 0x0000, text: "&Refresh Now", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Update Speed",
                children: &[
                    RecompMenuItem { id: 40022, flags: 0x0000, text: "&High", children: &[] },
                    RecompMenuItem { id: 40023, flags: 0x0000, text: "&Normal", children: &[] },
                    RecompMenuItem { id: 40024, flags: 0x0000, text: "&Low", children: &[] },
                    RecompMenuItem { id: 40025, flags: 0x0080, text: "&Paused", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40109, flags: 0x0080, text: "&Select Columns...", children: &[] },
        ],
    },
    RecompMenuItem { id: 4000, flags: 0x0000, text: "Sh&ut Down", children: &[] },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 40049, flags: 0x0000, text: "Task Manager &Help Topics", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 40021, flags: 0x0080, text: "&About Task Manager", children: &[] },
        ],
    },
];

pub const MENU_MAIN_USERSPAGE: RecompMenuSpec = RecompMenuSpec {
    res_id: 3200,
    items: MENU_MAIN_USERSPAGE_ITEMS,
};

pub const MENU_USER_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Hydra",
        children: &[
            RecompMenuItem { id: 3210, flags: 0x0000, text: "&Send Message...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 3211, flags: 0x0000, text: "&Connect", children: &[] },
            RecompMenuItem { id: 3212, flags: 0x0000, text: "&Disconnect", children: &[] },
            RecompMenuItem { id: 3215, flags: 0x0000, text: "&Log Off", children: &[] },
            RecompMenuItem { id: 3213, flags: 0x0080, text: "Remote Control", children: &[] },
        ],
    },
];

pub const MENU_USER_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 3201,
    items: MENU_USER_CONTEXT_ITEMS,
};

pub const MENU_SHUTDOWN_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: 4004, flags: 0x0000, text: "Stand &By", children: &[] },
    RecompMenuItem { id: 4002, flags: 0x0000, text: "&Hibernate", children: &[] },
    RecompMenuItem { id: 4003, flags: 0x0000, text: "T&urn Off", children: &[] },
    RecompMenuItem { id: 4005, flags: 0x0000, text: "&Restart", children: &[] },
    RecompMenuItem { id: 4006, flags: 0x0000, text: "&Log Off %s", children: &[] },
    RecompMenuItem { id: 4007, flags: 0x0000, text: "&Switch User\tWinKey+L", children: &[] },
    RecompMenuItem { id: 4008, flags: 0x0000, text: "&Disconnect", children: &[] },
    RecompMenuItem { id: 4009, flags: 0x0000, text: "&Eject Computer", children: &[] },
    RecompMenuItem { id: 4010, flags: 0x0080, text: "Loc&k Computer\tWinKey+L", children: &[] },
];

pub const MENU_SHUTDOWN: RecompMenuSpec = RecompMenuSpec {
    res_id: 4001,
    items: MENU_SHUTDOWN_ITEMS,
};

pub const MENUS: &[RecompMenuSpec] = &[
    MENU_MAIN_TASKPAGE,
    MENU_TASK_CONTEXT,
    MENU_PROC_CONTEXT,
    MENU_TRAY_CONTEXT,
    MENU_MAIN_PROCPAGE,
    MENU_MAIN_PERFPAGE,
    MENU_PERF_CONTEXT,
    MENU_MAIN_NETPAGE,
    MENU_MAIN_USERSPAGE,
    MENU_USER_CONTEXT,
    MENU_SHUTDOWN,
];

pub fn menu_by_id(res_id: u32) -> Option<&'static RecompMenuSpec> {
    MENUS.iter().find(|m| m.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Authentic RT_ACCELERATOR table (ID 120, 10 entries)
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x0003, key: 0x002E, cmd: 1050 },
    RecompAccel { virt: 0x0007, key: 0x001B, cmd: 40063 },
    RecompAccel { virt: 0x0003, key: 0x0070, cmd: 40049 },
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: 40053 },
    RecompAccel { virt: 0x0003, key: 0x000D, cmd: 1048 },
    RecompAccel { virt: 0x0007, key: 0x000D, cmd: 1049 },
    RecompAccel { virt: 0x000B, key: 0x0009, cmd: 40100 },
    RecompAccel { virt: 0x000F, key: 0x0009, cmd: 40101 },
    RecompAccel { virt: 0x000B, key: 0x0021, cmd: 40101 },
    RecompAccel { virt: 0x008B, key: 0x0022, cmd: 40100 },
];

// ---------------------------------------------------------------------------
// All 198 authentic RT_STRING entries
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (2401, "Graph bytes sent."),
    (2402, "Graph bytes received."),
    (2403, "Graph the sum of the bytes sent and received."),
    (2404, "Select which columns will be visible on the Networking page."),
    (2405, "Shows all the data that passed through the network adapter."),
    (2406, "Reset all adapter history."),
    (2407, "Adjusts the scale of the graphs."),
    (2408, "Show the scale."),
    (2410, "The Networking tab collects data even if it is not selected."),
    (3001, "Users"),
    (3020, "Active"),
    (3021, "Disconnected"),
    (3022, "Shadowing"),
    (3023, "Unknown"),
    (3100, "User"),
    (3101, "ID"),
    (3102, "Status"),
    (3103, "Client Name"),
    (3104, "Session"),
    (3220, "Shows the domain to which each user account belongs"),
    (3300, "Your message to user %s (SessionId=%d) could not be sent.  "),
    (3301, "User %s (SessionId=%d) could not be logged off.  "),
    (3302, "User %s (SessionId=%d) could not be disconnected.  "),
    (3310, "Are you sure you want to logoff the selected user(s)?"),
    (3311, "Are you sure you want to disconnect the selected user(s)?"),
    (4050, "You are shutting down a remote computer. Nobody will be able to use this computer until it is manually restarted.\r\n\r\nDo you want to continue?"),
    (4051, "You are shutting down a remote computer with other users still using it. Nobody will be able to use this computer until it is manually restarted.\r\n\r\nDo you want to continue?"),
    (4052, "You are shutting down this computer while there are other users still using it. Those users may lose data.\r\n\r\nDo you want to continue?"),
    (4053, "You are restarting this computer while there are other users still using it. Those users may lose data.\r\n\r\nDo you want to continue?"),
    (10000, "Performance"),
    (10001, "Create New Task"),
    (10002, "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you."),
    (10003, "Windows Task Manager"),
    (10004, "Processes"),
    (10005, "System Idle Process"),
    (10006, "K"),
    (10007, "Task Manager Warning"),
    (10008, "WARNING: Changing the priority class of this process may\ncause undesired results including system instability.  Are you\nsure you want to change the priority class?"),
    (10009, "WARNING: Terminating a process can cause undesired\nresults including loss of data and system instability. The\nprocess will not be given the chance to save its state or\ndata before it is terminated.  Are you sure you want to\nterminate the process?"),
    (10010, "WARNING: Debugging this process may result in loss of data.\nAre you sure you wish to attach the debugger?"),
    (10011, "Low"),
    (10012, "High"),
    (10013, "Realtime"),
    (10014, "Normal"),
    (10015, "N/A"),
    (10016, "The operation could not be completed.\n\n"),
    (10017, "Unable to Terminate Process"),
    (10018, "Unable to Attach Debugger"),
    (10019, "Unable to Change Priority"),
    (10020, "The operation is not valid for this process."),
    (10021, "Applications"),
    (10022, "Not Responding"),
    (10023, "Running"),
    (10024, "Unable to Create New Desktop"),
    (10025, "Task Manager"),
    (10026, "Task Manager has been disabled by your administrator."),
    (10027, "Above Normal"),
    (10028, "Below Normal"),
    (10029, "This is a critical system process.  Task Manager cannot end this process."),
    (10030, "Networking"),
    (20001, "Image Name"),
    (20002, "PID"),
    (20003, "CPU"),
    (20004, "CPU Time"),
    (20005, "Mem Usage"),
    (20006, "Mem Delta"),
    (20007, "Page Faults"),
    (20008, "PF Delta"),
    (20009, "VM Size"),
    (20010, "Paged Pool"),
    (20011, "NP Pool"),
    (20012, "Base Pri"),
    (20013, "Handles"),
    (20014, "Threads"),
    (20015, "USER Objects"),
    (20016, "GDI Objects"),
    (20017, "Session ID"),
    (20018, "User Name"),
    (21000, "Task"),
    (21001, "Status"),
    (21002, "WinStation"),
    (21003, "Desktop"),
    (21004, "Peak Mem Usage"),
    (21005, "I/O Reads"),
    (21006, "I/O Writes"),
    (21007, "I/O Other"),
    (21008, "I/O Read Bytes"),
    (21009, "I/O Write Bytes"),
    (21010, "I/O Other Bytes"),
    (21011, "G"),
    (21012, "M"),
    (21013, "0"),
    (21015, "bps"),
    (21016, "Arial"),
    (21017, "%"),
    (21018, "Non Operational"),
    (21019, "Unreachable"),
    (21020, "Disconnected"),
    (21021, "Connecting"),
    (21022, "Connected"),
    (21023, "Operational"),
    (21024, "Unknown"),
    (21100, "Adapter Name"),
    (21101, "Adapter Description"),
    (21102, "Network Utilization"),
    (21103, "Link Speed"),
    (21104, "State"),
    (21105, "Byte Sent Throughput"),
    (21106, "Bytes Received Throughput"),
    (21107, "Bytes Throughput"),
    (21108, "Bytes Sent"),
    (21109, "Bytes Received"),
    (21110, "Bytes"),
    (21111, "Bytes Sent Per Interval"),
    (21112, "Bytes Received Per Interval"),
    (21113, "Byte Per Interval"),
    (21114, "Unicasts Sent"),
    (21115, "Unicasts Received"),
    (21116, "Unicasts"),
    (21117, "Unicasts Sent Per Interval"),
    (21118, "Unicasts Received Per Interval"),
    (21119, "Unicasts Per Interval"),
    (21120, "Nonunicasts Sent"),
    (21121, "Nonunicasts Received"),
    (21122, "Nonunicasts"),
    (21123, "Nonunicasts Sent Per Interval"),
    (21124, "Nonunicasts Received Per Interval"),
    (21125, "Nonunicasts Per Interval"),
    (30038, "Tasks: %d"),
    (30039, "Processes: %d"),
    (30040, "Commit Charge: %I64dK / %I64dK"),
    (30041, "CPU Usage: %d%%"),
    (30043, "Tiles the windows vertically on the desktop"),
    (30044, "Commit Charge: %I64dM / %I64dM"),
    (30056, "Unable to Access or Set Process Affinity"),
    (40001, "Runs a new program"),
    (40002, "Exits the Task Manager application"),
    (40004, "Brings a task to the foreground, switch focus to that task."),
    (40005, "Brings a task to the front, but does not switch focus to that task"),
    (40006, "Task Manager remains in front of all other windows unless minimized"),
    (40007, "Task Manager is minimized when a SwitchTo operation is performed"),
    (40008, "Minimizes the selected windows tasks"),
    (40009, "Maximizes the windows to the size of the desktop"),
    (40011, "Restores the selected windows to their default state"),
    (40012, "Cascades the selected windows diagonally on the screen"),
    (40013, "Tiles the selected windowed tasks horizontally"),
    (40014, "Tiles the selected windowed tasks vertically"),
    (40015, "Displays tasks by using large icons"),
    (40016, "Displays tasks by using small icons"),
    (40017, "Displays information about each task"),
    (40018, "A single history graph shows total CPU usage"),
    (40019, "Each CPU has its own history graph"),
    (40021, "Displays program information, version number, and copyright"),
    (40022, "Updates the display twice per second"),
    (40023, "Updates the display every two seconds"),
    (40024, "Updates the display every four seconds"),
    (40025, "Display does not automatically update"),
    (40027, "Attaches the debugger to this process"),
    (40028, "Removes the process from the system"),
    (40029, "Sets process to the REALTIME priority class"),
    (40030, "Sets process to the ABOVE NORMAL priority class"),
    (40031, "Sets process to the HIGH priority class"),
    (40032, "Sets process to the NORMAL priority class"),
    (40033, "Sets process to the BELOW NORMAL priority class"),
    (40034, "Sets process to the LOW priority class"),
    (40039, "Minimizes the windows"),
    (40040, "Maximizes the windows"),
    (40041, "Cascades the windows diagonally on the desktop"),
    (40042, "Tiles the windows horizontally on the desktop"),
    (40045, "Brings the window front, but does not switch to it"),
    (40049, "Displays Task Manager help topics"),
    (40052, "Select which columns will be visible on the Process page"),
    (40053, "Force Task Manager to update now, regardless of Update Speed setting"),
    (40054, "Provides access to point and click help"),
    (40055, "Controls which processors the process will be allowed to run on"),
    (40056, "Displays kernel time in the performance graphs"),
    (40057, "The process must have affinity with at least one processor."),
    (40058, "Invalid Option"),
    (40059, "CPU %d"),
    (40060, "Total CPU"),
    (40061, "Kernel CPU"),
    (40062, "Memory Usage"),
    (40064, "Restores the Task Manager from its hidden state"),
    (40065, "Hide the Task Manager when it is minimized"),
    (40098, "Shows 16-bit Windows tasks under the associated ntvdm.exe"),
    (40099, "Hides the title and menu bars"),
    (40105, "Removes this process and all descendants from the system."),
    (40106, "This operation will attempt to terminate this process and any\nprocesses which were directly or indirectly started by it.\n\nForcing processes to terminate in this manner can cause\ndata loss and system instability.\n\nAre you sure you wish to continue?"),
    (40107, "Unable to Completely End the Process Tree "),
    (40108, "One or more of the processes in this process tree could not\nbe ended.  The operation was not fully successful."),
    (40109, "Select which columns will be visible on the Users page"),
    (40122, "Message from %s - %s"),
    (40123, "Unhandled error occurred while connecting.\n\n#%u %s"),
    (40124, "Enter the selected User's password."),
    (40125, "Session (ID %lu) remote control failed."),
    (40126, "Can't remote control Session (ID %lu) because Remote control is disabled on that Session."),
    (40127, "Can't remote control Session (ID %lu) because it is disconnected with user's required permission enabled."),
    (40128, "The password was incorrect. Try again."),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS
        .binary_search_by_key(&id, |&(k, _)| k)
        .ok()
        .map(|idx| STRINGS[idx].1)
}

// ---------------------------------------------------------------------------
// Win2k/XP Task Manager runtime state and message dispatcher
// ---------------------------------------------------------------------------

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
pub enum TaskMgrTab {
    Applications = 0,
    Processes = 1,
    Performance = 2,
    Networking = 3,
    Users = 4,
}

impl TaskMgrTab {
    pub const ALL: [Self; 5] = [
        Self::Applications,
        Self::Processes,
        Self::Performance,
        Self::Networking,
        Self::Users,
    ];

    pub const fn index(self) -> usize {
        self as usize
    }

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::Applications),
            1 => Some(Self::Processes),
            2 => Some(Self::Performance),
            3 => Some(Self::Networking),
            4 => Some(Self::Users),
            _ => None,
        }
    }

    pub const fn dialog_id(self) -> u32 {
        match self {
            Self::Applications => IDD_TASKPAGE,
            Self::Processes => IDD_PROCPAGE,
            Self::Performance => IDD_PERFPAGE,
            Self::Networking => IDD_NETPAGE,
            Self::Users => IDD_USERSPAGE,
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::Applications => &DLG_TASKPAGE,
            Self::Processes => &DLG_PROCPAGE,
            Self::Performance => &DLG_PERFPAGE,
            Self::Networking => &DLG_NETPAGE,
            Self::Users => &DLG_USERSPAGE,
        }
    }

    pub const fn menu_id(self) -> u32 {
        match self {
            Self::Applications => IDR_MAINMENU_TASK,
            Self::Processes => IDR_MAINMENU_PROC,
            Self::Performance => IDR_MAINMENU_PERF,
            Self::Networking => IDR_MAINMENU_NET,
            Self::Users => IDR_MAINMENU_USER,
        }
    }

    pub const fn base_hwnd(self) -> u32 {
        0x0002_0000 + ((self as u32) * 0x0100)
    }

    pub fn title(self) -> &'static str {
        let sid = match self {
            Self::Applications => IDS_TASKPAGETITLE,
            Self::Processes => IDS_PROCPAGETITLE,
            Self::Performance => IDS_PERFPAGETITLE,
            Self::Networking => IDS_NETPAGETITLE,
            Self::Users => IDS_USERPAGETITLE,
        };
        load_string(sid).unwrap_or("")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskEntry {
    pub hwnd: u32,
    pub title: String,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessEntry {
    pub pid: u32,
    pub image_name: String,
    pub user_name: String,
    pub cpu_percent: u8,
    pub mem_kb: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PerfSnapshot {
    pub cpu_percent: u8,
    pub handles: u32,
    pub threads: u32,
    pub processes: u32,
    pub commit_total_kb: u64,
    pub commit_limit_kb: u64,
    pub commit_peak_kb: u64,
    pub phys_total_kb: u64,
    pub phys_avail_kb: u64,
    pub file_cache_kb: u64,
    pub kernel_total_kb: u64,
    pub kernel_paged_kb: u64,
    pub kernel_nonpaged_kb: u64,
}

impl Default for PerfSnapshot {
    fn default() -> Self {
        Self {
            cpu_percent: 2,
            handles: 4812,
            threads: 214,
            processes: 18,
            commit_total_kb: 118_420,
            commit_limit_kb: 632_832,
            commit_peak_kb: 142_600,
            phys_total_kb: 261_616,
            phys_avail_kb: 148_920,
            file_cache_kb: 64_128,
            kernel_total_kb: 24_816,
            kernel_paged_kb: 18_432,
            kernel_nonpaged_kb: 6_384,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TaskMgrEvent {
    RunNewTask,
    ExitRequested,
    RefreshRequested,
    SwitchToTask(u32),
    TerminateTask(u32),
    EndProcess(u32),
    ShowAbout,
    ShowHelp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum XpProcessSortColumn {
    Name,
    User,
    Cpu,
    Memory,
}

/// Live reassembled Windows 2000/XP Task Manager dialog and page controller.
#[derive(Clone, Debug)]
pub struct Win2kXpTaskMgrRecomp {
    pub main_dialog: RecompDialogTree,
    pub active_page: RecompDialogTree,
    pub active_tab: TaskMgrTab,
    pub active_menu_id: u32,
    pub tab_display_rect: PxRect,
    pub always_on_top: bool,
    pub minimize_on_use: bool,
    pub hide_when_minimized: bool,
    pub show_all_users: bool,
    pub show_16bit_tasks: bool,
    pub show_kernel_times: bool,
    pub multi_cpu_graph: bool,
    pub update_speed: UpdateSpeed,
    pub minimized: bool,
    pub closed: bool,
    pub refresh_count: u32,
    pub tasks: Vec<TaskEntry>,
    pub selected_task_index: Option<usize>,
    pub processes: Vec<ProcessEntry>,
    pub selected_process_index: Option<usize>,
    pub sort_column: XpProcessSortColumn,
    pub sort_ascending: bool,
    pub column_widths: [i32; 4],
    pub resizing_col: Option<(usize, i32, i32)>,
    pub hovered_tab: Option<TaskMgrTab>,
    pub hovered_row: Option<usize>,
    pub hovered_col: Option<usize>,
    pub cpu_history: Vec<u8>,
    pub mem_history: Vec<u8>,
    pub net_history: Vec<u8>,
    pub perf: PerfSnapshot,
    pub events: Vec<TaskMgrEvent>,
}

impl Default for Win2kXpTaskMgrRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win2kXpTaskMgrRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0001_0000;

    /// Instantiates `IDD_MAINWND` (105) and initializes the initial tab page (`IDD_TASKPAGE`, 112)
    /// in exact PE `DLGTEMPLATE` `HWND` order.
    pub fn new() -> Self {
        let main_dialog = RecompDialogTree::from_spec(
            &DLG_MAINWND,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let initial_tab = TaskMgrTab::Applications;
        let active_page = RecompDialogTree::from_spec(
            initial_tab.dialog_spec(),
            initial_tab.base_hwnd(),
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let client = main_dialog.client_size;
        let mut mgr = Self {
            main_dialog,
            active_page,
            active_tab: initial_tab,
            active_menu_id: initial_tab.menu_id(),
            tab_display_rect: PxRect {
                x: 8,
                y: 28,
                w: (client.w - 16).max(1),
                h: (client.h - 52).max(1),
            },
            always_on_top: false,
            minimize_on_use: true,
            hide_when_minimized: false,
            show_all_users: false,
            show_16bit_tasks: true,
            show_kernel_times: false,
            multi_cpu_graph: false,
            update_speed: UpdateSpeed::Normal,
            minimized: false,
            closed: false,
            refresh_count: 0,
            tasks: vec![
                TaskEntry {
                    hwnd: 0x0003_0010,
                    title: "Command Prompt".to_string(),
                    status: "Running".to_string(),
                },
                TaskEntry {
                    hwnd: 0x0003_0020,
                    title: "Untitled - Notepad".to_string(),
                    status: "Running".to_string(),
                },
            ],
            selected_task_index: Some(0),
            processes: vec![
                ProcessEntry {
                    pid: 0,
                    image_name: load_string(10005).unwrap_or("System Idle Process").to_string(),
                    user_name: "SYSTEM".to_string(),
                    cpu_percent: 98,
                    mem_kb: 16,
                },
                ProcessEntry {
                    pid: 4,
                    image_name: "System".to_string(),
                    user_name: "SYSTEM".to_string(),
                    cpu_percent: 0,
                    mem_kb: 212,
                },
                ProcessEntry {
                    pid: 1024,
                    image_name: "explorer.exe".to_string(),
                    user_name: "Administrator".to_string(),
                    cpu_percent: 1,
                    mem_kb: 14_320,
                },
                ProcessEntry {
                    pid: 1480,
                    image_name: "taskmgr.exe".to_string(),
                    user_name: "Administrator".to_string(),
                    cpu_percent: 1,
                    mem_kb: 3_640,
                },
            ],
            selected_process_index: Some(3),
            sort_column: XpProcessSortColumn::Name,
            sort_ascending: true,
            column_widths: [140, 96, 48, 84],
            resizing_col: None,
            hovered_tab: None,
            hovered_row: None,
            hovered_col: None,
            cpu_history: vec![4, 6, 8, 5, 11, 9, 7, 14, 10, 6, 8, 5],
            mem_history: vec![18, 18, 19, 19, 20, 20, 19, 21, 21, 20, 20, 19],
            net_history: vec![1, 2, 4, 3, 2, 5, 3, 1, 2, 3, 2, 1],
            perf: PerfSnapshot::default(),
            events: Vec::new(),
        };
        mgr.wm_initdialog();
        mgr
    }

    /// Handles `WM_INITDIALOG` for `IDD_MAINWND` (mirrors `MainWnd_OnInitDialog`).
    pub fn wm_initdialog(&mut self) {
        self.main_dialog.title = load_string(IDS_APPTITLE)
            .unwrap_or("Windows Task Manager")
            .to_string();
        let w = self.main_dialog.client_size.w;
        let h = self.main_dialog.client_size.h;
        self.size_child_page(w, h);
        self.sync_active_page_state();
    }

    /// Handles `WM_SIZE` (mirrors `MainWnd_OnSize` + `SizeChildPage`).
    ///
    /// Resizes `IDC_TABS` inside `IDD_MAINWND`, computes the inner tab display rect
    /// (equivalent to `TabCtrl_AdjustRect(hwndTabs, FALSE, &rc)`), and repositions
    /// anchored controls on the active child page.
    pub fn size_child_page(&mut self, client_w: i32, client_h: i32) {
        let w = client_w.max(120);
        let h = client_h.max(120);
        self.main_dialog.client_size = PxRect { x: 0, y: 0, w, h };

        let status_bar_h = 20;
        let margin = 6;
        let tab_rect = PxRect {
            x: margin,
            y: margin,
            w: (w - margin * 2).max(40),
            h: (h - status_bar_h - margin * 2).max(40),
        };
        if let Some(tab_ctrl) = self
            .main_dialog
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_TABS)
        {
            tab_ctrl.rect = tab_rect;
        }

        // Inner page display area inside the tab control border and tab header strip.
        let tab_header_h = 22;
        let page_rect = PxRect {
            x: tab_rect.x + 4,
            y: tab_rect.y + tab_header_h,
            w: (tab_rect.w - 8).max(32),
            h: (tab_rect.h - tab_header_h - 4).max(32),
        };
        self.tab_display_rect = page_rect;
        self.active_page.client_size = PxRect {
            x: 0,
            y: 0,
            w: page_rect.w,
            h: page_rect.h,
        };

        // Reposition anchored controls inside the active tab page.
        match self.active_tab {
            TaskMgrTab::Applications => {
                let btn_h = 23;
                let pad = 8;
                let avail_w = (page_rect.w - pad * 2).max(60);
                let btn_w = 80.min(((avail_w - pad * 2) / 3).max(36));
                let btn_y = (page_rect.h - btn_h - pad).max(pad);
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
            TaskMgrTab::Processes => {
                let btn_h = 23;
                let pad = 8;
                let avail_w = (page_rect.w - pad * 2).max(60);
                let btn_w = 96.min((avail_w / 3).max(44));
                let btn_y = (page_rect.h - btn_h - pad).max(pad);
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
                if let Some(chk) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SHOWALL)
                {
                    chk.rect = PxRect {
                        x: pad,
                        y: btn_y + 4,
                        w: 180.min((avail_w - btn_w - pad).max(40)),
                        h: 16,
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
            TaskMgrTab::Users => {
                let btn_h = 23;
                let pad = 8;
                let avail_w = (page_rect.w - pad * 2).max(60);
                let btn_y = (page_rect.h - btn_h - pad).max(pad);
                if let Some(lv) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_USERLIST)
                {
                    lv.rect = PxRect {
                        x: pad,
                        y: pad,
                        w: avail_w,
                        h: (btn_y - pad * 2).max(16),
                    };
                }
                let unit = ((avail_w - pad * 2) / 3).max(36);
                let send_w = 98.min(unit);
                let logoff_w = 78.min(unit);
                let disc_w = 82.min(unit);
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
            TaskMgrTab::Performance | TaskMgrTab::Networking => {
                // Keep exact DLGTEMPLATE MapDialogRect positions for graph and counter controls.
            }
        }
    }

    /// Handles `TCN_SELCHANGE` from `IDC_TABS`: switches the active tab page,
    /// swaps the active menu resource ID, and instantiates the new tab's `RecompDialogTree`
    /// in exact `DLGTEMPLATE` `HWND` order.
    pub fn on_tcn_selchange(&mut self, tab_index: usize) -> bool {
        let Some(new_tab) = TaskMgrTab::from_index(tab_index) else {
            return false;
        };
        self.active_tab = new_tab;
        self.active_menu_id = new_tab.menu_id();
        self.active_page = RecompDialogTree::from_spec(
            new_tab.dialog_spec(),
            new_tab.base_hwnd(),
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let w = self.main_dialog.client_size.w;
        let h = self.main_dialog.client_size.h;
        self.size_child_page(w, h);
        self.sync_active_page_state();
        true
    }

    /// Syncs dynamic control text and checked state on the active page.
    pub fn sync_active_page_state(&mut self) {
        match self.active_tab {
            TaskMgrTab::Applications => {
                let summary = self
                    .tasks
                    .iter()
                    .map(|t| format!("{} [{}]", t.title, t.status))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_TASKLIST, summary);
            }
            TaskMgrTab::Processes => {
                let summary = self
                    .processes
                    .iter()
                    .map(|p| format!("{} (PID {})", p.image_name, p.pid))
                    .collect::<Vec<_>>()
                    .join(" | ");
                self.active_page.set_dlg_item_text(IDC_PROCLIST, summary);
                if let Some(chk) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SHOWALL)
                {
                    chk.checked = self.show_all_users;
                }
            }
            TaskMgrTab::Performance => {
                self.sync_perf_controls();
            }
            TaskMgrTab::Networking | TaskMgrTab::Users => {}
        }
    }

    /// Updates all `IDD_PERFPAGE` counter static `HWND`s with formatted values.
    pub fn sync_perf_controls(&mut self) {
        if self.active_page.dialog_res_id != IDD_PERFPAGE {
            return;
        }
        let p = self.perf;
        self.active_page
            .set_dlg_item_text(IDC_TOTAL_HANDLES, p.handles.to_string());
        self.active_page
            .set_dlg_item_text(IDC_TOTAL_THREADS, p.threads.to_string());
        self.active_page
            .set_dlg_item_text(IDC_TOTAL_PROCESSES, p.processes.to_string());
        self.active_page
            .set_dlg_item_text(IDC_COMMIT_TOTAL, p.commit_total_kb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_COMMIT_LIMIT, p.commit_limit_kb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_COMMIT_PEAK, p.commit_peak_kb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_TOTAL_PHYSICAL, p.phys_total_kb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_AVAIL_PHYSICAL, p.phys_avail_kb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_FILE_CACHE, p.file_cache_kb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_KERNEL_TOTAL, p.kernel_total_kb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_KERNEL_PAGED, p.kernel_paged_kb.to_string());
        self.active_page
            .set_dlg_item_text(IDC_KERNEL_NONPAGED, p.kernel_nonpaged_kb.to_string());
    }

    /// Handles `WM_COMMAND` for main menu items, accelerators, and active page buttons.
    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            IDM_RUN => {
                self.events.push(TaskMgrEvent::RunNewTask);
                true
            }
            IDM_EXIT => {
                self.closed = true;
                self.events.push(TaskMgrEvent::ExitRequested);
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
                self.perf.processes = self.processes.len() as u32;
                let next_cpu = self.perf.cpu_percent.clamp(1, 99);
                let next_mem = ((self.perf.commit_total_kb * 100)
                    / self.perf.commit_limit_kb.max(1))
                .clamp(1, 99) as u8;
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
                self.events.push(TaskMgrEvent::RefreshRequested);
                true
            }
            IDM_NEXTTAB => {
                let next = (self.active_tab.index() + 1) % TaskMgrTab::ALL.len();
                self.on_tcn_selchange(next)
            }
            IDM_PREVTAB => {
                let len = TaskMgrTab::ALL.len();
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
            IDM_SHOW16BIT => {
                self.show_16bit_tasks = !self.show_16bit_tasks;
                true
            }
            IDM_ABOUT => {
                self.events.push(TaskMgrEvent::ShowAbout);
                true
            }
            IDM_HELP => {
                self.events.push(TaskMgrEvent::ShowHelp);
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
                        self.events.push(TaskMgrEvent::TerminateTask(removed.hwnd));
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
                        self.events.push(TaskMgrEvent::SwitchToTask(hwnd));
                        return true;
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
                        self.events.push(TaskMgrEvent::EndProcess(removed.pid));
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
    pub fn sort_processes_by(&mut self, col: XpProcessSortColumn) {
        let selected_pid = self
            .selected_process_index
            .and_then(|i| self.processes.get(i))
            .map(|p| p.pid);
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            self.sort_ascending = matches!(col, XpProcessSortColumn::Name | XpProcessSortColumn::User);
        }
        let asc = self.sort_ascending;
        self.processes.sort_by(|a, b| {
            let ord = match col {
                XpProcessSortColumn::Name => a
                    .image_name
                    .to_ascii_lowercase()
                    .cmp(&b.image_name.to_ascii_lowercase()),
                XpProcessSortColumn::User => a
                    .user_name
                    .to_ascii_lowercase()
                    .cmp(&b.user_name.to_ascii_lowercase()),
                XpProcessSortColumn::Cpu => a.cpu_percent.cmp(&b.cpu_percent),
                XpProcessSortColumn::Memory => a.mem_kb.cmp(&b.mem_kb),
            };
            let primary = if asc { ord } else { ord.reverse() };
            primary.then_with(|| a.pid.cmp(&b.pid))
        });
        if let Some(pid) = selected_pid {
            self.selected_process_index = self.processes.iter().position(|p| p.pid == pid);
        }
        self.sync_active_page_state();
    }

    /// Resizes column `col_idx` (0..4) in the Processes list view.
    pub fn resize_column(&mut self, col_idx: usize, width: i32) -> i32 {
        if col_idx >= self.column_widths.len() {
            return 0;
        }
        let clamped = width.clamp(36, 360);
        self.column_widths[col_idx] = clamped;
        clamped
    }

    fn process_column_rects(&self, list_rect: PxRect) -> [(XpProcessSortColumn, &'static str, PxRect); 4] {
        let cols = [
            (XpProcessSortColumn::Name, "Image Name"),
            (XpProcessSortColumn::User, "User Name"),
            (XpProcessSortColumn::Cpu, "CPU"),
            (XpProcessSortColumn::Memory, "Mem Usage"),
        ];
        let total_w = list_rect.w.max(40);
        let raw_sum: i32 = self.column_widths.iter().sum::<i32>().max(1);
        let scale = if raw_sum > total_w {
            total_w as f32 / raw_sum as f32
        } else {
            1.0
        };
        let mut cx = list_rect.x;
        let mut out = [(XpProcessSortColumn::Name, "", PxRect { x: 0, y: 0, w: 0, h: 0 }); 4];
        for (i, &(kind, label)) in cols.iter().enumerate() {
            let cw = if i == 3 {
                (list_rect.x + list_rect.w - cx).max(20)
            } else {
                let scaled = (self.column_widths[i] as f32 * scale).round() as i32;
                let max_rem = (list_rect.x + list_rect.w - cx - (3 - i as i32) * 24).max(20);
                scaled.clamp(24, max_rem)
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

    fn tab_rects(&self) -> Vec<(TaskMgrTab, PxRect)> {
        let Some(tab_ctrl) = self
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_TABS)
        else {
            return Vec::new();
        };
        let avail_w = (tab_ctrl.rect.w - 4).max(120);
        let raw: Vec<i32> = TaskMgrTab::ALL
            .iter()
            .map(|t| (t.title().len() as i32 * 6 + 14).max(48))
            .collect();
        let gaps = 2 * (TaskMgrTab::ALL.len().saturating_sub(1) as i32);
        let raw_sum: i32 = raw.iter().sum::<i32>() + gaps;
        let scale = if raw_sum > avail_w {
            (avail_w - gaps).max(80) as f32 / raw.iter().sum::<i32>().max(1) as f32
        } else {
            1.0
        };
        let mut tx = tab_ctrl.rect.x + 2;
        let ty = tab_ctrl.rect.y + 2;
        let mut out = Vec::with_capacity(TaskMgrTab::ALL.len());
        for (i, &tab) in TaskMgrTab::ALL.iter().enumerate() {
            let tw = ((raw[i] as f32 * scale).floor() as i32).max(28);
            let clamped = if i + 1 == TaskMgrTab::ALL.len() {
                tw.min((tab_ctrl.rect.x + tab_ctrl.rect.w - 2 - tx).max(24))
            } else {
                tw
            };
            out.push((
                tab,
                PxRect {
                    x: tx,
                    y: ty,
                    w: clamped,
                    h: 19,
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
                if self.update_speed != UpdateSpeed::Paused {
                    self.perf.cpu_percent = ((self.perf.cpu_percent as u16 + 3) % 90 + 4) as u8;
                    self.perf.commit_total_kb = self
                        .perf
                        .commit_total_kb
                        .saturating_add(128)
                        .min(self.perf.commit_limit_kb);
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
                if self.active_tab == TaskMgrTab::Processes {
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
                // 1. Tab strip clicks
                for (tab, rect) in self.tab_rects() {
                    if pt_in_rect(x, y, rect) {
                        return self.on_tcn_selchange(tab.index());
                    }
                }
                // 2. Active page ListView column headers & rows
                match self.active_tab {
                    TaskMgrTab::Applications => {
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
                    TaskMgrTab::Processes => {
                        if let Some(lr) = self.page_control_screen_rect(IDC_PROCLIST) {
                            if pt_in_rect(x, y, lr) {
                                if y < lr.y + 20 {
                                    let cols = self.process_column_rects(lr);
                                    for (i, &(kind, _, cr)) in cols.iter().enumerate() {
                                        if i < 3 && (cr.x + cr.w - x).abs() <= 3 {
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
                    _ => {}
                }
                // 3. Active page buttons (End Task, Switch To, New Task, End Process, Show all, etc.)
                let pr = self.tab_display_rect;
                let clicked_btn = self.active_page.children.iter().find_map(|c| {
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
                if let Some(cid) = clicked_btn {
                    return self.wm_command(cid);
                }
                false
            }
            WM_KEYDOWN => match wparam {
                0x26 => {
                    // VK_UP
                    match self.active_tab {
                        TaskMgrTab::Applications => {
                            if let Some(i) = self.selected_task_index {
                                if i > 0 {
                                    self.selected_task_index = Some(i - 1);
                                    return true;
                                }
                            }
                            false
                        }
                        TaskMgrTab::Processes => {
                            if let Some(i) = self.selected_process_index {
                                if i > 0 {
                                    self.selected_process_index = Some(i - 1);
                                    return true;
                                }
                            }
                            false
                        }
                        _ => false,
                    }
                }
                0x28 => {
                    // VK_DOWN
                    match self.active_tab {
                        TaskMgrTab::Applications => {
                            if let Some(i) = self.selected_task_index {
                                if i + 1 < self.tasks.len() {
                                    self.selected_task_index = Some(i + 1);
                                    return true;
                                }
                            }
                            false
                        }
                        TaskMgrTab::Processes => {
                            if let Some(i) = self.selected_process_index {
                                if i + 1 < self.processes.len() {
                                    self.selected_process_index = Some(i + 1);
                                    return true;
                                }
                            }
                            false
                        }
                        _ => false,
                    }
                }
                0x2E => match self.active_tab {
                    TaskMgrTab::Applications => self.wm_command(IDM_TASK_ENDTASK),
                    TaskMgrTab::Processes => self.wm_command(IDM_PROC_TERMINATE),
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

    /// Returns the three authentic status bar panes (`Processes`, `CPU Usage`, `Commit Charge`).
    pub fn status_bar_text(&self) -> (String, String, String) {
        (
            format!("Processes: {}", self.perf.processes),
            format!("CPU Usage: {}%", self.perf.cpu_percent),
            format!(
                "Commit Charge: {}K / {}K",
                self.perf.commit_total_kb, self.perf.commit_limit_kb
            ),
        )
    }

    /// Renders `IDD_MAINWND`, tab headers, the active tab's `RecompDialogTree`, and the status bar.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        let mut frame = self.main_dialog.render_rgba32(width, height, bg);
        let w = width as usize;
        let h = height as usize;

        // Draw tab strip headers along the top of IDC_TABS.
        for (tab, rect) in self.tab_rects() {
            let label = tab.title();
            let is_active = tab == self.active_tab;
            let is_hovered = !is_active && self.hovered_tab == Some(tab);
            let fill = if is_active {
                [0xEC, 0xE9, 0xD8, 0xFF]
            } else if is_hovered {
                [0xDF, 0xDB, 0xCF, 0xFF]
            } else {
                [0xC8, 0xC4, 0xBC, 0xFF]
            };
            blit_fill(&mut frame, w, h, rect, fill);
            if is_active {
                blit_fill(
                    &mut frame,
                    w,
                    h,
                    PxRect {
                        x: rect.x,
                        y: rect.y,
                        w: rect.w,
                        h: 2,
                    },
                    [0xE6, 0x8B, 0x2C, 0xFF],
                );
            }
            draw_text_rgba32(
                &mut frame,
                w,
                rect.x + 6,
                rect.y + 4,
                label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                (rect.x + rect.w - 2).min(width as i32),
            );
        }

        // Render active child page and composite at tab_display_rect.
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

            // Crisp ListView tables & scrolling history graphs over the page controls.
            match self.active_tab {
                TaskMgrTab::Applications => {
                    if let Some(lr) = self.page_control_screen_rect(IDC_TASKLIST) {
                        blit_fill(&mut frame, w, h, lr, [0xFF, 0xFF, 0xFF, 0xFF]);
                        blit_fill(
                            &mut frame,
                            w,
                            h,
                            PxRect { x: lr.x, y: lr.y, w: lr.w, h: 20 },
                            [0xEC, 0xE9, 0xD8, 0xFF],
                        );
                        let status_x = (lr.x + lr.w - 86).max(lr.x + 60);
                        draw_text_rgba32(
                            &mut frame,
                            w,
                            lr.x + 6,
                            lr.y + 4,
                            "Task",
                            [0, 0, 0, 255],
                            TextStyle::bold(11.0),
                            status_x - 4,
                        );
                        draw_text_rgba32(
                            &mut frame,
                            w,
                            status_x + 4,
                            lr.y + 4,
                            "Status",
                            [0, 0, 0, 255],
                            TextStyle::bold(11.0),
                            lr.x + lr.w - 4,
                        );
                        for (i, t) in self.tasks.iter().enumerate() {
                            let ry = lr.y + 20 + i as i32 * 18;
                            if ry + 18 > lr.y + lr.h {
                                break;
                            }
                            let sel = self.selected_task_index == Some(i);
                            let (rbg, rfg) = if sel {
                                ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
                            } else {
                                ([0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                            };
                            blit_fill(&mut frame, w, h, PxRect { x: lr.x + 1, y: ry, w: (lr.w - 2).max(0), h: 18 }, rbg);
                            draw_text_rgba32(&mut frame, w, lr.x + 6, ry + 3, &t.title, rfg, TextStyle::regular(11.0), status_x - 4);
                            draw_text_rgba32(&mut frame, w, status_x + 4, ry + 3, &t.status, rfg, TextStyle::regular(11.0), lr.x + lr.w - 4);
                        }
                    }
                }
                TaskMgrTab::Processes => {
                    if let Some(lr) = self.page_control_screen_rect(IDC_PROCLIST) {
                        blit_fill(&mut frame, w, h, lr, [0xFF, 0xFF, 0xFF, 0xFF]);
                        let cols = self.process_column_rects(lr);
                        for (i, &(kind, label, cr)) in cols.iter().enumerate() {
                            let is_sorted = self.sort_column == kind;
                            let is_hovered = self.hovered_col == Some(i);
                            let hbg = if is_sorted {
                                [0xE2, 0xDF, 0xCE, 0xFF]
                            } else if is_hovered {
                                [0xF4, 0xF1, 0xE4, 0xFF]
                            } else {
                                [0xEC, 0xE9, 0xD8, 0xFF]
                            };
                            blit_fill(&mut frame, w, h, cr, hbg);
                            if i > 0 {
                                blit_fill(&mut frame, w, h, PxRect { x: cr.x, y: cr.y + 2, w: 1, h: cr.h - 4 }, [0xB0, 0xAD, 0x9F, 0xFF]);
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
                                ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
                            } else if hov {
                                ([0xF0, 0xF4, 0xFA, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                            } else {
                                ([0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                            };
                            blit_fill(&mut frame, w, h, PxRect { x: lr.x + 1, y: ry, w: (lr.w - 2).max(0), h: 18 }, rbg);
                            let cpu_s = format!("{:02}", p.cpu_percent);
                            let mem_s = format!("{} K", p.mem_kb);
                            let vals = [p.image_name.as_str(), p.user_name.as_str(), &cpu_s, &mem_s];
                            for (ci, val) in vals.iter().enumerate() {
                                let cr = cols[ci].2;
                                draw_text_rgba32(&mut frame, w, cr.x + 4, ry + 3, val, rfg, TextStyle::regular(11.0), cr.x + cr.w - 4);
                            }
                        }
                    }
                }
                TaskMgrTab::Performance => {
                    let gx = pr.x + 8;
                    let gw = (pr.w - 16).max(40);
                    let gh = ((pr.h - 24) / 2).clamp(24, 96);
                    draw_scrolling_graph(
                        &mut frame,
                        w,
                        h,
                        PxRect { x: gx, y: pr.y + 8, w: gw, h: gh },
                        &self.cpu_history,
                        [0x00, 0xFF, 0x00, 0xFF],
                    );
                    draw_scrolling_graph(
                        &mut frame,
                        w,
                        h,
                        PxRect { x: gx, y: pr.y + 14 + gh, w: gw, h: gh },
                        &self.mem_history,
                        [0xFF, 0xFF, 0x00, 0xFF],
                    );
                }
                TaskMgrTab::Networking => {
                    let gx = pr.x + 8;
                    let gw = (pr.w - 16).max(40);
                    let gh = (pr.h / 2).clamp(32, 120);
                    draw_scrolling_graph(
                        &mut frame,
                        w,
                        h,
                        PxRect { x: gx, y: pr.y + 8, w: gw, h: gh },
                        &self.net_history,
                        [0x00, 0xFF, 0x00, 0xFF],
                    );
                }
                TaskMgrTab::Users => {}
            }
        }

        // Draw bottom status bar with the 3 authentic weighted panes + 16px resize-grip inset.
        let sb_h = 20;
        let sb_y = (height as i32 - sb_h).max(0);
        blit_fill(
            &mut frame,
            w,
            h,
            PxRect {
                x: 0,
                y: sb_y,
                w: width as i32,
                h: sb_h,
            },
            [0xD4, 0xD0, 0xC8, 0xFF],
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
            [0x80, 0x80, 0x80, 0xFF],
        );
        let (p0, p1, p2) = self.status_bar_text();
        let usable_w = (width as i32 - 16).max(120);
        let w0 = (usable_w * 25 / 100).max(52);
        let w1 = (usable_w * 25 / 100).max(52);
        let panes = [
            (0, w0, &p0),
            (w0, w1, &p1),
            (w0 + w1, (usable_w - w0 - w1).max(60), &p2),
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
                        h: sb_h - 6,
                    },
                    [0xA0, 0xA0, 0xA0, 0xFF],
                );
            }
            draw_text_rgba32(
                &mut frame,
                w,
                px + 6,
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

fn draw_scrolling_graph(buf: &mut [u8], w: usize, h: usize, r: PxRect, samples: &[u8], line_col: [u8; 4]) {
    blit_fill(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
    let grid = [0x00, 0x58, 0x00, 0xFF];
    let mut gx = r.x + 12;
    while gx < r.x + r.w {
        blit_fill(buf, w, h, PxRect { x: gx, y: r.y, w: 1, h: r.h }, grid);
        gx += 12;
    }
    let mut gy = r.y + 12;
    while gy < r.y + r.h {
        blit_fill(buf, w, h, PxRect { x: r.x, y: gy, w: r.w, h: 1 }, grid);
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
        let ty = r.y + r.h - 2 - bh.clamp(1, inner_h);
        blit_fill(buf, w, h, PxRect { x: r.x + 2 + px as i32, y: ty, w: 1, h: 2 }, line_col);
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
    fn all_15_dialogs_and_211_controls_match_pe_rsrc() {
        assert_eq!(DIALOGS.len(), 15);
        let total_controls: usize = DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 211);

        let expected: &[(u32, usize, i16, i16)] = &[
            (105, 1, 264, 247),
            (108, 67, 438, 303),
            (109, 3, 438, 303),
            (110, 3, 393, 197),
            (112, 4, 393, 177),
            (116, 7, 222, 85),
            (121, 28, 195, 198),
            (124, 35, 232, 157),
            (129, 8, 200, 92),
            (214, 1, 212, 78),
            (240, 10, 221, 108),
            (250, 7, 214, 116),
            (440, 4, 185, 68),
            (2409, 29, 250, 198),
            (3000, 4, 393, 197),
        ];
        for &(res_id, ctrl_count, cx, cy) in expected {
            let dlg = dialog_by_id(res_id).expect("missing dialog");
            assert_eq!(dlg.controls.len(), ctrl_count, "dialog {res_id} control count");
            assert_eq!((dlg.cx, dlg.cy), (cx, cy), "dialog {res_id} DLU size");
            assert_eq!(dlg.font_name, "MS Shell Dlg");
            assert_eq!(dlg.font_size, 8);
        }
    }

    #[test]
    fn all_11_menus_10_accels_and_198_strings_present() {
        assert_eq!(MENUS.len(), 11);
        let expected_menu_ids = [106, 111, 117, 119, 120, 121, 128, 2400, 3200, 3201, 4001];
        for id in expected_menu_ids {
            let m = menu_by_id(id).expect("missing menu");
            assert!(count_menu_items(m.items) > 0, "menu {id} empty");
        }
        assert_eq!(ACCEL_MAIN.len(), 10);
        assert_eq!(STRINGS.len(), 198);
        assert_eq!(load_string(IDS_APPTITLE), Some("Windows Task Manager"));
        assert_eq!(load_string(IDS_TASKPAGETITLE), Some("Applications"));
        assert_eq!(load_string(IDS_PROCPAGETITLE), Some("Processes"));
        assert_eq!(load_string(IDS_PERFPAGETITLE), Some("Performance"));
        assert_eq!(load_string(IDS_NETPAGETITLE), Some("Networking"));
        assert_eq!(load_string(IDS_USERPAGETITLE), Some("Users"));
    }

    #[test]
    fn exact_hwnd_creation_order_on_main_and_tab_pages() {
        let mut mgr = Win2kXpTaskMgrRecomp::new();
        assert_eq!(mgr.main_dialog.dialog_res_id, IDD_MAINWND);
        assert_eq!(mgr.main_dialog.children.len(), 1);
        assert_eq!(mgr.main_dialog.children[0].control_id, IDC_TABS);
        assert_eq!(
            mgr.main_dialog.children[0].hwnd,
            Win2kXpTaskMgrRecomp::MAIN_BASE_HWND + 1
        );

        // Initial page is Applications (IDD_TASKPAGE = 112): exact DLGTEMPLATE order.
        assert_eq!(mgr.active_page.dialog_res_id, IDD_TASKPAGE);
        let task_ids: Vec<u32> = mgr
            .active_page
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(task_ids, vec![1053, 1050, 1048, 40001]);
        for (i, child) in mgr.active_page.children.iter().enumerate() {
            assert_eq!(child.hwnd, TaskMgrTab::Applications.base_hwnd() + 1 + i as u32);
        }

        // Switch to Processes (IDD_PROCPAGE = 110).
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, TaskMgrTab::Processes.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_PROCPAGE);
        assert_eq!(mgr.active_menu_id, IDR_MAINMENU_PROC);
        let proc_ids: Vec<u32> = mgr
            .active_page
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(proc_ids, vec![1009, 1008, 1010]);
        for (i, child) in mgr.active_page.children.iter().enumerate() {
            assert_eq!(child.hwnd, TaskMgrTab::Processes.base_hwnd() + 1 + i as u32);
        }

        // Switch to Performance (IDD_PERFPAGE = 108): 67 controls in exact PE order.
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, TaskMgrTab::Performance.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_PERFPAGE);
        assert_eq!(mgr.active_menu_id, IDR_MAINMENU_PERF);
        assert_eq!(mgr.active_page.children.len(), 67);
        assert_eq!(mgr.active_page.children[0].control_id, IDC_CPUGRAPH);
        assert_eq!(mgr.active_page.children[1].control_id, IDC_MEMGRAPH);
        assert_eq!(mgr.active_page.children[2].control_id, IDC_MEMHIST);
        assert_eq!(
            mgr.active_page.get_dlg_item_text(IDC_TOTAL_HANDLES),
            Some("4812")
        );

        // Switch to Networking (IDD_NETPAGE = 109) and Users (IDD_USERSPAGE = 3000).
        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, TaskMgrTab::Networking.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_NETPAGE);
        assert_eq!(
            mgr.active_page
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![2600, 2603, 2606]
        );

        assert!(mgr.wm_notify(IDC_TABS, TCN_SELCHANGE, TaskMgrTab::Users.index()));
        assert_eq!(mgr.active_page.dialog_res_id, IDD_USERSPAGE);
        assert_eq!(
            mgr.active_page
                .children
                .iter()
                .map(|c| c.control_id)
                .collect::<Vec<_>>(),
            vec![3002, 3212, 3215, 3210]
        );
    }

    #[test]
    fn live_command_dispatch_size_and_render() {
        let mut mgr = Win2kXpTaskMgrRecomp::new();

        // WM_SIZE updates tab control and active page layout.
        let lparam = ((420u32) << 16) | 460u32;
        assert!(mgr.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(mgr.main_dialog.client_size.w, 460);
        assert_eq!(mgr.main_dialog.client_size.h, 420);
        assert!(mgr.tab_display_rect.w > 400);
        assert!(mgr.tab_display_rect.h > 350);

        // Options toggles and update speed commands.
        assert!(!mgr.always_on_top);
        assert!(mgr.wm_command(IDM_ALWAYSONTOP));
        assert!(mgr.always_on_top);

        assert!(mgr.minimize_on_use);
        assert!(mgr.wm_command(IDM_MINIMIZEONUSE));
        assert!(!mgr.minimize_on_use);
        assert!(mgr.wm_command(IDM_MINIMIZEONUSE));
        assert!(mgr.minimize_on_use);

        assert!(mgr.wm_command(IDM_HIGH));
        assert_eq!(mgr.update_speed, UpdateSpeed::High);
        assert_eq!(mgr.update_speed.interval_ms(), 500);
        assert!(mgr.wm_command(IDM_LOW));
        assert_eq!(mgr.update_speed, UpdateSpeed::Low);
        assert!(mgr.wm_command(IDM_PAUSED));
        assert_eq!(mgr.update_speed, UpdateSpeed::Paused);
        assert!(mgr.wm_command(IDM_NORMAL));
        assert_eq!(mgr.update_speed, UpdateSpeed::Normal);

        // Refresh, Run, Switch To, Terminate Task.
        assert!(mgr.wm_command(IDM_REFRESH));
        assert_eq!(mgr.refresh_count, 1);
        assert!(mgr.wm_command(IDM_RUN));
        assert!(mgr.wm_command(IDC_SWITCHTO as u16));
        assert!(mgr.minimized);
        assert_eq!(mgr.tasks.len(), 2);
        assert!(mgr.wm_command(IDC_TERMINATE as u16));
        assert_eq!(mgr.tasks.len(), 1);

        // Switch to Processes via accelerator (Ctrl+Tab -> IDM_NEXTTAB) and End Process.
        assert_eq!(mgr.translate_accelerator(0x000B, 0x0009), Some(IDM_NEXTTAB));
        assert_eq!(mgr.active_tab, TaskMgrTab::Processes);
        let before = mgr.processes.len();
        assert!(mgr.wm_command(IDC_ENDPROCESS as u16));
        assert_eq!(mgr.processes.len(), before - 1);

        // Render RGBA32 output is non-empty and has expected byte length.
        let rgba = mgr.render_rgba32(460, 420);
        assert_eq!(rgba.len(), 460 * 420 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));

        // Exit command marks closed.
        assert!(!mgr.closed);
        assert!(mgr.wm_command(IDM_EXIT));
        assert!(mgr.closed);
        assert!(mgr.events.contains(&TaskMgrEvent::RunNewTask));
        assert!(mgr.events.contains(&TaskMgrEvent::ExitRequested));
    }

    #[test]
    fn xp_column_sorting_resize_buttons_and_scrolling_perf_graph() {
        let mut mgr = Win2kXpTaskMgrRecomp::new();
        mgr.size_child_page(520, 420);
        assert!(mgr.on_tcn_selchange(TaskMgrTab::Processes.index()));

        // Click CPU header -> descending sort (System Idle Process 98% first).
        let lr = mgr.page_control_screen_rect(IDC_PROCLIST).unwrap();
        let cols = mgr.process_column_rects(lr);
        let cpu_r = cols[2].2;
        let lp_cpu = (((cpu_r.y + 8) as u32) << 16) | ((cpu_r.x + cpu_r.w / 2) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_cpu));
        assert_eq!(mgr.sort_column, XpProcessSortColumn::Cpu);
        assert!(!mgr.sort_ascending);
        assert_eq!(mgr.processes[0].pid, 0);

        // Column resize and narrow viewport reflow keep all columns and buttons in bounds.
        assert_eq!(mgr.resize_column(0, 180), 180);
        mgr.size_child_page(280, 220);
        let narrow_lr = mgr.page_control_screen_rect(IDC_PROCLIST).unwrap();
        let narrow_cols = mgr.process_column_rects(narrow_lr);
        assert_eq!(
            narrow_cols[3].2.x + narrow_cols[3].2.w,
            narrow_lr.x + narrow_lr.w
        );

        // Clicking End Process button terminates selected process.
        let count_before = mgr.processes.len();
        let end_r = mgr.page_control_screen_rect(IDC_ENDPROCESS).unwrap();
        let lp_end = (((end_r.y + 8) as u32) << 16) | ((end_r.x + 8) as u32 & 0xFFFF);
        assert!(mgr.dispatch_message(WM_LBUTTONDOWN, 1, lp_end));
        assert_eq!(mgr.processes.len(), count_before - 1);

        // Performance tab WM_TIMER ticks advance scrolling history and update rendered frame.
        assert!(mgr.on_tcn_selchange(TaskMgrTab::Performance.index()));
        mgr.size_child_page(520, 420);
        let before = mgr.render_rgba32(520, 420);
        let len_before = mgr.cpu_history.len();
        for _ in 0..4 {
            assert!(mgr.dispatch_message(WM_TIMER, 1, 0));
        }
        assert_eq!(mgr.cpu_history.len(), (len_before + 4).min(60));
        assert_ne!(before, mgr.render_rgba32(520, 420));
    }
}
