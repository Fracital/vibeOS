//! 1:1 port of `taskmgr.exe` state machine (`taskmgr.h`, `main.cpp`,
//! `procpage.cpp`, `taskpage.cpp`, `perfpage.cpp`, `netpage.cpp`, `userpage.cpp`).

use std::cmp::Ordering;

use super::rc::*;

/// Classic NT 5.1 Task Manager tabs (`TASK_PAGE`..`USER_PAGE` in `taskmgr.h`).
// PORT-REF: taskmgr.exe:taskmgr.h:TASK_PAGE
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum TaskMgrPage {
    Applications = 0,
    Processes = 1,
    Performance = 2,
    Networking = 3,
    Users = 4,
}

pub const NUM_PAGES: usize = 5;

impl TaskMgrPage {
    pub const ALL: [TaskMgrPage; NUM_PAGES] = [
        TaskMgrPage::Applications,
        TaskMgrPage::Processes,
        TaskMgrPage::Performance,
        TaskMgrPage::Networking,
        TaskMgrPage::Users,
    ];

    pub fn from_index(index: usize) -> Option<Self> {
        match index {
            0 => Some(Self::Applications),
            1 => Some(Self::Processes),
            2 => Some(Self::Performance),
            3 => Some(Self::Networking),
            4 => Some(Self::Users),
            _ => None,
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Applications => IDS_TASKPAGETITLE,
            Self::Processes => IDS_PROCPAGETITLE,
            Self::Performance => IDS_PERFPAGETITLE,
            Self::Networking => IDS_NETPAGETITLE,
            Self::Users => IDS_USERPAGETITLE,
        }
    }

    pub fn main_menu_resource_id(self) -> u16 {
        match self {
            Self::Applications => IDR_MAINMENU_TASK,
            Self::Processes => IDR_MAINMENU_PROC,
            Self::Performance => IDR_MAINMENU_PERF,
            Self::Networking => IDR_MAINMENU_NET,
            Self::Users => IDR_MAINMENU_USER,
        }
    }

    /// Maps the NT 5.1 tab to the corresponding Windows 11 `NavigationView` item.
    pub fn to_win11_nav(self) -> Win11NavItem {
        match self {
            Self::Applications => Win11NavItem::Processes,
            Self::Processes => Win11NavItem::Details,
            Self::Performance => Win11NavItem::Performance,
            Self::Networking => Win11NavItem::Performance,
            Self::Users => Win11NavItem::Users,
        }
    }
}

/// Windows 11 Task Manager left-rail `NavigationView` destinations.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win11NavItem {
    Processes,
    Performance,
    AppHistory,
    StartupApps,
    Users,
    Details,
    Services,
}

impl Win11NavItem {
    pub fn title(self) -> &'static str {
        match self {
            Self::Processes => "Processes",
            Self::Performance => "Performance",
            Self::AppHistory => "App history",
            Self::StartupApps => "Startup apps",
            Self::Users => "Users",
            Self::Details => "Details",
            Self::Services => "Services",
        }
    }

    /// Maps a Windows 11 `NavigationView` item back to its NT 5.1 `TaskMgrPage`.
    pub fn to_classic_page(self) -> TaskMgrPage {
        match self {
            Self::Processes => TaskMgrPage::Applications,
            Self::Performance => TaskMgrPage::Performance,
            Self::AppHistory => TaskMgrPage::Networking,
            Self::StartupApps => TaskMgrPage::Applications,
            Self::Users => TaskMgrPage::Users,
            Self::Details => TaskMgrPage::Processes,
            Self::Services => TaskMgrPage::Processes,
        }
    }
}

/// Task list view mode (`VIEWMODE` in `taskmgr.h`).
// PORT-REF: taskmgr.exe:taskmgr.h:VIEWMODE
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ViewMode {
    LargeIcon = 0,
    SmallIcon = 1,
    Details = 2,
}

impl ViewMode {
    pub fn from_cmd(cmd_id: u16) -> Option<Self> {
        match cmd_id {
            IDM_LARGEICONS => Some(Self::LargeIcon),
            IDM_SMALLICONS => Some(Self::SmallIcon),
            IDM_DETAILS => Some(Self::Details),
            _ => None,
        }
    }

    pub fn to_cmd(self) -> u16 {
        match self {
            Self::LargeIcon => IDM_LARGEICONS,
            Self::SmallIcon => IDM_SMALLICONS,
            Self::Details => IDM_DETAILS,
        }
    }
}

/// CPU history graph mode (`CPUHISTMODE` in `taskmgr.h`).
// PORT-REF: taskmgr.exe:taskmgr.h:CPUHISTMODE
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum CpuHistMode {
    Sum = 0,
    Panes = 1,
}

impl CpuHistMode {
    pub fn from_cmd(cmd_id: u16) -> Option<Self> {
        match cmd_id {
            IDM_ALLCPUS => Some(Self::Sum),
            IDM_MULTIGRAPH => Some(Self::Panes),
            _ => None,
        }
    }

    pub fn to_cmd(self) -> u16 {
        match self {
            Self::Sum => IDM_ALLCPUS,
            Self::Panes => IDM_MULTIGRAPH,
        }
    }
}

/// Display refresh speed (`UPDATESPEED` in `taskmgr.h`, `TimerDelays` in `main.cpp`).
// PORT-REF: taskmgr.exe:taskmgr.h:UPDATESPEED
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum UpdateSpeed {
    High = 0,
    Normal = 1,
    Low = 2,
    Paused = 3,
}

impl UpdateSpeed {
    /// Exact timer intervals from `MainWnd_OnCommand` (`TimerDelays[] = { 500, 2000, 4000, 0 }`).
    // PORT-REF: taskmgr.exe:main.cpp:MainWnd_OnCommand
    pub fn timer_interval_ms(self) -> u32 {
        match self {
            Self::High => 500,
            Self::Normal => 2000,
            Self::Low => 4000,
            Self::Paused => 0,
        }
    }

