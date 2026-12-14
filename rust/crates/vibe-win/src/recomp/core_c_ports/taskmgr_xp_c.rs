//! Windows XP Task Manager (`taskmgr.exe`, NT 5.1)
//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/taskmgr_xp_c.c`.
//!
//! Covers:
//! - Exact NT 5.1 Win32 dialog, menu, control, command, and message IDs
//! - `CProcPage` process table, filtering, priority/affinity, End Process Tree,
//!   and deterministic multi-column sorting (`CompareProcInfo` parity)
//! - `CPerfPage` CPU/Kernel/Commit ring-buffer history, NT 100ns tick delta math,
//!   scrolling graph coordinate projection, and segmented LED bar-gauge math
//! - `CTaskPage` window list, Switch To / Bring To Front / tile / cascade,
//!   Go To Process, and two-phase EndTask (`WM_CLOSE` grace timeout -> force kill)
//! - `CSysTray` 12-level CPU usage tray icon meter, 16x16 RGBA32 icon rasterizer,
//!   tooltip formatting, and tray click/restore state machine
//! - Top-level `TaskMgrApp` `WndProc` dispatch, tiny-footprint mode, and status bar

#![forbid(unsafe_code)]
#![allow(dead_code)]

// ---------------------------------------------------------------------------
// Win32 message and notification constants (1:1 with taskmgr_xp_c.c)
// ---------------------------------------------------------------------------

pub const TM_WM_CREATE: u32 = 0x0001;
pub const TM_WM_DESTROY: u32 = 0x0002;
pub const TM_WM_SIZE: u32 = 0x0005;
pub const TM_WM_CLOSE: u32 = 0x0010;
pub const TM_WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const TM_WM_NOTIFY: u32 = 0x004E;
pub const TM_WM_INITDIALOG: u32 = 0x0110;
pub const TM_WM_COMMAND: u32 = 0x0111;
pub const TM_WM_TIMER: u32 = 0x0113;
pub const TM_WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const TM_WM_RBUTTONUP: u32 = 0x0205;
pub const TM_WM_USER: u32 = 0x0400;
pub const TM_WM_TRAYICON: u32 = TM_WM_USER + 11;

pub const TM_TCN_SELCHANGE: u32 = 0xFFFF_FDD9;
pub const TM_LVN_COLUMNCLICK: u32 = 0xFFFF_FF94;
pub const TM_NM_DBLCLK: u32 = 0xFFFF_FFFD;

pub const TM_TIMER_UPDATE: u32 = 1;

// ---------------------------------------------------------------------------
// Authentic NT 5.1 taskmgr.exe RT_DIALOG resource IDs
// ---------------------------------------------------------------------------

pub const IDD_MAINWND: u32 = 105;
pub const IDD_PERFPAGE: u32 = 108;
pub const IDD_NETPAGE: u32 = 109;
pub const IDD_PROCPAGE: u32 = 110;
pub const IDD_TASKPAGE: u32 = 112;
pub const IDD_CREATEDESKTOP: u32 = 116;
pub const IDD_SELECTPROCCOLS: u32 = 121;
pub const IDD_AFFINITY: u32 = 124;
pub const IDD_SELECTUSERCOLS: u32 = 129;
pub const IDD_USERSPAGE: u32 = 3000;

// ---------------------------------------------------------------------------
// Authentic NT 5.1 taskmgr.exe RT_MENU / RT_ACCELERATOR resource IDs
// ---------------------------------------------------------------------------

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
pub const IDR_ACCELERATORS: u32 = 120;

// ---------------------------------------------------------------------------
// Authentic NT 5.1 taskmgr.exe control IDs
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Authentic NT 5.1 taskmgr.exe menu / command IDs
// ---------------------------------------------------------------------------

pub const IDM_RUN: u32 = 40001;
pub const IDM_EXIT: u32 = 40002;
pub const IDM_ALWAYSONTOP: u32 = 40006;
pub const IDM_MINIMIZEONUSE: u32 = 40007;
pub const IDM_LARGEICONS: u32 = 40015;
pub const IDM_SMALLICONS: u32 = 40016;
pub const IDM_DETAILS: u32 = 40017;
pub const IDM_ALLCPUS: u32 = 40018;
pub const IDM_MULTIGRAPH: u32 = 40019;
pub const IDM_ABOUT: u32 = 40021;
pub const IDM_HIGH: u32 = 40022;
pub const IDM_NORMAL: u32 = 40023;
pub const IDM_LOW: u32 = 40024;
pub const IDM_PAUSED: u32 = 40025;
pub const IDM_PROC_TERMINATE: u32 = 40028;
pub const IDM_PROC_REALTIME: u32 = 40029;
pub const IDM_PROC_HIGH: u32 = 40030;
pub const IDM_PROC_NORMAL: u32 = 40031;
pub const IDM_PROC_LOW: u32 = 40032;
pub const IDM_PROC_ABOVENORMAL: u32 = 40033;
pub const IDM_PROC_BELOWNORMAL: u32 = 40034;
pub const IDM_PROC_DEBUG: u32 = 40035;
pub const IDM_PROC_AFFINITY: u32 = 40036;
pub const IDM_TASK_SWITCHTO: u32 = 40044;
pub const IDM_TASK_BRINGTOFRONT: u32 = 40045;
pub const IDM_TASK_ENDTASK: u32 = 40046;
pub const IDM_TASK_MINIMIZE: u32 = 40047;
pub const IDM_TASK_MAXIMIZE: u32 = 40048;
pub const IDM_HELP: u32 = 40049;
pub const IDM_TASK_CASCADE: u32 = 40050;
pub const IDM_TASK_TILEHORZ: u32 = 40051;
pub const IDM_TASK_TILEVERT: u32 = 40052;
pub const IDM_REFRESH: u32 = 40053;
pub const IDM_KERNELTIMES: u32 = 40056;
pub const IDM_HIDE: u32 = 40063;
pub const IDM_HIDEWHENMIN: u32 = 40065;
pub const IDM_SHOW16BIT: u32 = 40098;
pub const IDM_NEXTTAB: u32 = 40100;
pub const IDM_PREVTAB: u32 = 40101;
pub const IDM_PROC_TERMINATETREE: u32 = 40105;
pub const IDM_TASK_FINDPROCESS: u32 = 40106;
pub const IDM_RESTORETASKMAN: u32 = 40107;

// ---------------------------------------------------------------------------
// Priority classes, update speeds, and capacities
// ---------------------------------------------------------------------------

pub const TM_PRIORITY_IDLE: u32 = 0x0000_0040;
pub const TM_PRIORITY_BELOW_NORMAL: u32 = 0x0000_4000;
pub const TM_PRIORITY_NORMAL: u32 = 0x0000_0020;
pub const TM_PRIORITY_ABOVE_NORMAL: u32 = 0x0000_8000;
pub const TM_PRIORITY_HIGH: u32 = 0x0000_0080;
pub const TM_PRIORITY_REALTIME: u32 = 0x0000_0100;

pub const TM_UPDATE_HIGH_MS: u32 = 500;
pub const TM_UPDATE_NORMAL_MS: u32 = 1000;
pub const TM_UPDATE_LOW_MS: u32 = 4000;
pub const TM_UPDATE_PAUSED_MS: u32 = 0;

pub const TM_MAX_PROCS: usize = 128;
pub const TM_MAX_TASKS: usize = 64;
pub const TM_NAME_LEN: usize = 64;
pub const TM_TITLE_LEN: usize = 128;

pub const TM_PERF_HIST_SIZE: usize = 2000;
pub const TM_PERF_MAX_CPUS: usize = 32;
pub const TM_GRAPH_GRID_STEP_PX: u32 = 12;
pub const TM_GRAPH_SCROLL_STEP_PX: u32 = 2;
pub const TM_GRAPH_PX_PER_SAMPLE: u32 = 2;

pub const TM_ENDTASK_TIMEOUT_MS: u32 = 5000;

pub const TM_TRAY_ICON_SIZE: usize = 16;
pub const TM_TRAY_ICON_LEVELS: u32 = 12;
pub const TM_TRAY_PIXELS: usize = TM_TRAY_ICON_SIZE * TM_TRAY_ICON_SIZE;

// Classic NT 5.1 graph and tray RGBA32 colors (0xAARRGGBB)
pub const TM_COLOR_BLACK: u32 = 0xFF00_0000;
pub const TM_COLOR_DARK_GREEN: u32 = 0xFF00_4000;
pub const TM_COLOR_BRIGHT_GREEN: u32 = 0xFF00_FF00;
pub const TM_COLOR_BRIGHT_RED: u32 = 0xFFFF_0000;
pub const TM_COLOR_YELLOW: u32 = 0xFFFF_FF00;
pub const TM_COLOR_BORDER_GRAY: u32 = 0xFF80_8080;

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmTab {
    Applications = 0,
    Processes = 1,
    Performance = 2,
    Networking = 3,
    Users = 4,
}

pub const TM_TAB_COUNT: u32 = 5;

