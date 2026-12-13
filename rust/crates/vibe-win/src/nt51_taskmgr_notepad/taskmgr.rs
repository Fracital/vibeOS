//! Windows XP (NT 5.1) Task Manager (`taskmgr.exe`) state machine and RGBA32 renderer.
//!
//! Reference files studied under `/home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/`:
//! - `main.cpp`, `taskmgr.h`, `taskmgr.rc`, `pages.h`, `perfpage.cpp`, `procpage.cpp`,
//!   `taskpage.cpp`, `netpage.cpp`.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Ordering;

use super::gfx::{
    rgb, RgbaCanvas, COLOR_3DFACE, COLOR_3DHIGHLIGHT, COLOR_3DSHADOW, COLOR_HIGHLIGHT,
    COLOR_HIGHLIGHTTEXT, COLOR_WINDOW, COLOR_WINDOWTEXT,
};

/// Graph background color (`BLACK_BRUSH` in `perfpage.cpp`).
pub const TASKMGR_GRAPH_BG: u32 = rgb(0x00, 0x00, 0x00);
/// Graph paper grid line color (`GRAPH_LINE_COLOR = RGB(0, 128, 64)` in `perfpage.cpp`).
pub const TASKMGR_GRAPH_GRID: u32 = rgb(0x00, 0x80, 0x40);
/// Total CPU usage line and meter text color (`aColors[0] = RGB(0, 255, 0)`).
pub const TASKMGR_GRAPH_CPU: u32 = rgb(0x00, 0xFF, 0x00);
/// Kernel time line and red LED meter color (`aColors[1] = RGB(255, 0, 0)`).
pub const TASKMGR_GRAPH_KERNEL: u32 = rgb(0xFF, 0x00, 0x00);
/// Page File usage history line color (`aColors[MEM_PEN] = RGB(255, 255, 0)`).
pub const TASKMGR_GRAPH_PF: u32 = rgb(0xFF, 0xFF, 0x00);
/// Unlit LED bar segment color (matches `ledunlit.bmp` dark green segments).
pub const TASKMGR_LED_UNLIT: u32 = rgb(0x00, 0x48, 0x20);
/// Graph paper cell spacing in pixels (`GRAPHPAPERSIZE = 12` in `perfpage.cpp`).
pub const TASKMGR_GRAPH_GRID_SIZE: i32 = 12;
/// Maximum stored history points (`HIST_SIZE = 2000` in `precomp.h`).
pub const TASKMGR_HIST_SIZE: usize = 2000;
/// LED meter strip width (`STRIP_WIDTH = 33` in `perfpage.cpp`).
pub const TASKMGR_LED_STRIP_WIDTH: i32 = 33;

/// Task Manager top-level tabs matching `TASK_PAGE..NET_PAGE` in `taskmgr.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskMgrTab {
    Applications,
    Processes,
    Performance,
    Networking,
}

impl TaskMgrTab {
    pub const ALL: [TaskMgrTab; 4] = [
        TaskMgrTab::Applications,
        TaskMgrTab::Processes,
        TaskMgrTab::Performance,
        TaskMgrTab::Networking,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            TaskMgrTab::Applications => "Applications",
            TaskMgrTab::Processes => "Processes",
            TaskMgrTab::Performance => "Performance",
            TaskMgrTab::Networking => "Networking",
        }
    }
}

/// Update speed options matching `UPDATESPEED` in `taskmgr.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateSpeed {
    High,
    Normal,
    Low,
    Paused,
}

/// CPU history display mode matching `CPUHISTMODE` in `taskmgr.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CpuHistoryMode {
    OneGraphAllCpus,
    OneGraphPerCpu,
}

/// Application status on the Applications tab (`IDS_RUNNING` / `IDS_HUNG`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppTaskStatus {
    Running,
    NotResponding,
}

impl AppTaskStatus {
    pub const fn label(self) -> &'static str {
        match self {
            AppTaskStatus::Running => "Running",
            AppTaskStatus::NotResponding => "Not Responding",
        }
    }
}

/// An entry in the Applications tab ListView (`taskpage.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppTask {
    pub pid: u32,
    pub title: String,
    pub status: AppTaskStatus,
}

/// Process base priority class (`procpage.cpp`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ProcessPriority {
    Low,
    BelowNormal,
    Normal,
    AboveNormal,
    High,
    Realtime,
}

/// Processes tab columns matching `COLUMNID` and `ColumnDefaults` in `procpage.cpp`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessColumn {
    ImageName,
    UserName,
    Cpu,
    MemUsage,
    Pid,
    SessionId,
    CpuTime,
    Handles,
    Threads,
}

impl ProcessColumn {
    /// Default NT 5.1 XP column order (`Image Name`, `User Name`, `CPU`, `Mem Usage`, `PID`).
    pub const DEFAULT_COLUMNS: [ProcessColumn; 5] = [
        ProcessColumn::ImageName,
        ProcessColumn::UserName,
        ProcessColumn::Cpu,
        ProcessColumn::MemUsage,
        ProcessColumn::Pid,
    ];

    pub const fn header(self) -> &'static str {
        match self {
            ProcessColumn::ImageName => "Image Name",
            ProcessColumn::UserName => "User Name",
            ProcessColumn::Cpu => "CPU",
            ProcessColumn::MemUsage => "Mem Usage",
            ProcessColumn::Pid => "PID",
            ProcessColumn::SessionId => "Session ID",
            ProcessColumn::CpuTime => "CPU Time",
            ProcessColumn::Handles => "Handles",
            ProcessColumn::Threads => "Threads",
        }
    }

    /// Default pixel width from `ColumnDefaults` in `procpage.cpp`.
    pub const fn default_width(self) -> i32 {
        match self {
            ProcessColumn::ImageName => 107,
            ProcessColumn::UserName => 107,
            ProcessColumn::Cpu => 35,
            ProcessColumn::MemUsage => 70,
            ProcessColumn::Pid => 50,
            ProcessColumn::SessionId => 70,
            ProcessColumn::CpuTime => 70,
            ProcessColumn::Handles => 60,
            ProcessColumn::Threads => 60,
        }
    }

    pub const fn right_aligned(self) -> bool {
        !matches!(self, ProcessColumn::ImageName | ProcessColumn::UserName)
    }
}

