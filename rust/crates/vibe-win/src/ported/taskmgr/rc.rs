//! 1:1 port of `taskmgr.exe` resource definitions (`resource.h` and `taskmgr.rc`).
//!
//! Preserves exact NT 5.1 command IDs, dialog/control IDs, column tables,
//! accelerator bindings, string table entries, and menu/context-menu layouts.

// PORT-REF: taskmgr.exe:resource.h:IDD_MAINWND
pub const IDD_MAINWND: u16 = 105;
pub const IDR_MAINMENU: u16 = 106;
pub const IDR_MAINMENU_TASK: u16 = 106;
pub const IDI_MAIN: u16 = 107;
pub const IDD_PERFPAGE: u16 = 108;
pub const IDD_NETPAGE: u16 = 109;
pub const IDD_PROCPAGE: u16 = 110;
pub const IDR_PROC_CONTEXT: u16 = 111;
pub const IDD_TASKPAGE: u16 = 112;
pub const IDD_CREATEDESKTOP: u16 = 116;
pub const IDR_TASK_CONTEXT: u16 = 117;
pub const IDI_DEFAULT: u16 = 118;
pub const IDR_TASKVIEW: u16 = 119;
pub const IDR_ACCELERATORS: u16 = 120;
pub const IDR_MAINMENU_PERF: u16 = 120;
pub const IDD_SELECTPROCCOLS: u16 = 121;
pub const IDR_MAINMENU_PROC: u16 = 121;
pub const IDD_AFFINITY: u16 = 124;
pub const IDR_TRAYMENU: u16 = 128;
pub const IDD_SELECTUSERCOLUMNS: u16 = 129;
pub const IDR_MAINMENU_NET: u16 = 2400;
pub const IDD_SELECTNETCOLS: u16 = 2409;
pub const IDD_USERSPAGE: u16 = 3000;
pub const IDR_MAINMENU_USER: u16 = 3200;
pub const IDR_USER_CONTEXT: u16 = 3201;
pub const IDR_POPUP_SHUTDOWN: u16 = 4001;

// Control IDs
// PORT-REF: taskmgr.exe:main.cpp:IDC_STATUSWND
pub const IDC_STATUSWND: u16 = 100;
// PORT-REF: taskmgr.exe:resource.h:IDC_TABS
pub const IDC_TABS: u16 = 1000;
pub const IDC_CPUFRAME: u16 = 1001;
pub const IDC_MEMFRAME: u16 = 1002;
pub const IDC_CPUMETER: u16 = 1004;
pub const IDC_MEMMETER: u16 = 1005;
pub const IDC_MEMGRAPH: u16 = 1006;
pub const IDC_SHOWALL: u16 = 1008;
pub const IDC_PROCLIST: u16 = 1009;
pub const IDC_TERMINATE: u16 = 1010;
pub const IDC_DEBUG: u16 = 1011;
pub const IDC_TOTAL_PHYSICAL: u16 = 1012;
pub const IDC_AVAIL_PHYSICAL: u16 = 1013;
pub const IDC_COMMIT_TOTAL: u16 = 1014;
pub const IDC_FILE_CACHE: u16 = 1015;
pub const IDC_COMMIT_LIMIT: u16 = 1017;
pub const IDC_COMMIT_PEAK: u16 = 1018;
pub const IDC_KERNEL_TOTAL: u16 = 1019;
pub const IDC_KERNEL_PAGED: u16 = 1026;
pub const IDC_TOTAL_HANDLES: u16 = 1034;
pub const IDC_TOTAL_THREADS: u16 = 1036;
pub const IDC_TOTAL_PROCESSES: u16 = 1038;
pub const IDC_KERNEL_NONPAGED: u16 = 1040;
pub const IDC_TILEHORZ: u16 = 1043;
pub const IDC_TILEVERT: u16 = 1044;
pub const IDC_CASCADE: u16 = 1045;
pub const IDC_MINIMIZE: u16 = 1046;
pub const IDC_MAXIMIZE: u16 = 1047;
pub const IDC_SWITCHTO: u16 = 1048;
pub const IDC_BRINGTOFRONT: u16 = 1049;
pub const IDC_ENDTASK: u16 = 1050;
pub const IDC_TASKLIST: u16 = 1053;
pub const IDC_NICTOTALS: u16 = 2600;
pub const IDC_USERLIST: u16 = 3002;

// Standard dialog button IDs
pub const IDOK: u16 = 1;
pub const IDCANCEL: u16 = 2;