    pub fn from_cmd(cmd_id: u16) -> Option<Self> {
        match cmd_id {
            IDM_HIGH => Some(Self::High),
            IDM_NORMAL => Some(Self::Normal),
            IDM_LOW => Some(Self::Low),
            IDM_PAUSED => Some(Self::Paused),
            _ => None,
        }
    }

    pub fn to_cmd(self) -> u16 {
        match self {
            Self::High => IDM_HIGH,
            Self::Normal => IDM_NORMAL,
            Self::Low => IDM_LOW,
            Self::Paused => IDM_PAUSED,
        }
    }
}

/// Process base priority class (`CProcPage::SetPriority` and `GetPriRanking`).
// PORT-REF: taskmgr.exe:procpage.cpp:GetPriRanking
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PriorityClass {
    Idle,
    BelowNormal,
    Normal,
    AboveNormal,
    High,
    Realtime,
}

impl PriorityClass {
    pub fn ranking(self) -> u32 {
        match self {
            Self::Idle => 0,
            Self::BelowNormal => 1,
            Self::Normal => 2,
            Self::AboveNormal => 3,
            Self::High => 4,
            Self::Realtime => 5,
        }
    }

    pub fn win32_class(self) -> u32 {
        match self {
            Self::Idle => IDLE_PRIORITY_CLASS,
            Self::BelowNormal => BELOW_NORMAL_PRIORITY_CLASS,
            Self::Normal => NORMAL_PRIORITY_CLASS,
            Self::AboveNormal => ABOVE_NORMAL_PRIORITY_CLASS,
            Self::High => HIGH_PRIORITY_CLASS,
            Self::Realtime => REALTIME_PRIORITY_CLASS,
        }
    }

    pub fn from_cmd(cmd_id: u16) -> Option<Self> {
        match cmd_id {
            IDM_PROC_LOW => Some(Self::Idle),
            IDM_PROC_BELOWNORMAL => Some(Self::BelowNormal),
            IDM_PROC_NORMAL => Some(Self::Normal),
            IDM_PROC_ABOVENORMAL => Some(Self::AboveNormal),
            IDM_PROC_HIGH => Some(Self::High),
            IDM_PROC_REALTIME => Some(Self::Realtime),
            _ => None,
        }
    }

    pub fn to_cmd(self) -> u16 {
        match self {
            Self::Idle => IDM_PROC_LOW,
            Self::BelowNormal => IDM_PROC_BELOWNORMAL,
            Self::Normal => IDM_PROC_NORMAL,
            Self::AboveNormal => IDM_PROC_ABOVENORMAL,
            Self::High => IDM_PROC_HIGH,
            Self::Realtime => IDM_PROC_REALTIME,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Idle => "Low",
            Self::BelowNormal => "Below Normal",
            Self::Normal => "Normal",
            Self::AboveNormal => "Above Normal",
            Self::High => "High",
            Self::Realtime => "Realtime",
        }
    }
}

/// Persistent options (`COptions` in `taskmgr.h` / `COptions::SetDefaultValues` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:COptions::SetDefaultValues
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct COptions {
    pub timer_interval_ms: u32,
    pub view_mode: ViewMode,
    pub cpu_hist_mode: CpuHistMode,
    pub update_speed: UpdateSpeed,
    pub window_rect: (i32, i32, i32, i32),
    pub current_page: TaskMgrPage,
    pub win11_nav: Win11NavItem,
    pub active_proc_cols: Vec<ProcColumnId>,
    pub active_net_cols: Vec<NetColumnId>,
    pub minimize_on_use: bool,
    pub confirmations: bool,
    pub always_on_top: bool,
    pub kernel_times: bool,
    pub no_title: bool,
    pub hide_when_min: bool,
    pub show_16bit: bool,
    pub show_domain_names: bool,
    pub show_all_processes: bool,
    pub auto_size: bool,
    pub graph_bytes_sent: bool,
    pub graph_bytes_received: bool,
    pub graph_bytes_total: bool,
    pub net_show_all: bool,
    pub show_scale: bool,
    pub tab_always_active: bool,
}

impl Default for COptions {
    fn default() -> Self {
        Self {
            timer_interval_ms: 1000,
            view_mode: ViewMode::Details,
            cpu_hist_mode: CpuHistMode::Panes,
            update_speed: UpdateSpeed::Normal,
            window_rect: (10, 10, 414, 464),
            current_page: TaskMgrPage::Applications,
            win11_nav: Win11NavItem::Processes,
            active_proc_cols: DEFAULT_PROC_COLS.to_vec(),
            active_net_cols: DEFAULT_NET_COLS.to_vec(),
            minimize_on_use: true,
            confirmations: true,
            always_on_top: true,
            kernel_times: false,
            no_title: false,
            hide_when_min: false,
            show_16bit: true,
            show_domain_names: false,
            show_all_processes: false,
            auto_size: true,
            graph_bytes_sent: false,
            graph_bytes_received: false,
            graph_bytes_total: true,
            net_show_all: false,
            show_scale: true,
            tab_always_active: false,
        }
    }
}

/// Process entry mirroring `CProcInfo` in `procpage.cpp`.
// PORT-REF: taskmgr.exe:procpage.cpp:CProcInfo
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcInfo {
    pub pid: u32,
    pub parent_pid: u32,
    pub create_time: u64,
    pub image_name: String,
    pub user_name: String,
    pub session_id: u32,
    pub cpu: u8,
    pub cpu_time_ticks: u64,
    pub mem_usage_k: u64,
    pub mem_peak_k: u64,
    pub mem_diff_k: i64,
    pub page_faults: u64,
    pub page_faults_diff: i64,
    pub commit_charge_k: u64,
    pub paged_pool_k: u64,
    pub non_paged_pool_k: u64,
    pub priority: PriorityClass,
    pub handle_count: u32,
    pub thread_count: u32,
    pub user_objects: u32,
    pub gdi_objects: u32,
    pub io_read_oper: u64,
    pub io_write_oper: u64,
    pub io_other_oper: u64,
    pub io_read_xfer: u64,
    pub io_write_xfer: u64,
    pub io_other_xfer: u64,
    pub affinity_mask: u32,
    pub is_wow_task: bool,
    pub wow_parent_pid: Option<u32>,
}