/// A row in the Processes tab (`CProcInfo` in `procpage.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessRow {
    pub pid: u32,
    pub image_name: String,
    pub user_name: String,
    pub session_id: u32,
    pub cpu_percent: u8,
    pub mem_usage_kb: u64,
    pub cpu_time_secs: u64,
    pub handles: u32,
    pub threads: u32,
    pub priority: ProcessPriority,
}

/// Performance tab counters and scrolling history buffers (`perfpage.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerformanceCounters {
    pub cpu_usage_pct: u8,
    pub kernel_usage_pct: u8,
    pub pf_usage_kb: u64,
    pub pf_limit_kb: u64,
    pub pf_peak_kb: u64,
    pub phys_total_kb: u64,
    pub phys_avail_kb: u64,
    pub system_cache_kb: u64,
    pub kernel_total_kb: u64,
    pub kernel_paged_kb: u64,
    pub kernel_nonpaged_kb: u64,
    pub total_handles: u32,
    pub total_threads: u32,
    pub total_processes: u32,
    /// Newest sample is at index 0 (matching `g_pCPUHistory[0][0]`).
    pub cpu_history: Vec<u8>,
    /// Newest sample is at index 0 (matching `g_pKernelHistory[0][0]`).
    pub kernel_history: Vec<u8>,
    /// Newest sample is at index 0 (matching `g_pMEMHistory[0]`).
    pub pf_history: Vec<u8>,
    /// Horizontal grid scroll phase (`g_Scrollamount`, advances by 2 mod 12 per tick).
    pub grid_scroll_offset: i32,
    pub show_kernel_times: bool,
    pub cpu_history_mode: CpuHistoryMode,
}

impl Default for PerformanceCounters {
    fn default() -> Self {
        Self {
            cpu_usage_pct: 12,
            kernel_usage_pct: 4,
            pf_usage_kb: 148_224,
            pf_limit_kb: 632_512,
            pf_peak_kb: 164_096,
            phys_total_kb: 523_760,
            phys_avail_kb: 312_440,
            system_cache_kb: 118_200,
            kernel_total_kb: 38_420,
            kernel_paged_kb: 29_100,
            kernel_nonpaged_kb: 9_320,
            total_handles: 4812,
            total_threads: 298,
            total_processes: 24,
            cpu_history: vec![12, 15, 18, 10, 8, 22, 30, 14, 11, 9, 13, 16],
            kernel_history: vec![4, 5, 6, 3, 2, 8, 10, 4, 3, 3, 4, 5],
            pf_history: vec![23, 23, 23, 24, 24, 24, 25, 25, 24, 23, 23, 22],
            grid_scroll_offset: 0,
            show_kernel_times: true,
            cpu_history_mode: CpuHistoryMode::OneGraphAllCpus,
        }
    }
}

impl PerformanceCounters {
    /// Push a new sample tick, advancing `grid_scroll_offset` by 2 mod 12 as in `perfpage.cpp`.
    pub fn push_sample(&mut self, cpu_pct: u8, kernel_pct: u8, pf_usage_kb: u64) {
        let cpu = cpu_pct.min(100);
        let kern = kernel_pct.min(cpu);
        self.cpu_usage_pct = cpu;
        self.kernel_usage_pct = kern;
        self.pf_usage_kb = pf_usage_kb;
        if pf_usage_kb > self.pf_peak_kb {
            self.pf_peak_kb = pf_usage_kb;
        }
        let pf_pct = if self.pf_limit_kb > 0 {
            ((pf_usage_kb.saturating_mul(100)) / self.pf_limit_kb).min(100) as u8
        } else {
            0
        };

        self.cpu_history.insert(0, cpu);
        if self.cpu_history.len() > TASKMGR_HIST_SIZE {
            self.cpu_history.truncate(TASKMGR_HIST_SIZE);
        }

        self.kernel_history.insert(0, kern);
        if self.kernel_history.len() > TASKMGR_HIST_SIZE {
            self.kernel_history.truncate(TASKMGR_HIST_SIZE);
        }

        self.pf_history.insert(0, pf_pct);
        if self.pf_history.len() > TASKMGR_HIST_SIZE {
            self.pf_history.truncate(TASKMGR_HIST_SIZE);
        }

        self.grid_scroll_offset = (self.grid_scroll_offset + 2) % TASKMGR_GRAPH_GRID_SIZE;
    }
}

/// Network adapter entry on the Networking tab (`netpage.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkAdapter {
    pub name: String,
    pub link_speed_mbps: u32,
    pub operational: bool,
    pub utilization_pct: u8,
    pub history: Vec<u8>,
}

/// Complete NT 5.1 Task Manager state.
#[derive(Debug, Clone)]
pub struct TaskManagerState {
    pub active_tab: TaskMgrTab,
    pub update_speed: UpdateSpeed,
    pub always_on_top: bool,
    pub minimize_on_use: bool,
    pub hide_when_minimized: bool,
    pub show_all_users: bool,
    pub columns: Vec<ProcessColumn>,
    pub sort_column: ProcessColumn,
    pub sort_ascending: bool,
    pub selected_process_pid: Option<u32>,
    pub selected_app_index: Option<usize>,
    pub apps: Vec<AppTask>,
    pub processes: Vec<ProcessRow>,
    pub perf: PerformanceCounters,
    pub adapters: Vec<NetworkAdapter>,
}