// Menu command IDs
// PORT-REF: taskmgr.exe:resource.h:IDM_RUN
pub const IDM_RUN: u16 = 40001;
pub const IDM_EXIT: u16 = 40002;
pub const IDM_ENDTASK: u16 = 40003;
pub const IDM_SWITCHTO: u16 = 40004;
pub const IDM_BRINGTOFONT: u16 = 40005;
pub const IDM_ALWAYSONTOP: u16 = 40006;
pub const IDM_MINIMIZEONUSE: u16 = 40007;
pub const IDM_MINIMIZE: u16 = 40008;
pub const IDM_MAXIMIZE: u16 = 40009;
pub const IDM_RESTORE: u16 = 40011;
pub const IDM_CASCADE: u16 = 40012;
pub const IDM_TILEHORIZONTALLY: u16 = 40013;
pub const IDM_TILEVERTICALLY: u16 = 40014;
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

// Process priority commands
// PORT-REF: taskmgr.exe:resource.h:IDM_PROC_REALTIME
pub const IDM_PROC_REALTIME: u16 = 40029;
pub const IDM_PROC_ABOVENORMAL: u16 = 40030;
pub const IDM_PROC_HIGH: u16 = 40031;
pub const IDM_PROC_NORMAL: u16 = 40032;
pub const IDM_PROC_BELOWNORMAL: u16 = 40033;
pub const IDM_PROC_LOW: u16 = 40034;
/// Alias for `IDM_PROC_LOW`, which maps to `IDLE_PRIORITY_CLASS` in `CProcPage::SetPriority`.
pub const IDM_PROC_IDLE: u16 = IDM_PROC_LOW;

// Task commands
// PORT-REF: taskmgr.exe:resource.h:IDM_TASK_MINIMIZE
pub const IDM_NEWDESKTOP: u16 = 40038;
pub const IDM_TASK_MINIMIZE: u16 = 40039;
pub const IDM_TASK_MAXIMIZE: u16 = 40040;
pub const IDM_TASK_CASCADE: u16 = 40041;
pub const IDM_TASK_TILEHORZ: u16 = 40042;
pub const IDM_TASK_TILEVERT: u16 = 30043;
pub const IDM_TASK_SWITCHTO: u16 = 40044;
pub const IDM_TASK_BRINGTOFRONT: u16 = 40045;
pub const IDM_TASK_ENDTASK: u16 = 40046;
pub const IDM_TASK_FINDPROCESS: u16 = 40047;
pub const IDM_HELP: u16 = 40049;
pub const IDM_PROCCOLS: u16 = 40052;
pub const IDM_REFRESH: u16 = 40053;
pub const IDM_WHATSTHIS: u16 = 40054;
pub const IDM_AFFINITY: u16 = 40055;
pub const IDM_KERNELTIMES: u16 = 40056;
pub const IDM_HIDE: u16 = 40063;
pub const IDM_RESTORETASKMAN: u16 = 40064;
pub const IDM_HIDEWHENMIN: u16 = 40065;
pub const IDM_TRAYMENU: u16 = 40069;
pub const IDM_SHOW16BIT: u16 = 40098;
pub const IDM_NOTITLE: u16 = 40099;
pub const IDC_NEXTTAB: u16 = 40100;
pub const IDC_PREVTAB: u16 = 40101;
pub const IDM_ENDTREE: u16 = 40105;
/// Alias for `IDM_ENDTREE` (`End Process &Tree`).
pub const IDM_PROC_TERMINATETREE: u16 = IDM_ENDTREE;
pub const IDM_USERCOLS: u16 = 40109;

// Networking page menu commands
// PORT-REF: taskmgr.exe:resource.h:IDM_BYTESSENT
pub const IDM_BYTESSENT: u16 = 2401;
pub const IDM_BYTESRECEIVED: u16 = 2402;
pub const IDM_BYTESTOTAL: u16 = 2403;
pub const IDM_NETCOL: u16 = 2404;
pub const IDM_SHOWALLDATA: u16 = 2405;
pub const IDM_NETRESET: u16 = 2406;
pub const IDM_AUTOSIZE: u16 = 2407;
pub const IDM_SHOWSCALE: u16 = 2408;
pub const IDM_TABALWAYSACTIVE: u16 = 2410;

// Users page menu commands
// PORT-REF: taskmgr.exe:resource.h:IDM_SENDMESSAGE
pub const IDM_SENDMESSAGE: u16 = 3210;
pub const IDM_CONNECT: u16 = 3211;
pub const IDM_DISCONNECT: u16 = 3212;
pub const IDM_REMOTECONTROL: u16 = 3213;
pub const IDM_RESET: u16 = 3214;
pub const IDM_LOGOFF: u16 = 3215;
pub const IDM_SHOWDOMAINNAMES: u16 = 3220;