impl ProcInfo {
    pub fn new(pid: u32, parent_pid: u32, image_name: &str, user_name: &str) -> Self {
        Self {
            pid,
            parent_pid,
            create_time: 0,
            image_name: image_name.to_string(),
            user_name: user_name.to_string(),
            session_id: 0,
            cpu: 0,
            cpu_time_ticks: 0,
            mem_usage_k: 0,
            mem_peak_k: 0,
            mem_diff_k: 0,
            page_faults: 0,
            page_faults_diff: 0,
            commit_charge_k: 0,
            paged_pool_k: 0,
            non_paged_pool_k: 0,
            priority: PriorityClass::Normal,
            handle_count: 0,
            thread_count: 1,
            user_objects: 0,
            gdi_objects: 0,
            io_read_oper: 0,
            io_write_oper: 0,
            io_other_oper: 0,
            io_read_xfer: 0,
            io_write_xfer: 0,
            io_other_xfer: 0,
            affinity_mask: 0x01,
            is_wow_task: false,
            wow_parent_pid: None,
        }
    }

    /// 64-bit unsigned comparison matching `Compare64` in `procpage.cpp`.
    // PORT-REF: taskmgr.exe:procpage.cpp:Compare64
    fn compare_u64(a: u64, b: u64) -> i32 {
        if a < b {
            -1
        } else if a > b {
            1
        } else {
            0
        }
    }

    fn compare_str_ci(a: &str, b: &str) -> i32 {
        match a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()) {
            Ordering::Less => -1,
            Ordering::Equal => 0,
            Ordering::Greater => 1,
        }
    }

    /// Exact port of `CProcInfo::Compare` in `procpage.cpp` with WOW parent grouping,
    /// column ranking, sort direction multiplier, and PID secondary tie-breaker.
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcInfo::Compare
    pub fn compare_by(
        &self,
        other: &Self,
        sort_col: ProcColumnId,
        sort_dir: i32,
        all_procs: &[ProcInfo],
    ) -> Ordering {
        let my_this = self
            .wow_parent_pid
            .filter(|_| self.is_wow_task)
            .and_then(|ppid| all_procs.iter().find(|p| p.pid == ppid && !p.is_wow_task))
            .unwrap_or(self);
        let my_other = other
            .wow_parent_pid
            .filter(|_| other.is_wow_task)
            .and_then(|ppid| all_procs.iter().find(|p| p.pid == ppid && !p.is_wow_task))
            .unwrap_or(other);

        let mut ret = 0i32;

        if my_this.pid == my_other.pid && !my_this.is_wow_task && !my_other.is_wow_task {
            if self.is_wow_task && other.is_wow_task {
                ret = Self::compare_str_ci(&self.image_name, &other.image_name);
            } else if self.is_wow_task {
                ret = 1;
            } else if other.is_wow_task {
                ret = -1;
            }
        }

        if ret == 0 {
            let raw = match sort_col {
                ProcColumnId::Cpu => Self::compare_u64(my_this.cpu as u64, my_other.cpu as u64),
                ProcColumnId::CpuTime => {
                    Self::compare_u64(my_this.cpu_time_ticks, my_other.cpu_time_ticks)
                }
                ProcColumnId::MemUsage => {
                    Self::compare_u64(my_this.mem_usage_k, my_other.mem_usage_k)
                }
                ProcColumnId::MemUsageDiff => {
                    Self::compare_u64(my_this.mem_diff_k as u64, my_other.mem_diff_k as u64)
                }
                ProcColumnId::MemPeak => {
                    Self::compare_u64(my_this.mem_peak_k, my_other.mem_peak_k)
                }
                ProcColumnId::PageFaults => {
                    Self::compare_u64(my_this.page_faults, my_other.page_faults)
                }
                ProcColumnId::PageFaultsDiff => Self::compare_u64(
                    my_this.page_faults_diff as u64,
                    my_other.page_faults_diff as u64,
                ),
                ProcColumnId::CommitCharge => {
                    Self::compare_u64(my_this.commit_charge_k, my_other.commit_charge_k)
                }
                ProcColumnId::PagedPool => {
                    Self::compare_u64(my_this.paged_pool_k, my_other.paged_pool_k)
                }
                ProcColumnId::NonPagedPool => {
                    Self::compare_u64(my_this.non_paged_pool_k, my_other.non_paged_pool_k)
                }
                ProcColumnId::BasePriority => Self::compare_u64(
                    my_this.priority.ranking() as u64,
                    my_other.priority.ranking() as u64,
                ),
                ProcColumnId::HandleCount => {
                    Self::compare_u64(my_this.handle_count as u64, my_other.handle_count as u64)
                }
                ProcColumnId::ThreadCount => {
                    Self::compare_u64(my_this.thread_count as u64, my_other.thread_count as u64)
                }
                ProcColumnId::Pid => Self::compare_u64(my_this.pid as u64, my_other.pid as u64),
                ProcColumnId::SessionId => {
                    Self::compare_u64(my_this.session_id as u64, my_other.session_id as u64)
                }
                ProcColumnId::UserName => {
                    Self::compare_str_ci(&my_this.user_name, &my_other.user_name)
                }
                ProcColumnId::ImageName => {
                    Self::compare_str_ci(&my_this.image_name, &my_other.image_name)
                }
                ProcColumnId::UserObjects => {
                    Self::compare_u64(my_this.user_objects as u64, my_other.user_objects as u64)
                }
                ProcColumnId::GdiObjects => {
                    Self::compare_u64(my_this.gdi_objects as u64, my_other.gdi_objects as u64)
                }
                ProcColumnId::ReadOperCount => {
                    Self::compare_u64(my_this.io_read_oper, my_other.io_read_oper)
                }
                ProcColumnId::WriteOperCount => {
                    Self::compare_u64(my_this.io_write_oper, my_other.io_write_oper)
                }
                ProcColumnId::OtherOperCount => {
                    Self::compare_u64(my_this.io_other_oper, my_other.io_other_oper)
                }
                ProcColumnId::ReadXferCount => {
                    Self::compare_u64(my_this.io_read_xfer, my_other.io_read_xfer)
                }
                ProcColumnId::WriteXferCount => {
                    Self::compare_u64(my_this.io_write_xfer, my_other.io_write_xfer)
                }
                ProcColumnId::OtherXferCount => {
                    Self::compare_u64(my_this.io_other_xfer, my_other.io_other_xfer)
                }
            };
            ret = raw * sort_dir;
        }

        if ret == 0 {
            ret = Self::compare_u64(my_this.pid as u64, my_other.pid as u64) * sort_dir;
        }

        match ret.cmp(&0) {
            Ordering::Less => Ordering::Less,
            Ordering::Equal => Ordering::Equal,
            Ordering::Greater => Ordering::Greater,
        }
    }
}