impl Default for TaskManagerState {
    fn default() -> Self {
        Self::new()
    }
}

impl TaskManagerState {
    /// Construct a default NT 5.1 Task Manager seeded with canonical XP processes.
    pub fn new() -> Self {
        let processes = vec![
            ProcessRow {
                pid: 0,
                image_name: "System Idle Process".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 88,
                mem_usage_kb: 16,
                cpu_time_secs: 4210,
                handles: 0,
                threads: 1,
                priority: ProcessPriority::Normal,
            },
            ProcessRow {
                pid: 4,
                image_name: "System".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 1,
                mem_usage_kb: 212,
                cpu_time_secs: 45,
                handles: 230,
                threads: 52,
                priority: ProcessPriority::Normal,
            },
            ProcessRow {
                pid: 412,
                image_name: "smss.exe".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 0,
                mem_usage_kb: 380,
                cpu_time_secs: 1,
                handles: 21,
                threads: 3,
                priority: ProcessPriority::Normal,
            },
            ProcessRow {
                pid: 488,
                image_name: "csrss.exe".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 0,
                mem_usage_kb: 3420,
                cpu_time_secs: 12,
                handles: 310,
                threads: 11,
                priority: ProcessPriority::High,
            },
            ProcessRow {
                pid: 516,
                image_name: "winlogon.exe".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 0,
                mem_usage_kb: 4180,
                cpu_time_secs: 6,
                handles: 480,
                threads: 18,
                priority: ProcessPriority::High,
            },
            ProcessRow {
                pid: 560,
                image_name: "services.exe".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 0,
                mem_usage_kb: 3296,
                cpu_time_secs: 8,
                handles: 256,
                threads: 15,
                priority: ProcessPriority::Normal,
            },
            ProcessRow {
                pid: 572,
                image_name: "lsass.exe".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 0,
                mem_usage_kb: 5612,
                cpu_time_secs: 4,
                handles: 328,
                threads: 19,
                priority: ProcessPriority::Normal,
            },
            ProcessRow {
                pid: 1280,
                image_name: "explorer.exe".to_string(),
                user_name: "Administrator".to_string(),
                session_id: 0,
                cpu_percent: 4,
                mem_usage_kb: 18420,
                cpu_time_secs: 34,
                handles: 392,
                threads: 14,
                priority: ProcessPriority::Normal,
            },
            ProcessRow {
                pid: 1640,
                image_name: "taskmgr.exe".to_string(),
                user_name: "Administrator".to_string(),
                session_id: 0,
                cpu_percent: 3,
                mem_usage_kb: 4120,
                cpu_time_secs: 5,
                handles: 112,
                threads: 4,
                priority: ProcessPriority::High,
            },
            ProcessRow {
                pid: 1720,
                image_name: "notepad.exe".to_string(),
                user_name: "Administrator".to_string(),
                session_id: 0,
                cpu_percent: 0,
                mem_usage_kb: 2480,
                cpu_time_secs: 1,
                handles: 42,
                threads: 1,
                priority: ProcessPriority::Normal,
            },
        ];

        let apps = vec![
            AppTask {
                pid: 1720,
                title: "Untitled - Notepad".to_string(),
                status: AppTaskStatus::Running,
            },
            AppTask {
                pid: 1280,
                title: "My Computer".to_string(),
                status: AppTaskStatus::Running,
            },
        ];

        let adapters = vec![NetworkAdapter {
            name: "Local Area Connection".to_string(),
            link_speed_mbps: 100,
            operational: true,
            utilization_pct: 6,
            history: vec![6, 8, 4, 3, 12, 18, 9, 5, 4, 7],
        }];

        let mut perf = PerformanceCounters::default();
        perf.total_processes = processes.len() as u32;

        let mut state = Self {
            active_tab: TaskMgrTab::Performance,
            update_speed: UpdateSpeed::Normal,
            always_on_top: false,
            minimize_on_use: true,
            hide_when_minimized: false,
            show_all_users: true,
            columns: ProcessColumn::DEFAULT_COLUMNS.to_vec(),
            sort_column: ProcessColumn::ImageName,
            sort_ascending: true,
            selected_process_pid: Some(1640),
            selected_app_index: Some(0),
            apps,
            processes,
            perf,
            adapters,
        };
        state.apply_sort();
        state
    }