// Shut Down menu commands
// PORT-REF: taskmgr.exe:resource.h:IDM_MENU_SHUTDOWN
pub const IDM_MENU_SHUTDOWN: u16 = 4000;
pub const IDM_HIBERNATE: u16 = 4002;
pub const IDM_SHUTDOWN: u16 = 4003;
pub const IDM_STANDBY: u16 = 4004;
pub const IDM_RESTART: u16 = 4005;
pub const IDM_LOGOFF_CURRENTUSER: u16 = 4006;
pub const IDM_SWITCHUSER: u16 = 4007;
pub const IDM_DISCONNECT_CURRENTUSER: u16 = 4008;
pub const IDM_EJECT: u16 = 4009;
pub const IDM_LOCKWORKSTATION: u16 = 4010;

// Radio group bounds from taskmgr.h
// PORT-REF: taskmgr.exe:taskmgr.h:VM_FIRST
pub const VM_FIRST: u16 = IDM_LARGEICONS;
pub const VM_LAST: u16 = IDM_DETAILS;
pub const CM_FIRST: u16 = IDM_ALLCPUS;
pub const CM_LAST: u16 = IDM_MULTIGRAPH;
pub const US_FIRST: u16 = IDM_HIGH;
pub const US_LAST: u16 = IDM_PAUSED;

// Private window messages from taskmgr.h
// PORT-REF: taskmgr.exe:taskmgr.h:WM_FINDPROC
pub const WM_USER: u32 = 0x0400;
pub const WM_FINDPROC: u32 = WM_USER + 1;
pub const PM_NOTIFYWAITING: u32 = WM_USER + 2;
pub const PM_QUITTRAYTHREAD: u32 = WM_USER + 3;
pub const PM_INITIALIZEICONS: u32 = WM_USER + 4;

// Win32 priority class constants
pub const IDLE_PRIORITY_CLASS: u32 = 0x0000_0040;
pub const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
pub const NORMAL_PRIORITY_CLASS: u32 = 0x0000_0020;
pub const ABOVE_NORMAL_PRIORITY_CLASS: u32 = 0x0000_8000;
pub const HIGH_PRIORITY_CLASS: u32 = 0x0000_0080;
pub const REALTIME_PRIORITY_CLASS: u32 = 0x0000_0100;

// String table entries from taskmgr.rc
// PORT-REF: taskmgr.exe:taskmgr.rc:STRINGTABLE
pub const IDS_APPTITLE: &str = "Windows Task Manager";
pub const IDS_TASKPAGETITLE: &str = "Applications";
pub const IDS_PROCPAGETITLE: &str = "Processes";
pub const IDS_PERFPAGETITLE: &str = "Performance";
pub const IDS_NETPAGETITLE: &str = "Networking";
pub const IDS_USERPAGETITLE: &str = "Users";
pub const IDS_SYSPROC: &str = "System Idle Process";
pub const IDS_RUNNING: &str = "Running";
pub const IDS_HUNG: &str = "Not Responding";
pub const IDS_WARNING: &str = "Task Manager Warning";
pub const IDS_CANTKILL: &str = "Unable to Terminate Process";
pub const IDS_KILLSYS: &str =
    "This is a critical system process.  Task Manager cannot end this process.";
pub const IDS_NOAFFINITYMASK: &str =
    "The process must have affinity with at least one processor.";

/// ListView column alignment matching `LVCFMT_LEFT` / `LVCFMT_RIGHT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColumnAlign {
    Left,
    Right,
}

/// Process page column IDs matching `COLUMNID` in `taskmgr.h`.
// PORT-REF: taskmgr.exe:taskmgr.h:COLUMNID
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum ProcColumnId {
    ImageName = 0,
    Pid = 1,
    UserName = 2,
    SessionId = 3,
    Cpu = 4,
    CpuTime = 5,
    MemUsage = 6,
    MemPeak = 7,
    MemUsageDiff = 8,
    PageFaults = 9,
    PageFaultsDiff = 10,
    CommitCharge = 11,
    PagedPool = 12,
    NonPagedPool = 13,
    BasePriority = 14,
    HandleCount = 15,
    ThreadCount = 16,
    UserObjects = 17,
    GdiObjects = 18,
    ReadOperCount = 19,
    WriteOperCount = 20,
    OtherOperCount = 21,
    ReadXferCount = 22,
    WriteXferCount = 23,
    OtherXferCount = 24,
}

pub const NUM_PROC_COLUMNS: usize = 25;

/// Metadata for a Process page column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcColumnDef {
    pub id: ProcColumnId,
    pub string_id: u16,
    pub title: &'static str,
    pub align: ColumnAlign,
    pub default_width: i32,
}