/// Application window entry mirroring `CTaskInfo` in `taskpage.cpp`.
// PORT-REF: taskmgr.exe:taskpage.cpp:CTaskInfo
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskInfo {
    pub hwnd: u32,
    pub pid: u32,
    pub tid: u32,
    pub window_title: String,
    pub winsta: String,
    pub desktop: String,
    pub hung: bool,
}

impl TaskInfo {
    pub fn status_text(&self) -> &'static str {
        if self.hung {
            IDS_HUNG
        } else {
            IDS_RUNNING
        }
    }

    // PORT-REF: taskmgr.exe:taskpage.cpp:CTaskInfo::Compare
    pub fn compare_by(&self, other: &Self, sort_col: TaskColumnId, sort_dir: i32) -> Ordering {
        let mut ret = match sort_col {
            TaskColumnId::TaskName => match self
                .window_title
                .to_ascii_lowercase()
                .cmp(&other.window_title.to_ascii_lowercase())
            {
                Ordering::Less => -1,
                Ordering::Equal => 0,
                Ordering::Greater => 1,
            },
            TaskColumnId::TaskStatus => {
                let a = u8::from(self.hung);
                let b = u8::from(other.hung);
                if a < b {
                    -1
                } else if a > b {
                    1
                } else {
                    0
                }
            }
            TaskColumnId::TaskWinStation => match self
                .winsta
                .to_ascii_lowercase()
                .cmp(&other.winsta.to_ascii_lowercase())
            {
                Ordering::Less => -1,
                Ordering::Equal => 0,
                Ordering::Greater => 1,
            },
            TaskColumnId::TaskDesktop => match self
                .desktop
                .to_ascii_lowercase()
                .cmp(&other.desktop.to_ascii_lowercase())
            {
                Ordering::Less => -1,
                Ordering::Equal => 0,
                Ordering::Greater => 1,
            },
        };
        ret *= sort_dir;
        if ret == 0 {
            ret = if self.hwnd < other.hwnd {
                -1
            } else if self.hwnd > other.hwnd {
                1
            } else {
                0
            } * sort_dir;
        }
        ret.cmp(&0)
    }
}

/// System performance counters mirroring `CSysInfo` and `CPerfPage` in `pages.h` / `perfpage.cpp`.
// PORT-REF: taskmgr.exe:pages.h:CSysInfo
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SysPerfInfo {
    pub handles: u32,
    pub threads: u32,
    pub processes: u32,
    pub physical_total_k: u64,
    pub physical_avail_k: u64,
    pub file_cache_k: u64,
    pub kernel_paged_k: u64,
    pub kernel_nonpaged_k: u64,
    pub kernel_total_k: u64,
    pub commit_total_k: u64,
    pub commit_limit_k: u64,
    pub commit_peak_k: u64,
    pub cpu_usage: u8,
    pub kernel_cpu_usage: u8,
    pub cpu_history: Vec<u8>,
    pub kernel_cpu_history: Vec<u8>,
    pub mem_history: Vec<u8>,
}

impl Default for SysPerfInfo {
    fn default() -> Self {
        Self {
            handles: 0,
            threads: 0,
            processes: 0,
            physical_total_k: 524_288,
            physical_avail_k: 327_680,
            file_cache_k: 65_536,
            kernel_paged_k: 24_576,
            kernel_nonpaged_k: 8_192,
            kernel_total_k: 32_768,
            commit_total_k: 131_072,
            commit_limit_k: 1_048_576,
            commit_peak_k: 196_608,
            cpu_usage: 0,
            kernel_cpu_usage: 0,
            cpu_history: Vec::new(),
            kernel_cpu_history: Vec::new(),
            mem_history: Vec::new(),
        }
    }
}

impl SysPerfInfo {
    pub const MAX_HISTORY: usize = 200;

    /// Appends a new sample to the CPU and Memory history ring buffers.
    // PORT-REF: taskmgr.exe:perfpage.cpp:CPerfPage::UpdateCPUHistory
    pub fn record_sample(&mut self) {
        if self.cpu_history.len() >= Self::MAX_HISTORY {
            self.cpu_history.remove(0);
        }
        self.cpu_history.push(self.cpu_usage.min(100));

        if self.kernel_cpu_history.len() >= Self::MAX_HISTORY {
            self.kernel_cpu_history.remove(0);
        }
        self.kernel_cpu_history.push(self.kernel_cpu_usage.min(100));

        let mem_pct = if self.commit_limit_k > 0 {
            ((self.commit_total_k.saturating_mul(100)) / self.commit_limit_k).min(100) as u8
        } else {
            0
        };
        if self.mem_history.len() >= Self::MAX_HISTORY {
            self.mem_history.remove(0);
        }
        self.mem_history.push(mem_pct);
    }
}