    /// Top-level menu titles for the current tab (`taskmgr.rc`).
    pub fn menu_titles(&self) -> &'static [&'static str] {
        match self.active_tab {
            TaskMgrTab::Applications => &["File", "Options", "View", "Windows", "Shut Down", "Help"],
            TaskMgrTab::Processes
            | TaskMgrTab::Performance
            | TaskMgrTab::Networking => &["File", "Options", "View", "Shut Down", "Help"],
        }
    }

    pub fn select_tab(&mut self, tab: TaskMgrTab) {
        self.active_tab = tab;
    }

    /// Click a column header in the Processes tab: toggles direction if already active.
    pub fn sort_by(&mut self, col: ProcessColumn) {
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            self.sort_ascending = true;
        }
        self.apply_sort();
    }

    /// Sort `self.processes` according to `(self.sort_column, self.sort_ascending)`.
    pub fn apply_sort(&mut self) {
        let col = self.sort_column;
        let asc = self.sort_ascending;
        self.processes.sort_by(|a, b| {
            let ord = match col {
                ProcessColumn::ImageName => cmp_ascii_case_insensitive(&a.image_name, &b.image_name),
                ProcessColumn::UserName => cmp_ascii_case_insensitive(&a.user_name, &b.user_name),
                ProcessColumn::Cpu => a.cpu_percent.cmp(&b.cpu_percent),
                ProcessColumn::MemUsage => a.mem_usage_kb.cmp(&b.mem_usage_kb),
                ProcessColumn::Pid => a.pid.cmp(&b.pid),
                ProcessColumn::SessionId => a.session_id.cmp(&b.session_id),
                ProcessColumn::CpuTime => a.cpu_time_secs.cmp(&b.cpu_time_secs),
                ProcessColumn::Handles => a.handles.cmp(&b.handles),
                ProcessColumn::Threads => a.threads.cmp(&b.threads),
            };
            let tie = ord.then_with(|| a.pid.cmp(&b.pid));
            if asc {
                tie
            } else {
                tie.reverse()
            }
        });
    }

    /// Terminate a process by PID (blocks PID 0 System Idle Process and PID 4 System).
    pub fn end_process(&mut self, pid: u32) -> bool {
        if pid == 0 || pid == 4 {
            return false;
        }
        let before = self.processes.len();
        self.processes.retain(|p| p.pid != pid);
        if self.processes.len() < before {
            self.apps.retain(|a| a.pid != pid);
            self.perf.total_processes = self.processes.len() as u32;
            if self.selected_process_pid == Some(pid) {
                self.selected_process_pid = self.processes.first().map(|p| p.pid);
            }
            true
        } else {
            false
        }
    }

    /// Terminate an application task by index on the Applications tab.
    pub fn end_task(&mut self, index: usize) -> bool {
        if index >= self.apps.len() {
            return false;
        }
        let pid = self.apps[index].pid;
        self.apps.remove(index);
        let _ = self.end_process(pid);
        true
    }

    /// Push a performance tick (ignored when `UpdateSpeed::Paused`).
    pub fn tick_performance(&mut self, cpu_pct: u8, kernel_pct: u8, pf_usage_kb: u64) {
        if self.update_speed == UpdateSpeed::Paused {
            return;
        }
        self.perf.total_processes = self.processes.len() as u32;
        self.perf.push_sample(cpu_pct, kernel_pct, pf_usage_kb);
    }

    /// Exact 3-pane NT 5.1 status bar strings (`IDS_FMTPROCS`, `IDS_FMTCPU`, `IDS_FMTMEMK/M`).
    pub fn status_bar_parts(&self) -> (String, String, String) {
        let p0 = format!("Processes: {}", self.processes.len());
        let p1 = format!("CPU Usage: {}%", self.perf.cpu_usage_pct);
        let p2 = if self.perf.pf_limit_kb >= 1024 * 1024 {
            format!(
                "Commit Charge: {}M / {}M",
                self.perf.pf_usage_kb / 1024,
                self.perf.pf_limit_kb / 1024
            )
        } else {
            format!(
                "Commit Charge: {}K / {}K",
                self.perf.pf_usage_kb, self.perf.pf_limit_kb
            )
        };
        (p0, p1, p2)
    }
}

fn cmp_ascii_case_insensitive(a: &str, b: &str) -> Ordering {
    let mut ia = a.bytes().map(|c| c.to_ascii_lowercase());
    let mut ib = b.bytes().map(|c| c.to_ascii_lowercase());
    loop {
        match (ia.next(), ib.next()) {
            (Some(ca), Some(cb)) => {
                if ca != cb {
                    return ca.cmp(&cb);
                }
            }
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (None, None) => return Ordering::Equal,
        }
    }
}

/// Render NT 5.1 Task Manager to an RGBA32 pixel buffer (`width * height * 4` bytes).
pub fn render_taskmgr_rgba32(state: &TaskManagerState, width: u32, height: u32) -> Vec<u8> {
    let mut canvas = RgbaCanvas::new(width, height, COLOR_3DFACE);
    let w = width as i32;
    let h = height as i32;
    if w < 120 || h < 120 {
        return canvas.pixels;
    }

    // Menu bar (height 18px).
    canvas.fill_rect(0, 0, w, 18, COLOR_3DFACE);
    canvas.draw_hline(0, 18, w, COLOR_3DSHADOW);
    canvas.draw_hline(0, 19, w, COLOR_3DHIGHLIGHT);
    let mut mx = 6;
    for &item in state.menu_titles() {
        canvas.draw_text(mx, 6, item, COLOR_WINDOWTEXT);
        mx += (item.len() as i32) * 6 + 12;
    }

    // Tab strip (y = 24..44) and client frame (y = 44..h-22).
    let tab_y = 24;
    let tab_h = 20;
    let page_x = 6;
    let page_y = tab_y + tab_h;
    let page_w = w - 12;
    let status_h = 20;
    let page_h = (h - page_y - status_h - 4).max(40);

    canvas.draw_bevel_raised(page_x, page_y, page_w, page_h);

    let mut tx = page_x + 2;
    for tab in TaskMgrTab::ALL {
        let label = tab.title();
        let tw = (label.len() as i32) * 6 + 14;
        let active = tab == state.active_tab;
        let ty = if active { tab_y - 2 } else { tab_y };
        let th = if active { tab_h + 3 } else { tab_h };
        canvas.fill_rect(tx, ty, tw, th, COLOR_3DFACE);
        canvas.draw_hline(tx + 1, ty, tw - 2, COLOR_3DHIGHLIGHT);
        canvas.draw_vline(tx, ty + 1, th - 1, COLOR_3DHIGHLIGHT);
        canvas.draw_vline(tx + tw - 1, ty + 1, th - 1, COLOR_3DSHADOW);
        if active {
            // Erase top border under active tab to merge it with the tab page.
            canvas.draw_hline(tx + 1, page_y, tw - 2, COLOR_3DFACE);
            canvas.draw_hline(tx + 1, page_y + 1, tw - 2, COLOR_3DFACE);
        }
        canvas.draw_text(tx + 7, ty + 7, label, COLOR_WINDOWTEXT);
        tx += tw + 1;
    }

    // Active tab interior.
    let ix = page_x + 8;
    let iy = page_y + 8;
    let iw = page_w - 16;
    let ih = page_h - 16;

    match state.active_tab {
        TaskMgrTab::Performance => render_perf_page(&mut canvas, &state.perf, ix, iy, iw, ih),
        TaskMgrTab::Processes => render_proc_page(&mut canvas, state, ix, iy, iw, ih),
        TaskMgrTab::Applications => render_apps_page(&mut canvas, state, ix, iy, iw, ih),
        TaskMgrTab::Networking => render_net_page(&mut canvas, state, ix, iy, iw, ih),
    }

    // Bottom 3-pane sunken status bar (`main.cpp`).
    let sy = h - status_h;
    canvas.fill_rect(0, sy, w, status_h, COLOR_3DFACE);
    let (s0, s1, s2) = state.status_bar_parts();
    let p0_w = (w * 26 / 100).max(80);
    let p1_w = (w * 28 / 100).max(85);
    let p2_w = (w - p0_w - p1_w - 8).max(80);

    canvas.draw_bevel_sunken_thin(2, sy + 2, p0_w, status_h - 4);
    canvas.draw_text_clipped(6, sy + 6, p0_w - 8, &s0, COLOR_WINDOWTEXT);

    let p1_x = 2 + p0_w + 2;
    canvas.draw_bevel_sunken_thin(p1_x, sy + 2, p1_w, status_h - 4);
    canvas.draw_text_clipped(p1_x + 4, sy + 6, p1_w - 8, &s1, COLOR_WINDOWTEXT);

    let p2_x = p1_x + p1_w + 2;
    canvas.draw_bevel_sunken_thin(p2_x, sy + 2, p2_w, status_h - 4);
    canvas.draw_text_clipped(p2_x + 4, sy + 6, p2_w - 8, &s2, COLOR_WINDOWTEXT);

    canvas.pixels
}