/// Exact 25 Process page columns matching `ColumnDefaults[NUM_COLUMN]` in `procpage.cpp`
/// and `STRINGTABLE` in `taskmgr.rc`.
// PORT-REF: taskmgr.exe:procpage.cpp:ColumnDefaults
pub const PROC_COLUMNS: [ProcColumnDef; NUM_PROC_COLUMNS] = [
    ProcColumnDef { id: ProcColumnId::ImageName, string_id: 20001, title: "Image Name", align: ColumnAlign::Left, default_width: 0x6B },
    ProcColumnDef { id: ProcColumnId::Pid, string_id: 20002, title: "PID", align: ColumnAlign::Right, default_width: 50 },
    ProcColumnDef { id: ProcColumnId::UserName, string_id: 20018, title: "User Name", align: ColumnAlign::Left, default_width: 0x6B },
    ProcColumnDef { id: ProcColumnId::SessionId, string_id: 20017, title: "Session ID", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::Cpu, string_id: 20003, title: "CPU", align: ColumnAlign::Right, default_width: 35 },
    ProcColumnDef { id: ProcColumnId::CpuTime, string_id: 20004, title: "CPU Time", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::MemUsage, string_id: 20005, title: "Mem Usage", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::MemPeak, string_id: 21004, title: "Peak Mem Usage", align: ColumnAlign::Right, default_width: 100 },
    ProcColumnDef { id: ProcColumnId::MemUsageDiff, string_id: 20006, title: "Mem Delta", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::PageFaults, string_id: 20007, title: "Page Faults", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::PageFaultsDiff, string_id: 20008, title: "PF Delta", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::CommitCharge, string_id: 20009, title: "VM Size", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::PagedPool, string_id: 20010, title: "Paged Pool", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::NonPagedPool, string_id: 20011, title: "NP Pool", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::BasePriority, string_id: 20012, title: "Base Pri", align: ColumnAlign::Right, default_width: 60 },
    ProcColumnDef { id: ProcColumnId::HandleCount, string_id: 20013, title: "Handles", align: ColumnAlign::Right, default_width: 60 },
    ProcColumnDef { id: ProcColumnId::ThreadCount, string_id: 20014, title: "Threads", align: ColumnAlign::Right, default_width: 60 },
    ProcColumnDef { id: ProcColumnId::UserObjects, string_id: 20015, title: "USER Objects", align: ColumnAlign::Right, default_width: 60 },
    ProcColumnDef { id: ProcColumnId::GdiObjects, string_id: 20016, title: "GDI Objects", align: ColumnAlign::Right, default_width: 60 },
    ProcColumnDef { id: ProcColumnId::ReadOperCount, string_id: 21005, title: "I/O Reads", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::WriteOperCount, string_id: 21006, title: "I/O Writes", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::OtherOperCount, string_id: 21007, title: "I/O Other", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::ReadXferCount, string_id: 21008, title: "I/O Read Bytes", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::WriteXferCount, string_id: 21009, title: "I/O Write Bytes", align: ColumnAlign::Right, default_width: 70 },
    ProcColumnDef { id: ProcColumnId::OtherXferCount, string_id: 21010, title: "I/O Other Bytes", align: ColumnAlign::Right, default_width: 70 },
];

/// Default visible columns on non-TS machines (`g_aDefaultCols` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:g_aDefaultCols
pub const DEFAULT_PROC_COLS: &[ProcColumnId] = &[
    ProcColumnId::ImageName,
    ProcColumnId::UserName,
    ProcColumnId::Cpu,
    ProcColumnId::MemUsage,
];

/// Default visible columns on Terminal Services machines (`g_aTSCols` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:g_aTSCols
pub const DEFAULT_TS_PROC_COLS: &[ProcColumnId] = &[
    ProcColumnId::ImageName,
    ProcColumnId::UserName,
    ProcColumnId::SessionId,
    ProcColumnId::Cpu,
    ProcColumnId::MemUsage,
];