impl TmTab {
    pub fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Applications),
            1 => Some(Self::Processes),
            2 => Some(Self::Performance),
            3 => Some(Self::Networking),
            4 => Some(Self::Users),
            _ => None,
        }
    }
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmUpdateSpeed {
    High = 0,
    Normal = 1,
    Low = 2,
    Paused = 3,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmCpuGraphMode {
    AllOne = 0,
    OnePerCpu = 1,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmProcColumn {
    ImageName = 0,
    Pid = 1,
    UserName = 2,
    SessionId = 3,
    Cpu = 4,
    CpuTime = 5,
    MemUsage = 6,
    MemUsageDiff = 7,
    PageFaults = 8,
    PageFaultsDiff = 9,
    CommitCharge = 10,
    PagedPool = 11,
    NonPagedPool = 12,
    BasePriority = 13,
    HandleCount = 14,
    ThreadCount = 15,
    UserObjects = 16,
    GdiObjects = 17,
    ReadOperations = 18,
    WriteOperations = 19,
    OtherOperations = 20,
    ReadXfer = 21,
    WriteXfer = 22,
    OtherXfer = 23,
}

pub const COL_MAX: u32 = 24;

impl TmProcColumn {
    pub fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::ImageName),
            1 => Some(Self::Pid),
            2 => Some(Self::UserName),
            3 => Some(Self::SessionId),
            4 => Some(Self::Cpu),
            5 => Some(Self::CpuTime),
            6 => Some(Self::MemUsage),
            7 => Some(Self::MemUsageDiff),
            8 => Some(Self::PageFaults),
            9 => Some(Self::PageFaultsDiff),
            10 => Some(Self::CommitCharge),
            11 => Some(Self::PagedPool),
            12 => Some(Self::NonPagedPool),
            13 => Some(Self::BasePriority),
            14 => Some(Self::HandleCount),
            15 => Some(Self::ThreadCount),
            16 => Some(Self::UserObjects),
            17 => Some(Self::GdiObjects),
            18 => Some(Self::ReadOperations),
            19 => Some(Self::WriteOperations),
            20 => Some(Self::OtherOperations),
            21 => Some(Self::ReadXfer),
            22 => Some(Self::WriteXfer),
            23 => Some(Self::OtherXfer),
            _ => None,
        }
    }
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmProcTerminateResult {
    Ok = 0,
    NotFound = 1,
    AccessDenied = 2,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmTaskStatus {
    Running = 0,
    NotResponding = 1,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmTaskViewMode {
    LargeIcons = 0,
    SmallIcons = 1,
    Details = 2,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmEndTaskPhase {
    Idle = 0,
    WmClose = 1,
    WaitForce = 2,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmEndTaskResult {
    None = 0,
    NotFound = 1,
    SentWmClose = 2,
    NeedsForce = 3,
    Closed = 4,
    Forced = 5,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmWindowArrange {
    None = 0,
    Cascade = 1,
    TileHorz = 2,
    TileVert = 3,
    Minimize = 4,
    Maximize = 5,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TmTrayAction {
    NimNone = 0,
    NimAdd = 1,
    NimModify = 2,
    NimDelete = 3,
}

// ---------------------------------------------------------------------------
// Data structures
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TmProcInfo {
    pub pid: u32,
    pub parent_pid: u32,
    pub session_id: u32,
    pub image_name: String,
    pub user_name: String,
    pub cpu_percent: u8,
    pub cpu_time_100ns: u64,
    pub working_set_kb: u64,
    pub working_set_diff_kb: i64,
    pub page_faults: u64,
    pub page_faults_diff: i64,
    pub commit_charge_kb: u64,
    pub paged_pool_kb: u64,
    pub nonpaged_pool_kb: u64,
    pub base_priority: i32,
    pub priority_class: u32,
    pub affinity_mask: u32,
    pub handle_count: u32,
    pub thread_count: u32,
    pub user_objects: u32,
    pub gdi_objects: u32,
    pub io_read_ops: u64,
    pub io_write_ops: u64,
    pub io_other_ops: u64,
    pub io_read_bytes: u64,
    pub io_write_bytes: u64,
    pub io_other_bytes: u64,
    pub is_16bit: bool,
    pub is_critical: bool,
    pub pass_count: u32,
}

impl Default for TmProcInfo {
    fn default() -> Self {
        Self {
            pid: 0,
            parent_pid: 0,
            session_id: 0,
            image_name: String::new(),
            user_name: String::new(),
            cpu_percent: 0,
            cpu_time_100ns: 0,
            working_set_kb: 0,
            working_set_diff_kb: 0,
            page_faults: 0,
            page_faults_diff: 0,
            commit_charge_kb: 0,
            paged_pool_kb: 0,
            nonpaged_pool_kb: 0,
            base_priority: 8,
            priority_class: TM_PRIORITY_NORMAL,
            affinity_mask: 1,
            handle_count: 0,
            thread_count: 0,
            user_objects: 0,
            gdi_objects: 0,
            io_read_ops: 0,
            io_write_ops: 0,
            io_other_ops: 0,
            io_read_bytes: 0,
            io_write_bytes: 0,
            io_other_bytes: 0,
            is_16bit: false,
            is_critical: false,
            pass_count: 0,
        }
    }
}

impl TmProcInfo {
    pub fn with_names(pid: u32, image_name: &str, user_name: &str) -> Self {
        Self {
            pid,
            image_name: truncate_c_str(image_name, TM_NAME_LEN),
            user_name: truncate_c_str(user_name, TM_NAME_LEN),
            ..Self::default()
        }
    }
}

#[derive(Clone, Debug)]
pub struct CProcPage {
    pub procs: Vec<TmProcInfo>,
    pub sort_column: TmProcColumn,
    pub sort_direction: i32,
    pub selected_pid: u32,
    pub current_session_id: u32,
    pub system_affinity_mask: u32,
    pub show_all_users: bool,
    pub show_16bit: bool,
    pub column_mask: u32,
    pub pass_count: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TmCpuTickSample {
    pub idle_100ns: u64,
    pub kernel_100ns: u64,
    pub user_100ns: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TmMemCounters {
    pub physical_total_kb: u64,
    pub physical_avail_kb: u64,
    pub file_cache_kb: u64,
    pub commit_total_kb: u64,
    pub commit_limit_kb: u64,
    pub commit_peak_kb: u64,
    pub kernel_total_kb: u64,
    pub kernel_paged_kb: u64,
    pub kernel_nonpaged_kb: u64,
    pub handle_count: u32,
    pub thread_count: u32,
    pub process_count: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TmGraphPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TmMeterBars {
    pub total_bars: u32,
    pub lit_total: u32,
    pub lit_kernel: u32,
}

#[derive(Clone, Debug)]
pub struct CPerfPage {
    pub cpu_count: u32,
    pub cpu_graph_mode: TmCpuGraphMode,
    pub show_kernel_times: bool,
    pub hist_head: usize,
    pub hist_count: usize,
    pub grid_scroll_px: u32,
    pub has_prev_ticks: bool,
    pub prev_ticks: [TmCpuTickSample; TM_PERF_MAX_CPUS],
    pub cpu_history: Vec<[u8; TM_PERF_HIST_SIZE]>,
    pub kernel_history: Vec<[u8; TM_PERF_HIST_SIZE]>,
    pub total_cpu_history: Vec<u8>,
    pub total_kernel_history: Vec<u8>,
    pub commit_history_kb: Vec<u64>,
    pub current_cpu_pct: u8,
    pub current_kernel_pct: u8,
    pub current_commit_pct: u8,
    pub mem: TmMemCounters,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TmTaskInfo {
    pub hwnd: u32,
    pub pid: u32,
    pub title: String,
    pub status: TmTaskStatus,
    pub is_minimized: bool,
    pub is_maximized: bool,
    pub z_order: u32,
    pub selected: bool,
    pub pass_count: u32,
}

impl Default for TmTaskInfo {
    fn default() -> Self {
        Self {
            hwnd: 0,
            pid: 0,
            title: String::new(),
            status: TmTaskStatus::Running,
            is_minimized: false,
            is_maximized: false,
            z_order: 0,
            selected: false,
            pass_count: 0,
        }
    }
}

impl TmTaskInfo {
    pub fn new(hwnd: u32, pid: u32, title: &str) -> Self {
        Self {
            hwnd,
            pid,
            title: truncate_c_str(title, TM_TITLE_LEN),
            ..Self::default()
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TmEndTaskState {
    pub phase: TmEndTaskPhase,
    pub target_hwnd: u32,
    pub target_pid: u32,
    pub elapsed_ms: u32,
}

impl Default for TmEndTaskPhase {
    fn default() -> Self {
        Self::Idle
    }
}

#[derive(Clone, Debug)]
pub struct CTaskPage {
    pub tasks: Vec<TmTaskInfo>,
    pub view_mode: TmTaskViewMode,
    pub active_hwnd: u32,
    pub last_arrange: TmWindowArrange,
    pub end_task: TmEndTaskState,
    pub pass_count: u32,
}

#[derive(Clone, Debug)]
pub struct CSysTray {
    pub icon_installed: bool,
    pub last_cpu_pct: u8,
    pub last_kernel_pct: u8,
    pub show_kernel_times: bool,
    pub icon_index: u8,
    pub last_action: TmTrayAction,
    pub update_count: u32,
    pub tooltip: String,
    pub icon_pixels: [u32; TM_TRAY_PIXELS],
}

#[derive(Clone, Debug)]
pub struct TaskMgrApp {
    pub active_tab: TmTab,
    pub update_speed: TmUpdateSpeed,
    pub always_on_top: bool,
    pub minimize_on_use: bool,
    pub hide_when_minimized: bool,
    pub tiny_footprint: bool,
    pub is_minimized: bool,
    pub is_hidden: bool,
    pub is_running: bool,
    pub tray_menu_requested: bool,
    pub timer_interval_ms: u32,
    pub refresh_count: u32,
    pub proc_page: CProcPage,
    pub perf_page: CPerfPage,
    pub task_page: CTaskPage,
    pub sys_tray: CSysTray,
}

// ---------------------------------------------------------------------------
// Internal helpers (1:1 with taskmgr_xp_c.c)
// ---------------------------------------------------------------------------

fn truncate_c_str(src: &str, cap: usize) -> String {
    if cap <= 1 {
        return String::new();
    }
    let max_bytes = cap - 1;
    let bytes = src.as_bytes();
    if bytes.len() <= max_bytes {
        src.to_string()
    } else {
        let mut end = max_bytes;
        while end > 0 && !src.is_char_boundary(end) {
            end -= 1;
        }
        src[..end].to_string()
    }
}

fn tm_ascii_lower(c: u8) -> u8 {
    if c.is_ascii_uppercase() {
        c + (b'a' - b'A')
    } else {
        c
    }
}

pub fn tm_stricmp_ascii(a: &str, b: &str) -> i32 {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let len = ab.len().min(bb.len());
    for i in 0..len {
        let ca = tm_ascii_lower(ab[i]);
        let cb = tm_ascii_lower(bb[i]);
        if ca != cb {
            return if ca < cb { -1 } else { 1 };
        }
    }
    if ab.len() < bb.len() {
        -1
    } else if ab.len() > bb.len() {
        1
    } else {
        0
    }
}

fn tm_cmp_u32(a: u32, b: u32) -> i32 {
    if a < b {
        -1
    } else if a > b {
        1
    } else {
        0
    }
}

fn tm_cmp_i32(a: i32, b: i32) -> i32 {
    if a < b {
        -1
    } else if a > b {
        1
    } else {
        0
    }
}

fn tm_cmp_u64(a: u64, b: u64) -> i32 {
    if a < b {
        -1
    } else if a > b {
        1
    } else {
        0
    }
}

fn tm_cmp_i64(a: i64, b: i64) -> i32 {
    if a < b {
        -1
    } else if a > b {
        1
    } else {
        0
    }
}

// ---------------------------------------------------------------------------
// CProcPage implementation
// ---------------------------------------------------------------------------

pub fn tm_proc_default_sort_direction(col: TmProcColumn) -> i32 {
    match col {
        TmProcColumn::ImageName
        | TmProcColumn::Pid
        | TmProcColumn::UserName
        | TmProcColumn::SessionId => 1,
        _ => -1,
    }
}

pub fn tm_proc_compare(
    a: &TmProcInfo,
    b: &TmProcInfo,
    col: TmProcColumn,
    sort_direction: i32,
) -> i32 {
    let cmp = match col {
        TmProcColumn::ImageName => tm_stricmp_ascii(&a.image_name, &b.image_name),
        TmProcColumn::Pid => tm_cmp_u32(a.pid, b.pid),
        TmProcColumn::UserName => tm_stricmp_ascii(&a.user_name, &b.user_name),
        TmProcColumn::SessionId => tm_cmp_u32(a.session_id, b.session_id),
        TmProcColumn::Cpu => tm_cmp_u32(a.cpu_percent as u32, b.cpu_percent as u32),
        TmProcColumn::CpuTime => tm_cmp_u64(a.cpu_time_100ns, b.cpu_time_100ns),
        TmProcColumn::MemUsage => tm_cmp_u64(a.working_set_kb, b.working_set_kb),
        TmProcColumn::MemUsageDiff => tm_cmp_i64(a.working_set_diff_kb, b.working_set_diff_kb),
        TmProcColumn::PageFaults => tm_cmp_u64(a.page_faults, b.page_faults),
        TmProcColumn::PageFaultsDiff => tm_cmp_i64(a.page_faults_diff, b.page_faults_diff),
        TmProcColumn::CommitCharge => tm_cmp_u64(a.commit_charge_kb, b.commit_charge_kb),
        TmProcColumn::PagedPool => tm_cmp_u64(a.paged_pool_kb, b.paged_pool_kb),
        TmProcColumn::NonPagedPool => tm_cmp_u64(a.nonpaged_pool_kb, b.nonpaged_pool_kb),
        TmProcColumn::BasePriority => tm_cmp_i32(a.base_priority, b.base_priority),
        TmProcColumn::HandleCount => tm_cmp_u32(a.handle_count, b.handle_count),
        TmProcColumn::ThreadCount => tm_cmp_u32(a.thread_count, b.thread_count),
        TmProcColumn::UserObjects => tm_cmp_u32(a.user_objects, b.user_objects),
        TmProcColumn::GdiObjects => tm_cmp_u32(a.gdi_objects, b.gdi_objects),
        TmProcColumn::ReadOperations => tm_cmp_u64(a.io_read_ops, b.io_read_ops),
        TmProcColumn::WriteOperations => tm_cmp_u64(a.io_write_ops, b.io_write_ops),
        TmProcColumn::OtherOperations => tm_cmp_u64(a.io_other_ops, b.io_other_ops),
        TmProcColumn::ReadXfer => tm_cmp_u64(a.io_read_bytes, b.io_read_bytes),
        TmProcColumn::WriteXfer => tm_cmp_u64(a.io_write_bytes, b.io_write_bytes),
        TmProcColumn::OtherXfer => tm_cmp_u64(a.io_other_bytes, b.io_other_bytes),
    };

    if cmp != 0 {
        return if sort_direction < 0 { -cmp } else { cmp };
    }

    // Deterministic NT 5.1 tie-breaker: image_name asc, then pid asc
    let name_cmp = tm_stricmp_ascii(&a.image_name, &b.image_name);
    if name_cmp != 0 {
        return name_cmp;
    }
    tm_cmp_u32(a.pid, b.pid)
}

impl CProcPage {
    pub fn new(current_session_id: u32, cpu_count: u32) -> Self {
        let cpus = if cpu_count == 0 { 1 } else { cpu_count };
        let system_affinity_mask = if cpus >= 32 {
            0xFFFF_FFFF
        } else {
            (1u32 << cpus) - 1
        };
        let column_mask = (1u32 << (TmProcColumn::ImageName as u32))
            | (1u32 << (TmProcColumn::UserName as u32))
            | (1u32 << (TmProcColumn::Cpu as u32))
            | (1u32 << (TmProcColumn::MemUsage as u32));
        Self {
            procs: Vec::new(),
            sort_column: TmProcColumn::ImageName,
            sort_direction: 1,
            selected_pid: 0xFFFF_FFFF,
            current_session_id,
            system_affinity_mask,
            show_all_users: true,
            show_16bit: true,
            column_mask,
            pass_count: 0,
        }
    }

    pub fn upsert(&mut self, info: &TmProcInfo) -> bool {
        for existing in &mut self.procs {
            if existing.pid == info.pid {
                let prev_ws = existing.working_set_kb;
                let prev_pf = existing.page_faults;
                *existing = info.clone();
                existing.working_set_diff_kb =
                    (info.working_set_kb as i64).wrapping_sub(prev_ws as i64);
                existing.page_faults_diff =
                    (info.page_faults as i64).wrapping_sub(prev_pf as i64);
                existing.pass_count = self.pass_count;
                return true;
            }
        }
        if self.procs.len() >= TM_MAX_PROCS {
            return false;
        }
        let mut entry = info.clone();
        entry.pass_count = self.pass_count;
        self.procs.push(entry);
        true
    }

    pub fn sort(&mut self) {
        let col = self.sort_column;
        let dir = self.sort_direction;
        let n = self.procs.len();
        for i in 1..n {
            let key = self.procs[i].clone();
            let mut j = i;
            while j > 0 && tm_proc_compare(&self.procs[j - 1], &key, col, dir) > 0 {
                self.procs[j] = self.procs[j - 1].clone();
                j -= 1;
            }
            self.procs[j] = key;
        }
    }

    pub fn click_column(&mut self, col: TmProcColumn) {
        if self.sort_column == col {
            self.sort_direction = -self.sort_direction;
        } else {
            self.sort_column = col;
            self.sort_direction = tm_proc_default_sort_direction(col);
        }
        self.sort();
    }

    pub fn is_visible(&self, info: &TmProcInfo) -> bool {
        if !self.show_all_users && info.session_id != self.current_session_id {
            return false;
        }
        if !self.show_16bit && info.is_16bit {
            return false;
        }
        true
    }

    pub fn visible_indices(&self) -> Vec<usize> {
        let mut out = Vec::new();
        for (idx, p) in self.procs.iter().enumerate() {
            if self.is_visible(p) {
                out.push(idx);
            }
        }
        out
    }

    pub fn terminate(&mut self, pid: u32) -> TmProcTerminateResult {
        if let Some(pos) = self.procs.iter().position(|p| p.pid == pid) {
            if pid == 0 || pid == 4 || self.procs[pos].is_critical {
                return TmProcTerminateResult::AccessDenied;
            }
            self.procs.remove(pos);
            if self.selected_pid == pid {
                self.selected_pid = 0xFFFF_FFFF;
            }
            TmProcTerminateResult::Ok
        } else {
            TmProcTerminateResult::NotFound
        }
    }

    pub fn terminate_tree(&mut self, root_pid: u32) -> u32 {
        match self.procs.iter().find(|p| p.pid == root_pid) {
            Some(p) if root_pid != 0 && root_pid != 4 && !p.is_critical => {}
            _ => return 0,
        }

        let mut queue = Vec::with_capacity(TM_MAX_PROCS);
        queue.push(root_pid);
        let mut q_head = 0;
        while q_head < queue.len() {
            let cur = queue[q_head];
            q_head += 1;
            for p in &self.procs {
                if p.parent_pid == cur && p.pid != cur && !queue.contains(&p.pid) && queue.len() < TM_MAX_PROCS {
                    queue.push(p.pid);
                }
            }
        }

        let mut killed = 0u32;
        for pid in queue {
            if self.terminate(pid) == TmProcTerminateResult::Ok {
                killed += 1;
            }
        }
        killed
    }

    pub fn set_priority(&mut self, pid: u32, priority_class: u32) -> bool {
        let base_prio = match priority_class {
            TM_PRIORITY_IDLE => 4,
            TM_PRIORITY_BELOW_NORMAL => 6,
            TM_PRIORITY_NORMAL => 8,
            TM_PRIORITY_ABOVE_NORMAL => 10,
            TM_PRIORITY_HIGH => 13,
            TM_PRIORITY_REALTIME => 24,
            _ => return false,
        };
        if pid == 0 || pid == 4 {
            return false;
        }
        for p in &mut self.procs {
            if p.pid == pid {
                p.priority_class = priority_class;
                p.base_priority = base_prio;
                return true;
            }
        }
        false
    }

    pub fn set_affinity(&mut self, pid: u32, affinity_mask: u32) -> bool {
        let masked = affinity_mask & self.system_affinity_mask;
        if masked == 0 || pid == 0 || pid == 4 {
            return false;
        }
        for p in &mut self.procs {
            if p.pid == pid {
                p.affinity_mask = masked;
                return true;
            }
        }
        false
    }
}

// ---------------------------------------------------------------------------
// CPerfPage ring-buffer & graph math implementation
// ---------------------------------------------------------------------------

impl CPerfPage {
    pub fn new(cpu_count: u32) -> Self {
        let cpus = cpu_count.clamp(1, TM_PERF_MAX_CPUS as u32);
        let cpu_graph_mode = if cpus > 1 {
            TmCpuGraphMode::OnePerCpu
        } else {
            TmCpuGraphMode::AllOne
        };
        Self {
            cpu_count: cpus,
            cpu_graph_mode,
            show_kernel_times: false,
            hist_head: 0,
            hist_count: 0,
            grid_scroll_px: 0,
            has_prev_ticks: false,
            prev_ticks: [TmCpuTickSample::default(); TM_PERF_MAX_CPUS],
            cpu_history: vec![[0u8; TM_PERF_HIST_SIZE]; cpus as usize],
            kernel_history: vec![[0u8; TM_PERF_HIST_SIZE]; cpus as usize],
            total_cpu_history: vec![0u8; TM_PERF_HIST_SIZE],
            total_kernel_history: vec![0u8; TM_PERF_HIST_SIZE],
            commit_history_kb: vec![0u64; TM_PERF_HIST_SIZE],
            current_cpu_pct: 0,
            current_kernel_pct: 0,
            current_commit_pct: 0,
            mem: TmMemCounters::default(),
        }
    }

    fn ring_index(&self, age: usize) -> usize {
        (self.hist_head + TM_PERF_HIST_SIZE - (age % TM_PERF_HIST_SIZE)) % TM_PERF_HIST_SIZE
    }

    pub fn push_sample(&mut self, ticks: &[TmCpuTickSample], mem: Option<&TmMemCounters>) {
        let n_cpus = (self.cpu_count as usize).min(ticks.len());
        if n_cpus == 0 {
            return;
        }

        if self.hist_count > 0 {
            self.hist_head = (self.hist_head + 1) % TM_PERF_HIST_SIZE;
        }
        if self.hist_count < TM_PERF_HIST_SIZE {
            self.hist_count += 1;
        }

        let slot = self.hist_head;
        let mut sum_cpu: u32 = 0;
        let mut sum_kernel: u32 = 0;

        for (c, tick) in ticks.iter().enumerate().take(n_cpus) {
            let mut cpu_pct: u8 = 0;
            let mut kern_pct: u8 = 0;
            if self.has_prev_ticks {
                let d_idle = tick.idle_100ns.wrapping_sub(self.prev_ticks[c].idle_100ns);
                let d_kern = tick.kernel_100ns.wrapping_sub(self.prev_ticks[c].kernel_100ns);
                let d_user = tick.user_100ns.wrapping_sub(self.prev_ticks[c].user_100ns);
                let d_total = d_kern.wrapping_add(d_user);

                if d_total > 0 {
                    let busy = d_total.saturating_sub(d_idle);
                    let kern_busy = d_kern.saturating_sub(d_idle);
                    let pct = ((busy * 100 + (d_total / 2)) / d_total).min(100);
                    let kpct = ((kern_busy * 100 + (d_total / 2)) / d_total).min(pct);
                    cpu_pct = pct as u8;
                    kern_pct = kpct as u8;
                }
            }
            self.prev_ticks[c] = *tick;
            self.cpu_history[c][slot] = cpu_pct;
            self.kernel_history[c][slot] = kern_pct;
            sum_cpu += cpu_pct as u32;
            sum_kernel += kern_pct as u32;
        }

        self.has_prev_ticks = true;
        self.current_cpu_pct = (sum_cpu / (n_cpus as u32)) as u8;
        self.current_kernel_pct = ((sum_kernel / (n_cpus as u32)) as u8).min(self.current_cpu_pct);
        self.total_cpu_history[slot] = self.current_cpu_pct;
        self.total_kernel_history[slot] = self.current_kernel_pct;

        if let Some(m) = mem {
            let prev_peak = self.mem.commit_peak_kb;
            self.mem = *m;
            if prev_peak > self.mem.commit_peak_kb {
                self.mem.commit_peak_kb = prev_peak;
            }
            if self.mem.commit_total_kb > self.mem.commit_peak_kb {
                self.mem.commit_peak_kb = self.mem.commit_total_kb;
            }
        }

        self.commit_history_kb[slot] = self.mem.commit_total_kb;
        if self.mem.commit_limit_kb > 0 {
            let cpct = ((self.mem.commit_total_kb * 100 + (self.mem.commit_limit_kb / 2))
                / self.mem.commit_limit_kb)
                .min(100);
            self.current_commit_pct = cpct as u8;
        } else {
            self.current_commit_pct = 0;
        }

        self.grid_scroll_px =
            (self.grid_scroll_px + TM_GRAPH_SCROLL_STEP_PX) % TM_GRAPH_GRID_STEP_PX;
    }

    pub fn get_total_cpu_sample(&self, age: usize) -> u8 {
        if age >= self.hist_count {
            return 0;
        }
        self.total_cpu_history[self.ring_index(age)]
    }

    pub fn get_total_kernel_sample(&self, age: usize) -> u8 {
        if age >= self.hist_count {
            return 0;
        }
        self.total_kernel_history[self.ring_index(age)]
    }

    pub fn get_cpu_sample(&self, cpu_idx: usize, age: usize) -> u8 {
        if cpu_idx >= self.cpu_count as usize || age >= self.hist_count {
            return 0;
        }
        self.cpu_history[cpu_idx][self.ring_index(age)]
    }

    pub fn get_kernel_sample(&self, cpu_idx: usize, age: usize) -> u8 {
        if cpu_idx >= self.cpu_count as usize || age >= self.hist_count {
            return 0;
        }
        self.kernel_history[cpu_idx][self.ring_index(age)]
    }

    pub fn get_commit_sample_kb(&self, age: usize) -> u64 {
        if age >= self.hist_count {
            return 0;
        }
        self.commit_history_kb[self.ring_index(age)]
    }

    pub fn build_cpu_polyline(
        &self,
        cpu_idx: i32,
        kernel_line: bool,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> Vec<TmGraphPoint> {
        if right <= left || bottom <= top || self.hist_count == 0 {
            return Vec::new();
        }
        let width = (right - left) as u32;
        let max_visible = ((width / TM_GRAPH_PX_PER_SAMPLE) + 1) as usize;
        let count = self.hist_count.min(max_visible);
        let mut out = Vec::with_capacity(count);

        for age in 0..count {
            let mut x = right - 1 - ((age as u32) * TM_GRAPH_PX_PER_SAMPLE) as i32;
            if x < left {
                x = left;
            }
            let pct = if cpu_idx < 0 {
                if kernel_line {
                    self.get_total_kernel_sample(age)
                } else {
                    self.get_total_cpu_sample(age)
                }
            } else if kernel_line {
                self.get_kernel_sample(cpu_idx as usize, age)
            } else {
                self.get_cpu_sample(cpu_idx as usize, age)
            };
            out.push(TmGraphPoint {
                x,
                y: tm_perf_pct_to_graph_y(pct, top, bottom),
            });
        }
        out
    }
}

pub fn tm_perf_pct_to_graph_y(pct: u8, top: i32, bottom: i32) -> i32 {
    if bottom <= top + 1 {
        return top;
    }
    let clamped = (pct as u32).min(100);
    let span = (bottom - top - 1) as u32;
    let offset = (clamped * span) / 100;
    bottom - 1 - (offset as i32)
}

pub fn tm_perf_commit_to_graph_y(commit_kb: u64, limit_kb: u64, top: i32, bottom: i32) -> i32 {
    if bottom <= top + 1 {
        return top;
    }
    if limit_kb == 0 {
        return bottom - 1;
    }
    let clamped = commit_kb.min(limit_kb);
    let span = (bottom - top - 1) as u64;
    let offset = (clamped * span) / limit_kb;
    bottom - 1 - (offset as i32)
}

pub fn tm_perf_calc_meter_bars(
    total_pct: u8,
    kernel_pct: u8,
    show_kernel_times: bool,
    bar_area_height_px: u32,
) -> TmMeterBars {
    let total_bars = bar_area_height_px / 3;
    if total_bars == 0 {
        return TmMeterBars::default();
    }
    let tp = (total_pct as u32).min(100);
    let kp = (kernel_pct as u32).min(tp);
    let lit_total = ((tp * total_bars + 50) / 100).min(total_bars);
    let lit_kernel = if show_kernel_times {
        ((kp * total_bars + 50) / 100).min(lit_total)
    } else {
        0
    };
    TmMeterBars {
        total_bars,
        lit_total,
        lit_kernel,
    }
}

// ---------------------------------------------------------------------------
// CTaskPage implementation
// ---------------------------------------------------------------------------

impl CTaskPage {
    pub fn new() -> Self {
        Self {
            tasks: Vec::new(),
            view_mode: TmTaskViewMode::Details,
            active_hwnd: 0,
            last_arrange: TmWindowArrange::None,
            end_task: TmEndTaskState::default(),
            pass_count: 0,
        }
    }

    pub fn upsert(&mut self, info: &TmTaskInfo) -> bool {
        for existing in &mut self.tasks {
            if existing.hwnd == info.hwnd {
                let was_selected = existing.selected;
                *existing = info.clone();
                existing.selected = was_selected || info.selected;
                existing.pass_count = self.pass_count;
                return true;
            }
        }
        if self.tasks.len() >= TM_MAX_TASKS {
            return false;
        }
        let mut entry = info.clone();
        entry.pass_count = self.pass_count;
        self.tasks.push(entry);
        true
    }

    pub fn remove(&mut self, hwnd: u32) -> bool {
        if let Some(pos) = self.tasks.iter().position(|t| t.hwnd == hwnd) {
            self.tasks.remove(pos);
            if self.active_hwnd == hwnd {
                self.active_hwnd = 0;
            }
            if self.end_task.target_hwnd == hwnd {
                self.end_task = TmEndTaskState::default();
            }
            true
        } else {
            false
        }
    }

    pub fn select(&mut self, hwnd: u32, multi: bool) {
        for t in &mut self.tasks {
            if t.hwnd == hwnd {
                t.selected = true;
            } else if !multi {
                t.selected = false;
            }
        }
    }

    pub fn switch_to(&mut self, hwnd: u32) -> bool {
        let max_z = self.tasks.iter().map(|t| t.z_order).max().unwrap_or(0);
        if let Some(task) = self.tasks.iter_mut().find(|t| t.hwnd == hwnd) {
            task.is_minimized = false;
            task.z_order = max_z + 1;
            self.active_hwnd = hwnd;
            true
        } else {
            false
        }
    }

    pub fn begin_end_task(&mut self, hwnd: u32) -> TmEndTaskResult {
        if let Some(task) = self.tasks.iter().find(|t| t.hwnd == hwnd) {
            self.end_task.target_hwnd = hwnd;
            self.end_task.target_pid = task.pid;
            self.end_task.elapsed_ms = 0;
            if task.status == TmTaskStatus::NotResponding {
                self.end_task.phase = TmEndTaskPhase::WaitForce;
                return TmEndTaskResult::NeedsForce;
            }
            self.end_task.phase = TmEndTaskPhase::WmClose;
            TmEndTaskResult::SentWmClose
        } else {
            TmEndTaskResult::NotFound
        }
    }

    pub fn poll_end_task(
        &mut self,
        delta_ms: u32,
        window_closed: bool,
        user_confirmed_force: bool,
    ) -> TmEndTaskResult {
        if self.end_task.phase == TmEndTaskPhase::Idle {
            return TmEndTaskResult::None;
        }
        if window_closed {
            let hwnd = self.end_task.target_hwnd;
            self.remove(hwnd);
            return TmEndTaskResult::Closed;
        }
        if self.end_task.phase == TmEndTaskPhase::WmClose {
            self.end_task.elapsed_ms = self.end_task.elapsed_ms.saturating_add(delta_ms);
            if self.end_task.elapsed_ms >= TM_ENDTASK_TIMEOUT_MS {
                self.end_task.phase = TmEndTaskPhase::WaitForce;
                return TmEndTaskResult::NeedsForce;
            }
            return TmEndTaskResult::SentWmClose;
        }
        if self.end_task.phase == TmEndTaskPhase::WaitForce && user_confirmed_force {
            let hwnd = self.end_task.target_hwnd;
            self.remove(hwnd);
            return TmEndTaskResult::Forced;
        }
        TmEndTaskResult::NeedsForce
    }
}

impl Default for CTaskPage {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// CSysTray CPU meter implementation
// ---------------------------------------------------------------------------

pub fn tm_systray_calc_icon_index(cpu_pct: u8) -> u8 {
    if cpu_pct == 0 {
        return 0;
    }
    let clamped = (cpu_pct as u32).min(100);
    let idx = ((clamped * (TM_TRAY_ICON_LEVELS - 1) + 99) / 100).min(TM_TRAY_ICON_LEVELS - 1);
    idx as u8
}

impl CSysTray {
    pub fn new() -> Self {
        let mut tray = Self {
            icon_installed: true,
            last_cpu_pct: 0,
            last_kernel_pct: 0,
            show_kernel_times: false,
            icon_index: 0,
            last_action: TmTrayAction::NimAdd,
            update_count: 0,
            tooltip: "CPU Usage: 0%".to_string(),
            icon_pixels: [TM_COLOR_BLACK; TM_TRAY_PIXELS],
        };
        tray.render_icon();
        tray
    }

    pub fn render_icon(&mut self) {
        self.icon_pixels.fill(TM_COLOR_BLACK);

        let lit_total = if self.last_cpu_pct > 0 {
            let clamped = (self.last_cpu_pct as u32).min(100);
            ((clamped * 12 + 99) / 100).min(12)
        } else {
            0
        };

        let lit_kernel = if self.show_kernel_times && self.last_kernel_pct > 0 {
            let clamped_k = (self.last_kernel_pct as u32).min(self.last_cpu_pct as u32);
            ((clamped_k * 12 + 99) / 100).min(lit_total)
        } else {
            0
        };

        for row in 0..12u32 {
            let y = (13 - row) as usize;
            let color = if row < lit_kernel {
                TM_COLOR_BRIGHT_RED
            } else if row < lit_total {
                TM_COLOR_BRIGHT_GREEN
            } else {
                TM_COLOR_DARK_GREEN
            };
            for x in 2..=13usize {
                if x == 7 || x == 8 {
                    self.icon_pixels[y * TM_TRAY_ICON_SIZE + x] = TM_COLOR_BLACK;
                } else {
                    self.icon_pixels[y * TM_TRAY_ICON_SIZE + x] = color;
                }
            }
        }
    }

    pub fn update(&mut self, cpu_pct: u8, kernel_pct: u8, show_kernel_times: bool) {
        let cpu = cpu_pct.min(100);
        let kern = kernel_pct.min(cpu);
        self.last_cpu_pct = cpu;
        self.last_kernel_pct = kern;
        self.show_kernel_times = show_kernel_times;
        self.icon_index = tm_systray_calc_icon_index(cpu);
        self.last_action = if self.icon_installed {
            TmTrayAction::NimModify
        } else {
            TmTrayAction::NimAdd
        };
        self.icon_installed = true;
        self.update_count = self.update_count.wrapping_add(1);
        self.tooltip = format!("CPU Usage: {}%", cpu);
        self.render_icon();
    }

    pub fn remove(&mut self) {
        self.icon_installed = false;
        self.last_action = TmTrayAction::NimDelete;
    }
}

impl Default for CSysTray {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Top-level TaskMgrApp state machine & WndProc dispatch
// ---------------------------------------------------------------------------

pub fn tm_update_speed_to_ms(speed: TmUpdateSpeed) -> u32 {
    match speed {
        TmUpdateSpeed::High => TM_UPDATE_HIGH_MS,
        TmUpdateSpeed::Normal => TM_UPDATE_NORMAL_MS,
        TmUpdateSpeed::Low => TM_UPDATE_LOW_MS,
        TmUpdateSpeed::Paused => TM_UPDATE_PAUSED_MS,
    }
}

impl TaskMgrApp {
    pub fn new(cpu_count: u32, current_session_id: u32) -> Self {
        Self {
            active_tab: TmTab::Applications,
            update_speed: TmUpdateSpeed::Normal,
            always_on_top: false,
            minimize_on_use: true,
            hide_when_minimized: false,
            tiny_footprint: false,
            is_minimized: false,
            is_hidden: false,
            is_running: true,
            tray_menu_requested: false,
            timer_interval_ms: tm_update_speed_to_ms(TmUpdateSpeed::Normal),
            refresh_count: 0,
            proc_page: CProcPage::new(current_session_id, cpu_count),
            perf_page: CPerfPage::new(cpu_count),
            task_page: CTaskPage::new(),
            sys_tray: CSysTray::new(),
        }
    }

    pub fn format_status_bar(&self) -> (String, String, String) {
        (
            format!("Processes: {}", self.proc_page.procs.len()),
            format!("CPU Usage: {}%", self.perf_page.current_cpu_pct),
            format!(
                "Commit Charge: {}K / {}K",
                self.perf_page.mem.commit_total_kb, self.perf_page.mem.commit_limit_kb
            ),
        )
    }

    pub fn wndproc(&mut self, msg: u32, wparam: u32, lparam: u32) -> i32 {
        match msg {
            TM_WM_CLOSE => {
                self.is_running = false;
                self.sys_tray.remove();
                0
            }
            TM_WM_SIZE => {
                if wparam == 1 {
                    self.is_minimized = true;
                    if self.hide_when_minimized {
                        self.is_hidden = true;
                    }
                } else {
                    self.is_minimized = false;
                    self.is_hidden = false;
                }
                0
            }
            TM_WM_TIMER => {
                if wparam == TM_TIMER_UPDATE && self.update_speed != TmUpdateSpeed::Paused {
                    self.refresh_count = self.refresh_count.wrapping_add(1);
                    self.sys_tray.update(
                        self.perf_page.current_cpu_pct,
                        self.perf_page.current_kernel_pct,
                        self.perf_page.show_kernel_times,
                    );
                }
                0
            }
            TM_WM_TRAYICON => {
                if lparam == TM_WM_LBUTTONDBLCLK {
                    self.is_minimized = false;
                    self.is_hidden = false;
                } else if lparam == TM_WM_RBUTTONUP {
                    self.tray_menu_requested = true;
                }
                0
            }
            TM_WM_NOTIFY => {
                if wparam == IDC_TABS {
                    if let Some(tab) = TmTab::from_u32(lparam) {
                        self.active_tab = tab;
                    }
                    return 0;
                }
                if wparam == IDC_PROCLIST {
                    if let Some(col) = TmProcColumn::from_u32(lparam) {
                        self.proc_page.click_column(col);
                    }
                    return 0;
                }
                if (wparam == IDC_CPUHIST_0 || wparam == IDC_MEMHIST) && lparam == TM_NM_DBLCLK {
                    self.tiny_footprint = !self.tiny_footprint;
                    return 0;
                }
                0
            }
            TM_WM_COMMAND => {
                let cmd = wparam & 0xFFFF;
                match cmd {
                    IDM_EXIT => {
                        self.is_running = false;
                        self.sys_tray.remove();
                    }
                    IDM_ALWAYSONTOP => self.always_on_top = !self.always_on_top,
                    IDM_MINIMIZEONUSE => self.minimize_on_use = !self.minimize_on_use,
                    IDM_HIDEWHENMIN => self.hide_when_minimized = !self.hide_when_minimized,
                    IDM_SHOW16BIT => self.proc_page.show_16bit = !self.proc_page.show_16bit,
                    IDC_SHOWALL => self.proc_page.show_all_users = !self.proc_page.show_all_users,
                    IDM_HIGH => {
                        self.update_speed = TmUpdateSpeed::High;
                        self.timer_interval_ms = tm_update_speed_to_ms(TmUpdateSpeed::High);
                    }
                    IDM_NORMAL => {
                        self.update_speed = TmUpdateSpeed::Normal;
                        self.timer_interval_ms = tm_update_speed_to_ms(TmUpdateSpeed::Normal);
                    }
                    IDM_LOW => {
                        self.update_speed = TmUpdateSpeed::Low;
                        self.timer_interval_ms = tm_update_speed_to_ms(TmUpdateSpeed::Low);
                    }
                    IDM_PAUSED => {
                        self.update_speed = TmUpdateSpeed::Paused;
                        self.timer_interval_ms = tm_update_speed_to_ms(TmUpdateSpeed::Paused);
                    }
                    IDM_REFRESH => {
                        self.refresh_count = self.refresh_count.wrapping_add(1);
                        self.sys_tray.update(
                            self.perf_page.current_cpu_pct,
                            self.perf_page.current_kernel_pct,
                            self.perf_page.show_kernel_times,
                        );
                    }
                    IDM_KERNELTIMES => {
                        self.perf_page.show_kernel_times = !self.perf_page.show_kernel_times;
                        self.sys_tray.update(
                            self.perf_page.current_cpu_pct,
                            self.perf_page.current_kernel_pct,
                            self.perf_page.show_kernel_times,
                        );
                    }
                    IDM_ALLCPUS => self.perf_page.cpu_graph_mode = TmCpuGraphMode::AllOne,
                    IDM_MULTIGRAPH => self.perf_page.cpu_graph_mode = TmCpuGraphMode::OnePerCpu,
                    IDM_LARGEICONS => self.task_page.view_mode = TmTaskViewMode::LargeIcons,
                    IDM_SMALLICONS => self.task_page.view_mode = TmTaskViewMode::SmallIcons,
                    IDM_DETAILS => self.task_page.view_mode = TmTaskViewMode::Details,
                    IDM_NEXTTAB => {
                        let next = ((self.active_tab as u32) + 1) % TM_TAB_COUNT;
                        self.active_tab = TmTab::from_u32(next).unwrap_or(TmTab::Applications);
                    }
                    IDM_PREVTAB => {
                        let prev = ((self.active_tab as u32) + TM_TAB_COUNT - 1) % TM_TAB_COUNT;
                        self.active_tab = TmTab::from_u32(prev).unwrap_or(TmTab::Applications);
                    }
                    IDM_RESTORETASKMAN => {
                        self.is_minimized = false;
                        self.is_hidden = false;
                        self.tray_menu_requested = false;
                    }
                    IDM_HIDE => {
                        self.is_minimized = true;
                        if self.hide_when_minimized {
                            self.is_hidden = true;
                        }
                    }
                    IDC_SWITCHTO | IDM_TASK_SWITCHTO => {
                        if self.task_page.switch_to(lparam) && self.minimize_on_use {
                            self.is_minimized = true;
                            if self.hide_when_minimized {
                                self.is_hidden = true;
                            }
                        }
                    }
                    IDC_BRINGTOFRONT | IDM_TASK_BRINGTOFRONT => {
                        let _ = self.task_page.switch_to(lparam);
                    }
                    IDC_TERMINATE | IDM_TASK_ENDTASK => {
                        let _ = self.task_page.begin_end_task(lparam);
                    }
                    IDM_TASK_FINDPROCESS => {
                        if let Some(t) = self.task_page.tasks.iter().find(|t| t.hwnd == lparam) {
                            self.proc_page.selected_pid = t.pid;
                            self.active_tab = TmTab::Processes;
                        }
                    }
                    IDM_TASK_CASCADE => self.task_page.last_arrange = TmWindowArrange::Cascade,
                    IDM_TASK_TILEHORZ => self.task_page.last_arrange = TmWindowArrange::TileHorz,
                    IDM_TASK_TILEVERT => self.task_page.last_arrange = TmWindowArrange::TileVert,
                    IDM_TASK_MINIMIZE => {
                        self.task_page.last_arrange = TmWindowArrange::Minimize;
                        for t in &mut self.task_page.tasks {
                            if t.selected {
                                t.is_minimized = true;
                                t.is_maximized = false;
                            }
                        }
                    }
                    IDM_TASK_MAXIMIZE => {
                        self.task_page.last_arrange = TmWindowArrange::Maximize;
                        for t in &mut self.task_page.tasks {
                            if t.selected {
                                t.is_minimized = false;
                                t.is_maximized = true;
                            }
                        }
                    }
                    IDC_ENDPROCESS | IDM_PROC_TERMINATE => {
                        let _ = self.proc_page.terminate(self.proc_page.selected_pid);
                    }
                    IDM_PROC_TERMINATETREE => {
                        let _ = self.proc_page.terminate_tree(self.proc_page.selected_pid);
                    }
                    IDM_PROC_REALTIME => {
                        let _ = self
                            .proc_page
                            .set_priority(self.proc_page.selected_pid, TM_PRIORITY_REALTIME);
                    }
                    IDM_PROC_HIGH => {
                        let _ = self
                            .proc_page
                            .set_priority(self.proc_page.selected_pid, TM_PRIORITY_HIGH);
                    }
                    IDM_PROC_ABOVENORMAL => {
                        let _ = self
                            .proc_page
                            .set_priority(self.proc_page.selected_pid, TM_PRIORITY_ABOVE_NORMAL);
                    }
                    IDM_PROC_NORMAL => {
                        let _ = self
                            .proc_page
                            .set_priority(self.proc_page.selected_pid, TM_PRIORITY_NORMAL);
                    }
                    IDM_PROC_BELOWNORMAL => {
                        let _ = self
                            .proc_page
                            .set_priority(self.proc_page.selected_pid, TM_PRIORITY_BELOW_NORMAL);
                    }
                    IDM_PROC_LOW => {
                        let _ = self
                            .proc_page
                            .set_priority(self.proc_page.selected_pid, TM_PRIORITY_IDLE);
                    }
                    _ => {}
                }
                0
            }
            _ => 0,
        }
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_authentic_nt51_resource_ids() {
        assert_eq!(IDD_MAINWND, 105);
        assert_eq!(IDD_PERFPAGE, 108);
        assert_eq!(IDD_PROCPAGE, 110);
        assert_eq!(IDD_TASKPAGE, 112);
        assert_eq!(IDD_USERSPAGE, 3000);
        assert_eq!(IDC_TABS, 1000);
        assert_eq!(IDC_PROCLIST, 1009);
        assert_eq!(IDC_TASKLIST, 1053);
        assert_eq!(IDC_CPUHIST_0, 1075);
        assert_eq!(IDM_RUN, 40001);
        assert_eq!(IDM_EXIT, 40002);
        assert_eq!(IDM_KERNELTIMES, 40056);
        assert_eq!(TM_WM_TRAYICON, 0x040B);
    }

    #[test]
    fn test_proc_page_sorting_and_tiebreakers() {
        let mut page = CProcPage::new(0, 2);

        let mut p1 = TmProcInfo::with_names(100, "svchost.exe", "SYSTEM");
        p1.cpu_percent = 5;
        p1.working_set_kb = 12000;

        let mut p2 = TmProcInfo::with_names(200, "Explorer.EXE", "vida");
        p2.cpu_percent = 25;
        p2.working_set_kb = 32000;

        let mut p3 = TmProcInfo::with_names(80, "SVCHOST.exe", "LOCAL SERVICE");
        p3.cpu_percent = 5;
        p3.working_set_kb = 8000;

        let mut p4 = TmProcInfo::with_names(4, "System", "SYSTEM");
        p4.cpu_percent = 0;
        p4.working_set_kb = 240;

        assert!(page.upsert(&p1));
        assert!(page.upsert(&p2));
        assert!(page.upsert(&p3));
        assert!(page.upsert(&p4));

        // Default column: ImageName ascending (case-insensitive), tie broken by PID asc
        page.sort();
        let pids: Vec<u32> = page.procs.iter().map(|p| p.pid).collect();
        assert_eq!(pids, vec![200, 80, 100, 4]);

        // Click ImageName again -> flips to descending
        page.click_column(TmProcColumn::ImageName);
        assert_eq!(page.sort_direction, -1);
        let pids_desc: Vec<u32> = page.procs.iter().map(|p| p.pid).collect();
        assert_eq!(pids_desc, vec![4, 80, 100, 200]);

        // Click CPU -> numeric column defaults to descending (-1), ties broken by name/pid asc
        page.click_column(TmProcColumn::Cpu);
        assert_eq!(page.sort_column, TmProcColumn::Cpu);
        assert_eq!(page.sort_direction, -1);
        let pids_cpu: Vec<u32> = page.procs.iter().map(|p| p.pid).collect();
        assert_eq!(pids_cpu, vec![200, 80, 100, 4]);

        // Click MemUsage -> descending
        page.click_column(TmProcColumn::MemUsage);
        let pids_mem: Vec<u32> = page.procs.iter().map(|p| p.pid).collect();
        assert_eq!(pids_mem, vec![200, 100, 80, 4]);

        // Click PID -> defaults to ascending (+1)
        page.click_column(TmProcColumn::Pid);
        assert_eq!(page.sort_direction, 1);
        let pids_num: Vec<u32> = page.procs.iter().map(|p| p.pid).collect();
        assert_eq!(pids_num, vec![4, 80, 100, 200]);
    }

    #[test]
    fn test_proc_page_diffs_filtering_priority_affinity_and_tree_kill() {
        let mut page = CProcPage::new(1, 4);
        assert_eq!(page.system_affinity_mask, 0x0F);

        let mut sys = TmProcInfo::with_names(4, "System", "SYSTEM");
        sys.session_id = 0;
        let mut parent = TmProcInfo::with_names(500, "cmd.exe", "vida");
        parent.session_id = 1;
        parent.working_set_kb = 4000;
        parent.page_faults = 100;
        let mut child = TmProcInfo::with_names(501, "notepad.exe", "vida");
        child.parent_pid = 500;
        child.session_id = 1;
        let mut wow16 = TmProcInfo::with_names(502, "winfile.exe", "vida");
        wow16.parent_pid = 501;
        wow16.session_id = 1;
        wow16.is_16bit = true;

        page.upsert(&sys);
        page.upsert(&parent);
        page.upsert(&child);
        page.upsert(&wow16);

        // Update parent working set and page faults to verify delta tracking
        parent.working_set_kb = 4600;
        parent.page_faults = 135;
        page.upsert(&parent);
        let updated = page.procs.iter().find(|p| p.pid == 500).unwrap();
        assert_eq!(updated.working_set_diff_kb, 600);
        assert_eq!(updated.page_faults_diff, 35);

        // Filtering by session and 16-bit flag
        page.show_all_users = false;
        page.show_16bit = false;
        assert_eq!(page.visible_indices().len(), 2); // 500 and 501 only

        // Priority & affinity updates
        assert!(!page.set_priority(4, TM_PRIORITY_HIGH)); // System protected
        assert!(page.set_priority(500, TM_PRIORITY_ABOVE_NORMAL));
        assert_eq!(
            page.procs.iter().find(|p| p.pid == 500).unwrap().base_priority,
            10
        );
        assert!(!page.set_affinity(500, 0xF0)); // Outside 4-CPU mask 0x0F
        assert!(page.set_affinity(500, 0x05));
        assert_eq!(
            page.procs.iter().find(|p| p.pid == 500).unwrap().affinity_mask,
            0x05
        );

        // Protected System PID cannot be terminated
        assert_eq!(page.terminate(4), TmProcTerminateResult::AccessDenied);

        // Terminate tree kills 500 -> 501 -> 502 (3 processes)
        let killed = page.terminate_tree(500);
        assert_eq!(killed, 3);
        assert_eq!(page.procs.len(), 1);
        assert_eq!(page.procs[0].pid, 4);
    }

    #[test]
    fn test_perf_page_cpu_tick_delta_and_ring_buffer_wraparound() {
        let mut perf = CPerfPage::new(2);
        assert_eq!(perf.cpu_graph_mode, TmCpuGraphMode::OnePerCpu);

        // First sample establishes baseline (0% reported)
        let t0 = [
            TmCpuTickSample { idle_100ns: 1000, kernel_100ns: 1000, user_100ns: 0 },
            TmCpuTickSample { idle_100ns: 1000, kernel_100ns: 1000, user_100ns: 0 },
        ];
        let mem0 = TmMemCounters {
            commit_total_kb: 200_000,
            commit_limit_kb: 1_000_000,
            commit_peak_kb: 200_000,
            ..TmMemCounters::default()
        };
        perf.push_sample(&t0, Some(&mem0));
        assert_eq!(perf.current_cpu_pct, 0);
        assert_eq!(perf.current_commit_pct, 20);
        assert_eq!(perf.grid_scroll_px, 2);

        // Second sample:
        // CPU0: d_idle=200, d_kern=400 (kern_busy=200), d_user=600 -> d_total=1000, busy=800 -> 80% total, 20% kernel
        // CPU1: d_idle=600, d_kern=700 (kern_busy=100), d_user=300 -> d_total=1000, busy=400 -> 40% total, 10% kernel
        // Aggregate: (80+40)/2 = 60% total, (20+10)/2 = 15% kernel
        let t1 = [
            TmCpuTickSample { idle_100ns: 1200, kernel_100ns: 1400, user_100ns: 600 },
            TmCpuTickSample { idle_100ns: 1600, kernel_100ns: 1700, user_100ns: 300 },
        ];
        let mem1 = TmMemCounters {
            commit_total_kb: 500_000,
            commit_limit_kb: 1_000_000,
            commit_peak_kb: 300_000, // Lower than total, should clamp up to 500_000
            ..TmMemCounters::default()
        };
        perf.push_sample(&t1, Some(&mem1));
        assert_eq!(perf.get_cpu_sample(0, 0), 80);
        assert_eq!(perf.get_kernel_sample(0, 0), 20);
        assert_eq!(perf.get_cpu_sample(1, 0), 40);
        assert_eq!(perf.get_kernel_sample(1, 0), 10);
        assert_eq!(perf.current_cpu_pct, 60);
        assert_eq!(perf.current_kernel_pct, 15);
        assert_eq!(perf.get_total_cpu_sample(1), 0);
        assert_eq!(perf.mem.commit_peak_kb, 500_000);
        assert_eq!(perf.current_commit_pct, 50);

        // Push 2005 more samples to test ring buffer wraparound past TM_PERF_HIST_SIZE (2000)
        let mut cur = t1;
        for step in 0..2005u64 {
            for c in 0..2 {
                cur[c].idle_100ns += 500;
                cur[c].kernel_100ns += 600;
                cur[c].user_100ns += 400;
            }
            let m = TmMemCounters {
                commit_total_kb: 100_000 + step,
                commit_limit_kb: 1_000_000,
                commit_peak_kb: 100_000,
                ..TmMemCounters::default()
            };
            perf.push_sample(&cur, Some(&m));
        }
        assert_eq!(perf.hist_count, TM_PERF_HIST_SIZE);
        assert_eq!(perf.current_cpu_pct, 50);
        assert_eq!(perf.current_kernel_pct, 10);
        // Peak commit stays at 500_000 monotonically
        assert_eq!(perf.mem.commit_peak_kb, 500_000);
        // Newest commit sample is 100_000 + 2004, oldest retained is 100_000 + 5
        assert_eq!(perf.get_commit_sample_kb(0), 102_004);
        assert_eq!(perf.get_commit_sample_kb(TM_PERF_HIST_SIZE - 1), 100_005);
    }

    #[test]
    fn test_perf_graph_projection_and_meter_bars() {
        assert_eq!(tm_perf_pct_to_graph_y(0, 10, 111), 110);
        assert_eq!(tm_perf_pct_to_graph_y(100, 10, 111), 10);
        assert_eq!(tm_perf_pct_to_graph_y(50, 10, 111), 60);

        assert_eq!(tm_perf_commit_to_graph_y(250, 1000, 0, 101), 75);
        assert_eq!(tm_perf_commit_to_graph_y(1500, 1000, 0, 101), 0);

        let bars = tm_perf_calc_meter_bars(75, 25, true, 60);
        assert_eq!(bars.total_bars, 20);
        assert_eq!(bars.lit_total, 15);
        assert_eq!(bars.lit_kernel, 5);

        let bars_no_kern = tm_perf_calc_meter_bars(75, 25, false, 60);
        assert_eq!(bars_no_kern.lit_total, 15);
        assert_eq!(bars_no_kern.lit_kernel, 0);

        let mut perf = CPerfPage::new(1);
        let t0 = [TmCpuTickSample { idle_100ns: 0, kernel_100ns: 0, user_100ns: 0 }];
        let t1 = [TmCpuTickSample { idle_100ns: 0, kernel_100ns: 500, user_100ns: 500 }];
        perf.push_sample(&t0, None);
        perf.push_sample(&t1, None);
        let pts = perf.build_cpu_polyline(-1, false, 0, 0, 100, 101);
        assert_eq!(pts.len(), 2);
        assert_eq!(pts[0], TmGraphPoint { x: 99, y: 0 }); // 100% newest at right edge
        assert_eq!(pts[1], TmGraphPoint { x: 97, y: 100 }); // 0% previous 2px left
    }

    #[test]
    fn test_task_page_end_task_phases_and_window_ops() {
        let mut page = CTaskPage::new();
        let mut t1 = TmTaskInfo::new(0x1001, 400, "Untitled - Notepad");
        t1.z_order = 1;
        t1.is_minimized = true;
        let mut t2 = TmTaskInfo::new(0x1002, 401, "Hung App");
        t2.z_order = 2;
        t2.status = TmTaskStatus::NotResponding;

        assert!(page.upsert(&t1));
        assert!(page.upsert(&t2));

        // Switch To unminimizes and raises z_order above t2
        assert!(page.switch_to(0x1001));
        assert_eq!(page.active_hwnd, 0x1001);
        assert!(!page.tasks[0].is_minimized);
        assert_eq!(page.tasks[0].z_order, 3);

        // Two-phase EndTask on responsive app: WM_CLOSE -> wait -> timeout -> force
        assert_eq!(page.begin_end_task(0x1001), TmEndTaskResult::SentWmClose);
        assert_eq!(page.poll_end_task(2500, false, false), TmEndTaskResult::SentWmClose);
        assert_eq!(page.poll_end_task(2500, false, false), TmEndTaskResult::NeedsForce);
        assert_eq!(page.poll_end_task(0, false, true), TmEndTaskResult::Forced);
        assert_eq!(page.tasks.len(), 1);

        // Hung app jumps immediately to NeedsForce
        assert_eq!(page.begin_end_task(0x1002), TmEndTaskResult::NeedsForce);
        // If it closes on its own before user confirms, report Closed
        assert_eq!(page.poll_end_task(100, true, false), TmEndTaskResult::Closed);
        assert!(page.tasks.is_empty());
    }

    #[test]
    fn test_systray_meter_index_pixels_and_tooltip() {
        assert_eq!(tm_systray_calc_icon_index(0), 0);
        assert_eq!(tm_systray_calc_icon_index(1), 1);
        assert_eq!(tm_systray_calc_icon_index(50), 6);
        assert_eq!(tm_systray_calc_icon_index(100), 11);

        let mut tray = CSysTray::new();
        assert_eq!(tray.last_action, TmTrayAction::NimAdd);
        assert_eq!(tray.tooltip, "CPU Usage: 0%");
        // All 12 meter rows start dark green
        assert_eq!(tray.icon_pixels[13 * 16 + 2], TM_COLOR_DARK_GREEN);
        // Center divider at x=7..8 is black
        assert_eq!(tray.icon_pixels[13 * 16 + 7], TM_COLOR_BLACK);

        tray.update(50, 25, true);
        assert_eq!(tray.last_action, TmTrayAction::NimModify);
        assert_eq!(tray.tooltip, "CPU Usage: 50%");
        assert_eq!(tray.icon_index, 6);
        // Bottom row (y=13, row 0) is kernel red, mid row (y=8, row 5) is bright green, top row (y=2, row 11) is dark green
        assert_eq!(tray.icon_pixels[13 * 16 + 3], TM_COLOR_BRIGHT_RED);
        assert_eq!(tray.icon_pixels[8 * 16 + 3], TM_COLOR_BRIGHT_GREEN);
        assert_eq!(tray.icon_pixels[2 * 16 + 3], TM_COLOR_DARK_GREEN);

        tray.remove();
        assert!(!tray.icon_installed);
        assert_eq!(tray.last_action, TmTrayAction::NimDelete);
    }

    #[test]
    fn test_app_wndproc_dispatch_tiny_footprint_and_status_bar() {
        let mut app = TaskMgrApp::new(2, 1);
        app.proc_page.upsert(&TmProcInfo::with_names(777, "calc.exe", "vida"));
        app.task_page.upsert(&TmTaskInfo::new(0x2001, 777, "Calculator"));

        // Go To Process jumps to Processes tab and selects PID 777
        app.wndproc(TM_WM_COMMAND, IDM_TASK_FINDPROCESS, 0x2001);
        assert_eq!(app.active_tab, TmTab::Processes);
        assert_eq!(app.proc_page.selected_pid, 777);

        // Next/Prev tab cycling
        app.wndproc(TM_WM_COMMAND, IDM_NEXTTAB, 0);
        assert_eq!(app.active_tab, TmTab::Performance);
        app.wndproc(TM_WM_COMMAND, IDM_PREVTAB, 0);
        assert_eq!(app.active_tab, TmTab::Processes);

        // Double-click CPU graph toggles tiny-footprint mode
        app.wndproc(TM_WM_NOTIFY, IDC_CPUHIST_0, TM_NM_DBLCLK);
        assert!(app.tiny_footprint);

        // Hide when minimized + Switch To minimizes and hides to tray; tray dblclk restores
        app.wndproc(TM_WM_COMMAND, IDM_HIDEWHENMIN, 0);
        app.wndproc(TM_WM_COMMAND, IDM_TASK_SWITCHTO, 0x2001);
        assert!(app.is_minimized);
        assert!(app.is_hidden);
        app.wndproc(TM_WM_TRAYICON, 0, TM_WM_LBUTTONDBLCLK);
        assert!(!app.is_minimized);
        assert!(!app.is_hidden);

        // Status bar formatting
        let (procs, cpu, commit) = app.format_status_bar();
        assert_eq!(procs, "Processes: 1");
        assert_eq!(cpu, "CPU Usage: 0%");
        assert_eq!(commit, "Commit Charge: 0K / 0K");

        // Update speed paused blocks timer refresh
        app.wndproc(TM_WM_COMMAND, IDM_PAUSED, 0);
        assert_eq!(app.timer_interval_ms, 0);
        app.wndproc(TM_WM_TIMER, TM_TIMER_UPDATE, 0);
        assert_eq!(app.refresh_count, 0);
        app.wndproc(TM_WM_COMMAND, IDM_HIGH, 0);
        assert_eq!(app.timer_interval_ms, 500);
        app.wndproc(TM_WM_TIMER, TM_TIMER_UPDATE, 0);
        assert_eq!(app.refresh_count, 1);

        // Close removes tray icon
        app.wndproc(TM_WM_CLOSE, 0, 0);
        assert!(!app.is_running);
        assert!(!app.sys_tray.icon_installed);
    }
}