fn render_perf_page(
    canvas: &mut RgbaCanvas,
    perf: &PerformanceCounters,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) {
    let counters_h = 92.min(h / 3);
    let graphs_total_h = (h - counters_h - 8).max(60);
    let row_h = (graphs_total_h - 6) / 2;
    let meter_box_w = 88.min(w / 3);
    let hist_box_x = x + meter_box_w + 8;
    let hist_box_w = (w - meter_box_w - 8).max(60);

    // Row 1: CPU Usage meter + CPU Usage History graph.
    canvas.draw_group_box(x, y, meter_box_w, row_h, "CPU Usage");
    let cpu_label = format!("{} %", perf.cpu_usage_pct);
    render_led_meter(
        canvas,
        x + 8,
        y + 14,
        meter_box_w - 16,
        row_h - 22,
        perf.cpu_usage_pct,
        if perf.show_kernel_times {
            perf.kernel_usage_pct
        } else {
            0
        },
        &cpu_label,
    );

    canvas.draw_group_box(hist_box_x, y, hist_box_w, row_h, "CPU Usage History");
    render_history_graph(
        canvas,
        hist_box_x + 8,
        y + 14,
        hist_box_w - 16,
        row_h - 22,
        perf.grid_scroll_offset,
        &perf.cpu_history,
        TASKMGR_GRAPH_CPU,
        if perf.show_kernel_times {
            Some((&perf.kernel_history, TASKMGR_GRAPH_KERNEL))
        } else {
            None
        },
    );

    // Row 2: PF Usage meter + Page File Usage History graph.
    let row2_y = y + row_h + 6;
    canvas.draw_group_box(x, row2_y, meter_box_w, row_h, "PF Usage");
    let pf_pct = if perf.pf_limit_kb > 0 {
        ((perf.pf_usage_kb.saturating_mul(100)) / perf.pf_limit_kb).min(100) as u8
    } else {
        0
    };
    let pf_label = format!("{} MB", perf.pf_usage_kb / 1024);
    render_led_meter(
        canvas,
        x + 8,
        row2_y + 14,
        meter_box_w - 16,
        row_h - 22,
        pf_pct,
        0,
        &pf_label,
    );

    canvas.draw_group_box(
        hist_box_x,
        row2_y,
        hist_box_w,
        row_h,
        "Page File Usage History",
    );
    render_history_graph(
        canvas,
        hist_box_x + 8,
        row2_y + 14,
        hist_box_w - 16,
        row_h - 22,
        perf.grid_scroll_offset,
        &perf.pf_history,
        TASKMGR_GRAPH_PF,
        None,
    );

    // Bottom 2x2 counters grid (Totals, Physical Memory (K), Commit Charge (K), Kernel Memory (K)).
    let cy = row2_y + row_h + 6;
    let half_w = (w - 8) / 2;
    let box_h = (counters_h - 4) / 2;
    if box_h >= 34 {
        draw_counter_box(
            canvas,
            x,
            cy,
            half_w,
            box_h,
            "Totals",
            &[
                ("Handles", perf.total_handles as u64),
                ("Threads", perf.total_threads as u64),
                ("Processes", perf.total_processes as u64),
            ],
        );
        draw_counter_box(
            canvas,
            x + half_w + 8,
            cy,
            half_w,
            box_h,
            "Physical Memory (K)",
            &[
                ("Total", perf.phys_total_kb),
                ("Available", perf.phys_avail_kb),
                ("System Cache", perf.system_cache_kb),
            ],
        );
        let cy2 = cy + box_h + 4;
        draw_counter_box(
            canvas,
            x,
            cy2,
            half_w,
            box_h,
            "Commit Charge (K)",
            &[
                ("Total", perf.pf_usage_kb),
                ("Limit", perf.pf_limit_kb),
                ("Peak", perf.pf_peak_kb),
            ],
        );
        draw_counter_box(
            canvas,
            x + half_w + 8,
            cy2,
            half_w,
            box_h,
            "Kernel Memory (K)",
            &[
                ("Total", perf.kernel_total_kb),
                ("Paged", perf.kernel_paged_kb),
                ("Nonpaged", perf.kernel_nonpaged_kb),
            ],
        );
    }
}