/// Applications (Tasks) page column IDs matching `TASKCOLUMNID` in `taskpage.cpp`.
// PORT-REF: taskmgr.exe:taskpage.cpp:TaskColumnDefaults
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum TaskColumnId {
    TaskName = 0,
    TaskStatus = 1,
    TaskWinStation = 2,
    TaskDesktop = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TaskColumnDef {
    pub id: TaskColumnId,
    pub string_id: u16,
    pub title: &'static str,
    pub align: ColumnAlign,
    pub default_width: i32,
}

pub const TASK_COLUMNS: [TaskColumnDef; 4] = [
    TaskColumnDef { id: TaskColumnId::TaskName, string_id: 21000, title: "Task", align: ColumnAlign::Left, default_width: 250 },
    TaskColumnDef { id: TaskColumnId::TaskStatus, string_id: 21001, title: "Status", align: ColumnAlign::Left, default_width: 97 },
    TaskColumnDef { id: TaskColumnId::TaskWinStation, string_id: 21002, title: "WinStation", align: ColumnAlign::Left, default_width: 70 },
    TaskColumnDef { id: TaskColumnId::TaskDesktop, string_id: 21003, title: "Desktop", align: ColumnAlign::Left, default_width: 70 },
];

pub const DEFAULT_TASK_COLS: &[TaskColumnId] = &[
    TaskColumnId::TaskName,
    TaskColumnId::TaskStatus,
];

/// Networking page column IDs matching `NETCOLUMNID` in `taskmgr.h`.
// PORT-REF: taskmgr.exe:taskmgr.h:NETCOLUMNID
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum NetColumnId {
    AdapterName = 0,
    AdapterDesc = 1,
    NetworkUtil = 2,
    LinkSpeed = 3,
    State = 4,
    BytesSentThru = 5,
    BytesRecThru = 6,
    BytesTotalThru = 7,
    BytesSent = 8,
    BytesRec = 9,
    BytesTotal = 10,
    BytesSentPerInter = 11,
    BytesRecPerInter = 12,
    BytesTotalPerInter = 13,
    UnicastsSent = 14,
    UnicastsRec = 15,
    UnicastsTotal = 16,
    UnicastsSentPerInter = 17,
    UnicastsRecPerInter = 18,
    UnicastsTotalPerInter = 19,
    NonUnicastsSent = 20,
    NonUnicastsRec = 21,
    NonUnicastsTotal = 22,
    NonUnicastsSentPerInter = 23,
    NonUnicastsRecPerInter = 24,
    NonUnicastsTotalPerInter = 25,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetColumnDef {
    pub id: NetColumnId,
    pub string_id: u16,
    pub title: &'static str,
    pub align: ColumnAlign,
    pub default_width: i32,
}

// PORT-REF: taskmgr.exe:netpage.cpp:NetColumnDefaults
pub const NET_COLUMNS: [NetColumnDef; 5] = [
    NetColumnDef { id: NetColumnId::AdapterName, string_id: 21100, title: "Adapter Name", align: ColumnAlign::Left, default_width: 96 },
    NetColumnDef { id: NetColumnId::AdapterDesc, string_id: 21101, title: "Adapter Description", align: ColumnAlign::Left, default_width: 96 },
    NetColumnDef { id: NetColumnId::NetworkUtil, string_id: 21102, title: "Network Utilization", align: ColumnAlign::Right, default_width: 96 },
    NetColumnDef { id: NetColumnId::LinkSpeed, string_id: 21103, title: "Link Speed", align: ColumnAlign::Right, default_width: 60 },
    NetColumnDef { id: NetColumnId::State, string_id: 21104, title: "State", align: ColumnAlign::Right, default_width: 96 },
];

pub const DEFAULT_NET_COLS: &[NetColumnId] = &[
    NetColumnId::AdapterName,
    NetColumnId::NetworkUtil,
    NetColumnId::LinkSpeed,
    NetColumnId::State,
];

/// Users page column IDs matching `userpage.cpp` and `taskmgr.rc`.
// PORT-REF: taskmgr.exe:taskmgr.rc:IDS_USR_COL_USERNAME
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum UserColumnId {
    UserName = 0,
    SessionId = 1,
    SessionStatus = 2,
    ClientName = 3,
    WinStaName = 4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UserColumnDef {
    pub id: UserColumnId,
    pub string_id: u16,
    pub title: &'static str,
    pub align: ColumnAlign,
    pub default_width: i32,
}

pub const USER_COLUMNS: [UserColumnDef; 5] = [
    UserColumnDef { id: UserColumnId::UserName, string_id: 3100, title: "User", align: ColumnAlign::Left, default_width: 120 },
    UserColumnDef { id: UserColumnId::SessionId, string_id: 3101, title: "ID", align: ColumnAlign::Right, default_width: 40 },
    UserColumnDef { id: UserColumnId::SessionStatus, string_id: 3102, title: "Status", align: ColumnAlign::Left, default_width: 80 },
    UserColumnDef { id: UserColumnId::ClientName, string_id: 3103, title: "Client Name", align: ColumnAlign::Left, default_width: 100 },
    UserColumnDef { id: UserColumnId::WinStaName, string_id: 3104, title: "Session", align: ColumnAlign::Left, default_width: 80 },
];

/// Menu entry node matching `taskmgr.rc` `MENU` blocks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuItem {
    Command {
        id: u16,
        label: &'static str,
        checked: bool,
        enabled: bool,
        default_item: bool,
    },
    Popup {
        label: &'static str,
        items: &'static [MenuItem],
    },
    Separator,
}

/// Dynamic context menu entry with runtime checked/enabled/default flags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeMenuItem {
    Command {
        id: u16,
        label: &'static str,
        checked: bool,
        radio_checked: bool,
        enabled: bool,
        default_item: bool,
    },
    Popup {
        label: &'static str,
        items: Vec<RuntimeMenuItem>,
    },
    Separator,
}

const fn cmd(id: u16, label: &'static str) -> MenuItem {
    MenuItem::Command {
        id,
        label,
        checked: false,
        enabled: true,
        default_item: false,
    }
}

const fn cmd_checked(id: u16, label: &'static str) -> MenuItem {
    MenuItem::Command {
        id,
        label,
        checked: true,
        enabled: true,
        default_item: false,
    }
}

// Shared submenus from taskmgr.rc
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_MAINMENU_TASK
pub const MENU_FILE_STANDARD: &[MenuItem] = &[
    cmd(IDM_RUN, "&New Task (Run...)"),
    MenuItem::Separator,
    cmd(IDM_EXIT, "E&xit Task Manager"),
];

pub const MENU_UPDATE_SPEED: &[MenuItem] = &[
    cmd(IDM_HIGH, "&High"),
    cmd(IDM_NORMAL, "&Normal"),
    cmd(IDM_LOW, "&Low"),
    cmd(IDM_PAUSED, "&Paused"),
];

pub const MENU_HELP: &[MenuItem] = &[
    cmd(IDM_HELP, "Task Manager &Help Topics"),
    MenuItem::Separator,
    cmd(IDM_ABOUT, "&About Task Manager"),
];

pub const MENU_OPTIONS_STANDARD: &[MenuItem] = &[
    cmd(IDM_ALWAYSONTOP, "&Always On Top"),
    cmd_checked(IDM_MINIMIZEONUSE, "&Minimize On Use"),
    cmd_checked(IDM_HIDEWHENMIN, "&Hide When Minimized"),
];

pub const MENU_OPTIONS_PROC: &[MenuItem] = &[
    cmd(IDM_ALWAYSONTOP, "&Always On Top"),
    cmd_checked(IDM_MINIMIZEONUSE, "&Minimize On Use"),
    cmd_checked(IDM_HIDEWHENMIN, "&Hide When Minimized"),
    cmd_checked(IDM_SHOW16BIT, "&Show 16-bit tasks"),
];

pub const MENU_VIEW_TASK: &[MenuItem] = &[
    cmd(IDM_REFRESH, "&Refresh Now"),
    MenuItem::Popup { label: "&Update Speed", items: MENU_UPDATE_SPEED },
    MenuItem::Separator,
    cmd(IDM_LARGEICONS, "Lar&ge Icons"),
    cmd(IDM_SMALLICONS, "S&mall Icons"),
    cmd(IDM_DETAILS, "&Details"),
];

pub const MENU_VIEW_PROC: &[MenuItem] = &[
    cmd(IDM_REFRESH, "&Refresh Now"),
    MenuItem::Popup { label: "&Update Speed", items: MENU_UPDATE_SPEED },
    MenuItem::Separator,
    cmd(IDM_PROCCOLS, "&Select Columns..."),
];

pub const MENU_CPU_HISTORY: &[MenuItem] = &[
    cmd(IDM_ALLCPUS, "&One Graph, All CPUs"),
    cmd(IDM_MULTIGRAPH, "One Graph &Per CPU"),
];

pub const MENU_VIEW_PERF: &[MenuItem] = &[
    cmd(IDM_REFRESH, "&Refresh Now"),
    MenuItem::Popup { label: "&Update Speed", items: MENU_UPDATE_SPEED },
    MenuItem::Separator,
    MenuItem::Popup { label: "&CPU History", items: MENU_CPU_HISTORY },
    cmd(IDM_KERNELTIMES, "&Show Kernel Times"),
];

pub const MENU_WINDOWS: &[MenuItem] = &[
    cmd(IDM_TASK_TILEHORZ, "Tile &Horizontally"),
    cmd(IDM_TASK_TILEVERT, "Tile &Vertically"),
    cmd(IDM_TASK_MINIMIZE, "&Minimize"),
    cmd(IDM_TASK_MAXIMIZE, "Ma&ximize"),
    cmd(IDM_TASK_CASCADE, "&Cascade"),
    cmd(IDM_TASK_BRINGTOFRONT, "&Bring To Front"),
];

/// Main menu bar for Applications tab (`IDR_MAINMENU_TASK`).
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_MAINMENU_TASK
pub const MAINMENU_TASK: &[MenuItem] = &[
    MenuItem::Popup { label: "&File", items: MENU_FILE_STANDARD },
    MenuItem::Popup { label: "&Options", items: MENU_OPTIONS_STANDARD },
    MenuItem::Popup { label: "&View", items: MENU_VIEW_TASK },
    MenuItem::Popup { label: "&Windows", items: MENU_WINDOWS },
    cmd(IDM_MENU_SHUTDOWN, "Sh&ut Down"),
    MenuItem::Popup { label: "&Help", items: MENU_HELP },
];

/// Main menu bar for Processes tab (`IDR_MAINMENU_PROC`).
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_MAINMENU_PROC
pub const MAINMENU_PROC: &[MenuItem] = &[
    MenuItem::Popup { label: "&File", items: MENU_FILE_STANDARD },
    MenuItem::Popup { label: "&Options", items: MENU_OPTIONS_PROC },
    MenuItem::Popup { label: "&View", items: MENU_VIEW_PROC },
    cmd(IDM_MENU_SHUTDOWN, "Sh&ut Down"),
    MenuItem::Popup { label: "&Help", items: MENU_HELP },
];

/// Main menu bar for Performance tab (`IDR_MAINMENU_PERF`).
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_MAINMENU_PERF
pub const MAINMENU_PERF: &[MenuItem] = &[
    MenuItem::Popup { label: "&File", items: MENU_FILE_STANDARD },
    MenuItem::Popup { label: "&Options", items: MENU_OPTIONS_STANDARD },
    MenuItem::Popup { label: "&View", items: MENU_VIEW_PERF },
    cmd(IDM_MENU_SHUTDOWN, "Sh&ut Down"),
    MenuItem::Popup { label: "&Help", items: MENU_HELP },
];

/// Set Priority submenu inside `IDR_PROC_CONTEXT`.
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_PROC_CONTEXT
pub const MENU_PROC_PRIORITY: &[MenuItem] = &[
    cmd(IDM_PROC_REALTIME, "&Realtime"),
    cmd(IDM_PROC_HIGH, "&High"),
    cmd(IDM_PROC_ABOVENORMAL, "&AboveNormal"),
    cmd(IDM_PROC_NORMAL, "&Normal"),
    cmd(IDM_PROC_BELOWNORMAL, "&BelowNormal"),
    cmd(IDM_PROC_LOW, "&Low"),
];

/// Process-row context menu (`IDR_PROC_CONTEXT` in `taskmgr.rc`).
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_PROC_CONTEXT
pub const PROC_CONTEXT_MENU: &[MenuItem] = &[
    cmd(IDM_PROC_TERMINATE, "&End Process"),
    cmd(IDM_ENDTREE, "End Process &Tree"),
    cmd(IDM_PROC_DEBUG, "&Debug"),
    MenuItem::Separator,
    MenuItem::Popup { label: "Set &Priority", items: MENU_PROC_PRIORITY },
    cmd(IDM_AFFINITY, "Set &Affinity..."),
];

/// Empty-area context menu for the Processes listview (no process row hit).
pub const PROC_EMPTY_CONTEXT_MENU: &[MenuItem] = &[
    cmd(IDM_REFRESH, "&Refresh Now"),
    MenuItem::Separator,
    cmd(IDM_PROCCOLS, "&Select Columns..."),
];

/// Selected-task context menu (`IDR_TASK_CONTEXT` in `taskmgr.rc`).
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_TASK_CONTEXT
pub const TASK_CONTEXT_MENU: &[MenuItem] = &[
    MenuItem::Command {
        id: IDM_TASK_SWITCHTO,
        label: "&Switch To",
        checked: false,
        enabled: true,
        default_item: true,
    },
    cmd(IDM_TASK_BRINGTOFRONT, "&Bring To Front"),
    MenuItem::Separator,
    cmd(IDM_TASK_MINIMIZE, "&Minimize"),
    cmd(IDM_TASK_MAXIMIZE, "Ma&ximize"),
    cmd(IDM_TASK_CASCADE, "&Cascade"),
    cmd(IDM_TASK_TILEHORZ, "Tile &Horizontally"),
    cmd(IDM_TASK_TILEVERT, "Tile &Vertically"),
    MenuItem::Separator,
    cmd(IDM_TASK_ENDTASK, "&End Task"),
    cmd(IDM_TASK_FINDPROCESS, "&Go To Process"),
];

/// Empty-area context menu for the Applications listview (`IDR_TASKVIEW` in `taskmgr.rc`).
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_TASKVIEW
pub const TASK_EMPTY_CONTEXT_MENU: &[MenuItem] = &[
    cmd(IDM_RUN, "New Task (&Run...)"),
    MenuItem::Separator,
    cmd(IDM_LARGEICONS, "Lar&ge Icons"),
    cmd(IDM_SMALLICONS, "S&mall Icons"),
    cmd(IDM_DETAILS, "&Details"),
];

/// Users row context menu (`IDR_USER_CONTEXT` in `taskmgr.rc`).
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_USER_CONTEXT
pub const USER_CONTEXT_MENU: &[MenuItem] = &[
    cmd(IDM_SENDMESSAGE, "&Send Message..."),
    MenuItem::Separator,
    cmd(IDM_CONNECT, "&Connect"),
    cmd(IDM_DISCONNECT, "&Disconnect"),
    cmd(IDM_LOGOFF, "&Log Off"),
    cmd(IDM_REMOTECONTROL, "Remote Control"),
];

/// Tray icon popup menu (`IDR_TRAYMENU` in `taskmgr.rc`).
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_TRAYMENU
pub const TRAY_CONTEXT_MENU: &[MenuItem] = &[
    cmd(IDM_RESTORETASKMAN, "&Restore"),
    cmd(IDM_EXIT, "&Close"),
    MenuItem::Separator,
    cmd(IDM_ALWAYSONTOP, "&Always on Top"),
];

/// Accelerator entry matching `IDR_ACCELERATORS` in `taskmgr.rc`.
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_ACCELERATORS
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcceleratorDef {
    pub vk: u16,
    pub ctrl: bool,
    pub shift: bool,
    pub cmd_id: u16,
}

pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_PRIOR: u16 = 0x21;
pub const VK_NEXT: u16 = 0x22;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;
pub const VK_F5: u16 = 0x74;

pub const ACCELERATORS: &[AcceleratorDef] = &[
    AcceleratorDef { vk: VK_DELETE, ctrl: false, shift: false, cmd_id: IDC_ENDTASK },
    AcceleratorDef { vk: VK_ESCAPE, ctrl: false, shift: true, cmd_id: IDM_HIDE },
    AcceleratorDef { vk: VK_F1, ctrl: false, shift: false, cmd_id: IDM_HELP },
    AcceleratorDef { vk: VK_F5, ctrl: false, shift: false, cmd_id: IDM_REFRESH },
    AcceleratorDef { vk: VK_RETURN, ctrl: false, shift: false, cmd_id: IDC_SWITCHTO },
    AcceleratorDef { vk: VK_RETURN, ctrl: false, shift: true, cmd_id: IDC_BRINGTOFRONT },
    AcceleratorDef { vk: VK_TAB, ctrl: true, shift: false, cmd_id: IDC_NEXTTAB },
    AcceleratorDef { vk: VK_TAB, ctrl: true, shift: true, cmd_id: IDC_PREVTAB },
    AcceleratorDef { vk: VK_PRIOR, ctrl: true, shift: false, cmd_id: IDC_PREVTAB },
    AcceleratorDef { vk: VK_NEXT, ctrl: true, shift: false, cmd_id: IDC_NEXTTAB },
];

/// Look up the menu-tracking status bar help string for an `IDM_*` command ID.
// PORT-REF: taskmgr.exe:taskmgr.rc:STRINGTABLE
pub fn command_help_string(cmd_id: u16) -> Option<&'static str> {
    match cmd_id {
        IDM_RUN => Some("Runs a new program"),
        IDM_EXIT => Some("Exits the Task Manager application"),
        IDM_ALWAYSONTOP => Some("Task Manager remains in front of all other windows unless minimized"),
        IDM_MINIMIZEONUSE => Some("Task Manager is minimized when a SwitchTo operation is performed"),
        IDM_HIDEWHENMIN => Some("Hide the Task Manager when it is minimized"),
        IDM_REFRESH => Some("Force Task Manager to update now, regardless of Update Speed setting"),
        IDM_HIGH => Some("Updates the display twice per second"),
        IDM_NORMAL => Some("Updates the display every two seconds"),
        IDM_LOW => Some("Updates the display every four seconds"),
        IDM_PAUSED => Some("Display does not automatically update"),
        IDM_LARGEICONS => Some("Displays tasks by using large icons"),
        IDM_SMALLICONS => Some("Displays tasks by using small icons"),
        IDM_DETAILS => Some("Displays information about each task"),
        IDM_ALLCPUS => Some("A single history graph shows total CPU usage"),
        IDM_MULTIGRAPH => Some("Each CPU has its own history graph"),
        IDM_KERNELTIMES => Some("Displays kernel time in the performance graphs"),
        IDM_PROC_TERMINATE => Some("Removes the process from the system"),
        IDM_ENDTREE => Some("Removes this process and all descendants from the system."),
        IDM_PROC_DEBUG => Some("Attaches the debugger to this process"),
        IDM_PROC_REALTIME => Some("Sets process to the REALTIME priority class"),
        IDM_PROC_HIGH => Some("Sets process to the HIGH priority class"),
        IDM_PROC_ABOVENORMAL => Some("Sets process to the ABOVE NORMAL priority class"),
        IDM_PROC_NORMAL => Some("Sets process to the NORMAL priority class"),
        IDM_PROC_BELOWNORMAL => Some("Sets process to the BELOW NORMAL priority class"),
        IDM_PROC_LOW => Some("Sets process to the LOW priority class"),
        IDM_AFFINITY => Some("Controls which processors the process will be allowed to run on"),
        IDM_PROCCOLS => Some("Select which columns will be visible on the Process page"),
        IDM_ABOUT => Some("Displays program information, version number, and copyright"),
        IDM_HELP => Some("Displays Task Manager help topics"),
        _ => None,
    }
}