/// Network adapter entry for the Networking tab (`netpage.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetAdapterInfo {
    pub name: String,
    pub description: String,
    pub utilization_pct: u8,
    pub link_speed_mbps: u32,
    pub state: String,
    pub bytes_sent: u64,
    pub bytes_received: u64,
}

/// Terminal Services user session entry for the Users tab (`userpage.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserSessionInfo {
    pub user_name: String,
    pub domain_name: String,
    pub session_id: u32,
    pub status: String,
    pub client_name: String,
    pub winsta_name: String,
}

/// Three-pane status bar state matching `UpdateStatusBar` in `main.cpp`.
// PORT-REF: taskmgr.exe:main.cpp:UpdateStatusBar
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct StatusBarState {
    pub pane_processes: String,
    pub pane_cpu: String,
    pub pane_commit: String,
    pub menu_help_text: Option<String>,
}

/// Menu check/enable snapshot produced by `CTaskMgr::update_menu_states`.
// PORT-REF: taskmgr.exe:main.cpp:UpdateMenuStates
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuCheckStates {
    pub always_on_top: bool,
    pub minimize_on_use: bool,
    pub hide_when_min: bool,
    pub kernel_times: bool,
    pub no_title: bool,
    pub show_16bit: bool,
    pub show_domain_names: bool,
    pub view_mode_cmd: u16,
    pub cpu_hist_cmd: u16,
    pub update_speed_cmd: u16,
    pub multigraph_enabled: bool,
    pub show_scale: bool,
    pub auto_size: bool,
    pub graph_bytes_sent: bool,
    pub graph_bytes_received: bool,
    pub graph_bytes_total: bool,
    pub net_show_all: bool,
    pub tab_always_active: bool,
}

/// Host-visible side effects emitted by `CTaskMgr` command handlers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskMgrAction {
    RunNewTask,
    RunCmdPrompt,
    Exit,
    SetTopmost(bool),
    MinimizeWindow,
    HideWindow,
    RestoreWindow,
    SwitchToWindow(u32),
    BringToFront(Vec<u32>),
    MinimizeTasks(Vec<u32>),
    MaximizeTasks(Vec<u32>),
    CascadeTasks(Vec<u32>),
    TileTasksHorz(Vec<u32>),
    TileTasksVert(Vec<u32>),
    EndTasks { hwnds: Vec<u32>, force: bool },
    ProcessTerminated(u32),
    ProcessTreeTerminated(Vec<u32>),
    TerminateBlockedCritical { pid: u32, image_name: String },
    AttachDebugger(u32),
    PriorityChanged { pid: u32, priority: PriorityClass },
    OpenAffinityDialog(u32),
    OpenSelectColumnsDialog(TaskMgrPage),
    ShowAboutDialog,
    ShowHelp,
    ShutdownCommand(u16),
    SetTimerInterval(u32),
    KillTimer,
    Beep,
}

/// Critical system processes that `CProcPage::IsSystemProcess` refuses to terminate.
// PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::IsSystemProcess
pub const CRITICAL_SYSTEM_PROCESSES: &[&str] = &[
    "csrss.exe",
    "winlogon.exe",
    "smss.exe",
    "services.exe",
    "lsass.exe",
];

/// Complete `taskmgr.exe` application state machine.
// PORT-REF: taskmgr.exe:main.cpp:g_Options
#[derive(Debug, Clone)]
pub struct CTaskMgr {
    pub options: COptions,
    pub processes: Vec<ProcInfo>,
    pub tasks: Vec<TaskInfo>,
    pub perf: SysPerfInfo,
    pub adapters: Vec<NetAdapterInfo>,
    pub users: Vec<UserSessionInfo>,
    pub selected_pid: Option<u32>,
    pub selected_task_hwnds: Vec<u32>,
    pub selected_user_session: Option<u32>,
    pub proc_sort_column: ProcColumnId,
    pub proc_sort_direction: i32,
    pub task_sort_column: TaskColumnId,
    pub task_sort_direction: i32,
    pub status_bar: StatusBarState,
    pub menu_tracking: bool,
    pub in_popup: bool,
    pub paused_for_popup: bool,
    pub is_closed: bool,
    pub is_minimized: bool,
    pub is_hidden: bool,
    pub processor_count: u8,
    pub debugger_installed: bool,
    pub self_pid: u32,
    pub tick_count: u64,
    pub last_error: Option<String>,
    pub pending_actions: Vec<TaskMgrAction>,
    pub active_context_menu: Option<Vec<RuntimeMenuItem>>,
}

impl Default for CTaskMgr {
    fn default() -> Self {
        Self::new()
    }
}

impl CTaskMgr {
    pub fn new() -> Self {
        let mut mgr = Self {
            options: COptions::default(),
            processes: Vec::new(),
            tasks: Vec::new(),
            perf: SysPerfInfo::default(),
            adapters: Vec::new(),
            users: Vec::new(),
            selected_pid: None,
            selected_task_hwnds: Vec::new(),
            selected_user_session: None,
            proc_sort_column: ProcColumnId::Pid,
            proc_sort_direction: 1,
            task_sort_column: TaskColumnId::TaskName,
            task_sort_direction: 1,
            status_bar: StatusBarState::default(),
            menu_tracking: false,
            in_popup: false,
            paused_for_popup: false,
            is_closed: false,
            is_minimized: false,
            is_hidden: false,
            processor_count: 2,
            debugger_installed: true,
            self_pid: 4000,
            tick_count: 0,
            last_error: None,
            pending_actions: Vec::new(),
            active_context_menu: None,
        };
        mgr.update_status_bar();
        mgr
    }

    pub fn take_actions(&mut self) -> Vec<TaskMgrAction> {
        std::mem::take(&mut self.pending_actions)
    }

    /// Switches to a classic NT 5.1 tab and updates the Win 11 `NavigationView` mapping.
    // PORT-REF: taskmgr.exe:main.cpp:MainWnd_OnTabCtrlNotify
    pub fn select_page(&mut self, page: TaskMgrPage) {
        self.options.current_page = page;
        self.options.win11_nav = page.to_win11_nav();
    }