fn draw_counter_box(
    canvas: &mut RgbaCanvas,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    title: &str,
    rows: &[(&str, u64)],
) {
    canvas.draw_group_box(x, y, w, h, title);
    for (idx, &(label, val)) in rows.iter().enumerate() {
        let ry = y + 12 + (idx as i32) * 9;
        if ry + 7 >= y + h {
            break;
        }
        canvas.draw_text_clipped(x + 8, ry, w / 2, label, COLOR_WINDOWTEXT);
        let val_str = format!("{}", val);
        let vx = x + w - 8 - (val_str.len() as i32) * 6;
        canvas.draw_text(vx.max(x + w / 2), ry, &val_str, COLOR_WINDOWTEXT);
    }
}

/// Draw classic NT 5.1 dual-column LED bar meter (`DrawCPUDigits` / `DrawMEMMeter` in `perfpage.cpp`).
#[allow(clippy::too_many_arguments)]
fn render_led_meter(
    canvas: &mut RgbaCanvas,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    total_pct: u8,
    red_pct: u8,
    bottom_label: &str,
) {
    if w < 12 || h < 20 {
        return;
    }
    canvas.fill_rect(x, y, w, h, TASKMGR_GRAPH_BG);
    canvas.draw_bevel_sunken(x, y, w, h);

    let bar_w = TASKMGR_LED_STRIP_WIDTH.min(w - 10);
    let bar_x = x + (w - bar_w) / 2;
    let bar_top = y + 5;
    let bar_h = (h - 20).max(6);

    // Quantize lit pixels to 3px LED rows as in `perfpage.cpp` (`(cBarUnLitPixels / 3) * 3`).
    let total_lit = ((total_pct as i32) * bar_h) / 100;
    let red_lit = ((red_pct as i32) * bar_h) / 100;
    let unlit = ((bar_h - total_lit) / 3) * 3;
    let lit = bar_h - unlit;

    let col_w = (bar_w - 3) / 2;
    let mut row_y = 0;
    while row_y + 2 <= bar_h {
        let dist_from_bottom = bar_h - row_y;
        let color = if dist_from_bottom <= red_lit {
            TASKMGR_GRAPH_KERNEL
        } else if dist_from_bottom <= lit {
            TASKMGR_GRAPH_CPU
        } else {
            TASKMGR_LED_UNLIT
        };
        // Two horizontal LED bars separated by a 3px black gap, 2px tall + 1px dark gap.
        canvas.fill_rect(bar_x, bar_top + row_y, col_w, 2, color);
        canvas.fill_rect(bar_x + col_w + 3, bar_top + row_y, col_w, 2, color);
        row_y += 3;
    }

    let tw = (bottom_label.len() as i32) * 6;
    let tx = x + ((w - tw) / 2).max(3);
    canvas.draw_text(tx, y + h - 12, bottom_label, TASKMGR_GRAPH_CPU);
}

/// Draw classic NT 5.1 history graph with 12px scrolling `#008040` grid (`DrawGraphPaper` + `DrawCPUGraph`).
#[allow(clippy::too_many_arguments)]
fn render_history_graph(
    canvas: &mut RgbaCanvas,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    scroll_offset: i32,
    primary: &[u8],
    primary_color: u32,
    secondary: Option<(&[u8], u32)>,
) {
    if w < 12 || h < 12 {
        return;
    }
    canvas.fill_rect(x, y, w, h, TASKMGR_GRAPH_BG);
    canvas.draw_bevel_sunken(x, y, w, h);

    let gx = x + 2;
    let gy = y + 2;
    let gw = w - 4;
    let gh = h - 4;
    if gw <= 2 || gh <= 2 {
        return;
    }

    // Horizontal grid lines every 12px (`GRAPHPAPERSIZE`).
    let mut ly = TASKMGR_GRAPH_GRID_SIZE - 1;
    while ly < gh {
        canvas.draw_hline(gx, gy + ly, gw, TASKMGR_GRAPH_GRID);
        ly += TASKMGR_GRAPH_GRID_SIZE;
    }
    // Vertical grid lines scrolling right-to-left every 12px.
    let mut lx = gx + gw - 1 - (scroll_offset % TASKMGR_GRAPH_GRID_SIZE);
    while lx >= gx {
        canvas.draw_vline(lx, gy, gh, TASKMGR_GRAPH_GRID);
        lx -= TASKMGR_GRAPH_GRID_SIZE;
    }

    let clip = (gx, gy, gw, gh);
    let draw_series = |canvas: &mut RgbaCanvas, data: &[u8], color: u32| {
        if data.is_empty() {
            return;
        }
        let scale = 2;
        let graph_h = gh - 1;
        let mut prev_x = gx + gw - 1;
        let mut prev_y = gy + graph_h - ((data[0].min(100) as i32) * graph_h) / 100;
        canvas.put_pixel(prev_x, prev_y, color);
        for (i, &sample) in data.iter().enumerate().skip(1) {
            let sx = gx + gw - 1 - (i as i32) * scale;
            if sx < gx {
                break;
            }
            let sy = gy + graph_h - ((sample.min(100) as i32) * graph_h) / 100;
            canvas.draw_line_clipped(prev_x, prev_y, sx, sy, color, clip);
            prev_x = sx;
            prev_y = sy;
        }
    };

    draw_series(canvas, primary, primary_color);
    if let Some((sec_data, sec_color)) = secondary {
        draw_series(canvas, sec_data, sec_color);
    }
}