    /// Switches via Windows 11 `NavigationView` and updates the classic NT 5.1 tab.
    pub fn select_win11_nav(&mut self, nav: Win11NavItem) {
        self.options.win11_nav = nav;
        self.options.current_page = nav.to_classic_page();
    }

    /// Cycles active tab forward (+1) or backward (-1), wrapping around `NUM_PAGES`.
    // PORT-REF: taskmgr.exe:main.cpp:MainWnd_OnCommand
    pub fn cycle_tab(&mut self, delta: i32) {
        let cur = self.options.current_page as i32;
        let next = (cur + delta).rem_euclid(NUM_PAGES as i32) as usize;
        if let Some(page) = TaskMgrPage::from_index(next) {
            self.select_page(page);
        }
    }

    /// Handles a column header click on the Processes listview (`LVN_COLUMNCLICK`).
    /// Clicking the active sort column inverts direction; clicking a new column sorts descending (-1).
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::HandleProcPageNotify
    pub fn click_proc_column(&mut self, col: ProcColumnId) {
        if self.proc_sort_column == col {
            self.proc_sort_direction *= -1;
        } else {
            self.proc_sort_column = col;
            self.proc_sort_direction = -1;
        }
        self.sort_processes();
    }

    /// Sorts `self.processes` using `CProcInfo::Compare`.
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcInfo::Compare
    pub fn sort_processes(&mut self) {
        let snapshot = self.processes.clone();
        let col = self.proc_sort_column;
        let dir = self.proc_sort_direction;
        self.processes
            .sort_by(|a, b| a.compare_by(b, col, dir, &snapshot));
    }

    /// Handles a column header click on the Applications listview.
    // PORT-REF: taskmgr.exe:taskpage.cpp:CTaskPage::HandleTaskPageNotify
    pub fn click_task_column(&mut self, col: TaskColumnId) {
        if self.task_sort_column == col {
            self.task_sort_direction *= -1;
        } else {
            self.task_sort_column = col;
            self.task_sort_direction = 1;
        }
        self.sort_tasks();
    }

    pub fn sort_tasks(&mut self) {
        let col = self.task_sort_column;
        let dir = self.task_sort_direction;
        self.tasks.sort_by(|a, b| a.compare_by(b, col, dir));
    }

    /// Checks whether a process is a critical system process (`CProcPage::IsSystemProcess`).
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::IsSystemProcess
    pub fn is_system_process(&self, pid: u32) -> bool {
        if pid == 0 {
            return true;
        }
        let Some(proc_info) = self.processes.iter().find(|p| p.pid == pid) else {
            return false;
        };
        CRITICAL_SYSTEM_PROCESSES
            .iter()
            .any(|name| proc_info.image_name.eq_ignore_ascii_case(name))
    }

    /// Terminates a single process (`CProcPage::KillProcess`).
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::KillProcess
    pub fn kill_process(&mut self, pid: u32) -> bool {
        let Some(idx) = self.processes.iter().position(|p| p.pid == pid) else {
            return false;
        };
        if self.is_system_process(pid) {
            let image_name = self.processes[idx].image_name.clone();
            self.last_error = Some(IDS_KILLSYS.to_string());
            self.pending_actions
                .push(TaskMgrAction::TerminateBlockedCritical { pid, image_name });
            return false;
        }
        self.processes.remove(idx);
        self.tasks.retain(|t| t.pid != pid);
        if self.selected_pid == Some(pid) {
            self.selected_pid = None;
        }
        self.pending_actions
            .push(TaskMgrAction::ProcessTerminated(pid));
        self.update_status_bar();
        true
    }

    /// Terminates a process and all of its descendants (`CProcPage::RecursiveKill` + `KillAllChildren`).
    /// Never terminates critical system processes or Task Manager itself (`self.self_pid`).
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::RecursiveKill
    pub fn recursive_kill(&mut self, root_pid: u32) -> bool {
        if !self.processes.iter().any(|p| p.pid == root_pid) {
            return false;
        }
        if self.is_system_process(root_pid) {
            let image_name = self
                .processes
                .iter()
                .find(|p| p.pid == root_pid)
                .map(|p| p.image_name.clone())
                .unwrap_or_default();
            self.last_error = Some(IDS_KILLSYS.to_string());
            self.pending_actions
                .push(TaskMgrAction::TerminateBlockedCritical {
                    pid: root_pid,
                    image_name,
                });
            return false;
        }

        let mut to_kill = Vec::new();
        self.collect_descendants(root_pid, &mut to_kill);
        if root_pid != self.self_pid {
            to_kill.push(root_pid);
        }

        let mut killed = Vec::new();
        for pid in to_kill {
            if pid == self.self_pid || self.is_system_process(pid) {
                continue;
            }
            if let Some(pos) = self.processes.iter().position(|p| p.pid == pid) {
                self.processes.remove(pos);
                self.tasks.retain(|t| t.pid != pid);
                killed.push(pid);
            }
        }

        if let Some(sel) = self.selected_pid {
            if killed.contains(&sel) {
                self.selected_pid = None;
            }
        }

        self.pending_actions
            .push(TaskMgrAction::ProcessTreeTerminated(killed.clone()));
        self.update_status_bar();
        !killed.is_empty()
    }

    fn collect_descendants(&self, parent_pid: u32, out: &mut Vec<u32>) {
        let children: Vec<u32> = self
            .processes
            .iter()
            .filter(|p| p.parent_pid == parent_pid && p.pid != parent_pid)
            .map(|p| p.pid)
            .collect();
        for child_pid in children {
            if !out.contains(&child_pid) {
                self.collect_descendants(child_pid, out);
                out.push(child_pid);
            }
        }
    }