fn render_proc_page(
    canvas: &mut RgbaCanvas,
    state: &TaskManagerState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) {
    let list_h = (h - 28).max(30);
    canvas.fill_rect(x, y, w, list_h, COLOR_WINDOW);
    canvas.draw_bevel_sunken(x, y, w, list_h);

    // Column headers.
    let hdr_y = y + 2;
    let hdr_h = 16;
    let mut cx = x + 2;
    let right_limit = x + w - 2;
    for &col in &state.columns {
        let cw = col.default_width().min(right_limit - cx);
        if cw <= 4 {
            break;
        }
        canvas.fill_rect(cx, hdr_y, cw, hdr_h, COLOR_3DFACE);
        canvas.draw_bevel_raised(cx, hdr_y, cw, hdr_h);
        let title = if col == state.sort_column {
            if state.sort_ascending {
                format!("{} ^", col.header())
            } else {
                format!("{} v", col.header())
            }
        } else {
            col.header().to_string()
        };
        canvas.draw_text_clipped(cx + 4, hdr_y + 4, cw - 6, &title, COLOR_WINDOWTEXT);
        cx += cw;
    }

    // Process rows.
    let row_h = 14;
    let mut ry = hdr_y + hdr_h + 1;
    for proc in &state.processes {
        if ry + row_h > y + list_h - 2 {
            break;
        }
        let selected = state.selected_process_pid == Some(proc.pid);
        let fg = if selected {
            canvas.fill_rect(x + 2, ry, w - 4, row_h, COLOR_HIGHLIGHT);
            COLOR_HIGHLIGHTTEXT
        } else {
            COLOR_WINDOWTEXT
        };
        let mut rcx = x + 2;
        for &col in &state.columns {
            let cw = col.default_width().min(right_limit - rcx);
            if cw <= 4 {
                break;
            }
            let cell = match col {
                ProcessColumn::ImageName => proc.image_name.clone(),
                ProcessColumn::UserName => proc.user_name.clone(),
                ProcessColumn::Cpu => format!("{:02}", proc.cpu_percent),
                ProcessColumn::MemUsage => format!("{} K", proc.mem_usage_kb),
                ProcessColumn::Pid => format!("{}", proc.pid),
                ProcessColumn::SessionId => format!("{}", proc.session_id),
                ProcessColumn::CpuTime => format!("0:{:02}:{:02}", proc.cpu_time_secs / 60, proc.cpu_time_secs % 60),
                ProcessColumn::Handles => format!("{}", proc.handles),
                ProcessColumn::Threads => format!("{}", proc.threads),
            };
            canvas.draw_text_clipped(rcx + 4, ry + 3, cw - 6, &cell, fg);
            rcx += cw;
        }
        ry += row_h;
    }

    // Bottom bar: checkbox + End Process button.
    let by = y + list_h + 6;
    canvas.fill_rect(x, by + 3, 12, 12, COLOR_WINDOW);
    canvas.draw_bevel_sunken(x, by + 3, 12, 12);
    if state.show_all_users {
        canvas.draw_text(x + 3, by + 5, "x", COLOR_WINDOWTEXT);
    }
    canvas.draw_text_clipped(
        x + 16,
        by + 5,
        w - 110,
        "Show processes from all users",
        COLOR_WINDOWTEXT,
    );
    canvas.draw_button(x + w - 84, by, 84, 20, "End Process", COLOR_WINDOWTEXT);
}

fn render_apps_page(
    canvas: &mut RgbaCanvas,
    state: &TaskManagerState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) {
    let list_h = (h - 28).max(30);
    canvas.fill_rect(x, y, w, list_h, COLOR_WINDOW);
    canvas.draw_bevel_sunken(x, y, w, list_h);

    let task_w = (w * 65 / 100).max(80);
    let status_w = (w - 4 - task_w).max(50);
    canvas.fill_rect(x + 2, y + 2, task_w, 16, COLOR_3DFACE);
    canvas.draw_bevel_raised(x + 2, y + 2, task_w, 16);
    canvas.draw_text(x + 6, y + 6, "Task", COLOR_WINDOWTEXT);

    canvas.fill_rect(x + 2 + task_w, y + 2, status_w, 16, COLOR_3DFACE);
    canvas.draw_bevel_raised(x + 2 + task_w, y + 2, status_w, 16);
    canvas.draw_text(x + 6 + task_w, y + 6, "Status", COLOR_WINDOWTEXT);

    let mut ry = y + 20;
    for (idx, app) in state.apps.iter().enumerate() {
        if ry + 14 > y + list_h - 2 {
            break;
        }
        let selected = state.selected_app_index == Some(idx);
        let fg = if selected {
            canvas.fill_rect(x + 2, ry, w - 4, 14, COLOR_HIGHLIGHT);
            COLOR_HIGHLIGHTTEXT
        } else {
            COLOR_WINDOWTEXT
        };
        canvas.draw_text_clipped(x + 6, ry + 3, task_w - 8, &app.title, fg);
        canvas.draw_text_clipped(x + 6 + task_w, ry + 3, status_w - 8, app.status.label(), fg);
        ry += 14;
    }

    let by = y + list_h + 6;
    canvas.draw_button(x + w - 246, by, 76, 20, "End Task", COLOR_WINDOWTEXT);
    canvas.draw_button(x + w - 164, by, 78, 20, "Switch To", COLOR_WINDOWTEXT);
    canvas.draw_button(x + w - 80, by, 80, 20, "New Task...", COLOR_WINDOWTEXT);
}