    /// Sets a process's priority class (`CProcPage::SetPriority`).
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::SetPriority
    pub fn set_priority(&mut self, pid: u32, cmd_id: u16) -> bool {
        let Some(new_pri) = PriorityClass::from_cmd(cmd_id) else {
            return false;
        };
        let Some(proc_info) = self.processes.iter_mut().find(|p| p.pid == pid) else {
            return false;
        };
        if proc_info.is_wow_task || proc_info.priority == new_pri {
            return false;
        }
        proc_info.priority = new_pri;
        self.pending_actions.push(TaskMgrAction::PriorityChanged {
            pid,
            priority: new_pri,
        });
        true
    }

    /// Sets processor affinity mask for a process (`CProcPage::SetAffinity`).
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::SetAffinity
    pub fn set_affinity(&mut self, pid: u32, mask: u32) -> bool {
        if mask == 0 {
            self.last_error = Some(IDS_NOAFFINITYMASK.to_string());
            return false;
        }
        let Some(proc_info) = self.processes.iter_mut().find(|p| p.pid == pid) else {
            return false;
        };
        if proc_info.is_wow_task {
            return false;
        }
        proc_info.affinity_mask = mask;
        true
    }

    /// Handles `WM_FINDPROC`: switches to the Processes tab and selects the target PID.
    // PORT-REF: taskmgr.exe:main.cpp:MainWindowProc
    // PORT-REF: taskmgr.exe:procpage.cpp:ProcPageProc
    pub fn find_and_select_process(&mut self, tid: u32, pid: u32) -> bool {
        self.select_page(TaskMgrPage::Processes);
        // Pass 0: match WOW task by thread ID; Pass 1: match process by PID.
        for pass in 0..2 {
            let target = if pass == 0 { tid } else { pid };
            if target != 0 && self.processes.iter().any(|p| p.pid == target) {
                self.selected_pid = Some(target);
                return true;
            }
        }
        self.selected_pid = None;
        false
    }

    /// Updates the three-pane status bar (`UpdateStatusBar` in `main.cpp`).
    /// Switches Commit Charge from K to M when `commit_limit_k > 900 * 1024`.
    // PORT-REF: taskmgr.exe:main.cpp:UpdateStatusBar
    pub fn update_status_bar(&mut self) {
        self.perf.processes = self.processes.len() as u32;
        if self.menu_tracking {
            return;
        }
        self.status_bar.pane_processes = format!("Processes: {}", self.perf.processes);
        self.status_bar.pane_cpu = format!("CPU Usage: {}%", self.perf.cpu_usage);
        if self.perf.commit_limit_k > 900 * 1024 {
            self.status_bar.pane_commit = format!(
                "Commit Charge: {}M / {}M",
                self.perf.commit_total_k / 1024,
                self.perf.commit_limit_k / 1024
            );
        } else {
            self.status_bar.pane_commit = format!(
                "Commit Charge: {}K / {}K",
                self.perf.commit_total_k, self.perf.commit_limit_k
            );
        }
    }

    /// Computes current checked/enabled states for the main menu (`UpdateMenuStates` in `main.cpp`).
    // PORT-REF: taskmgr.exe:main.cpp:UpdateMenuStates
    pub fn update_menu_states(&self) -> MenuCheckStates {
        MenuCheckStates {
            always_on_top: self.options.always_on_top,
            minimize_on_use: self.options.minimize_on_use,
            hide_when_min: self.options.hide_when_min,
            kernel_times: self.options.kernel_times,
            no_title: self.options.no_title,
            show_16bit: self.options.show_16bit,
            show_domain_names: self.options.show_domain_names,
            view_mode_cmd: self.options.view_mode.to_cmd(),
            cpu_hist_cmd: self.options.cpu_hist_mode.to_cmd(),
            update_speed_cmd: self.options.update_speed.to_cmd(),
            multigraph_enabled: self.processor_count > 1,
            show_scale: self.options.show_scale,
            auto_size: self.options.auto_size,
            graph_bytes_sent: self.options.graph_bytes_sent,
            graph_bytes_received: self.options.graph_bytes_received,
            graph_bytes_total: self.options.graph_bytes_total,
            net_show_all: self.options.net_show_all,
            tab_always_active: self.options.tab_always_active,
        }
    }

    /// Builds the context menu for a right-click on a process row vs empty area.
    ///
    /// - When `hit_pid` is `Some(pid)` with `pid != 0`: returns `IDR_PROC_CONTEXT`
    ///   with the active priority radio-checked, `&Debug` disabled if no debugger or
    ///   WOW task, and `Set &Affinity...` omitted on single-CPU machines or WOW tasks.
    /// - When `hit_pid` is `None` (empty area) or `Some(0)`: returns the distinct
    ///   empty-area menu (`&Refresh Now`, `&Select Columns...`).
    // PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::HandleProcListContextMenu
    pub fn build_proc_context_menu(&self, hit_pid: Option<u32>) -> Vec<RuntimeMenuItem> {
        let proc_info = hit_pid
            .filter(|&pid| pid != 0)
            .and_then(|pid| self.processes.iter().find(|p| p.pid == pid));

        let Some(proc_info) = proc_info else {
            return vec![
                RuntimeMenuItem::Command {
                    id: IDM_REFRESH,
                    label: "&Refresh Now",
                    checked: false,
                    radio_checked: false,
                    enabled: true,
                    default_item: false,
                },
                RuntimeMenuItem::Separator,
                RuntimeMenuItem::Command {
                    id: IDM_PROCCOLS,
                    label: "&Select Columns...",
                    checked: false,
                    radio_checked: false,
                    enabled: true,
                    default_item: false,
                },
            ];
        };

        let pri_cmd = proc_info.priority.to_cmd();
        let pri_enabled = !proc_info.is_wow_task;
        let debug_enabled = self.debugger_installed && !proc_info.is_wow_task;

        let priority_items = vec![
            (IDM_PROC_REALTIME, "&Realtime"),
            (IDM_PROC_HIGH, "&High"),
            (IDM_PROC_ABOVENORMAL, "&AboveNormal"),
            (IDM_PROC_NORMAL, "&Normal"),
            (IDM_PROC_BELOWNORMAL, "&BelowNormal"),
            (IDM_PROC_LOW, "&Low"),
        ]
        .into_iter()
        .map(|(id, label)| RuntimeMenuItem::Command {
            id,
            label,
            checked: false,
            radio_checked: id == pri_cmd,
            enabled: pri_enabled,
            default_item: false,
        })
        .collect();

        let mut items = vec![
            RuntimeMenuItem::Command {
                id: IDM_PROC_TERMINATE,
                label: "&End Process",
                checked: false,
                radio_checked: false,
                enabled: true,
                default_item: false,
            },
            RuntimeMenuItem::Command {
                id: IDM_ENDTREE,
                label: "End Process &Tree",
                checked: false,
                radio_checked: false,
                enabled: true,
                default_item: false,
            },
            RuntimeMenuItem::Command {
                id: IDM_PROC_DEBUG,
                label: "&Debug",
                checked: false,
                radio_checked: false,
                enabled: debug_enabled,
                default_item: false,
            },
            RuntimeMenuItem::Separator,
            RuntimeMenuItem::Popup {
                label: "Set &Priority",
                items: priority_items,
            },
        ];

        if self.processor_count > 1 && !proc_info.is_wow_task {
            items.push(RuntimeMenuItem::Command {
                id: IDM_AFFINITY,
                label: "Set &Affinity...",
                checked: false,
                radio_checked: false,
                enabled: true,
                default_item: false,
            });
        }

        items
    }