fn render_net_page(
    canvas: &mut RgbaCanvas,
    state: &TaskManagerState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) {
    let graph_h = (h * 60 / 100).max(50);
    let adapter_name = state
        .adapters
        .first()
        .map(|a| a.name.as_str())
        .unwrap_or("Local Area Connection");
    canvas.draw_group_box(x, y, w, graph_h, adapter_name);
    let hist = state
        .adapters
        .first()
        .map(|a| a.history.as_slice())
        .unwrap_or(&[]);
    render_history_graph(
        canvas,
        x + 8,
        y + 14,
        w - 16,
        graph_h - 22,
        state.perf.grid_scroll_offset,
        hist,
        TASKMGR_GRAPH_PF,
        None,
    );

    let list_y = y + graph_h + 6;
    let list_h = (h - graph_h - 6).max(30);
    canvas.fill_rect(x, list_y, w, list_h, COLOR_WINDOW);
    canvas.draw_bevel_sunken(x, list_y, w, list_h);
    canvas.fill_rect(x + 2, list_y + 2, w - 4, 16, COLOR_3DFACE);
    canvas.draw_bevel_raised(x + 2, list_y + 2, w - 4, 16);
    canvas.draw_text_clipped(
        x + 6,
        list_y + 6,
        w - 12,
        "Adapter Name      Network Utilization  Link Speed   State",
        COLOR_WINDOWTEXT,
    );
    for (idx, ad) in state.adapters.iter().enumerate() {
        let ry = list_y + 20 + (idx as i32) * 14;
        if ry + 14 > list_y + list_h - 2 {
            break;
        }
        let line = format!(
            "{}   {}%   {} Mbps   {}",
            ad.name,
            ad.utilization_pct,
            ad.link_speed_mbps,
            if ad.operational {
                "Operational"
            } else {
                "Disconnected"
            }
        );
        canvas.draw_text_clipped(x + 6, ry + 3, w - 12, &line, COLOR_WINDOWTEXT);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count_color_pixels(rgba: &[u8], color: u32) -> usize {
        let r = ((color >> 16) & 0xFF) as u8;
        let g = ((color >> 8) & 0xFF) as u8;
        let b = (color & 0xFF) as u8;
        rgba.chunks_exact(4)
            .filter(|px| px[0] == r && px[1] == g && px[2] == b && px[3] == 0xFF)
            .count()
    }

    #[test]
    fn taskmgr_tabs_and_status_bar() {
        let mut tm = TaskManagerState::new();
        assert_eq!(TaskMgrTab::ALL.len(), 4);
        assert_eq!(TaskMgrTab::Applications.title(), "Applications");
        assert_eq!(TaskMgrTab::Processes.title(), "Processes");
        assert_eq!(TaskMgrTab::Performance.title(), "Performance");
        assert_eq!(TaskMgrTab::Networking.title(), "Networking");

        let (p0, p1, p2) = tm.status_bar_parts();
        assert!(p0.starts_with("Processes: "));
        assert!(p1.starts_with("CPU Usage: "));
        assert!(p2.starts_with("Commit Charge: "));

        tm.tick_performance(42, 17, 200_000);
        assert_eq!(tm.perf.cpu_usage_pct, 42);
        assert_eq!(tm.perf.kernel_usage_pct, 17);
        assert_eq!(tm.perf.grid_scroll_offset, 2);
        assert_eq!(tm.status_bar_parts().1, "CPU Usage: 42%");
    }

    #[test]
    fn taskmgr_processes_sorting_and_end_process() {
        let mut tm = TaskManagerState::new();
        assert_eq!(tm.columns.as_slice(), &ProcessColumn::DEFAULT_COLUMNS);

        tm.sort_by(ProcessColumn::Pid);
        assert!(tm.sort_ascending);
        assert_eq!(tm.processes.first().unwrap().pid, 0);

        tm.sort_by(ProcessColumn::Pid);
        assert!(!tm.sort_ascending);
        assert_eq!(tm.processes.first().unwrap().pid, 1720);

        // Protected system processes cannot be terminated.
        assert!(!tm.end_process(0));
        assert!(!tm.end_process(4));
        // User process notepad.exe (1720) can be terminated.
        assert!(tm.end_process(1720));
        assert!(tm.processes.iter().all(|p| p.pid != 1720));
    }

    #[test]
    fn taskmgr_performance_graph_and_meters_render_exact_colors() {
        let mut tm = TaskManagerState::new();
        tm.select_tab(TaskMgrTab::Performance);
        tm.perf.show_kernel_times = true;
        tm.tick_performance(65, 25, 300_000);

        let rgba = render_taskmgr_rgba32(&tm, 420, 380);
        assert_eq!(rgba.len(), 420 * 380 * 4);
        assert!(count_color_pixels(&rgba, TASKMGR_GRAPH_BG) > 5000);
        assert!(count_color_pixels(&rgba, TASKMGR_GRAPH_GRID) > 500);
        assert!(count_color_pixels(&rgba, TASKMGR_GRAPH_CPU) > 100);
        assert!(count_color_pixels(&rgba, TASKMGR_GRAPH_KERNEL) > 40);
        assert!(count_color_pixels(&rgba, TASKMGR_GRAPH_PF) > 20);
    }

    #[test]
    fn taskmgr_all_tabs_render_non_blank() {
        let mut tm = TaskManagerState::new();
        for tab in TaskMgrTab::ALL {
            tm.select_tab(tab);
            let rgba = render_taskmgr_rgba32(&tm, 420, 340);
            assert_eq!(rgba.len(), 420 * 340 * 4);
            assert!(count_color_pixels(&rgba, COLOR_3DFACE) > 1000);
            assert!(count_color_pixels(&rgba, COLOR_WINDOWTEXT) > 100);
        }
    }
}