    /// Builds the context menu for the Applications tab:
    /// - Selected task(s): `IDR_TASK_CONTEXT` (with Cascade/Tile disabled if < 2 selected,
    ///   Bring To Front enabled only when exactly 1 selected).
    /// - Empty area: `IDR_TASKVIEW` (with current `ViewMode` radio-checked).
    // PORT-REF: taskmgr.exe:taskpage.cpp:CTaskPage::HandleTaskListContextMenu
    pub fn build_task_context_menu(&self, hit_task: bool) -> Vec<RuntimeMenuItem> {
        if hit_task && !self.selected_task_hwnds.is_empty() {
            let count = self.selected_task_hwnds.len();
            let multi = count >= 2;
            let single = count == 1;
            vec![
                RuntimeMenuItem::Command {
                    id: IDM_TASK_SWITCHTO,
                    label: "&Switch To",
                    checked: false,
                    radio_checked: false,
                    enabled: true,
                    default_item: true,
                },
                RuntimeMenuItem::Command {
                    id: IDM_TASK_BRINGTOFRONT,
                    label: "&Bring To Front",
                    checked: false,
                    radio_checked: false,
                    enabled: single,
                    default_item: false,
                },
                RuntimeMenuItem::Separator,
                RuntimeMenuItem::Command {
                    id: IDM_TASK_MINIMIZE,
                    label: "&Minimize",
                    checked: false,
                    radio_checked: false,
                    enabled: true,
                    default_item: false,
                },
                RuntimeMenuItem::Command {
                    id: IDM_TASK_MAXIMIZE,
                    label: "Ma&ximize",
                    checked: false,
                    radio_checked: false,
                    enabled: true,
                    default_item: false,
                },
                RuntimeMenuItem::Command {
                    id: IDM_TASK_CASCADE,
                    label: "&Cascade",
                    checked: false,
                    radio_checked: false,
                    enabled: multi,
                    default_item: false,
                },
                RuntimeMenuItem::Command {
                    id: IDM_TASK_TILEHORZ,
                    label: "Tile &Horizontally",
                    checked: false,
                    radio_checked: false,
                    enabled: multi,
                    default_item: false,
                },
                RuntimeMenuItem::Command {
                    id: IDM_TASK_TILEVERT,
                    label: "Tile &Vertically",
                    checked: false,
                    radio_checked: false,
                    enabled: multi,
                    default_item: false,
                },
                RuntimeMenuItem::Separator,
                RuntimeMenuItem::Command {
                    id: IDM_TASK_ENDTASK,
                    label: "&End Task",
                    checked: false,
                    radio_checked: false,
                    enabled: true,
                    default_item: false,
                },
                RuntimeMenuItem::Command {
                    id: IDM_TASK_FINDPROCESS,
                    label: "&Go To Process",
                    checked: false,
                    radio_checked: false,
                    enabled: true,
                    default_item: false,
                },
            ]
        } else {
            let vm_cmd = self.options.view_mode.to_cmd();
            vec![
                RuntimeMenuItem::Command {
                    id: IDM_RUN,
                    label: "New Task (&Run...)",
                    checked: false,
                    radio_checked: false,
                    enabled: true,
                    default_item: false,
                },
                RuntimeMenuItem::Separator,
                RuntimeMenuItem::Command {
                    id: IDM_LARGEICONS,
                    label: "Lar&ge Icons",
                    checked: false,
                    radio_checked: vm_cmd == IDM_LARGEICONS,
                    enabled: true,
                    default_item: false,
                },
                RuntimeMenuItem::Command {
                    id: IDM_SMALLICONS,
                    label: "S&mall Icons",
                    checked: false,
                    radio_checked: vm_cmd == IDM_SMALLICONS,
                    enabled: true,
                    default_item: false,
                },
                RuntimeMenuItem::Command {
                    id: IDM_DETAILS,
                    label: "&Details",
                    checked: false,
                    radio_checked: vm_cmd == IDM_DETAILS,
                    enabled: true,
                    default_item: false,
                },
            ]
        }
    }

    /// Periodic refresh handler (`MainWnd_OnTimer` in `main.cpp`).
    // PORT-REF: taskmgr.exe:main.cpp:MainWnd_OnTimer
    pub fn on_timer(&mut self, ctrl_held: bool) {
        if ctrl_held {
            return;
        }
        self.tick_count = self.tick_count.saturating_add(1);
        self.perf.record_sample();
        self.sort_processes();
        self.sort_tasks();
        self.update_status_bar();
    }
}
